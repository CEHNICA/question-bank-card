"""大试卷详情接口高性能快照与缓存协商测试。

测试关键目标：
  1. 首次访问生成快照，第二次访问直接命中内存快照返回预压缩 JSON
  2. 携带 If-None-Match 命中时快速返回 304 Not Modified
  3. 试卷改名或题目版本递增后，快照自动失效并重新生成
  4. source_images 切片元数据缓存正常命中与复用
"""

import json
from unittest import mock

from django.test import RequestFactory, TestCase

from core import pipeline, source_images, views
from core.models import Paper, Question


class PaperDetailPerfTests(TestCase):
    def setUp(self):
        super().setUp()
        self.factory = RequestFactory()
        views.invalidate_paper_detail_cache()
        source_images._CROP_META_CACHE.clear()
        self.paper = Paper.objects.create(
            filename="test_paper.pdf", task_name="性能测试试卷", kind="pdf", status=Paper.Status.READY
        )
        for i in range(5):
            Question.objects.create(
                paper=self.paper,
                number=i + 1,
                stem=f"这是第 {i + 1} 道测试题目的题干",
                state=Question.State.YELLOW,
                content_revision=1,
            )

    def tearDown(self):
        views.invalidate_paper_detail_cache()
        source_images._CROP_META_CACHE.clear()
        super().tearDown()

    def test_paper_detail_cache_and_etag(self):
        """测试首次生成快照、二次命中快照以及 304 条件协商。"""
        # 1. 首次访问
        request1 = self.factory.get(f"/api/papers/{self.paper.id}")
        resp1 = views.paper_detail(request1, self.paper.id)
        self.assertEqual(resp1.status_code, 200)
        self.assertIn("ETag", resp1.headers)
        etag = resp1.headers["ETag"]
        data1 = json.loads(resp1.content)
        self.assertEqual(len(data1["questions"]), 5)

        # 2. 第二次访问：命中快照
        request2 = self.factory.get(f"/api/papers/{self.paper.id}")
        resp2 = views.paper_detail(request2, self.paper.id)
        self.assertEqual(resp2.status_code, 200)
        self.assertEqual(resp2.headers["ETag"], etag)
        data2 = json.loads(resp2.content)
        self.assertEqual(data1, data2)

        # 3. 带 If-None-Match：返回 304（包括 GZipMiddleware 改写后的弱 ETag W/"..."）
        request3 = self.factory.get(f"/api/papers/{self.paper.id}", HTTP_IF_NONE_MATCH=etag)
        resp3 = views.paper_detail(request3, self.paper.id)
        self.assertEqual(resp3.status_code, 304)
        self.assertEqual(resp3.headers.get("Cache-Control"), "no-cache")

        request4 = self.factory.get(f"/api/papers/{self.paper.id}", HTTP_IF_NONE_MATCH=f"W/{etag}")
        resp4 = views.paper_detail(request4, self.paper.id)
        self.assertEqual(resp4.status_code, 304)
        self.assertEqual(resp4.headers.get("Cache-Control"), "no-cache")

    def test_papers_list_cache_and_weak_etag_304(self):
        """测试 /api/papers 列表快照缓存、弱 ETag 304 协商及题卡变更后自动失效。"""
        resp1 = views.papers(self.factory.get("/api/papers"))
        self.assertEqual(resp1.status_code, 200)
        self.assertIn("ETag", resp1.headers)
        self.assertEqual(resp1.headers.get("Cache-Control"), "no-cache")
        etag = resp1.headers["ETag"]

        # 携带弱 ETag（GZipMiddleware 常见格式）直接返回 304
        resp304 = views.papers(self.factory.get("/api/papers", HTTP_IF_NONE_MATCH=f"W/{etag}"))
        self.assertEqual(resp304.status_code, 304)
        self.assertEqual(resp304.headers.get("ETag"), etag)
        self.assertEqual(resp304.headers.get("Cache-Control"), "no-cache")

        # 题目状态变更后 ETag 自动更新，旧 ETag 不再命中 304
        first_q = self.paper.questions.first()
        first_q.state = Question.State.GREEN
        first_q.save()
        resp2 = views.papers(self.factory.get("/api/papers", HTTP_IF_NONE_MATCH=f"W/{etag}"))
        self.assertEqual(resp2.status_code, 200)
        self.assertNotEqual(resp2.headers["ETag"], etag)

        # slim 模式也支持条件协商 304
        slim1 = views.papers(self.factory.get("/api/papers?slim=1"))
        self.assertEqual(slim1.status_code, 200)
        slim304 = views.papers(self.factory.get("/api/papers?slim=1", HTTP_IF_NONE_MATCH=f"W/{slim1.headers['ETag']}"))
        self.assertEqual(slim304.status_code, 304)

    def test_paper_detail_invalidation_on_question_change(self):
        """测试题目版本变更后，快照自动失效并生成新 ETag。"""
        # 生成初始快照
        request1 = self.factory.get(f"/api/papers/{self.paper.id}")
        resp1 = views.paper_detail(request1, self.paper.id)
        old_etag = resp1.headers["ETag"]

        # 修改其中一道题目的 revision
        first_q = self.paper.questions.first()
        first_q.content_revision += 1
        first_q.save()

        # 再次请求，指纹变化，ETag 必须更新且内容重新生成
        request2 = self.factory.get(f"/api/papers/{self.paper.id}")
        resp2 = views.paper_detail(request2, self.paper.id)
        self.assertEqual(resp2.status_code, 200)
        new_etag = resp2.headers["ETag"]
        self.assertNotEqual(old_etag, new_etag)

        # 使用旧 ETag 请求，不再能命中 304
        request3 = self.factory.get(f"/api/papers/{self.paper.id}", HTTP_IF_NONE_MATCH=old_etag)
        resp3 = views.paper_detail(request3, self.paper.id)
        self.assertEqual(resp3.status_code, 200)
        self.assertEqual(resp3.headers["ETag"], new_etag)

    def test_background_figure_pending_updates_etag_and_payload(self):
        """后台补图只改题目字段时，快照也必须失效，前端才能刷出新配图。"""
        request = self.factory.get(f"/api/papers/{self.paper.id}")
        first = views.paper_detail(request, self.paper.id)
        old_etag = first.headers["ETag"]
        card = next(
            item for item in json.loads(first.content)["questions"] if item["id"] == self.paper.questions.first().id
        )
        self.assertFalse(card["parallel_figure_pending"])

        question = self.paper.questions.order_by("id").first()
        pipeline._mark_parallel_figure_pending(question.pk)

        pending = views.paper_detail(self.factory.get(f"/api/papers/{self.paper.id}"), self.paper.id)
        self.assertNotEqual(pending.headers["ETag"], old_etag)
        card = next(item for item in json.loads(pending.content)["questions"] if item["id"] == question.pk)
        self.assertTrue(card["parallel_figure_pending"])
        self.assertIn(pipeline.FLAG_PARALLEL_FIGURE_PENDING, card["flags"])

        # The real follow-up finishes by attaching figures, not by merely
        # clearing the note.  This second read used to hit the cached
        # "still extracting" payload even though the card already had its
        # picture; the teacher then saw the yellow note forever.
        pipeline._attach_parallel_blocks(question.pk, [{"type": "image", "page_idx": 0, "bbox": [100, 120, 500, 420]}])
        attached = views.paper_detail(self.factory.get(f"/api/papers/{self.paper.id}"), self.paper.id)
        self.assertNotEqual(attached.headers["ETag"], pending.headers["ETag"])
        card = next(item for item in json.loads(attached.content)["questions"] if item["id"] == question.pk)
        self.assertEqual(len(card["figures"]), 1)
        self.assertFalse(card["parallel_figure_pending"])
        self.assertNotIn(pipeline.FLAG_PARALLEL_FIGURE_PENDING, card["flags"])

    def test_renumber_invalidates_etag(self):
        """测试题号变更后，指纹与 ETag 自动更新。"""
        request1 = self.factory.get(f"/api/papers/{self.paper.id}")
        resp1 = views.paper_detail(request1, self.paper.id)
        old_etag = resp1.headers["ETag"]

        first_q = self.paper.questions.first()
        first_q.number = 99
        first_q.save()

        request2 = self.factory.get(f"/api/papers/{self.paper.id}")
        resp2 = views.paper_detail(request2, self.paper.id)
        self.assertNotEqual(old_etag, resp2.headers["ETag"])

    def test_processing_paper_bypasses_cache(self):
        """测试解析/处理中的试卷不走静态快照缓存。"""
        self.paper.status = Paper.Status.PARSING
        self.paper.save()

        request = self.factory.get(f"/api/papers/{self.paper.id}")
        resp = views.paper_detail(request, self.paper.id)
        self.assertEqual(resp.status_code, 200)
        self.assertNotIn("ETag", resp.headers)
        self.assertNotIn(str(self.paper.id), views._PAPER_DETAIL_CACHE)

    def test_paper_detail_cache_capacity_bound(self):
        """测试详情快照缓存具备容量上限（最多 32 份），防止内存无限膨胀。"""
        views.invalidate_paper_detail_cache()
        for i in range(35):
            p = Paper.objects.create(
                filename=f"paper_{i}.pdf", task_name=f"试卷 {i}", kind="pdf", status=Paper.Status.READY
            )
            req = self.factory.get(f"/api/papers/{p.id}")
            views.paper_detail(req, p.id)

        self.assertLessEqual(len(views._PAPER_DETAIL_CACHE), 32)
