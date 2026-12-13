"""菁优网 / 答案版截图与卷面中印刷答案与解析自动落入题卡答案/解析区的验收测试。"""

import json
from unittest.mock import patch

from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import SimpleTestCase, TestCase

from core import intake_agent as agent, pipeline, printed_answers, readers
from core.models import Paper, Question
from core.test_agent_cutting import _make_pdf_bytes


class PrintedSolutionHelpersTests(SimpleTestCase):
    def test_jyeoo_tags_clean_and_split_from_stem(self):
        raw_stem = (
            "1. 若函数 $y=\\dfrac{k}{x}$ 的图象经过点 $(2,-3)$，则 $k=$（    ）\n"
            "【考点】反比例函数图象上点的坐标特征．\n"
            "【专题】反比例函数及其应用．\n"
            "【分析】把点 $(2,-3)$ 代入解析式即可求出 $k$。\n"
            "【解答】解：把 $(2,-3)$ 代入 $y=\\dfrac{k}{x}$，得 $k=2\\times(-3)=-6$。\n"
            "故选：B．\n"
            "【点评】本题考查待定系数法。\n"
            "菁优网版权所有 2010-2026 © jyeoo.com\n"
            "纠错 收藏 详情 下载组卷"
        )
        stem, answer, analysis, leaked = printed_answers.split_printed_solution_from_stem(raw_stem)
        self.assertTrue(leaked)
        self.assertEqual(stem, "1. 若函数 $y=\\dfrac{k}{x}$ 的图象经过点 $(2,-3)$，则 $k=$（    ）")
        inferred = answer or printed_answers.extract_choice_conclusion(analysis, "single_choice")
        self.assertEqual(inferred, "B")
        self.assertIn("【分析】", analysis)
        self.assertIn("【解答】", analysis)
        self.assertNotIn("jyeoo.com", analysis)
        self.assertNotIn("下载组卷", analysis)
        self.assertNotIn("纠错", analysis)

    def test_colon_style_analysis_and_solution_split(self):
        raw_stem = (
            "已知 $x+y=5$，$xy=6$，求 $x^2+y^2$。\n分析：利用完全平方公式变形。\n解答：$x^2+y^2=(x+y)^2-2xy=25-12=13$。"
        )
        stem, answer, analysis, leaked = printed_answers.split_printed_solution_from_stem(raw_stem)
        self.assertTrue(leaked)
        self.assertEqual(stem, "已知 $x+y=5$，$xy=6$，求 $x^2+y^2$。")
        self.assertEqual(answer, "")
        self.assertIn("【分析】利用完全平方公式变形。", analysis)
        self.assertIn("【解答】$x^2+y^2=(x+y)^2-2xy=25-12=13$。", analysis)

    def test_extract_choice_conclusion_variants(self):
        self.assertEqual(printed_answers.extract_choice_conclusion("由上可知，故选：C．", "single_choice"), "C")
        self.assertEqual(printed_answers.extract_choice_conclusion("故答案选 BD。", "multiple_choice"), "BD")
        self.assertEqual(printed_answers.extract_choice_conclusion("故选：A。", "fill_blank"), "")
        self.assertEqual(printed_answers.extract_choice_conclusion("因此 $x=2$。", "single_choice"), "")

    def test_marks_stops_at_jyeoo_tags(self):
        blocks = [{"page_idx": 0, "bbox": [0, 0, 10, 10], "text": "【答案】B【考点】二次函数【专题】压轴题", "seq": 0}]
        self.assertEqual(printed_answers.marks(blocks), ["B"])


class ReadersPrintedSolutionTests(SimpleTestCase):
    def test_parse_reading_extracts_answer_and_analysis(self):
        raw = (
            "【题型】single_choice\n"
            "【题干】下列各数中是无理数的是（    ）\n"
            "【选项】\n"
            "A. $0$\nB. $\\sqrt{2}$\nC. $\\dfrac{1}{3}$\nD. $-1$\n"
            "【答案】B\n"
            "【解析】\n"
            "【分析】根据无理数的定义判断。\n"
            "【解析】$\\sqrt{2}$ 是无限不循环小数，故选：B。\n"
            "菁优网版权所有\n"
            "难度：0.85 真题：3 组卷：128\n"
            "【配图】无\n"
        )
        parsed = readers.parse_reading(raw, 1)
        self.assertEqual(parsed["answer"], "B")
        self.assertIn("【分析】根据无理数的定义判断。", parsed["analysis"])
        self.assertIn("【解析】$\\sqrt{2}$ 是无限不循环小数", parsed["analysis"])
        self.assertNotIn("菁优网版权所有", parsed["analysis"])
        self.assertNotIn("组卷：128", parsed["analysis"])

    def test_parse_reading_splits_leaked_solution_from_stem_and_infers_choice(self):
        raw = (
            "【题型】single_choice\n"
            "【题干】计算 $2^3$ 的值为（    ）\n"
            "【分析】直接按乘方定义计算。\n"
            "【解答】$2^3=8$，故选：D。\n"
            "【选项】\nA. $6$\nB. $9$\nC. $4$\nD. $8$\n"
            "【答案】无\n"
            "【解析】无\n"
            "【配图】无\n"
        )
        parsed = readers.parse_reading(raw, 1)
        self.assertEqual(parsed["stem"], "计算 $2^3$ 的值为（    ）")
        self.assertEqual(parsed["answer"], "D")
        self.assertIn("【解答】$2^3=8$", parsed["analysis"])

    def test_parse_reading_normal_exam_without_answers_omits_fields(self):
        raw = (
            "【题型】fill_blank\n【题干】化简 $\\sqrt{16}=$ ______。\n【选项】无\n【答案】无\n【解析】无\n【配图】无\n"
        )
        parsed = readers.parse_reading(raw, 1)
        self.assertNotIn("answer", parsed)
        self.assertNotIn("analysis", parsed)

    def test_parse_multi_readings_preserves_answer_and_analysis(self):
        raw = (
            "=== 第1题 ===\n"
            "【题号】1\n"
            "【题型】single_choice\n"
            "【题干】$1+1=$（    ）\n"
            "【选项】\nA. 1\nB. 2\n"
            "【答案】B\n"
            "【解析】直接相加得 $2$。\n"
            "【配图】无\n"
            "=== 第2题 ===\n"
            "【题号】2\n"
            "【题型】fill_blank\n"
            "【题干】$2+3=$ ______。\n"
            "【选项】无\n"
            "【答案】5\n"
            "【解析】直接相加。\n"
            "【配图】无\n"
        )
        items = readers.parse_multi_readings(raw)
        self.assertEqual(len(items), 2)
        self.assertEqual(items[0]["answer"], "B")
        self.assertEqual(items[0]["analysis"], "直接相加得 $2$。")
        self.assertEqual(items[1]["answer"], "5")
        self.assertEqual(items[1]["analysis"], "直接相加。")


class PipelinePrintedSolutionTests(TestCase):
    store = staticmethod(type("Store", (), {"load": lambda self, page: object()})())

    def snapshot(self, **changes):
        base = {
            "id": 7,
            "number": 1,
            "group_id": None,
            "regions": [{"page_idx": 0, "bbox": [20, 40, 960, 820]}],
            "candidates": [],
            "question_type": "single_choice",
            "stem": "",
            "options": {},
            "edited": False,
            "answer": "",
            "analysis": "",
            "source_kind": Question.SourceKind.UNKNOWN,
            "source_anchor_seq": None,
            "segmentation_flags": [],
            "body_mode": "text",
            "start_source": "single_image",
            "witness": "",
            "witness_blocks": [
                {"page_idx": 0, "bbox": [40, 60, 920, 120], "text": "1. 求 $x$ 的值", "seq": 0, "type": "text"},
                {"page_idx": 0, "bbox": [40, 320, 920, 380], "text": "【答案】B", "seq": 1, "type": "text"},
                {
                    "page_idx": 0,
                    "bbox": [40, 400, 920, 560],
                    "text": "【解析】由题意得 $x=2$。",
                    "seq": 2,
                    "type": "text",
                },
            ],
        }
        base.update(changes)
        return base

    def test_single_image_reading_regions_does_not_truncate_printed_solution(self):
        snap = self.snapshot(start_source="single_image")
        regions = pipeline._reading_regions(snap)
        self.assertEqual(regions[0]["bbox"][3], 820)

        mineru_snap = self.snapshot(start_source="mineru")
        regions2 = pipeline._reading_regions(mineru_snap)
        self.assertLess(regions2[0]["bbox"][3], 820)

    def test_read_card_writes_vision_answer_and_analysis_and_protects_teacher_edits(self):
        reading = {
            "stem": "若 $2x=4$，则 $x=$（    ）",
            "options": {"A": "1", "B": "2", "C": "3", "D": "4"},
            "type": "single_choice",
            "content_kind": "exercise",
            "figures": {},
            "missing_figure": False,
            "number_seen": 1,
            "figure_descriptions": [],
            "unclear": False,
            "answer": "",
            "analysis": "【分析】两边同除以 $2$。\n【解答】$x=2$，故选：B。",
        }
        with (
            patch.object(pipeline.readers, "primary_engine", return_value=object()),
            patch.object(pipeline.readers, "read_question", return_value=reading),
            patch.object(pipeline.imaging, "stack_regions", return_value=(object(), [])),
            patch.object(pipeline.imaging, "jpeg_data_url", return_value="data:image/jpeg;base64,x"),
        ):
            result = pipeline.read_card(self.snapshot(), self.store)
            self.assertEqual(result["answer"], "B")
            self.assertIn("【解答】", result["analysis"])
            self.assertNotIn(pipeline.FLAG_PRINTED_ANSWER, result["flags"])

            # 教师已填写的答案与解析绝不被覆盖
            kept = pipeline.read_card(self.snapshot(answer="C", analysis="老师手写解析"), self.store)
            self.assertNotIn("answer", kept)
            self.assertNotIn("analysis", kept)

    def test_apply_reading_fields_protects_answer_and_analysis_when_edited(self):
        paper = Paper.objects.create(
            filename="demo.png", kind="image", pages=[{"page_idx": 0, "width": 1000, "height": 1000}]
        )
        q = Question.objects.create(
            paper=paper, number=1, stem="老师改过的题干", answer="老师答案", analysis="老师解析", edited=True
        )
        pipeline._apply_reading_fields(
            q, {"stem": "AI 题干", "answer": "B", "analysis": "AI 解析", "flags": [], "state": Question.State.GREEN}
        )
        q.refresh_from_db()
        self.assertEqual(q.stem, "老师改过的题干")
        self.assertEqual(q.answer, "老师答案")
        self.assertEqual(q.analysis, "老师解析")

    def test_split_reading_fields_carries_printed_answer_and_analysis(self):
        source = Question(number=1, regions=[{"page_idx": 0, "bbox": [0, 0, 1000, 1000]}], figures=[])
        fields = pipeline._split_reading_fields(
            source,
            {
                "stem": "计算 $3+4=$（    ）",
                "options": {"A": "6", "B": "7"},
                "type": "single_choice",
                "answer": "B",
                "analysis": "【解答】$3+4=7$，故选：B。",
            },
        )
        self.assertEqual(fields["answer"], "B")
        self.assertIn("$3+4=7$", fields["analysis"])


class IntakeAgentPrintedSolutionTests(TestCase):
    def setUp(self):
        self.headers = {"HTTP_X_QB_REQUEST": "1"}
        doc = _make_pdf_bytes([["1. Find x.", "【答案】B", "【解析】Part 1"], ["Part 2"]])
        response = self.client.post(
            "/api/papers",
            {"parse_mode": "native", "scan_only": "1", "file": SimpleUploadedFile("jyeoo.pdf", doc)},
            **self.headers,
        )
        self.paper = Paper.objects.get(pk=response.json()["paper"]["id"])
        self.url = f"/api/papers/{self.paper.pk}/intake-agent"
        self.enterContext(
            patch.object(
                agent, "settings_info", return_value={"ready": True, "token": "cfg", "vision": True, "model": "test"}
            )
        )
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

    def test_intake_agent_captures_printed_solution_and_ignores_raw_answer(self):
        page1 = json.dumps(
            {
                "questions": [
                    {
                        "number": 1,
                        "question_type": "single_choice",
                        "boxes": [[10, 30, 900, 350]],
                        "stem": "若 $x=2$，则 $x^2=$（    ）",
                        "options": {"A": "2", "B": "4"},
                        "answer": "不应写入",
                        "printed_answer": "B",
                        "printed_analysis": "【分析】直接平方。\n菁优网版权所有",
                    }
                ]
            }
        )
        page2 = json.dumps(
            {
                "questions": [
                    {
                        "number": 1,
                        "continued": True,
                        "boxes": [[10, 30, 900, 260]],
                        "stem": "",
                        "printed_analysis": "【解答】$2^2=4$，故选：B。",
                    }
                ]
            }
        )
        self.request.side_effect = [page1, page1, page2, page2]
        self.assertEqual(
            self.client.post(self.url, self.start, content_type="application/json", **self.headers).status_code, 200
        )
        self.assertTrue(agent.process_next())
        q = self.paper.questions.get()
        self.assertEqual(q.answer, "B")
        self.assertIn("【分析】直接平方。", q.analysis)
        self.assertIn("【解答】$2^2=4$", q.analysis)
        self.assertNotIn("菁优网版权所有", q.analysis)
        self.assertFalse(q.approved)
