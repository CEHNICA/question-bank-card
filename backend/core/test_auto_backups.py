"""更新与迁移自动备份：共用上限、复用更新前备份、空间检查与设置页清理接口。"""

from __future__ import annotations

import contextlib
import os
import sqlite3
import tempfile
import time
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from django.test import SimpleTestCase, override_settings

from core import auto_backups


def _make_db(path: Path, value: str = "base") -> Path:
    with contextlib.closing(sqlite3.connect(path)) as conn:
        conn.execute("PRAGMA journal_mode=WAL")
        conn.execute("CREATE TABLE sample (id INTEGER PRIMARY KEY, val TEXT)")
        conn.execute("INSERT INTO sample (val) VALUES (?)", (value,))
        conn.commit()
    return path


def _write(path: Path, size: int = 1024, mtime: float | None = None) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(b"x" * size)
    if mtime is not None:
        os.utime(path, (mtime, mtime))
    return path


class AutoBackupHelperTests(SimpleTestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.folder = self.root / "backups"

    def tearDown(self):
        self.tmp.cleanup()

    def test_list_only_update_and_migrate_snapshots_newest_first(self):
        now = time.time()
        _write(self.folder / "before-update-20261220-080000.sqlite3", 100, now - 300)
        _write(self.folder / "pre-migrate-20261223-120000-abcdef12.sqlite3", 200, now - 100)
        _write(self.folder / "before-1.27.0-20261025-023315.sqlite3", 300, now)
        _write(self.folder / "before-3.8.7-workbench-20261201.sqlite3", 300, now)
        _write(self.folder / "before-update-20261220-080000.sqlite3-wal", 50, now)
        items = auto_backups.list_auto_backups(self.folder)
        self.assertEqual(
            [item["name"] for item in items],
            ["pre-migrate-20261223-120000-abcdef12.sqlite3", "before-update-20261220-080000.sqlite3"],
        )
        self.assertEqual([item["kind"] for item in items], ["migrate", "update"])
        self.assertEqual([item["size"] for item in items], [200, 100])
        for item in items:
            self.assertRegex(item["created_at"], r"T\d\d:\d\d:\d\d")
        self.assertEqual(auto_backups.list_auto_backups(self.root / "missing"), [])

    def test_prune_shares_one_limit_across_both_kinds_and_ignores_manual_files(self):
        now = time.time()
        _write(self.folder / "before-update-20261219-080000.sqlite3", 10, now - 500)
        _write(self.folder / "pre-migrate-20261220-080000-11111111.sqlite3", 20, now - 400)
        _write(self.folder / "before-update-20261221-080000.sqlite3", 30, now - 300)
        _write(self.folder / "pre-migrate-20261222-080000-22222222.sqlite3", 40, now - 200)
        _write(self.folder / "before-update-20261223-080000.sqlite3", 50, now - 100)
        manual = _write(self.folder / "before-1.27.0-20261025-023315.sqlite3", 60, now - 900)
        removed = auto_backups.prune_auto_backups(self.folder)
        self.assertEqual(removed, 3)
        remaining = sorted(path.name for path in self.folder.iterdir())
        self.assertEqual(
            remaining,
            [
                "before-1.27.0-20261025-023315.sqlite3",
                "before-update-20261223-080000.sqlite3",
                "pre-migrate-20261222-080000-22222222.sqlite3",
            ],
        )
        self.assertTrue(manual.is_file())
        self.assertEqual(auto_backups.prune_auto_backups(self.folder, keep=1), 1)
        self.assertEqual(len(auto_backups.list_auto_backups(self.folder)), 1)

    def test_fresh_update_backup_only_reuses_recent_non_empty_update_snapshot(self):
        now = 1_800_000_000.0
        stale = _write(self.folder / "before-update-20261220-080000.sqlite3", 100, now - 3600)
        empty = _write(self.folder / "before-update-20261223-120000.sqlite3", 0, now - 10)
        self.assertIsNone(auto_backups.fresh_update_backup(self.folder, now=now))
        migrate = _write(self.folder / "pre-migrate-20261223-120000-abcdef12.sqlite3", 200, now - 10)
        self.assertIsNone(auto_backups.fresh_update_backup(self.folder, now=now))
        fresh = _write(self.folder / "before-update-20261223-120500.sqlite3", 300, now - 5)
        self.assertEqual(auto_backups.fresh_update_backup(self.folder, now=now), fresh)
        self.assertNotEqual(fresh, stale)
        self.assertNotEqual(fresh, empty)
        self.assertNotEqual(fresh, migrate)
        self.assertIsNone(auto_backups.fresh_update_backup(self.folder, max_age_seconds=1, now=now + 10))

    def test_create_migration_backup_reuses_fresh_update_backup(self):
        db = _make_db(self.root / "db.sqlite3")
        recent = _write(self.folder / "before-update-20261223-120000.sqlite3", 123, time.time() - 60)
        result = auto_backups.create_migration_backup(db, self.folder, "abcdef1234567890")
        self.assertEqual(result, recent)
        self.assertEqual(len(list(self.folder.glob("pre-migrate-*.sqlite3"))), 0)

    def test_create_migration_backup_writes_verified_copy_and_prunes(self):
        db = _make_db(self.root / "db.sqlite3", "fresh-value")
        now = time.time()
        _write(self.folder / "before-update-20261219-080000.sqlite3", 10, now - 7200)
        _write(self.folder / "pre-migrate-20261220-080000-11111111.sqlite3", 20, now - 7100)
        result = auto_backups.create_migration_backup(db, self.folder, "abcdef1234567890")
        self.assertIsNotNone(result)
        self.assertTrue(result.name.startswith("pre-migrate-"))
        self.assertTrue(result.name.endswith("-abcdef12.sqlite3"))
        with contextlib.closing(sqlite3.connect(result)) as conn:
            self.assertEqual(conn.execute("SELECT val FROM sample").fetchone(), ("fresh-value",))
        self.assertEqual(len(auto_backups.list_auto_backups(self.folder)), 2)
        self.assertEqual(list(self.folder.glob("*.part")), [])
        self.assertEqual(list(self.folder.glob(".*.part")), [])

    def test_create_migration_backup_missing_database_returns_none(self):
        self.assertIsNone(auto_backups.create_migration_backup(self.root / "none.sqlite3", self.folder, "abcdef12"))
        self.assertFalse(self.folder.exists())

    def test_space_check_reports_needed_and_free_space_in_plain_language(self):
        db = _make_db(self.root / "db.sqlite3")
        with patch.object(
            auto_backups.shutil, "disk_usage", return_value=SimpleNamespace(total=100, used=99, free=1024 * 1024)
        ):
            with self.assertRaises(auto_backups.BackupSpaceError) as caught:
                auto_backups.check_backup_space(db, self.folder, action="更新前备份题库")
        message = str(caught.exception)
        self.assertIn("磁盘剩余空间不足", message)
        self.assertIn("更新前备份题库", message)
        self.assertIn("至少需要", message)
        self.assertIn("现在只剩", message)

    def test_migration_backup_refuses_when_disk_is_nearly_full(self):
        db = _make_db(self.root / "db.sqlite3")
        with patch.object(
            auto_backups.shutil, "disk_usage", return_value=SimpleNamespace(total=100, used=99, free=1024)
        ):
            with self.assertRaises(auto_backups.BackupSpaceError):
                auto_backups.create_migration_backup(db, self.folder, "abcdef1234567890")
        self.assertEqual(list(self.folder.iterdir()) if self.folder.exists() else [], [])

    def test_migration_backup_failure_leaves_no_partial_or_final_file(self):
        db = _make_db(self.root / "db.sqlite3")
        with patch.object(auto_backups.os, "replace", side_effect=OSError("disk full")):
            with self.assertRaises(OSError):
                auto_backups.create_migration_backup(db, self.folder, "abcdef1234567890")
        leftovers = [path.name for path in self.folder.iterdir()] if self.folder.exists() else []
        self.assertEqual(leftovers, [])

    def test_format_size_is_human_readable(self):
        self.assertEqual(auto_backups.format_size(512 * 1024), "512 KB")
        self.assertEqual(auto_backups.format_size(5 * 1024 * 1024), "5.0 MB")
        self.assertEqual(auto_backups.format_size(42 * 1024 * 1024), "42 MB")
        self.assertEqual(auto_backups.format_size(2 * 1024**3), "2.00 GB")


class UpgradeBackupsApiTests(SimpleTestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.database = _make_db(self.root / "db.sqlite3")
        self.folder = self.root / "backups"
        self.settings = override_settings(
            DATA_ROOT=self.root / "data",
            DATABASES={"default": {"ENGINE": "django.db.backends.sqlite3", "NAME": str(self.database)}},
        )
        self.settings.enable()

    def tearDown(self):
        self.settings.disable()
        self.tmp.cleanup()

    def test_get_lists_auto_backups_and_rejects_non_local_requests(self):
        now = time.time()
        _write(self.folder / "before-update-20261223-080000.sqlite3", 2048, now - 20)
        _write(self.folder / "pre-migrate-20261223-090000-abcdef12.sqlite3", 4096, now - 10)
        response = self.client.get("/api/backup/upgrade-backups")
        self.assertEqual(response.status_code, 200)
        payload = response.json()
        self.assertEqual(payload["count"], 2)
        self.assertEqual(payload["max_keep"], 2)
        self.assertEqual(payload["total_size"], 6144)
        self.assertGreater(payload["current_db_size"], 0)
        self.assertEqual([item["kind"] for item in payload["items"]], ["migrate", "update"])
        self.assertEqual(response["Cache-Control"], "no-store")

        remote = self.client.get("/api/backup/upgrade-backups", REMOTE_ADDR="10.0.0.5")
        self.assertEqual(remote.status_code, 403)

    def test_clean_requires_post_guard_and_keeps_latest_one(self):
        now = time.time()
        _write(self.folder / "before-update-20261219-080000.sqlite3", 1000, now - 300)
        _write(self.folder / "pre-migrate-20261220-080000-11111111.sqlite3", 2000, now - 200)
        _write(self.folder / "before-update-20261223-080000.sqlite3", 3000, now - 100)
        _write(self.folder / "before-1.27.0-20261025-023315.sqlite3", 5000, now)

        self.assertEqual(self.client.get("/api/backup/upgrade-backups/clean").status_code, 405)
        self.assertIn(self.client.post("/api/backup/upgrade-backups/clean").status_code, (400, 403))
        response = self.client.post(
            "/api/backup/upgrade-backups/clean", data="{}", content_type="application/json", HTTP_X_QB_REQUEST="1"
        )
        self.assertEqual(response.status_code, 200)
        payload = response.json()
        self.assertEqual(payload["cleaned"], 2)
        self.assertEqual(payload["freed_bytes"], 3000)
        self.assertEqual(payload["count"], 1)
        self.assertEqual(payload["items"][0]["name"], "before-update-20261223-080000.sqlite3")
        self.assertTrue((self.folder / "before-1.27.0-20261025-023315.sqlite3").is_file())

        again = self.client.post(
            "/api/backup/upgrade-backups/clean", data="{}", content_type="application/json", HTTP_X_QB_REQUEST="1"
        )
        self.assertEqual(again.status_code, 200)
        self.assertEqual(again.json()["cleaned"], 0)
        self.assertEqual(again.json()["freed_bytes"], 0)
