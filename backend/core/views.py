from __future__ import annotations

import hashlib
import io
import json
import math
import os
import re
import shutil
import threading
import unicodedata
import uuid
from collections import OrderedDict
from copy import deepcopy
from pathlib import Path
from types import SimpleNamespace

from django.conf import settings
from django.db import models, transaction
from django.db.models import Prefetch, Q
from django.db.models.functions import Cast
from django.http import (
    FileResponse,
    Http404,
    HttpResponse,
    HttpResponseNotAllowed,
    HttpResponseNotModified,
    JsonResponse,
)
from django.shortcuts import get_object_or_404
from django.utils import timezone
from django.views.decorators.csrf import csrf_exempt
from PIL import Image

from . import (
    agent_cutting,
    continue_ai_cut,
    credential_settings,
    cut_guard,
    db_retry,
    demo,
    doubt_recheck,
    features,
    figure_ink,
    figure_jobs,
    figure_layout_api,
    imaging,
    import_planning,
    intake,
    library,
    library_ai_settings,
    library_jobs,
    library_similarity,
    m3import,
    mineru,
    photos,
    preferences,
    prose,
    qtypes,
    question_annotations,
    question_layout,
    question_links,
    readers,
    region_reads,
    source_images,
    tables,
    word,
)
from .figure_policy import (
    BLOCKED_MISSING,
    CONFIRMED_NO_FIGURE,
    CONFLICT,
    DECISION_FLAGS,
    FLAG_FOREIGN_FIGURE,
    FLAG_NO_FIGURE,
    FLAG_ROW_FIGURE,
    FLAG_UNCUED_FIGURE,
    FLAG_UNFOUND_FIGURE,
    OK,
    blocking_message,
    blocks_approval,
    candidate_key as figure_candidate_key,
    canonical_candidate_key,
    cue_matches,
    figure_flag,
    legacy_candidate_key,
    paper_candidate_keys,
    reusing_reviews,
    stored_or_derived_review,
)
from .models import (
    Block,
    FigureJob,
    ImportChunk,
    LibraryJob,
    LibrarySolution,
    LibraryTag,
    LibraryTagAssignment,
    LibraryTagCatalogue,
    LibraryTagRelation,
    Paper,
    PublishedQuestion,
    Question,
    QuestionDeletionBatch,
    QuestionGroup,
    RegionRead,
)
from .pipeline import (
    CUT_PRODUCED_NOTHING,
    FLAG_PARALLEL_FIGURE_PENDING,
    FLAG_SPLIT_RANGE_PENDING,
    TEXT_DRAFT_FLAGS,
    PageStore,
    adopt_check_spots,
    can_resume_split_mineru,
    check_spots,
    has_mineru_source,
    paper_dir,
    preview_resegment,
    promote_saved_readings,
    reorder_photo_pages,
)
from .textnorm import fix_reading_symbols, fix_symbols, same_source_note, split_origin_note, witness_key
from .version import APP_VERSION

FRONTEND = settings.FRONTEND_ROOT
UPLOAD_KINDS = {
    ".pdf": "pdf",
    ".jpg": "image",
    ".jpeg": "image",
    ".png": "image",
    ".webp": "image",
    ".docx": "docx",
    ".doc": "docx",
}
# 自动判断「卷」还是「书」的分界。单份试卷极少超过 40 页；教材、讲义、合订资料都远超。
# 40 页以上不自动切题（书每章重新编题号，硬切会把不同章节的题并成一条），
# 原页完整保留，由老师框题；判错了可以在「试卷操作」里按教材重试或改回。
AUTO_BOOK_MIN_PAGES = 40
TYPES = set(qtypes.TYPES)
SLOTS = {"stem", *library.OPTION_KEYS}


# ---------------------------------------------------------------- 工具


def _error(message: str, status: int = 400) -> JsonResponse:
    return JsonResponse({"error": message}, status=status)


def _guard(request, *, json_body: bool = True):
    """改动必须来自本机题库页面：自定义请求头会让跨站请求被浏览器拦下。"""
    if request.headers.get("X-QB-Request") != "1":
        return _error("请求需从题库页面发起", 403)
    if json_body and request.content_type != "application/json":
        return _error("请求格式不正确", 415)
    return None


AGENT_CUT_BODY_LIMIT = 2_000_000


def _body(request, limit: int = 200_000) -> dict | None:
    if len(request.body) > limit:
        return None
    try:
        payload = json.loads(request.body or b"{}")
    except (ValueError, TypeError):
        return None
    return payload if isinstance(payload, dict) else None


def _body_checked(request, limit: int = 200_000) -> tuple[dict | None, JsonResponse | None]:
    raw_len = len(request.body)
    if raw_len > limit:
        limit_kb = limit // 1024
        return None, JsonResponse(
            {
                "error": f"请求体超过 {limit_kb}KB 上限（当前 {raw_len} 字节，上限 {limit} 字节）；请减少单次提交数量并分批调用。",
                "code": "payload_too_large",
                "actual_bytes": raw_len,
                "limit_bytes": limit,
            },
            status=413,
        )
    try:
        payload = json.loads(request.body or b"{}")
    except (ValueError, TypeError):
        return None, _error("请求内容不正确（不是有效的 JSON 对象）")
    if not isinstance(payload, dict):
        return None, _error("请求内容不正确（不是有效的 JSON 对象）")
    return payload, None


def _valid_bbox(value) -> list[float] | None:
    if not isinstance(value, list) or len(value) != 4:
        return None
    if any(isinstance(v, bool) or not isinstance(v, (int, float)) or not math.isfinite(v) for v in value):
        return None
    x0, y0, x1, y1 = (round(float(v), 1) for v in value)
    x0, y0, x1, y1 = max(0, x0), max(0, y0), min(1000, x1), min(1000, y1)
    if x1 - x0 < 3 or y1 - y0 < 3:
        return None
    return [x0, y0, x1, y1]


def _valid_label_offset(value) -> dict[str, float] | None:
    """Validate optional, presentation-only figure-label coordinates."""
    if value is None:
        return None
    if not isinstance(value, dict) or set(value) != {"x", "y"}:
        return None
    coordinates: dict[str, float] = {}
    for key in ("x", "y"):
        number = value.get(key)
        if isinstance(number, bool) or not isinstance(number, (int, float)) or not math.isfinite(number):
            return None
        if not -4000 <= float(number) <= 4000:
            return None
        coordinates[key] = round(float(number), 1)
    return coordinates


def _candidate_key(item: dict) -> str | None:
    """Use the same stable page/bbox key as the figure editor."""
    return figure_candidate_key(item)


def _candidate_keys(question: Question) -> set[str]:
    keys: set[str] = set()
    for item in question.figure_candidates or []:
        for key in (figure_candidate_key(item), legacy_candidate_key(item)):
            if key:
                keys.add(key)
    return keys


def _saved_ignored_candidates(question: Question, review: dict | None = None) -> list[str]:
    """Return only still-valid ignored candidate keys from a saved review."""
    available = _candidate_keys(question)
    review = (
        review
        if isinstance(review, dict)
        else (question.figure_review if isinstance(question.figure_review, dict) else {})
    )
    raw = review.get("ignored_candidates")
    if not isinstance(raw, list):
        return []
    return sorted({canonical_candidate_key(value) for value in raw if isinstance(value, str) and value in available})


def _selected_candidate_keys(question: Question, figures: list[dict] | None = None) -> set[str]:
    """Return candidate identities represented by selected figure boxes.

    Older automatic figures do not carry ``candidate_key``.  An exact saved
    page/bbox match is still the same candidate; adjusted manual crops retain
    their explicit provenance key.
    """
    available = _candidate_keys(question)
    selected: set[str] = set()
    for figure in figures if isinstance(figures, list) else (question.figures or []):
        if not isinstance(figure, dict):
            continue
        # The lower half of a table joined to a figure is as used as the figure.
        pieces = [figure, *[part for part in (figure.get("parts") or []) if isinstance(part, dict)]]
        for piece in pieces:
            explicit = piece.get("candidate_key")
            if isinstance(explicit, str) and explicit in available:
                selected.add(explicit)
                continue
            exact = _candidate_key(piece)
            if exact in available:
                selected.add(exact)
    return selected


def _unclassified_candidate_details(
    question: Question, *, figures: list[dict] | None = None, ignored_candidates: list[str] | None = None
) -> list[dict]:
    """Identify the concrete candidates behind ``candidate_unclassified``.

    A candidate already assigned to this question, another numbered question,
    or ``none`` by the primary reader is not an unclassified candidate.  Human
    selection/ignore decisions then remove candidates from the outstanding
    list.  The result is safe to expose to the editor and lets the write path
    prove that a conflict was actually resolved instead of merely hidden.
    """
    readings = [value for value in (question.read_a, question.read_b, question.read_c) if isinstance(value, dict)]
    primary = next((value for value in readings if "stem" in value or "figures" in value), {})
    assignments = (
        {str(label): str(role) for label, role in (primary.get("figures") or {}).items()}
        if isinstance(primary.get("figures"), dict)
        else {}
    )
    # 跟 figure_policy.automatic_review 同步：任何「不是本题的图」都视为已分清。
    # 老的只认 {"none", "table"} + q<digits>，把 decoration/row/other/page_border
    # 等都漏成「未处理」，与策略口径冲突。strict 正则卡住 q<digits>，避免
    # q / qOtherQuestion 这种坏值被放过。
    import re as _re

    _foreign_q = _re.compile(r"^q\d+$")
    _bound = {"stem", *library.OPTION_KEYS}
    resolved_elsewhere_labels = {
        label
        for label, role in assignments.items()
        if role not in _bound and role != "table" and not _foreign_q.match(role)
    }
    selected = _selected_candidate_keys(question, figures)
    ignored = set(ignored_candidates if isinstance(ignored_candidates, list) else _saved_ignored_candidates(question))
    current_review = question.figure_review if isinstance(question.figure_review, dict) else {}
    ink_excluded = figure_ink.excluded_keys(
        current_review.get("ink_audit"), restored=current_review.get("restored_candidates") or []
    )
    result = []
    for candidate in question.figure_candidates or []:
        if not isinstance(candidate, dict):
            continue
        label = str(candidate.get("label"))
        key = _candidate_key(candidate)
        if (
            key is None
            or label in resolved_elsewhere_labels
            or key in selected
            or key in ignored
            or key in ink_excluded
        ):
            continue
        result.append(
            {"key": key, "label": label, "page_idx": candidate.get("page_idx"), "bbox": candidate.get("bbox")}
        )
    return result


def _valid_regions(paper: Paper, value) -> list[dict] | None:
    if not isinstance(value, list) or not 1 <= len(value) <= 12:
        return None
    pages = {page["page_idx"] for page in paper.pages}
    regions = []
    for item in value:
        if not isinstance(item, dict) or type(item.get("page_idx")) is not int or item.get("page_idx") not in pages:
            return None
        bbox = _valid_bbox(item.get("bbox"))
        if bbox is None:
            return None
        regions.append({"page_idx": item["page_idx"], "bbox": bbox})
    return regions


_IMAGE_SHA_CACHE_LOCK = threading.Lock()
_IMAGE_SHA_CACHE: OrderedDict[tuple[str, int, int], str] = OrderedDict()
_IMAGE_SHA_CACHE_MAX = 512


def _cached_file_sha256(path: Path) -> str:
    stat = path.stat()
    key = (str(path), stat.st_mtime_ns, stat.st_size)
    with _IMAGE_SHA_CACHE_LOCK:
        cached = _IMAGE_SHA_CACHE.get(key)
        if cached is not None:
            _IMAGE_SHA_CACHE.move_to_end(key)
            return cached
    digest = hashlib.sha256(path.read_bytes()).hexdigest()
    with _IMAGE_SHA_CACHE_LOCK:
        _IMAGE_SHA_CACHE[key] = digest
        _IMAGE_SHA_CACHE.move_to_end(key)
        while len(_IMAGE_SHA_CACHE) > _IMAGE_SHA_CACHE_MAX:
            _IMAGE_SHA_CACHE.popitem(last=False)
    return digest


def _etag_matches(request, etag: str) -> bool:
    if not etag or request is None:
        return False
    inm = request.headers.get("If-None-Match", "")
    if not inm:
        return False
    if inm.strip() == "*":
        return True
    target = etag.removeprefix("W/").strip()
    return any(token.strip().removeprefix("W/").strip() == target for token in inm.split(","))


def _file(path: Path, content_type: str, request=None, *, cache_control: str | None = None):
    try:
        stat = path.stat()
    except OSError:
        raise Http404 from None
    if not path.is_file():
        raise Http404
    etag = f'"{stat.st_mtime_ns:x}-{stat.st_size:x}"'
    if _etag_matches(request, etag):
        response = HttpResponseNotModified()
        response["ETag"] = etag
        if cache_control:
            response["Cache-Control"] = cache_control
        return response
    response = FileResponse(path.open("rb"), content_type=content_type)
    response["ETag"] = etag
    if cache_control:
        response["Cache-Control"] = cache_control
    return response


def _valid_paper_name(value) -> str | None:
    if not isinstance(value, str):
        return None
    name = value.strip()
    if not name or len(name) > 255:
        return None
    if any(unicodedata.category(char) in {"Cc", "Cs", "Zl", "Zp"} for char in name):
        return None
    return name


# ---------------------------------------------------------------- JSON

_ACTIVE_PAPER_STATUSES = (Paper.Status.QUEUED, Paper.Status.PARSING, Paper.Status.SEGMENTING, Paper.Status.READING)


def _intake_json(paper: Paper) -> dict | None:
    """录题助手任务摘要；从没跑过录题助手的试卷返回 None。"""
    from . import intake_agent as agent

    job = agent.Job.objects.filter(pk=paper.pk).first()
    if job is None:
        return None
    # describe() 的 run 是 UUID 对象，agent_status 走 JsonResponse 能序列化，
    # 但 paper_detail 用的是裸 json.dumps，这里必须先转成字符串。
    return {**agent.describe(job), "run": str(job.run)}


def _processing_json(paper: Paper) -> dict | None:
    """Expose only progress that the worker has actually persisted.

    MinerU does not provide a percentage for one submitted file, and local
    segmentation has no stable denominator.  Those phases therefore stay
    explicitly indeterminate instead of manufacturing a percentage or ETA.
    """

    if paper.status not in _ACTIVE_PAPER_STATUSES:
        return None
    now = timezone.now()
    elapsed_seconds = max(0, int((now - paper.created_at).total_seconds()))
    idle_seconds = max(0, int((now - paper.updated_at).total_seconds()))
    progress = {
        "stage": paper.status,
        "stage_label": Paper.Status(paper.status).label,
        # Paper.created_at survives retries and manual re-segmentation.  It is
        # the task creation time, not the start of the current processing run.
        "task_created_at": paper.created_at.isoformat(),
        "last_update_at": paper.updated_at.isoformat(),
        "elapsed_seconds": elapsed_seconds,
        "idle_seconds": idle_seconds,
        "determinate": False,
        "completed": None,
        "total": None,
        "unit": "",
    }
    ahead = (
        Paper.objects.filter(status__in=_ACTIVE_PAPER_STATUSES, created_at__lt=paper.created_at)
        .exclude(pk=paper.pk)
        .count()
    )
    if paper.status == Paper.Status.QUEUED:
        progress["queue_ahead"] = ahead
    elif ahead and paper.status in (Paper.Status.PARSING, Paper.Status.SEGMENTING):
        # The worker's parse lane sends later papers to MinerU while an
        # earlier one is read; such a paper then waits for its turn.
        progress["queue_ahead"] = ahead
        progress["parsed_ahead"] = True
    if paper.status == Paper.Status.QUEUED:
        pass
    elif paper.status == Paper.Status.PARSING:
        chunks = list(paper.import_chunks.order_by("sequence"))
        if chunks:
            parsed = sum(chunk.status == ImportChunk.Status.PARSED for chunk in chunks)
            active = [
                {"sequence": chunk.sequence, "page_start": chunk.source_page_start, "page_end": chunk.source_page_end}
                for chunk in chunks
                if chunk.status == ImportChunk.Status.PARSING
            ]
            progress.update(
                {
                    "determinate": True,
                    "completed": parsed,
                    "total": len(chunks),
                    "unit": "chunk",
                    "chunks": {
                        "parsed": parsed,
                        "parsing": sum(chunk.status == ImportChunk.Status.PARSING for chunk in chunks),
                        "queued": sum(chunk.status == ImportChunk.Status.QUEUED for chunk in chunks),
                        "failed": sum(chunk.status == ImportChunk.Status.FAILED for chunk in chunks),
                        "active_ranges": active,
                    },
                }
            )
        else:
            # 1.10.6: one file at MinerU — show what MinerU says (queueing, page n of N…).
            note = mineru.read_state(paper_dir(paper) / mineru.MINERU_STATE_FILE)
            if note:
                progress["mineru"] = note
                if note["state"] == "running" and note.get("total_pages"):
                    progress.update(
                        {"determinate": True, "completed": note["pages"], "total": note["total_pages"], "unit": "page"}
                    )
    elif paper.status == Paper.Status.READING and paper.total:
        progress.update({"determinate": True, "completed": paper.progress, "total": paper.total, "unit": "question"})
        # A measured estimate, not a promise: the pace between the first and
        # the latest finished card of this run.  Needs a few finished cards.
        finished = paper.questions.exclude(state__in=[Question.State.WAITING, Question.State.READING]).aggregate(
            first=models.Min("updated_at"), last=models.Max("updated_at"), count=models.Count("id")
        )
        remaining = max(0, paper.total - paper.progress)
        if remaining and finished["count"] >= 4 and finished["first"] and finished["last"]:
            span = (finished["last"] - finished["first"]).total_seconds()
            if span > 0:
                pace = span / (finished["count"] - 1)
                progress["eta_seconds"] = int(min(24 * 3600, remaining * pace))
    if paper.status == Paper.Status.READING:
        plan = paper.processing_plan or {}
        if plan.get("mode") == "vision_direct" and plan.get("figure_followup"):
            progress["vision_direct_followup"] = True
            note = mineru.read_state(paper_dir(paper) / mineru.MINERU_STATE_FILE)
            if note:
                progress["mineru"] = note
    return progress


def _is_single_image_paper(paper: Paper) -> bool:
    return paper.kind == "image" and len(paper.pages or []) == 1


def _flag_is_split_pending(flag: object) -> bool:
    text = str(flag or "")
    return text == FLAG_SPLIT_RANGE_PENDING or ("MinerU" in text and "后台" in text and "范围" in text)


def _paper_pending_flag_counts(paper: Paper, *, rows: list[Question] | None = None) -> tuple[int, int]:
    """Count ready-paper cards still awaiting background MinerU split-range or figure attach."""
    if rows is not None:
        flag_lists = [getattr(row, "flags", None) for row in rows]
    elif _is_single_image_paper(paper):
        flag_lists = list(paper.questions.values_list("flags", flat=True))
    else:
        return 0, 0
    split_count = 0
    parallel_count = 0
    for flags in flag_lists:
        if not flags:
            continue
        if any(_flag_is_split_pending(flag) for flag in flags):
            split_count += 1
        if FLAG_PARALLEL_FIGURE_PENDING in flags:
            parallel_count += 1
    return split_count, parallel_count


def _background_processing_json(paper: Paper, *, rows: list[Question] | None = None) -> dict | None:
    """Expose live progress while a ``ready`` paper still has background MinerU/FigureJob work."""
    if paper.status != Paper.Status.READY:
        return None
    split_count, parallel_count = _paper_pending_flag_counts(paper, rows=rows)
    active_jobs = list(
        FigureJob.objects.filter(paper=paper, status__in=figure_jobs.ACTIVE_STATUSES).values(
            "kind", "created_at", "updated_at"
        )
    )
    if not split_count and not parallel_count and not active_jobs:
        return None
    mineru_jobs = sum(1 for item in active_jobs if item["kind"] == FigureJob.Kind.MINERU_FOLLOWUP)
    classify_jobs = sum(1 for item in active_jobs if item["kind"] == FigureJob.Kind.CLASSIFY_BIND)
    if split_count:
        phase = "split_range"
    elif mineru_jobs or parallel_count:
        phase = "mineru_followup"
    else:
        phase = "classify_bind"
    now = timezone.now()
    job_starts = [item["created_at"] for item in active_jobs if item.get("created_at")]
    job_updates = [item["updated_at"] for item in active_jobs if item.get("updated_at")]
    stage_started = min(job_starts) if job_starts else (paper.updated_at or paper.created_at)
    last_update = max([paper.updated_at or paper.created_at, *job_updates])
    payload: dict = {
        "phase": phase,
        "vision_direct": (paper.processing_plan or {}).get("mode") == "vision_direct",
        "split_range_count": split_count,
        "parallel_figure_count": parallel_count,
        "figure_job_count": len(active_jobs),
        "mineru_job_count": mineru_jobs,
        "classify_job_count": classify_jobs,
        "task_created_at": paper.created_at.isoformat(),
        "stage_started_at": stage_started.isoformat(),
        "last_update_at": last_update.isoformat(),
        "elapsed_seconds": max(0, int((now - paper.created_at).total_seconds())),
        "stage_elapsed_seconds": max(0, int((now - stage_started).total_seconds())),
        "idle_seconds": max(0, int((now - last_update).total_seconds())),
    }
    if split_count or parallel_count or mineru_jobs:
        note = mineru.read_state(paper_dir(paper) / mineru.MINERU_STATE_FILE)
        if note:
            payload["mineru"] = note
    return payload


# Whether each card's approval still holds and whether its figures block it,
# remembered per card against the card's raw database row (1.10.3).  The paper
# list is fetched every 15 seconds and every tick returns the paper's counts;
# for a 600-card textbook working these out again decoded every card's saved
# readings and took a second or more each time.  Any change to the row, the
# paper's name or the card's group gives a new fingerprint, so a stale answer
# is never reused.
_VERDICTS: OrderedDict[int, tuple[str, str, bool, bool, bool]] = OrderedDict()
_VERDICTS_LIMIT = 50_000
_VERDICTS_LOCK = threading.Lock()


def _live_publications(paper: Paper) -> dict[int, PublishedQuestion]:
    """The version the library is currently serving for each card, newest first."""
    latest: dict[int, PublishedQuestion] = {}
    for publication in PublishedQuestion.objects.filter(
        paper=paper, status=PublishedQuestion.Status.PUBLISHED
    ).order_by("question_id", "-version"):
        latest.setdefault(publication.question_id, publication)
    return latest


def _strip_obsolete_second_read_flags(question: Question, review: dict | None) -> None:
    """序列化与状态统计时即时剔除历史遗留的已取消警告旗标。"""
    raw_flags = list(getattr(question, "flags", None) or [])
    cleaned = [flag for flag in raw_flags if not library.is_obsolete_review_flag(flag)]
    if len(cleaned) == len(raw_flags):
        return
    question.flags = cleaned
    if (
        getattr(question, "state", None) == Question.State.YELLOW
        and not cleaned
        and not blocks_approval(review)
        and not library.type_blocks_approval(question)
        and not getattr(question, "error", "")
        and getattr(question, "body_mode", "text") != "source_image"
    ):
        question.state = Question.State.GREEN


def _verdict(
    row: Question, live: PublishedQuestion | None = None, *, active_job: bool | None = None
) -> tuple[str, bool, bool, bool]:
    """(state, approval current, figures block approval, in the library as shown).

    The state is read after the figure review: a review saved under an older
    rule can turn a yellow card green on screen (“已自动排除疑似多余图”), and the
    counts must say the same.  The last flag is what settles a card: it is in the
    library *and* the library holds exactly what is on screen, so there is
    nothing left for the teacher to look at.  A card edited after it was
    published hashes differently and stays unsettled on purpose.
    """
    review = source_images.review(row)
    _strip_obsolete_second_read_flags(row, review)
    if active_job is None:
        active_job = figure_jobs.has_active_job(row.pk, paper_id=row.paper_id)
    approved, blocked = library.approval_is_current(row), blocks_approval(review) or bool(active_job)
    settled = live is not None and live.content_hash == library.content_hash(library.final_content(row))
    return row.state, approved, blocked, settled


def card_verdicts(paper: Paper, rows: list[Question] | None = None) -> list[tuple[int, str, bool, bool, bool]]:
    """(id, state, approval current, figures block approval, settled) for each card."""
    live = _live_publications(paper)
    active_ids = figure_jobs.active_question_ids(paper.pk)
    if rows is not None:
        with reusing_reviews():
            return [(row.pk, *_verdict(row, live.get(row.pk), active_job=row.pk in active_ids)) for row in rows]
    json_fields = [field.attname for field in Question._meta.concrete_fields if isinstance(field, models.JSONField)]
    plain_fields = [
        field.attname for field in Question._meta.concrete_fields if not isinstance(field, models.JSONField)
    ]
    raw = list(
        paper.questions.annotate(**{f"raw_{name}": Cast(name, models.TextField()) for name in json_fields}).values_list(
            *plain_fields, *[f"raw_{name}" for name in json_fields]
        )
    )
    groups = {group.pk: (group.title, group.sequence) for group in paper.question_groups.all()}
    pk_at, group_at = (plain_fields.index(name) for name in ("id", "group_id"))

    # The library copy is part of the answer, so a card that was published (or
    # withdrawn) must not be answered from a cache entry taken before it was.
    def served(pk: int) -> tuple:
        publication = live.get(pk)
        return () if publication is None else (publication.pk, publication.version, publication.content_hash)

    fingerprints = {
        row[pk_at]: hashlib.sha1(
            repr(
                (row, groups.get(row[group_at]), paper.display_name, served(row[pk_at]), row[pk_at] in active_ids)
            ).encode()
        ).hexdigest()
        for row in raw
    }
    known: dict[int, tuple[str, bool, bool, bool]] = {}
    with _VERDICTS_LOCK:
        for pk, fingerprint in fingerprints.items():
            held = _VERDICTS.get(pk)
            if held and held[0] == fingerprint:
                known[pk] = held[1:]
                _VERDICTS.move_to_end(pk)
    missing = [pk for pk in fingerprints if pk not in known]
    if missing:
        with reusing_reviews():
            for start in range(0, len(missing), 500):
                for row in paper.questions.select_related("paper", "group").filter(pk__in=missing[start : start + 500]):
                    known[row.pk] = _verdict(row, live.get(row.pk), active_job=row.pk in active_ids)
        with _VERDICTS_LOCK:
            for pk in missing:
                if pk in known:
                    _VERDICTS[pk] = (fingerprints[pk], *known[pk])
                    _VERDICTS.move_to_end(pk)
            while len(_VERDICTS) > _VERDICTS_LIMIT:
                _VERDICTS.popitem(last=False)
    return [(row[pk_at], *known[row[pk_at]]) for row in raw if row[pk_at] in known]


def paper_json(
    paper: Paper, *, with_counts: bool = True, rows: list[Question] | None = None, skip_refresh: bool = False
) -> dict:
    # Model/legacy writes advance the shared token independently of this
    # object's age. A response must expose the current token, not a stale one.
    if not skip_refresh:
        paper.refresh_from_db(fields=["layout_revision", "layout_page_epoch"])
    info = paper.photos or {}
    quota_paused = paper.status == Paper.Status.FAILED and paper.error == readers.TOKEN_PLAN_EXHAUSTED_MESSAGE
    stopped = paper.status == Paper.Status.FAILED and paper.error == mineru.STOPPED_MESSAGE
    plan = dict(paper.processing_plan or {})
    completeness = plan.get("completeness")
    if not skip_refresh and isinstance(completeness, dict):
        estimated = completeness.get("estimated_total")
        live_cards = len(rows) if rows is not None else paper.questions.filter(deleted_at__isnull=True).count()
        if isinstance(estimated, int) and live_cards >= estimated:
            # The gap may have been filled by hand after the last auto run; the
            # old “可能漏题” line must not outlive the cards it complained about.
            plan["warnings"] = [
                warning for warning in (plan.get("warnings") or []) if not str(warning).startswith("按题号推断")
            ]
    data = {
        "id": str(paper.id),
        "name": paper.display_name,
        "filename": paper.filename,
        "original_filename": paper.filename,
        "kind": paper.kind,
        "status": paper.status,
        "material_type": paper.material_type,
        "archived": paper.archived,
        "folder_hidden": paper.folder_hidden,
        "layout_revision": paper.layout_revision,
        "layout_page_epoch": paper.layout_page_epoch,
        "status_label": "额度不足，已暂停"
        if quota_paused
        else "已停止"
        if stopped
        else Paper.Status(paper.status).label,
        "recoverable_pause": quota_paused,
        "stopped": stopped,
        "progress": paper.progress,
        "total": paper.total,
        "trash_count": question_layout.ordinary_deleted(paper).count(),
        "error": paper.error,
        "notes": [*(info.get("notes") or []), *paper.notes],
        "pages": paper.pages,
        "structure": paper.structure or {},
        "processing_plan": plan,
        "parse_mode": plan.get("mode", "mineru"),
        "can_resume_split_mineru": not skip_refresh
        and paper.status in {Paper.Status.READY, Paper.Status.FAILED}
        and can_resume_split_mineru(paper),
        "has_mineru_blocks": has_mineru_source(paper) if not skip_refresh else None,
        "demo": demo.is_demo(paper),
        "structure_conflict": paper.status == Paper.Status.NEEDS_GROUPING,
        "suggested_groups": (paper.structure or {}).get("suggested_groups") or [],
        "question_groups": [
            {
                "id": group.pk,
                "title": group.display_title(),
                "sequence": group.sequence,
                "pages": list((group.metadata or {}).get("pages") or []),
                # The range of question numbers this scope covers in the
                # original paper. Cards are numbered from one inside every
                # scope, so this is the only way to tell which scope comes
                # later on a shared page.
                "seq_start": (group.metadata or {}).get("seq_start"),
                "seq_end": (group.metadata or {}).get("seq_end"),
            }
            for group in paper.question_groups.order_by("sequence", "id")
        ],
        "pages_version": photos.order_version(info),
        "imported_from_m3": bool(paper.imported_from),
        "created_at": paper.created_at.isoformat(),
        "latest_published_at": (
            latest_pub.isoformat()
            if (
                latest_pub := PublishedQuestion.objects.filter(paper=paper, status=PublishedQuestion.Status.PUBLISHED)
                .aggregate(latest=models.Max("published_at"))
                .get("latest")
            )
            else None
        ),
        "processing": _processing_json(paper),
        "background_processing": _background_processing_json(paper, rows=rows),
        # 录题助手任务（没有跑过就为 null）：试卷页要据此提示「工作中/已暂停/失败」，
        # 否则后台在跑、页面却在催手工框题，老师会以为助手没在干活。
        "intake": _intake_json(paper),
        "photos": {
            "count": len(info.get("files", [])),
            "names": [info["files"][index]["name"] for index in info.get("order", [])],
            # 每一页上印的题号范围 [起, 止]；没找到题号为 null；还没解析完时整个为 null。
            "ranges": [info["ranges"].get(str(index)) for index in info["order"]] if info.get("ranges") else None,
            "check": info.get("check", ""),
            "manual": bool(info.get("manual")),
        }
        if info
        else None,
    }
    if with_counts:
        # ``rows``: the cards the caller already loaded (the review page), so they are not read twice.
        verdicts = card_verdicts(paper, rows)
        rows = [SimpleNamespace(pk=pk, state=state) for pk, state, _approved, _blocked, _settled in verdicts]
        approved_ids = {pk for pk, _state, approved, _blocked, _settled in verdicts if approved}
        figure_blocked_ids = {pk for pk, _state, _approved, blocked, _settled in verdicts if blocked}
        # A card the library already serves exactly as it appears is finished:
        # it must not keep being counted as “N 张要看”, or the same paper says
        # “已入库 10” and “3 张要看” on the same line.
        settled_ids = {pk for pk, _state, _approved, _blocked, settled in verdicts if settled}
        # ``published`` stays “the library holds a record of it”: deleting a task
        # that has one is refused so the source stays traceable.  ``settled`` is
        # the stronger claim the card prints — the library holds *exactly* what
        # is on screen, so there is nothing left to look at.
        published = (
            PublishedQuestion.objects.filter(paper=paper, status=PublishedQuestion.Status.PUBLISHED)
            .values("question_id")
            .distinct()
            .count()
        )
        pending = approved_ids | settled_ids
        waiting = sum(1 for r in rows if r.state in (Question.State.WAITING, Question.State.READING))
        data["counts"] = {
            "total": len(rows),
            "green": sum(
                1
                for r in rows
                if r.state == Question.State.GREEN
                and r.pk not in approved_ids
                and r.pk not in figure_blocked_ids
                and r.pk not in settled_ids
            ),
            "yellow": sum(
                1
                for r in rows
                if (r.state == Question.State.YELLOW or r.pk in figure_blocked_ids) and r.pk not in pending
            ),
            "red": sum(1 for r in rows if r.state == Question.State.RED and r.pk not in pending),
            "waiting": waiting,
            "approved": len(approved_ids),
            "settled": len(settled_ids),
            "published": published,
            # 「不用再看」/「还要看」是试卷列表和审核页共用的唯一口径：
            # 打了勾的、或者题库里已经原样放着的，算不用再看；还在识读的谁都没看过，
            # 两边都不算；剩下的——识读干净的、识读有疑问的、识读失败的——都要人看一眼。
            # 列表和审核页各自数一遍就会出现「列表说 4 张要看、进去却是 25 张要看」。
            "done": len(pending),
            "todo": max(0, len(rows) - len(pending) - waiting),
        }
    return data


def _reading(value: dict) -> dict:
    value = fix_reading_symbols(value)
    return {
        k: value.get(k)
        for k in (
            "engine",
            "stem",
            "options",
            "option_count",
            "error",
            "witness",
            "chosen",
            "objections",
            "agrees",
            "witness_score",
            "answers",
            "spotwise",
            "unverified",
            "recheck",
            "mode",
        )
        if k in value
    }


_NO_FIGURE_JOB = object()


def question_json(
    question: Question,
    table_blocks: list[dict] | None = None,
    guard_reason: str | None = None,
    similarity_matches: list[dict] | None = None,
    figure_job=_NO_FIGURE_JOB,
    live_question_count: int | None = None,
) -> dict:
    # Figure-policy upgrades deliberately adjust this instance for display
    # without persisting it. The mutation precondition must name saved evidence
    # before those derived state/flag/review changes occur.
    layout_fingerprint = question_layout.fingerprint(question)
    figure_review = source_images.review(question)
    _strip_obsolete_second_read_flags(question, figure_review)
    if table_blocks is None and question.figures:
        table_blocks = tables.table_blocks(question.paper)
    valid_candidate_keys = _candidate_keys(question)
    if isinstance(figure_review, dict) and "ignored_candidates" in figure_review:
        raw = figure_review.get("ignored_candidates")
        raw = raw if isinstance(raw, list) else []
        kept = [value for value in raw if isinstance(value, str) and value in valid_candidate_keys]
        # 1.25.97：原卷里还在、但已经不在本题范围内的图，"与本题无关"这个判断仍然算数 ——
        # 以前这里直接把它丢掉，老师标过的"无关"会悄悄消失，下次重算又冒出来。
        if any(isinstance(value, str) and value not in valid_candidate_keys for value in raw):
            known_anywhere = valid_candidate_keys | paper_candidate_keys(question.paper)
            kept = [value for value in raw if isinstance(value, str) and value in known_anywhere]
        ignored = sorted(set(kept))
        figure_review = {**figure_review, "ignored_candidates": ignored, "excluded_count": len(ignored)}
    if isinstance(figure_review, dict) and "candidate_unclassified" in (figure_review.get("signals") or []):
        details = _unclassified_candidate_details(
            question, ignored_candidates=_saved_ignored_candidates(question, figure_review)
        )
        figure_review = {**figure_review, "unclassified_candidates": details, "unclassified_count": len(details)}
    approval_valid = library.approval_is_current(question)
    figures = []
    for index, figure in enumerate(question.figures):
        digest = library.figure_cache_digest(figure, 10)
        shown_figure = {**figure}
        if shown_figure.get("candidate_key") not in valid_candidate_keys:
            shown_figure.pop("candidate_key", None)
        if "parts" in shown_figure:
            shown_figure["parts"] = [
                {
                    "page_idx": part["page_idx"],
                    "bbox": part["bbox"],
                    **(
                        {"candidate_key": part["candidate_key"]}
                        if part.get("candidate_key") in valid_candidate_keys
                        else {}
                    ),
                }
                for part in (figure.get("parts") or [])
                if isinstance(part, dict) and "page_idx" in part and "bbox" in part
            ]
        # MinerU read this crop as a table: it can become a text table.
        if table_blocks and tables.table_for_figure(question.paper, figure, table_blocks):
            shown_figure["table"] = True
        figures.append({**shown_figure, "url": f"/api/questions/{question.id}/figures/{index}?v={digest}"})
    question_images = []
    if source_images.is_image(question) or question.processing_mode == "manual":
        try:
            question_images = source_images.assets(question)
        except (OSError, ValueError, IndexError, RuntimeError):
            pass  # Missing originals block approval, but the task remains editable.
    suggestion = deepcopy(question.ocr_suggestion or {})
    if suggestion.get("revision") == question.content_revision:
        suggestion["figures"] = [
            {**figure, "url": f"/api/questions/{question.pk}/ocr-figures/{index}?v={question.content_revision}"}
            for index, figure in enumerate(suggestion.get("figures") or [])
        ]
    else:
        suggestion = {}
    job = figure_jobs.latest_job_for_question(question.pk) if figure_job is _NO_FIGURE_JOB else figure_job
    if (
        job is not None
        and job.status == FigureJob.Status.FAILED
        and not figure_jobs.failed_job_is_actionable(question, job)
    ):
        job = None
    job_pending = bool(job is not None and job.status in figure_jobs.ACTIVE_STATUSES)
    publication = library.publication_state(question)
    can_mineru_followup = figure_jobs.can_mineru_figure_followup(
        question,
        figure_review=figure_review,
        live_question_count=live_question_count,
        has_active=job_pending,
        is_published=publication is not None,
    )
    # 旧版公式降级成解析原图（Word 直读）：审核页展开答案与解析时按【公式N】行内还原。
    # 只发元数据 + 取图 URL，原图字节由 question_solution_figure 按需读。
    solution_figures = []
    if isinstance(question.read_a, dict):
        raw_solution_figs = question.read_a.get("solution_figures") or []
        if isinstance(raw_solution_figs, list):
            for sol_index, sol_item in enumerate(raw_solution_figs):
                if not isinstance(sol_item, dict):
                    continue
                sol_name = sol_item.get("file")
                sol_sha = sol_item.get("sha256")
                if not isinstance(sol_name, str) or not re.fullmatch(r"[A-Za-z0-9_.-]{1,80}", sol_name):
                    continue
                sol_entry = {
                    "url": f"/api/questions/{question.id}/solution-figures/{sol_index}?v={str(sol_sha or '')[:12]}"
                }
                sol_seq = sol_item.get("formula_seq")
                if isinstance(sol_seq, int) and not isinstance(sol_seq, bool) and sol_seq > 0:
                    sol_entry["formula_seq"] = sol_seq
                for sol_key in ("width", "height", "display_w_pt", "display_h_pt"):
                    sol_num = sol_item.get(sol_key)
                    if isinstance(sol_num, (int, float)) and not isinstance(sol_num, bool) and sol_num > 0:
                        sol_entry[sol_key] = (
                            int(sol_num) if sol_key in ("width", "height") else round(float(sol_num), 2)
                        )
                solution_figures.append(sol_entry)
    return {
        "id": question.id,
        "source_key": str(question.source_key),
        "number": question.number,
        "color_index": question.color_index,
        "layout_fingerprint": layout_fingerprint,
        "body_mode": question.body_mode,
        "processing_mode": question.processing_mode,
        "content_revision": question.content_revision,
        "ocr_suggestion": suggestion,
        "ocr_pending": question.ocr_pending,
        "question_images": question_images,
        "group": (
            {"id": question.group_id, "title": question.group.display_title(), "sequence": question.group.sequence}
            if question.group_id
            else None
        ),
        "section": question.section,
        "question_type": question.question_type,
        "regions": question.regions,
        "regions_changed": question.regions != question.regions_auto,
        "start_source": question.start_source,
        "source_kind": question.source_kind,
        "source_anchor_seq": question.source_anchor_seq,
        "figure_candidates": question.figure_candidates,
        "figures": figures,
        "figure_review": figure_review,
        "figure_job": figure_jobs.job_summary(job),
        "figure_job_pending": job_pending,
        "can_mineru_figure_followup": can_mineru_followup,
        "figure_blocked": blocks_approval(figure_review) or job_pending,
        # 后台补图/切范围时前端据此继续轮询；不要再靠提示文字的写法判断。
        "parallel_figure_pending": FLAG_PARALLEL_FIGURE_PENDING in (question.flags or []),
        "split_range_pending": FLAG_SPLIT_RANGE_PENDING in (question.flags or []),
        "stem": question.stem,
        "options": question.options,
        "text_source": question.text_source,
        "state": question.state,
        "flags": question.flags,
        "error": question.error,
        "edited": question.edited,
        "approved": approval_valid,
        "approval_valid": approval_valid,
        "approval_stale": bool(question.approved and not approval_valid),
        # human = 人对照原卷打的勾；ai = AI 助手打的勾（显示成“AI 已通过 · 待你核对”）。
        "approved_by": library.approval_source(question),
        "approval_agent": question.approval_agent if library.approval_source(question) == "ai" else "",
        "approved_at": question.approved_at.isoformat() if question.approved_at else None,
        "answer": question.answer,
        "analysis": question.analysis,
        "solution_figure_count": len((question.read_a or {}).get("solution_figures") or [])
        if isinstance(question.read_a, dict)
        else 0,
        "solution_figures": solution_figures,
        "origin": question.origin,
        "links": question_links.normalize_links(question.links),
        "display_name": str(question.display_name or ""),
        "note": str(question.note or ""),
        # 审核页顺手打的知识点与评分（草稿态）。入库后它们变成正式标签与 difficulty_stars。
        "intake_tags": [str(value) for value in (question.intake_tag_ids or []) if str(value).strip()],
        "intake_stars": question.intake_stars if question.intake_stars in (1, 2, 3, 4, 5) else None,
        "type_blocked": library.type_blocks_approval(question),
        "reads": {"a": _reading(question.read_a), "b": _reading(question.read_b), "c": _reading(question.read_c)},
        "doubt_recheck": doubt_recheck.latest_json(question),
        # 1.10.2: the spots “MinerU 读法不同” names — boxed on the crop, marked in the text.
        "check_spots": check_spots(question),
        # 1.10.2: 框选识读 — the last region a person asked to read on its own.
        "region_read": region_reads.latest_json(question),
        "publication": publication,
        # 1.26.47：这道题还能不能让 AI 识读。页面照着做，事前就把话说清楚，
        # 不用等点了之后弹一条红条说不行。
        "cut_reading_guard": cut_guard.guard_json(question, guard_reason),
        "similarity_matches": similarity_matches if similarity_matches is not None else [],
        "bind_variant_pub_id": (question.read_a or {}).get("bind_variant_pub_id")
        if isinstance(question.read_a, dict)
        else None,
    }


_QUESTION_MUTATION_STATUSES = {Paper.Status.READY}


def _question_first_page(question) -> int | None:
    """这道题在原卷的第几页（一基）。没有原图位置就没有页码。

    页码只认一条规矩（library.first_page）：书上第一次出现的那一页。
    """
    return library.first_page(question.regions)


def _question_trash_json(batch: QuestionDeletionBatch) -> dict:
    rows = list(
        Question.all_objects.filter(paper_id=batch.paper_id, deletion_batch=batch, deleted_at__isnull=False)
        .select_related("group")
        .order_by("group__sequence", "number", "id")
    )
    return {
        "id": str(batch.pk),
        "origin": batch.origin,
        "reason": batch.reason,
        "created_at": batch.created_at.isoformat(),
        "restored_at": batch.restored_at.isoformat() if batch.restored_at else None,
        "count": len(rows),
        "questions": [
            {
                "id": question.pk,
                "number": question.number,
                "group": (
                    {
                        "id": question.group_id,
                        "title": question.group.display_title(),
                        "sequence": question.group.sequence,
                    }
                    if question.group_id
                    else None
                ),
                "section": question.section,
                "source_kind": question.source_kind,
                "page": _question_first_page(question),
                "stem": question.stem[:160],
                "deleted_at": question.deleted_at.isoformat(),
            }
            for question in rows
        ],
    }


def _sync_paper_question_counts(paper: Paper) -> None:
    """Keep the persisted progress fields aligned with the visible cards."""
    active = paper.questions.all()
    paper.total = active.count()
    paper.progress = active.exclude(state__in=[Question.State.WAITING, Question.State.READING]).count()
    paper.updated_at = timezone.now()
    paper.save(update_fields=["total", "progress", "updated_at"])


def _soft_delete_questions(paper: Paper, question_ids: list[int]) -> tuple[QuestionDeletionBatch, int]:
    """Delete one user-selected set, returning its undo batch.

    An identical retry returns the original batch rather than creating another
    recycle-bin entry.  Mixing visible and already-deleted cards is rejected so
    a stale browser can never delete more than the user actually selected.
    """
    with transaction.atomic():
        paper = get_object_or_404(Paper.objects.select_for_update(), pk=paper.pk)
        if paper.status not in _QUESTION_MUTATION_STATUSES:
            raise ValueError("只有待终审状态可以删除题卡；处理中或失败的任务不能修改")
        rows = list(
            Question.all_objects.select_for_update().select_related("paper", "group").filter(pk__in=question_ids)
        )
        if len(rows) != len(question_ids) or any(row.paper_id != paper.pk for row in rows):
            raise LookupError("所选题卡不存在，或不属于当前任务")
        deleted_rows = [row for row in rows if row.deleted_at is not None]
        if deleted_rows:
            batch_ids = {row.deletion_batch_id for row in rows}
            if len(deleted_rows) == len(rows) and len(batch_ids) == 1 and None not in batch_ids:
                batch = QuestionDeletionBatch.objects.select_for_update().get(pk=batch_ids.pop())
                if sorted(question_ids) == sorted(batch.question_ids):
                    return batch, 0
            raise ValueError("所选题卡中包含已经删除的项目，请刷新页面后重试")
        if any(row.state in {Question.State.WAITING, Question.State.READING} or row.reread_requested for row in rows):
            raise ValueError("所选题卡仍在识读或等待重读，请完成处理后再删除")
        if PublishedQuestion.objects.filter(
            question_id__in=question_ids, status=PublishedQuestion.Status.PUBLISHED
        ).exists():
            raise ValueError("所选题卡中有已经入库的题目，请先在正式题库中撤回")

        batch = QuestionDeletionBatch.objects.create(paper=paper, question_ids=sorted(question_ids))
        deleted_at = timezone.now()
        Question.all_objects.filter(pk__in=question_ids).update(deleted_at=deleted_at, deletion_batch=batch)
        for qid in question_ids:
            figure_jobs.cancel_for_question(qid, reason="题目已删除")
        question_layout.bump(paper.pk)
        _sync_paper_question_counts(paper)
    return batch, len(rows)


# ---------------------------------------------------------------- 页面与静态文件（迁至 system_views.py）
from .system_views import (  # noqa: F401
    _asset_version,
    _asset_version_cache,
    _etag_for,
    _file,
    _frontend,
    _page,
    api_redesign_styles,
    app_icon_256,
    app_script,
    browser_interactions_script,
    exam_export_script,
    exam_layout_script,
    export_settings_script,
    favicon,
    favicon_ico,
    health,
    index_page,
    internal_checkpoint,
    js_draw_asset,
    katex_asset,
    lan_access_script,
    library_ai_script,
    library_answer_editor_script,
    library_diff_script,
    library_page,
    library_question_editor_script,
    library_question_viewer_script,
    library_reading_styles,
    library_script,
    library_solutions_script,
    library_styles,
    library_tag_manager_script,
    library_tag_manager_styles,
    library_tag_map_script,
    library_tag_map_styles,
    library_toc_script,
    library_transfer_script,
    library_workspace_script,
    pair_page,
    render_script,
    site_drawer_script,
    startup_hint_script,
    startup_hint_styles,
    styles,
    ui_bridge_script,
)

# ---------------------------------------------------------------- 状态


def _short_sig(raw: object) -> str:
    return hashlib.sha1(repr(raw).encode("utf-8")).hexdigest()[:16]


def sync_revision(request):
    """返回轻量级全局变更签名，供工作台与录题页检测外部写入。"""
    if request.method != "GET":
        return HttpResponseNotAllowed(["GET"])
    from . import library_folders

    p_agg = Paper.objects.aggregate(
        cnt=models.Count("id"),
        active=models.Count("id", filter=models.Q(archived=False)),
        ready=models.Count("id", filter=models.Q(status=Paper.Status.READY)),
        failed=models.Count("id", filter=models.Q(status=Paper.Status.FAILED)),
        max_upd=models.Max("updated_at"),
        sum_rev=models.Sum("layout_revision"),
        sum_prog=models.Sum("progress"),
        sum_tot=models.Sum("total"),
    )
    q_agg = Question.all_objects.aggregate(
        cnt=models.Count("id"),
        active=models.Count("id", filter=models.Q(deleted_at__isnull=True)),
        max_upd=models.Max("updated_at"),
        sum_rev=models.Sum("content_revision"),
    )
    fj_agg = FigureJob.objects.aggregate(
        cnt=models.Count("id"),
        active=models.Count("id", filter=models.Q(status__in=figure_jobs.ACTIVE_STATUSES)),
        max_upd=models.Max("updated_at"),
    )
    pub_agg = PublishedQuestion.objects.aggregate(
        live=models.Count("id", filter=models.Q(status=PublishedQuestion.Status.PUBLISHED)),
        withdrawn=models.Count("id", filter=models.Q(status=PublishedQuestion.Status.WITHDRAWN)),
        superseded=models.Count("id", filter=models.Q(status=PublishedQuestion.Status.SUPERSEDED)),
        max_pub=models.Max("published_at"),
        max_w=models.Max("withdrawn_at"),
        sum_ver=models.Sum("version"),
        sum_tag_rev=models.Sum("tag_revision"),
    )
    assign_agg = LibraryTagAssignment.objects.aggregate(cnt=models.Count("id"), max_upd=models.Max("updated_at"))
    sol_agg = LibrarySolution.objects.aggregate(cnt=models.Count("id"))
    cat_rev = LibraryTagCatalogue.objects.filter(pk=1).values_list("revision", flat=True).first() or 1
    tag_agg = LibraryTag.objects.aggregate(cnt=models.Count("id"), max_upd=models.Max("updated_at"))
    rel_cnt = LibraryTagRelation.objects.count()

    p_sig = _short_sig(
        (
            p_agg["cnt"] or 0,
            p_agg["active"] or 0,
            p_agg["ready"] or 0,
            p_agg["failed"] or 0,
            p_agg["max_upd"].isoformat() if p_agg["max_upd"] else "",
            p_agg["sum_rev"] or 0,
            p_agg["sum_prog"] or 0,
            p_agg["sum_tot"] or 0,
            q_agg["cnt"] or 0,
            q_agg["active"] or 0,
            q_agg["max_upd"].isoformat() if q_agg["max_upd"] else "",
            q_agg["sum_rev"] or 0,
            fj_agg["cnt"] or 0,
            fj_agg["active"] or 0,
            fj_agg["max_upd"].isoformat() if fj_agg["max_upd"] else "",
        )
    )
    l_sig = _short_sig(
        (
            pub_agg["live"] or 0,
            pub_agg["withdrawn"] or 0,
            pub_agg["superseded"] or 0,
            pub_agg["max_pub"].isoformat() if pub_agg["max_pub"] else "",
            pub_agg["max_w"].isoformat() if pub_agg["max_w"] else "",
            pub_agg["sum_ver"] or 0,
            pub_agg["sum_tag_rev"] or 0,
            assign_agg["cnt"] or 0,
            assign_agg["max_upd"].isoformat() if assign_agg["max_upd"] else "",
            sol_agg["cnt"] or 0,
        )
    )
    f_sig = _short_sig(library_folders.revision_signature())
    t_sig = _short_sig(
        (cat_rev, tag_agg["cnt"] or 0, tag_agg["max_upd"].isoformat() if tag_agg["max_upd"] else "", rel_cnt)
    )
    combined = _short_sig((p_sig, l_sig, f_sig, t_sig))
    response = JsonResponse({"papers": p_sig, "library": l_sig, "folders": f_sig, "tags": t_sig, "combined": combined})
    response["Cache-Control"] = "no-store"
    return response


def assistant_capabilities(request):
    """Read-only desktop facts. Never create pairing codes or start a sidecar."""
    from . import lan_access, lan_server, plugins

    if request.method != "GET" or getattr(request, "lan_device", None):
        return JsonResponse({"error": "local_only"}, status=403)
    enabled = lan_access.is_enabled()
    listening = bool(lan_server.status()["active"])
    companion = "tiyouju-companion"
    response = JsonResponse(
        {
            "schema_version": 1,
            "app_version": APP_VERSION,
            "lan": {
                "enabled": enabled,
                "listening": listening,
                "whiteboard_write": enabled and lan_access.is_whiteboard_write_enabled(),
            },
            "companion": {
                "enabled": plugins.is_companion_enabled(),
                "installed_version": plugins.get_plugin_version(companion),
            },
            "features": ["eagle_lan", "word_tab_options", "whiteboard_journal", "agent_server_export", "fast_intake"],
        }
    )
    response["Cache-Control"] = "no-store"
    return response


def status(request):
    try:
        applied_preferences = preferences.load_applied_configuration()
    except preferences.PreferenceError:
        applied_preferences = None
    checker = readers.checker_engine(applied_preferences)
    primary = readers.primary_engine(applied_preferences)
    readiness = readers.primary_readiness(applied_preferences)
    arbiter = readers.arbiter_engine(primary, checker, applied_preferences)
    engines = readers.engine_settings(applied_preferences)
    try:
        saved_preferences = preferences.load_configuration() if preferences.preference_path().is_file() else None
    except preferences.PreferenceError:
        saved_preferences = None
    if saved_preferences is not None:
        saved_roles = saved_preferences["roles"]
        engines["saved"] = {
            "primary": saved_roles["primary_engine"],
            "checker": saved_roles["checker_engine"],
            "arbiter": saved_roles["arbiter_engine"],
            "models": saved_preferences["models"],
            "plans": saved_preferences["plans"],
        }
        current = {**engines["selected"], "models": engines["models"], "plans": engines["plans"]}
        engines["pending_change"] = engines["saved"] != current
    return JsonResponse(
        {
            # AI 助手读题只需要 MinerU：题卡先用 MinerU 的文字，再由 AI 助手对照原卷核对。
            # Both follow the saved choice, which the next paper will use.
            "upload_enabled": True,
            "automatic_parse_ready": readers.configured("mineru") and _reading_ready(),
            "assistant_mode": readers.assistant_mode(saved_preferences)
            if saved_preferences is not None
            else readers.assistant_mode(applied_preferences),
            "mineru": readers.configured("mineru"),
            "reader": primary.label if primary else None,
            "checker": checker.label if checker else None,
            "arbiter": arbiter.label if arbiter else None,
            "independent_checker": bool(checker and primary and checker.provider != primary.provider),
            "engines": engines,
            # Why the reader can or cannot run, and which service will really read:
            # a switch the user did not type has to be visible, not silent.
            "reader_readiness": {
                key: readiness[key] for key in ("ready", "reason", "selected", "label", "used", "fallback_available")
            },
            "m3_available": m3import.m3_backend() is not None,
            "app_version": APP_VERSION,
        }
    )


@csrf_exempt
def credential_settings_view(request):
    """Read non-secret pool counts or save DPAPI-protected API credentials.

    Responses never contain a key fragment, fingerprint, or submitted value.
    The POST contract makes every provider explicit: keep, clear, or replace.
    """

    if request.method not in {"GET", "POST"}:
        return HttpResponseNotAllowed(["GET", "POST"])
    remote = request.META.get("REMOTE_ADDR", "")
    if remote not in {"127.0.0.1", "::1"}:
        return _error("凭据设置只能在本机题库中使用", 403)
    try:
        if request.method == "GET":
            services = credential_settings.public_environment_status()
            return JsonResponse({"services": services, "max_accounts": credential_settings.MAX_ACCOUNT_POOL_SIZE})

        rejected = _guard(request)
        if rejected:
            return rejected
        payload = _body(request)
        if payload is None or set(payload) != {"services"} or not isinstance(payload["services"], dict):
            return _error("凭据设置格式不正确")
        mineru_verification = credential_settings.verify_mineru_replacement(payload["services"])
        services = credential_settings.save_actions(payload["services"])
        credential_settings.apply_public_environment(services)
        if mineru_verification == "verified":
            message = "API 配置已加密保存，MinerU Token 已通过官网验证；新任务或下一次重读开始时生效。"
        elif mineru_verification in {"unverified", "unavailable"}:
            message = "API 配置已加密保存；本次 MinerU Token 尚未核验。是否有效和服务是否可用，请查看 API 管理页及下一次解析任务的实际返回。"
        else:
            message = "API 配置已加密保存；新任务或下一次重读开始时生效，当前任务不会中途换账号。"
        return JsonResponse(
            {
                "services": services,
                "max_accounts": credential_settings.MAX_ACCOUNT_POOL_SIZE,
                "restart_required": False,
                "mineru_verification": mineru_verification,
                "message": message,
            }
        )
    except credential_settings.CredentialValidationError as exc:
        return _error(str(exc), 400)
    except credential_settings.CredentialStoreError as exc:
        # CredentialStoreError messages are deliberately value-free.  Do not
        # log the request body or chain the DPAPI exception into a response.
        return _error(str(exc), 500)


@csrf_exempt
def model_settings(request):
    """保存非秘密模型偏好；worker 会在下一任务边界加载。"""
    if request.method != "POST":
        return HttpResponseNotAllowed(["POST"])
    rejected = _guard(request)
    if rejected:
        return rejected
    payload = _body(request)
    if payload is None:
        return _error("模型设置格式不正确")
    roles = {
        "primary_engine": payload.get("primary"),
        # Older clients may still send these roles. Newer UI exposes one reader;
        # omitted legacy roles return to their neutral defaults.
        "checker_engine": payload.get("checker", preferences.DEFAULTS["checker_engine"]),
        "arbiter_engine": payload.get("arbiter", preferences.DEFAULTS["arbiter_engine"]),
    }
    normalized = preferences.normalize(roles)
    if normalized is None:
        return _error("模型选择不受支持")
    try:
        current = preferences.load_configuration()
    except preferences.PreferenceError:
        current = {
            "roles": dict(preferences.DEFAULTS),
            "models": dict(preferences.DEFAULT_MODELS),
            "plans": dict(preferences.DEFAULT_PLANS),
        }
    raw_models = payload.get("models", current["models"])
    normalized_models = preferences.normalize_models(raw_models, defaults=current["models"])
    if normalized_models is None:
        return _error("模型 ID 格式不正确：只能使用 1–160 位字母、数字及 . _ : / + -，且不能填写网址")
    normalized_plans = preferences.normalize_plans(payload.get("plans"), defaults=current["plans"])
    if normalized_plans is None:
        return _error("MiniMax 会员档位不受支持")
    # A service without a key may still be chosen: the worker then reads with
    # the first service that has one, and the status page says which.
    try:
        saved = preferences.save_configuration(normalized, normalized_models, normalized_plans)
    except preferences.PreferenceError as exc:
        return _error(str(exc), 500)
    saved_roles = saved["roles"]
    return JsonResponse(
        {
            "saved": {
                "primary": saved_roles["primary_engine"],
                "checker": saved_roles["checker_engine"],
                "arbiter": saved_roles["arbiter_engine"],
                "models": saved["models"],
                "plans": saved["plans"],
            },
            "restart_required": False,
            "message": "模型选择已保存；下一份任务或下一次重读开始时生效，正在处理的任务不会中途换模型。",
        }
    )


# ---------------------------------------------------------------- 试卷


@csrf_exempt
def _find_duplicate(sha256_value, material_type: str):
    """同一份原件只应有一份任务，归档不等于可以重录。

    1.12.6 之前这里带 ``archived=False``，于是归档过的卷再传一次就会新建任务，
    题库里留下两份同名来源。命中时优先回未归档的那份，那是用户还看得见的。
    """
    return (
        Paper.objects.filter(sha256=sha256_value, material_type=material_type)
        .exclude(Q(status=Paper.Status.FAILED) & ~Q(error__startswith=CUT_PRODUCED_NOTHING))
        .order_by("archived", "-created_at")
        .first()
    )


def _distinct_task_name(filename: str) -> str:
    """重录同名原件时给新任务加序号，题库里两条来源必须能分开。"""
    stem, suffix = Path(filename).stem[:248], Path(filename).suffix
    for index in range(2, 100):
        candidate = f"{stem} ({index}){suffix}"
        if not Paper.objects.filter(task_name=candidate).exists():
            return candidate
    return f"{stem} ({uuid.uuid4().hex[:6]}){suffix}"


def paper_slim_json(paper: Paper) -> dict:
    """题库工作台侧栏用的轻量资料条目。

    口径必须和 :func:`paper_json` 一致（total / published 逐份相等），但不算
    逐卡判定，也不带 pages / structure / processing_plan 这些胖字段——侧栏只要
    四样东西，而 13 份资料里有一份 509 题的教材，把每张题卡的 JSON 拉出来算
    指纹再判一次状态，单这一项就是首屏近 0.4 秒。
    """
    published = (
        PublishedQuestion.objects.filter(paper=paper, status=PublishedQuestion.Status.PUBLISHED)
        .values("question_id")
        .distinct()
        .count()
    )
    latest_pub = (
        PublishedQuestion.objects.filter(paper=paper, status=PublishedQuestion.Status.PUBLISHED)
        .aggregate(latest=models.Max("published_at"))
        .get("latest")
    )
    return {
        "id": str(paper.id),
        "name": paper.display_name,
        "filename": paper.filename,
        "kind": paper.kind,
        "status": paper.status,
        "material_type": paper.material_type,
        "archived": paper.archived,
        "created_at": paper.created_at.isoformat(),
        "latest_published_at": latest_pub.isoformat() if latest_pub else None,
        "counts": {
            # 完整模式里 total = len(card_verdicts(paper))，而 card_verdicts 对
            # 该资料的每一张题卡给一条判定，所以这里就是题卡总数。
            "total": paper.questions.count(),
            "published": published,
        },
    }


_PAPER_JSON_CACHE: OrderedDict[str, tuple[str, dict]] = OrderedDict()
_PAPER_JSON_CACHE_LIMIT = 256
_PAPER_LIST_CACHE: OrderedDict[tuple, tuple[str, bytes]] = OrderedDict()
_PAPER_LIST_CACHE_LIMIT = 16
_PAPER_LIST_CACHE_LOCK = threading.Lock()


def _paper_list_signatures(rows: list[Paper]) -> dict[uuid.UUID, str]:
    """用 5 条按 paper_id 分组的聚合查询给一批静态试卷算出精确指纹。"""
    static_rows = [paper for paper in rows if paper.status not in _ACTIVE_PAPER_STATUSES]
    if not static_rows:
        return {}
    static_ids = [paper.id for paper in static_rows]
    q_agg = {
        row["paper_id"]: (
            row["cnt"],
            row["sum_id"] or 0,
            row["max_upd"].isoformat() if row["max_upd"] else "",
            row["sum_rev"] or 0,
            row["approved"] or 0,
            row["green"] or 0,
            row["yellow"] or 0,
            row["red"] or 0,
            row["waiting"] or 0,
            row["reading"] or 0,
        )
        for row in Question.objects.filter(paper_id__in=static_ids)
        .values("paper_id")
        .annotate(
            cnt=models.Count("id"),
            sum_id=models.Sum("id"),
            max_upd=models.Max("updated_at"),
            sum_rev=models.Sum("content_revision"),
            approved=models.Count("id", filter=models.Q(approved=True)),
            green=models.Count("id", filter=models.Q(state=Question.State.GREEN)),
            yellow=models.Count("id", filter=models.Q(state=Question.State.YELLOW)),
            red=models.Count("id", filter=models.Q(state=Question.State.RED)),
            waiting=models.Count("id", filter=models.Q(state=Question.State.WAITING)),
            reading=models.Count("id", filter=models.Q(state=Question.State.READING)),
        )
    }
    del_agg = {
        row["paper_id"]: (row["cnt"], row["max_del"].isoformat() if row["max_del"] else "")
        for row in Question.all_objects.filter(paper_id__in=static_ids, deleted_at__isnull=False)
        .values("paper_id")
        .annotate(cnt=models.Count("id"), max_del=models.Max("deleted_at"))
    }
    grp_agg = {
        row["paper_id"]: (row["cnt"], row["max_upd"].isoformat() if row["max_upd"] else "")
        for row in QuestionGroup.objects.filter(paper_id__in=static_ids)
        .values("paper_id")
        .annotate(cnt=models.Count("id"), max_upd=models.Max("updated_at"))
    }
    pub_agg = {
        row["paper_id"]: (
            row["live_cnt"] or 0,
            row["total_cnt"] or 0,
            row["max_ver"] or 0,
            row["max_pub"].isoformat() if row["max_pub"] else "",
            row["max_withdrawn"].isoformat() if row["max_withdrawn"] else "",
        )
        for row in PublishedQuestion.objects.filter(paper_id__in=static_ids)
        .values("paper_id")
        .annotate(
            live_cnt=models.Count("id", filter=models.Q(status=PublishedQuestion.Status.PUBLISHED)),
            total_cnt=models.Count("id"),
            max_ver=models.Max("version"),
            max_pub=models.Max("published_at"),
            max_withdrawn=models.Max("withdrawn_at"),
        )
    }
    job_agg = {
        row["paper_id"]: (row["cnt"] or 0, row["active_cnt"] or 0, row["max_upd"].isoformat() if row["max_upd"] else "")
        for row in FigureJob.objects.filter(paper_id__in=static_ids)
        .values("paper_id")
        .annotate(
            cnt=models.Count("id"),
            active_cnt=models.Count("id", filter=models.Q(status__in=figure_jobs.ACTIVE_STATUSES)),
            max_upd=models.Max("updated_at"),
        )
    }
    sigs: dict[uuid.UUID, str] = {}
    for paper in static_rows:
        info = paper.photos or {}
        raw = (
            str(paper.id),
            paper.updated_at.isoformat() if paper.updated_at else "",
            paper.layout_revision,
            paper.layout_page_epoch,
            paper.status,
            paper.progress,
            paper.total,
            paper.archived,
            paper.folder_hidden,
            paper.task_name,
            paper.filename,
            paper.kind,
            paper.material_type,
            paper.error,
            paper.imported_from,
            paper.sha256,
            len(paper.pages or []),
            len(paper.notes or []),
            photos.order_version(info),
            q_agg.get(paper.id),
            del_agg.get(paper.id),
            grp_agg.get(paper.id),
            pub_agg.get(paper.id),
            job_agg.get(paper.id),
        )
        sigs[paper.id] = hashlib.sha1(repr(raw).encode("utf-8")).hexdigest()
    return sigs


def _build_slim_papers(rows: list[Paper]) -> list[dict]:
    """批量统计题卡数与已入库数，避免侧栏列表逐卷发 N+1 查询。"""
    if not rows:
        return []
    paper_ids = [paper.id for paper in rows]
    q_counts = dict(
        Question.objects.filter(paper_id__in=paper_ids).values_list("paper_id").annotate(cnt=models.Count("id"))
    )
    pub_counts: dict[uuid.UUID, int] = {}
    for pid, _qid in (
        PublishedQuestion.objects.filter(paper_id__in=paper_ids, status=PublishedQuestion.Status.PUBLISHED)
        .values_list("paper_id", "question_id")
        .distinct()
    ):
        pub_counts[pid] = pub_counts.get(pid, 0) + 1
    latest_pub = dict(
        PublishedQuestion.objects.filter(paper_id__in=paper_ids, status=PublishedQuestion.Status.PUBLISHED)
        .values_list("paper_id")
        .annotate(latest=models.Max("published_at"))
    )
    return [
        {
            "id": str(paper.id),
            "name": paper.display_name,
            "filename": paper.filename,
            "kind": paper.kind,
            "status": paper.status,
            "material_type": paper.material_type,
            "archived": paper.archived,
            "folder_hidden": paper.folder_hidden,
            "created_at": paper.created_at.isoformat(),
            "latest_published_at": latest_pub[paper.id].isoformat() if latest_pub.get(paper.id) else None,
            "counts": {"total": q_counts.get(paper.id, 0), "published": pub_counts.get(paper.id, 0)},
        }
        for paper in rows
    ]


def _papers_list_response(
    request, rows: list[Paper], *, slim: bool, cache_key: tuple, extra: dict | None = None
) -> HttpResponse:
    if slim:
        items = _build_slim_papers(rows)
        payload = {"papers": items, **(extra or {})}
        payload_bytes = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        etag = f'"{hashlib.sha1(payload_bytes).hexdigest()}"'
        if _etag_matches(request, etag):
            response = HttpResponseNotModified()
            response["ETag"] = etag
            response["Cache-Control"] = "no-cache"
            return response
        response = HttpResponse(payload_bytes, content_type="application/json")
        response["ETag"] = etag
        response["Cache-Control"] = "no-cache"
        return response

    ready_ids = [paper.id for paper in rows if paper.status == Paper.Status.READY]
    bg_active_ids: set[uuid.UUID] = set()
    if ready_ids:
        bg_active_ids.update(
            FigureJob.objects.filter(paper_id__in=ready_ids, status__in=figure_jobs.ACTIVE_STATUSES)
            .values_list("paper_id", flat=True)
            .distinct()
        )
        single_img_ids = [
            paper.id
            for paper in rows
            if paper.status == Paper.Status.READY and paper.id not in bg_active_ids and _is_single_image_paper(paper)
        ]
        if single_img_ids:
            for pid, flags in Question.objects.filter(paper_id__in=single_img_ids).values_list("paper_id", "flags"):
                if flags and (
                    FLAG_PARALLEL_FIGURE_PENDING in flags or any(_flag_is_split_pending(flag) for flag in flags)
                ):
                    bg_active_ids.add(pid)
    has_active = any(paper.status in _ACTIVE_PAPER_STATUSES or paper.id in bg_active_ids for paper in rows)
    sigs = _paper_list_signatures(rows)
    etag: str | None = None
    if not has_active:
        list_sig = (cache_key, extra, [(str(paper.id), sigs[paper.id]) for paper in rows])
        etag = f'"{hashlib.sha1(repr(list_sig).encode("utf-8")).hexdigest()}"'
        if _etag_matches(request, etag):
            response = HttpResponseNotModified()
            response["ETag"] = etag
            response["Cache-Control"] = "no-cache"
            return response
        with _PAPER_LIST_CACHE_LOCK:
            cached_list = _PAPER_LIST_CACHE.get(cache_key)
            if cached_list is not None and cached_list[0] == etag:
                _PAPER_LIST_CACHE.move_to_end(cache_key)
                response = HttpResponse(cached_list[1], content_type="application/json")
                response["ETag"] = etag
                response["Cache-Control"] = "no-cache"
                return response

    items = []
    for paper in rows:
        if paper.status in _ACTIVE_PAPER_STATUSES or paper.id in bg_active_ids:
            items.append(paper_json(paper, skip_refresh=True))
            continue
        pid = str(paper.id)
        paper_sig = sigs[paper.id]
        cached_item: dict | None = None
        with _PAPER_LIST_CACHE_LOCK:
            held = _PAPER_JSON_CACHE.get(pid)
            if held is not None and held[0] == paper_sig:
                _PAPER_JSON_CACHE.move_to_end(pid)
                cached_item = held[1]
        if cached_item is None:
            cached_item = paper_json(paper, skip_refresh=True)
            with _PAPER_LIST_CACHE_LOCK:
                _PAPER_JSON_CACHE[pid] = (paper_sig, cached_item)
                _PAPER_JSON_CACHE.move_to_end(pid)
                while len(_PAPER_JSON_CACHE) > _PAPER_JSON_CACHE_LIMIT:
                    _PAPER_JSON_CACHE.popitem(last=False)
        items.append(cached_item)

    payload = {"papers": items, **(extra or {})}
    if etag is not None:
        payload_bytes = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        with _PAPER_LIST_CACHE_LOCK:
            _PAPER_LIST_CACHE[cache_key] = (etag, payload_bytes)
            _PAPER_LIST_CACHE.move_to_end(cache_key)
            while len(_PAPER_LIST_CACHE) > _PAPER_LIST_CACHE_LIMIT:
                _PAPER_LIST_CACHE.popitem(last=False)
        response = HttpResponse(payload_bytes, content_type="application/json")
        response["ETag"] = etag
        response["Cache-Control"] = "no-cache"
        return response
    return JsonResponse(payload)


def papers(request):
    if request.method == "GET":
        slim = request.GET.get("slim") == "1"
        if request.GET.get("archived") == "only":
            try:
                offset = int(request.GET.get("offset", "0"))
            except (TypeError, ValueError):
                return _error("归档列表的位置不正确")
            if not 0 <= offset <= 2_147_483_647:
                return _error("归档列表的位置不正确")
            rows = list(Paper.objects.filter(archived=True).order_by("-created_at", "-id")[offset : offset + 201])
            return _papers_list_response(
                request,
                rows[:200],
                slim=slim,
                cache_key=("archived_only", offset),
                extra={"next_offset": offset + 200 if len(rows) > 200 else None},
            )
        include_archived = request.GET.get("archived") == "1"
        queryset = Paper.objects.all() if include_archived else Paper.objects.filter(archived=False)
        # 题库侧栏按创建时间排序；列表接口也固定新→旧，避免前端缺 created_at 时顺序乱跳。
        queryset = queryset.order_by("-created_at", "-id")
        return _papers_list_response(
            request, list(queryset[:200]), slim=slim, cache_key=("all" if include_archived else "active", 0)
        )
    if request.method != "POST":
        return HttpResponseNotAllowed(["GET", "POST"])
    rejected = _guard(request, json_body=False)
    if rejected:
        return rejected
    mode = request.POST.get("parse_mode", "auto")
    if mode not in intake.MODES:
        return _error("请选择自动准备、手工框题、本地文字 PDF 或 MinerU 自动解析")
    cut_only = request.POST.get("cut_only") == "1"
    scan_only = request.POST.get("scan_only") == "1"
    if mode == "mineru" and (
        not readers.configured("mineru") or (not cut_only and not scan_only and not _reading_ready())
    ):
        return _error(
            "上传新资料需要 MinerU Token，以及一家看图读题的密钥（魔搭有免费的）；"
            "也可以在“设置 → 读题模型”里选“AI 助手读题”，只用 MinerU。"
            "密钥在“设置 → 服务与密钥”里填写"
        )
    uploads = request.FILES.getlist("file")
    if not uploads:
        return _error("请选择文件")
    material_type = request.POST.get("material_type", "auto")
    if material_type not in (*Paper.MaterialType.values, "auto"):
        return _error("资料类型只能是自动判断、一份试卷或一本书")
    kinds = []
    for item in uploads:
        kind = UPLOAD_KINDS.get(Path(item.name).suffix.lower())
        if kind is None:
            return _error(f"{Path(item.name).name}：只支持 PDF、JPG、PNG、WEBP、DOCX 或 DOC")
        limit = settings.MAX_PDF_UPLOAD_BYTES if kind == "pdf" else settings.MAX_UPLOAD_BYTES
        if item.size > limit:
            shown_limit = 200 if kind == "pdf" else limit // (1024 * 1024)
            return _error(f"{Path(item.name).name} 超过 {shown_limit} MB")
        kinds.append(kind)
    if kinds[0] == "image" or len(uploads) > 1:
        if any(kind != "image" for kind in kinds):
            return _error("几个文件一起上传时只能都是照片（合成一份试卷）；PDF 和 Word 请一份一份上传")
        photo_type = Paper.MaterialType.EXAM if material_type == "auto" else material_type
        return _upload_photos(request, uploads, material_type=photo_type, parse_mode=mode)
    upload = uploads[0]
    suffix = Path(upload.name).suffix.lower()
    kind = kinds[0]
    digest = hashlib.sha256()
    for chunk in upload.chunks():
        digest.update(chunk)
    filename = Path(upload.name).name[:255]
    # 1.25.36：不再让老师先选「试卷」还是「书」——先把文件落到临时目录、量出页数，
    # 再决定：40 页以上按书/讲义（本机不自动切题，避免各章重复题号被合并），其余按试卷。
    # 判断写在试卷上（材料的类型和未切题的原因都会显示），判错了还能在「试卷操作」改。
    plan = {"schema": 1, "mode": mode, "revision": 0}
    if material_type == "auto" and kind == "docx":
        plan["auto_material_type"] = True
    if cut_only:
        plan["cut_only"] = True
    if scan_only:
        plan["scan_only"] = True
    paper = Paper(
        filename=filename,
        kind=kind,
        sha256=digest.hexdigest(),
        material_type=Paper.MaterialType.EXAM if material_type == "auto" else material_type,
        task_name="",
        processing_plan=plan,
        status=Paper.Status.READY if mode != "mineru" else Paper.Status.QUEUED,
    )
    folder = settings.DATA_ROOT / str(paper.id)
    staged = settings.DATA_ROOT / f".uploading-{paper.id}-{uuid.uuid4().hex}"
    staged.mkdir(parents=True, exist_ok=False)
    target = staged / f"source{suffix}"
    with target.open("wb") as output:
        for chunk in upload.chunks():
            output.write(chunk)
    if kind == "pdf":
        try:
            pages = imaging.page_sizes(target, "pdf")
            if not pages:
                raise ValueError("empty pdf")
        except Exception as exc:
            try:
                shutil.rmtree(staged)
            except OSError:
                pass  # 下次启动会按 .uploading-* 规则继续清理。
            # 改名为 .pdf 的网页/图片 PyMuPDF 照样打得开，还给一个假页面尺寸；
            # 这种要说清「文件不对」，说「无法打开」老师只会再原样传一次。
            if isinstance(exc, imaging.NotAPdfFile):
                return _error(str(exc))
            return _error("这份 PDF 无法打开或没有有效页面，请检查文件后重试")
        paper.pages = pages
    # 页数出来了再决定：40 页以上不自动切题（书/讲义每章重排题号）。
    if material_type == "auto":
        paper.material_type = (
            Paper.MaterialType.BOOK
            if kind == "pdf" and len(paper.pages) >= AUTO_BOOK_MIN_PAGES
            else Paper.MaterialType.EXAM
        )
    existing = _find_duplicate(digest.hexdigest(), paper.material_type)
    if existing and not (existing.archived and request.POST.get("force") == "1"):
        shutil.rmtree(staged, ignore_errors=True)
        return JsonResponse({"paper": paper_json(existing), "duplicate": True, "archived": bool(existing.archived)})
    if existing:
        paper.task_name = _distinct_task_name(filename)
    try:
        staged.replace(folder)
        paper.source_path = str(folder / target.name)

        def _persist_upload():
            paper.save()
            if (
                mode == "mineru"
                and kind == "pdf"
                and import_planning.pdf_requires_chunks(len(paper.pages), paper.material_type, mineru.MAX_PDF_PAGES)
            ):
                chunk_limit = import_planning.pdf_chunk_page_limit(paper.material_type, mineru.MAX_PDF_PAGES)
                ImportChunk.objects.bulk_create(
                    [
                        ImportChunk(paper=paper, **chunk.as_record())
                        for chunk in import_planning.plan_pdf_chunks(len(paper.pages), chunk_limit)
                    ]
                )

        db_retry.run_sqlite_write(_persist_upload, label="upload_paper")
    except Exception:
        if folder.exists() and not staged.exists():
            try:
                folder.replace(staged)
            except OSError:
                pass
        cleanup = staged if staged.exists() else folder
        try:
            shutil.rmtree(cleanup)
        except OSError:
            pass
        raise
    if mode != "mineru":
        try:
            if mode == "auto":
                paper = intake.prepare_auto(
                    paper, allow_cloud=request.POST.get("allow_cloud") == "1", cloud_ready=_cloud_cut_ready()
                )
            else:
                intake.prepare(paper, mode)
        except word.WordConversionError as exc:
            paper.status, paper.error = Paper.Status.FAILED, str(exc)
            paper.save(update_fields=["status", "error", "updated_at"])
        except Exception as exc:
            paper.status, paper.error = (
                Paper.Status.FAILED,
                f"本地准备失败（{type(exc).__name__}），原文件已保留，可转手工重试。",
            )
            paper.save(update_fields=["status", "error", "updated_at"])
    return JsonResponse({"paper": paper_json(paper)}, status=201)


def _upload_photos(
    request, uploads, *, material_type: str = Paper.MaterialType.EXAM, parse_mode: str = "auto"
) -> JsonResponse:
    """一张或几张照片合成一份试卷。页序先按拍摄时间/文件名粗排，MinerU 读完后按卷面题号排定。"""
    if len(uploads) > photos.MAX_PHOTOS:
        return _error(f"一份试卷最多 {photos.MAX_PHOTOS} 张照片")
    enhance = request.POST.get("enhance", "1") != "0"
    digests = []
    for item in uploads:
        digest = hashlib.sha256()
        for chunk in item.chunks():
            digest.update(chunk)
        digests.append(digest.hexdigest())
    if len(set(digests)) != len(digests):
        return _error("选中的照片里有重复的文件，请去掉重复的再上传")
    # 同一组照片（不论选择顺序）、同样的处理方式算同一份卷；不做扫描件效果再传一次会得到另一份卷。
    # “自动切题没切出题”不算失败到可以重传的形状：这份卷已经在库里了，再传一次
    # 应该打开它，而不是多出一份一模一样的任务。
    combined = hashlib.sha256(f"photos:{material_type}:{int(enhance)}:{','.join(sorted(digests))}".encode()).hexdigest()
    existing = _find_duplicate(combined, material_type)
    if existing and not (existing.archived and request.POST.get("force") == "1"):
        return JsonResponse({"paper": paper_json(existing), "duplicate": True, "archived": bool(existing.archived)})
    first = Path(uploads[0].name).name
    name = first if len(uploads) == 1 else f"{Path(first).stem} 等 {len(uploads)} 张照片"
    cut_only = request.POST.get("cut_only") == "1"
    scan_only = request.POST.get("scan_only") == "1"
    plan = {"schema": 1, "mode": parse_mode, "revision": 0}
    if cut_only:
        plan["cut_only"] = True
    if scan_only:
        plan["scan_only"] = True
    paper = Paper(
        filename=name[:255],
        kind="image",
        sha256=combined,
        material_type=material_type,
        task_name=_distinct_task_name(name) if existing else "",
        processing_plan=plan,
        status=Paper.Status.READY if parse_mode != "mineru" else Paper.Status.QUEUED,
    )
    folder = settings.DATA_ROOT / str(paper.id)
    staged = settings.DATA_ROOT / f".uploading-{paper.id}-{uuid.uuid4().hex}"
    staged.mkdir(parents=True, exist_ok=False)
    files = []
    try:
        for index, item in enumerate(uploads):
            target = staged / f"photo_{index + 1:02d}{Path(item.name).suffix.lower()}"
            with target.open("wb") as output:
                for chunk in item.chunks():
                    output.write(chunk)
            try:
                with Image.open(target) as image:
                    image.verify()
            except Exception:
                return _error(f"{Path(item.name).name} 打不开，不是有效的图片")
            files.append(
                {"name": Path(item.name).name[:120], "file": target.name, "taken": photos.capture_time(target)}
            )
        staged.rename(folder)
    finally:
        if staged.exists():
            shutil.rmtree(staged, ignore_errors=True)
    order, basis = photos.initial_order(files)
    paper.photos = {"files": files, "enhance": enhance, "order": order, "basis": basis, "check": "", "notes": []}
    paper.source_path = str(folder / files[0]["file"])
    db_retry.run_sqlite_write(lambda: paper.save(), atomic=False, label="upload_photos_create")
    if parse_mode != "mineru":
        try:
            if parse_mode == "auto":
                paper = intake.prepare_auto(
                    paper,
                    allow_cloud=request.POST.get("allow_cloud") == "1",
                    cloud_ready=_cloud_cut_ready(),
                    vision_ready=_reading_ready(),
                )
            else:
                intake.prepare(paper, parse_mode)
        except Exception as exc:
            paper.status, paper.error = Paper.Status.FAILED, f"照片本地准备失败（{type(exc).__name__}），原照片已保留。"
            db_retry.run_sqlite_write(
                lambda: paper.save(update_fields=["status", "error", "updated_at"]),
                atomic=False,
                label="upload_photos_fail",
            )
    return JsonResponse({"paper": paper_json(paper)}, status=201)


@csrf_exempt
def paper_page_order(request, paper_id):
    """照片卷调整页序：order 是当前页码的新排列（例如 [1, 0, 2] 把第 2 页调到最前）。"""
    if request.method != "POST":
        return HttpResponseNotAllowed(["POST"])
    rejected = _guard(request)
    if rejected:
        return rejected
    paper = get_object_or_404(Paper, pk=paper_id)
    count = len(paper.pages)
    if not paper.photos or count < 2:
        return _error("只有几张照片合成的试卷可以调整页序")
    if question_layout.ordinary_deleted(paper).exists():
        return _error("回收站里还有题卡；请先恢复这些题卡，再调整页序", 409)
    if paper.status not in (Paper.Status.READY, Paper.Status.FAILED, Paper.Status.NEEDS_GROUPING) or (
        not paper.blocks.exists() and (paper.processing_plan or {}).get("mode") not in {"manual", "native"}
    ):
        return _error("这份试卷还在处理中，稍后再调整页序")
    payload = _body(request) or {}
    order = payload.get("order")
    if (
        not isinstance(order, list)
        or sorted(order) != list(range(count))
        or any(isinstance(v, bool) or not isinstance(v, int) for v in order)
    ):
        return _error("页序不正确")
    if order == list(range(count)):
        info = dict(paper.photos)
        info["check"], info["manual"] = "", True
        paper.photos = info
        paper.save(update_fields=["photos", "updated_at"])
        return JsonResponse({"paper": paper_json(paper), "changed": False})
    if PublishedQuestion.objects.filter(paper=paper).exists():
        return _error("这份试卷已经有题目入库，不能再调整页序")
    reorder_photo_pages(paper, order)
    paper.refresh_from_db()
    return JsonResponse({"paper": paper_json(paper), "changed": True})


def _validated_split_groups(value, page_count: int) -> list[list[int]] | None:
    """A split must be a lossless partition: every current page exactly once."""
    if not isinstance(value, list) or len(value) < 2:
        return None
    groups: list[list[int]] = []
    flattened: list[int] = []
    for raw_group in value:
        if not isinstance(raw_group, list) or not raw_group:
            return None
        if any(type(page) is not int or not 0 <= page < page_count for page in raw_group):
            return None
        if len(set(raw_group)) != len(raw_group):
            return None
        group = list(raw_group)
        groups.append(group)
        flattened.extend(group)
    if sorted(flattened) != list(range(page_count)) or len(flattened) != page_count:
        return None
    return groups


def _remap_page_items(items, page_mapping: dict[int, int], seq_mapping: dict[int, int] | None = None) -> list[dict]:
    result = []
    for raw in items or []:
        if not isinstance(raw, dict) or raw.get("page_idx") not in page_mapping:
            continue
        item = deepcopy(raw)
        item["page_idx"] = page_mapping[item["page_idx"]]
        if seq_mapping is not None and item.get("seq") in seq_mapping:
            item["seq"] = seq_mapping[item["seq"]]
        result.append(item)
    return result


def _copy_split_question(
    question: Question, *, paper: Paper, group: QuestionGroup, page_mapping: dict[int, int], seq_mapping: dict[int, int]
) -> Question | None:
    """Preserve an already-read card only when all of its source regions stay together."""
    source_items = [
        *(question.regions or []),
        *(question.regions_auto or []),
        *(question.figures or []),
        *(question.figure_candidates or []),
    ]
    source_pages = {item.get("page_idx") for item in source_items if isinstance(item, dict)}
    if not source_pages or not source_pages.issubset(page_mapping):
        return None
    return Question.objects.create(
        paper=paper,
        group=group,
        number=question.number,
        section=question.section,
        question_type=question.question_type,
        regions=_remap_page_items(question.regions, page_mapping),
        regions_auto=_remap_page_items(question.regions_auto, page_mapping),
        start_source=question.start_source,
        source_kind=question.source_kind,
        source_anchor_seq=(
            seq_mapping.get(question.source_anchor_seq) if question.source_anchor_seq is not None else None
        ),
        figure_candidates=_remap_page_items(question.figure_candidates, page_mapping, seq_mapping),
        figures=_remap_page_items(question.figures, page_mapping),
        figure_review=deepcopy(question.figure_review),
        read_a=deepcopy(question.read_a),
        read_b=deepcopy(question.read_b),
        read_c=deepcopy(question.read_c),
        stem=question.stem,
        options=deepcopy(question.options),
        body_mode=question.body_mode,
        processing_mode=question.processing_mode,
        content_revision=question.content_revision + 1,
        text_source=question.text_source,
        state=question.state,
        flags=deepcopy(question.flags),
        error=question.error,
        edited=question.edited,
        approved=False,
        approved_at=None,
        approved_content_hash="",
        answer=question.answer,
        analysis=question.analysis,
        reread_requested=False,
    )


@csrf_exempt
def paper_split(request, paper_id):
    """Split mixed photos or a PDF locally without losing, duplicating, or re-sending pages."""
    if request.method != "POST":
        return HttpResponseNotAllowed(["POST"])
    rejected = _guard(request)
    if rejected:
        return rejected
    payload = _body(request)
    if payload is None:
        return _error("拆分内容格式不正确")

    paper = get_object_or_404(Paper, pk=paper_id)
    groups = _validated_split_groups(payload.get("groups"), len(paper.pages))
    if groups is None:
        return _error("拆分必须让每一页恰好出现一次，不能漏页、重复页或使用无效页码")
    is_photo_source = bool(paper.photos) and paper.kind == "image"
    render_source = Path(paper.render_path or paper.source_path)
    is_pdf_source = paper.kind in {"pdf", "docx"} and render_source.suffix.lower() == ".pdf"
    if not is_photo_source and not is_pdf_source:
        return _error("这项任务没有可安全拆分的照片或 PDF 原稿")
    if is_pdf_source and any(group != list(range(min(group), max(group) + 1)) for group in groups):
        return _error("PDF 只能按连续页段拆分，请重新核对分组")
    if paper.archived:
        return _error("这项任务已经归档，不能重复拆分")
    if paper.status not in {Paper.Status.NEEDS_GROUPING, Paper.Status.READY, Paper.Status.FAILED}:
        return _error("这项任务还在处理中，完成后再拆分")
    if paper.publications.exists():
        return _error("这项任务已有正式题库记录，为保留来源追溯不能拆分")
    if question_layout.ordinary_deleted(paper).exists():
        return _error("这项任务的回收站里还有题卡；请先恢复这些题卡，再拆分资料")

    data_root = settings.DATA_ROOT.resolve()
    source_folder = (data_root / str(paper.id)).resolve()
    if source_folder.parent != data_root or not source_folder.is_dir():
        return _error("任务原文件不完整，未执行拆分", 500)

    created_folders: list[Path] = []
    staged_folders: list[Path] = []
    pending_moves: list[tuple[Path, Path]] = []
    children: list[Paper] = []
    committed = False
    try:
        with transaction.atomic():
            paper = Paper.objects.select_for_update().get(pk=paper_id)
            if paper.archived or paper.publications.exists():
                return _error("任务状态已经变化，请刷新后重试")
            source_info = deepcopy(paper.photos) if is_photo_source else {}
            source_order = source_info.get("order") or list(range(len(source_info.get("files") or [])))
            if is_photo_source and len(source_order) != len(paper.pages):
                return _error("照片页序记录不完整，未执行拆分", 500)
            source_blocks = list(paper.blocks.order_by("seq"))
            source_questions = list(paper.questions.select_related("group").order_by("id"))

            for group_index, source_pages in enumerate(groups, start=1):
                page_mapping = {old_page: new_page for new_page, old_page in enumerate(source_pages)}
                selected_blocks = [block for block in source_blocks if block.page_idx in page_mapping]
                child = Paper(
                    filename=paper.filename,
                    task_name=f"{paper.display_name}（第 {group_index} 部分）"[:255],
                    kind="image" if is_photo_source else "pdf",
                    material_type=paper.material_type,
                    sha256=hashlib.sha256(
                        f"{paper.sha256}:split:{','.join(map(str, source_pages))}".encode()
                    ).hexdigest(),
                    status=(
                        Paper.Status.READY
                        if (paper.processing_plan or {}).get("mode") in {"manual", "native"}
                        else Paper.Status.SEGMENTING
                        if selected_blocks
                        else Paper.Status.QUEUED
                    ),
                    processing_plan=(
                        {
                            "schema": 1,
                            "revision": 0,
                            "mode": paper.processing_plan["mode"],
                            "pages": [
                                {
                                    "page_idx": page_mapping[item["page_idx"]],
                                    "mode": item.get("mode", "manual"),
                                    "warnings": deepcopy(item.get("warnings", [])),
                                }
                                for item in paper.processing_plan.get("pages", [])
                                if item["page_idx"] in page_mapping
                            ],
                        }
                        if (paper.processing_plan or {}).get("mode") in {"manual", "native"}
                        else {}
                    ),
                    structure={
                        "confirmed": True,
                        "confirmed_groups": [list(range(len(source_pages)))],
                        "suggested_groups": [list(range(len(source_pages)))],
                        "split_from": str(paper.id),
                        "source_pages": [page + 1 for page in source_pages],
                        "signals": [],
                    },
                    notes=[
                        f"由任务“{paper.display_name}”无损拆分；对应原任务第 "
                        f"{'、'.join(str(page + 1) for page in source_pages)} 页。"
                    ],
                )
                final_folder = data_root / str(child.id)
                staged = data_root / f".splitting-{child.id}-{uuid.uuid4().hex}"
                staged.mkdir(parents=True, exist_ok=False)
                staged_folders.append(staged)

                if is_photo_source:
                    child_files = []
                    child_ranges = {}
                    for new_page, old_page in enumerate(source_pages):
                        source_file_index = source_order[old_page]
                        source_record = source_info["files"][source_file_index]
                        source_raw = source_folder / source_record["file"]
                        suffix = source_raw.suffix.lower() or ".jpg"
                        target_raw = staged / f"photo_{new_page + 1:02d}{suffix}"
                        shutil.copy2(source_raw, target_raw)
                        record = deepcopy(source_record)
                        record["file"] = target_raw.name
                        child_files.append(record)

                        source_page_file = photos.page_file(source_folder, source_file_index)
                        target_page_file = photos.page_file(staged, new_page)
                        if source_page_file.is_file():
                            shutil.copy2(source_page_file, target_page_file)
                        else:
                            image, straightened = photos.process_photo(
                                target_raw, clean=source_info.get("enhance", True)
                            )
                            record["straightened"] = straightened
                            image.save(target_page_file, format="JPEG", quality=90, optimize=True)
                        ranges = source_info.get("ranges") or {}
                        child_ranges[str(new_page)] = deepcopy(ranges.get(str(source_file_index)))

                    child.photos = {
                        "files": child_files,
                        "enhance": source_info.get("enhance", True),
                        "order": list(range(len(child_files))),
                        "mineru_order": list(range(len(child_files))),
                        "basis": "从原任务拆分",
                        "check": "",
                        "manual": True,
                        "ranges": child_ranges,
                        "notes": ["已从混合上传中拆出；所有原图均保留，未重新压缩。"],
                    }
                    render = staged / "pages.pdf"
                    photos.build_pdf(staged, child.photos, render)
                    child.source_path = str(final_folder / child_files[0]["file"])
                else:
                    render = staged / "source.pdf"
                    mineru.write_pdf_slice(render_source, render, min(source_pages), max(source_pages) + 1)
                    child.source_path = str(final_folder / render.name)
                child.pages = imaging.page_sizes(render, "pdf")
                child.render_path = str(final_folder / render.name)
                child.save()

                question_group = QuestionGroup.objects.create(
                    paper=child,
                    title=child.display_name,
                    kind=(
                        QuestionGroup.Kind.CHAPTER
                        if child.material_type == Paper.MaterialType.BOOK
                        else QuestionGroup.Kind.EXAM
                    ),
                    sequence=0,
                    page_start=1,
                    page_end=len(source_pages),
                    metadata={
                        "pages": list(range(len(source_pages))),
                        "source_pages": [page + 1 for page in source_pages],
                    },
                )
                seq_mapping = {block.seq: sequence for sequence, block in enumerate(selected_blocks)}
                Block.objects.bulk_create(
                    [
                        Block(
                            paper=child,
                            seq=seq_mapping[block.seq],
                            type=block.type,
                            page_idx=page_mapping[block.page_idx],
                            bbox=deepcopy(block.bbox),
                            text=block.text,
                        )
                        for block in selected_blocks
                    ],
                    batch_size=300,
                )
                for question in source_questions:
                    _copy_split_question(
                        question, paper=child, group=question_group, page_mapping=page_mapping, seq_mapping=seq_mapping
                    )
                pending_moves.append((staged, final_folder))
                children.append(child)

            structure = deepcopy(paper.structure or {})
            structure.update(
                {
                    "confirmed": True,
                    "split_children": [str(child.id) for child in children],
                    "split_groups": groups,
                    "split_at": timezone.now().isoformat(),
                }
            )
            paper.archived = True
            paper.structure = structure
            paper.notes = [*(paper.notes or []), f"已无损拆成 {len(children)} 项任务；原任务保留为归档来源。"]
            paper.save(update_fields=["archived", "structure", "notes", "updated_at"])
        committed = True
        # Move files only after the database commit. If Windows or the process
        # interrupts here, startup reconciliation can restore each .splitting
        # directory because the child record already exists.
        for staged, final_folder in pending_moves:
            staged.replace(final_folder)
            staged_folders.remove(staged)
            created_folders.append(final_folder)
    except OSError:
        if not committed:
            for folder in [*staged_folders, *created_folders]:
                shutil.rmtree(folder, ignore_errors=True)
            return _error("拆分时有文件正在被占用，原任务未改变；关闭原卷窗口后再试")
        return _error("拆分记录已安全保存，但部分文件尚未就位；请重新启动程序，它会自动恢复", 500)
    except Exception:
        for folder in [*staged_folders, *created_folders]:
            shutil.rmtree(folder, ignore_errors=True)
        raise

    return JsonResponse(
        {
            "papers": [paper_json(child) for child in children],
            "source": paper_json(paper),
            "message": f"已拆成 {len(children)} 项任务；每一页都已核对且原任务已归档保留。",
        },
        status=201,
    )


@csrf_exempt
def paper_confirm_structure(request, paper_id):
    """Confirm that numbering restarts belong to one material and continue safely.

    Repeated numbers still keep separate internal question groups, so confirming
    a book/exam never overwrites an earlier card with the same printed number.
    """
    if request.method != "POST":
        return HttpResponseNotAllowed(["POST"])
    rejected = _guard(request)
    if rejected:
        return rejected
    with transaction.atomic():
        paper = get_object_or_404(Paper.objects.select_for_update(), pk=paper_id)
        if paper.status != Paper.Status.NEEDS_GROUPING:
            return _error("这项任务当前不需要确认资料结构")
        if paper.publications.exists():
            return _error("这项任务已有正式题库记录，不能再改变资料结构")
        structure = deepcopy(paper.structure or {})
        groups = structure.get("suggested_groups") or [list(range(len(paper.pages)))]
        scopes = structure.get("suggested_scopes") or []
        structure.update(
            {
                "confirmed": True,
                "confirmed_groups": groups,
                "confirmed_scopes": scopes,
                "confirmed_at": timezone.now().isoformat(),
                # Existing groups may describe the page order before a human
                # rearrangement. The worker will safely reconcile them with these
                # confirmed scopes before cutting any card.
                "groups_need_rebuild": True,
            }
        )
        paper.structure = structure
        paper.status = Paper.Status.SEGMENTING
        paper.error = ""
        paper.save(update_fields=["structure", "status", "error", "updated_at"])
    return JsonResponse(
        {"paper": paper_json(paper), "message": "已确认属于同一份资料；重复题号会分属不同题组，现已继续切题。"}
    )


@csrf_exempt
def paper_archive(request, paper_id):
    if request.method != "POST":
        return HttpResponseNotAllowed(["POST"])
    rejected = _guard(request)
    if rejected:
        return rejected
    paper = get_object_or_404(Paper, pk=paper_id)
    if paper.status in {Paper.Status.QUEUED, Paper.Status.PARSING, Paper.Status.SEGMENTING, Paper.Status.READING}:
        return _error("任务正在处理中，完成或失败后再归档")
    # 回收站题卡跟着卷一起归档，不挡收起；恢复归档后仍可从题卡回收站找回。
    payload = _body(request) or {}
    hide_folder = bool(payload.get("folder_hidden"))
    paper.archived = True
    if hide_folder:
        paper.folder_hidden = True
        paper.save(update_fields=["archived", "folder_hidden", "updated_at"])
    else:
        paper.save(update_fields=["archived", "updated_at"])
    return JsonResponse({"paper": paper_json(paper), "archived": True, "folder_hidden": paper.folder_hidden})


@csrf_exempt
def paper_restore(request, paper_id):
    """Restore visibility only: reviewed cards, snapshots and processing state stay intact."""
    if request.method != "POST":
        return HttpResponseNotAllowed(["POST"])
    rejected = _guard(request)
    if rejected:
        return rejected
    paper = get_object_or_404(Paper, pk=paper_id)
    restored = paper.archived or paper.folder_hidden
    if restored:
        paper.archived = False
        paper.folder_hidden = False
        paper.save(update_fields=["archived", "folder_hidden", "updated_at"])
    return JsonResponse({"paper": paper_json(paper), "archived": False, "folder_hidden": False, "restored": restored})


_PAPER_DETAIL_CACHE: dict[str, tuple[str, bytes]] = {}


def invalidate_paper_detail_cache(paper_id: str | uuid.UUID | None = None) -> None:
    """清理试卷详情与列表快照缓存。"""
    if paper_id is None:
        _PAPER_DETAIL_CACHE.clear()
        with _PAPER_LIST_CACHE_LOCK:
            _PAPER_JSON_CACHE.clear()
            _PAPER_LIST_CACHE.clear()
    else:
        _PAPER_DETAIL_CACHE.pop(str(paper_id), None)
        with _PAPER_LIST_CACHE_LOCK:
            _PAPER_JSON_CACHE.pop(str(paper_id), None)
            _PAPER_LIST_CACHE.clear()


@csrf_exempt
def paper_detail(request, paper_id):
    paper = get_object_or_404(Paper, pk=paper_id)
    if request.method == "PATCH":
        rejected = _guard(request)
        if rejected:
            return rejected
        payload = _body(request)
        if payload is None:
            return _error("请求内容不正确")
        has_name = "name" in payload and payload["name"] is not None
        has_type = "material_type" in payload and payload["material_type"] is not None
        if not has_name and not has_type:
            return _error("任务名需为 1–255 个字符，且不能包含换行或控制字符")
        changed = False
        if has_name:
            name = _valid_paper_name(payload.get("name"))
            if name is None:
                return _error("任务名需为 1–255 个字符，且不能包含换行或控制字符")
            paper, renamed = library.rename_paper(paper, name)
            changed = changed or renamed
        if has_type:
            material_type = payload.get("material_type")
            if material_type not in Paper.MaterialType.values:
                return _error("资料类型只能是 exam（试卷）或 book（教材）")
            paper, type_changed = library.set_paper_material_type(paper, material_type)
            changed = changed or type_changed
        invalidate_paper_detail_cache(paper_id)
        return JsonResponse({"paper": paper_json(paper), "changed": changed})
    if request.method == "DELETE":
        rejected = _guard(request, json_body=False)
        if rejected:
            return rejected
        paper_id_text = str(paper.id)
        data_root = settings.DATA_ROOT.resolve()
        folder = (data_root / paper_id_text).resolve()
        if folder.parent != data_root:
            return _error("任务文件位置不安全，未执行删除", 500)
        staged = data_root / f".deleting-{paper_id_text}-{uuid.uuid4().hex}"
        try:
            with transaction.atomic():
                paper = get_object_or_404(Paper.objects.select_for_update(), pk=paper_id)
                if paper.status not in {Paper.Status.READY, Paper.Status.FAILED, Paper.Status.NEEDS_GROUPING}:
                    return _error("任务还在处理中；只有待终审、待确认结构或失败的任务可以删除")
                # 只有题库里还活着的题才拦着删。撤回过的记录连同题面快照都留在
                # 题库里：paper 是 SET_NULL，卷名字符串也抄在记录自己身上，所以
                # 删掉这份原卷不会丢掉「这道错题出自我哪份资料」。以前这里数的是
                # 全部记录，题全部撤回之后仍然删不掉，只能归档。
                live_publications = paper.publications.filter(status=PublishedQuestion.Status.PUBLISHED)
                if live_publications.exists():
                    count = live_publications.values("question_id").distinct().count()
                    return _error(f"这项任务还有 {count} 道题在正式题库里；先在正式题库撤回这几道，才能删除这项任务")
                structure = paper.structure or {}
                if (
                    structure.get("split_from")
                    or structure.get("split_children")
                    or Paper.objects.filter(structure__split_from=paper_id_text).exists()
                ):
                    return _error("这项任务属于拆分资料，必须保留原稿与追溯关系；可以归档，但不能永久删除")
                if folder.exists():
                    folder.replace(staged)
                    # 改名不刷新时间戳（实测 mtime 和 ctime 都还是上传那天的），
                    # 启动清理靠「多旧」分辨「上次没删干净」和「刚改名、事务还没提交」。
                    # 不在这里盖一个时间戳，新规则会把刚改名的目录当陈旧目录扫掉。
                    os.utime(staged, None)
                paper.delete()
        except OSError:
            if staged.exists() and not folder.exists():
                try:
                    staged.replace(folder)
                except OSError:
                    pass
            return _error("任务文件正在被占用，暂时无法删除；请关闭正在查看的原卷后再试")
        except Exception:
            if staged.exists() and not folder.exists():
                try:
                    staged.replace(folder)
                except OSError:
                    pass
            raise
        warning = ""
        if staged.exists():
            try:
                shutil.rmtree(staged)
            except OSError:
                warning = "任务已删除，但有残留文件暂时被占用；关闭程序并重新启动后会继续清理"
        invalidate_paper_detail_cache(paper_id)
        return JsonResponse({"deleted": paper_id_text, "warning": warning})
    if request.method != "GET":
        return HttpResponseNotAllowed(["GET", "PATCH", "DELETE"])

    # NOTE: 针对大试卷（如 500+ 题）已就绪试卷的毫秒级响应快照与 ETag 协商机制。
    # 处理中（parsing/segmenting）的试卷进度与状态动态变化，不走静态快照缓存。
    etag = None
    if paper.status == Paper.Status.READY:
        summary_tuples = list(
            paper.questions.values_list(
                "id",
                "number",
                "group_id",
                "state",
                "approved",
                "content_revision",
                "edited",
                "question_type",
                # 后台补图、切范围只改题卡字段，不会动 content_revision 或卷名。
                # 少了保存时间，旧快照会一直回到「还在后台抠图」的那一版。
                "updated_at",
            )
        )
        job_stats = FigureJob.objects.filter(paper=paper).aggregate(
            count=models.Count("id"),
            active=models.Count("id", filter=models.Q(status__in=figure_jobs.ACTIVE_STATUSES)),
            failed=models.Count("id", filter=models.Q(status=FigureJob.Status.FAILED)),
            latest=models.Max("updated_at"),
        )
        split_pending_cnt, parallel_pending_cnt = _paper_pending_flag_counts(paper)
        has_bg_pending = bool(job_stats["active"] or split_pending_cnt or parallel_pending_cnt)
        if not has_bg_pending:
            job_sig = (
                job_stats["count"] or 0,
                job_stats["active"] or 0,
                job_stats["failed"] or 0,
                job_stats["latest"].isoformat() if job_stats["latest"] else "",
            )
            raw_sig = (
                str(paper.id),
                str(paper.updated_at.isoformat() if paper.updated_at else ""),
                str(paper.layout_revision),
                str(paper.layout_page_epoch),
                len(summary_tuples),
                summary_tuples,
                job_sig,
                bool(readers.configured("mineru")) if _is_single_image_paper(paper) else None,
                library_similarity.library_revision_token(),
            )
            fingerprint = hashlib.sha1(repr(raw_sig).encode("utf-8")).hexdigest()
            etag = f'"{fingerprint}"'

            if _etag_matches(request, etag):
                response = HttpResponseNotModified()
                response["ETag"] = etag
                response["Cache-Control"] = "no-cache"
                return response

            cached = _PAPER_DETAIL_CACHE.get(str(paper.id))
            if cached is not None and cached[0] == etag:
                response = HttpResponse(cached[1], content_type="application/json")
                response["ETag"] = etag
                response["Cache-Control"] = "no-cache"
                return response

    paper_tables = tables.table_blocks(paper)
    rows = list(
        paper.questions.select_related("group")
        .prefetch_related("region_reads", library.live_publications_prefetch())
        .order_by("group__sequence", "number", "id")
    )
    question_layout.prepare_fingerprints(rows)
    # A textbook has 600+ cards: each card's figure review is derived once for
    # the card, its approval, its publication and the counts (1.10.3).
    job_map = figure_jobs.latest_jobs_for_paper(paper.pk)
    with reusing_reviews(), figure_jobs.reusing_active_ids(paper.pk):
        guards = cut_guard.reasons_for(rows)
        sim_matches = library_similarity.find_matches_for_paper(paper, rows=rows)
        row_count = len(rows)
        questions = [
            question_json(
                q,
                paper_tables,
                guards.get(q.pk),
                sim_matches.get(q.pk, []),
                figure_job=job_map.get(q.pk),
                live_question_count=row_count,
            )
            for q in rows
        ]
        data = paper_json(paper, rows=rows)

    payload = {"paper": data, "questions": questions}
    if paper.status == Paper.Status.READY and etag is not None:
        payload_bytes = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        _PAPER_DETAIL_CACHE[str(paper.id)] = (etag, payload_bytes)
        while len(_PAPER_DETAIL_CACHE) > 32:
            _PAPER_DETAIL_CACHE.pop(next(iter(_PAPER_DETAIL_CACHE)), None)
        response = HttpResponse(payload_bytes, content_type="application/json")
        response["ETag"] = etag
        response["Cache-Control"] = "no-cache"
        return response

    return JsonResponse(payload)


def paper_figure_jobs(request, paper_id):
    """Lightweight status endpoint for polling background FigureJobs without re-serializing all questions."""
    if request.method != "GET":
        return HttpResponseNotAllowed(["GET"])
    paper = get_object_or_404(Paper, pk=paper_id)
    jobs = figure_jobs.latest_jobs_for_paper(paper.pk)
    active_count = sum(1 for job in jobs.values() if job.status in figure_jobs.ACTIVE_STATUSES)
    failed_count = sum(1 for job in jobs.values() if job.status == FigureJob.Status.FAILED)
    return JsonResponse(
        {
            "paper_id": str(paper.id),
            "active_count": active_count,
            "failed_count": failed_count,
            "background_processing": _background_processing_json(paper),
            "jobs": {str(qid): figure_jobs.job_summary(job) for qid, job in jobs.items()},
        }
    )


@csrf_exempt
def paper_questions_delete(request, paper_id):
    """Move one explicit multi-selection to the recycle bin as one undo unit."""
    if request.method != "POST":
        return HttpResponseNotAllowed(["POST"])
    rejected = _guard(request)
    if rejected:
        return rejected
    payload = _body(request)
    raw_ids = payload.get("question_ids") if payload is not None else None
    if (
        not isinstance(raw_ids, list)
        or not raw_ids
        or len(raw_ids) > 1000
        or any(type(value) is not int or value < 1 for value in raw_ids)
    ):
        return _error("请选择 1–1000 道需要删除的题目")
    question_ids = list(dict.fromkeys(raw_ids))
    paper = get_object_or_404(Paper, pk=paper_id)
    try:
        batch, deleted = _soft_delete_questions(paper, question_ids)
    except LookupError as error:
        return _error(str(error), 404)
    except ValueError as error:
        return _error(str(error), 409)
    batch.refresh_from_db()
    return JsonResponse(
        {
            "deleted": deleted,
            "already_deleted": deleted == 0,
            "undo_batch": _question_trash_json(batch),
            "paper": paper_json(Paper.objects.get(pk=paper_id)),
        }
    )


def paper_question_trash(request, paper_id):
    """List unrestored deletion gestures for the task's recycle bin."""
    if request.method != "GET":
        return HttpResponseNotAllowed(["GET"])
    paper = get_object_or_404(Paper, pk=paper_id)
    batches = (
        QuestionDeletionBatch.objects.filter(paper=paper, restored_at__isnull=True, questions__deleted_at__isnull=False)
        .exclude(origin=QuestionDeletionBatch.Origin.LAYOUT)
        .distinct()
        .order_by("-created_at")
    )
    return JsonResponse({"batches": [_question_trash_json(batch) for batch in batches]})


@csrf_exempt
def question_deletion_restore(request, paper_id, batch_id):
    """Restore exactly one deletion gesture; repeated requests are no-ops."""
    if request.method != "POST":
        return HttpResponseNotAllowed(["POST"])
    rejected = _guard(request)
    if rejected:
        return rejected
    if _body(request) is None:
        return _error("请求内容不正确")
    with transaction.atomic():
        paper = get_object_or_404(Paper.objects.select_for_update(), pk=paper_id)
        if paper.status not in _QUESTION_MUTATION_STATUSES:
            return _error("任务正在处理中；只有待终审状态可以恢复题卡", 409)
        batch = get_object_or_404(QuestionDeletionBatch.objects.select_for_update(), pk=batch_id, paper=paper)
        if batch.origin == QuestionDeletionBatch.Origin.LAYOUT:
            return _error("这是原卷布局历史，请在原卷窗口撤销整次操作，不能单独恢复源题。", 409)
        if batch.restored_at is not None:
            restored = 0
        else:
            rows = Question.all_objects.select_for_update().filter(
                paper=paper, deletion_batch=batch, deleted_at__isnull=False
            )
            restored = rows.count()
            rows.update(deleted_at=None, deletion_batch=None)
            question_layout.bump(paper.pk)
            batch.restored_at = timezone.now()
            batch.save(update_fields=["restored_at"])
            _sync_paper_question_counts(paper)
    batch.refresh_from_db()
    restored_rows = list(
        Question.objects.filter(pk__in=batch.question_ids)
        .select_related("group")
        .order_by("group__sequence", "number", "id")
    )
    restored_guards = cut_guard.reasons_for(restored_rows)
    return JsonResponse(
        {
            "restored": restored,
            "already_restored": restored == 0,
            "undo_batch": _question_trash_json(batch),
            "questions": [
                question_json(question, None, restored_guards.get(question.pk)) for question in restored_rows
            ],
            "paper": paper_json(Paper.objects.get(pk=paper_id)),
        }
    )


def page_preview(request, paper_id, page: int):
    paper = get_object_or_404(Paper, pk=paper_id)
    if page not in {p["page_idx"] for p in paper.pages}:
        raise Http404
    preview_path = PageStore(paper).preview(page)
    if request.GET.get("grid") in {"1", "true"}:
        if not preview_path.is_file():
            raise Http404
        return HttpResponse(imaging.render_grid_overlay(preview_path), content_type="image/jpeg")
    cache_control = "private, max-age=86400, immutable" if request.GET.get("v") else "private, max-age=300"
    return _file(preview_path, "image/jpeg", request, cache_control=cache_control)


def paper_page_index(request, paper_id):
    """这份原卷到底有哪些页。

    核验证据以前只能看题目所在的那一页，可一道题的答案常常印在下一页，
    老师只能自己另开一份 PDF 对页码。这里只给页码清单：一份 270 页的教材
    走 ``/api/papers/<id>`` 要传 1.4 MB，而这个清单只有几 KB，翻页才有边界。
    """
    if request.method != "GET":
        return HttpResponseNotAllowed(["GET"])
    paper = get_object_or_404(Paper, pk=paper_id)
    pages = sorted(
        {
            page["page_idx"]
            for page in (paper.pages or [])
            if isinstance(page, dict) and type(page.get("page_idx")) is int
        }
    )
    return JsonResponse({"paper_id": str(paper.id), "name": paper.display_name, "pages": pages, "count": len(pages)})


def agent_status(request, paper_id=None):
    from . import intake_agent as agent

    if request.method not in ("GET", "POST") or not paper_id and request.method != "GET":
        return HttpResponseNotAllowed(["GET", "POST"] if paper_id else ["GET"])
    if not paper_id:
        return JsonResponse(
            {"config": agent.settings_info(), "max_pages": agent.MAX_PAGES, "mineru": readers.configured("mineru")}
        )
    paper = get_object_or_404(Paper, pk=paper_id)
    if request.method == "POST":
        rejected = _guard(request)
        if rejected:
            return rejected
        try:
            job = agent.command(paper_id, _body(request) or {})
        except agent.Invalid as error:
            return _error(str(error), 409)
    else:
        job = agent.Job.objects.filter(pk=paper_id).first()
    # 配图取当前题卡的判定，避免用户确认后仍被上次录题报告反复提醒。
    figure_checks = []
    if job and job.state == "done" and not paper.archived and job.report.get("fast", {}).get("checks"):
        for question in paper.questions.filter(approved=False):
            review = source_images.review(question)
            if blocks_approval(review):
                figure_checks.append(
                    {
                        "question_id": question.pk,
                        "number": question.number,
                        "reason": review.get("reason") or "请核对配图",
                    }
                )
    return JsonResponse(
        {
            "job": agent.describe(job),
            "figure_checks": figure_checks,
            "pages": len(paper.pages),
            "status": paper.status,
            "name": paper.display_name,
            "kind": paper.kind,
            "count": paper.questions.count(),
            "archived": paper.archived,
            "has_text": paper.blocks.exclude(text="").exists(),
        }
    )


def agent_config(request):
    from . import intake_agent_settings

    if request.method not in ("GET", "POST"):
        return HttpResponseNotAllowed(["GET", "POST"])
    if request.META.get("REMOTE_ADDR", "") not in {"127.0.0.1", "::1"}:
        return _error("录题模型只在本机设置。", 403)
    if request.method == "GET":
        return JsonResponse(intake_agent_settings.public())
    rejected = _guard(request)
    if rejected:
        return rejected
    payload = _body(request) or {}
    try:
        if payload.get("action") == "test":
            intake_agent_settings.test(payload)
        elif payload.get("action") == "save":
            intake_agent_settings.save(payload)
        else:
            return _error("请选择保存或测试。", 400)
    except intake_agent_settings.ai.SettingsError as error:
        return _error(str(error), 409)
    return JsonResponse(intake_agent_settings.public())


def paper_blocks(request, paper_id):
    """返回文档的版面块（MinerU 或本地文字层解析结果）及页/结构元信息，供外部助手探查切题方式。"""
    if request.method != "GET":
        return HttpResponseNotAllowed(["GET"])
    paper = get_object_or_404(Paper, pk=paper_id)
    page_filter: set[int] | None = None
    raw_pages = (request.GET.get("pages") or request.GET.get("page") or "").strip()
    if raw_pages:
        try:
            page_filter = {int(item.strip()) for item in raw_pages.split(",") if item.strip()}
        except ValueError:
            return _error("页码参数格式不正确")
    queryset = paper.blocks.all().order_by("page_idx", "seq", "id")
    if page_filter is not None:
        queryset = queryset.filter(page_idx__in=page_filter)
    blocks = []
    for block in queryset:
        item = {
            "seq": block.seq,
            "type": block.type,
            "page_idx": block.page_idx,
            "bbox": block.bbox,
            "text": block.text,
        }
        if block.html:
            item["html"] = block.html
            item["table_markdown"] = tables.to_text(block.html)
            item["table_latex"] = tables.to_latex(block.html)
            item["has_merged_cells"] = tables.has_merged_cells(block.html)
        blocks.append(item)
    return JsonResponse(
        {"paper": paper_json(paper), "pages": paper.pages, "structure": paper.structure, "blocks": blocks}
    )


@csrf_exempt
def paper_reparse(request, paper_id):
    """重新解析 (1.10.7): MinerU has been slow on this file; send it again.

    Only while one file is waiting on MinerU.  The worker sees the request at
    its next poll, stops waiting for the old task and uploads the file again.
    A failed paper uses 重试 instead; a book in chunks retries its chunks.
    """
    if request.method != "POST":
        return HttpResponseNotAllowed(["POST"])
    rejected = _guard(request)
    if rejected:
        return rejected
    paper = get_object_or_404(Paper, pk=paper_id)
    if demo.is_demo(paper):
        return _error("示例练习不调用云服务，请继续手工核对。", 409)
    if paper.status != Paper.Status.PARSING:
        return _error("只有正在等 MinerU 的试卷能重新解析；处理失败的试卷请点“重试”", 409)
    if paper.import_chunks.exists():
        return _error("这份资料是分片交给 MinerU 的；某一片出错后可以单独重跑那一片", 409)
    folder = paper_dir(paper)
    try:
        folder.mkdir(parents=True, exist_ok=True)
        (folder / mineru.RESTART_FILE).write_text("restart", encoding="utf-8")
    except OSError:
        return _error("没能通知后台重新解析，请稍后再试", 500)
    return JsonResponse({"paper": paper_json(paper), "message": "已让后台重新把文件交给 MinerU"})


@csrf_exempt
def paper_stop(request, paper_id):
    """Stop locally even when the worker is absent or a remote request is stuck."""
    if request.method != "POST":
        return HttpResponseNotAllowed(["POST"])
    rejected = _guard(request)
    if rejected:
        return rejected
    with transaction.atomic():
        paper = get_object_or_404(Paper.objects.select_for_update(), pk=paper_id)
        already_stopped = paper.status == Paper.Status.FAILED and paper.error == mineru.STOPPED_MESSAGE
        if not already_stopped:
            if paper.status not in _ACTIVE_PAPER_STATUSES:
                return _error("任务已完成或失败，可以直接查看已有成果", 409)
            plan = deepcopy(paper.processing_plan or {})
            plan["revision"] = int(plan.get("revision", 0)) + 1
            paper.processing_plan = plan
            paper.status, paper.error = Paper.Status.FAILED, mineru.STOPPED_MESSAGE
            paper.save(update_fields=["processing_plan", "status", "error", "updated_at"])
            # Pending reads become obsolete; completed/manual bodies and every
            # approval/publication remain untouched.
            paper.questions.filter(
                models.Q(ocr_pending=True)
                | models.Q(reread_requested=True)
                | models.Q(processing_mode="auto", state__in=[Question.State.WAITING, Question.State.READING])
            ).update(content_revision=models.F("content_revision") + 1, reread_requested=False, ocr_pending=False)
            RegionRead.objects.filter(question__paper=paper, status__in=region_reads.ACTIVE).update(
                status=RegionRead.Status.FAILED, error="已停止本机处理，框选结果不再采用。", updated_at=timezone.now()
            )
            figure_jobs.cancel_for_paper(paper.pk, reason="已停止本机处理")
        try:
            # Also wake callers holding an account lease in this worker. The
            # revision is authoritative, so failure to write cannot block stop.
            (paper_dir(paper) / mineru.CANCEL_FILE).write_text("stop", encoding="utf-8")
        except OSError:
            pass
    return JsonResponse(
        {
            "paper": paper_json(paper),
            "stopped": True,
            "message": "已停止本机处理，原文件和已有成果已保留。可以重试或删除未入库任务。",
        }
    )


@csrf_exempt
def paper_read_cut_questions(request, paper_id):
    """Recognize saved crops into normal reviewable drafts; never approve."""
    if request.method != "POST":
        return HttpResponseNotAllowed(["POST"])
    rejected = _guard(request)
    if rejected:
        return rejected
    payload = _body(request)
    if payload is None:
        return _error("请求内容不正确")
    ids = payload.get("question_ids", [])
    if (
        not isinstance(ids, list)
        or len(ids) > 2000
        or any(type(value) is not int or value < 1 for value in ids)
        or len(set(ids)) != len(ids)
    ):
        return _error("请提供不重复的题目编号列表")
    revisions = payload.get("revisions", {})
    if not isinstance(revisions, dict) or any(
        not isinstance(key, str) or not re.fullmatch(r"[1-9][0-9]*", key) or type(value) is not int or value < 0
        for key, value in revisions.items()
    ):
        return _error("题目版本格式不正确")
    skipped, queued_ids, question_revisions = [], [], {}
    with transaction.atomic():
        paper = get_object_or_404(Paper.objects.select_for_update(), pk=paper_id)
        plan_revision = int((paper.processing_plan or {}).get("revision", 0))
        if "revision" in payload and (type(payload["revision"]) is not int or payload["revision"] != plan_revision):
            return _error("原卷处理方式已发生变化，请刷新后再识读", 409)
        if paper.archived or paper.status != Paper.Status.READY:
            return _error("请先完成原卷处理、继续手工或重试，并确认资料结构，再识读已切题目", 409)
        query = paper.questions.select_for_update().select_related("paper")
        if ids:
            query = query.filter(pk__in=ids)
        questions = list(query.order_by("number", "id"))
        selected_ids = {question.pk for question in questions}
        if (ids and selected_ids != set(ids)) or not {int(key) for key in revisions}.issubset(selected_ids):
            return _error("所选题目不属于当前资料或已在回收站，请刷新后重选", 409)
        if demo.is_demo(paper):
            return JsonResponse(
                {
                    "paper": paper_json(paper),
                    "queued": 0,
                    "queued_ids": [],
                    "converted_ids": [],
                    "question_revisions": {},
                    "skipped": [],
                    "message": "练习范围已保存，可直接对照原图核对；练习不调用 AI 识读。",
                }
            )
        converted_ids = promote_saved_readings(paper.pk)
        if converted_ids:
            questions = list(query.order_by("number", "id"))
        published_ids = set(
            PublishedQuestion.objects.filter(
                question_id__in=selected_ids, status=PublishedQuestion.Status.PUBLISHED
            ).values_list("question_id", flat=True)
        )
        candidates = []
        for question in questions:
            suggestion = question.ocr_suggestion if isinstance(question.ocr_suggestion, dict) else {}
            if question.approved or question.pk in published_ids:
                reason = "已审核或有入库记录，已保留"
            elif not source_images.is_image(question):
                reason = "已有文字正文，已保留"
            elif question.ocr_pending or question.reread_requested:
                reason = "已在识读队列中"
            elif (
                suggestion.get("revision") == question.content_revision
                and not suggestion.get("error")
                and isinstance(suggestion.get("stem"), str)
                and suggestion["stem"].strip()
            ):
                reason = "已有识读结果，但当前原卷或人工内容受保护，请对照原卷检查"
            elif cut_guard.has_protected_manual_text(question):
                reason = "已有人工修改的文字，已保留"
            elif not source_images.valid_regions(paper, question.regions):
                reason = "尚未保存有效切题范围"
            else:
                reason = ""
            if reason:
                skipped.append({"id": question.pk, "reason": reason})
            else:
                expected_revision = revisions.get(str(question.pk), question.content_revision)
                if expected_revision != question.content_revision:
                    return _error("所选题目的范围或内容已发生变化，请刷新后再识读", 409)
                candidates.append(question)
        if candidates and not _vision_ready(paper):
            return _error(
                _reader_unavailable_sentence(paper) + "请在“设置 → 服务与密钥”里补上密钥；也可以直接原图审核，"
                "或由当前 AI 助手对照原图编辑。",
                409,
            )
        now = timezone.now()
        for question in candidates:
            # Same invalidation as a single reread, once per newly queued card.
            # Keep the ordered regions, body, manual figures and review evidence.
            # Drop a failed ocr_suggestion immediately so the stage progress flips
            # from「失败」to「进行中」before the worker writes back.
            cleared_candidate = cut_guard.clear_unconfirmed_candidate_source_draft(question)
            question.content_revision += 1
            question.reread_requested = True
            question.ocr_pending = True
            question.ocr_suggestion = {}
            if question.error:
                question.error = ""
            figure_jobs.cancel_for_question(question.pk, reason="已发起重新识读")
            question.flags = [flag for flag in (question.flags or []) if flag != FLAG_PARALLEL_FIGURE_PENDING]
            question.updated_at = now
            update_fields = [
                "content_revision",
                "reread_requested",
                "ocr_pending",
                "ocr_suggestion",
                "error",
                "updated_at",
            ]
            if cleared_candidate:
                update_fields.extend(["edited", "stem", "options", "text_source"])
            question.save(update_fields=update_fields)
            queued_ids.append(question.pk)
            question_revisions[str(question.pk)] = question.content_revision
    message = (
        f"已提交 {len(queued_ids)} 道已切题目，识读完成后可直接审核。"
        if queued_ids
        else "没有新的题目需要识读；可直接查看、审核已有结果。"
    )
    if converted_ids:
        message = f"已恢复 {len(converted_ids)} 道已有识读结果，无需重新识读。" + message
    return JsonResponse(
        {
            "paper": paper_json(paper),
            "queued": len(queued_ids),
            "queued_ids": queued_ids,
            "converted_ids": converted_ids,
            "question_revisions": question_revisions,
            "skipped": skipped,
            "message": message,
        }
    )


@csrf_exempt
def paper_stop_cut_reading(request, paper_id):
    """Stop pending saved-crop reads, including their later manual text rereads."""
    if request.method != "POST":
        return HttpResponseNotAllowed(["POST"])
    rejected = _guard(request)
    if rejected:
        return rejected
    payload = _body(request)
    if payload is None:
        return _error("请求内容不正确")
    ids = payload.get("question_ids", [])
    if (
        not isinstance(ids, list)
        or len(ids) > 2000
        or any(type(value) is not int or value < 1 for value in ids)
        or len(set(ids)) != len(ids)
    ):
        return _error("请提供不重复的题目编号列表")
    revisions = payload.get("revisions", {})
    if not isinstance(revisions, dict) or any(
        not isinstance(key, str) or not re.fullmatch(r"[1-9][0-9]*", key) or type(value) is not int or value < 0
        for key, value in revisions.items()
    ):
        return _error("题目版本格式不正确")
    stopped_ids, question_revisions = [], {}
    with transaction.atomic():
        paper = get_object_or_404(Paper.objects.select_for_update(), pk=paper_id)
        plan_revision = int((paper.processing_plan or {}).get("revision", 0))
        if "revision" in payload and (type(payload["revision"]) is not int or payload["revision"] != plan_revision):
            return _error("原卷处理方式已发生变化，请刷新后再停止识读", 409)
        query = paper.questions.select_for_update()
        if ids:
            query = query.filter(pk__in=ids)
        questions = list(query)
        selected_ids = {question.pk for question in questions}
        if (ids and selected_ids != set(ids)) or not {int(key) for key in revisions}.issubset(selected_ids):
            return _error("所选题目不属于当前资料或已在回收站，请刷新后重选", 409)
        pending = [
            question
            for question in questions
            if (source_images.is_image(question) and (question.ocr_pending or question.reread_requested))
            or (question.processing_mode == "manual" and question.body_mode == "text" and question.ocr_pending)
        ]
        if any(
            revisions.get(str(question.pk), question.content_revision) != question.content_revision
            for question in pending
        ):
            return _error("识读请求已发生变化，请刷新后再停止", 409)
        for question in pending:
            question.content_revision += 1
            question.ocr_pending = False
            question.reread_requested = False
            if not source_images.is_image(question):
                question.state = Question.State.YELLOW if question.flags else Question.State.GREEN
            question.save(update_fields=["content_revision", "ocr_pending", "reread_requested", "state", "updated_at"])
            stopped_ids.append(question.pk)
            question_revisions[str(question.pk)] = question.content_revision
    return JsonResponse(
        {
            "paper": paper_json(paper),
            "stopped": len(stopped_ids),
            "stopped_ids": stopped_ids,
            "question_revisions": question_revisions,
            "message": "已停止本机识读，原图和已有成果已保留；本机不再采用本轮结果，已发出的远端请求可能仍在结束。"
            if stopped_ids
            else "没有正在等待的已切题目识读，已有成果已保留。",
        }
    )


@csrf_exempt
def paper_retry(request, paper_id):
    if request.method != "POST":
        return HttpResponseNotAllowed(["POST"])
    rejected = _guard(request)
    if rejected:
        return rejected
    payload = _body(request)
    if payload is None:
        return _error("请求内容不正确")
    requested_type = payload.get("material_type")
    if requested_type is not None and requested_type not in Paper.MaterialType.values:
        return _error("资料类型不正确")
    with transaction.atomic():
        paper = get_object_or_404(Paper.objects.select_for_update(), pk=paper_id)
        if demo.is_demo(paper):
            return _error("示例练习不调用云服务，请继续手工核对或重新开始练习。", 409)
        if paper.status != Paper.Status.FAILED:
            return _error("只有处理失败的任务需要重试")
        local_mode = (paper.processing_plan or {}).get("mode")
        if local_mode in {"manual", "native"}:
            try:
                if local_mode == "manual":
                    paper, _ = intake.switch_to_manual(paper)
                elif paper.questions.exists() or paper.blocks.exists():
                    paper = intake.select_manual(paper)
                else:
                    intake.prepare(paper, local_mode)
            except Exception as exc:
                return _error(f"本地准备未完成（{type(exc).__name__}），原文件和已有成果已保留", 409)
            (paper_dir(paper) / mineru.CANCEL_FILE).unlink(missing_ok=True)
            return JsonResponse({"paper": paper_json(paper), "message": "已重新准备本地原卷，可继续手工切题"})
        has_blocks = paper.blocks.exists()
        has_questions = paper.questions.exists()
        plan = deepcopy(paper.processing_plan or {})
        plan["revision"] = int(plan.get("revision", 0)) + 1
        plan.pop("mineru_stopped", None)
        plan.pop("fallback_auto_manual", None)
        if plan.get("continue_preserve_existing") is True:
            plan["continue_revision"] = plan["revision"]
        paper.processing_plan = plan
        fields = ["status", "error", "processing_plan", "updated_at"]
        if requested_type is not None and requested_type != paper.material_type:
            # 0008 及更旧版本没有“试卷/教材”字段，迁移时只能保守地按试卷处理。
            # 允许人在还没有任何解析成果时明确改成教材，不靠文件名猜测。
            if paper.kind != "pdf":
                return _error("只有 PDF 任务可以切换试卷/教材模式")
            if has_blocks or has_questions or paper.import_chunks.exists() or paper.publications.exists():
                return _error("这项任务已有解析或审核记录，为保留来源不能再改资料类型")
            paper.material_type = requested_type
            fields.append("material_type")
            if requested_type == Paper.MaterialType.BOOK:
                note = "已明确按教材模式重试：PDF 在本机每 100 页稳定分片。"
                paper.notes = [*(paper.notes or []), note]
                fields.append("notes")
        # 0009 之前失败的教材没有 ImportChunk 记录。重试时按现行策略补建，
        # 避免再次把整本书作为一次 MinerU 请求发送。
        if (
            paper.kind == "pdf"
            and paper.pages
            and not paper.import_chunks.exists()
            and import_planning.pdf_requires_chunks(len(paper.pages), paper.material_type, mineru.MAX_PDF_PAGES)
        ):
            chunk_limit = import_planning.pdf_chunk_page_limit(paper.material_type, mineru.MAX_PDF_PAGES)
            ImportChunk.objects.bulk_create(
                [
                    ImportChunk(paper=paper, **chunk.as_record())
                    for chunk in import_planning.plan_pdf_chunks(len(paper.pages), chunk_limit)
                ]
            )
        # Continuing missing cuts keeps old manual cards alongside a fresh
        # MinerU parse.  Their presence is not evidence that parsing succeeded:
        # a failed submit/poll/download must retry parsing before reading cards.
        retry_continued_parse = not has_blocks and plan.get("continue_preserve_existing") is True
        paper.status = (
            Paper.Status.QUEUED
            if retry_continued_parse
            else Paper.Status.SEGMENTING
            if has_blocks and not has_questions
            else Paper.Status.READING
            if has_questions
            else Paper.Status.QUEUED
        )
        paper.error = ""
        paper.save(update_fields=fields)
        # A stop request the worker never saw must not stop the retry (1.10.8).
        (paper_dir(paper) / mineru.CANCEL_FILE).unlink(missing_ok=True)
        retry_cards = paper.questions.filter(state=Question.State.RED)
        if plan.get("continue_preserve_existing") is True:
            retry_cards = retry_cards.exclude(pk__in=plan.get("continue_existing_question_ids") or [])
        retry_cards.update(state=Question.State.WAITING)
        figure_jobs.cancel_for_paper(paper.pk, reason="试卷任务已重试")
    return JsonResponse(
        {
            "paper": paper_json(paper),
            "message": "已按教材模式分片重试" if requested_type == Paper.MaterialType.BOOK else "已重试处理",
        }
    )


@csrf_exempt
def paper_resegment_preview(request, paper_id):
    """Pure read-only comparison; never invokes readers or mutates the task."""
    if request.method != "POST":
        return HttpResponseNotAllowed(["POST"])
    rejected = _guard(request)
    if rejected:
        return rejected
    if _body(request) is None:
        return _error("请求内容不正确")
    paper = get_object_or_404(Paper, pk=paper_id)
    error = _resegment_safety_error(paper)
    if error:
        return _error(error, 409)
    try:
        report = preview_resegment(paper)
    except RuntimeError as exc:
        return _error(str(exc), 400)
    return JsonResponse({"paper_id": str(paper.pk), "report": report})


def _resegment_safety_error(paper: Paper) -> str:
    if demo.is_demo(paper):
        return "示例练习不重新自动切题，请用手工切题继续练习。"
    if paper.status != Paper.Status.READY:
        return "只有已经完成识读、处于待终审状态的任务可以重新切题"
    if not has_mineru_source(paper):
        return "这项任务没有 MinerU 解析结果，不能重新切题"
    if question_layout.ordinary_deleted(paper).exists():
        return "回收站里还有题卡；请先恢复这些题卡，再重新切题"
    if paper.questions.filter(
        models.Q(state__in=[Question.State.WAITING, Question.State.READING]) | models.Q(reread_requested=True)
    ).exists():
        return "仍有题卡正在识读或等待重读；完成后再重新切题"
    if figure_jobs.active_question_ids(paper.pk):
        return "仍有题卡正在后台处理配图；完成后或取消后再重新切题"
    return ""


@csrf_exempt
def paper_resegment(request, paper_id):
    """按最新规则重新切题；内容没变的题卡（包括已通过的）原样保留。"""
    if request.method != "POST":
        return HttpResponseNotAllowed(["POST"])
    rejected = _guard(request)
    if rejected:
        return rejected
    if _body(request) is None:
        return _error("请求内容不正确")
    with transaction.atomic():
        paper = get_object_or_404(Paper.objects.select_for_update(), pk=paper_id)
        error = _resegment_safety_error(paper)
        if error:
            return _error(error, 409)
        paper.status = Paper.Status.SEGMENTING
        paper.error = ""
        fields = ["status", "error", "updated_at"]
        if (paper.processing_plan or {}).get("continue_preserve_existing") is True:
            plan = deepcopy(paper.processing_plan)
            for key in (
                "continue_preserve_existing",
                "continue_revision",
                "continue_existing_question_ids",
                "continue_render_sha256",
            ):
                plan.pop(key, None)
            paper.processing_plan = plan
            fields.append("processing_plan")
        paper.save(update_fields=fields)
    return JsonResponse({"paper": paper_json(paper)})


def _skip_locate(question) -> dict:
    """过不去的题也要说清「是哪一道」。

    同一本教材里题号会从小节重新开始，「第 1 题」在书上有一百多处；
    页码和题干开头才是唯一能对上的两样东西。
    """
    group = question.group
    stem = " ".join((question.stem or "").split())
    page = _question_first_page(question)
    return {
        "number": question.number,
        "source_kind": question.source_kind,
        "group_title": (group.title or "").strip() if group is not None else "",
        "section": (question.section or "").strip(),
        "stem": stem[:60],
        "page": page,
        "flags": [str(flag) for flag in (question.flags or [])][:3],
    }


@csrf_exempt
def approve_green(request, paper_id):
    if request.method != "POST":
        return HttpResponseNotAllowed(["POST"])
    rejected = _guard(request)
    if rejected:
        return rejected
    paper = get_object_or_404(Paper, pk=paper_id)
    if paper.status == Paper.Status.NEEDS_GROUPING:
        return _error("请先确认资料结构或拆分任务，再标记题卡通过")
    approver = _approver(_body(request) or {})
    if approver is None:
        return _error("by 只能是 human 或 ai")
    now = timezone.now()
    changed = []
    publication_problems = []
    # 1.12.5：通过不了的题逐条说明原因，不再静默跳过。
    skipped = []
    with transaction.atomic():
        # Yellow too: a figure review saved under an older rule can make a card
        # green on screen (“已自动排除疑似多余图”) while the database still says
        # yellow.  Such cards were shown as green and left out here (1.10.4).
        questions = list(
            paper.questions.select_for_update()
            .select_related("paper", "group")
            .filter(state__in=[Question.State.GREEN, Question.State.YELLOW])
        )
        # Approving changes nothing the figure review reads, so each card's is worked out once.
        active_job_ids = figure_jobs.active_question_ids(paper.pk)
        with reusing_reviews():
            for question in questions:
                if question.pk in active_job_ids:
                    skipped.append(
                        {
                            **_skip_locate(question),
                            "category": "配图处理中",
                            "detail": "配图还在后台处理，请稍候或先手动框图/确认无图",
                            "reason": "配图还在后台处理中，请稍候或先手动框图/确认无图",
                        }
                    )
                    continue
                review = stored_or_derived_review(question)
                _strip_obsolete_second_read_flags(question, review)
                # ``stored_or_derived_review`` may rewrite question.state in
                # memory (an upgraded figure review drops the card back to
                # yellow).  Such a card used to be dropped without a word, which
                # is why bulk approval looked like it did nothing.
                if question.state != Question.State.GREEN:
                    pending = [str(flag) for flag in (question.flags or [])][:3]
                    skipped.append(
                        {
                            **_skip_locate(question),
                            "category": pending[0] if pending else "还有待核查的提醒",
                            "detail": "；".join(pending[1:])
                            if len(pending) > 1
                            else ("请先处理" if not pending else ""),
                            "reason": ("还有待核查的提醒：" + "；".join(pending))
                            if pending
                            else "这道题还有待核查的提醒，请先处理",
                        }
                    )
                    continue
                if not question.stem.strip():
                    skipped.append(
                        {
                            **_skip_locate(question),
                            "category": "还没读出题干",
                            "detail": "请先编辑或重新识读",
                            "reason": "还没读出题干，请先编辑或重新识读",
                        }
                    )
                    continue
                if blocks_approval(review):
                    skipped.append(
                        {
                            **_skip_locate(question),
                            "category": "配图状态还没确认",
                            "detail": blocking_message(review),
                            "reason": blocking_message(review),
                        }
                    )
                    continue
                if library.type_blocks_approval(question):
                    skipped.append(
                        {
                            **_skip_locate(question),
                            "category": "题型还没定",
                            "detail": "请先在题号旁边选一下题型",
                            "reason": "题型还没定，请先在题号旁边选一下题型",
                        }
                    )
                    continue
                # Already passed by the same kind of reviewer (or by a person): nothing to do.
                if library.approval_is_current(question) and library.approval_source(question) in {
                    approver[0],
                    "human",
                }:
                    continue
                if not library.approve(question, now=now, source=approver[0], agent=approver[1]):
                    skipped.append(
                        {
                            **_skip_locate(question),
                            "category": "通过状态没能更新",
                            "detail": "请重试",
                            "reason": "这道题的通过状态没能更新，请重试",
                        }
                    )
                    continue
                question.updated_at = now
                changed.append(question)
        Question.objects.bulk_update(
            changed,
            [
                "approved",
                "approved_at",
                "approved_content_hash",
                "approval_source",
                "approval_agent",
                "updated_at",
                # the review as shown (and approved), so the card stays green
                "figure_review",
                "flags",
                "state",
            ],
        )
        for question in changed:
            library.confirm_published_review(question)
            if not demo.is_demo(paper):
                try:
                    library.publish(question)
                except (ValueError, OSError):
                    # A card is not passed if its immutable bank copy cannot be
                    # saved. Other successfully passed cards stay intact.
                    _clear_approval(question)
                    question.save()
                    publication_problems.append(f"第 {question.number} 题保存未完成，请重试或修复来源图片。")
    count = sum(question.approved for question in changed)
    return JsonResponse(
        {"approved": count, "problems": publication_problems, "skipped": skipped, "paper": paper_json(paper)}
    )


@csrf_exempt
def approve_text_direct(request, paper_id):
    if request.method != "POST":
        return HttpResponseNotAllowed(["POST"])
    rejected = _guard(request)
    if rejected:
        return rejected
    paper = get_object_or_404(Paper, pk=paper_id)
    if paper.status == Paper.Status.NEEDS_GROUPING:
        return _error("请先确认资料结构或拆分任务，再批量通过题卡")
    payload = _body(request)
    if payload is None:
        return _error("请求内容不正确")
    approver = _approver(payload)
    if approver is None:
        return _error("by 只能是 human 或 ai")
    if approver[0] != "ai":
        return _error("批量直切通过只按 AI 审核记录，不能记成人工通过")
    dry_run = payload.get("dry_run", True)
    if type(dry_run) is not bool:
        return _error("dry_run 必须是 true 或 false")
    try:
        result = library.approve_text_direct(paper, dry_run=dry_run, agent=approver[1])
    except ValueError as error:
        return _error(str(error), 409)
    result["paper"] = paper_json(paper)
    return JsonResponse(result)


@csrf_exempt
def publish_paper(request, paper_id):
    if request.method != "POST":
        return HttpResponseNotAllowed(["POST"])
    rejected = _guard(request)
    if rejected:
        return rejected
    paper = get_object_or_404(Paper, pk=paper_id)
    if demo.is_demo(paper):
        return JsonResponse({"error": demo.PUBLISH_REFUSED, "demo": True}, status=409)
    if paper.status == Paper.Status.NEEDS_GROUPING:
        return _error("请先确认资料结构或拆分任务，再入库")
    payload = _body(request) or {}
    # 1.10.5: the page sends the cards in small batches (question_ids) so it can
    # show how far it got; without them every approved card is taken (tiyouju).
    ids = payload.get("question_ids")
    if ids is not None and (
        not isinstance(ids, list)
        or len(ids) > 200
        or not all(isinstance(value, int) and not isinstance(value, bool) for value in ids)
    ):
        return _error("question_ids 需为最多 200 个题卡编号")
    questions = (
        paper.questions.filter(approved=True)
        .select_related("paper", "group")
        .prefetch_related(
            Prefetch(
                "publications",
                queryset=PublishedQuestion.objects.only(*library.LIVE_PUBLICATION_FIELDS, "review_source").order_by(
                    "-version"
                ),
                to_attr="versions",
            )
        )
    )
    if ids is not None:
        questions = questions.filter(pk__in=ids)
    created, unchanged, problems = 0, 0, []
    for question in questions:
        if library.already_published(question):
            unchanged += 1
            continue
        try:
            _, is_new = library.publish(question)
        except ValueError as error:
            problems.append(str(error))
            continue
        created += int(is_new)
        unchanged += int(not is_new)
    return JsonResponse({"created": created, "unchanged": unchanged, "problems": problems, "paper": paper_json(paper)})


@csrf_exempt
def publish_cut_images(request, paper_id):
    """将已切割的原图题卡直接标记通过并批量入库（不要求先 AI 识读，也允许题型未定）。"""
    if request.method != "POST":
        return HttpResponseNotAllowed(["POST"])
    rejected = _guard(request)
    if rejected:
        return rejected
    paper = get_object_or_404(Paper, pk=paper_id)
    if demo.is_demo(paper):
        return JsonResponse({"error": demo.PUBLISH_REFUSED, "demo": True}, status=409)
    if paper.status == Paper.Status.NEEDS_GROUPING:
        return _error("请先确认资料结构或拆分任务，再将原图题卡入库")
    payload = _body(request) or {}
    approver = _approver(payload)
    if approver is None:
        return _error("by 只能是 human 或 ai")
    ids = payload.get("question_ids")
    if ids is not None and (
        not isinstance(ids, list)
        or len(ids) > 500
        or any(not isinstance(value, int) or isinstance(value, bool) or value < 1 for value in ids)
    ):
        return _error("question_ids 需为最多 500 个题卡编号")
    now = timezone.now()
    published_count = 0
    unchanged_count = 0
    problems: list[str] = []
    skipped: list[dict] = []
    with transaction.atomic():
        query = (
            paper.questions.select_for_update()
            .select_related("paper", "group")
            .filter(body_mode="source_image")
            .order_by("number", "id")
        )
        if ids is not None:
            query = query.filter(pk__in=ids)
        for question in list(query):
            if question.ocr_pending or question.reread_requested or question.state not in library.REVIEWABLE_STATES:
                skipped.append(
                    {
                        **_skip_locate(question),
                        "category": "正在识读中",
                        "detail": "请等待识读完成或先停止识读",
                        "reason": "这道题正在识读中，暂不直接原图入库",
                    }
                )
                continue
            if figure_jobs.has_active_job(question.pk, paper_id=paper.pk):
                skipped.append(
                    {
                        **_skip_locate(question),
                        "category": "配图处理中",
                        "detail": "请等待后台配图完成或先手动框图",
                        "reason": "这道题正在后台处理配图，暂不直接原图入库",
                    }
                )
                continue
            if not source_images.body_valid(question):
                skipped.append(
                    {
                        **_skip_locate(question),
                        "category": "原卷裁片无效",
                        "detail": "请先在原卷中调整范围",
                        "reason": "原卷范围或裁片无效，请先调整范围",
                    }
                )
                continue
            if library.already_published(question):
                unchanged_count += 1
                continue
            library.approve(question, now=now, source=approver[0], agent=approver[1])
            question.updated_at = now
            question.save(
                update_fields=[
                    "approved",
                    "approved_at",
                    "approved_content_hash",
                    "approval_source",
                    "approval_agent",
                    "updated_at",
                ]
            )
            try:
                _, is_new = library.publish(question)
            except (ValueError, OSError) as exc:
                _clear_approval(question)
                question.save(
                    update_fields=[
                        "approved",
                        "approved_at",
                        "approved_content_hash",
                        "approval_source",
                        "approval_agent",
                        "updated_at",
                    ]
                )
                problems.append(f"第 {question.number} 题入库未完成：{exc}")
                continue
            published_count += int(is_new)
            unchanged_count += int(not is_new)
    return JsonResponse(
        {
            "published": published_count,
            "unchanged": unchanged_count,
            "problems": problems,
            "skipped": skipped,
            "paper": paper_json(Paper.objects.get(pk=paper.pk)),
        }
    )


@csrf_exempt
def demo_paper(request):
    """Open the practice paper for 新手教学 (``reset`` starts it over)."""
    if request.method != "POST":
        return HttpResponseNotAllowed(["POST"])
    rejected = _guard(request)
    if rejected:
        return rejected
    payload = _body(request) or {}
    try:
        course = payload.get("course", "full")
        if course not in {"full", "basics"}:
            return _error("请选择基础练习或完整示例")
        paper = demo.create_demo_paper(reset=payload.get("reset") is True, course=course)
    except FileNotFoundError as error:
        return _error(str(error), 500)
    return JsonResponse(
        {
            "paper": paper_json(paper),
            "restart_required": course == "basics" and (paper.structure or {}).get("course") != "basics",
            "practice": {"library_url": f"/practice/{paper.pk}", "export_url": f"/api/demo/{paper.pk}/export-pdf"},
        },
        status=201,
    )


@csrf_exempt
def add_question(request, paper_id):
    if request.method != "POST":
        return HttpResponseNotAllowed(["POST"])
    rejected = _guard(request)
    if rejected:
        return rejected
    paper = get_object_or_404(Paper, pk=paper_id)
    payload = _body(request)
    if payload is None:
        return _error("请求内容不正确")
    try:
        operation, repeated = question_layout.mutate(
            paper.pk,
            {
                "kind": "add",
                "layout_revision": payload.get("layout_revision", paper.layout_revision),
                "client_request_id": payload.get("client_request_id", str(uuid.uuid4())),
                "sources": [],
                "targets": [
                    {key: payload[key] for key in ("number", "group_id", "question_type", "regions") if key in payload}
                ],
            },
            request_payload={"route": "legacy-add", "payload": payload},
        )
        data = _layout_response(paper.pk, operation, already_applied=repeated)
        question = Question.objects.filter(pk__in=operation.target_ids).select_related("paper", "group").first()
        data["question"] = question_json(question) if question else None
        return JsonResponse(data, status=200 if repeated else 201)
    except question_layout.LayoutError as error:
        return _layout_error(error, paper.pk)


def _layout_error(error, paper_id):
    revision = Paper.objects.filter(pk=paper_id).values_list("layout_revision", flat=True).first()
    return JsonResponse({"error": str(error), "layout_revision": revision}, status=error.status)


def _layout_response(paper_id, operation=None, **extra):
    paper = get_object_or_404(Paper, pk=paper_id)
    questions = list(paper.questions.select_related("paper", "group").order_by("group__sequence", "number", "id"))
    question_layout.prepare_fingerprints(questions)
    latest = question_layout._latest(paper)
    guards = cut_guard.reasons_for(questions)
    return {
        "paper": paper_json(paper),
        "questions": [question_json(row, None, guards.get(row.pk)) for row in questions],
        "layout_revision": paper.layout_revision,
        "operation": question_layout.operation_json(operation, paper) if operation else None,
        "latest_operation": question_layout.operation_json(latest, paper, snapshots=False) if latest else None,
        **extra,
    }


@csrf_exempt
def paper_question_layout(request, paper_id):
    if request.method not in {"GET", "POST"}:
        return HttpResponseNotAllowed(["GET", "POST"])
    paper = get_object_or_404(Paper, pk=paper_id)
    try:
        if request.method == "GET":
            request_id = request.GET.get("client_request_id")
            operations = question_layout.history(paper, request_id)
            data = _layout_response(paper.pk, operations[0] if request_id and operations else None)
            data["operations"] = [question_layout.operation_json(operation, paper) for operation in operations]
            return JsonResponse(data)
        rejected = _guard(request)
        if rejected:
            return rejected
        operation, repeated = question_layout.mutate(paper.pk, _body(request))
        return JsonResponse(_layout_response(paper.pk, operation, already_applied=repeated))
    except question_layout.LayoutError as error:
        return _layout_error(error, paper.pk)


@csrf_exempt
def paper_question_layout_undo(request, paper_id, operation_id):
    if request.method != "POST":
        return HttpResponseNotAllowed(["POST"])
    rejected = _guard(request)
    if rejected:
        return rejected
    get_object_or_404(Paper, pk=paper_id)
    try:
        operation, repeated = question_layout.undo(paper_id, operation_id, _body(request))
        invalidate_paper_detail_cache(paper_id)
        return JsonResponse(_layout_response(paper_id, operation, already_undone=repeated))
    except question_layout.LayoutError as error:
        return _layout_error(error, paper_id)


@csrf_exempt
def question_figure_layout(request, question_id) -> HttpResponse:
    """#90 B: 只读回显一道题所有配图的版式与可用锚点候选。"""
    if request.method != "GET":
        return HttpResponseNotAllowed(["GET"])
    question = get_object_or_404(Question.objects.select_related("paper"), pk=question_id)
    return JsonResponse(figure_layout_api.serialize_figure_layout(question))


@csrf_exempt
def paper_layout_check(request, paper_id) -> HttpResponse:
    """#90 C: 整卷或指定题卡的配图排版自检接口（wrap 降级 / 栏宽冲突 / 跨页风险 / 建议）。"""
    if request.method not in {"GET", "POST"}:
        return HttpResponseNotAllowed(["GET", "POST"])
    paper = get_object_or_404(Paper, pk=paper_id)
    if request.method == "POST":
        payload = _body(request) or {}
        if not isinstance(payload, dict):
            return _error("请求体应为 JSON 对象")
        paper_size = payload.get("paper_size") or "a4"
        columns = payload.get("columns")
        seal_line = bool(payload.get("seal_line"))
        raw_qids = payload.get("question_ids")
        question_ids = [int(x) for x in raw_qids] if isinstance(raw_qids, list) and raw_qids else None
    else:
        paper_size = request.GET.get("paper_size") or "a4"
        raw_cols = request.GET.get("columns")
        columns = int(raw_cols) if raw_cols and raw_cols.isdigit() else None
        seal_line = request.GET.get("seal_line") in {"1", "true", "True"}
        raw_qids = request.GET.get("question_ids") or ""
        question_ids = [int(x) for x in raw_qids.split(",") if x.strip().isdigit()] or None
    try:
        report = figure_layout_api.check_paper_layout(
            paper, question_ids=question_ids, paper_size=paper_size, columns=columns, seal_line=seal_line
        )
    except figure_layout_api.FigureLayoutError as error:
        return JsonResponse(error.to_dict(), status=error.status)
    return JsonResponse(report)


@csrf_exempt
def paper_figure_layout_batch(request, paper_id) -> HttpResponse:
    """#90 D: 批量提交整卷配图版式（逐条隔离回报成功/失败，成功项合并为一条可 layout undo 的操作）。"""
    if request.method != "POST":
        return HttpResponseNotAllowed(["POST"])
    rejected = _guard(request)
    if rejected:
        return rejected
    get_object_or_404(Paper, pk=paper_id)
    payload = _body(request)
    if not isinstance(payload, dict):
        return _error("请求体应为 JSON 对象")
    actor = _approver(payload)
    if actor is None:
        return _error("by 只能是 human 或 ai")
    try:
        result = figure_layout_api.apply_figure_layout_batch(paper_id, payload, actor=actor)
    except figure_layout_api.FigureLayoutError as error:
        return JsonResponse(error.to_dict(), status=error.status)
    if result.get("changed_cards"):
        invalidate_paper_detail_cache(paper_id)
    return JsonResponse(result)


@csrf_exempt
def paper_agent_cut(request, paper_id):
    """外部 AI 助手批量切题端口（支持直录双轨与安全重切）。"""
    if request.method != "POST":
        return HttpResponseNotAllowed(["POST"])
    rejected = _guard(request)
    if rejected:
        return rejected
    paper = get_object_or_404(Paper, pk=paper_id)
    payload, body_error = _body_checked(request, limit=AGENT_CUT_BODY_LIMIT)
    if body_error is not None:
        return body_error
    try:
        operation, repeated, created_ids, replaced_ids, skipped_protected = agent_cutting.apply_cuts(paper.pk, payload)
    except question_layout.LayoutError as error:
        return _layout_error(error, paper.pk)
    invalidate_paper_detail_cache(paper.pk)
    response = _layout_response(paper.pk, operation, already_applied=repeated)
    response["created_ids"] = created_ids
    response["replaced_ids"] = replaced_ids
    response["skipped_protected"] = skipped_protected
    return JsonResponse(response)


@csrf_exempt
def paper_backfill_anchors(request, paper_id):
    """为指定资料里缺失 source_anchor_seq 的历史题卡补齐原卷阅读锚点。"""
    if request.method != "POST":
        return HttpResponseNotAllowed(["POST"])
    rejected = _guard(request)
    if rejected:
        return rejected
    paper = get_object_or_404(Paper, pk=paper_id)
    payload, body_error = _body_checked(request)
    if body_error is not None:
        return body_error
    assert payload is not None
    try:
        result = agent_cutting.backfill_anchors(paper.pk, force=bool(payload.get("force")))
    except question_layout.LayoutError as error:
        return _error(str(error), error.status)
    if result.get("updated"):
        invalidate_paper_detail_cache(paper.pk)
    return JsonResponse(result)


# ---------------------------------------------------------------- 题卡


def _question(question_id) -> Question:
    return get_object_or_404(Question.objects.select_related("paper"), pk=question_id)


def _saved_configuration() -> dict | None:
    try:
        return preferences.load_configuration() if preferences.preference_path().is_file() else None
    except preferences.PreferenceError:
        return None


def _reader_scope(paper: Paper | None = None):
    """The service scope this paper's reading worker will run in."""
    return readers.selected_services_only(bool((paper.processing_plan or {}).get("auto_fallback")) if paper else False)


def _reader_readiness(paper: Paper | None = None) -> dict:
    """The same readiness answer the worker will give, for this paper.

    An automatic import that fell back to manual keeps ``auto_fallback``, and
    the worker then keeps that scope: a service that already answered may not be
    swapped for another when its call fails.  A service that was never usable is
    not in that scope, so asking here and asking in the worker now give the same
    answer instead of “可以读” followed by “没有配置所选主读模型的 API Key”.
    """
    with _reader_scope(paper):
        return readers.primary_readiness(_saved_configuration())


def _vision_ready(paper: Paper | None = None) -> bool:
    """A vision service can read this paper (框选识读 and 识读这题 both need one;
    AI-assistant reading has none and is handled by its own branch)."""
    with _reader_scope(paper):
        return readers.primary_engine(_saved_configuration()) is not None


def _reading_ready() -> bool:
    """A new paper can be read: some vision service has a key (the worker
    falls back to it), or the saved choice is AI-assistant reading."""
    return _vision_ready() or readers.assistant_mode(_saved_configuration())


def _cloud_cut_ready() -> bool:
    """Cloud cutting only needs MinerU.

    1.12.7: this used to be ``configured("mineru") and _reading_ready()``, which
    tied two different jobs together.  MinerU reads the page and cuts the cards
    by itself; a vision service is only needed afterwards, when someone asks to
    read one specific card.  Requiring it here meant a machine with a perfectly
    good MinerU token silently refused to cut photos and scans at all — the
    teacher got "处理失败" with no way to tell what was missing.  The missing
    reader is now reported where it actually matters, at the reading step.
    """
    return readers.configured("mineru")


def _reader_unavailable_sentence(paper: Paper | None) -> str:
    """Say which service is missing instead of “配置一家模型”.

    A teacher can act on “还没有配置任何看图读题服务”; “请先配置一家看图读题模型”
    makes them open the settings and compare lists themselves.  Reaching this
    sentence means nothing at all is configured — a configured service is
    always used, even when the chosen one has no key.  The original image and
    every saved question stay either way.
    """
    readiness = _reader_readiness(paper)
    service = str(readiness.get("label") or "")
    return (
        f"还没有可用的看图读题模型：所选的“{service}”还没有 API Key，本机也没有其他已配置的服务。"
        if service
        else "还没有可用的看图读题模型，本机没有已配置的服务。"
    )


def _clear_approval(question: Question) -> None:
    question.approved = False
    question.approved_at = None
    question.approved_content_hash = ""
    question.approval_source = ""
    question.approval_agent = ""


def _decided_by(review: dict, actor: tuple[str, str]) -> dict:
    """A figure decision made through the API stays a manual decision (so the
    automatic check never overrides it); an AI assistant's is labelled as such."""
    if actor[0] != "ai":
        return review
    reason = review.get("reason", "")
    reason = reason.replace("已人工确认", f"{actor[1]}确认").replace("由人工设置", f"由{actor[1]}设置")
    return {**review, "reason": reason, "decided_by": "ai", "agent": actor[1]}


def _approver(payload: dict) -> tuple[str, str] | None:
    """Who is approving: the page is a person; tiyouju/MCP say ``by: "ai"``."""
    source = payload.get("by", "human")
    if source not in library.APPROVAL_SOURCES:
        return None
    return source, library.agent_name(payload.get("agent")) if source == "ai" else ""


def _apply_figure_review(question: Question, review: dict) -> None:
    """Store a local decision and keep legacy flags/state in sync for old clients."""
    question.figure_review = review
    question.flags = [
        flag for flag in (question.flags or []) if not figure_flag(flag) and flag != FLAG_PARALLEL_FIGURE_PENDING
    ]
    if review.get("source") == "human":
        # A person picked the figures or confirmed there is none: “别的题认为有一张图
        # 属于本题，请确认是否需要” is answered (it stayed on cards confirmed 无图).
        question.flags = [flag for flag in question.flags if flag not in DECISION_FLAGS]
    if review.get("status") == BLOCKED_MISSING:
        question.flags.append(
            FLAG_NO_FIGURE if review.get("cue_matches") and not question.figures else FLAG_UNFOUND_FIGURE
        )
    elif review.get("status") == CONFLICT:
        question.flags.append(
            FLAG_UNFOUND_FIGURE if "candidate_unclassified" in (review.get("signals") or []) else FLAG_UNCUED_FIGURE
        )
    if question.state in library.REVIEWABLE_STATES:
        question.state = Question.State.YELLOW if question.flags else Question.State.GREEN


def _apply_figure_display_patches_to_list(
    raw_figures, patches, *, stem: str = "", col_width_mm: float = 178.0, strict_anchor: bool = False
) -> tuple[list, bool]:
    """Apply display-only metadata patches onto a figures list (shared by Question and PublishedQuestion)."""
    if not isinstance(patches, list):
        raise ValueError("配图显示设置格式不正确")
    figures = deepcopy(list(raw_figures or []))
    if not figures and patches:
        raise ValueError("这道题当前没有可调整的配图")
    allowed = {
        "index",
        "width_mm",
        "width",
        "caption",
        "layout",
        "mode",
        "align",
        "anchor",
        "after",
        "anchor_host",
        "row_group",
        "row",
        "number",
        "span_columns",
    }
    changed = False
    for patch in patches:
        if not isinstance(patch, dict) or set(patch) - allowed:
            raise ValueError("配图显示设置包含不支持的字段")
        idx = patch.get("index")
        if type(idx) is not int or not 0 <= idx < len(figures) or not isinstance(figures[idx], dict):
            raise ValueError("找不到对应的配图")
        target = figures[idx]
        if figure_layout_api.apply_layout_fields_to_figure(
            target, patch, stem=stem, col_width_mm=col_width_mm, strict_anchor=strict_anchor
        ):
            changed = True
    return figures, changed


def _apply_figure_display_patches(
    question: Question, patches, *, col_width_mm: float = 178.0, strict_anchor: bool = False
) -> bool:
    """Apply display-only metadata patches onto question.figures."""
    figures, changed = _apply_figure_display_patches_to_list(
        question.figures, patches, stem=question.stem or "", col_width_mm=col_width_mm, strict_anchor=strict_anchor
    )
    if changed:
        question.figures = figures
    return changed


@csrf_exempt
def library_figure_display(request, publication_id) -> HttpResponse:
    """Display-only figure width/layout/align patch on a published library question (zero version/content_hash churn)."""
    if request.method != "POST":
        return HttpResponseNotAllowed(["POST"])
    rejected = _guard(request)
    if rejected:
        return rejected
    try:
        payload = json.loads(request.body.decode("utf-8") or "{}")
    except (UnicodeDecodeError, json.JSONDecodeError):
        return _error("请求体不是有效的 JSON")
    if not isinstance(payload, dict):
        return _error("请求体应为 JSON 对象")
    actor_hdr = (request.META.get("HTTP_X_QB_ACTOR") or "").strip().lower()
    approver = _approver(payload)
    if actor_hdr in {"ai", "agent"} or (approver is not None and approver[0] == "ai"):
        return _error("这道题已入库，AI 助手不能直接修改配图排版。", 409)
    pub = get_object_or_404(PublishedQuestion, pk=publication_id)
    if pub.status != PublishedQuestion.Status.PUBLISHED:
        return _error("只能调整已入库题目的配图显示设置。", 409)
    raw_figures = (pub.content or {}).get("figures") or []
    try:
        updated_figures, changed = _apply_figure_display_patches_to_list(raw_figures, payload.get("figures"))
    except ValueError as error:
        return _error(str(error))
    if changed:
        next_content = deepcopy(pub.content or {})
        next_content["figures"] = updated_figures
        library.sync_figure_display_metadata(pub, next_content)
        pub.refresh_from_db(fields=["content"])
        if pub.question_id:
            source_q = Question.objects.filter(pk=pub.question_id).first()
            if source_q is not None:
                try:
                    q_changed = _apply_figure_display_patches(source_q, payload.get("figures"))
                    if q_changed:
                        source_q.save(update_fields=["figures", "updated_at"])
                        invalidate_paper_detail_cache(source_q.paper_id)
                except ValueError:
                    pass
    return JsonResponse(
        {"ok": True, "publication_id": str(pub.id), "figures": (pub.content or {}).get("figures") or []}
    )


def _apply_text_edit(question: Question, payload: dict, actor: tuple[str, str]) -> None:
    """把一份题面改动写到题卡上。

    1.26.34：助手交上来的题面改动和老师自己改字走同一条路 —— 同样的清洗、同样的
    提醒、同样的「改了就重新待核对」。助手和人只有署名不一样，规则不打折。
    题目本身没动过，就不动它。
    """
    previous_ignored = _saved_ignored_candidates(question)
    stem = payload.get("stem")
    options = payload.get("options", {})
    if not isinstance(stem, str) or not stem.strip() or len(stem) > 20000:
        raise ValueError("题干不能为空")
    if (
        not isinstance(options, dict)
        or set(options) - set(library.OPTION_KEYS)
        or not all(isinstance(v, str) and len(v) <= 4000 for v in options.values())
    ):
        raise ValueError("选项格式不正确")
    kind = payload.get("question_type", question.question_type)
    if kind not in TYPES:
        raise ValueError("题型不正确")
    for key in ("answer", "analysis"):
        if key in payload and (not isinstance(payload[key], str) or len(payload[key]) > 20000):
            raise ValueError("答案或解析格式不正确")
    if "origin" in payload and (not isinstance(payload["origin"], str) or len(payload["origin"]) > 400):
        raise ValueError("题源格式不正确")
    if "section" in payload and (
        not isinstance(payload["section"], str)
        or len(payload["section"].strip()) > 120
        or any(ord(c) < 32 for c in payload["section"])
    ):
        raise ValueError("章节目录格式不正确（最多 120 字）")
    origin = prose.clean_origin(payload["origin"]) if "origin" in payload else question.origin
    tidied = prose.tidy_fields(
        {
            "stem": fix_symbols(stem.strip()),
            "options": {k: fix_symbols(v.strip()) for k, v in options.items() if v.strip()},
            "question_type": kind,
            "answer": fix_symbols(payload.get("answer", question.answer).strip()),
            "analysis": fix_symbols(payload.get("analysis", question.analysis).strip()),
        },
        origin=origin,
    )
    previous_type = question.question_type
    previous_stem = question.stem or ""
    question.stem = tidied["stem"].strip()
    if question.figures:
        question.figures = library.rebind_figure_anchors_after_stem_edit(
            previous_stem, question.stem, list(question.figures)
        )
    if "figure_display" in payload and payload["figure_display"] is not None:
        _apply_figure_display_patches(question, payload["figure_display"])
    question.options = tidied["options"]
    question.question_type = tidied.get("question_type", kind)
    question.answer = tidied["answer"]
    question.analysis = tidied["analysis"]
    question.origin = tidied["origin"]
    if "section" in payload:
        question.section = payload["section"].strip()[:120]
    if question.question_type != previous_type and qtypes.decided(question.question_type):
        question.type_locked = True
    question.edited = True
    question.body_mode = "text"
    question.reread_requested = False
    # “assistant”：AI 助手（tiyouju）改的字，题卡上不说成“人工修改”。
    question.text_source = "assistant" if actor[0] == "ai" else "human"
    has_active_fig_job = figure_jobs.has_active_job(question.pk, paper_id=question.paper_id)
    # 只留下截图范围的提醒；“MinerU 初稿”这类提醒随这次改字一起解决。
    question.flags = [
        f
        for f in question.flags
        if (not figure_flag(f) and "截图" in f and f not in TEXT_DRAFT_FLAGS)
        or (has_active_fig_job and f == FLAG_PARALLEL_FIGURE_PENDING)
    ]
    if not has_active_fig_job:
        question.figure_review = {}
        review = stored_or_derived_review(question, ignored_candidates=previous_ignored)
        if previous_ignored:
            review = {**review, "ignored_candidates": previous_ignored, "excluded_count": len(previous_ignored)}
        _apply_figure_review(question, review)
    question.flags = qtypes.with_flag(question.flags, question.question_type)
    question.state = Question.State.YELLOW if question.flags else Question.State.GREEN
    question.error = ""
    # 保存编辑和终审是两个独立动作；人必须看到保存后的最终版本再点“通过”。
    _clear_approval(question)


@csrf_exempt
def question_region_read(request, question_id):
    """框选识读：POST 排队读原卷上框出的一小块（只读，不改题卡）；DELETE 收起结果。"""
    if request.method not in {"POST", "DELETE"}:
        return HttpResponseNotAllowed(["POST", "DELETE"])
    rejected = _guard(request)
    if rejected:
        return rejected
    payload = _body(request)
    if payload is None:
        return _error("请求内容不正确")
    question = get_object_or_404(Question.objects.select_related("paper"), pk=question_id)
    if request.method == "POST" and demo.is_demo(question.paper):
        return _error("示例练习不调用云服务。可以练习画框，再对照原卷手工编辑。", 409)
    request_id = payload.get("client_request_id")
    if request_id is not None and (
        not isinstance(request_id, str) or not re.fullmatch(r"[A-Za-z0-9_-]{1,100}", request_id)
    ):
        return _error("识读请求编号不正确")
    if request.method == "DELETE":
        read_id = payload.get("read_id")
        if read_id is not None and (type(read_id) is not int or read_id < 1):
            return _error("识读记录编号不正确")
        with transaction.atomic():
            question = get_object_or_404(Question.objects.select_for_update().select_related("paper"), pk=question_id)
            jobs = question.region_reads.all()
            if read_id is not None:
                jobs = jobs.filter(pk=read_id)
            if request_id is not None:
                matched = jobs.filter(recommendation__client_request_id=request_id).first()
                if (
                    matched is None
                    and not question.region_reads.filter(recommendation__client_request_id=request_id).exists()
                ):
                    matched = RegionRead(question=question, page_idx=0, bbox=[], target="auto")
                if matched is not None:
                    matched.status, matched.error = RegionRead.Status.FAILED, "已取消本机等待"
                    matched.recommendation = {"client_request_id": request_id, "cancelled": True}
                    matched.save()
            else:
                jobs.delete()
        return JsonResponse({"question": question_json(question)})
    if "revision" in payload and (
        type(payload["revision"]) is not int or payload["revision"] != question.content_revision
    ):
        return _error("题目已发生变化，请刷新后重新框选", 409)
    target = payload.get("target", "auto")
    if target not in region_reads.TARGETS:
        return _error("框选识读的方式不正确，请重新框选")
    page_idx = payload.get("page_idx")
    pages = {int(page["page_idx"]) for page in question.paper.pages or []}
    if type(page_idx) is not int or page_idx not in pages:
        return _error("页码不正确")
    bbox = _valid_bbox(payload.get("bbox"))
    if bbox is None or bbox[2] - bbox[0] < 4 or bbox[3] - bbox[1] < 2:
        return _error("框太小了，请框住要识读的整行字")
    if not _vision_ready(question.paper):
        return _error(region_reads.NO_ENGINE)
    with transaction.atomic():
        question = get_object_or_404(Question.objects.select_for_update().select_related("paper"), pk=question_id)
        if "revision" in payload and payload["revision"] != question.content_revision:
            return _error("题目已发生变化，请刷新后重新框选", 409)
        if (
            request_id is not None
            and question.region_reads.filter(recommendation__client_request_id=request_id).exists()
        ):
            return JsonResponse({"question": question_json(question)})
        question.region_reads.exclude(recommendation__cancelled=True, recommendation__has_key="cancelled").delete()
        recommendation = region_reads.queued_recommendation(question)
        if request_id is not None:
            recommendation["client_request_id"] = request_id
        RegionRead.objects.create(
            question=question, page_idx=page_idx, bbox=bbox, target=target, recommendation=recommendation
        )
    return JsonResponse({"question": question_json(question)})


@csrf_exempt
def question_action(request, question_id, action: str):
    if request.method != "POST":
        return HttpResponseNotAllowed(["POST"])
    rejected = _guard(request)
    if rejected:
        return rejected
    payload = _body(request)
    if payload is None:
        return _error("请求内容不正确")
    if action == "regions":
        question = _question(question_id)
        actor = _approver(payload)
        if actor is None:
            return _error("by 只能是 human 或 ai")
        try:
            operation, repeated = question_layout.mutate(
                question.paper_id,
                {
                    "kind": "regions",
                    "layout_revision": payload.get("layout_revision", question.paper.layout_revision),
                    "client_request_id": payload.get("client_request_id", str(uuid.uuid4())),
                    "sources": [
                        {
                            "id": question.pk,
                            "revision": payload.get("revision", question.content_revision),
                            "fingerprint": payload.get("fingerprint", question_layout.fingerprint(question)),
                        }
                    ],
                    "targets": [{"regions": payload.get("regions")}],
                },
                request_payload={"route": "legacy-regions", "question_id": question.pk, "payload": payload},
            )
            data = _layout_response(question.paper_id, operation, already_applied=repeated)
            figure_jobs.cancel_for_question(question.pk, reason="题目范围已调整")
            question.refresh_from_db()
            data["question"] = question_json(question)
            return JsonResponse(data)
        except question_layout.LayoutError as error:
            return _layout_error(error, question.paper_id)
    now = timezone.now()
    with transaction.atomic():
        question = get_object_or_404(Question.objects.select_for_update().select_related("paper"), pk=question_id)
        actor = _approver(payload)
        if actor is None:
            return _error("by 只能是 human 或 ai")
        if "revision" in payload and (
            type(payload["revision"]) is not int or payload["revision"] != question.content_revision
        ):
            return _error("题目已发生变化，请刷新后再操作", 409)
        if action == "links":
            try:
                links = question_links.normalize_links(payload.get("links"))
            except question_links.LinkError as error:
                return _error(str(error))
            question.links = links
            question.save(update_fields=["links", "updated_at"])
            return JsonResponse({"question": question_json(question)})
        if action == "annotations":
            try:
                name = (
                    question_annotations.clean_name(payload.get("name"))
                    if "name" in payload
                    else str(question.display_name or "")
                )
                note = (
                    question_annotations.clean_note(payload.get("note"))
                    if "note" in payload
                    else str(question.note or "")
                )
            except question_annotations.AnnotationError as error:
                return _error(str(error))
            question.display_name = name
            question.note = note
            question.save(update_fields=["display_name", "note", "updated_at"])
            return JsonResponse({"question": question_json(question)})
        if action == "intake-meta":
            # 审核页直接打知识点 / 评星。这一步还在核对台上，题卡没有 PublishedQuestion
            # 快照，所以只落到草稿字段上；入库时由 library.publish 一次性补成正式
            # 标签关系与 difficulty_stars。两样都属元数据，改完不要求重新终审。
            fields = []
            if "tags" in payload:
                raw = payload.get("tags") or []
                if not isinstance(raw, list) or len(raw) > 8:
                    return _error("审核页最多先挂 8 个知识点")
                try:
                    tag_ids = list(dict.fromkeys(str(uuid.UUID(str(value))) for value in raw))
                except (ValueError, TypeError):
                    return _error("知识点编号格式不正确")
                known = {str(row.pk) for row in LibraryTag.objects.filter(pk__in=tag_ids)}
                if known != set(tag_ids):
                    return _error("有知识点已不在标签目录，请刷新后重选", 409)
                retired = [row.name for row in LibraryTag.objects.filter(pk__in=tag_ids, active=False)]
                if retired:
                    return _error(f"“{'、'.join(retired)}”已停用，不能再贴到题目上", 409)
                question.intake_tag_ids = tag_ids
                fields.append("intake_tag_ids")
            if "stars" in payload:
                stars = payload.get("stars")
                if stars is not None and (type(stars) is not int or not 0 <= stars <= 5):
                    return _error("星级只能是 1–5（0 表示取消评分）")
                question.intake_stars = (stars or None) if stars is not None else question.intake_stars
                fields.append("intake_stars")
            if not fields:
                return _error("没有要保存的知识点或评分")
            question.save(update_fields=[*fields, "updated_at"])
            return JsonResponse({"question": question_json(question)})
        if action == "figure-display":
            if (
                actor[0] == "ai"
                and PublishedQuestion.objects.filter(
                    question=question, status=PublishedQuestion.Status.PUBLISHED
                ).exists()
            ):
                return _error("这道题已入库，AI 助手不能直接修改配图排版。", 409)
            try:
                spec = figure_layout_api.paper_column_spec(
                    paper_size=payload.get("paper_size") or "a4",
                    columns=payload.get("columns"),
                    seal_line=bool(payload.get("seal_line")),
                )
                changed = _apply_figure_display_patches(
                    question,
                    payload.get("figures"),
                    col_width_mm=spec["col_width_mm"],
                    strict_anchor=bool(payload.get("strict_anchors")),
                )
            except figure_layout_api.FigureLayoutError as error:
                return JsonResponse(error.to_dict(), status=error.status)
            except ValueError as error:
                return _error(str(error))
            if changed:
                question.save(update_fields=["figures", "updated_at"])
                latest_pub = (
                    question.publications.filter(status=PublishedQuestion.Status.PUBLISHED).order_by("-version").first()
                )
                if latest_pub is not None:
                    library.sync_figure_display_metadata(latest_pub, library.final_content(question))
                invalidate_paper_detail_cache(question.paper_id)
            return JsonResponse({"question": question_json(question), "unchanged": not changed})
        if action == "approve":
            if question.paper.status == Paper.Status.NEEDS_GROUPING:
                return _error("请先确认资料结构或拆分任务，再标记题卡通过")
            value = payload.get("approved", True)
            if type(value) is not bool:
                return _error("approved 必须是 true 或 false")
            approver = actor
            if value and question.state not in library.REVIEWABLE_STATES:
                return _error("这道题尚未进入可审核状态，请先完成识读或人工修正")
            if value and not source_images.body_valid(question):
                return _error("缺少有效正文或原卷裁片，请先修正范围或编辑")
            review = source_images.review(question)
            if value and figure_jobs.has_active_job(question.pk):
                return _error("配图还在后台处理中，请稍候；也可先手动框图或确认无图。")
            if value and blocks_approval(review):
                return _error(
                    f"这道题暂时不能通过：{blocking_message(review)}。"
                    f"请先补配图，或确认本题确实无图（CLI 可先运行 tiyouju figures {question.paper_id} #{question.pk} --none）"
                )
            if value and library.type_blocks_approval(question):
                return _error(f"这道题暂时不能通过：{qtypes.BLOCK_MESSAGE}（单选、多选、填空、判断或解答）")
            if value:
                library.approve(question, now=now, source=approver[0], agent=approver[1])
                library.confirm_published_review(question)
            elif approver[0] == "ai" and library.approval_source(question) == "human":
                return _error("这道题是人工通过的，AI 助手不能撤销；需要的话请使用者自己在题卡上取消", 409)
            else:
                _clear_approval(question)
        elif action == "apply-reading":
            return _error("识读结果会直接写入待审核题面，无需再采用；请刷新查看题目。", 409)
        elif action == "body" or action == "manual":
            body_mode = payload.get("body_mode", "source_image" if action == "manual" else None)
            if body_mode not in {"text", "source_image"}:
                return _error("请选择原图正文或文字正文")
            if body_mode == "text" and not question.stem.strip():
                return _error("文字正文还为空，请先编辑填写题干，或完成 AI 识读")
            if body_mode == "source_image" and not source_images.valid_regions(question.paper, question.regions):
                return _error("原图正文需要有效的原卷范围")
            question.body_mode = body_mode
            question.processing_mode = "manual"
            question.reread_requested = False
            question.state = Question.State.YELLOW
            question.error = ""
            _clear_approval(question)
            figure_jobs.cancel_for_question(question.pk, reason="已转为手工处理")
            question.flags = [flag for flag in (question.flags or []) if flag != FLAG_PARALLEL_FIGURE_PENDING]
        elif action == "text":
            try:
                _apply_text_edit(question, payload, actor)
            except ValueError as error:
                return _error(str(error))
        elif action == "origin":
            # 只改题目来源（题源）。出处是教辅印在题前的那一段
            # “（2021新高考Ⅰ，7，5分，中）” —— 它说的是题从哪里来，不是题目本身：
            # 留在题干里，组卷打印时会印在学生卷子上，也没法按出处找题。
            # 题干开头那一段像出处的括号标记会一并搬走，题干别的一个字都不动。
            if "origin" not in payload or not isinstance(payload["origin"], str) or len(payload["origin"]) > 400:
                return _error("题目来源格式不正确")
            origin = prose.clean_origin(payload["origin"])
            stem, marker = split_origin_note(question.stem)
            # 只有题干里印的那段跟新填的是同一件事，才把它从题干搬走。
            # 否则老师什么都没改、随手点一下保存，题干里另一段出处就被悄悄删了。
            moved = bool(marker and origin and same_source_note(marker, origin))
            if moved:
                question.stem = stem
                question.edited = True
                question.text_source = "human"
            if moved or origin != question.origin:
                question.origin = origin
                # 题源进了审批的校验值（组卷时可能印在卷面上）：改了就得重新核对。
                _clear_approval(question)
        elif action == "section":
            if (
                "section" not in payload
                or not isinstance(payload["section"], str)
                or len(payload["section"].strip()) > 120
                or any(ord(c) < 32 for c in payload["section"])
            ):
                return _error("章节目录格式不正确（最多 120 字）")
            if (
                actor[0] == "ai"
                and library.approval_source(question) == "human"
                and library.approval_is_current(question)
                and payload.get("force") is not True
            ):
                return _error("这道题已由使用者人工通过；需要使用者明确要求修改时才加 --force。", 409)
            next_section = payload["section"].strip()[:120]
            if next_section != (question.section or ""):
                was_current = library.approval_is_current(question)
                question.section = next_section
                if was_current:
                    question.approved_content_hash = library.approval_hash(question)
        elif action == "type":
            # 只改题型（题卡头上的题型选择器、提醒条一键修正、题库里“题型待核对”点进来）。
            # 改了题型，题目内容就变了，和改字一样要重新标记通过；显式 confirm=true 表示
            # 人工对照原卷确认就是当前题型，仅消除题型提醒并锁定题型，不撤销既有通过。
            kind = payload.get("question_type")
            if kind not in qtypes.DECIDED_TYPES:
                return _error("请选单选、多选、填空、判断或解答")
            if question.state in {Question.State.WAITING, Question.State.READING}:
                return _error("这道题还在识读，读完再选题型")
            confirm = bool(payload.get("confirm"))
            if kind != question.question_type:
                question.question_type = kind
                question.flags, question.state = qtypes.sync(question.flags, question.state, kind, confirmed=True)
                _clear_approval(question)
            elif confirm:
                question.flags, question.state = qtypes.sync(question.flags, question.state, kind, confirmed=True)
            question.type_locked = True
        elif action == "reread":
            if demo.is_demo(question.paper):
                return _error("示例练习不调用云服务。请对照原卷手工编辑。", 409)
            if source_images.is_image(question) and (
                question.paper.archived or question.paper.status != Paper.Status.READY
            ):
                return _error("请先完成原卷处理、继续手工或重试，再识读已切题目。", 409)
            # 1.26.47：这条保护只有一处口径 —— 和页面判灰用的是同一条规则
            # （cut_guard），别再各写一份，免得页面放行、这里才拒绝。
            if source_images.is_image(question) and cut_guard.is_protected(question):
                return _error("这道原图题已有审核、入库或人工文字，已保留；请对照原卷手动修改。", 409)
            if (
                not source_images.is_image(question)
                and actor[0] == "ai"
                and library.approval_source(question) == "human"
                and library.approval_is_current(question)
                and payload.get("force") is not True
            ):
                return _error("这道题已由使用者人工通过；需要使用者明确要求重新识读，才能撤销当前审核。", 409)
            if (source_images.is_image(question) or question.processing_mode == "manual") and (
                not _vision_ready(question.paper) or readers.assistant_mode()
            ):
                return _error(
                    _reader_unavailable_sentence(question.paper)
                    + "请在“设置 → 服务与密钥”里补上密钥后重新识读；也可以直接由当前 AI 助手对照原图改字，原图始终保留。",
                    409,
                )
            if not source_images.is_image(question):
                question.edited = False
            else:
                cut_guard.clear_unconfirmed_candidate_source_draft(question)
            current_review = question.figure_review if isinstance(question.figure_review, dict) else {}
            has_manual_figure = any(
                isinstance(figure, dict) and figure.get("source") == "manual" for figure in (question.figures or [])
            )
            has_human_no_figure = (
                current_review.get("source") == "human" and current_review.get("status") == CONFIRMED_NO_FIGURE
            )
            if not has_manual_figure and not has_human_no_figure:
                question.figure_review = {}
            if not source_images.is_image(question):
                _clear_approval(question)
                question.state = Question.State.WAITING
            question.reread_requested = True
            question.ocr_pending = source_images.is_image(question) or question.processing_mode == "manual"
            # Align with bulk read-cut-questions: a new attempt voids the previous
            # failed suggestion so the UI no longer counts this card as「失败」.
            question.ocr_suggestion = {}
            if question.error:
                question.error = ""
            figure_jobs.cancel_for_question(question.pk, reason="已发起重新识读")
            question.flags = [flag for flag in (question.flags or []) if flag != FLAG_PARALLEL_FIGURE_PENDING]
        elif action == "figure-table":
            # A crop MinerU read as a table becomes a text table in the stem.
            index = payload.get("figure")
            if type(index) is not int or not 0 <= index < len(question.figures or []):
                return _error("找不到这张配图")
            blocks = tables.table_blocks(question.paper)
            block = tables.table_for_figure(question.paper, question.figures[index], blocks)
            table_text = tables.to_text(block["html"]) if block else ""
            if not table_text:
                return _error("这张图没有可用的表格文字；请用“编辑”手动输入表格")
            pieces = [block, *tables.continuations(block, blocks)]
            removed, kept = [], []
            for figure in question.figures:
                figure_pieces = [figure, *[p for p in (figure.get("parts") or []) if isinstance(p, dict)]]
                target = kept
                if figure is question.figures[index] or any(
                    tables.covers(piece, item) for piece in pieces for item in figure_pieces
                ):
                    target = removed
                target.append(figure)
            before = [
                text
                for text in Block.objects.filter(paper=question.paper, seq__lt=block["seq"])
                .exclude(
                    type__in=[
                        "image",
                        "table",
                        "chart",
                        "header",
                        "footer",
                        "page_number",
                        "page_footnote",
                        "aside_text",
                    ]
                )
                .order_by("-seq")
                .values_list("text", flat=True)[:2]
                if text and text.strip()
            ]
            question.stem = tables.insert_table(question.stem, table_text, before, key=witness_key)
            candidate_keys = _candidate_keys(question)
            resolved = {
                key
                for piece in pieces
                for candidate in (question.figure_candidates or [])
                if tables.covers(piece, candidate) and (key := _candidate_key(candidate)) in candidate_keys
            } | _selected_candidate_keys(question, removed)
            previous_ignored = _saved_ignored_candidates(question)
            ignored = sorted(set(previous_ignored) | resolved)
            question.figures = kept
            question.edited = True
            question.text_source = "human"
            question.figure_review = {}
            review = stored_or_derived_review(question, ignored_candidates=ignored)
            review = {**review, "ignored_candidates": ignored, "excluded_count": len(ignored)}
            _apply_figure_review(question, review)
            if question.state in library.REVIEWABLE_STATES:
                question.state = Question.State.YELLOW if question.flags else Question.State.GREEN
            _clear_approval(question)
        elif action == "figures":
            figures = payload.get("figures")
            if not isinstance(figures, list) or len(figures) > 12:
                return _error("配图格式不正确")
            candidate_keys = _candidate_keys(question)
            previous_ignored = _saved_ignored_candidates(question)
            ignored_candidates = payload.get("ignored_candidates", previous_ignored)
            if (
                not isinstance(ignored_candidates, list)
                or len(ignored_candidates) > 200
                or not all(isinstance(value, str) for value in ignored_candidates)
            ):
                return _error("无关候选图格式不正确")
            # 1.25.97：「这张图与本题无关」是老师看着原卷做下的判断。改了题目范围之后，
            # 那张图可能已经落在范围外、不再是本题的候选图 —— 判断本身没错，但以前
            # 服务端会因此把整份配图一起拒掉，老师看到的是"重试"，而重试永远不会成功，
            # 框里的白干一场。原卷里确实存在的那张图（哪怕已经不在本题范围内）继续算
            # 有效；连原卷里都没有的 key 仍然是格式错误。
            unknown = [value for value in ignored_candidates if value not in candidate_keys]
            if unknown:
                known_anywhere = candidate_keys | paper_candidate_keys(question.paper)
                if any(value not in known_anywhere for value in unknown):
                    return _error("无关候选图格式不正确")
            # 存之前统一成今天的写法：旧版本记下的身份（用的是上一套四舍五入）也认。
            ignored_candidates = sorted({canonical_candidate_key(value) for value in ignored_candidates})
            pages = {p["page_idx"] for p in question.paper.pages}
            previous_figures = list(question.figures or [])
            prev_by_key = {}
            prev_by_identity = {}
            for prev in previous_figures:
                if not isinstance(prev, dict):
                    continue
                if isinstance(prev.get("candidate_key"), str) and prev["candidate_key"].strip():
                    prev_by_key[canonical_candidate_key(prev["candidate_key"])] = prev
                if isinstance(prev.get("page_idx"), int) and isinstance(prev.get("bbox"), list):
                    prev_by_identity[library.figure_identity(prev)] = prev
            cleaned = []
            for item in figures:
                bbox = _valid_bbox(item.get("bbox")) if isinstance(item, dict) else None
                if bbox is None or item.get("page_idx") not in pages or item.get("slot") not in SLOTS:
                    return _error("配图格式不正确")
                cleaned_item = {"slot": item["slot"], "page_idx": item["page_idx"], "bbox": bbox, "source": "manual"}
                if "label_offset" in item:
                    label_offset = _valid_label_offset(item.get("label_offset"))
                    if label_offset is None:
                        return _error("配图标签位置格式不正确")
                    cleaned_item["label_offset"] = label_offset
                if "candidate_key" in item:
                    candidate_identity = item.get("candidate_key")
                    if not isinstance(candidate_identity, str) or candidate_identity not in candidate_keys:
                        return _error("配图候选来源格式不正确")
                    cleaned_item["candidate_key"] = candidate_identity
                else:
                    # Exact legacy/automatic boxes can recover their candidate
                    # provenance without asking the user to redraw anything.
                    candidate_identity = _candidate_key(cleaned_item)
                    if candidate_identity in candidate_keys:
                        cleaned_item["candidate_key"] = candidate_identity
                # A table cut by a page break: the pieces below are joined to
                # this figure and shown as one image.
                if "parts" in item:
                    raw_parts = item.get("parts")
                    if not isinstance(raw_parts, list) or len(raw_parts) > library.MAX_FIGURE_PARTS:
                        return _error("拼接配图格式不正确")
                    parts = []
                    for raw_part in raw_parts:
                        part_bbox = _valid_bbox(raw_part.get("bbox")) if isinstance(raw_part, dict) else None
                        if part_bbox is None or raw_part.get("page_idx") not in pages:
                            return _error("拼接配图格式不正确")
                        part = {"page_idx": raw_part["page_idx"], "bbox": part_bbox}
                        part_key = raw_part.get("candidate_key")
                        if part_key is not None:
                            if not isinstance(part_key, str) or part_key not in candidate_keys:
                                return _error("配图候选来源格式不正确")
                            part["candidate_key"] = part_key
                        elif (exact_key := _candidate_key(part)) in candidate_keys:
                            part["candidate_key"] = exact_key
                        parts.append(part)
                    if parts:
                        cleaned_item["parts"] = parts
                ckey = (
                    canonical_candidate_key(cleaned_item["candidate_key"]) if "candidate_key" in cleaned_item else None
                )
                previous = (prev_by_key.get(ckey) if ckey else None) or prev_by_identity.get(
                    library.figure_identity(cleaned_item)
                )
                # 先继承既有显示元数据，再用本次显式传入的字段校验覆盖（与 #89 / #90 共用同一清洗链路）
                if previous:
                    if prev_cap := library._optional_figure_caption(previous):
                        cleaned_item["caption"] = prev_cap
                    if prev_num := library._optional_figure_number(previous):
                        cleaned_item["number"] = prev_num
                    if previous.get("layout") in library.FIGURE_LAYOUTS:
                        cleaned_item["layout"] = previous["layout"]
                    if (prev_width := library._optional_figure_width_mm(previous)) is not None:
                        cleaned_item["width_mm"] = prev_width
                    if cleaned_item["slot"] == "stem":
                        if cleaned_item.get("layout") not in {"left", "right"} and (
                            prev_align := library._optional_figure_align(previous)
                        ):
                            cleaned_item["align"] = prev_align
                        if prev_anchor := library._optional_figure_anchor(previous):
                            cleaned_item["anchor"] = prev_anchor
                            cleaned_item["anchor_host"] = (
                                "analysis" if previous.get("anchor_host") == "analysis" else "stem"
                            )
                        elif previous.get("anchor_host") == "analysis":
                            cleaned_item["anchor_host"] = "analysis"
                        if prev_group := library._optional_figure_row_group(previous):
                            cleaned_item["row_group"] = prev_group
                        if previous.get("span_columns") is True:
                            cleaned_item["span_columns"] = True
                display_keys = (
                    "caption",
                    "number",
                    "width_mm",
                    "width",
                    "layout",
                    "mode",
                    "align",
                    "anchor",
                    "after",
                    "anchor_host",
                    "row_group",
                    "row",
                    "span_columns",
                )
                layout_patch = {k: item[k] for k in display_keys if k in item}
                if layout_patch:
                    try:
                        req_spec = figure_layout_api.paper_column_spec(
                            paper_size=payload.get("paper_size") or "a4",
                            columns=payload.get("columns"),
                            seal_line=bool(payload.get("seal_line")),
                        )
                        figure_layout_api.apply_layout_fields_to_figure(
                            cleaned_item,
                            layout_patch,
                            stem=question.stem or "",
                            col_width_mm=req_spec["col_width_mm"],
                            strict_anchor=bool(payload.get("strict_anchors")),
                        )
                    except figure_layout_api.FigureLayoutError as error:
                        return JsonResponse(error.to_dict(), status=error.status)
                if cleaned_item["slot"] == "stem" and "anchor_host" in item and not cleaned_item.get("anchor"):
                    if item.get("anchor_host") == "analysis":
                        cleaned_item["anchor_host"] = "analysis"
                    elif item.get("anchor_host") in {"", "stem", None}:
                        cleaned_item.pop("anchor_host", None)
                cleaned.append(cleaned_item)
            selected_candidate_keys = {
                canonical_candidate_key(piece["candidate_key"])
                for item in cleaned
                for piece in (item, *item.get("parts", []))
                if "candidate_key" in piece
            }
            if selected_candidate_keys.intersection(ignored_candidates):
                return _error("同一张候选图不能同时设为配图和无关")
            current_review = stored_or_derived_review(question)
            if cleaned and "candidate_unclassified" in (current_review.get("signals") or []):
                remaining = _unclassified_candidate_details(
                    question, figures=cleaned, ignored_candidates=ignored_candidates
                )
                if remaining:
                    pages = sorted(
                        {int(item["page_idx"]) + 1 for item in remaining if isinstance(item.get("page_idx"), int)}
                    )
                    page_text = (
                        f"（第 {'、'.join(map(str, pages[:6]))}{' 等页' if len(pages) > 6 else ' 页'}）"
                        if pages
                        else ""
                    )
                    return _error(
                        f"还有 {len(remaining)} 张候选图尚未处理{page_text}；"
                        "请逐张选择题干/选项/无关，或明确确认其余候选均无关"
                    )
            prev_review = question.figure_review if isinstance(question.figure_review, dict) else {}

            def _struct_sig(figs):
                return [
                    (
                        f.get("slot"),
                        f.get("page_idx"),
                        f.get("bbox"),
                        f.get("parts"),
                        canonical_candidate_key(f["candidate_key"]) if f.get("candidate_key") else "",
                        f.get("label_offset"),
                        library._optional_figure_caption(f),
                    )
                    for f in figs
                    if isinstance(f, dict)
                ]

            expected_status = OK if cleaned else CONFIRMED_NO_FIGURE
            # #90 A: 幂等与纯版式改动守卫 —— 完全一致不写库不动时间戳；仅动显示版式不重置审批状态
            if (
                cleaned == previous_figures
                and ignored_candidates == previous_ignored
                and prev_review.get("status") == expected_status
            ):
                return JsonResponse({"question": question_json(question), "unchanged": True})

            display_only_change = (
                bool(cleaned)
                and _struct_sig(cleaned) == _struct_sig(previous_figures)
                and ignored_candidates == previous_ignored
                and prev_review.get("status") == OK
            )
            if display_only_change:
                if (
                    actor[0] == "ai"
                    and PublishedQuestion.objects.filter(
                        question=question, status=PublishedQuestion.Status.PUBLISHED
                    ).exists()
                ):
                    return _error("这道题已入库，AI 助手不能直接修改配图排版。", 409)
                question.figures = cleaned
                question.save(update_fields=["figures", "updated_at"])
                latest_pub = (
                    question.publications.filter(status=PublishedQuestion.Status.PUBLISHED).order_by("-version").first()
                )
                if latest_pub is not None:
                    library.sync_figure_display_metadata(latest_pub, library.final_content(question))
                invalidate_paper_detail_cache(question.paper_id)
                return JsonResponse({"question": question_json(question), "unchanged": False, "display_only": True})

            question.figures = cleaned
            if cleaned:
                review = {
                    "status": OK,
                    "source": "human",
                    "reason": "配图已经由人工设置",
                    "signals": ["manual_figure"],
                    "cue_matches": cue_matches(question.stem, question.options),
                    "excluded_count": len(ignored_candidates),
                    "ignored_candidates": ignored_candidates,
                    "confirmed_at": now.isoformat(),
                }
            else:
                review = {
                    "status": CONFIRMED_NO_FIGURE,
                    "source": "human",
                    "reason": "已人工确认本题确实无图",
                    "signals": ["human_confirmed_no_figure"],
                    "cue_matches": cue_matches(question.stem, question.options),
                    "excluded_count": len(question.figure_candidates or []),
                    "confirmed_at": now.isoformat(),
                    "ignored_candidates": sorted(candidate_keys),
                    "previous_ignored_candidates": previous_ignored,
                    "previous_figures": previous_figures,
                }
            for extra_key in ("ink_audit", "restored_candidates"):
                if prev_review.get(extra_key):
                    review[extra_key] = deepcopy(prev_review[extra_key])
            _apply_figure_review(question, _decided_by(review, actor))
            _clear_approval(question)
            figure_jobs.cancel_for_question(question.pk, reason="配图已人工保存")
        elif action == "figure-review":
            decision = payload.get("decision")
            if decision not in {"confirm_no_figure", "reset"}:
                return _error("配图确认操作不正确")
            if decision == "confirm_no_figure":
                if question.state not in library.REVIEWABLE_STATES or not question.stem.strip():
                    return _error("这道题尚未完成识读，暂时不能确认无图")
                previous_figures = list(question.figures or [])
                previous_ignored = _saved_ignored_candidates(question)
                question.figures = []
                _apply_figure_review(
                    question,
                    _decided_by(
                        {
                            "status": CONFIRMED_NO_FIGURE,
                            "source": "human",
                            "reason": "已人工确认本题确实无图",
                            "signals": ["human_confirmed_no_figure"],
                            "cue_matches": cue_matches(question.stem, question.options),
                            "excluded_count": len(question.figure_candidates or []),
                            "confirmed_at": now.isoformat(),
                            "ignored_candidates": sorted(_candidate_keys(question)),
                            "previous_ignored_candidates": previous_ignored,
                            "previous_figures": previous_figures,
                        },
                        actor,
                    ),
                )
                figure_jobs.cancel_for_question(question.pk, reason="已确认无图")
            else:
                current_review = stored_or_derived_review(question)
                if current_review.get("status") != CONFIRMED_NO_FIGURE:
                    return _error("这道题没有可撤销的无图确认")
                pages = {page["page_idx"] for page in question.paper.pages}
                restored = []
                for item in current_review.get("previous_figures") or []:
                    bbox = _valid_bbox(item.get("bbox")) if isinstance(item, dict) else None
                    if (
                        bbox is not None
                        and item.get("page_idx") in pages
                        and item.get("slot") in SLOTS
                        and item.get("source") in {"auto", "manual", "other", "row"}
                    ):
                        restored.append(
                            {
                                "slot": item["slot"],
                                "page_idx": item["page_idx"],
                                "bbox": bbox,
                                "source": item["source"],
                                **(
                                    {"label_offset": item["label_offset"]}
                                    if _valid_label_offset(item.get("label_offset")) is not None
                                    else {}
                                ),
                                **(
                                    {"candidate_key": item["candidate_key"]}
                                    if isinstance(item.get("candidate_key"), str)
                                    and item["candidate_key"] in _candidate_keys(question)
                                    else {}
                                ),
                                **({"caption": caption} if (caption := library._optional_figure_caption(item)) else {}),
                            }
                        )
                previous_ignored = _saved_ignored_candidates(
                    question, {"ignored_candidates": current_review.get("previous_ignored_candidates", [])}
                )
                question.figures = restored
                question.figure_review = {}
                review = stored_or_derived_review(question, ignored_candidates=previous_ignored)
                if previous_ignored:
                    review = {**review, "ignored_candidates": previous_ignored, "excluded_count": len(previous_ignored)}
                _apply_figure_review(question, review)
                # The figures put back still came from another card's reading or a shared row.
                for source, flag in (("other", FLAG_FOREIGN_FIGURE), ("row", FLAG_ROW_FIGURE)):
                    if any(item.get("source") == source for item in restored) and flag not in question.flags:
                        question.flags.append(flag)
                if question.state in library.REVIEWABLE_STATES:
                    question.state = Question.State.YELLOW if question.flags else Question.State.GREEN
            _clear_approval(question)
        elif action == "adopt-spots":
            if question.paper.archived:
                return _error("已归档的试卷不能修改题面", 409)
            if question.body_mode == "source_image":
                return _error("原图题请先转为文字后再采纳符号建议", 409)
            raw_spots = payload.get("spots")
            if (
                not isinstance(raw_spots, list)
                or not raw_spots
                or any(type(num) is not int or num < 1 for num in raw_spots)
            ):
                return _error("请提供要采纳的分歧编号列表")
            spot_numbers = list(dict.fromkeys(raw_spots))
            try:
                new_stem, new_options, new_read_c, new_flags, _applied = adopt_check_spots(question, spot_numbers)
            except ValueError as error:
                return _error(str(error))
            previous_stem = question.stem or ""
            if previous_stem != new_stem and question.figures:
                question.figures = library.rebind_figure_anchors_after_stem_edit(
                    previous_stem, new_stem, list(question.figures)
                )
            question.stem = new_stem
            question.options = new_options
            question.read_c = new_read_c
            question.flags = new_flags
            question.edited = True
            question.text_source = "assistant" if actor[0] == "ai" else "human"
            question.state = Question.State.YELLOW if question.flags else Question.State.GREEN
            question.error = ""
            # 采纳符号建议不等于终审通过，仍需人工核对后手动通过
            _clear_approval(question)
        elif action == "restore-ink-figure":
            if question.paper.archived:
                return _error("已归档的试卷不能修改配图", 409)
            raw_key = payload.get("candidate_key")
            if not isinstance(raw_key, str) or not raw_key.strip():
                return _error("请提供要恢复的候选图标识")
            canonical_key = canonical_candidate_key(raw_key.strip())
            slot = payload.get("slot") or "stem"
            if not isinstance(slot, str) or slot not in SLOTS:
                return _error("配图位置只能是题干或 A–H 选项")
            candidate_keys = _candidate_keys(question)
            matched_cand = next(
                (
                    item
                    for item in (question.figure_candidates or [])
                    if isinstance(item, dict)
                    and (_candidate_key(item) == canonical_key or legacy_candidate_key(item) == raw_key.strip())
                ),
                None,
            )
            current_review = question.figure_review if isinstance(question.figure_review, dict) else {}
            ink_audit = current_review.get("ink_audit") if isinstance(current_review.get("ink_audit"), dict) else None
            pages = {page["page_idx"] for page in question.paper.pages}
            if matched_cand is not None:
                page_idx = matched_cand.get("page_idx")
                bbox = _valid_bbox(matched_cand.get("bbox"))
            elif canonical_key in figure_ink.audited_keys(ink_audit):
                page_part, _, coords_part = canonical_key.partition(":")
                try:
                    page_idx = int(page_part)
                    bbox = _valid_bbox([float(v) for v in coords_part.split(",")])
                except (TypeError, ValueError):
                    page_idx, bbox = None, None
            else:
                return _error("找不到对应的已过滤候选图", 404)
            if page_idx not in pages or bbox is None:
                return _error("候选图坐标或页码无效")
            restored_entry = {"slot": slot, "page_idx": page_idx, "bbox": bbox, "source": "manual"}
            if canonical_key in candidate_keys:
                restored_entry["candidate_key"] = canonical_key
            existing_figures = list(question.figures or [])
            already_present = any(
                isinstance(item, dict)
                and (
                    canonical_candidate_key(str(item.get("candidate_key") or "")) == canonical_key
                    or _candidate_key(item) == canonical_key
                )
                for item in existing_figures
            )
            if not already_present:
                if len(existing_figures) >= 12:
                    return _error("单道题最多保留 12 张配图")
                existing_figures.append(restored_entry)
            question.figures = existing_figures
            previous_ignored = [key for key in _saved_ignored_candidates(question) if key != canonical_key]
            raw_restored = current_review.get("restored_candidates")
            restored_set = {
                canonical_candidate_key(value)
                for value in (raw_restored if isinstance(raw_restored, list) else [])
                if isinstance(value, str) and value
            }
            restored_set.add(canonical_key)
            review = {
                "status": OK,
                "source": "human",
                "reason": "已人工恢复被过滤的配图",
                "signals": ["manual_figure"],
                "cue_matches": cue_matches(question.stem, question.options),
                "excluded_count": len(previous_ignored),
                "ignored_candidates": previous_ignored,
                "confirmed_at": now.isoformat(),
                "restored_candidates": sorted(restored_set),
            }
            if ink_audit:
                review["ink_audit"] = deepcopy(ink_audit)
            _apply_figure_review(question, _decided_by(review, actor))
            _clear_approval(question)
            figure_jobs.cancel_for_question(question.pk, reason="配图已人工保存")
        elif action == "retry-figure-job":
            try:
                figure_jobs.retry_question(question)
            except ValueError as error:
                return _error(str(error))
        elif action == "cancel-figure-job":
            figure_jobs.cancel_for_question(question.pk, reason="已取消后台配图任务")
        else:
            raise Http404
        if action in {"retry-figure-job", "cancel-figure-job"}:
            invalidate_paper_detail_cache(question.paper_id)
            question.refresh_from_db()
        else:
            if action != "approve":
                question.content_revision += 1
                if action != "reread":
                    question.ocr_suggestion = {}
                    question.ocr_pending = False
            question.save()
            if action in {"restore-ink-figure", "adopt-spots"}:
                invalidate_paper_detail_cache(question.paper_id)
        if action == "approve" and value and not demo.is_demo(question.paper):
            try:
                library.publish(question)
            except (ValueError, OSError) as error:
                transaction.set_rollback(True)
                return _error(f"通过未保存，题库写入失败：{error}。请重试，原题保留。", 409)
    return JsonResponse({"question": question_json(question), "paper": paper_json(question.paper)})


@csrf_exempt
def question_delete(request, question_id):
    if request.method != "DELETE":
        return HttpResponseNotAllowed(["DELETE"])
    rejected = _guard(request, json_body=False)
    if rejected:
        return rejected
    question = get_object_or_404(Question.all_objects.select_related("paper"), pk=question_id)
    paper = question.paper
    try:
        batch, deleted = _soft_delete_questions(paper, [question.pk])
    except ValueError as error:
        return _error(str(error), 409)
    batch.refresh_from_db()
    return JsonResponse(
        {
            "deleted": bool(deleted),
            "already_deleted": deleted == 0,
            "undo_batch": _question_trash_json(batch),
            "paper": paper_json(Paper.objects.get(pk=paper.pk)),
        }
    )


def question_crop(request, question_id):
    """This question's original crop as one PNG, for AI assistants (tiyouju show).

    ``?marks=1`` draws the figure candidates as blue boxes numbered 1, 2…
    (tiyouju calls them 图1、图2…), so an assistant can name one by number.
    The labels are plain digits: the label font may have no Chinese glyphs.
    """
    if request.method != "GET":
        return HttpResponseNotAllowed(["GET"])
    question = _question(question_id)
    if not question.regions:
        return _error("这道题还没有原卷范围", 404)
    marks = None
    if request.GET.get("marks") == "1":
        marks = [
            {"label": str(index + 1), "page_idx": candidate["page_idx"], "bbox": candidate["bbox"]}
            for index, candidate in enumerate(question.figure_candidates or [])
            if isinstance(candidate, dict) and _valid_bbox(candidate.get("bbox")) is not None
        ]
    store = PageStore(question.paper)
    try:
        image, _layout = imaging.stack_regions(question.regions, store.load, marks or None)
    except (OSError, ValueError, KeyError):
        return _error("原卷截图暂时生成不了，请稍后再试", 409)
    image.thumbnail((2000, 2000))
    buffer = io.BytesIO()
    image.convert("RGB").save(buffer, "PNG", optimize=True)
    response = HttpResponse(buffer.getvalue(), content_type="image/png")
    response["Cache-Control"] = "no-store"
    return response


def question_figure(request, question_id, index: int):
    question = _question(question_id)
    if not 0 <= index < len(question.figures):
        raise Http404
    # 存下来的坐标裁不出图（框太小、页面被换过、缓存坏了）时，回一句能照着做的话，
    # 而不是让用户看着一张 500 白页。隔壁的 question_image 早就是这个做法。
    try:
        return _file(library.figure_file(question, index), "image/png", request, cache_control="private, no-cache")
    except (OSError, ValueError, IndexError, RuntimeError):
        return _error("原卷裁片无法生成，请检查原文件和范围", 409)


def question_solution_figure(request, question_id, index: int):
    """Word 直读时从解析里拆出的旧版公式原图（word-solution-figures/sol_*.png）。"""
    if request.method != "GET":
        return HttpResponseNotAllowed(["GET"])
    question = _question(question_id)
    items = (question.read_a or {}).get("solution_figures") if isinstance(question.read_a, dict) else None
    if not isinstance(items, list) or not 0 <= index < len(items):
        raise Http404
    item = items[index]
    name = item.get("file") if isinstance(item, dict) else ""
    if not isinstance(name, str) or not re.fullmatch(r"[A-Za-z0-9_.-]{1,80}", name):
        raise Http404
    target = paper_dir(question.paper) / "word-solution-figures" / name
    try:
        data = target.read_bytes()
    except OSError:
        return _error("解析公式原图暂时读取不了，请重新导入原卷", 404)
    expected = item.get("sha256")
    if isinstance(expected, str) and expected and hashlib.sha256(data).hexdigest() != expected:
        return _error("解析公式原图与记录不符，请重新导入原卷", 409)
    response = HttpResponse(data, content_type="image/png")
    response["Cache-Control"] = "private, max-age=3600"
    return response


def question_image(request, question_id, index: int):
    if request.method != "GET":
        return HttpResponseNotAllowed(["GET"])
    question = _question(question_id)
    if not source_images.is_image(question) and question.processing_mode != "manual":
        raise Http404
    try:
        return _file(source_images.asset_file(question, index), "image/png", request, cache_control="private, no-cache")
    except (OSError, ValueError, IndexError, RuntimeError):
        return _error("原卷裁片无法生成，请检查原文件和范围", 409)


def question_ocr_figure(request, question_id, index: int):
    if request.method != "GET":
        return HttpResponseNotAllowed(["GET"])
    question = _question(question_id)
    suggestion = question.ocr_suggestion or {}
    figures = suggestion.get("figures") or []
    if suggestion.get("revision") != question.content_revision or not 0 <= index < len(figures):
        raise Http404
    question.figures = figures
    # 这些坐标是模型给的，没有经过 _valid_bbox。裁不出来就回 409，不给 500。
    try:
        return _file(library.figure_file(question, index), "image/png", request, cache_control="private, no-cache")
    except (OSError, ValueError, IndexError, RuntimeError):
        return _error("原卷裁片无法生成，请检查原文件和范围", 409)


@csrf_exempt
def paper_continue_ai_cut(request, paper_id):
    return continue_ai_cut.continue_ai_cut(request, paper_id)


@csrf_exempt
def paper_single_image_read(request, paper_id):
    from . import single_image_read

    return single_image_read.start(request, paper_id)


@csrf_exempt
def paper_processing(request, paper_id):
    if request.method != "POST":
        return HttpResponseNotAllowed(["POST"])
    rejected = _guard(request)
    if rejected:
        return rejected
    payload = _body(request)
    if payload is None or payload.get("mode") != "manual":
        return _error("目前支持保留成果并转为手工框题")
    pages = payload.get("pages")
    if pages is not None:
        # Per-page read suppression is insufficient: the current cloud parser
        # still uploads the whole original document. Do not advertise a page
        # isolation contract until providers honor it before uploading bytes.
        return _error("本版仅支持整份转为手工框题；已有成功题目和人工修改会保留。")
    revision = payload.get("revision")
    if revision is not None and (type(revision) is not int or revision < 0):
        return _error("原卷版本格式不正确")
    paper = get_object_or_404(Paper, pk=paper_id)
    try:
        paper, changed = intake.switch_to_manual(paper, expected_revision=revision)
    except (intake.ManualSwitchConflict, intake.ManualPreparationError) as exc:
        paper.refresh_from_db()
        return JsonResponse({"error": str(exc), "paper": paper_json(paper), "manual_ready": False}, status=409)
    return JsonResponse(
        {
            "paper": paper_json(paper),
            "changed": changed,
            "manual_ready": True,
            "message": "已停止 MinerU，原卷和已有成果已保留，可以继续手工切题。" if changed else "已可继续手工切题。",
        }
    )


# ---------------------------------------------------------------- M3 导入


@csrf_exempt
def m3_papers(request):
    if request.method == "GET":
        return JsonResponse({"papers": m3import.list_m3_papers()})
    if request.method != "POST":
        return HttpResponseNotAllowed(["GET", "POST"])
    rejected = _guard(request)
    if rejected:
        return rejected
    payload = _body(request) or {}
    try:
        paper = m3import.import_m3_paper(str(payload.get("id", "")))
    except ValueError as error:
        return _error(str(error), 404)
    return JsonResponse({"paper": paper_json(paper)}, status=201)


# ---------------------------------------------------------------- 正式题库


def _library_rows(request):
    rows = PublishedQuestion.objects.filter(status=PublishedQuestion.Status.PUBLISHED)
    document = request.GET.get("document", "").strip()
    if document:
        try:
            document_id = uuid.UUID(document)
        except (ValueError, AttributeError):
            rows = rows.none()
        else:
            rows = rows.filter(paper_id=document_id)
    kind = request.GET.get("type", "").strip()
    if kind:
        rows = rows.filter(question_type=kind)
    review = request.GET.get("review", "").strip()
    if review in library.APPROVAL_SOURCES:
        rows = rows.filter(review_source=review)
    answer = request.GET.get("answer", "").strip()
    if answer in {"yes", "no"}:
        missing = models.Q(content__answer="") | models.Q(content__answer__isnull=True)
        rows = rows.exclude(missing) if answer == "yes" else rows.filter(missing)
    tag = request.GET.get("tag", "").strip()
    if tag:
        rows = rows.filter(tags_text__contains=library.tags_text([tag]))
    for term in request.GET.get("q", "").split()[:8]:
        key = library.search_key(term)
        if key:
            rows = rows.filter(search_text__contains=key)
    return rows


def library_list(request):
    from .library_browse import library_list as browse

    return browse(request)


def library_locate(request):
    """通过题目身份证短码（Q-xxxxxxxx）、UUID 或完整定位文本快速定位唯一题目。"""
    if request.method != "GET":
        return HttpResponseNotAllowed(["GET"])
    ref = str(request.GET.get("ref") or "").strip()
    if not ref:
        return _error("请提供题目定位码或 UUID（ref）")
    try:
        publication = library.resolve_publication_ref(ref)
    except ValueError as error:
        return _error(str(error), 404)
    return JsonResponse(
        {
            "publication": library.publication_json(publication),
            "locator": library.question_locator(publication),
            "local_images": library.question_image_paths(publication),
        }
    )


def library_detail(request, publication_id):
    if request.method != "GET":
        return HttpResponseNotAllowed(["GET"])
    publication = get_object_or_404(
        PublishedQuestion.objects.select_related("question").annotate(
            _whiteboard_count=models.Count("whiteboard_boards")
        ),
        pk=publication_id,
    )
    # 右栏对齐链接只需要 links / 名称 / 备注；别为了三行字去算同源检索和整套解析，
    # 从白板返回时每道当前题都会拉一次，大接口会把返回列表拖慢半秒。
    if request.GET.get("light") == "1":
        response = JsonResponse(
            {
                "publication": {
                    "id": str(publication.id),
                    "links": question_links.normalize_links(publication.links),
                    "display_name": str(publication.display_name or ""),
                    "note": str(publication.note or ""),
                }
            }
        )
        response["Cache-Control"] = "no-store"
        return response
    from . import library_folders

    history = library.publication_history(publication)
    body = {
        "publication": library.publication_json(publication),
        "versions": [row for row in history if row["id"] != str(publication.id)],
        "history": history,
        "folder_paths": library_folders.publication_folder_paths(str(publication.pk), str(publication.paper_id or "")),
    }
    body.update(library.related_publication_sources(publication))
    if compare_id := request.GET.get("compare"):
        try:
            compare_id = uuid.UUID(compare_id)
        except ValueError:
            return _error("对照版本编号不正确")
        # Cross-card comparison would give unrelated questions a false history.
        if not publication.question_id:
            return _error("这份历史题面已没有关联题卡，无法比较其他版本")
        before = get_object_or_404(PublishedQuestion, pk=compare_id, question_id=publication.question_id)
        # 对照里嵌的是「当初存下的那份题面」。不能带现场派生出来的状态（比如配图文件
        # 此刻还在不在）—— 那是界面上的一句提示，不是证据的一部分；混进来会让
        # 「历史没被改过」这条断言看着像坏了，其实比的是两回事。
        snapshot = library.publication_json(before)
        snapshot["content"] = before.content or {}
        body["comparison"] = {"publication": snapshot, "changes": library.publication_changes(before, publication)}
    response = JsonResponse(body)
    response["Cache-Control"] = "no-store"
    return response


def library_links(request, publication_id):
    if request.method != "POST":
        return HttpResponseNotAllowed(["POST"])
    rejected = _guard(request)
    if rejected:
        return rejected
    publication = get_object_or_404(PublishedQuestion, pk=publication_id)
    payload = _body(request)
    if payload is None:
        return _error("请求内容不正确")
    try:
        links = question_links.normalize_links(payload.get("links"))
    except question_links.LinkError as error:
        return _error(str(error))
    publication.links = links
    publication.save(update_fields=["links"])
    if publication.question_id:
        Question.objects.filter(pk=publication.question_id).update(links=links)
    return JsonResponse({"links": links})


def library_links_migrate(request):
    """One-time import of the browser-local URL annotations into the library."""
    if request.method != "POST":
        return HttpResponseNotAllowed(["POST"])
    rejected = _guard(request)
    if rejected:
        return rejected
    payload = _body(request)
    if payload is None:
        return _error("请求内容不正确")
    items = payload.get("items")
    if not isinstance(items, list) or len(items) > 1000:
        return _error("迁移清单格式不正确")
    migrated = 0
    skipped = 0
    updated = {}
    known = set()
    for item in items:
        if not isinstance(item, dict):
            skipped += 1
            continue
        try:
            publication_id = uuid.UUID(str(item.get("id") or ""))
        except (TypeError, ValueError):
            skipped += 1
            continue
        publication = PublishedQuestion.objects.filter(pk=publication_id).first()
        if publication is None:
            skipped += 1
            continue
        try:
            new_links = question_links.normalize_links([item])
            merged = question_links.normalize_links([*(publication.links or []), *new_links])
        except ValueError:
            skipped += 1
            continue
        if merged != list(publication.links or []):
            publication.links = merged
            publication.save(update_fields=["links"])
            if publication.question_id:
                Question.objects.filter(pk=publication.question_id).update(links=merged)
            updated[str(publication.id)] = merged
            migrated += 1
        else:
            skipped += 1
        known.add(str(publication.id))
    return JsonResponse({"migrated": migrated, "skipped": skipped, "updated": updated, "known": sorted(known)})


def _annotation_payload(publication) -> dict:
    return {**question_annotations.fields(publication), "links": question_links.normalize_links(publication.links)}


def library_annotations(request, publication_id):
    if request.method != "POST":
        return HttpResponseNotAllowed(["POST"])
    rejected = _guard(request)
    if rejected:
        return rejected
    publication = get_object_or_404(PublishedQuestion, pk=publication_id)
    payload = _body(request)
    if payload is None:
        return _error("请求内容不正确")
    try:
        name = (
            question_annotations.clean_name(payload.get("name"))
            if "name" in payload
            else str(publication.display_name or "")
        )
        note = (
            question_annotations.clean_note(payload.get("note")) if "note" in payload else str(publication.note or "")
        )
    except question_annotations.AnnotationError as error:
        return _error(str(error))
    publication.display_name = name
    publication.note = note
    publication.search_text = library.publication_search_text(publication)
    publication.save(update_fields=["display_name", "note", "search_text"])
    if publication.question_id:
        Question.objects.filter(pk=publication.question_id).update(display_name=name, note=note)
    return JsonResponse(_annotation_payload(publication))


def library_annotations_migrate(request):
    """One-time import of browser-local names, notes and links into the library."""
    if request.method != "POST":
        return HttpResponseNotAllowed(["POST"])
    rejected = _guard(request)
    if rejected:
        return rejected
    payload = _body(request)
    if payload is None:
        return _error("请求内容不正确")
    items = payload.get("items")
    if not isinstance(items, list) or len(items) > 1000:
        return _error("迁移清单格式不正确")
    migrated = 0
    skipped = 0
    updated = {}
    known = set()
    for item in items:
        if not isinstance(item, dict):
            skipped += 1
            continue
        try:
            publication_id = uuid.UUID(str(item.get("id") or ""))
        except (TypeError, ValueError):
            skipped += 1
            continue
        publication = PublishedQuestion.objects.filter(pk=publication_id).first()
        if publication is None:
            skipped += 1
            continue
        try:
            incoming_name = question_annotations.clean_name(item.get("name")) if item.get("name") else ""
            incoming_note = question_annotations.clean_note(item.get("note")) if item.get("note") else ""
            new_links = question_links.normalize_links([item] if item.get("url") else [])
            links = question_links.normalize_links([*(publication.links or []), *new_links])
        except ValueError:
            skipped += 1
            continue
        existing = question_annotations.fields(publication)
        # One-time browser migration fills empty fields only: a name another
        # machine already saved is newer than this browser's copy.
        question_annotations.merge(existing, {"name": incoming_name, "note": incoming_note})
        fields = []
        if existing["name"] != str(publication.display_name or ""):
            publication.display_name = existing["name"]
            fields.append("display_name")
        if existing["note"] != str(publication.note or ""):
            publication.note = existing["note"]
            fields.append("note")
        if links != list(publication.links or []):
            publication.links = links
            fields.append("links")
        if fields:
            if "display_name" in fields or "note" in fields:
                publication.search_text = library.publication_search_text(publication)
                fields.append("search_text")
            publication.save(update_fields=fields)
            if publication.question_id:
                Question.objects.filter(pk=publication.question_id).update(
                    display_name=publication.display_name, note=publication.note, links=publication.links
                )
            migrated += 1
        else:
            skipped += 1
        saved = _annotation_payload(publication)
        updated[str(publication.id)] = saved
        if (not incoming_name or saved["name"] == incoming_name) and (
            not incoming_note or saved["note"] == incoming_note
        ):
            known.add(str(publication.id))
    return JsonResponse({"migrated": migrated, "skipped": skipped, "updated": updated, "known": sorted(known)})


def library_annotations_export(request):
    if request.method != "GET":
        return HttpResponseNotAllowed(["GET"])
    items = []
    publications = PublishedQuestion.objects.filter(status=PublishedQuestion.Status.PUBLISHED).order_by(
        "source_filename", "number", "id"
    )
    for publication in publications.iterator():
        annotation = _annotation_payload(publication)
        if not annotation["name"] and not annotation["note"] and not annotation["links"]:
            continue
        items.append(
            {
                "id": str(publication.id),
                "short_id": library.short_id_for(publication.pk),
                "source": str(publication.source_filename or ""),
                "number": publication.number,
                **annotation,
            }
        )
    return JsonResponse(
        {
            "format": "tiyouju-question-annotations",
            "version": 1,
            "exported_at": timezone.now().isoformat(),
            "items": items,
        }
    )


def library_annotations_import(request):
    if request.method != "POST":
        return HttpResponseNotAllowed(["POST"])
    rejected = _guard(request)
    if rejected:
        return rejected
    payload = _body(request)
    if payload is None:
        return _error("请求内容不正确")
    items = payload.get("items")
    if not isinstance(items, list) or len(items) > 5000:
        return _error("导入清单格式不正确")
    overwrite = bool(payload.get("overwrite"))
    dry_run = bool(payload.get("dry_run"))
    updated = 0
    skipped = 0
    preview = []
    for item in items:
        if not isinstance(item, dict):
            skipped += 1
            continue
        try:
            publication_id = uuid.UUID(str(item.get("id") or ""))
        except (TypeError, ValueError):
            skipped += 1
            continue
        publication = PublishedQuestion.objects.filter(
            pk=publication_id, status=PublishedQuestion.Status.PUBLISHED
        ).first()
        if publication is None:
            skipped += 1
            continue
        try:
            incoming = {
                "name": question_annotations.clean_name(item.get("name")),
                "note": question_annotations.clean_note(item.get("note")),
            }
            raw_links = item.get("links")
            if not isinstance(raw_links, list):
                raw_links = [item] if item.get("url") else []
        except question_annotations.AnnotationError:
            skipped += 1
            continue
        try:
            new_links = question_links.normalize_links(raw_links)
        except question_links.LinkError:
            skipped += 1
            continue
        existing = question_annotations.fields(publication)
        changed = question_annotations.merge(existing, incoming, overwrite=overwrite)
        links = question_links.normalize_links([*(publication.links or []), *new_links])
        if links != list(publication.links or []):
            changed = True
        if changed:
            updated += 1
            preview.append(
                {
                    "id": str(publication.id),
                    "short_id": library.short_id_for(publication.pk),
                    "name": existing["name"],
                    "note": existing["note"],
                    "links": links,
                }
            )
            if not dry_run:
                publication.display_name = existing["name"]
                publication.note = existing["note"]
                publication.links = links
                publication.search_text = library.publication_search_text(publication)
                publication.save(update_fields=["display_name", "note", "links", "search_text"])
                if publication.question_id:
                    Question.objects.filter(pk=publication.question_id).update(
                        display_name=existing["name"], note=existing["note"], links=links
                    )
        else:
            skipped += 1
    return JsonResponse({"dry_run": dry_run, "updated": updated, "skipped": skipped, "items": preview[:200]})


def _resolve_published_ids(values) -> list:
    resolved = []
    for value in values or []:
        pub = library.resolve_publication_ref(str(value))
        if pub.pk not in resolved:
            resolved.append(pub.pk)
    return resolved


def _scope_publications(payload: dict):
    """Resolve a clear-AI-answer scope to published rows (error as ValueError)."""
    ids = payload.get("ids")
    paper_id = payload.get("paper")
    group_id = payload.get("group_id")
    clear_all = payload.get("all")
    chosen = sum(1 for item in (ids, paper_id, group_id) if item not in (None, "", [])) + (1 if clear_all else 0)
    if chosen != 1:
        raise ValueError("请只给一种范围：ids、paper、group_id 或 all=true。")
    base = PublishedQuestion.objects.filter(status=PublishedQuestion.Status.PUBLISHED)
    if ids:
        if not isinstance(ids, list) or len(ids) > 5000:
            raise ValueError("题目清单格式不正确或太多。")
        resolved = _resolve_published_ids(ids)
        base = base.filter(pk__in=resolved)
        missing = len(resolved) - base.count()
        if missing:
            raise ValueError("有题目不是已入库版本或找不到。")
    elif paper_id:
        try:
            paper_uuid = uuid.UUID(str(paper_id))
        except (TypeError, ValueError):
            raise ValueError("试卷编号不正确。") from None
        base = base.filter(paper_id=paper_uuid)
    elif group_id is not None:
        if type(group_id) is not int:
            raise ValueError("题组编号不正确。")
        base = base.filter(content__source_group__id=group_id)
    return list(base.order_by("source_filename", "number", "id"))


def library_clear_ai_answers(request):
    if request.method != "POST":
        return HttpResponseNotAllowed(["POST"])
    rejected = _guard(request)
    if rejected:
        return rejected
    payload = _body(request)
    if payload is None:
        return _error("请求内容不正确")
    dry_run = payload.get("dry_run", True)
    if type(dry_run) is not bool:
        return _error("dry_run 必须是 true 或 false")
    try:
        publications = _scope_publications(payload)
    except ValueError as error:
        return _error(str(error))
    targets = [pub for pub in publications if library._has_ai_answer(pub)]
    preview = [
        {"id": str(pub.id), "short_id": library.short_id_for(pub.pk), "number": pub.number} for pub in targets[:200]
    ]
    if dry_run:
        return JsonResponse({"dry_run": True, "count": len(targets), "items": preview})
    scope = {key: payload.get(key) for key in ("paper", "group_id", "all") if payload.get(key) not in (None, "", False)}
    if payload.get("ids"):
        scope["ids"] = [str(item) for item in payload["ids"]]
    batch = library.clear_published_ai_answers(targets, agent=str(payload.get("agent") or ""), scope=scope)
    return JsonResponse({"dry_run": False, "count": len(batch.items), "batch_id": str(batch.id), "items": preview})


def library_relations(request):
    from .question_relations import handle

    if request.method != "POST":
        return HttpResponseNotAllowed(["POST"])
    rejected = _guard(request)
    if rejected:
        return rejected
    try:
        return JsonResponse(handle(_body(request) or {}))
    except ValueError as error:
        return _error(str(error))


def library_regroup(request):
    if request.method != "POST":
        return HttpResponseNotAllowed(["POST"])
    rejected = _guard(request)
    if rejected:
        return rejected
    payload = _body(request)
    if payload is None:
        return _error("请求内容不正确")
    dry_run = payload.get("dry_run", False)
    if type(dry_run) is not bool:
        return _error("dry_run 必须是 true 或 false")
    ids = payload.get("ids")
    if not isinstance(ids, list) or not ids or len(ids) > 5000:
        return _error("请给出要变更题组的题目清单（ids）。")
    group_id = payload.get("group_id")
    group_title = payload.get("group_title")
    if (group_id is None) == (group_title is None):
        return _error("请给出目标题组：group_id 或 group_title 二选一。")
    if group_id is not None and type(group_id) is not int:
        return _error("题组编号不正确。")
    try:
        resolved = _resolve_published_ids(ids)
    except ValueError as error:
        return _error(str(error))
    publications = list(PublishedQuestion.objects.filter(pk__in=resolved, status=PublishedQuestion.Status.PUBLISHED))
    if len(publications) != len(set(resolved)):
        return _error("有题目不是已入库版本或找不到。")
    if dry_run:
        preview = [
            {
                "id": str(pub.id),
                "short_id": library.short_id_for(pub.pk),
                "number": pub.number,
                "from_group": (pub.content or {}).get("source_group") if isinstance(pub.content, dict) else None,
            }
            for pub in publications[:200]
        ]
        return JsonResponse({"dry_run": True, "count": len(publications), "items": preview})
    try:
        batch = library.regroup_published(
            publications,
            group_id=group_id,
            group_title=str(group_title) if group_title is not None else None,
            agent=str(payload.get("agent") or ""),
        )
    except ValueError as error:
        return _error(str(error), 409)
    return JsonResponse(
        {
            "dry_run": False,
            "count": len(batch.items),
            "batch_id": str(batch.id),
            "items": [{"id": item["id"], "question_id": item["question_id"]} for item in batch.items[:200]],
        }
    )


def library_metadata_undo(request):
    if request.method != "POST":
        return HttpResponseNotAllowed(["POST"])
    rejected = _guard(request)
    if rejected:
        return rejected
    payload = _body(request)
    if payload is None:
        return _error("请求内容不正确")
    try:
        result = library.undo_metadata_batch(payload.get("batch_id"))
    except ValueError as error:
        return _error(str(error), 404)
    return JsonResponse(result)


def library_figure(request, publication_id, name):
    get_object_or_404(PublishedQuestion, pk=publication_id)
    if not re.fullmatch(r"figure-\d{1,3}\.png", name):
        raise Http404
    return _file(
        settings.DATA_ROOT / "library" / str(publication_id) / name,
        "image/png",
        request,
        cache_control="private, max-age=86400, immutable",
    )


def library_question_image(request, publication_id, name):
    if request.method != "GET":
        return HttpResponseNotAllowed(["GET"])
    publication = get_object_or_404(PublishedQuestion, pk=publication_id)
    if not re.fullmatch(r"question-\d{1,2}\.png", name):
        raise Http404
    image = next(
        (item for item in (publication.content or {}).get("question_images", []) if item.get("file") == name), None
    )
    if (publication.content or {}).get("body_mode") != "source_image" or image is None:
        raise Http404
    path = settings.DATA_ROOT / "library" / str(publication_id) / name
    try:
        if _cached_file_sha256(path) != image["image_sha256"]:
            return _error("正式题原图校验失败，请检查快照文件", 409)
    except (OSError, KeyError):
        raise Http404 from None
    return _file(path, "image/png", request, cache_control="private, max-age=86400, immutable")


def library_source_page(request, publication_id, page):
    """Only pages referenced by this published snapshot, never draft regions."""
    if request.method != "GET":
        return HttpResponseNotAllowed(["GET"])
    publication = get_object_or_404(PublishedQuestion, pk=publication_id)
    sources = (publication.content or {}).get("sources") or []
    if not publication.paper_id or not any(
        isinstance(source, dict) and source.get("page_idx") == page for source in sources
    ):
        raise Http404("这道入库题没有引用这一页原卷")
    return page_preview(request, publication.paper_id, page)


def _parse_recommend_draft(payload: dict, *, stem: str, options: dict, question_type: str, body_mode: str) -> dict:
    raw_mode = payload.get("body_mode", body_mode)
    if raw_mode not in {"text", "source_image"}:
        raise ValueError("正文模式不正确")
    raw_type = payload.get("question_type", question_type)
    if raw_type not in TYPES:
        raise ValueError("题型不正确")
    raw_stem = payload.get("stem", stem)
    if not isinstance(raw_stem, str) or len(raw_stem) > 20000:
        raise ValueError("题干格式或长度不正确")
    raw_options = payload.get("options", options) or {}
    if (
        not isinstance(raw_options, dict)
        or set(raw_options) - set(library.OPTION_KEYS)
        or not all(isinstance(v, str) and len(v) <= 4000 for v in raw_options.values())
    ):
        raise ValueError("选项格式不正确")
    cleaned_options = {
        key: fix_symbols(raw_options[key].strip())
        for key in library.OPTION_KEYS
        if isinstance(raw_options.get(key), str) and raw_options[key].strip()
    }
    return {
        "body_mode": raw_mode,
        "question_type": raw_type,
        "stem": fix_symbols(raw_stem.strip()),
        "options": cleaned_options,
    }


def _encode_image_paths(paths: list[Path], *, long_side: int) -> list[str]:
    if len(paths) > 6:
        raise library_jobs.JobError("这道题配图或原图片段超过 6 张，当前接口无法完整发送；请精简后重试。")
    urls: list[str] = []
    for path in paths:
        if path.is_symlink() or not path.is_file():
            raise library_jobs.JobError("题目配图缺失，未生成推荐答案；请先核对配图。")
        try:
            with Image.open(path) as image:
                urls.append(imaging.jpeg_data_url(image, long_side=long_side))
        except (OSError, ValueError):
            raise library_jobs.JobError("题目配图无法打开，未生成推荐答案；请先核对配图。") from None
    return urls


def _run_recommend_answer(content: dict, image_urls: list[str]) -> JsonResponse:
    if content.get("body_mode") == "text" and not content.get("stem") and not image_urls:
        return _error("请先填写题干或保留原图后再让 AI 推荐答案")
    try:
        result = library_jobs.recommend_answer(content, image_urls)
    except library_ai_settings.SettingsError as error:
        return JsonResponse({"error": str(error), "code": "api_not_configured"}, status=409)
    except (library_jobs.JobError, readers.ReaderError) as error:
        return _error(str(error), 502)
    return JsonResponse(result)


@csrf_exempt
def question_recommend_answer(request, question_id):
    """按录题编辑框当前草稿实时调用答题 API 推荐参考答案与解析（不写库、不改动全局配置）。"""
    if request.method != "POST":
        return HttpResponseNotAllowed(["POST"])
    rejected = _guard(request)
    if rejected:
        return rejected
    payload = _body(request)
    if payload is None:
        return _error("请求内容不正确")
    question = _question(question_id)
    if demo.is_demo(question.paper):
        return _error("示例练习不调用答题模型，请对照解析自行整理。", 409)
    try:
        content = _parse_recommend_draft(
            payload,
            stem=question.stem or "",
            options=question.options or {},
            question_type=question.question_type or "unknown",
            body_mode=question.body_mode or "text",
        )
    except ValueError as error:
        return _error(str(error))
    try:
        if content["body_mode"] == "source_image":
            items = source_images.assets(question)
            paths = [source_images.asset_file(question, idx) for idx in range(len(items))]
            image_urls = _encode_image_paths(paths, long_side=2400)
        else:
            paths = [library.figure_file(question, idx) for idx in range(len(question.figures or []))]
            image_urls = _encode_image_paths(paths, long_side=1400)
    except library_jobs.JobError as error:
        return _error(str(error), 409)
    except (OSError, ValueError, IndexError, RuntimeError):
        return _error("题目配图或原图无法读取，请核对后再试", 409)
    return _run_recommend_answer(content, image_urls)


@csrf_exempt
def library_recommend_answer(request, publication_id):
    """按题库编辑工作台当前草稿实时调用答题 API 推荐参考答案与解析（支持未保存的题干与选项改动）。"""
    if request.method != "POST":
        return HttpResponseNotAllowed(["POST"])
    rejected = _guard(request)
    if rejected:
        return rejected
    payload = _body(request)
    if payload is None:
        return _error("请求内容不正确")
    publication = get_object_or_404(PublishedQuestion, pk=publication_id)
    saved = publication.content or {}
    try:
        content = _parse_recommend_draft(
            payload,
            stem=str(saved.get("stem") or ""),
            options=saved.get("options") if isinstance(saved.get("options"), dict) else {},
            question_type=str(publication.question_type or saved.get("question_type") or "free_response"),
            body_mode=str(saved.get("body_mode") or "text"),
        )
    except ValueError as error:
        return _error(str(error))
    folder = Path(settings.DATA_ROOT) / "library" / str(publication.pk)
    try:
        if content["body_mode"] == "source_image":
            q_imgs = saved.get("question_images") or []
            if q_imgs:
                names = [str(item.get("file") or "") for item in q_imgs]
                if any(not name or Path(name).name != name or "/" in name or "\\" in name for name in names):
                    raise library_jobs.JobError("原图文件名无效，无法发送给答题模型")
                image_urls = _encode_image_paths([folder / name for name in names], long_side=2400)
            else:
                from . import library_assistant

                try:
                    png = library_assistant.crop_png(publication_id)
                except library_assistant.AssistantError as error:
                    raise library_jobs.JobError(str(error)) from None
                with Image.open(io.BytesIO(png)) as img:
                    image_urls = [imaging.jpeg_data_url(img, long_side=2400)]
        else:
            saved_figs = [item for item in (saved.get("figures") or []) if isinstance(item, dict) and item.get("file")]
            if isinstance(payload.get("figures"), list):
                requested_files = [
                    item.get("file")
                    for item in payload["figures"]
                    if isinstance(item, dict) and isinstance(item.get("file"), str)
                ]
                allowed = {item["file"] for item in saved_figs}
                selected_names = [name for name in requested_files if name in allowed]
            else:
                selected_names = [item["file"] for item in saved_figs]
            image_urls = _encode_image_paths([folder / name for name in selected_names], long_side=1400)
    except (library_jobs.JobError, OSError, ValueError) as error:
        return _error(str(error) or "无法读取题目配图，请稍后再试", 409)
    return _run_recommend_answer(content, image_urls)


def library_crop(request, publication_id):
    if request.method != "GET":
        return HttpResponseNotAllowed(["GET"])
    from . import library_assistant

    try:
        response = HttpResponse(library_assistant.crop_png(publication_id), content_type="image/png")
        response["Cache-Control"] = "no-store"
        return response
    except library_assistant.AssistantError as error:
        return _error(str(error), getattr(error, "status", 409))


@csrf_exempt
def library_withdraw(request, publication_id):
    if request.method != "POST":
        return HttpResponseNotAllowed(["POST"])
    rejected = _guard(request)
    if rejected:
        return rejected
    publication = get_object_or_404(PublishedQuestion, pk=publication_id)
    library.withdraw(publication)
    return JsonResponse({"publication": library.publication_json(publication)})


def _queue_library_ocr_upgrade(publication: PublishedQuestion) -> tuple[bool, str]:
    """为题库中的原图题排队「AI 识别转文字升级」任务，成功返回 (True, "")，否则返回 (False, 原因)。"""
    if publication.status != PublishedQuestion.Status.PUBLISHED:
        return False, "这道题已撤回或已被新版替代，请刷新题库"
    if (publication.content or {}).get("body_mode") != "source_image":
        return False, "这道题已经是文字题，无需再转文字"
    if not publication.question_id:
        return False, "这道题缺少来源题卡记录，无法发起 AI 识读"
    with transaction.atomic():
        question = (
            Question.objects.select_for_update().select_related("paper").filter(pk=publication.question_id).first()
        )
        if question is None:
            return False, "来源题卡已放入回收站，请先恢复后再转文字"
        if demo.is_demo(question.paper):
            return False, "示例练习题不调用云端识读服务"
        if question.body_mode != "source_image":
            return False, "来源题卡已是文字版，请直接在题卡同步或刷新题库"
        if not source_images.valid_regions(question.paper, question.regions):
            return False, "来源题卡缺少有效的原卷裁片范围"
        if not _vision_ready(question.paper) or readers.assistant_mode():
            return False, _reader_unavailable_sentence(question.paper) + "请在“设置 → API 配置”里补上读题密钥。"
        if question.ocr_pending or question.reread_requested:
            return True, ""
        question.content_revision += 1
        question.ocr_suggestion = {
            "library_upgrade_publication_id": str(publication.pk),
            "requested_at": timezone.now().isoformat(),
        }
        question.ocr_pending = True
        question.reread_requested = True
        question.error = ""
        question.save(
            update_fields=[
                "content_revision",
                "ocr_suggestion",
                "ocr_pending",
                "reread_requested",
                "error",
                "updated_at",
            ]
        )
    return True, ""


@csrf_exempt
def library_ocr_upgrade(request, publication_id):
    """对题库中的单道原图题发起 AI 识别转文字，完成后自动发布新版本并保留原图历史。"""
    if request.method != "POST":
        return HttpResponseNotAllowed(["POST"])
    rejected = _guard(request)
    if rejected:
        return rejected
    publication = get_object_or_404(PublishedQuestion, pk=publication_id)
    ok, reason = _queue_library_ocr_upgrade(publication)
    if not ok:
        return _error(reason, 409)
    return JsonResponse({"ok": True, "queued": True, "publication_id": str(publication.pk)})


@csrf_exempt
def library_ocr_upgrade_batch(request):
    """批量将题库中的原图题加入 AI 识别转文字升级队列。"""
    if request.method != "POST":
        return HttpResponseNotAllowed(["POST"])
    rejected = _guard(request)
    if rejected:
        return rejected
    payload = _body(request) or {}
    ids = payload.get("ids")
    if not isinstance(ids, list) or not 1 <= len(ids) <= 200:
        return _error("请提供 1–200 道需要转文字的题库编号")
    parsed_ids: list[uuid.UUID] = []
    for raw in ids:
        try:
            parsed_ids.append(uuid.UUID(str(raw)))
        except (ValueError, TypeError, AttributeError):
            return _error("题库条目编号格式不正确")
    publications = {
        pub.pk: pub for pub in PublishedQuestion.objects.filter(pk__in=parsed_ids).select_related("paper", "question")
    }
    queued_ids: list[str] = []
    skipped: list[dict] = []
    for pub_id in parsed_ids:
        pub = publications.get(pub_id)
        if pub is None:
            skipped.append({"id": str(pub_id), "reason": "题库条目不存在"})
            continue
        ok, reason = _queue_library_ocr_upgrade(pub)
        if ok:
            queued_ids.append(str(pub.pk))
        else:
            skipped.append({"id": str(pub.pk), "reason": reason})
    if not queued_ids and skipped:
        return _error(skipped[0]["reason"], 409)
    return JsonResponse({"ok": True, "queued": len(queued_ids), "queued_ids": queued_ids, "skipped": skipped})


@csrf_exempt
def library_withdraw_batch(request):
    """一批题一起从题库撤下。

    1.12.6 之前只有单题撤回，清一份 25 题的卷要点 25 下。这里一个事务里逐条
    撤回并逐条回报结果：哪几条撤了、哪几条没撤、为什么没撤。不静默吞掉，
    否则用户会以为 25 道全撤了，其实有几道根本没动。

    也可传 document_id：按资料把该卷全部已上架题一并撤下。删资料进回收站必须
    走这条，不能只靠前端当前已加载的题列表——首屏分页没载完时会漏撤，资料进了
    回收站，题还挂在正式题库里。
    """
    if request.method != "POST":
        return HttpResponseNotAllowed(["POST"])
    rejected = _guard(request)
    if rejected:
        return rejected
    from . import library_browse

    body = _body(request) or {}
    document_raw = body.get("document_id") or body.get("document")
    if document_raw not in (None, ""):
        try:
            document_id = uuid.UUID(str(document_raw))
        except (TypeError, ValueError, AttributeError):
            return _error("资料编号格式不正确")
        if not Paper.objects.filter(pk=document_id).exists():
            return _error("题库里已经没有这份资料")
        rows = list(
            PublishedQuestion.objects.filter(paper_id=document_id, status=PublishedQuestion.Status.PUBLISHED).order_by(
                "number", "id"
            )
        )
        withdrawn = []
        with transaction.atomic():
            for publication in rows:
                library.withdraw(publication)
                withdrawn.append(str(publication.pk))
        return JsonResponse(
            {
                "ok": True,
                "document_id": str(document_id),
                "withdrawn": withdrawn,
                "withdrawn_count": len(withdrawn),
                "skipped": [],
            }
        )

    try:
        ids = library_browse.normalize_ids(body.get("ids"))
    except library_browse.BrowseError as error:
        return _error(str(error))
    if not ids:
        return _error("请先勾选要撤回的题目")
    found = {str(pk): pk for pk in PublishedQuestion.objects.filter(pk__in=ids).values_list("pk", flat=True)}
    withdrawn, skipped = [], []
    with transaction.atomic():
        for value in ids:
            if value not in found:
                skipped.append({"id": value, "reason": "题库里已经没有这道题"})
                continue
            publication = PublishedQuestion.objects.select_related("paper").get(pk=found[value])
            if publication.status == PublishedQuestion.Status.WITHDRAWN:
                skipped.append({"id": value, "reason": "这道题已经撤回过了"})
                continue
            if publication.status == PublishedQuestion.Status.SUPERSEDED:
                skipped.append({"id": value, "reason": "已被新版替代，请撤回当前那一版"})
                continue
            library.withdraw(publication)
            withdrawn.append(value)
    # 必须带 ok:true。Eagle 工作台用 data.ok 判断成败；缺了这一字段时
    # HTTP 200 也会被前端当成「下架试题失败」，题其实已经撤了，用户却以为没动。
    return JsonResponse({"ok": True, "withdrawn": withdrawn, "withdrawn_count": len(withdrawn), "skipped": skipped})


# ---------------------------------------------------------------- 功能开关与题库任务


@csrf_exempt
def library_ai_settings_view(request):
    from . import library_ai_settings

    if request.method not in {"GET", "POST"}:
        return HttpResponseNotAllowed(["GET", "POST"])
    if request.META.get("REMOTE_ADDR", "") not in {"127.0.0.1", "::1"}:
        return _error("标签与答案设置只能在本机使用", 403)
    if request.method == "GET":
        return JsonResponse(_ai_settings_with_backlog())
    rejected = _guard(request)
    if rejected:
        return rejected
    try:
        return JsonResponse(_ai_settings_with_backlog(library_ai_settings.save(_body(request))))
    except library_ai_settings.ServiceError as error:
        return _error(str(error), 409)
    except library_ai_settings.SettingsError as error:
        return _error(str(error), 400)


def _ai_settings_with_backlog(status: dict | None = None) -> dict:
    """设置连着「题库里还差几道」一起下发。

    生成要花钱，开关旁边得摆着数字。这一个数字只在这里算一次：前端两处都只读它，
    别让题库页和设置页各数一遍、又说出两句互相矛盾的话。
    """
    from . import library_ai_settings

    body = dict(status or library_ai_settings.public_status())
    body["backlog"] = library.generation_backlog()
    return body


@csrf_exempt
def library_ai_share_reading_key_view(request):
    """Copy the reading side's MiniMax key into the answers API store.

    One key, typed once.  Separate POST because it overwrites whatever the
    answers side had: the teacher has to mean it.
    """
    from . import library_ai_settings

    if request.method != "POST":
        return HttpResponseNotAllowed(["POST"])
    if request.META.get("REMOTE_ADDR", "") not in {"127.0.0.1", "::1"}:
        return _error("共用密钥只能在本机使用", 403)
    rejected = _guard(request)
    if rejected:
        return rejected
    payload = _body(request) or {}
    try:
        # 1.26.6：和「读取设置」同一个形状（前端用同一把尺子校验每个答复）。
        return JsonResponse(
            _ai_settings_with_backlog(library_ai_settings.share_reading_key(payload.get("provider", "minimax")))
        )
    except library_ai_settings.ServiceError as error:
        return _error(str(error), 409)
    except library_ai_settings.SettingsError as error:
        return _error(str(error), 400)


@csrf_exempt
def library_ai_test_view(request):
    from . import library_ai_settings

    if request.method != "POST":
        return HttpResponseNotAllowed(["POST"])
    if request.META.get("REMOTE_ADDR", "") not in {"127.0.0.1", "::1"}:
        return _error("连接测试只能在本机使用", 403)
    rejected = _guard(request)
    if rejected:
        return rejected
    try:
        # 1.26.6：测试连接的结果要和「读取设置」长得一模一样 —— 前端拿同一把尺子
        # 校验每个答复（少一个字段就说"设置状态读取不完整"）。原来这里直接返回
        # test_connection 的结果，**少了「题库里还差几道」那个数字**，于是点一下
        # 「测试连接」就报"设置状态读取不完整"，连接到底通不通都看不出来。
        return JsonResponse(_ai_settings_with_backlog(library_ai_settings.test_connection(_body(request))))
    except library_ai_settings.ServiceError as error:
        return _error(str(error), 409)
    except library_ai_settings.SettingsError as error:
        return _error(str(error), 400)


@csrf_exempt
def credential_connection_test_view(request):
    """1.26.13：测一下「看图读题」这一段的密钥能不能用。

    只发一张软件自己画的合成图，不发老师的试卷。测哪一家由老师勾选决定。
    """

    from . import reader_test

    if request.method != "POST":
        return HttpResponseNotAllowed(["POST"])
    if request.META.get("REMOTE_ADDR", "") not in {"127.0.0.1", "::1"}:
        return _error("连接测试只能在本机使用", 403)
    rejected = _guard(request)
    if rejected:
        return rejected
    payload = _body(request)
    if not isinstance(payload, dict) or payload.get("confirm") is not True:
        return _error("请明确同意这一次连接测试；这可能消耗一点服务额度。", 400)
    service = payload.get("service")
    if not isinstance(service, str) or service not in reader_test.SERVICE_URLS:
        return _error("请先勾选一家看图读题服务再测试。", 400)
    try:
        result = reader_test.test_reading_connection(service)
    except reader_test.ReadingTestError as error:
        return _error(str(error), 400)
    return JsonResponse(result, status=200 if result.get("ok") else 409)


@csrf_exempt
def api_config_view(request):
    """统一读取与保存 API 凭据、读题模型偏好及解题 AI 配置。"""

    from . import api_config

    if request.method not in {"GET", "POST"}:
        return HttpResponseNotAllowed(["GET", "POST"])
    if request.META.get("REMOTE_ADDR", "") not in {"127.0.0.1", "::1"}:
        return _error("API 与密钥设置只能在本机使用", 403)
    if request.method == "GET":
        from . import model_catalog

        model_catalog.ensure_loaded()
        model_catalog.ensure_fresh_async()
        return JsonResponse(api_config.public_payload())
    rejected = _guard(request)
    if rejected:
        return rejected
    try:
        return JsonResponse(api_config.save_payload(_body(request)))
    except api_config.ApiConfigError as exc:
        return _error(str(exc), exc.status_code)


@csrf_exempt
def model_catalog_refresh_view(request):
    """手动刷新官网模型目录（仅本机 POST）。失败时保留 last-known-good。"""

    from . import api_config

    if request.method != "POST":
        return HttpResponseNotAllowed(["POST"])
    if request.META.get("REMOTE_ADDR", "") not in {"127.0.0.1", "::1"}:
        return _error("模型目录刷新只能在本机使用", 403)
    rejected = _guard(request)
    if rejected:
        return rejected
    try:
        return JsonResponse(api_config.refresh_model_catalog())
    except api_config.ApiConfigError as exc:
        return _error(str(exc), exc.status_code)


@csrf_exempt
def api_config_test_view(request):
    """统一运行看图读题或独立解题 API 的合成连接探测（需显式 confirm=true）。"""

    from . import api_config

    if request.method != "POST":
        return HttpResponseNotAllowed(["POST"])
    if request.META.get("REMOTE_ADDR", "") not in {"127.0.0.1", "::1"}:
        return _error("连接测试只能在本机使用", 403)
    rejected = _guard(request)
    if rejected:
        return rejected
    try:
        result = api_config.test_connection(_body(request))
    except api_config.ApiConfigError as exc:
        return _error(str(exc), exc.status_code)
    return JsonResponse(result, status=200 if result.get("ok") else 409)


@csrf_exempt
def feature_settings(request):
    """GET 读、POST 改设置里的“功能开关”（没有密钥，网页和工作者共用）。"""
    if request.method == "GET":
        from .library_tagging import knowledge_directory

        points = knowledge_directory()
        return JsonResponse(
            {"features": features.describe(), "catalogue_source": "正式题库标签目录", "knowledge_total": len(points)}
        )
    if request.method != "POST":
        return HttpResponseNotAllowed(["GET", "POST"])
    rejected = _guard(request)
    if rejected:
        return rejected
    payload = _body(request)
    try:
        features.save((payload or {}).get("features"))
    except features.FeatureError as error:
        return _error(str(error))
    except OSError:
        return _error("开关没能保存，请检查数据目录是否可写", 500)
    message = "已保存。题源和引号的整理对新读的题、编辑保存的题立即生效；老题在下次启动时整理。"
    from .library_tagging import knowledge_directory

    points = knowledge_directory()
    return JsonResponse(
        {
            "features": features.describe(),
            "catalogue_source": "正式题库标签目录",
            "knowledge_total": len(points),
            "message": message,
        }
    )


@csrf_exempt
def knowledge_catalogue(request):
    """知识点目录的只读预览。打标签只能在目录里选，这个目录就该看得见。"""
    if request.method != "GET":
        return HttpResponseNotAllowed(["GET"])
    rejected = _guard(request, json_body=False)
    if rejected:
        return rejected
    from .library_tagging import knowledge_directory

    points = knowledge_directory()
    return JsonResponse(
        {
            "source": "正式题库标签目录",
            "points": points,
            "total": len(points),
            "chapters": len({item["chapter"] for item in points if item["chapter"]}),
        }
    )


@csrf_exempt
def library_jobs_view(request):
    """排队补知识点或 AI 参考答案：{kind, ids} 或 {kind, missing: true}（所有还没有的）。"""
    from . import library_job_control

    if request.method == "GET":
        ids = request.GET.get("ids", "").split(",")
        if not 1 <= len(ids) <= 500 or any(not value for value in ids):
            return _error("请明确提供本次选题编号 ids，最多 500 题")
        try:
            wanted = [uuid.UUID(value) for value in ids]
        except ValueError:
            return _error("题库条目编号格式不正确")
        scoped = request.GET.get("solution_scope") == "true"
        tag_scoped = request.GET.get("tag_scope") == "true"
        library_job_control.expire_api_jobs()
        rows = list(
            LibraryJob.objects.filter(publication_id__in=wanted, solution_scope=scoped, tag_scope=tag_scoped).order_by(
                "-created_at"
            )[:1000]
        )
        return JsonResponse(
            {
                "jobs": [library_job_control.job_json(row) for row in rows],
                "worker_active": library_job_control.worker_active(),
                "assistant_handoff": library_job_control.assistant_handoff(rows),
            }
        )
    if request.method != "POST":
        return HttpResponseNotAllowed(["GET", "POST"])
    rejected = _guard(request)
    if rejected:
        return rejected
    payload = _body(request) or {}
    kind = payload.get("kind")
    if kind not in {LibraryJob.Kind.TAGS, LibraryJob.Kind.ANSWER}:
        return _error("kind 只能是 tags 或 answer")
    solution_scope = payload.get("solution_scope", False)
    tag_scope = kind == LibraryJob.Kind.TAGS
    if type(solution_scope) is not bool or (solution_scope and (kind != "answer" or payload.get("missing") is True)):
        return _error("本次答案解析建议必须明确选择题目，只能用于 answer")
    if "executor" in payload and (payload["executor"] != "api" or not solution_scope):
        return _error("指定 API 执行只能用于明确选择的答案解析任务")
    if "api_only" in payload and type(payload["api_only"]) is not bool:
        return _error("api_only 应为 true 或 false")
    if payload.get("api_only") is True:
        from . import library_ai_settings

        try:
            library_ai_settings.ensure_api_ready()
        except library_ai_settings.SettingsError as error:
            return _error(str(error), 409)
    if tag_scope and not features.enabled("knowledge_tags"):
        return _error("AI 标签建议尚未开启；请到“标签与答案设置”明确开启后再请求。", 409)
    live = PublishedQuestion.objects.filter(status=PublishedQuestion.Status.PUBLISHED)
    retry = payload.get("retry", False)
    if type(retry) is not bool:
        return _error("retry 应为 true 或 false")
    raw_priority = payload.get("priority")
    if raw_priority is None:
        raw_ids = (
            payload.get("ids") if not payload.get("missing") and payload.get("scope") != "current_filter" else None
        )
        requested_priority = (
            library_jobs.PRIORITY_HIGH
            if isinstance(raw_ids, list) and len(raw_ids) == 1
            else library_jobs.PRIORITY_NORMAL
        )
    elif raw_priority == "high":
        requested_priority = library_jobs.PRIORITY_HIGH
    elif raw_priority == "normal":
        requested_priority = library_jobs.PRIORITY_NORMAL
    elif type(raw_priority) is int and 0 <= raw_priority <= 100:
        requested_priority = raw_priority
    else:
        return _error("priority 只能是 high、normal 或 0–100 的整数")
    if payload.get("scope") == "current_filter":
        if kind != LibraryJob.Kind.TAGS or not isinstance(payload.get("filters"), dict):
            return _error("只处理当前这批只支持知识点标签建议，并需要完整的筛选条件")
        from . import library_browse

        allowed = {
            "q",
            "document",
            "type",
            "review",
            "answer",
            "tag",
            "tag_all",
            "tag_any",
            "tag_not",
            "tag_mode",
            "untagged_knowledge",
            "tag_review",
        }
        filters = {key: value for key, value in payload["filters"].items() if key in allowed}
        targets = list(library_browse.library_rows(filters).order_by("published_at", "id"))
    elif payload.get("missing") is True:
        if kind == LibraryJob.Kind.TAGS:
            targets = list(
                live.exclude(tag_assignments__tag__kind="knowledge", tag_assignments__needs_review=False)
                .exclude(tag_suggestions__status__in=["queued", "running", "pending"])
                .order_by("published_at", "id")
                .distinct()
            )
        else:
            targets = [
                item
                for item in live
                if not str((item.content or {}).get("answer") or "").strip()
                and not (item.extras or {}).get("ai_answer")
            ]
    else:
        ids = payload.get("ids")
        if not isinstance(ids, list) or not ids or len(ids) > 500:
            return _error("ids 应是 1–500 个题库条目编号")
        try:
            wanted = [uuid.UUID(str(value)) for value in ids]
        except ValueError:
            return _error("题库条目编号格式不正确")
        targets = list(live.filter(pk__in=wanted))
        targets = (
            targets
            if solution_scope or tag_scope
            else [item for item in targets if not library.tags_of(item.extras)]
            if kind == LibraryJob.Kind.TAGS
            else [
                item
                for item in targets
                if not str((item.content or {}).get("answer") or "").strip()
                and not (item.extras or {}).get("ai_answer")
            ]
        )
    requested = len(targets)
    if tag_scope:
        from . import library_tagging
        from .models import LibraryTagSuggestion

        catalogue = library_tagging.catalogue_state()
        eligible = []
        for item in targets:
            context = library_tagging.current_method_source(item)
            method_snapshot = (
                {
                    key: context[key]
                    for key in ("source", "solution_id", "publication_id", "analysis_hash", "image_hashes")
                    if key in context
                }
                if context
                else {}
            )
            fingerprint = library.generation_fingerprint(item.content or {}, item.pk)
            latest = LibraryTagSuggestion.objects.filter(publication=item).order_by("-created_at", "-id").first()
            active_rows = list(
                LibraryJob.objects.filter(
                    publication=item,
                    kind="tags",
                    tag_scope=True,
                    status__in=[LibraryJob.Status.QUEUED, LibraryJob.Status.RUNNING],
                ).values("status", "priority")
            )
            promotable = bool(
                requested_priority > 0
                and any(
                    row["status"] == LibraryJob.Status.QUEUED and row["priority"] < requested_priority
                    for row in active_rows
                )
            )
            active = bool(active_rows) and not promotable
            already_handled = bool(
                latest
                and latest.question_fingerprint == fingerprint
                and latest.taxonomy_revision == catalogue.revision
                and latest.method_source == method_snapshot
                and latest.status
                in {
                    LibraryTagSuggestion.Status.PENDING,
                    LibraryTagSuggestion.Status.NO_MATCH,
                    LibraryTagSuggestion.Status.REVIEW,
                    LibraryTagSuggestion.Status.ACCEPTED,
                    LibraryTagSuggestion.Status.REJECTED,
                }
            )
            if active or (already_handled and not retry and not promotable):
                continue
            eligible.append(item)
        targets = eligible
    queued = 0
    executors = set()
    jobs = []
    try:
        # 清一次过期任务就够了。原来是每道题清一次，整库排队时这一项
        # 单独就吃掉好几秒，而这段时间界面上一动不动，看着像卡死。
        library_job_control.expire_api_jobs()
        with transaction.atomic():
            for publication in targets:
                options = {"solution_scope": solution_scope, "priority": requested_priority}
                if tag_scope:
                    options["tag_scope"] = True
                    options["retry"] = retry
                if "executor" in payload:
                    options["executor"] = payload["executor"]
                if payload.get("api_only") is True:
                    options["api_only"] = True
                job = library_jobs.enqueue(publication, kind, expire=False, **options)
                executors.add(job.executor)
                jobs.append(job)
                queued += 1
    except library_jobs.JobError as error:
        return _error(str(error), 409)
    from . import library_ai_settings

    mode = (
        next(iter(executors))
        if len(executors) == 1
        else "mixed"
        if executors
        else library_ai_settings.public_status()["mode"]
    )
    return JsonResponse(
        {
            "queued": queued,
            "skipped": requested - queued,
            "executor": mode,
            "jobs": [library_job_control.job_json(job) for job in jobs[:100]],
            "assistant_handoff": library_job_control.assistant_handoff(jobs),
            "message": "已加入待助手处理；请让正在操作软件的豆包或 AI 助手领取并写回。"
            if mode == "assistant"
            else "已加入独立模型任务队列。",
        }
    )


@csrf_exempt
def library_jobs_cancel(request):
    if request.method != "POST":
        return HttpResponseNotAllowed(["POST"])
    rejected = _guard(request)
    if rejected:
        return rejected
    from . import library_job_control

    try:
        return JsonResponse(library_job_control.cancel_jobs(_body(request)))
    except library_job_control.ControlError as error:
        return _error(str(error), error.status)


# ---------------------------------------------------------------- 助手工作台与协同视图（迁至 workbench_views.py）
from .workbench_views import (  # noqa: F401
    library_assistant_claim,
    library_assistant_complete,
    library_assistant_handoff,
    library_assistant_prepare,
    library_assistant_proposal_decide,
    library_assistant_proposals,
    library_assistant_proposals_batch_decide,
    library_assistant_propose,
    library_assistant_release,
    library_assistant_stage_figure,
    library_assistant_staged_figure_decide,
    library_assistant_staged_figures,
    library_assistant_tasks,
    library_assistant_whereami,
    library_assistant_workbench,
    teacher_presence,
)
