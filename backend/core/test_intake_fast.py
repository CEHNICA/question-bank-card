"""Offline acceptance tests for the fast whole-page structured intake mode."""

import json
import threading
from unittest.mock import patch

from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import TestCase

from . import intake_agent as agent
from . import intake_fast as fast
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
        Block.objects.create(
            paper=self.paper, seq=12, type="image", page_idx=0, bbox=[200, 185, 320, 250], text=""
        )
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
        doc = _make_pdf_bytes(
            [
                ["1. Solve x - 2 = 0."],
                ["2. Calculate 6 + 9."],
                ["3. Find the even number."],
            ]
        )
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
        with patch.object(agent, "FAST_CONCURRENCY", 2), patch.object(
            agent, "photo_page", return_value=(fallback_cards, ["分区识读完成"])
        ) as fallback:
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