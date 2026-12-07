"""本机轻量还原点测试：手动创建、上限裁剪、安全隔离、预检与原子恢复。"""

from __future__ import annotations

import json
import shutil
import sqlite3
import tempfile
from pathlib import Path
from unittest import mock

from django.test import Client, TestCase

from . import library_fts, library_transfer, restore_points
from .models import FigureJob, LibraryTag, Paper, PublishedQuestion, Question

LOCAL_HEADERS = {"HTTP_X_QB_REQUEST": "1"}


class RestorePointsTests(TestCase):
    def setUp(self) -> None:
        self.client = Client()
        self.tmp = Path(self.enterClassContext(tempfile.TemporaryDirectory()))
        self.root = self.tmp / "data"
        self.root.mkdir(parents=True, exist_ok=True)
        patch = mock.patch.object(library_transfer, "data_root", return_value=self.root)
        patch.start()
        self.addCleanup(patch.stop)

    def _seed_sample_question(
        self, title: str = "高三模拟卷", stem: str = "已知函数 f(x)=x^2。"
    ) -> tuple[Paper, Question, PublishedQuestion]:
        paper = Paper.objects.create(
            filename=f"{title}.pdf",
            task_name=title,
            kind="pdf",
            sha256=f"{title}-sha256".ljust(64, "0")[:64],
            source_path=str(self.root / f"{title}.pdf"),
        )
        question = Question.objects.create(
            paper=paper, number=1, stem=stem, answer="A", analysis="略", state=Question.State.GREEN
        )
        pub = PublishedQuestion.objects.create(
            paper=paper,
            question=question,
            source_filename=paper.filename,
            number=1,
            question_type="single_choice",
            version=1,
            content={"stem": stem, "answer": "A", "analysis": "略"},
            search_text=stem,
            content_hash=f"hash-{paper.pk.hex[:12]}",
            status=PublishedQuestion.Status.PUBLISHED,
        )
        return paper, question, pub

    def test_create_list_and_prune_by_default_and_custom_max_count(self):
        self._seed_sample_question()

        ids = []
        for idx in range(4):
            resp = self.client.post(
                "/api/backup/restore-points",
                data=json.dumps({"label": f"节点 {idx + 1}"}),
                content_type="application/json",
                **LOCAL_HEADERS,
            )
            self.assertEqual(resp.status_code, 200)
            body = resp.json()
            ids.append(body["point"]["id"])
            self.assertEqual(body["max_count"], 3)

        listing = self.client.get("/api/backup/restore-points").json()
        self.assertEqual(listing["manual_count"], 3)
        self.assertEqual(len(listing["items"]), 3)
        self.assertEqual([item["label"] for item in listing["items"]], ["节点 4", "节点 3", "节点 2"])
        self.assertGreater(listing["total_size"], 0)
        # 最旧的第 1 个已被自动清理
        self.assertFalse((restore_points.restore_points_root() / f"{ids[0]}.sqlite3").exists())

        # 将上限调为 1 份，应立即清理超出上限的 2 个旧点
        cfg_resp = self.client.post(
            "/api/backup/restore-points/config",
            data=json.dumps({"max_count": 1}),
            content_type="application/json",
            **LOCAL_HEADERS,
        )
        self.assertEqual(cfg_resp.status_code, 200)
        cfg_body = cfg_resp.json()
        self.assertEqual(cfg_body["max_count"], 1)
        self.assertEqual(cfg_body["pruned"], 2)
        self.assertEqual(len(cfg_body["items"]), 1)
        self.assertEqual(cfg_body["items"][0]["label"], "节点 4")

        # 非法上限会被拒绝
        for bad in (0, 6, True, "abc"):
            bad_resp = self.client.post(
                "/api/backup/restore-points/config",
                data=json.dumps({"max_count": bad}),
                content_type="application/json",
                **LOCAL_HEADERS,
            )
            self.assertEqual(bad_resp.status_code, 400)

    def test_restore_points_excluded_from_backup_bundle_and_untouched_by_legacy_purge(self):
        self._seed_sample_question()
        created = restore_points.create_restore_point("清理验证")
        point_id = created["point"]["id"]
        db_file = restore_points.restore_points_root() / f"{point_id}.sqlite3"
        self.assertTrue(db_file.is_file())

        # 手动导出的备份包绝不能把还原点打包进去
        bundle_files = list(library_transfer._bundle_files(self.root))
        self.assertFalse(any("restore-points" in path.parts for path in bundle_files))

        # 启动清理历史自动备份压缩包时绝不误删还原点
        legacy_zip = library_transfer.backups_root() / "题有据自动备份-20261020-050000.zip"
        legacy_zip.parent.mkdir(parents=True, exist_ok=True)
        legacy_zip.write_bytes(b"legacy")
        purge_res = library_transfer.purge_legacy_auto_backups()
        self.assertEqual(purge_res["removed"], 1)
        self.assertTrue(db_file.is_file())

    def test_inspect_and_restore_roundtrip_with_safety_point_rollback(self):
        paper1, q1, _pub1 = self._seed_sample_question("原卷一", "原始题干甲")
        tag1 = LibraryTag.objects.create(name="三角函数", kind=LibraryTag.Kind.KNOWLEDGE)

        created = restore_points.create_restore_point("大改目录前")
        point_id = created["point"]["id"]

        # 模拟用户后续做了一堆改动
        q1.stem = "被改坏的题干"
        q1.save(update_fields=["stem"])
        PublishedQuestion.objects.filter(question=q1).update(
            content={"stem": "被改坏的题干", "answer": "A", "analysis": "略"}, search_text="被改坏的题干"
        )
        self._seed_sample_question("后来误加的卷子", "额外题干乙")
        tag1.delete()
        LibraryTag.objects.create(name="临时错误标签", kind=LibraryTag.Kind.CUSTOM)

        # 恢复前先核对差异
        inspect_resp = self.client.post(
            "/api/backup/restore-points/inspect",
            data=json.dumps({"id": point_id}),
            content_type="application/json",
            **LOCAL_HEADERS,
        )
        self.assertEqual(inspect_resp.status_code, 200)
        inspect_body = inspect_resp.json()
        self.assertTrue(inspect_body["schema_compatible"])
        self.assertEqual(inspect_body["current_counts"]["papers"], 2)
        self.assertEqual(inspect_body["point"]["counts"]["papers"], 1)

        # 执行恢复
        restore_resp = self.client.post(
            "/api/backup/restore-points/restore",
            data=json.dumps({"id": point_id}),
            content_type="application/json",
            **LOCAL_HEADERS,
        )
        self.assertEqual(restore_resp.status_code, 200)
        restore_body = restore_resp.json()
        self.assertEqual(Paper.objects.count(), 1)
        self.assertEqual(Question.objects.get(pk=q1.pk).stem, "原始题干甲")
        self.assertTrue(LibraryTag.objects.filter(name="三角函数").exists())
        self.assertFalse(LibraryTag.objects.filter(name="临时错误标签").exists())

        # FTS5 索引已重建且能搜到恢复后的内容
        qs, _engine = library_fts.apply_fts_search(PublishedQuestion.objects.all(), "原始题干甲")
        self.assertEqual(qs.count(), 1)

        # 恢复前自动留了 1 份保险档
        safety = restore_body["safety_point"]
        self.assertEqual(safety["kind"], restore_points.KIND_PRE_RESTORE)
        self.assertEqual(safety["label"], "恢复前自动留档")

        # 若后悔，可从「恢复前自动留档」直接退回修改后的状态，且最终仍只保留 1 份自动留档
        undo_resp = self.client.post(
            "/api/backup/restore-points/restore",
            data=json.dumps({"id": safety["id"]}),
            content_type="application/json",
            **LOCAL_HEADERS,
        )
        self.assertEqual(undo_resp.status_code, 200)
        self.assertEqual(Paper.objects.count(), 2)
        self.assertEqual(Question.objects.get(pk=q1.pk).stem, "被改坏的题干")
        pre_items = [item for item in undo_resp.json()["items"] if item["kind"] == restore_points.KIND_PRE_RESTORE]
        self.assertEqual(len(pre_items), 1)
        self.assertEqual(paper1.pk, Paper.objects.get(task_name="原卷一").pk)

    def test_restore_blocked_when_background_job_is_running(self):
        paper, q, _pub = self._seed_sample_question()
        point_id = restore_points.create_restore_point("任务测试")["point"]["id"]
        FigureJob.objects.create(
            paper=paper, question=q, kind=FigureJob.Kind.CLASSIFY_BIND, status=FigureJob.Status.RUNNING
        )
        resp = self.client.post(
            "/api/backup/restore-points/restore",
            data=json.dumps({"id": point_id}),
            content_type="application/json",
            **LOCAL_HEADERS,
        )
        self.assertEqual(resp.status_code, 400)
        self.assertIn("任务正在进行", resp.json()["error"])

    def test_schema_mismatch_and_corrupt_snapshot_are_rejected_safely(self):
        self._seed_sample_question()
        point_id = restore_points.create_restore_point("版本校验")["point"]["id"]
        db_path = restore_points.restore_points_root() / f"{point_id}.sqlite3"

        # 注入额外迁移记录模拟跨版本不兼容
        conn = sqlite3.connect(db_path)
        conn.execute("INSERT INTO django_migrations (app, name, applied) VALUES ('core', '9999_future', '2026-12-07')")
        conn.commit()
        conn.close()

        inspect_body = restore_points.inspect_restore_point(point_id)
        self.assertFalse(inspect_body["schema_compatible"])
        with self.assertRaises(library_transfer.TransferError):
            restore_points.restore_from_point(point_id)

        # 破坏快照文件
        db_path.write_bytes(b"not-a-sqlite-file")
        with self.assertRaises(library_transfer.TransferError):
            restore_points.inspect_restore_point(point_id)

    def test_failed_create_leaves_no_residue_and_respects_disk_space(self):
        with mock.patch.object(library_transfer, "_snapshot_database", side_effect=RuntimeError("模拟中断")):
            with self.assertRaises(RuntimeError):
                restore_points.create_restore_point("失败测试")
        root = restore_points.restore_points_root()
        leftovers = [p.name for p in root.iterdir()] if root.exists() else []
        self.assertEqual(leftovers, [])

        fake_usage = shutil._ntuple_diskusage(total=100 * 1024 * 1024, used=95 * 1024 * 1024, free=5 * 1024 * 1024)
        with mock.patch.object(shutil, "disk_usage", return_value=fake_usage):
            with self.assertRaises(library_transfer.TransferError) as ctx:
                restore_points.create_restore_point("空间不足测试")
        self.assertIn("剩余磁盘空间不足", str(ctx.exception))

    def test_delete_path_guards_and_access_controls(self):
        self._seed_sample_question()
        point_id = restore_points.create_restore_point("待删除")["point"]["id"]

        # 远程地址不可读
        self.assertEqual(self.client.get("/api/backup/restore-points", REMOTE_ADDR="192.0.2.9").status_code, 403)
        # 缺少 X-QB-Request 头不可写
        self.assertEqual(
            self.client.post(
                "/api/backup/restore-points", data=json.dumps({"label": "x"}), content_type="application/json"
            ).status_code,
            403,
        )
        # 路径穿越编号必须拒绝
        for bad_id in ("../db", "rp-bad", "题有据备份-1"):
            bad = self.client.post(
                "/api/backup/restore-points/delete",
                data=json.dumps({"id": bad_id}),
                content_type="application/json",
                **LOCAL_HEADERS,
            )
            self.assertEqual(bad.status_code, 400)

        # 正常删除并释放空间
        del_resp = self.client.post(
            "/api/backup/restore-points/delete",
            data=json.dumps({"id": point_id}),
            content_type="application/json",
            **LOCAL_HEADERS,
        )
        self.assertEqual(del_resp.status_code, 200)
        self.assertGreater(del_resp.json()["freed_bytes"], 0)
        self.assertEqual(del_resp.json()["items"], [])
