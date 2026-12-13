"""全局同步指纹与活跃发布排序时间戳测试。"""

from __future__ import annotations

import tempfile
from datetime import timedelta
from pathlib import Path

from django.test import Client, TestCase, override_settings
from django.utils import timezone

from . import library, library_folders
from .models import LibraryTag, Paper, PublishedQuestion, Question


class SyncRevisionAndActivitySortTests(TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        self.addCleanup(temp.cleanup)
        override = override_settings(DATA_ROOT=Path(temp.name) / "data")
        override.enable()
        self.addCleanup(override.disable)
        self.client = Client()

    def _get_revision(self) -> dict:
        res = self.client.get("/api/sync/revision", HTTP_X_QB_REQUEST="1")
        self.assertEqual(res.status_code, 200)
        return res.json()

    def _publish(self, paper: Paper, number: int, *, stem: str = "虚构数学题") -> PublishedQuestion:
        q = Question.objects.create(
            paper=paper,
            number=number,
            question_type="free_response",
            state=Question.State.GREEN,
            stem=f"{stem} {number}",
            regions=[{"page_idx": 0, "bbox": [40, 40, 900, 300]}],
        )
        now = timezone.now()
        library.approve(q, now=now, source="human")
        q.save()
        pub, _ = library.publish(q)
        return pub

    def test_sync_revision_tracks_papers_library_folders_and_tags(self):
        res_post = self.client.post("/api/sync/revision", {}, content_type="application/json", HTTP_X_QB_REQUEST="1")
        self.assertEqual(res_post.status_code, 405)

        rev0 = self._get_revision()
        for key in ("papers", "library", "folders", "tags", "combined"):
            self.assertIsInstance(rev0[key], str)
            self.assertTrue(len(rev0[key]) > 0)

        # 1. 创建新试卷 -> papers 与 combined 改变
        paper = Paper.objects.create(
            filename="高一同步测试.pdf",
            kind="pdf",
            sha256="1" * 64,
            status=Paper.Status.READY,
            pages=[{"page_idx": 0, "width": 1000, "height": 1000}],
        )
        rev1 = self._get_revision()
        self.assertNotEqual(rev1["papers"], rev0["papers"])
        self.assertNotEqual(rev1["combined"], rev0["combined"])

        # 2. 发布试题 -> library 与 combined 改变
        pub = self._publish(paper, 1)
        rev2 = self._get_revision()
        self.assertNotEqual(rev2["library"], rev1["library"])
        self.assertNotEqual(rev2["combined"], rev1["combined"])

        # 3. 撤回试题 -> library 再变
        w_res = self.client.post(
            "/api/library/withdraw-batch",
            {"ids": [str(pub.pk)]},
            content_type="application/json",
            HTTP_X_QB_REQUEST="1",
        )
        self.assertEqual(w_res.status_code, 200)
        rev3 = self._get_revision()
        self.assertNotEqual(rev3["library"], rev2["library"])
        self.assertNotEqual(rev3["combined"], rev2["combined"])

        # 4. 修改文件夹树 -> folders 与 combined 改变
        library_folders.mutate({"action": "create", "name": "外部同步文件夹"})
        rev4 = self._get_revision()
        self.assertNotEqual(rev4["folders"], rev3["folders"])
        self.assertNotEqual(rev4["combined"], rev3["combined"])

        # 5. 新增标签 -> tags 与 combined 改变
        LibraryTag.objects.create(name="同步测试标签", kind=LibraryTag.Kind.KNOWLEDGE, levels=["高中"])
        rev5 = self._get_revision()
        self.assertNotEqual(rev5["tags"], rev4["tags"])
        self.assertNotEqual(rev5["combined"], rev4["combined"])

    def test_slim_papers_exposes_latest_published_at_and_strict_counts(self):
        old_time = timezone.now() - timedelta(days=30)
        p_unpublished = Paper.objects.create(
            filename="未入库草稿.pdf", kind="pdf", sha256="2" * 64, status=Paper.Status.READY
        )
        p_reingested = Paper.objects.create(
            filename="重复复用旧卷.pdf",
            kind="pdf",
            sha256="3" * 64,
            status=Paper.Status.READY,
            pages=[{"page_idx": 0, "width": 1000, "height": 1000}],
        )
        Paper.objects.filter(pk=p_reingested.pk).update(created_at=old_time)
        p_reingested.refresh_from_db()

        pub = self._publish(p_reingested, 1)

        res = self.client.get("/api/papers?archived=1&slim=1", HTTP_X_QB_REQUEST="1")
        self.assertEqual(res.status_code, 200)
        by_id = {item["id"]: item for item in res.json()["papers"]}

        unpub_item = by_id[str(p_unpublished.pk)]
        self.assertIsNone(unpub_item["latest_published_at"])
        self.assertEqual(set(unpub_item["counts"].keys()), {"total", "published"})

        reingested_item = by_id[str(p_reingested.pk)]
        self.assertEqual(set(reingested_item["counts"].keys()), {"total", "published"})
        self.assertIsNotNone(reingested_item["latest_published_at"])
        self.assertEqual(reingested_item["latest_published_at"], pub.published_at.isoformat())
        self.assertGreater(reingested_item["latest_published_at"], p_reingested.created_at.isoformat())
