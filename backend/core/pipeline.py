"""自动流水线：解析 → 切题 → 读题 → 待终审。全程无需人工干预。"""

from __future__ import annotations

import contextvars
import hashlib
import logging
import os
import re
import shutil
import sqlite3
import threading
import time
import uuid
from collections import Counter, OrderedDict, defaultdict
from concurrent.futures import FIRST_COMPLETED, ThreadPoolExecutor, wait
from copy import deepcopy
from itertools import combinations
from pathlib import Path
from typing import Any

from django.conf import settings
from django.db import close_old_connections, connection, transaction
from django.db.models import F, Q
from django.db.utils import OperationalError
from django.utils import timezone
from PIL import Image

from . import (
    cut_guard,
    cuts,
    db_retry,
    demo,
    doubt_recheck,
    features,
    figure_assignment,
    figure_candidate_repair,
    figure_claims,
    figure_ink,
    figure_jobs,
    figure_layout_infer,
    figure_policy,
    imaging,
    import_planning,
    mineru,
    photos,
    printed_answers,
    prose,
    qtypes,
    readers,
    segment,
    source_images,
    tables,
    task_router,
    textnorm,
)
from .account_pool import AccountPoolError, account_pool
from .figure_policy import (
    BLOCKED_MISSING,
    CONFIRMED_NO_FIGURE,
    CONFLICT,
    FLAG_NO_FIGURE,
    FLAG_UNCUED_FIGURE,
    FLAG_UNFOUND_FIGURE,
    OK,
    automatic_review,
    candidate_key,
    figure_flag,
    has_figure_cue,
    missing_choice_figure_slots,
    recheck_automatic_review,
    resolve_automatic_figure_assignments,
    stored_or_derived_review,
    without_automatic_textbook_badges,
)
from .mineru import MAX_PDF_PAGES, MineruError, load_blocks, request_extract_file_from_pool, write_pdf_slice
from .models import Block, ImportChunk, Paper, PublishedQuestion, Question, QuestionDeletionBatch, QuestionGroup
from .textnorm import same_reading
from .word import convert_docx_to_pdf

logger = logging.getLogger(__name__)
PARALLEL = readers._parallel_limit()
MINERU_HEARTBEAT_SECONDS = 5.0
HEARTBEAT_BUSY_TIMEOUT_MS = 100
HEARTBEAT_LOG_INTERVAL_SECONDS = 30.0
_HEARTBEAT_WARNING_LOCK = threading.Lock()
_HEARTBEAT_WARNING_AT: OrderedDict[tuple[str, int | None], float] = OrderedDict()
FLAG_RESEGMENT_PRESERVED = "重新切题未再找到这张人工题卡，已保留；请核对题号与原卷范围"
FLAG_RESEGMENT_EXCLUDED = "重新切题未再找到这张自动题卡，已移入回收站；恢复后请对照原书核对"
FLAG_RESEGMENT_RANGE_PROTECTED = (
    # 这条是待办，不是通知：下一次重切若范围与保留的原范围一致，它会被撤掉。
    # 所以文案必须落在「请去核对」上。界面上用户看到的说法是「已入库」，
    # 「入库记录」是内部词，老师不知道那是什么；也不写「标黄」——那是界面状态，
    # 卡片自己会变黄，说出来只是噪音。
    "重新切题发现这道题的取字范围和原来不同；你已通过或入库过它，系统保留原范围没有改动，请对照原卷核对要不要改"
)
FLAG_MANUAL_FIGURE_OUTSIDE_RANGE = "重新切题后，原人工配图不在新的题目范围内；已保留记录并标黄，请重新确认配图"
FLAG_AUTO_SPLIT = "自动拆分，请核对：这张卡是从一张多题截图里拆出来的，题号、分界和配图请对照原图确认"
FLAG_AUTO_SPLIT_FIGURE = "自动拆分时没有单独挂上这道题的配图，请对照原图确认要不要补图"
FLAG_TAIL_TEXT_REMAINS = "这一组末尾还有没切出的文字，可能漏了题；请对照原卷补题"

# A textbook example is a question source, not a worked-solution archive.  Old
# cards may already contain the printed ``分析/解`` because earlier segmenters
# stopped only at the next card.  The label is strong enough to shorten the
# saved reading locally when the new crop is a strict prefix of the old one;
# no reader/model call is needed for that narrow migration.
_EXAMPLE_SOLUTION_TEXT_RE = re.compile(
    r"(?:^|\n|(?<=[。．.!?！？；;]))\s*(?:\*{1,2}\s*)?(?:[【\[]\s*)?"
    r"(?:分析|解析|解答?|证明|(?:解法|证法)(?:\s*[一二三四五六七八九十0-9]+)?|"
    r"Analysis|Solution|Proof)"
    r"\s*(?:[】\]])?\s*(?:[：:]|(?=\*{1,2})|$)\s*(?:\*{1,2})?",
    re.I | re.M,
)

# A reader sometimes calls a numbered list of statements a multiple-choice
# question even though the source contains no A--D choices at all.  When the
# independent reader calls the same content free response, use the visible
# structure instead of inventing four missing image options.  This is kept
# deliberately narrow so genuine image-choice questions are unaffected.
_NUMERIC_SUBQUESTION_RE = re.compile(r"(?:^|\n|\s)[（(]\s*(\d{1,2})\s*[)）]")
_EXPLICIT_OPTION_LABEL_RE = re.compile(r"(?:^|\n)\s*[A-HＡ-Ｈ]\s*[.．、:：)]", re.I)
_EXERCISE_ACTION_RE = re.compile(r"(?:请|试)?(?:求|证明|判断|写出|列举|画出|作出|选择|说明|回答|解答|计算|表示|分析)")
_DIRECT_EXERCISE_ACTION_RE = re.compile(
    r"(?:^|[\n。．.!！；;])\s*(?:请|试)?"
    r"(?:求|证明|判断|写出|列举|画出|作出|选择|说明|回答|解答|计算|表示|分析|"
    r"估计|猜想|举例)"
)
_YOU_CAN_EXERCISE_RE = re.compile(
    r"你(?:能|可以)[^。．.!！；;\n]{0,60}?"
    r"(?:绘制|画出|求|说明|探究|认识|比较|判断)"
)


def _invalidate_approval(question: Question) -> None:
    question.approved = False
    question.approved_at = None
    question.approved_content_hash = ""
    question.approval_source = ""
    question.approval_agent = ""


def _normalise_unlabelled_numeric_choice_type(
    kind: str, *, final: dict, readings: list[dict | None], candidates: list[dict], figures: list[dict]
) -> str:
    """Treat a bare ``(1)(2)…`` list as free response when readers disagree.

    The rule consumes only the two readings already made.  It requires both a
    choice and a free-response opinion, no textual options, no candidate or
    bound images, the first two numeric item labels, and no printed A--D label.
    Consequently it cannot turn an ordinary or image-based choice question
    into free response merely because one model omitted an option.
    """

    if kind not in {"single_choice", "multiple_choice"}:
        return kind
    reading_types = {str(reading.get("type") or "unknown") for reading in readings if isinstance(reading, dict)}
    if not (reading_types & {"single_choice", "multiple_choice"}) or "free_response" not in reading_types:
        return kind
    if final.get("options") or candidates or figures:
        return kind
    stem = str(final.get("stem") or "")
    labels = {int(value) for value in _NUMERIC_SUBQUESTION_RE.findall(stem)}
    if not {1, 2}.issubset(labels) or _EXPLICIT_OPTION_LABEL_RE.search(stem):
        return kind
    return "free_response"


def _has_strong_numbered_exercise_tasks(stem: str) -> bool:
    """Recognise an embedded multi-part task inside explanatory textbook text.

    Some exploration exercises begin with a paragraph of exposition.  A model
    may consequently call the whole crop prose even though the printed source
    anchor is an exercise and the tail contains explicit ``(1)``, ``(2)``
    instructions.  Two numbered parts plus two answer verbs are sufficiently
    specific to trust that structural anchor without another model call.
    """

    labels = {int(value) for value in _NUMERIC_SUBQUESTION_RE.findall(stem or "")}
    return {1, 2}.issubset(labels) and len(_EXERCISE_ACTION_RE.findall(stem or "")) >= 2


def _has_explicit_exercise_task(stem: str, options: dict | None, kind: str) -> bool:
    """Recognise a concrete response request without another model call.

    The source anchor still has to say this is an exercise/example.  We accept
    a question mark, actual choice options, a direct imperative at a sentence
    boundary, or the textbook's common ``你可以……绘制/探究`` wording.  A comma
    before ``求`` is deliberately not enough, so worked explanations such as
    ``在问题 1 中，求……就是计算……`` remain reviewable instead of becoming a
    question merely because they quote the original task.
    """

    text = str(stem or "")
    if "?" in text or "？" in text:
        return True
    if isinstance(options, dict) and bool(options):
        return True
    if str(kind or "unknown") in {"single_choice", "multiple_choice"}:
        return True
    return bool(
        _DIRECT_EXERCISE_ACTION_RE.search(text)
        or _YOU_CAN_EXERCISE_RE.search(text)
        or _has_strong_numbered_exercise_tasks(text)
    )


def _source_kind_has_question_support(
    *, expected_kind: str | None, stem: str, options: dict | None, kind: str, readings: list[dict]
) -> bool:
    """Return whether saved evidence supports the local example/exercise anchor."""

    if expected_kind not in {"exercise", "example"}:
        return False
    question_kinds = {"exercise", "example"}
    non_question_kinds = {"prose", "heading"}
    question_votes = sum(str(result.get("content_kind") or "unknown") in question_kinds for result in readings)
    non_question_votes = sum(str(result.get("content_kind") or "unknown") in non_question_kinds for result in readings)
    return (
        _has_explicit_exercise_task(stem, options, kind)
        or question_votes > non_question_votes
        or bool(question_votes and not non_question_votes)
    )


def _number_seen_flag(expected: int, readings: list[dict | None], *, clipped_number: bool = False) -> str | None:
    """已按需求取消“AI 看到的题号是 N，请确认”黄色提示条，保留接口兼容调用方。"""
    del expected, readings, clipped_number
    return None


def _content_kind_review_flag(
    *, source_kind: str, stem: str, options: dict | None, kind: str, readings: list[dict]
) -> str | None:
    """Return the current deterministic content-kind warning, if any."""

    content_kinds = {
        str(result.get("content_kind") or "unknown")
        for result in readings
        if str(result.get("content_kind") or "unknown") != "unknown"
    }
    expected_kind = {str(Question.SourceKind.EXAMPLE): "example", str(Question.SourceKind.EXERCISE): "exercise"}.get(
        source_kind
    )
    non_question_kinds = {"prose", "heading"}
    if expected_kind is not None and _source_kind_has_question_support(
        expected_kind=expected_kind, stem=stem, options=options, kind=kind, readings=readings
    ):
        content_kinds = {expected_kind}
    if expected_kind:
        conflicting = sorted(value for value in content_kinds if value in non_question_kinds)
        if conflicting:
            labels = {"example": "例题", "exercise": "练习题", "prose": "教材正文", "heading": "标题"}
            rendered = "、".join(labels.get(value, value) for value in conflicting)
            return f"本地版面规则判为{labels[expected_kind]}，但 AI 判为{rendered}，请对照原书确认"
        return None
    if content_kinds and content_kinds <= non_question_kinds:
        rendered = (
            "教材正文" if content_kinds == {"prose"} else "标题" if content_kinds == {"heading"} else "正文或标题"
        )
        return f"AI 判断这段更像{rendered}，请删除题卡或调整范围后再确认"
    if content_kinds & non_question_kinds:
        return "两次 AI 对这段是否为题目判断不一致，请对照原书确认"
    return None


def _local_text_review_flag(flag: str) -> bool:
    return flag.startswith(
        (
            "本地版面规则判为",
            "AI 判断这段更像",
            "两次 AI 对这段是否为题目",
            "AI 看到的题号是 ",
            "这张卡的范围里还印着第 ",
        )
    )


def persist_local_text_review_upgrades(questions) -> dict[str, int]:
    """Persist local content/number policy upgrades without rereading cards."""

    stats = {"seen": 0, "updated": 0, "unchanged": 0, "state_skipped": 0, "edited_skipped": 0}
    iterator = questions.iterator() if hasattr(questions, "iterator") else iter(questions)
    for question in iterator:
        stats["seen"] += 1
        if str(getattr(question, "state", "") or "") not in {Question.State.GREEN, Question.State.YELLOW}:
            stats["state_skipped"] += 1
            continue
        if bool(getattr(question, "edited", False)):
            stats["edited_skipped"] += 1
            continue
        readings = [
            result
            for result in (
                getattr(question, "read_a", None),
                getattr(question, "read_b", None),
                getattr(question, "read_c", None),
            )
            if isinstance(result, dict)
        ]
        flags = [
            str(flag) for flag in (getattr(question, "flags", None) or []) if not _local_text_review_flag(str(flag))
        ]
        content_flag = _content_kind_review_flag(
            source_kind=str(getattr(question, "source_kind", "") or ""),
            stem=str(getattr(question, "stem", "") or ""),
            options=getattr(question, "options", None) or {},
            kind=str(getattr(question, "question_type", "unknown") or "unknown"),
            readings=readings,
        )
        if content_flag:
            flags.append(content_flag)
        if number_flag := _number_seen_flag(
            int(getattr(question, "number", 0) or 0),
            [getattr(question, "read_a", None), getattr(question, "read_b", None)],
            clipped_number=getattr(question, "start_source", "") == "repaired",
        ):
            flags.append(number_flag)
        state = Question.State.YELLOW if flags else Question.State.GREEN
        changed_fields: list[str] = []
        if flags != (getattr(question, "flags", None) or []):
            question.flags = flags
            changed_fields.append("flags")
        if state != getattr(question, "state", None):
            question.state = state
            changed_fields.append("state")
        if not changed_fields:
            stats["unchanged"] += 1
            continue
        question.save(update_fields=[*changed_fields, "updated_at"])
        stats["updated"] += 1
    return stats


_CHOICE_BRACKET = re.compile(r"[（(]\s*[）)]\s*[。．.]?\s*$")


def _row_as_choice_options(
    *, stem: str, options: dict, kind: str, candidates: list[dict], assignments: dict
) -> dict[str, str]:
    """Four printed pictures in one row under a choice stem are options A–D.

    Readers sometimes call all four “题干” (seen on 下面四幅图中，不能证明勾股
    定理的是（ ）), which then asks the reviewer to box every option by hand.
    Only applies when no option has text and exactly four pictures that are not
    already option pictures sit side by side.
    """
    if any(str(value).strip() for value in (options or {}).values()):
        return assignments
    if kind not in {"single_choice", "multiple_choice"} and not _CHOICE_BRACKET.search(stem or ""):
        return assignments
    if any(role in readers.OPTION_KEYS for role in assignments.values()):
        return assignments
    loose = [
        item
        for item in candidates or []
        if assignments.get(item.get("label")) in {None, "stem", "none"} and item.get("bbox")
    ]
    row = _single_row(loose) if len(loose) == 4 else None
    if row is None:
        return assignments
    updated = dict(assignments)
    for slot, item in zip(readers.OPTION_KEYS, row):
        updated[item["label"]] = slot
    return updated


def _resolve_automatic_figure_assignments(
    *, stem: str, options: dict, kind: str, candidates: list[dict], assignments: dict, blocks: list[dict] | None = None
) -> dict[str, str]:
    """Apply deterministic local evidence before trusting model image labels.

    A repeated tiny left-margin section badge is decoration even when a reader
    loosely called it the stem image.  Conversely, ``recovered_input`` is an
    image the segmenter deliberately pulled into a question whose text refers
    to a supplied visual; it must not be discarded merely because the reader
    selected the nearby badge instead.  Manual figures never pass through this
    automatic path.
    """

    return resolve_automatic_figure_assignments(
        stem=stem,
        options=options,
        kind=kind,
        candidates=candidates,
        assignments=_row_as_choice_options(
            stem=stem,
            options=options,
            kind=kind,
            candidates=candidates,
            assignments=figure_assignment.option_assignments(
                stem=stem,
                options=options,
                kind=kind,
                candidates=candidates,
                assignments=_sketches_beside_text_options(
                    stem=stem, options=options, kind=kind, assignments=assignments
                ),
                blocks=blocks,
            ),
        ),
    )


def _sketches_beside_text_options(*, stem: str, options: dict, kind: str, assignments: dict) -> dict:
    """Textual options alone cannot prove nearby diagrams are handwriting.

    Retain the reader's evidence for the ordinary figure review.  A mixed
    text/image option is legitimate even when the stem never says “如图”.
    """
    return dict(assignments or {})


def _flags_after_figure_review(flags: list[str], review: dict, figures: list[dict]) -> list[str]:
    """Replace only figure-policy flags; preserve all unrelated review warnings."""
    result = [flag for flag in (flags or []) if not figure_flag(flag) and flag != FLAG_MANUAL_FIGURE_OUTSIDE_RANGE]
    if review.get("status") == BLOCKED_MISSING:
        result.append(FLAG_NO_FIGURE if review.get("cue_matches") and not figures else FLAG_UNFOUND_FIGURE)
    elif review.get("status") == CONFLICT:
        signals = review.get("signals") or []
        if "manual_figure_outside_range" in signals:
            result.append(FLAG_MANUAL_FIGURE_OUTSIDE_RANGE)
        else:
            result.append(FLAG_UNFOUND_FIGURE if "candidate_unclassified" in signals else FLAG_UNCUED_FIGURE)
    return result


def _manual_figures_and_review(question: Question) -> tuple[list[dict], dict]:
    """Keep human figure choices while discarding stale candidate identities."""

    valid_keys = {key for item in (question.figure_candidates or []) if (key := candidate_key(item)) is not None}
    figures: list[dict] = []
    previous = question.figure_review if isinstance(question.figure_review, dict) else {}
    detached: list[dict] = [
        dict(item) for item in (previous.get("detached_manual_figures") or []) if isinstance(item, dict)
    ]
    for item in question.figures or []:
        if not isinstance(item, dict) or item.get("source") != "manual":
            continue
        kept = dict(item)
        if (
            isinstance(kept.get("page_idx"), int)
            and isinstance(kept.get("bbox"), list)
            and not segment.center_in_regions(kept["page_idx"], kept["bbox"], question.regions or [])
        ):
            if kept not in detached:
                detached.append(kept)
            continue
        if kept.get("candidate_key") not in valid_keys:
            kept.pop("candidate_key", None)
        figures.append(kept)
    ignored = (
        sorted(
            {
                value
                for value in previous.get("ignored_candidates", [])
                if isinstance(value, str) and value in valid_keys
            }
        )
        if isinstance(previous.get("ignored_candidates"), list)
        else []
    )
    review = {
        "status": CONFLICT if detached else OK,
        "source": "human",
        "reason": ("重新切题后有人工配图落在新题目范围之外，请重新确认配图" if detached else "配图已经由人工设置"),
        "signals": (["manual_figure", "manual_figure_outside_range"] if detached else ["manual_figure"]),
        "cue_matches": list(previous.get("cue_matches") or []),
        "excluded_count": len(ignored),
        "ignored_candidates": ignored,
    }
    if isinstance(previous.get("confirmed_at"), str):
        review["confirmed_at"] = previous["confirmed_at"]
    if detached:
        review["detached_manual_figures"] = detached
    return figures, review


def _drop_stale_automatic_figures(question: Question, candidates: list[dict]) -> bool:
    """Remove automatic crops that no longer belong to this card.

    Re-segmentation can deterministically move a captioned textbook image to
    the following question without changing either question's text range.  In
    that case keeping an older automatically bound crop would leave the old
    card visibly wrong even though its candidate list is now correct.  Human
    decisions remain authoritative: manual crops, borrowed ``other`` crops and
    an explicit human review are never changed here.
    """

    review = question.figure_review if isinstance(question.figure_review, dict) else {}
    if review.get("source") == "human" or any(
        isinstance(item, dict) and item.get("source") == "manual" for item in (question.figures or [])
    ):
        return False
    valid_keys = {key for candidate in candidates if (key := candidate_key(candidate)) is not None}
    kept: list[dict] = []
    changed = False
    for figure in question.figures or []:
        if not isinstance(figure, dict):
            changed = True
            continue
        if figure.get("source") in {"other", "row", "shared"} or candidate_key(figure) in valid_keys:
            kept.append(figure)
        else:
            changed = True
    if changed:
        question.figures = kept
    return changed


# ---------------------------------------------------------------- 文件与页面


def paper_dir(paper: Paper) -> Path:
    return settings.DATA_ROOT / str(paper.id)


def render_source(paper: Paper) -> tuple[Path, str]:
    # Word 转成的 PDF、照片合成的 PDF 都记在 render_path；老的单张图片卷直接用原图。
    path = Path(paper.render_path or paper.source_path)
    return path, ("pdf" if path.suffix.lower() == ".pdf" else "image")


def clear_page_cache(paper: Paper) -> None:
    """页面变了（例如调整了页序）：删掉缓存的页面图、预览图和配图裁图，下次用到时重新生成。"""
    for name in ("pages", "figures"):
        shutil.rmtree(paper_dir(paper) / name, ignore_errors=True)


class PageStore:
    """每页只渲染一次：高清原页（读题、裁图）和网页预览图都缓存在磁盘上。"""

    _lock = threading.Lock()
    MAX_MEMORY_PAGES = 4

    def __init__(self, paper: Paper):
        self.paper = paper
        self.folder = paper_dir(paper) / "pages"
        self.memory: OrderedDict[int, Image.Image] = OrderedDict()

    def path(self, page_idx: int) -> Path:
        return self.folder / f"page_{page_idx}.png"

    def preview_path(self, page_idx: int) -> Path:
        return self.folder / f"preview_{page_idx}.jpg"

    def _save_atomically(self, target: Path, image: Image.Image, **options: Any) -> None:
        """Write a cache file so no reader can ever see half of it.

        The page cache is shared by the server process (page preview) and the
        worker process (reading/cropping).  ``Image.save`` creates the target
        before all bytes are written, so a plain save let the other process
        open a half-written PNG and fail the whole card with
        ``image file is truncated``.  A same-directory temp file plus
        ``os.replace`` makes the switch atomic.
        """
        target.parent.mkdir(parents=True, exist_ok=True)
        temp = target.with_name(f".{target.name}.{os.getpid()}.{threading.get_ident()}.{uuid.uuid4().hex}.tmp")
        try:
            image.save(temp, **options)
            try:
                os.replace(temp, target)
            except OSError:
                # Windows may briefly refuse to replace a cache file another
                # process has open.  The caller already has a complete image in
                # memory, so leave the old file for a later attempt rather than
                # failing the read.
                if not target.is_file():
                    raise
        finally:
            try:
                temp.unlink()
            except FileNotFoundError:
                pass

    def load(self, page_idx: int) -> Image.Image:
        with self._lock:
            if page_idx in self.memory:
                self.memory.move_to_end(page_idx)
                return self.memory[page_idx]
            target = self.path(page_idx)
            image: Image.Image | None = None
            if target.is_file():
                try:
                    with Image.open(target) as opened:
                        opened.load()
                        image = opened.convert("RGB")
                except (OSError, ValueError):
                    # Another process may have been writing this cache when we
                    # opened it (or a previous run was interrupted mid-write).
                    # Re-render from the original instead of failing the card.
                    image = None
            if image is None:
                source, kind = render_source(self.paper)
                image = imaging.render_source_page(source, kind, page_idx)
                self._save_atomically(target, image, format="PNG", optimize=False, compress_level=3)
            self.memory[page_idx] = image
            while len(self.memory) > self.MAX_MEMORY_PAGES:
                # 只移除缓存引用，不主动 close：并行识读线程可能正在裁剪这一页。
                # 待调用者的临时引用释放后，Pillow 对象会自然回收。
                self.memory.popitem(last=False)
            return image

    def preview(self, page_idx: int) -> Path:
        target = self.preview_path(page_idx)
        if target.is_file():
            try:
                with Image.open(target) as opened:
                    opened.load()
                return target
            except (OSError, ValueError):
                pass
        image = self.load(page_idx).copy()
        image.thumbnail((imaging.PREVIEW_LONG_SIDE, imaging.PREVIEW_LONG_SIDE), Image.Resampling.LANCZOS)
        self._save_atomically(target, image, format="JPEG", quality=85, optimize=True)
        return target


class ReadOnlyPageStore:
    """Render pages in memory for a dry-run without creating cache files."""

    MAX_MEMORY_PAGES = 4

    def __init__(self, paper: Paper):
        self.paper = paper
        self.memory: OrderedDict[int, Image.Image] = OrderedDict()

    def load(self, page_idx: int) -> Image.Image:
        if page_idx in self.memory:
            self.memory.move_to_end(page_idx)
            return self.memory[page_idx]
        source, kind = render_source(self.paper)
        image = imaging.render_source_page(source, kind, page_idx).convert("RGB")
        self.memory[page_idx] = image
        while len(self.memory) > self.MAX_MEMORY_PAGES:
            self.memory.popitem(last=False)
        return image


def _cloud_page_modes(plan: dict, blocks: list[dict], page_count: int) -> list[dict]:
    """记下哪些页云端真的读出了内容，哪些页它什么也没给。

    照片和扫描件没有 PDF 文字层，导入时每一页都被标成“手工”——因为本地
    读不出东西。MinerU 真的把内容读回来之后，没人把这面标记翻过来；切题
    保存题卡时会跳过所有落在“手工页”上的题，于是十道题被整批丢掉、零张
    题卡、零条记录。这一步就是把那面标记按云端的真实结果翻过来：读到内容
    的页交回自动切题，什么也没读到的页仍然是手工，并且说清楚是哪几页。
    """
    characters: dict[int, int] = {}
    for block in blocks:
        page = int(block.get("page_idx", -1))
        characters[page] = characters.get(page, 0) + len(str(block.get("text") or ""))
    recorded = {
        int(item["page_idx"]): dict(item)
        for item in (plan.get("pages") or [])
        if isinstance(item, dict) and type(item.get("page_idx")) is int
    }
    pages = []
    unreadable = []
    for page in range(page_count):
        entry = recorded.get(page, {"page_idx": page, "warnings": []})
        entry["page_idx"] = page
        if characters.get(page):
            entry.update(mode="mineru", text_characters=characters[page])
            entry["warnings"] = [w for w in (entry.get("warnings") or []) if "云端" not in str(w)]
        else:
            entry.update(mode="manual", text_characters=0)
            entry.setdefault("warnings", [])
            if "云端没有读出这一页的内容" not in entry["warnings"]:
                entry["warnings"] = [*entry["warnings"], "云端没有读出这一页的内容，请手工框题。"]
            unreadable.append(page + 1)
        pages.append(entry)
    if unreadable:
        # One line on the plan, so the paper says which pages need a human
        # instead of quietly producing a short paper.
        note = "云端没有读出第 " + "、".join(str(number) for number in unreadable) + " 页的内容，这些页需要手工框题。"
        plan["warnings"] = [w for w in (plan.get("warnings") or []) if not str(w).startswith("云端没有读出第")] + [note]
    return pages


def _set(paper: Paper, **fields) -> None:
    for key, value in fields.items():
        setattr(paper, key, value)
    db_retry.run_sqlite_write(
        lambda: paper.save(update_fields=[*fields, "updated_at"]), atomic=False, label="paper_set"
    )


def _run_current(paper_id, revision: int) -> bool:
    plan = Paper.objects.filter(pk=paper_id).values_list("processing_plan", flat=True).first()
    return plan is not None and int((plan or {}).get("revision", 0)) == revision


def _check_run(paper_id, revision: int) -> None:
    if not _run_current(paper_id, revision):
        raise mineru.MineruCancelled


def _sqlite_error_code(error: BaseException) -> int | None:
    """Find the driver's SQLite result code inside Django's wrapped error."""
    pending = [error]
    seen: set[int] = set()
    while pending:
        current = pending.pop()
        if id(current) in seen:
            continue
        seen.add(id(current))
        code = getattr(current, "sqlite_errorcode", None)
        if isinstance(code, int):
            return code & 0xFF
        cause = current.__cause__
        context = current.__context__
        if cause is not None:
            pending.append(cause)
        if context is not None:
            pending.append(context)
    return None


def _is_sqlite_lock_conflict(error: BaseException) -> bool:
    """Only SQLite BUSY/LOCKED errors are safe to drop as optional progress."""
    if connection.vendor != "sqlite":
        return False
    return _sqlite_error_code(error) in {sqlite3.SQLITE_BUSY, sqlite3.SQLITE_LOCKED}


def _heartbeat_warn_once_in_a_while(paper_id, revision: int | None) -> None:
    key = (str(paper_id), revision)
    now = time.monotonic()
    with _HEARTBEAT_WARNING_LOCK:
        last = _HEARTBEAT_WARNING_AT.get(key)
        if last is not None and now - last < HEARTBEAT_LOG_INTERVAL_SECONDS:
            return
        _HEARTBEAT_WARNING_AT[key] = now
        _HEARTBEAT_WARNING_AT.move_to_end(key)
        while len(_HEARTBEAT_WARNING_AT) > 512:
            _HEARTBEAT_WARNING_AT.popitem(last=False)
    logger.warning("paper %s heartbeat skipped after SQLite lock conflict (revision=%s)", paper_id, revision)


def _heartbeat_busy_timeout(timeout_ms: int) -> int:
    """Set a short per-connection timeout for this best-effort SQLite write."""
    with connection.cursor() as cursor:
        cursor.execute("PRAGMA busy_timeout")
        row = cursor.fetchone()
        previous = int(row[0]) if row else 0
        cursor.execute(f"PRAGMA busy_timeout = {max(0, int(timeout_ms))}")
    return previous


def _paper_heartbeat(
    paper_id, *, progress: int | None = None, total: int | None = None, revision: int | None = None
) -> None:
    """Touch one paper from the orchestration thread, optionally saving progress.

    This runs *inside* the MinerU wait loop, so it is the one write in the whole
    run that nobody is waiting for.  It is one conditional UPDATE, so it never
    reads the row and then tries to upgrade a stale SQLite read transaction.
    A lock may still be held by another writer; cap only this optional write's
    wait and skip that tick.  Authoritative task state, cancellation and result
    writes continue to use their normal error handling.
    """

    fields = {"updated_at": timezone.now()}
    if progress is not None:
        fields["progress"] = progress
    if total is not None:
        fields["total"] = total
    updates = Paper.objects.filter(pk=paper_id)
    if revision is not None:
        current_revision = Q(processing_plan__revision=revision) | Q(processing_plan__revision=str(revision))
        if revision == 0:
            # Older/manual plans may predate the revision key; _run_current
            # treats that shape as revision zero.
            current_revision |= Q(processing_plan__revision__isnull=True)
        updates = updates.filter(current_revision)

    previous_timeout = None
    try:
        if connection.vendor == "sqlite":
            previous_timeout = _heartbeat_busy_timeout(HEARTBEAT_BUSY_TIMEOUT_MS)
        updates.update(**fields)
    except OperationalError as error:
        if not _is_sqlite_lock_conflict(error):
            raise
        _heartbeat_warn_once_in_a_while(paper_id, revision)
        return
    finally:
        if previous_timeout is not None and connection.connection is not None:
            with connection.cursor() as cursor:
                cursor.execute(f"PRAGMA busy_timeout = {previous_timeout}")

    with _HEARTBEAT_WARNING_LOCK:
        _HEARTBEAT_WARNING_AT.pop((str(paper_id), revision), None)


# ---------------------------------------------------------------- 1. 解析


def _ensure_import_chunks(paper: Paper) -> list[ImportChunk]:
    """为需要本地切片的 PDF 建立确定、可重试的分片计划。"""
    chunks = list(paper.import_chunks.order_by("sequence"))
    if not chunks:
        chunk_limit = import_planning.pdf_chunk_page_limit(paper.material_type, MAX_PDF_PAGES)
        plan = import_planning.plan_pdf_chunks(len(paper.pages), chunk_limit)
        chunks = ImportChunk.objects.bulk_create([ImportChunk(paper=paper, **item.as_record()) for item in plan])
    try:
        import_planning.validate_chunk_coverage(chunks, expected_start=1, expected_end=len(paper.pages))
    except import_planning.ChunkCoverageError:
        raise MineruError(
            "历史分片的原卷页码映射不完整，未修改分片或缓存。请保留这份任务，"
            "从任务备份恢复后重试，或把本机诊断号交给维护者检查。"
        ) from None
    _replan_oversized_pending_chunks(paper, chunks)
    return list(paper.import_chunks.order_by("sequence"))


def _chunk_archive_path(folder: Path, chunk: ImportChunk) -> Path:
    """Pin old cached filenames independently of a re-planned sequence number."""
    archive = Path(chunk.artifact_path) if chunk.artifact_path else folder / f"chunk_{chunk.sequence:03d}.zip"
    if (
        archive.parent.resolve() != folder.resolve()
        or archive.is_symlink()
        or not re.fullmatch(r"chunk_[0-9]+(?:_pages_[0-9]+_[0-9]+)?\.zip", archive.name)
    ):
        raise MineruError(
            "历史分片缓存位置无法安全核实，未修改任务或缓存。请保留这份任务，"
            "从任务备份恢复后重试，或把本机诊断号交给维护者检查。"
        )
    return archive


def _replan_oversized_pending_chunks(paper: Paper, chunks: list[ImportChunk]) -> None:
    """Split only unfinished old requests that exceed the current provider cap.

    Completed archives are read in place and never renamed or rewritten. Stable
    artifact paths also prevent a changed sequence from confusing a retained
    cache with a new request. Planning and all record changes happen before any
    upload, and the original PDF and original-page maps stay intact.
    """
    if not any(chunk.source_page_end - chunk.source_page_start + 1 > MAX_PDF_PAGES for chunk in chunks):
        return
    folder = paper_dir(paper) / "chunks"
    limit = import_planning.pdf_chunk_page_limit(paper.material_type, MAX_PDF_PAGES)
    revised: list[tuple[ImportChunk | None, dict]] = []
    changed = False
    for chunk in chunks:
        archive = _chunk_archive_path(folder, chunk)
        oversized = chunk.source_page_end - chunk.source_page_start + 1 > MAX_PDF_PAGES
        cached = False
        if oversized and archive.is_file():
            try:
                cached = bool(load_blocks(archive, len(chunk.page_map)))
            except MineruError:
                pass
        if oversized and not cached:
            if chunk.status == ImportChunk.Status.PARSED:
                raise MineruError(
                    "历史已完成分片的解析缓存缺失或损坏，未修改已完成分片。"
                    "请先从任务备份恢复解析缓存，再点“重试”；也可把本机诊断号交给维护者检查。"
                )
            parts = import_planning.plan_pdf_chunks(
                len(paper.pages), limit, start_page=chunk.source_page_start, end_page=chunk.source_page_end
            )
            for index, part in enumerate(parts):
                values = part.as_record()
                values["artifact_path"] = str(
                    folder / f"chunk_{chunk.pk}_pages_{part.source_page_start:06d}_{part.source_page_end:06d}.zip"
                )
                values.update(status=ImportChunk.Status.QUEUED, sha256="", error="")
                revised.append((chunk if index == 0 else None, values))
            changed = True
        else:
            revised.append((chunk, {"artifact_path": str(archive)}))
    if not changed:
        return
    # Move existing sequence numbers out of the way within one transaction;
    # then assign the exact source-page order. IDs and retained cache files stay.
    with transaction.atomic():
        offset = max(chunk.sequence for chunk in chunks) + len(revised) + 1
        for chunk in chunks:
            ImportChunk.objects.filter(pk=chunk.pk).update(sequence=chunk.sequence + offset)
        for sequence, (target_chunk, values) in enumerate(revised, start=1):
            values["sequence"] = sequence
            if target_chunk is None:
                ImportChunk.objects.create(paper=paper, **values)
            else:
                for name, value in values.items():
                    setattr(target_chunk, name, value)
                target_chunk.save(update_fields=list(values))
        import_planning.validate_chunk_coverage(
            list(paper.import_chunks.order_by("sequence")), expected_start=1, expected_end=len(paper.pages)
        )


def _file_sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _chunk_error_message(error: Exception) -> str:
    """Keep user-safe MinerU details, but never persist local paths from exceptions."""

    if isinstance(error, MineruError):
        return str(error)[:500]
    return f"分片处理失败（{type(error).__name__}）"


def _save_chunk(paper: Paper, revision: int, chunk_id: int, **fields) -> None:
    with transaction.atomic():
        current = Paper.objects.select_for_update().filter(pk=paper.pk).first()
        if current is None or int((current.processing_plan or {}).get("revision", 0)) != revision:
            raise mineru.MineruCancelled
        ImportChunk.objects.filter(pk=chunk_id).update(**fields, updated_at=timezone.now())


def _chunk_blocks(paper: Paper, render: Path, *, revision: int | None = None) -> list[dict]:
    """并行解析缺失分片，并按原始顺序无损合并结果。

    主线程先顺序生成本地分片；工作线程只执行 MinerU 请求和读取结果 ZIP，
    所有 ORM 更新也都由主线程完成。这样一个分片失败时，其他已完成分片
    仍能安全持久化，下次重试只提交失败或缺失的部分。
    """
    revision = int((paper.processing_plan or {}).get("revision", 0)) if revision is None else revision
    _check_run(paper.pk, revision)
    chunks = _ensure_import_chunks(paper)
    folder = paper_dir(paper) / "chunks"
    folder.mkdir(parents=True, exist_ok=True)
    results: dict[int, list[dict]] = {}
    jobs: list[dict] = []
    cancelled = threading.Event()
    cancel_file = paper_dir(paper) / mineru.CANCEL_FILE
    run_folder = folder / f".run-{revision}-{uuid.uuid4().hex}"

    for chunk in chunks:
        _check_run(paper.pk, revision)
        archive = _chunk_archive_path(folder, chunk)
        source = archive.with_suffix(".pdf")
        page_count = chunk.source_page_end - chunk.source_page_start + 1
        blocks = None
        try:
            blocks = load_blocks(archive, page_count) if archive.is_file() else None
        except MineruError:
            # 只丢弃本程序拥有的分片缓存；原始 PDF 永不改动。
            archive.unlink(missing_ok=True)
        if blocks is not None:
            results[chunk.sequence] = blocks
            _save_chunk(
                paper, revision, chunk.pk, status=ImportChunk.Status.PARSED, artifact_path=str(archive), error=""
            )
            continue
        jobs.append(
            {
                "pk": chunk.pk,
                "sequence": chunk.sequence,
                "source_page_start": chunk.source_page_start,
                "source_page_end": chunk.source_page_end,
                "page_map": tuple(int(page) for page in chunk.page_map),
                "page_count": page_count,
                "source": source,
                "archive": archive,
                "download": run_folder / archive.name,
                "attempts": chunk.attempts + 1,
            }
        )

    _paper_heartbeat(paper.pk, progress=len(results), total=len(chunks), revision=revision)

    failures: list[tuple[int, Exception]] = []
    if jobs:
        ready_jobs: list[dict] = []
        for job in jobs:
            _check_run(paper.pk, revision)
            _save_chunk(
                paper,
                revision,
                job["pk"],
                status=ImportChunk.Status.PARSING,
                attempts=job["attempts"],
                artifact_path=str(job["archive"]),
                error="",
            )
            try:
                if not job["source"].is_file():
                    # PyMuPDF opens the same original file for every slice, so do
                    # this deterministically on the main thread before networking.
                    write_pdf_slice(render, job["source"], job["source_page_start"] - 1, job["source_page_end"])
            except Exception as exc:
                failures.append((job["sequence"], exc))
                _save_chunk(
                    paper, revision, job["pk"], status=ImportChunk.Status.FAILED, error=_chunk_error_message(exc)
                )
            else:
                ready_jobs.append(job)

        def run(job: dict) -> list[dict]:
            def cancel() -> bool:
                return cancelled.is_set() or cancel_file.exists()

            mineru._check_cancel(cancel)
            job["download"].parent.mkdir(parents=True, exist_ok=True)
            request_extract_file_from_pool(job["source"], job["download"], job["page_count"], cancel=cancel)
            mineru._check_cancel(cancel)
            return load_blocks(job["download"], job["page_count"])

        if ready_jobs:
            try:
                token_pool = account_pool("mineru")
            except AccountPoolError as exc:
                raise MineruError(str(exc)) from None
            max_workers = min(token_pool.size, len(ready_jobs))
            if max_workers <= 0:
                raise MineruError("MinerU 账号池中没有可用账号")

        if ready_jobs:
            try:
                with ThreadPoolExecutor(max_workers=max_workers) as executor:
                    future_jobs = {executor.submit(run, job): job for job in ready_jobs}
                    pending = set(future_jobs)
                    while pending:
                        if not _run_current(paper.pk, revision) or cancel_file.exists():
                            cancelled.set()
                            for future in pending:
                                future.cancel()
                            raise mineru.MineruCancelled
                        done, pending = wait(pending, timeout=0.25, return_when=FIRST_COMPLETED)
                        if not done:
                            _paper_heartbeat(paper.pk, revision=revision)
                            continue
                        for future in done:
                            job = future_jobs[future]
                            _check_run(paper.pk, revision)
                            try:
                                blocks = future.result()
                                _check_run(paper.pk, revision)
                                digest = _file_sha256(job["source"])
                            except Exception as exc:
                                _check_run(paper.pk, revision)
                                failures.append((job["sequence"], exc))
                                _save_chunk(
                                    paper,
                                    revision,
                                    job["pk"],
                                    status=ImportChunk.Status.FAILED,
                                    error=_chunk_error_message(exc),
                                )
                            else:
                                with transaction.atomic():
                                    current = Paper.objects.select_for_update().filter(pk=paper.pk).first()
                                    if (
                                        current is None
                                        or int((current.processing_plan or {}).get("revision", 0)) != revision
                                    ):
                                        cancelled.set()
                                        raise mineru.MineruCancelled
                                    job["download"].replace(job["archive"])
                                    results[job["sequence"]] = blocks
                                    ImportChunk.objects.filter(pk=job["pk"]).update(
                                        status=ImportChunk.Status.PARSED,
                                        sha256=digest,
                                        artifact_path=str(job["archive"]),
                                        error="",
                                        updated_at=timezone.now(),
                                    )
                            _paper_heartbeat(paper.pk, progress=len(results), total=len(chunks), revision=revision)
            finally:
                cancelled.set()
                if run_folder.exists():
                    shutil.rmtree(run_folder, ignore_errors=True)

    if failures:
        # Futures are all drained before reaching here, so later successes and
        # their ZIP files/statuses are already durable. Report the first source
        # chunk failure deterministically rather than completion-order roulette.
        failures.sort(key=lambda item: item[0])
        raise failures[0][1]

    merged: list[dict] = []
    for chunk in sorted(chunks, key=lambda item: item.sequence):
        blocks = results.get(chunk.sequence)
        if blocks is None:
            raise MineruError(f"第 {chunk.sequence} 个分片没有可用解析结果")
        for block in blocks:
            local_page = block["page_idx"]
            if not 0 <= local_page < len(chunk.page_map):
                raise MineruError(f"第 {chunk.sequence} 个分片返回了无效页码")
            merged.append({**block, "seq": len(merged), "page_idx": int(chunk.page_map[local_page]) - 1})
    return merged


def _plan_structure(paper: Paper, blocks: list[dict]) -> tuple[dict, bool]:
    """用已有 MinerU 块本地判断题号结构；不调用任何识读模型。"""
    ranges = photos.page_ranges(paper.pages, blocks)
    ordered_ranges = [ranges.get(page["page_idx"]) for page in paper.pages]
    plan = import_planning.analyze_page_number_ranges(ordered_ranges, material_type=paper.material_type)
    scopes = (
        segment.book_numbering_scopes(paper.pages, blocks)
        if paper.material_type == Paper.MaterialType.BOOK
        else segment.numbering_scopes(paper.pages, blocks)
    )
    scoped_restart = len(scopes) > 1
    # 只有跨页的、前面没有大题标题的重启才值得停下来问人：同一页内从 1 重新
    # 编号是“每个大题单独编号”，跨页但紧跟着“三、解答题”也是同一份卷子换了
    # 大题。真正像合订卷的情形是翻到新的一页后题号又从 1 开始，且中间没有新
    # 大题标题。旧逻辑只要出现多个题号段就拦，把常见的小学卷子全挡在门外。
    unexplained_restarts = [
        scope
        for index, scope in enumerate(scopes)
        if index and scope.get("start_page") != scopes[index - 1].get("start_page") and not scope.get("after_heading")
    ]
    section_numbering = bool(scopes[1:]) and not unexplained_restarts
    suggested_groups = (
        [scope["pages"] for scope in scopes]
        if scoped_restart
        else [list(range(group.page_start - 1, group.page_end)) for group in plan.groups]
    )
    structure = dict(paper.structure or {})
    structure.update(
        {
            "page_ranges": [list(value) if value else None for value in ordered_ranges],
            "suggested_groups": suggested_groups,
            "suggested_scopes": scopes if scoped_restart else [],
            "section_numbering": section_numbering,
            "signals": [
                {
                    "kind": signal.kind,
                    "page": signal.source_page - 1,
                    "numbers": list(signal.numbers),
                    "overlap": list(signal.overlapping_numbers),
                    "message": signal.message,
                }
                for signal in plan.signals
            ],
        }
    )
    if scoped_restart and not structure["signals"]:
        structure["signals"] = [
            {
                "kind": "numbering_restart",
                "page": scopes[1]["start_page"],
                "numbers": [scopes[1]["first_number"]],
                "overlap": [],
                "message": "同一资料中题号重新开始；已按独立题组保留，不会覆盖前面的同号题",
            }
        ]
    confirmed = bool(structure.get("confirmed"))
    needs_confirmation = (
        (plan.needs_confirmation and not section_numbering)
        or (paper.material_type == Paper.MaterialType.EXAM and bool(unexplained_restarts))
    ) and not confirmed
    return structure, needs_confirmation


BOOK_GROUP_KIND = {"example": "例题", "exercise": "习题"}


def _book_group_names(source_groups: list, paper: Paper, blocks: list[dict] | None = None) -> dict[int, str]:
    """教材题组用书上真实的章节名，不再是「第 N 组」。

    只读版面块，不调模型。同一个章、同一种题源会有很多组，重名比「第 N 组」
    更难认，所以重复的名字才补序号。书上认不出章节就交回空，调用方留原名。
    """
    if blocks is None:
        blocks = _block_dicts(paper)
    index = segment.chapter_index(blocks)
    labels: list[str | None] = []
    for scope in source_groups:
        anchor = scope.get("scope_anchor_seq") if isinstance(scope, dict) else None
        label = segment.chapter_label(index, anchor) if type(anchor) is int else None
        source_kind = scope.get("source_kind") if isinstance(scope, dict) else None
        name = BOOK_GROUP_KIND.get(source_kind) if isinstance(source_kind, str) else None
        if label and name:
            label = f"{label} · {name}"
        labels.append(label)
    counts: dict[str, int] = {}
    for label in labels:
        if label:
            counts[label] = counts.get(label, 0) + 1
    seen: dict[str, int] = {}
    result: dict[int, str] = {}
    for position, label in enumerate(labels):
        if not label:
            continue
        if counts[label] > 1:
            seen[label] = seen.get(label, 0) + 1
            result[position] = f"{label} {seen[label]}"
        else:
            result[position] = label
    return result


def _question_group_specs(paper: Paper, structure: dict | None = None, blocks: list[dict] | None = None) -> list[dict]:
    """Return the current confirmed/suggested scopes in a model-ready form."""
    structure = structure if structure is not None else (paper.structure or {})
    scopes = structure.get("confirmed_scopes") or structure.get("suggested_scopes") or []
    page_groups = (
        structure.get("confirmed_groups") or structure.get("suggested_groups") or [list(range(len(paper.pages)))]
    )
    is_book = paper.material_type == Paper.MaterialType.BOOK
    specs: list[dict] = []
    source_groups = scopes if scopes else [{"pages": pages} for pages in page_groups]
    names = _book_group_names(source_groups, paper, blocks) if is_book else {}
    for sequence, scope in enumerate(source_groups):
        pages = scope.get("pages") if isinstance(scope, dict) else None
        if not isinstance(pages, list):
            continue
        valid = sorted({int(page) for page in pages if type(page) is int and 0 <= page < len(paper.pages)})
        if not valid:
            continue
        title = (
            ("第 %d 组" % (sequence + 1))
            if is_book
            else (paper.display_name if sequence == 0 else f"{paper.display_name}（{sequence + 1}）")
        )
        if is_book:
            title = names.get(sequence, title)
        specs.append(
            {
                "title": title[:255],
                "kind": (
                    QuestionGroup.Kind.CHAPTER
                    if paper.material_type == Paper.MaterialType.BOOK
                    else QuestionGroup.Kind.EXAM
                ),
                "sequence": sequence,
                "page_start": min(valid) + 1,
                "page_end": max(valid) + 1,
                "metadata": {
                    "pages": valid,
                    **(
                        {"seq_start": scope.get("seq_start"), "seq_end": scope.get("seq_end")}
                        if isinstance(scope, dict)
                        and (scope.get("seq_start") is not None or scope.get("seq_end") is not None)
                        else {}
                    ),
                    **(
                        {
                            "scope_anchor_seq": scope.get("scope_anchor_seq"),
                            "source_kind": scope.get("source_kind"),
                            "scope_version": 1,
                        }
                        if isinstance(scope, dict) and scope.get("scope_anchor_seq") is not None
                        else {}
                    ),
                },
            }
        )
    if not specs:
        raise RuntimeError("没有可用于切题的页面组")
    return specs


def _planned_book_resegment_structure(paper: Paper, blocks: list[dict]) -> dict:
    """Build the current typed textbook scope plan without writing it.

    Older versions stored exam-style numbering scopes for books.  Reusing
    their ``seq_start``/``seq_end`` bounds can hide examples that sit just
    outside a numbered exercise.  A resegment therefore plans from every
    MinerU block in the book and only applies this structure after the user has
    reviewed the read-only preview.
    """
    scopes = segment.book_numbering_scopes(paper.pages, blocks)
    if not scopes:
        raise RuntimeError("新教材规则没有找到可用的例题或练习，未执行任何改动")
    structure, _needs_confirmation = _plan_structure(paper, blocks)
    page_groups = [scope["pages"] for scope in scopes]
    structure["suggested_groups"] = page_groups
    structure["suggested_scopes"] = scopes
    if structure.get("confirmed"):
        structure["confirmed_groups"] = page_groups
        structure["confirmed_scopes"] = scopes
    structure["groups_need_rebuild"] = True
    return structure


def _prospective_book_groups(paper: Paper, blocks: list[dict]) -> tuple[list[QuestionGroup], dict]:
    """Return unsaved groups for preview plus the structure apply will use."""
    structure = _planned_book_resegment_structure(paper, blocks)
    groups = [
        QuestionGroup(id=-(index + 1), paper=paper, **spec)
        for index, spec in enumerate(_question_group_specs(paper, structure, blocks))
    ]
    return groups, structure


def _group_pages(group: QuestionGroup) -> tuple[int, ...]:
    pages = (group.metadata or {}).get("pages")
    if not isinstance(pages, list):
        pages = list(range((group.page_start or 1) - 1, group.page_end or 0))
    return tuple(sorted({int(page) for page in pages if type(page) is int}))


def _ensure_question_groups(paper: Paper) -> list[QuestionGroup]:
    """把已确认/自动建议的页组落成题号作用域。

    A human page-order change can produce a different confirmed scope plan after
    cards already exist.  In that case reuse the group whose pages still match,
    update/create the remaining groups, and move cards only when their regions
    identify exactly one new scope.  This preserves source keys without guessing
    between two scopes that share a physical page.
    """
    existing = list(paper.question_groups.order_by("sequence", "id"))
    structure = dict(paper.structure or {})
    rebuild = bool(structure.get("groups_need_rebuild"))
    if existing and not rebuild:
        return existing

    specs = _question_group_specs(paper)
    if not existing:
        QuestionGroup.objects.bulk_create([QuestionGroup(paper=paper, **spec) for spec in specs])
        if rebuild:
            structure["groups_need_rebuild"] = False
            structure["groups_applied_at"] = structure.get("confirmed_at") or timezone.now().isoformat()
            Paper.objects.filter(pk=paper.pk).update(structure=structure, updated_at=timezone.now())
            paper.structure = structure
        return list(paper.question_groups.order_by("sequence", "id"))

    with transaction.atomic():
        # Match exact page membership first. This lets a cross-group page reorder
        # swap group sequence while each card keeps the same stable source group.
        unused = list(existing)
        selected: list[QuestionGroup | None] = []
        for spec in specs:
            wanted = tuple(spec["metadata"]["pages"])
            wanted_anchor = spec["metadata"].get("scope_anchor_seq")
            wanted_kind = spec["metadata"].get("source_kind")
            match = next(
                (
                    group
                    for group in unused
                    if wanted_anchor is not None
                    and (group.metadata or {}).get("scope_anchor_seq") == wanted_anchor
                    and (group.metadata or {}).get("source_kind") == wanted_kind
                ),
                None,
            )
            if match is None:
                match = next((group for group in unused if _group_pages(group) == wanted), None)
            if match is not None:
                unused.remove(match)
            selected.append(match)

        # A former single scope may have split into several confirmed scopes.
        # Reuse one remaining group for the first unmatched scope and create the rest.
        for index, group in enumerate(selected):
            if group is None and unused:
                selected[index] = unused.pop(0)

        # Avoid transient unique_group_sequence collisions when two existing
        # groups exchange order.
        sequence_offset = max([group.sequence for group in existing] + [0]) + len(existing) + len(specs) + 1
        QuestionGroup.objects.filter(paper=paper).update(sequence=F("sequence") + sequence_offset)

        desired: list[QuestionGroup] = []
        for spec, group in zip(specs, selected):
            if group is None:
                group = QuestionGroup.objects.create(paper=paper, **spec)
            else:
                metadata = dict(group.metadata or {})
                metadata.update(spec["metadata"])
                for key in ("seq_start", "seq_end"):
                    if key not in spec["metadata"]:
                        metadata.pop(key, None)
                group.sequence = spec["sequence"]
                group.kind = spec["kind"]
                group.page_start = spec["page_start"]
                group.page_end = spec["page_end"]
                group.metadata = metadata
                # Keep a human/previous source title on a matched group. Only a
                # newly created group needs the generated title/kind.
                group.save(update_fields=["sequence", "kind", "page_start", "page_end", "metadata", "updated_at"])
            desired.append(group)

        desired_pages = {group.pk: set(_group_pages(group)) for group in desired}
        changed_questions: list[Question] = []
        for question in Question.all_objects.filter(paper=paper):
            region_pages = {
                item.get("page_idx")
                for item in (question.regions or question.regions_auto or [])
                if isinstance(item, dict) and type(item.get("page_idx")) is int
            }
            matches = [group for group in desired if region_pages and region_pages.issubset(desired_pages[group.pk])]
            if len(matches) == 1 and question.group_id != matches[0].pk:
                question.group = matches[0]
                changed_questions.append(question)
        if changed_questions:
            Question.all_objects.bulk_update(changed_questions, ["group"])
            from .question_layout import bump

            bump(paper.pk)

        structure["groups_need_rebuild"] = False
        structure["groups_applied_at"] = structure.get("confirmed_at") or timezone.now().isoformat()
        Paper.objects.filter(pk=paper.pk).update(structure=structure, updated_at=timezone.now())
        paper.structure = structure
    return desired


def parse(paper: Paper, *, revision: int | None = None) -> None:
    paper.refresh_from_db()
    if demo.is_demo(paper):
        return
    plan_revision = int((paper.processing_plan or {}).get("revision", 0))
    if revision is not None and revision != plan_revision:
        raise mineru.MineruCancelled
    if (paper.processing_plan or {}).get("mode") in {"manual", "native"}:
        from . import intake

        if not paper.pages:
            intake.prepare(paper, paper.processing_plan["mode"])
        return
    if paper.status not in {Paper.Status.QUEUED, Paper.Status.PARSING}:
        raise mineru.MineruCancelled
    _check_continued_original(paper)
    if not _set_if_plan_current(paper, plan_revision, status=Paper.Status.PARSING, error=""):
        return
    folder = paper_dir(paper)
    source = Path(paper.source_path)
    if paper.kind == "docx" and not paper.render_path:
        target = folder / "converted.pdf"
        convert_docx_to_pdf(source, target)
        if not _set_if_plan_current(paper, plan_revision, render_path=str(target)):
            raise mineru.MineruCancelled
    if paper.photos and not paper.render_path:
        prepare_photos(paper, revision=plan_revision)
    render, kind = render_source(paper)
    if not paper.pages:
        if not _set_if_plan_current(paper, plan_revision, pages=imaging.page_sizes(render, kind)):
            raise mineru.MineruCancelled
    chunked = kind == "pdf" and (
        import_planning.pdf_requires_chunks(len(paper.pages), paper.material_type, MAX_PDF_PAGES)
        or paper.import_chunks.exists()
    )
    archive: Path | None = None
    if chunked:
        blocks = _chunk_blocks(paper, render, revision=plan_revision)
    else:
        archive = Path(paper.zip_path) if paper.zip_path else folder / "mineru_result.zip"

        def heartbeat() -> None:
            _paper_heartbeat(paper.pk, revision=plan_revision)

        # What MinerU says it is doing, for the page (1.10.6).
        state_file = folder / mineru.MINERU_STATE_FILE
        # 重新解析 from the page: stop waiting for this MinerU task, upload again (1.10.7).
        restart_file = folder / mineru.RESTART_FILE
        # 停止处理 from the page: give up on MinerU so the paper can be deleted (1.10.8).
        cancel_file = folder / mineru.CANCEL_FILE

        def on_state(info: dict) -> None:
            if _run_current(paper.pk, plan_revision):
                mineru.record_state(state_file, info)

        def cancel() -> bool:
            return cancel_file.exists() or not _run_current(paper.pk, plan_revision)

        run_folder = folder / f".parse-{plan_revision}-{uuid.uuid4().hex}"
        download = run_folder / "mineru_result.zip"

        def extract() -> None:
            _check_run(paper.pk, plan_revision)
            restart_file.unlink(missing_ok=True)
            while True:
                try:
                    _check_run(paper.pk, plan_revision)
                    run_folder.mkdir(parents=True, exist_ok=True)
                    request_extract_file_from_pool(
                        render,
                        download,
                        len(paper.pages),
                        heartbeat=heartbeat,
                        on_state=on_state,
                        restart=restart_file.exists,
                        cancel=cancel,
                    )
                    _check_run(paper.pk, plan_revision)
                    # Validate before promoting this run's cache. Old responses
                    # never share a .part or replace a retry's valid ZIP.
                    load_blocks(download, len(paper.pages))
                    with transaction.atomic():
                        current = Paper.objects.select_for_update().filter(pk=paper.pk).first()
                        if current is None or int((current.processing_plan or {}).get("revision", 0)) != plan_revision:
                            raise mineru.MineruCancelled
                        download.replace(archive)
                        if _preserve_continued_cards(current) and current.photos:
                            # A new upload reads the current render's order. The
                            # old photos.mineru_order belongs to an earlier ZIP;
                            # keep those original photo records unchanged.
                            updated_plan = deepcopy(current.processing_plan)
                            updated_plan["continue_photo_archive"] = {
                                "sha256": _file_sha256(archive),
                                "order": list(current.photos.get("order") or []),
                            }
                            current.processing_plan = updated_plan
                            current.save(update_fields=["processing_plan", "updated_at"])
                            paper.processing_plan = updated_plan
                    return
                except mineru.MineruRestart:
                    _check_run(paper.pk, plan_revision)
                    restart_file.unlink(missing_ok=True)
                    logger.info("paper %s sent to MinerU again on request", paper.pk)

        try:
            if not archive.is_file():
                extract()
            try:
                blocks = load_blocks(archive, len(paper.pages))
            except MineruError:
                # Only remove the per-paper cache we own. A failed/oversized download used
                # to leave a file behind, causing every retry to reopen the same bad ZIP.
                owned_archive = archive.name == "mineru_result.zip" and archive.parent.resolve() == folder.resolve()
                if not owned_archive:
                    raise
                archive.unlink(missing_ok=True)
                extract()
                blocks = load_blocks(archive, len(paper.pages))
        finally:
            if _run_current(paper.pk, plan_revision):
                state_file.unlink(missing_ok=True)
                restart_file.unlink(missing_ok=True)
                cancel_file.unlink(missing_ok=True)
            if run_folder.exists():
                shutil.rmtree(run_folder, ignore_errors=True)
    _check_run(paper.pk, plan_revision)
    if paper.photos:
        preserve_order = _preserve_continued_cards(paper) and bool(_continued_existing_ids(paper))
        parsed_order = None
        saved_archive = (paper.processing_plan or {}).get("continue_photo_archive") or {}
        if preserve_order and archive is None:
            # Chunked results are mapped from slices of the current render;
            # applying an older whole-document ZIP's order would move them twice.
            parsed_order = list(paper.photos.get("order") or [])
        elif (
            archive is not None and saved_archive.get("sha256") and saved_archive.get("sha256") == _file_sha256(archive)
        ):
            parsed_order = saved_archive.get("order")
        if preserve_order or parsed_order is not None:
            blocks = arrange_photo_pages(paper, blocks, preserve_order=preserve_order, parsed_order=parsed_order)
        else:
            blocks = arrange_photo_pages(paper, blocks)
        paper.refresh_from_db(fields=["photos", "pages", "structure", "updated_at"])
    structure, needs_confirmation = _plan_structure(paper, blocks)
    with transaction.atomic():
        current = Paper.objects.select_for_update().filter(pk=paper.pk).first()
        if current is None or int((current.processing_plan or {}).get("revision", 0)) != plan_revision:
            return  # A person transferred this task while cloud parsing ran.
        paper.blocks.all().delete()
        # Only persist the columns the Block model owns.  MinerU adds fields
        # (for example an image's ``img_caption``) that are useful while the
        # blocks are in memory but have no column here; passing one through
        # used to abort the whole parse after a successful download.
        fields = ("seq", "type", "page_idx", "bbox", "text", "html")
        Block.objects.bulk_create(
            [Block(paper=paper, **{key: block[key] for key in fields if key in block}) for block in blocks],
            batch_size=300,
        )

        # 录题助手可能已经先用看图模型的估算框生成了题卡；MinerU 块落库后
        # 把未通过题卡的图框换成检测框（渐进式刷新，不动已通过/已入库）。
        def _refresh_agent_figures(pk=paper.pk):
            from . import intake_agent

            try:
                fresh = Paper.objects.get(pk=pk)
            except Paper.DoesNotExist:
                return
            intake_agent.align_existing_figures(fresh)

        transaction.on_commit(_refresh_agent_figures)
        # 云端读出内容之后，页面的“手工/云端”标记要按真实结果翻过来，否则
        # 下一步切题会把这一轮刚读出来的题整批当成手工页跳过。
        plan = deepcopy(current.processing_plan or {})
        plan["pages"] = _cloud_page_modes(plan, blocks, len(paper.pages))
        scan_only = bool(plan.get("scan_only"))
        if scan_only:
            # scan_only 模式仅保留 MinerU 版面块与建议分组，不进入 NEEDS_GROUPING 或自动切题，
            # 让外部助手可以立即读取 blocks / pages 并自行决策切题。
            structure = dict(structure or {})
            structure["scan_only"] = True
            structure["needs_confirmation"] = False
        _set(
            paper,
            processing_plan=plan,
            zip_path=str(archive) if archive is not None else "",
            structure=structure,
            status=(
                Paper.Status.READY
                if scan_only
                else (Paper.Status.NEEDS_GROUPING if needs_confirmation else Paper.Status.SEGMENTING)
            ),
            progress=paper.questions.count() if scan_only else 0,
            total=paper.questions.count() if scan_only else 0,
        )
        if scan_only:
            _ensure_question_groups(paper)


# ---------------------------------------------------------------- 1½. 手机照片：合成、排页序

PAGE_NOTE = "页序："


def prepare_photos(paper: Paper, *, revision: int | None = None, render_target: Path | None = None) -> None:
    """照片：拉正、扫描件效果，按初步顺序（拍摄时间/文件名）合成 PDF，交给 MinerU。"""
    folder = paper_dir(paper)
    info = dict(paper.photos)
    info["notes"] = photos.prepare_pages(folder, info)
    target = render_target if render_target is not None else folder / "pages.pdf"
    photos.build_pdf(folder, info, target)
    info["mineru_order"] = list(info["order"])
    fields = {"photos": info, "render_path": str(target), "pages": imaging.page_sizes(target, "pdf")}
    if revision is None:
        _set(paper, **fields)
    elif not _set_if_plan_current(paper, revision, **fields):
        raise mineru.MineruCancelled


def _page_note(info: dict, ranges: dict[int, tuple | None] | None, prefix: str) -> str:
    names = [info["files"][index]["name"] for index in info["order"]]
    parts = []
    for page, name in enumerate(names):
        span = (ranges or {}).get(page)
        if span:
            label = f"第 {span[0]} 题" if span[0] == span[1] else f"第 {span[0]}–{span[1]} 题"
            parts.append(f"第 {page + 1} 页 {name}（{label}）")
        else:
            parts.append(f"第 {page + 1} 页 {name}")
    return f"{PAGE_NOTE}{prefix}" + "；".join(parts) + "。"


def _store_ranges(info: dict, ranges: dict[int, tuple | None]) -> None:
    """每张照片上的题号范围跟着照片走（按照片编号存），调整页序时网页上能看到每页是第几题到第几题。"""
    info["ranges"] = {str(info["order"][page]): list(span) if span else None for page, span in ranges.items()}


def arrange_photo_pages(
    paper: Paper, blocks: list[dict], *, preserve_order: bool = False, parsed_order: list[int] | None = None
) -> list[dict]:
    """MinerU 读完后、切题之前：按卷面题号把照片排成正确的页序。

    blocks 的页码是交给 MinerU 时的页序；返回按最终页序改好页码的 blocks。
    """
    info = dict(paper.photos)
    current = info["order"]
    parsed = parsed_order if parsed_order is not None else info.get("mineru_order") or current
    position = {file_index: page for page, file_index in enumerate(current)}
    blocks = [photos.remap_page({page: position[index] for page, index in enumerate(parsed)}, b) for b in blocks]
    if preserve_order:
        # Existing card coordinates refer to these exact pages. Continuing AI
        # cutting may locate missing cards, but cannot reorder/rewrite originals
        # or even replace the human's saved photo metadata.
        return blocks
    if len(current) < 2:
        return blocks
    ranges = photos.page_ranges(paper.pages, blocks)
    notes = [note for note in info.get("notes", []) if not note.startswith(PAGE_NOTE)]
    if info.get("manual"):
        info["notes"] = [_page_note(info, ranges, "已手动调整。"), *notes]
        _store_ranges(info, ranges)
        _set(paper, photos=info)
        return blocks
    order, check = photos.arrange(ranges, list(range(len(current))))
    info["check"] = check
    if order != list(range(len(current))):
        mapping = {old: new for new, old in enumerate(order)}
        blocks = [photos.remap_page(mapping, b) for b in blocks]
        ranges = {mapping[page]: span for page, span in ranges.items()}
        info["order"] = [current[page] for page in order]
        photos.build_pdf(paper_dir(paper), info, Path(paper.render_path))
        clear_page_cache(paper)
        paper.pages = imaging.page_sizes(Path(paper.render_path), "pdf")
        basis = info.get("basis", "选择顺序")
        prefix = f"已按卷面题号排好（和{basis}不同）。" if not check else "请确认。"
    else:
        prefix = "按卷面题号核对无误。" if not check else "请确认。"
    info["notes"] = [_page_note(info, ranges, prefix), *notes]
    _store_ranges(info, ranges)
    _set(paper, photos=info, pages=paper.pages)
    return blocks


def reorder_photo_pages(paper: Paper, order: list[int]) -> None:
    """人工调整页序：order 是当前页码的新排列。改好页面、内容块和题卡里的页码，然后重新切题。"""
    mapping = {old: new for new, old in enumerate(order)}
    info = dict(paper.photos)
    info["order"] = [info["order"][page] for page in order]
    info["manual"] = True
    info["check"] = ""
    photos.build_pdf(paper_dir(paper), info, Path(paper.render_path))
    clear_page_cache(paper)
    blocks = _block_dicts(paper)
    # Block.seq is the stable content order used to divide two numbering scopes
    # that share a page. Once whole pages move, the old global seq order is no
    # longer the new reading order, so rebuild it while preserving order inside
    # each page. Otherwise a reverse page move can create seq_end=-1 and drop a
    # complete scope after structure confirmation.
    ordered_blocks = sorted(blocks, key=lambda block: (mapping[block["page_idx"]], block["seq"]))
    seq_mapping = {block["seq"]: sequence for sequence, block in enumerate(ordered_blocks)}
    remapped_blocks = [{**photos.remap_page(mapping, block), "seq": seq_mapping[block["seq"]]} for block in blocks]
    new_pages = imaging.page_sizes(Path(paper.render_path), "pdf")
    ranges = photos.page_ranges(new_pages, remapped_blocks)
    info["notes"] = [
        _page_note(info, ranges, "已手动调整。"),
        *[note for note in info.get("notes", []) if not note.startswith(PAGE_NOTE)],
    ]
    _store_ranges(info, ranges)
    with transaction.atomic():
        from . import figure_jobs
        from .question_layout import invalidate_page_epoch

        invalidate_page_epoch(paper)
        figure_jobs.cancel_for_paper(paper.pk, reason="照片页序已调整")
        changed = list(paper.blocks.all())
        # Two-phase renumbering avoids a transient collision on the
        # (paper, seq) unique constraint when seq values exchange places.
        if changed:
            offset = max(block.seq for block in changed) + len(changed) + 1
            paper.blocks.update(seq=F("seq") + offset)
        for block in changed:
            old_seq = block.seq
            block.page_idx = mapping[block.page_idx]
            block.seq = seq_mapping[old_seq]
        Block.objects.bulk_update(changed, ["page_idx", "seq"], batch_size=300)
        for question in Question.all_objects.filter(paper=paper):
            for field in ("regions", "regions_auto", "figures", "figure_candidates"):
                remapped = [photos.remap_page(mapping, item) for item in getattr(question, field)]
                if field == "figure_candidates":
                    remapped = [
                        {**item, **({"seq": seq_mapping[item["seq"]]} if item.get("seq") in seq_mapping else {})}
                        for item in remapped
                    ]
                setattr(question, field, remapped)
            if not any(figure.get("source") == "manual" for figure in question.figures):
                question.figure_review = {}
            _invalidate_approval(question)
            question.content_revision += 1
            question.ocr_suggestion = {}
            question.ocr_pending = False
            question.reread_requested = False
            question.save(
                update_fields=[
                    "regions",
                    "regions_auto",
                    "figures",
                    "figure_candidates",
                    "figure_review",
                    "approved",
                    "approved_at",
                    "approved_content_hash",
                    "content_revision",
                    "ocr_suggestion",
                    "ocr_pending",
                    "reread_requested",
                    "updated_at",
                ]
            )
        # Question groups are source scopes, so their page membership must move
        # with the pages just like blocks and cards.  Leaving this stale can put a
        # chapter's cards under another chapter after a cross-group reorder.
        for group in paper.question_groups.select_for_update():
            metadata = dict(group.metadata or {})
            old_pages = metadata.get("pages")
            if not isinstance(old_pages, list):
                old_pages = list(range((group.page_start or 1) - 1, group.page_end or len(paper.pages)))
            old_pages = [page for page in old_pages if type(page) is int and page in mapping]
            new_group_pages = sorted({mapping[page] for page in old_pages if page in mapping})
            if not new_group_pages:
                continue
            source_pages = metadata.get("source_pages")
            if isinstance(source_pages, list) and len(source_pages) == len(old_pages):
                source_by_old_page = dict(zip(old_pages, source_pages))
                metadata["source_pages"] = [
                    source_by_old_page[old_page] for old_page in sorted(old_pages, key=lambda p: mapping[p])
                ]
            for key in ("seq_start", "seq_end"):
                old_seq = metadata.get(key)
                if type(old_seq) is int and old_seq in seq_mapping:
                    metadata[key] = seq_mapping[old_seq]
                elif key in metadata:
                    metadata.pop(key, None)
            metadata["pages"] = new_group_pages
            group.metadata = metadata
            group.page_start = min(new_group_pages) + 1
            group.page_end = max(new_group_pages) + 1
            group.save(update_fields=["metadata", "page_start", "page_end", "updated_at"])
        # Re-evaluate the conflict after the human page-order change. A reorder
        # must not silently bypass the safeguard that prevented two exams from
        # being merged in the first place.
        paper.pages = new_pages
        if (paper.processing_plan or {}).get("mode") in {"manual", "native"}:
            plan = deepcopy(paper.processing_plan)
            plan["revision"] = int(plan.get("revision", 0)) + 1
            plan["pages"] = [{**item, "page_idx": mapping[item["page_idx"]]} for item in plan.get("pages", [])]
            _set(paper, photos=info, pages=new_pages, processing_plan=plan, status=Paper.Status.READY, error="")
            return
        structure_before = dict(paper.structure or {})
        for key in ("confirmed", "confirmed_at", "confirmed_groups", "confirmed_scopes"):
            structure_before.pop(key, None)
        source_pages = structure_before.get("source_pages")
        if isinstance(source_pages, list) and len(source_pages) == len(order):
            structure_before["source_pages"] = [source_pages[old_page] for old_page in order]
        paper.structure = structure_before
        structure, needs_confirmation = _plan_structure(paper, remapped_blocks)
        scan_only = bool((paper.processing_plan or {}).get("scan_only"))
        if scan_only:
            structure = dict(structure or {})
            structure["scan_only"] = True
            structure["needs_confirmation"] = False
        _set(
            paper,
            photos=info,
            pages=new_pages,
            structure=structure,
            status=(
                Paper.Status.READY
                if scan_only
                else (Paper.Status.NEEDS_GROUPING if needs_confirmation else Paper.Status.SEGMENTING)
            ),
            error="",
        )
        if scan_only:
            _ensure_question_groups(paper)


# ---------------------------------------------------------------- 2. 切题


def _block_dicts(paper: Paper) -> list[dict]:
    return [
        {"seq": b.seq, "type": b.type, "page_idx": b.page_idx, "bbox": b.bbox, "text": b.text}
        for b in paper.blocks.all()
    ]


def _segmentation_block_dicts(paper: Paper) -> list[dict]:
    """Blocks for resegmentation: the DB first, then the cached MinerU archive.

    Vision-direct papers keep ``mineru_result.zip`` but no Block rows.  Reading
    code must not silently start using that archive (it changes witness/figure
    work), but resegmentation explicitly needs it.
    """
    return _block_dicts(paper) or _cached_mineru_blocks(paper) or []


def has_mineru_source(paper: Paper) -> bool:
    """Whether segmentation can use MinerU blocks, from the DB or the cache."""
    return paper.blocks.exists() or _cached_mineru_blocks(paper) is not None


def _snap_to_gap(image: Image.Image, row: int, band_height: float) -> int:
    """把 AI 给出的横带位置吸附到附近最空的一行（两行字之间的空隙）。"""
    gray = image.convert("L")
    top = max(0, int(row - band_height))
    bottom = min(image.height - 1, int(row + band_height * 0.5))
    if bottom <= top:
        return row
    strip = gray.crop((0, top, image.width, bottom + 1)).resize((max(1, image.width // 4), bottom - top + 1))
    pixels = strip.load()
    if pixels is None:
        return row
    best_row, best_ink = row, None
    for y in range(strip.height):
        ink = sum(1 for x in range(strip.width) if isinstance(val := pixels[x, y], (int, float)) and val < 150)
        # 同样空时取更靠近题号的一行
        if best_ink is None or ink < best_ink or (ink == best_ink and abs(top + y - row) < abs(best_row - row)):
            best_row, best_ink = top + y, ink
    return best_row


_OPTION_LINE = re.compile(r"^\s*[A-HＡ-Ｈ]\s*[.．、:：]")
LOCATE_SNAP_RANGE = 30.0  # 页面坐标：定位结果向下吸附到题干行的最大距离


def _snap_located_start(blocks: list[dict] | None, layout, page_idx: int, col: int, y: float) -> float:
    """Move an AI-located start onto the first stem line at or just below it.

    The band the model names is coarse.  Landing inside the previous
    question's option lines (“A. S  B. S/2 …”) used to cut those options off
    the previous card.  Only MinerU text lines that do not start with an
    option label, within a short distance, are used; otherwise ``y`` stays.
    """
    if not blocks:
        return y
    splits = layout.splits.get(page_idx, [])
    below = []
    for block in blocks:
        bbox = block.get("bbox")
        if not bbox or int(block.get("page_idx", -1)) != page_idx or block.get("type") not in {"text", "title"}:
            continue
        if segment.column_of(splits, (bbox[0] + bbox[2]) / 2) != col:
            continue
        if y - 12 <= bbox[1] <= y + LOCATE_SNAP_RANGE:
            below.append((bbox[1], str(block.get("text") or "")))
    below.sort()
    if not below or not _OPTION_LINE.match(below[0][1]):
        return y  # already on (or just above) a non-option line
    stem = next((top for top, text in below if not _OPTION_LINE.match(text)), None)
    return stem if stem is not None else y


FIRST_LINE_HEIGHT = 20.0


def _inside_previous_opening(
    blocks: list[dict] | None, previous: segment.Start, page_idx: int, col: int, y: float
) -> bool:
    """A located number cannot sit on the previous question's own first line."""
    if page_idx != previous.page or col != previous.col or y < previous.y:
        return False
    # Only the first printed line: MinerU sometimes merges the next question
    # into the previous paragraph, and a number further down that block is real.
    opening = next(
        (
            block
            for block in blocks or []
            if previous.seq is not None and block.get("seq") == previous.seq and block.get("bbox")
        ),
        None,
    )
    bottom = previous.y + FIRST_LINE_HEIGHT
    if opening:
        bottom = min(bottom, float(opening["bbox"][3]))
    return y < bottom - 2


def _located_before_previous(previous: segment.Start, page_idx: int, col: int, y: float) -> bool:
    """A located number that lands before the previous question's own start.

    ``_inside_previous_opening`` gives up the moment ``y < previous.y``: it only
    guards the previous question's first printed line.  Question numbers run
    upward, so the start of question N always follows the start of question N-1
    — a location in front of it is a misread, not a position (口镇第 5 题: the AI
    put it at y660 on the left column while question 4 starts at y687).  Accepting
    it forces question 4's range to spill into the next column and swallow
    question 5 whole, with question 5's own text ending up inside question 4's
    screenshot.  Rejecting it hands the case to ``unresolved``, whose note on the
    swallowing card is exactly what that failure needs.
    """
    return (page_idx, col, y) <= previous.key()


MERGED_QUESTION_FLAG_PREFIX = "这张卡里可能还有第 "


def merged_question_flag(number: int) -> str:
    return f"{MERGED_QUESTION_FLAG_PREFIX}{number} 题（没找到它的题号），请点“调整范围”把它分出来"


def _flag_uncarded_tail(items: list[dict], blocks: list[dict]) -> None:
    """最后一题之后还有成段文字没进任何题卡时，在最后一题上留一条待办。

    题号在末尾没被 MinerU 读出来时，``missing_numbers`` 没有“下一题”可比，
    补不到这几道题；切题不能悄悄把半页内容留在卡外。这里只标一条提醒，
    不凭空生成题卡，也不猜题号。
    """
    if not items or not blocks:
        return
    anchors = [item.get("source_anchor_seq") for item in items]
    numbered = [(anchor, item) for anchor, item in zip(anchors, items) if type(anchor) is int]
    if not numbered:
        return
    last_seq, last_item = max(numbered, key=lambda pair: pair[0])
    regions = last_item.get("regions") or []
    if not regions:
        return
    tail = [
        block
        for block in blocks
        if type(block.get("seq")) is int
        and block["seq"] > last_seq
        and block.get("type") not in segment.NON_CONTENT | segment.FIGURE_TYPES
        and not segment.HEADING_RE.match(str(block.get("text") or "").strip())
        and not segment.instruction_like(str(block.get("text") or ""))
        and len(str(block.get("text") or "").strip()) >= 8
        and block.get("bbox")
    ]
    if any(not segment.center_in_regions(int(block["page_idx"]), block["bbox"], regions) for block in tail):
        flags = list(last_item.get("segmentation_flags") or [])
        if FLAG_TAIL_TEXT_REMAINS not in flags:
            last_item["segmentation_flags"] = [*flags, FLAG_TAIL_TEXT_REMAINS]


def locate_missing(
    paper: Paper,
    layout,
    starts: list[segment.Start],
    store: PageStore | ReadOnlyPageStore,
    blocks: list[dict] | None = None,
    unresolved: list[tuple[int, int]] | None = None,
) -> list[str]:
    """MinerU 漏掉的题号：把前一题到后一题之间的原卷交给 AI，只问"第 N 题的题号在第几格"。

    A number still not found is added to ``unresolved`` as (number, previous
    number), so the card that swallowed it can say so itself: the note on
    the paper alone was easy to miss (口镇第 4 题 silently carried 第 5 题).
    """
    notes = []
    engine = readers.primary_engine()
    unresolved = unresolved if unresolved is not None else []
    for number, previous in segment.missing_numbers(starts):
        ordered = sorted(starts, key=segment.Start.key)
        following = next((s for s in ordered if s.key() > previous.key() and s.number > number), None)
        regions = segment.region_regions_between(layout, previous, following)
        if engine is None or not regions:
            notes.append(f"没有找到第 {number} 题的印刷题号，它可能和第 {previous.number} 题在同一张卡里。")
            unresolved.append((number, previous.number))
            continue
        try:
            image, placed = imaging.stack_regions(regions, store.load)
            bands = max(12, min(40, image.height // 45))
            ruled, bands = imaging.add_ruler(image, bands)
            url = imaging.jpeg_data_url(ruled, long_side=2200)
            band = readers.locate_band(engine, url, number)
            if not band or not 1 <= band <= bands:
                # The same question found the number on one run and not the
                # next (口镇第 5 题); one more look is cheap next to a merged card.
                band = readers.locate_band(engine, url, number)
        except readers.ReaderError as error:
            notes.append(f"定位第 {number} 题失败（{error}），它暂时和第 {previous.number} 题在同一张卡里。")
            unresolved.append((number, previous.number))
            continue
        if not band or not 1 <= band <= bands:
            notes.append(f"AI 没有找到第 {number} 题的题号，它可能和第 {previous.number} 题在同一张卡里。")
            unresolved.append((number, previous.number))
            continue
        band_height = image.height / bands
        row = _snap_to_gap(image, int((band - 1) * band_height), band_height)
        position = imaging.band_to_page(placed, 1 + row / band_height, bands, image.height)
        if position is None:
            continue
        page_idx, y = position
        region = next((r for r in placed if r["page_idx"] == page_idx and r["bbox"][1] <= y <= r["bbox"][3] + 1), None)
        if region is None:
            continue
        x = region["bbox"][0] + 5
        col = segment.column_of(layout.splits.get(page_idx, []), x + 1)
        if _located_before_previous(previous, page_idx, col, y):
            # 口镇第 5 题：题号被红笔批干扰，MinerU 没读出来，AI 把它定位到左栏 y660——
            # 比第 4 题的起点 y687 还靠前。起点一倒退，第 4 题的范围就被迫跨栏，把右栏
            # 顶部的真第 5 题整块吃掉（那道题的题干会混进第 4 题的原图截图），同时留下
            # 一张题干只有 [?] 的空壳。题号递增时第 N 题总在第 N-1 题之后，定位到它前面
            # 就是定位错了：退回 unresolved，让上一题自己说「可能吞了它」——那条通路本来
            # 就是为这件事准备的，只是以前错位定位会绕过所有警告分支直接当成成功。
            notes.append(
                f"AI 给出的第 {number} 题位置比第 {previous.number} 题的起点还靠前，没有采用；"
                f"它可能和第 {previous.number} 题在同一张卡里。"
            )
            unresolved.append((number, previous.number))
            continue
        if _inside_previous_opening(blocks, previous, page_idx, col, y):
            notes.append(
                f"AI 给出的第 {number} 题位置落在第 {previous.number} 题的第一行，没有采用；"
                f"它暂时和第 {previous.number} 题在同一张卡里。"
            )
            unresolved.append((number, previous.number))
            continue
        snapped = _snap_located_start(blocks, layout, page_idx, col, y)
        # y 是题号上方的空隙：前一题到此为止，本题从这里（再往上留一点）开始。
        starts.append(
            segment.Start(
                number=number,
                page=page_idx,
                x=x,
                y=(snapped if snapped != y else y + segment.END_GAP),
                seq=None,
                source="located",
                col=col,
            )
        )
        notes.append(f"第 {number} 题的题号 MinerU 没读出来，已由 AI 在原卷上定位。")
    return notes


# 「如图」却没有配图的题：配图印在题目文字正上方，整张落在上一题的纵向地盘里，
# 于是上一张卡把它认领走了，本题只剩一句「如图」。产品自己的配图策略本来会把这种
# 卡判成 blocked_missing 拦下来等人补图，这里在切题之后把那张被认领错的图改回本题。
# 纯几何判定，不额外调用模型：改回来的图照样走读题的候选图标注和判定那条老路。
#
# 两种形状：
#   1. 图整个落在本题上边缘之上、离得不远 —— 它是被上一题的范围盖住的；
#   2. 图的上端落在本题的文字带里、垂到范围之外（教材例 1 的图 1-29）——
#      图心因此落在裁剪范围外，从来没被认领过。
# 距离带不能放宽。放到 180 试过：多救回 0 张，却让 lingxing 第 13/14 题盯上了
# **第 3 题**的图（中间隔着好几题）。60 刚好把它们挡在外面。
FIGURE_RECLAIM_BAND = 60.0
FIGURE_OVERHANG = 150.0
# 两张图底边差多少以内就算「齐平」。齐平又横向不重叠 = 并排印在同一排，几何上
# 分不出哪张是本题的。叠着放的两张图底边必然差一截，不受这个限制（教材例 1 那条
# 正是靠这一点才敢「近的赢」：行程图底边 305、折正方形 308，差 3）。
FIGURE_RECLAIM_TIE = 2.0


def reclaim_stranded_figures(items: list[dict], blocks: list[dict]) -> list[str]:
    """把「被上一张卡认领走、本题又确实缺图」的那张图改回本题。"""
    notes: list[str] = []
    visuals = [b for b in blocks or [] if b.get("bbox") and b.get("type") in segment.FIGURE_TYPES]
    by_seq = {b["seq"]: b for b in visuals if isinstance(b.get("seq"), int)}

    def owns_inside(item: dict) -> bool:
        """本题范围之内是否已经有一张图。"""
        for candidate in item.get("figure_candidates") or []:
            block = by_seq.get(candidate.get("seq"))
            if block is not None and segment.center_in_regions(
                int(block["page_idx"]), block["bbox"], item.get("regions") or []
            ):
                return True
        return False

    def holds(item: dict, sequence) -> bool:
        return any(c.get("seq") == sequence for c in item.get("figure_candidates") or [])

    def side_by_side(first: dict, second: dict) -> bool:
        """两张图并排印在同一排——几何上分不出哪一张是本题的。

        判据是「底边齐平且横向不重叠」：叠着放的两张图底边必然一高一低，下面那张
        确实更靠近题目，「近的赢」照旧成立；只有同一排里的两张才分不出来。
        """
        left, right = first["bbox"], second["bbox"]
        return abs(float(left[3]) - float(right[3])) <= FIGURE_RECLAIM_TIE and (
            float(left[2]) <= float(right[0]) or float(right[2]) <= float(left[0])
        )

    for item in items:
        regions = item.get("regions") or []
        if not regions or owns_inside(item):
            # 本题范围里已经有图就不是这一类，别去动一张已经拿对的卡。
            continue
        cue_regions = [region for region in regions if has_figure_cue(segment._text_in_regions(blocks, [region]))]
        if not cue_regions:
            continue
        for region in cue_regions:
            page_idx = int(region["page_idx"])
            top = float(region["bbox"][1])
            stranded = [
                block
                for block in visuals
                if int(block["page_idx"]) == page_idx
                and float(block["bbox"][3]) <= top
                and top - float(block["bbox"][3]) <= FIGURE_RECLAIM_BAND
            ]
            if not stranded:
                continue
            nearest = sorted(stranded, key=lambda b: float(b["bbox"][3]), reverse=True)
            if len(nearest) > 1 and side_by_side(nearest[0], nearest[1]):
                # 并排印在两题之间的两张图，谁是本题的靠几何分不出来，这时候抢一张
                # 就等于把一道本来正确的题改坏：胜利初二第 15、16 题，月牙图和公路图
                # 并排印在两题之间，抢过去正好抢反——第 15 题拿到了公路图，第 16 题
                # 拿到了月牙图，而且一路绿灯不报错。补图之前第 15 题两张候选框都在，
                # 识读已经判对了（公路图不是它的），所以这里不动才是对的：分不出来的
                # 那道题照旧标「题干说有图，但还没有配图」等人补。
                continue
            block = nearest[0]
            sequence = block.get("seq")
            if sequence is None:
                continue
            holder = next((other for other in items if other is not item and holds(other, sequence)), None)
            if holder is not None and len(holder.get("figure_candidates") or []) <= 1:
                # 上一张卡可能就靠这一张图。别的题还指着图的时候不抢。
                continue
            if holder is not None:
                holder["figure_candidates"] = [c for c in holder["figure_candidates"] if c.get("seq") != sequence]
            entry = {"seq": sequence, "page_idx": page_idx, "bbox": list(block["bbox"]), "recovered_input": True}
            item["figure_candidates"] = [*(item.get("figure_candidates") or []), entry]
            item["regions"] = [*regions, {"page_idx": page_idx, "bbox": list(block["bbox"])}]
            regions = item["regions"]
            notes.append(
                f"第 {item.get('number')} 题说「如图」，但它的配图印在题目上方、被"
                f"第 {holder.get('number') if holder else '上一'} 题的范围盖住了；"
                f"已把这张图改回本题。"
            )
            break
        # 第二种形状：图从本题的文字带里开始、垂到范围之外。这种图谁的图心都不在，
        # 所以谁都没认领它（图心若落在别的卡里，那就是别的卡的图，不碰）。
        for region in cue_regions:
            page_idx = int(region["page_idx"])
            top, bottom = float(region["bbox"][1]), float(region["bbox"][3])
            hanging = [
                block
                for block in visuals
                if int(block["page_idx"]) == page_idx
                and top <= float(block["bbox"][1]) <= bottom
                and float(block["bbox"][3]) - bottom <= FIGURE_OVERHANG
                and not holds(item, block.get("seq"))
                and not any(other is not item and holds(other, block.get("seq")) for other in items)
                # 图心若落在别的卡的范围内，那是那道卡的图：起点碰巧压在本卡的
                # 文字带里而已，不碰。
                and not any(
                    other is not item and segment.center_in_regions(page_idx, block["bbox"], other.get("regions") or [])
                    for other in items
                )
            ]
            if not hanging:
                continue
            block = min(hanging, key=lambda b: abs((float(b["bbox"][1]) + float(b["bbox"][3])) / 2 - bottom))
            entry = {
                "seq": block.get("seq"),
                "page_idx": page_idx,
                "bbox": list(block["bbox"]),
                "recovered_input": True,
            }
            item["figure_candidates"] = [*(item.get("figure_candidates") or []), entry]
            item["regions"] = [*regions, {"page_idx": page_idx, "bbox": list(block["bbox"])}]
            regions = item["regions"]
            notes.append(
                f"第 {item.get('number')} 题说「如图」，但它的配图有一半垂在题目范围之外，"
                f"没有被任何一张卡认领；已把这张图接回本题。"
            )
            break
    return notes


# The one cut failure that is still reported, and the sentence every place that
# has to recognise it starts with.  “The automatic cut produced no questions”
# counts the cards that exist; it never compares them against a number the paper
# claims to have.
CUT_PRODUCED_NOTHING = "自动切题没有切出"


def _fail_when_nothing_was_cut(paper: Paper, revision: int, *, reason: str = "") -> bool:
    """A paper that produced no card at all has failed, and says why.

    This is a count of the cards that exist, not a comparison against anything
    the paper claims: “0 张题卡” is a fact the teacher can act on.  The earlier
    reconciliation also compared against the question numbers printed on the
    sheet, and a 答案/解析 section at the back prints “33.” “51.” too — nothing
    in the text layer says which lines are questions, so that comparison named
    missing questions that were never missing.  A false alarm costs the teacher
    their trust in every other honest label on the page, so it is gone.

    Only while the run is still the current one: a teacher who has already
    switched to manual must not have a later worker overwrite the paper.
    """
    if paper.questions.exists():
        return False
    message = reason or f"{CUT_PRODUCED_NOTHING}任何题目。"
    with transaction.atomic():
        current = Paper.objects.select_for_update().filter(pk=paper.pk).first()
        if current is None or int((current.processing_plan or {}).get("revision", 0)) != revision:
            return False
        if current.questions.exists():
            return False
        _set(current, status=Paper.Status.FAILED, error=message[:500])
        current.save(update_fields=["status", "error", "updated_at"])
    paper.status, paper.error = Paper.Status.FAILED, message[:500]
    return True


def _normalise_source_kind(item: dict) -> str:
    raw = item.get("source_kind") or (item.get("start") or {}).get("source_kind")
    if (item.get("start") or {}).get("source") == "manual":
        return str(Question.SourceKind.MANUAL)
    if raw in {
        Question.SourceKind.EXAMPLE,
        Question.SourceKind.EXERCISE,
        Question.SourceKind.MANUAL,
        Question.SourceKind.UNKNOWN,
    }:
        return str(raw)
    # The generic exam path calls ordinary starts ``question``; the persisted
    # schema deliberately uses ``unknown`` so future classifiers can improve it
    # without pretending an inference was certain.
    return str(Question.SourceKind.UNKNOWN)


def _source_anchor(item: dict) -> int | None:
    value = item.get("source_anchor_seq")
    if value is None:
        value = (item.get("start") or {}).get("source_anchor_seq")
    return value if type(value) is int and value >= 0 else None


SNAP_TOLERANCE = 12.0


def _snap_only_change(old: list[dict] | None, new: list[dict] | None) -> bool:
    """Whether two crops differ only by the few units cuts.snap_cuts moves an edge.

    1.10.1 started moving cuts off ink.  Re-segmenting a paper read by an
    older version must not take an approved or hand-checked card back to
    yellow for that alone.
    """
    if not old or not new or len(old) != len(new):
        return False
    for before, after in zip(old, new):
        if before.get("page_idx") != after.get("page_idx"):
            return False
        a, b = before.get("bbox") or [], after.get("bbox") or []
        if len(a) != 4 or len(b) != 4:
            return False
        if (
            abs(a[0] - b[0]) > 1
            or abs(a[2] - b[2]) > 1
            or abs(a[1] - b[1]) > SNAP_TOLERANCE
            or abs(a[3] - b[3]) > SNAP_TOLERANCE
        ):
            return False
    return True


def _keeps_protected_range(question: Question, regions: list[dict], blocks: list[dict]) -> bool:
    """A protected card whose new crop moved only by snapping keeps its old crop."""
    return bool(
        question.regions
        and _snap_only_change(question.regions, regions)
        and segment.text_blocks_in(blocks, question.regions) == segment.text_blocks_in(blocks, regions)
        and _question_range_is_human_protected(question)
    )


def _question_range_is_human_protected(question: Question) -> bool:
    """Whether automatic re-segmentation may replace the text/source crop.

    Figure confirmation is deliberately not a range edit.  A human can select
    a picture or confirm no picture without freezing an unrelated, stale text
    crop forever.  Explicit source ranges, edited text, approvals and
    publications remain strict barriers.
    """

    return bool(
        question.start_source == "manual"
        or question.source_kind == Question.SourceKind.MANUAL
        # Legacy fixtures and migrated cards can have an empty regions_auto even
        # though their visible range was produced automatically.  Only a
        # non-empty automatic baseline can prove that a user moved the range.
        or (question.regions_auto and question.regions != question.regions_auto)
        or question.edited
        or question.text_source == "human"
        or question.approved
        or question.publications.exists()
    )


def _question_is_human_protected(question: Question) -> bool:
    """Broader protection used when a whole card would leave the source set."""

    review = question.figure_review if isinstance(question.figure_review, dict) else {}
    return bool(
        _question_range_is_human_protected(question)
        or any(isinstance(figure, dict) and figure.get("source") == "manual" for figure in (question.figures or []))
        or review.get("source") == "human"
    )


def _trim_example_solution_text(value: object) -> tuple[str, bool]:
    """Return the printed question text before an explicit solution label."""

    text = str(value or "")
    matches = list(_EXAMPLE_SOLUTION_TEXT_RE.finditer(text))
    if not matches:
        return text.strip(), False
    match = matches[0]
    # ``例 3 证明：……`` is a proof task, not an empty question followed by a
    # solution.  Readers omit the leading ``例 3`` and therefore the saved stem
    # can begin with ``证明：``; in a worked example the actual proof heading
    # appears a second time after the statements to prove.  Preserve the first
    # imperative label and cut at the second one.  With no second label there
    # is no text-only proof that anything should be removed.
    if not text[: match.start()].strip():
        if "证明" in match.group(0) and len(matches) > 1:
            match = matches[1]
        else:
            # Never turn a card into an empty string.  A leading answer label
            # with no preceding question is evidence of a bad source/read,
            # not proof that the entire saved card may be discarded locally.
            return text.strip(), False
    return text[: match.start()].rstrip(), True


def _saved_example_solution_text_present(question: Question) -> bool:
    values = [question.stem]
    values.extend(
        reading.get("stem", "")
        for reading in (question.read_a, question.read_b, question.read_c)
        if isinstance(reading, dict)
    )
    return any(_trim_example_solution_text(value)[1] for value in values)


def _strict_prefix_regions(old: list[dict], new: list[dict], *, tolerance: float = 4.0) -> bool:
    """Prove that ``new`` only removes the tail of an existing source crop."""

    if not old or not new or len(new) > len(old):
        return False
    shortened = len(new) < len(old)
    for index, fresh in enumerate(new):
        previous = old[index] if index < len(old) else {}
        if fresh.get("page_idx") != previous.get("page_idx"):
            return False
        fresh_box, old_box = fresh.get("bbox"), previous.get("bbox")
        if not (isinstance(fresh_box, list) and isinstance(old_box, list) and len(fresh_box) == len(old_box) == 4):
            return False
        try:
            if any(abs(float(fresh_box[pos]) - float(old_box[pos])) > tolerance for pos in (0, 1, 2)):
                return False
            if float(fresh_box[3]) > float(old_box[3]) + tolerance:
                return False
            shortened = shortened or float(fresh_box[3]) < float(old_box[3]) - tolerance
        except (TypeError, ValueError):
            return False
    return shortened


def _regions_contained_in(old: list[dict], new: list[dict], *, tolerance: float = 4.0) -> bool:
    """Prove every new crop is spatially contained by an existing crop."""

    if not old or not new:
        return False
    for fresh in new:
        bbox = fresh.get("bbox") if isinstance(fresh, dict) else None
        if not isinstance(bbox, list) or len(bbox) != 4:
            return False
        contained = False
        for previous in old:
            old_box = previous.get("bbox") if isinstance(previous, dict) else None
            if previous.get("page_idx") != fresh.get("page_idx") or not isinstance(old_box, list) or len(old_box) != 4:
                continue
            try:
                contained = (
                    float(old_box[0]) - tolerance <= float(bbox[0])
                    and float(old_box[1]) - tolerance <= float(bbox[1])
                    and float(old_box[2]) + tolerance >= float(bbox[2])
                    and float(old_box[3]) + tolerance >= float(bbox[3])
                )
            except (TypeError, ValueError):
                return False
            if contained:
                break
        if not contained:
            return False
    return True


def _solution_only_shortening(question: Question, item: dict, blocks: list[dict]) -> bool:
    """Whether an example can be shortened locally without another AI read."""

    metadata_raw = item.get("segmentation")
    metadata = metadata_raw if isinstance(metadata_raw, dict) else {}
    boundary_seq = metadata.get("solution_boundary_seq")
    if not (
        item.get("source_kind") == Question.SourceKind.EXAMPLE
        and question.source_kind == Question.SourceKind.EXAMPLE
        and metadata.get("solution_trimmed") is True
        and type(boundary_seq) is int
        and question.source_anchor_seq is not None
        and question.source_anchor_seq == item.get("source_anchor_seq")
        and question.state in {Question.State.GREEN, Question.State.YELLOW}
        and str(question.stem or "").strip()
    ):
        return False
    if question.regions == (item.get("regions") or []):
        old_candidate_keys = {
            key for candidate in (question.figure_candidates or []) if (key := candidate_key(candidate)) is not None
        }
        new_candidate_keys = {
            key for candidate in (item.get("figure_candidates") or []) if (key := candidate_key(candidate)) is not None
        }
        return _saved_example_solution_text_present(question) or old_candidate_keys != new_candidate_keys
    new_regions = item.get("regions") or []
    recovered_count = len(metadata.get("recovered_input_figure_seqs") or [])
    core_regions = new_regions[:-recovered_count] if recovered_count else new_regions
    # A previous version may already have removed the answer text but not yet
    # recovered a numbered input figure printed beside the solution.  Adding
    # only those explicitly marked image crops is the same deterministic fix.
    if recovered_count and question.regions == core_regions:
        return True
    if not (
        _strict_prefix_regions(question.regions, new_regions) or _regions_contained_in(question.regions, new_regions)
    ):
        return False
    old_blocks = segment.text_blocks_in(blocks, question.regions)
    new_blocks = segment.text_blocks_in(blocks, item.get("regions") or [])
    # The source solution label must really belong to the old crop, and the new
    # crop must not introduce any content.  This prevents an unrelated layout
    # change from being mistaken for the safe local migration.
    return boundary_seq in old_blocks and new_blocks.issubset(old_blocks)


def _remap_trimmed_reading(reading: object, *, old_candidates: list[dict], new_candidates: list[dict]) -> dict:
    """Trim one saved reader result and remap surviving candidate labels."""

    if not isinstance(reading, dict):
        return {}
    result = dict(reading)
    result["stem"], _changed = _trim_example_solution_text(result.get("stem", ""))
    old_label_to_key = {
        str(candidate.get("label")): key
        for candidate in old_candidates
        if isinstance(candidate, dict)
        and candidate.get("label") is not None
        and (key := candidate_key(candidate)) is not None
    }
    new_key_to_label = {
        key: str(candidate.get("label"))
        for candidate in new_candidates
        if isinstance(candidate, dict)
        and candidate.get("label") is not None
        and (key := candidate_key(candidate)) is not None
    }
    assignments: dict[str, str] = {}
    for old_label, role in (reading.get("figures") or {}).items():
        key = old_label_to_key.get(str(old_label))
        if key in new_key_to_label:
            assignments[new_key_to_label[key]] = role
    for candidate in new_candidates:
        if candidate.get("recovered_input") is True and candidate.get("label") is not None:
            assignments[str(candidate["label"])] = "stem"
    result["figures"] = assignments
    remaining_slots = {role for role in assignments.values() if role == "stem" or role in readers.OPTION_KEYS}
    result["figure_descriptions"] = [
        slot for slot in (reading.get("figure_descriptions") or []) if slot in remaining_slots
    ]
    # A missing-image answer derived from the removed solution is stale.  A
    # genuine remaining cue is rediscovered below by the deterministic figure
    # policy, while image-choice completeness is checked from the kept options.
    result["missing_figure"] = False
    options_raw = result.get("options")
    options = options_raw if isinstance(options_raw, dict) else {}
    result["unclear"] = "[?]" in result["stem"] or any("[?]" in str(value) for value in options.values())
    return result


def _apply_local_solution_shortening(
    question: Question, item: dict, *, group: QuestionGroup, regions: list[dict], candidates: list[dict]
) -> None:
    """Apply a proven solution-tail removal without changing reader latency."""

    old_candidates = list(question.figure_candidates or [])
    question.group = group
    question.regions = regions
    question.regions_auto = regions
    question.section = item.get("section", "")[:120]
    question.start_source = (item.get("start") or {}).get("source", question.start_source)
    question.source_kind = item["source_kind"]
    question.source_anchor_seq = item["source_anchor_seq"]
    question.figure_candidates = candidates
    question.read_a = _remap_trimmed_reading(question.read_a, old_candidates=old_candidates, new_candidates=candidates)
    question.read_b = _remap_trimmed_reading(question.read_b, old_candidates=old_candidates, new_candidates=candidates)
    question.read_c = _remap_trimmed_reading(question.read_c, old_candidates=old_candidates, new_candidates=candidates)
    question.stem, _changed = _trim_example_solution_text(question.stem)
    question.answer = ""
    question.analysis = ""
    valid_candidate_keys = {key for candidate in candidates if (key := candidate_key(candidate)) is not None}
    manual_before = [
        dict(figure)
        for figure in (question.figures or [])
        if isinstance(figure, dict) and figure.get("source") == "manual"
    ]
    question.figures = [
        figure
        for figure in (question.figures or [])
        if isinstance(figure, dict)
        and isinstance(figure.get("page_idx"), int)
        and isinstance(figure.get("bbox"), list)
        and (
            candidate_key(figure) in valid_candidate_keys
            or (
                figure.get("source") == "manual"
                and segment.center_in_regions(figure["page_idx"], figure["bbox"], regions)
            )
            or (
                figure.get("source") in {"other", "row", "shared"}
                and segment.center_in_regions(figure["page_idx"], figure["bbox"], regions)
            )
        )
    ]
    detached_manual = [
        figure
        for figure in manual_before
        if isinstance(figure.get("page_idx"), int)
        and isinstance(figure.get("bbox"), list)
        and not segment.center_in_regions(figure["page_idx"], figure["bbox"], regions)
    ]
    if detached_manual:
        question.figure_review = {
            "status": CONFLICT,
            "source": "human",
            "reason": "重新切题后有人工配图落在新题目范围之外，请重新确认配图",
            "signals": ["manual_figure_outside_range"],
            "detached_manual_figures": detached_manual,
        }
    existing_figure_keys = {key for figure in question.figures if (key := candidate_key(figure)) is not None}
    for candidate in candidates:
        key = candidate_key(candidate)
        if candidate.get("recovered_input") is True and key is not None and key not in existing_figure_keys:
            question.figures.append(
                {"slot": "stem", "page_idx": candidate["page_idx"], "bbox": list(candidate["bbox"]), "source": "auto"}
            )
            existing_figure_keys.add(key)
    flags = list(question.flags or [])
    if question.read_a and question.read_b and same_reading(question.read_a, question.read_b):
        flags = [flag for flag in flags if not str(flag).startswith("两次识读不一致")]
    if "[?]" not in question.stem and not any("[?]" in str(value) for value in (question.options or {}).values()):
        flags = [flag for flag in flags if "有看不清的字" not in str(flag)]
    # Rebuild the decision from the shortened source.  A surviving manual crop
    # remains a manual choice; confirming a picture must not freeze the text
    # range, but neither should a safe range trim silently discard it.
    if any(figure.get("source") == "manual" for figure in question.figures):
        question.figures, review = _manual_figures_and_review(question)
    elif detached_manual:
        review = question.figure_review
    else:
        question.figure_review = {}
        review = stored_or_derived_review(question)
    question.figure_review = review
    question.flags = _flags_after_figure_review(flags, review, question.figures)
    question.state = Question.State.YELLOW if question.flags else Question.State.GREEN
    question.error = ""
    question.reread_requested = False
    _invalidate_approval(question)
    question.save()


def _single_image_fallback_item(paper: Paper, group_blocks: list[dict], *, page_loader=None) -> dict | None:
    """单张图片/截图未检测到印刷题号时，整图切为第 1 题交由看图读题识别。"""
    if paper.kind != "image" or len(paper.pages or []) != 1:
        return None
    raw_blocks = [
        b
        for b in group_blocks
        if int(b.get("page_idx", -1)) == 0
        and b.get("bbox")
        and b.get("type") not in segment.NON_CONTENT
        and (b.get("type") in segment.FIGURE_TYPES or bool(str(b.get("text") or "").strip()))
    ]
    if not raw_blocks:
        return None
    content_blocks: list[dict] = []
    lower_y0 = [float(b["bbox"][1]) for b in raw_blocks if float(b["bbox"][1]) >= 120]
    body_top = min(lower_y0) if lower_y0 else None
    has_status_bar = body_top is not None and any(
        b.get("type") not in segment.FIGURE_TYPES
        and float(b["bbox"][3]) <= 90
        and body_top - float(b["bbox"][3]) >= 60
        and _STATUS_BAR_NOISE_RE.search(str(b.get("text") or "").strip())
        for b in raw_blocks
    )
    for b in raw_blocks:
        if b.get("type") in segment.FIGURE_TYPES:
            if page_loader is not None:
                try:
                    crop = imaging.crop_candidate_clean(page_loader, {"page_idx": 0, "bbox": list(b["bbox"])})
                    if imaging.is_dark_ui_box(crop):
                        continue
                except (OSError, ValueError, IndexError):
                    pass
            content_blocks.append(b)
            continue
        if (
            has_status_bar
            and body_top is not None
            and float(b["bbox"][3]) <= 90
            and body_top - float(b["bbox"][3]) >= 60
        ):
            continue
        content_blocks.append(b)
    if not content_blocks:
        content_blocks = raw_blocks
    x0 = max(0.0, min(float(b["bbox"][0]) for b in content_blocks) - 12.0)
    y0 = max(0.0, min(float(b["bbox"][1]) for b in content_blocks) - 12.0)
    x1 = min(1000.0, max(float(b["bbox"][2]) for b in content_blocks) + 12.0)
    y1 = min(1000.0, max(float(b["bbox"][3]) for b in content_blocks) + 12.0)
    if x1 <= x0 or y1 <= y0:
        x0, y0, x1, y1 = 0.0, 0.0, 1000.0, 1000.0
    candidates = [
        {"seq": b.get("seq"), "page_idx": 0, "bbox": list(b["bbox"])}
        for b in content_blocks
        if b.get("type") in segment.FIGURE_TYPES
    ]
    first_seq = next((b.get("seq") for b in content_blocks if isinstance(b.get("seq"), int) and b["seq"] >= 0), None)
    return {
        "number": 1,
        "section": "",
        "question_type": "unknown",
        "regions": [{"page_idx": 0, "bbox": [round(x0, 1), round(y0, 1), round(x1, 1), round(y1, 1)]}],
        "figure_candidates": candidates,
        "start": {"source": "single_image", "source_anchor_seq": first_seq},
        "source_anchor_seq": first_seq,
        "segmentation_flags": ["单张截图整图切为第 1 题（未检测到印刷题号），请核对范围与识读结果。"],
    }


def _collect_segmentation_items(
    paper: Paper, groups: list[QuestionGroup], *, locate_gaps: bool, page_store: PageStore | ReadOnlyPageStore
) -> tuple[list[dict], list[dict], list[str], list[dict]]:
    """Build the desired card set.

    With ``locate_gaps=False`` this is a deterministic, read-only computation:
    it never invokes a model and the supplied ReadOnlyPageStore never writes a
    page cache.  The returned diagnostics make that limitation visible.
    """
    blocks = _segmentation_block_dicts(paper)
    notes: list[str] = []
    diagnostics: list[dict] = []
    questions: list[dict] = []

    if paper.material_type == Paper.MaterialType.BOOK:
        # A book must be analysed as one continuous source.  Legacy versions
        # split books with exam-number ranges; those old seq bounds can cut off
        # the example immediately before/after an exercise.  The prospective
        # typed scopes below are used only to assign each full-book result.
        layout, starts = segment.analyse_book(paper.pages, blocks)
        items = segment.build_book_questions(layout, starts, blocks)
        # 教材里「如图」的例子同样可能把配图让给上一张卡（例 1 的图 1-29）。
        notes.extend(reclaim_stranded_figures(items, blocks))
        seen_anchors: set[int] = set()
        for item in items:
            anchor = _source_anchor(item)
            if anchor is None or anchor in seen_anchors:
                raise RuntimeError("教材题源锚点不完整或重复，已停止重新切题")
            seen_anchors.add(anchor)
            matching_groups = []
            for group in groups:
                metadata = group.metadata or {}
                seq_start, seq_end = metadata.get("seq_start"), metadata.get("seq_end")
                if (seq_start is None or anchor >= seq_start) and (seq_end is None or anchor <= seq_end):
                    matching_groups.append(group)
            if len(matching_groups) != 1:
                raise RuntimeError(f"教材题组规划没有唯一覆盖来源锚点 {anchor}，已停止重新切题")
            regions = imaging.trim_regions(item.get("regions") or [], page_store.load)
            questions.append(
                {
                    **item,
                    "group": matching_groups[0],
                    "regions": regions,
                    "source_kind": _normalise_source_kind(item),
                    "source_anchor_seq": anchor,
                }
            )
        if len(questions) != len(starts):
            raise RuntimeError("教材全书切题结果与来源锚点数量不一致，已停止重新切题")
        return blocks, questions, notes, diagnostics

    for group in groups:
        metadata = group.metadata or {}
        pages_in_group = metadata.get("pages")
        if not isinstance(pages_in_group, list):
            start = (group.page_start or 1) - 1
            end = group.page_end or len(paper.pages)
            pages_in_group = list(range(start, end))
        page_ids = {int(page) for page in pages_in_group if type(page) is int}
        group_pages = [page for page in paper.pages if page["page_idx"] in page_ids]
        seq_start, seq_end = metadata.get("seq_start"), metadata.get("seq_end")
        group_blocks = [
            block
            for block in blocks
            if block["page_idx"] in page_ids
            and (seq_start is None or block["seq"] >= seq_start)
            and (seq_end is None or block["seq"] <= seq_end)
        ]
        if not group_pages or not group_blocks:
            diagnostics.append(
                {
                    "kind": "empty_group",
                    "group_id": group.pk,
                    "group": group.title,
                    "message": "这个题组没有可用于切题的页面或 MinerU 内容块。",
                }
            )
            continue
        layout, starts = segment.analyse(group_pages, group_blocks)
        starts, leading = segment.repair_leading_question(layout, starts, group_blocks)
        starts = _merge_layout_plan_starts(
            paper, layout, starts, group_blocks, page_ids=page_ids, page_loader=page_store.load
        )
        # 一份讲义或课堂笔记，行首的印刷编号全是小节标题。把小节当题切出来，
        # 用户只会拿到一批看不懂的“题卡”，而且没有任何地方说明这份材料没有题。
        # 判据只在整组编号都不像题时才动手，试卷不会命中。
        verdict = segment.classify_numbering(group_blocks, starts)
        if verdict.verdict == "topics":
            raise RuntimeError(verdict.message)
        if leading.message:
            notes.append(f"{group.title}：{leading.message}" if len(groups) > 1 else leading.message)
        missing = segment.missing_numbers(starts)
        unresolved: list[tuple[int, int]] = []
        if locate_gaps:
            group_notes = locate_missing(paper, layout, starts, page_store, group_blocks, unresolved)
            notes.extend([f"{group.title}：{note}" if len(groups) > 1 else note for note in group_notes])
        elif missing:
            diagnostics.append(
                {
                    "kind": "unlocated_gaps",
                    "group_id": group.pk,
                    "group": group.title,
                    "numbers": [number for number, _previous in missing],
                    "message": "预演不会调用模型定位缺号；正式执行时这些缺号仍会按现行规则处理。",
                }
            )
        items = segment.build_questions(layout, starts, group_blocks)
        for item in items:
            if (item.get("start") or {}).get("source") in {"located", "layout_plan"}:
                item["segmentation_flags"] = [*(item.get("segmentation_flags") or []), FLAG_LAYOUT_PLAN]
        if not items and len(groups) == 1:
            manual_pages = {
                int(p["page_idx"])
                for p in ((paper.processing_plan or {}).get("pages") or [])
                if isinstance(p, dict) and p.get("mode") == "manual" and isinstance(p.get("page_idx"), int)
            }
            if 0 not in manual_pages:
                fallback_item = _single_image_fallback_item(paper, group_blocks, page_loader=page_store.load)
                if fallback_item is not None:
                    items = [fallback_item]
        # 切线压在字上（照片里 MinerU 的框偏大）时，挪到两题之间的空白行。
        cuts.snap_cuts(items, page_store.load, layout)
        # 配图印在题目上方、被上一题的范围盖住时，把它改回本题（纯几何，不调模型）。
        notes.extend(reclaim_stranded_figures(items, group_blocks))
        for item in items:
            notes.extend(
                [f"{group.title}：{note}" if len(groups) > 1 else note for note in item.get("segmentation_notes") or []]
            )
        # 切出来的题比页还少，几乎总是这份材料本来就没几道题（讲义、答案页、
        # 知识点总结），或者有一大半页没被认出来。这不是错误，只是不能默默
        # 交付：题卡数量低于页数时至少说一声，让用户自己判断。
        # 实测 13 份材料，最稀疏的一份真卷是 3.12 张/页（8 页 25 题的济南中考），
        # 所以“少于页数”这个门槛有三倍余量，正常的试卷不会被打扰。它是兜底：
        # 整份讲义在前面已经被拒绝了，能走到这里的都是只认出了一部分题的材料，
        # 例如把教材错当成试卷提交。
        if items and len(items) < len(group_pages):
            notes.append(
                f"这份材料 {len(group_pages)} 页只切出 {len(items)} 道题，"
                f"题数少于页数。它可能是讲义、答案或知识点总结，而不是试卷；"
                f"如果里面有遗漏的题，请对照原卷检查。"
            )
        for number, previous_number in unresolved:
            holder = next((item for item in items if item.get("number") == previous_number), None)
            if holder is not None:
                holder["segmentation_flags"] = [*(holder.get("segmentation_flags") or []), merged_question_flag(number)]
        _flag_uncarded_tail(items, group_blocks)
        for item in items:
            regions = imaging.trim_regions(item.get("regions") or [], page_store.load)
            prepared = {
                **item,
                "group": group,
                "regions": regions,
                "source_kind": _normalise_source_kind(item),
                "source_anchor_seq": _source_anchor(item),
            }
            questions.append(prepared)
    return blocks, questions, notes, diagnostics


def _match_segmentation_items(
    existing_questions: list[Question], desired: list[dict], groups: list[QuestionGroup]
) -> tuple[list[tuple[dict, Question | None]], list[Question]]:
    """Pair desired slices to stable source anchors, then fall back to position.

    Textbooks can contain many ``例 1`` and ``练习 1`` cards.  A MinerU block
    sequence is therefore preferred over the display number; nearest-position
    matching remains as a migration/legacy fallback.
    """
    default_group_id = groups[0].pk if len(groups) == 1 else None
    used: set[int] = set()
    inferred_sections = _infer_card_sections(existing_questions, desired)

    def group_id(question: Question):
        return question.group_id or default_group_id

    def card_section(question: Question) -> str:
        return str(question.section or inferred_sections.get(question.pk) or "")

    def pick(item: dict, candidates: list[Question]) -> Question | None:
        available = [question for question in candidates if question.pk not in used]
        if not available:
            return None
        position = _region_position(item.get("regions"))
        return min(
            available,
            key=lambda question: (
                abs(_region_position(question.regions) - position),
                question.deleted_at is not None,
                question.pk,
            ),
        )

    pairs: list[tuple[dict, Question | None]] = []
    for item in desired:
        wanted_group = item["group"].pk
        anchor = item.get("source_anchor_seq")
        kind = item.get("source_kind") or Question.SourceKind.UNKNOWN
        typed_book_anchor = kind in {Question.SourceKind.EXAMPLE, Question.SourceKind.EXERCISE}
        question = None
        if anchor is not None:
            exact = [
                candidate
                for candidate in existing_questions
                if (typed_book_anchor or group_id(candidate) == wanted_group)
                and candidate.source_anchor_seq == anchor
                and candidate.source_kind == kind
            ]
            question = pick(item, exact)
            if question is None:
                anchored = [
                    candidate
                    for candidate in existing_questions
                    if (typed_book_anchor or group_id(candidate) == wanted_group)
                    and candidate.source_anchor_seq == anchor
                ]
                question = pick(item, anchored)
        if question is None and (anchor is None or kind in {Question.SourceKind.UNKNOWN, Question.SourceKind.MANUAL}):
            item_section = str(item.get("section") or "")
            numbered = [
                candidate
                for candidate in existing_questions
                if group_id(candidate) == wanted_group and _card_printed_number(candidate) == item["number"]
            ]
            same_section = [
                candidate for candidate in numbered if item_section and card_section(candidate) == item_section
            ]
            # Prefer the same section; fall back to position when the section
            # label itself changed between runs (e.g. “第一处”→“第一处更新”).
            question = pick(item, same_section or numbered)
        if question is not None:
            used.add(question.pk)
        pairs.append((item, question))
    return pairs, [question for question in existing_questions if question.pk not in used]


def _resegment_item_json(item: dict, question: Question | None = None, *, reason: str = "") -> dict:
    pages = sorted({region["page_idx"] + 1 for region in item.get("regions") or []})
    group = item.get("group") if item else getattr(question, "group", None)
    return {
        "question_id": question.pk if question is not None else None,
        "number": item.get("number") if item else (question.number if question is not None else None),
        "group_id": group.pk if group is not None else None,
        "group": group.title if group is not None else "",
        "source_kind": item.get("source_kind") if item else (question.source_kind if question is not None else ""),
        "source_anchor_seq": item.get("source_anchor_seq")
        if item
        else (question.source_anchor_seq if question is not None else None),
        "pages": pages
        if item
        else sorted({region["page_idx"] + 1 for region in (question.regions or [])})
        if question is not None
        else [],
        "reason": reason,
    }


def preview_resegment(paper: Paper) -> dict:
    """Return an exact, database-read-only segmentation comparison."""
    if paper.material_type == Paper.MaterialType.BOOK:
        groups, _planned_structure = _prospective_book_groups(paper, _segmentation_block_dicts(paper))
    else:
        groups = list(paper.question_groups.order_by("sequence", "id"))
        if not groups:
            raise RuntimeError("这项任务没有稳定题组，暂时不能预演重新切题")
        if (paper.structure or {}).get("groups_need_rebuild"):
            raise RuntimeError("题组结构仍待更新，请先确认资料结构")
    blocks, desired, notes, diagnostics = _collect_segmentation_items(
        paper, groups, locate_gaps=False, page_store=ReadOnlyPageStore(paper)
    )
    if not desired:
        raise RuntimeError("新规则没有找到任何题目，未执行任何改动")
    existing = list(Question.all_objects.filter(paper=paper).select_related("group").prefetch_related("publications"))
    pairs, unmatched = _match_segmentation_items(existing, desired, groups)
    categories: dict[str, list[dict]] = {
        "added": [],
        "kept": [],
        "locally_trimmed": [],
        "range_changed": [],
        "suspected_excluded": [],
        "protected_unmatched": [],
        "too_long": [],
    }
    for item, question in pairs:
        flags = list(item.get("segmentation_flags") or [])
        if flags:
            categories["too_long"].append(_resegment_item_json(item, question, reason="；".join(flags)))
        if question is None:
            categories["added"].append(_resegment_item_json(item, reason="新规则找到的新题卡"))
            continue
        if question.start_source == "manual" or (question.regions_auto and question.regions != question.regions_auto):
            categories["kept"].append(_resegment_item_json(item, question, reason="人工范围保持不变"))
            continue
        if _keeps_protected_range(question, item["regions"], blocks):
            item = {**item, "regions": question.regions}
        regions_changed = question.regions != item["regions"]
        text_changed = segment.text_blocks_in(blocks, question.regions) != segment.text_blocks_in(
            blocks, item["regions"]
        )
        solution_text_changed = bool(
            isinstance(item.get("segmentation"), dict)
            and item["segmentation"].get("solution_trimmed") is True
            and _saved_example_solution_text_present(question)
        )
        solution_local_change = _solution_only_shortening(question, item, blocks)
        if (
            regions_changed or text_changed or solution_text_changed or solution_local_change
        ) and _question_range_is_human_protected(question):
            categories["protected_unmatched"].append(
                _resegment_item_json(
                    item, question, reason="新规则建议不同范围；现有人工修改、通过或入库记录将保留原范围并标黄"
                )
            )
            continue
        if solution_local_change:
            categories["locally_trimmed"].append(
                _resegment_item_json(item, question, reason="例题仅去除分析/解答尾部；本地更新，不调用识读模型")
            )
            continue
        if regions_changed or text_changed or question.state == Question.State.RED:
            categories["range_changed"].append(
                _resegment_item_json(item, question, reason="原卷范围或范围内文字块发生变化，需要重新识读")
            )
        else:
            categories["kept"].append(
                _resegment_item_json(
                    item,
                    question,
                    reason=(
                        "来源锚点和原卷范围已经一致；执行时将清理陈旧的范围冲突提示"
                        if FLAG_RESEGMENT_RANGE_PROTECTED in (question.flags or [])
                        else "来源锚点和原卷范围保持不变"
                    ),
                )
            )
    for question in unmatched:
        item = {
            "number": question.number,
            "group": question.group,
            "source_kind": question.source_kind,
            "source_anchor_seq": question.source_anchor_seq,
            "regions": question.regions,
        }
        if _question_is_human_protected(question):
            categories["protected_unmatched"].append(
                _resegment_item_json(item, question, reason="含人工修改、审批或入库记录，将保留并标黄")
            )
        else:
            categories["suspected_excluded"].append(
                _resegment_item_json(item, question, reason="新规则未再命中，将移入可恢复的回收站")
            )
    return {
        "read_only": True,
        "model_calls": 0,
        "summary": {key: len(value) for key, value in categories.items()},
        "items": categories,
        "notes": notes,
        "diagnostics": diagnostics,
    }


def _preserve_continued_cards(paper: Paper) -> bool:
    plan = paper.processing_plan or {}
    return plan.get("continue_preserve_existing") is True and plan.get("continue_revision") == plan.get("revision", 0)


def _continued_existing_ids(paper: Paper) -> set[int]:
    if not _preserve_continued_cards(paper):
        return set()
    return {
        value
        for value in (paper.processing_plan or {}).get("continue_existing_question_ids", [])
        if type(value) is int and value > 0
    }


def _check_continued_original(paper: Paper) -> None:
    expected = (paper.processing_plan or {}).get("continue_render_sha256")
    if expected and _continued_existing_ids(paper):
        _path, _kind, digest = source_images.source_identity(paper)
        if digest != expected:
            raise RuntimeError("原卷在继续任务提交后发生变化，已保留已有题目并停止自动切题；请先恢复原件。")


def _continuation_already_cut(item: dict, questions: list[Question]) -> bool:
    """Respect original source ownership even when manual groups lack anchors."""
    anchor = item.get("source_anchor_seq")
    regions = item.get("regions") or []
    for question in questions:
        if anchor is not None and question.source_anchor_seq == anchor:
            return True
        same_number = item.get("number") == question.number
        for region in regions:
            box = region.get("bbox") or []
            if len(box) != 4:
                continue
            area = max(0, box[2] - box[0]) * max(0, box[3] - box[1])
            if area <= 0:
                continue
            for old in question.regions or []:
                old_box = old.get("bbox") or []
                if old.get("page_idx") != region.get("page_idx") or len(old_box) != 4:
                    continue
                old_area = max(0, old_box[2] - old_box[0]) * max(0, old_box[3] - old_box[1])
                overlap = max(0, min(box[2], old_box[2]) - max(box[0], old_box[0])) * max(
                    0, min(box[3], old_box[3]) - max(box[1], old_box[1])
                )
                # Stable printed number plus substantial shared area, or a
                # candidate already inside a saved crop, is already owned.
                if overlap / area >= 0.8 or (same_number and old_area > 0 and overlap / min(area, old_area) >= 0.2):
                    return True
    return False


def segment_paper(paper: Paper) -> None:
    """切题。已有题卡时（重新切题）：内容没变的题卡原样保留（包括已通过的），变了的才重读；
    人工调整过范围或手动补的题卡不动。"""
    if (paper.processing_plan or {}).get("mode") in {"manual", "native"}:
        return
    plan_revision = int((paper.processing_plan or {}).get("revision", 0))
    _check_run(paper.pk, plan_revision)
    _check_continued_original(paper)
    preserve_existing = _preserve_continued_cards(paper)
    planned_structure: dict | None = None
    if preserve_existing:
        with transaction.atomic():
            current = Paper.objects.select_for_update().filter(pk=paper.pk).first()
            if current is None or int((current.processing_plan or {}).get("revision", 0)) != plan_revision:
                raise mineru.MineruCancelled
            # Keep every previous group row and every card's group reference.
            # Prospective book regrouping belongs to the ordinary resegment
            # operation, never this explicitly additive continuation.
            groups = list(current.question_groups.order_by("sequence", "id")) or _ensure_question_groups(current)
    elif paper.material_type == Paper.MaterialType.BOOK:
        groups, planned_structure = _prospective_book_groups(paper, _segmentation_block_dicts(paper))
    else:
        with transaction.atomic():
            current = Paper.objects.select_for_update().filter(pk=paper.pk).first()
            if current is None or int((current.processing_plan or {}).get("revision", 0)) != plan_revision:
                raise mineru.MineruCancelled
            groups = _ensure_question_groups(paper)
    with readers.selected_services_only(bool((paper.processing_plan or {}).get("auto_fallback"))):
        blocks, questions, notes, _diagnostics = _collect_segmentation_items(
            paper, groups, locate_gaps=True, page_store=PageStore(paper)
        )
    if not questions:
        raise RuntimeError("没有在试卷里找到印刷题号，无法切题")
    existing_questions = list(
        Question.all_objects.filter(paper=paper).select_related("group").prefetch_related("publications")
    )
    pairs, unmatched = _match_segmentation_items(existing_questions, questions, groups)
    kept = reread = locally_trimmed = preserved = excluded = 0
    with transaction.atomic():
        current = Paper.objects.select_for_update().filter(pk=paper.pk).first()
        if current is None or int((current.processing_plan or {}).get("revision", 0)) != plan_revision:
            return
        manual_pages = {
            p["page_idx"] for p in (current.processing_plan or {}).get("pages", []) if p.get("mode") == "manual"
        }
        if (current.processing_plan or {}).get("mode") == "vision_direct":
            # A photo page is marked “manual” only because it has no text layer;
            # the parallel MinerU layout is still the segmentation source.  Do
            # not drop every new card on such a page.
            manual_pages = set()
        if planned_structure is not None:
            # Plan, group reconciliation, card migration and final status form
            # one transaction.  If any later safeguard fails, the old 99-style
            # groups and cards remain intact together.
            paper = Paper.objects.select_for_update().get(pk=paper.pk)
            paper.structure = planned_structure
            groups = _ensure_question_groups(paper)
            real_by_sequence = {group.sequence: group for group in groups}
            if len(real_by_sequence) != len(groups):
                raise RuntimeError("教材题组序号不唯一，已停止重新切题")
            for item, _question in pairs:
                sequence = item["group"].sequence
                if sequence not in real_by_sequence:
                    raise RuntimeError("教材题组重建不完整，已停止重新切题")
                item["group"] = real_by_sequence[sequence]
        # A slice on a page the teacher kept as manual is skipped on purpose,
        # because a card that silently drops half its pages is worse than no
        # card.  The count is kept so a run that skips *everything* can say so:
        # a cut that produces nothing used to leave no trace at all.
        dropped_on_manual_pages: list[int] = []
        for item, question in pairs:
            if preserve_existing and (question is not None or _continuation_already_cut(item, existing_questions)):
                continue
            group = item["group"]
            regions = item["regions"]
            candidates = _label_candidates(item["figure_candidates"])
            if any(r["page_idx"] in manual_pages for r in regions):
                dropped_on_manual_pages.append(int(item["number"]))
                continue
            if question is None:
                cut_only = bool((paper.processing_plan or {}).get("cut_only"))
                seed_draft = (
                    not cut_only
                    and (paper.processing_plan or {}).get("mode") == "vision_direct"
                    and bool(_mineru_item_text(blocks, item).strip())
                )
                draft_fields, draft_candidates = _mineru_draft_fields(item, blocks) if seed_draft else (None, [])
                extra_flags = ["MinerU 切题原图卡，可直接审核入库，或按需 AI 识读为文字。"] if cut_only else []
                card = Question.objects.create(
                    paper=paper,
                    group=group,
                    number=item["number"],
                    section=item["section"][:120],
                    question_type=(draft_fields or {}).get("question_type") or item["question_type"],
                    regions=regions,
                    regions_auto=regions,
                    start_source="split" if seed_draft else item["start"]["source"],
                    figure_candidates=draft_candidates if seed_draft else candidates,
                    source_kind=item["source_kind"],
                    source_anchor_seq=item["source_anchor_seq"],
                    body_mode="source_image" if cut_only else "text",
                    processing_mode="manual" if cut_only else "auto",
                    state=Question.State.YELLOW if (cut_only or seed_draft) else Question.State.WAITING,
                    flags=list(dict.fromkeys([*(item.get("segmentation_flags") or []), *extra_flags])),
                )
                if draft_fields:
                    _apply_reading_fields(card, draft_fields)
                continue
            if question.deleted_at is not None:
                continue
            group_changed = question.group_id != group.id
            if group_changed:
                question.group = group
            if (
                question.processing_mode != "auto"
                or question.body_mode == "source_image"
                or question.start_source == "manual"
                or (question.regions_auto and question.regions != question.regions_auto)
            ):
                fields = []
                if group_changed:
                    fields.append("group")
                if question.source_kind != Question.SourceKind.MANUAL:
                    question.source_kind = Question.SourceKind.MANUAL
                    fields.append("source_kind")
                if fields:
                    question.save(update_fields=[*fields, "updated_at"])
                continue  # 人工框的范围优先
            if _keeps_protected_range(question, regions, blocks):
                regions = question.regions
            regions_changed = question.regions != regions
            text_changed = segment.text_blocks_in(blocks, question.regions) != segment.text_blocks_in(blocks, regions)
            solution_text_changed = bool(
                isinstance(item.get("segmentation"), dict)
                and item["segmentation"].get("solution_trimmed") is True
                and _saved_example_solution_text_present(question)
            )
            solution_local_change = _solution_only_shortening(question, item, blocks)
            if (
                regions_changed or text_changed or solution_text_changed or solution_local_change
            ) and _question_range_is_human_protected(question):
                # A proposed crop is not allowed to overwrite the source range
                # a human already edited/approved or that backs a publication.
                # Keep the complete card, move only its stable scope identity,
                # and require another human look.
                question.group = group
                question.source_kind = item["source_kind"]
                question.source_anchor_seq = item["source_anchor_seq"]
                question.state = Question.State.YELLOW
                question.flags = [
                    *[flag for flag in (question.flags or []) if flag != FLAG_RESEGMENT_RANGE_PROTECTED],
                    FLAG_RESEGMENT_RANGE_PROTECTED,
                ]
                question.error = ""
                question.reread_requested = False
                _invalidate_approval(question)
                question.save()
                preserved += 1
                continue
            if solution_local_change:
                _apply_local_solution_shortening(question, item, group=group, regions=regions, candidates=candidates)
                locally_trimmed += 1
                continue
            # MinerU text blocks are only a locator. A moved image range may add a
            # formula, diagram or printed line that MinerU never represented, so a
            # range change must be reread even when the block-id set looks equal.
            unchanged = (
                not regions_changed and not text_changed and question.regions and question.state != Question.State.RED
            )
            keep_human_metadata = unchanged and _question_range_is_human_protected(question)
            new_section = question.section if keep_human_metadata else item["section"][:120]
            new_start_source = question.start_source if keep_human_metadata else item["start"]["source"]
            # “重新切题”承诺未变化的题卡原样保留。题卡完成识读后，
            # question_type 往往比只看 MinerU 版面的初步分类更准确；如果范围
            # 和其中的文字块都没有变化，不能把它降回 unknown。
            new_question_type = question.question_type if question.edited or unchanged else item["question_type"]
            if unchanged and not (question.edited or question.type_locked or question.approved):
                # A section that says “有多项符合题目要求” fixes single → multiple.
                new_question_type = qtypes.with_section(new_question_type, new_section)
            question.regions = regions
            question.regions_auto = regions
            question.section = new_section
            question.start_source = new_start_source
            question.source_kind = item["source_kind"]
            question.source_anchor_seq = item["source_anchor_seq"]
            question.figure_candidates = candidates
            automatic_figures_changed = _drop_stale_automatic_figures(question, candidates)
            if any(f.get("source") == "manual" for f in (question.figures or [])):
                question.figures, question.figure_review = _manual_figures_and_review(question)
            if not question.edited:
                question.question_type = new_question_type
            if unchanged:
                kept += 1
                old_flags = list(question.flags or [])
                if FLAG_RESEGMENT_RANGE_PROTECTED in old_flags:
                    question.flags = [flag for flag in old_flags if flag != FLAG_RESEGMENT_RANGE_PROTECTED]
                    # Only the exact stale warning may turn a yellow card back
                    # to green.  Other review warnings and errors remain the
                    # source of truth.
                    if (
                        old_flags == [FLAG_RESEGMENT_RANGE_PROTECTED]
                        and question.state == Question.State.YELLOW
                        and not question.error
                    ):
                        question.state = Question.State.GREEN
                if automatic_figures_changed:
                    # No model call is needed when only deterministic ownership
                    # changed.  Rebuild the local figure decision and invalidate
                    # approval that referred to the removed automatic crop.
                    question.figure_review = {}
                    review = stored_or_derived_review(question)
                    question.figure_review = review
                    question.flags = _flags_after_figure_review(question.flags, review, question.figures)
                    if question.state in {Question.State.GREEN, Question.State.YELLOW}:
                        question.state = Question.State.YELLOW if question.flags else Question.State.GREEN
                    _invalidate_approval(question)
            else:
                reread += 1
                question.figures = [f for f in question.figures if f.get("source") == "manual"]
                if question.figures:
                    question.figures, question.figure_review = _manual_figures_and_review(question)
                elif "manual_figure_outside_range" in ((question.figure_review or {}).get("signals") or []):
                    # _manual_figures_and_review moved the out-of-range crop to
                    # detached audit metadata.  Keep that evidence until the
                    # reviewer explicitly chooses a new picture.
                    pass
                else:
                    question.figure_review = {}
                question.state = Question.State.WAITING
                _invalidate_approval(question)
                question.flags = list(item.get("segmentation_flags") or [])
                if "manual_figure_outside_range" in ((question.figure_review or {}).get("signals") or []):
                    question.flags.append(FLAG_MANUAL_FIGURE_OUTSIDE_RANGE)
                question.error = ""
            question.save()
        system_deleted_ids: list[int] = []
        for question in unmatched:
            if preserve_existing:
                continue
            if question.deleted_at is not None:
                continue
            if (
                question.processing_mode != "auto"
                or question.body_mode == "source_image"
                # A split card has no layout anchor of its own: it shares the
                # whole screenshot with its siblings, so a resegment cannot
                # find it again by number.  Keep it instead of silently
                # sending it to the recycle bin.
                or question.start_source == "split"
                or any(r["page_idx"] in manual_pages for r in question.regions)
            ):
                continue
            if _question_is_human_protected(question):
                # 自动重切不能物理删除人工改字、已通过草稿或已入库的来源卡。
                # 但新结构已经找不到它，也不能悄悄沿用旧“通过”状态。
                question.state = Question.State.YELLOW
                question.flags = [
                    *[flag for flag in (question.flags or []) if flag != FLAG_RESEGMENT_PRESERVED],
                    FLAG_RESEGMENT_PRESERVED,
                ]
                question.error = ""
                question.reread_requested = False
                _invalidate_approval(question)
                question.save(
                    update_fields=[
                        "state",
                        "flags",
                        "error",
                        "reread_requested",
                        "approved",
                        "approved_at",
                        "approved_content_hash",
                        "updated_at",
                    ]
                )
                preserved += 1
                continue
            question.state = Question.State.YELLOW
            question.flags = [
                *[flag for flag in (question.flags or []) if flag != FLAG_RESEGMENT_EXCLUDED],
                FLAG_RESEGMENT_EXCLUDED,
            ]
            question.error = ""
            question.reread_requested = False
            _invalidate_approval(question)
            question.save(
                update_fields=[
                    "state",
                    "flags",
                    "error",
                    "reread_requested",
                    "approved",
                    "approved_at",
                    "approved_content_hash",
                    "updated_at",
                ]
            )
            system_deleted_ids.append(question.pk)
        if system_deleted_ids:
            batch = QuestionDeletionBatch.objects.create(
                paper=paper,
                question_ids=sorted(system_deleted_ids),
                origin=QuestionDeletionBatch.Origin.RESEGMENT,
                reason="重新切题后未再命中的自动题卡；未物理删除，可从回收站恢复。",
            )
            Question.all_objects.filter(pk__in=system_deleted_ids).update(
                deleted_at=timezone.now(), deletion_batch=batch
            )
            from .question_layout import bump

            bump(paper.pk)
            excluded = len(system_deleted_ids)
        desired_group_ids = [group.pk for group in groups]
        if not preserve_existing:
            paper.question_groups.exclude(pk__in=desired_group_ids).filter(questions__isnull=True).delete()
        if preserve_existing and existing_questions:
            notes.append(f"继续自动切题：保留 {len(existing_questions)} 张已有题卡，只补充尚未切出的题目。")
        elif existing_questions:
            notes.append(f"重新切题：{kept} 张题卡内容没变，原样保留；{reread} 张范围变了，已重新识读。")
        if locally_trimmed:
            notes.append(
                f"教材例题：{locally_trimmed} 张已在本地去除“分析/解答/证明”尾部；沿用已有题干识读，不调用模型。"
            )
        if preserved:
            notes.append(
                f"重新切题时有 {preserved} 张人工改字、已通过或已入库题卡与新结构冲突；"
                "已保留并标黄（原内容或原范围不变），请对照原卷核对。"
            )
        if excluded:
            notes.append(
                f"重新切题时有 {excluded} 张自动题卡未被新规则命中；已移入回收站而非永久删除，需要时可以恢复。"
            )
        if dropped_on_manual_pages:
            pages = sorted({index + 1 for page in manual_pages for index in [page]})
            listed = "、".join(str(number) for number in pages)
            notes.append(
                f"第 {'、'.join(str(number) for number in dropped_on_manual_pages)} 题横跨"
                f"云端没有读出内容的第 {listed} 页，为避免题卡缺页，这 {len(dropped_on_manual_pages)} "
                "道题没有自动切出，请在原卷上手工框题。"
            )
        if dropped_on_manual_pages and not paper.questions.exists():
            # Everything was dropped.  Say which pages and stop, instead of
            # handing the review page a paper with no cards and a green status.
            raise RuntimeError(
                f"这轮解析没有读出第 {'、'.join(str(number) for number in pages)} 页的内容，"
                f"第 {'、'.join(str(number) for number in dropped_on_manual_pages)} 题因此没有切出。"
                "原卷和已保存的题卡都保留；可以在“试卷操作 → 继续 AI 切题”重试，或直接在原卷上手工框题。"
            )
        live_cards = list(Question.objects.filter(paper=paper, deleted_at__isnull=True).order_by("number", "id"))
        _renumber_split_family(paper, live_cards, questions)
        _set(paper, status=Paper.Status.READING, notes=notes, progress=0, total=paper.questions.count())
        # 几何挂图（同行排图、别的题的识读指过来的）必然带一句「请核对」。那条兜底
        # 原先只挂在整份重读末尾，于是老师点一次「重新切题」——几分钟、零模型调用
        # ——之后，这批卡既没有新的提示、又要等着一次 287 张的全量重读才补得上。
        # 真实数据：真库 959 张里 22 张的图落在本题范围外（九上 12、八下 7、
        # 汶源初四 3），其中 18 张显示为绿；八下第 4 题 id=1083 和汶源初四第 9 题
        # id=664 的图在纸上分别印着「第 4 题」「（9）」——图是对的，是范围切小了。
        reconcile_geometric_figure_flags(paper)
    # 同一类兜底：「卡号那一行认不出」本来只在识读那一刻算，存量卡因此从来没有
    # 过这句话，而 25 张现在符合判据的卡一条都没挂（其中 5 张还是绿的）。
    reconcile_anchor_reading_flags(paper)
    reconcile_fill_blank_slot_flags(paper)
    reconcile_slotted_figure_flags(paper)


def reconcile_fill_blank_slot_flags(paper: Paper, dry_run: bool = False) -> int:
    """把「题型标成填空题、题干里却没有可填位置」这条兜底补回存量卡。

    成品卷只给解答题留书写空间（`library_export._write_question` 里
    ``item["type"] == "free_response"`` 才加空白段），一道要写解题过程的题
    被标成填空题，学生在卷上就只有一个字的落笔地方。

    这条判据一直在识读那一刻算（`FLAG_FILL_NO_SLOT`），存量卡因此从来没有过
    这句话。真库实测（2026-10-11，959 张）：符合判据的 37 张，**30 张一条旗都没有，
    全是绿卡**：

      八下第 2 题 #798  「对角线长为 15、夹角 60°，求矩形较短边的长」
      八下第 2 题 #943  「方程 x²-ax+a+3=0 有两个相等的实数根，求 a 的值」
      九上第 2 题 #1394 「加入个人的评语或心得，把自己满意的设计结果放入成长记录」
      八下第 3 题 #891  「二次根式加减运算的实质是什么？」

    人工改过字、人工核对过、已经通过的卡一律跳过（那是人的决定），已经挂着
    这句话的也跳过。只提示，不擅自改题型。
    """
    changed = 0
    for question in paper.questions.filter(processing_mode="auto", body_mode="text").order_by("id"):
        if _figure_decision_protected(question) or question.type_locked:
            continue
        if qtypes.FLAG_FILL_NO_SLOT in (question.flags or []):
            continue
        if not qtypes.fill_blank_without_slot(question.question_type, question.stem):
            continue
        question.flags = [*(question.flags or []), qtypes.FLAG_FILL_NO_SLOT]
        if question.state in {Question.State.GREEN, Question.State.YELLOW}:
            question.state = Question.State.YELLOW
        if not dry_run:
            _invalidate_approval(question)
            question.save()
        changed += 1
    return changed


# 配图被分到 A/B/C/D/E 槽时，两条导出路都会在那个位置印出字母，不管题型是什么。
# 非选择题拿到这样的槽，成品卷上就凭空多出一组 A. B. C. D.，而原卷从来没有过。
SLOT_OPTION_KEYS = frozenset({"A", "B", "C", "D", "E", "F", "G", "H"})


def renders_as_choice(question: Question) -> bool:
    """这道题印在卷面上会不会带选项行。口径跟 ``library.final_content`` 一致：
    题型是选择题、或者卡上留着选项文字，任一条成立就算。"""
    return question.question_type in qtypes.CHOICE_TYPES or bool(question.options)


def reconcile_slotted_figure_flags(paper: Paper, dry_run: bool = False) -> int:
    """把「非选择题却把配图挂进了 A~E 选项槽」这条兜底补回存量卡。

    配图带槽的语义是「这张图是选项 A/B/C/D 的一张」，两条导出路都照办：
    Word 在 ``_write_question`` 里给每个 ABCDE 槽都写一个 ``f"{letter}. "``，
    PDF 的 ``LibraryQuestion`` 同理。**它不看题型**——这是有意的，因为选择题的
    图确实要印字母。

    真实样本：数学九上第 1 题 #1426「根据下列主视图和俯视图，分别找出所对应的
    物体，并将视图的序号填在相应物体下面的括号里」。原书上是 8 张视图加 4 个
    物体、物体下面各有一个括号，识读把 4 个物体分到了 A~D 槽。成品卷上就变成

        13. 根据下列主视图和俯视图……填在相应物体下面的括号里：（8 张视图）
        13.（续）A.〔物体〕 B.〔物体〕 C.〔物体〕 D.〔物体〕

    学生会当成四选一去做，可原题是配对填空，括号也没有——这道题印出来做不出来。

    真库实测（2026-10-14，959 张）：**命中 1 张，零误报**，就是上面这张。
    人工改过字、人工核对过、已经通过的卡一律跳过（那是人的决定），已经挂着
    这句话的也跳过。只提示，不擅自改题型、不动配图。
    """
    changed = 0
    for question in paper.questions.filter(processing_mode="auto", body_mode="text").order_by("id"):
        if _figure_decision_protected(question):
            continue
        if figure_policy.FLAG_SLOTTED_NON_CHOICE in (question.flags or []):
            continue
        if renders_as_choice(question):
            continue
        if not any(str(figure.get("slot") or "stem") in SLOT_OPTION_KEYS for figure in question.figures or []):
            continue
        question.flags = [*(question.flags or []), figure_policy.FLAG_SLOTTED_NON_CHOICE]
        if question.state in {Question.State.GREEN, Question.State.YELLOW}:
            question.state = Question.State.YELLOW
        if not dry_run:
            _invalidate_approval(question)
            question.save()
        changed += 1
    return changed


# 教材习题常把同一道题的小问排成左右两栏（左栏 1、3、5，右栏 2、4、6）。
# 切题范围只罩到左栏时，右栏那几条方程根本不在范围里，识读也就没读到，
# 成品卷上这些小问直接消失，没有任何提示——八下第 2 题 #949 印出来只剩
# （1）（3）（5），原书上的（2）（4）没了；#975 更狠，8 条方程只剩左栏 4 条。
# 用固定前缀而不是完整句文案，是为了让「跑第二遍必须是 0」这条守得住。
SUBITEM_GAP_PREFIX = "这道题的小问从"
_SUBITEM_MARK = re.compile(r"(?m)^\s*[（(]\s*(\d{1,2})\s*[）)]")
# 原书页面上识别小问编号用的那一条：全文搜，不锚行首（两栏印在同一行上）。
_PRINTED_SUBITEM_MARK = re.compile(r"[（(]\s*(\d{1,2})\s*[）)]")
# 右栏离本卡右边多远还算「同一道题的另一栏」。实测九张卡都在 3~40pt 之间。
_COLUMN_GAP_POINTS = 140.0
# 纵向：本卡这一题的高度带上下各留一点余量（磅）。
_COLUMN_BAND_PAD = 4.0


def _missing_subitem_numbers(stem: str) -> list[int]:
    """题干里（1）（2）（3）这样的小问，缺了哪几个。只认行首的写法。

    只认行首是有来由的：#1152 的题干通篇是 ``$y_1$``、``$y_2$`` 这种下标，
    在全文里搜括号会把它们当成小问编号，凭空多出一堆「缺号」。
    """
    marks = [int(value) for value in _SUBITEM_MARK.findall(stem or "")]
    marks = [mark for mark in marks if 1 <= mark <= 20]
    if len(marks) < 2 or marks[0] != 1:
        return []
    return sorted(set(range(1, max(marks) + 1)) - set(marks))


def _page_subitem_marks(page) -> list:
    """这一页上每一个小问编号出现在哪（编号, x, y），单位磅。

    **必须逐字符取**：教材的两栏常常印在同一行上——「（1）…；（2）…」，
    按行判只看得到行首那个，（2）就漏了。#888 正是这样丢的：原书那一页提取出来
    是 ``（1）（2 3 - 2）（3 6 + 2）；     （2）（3 2 + 48）（18 + 4 3）；`` 一整行。
    ``get_text("dict")`` 只给行首的位置，要每个字的落点得用 ``rawdict``。

    取的是**每个字自己的 bbox**，不是它那个 span 的——一个 span 里塞了左右两栏时，
    span 的框是从左栏起算的，两个编号会拿到同一个 x，右栏那一栏就等于不存在。

    全文搜括号在这里是安全的（跟题干那边相反）：原书页面上 $y_1$ 印成下标
    y₁，不是带括号的；括号里只会是小问编号、题号和区间端点。
    """
    found = []
    for block in page.get_text("rawdict").get("blocks", []):
        if block.get("type") != 0:
            continue
        for line in block.get("lines", []):
            chars = [
                (char.get("c", ""), char.get("bbox"))
                for span in line.get("spans", [])
                for char in span.get("chars", [])
            ]
            flat = "".join(char for char, _ in chars)
            for match in _PRINTED_SUBITEM_MARK.finditer(flat):
                value = int(match.group(1))
                if not 1 <= value <= 20:
                    continue
                head, tail = chars[match.start()][1], chars[match.end() - 1][1]
                if head is None or tail is None:
                    continue
                found.append((value, min(head[0], tail[0]), head[1]))
    return found


def _subitem_claimed_elsewhere(question, number, x, y, page_idx, size, others) -> bool:
    """这个编号是不是其实在**同一份资料的另一张卡**里，只是没并进这一张。

    #1152（九上第 18 页）就是这样：切题把它切成两张卡，（2）在隔壁卡里，
    范围是满宽的，纸面上内容一点没少。这种不许报。

    只看「范围罩没罩住」不够：#888 的（2）正好落在隔壁卡的框里，可隔壁卡是
    另一道题，它题干里根本没有（2）。要连**别的卡题干里也写着这个编号**才算。
    """
    width, height = size
    for other, stem, regions in others:
        if other.pk == question.pk:
            continue
        if number not in [int(value) for value in _SUBITEM_MARK.findall(stem or "")]:
            continue
        for region in regions:
            if region.get("page_idx") != page_idx:
                continue
            bbox = region.get("bbox")
            if not bbox or len(bbox) < 4:
                continue
            if (
                bbox[0] * width / 1000 <= x <= bbox[2] * width / 1000
                and bbox[1] * height / 1000 <= y <= bbox[3] * height / 1000
            ):
                return True
    return False


def _column_lost_numbers(question, missing, printed, mine, page_idx, size, others) -> list[int]:
    """右栏同一高度带里，本卡题干没收下、别的卡也没收下的小问编号。

    判据量的是直接证据——那一行印在哪、谁罩着它：
      · 印在**右边**同一栏排布的位置（紧挨着本卡的右边界，不超过一栏宽）；
      · 纵向落在**本卡这一题的高度带**内（不然会认到下一题的（2））；
      · 这份资料里**没有哪张卡的题干真的收下**它。

    早先用「范围宽度 < 同页中位数 80%」当代理指标，那是间接证据：
    #873 的范围宽 441、#874 只有 330，一模一样的两栏题，只因切题时多框了
    100pt 就一个报一个不报，白漏三张（#873/#948/#949）。

    **不按 missing 取，只按题干里没有的取**：右栏那一列不一定止步于跳号。
    八下 #922 原书是左栏（1）（3）、右栏（2）（4），题干只剩（1）（3）——
    跳号只把（2）算成缺号，（4）在题干里根本没出现过，`_missing_subitem_numbers`
    连门都进不去，于是旗上写「（2）没有读出来」，老师照着补完还是少一条。
    真库 959 张实测：右栏另有编号的 9 张里，8 张属于这一种（#975 是（8））。
    """
    if not mine:
        return []
    right = max(box[2] for box in mine)
    top = min(box[1] for box in mine) - _COLUMN_BAND_PAD
    bottom = max(box[3] for box in mine) + _COLUMN_BAND_PAD
    mine_numbers = {int(value) for value in _SUBITEM_MARK.findall(question.stem or "")}
    lost = []
    for value, x, y in printed:
        if value in mine_numbers:
            continue
        if not right - 5.0 <= x <= right + _COLUMN_GAP_POINTS:
            continue
        if not top <= y <= bottom:
            continue
        if _subitem_claimed_elsewhere(question, value, x, y, page_idx, size, others):
            continue
        lost.append(value)
    return sorted(set(lost))


def reconcile_subitem_column_flags(paper: Paper, dry_run: bool = False) -> int:
    """把「一题的小问排成两栏、只读到左栏」这条兜底补回存量卡。

    这条不是靠猜：先看题干里的小问编号有没有跳号（（1）后面直接是（3）），
    再回原书那一页确认——缺掉的那一行是不是真的印在本卡范围的右边、
    纵向落在本卡这一题的高度带内、而且这份资料里没有任何一张卡收下它。
    两条都成立才是缺陷，缺一条都不报。

    只有「跳号」一条会冤枉人：#1152（九上第 18 页）的小问也确实从（1）跳到（3），
    但那是因为切题把它切成了两张卡，（2）在隔壁卡里，纸面上内容一点没少。

    真库实测（2026-11-04，959 张）：命中 9 张——八下 #873 #874 #888 #922 #948
    #949 #954 #975，九上 #1258，全在两本教材里，试卷一张都没有。
    抽 3 张回原书页面上核对（#948 八下第 77 页、#873 八下第 49 页、
    #949 同页第 2 题），确认右栏那些小问确实印在框外。
    其中 8 张的右栏还多印着比题干最大号更大的编号（#922 是（4）、#975 是（8）），
    旗上一并点名，否则老师照着旗补完还是少一条。

    人工改过字、核对过、已经通过的卡一律跳过（那是人的决定）。
    只提示，不擅自改题干——补上右栏小问得靠重新识读或人工录入。
    """
    source = Path(paper.source_path or "")
    questions = list(paper.questions.filter(processing_mode="auto", body_mode="text").order_by("id"))
    gaps = [(question, _missing_subitem_numbers(question.stem)) for question in questions]
    gaps = [(question, missing) for question, missing in gaps if missing]
    if not source.is_file() or not gaps:
        return 0

    import pymupdf as fitz

    others = [(question, question.stem, question.regions or []) for question in questions]
    printed: dict[int, list] = {}
    changed = 0
    with fitz.open(source) as pdf:
        for question, missing in gaps:
            if _figure_decision_protected(question):
                continue
            if any(str(flag).startswith(SUBITEM_GAP_PREFIX) for flag in (question.flags or [])):
                continue
            regions = question.regions
            if not isinstance(regions, list) or not regions:
                continue
            page_idx = regions[0].get("page_idx")
            if not isinstance(page_idx, int) or not 0 <= page_idx < len(pdf):
                continue
            page = pdf[page_idx]
            width, height = page.rect.width, page.rect.height
            # 框是**每张卡自己的**，不能按页缓存——同一页上左边那张和右边那张
            # 各有各的范围。缓存的只有页面本身。
            mine = [
                (
                    region["bbox"][0] * width / 1000,
                    region["bbox"][1] * height / 1000,
                    region["bbox"][2] * width / 1000,
                    region["bbox"][3] * height / 1000,
                )
                for region in regions
                if region.get("page_idx") == page_idx
                and isinstance(region.get("bbox"), list)
                and len(region["bbox"]) >= 4
            ]
            if page_idx not in printed:
                printed[page_idx] = _page_subitem_marks(page)
            lost = _column_lost_numbers(question, missing, printed[page_idx], mine, page_idx, (width, height), others)
            if not lost:
                continue
            # 拿题干里**全部**的小问编号报首尾：只取前 len(lost) 个的话，
            # 「（1）（3）」缺（2）会写成「从（1）跳到（1）」，老师看不出该补哪一条。
            present = [int(value) for value in _SUBITEM_MARK.findall(question.stem or "")]
            labels = "、".join(f"（{value}）" for value in lost)
            question.flags = [
                *(question.flags or []),
                f"{SUBITEM_GAP_PREFIX}（{present[0]}）跳到（{present[-1]}），{labels}没有读出来；"
                "原书把这一题排成左右两栏，请对照原卷把右栏的小问补上",
            ]
            if question.state in {Question.State.GREEN, Question.State.YELLOW}:
                question.state = Question.State.YELLOW
            if not dry_run:
                _invalidate_approval(question)
                question.save()
            changed += 1
    return changed


_FIGURE_NUMBER = re.compile(r"图\s*(\d+)\s*[-—.．]\s*(\d+)")
_FIGURE_CAPTION_LINE = re.compile(r"^\s*图\s*\d+\s*[-—.．]\s*\d+\s*$")
# 编号一般离图框底几 pt。给到 30pt 是因为纸面上还留着行距，实测 41 处全在 2~11pt。
_CAPTION_GAP_POINTS = 30.0


def _page_figure_captions(page) -> dict:
    """这一页上每一行「图 N-M」编号的位置，单位磅。

    按**行**取，不是按块。PyMuPDF 会把挨得近的几行并进同一个块——
    教材上并排印「图 4-2」「图 4-3」时就是一个块，照块判两条都会漏掉。

    只认整行就是编号的行。「例 1 确定图 4-1 中路灯灯泡所在的位置。」那种
    一整句正文里带编号的行不认——那是题干自己在指路，不是图的编号。
    把正文当成编号，会把本来没问题的图也挂上提示。
    """
    found: dict[str, list] = {}
    for block in page.get_text("dict").get("blocks", []):
        if block.get("type") != 0:
            continue
        for line in block.get("lines", []):
            key = _figure_number_key("".join(span.get("text", "") for span in line.get("spans", [])))
            if key and _FIGURE_CAPTION_LINE.match("".join(span.get("text", "") for span in line.get("spans", []))):
                x0, y0, x1, y1 = line["bbox"]
                found.setdefault(key, []).append((float(x0), float(y0), float(x1), float(y1)))
    return found


def _figure_number_key(text: str) -> str:
    """一个文本块里那个「图 4-1」的编号；认不出就是空串。

    连字符有半角、有一字线、还有句点，编号行上的又常常跟正文挤在同一个块里，
    不归一就永远配不上对。
    """
    keys = _figure_number_keys(text)
    return keys.pop() if len(keys) == 1 else ""


def _figure_number_keys(text: str) -> set:
    """题干里点名的所有图号。一道题可以点名好几张（九上 #1301 的图 3-7/3-8/3-9），
    只认第一个会把另外两张的缺失漏掉。"""
    return {f"{int(match.group(1))}-{int(match.group(2))}" for match in _FIGURE_NUMBER.finditer(text or "")}


def reconcile_figure_caption_flags(paper: Paper, dry_run: bool = False) -> int:
    """把「题干点名的图号被切在框外」这条兜底补回存量卡。

    教材在图的正下方印一行「图 4-1」，题干照这个编号指路：九上第 127 页
    「例 1 确定图 4-1 中路灯灯泡所在的位置。」识读给的图框只圈住照片本身，
    编号是另一个文本块，于是差 2~11pt 落在框外。成品卷上那行字没了，
    两条导出路线都一样——配图是入库时切好的，PDF 和 Word 用的都是同一张。

    判定不看猜：① 题干里点名了具体图号（图 N-M，纯「如图」不算，那没有编号可丢）；
    ② 原书同一页上、这张图的左右范围内、框底下方 30pt 以内，确实印着那一行编号；
    ③ 这道题的所有配图里都没带上它。①②③ 都成立才是缺陷，缺一条都不报。

    真库实测（2026-11-04，959 张）：42 张卡命中，全部在两本教材里，试卷一张都没有
    （试卷不印这种编号）。编号落在框底下方 2~18pt，一条不多一条不少。抽 3 张回原书
    页面上核对（#1395 图 4-1、#1050 图 9-35、#1146 图 1-5），确认编号都印在框外。

    一题里点名两张以上图号时才把绿卡转黄：那种题印出来是两张没有编号的图，
    学生分不清哪张是哪张。只有一张图的时候，编号只是少了个标签，图本身不糊，
    挂一句提示就够了，不必把 40 张卡从绿转黄（真库里只有 #1145 一张因此转黄）。
    """
    source = Path(paper.source_path or "")
    if not source.is_file():
        return 0
    if not any(_figure_number_key(question.stem or "") for question in paper.questions.only("id", "stem")):
        return 0

    import pymupdf as fitz

    changed = 0
    with fitz.open(source) as pdf:
        captions: dict[int, dict] = {}
        sizes: dict[int, tuple] = {}
        for question in paper.questions.filter(processing_mode="auto", body_mode="text").order_by("id"):
            if _figure_decision_protected(question):
                continue
            if any(str(flag).startswith(figure_policy.FIGURE_CAPTION_PREFIX) for flag in (question.flags or [])):
                continue
            named = _figure_number_keys(question.stem or "")
            figures = [figure for figure in (question.figures or []) if figure.get("bbox")]
            if not named or not figures:
                continue

            cuts = []
            for figure in figures:
                page_idx = figure.get("page_idx")
                if not isinstance(page_idx, int) or not 0 <= page_idx < len(pdf):
                    continue
                if page_idx not in captions:
                    page = pdf[page_idx]
                    captions[page_idx] = _page_figure_captions(page)
                    sizes[page_idx] = page.rect.width, page.rect.height
                width, height = sizes[page_idx]
                x0, y0, x1, y1 = figure["bbox"]
                cuts.append((page_idx, x0 * width / 1000, y0 * height / 1000, x1 * width / 1000, y1 * height / 1000))
            if not cuts:
                continue

            missing = [
                number
                for number in sorted(named)
                if not _caption_is_cut_out(cuts, captions, number)
                and _caption_owner(cuts, captions, number) is not None
            ]
            if not missing:
                continue

            labels = "、".join(f"图 {number}" for number in missing)
            question.flags = [
                *(question.flags or []),
                f"{figure_policy.FIGURE_CAPTION_PREFIX}（{labels}）；原书把它印在图下方，"
                "被切在框外，请核对，或把配图的框往下拉一点",
            ]
            if len(missing) >= 2 and question.state in {Question.State.GREEN, Question.State.YELLOW}:
                question.state = Question.State.YELLOW
            if not dry_run:
                _invalidate_approval(question)
                question.save()
            changed += 1
    return changed


def _caption_inside(x0: float, y0: float, x1: float, y1: float, box) -> bool:
    cx0, cy0, cx1, cy1 = box
    return cx0 < x1 and x0 < cx1 and cy0 < y1 and y0 < cy1


def _caption_is_cut_out(cuts, captions, number: str) -> bool:
    """这道题已经有哪张配图把编号带上去了。

    一个图号可能被同一题的下一张图框住（教材里两图共用一个编号的情况），
    那样就不算丢。
    """
    for page_idx, x0, y0, x1, y1 in cuts:
        for box in captions.get(page_idx, {}).get(number, []):
            if _caption_inside(x0, y0, x1, y1, box):
                return True
    return False


def _caption_owner(cuts, captions, number: str):
    """这个编号该属于哪张图：同一页、左右对得上、且就印在框底下方不远处。"""
    best = None
    for page_idx, x0, _y0, x1, y1 in cuts:
        for box in captions.get(page_idx, {}).get(number, []):
            cx0, cy0, cx1, cy1 = box
            gap = cy0 - y1
            if not -2.0 <= gap <= _CAPTION_GAP_POINTS:
                continue
            if cx1 < x0 - 40 or cx0 > x1 + 40:
                continue
            if best is None or gap < best[0]:
                best = (gap, box)
    return best[1] if best else None


def trim_book_example_solutions_locally(paper: Paper) -> dict[str, int]:
    """Shorten already-read textbook examples without touching other cards.

    This narrow maintenance path is useful when a book has recoverable cards in
    its recycle bin and a full re-segmentation is intentionally blocked.  It
    never calls a reader, changes groups, restores/deletes cards, or updates a
    protected human/published card.
    """

    if paper.material_type != Paper.MaterialType.BOOK:
        raise RuntimeError("只有教材任务需要去除例题解答")
    if paper.questions.filter(state__in=[Question.State.WAITING, Question.State.READING]).exists():
        raise RuntimeError("仍有题卡正在识读；完成后才能本地去除例题解答")
    groups = list(paper.question_groups.order_by("sequence", "id"))
    if not groups:
        raise RuntimeError("这项教材任务没有稳定题组")
    blocks, desired, _notes, _diagnostics = _collect_segmentation_items(
        paper, groups, locate_gaps=False, page_store=PageStore(paper)
    )
    examples = [
        item
        for item in desired
        if item.get("source_kind") == Question.SourceKind.EXAMPLE
        and isinstance(item.get("segmentation"), dict)
        and item["segmentation"].get("solution_trimmed") is True
    ]
    counts = {"found": len(examples), "trimmed": 0, "unchanged": 0, "protected": 0, "unsafe": 0}
    with transaction.atomic():
        active = list(
            Question.objects.select_for_update()
            .filter(paper=paper, source_kind=Question.SourceKind.EXAMPLE, source_anchor_seq__isnull=False)
            .select_related("group")
            .prefetch_related("publications")
        )
        by_anchor: dict[int, list[Question]] = defaultdict(list)
        for question in active:
            if question.source_anchor_seq is not None:
                by_anchor[question.source_anchor_seq].append(question)
        for item in examples:
            anchor_seq = item.get("source_anchor_seq")
            matches = by_anchor.get(anchor_seq, []) if isinstance(anchor_seq, int) else []
            if len(matches) != 1:
                counts["unsafe"] += 1
                continue
            question = matches[0]
            if _question_range_is_human_protected(question):
                counts["protected"] += 1
                continue
            solution_text_present = _saved_example_solution_text_present(question)
            old_candidate_keys = {
                key for candidate in (question.figure_candidates or []) if (key := candidate_key(candidate)) is not None
            }
            new_candidate_keys = {
                key
                for candidate in (item.get("figure_candidates") or [])
                if (key := candidate_key(candidate)) is not None
            }
            if (
                question.regions == item.get("regions")
                and not solution_text_present
                and old_candidate_keys == new_candidate_keys
            ):
                counts["unchanged"] += 1
                continue
            if not _solution_only_shortening(question, item, blocks):
                counts["unsafe"] += 1
                continue
            _apply_local_solution_shortening(
                question,
                item,
                group=item["group"],
                regions=item["regions"],
                candidates=_label_candidates(item.get("figure_candidates") or []),
            )
            counts["trimmed"] += 1
        if counts["trimmed"]:
            paper = Paper.objects.select_for_update().get(pk=paper.pk)
            paper.notes = [
                *(paper.notes or []),
                f"教材例题：{counts['trimmed']} 张已在本地去除“分析/解答/证明”尾部；沿用已有题干识读，未调用模型。",
            ]
            paper.save(update_fields=["notes", "updated_at"])
    return counts


def _region_position(regions: list[dict] | None) -> float:
    """Comparable source position used only to pair repeated display numbers.

    A question number is not an identity: books routinely restart at 1, and OCR
    may miss the boundary that should have created a new group.  Pairing each
    new slice with the nearest still-unmatched old slice preserves distinct
    cards and their UUIDs instead of repeatedly overwriting one dictionary row.
    """

    if not regions:
        return 1e30
    first = regions[0] if isinstance(regions[0], dict) else {}
    bbox = first.get("bbox") if isinstance(first, dict) else None
    if not isinstance(bbox, (list, tuple)) or len(bbox) < 2:
        return 1e30
    page = first.get("page_idx", 0) if isinstance(first, dict) else 0
    try:
        x, y = float(bbox[0]), float(bbox[1])
        return float(page) * 1_000_000.0 + y * 1_000.0 + x
    except (TypeError, ValueError, IndexError):
        return 1e30


def _label_candidates(candidates: list[dict]) -> list[dict]:
    return [{"label": str(index), **candidate} for index, candidate in enumerate(candidates, start=1)]


def candidates_in(paper: Paper, regions: list[dict]) -> list[dict]:
    found = [
        {"seq": block.seq, "page_idx": block.page_idx, "bbox": block.bbox}
        for block in paper.blocks.filter(type__in=segment.FIGURE_TYPES)
        if block.bbox and segment.figure_in_regions(block.page_idx, block.bbox, regions)
    ]
    return _label_candidates(found)


# ---------------------------------------------------------------- 3. 读题


def _table_check_flag(stem: str, mineru_tables: list[str], assignments: dict) -> str:
    """Check a table the reader wrote out against MinerU's own table.

    The prose check leaves tables out, so a written table is only trusted when
    MinerU recognised the same cells.  Empty cells (to be filled in) and the
    order of cells do not matter; a changed number does.
    """
    written = [textnorm.witness_key(cell) for cell in tables.cell_texts(stem)]
    written = sorted(cell for cell in written if cell)
    if not tables.has_table(stem):
        if any(role == "table" for role in (assignments or {}).values()):
            return "识读说原卷有表格，但题干里没有写出表格，请对照原卷补上"
        return ""
    printed = sorted(
        key
        for value in mineru_tables
        for row in tables.parse_html(value)
        for cell in row
        if (key := textnorm.witness_key(cell["text"]))
    )
    if not printed:
        return "题干里的表格只有一次识读，请对照原卷逐格核对"
    if written != printed:
        from collections import Counter

        differ = sum(((Counter(written) - Counter(printed)) + (Counter(printed) - Counter(written))).values())
        return f"表格里约有 {differ} 格和 MinerU 识别的不一样，请对照原卷逐格核对"
    return ""


def _figure_slots(reading: dict | None) -> set[str]:
    """主读者明确归到题干或 A–D 的候选图槽位。"""
    return {
        role
        for role in ((reading or {}).get("figures") or {}).values()
        if role == "stem" or role in readers.OPTION_KEYS
    }


def _without_inferred_figure_text(reading: dict | None, figure_reading: dict | None) -> dict | None:
    """配图内容以裁图为准，不采用模型生成的选项说明或 Markdown 表格。

    只有完整的括号式图片说明，或已知的严格数轴说明句式才会删除。不能仅凭
    主读者把文字留空，就删除另一读者识别到的任意文字；图旁仍可能有必须保留
    的印刷字。归到题干的 Markdown 表格只保留裁图。返回清理后的副本，原始
    read_a/read_b/read_c 仍原样留作审计。
    """
    if reading is None:
        return None
    slots = _figure_slots(figure_reading)
    option_slots = slots & set(readers.OPTION_KEYS)
    primary_options = (figure_reading or {}).get("options") or {}
    # 至少找到一个选项图，且主读 A–D 全空，是“纯图片选择题”的强证据。
    # 这时次读未绑定槽位里的严格图片说明也要清理；稍后会为这些未绑定图加黄旗。
    pure_figure_choice = bool(option_slots) and not any(
        str(primary_options.get(slot, "")).strip() for slot in readers.OPTION_KEYS
    )
    # 纯图片选择题检查全部 A–D；混合题只检查已经绑定裁图的槽位。实际删除
    # 仍须通过严格说明模式，因此“向右”等真实短语不会因主读漏字而被清掉。
    eligible_slots = set(readers.OPTION_KEYS) if pure_figure_choice else option_slots
    remove = {
        slot for slot in eligible_slots if readers.is_figure_description((reading.get("options") or {}).get(slot, ""))
    }
    stem = reading.get("stem", "")
    table_removed = False
    # A table the reader wrote out and marked "表格" is question text.  Only a
    # table re-typed from a crop that is still bound as a picture is a copy.
    wrote_tables = any(role == "table" for role in ((figure_reading or {}).get("figures") or {}).values())
    if "stem" in slots and not wrote_tables:
        stem, table_removed = readers.strip_markdown_tables(stem)
    if not remove and not table_removed:
        return reading
    cleaned = dict(reading)
    cleaned["stem"] = stem
    cleaned["options"] = {key: value for key, value in (reading.get("options") or {}).items() if key not in remove}
    if remove:
        cleaned["figure_descriptions"] = sorted(
            set(cleaned.get("figure_descriptions") or []) | remove, key=lambda slot: (slot != "stem", slot)
        )
    cleaned["unclear"] = "[?]" in cleaned.get("stem", "") or any(
        "[?]" in value for value in cleaned["options"].values()
    )
    return cleaned


FLAG_LOCATED_WITHOUT_NUMBER = "截图里没有看到这道题的题号，题目开头可能被切掉了，请点“调整范围”检查"
# 看图识读交了一张白卷：题干一个字都没有，而卡会是绿的，谁都看不出来少了这道题。
# 与 FLAG_MINERU_DRAFT_EMPTY 是两回事——那条只管“不用看图模型、题面全用 MinerU 初稿”
# 的路径，这里管的是模型看过图却什么都没读出来的情形。
FLAG_EMPTY_STEM = "这道题的题干一个字都没有读出来，请对照原卷截图把题目录进去"
# 识读对着正常的截图回了一句「（无法识别图片内容）」。它自己说了「题型未知 +
# 内容类型未知」，卡上留下的却是这句话，而卡是绿的——用户会以为这题没内容。
# 202510 答案版第 18 题：范围里 1857 字印刷正文完整存在，题干只有 10 个字。
# 判据是【题型】和【内容类型】同时为「未知」；只看内容类型会误伤 48周第 12、21
# 题（那两张题面读得好好的，只是内容类型判成未知）。
FLAG_UNREADABLE_STEM = "识读没能读出这道题的内容，卡上留下的是它「无法识别」的原话，请对照原卷截图把题目录进去"
# AI 助手读题（不用看图模型）：题面是 MinerU 自己识别的文字，等 AI 助手或使用者对照原卷核对。
FLAG_MINERU_DRAFT = "题面是 MinerU 识别的初稿，还没有看图核对；请对照原卷截图逐字核对、编辑"
FLAG_MINERU_DRAFT_EMPTY = "MinerU 没认出这道题的文字，请对照原卷截图把题目录进去"
FLAG_READERS_DOWN = (
    "看图读题的服务这会儿用不了（多半是当天的免费额度用完了），先用了 MinerU 的初稿；"
    "额度恢复后点“重新识读”，或者对照原卷直接编辑"
)
# 原卷在题后面印着答案，誊录提示词只读题面、根本没有答案这一栏，识读回来
# 的卡上永远是空的，界面还照实写着「原卷未提供答案与解析。」——一句假话。
# 整条就是一个字母的选择题会自动填上；其余只提示，不替人抄。
FLAG_PRINTED_ANSWER = "原卷在这道题后面印着答案，卡上还没有；请对照原卷把它抄进答案栏（原卷没印答案就不用管）"
# Saving the text answers these; they must not survive an edit.
TEXT_DRAFT_FLAGS = (FLAG_MINERU_DRAFT, FLAG_MINERU_DRAFT_EMPTY, FLAG_READERS_DOWN)
_LEADING_NUMBER = r"^\s*(?:第\s*)?{number}\s*(?:题)?\s*[.．、,，:：)）]\s*"


def _reading_order(blocks: list[dict], regions: list[dict]) -> list[dict]:
    """The card's content blocks as a reader sees them: region by region, top
    to bottom, and left to right within a line.  MinerU's own order (seq) is
    sometimes wrong inside one question (a sub-question before the question's
    first line), and a single question crop is laid out as plain lines."""
    placed = []
    for block in blocks:
        kind, bbox = block.get("type"), block.get("bbox")
        if not bbox or kind in segment.NON_CONTENT or kind in {"image", "chart"}:
            continue
        index = next(
            (
                position
                for position, region in enumerate(regions)
                if segment.center_in_regions(int(block["page_idx"]), bbox, [region])
            ),
            None,
        )
        if index is not None:
            placed.append((index, block))
    placed.sort(key=lambda item: (item[0], item[1]["bbox"][1], item[1]["bbox"][0]))
    rows: list[list] = []  # [region index, top, bottom, blocks]
    for index, block in placed:
        top, bottom = block["bbox"][1], block["bbox"][3]
        if rows and rows[-1][0] == index:
            row = rows[-1]
            overlap = min(bottom, row[2]) - max(top, row[1])
            if overlap > 0.5 * max(1.0, min(bottom - top, row[2] - row[1])):
                row[1], row[2] = min(row[1], top), max(row[2], bottom)
                row[3].append(block)
                continue
        rows.append([index, top, bottom, [block]])
    return [block for row in rows for block in sorted(row[3], key=lambda item: item["bbox"][0])]


def mineru_draft(blocks: list[dict], table_html: dict[int, str], regions: list[dict]) -> str:
    """MinerU's own text for a card, in reading order: prose as is, display
    formulas as $…$, tables as Markdown.  The draft an AI assistant (or the
    teacher) checks against the crop when no vision model reads."""
    lines = []
    for block in _reading_order(blocks, regions):
        kind = block.get("type")
        if kind == "table":
            seq = block.get("seq")
            html = table_html.get(seq) if isinstance(seq, int) else None
            text = tables.to_text(html) if html else ""
        elif kind == "equation":
            formula = " ".join(str(block.get("text") or "").replace("$$", " ").split())
            text = f"${formula}$" if formula else ""
        else:
            text = str(block.get("text") or "").strip()
        if text:
            lines.append(text)
    return "\n".join(lines)


_BARE_OPTION_LETTERS = re.compile(r"(?:^|\s)[A-H]\s*[.．、:：]\s*(?=[A-H]\s*[.．、:：]|$)", re.M)


def _draft_figure_guess(stem: str, options: dict, candidates: list[dict]) -> dict[str, str]:
    """Without a vision model, attach a figure only in the plain case: the
    wording asks for one (如图…), the crop holds exactly one picture, and every
    option is printed as text.  Anything else is left for the reviewer."""
    if len(candidates) != 1 or not has_figure_cue(stem, options):
        return {}
    # “A. B. C. D.” with nothing after the letters: the options are pictures.
    if _BARE_OPTION_LETTERS.search(stem) or (options and not all(str(value).strip() for value in options.values())):
        return {}
    return {str(candidates[0]["label"]): "stem"}


def assistant_draft(snapshot: dict) -> dict:
    """A card for AI-assistant reading: MinerU's text, split into stem and
    options, yellow until someone checks it against the crop."""
    number = snapshot["number"]
    text = textnorm.fix_symbols(str(snapshot.get("draft") or "").strip())
    text = re.sub(_LEADING_NUMBER.format(number=number), "", text, count=1)
    stem, options = readers.split_inline_options(text)
    tidied = prose.tidy_fields(
        {"stem": stem, "options": options, "question_type": snapshot.get("question_type") or "unknown"}
    )
    stem, options, origin = tidied["stem"], tidied["options"], tidied["origin"]
    kind = qtypes.with_section(
        qtypes.infer(tidied.get("question_type") or snapshot.get("question_type") or "unknown", stem, options),
        snapshot.get("section"),
    )
    candidates = [candidate for candidate in snapshot.get("candidates") or [] if candidate.get("label")]
    labels = {str(candidate["label"]): candidate for candidate in candidates}
    assignments = _draft_figure_guess(stem, options, candidates)
    if assignments:
        assignments = _resolve_automatic_figure_assignments(
            stem=stem, options=options, kind=kind, candidates=candidates, assignments=assignments
        )
    figures = without_automatic_textbook_badges(
        [
            {"slot": role, "page_idx": labels[label]["page_idx"], "bbox": labels[label]["bbox"], "source": "auto"}
            for label, role in assignments.items()
            if label in labels and role == "stem"
        ]
    )
    review = automatic_review(
        stem=stem, options=options, candidate_labels=set(labels), assignments=assignments, figures=figures
    )
    flags = list(snapshot.get("segmentation_flags") or [])
    flags.append(FLAG_MINERU_DRAFT if stem else FLAG_MINERU_DRAFT_EMPTY)
    return {
        "read_a": {"engine": "MinerU", "stem": stem, "options": options, "draft": True, "figures": assignments},
        "read_b": {},
        "read_c": {},
        "stem": stem,
        "options": options,
        "origin": origin,
        "question_type": kind,
        "text_source": "mineru",
        "figures": figures,
        "figure_review": review,
        "foreign_figures": [],
        "flags": flags,
        "error": "",
        "state": Question.State.YELLOW,
    }


WITNESS_FLAG_PREFIX = "AI 识读与 MinerU 原始文字有差异，请对照原卷："
OBJECTION_FLAG_PREFIX = "两次识读一致，但 MinerU 在这里读法不同，再看一次也不能确定："  # legacy cards


ARBITER_OBJECTION_FLAG_PREFIX = "第三次识读裁决后，MinerU 在这里读法仍不同，再看一次也不能确定："  # legacy cards


def _objection_flag(spots: list[dict], prefix: str = OBJECTION_FLAG_PREFIX) -> str:
    shown = "；".join(f"…{s['before']}【{s['reading']}】{s['after']}…（MinerU：{s['mineru']}）" for s in spots[:3])
    more = f" 等 {len(spots)} 处" if len(spots) > 3 else ""
    return f"{prefix}{shown}{more}，请对照原卷"


def _located_spots(spots: list[dict], blocks: list[dict] | None) -> list[dict]:
    """The spots a person must check, each with the MinerU box to look at (when found)."""
    located = []
    for index, spot in enumerate(spots, 1):
        entry = {
            "n": index,
            **{key: spot[key] for key in ("reading", "mineru", "before", "after", "at") if key in spot},
        }
        box = textnorm.spot_block(spot, blocks or [])
        if box:
            entry.update(box)
        located.append(entry)
    return located


def spot_record(read_c) -> dict | None:
    """The record that holds the checked spots (the arbiter keeps its own reading on top)."""
    if not isinstance(read_c, dict):
        return None
    check = read_c.get("objection_check")
    return check if isinstance(check, dict) else read_c


def _mark_spot_text(update: dict, stem: str, options: dict) -> None:
    """Where each spot to check is in the final text (field, start, end), for the card to mark."""
    record = spot_record(update.get("read_c"))
    if not record or not isinstance(record.get("doubtful"), list):
        return
    marked = []
    for spot in record["doubtful"]:
        entry = {key: value for key, value in dict(spot).items() if key not in ("field", "start", "end", "text")}
        found = textnorm.spot_place(stem, options or {}, spot)
        if found:
            field, start, end = found
            text = stem if field == "stem" else str((options or {}).get(field) or "")
            entry.update(field=field, start=start, end=end, text=text[start:end])
        marked.append(entry)
    record["doubtful"] = marked


OBJECTION_PREFIXES = (WITNESS_FLAG_PREFIX, OBJECTION_FLAG_PREFIX, ARBITER_OBJECTION_FLAG_PREFIX)
SPOT_KEYS = ("n", "reading", "mineru", "page_idx", "bbox", "field", "start", "end", "text")


def _has_objection_flag(question: Question) -> bool:
    return any(str(flag).startswith(OBJECTION_PREFIXES) for flag in question.flags or [])


def _derived_spots(question: Question, record: dict) -> list[dict]:
    """The spots of a card read before 1.10.2: the check's open answers, located again."""
    objections = [spot for spot in record.get("objections") or [] if isinstance(spot, dict)]
    answers = record.get("answers")
    if isinstance(answers, list):
        objections = [spot for spot, answer in zip(objections, answers) if answer != "reading"]
    regions = question.regions or []
    pages = sorted({int(region["page_idx"]) for region in regions})
    blocks = (
        [
            {"page_idx": block.page_idx, "bbox": block.bbox, "text": block.text}
            for block in Block.objects.filter(
                paper_id=question.paper_id, page_idx__in=pages, type__in=WITNESS_BLOCK_TYPES
            )
            if isinstance(block.bbox, list) and segment.center_in_regions(block.page_idx, block.bbox, regions)
        ]
        if pages
        else []
    )
    holder = {"doubtful": _located_spots(objections, blocks)}
    _mark_spot_text({"read_c": holder}, question.stem, question.options or {})
    return holder["doubtful"]


def read_c_with_spots(question: Question) -> dict | None:
    """read_c with the flagged spots stored, for a card read before 1.10.2; None when nothing to add.

    read_c is not part of the approved content, so this never touches an approval.
    """
    if not _has_objection_flag(question) or not isinstance(question.read_c, dict):
        return None
    record = spot_record(question.read_c)
    if not record or isinstance(record.get("doubtful"), list):
        return None
    spots = _derived_spots(question, record)
    read_c = deepcopy(question.read_c)
    target = read_c["objection_check"] if isinstance(read_c.get("objection_check"), dict) else read_c
    target["doubtful"] = spots
    return read_c


def check_spots(question: Question) -> list[dict]:
    """The spots the card's “MinerU 读法不同” flag names, with where to compare.

    Each spot carries its number (as in the flag), the MinerU box on the paper
    (page_idx, bbox) and the characters in the card's text (field, start,
    end).  Cards read before 1.10.2 have no stored spots: they are worked out
    from the check's answers and MinerU's blocks.  Nothing once the flag is
    gone (a person edited the text).
    """
    if not _has_objection_flag(question):
        return []
    record = spot_record(question.read_c)
    if not record:
        return []
    spots = record.get("doubtful")
    if not isinstance(spots, list):
        # Normally stored once at start-up (library.tidy_saved_cards); this is the fallback.
        spots = _derived_spots(question, record)
    shown = []
    for spot in spots:
        if not isinstance(spot, dict):
            continue
        item = {key: spot[key] for key in SPOT_KEYS if key in spot}
        field = item.get("field")
        if field:
            text = question.stem if field == "stem" else str((question.options or {}).get(field) or "")
            start, end = item.get("start"), item.get("end")
            if not (isinstance(start, int) and isinstance(end, int) and text[start:end] == item.get("text")):
                for key in ("field", "start", "end", "text"):
                    item.pop(key, None)
        shown.append(item)
    return shown


def _settle_objections(
    final: dict,
    source: str,
    update: dict,
    flags: list[str],
    *,
    witness: str,
    number: int,
    image_url: str,
    primary,
    checker,
    figure_source: dict,
    keep_reading: bool = False,
    blocks: list[dict] | None = None,
) -> tuple[dict, str]:
    """Both vision reads agree, yet MinerU printed other characters at a few
    clean spots (x^3 / x^2, 至少需用 / 至少需要).  The same model reading twice
    repeats its own slips, so each spot gets one neutral either/or look.

    Every spot settled for the reading keeps the card green.  Otherwise the
    text is left as read and the card is yellow with the exact spots, so a
    person decides; the spot check is not trusted to rewrite anything.
    """
    spots = textnorm.witness_objections(final, witness)
    if not spots:
        return final, source
    previous = update.get("read_c") or {}
    evidence = {
        "objections": spots,
        "witness": witness[:4000],
        **({"chosen": previous["chosen"]} if "chosen" in previous else {}),
    }

    prefix = ARBITER_OBJECTION_FLAG_PREFIX if keep_reading else OBJECTION_FLAG_PREFIX

    def record(result: dict) -> None:
        # After an arbiter the third reading itself must stay on record.
        update["read_c"] = {**previous, "objection_check": result} if keep_reading else result

    try:
        engine = readers.arbiter_engine(primary, checker)
        if engine is None:
            raise readers.ReaderError("没有可用的核对模型")
        answers = readers.spot_check(engine, image_url, spots)
    except readers.ReaderError as error:
        # “doubtful”: the spots named in the flag, in its order, with the box
        # on the paper to compare; the card marks them (1.10.2).
        record({**evidence, "error": str(error), "doubtful": _located_spots(spots, blocks)})
        flags.append(_objection_flag(spots, prefix))
        return final, source
    doubtful = [spot for spot, answer in zip(spots, answers) if answer != "reading"]
    record(
        {
            **evidence,
            "engine": engine.label,
            "answers": answers,
            **({"doubtful": _located_spots(doubtful, blocks)} if doubtful else {}),
        }
    )
    if doubtful:
        flags.append(_objection_flag(doubtful, prefix))
    return final, source


def _record_unverified_witness_differences(
    final: dict, update: dict, flags: list[str], *, witness: str, blocks: list[dict] | None = None
) -> None:
    """Expose clear MinerU/vision substitutions for human review without another AI call."""
    spots = textnorm.witness_objections(final, witness)
    if not spots:
        return
    update["read_c"] = {
        "engine": "MinerU",
        "witness": witness[:4000],
        "objections": spots,
        "doubtful": _located_spots(spots, blocks),
        "unverified": True,
    }
    flags.append(_objection_flag(spots, WITNESS_FLAG_PREFIX))


_OPTION_LETTERS = "ABCDEFGH"
# 卷面自己印的大题标题里带这三个词的，那一段就是选择题。这是纸面上写着的事实，
# 不依赖识读模型说什么，所以能当“本来该有选项”的判据。
_CHOICE_SECTION = re.compile(r"选择题|单选题|多选题")


def _option_letters(options: dict, figures: list[dict]) -> set[str]:
    letters = {key for key, value in (options or {}).items() if key in _OPTION_LETTERS and str(value or "").strip()}
    return letters | {
        slot for figure in figures or [] if isinstance(slot := figure.get("slot"), str) and slot in _OPTION_LETTERS
    }


def _option_gaps(options: dict, figures: list[dict]) -> list[str]:
    """Letters missing before the last option (“A、C、D” lacks B).

    A student's tick or cross over an option label made a reader skip that
    option, and the card still went green.  Option images count as present.
    """
    letters = _option_letters(options, figures)
    if not letters:
        return []
    last = _OPTION_LETTERS.index(max(letters))
    return [letter for letter in _OPTION_LETTERS[:last] if letter not in letters]


def _surplus_options(options: dict, figures: list[dict]) -> list[str]:
    """Letters past D: a reader turned a student's scribble into an option.

    Chinese maths multiple-choice papers carry four options.  When a card shows
    A/B/C/D and an E as well, the gap check finds nothing missing, so the card
    went out silently — 胜利初四月考第 8 题 read the handwritten “8/√3” beside the
    options as E, turning a four-option question into a five-option one nobody
    can answer correctly.  Option images count as present, like ``_option_gaps``.
    """
    return sorted(letter for letter in _option_letters(options, figures) if letter > "D")


def _section_choice_without_options(section: str, options: dict, figures: list[dict]) -> bool:
    """The printed section heading says choice, the card carries no option at all.

    Every Chinese maths paper labels its own parts: “一、单选题（本小题共10个小题…）”.
    That heading is on the page, so a card inside it that ends up with no A–D text
    and no option image contradicts the paper itself.  胜利初四月考第 8 题 is the
    live case: the four printed options (A.2m B.2.6m C.3.2m D.3.6m) are all inside
    the crop, but the student crossed out all four letters and the reader called the
    card a fill-in-blank — 0 options, green, no flag, an unanswerable question.

    Two candidate fixes were measured on the real engine and did not work, so they are
    recorded here rather than retried: telling the model the section heading changed
    nothing (3 reads, still 0 options), and adding a rule about crossed-out options
    changed nothing either (1 of 3 reads recovered the four, and that one also invented
    an E).  The gap and surplus checks cannot see this case either — both ask which
    letters the reader expected, and this reader expected none.

    Only the section heading makes “options should exist” knowable without a second
    read, so only that is checked here.  Option images count as options, like
    ``_option_gaps`` and ``_surplus_options``: real pure-image option cards keep an
    empty options dict on purpose and must not be flagged.
    """
    if not _CHOICE_SECTION.search(section or ""):
        return False
    letters = {key for key, value in (options or {}).items() if key in _OPTION_LETTERS and str(value or "").strip()}
    letters |= {
        slot for figure in figures or [] if isinstance(slot := figure.get("slot"), str) and slot in _OPTION_LETTERS
    }
    return not letters


# 卷面自己印的答案/解析标记。带这类标记的卷子（答案版）每一题后面都紧跟答案，
# 题卡的范围一路罩到解析，解析里印的图就会被当成题图挂上去。
_SOLUTION_MARK = re.compile(r"【答案】|【分析】|【解析】|【详解】|【点睛】")
# 只认打印在块**开头**的解析标记。MinerU 会把上一行正文和【答案】并进同一个块
# （202510 答案版第 15 页：「(3)将 ΔABD… 判断点 E_i 是否在该双曲线上【答案】(1)…」，
# 标记在偏移 125 处）。按块顶裁会把上面那行题目连同它一起切掉——第 24 题的第 (3)
# 小问就是这么丢的，而卡是绿的。全库这种并块只有两处，两处都在并块的中间。
_SOLUTION_MARK_AT_START = re.compile(r"^\s*(?:【答案】|【分析】|【解析】|【详解】|【点睛】)")


def _figures_below_solution(blocks: list[dict] | None, figures: list[dict]) -> int:
    """Figures printed below the paper's own 【答案】/【解析】 marker.

    答案版本卷子上，题目本身印几张图，解析里还会再印几张。切题范围罩到解析，
    那些图就被当成题图挂上去：202510胜利初四数学答案版本第 25 题原卷只有图1、图2，
    卡上挂了 4 张（多出的两张出自详解），而且是绿的，没有任何提示。

    只数印在标记**下方**的图：题目自己的图在标记上方。同一个卷子上的正常试卷不含
    这些标记，一道题自己也不该有图落在自己的解析后面，所以这条判据很窄——
    10 份正常试卷 0 命中，答案版那份咬到 6 张，其中 4 张原本是绿的。

    ``witness_blocks`` 只收 type 为 text/title/list 且中心在卡范围内的块，
    【答案】这类标记印成正文块，实测确实在里面（判据恒不命中是最常见的假绿）。
    """
    marks = [
        block
        for block in blocks or []
        if _SOLUTION_MARK.search(str(block.get("text") or "").strip()) and block.get("bbox")
    ]
    if not marks or not figures:
        return 0
    first = min(marks, key=lambda block: (int(block["page_idx"]), float(block["bbox"][1])))
    top = float(first["bbox"][1]) + 1
    return sum(
        1
        for figure in figures or []
        if int(figure.get("page_idx", -1)) == int(first["page_idx"])
        and float((figure.get("bbox") or [0, 0, 0, 0])[1]) > top
    )


# 解析标记上方至少留这么多版面单位（0–1000，约 9mm）才算这段里还有正文；
# 留不下就说明整段都是解析（例如答案版第 18 题跨页那一段：第 9 页第 4 个单位
# 就是【答案】），整段丢掉，别把整版解答塞进给模型的那张图。
_SOLUTION_CUT_MIN = 30.0


def _reading_regions(snapshot: dict) -> list[dict]:
    """送给识读的那张图，只留到卷面自己的【答案】/【解析】标记之前。

    答案版卷子（和练习册）每一题后面都紧跟着答案，切题范围一路罩到下一道题，
    于是发进模型的图八成是解答文字。202510 答案版第 18 题那张 1862x1614 里
    80% 是【答案】【解析】，识读对着它回了「（无法识别图片内容）」——那张图
    原样重发两次都读对了，所以问题出在图太大，不是图看不清。

    真卷实测（答案版 6 道，含第 18 题和范围最短、最长的两道）：裁完之后 6 张卡
    的识读结果与卡上现有题干逐字一致，而图的高度少了 2.9–14.8 倍，字节数
    170K→41K、200K→21K、399K→81K。

    只有卡上存的范围内、中心落在里面的文字块算数（``witness_blocks``），普通
    试卷上没有这些标记，这一步就是原样返回。裁的只是给模型看的那张图：卡上存的
    范围、配图候选、旗标判据全都按原范围走。
    """
    regions = snapshot.get("regions") or []
    blocks = snapshot.get("witness_blocks") or []
    if not regions or not blocks:
        return regions
    trimmed = []
    for region in regions:
        rx0, ry0, rx1, ry1 = (float(value) for value in region["bbox"])
        cut = None
        for block in blocks:
            if int(block.get("page_idx", -1)) != int(region["page_idx"]):
                continue
            box = block.get("bbox")
            if not _SOLUTION_MARK_AT_START.match(str(block.get("text") or "")) or not box:
                continue
            bx0, by0, bx1, by1 = (float(value) for value in box)
            if not (rx0 < bx1 and bx0 < rx1 and ry0 < by1 and by0 < ry1):
                continue
            if cut is None or by0 < cut:
                cut = by0
        if cut is None:
            trimmed.append({"page_idx": region["page_idx"], "bbox": [rx0, ry0, rx1, ry1]})
        elif cut - ry0 >= _SOLUTION_CUT_MIN:
            trimmed.append({"page_idx": region["page_idx"], "bbox": [rx0, ry0, rx1, cut - 2.0]})
    return trimmed or regions


def _unclassified_below_solution(
    blocks: list[dict] | None, candidates: list[dict] | None, assignments: dict
) -> tuple[int, int]:
    """还没归类的候选图里，有几个印在卷面自己的【答案】/【解析】之后。返回（其中，合计）。

    答案版卷子上切题范围一路罩到下一道题，解析里印的图也成了候选框。给识读的图
    裁到解析之前之后（``_reading_regions``），模型再看不见这些框，它们就一直
    「没归类」，卡上挂的那句「原卷可能有图没有被找到」会让人以为题目缺图——
    其实那张图印在答案里，本来就不该并进来（202510 答案版第 5、11、13、25 题）。
    """
    marks = [
        block
        for block in blocks or []
        if _SOLUTION_MARK.search(str(block.get("text") or "").strip()) and block.get("bbox")
    ]
    known = {str(label) for label in (assignments or {})}
    pending = [
        c for c in candidates or [] if isinstance(c, dict) and str(c.get("label")) not in known and c.get("bbox")
    ]
    if not marks or not pending:
        return 0, len(pending)
    tops = [(int(m["page_idx"]), float(m["bbox"][1])) for m in marks]
    below = sum(
        1
        for c in pending
        if any(page == int(c.get("page_idx", -1)) and float(c["bbox"][1]) > top for page, top in tops)
    )
    return below, len(pending)


_SECTION_KIND_COMPARE = ("fill_blank", "free_response")
# 坐标缺一格：左边空着而右边有数，或左边有数而右边直接是右括号。
# 两边都空（待填的答案括号）不算，所以逗号两边各要求一个数。
_COORDINATE_EMPTY_LEFT = re.compile(r"[(（]\s*(?:\\[ ,]*)?[,，]\s*[-+−]?\s*\d")
_COORDINATE_EMPTY_RIGHT = re.compile(r"[-+−]?\s*\d\s*(?:\\[ ,]*)?[,，]\s*(?:\\[ ,]*)?[)）]")
# 只认「二、填空题」「三、解答题」这种大题标题开头的写法：括号里顺带提一句
# 「含填空」不算，否则一道解答题只要提到填空二字就会被判成冲突。
_HEADING_KIND = re.compile(
    r"^[一二三四五六七八九十]+\s*[、.．]\s*"
    r"(填空题|解答题|计算题|证明题|应用题|判断题|综合题|作图题)"
)


def _section_kind_conflict(section: str | None, kind: str | None) -> tuple[str, str] | None:
    """卷面的大题标题说这一段是填空题，卡上却是解答题（或反过来）。返回（应有，卡上）。

    ``qtypes.with_section`` 只在选择题内部按标题定单选/多选，非选择题之间它按设计
    不动：标题是硬证据，但把一张判对的卡改错同样麻烦，所以只提示、不擅自改。

    真卷量过（11 份卷子）：标题写着填空题或解答题的 133 张卡里只有 3 张对不上——
    胜利初四月考第 13 题（题干末尾是「等于____米」，是填空却判成解答）、
    第 16 题（「计算：…」判成填空）、胜利初一第 17 题（「把下列各数填入它所属的
    集合内，(1)(2)(3)」判成填空）。三张都是绿的，没有任何提示。
    """
    match = _HEADING_KIND.match(str(section or "").strip())
    printed = qtypes.from_words(match.group(1)) if match else "unknown"
    current = str(kind or "unknown")
    if printed in _SECTION_KIND_COMPARE and current in _SECTION_KIND_COMPARE and printed != current:
        return qtypes.label(printed), qtypes.label(current)
    return None


def _broken_coordinate(text: str) -> str:
    """题干里那个只读到一半的坐标，返回它本身；没有就返回空串。

    坐标的两个数必须都在，缺一格就说明识读在那儿掉了一笔。
    202510 胜利初四月考第 23 题：原卷上清清楚楚印着「(-1,0)」，MinerU 也读对了，
    识读却写成 ``$( \\ ,-1.0)$``——左边那格空了、右边多了个小数点。这张卡已经有
    「AI 与 MinerU 有差异」的提示，但那四处说的是「得/到」「抛物线 r/V」，坐标不在
    里面，照样会被原样印进组卷卷面。

    右边那格空（``,)``）同样算，但两格都空（``（  ，  ）``）是待填的答案括号，不算：
    所以要求逗号后面紧跟着一个数。全库 241 张卡只命中这一张。
    """
    body = str(text or "")
    for pattern in (_COORDINATE_EMPTY_LEFT, _COORDINATE_EMPTY_RIGHT):
        if hit := pattern.search(body):
            return hit.group(0)
    return ""


_FIGURE_CUE = re.compile(r"(如图|下图|上图|右图|左图|图中|图里|图示|示意图|统计图|几何图|数轴|线段图|图案)")
FLAG_FIGURE_CUE_MISSING = "题干提到图（如图/下图/图中），但这张卡没有配图；请对照原卷补上，或确认该图属于别的题"


def _figure_cue_without_figure(stem: object, figures: list[dict], missing_figure: bool) -> bool:
    """A printed figure is mentioned but no crop is attached.

    Direct-vision reads have no MinerU blue boxes, so a geometry diagram can be
    silently absent from an otherwise plausible card.  The cue is only a
    warning: an empty crop may still be correct when the figure belongs to a
    neighbouring question.
    """

    return bool(str(stem or "").strip() and not figures and not missing_figure and _FIGURE_CUE.search(str(stem)))


def _identical_options(options: dict) -> list[str]:
    """The first pair of options with the same text (B and C both "-1/2024").

    A printed paper does not repeat an option; one of the two was misread
    (the printed B was “-2024”), and both readers made the same slip.
    """
    seen: dict[str, str] = {}
    for letter in sorted(options or {}):
        value = textnorm.canon(str(options[letter] or ""))
        if not value:
            continue
        if value in seen:
            return [seen[value], letter]
        seen[value] = letter
    return []


def _restore_skipped_options(final: dict, readings: list[dict], witness: str) -> tuple[dict, dict[str, bool]]:
    """Take an option the chosen reading skipped from a reading that has it.

    Returns the reading and, per restored letter, whether MinerU's text also
    contains it.  An option whose text equals one the chosen reading already
    has is a shifted label (B read as A), not a skipped option, and is ignored.
    """
    options = dict(final.get("options") or {})
    present = {key for key, value in options.items() if str(value or "").strip()}
    if not present:
        return final, {}
    last = max(key for key in present if key in _OPTION_LETTERS) if present & set(_OPTION_LETTERS) else None
    if last is None:
        return final, {}
    existing = {textnorm.canon(str(value)) for value in options.values() if str(value or "").strip()}
    witness_text = textnorm.witness_key(witness) if witness else ""
    restored: dict[str, bool] = {}
    for letter in _OPTION_LETTERS[: _OPTION_LETTERS.index(last)]:
        if letter in present:
            continue
        for reading in readings:
            text = str((reading.get("options") or {}).get(letter) or "").strip()
            if not text or textnorm.canon(text) in existing:
                continue
            key = textnorm.witness_key(text)
            options[letter] = text
            existing.add(textnorm.canon(text))
            restored[letter] = bool(witness_text) and len(key) >= 4 and key in witness_text
            break
    if not restored:
        return final, {}
    return {**final, "options": dict(sorted(options.items()))}, restored


def _without_echoed_number(reading: dict, number: int, others: tuple) -> dict:
    """Drop a question number the arbiter copied into the stem (“9如图，……”).

    Only when neither reader's stem starts with it, so a stem that really
    begins with that figure (“9 个同学……” on question 9) is left alone.
    """
    stem = str(reading.get("stem") or "")
    match = re.match(rf"\s*{int(number)}\s*[．.、，,]?\s*(?=[^\d.．])", stem)
    if not match:
        return reading
    if any(re.match(rf"\s*{int(number)}(?!\d)", str((other or {}).get("stem") or "")) for other in others):
        return reading
    return {**reading, "stem": stem[match.end() :]}


def _tidy_final(final: dict) -> tuple[dict, str]:
    """The chosen reading with its source note taken off and quotes tidied (see prose)."""
    if not isinstance(final, dict) or not isinstance(final.get("stem"), str):
        return final, ""
    tidied = prose.tidy_fields(
        {"stem": final["stem"], "options": final.get("options") or {}, "question_type": final.get("type") or "unknown"}
    )
    result = {**final, "stem": tidied["stem"], "options": tidied["options"]}
    if tidied.get("question_type"):
        result["type"] = tidied["question_type"]
    return result, tidied["origin"]


def _exclude_handwritten_candidates(engine, store, labels: dict, figure_source: dict) -> dict:
    """Candidates nobody claimed are asked once whether they are handwriting at all.

    A picture box the reader never mentions leaves the card in conflict, and the
    card then says 原卷可能有图没有被找到，请点“配图”框出 for the rest of its life.
    That is right when the box really holds a printed picture nobody bound.  It is
    wrong when the box holds the student's own scratch: 202510胜利初四月考第 9 题's
    two crossed-out sums, its 第 21 题's line of working, and the 凤城高一 photo
    paper's 第 4 题 all sit inside their question's crop and all told the teacher to
    go and frame a picture that was never printed.  Nothing else looks at these
    boxes: ``verify_geometric_figures`` only inspects figures already on a card, and
    the reader itself has nothing to say about a box it ignored.

    The follow-up above (``classify_figures``) cannot cover it — it runs only when
    two readings disagree, and the reading path has been single-reader since 1.12.5,
    so on a normal paper it never fires.

    The question asked here is the same hard one the handwritten gate asks: is there
    not one printed mark anywhere in it.  Measured against the nine unclassified
    candidates in the real library, it agreed with a by-eye reading on eight; the
    ninth disagreed in the model's favour — that box mixed the student's sketches
    with a printed 「4/8」, so refusing to call it all-handwriting is correct.  A box
    with any printing in it keeps the prompt, which is the safe direction: a printed
    figure dropped without a word is the expensive mistake.
    """
    unclaimed = sorted(set(labels) - set(figure_source.get("figures") or {}), key=lambda value: int(value))
    if not unclaimed or engine is None:
        return {}
    found = {}
    for label in unclaimed:
        item = labels[label]
        crop = _figure_alone(store, {"page_idx": item.get("page_idx"), "bbox": list(item.get("bbox") or [])})
        if crop is None:
            continue
        try:
            verdict = readers.confirm_all_handwritten(engine, imaging.jpeg_data_url(crop), [1])
        except readers.ReaderError:
            continue
        if verdict == {1}:
            found[label] = "none"
    return found


# 读不出文字时要说清是哪种情况：范围里有印刷内容（多半是框偏了或图太糊），
# 还是整块都是手写（那就改成誊录它）。两种情况给的提示和下一步完全不同，
# 一句「识读未返回有效正文」谁也看不懂（老师 2026-10-28 的要求：
# 「识别不出来题目之后给他一个反馈」）。
HANDWRITTEN_FLAG = "这道题是手写的，文字是识读誊录的，请对照原图核对"
EMPTY_STEM_PRINTED = (
    "这道题里有印刷文字，这次没读出来：多半是范围框偏了或图太糊。点「调整范围」框准一点，再点「AI 识读这题」重读一次。"
)
EMPTY_STEM_HANDWRITTEN = (
    "这道题没有印刷内容，是手写题或照片题，识读誊不出字。"
    "请点「编辑」对照原图把题干写下来 —— 这张图里的图形程序已经认好了，可以直接用。"
)
EMPTY_STEM_UNKNOWN = (
    "这道题没读到文字。对照原图看一眼：手写题或照片题请点「编辑」自己写下来；"
    "印刷题多半是范围框偏了或图太糊，点「调整范围」框准再识读一次。"
)


def _handwritten_fallback(primary, image_url: str, number: int) -> tuple[str, dict | None]:
    """读不出文字时：先问有没有印刷内容，整块手写就改成誊录它。

    返回 (判断, 誊录结果)：
    - ``"printed"``：范围里有印刷内容 —— 不是手写题，多半是框偏了或图太糊；
    - ``"handwritten"``：一个字印刷都没有 —— 整块是手写；
    - ``"unknown"``：没判出来。不能往手写那边猜：猜错一次，印刷题就会被说成
      手写题，老师照着提示去手写誊录，反而把一道本来读得出来的题弄坏。
    """
    try:
        printed = readers.has_printed_text(primary, image_url)
    except readers.ReaderQuotaExhausted:
        raise
    except readers.ReaderError:
        printed = None
    if printed is not False:
        return ("printed" if printed is True else "unknown"), None
    try:
        reading = readers.read_handwritten(primary, image_url, number)
    except readers.ReaderQuotaExhausted:
        raise
    except readers.ReaderError:
        return "handwritten", None
    return "handwritten", reading


def _resolve_figure_ink_and_assignments(
    *,
    stem: str,
    options: dict,
    kind: str,
    candidates: list[dict],
    raw_figures: dict,
    witness_blocks: list[dict] | None,
    group_id,
    primary_engine,
    page_loader,
    allow_handwritten_fallback: bool = True,
) -> dict:
    """Shared deterministic option/row resolution + two-stage figure_ink filtering."""
    labels = {c["label"]: c for c in candidates}
    pre_option_result = figure_assignment.option_evidence(
        stem=stem, options=options, kind=kind, candidates=candidates, assignments=raw_figures, blocks=witness_blocks
    )
    pre_assignments = _resolve_automatic_figure_assignments(
        stem=stem, options=options, kind=kind, candidates=candidates, assignments=raw_figures, blocks=witness_blocks
    )
    ink_audit = (
        figure_ink.classify_candidates(primary_engine, page_loader, candidates, proposed_roles=pre_assignments)
        if primary_engine is not None and page_loader is not None and candidates
        else {}
    )
    if not ink_audit and page_loader is not None and candidates:
        dark_entries = figure_ink.dark_ui_entries(page_loader, candidates, proposed_roles=pre_assignments)
        if dark_entries:
            ink_audit = {"version": 1, "classifier": figure_ink.CLASSIFIER_VERSION, "candidates": dark_entries}
    excluded_ink_keys = figure_ink.excluded_keys(ink_audit)
    audited_ink_keys = figure_ink.audited_keys(ink_audit)
    filtered_raw_figures = dict(raw_figures)
    excluded_claimed_stem = False
    if excluded_ink_keys:
        for label, candidate in labels.items():
            c_key = candidate_key(candidate)
            if c_key not in excluded_ink_keys:
                continue
            if pre_assignments.get(label) in readers.OPTION_KEYS:
                continue
            if filtered_raw_figures.get(label) == "stem":
                excluded_claimed_stem = True
            filtered_raw_figures[label] = "none"

    remaining_unclaimed = {
        label: item
        for label, item in labels.items()
        if label not in filtered_raw_figures and candidate_key(item) not in audited_ink_keys
    }
    scratch = (
        _exclude_handwritten_candidates(
            primary_engine, _PageLoaderAdapter(page_loader), remaining_unclaimed, {"figures": filtered_raw_figures}
        )
        if (
            allow_handwritten_fallback
            and primary_engine is not None
            and page_loader is not None
            and remaining_unclaimed
        )
        else {}
    )
    if scratch:
        filtered_raw_figures.update(scratch)

    if excluded_ink_keys:
        option_result = figure_assignment.option_evidence(
            stem=stem,
            options=options,
            kind=kind,
            candidates=candidates,
            assignments=filtered_raw_figures,
            blocks=witness_blocks,
        )
        figure_assignments = _resolve_automatic_figure_assignments(
            stem=stem,
            options=options,
            kind=kind,
            candidates=candidates,
            assignments=filtered_raw_figures,
            blocks=witness_blocks,
        )
        for label, role in pre_assignments.items():
            if role in readers.OPTION_KEYS:
                figure_assignments[label] = role
        for label, candidate in labels.items():
            if (
                figure_assignments.get(label) not in readers.OPTION_KEYS
                and candidate_key(candidate) in excluded_ink_keys
            ):
                figure_assignments[label] = "none"
    else:
        option_result = pre_option_result
        figure_assignments = _resolve_automatic_figure_assignments(
            stem=stem,
            options=options,
            kind=kind,
            candidates=candidates,
            assignments=filtered_raw_figures,
            blocks=witness_blocks,
        )

    figures: list[dict[str, Any]] = []
    foreign: list[dict[str, Any]] = []
    for label, role in figure_assignments.items():
        if label not in labels:
            continue
        box = {"page_idx": labels[label]["page_idx"], "bbox": labels[label]["bbox"]}
        if role == "stem" or role in readers.OPTION_KEYS:
            figure = {"slot": role, **box, "source": "auto"}
            evidence = option_result["evidence"].get(label)
            if evidence and evidence.get("applied"):
                figure["assignment_evidence"] = evidence
            figures.append(figure)
        elif role.startswith("q") and role[1:].isdigit():
            foreign.append({"number": int(role[1:]), "group_id": group_id, **box})
    figures = without_automatic_textbook_badges(figures)
    figures = figure_layout_infer.enrich_stem_figure_layout(stem, figures, blocks=witness_blocks)
    return {
        "labels": labels,
        "ink_audit": ink_audit,
        "excluded_claimed_stem": excluded_claimed_stem,
        "scratch": scratch,
        "option_result": option_result,
        "figure_assignments": figure_assignments,
        "figures": figures,
        "foreign": foreign,
    }


class _PageLoaderAdapter:
    """Thin adapter exposing `.load(page_idx)` for `_exclude_handwritten_candidates`."""

    def __init__(self, loader):
        self.load = loader


def _build_figure_review_and_flags(
    *,
    stem: str,
    options: dict,
    policy_stem: str,
    policy_options: dict,
    kind: str,
    section: str,
    candidates: list[dict],
    regions: list[dict],
    witness_blocks: list[dict] | None,
    witness_tables: list[str],
    figure_source_labels: set[str],
    reader_missing: bool,
    described_slots: set[str],
    readings_for_slots: list[dict],
    split_family: bool,
    binding: dict,
) -> tuple[dict, list[str], dict | None]:
    """Build deterministic figure review, flags, and optional read_a layout diagnostics."""
    labels = binding["labels"]
    figures = binding["figures"]
    figure_assignments = binding["figure_assignments"]
    option_result = binding["option_result"]
    ink_audit = binding["ink_audit"]
    excluded_claimed_stem = binding["excluded_claimed_stem"]
    flags: list[str] = []

    if table_flag := _table_check_flag(stem, witness_tables, figure_assignments):
        flags.append(table_flag)
    if gaps := _option_gaps(options, figures):
        flags.append(f"选项 {'、'.join(gaps)} 没有读出来，请对照原卷补上")
    if kind in {"single_choice", "multiple_choice"}:
        reported_counts = {
            count
            for reading in readings_for_slots
            if type(count := reading.get("option_count")) is int and 1 <= count <= len(_OPTION_LETTERS)
        }
        if len(reported_counts) == 1:
            reported = next(iter(reported_counts))
            recorded = len(_option_letters(options, figures))
            if reported != recorded:
                flags.append(f"AI 判断原图有 {reported} 个选项，题卡有 {recorded} 个，请对照原卷核对")
    if surplus := _surplus_options(options, figures):
        flags.append(
            f"这张卡读出了 {'、'.join(surplus)} 这样的第 5 个及以后的选项；"
            f"数学选择题通常只有四个，请对照原卷核对是不是把旁边的演算读成了选项"
        )
    if _section_choice_without_options(section, options, figures):
        flags.append(
            "卷面的大题标题写着这一段是选择题，可这道题一个选项都没有读出来（也没有选项配图）；"
            "请对照原卷补上 A、B、C、D"
        )
    if solution_figures := _figures_below_solution(witness_blocks, figures):
        flags.append(
            f"这道题的范围里还印着答案和解析，其中 {solution_figures} 张配图印在【解析】之后，"
            f"可能来自解析部分而不是题目；请对照原卷核对，确实不要就在“配图”里删掉"
        )
    if figure_policy.candidates_cut_by_own_range(
        regions, candidates, figure_source_labels, [figure.get("label") for figure in figures]
    ):
        flags.append(figure_policy.FLAG_FIGURE_CUT_BY_RANGE)

    choice_missing_slots = missing_choice_figure_slots(
        kind=kind, options=options, figures=figures, readings=readings_for_slots
    )
    choice_missing = bool(choice_missing_slots)
    review = automatic_review(
        stem=policy_stem,
        options=policy_options,
        candidate_labels=set(labels),
        assignments=figure_assignments,
        figures=figures,
        reader_missing=bool(reader_missing or choice_missing),
        described_slots=described_slots | choice_missing_slots,
    )
    if split_family and "candidate_unclassified" in (review.get("signals") or []):
        review = automatic_review(
            stem=policy_stem,
            options=policy_options,
            candidate_labels=set(figure_source_labels),
            assignments=figure_assignments,
            figures=figures,
            reader_missing=bool(reader_missing or choice_missing),
            described_slots=described_slots | choice_missing_slots,
        )
    if ink_audit:
        review["ink_audit"] = ink_audit
        if excluded_claimed_stem and figure_policy.FLAG_AUTO_EXCLUDED_HANDWRITTEN not in flags:
            flags.append(figure_policy.FLAG_AUTO_EXCLUDED_HANDWRITTEN)
        bound_keys = {candidate_key(fig) for fig in figures}
        if bound_keys & figure_ink.doubtful_kept_keys(ink_audit):
            if figure_policy.FLAG_DOUBTFUL_FIGURE not in flags:
                flags.append(figure_policy.FLAG_DOUBTFUL_FIGURE)
        if bound_keys & figure_ink.uncertain_keys(ink_audit):
            if figure_policy.FLAG_UNCERTAIN_FIGURE_INK not in flags:
                flags.append(figure_policy.FLAG_UNCERTAIN_FIGURE_INK)

    layout_diag = None
    if option_result["evidence"] or option_result["conflicts"]:
        local_evidence = {
            label: {**evidence, "candidate_key": candidate_key(labels[label])}
            for label, evidence in option_result["evidence"].items()
            if label in labels
        }
        review["assignment_evidence"] = local_evidence
        layout_diag = {
            "evidence": local_evidence,
            "conflicts": option_result["conflicts"],
            "candidate_keys": {label: candidate_key(candidate) for label, candidate in labels.items()},
        }
    if option_result["conflicts"]:
        review["assignment_conflicts"] = option_result["conflicts"]
        flags.append(figure_policy.FLAG_OPTION_ASSIGNMENT_CONFLICT)
    if review["status"] == BLOCKED_MISSING:
        if choice_missing:
            flags.append("选择题没有读出完整选项，请对照原卷补全；如果选项是图，再为对应选项添加配图")
            flags.append(FLAG_UNFOUND_FIGURE)
        elif review.get("cue_matches") and not figures:
            flags.append(FLAG_NO_FIGURE)
        else:
            flags.append(FLAG_UNFOUND_FIGURE)
    elif review["status"] == CONFLICT:
        if "candidate_unclassified" in review.get("signals", []):
            below, total = _unclassified_below_solution(witness_blocks, candidates, figure_assignments)
            flags.append(
                f"原卷有 {total} 张图印在这道题范围里的【答案】/【解析】之后，没有并进本题"
                f"（可能来自解析）；确实属于题目的话，请对照原卷点“配图”框进来"
                if below and below == total
                else figure_policy.FLAG_UNFOUND_FIGURE
            )
        else:
            flags.append(figure_policy.FLAG_UNCUED_FIGURE)
    return review, flags, layout_diag


def compute_deferred_figure_binding(
    question: Question, *, vision_authorized: bool, payload: dict | None = None
) -> dict:
    """Compute filtered figures, figure_review, and figure_flags for a queued FigureJob."""
    paper = question.paper
    payload = payload or {}
    candidates = list(question.figure_candidates or [])
    read_a = question.read_a if isinstance(question.read_a, dict) else {}
    raw_payload_figs = payload.get("raw_figures")
    raw_read_a_figs = read_a.get("figures")
    raw_figures: dict = (
        dict(raw_payload_figs)
        if isinstance(raw_payload_figs, dict)
        else (dict(raw_read_a_figs) if isinstance(raw_read_a_figs, dict) else {})
    )
    stem = str(question.stem or "")
    options = dict(question.options or {})
    kind = str(question.question_type or "unknown")
    regions = list(question.regions or [])
    region_pages = {
        int(region["page_idx"]) for region in regions if isinstance(region, dict) and region.get("page_idx") is not None
    }
    all_blocks = (
        list(
            paper.blocks.filter(page_idx__in=region_pages)
            .order_by("seq")
            .values("seq", "type", "page_idx", "bbox", "text", "html")
        )
        if region_pages
        else []
    )
    witness_blocks = [
        {
            "page_idx": int(b["page_idx"]),
            "bbox": b["bbox"],
            "text": b.get("text") or "",
            "seq": b.get("seq"),
            "type": b.get("type", "text"),
        }
        for b in all_blocks
        if b.get("type") in WITNESS_BLOCK_TYPES
        and regions
        and b.get("bbox")
        and segment.center_in_regions(int(b["page_idx"]), b["bbox"], regions)
    ]
    witness_tables = list(payload.get("witness_tables") or [])
    if not witness_tables and regions and region_pages:
        witness_tables = [
            item["html"]
            for item in paper.blocks.filter(type="table", page_idx__in=region_pages)
            .order_by("seq")
            .values("page_idx", "bbox", "html")
            if item.get("html")
            and item.get("bbox")
            and segment.center_in_regions(int(item["page_idx"]), item["bbox"], regions)
        ]

    engine = readers.primary_engine() if vision_authorized else None
    store = PageStore(paper)
    binding = _resolve_figure_ink_and_assignments(
        stem=stem,
        options=options,
        kind=kind,
        candidates=candidates,
        raw_figures=raw_figures,
        witness_blocks=witness_blocks,
        group_id=question.group_id,
        primary_engine=engine,
        page_loader=store.load,
        allow_handwritten_fallback=bool(vision_authorized and engine is not None),
    )
    readings_for_slots = [r for r in (question.read_a, question.read_b, question.read_c) if isinstance(r, dict)]
    described_slots = set(payload.get("described_slots") or []) or {
        slot for r in readings_for_slots for slot in (r.get("figure_descriptions") or [])
    }
    figure_source_labels = set(payload.get("figure_source_labels") or raw_figures.keys())
    reader_missing = bool(payload.get("reader_missing") or read_a.get("missing_figure"))
    split_family = bool(payload.get("split_family"))
    review, figure_flags, layout_diag = _build_figure_review_and_flags(
        stem=stem,
        options=options,
        policy_stem=stem,
        policy_options=options,
        kind=kind,
        section=str(question.section or ""),
        candidates=candidates,
        regions=regions,
        witness_blocks=witness_blocks,
        witness_tables=witness_tables,
        figure_source_labels=figure_source_labels,
        reader_missing=reader_missing,
        described_slots=described_slots,
        readings_for_slots=readings_for_slots,
        split_family=split_family,
        binding=binding,
    )
    return {
        "figures": binding["figures"],
        "figure_review": review,
        "figure_flags": figure_flags,
        "foreign_figures": binding["foreign"],
        "layout_diag": layout_diag,
        "scratch": binding.get("scratch") or {},
        "binding": binding,
        "witness_blocks": witness_blocks,
        "witness_tables": witness_tables,
        "described_slots": sorted(described_slots),
        "figure_source_labels": sorted(figure_source_labels),
        "reader_missing": reader_missing,
        "split_family": split_family,
    }


def read_card(snapshot: dict, store: PageStore, *, defer_figure_ink: bool = False) -> dict:
    """纯计算，不碰数据库（在线程里运行）。返回要写回题卡的字段。"""
    if "draft" in snapshot:
        return assistant_draft(snapshot)
    number = snapshot["number"]
    source_kind = str(snapshot.get("source_kind") or Question.SourceKind.UNKNOWN)
    # 新题卡只发起一次看图识读。旧数据里的第二读结果仍保存在 read_b/read_c，
    # 但不再创建新的复读、分歧裁决或额外配图分类请求。
    double_read = False
    primary = readers.primary_engine()
    checker = readers.checker_engine() if double_read else None
    if primary is None:
        # No request was ever sent, so this is a configuration state, not a
        # service failure.  It carries a category and the service that is
        # missing, so the card can show it once and point at the right setting
        # instead of guessing from the sentence.  A configured service is never
        # missing from this branch: primary_engine() falls back to one, so
        # reaching here means the machine has no reading service at all.
        readiness = readers.primary_readiness()
        service = str(readiness.get("label") or readiness.get("selected") or "")
        return {
            "state": Question.State.RED,
            "flags": [],
            "error": f"本机还没有配置任何看图读题服务：所选的“{service}”没有 API Key，也没有其他已配置的服务。"
            if service
            else "本机还没有配置任何看图读题服务。",
            "error_kind": "reader_not_configured",
            "error_service": str(readiness.get("selected") or ""),
            "error_service_label": service,
            "error_recoverable": True,
        }
    if not snapshot["regions"]:
        return {
            "state": Question.State.RED,
            "flags": [],
            "error": "没有切出这道题的原卷范围，请点“调整范围”在原卷上框出来",
        }
    reading_regions = _reading_regions(snapshot)
    clean, _ = imaging.stack_regions(reading_regions, store.load)
    marks = [{"label": c["label"], "page_idx": c["page_idx"], "bbox": c["bbox"]} for c in snapshot["candidates"]]
    marked = imaging.stack_regions(reading_regions, store.load, marks)[0] if marks else clean
    clean_url, marked_url = imaging.jpeg_data_url(clean), imaging.jpeg_data_url(marked)

    # A small single screenshot is read once as a whole.  The model itself says
    # how many independent questions are on it; a one-question answer behaves
    # exactly like the old single-card read, a multi-question answer carries the
    # extra readings to the persist step, which creates their cards.
    split_readings: list[dict] | None = None
    multi_choice: dict | None = None
    if snapshot.get("multi_split") or snapshot.get("split_family"):
        try:
            with readers.without_speculative_duplicates():
                panels = []
                if (
                    snapshot.get("multi_split")
                    and len(reading_regions) == 1
                    and int(reading_regions[0].get("page_idx", 0)) == 0
                ):
                    panels = _read_panels(clean, marked, snapshot.get("panel_split"))
                    if not panels and clean.width >= clean.height * 1.15:
                        # The pixel corridor was blocked by a fold shadow or
                        # scan noise.  Ask the vision model for one number, then
                        # still keep the two-cut overlap and the block check.
                        try:
                            cuts = readers.locate_spread_cuts(primary, clean_url)
                        except (readers.ReaderQuotaExhausted, readers.ReaderRequestStopped):
                            raise
                        except readers.ReaderError:
                            cuts = None
                        if cuts is not None and all(
                            _panel_hint_is_safe(snapshot.get("witness_blocks") or [], cut) for cut in cuts
                        ):
                            panels = _read_panels(clean, marked, cuts)
                            if not panels and (
                                float(snapshot.get("router_spread") or 0) >= 0.65 or clean.width >= clean.height * 1.15
                            ):
                                # JEV says this is a two-page spread and a wide
                                # photo may have a dirty fold; the strong reader
                                # can read through a small overlap.
                                panels = _read_panels_trusted(clean, marked, cuts)
                if panels:
                    try:
                        multi_readings = _read_multi_panels(
                            primary, panels, source_kind, number, has_candidate_boxes=bool(marks)
                        )
                    except (readers.ReaderQuotaExhausted, readers.ReaderRequestStopped):
                        raise
                    except readers.ReaderError as error:
                        # One half failed; the whole screenshot is still a valid
                        # fallback and may return the other half's questions.
                        logger.info("panel read failed, retrying the whole screenshot: %s", error)
                        multi_readings = readers.read_multi_question(
                            primary,
                            marked_url,
                            with_figures=True,
                            source_kind=source_kind,
                            fallback_number=number,
                            has_candidate_boxes=bool(marks),
                        )
                else:
                    multi_readings = readers.read_multi_question(
                        primary,
                        marked_url,
                        with_figures=True,
                        source_kind=source_kind,
                        fallback_number=number,
                        has_candidate_boxes=bool(marks),
                    )
        except (readers.ReaderQuotaExhausted, readers.ReaderRequestStopped):
            # A whole-paper pause or a local stop must not be retried as a
            # second single-card request.
            raise
        except readers.ReaderError as error:
            logger.info("multi-question read failed, falling back to one card: %s", error)
            multi_readings = []
        if (
            snapshot.get("multi_split")
            and len(multi_readings or []) <= 1
            and float(snapshot.get("router_multiple") or 0) >= 0.7
        ):
            # MiniMax occasionally returns one merged block for a known spread,
            # then reads all 23 questions on a second pass.  One deliberate
            # retry is much cheaper than sending the teacher back to re-import.
            try:
                retried = readers.read_multi_question(
                    primary, marked_url, True, source_kind, number, has_candidate_boxes=bool(marks), force_multi=True
                )
            except (readers.ReaderQuotaExhausted, readers.ReaderRequestStopped):
                raise
            except readers.ReaderError as error:
                logger.info("multi-question retry failed: %s", error)
                retried = []
            if retried and len(retried) > len(multi_readings or []):
                multi_readings = retried
        if multi_readings:
            if snapshot.get("multi_split"):
                multi_choice = multi_readings[0]
                if len(multi_readings) > 1:
                    split_readings = multi_readings[1:]
            else:
                position = snapshot.get("split_position")
                numbers = snapshot.get("split_numbers") or []
                expected = numbers[position] if isinstance(position, int) and 0 <= position < len(numbers) else number
                matches = [reading for reading in multi_readings if reading.get("number_seen") == expected]
                if len(matches) == 1:
                    multi_choice = matches[0]
                elif isinstance(position, int) and 0 <= position < len(multi_readings):
                    # A unique printed number identifies the block; when the
                    # model repeated a number, the block order is the fallback.
                    multi_choice = multi_readings[position]
                elif matches:
                    multi_choice = matches[0]
                else:
                    multi_choice = multi_readings[0]
    if split_readings or snapshot.get("split_family"):
        # MinerU's text covers the whole screenshot, not this card's slice.
        # Using it as a witness would compare one question with its neighbours
        # and invent differences that are not there.
        snapshot = {**snapshot, "witness": "", "witness_blocks": [], "witness_tables": []}

    results: dict[str, dict] = {}
    errors: dict[str, str] = {}
    witness = str(snapshot.get("witness") or "")
    jobs = [
        (name, engine, url, figures)
        for name, engine, url, figures in (("a", primary, marked_url, True), ("b", checker, clean_url, False))
        if engine is not None
    ]

    unavailable: set[str] = set()

    def run_reader(
        job: tuple[str, readers.Engine, str, bool],
    ) -> tuple[str, dict | None, str, readers.ReaderQuotaExhausted | None]:
        name, engine, url, figures = job
        try:
            # Keep the long-standing call contract for ordinary exam cards and
            # older integrations that replace read_question in tests/plugins.
            # Typed textbook cards opt into the richer prompt explicitly.
            def recognise():
                if source_kind == Question.SourceKind.UNKNOWN:
                    return readers.read_question(engine, url, number, with_figures=figures)
                return readers.read_question(engine, url, number, with_figures=figures, source_kind=source_kind)

            if double_read:
                result = recognise()
            else:
                # A slow single read must not silently start a second copy.
                # Network recovery and the original request/cancel policy stay.
                with readers.without_speculative_duplicates():
                    result = recognise()
            return name, result, "", None
        except readers.ReaderQuotaExhausted as error:
            # The independent reader may use a different provider/account.
            # Preserve that chance: one successful reading remains reviewable;
            # only a card with no usable result escalates the quota signal.
            return name, None, str(error), error
        except readers.ReaderError as error:
            if isinstance(error, readers.ReaderUnavailable):
                unavailable.add(name)
            return name, None, str(error), None

    # 有 MinerU 旁证时先只读一次：主读与另一引擎的文字逐字一致，就不必再花一次
    # 视觉调用做同模型复核（实测同一模型复读几乎总是逐字相同，旁证更独立）。
    # 不一致或没有旁证时，照旧请复核读者独立再读一遍。
    witness_first = (
        bool(witness) and len(jobs) == 2 and len(textnorm.witness_key(witness)) >= textnorm.WITNESS_MIN_LENGTH
    )
    completed: list[tuple[str, dict | None, str, readers.ReaderQuotaExhausted | None]] = []
    if multi_choice is not None:
        # One request already answered; do not start a second reader for a card
        # that came from a shared screenshot.
        completed = [("a", multi_choice, "", None)]
    elif witness_first:
        first = run_reader(jobs[0])
        name, result, _error, _quota = first
        cleaned = _without_inferred_figure_text(result, result) if result is not None else None
        if cleaned is not None and textnorm.witness_agrees(cleaned, witness):
            completed = [first]
            errors.pop("b", None)
        else:
            completed = [first, run_reader(jobs[1])]
    elif len(jobs) == 1:
        completed = [run_reader(jobs[0])]
    else:
        # 主读和复核彼此独立；两个提供商或同提供商多账号时可同时进行。
        with ThreadPoolExecutor(max_workers=len(jobs)) as executor:
            futures = [executor.submit(contextvars.copy_context().run, run_reader, job) for job in jobs]
            completed = [future.result() for future in futures]
    quota_errors: list[readers.ReaderQuotaExhausted] = []
    for name, result, error, quota_error in completed:
        if result is not None:
            results[name] = result
        else:
            errors[name] = error
        if quota_error is not None:
            quota_errors.append(quota_error)
    # The reading pass replaces transient AI/figure warnings, but a warning
    # emitted by the deterministic textbook segmenter must survive rereads.
    flags: list[str] = list(snapshot.get("segmentation_flags") or [])
    update: dict = {
        "read_a": results.get("a", {"error": errors.get("a", "")}),
        "read_b": (results.get("b", {"error": errors.get("b", "")}) if double_read else {"skipped": "disabled"}),
        "read_c": (
            dict(snapshot["read_c"])
            if isinstance(snapshot.get("read_c"), dict)
            and snapshot["read_c"].get("engine") == "MinerU"
            and snapshot["read_c"].get("witness")
            else {}
        ),
    }
    if not results and quota_errors:
        raise quota_errors[0]
    asked = {name for name, *_rest in jobs}
    if not results and asked and asked <= unavailable and str(snapshot.get("fallback_draft") or "").strip():
        # No service could answer at all (free quota used up, outage): start
        # from MinerU's text like AI-assistant reading, and say why.
        # A hand-cut scan has no OCR text to fall back to. An empty draft
        # would erase a previously recognized stem/options on a reread.
        card = assistant_draft({**snapshot, "draft": snapshot["fallback_draft"]})
        card["flags"] = [*card["flags"], FLAG_READERS_DOWN]
        card["read_a"] = {**card["read_a"], "error": errors.get("a", "")}
        return card
    if not results:
        return {
            **update,
            "state": Question.State.RED,
            "error": errors.get("a") or errors.get("b") or "识读失败",
            "flags": [],
        }
    a, b = results.get("a"), results.get("b")
    figure_source = a or {}
    a_text = _without_inferred_figure_text(a, figure_source)
    b_text = _without_inferred_figure_text(b, figure_source)
    normalized_results = [result for result in (a_text, b_text) if result is not None]
    if not double_read:
        # Deliberate single reading is neither a failed second reading nor
        # cross-engine agreement, even when stored OCR happens to match.
        final, source = a_text or {}, "single"
    elif a_text is not None and b_text is None and "b" not in errors and textnorm.witness_agrees(a_text, witness):
        # Cross-engine agreement: the vision reading and MinerU's OCR match.
        final, source = a_text, "witness"
        # Kept as audit evidence and shown in the reading history; it has no
        # ``stem`` so no code path mistakes it for a vision transcription.
        update["read_b"] = {"engine": "MinerU", "witness": witness[:4000], "skipped": "witness"}
    elif a_text is not None and b_text is not None and same_reading(a_text, b_text):
        final, source = a_text, "agree"
        final, source = _settle_objections(
            final,
            source,
            update,
            flags,
            witness=witness,
            number=number,
            image_url=clean_url,
            primary=primary,
            checker=checker,
            figure_source=figure_source,
            blocks=snapshot.get("witness_blocks"),
        )
    elif (
        a_text is not None
        and b_text is not None
        and (textnorm.witness_agrees(b_text, witness) or textnorm.witness_choice(a_text, b_text, witness) is not None)
    ):
        # MinerU (a different engine) settles the disagreement.  An arbiter
        # from the readers' own model tends to repeat their slips: in testing
        # it “confirmed” a misread repeating decimal and kept inserted words
        # (图形的面积 for the printed 图形面积), while MinerU had copied the
        # printed characters.  Every differing spot must side the same way.
        chosen = "b" if textnorm.witness_agrees(b_text, witness) else textnorm.witness_choice(a_text, b_text, witness)
        final, source = (a_text if chosen == "a" else b_text), "majority"
        update["read_c"] = {"engine": "MinerU", "witness": witness[:4000], "skipped": "witness", "chosen": chosen}
        final, source = _settle_objections(
            final,
            source,
            update,
            flags,
            witness=witness,
            number=number,
            image_url=clean_url,
            primary=primary,
            checker=checker,
            figure_source=figure_source,
            blocks=snapshot.get("witness_blocks"),
        )
    elif a_text is not None and b_text is not None:
        try:
            arbiter = readers.arbiter_engine(primary, checker)
            if arbiter is None:
                raise readers.ReaderError("没有可用的分歧裁决模型")
            # The checker's reading is shown first.  Against the reference
            # transcriptions every wrong arbiter decision had followed the
            # reading shown first (then the primary's, taken from the image with
            # candidate boxes drawn over it), while the checker — reading the
            # clean image — was right more often where the two differed.
            c = (
                readers.arbitrate(arbiter, clean_url, number, b_text, a_text, witness)
                if witness
                else readers.arbitrate(arbiter, clean_url, number, b_text, a_text)
            )
            c = _without_echoed_number(c, number, (a_text, b_text))
            update["read_c"] = c
            c_text = _without_inferred_figure_text(c, figure_source) or {}
            normalized_results.append(c_text)
            if same_reading(c_text, a_text):
                final, source = a_text, "majority"
            elif same_reading(c_text, b_text):
                final, source = b_text, "majority"
            elif textnorm.spotwise_majority(a_text, b_text, c_text):
                # The arbiter took one reader's word at some spots and the
                # other's elsewhere; nothing in it lacks a second vote.
                final, source = c_text, "majority"
                update["read_c"] = {**c, "spotwise": True}
            else:
                final, source = c_text, "arbiter"
                flags.append("两次识读不一致，已由第三次识读裁决")
            if source == "majority":
                # The arbiter saw MinerU's text but can still keep a slip both
                # readers made (shengli7 #16 “器补” for the printed 添补).
                final, source = _settle_objections(
                    final,
                    source,
                    update,
                    flags,
                    witness=witness,
                    number=number,
                    image_url=clean_url,
                    primary=primary,
                    checker=checker,
                    figure_source=figure_source,
                    keep_reading=True,
                    blocks=snapshot.get("witness_blocks"),
                )
        except readers.ReaderError as error:
            final, source = a_text, "single"
            update["read_c"] = {"error": str(error)}
            flags.append("两次识读不一致，裁决失败，请展开识读记录核对")
    else:
        final = a_text or b_text or {}
        source = "single"

    empty_stem_error = ""
    if not str(final.get("stem") or "").strip():
        # 这次一个字都没读出来。先问清楚这块范围里到底有没有印刷内容：
        # 有 —— 多半是范围框偏了或图太糊，提示老师重新框；一个字印刷都没有
        # —— 整块是手写，那就改成誊录它（誊出来的是手写原样，人还要核对，
        # 所以挂一条提示，不当成读对了）。判断用的是没画蓝框的干净图，
        # 免得程序自己画的框被当成印刷内容。
        verdict, handwritten = _handwritten_fallback(primary, clean_url, number)
        if handwritten is not None:
            final = handwritten
            source = "handwritten"
            a_text = handwritten
            figure_source = handwritten
            update["read_a"] = handwritten
            flags.append(HANDWRITTEN_FLAG)
        else:
            empty_stem_error = {
                "printed": EMPTY_STEM_PRINTED,
                "handwritten": EMPTY_STEM_HANDWRITTEN,
                "unknown": EMPTY_STEM_UNKNOWN,
            }[verdict]

    final, restored_options = _restore_skipped_options(
        final, [r for r in (a_text, b_text, update.get("read_c")) if isinstance(r, dict)], witness
    )
    # A third reading (arbiter) has no 【题型】; when its text wins, keep the
    # type the two readers agreed on instead of falling back to “未定”.
    if not qtypes.decided(final.get("type")):
        agreed = qtypes.consensus(r.get("type") for r in (a_text, b_text) if isinstance(r, dict))
        if qtypes.decided(agreed):
            final = {**final, "type": agreed}
    # 题源、中文引号（设置里可关）：在这里整理，配图检查和疑点都按整理后的题面来。
    final, origin = _tidy_final(final)
    if not double_read and a_text and witness:
        _record_unverified_witness_differences(
            final, update, flags, witness=witness, blocks=snapshot.get("witness_blocks")
        )
    for letter, supported in restored_options.items():
        if not supported:
            flags.append(f"选项 {letter} 只有一次识读读到，已补上，请对照原卷核对")

    # This is a zero-extra-call guardrail.  Page structure remains the source
    # of truth for explicit 例题/练习 anchors, while model classifications are
    # used to stop prose/title candidates from silently becoming green cards.
    content_readings = [result for result in (a, b, update.get("read_c")) if isinstance(result, dict)]
    if content_flag := _content_kind_review_flag(
        source_kind=str(source_kind),
        stem=str(final.get("stem") or ""),
        options=final.get("options") or {},
        kind=str(final.get("type") or snapshot.get("question_type") or "unknown"),
        readings=content_readings,
    ):
        flags.append(content_flag)

    figures: list[dict[str, Any]] = []
    foreign: list[dict[str, Any]] = []
    labels = {c["label"]: c for c in snapshot["candidates"]}
    defer_this_card = bool(
        defer_figure_ink
        and snapshot.get("candidates")
        and snapshot.get("body_mode") != "source_image"
        and not split_readings
    )
    # Readers sometimes judge only some of the numbered boxes.  An unjudged box
    # made the card yellow (“原卷可能有图没有被找到”) although nothing was
    # missing; ask once, about just those boxes.
    unjudged = sorted(set(labels) - set(figure_source.get("figures") or {}), key=lambda value: int(value))
    if double_read and a and unjudged:
        try:
            extra = readers.classify_figures(primary, marked_url, number, unjudged)
        except readers.ReaderError:
            extra = {}
        if extra:
            figure_source = {**figure_source, "figures": {**(figure_source.get("figures") or {}), **extra}}
            if isinstance(update.get("read_a"), dict):
                update["read_a"] = {**update["read_a"], "figures_followup": extra}
    provisional_kind = final.get("type") or snapshot["question_type"] or "unknown"
    audited_results = list(results.values()) + normalized_results
    if isinstance(update.get("read_c"), dict):
        audited_results.append(update["read_c"])
    described_slots = {slot for result in audited_results for slot in (result.get("figure_descriptions") or [])}

    defer_payload = None
    if defer_this_card:
        figures = []
        foreign = []
        if twins := _identical_options(final.get("options") or {}):
            flags.append(f"选项 {'和'.join(twins)} 读成了一模一样的内容，请对照原卷核对")
        kind = final.get("type") or "unknown"
        if kind == "unknown":
            kind = snapshot["question_type"]
        kind = _normalise_unlabelled_numeric_choice_type(
            kind, final=final, readings=[a, b], candidates=snapshot["candidates"], figures=figures
        )
        kind = qtypes.with_section(qtypes.infer(kind, final.get("stem"), final.get("options")), snapshot.get("section"))
        if conflict := _section_kind_conflict(snapshot.get("section"), kind):
            flags.append(f"卷面的大题标题写着这一段是{conflict[0]}，卡上却是{conflict[1]}；请在题卡上选一下题型")
        if qtypes.fill_blank_without_slot(kind, final.get("stem")):
            flags.append(qtypes.FLAG_FILL_NO_SLOT)
        if broken := _broken_coordinate(str(final.get("stem") or "")):
            flags.append(f"题干里这个坐标只读到一半（{broken.strip()}），缺的那一格没读出来；请对照原卷补上再入库")
        policy_stem = snapshot.get("stem", "") if snapshot.get("edited") else final.get("stem", "")
        policy_options = snapshot.get("options", {}) if snapshot.get("edited") else final.get("options") or {}
        review = {
            "status": figure_policy.OK,
            "source": "automatic",
            "reason": "文字已识读完成，配图正在后台筛选与绑定",
            "signals": ["figure_job_pending"],
            "cue_matches": figure_policy.cue_matches(policy_stem, policy_options),
            "excluded_count": 0,
            "policy_version": figure_policy.FIGURE_REVIEW_POLICY_VERSION,
        }
        defer_payload = {
            "raw_figures": dict(figure_source.get("figures") or {}),
            "reader_missing": bool(figure_source.get("missing_figure")),
            "described_slots": sorted(described_slots),
            "split_family": bool(split_readings or snapshot.get("split_family")),
            "figure_source_labels": sorted((figure_source.get("figures") or {}).keys()),
            "witness_tables": list(snapshot.get("witness_tables") or []),
            "_vision_authorized": bool(primary is not None),
        }
    else:
        binding = _resolve_figure_ink_and_assignments(
            stem=final.get("stem", ""),
            options=final.get("options") or {},
            kind=provisional_kind,
            candidates=snapshot["candidates"],
            raw_figures=dict(figure_source.get("figures") or {}),
            witness_blocks=snapshot.get("witness_blocks"),
            group_id=snapshot.get("group_id"),
            primary_engine=primary,
            page_loader=store.load,
            allow_handwritten_fallback=True,
        )
        if binding["scratch"] and isinstance(update.get("read_a"), dict):
            update["read_a"] = {**update["read_a"], "figures_handwritten": binding["scratch"]}
        figures = binding["figures"]
        foreign = binding["foreign"]
        if twins := _identical_options(final.get("options") or {}):
            flags.append(f"选项 {'和'.join(twins)} 读成了一模一样的内容，请对照原卷核对")
        kind = final.get("type") or "unknown"
        if kind == "unknown":
            kind = snapshot["question_type"]
        kind = _normalise_unlabelled_numeric_choice_type(
            kind, final=final, readings=[a, b], candidates=snapshot["candidates"], figures=figures
        )
        kind = qtypes.with_section(qtypes.infer(kind, final.get("stem"), final.get("options")), snapshot.get("section"))
        if conflict := _section_kind_conflict(snapshot.get("section"), kind):
            # 题型是题型待核对之外的一类：模型判了、也定了案，可卷面标题说的不一样。
            flags.append(f"卷面的大题标题写着这一段是{conflict[0]}，卡上却是{conflict[1]}；请在题卡上选一下题型")
        if qtypes.fill_blank_without_slot(kind, final.get("stem")):
            # 上面那条靠卷面标题对照，教材卡没有大题标题，所以要看题干：标成填空题
            # 却没有任何可填的位置，那是把计算题、解答题判成了填空题（两本书 37 张）。
            flags.append(qtypes.FLAG_FILL_NO_SLOT)
        if broken := _broken_coordinate(str(final.get("stem") or "")):
            flags.append(f"题干里这个坐标只读到一半（{broken.strip()}），缺的那一格没读出来；请对照原卷补上再入库")
        policy_stem = snapshot.get("stem", "") if snapshot.get("edited") else final.get("stem", "")
        policy_options = snapshot.get("options", {}) if snapshot.get("edited") else final.get("options") or {}
        review, fig_flags, layout_diag = _build_figure_review_and_flags(
            stem=str(final.get("stem") or ""),
            options=final.get("options") or {},
            policy_stem=policy_stem,
            policy_options=policy_options,
            kind=kind,
            section=str(snapshot.get("section") or ""),
            candidates=snapshot["candidates"],
            regions=snapshot.get("regions") or [],
            witness_blocks=snapshot.get("witness_blocks"),
            witness_tables=snapshot.get("witness_tables") or [],
            figure_source_labels=set((figure_source.get("figures") or {}).keys()),
            reader_missing=bool(figure_source.get("missing_figure")),
            described_slots=described_slots,
            readings_for_slots=audited_results,
            split_family=bool(split_readings or snapshot.get("split_family")),
            binding=binding,
        )
        flags.extend(fig_flags)
        if layout_diag is not None:
            for name in ("read_a", "read_b"):
                if isinstance(update.get(name), dict) and ("stem" in update[name] or "figures" in update[name]):
                    update[name] = {**update[name], "figure_layout": layout_diag}
                    break
    if _figure_cue_without_figure(final.get("stem"), figures, bool(figure_source.get("missing_figure"))):
        flags.append(FLAG_FIGURE_CUE_MISSING)
    if final.get("unclear"):
        flags.append("有看不清的字（[?]），请对照原卷补上")
    # 1.12.5：删掉"截图里还露出了第 N 题"。这条实际上从没成立过——双读被
    # 硬编码关掉（features 里 double_read 恒为 False），所以它一直是单模型
    # 自说自话，真实题库 153 张卡里出现 6 次，人工核对基本都是错的。
    # "范围可能需要调整"的说法反而会误导人重切那些本来切对了的题。
    if number_flag := _number_seen_flag(number, [a, b], clipped_number=snapshot.get("start_source") == "repaired"):
        flags.append(number_flag)
    # The printed line this card is anchored to must still be recognisable in what
    # the reader wrote.  When a run of textbook prose ends inside the next
    # section's body the reader sometimes hands back that prose as the stem, and
    # nothing else on the card notices（八下第 4 题印着三角形两边与一元二次方程，
    # 卡上却是矩形土地建花园）。
    printed = next(
        (
            str(block.get("text") or "")
            for block in snapshot.get("witness_blocks") or []
            if block.get("seq") == snapshot.get("source_anchor_seq")
        ),
        None,
    )
    if printed and (
        probe := textnorm.anchor_reading_mismatch(
            printed,
            "".join([final.get("stem") or "", *(final.get("options") or {}).values(), final.get("analysis") or ""]),
            origin or "",
        )
    ):
        flags.append(
            f"这张卡题号那一行印着「{probe}…」，但识读出来的内容里认不出这句话，"
            f"卡上可能是另一道题；请对照原书确认这张卡的范围和内容"
        )
    if printed and (solution := textnorm.printed_solution_in_stem(printed, final.get("stem") or "")):
        # 印刷解答跟在题后面，学生做卷子时答案就摆在眼前。
        flags.append(f"题干里混进了印刷的解答（{solution}…），它可能属于别的题；请对照原书确认该不该留在这里")
    if (merged := textnorm.merged_question_number(str(final.get("stem") or ""), number)) is not None:
        # 两道题并成一张卡时，卡上只有一道题号、却是绿的。只提示，不替用户拆。
        flags.append(
            f"题干里还印着第 {merged} 题的题号，这张卡可能是两道题并成了一道；请对照原卷确认，必要时在这里把它拆成两道"
        )
    if missing := textnorm.missing_sub_questions(final.get("stem") or "", snapshot.get("witness_blocks")):
        # 小问在整段正文里跳号，而那些号在本题范围内确实印着内容：切题吞了一道小问。
        # 九上 id=1152 就是这样，(2)整条没进卡，成品卷上印成 (1)(3)。判据的另一半
        # （题面只印单数小题的那种不算）在 textnorm.missing_sub_questions 里。
        # 不挂 elif：吞题和范围越界可能同时发生，两个提示都要给。
        listed_subs = "、".join(f"（{n}）" for n in missing)
        flags.append(
            f"题干的小问编号跳过了 {listed_subs}，而本题范围内印着这些小问的内容；这道题可能少了一问，请对照原书确认"
        )
    if headings := textnorm.section_headings_after_anchor(
        snapshot.get("witness_blocks"),
        snapshot.get("source_anchor_seq"),
        "".join([final.get("stem") or "", *(final.get("options") or {}).values()]),
    ):
        # 范围一路罩到这道题后面去了：教材的栏目（数学理解/读一读/做一做…）或新章节，
        # 有时还连着后面几道题。成品卷上这张卡就带着一整块不相干的内容——八下第 1 题
        # id=811 罩住了第 1、2、3、※4 四道题外加「数学理解」整栏。上面那条只在教材上
        # 用、且只认题号；范围越界到下一节而没罩住别的题号时，它一声不吭。
        listed = "、".join(f"「{value}」" for value in headings)
        flags.append(
            f"这道题的范围往后罩住了 {listed}，成品卷上会带着一整块和本题无关的内容"
            f"（有的还罩住了后面几道题）；请点“调整范围”缩短本题的范围"
        )
    elif snapshot.get("start_source") == "located" and not any(
        isinstance((result or {}).get("number_seen"), int) for result in (a, b)
    ):
        # The start came from the AI locator and nobody saw the printed number
        # in the crop: the opening line is probably above it (口镇第 8 题只剩
        # “B₁P 与 C₁D 所成角……”, and MinerU's text agreed, so it was green).
        flags.append(FLAG_LOCATED_WITHOUT_NUMBER)
    if not str(final.get("stem") or "").strip() and snapshot.get("body_mode") != "source_image":
        # 看图识读交了白卷。上面那条只拦“题号由 AI 定位”的卡，轮到 MinerU 正常切
        # 出来的题，识读一个字都没读出来时没有任何检查会问——胜利初一第 11 题就是
        # 这样绿的：原页上「车轮旋转时看起来像个圆面，这说明 ___」完整存在，切题
        # 范围也确实罩住了那一行（不是切错，是识读交白卷而系统照收）。
        # 正文保留原图的卡题干本来就是空的，那条路不适用，所以排除掉。
        # 说清了原因的那句（框偏了，还是整块手写）代替这条笼统提示，不并排挂两条。
        if not empty_stem_error:
            flags.append(FLAG_EMPTY_STEM)
    if final.get("unreadable"):
        # 不是空，是识读认了输。同一张图重读一次就能读出来（readers.read_question
        # 已经为它重发过一次），两次都这样才落到这里，所以只能靠提示告诉人。
        # 说清了原因的那句（框偏了，还是整块手写）代替这条，不并排挂两条。
        if not empty_stem_error:
            flags.append(FLAG_UNREADABLE_STEM)
    # 原卷印在题后的答案。誊录提示词（readers.OUTPUT_FORMAT）只有题号、题型、
    # 题干、选项和配图，没有答案这一栏，所以这道题在原页上明明印着【答案】A，
    # 识读回来的卡上却是空的。出卷时答案卷上就印「（原卷未提供答案）」。
    # witness_blocks 已经按 segment.center_in_regions 只留下本卡范围内的块，
    # 一块答案文字因此只可能属于一道题。整条就是一个字母的选择题原样填上；
    # 其余的答案是一段话，MinerU 自己就读错过（真卷第 11 题被读成
    # 「$\frac{5\sqrt{34}}{34}=1\times\fra…」），照抄等于把乱码印上答案卷，
    # 所以那里只提示，不替人抄。
    printed_answer = ""
    printed_marks = printed_answers.marks(snapshot.get("witness_blocks") or [])
    if printed_marks and not str(snapshot.get("answer") or "").strip():
        printed_letter = printed_answers.choice_letter(printed_marks, kind, qtypes.CHOICE_TYPES)
        if printed_letter:
            printed_answer = printed_letter
        else:
            flags.append(FLAG_PRINTED_ANSWER)
    switches = features.load()
    for name in ("read_a", "read_b", "read_c"):
        update[name] = prose.tidy_reading(update.get(name), switches=switches)
    _mark_spot_text(update, str(final.get("stem") or ""), final.get("options") or {})
    if split_readings and FLAG_AUTO_SPLIT not in flags:
        flags.append(FLAG_AUTO_SPLIT)
    reading = {
        **update,
        "stem": final.get("stem", ""),
        "options": final.get("options") or {},
        "origin": origin,
        "question_type": kind,
        "text_source": source,
        "figures": figures,
        "figure_review": review,
        "foreign_figures": foreign,
        "flags": flags,
        "error": "",
        "state": Question.State.GREEN if not flags else Question.State.YELLOW,
    }
    # Only when there is something to say: an absent key leaves whatever the
    # teacher typed on the card alone.
    if printed_answer:
        reading["answer"] = printed_answer
    if empty_stem_error:
        # 题干是空的，卡不能是绿的：这句话留在卡上，等老师处理。
        reading["error"] = empty_stem_error
        reading["state"] = Question.State.YELLOW
    if split_readings:
        reading["split_readings"] = split_readings
    if defer_payload is not None:
        reading["_defer_figure_job"] = defer_payload
    return reading


def _snapshot(question: Question) -> dict:
    unconfirmed_candidate = cut_guard.is_unconfirmed_candidate_source_card(question)
    return {
        "id": question.id,
        "number": question.number,
        "group_id": question.group_id,
        "start_source": question.start_source,
        "regions": question.regions,
        "candidates": question.figure_candidates,
        "question_type": question.question_type,
        "section": question.section,
        "content_revision": question.content_revision,
        "body_mode": question.body_mode,
        "processing_mode": question.processing_mode,
        "ocr_pending": question.ocr_pending,
        "read_c": dict(question.read_c or {}),
        "stem": "" if unconfirmed_candidate else question.stem,
        "options": {} if unconfirmed_candidate else question.options,
        "edited": False if unconfirmed_candidate else question.edited,
        "answer": question.answer,
        "source_kind": question.source_kind,
        "source_anchor_seq": question.source_anchor_seq,
        "segmentation_flags": [
            flag
            for flag in (question.flags or [])
            if str(flag).startswith("书本切题范围超过")
            or str(flag).startswith(MERGED_QUESTION_FLAG_PREFIX)
            or str(flag).startswith(segment.AMBIGUOUS_CONTINUATION_FLAG_PREFIX)
            or flag == figure_policy.FLAG_SHARED_FIGURE
            or flag == FLAG_MANUAL_FIGURE_OUTSIDE_RANGE
        ],
    }


WITNESS_BLOCK_TYPES = frozenset({"text", "title", "list"})


def _reader_parallelism() -> int:
    """How many cards to read at once.

    The launcher's figure is computed once at start-up.  Accounts saved later
    in Settings reach the worker through hot reload, so the pools may raise
    it; an explicit user setting (QB_PARALLEL_EXPLICIT=1) never moves.  The
    pools' ceiling counts, not their current level: an account that starts
    low and climbs needs cards waiting for the slots it gains.
    """
    base = PARALLEL
    if os.environ.get("QB_PARALLEL_EXPLICIT") == "1":
        return base
    capacity = 0
    seen: set[str] = set()
    # New question reads use only the selected primary reader. A legacy checker
    # preference must not reserve an extra provider's capacity.
    for engine in (readers.primary_engine(),):
        if engine is None or engine.provider in seen:
            continue
        seen.add(engine.provider)
        try:
            capacity += account_pool(engine.provider).ceiling
        except AccountPoolError:
            continue
    return max(1, min(readers.MAX_PARALLEL_CARDS, max(base, capacity)))


# Cards of each paper not yet handed to a reading thread.  Zero means the
# paper is in its tail: the last few cards are finishing and the reading
# slots are going idle, so the worker may start the next paper beside it.
_READ_BACKLOG_LOCK = threading.Lock()
_READ_BACKLOG: dict = {}


def reading_tail(paper_pk) -> bool:
    with _READ_BACKLOG_LOCK:
        return _READ_BACKLOG.get(paper_pk) == 0


def _set_backlog(paper_pk, value: int | None) -> None:
    with _READ_BACKLOG_LOCK:
        if value is None:
            _READ_BACKLOG.pop(paper_pk, None)
        else:
            _READ_BACKLOG[paper_pk] = value


def _reading_regressed(question: Question, fields: dict) -> str:
    """新识读是不是把一道原本完整的题读坏了；返回一句话理由，没坏返回空串。

    真实重跑实测（2026-10-11，24 张抽检）里出现过三种退化：#1150 从 538 字掉到
    61 字、三个小问全丢；#802 从 546 字掉到 91 字而且换成了另一道题；#1354 从
    329 字掉到 86 字同样换成另一道题。守卫一句提示都没挂，成品卷上就印成了残题。

    库上那份不是人写的（edited=False 走不到这里），但它是上一次识读的完整结果；
    拿明显更差的新结果覆盖它没有好处。宁可留着旧的加提示，让人自己看一眼。
    """
    new_stem = fields.get("stem")
    old_stem = question.stem or ""
    if not isinstance(new_stem, str) or not new_stem.strip():
        return ""
    if len(old_stem.strip()) < 40 or len(new_stem.strip()) * 2 >= len(old_stem.strip()):
        return ""
    # 只是变短不算读坏：小问被吞掉才是。#1152 补上缺的小问是变长，本来就该收下。
    lost = qtypes.subquestion_count(old_stem) - qtypes.subquestion_count(new_stem)
    if lost <= 0:
        return ""
    return (
        f"这次重读把题干读短了（小问少了 {lost} 个），已保留上一次识读的内容；如果新读出来的才是对的，请对照原卷改一下"
    )


def _apply_reading_fields(question: Question, fields: dict) -> None:
    """Normal OCR writeback, including locked types and manual figure evidence."""
    # Figures handed over from another question's range survive a reread.
    # A row figure that lies in this question's own range is re-decided by
    # the new reading instead.
    own_keys = {candidate_key(item) for item in question.figure_candidates or []}
    borrowed = [
        f
        for f in question.figures
        if f.get("source") in {"other", "shared"} or (f.get("source") == "row" and candidate_key(f) not in own_keys)
    ]
    if borrowed and "figures" in fields:
        fields["figures"] = fields["figures"] + [f for f in borrowed if not _same_box(f, fields["figures"])]
        review_stem = question.stem if question.edited else fields.get("stem", question.stem)
        review_options = question.options if question.edited else fields.get("options", question.options)
        reading_review = fields.get("figure_review") or {}
        fields["figure_review"] = recheck_automatic_review(
            stem=review_stem, options=review_options, figures=fields["figures"], previous=fields.get("figure_review")
        )
        for name in ("assignment_evidence", "assignment_conflicts"):
            if name in reading_review:
                fields["figure_review"][name] = deepcopy(reading_review[name])
        fields["flags"] = _flags_after_figure_review(
            fields.get("flags", []), fields["figure_review"], fields["figures"]
        )
        if fields.get("state") in {Question.State.GREEN, Question.State.YELLOW}:
            fields["state"] = Question.State.YELLOW if fields["flags"] else Question.State.GREEN
    # 人选定的题型（题号旁的下拉、改字、tiyouju fix --type）重读也不变。
    kept = {"question_type"} if question.type_locked and qtypes.decided(question.question_type) else set()
    regressed = _reading_regressed(question, fields)
    if regressed and not question.edited:
        kept |= {"stem", "options"}
        fields["flags"] = [f for f in fields.get("flags", []) if "读短了" not in f]
        fields["flags"].append(regressed)
    if question.edited:
        # 人工改过的文字（连同题源）不被覆盖，只更新识读记录与配图建议。人选定的题型也一样。
        kept |= {"stem", "options", "text_source", "origin"}
        if qtypes.decided(question.question_type):
            kept.add("question_type")
    if kept:
        fields = {k: v for k, v in fields.items() if k not in kept}
    if (
        (question.start_source == "split" or FLAG_AUTO_SPLIT in (question.flags or []))
        and question.figures
        and "figures" in fields
        and not fields["figures"]
    ):
        # A split card has no candidate boxes of its own; a reread therefore
        # cannot re-find its figure.  Keep the one already attached unless the
        # new reading actually proposed a replacement.
        fields["figures"] = list(question.figures)
        fields["figure_review"] = dict(question.figure_review or {})
        fields["flags"] = _flags_after_figure_review(
            fields.get("flags", []), fields["figure_review"], fields["figures"]
        )
    had_split_note = (question.start_source == "split" or FLAG_AUTO_SPLIT in (question.flags or [])) and not (
        question.edited or question.approved
    )
    if had_split_note and FLAG_AUTO_SPLIT not in (fields.get("flags") or []):
        fields["flags"] = [*(fields.get("flags") or []), FLAG_AUTO_SPLIT]
    if question.edited:
        fields["flags"] = [f for f in fields.get("flags", []) if "识读" not in f and "[?]" not in f]
        if fields.get("state") == Question.State.YELLOW and not fields["flags"]:
            fields["state"] = Question.State.GREEN
    if question.figures and any(f.get("source") == "manual" for f in question.figures):
        manual_figures, manual_review = _manual_figures_and_review(question)
        fields["figures"] = manual_figures
        fields["flags"] = _flags_after_figure_review(fields.get("flags", []), manual_review, manual_figures)
        fields["figure_review"] = manual_review
    elif "manual_figure_outside_range" in ((question.figure_review or {}).get("signals") or []):
        fields["figures"] = []
        fields["figure_review"] = question.figure_review
        fields["flags"] = _flags_after_figure_review(fields.get("flags", []), question.figure_review, [])
    elif stored_or_derived_review(question).get("status") == CONFIRMED_NO_FIGURE:
        fields["figures"] = []
        fields["flags"] = [f for f in fields.get("flags", []) if not figure_flag(f)]
        fields["figure_review"] = stored_or_derived_review(question)
    if fields.get("state") in {Question.State.GREEN, Question.State.YELLOW}:
        kind = fields.get("question_type", question.question_type)
        fields["flags"] = qtypes.resolved_flags(fields.get("flags", []), kind, confirmed=bool(question.type_locked))
        fields["state"] = Question.State.YELLOW if fields["flags"] else Question.State.GREEN
    for key, value in fields.items():
        setattr(question, key, value)
    question.save()
    Paper.objects.filter(pk=question.paper_id).update(
        progress=question.paper.questions.exclude(state__in=[Question.State.WAITING, Question.State.READING]).count(),
        updated_at=timezone.now(),
    )


def _usable_cut_reading(fields: dict) -> bool:
    return (
        isinstance(fields, dict)
        and not fields.get("error")
        and isinstance(fields.get("state", Question.State.GREEN), str)
        and fields.get("state", Question.State.GREEN) in {Question.State.GREEN, Question.State.YELLOW}
        and isinstance(fields.get("stem"), str)
        and bool(fields["stem"].strip())
        and isinstance(fields.get("options", {}), dict)
        and all(
            key in readers.OPTION_KEYS and isinstance(value, str) for key, value in fields.get("options", {}).items()
        )
    )


def _cut_content_protected(question: Question) -> bool:
    # 1.26.47：判据只有一处 —— 后端接口、落库保护、页面判灰共用 cut_guard。
    return cut_guard.is_protected(question)


def _cut_source_current(question: Question) -> bool:
    try:
        assets = source_images.assets(question)
        expected = (question.paper.processing_plan or {}).get("render_sha256")
        if not expected and not question.paper.render_path:
            expected = question.paper.sha256
        return bool(assets) and (not expected or all(item["render_sha256"] == expected for item in assets))
    except (OSError, ValueError, IndexError, RuntimeError):
        return False


def _has_library_ocr_upgrade(question: Question) -> bool:
    """判断原图题是否由题库主动发起了「AI 识别转文字升级」请求。"""
    suggestion = question.ocr_suggestion if isinstance(question.ocr_suggestion, dict) else {}
    return bool(
        question.body_mode == "source_image"
        and (question.ocr_pending or question.reread_requested)
        and suggestion.get("library_upgrade_publication_id")
    )


def _carry_tag_assignments_on_upgrade(source_pub_id: str, target_pub) -> None:
    """原图版升级为文字版 v2 时，继承 v1 已贴的正式标签（保留原始打标时间与来源）。"""
    from . import library_tagging
    from .models import PublishedQuestion

    source_pub = PublishedQuestion.objects.filter(pk=source_pub_id).first()
    if source_pub is None:
        return
    library_tagging.carry_assignments(source_pub, target_pub)


def _cut_to_text(question: Question, fields: dict) -> None:
    """Replace only an unprotected original-image draft, never approve it unless upgrading a library card."""
    suggestion = question.ocr_suggestion if isinstance(question.ocr_suggestion, dict) else {}
    upgrade_pub_id = suggestion.get("library_upgrade_publication_id")
    question.body_mode = "text"
    question.content_revision += 1
    question.ocr_suggestion = {}
    question.ocr_pending = False
    question.reread_requested = False
    # Type/range/figure gestures may mark an empty original-image draft edited.
    # Its locked type and manual figures are still retained by normal writeback.
    question.edited = False
    _invalidate_approval(question)
    _apply_reading_fields(question, fields)
    if not upgrade_pub_id:
        doubt_recheck.enqueue_if_needed(question)
    if upgrade_pub_id:
        from . import library

        if not qtypes.decided(question.question_type):
            inferred = qtypes.infer(question.question_type, question.stem, question.options)
            question.question_type = inferred if qtypes.decided(inferred) else "free_response"
            question.flags = qtypes.with_flag(question.flags, question.question_type)
            if question.state == Question.State.YELLOW and not question.flags:
                question.state = Question.State.GREEN
            question.save(update_fields=["question_type", "flags", "state", "updated_at"])
        if library.type_blocks_approval(question) or figure_policy.blocks_approval(source_images.review(question)):
            return
        if question.state not in library.REVIEWABLE_STATES:
            return
        library.approve(question, now=timezone.now(), source="ai", agent="AI 识读升级")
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
        new_pub, _created = library.publish(question)
        _carry_tag_assignments_on_upgrade(str(upgrade_pub_id), new_pub)


def promote_saved_readings(paper_id=None) -> list[int]:
    """Upgrade a current successful pre-1.11.9 candidate locally, with no API."""
    query = Question.objects.filter(
        body_mode="source_image",
        paper__status=Paper.Status.READY,
        paper__archived=False,
        ocr_pending=False,
        reread_requested=False,
    ).exclude(ocr_suggestion={})
    if paper_id is not None:
        query = query.filter(paper_id=paper_id)
    promoted = []
    for question_id, owner in query.values_list("pk", "paper_id"):
        with transaction.atomic():
            current = (
                Paper.objects.select_for_update().filter(pk=owner, status=Paper.Status.READY, archived=False).first()
            )
            if current is None:
                continue
            question = Question.objects.select_for_update().select_related("paper").filter(pk=question_id).first()
            if (
                question is None
                or question.body_mode != "source_image"
                or question.ocr_pending
                or question.reread_requested
                or _cut_content_protected(question)
            ):
                continue
            candidate = question.ocr_suggestion
            if (
                not isinstance(candidate, dict)
                or type(candidate.get("revision")) is not int
                or candidate["revision"] != question.content_revision
                or not _usable_cut_reading(candidate)
                or not source_images.valid_regions(current, question.regions)
                or not _cut_source_current(question)
            ):
                continue
            # Historical candidates carried the content revision. Newer ones
            # may also bind the paper/source plan, which must agree when present.
            if "paper_revision" in candidate and candidate["paper_revision"] != int(
                (current.processing_plan or {}).get("revision", 0)
            ):
                continue
            fields = {
                key: deepcopy(value)
                for key, value in candidate.items()
                if key
                in {
                    "stem",
                    "options",
                    "question_type",
                    "origin",
                    "text_source",
                    "figures",
                    "figure_review",
                    "flags",
                    "error",
                    "state",
                    "answer",
                    "analysis",
                }
            }
            fields.setdefault("state", Question.State.GREEN)
            fields.setdefault("flags", [])
            fields.setdefault("error", "")
            _cut_to_text(question, fields)
            promoted.append(question.pk)
    return promoted


def _ensure_missing_figure_candidates(paper: Paper, questions: list[Question], all_blocks: list[dict]) -> None:
    """识读前为缺失 ``figure_candidates`` 的题卡回填原卷范围里的候选图。

    旧版按章节重提取或手工切题遗留的题卡可能 ``figure_candidates=[]``；若不先回填就送图识读，
    原卷截图画不出蓝色候选框，模型只能按题号编造配图键或报「缺图」，最终有图却被判成「可能漏图」。
    """
    missing = [
        question
        for question in questions
        if not question.figure_candidates
        and bool(question.regions)
        and not figure_candidate_repair.has_human_figure_decision(question)
    ]
    if not missing:
        return
    figure_blocks = sorted(
        (
            block
            for block in all_blocks
            if block.get("type") in segment.FIGURE_TYPES
            and block.get("page_idx") is not None
            and isinstance(block.get("bbox"), list)
            and len(block["bbox"]) == 4
        ),
        key=lambda block: int(block["seq"]) if isinstance(block.get("seq"), int) else 0,
    )
    if not figure_blocks:
        return
    owned_by_seq = figure_candidate_repair.owned_question_ids_by_seq(
        paper.questions.filter(deleted_at__isnull=True).values_list("pk", "figure_candidates")
    )
    material_type = str(getattr(paper, "material_type", "") or "")
    for question in missing:
        new_candidates = figure_candidate_repair.unowned_figure_candidates_for_question(
            material_type=material_type,
            question_pk=question.pk,
            regions=question.regions or [],
            figure_blocks=figure_blocks,
            owned_by_seq=owned_by_seq,
        )
        if not new_candidates:
            continue
        # 带上 content_revision 与 figure_candidates=[] 条件写库，避免覆盖并发人工改框或已入池候选。
        updated = Question.objects.filter(
            pk=question.pk, content_revision=question.content_revision, figure_candidates=[]
        ).update(figure_candidates=new_candidates)
        if updated:
            question.figure_candidates = new_candidates
            for candidate in new_candidates:
                seq = candidate.get("seq")
                if isinstance(seq, int):
                    owned_by_seq[seq].add(question.pk)


def _split_figure_boxes(source: Question, reading: dict) -> list[dict]:
    """The figures this block claims, mapped back to the shared screenshot."""
    labels = {
        str(candidate.get("label")): candidate
        for candidate in (source.figure_candidates or [])
        if isinstance(candidate, dict) and candidate.get("label") is not None
    }
    figures: list[dict] = []
    for label, role in (reading.get("figures") or {}).items():
        candidate = labels.get(str(label))
        if candidate is None or not isinstance(candidate.get("bbox"), list) or len(candidate["bbox"]) != 4:
            continue
        try:
            bbox = [float(value) for value in candidate["bbox"]]
            page_idx = int(candidate.get("page_idx", 0))
        except (TypeError, ValueError):
            continue
        if isinstance(role, str) and (role == "stem" or role in readers.OPTION_KEYS):
            figures.append({"slot": role, "page_idx": page_idx, "bbox": bbox, "source": "auto"})
    return figures


def _split_numbers(source: Question, readings: list[dict]) -> list[int]:
    """Keep printed numbers where they are usable, fill gaps without collisions."""
    used = set(
        Question.objects.filter(paper_id=source.paper_id, deleted_at__isnull=True)
        .exclude(pk=source.pk)
        .values_list("number", flat=True)
    )
    numbers: list[int] = []
    last: int | None = None
    for index, reading in enumerate(readings):
        number = reading.get("number_seen")
        if not isinstance(number, int) or number <= 0:
            number = (last + 1) if last is not None else (source.number + index)
        while number in used:
            number += 1
        used.add(number)
        numbers.append(number)
        last = number
    return numbers


def _split_reading_fields(source: Question, reading: dict) -> dict:
    stem = str(reading.get("stem") or "").strip()
    options = reading.get("options") or {}
    kind = qtypes.infer(str(reading.get("type") or "unknown"), stem, options)
    tidied = prose.tidy_fields({"stem": stem, "options": options, "question_type": kind})
    stem = tidied.get("stem", stem)
    options = tidied.get("options", options)
    kind = tidied.get("question_type", kind)
    figures = _split_figure_boxes(source, reading)
    flags = [FLAG_AUTO_SPLIT]
    if duplicates := _identical_options(options):
        flags.append(f"选项 {'和'.join(duplicates)} 读成了一模一样的内容，请对照原卷核对")
    if _figure_cue_without_figure(stem, figures, bool(reading.get("missing_figure"))):
        flags.append(FLAG_FIGURE_CUE_MISSING)
    if reading.get("unreadable"):
        flags.append(FLAG_UNREADABLE_STEM)
    claimed = reading.get("missing_figure") or any(
        isinstance(role, str) and (role == "stem" or role in readers.OPTION_KEYS)
        for role in (reading.get("figures") or {}).values()
    )
    if not figures and claimed:
        flags.append(FLAG_AUTO_SPLIT_FIGURE)
    return {
        "stem": stem,
        "options": options,
        "origin": tidied.get("origin", ""),
        "question_type": kind,
        "text_source": "single",
        "read_a": reading,
        "read_b": {"skipped": "disabled"},
        "read_c": {},
        "figures": figures,
        "figure_review": {},
        "flags": flags,
        "error": "",
        "state": Question.State.YELLOW,
    }


def _create_split_cards(question: Question, readings: list[dict]) -> None:
    """Create one card per extra question, all sharing the full screenshot.

    The first card has already been saved by the caller.  Each new card is its
    own savepoint: a bad block cannot roll back the text that was just read.
    """
    if not readings:
        return
    with transaction.atomic():
        source = Question.objects.select_for_update().filter(pk=question.pk).first()
        if (
            source is None
            or source.deleted_at is not None
            or source.start_source != "single_image"
            or source.edited
            or source.approved
            or source.processing_mode != "auto"
        ):
            return
        if Question.objects.filter(paper_id=source.paper_id, start_source="split", deleted_at__isnull=True).exists():
            return
        if Question.objects.filter(paper_id=source.paper_id, deleted_at__isnull=True).exclude(pk=source.pk).exists():
            # Someone added a card while this read was in flight.  Do not turn
            # the whole screenshot into extra cards on top of their work.
            return
        first = source.read_a if isinstance(source.read_a, dict) else {}
        first_panel = first.get("panel_bbox") if isinstance(first, dict) else None
        if isinstance(first_panel, dict) and _regions_cover_page(source.regions or []):
            # The first block was read from one half of a spread; show that half
            # straight away instead of the whole A3 sheet until MinerU refines it.
            source.regions = [deepcopy(first_panel)]
            if not source.regions_auto or _regions_cover_page(source.regions_auto):
                source.regions_auto = [deepcopy(first_panel)]
            source.save(update_fields=["regions", "regions_auto", "updated_at"])
        numbers = _split_numbers(source, [first, *readings])
        if numbers and source.number != numbers[0]:
            source.number = numbers[0]
            source.save(update_fields=["number", "updated_at"])
        for reading, number in zip(readings, numbers[1:]):
            try:
                with transaction.atomic():
                    panel = reading.get("panel_bbox")
                    regions = [deepcopy(panel)] if isinstance(panel, dict) else source.regions
                    extra = Question.objects.create(
                        paper_id=source.paper_id,
                        group_id=source.group_id,
                        number=number,
                        section=source.section,
                        question_type=str(reading.get("type") or "unknown"),
                        regions=regions,
                        regions_auto=deepcopy(regions),
                        figure_candidates=[],
                        start_source="split",
                        source_kind=source.source_kind,
                        body_mode="text",
                        processing_mode="auto",
                        state=Question.State.YELLOW,
                        flags=[FLAG_AUTO_SPLIT],
                    )
                    _apply_reading_fields(extra, _split_reading_fields(source, reading))
            except Exception:  # noqa: BLE001 - 一张拆错不能毁掉已识读的正文卡
                logger.exception("could not create split card for paper %s", source.paper_id)
        live = Question.objects.filter(paper_id=source.paper_id, deleted_at__isnull=True)
        total = live.count()
        progress = live.exclude(state__in=[Question.State.WAITING, Question.State.READING]).count()
        Paper.objects.filter(pk=source.paper_id).update(total=total, progress=progress, updated_at=timezone.now())


def read_questions(paper: Paper, questions: list[Question], *, revision: int | None = None) -> None:
    if demo.is_demo(paper):
        return
    revision = int((paper.processing_plan or {}).get("revision", 0)) if revision is None else revision
    _check_run(paper.pk, revision)
    questions = [question for question in questions if question.processing_mode == "auto" or question.reread_requested]
    eligible = []
    for question in questions:
        if (
            question.body_mode == "source_image"
            and _cut_content_protected(question)
            and not _has_library_ocr_upgrade(question)
        ):
            Question.objects.filter(pk=question.pk, content_revision=question.content_revision).update(
                reread_requested=False, ocr_pending=False
            )
        else:
            eligible.append(question)
    questions = eligible
    if not questions:
        return
    workers = _reader_parallelism()
    store = PageStore(paper)
    all_blocks = _block_dicts(paper)
    _ensure_missing_figure_candidates(paper, questions, all_blocks)
    # A small screenshot starts as one placeholder card.  Its first successful
    # read may say there are several independent questions on the image; those
    # extra cards are created at persist time.  On a later explicit reread the
    # same multi-question call is used and this card picks its own block.
    live_questions = list(paper.questions.filter(deleted_at__isnull=True).order_by("id"))
    single_image = next((q for q in live_questions if q.start_source == "single_image"), None)
    split_cards = [q for q in live_questions if q.start_source == "split"]
    split_family = [single_image, *split_cards] if single_image is not None and split_cards else split_cards
    split_family_ids = [q.pk for q in split_family]
    split_numbers = [q.number for q in split_family]
    multi_split = bool(
        single_image is not None
        and not split_cards
        and len(live_questions) == 1
        and single_image.body_mode == "text"
        and single_image.processing_mode == "auto"
        and not single_image.approved
        and not single_image.edited
    )
    panel_split = None
    if multi_split and paper.pages:
        try:
            layout, _ = segment.analyse(paper.pages, all_blocks)
            panel_split = next(
                (
                    float(split)
                    for split in layout.splits.get(0, [])
                    if 250 <= split <= 750 and _panel_hint_is_safe(all_blocks, split)
                ),
                None,
            )
        except Exception:  # noqa: BLE001 - 版面估计失败时退回整图，不影响识读
            logger.exception("could not estimate a spread split for paper %s", paper.pk)
    snapshots = [_snapshot(q) for q in questions]
    # Kept in the private snapshot shape for compatibility with older workers;
    # current production reads are always single-pass.
    double_read = False
    for snapshot in snapshots:
        snapshot["double_read"] = double_read
        if multi_split and single_image is not None and snapshot["id"] == single_image.pk:
            snapshot["multi_split"] = True
            snapshot["panel_split"] = panel_split
            snapshot["router_spread"] = float(
                ((paper.processing_plan or {}).get("router") or {}).get("two_page_spread") or 0
            )
            snapshot["router_multiple"] = float(
                ((paper.processing_plan or {}).get("router") or {}).get("multiple_questions") or 0
            )
        if snapshot["id"] in split_family_ids:
            snapshot["split_family"] = split_family_ids
            snapshot["split_position"] = split_family_ids.index(snapshot["id"])
            snapshot["split_numbers"] = split_numbers
    snapshots_by_id = {snapshot["id"]: snapshot for snapshot in snapshots}
    # MinerU's own text for each range is an independent second engine.  Only
    # prose blocks are used: on marked papers the student's working is mostly
    # recognised as separate equation blocks, which would never match.
    blocks_by_page: dict[int, list[dict]] = defaultdict(list)
    for block in all_blocks:
        if block.get("type") in WITNESS_BLOCK_TYPES:
            blocks_by_page[int(block["page_idx"])].append(block)
    # MinerU's own reading of each printed table, to check a table the reader
    # wrote out as text.
    table_list = [item for item in tables.table_blocks(paper) if item["html"]]
    # AI-assistant reading: no vision model; each card starts as MinerU's text.
    # Vision reading keeps the same draft in reserve for a card no service
    # could read (the free quota used up): MinerU's text beats a red card.
    assistant = readers.assistant_mode()
    all_by_page: dict[int, list[dict]] = defaultdict(list)
    for block in all_blocks:
        all_by_page[int(block["page_idx"])].append(block)
    table_html = {item["seq"]: item["html"] for item in table_list}
    for snapshot in snapshots:
        regions = snapshot.get("regions") or []
        # 教材的题号是全书连续/按习题重排的，卷面印的号和卡号对得上；试卷分大题
        # 各自从 1 重新编号，对不上，所以范围里多出来的题号只在教材上当成问题。
        snapshot["is_book"] = paper.material_type == Paper.MaterialType.BOOK
        # Only the pages this card touches: a long book has thousands of blocks.
        nearby = [
            block for page in sorted({int(r["page_idx"]) for r in regions}) for block in blocks_by_page.get(page, [])
        ]
        snapshot["witness"] = segment._text_in_regions(nearby, regions) if regions else ""
        snapshot["witness_blocks"] = [
            {
                "page_idx": int(block["page_idx"]),
                "bbox": block["bbox"],
                "text": block.get("text") or "",
                "seq": block.get("seq"),
                "type": block.get("type", "text"),
            }
            for block in nearby
            if regions
            and block.get("bbox")
            and segment.center_in_regions(int(block["page_idx"]), block["bbox"], regions)
        ]
        if regions:
            pages = sorted({int(r["page_idx"]) for r in regions})
            draft = mineru_draft([block for page in pages for block in all_by_page.get(page, [])], table_html, regions)
            snapshot["draft" if assistant else "fallback_draft"] = draft
        elif assistant:
            snapshot["draft"] = ""
        snapshot["witness_tables"] = [
            item["html"]
            for item in table_list
            if regions and segment.center_in_regions(int(item["page_idx"]), item["bbox"], regions)
        ]
    for question in questions:
        update: dict[str, Any] = {}
        if question.body_mode == "source_image" or question.processing_mode == "manual":
            # NOTE: 仅在任务真正从待提交队列取出并交给线程池执行时才清除 reread_requested，
            # 避免中途退出程序重开后，启动恢复逻辑把未开始的排队题全当作卡死题释放标红。
            update["ocr_pending"] = True
        else:
            update["reread_requested"] = False
        if question.body_mode != "source_image":
            update.update(state=Question.State.READING, approved=False, approved_at=None, approved_content_hash="")
        Question.objects.filter(pk=question.pk, content_revision=question.content_revision).update(**update)

    def work(snapshot: dict) -> tuple[int, dict]:
        try:
            with readers.selected_services_only(bool((paper.processing_plan or {}).get("auto_fallback"))):
                if snapshot["body_mode"] == "source_image" or snapshot["processing_mode"] == "manual":

                    def cut_cancelled() -> bool:
                        return not Question.objects.filter(
                            pk=snapshot["id"],
                            content_revision=snapshot["content_revision"],
                            body_mode=snapshot["body_mode"],
                            processing_mode=snapshot["processing_mode"],
                            ocr_pending=True,
                        ).exists()

                    # Keep the existing request timeouts. Cancellation also
                    # covers account/HTTP-slot waiting and unstarted crops;
                    # an already-sent request can only be discarded locally.
                    defer_ink = figure_jobs.should_defer_inline()
                    with readers.cancellable_request(cut_cancelled):
                        return snapshot["id"], (
                            read_card(snapshot, store, defer_figure_ink=True)
                            if defer_ink
                            else read_card(snapshot, store)
                        )
                defer_ink = figure_jobs.should_defer_inline()
                return snapshot["id"], (
                    read_card(snapshot, store, defer_figure_ink=True) if defer_ink else read_card(snapshot, store)
                )
        except readers.ReaderRequestStopped:
            return snapshot["id"], {
                "state": Question.State.RED,
                "error": "已停止本机识读，本轮结果不再采用",
                "flags": [],
            }
        except readers.ReaderQuotaExhausted:
            # This is a task-wide pause signal.  Converting it into one red
            # card would make the worker repeat the same permanent failure for
            # every remaining question.
            raise
        except Exception as error:  # 单题失败不影响其他题
            logger.exception("read failed")
            detail = str(error).strip() or type(error).__name__
            return snapshot["id"], {"state": Question.State.RED, "error": f"识读出错：{detail}"[:280], "flags": []}
        finally:
            close_old_connections()

    foreign: list[dict] = []

    def _persist_locked(question_id: int, fields: dict) -> None:
        # _write_reading_result retries this call after a SQLite lock.  Work on
        # a copy so a retry still has split_readings/foreign_figures.
        fields = dict(fields)
        current = Paper.objects.select_for_update().filter(pk=paper.pk).first()
        if current is None or int((current.processing_plan or {}).get("revision", 0)) != revision:
            return
        question = Question.objects.select_for_update().filter(pk=question_id).first()
        if question is None:
            return
        snapshot = snapshots_by_id[question_id]
        if (
            question.content_revision != snapshot["content_revision"]
            or question.processing_mode != snapshot["processing_mode"]
            or question.body_mode != snapshot["body_mode"]
            or question.regions != snapshot["regions"]
        ):
            return
        split_readings = fields.pop("split_readings", None)
        defer_figure_job = fields.pop("_defer_figure_job", None)
        if question.body_mode == "source_image":
            if not question.ocr_pending or (
                _cut_content_protected(question) and not _has_library_ocr_upgrade(question)
            ):
                # A review/publication may happen without changing revision.
                # It is still authoritative over the late OCR response.
                question.ocr_pending = question.reread_requested = False
                question.save(update_fields=["ocr_pending", "reread_requested", "updated_at"])
                return
            source_current = _cut_source_current(question)
            if _usable_cut_reading(fields) and source_current:
                foreign.extend(fields.pop("foreign_figures", []))
                _cut_to_text(question, fields)
                return
            # Failed OCR does not erase the original-image body. Its last
            # error remains visible, and another read requires an explicit request.
            suggestion = {
                "revision": question.content_revision,
                "paper_revision": revision,
                "error": (fields.get("error") or EMPTY_STEM_UNKNOWN)
                if source_current
                else "原卷文件或裁片已变化，本轮识读未写入，请重新确认原卷范围。",
                "state": Question.State.RED,
            }
            if fields.get("error_kind"):
                suggestion["error_kind"] = fields["error_kind"]
            if fields.get("error_service"):
                suggestion["error_service"] = fields["error_service"]
            if fields.get("error_service_label"):
                suggestion["error_service_label"] = fields["error_service_label"]
            question.ocr_suggestion = suggestion
            # The card strip and the AI panel read two different fields, so the
            # same sentence used to be rendered twice. A configuration problem
            # is owned by ocr_suggestion alone; question.error stays empty so
            # one failure is shown in one place.
            if fields.get("error_kind") == "reader_not_configured":
                question.error = ""
            else:
                question.error = suggestion["error"]
            for key in ("read_a", "read_b", "read_c"):
                if key in fields:
                    setattr(question, key, fields[key])
            question.ocr_pending = question.reread_requested = False
            question.save(
                update_fields=[
                    "ocr_suggestion",
                    "ocr_pending",
                    "reread_requested",
                    "error",
                    "read_a",
                    "read_b",
                    "read_c",
                    "updated_at",
                ]
            )
            return
        foreign.extend(fields.pop("foreign_figures", []))
        if question.processing_mode == "manual":
            if not question.ocr_pending:
                return
            question.ocr_pending = False
            question.reread_requested = False
        _apply_reading_fields(question, fields)
        if (
            defer_figure_job is not None
            and not split_readings
            and not question.approved
            and not any(isinstance(f, dict) and f.get("source") == "manual" for f in (question.figures or []))
            and stored_or_derived_review(question).get("status") != CONFIRMED_NO_FIGURE
        ):
            from .models import FigureJob

            payload = dict(defer_figure_job)
            vision_auth = bool(payload.pop("_vision_authorized", False))
            figure_jobs.enqueue(
                question,
                kind=str(FigureJob.Kind.CLASSIFY_BIND),
                paper_revision=revision,
                vision_authorized=bool((current.processing_plan or {}).get("cloud_authorized")) or vision_auth,
                payload=payload,
            )
        if split_readings:
            try:
                _create_split_cards(question, split_readings)
            except Exception:  # noqa: BLE001 - 拆卡失败不能回滚已经识读好的第一张卡
                logger.exception("could not split screenshot cards for question %s", question.pk)
        else:
            # A complete read leaves no job; a concrete doubt gets exactly one
            # enlarged recheck later, without another request on the main lane.
            doubt_recheck.enqueue_if_needed(question)

    def persist(question_id: int, fields: dict) -> None:
        _write_reading_result(lambda: _persist_locked(question_id, fields))

    # Keep at most PARALLEL card jobs in flight.  Submitting the complete book
    # up front prevents a confirmed quota failure from stopping queued work.
    # A bounded window lets us cancel every not-yet-started card immediately;
    # jobs that were already running are allowed to finish but are not written
    # after the pause signal, so they remain safely resumable as READING.
    def _submit_snapshot(pool: ThreadPoolExecutor, snapshot: dict):
        if snapshot["body_mode"] == "source_image" or snapshot["processing_mode"] == "manual":
            _write_reading_result(
                lambda: Question.objects.filter(
                    pk=snapshot["id"], content_revision=snapshot["content_revision"], reread_requested=True
                ).update(reread_requested=False)
            )
        return pool.submit(contextvars.copy_context().run, work, snapshot)

    quota_error: readers.ReaderQuotaExhausted | None = None
    snapshot_iter = iter(snapshots)
    unsubmitted = len(snapshots)
    try:
        with ThreadPoolExecutor(max_workers=workers) as pool:
            pending = set()
            for _ in range(min(workers, len(snapshots))):
                pending.add(_submit_snapshot(pool, next(snapshot_iter)))
                unsubmitted -= 1
            _set_backlog(paper.pk, unsubmitted)
            while pending:
                if not _run_current(paper.pk, revision):
                    for future in pending:
                        future.cancel()
                    return
                done, pending = wait(pending, timeout=0.25, return_when=FIRST_COMPLETED)
                completed: list[tuple[int, dict]] = []
                for future in done:
                    try:
                        completed.append(future.result())
                    except readers.ReaderQuotaExhausted as error:
                        quota_error = error
                        break
                for question_id, fields in completed:
                    persist(question_id, fields)
                if quota_error is not None:
                    for future in pending:
                        future.cancel()
                    break
                for _ in completed:
                    _check_run(paper.pk, revision)
                    try:
                        snapshot = next(snapshot_iter)
                    except StopIteration:
                        break
                    pending.add(_submit_snapshot(pool, snapshot))
                    unsubmitted -= 1
                _set_backlog(paper.pk, unsubmitted)
    finally:
        _set_backlog(paper.pk, None)
    if not _run_current(paper.pk, revision):
        return
    if quota_error is not None:
        for snapshot in snapshots:
            if snapshot["body_mode"] == "source_image":
                Question.objects.filter(
                    pk=snapshot["id"], content_revision=snapshot["content_revision"], ocr_pending=True
                ).update(
                    ocr_pending=False,
                    reread_requested=False,
                    ocr_suggestion={"revision": snapshot["content_revision"], "error": str(quota_error)[:280]},
                )
            elif snapshot["processing_mode"] == "manual":
                Question.objects.filter(
                    pk=snapshot["id"], content_revision=snapshot["content_revision"], reread_requested=True
                ).update(reread_requested=False, ocr_pending=False)
        raise quota_error
    _write_reading_result(lambda: assign_foreign_figures(paper, foreign))
    if not figure_jobs.active_question_ids(paper.pk):
        _write_reading_result(lambda: distribute_figure_rows(paper))
        _write_reading_result(lambda: audit_figure_claims(paper, revision=revision))
        if verify_geometric_figures(paper, revision=revision):
            # 撤掉一张图会解开也可能改写归属，冲突清单必须按剩下的图重算，
            # 否则这一轮留给用户看的还是撤图之前那份。
            _write_reading_result(lambda: audit_figure_claims(paper, revision=revision))
        _write_reading_result(lambda: reconcile_geometric_figure_flags(paper))


def _same_box(figure: dict, others: list[dict]) -> bool:
    return any(
        o["page_idx"] == figure["page_idx"] and all(abs(a - b) < 1 for a, b in zip(o["bbox"], figure["bbox"]))
        for o in others
    )


FLAG_ROW_FIGURE = figure_policy.FLAG_ROW_FIGURE
FLAG_FOREIGN_FIGURE = figure_policy.FLAG_FOREIGN_FIGURE


def _single_row(candidates: list[dict]) -> list[dict] | None:
    """Candidates laid out left-to-right on one line of one page, else None."""
    if len(candidates) < 2 or len({item["page_idx"] for item in candidates}) != 1:
        return None
    row = sorted(candidates, key=lambda item: item["bbox"][0])
    for left, right in zip(row, row[1:]):
        top = max(left["bbox"][1], right["bbox"][1])
        bottom = min(left["bbox"][3], right["bbox"][3])
        shorter = min(left["bbox"][3] - left["bbox"][1], right["bbox"][3] - right["bbox"][1])
        if shorter <= 0 or (bottom - top) < 0.5 * shorter or right["bbox"][0] < left["bbox"][2] - 4:
            return None
    return row


def _needs_row_figure(question: Question) -> bool:
    review = stored_or_derived_review(question)
    return (
        not question.figures
        and not _figure_decision_protected(question)
        and not question.approved
        and review.get("source") != "human"
        and review.get("status") == BLOCKED_MISSING
        and bool(review.get("cue_matches"))
    )


def _row_targets(owner: Question, row: list[dict], by_key: dict) -> list[Question] | None:
    """The consecutive questions a shared figure row serves, else None.

    The row is printed either under the last of those questions (the common
    “13、14、15 题图” layout) or under the first, with the next questions set
    in the other column (汶源 9 月卷第 4–6 题).  Every other question must
    mention a figure and have none.
    """
    if owner.number is None:
        return None
    count = len(row)
    for first in (owner.number - count + 1, owner.number):
        raw_targets = [by_key.get((owner.group_id, first + index)) for index in range(count)]
        if any(item is None for item in raw_targets):
            continue
        targets = [item for item in raw_targets if item is not None]
        others = [item for item in targets if item is not owner]
        if all(_needs_row_figure(item) for item in others):
            return targets
    return None


def _drop_borrowed_copies(paper: Paper, boxes: list[dict], keep: set[int]) -> None:
    """A reader's “this is question N's figure” guess loses to the row order."""
    for question in paper.questions.filter(processing_mode="auto", body_mode="text").exclude(
        id__in=keep | _continued_existing_ids(paper)
    ):
        if _figure_decision_protected(question):
            continue
        figures = [
            figure
            for figure in question.figures or []
            if not (figure.get("source") == "other" and _same_box(figure, boxes))
        ]
        if len(figures) == len(question.figures or []):
            continue
        previous_review = stored_or_derived_review(question)
        question.figures = figures
        question.figure_review = recheck_automatic_review(
            stem=question.stem, options=question.options, figures=figures, previous=previous_review
        )
        flags = [flag for flag in question.flags or [] if flag != FLAG_FOREIGN_FIGURE]
        question.flags = _flags_after_figure_review(flags, question.figure_review, figures)
        if question.state in {Question.State.GREEN, Question.State.YELLOW}:
            question.state = Question.State.YELLOW if question.flags else Question.State.GREEN
        _invalidate_approval(question)
        question.save()


def distribute_figure_rows(paper: Paper) -> int:
    """Hand out a shared row of figures to the consecutive questions it serves.

    Exams often print the figures of questions 13, 14 and 15 side by side below
    question 15.  Only question 15's range contains them, so 13 and 14 end up
    “missing” a figure while 15 may claim the wrong one.  When the row holds
    exactly one figure per question — the other questions of the run all
    mention a figure yet have none — assign them left to right and flag every
    card so a person confirms the pairing.  No model call is made.
    """
    changed = 0
    questions = list(
        paper.questions.filter(processing_mode="auto", body_mode="text")
        .exclude(pk__in=_continued_existing_ids(paper))
        .order_by("group_id", "number", "id")
    )
    by_key = {(question.group_id, question.number): question for question in questions}
    for owner in questions:
        if _figure_decision_protected(owner):
            continue
        row = _single_row([item for item in owner.figure_candidates or [] if item.get("bbox")])
        if row is None:
            continue
        targets = _row_targets(owner, row, by_key)
        if targets is None:
            continue
        # The row's order is one piece of evidence; the owner's own reader is
        # another. When they agree on the owner's exact box, only the owner's
        # pairing is confirmed. Each other card still needs its own reading
        # evidence or a person's confirmation.
        own_box = row[targets.index(owner)]
        claimed = {label for label, role in ((owner.read_a or {}).get("figures") or {}).items() if role == "stem"}
        owner_confirmed = claimed == {str(own_box.get("label"))} and own_box.get("label") is not None
        for question, figure in zip(targets, row):
            # One reader's agreement validates that question's pairing only.
            own_candidate_labels = {
                str(item.get("label"))
                for item in question.figure_candidates or []
                if figure_claims.frame_key(item) == figure_claims.frame_key(figure) and item.get("label") is not None
            }
            own_reader_roles = (question.read_a or {}).get("figures") or {}
            confirmed = (
                owner_confirmed
                if question is owner
                else any(own_reader_roles.get(label) == "stem" for label in own_candidate_labels)
            )
            box = {"slot": "stem", "page_idx": figure["page_idx"], "bbox": list(figure["bbox"]), "source": "row"}
            question.figures = [box]
            question.figure_review = automatic_review(
                stem=question.stem,
                options=question.options,
                candidate_labels=set(),
                assignments={},
                figures=question.figures,
            )
            flags = [flag for flag in (question.flags or []) if not figure_flag(flag) and flag != FLAG_ROW_FIGURE]
            flags = _flags_after_figure_review(flags, question.figure_review, question.figures)
            question.flags = flags if confirmed else [*flags, FLAG_ROW_FIGURE]
            if question.state in {Question.State.GREEN, Question.State.YELLOW}:
                question.state = Question.State.YELLOW if question.flags else Question.State.GREEN
            _invalidate_approval(question)
            question.save()
            changed += 1
        _drop_borrowed_copies(paper, row, {question.id for question in targets})
    return changed


def assign_foreign_figures(paper: Paper, foreign: list[dict]) -> None:
    """读 A 题时发现某张图印着"第 N 题图"：把它交给第 N 题（常见于几道题的图排在同一行）。"""
    for item in foreign:
        targets = paper.questions.filter(number=item["number"], processing_mode="auto", body_mode="text")
        targets = targets.exclude(pk__in=_continued_existing_ids(paper))
        if item.get("group_id") is not None:
            targets = targets.filter(group_id=item["group_id"])
        # 老数据可能没有题组。遇到同题号多于一张时宁可不猜，也不能把图跨章节贴错。
        if targets.count() != 1:
            continue
        target = targets.first()
        if target is None or _figure_decision_protected(target):
            continue
        if _same_box(item, target.figures):
            continue
        previous_review = stored_or_derived_review(target)
        had_own_figures = any(f.get("source") not in {"other", "row", "shared"} for f in target.figures or [])
        target.figures = target.figures + [
            {"slot": "stem", "page_idx": item["page_idx"], "bbox": item["bbox"], "source": "other"}
        ]
        target.figure_review = recheck_automatic_review(
            stem=target.stem, options=target.options, figures=target.figures, previous=previous_review
        )
        target.flags = _flags_after_figure_review(target.flags, target.figure_review, target.figures)
        # Another card's reader said this picture belongs here.  That is only
        # convincing when this question mentions a figure it does not have yet;
        # otherwise (it already has its own figures, or never mentions one) the
        # guess may be a mislabel, so a person confirms it.
        if had_own_figures or not target.figure_review.get("cue_matches"):
            target.flags = [flag for flag in target.flags if flag != FLAG_FOREIGN_FIGURE] + [FLAG_FOREIGN_FIGURE]
        elif figure_policy.figures_outside_own_range(target.regions, target.figures):
            # 上面那条通道刻意不提示，因为同行排图时它通常是对的。可这张图要是
            # 落在本题范围外面，说明本题的范围根本没圈住它 —— 重新识读时那个
            # 指认未必还在，范围少了图也会让这道题在成品卷上没法做。
            # 真实案例：八下 p136 第 4 题 id=1083，范围只有一行字高，图在范围外。
            target.flags = [flag for flag in target.flags if flag != figure_policy.FLAG_FIGURE_OUTSIDE_RANGE]
            target.flags = [*target.flags, figure_policy.FLAG_FIGURE_OUTSIDE_RANGE]
        if target.state in {Question.State.GREEN, Question.State.YELLOW}:
            target.state = Question.State.YELLOW if target.flags else Question.State.GREEN
        _invalidate_approval(target)
        target.save()


def _parallel_figure_protected(question: Question, *, allow_auto_fallback: bool = False) -> bool:
    """Protect human figure/approval decisions without letting text edits drop MinerU figures."""
    mode_protected = question.processing_mode != "auto" and not (
        allow_auto_fallback
        and question.start_source == "single_image"
        and is_auto_fallback_single_image(question.paper)
    )
    return bool(
        question.approved
        or question.publications.filter(status=PublishedQuestion.Status.PUBLISHED).exists()
        or mode_protected
        or question.body_mode != "text"
        or (question.figure_review or {}).get("source") == "human"
        or any(item.get("source") == "manual" for item in question.figures or [])
    )


def _figure_decision_protected(question: Question) -> bool:
    return bool(question.edited or _parallel_figure_protected(question))


def _figure_slot(card: Question, key: str) -> str:
    """Which slot of this card carries the contested frame (``stem`` if absent)."""
    for figure in card.figures or []:
        for piece in figure_claims.figure_frames(figure):
            if figure_claims.frame_key(piece) == key:
                return str(figure.get("slot") or "stem")
    return "stem"


def _resolve_figure_claim_winner(questions: list[Question], ledger: dict) -> list[Question]:
    """Give every contested source frame to a single card.

    When the same printed picture ends up on two cards, both cards show it and a
    person has to delete one by hand.  The card that says 如图 keeps it; the other one
    loses the crop and its own review re-runs, so a card that really needs a picture
    falls back to 缺图并等人工 and a card that never wanted one simply loses it.  A frame
    that is only shared on purpose (原卷注明多题共用) or that the text cannot separate is
    left exactly as it was: a wrong guess moves a correct picture onto the wrong card.

    只收口题干配图。选项配图（图属于某个选项）是另一回事：四道选择题各带一张图
    时这些图横排在同一行，邻题的候选范围会一起圈到它们，于是它们互相「抢」对方
    的选项图——而「题干有没有说如图」回答不了「这张图属于谁」，题干里的如图指的是
    题干自己的配图，不是选项图。用题干提示词去判选项图，会把邻题那一张撤掉，
    那道题就真的少一张图了（实测这就是 1.14.4 的回归）。选项图的归属不一致仍按
    原来的做法标出来交给人。
    """
    by_pk = {question.pk: question for question in questions}
    changed: list[Question] = []
    # ledger["conflicts"] is {str(question_id): [frame_key, ...]}, so it is read the
    # other way round to report one line per contested picture.
    contested: dict[str, list[int]] = {}
    for owner_id, keys in (ledger.get("conflicts") or {}).items():
        for key in keys:
            contested.setdefault(key, []).append(int(owner_id))
    for key, owners in sorted(contested.items()):
        raw_claimants = [by_pk.get(int(pk)) for pk in owners]
        if any(card is None for card in raw_claimants):
            continue
        claimants = [card for card in raw_claimants if card is not None]
        if any(_figure_decision_protected(card) for card in claimants):
            continue
        if any(_figure_slot(card, key) != "stem" for card in claimants):
            # 有人把同一张图认作某个选项的图：这不是「谁要图谁留」能判的。
            continue
        winner = figure_policy.contest_winner(
            [{"id": card.pk, "stem": card.stem, "options": card.options} for card in claimants]
        )
        if winner is None:
            continue
        for loser in claimants:
            if loser.pk == winner:
                continue
            kept = [
                figure
                for figure in loser.figures or []
                if all(figure_claims.frame_key(piece) != key for piece in figure_claims.figure_frames(figure))
            ]
            if len(kept) == len(loser.figures or []):
                continue
            loser.figures = kept
            loser.figure_review = recheck_automatic_review(
                stem=loser.stem, options=loser.options, figures=kept, previous=loser.figure_review
            )
            loser.flags = _flags_after_figure_review(loser.flags, loser.figure_review, kept)
            _invalidate_approval(loser)
            loser.save()
            changed.append(loser)
    return changed


def audit_figure_claims(paper: Paper, *, revision: int | None = None) -> dict:
    """Apply explicit shared captions, settle competing claims, and flag the rest."""
    blocks_by_page = defaultdict(list)
    for block in _block_dicts(paper):
        blocks_by_page[int(block["page_idx"])].append(block)
    with transaction.atomic():
        current = Paper.objects.select_for_update().get(pk=paper.pk)
        if revision is not None and int((current.processing_plan or {}).get("revision", 0)) != revision:
            return {}
        questions = list(current.questions.select_for_update().order_by("group_id", "number", "id"))
        continued = _continued_existing_ids(current)
        by_key = defaultdict(list)
        for question in questions:
            by_key[(question.group_id, question.number)].append(question)
        all_blocks = [block for values in blocks_by_page.values() for block in values]
        initial_ledger = figure_claims.build_ledger(
            [
                {
                    "id": question.pk,
                    "group_id": question.group_id,
                    "number": question.number,
                    "candidates": question.figure_candidates,
                    "figures": question.figures,
                }
                for question in questions
            ],
            all_blocks,
        )
        declarations = {
            entry["key"]: entry["shared_caption"] for entry in initial_ledger["figures"] if entry.get("shared_caption")
        }
        handled = set()
        for owner in questions:
            if owner.pk in continued or _figure_decision_protected(owner):
                continue
            for candidate in [*(owner.figure_candidates or []), *(owner.figures or [])]:
                key = figure_claims.frame_key(candidate)
                if key is None or (owner.group_id, key) in handled:
                    continue
                declaration = declarations.get(key)
                if declaration is None or owner.number not in declaration["numbers"]:
                    continue
                targets = [by_key[(owner.group_id, number)] for number in declaration["numbers"]]
                if any(len(items) != 1 for items in targets):
                    continue
                handled.add((owner.group_id, key))
                for (target,) in targets:
                    if target.pk in continued or _figure_decision_protected(target):
                        continue
                    if any(
                        figure_claims.frame_key(piece) == key
                        for figure in target.figures or []
                        for piece in figure_claims.figure_frames(figure)
                    ):
                        continue
                    target.figures = [
                        *(target.figures or []),
                        {
                            "slot": "stem",
                            "page_idx": candidate["page_idx"],
                            "bbox": list(candidate["bbox"]),
                            "source": "shared",
                            "shared_numbers": declaration["numbers"],
                        },
                    ]
                    target.figure_review = recheck_automatic_review(
                        stem=target.stem, options=target.options, figures=target.figures, previous=target.figure_review
                    )
                    target.flags = _flags_after_figure_review(target.flags, target.figure_review, target.figures)
                    if figure_policy.FLAG_SHARED_FIGURE not in target.flags:
                        target.flags.append(figure_policy.FLAG_SHARED_FIGURE)
                    if target.state in {Question.State.GREEN, Question.State.YELLOW}:
                        target.state = Question.State.YELLOW
                    target.save()
        ledger = figure_claims.build_ledger(
            [
                {
                    "id": question.pk,
                    "group_id": question.group_id,
                    "number": question.number,
                    "candidates": question.figure_candidates,
                    "figures": question.figures,
                    "protected": _figure_decision_protected(question) or question.pk in continued,
                }
                for question in questions
            ],
            all_blocks,
        )
        if _resolve_figure_claim_winner(questions, ledger):
            # 一张图改判给别的题之后，冲突清单要重算，否则刚解开的还会被标黄。
            ledger = figure_claims.build_ledger(
                [
                    {
                        "id": question.pk,
                        "group_id": question.group_id,
                        "number": question.number,
                        "candidates": question.figure_candidates,
                        "figures": question.figures,
                        "protected": _figure_decision_protected(question) or question.pk in continued,
                    }
                    for question in questions
                ],
                all_blocks,
            )
        for question in questions:
            if question.pk in continued or _figure_decision_protected(question):
                continue
            conflict_keys = ledger["conflicts"].get(str(question.pk), [])
            flags = [flag for flag in question.flags or [] if flag != figure_policy.FLAG_FIGURE_CLAIM_CONFLICT]
            if conflict_keys:
                flags.append(figure_policy.FLAG_FIGURE_CLAIM_CONFLICT)
            if flags == question.flags:
                continue
            question.flags = flags
            if question.state in {Question.State.GREEN, Question.State.YELLOW}:
                question.state = Question.State.YELLOW if flags else Question.State.GREEN
            question.save(update_fields=["flags", "state", "updated_at"])
        plan = deepcopy(current.processing_plan or {})
        plan["figure_assignment_audit"] = ledger
        current.processing_plan = plan
        current.save(update_fields=["processing_plan", "updated_at"])
        paper.processing_plan = plan
    return ledger


GEOMETRIC_SOURCES = ("other", "row", "shared")
GEOMETRIC_FLAG_BY_SOURCE = {
    "other": figure_policy.FLAG_FOREIGN_FIGURE,
    "row": figure_policy.FLAG_ROW_FIGURE,
    "shared": figure_policy.FLAG_SHARED_FIGURE,
}
AUTO_FIGURE_SOURCE = "auto"


def reconcile_geometric_figure_flags(paper: Paper, dry_run: bool = False) -> int:
    """把「几何挂图必然带一句请核对」这条约定补回来。

    row / other / shared 三种图都不是识读自己认下的，是同行排图或别的题的识读指过来
    的。每一处挂图都顺手挂上对应的旗标，可 ``_flags_after_figure_review`` 只按 review
    的状态重选旗标，会把别人挂的那句一并摘掉，之后再没有一处补回来。真库实测 959 张卡
    里有 19 张因此一句提示都没有，其中 16 张还是绿的——卡是绿的、旗是空的，老师看不出
    卡上这张图不是识读认下的那道（汶源初四月考第 10 题那张图甚至印在上一页）。

    这里只加旗标，不动图，也不摘任何东西：人工框过、人工核对过、已经通过的卡一律
    跳过（那是人的决定），已经挂着几何旗标的卡也跳过（已经有人在核对了），图本来
    就落在本题范围里面的同样跳过——那种由识读自己认下，不归这条兜底管。

    ``FLAG_FIGURE_OUTSIDE_RANGE`` 本身也算「已经挂着」：这句和那三个几何旗是两回事，
    早先漏了它自己，于是每跑一遍就把同一句原样重写一遍、再报一遍「命中」，跑第二遍
    仍然是 22 张。清完的库再跑一次应当是 0，否则「命中 22 张」是在报一件没发生的事。
    """

    already_flagged = {*GEOMETRIC_FLAG_BY_SOURCE.values(), figure_policy.FLAG_FIGURE_OUTSIDE_RANGE}
    changed = 0
    for question in paper.questions.filter(processing_mode="auto", body_mode="text").order_by("id"):
        figures = question.figures or []
        if not any(isinstance(figure, dict) and figure.get("source") in GEOMETRIC_SOURCES for figure in figures):
            continue
        if _figure_decision_protected(question) or set(question.flags or []) & already_flagged:
            continue
        if not figure_policy.figures_outside_own_range(question.regions, figures):
            continue
        question.flags = [
            *[flag for flag in question.flags or [] if flag != figure_policy.FLAG_FIGURE_OUTSIDE_RANGE],
            figure_policy.FLAG_FIGURE_OUTSIDE_RANGE,
        ]
        if question.state in {Question.State.GREEN, Question.State.YELLOW}:
            question.state = Question.State.YELLOW
        if not dry_run:
            _invalidate_approval(question)
            question.save()
        changed += 1
    return changed


ANCHOR_MISMATCH_FLAG_PREFIX = "这张卡题号那一行印着「"


def reconcile_anchor_reading_flags(paper: Paper, dry_run: bool = False) -> int:
    """把「卡号那一行的话，识读出来的内容里认不出」这条兜底补回来。

    这条判据只在 ``read_card`` 里算，也就是只在识读那一刻。一张卡是在这条规则
    存在之前读出来的，或者读完之后又被别处的改动动过，就永远没有这句话——
    而卡上明明已经不符合判据了。

    真库实测（2026-10-11，959 张）：25 张现在符合判据，**25 张全都没挂上**，
    其中 5 张还是绿卡、旗是空的：

      八下第 2 题 #965  纸上印的是农业合作社储藏农产品那道，卡上却是章末回顾
      九上第 2 题 #1153 纸上印的是「下列函数的图象位于第一、三象限的有」，卡上
                        却是整段「读一读 反比例函数与三等分角」
      九上第 3 题 #1156 纸上印的是「矩形面积为9 试用图象表示两邻边关系」，卡上是
                        「科技小组野外考察…压强 p」
      八下第 4 题 #956  纸上印的是三角形第三边那道，卡上是矩形土地建花园
      八下第 4 题 #1069 纸上印的是12 个直角三角形拼成的图形，卡上是四边形坐标

    这 5 张印在学生卷上和正常题一模一样，界面上也看不出异常。这里只加旗标，
    不动一个字：人工改过字、人工核对过、已经通过的卡一律跳过（那是人的决定）。
    只提示，不擅自改。

    ⚠️ 反过来也做：判据修好之后，之前按老判据挂上去的话要撤掉（2026-10-24）。
    老判据拿**出处**那句去比对，而出处早就被单独拆进「题源」字段了，认不出来是
    必然的 —— 真库 10 张里 9 张是这么误报的（#1085~#1099，同一份卷子）。
    撤旗标不撤销「通过」：内容一个字没动，卡本来就没问题。
    """
    printed_by_seq = {
        block.get("seq"): str(block.get("text") or "") for block in _block_dicts(paper) if block.get("seq") is not None
    }
    changed = 0
    for question in paper.questions.filter(processing_mode="auto", body_mode="text").order_by("id"):
        printed = printed_by_seq.get(question.source_anchor_seq)
        reading = "".join([question.stem or "", *(question.options or {}).values(), question.analysis or ""])
        if any(str(flag).startswith(ANCHOR_MISMATCH_FLAG_PREFIX) for flag in question.flags or []):
            # 已经挂着这句话：按现在的判据重算一次。仍然成立就留着，不成立就撤。
            #
            # 保护口径跟「加旗标」那边不一样，这是有意的：
            #   * 人工**改过字**、**已通过** —— 那是人对这张卡下的结论，不能动。
            #   * 人工确认过「这题确实没图」 —— 跟这句话无关。不能因为它让误报永远
            #     撤不掉：真库 #1089 就是这样（2026-10-25 凌晨人工确认无图，同一天
            #     这条误报挂上了），撤旗标不动他那个确认，也不推翻他任何一个决定。
            if not printed or question.approved or question.edited:
                continue
            if textnorm.anchor_reading_mismatch(printed, reading, question.origin or ""):
                continue
            question.flags = [
                flag for flag in (question.flags or []) if not str(flag).startswith(ANCHOR_MISMATCH_FLAG_PREFIX)
            ]
            if question.state in {Question.State.GREEN, Question.State.YELLOW}:
                question.state = Question.State.YELLOW if question.flags else Question.State.GREEN
            if not dry_run:
                question.save()
            changed += 1
            continue
        if _figure_decision_protected(question):
            continue
        if not printed:
            continue
        probe = textnorm.anchor_reading_mismatch(printed, reading, question.origin or "")
        if not probe:
            continue
        question.flags = [
            *(question.flags or []),
            (
                f"这张卡题号那一行印着「{probe}…」，但识读出来的内容里认不出这句话，"
                "卡上可能是另一道题；请对照原书确认这张卡的范围和内容"
            ),
        ]
        if question.state in {Question.State.GREEN, Question.State.YELLOW}:
            question.state = Question.State.YELLOW
        if not dry_run:
            _invalidate_approval(question)
            question.save()
        changed += 1
    return changed


# ``auto`` 配图判为手写之后，是真的撤下来，还是只在卡上说一声。见
# ``_flag_doubtful_figures`` 里的实测数据：这条路线的准确率还撑不起破坏性的动作。
AUTO_FIGURES_ARE_WITHDRAWN = False


def _wants_handwritten_check(figure: dict, flags: set[str]) -> bool:
    """Which pictures on a card still owe the reader a look at the ink.

    几何配图（同行分配、别题转赠、共用图注）自带一个「请核对」的旗标，所以原来只要
    「来源在表里且旗标在卡上」就能选中。``auto`` 没有这样的旗标——它是识读自己认的，
    或者本地兜底塞上去的——以前一次都没被看过。

    真卷实测（5 份、93 张配图）挂在 auto 上的手写有 8 张：胜利初一第 12、21、25 题，
    胜利初二第 8、24 题，凤城高一第 5、10、15 题。其中两处还是本地兜底干的：题干写了
    「如图」、识读又说找不到图时，剩下那一个候选框被直接算成题图，一次模型都没问
    （胜利初一第 21 题，整条 726×95 的铅笔演算被贴到一个三角形题上）。

    选项槽也收进来了——早先排除它们是因为「撤错选项图整道选择题就做不出来」，
    而现在 auto 这一路只标不撤，这个顾虑不成立了：多一句提醒的代价是零，漏掉两张
    学生草稿的代价是选择题里混进涂鸦（凤城高一第 10 题，识读自己认成选项 B、D）。
    要真撤的时候选项槽仍然不撤，见 ``_settle_doubtful_figures``。
    """
    source = figure.get("source")
    if source in GEOMETRIC_SOURCES:
        return GEOMETRIC_FLAG_BY_SOURCE[source] in flags
    return source == AUTO_FIGURE_SOURCE


def verify_geometric_figures(paper: Paper, *, revision: int | None = None) -> int:
    """Put every geometrically attached figure back in front of the reader.

    ``assign_foreign_figures``, ``distribute_figure_rows`` and the shared-caption
    pass all run after the last card was read, so no vision call ever looked at
    the picture they attached: a scribbled answer, a header photo or show-through
    can land on a card, and only the flag they raise asks a person to spot it.

    Each flagged card is shown to the same reader twice over: first "is this
    printed on the sheet", and, for whatever that call left out, a harder second
    question with a hard standard - "not one printed mark anywhere in it".  One
    call flips (the same strip came back all-``none`` after a single word was
    added to the prompt), which is why the removal decision needs two.

    The second call gets its own frame: each surviving candidate is cropped on
    its own, at full size, instead of being judged again inside the same strip.
    A row of small option figures is the case this protects - four pictures side
    by side are hard to tell apart even enlarged, and asking twice about the
    same blurry evidence twice returns the same wrong answer twice, which takes
    all four away at once.  Removal now needs two different framings to agree.

    What both calls agree on comes off.  Two rounds on 134 real cards agreed on
    "handwritten from edge to edge" for 7 candidates, and reading those 7 by eye
    found a printed rhombus among them - a fuzzy scan the reader took for
    handwriting.  The owner asked for removal anyway: a mistaken removal costs one
    hand-drawn replacement, while shipping every card with a doubtful picture
    costs trust on every run.

    The same two questions now also cover ``auto`` pictures - the ones a reading
    named itself, and the ones the local fallback bound because the stem said
    "如图" while the reader said it could not find the figure.  Measured on five
    real papers, 93 figures in all: seven ``auto`` stem figures came back
    "handwritten edge to edge", six of them read by eye were genuinely the
    student's own drawing and one was a printed solid printed over with working.
    Every withdrawal therefore also raises a flag naming what happened, so that
    last case is one click from being put back rather than silently gone.

    An unreadable answer, a request error, or a candidate that cannot be cropped
    leaves the card exactly as it was.  Returns the number of cards changed.
    """
    engine = readers.primary_engine()
    if engine is None:
        return 0
    if revision is None:
        revision = int((paper.processing_plan or {}).get("revision", 0))
    targets = []
    for question in (
        paper.questions.filter(processing_mode="auto", body_mode="text")
        .exclude(pk__in=_continued_existing_ids(paper))
        .order_by("group_id", "number", "id")
    ):
        if _figure_decision_protected(question):
            continue
        flags = set(question.flags or [])
        audited_ink = figure_ink.audited_keys((question.figure_review or {}).get("ink_audit"))
        pending = [
            figure
            for figure in question.figures or []
            if _wants_handwritten_check(figure, flags)
            and not (figure.get("source") == AUTO_FIGURE_SOURCE and candidate_key(figure) in audited_ink)
        ]
        if pending:
            targets.append((question, pending))
    if not targets:
        return 0

    store = PageStore(paper)
    changed = 0
    for question, pending in targets:
        if not _run_current(paper.pk, revision):
            break
        # 编号跟着候选框的顺序走，模型点到的号才能对回这张几何配的图。框残缺
        # （宽或高为零、坐标反了）的候选先剔掉：它既裁不出图，也进不了编号，
        # 留着会让下面按它配对时直接崩。
        candidates = [item for item in question.figure_candidates or [] if figure_claims.frame_key(item) is not None]
        keys = {figure_claims.frame_key(item): item for item in candidates}
        paired = [(figure, keys.get(figure_claims.frame_key(figure))) for figure in pending]
        indexed = [(figure, candidate) for figure, candidate in paired if candidate is not None]
        unnumbered = [figure for figure, candidate in paired if candidate is None]
        # 别题转赠过来的图，本卡一个候选框都没有——它本来就属于别人的范围。条图
        # 那一套（要给模型编号、再和候选配对）在这里根本搭不起来，以前正是直接
        # continue：整张卡一次都没看过。实测凤城高一第 14 题就是这么过的——三张
        # 别题转赠的图里混了一张学生的铅笔草稿，闸门连问都没问。
        # 没有编号可用的图走另一条不需要编号的路：单独裁、放到最大，问一次。
        dropped: set[str] = set()
        for figure in unnumbered:
            one = _figure_alone(store, figure)
            if one is None:
                continue
            try:
                verdict = readers.confirm_all_handwritten(engine, imaging.jpeg_data_url(one), [1])
            except readers.ReaderError:
                verdict = None
            if verdict == {1}:
                key = figure_claims.frame_key(figure)
                if key is not None:
                    dropped.add(key)
        if not indexed:
            if not dropped:
                continue
            if _settle_doubtful_figures(question, dropped):
                changed += 1
            continue
        try:
            strip = imaging.figure_strip(
                store.load, [{"page_idx": item["page_idx"], "bbox": list(item["bbox"])} for item in candidates]
            )
        except (ValueError, OSError):
            continue
        if strip is None:
            continue
        positions = {figure_claims.frame_key(item): index for index, item in enumerate(candidates, 1)}
        indexed = [
            (figure, positions[figure_claims.frame_key(candidate)])
            for figure, candidate in paired
            if candidate is not None
        ]
        try:
            answer = readers.verify_figure_ownership(
                engine, imaging.jpeg_data_url(strip), question.stem, len(candidates)
            )
        except readers.ReaderError:
            answer = None
        if answer is not None:
            doubtful = [position for _, position in indexed if position not in answer]
            if doubtful:
                # 一次判定会翻转，而撤图是破坏性的，所以只对判否的那几幅再问一次，
                # 而且换成一条硬标准：有没有一笔印刷的内容。问不出来就当没问。
                try:
                    confirmed = readers.confirm_all_handwritten(engine, imaging.jpeg_data_url(strip), doubtful)
                except readers.ReaderError:
                    confirmed = None
                for figure, position in indexed:
                    if position in (confirmed or set()):
                        key = figure_claims.frame_key(figure)
                        if key is not None and _figure_alone_says_handwritten(engine, store, figure):
                            dropped.add(key)
        if not dropped:
            continue
        if _settle_doubtful_figures(question, dropped):
            changed += 1
    return changed


def _figure_alone(store, figure: dict):
    """One figure cropped cleanly on its own (no blue frame, no number) and blown up."""
    try:
        return imaging.crop_candidate_clean(
            store.load, {"page_idx": figure["page_idx"], "bbox": list(figure["bbox"])}, min_short_side=360
        )
    except (ValueError, OSError, KeyError, TypeError):
        return None


def _figure_alone_says_handwritten(engine, store, figure: dict) -> bool:
    """第二问必须单独裁、放到最大再看一次。

    用同一张条图再问一遍等于用同样糊的证据问两次：四道选择题的图横排在一起时每张
    本来就小，放大后并排更认不出，两问会一起指向「都是手写」，四张图就这么没了。
    单独一张看清楚了，答案才作数。
    """
    one = _figure_alone(store, figure)
    if one is None:
        return False
    try:
        return readers.confirm_all_handwritten(engine, imaging.jpeg_data_url(one), [1]) == {1}
    except readers.ReaderError:
        return False


def _withdraw_figures(question: Question, dropped: set[str]) -> bool:
    """Take the named frames off the card and let the review pick new flags."""
    unprinted = [figure for figure in question.figures or [] if figure_claims.frame_key(figure) in dropped]
    figures = [figure for figure in question.figures or [] if figure_claims.frame_key(figure) not in dropped]
    if len(figures) == len(question.figures or []):
        return False
    previous_review = stored_or_derived_review(question)
    review = recheck_automatic_review(
        stem=question.stem, options=question.options, figures=figures, previous=previous_review
    )
    # 「已按顺序分配」在图被撤走之后就是假话，先摘掉再让复判重选旗标。
    stale = {
        GEOMETRIC_FLAG_BY_SOURCE[figure["source"]]
        for figure in unprinted
        if figure.get("source") in GEOMETRIC_FLAG_BY_SOURCE
    }
    flags = _flags_after_figure_review([flag for flag in question.flags or [] if flag not in stale], review, figures)
    question.figures = figures
    question.figure_review = review
    # 撤图是机器替人做的决定，撤错了得让人看得见、点得回来——实测 7 次里有 1 次
    # 把印好的图连同学生演算一起当成手写撤了。
    flags = [flag for flag in flags if flag != figure_policy.FLAG_WITHDRAWN_FIGURE]
    flags.append(figure_policy.FLAG_WITHDRAWN_FIGURE)
    question.flags = flags
    if question.state in {Question.State.GREEN, Question.State.YELLOW}:
        question.state = Question.State.YELLOW
    _invalidate_approval(question)
    question.save()
    return True


def _flag_doubtful_figures(question: Question, dropped: set[str]) -> bool:
    """把「看着像手写」的 auto 配图指出来，但不把它从题上拿掉。

    几何配图照旧撤：那是 1.14.5 就发出去的行为，134 张真卡量过两轮都同意，撤错了
    手工再框一次。``auto`` 不一样——实测五份真卷 86 张图，三轮跑下来 14 次撤回里
    11 次是真手写、3 次是印好的图（口镇第 14 题那个印好的三棱柱、凤城第 7 题左边印
    着「D. m≤2」），而且两次单跑只有 3 张重合。撤图是破坏性的，在这个准确率上
    拿印刷图去换，只能改成让卡自己说「这张像手写，请确认」。

    ``AUTO_FIGURES_ARE_WITHDRAWN`` 是这条取舍的唯一开关，换回自动撤改它一个值。
    """
    if not any(figure_claims.frame_key(figure) in dropped for figure in question.figures or []):
        return False
    flags = [flag for flag in question.flags or [] if flag != figure_policy.FLAG_DOUBTFUL_FIGURE]
    flags.append(figure_policy.FLAG_DOUBTFUL_FIGURE)
    question.flags = flags
    if question.state == Question.State.GREEN:
        question.state = Question.State.YELLOW
    question.save()
    return True


def _settle_doubtful_figures(question: Question, dropped: set[str]) -> bool:
    """Split the withdrawal: geometric gifts go, the reader's own pictures only speak up."""
    sources: dict[str, set[str]] = {}
    for figure in question.figures or []:
        key = figure_claims.frame_key(figure)
        if key in dropped:
            sources.setdefault(key, set()).add(str(figure.get("source")))
    geometric = {key for key, seen in sources.items() if seen & set(GEOMETRIC_SOURCES)}
    automatic = dropped - geometric
    # 选项槽永远不撤：撤错了这道选择题就做不出来，题干图撤错还能重框。要撤的只有
    # 题干图，其余一律只在卡上说一声。
    safe = set()
    for figure in question.figures or []:
        key = figure_claims.frame_key(figure)
        if key in automatic and str(figure.get("slot")) in readers.OPTION_KEYS:
            safe.add(key)
    changed = False
    if geometric:
        changed = _withdraw_figures(question, geometric) or changed
    if AUTO_FIGURES_ARE_WITHDRAWN and (automatic - safe):
        changed = _withdraw_figures(question, automatic - safe) or changed
    if (automatic & safe) or (not AUTO_FIGURES_ARE_WITHDRAWN and automatic):
        changed = _flag_doubtful_figures(question, automatic) or changed
    return changed


# ---------------------------------------------------------------- 总控


def _set_if_plan_current(paper: Paper, revision: int, **fields) -> bool:
    def _write() -> bool:
        current = Paper.objects.select_for_update().filter(pk=paper.pk).first()
        if current is None or int((current.processing_plan or {}).get("revision", 0)) != revision:
            return False
        for key, value in fields.items():
            setattr(current, key, value)
        current.save(update_fields=[*fields, "updated_at"])
        for key, value in fields.items():
            setattr(paper, key, value)
        return True

    return db_retry.run_sqlite_write(_write, label="set_if_plan_current")


FLAG_PARALLEL_FIGURE = "截图配图由 MinerU 与看图识读同步抠出，请对照原图核对配图。"
FLAG_PARALLEL_FIGURE_PENDING = "截图配图还在后台抠图，稍后刷新题卡查看。"
PARALLEL_FIGURE_GRACE_SECONDS = 2.0
FLAG_SPLIT_RANGE_MINERU = "原题卡范围按 MinerU 版面切到本题；题号没有完全对上，请核对左边是否正好是这道题"
FLAG_SPLIT_RANGE_FALLBACK = "未取得 MinerU 单题范围，无法生成原卷文字差分。原题卡暂用整张截图，请点“调整范围”框出本题"
FLAG_SPLIT_RANGE_PENDING = "MinerU 正在后台核对原题卡分界，稍后刷新查看更准确的范围"
FLAG_SPLIT_RANGE_VISUAL = "没有印刷题号，已按截图版面分成上下/左右块；请核对左边是否正好是这道题"
FLAG_MINERU_SUPPLEMENT = "MinerU 补出的题：题号和题面取自 MinerU 版面；题号或开头可能被裁掉，请对照原卷核对并调整范围"
FLAG_LAYOUT_PLAN = "AI 切法提案：题号和位置由整页视觉定位补出，请对照原卷核对范围；文字需另读或核对"
LAYOUT_PLAN_GRACE_SECONDS = 12.0
LAYOUT_PLAN_MAX_PAGES = 4
SPLIT_REGION_GRACE_SECONDS = 2.0


_ACTIVE_MINERU_AHEAD: dict[tuple[str, int], _MineruAhead] = {}
_ACTIVE_MINERU_AHEAD_LOCK = threading.Lock()


def register_mineru_ahead(paper_id, revision: int, ahead: _MineruAhead) -> None:
    with _ACTIVE_MINERU_AHEAD_LOCK:
        _ACTIVE_MINERU_AHEAD[(str(paper_id), int(revision))] = ahead


def pop_mineru_ahead(paper_id, revision: int) -> _MineruAhead | None:
    with _ACTIVE_MINERU_AHEAD_LOCK:
        return _ACTIVE_MINERU_AHEAD.pop((str(paper_id), int(revision)), None)


def cancel_mineru_ahead(paper_id) -> None:
    prefix = str(paper_id)
    with _ACTIVE_MINERU_AHEAD_LOCK:
        keys = [key for key in _ACTIVE_MINERU_AHEAD if key[0] == prefix]
        aheads = [_ACTIVE_MINERU_AHEAD.pop(key) for key in keys]
    for ahead in aheads:
        ahead.cancel()


class _LayoutPlanAhead:
    """Whole-page cut-plan scout running beside MinerU and vision reading.

    It returns only ``{col, section, number, y}``; no stem or options.  The
    worker waits a short grace period at the merge point and otherwise carries
    on without it, so a slow/failed planner never blocks the paper.
    """

    def __init__(self, paper: Paper, revision: int) -> None:
        self.paper_id = paper.pk
        self.paper = paper
        self.revision = revision
        self.plan: dict | None = None
        self.pages: list[dict] = []
        self.engine_label = ""
        self.error: Exception | None = None
        self.stop = threading.Event()
        self.thread = threading.Thread(target=self._run, name=f"layout-plan-{paper.pk}", daemon=True)

    def start(self) -> None:
        self.thread.start()

    def cancel(self) -> None:
        self.stop.set()

    def _run(self) -> None:
        try:
            engine = readers.strong_engine() or readers.primary_engine()
            if engine is None:
                self.error = readers.ReaderError("没有配置看图服务")
                return
            self.engine_label = f"{engine.provider}/{engine.model}"
            store = PageStore(self.paper)
            pages: list[dict] = []
            for page in (store.paper.pages or [])[:LAYOUT_PLAN_MAX_PAGES]:
                if self.stop.is_set():
                    return
                page_idx = int(page.get("page_idx", 0))
                image = store.load(page_idx)
                url = imaging.jpeg_data_url(image, long_side=2200)
                try:
                    items = readers.plan_cut_layout(engine, url)
                except readers.ReaderQuotaExhausted:
                    raise
                except readers.ReaderError:
                    items = []
                pages.append({"page_idx": page_idx, "items": items})
                self.pages = list(pages)
            self.plan = {"schema": 1, "engine": self.engine_label, "pages": pages}
            try:
                _source, _kind, digest = source_images.source_identity(self.paper)
                self.plan["source_sha256"] = digest
            except (OSError, ValueError, RuntimeError):
                pass
        except readers.ReaderQuotaExhausted as error:
            self.error = error
        except Exception as error:  # noqa: BLE001 - planner is advisory only
            logger.exception("layout planner failed for paper %s", self.paper_id)
            self.error = error
        finally:
            close_old_connections()

    def wait(self, timeout: float | None = None, *, cancel_on_timeout: bool = True) -> dict | None:
        if timeout is None:
            self.thread.join()
            return self.plan
        self.thread.join(timeout)
        if self.thread.is_alive():
            if cancel_on_timeout:
                self.stop.set()
            return None
        return self.plan


def _layout_plan_applicable(paper: Paper) -> bool:
    if getattr(settings, "TESTING", False):
        # Unit tests exercise the planner directly; never let process_paper
        # start a real vision call just because a fixture looks like a photo.
        return False
    pages = paper.pages or []
    plan = paper.processing_plan or {}
    if plan.get("mode") in {"manual", "native"}:
        return False
    if not (
        not demo.is_demo(paper)
        and paper.kind == "image"
        and 1 <= len(pages) <= LAYOUT_PLAN_MAX_PAGES
        and not paper.archived
    ):
        return False
    try:
        return any(max(float(page.get("width") or 0), float(page.get("height") or 0)) >= 1000 for page in pages)
    except (TypeError, ValueError):
        return False


def _start_layout_plan_ahead(paper: Paper, revision: int) -> _LayoutPlanAhead | None:
    if not _layout_plan_applicable(paper):
        return None
    existing = (paper.processing_plan or {}).get("layout_plan")
    if isinstance(existing, dict):
        try:
            _source, _kind, digest = source_images.source_identity(paper)
        except (OSError, ValueError, RuntimeError):
            digest = ""
        if existing.get("source_sha256") == digest:
            return None
    try:
        ahead = _LayoutPlanAhead(paper, revision)
        ahead.start()
        return ahead
    except Exception:  # noqa: BLE001 - planner is advisory only
        logger.exception("paper %s could not start layout planner", paper.pk)
        return None


def _write_layout_plan(paper: Paper, revision: int, payload: dict) -> bool:
    def _write() -> bool:
        with transaction.atomic():
            current = Paper.objects.select_for_update().filter(pk=paper.pk).first()
            if current is None or int((current.processing_plan or {}).get("revision", 0)) != revision:
                return False
            plan = deepcopy(current.processing_plan or {})
            plan["layout_plan"] = payload
            current.processing_plan = plan
            current.save(update_fields=["processing_plan", "updated_at"])
            paper.processing_plan = plan
            return True

    return db_retry.run_sqlite_write(_write, atomic=False, label="write_layout_plan")


def _wait_layout_plan(
    paper: Paper, ahead: _LayoutPlanAhead | None, revision: int, *, timeout: float = LAYOUT_PLAN_GRACE_SECONDS
) -> dict | None:
    plan = ahead.wait(timeout, cancel_on_timeout=False) if ahead is not None else None
    if plan is None and ahead is not None and ahead.pages:
        # Keep the pages that did finish; a slow later page must not throw away
        # the usable proposals already in hand.
        plan = {"schema": 1, "engine": ahead.engine_label, "pages": list(ahead.pages), "partial": True}
    if plan:
        _write_layout_plan(paper, revision, plan)
    return plan or (paper.processing_plan or {}).get("layout_plan")


def _layout_plan_items(paper: Paper) -> dict[int, list[dict]]:
    payload = (paper.processing_plan or {}).get("layout_plan") or {}
    result: dict[int, list[dict]] = {}
    for page in payload.get("pages") or []:
        if not isinstance(page, dict) or type(page.get("page_idx")) is not int:
            continue
        items = page.get("items")
        if isinstance(items, list):
            result[int(page["page_idx"])] = [item for item in items if isinstance(item, dict)]
    return result


def _leading_printed_number(text: object) -> int | None:
    stripped = str(text or "").strip()
    year = segment.LEADING_YEAR_NUMBER_RE.match(stripped)
    if year is not None:
        return int(year.group(1))
    match = segment.NUMBER_RE.match(stripped)
    return int(match.group(1)) if match is not None else None


def _layout_plan_block_y(
    layout: segment.Layout, blocks: list[dict], page_idx: int, col: int, y: float, number: int
) -> tuple[float, float | None]:
    """Split a shared MinerU block when the scout points inside its untexted part.

    MinerU sometimes returns one text block for the previous question plus a
    figure and the next question line (for example ``7. …`` followed by the
    picture and ``8. 图中有…``).  The block's text ends well above its bbox
    bottom, so a planner item landing in that lower part is a new question, not
    a duplicate.  Put the boundary at the untexted part and give the new start
    a small pad so the figure is not cut in half.
    """
    splits = layout.splits.get(page_idx, [])
    for block in blocks:
        bbox = block.get("bbox")
        if not bbox or int(block.get("page_idx", -1)) != page_idx or block.get("type") not in {"text", "title"}:
            continue
        if segment.column_of(splits, (bbox[0] + bbox[2]) / 2) != col:
            continue
        top, bottom = float(bbox[1]), float(bbox[3])
        if bottom - top < 20 or not (top + 12 < y < bottom - 6):
            continue
        if _leading_printed_number(block.get("text")) == number:
            continue
        if any(
            _leading_printed_number(part) == number for part in _split_block_question_segments(block.get("text") or "")
        ):
            # MinerU already divided this block at that number; its own start
            # exists, so the planner row is a duplicate, not a missing one.
            continue
        boundary = top + (bottom - top) * 0.56
        if boundary < y - 6:
            return boundary, 4.0
    return y, None


def _layout_plan_starts(
    paper: Paper,
    layout: segment.Layout,
    starts: list[segment.Start],
    blocks: list[dict],
    *,
    page_ids: set[int],
    page_loader,
) -> list[segment.Start]:
    """Turn the planner's rough ``col/number/y`` into snapped located starts.

    The planner is only a scout: its y is slightly low, it cannot see every
    faint number, and its section title can be misread.  So we keep only starts
    that do not duplicate an existing MinerU/vision start, snap them onto a real
    text line, and leave the number (not the section text) as the card's label.
    """
    scheduled = _layout_plan_items(paper)
    if not scheduled:
        return starts
    extra: list[segment.Start] = []
    for page_idx in sorted(set(page_ids) & set(scheduled)):
        items = sorted(scheduled[page_idx], key=lambda item: float(item.get("y") or 0))
        if not items:
            continue
        if len(items) > max(60, len(starts) * 3):
            logger.warning("layout plan for paper %s page %s has %s items; ignored", paper.pk, page_idx, len(items))
            continue
        splits = list(layout.splits.get(page_idx, []))
        if not splits and any(int(item.get("col", 1)) == 2 for item in items):
            # The planner saw two columns; MinerU may not have found the right
            # one.  One center split is enough to crop the located card, but a
            # single-column page must not be cut on a model hallucination.
            if not blocks or segment._valid_split(page_idx, 500.0, blocks):
                splits = [500.0]
                layout.splits[page_idx] = splits
                if blocks:
                    layout.slots = segment._slots(paper.pages, blocks, layout.splits)
        edges = [0.0, *splits, 1000.0]
        for item in items:
            try:
                number = int(item.get("number") or 0)
                planner_col = int(item.get("col") or 0)
                y = float(item.get("y") or 0)
            except (TypeError, ValueError):
                continue
            if number <= 0 or planner_col not in (1, 2):
                continue
            col = 1 if planner_col == 2 and len(splits) >= 1 else 0
            if col >= len(edges) - 1:
                col = 0
            x = edges[col] + 5
            # Measured bias: the model points 0–20‰ below the printed number.
            y = min(1000.0, max(0.0, y - 18.0))
            try:
                if blocks:
                    y = _snap_located_start(blocks, layout, page_idx, col, y)
                else:
                    image = page_loader(page_idx)
                    row = int(y / 1000 * image.height)
                    row = _snap_to_gap(image, row, max(12.0, image.height / 90.0))
                    y = row / max(1, image.height) * 1000
            except (OSError, ValueError, RuntimeError):
                continue
            pad = None
            if blocks:
                y, pad = _layout_plan_block_y(layout, blocks, page_idx, col, y, number)
            same_column = [start for start in [*starts, *extra] if start.page == page_idx and start.col == col]
            if any(abs(start.y - y) < 28 for start in same_column):
                continue
            if any(start.number == number and abs(start.y - y) < 140 for start in same_column):
                continue
            extra.append(
                segment.Start(
                    number=number,
                    page=page_idx,
                    x=x,
                    y=y,
                    seq=None,
                    at_start=True,
                    score=0.8,
                    source="layout_plan",
                    col=col,
                    pad=pad,
                )
            )
    return sorted([*starts, *extra], key=segment.Start.key)


def _merge_layout_plan_starts(
    paper: Paper,
    layout: segment.Layout,
    starts: list[segment.Start],
    blocks: list[dict],
    *,
    page_ids: set[int],
    page_loader,
) -> list[segment.Start]:
    return _layout_plan_starts(paper, layout, starts, blocks, page_ids=page_ids, page_loader=page_loader)


def _layout_plan_total(paper: Paper) -> int:
    return sum(len(items) for items in _layout_plan_items(paper).values())


class _MineruAhead:
    """小尺寸截图：MinerU 版面解析与看图识读同时发出。

    线程只做云端请求并把结果存成本机缓存，不写数据库、不改任务状态，所以不会和识读互相覆盖。
    看图识读说「这题没有图」时直接 ``cancel()`` 丢掉它，什么都不用等。
    """

    def __init__(self, paper: Paper, revision: int) -> None:
        self.paper_id = paper.pk
        self.revision = revision
        self.render, _kind = render_source(paper)
        self.page_count = max(1, len(paper.pages or []))
        self.folder = paper_dir(paper)
        self.stop = threading.Event()
        self.blocks: list[dict] | None = None
        self.error: Exception | None = None
        self.thread = threading.Thread(target=self._run, name=f"mineru-ahead-{paper.pk}", daemon=True)

    def start(self) -> None:
        self.thread.start()

    def cancel(self) -> None:
        self.stop.set()

    def _run(self) -> None:
        archive = self.folder / "mineru_result.zip"
        state_file = self.folder / mineru.MINERU_STATE_FILE
        checkpoint = self.folder / mineru.MINERU_BATCH_FILE
        run_folder = self.folder / f".ahead-{self.revision}-{uuid.uuid4().hex}"
        wrote_state = False

        def cancelled() -> bool:
            return self.stop.is_set() or not _run_current(self.paper_id, self.revision)

        def on_state(info: dict) -> None:
            nonlocal wrote_state
            if not self.stop.is_set() and _run_current(self.paper_id, self.revision):
                wrote_state = True
                mineru.record_state(state_file, info)

        try:
            if archive.is_file():
                try:
                    self.blocks = load_blocks(archive, self.page_count)
                    # The archive already answers this run; a checkpoint from a
                    # half-finished upload would only keep us polling a batch we
                    # no longer need.
                    if _run_current(self.paper_id, self.revision):
                        checkpoint.unlink(missing_ok=True)
                    return
                except MineruError:
                    if cancelled():
                        return
                    archive.unlink(missing_ok=True)
            run_folder.mkdir(parents=True, exist_ok=True)
            download = run_folder / "mineru_result.zip"
            request_extract_file_from_pool(
                self.render,
                download,
                self.page_count,
                on_state=on_state,
                cancel=cancelled,
                checkpoint=checkpoint,
                heartbeat=lambda: _paper_heartbeat(self.paper_id, revision=self.revision),
            )
            blocks = load_blocks(download, self.page_count)
            with transaction.atomic():
                paper = Paper.objects.select_for_update().filter(pk=self.paper_id).first()
                if (
                    paper is None
                    or self.stop.is_set()
                    or (paper.processing_plan or {}).get("revision", 0) != self.revision
                ):
                    return
                if not archive.exists():
                    download.replace(archive)
                checkpoint.unlink(missing_ok=True)
                self.blocks = blocks
        except Exception as error:  # noqa: BLE001 - 同步抠图失败只退回「请核对」，不影响识读
            self.error = error
        finally:
            if wrote_state and _run_current(self.paper_id, self.revision):
                state_file.unlink(missing_ok=True)
            shutil.rmtree(run_folder, ignore_errors=True)
            close_old_connections()

    def wait(self, timeout: float | None = None, *, cancel_on_timeout: bool = True) -> list[dict] | None:
        if timeout is None:
            self.thread.join()
            return self.blocks
        self.thread.join(timeout)
        if self.thread.is_alive():
            if cancel_on_timeout:
                self.stop.set()
            return None
        return self.blocks


_AUTO_FALLBACK_REASON_PREFIXES = ("所选识读服务未完成", "自动解析未完成")


def _mineru_user_stopped(paper: Paper) -> bool:
    plan = paper.processing_plan or {}
    if plan.get("mineru_stopped"):
        return True
    try:
        return (paper_dir(paper) / mineru.CANCEL_FILE).is_file()
    except OSError:
        return False


def is_auto_fallback_single_image(paper: Paper | None) -> bool:
    """Single-image vision_direct task that fell back to manual after a transient/quota failure."""
    if paper is None or paper.kind != "image" or len(paper.pages or []) != 1:
        return False
    plan = paper.processing_plan or {}
    if plan.get("mode") != "manual" or not plan.get("cloud_authorized"):
        return False
    if _mineru_user_stopped(paper):
        return False
    if plan.get("fallback_auto_manual"):
        return bool(plan.get("figure_followup")) or plan.get("requested_mode") == "auto"
    reason = str(plan.get("fallback_reason") or "")
    return (
        plan.get("requested_mode") == "auto"
        and bool(plan.get("figure_followup"))
        and reason.startswith(_AUTO_FALLBACK_REASON_PREFIXES)
    )


def single_image_mineru_followup_allowed(paper: Paper | None, *, require_figure_followup: bool = True) -> bool:
    """Whether a single-image paper is authorized to run async MinerU figure followup."""
    if paper is None or paper.archived or demo.is_demo(paper):
        return False
    if paper.kind != "image" or len(paper.pages or []) != 1:
        return False
    plan = paper.processing_plan or {}
    if not plan.get("cloud_authorized") or _mineru_user_stopped(paper):
        return False
    if require_figure_followup and not plan.get("figure_followup"):
        return False
    return plan.get("mode") == "vision_direct" or is_auto_fallback_single_image(paper)


def single_image_mineru_ready(paper: Paper) -> bool:
    """Whether cached MinerU blocks exist locally or MinerU credentials are configured."""
    try:
        if (paper_dir(paper) / "mineru_result.zip").is_file():
            return True
    except OSError:
        pass
    return bool(readers.configured("mineru"))


def _start_mineru_ahead(paper: Paper, run_revision: int) -> _MineruAhead | None:
    plan = paper.processing_plan or {}
    if plan.get("mode") != "vision_direct" or not plan.get("figure_followup"):
        return None
    try:
        ahead = _MineruAhead(paper, run_revision)
        ahead.start()
        return ahead
    except Exception:  # noqa: BLE001
        logger.exception("paper %s could not start parallel MinerU", paper.pk)
        return None


_PARALLEL_FIGURE_VISUAL_CUE = re.compile(
    r"(?:阴影\s*(?:部分|区域|面积|的面积)|"
    r"(?:涂色|着色|空白)\s*(?:部分|区域|面积|的面积)|"
    r"(?:蓝色|红色|绿色|黄色|橙色|紫色|黑色|白色|灰色|粉色|浅色|深色)\s*(?:部分|区域)?\s*(?:的)?\s*(?:面积|周长))"
)


def _question_expects_parallel_figure(question: Question) -> bool:
    """Return True when a vision-direct card is expected to own one or more figures."""
    if question.figures:
        return False
    readings = (question.read_a, question.read_b)
    reader_missing = any(isinstance(reader, dict) and bool(reader.get("missing_figure")) for reader in readings)
    reader_described = any(isinstance(reader, dict) and bool(reader.get("figure_descriptions")) for reader in readings)
    stem_text = str(question.stem or "")
    options_text = " ".join(str(v or "") for v in (question.options or {}).values())
    visual_cue = bool(_PARALLEL_FIGURE_VISUAL_CUE.search(f"{stem_text}\n{options_text}"))
    return bool(reader_missing or reader_described or visual_cue or has_figure_cue(stem_text, question.options or {}))


def _parallel_figure_question(paper: Paper) -> Question | None:
    """Pick the single card that a small screenshot was read into.

    A screenshot can contain more than one question. Multi-question screenshots
    attach figures per split crop in ``_assign_split_regions``; this helper
    remains strictly for single-card papers so unsplit cards never steal
    another question's picture.
    """
    questions = list(paper.questions.filter(deleted_at__isnull=True).order_by("id"))
    if len(questions) != 1:
        return None
    question = questions[0]
    return question if _question_expects_parallel_figure(question) else None


def _parallel_figure_boxes(blocks: list[dict] | None) -> list[dict]:
    boxes: list[dict] = []
    for block in blocks or []:
        if not isinstance(block, dict) or block.get("type") not in segment.FIGURE_TYPES or not block.get("bbox"):
            continue
        try:
            page_idx = int(block.get("page_idx", -1))
            bbox = [float(value) for value in block["bbox"]]
        except (TypeError, ValueError):
            continue
        if page_idx != 0 or len(bbox) != 4:
            continue
        boxes.append({"slot": "stem", "page_idx": 0, "bbox": bbox, "source": "mineru_parallel"})
    return boxes


_STATUS_BAR_NOISE_RE = re.compile(
    r"\b\d{1,2}:\d{2}\b|KB/s|MB/s|[BKM]/s|5G|4G|Wi-?Fi|VoLTE|\bHD\b|\bNFC\b|\b\d{1,3}%|中国移动|中国联通|中国电信", re.I
)


def _single_screenshot_content_region(
    paper: Paper, question: Question, blocks: list[dict] | None, kept_boxes: list[dict]
) -> dict | None:
    """Narrow a whole-screen single_image crop down to the matched question + kept figures."""
    if not blocks or question.start_source != "single_image":
        return None
    if not _regions_cover_page(question.regions):
        return None
    if question.regions_auto and question.regions != question.regions_auto:
        return None

    bboxes: list[list[float]] = []
    split_items = _mineru_split_items(paper, blocks)
    if split_items:
        picked = None
        if len(split_items) == 1:
            picked = split_items[0]
        else:
            scored = sorted(
                (
                    (_split_text_score(question.stem or "", _mineru_item_text(blocks, item)), idx, item)
                    for idx, item in enumerate(split_items)
                ),
                key=lambda entry: (-entry[0], entry[1]),
            )
            if scored and scored[0][0] >= 0.30:
                picked = scored[0][2]
        if picked is not None:
            for region in picked.get("regions") or []:
                bbox = region.get("bbox") if isinstance(region, dict) else None
                if int(region.get("page_idx", -1)) == 0 and isinstance(bbox, list) and len(bbox) == 4:
                    bboxes.append([float(v) for v in bbox])

    if not bboxes:
        text_blocks: list[tuple[list[float], str]] = []
        for block in blocks:
            if not isinstance(block, dict) or int(block.get("page_idx", -1)) != 0:
                continue
            if block.get("type") not in {"text", "title", "equation", "interline_equation", "table", "list"}:
                continue
            bbox = block.get("bbox")
            if not isinstance(bbox, list) or len(bbox) != 4:
                continue
            text = str(block.get("text") or "").strip()
            if not text:
                continue
            try:
                coords = [float(v) for v in bbox]
            except (TypeError, ValueError):
                continue
            text_blocks.append((coords, text))
        if not text_blocks:
            return None
        lower_y0 = [coords[1] for coords, _ in text_blocks if coords[1] >= 120]
        for fig in kept_boxes:
            bbox = fig.get("bbox") if isinstance(fig, dict) else None
            if int(fig.get("page_idx", -1)) == 0 and isinstance(bbox, list) and len(bbox) == 4:
                if float(bbox[1]) >= 120:
                    lower_y0.append(float(bbox[1]))
        body_top = min(lower_y0) if lower_y0 else None
        has_status_bar = body_top is not None and any(
            coords[3] <= 90 and body_top - coords[3] >= 60 and _STATUS_BAR_NOISE_RE.search(text)
            for coords, text in text_blocks
        )
        for coords, _text in text_blocks:
            if has_status_bar and body_top is not None and coords[3] <= 90 and body_top - coords[3] >= 60:
                continue
            bboxes.append(coords)

    if not bboxes:
        return None
    for fig in kept_boxes:
        bbox = fig.get("bbox") if isinstance(fig, dict) else None
        if int(fig.get("page_idx", -1)) == 0 and isinstance(bbox, list) and len(bbox) == 4:
            bboxes.append([float(v) for v in bbox])

    x0 = max(0.0, min(b[0] for b in bboxes) - 18.0)
    y0 = max(0.0, min(b[1] for b in bboxes) - 18.0)
    x1 = min(1000.0, max(b[2] for b in bboxes) + 18.0)
    y1 = min(1000.0, max(b[3] for b in bboxes) + 18.0)
    width, height = x1 - x0, y1 - y0
    if width < 120.0 or height < 60.0 or (width * height) >= 895_000.0:
        return None
    return {"page_idx": 0, "bbox": [round(x0, 2), round(y0, 2), round(x1, 2), round(y1, 2)]}


def _attach_parallel_blocks(question_id, blocks: list[dict] | None, *, vision_authorized: bool | None = None) -> bool:
    boxes = _parallel_figure_boxes(blocks)
    if not boxes:
        return False
    probe = Question.objects.select_related("paper").filter(pk=question_id).first()
    if probe is None or probe.figures or _parallel_figure_protected(probe, allow_auto_fallback=True):
        return False

    ink_audit: dict = {}
    dark_entries: dict[str, dict] = {}
    temp_candidates = [
        {"label": str(index), "page_idx": box["page_idx"], "bbox": list(box["bbox"])}
        for index, box in enumerate(boxes, 1)
    ]
    loader = None
    try:
        loader = PageStore(probe.paper).load
        dark_entries = figure_ink.dark_ui_entries(
            loader, temp_candidates, proposed_roles={item["label"]: "stem" for item in temp_candidates}
        )
    except (OSError, ValueError, RuntimeError):
        loader = None
        dark_entries = {}

    kept_boxes = [box for box in boxes if candidate_key(box) not in dark_entries]
    excluded_any = len(kept_boxes) < len(boxes)

    plan = probe.paper.processing_plan or {}
    allow_vision = bool(plan.get("cloud_authorized")) if vision_authorized is None else bool(vision_authorized)
    if kept_boxes and loader is not None and allow_vision and (engine := readers.primary_engine()) is not None:
        non_dark_candidates = [item for item in temp_candidates if candidate_key(item) not in dark_entries]
        try:
            ink_audit = figure_ink.classify_candidates(
                engine,
                loader,
                non_dark_candidates,
                proposed_roles={item["label"]: "stem" for item in non_dark_candidates},
            )
        except readers.ReaderQuotaExhausted:
            raise
        except (OSError, ValueError, readers.ReaderError):
            ink_audit = {}
        if ink_audit:
            excluded = figure_ink.excluded_keys(ink_audit)
            kept_boxes = [box for box in kept_boxes if candidate_key(box) not in excluded]
            excluded_any = len(kept_boxes) < len(boxes)

    if dark_entries:
        merged_candidates = dict((ink_audit.get("candidates") if isinstance(ink_audit, dict) else {}) or {})
        merged_candidates.update(dark_entries)
        ink_audit = {
            "version": 1,
            "classifier": (ink_audit.get("classifier") if isinstance(ink_audit, dict) else None)
            or figure_ink.CLASSIFIER_VERSION,
            **({"model": ink_audit["model"]} if isinstance(ink_audit, dict) and ink_audit.get("model") else {}),
            "candidates": merged_candidates,
        }

    refined_region = _single_screenshot_content_region(probe.paper, probe, blocks, kept_boxes)

    def _commit_parallel() -> bool:
        question = Question.objects.select_for_update().select_related("paper").filter(pk=question_id).first()
        if question is None or question.figures or _parallel_figure_protected(question, allow_auto_fallback=True):
            return False
        readings = (question.read_a, question.read_b)
        reader_missing = any(isinstance(r, dict) and bool(r.get("missing_figure")) for r in readings)
        described_slots = {
            slot for r in readings if isinstance(r, dict) for slot in (r.get("figure_descriptions") or [])
        }
        slotted_boxes = _assign_split_card_slots(question, kept_boxes, described_slots)
        slotted_boxes = figure_layout_infer.enrich_stem_figure_layout(question.stem, slotted_boxes, blocks=blocks)
        question.figures = slotted_boxes
        trusted_single = figure_policy.is_verified_single_image_printed(
            slotted_boxes, ink_audit, start_source=str(question.start_source or ""), flags=question.flags or ()
        )
        review = automatic_review(
            stem=question.stem,
            options=question.options,
            candidate_labels=set(),
            assignments={},
            figures=slotted_boxes,
            reader_missing=reader_missing,
            described_slots=described_slots,
            trusted_single_image_printed=trusted_single,
        )
        if ink_audit:
            review["ink_audit"] = ink_audit
        question.figure_review = review
        flags = [
            flag for flag in (question.flags or []) if not figure_flag(flag) and flag != FLAG_PARALLEL_FIGURE_PENDING
        ]
        flags = _flags_after_figure_review(flags, review, slotted_boxes)
        if slotted_boxes:
            flags.append(FLAG_PARALLEL_FIGURE)
        if excluded_any and figure_policy.FLAG_AUTO_EXCLUDED_HANDWRITTEN not in flags:
            flags.append(figure_policy.FLAG_AUTO_EXCLUDED_HANDWRITTEN)
        kept_keys = {candidate_key(box) for box in slotted_boxes}
        if ink_audit and (kept_keys & figure_ink.uncertain_keys(ink_audit)):
            if figure_policy.FLAG_UNCERTAIN_FIGURE_INK not in flags:
                flags.append(figure_policy.FLAG_UNCERTAIN_FIGURE_INK)
        if ink_audit and (kept_keys & figure_ink.doubtful_kept_keys(ink_audit)):
            if figure_policy.FLAG_DOUBTFUL_FIGURE not in flags:
                flags.append(figure_policy.FLAG_DOUBTFUL_FIGURE)
        question.flags = flags
        update_fields = ["figures", "figure_review", "flags", "state", "updated_at"]
        if (
            refined_region is not None
            and _regions_cover_page(question.regions)
            and (not question.regions_auto or question.regions == question.regions_auto)
        ):
            question.regions = [refined_region]
            question.regions_auto = [deepcopy(refined_region)]
            update_fields.extend(["regions", "regions_auto"])
        if question.state in {Question.State.GREEN, Question.State.YELLOW}:
            question.state = Question.State.YELLOW if (slotted_boxes or flags) else Question.State.GREEN
        _invalidate_approval(question)
        if not question.approved:
            update_fields.append("approved")
        question.save(update_fields=list(dict.fromkeys(update_fields)))
        return bool(slotted_boxes)

    return db_retry.run_sqlite_write(_commit_parallel, label="attach_parallel_blocks")


def _mark_parallel_figure_pending(question_id) -> None:
    try:
        question = Question.objects.filter(pk=question_id).first()
        if question is None:
            return
        flags = [flag for flag in (question.flags or []) if flag != FLAG_PARALLEL_FIGURE_PENDING]
        flags.append(FLAG_PARALLEL_FIGURE_PENDING)
        Question.objects.filter(pk=question_id).update(flags=flags, updated_at=timezone.now())
    except Exception:  # noqa: BLE001 - 提示失败不影响文字题卡
        logger.exception("could not mark parallel figure pending for %s", question_id)


def _clear_parallel_figure_pending(question_id) -> None:
    try:
        question = Question.objects.filter(pk=question_id).first()
        if question is None or FLAG_PARALLEL_FIGURE_PENDING not in (question.flags or []):
            return
        flags = [flag for flag in (question.flags or []) if flag != FLAG_PARALLEL_FIGURE_PENDING]
        Question.objects.filter(pk=question_id).update(flags=flags, updated_at=timezone.now())
    except Exception:  # noqa: BLE001
        logger.exception("could not clear parallel figure pending for %s", question_id)


def _finish_parallel_figures(paper_id, revision: int, ahead: _MineruAhead, question_id) -> None:
    """Wait for MinerU in the background and attach its figures if still safe."""
    try:
        blocks = ahead.wait()
        if not blocks:
            return
        paper = Paper.objects.filter(pk=paper_id).first()
        if paper is None or not _run_current(paper_id, revision):
            return
        _attach_parallel_blocks(question_id, blocks)
    except Exception:  # noqa: BLE001 - 后台补图失败不能反过来影响已交出的题卡
        logger.exception("parallel figure followup failed for paper %s", paper_id)
    finally:
        _clear_parallel_figure_pending(question_id)
        close_old_connections()


def attach_parallel_figures(paper: Paper, ahead: _MineruAhead | None) -> bool:
    """看图识读结束后，尽快把 MinerU 的图补到题卡上。

    模型说没有图：取消 MinerU，不等待。
    模型说有图：先等一个很短的窗口；MinerU 已经抠好就直接带上，
    还没好就把文字题卡先交出去，图在后台继续抠，抠好后补到题卡上。
    """
    if ahead is None:
        return False
    paper.refresh_from_db()
    question = _parallel_figure_question(paper)
    if question is None:
        ahead.cancel()
        return False
    blocks = ahead.wait(PARALLEL_FIGURE_GRACE_SECONDS, cancel_on_timeout=False)
    if blocks is None and not ahead.thread.is_alive():
        blocks = ahead.blocks
    if blocks:
        return _attach_parallel_blocks(question.pk, blocks)
    if not ahead.thread.is_alive():
        return False
    if figure_jobs.should_defer_inline():
        from .models import FigureJob

        register_mineru_ahead(paper.pk, ahead.revision, ahead)
        plan = paper.processing_plan or {}
        cloud_authorized = bool(plan.get("cloud_authorized"))
        _mark_parallel_figure_pending(question.pk)
        figure_jobs.enqueue(
            question,
            kind=str(FigureJob.Kind.MINERU_FOLLOWUP),
            paper_revision=ahead.revision,
            mineru_authorized=cloud_authorized,
            vision_authorized=cloud_authorized,
        )
        return False
    _mark_parallel_figure_pending(question.pk)
    threading.Thread(
        target=_finish_parallel_figures,
        args=(paper.pk, ahead.revision, ahead, question.pk),
        name=f"mineru-figures-{paper.pk}",
        daemon=True,
    ).start()
    return False


def _followup_reread_parallel_figures(paper: Paper, reread_questions: list[Question], run_revision: int) -> bool:
    """Re-attach cached or async MinerU figures after rereading a single-image card."""
    paper.refresh_from_db()
    if not _run_current(paper.pk, run_revision):
        return False
    if not single_image_mineru_followup_allowed(paper, require_figure_followup=True):
        return False
    question = _parallel_figure_question(paper)
    if question is None or question.pk not in {item.pk for item in reread_questions}:
        return False
    if question.start_source != "single_image":
        return False
    if (
        question.ocr_pending
        or question.reread_requested
        or question.state in {Question.State.WAITING, Question.State.READING, Question.State.RED}
    ):
        return False
    if _parallel_figure_protected(question, allow_auto_fallback=True) or figure_jobs.has_active_job(question.pk):
        return False
    if not single_image_mineru_ready(paper):
        return False
    cloud_authorized = bool((paper.processing_plan or {}).get("cloud_authorized"))
    if figure_jobs.should_defer_inline():
        from .models import FigureJob

        _mark_parallel_figure_pending(question.pk)
        figure_jobs.enqueue(
            question,
            kind=str(FigureJob.Kind.MINERU_FOLLOWUP),
            paper_revision=run_revision,
            mineru_authorized=cloud_authorized,
            vision_authorized=cloud_authorized,
        )
        return True
    blocks = _cached_mineru_blocks(paper)
    if blocks:
        return _attach_parallel_blocks(question.pk, blocks, vision_authorized=cloud_authorized)
    if not readers.configured("mineru"):
        return False
    ahead = _MineruAhead(paper, run_revision)
    ahead.start()
    return attach_parallel_figures(paper, ahead)


def _split_family_cards(paper: Paper) -> list[Question]:
    """The cards that came from one screenshot, in creation/reading order."""
    cards = list(
        paper.questions.filter(deleted_at__isnull=True, start_source__in=["single_image", "split"]).order_by("id")
    )
    return cards if len(cards) > 1 else []


def _needs_split_mineru_range(card: Question) -> bool:
    pending_flags = {FLAG_SPLIT_RANGE_PENDING, FLAG_SPLIT_RANGE_FALLBACK, FLAG_SPLIT_RANGE_VISUAL}
    return _split_range_editable(card) and (
        not card.regions or _regions_cover_page(card.regions) or bool(pending_flags.intersection(card.flags or []))
    )


def can_resume_split_mineru(paper: Paper) -> bool:
    return (
        paper.kind == "image"
        and (paper.processing_plan or {}).get("mode") == "vision_direct"
        and any(_needs_split_mineru_range(card) for card in _split_family_cards(paper))
    )


def _split_range_editable(card: Question) -> bool:
    """A background range change must never undo a human's range/figure review.

    A text edit alone is not a reason to keep the whole-screenshot crop: the
    question text does not depend on where its original crop sits.  A manual
    range, a figure decision, an approval or an in-flight read is protected.
    """
    if card.approved or card.ocr_pending or card.reread_requested:
        return False
    if card.state in {Question.State.WAITING, Question.State.READING, Question.State.RED}:
        return False
    if card.processing_mode != "auto" or card.body_mode != "text":
        return False
    if card.regions_auto and card.regions != card.regions_auto:
        return False
    if (card.figure_review or {}).get("source") == "human":
        return False
    return not any(item.get("source") == "manual" for item in card.figures or [])


def _regions_cover_page(regions: list[dict]) -> bool:
    area = 0.0
    for region in regions or []:
        bbox = region.get("bbox")
        if not isinstance(bbox, list) or len(bbox) != 4:
            continue
        try:
            area += max(0.0, float(bbox[2]) - float(bbox[0])) * max(0.0, float(bbox[3]) - float(bbox[1]))
        except (TypeError, ValueError):
            continue
    return area >= 900_000


def _mineru_split_items(paper: Paper, blocks: list[dict]) -> list[dict]:
    """Run the normal exam segmenter on MinerU's blocks, without a model call."""
    if not blocks or not paper.pages:
        return []
    ordered = sorted(blocks, key=lambda block: int(seq) if isinstance((seq := block.get("seq")), int) else 0)
    try:
        if paper.material_type == Paper.MaterialType.BOOK:
            layout, starts = segment.analyse_book(paper.pages, ordered)
            found = segment.build_book_questions(layout, starts, ordered)
        else:
            found = segment.segment(paper.pages, ordered).get("questions") or []
    except Exception:  # noqa: BLE001 - MinerU 版式异常时保留整张截图
        logger.exception("could not segment MinerU blocks for paper %s", paper.pk)
        return []
    items = []
    for item in found:
        regions = item.get("regions") or []
        if not regions or _regions_cover_page(regions):
            continue
        items.append(item)
    return items


def _visual_blank_runs(
    values: list[int], across: int, length: int, *, tolerance_share: float = 0.01
) -> list[tuple[int, int, float, float]]:
    """Full-width blank bands, as (start, end, center, share)."""
    tolerance = max(1, int(across * tolerance_share))
    min_gap = max(4, int(length * 0.008))
    runs: list[tuple[int, int]] = []
    start: int | None = None
    for index, value in enumerate(values):
        if value <= tolerance:
            if start is None:
                start = index
        elif start is not None:
            if index - start >= min_gap:
                runs.append((start, index))
            start = None
    if start is not None and len(values) - start >= min_gap:
        runs.append((start, len(values)))
    return [(begin, end, (begin + end) / (2 * length), (end - begin) / length) for begin, end in runs if length > 0]


def _visual_gap_choice(
    gaps: list[tuple[int, int, float, float]], length: int, count: int
) -> tuple[float, list[int]] | None:
    """Pick count-1 blank bands that divide the page into balanced blocks."""
    candidates = [gap for gap in gaps if 0.06 <= gap[2] <= 0.94]
    if len(candidates) < count - 1:
        return None
    if len(candidates) > 14:
        candidates = sorted(candidates, key=lambda gap: (-gap[3], gap[2]))[:14]
    targets = [index / count for index in range(1, count)]
    best: tuple[float, list[int]] | None = None
    for combo in combinations(candidates, count - 1):
        centers = [gap[2] for gap in combo]
        if any(left >= right for left, right in zip(centers, centers[1:])):
            continue
        boundaries = [round((gap[0] + gap[1]) / 2) for gap in combo]
        blocks = [bottom - top for top, bottom in zip([0, *boundaries], [*boundaries, length])]
        if any(block < length * (0.55 / count) for block in blocks):
            continue
        if count == 2 and any(block < length * 0.38 or block > length * 0.62 for block in blocks):
            continue
        deviation = sum(abs(center - target) for center, target in zip(centers, targets))
        score = deviation - 0.05 * sum(gap[3] for gap in combo)
        if best is None or score < best[0]:
            best = (score, boundaries)
    return best


def _visual_split_regions(paper: Paper, count: int, *, min_aspect: float = 0.0) -> list[dict]:
    """Split a composite screenshot by its full-width/height blank bands.

    This is the fallback for screenshots built from question cards, where
    MinerU finds no printed question numbers.  The bands are matched to the
    vision readings in reading order; the caller flags them for review.
    """
    if count < 2:
        return []
    try:
        source, kind = render_source(paper)
        page = imaging.render_source_page(source, kind, 0, long_side=1200)
    except Exception:  # noqa: BLE001 - 原图不可读时保留整图
        return []
    gray = page.convert("L")
    width, height = gray.size
    if width < 40 or height < 40:
        return []
    if width / max(1, height) < min_aspect:
        return []
    raw_pixels = gray.tobytes()
    rows = [sum(1 for x in range(width) if raw_pixels[y * width + x] < 248) for y in range(height)]
    columns = [sum(1 for y in range(height) if raw_pixels[y * width + x] < 248) for x in range(width)]
    # Card borders/shadows put a little ink in the gap; 5% is still far below
    # a text row, and the 38–62% block balance keeps a right-side button strip
    # from becoming a “column”.
    row_choice = _visual_gap_choice(_visual_blank_runs(rows, width, height, tolerance_share=0.05), height, count)
    column_choice = _visual_gap_choice(_visual_blank_runs(columns, height, width, tolerance_share=0.05), width, count)
    choices: list[tuple[float, str, list[int]]] = []
    if row_choice is not None:
        choices.append((row_choice[0], "row", row_choice[1]))
    if column_choice is not None:
        choices.append((column_choice[0], "column", column_choice[1]))
    if not choices:
        return []
    _score, axis, boundaries = min(choices, key=lambda entry: entry[0])
    regions: list[dict] = []
    if axis == "row":
        edges = [0, *boundaries, height]
        for top, bottom in zip(edges, edges[1:]):
            if bottom - top < 4:
                continue
            regions.append(
                {"page_idx": 0, "bbox": [0.0, round(top / height * 1000, 1), 1000.0, round(bottom / height * 1000, 1)]}
            )
    else:
        edges = [0, *boundaries, width]
        for left, right in zip(edges, edges[1:]):
            if right - left < 4:
                continue
            regions.append(
                {"page_idx": 0, "bbox": [round(left / width * 1000, 1), 0.0, round(right / width * 1000, 1), 1000.0]}
            )
    if len(regions) != count:
        return []
    # A blank half is not a second page/card: a single bar near the top of an
    # otherwise empty image must not become “question 1 + blank question 2”.
    for region in regions:
        bbox = region["bbox"]
        if axis == "row":
            profile = cuts.row_ink(page, bbox[0], bbox[2], bbox[1], bbox[3])
        else:
            profile = cuts.column_ink(page, bbox[0], bbox[2], bbox[1], bbox[3])
        if not any(value > cuts.CLEAN for _position, value in profile):
            return []
    return regions


def _normalized_page_bbox(box: tuple[int, int, int, int], size: tuple[int, int]) -> dict:
    """Pixel box → the 0–1000 page coordinates used by Question.regions."""
    x0, y0, x1, y1 = box
    width, height = max(1, size[0]), max(1, size[1])
    return {
        "page_idx": 0,
        "bbox": [
            round(max(0.0, min(1000.0, x0 / width * 1000)), 1),
            round(max(0.0, min(1000.0, y0 / height * 1000)), 1),
            round(max(0.0, min(1000.0, x1 / width * 1000)), 1),
            round(max(0.0, min(1000.0, y1 / height * 1000)), 1),
        ],
    }


def _panel_hint_is_safe(blocks: list[dict], split: float) -> bool:
    """A MinerU column line may still cut a question; only use it when no block crosses."""
    for block in blocks:
        bbox = block.get("bbox")
        if not bbox or len(bbox) != 4 or int(block.get("page_idx", -1)) != 0:
            continue
        try:
            x0, x1 = float(bbox[0]), float(bbox[2])
        except (TypeError, ValueError):
            continue
        if x0 < split - 8 and x1 > split + 8:
            return False
    return True


def _panel_vertical_ink(image: Image.Image, x0: float, x1: float) -> float:
    """Share of page rows that contain ink inside one panel (page units 0–1000)."""
    rows = cuts.row_ink(image, x0, x1, 0, 1000)
    if not rows:
        return 0.0
    return sum(1 for _y, value in rows if value > cuts.CLEAN) / len(rows)


def _snap_panel_cut(
    value: float, width: int, runs: list[tuple[int, int]], soft_runs: list[tuple[int, int]], *, right_edge: bool
) -> float | None:
    """Move a model-reported cut to the nearest blank corridor, never onto text."""
    x = value / 1000 * width
    nearby = [run for run in runs if run[0] - width * 0.03 <= x <= run[1] + width * 0.03]
    if not nearby:
        nearby = [run for run in soft_runs if run[0] - width * 0.03 <= x <= run[1] + width * 0.03]
    if not nearby:
        return None
    run = min(nearby, key=lambda item: abs((item[0] + item[1]) / 2 - x))
    margin = max(3.0, width * 0.004)
    return float(run[1] + margin if right_edge else run[0] - margin)


def _panel_boxes_from_image(
    image: Image.Image, split_hint: float | tuple[float, float] | None = None
) -> list[tuple[int, int, int, int]]:
    """Find the middle gutter of a two-page / two-column spread.

    A3 试卷和“两页拼在一张图里”的截图，整张交给看图模型会被缩得很小；先沿
    中缝切成左右两块，每块只留半页题，字更大，单次输出也更短。不是从正中间
    一刀切：左块往右多留一点，右块往左多留一点，中缝落在两块的重复区里，
    切边不会切到字。只有确实存在一条贯穿整页的竖向空白带时才切；单栏横版、
    题目跨过中缝时一律不切。
    """
    width, height = image.size
    if width < 240 or height < 240:
        return []
    if width / max(1, height) < 1.15:
        return []
    shares = [share for _x, share in cuts.column_ink(image, 0, 1000, 0, 1000)]
    if not shares:
        return []
    span = len(shares)

    def blank_runs(limit: float, min_width: int) -> list[tuple[int, int]]:
        found: list[tuple[int, int]] = []
        start: int | None = None
        for index, value in enumerate(shares):
            if value <= limit:
                if start is None:
                    start = index
            elif start is not None:
                if index - start >= min_width:
                    found.append((start, index))
                start = None
        if start is not None and span - start >= min_width:
            found.append((start, span))
        return found

    # A real A3 gutter is a wide, central corridor.  A 1–2% gap between text
    # and the “查看解析” buttons on a stacked-card screenshot is not a gutter;
    # requiring 2% and a near-central position keeps those screenshots whole.
    runs = blank_runs(cuts.CLEAN, max(10, int(span * 0.02)))
    # A scanned fold often has a little gray noise; allow a narrower “soft” run
    # when the model points at it, but never cut through a column of text.
    soft_runs = blank_runs(0.05, max(8, int(span * 0.008)))

    def has_ink(x0: float, x1: float) -> bool:
        left, right = max(0, int(x0)), min(span, int(x1))
        return any(value > 0.05 for value in shares[left:right])

    def ink_share(x0: float, x1: float) -> float:
        left, right = max(0, int(x0)), min(span, int(x1))
        if right <= left:
            return 1.0
        return sum(shares[left:right]) / (right - left)

    if isinstance(split_hint, (tuple, list)) and len(split_hint) == 2:
        left_hint, right_hint = split_hint
        if not (0 < left_hint <= 1000 and 0 < right_hint <= 1000) or left_hint <= right_hint:
            return []
        left_cut = _snap_panel_cut(left_hint, span, runs, soft_runs, right_edge=True)
        right_cut = _snap_panel_cut(right_hint, span, runs, soft_runs, right_edge=False)
        if left_cut is None or right_cut is None or right_cut >= left_cut:
            return []
        midpoint = (left_cut + right_cut) / 2
        left_width, right_width = left_cut, span - right_cut
        if not span * 0.38 <= midpoint <= span * 0.62:
            return []
        if min(left_width, right_width) / max(1.0, max(left_width, right_width)) < 0.70:
            return []
        if left_cut - right_cut > span * 0.20:
            return []
        if ink_share(right_cut, left_cut) > 0.10:
            # The overlap contains printed content, not just the gutter; the
            # model's two cuts are too far apart or point at different places.
            return []
        if right_cut < span * 0.15 or left_cut > span * 0.85:
            return []
        if not has_ink(0, right_cut) or not has_ink(left_cut, span):
            return []
        if _panel_vertical_ink(image, 0, left_cut / span * 1000) < 0.18:
            return []
        if _panel_vertical_ink(image, right_cut / span * 1000, 1000) < 0.18:
            return []
        return [(0, 0, round(left_cut / span * width), height), (round(right_cut / span * width), 0, width, height)]

    hint_x = split_hint / 1000 * span if isinstance(split_hint, (int, float)) and 250 <= split_hint <= 750 else None
    if hint_x is not None:
        nearby = [run for run in runs if run[0] - span * 0.03 <= hint_x <= run[1] + span * 0.03]
        if not nearby:
            nearby = [run for run in soft_runs if run[0] - span * 0.03 <= hint_x <= run[1] + span * 0.03]
        if not nearby:
            # The model pointed at a column that still contains text.  A wrong
            # cut is worse than no cut: keep the whole image and ask for review.
            return []
        run = min(nearby, key=lambda item: abs((item[0] + item[1]) / 2 - hint_x))
        seam = (run[0] + run[1]) / 2
        half = max(2.0, (run[1] - run[0]) / 2)
    else:
        central = [run for run in runs if 0.38 <= (run[0] + run[1]) / 2 / max(1, span) <= 0.62]
        if len(central) != 1:
            return []
        run = central[0]
        seam = (run[0] + run[1]) / 2
        half = (run[1] - run[0]) / 2

    # Two cuts, not one: the left crop reaches a little past the gutter, the
    # right crop starts a little before it.  The overlap keeps the seam out of
    # both crops' cut edge.
    margin = max(3.0, span * 0.004)
    left_panel_right = seam + half + margin
    right_panel_left = seam - half - margin
    midpoint = (left_panel_right + right_panel_left) / 2
    left_width, right_width = left_panel_right, span - right_panel_left
    if not span * 0.38 <= midpoint <= span * 0.62:
        return []
    if min(left_width, right_width) / max(1.0, max(left_width, right_width)) < 0.70:
        return []
    if right_panel_left < span * 0.15 or left_panel_right > span * 0.85:
        return []
    if not has_ink(0, right_panel_left) or not has_ink(left_panel_right, span):
        return []
    if _panel_vertical_ink(image, 0, right_panel_left / span * 1000) < 0.18:
        return []
    if _panel_vertical_ink(image, left_panel_right / span * 1000, 1000) < 0.18:
        return []
    return [
        (0, 0, round(left_panel_right / span * width), height),
        (round(right_panel_left / span * width), 0, width, height),
    ]


def _read_panels(
    clean: Image.Image, marked: Image.Image, split_hint: float | tuple[float, float] | None = None
) -> list[dict]:
    """Crop a spread into left/right panels and keep each panel's page box."""
    boxes = _panel_boxes_from_image(clean, split_hint)
    if len(boxes) != 2:
        return []
    panels = []
    for box in boxes:
        clean_crop = clean.crop(box)
        marked_crop = marked.crop(box) if marked is not clean else clean_crop
        panels.append({"image": imaging.jpeg_data_url(marked_crop), "bbox": _normalized_page_bbox(box, clean.size)})
    return panels


def _read_panels_trusted(clean: Image.Image, marked: Image.Image, cuts: tuple[float, float]) -> list[dict]:
    """Use a model-provided spread cut even when the pixel gutter is not clean.

    A photographed two-page spread has a shadowed, slightly slanted fold; the
    strict blank-corridor detector refuses it.  A strong reader can still read
    each side through a little overlap; validate the cuts so a wild model
    answer cannot turn into two meaningless crops.
    """

    try:
        left, right = float(cuts[0]), float(cuts[1])
    except (TypeError, ValueError, IndexError):
        return []
    if not (300 <= right < left <= 700) or not (10 <= left - right <= 150):
        return []
    width, height = clean.size
    split = round((left + right) / 2 / 1000 * width)
    boxes = [(0, 0, split, height), (split, 0, width, height)]
    panels = []
    for box in boxes:
        clean_crop = clean.crop(box)
        marked_crop = marked.crop(box) if marked is not clean else clean_crop
        panels.append({"image": imaging.jpeg_data_url(marked_crop), "bbox": _normalized_page_bbox(box, clean.size)})
    return panels


_PANEL_UI_NOISE = ("查看解析", "试题篮", "OneNote", "填空题", "单选题", "多选题", "判断题", "解答题")


def _panel_reading_is_fragment(reading: dict) -> bool:
    """A strip cut from the side of a card often yields only UI text or an equation tail."""
    stem = str(reading.get("stem") or "").strip()
    if not stem:
        return True
    number = reading.get("number_seen")
    if isinstance(number, int) and number > 0:
        return False
    if len(stem) < 12:
        return True
    if stem[0] in "=，,。、；;":
        return True
    return any(noise in stem for noise in _PANEL_UI_NOISE)


def _read_multi_panels(
    primary, panels: list[dict], source_kind: str, fallback_number: int, *, has_candidate_boxes: bool = False
) -> list[dict]:
    """Read each half separately, in panel order, and tag its page box."""

    def read(panel: dict) -> list[dict]:
        with readers.without_speculative_duplicates():
            return readers.read_multi_question(
                primary,
                panel["image"],
                with_figures=True,
                source_kind=source_kind,
                fallback_number=fallback_number,
                has_candidate_boxes=has_candidate_boxes,
            )

    if len(panels) == 2:
        with ThreadPoolExecutor(max_workers=2) as pool:
            futures = [pool.submit(contextvars.copy_context().run, read, panel) for panel in panels]
            results = [future.result() for future in futures]
    else:
        results = [read(panel) for panel in panels]
    readings: list[dict] = []
    for panel, panel_readings in zip(panels, results):
        kept = [reading for reading in panel_readings if not _panel_reading_is_fragment(reading)]
        if not kept or all(reading.get("unreadable") for reading in kept):
            # A blank half (cover, answer sheet, a failed crop) or a strip that
            # only caught “查看解析” must not silently drop the other half.
            # Let the caller retry the whole image.
            raise readers.ReaderError("one half of the spread produced no readable question")
        for reading in kept:
            reading["panel_bbox"] = panel["bbox"]
            readings.append(reading)
    return readings


def _mineru_item_text(blocks: list[dict], item: dict) -> str:
    try:
        return segment._text_in_regions(blocks, item.get("regions") or [])
    except Exception:  # noqa: BLE001
        return ""


def _split_text_score(left: str, right: str) -> float:
    def tokens(value: str) -> set[str]:
        return set(re.findall(r"[\u4e00-\u9fff]|[A-Za-z0-9]+", textnorm.witness_key(value)))

    first, second = tokens(left), tokens(right)
    if not first or not second:
        return 0.0
    return len(first & second) / min(len(first), len(second))


def _card_printed_number(card: Question) -> int:
    """The number printed on the paper, not the card's position in the list.

    Exam papers restart at 1 in every big section, so a card numbered 11 on
    screen may be printed “二、1”.  Matching must use the printed number.
    """
    for name in ("read_a", "read_b", "read_c"):
        data = getattr(card, name, None)
        if isinstance(data, dict):
            number = data.get("number_seen")
            if isinstance(number, int) and number > 0:
                return number
    return int(getattr(card, "number", 0) or 0)


def _region_contains_card(regions: list[dict], inner: dict) -> bool:
    if not isinstance(inner, dict) or not isinstance(inner.get("bbox"), list) or len(inner["bbox"]) != 4:
        return False
    page = int(inner.get("page_idx", -1))
    x0, y0, x1, y1 = (float(value) for value in inner["bbox"])
    for region in regions or []:
        if not isinstance(region, dict) or int(region.get("page_idx", -2)) != page:
            continue
        bbox = region.get("bbox")
        if not isinstance(bbox, list) or len(bbox) != 4:
            continue
        rx0, ry0, rx1, ry1 = (float(value) for value in bbox)
        if rx0 - 2 <= x0 and ry0 - 2 <= y0 and x1 <= rx1 + 2 and y1 <= ry1 + 2:
            return True
    return False


def _infer_card_section(card: Question, items: list[dict], printed: int) -> str:
    """For a card whose section was left blank, use the MinerU item inside its crop."""
    candidates = [
        item
        for item in items
        if item.get("number") == printed
        and item.get("section")
        and all(_region_contains_card(card.regions or [], region) for region in item.get("regions") or [])
    ]
    return str(candidates[0].get("section") or "") if len(candidates) == 1 else ""


def _infer_card_sections(cards: list[Question], items: list[dict]) -> dict[int, str]:
    """Cards are created in reading order; carry the last known section forward.

    A vision card's saved section is sometimes blank even though it sits between
    two cards whose section is known.  Its printed number is only unique inside
    a section, so matching needs that section before it can pick the right item.
    """
    sections: dict[int, str] = {}
    last = ""
    for card in cards:
        section = str(getattr(card, "section", "") or "")
        if not section:
            # A whole-panel card may sit between two sections; its own printed
            # number plus the items fully inside its crop can identify the
            # section even when the saved section is blank.
            inferred = _infer_card_section(card, items, _card_printed_number(card))
            section = inferred or last
        sections[card.pk] = section
        if section:
            last = section
    return sections


def _split_block_question_segments(text: str) -> list[str]:
    """Cut one MinerU block's text at lines that start a new printed number.

    MinerU sometimes merges several short questions into one block.  The
    region of each question then only contains the block centre once, so
    ``_text_in_regions`` cannot tell which sentence belongs to which card.
    Keeping the line-level labels here lets the matching use content instead
    of the unreliable section copied onto split cards.
    """
    segments: list[str] = []
    current: str | None = None
    for line in str(text or "").splitlines():
        stripped = line.strip()
        if not stripped:
            if current is not None:
                current += "\n"
            continue
        if segment.NUMBER_RE.match(stripped) or segment.LEADING_YEAR_NUMBER_RE.match(stripped):
            if current is not None:
                segments.append(current.strip())
            current = stripped
        elif current is not None:
            current += "\n" + line
    if current is not None:
        segments.append(current.strip())
    return [segment for segment in segments if segment]


def _mineru_item_texts(blocks: list[dict], items: list[dict]) -> list[str]:
    """Per-item text, splitting MinerU blocks that hold several questions."""
    texts = [_mineru_item_text(blocks, item) for item in items]
    for block in blocks:
        bbox = block.get("bbox")
        text = str(block.get("text") or "")
        if not bbox or not text.strip() or block.get("type") not in {"text", "title"}:
            continue
        top, bottom = float(bbox[1]), float(bbox[3])
        centre_x = (float(bbox[0]) + float(bbox[2])) / 2
        page_idx = block.get("page_idx")
        owners: list[int] = []
        for index, item in enumerate(items):
            start = item.get("start") or {}
            if start.get("page") != page_idx:
                continue
            y = float(start.get("y", -1))
            # ``bottom - 4`` keeps the next question's start (which can sit a
            # few units past the block's soft bbox) from claiming this block.
            if not (top - 2 <= y <= bottom - 4):
                continue
            if any(
                region.get("page_idx") == page_idx and float(region["bbox"][0]) <= centre_x <= float(region["bbox"][2])
                for region in item.get("regions") or []
                if isinstance(region, dict) and isinstance(region.get("bbox"), list)
            ):
                owners.append(index)
        if len(owners) < 2:
            continue
        segments = _split_block_question_segments(text)
        if len(segments) != len(owners):
            continue
        owners.sort(key=lambda index: float(items[index]["start"]["y"]))
        for index, value in zip(owners, segments):
            texts[index] = value
    return texts


def _match_split_items(cards: list[Question], items: list[dict], blocks: list[dict]) -> tuple[dict[int, int], str]:
    """Match vision cards to MinerU segments by content first, then number.

    The vision reader delivers the text correct but the split card is created
    before MinerU has a range.  Copying the section onto every sibling used to
    make ``section + printed number`` prefer the wrong item when two sections
    restart at 1 (one photo of a two-page spread).  The card's own text is the
    reliable signal; printed number/section and reading order stay as fallbacks
    for figure-only or unreadable cards.
    """
    pairs: dict[int, int] = {}
    used: set[int] = set()
    item_texts = _mineru_item_texts(blocks, items)
    sections = _infer_card_sections(cards, items)
    printed = {card.pk: _card_printed_number(card) for card in cards}

    # 1. Content.  A correct reading contains almost the whole MinerU segment
    # (score ~1.0); unrelated questions only share stray characters.  Greedy
    # global order lets the strongest pairs claim their items first.
    text_pairs: set[int] = set()
    scored: list[tuple[float, int, int]] = []
    for card in cards:
        stem = str(card.stem or "").strip()
        if not stem:
            continue
        for index, text in enumerate(item_texts):
            if not text:
                continue
            score = _split_text_score(stem, text)
            if score >= 0.70:
                scored.append((score, card.pk, index))
    scored.sort(key=lambda entry: (-entry[0], entry[1], entry[2]))
    for _score, card_pk, index in scored:
        if card_pk in pairs or index in used:
            continue
        pairs[card_pk] = index
        used.add(index)
        text_pairs.add(card_pk)

    # 2. Printed number inside the same section for the remaining cards.
    for card in cards:
        if card.pk in pairs:
            continue
        hits = [
            index
            for index, item in enumerate(items)
            if index not in used
            and item.get("number") == printed[card.pk]
            and (not sections[card.pk] or not item.get("section") or item.get("section") == sections[card.pk])
        ]
        if len(hits) == 1:
            pairs[card.pk] = hits[0]
            used.add(hits[0])

    rest_cards = [card for card in cards if card.pk not in pairs]
    rest_items = [index for index in range(len(items)) if index not in used]
    if not rest_cards:
        return pairs, "exact"
    if len(cards) == len(items):
        if len(rest_cards) == len(rest_items):
            for card, index in zip(rest_cards, rest_items):
                pairs[card.pk] = index
                used.add(index)
            return pairs, "text" if text_pairs else "order"
        return pairs, "partial"
    scored = []
    for card in rest_cards:
        for index in rest_items:
            score = _split_text_score(card.stem or "", item_texts[index])
            if score >= 0.35:
                scored.append((score, card.pk, index))
    scored.sort(key=lambda entry: (-entry[0], entry[1], entry[2]))
    for _score, card_pk, index in scored:
        if card_pk not in pairs and index not in used:
            pairs[card_pk] = index
            used.add(index)
    rest_cards = [card for card in cards if card.pk not in pairs]
    rest_items = [index for index in range(len(items)) if index not in used]
    if len(rest_cards) == len(rest_items):
        for card, index in zip(rest_cards, rest_items):
            pairs[card.pk] = index
            used.add(index)
        return pairs, "text" if text_pairs else "order"
    return pairs, "partial"


def _update_split_range_flag(card: Question, *, add=(), remove=()) -> None:
    flags = [flag for flag in (card.flags or []) if flag not in set(remove)]
    for flag in add:
        if flag not in flags:
            flags.append(flag)
    if FLAG_AUTO_SPLIT not in flags:
        flags.append(FLAG_AUTO_SPLIT)
    if flags == (card.flags or []):
        return
    card.flags = flags
    card.state = Question.State.YELLOW
    card.save(update_fields=["flags", "state", "updated_at"])


def _mark_split_fallback(card: Question) -> None:
    _update_split_range_flag(
        card, add=[FLAG_SPLIT_RANGE_FALLBACK], remove=[FLAG_SPLIT_RANGE_PENDING, FLAG_SPLIT_RANGE_MINERU]
    )


def _mark_split_unmatched(card: Question) -> None:
    """No MinerU segment for this card: keep a useful crop already on the card."""
    if not card.regions or _regions_cover_page(card.regions):
        _mark_split_fallback(card)
    else:
        _update_split_range_flag(
            card, remove=[FLAG_SPLIT_RANGE_PENDING, FLAG_SPLIT_RANGE_FALLBACK, FLAG_SPLIT_RANGE_MINERU]
        )


def _mark_split_pending(card: Question) -> None:
    _update_split_range_flag(
        card, add=[FLAG_SPLIT_RANGE_PENDING], remove=[FLAG_SPLIT_RANGE_FALLBACK, FLAG_SPLIT_RANGE_MINERU]
    )


def _set_split_range(card: Question, item: dict, *, low_confidence: bool, blocks: list[dict] | None = None) -> bool:
    regions = deepcopy(item.get("regions") or [])
    if not regions:
        return False

    def _write() -> bool:
        with transaction.atomic():
            locked = Question.objects.select_for_update().filter(pk=card.pk).first()
            if locked is None or not _split_range_editable(locked):
                return False
            flags = [
                flag
                for flag in (locked.flags or [])
                if flag
                not in {
                    FLAG_SPLIT_RANGE_PENDING,
                    FLAG_SPLIT_RANGE_FALLBACK,
                    FLAG_SPLIT_RANGE_MINERU,
                    FLAG_SPLIT_RANGE_VISUAL,
                }
            ]
            if FLAG_AUTO_SPLIT not in flags:
                flags.append(FLAG_AUTO_SPLIT)
            if low_confidence:
                flags.append(FLAG_SPLIT_RANGE_MINERU)
            section = str(item.get("section") or locked.section or "")[:120]
            anchor = item.get("source_anchor_seq")
            read_c = dict(locked.read_c or {})
            if blocks and not locked.edited and not read_c.get("stem"):
                witness = _mineru_item_text(blocks, item)
                if witness:
                    score = round(_split_text_score(locked.stem, witness), 3)
                    update: dict = {}
                    final = {"stem": locked.stem, "options": locked.options or {}}
                    objections = textnorm.witness_objections(final, witness) if locked.stem else []
                    if score >= 0.35 and objections:
                        flags = [flag for flag in flags if not str(flag).startswith(WITNESS_FLAG_PREFIX)]
                        _record_unverified_witness_differences(final, update, flags, witness=witness, blocks=blocks)
                        _mark_spot_text(update, locked.stem, locked.options or {})
                        read_c = update.get("read_c") or {
                            "engine": "MinerU",
                            "witness": witness[:4000],
                            "unverified": True,
                        }
                        read_c = {**read_c, "agrees": False, "witness_score": score}
                    elif score >= 0.35:
                        flags = [flag for flag in flags if not str(flag).startswith(WITNESS_FLAG_PREFIX)]
                        flags = [flag for flag in flags if flag != FLAG_SPLIT_RANGE_MINERU]
                        _mark_spot_text(update, locked.stem, locked.options or {})
                        read_c = {
                            **read_c,
                            "engine": "MinerU",
                            "witness": witness[:4000],
                            "unverified": True,
                            "agrees": True,
                            "witness_score": score,
                        }
                    else:
                        # A low-similarity witness is kept for audit, but it is not
                        # allowed to invent differences for a different question.
                        read_c = {
                            **read_c,
                            "engine": "MinerU",
                            "witness": witness[:4000],
                            "unverified": True,
                            "agrees": None,
                            "witness_score": score,
                        }

            # Keep only the candidates that lie in this question's own crop.  This is
            # what stops another question's picture from blocking approval on the
            # shared screenshot.
            candidates = []
            for candidate in locked.figure_candidates or []:
                bbox = candidate.get("bbox") if isinstance(candidate, dict) else None
                if not isinstance(bbox, list) or len(bbox) != 4:
                    continue
                try:
                    page_idx = int(candidate.get("page_idx", 0))
                except (TypeError, ValueError):
                    continue
                if segment.figure_in_regions(page_idx, bbox, regions):
                    candidates.append(candidate)
            # Keep the candidate labels that were on the card.  Adding MinerU candidates
            # here with fresh labels would orphan the reading's saved figure roles.
            regions_changed = locked.regions != regions or locked.regions_auto != regions
            candidates_changed = candidates != (locked.figure_candidates or [])
            changed = (
                regions_changed
                or candidates_changed
                or locked.section != section
                or (isinstance(anchor, int) and locked.source_anchor_seq != anchor)
                or locked.flags != flags
                or locked.read_c != read_c
            )
            if not changed:
                return False
            locked.regions = regions
            locked.regions_auto = deepcopy(regions)
            locked.figure_candidates = candidates
            locked.section = section
            if locked.start_source == "single_image":
                # It is no longer the whole-image placeholder; it is the first split
                # card.  Resegmentation must preserve this card instead of restoring
                # the full screenshot.
                locked.start_source = "split"
            if isinstance(anchor, int):
                locked.source_anchor_seq = anchor
            locked.flags = flags
            locked.read_c = read_c
            locked.state = Question.State.YELLOW
            _invalidate_approval(locked)
            locked.save(
                update_fields=[
                    "regions",
                    "regions_auto",
                    "figure_candidates",
                    "section",
                    "start_source",
                    "source_anchor_seq",
                    "flags",
                    "read_c",
                    "state",
                    "approved",
                    "approved_at",
                    "approved_content_hash",
                    "approval_source",
                    "approval_agent",
                    "updated_at",
                ]
            )
            for field in (
                "regions",
                "regions_auto",
                "figure_candidates",
                "section",
                "start_source",
                "source_anchor_seq",
                "flags",
                "read_c",
                "state",
                "approved",
                "approved_at",
                "approved_content_hash",
                "approval_source",
                "approval_agent",
            ):
                setattr(card, field, getattr(locked, field))
            return True

    changed = db_retry.run_sqlite_write(_write, atomic=False, label="set_split_range")
    if changed:
        # Only after MinerU narrowed this card to its own block is a second
        # read meaningful; the whole multi-question screenshot is not.
        doubt_recheck.enqueue_if_needed(card, source="split_range")
    return changed


def _sort_boxes_reading_order(boxes: list[dict]) -> list[dict]:
    """Order page-0 figure boxes top-to-bottom by row band, then left-to-right."""
    if len(boxes) <= 1:
        return list(boxes)
    ordered = sorted(boxes, key=lambda b: ((b["bbox"][1] + b["bbox"][3]) / 2.0, b["bbox"][0]))
    rows: list[list[dict]] = []
    for box in ordered:
        cy = (box["bbox"][1] + box["bbox"][3]) / 2.0
        h = max(1.0, box["bbox"][3] - box["bbox"][1])
        placed = False
        for row in rows:
            ref = row[0]["bbox"]
            ref_cy = (ref[1] + ref[3]) / 2.0
            ref_h = max(1.0, ref[3] - ref[1])
            if abs(cy - ref_cy) <= 0.55 * min(h, ref_h):
                row.append(box)
                placed = True
                break
        if not placed:
            rows.append([box])
    result: list[dict] = []
    for row in rows:
        result.extend(sorted(row, key=lambda b: b["bbox"][0]))
    return result


def _assign_split_card_slots(card: Question, boxes: list[dict], described_slots: set[str]) -> list[dict]:
    """Keep stem slots by default; map 4 option graphs on choice questions to option_a..d."""
    sorted_boxes = [deepcopy(box) for box in _sort_boxes_reading_order(boxes)]
    if len(sorted_boxes) == 4 and card.question_type in {"single_choice", "multiple_choice"}:
        opts = card.options if isinstance(card.options, dict) else {}
        option_keys = ("A", "B", "C", "D")
        bare_options = all(
            not str(opts.get(k) or "").strip() or str(opts.get(k) or "").strip().strip(".、。()（）") in {"", k}
            for k in option_keys
        )
        option_slots_hinted = bool(described_slots & set(option_keys))
        if bare_options or option_slots_hinted:
            for box, slot in zip(sorted_boxes, option_keys):
                box["slot"] = slot
    return sorted_boxes


def _page0_bboxes(regions: list[dict] | None) -> list[tuple[float, float, float, float]]:
    out: list[tuple[float, float, float, float]] = []
    for region in regions or []:
        if not isinstance(region, dict) or int(region.get("page_idx", -1)) != 0:
            continue
        rb = region.get("bbox")
        if not isinstance(rb, list) or len(rb) != 4:
            continue
        try:
            x0, y0, x1, y1 = (float(v) for v in rb)
        except (TypeError, ValueError):
            continue
        if x1 > x0 and y1 > y0:
            out.append((x0, y0, x1, y1))
    return out


def _is_unsplit_column_panel(card: Question, all_cards: list[Question]) -> bool:
    """Return True when ``card`` still holds a whole-column A3 panel shared by sibling cards."""
    boxes = _page0_bboxes(card.regions)
    if len(boxes) != 1:
        return False
    x0, y0, x1, y1 = boxes[0]
    if y0 > 25.0 or y1 < 975.0:
        return False
    for other in all_cards:
        if other.pk == card.pk or not other.regions or _regions_cover_page(other.regions):
            continue
        for ox0, _oy0, ox1, _oy1 in _page0_bboxes(other.regions):
            if x0 <= (ox0 + ox1) / 2.0 <= x1:
                return True
    return False


def _split_single_two_column_item(items: list[dict]) -> list[dict]:
    """Turn one MinerU item spanning left+right A3 columns into two single-column items."""
    if len(items) != 1:
        return items
    item = items[0]
    page0 = [r for r in (item.get("regions") or []) if isinstance(r, dict) and int(r.get("page_idx", -1)) == 0]
    if len(page0) != 2 or len(page0) != len(item.get("regions") or []):
        return items
    ordered = sorted(page0, key=lambda r: float(r["bbox"][0]))
    left = [float(v) for v in ordered[0]["bbox"]]
    right = [float(v) for v in ordered[1]["bbox"]]
    if (left[2] - left[0]) < 180.0 or (right[2] - right[0]) < 180.0 or left[2] > right[0] + 25.0:
        return items
    cands = item.get("figure_candidates") or []
    result: list[dict] = []
    for idx, region in enumerate(ordered):
        reg_list = [deepcopy(region)]
        reg_cands = [
            deepcopy(c)
            for c in cands
            if isinstance(c, dict)
            and isinstance(c.get("bbox"), list)
            and len(c["bbox"]) == 4
            and segment.figure_in_regions(int(c.get("page_idx", 0)), c["bbox"], reg_list)
        ]
        result.append(
            {
                "number": item.get("number") if idx == 0 else None,
                "section": item.get("section", ""),
                "source_anchor_seq": item.get("source_anchor_seq") if idx == 0 else None,
                "regions": reg_list,
                "figure_candidates": reg_cands,
            }
        )
    return result


def _attach_split_figures(
    paper: Paper,
    cards: list[Question],
    blocks: list[dict] | None,
    *,
    matched_items: dict[int, dict] | None = None,
    vision_authorized: bool | None = None,
) -> int:
    """Attach MinerU figure boxes to each split card whose own crop owns the box."""
    boxes = _parallel_figure_boxes(blocks)
    if not boxes or not cards:
        return 0

    fresh_cards = list(
        paper.questions.filter(pk__in=[card.pk for card in cards], deleted_at__isnull=True).order_by("id")
    )
    scoped_cards = [
        card
        for card in fresh_cards
        if card.regions and not _regions_cover_page(card.regions) and not _is_unsplit_column_panel(card, fresh_cards)
    ]
    if not scoped_cards:
        return 0

    eligible_by_id = {
        card.pk: card
        for card in scoped_cards
        if not card.figures
        and not _parallel_figure_protected(card, allow_auto_fallback=True)
        and _question_expects_parallel_figure(card)
    }
    if not eligible_by_id:
        return 0

    item_cand_keys: dict[int, set[str]] = {}
    for card_pk, item in (matched_items or {}).items():
        keys: set[str] = set()
        for cand in item.get("figure_candidates") or []:
            if isinstance(cand, dict) and isinstance(cand.get("bbox"), list) and len(cand["bbox"]) == 4:
                key = candidate_key(cand)
                if key:
                    keys.add(key)
        if keys:
            item_cand_keys[card_pk] = keys

    assigned_by_card: dict[int, list[dict]] = defaultdict(list)
    for box in boxes:
        fx0, fy0, fx1, fy1 = box["bbox"]
        cx, cy = (fx0 + fx1) / 2.0, (fy0 + fy1) / 2.0
        box_area = max(1.0, (fx1 - fx0) * (fy1 - fy0))
        box_key = candidate_key(box)
        best_owner: tuple[tuple[int, float, int], int] | None = None
        for card in scoped_cards:
            overlap = 0.0
            center_in = False
            for region in card.regions or []:
                if int(region.get("page_idx", -1)) != 0:
                    continue
                rb = region.get("bbox")
                if not isinstance(rb, list) or len(rb) != 4:
                    continue
                rx0, ry0, rx1, ry1 = (float(v) for v in rb)
                if rx0 <= cx <= rx1 and ry0 <= cy <= ry1:
                    center_in = True
                ix0, iy0 = max(fx0, rx0), max(fy0, ry0)
                ix1, iy1 = min(fx1, rx1), min(fy1, ry1)
                if ix1 > ix0 and iy1 > iy0:
                    overlap += (ix1 - ix0) * (iy1 - iy0)
            overlap_ratio = min(1.0, overlap / box_area)
            if not center_in and overlap_ratio < 0.45:
                continue
            in_cands = 1 if box_key in item_cand_keys.get(card.pk, set()) else 0
            rank = (1 if center_in else 0, overlap_ratio, in_cands)
            if best_owner is None or rank > best_owner[0]:
                best_owner = (rank, card.pk)
        if best_owner is not None and best_owner[1] in eligible_by_id:
            assigned_by_card[best_owner[1]].append(box)

    if not assigned_by_card:
        return 0

    all_matched_boxes = [box for card_boxes in assigned_by_card.values() for box in card_boxes]
    temp_candidates = [
        {"label": str(index), "page_idx": box["page_idx"], "bbox": list(box["bbox"])}
        for index, box in enumerate(all_matched_boxes, 1)
    ]
    ink_audit: dict = {}
    dark_entries: dict[str, dict] = {}
    loader = None
    try:
        loader = PageStore(paper).load
        dark_entries = figure_ink.dark_ui_entries(
            loader, temp_candidates, proposed_roles={item["label"]: "stem" for item in temp_candidates}
        )
    except (OSError, ValueError, RuntimeError):
        loader = None
        dark_entries = {}

    non_dark_candidates = [item for item in temp_candidates if candidate_key(item) not in dark_entries]
    plan = paper.processing_plan or {}
    allow_vision = bool(plan.get("cloud_authorized")) if vision_authorized is None else bool(vision_authorized)
    if non_dark_candidates and loader is not None and allow_vision and (engine := readers.primary_engine()) is not None:
        try:
            ink_audit = figure_ink.classify_candidates(
                engine,
                loader,
                non_dark_candidates,
                proposed_roles={item["label"]: "stem" for item in non_dark_candidates},
            )
        except readers.ReaderQuotaExhausted:
            raise
        except (OSError, ValueError, readers.ReaderError):
            ink_audit = {}

    excluded_keys = set(dark_entries)
    if ink_audit:
        excluded_keys |= figure_ink.excluded_keys(ink_audit)

    if dark_entries:
        merged_candidates = dict((ink_audit.get("candidates") if isinstance(ink_audit, dict) else {}) or {})
        merged_candidates.update(dark_entries)
        ink_audit = {
            "version": 1,
            "classifier": (ink_audit.get("classifier") if isinstance(ink_audit, dict) else None)
            or figure_ink.CLASSIFIER_VERSION,
            **({"model": ink_audit["model"]} if isinstance(ink_audit, dict) and ink_audit.get("model") else {}),
            "candidates": merged_candidates,
        }

    attached_cards = 0
    for card_pk, card_boxes in assigned_by_card.items():
        raw_kept = [box for box in card_boxes if candidate_key(box) not in excluded_keys]
        excluded_any = len(raw_kept) < len(card_boxes)
        if not raw_kept and not excluded_any:
            continue
        card_keys = {candidate_key(box) for box in card_boxes}
        card_audit = None
        if isinstance(ink_audit, dict) and ink_audit.get("candidates"):
            sub_candidates = {k: v for k, v in ink_audit["candidates"].items() if k in card_keys}
            if sub_candidates:
                card_audit = {**ink_audit, "candidates": sub_candidates}

        def _commit_card(
            target_pk=card_pk, boxes_for_card=raw_kept, had_excluded=excluded_any, audit_for_card=card_audit
        ) -> bool:
            locked = Question.objects.select_for_update().select_related("paper").filter(pk=target_pk).first()
            if locked is None or locked.figures or _parallel_figure_protected(locked, allow_auto_fallback=True):
                return False
            readings = (locked.read_a, locked.read_b)
            reader_missing = any(isinstance(r, dict) and bool(r.get("missing_figure")) for r in readings)
            described_slots = {
                slot for r in readings if isinstance(r, dict) for slot in (r.get("figure_descriptions") or [])
            }
            kept_boxes = _assign_split_card_slots(locked, boxes_for_card, described_slots)
            locked.figures = kept_boxes
            review = automatic_review(
                stem=locked.stem,
                options=locked.options,
                candidate_labels=set(),
                assignments={},
                figures=kept_boxes,
                reader_missing=reader_missing,
                described_slots=described_slots,
            )
            if audit_for_card:
                review["ink_audit"] = audit_for_card
            locked.figure_review = review
            flags = [
                flag
                for flag in (locked.flags or [])
                if not figure_flag(flag) and flag not in {FLAG_PARALLEL_FIGURE_PENDING, FLAG_AUTO_SPLIT_FIGURE}
            ]
            flags = _flags_after_figure_review(flags, review, kept_boxes)
            if FLAG_AUTO_SPLIT not in flags:
                flags.append(FLAG_AUTO_SPLIT)
            if kept_boxes and FLAG_PARALLEL_FIGURE not in flags:
                flags.append(FLAG_PARALLEL_FIGURE)
            if had_excluded and figure_policy.FLAG_AUTO_EXCLUDED_HANDWRITTEN not in flags:
                flags.append(figure_policy.FLAG_AUTO_EXCLUDED_HANDWRITTEN)
            kept_keys = {candidate_key(box) for box in kept_boxes}
            if audit_for_card and (kept_keys & figure_ink.uncertain_keys(audit_for_card)):
                if figure_policy.FLAG_UNCERTAIN_FIGURE_INK not in flags:
                    flags.append(figure_policy.FLAG_UNCERTAIN_FIGURE_INK)
            if audit_for_card and (kept_keys & figure_ink.doubtful_kept_keys(audit_for_card)):
                if figure_policy.FLAG_DOUBTFUL_FIGURE not in flags:
                    flags.append(figure_policy.FLAG_DOUBTFUL_FIGURE)
            locked.flags = flags
            if locked.state in {Question.State.GREEN, Question.State.YELLOW}:
                locked.state = Question.State.YELLOW
            _invalidate_approval(locked)
            locked.save(
                update_fields=[
                    "figures",
                    "figure_review",
                    "flags",
                    "state",
                    "approved",
                    "approved_at",
                    "approved_content_hash",
                    "approval_source",
                    "approval_agent",
                    "updated_at",
                ]
            )
            return bool(kept_boxes)

        if db_retry.run_sqlite_write(_commit_card, label="attach_split_figures"):
            attached_cards += 1

    if attached_cards:
        try:
            audit_figure_claims(paper)
        except Exception:  # noqa: BLE001
            logger.exception("figure claim audit failed after split figure attach for paper %s", paper.pk)
    return attached_cards


def _apply_visual_split(paper: Paper, cards: list[Question], *, provisional: bool = False) -> bool:
    regions = _visual_split_regions(paper, len(cards), min_aspect=1.5 if provisional else 0.0)
    if not regions:
        return False
    for card, region in zip(cards, regions):
        if not _split_range_editable(card):
            continue
        item = {"regions": [region], "section": "", "source_anchor_seq": None}
        _set_split_range(card, item, low_confidence=False)
        _update_split_range_flag(
            card,
            add=[FLAG_SPLIT_RANGE_VISUAL],
            remove=[FLAG_SPLIT_RANGE_PENDING, FLAG_SPLIT_RANGE_FALLBACK, FLAG_SPLIT_RANGE_MINERU],
        )
    return True


def _mineru_completeness(items: list[dict]) -> tuple[int | None, list]:
    """Estimate the paper's printed question count from MinerU's numbers.

    Sections restart at 1 on most exam papers (一、1–10, 二、1–11, 三、1–2).
    When every later section starts at or below the previous maximum, sum each
    section's maximum.  When numbering runs continuously across headings, use
    the global maximum.  This is an estimate for a visible warning, never a gate.
    """
    groups: list[str] = []
    numbers: dict[str, list[int]] = {}
    for item in items:
        section = str(item.get("section") or "")
        if section not in numbers:
            groups.append(section)
            numbers[section] = []
        number = item.get("number")
        if isinstance(number, int) and number > 0:
            numbers[section].append(number)
    values = [nums for nums in numbers.values() if nums]
    if not values:
        return None, []
    restarting = True
    if len(values) > 1:
        previous_max = max(values[0])
        for nums in values[1:]:
            if min(nums) > previous_max:
                restarting = False
                break
            previous_max = max(previous_max, max(nums))
    missing: list = []
    if restarting:
        total = sum(max(nums) for nums in values)
        for section in groups:
            nums = numbers[section]
            if not nums:
                continue
            seen = set(nums)
            missing.extend(f"{section or '本页'} {number}" for number in range(1, max(nums) + 1) if number not in seen)
    else:
        total = max(max(nums) for nums in values)
        seen = {number for nums in values for number in nums}
        missing.extend(number for number in range(1, total + 1) if number not in seen)
    return total, missing


def _write_completeness(
    paper: Paper,
    items: list[dict],
    *,
    cards: int,
    supplemented: int,
    planner_added: int = 0,
    planner_total: int = 0,
    planner_items: list[dict] | None = None,
) -> None:
    revision = int((paper.processing_plan or {}).get("revision", 0))
    total, missing = _mineru_completeness(items)
    if planner_total > (total or 0):
        total = planner_total
        missing = []
    if planner_items:
        # The scout filled questions MinerU missed.  They are proposals awaiting
        # review, but they still count as covered in the “possibly missing”
        # banner; otherwise the page would forever claim Q8 is absent while a
        # yellow Q8 card sits right there.
        covered = {(str(item.get("section") or ""), item.get("number")) for item in planner_items}
        covered_numbers = {number for _section, number in covered if isinstance(number, int)}
        kept: list = []
        for entry in missing:
            if isinstance(entry, int):
                if entry not in covered_numbers:
                    kept.append(entry)
                continue
            if any(entry == f"{section or '本页'} {number}" for section, number in covered):
                continue
            kept.append(entry)
        missing = kept
    if total is None:
        return
    payload = {
        "estimated_total": total,
        "segmented": len(items),
        "cards": cards,
        "supplemented": supplemented,
        "planner_added": planner_added,
        "missing_numbers": missing,
    }
    if cards < total:
        shown = "、".join(str(item) for item in missing[:10])
        message = (
            f"按题号推断本页共 {total} 题，当前 {cards} 张卡，可能漏题"
            + (f"（{shown}）" if shown else "")
            + "；请从原卷补题或调整范围。"
        )
    else:
        parts = []
        if supplemented:
            parts.append(f"MinerU 补出 {supplemented} 道题")
        if planner_added:
            parts.append(f"AI 切法补出 {planner_added} 道题")
        message = ("；".join(parts) + "（已标黄），请对照原卷核对题号和范围。") if parts else ""

    def _write() -> None:
        with transaction.atomic():
            current = Paper.objects.select_for_update().filter(pk=paper.pk).first()
            if current is None or int((current.processing_plan or {}).get("revision", 0)) != revision:
                return
            plan = deepcopy(current.processing_plan or {})
            plan["completeness"] = payload
            warnings = [
                warning
                for warning in (plan.get("warnings") or [])
                if not str(warning).startswith(("按题号推断", "MinerU 补出"))
            ]
            if message:
                warnings.append(message)
            plan["warnings"] = warnings
            current.processing_plan = plan
            current.save(update_fields=["processing_plan", "updated_at"])

    db_retry.run_sqlite_write(_write, atomic=False, label="write_completeness")


def _split_family_can_renumber(cards: list[Question]) -> bool:
    for card in cards:
        planner_card = FLAG_LAYOUT_PLAN in (card.flags or [])
        if card.approved or card.edited:
            return False
        if card.body_mode != "text" and not planner_card:
            return False
        if card.processing_mode != "auto" and not planner_card:
            return False
        if (card.figure_review or {}).get("source") == "human":
            return False
        if any(isinstance(figure, dict) and figure.get("source") == "manual" for figure in (card.figures or [])):
            return False
    return True


def _renumber_split_family(paper: Paper, cards: list[Question], items: list[dict]) -> None:
    """Number auto split cards by section and printed number (presentation only)."""
    if not cards or not _split_family_can_renumber(cards):
        return
    if paper.kind != "image" or len(paper.pages or []) != 1:
        # Exam PDFs deliberately keep printed numbers (two sections may both
        # have “第 1 题”); their stable source anchors, not this display field,
        # identify a card.  Only a single photographed page needs one clean
        # 1…N order across its restarting sections.
        return
    if paper.material_type == Paper.MaterialType.BOOK:
        # Books have hundreds of pages and their own anchor-based identities;
        # rewriting every display number there would be pure churn.
        return
    section_order: dict[str, int] = {}
    for item in items:
        section = str(item.get("section") or "")
        if section and section not in section_order:
            section_order[section] = len(section_order)
    inferred = _infer_card_sections(cards, items)

    def rank(card: Question) -> tuple[int, int, int]:
        section = str(card.section or inferred.get(card.pk) or "")
        return (section_order.get(section, len(section_order)), _card_printed_number(card), card.pk)

    ordered = sorted(cards, key=rank)
    counts = Counter(card.number for card in cards)
    by_number = sorted(cards, key=lambda card: (card.number, card.pk))
    if len(counts) == len(cards) and [card.pk for card in ordered] == [card.pk for card in by_number]:
        return
    changed = False
    for number, card in enumerate(ordered, 1):
        if card.number == number:
            continue
        card.number = number
        Question.objects.filter(pk=card.pk).update(number=number, updated_at=timezone.now())
        changed = True
    if changed:
        from .question_layout import bump

        bump(paper.pk)
    live = Question.objects.filter(paper_id=paper.pk, deleted_at__isnull=True)
    Paper.objects.filter(pk=paper.pk).update(
        total=live.count(),
        progress=live.exclude(state__in=[Question.State.WAITING, Question.State.READING]).count(),
        updated_at=timezone.now(),
    )


def _same_question_text(left: str, right: str) -> bool:
    """True only when two texts are near-identical, not merely the same topic."""
    from difflib import SequenceMatcher

    first = re.sub(r"\s+", "", textnorm.fix_symbols(str(left or "")))
    second = re.sub(r"\s+", "", textnorm.fix_symbols(str(right or "")))
    if not first or not second:
        return False
    return SequenceMatcher(None, first, second).ratio() >= 0.8


def _supplement_stem_text(text: str, number: int | None = None) -> str:
    """Remove a leading fragment that belongs to the previous question."""
    cleaned = str(text or "").strip()
    lines = cleaned.splitlines()
    if len(lines) > 1 and re.match(r"^[①-⑳]\s*\d", lines[0]) and lines[1].strip():
        cleaned = "\n".join(lines[1:]).strip()
    cleaned = re.sub(r"^[，。、；：,.;:]+\s*", "", cleaned)
    if isinstance(number, int) and number > 0:
        # MinerU dropped the dot: “9下图…” is printed question 9, not “9 米”.
        cleaned = re.sub(
            rf"^\s*{number}\s*(?=下图|如图|如下|已知|若|设|在|计算|化简|求|解|下列|某|用|把|将|当)",
            "",
            cleaned,
            count=1,
        )
    return cleaned


def _mineru_draft_fields(item: dict, blocks: list[dict]) -> tuple[dict, list[dict]]:
    """Build a yellow draft card from one MinerU segment, without a model call."""
    number = item.get("number")
    regions = item.get("regions") or []
    text = _supplement_stem_text(_mineru_item_text(blocks, item), number)
    candidates = [
        {
            "label": str(label),
            "page_idx": int(candidate.get("page_idx", 0)),
            "bbox": list(candidate["bbox"]),
            "seq": candidate.get("seq"),
        }
        for label, candidate in enumerate(item.get("figure_candidates") or [], 1)
        if isinstance(candidate, dict)
        and isinstance(candidate.get("bbox"), list)
        and len(candidate["bbox"]) == 4
        and segment.figure_in_regions(int(candidate.get("page_idx", 0)), candidate["bbox"], regions)
    ]
    snapshot = {
        "number": number,
        "section": str(item.get("section") or "")[:120],
        "question_type": str(item.get("question_type") or "unknown"),
        "draft": text,
        "candidates": candidates,
    }
    fields = assistant_draft(snapshot)
    fields["read_a"] = {**fields.get("read_a", {}), "number_seen": number, "engine": "MinerU"}
    fields["flags"] = [*(fields.get("flags") or []), FLAG_MINERU_SUPPLEMENT]
    return fields, candidates


def _create_mineru_supplement_cards(
    paper: Paper, cards: list[Question], items: list[dict], pairs: dict[int, int], blocks: list[dict]
) -> list[Question]:
    """Turn MinerU segments that no vision card matched into visible draft cards.

    The vision read may miss a whole column; MinerU still has each question's
    text and crop.  Every new card stays yellow and says its number/text came
    from MinerU, so nothing is silently approved.
    """
    used = set(pairs.values())
    created: list[Question] = []
    existing_text = [card.stem for card in cards if card.stem]
    group_id = cards[0].group_id if cards else None
    next_number = max([card.number for card in cards], default=0) + 1
    for index, item in enumerate(items):
        if index in used:
            continue
        number = item.get("number")
        regions = item.get("regions") or []
        text = _supplement_stem_text(_mineru_item_text(blocks, item), number)
        if not isinstance(number, int) or number <= 0 or not regions or not text.strip():
            continue
        if _regions_cover_page(regions):
            continue
        if any(_same_question_text(existing, text) for existing in existing_text):
            continue
        try:
            fields, candidates = _mineru_draft_fields(item, blocks)
        except Exception:  # noqa: BLE001 - one odd MinerU block must not abort the rest
            logger.exception("could not build MinerU supplement card for paper %s", paper.pk)
            continue
        try:
            with transaction.atomic():
                card = Question.objects.create(
                    paper_id=paper.pk,
                    group_id=group_id,
                    number=next_number,
                    section=str(item.get("section") or "")[:120],
                    question_type=str(fields.get("question_type") or item.get("question_type") or "unknown"),
                    regions=deepcopy(regions),
                    regions_auto=deepcopy(regions),
                    figure_candidates=candidates,
                    start_source="split",
                    source_kind=str(item.get("source_kind") or "unknown")[:16],
                    source_anchor_seq=item.get("source_anchor_seq")
                    if isinstance(item.get("source_anchor_seq"), int)
                    else None,
                    body_mode="text",
                    processing_mode="auto",
                    state=Question.State.YELLOW,
                    flags=list(fields.get("flags") or []),
                )
                _apply_reading_fields(card, fields)
        except Exception:  # noqa: BLE001
            logger.exception("could not create MinerU supplement card for paper %s", paper.pk)
            continue
        created.append(card)
        next_number += 1
        existing_text.append(card.stem)
    return created


def _regions_overlap(left: list[dict], right: list[dict]) -> bool:
    for first in left or []:
        if not isinstance(first, dict) or not isinstance(first.get("bbox"), list):
            continue
        for second in right or []:
            if not isinstance(second, dict) or first.get("page_idx") != second.get("page_idx"):
                continue
            box = second.get("bbox")
            if not isinstance(box, list) or len(box) != 4:
                continue
            ax0, ay0, ax1, ay1 = (float(v) for v in first["bbox"])
            bx0, by0, bx1, by1 = (float(v) for v in box)
            width = min(ax1, bx1) - max(ax0, bx0)
            height = min(ay1, by1) - max(ay0, by0)
            if width <= 1 or height <= 1:
                continue
            smaller = min(max(1.0, (ax1 - ax0) * (ay1 - ay0)), max(1.0, (bx1 - bx0) * (by1 - by0)))
            if width * height / smaller >= 0.35:
                # A shared fold strip must not make a left-panel card claim a
                # right-panel question with the same printed number.
                return True
    return False


def _card_claims_item(card: Question, item: dict) -> bool:
    if _card_printed_number(card) != item.get("number"):
        return False
    card_section = str(card.section or "")
    item_section = str(item.get("section") or "")
    if card_section and item_section and card_section == item_section:
        return True
    if not _regions_overlap(card.regions or [], item.get("regions") or []):
        return False
    if _regions_cover_page(card.regions or []):
        # A whole-page placeholder would otherwise swallow every same-numbered
        # proposal; keep it as the existing card and let the user adjust range.
        return True
    return True


def _create_layout_plan_cards(paper: Paper, cards: list[Question], blocks: list[dict]) -> list[Question]:
    """Materialise planner-only questions that neither MinerU nor vision carded.

    A planner card with MinerU text is seeded yellow.  One without any MinerU
    block is created as an image-card with the proposed crop, so it is visible
    and reviewable instead of silently missing; the teacher can read it later.
    """
    if not _layout_plan_items(paper) or not paper.pages:
        return []
    try:
        layout, starts = segment.analyse(paper.pages, blocks)
        page_ids = {int(page.get("page_idx", 0)) for page in paper.pages}
        starts = _merge_layout_plan_starts(
            paper, layout, starts, blocks, page_ids=page_ids, page_loader=PageStore(paper).load
        )
        desired = segment.build_questions(layout, starts, blocks)
    except Exception:  # noqa: BLE001 - planner is advisory only
        logger.exception("could not build planner cards for paper %s", paper.pk)
        return []
    group_id = cards[0].group_id if cards else None
    created: list[Question] = []
    next_number = max([card.number for card in cards], default=0) + 1
    for item in desired:
        if not item.get("regions") or _regions_cover_page(item.get("regions") or []):
            continue
        if any(_card_claims_item(card, item) for card in [*cards, *created]):
            continue
        text = _mineru_item_text(blocks, item)
        fields: dict = {}
        candidates: list[dict] = []
        if text.strip():
            try:
                fields, candidates = _mineru_draft_fields(item, blocks)
            except Exception:  # noqa: BLE001
                logger.exception("could not build planner draft for paper %s", paper.pk)
                continue
            fields["flags"] = [*(fields.get("flags") or []), FLAG_LAYOUT_PLAN]
        try:
            with transaction.atomic():
                card = Question.objects.create(
                    paper_id=paper.pk,
                    group_id=group_id,
                    number=next_number,
                    section=str(item.get("section") or "")[:120],
                    question_type=str((fields or {}).get("question_type") or item.get("question_type") or "unknown"),
                    regions=deepcopy(item.get("regions") or []),
                    regions_auto=deepcopy(item.get("regions") or []),
                    figure_candidates=candidates,
                    start_source="split",
                    source_kind=str(item.get("source_kind") or "unknown")[:16],
                    source_anchor_seq=item.get("source_anchor_seq")
                    if isinstance(item.get("source_anchor_seq"), int)
                    else None,
                    body_mode="text" if fields else "source_image",
                    processing_mode="auto" if fields else "manual",
                    read_a=(
                        fields.get("read_a") if fields else {"engine": "layout_plan", "number_seen": item["number"]}
                    ),
                    state=Question.State.YELLOW,
                    flags=(
                        list(fields.get("flags") or [])
                        if fields
                        else [FLAG_LAYOUT_PLAN, "AI 切法找到题号，但 MinerU 没有这题的文字；请点“识读”或直接核对原图"]
                    ),
                )
                if fields:
                    _apply_reading_fields(card, fields)
        except Exception:  # noqa: BLE001
            logger.exception("could not create planner card for paper %s", paper.pk)
            continue
        created.append(card)
        next_number += 1
    return created


def _layout_plan_split_items(paper: Paper, blocks: list[dict]) -> list[dict]:
    """Build the planner-only slices so an existing vision card can claim one.

    ``_mineru_split_items`` only knows MinerU's own starts, so a question that
    MinerU missed entirely (often a figure-only line) has no range to pair
    with.  The scout's start is a proposal, not an approval: it is used only
    for a card that already has vision text and no MinerU match, and the card
    stays yellow.
    """
    if not _layout_plan_items(paper) or not paper.pages or not blocks:
        return []
    try:
        layout, starts = segment.analyse(paper.pages, blocks)
        page_ids = {int(page.get("page_idx", 0)) for page in paper.pages}
        starts = _merge_layout_plan_starts(
            paper, layout, starts, blocks, page_ids=page_ids, page_loader=PageStore(paper).load
        )
        desired = segment.build_questions(layout, starts, blocks)
    except Exception:  # noqa: BLE001 - planner is advisory only
        logger.exception("could not build planner slices for paper %s", paper.pk)
        return []
    return [
        item for item in desired if (item.get("start") or {}).get("source") == "layout_plan" and item.get("regions")
    ]


def _claim_planner_item(
    card: Question, planner_items: list[dict], used: set[int], sections: dict[int, str]
) -> int | None:
    """Pick one unmatched planner slice for a card by printed number and section."""
    number = _card_printed_number(card)
    section = str(sections.get(card.pk) or card.section or "")
    candidates = [
        index
        for index, item in enumerate(planner_items)
        if index not in used
        and item.get("number") == number
        and (not section or not item.get("section") or item.get("section") == section)
    ]
    if len(candidates) == 1:
        return candidates[0]
    if not candidates:
        return None
    position = _region_position(card.regions)
    return min(candidates, key=lambda index: abs(_region_position(planner_items[index].get("regions")) - position))


def _trim_item_before_planner(item: dict, planner_items: list[dict]) -> dict:
    """Shorten a MinerU range when a planner slice starts inside it.

    MinerU often gives the previous question a block that runs through the
    next question's figure (it has no text line to stop on).  The scout found
    the missing number; the previous card must stop before it, otherwise the
    same figure appears in both crops.
    """
    start = item.get("start") or {}
    start_y = float(start.get("y", 0.0))
    start_number = item.get("number")
    regions = deepcopy(item.get("regions") or [])
    changed = False
    for planner in planner_items:
        planned = planner.get("start") or {}
        if planned.get("page") != start.get("page") or planned.get("col") != start.get("col"):
            continue
        if not isinstance(start_number, int) or planner.get("number") != start_number + 1:
            # Only cut for the very next printed number; a stray planner row
            # inside a paragraph must never shorten the card that owns it.
            continue
        planned_y = float(planned.get("y", 0.0))
        if planned_y <= start_y + 2:
            continue
        for region in regions:
            bbox = region.get("bbox") if isinstance(region, dict) else None
            if not isinstance(bbox, list) or len(bbox) != 4:
                continue
            if region.get("page_idx") != planned.get("page"):
                continue
            if float(bbox[1]) < planned_y < float(bbox[3]):
                bbox[3] = round(planned_y - 2, 1)
                changed = True
    if not changed:
        return item
    trimmed = [region for region in regions if float(region["bbox"][3]) - float(region["bbox"][1]) >= 8]
    if not trimmed:
        return item
    return {**item, "regions": trimmed}


def _assign_split_regions(
    paper: Paper, blocks: list[dict], *, missing_only: bool = False, cards: list[Question] | None = None
) -> int:
    cards = _split_family_cards(paper) if cards is None else cards
    if not cards:
        return 0
    eligible = _needs_split_mineru_range if missing_only else _split_range_editable
    has_figure_blocks = bool(_parallel_figure_boxes(blocks))
    figure_pending_ids = (
        [
            card.pk
            for card in cards
            if not card.figures
            and not _parallel_figure_protected(card, allow_auto_fallback=True)
            and _question_expects_parallel_figure(card)
        ]
        if has_figure_blocks
        else []
    )
    # Keep frontend polling alive across the gap between clearing
    # FLAG_SPLIT_RANGE_PENDING (left crops done) and committing figures after
    # ink classification (right figures done).
    for pk in figure_pending_ids:
        _mark_parallel_figure_pending(pk)
    try:
        items = _mineru_split_items(paper, blocks)
        if len(cards) == 2 and len(items) == 1:
            items = _split_single_two_column_item(items)
        if not missing_only and len(cards) > 1 and len(items) < 2:
            # MinerU found at most one question: a screenshot made of question
            # cards has no printed number for it to split on.  Preserve existing
            # distinct left/right A3 panel boxes before trying a visual cut.
            distinct_panels = (
                len(cards) == 2
                and all(card.regions and not _regions_cover_page(card.regions) for card in cards)
                and cards[0].regions != cards[1].regions
            )
            if not distinct_panels and _apply_visual_split(paper, cards):
                _attach_split_figures(paper, cards, blocks)
                return len(cards)
            items = []
        if not items:
            for card in cards:
                if not eligible(card):
                    continue
                _mark_split_unmatched(card)
            _attach_split_figures(paper, cards, blocks)
            return 0
        pairs, quality = _match_split_items(cards, items, blocks)
        item_texts = _mineru_item_texts(blocks, items)
        content_matched: set[int] = set()
        for card in cards:
            index = pairs.get(card.pk)
            if index is None or index >= len(item_texts):
                continue
            if _split_text_score(card.stem or "", item_texts[index]) >= 0.70:
                content_matched.add(card.pk)
        unpaired = [card for card in cards if card.pk not in pairs and eligible(card)]
        planner_items = _layout_plan_split_items(paper, blocks) if unpaired else []
        sections = _infer_card_sections(cards, items) if planner_items else {}
        planner_used: set[int] = set()
        planner_claims: dict[int, int] = {}
        for card in unpaired:
            planner_index = _claim_planner_item(card, planner_items, planner_used, sections)
            if planner_index is None:
                continue
            planner_used.add(planner_index)
            planner_claims[card.pk] = planner_index
        claimed_planner = [planner_items[index] for index in sorted(planner_used)]
        printed_numbers = Counter(item["number"] for item in items if isinstance(item.get("number"), int))
        matched_items: dict[int, dict] = {}
        assigned = 0
        for card in cards:
            if not eligible(card):
                continue
            index = pairs.get(card.pk)
            item = items[index] if index is not None else None
            planner_range = False
            if item is None and card.pk in planner_claims:
                item = planner_items[planner_claims[card.pk]]
                planner_range = True
            if item is None:
                _mark_split_unmatched(card)
                continue
            if not planner_range and claimed_planner:
                item = _trim_item_before_planner(item, claimed_planner)
            low_confidence = quality != "exact" and not planner_range
            card_number = _card_printed_number(card)
            exact_number = item.get("number") == card_number and printed_numbers[card_number] == 1
            if missing_only and not exact_number and not planner_range and card.pk not in content_matched:
                _mark_split_unmatched(card)
                continue
            matched_items[card.pk] = item
            if _set_split_range(card, item, low_confidence=low_confidence, blocks=blocks if exact_number else None):
                if planner_range:
                    _update_split_range_flag(card, add=[FLAG_LAYOUT_PLAN])
                assigned += 1
            else:
                _update_split_range_flag(
                    card,
                    add=[FLAG_SPLIT_RANGE_MINERU] if low_confidence else [],
                    remove=[FLAG_SPLIT_RANGE_PENDING, FLAG_SPLIT_RANGE_FALLBACK],
                )
        created: list[Question] = []
        if not (paper.processing_plan or {}).get("continue_preserve_existing"):
            from . import question_layout

            if not question_layout.ordinary_deleted(paper).exists():
                created = _create_mineru_supplement_cards(paper, cards, items, pairs, blocks)
        created_planner: list[Question] = []
        if paper.status == Paper.Status.READING and _layout_plan_items(paper):
            created_planner = _create_layout_plan_cards(paper, [*cards, *created], blocks)
        all_cards = [*cards, *created, *created_planner]
        _attach_split_figures(paper, all_cards, blocks, matched_items=matched_items)
        if len(all_cards) > 1:
            _renumber_split_family(paper, all_cards, items)
        _write_completeness(
            paper,
            items,
            cards=len(all_cards),
            supplemented=sum(1 for card in all_cards if FLAG_MINERU_SUPPLEMENT in (card.flags or [])),
            planner_added=sum(1 for card in all_cards if FLAG_LAYOUT_PLAN in (card.flags or [])),
            planner_total=_layout_plan_total(paper),
            planner_items=claimed_planner,
        )
        return assigned
    finally:
        for pk in figure_pending_ids:
            _clear_parallel_figure_pending(pk)


def _supplement_single_card_paper(paper: Paper, ahead: _MineruAhead | None) -> bool:
    """A single placeholder card can still hide a whole multi-question page.

    Vision returned one card, but MinerU found several numbered questions.  Turn
    that into the same split family without asking the model to guess again.
    """
    plan = paper.processing_plan or {}
    if plan.get("mode") != "vision_direct":
        return False
    cards = list(paper.questions.filter(deleted_at__isnull=True, start_source="single_image"))
    if len(cards) != 1:
        return False
    blocks = _cached_mineru_blocks(paper)
    if not blocks and ahead is not None:
        blocks = ahead.blocks or None
    if not blocks:
        return False
    if len(_mineru_split_items(paper, blocks)) < 2:
        return False
    _assign_split_regions(paper, blocks, cards=cards)
    return True


def _mark_split_fallback_by_ids(expected: set[int]) -> None:
    for pk in expected:
        card = Question.objects.filter(pk=pk, deleted_at__isnull=True).first()
        if card is not None and _split_range_editable(card):
            _mark_split_unmatched(card)


def _clear_split_pending_by_ids(expected: set[int]) -> None:
    for pk in expected:
        card = Question.objects.filter(pk=pk, deleted_at__isnull=True).first()
        if card is None or FLAG_SPLIT_RANGE_PENDING not in (card.flags or []):
            continue
        # Do not add the split note back or change the state of a card the
        # person has already reviewed; this is only cleanup of a transient flag.
        flags = [flag for flag in (card.flags or []) if flag != FLAG_SPLIT_RANGE_PENDING]
        Question.objects.filter(pk=pk).update(flags=flags, updated_at=timezone.now())


def _finish_split_regions(paper_id, revision: int, ahead: _MineruAhead, expected: set[int]) -> None:
    """Wait for MinerU in the background, then give each card its own crop."""
    try:
        blocks = ahead.wait()
        paper = Paper.objects.filter(pk=paper_id).first()
        if paper is None or not _run_current(paper_id, revision):
            return
        if not blocks:
            _mark_split_fallback_by_ids(expected)
            return
        _assign_split_regions(paper, blocks)
    except Exception:  # noqa: BLE001 - 后台切范围失败不能影响文字题卡
        logger.exception("MinerU split range followup failed for paper %s", paper_id)
        if _run_current(paper_id, revision):
            _mark_split_fallback_by_ids(expected)
    finally:
        if _run_current(paper_id, revision):
            _clear_split_pending_by_ids(expected)
        close_old_connections()


def _cached_mineru_blocks(paper: Paper) -> list[dict] | None:
    archive = paper_dir(paper) / "mineru_result.zip"
    if not archive.is_file():
        return None
    try:
        return load_blocks(archive, max(1, len(paper.pages or [])))
    except (MineruError, OSError, ValueError):
        return None


def attach_mineru_split_regions(paper: Paper, ahead: _MineruAhead | None) -> bool:
    """Give every split card MinerU's own question crop.

    The vision read supplies the text; MinerU supplies the left-hand original
    crop.  If MinerU is not ready within the short grace window, the text cards
    are released with the whole screenshot and this function owns the ahead
    thread to finish their crops in the background.
    """
    paper.refresh_from_db()
    cards = _split_family_cards(paper)
    if not cards:
        return False
    blocks = None
    if ahead is not None:
        blocks = ahead.wait(SPLIT_REGION_GRACE_SECONDS, cancel_on_timeout=False)
        if blocks is None and not ahead.thread.is_alive():
            blocks = ahead.blocks
    if not blocks:
        blocks = _cached_mineru_blocks(paper)
    if not blocks:
        blocks = _block_dicts(paper) or None
    if blocks:
        try:
            _assign_split_regions(paper, blocks)
        except Exception:  # noqa: BLE001
            logger.exception("MinerU split range attach failed for paper %s", paper.pk)
            for card in cards:
                if _split_range_editable(card):
                    _mark_split_unmatched(card)
        return True
    # No MinerU blocks: the visible card gaps are the best evidence we have.
    # Apply them now even when MinerU was never started (a screenshot with no
    # figures cancels it); otherwise both cards keep the full screenshot and
    # never refresh.  If MinerU is still running, keep the pending flag and let
    # the background result refine these ranges later.
    visual_applied = _apply_visual_split(paper, cards)
    needs_figures = any(_question_expects_parallel_figure(card) for card in cards)
    if visual_applied and len(cards) == 2 and not needs_figures:
        # Two cards, two visible halves, neither expecting a figure: the visual
        # split already is the answer, so don't keep MinerU waiting.
        if ahead is not None:
            ahead.cancel()
        return True
    if ahead is not None and not ahead.thread.is_alive():
        late_blocks = ahead.blocks or _cached_mineru_blocks(paper)
        if late_blocks:
            try:
                _assign_split_regions(paper, late_blocks)
            except Exception:  # noqa: BLE001
                logger.exception("MinerU split range attach failed for paper %s", paper.pk)
            return True
    if ahead is not None and ahead.thread.is_alive():
        for card in cards:
            if not _split_range_editable(card):
                continue
            if visual_applied:
                _update_split_range_flag(
                    card, add=[FLAG_SPLIT_RANGE_PENDING], remove=[FLAG_SPLIT_RANGE_FALLBACK, FLAG_SPLIT_RANGE_MINERU]
                )
            else:
                _mark_split_pending(card)
        expected = {card.pk for card in cards}
        threading.Thread(
            target=_finish_split_regions,
            args=(paper.pk, ahead.revision, ahead, expected),
            name=f"mineru-split-ranges-{paper.pk}",
            daemon=True,
        ).start()
        return True
    if visual_applied:
        return True
    for card in cards:
        if _split_range_editable(card):
            _mark_split_unmatched(card)
    return True


def _automatic_parse_fallback_reason(error: Exception) -> str:
    fallback = "原页与已有成果已保留，请继续手工切题。"
    if isinstance(error, MineruError) and error.account_unusable:
        return f"{error}。请在题有据「设置 → API 配置」核对 MinerU Token。{fallback}"
    return f"自动解析未完成，{fallback}"


def _resume_split_mineru(paper: Paper, revision: int) -> None:
    plan = deepcopy(paper.processing_plan or {})
    try:
        _check_run(paper.pk, revision)
        if plan.get("split_mineru_render_sha256") != source_images.source_identity(paper)[2]:
            raise MineruError("原卷内容在补切开始前已改变，请恢复原件")
        blocks: list[dict] | None = _cached_mineru_blocks(paper) or _block_dicts(paper)
        if not blocks and plan.get("cloud_authorized"):
            ahead = _MineruAhead(paper, revision)
            ahead.start()
            blocks = ahead.wait()
            if not blocks and ahead.error:
                raise ahead.error
        _check_run(paper.pk, revision)
        if not blocks:
            raise MineruError("没有取得 MinerU 解析结果，请继续补切")
        _assign_split_regions(paper, blocks, missing_only=True)
        if can_resume_split_mineru(paper):
            plan["split_mineru_error"] = "部分题目仍未匹配到可靠的单题范围，请在原卷中核对。"
    except mineru.MineruCancelled:
        return
    except Exception as error:
        if isinstance(error, MineruError) and error.account_unusable:
            plan["split_mineru_error"] = f"{error}。更新 MinerU Token 后可继续补切。"
        elif isinstance(error, MineruError):
            plan["split_mineru_error"] = f"{error}。可在试卷操作中继续补切。"
        else:
            logger.exception("MinerU split continuation failed for paper %s", paper.pk)
            plan["split_mineru_error"] = "补切中断，可在试卷操作中继续。"
        if _run_current(paper.pk, revision):
            _mark_split_fallback_by_ids(
                {card.pk for card in _split_family_cards(paper) if _needs_split_mineru_range(card)}
            )
    plan.pop("resume_split_mineru", None)
    plan.pop("split_mineru_render_sha256", None)
    latest = Paper.objects.filter(pk=paper.pk).values_list("processing_plan", flat=True).first() or {}
    if latest.get("completeness"):
        plan["completeness"] = latest["completeness"]
    for warning in latest.get("warnings") or []:
        if str(warning).startswith(("按题号推断", "MinerU 补出")) and warning not in (plan.get("warnings") or []):
            plan.setdefault("warnings", []).append(warning)
    _set_if_plan_current(paper, revision, status=Paper.Status.READY, error="", processing_plan=plan)


def _paper_needs_strong_reader(paper: Paper) -> bool:
    """A large single photo is likely a full page, not one small question.

    Use the stronger configured reader without changing the teacher's global
    choice.  Multi-photo papers and ordinary screenshots keep the normal reader.
    """

    if paper.kind != "image" or len(paper.pages or []) != 1:
        return False
    page = paper.pages[0] if isinstance(paper.pages[0], dict) else {}
    try:
        width = float(page.get("width") or 0)
        height = float(page.get("height") or 0)
    except (TypeError, ValueError):
        return False
    return max(width, height) >= 900


def _read_questions_for_paper(paper: Paper, questions: list[Question], *, revision: int) -> None:
    """Read with the paper's planned reader, without changing the global choice.

    JEV can set ``strong_reader`` for a dense multi-question photo, and main's
    size check catches a large single image even when JEV is unavailable.  The
    ContextVar override follows the panel ThreadPoolExecutor, so both halves
    use the same engine.  If no stronger engine is configured, keep the
    teacher's normal reader instead of failing the import.
    """

    strong = (
        readers.strong_engine()
        if (paper.processing_plan or {}).get("strong_reader") or _paper_needs_strong_reader(paper)
        else None
    )
    if strong is None:
        read_questions(paper, questions, revision=revision)
        return
    with readers.using_engine(strong):
        read_questions(paper, questions, revision=revision)


ROUTER_MISSED_SPLIT_FLAG = (
    "JEV 判断这张图有多道题，但主读只读出 1 道；请换一个更擅长整页的读图模型或手工拆题，不要把它当成完整卷子。"
)
FLAG_OPTION_THREE_PADDED = "JEV 判断原卷只有 A/B/C 三项，但卡上有第四项；第四项可能是读题时补出来的，请对照原卷删掉"
FLAG_OPTION_THREE_MISSING = "JEV 判断本题原卷有 A/B/C 选项，但卡上没读到选项；请对照原卷补上"
FLAG_OPTION_FOUR_MISSING = "JEV 判断原卷有 A/B/C/D 四项，但卡上只有三项；请对照原卷补上 D"


def _audit_choice_options(paper: Paper) -> None:
    """Flag choice cards whose option count disagrees with the printed page.

    The direct-vision reader sometimes pads a third option into a fourth (a
    primary-school paper has A/B/C only).  JEV answers a cheap “how many printed
    letters?” question for each card; this function never edits the options, it
    only makes the discrepancy visible and keeps the card yellow.
    """

    plan = paper.processing_plan or {}
    router = plan.get("router") or {}
    if float(router.get("multiple_questions") or 0) < 0.7 and not plan.get("strong_reader"):
        return
    cards = [
        card
        for card in paper.questions.filter(
            deleted_at__isnull=True, question_type__in=["single_choice", "multiple_choice"]
        ).order_by("number", "id")[:40]
        if any(int(region.get("page_idx", -1)) == 0 for region in (card.regions or []))
    ]
    if not cards:
        return
    try:
        preview = PageStore(paper).load(0)
        answers = task_router.audit_options(
            preview,
            [{"key": str(card.pk), "stem": card.stem or "", "option_count": len(card.options or {})} for card in cards],
        )
    except Exception:
        logger.info("option audit skipped for paper %s", paper.pk, exc_info=True)
        return
    for card in cards:
        answer = answers.get(str(card.pk)) or {}
        if float(answer.get("probability") or 0) < 0.75:
            continue
        choice = answer.get("choice")
        options = card.options or {}
        flag = ""
        if choice == "three" and len(options) >= 4:
            flag = FLAG_OPTION_THREE_PADDED
        elif choice == "three" and not options:
            flag = FLAG_OPTION_THREE_MISSING
        elif choice == "four" and len(options) <= 3:
            flag = FLAG_OPTION_FOUR_MISSING
        if not flag:
            continue
        flags = list(card.flags or [])
        if flag not in flags:
            flags.append(flag)
        Question.objects.filter(pk=card.pk).update(flags=flags, state=Question.State.YELLOW, updated_at=timezone.now())


def _guard_router_missed_split(paper: Paper) -> None:
    """Keep a suspected multi-question image from looking like a complete card.

    A JEV answer is a hint, not proof.  But when it says the image contains
    multiple independent questions and the read still produced one card, a
    green “passed” card is the dangerous outcome: the teacher may publish it
    and lose the other questions.  Force that one card to yellow with a visible
    reason; a genuine single-question image is unaffected unless JEV was very
    confident.
    """

    router = (paper.processing_plan or {}).get("router") or {}
    if float(router.get("multiple_questions") or 0) < 0.7:
        return
    live = list(paper.questions.filter(deleted_at__isnull=True))
    if len(live) != 1:
        return
    question = live[0]
    if question.start_source != "single_image" or question.approved:
        return
    flags = list(question.flags or [])
    if ROUTER_MISSED_SPLIT_FLAG not in flags:
        flags.append(ROUTER_MISSED_SPLIT_FLAG)
    Question.objects.filter(pk=question.pk).update(flags=flags, state=Question.State.YELLOW, updated_at=timezone.now())


def process_paper(paper: Paper) -> None:
    paper.refresh_from_db()
    if demo.is_demo(paper):
        return
    run_revision = int((paper.processing_plan or {}).get("revision", 0))
    layout_ahead = None
    if paper.status in (Paper.Status.QUEUED, Paper.Status.PARSING, Paper.Status.SEGMENTING, Paper.Status.READING):
        if (paper.processing_plan or {}).get("resume_split_mineru") != run_revision:
            layout_ahead = _start_layout_plan_ahead(paper, run_revision)
    try:
        if (paper.processing_plan or {}).get("resume_split_mineru") == run_revision:
            _resume_split_mineru(paper, run_revision)
            return
        if (paper.processing_plan or {}).get("mode") in {"manual", "native"}:
            from . import intake

            if not paper.pages:
                intake.prepare(paper, paper.processing_plan["mode"])
            return
        if paper.status in (Paper.Status.QUEUED, Paper.Status.PARSING):
            parse(paper, revision=run_revision)
            paper.refresh_from_db()
            _check_run(paper.pk, run_revision)
        if (paper.processing_plan or {}).get("scan_only") and paper.status == Paper.Status.READY:
            return
        if paper.status == Paper.Status.SEGMENTING:
            _wait_layout_plan(paper, layout_ahead, run_revision)
            segment_paper(paper)
            paper.refresh_from_db()
            # 一张题卡都没有的卷子没有东西可识读，早点停下才不会在“待你终审”
            # 里交出空白的任务。
            if _fail_when_nothing_was_cut(paper, run_revision):
                return
        if paper.status == Paper.Status.READING:
            if (paper.processing_plan or {}).get("cut_only"):
                _set_if_plan_current(paper, run_revision, status=Paper.Status.READY, progress=paper.questions.count())
                return
            pending = list(
                paper.questions.filter(
                    processing_mode="auto", state__in=[Question.State.WAITING, Question.State.READING]
                ).exclude(pk__in=_continued_existing_ids(paper))
            )
            ahead = _start_mineru_ahead(paper, run_revision)
            try:
                _read_questions_for_paper(paper, pending, revision=run_revision)
            except BaseException:
                if ahead is not None:
                    ahead.cancel()
                raise
            _guard_router_missed_split(paper)
            _audit_choice_options(paper)
            if not _run_current(paper.pk, run_revision):
                if ahead is not None:
                    ahead.cancel()
                return
            if layout_ahead is not None:
                _wait_layout_plan(paper, layout_ahead, run_revision)
                paper.refresh_from_db()
            split_ranges_handled = False
            try:
                split_ranges_handled = attach_mineru_split_regions(paper, ahead)
            except Exception:  # noqa: BLE001 - 切范围失败不能拖垮已识读的文字题卡
                logger.exception("MinerU split range attach failed for paper %s", paper.pk)
                for card in _split_family_cards(paper):
                    if _split_range_editable(card):
                        _mark_split_unmatched(card)
            try:
                if not split_ranges_handled:
                    split_ranges_handled = _supplement_single_card_paper(paper, ahead)
            except Exception:  # noqa: BLE001 - 补题失败不能拖垮已识读的文字题卡
                logger.exception("single-card MinerU supplement failed for paper %s", paper.pk)
            try:
                if not split_ranges_handled:
                    attach_parallel_figures(paper, ahead)
            except Exception:  # noqa: BLE001 - 补图失败不能拖垮已识读的文字题卡
                logger.exception("parallel figure attach failed for paper %s", paper.pk)
                if ahead is not None:
                    ahead.cancel()
            _set_if_plan_current(paper, run_revision, status=Paper.Status.READY)
            if layout_ahead is not None:
                layout_ahead.cancel()
            from .models import FigureJob

            paper.refresh_from_db()
            if (
                paper.status == Paper.Status.READY
                and FigureJob.objects.filter(paper_id=paper.pk, paper_revision=run_revision).exists()
            ):
                figure_jobs._maybe_reconcile_paper(paper.pk, run_revision)
    except mineru.MineruCancelled as error:
        logger.info("paper %s stopped on request", paper.pk)
        _set_if_plan_current(paper, run_revision, status=Paper.Status.FAILED, error=str(error)[:500])
    except readers.ReaderQuotaExhausted as error:
        # Quota exhaustion is recoverable after the user replenishes the plan.
        # Unfinished cards deliberately remain READING and paper_retry resumes
        # them without parsing, segmenting, or touching completed/protected cards.
        logger.warning("paper paused because the configured vision plan is exhausted")
        from . import intake

        if (paper.processing_plan or {}).get("auto_fallback") and intake.fallback_manual(
            paper, run_revision, "所选识读服务未完成，原页与已有成果已保留，可继续手工处理。"
        ):
            return
        _set_if_plan_current(paper, run_revision, status=Paper.Status.FAILED, error=str(error)[:500])
    except Exception as error:
        logger.exception("paper failed")
        message = (
            str(error)
            if isinstance(error, (MineruError, readers.ReaderError, RuntimeError))
            else f"处理出错：{type(error).__name__}"
        )
        from . import intake

        if (paper.processing_plan or {}).get("auto_fallback") and intake.fallback_manual(
            paper, run_revision, _automatic_parse_fallback_reason(error)
        ):
            return
        _set_if_plan_current(paper, run_revision, status=Paper.Status.FAILED, error=message[:500])


def parse_ahead(paper: Paper) -> bool:
    """Run only the MinerU step of a queued paper (the worker's look-ahead lane).

    While one paper is being read, the next one can already be uploaded,
    parsed by MinerU and stored.  The main lane later continues it from
    SEGMENTING without waiting for MinerU.  Failures are recorded exactly as
    ``process_paper`` records them.
    """
    run_revision = int((paper.processing_plan or {}).get("revision", 0))
    try:
        paper.refresh_from_db()
        run_revision = int((paper.processing_plan or {}).get("revision", 0))
        if demo.is_demo(paper):
            return False
        if paper.status != Paper.Status.QUEUED or (paper.processing_plan or {}).get("mode") in {"manual", "native"}:
            return False
        parse(paper, revision=run_revision)
        return True
    except mineru.MineruCancelled as error:
        logger.info("paper %s stopped on request", paper.pk)
        _set_if_plan_current(paper, run_revision, status=Paper.Status.FAILED, error=str(error)[:500])
        return False
    except Exception as error:
        logger.exception("paper failed while parsing ahead")
        message = (
            str(error)
            if isinstance(error, (MineruError, readers.ReaderError, RuntimeError))
            else f"处理出错：{type(error).__name__}"
        )
        from . import intake

        if (paper.processing_plan or {}).get("auto_fallback") and intake.fallback_manual(
            paper, run_revision, _automatic_parse_fallback_reason(error)
        ):
            return False
        _set_if_plan_current(paper, run_revision, status=Paper.Status.FAILED, error=message[:500])
        return False


ACTIVE_PAPER_STATUSES = (Paper.Status.QUEUED, Paper.Status.PARSING, Paper.Status.SEGMENTING, Paper.Status.READING)


def _write_reading_result(write) -> None:
    """把识读结果写回去；撞上 SQLite 锁就重来一次。

    SQLite 上「先读后写」的事务遇到别的连接在写，会直接报 database is locked
    —— 这种死锁不吃 busy_timeout（不会等满 30 秒），是立刻失败的。
    识读结果是一次模型调用的钱，不能因为一次锁就丢掉：整段事务重来一次，
    新事务没有旧快照，会照常排队等那个写完。
    """
    for attempt in range(3):
        try:
            with transaction.atomic():
                write()
            return
        except OperationalError as error:
            if not _is_sqlite_lock_conflict(error) or attempt == 2:
                raise
            logger.warning("识读结果写入遇到库锁，重试第 %d 次", attempt + 1)
            time.sleep(0.5 * (attempt + 1))


def release_stuck_readings(question_ids) -> int:
    """把这一批里还停在「正在识读」的题卡放出来。

    识读结果写不进去时（SQLite 撞锁、程序被关掉），题卡会一直停在「正在识读」：
    界面上永远转圈，还没有一句能说的话。放出来，老师点一下就能重试。
    """
    message = "上次识读没有完成，请重新识读这道题。"
    released = 0
    for question in Question.objects.filter(pk__in=list(question_ids), ocr_pending=True):
        question.ocr_pending = False
        question.reread_requested = False
        question.ocr_suggestion = {"revision": question.content_revision, "error": message, "state": Question.State.RED}
        question.error = message
        if question.state in {Question.State.WAITING, Question.State.READING}:
            question.state = Question.State.YELLOW
        question.save(
            update_fields=["ocr_pending", "reread_requested", "ocr_suggestion", "error", "state", "updated_at"]
        )
        released += 1
    return released


def recover_interrupted_readings() -> int:
    """worker 启动时把「卡在识读中」的题卡放出来。

    worker 刚起来时不可能有在跑的识读。所以「正在识读」而又没有排队请求
    （reread_requested=False）的题卡，一定是上一轮死在写结果那一步 ——
    它会永远停在「正在识读」。这里放它出来，让老师能重试。
    """
    ids = list(Question.objects.filter(ocr_pending=True, reread_requested=False).values_list("pk", flat=True))
    released = release_stuck_readings(ids)

    # 试卷已经 READY 但 auto 卡停在 READING（例如上次崩溃时未改写到 YELLOW/RED）：
    # 绝不碰 FAILED 额度暂停的卷，让 retry 正常续跑。
    message = "上次识读没有完成，请重新识读这道题。"
    for question in Question.objects.filter(
        paper__status=Paper.Status.READY, processing_mode="auto", state=Question.State.READING
    ).exclude(pk__in=ids):
        question.state = Question.State.YELLOW
        question.ocr_pending = False
        question.reread_requested = False
        if not question.error:
            question.error = message
        question.save(update_fields=["state", "ocr_pending", "reread_requested", "error", "updated_at"])
        released += 1

    # 清理 READY 卷上遗留的后台切范围提示旗标，避免前端无限轮询。
    for question in Question.objects.filter(paper__status=Paper.Status.READY).exclude(flags=[]).only("id", "flags"):
        if FLAG_SPLIT_RANGE_PENDING in (question.flags or []):
            flags = [flag for flag in (question.flags or []) if flag != FLAG_SPLIT_RANGE_PENDING]
            Question.objects.filter(pk=question.pk).update(flags=flags, updated_at=timezone.now())

    return released


def process_rereads(*, idle_papers_only: bool = False) -> int:
    """人工调整范围或点"重读"后的单题重读。

    ``idle_papers_only`` lets the worker's priority lane serve rereads for
    finished papers while a long book is still being processed, without ever
    touching a paper the main lane is working on.
    """
    count = 0
    papers = Paper.objects.filter(questions__reread_requested=True)
    if idle_papers_only:
        papers = papers.exclude(status__in=ACTIVE_PAPER_STATUSES)
    for paper in papers.distinct():
        if demo.is_demo(paper):
            continue
        run_revision = int((paper.processing_plan or {}).get("revision", 0))
        questions = list(paper.questions.filter(reread_requested=True))
        try:
            _read_questions_for_paper(paper, questions, revision=run_revision)
            _guard_router_missed_split(paper)
            split_ranges_handled = False
            try:
                split_ranges_handled = attach_mineru_split_regions(paper, None)
            except Exception:  # noqa: BLE001 - 重读正文已经成功，切范围失败只影响原图
                logger.exception("MinerU split range reread failed for paper %s", paper.pk)
            try:
                if not split_ranges_handled:
                    _followup_reread_parallel_figures(paper, questions, run_revision)
            except Exception:  # noqa: BLE001 - 补图失败不能拖垮已识读的文字题卡
                logger.exception("parallel figure reread followup failed for paper %s", paper.pk)
        except readers.ReaderQuotaExhausted as error:
            logger.warning("reread paused because the configured vision plan is exhausted")
            _set_if_plan_current(paper, run_revision, status=Paper.Status.FAILED, error=str(error)[:500])
            break
        except Exception:
            # 写结果那一步撞上锁时，这一批题会一直停在「正在识读」——
            # 放出来，老师点一下就能重试，不能让它们永远转圈。
            try:
                release_stuck_readings([question.pk for question in questions])
            except Exception:
                logger.exception("failed to release questions left in reading state")
            raise
        count += len(questions)
    return count
