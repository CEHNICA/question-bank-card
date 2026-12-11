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
        self.assertEqual(merged[1].source, "located")
        self.assertLess(merged[0].y, merged[1].y)
        self.assertLess(merged[1].y, merged[2].y)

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
