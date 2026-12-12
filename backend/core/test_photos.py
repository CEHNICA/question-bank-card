"""照片卷：初步顺序、按题号排页序、拉正、扫描件效果、多图上传与调整页序（离线，不调用任何模型）。"""

from __future__ import annotations

import io
import json
import shutil
import tempfile
import uuid
import zipfile
from pathlib import Path
from types import SimpleNamespace
from unittest import mock

from django.test import Client, SimpleTestCase, TestCase, override_settings
from PIL import Image, ImageDraw, ImageStat

from . import account_pool, cuts, mineru, photos, pipeline, readers
from .models import Block, Paper, Question, QuestionGroup


def jpeg_bytes(image: Image.Image) -> bytes:
    buffer = io.BytesIO()
    image.save(buffer, format="JPEG", quality=92)
    return buffer.getvalue()


def marked_page(bars: int, size=(1400, 1000)) -> Image.Image:
    """白纸上画 bars 条黑杠：用来认出合成 PDF 里的每一页是哪张照片。"""
    image = Image.new("RGB", size, "white")
    draw = ImageDraw.Draw(image)
    for index in range(bars):
        draw.rectangle((100, 100 + index * 120, 1300, 160 + index * 120), fill="black")
    return image


def dark_bars(page: Image.Image) -> int:
    """数页面左侧一列里有几段黑杠。"""
    column = page.convert("L").resize((50, 200)).crop((10, 0, 11, 200))
    values = list(column.getdata())
    return sum(1 for a, b in zip([255] + values, values) if a >= 128 > b)


def text_page() -> Image.Image:
    image = Image.new("RGB", (1200, 1700), "white")
    draw = ImageDraw.Draw(image)
    for row in range(22):
        draw.rectangle((120, 120 + row * 65, 1080, 140 + row * 65), fill=(20, 20, 20))
    return image


def on_desk(page: Image.Image, quad, size=(1800, 2400)) -> Image.Image:
    """把纸按 quad（左上、右上、右下、左下）斜着放到深色桌面上。"""
    w, h = page.size
    rows, values = [], []
    for (x, y), (u, v) in zip(quad, [(0, 0), (w, 0), (w, h), (0, h)]):
        rows += [[x, y, 1, 0, 0, 0, -x * u, -y * u], [0, 0, 0, x, y, 1, -x * v, -y * v]]
        values += [u, v]
    coefficients = photos._solve(rows, values)
    warped = page.transform(size, Image.Transform.PERSPECTIVE, coefficients, Image.Resampling.BICUBIC)
    mask = Image.new("L", page.size, 255).transform(size, Image.Transform.PERSPECTIVE, coefficients)
    desk = Image.new("RGB", size, (110, 80, 55))
    desk.paste(warped, (0, 0), mask)
    return desk


class OrderingTests(SimpleTestCase):
    def test_initial_order_prefers_capture_time_then_filename(self):
        files = [{"name": "b.jpg", "taken": "2025:10:28 07:02:00"}, {"name": "a.jpg", "taken": "2025:10:28 07:01:00"}]
        self.assertEqual(photos.initial_order(files), ([1, 0], "拍摄时间"))
        files = [{"name": "IMG_10.jpg", "taken": ""}, {"name": "IMG_9.jpg", "taken": ""}]
        self.assertEqual(photos.initial_order(files), ([1, 0], "文件名"))
        files = [{"name": "第二页.jpg", "taken": ""}, {"name": "首页.jpg", "taken": ""}]
        self.assertEqual(photos.initial_order(files), ([0, 1], "选择顺序"))

    def test_arrange_by_question_numbers(self):
        ranges = {0: (14, 20), 1: (1, 13), 2: (21, 25)}
        self.assertEqual(photos.arrange(ranges, [0, 1, 2]), ([1, 0, 2], ""))

    def test_page_without_numbers_stays_after_its_neighbour_and_asks(self):
        # 初步顺序：第 0 页（1–10 题）、第 2 页（无题号，长解答题的后半截）、第 1 页（11–15 题）
        ranges = {0: (11, 15), 1: (1, 10), 2: None}
        order, check = photos.arrange(ranges, [1, 2, 0])
        self.assertEqual(order, [1, 2, 0])
        self.assertIn("没找到题号", check)

    def test_repeated_numbers_keep_initial_order_and_ask(self):
        ranges = {0: (1, 12), 1: (1, 10)}
        order, check = photos.arrange(ranges, [0, 1])
        self.assertEqual(order, [0, 1])
        self.assertIn("重复", check)

    def test_page_ranges_read_each_page_on_its_own(self):
        blocks = [
            {"seq": 0, "type": "text", "page_idx": 0, "bbox": [60, 100, 900, 140], "text": "14. 如图，已知 AB=CD"},
            {"seq": 1, "type": "text", "page_idx": 0, "bbox": [60, 400, 900, 440], "text": "15. 已知函数 f(x)"},
            {"seq": 2, "type": "text", "page_idx": 1, "bbox": [60, 100, 900, 140], "text": "一、选择题"},
            {"seq": 3, "type": "text", "page_idx": 1, "bbox": [60, 200, 900, 240], "text": "1. 下列各数中"},
            {"seq": 4, "type": "text", "page_idx": 1, "bbox": [60, 500, 900, 540], "text": "2. 如图，在三角形中"},
            {"seq": 5, "type": "text", "page_idx": 2, "bbox": [60, 100, 900, 140], "text": "(2) 求证：四边形是菱形"},
        ]
        pages = [{"page_idx": i, "width": 595, "height": 842} for i in range(3)]
        self.assertEqual(photos.page_ranges(pages, blocks), {0: (14, 15), 1: (1, 2), 2: None})


def mineru_split_blocks() -> list[dict]:
    return [
        {
            "seq": 0,
            "type": "text",
            "page_idx": 0,
            "bbox": [60, 60, 850, 120],
            "text": "1. 已知函数 f(x)=x^2，求最小值。",
        },
        {"seq": 1, "type": "text", "page_idx": 0, "bbox": [60, 140, 850, 200], "text": "（1）求 f(1)；（2）求最大值。"},
        {
            "seq": 2,
            "type": "text",
            "page_idx": 0,
            "bbox": [60, 260, 850, 320],
            "text": "2. 如图，在三角形 ABC 中，求角 A。",
        },
        {"seq": 3, "type": "text", "page_idx": 0, "bbox": [60, 340, 850, 400], "text": "（1）求边 BC；（2）求面积。"},
    ]


def model_reading(number: int, stem: str, **extra) -> dict:
    reading = {
        "stem": stem,
        "options": {},
        "type": "free_response",
        "content_kind": "exercise",
        "unreadable": False,
        "figures": {},
        "missing_figure": False,
        "number_seen": number,
        "figure_descriptions": [],
        "unclear": False,
        "engine": "MiniMax",
        "raw": stem,
    }
    reading.update(extra)
    return reading


class MultiQuestionParsingTests(SimpleTestCase):
    def test_using_engine_overrides_the_primary_reader(self):
        engine = readers.Engine("minimax", "MiniMax-M3")
        with mock.patch.object(readers, "primary_readiness", return_value={"engine": None}):
            self.assertIsNone(readers.primary_engine())
            with readers.using_engine(engine):
                self.assertIs(readers.primary_engine(), engine)
            self.assertIsNone(readers.primary_engine())

    def test_trusted_spread_cuts_keep_per_page_boxes(self):
        image = Image.new("RGB", (1200, 800), "white")
        panels = pipeline._read_panels_trusted(image, image, (520.0, 470.0))
        self.assertEqual(len(panels), 2)
        left = panels[0]["bbox"]["bbox"]
        right = panels[1]["bbox"]["bbox"]
        self.assertEqual(left[:2], [0.0, 0.0])
        self.assertEqual(left[2], 495.0)
        self.assertEqual(right[0], 495.0)
        self.assertEqual(right[2], 1000.0)

    def test_trusted_spread_cuts_reject_wild_answers(self):
        image = Image.new("RGB", (1200, 800), "white")
        self.assertEqual(pipeline._read_panels_trusted(image, image, (900.0, 100.0)), [])
        self.assertEqual(pipeline._read_panels_trusted(image, image, (520.0, 520.0)), [])

    def test_figure_cue_without_a_crop_adds_a_review_flag(self):
        source = SimpleNamespace(figure_candidates=[], regions=[])
        fields = pipeline._split_reading_fields(source, model_reading(1, "图中有（　　）条射线。"))
        self.assertIn(pipeline.FLAG_FIGURE_CUE_MISSING, fields["flags"])
        plain = pipeline._split_reading_fields(source, model_reading(1, "计算 $2+2$。"))
        self.assertNotIn(pipeline.FLAG_FIGURE_CUE_MISSING, plain["flags"])

    def test_multi_prompt_limits_options_to_printed_letters(self):
        prompt = readers.multi_transcribe_prompt(1, True)
        self.assertIn("【选项数】", prompt)
        self.assertIn("只写真正存在的选项", prompt)
        self.assertIn("【D】…（原卷有 D 才写这一行）", prompt)

    def test_multi_prompt_keeps_the_first_question_under_a_section_heading(self):
        prompt = readers.multi_transcribe_prompt(1, True)
        self.assertIn("页面最上面、紧挨着大题标题的那道题也是完整题目", prompt)

    def test_content_blocks_without_headings_are_not_collapsed_into_one_card(self):
        raw = """【内容类型】练习题
【题号】无
【题型】填空题
【选项数】3
【题干】
一个长方形，长是 10m，宽比长短 2m，它的周长是（　　）m。
【A】24
【B】44
【C】36
【配图】无

【内容类型】练习题
【题号】2
【题型】单选题
【选项数】3
【题干】
此时钟面上时针和分针的夹角是（　　）。
【A】锐角
【B】直角
【C】平角
【配图】无

【内容类型】练习题
【题号】3
【题型】单选题
【选项数】3
【题干】
这个角的度数是（　　）。
【A】180°
【B】30°
【C】5°
【配图】无"""
        readings = readers.parse_multi_readings(raw, 1)
        self.assertEqual(len(readings), 3)
        self.assertEqual([reading["number_seen"] for reading in readings], [1, 2, 3])
        self.assertIn("长方形", readings[0]["stem"])
        self.assertIn("夹角", readings[1]["stem"])

    def test_parser_splits_independent_headers_but_keeps_subquestions(self):
        raw = """==== 第1题 ====
【内容类型】练习题
【题号】1
【题型】解答题
【题干】
已知函数 $f(x)=x^2$。
（1）求最小值；
（2）求最大值。
==== 第2题 ====
【内容类型】练习题
【题号】2
【题型】填空题
【题干】
若 $a+b=3$，则 $a-b=$ ____。"""
        readings = readers.parse_multi_readings(raw, 1)
        self.assertEqual([reading["number_seen"] for reading in readings], [1, 2])
        self.assertIn("（1）", readings[0]["stem"])
        self.assertIn("（2）", readings[0]["stem"])
        self.assertEqual(readings[1]["stem"], "若 $a+b=3$，则 $a-b=$ ____。")

    def test_parser_without_headers_reads_one_question(self):
        raw = """【内容类型】练习题
【题号】7
【题型】填空题
【题干】
若 $x=2$，则 $x^2=$ ____。"""
        readings = readers.parse_multi_readings(raw, 7)
        self.assertEqual(len(readings), 1)
        self.assertEqual(readings[0]["number_seen"], 7)

    def test_parser_rejects_a_block_without_a_stem(self):
        raw = """==== 第1题 ====
【内容类型】练习题
【题干】

==== 第2题 ====
【内容类型】练习题
【题干】
第二题正文"""
        with self.assertRaises(ValueError):
            readers.parse_multi_readings(raw, 1)

    def test_matching_uses_printed_numbers_then_reading_order(self):
        cards = [SimpleNamespace(pk=1, number=1, stem="第一道题"), SimpleNamespace(pk=2, number=2, stem="第二道题")]
        numbered = [
            {"number": 1, "regions": [{"page_idx": 0, "bbox": [0, 0, 500, 200]}]},
            {"number": 2, "regions": [{"page_idx": 0, "bbox": [0, 200, 500, 400]}]},
        ]
        self.assertEqual(pipeline._match_split_items(cards, numbered, []), ({1: 0, 2: 1}, "exact"))
        reversed_items = [numbered[1], numbered[0]]
        self.assertEqual(pipeline._match_split_items(cards, reversed_items, []), ({1: 1, 2: 0}, "exact"))
        unnumbered = [
            {"number": 5, "regions": [{"page_idx": 0, "bbox": [0, 0, 500, 200]}]},
            {"number": 6, "regions": [{"page_idx": 0, "bbox": [0, 200, 500, 400]}]},
        ]
        self.assertEqual(pipeline._match_split_items(cards, unnumbered, []), ({1: 0, 2: 1}, "order"))

    def test_visual_fallback_splits_stacked_question_cards(self):
        import tempfile

        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "cards.png"
            image = Image.new("RGB", (600, 400), "white")
            draw = ImageDraw.Draw(image)
            draw.rectangle((20, 20, 580, 180), fill=(245, 245, 245))
            draw.rectangle((20, 220, 580, 380), fill=(245, 245, 245))
            draw.rectangle((40, 40, 560, 52), fill=(20, 20, 20))
            draw.rectangle((40, 60, 520, 72), fill=(20, 20, 20))
            draw.rectangle((40, 240, 560, 252), fill=(20, 20, 20))
            draw.rectangle((40, 260, 520, 272), fill=(20, 20, 20))
            image.save(path)
            paper = Paper(kind="image", source_path=str(path), render_path="", pages=[])
            regions = pipeline._visual_split_regions(paper, 2)
        self.assertEqual(len(regions), 2)
        self.assertEqual(regions[0]["bbox"][0], 0.0)
        self.assertEqual(regions[0]["bbox"][2], 1000.0)
        self.assertAlmostEqual(regions[0]["bbox"][3], 500.0, delta=30)
        self.assertAlmostEqual(regions[1]["bbox"][1], 500.0, delta=30)

    def test_visual_fallback_splits_two_columns(self):
        import tempfile

        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "columns.png"
            image = Image.new("RGB", (600, 400), "white")
            draw = ImageDraw.Draw(image)
            draw.rectangle((20, 20, 280, 380), fill=(245, 245, 245))
            draw.rectangle((320, 20, 580, 380), fill=(245, 245, 245))
            draw.rectangle((40, 40, 260, 52), fill=(20, 20, 20))
            draw.rectangle((40, 60, 240, 72), fill=(20, 20, 20))
            draw.rectangle((340, 40, 560, 52), fill=(20, 20, 20))
            draw.rectangle((340, 60, 540, 72), fill=(20, 20, 20))
            image.save(path)
            paper = Paper(kind="image", source_path=str(path), render_path="", pages=[])
            regions = pipeline._visual_split_regions(paper, 2)
        self.assertEqual(len(regions), 2)
        self.assertAlmostEqual(regions[0]["bbox"][2], 500.0, delta=30)
        self.assertAlmostEqual(regions[1]["bbox"][0], 500.0, delta=30)

    def test_panel_split_finds_a3_gutter(self):
        image = Image.new("RGB", (1200, 850), "white")
        draw = ImageDraw.Draw(image)
        draw.rectangle((80, 80, 520, 770), fill=(30, 30, 30))
        draw.rectangle((680, 80, 1120, 770), fill=(30, 30, 30))
        boxes = pipeline._panel_boxes_from_image(image)
        self.assertEqual(len(boxes), 2)
        self.assertGreater(boxes[0][2], 680)
        self.assertLess(boxes[1][0], 520)
        self.assertLess(boxes[1][0], boxes[0][2], "两块要有一点重叠，切边才不会切到字")
        self.assertEqual(boxes[0][0], 0)
        self.assertEqual(boxes[1][2], 1200)

    def test_panel_hint_uses_two_overlapping_cuts(self):
        image = Image.new("RGB", (1200, 850), "white")
        draw = ImageDraw.Draw(image)
        draw.rectangle((80, 80, 520, 770), fill=(30, 30, 30))
        draw.rectangle((680, 80, 1120, 770), fill=(30, 30, 30))
        boxes = pipeline._panel_boxes_from_image(image, 500)
        self.assertEqual(len(boxes), 2)
        self.assertGreater(boxes[0][2], 680)
        self.assertLess(boxes[1][0], 520)
        self.assertLess(boxes[1][0], boxes[0][2])

    def test_panel_split_rejects_a_footer_only_right_strip(self):
        image = Image.new("RGB", (1000, 500), "white")
        draw = ImageDraw.Draw(image)
        draw.rectangle((0, 0, 450, 500), fill=(30, 30, 30))
        draw.rectangle((550, 450, 1000, 470), fill=(30, 30, 30))
        self.assertEqual(pipeline._panel_boxes_from_image(image), [])
        self.assertEqual(pipeline._panel_boxes_from_image(image, (550.0, 450.0)), [])

    def test_panel_fragment_is_dropped_or_falls_back(self):
        panels = [
            {"image": "data:left", "bbox": {"page_idx": 0, "bbox": [0.0, 0.0, 500.0, 1000.0]}},
            {"image": "data:right", "bbox": {"page_idx": 0, "bbox": [500.0, 0.0, 1000.0, 1000.0]}},
        ]

        def fragment_only(_engine, image, **_kwargs):
            if image == "data:left":
                return [model_reading(1, "第一道完整题，求三角形的最小值。")]
            return [model_reading(0, "=2BD，当 $\\dfrac{AC}{AB}$ 取得最小值时，查看解析")]

        with mock.patch.object(pipeline.readers, "read_multi_question", side_effect=fragment_only):
            with self.assertRaises(pipeline.readers.ReaderError):
                pipeline._read_multi_panels(object(), panels, "unknown", 1)

        def mixed(_engine, image, **_kwargs):
            if image == "data:left":
                return [model_reading(1, "第一道完整题，求三角形的最小值。")]
            return [
                model_reading(0, "=2BD，当 $\\dfrac{AC}{AB}$ 取得最小值时，查看解析"),
                model_reading(2, "第二道完整题，求函数的值。"),
            ]

        with mock.patch.object(pipeline.readers, "read_multi_question", side_effect=mixed):
            readings = pipeline._read_multi_panels(object(), panels, "unknown", 1)
        self.assertEqual(
            [reading["stem"] for reading in readings],
            ["第一道完整题，求三角形的最小值。", "第二道完整题，求函数的值。"],
        )

    def test_panel_split_rejects_off_center_unbalanced_gutter(self):
        image = Image.new("RGB", (1000, 500), "white")
        draw = ImageDraw.Draw(image)
        draw.rectangle((0, 0, 635, 500), fill=(30, 30, 30))
        draw.rectangle((655, 0, 1000, 500), fill=(30, 30, 30))
        self.assertEqual(pipeline._panel_boxes_from_image(image), [])
        self.assertEqual(pipeline._panel_boxes_from_image(image, (650.0, 640.0)), [])

    def test_panel_hint_on_a_text_column_is_rejected(self):
        image = Image.new("RGB", (1200, 850), "white")
        ImageDraw.Draw(image).rectangle((80, 80, 1120, 770), fill=(30, 30, 30))
        self.assertEqual(pipeline._panel_boxes_from_image(image, 500), [])

    def test_spread_cuts_reader_parses_two_numbers(self):
        engine = readers.Engine("minimax", "MiniMax-Text-01")
        cases = (
            ("530,470", (530.0, 470.0)),
            ("左切=530，右切=470", (530.0, 470.0)),
            ("0,0", None),
            ("不是双页", None),
            ("530", None),
            ("470,530", None),
        )
        for answer, expected in cases:
            with mock.patch.object(readers, "chat", return_value=answer):
                self.assertEqual(readers.locate_spread_cuts(engine, "data:image/jpeg;base64,x"), expected)

    def test_two_model_cuts_snap_to_the_gutter(self):
        image = Image.new("RGB", (1200, 850), "white")
        draw = ImageDraw.Draw(image)
        draw.rectangle((80, 80, 520, 770), fill=(30, 30, 30))
        draw.rectangle((680, 80, 1120, 770), fill=(30, 30, 30))
        boxes = pipeline._panel_boxes_from_image(image, (530.0, 470.0))
        self.assertEqual(len(boxes), 2)
        self.assertGreater(boxes[0][2], 680)
        self.assertLess(boxes[1][0], 520)
        self.assertLess(boxes[1][0], boxes[0][2])

    def test_panel_hint_rejects_a_question_crossing_the_fold(self):
        crossing = [{"page_idx": 0, "bbox": [100, 100, 900, 160], "text": "跨栏题"}]
        self.assertFalse(pipeline._panel_hint_is_safe(crossing, 500))
        left_only = [{"page_idx": 0, "bbox": [100, 100, 450, 160], "text": "左栏题"}]
        self.assertTrue(pipeline._panel_hint_is_safe(left_only, 500))

    def test_column_ink_is_the_vertical_twin_of_row_ink(self):
        image = Image.new("RGB", (200, 100), "white")
        ImageDraw.Draw(image).rectangle((50, 0, 60, 100), fill="black")
        shares = [share for _x, share in cuts.column_ink(image, 0, 1000, 0, 1000)]
        self.assertTrue(any(share > 0.9 for share in shares))
        self.assertTrue(any(share == 0 for share in shares))

    def test_panel_split_skips_portrait_and_single_column(self):
        portrait = Image.new("RGB", (600, 850), "white")
        ImageDraw.Draw(portrait).rectangle((80, 80, 520, 770), fill=(30, 30, 30))
        self.assertEqual(pipeline._panel_boxes_from_image(portrait), [])

        one_column = Image.new("RGB", (1200, 850), "white")
        ImageDraw.Draw(one_column).rectangle((80, 80, 1120, 770), fill=(30, 30, 30))
        self.assertEqual(pipeline._panel_boxes_from_image(one_column), [])

    def test_panel_reads_are_merged_in_left_right_order(self):
        panels = [
            {"image": "data:left", "bbox": {"page_idx": 0, "bbox": [0.0, 0.0, 500.0, 1000.0]}},
            {"image": "data:right", "bbox": {"page_idx": 0, "bbox": [500.0, 0.0, 1000.0, 1000.0]}},
        ]

        def fake(_engine, image, **_kwargs):
            return [model_reading(1 if image == "data:left" else 2, "左半题" if image == "data:left" else "右半题")]

        with mock.patch.object(pipeline.readers, "read_multi_question", side_effect=fake) as multi:
            readings = pipeline._read_multi_panels(object(), panels, "unknown", 1)
        self.assertEqual([reading["stem"] for reading in readings], ["左半题", "右半题"])
        self.assertEqual([reading["panel_bbox"]["bbox"][0] for reading in readings], [0.0, 500.0])
        self.assertEqual(multi.call_count, 2)

        def half_unreadable(_engine, image, **_kwargs):
            return [model_reading(1, "左半题" if image == "data:left" else "无法识别", unreadable=image != "data:left")]

        with mock.patch.object(pipeline.readers, "read_multi_question", side_effect=half_unreadable):
            with self.assertRaises(pipeline.readers.ReaderError):
                pipeline._read_multi_panels(object(), panels, "unknown", 1)

    def test_read_multi_question_uses_one_call_for_all_blocks(self):
        raw = """==== 第1题 ====
【内容类型】练习题
【题号】1
【题型】解答题
【题干】
第一题正文
==== 第2题 ====
【内容类型】练习题
【题号】2
【题型】填空题
【题干】
第二题正文"""
        engine = readers.Engine("minimax", "MiniMax-Text-01")
        with (
            mock.patch.object(readers, "chat", return_value=raw) as chat,
            mock.patch.object(readers, "answered_by", return_value=engine),
        ):
            readings = readers.read_multi_question(engine, "data:image/jpeg;base64,x", True)
        self.assertEqual([reading["number_seen"] for reading in readings], [1, 2])
        self.assertEqual([reading["stem"] for reading in readings], ["第一题正文", "第二题正文"])
        self.assertEqual(chat.call_count, 1)
        self.assertTrue(all(reading["engine"] == engine.label for reading in readings))


class ImageTests(SimpleTestCase):
    def test_tilted_sheet_on_desk_is_found_and_straightened(self):
        quad = [(300, 380), (1480, 300), (1600, 2050), (220, 2120)]
        photo = on_desk(text_page(), quad)
        found = photos.find_page_quad(photo)
        self.assertIsNotNone(found)
        for (x, y), (fx, fy) in zip(quad, found):
            self.assertLess(abs(x - fx), 60)
            self.assertLess(abs(y - fy), 60)
        flat = photos.straighten(photo, found)
        self.assertAlmostEqual(flat.height / flat.width, 2**0.5, places=2)  # 试卷纸按 √2 还原
        corner = flat.convert("L").crop((0, 0, flat.width // 12, flat.height // 12))
        self.assertGreater(ImageStat.Stat(corner).mean[0], 200)  # 角上是纸，不是桌面

    def test_not_straightened_when_sheet_fills_frame_or_is_cut_off(self):
        self.assertIsNone(photos.find_page_quad(text_page()))
        cut = on_desk(text_page(), [(200, -200), (1600, -150), (1650, 2100), (150, 2150)])
        self.assertIsNone(photos.find_page_quad(cut))

    def test_not_straightened_on_dark_vignette_or_low_contrast_ui_screenshot(self):
        # 深青绿视频截图中心略亮、四周略暗：不能误当成桌面上的白纸裁切拉正
        dark_slide = Image.new("RGB", (660, 780), (22, 68, 66))
        ImageDraw.Draw(dark_slide).rectangle((140, 90, 520, 690), fill=(35, 112, 108))
        self.assertIsNone(photos.find_page_quad(dark_slide))

        # 白卡片嵌在浅灰软件界面里：亮暗对比弱，也不应误触发透视裁切
        light_ui = Image.new("RGB", (800, 1000), (235, 237, 240))
        ImageDraw.Draw(light_ui).rectangle((60, 80, 740, 920), fill=(255, 255, 255))
        self.assertIsNone(photos.find_page_quad(light_ui))

    def test_enhance_brightens_dark_uneven_paper_and_keeps_text(self):
        page = text_page().convert("L")
        shade = Image.linear_gradient("L").resize(page.size).point(lambda v: 90 + v // 3)  # 发暗且一边更暗
        dark = Image.composite(page, Image.new("L", page.size, 0), shade)
        clean = photos.enhance(dark)
        paper = clean.crop((20, 20, 100, 1650))  # 左边空白处（原来很暗）
        text = clean.crop((300, 125, 900, 135))  # 一行"字"
        self.assertGreater(ImageStat.Stat(paper).mean[0], 240)
        self.assertLess(ImageStat.Stat(text).mean[0], 60)

    def test_transparent_png_screenshot_composites_onto_white_and_small_crop_skips_enhance(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "clip.png"
            shot = Image.new("RGBA", (240, 120), (0, 0, 0, 0))
            draw = ImageDraw.Draw(shot)
            draw.line((30, 60, 210, 60), fill=(0, 0, 0, 255), width=1)
            shot.save(path, format="PNG")
            loaded = photos.load_photo(path)
            self.assertEqual(loaded.getpixel((5, 5)), (255, 255, 255))
            processed, straightened = photos.process_photo(path, clean=True)
            self.assertFalse(straightened)
            self.assertEqual(processed.getpixel((5, 5)), (255, 255, 255))
            self.assertLess(processed.getpixel((100, 60))[0], 30)


def mineru_zip(path: Path, blocks: list[dict]) -> None:
    with zipfile.ZipFile(path, "w") as archive:
        archive.writestr("x_content_list.json", json.dumps(blocks, ensure_ascii=False))


class PhotoPaperTests(TestCase):
    def setUp(self):
        self.temp = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.temp, ignore_errors=True)
        override = override_settings(DATA_ROOT=self.temp)
        override.enable()
        self.addCleanup(override.disable)
        env = mock.patch.dict("os.environ", {"MINERU_TOKEN": "t", "MINIMAX_API_KEY": "k"})
        env.start()
        self.addCleanup(env.stop)
        offline = mock.patch.object(readers, "_post", side_effect=readers.ReaderUnavailable("offline test"))
        offline.start()
        self.addCleanup(offline.stop)
        # A failed offline probe marks the provider as resting for minutes.
        # That is process-global state; leaving it behind makes the next test
        # see "offline test" before it ever reaches its own mock.
        self.addCleanup(readers._REST_ERRORS.clear)
        self.addCleanup(account_pool.reset_account_pools)
        self.client = Client()

    def upload(self, files: dict[str, bytes], **extra):
        uploads = []
        for name, data in files.items():
            item = io.BytesIO(data)
            item.name = name
            uploads.append(item)
        return self.client.post("/api/papers", {"file": uploads, **extra}, HTTP_X_QB_REQUEST="1")

    def test_several_photos_become_one_paper(self):
        response = self.upload({"IMG_2.jpg": jpeg_bytes(marked_page(2)), "IMG_1.jpg": jpeg_bytes(marked_page(1))})
        self.assertEqual(response.status_code, 201, response.content)
        paper = Paper.objects.get()
        self.assertEqual(paper.kind, "image")
        self.assertEqual(paper.filename, "IMG_2 等 2 张照片")
        self.assertEqual([f["name"] for f in paper.photos["files"]], ["IMG_2.jpg", "IMG_1.jpg"])
        self.assertEqual(paper.photos["order"], [1, 0])  # 文件名粗排
        self.assertTrue(paper.photos["enhance"])
        self.assertEqual(response.json()["paper"]["photos"]["names"], ["IMG_1.jpg", "IMG_2.jpg"])
        # 同一组照片换个顺序再传：认出是同一份卷
        again = self.upload({"IMG_1.jpg": jpeg_bytes(marked_page(1)), "IMG_2.jpg": jpeg_bytes(marked_page(2))})
        self.assertTrue(again.json().get("duplicate"))
        # 不做扫描件效果：算另一份卷
        plain = self.upload(
            {"IMG_1.jpg": jpeg_bytes(marked_page(1)), "IMG_2.jpg": jpeg_bytes(marked_page(2))}, enhance="0"
        )
        self.assertEqual(plain.status_code, 201)
        self.assertFalse(Paper.objects.get(pk=plain.json()["paper"]["id"]).photos["enhance"])

    def test_archiving_photo_pages_does_not_license_a_second_task_for_the_same_photos(self):
        # 1.12.6：归档过的照片卷再传一次同样这组照片，不该多出一份同名任务。
        batch = {"IMG_1.jpg": jpeg_bytes(marked_page(1)), "IMG_2.jpg": jpeg_bytes(marked_page(2))}
        first = self.upload(batch)
        self.assertEqual(first.status_code, 201, first.content)
        archived = Paper.objects.get()
        archived.archived = True
        archived.save(update_fields=["archived", "updated_at"])
        again = self.upload(batch)
        self.assertTrue(again.json().get("duplicate"))
        self.assertTrue(again.json().get("archived"))
        self.assertEqual(Paper.objects.count(), 1)
        forced = self.upload(batch, force="1")
        self.assertEqual(forced.status_code, 201, forced.content)
        self.assertEqual(Paper.objects.count(), 2)
        self.assertNotEqual(
            Paper.objects.get(pk=forced.json()["paper"]["id"]).display_name,
            archived.display_name,
            "两份来源必须能在题库里分开",
        )

    def test_mixing_pdf_and_photos_or_bad_image_is_rejected(self):
        response = self.upload({"a.jpg": jpeg_bytes(marked_page(1)), "b.pdf": b"%PDF-1.4"})
        self.assertEqual(response.status_code, 400)
        response = self.upload({"a.jpg": b"not an image"})
        self.assertEqual(response.status_code, 400)
        self.assertFalse(Paper.objects.exists())

    def test_parse_orders_pages_by_question_numbers_then_manual_reorder(self):
        # 三张照片按文件名粗排成 A、B、C，但卷面题号说明正确顺序是 B（1–5）、C（6–9）、A（10–12）。
        pictures = {"A.jpg": marked_page(1), "B.jpg": marked_page(2), "C.jpg": marked_page(3)}
        response = self.upload(
            {name: jpeg_bytes(image) for name, image in pictures.items()}, enhance="0", parse_mode="mineru"
        )
        paper = Paper.objects.get(pk=response.json()["paper"]["id"])
        numbers = {"A.jpg": (10, 12), "B.jpg": (1, 5), "C.jpg": (6, 9)}
        blocks, seq = [], 0
        for page, index in enumerate(paper.photos["order"]):  # MinerU 看到的页序 = 粗排顺序
            low, high = numbers[paper.photos["files"][index]["name"]]
            for offset, number in enumerate(range(low, high + 1)):
                blocks.append(
                    {
                        "type": "text",
                        "page_idx": page,
                        "bbox": [60, 80 + offset * 150, 900, 110 + offset * 150],
                        "text": f"{number}. 已知函数 f(x) 的值",
                    }
                )
                seq += 1
        folder = self.temp / str(paper.id)
        mineru_zip(folder / "mineru_result.zip", blocks)
        pipeline.parse(paper)
        paper.refresh_from_db()
        names = [paper.photos["files"][i]["name"] for i in paper.photos["order"]]
        self.assertEqual(names, ["B.jpg", "C.jpg", "A.jpg"])
        self.assertEqual(paper.photos["check"], "")
        self.assertTrue(paper.notes == [] and paper.photos["notes"][0].startswith("页序：已按卷面题号排好"))
        shown = self.client.get(f"/api/papers/{paper.id}").json()["paper"]["photos"]
        self.assertEqual(shown["names"], ["B.jpg", "C.jpg", "A.jpg"])
        self.assertEqual(shown["ranges"], [[1, 5], [6, 9], [10, 12]])
        store = pipeline.PageStore(paper)
        self.assertEqual([dark_bars(store.load(p)) for p in range(3)], [2, 3, 1])  # PDF 也按新页序重拼
        first_page = {b.text[:2] for b in paper.blocks.filter(page_idx=0)}
        self.assertEqual(first_page, {"1.", "2.", "3.", "4.", "5."})

        # 人工把第 3 页调到最前：内容块、题卡范围、页面都跟着换
        paper.status = Paper.Status.READY
        paper.save()
        first_group = QuestionGroup.objects.create(
            paper=paper, title="前两页", sequence=0, page_start=1, page_end=2, metadata={"pages": [0, 1]}
        )
        second_group = QuestionGroup.objects.create(
            paper=paper, title="最后一页", sequence=1, page_start=3, page_end=3, metadata={"pages": [2]}
        )
        question = Question.objects.create(
            paper=paper,
            group=second_group,
            number=10,
            regions=[{"page_idx": 2, "bbox": [50, 50, 950, 500]}],
            regions_auto=[{"page_idx": 2, "bbox": [50, 50, 950, 500]}],
            state="green",
        )
        response = self.client.post(
            f"/api/papers/{paper.id}/page-order",
            data=json.dumps({"order": [2, 0, 1]}),
            content_type="application/json",
            HTTP_X_QB_REQUEST="1",
        )
        self.assertEqual(response.status_code, 200, response.content)
        paper.refresh_from_db()
        # This manual order restarts from 10–12 back to 1–5.  The new no-loss
        # safeguard therefore pauses before cards can overwrite one another.
        self.assertEqual(paper.status, Paper.Status.NEEDS_GROUPING)
        self.assertTrue(paper.photos["manual"])
        self.assertEqual([paper.photos["files"][i]["name"] for i in paper.photos["order"]], ["A.jpg", "B.jpg", "C.jpg"])
        question.refresh_from_db()
        self.assertEqual(question.regions[0]["page_idx"], 0)
        first_group.refresh_from_db()
        second_group.refresh_from_db()
        self.assertEqual(first_group.metadata["pages"], [1, 2])
        self.assertEqual((first_group.page_start, first_group.page_end), (2, 3))
        self.assertEqual(second_group.metadata["pages"], [0])
        self.assertEqual((second_group.page_start, second_group.page_end), (1, 1))
        self.assertEqual({b.text[:3] for b in paper.blocks.filter(page_idx=0)}, {"10.", "11.", "12."})
        self.assertEqual([dark_bars(pipeline.PageStore(paper).load(p)) for p in range(3)], [1, 2, 3])
        self.assertNotEqual(response.json()["paper"]["pages_version"], "")
        self.assertEqual(response.json()["paper"]["photos"]["ranges"], [[10, 12], [1, 5], [6, 9]])  # 范围跟着照片走
        bad = self.client.post(
            f"/api/papers/{paper.id}/page-order",
            data=json.dumps({"order": [0, 0, 1]}),
            content_type="application/json",
            HTTP_X_QB_REQUEST="1",
        )
        self.assertEqual(bad.status_code, 400)

        # Confirming the new physical order must apply its new scopes, not keep
        # the old group sequence. The existing q10 card follows its page/group
        # and retains its stable source identity.
        source_key = question.source_key
        confirmed = self.client.post(
            f"/api/papers/{paper.id}/confirm-structure",
            data=json.dumps({}),
            content_type="application/json",
            HTTP_X_QB_REQUEST="1",
        )
        self.assertEqual(confirmed.status_code, 200, confirmed.content)
        paper.refresh_from_db()
        with (
            mock.patch.object(pipeline.imaging, "trim_regions", side_effect=lambda regions, _load: regions),
            mock.patch.object(pipeline, "locate_missing", return_value=[]),
        ):
            pipeline.segment_paper(paper)
        question.refresh_from_db()
        self.assertEqual(question.source_key, source_key)
        self.assertEqual(question.group.sequence, 0)
        self.assertEqual(question.group.metadata["pages"], [0])
        self.assertEqual(paper.questions.count(), 12)

    def test_single_unnumbered_screenshot_falls_back_to_whole_card_in_segment_paper(self):
        buf = io.BytesIO()
        marked_page(1, size=(900, 420)).save(buf, format="PNG")
        response = self.upload({"shot.png": buf.getvalue()}, enhance="0", parse_mode="mineru")
        self.assertEqual(response.status_code, 201, response.content)
        paper = Paper.objects.get(pk=response.json()["paper"]["id"])
        folder = self.temp / str(paper.id)
        mineru_zip(
            folder / "mineru_result.zip",
            [
                {
                    "type": "text",
                    "page_idx": 0,
                    "bbox": [40, 40, 860, 180],
                    "text": "已知函数 $f(x)=x^2-2x+3$，求其在 $[0,3]$ 上的最大值与最小值。",
                },
                {"type": "image", "page_idx": 0, "bbox": [300, 210, 600, 380]},
            ],
        )
        pipeline.parse(paper)
        paper.refresh_from_db()
        with (
            mock.patch.object(pipeline.imaging, "trim_regions", side_effect=lambda regions, _load: regions),
            mock.patch.object(pipeline, "locate_missing", return_value=[]),
        ):
            pipeline.segment_paper(paper)
        paper.refresh_from_db()
        self.assertEqual(paper.status, Paper.Status.READING)
        self.assertEqual(paper.questions.count(), 1)
        q = paper.questions.get()
        self.assertEqual((q.number, q.start_source, q.processing_mode), (1, "single_image", "auto"))
        self.assertEqual(len(q.figure_candidates), 1)

    def test_single_screenshot_with_vision_only_enters_reading_directly(self):
        buf = io.BytesIO()
        marked_page(1, size=(800, 360)).save(buf, format="PNG")
        with mock.patch.dict("os.environ", {"MINERU_TOKEN": "", "MINIMAX_API_KEY": "k"}):
            response = self.upload({"shot.png": buf.getvalue()}, enhance="0", parse_mode="auto", allow_cloud="1")
        self.assertEqual(response.status_code, 201, response.content)
        paper = Paper.objects.get(pk=response.json()["paper"]["id"])
        self.assertEqual(paper.processing_plan["mode"], "vision_direct")
        self.assertEqual(paper.status, Paper.Status.READING)
        self.assertEqual(paper.questions.count(), 1)
        q = paper.questions.get()
        self.assertEqual((q.number, q.start_source, q.processing_mode), (1, "single_image", "auto"))
        self.assertEqual(q.regions, [{"page_idx": 0, "bbox": [0.0, 0.0, 1000.0, 1000.0]}])

    def test_router_marks_multi_question_screenshot_for_strong_reader(self):
        buf = io.BytesIO()
        marked_page(1, size=(1400, 800)).save(buf, format="PNG")
        decision = {
            "model": "jev-1.14",
            "route": "vision_multi",
            "confidence": 0.47,
            "probabilities": {"vision_single": 0.0, "vision_multi": 0.6, "mineru": 0.39, "manual": 0.01},
            "multiple_questions": 1.0,
            "two_page_spread": 0.86,
            "needs_strong_reader": 0.92,
            "input_tokens": 4177,
            "elapsed_ms": 1800,
        }
        with (
            mock.patch.dict("os.environ", {"MINERU_TOKEN": "", "MINIMAX_API_KEY": "k"}),
            mock.patch("core.task_router.decide", return_value=decision),
        ):
            response = self.upload({"shot.png": buf.getvalue()}, enhance="0", parse_mode="auto", allow_cloud="1")
        self.assertEqual(response.status_code, 201, response.content)
        paper = Paper.objects.get(pk=response.json()["paper"]["id"])
        self.assertEqual(paper.processing_plan["mode"], "vision_direct")
        self.assertTrue(paper.processing_plan["strong_reader"])
        self.assertEqual(paper.processing_plan["router"]["route"], "vision_multi")
        self.assertIn("多道题", paper.processing_plan["router_reason"])
        self.assertIn("JEV", paper.processing_plan["fallback_reason"])
        self.assertEqual(paper.status, Paper.Status.READING)
        self.assertEqual(paper.questions.count(), 1)

    def test_router_keeps_a_single_spread_on_vision_even_when_mineru_is_ready(self):
        buf = io.BytesIO()
        marked_page(1, size=(1400, 800)).save(buf, format="PNG")
        decision = {
            "model": "jev-1.14",
            "route": "vision_multi",
            "confidence": 0.47,
            "probabilities": {"vision_single": 0.0, "vision_multi": 0.6, "mineru": 0.39, "manual": 0.01},
            "multiple_questions": 1.0,
            "two_page_spread": 0.86,
            "needs_strong_reader": 0.92,
            "input_tokens": 4177,
            "elapsed_ms": 1800,
        }
        with (
            mock.patch.dict("os.environ", {"MINERU_TOKEN": "t", "MINIMAX_API_KEY": "k"}),
            mock.patch("core.task_router.decide", return_value=decision),
        ):
            response = self.upload({"spread.png": buf.getvalue()}, enhance="0", parse_mode="auto", allow_cloud="1")
        self.assertEqual(response.status_code, 201, response.content)
        paper = Paper.objects.get(pk=response.json()["paper"]["id"])
        self.assertEqual(paper.processing_plan["mode"], "vision_direct")
        self.assertTrue(paper.processing_plan["strong_reader"])
        self.assertEqual(paper.status, Paper.Status.READING)
        self.assertEqual(paper.questions.count(), 1)

    def test_router_can_choose_mineru_for_a_full_page_photo(self):
        buf = io.BytesIO()
        marked_page(1, size=(1400, 800)).save(buf, format="PNG")
        decision = {
            "model": "jev-1.14",
            "route": "mineru",
            "confidence": 0.81,
            "probabilities": {"vision_single": 0.02, "vision_multi": 0.17, "mineru": 0.81, "manual": 0.0},
            "multiple_questions": 0.9,
            "two_page_spread": 0.2,
            "needs_strong_reader": 0.4,
            "input_tokens": 4000,
            "elapsed_ms": 1200,
        }
        with (
            mock.patch.dict("os.environ", {"MINERU_TOKEN": "t", "MINIMAX_API_KEY": "k"}),
            mock.patch("core.task_router.decide", return_value=decision),
        ):
            response = self.upload({"shot.png": buf.getvalue()}, enhance="0", parse_mode="auto", allow_cloud="1")
        self.assertEqual(response.status_code, 201, response.content)
        paper = Paper.objects.get(pk=response.json()["paper"]["id"])
        self.assertEqual(paper.processing_plan["mode"], "mineru")
        self.assertEqual(paper.status, Paper.Status.QUEUED)
        self.assertEqual(paper.questions.count(), 0)
        self.assertIn("MinerU", paper.processing_plan["router_reason"])

    def test_known_multi_question_image_is_retried_when_the_first_read_merges_it(self):
        paper = self._vision_direct_paper("占位")
        first = paper.questions.get()
        paper.processing_plan = {
            **paper.processing_plan,
            "router": {"multiple_questions": 1.0, "route": "vision_multi"},
        }
        paper.save(update_fields=["processing_plan", "updated_at"])
        readings = [model_reading(1, "第一道题"), model_reading(2, "第二道题")]
        with mock.patch.object(
            pipeline.readers, "read_multi_question", side_effect=[[model_reading(1, "合并成一道题")], readings]
        ) as multi:
            pipeline.read_questions(paper, [first])
        self.assertEqual(multi.call_count, 2)
        self.assertEqual(paper.questions.filter(deleted_at__isnull=True).count(), 2)
        self.assertTrue(multi.call_args.kwargs.get("force_multi"))

    def test_option_audit_flags_a_padded_fourth_option(self):
        paper = self._vision_direct_paper("占位")
        card = paper.questions.get()
        Question.objects.filter(pk=card.pk).update(
            question_type="single_choice",
            stem="第1题：一个长方形，长是10m，宽比长短2m，它的周长是（ ）m。",
            options={"A": "24", "B": "44", "C": "36", "D": "2"},
            state=Question.State.GREEN,
        )
        paper.processing_plan = {
            **paper.processing_plan,
            "router": {"multiple_questions": 1.0, "route": "vision_multi"},
        }
        paper.save(update_fields=["processing_plan", "updated_at"])
        with (
            mock.patch.object(pipeline.PageStore, "load", return_value=Image.new("RGB", (1200, 800), "white")),
            mock.patch.object(
                pipeline.task_router,
                "audit_options",
                return_value={str(card.pk): {"choice": "three", "probability": 0.91}},
            ),
        ):
            pipeline._audit_choice_options(paper)
        card.refresh_from_db()
        self.assertEqual(card.state, Question.State.YELLOW)
        self.assertIn(pipeline.FLAG_OPTION_THREE_PADDED, card.flags)

    def test_router_guard_keeps_a_missed_multi_question_card_from_looking_green(self):
        paper = self._vision_direct_paper("占位")
        question = paper.questions.get()
        paper.processing_plan = {
            **paper.processing_plan,
            "router": {"multiple_questions": 1.0, "route": "vision_multi"},
        }
        paper.save(update_fields=["processing_plan", "updated_at"])
        pipeline._guard_router_missed_split(paper)
        question.refresh_from_db()
        self.assertEqual(question.state, Question.State.YELLOW)
        self.assertIn(pipeline.ROUTER_MISSED_SPLIT_FLAG, question.flags)

    def test_small_screenshot_reads_first_even_when_mineru_is_ready(self):
        buf = io.BytesIO()
        marked_page(1, size=(800, 360)).save(buf, format="PNG")
        with mock.patch.dict("os.environ", {"MINERU_TOKEN": "t", "MINIMAX_API_KEY": "k"}):
            response = self.upload({"shot.png": buf.getvalue()}, enhance="0", parse_mode="auto", allow_cloud="1")
        self.assertEqual(response.status_code, 201, response.content)
        paper = Paper.objects.get(pk=response.json()["paper"]["id"])
        self.assertEqual(paper.processing_plan["mode"], "vision_direct")
        self.assertTrue(paper.processing_plan["figure_followup"])
        self.assertEqual(paper.status, Paper.Status.READING)

    def test_multi_question_screenshot_creates_shared_image_cards(self):
        paper = self._vision_direct_paper("占位")
        first = paper.questions.get()
        readings = [model_reading(1, "第一道题的题干"), model_reading(2, "第二道题的题干")]
        with mock.patch.object(pipeline.readers, "read_multi_question", return_value=readings) as multi:
            pipeline.read_questions(paper, [first])
        cards = list(paper.questions.filter(deleted_at__isnull=True).order_by("number", "id"))
        self.assertEqual(len(cards), 2)
        self.assertEqual([(card.number, card.start_source) for card in cards], [(1, "single_image"), (2, "split")])
        self.assertEqual([card.stem for card in cards], ["第一道题的题干", "第二道题的题干"])
        self.assertEqual(cards[0].regions, [{"page_idx": 0, "bbox": [0.0, 0.0, 1000.0, 1000.0]}])
        self.assertEqual(cards[1].regions, cards[0].regions)
        self.assertTrue(all(card.state == Question.State.YELLOW for card in cards))
        self.assertTrue(all(pipeline.FLAG_AUTO_SPLIT in card.flags for card in cards))
        paper.refresh_from_db()
        self.assertEqual((paper.total, paper.progress), (2, 2))
        multi.assert_called_once()

    def test_split_card_with_duplicate_options_gets_a_review_flag(self):
        paper = self._vision_direct_paper("占位")
        first = paper.questions.get()
        readings = [
            model_reading(1, "第一道题的题干", options={"A": "1", "B": "2", "C": "3"}),
            model_reading(2, "第二道题的题干", options={"A": "4", "B": "5", "C": "6", "D": "6"}),
        ]
        with mock.patch.object(pipeline.readers, "read_multi_question", return_value=readings):
            pipeline.read_questions(paper, [first])
        card = paper.questions.get(number=2)
        self.assertTrue(any("一模一样" in flag for flag in card.flags), card.flags)

    def test_spread_screenshot_reads_each_half_and_keeps_its_box(self):
        buf = io.BytesIO()
        image = Image.new("RGB", (1200, 850), "white")
        draw = ImageDraw.Draw(image)
        draw.rectangle((80, 80, 520, 770), fill=(30, 30, 30))
        draw.rectangle((680, 80, 1120, 770), fill=(30, 30, 30))
        image.save(buf, format="PNG")
        with mock.patch.dict("os.environ", {"MINERU_TOKEN": "t", "MINIMAX_API_KEY": "k"}):
            response = self.upload({"spread.png": buf.getvalue()}, enhance="0", parse_mode="auto", allow_cloud="1")
        self.assertEqual(response.status_code, 201, response.content)
        paper = Paper.objects.get(pk=response.json()["paper"]["id"])
        first = paper.questions.get()
        left = {"page_idx": 0, "bbox": [0.0, 0.0, 433.3, 1000.0]}
        right = {"page_idx": 0, "bbox": [566.7, 0.0, 1000.0, 1000.0]}
        readings = [model_reading(1, "左半题", panel_bbox=left), model_reading(2, "右半题", panel_bbox=right)]
        with mock.patch.object(pipeline, "_read_multi_panels", return_value=readings) as panel_read:
            pipeline.read_questions(paper, [first])
        cards = list(paper.questions.filter(deleted_at__isnull=True).order_by("number", "id"))
        self.assertEqual([card.stem for card in cards], ["左半题", "右半题"])
        self.assertEqual(cards[0].regions, [left])
        self.assertEqual(cards[1].regions, [right])
        panels = panel_read.call_args.args[1]
        self.assertEqual(len(panels), 2)
        self.assertLess(panels[1]["bbox"]["bbox"][0], panels[0]["bbox"]["bbox"][2], "两块应保留中缝重叠")

    def test_unmatched_mineru_items_become_yellow_draft_cards(self):
        paper = self._vision_direct_paper("占位")
        first = paper.questions.get()
        readings = [model_reading(1, "第一道题的题干"), model_reading(2, "第二道题的题干")]
        with mock.patch.object(pipeline.readers, "read_multi_question", return_value=readings):
            pipeline.read_questions(paper, [first])
        blocks = [
            {"seq": 1, "type": "text", "page_idx": 0, "bbox": [100, 80, 460, 170], "text": "1. 第一道题的题干"},
            {"seq": 2, "type": "text", "page_idx": 0, "bbox": [100, 180, 460, 270], "text": "2. 第二道题的题干"},
            {"seq": 3, "type": "text", "page_idx": 0, "bbox": [100, 280, 460, 380], "text": "3. 第三道题的题干"},
        ]
        items = [
            {
                "number": 1,
                "section": "一、填空题",
                "question_type": "fill_blank",
                "regions": [{"page_idx": 0, "bbox": [100, 80, 460, 170]}],
                "figure_candidates": [],
                "source_anchor_seq": 1,
            },
            {
                "number": 2,
                "section": "一、填空题",
                "question_type": "fill_blank",
                "regions": [{"page_idx": 0, "bbox": [100, 180, 460, 270]}],
                "figure_candidates": [],
                "source_anchor_seq": 2,
            },
            {
                "number": 3,
                "section": "一、填空题",
                "question_type": "fill_blank",
                "regions": [{"page_idx": 0, "bbox": [100, 280, 460, 380]}],
                "figure_candidates": [],
                "source_anchor_seq": 3,
            },
        ]
        with mock.patch.object(pipeline, "_mineru_split_items", return_value=items):
            pipeline._assign_split_regions(paper, blocks)
        cards = list(paper.questions.filter(deleted_at__isnull=True).order_by("number", "id"))
        self.assertEqual(len(cards), 3)
        self.assertEqual([card.number for card in cards], [1, 2, 3])
        supplement = cards[-1]
        self.assertEqual(supplement.stem, "第三道题的题干")
        self.assertIn(pipeline.FLAG_MINERU_SUPPLEMENT, supplement.flags)
        paper.refresh_from_db()
        self.assertEqual(paper.processing_plan["completeness"]["cards"], 3)
        self.assertEqual(paper.processing_plan["completeness"]["supplemented"], 1)

    def test_missing_only_assigns_all_cards_even_when_two_sections_repeat_numbers(self):
        paper = self._vision_direct_paper("占位")
        group = paper.question_groups.first()
        paper.questions.all().delete()
        left = {"page_idx": 0, "bbox": [0.0, 0.0, 500.0, 1000.0]}
        right = {"page_idx": 0, "bbox": [500.0, 0.0, 1000.0, 1000.0]}
        specs = [
            (1, "一、填空题", "甲一题", left, [0, 100, 500, 200]),
            (2, "一、填空题", "甲二题", left, [0, 210, 500, 300]),
            (1, "二、填空题", "乙一题", right, [500, 100, 1000, 200]),
            (2, "二、填空题", "乙二题", right, [500, 210, 1000, 300]),
        ]
        for number, section, stem, panel, _bbox in specs:
            Question.objects.create(
                paper=paper,
                group=group,
                number=number,
                section=section,
                stem=stem,
                read_a={"number_seen": number},
                regions=[panel],
                regions_auto=[panel],
                start_source="split",
                state=Question.State.YELLOW,
                flags=[pipeline.FLAG_SPLIT_RANGE_PENDING],
                body_mode="text",
                processing_mode="auto",
            )
        blocks = [
            {"seq": index, "type": "text", "page_idx": 0, "bbox": bbox, "text": f"{number}. {stem}"}
            for index, (number, _section, stem, _panel, bbox) in enumerate(specs)
        ]
        items = [
            {
                "number": number,
                "section": section,
                "question_type": "fill_blank",
                "regions": [{"page_idx": 0, "bbox": bbox}],
                "figure_candidates": [],
                "source_anchor_seq": index,
            }
            for index, (number, section, _stem, _panel, bbox) in enumerate(specs)
        ]
        with mock.patch.object(pipeline, "_mineru_split_items", return_value=items):
            pipeline._assign_split_regions(paper, blocks, missing_only=True)
        cards = list(paper.questions.filter(deleted_at__isnull=True).order_by("id"))
        self.assertEqual(len(cards), 4)
        self.assertEqual([card.regions[0]["bbox"] for card in cards], [spec[4] for spec in specs])
        self.assertFalse(any(pipeline.FLAG_SPLIT_RANGE_PENDING in (card.flags or []) for card in cards))

    def test_single_card_paper_is_supplemented_from_cached_mineru(self):
        paper = self._vision_direct_paper("第一道题")
        content = [
            {"page_idx": 0, "type": "text", "bbox": [50, 40, 850, 140], "text": "1. 第一道题"},
            {"page_idx": 0, "type": "text", "bbox": [50, 160, 850, 260], "text": "2. 第二道题"},
        ]
        archive = pipeline.paper_dir(paper) / "mineru_result.zip"
        archive.parent.mkdir(parents=True, exist_ok=True)
        with zipfile.ZipFile(archive, "w") as zf:
            zf.writestr("doc_content_list.json", json.dumps(content, ensure_ascii=False))
        self.assertTrue(pipeline._supplement_single_card_paper(paper, None))
        cards = list(paper.questions.filter(deleted_at__isnull=True).order_by("number", "id"))
        self.assertEqual([card.number for card in cards], [1, 2])
        self.assertEqual(cards[1].stem, "第二道题")
        self.assertIn(pipeline.FLAG_MINERU_SUPPLEMENT, cards[1].flags)

    def test_segment_paper_adds_a_planner_start_that_mineru_missed(self):
        paper = self._vision_direct_paper("第一题")
        plan = dict(paper.processing_plan)
        plan["layout_plan"] = {"schema": 1, "pages": [{"page_idx": 0, "items": [{"col": 1, "number": 2, "y": 500}]}]}
        paper.processing_plan = plan
        paper.status = Paper.Status.SEGMENTING
        paper.save(update_fields=["processing_plan", "status", "updated_at"])
        Block.objects.create(paper=paper, seq=0, type="text", page_idx=0, bbox=[50, 100, 900, 200], text="1. 第一题")
        Block.objects.create(paper=paper, seq=1, type="text", page_idx=0, bbox=[50, 400, 900, 500], text="2. 第二题")
        pipeline.segment_paper(paper)
        cards = list(paper.questions.filter(deleted_at__isnull=True).order_by("number", "id"))
        self.assertEqual([card.number for card in cards], [1, 2])
        self.assertEqual(cards[1].stem, "第二题")

    def test_layout_plan_thread_returns_structure_only(self):
        paper = self._vision_direct_paper("占位")
        engine = SimpleNamespace(provider="mock", model="mock-vl")
        proposal = [{"col": 1, "section": "一、填空题", "number": 1, "y": 120}]
        with (
            mock.patch.object(pipeline.readers, "strong_engine", return_value=engine),
            mock.patch.object(pipeline.readers, "plan_cut_layout", return_value=proposal) as planner,
        ):
            ahead = pipeline._LayoutPlanAhead(paper, int(paper.processing_plan["revision"]))
            ahead.start()
            plan = ahead.wait(10)
        self.assertIsNotNone(plan)
        self.assertEqual(plan["pages"][0]["items"], proposal)
        self.assertEqual(planner.call_count, 1)
        self.assertNotIn("stem", plan["pages"][0]["items"][0])
        self.assertNotIn("options", plan["pages"][0]["items"][0])

    def test_a_truncated_page_cache_is_rebuilt_instead_of_failing_the_read(self):
        paper = self._vision_direct_paper("占位")
        store = pipeline.PageStore(paper)
        target = store.path(0)
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(b"\x89PNG\r\n\x1a\n" + b"broken")
        image = store.load(0)
        self.assertGreater(max(image.size), 0)
        with Image.open(target) as opened:
            opened.load()
            self.assertEqual(opened.size, image.size)
        preview = store.preview_path(0)
        preview.write_bytes(b"\xff\xd8\xff\xe0" + b"broken")
        self.assertTrue(store.preview(0).is_file())
        with Image.open(store.preview(0)) as opened:
            opened.load()

    def test_resegment_preview_reads_cached_mineru_without_block_rows(self):
        paper = self._vision_direct_paper("第一道题")
        content = [
            {"page_idx": 0, "type": "text", "bbox": [50, 40, 850, 140], "text": "1. 第一道题"},
            {"page_idx": 0, "type": "text", "bbox": [50, 160, 850, 260], "text": "2. 第二道题"},
        ]
        archive = pipeline.paper_dir(paper) / "mineru_result.zip"
        archive.parent.mkdir(parents=True, exist_ok=True)
        with zipfile.ZipFile(archive, "w") as zf:
            zf.writestr("doc_content_list.json", json.dumps(content, ensure_ascii=False))
        self.assertFalse(paper.blocks.exists())
        paper.status = Paper.Status.READY
        paper.save(update_fields=["status", "updated_at"])
        response = self.client.post(
            f"/api/papers/{paper.pk}/resegment/preview",
            data=json.dumps({}),
            content_type="application/json",
            HTTP_X_QB_REQUEST="1",
        )
        self.assertEqual(response.status_code, 200, response.content)
        report = response.json()["report"]
        self.assertGreaterEqual(report["summary"]["added"], 1)

    def test_single_question_multi_reader_keeps_one_card(self):
        paper = self._vision_direct_paper("占位")
        first = paper.questions.get()
        with mock.patch.object(
            pipeline.readers, "read_multi_question", return_value=[model_reading(1, "只有一道题的题干")]
        ):
            pipeline.read_questions(paper, [first])
        cards = list(paper.questions.filter(deleted_at__isnull=True))
        self.assertEqual(len(cards), 1)
        self.assertEqual(cards[0].stem, "只有一道题的题干")
        self.assertNotIn(pipeline.FLAG_AUTO_SPLIT, cards[0].flags)
        self.assertEqual(cards[0].state, Question.State.GREEN)
        paper.refresh_from_db()
        self.assertEqual((paper.total, paper.progress), (1, 1))

    def test_multi_question_figures_are_not_blocked_by_other_questions(self):
        paper = self._vision_direct_paper("占位")
        first = paper.questions.get()
        first.figure_candidates = [
            {"label": "1", "page_idx": 0, "bbox": [10, 10, 100, 100]},
            {"label": "2", "page_idx": 0, "bbox": [200, 10, 300, 100]},
        ]
        first.save(update_fields=["figure_candidates", "updated_at"])
        readings = [
            model_reading(1, "如图，第一道题的题干", figures={"1": "stem"}),
            model_reading(2, "如图，第二道题的题干", figures={"2": "stem"}),
        ]
        with mock.patch.object(pipeline.readers, "read_multi_question", return_value=readings):
            pipeline.read_questions(paper, [first])
        cards = list(paper.questions.filter(deleted_at__isnull=True).order_by("number", "id"))
        self.assertEqual(len(cards), 2)
        self.assertNotIn("candidate_unclassified", (cards[0].figure_review or {}).get("signals") or [])
        self.assertEqual(cards[0].figures[0]["bbox"], [10.0, 10.0, 100.0, 100.0])
        self.assertEqual(cards[1].figures[0]["bbox"], [200.0, 10.0, 300.0, 100.0])

    def test_multi_question_reread_does_not_duplicate_cards(self):
        paper = self._vision_direct_paper("占位")
        first = paper.questions.get()
        readings = [model_reading(1, "第一道题的题干"), model_reading(2, "第二道题的题干")]
        with mock.patch.object(pipeline.readers, "read_multi_question", return_value=readings):
            pipeline.read_questions(paper, [first])
        first.refresh_from_db()
        first.reread_requested = True
        first.save(update_fields=["reread_requested", "updated_at"])
        with mock.patch.object(pipeline.readers, "read_multi_question", return_value=readings) as multi:
            pipeline.read_questions(paper, [first])
        self.assertEqual(paper.questions.filter(deleted_at__isnull=True).count(), 2)
        self.assertEqual(multi.call_count, 1)

    def test_process_paper_finishes_with_split_cards(self):
        paper = self._vision_direct_paper("占位")
        placeholder = paper.questions.get()
        placeholder.state = Question.State.WAITING
        placeholder.save(update_fields=["state", "updated_at"])
        readings = [model_reading(1, "第一道题的题干"), model_reading(2, "第二道题的题干")]
        with (
            mock.patch.object(pipeline, "_start_mineru_ahead", return_value=None),
            mock.patch.object(pipeline.readers, "read_multi_question", return_value=readings),
        ):
            pipeline.process_paper(paper)
        paper.refresh_from_db()
        self.assertEqual(paper.status, Paper.Status.READY)
        self.assertEqual(paper.questions.filter(deleted_at__isnull=True).count(), 2)
        self.assertEqual((paper.total, paper.progress), (2, 2))

    def test_multi_question_cards_get_mineru_question_ranges(self):
        paper = self._vision_direct_paper("占位")
        placeholder = paper.questions.get()
        placeholder.state = Question.State.WAITING
        placeholder.save(update_fields=["state", "updated_at"])
        readings = [model_reading(1, "第一道题的题干"), model_reading(2, "第二道题的题干")]
        blocks = mineru_split_blocks()
        expected = pipeline.segment.segment(paper.pages, blocks)["questions"]
        self.assertEqual([item["number"] for item in expected], [1, 2])

        class Ahead:
            revision = int((paper.processing_plan or {}).get("revision", 0))
            blocks = None

            def __init__(self):
                self.blocks = blocks
                self.thread = type("Thread", (), {"is_alive": staticmethod(lambda: False)})()

            def wait(self, timeout=None, cancel_on_timeout=True):
                return self.blocks

            def cancel(self):
                pass

        with (
            mock.patch.object(pipeline, "_start_mineru_ahead", side_effect=lambda *a: Ahead()),
            mock.patch.object(pipeline.readers, "read_multi_question", return_value=readings),
        ):
            pipeline.process_paper(paper)
        cards = list(paper.questions.filter(deleted_at__isnull=True).order_by("number", "id"))
        self.assertEqual(len(cards), 2)
        self.assertEqual([card.stem for card in cards], ["第一道题的题干", "第二道题的题干"])
        self.assertEqual(cards[0].regions, expected[0]["regions"])
        self.assertEqual(cards[1].regions, expected[1]["regions"])
        self.assertEqual({card.start_source for card in cards}, {"split"})
        self.assertNotEqual(cards[0].regions, [{"page_idx": 0, "bbox": [0.0, 0.0, 1000.0, 1000.0]}])
        self.assertFalse(any(pipeline.FLAG_SPLIT_RANGE_FALLBACK in card.flags for card in cards))

    def test_multi_question_finishes_mineru_ranges_in_background(self):
        paper = self._vision_direct_paper("占位")
        placeholder = paper.questions.get()
        readings = [model_reading(1, "第一道题的题干"), model_reading(2, "第二道题的题干")]
        with mock.patch.object(pipeline.readers, "read_multi_question", return_value=readings):
            pipeline.read_questions(paper, [placeholder])
        blocks = mineru_split_blocks()
        expected = pipeline.segment.segment(paper.pages, blocks)["questions"]

        class Ahead:
            revision = int((paper.processing_plan or {}).get("revision", 0))

            def __init__(self):
                self.thread = type("Thread", (), {"is_alive": staticmethod(lambda: True)})()

            def wait(self, timeout=None, cancel_on_timeout=True):
                return blocks if timeout is None else None

            def cancel(self):
                pass

        class ImmediateThread:
            def __init__(self, target, args=(), name="", daemon=False):
                self.target = target
                self.args = args

            def start(self):
                self.target(*self.args)

        with (
            mock.patch.object(pipeline.threading, "Thread", ImmediateThread),
            mock.patch.object(pipeline, "close_old_connections", lambda: None),
        ):
            self.assertTrue(pipeline.attach_mineru_split_regions(paper, Ahead()))
        cards = list(paper.questions.filter(deleted_at__isnull=True).order_by("number", "id"))
        self.assertEqual(len(cards), 2)
        self.assertEqual(cards[0].regions, expected[0]["regions"])
        self.assertEqual(cards[1].regions, expected[1]["regions"])
        self.assertFalse(any(pipeline.FLAG_SPLIT_RANGE_PENDING in card.flags for card in cards))
        self.assertFalse(any(pipeline.FLAG_SPLIT_RANGE_FALLBACK in card.flags for card in cards))

    def test_setting_a_mineru_range_drops_other_questions_figure_candidates(self):
        paper = self._vision_direct_paper("占位")
        card = paper.questions.get()
        card.figure_candidates = [
            {"label": "1", "page_idx": 0, "bbox": [100, 70, 180, 110]},
            {"label": "2", "page_idx": 0, "bbox": [100, 270, 180, 310]},
        ]
        card.save(update_fields=["figure_candidates", "updated_at"])
        item = {
            "regions": [{"page_idx": 0, "bbox": [40, 56, 870, 258]}],
            "figure_candidates": [{"seq": 1, "page_idx": 0, "bbox": [100, 70, 180, 110]}],
            "section": "",
        }
        self.assertTrue(pipeline._set_split_range(card, item, low_confidence=False))
        card.refresh_from_db()
        self.assertEqual(card.regions, item["regions"])
        self.assertEqual([candidate["bbox"] for candidate in card.figure_candidates], [[100, 70, 180, 110]])

    def test_setting_a_mineru_range_keeps_witness_agreement(self):
        paper = self._vision_direct_paper("已知集合 $A$，求 $A$ 的值。")
        card = paper.questions.get()
        card.read_c = {}
        card.save(update_fields=["read_c", "updated_at"])
        item = {"regions": [{"page_idx": 0, "bbox": [40, 56, 870, 258]}], "figure_candidates": [], "section": ""}
        blocks = [{"page_idx": 0, "bbox": [40, 56, 870, 258], "text": card.stem, "type": "text", "seq": 1}]
        self.assertTrue(pipeline._set_split_range(card, item, low_confidence=True, blocks=blocks))
        card.refresh_from_db()
        self.assertEqual(card.read_c.get("engine"), "MinerU")
        self.assertTrue(card.read_c.get("witness"))
        self.assertTrue(card.read_c.get("agrees"))
        self.assertGreaterEqual(card.read_c.get("witness_score", 0), 0.35)
        self.assertNotIn(pipeline.FLAG_SPLIT_RANGE_MINERU, card.flags)

    def test_multi_question_without_mineru_keeps_full_screenshot_and_flags_review(self):
        paper = self._vision_direct_paper("占位")
        placeholder = paper.questions.get()
        placeholder.state = Question.State.WAITING
        placeholder.save(update_fields=["state", "updated_at"])
        readings = [model_reading(1, "第一道题的题干"), model_reading(2, "第二道题的题干")]
        with (
            mock.patch.object(pipeline, "_start_mineru_ahead", return_value=None),
            mock.patch.object(pipeline.readers, "read_multi_question", return_value=readings),
        ):
            pipeline.process_paper(paper)
        cards = list(paper.questions.filter(deleted_at__isnull=True).order_by("number", "id"))
        self.assertEqual(len(cards), 2)
        self.assertEqual(cards[0].regions, [{"page_idx": 0, "bbox": [0.0, 0.0, 1000.0, 1000.0]}])
        self.assertTrue(all(pipeline.FLAG_SPLIT_RANGE_FALLBACK in card.flags for card in cards))

    def test_multi_question_without_mineru_uses_visible_card_gaps(self):
        buf = io.BytesIO()
        image = Image.new("RGB", (600, 400), "white")
        draw = ImageDraw.Draw(image)
        draw.rectangle((20, 20, 580, 180), fill=(245, 245, 245))
        draw.rectangle((20, 220, 580, 380), fill=(245, 245, 245))
        draw.rectangle((40, 40, 560, 52), fill=(20, 20, 20))
        draw.rectangle((40, 60, 520, 72), fill=(20, 20, 20))
        draw.rectangle((40, 240, 560, 252), fill=(20, 20, 20))
        draw.rectangle((40, 260, 520, 272), fill=(20, 20, 20))
        image.save(buf, format="PNG")
        with mock.patch.dict("os.environ", {"MINERU_TOKEN": "t", "MINIMAX_API_KEY": "k"}):
            response = self.upload({"stacked.png": buf.getvalue()}, enhance="0", parse_mode="auto", allow_cloud="1")
        self.assertEqual(response.status_code, 201, response.content)
        paper = Paper.objects.get(pk=response.json()["paper"]["id"])
        first = paper.questions.get()
        readings = [model_reading(1, "上半题"), model_reading(2, "下半题")]
        with (
            mock.patch.object(pipeline, "_start_mineru_ahead", return_value=None),
            mock.patch.object(pipeline.readers, "read_multi_question", return_value=readings),
        ):
            pipeline.process_paper(paper)
        cards = list(paper.questions.filter(deleted_at__isnull=True).order_by("number", "id"))
        self.assertEqual([card.stem for card in cards], ["上半题", "下半题"])
        self.assertLessEqual(cards[0].regions[0]["bbox"][3], cards[1].regions[0]["bbox"][1])
        self.assertTrue(all(pipeline.FLAG_SPLIT_RANGE_VISUAL in card.flags for card in cards))
        self.assertFalse(any(pipeline.FLAG_SPLIT_RANGE_FALLBACK in card.flags for card in cards))

    def test_large_single_image_and_phone_screenshot_use_vision_direct_first(self):
        for filename, size in [("phone.png", (1080, 2400)), ("copied_hd.png", (2400, 1800))]:
            buf = io.BytesIO()
            marked_page(1, size=size).save(buf, format="PNG")
            with mock.patch.dict("os.environ", {"MINERU_TOKEN": "t", "MINIMAX_API_KEY": "k"}):
                response = self.upload({filename: buf.getvalue()}, enhance="0", parse_mode="auto", allow_cloud="1")
            self.assertEqual(response.status_code, 201, response.content)
            paper = Paper.objects.get(pk=response.json()["paper"]["id"])
            self.assertEqual(paper.processing_plan["mode"], "vision_direct", filename)
            self.assertTrue(paper.processing_plan["figure_followup"], filename)
            self.assertEqual(paper.status, Paper.Status.READING, filename)

    def test_multi_photo_and_explicit_mineru_still_use_mineru_first(self):
        first_buf, second_buf = io.BytesIO(), io.BytesIO()
        marked_page(1, size=(800, 360)).save(first_buf, format="PNG")
        marked_page(2, size=(800, 360)).save(second_buf, format="PNG")
        with mock.patch.dict("os.environ", {"MINERU_TOKEN": "t", "MINIMAX_API_KEY": "k"}):
            multi = self.upload(
                {"IMG_1.png": first_buf.getvalue(), "IMG_2.png": second_buf.getvalue()},
                enhance="0",
                parse_mode="auto",
                allow_cloud="1",
            )
            cut_only = self.upload(
                {"cut.png": first_buf.getvalue()}, enhance="0", parse_mode="auto", allow_cloud="1", cut_only="1"
            )
            explicit = self.upload(
                {"force.png": second_buf.getvalue()}, enhance="0", parse_mode="mineru", allow_cloud="1"
            )
        for label, resp in [("multi", multi), ("cut_only", cut_only), ("explicit", explicit)]:
            self.assertEqual(resp.status_code, 201, resp.content)
            paper = Paper.objects.get(pk=resp.json()["paper"]["id"])
            self.assertEqual(paper.processing_plan["mode"], "mineru", label)
            self.assertEqual(paper.status, Paper.Status.QUEUED, label)

    def _vision_direct_paper(self, stem):
        buf = io.BytesIO()
        marked_page(1, size=(900, 420)).save(buf, format="PNG")
        with mock.patch.dict("os.environ", {"MINERU_TOKEN": "t", "MINIMAX_API_KEY": "k"}):
            response = self.upload({"shot.png": buf.getvalue()}, enhance="0", parse_mode="auto", allow_cloud="1")
        paper = Paper.objects.get(pk=response.json()["paper"]["id"])
        question = paper.questions.get()
        question.stem = stem
        question.state = Question.State.GREEN
        question.save()
        return paper

    def test_parallel_mineru_is_dropped_when_model_sees_no_figure(self):
        paper = self._vision_direct_paper("已知函数 $f(x)=x^2$，求最小值。")

        class Ahead:
            cancelled = False

            def cancel(self):
                self.cancelled = True

            def wait(self):
                raise AssertionError("没有图时不该等 MinerU")

        ahead = Ahead()
        self.assertFalse(pipeline.attach_parallel_figures(paper, ahead))
        self.assertTrue(ahead.cancelled)
        self.assertEqual(paper.questions.get().figures, [])

    def test_parallel_mineru_figures_attach_without_rereading(self):
        paper = self._vision_direct_paper("如图，在三角形ABC中，求角A的大小。")

        class Ahead:
            revision = 1
            thread = type("Thread", (), {"is_alive": staticmethod(lambda: False)})()

            def cancel(self):
                raise AssertionError("有图时不该丢弃 MinerU")

            def wait(self, timeout=None, **kwargs):
                return [
                    {"type": "text", "page_idx": 0, "bbox": [40, 40, 860, 180], "text": "如图"},
                    {"type": "image", "page_idx": 0, "bbox": [300, 210, 600, 380]},
                ]

        with mock.patch.object(pipeline, "read_questions", side_effect=AssertionError("不许重读")):
            self.assertTrue(pipeline.attach_parallel_figures(paper, Ahead()))
        live = paper.questions.filter(deleted_at__isnull=True)
        self.assertEqual(live.count(), 1)
        question = live.get()
        self.assertEqual(len(question.figures), 1)
        self.assertEqual(question.figures[0]["bbox"], [300.0, 210.0, 600.0, 380.0])
        self.assertIn(pipeline.FLAG_PARALLEL_FIGURE, question.flags)

    def test_parallel_mineru_failure_leaves_card_untouched(self):
        paper = self._vision_direct_paper("如图，在三角形ABC中，求角A的大小。")

        class Ahead:
            revision = 1
            blocks = None
            thread = type("Thread", (), {"is_alive": staticmethod(lambda: False)})()

            def cancel(self):
                pass

            def wait(self, timeout=None, **kwargs):
                return None

        self.assertFalse(pipeline.attach_parallel_figures(paper, Ahead()))
        self.assertEqual(paper.questions.get().figures, [])

    def test_parallel_figures_skip_when_screenshot_has_two_questions(self):
        paper = self._vision_direct_paper("如图，在三角形ABC中，求角A的大小。")
        first = paper.questions.get()
        first.pk = None
        first.number = 2
        first.source_key = uuid.uuid4()
        first.save()

        class Ahead:
            cancelled = False

            def cancel(self):
                self.cancelled = True

            def wait(self, timeout=None, **kwargs):
                raise AssertionError("多题截图不该等 MinerU 挂图")

        ahead = Ahead()
        self.assertFalse(pipeline.attach_parallel_figures(paper, ahead))
        self.assertTrue(ahead.cancelled)
        self.assertEqual(paper.questions.filter(deleted_at__isnull=True).count(), 2)
        self.assertFalse(any(q.figures for q in paper.questions.all()))

    def test_parallel_figures_attach_in_background_after_grace(self):
        paper = self._vision_direct_paper("如图，在三角形ABC中，求角A的大小。")
        question = paper.questions.get()
        blocks = [{"type": "image", "page_idx": 0, "bbox": [300, 210, 600, 380]}]

        class Ahead:
            revision = int((paper.processing_plan or {}).get("revision", 0))
            thread = type("Thread", (), {"is_alive": staticmethod(lambda: True)})()

            def cancel(self):
                pass

            def wait(self, timeout=None, **kwargs):
                return None if timeout is not None else blocks

        class ImmediateThread:
            def __init__(self, target, args=(), name="", daemon=False):
                self.target = target
                self.args = args

            def start(self):
                self.target(*self.args)

        with (
            mock.patch.object(pipeline.threading, "Thread", ImmediateThread),
            mock.patch.object(pipeline, "close_old_connections", lambda: None),
        ):
            self.assertFalse(pipeline.attach_parallel_figures(paper, Ahead()))
        question.refresh_from_db()
        self.assertEqual(len(question.figures), 1)
        self.assertIn(pipeline.FLAG_PARALLEL_FIGURE, question.flags)
        self.assertNotIn(pipeline.FLAG_PARALLEL_FIGURE_PENDING, question.flags)

    def test_parallel_figures_skip_stale_revision(self):
        paper = self._vision_direct_paper("如图，在三角形ABC中，求角A的大小。")
        question = paper.questions.get()
        blocks = [{"type": "image", "page_idx": 0, "bbox": [300, 210, 600, 380]}]

        class Ahead:
            revision = int((paper.processing_plan or {}).get("revision", 0)) + 1

            def wait(self, timeout=None, **kwargs):
                return blocks

        with mock.patch.object(pipeline, "close_old_connections", lambda: None):
            pipeline._finish_parallel_figures(paper.pk, Ahead.revision, Ahead(), question.pk)
        question.refresh_from_db()
        self.assertEqual(question.figures, [])

    def test_process_paper_survives_parallel_figure_error(self):
        paper = self._vision_direct_paper("已知函数 $f(x)=x^2$，求最小值。")
        with (
            mock.patch.object(pipeline, "_start_mineru_ahead", return_value=None),
            mock.patch.object(pipeline, "read_questions", return_value=None),
            mock.patch.object(pipeline, "attach_parallel_figures", side_effect=RuntimeError("boom")),
        ):
            pipeline.process_paper(paper)
        paper.refresh_from_db()
        self.assertEqual(paper.status, Paper.Status.READY)

    def test_process_paper_runs_mineru_alongside_reading(self):
        paper = self._vision_direct_paper("已知函数 $f(x)=x^2$，求最小值。")
        events = []

        class Ahead:
            def cancel(self):
                events.append("cancel")

            def wait(self):
                return None

        with (
            mock.patch.object(
                pipeline, "_start_mineru_ahead", side_effect=lambda *a: events.append("start") or Ahead()
            ),
            mock.patch.object(pipeline, "read_questions", side_effect=lambda *a, **k: events.append("read")),
        ):
            pipeline.process_paper(paper)
        self.assertEqual(events, ["start", "read", "cancel"])

    def test_mineru_ahead_job_returns_blocks_and_caches_archive(self):
        paper = self._vision_direct_paper("如图，求角A。")
        blocks = [{"type": "image", "page_idx": 0, "bbox": [300, 210, 600, 380]}]
        checkpoint = pipeline.paper_dir(paper) / mineru.MINERU_BATCH_FILE
        checkpoint.write_text('{"batch_id": "stale"}', encoding="utf-8")

        def fake_extract(_source, target, _pages, **_kwargs):
            mineru_zip(target, blocks)
            return target

        with mock.patch.object(pipeline, "request_extract_file_from_pool", side_effect=fake_extract):
            ahead = pipeline._MineruAhead(paper, paper.processing_plan["revision"])
            ahead._run()
            result = ahead.blocks
        self.assertIsNone(ahead.error)
        self.assertEqual([b["type"] for b in result], ["image"])
        self.assertTrue((pipeline.paper_dir(paper) / "mineru_result.zip").is_file())
        self.assertFalse(checkpoint.exists())

    def test_mineru_ahead_thread_failure_returns_none(self):
        paper = self._vision_direct_paper("如图，求角A。")
        with mock.patch.object(pipeline, "request_extract_file_from_pool", side_effect=RuntimeError("boom")):
            ahead = pipeline._MineruAhead(paper, 1)
            ahead.start()
            self.assertIsNone(ahead.wait(10))

    def test_single_image_without_vision_falls_back_to_mineru(self):
        buf = io.BytesIO()
        marked_page(1, size=(1080, 2400)).save(buf, format="PNG")
        with mock.patch.dict("os.environ", {"MINERU_TOKEN": "t", "MINIMAX_API_KEY": "", "MODELSCOPE_API_KEY": ""}):
            res = self.upload({"tall.png": buf.getvalue()}, enhance="0", parse_mode="auto", allow_cloud="1")
        self.assertEqual(res.status_code, 201, res.content)
        paper = Paper.objects.get(pk=res.json()["paper"]["id"])
        self.assertEqual(paper.processing_plan["mode"], "mineru")
        self.assertEqual(paper.status, Paper.Status.QUEUED)

    def test_attach_parallel_blocks_filters_dark_ui_and_narrows_single_image_region(self):
        img = Image.new("RGB", (900, 1200), "white")
        draw = ImageDraw.Draw(img)
        # 顶部 35% 为纯黑相册/状态栏背景
        draw.rectangle((0, 0, 900, 420), fill=(10, 10, 12))
        # 下方白底几何三角形
        draw.polygon([(280, 900), (620, 900), (450, 680)], outline=(20, 20, 20), width=4)
        buf = io.BytesIO()
        img.save(buf, format="PNG")
        with mock.patch.dict("os.environ", {"MINERU_TOKEN": "t", "MINIMAX_API_KEY": "k"}):
            res = self.upload({"phone.png": buf.getvalue()}, enhance="0", parse_mode="auto", allow_cloud="1")
        paper = Paper.objects.get(pk=res.json()["paper"]["id"])
        q = paper.questions.get()
        q.stem = "如图，在三角形ABC中，求角A的大小。"
        q.state = Question.State.GREEN
        q.save()

        blocks = [
            {"type": "image", "page_idx": 0, "bbox": [10.0, 10.0, 990.0, 330.0]},
            {"type": "text", "page_idx": 0, "bbox": [40.0, 430.0, 920.0, 520.0], "text": "如图，在三角形ABC中"},
            {"type": "image", "page_idx": 0, "bbox": [250.0, 540.0, 750.0, 820.0]},
        ]
        attached = pipeline._attach_parallel_blocks(q.pk, blocks, vision_authorized=False)
        self.assertTrue(attached)
        q.refresh_from_db()
        self.assertEqual(len(q.figures), 1)
        self.assertEqual(q.figures[0]["bbox"], [250.0, 540.0, 750.0, 820.0])
        self.assertGreater(q.regions[0]["bbox"][1], 330.0)
        dark_key = pipeline.candidate_key({"page_idx": 0, "bbox": [10.0, 10.0, 990.0, 330.0]})
        dark_meta = q.figure_review["ink_audit"]["candidates"][dark_key]
        self.assertEqual(dark_meta["verdict"], "non_figure")

    def test_edited_teacher_text_still_receives_mineru_followup_figures(self):
        paper = self._vision_direct_paper("如图，求角A。")
        q = paper.questions.get()
        q.stem = "老师改好的题干文字"
        q.edited = True
        q.text_source = "human"
        q.state = Question.State.GREEN
        q.save()

        blocks = [{"type": "image", "page_idx": 0, "bbox": [300.0, 210.0, 600.0, 380.0]}]
        self.assertTrue(pipeline._attach_parallel_blocks(q.pk, blocks, vision_authorized=False))
        q.refresh_from_db()
        self.assertEqual(q.stem, "老师改好的题干文字")
        self.assertEqual(len(q.figures), 1)

    def test_attach_parallel_figures_async_reuses_in_flight_mineru_ahead(self):
        from . import figure_jobs
        from .models import FigureJob

        paper = self._vision_direct_paper("如图，在三角形ABC中，求角A的大小。")
        blocks = [{"type": "image", "page_idx": 0, "bbox": [300.0, 210.0, 600.0, 380.0]}]

        class Ahead:
            def __init__(self, rev):
                self.revision = rev
                self.cancelled = False
                self.calls = 0
                self.thread = type("Thread", (), {"is_alive": staticmethod(lambda: self.calls < 2)})()

            def cancel(self):
                self.cancelled = True

            def wait(self, timeout=None, **kwargs):
                self.calls += 1
                return None if self.calls == 1 else blocks

        ahead = Ahead(int((paper.processing_plan or {}).get("revision", 0)))
        with figure_jobs.async_mode(True):
            self.assertFalse(pipeline.attach_parallel_figures(paper, ahead))
        self.assertFalse(ahead.cancelled)
        job = FigureJob.objects.get(paper=paper, kind=FigureJob.Kind.MINERU_FOLLOWUP)
        self.assertEqual(job.status, FigureJob.Status.QUEUED)

        with mock.patch.object(
            pipeline, "request_extract_file_from_pool", side_effect=AssertionError("must reuse ahead")
        ):
            figure_jobs.process_pending()
        job.refresh_from_db()
        self.assertEqual(job.status, FigureJob.Status.DONE)
        q = paper.questions.get()
        self.assertEqual(len(q.figures), 1)
        self.assertEqual(q.figures[0]["bbox"], [300.0, 210.0, 600.0, 380.0])

    def test_single_unnumbered_phone_screenshot_filters_dark_ui_box_in_mineru_fallback(self):
        img = Image.new("RGB", (900, 1200), "white")
        draw = ImageDraw.Draw(img)
        draw.rectangle((0, 0, 900, 420), fill=(10, 10, 12))
        draw.polygon([(280, 900), (620, 900), (450, 680)], outline=(20, 20, 20), width=4)
        buf = io.BytesIO()
        img.save(buf, format="PNG")
        res = self.upload({"phone_mineru.png": buf.getvalue()}, enhance="0", parse_mode="mineru")
        self.assertEqual(res.status_code, 201, res.content)
        paper = Paper.objects.get(pk=res.json()["paper"]["id"])
        folder = self.temp / str(paper.id)
        mineru_zip(
            folder / "mineru_result.zip",
            [
                {"type": "text", "page_idx": 0, "bbox": [30, 15, 420, 45], "text": "16:57 5G 164KB/s"},
                {"type": "image", "page_idx": 0, "bbox": [10, 10, 990, 330]},
                {
                    "type": "text",
                    "page_idx": 0,
                    "bbox": [40, 430, 920, 520],
                    "text": "如图，在三角形ABC中，求角A的大小。",
                },
                {"type": "image", "page_idx": 0, "bbox": [250, 540, 750, 820]},
            ],
        )
        pipeline.parse(paper)
        paper.refresh_from_db()
        with (
            mock.patch.object(pipeline.imaging, "trim_regions", side_effect=lambda regions, _load: regions),
            mock.patch.object(pipeline, "locate_missing", return_value=[]),
        ):
            pipeline.segment_paper(paper)
        q = paper.questions.get()
        self.assertGreater(q.regions[0]["bbox"][1], 350.0)
        self.assertEqual(len(q.figure_candidates), 1)
        self.assertEqual(q.figure_candidates[0]["bbox"], [250.0, 540.0, 750.0, 820.0])

    def test_unboxed_multi_prompt_and_parser_detect_figures_without_blue_boxes(self):
        unboxed = readers.multi_transcribe_prompt(1, with_figures=True, has_candidate_boxes=False)
        self.assertIn("没有预先画蓝色候选框", unboxed)
        self.assertNotIn('没有蓝框就写"无"', unboxed)
        self.assertIn("缺图", unboxed)

        boxed = readers.multi_transcribe_prompt(1, with_figures=True, has_candidate_boxes=True)
        self.assertIn("图中蓝色框和编号标出的是候选配图", boxed)
        self.assertNotIn('没有蓝框就写"无"', boxed)

        for tag_value, expected in [
            ("缺图", True),
            ("有图", True),
            ("有配图", True),
            ("无", False),
            ("无配图", False),
            ("没有图", False),
        ]:
            parsed = readers.parse_reading(
                f"【内容类型】练习题\n【题号】1\n【题型】解答题\n【题干】\n求蓝色面积？\n【配图】{tag_value}", 1
            )
            self.assertEqual(parsed["missing_figure"], expected, tag_value)

    def test_single_image_dark_bg_colored_area_keeps_async_mineru_and_refreshes_both_sides(self):
        from . import figure_jobs
        from .models import FigureJob

        # 竖屏手机截图：顶部纯黑状态栏 + 深青绿背景奥数题（白线几何图 + 蓝色阴影），题干不含「如图」
        img = Image.new("RGB", (1080, 2200), (15, 70, 68))
        draw = ImageDraw.Draw(img)
        draw.rectangle((0, 0, 1080, 220), fill=(10, 10, 12))
        draw.text((40, 35), "17:38  5G", fill=(235, 235, 235))
        draw.polygon([(220, 1650), (540, 1650), (540, 1220)], fill=(45, 138, 228), outline=(245, 245, 245), width=5)
        draw.polygon([(220, 1650), (860, 1650), (540, 1020)], outline=(245, 245, 245), width=5)
        buf = io.BytesIO()
        img.save(buf, format="PNG")

        with mock.patch.dict("os.environ", {"MINERU_TOKEN": "t", "MINIMAX_API_KEY": "k"}):
            res = self.upload({"Screenshot_phone.png": buf.getvalue()}, enhance="0", parse_mode="auto", allow_cloud="1")
        self.assertEqual(res.status_code, 201, res.content)
        paper = Paper.objects.get(pk=res.json()["paper"]["id"])
        self.assertEqual(paper.processing_plan["mode"], "vision_direct")

        q = paper.questions.get()
        q.stem = "小学奥数题\n\n$AB = AC$，$CD = 15$，$EC = 10$，求蓝色面积？\n\n已知三角形 $ABC$ 是等腰直角三角形"
        q.state = Question.State.GREEN
        q.read_a = {"stem": q.stem, "missing_figure": False, "figures": {}, "figure_descriptions": []}
        q.save()

        blocks = [
            {"type": "text", "page_idx": 0, "bbox": [30.0, 15.0, 220.0, 48.0], "text": "17:38"},
            {"type": "text", "page_idx": 0, "bbox": [780.0, 15.0, 960.0, 48.0], "text": "98%"},
            {"type": "image", "page_idx": 0, "bbox": [0.0, 0.0, 1000.0, 95.0]},
            {"type": "text", "page_idx": 0, "bbox": [60.0, 220.0, 940.0, 380.0], "text": "AB=AC, CD=15, 求蓝色面积？"},
            {"type": "image", "page_idx": 0, "bbox": [160.0, 440.0, 840.0, 790.0]},
        ]

        class Ahead:
            def __init__(self, rev):
                self.revision = rev
                self.cancelled = False
                self.calls = 0
                self.thread = type("Thread", (), {"is_alive": staticmethod(lambda: self.calls < 2)})()

            def cancel(self):
                self.cancelled = True

            def wait(self, timeout=None, **kwargs):
                self.calls += 1
                return None if self.calls == 1 else blocks

        ahead = Ahead(int((paper.processing_plan or {}).get("revision", 0)))
        with figure_jobs.async_mode(True):
            pipeline.attach_parallel_figures(paper, ahead)
        self.assertFalse(ahead.cancelled, "含蓝色面积等视觉提示的单图不能提前取消后台 MinerU")
        job = FigureJob.objects.get(paper=paper, kind=FigureJob.Kind.MINERU_FOLLOWUP)
        self.assertEqual(job.status, FigureJob.Status.QUEUED)

        with (
            mock.patch.object(
                pipeline, "request_extract_file_from_pool", side_effect=AssertionError("must reuse ahead")
            ),
            mock.patch.object(pipeline.readers, "primary_engine", return_value=None),
        ):
            figure_jobs.process_pending()

        job.refresh_from_db()
        self.assertEqual(job.status, FigureJob.Status.DONE)
        q.refresh_from_db()
        # 右侧：暗底几何图必须保留并挂上，顶部纯黑状态栏图块被滤掉
        self.assertEqual(len(q.figures), 1)
        self.assertEqual(q.figures[0]["bbox"], [160.0, 440.0, 840.0, 790.0])
        # 左侧：收窄后的题目范围必须剔除顶部 17:38 / 98% 状态栏，只框出题干与几何图
        self.assertEqual(len(q.regions), 1)
        self.assertGreater(q.regions[0]["bbox"][1], 180.0)
        self.assertLess(q.regions[0]["bbox"][3], 850.0)

    def test_attach_parallel_blocks_preserves_blocked_missing_when_all_boxes_excluded(self):
        img = Image.new("RGB", (900, 1200), "white")
        draw = ImageDraw.Draw(img)
        draw.rectangle((0, 0, 900, 320), fill=(10, 10, 12))
        buf = io.BytesIO()
        img.save(buf, format="PNG")
        with mock.patch.dict("os.environ", {"MINERU_TOKEN": "t", "MINIMAX_API_KEY": "k"}):
            res = self.upload({"phone_only_dark.png": buf.getvalue()}, enhance="0", parse_mode="auto", allow_cloud="1")
        paper = Paper.objects.get(pk=res.json()["paper"]["id"])
        q = paper.questions.get()
        q.stem = "求蓝色面积？"
        q.read_a = {"stem": q.stem, "missing_figure": True, "figures": {}, "figure_descriptions": []}
        q.state = Question.State.YELLOW
        q.save()

        blocks = [{"type": "image", "page_idx": 0, "bbox": [0.0, 0.0, 1000.0, 240.0]}]
        attached = pipeline._attach_parallel_blocks(q.pk, blocks, vision_authorized=False)
        self.assertFalse(attached)
        q.refresh_from_db()
        self.assertEqual(q.figures, [])
        self.assertEqual(q.figure_review.get("status"), "blocked_missing")
