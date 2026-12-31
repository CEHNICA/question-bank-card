"""资源社区 CLI 子命令：登录态、范围统计、本地打包、上传、任务与取消的协议测试。"""

from __future__ import annotations

from pathlib import Path
from unittest import mock

from django.test import SimpleTestCase

from .test_tiyouju_cli import cli, run_json

PAPER = "f17cfaa8-2c5d-4b0a-a15a-098ca02f47b8"
PUB = "12345678-1234-5678-1234-567812345678"


class CommunityCliTests(SimpleTestCase):
    def setUp(self):
        self.local = mock.Mock(spec=cli.Client)
        self.local.url = "http://127.0.0.1:8790"
        self.local.agent = "当前豆包"
        # 按名称/缩写解析试卷时，后端 papers 列表从这里取。
        self.local.get.return_value = {"papers": [{"id": PAPER, "name": "高一数学期末测试卷"}]}

    def command(self, *args):
        with mock.patch.object(cli, "Client", return_value=self.local):
            return run_json(*args)

    def test_session_is_read_only(self):
        self.local.get.return_value = {
            "connected": True,
            "username": "cehnica",
            "role": "admin",
            "site": "https://community.tiyouju.com/",
        }
        code, result = self.command("community", "session")
        self.assertEqual(code, 0)
        self.assertTrue(result["connected"])
        self.local.get.assert_called_once()
        self.assertIn("session", self.local.get.call_args.args[0])
        self.local.post.assert_not_called()

    def test_counts_resolves_paper_and_posts_scope(self):
        self.local.post.return_value = {
            "published": {"total": 30, "links": 0, "display_name": 0, "note": 0},
            "drafts": {"total": 0},
        }
        code, result = self.command("community", "counts", "--paper", "高一数学期末测试卷")
        self.assertEqual(code, 0)
        self.assertEqual(result["published"]["total"], 30)
        self.local.post.assert_called_once_with("/api/backup/community-counts", {"paper_ids": [PAPER]})

    def test_upload_requires_rights_confirmation(self):
        self.local.post.return_value = {}
        code, result = self.command("community", "upload", "--question", PUB, "--title", "高一数学期末测试卷")
        self.assertEqual(code, 1)
        self.assertIn("确认", result["error"])
        self.local.post.assert_not_called()

    def test_upload_question_payload(self):
        self.local.post.return_value = {"ok": True, "task_id": "t1", "task": {"status": "running"}}
        code, result = self.command(
            "community",
            "upload",
            "--question",
            PUB,
            "--title",
            "高一数学期末测试卷（必修第一册）",
            "--stage",
            "高中",
            "--subject",
            "数学",
            "--year",
            "2026",
            "--tag",
            "集合",
            "--tag",
            "函数",
            "--originality",
            "compiled",
            "--price-yuan",
            "0",
            "--description",
            "desc",
            "--confirm-rights",
            "--source-label",
            "试卷：高一数学期末测试卷（30 题）",
        )
        self.assertEqual(code, 0)
        path, payload = self.local.post.call_args.args
        self.assertEqual(path, "/api/backup/community-upload/start")
        self.assertEqual(payload["share_kind"], "question")
        self.assertEqual(payload["publication_ids"], [PUB])
        self.assertNotIn("paper_ids", payload)
        self.assertTrue(payload["rights_confirmed"])
        self.assertFalse(payload["include_originals"])
        self.assertEqual(payload["share_fields"], [])
        self.assertEqual(payload["tags"], ["集合", "函数"])
        self.assertEqual(payload["title"], "高一数学期末测试卷（必修第一册）")
        self.assertEqual(payload["price_yuan"], "0")
        self.assertFalse(payload["originals_confirmed"])

    def test_upload_collection_share_kind(self):
        self.local.post.return_value = {"ok": True, "task_id": "t2", "task": {"status": "running"}}
        code, _ = self.command("community", "upload", "--paper", PAPER, "--title", "整卷汇编", "--confirm-rights")
        self.assertEqual(code, 0)
        _, payload = self.local.post.call_args.args
        self.assertEqual(payload["share_kind"], "collection")
        self.assertEqual(payload["paper_ids"], [PAPER])
        self.assertNotIn("publication_ids", payload)

    def test_upload_originals_need_originals_confirmation(self):
        code, result = self.command(
            "community", "upload", "--question", PUB, "--title", "带原卷的卷", "--include-originals", "--confirm-rights"
        )
        self.assertEqual(code, 1)
        self.assertIn("原卷版权", result["error"])
        self.local.post.assert_not_called()

    def test_export_packages_paper_locally(self):
        import tempfile

        self.local.post.return_value = {"file": "D:/tmp/pack.zip", "name": "题包", "size": 1234, "questions": 30}
        with tempfile.TemporaryDirectory() as dest:
            code, result = self.command("community", "export", "--paper", PAPER, "--dest", dest)
        self.assertEqual(code, 0)
        path, payload = self.local.post.call_args.args
        self.assertEqual(path, "/api/backup/community-export")
        self.assertEqual(payload["paper_ids"], [PAPER])
        self.assertFalse(payload["include_originals"])
        self.assertEqual(payload["share_fields"], [])
        # 路径在不同机器上可能规范化成短名（如 RUNNER~1），只比对目录名即可。
        self.assertEqual(Path(payload["directory"]).name, Path(dest).name)

    def test_tasks_reads_tasks_and_history(self):
        self.local.get.return_value = {"tasks": [], "history": []}
        code, result = self.command("community", "tasks")
        self.assertEqual(code, 0)
        self.assertIn("tasks", result)
        self.local.post.assert_not_called()

    def test_cancel_posts_task_id(self):
        self.local.post.return_value = {"ok": True, "task": {"status": "cancelled", "title": "整卷汇编"}}
        code, result = self.command("community", "cancel", "t1")
        self.assertEqual(code, 0)
        self.local.post.assert_called_once_with("/api/backup/community-upload/t1/cancel", {})
        self.assertTrue(result["ok"])
