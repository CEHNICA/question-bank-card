"""P0 数据库 WAL 一致性、在线备份、文件身份监控与优雅停机测试。"""

from __future__ import annotations

import contextlib
import json
import os
import shutil
import sqlite3
import tempfile
import uuid
from pathlib import Path
from unittest.mock import patch

from django.db import connection
from django.test import SimpleTestCase, TestCase, override_settings

from . import app_update, sqlite_safety
from .models import WhiteboardBoard


class SqliteSafetyUnitTests(SimpleTestCase):
    """脱离 Django 事务块，直接验证真实磁盘 WAL 文件的在线备份、Checkpoint 与 inode 监控。"""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.db_path = self.root / "db.sqlite3"
        with contextlib.closing(sqlite3.connect(self.db_path)) as conn:
            conn.execute("PRAGMA journal_mode=WAL")
            conn.execute("PRAGMA wal_autocheckpoint=0")
            conn.execute("CREATE TABLE boards (id TEXT PRIMARY KEY, strokes INTEGER NOT NULL)")
            conn.execute("INSERT INTO boards (id, strokes) VALUES ('b1', 10)")
            conn.commit()
            conn.execute("PRAGMA wal_checkpoint(TRUNCATE)")

    def tearDown(self):
        self.tmp.cleanup()

    def test_online_backup_captures_uncheckpointed_wal_commits(self):
        """WAL 未合入主文件时，online_sqlite_backup 必须完整捕获所有已提交记录。"""
        writer = sqlite3.connect(self.db_path)
        try:
            writer.execute("PRAGMA journal_mode=WAL")
            writer.execute("PRAGMA wal_autocheckpoint=0")
            writer.execute("INSERT INTO boards (id, strokes) VALUES ('b2', 478)")
            writer.commit()

            # 证明此时数据尚未合入主文件（immutable 只读看不到 b2）
            with contextlib.closing(
                sqlite3.connect(f"{self.db_path.as_uri()}?mode=ro&immutable=1", uri=True)
            ) as imm_conn:
                imm_count = imm_conn.execute("SELECT COUNT(*) FROM boards").fetchone()[0]
            self.assertEqual(imm_count, 1)

            backup_path = self.root / "backups" / "online.sqlite3"
            sqlite_safety.online_sqlite_backup(self.db_path, backup_path)

            with contextlib.closing(sqlite3.connect(backup_path)) as bk_conn:
                self.assertEqual(bk_conn.execute("PRAGMA integrity_check").fetchone()[0], "ok")
                rows = dict(bk_conn.execute("SELECT id, strokes FROM boards").fetchall())
            self.assertEqual(rows, {"b1": 10, "b2": 478})
        finally:
            writer.close()

    def test_app_update_backup_uses_online_backup_and_preserves_wal(self):
        """升级前数据库备份不能再遗漏 WAL 中尚未 checkpoint 的白板写入。"""
        writer = sqlite3.connect(self.db_path)
        try:
            writer.execute("PRAGMA journal_mode=WAL")
            writer.execute("PRAGMA wal_autocheckpoint=0")
            writer.execute("INSERT INTO boards (id, strokes) VALUES ('b3', 99)")
            writer.commit()

            with override_settings(
                DATABASES={"default": {"ENGINE": "django.db.backends.sqlite3", "NAME": str(self.db_path)}}
            ):
                app_update._backup_database()

            backups = list((self.root / "backups").glob("before-update-*.sqlite3"))
            self.assertEqual(len(backups), 1)
            with contextlib.closing(sqlite3.connect(backups[0])) as bk_conn:
                rows = dict(bk_conn.execute("SELECT id, strokes FROM boards").fetchall())
            self.assertEqual(rows, {"b1": 10, "b3": 99})
        finally:
            writer.close()

    def test_checkpoint_database_file_merges_and_truncates_wal(self):
        """退出收尾 TRUNCATE checkpoint 后，主单文件必须含全部写入且 WAL 归零。"""
        with contextlib.closing(sqlite3.connect(self.db_path)) as writer:
            writer.execute("PRAGMA journal_mode=WAL")
            writer.execute("PRAGMA wal_autocheckpoint=0")
            writer.execute("INSERT INTO boards (id, strokes) VALUES ('b4', 321)")
            writer.commit()

        result = sqlite_safety.checkpoint_database_file(self.db_path, mode="TRUNCATE", verify_quick_check=True)
        self.assertTrue(result["ok"])
        self.assertTrue(result["quick_check_ok"])
        self.assertEqual(result["wal_bytes_after"], 0)

        with contextlib.closing(
            sqlite3.connect(f"{self.db_path.as_uri()}?mode=ro&immutable=1", uri=True)
        ) as imm_conn:
            rows = dict(imm_conn.execute("SELECT id, strokes FROM boards").fetchall())
        self.assertEqual(rows, {"b1": 10, "b4": 321})

    def test_detect_external_file_replacement_closes_stale_connection(self):
        """磁盘 db.sqlite3 被外部替换（inode 变更）时，应主动关闭旧连接以防视图分裂。"""
        class _FakeConn:
            vendor = "sqlite"
            closed = False

            def __init__(self, path: Path):
                self.settings_dict = {"NAME": str(path)}

            def close(self):
                self.closed = True

        fake = _FakeConn(self.db_path)
        sqlite_safety.record_database_identity(self.db_path)
        self.assertTrue(sqlite_safety.ensure_connection_matches_disk(fake))
        self.assertFalse(fake.closed)

        # 用新创建的独立文件原子替换，使操作系统 inode 改变
        replacement = self.root / "replacement.sqlite3"
        shutil.copy2(self.db_path, replacement)
        os.replace(replacement, self.db_path)

        matched = sqlite_safety.ensure_connection_matches_disk(fake)
        self.assertFalse(matched)
        self.assertTrue(fake.closed)


class InternalCheckpointEndpointTests(TestCase):
    """验证内部停机刷盘接口严格校验回环 Token 且不破坏白板读写。"""

    def test_internal_checkpoint_rejects_missing_or_wrong_token(self):
        with patch.dict(os.environ, {"QB_SHUTDOWN_TOKEN": "secret-token-xyz"}):
            resp_missing = self.client.post("/api/internal/checkpoint")
            self.assertEqual(resp_missing.status_code, 403)

            resp_wrong = self.client.post(
                "/api/internal/checkpoint",
                HTTP_X_TIYOUJU_SHUTDOWN_TOKEN="wrong-token",
            )
            self.assertEqual(resp_wrong.status_code, 403)

            resp_ok = self.client.post(
                "/api/internal/checkpoint",
                HTTP_X_TIYOUJU_SHUTDOWN_TOKEN="secret-token-xyz",
            )
            self.assertEqual(resp_ok.status_code, 200)
            self.assertTrue(resp_ok.json()["ok"])

    def test_whiteboard_create_save_delete_triggers_safety_hooks(self):
        """白板创建、保存、删除正常执行并调用一致性检查与被动 checkpoint。"""
        with (
            patch.object(sqlite_safety, "ensure_connection_matches_disk", wraps=sqlite_safety.ensure_connection_matches_disk) as m_ident,
            patch.object(sqlite_safety, "maybe_passive_checkpoint", wraps=sqlite_safety.maybe_passive_checkpoint) as m_ckpt,
        ):
            r_create = self.client.post(
                "/api/whiteboards",
                data=json.dumps({"title": "一致性验证页", "paper_style": "blank"}),
                content_type="application/json",
                HTTP_X_QB_REQUEST="1",
            )
            self.assertEqual(r_create.status_code, 201)
            board_id = r_create.json()["board"]["id"]
            self.assertGreaterEqual(m_ckpt.call_count, 1)
            self.assertTrue(m_ckpt.call_args.kwargs.get("force"))

            r_put = self.client.put(
                f"/api/whiteboards/{board_id}",
                data=json.dumps({"stroke_count": 42}),
                content_type="application/json",
                HTTP_X_QB_REQUEST="1",
            )
            self.assertEqual(r_put.status_code, 200)
            self.assertEqual(WhiteboardBoard.objects.get(pk=uuid.UUID(board_id)).stroke_count, 42)

            r_del = self.client.delete(f"/api/whiteboards/{board_id}", HTTP_X_QB_REQUEST="1")
            self.assertEqual(r_del.status_code, 200)
            self.assertFalse(WhiteboardBoard.objects.filter(pk=uuid.UUID(board_id)).exists())
            self.assertGreaterEqual(m_ident.call_count, 3)
            self.assertTrue(m_ckpt.call_args.kwargs.get("force"))
