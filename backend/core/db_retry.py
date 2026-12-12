"""SQLite write-transaction retry helper for DEFERRED read-to-write lock deadlocks."""

from __future__ import annotations

import logging
import random
import time
from collections.abc import Callable

from django.db import OperationalError, transaction

logger = logging.getLogger(__name__)


def is_sqlite_lock_error(error: BaseException) -> bool:
    """Return True when ``error`` is a transient SQLite lock/busy OperationalError."""
    message = str(error).lower()
    return "locked" in message or "busy" in message


def run_sqlite_write[T](
    fn: Callable[[], T],
    *,
    attempts: int = 10,
    base_delay: float = 0.04,
    max_delay: float = 0.8,
    atomic: bool = True,
    label: str = "",
) -> T:
    """Execute ``fn`` (optionally inside ``transaction.atomic()``) with jittered backoff on SQLite lock deadlocks.

    Django's default SQLite transactions are DEFERRED: when two threads both
    SELECT then INSERT/UPDATE inside ``transaction.atomic()``, SQLite detects
    the lock-upgrade deadlock and raises ``OperationalError: database is locked``
    immediately without waiting for ``busy_timeout``.  Retrying the whole block
    starts a fresh snapshot that queues behind the active writer normally.
    """
    total = max(1, int(attempts))
    for attempt in range(total):
        try:
            if atomic:
                with transaction.atomic():
                    return fn()
            return fn()
        except OperationalError as error:
            if not is_sqlite_lock_error(error) or attempt >= total - 1:
                raise
            delay = min(max_delay, base_delay * (1.75**attempt)) * (0.6 + random.random() * 0.8)
            if attempt in {0, 3, total - 2}:
                logger.warning(
                    "SQLite 写入遇到库锁%s，%.2fs 后第 %d/%d 次重试",
                    f"（{label}）" if label else "",
                    delay,
                    attempt + 1,
                    total,
                )
            time.sleep(delay)
    raise AssertionError("unreachable")
