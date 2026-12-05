"""Paper layout: one solution figure may sit beside the first analysis paragraph."""

import io

from django.test import SimpleTestCase
from docx import Document
from docx.oxml.ns import qn
from PIL import Image

from . import library_drafts, library_export as export

UID = "11111111-2222-3333-4444-555555555555"


def _png(width=400, height=500):
    buffer = io.BytesIO()
    Image.new("RGB", (width, height), "white").save(buffer, format="PNG")
    return buffer.getvalue()


PANEL_TEXT = (
    "第一段：证明 证法1，如图，不妨令 α ≠ 2kπ + β，k ∈ Z。设单位圆与 x 轴相交于点 A(1,0)，"
    "以 x 轴非负半轴为始边作角 α、β、α − β。\n\n"
    "第二段：连接 A₁P₁、AP，可知弧 AP = 弧 A₁P₁，所以 AP = A₁P₁。根据两点间距离公式，"
    "得 [cos(α − β) − 1]² + sin²(α − β) = (cos α − cos β)² + (sin α − sin β)²。"
)


def _captured(analysis=PANEL_TEXT, *, layout="right", width=75.0):
    return [
        {
            "id": UID,
            "where": "第 1 题",
            "type": "free_response",
            "content": {"stem": "看图作答。", "options": {}, "origin": ""},
            "extras": {},
            "selected": {"answer": "", "analysis": analysis},
            "ai": False,
            "hash": "",
            "fields": {
                "stem": [{"type": "text", "segments": [{"type": "text", "raw": "看图作答。"}]}],
                "answer": [],
                "analysis": [
                    {"type": "text", "segments": [{"type": "text", "raw": analysis}]}
                ],
            },
            "images": [],
            "solution_images": [
                {
                    "bytes": _png(),
                    "size": [400, 500],
                    "display_width": width,
                    "layout": layout,
                    "position": "before",
                    "paragraph": 0,
                    "name": "solution-1.png",
                }
            ],
            "solution_id": None,
            "selection_revision": None,
            "solution_explicit": False,
        }
    ]


def _document(analysis=PANEL_TEXT, *, layout="right", width=75.0):
    options = library_drafts._print_options(
        {"document": "answers", "student_info": False}, {"answer_layout": "appendix"}, ids=[UID]
    )
    payload = export._document(_captured(analysis, layout=layout, width=width), "解析图面板", options, options["document"])
    return Document(io.BytesIO(payload))


def _cell_texts(table):
    return [cell.text.strip() for cell in table.rows[0].cells]


class SolutionFigurePanelTests(SimpleTestCase):
    def test_first_paragraph_and_figure_become_a_borderless_panel(self):
        reopened = _document()
        self.assertEqual(len(reopened.tables), 1, "the paper layout uses exactly one panel table")
        table = reopened.tables[0]
        self.assertEqual(len(table.rows), 1)
        self.assertIn("第一段", _cell_texts(table)[0])
        self.assertIn("第二段", _cell_texts(table)[0], "the panel takes enough paragraphs to fill the figure height")
        tr_pr = table.rows[0]._tr.trPr
        self.assertIsNotNone(tr_pr)
        self.assertTrue(tr_pr.findall(qn("w:cantSplit")), "the panel row must not split across pages")
        borders = table._tbl.tblPr.find(qn("w:tblBorders"))
        self.assertIsNotNone(borders)
        self.assertTrue(all(node.get(qn("w:val")) == "nil" for node in borders))
        extents = []
        for inline in reopened.element.body.xpath(".//wp:inline"):
            extent = inline.find("{http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing}extent")
            if extent is not None:
                extents.append((int(extent.get("cx")) / 36000.0, int(extent.get("cy")) / 36000.0))
        self.assertEqual(len(extents), 1)
        self.assertAlmostEqual(extents[0][0], 75.0, delta=0.2)
        self.assertEqual(
            len(table.rows[0].cells[1]._tc.xpath(".//w:drawing")),
            1,
            "the picture lives in the figure cell, not outside the panel",
        )

    def test_a_long_first_paragraph_falls_back_to_a_full_width_figure(self):
        reopened = _document("长" * 601 + "\n\n第二段。")
        self.assertEqual(len(reopened.tables), 0, "no panel when the first paragraph cannot fit beside the figure")
        extents = [
            int(inline.find("{http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing}extent").get("cx"))
            / 36000.0
            for inline in reopened.element.body.xpath(".//wp:inline")
            if inline.find("{http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing}extent") is not None
        ]
        self.assertEqual(len(extents), 1)
        self.assertAlmostEqual(extents[0], 75.0, delta=0.2)

    def test_a_short_analysis_does_not_get_a_mostly_blank_panel(self):
        reopened = _document("第一段。")
        self.assertEqual(len(reopened.tables), 0, "a panel with a short paragraph would leave a large blank gap")

    def test_left_layout_puts_the_figure_in_the_first_cell(self):
        reopened = _document(layout="left")
        table = reopened.tables[0]
        self.assertEqual(table.rows[0].cells[0].paragraphs[0].text, "")
        # The first cell holds the picture, the second holds the prose.
        self.assertIn("第一段", table.rows[0].cells[1].text)
        self.assertIn("第二段", table.rows[0].cells[1].text)
