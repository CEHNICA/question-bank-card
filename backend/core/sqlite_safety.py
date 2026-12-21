"""SQLite WAL 一致性、文件身份校验、安全在线备份与受控 Checkpoint 工具。

设计动机（P0 数据库不一致根治）：
1. WAL 模式下若仅依赖默认 1000 页（约 4 MB）自动 checkpoint，新建/删除白板或数百笔手写
   会长期滞留在 ``db.sqlite3-wal`` 中，导致外部只读连接（尤其带 ``immutable=1`` 或单文件拷贝）
   与运行中服务看到不同的数据视图。
2. 桌面版退出时原先直接通过 Job Object / ``TerminateProcess`` 终止子进程，连接未正常关闭，
   遗留未合入主库的 WAL；更新前备份 ``app_update._backup_database`` 又曾直接 ``shutil.copy2``
   单文件，造成已提交数据在备份中丢失。
3. 本模块统一提供：
   - 非阻塞节流 ``PASSIVE`` checkpoint（写入后快速合入主库，不拖慢流畅书写）；
   - 停机 / 内部维护 ``TRUNCATE`` checkpoint（彻底清空 WAL 并校验完整性）；
   - 数据库文件身份（``st_dev, st_ino``）监控（检测运行期间文件被外部替换并自愈重连）；
   - 统一在线备份 ``online_sqlite_backup``（强制合并 WAL + ``quick_check`` + 原子替换）。
"""

from __future__ import annotations

import contextlib
import logging
import os
import sqlite3
import threading
import time
import uuid
from pathlib import Path
from typing import Any

logger = logging.getLogger("core.sqlite_safety")

_VALID_CHECKPOINT_MODES = frozenset({"PASSIVE", "FULL", "RESTART", "TRUNCATE"})

_IDENTITY_LOCK = threading.Lock()
_RECORDED_IDENTITIES: dict[str, tuple[int, int]] = {}

_CHECKPOINT_LOCK = threading.Lock()
_LAST_CHECKPOINT_TS: dict[str, float] = {}


def file_identity(path: Path | str) -> tuple[int, int] | None:
    """读取文件在操作系统上的底层身份 ``(st_dev, st_ino)``。"""
    raw = str(path or "").strip()
    if not raw or raw == ":memory:":
        return None
    try:
        st = os.stat(raw)
        return (int(st.st_dev), int(st.st_ino))
    except OSError:
        return None


def record_database_identity(db_path: Path | str) -> tuple[int, int] | None:
    """在建立 SQLite 连接时记录目标主库文件的底层身份，用于后续漂移检测。"""
    key = str(db_path or "").strip()
    if not key or key == ":memory:":
        return None
    ident = file_identity(key)
    if ident is not None:
        with _IDENTITY_LOCK:
            _RECORDED_IDENTITIES[key] = ident
    return ident


def ensure_connection_matches_disk(django_conn: Any | None = None) -> bool:
    """校验当前 Django SQLite 连接与磁盘路径是否为同一底层文件。

    若外部操作替换了 ``db.sqlite3``（inode 变化），立即关闭旧连接并返回 ``False``，
    促使下一次数据库访问重新打开磁盘最新文件，避免运行进程与磁盘长期分裂。
    """
    if django_conn is None:
        from django.db import connection as django_conn  # 延迟导入，便于非 Django 脚本复用

    if getattr(django_conn, "vendor", "") != "sqlite":
        return True
    db_name = str(django_conn.settings_dict.get("NAME") or "").strip()
    if not db_name or db_name == ":memory:":
        return True

    current_ident = file_identity(db_name)
    if current_ident is None:
        return True

    with _IDENTITY_LOCK:
        previous_ident = _RECORDED_IDENTITIES.get(db_name)
        if previous_ident is None:
            _RECORDED_IDENTITIES[db_name] = current_ident
            return True
        if previous_ident == current_ident:
            return True
        _RECORDED_IDENTITIES[db_name] = current_ident

    logger.error(
        "检测到主库文件身份变化（path=%s, old=%s, new=%s），正在关闭旧连接以防视图分裂",
        db_name,
        previous_ident,
        current_ident,
    )
    try:
        django_conn.close()
    except Exception as exc:  # noqa: BLE001
        logger.warning("关闭已失效 SQLite 连接时出现异常：%s", exc)
    return False


def checkpoint_django_connection(
    django_conn: Any | None = None,
    *,
    mode: str = "PASSIVE",
) -> dict[str, Any]:
    """对 Django 默认 SQLite 连接执行指定模式的 WAL checkpoint。"""
    safe_mode = str(mode or "PASSIVE").strip().upper()
    if safe_mode not in _VALID_CHECKPOINT_MODES:
        raise ValueError(f"Unsupported checkpoint mode: {mode}")

    if django_conn is None:
        from django.db import connection as django_conn

    if getattr(django_conn, "vendor", "") != "sqlite":
        return {"ok": True, "skipped": True, "reason": "non-sqlite"}

    db_name = str(django_conn.settings_dict.get("NAME") or "").strip()
    if not db_name or db_name == ":memory:":
        return {"ok": True, "skipped": True, "reason": "memory"}

    # NOTE: 事务尚未提交时不能主动 checkpoint，避免干扰调用方原子事务。
    if getattr(django_conn, "in_atomic_block", False):
        return {"ok": True, "skipped": True, "reason": "in_atomic_block"}

    try:
        with django_conn.cursor() as cursor:
            cursor.execute(f"PRAGMA wal_checkpoint({safe_mode})")
            row = cursor.fetchone()
        busy, log_frames, checkpointed = (
            (int(row[0]), int(row[1]), int(row[2])) if row and len(row) >= 3 else (0, 0, 0)
        )
        return {
            "ok": True,
            "mode": safe_mode,
            "busy": busy,
            "log_frames": log_frames,
            "checkpointed_frames": checkpointed,
        }
    except sqlite3.Error as exc:
        logger.warning("WAL checkpoint(%s) 未完成：%s", safe_mode, exc)
        return {"ok": False, "mode": safe_mode, "error": str(exc)}


def maybe_passive_checkpoint(
    django_conn: Any | None = None,
    *,
    force: bool = False,
    min_interval_s: float = 2.0,
) -> dict[str, Any] | None:
    """写入后执行轻量非阻塞 ``PASSIVE`` checkpoint（高频写入自动节流）。

    ``PASSIVE`` 模式永不阻塞并发读写者；白板新建/删除传 ``force=True`` 立即合入，
    连续高频保存笔迹按 ``min_interval_s`` 节流合入，兼顾流畅书写与主文件实时一致。
    """
    if django_conn is None:
        from django.db import connection as django_conn

    if getattr(django_conn, "vendor", "") != "sqlite":
        return None
    db_name = str(django_conn.settings_dict.get("NAME") or "").strip()
    if not db_name or db_name == ":memory:":
        return None

    now = time.monotonic()
    with _CHECKPOINT_LOCK:
        last = _LAST_CHECKPOINT_TS.get(db_name, 0.0)
        if not force and (now - last) < max(0.0, float(min_interval_s)):
            return None
        _LAST_CHECKPOINT_TS[db_name] = now

    return checkpoint_django_connection(django_conn, mode="PASSIVE")


def online_sqlite_backup(source: Path, destination: Path, *, timeout: float = 15.0) -> Path:
    """使用 SQLite 在线备份 API 生成完整自包含的单文件副本。

    为什么不能用 ``shutil.copy2``：WAL 模式下最新已提交数据位于 ``-wal`` 文件中，
    直接拷贝主文件会静默丢失所有未 checkpoint 的写入。本函数通过 ``Connection.backup()``
    读取主库与 WAL 合并后的一致快照，写入同目录临时文件并通过 ``PRAGMA quick_check``
    后才原子 ``os.replace`` 到目标位置。
    """
    src_path = Path(source).resolve()
    dst_path = Path(destination).resolve()
    if not src_path.is_file():
        raise FileNotFoundError(f"SQLite source database not found: {src_path}")

    dst_path.parent.mkdir(parents=True, exist_ok=True)
    tmp_path = dst_path.parent / f".{dst_path.name}.{uuid.uuid4().hex[:8]}.tmp"
    src_uri = f"{src_path.as_uri()}?mode=ro"
    try:
        with contextlib.closing(sqlite3.connect(src_uri, uri=True, timeout=timeout)) as src_conn:
            with contextlib.closing(sqlite3.connect(tmp_path, timeout=timeout)) as dst_conn:
                src_conn.backup(dst_conn)
        with contextlib.closing(sqlite3.connect(tmp_path, timeout=timeout)) as check_conn:
            row = check_conn.execute("PRAGMA quick_check").fetchone()
            if row != ("ok",):
                raise sqlite3.DatabaseError(f"Backup quick_check failed: {row!r}")
        os.replace(tmp_path, dst_path)
        return dst_path
    finally:
        # 清理可能残留的临时文件及其辅助 WAL/SHM
        for suffix in ("", "-wal", "-shm"):
            Path(f"{tmp_path}{suffix}").unlink(missing_ok=True)


def checkpoint_database_file(
    db_path: Path | str,
    *,
    mode: str = "TRUNCATE",
    timeout: float = 5.0,
    verify_quick_check: bool = False,
) -> dict[str, Any]:
    """对指定磁盘 SQLite 文件独立执行 WAL checkpoint（用于启动恢复与退出收尾）。"""
    safe_mode = str(mode or "TRUNCATE").strip().upper()
    if safe_mode not in _VALID_CHECKPOINT_MODES:
        raise ValueError(f"Unsupported checkpoint mode: {mode}")

    path = Path(db_path)
    if not path.is_file():
        return {"ok": True, "skipped": True, "reason": "missing"}

    wal_path = Path(f"{path}-wal")
    wal_before = wal_path.stat().st_size if wal_path.is_file() else 0
    try:
        with contextlib.closing(sqlite3.connect(path, timeout=timeout)) as conn:
            conn.execute(f"PRAGMA busy_timeout={int(timeout * 1000)}")
            jm_row = conn.execute("PRAGMA journal_mode").fetchone()
            journal_mode = str(jm_row[0]).lower() if jm_row else ""
            row = conn.execute(f"PRAGMA wal_checkpoint({safe_mode})").fetchone()
            busy, log_frames, checkpointed = (
                (int(row[0]), int(row[1]), int(row[2])) if row and len(row) >= 3 else (0, 0, 0)
            )
            quick_ok: bool | None = None
            if verify_quick_check:
                quick_row = conn.execute("PRAGMA quick_check").fetchone()
                quick_ok = quick_row == ("ok",)
        wal_after = wal_path.stat().st_size if wal_path.is_file() else 0
        return {
            "ok": True if quick_ok is not False else False,
            "mode": safe_mode,
            "journal_mode": journal_mode,
            "busy": busy,
            "log_frames": log_frames,
            "checkpointed_frames": checkpointed,
            "wal_bytes_before": wal_before,
            "wal_bytes_after": wal_after,
            "quick_check_ok": quick_ok,
        }
    except sqlite3.Error as exc:
        logger.warning("磁盘主库 checkpoint(%s) 失败（path=%s）：%s", safe_mode, path, exc)
        return {
            "ok": False,
            "mode": safe_mode,
            "wal_bytes_before": wal_before,
            "error": str(exc),
        }
