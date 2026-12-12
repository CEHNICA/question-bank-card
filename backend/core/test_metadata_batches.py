"""Bulk metadata edits: clear AI answers and regroup published questions."""

import json
import tempfile
from pathlib import Path

from django.test import TestCase, override_settings
from django.utils import timezone

from . import library
from .models import MetadataUndoBatch, Paper, PublishedQuestion, Question, QuestionGroup


class MetadataBatchTests(TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        override = override_settings(DATA_ROOT=Path(temp.name))
        override.enable()
        self.addCleanup(override.disable)
        self.paper = Paper.objects.create(
            filename="元数据测试.pdf",
            kind="pdf",
            sha256="b" * 64,
            source_path=str(Path(temp.name) / "source.pdf"),
            pages=[{"page_idx": 0, "width": 1000, "height": 1000}],
            status=Paper.Status.READY,
        )
        self.group_a = QuestionGroup.objects.create(
            paper=self.paper, title="例题", sequence=0, page_start=1, page_end=1, metadata={"pages": [0]}
        )
        self.group_b = QuestionGroup.objects.create(
            paper=self.paper, title="概念", sequence=1, page_start=1, page_end=1, metadata={"pages": [0]}
        )

    def published(self, number=1, *, group=None, ai_answer=None, **fields):
        base = {
            "paper": self.paper,
            "group": group or self.group_a,
            "number": number,
            "regions": [{"page_idx": 0, "bbox": [20, 100, 900, 260]}],
            "state": Question.State.GREEN,
            "stem": f"第 {number} 题题干。",
            "question_type": "free_response",
        }
        base.update(fields)
        question = Question.objects.create(**base)
        question = Question.objects.select_related("paper", "group").get(pk=question.pk)
        question.approved = True
        question.approved_at = timezone.now()
        question.approved_content_hash = library.approval_hash(question)
        question.save(update_fields=["approved", "approved_at", "approved_content_hash"])
        question = Question.objects.select_related("paper", "group").get(pk=question.pk)
        publication, _created = library.publish(question)
        if ai_answer is not None:
            publication.extras = {**(publication.extras or {}), "ai_answer": ai_answer}
            publication.save(update_fields=["extras"])
        publication.refresh_from_db()
        question.refresh_from_db()
        return question, publication

    def test_clear_ai_answers_and_undo(self):
        _q1, pub1 = self.published(1, ai_answer={"answer": "1", "engine": "api"})
        _q2, pub2 = self.published(2)
        batch = library.clear_published_ai_answers([pub1, pub2], agent="测试助手", scope={"all": True})
        self.assertEqual(len(batch.items), 1)
        pub1.refresh_from_db()
        self.assertNotIn("ai_answer", pub1.extras or {})
        result = library.undo_metadata_batch(batch.id)
        self.assertEqual(result["restored"], 1)
        pub1.refresh_from_db()
        self.assertEqual(pub1.extras["ai_answer"], {"answer": "1", "engine": "api"})
        again = library.undo_metadata_batch(batch.id)
        self.assertTrue(again["already_undone"])

    def test_clear_endpoint_defaults_to_preview(self):
        _q, pub = self.published(1, ai_answer={"answer": "1"})
        preview = self.client.post(
            "/api/library/ai-answers/clear",
            data=json.dumps({"ids": [str(pub.id)], "agent": "测试助手"}),
            content_type="application/json",
            HTTP_X_QB_REQUEST="1",
        )
        self.assertEqual(preview.status_code, 200)
        self.assertTrue(preview.json()["dry_run"])
        self.assertEqual(preview.json()["count"], 1)
        pub.refresh_from_db()
        self.assertIn("ai_answer", pub.extras or {})

        applied = self.client.post(
            "/api/library/ai-answers/clear",
            data=json.dumps({"ids": [str(pub.id)], "agent": "测试助手", "dry_run": False}),
            content_type="application/json",
            HTTP_X_QB_REQUEST="1",
        )
        self.assertEqual(applied.status_code, 200)
        self.assertTrue(applied.json()["batch_id"])
        pub.refresh_from_db()
        self.assertNotIn("ai_answer", pub.extras or {})
        undone = self.client.post(
            "/api/library/metadata/undo",
            data=json.dumps({"batch_id": applied.json()["batch_id"]}),
            content_type="application/json",
            HTTP_X_QB_REQUEST="1",
        )
        self.assertEqual(undone.status_code, 200)
        pub.refresh_from_db()
        self.assertEqual(pub.extras["ai_answer"], {"answer": "1"})

    def test_regroup_by_id_and_by_new_title_with_undo(self):
        question, pub = self.published(1, group=self.group_a)
        self.assertEqual(pub.content["source_group"]["title"], self.group_a.display_title())

        batch = library.regroup_published([pub], group_id=self.group_b.pk, agent="测试助手")
        question.refresh_from_db()
        pub.refresh_from_db()
        self.assertEqual(question.group_id, self.group_b.pk)
        self.assertEqual(
            pub.content["source_group"],
            {"id": self.group_b.pk, "title": self.group_b.display_title(), "sequence": 1},
        )

        created = library.regroup_published([pub], group_title="填空", agent="测试助手")
        question.refresh_from_db()
        pub.refresh_from_db()
        self.assertEqual(question.group.title, "填空")
        self.assertEqual(pub.content["source_group"]["title"], question.group.display_title())

        library.undo_metadata_batch(created.id)
        question.refresh_from_db()
        pub.refresh_from_db()
        self.assertEqual(question.group_id, self.group_b.pk)
        self.assertEqual(pub.content["source_group"]["title"], self.group_b.display_title())
        self.assertEqual(MetadataUndoBatch.objects.count(), 2)

    def test_regroup_endpoint_and_cross_paper_guard(self):
        _q, pub = self.published(1, group=self.group_a)
        response = self.client.post(
            "/api/library/regroup",
            data=json.dumps({"ids": [str(pub.id)], "group_id": self.group_b.pk, "agent": "测试助手"}),
            content_type="application/json",
            HTTP_X_QB_REQUEST="1",
        )
        self.assertEqual(response.status_code, 200)
        pub.refresh_from_db()
        self.assertEqual(pub.content["source_group"]["id"], self.group_b.pk)

        other_paper = Paper.objects.create(
            filename="另一份.pdf",
            kind="pdf",
            sha256="a" * 64,
            source_path=str(Path(self.paper.source_path).with_name("other.pdf")),
            pages=[{"page_idx": 0, "width": 1000, "height": 1000}],
            status=Paper.Status.READY,
        )
        foreign = QuestionGroup.objects.create(paper=other_paper, title="外组", sequence=0)
        rejected = self.client.post(
            "/api/library/regroup",
            data=json.dumps({"ids": [str(pub.id)], "group_id": foreign.pk, "agent": "测试助手"}),
            content_type="application/json",
            HTTP_X_QB_REQUEST="1",
        )
        self.assertEqual(rejected.status_code, 409)
