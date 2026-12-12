"""The automatic enlarged second reading for doubtful cards.

These tests use synthetic pages and a scripted reader: no cloud request is
made, and nothing here approves or publishes a card automatically.
"""

import tempfile
from pathlib import Path
from unittest import mock

from django.test import TestCase, override_settings
from PIL import Image

from . import doubt_recheck, features, pipeline, readers, test_manual_intake_review as intake_review, views
from .models import DoubtRecheckJob, Paper, Question

STEM = "已知函数 $f(x)=x^2$，求 $f(2)$ 的值。"
WRONG = "已知函数 $f(x)=x^2$，求 $f(2)$ 的値。"
PRIMARY = readers.Engine("minimax", "isolated-primary")
CHECKER = readers.Engine("siliconflow", "isolated-checker")


class DoubtRecheckTests(TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        setting = override_settings(DATA_ROOT=self.root)
        setting.enable()
        self.addCleanup(setting.disable)
        environment = mock.patch.dict("os.environ", {"QB_FEATURES_FILE": str(self.root / "features.json")})
        environment.start()
        self.addCleanup(environment.stop)
        features.save({"doubt_zoom_recheck": True})
        self.paper = Paper.objects.create(
            filename="doubt.pdf",
            kind="pdf",
            sha256="a" * 64,
            status=Paper.Status.READY,
            processing_plan={"schema": 1, "mode": "auto", "revision": 0},
        )

    def card(self, **overrides):
        fields = {
            "paper": self.paper,
            "number": 1,
            "body_mode": "text",
            "processing_mode": "auto",
            "question_type": "free_response",
            "state": Question.State.YELLOW,
            "regions": [{"page_idx": 0, "bbox": [50, 50, 950, 450]}],
            "stem": STEM,
            "options": {},
            "read_a": {"stem": STEM, "options": {}},
            "flags": [],
        }
        fields.update(overrides)
        return Question.objects.create(**fields)

    def run_one(self, question, second, *, witness="", engine=PRIMARY):
        job = doubt_recheck.enqueue_if_needed(question)
        self.assertIsNotNone(job)
        with (
            mock.patch.object(readers, "primary_engine", return_value=PRIMARY),
            mock.patch.object(readers, "checker_engine", return_value=engine),
            mock.patch.object(readers, "strong_engine", return_value=None),
            mock.patch.object(readers, "recheck_question", return_value=second) as read,
            mock.patch.object(
                doubt_recheck.imaging, "stack_regions", return_value=(Image.new("RGB", (900, 420), "white"), [])
            ),
            mock.patch.object(doubt_recheck.imaging, "jpeg_data_url", return_value="data:image/jpeg;base64,x"),
        ):
            self.assertEqual(doubt_recheck.process_pending(limit=1), 1)
        job.refresh_from_db()
        question.refresh_from_db()
        return job, read

    def test_a_doubtful_range_is_queued_once_and_a_clean_card_is_not(self):
        doubtful = self.card(read_a={"error": "读取失败"}, stem="")
        job = doubt_recheck.enqueue_if_needed(doubtful)
        self.assertIsNotNone(job)
        self.assertEqual(DoubtRecheckJob.objects.filter(question=doubtful).count(), 1)
        doubt_recheck.enqueue_if_needed(doubtful)
        self.assertEqual(DoubtRecheckJob.objects.filter(question=doubtful).count(), 1)
        doubtful.refresh_from_db()
        self.assertEqual(doubtful.doubt_recheck["status"], "queued")

        clean = self.card(number=2, stem="计算 $3+5$。", read_a={"stem": "计算 $3+5$。"})
        self.assertIsNone(doubt_recheck.enqueue_if_needed(clean))

        approved = self.card(number=3, approved=True, read_a={"error": "读取失败"}, stem="")
        self.assertIsNone(doubt_recheck.enqueue_if_needed(approved))

        edited = self.card(number=4, edited=True, read_a={"error": "读取失败"}, stem="")
        self.assertIsNone(doubt_recheck.enqueue_if_needed(edited))

        stopped = self.card(
            number=5,
            state=Question.State.RED,
            error="已停止本机识读，本轮结果不再采用",
            read_a={"error": "读取失败"},
            stem="",
        )
        self.assertIsNone(doubt_recheck.enqueue_if_needed(stopped))

        already_waiting = self.card(number=6, reread_requested=True, read_a={"error": "读取失败"}, stem="")
        self.assertIsNone(doubt_recheck.enqueue_if_needed(already_waiting))

        features.save({"doubt_zoom_recheck": False})
        disabled = self.card(number=7, read_a={"error": "读取失败"}, stem="")
        self.assertIsNone(doubt_recheck.enqueue_if_needed(disabled))
        self.assertFalse(doubt_recheck.pending())

    def test_a_second_reading_that_matches_keeps_the_text_and_records_evidence(self):
        question = self.card(read_a={"stem": STEM, "error": "读取失败"})
        second = {"stem": STEM, "options": {}, "type": "free_response", "engine": "isolated-checker"}
        job, reader = self.run_one(question, second, engine=CHECKER)
        self.assertEqual(job.status, DoubtRecheckJob.Status.DONE)
        self.assertEqual(job.result["status"], "confirmed")
        self.assertEqual(question.stem, STEM)
        self.assertFalse(question.approved)
        self.assertEqual(question.state, Question.State.GREEN)
        self.assertEqual(question.error, "")
        self.assertTrue(question.read_b["recheck"])
        self.assertEqual(question.read_b["stem"], STEM)
        self.assertEqual(question.doubt_recheck["status"], "confirmed")
        reader.assert_called_once()
        self.assertEqual(reader.call_args.args[0].provider, "siliconflow")

    def test_mineru_witness_can_settle_a_second_reading_and_correct_the_text(self):
        question = self.card(
            stem=WRONG,
            read_a={"stem": WRONG, "error": "读取失败"},
            read_c={
                "engine": "MinerU",
                "witness": STEM,
                "agrees": False,
                "objections": [{"reading": "値", "mineru": "值", "before": "f(2)", "after": "的"}],
            },
            flags=["AI 识读与 MinerU 原始文字有出入，请对照原卷核对"],
        )
        second = {"stem": STEM, "options": {}, "type": "free_response", "engine": "isolated-checker"}
        job, _reader = self.run_one(question, second, engine=CHECKER)
        self.assertEqual(job.result["status"], "corrected")
        self.assertEqual(question.stem, STEM)
        self.assertEqual(question.text_source, "majority")
        self.assertFalse(question.approved)
        self.assertTrue(question.read_c["agrees"])
        self.assertNotIn("objections", question.read_c)
        self.assertFalse(any("AI 识读与 MinerU" in str(flag) for flag in question.flags))
        self.assertEqual(question.doubt_recheck["status"], "corrected")

    def test_a_disagreeing_second_reading_is_evidence_not_a_silent_rewrite(self):
        question = self.card(read_a={"stem": STEM, "error": "读取失败"})
        second_stem = "已知函数 $f(x)=x^3$，求 $f(2)$ 的值。"
        second = {"stem": second_stem, "options": {}, "type": "free_response", "engine": "isolated-checker"}
        job, _reader = self.run_one(question, second, engine=CHECKER)
        self.assertEqual(job.result["status"], "diff")
        self.assertEqual(question.stem, STEM)
        self.assertFalse(question.approved)
        self.assertEqual(question.read_b["stem"], second_stem)
        self.assertTrue(any(str(flag) == doubt_recheck.FLAG_RECHECK_DIFF for flag in question.flags))
        self.assertEqual(question.doubt_recheck["differences"], ["题干"])

    def test_a_changed_range_cancels_the_queued_reading_without_a_request(self):
        question = self.card(read_a={"error": "读取失败"}, stem="")
        job = doubt_recheck.enqueue_if_needed(question)
        self.assertIsNotNone(job)
        question.regions = [{"page_idx": 0, "bbox": [60, 60, 900, 400]}]
        question.content_revision += 1
        question.save(update_fields=["regions", "content_revision"])
        with (
            mock.patch.object(readers, "primary_engine", return_value=PRIMARY),
            mock.patch.object(readers, "recheck_question") as reader,
        ):
            self.assertEqual(doubt_recheck.process_pending(limit=1), 1)
        job.refresh_from_db()
        self.assertEqual(job.status, DoubtRecheckJob.Status.CANCELLED)
        reader.assert_not_called()

    def test_a_new_content_revision_can_be_checked_once_again(self):
        question = self.card(read_a={"error": "读取失败"})
        self.assertIsNotNone(doubt_recheck.enqueue_if_needed(question))
        question.content_revision += 1
        question.save(update_fields=["content_revision"])
        self.assertIsNotNone(doubt_recheck.enqueue_if_needed(question))
        self.assertEqual(DoubtRecheckJob.objects.filter(question=question).count(), 2)

    def test_the_crop_is_enlarged_but_never_blown_up_without_a_limit(self):
        small = doubt_recheck._upscale_for_recheck(Image.new("RGB", (300, 200), "white"))
        self.assertEqual(max(small.size), 1200)
        medium = doubt_recheck._upscale_for_recheck(Image.new("RGB", (1000, 500), "white"))
        self.assertEqual(medium.size, (2200, 1100))
        large = doubt_recheck._upscale_for_recheck(Image.new("RGB", (3000, 1000), "white"))
        self.assertEqual(large.size, (3000, 1000))

    def test_question_json_exposes_the_recheck_and_hides_it_after_a_change(self):
        question = self.card(read_a={"stem": STEM, "error": "读取失败"})
        second = {"stem": STEM, "options": {}, "type": "free_response", "engine": "isolated-checker"}
        self.run_one(question, second, engine=CHECKER)
        data = views.question_json(question)
        self.assertEqual(data["doubt_recheck"]["status"], "confirmed")
        self.assertTrue(data["reads"]["b"]["recheck"])
        question.content_revision += 1
        question.save(update_fields=["content_revision"])
        data = views.question_json(question)
        self.assertEqual(data["doubt_recheck"], {})

    def test_the_normal_read_path_queues_a_concrete_failure(self):
        question = self.card(state=Question.State.WAITING, stem="", read_a={}, reread_requested=True)
        with (
            mock.patch.object(pipeline, "ThreadPoolExecutor", intake_review.ImmediateExecutor),
            mock.patch.object(pipeline, "close_old_connections"),
            mock.patch.object(pipeline, "_reader_parallelism", return_value=1),
            mock.patch.object(pipeline, "read_card", return_value={"state": "red", "error": "读取失败", "flags": []}),
        ):
            pipeline.read_questions(self.paper, [question])
        question.refresh_from_db()
        self.assertEqual(question.state, Question.State.RED)
        self.assertTrue(DoubtRecheckJob.objects.filter(question=question).exists())

    def test_a_missing_reader_fails_once_and_does_not_spin(self):
        question = self.card(read_a={"error": "读取失败"})
        job = doubt_recheck.enqueue_if_needed(question)
        self.assertIsNotNone(job)
        with mock.patch.object(readers, "primary_engine", return_value=None):
            self.assertEqual(doubt_recheck.process_pending(limit=1), 1)
        job.refresh_from_db()
        self.assertEqual(job.status, DoubtRecheckJob.Status.FAILED)
        self.assertFalse(doubt_recheck.pending())
        question.refresh_from_db()
        self.assertEqual(question.doubt_recheck["status"], "failed")

    def test_choice_cards_without_any_option_are_doubtful(self):
        missing = self.card(question_type="single_choice", options={}, stem="下列正确的是（ ）")
        self.assertTrue(doubt_recheck.text_doubt(missing))
        with_option = self.card(question_type="single_choice", options={"A": "1"}, stem="下列正确的是（ ）")
        self.assertFalse(doubt_recheck.text_doubt(with_option))
        figure_without_slot = self.card(
            question_type="single_choice",
            options={},
            figures=[{"slot": None, "page_idx": 0, "bbox": [1, 1, 2, 2]}],
            stem="下列正确的是（ ）",
        )
        self.assertTrue(doubt_recheck.text_doubt(figure_without_slot))
