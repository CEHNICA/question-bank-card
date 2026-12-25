"""升级与迁移前的自动数据库备份（统一管理）。

题库在「应用内更新安装前」和「启动发现数据库结构变化、执行迁移前」各会留一份
SQLite 主库快照（不含原卷图片）。这两类备份以前各按 ``before-*`` / ``pre-migrate-*``
各留 3 份，一次更新很容易叠成 5～6 份整库副本；现在统一成一个池子：

- ``before-update-<时间>.sqlite3``：应用内更新安装前生成；
- ``pre-migrate-<时间>-<迁移指纹>.sqlite3``：启动迁移前生成。

规则：
1. 两类共用上限 ``AUTO_BACKUP_KEEP = 2``，超出自动删最旧的；
2. 更新后 30 分钟内进入迁移时，直接复用刚拍的更新前备份，不重复再拍一份；
3. 备份前检查剩余磁盘空间（在线备份峰值约需 2 倍库大小 + 余量），不够就明确报错，
   绝不把用户磁盘写满；
4. 先写临时文件，``PRAGMA quick_check`` 通过后才原子改名；失败当场清理半成品。

本模块只依赖标准库，启动脚本（``start_question_bank.py``）和 Django 进程都能直接用。
"""

from __future__ import annotations

import contextlib
import os
import shutil
import sqlite3
import time
from datetime import datetime
from pathlib import Path
from typing import Any

UPDATE_BACKUP_PREFIX = "before-update-"
MIGRATE_BACKUP_PREFIX = "pre-migrate-"
AUTO_BACKUP_PREFIXES = (UPDATE_BACKUP_PREFIX, MIGRATE_BACKUP_PREFIX)
AUTO_BACKUP_KEEP = 2
# 更新安装完马上重启进入迁移，复用这个时间窗内的更新前备份。
REUSE_UPDATE_BACKUP_SECONDS = 30 * 60
# 在线备份写临时文件期间磁盘峰值约为 2 倍库大小；再留一点余量给日志和小文件。
SPACE_BUFFER_BYTES = 64 * 1024 * 1024
_MIN_REQUIRED_BYTES = 1024 * 1024


class BackupSpaceError(RuntimeError):
    """磁盘剩余空间不足，无法安全备份。"""


def backup_folder(database: Path | str) -> Path:
    """自动备份所在目录：数据库旁的 ``backups``（与历史更新前备份保持一致）。"""
    return Path(database).parent / "backups"


def is_auto_backup_name(name: str) -> bool:
    return name.endswith(".sqlite3") and name.startswith(AUTO_BACKUP_PREFIXES)


def backup_kind(name: str) -> str:
    if name.startswith(UPDATE_BACKUP_PREFIX):
        return "update"
    if name.startswith(MIGRATE_BACKUP_PREFIX):
        return "migrate"
    return ""


def format_size(num_bytes: int) -> str:
    """把字节数写成用户看得懂的大小。"""
    value = max(0, int(num_bytes))
    if value >= 1024**3:
        return f"{value / 1024**3:.2f} GB"
    if value >= 1024**2:
        megabytes = value / 1024**2
        return f"{megabytes:.1f} MB" if megabytes < 10 else f"{megabytes:.0f} MB"
    return f"{max(1, round(value / 1024))} KB"


def database_disk_size(database: Path | str) -> int:
    """当前数据库本体 + WAL 占用的磁盘字节数。"""
    db = Path(database)
    total = 0
    for candidate in (db, Path(f"{db}-wal")):
        try:
            if candidate.is_file():
                total += max(0, int(candidate.stat().st_size))
        except OSError:
            continue
    return total


def required_free_bytes(database: Path | str) -> int:
    return max(database_disk_size(database) * 2, _MIN_REQUIRED_BYTES) + SPACE_BUFFER_BYTES


def check_backup_space(database: Path | str, folder: Path | str, *, action: str = "备份题库") -> int:
    """检查剩余磁盘空间；不够时抛出带明确数字的 BackupSpaceError。"""
    need = required_free_bytes(database)
    probe = Path(folder)
    while not probe.exists() and probe != probe.parent:
        probe = probe.parent
    try:
        free = int(shutil.disk_usage(probe).free)
    except OSError:
        return need
    if free < need:
        raise BackupSpaceError(
            f"磁盘剩余空间不足：{action}至少需要 {format_size(need)} 可用空间，"
            f"现在只剩 {format_size(free)}。请先清理磁盘，再重试。"
        )
    return need


def _iter_auto_backup_files(folder: Path):
    try:
        entries = list(folder.iterdir())
    except OSError:
        return
    for path in entries:
        try:
            if path.is_file() and is_auto_backup_name(path.name):
                yield path
        except OSError:
            continue


def _unlink_with_sidecars(path: Path) -> None:
    for victim in (path, Path(f"{path}-wal"), Path(f"{path}-shm")):
        try:
            victim.unlink(missing_ok=True)
        except OSError:
            continue


def list_auto_backups(folder: Path | str) -> list[dict[str, Any]]:
    """列出更新/迁移自动备份，按时间从新到旧排列（只读，不创建目录）。"""
    target = Path(folder)
    rows: list[tuple[float, str, dict[str, Any]]] = []
    for path in _iter_auto_backup_files(target):
        try:
            stat = path.stat()
        except OSError:
            continue
        rows.append(
            (
                float(stat.st_mtime),
                path.name,
                {
                    "name": path.name,
                    "kind": backup_kind(path.name),
                    "size": max(0, int(stat.st_size)),
                    "created_at": datetime.fromtimestamp(stat.st_mtime).astimezone().isoformat(timespec="seconds"),
                },
            )
        )
    rows.sort(key=lambda item: (item[0], item[1]), reverse=True)
    return [item[2] for item in rows]


def prune_auto_backups(folder: Path | str, *, keep: int = AUTO_BACKUP_KEEP) -> int:
    """按统一上限清理最旧的自动备份，返回删掉的份数；不碰其它备份文件。"""
    keep = max(0, int(keep))
    target = Path(folder)
    if not target.is_dir():
        return 0
    entries: list[tuple[float, str, Path]] = []
    for path in _iter_auto_backup_files(target):
        try:
            entries.append((float(path.stat().st_mtime), path.name, path))
        except OSError:
            continue
    entries.sort(reverse=True)
    removed = 0
    for _, _, path in entries[keep:]:
        try:
            path.unlink(missing_ok=True)
            removed += 1
        except OSError:
            continue
        # 主文件删掉后再顺手清理可能存在的 -wal / -shm 旁路文件（通常不存在）。
        for suffix in ("-wal", "-shm"):
            try:
                Path(f"{path}{suffix}").unlink(missing_ok=True)
            except OSError:
                pass
    return removed


def fresh_update_backup(
    folder: Path | str, *, max_age_seconds: float = REUSE_UPDATE_BACKUP_SECONDS, now: float | None = None
) -> Path | None:
    """返回时间窗内刚生成的更新前备份；没有则返回 None。"""
    target = Path(folder)
    if not target.is_dir():
        return None
    current = time.time() if now is None else float(now)
    best: tuple[float, Path] | None = None
    for path in _iter_auto_backup_files(target):
        if not path.name.startswith(UPDATE_BACKUP_PREFIX):
            continue
        try:
            stat = path.stat()
        except OSError:
            continue
        if stat.st_size <= 0:
            continue
        age = current - float(stat.st_mtime)
        # 允许一分钟以内的时钟/文件时间误差。
        if -60.0 <= age <= max_age_seconds:
            if best is None or float(stat.st_mtime) > best[0]:
                best = (float(stat.st_mtime), path)
    return best[1] if best is not None else None


def create_migration_backup(
    database: Path | str,
    folder: Path | str,
    migration_hash: str,
    *,
    now: float | None = None,
    max_age_seconds: float = REUSE_UPDATE_BACKUP_SECONDS,
) -> Path | None:
    """执行迁移前备份：复用刚拍的更新前备份，否则新拍一份并核验、清理旧份。"""
    db = Path(database)
    if not db.is_file():
        return None
    target_folder = Path(folder)
    fresh = fresh_update_backup(target_folder, max_age_seconds=max_age_seconds, now=now)
    if fresh is not None:
        return fresh
    check_backup_space(db, target_folder, action="升级前备份题库")
    target_folder.mkdir(parents=True, exist_ok=True)
    stamp = time.strftime("%Y%m%d-%H%M%S", time.localtime(time.time() if now is None else now))
    target = target_folder / f"{MIGRATE_BACKUP_PREFIX}{stamp}-{str(migration_hash or '')[:8]}.sqlite3"
    temp = target_folder / f".{target.name}.part"
    try:
        with (
            contextlib.closing(sqlite3.connect(f"file:{db.as_posix()}?mode=ro", uri=True)) as source,
            contextlib.closing(sqlite3.connect(temp)) as output,
        ):
            source.backup(output)
        with contextlib.closing(sqlite3.connect(temp)) as check:
            if check.execute("PRAGMA quick_check").fetchone() != ("ok",):
                raise RuntimeError("升级前数据库备份校验失败，已停止迁移")
        os.replace(temp, target)
    except Exception:
        _unlink_with_sidecars(temp)
        raise
    prune_auto_backups(target_folder)
    return target
