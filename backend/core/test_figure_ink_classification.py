"""Phase 1 批量逐张墨迹分类、策略闭环、并行抠图过滤与一键恢复测试。"""

from __future__ import annotations

import json
from types import SimpleNamespace
from unittest import mock

from django.test import SimpleTestCase, TestCase
from PIL import Image, ImageDraw

from . import figure_ink, figure_policy, imaging, pipeline, readers, views
from .models import Paper, Question, QuestionGroup

ENGINE = readers.Engine(provider="minimax", model="MiniMax-M3")
REGION = {"page_idx": 0, "bbox": [0, 0, 1000, 1000]}


def _synthetic_page(size=(1200, 1600)) -> Image.Image:
    page = Image.new("RGB", size, "white")
    draw = ImageDraw.Draw(page)
    # 模拟一个黑色三角形区域 + 邻近灰色文字块，确保裁图不会画上蓝框 (0, 90, 255)
    draw.polygon([(120, 180), (360, 180), (240, 340)], outline=(20, 20, 20), width=3)
    draw.rectangle((480, 180, 1080, 230), fill=(50, 50, 50))
    return page


def _candidate(label, bbox, page_idx=0):
    return {"label": str(label), "page_idx": page_idx, "bbox": list(bbox)}


class CleanCropAndBatchSheetTests(SimpleTestCase):
    def test_clean_crop_has_tight_padding_and_no_blue_border(self):
        page = _synthetic_page((1000, 1000))
        crop = imaging.crop_candidate_clean(lambda idx: page, _candidate(1, [100, 150, 380, 360]))
        self.assertIsNotNone(crop)
        # 1% padding capped at 8px -> 3px on 280px width => <= 280 + 16
        self.assertLessEqual(crop.width, 280 + 2 * imaging.CLEAN_CROP_MAX_PAD_PX)
        self.assertLessEqual(crop.height, 210 + 2 * imaging.CLEAN_CROP_MAX_PAD_PX)
        # 不允许出现 figure_strip 的蓝色边框 (0, 90, 255)
        self.assertNotEqual(crop.getpixel((0, 0)), (0, 90, 255))
        self.assertNotEqual(crop.getpixel((crop.width - 1, crop.height - 1)), (0, 90, 255))

    def test_ten_normal_candidates_split_4_3_3_with_external_headers(self):
        page = Image.new("RGB", (1000, 1000), "white")
        candidates = [_candidate(i + 1, [10 + i * 80, 50, 70 + i * 80, 150]) for i in range(10)]
        sheets = imaging.figure_batch_sheets(lambda idx: page, candidates, batch_size=4)
        self.assertEqual([len(sheet["items"]) for sheet in sheets], [4, 3, 3])
        self.assertTrue(all(sheet["layout"] == "grid" for sheet in sheets))
        self.assertTrue(all(max(sheet["image"].size) <= imaging.INK_BATCH_MAX_SIDE + 200 for sheet in sheets))

    def test_wide_handwriting_strips_use_vertical_stack_layout(self):
        page = Image.new("RGB", (1200, 1000), "white")
        wide = [
            _candidate(1, [50, 100, 850, 150]),  # ~16:1 宽扁算式条
            _candidate(2, [50, 200, 850, 250]),
        ]
        sheets = imaging.figure_batch_sheets(lambda idx: page, wide, batch_size=4)
        self.assertEqual(len(sheets), 1)
        self.assertEqual(sheets[0]["layout"], "stack")
        self.assertEqual([item["label"] for item in sheets[0]["items"]], ["1", "2"])


class InkPromptAndParserTests(SimpleTestCase):
    def test_prompt_excludes_question_stem_and_explains_header_labels(self):
        prompt = readers.classify_candidate_ink_prompt(3)
        self.assertNotIn("如图", prompt)
        self.assertIn("程序标注", prompt)
        self.assertIn("印刷", prompt)
        self.assertIn("手写", prompt)
        self.assertIn("不确定", prompt)

    def test_parse_candidate_ink_handles_thinking_missing_and_conflicts(self):
        raw = "<think>看看</think>\n1=印刷\n图 2：手写\n2=印刷\n4=手写"
        parsed = readers.parse_candidate_ink(raw, 3)
        # 2 冲突 -> uncertain；3 缺失 -> uncertain；4 越界忽略
        self.assertEqual(parsed, {1: "printed", 2: "uncertain", 3: "uncertain"})

    def test_parse_candidate_ink_none_on_empty_or_unparseable(self):
        self.assertIsNone(readers.parse_candidate_ink("none", 2))
        self.assertIsNone(readers.parse_candidate_ink("", 2))


class ReadCardInkIntegrationTests(SimpleTestCase):
    def _snapshot(self, candidates, *, stem="", options=None, kind="free_response"):
        return {
            "id": 1,
            "number": 7,
            "group_id": None,
            "regions": [REGION],
            "candidates": candidates,
            "question_type": kind,
            "section": "三、解答题",
            "stem": stem,
            "options": options or {},
            "edited": False,
            "source_kind": Question.SourceKind.UNKNOWN,
            "source_anchor_seq": None,
            "segmentation_flags": [],
            "body_mode": "text",
            "start_source": "mineru",
            "witness_blocks": [],
        }

    def test_one_printed_and_two_handwritten_all_claimed_stem_keeps_only_printed(self):
        page = _synthetic_page((1000, 1000))
        candidates = [
            _candidate(1, [50, 100, 300, 300]),
            _candidate(2, [400, 100, 800, 180]),
            _candidate(3, [400, 220, 800, 300]),
        ]
        reading = {
            "stem": "如图，在四棱锥 $P-ABCD$ 中，求证 $PA \\perp BD$。",
            "options": {},
            "type": "free_response",
            "content_kind": "exercise",
            "figures": {"1": "stem", "2": "stem", "3": "stem"},
            "missing_figure": False,
            "number_seen": 7,
            "figure_descriptions": [],
            "unclear": False,
        }
        with (
            mock.patch.object(readers, "primary_engine", return_value=ENGINE),
            mock.patch.object(readers, "read_question", return_value=reading),
            mock.patch.object(
                readers,
                "classify_candidate_ink",
                side_effect=[
                    {1: "printed"},  # grid batch (1)
                    {1: "handwritten", 2: "handwritten"},  # stack batch (2, 3)
                ],
            ),
            mock.patch.object(readers, "figure_has_printed_ink", side_effect=[False, False]),
            mock.patch.object(imaging, "stack_regions", return_value=(page, [])),
            mock.patch.object(imaging, "jpeg_data_url", return_value="data:image/jpeg;base64,xx"),
        ):
            result = pipeline.read_card(self._snapshot(candidates), SimpleNamespace(load=lambda idx: page))

        # 只挂 1 张印刷图
        self.assertEqual(len(result["figures"]), 1)
        self.assertEqual(result["figures"][0]["bbox"], [50, 100, 300, 300])
        # 原始 read_a["figures"] 不得被篡改
        self.assertEqual(result["read_a"]["figures"], {"1": "stem", "2": "stem", "3": "stem"})
        # ink_audit 记录 2 张被排除
        ink_audit = result["figure_review"]["ink_audit"]
        self.assertEqual(len(figure_ink.excluded_keys(ink_audit)), 2)
        self.assertIn(figure_policy.FLAG_AUTO_EXCLUDED_HANDWRITTEN, result["flags"])

    def test_mixed_box_rescued_by_stage2_keeps_figure(self):
        page = _synthetic_page((1000, 1000))
        candidates = [_candidate(1, [50, 100, 300, 300])]
        with (
            mock.patch.object(readers, "classify_candidate_ink", return_value={1: "handwritten"}),
            mock.patch.object(readers, "figure_has_printed_ink", return_value=True),
            mock.patch.object(imaging, "jpeg_data_url", return_value="data:image/jpeg;base64,xx"),
        ):
            audit = figure_ink.classify_candidates(ENGINE, lambda idx: page, candidates, proposed_roles={"1": "stem"})
        self.assertEqual(figure_ink.excluded_keys(audit), set())
        entry = next(iter(audit["candidates"].values()))
        self.assertEqual(entry["verdict"], "printed")
        self.assertFalse(entry["excluded"])

    def test_batch_failure_isolation_and_quota_exhaustion_propagation(self):
        page = _synthetic_page((1000, 1000))
        candidates = [_candidate(i + 1, [20 + i * 120, 50, 100 + i * 120, 150]) for i in range(5)]
        with (
            mock.patch.object(
                readers,
                "classify_candidate_ink",
                side_effect=[readers.ReaderError("batch 1 failed"), {1: "handwritten"}],
            ),
            mock.patch.object(readers, "figure_has_printed_ink", return_value=False),
            mock.patch.object(imaging, "jpeg_data_url", return_value="data:image/jpeg;base64,xx"),
        ):
            audit = figure_ink.classify_candidates(ENGINE, lambda idx: page, candidates)
        self.assertEqual(len(figure_ink.excluded_keys(audit)), 1)
        self.assertEqual(len(figure_ink.uncertain_keys(audit)), 4)

        with (
            mock.patch.object(readers, "classify_candidate_ink", side_effect=readers.ReaderQuotaExhausted("quota")),
            mock.patch.object(imaging, "jpeg_data_url", return_value="data:image/jpeg;base64,xx"),
        ):
            with self.assertRaises(readers.ReaderQuotaExhausted):
                figure_ink.classify_candidates(ENGINE, lambda idx: page, candidates)

    def test_option_slot_bound_before_ink_and_never_auto_excluded(self):
        page = _synthetic_page((1000, 1000))
        candidates = [_candidate(1, [100, 200, 200, 300])]
        snapshot = self._snapshot(candidates, stem="下列图形中正确的是（ ）", kind="single_choice")
        snapshot["witness_blocks"] = [
            {"page_idx": 0, "bbox": [60, 230, 90, 260], "text": "A.", "seq": 1, "type": "text"}
        ]
        reading = {
            "stem": "下列图形中正确的是（ ）",
            "options": {},
            "type": "single_choice",
            "content_kind": "exercise",
            "figures": {"1": "stem"},
            "missing_figure": False,
            "number_seen": 7,
            "figure_descriptions": [],
            "unclear": False,
        }
        with (
            mock.patch.object(readers, "primary_engine", return_value=ENGINE),
            mock.patch.object(readers, "read_question", return_value=reading),
            mock.patch.object(readers, "classify_candidate_ink", return_value={1: "handwritten"}),
            mock.patch.object(readers, "figure_has_printed_ink", return_value=False),
            mock.patch.object(imaging, "stack_regions", return_value=(page, [])),
            mock.patch.object(imaging, "jpeg_data_url", return_value="data:image/jpeg;base64,xx"),
        ):
            result = pipeline.read_card(snapshot, SimpleNamespace(load=lambda idx: page))
        # option_evidence 先绑定到 A，且选项槽保护不撤图，但挂可疑黄条提示
        self.assertEqual(len(result["figures"]), 1)
        self.assertEqual(result["figures"][0]["slot"], "A")
        self.assertIn(figure_policy.FLAG_DOUBTFUL_FIGURE, result["flags"])

    def test_auto_exclude_false_switch_keeps_figure_with_warning(self):
        page = _synthetic_page((1000, 1000))
        candidates = [_candidate(1, [50, 100, 300, 300])]
        with (
            mock.patch.dict("os.environ", {"QB_FIGURE_INK_AUTO_EXCLUDE": "0"}),
            mock.patch.object(readers, "classify_candidate_ink", return_value={1: "handwritten"}),
            mock.patch.object(readers, "figure_has_printed_ink", return_value=False),
            mock.patch.object(imaging, "jpeg_data_url", return_value="data:image/jpeg;base64,xx"),
        ):
            audit = figure_ink.classify_candidates(ENGINE, lambda idx: page, candidates, proposed_roles={"1": "stem"})
        self.assertEqual(figure_ink.excluded_keys(audit), set())
        self.assertEqual(len(figure_ink.doubtful_kept_keys(audit)), 1)


class PolicyAntiResurrectionAndRestoreTests(TestCase):
    def setUp(self):
        self.paper = Paper.objects.create(
            filename="ink.pdf",
            kind="pdf",
            sha256="a" * 64,
            pages=[{"page_idx": 0, "width": 1000, "height": 1000}],
            status=Paper.Status.READY,
            processing_plan={"revision": 1, "cloud_authorized": True},
        )
        self.group = QuestionGroup.objects.create(paper=self.paper, title="卷一", kind="exam", sequence=0)

    def test_stored_or_derived_and_upgrade_do_not_resurrect_excluded_handwriting(self):
        printed = _candidate(1, [50, 100, 300, 300])
        handwritten = _candidate(2, [400, 100, 800, 180])
        h_key = figure_policy.candidate_key(handwritten)
        ink_audit = {
            "version": 1,
            "classifier": figure_ink.CLASSIFIER_VERSION,
            "candidates": {
                figure_policy.candidate_key(printed): {"label": "1", "verdict": "printed", "excluded": False},
                h_key: {"label": "2", "slot_proposed": "stem", "verdict": "confirmed_handwritten", "excluded": True},
            },
        }
        q = Question.objects.create(
            paper=self.paper,
            group=self.group,
            number=1,
            stem="如图，求角 A。",
            question_type="free_response",
            state=Question.State.YELLOW,
            regions=[REGION],
            figure_candidates=[printed, handwritten],
            figures=[{"slot": "stem", "page_idx": 0, "bbox": [50, 100, 300, 300], "source": "auto"}],
            read_a={"stem": "如图，求角 A。", "figures": {"1": "stem", "2": "stem"}},
            figure_review={
                "status": figure_policy.OK,
                "source": "automatic",
                "policy_version": figure_policy.FIGURE_REVIEW_POLICY_VERSION - 1,
                "ink_audit": ink_audit,
            },
            flags=[figure_policy.FLAG_AUTO_EXCLUDED_HANDWRITTEN],
        )

        # GET / 政策升级不得把已排除的手写图 2 复活，也不得报未分类 CONFLICT
        review = figure_policy.stored_or_derived_review(q)
        self.assertEqual(review["status"], figure_policy.OK)
        self.assertIn("ink_audit", review)
        self.assertEqual(views._unclassified_candidate_details(q), [])

        # persist_automatic_review_upgrades 在真实调用中对数据库刚查出的对象运行（而非刚被内存升级过的同一实例）
        q.refresh_from_db()
        figure_policy.persist_automatic_review_upgrades(Question.objects.filter(pk=q.pk))
        q.refresh_from_db()
        self.assertEqual(len(q.figures), 1)
        self.assertEqual(q.figures[0]["bbox"], [50, 100, 300, 300])
        self.assertEqual(q.figure_review["policy_version"], figure_policy.FIGURE_REVIEW_POLICY_VERSION)

        # 一键恢复接口
        response = self.client.post(
            f"/api/questions/{q.pk}/restore-ink-figure",
            data=json.dumps({"candidate_key": h_key, "slot": "stem"}),
            content_type="application/json",
            HTTP_X_QB_REQUEST="1",
        )
        self.assertEqual(response.status_code, 200, response.content)
        q.refresh_from_db()
        self.assertEqual(len(q.figures), 2)
        self.assertEqual(q.figure_review["source"], "human")
        self.assertIn(h_key, q.figure_review["restored_candidates"])
        self.assertEqual(
            figure_ink.excluded_keys(q.figure_review["ink_audit"], restored=q.figure_review["restored_candidates"]),
            set(),
        )

    def test_parallel_mineru_blocks_filter_out_handwritten_boxes(self):
        page = _synthetic_page((1000, 1000))
        q = Question.objects.create(
            paper=self.paper,
            group=self.group,
            number=2,
            stem="如图，求面积。",
            question_type="free_response",
            state=Question.State.YELLOW,
            regions=[REGION],
            figures=[],
            flags=[pipeline.FLAG_PARALLEL_FIGURE_PENDING],
        )
        blocks = [
            {"type": "image", "page_idx": 0, "bbox": [50.0, 100.0, 300.0, 300.0]},
            {"type": "image", "page_idx": 0, "bbox": [400.0, 100.0, 800.0, 180.0]},
        ]
        store = mock.Mock()
        store.load.return_value = page
        with (
            mock.patch.object(pipeline, "PageStore", return_value=store),
            mock.patch.object(readers, "primary_engine", return_value=ENGINE),
            mock.patch.object(readers, "classify_candidate_ink", side_effect=[{1: "printed"}, {1: "handwritten"}]),
            mock.patch.object(readers, "figure_has_printed_ink", return_value=False),
            mock.patch.object(imaging, "jpeg_data_url", return_value="data:image/jpeg;base64,xx"),
        ):
            attached = pipeline._attach_parallel_blocks(q.pk, blocks)
        self.assertTrue(attached)
        q.refresh_from_db()
        self.assertEqual(len(q.figures), 1)
        self.assertEqual(q.figures[0]["bbox"], [50.0, 100.0, 300.0, 300.0])
        self.assertIn(figure_policy.FLAG_AUTO_EXCLUDED_HANDWRITTEN, q.flags)

    def test_verify_geometric_figures_skips_auto_figures_already_in_ink_audit(self):
        printed = _candidate(1, [50, 100, 300, 300])
        q = Question.objects.create(
            paper=self.paper,
            group=self.group,
            number=3,
            stem="如图，求面积。",
            question_type="free_response",
            state=Question.State.GREEN,
            regions=[REGION],
            figure_candidates=[printed],
            figures=[{"slot": "stem", "page_idx": 0, "bbox": [50, 100, 300, 300], "source": "auto"}],
            figure_review={
                "status": figure_policy.OK,
                "source": "automatic",
                "ink_audit": {
                    "version": 1,
                    "candidates": {
                        figure_policy.candidate_key(printed): {"label": "1", "verdict": "printed", "excluded": False}
                    },
                },
            },
            flags=[],
        )
        with (
            mock.patch.object(readers, "primary_engine", return_value=ENGINE),
            mock.patch.object(readers, "verify_figure_ownership") as ask_gate,
        ):
            changed = pipeline.verify_geometric_figures(self.paper, revision=1)
        self.assertEqual(changed, 0)
        self.assertEqual(ask_gate.call_count, 0)


class DarkUiAndNonFigureInkTests(SimpleTestCase):
    def test_is_dark_ui_box_rejects_dark_ui_and_keeps_white_diagram(self):
        dark_box = Image.new("RGB", (300, 180), (22, 22, 26))
        self.assertTrue(imaging.is_dark_ui_box(dark_box))

        status_bar = Image.new("RGB", (900, 80), (12, 12, 14))
        ImageDraw.Draw(status_bar).text((30, 25), "17:38 5G", fill=(235, 235, 235))
        self.assertTrue(imaging.is_dark_ui_box(status_bar))

        white_page = _synthetic_page((400, 300))
        self.assertFalse(imaging.is_dark_ui_box(white_page))

        # 黑板白线几何图与深色视频课件几何图不得在像素层被误杀为暗色 UI
        blackboard = Image.new("RGB", (400, 320), (20, 24, 24))
        draw_bb = ImageDraw.Draw(blackboard)
        draw_bb.polygon([(80, 260), (320, 260), (200, 50)], outline=(245, 245, 245), width=3)
        draw_bb.line([(200, 50), (200, 260)], fill=(245, 245, 245), width=2)
        self.assertFalse(imaging.is_dark_ui_box(blackboard))

        video_diagram = Image.new("RGB", (400, 320), (15, 70, 68))
        draw_vd = ImageDraw.Draw(video_diagram)
        draw_vd.polygon([(80, 260), (200, 260), (200, 120)], fill=(40, 140, 230), outline=(245, 245, 245), width=3)
        draw_vd.polygon([(80, 260), (320, 260), (200, 50)], outline=(245, 245, 245), width=3)
        self.assertFalse(imaging.is_dark_ui_box(video_diagram))

    def test_non_figure_verdict_error_audited_keys_and_duplicate_labels(self):
        parsed = readers.parse_candidate_ink("1=印刷\n2=非配图\n3=手写", 3)
        self.assertEqual(parsed, {1: "printed", 2: "non_figure", 3: "handwritten"})

        # audited_keys must ignore entries whose stage1 failed
        audit_err = {
            "candidates": {
                "0:10,10,100,100": {"verdict": "uncertain", "stage1": "error", "excluded": False},
                "0:200,200,300,300": {"verdict": "non_figure", "stage1": "non_figure", "excluded": True},
            }
        }
        self.assertEqual(figure_ink.audited_keys(audit_err), {"0:200,200,300,300"})
        self.assertEqual(figure_ink.excluded_keys(audit_err), {"0:200,200,300,300"})

        # Duplicate candidate labels must keep distinct canonical keys instead of overwriting
        page = _synthetic_page((1000, 1000))
        c1 = _candidate("1", [50, 100, 300, 300])
        c2 = _candidate("1", [400, 100, 700, 300])
        with (
            mock.patch.object(readers, "classify_candidate_ink", return_value={1: "printed", 2: "non_figure"}),
            mock.patch.object(imaging, "jpeg_data_url", return_value="data:image/jpeg;base64,xx"),
        ):
            audit = figure_ink.classify_candidates(ENGINE, lambda _idx: page, [c1, c2], proposed_roles={"1": "stem"})
        self.assertEqual(len(audit["candidates"]), 2)
        self.assertEqual(audit["candidates"][figure_policy.candidate_key(c1)]["verdict"], "printed")
        self.assertEqual(audit["candidates"][figure_policy.candidate_key(c2)]["verdict"], "non_figure")
