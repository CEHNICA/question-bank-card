"""One automatic enlarged re-read for a doubtful card.

The normal read is a single pass.  When that pass, or MinerU's independent
witness, leaves a concrete textual doubt, this queue crops the card from the
original page at full resolution, enlarges it, and reads it once more with a
different model when one is configured.  The result is evidence: the first
reading is only replaced when the second reading and MinerU's printed text
agree, and even then the card still needs a person's approval.

Each exact range is checked at most once.  The fingerprint covers the range,
number and content revision, so a range edit, renumbering or explicit reread
makes an older job stale instead of letting it write onto different content.
"""

from __future__ import annotations

import hashlib
import json
import logging
import time
from datetime import timedelta

from django.db import close_old_connections, transaction
from django.db.models import F, Q
from django.utils import timezone

from . import demo, features, imaging, qtypes, readers, textnorm
from .models import DoubtRecheckJob, Paper, Question

logger = logging.getLogger("core")

TARGET_LONG_SIDE = 2200
MAX_UPSCALE = 4.0
PADDING = 6.0  # normalized page units; keeps superscripts and fraction bars
LEASE_SECONDS = 600
FLAG_RECHECK_DIFF = "放大复核与第一次识读不一致，请对照原卷确认"
FLAG_RECHECK_INCOMPLETE = "放大复核没有读出完整题面，请对照原卷确认"
_PAUSED_UNTIL = 0.0


def fingerprint(question: Question) -> str:
    """Bind a recheck to one exact range/version, not just the card id."""
    payload = {
        "id": question.pk,
        "revision": int(question.content_revision or 0),
        "number": question.number,
        "regions": question.regions or [],
        "start_source": question.start_source,
    }
    raw = json.dumps(payload, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


def _options_present(question: Question) -> bool:
    if any(str(value or "").strip() for value in (question.options or {}).values()):
        return True
    for figure in question.figures or []:
        slot = figure.get("slot") if isinstance(figure, dict) else None
        if isinstance(slot, str) and slot in "ABCDEFGH":
            return True
    return False


def text_doubt(question: Question) -> bool:
    """Whether another *text* read can plausibly settle the concrete doubt.

    Missing figures and wrong ranges are deliberately excluded: enlarging the
    crop would not create a figure or fix a cut line, and those cards already
    have their own review controls.
    """
    if not features.enabled("doubt_zoom_recheck"):
        return False
    if question.deleted_at is not None or question.approved or question.edited:
        return False
    if question.body_mode != "text" or question.processing_mode != "auto":
        return False
    if question.state in {Question.State.WAITING, Question.State.READING}:
        return False
    if question.reread_requested or question.ocr_pending:
        return False
    if not question.regions:
        return False
    if "已停止本机识读" in str(question.error or ""):
        # A person stopped this read on purpose; an automatic queue must not
        # immediately undo that gesture.
        return False
    if question.state == Question.State.RED or str(question.error or "").strip():
        return True
    read = question.read_a if isinstance(question.read_a, dict) else {}
    if read.get("error") or read.get("unreadable"):
        return True
    if not str(question.stem or "").strip():
        return True
    kind = str(question.question_type or "unknown")
    if kind in qtypes.CHOICE_TYPES and not _options_present(question):
        return True
    if not qtypes.decided(kind) and not qtypes.decided(qtypes.infer(kind, question.stem, question.options)):
        return True
    witness = question.read_c if isinstance(question.read_c, dict) else {}
    if witness.get("witness"):
        if witness.get("objections"):
            return True
        if witness.get("agrees") is False:
            return True
    flags = [str(flag) for flag in (question.flags or [])]
    if any(flag.startswith("AI 识读与 MinerU 原始文字有出入") for flag in flags):
        return True
    if any("没有读出来" in flag or "没能读出" in flag or "识别没有读出" in flag for flag in flags):
        return True
    return any("有看不清的字" in flag for flag in flags)


def _summary(
    status: str,
    *,
    engine: str = "",
    mode: str = "",
    differences: list[str] | None = None,
    witness: str = "",
    error: str = "",
) -> dict:
    return {
        "status": status,
        "engine": engine,
        "mode": mode,
        "differences": list(differences or []),
        "witness": witness,
        "error": error[:300],
        "checked_at": timezone.now().isoformat(),
    }


def _write_summary(question: Question, job: DoubtRecheckJob, summary: dict) -> None:
    current = (
        Question.objects.filter(pk=question.pk)
        .only("id", "content_revision", "number", "regions", "start_source")
        .first()
    )
    if current is None or fingerprint(current) != job.fingerprint:
        return
    stored = {**summary, "fingerprint": job.fingerprint}
    Question.objects.filter(pk=question.pk).update(doubt_recheck=stored, updated_at=timezone.now())


def enqueue_if_needed(question: Question, *, source: str = "read") -> DoubtRecheckJob | None:
    """Queue one recheck for a doubtful ordinary card.

    Split-family cards are only queued after ``_set_split_range`` has narrowed
    their range: before that, their crop is the whole multi-question
    screenshot and a "second reading" would read the neighbours too.
    """
    if not features.enabled("doubt_zoom_recheck"):
        return None
    if demo.is_demo(question.paper):
        return None
    if question.start_source == "split" and source != "split_range":
        return None
    if question.start_source == "single_image" and source != "split_range":
        if Question.objects.filter(paper_id=question.paper_id, start_source="split", deleted_at__isnull=True).exists():
            return None
    if not text_doubt(question):
        return None
    fp = fingerprint(question)
    try:
        job, created = DoubtRecheckJob.objects.get_or_create(
            question_id=question.pk,
            fingerprint=fp,
            defaults={
                "paper_id": question.paper_id,
                "content_revision": question.content_revision,
                "status": DoubtRecheckJob.Status.QUEUED,
            },
        )
    except Exception:  # noqa: BLE001 - a queue hiccup must not fail the read
        logger.exception("could not queue a doubt recheck for question %s", question.pk)
        return None
    if created:
        _write_summary(question, job, _summary("queued"))
    return job


def latest_json(question: Question) -> dict:
    """The current recheck summary, or an empty object after content changed."""
    stored = question.doubt_recheck if isinstance(question.doubt_recheck, dict) else {}
    if not stored or stored.get("fingerprint") != fingerprint(question):
        return {}
    return stored


def pending() -> bool:
    if not features.enabled("doubt_zoom_recheck"):
        return False
    if time.monotonic() < _PAUSED_UNTIL:
        return False
    now = timezone.now()
    expire_stale(now)
    return DoubtRecheckJob.objects.filter(
        Q(status=DoubtRecheckJob.Status.QUEUED) | Q(status=DoubtRecheckJob.Status.RUNNING, leased_until__lte=now)
    ).exists()


def expire_stale(now=None) -> int:
    """Return abandoned running jobs to the queue; never retry a failed read."""
    now = now or timezone.now()
    changed = 0
    with transaction.atomic():
        for job in DoubtRecheckJob.objects.filter(
            status=DoubtRecheckJob.Status.RUNNING, leased_until__lte=now
        ).select_for_update():
            if job.attempts < job.max_attempts:
                job.status = DoubtRecheckJob.Status.QUEUED
                job.error = "上一次复核被中断，自动再试一次"
                changed += 1
            else:
                job.status = DoubtRecheckJob.Status.FAILED
                job.error = job.error or "放大复核超时，请对照原卷确认"
                _write_summary(
                    job.question, job, _summary("failed", error=job.error, witness=_witness_state(job.question))
                )
                changed += 1
            job.leased_until = None
            job.save(update_fields=["status", "leased_until", "error", "updated_at"])
    return changed


def _claim_next(*, idle_papers_only: bool = False) -> DoubtRecheckJob | None:
    now = timezone.now()
    with transaction.atomic():
        expire_stale(now)
        query = DoubtRecheckJob.objects.select_for_update().filter(status=DoubtRecheckJob.Status.QUEUED)
        if idle_papers_only:
            query = query.exclude(
                paper__status__in=(
                    Paper.Status.QUEUED,
                    Paper.Status.PARSING,
                    Paper.Status.SEGMENTING,
                    Paper.Status.READING,
                )
            )
        job = query.order_by("created_at", "id").first()
        if job is None:
            return None
        # SQLite ignores SELECT ... FOR UPDATE.  The conditional update is
        # what prevents two worker lanes from reading the same card twice.
        claimed = DoubtRecheckJob.objects.filter(pk=job.pk, status=DoubtRecheckJob.Status.QUEUED).update(
            status=DoubtRecheckJob.Status.RUNNING,
            attempts=F("attempts") + 1,
            leased_until=now + timedelta(seconds=LEASE_SECONDS),
            updated_at=now,
        )
        if not claimed:
            return None
        job.refresh_from_db()
        question = (
            Question.objects.filter(pk=job.question_id)
            .only("id", "content_revision", "number", "regions", "start_source")
            .first()
        )
        if question is not None:
            _write_summary(question, job, _summary("running"))
        return job


def process_pending(*, limit: int = 1, idle_papers_only: bool = False) -> int:
    """Run queued rechecks.  Safe to call from more than one worker lane."""
    handled = 0
    while handled < limit:
        close_old_connections()
        job = _claim_next(idle_papers_only=idle_papers_only)
        if job is None:
            break
        try:
            _run(job)
        except readers.ReaderQuotaExhausted as error:
            _retry_later(job, f"识读额度用尽，稍后自动重试：{error}", 900)
        except readers.ReaderRequestStopped:
            _finish_cancelled(job, "识读已停止，放大复核没有完成")
        except readers.ReaderUnavailable as error:
            _retry_later(job, f"读题服务暂时不可用，稍后自动重试：{error}", 120)
        except readers.ReaderError as error:
            _finish_failed(job, f"放大复核失败：{error}")
        except Exception as error:  # noqa: BLE001 - one card must not stop the lane
            logger.exception("doubt recheck failed for question %s", job.question_id)
            _finish_failed(job, f"放大复核失败：{type(error).__name__}")
        handled += 1
    return handled


def _owns(job: DoubtRecheckJob) -> bool:
    """Whether this worker still holds the current attempt, not a requeued one."""
    return DoubtRecheckJob.objects.filter(
        pk=job.pk, status=DoubtRecheckJob.Status.RUNNING, attempts=job.attempts
    ).exists()


def _retry_later(job: DoubtRecheckJob, error: str, seconds: float) -> None:
    """Hold the whole queue briefly instead of failing every remaining card."""
    global _PAUSED_UNTIL
    if not _owns(job):
        return
    _PAUSED_UNTIL = max(_PAUSED_UNTIL, time.monotonic() + seconds)
    message = str(error)[:300]
    if job.attempts >= job.max_attempts:
        _finish_failed(job, message)
        return
    DoubtRecheckJob.objects.filter(pk=job.pk, status=DoubtRecheckJob.Status.RUNNING, attempts=job.attempts).update(
        status=DoubtRecheckJob.Status.QUEUED, leased_until=None, error=message, updated_at=timezone.now()
    )
    question = job.question
    _write_summary(question, job, _summary("queued", error=message, witness=_witness_state(question)))


def _finish_failed(job: DoubtRecheckJob, error: str) -> None:
    if not _owns(job):
        return
    job.status = DoubtRecheckJob.Status.FAILED
    job.error = str(error)[:300]
    job.leased_until = None
    job.save(update_fields=["status", "error", "leased_until", "updated_at"])
    question = job.question
    _write_summary(question, job, _summary("failed", error=job.error, witness=_witness_state(question)))


def _finish_cancelled(job: DoubtRecheckJob, reason: str) -> None:
    if not _owns(job):
        return
    job.status = DoubtRecheckJob.Status.CANCELLED
    job.error = str(reason)[:300]
    job.leased_until = None
    job.save(update_fields=["status", "error", "leased_until", "updated_at"])
    question = job.question
    _write_summary(question, job, _summary("cancelled", error=job.error, witness=_witness_state(question)))


def _witness_state(question: Question) -> str:
    witness = question.read_c if isinstance(question.read_c, dict) else {}
    if not witness.get("witness"):
        return "missing"
    if witness.get("objections") or witness.get("agrees") is False:
        return "diff"
    if witness.get("agrees") is True:
        return "agree"
    return "unknown"


def _padded_regions(regions: list[dict]) -> list[dict]:
    padded = []
    for region in regions:
        bbox = region.get("bbox")
        if not isinstance(bbox, list) or len(bbox) != 4:
            continue
        padded.append(
            {
                **region,
                "bbox": [
                    max(0.0, float(bbox[0]) - PADDING),
                    max(0.0, float(bbox[1]) - PADDING),
                    min(1000.0, float(bbox[2]) + PADDING),
                    min(1000.0, float(bbox[3]) + PADDING),
                ],
            }
        )
    return padded


def _upscale_for_recheck(image, *, target: int = TARGET_LONG_SIDE):
    from PIL import Image

    long_side = max(image.size)
    if long_side <= 0:
        return image
    scale = target / long_side
    if scale <= 1:
        return image
    scale = min(scale, MAX_UPSCALE)
    size = (max(1, round(image.width * scale)), max(1, round(image.height * scale)))
    return image.resize(size, Image.Resampling.LANCZOS).convert("RGB")


def _reading_for_storage(reading: dict) -> dict:
    return {
        key: reading.get(key)
        for key in ("engine", "stem", "options", "option_count", "type", "raw", "unreadable", "error")
        if key in reading
    } | {"recheck": True}


def _differences(first: dict, second: dict) -> list[str]:
    found = []
    if textnorm.canon(first.get("stem", "")) != textnorm.canon(second.get("stem", "")):
        found.append("题干")
    keys = set(first.get("options") or {}) | set(second.get("options") or {})
    for key in sorted(keys):
        left = textnorm.canon((first.get("options") or {}).get(key, ""))
        right = textnorm.canon((second.get("options") or {}).get(key, ""))
        if left != right:
            found.append(f"选项 {key}")
    if (
        qtypes.decided(first.get("type"))
        and qtypes.decided(second.get("type"))
        and first.get("type") != second.get("type")
    ):
        found.append("题型")
    return found


def _clean_flags(question: Question) -> list[str]:
    cleaned = []
    for flag in question.flags or []:
        text = str(flag)
        if text.startswith("AI 识读与 MinerU 原始文字有出入"):
            continue
        if text in {FLAG_RECHECK_DIFF, FLAG_RECHECK_INCOMPLETE}:
            continue
        if (
            "没有读出来" in text
            or "没能读出" in text
            or "识别没有读出" in text
            or "有看不清的字" in text
            or "只有一次识读" in text
        ):
            continue
        cleaned.append(flag)
    return cleaned


def _choose_engine() -> tuple[readers.Engine | None, str]:
    primary = readers.primary_engine()
    if primary is None:
        return None, ""
    candidates = [readers.checker_engine(), readers.strong_engine()]
    for engine in candidates:
        if engine is not None and (engine.provider, engine.model) != (primary.provider, primary.model):
            return engine, "cross_model"
    return primary, "same_model"


def _run(job: DoubtRecheckJob) -> None:
    if not features.enabled("doubt_zoom_recheck"):
        _finish_cancelled(job, "存疑卡自动复核已关闭")
        return
    question = Question.objects.select_related("paper").filter(pk=job.question_id, deleted_at__isnull=True).first()
    if question is None:
        _finish_cancelled(job, "题目已被删除")
        return
    if (
        question.content_revision != job.content_revision
        or fingerprint(question) != job.fingerprint
        or question.approved
        or question.edited
        or question.body_mode != "text"
        or question.processing_mode != "auto"
    ):
        _finish_cancelled(job, "题目或范围已经变化，这次复核结果不再适用")
        return
    engine, mode = _choose_engine()
    if engine is None:
        _finish_failed(job, "没有可用的读题服务")
        return
    from .pipeline import PageStore

    store = PageStore(question.paper)
    image, _ = imaging.stack_regions(_padded_regions(question.regions), store.load)
    enlarged = _upscale_for_recheck(image)
    url = imaging.jpeg_data_url(enlarged, long_side=TARGET_LONG_SIDE, quality=90)

    def cancel() -> bool:
        return (
            not _owns(job)
            or not Question.objects.filter(pk=question.pk, content_revision=job.content_revision).exists()
        )

    with readers.cancellable_request(cancel):
        second = readers.recheck_question(engine, url, question.number)

    if not _owns(job):
        return
    fresh = Question.objects.filter(pk=question.pk).first()
    if fresh is None or fingerprint(fresh) != job.fingerprint or fresh.content_revision != job.content_revision:
        _finish_cancelled(job, "复核期间题目或范围已经变化，结果未写入")
        return
    question = fresh
    first = {"stem": question.stem, "options": question.options or {}, "type": question.question_type}
    witness = ""
    witness_record = question.read_c if isinstance(question.read_c, dict) else {}
    if witness_record.get("witness"):
        witness = str(witness_record.get("witness") or "")
    first_agrees = bool(witness) and textnorm.witness_agrees(first, witness)
    second_agrees = bool(witness) and textnorm.witness_agrees(second, witness)
    differences = _differences(first, second)
    incomplete = not str(second.get("stem") or "").strip() or bool(second.get("unreadable"))

    if incomplete:
        _mark_incomplete(question, job, second, engine.label, mode, differences)
        return
    if not differences:
        _mark_confirmed(question, job, second, engine.label, mode, witness, first_agrees)
        return
    if second_agrees and not first_agrees:
        _mark_corrected(question, job, second, engine.label, mode, witness, differences)
        return
    if first_agrees:
        _mark_confirmed(question, job, second, engine.label, mode, witness, first_agrees)
        return
    _mark_diff(question, job, second, engine.label, mode, witness, differences)


def _store_second(question: Question, second: dict, engine: str, mode: str) -> dict:
    record = _reading_for_storage(second) | {"engine": engine, "mode": mode}
    Question.objects.filter(pk=question.pk).update(read_b=record, updated_at=timezone.now())
    question.read_b = record
    return record


def _witness_after(question: Question, reading: dict, witness: str) -> dict:
    record = dict(question.read_c or {})
    if not witness:
        return record
    objections = textnorm.witness_objections(reading, witness)
    record.update({"engine": "MinerU", "witness": witness[:4000], "unverified": True})
    if objections:
        record["objections"] = objections
        record["agrees"] = False
    else:
        record.pop("objections", None)
        record["agrees"] = True
    return record


def _mark_confirmed(
    question: Question, job: DoubtRecheckJob, second: dict, engine: str, mode: str, witness: str, first_agrees: bool
) -> None:
    from . import pipeline

    flags = [flag for flag in (question.flags or []) if flag not in {FLAG_RECHECK_DIFF, FLAG_RECHECK_INCOMPLETE}]
    try:
        pipeline._apply_reading_fields(
            question, {"flags": flags, "state": Question.State.YELLOW if flags else Question.State.GREEN, "error": ""}
        )
        question.refresh_from_db()
    except Exception:  # noqa: BLE001 - evidence still counts if state cleanup fails
        logger.exception("could not clear the read error after a confirmed recheck for question %s", question.pk)
    _store_second(question, second, engine, mode)
    updates = {}
    if witness and first_agrees:
        read_c = _witness_after(question, {"stem": question.stem, "options": question.options or {}}, witness)
        updates["read_c"] = read_c
        question.read_c = read_c
    summary = _summary("confirmed", engine=engine, mode=mode, witness=_witness_state(question))
    _finish_done(job, summary, updates)


def _mark_corrected(
    question: Question, job: DoubtRecheckJob, second: dict, engine: str, mode: str, witness: str, differences: list[str]
) -> None:
    from . import pipeline

    flags = _clean_flags(question)
    fields = {
        "stem": str(second.get("stem") or ""),
        "options": dict(second.get("options") or {}),
        "text_source": "majority",
        "flags": flags,
        "state": Question.State.YELLOW if flags else Question.State.GREEN,
        "error": "",
    }
    if not question.type_locked and qtypes.decided(str(second.get("type") or "")):
        fields["question_type"] = str(second.get("type"))
    try:
        pipeline._apply_reading_fields(question, fields)
    except Exception as error:  # noqa: BLE001 - keep the first reading if writeback fails
        logger.exception("could not write the corrected doubt recheck for question %s", question.pk)
        _finish_failed(job, f"复核结果无法写回：{type(error).__name__}")
        return
    question.refresh_from_db()
    if not textnorm.same_reading(
        {"stem": fields["stem"], "options": fields["options"]},
        {"stem": question.stem, "options": question.options or {}},
    ):
        _mark_diff(question, job, second, engine, mode, witness, differences)
        return
    _store_second(question, second, engine, mode)
    read_c = _witness_after(question, {"stem": question.stem, "options": question.options or {}}, witness)
    if read_c != (question.read_c or {}):
        Question.objects.filter(pk=question.pk).update(read_c=read_c, updated_at=timezone.now())
        question.read_c = read_c
    summary = _summary("corrected", engine=engine, mode=mode, differences=differences, witness=_witness_state(question))
    _finish_done(job, summary, {})


def _mark_diff(
    question: Question, job: DoubtRecheckJob, second: dict, engine: str, mode: str, witness: str, differences: list[str]
) -> None:
    _store_second(question, second, engine, mode)
    flags = [flag for flag in (question.flags or []) if flag != FLAG_RECHECK_DIFF]
    flags.append(FLAG_RECHECK_DIFF)
    Question.objects.filter(pk=question.pk).update(flags=flags, state=Question.State.YELLOW, updated_at=timezone.now())
    question.flags = flags
    question.state = Question.State.YELLOW
    summary = _summary("diff", engine=engine, mode=mode, differences=differences, witness=_witness_state(question))
    _finish_done(job, summary, {})


def _mark_incomplete(
    question: Question, job: DoubtRecheckJob, second: dict, engine: str, mode: str, differences: list[str]
) -> None:
    second = {**second, "error": "放大复核没有读出完整题面"}
    _store_second(question, second, engine, mode)
    flags = [flag for flag in (question.flags or []) if flag != FLAG_RECHECK_INCOMPLETE]
    flags.append(FLAG_RECHECK_INCOMPLETE)
    Question.objects.filter(pk=question.pk).update(flags=flags, state=Question.State.YELLOW, updated_at=timezone.now())
    question.flags = flags
    question.state = Question.State.YELLOW
    summary = _summary(
        "incomplete", engine=engine, mode=mode, differences=differences, witness=_witness_state(question)
    )
    _finish_done(job, summary, {})


def _finish_done(job: DoubtRecheckJob, summary: dict, updates: dict) -> None:
    if not _owns(job):
        return
    job.status = DoubtRecheckJob.Status.DONE
    job.result = summary
    job.leased_until = None
    job.error = ""
    job.save(update_fields=["status", "result", "leased_until", "error", "updated_at"])
    question = job.question
    if updates:
        Question.objects.filter(pk=question.pk).update(**updates, updated_at=timezone.now())
    _write_summary(question, job, {**summary, "fingerprint": job.fingerprint})


def reset_job(job_id) -> None:
    """Test/repair helper: put one job back into the queue without a new row."""
    DoubtRecheckJob.objects.filter(pk=job_id).update(
        status=DoubtRecheckJob.Status.QUEUED, attempts=0, leased_until=None, error="", updated_at=timezone.now()
    )
