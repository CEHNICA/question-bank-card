"""豆包多题截图切块脚本与 Skill 发现一致性测试。"""

from __future__ import annotations

import importlib.util
import io
import json
import sys
import tempfile
import time
from contextlib import redirect_stdout
from pathlib import Path
from unittest import TestCase

from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parents[2]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import tiyouju_cli as cli  # noqa: E402

SCRIPT_PATH = ROOT / "skills" / "tiyouju" / "scripts" / "doubao_multiquestion_cards.py"


def _load_script_module():
    spec = importlib.util.spec_from_file_location("doubao_multiquestion_cards", SCRIPT_PATH)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    prev_bytecode = sys.dont_write_bytecode
    # NOTE: 避免在 skills/tiyouju/scripts/ 下生成 __pycache__，否则会破坏打包资源清单洁净度测试
    sys.dont_write_bytecode = True
    try:
        spec.loader.exec_module(module)
    finally:
        sys.dont_write_bytecode = prev_bytecode
    return module


def _make_highlight_screenshot(
    size: tuple[int, int],
    rects: list[tuple[int, int, int, int]],
    *,
    bg: tuple[int, int, int] = (145, 148, 152),
    card_fill: tuple[int, int, int] = (242, 245, 248),
) -> Image.Image:
    """合成带暗灰纸面底色、亮色圆角框和模拟文字线的豆包多题测试图。"""
    img = Image.new("RGB", size, bg)
    draw = ImageDraw.Draw(img)
    for x0, y0, x1, y1 in rects:
        radius = max(6, int(round(min(x1 - x0, y1 - y0) * 0.08)))
        draw.rounded_rectangle((x0, y0, x1, y1), radius=radius, fill=card_fill, outline=(255, 255, 255), width=2)
        # 在亮块内画若干细文字线条，模拟真实题干文字与数字圆标，避免纯色块过于理想化
        line_y = y0 + max(14, (y1 - y0) // 5)
        while line_y < y1 - 12:
            draw.line((x0 + 18, line_y, x1 - 18, line_y), fill=(70, 72, 76), width=2)
            line_y += max(18, (y1 - y0) // 4)
    return img


class DoubaoMultiquestionCardsTests(TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.mod = _load_script_module()

    def test_two_column_five_cards_order_and_cli_outputs(self) -> None:
        # 构造左列 2 块、右列 3 块的 720×960 经典双栏多题截图
        expected = [
            (40, 40, 340, 220),
            (40, 290, 340, 520),
            (380, 40, 680, 240),
            (380, 280, 680, 500),
            (380, 550, 680, 770),
        ]
        img = _make_highlight_screenshot((720, 960), expected)
        with tempfile.TemporaryDirectory() as tmp:
            src = Path(tmp) / "shot.png"
            out_dir = Path(tmp) / "split_dir"
            img.save(src)

            buf = io.StringIO()
            with redirect_stdout(buf):
                code = self.mod.main([str(src), "--out", str(out_dir), "--json"])
            self.assertEqual(code, 0)
            payload = json.loads(buf.getvalue())
            self.assertTrue(payload["ok"])
            self.assertEqual(payload["image_size"], [720, 960])
            self.assertEqual(len(payload["cards"]), 5)

            for card, (ex0, ey0, ex1, ey1) in zip(payload["cards"], expected):
                bx0, by0, bx1, by1 = card["bbox_px"]
                self.assertAlmostEqual(bx0, ex0, delta=12)
                self.assertAlmostEqual(by0, ey0, delta=12)
                self.assertAlmostEqual(bx1, ex1, delta=12)
                self.assertAlmostEqual(by1, ey1, delta=12)
                self.assertTrue((out_dir / card["crop"]).is_file())
                b1000 = card["bbox_1000"]
                self.assertEqual(len(b1000), 4)
                self.assertTrue(0 <= b1000[0] < b1000[2] <= 1000)
                self.assertTrue(0 <= b1000[1] < b1000[3] <= 1000)

            self.assertTrue((out_dir / "overlay.jpg").is_file())
            self.assertTrue((out_dir / "manifest.json").is_file())
            sheet_path = out_dir / "cards_contact_sheet.jpg"
            self.assertTrue(sheet_path.is_file())
            # 拼图必须包含每张裁片上方独立的标题栏高度（不覆盖裁片内容）
            with Image.open(sheet_path) as sheet:
                min_expected_h = 16 + len(expected) * (self.mod.CONTACT_SHEET_HEADER_H + 16)
                self.assertGreater(sheet.height, min_expected_h)

    def test_single_column_large_questions_keep_top_to_bottom_order(self) -> None:
        # 3 道单栏宽解答题（单块面积约 20%，中心轻微左右偏移，验证不漏检且不按伪双栏乱序）
        expected = [(40, 40, 660, 260), (60, 320, 690, 560), (35, 620, 650, 860)]
        img = _make_highlight_screenshot((720, 960), expected)
        boxes = self.mod.detect_cards(img)
        self.assertEqual(len(boxes), 3)
        ys = [b[1] for b in boxes]
        self.assertEqual(ys, sorted(ys))
        for (bx, by, bw, bh), (ex0, ey0, ex1, ey1) in zip(boxes, expected):
            self.assertAlmostEqual(bx, ex0, delta=14)
            self.assertAlmostEqual(by, ey0, delta=14)
            self.assertAlmostEqual(bx + bw, ex1, delta=14)
            self.assertAlmostEqual(by + bh, ey1, delta=14)

    def test_high_resolution_screenshot_scales_fast_and_maps_coordinates(self) -> None:
        # 1440×2880 现代手机高分截图，验证缩图检测后映射回原图且执行足够快
        expected = [(100, 180, 1340, 820), (100, 960, 1340, 1680), (100, 1820, 1340, 2520)]
        img = _make_highlight_screenshot((1440, 2880), expected)
        t0 = time.perf_counter()
        boxes = self.mod.detect_cards(img)
        elapsed = time.perf_counter() - t0
        self.assertEqual(len(boxes), 3)
        self.assertLess(elapsed, 4.0, f"高分图检测过慢：{elapsed:.2f}s")
        for (bx, by, bw, bh), (ex0, ey0, ex1, ey1) in zip(boxes, expected):
            self.assertAlmostEqual(bx, ex0, delta=24)
            self.assertAlmostEqual(by, ey0, delta=24)
            self.assertAlmostEqual(bx + bw, ex1, delta=24)
            self.assertAlmostEqual(by + bh, ey1, delta=24)

    def test_exif_orientation_transposed_before_detection(self) -> None:
        # 正向 600×900 竖图，故意旋转存储并写入 EXIF Orientation=6（顺时针 90° 显示）
        upright = _make_highlight_screenshot((600, 900), [(40, 60, 560, 340), (40, 420, 560, 740)])
        stored = upright.rotate(90, expand=True)  # 存成 900×600
        exif = stored.getexif()
        exif[274] = 6  # Orientation: Rotate 90 CW

        with tempfile.TemporaryDirectory() as tmp:
            src = Path(tmp) / "rotated.jpg"
            out_dir = Path(tmp) / "out"
            stored.save(src, exif=exif, quality=95)

            buf = io.StringIO()
            with redirect_stdout(buf):
                code = self.mod.main([str(src), "--out", str(out_dir), "--json"])
            self.assertEqual(code, 0)
            payload = json.loads(buf.getvalue())
            self.assertEqual(payload["image_size"], [600, 900])
            self.assertEqual(len(payload["cards"]), 2)

    def test_error_paths_return_nonzero_and_json_payload(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            missing = Path(tmp) / "missing.png"
            buf = io.StringIO()
            with redirect_stdout(buf):
                code = self.mod.main([str(missing), "--json"])
            self.assertEqual(code, 1)
            self.assertFalse(json.loads(buf.getvalue())["ok"])

            plain = Path(tmp) / "plain.png"
            Image.new("RGB", (600, 800), (240, 240, 240)).save(plain)
            buf2 = io.StringIO()
            with redirect_stdout(buf2):
                code2 = self.mod.main([str(plain), "--json"])
            self.assertEqual(code2, 1)
            self.assertFalse(json.loads(buf2.getvalue())["ok"])


class SkillConsistencyTests(TestCase):
    def test_multiquestion_topic_exposed_in_cli_mcp_and_docs(self) -> None:
        from tiyouju import startup
        from tiyouju.mcp import registry as mcp_registry

        self.assertIn("multiquestion", startup.SKILL_TOPICS)
        # 专项指南不应混入无参全量 GUIDE_FILES，避免拖大默认上下文
        self.assertNotIn("references/doubao-multiquestion.md", cli.GUIDE_FILES)

        skill_tool = next(tool for tool in cli.MCP_TOOLS if tool[0] == "skill_guide")
        self.assertIn("multiquestion", skill_tool[1])
        self.assertIn("export", skill_tool[1])
        self.assertIn("multiquestion", skill_tool[2]["properties"]["topic"]["enum"])

        self.assertIn("multiquestion", mcp_registry.CORE_INSTRUCTIONS)
        self.assertIn("multiquestion", mcp_registry.MCP_INSTRUCTIONS)

        parser = cli.build_parser()
        skill_parser = parser._subparsers._group_actions[0].choices["skill"]  # noqa: SLF001
        topic_action = next(a for a in skill_parser._actions if "--topic" in a.option_strings)  # noqa: SLF001
        self.assertIn("multiquestion", topic_action.help or "")

    def test_doubao_multiquestion_doc_has_valid_upload_and_question_type_example(self) -> None:
        doc = (ROOT / "skills" / "tiyouju" / "references" / "doubao-multiquestion.md").read_text(encoding="utf-8")
        self.assertNotIn("split_dir\\shot.png", doc)
        self.assertIn('"question_type"', doc)

    def test_skill_md_keeps_comfortable_headroom_under_size_limit(self) -> None:
        skill_md = (ROOT / "skills" / "tiyouju" / "SKILL.md").read_bytes()
        self.assertLess(len(skill_md), 6500, f"SKILL.md 应保持充足余量，当前 {len(skill_md)} 字节")

    def test_auto_figure_cleanup_policy_consistent_across_skills_and_mcp(self) -> None:
        from tiyouju.mcp import registry as mcp_registry

        multiquestion_md = (ROOT / "skills" / "tiyouju" / "references" / "doubao-multiquestion.md").read_text(
            encoding="utf-8"
        )
        figure_md = (ROOT / "skills" / "tiyouju" / "references" / "figure-restoration.md").read_text(encoding="utf-8")

        self.assertIn("自动清洗线稿配图并挂入题卡", multiquestion_md)
        self.assertIn("无需用户提醒", multiquestion_md)
        self.assertIn("半透明高亮框底色与边缘泛光", figure_md)
        self.assertIn("默认自动清稿", mcp_registry.CORE_INSTRUCTIONS)
        self.assertIn("默认自动清稿", mcp_registry.MCP_INSTRUCTIONS)

        stale_passive_phrases = (
            "录卷默认保留原图",
            "默认只清图、不动题库",
            "在开头问一次是否清洗线稿配图",
            "在录题开头询问一次清稿",
            "在录题开头问一次是否清稿",
            "在录题开头问一次",
            "于录题开头问一次",
        )
        checked_docs = (
            ROOT / "skills" / "tiyouju" / "SKILL.md",
            ROOT / "skills" / "tiyouju" / "references" / "doubao-multiquestion.md",
            ROOT / "skills" / "tiyouju" / "references" / "figure-restoration.md",
            ROOT / "skills" / "tiyouju" / "references" / "intake-review.md",
            ROOT / "skills" / "tiyouju" / "references" / "question-workflow.md",
            ROOT / "skills" / "tiyouju" / "references" / "paper-export.md",
            ROOT / "skills" / "tiyouju" / "references" / "fast-intake.md",
        )
        for path in checked_docs:
            text = path.read_text(encoding="utf-8")
            for phrase in stale_passive_phrases:
                self.assertNotIn(phrase, text, f"{path.relative_to(ROOT)} 仍残留被动询问清稿表述：{phrase}")
        for phrase in stale_passive_phrases:
            self.assertNotIn(phrase, mcp_registry.CORE_INSTRUCTIONS)
            self.assertNotIn(phrase, mcp_registry.MCP_INSTRUCTIONS)
