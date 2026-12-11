"""Layout-plan parser and located-start merge (no database, no model)."""

from __future__ import annotations

from types import SimpleNamespace

from django.test import SimpleTestCase

from . import pipeline, readers, segment

PAGES = [{"page_idx": 0, "width": 1000.0, "height": 1000.0}]


def block(seq: int, text: str, bbox: list[float]) -> dict:
    return {"seq": seq, "type": "text", "page_idx": 0, "bbox": bbox, "text": text}


class LayoutPlanParserTests(SimpleTestCase):
    def test_parser_accepts_fenced_json_and_drops_invalid_rows(self):
        raw = """```json
        [
          {"col": 1, "section": "一、填空", "number": 1, "y": 200},
          {"col": 2, "section": "二、选择", "number": 1, "y": 210},
          {"col": 2, "section": "二、选择", "number": 2, "y": 350},
          {"col": 9, "number": 3, "y": 400},
          {"col": 1, "number": 0, "y": 500},
          {"col": 1, "number": 4, "y": 1200}
        ]
        ```"""
        items = readers.parse_cut_layout(raw)
        self.assertEqual([(item["col"], item["number"]) for item in items], [(1, 1), (2, 1), (2, 2)])

    def test_same_printed_number_in_different_sections_is_kept(self):
        raw = '[{"col":1,"number":1,"y":100},{"col":1,"number":1,"y":600},{"col":1,"number":2,"y":700}]'
        self.assertEqual([item["number"] for item in readers.parse_cut_layout(raw)], [1, 1, 2])

    def test_garbage_returns_empty(self):
        self.assertEqual(readers.parse_cut_layout("没有 JSON"), [])
        self.assertEqual(readers.parse_cut_layout("[{bad json}]"), [])


class LayoutPlanMergeTests(SimpleTestCase):
    def test_planner_start_is_snapped_and_added_when_mineru_missed_it(self):
        blocks = [
            block(0, "一、填空题", [100, 60, 500, 90]),
            block(1, "1. 第一题……", [100, 100, 500, 180]),
            block(2, "3. 第三题……", [100, 300, 500, 390]),
        ]
        layout, starts = segment.analyse(PAGES, blocks)
        paper = SimpleNamespace(
            pages=PAGES,
            processing_plan={
                "layout_plan": {"schema": 1, "pages": [{"page_idx": 0, "items": [{"col": 1, "number": 2, "y": 205}]}]}
            },
        )
        merged = pipeline._layout_plan_starts(
            paper, layout, starts, blocks, page_ids={0}, page_loader=lambda _page: None
        )
        self.assertEqual([start.number for start in merged], [1, 2, 3])
        self.assertEqual(merged[1].source, "layout_plan")
        self.assertLess(merged[0].y, merged[1].y)
        self.assertLess(merged[1].y, merged[2].y)

    def test_planner_splits_a_block_that_also_holds_the_next_question(self):
        # Q7's text ends at y≈355, but MinerU's block spans the figure and Q8's
        # line down to 405.  The planner says Q8's number is at 402; it must
        # not be treated as a duplicate of Q9 at 410.
        blocks = [block(0, "7. 第一题……", [100, 300, 900, 405]), block(1, "9. 第三题……", [100, 410, 900, 480])]
        layout, starts = segment.analyse(PAGES, blocks)
        paper = SimpleNamespace(
            pages=PAGES,
            processing_plan={
                "layout_plan": {"schema": 1, "pages": [{"page_idx": 0, "items": [{"col": 1, "number": 8, "y": 402}]}]}
            },
        )
        merged = pipeline._layout_plan_starts(
            paper, layout, starts, blocks, page_ids={0}, page_loader=lambda _page: None
        )
        self.assertEqual(
            [(start.number, start.source) for start in merged], [(7, "mineru"), (8, "layout_plan"), (9, "mineru")]
        )
        q8 = merged[1]
        self.assertLess(q8.y, 370)
        self.assertEqual(q8.pad, 4.0)
        desired = segment.build_questions(layout, merged, blocks)
        self.assertEqual([item["number"] for item in desired], [7, 8, 9])
        self.assertLess(desired[0]["regions"][0]["bbox"][3], q8.y + 1)

    def test_planner_does_not_duplicate_an_existing_start(self):
        blocks = [block(0, "一、填空题", [100, 60, 500, 90]), block(1, "1. 第一题……", [100, 100, 500, 180])]
        layout, starts = segment.analyse(PAGES, blocks)
        paper = SimpleNamespace(
            pages=PAGES,
            processing_plan={
                "layout_plan": {"schema": 1, "pages": [{"page_idx": 0, "items": [{"col": 1, "number": 1, "y": 105}]}]}
            },
        )
        merged = pipeline._layout_plan_starts(
            paper, layout, starts, blocks, page_ids={0}, page_loader=lambda _page: None
        )
        self.assertEqual([(start.number, start.source) for start in merged], [(1, "mineru")])

    def test_planner_does_not_split_a_block_mineru_already_divided(self):
        # One block holds both questions; MinerU already created a start for 2.
        # A planner row that lands in the lower part of the block is a
        # duplicate, not a new question, and must not add Q2 again.
        blocks = [block(0, "1. 第一题……\n2. 第二题……", [100, 300, 900, 500])]
        layout, starts = segment.analyse(PAGES, blocks)
        self.assertEqual([start.number for start in starts], [1, 2])
        paper = SimpleNamespace(
            pages=PAGES,
            processing_plan={
                "layout_plan": {"schema": 1, "pages": [{"page_idx": 0, "items": [{"col": 1, "number": 2, "y": 460}]}]}
            },
        )
        merged = pipeline._layout_plan_starts(
            paper, layout, starts, blocks, page_ids={0}, page_loader=lambda _page: None
        )
        self.assertEqual([(start.number, start.source) for start in merged], [(1, "mineru"), (2, "mineru")])


class TallSharedBlockTests(SimpleTestCase):
    def test_wrapped_questions_in_one_tall_block_get_their_own_slices(self):
        text = "1. " + "甲" * 70 + "\n2. " + "乙" * 70 + "\n3. " + "丙" * 40
        blocks = [block(0, text, [100, 780, 900, 911])]
        layout, starts = segment.analyse(PAGES, blocks)
        self.assertEqual([start.number for start in starts], [1, 2, 3])
        self.assertGreater(starts[1].y - starts[0].y, 35)
        self.assertGreater(starts[2].y - starts[1].y, 35)
        self.assertEqual(starts[1].pad, 4.0)
        items = segment.build_questions(layout, starts, blocks)
        for item in items:
            height = item["regions"][0]["bbox"][3] - item["regions"][0]["bbox"][1]
            self.assertGreater(height, 30)


class SplitItemTextTests(SimpleTestCase):
    def test_a_shared_mineru_block_is_split_between_its_items(self):
        text = (
            "1. 果果的爸爸 1 号去北京出差，连续出差了两个月正好是 62 天。\n"
            "2. 一个长为 10 厘米的长方形正好可以剪成 5 个完全一样的小正方形。\n"
            "3. 一根 44 厘米长的铁丝正好围成一个长 14 厘米的长方形。"
        )
        blocks = [block(0, text, [100, 780, 500, 911])]
        items = [
            {"number": 1, "start": {"page": 0, "y": 780.0}, "regions": [{"page_idx": 0, "bbox": [0, 780, 500, 802]}]},
            {"number": 2, "start": {"page": 0, "y": 804.0}, "regions": [{"page_idx": 0, "bbox": [0, 804, 500, 826]}]},
            {"number": 3, "start": {"page": 0, "y": 828.0}, "regions": [{"page_idx": 0, "bbox": [0, 828, 500, 911]}]},
        ]
        texts = pipeline._mineru_item_texts(blocks, items)
        self.assertIn("果果的爸爸", texts[0])
        self.assertIn("一个长为", texts[1])
        self.assertIn("一根", texts[2])
        self.assertNotIn("果果", texts[1] + texts[2])


class SplitTextMatchingTests(SimpleTestCase):
    def test_content_beats_a_wrong_section_copied_onto_split_cards(self):
        blocks = [
            block(0, "一、填空题", [100, 50, 450, 80]),
            block(1, "1. 甲题：一个长方形……", [100, 100, 450, 200]),
            block(2, "二、选择题", [550, 50, 900, 80]),
            block(3, "1. 乙题：一个正方形……", [550, 100, 900, 200]),
        ]
        left = {"page_idx": 0, "bbox": [0, 90, 500, 200]}
        right = {"page_idx": 0, "bbox": [500, 90, 1000, 200]}
        items = [
            {"number": 1, "section": "一、填空题", "start": {"page": 0, "y": 100.0}, "regions": [left]},
            {"number": 1, "section": "二、选择题", "start": {"page": 0, "y": 100.0}, "regions": [right]},
        ]
        # Both cards were numbered 1 and the section field was copied from the
        # placeholder, so section/number alone points at the wrong item.
        cards = [
            SimpleNamespace(
                pk=1,
                number=1,
                section="二、选择题",
                stem="乙题：一个正方形……",
                read_a={"number_seen": 1},
                regions=[right],
            ),
            SimpleNamespace(
                pk=2,
                number=1,
                section="一、填空题",
                stem="甲题：一个长方形……",
                read_a={"number_seen": 1},
                regions=[left],
            ),
        ]
        pairs, quality = pipeline._match_split_items(cards, items, blocks)
        self.assertEqual(pairs, {1: 1, 2: 0})
        self.assertEqual(quality, "exact")

    def test_scrambled_sections_and_a_shared_block_still_pair_by_content(self):
        left_text = (
            "1. 一个长方形，长是 10 米，宽比长短 2 米，它的周长是多少米\n"
            "2. 2025 年 9 月 3 日上午 9 时，纪念中国人民抗日战争胜利 80 周年阅兵式在北京举行，"
            "此时钟面上时针和分针的夹角是多少度\n"
            "3. 用一个放大 6 倍的放大镜看 30 度的角，这个角的度数是多少"
        )
        right_text = (
            "1. 果果的爸爸 1 号去北京出差，连续出差了两个月正好是 62 天，爸爸的出差月份可能是几月和几月\n"
            "2. 一个长为 10 厘米的长方形正好可以剪成 5 个完全一样的小正方形，与原来长方形的周长相比增加了多少厘米\n"
            "3. 一根 44 厘米长的铁丝正好围成一个长 14 厘米的长方形，这个长方形的宽是多少厘米"
        )
        blocks = [
            block(0, "一、填空题", [0, 60, 500, 90]),
            block(1, left_text, [0, 100, 500, 240]),
            block(2, "二、填空题", [520, 60, 1000, 90]),
            block(3, right_text, [520, 100, 1000, 240]),
        ]
        items = [
            {
                "number": 1,
                "section": "一、填空题",
                "start": {"page": 0, "y": 100.0},
                "regions": [{"page_idx": 0, "bbox": [0, 100, 500, 120]}],
            },
            {
                "number": 2,
                "section": "一、填空题",
                "start": {"page": 0, "y": 140.0},
                "regions": [{"page_idx": 0, "bbox": [0, 140, 500, 160]}],
            },
            {
                "number": 3,
                "section": "一、填空题",
                "start": {"page": 0, "y": 180.0},
                "regions": [{"page_idx": 0, "bbox": [0, 180, 500, 240]}],
            },
            {
                "number": 1,
                "section": "二、填空题",
                "start": {"page": 0, "y": 100.0},
                "regions": [{"page_idx": 0, "bbox": [520, 100, 1000, 120]}],
            },
            {
                "number": 2,
                "section": "二、填空题",
                "start": {"page": 0, "y": 140.0},
                "regions": [{"page_idx": 0, "bbox": [520, 140, 1000, 160]}],
            },
            {
                "number": 3,
                "section": "二、填空题",
                "start": {"page": 0, "y": 180.0},
                "regions": [{"page_idx": 0, "bbox": [520, 180, 1000, 240]}],
            },
        ]

        def card(pk, number, section, stem):
            return SimpleNamespace(
                pk=pk,
                number=number,
                section=section,
                stem=stem,
                read_a={"number_seen": number},
                regions=[{"page_idx": 0, "bbox": [0, 0, 1000, 1000]}],
            )

        # The six readings are in the wrong section order and were saved with
        # the section of the placeholder they were split from, exactly what
        # happened on the two-column spread.  The seventh is a figure-only
        # question MinerU did not find at all.
        cards = [
            card(1, 1, "一、填空题", "果果的爸爸 1 号去北京出差，连续出差了两个月正好是 62 天。"),
            card(2, 2, "一、填空题", "一个长为 10 厘米的长方形正好可以剪成 5 个完全一样的小正方形。"),
            card(3, 3, "一、填空题", "一根 44 厘米长的铁丝正好围成一个长 14 厘米的长方形。"),
            card(4, 1, "二、填空题", "一个长方形，长是 10 米，宽比长短 2 米，它的周长是多少米。"),
            card(5, 2, "二、填空题", "2025 年 9 月 3 日上午 9 时，纪念中国人民抗日战争胜利 80 周年阅兵式在北京举行。"),
            card(6, 3, "二、填空题", "用一个放大 6 倍的放大镜看 30 度的角，这个角的度数是多少。"),
            card(7, 8, "二、填空题", "8. 图中有几条射线。"),
        ]
        pairs, quality = pipeline._match_split_items(cards, items, blocks)
        self.assertEqual(pairs, {1: 3, 2: 4, 3: 5, 4: 0, 5: 1, 6: 2})
        self.assertEqual(quality, "partial")
        self.assertNotIn(7, pairs)

    def test_planner_claims_the_missing_card_and_shortens_the_previous_range(self):
        card = SimpleNamespace(
            pk=18,
            number=8,
            section="二、细心填空",
            stem="8. 图中有几条射线。",
            read_a={"number_seen": 8},
            regions=[{"page_idx": 0, "bbox": [0, 0, 1000, 1000]}],
        )
        planner = [
            {
                "number": 8,
                "section": "二、细心填空",
                "start": {"page": 0, "col": 1, "y": 359.2},
                "regions": [{"page_idx": 0, "bbox": [528, 355, 914, 408]}],
            }
        ]
        self.assertEqual(pipeline._claim_planner_item(card, planner, set(), {}), 0)
        previous = {
            "number": 7,
            "section": "二、细心填空",
            "start": {"page": 0, "col": 1, "y": 301.0},
            "regions": [{"page_idx": 0, "bbox": [528, 292, 914, 408]}],
        }
        trimmed = pipeline._trim_item_before_planner(previous, planner)
        self.assertEqual(trimmed["regions"][0]["bbox"], [528, 292, 914, 357.2])
        self.assertEqual(previous["regions"][0]["bbox"], [528, 292, 914, 408])
