"""Offline acceptance tests. No original papers, keys or remote services."""

import json
from unittest.mock import patch

from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import TestCase
from PIL import Image

from . import intake_agent as agent, intake_panels as panels
from .models import Block, Paper, PublishedQuestion, Question
from .test_agent_cutting import _make_pdf_bytes


class IntakeAgentTests(TestCase):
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
        self.request = self.enterContext(patch.object(agent.ai, "intake_request"))
        self.start = {"action": "start", "mode": "ai", "allow_cloud": True, "token": "cfg", "budget": 6}

    def post(self, **data):
        return self.client.post(self.url, data, content_type="application/json", **self.headers)

    def status(self):
        return self.client.get(self.url).json()["job"]

    def run_job(self):
        self.assertEqual(self.post(**self.start).status_code, 200)
        self.assertTrue(agent.process_next())
        return self.status()

    def row(self, n, **extra):
        return json.dumps(
            {
                "questions": [
                    {
                        "number": n,
                        "boxes": [[10, 30, 900, 300]],
                        "stem": "题干",
                        "answer": "不应写入",
                        "approved": True,
                        "replace_scope": "paper",
                        **extra,
                    }
                ]
            }
        )

    def test_local_offline(self):
        self.start = {"action": "start", "mode": "local"}
        self.assertEqual(self.run_job()["state"], "done")
        self.request.assert_not_called()
        self.assertEqual(list(self.paper.questions.values_list("number", flat=True)), [1, 2, 3])
        self.assertFalse(PublishedQuestion.objects.exists())
        self.assertFalse(self.paper.questions.exclude(state=Question.State.YELLOW).exists())
        self.assertEqual(self.post(action="start", mode="local", run=self.status()["run"]).status_code, 409)

    def test_cloud_opt_in_and_request_guard(self):
        self.assertEqual(self.client.post(self.url, self.start, content_type="application/json").status_code, 403)
        for invalid in [{"allow_cloud": 1}, {"token": "other"}, {"budget": 201}, {"mode": "bad"}]:
            self.assertEqual(self.post(**(self.start | invalid)).status_code, 409)
        self.assertFalse(agent.process_next())
        self.request.assert_not_called()

    def test_zoom_repair_and_continue_across_pages(self):
        first = self.row(1)
        second = self.row(1, continued=True, stem="第二问", figures=[{"bbox": [120, 80, 200, 180]}])
        self.request.side_effect = ['{"zoom":[10,10,400,400]}', "bad json", first, second, second]
        status = self.run_job()
        self.assertEqual(status["state"], "done", status)
        self.assertEqual(status["calls"], 5)
        self.assertEqual(status["report"]["cross"], 1)
        q = self.paper.questions.get()
        self.assertEqual(len(q.regions), 2)
        self.assertIn("第二问", q.stem)
        self.assertFalse(q.approved or q.answer or PublishedQuestion.objects.exists())
        self.assertEqual(q.figures[0]["page_idx"], 1)
        self.assertEqual(len(self.request.call_args_list[1].args[1]), 2)

    def test_budget_then_resume_from_checkpoint(self):
        self.start["budget"] = 2
        self.request.side_effect = [self.row(1)] * 2 + [self.row(3)] * 2
        status = self.run_job()
        self.assertEqual((status["state"], status["progress"]), ("failed", 1))
        self.assertFalse(self.paper.questions.exists())
        self.assertEqual(
            self.post(**(self.start | {"action": "resume", "run": status["run"], "budget": 4})).status_code, 200
        )
        agent.process_next()
        self.assertEqual(self.status()["state"], "done")
        self.assertTrue(any("跳号" in n for n in self.status()["report"]["notes"]))
        self.assertEqual(self.request.call_count, 4)

    def test_stop_discards_inflight_result(self):
        def stop(*args, **kwargs):
            self.post(action="stop", run=self.status()["run"])
            return self.row(1)

        self.request.side_effect = stop
        self.assertEqual(self.run_job()["state"], "stopped")
        self.assertEqual(self.request.call_count, 1)
        self.assertFalse(self.paper.questions.exists())

    def test_recovery_and_stale_run(self):
        self.post(**self.start)
        old = self.status()["run"]
        agent.Job.objects.update(state="running")
        agent.recover()
        self.assertEqual(self.status()["state"], "paused")
        self.assertEqual(self.post(action="stop", run=old).status_code, 409)
        self.paper.blocks.update(text="changed")
        self.assertEqual(self.post(**(self.start | {"action": "resume", "run": self.status()["run"]})).status_code, 409)

    def test_reject_invalid_second_page_atomically(self):
        self.request.side_effect = [self.row(1)] * 2 + [self.row(2, boxes=[[1, 2, 3, 4000]])] * 2
        self.assertEqual(self.run_job()["state"], "failed")
        self.assertFalse(self.paper.questions.exists())
        self.assertFalse(PublishedQuestion.objects.exists())

    def test_point_labels_must_stay_in_the_figure(self):
        fig = {"slot": "stem", "page_idx": 0, "bbox": [125, 296, 405, 405]}
        cards = [{"regions": [{"page_idx": 0, "bbox": [74, 190, 657, 424]}], "figures": [fig]}]
        labels = [
            {"text": t, "bbox": box, "page_idx": 0}
            for t, box in [
                ("A", [216, 271, 234, 296]),
                ("B", [100, 395, 118, 420]),
                ("C", [415, 395, 434, 420]),
                ("D", [90, 110, 100, 122]),
            ]
        ]
        agent.include_point_labels(cards, labels)
        self.assertEqual(fig["bbox"], [96, 267, 438, 424])

    def test_paper_detail_carries_intake_summary(self):
        def fake(*args, **kwargs):
            return self.row(1) if self.request.call_count <= 2 else self.row(3)

        self.request.side_effect = fake
        status = self.run_job()
        self.assertEqual(status["state"], "done", status)
        detail = self.client.get(f"/api/papers/{self.paper.pk}", **self.headers)
        self.assertEqual(detail.status_code, 200)
        intake = detail.json()["paper"]["intake"]
        self.assertEqual(intake["state"], "done")
        self.assertEqual(intake["run"], status["run"])

    def test_figures_align_to_mineru_image_blocks(self):
        Block.objects.create(paper=self.paper, seq=901, type="image", page_idx=0, bbox=[300, 300, 500, 500])
        cards = [
            {
                "number": 1,
                "figures": [
                    {"slot": "stem", "page_idx": 0, "bbox": [420, 380, 560, 520]},
                    {"slot": "stem", "page_idx": 0, "bbox": [60, 60, 180, 160]},
                ],
            }
        ]
        notes = agent._align_figures_to_blocks(self.paper, cards)
        self.assertEqual(cards[0]["figures"][0]["bbox"], [300.0, 300.0, 500.0, 500.0])
        self.assertEqual(cards[0]["figures"][1]["bbox"], [60, 60, 180, 160])
        self.assertTrue(any("对齐 MinerU" in note for note in notes))

    def test_assign_card_groups_uses_number_ranges(self):
        from .models import QuestionGroup

        QuestionGroup.objects.filter(paper=self.paper).delete()
        QuestionGroup.objects.create(
            paper=self.paper, title="左栏组", sequence=0, metadata={"pages": [0], "seq_end": 2}
        )
        QuestionGroup.objects.create(
            paper=self.paper, title="右栏组", sequence=1, metadata={"pages": [0], "seq_start": 3}
        )
        cards = [
            {"number": 1, "regions": [{"page_idx": 0, "bbox": [0, 0, 400, 200]}]},
            {"number": 4, "regions": [{"page_idx": 0, "bbox": [500, 0, 1000, 200]}]},
            {"number": 2, "group_title": "已定组", "regions": [{"page_idx": 0, "bbox": [0, 0, 400, 200]}]},
        ]
        agent._assign_card_groups(self.paper, cards)
        self.assertEqual(cards[0]["group_title"], "左栏组")
        self.assertEqual(cards[1]["group_title"], "右栏组")
        self.assertEqual(cards[2]["group_title"], "已定组")

    def test_audit_flags_stem_disagreeing_with_mineru_text(self):
        card = {
            "number": 1,
            "stem": "已知函数 $f(x)=x^2$，求 $f(1)$ 的值。",
            "options": {},
            "figures": [],
            "question_type": "free_response",
            "regions": [{"page_idx": 0, "bbox": [0, 0, 1000, 500]}],
        }
        mismatch = [{"page_idx": 0, "bbox": [100, 100, 900, 200], "text": "完全无关的另一道物理题干内容"}]
        notes = agent.audit([card], mismatch, [0])
        self.assertTrue(any("与 MinerU 文字不一致" in note for note in notes))
        matching = [{"page_idx": 0, "bbox": [100, 100, 900, 200], "text": "已知函数 f(x)=x^2，求 f(1) 的值。A. 1"}]
        notes = agent.audit([card], matching, [0])
        self.assertFalse(any("与 MinerU 文字不一致" in note for note in notes))

    def test_align_existing_figures_only_touches_unapproved(self):
        group = self.paper.question_groups.first()
        draft = Question.objects.create(
            paper=self.paper,
            group=group,
            number=7,
            regions=[{"page_idx": 0, "bbox": [0, 0, 1000, 500]}],
            state=Question.State.YELLOW,
            figures=[{"slot": "stem", "page_idx": 0, "bbox": [420, 380, 560, 520]}],
        )
        approved = Question.objects.create(
            paper=self.paper,
            group=group,
            number=8,
            regions=[{"page_idx": 0, "bbox": [0, 0, 1000, 500]}],
            state=Question.State.GREEN,
            approved=True,
            figures=[{"slot": "stem", "page_idx": 0, "bbox": [420, 380, 560, 520]}],
        )
        Block.objects.create(paper=self.paper, seq=902, type="image", page_idx=0, bbox=[300, 300, 500, 500])
        changed = agent.align_existing_figures(self.paper)
        self.assertEqual(changed, 1)
        draft.refresh_from_db()
        approved.refresh_from_db()
        self.assertEqual(draft.figures[0]["bbox"], [300.0, 300.0, 500.0, 500.0])
        self.assertEqual(approved.figures[0]["bbox"], [420, 380, 560, 520])

    def test_start_allowed_while_mineru_still_scanning(self):
        Paper.objects.filter(pk=self.paper.pk).update(status=Paper.Status.PARSING)
        self.assertEqual(self.post(**self.start).status_code, 200)

    def test_mineru_complete_page_skips_vision(self):
        blocks = agent.blocks_for(self.paper)
        plan = agent.local_plan(self.paper, blocks)
        self.assertIsNone(agent._local_page_cards(self.paper, blocks, plan, 0))
        Paper.objects.filter(pk=self.paper.pk).update(
            processing_plan={**(self.paper.processing_plan or {}), "mode": "mineru"}
        )
        self.paper.refresh_from_db()
        result = agent._local_page_cards(self.paper, blocks, plan, 0)
        self.assertIsNotNone(result)
        cards, _notes = result
        self.assertTrue(cards)
        self.assertTrue(any("Calculate" in c["stem"] for c in cards))
        # Garbled MinerU text must fall back to vision, not ship as-is.
        garbled = [dict(b) for b in blocks]
        for block in garbled:
            if block.get("text"):
                block["text"] = "�" + block["text"]
                break
        self.assertIsNone(agent._local_page_cards(self.paper, garbled, plan, 0))

    def test_manual_change_before_commit(self):
        def change(*args, **kwargs):
            if self.request.call_count == 4:
                Paper.objects.filter(pk=self.paper.pk).update(layout_revision=17)
            return self.row(1)

        self.request.side_effect = change
        # A layout bump mid-run (opening the paper / manual drafts) must not
        # discard completed pages; the job finishes and appends its cards.
        self.assertEqual(self.run_job()["state"], "done")
        self.assertTrue(self.paper.questions.exists())

    def test_resume_after_manual_draft_created(self):
        self.start["budget"] = 2
        self.request.side_effect = [self.row(1)] * 2 + [self.row(3)] * 2
        status = self.run_job()
        self.assertEqual((status["state"], status["progress"]), ("failed", 1))
        # The teacher opens the paper and starts a manual draft meanwhile.
        Question.objects.create(
            paper=self.paper,
            number=99,
            regions=[{"page_idx": 0, "bbox": [20, 20, 400, 200]}],
            state=Question.State.WAITING,
        )
        Paper.objects.filter(pk=self.paper.pk).update(layout_revision=42)
        self.assertEqual(
            self.post(**(self.start | {"action": "resume", "run": status["run"], "budget": 4})).status_code, 200
        )
        agent.process_next()
        final = self.status()
        self.assertEqual(final["state"], "done", final)
        self.assertTrue(any("追加生成" in n for n in final["report"]["notes"]))

    def test_dense_photo_falls_back_to_a_whole_page_read(self):
        Paper.objects.filter(pk=self.paper.pk).update(
            kind="image", pages=[{"page_idx": 0, "width": 1000, "height": 1400}]
        )
        self.paper.refresh_from_db()
        self.assertEqual(self.post(**self.start).status_code, 200)
        job = agent.Job.objects.get(pk=self.paper.pk)
        agent.Job.objects.filter(pk=self.paper.pk).update(state="running")
        job.refresh_from_db()
        card = {
            "number": 1,
            "stem": "题干",
            "options": {},
            "figures": [],
            "question_type": "free_response",
            "regions": [{"page_idx": 0, "bbox": [10, 10, 900, 900]}],
            "section": "",
        }
        with (
            patch.object(agent, "photo_page", side_effect=agent.Invalid("无法定位")),
            patch.object(agent, "reason_page", return_value=([card], ["整页"])),
            patch.object(agent, "finish") as finish,
        ):
            agent.execute(job)
        cards = finish.call_args.args[1]
        self.assertEqual(cards[0]["stem"], "题干")
        self.assertTrue(any("整页识读" in note for note in finish.call_args.args[2]["notes"]))

    def test_scout_keeps_two_sheets_and_skips_a_narrow_strip(self):
        raw = json.dumps(
            {
                "pages": [
                    {"bbox": [0, 0, 48, 590], "rotate": 0, "section": "手写"},
                    {"bbox": [48, 18, 510, 950], "rotate": 0, "section": "左页"},
                    {"bbox": [512, 15, 915, 940], "rotate": 0, "section": "填一填；三、计算能力我最强"},
                ]
            }
        )
        regions = panels.make_regions(raw, None)
        self.assertEqual(
            [region["bbox"] for region in regions], [[48.0, 18.0, 510.0, 950.0], [512.0, 15.0, 915.0, 940.0]]
        )
        self.assertEqual(regions[1]["section"], "填一填")
        self.assertEqual(panels.clean_section("大题标题：4. 填一填"), "4. 填一填")
        self.assertEqual(panels.clean_section("数学 第1页（共4页）"), "")

    def test_agent_config_endpoint_saves_the_engine(self):
        public = {"config": {"provider": "opencode_go", "model": "deepseek-v4.1-flash"}, "engines": [], "models": {}}
        with (
            patch("core.intake_agent_settings.save", return_value=public["config"]) as save,
            patch("core.intake_agent_settings.public", return_value=public),
        ):
            response = self.client.post(
                "/api/intake-agent/config",
                {"action": "save", "provider": "opencode_go", "model": "deepseek-v4.1-flash"},
                content_type="application/json",
                **self.headers,
            )
        self.assertEqual(response.status_code, 200, response.content)
        save.assert_called_once()
        self.assertEqual(response.json()["config"]["provider"], "opencode_go")

    def test_region_boxes_map_back_from_a_rotated_page(self):
        region = {"bbox": [100.0, 100.0, 900.0, 900.0], "rotate": 0}
        self.assertEqual(panels.map_box([0, 0, 500, 500], region), [100.0, 100.0, 500.0, 500.0])
        self.assertEqual(panels.map_box([0, 0, 500, 500], {**region, "rotate": 90}), [100.0, 500.0, 500.0, 900.0])
        self.assertEqual(panels.map_box([0, 0, 500, 500], {**region, "rotate": 180}), [500.0, 500.0, 900.0, 900.0])
        self.assertEqual(panels.map_box([0, 0, 500, 500], {**region, "rotate": 270}), [500.0, 100.0, 900.0, 500.0])

    def test_tidy_cards_merges_a_stem_only_fragment(self):
        cards = [
            {
                "number": 7,
                "section": "一、选择题",
                "group_title": "一、选择题",
                "stem": "乐乐每天晚上9:00睡觉，用24时计时法表示为（ ）。",
                "options": {},
                "question_type": "single_choice",
                "regions": [{"page_idx": 0, "bbox": [100, 100, 400, 150]}],
            },
            {
                "number": 8,
                "section": "一、选择题",
                "group_title": "一、选择题",
                "stem": "乐乐每天晚上9：00睡觉，用24时计时法表示为（ ）。",
                "options": {"A": "10:00", "B": "21:00", "C": "19:00"},
                "question_type": "single_choice",
                "regions": [{"page_idx": 0, "bbox": [100, 152, 400, 220]}],
            },
            {
                "number": 9,
                "section": "一、选择题",
                "group_title": "一、选择题",
                "stem": "下一题",
                "options": {"A": "1", "B": "2", "C": "3"},
                "question_type": "single_choice",
                "regions": [{"page_idx": 0, "bbox": [100, 260, 400, 320]}],
            },
        ]
        notes = agent.tidy_cards(cards)
        self.assertEqual(len(cards), 2)
        self.assertEqual(cards[0]["number"], 7)
        self.assertEqual(cards[0]["options"]["B"], "21:00")
        self.assertEqual(cards[1]["number"], 8)
        self.assertTrue(any("合并" in note for note in notes))

    def test_tidy_cards_restores_a_boundary_choice_question(self):
        cards = [
            {
                "number": number,
                "section": "一、选择题",
                "group_title": "一、选择题",
                "stem": f"选择题 {number}",
                "options": {"A": "1", "B": "2", "C": "3"},
                "question_type": "single_choice",
                "regions": [{"page_idx": 0, "bbox": [100, 100 + number * 20, 400, 115 + number * 20]}],
            }
            for number in (1, 2, 3)
        ]
        cards.append(
            {
                "number": 1,
                "section": "二、填空题",
                "group_title": "二、填空题",
                "stem": "放错大题的选择题",
                "options": {"A": "1", "B": "2", "C": "3"},
                "question_type": "single_choice",
                "regions": [{"page_idx": 0, "bbox": [100, 500, 400, 550]}],
            }
        )
        for number in (2, 3):
            cards.append(
                {
                    "number": number,
                    "section": "二、填空题",
                    "group_title": "二、填空题",
                    "stem": f"填空题 {number}",
                    "options": {},
                    "question_type": "fill_blank",
                    "regions": [{"page_idx": 0, "bbox": [100, 550 + number * 40, 400, 580 + number * 40]}],
                }
            )
        notes = agent.tidy_cards(cards)
        self.assertEqual([card["number"] for card in cards[:4]], [1, 2, 3, 4])
        self.assertEqual([card["number"] for card in cards[4:]], [1, 2])
        self.assertEqual(cards[3]["group_title"], "一、选择题")
        self.assertTrue(any("归回上一大题" in note for note in notes))

    def test_photo_page_reads_each_sheet_in_its_own_frame(self):
        self.assertEqual(self.post(**self.start).status_code, 200)
        agent.Job.objects.filter(pk=self.paper.pk).update(state="running")
        job = agent.Job.objects.get(pk=self.paper.pk)
        store = type("Store", (), {"load": lambda self, _: Image.new("RGB", (1200, 800), "white")})()
        regions = [
            {"bbox": [0.0, 0.0, 500.0, 1000.0], "rotate": 0, "section": "左"},
            {"bbox": [500.0, 0.0, 1000.0, 1000.0], "rotate": 0, "section": "右"},
        ]

        def read(*_args, **_kwargs):
            return (
                [
                    {
                        "number": 1,
                        "section": "",
                        "stem": "题干",
                        "options": {},
                        "figures": [],
                        "question_type": "free_response",
                        "regions": [{"page_idx": 0, "bbox": [0, 0, 1000, 1000]}],
                    }
                ],
                ["note"],
            )

        with (
            patch.object(agent, "scout_regions", return_value=regions),
            patch.object(agent, "quick_region", side_effect=read) as quick,
            patch.object(agent, "photo_region") as photo,
        ):
            cards, notes = agent.photo_page(job, 0, store)
        self.assertEqual(quick.call_count, 2)
        photo.assert_not_called()
        self.assertEqual(cards[0]["regions"][0]["bbox"], [0.0, 0.0, 500.0, 1000.0])
        self.assertEqual(cards[1]["regions"][0]["bbox"], [500.0, 0.0, 1000.0, 1000.0])
        self.assertEqual(notes, ["note", "note"])

    def test_quick_read_falls_back_to_panels_when_it_is_incomplete(self):
        self.assertEqual(self.post(**self.start).status_code, 200)
        agent.Job.objects.filter(pk=self.paper.pk).update(state="running")
        job = agent.Job.objects.get(pk=self.paper.pk)
        store = type("Store", (), {"load": lambda self, _: Image.new("RGB", (1200, 800), "white")})()
        region = {"bbox": [0.0, 0.0, 1000.0, 1000.0], "rotate": 0, "section": ""}
        card = {
            "number": 1,
            "section": "",
            "stem": "题干",
            "options": {},
            "figures": [],
            "question_type": "free_response",
            "regions": [{"page_idx": 0, "bbox": [0, 0, 1000, 1000]}],
        }
        with (
            patch.object(agent, "scout_regions", return_value=[region]),
            patch.object(agent, "quick_region", side_effect=agent.Invalid("只有一张卡")) as quick,
            patch.object(agent, "photo_region", return_value=([card], ["panel"])) as photo,
        ):
            cards, notes = agent.photo_page(job, 0, store)
        self.assertEqual(quick.call_count, 1)
        self.assertEqual(photo.call_count, 1)
        self.assertEqual(cards[0]["regions"][0]["bbox"], [0.0, 0.0, 1000.0, 1000.0])
        self.assertTrue(any("整页识读未完成" in note for note in notes))

    def test_whole_sheet_quick_read_gets_mineru_hints(self):
        self.assertEqual(self.post(**self.start).status_code, 200)
        agent.Job.objects.filter(pk=self.paper.pk).update(state="running")
        job = agent.Job.objects.get(pk=self.paper.pk)
        Block.objects.create(
            paper=self.paper, seq=910, type="text", page_idx=0, bbox=[100, 100, 800, 200], text="1. Calculate 6 + 9."
        )
        store = type("Store", (), {"load": lambda self, _: Image.new("RGB", (1200, 1600), "white")})()
        region = {"bbox": [0.0, 0.0, 1000.0, 1000.0], "rotate": 0, "section": ""}
        card = {
            "number": 1,
            "section": "",
            "stem": "题干",
            "options": {},
            "figures": [],
            "question_type": "free_response",
            "regions": [{"page_idx": 0, "bbox": [0, 0, 1000, 1000]}],
        }
        plan = [{"number": 1, "regions": [{"page_idx": 0, "bbox": [100, 100, 800, 200]}]}]
        with (
            patch.object(agent, "scout_regions", return_value=[region]),
            patch.object(agent, "quick_region", return_value=([card], [])) as quick,
        ):
            agent.photo_page(job, 0, store, plan)
        _args, kwargs = quick.call_args
        self.assertTrue(any(b.get("text") == "1. Calculate 6 + 9." for b in (kwargs.get("blocks") or [])))
        self.assertEqual((kwargs.get("plan") or [])[0]["number"], 1)

    def test_describe_exposes_updated_at_for_stall_detection(self):
        # 界面靠 updated_at 判断「多久没有新进展」：没有它，卡住的任务只能显示一个不动的进度条。
        self.assertEqual(self.post(**self.start).status_code, 200)
        job = self.status()
        self.assertTrue(job["updated_at"])
        self.assertRegex(job["updated_at"], r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}")
        detail = self.client.get(f"/api/papers/{self.paper.pk}", **self.headers).json()
        self.assertEqual(detail["paper"]["intake"]["updated_at"], job["updated_at"])
