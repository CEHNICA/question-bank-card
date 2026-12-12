"""Optional second AI reading; isolated fixtures and no real cloud requests."""

import json
import os
import tempfile
from copy import deepcopy
from pathlib import Path
from unittest import mock

from django.test import SimpleTestCase, TestCase, override_settings
from django.utils import timezone
from PIL import Image

from . import features, library, library_jobs, pipeline, readers, test_manual_intake_review as manual_review, views
from .models import Question
from .tests import tagged

PRIMARY = readers.Engine("minimax", "isolated-primary")
CHECKER = readers.Engine("siliconflow", "isolated-checker")
STEM = "已知函数 $f(x)=x^2$，求 $f(2)$ 的值。"


class IsolatedData:
    def isolate(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        setting = override_settings(DATA_ROOT=self.root)
        setting.enable()
        self.addCleanup(setting.disable)
        # Keep the Windows runtime/temp variables while isolating app settings.
        # SQLite needs TEMP/TMP to create transaction journal files when this
        # suite runs against a file-backed test database (as in local CI runs).
        system_environment = {
            key: value
            for key, value in os.environ.items()
            if key.casefold() in {"path", "systemroot", "windir", "temp", "tmp", "tmpdir"}
        }
        environment = mock.patch.dict(
            os.environ,
            {
                **system_environment,
                "QB_FEATURES_FILE": str(self.root / "features.json"),
                "QB_MODEL_PREFERENCES_FILE": str(self.root / "models.json"),
            },
            clear=True,
        )
        environment.start()
        self.addCleanup(environment.stop)
        network = mock.patch(
            "requests.sessions.Session.request", side_effect=AssertionError("unexpected real cloud request")
        )
        network.start()
        self.addCleanup(network.stop)


class RemovedDoubleReadSettingsTests(IsolatedData, TestCase):
    def setUp(self):
        self.isolate()

    def test_old_saved_switch_is_ignored_and_hidden_from_settings(self):
        features.path().write_text('{"double_read": true, "origin_split": false}', encoding="utf-8")
        self.assertFalse(features.enabled("double_read"))
        self.assertFalse(features.enabled("origin_split"))
        response = self.client.get("/api/settings/features")
        self.assertNotIn("double_read", {item["key"] for item in response.json()["features"]})

    def test_api_no_longer_accepts_a_second_read_switch(self):
        response = self.client.post(
            "/api/settings/features",
            json.dumps({"features": {"double_read": True}}),
            content_type="application/json",
            HTTP_X_QB_REQUEST="1",
        )
        self.assertEqual(response.status_code, 400, response.content)
        self.assertFalse(features.enabled("double_read"))
        self.assertTrue(features.enabled("origin_split"))
        self.assertFalse(features.enabled("knowledge_tags"))


class NativeInkSnapSettingsTests(IsolatedData, TestCase):
    def setUp(self):
        self.isolate()

    def test_default_is_on_and_the_switch_can_be_turned_off(self):
        self.assertTrue(features.enabled("native_ink_snap"))
        response = self.client.post(
            "/api/settings/features",
            json.dumps({"features": {"native_ink_snap": False}}),
            content_type="application/json",
            HTTP_X_QB_REQUEST="1",
        )
        self.assertEqual(response.status_code, 200, response.content)
        self.assertFalse(features.enabled("native_ink_snap"))


class SingleCardTests(IsolatedData, SimpleTestCase):
    def setUp(self):
        self.isolate()
        self.snapshot = {
            "id": 1,
            "number": 1,
            "question_type": "free_response",
            "regions": [{"page_idx": 0, "bbox": [20, 30, 800, 400]}],
            "candidates": [],
        }
        for name, result in (("primary_engine", PRIMARY), ("checker_engine", CHECKER)):
            patcher = mock.patch.object(readers, name, return_value=result)
            engine = patcher.start()
            setattr(self, name, engine)
            self.addCleanup(patcher.stop)
        crop = mock.patch.object(
            pipeline.imaging, "stack_regions", return_value=(Image.new("RGB", (120, 100), "white"), [])
        )
        crop.start()
        self.addCleanup(crop.stop)

    def run_card(self, *, raw=None, error=None):
        with (
            mock.patch.object(readers, "chat", return_value=raw or tagged(STEM), side_effect=error) as chat,
            mock.patch.object(readers, "answered_by", side_effect=lambda engine: engine),
            mock.patch.object(readers, "arbitrate") as arbiter,
            mock.patch.object(readers, "spot_check") as spot,
            mock.patch.object(readers, "classify_figures") as classify,
        ):
            result = pipeline.read_card(self.snapshot, store=mock.Mock())
        return result, chat, arbiter, spot, classify

    def test_disabled_reads_once_without_extra_ai_comparisons(self):
        self.snapshot["witness"] = STEM
        result, chat, arbiter, spot, classify = self.run_card()
        self.assertEqual(chat.call_count, 1)
        self.assertEqual((result["text_source"], result["state"]), ("single", "green"))
        self.assertEqual(result["read_b"], {"skipped": "disabled"})
        self.assertEqual(result["read_c"], {})
        self.assertEqual(result["flags"], [])
        arbiter.assert_not_called()
        spot.assert_not_called()
        classify.assert_not_called()
        self.checker_engine.assert_not_called()

    def test_clear_mineru_difference_is_flagged_without_a_followup_ai_call(self):
        self.snapshot["witness"] = "已知函数 $f(x)=x^3$，求 $f(2)$ 的值。"
        result, chat, arbiter, spot, classify = self.run_card()
        self.assertEqual(chat.call_count, 1)
        self.assertEqual((result["text_source"], result["state"]), ("single", "yellow"))
        self.assertTrue(result["read_c"]["unverified"])
        self.assertTrue(any(flag.startswith(pipeline.WITNESS_FLAG_PREFIX) for flag in result["flags"]))
        arbiter.assert_not_called()
        spot.assert_not_called()
        classify.assert_not_called()

    def test_disabled_failure_does_not_try_checker_or_add_a_missing_checker_error(self):
        result, chat, arbiter, spot, _ = self.run_card(error=readers.ReaderError("mock primary failure"))
        self.assertEqual(chat.call_count, 1)
        self.assertEqual((result["state"], result["error"]), ("red", "mock primary failure"))
        self.assertEqual(result["read_b"], {"skipped": "disabled"})
        self.assertEqual(result["read_c"], {})
        self.assertEqual(result["flags"], [])
        self.checker_engine.assert_not_called()
        arbiter.assert_not_called()
        spot.assert_not_called()

    def test_missing_primary_does_not_fake_a_successful_single_read(self):
        self.primary_engine.return_value = None
        result, chat, *_ = self.run_card()
        self.assertEqual(result["state"], "red")
        # No engine at all means the machine has no reading service, not that
        # the one chosen is being held back on purpose.
        self.assertIn("没有配置任何看图读题服务", result["error"])
        chat.assert_not_called()

    def test_single_read_preserves_a_saved_mineru_witness(self):
        self.snapshot["stem"] = STEM
        self.snapshot["read_c"] = {
            "engine": "MinerU",
            "witness": STEM,
            "agrees": True,
            "witness_score": 0.98,
            "unverified": True,
        }
        result, chat, *_ = self.run_card(raw=tagged(STEM))
        self.assertEqual(chat.call_count, 1)
        self.assertEqual(result["read_c"]["engine"], "MinerU")
        self.assertEqual(result["read_c"]["witness"], STEM)
        self.assertTrue(result["read_c"]["agrees"])

    def test_saved_old_switch_cannot_trigger_a_second_read(self):
        features.path().write_text('{"double_read": true}', encoding="utf-8")
        result, chat, arbiter, spot, _ = self.run_card()
        self.assertEqual(chat.call_count, 1)
        self.assertEqual((result["text_source"], result["state"]), ("single", "green"))
        self.assertEqual(result["read_b"], {"skipped": "disabled"})
        self.checker_engine.assert_not_called()
        arbiter.assert_not_called()
        spot.assert_not_called()

    def test_single_read_retains_first_read_figure_assignment(self):
        self.snapshot["candidates"] = [{"label": "1", "seq": 1, "page_idx": 0, "bbox": [50, 80, 100, 120]}]
        result, chat, *_ = self.run_card(raw=tagged("如图，求三角形面积。", figures="1=题干"))
        self.assertEqual(chat.call_count, 1)
        self.assertEqual(result["figures"][0]["slot"], "stem")

    def test_unjudged_figure_stays_flagged_without_an_extra_ai_call(self):
        self.snapshot["candidates"] = [{"label": "1", "seq": 1, "page_idx": 0, "bbox": [50, 80, 100, 120]}]
        candidates = deepcopy(self.snapshot["candidates"])
        result, chat, _, _, classify = self.run_card()
        self.assertEqual(chat.call_count, 1)
        classify.assert_not_called()
        self.assertEqual(result["state"], "yellow")
        self.assertEqual(result["figure_review"]["unclassified_count"], 1)
        self.assertEqual(self.snapshot["candidates"], candidates)

    def test_single_read_keeps_local_missing_option_and_unclear_checks(self):
        result, chat, *_ = self.run_card(raw=tagged("计算 $[?]+1$ 的值。", options={"A": "1", "C": "3", "D": "4"}))
        self.assertEqual(chat.call_count, 1)
        self.assertEqual(result["state"], "yellow")
        self.assertTrue(any("选项 B" in flag for flag in result["flags"]))
        self.assertTrue(any("看不清" in flag for flag in result["flags"]))
        self.assertFalse(any("另一次" in flag or "两次" in flag for flag in result["flags"]))

    def test_even_a_stale_task_snapshot_cannot_trigger_a_second_read(self):
        self.snapshot["double_read"] = True
        result, chat, *_ = self.run_card()
        self.assertEqual((chat.call_count, result["text_source"]), (1, "single"))
        self.assertEqual(result["read_b"], {"skipped": "disabled"})
        self.checker_engine.assert_not_called()

    def test_reported_option_count_flags_a_missing_last_option_in_one_read(self):
        raw = tagged("求计算结果。", options={"A": "1", "B": "2", "C": "3"})
        result, chat, *_ = self.run_card(raw=raw + "\n【选项数】４个")
        self.assertEqual(chat.call_count, 1)
        self.assertEqual(result["read_a"]["option_count"], 4)
        self.assertIn("AI 判断原图有 4 个选项，题卡有 3 个，请对照原卷核对", result["flags"])

    def test_reported_option_count_includes_a_picture_only_option(self):
        self.snapshot["candidates"] = [{"label": "1", "seq": 1, "page_idx": 0, "bbox": [50, 80, 100, 120]}]
        raw = tagged("下列哪个图形符合条件？", options={"A": "甲", "B": "乙", "C": "丙"}, figures="1=D")
        result, _, *_ = self.run_card(raw=raw + "\n【选项数】4")
        self.assertEqual(result["figures"][0]["slot"], "D")
        self.assertFalse(any(flag.startswith("AI 判断原图有") for flag in result["flags"]))


class SingleReadingWorkflowTests(IsolatedData, TestCase):
    paper = manual_review.ManualIntakeReviewTests.paper

    def setUp(self):
        self.isolate()
        self.original = self.paper()
        for target, name, value in (
            (readers, "primary_engine", PRIMARY),
            (readers, "checker_engine", CHECKER),
            (readers, "assistant_mode", False),
            (pipeline, "_reader_parallelism", 1),
            (views, "_vision_ready", True),
            (views, "_reading_ready", True),
        ):
            patcher = mock.patch.object(target, name, return_value=value)
            patcher.start()
            self.addCleanup(patcher.stop)
        for name, value in (
            ("ThreadPoolExecutor", manual_review.ImmediateExecutor),
            ("close_old_connections", mock.Mock()),
        ):
            patcher = mock.patch.object(pipeline, name, value)
            patcher.start()
            self.addCleanup(patcher.stop)

    def question(self, number=1, **fields):
        return Question.objects.create(
            paper=self.original,
            number=number,
            question_type="free_response",
            regions=[{"page_idx": 0, "bbox": [40, 40, 850, 450]}],
            **fields,
        )

    def post(self, path, payload=None):
        return self.client.post(path, json.dumps(payload or {}), content_type="application/json", HTTP_X_QB_REQUEST="1")

    def test_first_batch_then_explicit_reread_each_use_one_call_and_require_manual_review(self):
        question = self.question(body_mode="source_image", processing_mode="manual", state="yellow")
        regions, key = deepcopy(question.regions), question.source_key
        result = self.post(f"/api/papers/{self.original.pk}/read-cut-questions")
        self.assertEqual(result.status_code, 200, result.content)
        with mock.patch.object(readers, "chat", return_value=tagged(STEM)) as chat:
            self.assertEqual(pipeline.process_rereads(), 1)
        self.assertEqual(chat.call_count, 1)
        question.refresh_from_db()
        self.assertEqual(
            (question.body_mode, question.stem, question.regions, question.source_key), ("text", STEM, regions, key)
        )
        self.assertEqual(question.text_source, "single")
        self.assertFalse(question.ocr_suggestion)
        self.assertFalse(question.approved or question.ocr_pending or question.reread_requested)
        result = self.post(f"/api/questions/{question.pk}/reread", {"revision": question.content_revision})
        self.assertEqual(result.status_code, 200, result.content)
        with mock.patch.object(readers, "chat", return_value=tagged(STEM)) as chat:
            self.assertEqual(pipeline.process_rereads(), 1)
        self.assertEqual(chat.call_count, 1)
        question.refresh_from_db()
        self.assertEqual((question.body_mode, question.text_source), ("text", "single"))
        self.assertEqual(question.read_b, {"skipped": "disabled"})
        self.assertFalse(question.approved)
        with self.assertRaisesRegex(ValueError, "还没有通过终审"):
            library.publish(question)

    def test_single_failure_clears_pending_but_never_loops_or_changes_original_body(self):
        question = self.question(body_mode="source_image", processing_mode="manual", state="yellow")
        self.post(f"/api/papers/{self.original.pk}/read-cut-questions")
        with mock.patch.object(readers, "chat", side_effect=readers.ReaderError("mock failure")) as chat:
            self.assertEqual(pipeline.process_rereads(), 1)
            self.assertEqual(pipeline.process_rereads(), 0)
        self.assertEqual(chat.call_count, 1)
        question.refresh_from_db()
        self.assertFalse(question.ocr_pending or question.reread_requested or question.approved)
        self.assertEqual((question.body_mode, question.state, question.stem), ("source_image", "yellow", ""))
        self.assertEqual(question.ocr_suggestion["error"], "mock failure")
        self.assertEqual(question.read_b, {"skipped": "disabled"})

    def test_text_card_and_its_reread_use_single_read_without_automatic_approval(self):
        question = self.question()
        with mock.patch.object(readers, "chat", return_value=tagged(STEM)) as chat:
            pipeline.read_questions(self.original, [question])
        self.assertEqual(chat.call_count, 1)
        question.refresh_from_db()
        self.assertEqual((question.text_source, question.state), ("single", "green"))
        self.assertFalse(question.approved)
        result = self.post(f"/api/questions/{question.pk}/reread")
        self.assertEqual(result.status_code, 200, result.content)
        with mock.patch.object(readers, "chat", return_value=tagged(STEM)) as chat:
            self.assertEqual(pipeline.process_rereads(), 1)
        self.assertEqual(chat.call_count, 1)
        question.refresh_from_db()
        self.assertFalse(question.approved)

    def test_legacy_second_read_setting_cannot_rewrite_existing_approval_or_publication(self):
        question = self.question(body_mode="source_image", processing_mode="manual", state="yellow")
        library.approve(question, now=timezone.now())
        question.save()
        with mock.patch.object(library_jobs, "queue_on_intake"):
            publication, _ = library.publish(question)
        before = deepcopy(Question.objects.values().get(pk=question.pk))
        published = deepcopy(publication.content)
        features.path().write_text('{"double_read": true}', encoding="utf-8")
        self.assertFalse(features.enabled("double_read"))
        self.assertEqual(Question.objects.values().get(pk=question.pk), before)
        publication.refresh_from_db()
        self.assertEqual(publication.content, published)

    def test_legacy_second_read_setting_during_batch_is_ignored(self):
        first, second = self.question(), self.question(2)

        def answer(*args, **kwargs):
            features.path().write_text('{"double_read": true}', encoding="utf-8")
            return tagged(STEM)

        with mock.patch.object(readers, "chat", side_effect=answer) as chat:
            pipeline.read_questions(self.original, [first, second])
        self.assertEqual(chat.call_count, 2)
        for question in (first, second):
            question.refresh_from_db()
            self.assertEqual(question.text_source, "single")
        with mock.patch.object(readers, "chat", return_value=tagged(STEM)) as chat:
            pipeline.read_questions(self.original, [first])
        self.assertEqual(chat.call_count, 1)

    def test_legacy_only_one_read_succeeded_flag_is_removed_and_turns_green(self):
        question = self.question(
            body_mode="text",
            stem=STEM,
            state=Question.State.YELLOW,
            flags=["只有一次识读成功（另一次：所选复核模型没有可用的 API Key）"],
        )
        response = self.client.get(f"/api/papers/{self.original.pk}")
        self.assertEqual(response.status_code, 200)
        card = response.json()["questions"][0]
        self.assertEqual(card["flags"], [])
        self.assertEqual(card["state"], Question.State.GREEN)

        counts = library.tidy_saved_cards()
        self.assertEqual(counts["questions"], 1)
        question.refresh_from_db()
        self.assertEqual(question.flags, [])
        self.assertEqual(question.state, Question.State.GREEN)

    def test_legacy_number_warning_flags_are_removed_and_turn_green(self):
        cleaned_card = self.question(
            number=1,
            body_mode="text",
            stem=STEM,
            state=Question.State.YELLOW,
            flags=[
                "AI 看到的题号是 5，请确认",
                "这张卡的范围里还印着第 5 题的题号，卡上只有这一道；请对照原书确认那几道题是不是漏进来了",
            ],
        )
        mixed_card = self.question(
            number=2,
            body_mode="text",
            stem=STEM,
            state=Question.State.YELLOW,
            flags=["AI 看到的题号是 5，请确认", "有看不清的字（[?]），请对照原卷补上"],
        )
        response = self.client.get(f"/api/papers/{self.original.pk}")
        self.assertEqual(response.status_code, 200)
        cards = {item["id"]: item for item in response.json()["questions"]}
        self.assertEqual(cards[cleaned_card.pk]["flags"], [])
        self.assertEqual(cards[cleaned_card.pk]["state"], Question.State.GREEN)
        self.assertEqual(cards[mixed_card.pk]["flags"], ["有看不清的字（[?]），请对照原卷补上"])
        self.assertEqual(cards[mixed_card.pk]["state"], Question.State.YELLOW)

        counts = library.tidy_saved_cards()
        self.assertEqual(counts["questions"], 2)
        cleaned_card.refresh_from_db()
        mixed_card.refresh_from_db()
        self.assertEqual(cleaned_card.flags, [])
        self.assertEqual(cleaned_card.state, Question.State.GREEN)
        self.assertEqual(mixed_card.flags, ["有看不清的字（[?]），请对照原卷补上"])
        self.assertEqual(mixed_card.state, Question.State.YELLOW)

    def test_reextracted_source_candidate_flags_and_edited_lock_are_cleared(self):
        source_candidate = self.question(
            number=7,
            body_mode="source_image",
            edited=True,
            text_source="assistant",
            stem="候选草稿",
            state=Question.State.YELLOW,
            flags=[
                "按章节结构重新提取，请对照新原图范围核对；原审核记录保留在旧版本中。",
                "文字是本次候选，显示和出卷以原图题面为准；如需文字题面请另行校订。",
                "题型没读出来，请在题卡上选一下题型（单选、多选、填空、判断或解答）",
            ],
        )
        Question.objects.filter(pk=source_candidate.pk).update(question_type="unknown")
        source_candidate.refresh_from_db()
        real_manual_text = self.question(
            number=8,
            body_mode="text",
            edited=True,
            text_source="human",
            stem="人工定稿题干",
            state=Question.State.GREEN,
            flags=[],
        )
        response = self.client.get(f"/api/papers/{self.original.pk}")
        self.assertEqual(response.status_code, 200)
        cards = {item["id"]: item for item in response.json()["questions"]}
        self.assertFalse(cards[source_candidate.pk]["cut_reading_guard"]["blocked"])
        self.assertEqual(
            cards[source_candidate.pk]["flags"], ["题型没读出来，请在题卡上选一下题型（单选、多选、填空、判断或解答）"]
        )

        counts = library.tidy_saved_cards()
        self.assertGreaterEqual(counts["questions"], 1)
        source_candidate.refresh_from_db()
        real_manual_text.refresh_from_db()
        self.assertFalse(source_candidate.edited)
        self.assertEqual(source_candidate.stem, "")
        self.assertEqual(source_candidate.text_source, "")
        self.assertEqual(source_candidate.flags, ["题型没读出来，请在题卡上选一下题型（单选、多选、填空、判断或解答）"])
        self.assertTrue(real_manual_text.edited)
        self.assertEqual(real_manual_text.stem, "人工定稿题干")


class SingleReadRequestPolicyTests(SimpleTestCase):
    def test_single_context_disables_hedge_but_preserves_original_timeout_and_cancel(self):
        response = mock.Mock(status_code=200)
        with (
            readers.cancellable_request(lambda: False),
            readers.selected_services_only(),
            readers.without_speculative_duplicates(),
            mock.patch.object(readers.requests, "post", return_value=response) as post,
            mock.patch.object(readers, "_chat_once", return_value="one answer") as once,
            mock.patch.object(readers._HEDGE_EXECUTOR, "submit") as duplicate,
        ):
            self.assertIs(readers._post("https://example.invalid", "isolated", {}), response)
            self.assertEqual(post.call_args.kwargs["timeout"], (10, 150))
            self.assertEqual(readers.chat(PRIMARY, "copy", ["image"]), "one answer")
        once.assert_called_once()
        duplicate.assert_not_called()

    def test_single_context_releases_its_policy_and_rejects_cancelled_calls(self):
        with readers.without_speculative_duplicates():
            self.assertFalse(readers._SPECULATIVE_DUPLICATES.get())
            with self.assertRaises(readers.ReaderRequestStopped), readers.cancellable_request(lambda: True):
                readers.chat(PRIMARY, "copy", ["image"])
        self.assertTrue(readers._SPECULATIVE_DUPLICATES.get())
