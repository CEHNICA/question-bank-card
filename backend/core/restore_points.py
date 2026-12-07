"""本机轻量还原点（类似 Windows 系统还原点）。

完全由用户手动触发创建与管理：
- 仅备份 SQLite 数据库快照（不重复打包大体积原卷图片），体积通常仅几 MB、秒级完成；
- 存在 ``DATA_ROOT/backups/restore-points/`` 下（已被 ``SKIP_DIRECTORIES`` 排除，绝不打进导出备份包）；
- 默认最多保留 3 个手动还原点（可在 1～5 之间调整），超出上限时自动清理最旧的；
- 写入前检查磁盘剩余空间，先写 ``.part`` 并经 ``PRAGMA quick_check`` 校验后原子落盘；
- 恢复前先自动保留 1 份「恢复前自动留档」，并在事务内原子替换表数据、核对外键、重建 FTS5 索引与清理缓存。
"""

from __future__ import annotations

import contextlib
import json
import os
import re
import shutil
import sqlite3
import time
import uuid
from pathlib import Path
from typing import Any

from django.db import connection, transaction
from django.utils import timezone

from . import library_transfer
from .library_transfer import PAPER_TABLE, PUBLICATION_TABLE, QUESTION_TABLE, TAG_TABLE, TransferError
from .version import APP_VERSION

RESTORE_POINTS_DIRNAME = "restore-points"
CONFIG_FILENAME = "config.json"
DEFAULT_MAX_COUNT = 3
MIN_MAX_COUNT = 1
MAX_MAX_COUNT = 5
MAX_LABEL_LENGTH = 40
MIN_FREE_BYTES_BUFFER = 32 * 1024 * 1024
KIND_MANUAL = "manual"
KIND_PRE_RESTORE = "pre_restore"
VALID_KINDS = {KIND_MANUAL, KIND_PRE_RESTORE}
_VALID_ID_RE = re.compile(r"^rp-\d{8}-\d{6}-[0-9a-f]{6}$")
_FTS_TABLE = "core_publishedquestion_fts"
_FTS_PREFIX = "core_publishedquestion_fts_"


def restore_points_root() -> Path:
    """本机还原点目录（位于 backups/ 下，天然不进入手动导出的整库备份包）。"""
    return library_transfer.backups_root() / RESTORE_POINTS_DIRNAME


def _config_path() -> Path:
    return restore_points_root() / CONFIG_FILENAME


def _validate_point_id(point_id: str) -> str:
    clean = str(point_id or "").strip()
    if not _VALID_ID_RE.match(clean):
        raise TransferError("还原点编号无效。")
    return clean


def _point_paths(point_id: str) -> tuple[Path, Path]:
    clean = _validate_point_id(point_id)
    root = restore_points_root()
    db_path = root / f"{clean}.sqlite3"
    meta_path = root / f"{clean}.json"
    if db_path.parent != root or meta_path.parent != root:
        raise TransferError("还原点路径不合法。")
    return db_path, meta_path


def _sanitize_label(raw: Any, *, kind: str) -> str:
    text = re.sub(r"\s+", " ", str(raw or "")).strip()
    if len(text) > MAX_LABEL_LENGTH:
        text = text[:MAX_LABEL_LENGTH].strip()
    if text:
        return text
    return "恢复前自动留档" if kind == KIND_PRE_RESTORE else "手动还原点"


def _normalize_max_count(value: Any) -> int:
    if isinstance(value, bool):
        raise TransferError(f"最多保留份数必须是 {MIN_MAX_COUNT} 到 {MAX_MAX_COUNT} 之间的整数。")
    try:
        parsed = int(value)
    except (TypeError, ValueError) as exc:
        raise TransferError(f"最多保留份数必须是 {MIN_MAX_COUNT} 到 {MAX_MAX_COUNT} 之间的整数。") from exc
    if parsed < MIN_MAX_COUNT or parsed > MAX_MAX_COUNT:
        raise TransferError(f"最多保留份数只能设为 {MIN_MAX_COUNT} 到 {MAX_MAX_COUNT} 份。")
    return parsed


def load_max_count() -> int:
    path = _config_path()
    if not path.is_file():
        return DEFAULT_MAX_COUNT
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        if isinstance(data, dict) and "max_count" in data:
            return _normalize_max_count(data["max_count"])
    except (OSError, ValueError, TransferError):
        pass
    return DEFAULT_MAX_COUNT


def _save_max_count(max_count: int) -> int:
    clean = _normalize_max_count(max_count)
    root = restore_points_root()
    root.mkdir(parents=True, exist_ok=True)
    target = _config_path()
    temp = root / f".{CONFIG_FILENAME}.part"
    try:
        temp.write_text(json.dumps({"max_count": clean}, ensure_ascii=False, indent=2), encoding="utf-8")
        os.replace(temp, target)
    except OSError as exc:
        temp.unlink(missing_ok=True)
        raise TransferError("保存还原点上限设置失败，请检查本机目录权限。") from exc
    return clean


def _current_db_disk_size() -> int:
    db = library_transfer.database_path()
    total = 0
    for candidate in (db, Path(f"{db}-wal")):
        try:
            if candidate.is_file():
                total += max(0, int(candidate.stat().st_size))
        except OSError:
            continue
    return total


def _check_disk_space(root: Path) -> None:
    probe = root if root.exists() else root.parent
    while not probe.exists() and probe != probe.parent:
        probe = probe.parent
    try:
        usage = shutil.disk_usage(probe)
    except OSError:
        return
    estimated_db = _current_db_disk_size()
    required = max(estimated_db * 2, 1024 * 1024) + MIN_FREE_BYTES_BUFFER
    if usage.free < required:
        free_mb = usage.free / 1024 / 1024
        need_mb = required / 1024 / 1024
        raise TransferError(
            f"本机剩余磁盘空间不足（剩余 {free_mb:.0f} MB，至少需要 {need_mb:.0f} MB），已取消创建还原点。"
        )


def _is_managed_table(name: str) -> bool:
    if not name or name.startswith("sqlite_"):
        return False
    return not (name == _FTS_TABLE or name.startswith(_FTS_PREFIX))


def _snapshot_counts(conn: sqlite3.Connection) -> dict[str, int]:
    tables = {row[0] for row in conn.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall()}

    def _cnt(table: str) -> int:
        if table not in tables:
            return 0
        row = conn.execute(f'SELECT COUNT(*) FROM "{table}"').fetchone()
        return int(row[0]) if row else 0

    return {
        "papers": _cnt(PAPER_TABLE),
        "questions": _cnt(QUESTION_TABLE),
        "publications": _cnt(PUBLICATION_TABLE),
        "tags": _cnt(TAG_TABLE),
    }


def _live_counts() -> dict[str, int]:
    connection.ensure_connection()
    raw = getattr(connection, "connection", None)
    if raw is None:
        return {"papers": 0, "questions": 0, "publications": 0, "tags": 0}
    return _snapshot_counts(raw)


def _read_entry(meta_path: Path) -> dict[str, Any] | None:
    stem = meta_path.stem
    if not _VALID_ID_RE.match(stem):
        return None
    db_path = meta_path.with_suffix(".sqlite3")
    if not db_path.is_file():
        return None
    try:
        raw = json.loads(meta_path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    if not isinstance(raw, dict):
        return None
    kind = str(raw.get("kind") or KIND_MANUAL)
    if kind not in VALID_KINDS:
        kind = KIND_MANUAL
    try:
        size = int(db_path.stat().st_size)
    except OSError:
        size = int(raw.get("size") or 0)
    raw_counts = raw.get("counts")
    counts: dict[str, Any] = raw_counts if isinstance(raw_counts, dict) else {}
    return {
        "id": stem,
        "label": _sanitize_label(raw.get("label"), kind=kind),
        "kind": kind,
        "created_at": str(raw.get("created_at") or ""),
        "app_version": str(raw.get("app_version") or ""),
        "size": max(0, size),
        "counts": {
            "papers": int(counts.get("papers") or 0),
            "questions": int(counts.get("questions") or 0),
            "publications": int(counts.get("publications") or 0),
            "tags": int(counts.get("tags") or 0),
        },
    }


def _scan_entries() -> list[dict[str, Any]]:
    root = restore_points_root()
    if not root.is_dir():
        return []
    items: list[dict[str, Any]] = []
    for meta_path in root.glob("rp-*.json"):
        entry = _read_entry(meta_path)
        if entry is not None:
            items.append(entry)
    items.sort(key=lambda item: (item["created_at"], item["id"]), reverse=True)
    return items


def _remove_point_files(point_id: str) -> int:
    db_path, meta_path = _point_paths(point_id)
    freed = 0
    for target in (db_path, meta_path):
        try:
            if target.is_file():
                freed += max(0, int(target.stat().st_size))
                target.unlink()
        except OSError:
            continue
    return freed


def _prune_locked(*, max_count: int, keep_ids: set[str] | None = None) -> int:
    """按保留上限清理超出数量的旧还原点；手动还原点按上限裁剪，恢复前自动留档最多保留 1 份。"""
    protected = keep_ids or set()
    entries = _scan_entries()
    pruned = 0

    manual = [item for item in entries if item["kind"] == KIND_MANUAL]
    kept_manual = 0
    for item in manual:
        if item["id"] in protected:
            kept_manual += 1
            continue
        if kept_manual < max_count:
            kept_manual += 1
            continue
        _remove_point_files(item["id"])
        pruned += 1

    pre_restore = [item for item in entries if item["kind"] == KIND_PRE_RESTORE]
    kept_pre = 0
    for item in pre_restore:
        if item["id"] in protected:
            kept_pre += 1
            continue
        if kept_pre < 1:
            kept_pre += 1
            continue
        _remove_point_files(item["id"])
        pruned += 1

    return pruned


def list_restore_points() -> dict[str, Any]:
    """列出当前所有本机还原点及空间占用统计（只读）。"""
    items = _scan_entries()
    max_count = load_max_count()
    total_size = sum(int(item["size"]) for item in items)
    manual_count = sum(1 for item in items if item["kind"] == KIND_MANUAL)
    return {
        "items": items,
        "max_count": max_count,
        "manual_count": manual_count,
        "total_size": total_size,
        "current_db_size": _current_db_disk_size(),
    }


def _connect_ro(path: Path) -> sqlite3.Connection:
    return sqlite3.connect(f"{path.resolve().as_uri()}?mode=ro", uri=True)


def _create_restore_point_locked(
    label: str = "", *, kind: str = KIND_MANUAL, keep_ids: set[str] | None = None
) -> dict[str, Any]:
    if kind not in VALID_KINDS:
        raise TransferError("不支持的还原点类型。")
    root = restore_points_root()
    root.mkdir(parents=True, exist_ok=True)
    _check_disk_space(root)

    clean_label = _sanitize_label(label, kind=kind)
    point_id = f"rp-{time.strftime('%Y%m%d-%H%M%S')}-{uuid.uuid4().hex[:6]}"
    temp_db = root / f".{point_id}.sqlite3.part"
    temp_meta = root / f".{point_id}.json.part"
    final_db, final_meta = _point_paths(point_id)

    try:
        library_transfer._snapshot_database(temp_db)
        with contextlib.closing(_connect_ro(temp_db)) as check:
            if check.execute("PRAGMA quick_check").fetchone() != ("ok",):
                raise TransferError("还原点校验未通过，已自动清理半成品，未影响题库。")
            counts = _snapshot_counts(check)
        size = int(temp_db.stat().st_size)
        entry: dict[str, Any] = {
            "id": point_id,
            "label": clean_label,
            "kind": kind,
            "created_at": timezone.now().isoformat(),
            "app_version": APP_VERSION,
            "size": size,
            "counts": counts,
        }
        temp_meta.write_text(json.dumps(entry, ensure_ascii=False, indent=2), encoding="utf-8")
        os.replace(temp_db, final_db)
        os.replace(temp_meta, final_meta)
    except Exception:
        temp_db.unlink(missing_ok=True)
        temp_meta.unlink(missing_ok=True)
        if not final_meta.exists():
            final_db.unlink(missing_ok=True)
        raise

    max_count = load_max_count()
    protected = set(keep_ids or set())
    protected.add(point_id)
    pruned = _prune_locked(max_count=max_count, keep_ids=protected)
    listing = list_restore_points()
    return {
        "point": entry,
        "pruned": pruned,
        "max_count": listing["max_count"],
        "manual_count": listing["manual_count"],
        "total_size": listing["total_size"],
        "current_db_size": listing["current_db_size"],
        "items": listing["items"],
    }


def create_restore_point(label: str = "") -> dict[str, Any]:
    """手动创建一个本机轻量还原点（仅数据库快照，不复制原卷大图）。"""
    with library_transfer._backup_lock():
        return _create_restore_point_locked(label=label, kind=KIND_MANUAL)


def update_config(max_count: Any) -> dict[str, Any]:
    """修改手动还原点保留上限（1～5 份），若调低则立即清理超出部分。"""
    clean = _normalize_max_count(max_count)
    with library_transfer._backup_lock():
        _save_max_count(clean)
        pruned = _prune_locked(max_count=clean)
    listing = list_restore_points()
    return {**listing, "pruned": pruned}


def delete_restore_point(point_id: str) -> dict[str, Any]:
    """删除指定的单个本机还原点。"""
    clean = _validate_point_id(point_id)
    with library_transfer._backup_lock():
        db_path, meta_path = _point_paths(clean)
        if not db_path.is_file() and not meta_path.is_file():
            raise TransferError("找不到这个还原点，可能已经被删除了。")
        freed = _remove_point_files(clean)
    listing = list_restore_points()
    return {"deleted": clean, "freed_bytes": freed, **listing}


def _schema_signature(conn: sqlite3.Connection) -> tuple[set[tuple[str, str]], dict[str, list[str]]]:
    tables: dict[str, list[str]] = {}
    for (name,) in conn.execute("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").fetchall():
        if not _is_managed_table(name):
            continue
        cols = [row[1] for row in conn.execute(f'PRAGMA table_info("{name}")').fetchall()]
        tables[name] = cols
    migrations: set[tuple[str, str]] = set()
    if "django_migrations" in tables:
        for app, name in conn.execute('SELECT app, name FROM "django_migrations"').fetchall():
            migrations.add((str(app), str(name)))
    return migrations, tables


def _check_snapshot_compatibility(
    snap: sqlite3.Connection, live: sqlite3.Connection
) -> tuple[bool, str, dict[str, list[str]]]:
    try:
        if snap.execute("PRAGMA quick_check").fetchone() != ("ok",):
            raise TransferError("这个还原点文件已损坏，无法恢复。")
        if snap.execute("PRAGMA foreign_key_check").fetchall():
            raise TransferError("这个还原点存在外键损坏，已阻止恢复，本机题库保持原样。")
        snap_migrations, snap_tables = _schema_signature(snap)
    except sqlite3.Error as exc:
        raise TransferError("这个还原点文件已损坏，无法读取。") from exc

    live_migrations, live_tables = _schema_signature(live)
    if snap_migrations != live_migrations or set(snap_tables) != set(live_tables):
        return False, "这个还原点与当前软件版本的数据库结构不同，不能直接回退。", {}
    for table, cols in live_tables.items():
        if set(snap_tables.get(table) or []) != set(cols):
            return False, f"数据表 {table} 结构已随版本变更，不能直接回退。", {}
    return True, "", live_tables


def inspect_restore_point(point_id: str) -> dict[str, Any]:
    """恢复前先核对：检查完整性、版本兼容性，并给出当前题库与还原点的数量对比。"""
    clean = _validate_point_id(point_id)
    db_path, meta_path = _point_paths(clean)
    if not db_path.is_file():
        raise TransferError("找不到这个还原点文件。")
    entry = _read_entry(meta_path)
    if entry is None:
        raise TransferError("这个还原点的说明文件损坏，无法读取。")

    connection.ensure_connection()
    raw = getattr(connection, "connection", None)
    if raw is None:
        raise TransferError("题库现在没打开着，请重启一次题有据再试。")

    with contextlib.closing(_connect_ro(db_path)) as snap:
        compatible, reason, _ = _check_snapshot_compatibility(snap, raw)
        snap_counts = _snapshot_counts(snap)

    entry["counts"] = snap_counts
    return {
        "point": entry,
        "current_counts": _live_counts(),
        "schema_compatible": compatible,
        "incompatible_reason": reason,
    }


def _has_running_background_jobs() -> bool:
    from .models import FigureJob, LibraryJob

    if FigureJob.objects.filter(status=FigureJob.Status.RUNNING).exists():
        return True
    return bool(LibraryJob.objects.filter(status=LibraryJob.Status.RUNNING).exists())


def _refresh_after_restore() -> None:
    """恢复数据库后立即重建全文索引并清掉内存缓存，确保页面立刻看到恢复后的数据。"""
    from . import library_fts, library_similarity, views

    try:
        library_fts.rebuild_index()
    except Exception:
        pass
    try:
        views.invalidate_paper_detail_cache()
    except Exception:
        pass
    try:
        views._VERDICTS.clear()
    except Exception:
        pass
    try:
        library_similarity.bump_similarity_revision()
    except Exception:
        pass


def restore_from_point(point_id: str) -> dict[str, Any]:
    """把本机数据库原子回退到指定还原点；恢复前先留 1 份「恢复前自动留档」。"""
    clean = _validate_point_id(point_id)
    if _has_running_background_jobs():
        raise TransferError("当前有后台识读或配图任务正在进行，请等任务结束后再恢复还原点。")

    with library_transfer._backup_lock():
        db_path, meta_path = _point_paths(clean)
        if not db_path.is_file():
            raise TransferError("找不到这个还原点文件。")
        target_entry = _read_entry(meta_path)
        if target_entry is None:
            raise TransferError("这个还原点的说明文件损坏，无法恢复。")

        connection.ensure_connection()
        raw = getattr(connection, "connection", None)
        if raw is None:
            raise TransferError("题库现在没打开着，请重启一次题有据再试。")

        # 先验证目标快照完好且结构兼容，再留恢复前保险点。
        with contextlib.closing(_connect_ro(db_path)) as snap:
            compatible, reason, live_tables = _check_snapshot_compatibility(snap, raw)
            if not compatible:
                raise TransferError(reason or "这个还原点与当前软件版本不兼容，不能直接回退。")

        # 创建恢复前保险快照时，显式保护正在恢复的目标还原点不被误删。
        safety_res = _create_restore_point_locked(label="恢复前自动留档", kind=KIND_PRE_RESTORE, keep_ids={clean})
        safety_point = safety_res["point"]

        with contextlib.closing(_connect_ro(db_path)) as snap:
            try:
                snap_sequences = snap.execute("SELECT name, seq FROM sqlite_sequence").fetchall()
            except sqlite3.Error:
                snap_sequences = []

            with transaction.atomic():
                connection.ensure_connection()
                with connection.cursor() as cursor:
                    cursor.execute("PRAGMA defer_foreign_keys = ON")
                    has_live_sequence = bool(
                        cursor.execute(
                            "SELECT 1 FROM sqlite_master WHERE type='table' AND name='sqlite_sequence'"
                        ).fetchone()
                    )
                    table_names = sorted(live_tables.keys())
                    for table in table_names:
                        cursor.execute(f'DELETE FROM "{table}"')
                    for table in table_names:
                        cols = live_tables[table]
                        if not cols:
                            continue
                        quoted = ",".join(f'"{col}"' for col in cols)
                        placeholders = ",".join("%s" for _ in cols)
                        snap_cursor = snap.execute(f'SELECT {quoted} FROM "{table}"')
                        while True:
                            batch = snap_cursor.fetchmany(1000)
                            if not batch:
                                break
                            cursor.executemany(f'INSERT INTO "{table}" ({quoted}) VALUES ({placeholders})', batch)
                    if has_live_sequence:
                        cursor.execute("DELETE FROM sqlite_sequence")
                        if snap_sequences:
                            cursor.executemany(
                                "INSERT INTO sqlite_sequence (name, seq) VALUES (%s, %s)", snap_sequences
                            )
                    fk_errors = cursor.execute("PRAGMA foreign_key_check").fetchall()
                    if fk_errors:
                        raise TransferError("还原点外键校验未通过，已自动回滚，本机题库保持原样。")

        # 恢复已提交，若刚才恢复的是旧的「恢复前自动留档」，此时可以安全收口，只留新生成的这一份保险档。
        _prune_locked(max_count=load_max_count(), keep_ids={safety_point["id"]})

    _refresh_after_restore()
    listing = list_restore_points()
    return {"restored": target_entry, "safety_point": safety_point, "counts": _live_counts(), **listing}
