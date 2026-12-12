"""Persistent per-question background queue for figure filtering and MinerU followup."""

from __future__ import annotations

import contextvars
import hashlib
import json
import logging
import os
import shutil
import threading
from contextlib import contextmanager
from datetime import timedelta

from django.db import transaction
from django.db.models import Case, F, IntegerField, Q, Value, When
from django.utils import timezone

from . import db_retry
from .models import FigureJob, Paper, PublishedQuestion, Question

logger = logging.getLogger("core")

ACTIVE_STATUSES = (FigureJob.Status.QUEUED, FigureJob.Status.RUNNING)
LEASE_SECONDS = 180
RETRY_BACKOFF_SECONDS = (5, 20, 60)

_STATE_LOCK = threading.Lock()
_WORKER_LANE_RUNNING = False
_ASYNC_OVERRIDE: bool | None = None
_ACTIVE_IDS_CACHE: contextvars.ContextVar[dict | None] = contextvars.ContextVar("_figure_jobs_active_ids", default=None)


def _with_sqlite_retry(fn, *, attempts: int = 8):
    return db_retry.run_sqlite_write(fn, attempts=attempts, atomic=False, label="figure_jobs")


@contextmanager
def reusing_active_ids(paper_id=None):
    cache = _ACTIVE_IDS_CACHE.get()
    if cache is not None:
        if paper_id is not None and paper_id not in cache:
            cache[paper_id] = active_question_ids(paper_id)
        yield cache
        return
    new_cache: dict = {}
    token = _ACTIVE_IDS_CACHE.set(new_cache)
    try:
        if paper_id is not None:
            new_cache[paper_id] = active_question_ids(paper_id)
        yield new_cache
    finally:
        _ACTIVE_IDS_CACHE.reset(token)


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
    cache = _ACTIVE_IDS_CACHE.get()
    if cache is not None:
        cache.pop(paper_id, None)
    try:
        from .views import invalidate_paper_detail_cache

        invalidate_paper_detail_cache(paper_id)
    except Exception:  # noqa: BLE001
        pass


def regions_hash(regions: list | None) -> str:
    canonical = json.dumps(regions or [], ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()


def has_active_job(question_id: int | None, *, paper_id=None) -> bool:
    if question_id is None:
        return False
    cache = _ACTIVE_IDS_CACHE.get()
    if cache is not None:
        if paper_id is not None:
            return question_id in active_question_ids(paper_id)
        if len(cache) == 1:
            return question_id in next(iter(cache.values()))
    return FigureJob.objects.filter(question_id=question_id, status__in=ACTIVE_STATUSES).exists()


def active_question_ids(paper_id) -> set[int]:
    if paper_id is None:
        return set()
    cache = _ACTIVE_IDS_CACHE.get()
    if cache is not None and paper_id in cache:
        return set(cache[paper_id])
    ids = set(
        FigureJob.objects.filter(paper_id=paper_id, status__in=ACTIVE_STATUSES).values_list("question_id", flat=True)
    )
    if cache is not None:
        cache[paper_id] = ids
    return set(ids)


def failed_job_is_actionable(question: Question | None, job: FigureJob) -> bool:
    """Whether a failed job still describes work the card actually needs.

    Once figures are attached (by vision, MinerU or the teacher) or the
    teacher has settled the figure review, a previous background failure is
    history, not a current error.  Keep the row for audit but stop showing
    “配图失败” on a card that already has its figures.
    """
    from . import figure_policy

    if job.status != FigureJob.Status.FAILED:
        return True
    if question is None or question.deleted_at is not None:
        return False
    if question.figures or question.approved:
        return False
    review = question.figure_review if isinstance(question.figure_review, dict) else {}
    if review.get("status") in {figure_policy.OK, figure_policy.CONFIRMED_NO_FIGURE}:
        return False
    if review.get("source") == "human" and review.get("status") in figure_policy.VALID_STATUSES:
        return False
    paper = question.paper
    if paper is None:
        return False
    if int((paper.processing_plan or {}).get("revision", 0)) != job.paper_revision:
        return False
    if regions_hash(question.regions) != job.expected_regions_hash:
        return False
    return not (job.kind == FigureJob.Kind.MINERU_FOLLOWUP and _mineru_followup_mode_blocked(paper, question))


def latest_jobs_for_paper(paper_id) -> dict[int, FigureJob]:
    """Return one representative FigureJob per question (active preferred, else an actionable failure)."""
    if paper_id is None:
        return {}
    selected: dict[int, FigureJob] = {}
    hidden: set[int] = set()
    for job in (
        FigureJob.objects.filter(paper_id=paper_id, status__in=(*ACTIVE_STATUSES, FigureJob.Status.FAILED))
        .select_related("question__paper")
        .order_by("-created_at", "-id")
    ):
        if job.status == FigureJob.Status.FAILED:
            if job.question_id in hidden:
                continue
            if not failed_job_is_actionable(job.question, job):
                hidden.add(job.question_id)
                continue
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
    failed = (
        FigureJob.objects.filter(question_id=question_id, status=FigureJob.Status.FAILED)
        .select_related("question__paper")
        .order_by("-created_at", "-id")
        .first()
    )
    if failed is not None and failed_job_is_actionable(failed.question, failed):
        return failed
    return None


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

    def _write():
        with transaction.atomic():
            rev = paper_revision
            if rev is None:
                plan = question.paper.processing_plan or {}
                rev = int(plan.get("revision", 0))
            FigureJob.objects.filter(question_id=question.pk, status__in=ACTIVE_STATUSES).update(
                status=FigureJob.Status.CANCELLED, leased_until=None, updated_at=timezone.now()
            )
            return FigureJob.objects.create(
                paper_id=question.paper_id,
                question_id=question.pk,
                kind=kind,
                status=FigureJob.Status.QUEUED,
                paper_revision=int(rev),
                expected_regions_hash=regions_hash(question.regions),
                mineru_authorized=bool(mineru_authorized),
                vision_authorized=bool(vision_authorized),
                payload=dict(payload or {}),
            )

    job = _with_sqlite_retry(_write)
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
    from . import pipeline

    def _write():
        with transaction.atomic():
            now = timezone.now()
            qs = FigureJob.objects.filter(question_id=question_id, status__in=ACTIVE_STATUSES)
            paper_ids = list(qs.values_list("paper_id", flat=True))
            updates = {"status": FigureJob.Status.CANCELLED, "leased_until": None, "updated_at": now}
            if reason:
                updates["error"] = reason[:300]
            count = qs.update(**updates)
            _clear_pending_flag(question_id)
            return count, paper_ids

    count, paper_ids = _with_sqlite_retry(_write)
    for pid in set(paper_ids):
        pipeline.cancel_mineru_ahead(pid)
        _invalidate_cache(pid)
        if count:
            paper = Paper.objects.filter(pk=pid).first()
            if paper is not None:
                _maybe_reconcile_paper(pid, int((paper.processing_plan or {}).get("revision", 0)))
    return count


def cancel_for_paper(paper_id, *, reason: str = "") -> int:
    from . import pipeline

    def _write():
        with transaction.atomic():
            now = timezone.now()
            qs = FigureJob.objects.filter(paper_id=paper_id, status__in=ACTIVE_STATUSES)
            qids = list(qs.values_list("question_id", flat=True))
            updates = {"status": FigureJob.Status.CANCELLED, "leased_until": None, "updated_at": now}
            if reason:
                updates["error"] = reason[:300]
            count = qs.update(**updates)
            for qid in set(qids):
                _clear_pending_flag(qid)
            return count

    count = _with_sqlite_retry(_write)
    pipeline.cancel_mineru_ahead(paper_id)
    if count:
        _invalidate_cache(paper_id)
    return count


def _mineru_followup_mode_blocked(paper: Paper, question: Question) -> bool:
    from . import pipeline

    plan = paper.processing_plan or {}
    mode = plan.get("mode")
    if mode == "native" or pipeline._mineru_user_stopped(paper):
        return True
    if mode == "manual":
        return not (question.start_source == "single_image" and pipeline.is_auto_fallback_single_image(paper))
    return False


def can_mineru_figure_followup(
    question: Question,
    *,
    figure_review: dict | None = None,
    live_question_count: int | None = None,
    has_active: bool | None = None,
    is_published: bool | None = None,
) -> bool:
    """Whether a single-image card is eligible for an explicit async MinerU figure followup."""
    from . import pipeline
    from .figure_policy import BLOCKED_MISSING, stored_or_derived_review

    if question.start_source != "single_image":
        return False
    if question.body_mode != "text" or question.approved or question.ocr_pending:
        return False
    if question.state in {Question.State.WAITING, Question.State.READING, Question.State.RED}:
        return False
    if question.figures or question.figure_candidates:
        return False
    if (question.figure_review or {}).get("source") == "human":
        return False
    paper = question.paper
    if paper.status != Paper.Status.READY:
        return False
    if not pipeline.single_image_mineru_followup_allowed(paper, require_figure_followup=False):
        return False
    if question.processing_mode != "auto" and not pipeline.is_auto_fallback_single_image(paper):
        return False
    review = stored_or_derived_review(question) if figure_review is None else figure_review
    if not isinstance(review, dict) or review.get("status") != BLOCKED_MISSING:
        return False
    if has_active is None:
        has_active = has_active_job(question.pk)
    if has_active:
        return False
    if is_published is None:
        is_published = question.publications.filter(status=PublishedQuestion.Status.PUBLISHED).exists()
    if is_published:
        return False
    if live_question_count is None:
        live_question_count = paper.questions.filter(deleted_at__isnull=True).count()
    if live_question_count != 1:
        return False
    return pipeline.single_image_mineru_ready(paper)


def retry_question(question: Question) -> FigureJob:
    """Retry the most recent FigureJob for ``question`` without escalating cloud permissions."""
    from . import pipeline
    from .figure_policy import CONFIRMED_NO_FIGURE, stored_or_derived_review

    if has_active_job(question.pk):
        raise ValueError("这道题已有后台配图任务在进行中")
    if question.paper.archived:
        raise ValueError("已归档试卷中的题目不能重跑后台配图任务")
    if question.state in {Question.State.WAITING, Question.State.READING} or question.ocr_pending:
        raise ValueError("这道题还在识读，读完再处理配图")
    if question.body_mode == "source_image":
        raise ValueError("原图题请直接对照原卷手动框图")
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
        if previous.kind == FigureJob.Kind.MINERU_FOLLOWUP:
            if not previous.mineru_authorized:
                raise ValueError("未授权云端解析，无法在后台调用 MinerU 抠图，请手动框图")
            if _mineru_followup_mode_blocked(question.paper, question):
                raise ValueError("试卷已转为手工模式，请手动框图")
            pipeline._mark_parallel_figure_pending(question.pk)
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
    if can_mineru_figure_followup(question, has_active=False, is_published=False):
        cloud_authorized = bool(plan.get("cloud_authorized"))
        pipeline._mark_parallel_figure_pending(question.pk)
        return enqueue(
            question,
            kind=str(FigureJob.Kind.MINERU_FOLLOWUP),
            paper_revision=revision,
            mineru_authorized=cloud_authorized,
            vision_authorized=cloud_authorized,
            payload={},
        )
    raise ValueError("这道题没有可重试的配图任务")


def recover_interrupted() -> int:
    """Reset or fail RUNNING FigureJobs left over from an unexpected worker crash."""

    def _write():
        recovered = 0
        affected_papers: set = set()
        reconcile_targets: list[tuple] = []
        with transaction.atomic():
            for job in FigureJob.objects.select_for_update().filter(status=FigureJob.Status.RUNNING):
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
                    reconcile_targets.append((job.paper_id, job.paper_revision))
                affected_papers.add(job.paper_id)
                recovered += 1
        return recovered, affected_papers, reconcile_targets

    recovered, affected_papers, reconcile_targets = _with_sqlite_retry(_write)
    for pid in affected_papers:
        _invalidate_cache(pid)
    for pid, rev in reconcile_targets:
        _maybe_reconcile_paper(pid, rev)
    return recovered


def pending() -> bool:
    now = timezone.now()
    return FigureJob.objects.filter(
        Q(status=FigureJob.Status.QUEUED) & (Q(next_retry_at__isnull=True) | Q(next_retry_at__lte=now))
        | Q(status=FigureJob.Status.RUNNING, leased_until__lte=now)
    ).exists()


def claim_next() -> FigureJob | None:
    now = timezone.now()

    def _write():
        reconcile_targets: list[tuple] = []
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
                    _clear_pending_flag(expired.question_id)
                    _invalidate_cache(expired.paper_id)
                    reconcile_targets.append((expired.paper_id, expired.paper_revision))

            job = (
                FigureJob.objects.select_for_update()
                .filter(status=FigureJob.Status.QUEUED)
                .filter(Q(leased_until__isnull=True))
                .filter(Q(next_retry_at__isnull=True) | Q(next_retry_at__lte=now))
                .annotate(
                    _prio=Case(
                        When(kind=FigureJob.Kind.CLASSIFY_BIND, then=Value(0)),
                        default=Value(1),
                        output_field=IntegerField(),
                    )
                )
                .order_by("_prio", "created_at", "id")
                .first()
            )
            if job is None:
                return None, reconcile_targets
            job.status = FigureJob.Status.RUNNING
            job.attempts = F("attempts") + 1
            job.leased_until = now + timedelta(seconds=LEASE_SECONDS)
            job.next_retry_at = None
            job.save(update_fields=["status", "attempts", "leased_until", "next_retry_at", "updated_at"])
            job.refresh_from_db()
            return job, reconcile_targets

    job, reconcile_targets = _with_sqlite_retry(_write)
    for pid, rev in reconcile_targets:
        _maybe_reconcile_paper(pid, rev)
    return job


def _stale_reason(question: Question | None, paper: Paper | None, job: FigureJob) -> str:
    from .figure_policy import CONFIRMED_NO_FIGURE

    if question is None or question.deleted_at is not None or paper is None:
        return "题目已删除"
    if int((paper.processing_plan or {}).get("revision", 0)) != job.paper_revision:
        return "试卷处理任务已重新开始"
    if job.kind == FigureJob.Kind.MINERU_FOLLOWUP and _mineru_followup_mode_blocked(paper, question):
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
    def _write():
        with transaction.atomic():
            locked = FigureJob.objects.select_for_update().filter(pk=job.pk).first()
            if locked and locked.status in ACTIVE_STATUSES:
                locked.status = FigureJob.Status.CANCELLED
                locked.leased_until = None
                if reason:
                    locked.error = reason[:300]
                locked.save(update_fields=["status", "leased_until", "error", "updated_at"])
            _clear_pending_flag(job.question_id)

    _with_sqlite_retry(_write)
    _maybe_reconcile_paper(job.paper_id, job.paper_revision)
    _invalidate_cache(job.paper_id)
    return str(FigureJob.Status.CANCELLED)


def _handle_failure(job: FigureJob, error: Exception) -> str:
    from . import readers

    now = timezone.now()
    if isinstance(error, readers.ReaderQuotaExhausted):
        msg = "看图模型额度已用尽，配好额度后可点击重试或手动框图"

        def _write_quota():
            with transaction.atomic():
                FigureJob.objects.filter(pk=job.pk).update(
                    status=FigureJob.Status.FAILED, leased_until=None, error=msg, updated_at=now
                )
                # 同一份试卷其余排队的同类任务一起暂停失败，不再重复消耗配额。
                queued_qids = list(
                    FigureJob.objects.filter(
                        paper_id=job.paper_id, kind=FigureJob.Kind.CLASSIFY_BIND, status=FigureJob.Status.QUEUED
                    ).values_list("question_id", flat=True)
                )
                FigureJob.objects.filter(
                    paper_id=job.paper_id, kind=FigureJob.Kind.CLASSIFY_BIND, status=FigureJob.Status.QUEUED
                ).update(status=FigureJob.Status.FAILED, leased_until=None, error=msg, updated_at=now)
                for qid in {job.question_id, *queued_qids}:
                    _clear_pending_flag(qid)

        _with_sqlite_retry(_write_quota)
        _maybe_reconcile_paper(job.paper_id, job.paper_revision)
        _invalidate_cache(job.paper_id)
        return str(FigureJob.Status.FAILED)

    detail = (str(error).strip() or type(error).__name__)[:240]

    def _write_failure():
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
                return str(FigureJob.Status.QUEUED)
            locked.status = FigureJob.Status.FAILED
            locked.leased_until = None
            locked.error = detail
            locked.save(update_fields=["status", "leased_until", "error", "updated_at"])
            _clear_pending_flag(job.question_id)
            return str(FigureJob.Status.FAILED)

    status = _with_sqlite_retry(_write_failure)
    if status == str(FigureJob.Status.FAILED):
        _maybe_reconcile_paper(job.paper_id, job.paper_revision)
    _invalidate_cache(job.paper_id)
    return status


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
    from . import figure_policy, pipeline, readers

    question = Question.all_objects.select_related("paper").filter(pk=job.question_id).first()
    paper = question.paper if question else None
    if question is None or paper is None:
        return _finish_cancelled(job, "题目已删除")
    if stale := _stale_reason(question, paper, job):
        return _finish_cancelled(job, stale)

    pre_edit_rev = question.content_revision
    with readers.selected_services_only(bool((paper.processing_plan or {}).get("auto_fallback"))):
        result = pipeline.compute_deferred_figure_binding(
            question, vision_authorized=bool(job.vision_authorized), payload=dict(job.payload or {})
        )

    foreign_entries = list(result.get("foreign_figures") or [])

    def _write():
        with transaction.atomic():
            locked_paper = Paper.objects.select_for_update().filter(pk=job.paper_id).first()
            locked_q = Question.all_objects.select_for_update().filter(pk=job.question_id).first()
            locked_job = FigureJob.objects.select_for_update().filter(pk=job.pk).first()
            if locked_job is None or locked_job.status not in ACTIVE_STATUSES:
                _clear_pending_flag(job.question_id)
                return str(FigureJob.Status.CANCELLED)
            if locked_q is None or locked_paper is None:
                locked_job.status = FigureJob.Status.CANCELLED
                locked_job.leased_until = None
                locked_job.error = "题目已删除"
                locked_job.save(update_fields=["status", "leased_until", "error", "updated_at"])
                _clear_pending_flag(job.question_id)
                return str(FigureJob.Status.CANCELLED)
            if stale := _stale_reason(locked_q, locked_paper, locked_job):
                locked_job.status = FigureJob.Status.CANCELLED
                locked_job.leased_until = None
                locked_job.error = stale[:300]
                locked_job.save(update_fields=["status", "leased_until", "error", "updated_at"])
                _clear_pending_flag(job.question_id)
                return str(FigureJob.Status.CANCELLED)

            review = dict(result.get("figure_review") or {})
            figure_flags = list(result.get("figure_flags") or [])
            layout_diag = result.get("layout_diag")
            if locked_q.content_revision != pre_edit_rev and "binding" in result:
                review, figure_flags, layout_diag = pipeline._build_figure_review_and_flags(
                    stem=str(locked_q.stem or ""),
                    options=dict(locked_q.options or {}),
                    policy_stem=str(locked_q.stem or ""),
                    policy_options=dict(locked_q.options or {}),
                    kind=str(locked_q.question_type or "unknown"),
                    section=str(locked_q.section or ""),
                    candidates=list(locked_q.figure_candidates or []),
                    regions=list(locked_q.regions or []),
                    witness_blocks=list(result.get("witness_blocks") or []),
                    witness_tables=list(result.get("witness_tables") or []),
                    figure_source_labels=set(result.get("figure_source_labels") or ()),
                    reader_missing=bool(result.get("reader_missing")),
                    described_slots=set(result.get("described_slots") or ()),
                    readings_for_slots=[
                        r for r in (locked_q.read_a, locked_q.read_b, locked_q.read_c) if isinstance(r, dict)
                    ],
                    split_family=bool(result.get("split_family")),
                    binding=result["binding"],
                )

            new_figures = list(result.get("figures") or [])
            preserved_figures = [
                f
                for f in (locked_q.figures or [])
                if isinstance(f, dict)
                and f.get("source") in {"other", "row", "shared"}
                and not pipeline._same_box(f, new_figures)
            ]
            merged_figures = new_figures + preserved_figures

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
            for flag in figure_flags:
                if flag not in merged_flags:
                    merged_flags.append(flag)
            for source, flag in (("other", pipeline.FLAG_FOREIGN_FIGURE), ("row", pipeline.FLAG_ROW_FIGURE)):
                if any(item.get("source") == source for item in merged_figures) and flag not in merged_flags:
                    merged_flags.append(flag)

            locked_q.figures = merged_figures
            locked_q.figure_review = review
            locked_q.flags = merged_flags
            if locked_q.state in {Question.State.GREEN, Question.State.YELLOW}:
                locked_q.state = Question.State.YELLOW if merged_flags else Question.State.GREEN

            q_update_fields = ["figures", "figure_review", "flags", "state", "updated_at"]
            scratch = result.get("scratch")
            if scratch and isinstance(locked_q.read_a, dict):
                locked_q.read_a = {**locked_q.read_a, "figures_handwritten": scratch}
                if "read_a" not in q_update_fields:
                    q_update_fields.append("read_a")
            if layout_diag is not None:
                for attr in ("read_a", "read_b"):
                    reading = getattr(locked_q, attr)
                    if isinstance(reading, dict) and ("stem" in reading or "figures" in reading):
                        setattr(locked_q, attr, {**reading, "figure_layout": layout_diag})
                        if attr not in q_update_fields:
                            q_update_fields.append(attr)
                        break

            locked_q.save(update_fields=q_update_fields)

            locked_job.status = FigureJob.Status.DONE
            locked_job.leased_until = None
            locked_job.error = ""
            locked_job.save(update_fields=["status", "leased_until", "error", "updated_at"])
            return str(FigureJob.Status.DONE)

    status = _with_sqlite_retry(_write)
    if status == str(FigureJob.Status.DONE) and foreign_entries:
        try:
            pipeline._write_reading_result(lambda: pipeline.assign_foreign_figures(paper, foreign_entries))
        except Exception:  # noqa: BLE001
            logger.exception("deferred foreign figure assign failed for job %s", job.pk)

    _maybe_reconcile_paper(job.paper_id, job.paper_revision)
    _invalidate_cache(job.paper_id)
    return status


def _run_mineru_followup(job: FigureJob) -> str:
    from . import mineru, pipeline, readers

    question = Question.all_objects.select_related("paper").filter(pk=job.question_id).first()
    paper = question.paper if question else None
    if question is None or paper is None:
        return _finish_cancelled(job, "题目已删除")
    if stale := _stale_reason(question, paper, job):
        return _finish_cancelled(job, stale)

    if not job.mineru_authorized:

        def _write_unauth():
            with transaction.atomic():
                FigureJob.objects.filter(pk=job.pk).update(
                    status=FigureJob.Status.FAILED,
                    leased_until=None,
                    error="未授权云端解析，无法在后台调用 MinerU 抠图，请手动框图",
                    updated_at=timezone.now(),
                )
                _clear_pending_flag(job.question_id)

        _with_sqlite_retry(_write_unauth)
        _maybe_reconcile_paper(job.paper_id, job.paper_revision)
        _invalidate_cache(job.paper_id)
        return str(FigureJob.Status.FAILED)

    folder = pipeline.paper_dir(paper)
    archive = folder / "mineru_result.zip"
    page_count = max(1, len(paper.pages or []))
    blocks: list[dict] | None = None

    def _job_cancelled() -> bool:
        return not FigureJob.objects.filter(pk=job.pk, status__in=ACTIVE_STATUSES).exists()

    if archive.is_file():
        blocks = pipeline.load_blocks(archive, page_count)
    else:
        ahead = pipeline.pop_mineru_ahead(paper.pk, job.paper_revision)
        if ahead is not None:
            while True:
                blocks = ahead.wait(0.5, cancel_on_timeout=False)
                if blocks is not None or not ahead.thread.is_alive():
                    break
                if _job_cancelled():
                    ahead.cancel()
                    return str(FigureJob.Status.CANCELLED)
            if blocks is None and _job_cancelled():
                return str(FigureJob.Status.CANCELLED)
        if blocks is None and archive.is_file():
            blocks = pipeline.load_blocks(archive, page_count)
        if blocks is None:
            render, _kind = pipeline.render_source(paper)
            run_folder = folder / f".figure-job-{job.pk}"
            state_file = folder / mineru.MINERU_STATE_FILE
            wrote_state = False

            def _on_state(info: dict) -> None:
                nonlocal wrote_state
                if not _job_cancelled():
                    wrote_state = True
                    mineru.record_state(state_file, info)

            run_folder.mkdir(parents=True, exist_ok=True)
            try:
                download = run_folder / "mineru_result.zip"
                pipeline.request_extract_file_from_pool(
                    render, download, page_count, on_state=_on_state, cancel=_job_cancelled
                )
                blocks = pipeline.load_blocks(download, page_count)
                if not _job_cancelled() and not archive.exists():
                    download.replace(archive)
            finally:
                if wrote_state:
                    state_file.unlink(missing_ok=True)
                shutil.rmtree(run_folder, ignore_errors=True)

    if _job_cancelled():
        return str(FigureJob.Status.CANCELLED)

    # Re-check stale before attaching
    question.refresh_from_db()
    paper.refresh_from_db()
    if stale := _stale_reason(question, paper, job):
        return _finish_cancelled(job, stale)

    with readers.selected_services_only(bool((paper.processing_plan or {}).get("auto_fallback"))):
        pipeline._attach_parallel_blocks(question.pk, blocks, vision_authorized=bool(job.vision_authorized))

    def _write_done():
        with transaction.atomic():
            locked_job = FigureJob.objects.select_for_update().filter(pk=job.pk).first()
            if locked_job is None or locked_job.status not in ACTIVE_STATUSES:
                _clear_pending_flag(job.question_id)
                return str(FigureJob.Status.CANCELLED)
            locked_job.status = FigureJob.Status.DONE
            locked_job.leased_until = None
            locked_job.error = ""
            locked_job.save(update_fields=["status", "leased_until", "error", "updated_at"])
            _clear_pending_flag(job.question_id)
            return str(FigureJob.Status.DONE)

    status = _with_sqlite_retry(_write_done)
    _maybe_reconcile_paper(job.paper_id, job.paper_revision)
    _invalidate_cache(job.paper_id)
    return status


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
