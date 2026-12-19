"""Real Django DB regression tests for P2 staged figures and material handoff."""

from __future__ import annotations

import tempfile
import uuid
from pathlib import Path

from django.test import TestCase, override_settings
from django.utils import timezone

from . import assistant_workbench, library
from .models import AssistantProposal, Paper, PublishedQuestion, Question


class P2WorkbenchRealDbTests(TestCase):
    def setUp(self):
        self.tmpdir = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmpdir.cleanup)
        self.data_root = Path(self.tmpdir.name) / "data"
        self.data_root.mkdir(parents=True, exist_ok=True)
        self.paper = Paper.objects.create(
            filename="2026-midterm.pdf",
            task_name="高一数学期中",
            kind="pdf",
            material_type=Paper.MaterialType.EXAM,
            sha256="a" * 64,
            source_path=str(self.data_root / "2026-midterm.pdf"),
            status=Paper.Status.READY,
        )
        self.png_file = Path(self.tmpdir.name) / "clean.png"
        self.png_file.write_bytes(b"\x89PNG\r\n\x1a\n" + b"\x00" * 32)
        self.txt_file = Path(self.tmpdir.name) / "bad.txt"
        self.txt_file.write_text("not an image", encoding="utf-8")
        self.fake_png = Path(self.tmpdir.name) / "fake.png"
        self.fake_png.write_bytes(b"definitely not a png")

    def _make_published(self, question: Question) -> PublishedQuestion:
        content = library.final_content(question)
        return PublishedQuestion.objects.create(
            id=uuid.uuid4(),
            question=question,
            paper=question.paper,
            source_filename=self.paper.filename,
            number=question.number,
            question_type=question.question_type,
            version=1,
            content=content,
            content_hash=library.content_hash(content),
            status=PublishedQuestion.Status.PUBLISHED,
        )

    def test_material_handoff_uses_real_models_and_skips_deleted(self):
        with override_settings(DATA_ROOT=self.data_root):
            q1 = Question.objects.create(
                paper=self.paper,
                number=1,
                question_type="single_choice",
                stem="求函数最小值",
                state=Question.State.GREEN,
                approved=True,
            )
            pub = self._make_published(q1)
            Question.objects.create(
                paper=self.paper,
                number=2,
                question_type="solution",
                stem="证明不等式",
                state=Question.State.YELLOW,
                flags=["missing_figure"],
            )
            Question.objects.create(
                paper=self.paper, number=3, question_type="fill_blank", stem="回收站题目", deleted_at=timezone.now()
            )
            AssistantProposal.objects.create(
                publication=pub,
                question=q1,
                agent="TestAgent",
                payload={"stem": "求函数最大值"},
                before={"stem": "求函数最小值"},
                message="原卷印的是最大值",
                status=AssistantProposal.Status.PENDING,
            )

            handoff = assistant_workbench.material_handoff(self.paper.pk)
            self.assertEqual(handoff["paper"]["name"], "高一数学期中")
            self.assertEqual(handoff["paper"]["total_questions"], 2)
            self.assertEqual(handoff["paper"]["published_count"], 1)
            self.assertEqual(handoff["paper"]["approved_count"], 1)
            self.assertEqual(handoff["summary"]["pending_draft_count"], 1)
            self.assertEqual(handoff["summary"]["doubt_count"], 1)
            self.assertEqual(handoff["summary"]["pending_proposal_count"], 1)
            self.assertFalse(handoff["summary"]["ready_for_approval"])

    def test_stage_figure_validates_image_and_inherits_slot(self):
        with override_settings(DATA_ROOT=self.data_root):
            q = Question.objects.create(
                paper=self.paper,
                number=1,
                question_type="single_choice",
                stem="选项配图题",
                figures=[{"slot": "A", "page_idx": 0, "bbox": [1, 2, 3, 4], "path": "a.png"}],
            )
            with self.assertRaises(assistant_workbench.WorkbenchError):
                assistant_workbench.stage_figure_restoration(
                    {"question_id": q.pk, "action": "replace", "figure_index": 1, "staged_path": str(self.txt_file)}
                )
            with self.assertRaises(assistant_workbench.WorkbenchError):
                assistant_workbench.stage_figure_restoration(
                    {"question_id": q.pk, "action": "replace", "figure_index": 1, "staged_path": str(self.fake_png)}
                )
            staged = assistant_workbench.stage_figure_restoration(
                {"question_id": q.pk, "action": "replace", "figure_index": 1, "staged_path": str(self.png_file)}
            )
            self.assertEqual(staged["item"]["slot"], "A")

    def test_stage_and_decide_protect_published_question_even_when_staged_by_question_id(self):
        with override_settings(DATA_ROOT=self.data_root):
            q_already_pub = Question.objects.create(
                paper=self.paper,
                number=1,
                question_type="solution",
                stem="已入库题",
                figures=[{"slot": "stem", "page_idx": 0, "bbox": [1, 2, 3, 4], "path": "s.png"}],
            )
            self._make_published(q_already_pub)
            staged = assistant_workbench.stage_figure_restoration(
                {
                    "question_id": q_already_pub.pk,
                    "action": "replace",
                    "figure_index": 1,
                    "staged_path": str(self.png_file),
                }
            )
            self.assertTrue(staged["item"]["publication_id"])
            decided = assistant_workbench.decide_staged_figure(
                staged["item"]["stage_id"], paper_id=self.paper.pk, action="adopt", by="老师"
            )
            self.assertEqual(decided["applied_mode"], "library_new_version_required")
            q_already_pub.refresh_from_db()
            self.assertNotIn("staged_restoration_path", q_already_pub.figures[0])

            # Published *after* staging must also refuse to mutate draft figures.
            q_late_pub = Question.objects.create(
                paper=self.paper,
                number=2,
                question_type="solution",
                stem="暂存后入库题",
                figures=[{"slot": "stem", "page_idx": 0, "bbox": [1, 2, 3, 4], "path": "s2.png"}],
            )
            staged_late = assistant_workbench.stage_figure_restoration(
                {
                    "question_id": q_late_pub.pk,
                    "action": "replace",
                    "figure_index": 1,
                    "staged_path": str(self.png_file),
                }
            )
            self.assertEqual(staged_late["item"]["publication_id"], "")
            self._make_published(q_late_pub)
            decided_late = assistant_workbench.decide_staged_figure(
                staged_late["item"]["stage_id"], paper_id=self.paper.pk, action="adopt", by="老师"
            )
            self.assertEqual(decided_late["applied_mode"], "library_new_version_required")
            q_late_pub.refresh_from_db()
            self.assertNotIn("staged_restoration_path", q_late_pub.figures[0])
