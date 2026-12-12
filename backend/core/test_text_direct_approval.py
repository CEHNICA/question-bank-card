"""Batch AI approval is limited to assistant direct-cut text cards."""

import json
import tempfile
from pathlib import Path

from django.test import TestCase, override_settings
from django.utils import timezone

from . import library
from .models import Paper, PublishedQuestion, Question, QuestionGroup


class TextDirectApprovalTests(TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        override = override_settings(DATA_ROOT=Path(temp.name))
        override.enable()
        self.addCleanup(override.disable)
        self.paper = Paper.objects.create(
            filename="直切测试.pdf",
            kind="pdf",
            sha256="c" * 64,
            source_path=str(Path(temp.name) / "source.pdf"),
            pages=[{"page_idx": 0, "width": 1000, "height": 1000}],
            status=Paper.Status.READY,
        )
        self.group = QuestionGroup.objects.create(
            paper=self.paper, title="第1组", sequence=0, page_start=1, page_end=1, metadata={"pages": [0]}
        )

    def card(self, **fields):
        base = {
            "paper": self.paper,
            "group": self.group,
            "number": 1,
            "regions": [{"page_idx": 0, "bbox": [20, 100, 900, 260]}],
            "state": Question.State.YELLOW,
            "stem": "已知 $a=1$，求 $a+1$ 的值。",
            "options": {"A": "1", "B": "2", "C": "3", "D": "4"},
            "question_type": "single_choice",
            "start_source": "assistant",
            "body_mode": "text",
            "processing_mode": "manual",
            "flags": [library.TEXT_DIRECT_FLAG],
        }
        base.update(fields)
        return Question.objects.create(**base)

    def test_dry_run_reports_without_touching_the_card(self):
        question = self.card()
        result = library.approve_text_direct(self.paper, dry_run=True, agent="测试助手")
        self.assertTrue(result["dry_run"])
        self.assertEqual(result["approved"], 0)
        self.assertEqual([item["id"] for item in result["eligible"]], [question.pk])
        question.refresh_from_db()
        self.assertFalse(question.approved)
        self.assertFalse(PublishedQuestion.objects.exists())

    def test_apply_marks_ai_reviewed_and_publishes(self):
        question = self.card()
        result = library.approve_text_direct(self.paper, dry_run=False, agent="测试助手")
        self.assertEqual(result["approved"], 1)
        self.assertEqual(result["published"], 1)
        question.refresh_from_db()
        self.assertTrue(question.approved)
        self.assertEqual(library.approval_source(question), "ai")
        self.assertEqual(question.approval_agent, "测试助手")
        self.assertEqual(question.state, Question.State.GREEN)
        self.assertEqual(question.flags, [])
        publication = PublishedQuestion.objects.get(question_id=question.pk)
        self.assertEqual(publication.status, PublishedQuestion.Status.PUBLISHED)
        self.assertEqual(publication.review_source, "ai")

    def test_cards_with_figures_candidates_or_extra_warnings_are_skipped(self):
        self.card(number=1, figure_candidates=[{"label": "图1"}])
        self.card(number=2, figures=[{"slot": "stem", "page_idx": 0, "bbox": [1, 2, 3, 4]}])
        self.card(number=3, flags=[library.TEXT_DIRECT_FLAG, "跨页，请核对"])
        self.card(number=4, start_source="split")
        self.card(number=5, body_mode="source_image")
        result = library.approve_text_direct(self.paper, dry_run=True, agent="测试助手")
        self.assertEqual(result["eligible"], [])
        self.assertEqual(len(result["skipped"]), 5)

    def test_no_region_external_card_skips_batch_but_publishes_manually(self):
        question = self.card(regions=[], flags=[library.TEXT_DIRECT_FLAG, library.NO_REGION_FLAG])
        result = library.approve_text_direct(self.paper, dry_run=True, agent="测试助手")
        self.assertEqual(result["eligible"], [])
        self.assertIn("无原卷位置", result["skipped"][0]["reason"])

        library.approve(question, now=timezone.now(), source="human")
        question.save()
        publication, created = library.publish(question)
        self.assertTrue(created)
        self.assertEqual(publication.content["sources"], [])

    def test_endpoint_defaults_to_preview_and_rejects_human_approval_source(self):
        question = self.card()
        human = self.client.post(
            f"/api/papers/{self.paper.id}/approve-text-direct",
            data=json.dumps({"by": "human", "agent": "测试"}),
            content_type="application/json",
            HTTP_X_QB_REQUEST="1",
        )
        self.assertEqual(human.status_code, 400)
        preview = self.client.post(
            f"/api/papers/{self.paper.id}/approve-text-direct",
            data=json.dumps({"by": "ai", "agent": "测试助手"}),
            content_type="application/json",
            HTTP_X_QB_REQUEST="1",
        )
        self.assertEqual(preview.status_code, 200)
        self.assertTrue(preview.json()["dry_run"])
        question.refresh_from_db()
        self.assertFalse(question.approved)

        applied = self.client.post(
            f"/api/papers/{self.paper.id}/approve-text-direct",
            data=json.dumps({"by": "ai", "agent": "测试助手", "dry_run": False}),
            content_type="application/json",
            HTTP_X_QB_REQUEST="1",
        )
        self.assertEqual(applied.status_code, 200)
        self.assertEqual(applied.json()["approved"], 1)
        question.refresh_from_db()
        self.assertTrue(question.approved)
        self.assertEqual(library.approval_source(question), "ai")
