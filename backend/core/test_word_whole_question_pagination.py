"""导出 Word：预览里整道排在一页的题，Word 也必须整题同页。

实测出来的缺陷（19 题对照卷，「两行两个」布局，真 Word 渲染）：

    预览：第 5 题（四个选项图）整道在第 2 页顶部，2×2 两栏。
    Word：题干留在第 1 页页底，四个选项图甩到第 2 页 —— 半道题。

病根：紧凑（compact）模式里 `_pagination` 把每段的 keepNext 都归零，Word 可以
在任意段落边界把题拆开；预览的分页器 (`exam-layout.js` 的 compose) 却会把放
不下的整道题挪到下一页。两边各排各的页，老师核对的是屏幕、拿到手的是文件。

修法：预览把「整道排在同一页（没被切成 .exam-fragment 续片）」的题目名单
（measured_whole_questions）随 print_options 送进导出；Word 照单把这道题的
题目内容（题干 / 配图 / 选项 / 选项表）逐段 keepNext + keepLines 链成同页，
放不下就整道挪到下一页。答题留白、续页标题不进链，仍照预览量好的分段跨页。
名单里没有的题保持紧凑流程，可以按段落拆 —— 预览里本来就跨页的长题不受影响。
"""

import io

from django.test import SimpleTestCase
from docx import Document
from docx.oxml.ns import qn
from docx.shared import Mm

from . import library_drafts, library_export as export

CHOICE = "99999999-9999-4999-8999-999999999999"
OTHER = "88888888-8888-4888-8888-888888888888"


def _text(raw):
    return [{"type": "text", "segments": [{"type": "text", "raw": raw}]}]


def _item(uid, where, stem, options=None, answer="B", analysis="由定义可知。"):
    options = options or {"A": "x > 1", "B": "x < 1", "C": "x = 1", "D": "x ≥ 1"}
    fields = {"stem": _text(stem), "answer": _text(answer), "analysis": _text(analysis)}
    for letter, value in options.items():
        fields[f"options.{letter}"] = _text(value)
    return {
        "id": uid,
        "where": where,
        "type": "single_choice",
        "content": {"stem": stem, "options": options, "origin": "", "body_mode": "text"},
        "extras": {},
        "selected": {"answer": answer, "analysis": analysis},
        "ai": False,
        "hash": "",
        "fields": fields,
        "images": [],
        "solution_images": [],
        "solution_id": None,
        "selection_revision": None,
        "solution_explicit": False,
    }


def _one():
    return [_item(CHOICE, "第 1 题", "下列各式中，正确的是（　　）")]


def _two():
    return [
        _item(CHOICE, "第 1 题", "下列各式中，正确的是（　　）"),
        _item(
            OTHER,
            "第 2 题",
            "已知集合 A = {1, 2}，B = {2, 3}，则 A ∩ B =（　　）",
            {"A": "{1}", "B": "{2}", "C": "{3}", "D": "{1, 2, 3}"},
            "B",
            "交集取公共元素。",
        ),
    ]


def _document(captured, whole, *, answer_space=8, pagination="compact", ids=None):
    options = library_drafts._print_options(
        {
            "document": "questions",
            "question_breaks": [],
            "answer_space": answer_space,
            "pagination": pagination,
            "measured_whole_questions": whole,
        },
        {"answer_layout": "appendix", "student_info": True},
        ids=ids if ids is not None else [item["id"] for item in captured],
    )
    options["option_columns"] = {item["id"]: 4 for item in captured}
    payload = export._document(captured, "整题同页对照卷", options, "questions")
    return Document(io.BytesIO(payload))


def _flag(paragraph, name):
    pPr = paragraph._p.pPr
    node = pPr.find(qn("w:" + name)) if pPr is not None else None
    return node.get(qn("w:val")) if node is not None else None


def _is_answer_slice(paragraph):
    """答题留白是固定行高（w:lineRule="exact"）的空段。"""
    pPr = paragraph._p.pPr
    spacing = pPr.find(qn("w:spacing")) if pPr is not None else None
    return spacing is not None and spacing.get(qn("w:lineRule")) == "exact" and not paragraph.text.strip()


class WholeQuestionPrintOptionTests(SimpleTestCase):
    """print_options 白名单收 measured_whole_questions，坏数据进不了导出。"""

    def test_selected_question_ids_are_accepted_in_order(self):
        result = library_drafts._print_options({"measured_whole_questions": [OTHER, CHOICE]}, ids=[CHOICE, OTHER])
        self.assertEqual(result["measured_whole_questions"], [OTHER, CHOICE])

    def test_defaults_to_an_empty_list(self):
        self.assertEqual(library_drafts._print_options({})["measured_whole_questions"], [])

    def test_non_list_and_bad_ids_are_rejected(self):
        for bad in ("abc", {"x": True}, None, 3, True):
            with self.subTest(bad=bad):
                with self.assertRaises(library_drafts.DraftError):
                    library_drafts._print_options({"measured_whole_questions": bad})
        with self.assertRaises(library_drafts.DraftError):
            library_drafts._print_options({"measured_whole_questions": [CHOICE, CHOICE]})
        with self.assertRaises(library_drafts.DraftError):
            library_drafts._print_options({"measured_whole_questions": ["not-a-uuid"]})

    def test_an_unselected_question_is_rejected(self):
        with self.assertRaises(library_drafts.DraftError):
            library_drafts._print_options({"measured_whole_questions": [OTHER]}, ids=[CHOICE])

    def test_page_starts_and_fragment_starts_are_accepted(self):
        result = library_drafts._print_options(
            {"measured_page_starts": [OTHER], "measured_fragment_starts": {CHOICE: ["（2）"]}}, ids=[CHOICE, OTHER]
        )
        self.assertEqual(result["measured_page_starts"], [OTHER])
        self.assertEqual(result["measured_fragment_starts"], {CHOICE: ["（2）"]})
        self.assertEqual(library_drafts._print_options({})["measured_page_starts"], [])
        self.assertEqual(library_drafts._print_options({})["measured_fragment_starts"], {})

    def test_bad_page_starts_and_fragment_starts_are_rejected(self):
        for bad in ("abc", {"x": True}, [CHOICE, CHOICE], ["not-a-uuid"]):
            with self.subTest(bad=bad):
                with self.assertRaises(library_drafts.DraftError):
                    library_drafts._print_options({"measured_page_starts": bad})
        for bad in ([], {"x": "（2）"}, {CHOICE: "（2）"}, {CHOICE: [" "]}, {CHOICE: ["x" * 21]}):
            with self.subTest(bad=bad):
                with self.assertRaises(library_drafts.DraftError):
                    library_drafts._print_options({"measured_fragment_starts": bad})
        with self.assertRaises(library_drafts.DraftError):
            library_drafts._print_options({"measured_fragment_starts": {OTHER: ["（2）"]}}, ids=[CHOICE])


class PageStartBreakTests(SimpleTestCase):
    def test_page_start_question_gets_a_page_break_before_it(self):
        options = library_drafts._print_options(
            {
                "document": "questions",
                "answer_space": 0,
                "measured_whole_questions": [CHOICE, OTHER],
                "measured_page_starts": [OTHER],
            },
            {"answer_layout": "appendix", "student_info": False},
            ids=[CHOICE, OTHER],
        )
        payload = export._document(_two(), "页首对照卷", options, "questions")
        document = Document(io.BytesIO(payload))
        second = next(p for p in document.paragraphs if p.text.startswith("2."))
        self.assertIsNotNone(
            second._p.pPr.find(qn("w:pageBreakBefore")), "预览第 2 页从第 2 题开始，Word 也应在它前面分页"
        )

    def test_fragment_start_marker_gets_a_page_break_before_that_subquestion(self):
        document = Document()
        document.add_paragraph("19. 题干")
        document.add_paragraph("（1）第一问")
        document.add_paragraph("（2）第二问")
        document.add_paragraph("（3）第三问")
        export._fragment_page_breaks(document, 0, ["（2）"])
        flags = [
            p._p.pPr.find(qn("w:pageBreakBefore")) is not None if p._p.pPr is not None else False
            for p in document.paragraphs
        ]
        self.assertEqual(flags, [False, False, True, False])


class WholeQuestionPaginationTests(SimpleTestCase):
    """整题同页：题目内容链成同页，答题留白不进链；名单外的题保持紧凑可拆。"""

    def test_content_paragraphs_are_chained_with_keep_next_and_keep_lines(self):
        document = _document(_one(), [CHOICE])
        paragraphs = document.paragraphs
        stem = next(p for p in paragraphs if p.text.startswith("1."))
        options_row = next(p for p in paragraphs if p.text.strip().startswith("A."))
        self.assertEqual(_flag(stem, "keepNext"), "1", "题干没有跟后面的选项链在一起")
        self.assertEqual(_flag(stem, "keepLines"), "1", "题干允许段内拆行")
        self.assertEqual(_flag(options_row, "keepNext"), "0", "最后一段内容必须松开 keepNext，不能把留白/下一题拉进来")
        self.assertEqual(_flag(options_row, "keepLines"), "1", "选项行允许段内拆行")

    def test_answer_space_and_continuation_labels_stay_out_of_the_chain(self):
        document = _document(_one(), [CHOICE], answer_space=8)
        slices = [p for p in document.paragraphs if _is_answer_slice(p)]
        self.assertTrue(slices, "8 毫米留白应当写出固定行高的空段")
        for slice_paragraph in slices:
            self.assertEqual(_flag(slice_paragraph, "keepNext"), "0", "答题留白被绑进了整题、页底就留不出空白")
            self.assertEqual(_flag(slice_paragraph, "keepLines"), "0")

    def test_questions_outside_the_measured_list_keep_the_compact_flow(self):
        document = _document(_two(), [CHOICE])
        paragraphs = document.paragraphs
        stems = [p for p in paragraphs if p.text.startswith("1.") or p.text.startswith("2.")]
        self.assertEqual(len(stems), 2)
        self.assertEqual(_flag(stems[0], "keepNext"), "1", "名单里的第 1 题应当整题同页")
        self.assertEqual(_flag(stems[1], "keepNext"), "0", "名单外的第 2 题必须保持紧凑可拆")
        self.assertEqual(_flag(stems[1], "keepLines"), "0")

    def test_without_the_list_compact_questions_stay_breakable(self):
        """没量到名单（老客户端 / 无预览）：行为退回原来的紧凑流程。"""
        document = _document(_one(), [], answer_space=0)
        stem = next(p for p in document.paragraphs if p.text.startswith("1."))
        self.assertEqual(_flag(stem, "keepNext"), "0")
        self.assertEqual(_flag(stem, "keepLines"), "0")

    def test_the_chain_never_leaks_into_the_next_question(self):
        document = _document(_two(), [CHOICE, OTHER], answer_space=0)
        paragraphs = document.paragraphs
        stems = [p for p in paragraphs if p.text.startswith("1.") or p.text.startswith("2.")]
        option_rows = [p for p in paragraphs if p.text.strip().startswith("A.")]
        self.assertEqual(len(stems), 2)
        self.assertEqual(len(option_rows), 2)
        for stem in stems:
            self.assertEqual(_flag(stem, "keepNext"), "1")
        for row in option_rows:
            self.assertEqual(_flag(row, "keepNext"), "0", "每道题最后一段都要松开 keepNext")
            self.assertEqual(_flag(row, "keepLines"), "1")

    def test_a_table_inside_whole_question_content_keeps_its_last_row_released(self):
        """题目内容以表格收尾时：表内段落链住，但最后一行松 keepNext（同 _keep_unit 规矩）。"""
        document = Document()
        stem = document.add_paragraph("1. 题干")
        table = document.add_table(rows=2, cols=1)
        table.cell(0, 0).paragraphs[0].add_run("第一行")
        table.cell(0, 0).add_paragraph("第一行第二段")
        table.cell(1, 0).paragraphs[0].add_run("第二行")
        trailing = document.add_paragraph("答题留白")
        export._keep_elements([stem._p, table._tbl])
        self.assertEqual(_flag(stem, "keepNext"), "1")
        self.assertEqual(_flag(stem, "keepLines"), "1")
        first_rows = table.rows[0].cells[0].paragraphs
        for paragraph in first_rows:
            self.assertEqual(_flag(paragraph, "keepNext"), "1")
            self.assertEqual(_flag(paragraph, "keepLines"), "1")
        last = table.rows[1].cells[0].paragraphs[0]
        self.assertEqual(_flag(last, "keepNext"), "0", "表格最后一行必须松开 keepNext")
        self.assertEqual(_flag(last, "keepLines"), "1")
        self.assertEqual(_flag(trailing, "keepNext"), None, "表单外的段落不该被波及")
