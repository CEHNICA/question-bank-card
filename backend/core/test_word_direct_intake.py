"""Stage 1 tests: Word (.docx / .doc) dual-track direct reading, OMML/MathType, and answer splitting."""

from __future__ import annotations

import io
import json
import struct
import tempfile
import zipfile
from pathlib import Path
from unittest import mock

from django.test import RequestFactory, SimpleTestCase, TestCase, override_settings
from docx import Document
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.oxml import OxmlElement, parse_xml
from docx.oxml.ns import qn
from docx.shared import Mm
from PIL import Image

from . import library, library_solutions, printed_answers, views, word, word_extract, word_mtef, word_omml
from .models import LibrarySolution, Paper, PublishedQuestion, Question


def _png_bytes(color: tuple[int, int, int] = (20, 120, 220), size: tuple[int, int] = (96, 64)) -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", size, color).save(buf, format="PNG")
    return buf.getvalue()


def _build_ole2_single_stream(stream_name: str, payload: bytes) -> bytes:
    """Build a minimal valid 512-byte-sector MS-CFB (OLE2) container with one stream (>= 4096 padded or regular sector)."""
    # Force regular FAT stream (>= mini cutoff 4096 or set mini_cutoff=0) by setting mini_cutoff = 0!
    sector_size = 512
    num_stream_sects = max(1, (len(payload) + sector_size - 1) // sector_size)
    # Sector layout: 0 = FAT, 1 = Directory, 2..(2+num_stream_sects-1) = stream data
    header = bytearray(512)
    header[0:8] = b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1"
    struct.pack_into("<H", header, 0x1A, 3)  # DLL version 3
    struct.pack_into("<H", header, 0x1C, 0xFFFE)  # little-endian
    struct.pack_into("<H", header, 0x1E, 9)  # 512-byte sectors
    struct.pack_into("<H", header, 0x20, 6)  # 64-byte mini sectors
    struct.pack_into("<I", header, 0x2C, 1)  # 1 FAT sector
    struct.pack_into("<I", header, 0x30, 1)  # first dir sector = 1
    struct.pack_into("<I", header, 0x38, 0)  # mini_cutoff = 0 -> all streams in main FAT
    struct.pack_into("<I", header, 0x3C, 0xFFFFFFFE)  # no minifat
    struct.pack_into("<I", header, 0x40, 0)
    struct.pack_into("<I", header, 0x44, 0xFFFFFFFE)  # no extra difat
    struct.pack_into("<I", header, 0x48, 0)
    difat = [0] + [0xFFFFFFFF] * 108
    struct.pack_into("<109I", header, 0x4C, *difat)

    fat = [0xFFFFFFFF] * 128
    fat[0] = 0xFFFFFFFD  # FATSECT
    fat[1] = 0xFFFFFFFE  # Dir end
    for i in range(num_stream_sects):
        sec = 2 + i
        fat[sec] = (sec + 1) if i + 1 < num_stream_sects else 0xFFFFFFFE
    fat_bytes = struct.pack("<128I", *fat)

    dir_sec = bytearray(512)
    # Entry 0: Root Entry
    root_name = "Root Entry\x00".encode("utf-16-le")
    dir_sec[0 : len(root_name)] = root_name
    struct.pack_into("<H", dir_sec, 0x40, len(root_name))
    dir_sec[0x42] = 5  # root storage
    dir_sec[0x43] = 1
    struct.pack_into("<I", dir_sec, 0x44, 0xFFFFFFFF)
    struct.pack_into("<I", dir_sec, 0x48, 0xFFFFFFFF)
    struct.pack_into("<I", dir_sec, 0x4C, 1)  # child = entry 1
    struct.pack_into("<I", dir_sec, 0x74, 0xFFFFFFFE)
    struct.pack_into("<I", dir_sec, 0x78, 0)

    # Entry 1: Stream
    ent = bytearray(128)
    sname = (stream_name + "\x00").encode("utf-16-le")
    ent[0 : len(sname)] = sname
    struct.pack_into("<H", ent, 0x40, len(sname))
    ent[0x42] = 2  # stream
    ent[0x43] = 1
    struct.pack_into("<I", ent, 0x44, 0xFFFFFFFF)
    struct.pack_into("<I", ent, 0x48, 0xFFFFFFFF)
    struct.pack_into("<I", ent, 0x4C, 0xFFFFFFFF)
    struct.pack_into("<I", ent, 0x74, 2)  # start sector = 2
    struct.pack_into("<I", ent, 0x78, len(payload))
    dir_sec[128:256] = ent

    stream_padded = payload + b"\x00" * (num_stream_sects * sector_size - len(payload))
    return bytes(header) + fat_bytes + bytes(dir_sec) + stream_padded


class WordOptionSplitTests(SimpleTestCase):
    def _blocks(self, *texts: str) -> list[dict]:
        return [{"kind": "paragraph", "text": text, "images": []} for text in texts]

    def test_stem_letter_a_before_point_b_is_not_taken_as_option_a(self):
        stem, options, figures = word_extract._extract_stem_and_options(
            self._blocks("已知点 A. B 两点间的距离为 5，求 AB 的长。", "A. 3  B. 4  C. 5  D. 6")
        )
        self.assertEqual(stem, "已知点 A. B 两点间的距离为 5，求 AB 的长。")
        self.assertEqual(options, {"A": "3", "B": "4", "C": "5", "D": "6"})
        self.assertEqual(figures, [])

    def test_stem_sentence_ending_a_and_next_paragraph_options(self):
        stem, options, _figures = word_extract._extract_stem_and_options(
            self._blocks("求点 A．", "A. 3  B. 4  C. 5  D. 6")
        )
        self.assertEqual(stem, "求点 A．")
        self.assertEqual(options, {"A": "3", "B": "4", "C": "5", "D": "6"})

    def test_false_a_and_real_inline_options_in_same_paragraph(self):
        stem, options, _figures = word_extract._extract_stem_and_options(
            self._blocks("已知点 A. B 两点在抛物线上（ ） A. 3  B. 4  C. 5  D. 6")
        )
        self.assertEqual(stem, "已知点 A. B 两点在抛物线上（ ）")
        self.assertEqual(options, {"A": "3", "B": "4", "C": "5", "D": "6"})

    def test_options_across_paragraphs_still_split(self):
        stem, options, _figures = word_extract._extract_stem_and_options(
            self._blocks("下列结论正确的是（ ）", "A. 3", "B. 4", "C. 5", "D. 6")
        )
        self.assertEqual(stem, "下列结论正确的是（ ）")
        self.assertEqual(options, {"A": "3", "B": "4", "C": "5", "D": "6"})

    def test_image_options_with_bare_labels_still_split(self):
        blocks = [
            {"kind": "paragraph", "text": "下列图形中正确的是（ ）", "images": []},
            {"kind": "paragraph", "text": "A.", "images": [{"id": "img-a"}]},
            {"kind": "paragraph", "text": "B.", "images": [{"id": "img-b"}]},
            {"kind": "paragraph", "text": "C.", "images": [{"id": "img-c"}]},
            {"kind": "paragraph", "text": "D.", "images": [{"id": "img-d"}]},
        ]
        stem, options, figures = word_extract._extract_stem_and_options(blocks)
        self.assertEqual(stem, "下列图形中正确的是（ ）")
        self.assertEqual(options, {"A": "", "B": "", "C": "", "D": ""})
        self.assertEqual([fig["slot"] for fig in figures], ["A", "B", "C", "D"])

    def test_single_prose_a_never_creates_option_a(self):
        text = "已知集合 A. 是所有正整数的集合。"
        stem, options, figures = word_extract._extract_stem_and_options(self._blocks(text))
        self.assertEqual(stem, text)
        self.assertEqual(options, {})
        self.assertEqual(figures, [])


class OmmlAndMtefUnitTests(SimpleTestCase):
    def test_omml_converts_fractions_radicals_cases_and_vectors(self):
        ns = f'xmlns:m="{word_omml.OMML_NS}"'
        xml = (
            f"<m:oMath {ns}>"
            "<m:f><m:num><m:sSup><m:e><m:r><m:t>x</m:t></m:r></m:e><m:sup><m:r><m:t>2</m:t></m:r></m:sup></m:sSup></m:num>"
            "<m:den><m:rad><m:radPr><m:degHide m:val='1'/></m:radPr><m:deg/><m:e><m:r><m:t>α+1</m:t></m:r></m:e></m:rad></m:den></m:f>"
            "<m:r><m:t>≤</m:t></m:r>"
            "<m:acc><m:accPr><m:chr m:val='→'/></m:accPr><m:e><m:r><m:t>AB</m:t></m:r></m:e></m:acc>"
            "</m:oMath>"
        )
        latex, warns = word_omml.omml_xml_to_latex(xml)
        self.assertEqual(warns, [])
        self.assertIn(r"\frac{x^{2}}{\sqrt{\alpha+1}}", latex)
        self.assertIn(r"\leqslant", latex)
        self.assertIn(r"\overrightarrow{AB}", latex)

    def test_omml_script_follows_the_trailing_variable_not_the_whole_base(self):
        ns = f'xmlns:m="{word_omml.OMML_NS}"'
        xml = (
            f"<m:oMath {ns}>"
            "<m:sSup><m:e><m:r><m:t>(x) e</m:t></m:r></m:e><m:sup><m:r><m:t>-2</m:t></m:r></m:sup></m:sSup>"
            "<m:sSup><m:e><m:r><m:t>) r</m:t></m:r></m:e><m:sup><m:r><m:t>2</m:t></m:r></m:sup></m:sSup>"
            "<m:sSup><m:e><m:r><m:t>1+t</m:t></m:r></m:e><m:sup><m:r><m:t>2</m:t></m:r></m:sup></m:sSup>"
            "</m:oMath>"
        )
        latex, warns = word_omml.omml_xml_to_latex(xml)
        self.assertEqual(warns, [])
        self.assertIn(r"(x) e^{-2}", latex)
        self.assertIn(r") r^{2}", latex)
        self.assertIn(r"1+t^{2}", latex)
        self.assertNotIn(r"{(x) e}^{-2}", latex)

    def test_omml_converts_piecewise_cases_and_arc_groupchr(self):
        ns = f'xmlns:m="{word_omml.OMML_NS}"'
        xml = (
            f"<m:oMath {ns}>"
            "<m:d><m:dPr><m:begChr m:val='{'/><m:endChr m:val=''/></m:dPr>"
            "<m:e><m:eqArr>"
            "<m:e><m:r><m:t>x+1, x≥0</m:t></m:r></m:e>"
            "<m:e><m:r><m:t>-x, x&lt;0</m:t></m:r></m:e>"
            "</m:eqArr></m:e></m:d>"
            "<m:groupChr><m:groupChrPr><m:chr m:val='︵'/><m:pos m:val='top'/></m:groupChrPr>"
            "<m:e><m:r><m:t>AB</m:t></m:r></m:e></m:groupChr>"
            "</m:oMath>"
        )
        latex, _ = word_omml.omml_xml_to_latex(xml)
        self.assertIn(r"\begin{cases}", latex)
        self.assertIn(r"\overgroup{AB}", latex)

    def test_mtef_v5_ole_equation_converts_to_latex(self):
        # MTEF v5: \frac{\alpha}{\sqrt{2}}
        # Header: v=5, platform=1, product=0, ver=6, sub=0, "DSMT4\0", inline=0
        mtef = bytearray([5, 1, 0, 6, 0]) + b"DSMT4\x00" + bytearray([0])
        # LINE(1, opts=0) -> TMPL(3, opts=0, selector=11 fraction, var=0, topts=0)
        #   slot1 LINE(1, 0): CHAR(2, 0, typeface=4+128=132 Greek, mtcode=0x03B1 'α') END(0)
        #   slot2 LINE(1, 0): TMPL(3, 0, selector=10 radical, var=0, topts=0)
        #     slot1 LINE(1, 0): CHAR(2, 0, typeface=3+128=131, mtcode=ord('2')) END(0)
        #   END(0)  END(0)
        # END(0)  END(0)
        mtef += bytes([1, 0, 3, 0, 11, 0, 0])
        mtef += bytes([1, 0, 2, 0, 132]) + struct.pack("<H", 0x03B1) + bytes([0])
        mtef += bytes([1, 0, 3, 0, 10, 0, 0, 1, 0, 2, 0, 131]) + struct.pack("<H", ord("2")) + bytes([0, 0, 0])
        mtef += bytes([0, 0, 0])
        eq_header = struct.pack("<H", 28) + b"\x00" * 26
        ole = _build_ole2_single_stream("Equation Native", eq_header + bytes(mtef))
        latex = word_mtef.ole_equation_to_latex(ole)
        self.assertEqual(latex, r"\frac{\alpha}{\sqrt{2}}")

    def test_mtef_confidence_gate_rejects_garbled_and_empty_structures(self):
        # Non-empty but wrong conversions must NOT replace the original image.
        rejected = [
            "",
            "   ",
            "ă",  # mis-decoded private glyph / Latin extension
            "_2",  # dangling subscript, base lost
            "^{3}",  # dangling superscript
            r"\frac{}{2}",  # empty numerator
            r"\frac{a}{}",  # empty denominator
            r"\left(\right)",  # empty fence pair
            r"\left[  \right]",
            r"\frac{a}{b",  # unbalanced braces
        ]
        for bad in rejected:
            with self.subTest(bad=bad):
                self.assertFalse(word_mtef._plausible_latex(bad), bad)

        accepted = [
            "x^{2}+1",
            r"\frac{a}{b}",
            "f(x)",  # ordinary function call, not an empty shell
            r"\left(\frac{1}{2}\right)",
            r"\sqrt{2}\leqslant 3",
        ]
        for good in accepted:
            with self.subTest(good=good):
                self.assertTrue(word_mtef._plausible_latex(good), good)

    def test_unparseable_ole_returns_none_rather_than_garbage(self):
        # A valid OLE container whose Equation Native stream is truncated must
        # yield None so the extractor keeps the preview image + placeholder.
        ole = _build_ole2_single_stream("Equation Native", b"\x00" * 30)
        self.assertIsNone(word_mtef.ole_equation_to_latex(ole))
        self.assertIsNone(word_mtef.ole_equation_to_latex(b"not an ole file"))

    def test_mtef_confidence_gate_accepts_standalone_operators_and_degree(self):
        # Real MathType cases from xueke/学科网 papers: standalone comparison
        # operators, single-letter variables, t(h) and a lone degree symbol.
        for good in (">", "<", "=", "t", "l", "t(h)", r"^{\circ}"):
            with self.subTest(good=good):
                self.assertTrue(word_mtef._plausible_latex(good), good)
        for bad in (r"\left(\right)", "^{3}", "_2"):
            with self.subTest(bad=bad):
                self.assertFalse(word_mtef._plausible_latex(bad), bad)

    def test_mtef_xslt_resolves_in_frozen_layout_and_spec_bundles_it(self):
        import sys

        from .mtef_vendor.mtef import stream_mathml

        # Source layout: transform.xsl and XML catalog exist next to mtef package.
        self.assertTrue((stream_mathml._resolve_xslt_dir() / "transform.xsl").is_file())
        self.assertTrue(
            (stream_mathml._resolve_xslt_dir() / "xsl" / "fontmaps" / "xmlcatalog" / "catalog.xml").is_file()
        )

        # PyInstaller onedir layout: sys._MEIPASS/backend/core/mtef_vendor/mtef/xslt
        with tempfile.TemporaryDirectory() as tmp:
            bundled = Path(tmp) / "backend" / "core" / "mtef_vendor" / "mtef" / "xslt"
            bundled.mkdir(parents=True)
            (bundled / "transform.xsl").write_text("<xsl:stylesheet/>", encoding="utf-8")
            with mock.patch.object(sys, "_MEIPASS", tmp, create=True):
                self.assertEqual(stream_mathml._resolve_xslt_dir(), bundled)

        spec_text = (Path(__file__).resolve().parents[2] / "packaging" / "QuestionBankCard.spec").read_text(
            encoding="utf-8"
        )
        self.assertIn("backend/core/mtef_vendor/mtef/xslt", spec_text)


class WordFigureLayoutExtractTests(SimpleTestCase):
    def _save(self, doc: Document, name: str) -> Path:
        path = Path(tempfile.gettempdir()) / name
        doc.save(path)
        return path

    def test_centered_picture_carries_align_and_source_width_mm(self):
        doc = Document()
        p = doc.add_paragraph("1. 如图所示，求图形面积。")
        p.alignment = WD_ALIGN_PARAGRAPH.CENTER
        p.add_run().add_picture(io.BytesIO(_png_bytes()), width=Mm(40), height=Mm(30))
        res = word_extract.extract_docx(self._save(doc, "layout-center.docx"))
        self.assertEqual(len(res["questions"]), 1)
        fig = res["questions"][0]["figures"][0]
        self.assertEqual(fig["align"], "center")
        self.assertAlmostEqual(fig["width_mm"], 40.0, delta=0.2)
        self.assertNotIn("row_group", fig)

    def test_two_pictures_same_paragraph_share_row_group(self):
        doc = Document()
        p = doc.add_paragraph("1. 如图，甲、乙两个示意图。")
        run = p.add_run()
        run.add_picture(io.BytesIO(_png_bytes()), width=Mm(25), height=Mm(20))
        run.add_picture(io.BytesIO(_png_bytes()), width=Mm(25), height=Mm(20))
        res = word_extract.extract_docx(self._save(doc, "layout-rowgroup.docx"))
        figs = res["questions"][0]["figures"]
        self.assertEqual(len(figs), 2)
        self.assertTrue(figs[0]["row_group"])
        self.assertEqual(figs[0]["row_group"], figs[1]["row_group"])
        for fig in figs:
            self.assertAlmostEqual(fig["width_mm"], 25.0, delta=0.2)

    def test_default_left_paragraph_does_not_force_center_align(self):
        doc = Document()
        p = doc.add_paragraph("1. 如图所示。")
        p.add_run().add_picture(io.BytesIO(_png_bytes()), width=Mm(30), height=Mm(22))
        res = word_extract.extract_docx(self._save(doc, "layout-left.docx"))
        fig = res["questions"][0]["figures"][0]
        self.assertNotIn("align", fig)
        self.assertAlmostEqual(fig["width_mm"], 30.0, delta=0.2)

    def test_helpers_map_align_extent_and_wrap_side(self):
        from lxml import etree

        p = etree.fromstring(
            '<w:p xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:pPr><w:jc w:val="right"/></w:pPr></w:p>'
        )
        self.assertEqual(word_extract._paragraph_align(p), "right")

        anchor = etree.fromstring(
            '<wp:anchor xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing">'
            '<wp:positionH relativeFrom="column"><wp:align>left</wp:align></wp:positionH>'
            '<wp:wrapSquare wrapText="right"/></wp:anchor>'
        )
        self.assertEqual(word_extract._wrap_side(anchor), "right")

        inline = etree.fromstring(
            '<wp:inline xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing">'
            '<wp:extent cx="1440000" cy="1080000"/></wp:inline>'
        )
        w_mm, h_mm = word_extract._extent_mm(inline)
        self.assertAlmostEqual(w_mm, 40.0, delta=0.01)
        self.assertAlmostEqual(h_mm, 30.0, delta=0.01)


class WordSegmentationTests(SimpleTestCase):
    def _save(self, doc: Document, name: str) -> Path:
        path = Path(tempfile.gettempdir()) / name
        doc.save(path)
        return path

    def test_notice_numbered_items_not_treated_as_questions(self):
        doc = Document()
        doc.add_paragraph("注意事项：")
        doc.add_paragraph("1．共6页，满分120分，时长120分钟．")
        doc.add_paragraph("2．答题前将密封线内的项目填写清楚．")
        doc.add_paragraph("一、选择题（每小题3分）")
        doc.add_paragraph("1. 下列图形中是轴对称图形的是（  ）")
        doc.add_paragraph("A. 甲  B. 乙  C. 丙  D. 丁")
        res = word_extract.extract_docx(self._save(doc, "seg-notice.docx"))
        self.assertEqual([q["number"] for q in res["questions"]], [1])
        self.assertNotIn("密封线", res["questions"][0]["stem"])

    def test_stem_enumeration_items_merge_into_current_question(self):
        doc = Document()
        doc.add_paragraph("三、解答题")
        doc.add_paragraph("17．某社团计划开展竞赛活动。")
        doc.add_paragraph("1．本次竞赛满分为10分；")
        doc.add_paragraph("2．得分情况只有7分、8分、9分、10分。")
        doc.add_paragraph("（1）求甲组的平均分。")
        res = word_extract.extract_docx(self._save(doc, "seg-enumeration.docx"))
        self.assertEqual([q["number"] for q in res["questions"]], [17])
        stem = res["questions"][0]["stem"]
        self.assertIn("本次竞赛满分为10分", stem)
        self.assertIn("得分情况只有7分", stem)

    def test_image_only_options_infer_choice_type(self):
        # 选项是纯图片（A–D 槽位各挂一图、选项文本为空），仍应判为选择题；
        # 题干没有多选线索时按单选处理。
        figures = [{"slot": letter} for letter in "ABCD"]
        single = word_extract._infer_word_question_type(
            "一、选择题", None, "下列图象中不能表示 y 是函数的是（  ）", {}, figures, ""
        )
        self.assertEqual(single, "single_choice")
        multiple = word_extract._infer_word_question_type(
            "一、选择题", None, "下列结论中，有多项符合要求的是（  ）", {}, figures, ""
        )
        self.assertEqual(multiple, "multiple_choice")

    def test_bracketed_numbered_answer_tags_split_chapter_and_bind_answers(self):
        # Question-bank export (e.g. 学科网 青州卷) repeats paper header before an
        # answer tail delimited by【N题答案】, where solution steps use 1．/2．numbers.
        doc = Document()
        doc.add_paragraph("一、选择题")
        for i in range(1, 6):
            doc.add_paragraph(f"{i}. 题目{i}题干")
            doc.add_paragraph("A. 甲  B. 乙  C. 丙  D. 丁")
        # repeated header block just before answer tags must not cut Q5
        doc.add_paragraph("注意事项：")
        doc.add_paragraph("一、选择题")
        for i in range(1, 6):
            doc.add_paragraph(f"【{i}题答案】")
            doc.add_paragraph(f"【答案】{'ABCAB'[i - 1]}")
            if i == 5:
                doc.add_paragraph("【解析】解：第一步推导；")
                doc.add_paragraph("2．第二步得出结论；")
        res = word_extract.extract_docx(self._save(doc, "seg-tag-answers.docx"))
        self.assertEqual([q["number"] for q in res["questions"]], [1, 2, 3, 4, 5])
        self.assertEqual([q.get("answer") for q in res["questions"]], list("ABCAB"))
        q5 = res["questions"][-1]
        self.assertIn("第一步推导", str(q5.get("analysis") or ""))
        self.assertIn("2．第二步得出结论", str(q5.get("analysis") or ""))
        self.assertNotIn("【5题答案】", str(q5.get("stem") or ""))


class WordFormulaDisplaySizeTests(SimpleTestCase):
    """旧公式原图按 Word 的显示尺寸渲染、裁白边，并把【公式N】序号带给前端。"""

    def test_object_display_pt_reads_dxa_orig_and_shape_style(self):
        from lxml import etree

        dxa_obj = etree.fromstring(
            '<w:object xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" '
            'xmlns:v="urn:schemas-microsoft-com:vml" '
            'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" '
            'w:dxaOrig="4154" w:dyaOrig="337">'
            '<v:shape style="width:207.75pt;height:16.9pt"><v:imagedata r:id="rId1"/></v:shape></w:object>'
        )
        self.assertEqual(word_extract._object_display_pt(dxa_obj), (207.7, 16.85))

        style_obj = etree.fromstring(
            '<w:object xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" '
            'xmlns:v="urn:schemas-microsoft-com:vml" '
            'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
            '<v:shape style="width:28.1pt;height:13.6pt"><v:imagedata r:id="rId2"/></v:shape></w:object>'
        )
        self.assertEqual(word_extract._object_display_pt(style_obj), (28.1, 13.6))

        bare = etree.fromstring(
            '<w:object xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" '
            'xmlns:v="urn:schemas-microsoft-com:vml" '
            'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
            '<v:shape><v:imagedata r:id="rId3"/></v:shape></w:object>'
        )
        self.assertEqual(word_extract._object_display_pt(bare), (0.0, 0.0))

    def test_scan_object_sizes_maps_preview_media_to_word_size(self):
        from lxml import etree

        root = etree.fromstring(
            '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" '
            'xmlns:v="urn:schemas-microsoft-com:vml" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
            "<w:body><w:p><w:r>"
            '<w:object w:dxaOrig="4154" w:dyaOrig="337"><v:shape><v:imagedata r:id="rIdA"/></v:shape></w:object>'
            '<w:object w:dxaOrig="229" w:dyaOrig="198"><v:shape><v:imagedata r:id="rIdB"/></v:shape></w:object>'
            "</w:r></w:p></w:body></w:document>"
        )
        reader = word_extract._DocxContentReader(None, {"rIdA": "media/eq1.wmf", "rIdB": "media/eq2.wmf"}, None)
        reader.scan_object_sizes(root)
        self.assertEqual(reader._meta_display["word/media/eq1.wmf"], (207.7, 16.85))
        self.assertEqual(reader._meta_display["word/media/eq2.wmf"], (11.45, 9.9))

    def test_trim_white_margins_crops_padding_and_keeps_ink(self):
        buf = io.BytesIO()
        img = Image.new("RGB", (1600, 600), (255, 255, 255))
        for x in range(200, 600):
            for y in range(300, 340):
                img.putpixel((x, y), (10, 10, 10))
        img.save(buf, format="PNG")
        trimmed = word_extract._trim_white_margins(buf.getvalue())
        self.assertIsNotNone(trimmed)
        data, width, height = trimmed
        # 400×40 的墨迹 + 四周各 1px 留白；不再保留 1600×600 的白边画布。
        self.assertEqual((width, height), (402, 42))
        with Image.open(io.BytesIO(data)) as out:
            self.assertEqual(out.size, (402, 42))
            self.assertEqual(out.getpixel((0, 0)), (255, 255, 255))
            self.assertLess(sum(out.getpixel((200, 20))), 120)

    def test_trim_white_margins_returns_none_for_blank_canvas(self):
        buf = io.BytesIO()
        Image.new("RGB", (64, 64), (255, 255, 255)).save(buf, format="PNG")
        self.assertIsNone(word_extract._trim_white_margins(buf.getvalue()))

    def test_content_figure_exposes_formula_display_meta_without_changing_hash(self):
        base = {"slot": "stem", "page_idx": 0, "bbox": [1, 2, 3, 4], "source": "manual", "word_asset": "fig_x.png"}
        shown = library._content_figure({**base, "formula_seq": 3, "display_w_pt": 207.7, "display_h_pt": 16.85})
        self.assertEqual(shown["formula_seq"], 3)
        self.assertEqual(shown["display_w_pt"], 207.7)
        self.assertEqual(shown["display_h_pt"], 16.85)
        # 显示元数据不进版本身份：加不加这些字段，内容哈希一致。
        self.assertEqual(
            library.content_hash({"figures": [library._content_figure(base)]}),
            library.content_hash({"figures": [shown]}),
        )
        # 非法值不透出
        bad = library._content_figure({**base, "formula_seq": True, "display_w_pt": -1, "display_h_pt": "x"})
        self.assertNotIn("formula_seq", bad)
        self.assertNotIn("display_w_pt", bad)
        self.assertNotIn("display_h_pt", bad)


class WordDirectIntakeTests(TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.folder = Path(temporary.name)
        config = override_settings(DATA_ROOT=self.folder)
        config.enable()
        self.addCleanup(config.disable)
        self.factory = RequestFactory()

    def test_docx_stem_point_a_not_misread_as_option_a(self):
        path = self.folder / "point-a.docx"
        doc = Document()
        doc.add_paragraph("1. 已知点 A. B 两点间的距离为 5，求 AB 的长。")
        doc.add_paragraph("A. 3  B. 4  C. 5  D. 6")
        doc.save(path)

        result = word_extract.extract_docx(path)
        question = result["questions"][0]
        self.assertEqual(question["stem"], "已知点 A. B 两点间的距离为 5，求 AB 的长。")
        self.assertEqual(question["options"], {"A": "3", "B": "4", "C": "5", "D": "6"})

    def _build_rich_exam_docx(self, path: Path) -> tuple[bytes, bytes]:
        """Build a synthetic multi-question .docx with OMML, option table, stem figure, inline answer, and answer chapter with solution figure."""
        doc = Document()
        doc.add_paragraph("2026 学年高一数学周测卷")
        doc.add_paragraph("注意事项：1. 答题前请填写姓名与班级，本试卷共 150 分，考试时间 120 分钟。")

        doc.add_paragraph("一、选择题（本题共 2 小题，每小题 5 分）")
        p1 = doc.add_paragraph("1. （2025·海淀期中）已知集合 ")
        p1._p.append(parse_xml(f'<m:oMath xmlns:m="{word_omml.OMML_NS}"><m:r><m:t>A={{1,2}}</m:t></m:r></m:oMath>'))
        p1.add_run("，则子集个数为（ ）")
        # 1x4 option layout table
        tbl = doc.add_table(rows=1, cols=4)
        for idx, txt in enumerate(("A. 1", "B. 2", "C. 3", "D. 4")):
            tbl.rows[0].cells[idx].text = txt
        doc.add_paragraph("【答案】D【分析】集合含 2 个元素。【详解】子集个数为 $2^2=4$。")

        p2 = doc.add_paragraph("2. 如图所示，在 △ABC 中，下列结论正确的是（ ）")
        q2_fig = _png_bytes((200, 40, 40), (120, 80))
        doc.add_paragraph().add_run().add_picture(io.BytesIO(q2_fig))
        doc.add_paragraph("A. AB=AC\tB. BC=AC\tC. ∠A=90°\tD. ∠B=60°")

        doc.add_paragraph("二、填空题")
        p3 = doc.add_paragraph("3. 计算：")
        p3._p.append(
            parse_xml(
                f'<m:oMath xmlns:m="{word_omml.OMML_NS}">'
                "<m:f><m:num><m:r><m:t>1</m:t></m:r></m:num><m:den><m:r><m:t>2</m:t></m:r></m:den></m:f>"
                "</m:oMath>"
            )
        )
        r_blank = p3.add_run("      ")
        r_blank.underline = True
        p3.add_run("。")

        doc.add_paragraph("三、解答题")
        doc.add_paragraph("4. 已知函数 $f(x)=x^2$。\n(1) 求 $f(2)$；\n(2) 求单调递增区间。")

        # End-of-document answer chapter
        doc.add_paragraph("参考答案与解析")
        doc.add_paragraph("2. C\n【解析】由原图几何关系得 ∠A=90°。")
        doc.add_paragraph("3. 【答案】$\\frac{1}{2}$")
        doc.add_paragraph("4. 解：(1) $f(2)=4$；(2) 单调递增区间为 $[0,+\\infty)$。")
        sol_fig = _png_bytes((30, 160, 80), (140, 90))
        doc.add_paragraph().add_run().add_picture(io.BytesIO(sol_fig))

        doc.save(path)
        return q2_fig, sol_fig

    def test_symbol_font_runs_keep_math_glyphs_and_warn_unknown(self):
        path = self.folder / "symbols.docx"
        doc = Document()
        p = doc.add_paragraph("1. 符号：")
        for code in ("F0D6", "F0E5", "F0F2", "F0D0", "F05E", "F0C9", "F0A0", "F0A6", "F0A7", "F0FF"):
            run = p.add_run(" ")
            sym = OxmlElement("w:sym")
            sym.set(qn("w:font"), "Symbol")
            sym.set(qn("w:char"), code)
            run._r.append(sym)
        for code in ("222E", "224C"):
            run = p.add_run(" ")
            sym = OxmlElement("w:sym")
            sym.set(qn("w:font"), "Cambria Math")
            sym.set(qn("w:char"), code)
            run._r.append(sym)
        p.add_run(" 请核对。")
        doc.save(path)
        result = word_extract.extract_docx(path)
        stem = result["questions"][0]["stem"]
        for glyph in ("√", "∑", "∫", "∠", "⊥", "⊃", "€", "ƒ", "♣", "∮", "≌"):
            self.assertIn(glyph, stem)
        self.assertTrue(any("Symbol F0FF" in warning for warning in result["warnings"]))

    def test_unsupported_omml_element_surfaces_a_warning(self):
        path = self.folder / "omml-warning.docx"
        doc = Document()
        p = doc.add_paragraph("1. 已知 ")
        p._p.append(parse_xml(f'<m:oMath xmlns:m="{word_omml.OMML_NS}"><m:unknown/></m:oMath>'))
        p.add_run(" 求值。")
        doc.save(path)
        result = word_extract.extract_docx(path)
        self.assertTrue(any("公式" in warning for warning in result["warnings"]))

    def test_wingdings_arrow_is_not_silently_dropped(self):
        path = self.folder / "wingdings.docx"
        doc = Document()
        p = doc.add_paragraph("1. 菜单：Home")
        run = p.add_run(" ")
        sym = OxmlElement("w:sym")
        sym.set(qn("w:font"), "Wingdings 3")
        sym.set(qn("w:char"), "F07D")
        run._r.append(sym)
        p.add_run(" Paragraph")
        doc.save(path)
        result = word_extract.extract_docx(path)
        stem = result["questions"][0]["stem"]
        self.assertIn("▸", stem)
        self.assertIn("Home", stem)
        self.assertIn("Paragraph", stem)

    def test_docx_direct_intake_zero_office_fallback_and_publish_with_solution_figure(self):
        docx_path = self.folder / "exam.docx"
        q2_fig_bytes, sol_fig_bytes = self._build_rich_exam_docx(docx_path)

        upload = io.BytesIO(docx_path.read_bytes())
        upload.name = "周测卷.docx"
        request = self.factory.post("/api/papers", {"file": upload}, HTTP_X_QB_REQUEST="1")

        # Simulate a machine with NO Word, NO WPS, and NO cloud/LLM credentials
        with (
            mock.patch("core.word._com_convert", side_effect=RuntimeError("no office installed")),
            mock.patch("core.views.readers.configured", return_value=False),
            mock.patch("core.views._reading_ready", return_value=False),
            mock.patch("core.pipeline.request_extract_file_from_pool") as cloud_mock,
        ):
            response = views.papers(request)

        self.assertEqual(response.status_code, 201, response.content)
        cloud_mock.assert_not_called()

        paper = Paper.objects.get()
        self.assertEqual(paper.status, Paper.Status.READY)
        self.assertTrue(paper.processing_plan.get("word_direct"))
        self.assertEqual(paper.processing_plan.get("evidence_source"), "html_fallback")
        self.assertTrue(Path(paper.render_path).is_file())
        self.assertGreaterEqual(len(paper.pages), 1)

        cards = list(paper.questions.order_by("number"))
        self.assertEqual([c.number for c in cards], [1, 2, 3, 4])

        # Q1: OMML + origin split + option table + inline answer/analysis stripped from stem
        q1, q2, q3, q4 = cards
        self.assertEqual(q1.question_type, "single_choice")
        self.assertEqual(q1.origin, "2025·海淀期中")
        self.assertIn(r"A=\{1,2\}", q1.stem)
        self.assertNotIn("【答案】", q1.stem)
        self.assertEqual(q1.options["D"], "4")
        self.assertEqual(q1.answer, "D")
        self.assertIn("【分析】", q1.analysis)
        self.assertIn("【详解】", q1.analysis)
        self.assertEqual(q1.state, Question.State.GREEN, q1.flags)
        self.assertFalse(q1.approved, "必须先进录题审核页等人眼确认，绝不自动通过")

        # Q2: stem figure bound losslessly, chapter answer C & analysis attached
        self.assertEqual(len(q2.figures), 1)
        self.assertEqual(q2.figures[0]["slot"], "stem")
        # 原卷显示宽度随图入库（来自 docx extent），不再退回默认巨图。
        self.assertIn("width_mm", q2.figures[0])
        self.assertGreater(q2.figures[0]["width_mm"], 20.0)
        self.assertNotIn("align", q2.figures[0])
        self.assertEqual(q2.answer, "C")
        self.assertIn("几何关系", q2.analysis)
        self.assertEqual(q2.state, Question.State.GREEN, q2.flags)

        # Q3: underlined whitespace converted to ______ fill_blank + OMML \frac{1}{2}
        self.assertEqual(q3.question_type, "fill_blank")
        self.assertIn("______", q3.stem)
        self.assertIn(r"\frac{1}{2}", q3.stem)
        self.assertEqual(q3.answer, r"$\frac{1}{2}$")
        self.assertEqual(q3.state, Question.State.GREEN, q3.flags)

        # Q4: free_response worked solution + solution figure NOT mixed into student stem figures!
        self.assertEqual(q4.question_type, "free_response")
        self.assertEqual(q4.figures, [])
        self.assertIn("单调递增区间", q4.analysis)
        q4_json = views.question_json(q4)
        self.assertEqual(q4_json["solution_figure_count"], 1)

        # Approve Q4 on review page -> publishes PublishedQuestion + materializes LibrarySolution with solution image!
        approve_req = self.factory.post(
            "/", json.dumps({"approved": True}), content_type="application/json", HTTP_X_QB_REQUEST="1"
        )
        approve_res = views.question_action(approve_req, q4.pk, "approve")
        self.assertEqual(approve_res.status_code, 200, approve_res.content)
        pub4 = PublishedQuestion.objects.get(question=q4, status=PublishedQuestion.Status.PUBLISHED)
        sol_id = (pub4.extras or {}).get("solution_id")
        self.assertTrue(sol_id, "解析配图在通过入库时应自动生成正式题库 LibrarySolution")
        sol_row = LibrarySolution.objects.get(pk=sol_id)
        self.assertEqual(len(sol_row.figures), 1)
        captured_imgs = library_solutions.capture_images(sol_row)
        self.assertEqual(len(captured_imgs), 1)
        with Image.open(io.BytesIO(captured_imgs[0]["bytes"])) as im:
            self.assertEqual(im.size, (140, 90))

    def test_vector_drawing_ole_fallback_and_answer_mismatch_mark_yellow_flags(self):
        docx_path = self.folder / "edge_cases.docx"
        doc = Document()
        doc.add_paragraph("一、解答题")
        # Q1: Word vector line-art geometry shape (v:line inside w:pict)
        p1 = doc.add_paragraph("1. 如图，用线段拼成的几何图形中，求 x。")
        p1._p.append(
            parse_xml(
                '<w:r xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" '
                'xmlns:v="urn:schemas-microsoft-com:vml">'
                '<w:pict><v:line from="0,0" to="50pt,50pt"/></w:pict></w:r>'
            )
        )
        # Q2: Ancient unsupported OLE equation with preview image preserved
        p2 = doc.add_paragraph("2. 化简古董公式：")
        doc.save(docx_path)

        # Inject a fake ancient OLE object + preview PNG into Q2 via zipfile modification
        preview_png = _png_bytes((90, 60, 180), (60, 30))
        patched_path = self.folder / "edge_cases_patched.docx"
        with zipfile.ZipFile(docx_path, "r") as zin, zipfile.ZipFile(patched_path, "w") as zout:
            for item in zin.infolist():
                raw = zin.read(item.filename)
                if item.filename == "word/_rels/document.xml.rels":
                    rel_str = raw.decode("utf-8").replace(
                        "</Relationships>",
                        '<Relationship Id="rIdOle99" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/oleObject" Target="embeddings/ancient.bin"/>'
                        '<Relationship Id="rIdPrev99" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/ole_prev.png"/>'
                        "</Relationships>",
                    )
                    raw = rel_str.encode("utf-8")
                elif item.filename == "word/document.xml":
                    doc_str = raw.decode("utf-8")
                    ole_snippet = (
                        '<w:r xmlns:v="urn:schemas-microsoft-com:vml" '
                        'xmlns:o="urn:schemas-microsoft-com:office:office" '
                        'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
                        '<w:object><v:shape><v:imagedata r:id="rIdPrev99"/></v:shape>'
                        '<o:OLEObject Type="Embed" ProgID="AncientEquation.1" r:id="rIdOle99"/></w:object></w:r>'
                        "</w:p>"
                        "<w:p><w:r><w:t>参考答案</w:t></w:r></w:p>"
                        "<w:p><w:r><w:t>1. x=5</w:t></w:r></w:p>"
                        "<w:p><w:r><w:t>9. 多余的题号答案</w:t></w:r></w:p>"
                    )
                    idx = doc_str.rfind("</w:p>")
                    doc_str = doc_str[:idx] + ole_snippet + doc_str[idx + len("</w:p>") :]
                    raw = doc_str.encode("utf-8")
                zout.writestr(item, raw)
            zout.writestr("word/embeddings/ancient.bin", b"NOT_A_VALID_MTEF_STREAM")
            zout.writestr("word/media/ole_prev.png", preview_png)

        upload = io.BytesIO(patched_path.read_bytes())
        upload.name = "疑难测试.docx"
        request = self.factory.post("/api/papers", {"file": upload}, HTTP_X_QB_REQUEST="1")
        with mock.patch("core.word._com_convert", side_effect=RuntimeError("no office")):
            response = views.papers(request)
        self.assertEqual(response.status_code, 201, response.content)

        paper = Paper.objects.get()
        self.assertTrue(any("第 9 题" in w for w in (paper.processing_plan.get("warnings") or [])))
        q1, q2 = list(paper.questions.order_by("number"))

        # Q1: vector drawing flagged yellow + blocked missing figure because stem says "如图"
        self.assertEqual(q1.state, Question.State.YELLOW)
        self.assertIn(word_extract.FLAG_VECTOR_DRAWING, q1.flags)
        self.assertEqual(q1.answer, "x=5")

        # Q2: ancient OLE preserved preview figure + flagged yellow + flagged missing chapter answer!
        self.assertEqual(q2.state, Question.State.YELLOW)
        self.assertIn(word_extract.FLAG_OLE_EQUATION_FALLBACK, q2.flags)
        self.assertEqual(len(q2.figures), 1)
        self.assertTrue(any("未匹配到第 2 题答案" in f for f in q2.flags), q2.flags)

    def test_unparseable_ole_keeps_inline_placeholder_and_preview_image(self):
        docx_path = self.folder / "ole_placeholder.docx"
        doc = Document()
        doc.add_paragraph("1. 化简古董公式：")
        doc.save(docx_path)

        preview_png = _png_bytes((30, 90, 160), (120, 40))
        patched_path = self.folder / "ole_placeholder_patched.docx"
        with zipfile.ZipFile(docx_path, "r") as zin, zipfile.ZipFile(patched_path, "w") as zout:
            for item in zin.infolist():
                raw = zin.read(item.filename)
                if item.filename == "word/_rels/document.xml.rels":
                    rel_str = raw.decode("utf-8").replace(
                        "</Relationships>",
                        '<Relationship Id="rIdOle1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/oleObject" Target="embeddings/eq1.bin"/>'
                        '<Relationship Id="rIdImg1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/eq1.png"/>'
                        "</Relationships>",
                    )
                    raw = rel_str.encode("utf-8")
                elif item.filename == "word/document.xml":
                    doc_str = raw.decode("utf-8")
                    snippet = (
                        '<w:r xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" '
                        'xmlns:v="urn:schemas-microsoft-com:vml" '
                        'xmlns:o="urn:schemas-microsoft-com:office:office" '
                        'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
                        '<w:object w:dxaOrig="2077" w:dyaOrig="168"><v:shape><v:imagedata r:id="rIdImg1"/></v:shape>'
                        '<o:OLEObject Type="Embed" ProgID="Equation.3" r:id="rIdOle1"/></w:object></w:r>'
                    )
                    idx = doc_str.rfind("</w:p>")
                    doc_str = doc_str[:idx] + snippet + doc_str[idx:]
                    raw = doc_str.encode("utf-8")
                zout.writestr(item, raw)
            zout.writestr("word/embeddings/eq1.bin", b"NOT_A_VALID_OLE_STREAM")
            zout.writestr("word/media/eq1.png", preview_png)

        result = word_extract.extract_docx(patched_path)
        self.assertTrue(result["questions"], result)
        q = result["questions"][0]
        # The formula position must not collapse into a blank: an inline anchor
        # remains, the preview image is kept, and the question is flagged.
        self.assertRegex(q.get("stem") or "", r"【公式\d+】")
        self.assertEqual(len(q.get("figures") or []), 1)
        self.assertIn(word_extract.FLAG_OLE_EQUATION_FALLBACK, q.get("flags", []))
        # 降级原图带着【公式N】序号和 Word 的显示尺寸（103.85pt × 8.4pt），
        # 前端才能把占位换回按 Word 尺寸显示的行内公式图。
        fig = q["figures"][0]
        self.assertEqual(fig.get("formula_seq"), 1)
        self.assertEqual(fig.get("display_w_pt"), 103.85)
        self.assertEqual(fig.get("display_h_pt"), 8.4)
        # 旧公式降级图是行内公式，不带题图的对齐 / 原宽 / 同行分组版式。
        self.assertNotIn("align", fig)
        self.assertNotIn("width_mm", fig)
        self.assertNotIn("row_group", fig)
        self.assertNotIn("layout", fig)

    def test_legacy_doc_upload_converts_via_com_or_reports_actionable_message(self):
        real_docx = self.folder / "template.docx"
        doc = Document()
        doc.add_paragraph("1. 求 $1+1$ 的值：______。【答案】2")
        doc.save(real_docx)

        # Case A: COM available -> converts .doc to .docx + .pdf in one pass
        fake_doc_bytes = b"\xd0\xcf\x11\xe0legacy_binary_doc"
        upload_ok = io.BytesIO(fake_doc_bytes)
        upload_ok.name = "老试卷.doc"

        def fake_com(source: Path, *, pdf_target: Path | None = None, docx_target: Path | None = None) -> str:
            if docx_target is not None:
                docx_target.write_bytes(real_docx.read_bytes())
            if pdf_target is not None:
                word.render_docx_fallback_pdf(real_docx, pdf_target)
            return "wps"

        req_ok = self.factory.post("/api/papers", {"file": upload_ok}, HTTP_X_QB_REQUEST="1")
        with mock.patch("core.word._com_convert", side_effect=fake_com):
            res_ok = views.papers(req_ok)
        self.assertEqual(res_ok.status_code, 201, res_ok.content)
        paper_ok = Paper.objects.get(filename="老试卷.doc")
        self.assertEqual(paper_ok.status, Paper.Status.READY)
        self.assertEqual(paper_ok.processing_plan.get("evidence_app"), "wps")
        q_ok = paper_ok.questions.get()
        self.assertEqual(q_ok.answer, "2")

        # Case B: COM unavailable -> .doc fails gracefully with clear teacher-facing message
        upload_no_office = io.BytesIO(b"\xd0\xcf\x11\xe0another_legacy_doc")
        upload_no_office.name = "无软件老卷.doc"
        req_fail = self.factory.post("/api/papers", {"file": upload_no_office}, HTTP_X_QB_REQUEST="1")
        with mock.patch("core.word._com_convert", side_effect=RuntimeError("no office")):
            res_fail = views.papers(req_fail)
        self.assertEqual(res_fail.status_code, 201, res_fail.content)
        paper_fail = Paper.objects.get(filename="无软件老卷.doc")
        self.assertEqual(paper_fail.status, Paper.Status.FAILED)
        self.assertIn("老版 .doc", paper_fail.error)

    def test_handout_question_start_matcher_variants_and_guards(self):
        positives = [
            ("例1 已知集合 $A=\\{1,2\\}$", "例1", "例:1", "已知集合 $A=\\{1,2\\}$"),
            ("例 1．已知集合 $A$", "例1", "例:1", "已知集合 $A$"),
            ("例1，已知集合 $A$", "例1", "例:1", "已知集合 $A$"),
            ("例1）已知集合 $A$", "例1", "例:1", "已知集合 $A$"),
            ("【例1】已知集合 $A$", "例1", "例:1", "已知集合 $A$"),
            ("【例】1 已知集合 $A$", "例1", "例:1", "已知集合 $A$"),
            ("例题2 求 $x$ 的值", "例题2", "例:2", "求 $x$ 的值"),
            ("典例1 证明下列不等式", "典例1", "例:1", "证明下列不等式"),
            ("例一 已知函数 $f(x)$", "例1", "例:1", "已知函数 $f(x)$"),
            ("变式1-1 已知集合 $B$", "变式1-1", "变式:1-1", "已知集合 $B$"),
            ("变式 1－1. 已知集合 $B$", "变式1-1", "变式:1-1", "已知集合 $B$"),
            ("变式1.2 如图，在 △ABC 中", "变式1.2", "变式:1.2", "如图，在 △ABC 中"),
            ("变式1-1）求函数的定义域", "变式1-1", "变式:1-1", "求函数的定义域"),
            ("【变式1-1】如图，求 $x$", "变式1-1", "变式:1-1", "如图，求 $x$"),
            ("【变式】1-1 如图，求 $x$", "变式1-1", "变式:1-1", "如图，求 $x$"),
            ("变式训练1-1 已知 $x>0$", "变式训练1-1", "变式:1-1", "已知 $x>0$"),
            ("跟踪训练2-1 求最小值", "跟踪训练2-1", "跟踪训练:2-1", "求最小值"),
            ("对点训练1 下列选项正确的是", "对点训练1", "对点训练:1", "下列选项正确的是"),
            ("举一反三1-2 计算下式", "举一反三1-2", "举一反三:1-2", "计算下式"),
            ("第1题 已知 $a=1$", "第1题", "num:1", "已知 $a=1$"),
            ("【1】已知 $a=1$", "1", "num:1", "已知 $a=1$"),
            ("【1-2】已知 $a=1$", "1-2", "num:1-2", "已知 $a=1$"),
            ("1-1. 已知 $a=1$", "1-1", "num:1-1", "已知 $a=1$"),
            ("1-1 已知 $a=1$", "1-1", "num:1-1", "已知 $a=1$"),
            ("1：已知 $a=1$", "1", "num:1", "已知 $a=1$"),
            ("１．已知 $a=1$", "1", "num:1", "已知 $a=1$"),
            ("2.2025年某校统计数据如下", "2", "num:2", "2025年某校统计数据如下"),
        ]
        for raw, exp_label, exp_alias, exp_rest in positives:
            with self.subTest(raw=raw):
                hit = word_extract.match_question_start(raw)
                self.assertIsNotNone(hit, f"expected match for {raw!r}")
                self.assertEqual(hit["label"], exp_label)
                self.assertEqual(hit["alias_key"], exp_alias)
                self.assertEqual(hit["rest"], exp_rest)

        # False-positive guards: references, decimals, ratios, ranges, measure words, and Jyeoo tags
        negatives = [
            "例1中的函数 $f(x)$ 在区间上单调递增",
            "变式1-1的结论对任意正数仍然成立",
            "例1与例2都说明该性质成立",
            "练习3天后，小明每天多做5道题",
            "训练2小时后完成了全部任务",
            "3.14是圆周率的近似值",
            "1:2是两条线段的长度比",
            "1、2、3都是正整数",
            "1-5题为单项选择题",
            "3-1 = 2",
            "1-5 ACBDA",
            "T1 = 300 K 时压强不变",
            "【考点】反比例函数图象上点的坐标特征",
            "【专题】反比例函数及其应用",
            "(1) 求 $f(1)$ 的值",
        ]
        for raw in negatives:
            with self.subTest(raw=raw):
                self.assertIsNone(word_extract.match_question_start(raw), f"unexpected match for {raw!r}")

        # Section heading checks: numbered handout modules match; bare 【考点】/【专题】 do NOT.
        self.assertTrue(word_extract.is_section_heading("题型一：集合的表示与运算"))
        self.assertTrue(word_extract.is_section_heading("【题型1】函数的定义域"))
        self.assertTrue(word_extract.is_section_heading("考点二 二次函数最值"))
        self.assertTrue(word_extract.is_section_heading("课后巩固练习"))
        self.assertFalse(word_extract.is_section_heading("【考点】反比例函数图象上点的坐标特征"))
        self.assertFalse(word_extract.is_section_heading("【专题】反比例函数及其应用"))

    def test_handout_examples_and_variants_zero_omissions_with_pdf_and_answer_chapter(self):
        docx_path = self.folder / "handout.docx"
        doc = Document()
        doc.add_paragraph("高一数学同步讲义：集合与函数")
        doc.add_paragraph("题型一：集合的表示与运算")
        doc.add_paragraph("例1 （2025·海淀期中）已知集合 $A=\\{1,2\\}$，则子集个数为（ ）")
        doc.add_paragraph("A. 1\tB. 2\tC. 3\tD. 4")
        doc.add_paragraph("【答案】D【解析】$2^2=4$。")

        # Standalone label paragraph + stem + embedded figure on following paragraphs
        doc.add_paragraph("变式1-1")
        doc.add_paragraph("如图，已知集合 $B=\\{1,2,3\\}$，求真子集个数为______。")
        v11_fig = _png_bytes((40, 120, 200), (100, 70))
        doc.add_paragraph().add_run().add_picture(io.BytesIO(v11_fig))

        # Bracketed variant + standalone leading type label (no origin)
        doc.add_paragraph("【变式1-2】（多选）下列说法正确的有（ ）")
        doc.add_paragraph(
            "A. $\\emptyset \\subseteq A$\tB. $1 \\in \\{1,2\\}$\tC. $0 \\in \\emptyset$\tD. $2 \\notin \\{1,2\\}$"
        )

        doc.add_paragraph("题型二：函数的定义域")
        doc.add_paragraph("【例2】已知函数 $f(x)=\\sqrt{x-1}$。")
        doc.add_paragraph("(1) 求函数 $f(x)$ 的定义域；")
        doc.add_paragraph("(2) 求 $f(5)$ 的值。")

        # Brackets around keyword only: 【变式】2-1
        doc.add_paragraph("【变式】2-1 求函数 $g(x)=\\frac{1}{x-2}$ 的定义域为______。")

        # Unnumbered section banner followed by numbered exercises
        doc.add_paragraph("【变式训练】")
        doc.add_paragraph("1. 化简 $\\sqrt{16}=$ ______。")
        doc.add_paragraph("2. 计算 $2^3=$ ______。")

        # End-of-document answer chapter using 例/变式/numeric labels
        doc.add_paragraph("参考答案与解析")
        doc.add_paragraph("变式1-1  7\n【解析】真子集个数为 $2^3-1=7$。")
        doc.add_paragraph("【变式1-2】AB")
        doc.add_paragraph("例2  解：(1) $[1,+\\infty)$；(2) $f(5)=2$。")
        doc.add_paragraph("变式2-1  $(-\\infty,2)\\cup(2,+\\infty)$")
        doc.add_paragraph("【变式训练】")
        doc.add_paragraph("1. 4")
        doc.add_paragraph("2. 8")
        doc.save(docx_path)

        upload = io.BytesIO(docx_path.read_bytes())
        upload.name = "高一集合讲义.docx"
        request = self.factory.post("/api/papers", {"file": upload}, HTTP_X_QB_REQUEST="1")
        with mock.patch("core.word._com_convert", side_effect=RuntimeError("no office")):
            response = views.papers(request)
        self.assertEqual(response.status_code, 201, response.content)

        paper = Paper.objects.get(filename="高一集合讲义.docx")
        self.assertEqual(paper.status, Paper.Status.READY)
        cards = list(paper.questions.select_related("group").order_by("group__sequence", "number", "id"))
        self.assertEqual(len(cards), 7, [(c.number, c.stem[:20]) for c in cards])
        self.assertEqual([c.number for c in cards], [1, 2, 3, 4, 5, 6, 7])
        self.assertEqual(paper.question_groups.count(), 1)

        # Verify stems are clean, labels preserved in read_a, sub-questions stay intact, and answers aligned.
        self.assertEqual(cards[0].origin, "2025·海淀期中")
        self.assertFalse(cards[0].stem.startswith("例1"))
        self.assertEqual(cards[0].answer, "D")
        self.assertEqual(cards[0].read_a.get("word_label"), "例1")
        self.assertEqual(cards[0].section, "题型一：集合的表示与运算")

        self.assertIn("真子集个数", cards[1].stem)
        self.assertFalse(cards[1].stem.startswith("变式"))
        self.assertEqual(len(cards[1].figures), 1)
        self.assertEqual(cards[1].answer, "7")
        self.assertIn("2^3-1=7", cards[1].analysis)
        self.assertEqual(cards[1].read_a.get("word_label"), "变式1-1")

        self.assertEqual(cards[2].question_type, "multiple_choice")
        self.assertFalse(cards[2].stem.startswith("（多选）"))
        self.assertEqual(cards[2].answer, "AB")
        self.assertEqual(cards[2].read_a.get("word_label"), "变式1-2")

        self.assertIn("(1)", cards[3].stem)
        self.assertIn("(2)", cards[3].stem)
        self.assertIn("f(5)=2", cards[3].analysis)
        self.assertEqual(cards[3].section, "题型二：函数的定义域")
        self.assertEqual(cards[3].read_a.get("word_label"), "例2")

        self.assertIn("g(x)", cards[4].stem)
        self.assertEqual(cards[4].answer, r"$(-\infty,2)\cup(2,+\infty)$")
        self.assertEqual(cards[4].read_a.get("word_label"), "变式2-1")

        self.assertEqual(cards[5].section, "【变式训练】")
        self.assertEqual(cards[5].answer, "4")
        self.assertEqual(cards[6].answer, "8")

        # Every card matched a real anchor in converted.pdf (not falling back blindly) and has no answer-mismatch flags.
        for c in cards:
            self.assertIsNotNone(c.source_anchor_seq, f"Card {c.number} missed PDF anchor")
            self.assertFalse(
                any(word_extract.FLAG_ANSWER_MISMATCH_PREFIX in f for f in c.flags),
                f"Card {c.number} had unexpected answer flag: {c.flags}",
            )
        # Anchor seqs strictly increase across the document.
        anchors = [c.source_anchor_seq for c in cards]
        self.assertEqual(anchors, sorted(anchors))
        self.assertEqual(len(set(anchors)), 7)

    def test_pure_examples_sheet_and_unnumbered_variant_headers(self):
        # Case A: Pure monotonic 例1, 例2, 例3 -> keeps source_kind="example" and numbers [1, 2, 3].
        ex_path = self.folder / "examples_only.docx"
        doc = Document()
        doc.add_paragraph("例1 求 $1+2$ 的值。")
        doc.add_paragraph("例2 求 $3+4$ 的值。")
        doc.add_paragraph("例3 求 $5+6$ 的值。")
        doc.save(ex_path)
        res = word_extract.extract_docx(ex_path)
        self.assertEqual(
            [(q["number"], q["source_kind"]) for q in res["questions"]],
            [(1, "example"), (2, "example"), (3, "example")],
        )

        # Case B: Unnumbered 【变式】 inline and standalone header directly before stem
        var_path = self.folder / "unnumbered_variant.docx"
        doc2 = Document()
        doc2.add_paragraph("【例1】求方程 $x^2=4$ 的解。")
        doc2.add_paragraph("【变式】求方程 $x^2=9$ 的解。")
        doc2.add_paragraph("【举一反三】")
        doc2.add_paragraph("求方程 $x^2=16$ 的解。")
        doc2.save(var_path)
        res2 = word_extract.extract_docx(var_path)
        self.assertEqual(len(res2["questions"]), 3)
        self.assertEqual(
            [q["stem"] for q in res2["questions"]],
            ["求方程 $x^2=4$ 的解。", "求方程 $x^2=9$ 的解。", "求方程 $x^2=16$ 的解。"],
        )

    def test_soft_line_breaks_textbox_badges_and_layout_box_tables(self):
        docx_path = self.folder / "complex_layout.docx"
        doc = Document()
        # 1. Single paragraph joined by soft line breaks (<w:br/>)
        p_br = doc.add_paragraph()
        r = p_br.add_run("题型一：软回车测试")
        r.add_break()
        r.add_text("例1 软回车里的第一题，求 $x+1=2$。")
        r.add_break()
        r.add_text("变式1-1 软回车里的第二题，求 $x+2=5$。")

        # 2. TextBox badge (<w:txbxContent>) holding 变式1-2 right before the stem
        p_tbx = doc.add_paragraph()
        p_tbx._p.append(
            parse_xml(
                '<w:r xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" '
                'xmlns:v="urn:schemas-microsoft-com:vml">'
                "<w:pict><v:shape><v:textbox><w:txbxContent>"
                "<w:p><w:r><w:t>变式1-2</w:t></w:r></w:p>"
                "</w:txbxContent></v:textbox></v:shape></w:pict></w:r>"
            )
        )
        p_tbx.add_run("文本框徽章后面的题干，求 $2x=8$。")

        # 3. 1-column decorative border table wrapping 例2 and 变式2-1
        t1 = doc.add_table(rows=2, cols=1)
        t1.rows[0].cells[0].text = "【例2】单栏框线表格里的例题，求 $3x=9$。"
        t1.rows[1].cells[0].text = "【变式2-1】单栏框线表格里的变式，求 $4x=12$。"

        # 4. 2-column (label | body) handout table
        t2 = doc.add_table(rows=2, cols=2)
        t2.rows[0].cells[0].text = "【例3】"
        t2.rows[0].cells[1].text = "双栏讲义表里的例题，求 $5x=15$。"
        t2.rows[1].cells[0].text = "【变式3-1】"
        t2.rows[1].cells[1].text = "双栏讲义表里的变式，求 $6x=18$。"

        doc.save(docx_path)
        res = word_extract.extract_docx(docx_path)
        qs = res["questions"]
        self.assertEqual(len(qs), 7, [q["stem"] for q in qs])
        self.assertEqual([q["label"] for q in qs], ["例1", "变式1-1", "变式1-2", "例2", "变式2-1", "例3", "变式3-1"])
        self.assertEqual(qs[0]["section"], "题型一：软回车测试")
        # Textbox badge must NOT trigger false FLAG_VECTOR_DRAWING warning!
        self.assertNotIn(word_extract.FLAG_VECTOR_DRAWING, qs[2]["flags"])
        self.assertIn("2x=8", qs[2]["stem"])

    def test_inline_reference_answer_tag_does_not_truncate_later_questions(self):
        docx_path = self.folder / "inline_ref_ans.docx"
        doc = Document()
        doc.add_paragraph("例1 求 $1+1=$（ ）")
        doc.add_paragraph("A. 1\tB. 2\tC. 3\tD. 4")
        doc.add_paragraph("【参考答案】")
        doc.add_paragraph("B")
        doc.add_paragraph("变式1-1 求 $2+2=$（ ）")
        doc.add_paragraph("A. 2\tB. 3\tC. 4\tD. 5")
        doc.add_paragraph("【参考答案】")
        doc.add_paragraph("C")
        doc.add_paragraph("变式1-2 求 $3+3=$（ ）")
        doc.add_paragraph("A. 4\tB. 5\tC. 6\tD. 7")
        doc.add_paragraph("【参考答案】")
        doc.add_paragraph("C")
        doc.save(docx_path)

        res = word_extract.extract_docx(docx_path)
        self.assertFalse(res["has_answer_chapter"])
        self.assertEqual(len(res["questions"]), 3)
        self.assertEqual([q["answer"] for q in res["questions"]], ["B", "C", "C"])

    def test_per_section_restarted_numeric_exam_creates_distinct_groups(self):
        docx_path = self.folder / "restarted_sections.docx"
        doc = Document()
        doc.add_paragraph("一、选择题")
        doc.add_paragraph("1. 第一道选择题（ ）\nA. 1\tB. 2")
        doc.add_paragraph("2. 第二道选择题（ ）\nA. 3\tB. 4")
        doc.add_paragraph("二、填空题")
        doc.add_paragraph("1. 第一道填空题______。")
        doc.add_paragraph("2. 第二道填空题______。")
        doc.save(docx_path)

        res = word_extract.extract_docx(docx_path)
        self.assertEqual(
            [(q["group_idx"], q["number"], q["section"]) for q in res["questions"]],
            [(0, 1, "一、选择题"), (0, 2, "一、选择题"), (1, 1, "二、填空题"), (1, 2, "二、填空题")],
        )

    def test_word_auto_numbering_example_and_variant_with_style_inheritance(self):
        base_docx = self.folder / "autonum_base.docx"
        doc = Document()
        doc.add_paragraph("已知集合 $A=\\{1,2\\}$，求子集个数。")
        doc.add_paragraph("已知集合 $B=\\{1,2,3\\}$，求子集个数。")
        doc.add_paragraph("已知集合 $C=\\{1,2,3,4\\}$，求子集个数。")
        doc.save(base_docx)

        numbering_xml = (
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
            '<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
            '<w:abstractNum w:abstractNumId="10">'
            '<w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/>'
            '<w:lvlText w:val="例%1"/><w:suff w:val="space"/></w:lvl>'
            "</w:abstractNum>"
            '<w:abstractNum w:abstractNumId="11">'
            '<w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/>'
            '<w:lvlText w:val="变式1-%1"/><w:suff w:val="space"/></w:lvl>'
            "</w:abstractNum>"
            '<w:num w:numId="10"><w:abstractNumId w:val="10"/></w:num>'
            '<w:num w:numId="11"><w:abstractNumId w:val="11"/></w:num>'
            "</w:numbering>"
        ).encode()

        styles_xml = (
            b'<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
            b'<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
            b'<w:style w:type="paragraph" w:styleId="BaseVariant">'
            b'<w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="11"/></w:numPr></w:pPr>'
            b"</w:style>"
            b'<w:style w:type="paragraph" w:styleId="ChildVariant">'
            b'<w:basedOn w:val="BaseVariant"/>'
            b"</w:style>"
            b"</w:styles>"
        )

        patched = self.folder / "autonum_patched.docx"
        with zipfile.ZipFile(base_docx, "r") as zin, zipfile.ZipFile(patched, "w") as zout:
            for item in zin.infolist():
                raw = zin.read(item.filename)
                if item.filename == "word/document.xml":
                    xml_str = raw.decode("utf-8")
                    # First paragraph gets direct numId=10 (例1), next two get inherited style ChildVariant (变式1-1, 变式1-2)
                    parts = xml_str.split("<w:p>")
                    self.assertGreaterEqual(len(parts), 4)
                    parts[1] = '<w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="10"/></w:numPr></w:pPr>' + parts[1]
                    parts[2] = '<w:pPr><w:pStyle w:val="ChildVariant"/></w:pPr>' + parts[2]
                    parts[3] = '<w:pPr><w:pStyle w:val="ChildVariant"/></w:pPr>' + parts[3]
                    raw = "<w:p>".join(parts).encode("utf-8")
                elif item.filename in {"word/numbering.xml", "word/styles.xml"}:
                    continue
                zout.writestr(item, raw)
            zout.writestr("word/numbering.xml", numbering_xml)
            zout.writestr("word/styles.xml", styles_xml)

        res = word_extract.extract_docx(patched)
        self.assertEqual([q["label"] for q in res["questions"]], ["例1", "变式1-1", "变式1-2"])
        self.assertEqual([q["number"] for q in res["questions"]], [1, 2, 3])

    def test_mixed_handwritten_and_auto_numbering_recovers_missing_question(self):
        # 手写题号与 Word 自动编号混用：自动编号计数与手写题号错位，自动编号段
        # 不应被"题号倒退并入"保护吞掉；新开题时按上一真题 +1 校正。
        base = self.folder / "mix_num_base.docx"
        doc = Document()
        doc.add_paragraph("三、填空题")
        doc.add_paragraph("12．已知，求的值为______。")
        doc.add_paragraph("如图是手推车的平面示意图，求角度。")
        doc.add_paragraph("14．在三角形中，于点E，求度数。")
        doc.add_paragraph("如图，在三角形中，垂足为D，求最小值。")
        doc.add_paragraph("16．如图，C为线段上一动点。")
        doc.save(base)

        numbering_xml = (
            b'<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
            b'<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
            b'<w:abstractNum w:abstractNumId="1">'
            b'<w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/>'
            b'<w:lvlText w:val="%1"/><w:suff w:val="space"/></w:lvl>'
            b"</w:abstractNum>"
            b'<w:num w:numId="1"><w:abstractNumId w:val="1"/></w:num>'
            b"</w:numbering>"
        )

        patched = self.folder / "mix_num.docx"
        with zipfile.ZipFile(base, "r") as zin, zipfile.ZipFile(patched, "w") as zout:
            for item in zin.infolist():
                raw = zin.read(item.filename)
                if item.filename == "word/document.xml":
                    xml_str = raw.decode("utf-8")
                    parts = xml_str.split("<w:p>")
                    # parts[3]、parts[5] 为自动编号段（其余为手写题号段）
                    parts[3] = '<w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr>' + parts[3]
                    parts[5] = '<w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr>' + parts[5]
                    raw = "<w:p>".join(parts).encode("utf-8")
                elif item.filename == "word/numbering.xml":
                    continue
                zout.writestr(item, raw)
            zout.writestr("word/numbering.xml", numbering_xml)

        res = word_extract.extract_docx(patched)
        self.assertEqual([q["number"] for q in res["questions"]], [12, 13, 14, 15, 16])
