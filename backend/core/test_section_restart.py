"""Section-restart numbering and washed-out number recovery (no database, no model)."""

from __future__ import annotations

from django.test import SimpleTestCase

from . import segment

PAGES = [{"page_idx": 0, "width": 1000.0, "height": 1000.0}]


def block(seq: int, text: str, bbox: list[float]) -> dict:
    return {"seq": seq, "type": "text", "page_idx": 0, "bbox": bbox, "text": text}


class SectionRestartTest(SimpleTestCase):
    def test_numbering_restarts_inside_each_section(self):
        blocks = [
            block(0, "一、填空题", [100, 60, 360, 90]),
            block(1, "1. 第一题……", [100, 100, 460, 170]),
            block(2, "2.2025年9月3日上午9时，钟面上的夹角是（ ）。", [100, 180, 460, 260]),
            block(3, "3. 第三题……", [100, 270, 460, 340]),
            block(4, "二、计算题", [520, 60, 800, 90]),
            block(5, "1. 直接写得数。", [520, 100, 900, 170]),
            block(6, "2. 计算下面各题。", [520, 180, 900, 260]),
            block(7, "3. 解方程。", [520, 270, 900, 340]),
        ]
        layout, starts = segment.analyse(PAGES, blocks)
        self.assertEqual(
            [(start.number, start.col) for start in starts], [(1, 0), (2, 0), (3, 0), (1, 1), (2, 1), (3, 1)]
        )
        result = segment.segment(PAGES, blocks)
        self.assertEqual([item["number"] for item in result["questions"]], [1, 2, 3, 1, 2, 3])
        self.assertEqual(result["missing"], [])

    def test_leading_four_digit_year_is_a_question_number(self):
        blocks = [
            block(0, "一、填空题", [100, 60, 360, 90]),
            block(1, "1. 第一题……", [100, 100, 460, 170]),
            block(2, "2.2025年9月3日上午9时，钟面上的夹角是（ ）。", [100, 180, 460, 260]),
            block(3, "3. 第三题……", [100, 270, 460, 340]),
        ]
        _layout, starts = segment.analyse(PAGES, blocks)
        self.assertEqual([start.number for start in starts], [1, 2, 3])
        self.assertEqual([start.source for start in starts], ["mineru", "mineru", "mineru"])

    def test_bare_number_without_dot_fills_an_exact_gap(self):
        blocks = [
            block(0, "一、选择题", [100, 60, 360, 90]),
            block(1, "8. 第八题……", [100, 100, 460, 170]),
            block(2, "9下图是一幅长方形的画，求它的周长。", [100, 180, 460, 280]),
            block(3, "10. 第十题……", [100, 290, 460, 360]),
        ]
        _layout, starts = segment.analyse(PAGES, blocks)
        self.assertEqual([start.number for start in starts], [8, 9, 10])
        self.assertEqual(starts[1].source, "repaired")

    def test_unnumbered_blocks_fill_a_multi_number_gap_only_when_counts_match(self):
        blocks = [
            block(0, "二、细心填空", [100, 60, 360, 90]),
            block(1, "1. 第一题……", [100, 100, 460, 170]),
            block(2, "2. 第二题……", [100, 180, 460, 250]),
            block(3, "3. 第三题……", [100, 260, 460, 330]),
            block(4, "填一填。①周长约是90（ ）", [100, 340, 460, 390]),
            block(5, "动物园里的6只猩猩一个星期吃了168千克水果。", [100, 400, 460, 450]),
            block(6, "6. 第六题……", [100, 460, 460, 530]),
            block(7, "7. 第七题……", [100, 540, 460, 610]),
        ]
        _layout, starts = segment.analyse(PAGES, blocks)
        self.assertEqual([start.number for start in starts], [1, 2, 3, 4, 5, 6, 7])
        self.assertEqual(segment.missing_numbers(starts), [])

    def test_two_columns_may_repeat_the_same_numbers(self):
        """A spread with two independently numbered columns must keep both."""
        blocks = [
            block(0, "期中数学试题", [300, 30, 700, 60]),
            *[block(n, f"{n}. 左第{n}题……", [100, 60 + n * 90, 460, 60 + n * 90 + 70]) for n in range(1, 6)],
            *[block(5 + n, f"{n}. 右第{n}题……", [540, 60 + n * 90, 900, 60 + n * 90 + 70]) for n in range(1, 6)],
        ]
        _layout, starts = segment.analyse(PAGES, blocks)
        self.assertEqual(
            [(start.number, start.col) for start in starts],
            [(1, 0), (2, 0), (3, 0), (4, 0), (5, 0)] + [(1, 1), (2, 1), (3, 1), (4, 1), (5, 1)],
        )
        result = segment.segment(PAGES, blocks)
        self.assertEqual([item["number"] for item in result["questions"]], [1, 2, 3, 4, 5, 1, 2, 3, 4, 5])
        self.assertEqual(result["missing"], [])

    def test_stacked_exercises_may_repeat_the_same_numbers(self):
        """Two exercises on one page without a recognised heading must both survive."""
        blocks = [
            block(0, "练习一", [100, 30, 460, 60]),
            block(1, "1. 第一组第一题……", [100, 100, 460, 170]),
            block(2, "2. 第一组第二题……", [100, 180, 460, 250]),
            block(3, "3. 第一组第三题……", [100, 260, 460, 330]),
            block(4, "练习二", [100, 360, 460, 390]),
            block(5, "1. 第二组第一题……", [100, 420, 460, 490]),
            block(6, "2. 第二组第二题……", [100, 500, 460, 570]),
            block(7, "3. 第二组第三题……", [100, 580, 460, 650]),
        ]
        result = segment.segment(PAGES, blocks)
        self.assertEqual([item["number"] for item in result["questions"]], [1, 2, 3, 1, 2, 3])
        self.assertEqual(result["missing"], [])

    def test_a_stray_repeated_number_does_not_split_the_run(self):
        blocks = [
            block(0, "17. 第十七题……", [100, 60, 460, 130]),
            block(1, "2. 这是上一题的小问丢失括号", [100, 180, 460, 230]),
            block(2, "18. 第十八题……", [100, 240, 460, 310]),
        ]
        _layout, starts = segment.analyse(PAGES, blocks)
        self.assertEqual([start.number for start in starts], [17, 18])
