"""Worker queue for recropped-question AI re-reads.

The desktop web process never receives API secrets: it only creates a
``RecropOcrJob`` row and waits for the result. The worker process (which holds
the decrypted credential pool) executes the job via ``library_recrop``.
"""

from __future__ import annotations

import logging
from datetime import timedelta

from django.db import close_old_connections
from django.utils import timezone

from . import library_recrop, readers, region_reads
from .models import PublishedQuestion, RecropOcrJob

logger = logging.getLogger("core")

STALE_QUEUED_SECONDS = 600


def pending() -> bool:
    return RecropOcrJob.objects.filter(status=RecropOcrJob.Status.QUEUED).exists()


def recover_interrupted() -> int:
    """Re-queue jobs that were mid-flight when the worker stopped."""
    return RecropOcrJob.objects.filter(status=RecropOcrJob.Status.RUNNING).update(
        status=RecropOcrJob.Status.QUEUED, updated_at=timezone.now()
    )


def expire_stale(now=None) -> int:
    cutoff = (now or timezone.now()) - timedelta(seconds=STALE_QUEUED_SECONDS)
    return RecropOcrJob.objects.filter(status=RecropOcrJob.Status.QUEUED, created_at__lt=cutoff).update(
        status=RecropOcrJob.Status.FAILED, error="识读任务排队超时，请重新点击识读", updated_at=timezone.now()
    )


def _finish(job: RecropOcrJob, status: str, *, result: dict | None = None, error: str = "") -> None:
    RecropOcrJob.objects.filter(pk=job.pk, status=RecropOcrJob.Status.RUNNING).update(
        status=status, result=result if isinstance(result, dict) else {}, error=error[:300], updated_at=timezone.now()
    )


def process_pending(limit: int = 1) -> int:
    handled = 0
    expire_stale()
    for _ in range(max(1, limit)):
        close_old_connections()
        job = RecropOcrJob.objects.filter(status=RecropOcrJob.Status.QUEUED).order_by("created_at").first()
        if job is None:
            break
        claimed = RecropOcrJob.objects.filter(pk=job.pk, status=RecropOcrJob.Status.QUEUED).update(
            status=RecropOcrJob.Status.RUNNING, updated_at=timezone.now()
        )
        if not claimed:
            continue
        handled += 1
        try:
            publication = PublishedQuestion.objects.select_related("paper", "question").get(pk=job.publication_id)
            payload = job.payload if isinstance(job.payload, dict) else {}
            result = library_recrop.perform_ocr_job(publication, payload)
            _finish(job, "done", result=result)
        except PublishedQuestion.DoesNotExist:
            _finish(job, "failed", error="题目记录已删除")
        except library_recrop.RecropError as error:
            _finish(job, "failed", error=str(error) or "重新 AI 识别失败")
        except (region_reads.RegionError, readers.ReaderError) as error:
            _finish(job, "failed", error=str(error) or "重新 AI 识别失败")
        except Exception as error:  # the lane must survive unexpected failures
            logger.exception("recrop ocr job failed")
            _finish(job, "failed", error=f"出错了：{str(error) or type(error).__name__}")
    return handled
