"""「制表位对齐（兼容 EE）」：选择题选项写成纯段落 + 制表位，一个表格都不建。

EE 导入 Word 时会把 ``<w:tbl>`` 当表格接管并套上自己的边框 —— Word 里把
``w:tblBorders`` 写成 ``val="nil"`` 只是不画线，表格对象还在。这一档整行选项
只有一个段落，栏与栏之间靠 ``\\t`` 跳到登记好的制表位；放不下（超长、带图、
带表、多段）就退竖排，竖排也是纯段落，对 EE 同样安全。
"""

from __future__ import annotations

import io
import zipfile

from django.test import SimpleTestCase, TestCase
from lxml import etree
from PIL import Image

from . import library, library_export as export
from .library_drafts import DraftError, _print_options
from .test_library_export import ExportFixture
from .test_library_export_ooxml import NS, PARAGRAPH_CONTAINERS, order_problems

W = "{%s}" % NS["w"]
FOUR_OPTIONS = {"A": "第一项", "B": "第二项", "C": "第三项", "D": "第四项"}
# 12 字的选项：四栏放不下（一栏最多约 7 个汉字），两栏放得下。
MEDIUM = "这是一个十二字的选项内容"
# 20 字：两栏也放不下（一栏最多约 17 个汉字），只能竖排。
LONG = "这是一段很长的选项文字用来测试退回竖排吧"


def item(question_id="11111111-1111-4111-8111-111111111111", options=None, *, fields=None, images=None):
    return {
        "id": question_id,
        "content": {"options": dict(options or FOUR_OPTIONS)},
        "fields": fields or {},
        "images": images or [],
    }


def options_for(**extra):
    base = {"option_layout": "tab", "font_size": 12, "answer_space": 0}
    base.update(extra)
    return base


def text_segment(raw):
    return {"type": "text", "raw": raw}


def text_block(raw):
    return {"type": "text", "segments": [text_segment(raw)]}


def run_text(paragraph):
    """段落里 run 的字面文本：``<w:tab/>`` 记作 ``\\t``（不数 ``w:tabs`` 里的定义）。"""
    parts = []
    for run in paragraph.findall("w:r", NS):
        for node in run:
            if node.tag == W + "t":
                parts.append(node.text or "")
            elif node.tag == W + "tab":
                parts.append("\t")
            elif node.tag == W + "br":
                parts.append("\n")
    return "".join(parts)


def tab_stops_twips(paragraph):
    props = paragraph.find("w:pPr", NS)
    tabs = props.find("w:tabs", NS) if props is not None else None
    if tabs is None:
        return []
    return [int(tab.get(W + "pos")) for tab in tabs.findall("w:tab", NS)]


def body_paragraphs(root):
    return root.find("w:body", NS).findall("w:p", NS)


def paragraphs_with_tab_stops(root):
    """带制表位定义的段落。题干题号段也有一个（「1.」→ 题干），这里只要选项段。"""
    return [p for p in body_paragraphs(root) if tab_stops_twips(p)]


def option_row_paragraphs(root):
    """选项行段落：文字以「A.」「B.」这样开头、带制表位的段落。"""
    return [
        p
        for p in paragraphs_with_tab_stops(root)
        if len(run_text(p)) >= 2 and run_text(p)[0] in "ABCDEFGH" and run_text(p)[1] == "."
    ]


class TabOptionColumnsTests(SimpleTestCase):
    """``_tab_option_columns``：先按自动排版的栏数试，放不下就降，最后退竖排。"""

    def test_short_options_fill_one_row_of_four(self):
        self.assertEqual(export._tab_option_columns(item(), options_for()), 4)

    def test_medium_options_drop_to_two_columns_instead_of_wrapping(self):
        fields = {f"options.{key}": [text_block(MEDIUM)] for key in "ABCD"}
        self.assertEqual(export._tab_option_columns(item(fields=fields), options_for()), 2)

    def test_options_too_long_for_two_columns_fall_back_to_vertical(self):
        fields = {f"options.{key}": [text_block(LONG)] for key in "ABCD"}
        self.assertEqual(export._tab_option_columns(item(fields=fields), options_for()), 1)

    def test_an_option_figure_stays_in_the_row_via_tab_stops(self):
        """纯图选项（标签一行、图另起一行）也能进制表位行，四张图照样排一行。"""
        images = [{"slot": "B", "bytes": b"", "size": (100, 100)}]
        self.assertEqual(export._tab_option_columns(item(images=images), options_for()), 4)

    def test_an_option_with_text_plus_figure_falls_back_to_vertical(self):
        images = [{"slot": "B", "bytes": b"", "size": (100, 100)}]
        fields = {f"options.{key}": [text_block("短")] for key in "ABCD"}
        self.assertEqual(export._tab_option_columns(item(fields=fields, images=images), options_for()), 1)

    def test_an_option_figure_with_caption_falls_back_to_vertical(self):
        images = [{"slot": "B", "bytes": b"", "size": (100, 100), "caption": "图 1"}]
        self.assertEqual(export._tab_option_columns(item(images=images), options_for()), 1)

    def test_a_preview_that_says_vertical_is_not_upgraded(self):
        """预览量出来是竖排的题，制表位只降不升 —— 不能在纸上排成两栏。"""
        fields = {f"options.{key}": [text_block("短")] for key in "ABCD"}
        question = "11111111-1111-4111-8111-111111111111"
        self.assertEqual(export._tab_option_columns(item(fields=fields), options_for(option_columns={question: 1})), 1)

    def test_a_nested_table_or_multi_paragraph_option_falls_back_to_vertical(self):
        fields = {f"options.{key}": [text_block("短")] for key in "ABCD"}
        fields["options.B"] = [{"type": "table", "rows": []}]
        self.assertEqual(export._tab_option_columns(item(fields=fields), options_for()), 1)
        fields["options.B"] = [text_block("短"), text_block("再一段")]
        self.assertEqual(export._tab_option_columns(item(fields=fields), options_for()), 1)

    def test_a_line_break_inside_an_option_falls_back_to_vertical(self):
        fields = {f"options.{key}": [text_block("短")] for key in "ABCD"}
        fields["options.C"] = [{"type": "text", "segments": [text_segment("上一行\r\n下一行")]}]
        self.assertEqual(export._tab_option_columns(item(fields=fields), options_for()), 1)

    def test_a_single_option_is_never_a_row(self):
        self.assertEqual(export._tab_option_columns(item(options={"A": "唯一"}), options_for()), 1)

    def test_the_layout_value_is_accepted_by_the_print_options_whitelist(self):
        question = "11111111-1111-4111-8111-111111111111"
        result = _print_options({"option_layout": "tab", "option_overrides": {question: "tab"}}, ids=[question])
        self.assertEqual(result["option_layout"], "tab")
        self.assertEqual(result["option_overrides"], {question: "tab"})
        with self.assertRaises(DraftError):
            _print_options({"option_layout": "tabbed"})


class TabOptionExportTests(ExportFixture, TestCase):
    """从 ``/api/library/export-docx`` 走到底：文件里没有表格，只有段落和制表位。"""

    def _choice(self, options=None):
        return self.publication(
            stem="下列说法正确的是（　　）", kind="single_choice", answer="A", options=dict(options or FOUR_OPTIONS)
        )

    def _export(self, publications, print_options):
        if not isinstance(publications, (list, tuple)):
            publications = [publications]
        payload = self.payload(publications, print_options=print_options)
        data, _filename, _mime, _count = export.export(payload)
        return etree.fromstring(zipfile.ZipFile(io.BytesIO(data)).read("word/document.xml")), data

    def test_tab_layout_writes_no_table_and_one_tabbed_paragraph_per_row(self):
        root, _data = self._export(self._choice(), {"option_layout": "tab"})
        self.assertEqual(list(root.iter(W + "tbl")), [], "制表位对齐不应该写出任何 <w:tbl>")
        tabbed = option_row_paragraphs(root)
        self.assertEqual(len(tabbed), 1, "四个短选项应排在同一行，只有一个带制表位的段落")
        paragraph = tabbed[0]
        self.assertEqual(
            run_text(paragraph), "A.\t第一项\tB.\t第二项\tC.\t第三项\tD.\t第四项", "四个选项应按 A→D 的顺序排在一行"
        )
        # 7 个制表位：每个选项一个「标签 → 正文」，再加 3 个「→ 下一栏栏首」。
        stops = tab_stops_twips(paragraph)
        self.assertEqual(len(stops), 7)
        self.assertEqual(stops, sorted(stops), "制表位必须按位置升序登记")
        self.assertEqual(len(set(stops)), 7, "制表位不能重复")

    def test_the_tabbed_row_geometry_matches_the_preview_columns(self):
        """标签落在栏首（离版心左缘 8.467 毫米），正文落在栏首 + 标签宽 + 0.3em。"""
        root, _data = self._export(self._choice(), {"option_layout": "tab"})
        paragraph = option_row_paragraphs(root)[0]
        props = paragraph.find("w:pPr", NS)
        left_mm = int(props.find("w:ind", NS).get(W + "left")) * 25.4 / 1440
        self.assertAlmostEqual(left_mm, 8.4667, delta=0.05, msg="选项区应缩进 2em（8.467 毫米）")
        stops_mm = [twips * 25.4 / 1440 for twips in tab_stops_twips(paragraph)]
        column_mm = export._option_column_width_mm(4, 178.0)
        stride = column_mm + export.OPTION_COLUMN_GAP_MM
        for index, letter in enumerate("ABCD"):
            column_start = 8.4667 + index * stride
            body_stop = stops_mm[2 * index]
            self.assertAlmostEqual(
                body_stop,
                column_start + export._option_label_indent_mm(letter, 12),
                delta=0.05,
                msg=f"{letter} 的正文制表位应落在栏首加标签宽处",
            )
            if index < 3:
                self.assertAlmostEqual(
                    stops_mm[2 * index + 1], column_start + stride, delta=0.05, msg=f"{letter} 之后应跳到下一栏栏首"
                )

    def test_paragraph_properties_keep_the_schema_order(self):
        root, data = self._export(self._choice(), {"option_layout": "tab"})
        self.assertEqual(order_problems(data, PARAGRAPH_CONTAINERS), [], "w:tabs 必须排在 w:spacing / w:ind 之前")

    def test_a_per_question_override_to_tab_behaves_like_the_global_choice(self):
        choice = self._choice()
        root, _data = self._export(choice, {"option_layout": "auto", "option_overrides": {str(choice.id): "tab"}})
        self.assertEqual(list(root.iter(W + "tbl")), [])
        self.assertEqual(run_text(option_row_paragraphs(root)[0]).count("\t"), 7)

    def test_medium_options_drop_to_two_columns_on_two_rows(self):
        medium = dict.fromkeys("ABCD", MEDIUM)
        root, _data = self._export(self._choice(medium), {"option_layout": "tab"})
        self.assertEqual(list(root.iter(W + "tbl")), [])
        rows = [run_text(p) for p in option_row_paragraphs(root)]
        self.assertEqual(rows, [f"A.\t{MEDIUM}\tB.\t{MEDIUM}", f"C.\t{MEDIUM}\tD.\t{MEDIUM}"])
        for paragraph in option_row_paragraphs(root):
            self.assertEqual(len(tab_stops_twips(paragraph)), 3, "两栏一行：2 个正文位 + 1 个跳栏位")

    def test_long_options_fall_back_to_vertical_without_any_table(self):
        long_options = dict.fromkeys("ABCD", LONG)
        root, _data = self._export(self._choice(long_options), {"option_layout": "tab"})
        self.assertEqual(list(root.iter(W + "tbl")), [], "退回竖排也不能冒出表格")
        for paragraph in body_paragraphs(root):
            self.assertLessEqual(
                run_text(paragraph).count("\t"), 1, "退回竖排后每个选项各自一段，不应再有一个段落里连跳多栏"
            )
        texts = [run_text(p) for p in body_paragraphs(root)]
        positions = [next(i for i, text in enumerate(texts) if text.startswith(f"{letter}.")) for letter in "ABCD"]
        self.assertEqual(positions, sorted(positions), "竖排时 A→D 应按顺序各占一段")
        self.assertIn(f"A.\t{LONG}", texts[positions[0]])

    def test_an_option_figure_falls_back_to_vertical_without_any_table(self):
        choice = self._choice()
        self.figure(choice, slot="B")
        root, _data = self._export(choice, {"option_layout": "tab"})
        self.assertEqual(list(root.iter(W + "tbl")), [], "选项带图时退回竖排，也不能冒出表格")
        texts = [run_text(p) for p in body_paragraphs(root)]
        positions = [next(i for i, text in enumerate(texts) if text.startswith(f"{letter}.")) for letter in "ABCD"]
        self.assertEqual(positions, sorted(positions))
        self.assertEqual(len(set(positions)), 4)

    def test_auto_layout_uses_tabs_instead_of_tables(self):
        """默认「自动排版」也走制表位：一个选项表都不建，EE 打开才不会成黑框。"""
        root, _data = self._export(self._choice(), {"option_layout": "auto"})
        self.assertEqual(list(root.iter(W + "tbl")), [], "自动排版四个短选项不该再排成一张表")
        tabbed = option_row_paragraphs(root)
        self.assertEqual(len(tabbed), 1, "四个短选项应排在同一行")
        self.assertEqual(run_text(tabbed[0]), "A.\t第一项\tB.\t第二项\tC.\t第三项\tD.\t第四项")

    def test_only_the_rows_before_the_last_carry_the_preview_row_gap(self):
        """段后距跟表格路径同口径：行间 0.1em（12 磅 → 24 twips）；末行先归 0，
        再由 _question_gap 抬到题块间距 8 磅（160 twips），不是从 Normal 继承的 3 磅。"""
        root, _data = self._export(self._choice(dict.fromkeys("ABCD", MEDIUM)), {"option_layout": "auto"})
        rows = option_row_paragraphs(root)
        self.assertEqual(len(rows), 2, "四个中等长度选项排两行")
        after = [int(p.find("w:pPr/w:spacing", NS).get(W + "after")) for p in rows]
        self.assertEqual(after, [24, 160], "第一行顶出行间距，末行只剩题块间距 8 磅")

    def test_preview_columns_that_the_text_cannot_fit_fall_back_to_vertical_without_a_table(self):
        """预览量出 4 栏、制表位估算 20 字放不下时：退竖排 —— 也不能退回表格。

        无框表格在 EE（EduEditer）里会被当成表格套上默认边框变成黑框，所以
        「制表位排不下就退表格」那条旧路已经废除：宁可竖排，也不要表格。
        """
        choice = self._choice(dict.fromkeys("ABCD", LONG))
        question = str(choice.id)
        root, _data = self._export(choice, {"option_layout": "auto", "option_columns": {question: 4}})
        self.assertEqual(list(root.iter(W + "tbl")), [], "制表位放不下时宁可退竖排，也不能退回表格（EE 会套上黑框）")
        for paragraph in body_paragraphs(root):
            self.assertLessEqual(run_text(paragraph).count("\t"), 1, "退竖排后每个选项各占一段")
        texts = [run_text(p) for p in body_paragraphs(root)]
        positions = [next(i for i, text in enumerate(texts) if text.startswith(f"{letter}.")) for letter in "ABCD"]
        self.assertEqual(len(set(positions)), 4)
        self.assertIn(f"A.\t{LONG}", texts[positions[0]])

    def test_explicit_four_layout_uses_tabs_instead_of_tables(self):
        """显式「一行四个」跟自动排版一样走制表位：短选项四栏一行，绝不建表。"""
        root, _data = self._export(self._choice(), {"option_layout": "four"})
        self.assertEqual(list(root.iter(W + "tbl")), [], "「一行四个」不能再建表，EE 会把表格变成黑框")
        tabbed = option_row_paragraphs(root)
        self.assertEqual(len(tabbed), 1, "四个短选项应排在同一行")
        self.assertEqual(run_text(tabbed[0]), "A.\t第一项\tB.\t第二项\tC.\t第三项\tD.\t第四项")
        self.assertEqual(len(tab_stops_twips(tabbed[0])), 7, "四个选项一行：4 个正文位 + 3 个跳栏位")

    def test_explicit_two_layout_uses_tabs_instead_of_tables(self):
        """显式「两行两个」：两行制表位（A B / C D），每行 3 个制表位，不建表。"""
        root, _data = self._export(self._choice(), {"option_layout": "two"})
        self.assertEqual(list(root.iter(W + "tbl")), [], "「两行两个」不能再建表")
        rows = option_row_paragraphs(root)
        self.assertEqual(
            [run_text(p) for p in rows],
            ["A.\t第一项\tB.\t第二项", "C.\t第三项\tD.\t第四项"],
            "两行两个：第一行 A B、第二行 C D，靠制表位跳栏",
        )
        self.assertEqual([len(tab_stops_twips(p)) for p in rows], [3, 3], "两栏一行：2 个正文位 + 1 个跳栏位")

    def test_explicit_four_and_two_drop_down_without_a_table_when_text_is_long(self):
        """字数一多，「一行四个 / 两行两个」也只降栏（4 → 2 → 竖排），绝不退回表格。"""
        medium_root, _data = self._export(self._choice(dict.fromkeys("ABCD", MEDIUM)), {"option_layout": "four"})
        self.assertEqual(list(medium_root.iter(W + "tbl")), [], "显式四栏放不下也不能退回表格")
        self.assertEqual(
            [run_text(p) for p in option_row_paragraphs(medium_root)],
            [f"A.\t{MEDIUM}\tB.\t{MEDIUM}", f"C.\t{MEDIUM}\tD.\t{MEDIUM}"],
            "显式四栏放不下 12 字选项时降到两栏两行，不建表",
        )
        for layout in ("four", "two"):
            with self.subTest(layout=layout):
                root, _data = self._export(self._choice(dict.fromkeys("ABCD", LONG)), {"option_layout": layout})
                self.assertEqual(list(root.iter(W + "tbl")), [], "放不下就退竖排，不能退回表格")
                for paragraph in body_paragraphs(root):
                    self.assertLessEqual(run_text(paragraph).count("\t"), 1, "竖排后每个选项各自一段")
                texts = [run_text(p) for p in body_paragraphs(root)]
                positions = [
                    next(i for i, text in enumerate(texts) if text.startswith(f"{letter}.")) for letter in "ABCD"
                ]
                self.assertEqual(len(set(positions)), 4, "竖排时 A→D 各占一段")
                self.assertIn(f"A.\t{LONG}", texts[positions[0]])

    def test_option_image_row_uses_tab_stops_and_no_table(self):
        """四个选项都是图：标签一行、图各占一个正文列制表位，全程不建表。"""
        choice = self._choice(options={"A": "", "B": "", "C": "", "D": ""})
        folder = self.root / "library" / str(choice.id)
        folder.mkdir(parents=True, exist_ok=True)
        figures = []
        for index, slot in enumerate("ABCD"):
            target = folder / f"figure-{index + 1}.png"
            Image.new("RGB", (240, 200), "red").save(target)
            figures.append({"slot": slot, "file": target.name, "page_idx": 0, "bbox": [0, 0, 100, 100]})
        choice.content["figures"] = figures
        choice.content_hash = library.content_hash(choice.content)
        choice.save(update_fields=["content", "content_hash"])
        question = str(choice.id)
        root, data = self._export(
            choice,
            {
                "option_layout": "auto",
                "option_columns": {question: 4},
                "measured_figure_widths": {question: {letter: [30.65] for letter in "ABCD"}},
            },
        )
        self.assertEqual(list(root.iter(W + "tbl")), [], "四个选项都是图时也不该建表")
        paragraphs = body_paragraphs(root)
        label_rows = [p for p in paragraphs if run_text(p).startswith("A.") and run_text(p).count("\t") >= 3]
        self.assertEqual(len(label_rows), 1, "标签 A. B. C. D. 应在同一行")
        self.assertEqual(
            run_text(label_rows[0]), "A.\tB.\tC.\tD.", "纯图选项的标签行只有标签，标签之间只有跳栏的制表位"
        )
        self.assertEqual(len(tab_stops_twips(label_rows[0])), 3, "标签行只登记 3 个「跳下一栏」的制表位，没有正文位")
        picture_paragraphs = [p for p in paragraphs if p.findall(".//" + W + "drawing")]
        self.assertEqual(len(picture_paragraphs), 1, "四个选项的图应在同一段里（同一行）")
        picture = picture_paragraphs[0]
        self.assertEqual(run_text(picture), "\t\t\t\t")
        stops_mm = [twips * 25.4 / 1440 for twips in tab_stops_twips(picture)]
        self.assertEqual(len(stops_mm), 4)
        column_mm = export._option_column_width_mm(4, 178.0)
        stride = column_mm + export.OPTION_COLUMN_GAP_MM
        for index, letter in enumerate("ABCD"):
            self.assertAlmostEqual(
                stops_mm[index],
                export.OPTION_LIST_INDENT_MM + index * stride + export._option_label_indent_mm(letter, 12),
                delta=0.05,
                msg=f"{letter} 的图应钉在「栏首 + 标签宽 + 0.3em」那一列",
            )
        extent_ns = "{http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing}extent"
        extents = picture.findall(".//" + extent_ns)
        self.assertEqual(len(extents), 4)
        for index, (letter, extent) in enumerate(zip("ABCD", extents)):
            width_mm = int(extent.get("cx")) / 36000
            right_edge_mm = (
                export.OPTION_LIST_INDENT_MM
                + index * stride
                + export._option_label_indent_mm(letter, 12)
                + width_mm
            )
            self.assertLessEqual(
                right_edge_mm,
                178.0 - export.OPTION_PICTURE_TAB_SAFETY_MM + 0.05,
                f"{letter} 图右缘离版心边界要留安全余量，Word 才不会把它挤到下一行",
            )
            if letter == "D":
                self.assertAlmostEqual(
                    width_mm,
                    export._option_cell_usable_mm(4, 178.0, 12, letter) - export.OPTION_PICTURE_TAB_SAFETY_MM,
                    delta=0.05,
                    msg="最右一栏的图要收一点宽度，避免取整后正好顶死 178 毫米版心",
                )
            else:
                self.assertAlmostEqual(
                    width_mm, 30.65, delta=0.05, msg=f"{letter} 图宽应被正文列收口到预览实测的 30.65 毫米"
                )
        self.assertEqual(order_problems(data, PARAGRAPH_CONTAINERS), [], "制表位和段落属性要符合 schema 顺序")

    def test_fraction_options_measured_as_two_columns_stay_two_columns(self):
        """预览实测两栏的分式选项（如第 10 题）Word 不能因为公式高就退成竖排。"""
        math_ns = "http://schemas.openxmlformats.org/officeDocument/2006/math"
        fraction = etree.fromstring(
            f'<m:oMath xmlns:m="{math_ns}"><m:f><m:num><m:r><m:t>1</m:t></m:r></m:num>'
            "<m:den><m:rad><m:e><m:sSup><m:e><m:r><m:t>x</m:t></m:r></m:e>"
            "<m:sup><m:r><m:t>2</m:t></m:r></m:sup></m:sSup></m:e></m:rad></m:den></m:f></m:oMath>"
        )
        segments = [{"type": "math", "raw": "1/√(x²)", "omml": fraction}]
        fields = {f"options.{key}": [{"type": "text", "segments": segments}] for key in "ABCD"}
        question = item(fields=fields)
        self.assertEqual(export._tab_option_columns(question, options_for()), 1, "没有实测栏数时高度保护仍退竖排")
        self.assertEqual(
            export._tab_option_columns(question, options_for(option_columns={question["id"]: 2})),
            2,
            "预览实测两栏的分式选项，宽度放得下就照预览排两栏",
        )
