"""Offline acceptance tests for the fast whole-page structured intake mode."""

import io
import json
import threading
from unittest.mock import patch

from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import TestCase
from PIL import Image

from . import intake_agent as agent, intake_fast as fast
from .models import Block, Paper, PublishedQuestion, Question
from .test_agent_cutting import _make_pdf_bytes


class FastIntakeTests(TestCase):
    def setUp(self):
        self.headers = {"HTTP_X_QB_REQUEST": "1"}
        doc = _make_pdf_bytes(
            [["1. Calculate 6 + 9.", "2. Solve x - 2 = 0."], ["3. Find the even number.", "A. 3 B. 4 C. 5 D. 7"]]
        )
        response = self.client.post(
            "/api/papers",
            {"parse_mode": "native", "scan_only": "1", "file": SimpleUploadedFile("math.pdf", doc)},
            **self.headers,
        )
        self.paper = Paper.objects.get(pk=response.json()["paper"]["id"])
        Block.objects.filter(paper=self.paper).delete()
        self.b10 = Block.objects.create(
            paper=self.paper, seq=10, type="text", page_idx=0, bbox=[80, 80, 900, 160], text="1. Calculate 6 + 9."
        )
        self.b11 = Block.objects.create(
            paper=self.paper, seq=11, type="text", page_idx=0, bbox=[80, 170, 900, 260], text="2. Solve x - 2 = 0."
        )
        self.b20 = Block.objects.create(
            paper=self.paper, seq=20, type="text", page_idx=1, bbox=[80, 60, 400, 110], text="二、多选题"
        )
        self.b21 = Block.objects.create(
            paper=self.paper, seq=21, type="text", page_idx=1, bbox=[80, 120, 900, 190], text="3. Find the even number."
        )
        self.b22 = Block.objects.create(
            paper=self.paper, seq=22, type="text", page_idx=1, bbox=[80, 200, 900, 250], text="A. 3 B. 4 C. 5 D. 7"
        )
        self.url = f"/api/papers/{self.paper.pk}/intake-agent"
        self.config = {"ready": True, "token": "cfg", "vision": True, "model": "test"}
        self.enterContext(patch.object(agent, "settings_info", return_value=self.config))
        self.enterContext(
            patch.object(
                agent.agent_settings,
                "load",
                return_value={
                    "provider": "test",
                    "model": "test",
                    "base_url": "",
                    "supports_images": True,
                    "thinking": True,
                    "reasoning_effort": "high",
                },
            )
        )
        self.enterContext(patch.object(agent, "FAST_CONCURRENCY", 1))
        self.request = self.enterContext(patch.object(agent.ai, "intake_request"))
        self.start = {"action": "start", "mode": "fast", "allow_cloud": True, "token": "cfg", "budget": 6}

    def post(self, **data):
        return self.client.post(self.url, data, content_type="application/json", **self.headers)

    def status(self):
        return self.client.get(self.url).json()["job"]

    def run_job(self):
        self.assertEqual(self.post(**self.start).status_code, 200)
        self.assertTrue(agent.process_next())
        return self.status()

    def block_page_zero(self, **extra):
        return json.dumps(
            {
                "questions": [
                    {
                        "number": 1,
                        "section": "一、选择题",
                        "question_type": "single_choice",
                        "block_ids": [10],
                        "stem": "Calculate $6+9$.",
                        "options": {"A": "15", "B": "16", "C": "14", "D": "17"},
                        "confidence": 0.95,
                        "warnings": [],
                    },
                    {
                        "number": 2,
                        "section": "",
                        "question_type": "fill_blank",
                        "block_ids": [11],
                        "stem": "Solve $x-2=0$.",
                        "options": {},
                        "confidence": 0.95,
                        "warnings": [],
                        **extra,
                    },
                ],
                "warnings": [],
            },
            ensure_ascii=False,
        )

    def block_page_one(self):
        return json.dumps(
            {
                "questions": [
                    {
                        "number": 3,
                        "section": "二、多选题",
                        "question_type": "single_choice",
                        "block_ids": [21, 22],
                        "stem": "Find the even number.",
                        "options": {"A": "3", "B": "4", "C": "5", "D": "7"},
                        "confidence": 0.95,
                        "warnings": [],
                    }
                ],
                "warnings": [],
            },
            ensure_ascii=False,
        )

    def test_optional_ink_checks_preserve_original_and_can_restore(self):
        self.start.update(mode="auto", budget=4)
        Block.objects.create(paper=self.paper, seq=12, type="image", page_idx=0, bbox=[150, 100, 210, 144])
        self.request.side_effect = [self.block_page_zero(), self.block_page_one(), '{"1":"T"}', '{"1":"N"}']
        job = self.run_job()
        self.assertEqual(job["state"], "done", job)
        self.assertEqual(job["calls"], 4)
        self.assertEqual(job["report"]["fast"]["checks"]["excluded"], 1)
        q = self.paper.questions.get(number=1)
        self.assertFalse(q.approved)
        self.assertEqual(len(q.figure_candidates), 1)
        self.assertEqual(q.figures, [])
        self.assertFalse(self.client.get(self.url).json()["figure_checks"])
        key = next(iter(q.figure_review["ink_audit"]["candidates"]))
        r = self.client.post(
            f"/api/questions/{q.pk}/restore-ink-figure",
            {"candidate_key": key, "slot": "stem"},
            content_type="application/json",
            **self.headers,
        )
        self.assertEqual(r.status_code, 200, r.content[:300])
        q.refresh_from_db()
        self.assertEqual(q.figures[0]["bbox"], q.figure_candidates[0]["bbox"])

    def test_no_optional_first_call_without_two_spare_calls(self):
        self.start.update(mode="auto", budget=3)
        Block.objects.create(paper=self.paper, seq=12, type="image", page_idx=0, bbox=[150, 100, 210, 144])
        self.request.side_effect = [self.block_page_zero(), self.block_page_one()]
        job = self.run_job()
        self.assertEqual(job["state"], "done", job)
        self.assertEqual(job["calls"], 2)
        self.assertTrue(self.client.get(self.url).json()["figure_checks"])

    def test_protect_claims_cues_and_incomplete_options(self):
        card = {
            "regions": [{"page_idx": 0, "bbox": [0, 0, 950, 950]}],
            "stem": "选择",
            "options": dict.fromkeys("ABCD", "x"),
            "question_type": "single_choice",
        }
        block = {"page_idx": 0, "bbox": [10, 10, 150, 150], "type": "image"}
        for extra in ({"stem": "如图所示"}, {"figures": [block]}, {"options": {"A": "x"}}):
            self.assertFalse(agent.checks.unassigned_images([{**card, **extra}], [block]))
        self.assertFalse(agent.checks.unassigned_images([card, dict(card)], [block]))
        self.assertFalse(agent.checks.unassigned_images([card, {"figures": [block]}], [block]))

    def test_disagreement_or_wrong_image_numbers_keep_candidates(self):
        cards = [{}, {}, {}]
        pairs = [(c, {"page_idx": i, "bbox": [20, 20, 400, 400]}) for i, c in enumerate(cards)]

        def page(i):
            return Image.new("RGB", (160, 160), "white")

        for result in ({"1": "N"}, {"1": "U", "2": "Y"}):
            answers = iter([{"1": "H", "2": "P", "3": "T"}, result])
            self.assertEqual(
                agent.checks.check_printed_images(pairs, page, lambda *_, answers=answers: next(answers)), 0
            )
        answers = iter([{"1": "H", "2": "P", "3": "T"}, {"1": "N", "2": "Y"}])
        self.assertEqual(agent.checks.check_printed_images(pairs, page, lambda *_, answers=answers: next(answers)), 1)
        self.assertEqual(cards[:2], [{}, {}])
        self.assertTrue(cards[2]["_ink_checks"])

    def test_two_formula_crops_share_one_call_with_separate_context(self):
        self.start.update(mode="auto", budget=3)
        self.b10.text = "1. Calculate $a^{5}+2=8$ now."
        self.b10.save()
        self.b11.text = "2. Solve $x^{3}+7=0$."
        self.b11.save()
        first = json.loads(self.block_page_zero())
        first["questions"][0]["stem"] = "Calculate $a^{4}+2=8$ now."
        first["questions"][1]["stem"] = "Solve $x^{2}+7=0$."

        def respond(prompt, images, *args, **kwargs):
            if prompt == agent.checks.BATCH_LINE_PROMPT:
                self.assertEqual(len(images), 2)
                return json.dumps({"texts": ["Calculate $a^{5}+2=8$ now.", "Solve $x^{3}+7=0$."]})
            return self.block_page_one() if "第 2/2 页" in prompt else json.dumps(first)

        self.request.side_effect = respond
        job = self.run_job()
        self.assertEqual(job["state"], "done", job)
        self.assertEqual(job["calls"], 3)
        self.assertEqual(job["report"]["fast"]["checks"]["symbols"], 2, job["report"]["fast"])
        self.assertEqual(agent.checks.split_transcripts('{"texts":["missing"]}', 2), [None, None])

    def test_optional_throttle_keeps_cards_when_no_retry_budget(self):
        self.start.update(mode="auto", budget=4)
        Block.objects.create(paper=self.paper, seq=12, type="image", page_idx=0, bbox=[150, 100, 210, 144])
        self.request.side_effect = [self.block_page_zero(), self.block_page_one(), agent.ai.RateLimitError("limited")]
        job = self.run_job()
        self.assertEqual(job["state"], "done", job)
        self.assertEqual(job["calls"], 3)
        self.assertEqual(self.paper.questions.count(), 3)
        self.assertTrue(self.client.get(self.url).json()["figure_checks"])

    def test_magnifications_keep_the_original_line_and_require_matching_bars(self):
        img = Image.new("RGB", (800, 100), "white")
        draw = agent.checks.ImageDraw.Draw(img)
        for x, y in [(30, 46), (305, 49), (508, 53)]:
            draw.rectangle((x, y, x + 130, y + 2), fill="black")
        spot = {"page_idx": 0, "bbox": [0, 0, 800, 100], "before": "cx^"}
        extra = agent.checks.magnify_numerators(img, [spot] * 3)
        self.assertGreater(extra.height, img.height)
        self.assertEqual(extra.crop((0, 0, img.width, img.height)).tobytes(), img.tobytes())
        self.assertIs(img, agent.checks.magnify_numerators(img, [spot] * 2))
        self.assertIs(img, agent.checks.magnify_numerators(img, [{**spot, "before": "m_"}] * 3))

    def test_written_work_with_graph_cue_never_auto_excluded(self):
        img = {"page_idx": 0, "bbox": [80, 80, 220, 220], "type": "image"}
        card = {"regions": [img], "question_type": "free_response", "stem": "如图所示，求面积。"}
        self.assertFalse(agent.checks.unassigned_images([card], [img]))
        card["stem"] = "求参数范围。"
        self.assertEqual(len(agent.checks.unassigned_images([card], [img])), 1)
        with patch.object(agent.checks.figure_ink, "auto_exclude_enabled", return_value=False):
            self.assertFalse(agent.checks.unassigned_images([card], [img]))

    def test_adaptive_formula_conflict_only_changes_verified_character(self):
        self.start["mode"] = "auto"
        self.b11.text = "2. Solve $x^{3}+7=0$."
        self.b11.save()
        first = json.loads(self.block_page_zero())
        first["questions"][1]["stem"] = "Solve $x^{2}+7=0$."

        def respond(prompt, *args, **kwargs):
            if prompt == agent.checks.LINE_PROMPT:
                return json.dumps({"text": "Solve $x^{3}+7=0$. Other unrelated text."})
            return self.block_page_one() if "第 2/2 页" in prompt else json.dumps(first)

        self.request.side_effect = respond
        job = self.run_job()
        self.assertEqual(job["state"], "done", job)
        self.assertEqual(job["report"]["fast"]["strategy"], "adaptive")
        self.assertEqual(job["report"]["fast"]["checks"]["symbols"], 1)
        self.assertEqual(self.paper.questions.get(number=2).stem, "Solve $x^{3}+7=0$.")
        self.assertEqual(job["calls"], 3)

    def test_unresolved_exponent_is_marked_on_card_when_budget_used(self):
        self.start.update(mode="auto", budget=2)
        self.b11.text = "2. Solve $x^{3}+7=0$."
        self.b11.save()
        first = json.loads(self.block_page_zero())
        first["questions"][1]["stem"] = "Solve $x^{2}+7=0$."
        self.request.side_effect = [json.dumps(first), self.block_page_one()]
        job = self.run_job()
        self.assertEqual(job["state"], "done", job)
        self.assertEqual(job["calls"], 2)
        question = self.paper.questions.get(number=2)
        self.assertFalse(question.approved)
        self.assertEqual(question.stem, "Solve $x^{2}+7=0$.")
        spot = agent.pipeline.check_spots(question)[0]
        self.assertEqual((spot["reading"], spot["mineru"], spot["field"]), ("2", "3", "stem"))
        self.assertEqual(spot["bbox"], self.b11.bbox)
        self.assertEqual(job["report"]["fast"]["flagged"][0]["question_id"], question.pk)
        question.figure_candidates = [{"label": "img1", "page_idx": 0, "bbox": [90, 180, 190, 220]}]
        question.save()
        checks = self.client.get(self.url).json()["figure_checks"]
        self.assertEqual([item["question_id"] for item in checks], [question.pk])
        question.figure_review = {"status": "confirmed_no_figure", "source": "human"}
        question.save()
        self.assertFalse(self.client.get(self.url).json()["figure_checks"])

    def test_grid_images_need_independent_labels_and_no_contradiction(self):
        grid = [[130, 80, 230, 180], [410, 82, 510, 182], [133, 205, 230, 305], [414, 205, 510, 305]]
        card = {
            "question_type": "multiple_choice",
            "figures": [{"slot": "stem", "bbox": b, "page_idx": 0} for b in reversed(grid)],
        }
        blocks = [{"page_idx": 0, "text": "A.", "bbox": [90, 114, 120, 150]}]
        self.assertFalse(agent.checks.assign_grid(card, blocks))
        blocks.append({"page_idx": 0, "text": "B.", "bbox": [91, 236, 120, 256]})
        self.assertFalse(agent.checks.assign_grid(card, blocks))
        blocks[1]["text"] = "C."
        self.assertTrue(agent.checks.assign_grid(card, blocks))
        self.assertEqual([(f["slot"], f["bbox"]) for f in card["figures"]], list(zip("ABCD", grid)))
        self.assertFalse(fast.needs_reread(card))

    def test_large_vision_box_still_recovers_first_option(self):
        card = {
            "number": 7,
            "regions": [{"page_idx": 0, "bbox": [510, 750, 950, 844]}, {"page_idx": 1, "bbox": [60, 50, 350, 215]}],
            "options": {"B": "乙", "C": "丙", "D": "丁"},
        }
        blocks = [
            {"page_idx": 0, "type": "text", "seq": 1, "bbox": [520, 793, 665, 844]},
            {"page_idx": 0, "type": "equation", "seq": 2, "bbox": [555, 849, 631, 875]},
        ]
        fast.recover_option_region(card, blocks, [])
        self.assertEqual(card["regions"][1], {"page_idx": 0, "bbox": [525, 849, 631, 875]})
        self.assertNotIn("A", card["options"])

    def test_repeated_rate_limit_does_not_fan_out_to_regions(self):
        self.start.update(mode="auto")
        self.request.side_effect = agent.ai.RateLimitError("HTTP 429")
        with (
            patch.object(agent.time, "monotonic", side_effect=iter(range(0, 100000, 30))),
            patch.object(agent, "_fast_fallback_page") as fallback,
        ):
            job = self.run_job()
        self.assertEqual(job["state"], "failed")
        self.assertEqual(job["calls"], 2)
        fallback.assert_not_called()

    def test_out_of_order_columns_require_contiguous_numbers(self):
        cards = [
            {"number": n, "regions": [{"bbox": [x, 10, x + 50, 30]}], "section": title}
            for n, x, title in [(3, 500, "一、解答题"), (1, 50, "二、解答题：共3小题"), (2, 50, "二、解答题：共3小题")]
        ]
        agent.checks.order_columns(cards, [])
        self.assertEqual([c["number"] for c in cards], [1, 2, 3])
        self.assertEqual(cards[2]["section"], cards[0]["section"])
        cards[0]["number"] = 4
        agent.checks.order_columns(cards, [])
        self.assertEqual([c["number"] for c in cards], [4, 2, 3])

    def test_fast_block_mode_single_pass_and_rule_postprocess(self):
        self.request.side_effect = [self.block_page_zero(), self.block_page_one()]
        status = self.run_job()
        self.assertEqual(status["state"], "done", status)
        self.assertEqual(status["mode"], "fast")
        self.assertEqual(status["calls"], 2)
        self.assertEqual(self.request.call_count, 2)
        self.assertEqual(status["report"]["fast"]["strategy"], "block_guided")
        self.assertEqual(status["report"]["fast"]["flagged"], [])
        self.assertEqual(self.request.call_args_list[0].args[2], "cfg")
        self.assertIn("块列表", self.request.call_args_list[0].args[0])
        self.assertIn("[10|text|", self.request.call_args_list[0].args[0])
        cards = {q.number: q for q in self.paper.questions.all()}
        self.assertEqual(sorted(cards), [1, 2, 3])
        self.assertEqual(cards[2].section, "一、选择题")
        self.assertEqual(cards[3].question_type, "multiple_choice")
        self.assertEqual(cards[1].regions[0]["bbox"], [80.0, 80.0, 900.0, 160.0])
        self.assertEqual(cards[3].regions[0]["bbox"], [80.0, 120.0, 900.0, 190.0])
        self.assertFalse(PublishedQuestion.objects.exists())
        self.assertFalse(self.paper.questions.exclude(state=Question.State.YELLOW).exists())

    def test_fast_vision_fallback_uses_boxes(self):
        Block.objects.filter(paper=self.paper).delete()
        page0 = json.dumps(
            {
                "questions": [
                    {
                        "number": 1,
                        "section": "一、选择题",
                        "question_type": "single_choice",
                        "boxes": [[80, 80, 900, 160]],
                        "stem": "Calculate $6+9$.",
                        "options": {"A": "15", "B": "16", "C": "14", "D": "17"},
                        "confidence": 0.95,
                        "warnings": [],
                    },
                    {
                        "number": 2,
                        "section": "",
                        "question_type": "fill_blank",
                        "boxes": [[80, 170, 900, 260]],
                        "stem": "Solve $x-2=0$.",
                        "options": {},
                        "confidence": 0.95,
                        "warnings": [],
                    },
                ]
            },
            ensure_ascii=False,
        )
        page1 = json.dumps(
            {
                "questions": [
                    {
                        "number": 3,
                        "section": "二、多选题",
                        "question_type": "single_choice",
                        "boxes": [[80, 120, 900, 250]],
                        "stem": "Find the even number.",
                        "options": {"A": "3", "B": "4", "C": "5", "D": "7"},
                        "confidence": 0.95,
                        "warnings": [],
                    }
                ]
            },
            ensure_ascii=False,
        )
        self.request.side_effect = [page0, page1]
        status = self.run_job()
        self.assertEqual(status["state"], "done", status)
        self.assertEqual(self.request.call_count, 2)
        self.assertEqual(status["report"]["fast"]["strategy"], "vision_fallback")
        self.assertIn("只看这一页原卷图像", self.request.call_args_list[0].args[0])
        numbers = list(self.paper.questions.values_list("number", flat=True))
        self.assertIn(3, numbers, status)
        q = self.paper.questions.get(number=3)
        self.assertEqual(q.regions[0]["bbox"], [80.0, 120.0, 900.0, 250.0])

    def test_fast_block_shared_mixed_block_keeps_both_cards_and_reports_overlap(self):
        shared_page = json.dumps(
            {
                "questions": [
                    {
                        "number": 1,
                        "section": "一、选择题",
                        "question_type": "single_choice",
                        "block_ids": [10],
                        "stem": "Calculate $6+9$.",
                        "options": {"A": "15", "B": "16", "C": "14", "D": "17"},
                        "confidence": 0.95,
                        "warnings": [],
                    },
                    {
                        "number": 2,
                        "section": "",
                        "question_type": "fill_blank",
                        "block_ids": [10, 11],
                        "stem": "Solve $x-2=0$.",
                        "options": {},
                        "confidence": 0.95,
                        "warnings": ["块10混合相邻题目"],
                    },
                ],
                "warnings": [],
            },
            ensure_ascii=False,
        )
        self.request.side_effect = [shared_page, self.block_page_one()]
        status = self.run_job()
        self.assertEqual(status["state"], "done", status)
        self.assertEqual(status["report"]["count"], 3)
        notes = status["report"]["notes"]
        self.assertTrue(any("块10同时被第1、2题引用" in note for note in notes), notes)
        cards = {q.number: q for q in self.paper.questions.all()}
        self.assertEqual(cards[1].regions[0]["bbox"], [80.0, 80.0, 900.0, 160.0])
        self.assertEqual(cards[2].regions[0]["bbox"], [80.0, 80.0, 900.0, 160.0])
        self.assertEqual(len(cards[2].regions), 2)

    def test_fast_rereads_flagged_question_and_preserves_geometry(self):
        Block.objects.create(paper=self.paper, seq=12, type="image", page_idx=0, bbox=[200, 185, 320, 250], text="")
        # Recompute the job source after adding the figure block.
        first = json.dumps(
            {
                "questions": [
                    {
                        "number": 1,
                        "section": "一、选择题",
                        "question_type": "single_choice",
                        "block_ids": [10, 12],
                        "stem": "Calculate $6+9$.",
                        "options": {"A": "15", "B": "16", "C": "14", "D": "17"},
                        "confidence": 0.95,
                        "warnings": [],
                    },
                    {
                        "number": 2,
                        "section": "",
                        "question_type": "fill_blank",
                        "block_ids": [11],
                        "stem": "Solve $x-2=0$.",
                        "options": {},
                        "confidence": 0.95,
                        "warnings": ["题干可能不完整"],
                    },
                ]
            },
            ensure_ascii=False,
        )
        reread = json.dumps(
            {
                "number": 2,
                "question_type": "fill_blank",
                "stem": "Solve $x-2=0$ and check the root.",
                "options": {},
                "printed_answer": "",
                "printed_analysis": "",
                "confidence": 0.98,
                "warnings": [],
            },
            ensure_ascii=False,
        )
        self.request.side_effect = [first, self.block_page_one(), reread]
        status = self.run_job()
        self.assertEqual(status["state"], "done", status)
        self.assertEqual(self.request.call_count, 3)
        self.assertEqual(status["report"]["fast"]["reread"], [{"number": 2, "ok": True, "result": "accepted"}])
        q = self.paper.questions.get(number=2)
        self.assertIn("check the root", q.stem)
        self.assertEqual(q.regions[0]["bbox"], [80.0, 170.0, 900.0, 260.0])
        self.assertTrue(any("局部放大重读" in note for note in status["report"]["notes"]))
        q1 = self.paper.questions.get(number=1)
        self.assertEqual(q1.figures[0]["bbox"], [200.0, 185.0, 320.0, 250.0])

    def test_fast_reread_overlaps_next_page_batch(self):
        """A settled page's focused re-read starts before the next page is read."""
        doc = _make_pdf_bytes([["1. Solve x - 2 = 0."], ["2. Calculate 6 + 9."], ["3. Find the even number."]])
        created = self.client.post(
            "/api/papers",
            {"parse_mode": "native", "scan_only": "1", "file": SimpleUploadedFile("three.pdf", doc)},
            **self.headers,
        )
        self.paper = Paper.objects.get(pk=created.json()["paper"]["id"])
        Block.objects.filter(paper=self.paper).delete()
        self.url = f"/api/papers/{self.paper.pk}/intake-agent"

        def vision_page(number, stem):
            return json.dumps(
                {
                    "questions": [
                        {
                            "number": number,
                            "section": "",
                            "question_type": "fill_blank",
                            "boxes": [[80, 80, 900, 160]],
                            "stem": stem,
                            "options": {},
                            "confidence": 0.95,
                            "warnings": ["题干可能不完整"] if number == 1 else [],
                        }
                    ],
                    "warnings": [],
                },
                ensure_ascii=False,
            )

        page0 = vision_page(1, "Solve $x-2=0$.")
        page1 = vision_page(2, "Calculate $6+9$.")
        page2 = vision_page(3, "Find the even number.")
        reread = json.dumps(
            {
                "number": 1,
                "question_type": "fill_blank",
                "stem": "Solve $x-2=0$ and check the root.",
                "options": {},
                "printed_answer": "",
                "printed_analysis": "",
                "confidence": 0.98,
                "warnings": [],
            },
            ensure_ascii=False,
        )
        reread_started = threading.Event()
        release_reread = threading.Event()
        order = []
        lock = threading.Lock()

        def fake_request(prompt, images, token, **kwargs):
            nonlocal order
            if prompt == fast.REREAD_PROMPT:
                with lock:
                    order.append("reread")
                reread_started.set()
                self.assertTrue(release_reread.wait(5))
                return reread
            if "第 3/3 页" in prompt:
                with lock:
                    order.append("page2")
                # This would time out if the page-0 re-read were deferred
                # until after every page had been read.
                self.assertTrue(reread_started.wait(3))
                release_reread.set()
                return page2
            if "第 2/3 页" in prompt:
                return page1
            return page0

        self.request.side_effect = fake_request
        status = self.run_job()
        self.assertEqual(status["state"], "done", status)
        self.assertEqual(self.request.call_count, 4)
        self.assertEqual(order, ["reread", "page2"])
        self.assertEqual(status["report"]["fast"]["reread"], [{"number": 1, "ok": True, "result": "accepted"}])
        self.assertIn("check the root", self.paper.questions.get(number=1).stem)

    def test_fast_budget_stops_and_resumes_from_completed_page(self):
        self.start["budget"] = 1
        self.request.side_effect = [self.block_page_zero(), self.block_page_one()]
        self.assertEqual(self.post(**self.start).status_code, 200)
        self.assertTrue(agent.process_next())
        status = self.status()
        self.assertEqual((status["state"], status["progress"], status["calls"]), ("failed", 1, 1))
        self.assertFalse(self.paper.questions.exists())
        resume = self.start | {"action": "resume", "run": status["run"], "budget": 2}
        self.assertEqual(self.post(**resume).status_code, 200)
        self.assertTrue(agent.process_next())
        status = self.status()
        self.assertEqual(status["state"], "done", status)
        self.assertEqual(self.request.call_count, 2)
        self.assertEqual(self.paper.questions.count(), 3)

    def test_reread_cannot_regress_section_multiple_choice_type(self):
        first = json.dumps(
            {
                "questions": [
                    {
                        "number": 1,
                        "section": "二、多选题",
                        "question_type": "single_choice",
                        "block_ids": [10],
                        "stem": "Calculate $6+9$.",
                        "options": {"A": "15", "B": "16", "C": "14", "D": "17"},
                        "confidence": 0.95,
                        "warnings": ["需核对选项"],
                    },
                    {
                        "number": 2,
                        "section": "",
                        "question_type": "fill_blank",
                        "block_ids": [11],
                        "stem": "Solve $x-2=0$.",
                        "options": {},
                        "confidence": 0.95,
                        "warnings": [],
                    },
                ],
                "warnings": [],
            },
            ensure_ascii=False,
        )
        reread = json.dumps(
            {
                "number": 1,
                "question_type": "single_choice",
                "stem": "Calculate $6+9$.",
                "options": {"A": "15", "B": "16", "C": "14", "D": "17"},
                "printed_answer": "",
                "printed_analysis": "",
                "confidence": 0.98,
                "warnings": [],
            },
            ensure_ascii=False,
        )
        self.request.side_effect = [first, self.block_page_one(), reread]
        status = self.run_job()
        self.assertEqual(status["state"], "done", status)
        card = self.paper.questions.get(number=1)
        self.assertEqual(card.question_type, "multiple_choice")

    def test_reread_guard_keeps_first_reading_when_witness_supports_it(self):
        first = {
            "number": 2,
            "stem": "若 AD⊥BD，AB=5，BC=3，EF=8，求点 D 到 AF 的距离。",
            "options": {},
            "question_type": "fill_blank",
            "regions": [{"page_idx": 0, "bbox": [80, 170, 900, 260]}],
            "_confidence": 0.95,
            "_warnings": ["题干可能不完整"],
        }
        second = {
            "number": 2,
            "stem": "若 AD⊥BD，AB=5，BC=3，FE=8，求点 D 到 AF 的距离。",
            "options": {},
            "question_type": "fill_blank",
            "regions": [{"page_idx": 0, "bbox": [80, 170, 900, 260]}],
            "_confidence": 0.99,
            "_warnings": [],
        }
        result = fast.apply_reread(first, second, witness="(2) 若 AD⊥BD, AB=5, BC=3, EF=8, 求点 D 到 AF 的距离. ∴AE=CF")
        self.assertEqual(result, "kept")
        self.assertIn("EF=8", first["stem"])
        self.assertTrue(first["_reread"])
        # Without a decisive witness the reread must remove a concrete doubt to be accepted.
        first2 = {**first, "_reread": False, "_audit_flags": []}
        same = fast.apply_reread(first2, {**first, "_warnings": []})
        self.assertEqual(same, "same")

    def test_block_geometry_derives_image_option_figures_and_clears_placeholders(self):
        blocks = fast.visible_blocks(
            [
                {"seq": 53, "type": "text", "bbox": [92, 587, 920, 629], "text": "5. stem"},
                {"seq": 54, "type": "text", "bbox": [82, 659, 110, 674], "text": "A."},
                {"seq": 55, "type": "image", "bbox": [115, 623, 268, 709], "text": ""},
                {"seq": 56, "type": "text", "bbox": [533, 665, 556, 681], "text": "B."},
                {"seq": 57, "type": "image", "bbox": [564, 626, 737, 720], "text": ""},
            ]
        )
        obj = {
            "questions": [
                {
                    "number": 5,
                    "block_ids": ["53", 54, 55, 56, 57],
                    "options": {"A": "[图象A，见块55]", "B": "[图象B，见块57]"},
                    "figures": [],
                }
            ]
        }
        fast.attach_block_geometry(obj, blocks)
        row = obj["questions"][0]
        self.assertEqual([f["slot"] for f in row["figures"]], ["A", "B"])
        self.assertEqual(row["figures"][0]["bbox"], [115.0, 623.0, 268.0, 709.0])
        self.assertEqual(row["options"], {"A": "", "B": ""})
        self.assertEqual(len(row["boxes"]), 5)

    def vision_page_zero(self):
        return json.dumps(
            {
                "questions": [
                    {
                        "number": 1,
                        "section": "一、选择题",
                        "question_type": "single_choice",
                        "boxes": [[80, 80, 900, 160]],
                        "stem": "Calculate $6+9$.",
                        "options": {"A": "15", "B": "16", "C": "14", "D": "17"},
                        "confidence": 0.95,
                        "warnings": [],
                    },
                    {
                        "number": 2,
                        "section": "",
                        "question_type": "fill_blank",
                        "boxes": [[80, 170, 900, 260]],
                        "stem": "Solve $x-2=0$.",
                        "options": {},
                        "confidence": 0.95,
                        "warnings": [],
                    },
                ],
                "warnings": [],
            },
            ensure_ascii=False,
        )

    def test_fast_failed_page_retries_and_keeps_batch_sibling_result(self):
        def responder(prompt, *args, **kwargs):
            if "第 2/2 页" in prompt:
                return self.block_page_one()
            if "上次输出未通过校验" in prompt:
                return self.block_page_zero()
            return "not valid json"

        self.request.side_effect = responder
        with patch.object(agent, "FAST_CONCURRENCY", 2):
            status = self.run_job()
        self.assertEqual(status["state"], "done", status)
        self.assertEqual(self.request.call_count, 3)
        self.assertEqual(status["calls"], 3)
        self.assertEqual(status["report"]["count"], 3)
        self.assertEqual(status["report"]["fast"]["strategy"], "block_guided")
        self.assertTrue(status["report"]["fast"]["pages"]["0"].get("retried"))
        self.assertEqual(status["report"]["fast"]["pages"]["1"]["source"], "block")
        self.assertTrue(any("正在重试一次" in note for note in status["report"]["notes"]))

    def test_fast_page_retry_failure_falls_back_and_keeps_sibling(self):
        fallback_cards = [
            {
                "number": 1,
                "section": "一、选择题",
                "question_type": "single_choice",
                "stem": "Calculate $6+9$.",
                "options": {"A": "15", "B": "16", "C": "14", "D": "17"},
                "figures": [],
                "regions": [{"page_idx": 0, "bbox": [80.0, 80.0, 900.0, 160.0]}],
                "_confidence": 0.95,
                "_warnings": [],
                "_fast_source": "ai_fallback",
            }
        ]

        def responder(prompt, *args, **kwargs):
            if "第 2/2 页" in prompt:
                return self.block_page_one()
            return "still not valid json"

        self.request.side_effect = responder
        with (
            patch.object(agent, "FAST_CONCURRENCY", 2),
            patch.object(agent, "photo_page", return_value=(fallback_cards, ["分区识读完成"])) as fallback,
        ):
            status = self.run_job()
        self.assertEqual(status["state"], "done", status)
        self.assertEqual(fallback.call_count, 1)
        self.assertEqual(self.request.call_count, 3)
        self.assertEqual(status["report"]["fast"]["strategy"], "mixed")
        self.assertEqual(status["report"]["fast"]["pages"]["0"]["source"], "ai_fallback")
        self.assertEqual(status["report"]["fast"]["pages"]["1"]["source"], "block")
        self.assertIn(2, list(self.paper.questions.values_list("number", flat=True)))
        self.assertTrue(any("已改用分区识读兜底" in note for note in status["report"]["notes"]))

    def test_fast_reloads_blocks_between_batches(self):
        block_rows = list(Block.objects.filter(paper=self.paper).values("seq", "type", "page_idx", "bbox", "text"))
        Block.objects.filter(paper=self.paper).delete()

        def responder(prompt, *args, **kwargs):
            if "第 1/2 页" in prompt:
                for row in block_rows:
                    Block.objects.create(paper=self.paper, **row)
                return self.vision_page_zero()
            return self.block_page_one()

        self.request.side_effect = responder
        status = self.run_job()
        self.assertEqual(status["state"], "done", status)
        self.assertEqual(status["report"]["fast"]["pages"]["0"]["source"], "vision")
        self.assertEqual(status["report"]["fast"]["pages"]["1"]["source"], "block")
        self.assertEqual(status["report"]["fast"]["strategy"], "mixed")
        self.assertIn("[21|text|", self.request.call_args_list[1].args[0])

    def test_cross_page_image_tail_recovers_unlabelled_formula_before_reread(self):
        self.b11.bbox = [510, 770, 670, 810]
        self.b11.save()
        Block.objects.create(
            paper=self.paper, seq=12, type="equation", page_idx=0, bbox=[550, 815, 650, 845], text="2+2=4"
        )
        self.b21.text = "B. 2+2=5"
        self.b21.save()
        self.b22.text = "C. 2+2=6 D. 2+2=7"
        self.b22.save()
        options = {"A": "2+2=4", "B": "2+2=5", "C": "2+2=6", "D": "2+2=7"}

        def responder(prompt, *args, **kwargs):
            if prompt == fast.REREAD_PROMPT:
                return json.dumps({"stem": "选出正确等式", "options": options, "confidence": 0.99})
            row = {"number": 11, "question_type": "unknown", "confidence": 0.99, "options": {}}
            if "第 2/2 页" in prompt:
                row.update(stem="", block_ids=[21, 22])
            else:
                row.update(stem="选出正确等式", section="二、选择题：有多项符合要求", block_ids=[11])
            return json.dumps({"questions": [row], "warnings": []})

        self.request.side_effect = responder
        status = self.run_job()
        self.assertEqual(status["state"], "done", status)
        self.assertEqual(self.request.call_count, 3)
        question = self.paper.questions.get()
        self.assertEqual(question.options, options)
        self.assertEqual(question.question_type, "multiple_choice")
        self.assertEqual([r["page_idx"] for r in question.regions], [0, 0, 1, 1])
        self.assertEqual(question.regions[1]["bbox"], [520, 815, 650, 845])

    def test_option_search_uses_last_printed_line_even_with_tall_side_diagram(self):
        blocks = [
            {"seq": 1, "page_idx": 0, "type": "text", "bbox": [500, 740, 710, 790]},
            {"seq": 2, "page_idx": 0, "type": "equation", "bbox": [535, 795, 640, 830]},
            {"seq": 3, "page_idx": 0, "type": "image", "bbox": [760, 730, 900, 940]},
        ]
        for included in (False, True):
            ids = [1, 2, 3] if included else [1, 3]
            regions = [{"page_idx": 0, "bbox": b["bbox"]} for b in blocks if b["seq"] in ids]
            regions.append({"page_idx": 1, "bbox": [60, 100, 450, 200]})
            card = {"number": 7, "regions": regions, "options": {"B": "乙", "C": "丙"}, "_block_ids": ids}
            fast.recover_option_region(card, blocks, [])
            fast.recover_option_region(card, blocks, [])
            self.assertEqual(len(regions), 4)
            self.assertEqual(regions[1]["bbox"], [505, 795, 640, 830])
            self.assertEqual(regions[2]["bbox"], blocks[2]["bbox"])
            self.assertEqual(blocks[1]["bbox"][0], 535)

    def test_gaps_need_reread_even_with_three_options_but_images_count(self):
        for keys in ("BCD", "ACD", "ABD"):
            card = {"stem": "题干", "question_type": "unknown", "options": dict.fromkeys(keys, "内容")}
            self.assertTrue(fast.needs_reread(card))
            self.assertTrue(fast.has_hard_reread_flag(card))
            self.assertEqual(fast.apply_reread(card, {"stem": "题干", "options": {"A": "甲"}}), "rejected")
        card["figures"] = [{"slot": "C"}]
        self.assertFalse(fast.refresh_audit(card))
        self.assertFalse(fast.needs_reread({"stem": "三选一", "options": dict.fromkeys("ABC", "内容")}))

    def test_option_fragment_then_explicit_continuation_preserves_all_boxes(self):
        def part(page, y, stem, options):
            return {
                "number": 11,
                "section": "",
                "question_type": "unknown",
                "regions": [{"page_idx": page, "bbox": [80, y, 900, y + 40]}],
                "stem": stem,
                "options": options,
                "figures": [],
            }

        cards, notes = [], []
        head = part(0, 700, "已知某函数，则", {})
        head["regions"].append({"page_idx": 0, "bbox": [80, 750, 400, 800]})
        option = part(0, 840, "", {"B": "乙"})
        tail = part(1, 50, "", {"C": "丙", "D": "丁"})
        tail["continued"] = True
        agent.merge(cards, [head, option], notes)
        agent.merge(cards, [tail], notes)
        self.assertEqual(len(cards), 1)
        self.assertEqual(cards[0]["options"], {"B": "乙", "C": "丙", "D": "丁"})
        self.assertEqual(len(cards[0]["regions"]), 4)
        self.assertTrue(any("核对选项" in note for note in notes))

    def test_option_merge_rejects_ambiguous_neighbors(self):
        head = {
            "number": 11,
            "section": "二、多选题",
            "question_type": "multiple_choice",
            "regions": [{"page_idx": 0}],
            "stem": "题干",
            "options": {"A": "甲"},
            "figures": [],
        }
        tail = {**head, "regions": [{"page_idx": 1}], "stem": "", "options": {"B": "乙"}}
        for change in (
            {"section": "三、单选题"},
            {"number": 12},
            {"stem": "另一道题"},
            {"options": {"A": "冲突"}},
            {"options": {}},
            {"regions": [{"page_idx": 2}]},
        ):
            with self.subTest(change=change):
                self.assertFalse(agent._option_continuation(head, {**tail, **change}))

    def test_zero_number_options_can_replace_only_placeholders_and_extend_clipped_formula(self):
        head = {
            "number": 11,
            "section": "",
            "stem": "已知函数",
            "question_type": "multiple_choice",
            "figures": [],
            "options": dict.fromkeys("ABCD", "[无法辨认]"),
            "regions": [{"page_idx": 0, "bbox": [515, 759, 947, 860]}],
        }
        tail = {
            "number": 0,
            "stem": "",
            "question_type": "multiple_choice",
            "options": {"B": "乙", "C": "丙", "D": "丁"},
            "boxes": [[60, 70, 470, 210]],
            "figures": [],
        }
        for extra in (
            {"continued": False},
            {"stem": "新题"},
            {"options": {"A": "甲", "B": "乙"}},
            {"options": {"B": "乙", "D": "丁"}},
        ):
            self.assertFalse(fast._recover_unnumbered_options({"questions": [{**tail, **extra}]}, head))
        self.assertFalse(fast._recover_unnumbered_options({"questions": [dict(tail), {"number": 14}]}, head))
        self.assertFalse(
            fast._recover_unnumbered_options({"questions": [dict(tail)]}, {**head, "options": {"C": "已有"}})
        )
        rows, _ = fast.normalize_response(
            json.dumps({"questions": [tail], "warnings": []}), self.paper, 1, head, agent.parse_page
        )
        cards = [head]
        agent.merge(cards, rows)
        self.assertEqual(len(cards), 1)
        self.assertEqual(head["options"], {"A": "[无法辨认]", **tail["options"]})
        self.assertEqual(head["stem"], "已知函数")
        fast.recover_option_region(
            head,
            [
                {"type": "text", "page_idx": 0, "seq": 10, "bbox": [519, 793, 665, 844]},
                {"type": "equation", "page_idx": 0, "seq": 11, "bbox": [556, 849, 631, 873]},
            ],
            [],
        )
        self.assertEqual(head["regions"][0]["bbox"], [515, 759, 947, 873])
        self.assertTrue(fast.needs_reread(head))

    def test_next_section_not_in_option_crop(self):
        tail = {"page_idx": 1, "bbox": [60, 20, 480, 270]}
        card = {"regions": [{"page_idx": 0}, tail], "options": dict.fromkeys("ABCD", "text")}
        blocks = [
            {"page_idx": 1, "type": "text", "text": text, "bbox": [55, y, 310, y + 40]}
            for text, y in [("B. choice", 65), ("C. choice D. choice", 140), ("三、填空题", 230)]
        ]
        fast.trim_option_tail(card, blocks[:2])
        self.assertEqual(tail["bbox"][3], 270)
        fast.trim_option_tail(card, blocks)
        self.assertEqual(tail["bbox"], [60, 20, 480, 228])

    def test_split_options_across_pages_without_continuation(self):
        Block.objects.filter(paper=self.paper).delete()

        def part(boxes, stem, options):
            return {
                "number": 11,
                "section": "二、多选题",
                "question_type": "unknown",
                "boxes": boxes,
                "stem": stem,
                "options": options,
                "confidence": 0.99,
            }

        first = [
            part([[80, 720, 900, 760], [80, 770, 900, 820]], "选出偶数。", {"A": "1"}),
            part([[80, 830, 900, 890]], "", {"B": "2"}),
        ]
        second = [part([[80, 50, 900, 150]], "", {"C": "3", "D": "4"})]

        def responder(prompt, *args, **kwargs):
            return json.dumps({"questions": second if "第 2/2 页" in prompt else first, "warnings": []})

        self.request.side_effect = responder
        with patch.object(fast, "needs_reread", return_value=False):
            status = self.run_job()
        self.assertEqual(status["state"], "done", status)
        self.assertEqual(status["report"]["count"], 1)
        question = self.paper.questions.get(number=11)
        self.assertEqual(question.stem, "选出偶数。")
        self.assertEqual(question.options, {"A": "1", "B": "2", "C": "3", "D": "4"})
        self.assertEqual([r["page_idx"] for r in question.regions], [0, 0, 0, 1])
        self.assertEqual(question.question_type, "multiple_choice")

    def test_fast_pure_vision_continuation_with_unknown_number_merges_into_previous(self):
        Block.objects.filter(paper=self.paper).delete()
        page_one = json.dumps(
            {
                "questions": [
                    {
                        "number": 0,
                        "continued": True,
                        "section": "",
                        "question_type": "fill_blank",
                        "boxes": [[80, 60, 400, 110]],
                        "stem": "（第二问）求根。",
                        "options": {},
                        "confidence": 0.95,
                        "warnings": [],
                    },
                    {
                        "number": 3,
                        "section": "二、多选题",
                        "question_type": "single_choice",
                        "boxes": [[80, 120, 900, 250]],
                        "stem": "Find the even number.",
                        "options": {"A": "3", "B": "4", "C": "5", "D": "7"},
                        "confidence": 0.95,
                        "warnings": [],
                    },
                ],
                "warnings": [],
            },
            ensure_ascii=False,
        )

        def responder(prompt, *args, **kwargs):
            return page_one if "第 2/2 页" in prompt else self.vision_page_zero()

        self.request.side_effect = responder
        with patch.object(agent, "FAST_CONCURRENCY", 2):
            status = self.run_job()
        self.assertEqual(status["state"], "done", status)
        self.assertEqual(status["report"]["count"], 3)
        self.assertEqual(status["report"]["fast"]["strategy"], "vision_fallback")
        q2 = self.paper.questions.get(number=2)
        self.assertIn("Solve $x-2=0$.", q2.stem)
        self.assertIn("第二问", q2.stem)
        self.assertEqual({r["page_idx"] for r in q2.regions}, {0, 1})
        self.assertTrue(
            any("首题未给出续题号，已并入上页末题第 2 题" in note for note in status["report"]["notes"]),
            status["report"]["notes"],
        )

    def test_parse_page_downgrades_mismatched_continuation_number(self):
        previous = {"number": 5, "options": {}, "stem": "前文"}
        raw = json.dumps(
            {
                "questions": [
                    {
                        "number": 9,
                        "continued": True,
                        "box": [80, 60, 900, 160],
                        "boxes": [[80, 60, 900, 160]],
                        "stem": "（续）后文",
                        "options": {},
                        "question_type": "fill_blank",
                        "section": "",
                    }
                ]
            },
            ensure_ascii=False,
        )
        cards, notes = agent.parse_page(raw, self.paper, 1, previous)
        self.assertEqual(cards[0]["number"], 5)
        self.assertTrue(cards[0]["continued"])
        self.assertTrue(any("第 9 题标为续题，已按上页末题第 5 题并入" in note for note in notes), notes)

    def test_fast_mode_requires_vision_and_cloud_opt_in(self):
        invalid = self.start | {"allow_cloud": False}
        self.assertEqual(self.post(**invalid).status_code, 409)
        self.config["vision"] = False
        self.assertEqual(self.post(**self.start).status_code, 409)
        self.request.assert_not_called()

    def test_invalid_fast_strategy_rejected(self):
        bad = self.start | {"fast_strategy": "unknown_strategy"}
        self.assertEqual(self.post(**bad).status_code, 409)
        self.request.assert_not_called()

    def test_vision_then_snap_starts_immediately_and_snaps_late_blocks_without_recalling_model(self):
        saved_blocks = list(Block.objects.filter(paper=self.paper).values("seq", "type", "page_idx", "bbox", "text"))
        Block.objects.filter(paper=self.paper).delete()
        Paper.objects.filter(pk=self.paper.pk).update(
            status=Paper.Status.PARSING, processing_plan={**(self.paper.processing_plan or {}), "mode": "mineru"}
        )
        # Shifted/overlapping pure-vision boxes: Q1 dips into Q2, Q3 misses bottom options.
        page0 = json.dumps(
            {
                "questions": [
                    {
                        "number": 1,
                        "section": "一、选择题",
                        "question_type": "single_choice",
                        "boxes": [[70, 95, 910, 200]],
                        "stem": "Calculate $6+9$.",
                        "options": {"A": "15", "B": "16", "C": "14", "D": "17"},
                        "confidence": 0.95,
                        "warnings": [],
                    },
                    {
                        "number": 2,
                        "section": "",
                        "question_type": "fill_blank",
                        "boxes": [[75, 195, 910, 275]],
                        "stem": "Solve $x-2=0$.",
                        "options": {},
                        "confidence": 0.95,
                        "warnings": [],
                    },
                ],
                "warnings": [],
            },
            ensure_ascii=False,
        )
        page1 = json.dumps(
            {
                "questions": [
                    {
                        "number": 3,
                        "section": "二、多选题",
                        "question_type": "single_choice",
                        "boxes": [[75, 115, 910, 195]],
                        "stem": "Find the even number.",
                        "options": {"A": "3", "B": "4", "C": "5", "D": "7"},
                        "confidence": 0.95,
                        "warnings": [],
                    }
                ],
                "warnings": [],
            },
            ensure_ascii=False,
        )

        def responder(prompt, *args, **kwargs):
            # Both calls must be pure vision (no block overlay / block list).
            self.assertIn("只看这一页原卷图像", prompt)
            if "第 2/2 页" in prompt:
                # MinerU blocks land late, only while the second page is running.
                for row in saved_blocks:
                    Block.objects.create(paper=self.paper, **row)
                return page1
            return page0

        self.request.side_effect = responder
        self.start = self.start | {"fast_strategy": "vision_then_snap"}
        with patch.object(agent, "_fast_wait_blocks", side_effect=AssertionError("must not wait for blocks")):
            status = self.run_job()
        self.assertEqual(status["state"], "done", status)
        # Never re-calls the model after blocks arrive.
        self.assertEqual(self.request.call_count, 2)
        self.assertEqual(status["calls"], 2)
        fast_info = status["report"]["fast"]
        self.assertEqual(fast_info["strategy"], "vision_then_snap")
        self.assertEqual(fast_info["requested_strategy"], "vision_then_snap")
        self.assertEqual(fast_info["snapped_pages"], [0, 1])
        self.assertEqual(fast_info["pages"]["0"]["source"], "vision_snapped")
        self.assertEqual(fast_info["pages"]["1"]["source"], "vision_snapped")
        cards = {q.number: q for q in self.paper.questions.all()}
        self.assertEqual(cards[1].regions[0]["bbox"], [80.0, 80.0, 900.0, 160.0])
        self.assertEqual(cards[2].regions[0]["bbox"], [80.0, 170.0, 900.0, 260.0])
        # Q3 rescues its option block (seq 22) and excludes heading block (seq 20).
        self.assertEqual(cards[3].regions[0]["bbox"], [80.0, 120.0, 900.0, 250.0])
        self.assertEqual(cards[3].question_type, "multiple_choice")
        self.assertEqual(cards[1].stem, "Calculate $6+9$.")

    def test_vision_then_snap_keeps_pure_vision_when_no_blocks_arrive(self):
        Block.objects.filter(paper=self.paper).delete()
        page1 = json.dumps(
            {
                "questions": [
                    {
                        "number": 3,
                        "section": "二、多选题",
                        "question_type": "single_choice",
                        "boxes": [[85, 125, 895, 245]],
                        "stem": "Find the even number.",
                        "options": {"A": "3", "B": "4", "C": "5", "D": "7"},
                        "confidence": 0.95,
                        "warnings": [],
                    }
                ],
                "warnings": [],
            },
            ensure_ascii=False,
        )
        self.request.side_effect = [self.vision_page_zero(), page1]
        self.start = self.start | {"fast_strategy": "vision_then_snap"}
        status = self.run_job()
        self.assertEqual(status["state"], "done", status)
        self.assertEqual(self.request.call_count, 2)
        fast_info = status["report"]["fast"]
        self.assertEqual(fast_info["strategy"], "vision_fallback")
        self.assertEqual(fast_info["requested_strategy"], "vision_then_snap")
        self.assertEqual(fast_info["snapped_pages"], [])
        self.assertEqual(fast_info["pages"]["0"]["source"], "vision")
        self.assertEqual(fast_info["pages"]["1"]["source"], "vision")
        self.assertEqual(self.paper.questions.get(number=3).regions[0]["bbox"], [85.0, 125.0, 895.0, 245.0])

    def test_vision_then_snap_partial_pages_with_blocks(self):
        # Only page 0 has blocks; page 1 has none.
        Block.objects.filter(paper=self.paper, page_idx=1).delete()
        page1 = json.dumps(
            {
                "questions": [
                    {
                        "number": 3,
                        "section": "二、多选题",
                        "question_type": "single_choice",
                        "boxes": [[85, 125, 895, 245]],
                        "stem": "Find the even number.",
                        "options": {"A": "3", "B": "4", "C": "5", "D": "7"},
                        "confidence": 0.95,
                        "warnings": [],
                    }
                ],
                "warnings": [],
            },
            ensure_ascii=False,
        )
        self.request.side_effect = [self.vision_page_zero(), page1]
        self.start = self.start | {"fast_strategy": "vision_then_snap"}
        status = self.run_job()
        self.assertEqual(status["state"], "done", status)
        fast_info = status["report"]["fast"]
        self.assertEqual(fast_info["strategy"], "vision_then_snap")
        self.assertEqual(fast_info["snapped_pages"], [0])
        self.assertEqual(fast_info["pages"]["0"]["source"], "vision_snapped")
        self.assertEqual(fast_info["pages"]["1"]["source"], "vision")
        self.assertEqual(self.paper.questions.get(number=1).regions[0]["bbox"], [80.0, 80.0, 900.0, 160.0])
        self.assertEqual(self.paper.questions.get(number=3).regions[0]["bbox"], [85.0, 125.0, 895.0, 245.0])

    def test_vision_then_snap_resumes_with_blocks_that_arrived_while_paused(self):
        saved_blocks = list(Block.objects.filter(paper=self.paper).values("seq", "type", "page_idx", "bbox", "text"))
        Block.objects.filter(paper=self.paper).delete()
        page0_shifted = json.dumps(
            {
                "questions": [
                    {
                        "number": 1,
                        "section": "一、选择题",
                        "question_type": "single_choice",
                        "boxes": [[70, 90, 910, 175]],
                        "stem": "Calculate $6+9$.",
                        "options": {"A": "15", "B": "16", "C": "14", "D": "17"},
                        "confidence": 0.95,
                        "warnings": [],
                    },
                    {
                        "number": 2,
                        "section": "",
                        "question_type": "fill_blank",
                        "boxes": [[70, 180, 910, 270]],
                        "stem": "Solve $x-2=0$.",
                        "options": {},
                        "confidence": 0.95,
                        "warnings": [],
                    },
                ],
                "warnings": [],
            },
            ensure_ascii=False,
        )
        page1 = json.dumps(
            {
                "questions": [
                    {
                        "number": 3,
                        "section": "二、多选题",
                        "question_type": "single_choice",
                        "boxes": [[75, 115, 910, 200]],
                        "stem": "Find the even number.",
                        "options": {"A": "3", "B": "4", "C": "5", "D": "7"},
                        "confidence": 0.95,
                        "warnings": [],
                    }
                ],
                "warnings": [],
            },
            ensure_ascii=False,
        )
        self.start = self.start | {"budget": 1, "fast_strategy": "vision_then_snap"}
        self.request.side_effect = [page0_shifted, page1]
        status = self.run_job()
        self.assertEqual((status["state"], status["progress"], status["calls"]), ("failed", 1, 1))
        # MinerU finishes while the job is paused/failed.
        for row in saved_blocks:
            Block.objects.create(paper=self.paper, **row)
        resume = self.start | {"action": "resume", "run": status["run"], "budget": 2}
        self.assertEqual(self.post(**resume).status_code, 200)
        self.assertTrue(agent.process_next())
        final = self.status()
        self.assertEqual(final["state"], "done", final)
        # Page 0 was NOT re-read; only page 1 called the model, yet both pages snapped.
        self.assertEqual(self.request.call_count, 2)
        self.assertEqual(final["report"]["fast"]["strategy"], "vision_then_snap")
        self.assertEqual(final["report"]["fast"]["snapped_pages"], [0, 1])
        self.assertEqual(self.paper.questions.get(number=1).regions[0]["bbox"], [80.0, 80.0, 900.0, 160.0])
        self.assertEqual(self.paper.questions.get(number=3).regions[0]["bbox"], [80.0, 120.0, 900.0, 250.0])

    def test_vision_then_snap_preserves_retry_and_reread_overlap(self):
        page1 = json.dumps(
            {
                "questions": [
                    {
                        "number": 3,
                        "section": "二、多选题",
                        "question_type": "single_choice",
                        "boxes": [[80, 120, 900, 210]],
                        "stem": "Find the even number.",
                        "options": {"A": "3", "B": "4", "C": "5", "D": "7"},
                        "confidence": 0.95,
                        "warnings": [],
                    }
                ],
                "warnings": [],
            },
            ensure_ascii=False,
        )
        page0_flagged = json.dumps(
            {
                "questions": [
                    {
                        "number": 1,
                        "section": "一、选择题",
                        "question_type": "single_choice",
                        "boxes": [[70, 90, 910, 175]],
                        "stem": "Calculate $6+9$.",
                        "options": {"A": "15", "B": "16", "C": "14", "D": "17"},
                        "confidence": 0.95,
                        "warnings": [],
                    },
                    {
                        "number": 2,
                        "section": "",
                        "question_type": "fill_blank",
                        "boxes": [[75, 185, 910, 270]],
                        "stem": "Solve $x-2=0$.",
                        "options": {},
                        "confidence": 0.95,
                        "warnings": ["题干可能不完整"],
                    },
                ],
                "warnings": [],
            },
            ensure_ascii=False,
        )
        reread = json.dumps(
            {
                "number": 2,
                "question_type": "fill_blank",
                "stem": "Solve $x-2=0$ and check.",
                "options": {},
                "printed_answer": "",
                "printed_analysis": "",
                "confidence": 0.98,
                "warnings": [],
            },
            ensure_ascii=False,
        )

        def responder(prompt, *args, **kwargs):
            if prompt == fast.REREAD_PROMPT:
                return reread
            if "第 2/2 页" in prompt:
                return page1
            if "上次输出未通过校验" in prompt:
                return page0_flagged
            return "not json"

        self.request.side_effect = responder
        self.start = self.start | {"fast_strategy": "vision_then_snap"}
        with patch.object(agent, "FAST_CONCURRENCY", 2):
            status = self.run_job()
        self.assertEqual(status["state"], "done", status)
        self.assertEqual(self.request.call_count, 4)
        self.assertTrue(status["report"]["fast"]["pages"]["0"].get("retried"))
        self.assertEqual(status["report"]["fast"]["strategy"], "vision_then_snap")
        self.assertEqual(status["report"]["fast"]["reread"], [{"number": 2, "ok": True, "result": "accepted"}])
        q2 = self.paper.questions.get(number=2)
        self.assertIn("and check", q2.stem)
        self.assertEqual(q2.regions[0]["bbox"], [80.0, 170.0, 900.0, 260.0])

    def test_snap_page_to_blocks_excludes_handwriting_and_handles_mixed_and_two_columns(self):
        # 1) Mixed block + handwriting in blank space + vision figure snapping.
        cards = [
            {
                "number": 1,
                "section": "一、选择题",
                "question_type": "single_choice",
                "stem": "如图，已知集合 $A=\\{1,2\\}$，求交集。",
                "options": {"A": "1", "B": "2", "C": "3", "D": "4"},
                "regions": [{"page_idx": 0, "bbox": [70, 95, 910, 230]}],
                "figures": [{"page_idx": 0, "slot": "stem", "bbox": [640, 110, 880, 210]}],
                "_fast_source": "vision",
                "_confidence": 0.95,
                "_warnings": [],
            },
            {
                "number": 2,
                "section": "",
                "question_type": "free_response",
                "stem": "已知函数 $f(x)=x^2-2x+3$，求最小值。",
                "options": {},
                "regions": [{"page_idx": 0, "bbox": [70, 250, 910, 340]}],
                "figures": [],
                "_fast_source": "vision",
                "_confidence": 0.95,
                "_warnings": [],
            },
        ]
        blocks = [
            {"seq": 1, "type": "title", "page_idx": 0, "bbox": [180, 15, 820, 48], "text": "2026高一数学期中试卷"},
            {"seq": 2, "type": "text", "page_idx": 0, "bbox": [80, 55, 500, 82], "text": "一、选择题：本题共8小题"},
            {
                "seq": 3,
                "type": "text",
                "page_idx": 0,
                "bbox": [80, 90, 620, 160],
                "text": "1. 如图，已知集合 A={1,2}，求交集。",
            },
            {"seq": 4, "type": "image", "page_idx": 0, "bbox": [650, 95, 890, 195], "text": ""},
            {
                "seq": 5,
                "type": "text",
                "page_idx": 0,
                "bbox": [80, 170, 620, 280],
                "text": "A. 1 B. 2 C. 3 D. 4\n2. 已知函数 f(x)=x^2-2x+3，求最小值。",
            },
            # Student scratchwork far below Q2 must not be swallowed.
            {"seq": 6, "type": "text", "page_idx": 0, "bbox": [140, 450, 760, 560], "text": "解：原式等于零所以选B"},
            {"seq": 7, "type": "footer", "page_idx": 0, "bbox": [420, 960, 580, 985], "text": "第1页 共4页"},
        ]
        result = fast.snap_page_to_blocks(cards, 0, blocks)
        self.assertEqual(result["snapped"], 2)
        # Figure snapped tightly to image block 4.
        self.assertEqual(cards[0]["figures"][0]["bbox"], [650.0, 95.0, 890.0, 195.0])
        # Mixed block 5 shared by Q1 and Q2 -> yellow flag without triggering reread!
        self.assertIn(5, cards[0]["_block_ids"])
        self.assertIn(5, cards[1]["_block_ids"])
        self.assertNotIn(6, cards[1]["_block_ids"])
        self.assertLessEqual(cards[1]["regions"][0]["bbox"][3], 280.0)
        self.assertTrue(any("同时匹配第1、2题" in n for n in result["notes"]), result["notes"])
        self.assertIn("混合版面块重叠，需核对", cards[0]["_audit_flags"])
        self.assertFalse(fast.needs_reread(cards[0]))
        self.assertFalse(fast.needs_reread(cards[1]))

        # 2) Two-column cross-column question does not collapse into a full-page box.
        two_col_cards = [
            {
                "number": 1,
                "section": "",
                "question_type": "free_response",
                "stem": "左栏第一题计算 $a+b$ 的值。",
                "options": {},
                "regions": [{"page_idx": 0, "bbox": [50, 80, 460, 320]}],
                "figures": [],
                "_fast_source": "vision",
            },
            {
                "number": 2,
                "section": "",
                "question_type": "single_choice",
                "stem": "跨栏第二题已知数列求前n项和。",
                "options": {"A": "10", "B": "20", "C": "30", "D": "40"},
                "regions": [{"page_idx": 0, "bbox": [50, 740, 460, 910]}, {"page_idx": 0, "bbox": [540, 80, 950, 190]}],
                "figures": [],
                "_fast_source": "vision",
            },
            {
                "number": 3,
                "section": "",
                "question_type": "free_response",
                "stem": "右栏第三题证明三角形全等。",
                "options": {},
                "regions": [{"page_idx": 0, "bbox": [540, 240, 950, 500]}],
                "figures": [],
                "_fast_source": "vision",
            },
        ]
        two_col_blocks = [
            {
                "seq": 10,
                "type": "text",
                "page_idx": 0,
                "bbox": [60, 90, 450, 300],
                "text": "1. 左栏第一题计算 a+b 的值。",
            },
            {
                "seq": 11,
                "type": "text",
                "page_idx": 0,
                "bbox": [60, 750, 450, 900],
                "text": "2. 跨栏第二题已知数列求前n项和。",
            },
            {"seq": 12, "type": "text", "page_idx": 0, "bbox": [550, 90, 940, 180], "text": "A. 10 B. 20 C. 30 D. 40"},
            {
                "seq": 13,
                "type": "text",
                "page_idx": 0,
                "bbox": [550, 250, 940, 490],
                "text": "3. 右栏第三题证明三角形全等。",
            },
        ]
        res2 = fast.snap_page_to_blocks(two_col_cards, 0, two_col_blocks)
        self.assertEqual(res2["snapped"], 3)
        self.assertEqual(len(two_col_cards[1]["regions"]), 2)
        self.assertEqual(two_col_cards[1]["regions"][0]["bbox"], [60.0, 750.0, 450.0, 900.0])
        self.assertEqual(two_col_cards[1]["regions"][1]["bbox"], [550.0, 90.0, 940.0, 180.0])

    def test_snap_page_to_blocks_truncation_guard_and_cross_page_preservation(self):
        cards = [
            {
                "number": 4,
                "section": "",
                "question_type": "free_response",
                "stem": "前页题干内容足够长。\n（2）求当 $a=1$ 时函数 $f(x)$ 的最小值与单调区间。",
                "options": {},
                "regions": [{"page_idx": 0, "bbox": [80, 760, 900, 940]}, {"page_idx": 1, "bbox": [75, 55, 905, 190]}],
                "figures": [],
                "_block_ids": [99],
                "_fast_source": "vision",
            },
            {
                "number": 5,
                "section": "",
                "question_type": "free_response",
                "stem": "已知椭圆的标准方程为 $\\frac{x^2}{4}+\\frac{y^2}{3}=1$，过右焦点作直线交椭圆于两点，求弦长最大值以及三角形面积范围。",
                "options": {},
                "regions": [{"page_idx": 1, "bbox": [80, 230, 900, 560]}],
                "figures": [],
                "_fast_source": "vision",
            },
        ]
        page1_blocks = [
            {
                "seq": 101,
                "type": "text",
                "page_idx": 1,
                "bbox": [80, 60, 890, 175],
                "text": "（2）求当 a=1 时函数 f(x) 的最小值与单调区间。",
            },
            # Tiny stub block for Q5: MinerU missed almost all of Q5.
            {"seq": 102, "type": "text", "page_idx": 1, "bbox": [80, 235, 220, 265], "text": "5. 已知椭圆"},
        ]
        res = fast.snap_page_to_blocks(cards, 1, page1_blocks)
        # Card 4 snapped on page 1 while preserving page 0 region and block_id 99.
        self.assertEqual(res["snapped"], 1)
        self.assertEqual(cards[0]["regions"][0], {"page_idx": 0, "bbox": [80, 760, 900, 940]})
        self.assertEqual(cards[0]["regions"][1], {"page_idx": 1, "bbox": [80.0, 60.0, 890.0, 175.0]})
        self.assertEqual(cards[0]["_block_ids"], [99, 101])
        # Card 5 hit truncation guardrail: kept pure-vision region & flagged yellow without reread.
        self.assertEqual(cards[1]["regions"][0]["bbox"], [80, 230, 900, 560])
        self.assertIn("版面块覆盖不全，保留视觉题框", cards[1]["_audit_flags"])
        self.assertFalse(fast.needs_reread(cards[1]))

    def test_snap_page_to_blocks_rescues_option_images_and_stem_figure(self):
        cards = [
            {
                "number": 1,
                "section": "一、选择题",
                "question_type": "single_choice",
                "stem": "下列函数图象正确的是（ ）。",
                "options": {},
                "regions": [{"page_idx": 0, "bbox": [70, 70, 920, 320]}],
                "figures": [],
                "_fast_source": "vision",
            },
            {
                "number": 2,
                "section": "",
                "question_type": "free_response",
                "stem": "如图，在三角形 $ABC$ 中，求边长。",
                "options": {},
                "regions": [{"page_idx": 0, "bbox": [70, 360, 920, 560]}],
                "figures": [],
                "_fast_source": "vision",
            },
        ]
        blocks = [
            {
                "seq": 1,
                "type": "text",
                "page_idx": 0,
                "bbox": [80, 80, 900, 125],
                "text": "1. 下列函数图象正确的是（ ）。",
            },
            {"seq": 2, "type": "text", "page_idx": 0, "bbox": [85, 160, 110, 180], "text": "A."},
            {"seq": 3, "type": "image", "page_idx": 0, "bbox": [115, 135, 300, 220], "text": ""},
            {"seq": 4, "type": "text", "page_idx": 0, "bbox": [520, 160, 545, 180], "text": "B."},
            {"seq": 5, "type": "image", "page_idx": 0, "bbox": [550, 135, 740, 220], "text": ""},
            {
                "seq": 6,
                "type": "text",
                "page_idx": 0,
                "bbox": [80, 370, 560, 440],
                "text": "2. 如图，在三角形 ABC 中，求边长。",
            },
            {"seq": 7, "type": "image", "page_idx": 0, "bbox": [610, 365, 880, 520], "text": ""},
        ]
        res = fast.snap_page_to_blocks(cards, 0, blocks)
        self.assertEqual(res["snapped"], 2)
        self.assertEqual(
            [(f["slot"], f["bbox"]) for f in cards[0]["figures"]],
            [("A", [115.0, 135.0, 300.0, 220.0]), ("B", [550.0, 135.0, 740.0, 220.0])],
        )
        self.assertEqual(cards[1]["figures"], [{"page_idx": 0, "slot": "stem", "bbox": [610.0, 365.0, 880.0, 520.0]}])
        self.assertEqual(cards[1]["regions"][0]["bbox"], [80.0, 365.0, 880.0, 520.0])

    def test_vision_then_snap_commits_cards_even_when_scan_only_mineru_failed(self):
        Block.objects.filter(paper=self.paper).delete()
        Paper.objects.filter(pk=self.paper.pk).update(
            status=Paper.Status.PARSING,
            processing_plan={**(self.paper.processing_plan or {}), "mode": "mineru", "scan_only": True},
        )
        page1 = json.dumps(
            {
                "questions": [
                    {
                        "number": 3,
                        "section": "二、多选题",
                        "question_type": "single_choice",
                        "boxes": [[85, 125, 895, 245]],
                        "stem": "Find the even number.",
                        "options": {"A": "3", "B": "4", "C": "5", "D": "7"},
                        "confidence": 0.95,
                        "warnings": [],
                    }
                ],
                "warnings": [],
            },
            ensure_ascii=False,
        )

        def responder(prompt, *args, **kwargs):
            if "第 2/2 页" in prompt:
                Paper.objects.filter(pk=self.paper.pk).update(status=Paper.Status.FAILED, error="MinerU 401")
                return page1
            return self.vision_page_zero()

        self.request.side_effect = responder
        self.start = self.start | {"fast_strategy": "vision_then_snap"}
        status = self.run_job()
        self.assertEqual(status["state"], "done", status)
        self.paper.refresh_from_db()
        self.assertEqual(self.paper.status, Paper.Status.READY)
        self.assertEqual(self.paper.questions.count(), 3)
        self.assertTrue(any("MinerU 版面扫描未成功" in n for n in status["report"]["notes"]))

    def test_decode_json_repairs_latex_escapes_trailing_commas_think_and_prose(self):
        raw = (
            "<think>先看集合 {x|x>0} 再输出</think>\n"
            "分析完成，集合为 {1, 2}，结果如下：\n"
            "```json\n"
            "{\n"
            '  "questions": [\n'
            "    {\n"
            '      "number": 1,\n'
            '      "stem": "计算 50\\% 与 $2\\times 3 + \\frac{1}{2} + \\theta + \\underline{x}$ 和 $\\\\\\frac{a}{b}$\n第二行",\n'
            '      "options": {"A": "1\\ cm", "B": "2\\:cm",},\n'
            "    },\n"
            "  ],\n"
            '  "warnings": [],\n'
            "}\n"
            "```\n"
        )
        obj = fast.decode_json(raw)
        self.assertEqual(len(obj["questions"]), 1)
        stem = obj["questions"][0]["stem"]
        self.assertIn(r"50\%", stem)
        self.assertIn(r"\times", stem)
        self.assertIn(r"\frac{1}{2}", stem)
        self.assertIn(r"\theta", stem)
        self.assertIn(r"\underline{x}", stem)
        self.assertNotIn("\t", stem)
        self.assertNotIn("\x0c", stem)
        self.assertIn("\n第二行", stem)

    def test_structured_parse_page_tolerates_common_vision_format_glitches(self):
        # Exercises out-of-box figure, string number, flat "box", numeric options,
        # slot alias, qtype alias, out-of-range coords, null warnings, and duplicate box.
        raw = json.dumps(
            {
                "questions": [
                    {
                        "number": "1",
                        "section": "一、选择题",
                        "question_type": "choice",
                        "box": [-3, 80, 600, 160],
                        "stem": "如图，计算 $6+9$。",
                        "options": {"A": 15, "B": 16, "C": 14, "D": 17},
                        "figures": [{"slot": "diagram", "bbox": [650, 85, 890, 155]}],
                        "confidence": 0.95,
                        "warnings": None,
                    },
                    {
                        "number": 2.0,
                        "section": None,
                        "question_type": "blank",
                        "boxes": [[80, 170, 1005, 260]],
                        "stem": "解方程 $x-2=0$。",
                        "options": None,
                        "figures": None,
                        "continued": None,
                    },
                ],
                "warnings": None,
            },
            ensure_ascii=False,
        )
        cards, notes = fast.normalize_response(raw, self.paper, 0, None, agent.parse_page, blocks=None)
        self.assertEqual(len(cards), 2)
        self.assertEqual(cards[0]["number"], 1)
        self.assertEqual(cards[0]["question_type"], "single_choice")
        self.assertEqual(cards[0]["options"], {"A": "15", "B": "16", "C": "14", "D": "17"})
        self.assertEqual(cards[0]["figures"][0]["slot"], "stem")
        # Nearby out-of-box figure was automatically included in regions instead of failing the page.
        self.assertEqual(len(cards[0]["regions"]), 2)
        self.assertTrue(any("配图原落在题框外" in n for n in notes), notes)
        self.assertEqual(cards[1]["number"], 2)
        self.assertEqual(cards[1]["question_type"], "fill_blank")
        self.assertEqual(cards[1]["regions"][0]["bbox"], [80.0, 170.0, 1000.0, 260.0])

    def test_snap_page_to_blocks_rejects_split_rubric_pre_anchor_and_margin_doodle(self):
        cards = [
            {
                "number": 1,
                "section": "一、单项选择题",
                "question_type": "single_choice",
                "stem": "已知集合 $A=\\{1,2\\}$，求元素个数。",
                "options": {"A": "1", "B": "2", "C": "3", "D": "4"},
                # Deliberately loose vision box overlapping rubric above & handwritten note below.
                "regions": [{"page_idx": 0, "bbox": [60, 40, 940, 310]}],
                "figures": [],
                "_fast_source": "vision",
            },
            {
                "number": 2,
                "section": "",
                "question_type": "fill_blank",
                "stem": "若 $x+1=3$，则 $x=$____。",
                "options": {},
                "regions": [{"page_idx": 0, "bbox": [60, 330, 940, 430]}],
                "figures": [],
                "_fast_source": "vision",
            },
        ]
        blocks = [
            # Split 2nd line of section rubric sitting right above Q1.
            {
                "seq": 42,
                "type": "text",
                "page_idx": 0,
                "bbox": [80, 50, 900, 82],
                "text": "在每小题给出的四个选项中，只有一项是符合题目要求的。",
            },
            # Stray exam title / notice sitting above Q1's confirmed "1." anchor.
            {"seq": 44, "type": "text", "page_idx": 0, "bbox": [80, 88, 520, 112], "text": "高一数学第一次月考基础卷"},
            {
                "seq": 10,
                "type": "text",
                "page_idx": 0,
                "bbox": [80, 120, 900, 175],
                "text": "1. 已知集合 A={1,2}，求元素个数。",
            },
            {"seq": 11, "type": "text", "page_idx": 0, "bbox": [80, 182, 900, 225], "text": "A. 1 B. 2 C. 3 D. 4"},
            # Student handwritten note inside Q1's loose vision box bottom.
            {
                "seq": 45,
                "type": "text",
                "page_idx": 0,
                "bbox": [120, 240, 720, 295],
                "text": "因为集合有两个元素所以这题直接选对勾",
            },
            {"seq": 12, "type": "text", "page_idx": 0, "bbox": [80, 340, 580, 400], "text": "2. 若 x+1=3，则 x=____。"},
            # Right-margin doodle image outside Q2's horizontal text span (no figure cue in Q2).
            {"seq": 46, "type": "image", "page_idx": 0, "bbox": [720, 345, 890, 395], "text": ""},
        ]
        res = fast.snap_page_to_blocks(cards, 0, blocks)
        self.assertEqual(res["snapped"], 2)
        self.assertEqual(cards[0]["_block_ids"], [10, 11])
        self.assertEqual(cards[0]["regions"][0]["bbox"], [80.0, 120.0, 900.0, 225.0])
        self.assertEqual(cards[1]["_block_ids"], [12])
        self.assertEqual(cards[1]["regions"][0]["bbox"], [80.0, 340.0, 580.0, 400.0])

    def test_sliding_window_starts_page2_before_slow_page1_and_caps_in_flight_at_two(self):
        doc = _make_pdf_bytes([["1. Q1 stem"], ["2. Q2 stem"], ["3. Q3 stem"]])
        created = self.client.post(
            "/api/papers",
            {"parse_mode": "native", "scan_only": "1", "file": SimpleUploadedFile("slide.pdf", doc)},
            **self.headers,
        )
        self.paper = Paper.objects.get(pk=created.json()["paper"]["id"])
        Block.objects.filter(paper=self.paper).delete()
        self.url = f"/api/papers/{self.paper.pk}/intake-agent"

        def page_json(number, stem, warning=None):
            return json.dumps(
                {
                    "questions": [
                        {
                            "number": number,
                            "section": "",
                            "question_type": "fill_blank",
                            "boxes": [[80, 80, 900, 160]],
                            "stem": stem,
                            "options": {},
                            "confidence": 0.95,
                            "warnings": [warning] if warning else [],
                        }
                    ],
                    "warnings": [],
                },
                ensure_ascii=False,
            )

        page2_started = threading.Event()
        in_flight = 0
        max_seen = 0
        lock = threading.Lock()

        def fake_request(prompt, *args, **kwargs):
            nonlocal in_flight, max_seen
            with lock:
                in_flight += 1
                max_seen = max(max_seen, in_flight)
            try:
                if prompt == fast.REREAD_PROMPT:
                    return json.dumps(
                        {
                            "number": 1,
                            "question_type": "fill_blank",
                            "stem": "Q1 stem reread ok",
                            "options": {},
                            "confidence": 0.98,
                            "warnings": [],
                        },
                        ensure_ascii=False,
                    )
                if "第 1/3 页" in prompt:
                    return page_json(1, "Q1 stem", warning="题干可能不完整")
                if "第 2/3 页" in prompt:
                    # Would deadlock under a fixed [0, 1] batch barrier: Page 2 must
                    # start immediately as soon as Page 0 finishes.
                    self.assertTrue(page2_started.wait(3))
                    return page_json(2, "Q2 stem")
                if "第 3/3 页" in prompt:
                    page2_started.set()
                    return page_json(3, "Q3 stem")
                raise AssertionError(f"unexpected prompt: {prompt[:60]}")
            finally:
                with lock:
                    in_flight -= 1

        self.request.side_effect = fake_request
        self.start = self.start | {"fast_strategy": "vision_then_snap"}
        with patch.object(agent, "FAST_CONCURRENCY", 2):
            status = self.run_job()
        self.assertEqual(status["state"], "done", status)
        self.assertLessEqual(max_seen, 2)
        self.assertEqual(status["report"]["fast"]["timing"]["max_in_flight"], 2)
        self.assertIn("elapsed_s", status["report"]["fast"]["pages"]["0"])

    def test_vision_then_snap_skips_witness_confirmed_and_geometry_only_rereads(self):
        doc = _make_pdf_bytes([["1. stem", "2. stem", "3. stem"]])
        created = self.client.post(
            "/api/papers",
            {"parse_mode": "native", "scan_only": "1", "file": SimpleUploadedFile("witness.pdf", doc)},
            **self.headers,
        )
        self.paper = Paper.objects.get(pk=created.json()["paper"]["id"])
        Block.objects.filter(paper=self.paper).delete()
        Block.objects.create(
            paper=self.paper,
            seq=1,
            type="text",
            page_idx=0,
            bbox=[80, 60, 900, 140],
            text="1. 已知定义在实数集上的函数 f(x)=x^2+2x-3，求函数的最小值。",
        )
        Block.objects.create(
            paper=self.paper, seq=2, type="text", page_idx=0, bbox=[80, 145, 900, 185], text="A. -4 B. -3 C. 0 D. 1"
        )
        Block.objects.create(
            paper=self.paper,
            seq=3,
            type="text",
            page_idx=0,
            bbox=[80, 210, 900, 290],
            text="2. 已知三角形 ABC 的三边长分别为 3, 4, 5，求其外接圆半径。",
        )
        Block.objects.create(
            paper=self.paper,
            seq=4,
            type="text",
            page_idx=0,
            bbox=[80, 320, 900, 400],
            text="3. 已知等差数列前 n 项和为 S_n，求公差 d。",
        )
        self.url = f"/api/papers/{self.paper.pk}/intake-agent"

        page0 = json.dumps(
            {
                "questions": [
                    {
                        "number": 1,
                        "section": "一、选择题",
                        "question_type": "single_choice",
                        "boxes": [[75, 55, 905, 190]],
                        "stem": "已知定义在实数集上的函数 $f(x)=x^2+2x-3$，求函数的最小值。",
                        "options": {"A": "-4", "B": "-3", "C": "0", "D": "1"},
                        # Soft doubt only; MinerU independently matches 100% -> skip reread!
                        "confidence": 0.76,
                        "warnings": ["图片略模糊，需核对"],
                    },
                    {
                        "number": 2,
                        "section": "",
                        "question_type": "free_response",
                        "boxes": [[75, 205, 905, 295]],
                        "stem": "已知三角形 $ABC$ 的三边长分别为 $3, 4, 5$，求其外接圆半径。",
                        "options": {},
                        # Geometry-only warning -> flag yellow, never waste a text reread!
                        "confidence": 0.92,
                        "warnings": ["题框边界位置需核对"],
                    },
                    {
                        "number": 3,
                        "section": "",
                        "question_type": "free_response",
                        "boxes": [[75, 315, 905, 405]],
                        "stem": "已知等差数列前 $n$ 项和为 [无法辨认]，求公差 $d$。",
                        "options": {},
                        # Hard doubt -> MUST still reread!
                        "confidence": 0.70,
                        "warnings": ["公式无法辨认"],
                    },
                ],
                "warnings": [],
            },
            ensure_ascii=False,
        )
        reread3 = json.dumps(
            {
                "number": 3,
                "question_type": "free_response",
                "stem": "已知等差数列前 $n$ 项和为 $S_n$，求公差 $d$。",
                "options": {},
                "confidence": 0.96,
                "warnings": [],
            },
            ensure_ascii=False,
        )
        self.request.side_effect = [page0, reread3]
        self.start = self.start | {"fast_strategy": "vision_then_snap"}
        status = self.run_job()
        self.assertEqual(status["state"], "done", status)
        # Only 1 page call + 1 reread for Q3 (Q1 witness-confirmed, Q2 geometry-only).
        self.assertEqual(self.request.call_count, 2)
        fast_info = status["report"]["fast"]
        self.assertEqual(fast_info["reread"], [{"number": 3, "ok": True, "result": "accepted"}])
        self.assertEqual(fast_info["reread_skipped_witness"], [1])
        flagged_nums = [item["number"] for item in fast_info["flagged"]]
        self.assertIn(1, flagged_nums)
        self.assertIn(2, flagged_nums)
        self.assertIn("$S_n$", self.paper.questions.get(number=3).stem)

    def test_provider_gate_and_anchor_guards(self):
        # Paid model on mixed provider OpenCode Go is not serialized; free model is.
        self.assertFalse(agent.ai._is_rate_limited_free_provider("opencode_go", "deepseek-v4.1-flash"))
        self.assertTrue(agent.ai._is_rate_limited_free_provider("opencode_go", "minimax-m3.1-flash-free"))
        self.assertFalse(agent.ai._is_rate_limited_free_provider("minimax", "DeepSeek-Flash"))
        self.assertTrue(agent.ai._is_rate_limited_free_provider("modelscope", "Qwen/Qwen4-35B-A3B"))

        # Tilted pre-anchor block above Q1 and short option block below Q2's anchor must not leak into Q1.
        cards = [
            {
                "number": 1,
                "section": "一、选择题",
                "question_type": "single_choice",
                "stem": "已知集合 $A=\\{1,2\\}$，求元素个数。",
                "options": {"A": "1", "B": "2", "C": "3", "D": "4"},
                "regions": [{"page_idx": 0, "bbox": [60, 90, 930, 310]}],
                "figures": [],
                "_fast_source": "vision",
            },
            {
                "number": 2,
                "section": "",
                "question_type": "single_choice",
                "stem": "已知复数 $z=1+i$，求 $|z|$。",
                "options": {"A": "1", "B": "2", "C": "3", "D": "4"},
                "regions": [{"page_idx": 0, "bbox": [60, 235, 930, 330]}],
                "figures": [],
                "_fast_source": "vision",
            },
        ]
        blocks = [
            {"seq": 1, "type": "text", "page_idx": 0, "bbox": [80, 95, 500, 124], "text": "高一上期中"},
            {
                "seq": 2,
                "type": "text",
                "page_idx": 0,
                "bbox": [80, 120, 900, 175],
                "text": "1. 已知集合 A={1,2}，求元素个数。",
            },
            {"seq": 3, "type": "text", "page_idx": 0, "bbox": [80, 180, 900, 218], "text": "A. 1 B. 2 C. 3 D. 4"},
            {
                "seq": 4,
                "type": "text",
                "page_idx": 0,
                "bbox": [80, 238, 900, 278],
                "text": "2. 已知复数 z=1+i，求 |z|。",
            },
            {"seq": 5, "type": "text", "page_idx": 0, "bbox": [80, 282, 900, 315], "text": "A. 1 B. 2 C. 3 D. 4"},
        ]
        res = fast.snap_page_to_blocks(cards, 0, blocks)
        self.assertEqual(res["snapped"], 2)
        self.assertEqual(cards[0]["_block_ids"], [2, 3])
        self.assertEqual(cards[1]["_block_ids"], [4, 5])

    def test_fast_page_max_tokens_and_concurrent_truncation_retries(self):
        doc = _make_pdf_bytes([["1. Q1 stem"], ["2. Q2 stem"], ["3. Q3 stem"]])
        created = self.client.post(
            "/api/papers",
            {"parse_mode": "native", "scan_only": "1", "file": SimpleUploadedFile("trunc.pdf", doc)},
            **self.headers,
        )
        self.paper = Paper.objects.get(pk=created.json()["paper"]["id"])
        Block.objects.filter(paper=self.paper).delete()
        self.url = f"/api/papers/{self.paper.pk}/intake-agent"

        def page_json(number, stem):
            return json.dumps(
                {
                    "questions": [
                        {
                            "number": number,
                            "section": "",
                            "question_type": "fill_blank",
                            "boxes": [[80, 80, 900, 160]],
                            "stem": stem,
                            "options": {},
                            "confidence": 0.96,
                            "warnings": [],
                        }
                    ],
                    "warnings": [],
                },
                ensure_ascii=False,
            )

        retry_barrier = threading.Barrier(2, timeout=3)
        seen_calls: list[tuple[int, bool, int]] = []
        in_flight = 0
        max_seen = 0
        lock = threading.Lock()

        def fake_request(prompt, *args, **kwargs):
            nonlocal in_flight, max_seen
            page_num = 1 if "第 1/3 页" in prompt else (2 if "第 2/3 页" in prompt else 3)
            is_retry = "上次输出被长度上限截断" in prompt
            max_tok = int(kwargs.get("max_tokens") or 0)
            with lock:
                in_flight += 1
                max_seen = max(max_seen, in_flight)
                seen_calls.append((page_num, is_retry, max_tok))
            try:
                if page_num in (1, 2) and not is_retry:
                    raise agent.ai.TruncationError(
                        "答案超过本次长度限制，未保存不完整结果（finish_reason=length，max_tokens=24000，completion_tokens=24000）。",
                        max_tokens=24000,
                        completion_tokens=24000,
                    )
                if page_num in (1, 2) and is_retry:
                    # Would deadlock if page retries ran synchronously on the coordinator thread.
                    retry_barrier.wait()
                    return page_json(page_num, f"Q{page_num} stem after retry")
                return page_json(3, "Q3 stem ok")
            finally:
                with lock:
                    in_flight -= 1

        self.request.side_effect = fake_request
        self.start = self.start | {"fast_strategy": "vision_then_snap"}
        with patch.object(agent, "FAST_CONCURRENCY", 2):
            status = self.run_job()
        self.assertEqual(status["state"], "done", status)
        self.assertEqual(max_seen, 2)
        self.assertEqual(self.request.call_count, 5)
        first_pass_tokens = [tok for _, is_retry, tok in seen_calls if not is_retry]
        retry_tokens = [tok for _, is_retry, tok in seen_calls if is_retry]
        self.assertEqual(first_pass_tokens, [agent.FAST_PAGE_MAX_TOKENS] * 3)
        self.assertEqual(retry_tokens, [agent.FAST_PAGE_RETRY_MAX_TOKENS] * 2)
        pages_meta = status["report"]["fast"]["pages"]
        self.assertTrue(pages_meta["0"].get("retried"))
        self.assertTrue(pages_meta["1"].get("retried"))
        self.assertFalse(pages_meta["2"].get("retried", False))
        self.assertIn("finish_reason=length", pages_meta["0"].get("retry_reason", ""))
        self.assertIn("finish_reason=length", pages_meta["1"].get("retry_reason", ""))
        self.assertEqual(self.paper.questions.count(), 3)

    def test_fast_retry_exhausted_budget_fails_cleanly_preserving_merged_progress(self):
        doc = _make_pdf_bytes([["1. Q1 stem"], ["2. Q2 stem"]])
        created = self.client.post(
            "/api/papers",
            {"parse_mode": "native", "scan_only": "1", "file": SimpleUploadedFile("budget.pdf", doc)},
            **self.headers,
        )
        self.paper = Paper.objects.get(pk=created.json()["paper"]["id"])
        Block.objects.filter(paper=self.paper).delete()
        self.url = f"/api/papers/{self.paper.pk}/intake-agent"
        page0_ok = json.dumps(
            {
                "questions": [
                    {
                        "number": 1,
                        "section": "",
                        "question_type": "fill_blank",
                        "boxes": [[80, 80, 900, 160]],
                        "stem": "Q1 ok",
                        "options": {},
                        "confidence": 0.96,
                        "warnings": [],
                    }
                ],
                "warnings": [],
            },
            ensure_ascii=False,
        )
        p1_failed = threading.Event()

        def fake_request(prompt, *args, **kwargs):
            if "第 2/2 页" in prompt:
                p1_failed.set()
                raise agent.ai.TruncationError("答案超过本次长度限制（finish_reason=length）。")
            # Wait until page 1 fails first so budget=2 is already exhausted before page 0 returns.
            p1_failed.wait(2)
            return page0_ok

        self.request.side_effect = fake_request
        self.start = self.start | {"budget": 2, "fast_strategy": "vision_then_snap"}
        with patch.object(agent, "FAST_CONCURRENCY", 2):
            status = self.run_job()
        self.assertEqual(status["state"], "failed", status)
        self.assertIn("调用上限", status["message"])
        # Page 0 was already merged and checkpointed before failing on Page 1's retry budget.
        self.assertEqual(status["progress"], 1)
        self.assertEqual(status["calls"], 2)

    def test_auto_mode_routes_vision_text_only_and_local_automatically(self):
        # 1) Vision model ready + mode="auto" without explicit budget -> resolves to fast with auto budget.
        start_auto = {
            "action": "start",
            "run": None,
            "mode": "auto",
            "allow_cloud": True,
            "token": self.config["token"],
        }
        res = self.post(**start_auto)
        self.assertEqual(res.status_code, 200, res.json())
        job = res.json()["job"]
        self.assertEqual(job["mode"], "fast")
        self.assertGreaterEqual(job["budget"], 12)
        self.assertEqual(self.post(action="stop", run=job["run"]).status_code, 200)

        # 2) Text-only model ready + full text blocks -> resolves to ai.
        text_only_cfg = {**self.config, "vision": False, "supports_images": False}
        with patch.object(agent, "settings_info", return_value=text_only_cfg):
            res2 = self.post(
                action="start", run=self.status()["run"], mode="auto", allow_cloud=True, token=text_only_cfg["token"]
            )
        self.assertEqual(res2.status_code, 200, res2.json())
        self.assertEqual(res2.json()["job"]["mode"], "ai")
        self.assertEqual(self.post(action="stop", run=res2.json()["job"]["run"]).status_code, 200)

        # 3) No cloud model configured + text blocks -> resolves to local without allow_cloud.
        unready_cfg = {**self.config, "ready": False}
        with patch.object(agent, "settings_info", return_value=unready_cfg):
            res3 = self.post(action="start", run=self.status()["run"], mode="auto")
        self.assertEqual(res3.status_code, 200, res3.json())
        self.assertEqual(res3.json()["job"]["mode"], "local")
        self.assertEqual(self.post(action="stop", run=res3.json()["job"]["run"]).status_code, 200)

        # 4) No cloud model + no text blocks -> actionable 409 error.
        Block.objects.filter(paper=self.paper).delete()
        with patch.object(agent, "settings_info", return_value=unready_cfg):
            res4 = self.post(action="start", run=self.status()["run"], mode="auto")
        self.assertEqual(res4.status_code, 409)
        self.assertIn("看图模型", res4.json()["error"])

    def test_fast_mode_auto_splits_wide_two_page_photo_spread(self):
        buf = io.BytesIO()
        Image.new("RGB", (1400, 900), "white").save(buf, format="JPEG")
        created = self.client.post(
            "/api/papers",
            {
                "parse_mode": "native",
                "scan_only": "1",
                "file": SimpleUploadedFile("spread.jpg", buf.getvalue(), content_type="image/jpeg"),
            },
            **self.headers,
        )
        self.assertEqual(created.status_code, 201, created.json())
        self.paper = Paper.objects.get(pk=created.json()["paper"]["id"])
        self.url = f"/api/papers/{self.paper.pk}/intake-agent"

        scouted_two = [
            {"bbox": [0.0, 0.0, 500.0, 1000.0], "rotate": 0, "section": ""},
            {"bbox": [500.0, 0.0, 1000.0, 1000.0], "rotate": 0, "section": ""},
        ]
        spread_cards = [
            {
                "number": 1,
                "section": "",
                "question_type": "fill_blank",
                "stem": "Left sheet Q1",
                "options": {},
                "figures": [],
                "regions": [{"page_idx": 0, "bbox": [40.0, 80.0, 460.0, 220.0]}],
            },
            {
                "number": 2,
                "section": "",
                "question_type": "fill_blank",
                "stem": "Right sheet Q2",
                "options": {},
                "figures": [],
                "regions": [{"page_idx": 0, "bbox": [540.0, 80.0, 960.0, 220.0]}],
            },
        ]

        def fake_photo_page(job, idx, store, plan=None):
            # Pre-scouted regions must already be injected so scout_regions is not called twice.
            self.assertEqual(job.report.get("_regions"), scouted_two)
            return spread_cards, []

        with (
            patch.object(agent, "scout_regions", return_value=scouted_two) as scout_mock,
            patch.object(agent, "photo_page", side_effect=fake_photo_page) as photo_mock,
        ):
            status = self.run_job()
        self.assertEqual(status["state"], "done", status)
        scout_mock.assert_called_once()
        photo_mock.assert_called_once()
        self.assertEqual(status["report"]["fast"]["pages"]["0"]["source"], "spread_split")
        self.assertEqual(self.paper.questions.count(), 2)

    def test_capabilities_and_intake_agent_expose_fast_intake_and_mineru(self):
        cap = self.client.get("/api/assistant/capabilities")
        self.assertEqual(cap.status_code, 200)
        self.assertIn("fast_intake", cap.json()["features"])

        info = self.client.get("/api/intake-agent")
        self.assertEqual(info.status_code, 200)
        self.assertIn("mineru", info.json())
        self.assertIsInstance(info.json()["mineru"], bool)

    def test_magnifications_add_labels_enhance_contrast_and_keep_original_line(self):
        img = Image.new("RGB", (800, 100), (242, 242, 242))
        draw = agent.checks.ImageDraw.Draw(img)
        for x, y in [(30, 52), (305, 52), (550, 52)]:
            draw.rectangle((x, y, x + 130, y + 2), fill=(25, 25, 25))
            # 模拟浅印断墨的细小上标笔画，检验增强后不裁切且比原图更有对比度
            draw.rectangle((x + 60, y - 22, x + 68, y - 10), fill=(150, 150, 150))
        spot = {"page_idx": 0, "bbox": [0, 0, 800, 100], "before": "x^", "after": "/", "reading": "2", "mineru": "3"}
        extra = agent.checks.magnify_numerators(img, [spot] * 3)
        self.assertGreater(extra.height, img.height + 50)
        self.assertEqual(extra.crop((0, 0, img.width, img.height)).tobytes(), img.tobytes())
        # 下方放大区应同时存在蓝色 #1/#2/#3 编号像素与对比度拉伸后的深色墨迹
        lower = extra.crop((0, img.height, extra.width, extra.height))
        pixels = list(lower.getdata())
        self.assertTrue(any(b > r + 40 for r, g, b in pixels))
        self.assertTrue(any(r < 80 and g < 80 and b < 80 for r, g, b in pixels))

    def test_spot_choice_prompt_is_symmetric_and_only_changes_mineru_verdicts(self):
        spots = [
            {"n": 1, "reading": "2", "mineru": "3", "before": "x^", "after": "/", "at": 3},
            {"n": 2, "reading": "2", "mineru": "3", "before": "y^", "after": "/", "at": 10},
            {"n": 3, "reading": "2", "mineru": "3", "before": "z^", "after": "/", "at": 17},
        ]
        prompt, order = agent.checks.build_spot_choice_prompt(spots, magnified=True)
        self.assertNotIn("AI", prompt)
        self.assertNotIn("MinerU", prompt)
        self.assertIn("#1", prompt)
        self.assertIn("#3", prompt)
        self.assertEqual(len(order), 3)
        # 相同输入必须得到完全一致的选项分配顺序
        self.assertEqual(order, agent.checks.build_spot_choice_prompt(spots, magnified=True)[1])

        card = {"stem": "$x^{2}/a + y^{2}/b + z^{2}/c$", "options": {}}
        # 仅第 1 处盲判选 mineru，第 2 处选 reading（真 2），第 3 处选 U：只允许改第 1 处
        pick = {}
        for i, mapping in enumerate(order, 1):
            if i == 1:
                pick[str(i)] = next(k for k, v in mapping.items() if v == "mineru")
            elif i == 2:
                pick[str(i)] = next(k for k, v in mapping.items() if v == "reading")
            else:
                pick[str(i)] = "U"
        fixed = agent.checks.confirm_spot_choices(card, json.dumps(pick, ensure_ascii=False), order, spots)
        self.assertEqual(fixed, 1)
        self.assertEqual(card["stem"], "$x^{3}/a + y^{2}/b + z^{2}/c$")

        with self.assertRaises(ValueError):
            agent.checks.confirm_spot_choices(card, "[]", order, spots)

    def test_magnified_exponent_card_runs_dedicated_thinking_blind_check_not_batched(self):
        q19_stem_read = (
            "0<x,y,z<2, $\\frac{x^{2}}{(2-y)(2-z)}+\\frac{y^{2}}{(2-z)(2-x)}+\\frac{z^{2}}{(2-x)(2-y)}\\ge 3$"
        )
        q19_stem_mineru = (
            "0<x,y,z<2, $\\frac{x^{3}}{(2-y)(2-z)}+\\frac{y^{3}}{(2-z)(2-x)}+\\frac{z^{3}}{(2-x)(2-y)}\\ge 3$"
        )
        q14_stem_read = "Let $a_{1}+b=c$ hold for all terms."
        q14_stem_mineru = "Let $a_{i}+b=c$ hold for all terms."

        for outcome_mode in ("confirm_mineru", "uncertain"):
            with self.subTest(outcome_mode=outcome_mode):
                self.paper.questions.all().delete()
                agent.Job.objects.filter(paper=self.paper).delete()
                self.start.update(mode="auto", budget=4)
                self.b10.text = f"1. {q14_stem_mineru}"
                self.b10.bbox = [80, 80, 900, 140]
                self.b10.save()
                self.b11.text = f"2. {q19_stem_mineru}"
                self.b11.bbox = [80, 200, 900, 320]
                self.b11.save()

                first = json.loads(self.block_page_zero())
                first["questions"][0]["stem"] = q14_stem_read
                first["questions"][0]["question_type"] = "fill_blank"
                first["questions"][0]["options"] = {}
                first["questions"][1]["stem"] = q19_stem_read

                # 生成带三条明显分式横线的第二题行图，触发 magnify_numerators
                line_img = Image.new("RGB", (800, 120), "white")
                draw = agent.checks.ImageDraw.Draw(line_img)
                for x, y in [(40, 60), (310, 60), (580, 60)]:
                    draw.rectangle((x, y, x + 130, y + 2), fill="black")

                observed_calls = []

                def fake_crop(source, loader, _line_img=line_img):
                    regions = source.get("regions") or []
                    if any(r.get("bbox") == self.b11.bbox for r in regions):
                        return _line_img
                    return Image.new("RGB", (400, 80), "white")

                def respond(prompt, images, *args, _calls=observed_calls, _mode=outcome_mode, _first=first, **kwargs):
                    _calls.append({"prompt": prompt, "n_images": len(images), "fast": kwargs.get("fast")})
                    if "候选甲还是候选乙" in prompt:
                        # 放大盲判必须是单图且开启 thinking (fast=False)
                        self.assertEqual(len(images), 1)
                        self.assertIs(kwargs.get("fast"), False)
                        if _mode == "uncertain":
                            return json.dumps({"1": "U", "2": "U", "3": "U"})
                        # 解析 prompt 中每个 #k 对应的甲/乙值，模拟看清了真实印刷体为 3
                        verdict = {}
                        for line in prompt.splitlines():
                            if line.startswith("#") and "甲：" in line and "乙：" in line:
                                idx = line.split("：", 1)[0][1:]
                                jia = line.split("甲：", 1)[1].split("　", 1)[0].strip()
                                verdict[idx] = "甲" if jia == "3" else "乙"
                        return json.dumps(verdict, ensure_ascii=False)
                    if prompt == agent.checks.LINE_PROMPT:
                        self.assertEqual(len(images), 1)
                        self.assertIs(kwargs.get("fast"), False)
                        return json.dumps({"text": q14_stem_mineru})
                    self.assertNotEqual(prompt, agent.checks.BATCH_LINE_PROMPT)
                    return self.block_page_one() if "第 2/2 页" in prompt else json.dumps(_first)

                self.request.side_effect = respond
                with patch.object(fast, "crop_card", side_effect=fake_crop):
                    job = self.run_job()
                self.assertEqual(job["state"], "done", job)
                self.assertEqual(job["calls"], 4)
                blind_calls = [c for c in observed_calls if "候选甲还是候选乙" in c["prompt"]]
                self.assertEqual(len(blind_calls), 1)
                self.assertEqual(blind_calls[0]["n_images"], 1)
                self.assertIs(blind_calls[0]["fast"], False)
                q2 = self.paper.questions.get(number=2)
                if outcome_mode == "confirm_mineru":
                    self.assertEqual(q2.stem, q19_stem_mineru)
                    self.assertFalse(agent.pipeline.check_spots(q2))
                else:
                    self.assertEqual(q2.stem, q19_stem_read)
                    self.assertEqual(len(agent.pipeline.check_spots(q2)), 3)
                    self.assertEqual(q2.state, Question.State.YELLOW)

    def test_adopt_spots_endpoint_partial_and_full_adoption(self):
        stem = "$\\frac{x^{2}}{(2-y)(2-z)}+\\frac{y^{2}}{(2-z)(2-x)}+\\frac{z^{2}}{(2-x)(2-y)}\\ge 3$"
        mineru_stem = "$\\frac{x^{3}}{(2-y)(2-z)}+\\frac{y^{3}}{(2-z)(2-x)}+\\frac{z^{3}}{(2-x)(2-y)}\\ge 3$"
        self.b11.text = f"2. {mineru_stem}"
        self.b11.save()
        card = {"stem": stem, "options": {}, "regions": [{"page_idx": 0, "bbox": self.b11.bbox}], "_block_ids": [11]}
        spots = agent.checks.math_spots(
            card, [{"seq": 11, "page_idx": 0, "bbox": self.b11.bbox, "text": self.b11.text}]
        )
        self.assertEqual(len(spots), 3)
        read_c = {"doubtful": spots}
        check = {"read_c": read_c}
        agent.pipeline._mark_spot_text(check, stem, {})
        question = Question.objects.create(
            paper=self.paper,
            number=2,
            question_type="fill_blank",
            stem=stem,
            options={},
            regions=[{"page_idx": 0, "bbox": self.b11.bbox}],
            read_c=check["read_c"],
            flags=[agent.pipeline._objection_flag(spots, agent.pipeline.WITNESS_FLAG_PREFIX)],
            state=Question.State.YELLOW,
            body_mode="text",
        )
        adopt_url = f"/api/questions/{question.pk}/adopt-spots"

        bad = self.client.post(adopt_url, {"spots": [0]}, content_type="application/json", **self.headers)
        self.assertEqual(bad.status_code, 400)
        stale = self.client.post(
            adopt_url,
            {"spots": [1], "revision": question.content_revision + 9},
            content_type="application/json",
            **self.headers,
        )
        self.assertEqual(stale.status_code, 409)

        # 单点采纳第 1 处：仅替换第 1 处，剩余 2 处重新编号并保留黄卡
        r1 = self.client.post(
            adopt_url,
            {"spots": [1], "revision": question.content_revision},
            content_type="application/json",
            **self.headers,
        )
        self.assertEqual(r1.status_code, 200, r1.content[:300])
        question.refresh_from_db()
        self.assertEqual(
            question.stem, "$\\frac{x^{3}}{(2-y)(2-z)}+\\frac{y^{2}}{(2-z)(2-x)}+\\frac{z^{2}}{(2-x)(2-y)}\\ge 3$"
        )
        self.assertEqual(question.state, Question.State.YELLOW)
        self.assertFalse(question.approved)
        self.assertTrue(question.edited)
        self.assertEqual(question.text_source, "human")
        remaining = agent.pipeline.check_spots(question)
        self.assertEqual([s["n"] for s in remaining], [1, 2])

        # 继续采纳剩余 2 处：消除分歧 flag，转绿卡且仍不自动通过
        r2 = self.client.post(
            adopt_url,
            {"spots": [1, 2], "revision": question.content_revision},
            content_type="application/json",
            **self.headers,
        )
        self.assertEqual(r2.status_code, 200, r2.content[:300])
        question.refresh_from_db()
        self.assertEqual(question.stem, mineru_stem)
        self.assertEqual(question.state, Question.State.GREEN)
        self.assertFalse(question.approved)
        self.assertFalse(agent.pipeline.check_spots(question))
        self.assertFalse(any("MinerU" in f for f in question.flags))
