"""Persistent per-question background queue for figure filtering and MinerU followup."""

from __future__ import annotations

import hashlib
import json
import logging
import os
import shutil
import threading
from contextlib import contextmanager
from datetime import timedelta

from django.db import transaction
from django.db.models import F, Q
from django.utils import timezone

from .models import FigureJob, Paper, PublishedQuestion, Question

logger = logging.getLogger("core")

ACTIVE_STATUSES = (FigureJob.Status.QUEUED, FigureJob.Status.RUNNING)
LEASE_SECONDS = 180
RETRY_BACKOFF_SECONDS = (5, 20, 60)

_STATE_LOCK = threading.Lock()
_WORKER_LANE_RUNNING = False
_ASYNC_OVERRIDE: bool | None = None


def set_worker_lane_running(active: bool) -> None:
    global _WORKER_LANE_RUNNING
    with _STATE_LOCK:
        _WORKER_LANE_RUNNING = bool(active)


@contextmanager
def async_mode(enabled: bool):
    """Test helper to force async FigureJob deferral on/off without spawning worker threads."""
    global _ASYNC_OVERRIDE
    with _STATE_LOCK:
        previous = _ASYNC_OVERRIDE
        _ASYNC_OVERRIDE = bool(enabled)
    try:
        yield
    finally:
        with _STATE_LOCK:
            _ASYNC_OVERRIDE = previous


def should_defer_inline() -> bool:
    """Whether inline card reads defer figure ink filtering to the persistent FigureJob lane."""
    env = os.environ.get("QB_ASYNC_FIGURE_JOBS")
    if env == "0":
        return False
    if env == "1":
        return True
    with _STATE_LOCK:
        if _ASYNC_OVERRIDE is not None:
            return _ASYNC_OVERRIDE
        return _WORKER_LANE_RUNNING


def _invalidate_cache(paper_id) -> None:
    if paper_id is None:
        return
    try:
        from .views import invalidate_paper_detail_cache

        invalidate_paper_detail_cache(paper_id)
    except Exception:  # noqa: BLE001
        pass


def regions_hash(regions: list | None) -> str:
    canonical = json.dumps(regions or [], ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def has_active_job(question_id: int | None) -> bool:
    if question_id is None:
        return False
    return FigureJob.objects.filter(question_id=question_id, status__in=ACTIVE_STATUSES).exists()


def active_question_ids(paper_id) -> set[int]:
    if paper_id is None:
        return set()
    return set(
        FigureJob.objects.filter(paper_id=paper_id, status__in=ACTIVE_STATUSES).values_list("question_id", flat=True)
    )


def latest_jobs_for_paper(paper_id) -> dict[int, FigureJob]:
    """Return one representative FigureJob per question (active preferred, else most recent failed)."""
    if paper_id is None:
        return {}
    selected: dict[int, FigureJob] = {}
    for job in FigureJob.objects.filter(
        paper_id=paper_id, status__in=(*ACTIVE_STATUSES, FigureJob.Status.FAILED)
    ).order_by("-created_at", "-id"):
        existing = selected.get(job.question_id)
        if existing is None or (job.status in ACTIVE_STATUSES and existing.status not in ACTIVE_STATUSES):
            selected[job.question_id] = job
    return selected


def latest_job_for_question(question_id: int | None) -> FigureJob | None:
    if question_id is None:
        return None
    active = (
        FigureJob.objects.filter(question_id=question_id, status__in=ACTIVE_STATUSES)
        .order_by("-created_at", "-id")
        .first()
    )
    if active is not None:
        return active
    return (
        FigureJob.objects.filter(question_id=question_id, status=FigureJob.Status.FAILED)
        .order_by("-created_at", "-id")
        .first()
    )


def job_summary(job: FigureJob | None) -> dict | None:
    if job is None:
        return None
    return {
        "id": str(job.id),
        "kind": job.kind,
        "status": job.status,
        "attempts": job.attempts,
        "max_attempts": job.max_attempts,
        "error": job.error or "",
        "updated_at": job.updated_at.isoformat() if job.updated_at else "",
    }


def enqueue(
    question: Question,
    *,
    kind: str,
    paper_revision: int | None = None,
    mineru_authorized: bool = False,
    vision_authorized: bool = False,
    payload: dict | None = None,
) -> FigureJob:
    """Create or replace the active FigureJob for ``question``."""
    with transaction.atomic():
        if paper_revision is None:
            plan = question.paper.processing_plan or {}
            paper_revision = int(plan.get("revision", 0))
        FigureJob.objects.filter(question_id=question.pk, status__in=ACTIVE_STATUSES).update(
            status=FigureJob.Status.CANCELLED, leased_until=None, updated_at=timezone.now()
        )
        job = FigureJob.objects.create(
            paper_id=question.paper_id,
            question_id=question.pk,
            kind=kind,
            status=FigureJob.Status.QUEUED,
            paper_revision=int(paper_revision),
            expected_regions_hash=regions_hash(question.regions),
            mineru_authorized=bool(mineru_authorized),
            vision_authorized=bool(vision_authorized),
            payload=dict(payload or {}),
        )
    _invalidate_cache(question.paper_id)
    return job


def _clear_pending_flag(question_id: int) -> None:
    from .pipeline import FLAG_PARALLEL_FIGURE_PENDING

    question = Question.all_objects.filter(pk=question_id).first()
    if question is None:
        return
    flags = [flag for flag in (question.flags or []) if flag != FLAG_PARALLEL_FIGURE_PENDING]
    changed = flags != (question.flags or [])
    updates: dict = {}
    if changed:
        updates["flags"] = flags
    review = question.figure_review if isinstance(question.figure_review, dict) else {}
    if review.get("source") == "automatic" and "figure_job_pending" in (review.get("signals") or []):
        updates["figure_review"] = {}
    if updates:
        updates["updated_at"] = timezone.now()
        Question.all_objects.filter(pk=question_id).update(**updates)


def cancel_for_question(question_id: int, *, reason: str = "") -> int:
    with transaction.atomic():
        now = timezone.now()
        qs = FigureJob.objects.filter(question_id=question_id, status__in=ACTIVE_STATUSES)
        paper_ids = list(qs.values_list("paper_id", flat=True))
        updates = {"status": FigureJob.Status.CANCELLED, "leased_until": None, "updated_at": now}
        if reason:
            updates["error"] = reason[:300]
        count = qs.update(**updates)
        _clear_pending_flag(question_id)
    for pid in set(paper_ids):
        _invalidate_cache(pid)
    return count


def cancel_for_paper(paper_id, *, reason: str = "") -> int:
    from .pipeline import FLAG_PARALLEL_FIGURE_PENDING

    with transaction.atomic():
        now = timezone.now()
        qs = FigureJob.objects.filter(paper_id=paper_id, status__in=ACTIVE_STATUSES)
        qids = list(qs.values_list("question_id", flat=True))
        updates = {"status": FigureJob.Status.CANCELLED, "leased_until": None, "updated_at": now}
        if reason:
            updates["error"] = reason[:300]
        count = qs.update(**updates)
        for qid in set(qids):
            question = Question.all_objects.filter(pk=qid).first()
            if question and FLAG_PARALLEL_FIGURE_PENDING in (question.flags or []):
                flags = [flag for flag in (question.flags or []) if flag != FLAG_PARALLEL_FIGURE_PENDING]
                Question.all_objects.filter(pk=qid).update(flags=flags, updated_at=now)
    if count:
        _invalidate_cache(paper_id)
    return count


def retry_question(question: Question) -> FigureJob:
    """Retry the most recent FigureJob for ``question`` without escalating cloud permissions."""
    from .figure_policy import CONFIRMED_NO_FIGURE, stored_or_derived_review

    if has_active_job(question.pk):
        raise ValueError("这道题已有后台配图任务在进行中")
    if question.approved or question.publications.filter(status=PublishedQuestion.Status.PUBLISHED).exists():
        raise ValueError("已通过或已入库的题目不能重跑后台配图任务")
    if any(isinstance(f, dict) and f.get("source") == "manual" for f in (question.figures or [])):
        raise ValueError("这道题已手动设置配图，无需重试后台任务")
    if stored_or_derived_review(question).get("status") == CONFIRMED_NO_FIGURE:
        raise ValueError("这道题已确认无图，无需重试后台任务")

    previous = FigureJob.objects.filter(question_id=question.pk).order_by("-created_at", "-id").first()
    plan = question.paper.processing_plan or {}
    revision = int(plan.get("revision", 0))
    if previous is not None:
        return enqueue(
            question,
            kind=previous.kind,
            paper_revision=revision,
            mineru_authorized=bool(previous.mineru_authorized),
            vision_authorized=bool(previous.vision_authorized),
            payload=dict(previous.payload or {}),
        )
    if question.figure_candidates:
        return enqueue(
            question,
            kind=str(FigureJob.Kind.CLASSIFY_BIND),
            paper_revision=revision,
            mineru_authorized=False,
            vision_authorized=bool(plan.get("cloud_authorized")),
            payload={},
        )
    raise ValueError("这道题没有可重试的配图任务")


def recover_interrupted() -> int:
    """Reset or fail RUNNING FigureJobs left over from an unexpected worker crash."""
    recovered = 0
    for job in FigureJob.objects.filter(status=FigureJob.Status.RUNNING):
        if job.attempts < job.max_attempts:
            job.status = FigureJob.Status.QUEUED
            job.leased_until = None
            job.next_retry_at = None
            job.save(update_fields=["status", "leased_until", "next_retry_at", "updated_at"])
        else:
            job.status = FigureJob.Status.FAILED
            job.leased_until = None
            if not job.error:
                job.error = "上次配图处理中断，请点击重试或手动框图"
            job.save(update_fields=["status", "leased_until", "error", "updated_at"])
            _clear_pending_flag(job.question_id)
        _invalidate_cache(job.paper_id)
        recovered += 1
    return recovered


def pending() -> bool:
    now = timezone.now()
    return FigureJob.objects.filter(
        Q(status=FigureJob.Status.QUEUED) & (Q(next_retry_at__isnull=True) | Q(next_retry_at__lte=now))
        | Q(status=FigureJob.Status.RUNNING, leased_until__lte=now)
    ).exists()


def claim_next() -> FigureJob | None:
    now = timezone.now()
    with transaction.atomic():
        # First reclaim expired leases.
        for expired in FigureJob.objects.select_for_update().filter(
            status=FigureJob.Status.RUNNING, leased_until__lte=now
        ):
            if expired.attempts < expired.max_attempts:
                expired.status = FigureJob.Status.QUEUED
                expired.leased_until = None
                expired.save(update_fields=["status", "leased_until", "updated_at"])
            else:
                expired.status = FigureJob.Status.FAILED
                expired.leased_until = None
                expired.error = expired.error or "后台配图处理超时，请点击重试或手动框图"
                expired.save(update_fields=["status", "leased_until", "error", "updated_at"])
                _invalidate_cache(expired.paper_id)

        job = (
            FigureJob.objects.select_for_update()
            .filter(status=FigureJob.Status.QUEUED)
            .filter(Q(next_retry_at__isnull=True) | Q(next_retry_at__lte=now))
            .order_by("created_at", "id")
            .first()
        )
        if job is None:
            return None
        job.status = FigureJob.Status.RUNNING
        job.attempts = F("attempts") + 1
        job.leased_until = now + timedelta(seconds=LEASE_SECONDS)
        job.next_retry_at = None
        job.save(update_fields=["status", "attempts", "leased_until", "next_retry_at", "updated_at"])
        job.refresh_from_db()
        return job


def _stale_reason(question: Question | None, paper: Paper | None, job: FigureJob) -> str:
    from .figure_policy import CONFIRMED_NO_FIGURE

    if question is None or question.deleted_at is not None or paper is None:
        return "题目已删除"
    if int((paper.processing_plan or {}).get("revision", 0)) != job.paper_revision:
        return "试卷处理任务已重新开始"
    if job.kind == FigureJob.Kind.MINERU_FOLLOWUP and (paper.processing_plan or {}).get("mode") in {"manual", "native"}:
        return "试卷已切换为手工模式"
    if regions_hash(question.regions) != job.expected_regions_hash:
        return "题目范围已修改"
    if question.approved or question.publications.filter(status=PublishedQuestion.Status.PUBLISHED).exists():
        return "题目已通过审核或已入库"
    if any(isinstance(f, dict) and f.get("source") == "manual" for f in (question.figures or [])):
        return "题目已有人工设置配图"
    stored_review = question.figure_review if isinstance(question.figure_review, dict) else {}
    if stored_review.get("source") == "human" and stored_review.get("status") == CONFIRMED_NO_FIGURE:
        return "题目已确认无图"
    return ""


def _finish_cancelled(job: FigureJob, reason: str) -> str:
    with transaction.atomic():
        locked = FigureJob.objects.select_for_update().filter(pk=job.pk).first()
        if locked and locked.status in ACTIVE_STATUSES:
            locked.status = FigureJob.Status.CANCELLED
            locked.leased_until = None
            if reason:
                locked.error = reason[:300]
            locked.save(update_fields=["status", "leased_until", "error", "updated_at"])
        _clear_pending_flag(job.question_id)
    _invalidate_cache(job.paper_id)
    return str(FigureJob.Status.CANCELLED)


def _handle_failure(job: FigureJob, error: Exception) -> str:
    from . import readers

    now = timezone.now()
    if isinstance(error, readers.ReaderQuotaExhausted):
        msg = "看图模型额度已用尽，配好额度后可点击重试或手动框图"
        with transaction.atomic():
            FigureJob.objects.filter(pk=job.pk).update(
                status=FigureJob.Status.FAILED, leased_until=None, error=msg, updated_at=now
            )
            # 同一份试卷其余排队的同类任务一起暂停失败，不再重复消耗配额。
            FigureJob.objects.filter(
                paper_id=job.paper_id, kind=FigureJob.Kind.CLASSIFY_BIND, status=FigureJob.Status.QUEUED
            ).update(status=FigureJob.Status.FAILED, leased_until=None, error=msg, updated_at=now)
            _clear_pending_flag(job.question_id)
        _invalidate_cache(job.paper_id)
        return str(FigureJob.Status.FAILED)

    detail = (str(error).strip() or type(error).__name__)[:240]
    with transaction.atomic():
        locked = FigureJob.objects.select_for_update().filter(pk=job.pk).first()
        if locked is None or locked.status not in ACTIVE_STATUSES:
            return str(FigureJob.Status.CANCELLED)
        if locked.attempts < locked.max_attempts:
            delay = RETRY_BACKOFF_SECONDS[min(max(locked.attempts - 1, 0), len(RETRY_BACKOFF_SECONDS) - 1)]
            locked.status = FigureJob.Status.QUEUED
            locked.leased_until = None
            locked.next_retry_at = now + timedelta(seconds=delay)
            locked.error = detail
            locked.save(update_fields=["status", "leased_until", "next_retry_at", "error", "updated_at"])
            _invalidate_cache(job.paper_id)
            return str(FigureJob.Status.QUEUED)
        locked.status = FigureJob.Status.FAILED
        locked.leased_until = None
        locked.error = detail
        locked.save(update_fields=["status", "leased_until", "error", "updated_at"])
        _clear_pending_flag(job.question_id)
    _invalidate_cache(job.paper_id)
    return str(FigureJob.Status.FAILED)


def _maybe_reconcile_paper(paper_id, revision: int) -> None:
    """Run paper-level cross-question figure reconciliation once the paper's last active job finishes."""
    from . import pipeline

    if FigureJob.objects.filter(paper_id=paper_id, status__in=ACTIVE_STATUSES).exists():
        return
    paper = Paper.objects.filter(pk=paper_id).first()
    if paper is None or paper.status != Paper.Status.READY:
        return
    if int((paper.processing_plan or {}).get("revision", 0)) != revision:
        return
    pipeline._write_reading_result(lambda: pipeline.distribute_figure_rows(paper))
    pipeline._write_reading_result(lambda: pipeline.audit_figure_claims(paper, revision=revision))
    if pipeline.verify_geometric_figures(paper, revision=revision):
        pipeline._write_reading_result(lambda: pipeline.audit_figure_claims(paper, revision=revision))
    pipeline._write_reading_result(lambda: pipeline.reconcile_geometric_figure_flags(paper))
    _invalidate_cache(paper_id)


def _run_classify_bind(job: FigureJob) -> str:
    from . import figure_policy, pipeline

    question = Question.all_objects.select_related("paper").filter(pk=job.question_id).first()
    paper = question.paper if question else None
    if question is None or paper is None:
        return _finish_cancelled(job, "题目已删除")
    if stale := _stale_reason(question, paper, job):
        return _finish_cancelled(job, stale)

    result = pipeline.compute_deferred_figure_binding(
        question, vision_authorized=bool(job.vision_authorized), payload=dict(job.payload or {})
    )

    foreign_entries = list(result.get("foreign_figures") or [])
    if foreign_entries:
        try:
            pipeline._write_reading_result(lambda: pipeline.assign_foreign_figures(paper, foreign_entries))
        except Exception:  # noqa: BLE001
            logger.exception("deferred foreign figure assign failed for job %s", job.pk)

    with transaction.atomic():
        locked_paper = Paper.objects.select_for_update().filter(pk=job.paper_id).first()
        locked_q = Question.all_objects.select_for_update().filter(pk=job.question_id).first()
        locked_job = FigureJob.objects.select_for_update().filter(pk=job.pk).first()
        if locked_job is None or locked_job.status not in ACTIVE_STATUSES:
            return str(FigureJob.Status.CANCELLED)
        if locked_q is None or locked_paper is None:
            return _finish_cancelled(job, "题目已删除")
        if stale := _stale_reason(locked_q, locked_paper, locked_job):
            locked_job.status = FigureJob.Status.CANCELLED
            locked_job.leased_until = None
            locked_job.error = stale[:300]
            locked_job.save(update_fields=["status", "leased_until", "error", "updated_at"])
            _clear_pending_flag(job.question_id)
            _invalidate_cache(job.paper_id)
            return str(FigureJob.Status.CANCELLED)

        # Keep teacher text/type edits 100% untouched; update only figure fields & derived figure flags.
        transient_ink_flags = {
            figure_policy.FLAG_AUTO_EXCLUDED_HANDWRITTEN,
            figure_policy.FLAG_DOUBTFUL_FIGURE,
            figure_policy.FLAG_UNCERTAIN_FIGURE_INK,
            figure_policy.FLAG_OPTION_ASSIGNMENT_CONFLICT,
            figure_policy.FLAG_FIGURE_CUT_BY_RANGE,
            pipeline.FLAG_PARALLEL_FIGURE_PENDING,
        }
        non_figure_flags = [
            flag
            for flag in (locked_q.flags or [])
            if not figure_policy.figure_flag(flag) and flag not in transient_ink_flags
        ]
        merged_flags = list(non_figure_flags)
        for flag in result.get("figure_flags") or []:
            if flag not in merged_flags:
                merged_flags.append(flag)

        locked_q.figures = list(result.get("figures") or [])
        locked_q.figure_review = dict(result.get("figure_review") or {})
        locked_q.flags = merged_flags
        if locked_q.state in {Question.State.GREEN, Question.State.YELLOW}:
            locked_q.state = Question.State.YELLOW if merged_flags else Question.State.GREEN
        locked_q.save(update_fields=["figures", "figure_review", "flags", "state", "updated_at"])

        locked_job.status = FigureJob.Status.DONE
        locked_job.leased_until = None
        locked_job.error = ""
        locked_job.save(update_fields=["status", "leased_until", "error", "updated_at"])

    _maybe_reconcile_paper(job.paper_id, job.paper_revision)
    _invalidate_cache(job.paper_id)
    return str(FigureJob.Status.DONE)


def _run_mineru_followup(job: FigureJob) -> str:
    from . import pipeline

    question = Question.all_objects.select_related("paper").filter(pk=job.question_id).first()
    paper = question.paper if question else None
    if question is None or paper is None:
        return _finish_cancelled(job, "题目已删除")
    if stale := _stale_reason(question, paper, job):
        return _finish_cancelled(job, stale)

    if not job.mineru_authorized:
        with transaction.atomic():
            FigureJob.objects.filter(pk=job.pk).update(
                status=FigureJob.Status.FAILED,
                leased_until=None,
                error="未授权云端解析，无法在后台调用 MinerU 抠图，请手动框图",
                updated_at=timezone.now(),
            )
            _clear_pending_flag(job.question_id)
        _invalidate_cache(job.paper_id)
        return str(FigureJob.Status.FAILED)

    folder = pipeline.paper_dir(paper)
    archive = folder / "mineru_result.zip"
    page_count = max(1, len(paper.pages or []))
    blocks: list[dict]
    if archive.is_file():
        blocks = pipeline.load_blocks(archive, page_count)
    else:
        render, _kind = pipeline.render_source(paper)
        run_folder = folder / f".figure-job-{job.pk}"
        run_folder.mkdir(parents=True, exist_ok=True)
        try:
            download = run_folder / "mineru_result.zip"
            pipeline.request_extract_file_from_pool(render, download, page_count)
            blocks = pipeline.load_blocks(download, page_count)
            if not archive.exists():
                download.replace(archive)
        finally:
            shutil.rmtree(run_folder, ignore_errors=True)

    # Re-check stale before attaching
    question.refresh_from_db()
    paper.refresh_from_db()
    if stale := _stale_reason(question, paper, job):
        return _finish_cancelled(job, stale)

    pipeline._attach_parallel_blocks(question.pk, blocks, vision_authorized=bool(job.vision_authorized))
    with transaction.atomic():
        FigureJob.objects.filter(pk=job.pk).update(
            status=FigureJob.Status.DONE, leased_until=None, error="", updated_at=timezone.now()
        )
        _clear_pending_flag(job.question_id)
    _invalidate_cache(job.paper_id)
    return str(FigureJob.Status.DONE)


def execute_job(job: FigureJob) -> str:
    try:
        if job.kind == FigureJob.Kind.CLASSIFY_BIND:
            return _run_classify_bind(job)
        if job.kind == FigureJob.Kind.MINERU_FOLLOWUP:
            return _run_mineru_followup(job)
        with transaction.atomic():
            FigureJob.objects.filter(pk=job.pk).update(
                status=FigureJob.Status.FAILED,
                leased_until=None,
                error=f"未知配图任务类型：{job.kind}",
                updated_at=timezone.now(),
            )
            _clear_pending_flag(job.question_id)
        _invalidate_cache(job.paper_id)
        return str(FigureJob.Status.FAILED)
    except Exception as error:  # noqa: BLE001
        logger.exception("figure job %s (%s) failed", job.pk, job.kind)
        return _handle_failure(job, error)


def process_pending(*, stop: threading.Event | None = None, max_jobs: int | None = None) -> int:
    processed = 0
    while True:
        if stop is not None and stop.is_set():
            break
        if max_jobs is not None and processed >= max_jobs:
            break
        job = claim_next()
        if job is None:
            break
        execute_job(job)
        processed += 1
    return processed
