"""Regression tests from concurrent high-pressure math image stress testing."""

from __future__ import annotations

import io
from unittest import mock

from django.db import OperationalError
from django.test import TestCase
from PIL import Image, ImageDraw

from . import db_retry, intake, pipeline
from .models import Paper, Question, QuestionGroup


def _make_sample_png(size: tuple[int, int] = (800, 1000)) -> bytes:
    buf = io.BytesIO()
    im = Image.new("RGB", size, (255, 255, 255))
    draw = ImageDraw.Draw(im)
    draw.rectangle((40, 60, 740, 120), fill=(30, 30, 30))
    draw.rectangle((40, 520, 740, 580), fill=(30, 30, 30))
    im.save(buf, format="PNG")
    return buf.getvalue()


class SqliteWriteRetryTests(TestCase):
    def test_run_sqlite_write_retries_transient_lock_and_succeeds(self):
        attempts = {"n": 0}

        def flaky():
            attempts["n"] += 1
            if attempts["n"] < 3:
                raise OperationalError("database is locked")
            return "ok"

        with mock.patch.object(db_retry.time, "sleep", return_value=None):
            result = db_retry.run_sqlite_write(flaky, attempts=5, atomic=False)
        self.assertEqual(result, "ok")
        self.assertEqual(attempts["n"], 3)

    def test_run_sqlite_write_does_not_retry_non_lock_operational_error(self):
        attempts = {"n": 0}

        def broken():
            attempts["n"] += 1
            raise OperationalError("no such table: missing")

        with self.assertRaisesRegex(OperationalError, "no such table"):
            db_retry.run_sqlite_write(broken, attempts=5, atomic=False)
        self.assertEqual(attempts["n"], 1)

    def test_prepare_auto_does_not_swallow_operational_error_into_manual_fallback(self):
        paper = Paper.objects.create(
            filename="concurrent.png",
            kind="image",
            sha256="a" * 64,
            status=Paper.Status.READY,
            processing_plan={"schema": 1, "mode": "auto", "revision": 0},
        )
        with (
            mock.patch.object(intake, "prepare", side_effect=OperationalError("database is locked")),
            mock.patch.object(intake, "select_manual", side_effect=AssertionError("must not fall back to manual")),
        ):
            with self.assertRaises(OperationalError):
                intake.prepare_auto(paper, allow_cloud=True, cloud_ready=True, vision_ready=True)


class MultiQuestionSplitFigureAttachTests(TestCase):
    def _paper_with_split_cards(self) -> tuple[Paper, list[Question]]:
        paper = Paper.objects.create(
            filename="multi_page.png",
            kind="image",
            sha256="b" * 64,
            status=Paper.Status.READING,
            pages=[{"page_idx": 0, "width": 300.0, "height": 400.0}],
            processing_plan={
                "schema": 1,
                "mode": "vision_direct",
                "revision": 2,
                "cloud_authorized": True,
                "figure_followup": True,
            },
        )
        group = QuestionGroup.objects.create(paper=paper, title="卷", sequence=0, page_start=1, page_end=1)
        q17 = Question.objects.create(
            paper=paper,
            group=group,
            number=17,
            question_type="free_response",
            regions=[{"page_idx": 0, "bbox": [0.0, 0.0, 1000.0, 1000.0]}],
            regions_auto=[{"page_idx": 0, "bbox": [0.0, 0.0, 1000.0, 1000.0]}],
            start_source="single_image",
            body_mode="text",
            processing_mode="auto",
            stem="如图，四棱锥 $P-ABCD$ 中，求证 $AD \\parallel$ 平面 $PBC$。",
            read_a={"missing_figure": True, "figure_descriptions": []},
            state=Question.State.YELLOW,
            flags=[pipeline.FLAG_AUTO_SPLIT, pipeline.FLAG_AUTO_SPLIT_FIGURE],
        )
        q18 = Question.objects.create(
            paper=paper,
            group=group,
            number=18,
            question_type="free_response",
            regions=[{"page_idx": 0, "bbox": [0.0, 0.0, 1000.0, 1000.0]}],
            regions_auto=[{"page_idx": 0, "bbox": [0.0, 0.0, 1000.0, 1000.0]}],
            start_source="split",
            body_mode="text",
            processing_mode="auto",
            stem="已知函数 $f(x)=\\ln\\frac{x}{2-x}+ax$，求 $a$ 的最小值。",
            read_a={"missing_figure": False, "figure_descriptions": []},
            state=Question.State.YELLOW,
            flags=[pipeline.FLAG_AUTO_SPLIT],
        )
        q19 = Question.objects.create(
            paper=paper,
            group=group,
            number=19,
            question_type="free_response",
            regions=[{"page_idx": 0, "bbox": [0.0, 0.0, 1000.0, 1000.0]}],
            regions_auto=[{"page_idx": 0, "bbox": [0.0, 0.0, 1000.0, 1000.0]}],
            start_source="split",
            body_mode="text",
            processing_mode="auto",
            stem="求阴影部分的面积。",
            read_a={"missing_figure": True, "figure_descriptions": []},
            state=Question.State.YELLOW,
            flags=[pipeline.FLAG_AUTO_SPLIT, pipeline.FLAG_AUTO_SPLIT_FIGURE],
        )
        return paper, [q17, q18, q19]

    def test_assign_split_regions_attaches_figures_uniquely_to_owning_cards(self):
        paper, [q17, q18, q19] = self._paper_with_split_cards()
        blocks = [
            {"seq": 0, "page_idx": 0, "type": "text", "bbox": [40, 30, 650, 260], "text": "17. 如图，四棱锥 P-ABCD"},
            {"seq": 1, "page_idx": 0, "type": "image", "bbox": [700, 40, 930, 230], "text": ""},
            {"seq": 2, "page_idx": 0, "type": "text", "bbox": [40, 320, 880, 560], "text": "18. 已知函数 f(x)"},
            {"seq": 3, "page_idx": 0, "type": "text", "bbox": [40, 620, 620, 880], "text": "19. 求阴影部分的面积"},
            # Overlaps bottom edge of Q18 slightly (y=550..870), but center (710) is solidly in Q19!
            {"seq": 4, "page_idx": 0, "type": "image", "bbox": [640, 550, 920, 870], "text": ""},
        ]
        with (
            mock.patch.object(pipeline, "PageStore", side_effect=OSError("no page render in unit test")),
            mock.patch.object(pipeline.readers, "primary_engine", return_value=None),
        ):
            pipeline._assign_split_regions(paper, blocks)

        q17.refresh_from_db()
        q18.refresh_from_db()
        q19.refresh_from_db()
        self.assertEqual([f["bbox"] for f in q17.figures], [[700.0, 40.0, 930.0, 230.0]])
        self.assertEqual(q18.figures, [])
        self.assertEqual([f["bbox"] for f in q19.figures], [[640.0, 550.0, 920.0, 870.0]])
        self.assertIn(pipeline.FLAG_PARALLEL_FIGURE, q17.flags)
        self.assertNotIn(pipeline.FLAG_AUTO_SPLIT_FIGURE, q17.flags)
        self.assertIn(pipeline.FLAG_PARALLEL_FIGURE, q19.flags)
        self.assertNotIn(pipeline.FLAG_AUTO_SPLIT_FIGURE, q19.flags)

    def test_choice_question_with_four_option_graphs_maps_slots_a_to_d(self):
        paper = Paper.objects.create(
            filename="mcq_opts.png",
            kind="image",
            sha256="c" * 64,
            status=Paper.Status.READING,
            pages=[{"page_idx": 0, "width": 300.0, "height": 400.0}],
            processing_plan={"schema": 1, "mode": "vision_direct", "revision": 2, "cloud_authorized": True},
        )
        group = QuestionGroup.objects.create(paper=paper, title="卷", sequence=0, page_start=1, page_end=1)
        q1 = Question.objects.create(
            paper=paper,
            group=group,
            number=1,
            question_type="single_choice",
            regions=[{"page_idx": 0, "bbox": [40.0, 40.0, 940.0, 480.0]}],
            regions_auto=[{"page_idx": 0, "bbox": [40.0, 40.0, 940.0, 480.0]}],
            start_source="split",
            body_mode="text",
            processing_mode="auto",
            stem="该函数的图象是（ ）。",
            options={"A": "", "B": "", "C": "", "D": ""},
            read_a={"missing_figure": True, "figure_descriptions": []},
            state=Question.State.YELLOW,
            flags=[pipeline.FLAG_AUTO_SPLIT],
        )
        q2 = Question.objects.create(
            paper=paper,
            group=group,
            number=2,
            question_type="single_choice",
            regions=[{"page_idx": 0, "bbox": [40.0, 520.0, 940.0, 900.0]}],
            regions_auto=[{"page_idx": 0, "bbox": [40.0, 520.0, 940.0, 900.0]}],
            start_source="split",
            body_mode="text",
            processing_mode="auto",
            stem="下列数值正确的是",
            options={"A": "1", "B": "2", "C": "3", "D": "4"},
            read_a={"missing_figure": False, "figure_descriptions": []},
            state=Question.State.YELLOW,
            flags=[pipeline.FLAG_AUTO_SPLIT],
        )
        blocks = [
            {"seq": 1, "page_idx": 0, "type": "image", "bbox": [520, 260, 700, 420]},
            {"seq": 2, "page_idx": 0, "type": "image", "bbox": [60, 260, 240, 420]},
            {"seq": 3, "page_idx": 0, "type": "image", "bbox": [740, 260, 920, 420]},
            {"seq": 4, "page_idx": 0, "type": "image", "bbox": [290, 260, 470, 420]},
        ]
        with (
            mock.patch.object(pipeline, "PageStore", side_effect=OSError("no page render in unit test")),
            mock.patch.object(pipeline.readers, "primary_engine", return_value=None),
        ):
            attached = pipeline._attach_split_figures(paper, [q1, q2], blocks)
        self.assertEqual(attached, 1)
        q1.refresh_from_db()
        q2.refresh_from_db()
        self.assertEqual([f["slot"] for f in q1.figures], ["A", "B", "C", "D"])
        self.assertEqual([f["bbox"][0] for f in q1.figures], [60.0, 290.0, 520.0, 740.0])
        self.assertEqual(q2.figures, [])

    def test_assign_split_regions_keeps_parallel_figure_pending_until_figures_commit(self):
        paper, [q17, _q18, q19] = self._paper_with_split_cards()
        blocks = [
            {"seq": 0, "page_idx": 0, "type": "text", "bbox": [40, 30, 650, 260], "text": "17. 如图，四棱锥"},
            {"seq": 1, "page_idx": 0, "type": "image", "bbox": [700, 40, 930, 230], "text": ""},
            {"seq": 2, "page_idx": 0, "type": "text", "bbox": [40, 320, 880, 560], "text": "18. 已知函数"},
            {"seq": 3, "page_idx": 0, "type": "text", "bbox": [40, 620, 620, 880], "text": "19. 求阴影部分面积"},
            {"seq": 4, "page_idx": 0, "type": "image", "bbox": [640, 660, 920, 870], "text": ""},
        ]
        seen_pending_during_attach: list[bool] = []
        original_attach = pipeline._attach_split_figures

        def spy_attach(p, cards, blk, **kwargs):
            seen_pending_during_attach.append(
                pipeline.FLAG_PARALLEL_FIGURE_PENDING in Question.objects.get(pk=q17.pk).flags
            )
            return original_attach(p, cards, blk, **kwargs)

        with (
            mock.patch.object(pipeline, "_attach_split_figures", side_effect=spy_attach),
            mock.patch.object(pipeline, "PageStore", side_effect=OSError("no page render")),
            mock.patch.object(pipeline.readers, "primary_engine", return_value=None),
        ):
            pipeline._assign_split_regions(paper, blocks)

        self.assertEqual(seen_pending_during_attach, [True], "frontend polling must stay alive until figures commit")
        q17.refresh_from_db()
        q19.refresh_from_db()
        self.assertNotIn(pipeline.FLAG_PARALLEL_FIGURE_PENDING, q17.flags)
        self.assertNotIn(pipeline.FLAG_PARALLEL_FIGURE_PENDING, q19.flags)
        self.assertEqual(len(q17.figures), 1)
        self.assertEqual(len(q19.figures), 1)

    def test_single_question_parallel_attach_maps_four_option_graphs_to_option_slots(self):
        paper = Paper.objects.create(
            filename="single_mcq_opts.png",
            kind="image",
            sha256="d" * 64,
            status=Paper.Status.READING,
            pages=[{"page_idx": 0, "width": 300.0, "height": 400.0}],
            processing_plan={"schema": 1, "mode": "vision_direct", "revision": 2, "cloud_authorized": True},
        )
        group = QuestionGroup.objects.create(paper=paper, title="卷", sequence=0, page_start=1, page_end=1)
        q = Question.objects.create(
            paper=paper,
            group=group,
            number=1,
            question_type="single_choice",
            regions=[{"page_idx": 0, "bbox": [0.0, 0.0, 1000.0, 1000.0]}],
            regions_auto=[{"page_idx": 0, "bbox": [0.0, 0.0, 1000.0, 1000.0]}],
            start_source="single_image",
            body_mode="text",
            processing_mode="auto",
            stem="该函数的图象是（ ）",
            options={},
            read_a={"missing_figure": True, "figure_descriptions": []},
            state=Question.State.YELLOW,
        )
        blocks = [
            {"seq": 0, "page_idx": 0, "type": "text", "bbox": [40, 40, 920, 220], "text": "该函数的图象是（ ）"},
            {"seq": 1, "page_idx": 0, "type": "image", "bbox": [700, 320, 860, 440], "text": ""},
            {"seq": 2, "page_idx": 0, "type": "image", "bbox": [100, 320, 260, 440], "text": ""},
            {"seq": 3, "page_idx": 0, "type": "image", "bbox": [500, 320, 660, 440], "text": ""},
            {"seq": 4, "page_idx": 0, "type": "image", "bbox": [300, 320, 460, 440], "text": ""},
        ]
        with (
            mock.patch.object(pipeline, "PageStore", side_effect=OSError("no page render")),
            mock.patch.object(pipeline.readers, "primary_engine", return_value=None),
        ):
            ok = pipeline._attach_parallel_blocks(q.pk, blocks)
        self.assertTrue(ok)
        q.refresh_from_db()
        self.assertEqual([f["slot"] for f in q.figures], ["A", "B", "C", "D"])
        self.assertEqual([f["bbox"][0] for f in q.figures], [100.0, 300.0, 500.0, 700.0])

    def test_unsplit_a3_column_panel_does_not_steal_sibling_figure(self):
        paper = Paper.objects.create(
            filename="a3_spread_panel.png",
            kind="image",
            sha256="e" * 64,
            status=Paper.Status.READING,
            pages=[{"page_idx": 0, "width": 446.0, "height": 311.0}],
            processing_plan={"schema": 1, "mode": "vision_direct", "revision": 2, "cloud_authorized": True},
        )
        group = QuestionGroup.objects.create(paper=paper, title="卷", sequence=0, page_start=1, page_end=1)
        q5 = Question.objects.create(
            paper=paper,
            group=group,
            number=5,
            question_type="single_choice",
            regions=[
                {"page_idx": 0, "bbox": [53.0, 685.0, 509.0, 942.0]},
                {"page_idx": 0, "bbox": [509.0, 0.0, 1000.0, 271.0]},
            ],
            regions_auto=[
                {"page_idx": 0, "bbox": [53.0, 685.0, 509.0, 942.0]},
                {"page_idx": 0, "bbox": [509.0, 0.0, 1000.0, 271.0]},
            ],
            start_source="split",
            body_mode="text",
            processing_mode="auto",
            stem="如图，平行六面体中求夹角。",
            read_a={"missing_figure": True, "figure_descriptions": []},
            state=Question.State.YELLOW,
        )
        # Unmatched sibling card keeps its whole right-column A3 panel_bbox (y=0..1000).
        q8 = Question.objects.create(
            paper=paper,
            group=group,
            number=8,
            question_type="single_choice",
            regions=[{"page_idx": 0, "bbox": [482.3, 0.0, 1000.0, 1000.0]}],
            regions_auto=[{"page_idx": 0, "bbox": [482.3, 0.0, 1000.0, 1000.0]}],
            start_source="split",
            body_mode="text",
            processing_mode="auto",
            stem="如图，正方体中动点轨迹。",
            read_a={"missing_figure": True, "figure_descriptions": []},
            state=Question.State.YELLOW,
        )
        blocks = [{"seq": 1, "page_idx": 0, "type": "image", "bbox": [764.0, 138.0, 894.0, 273.0]}]
        with (
            mock.patch.object(pipeline, "PageStore", side_effect=OSError("no page render")),
            mock.patch.object(pipeline.readers, "primary_engine", return_value=None),
        ):
            pipeline._attach_split_figures(paper, [q5, q8], blocks)
        q5.refresh_from_db()
        q8.refresh_from_db()
        self.assertEqual([f["bbox"] for f in q5.figures], [[764.0, 138.0, 894.0, 273.0]])
        self.assertEqual(q8.figures, [])

    def test_single_two_column_mineru_item_splits_left_and_right_for_two_cards(self):
        paper = Paper.objects.create(
            filename="a3_two_col.jpg",
            kind="image",
            sha256="f" * 64,
            status=Paper.Status.READING,
            pages=[{"page_idx": 0, "width": 1080.0, "height": 810.0}],
            processing_plan={"schema": 1, "mode": "vision_direct", "revision": 2, "cloud_authorized": True},
        )
        group = QuestionGroup.objects.create(paper=paper, title="卷", sequence=0, page_start=1, page_end=1)
        q24 = Question.objects.create(
            paper=paper,
            group=group,
            number=24,
            question_type="free_response",
            regions=[{"page_idx": 0, "bbox": [0.0, 0.0, 1000.0, 1000.0]}],
            regions_auto=[{"page_idx": 0, "bbox": [0.0, 0.0, 1000.0, 1000.0]}],
            start_source="single_image",
            body_mode="text",
            processing_mode="auto",
            stem="如图，矩形 ABCD 中动点问题。",
            read_a={"missing_figure": True, "figure_descriptions": []},
            state=Question.State.YELLOW,
        )
        q25 = Question.objects.create(
            paper=paper,
            group=group,
            number=25,
            question_type="free_response",
            regions=[{"page_idx": 0, "bbox": [0.0, 0.0, 1000.0, 1000.0]}],
            regions_auto=[{"page_idx": 0, "bbox": [0.0, 0.0, 1000.0, 1000.0]}],
            start_source="split",
            body_mode="text",
            processing_mode="auto",
            stem="如图1，三角形外角平分线证明。",
            read_a={"missing_figure": True, "figure_descriptions": []},
            state=Question.State.YELLOW,
        )
        fake_item = [
            {
                "number": 24,
                "section": "",
                "source_anchor_seq": 0,
                "regions": [
                    {"page_idx": 0, "bbox": [55.0, 73.0, 514.0, 537.0]},
                    {"page_idx": 0, "bbox": [514.0, 100.0, 965.0, 634.0]},
                ],
                "figure_candidates": [],
            }
        ]
        blocks = [
            {"seq": 1, "page_idx": 0, "type": "image", "bbox": [91.0, 217.0, 300.0, 325.0]},
            {"seq": 2, "page_idx": 0, "type": "image", "bbox": [78.0, 427.0, 207.0, 533.0]},
            {"seq": 3, "page_idx": 0, "type": "image", "bbox": [535.0, 264.0, 700.0, 367.0]},
            {"seq": 4, "page_idx": 0, "type": "image", "bbox": [703.0, 271.0, 826.0, 372.0]},
            {"seq": 5, "page_idx": 0, "type": "image", "bbox": [537.0, 487.0, 635.0, 620.0]},
        ]
        with (
            mock.patch.object(pipeline, "_mineru_split_items", return_value=fake_item),
            mock.patch.object(pipeline, "_apply_visual_split", side_effect=AssertionError("must not cut horizontally")),
            mock.patch.object(pipeline, "PageStore", side_effect=OSError("no page render")),
            mock.patch.object(pipeline.readers, "primary_engine", return_value=None),
        ):
            pipeline._assign_split_regions(paper, blocks)
        q24.refresh_from_db()
        q25.refresh_from_db()
        self.assertEqual(q24.regions, [{"page_idx": 0, "bbox": [55.0, 73.0, 514.0, 537.0]}])
        self.assertEqual(q25.regions, [{"page_idx": 0, "bbox": [514.0, 100.0, 965.0, 634.0]}])
        self.assertEqual(len(q24.figures), 2)
        self.assertEqual(len(q25.figures), 3)
        self.assertTrue(all(f["bbox"][2] <= 514.0 for f in q24.figures))
        self.assertTrue(all(f["bbox"][0] >= 514.0 for f in q25.figures))

    def test_attach_mineru_split_regions_catches_ahead_finishing_during_visual_split(self):
        paper, [q17, _q18, q19] = self._paper_with_split_cards()
        blocks = [
            {"seq": 0, "page_idx": 0, "type": "text", "bbox": [40, 30, 650, 260], "text": "17. 如图"},
            {"seq": 1, "page_idx": 0, "type": "image", "bbox": [700, 40, 930, 230], "text": ""},
            {"seq": 2, "page_idx": 0, "type": "text", "bbox": [40, 320, 880, 560], "text": "18. 已知函数"},
            {"seq": 3, "page_idx": 0, "type": "text", "bbox": [40, 620, 620, 880], "text": "19. 求阴影部分面积"},
            {"seq": 4, "page_idx": 0, "type": "image", "bbox": [640, 660, 920, 870], "text": ""},
        ]

        class RacingAhead:
            revision = 2
            alive = True
            blocks = None

            @property
            def thread(self):
                outer = self
                return type("T", (), {"is_alive": staticmethod(lambda: outer.alive)})()

            def wait(self, timeout=None, cancel_on_timeout=True):
                return None

            def cancel(self):
                pass

        ahead = RacingAhead()

        def finish_during_visual_split(_paper, _cards, **_kwargs):
            # Simulate MinerU thread completing while _apply_visual_split renders the page.
            ahead.blocks = blocks
            ahead.alive = False
            return True

        with (
            mock.patch.object(pipeline, "_apply_visual_split", side_effect=finish_during_visual_split),
            mock.patch.object(pipeline, "_cached_mineru_blocks", return_value=None),
            mock.patch.object(pipeline, "PageStore", side_effect=OSError("no page render")),
            mock.patch.object(pipeline.readers, "primary_engine", return_value=None),
        ):
            self.assertTrue(pipeline.attach_mineru_split_regions(paper, ahead))

        q17.refresh_from_db()
        q19.refresh_from_db()
        self.assertEqual(len(q17.figures), 1)
        self.assertEqual(len(q19.figures), 1)
