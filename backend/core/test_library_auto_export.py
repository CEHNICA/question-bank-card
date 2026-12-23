"""Server-side formula layout + existing exporters through /api/library/export-auto.

The endpoint exists so an agent (CLI / MCP) can export a paper without opening
the browser preview: no caller-supplied rendered_fields, but the same verified
ExamExport code runs in a fresh headless browser before the usual strict check.
"""

from __future__ import annotations

import io
import json
import os
import unittest
import zipfile
from unittest import mock

from django.test import TestCase, override_settings
from django.urls import path
from lxml import etree

from . import library_auto_export, library_drafts
from .test_library_export import ExportFixture, NS, field

urlpatterns = [path("api/library/export-auto", library_auto_export.export_auto_view)]


def auto_fields(publication):
    content = publication.content
    fields = {
        "stem": field(content.get("stem") or ""),
        "origin": field(content.get("origin") or ""),
        "answer": field(content.get("answer") or ""),
        "analysis": field(content.get("analysis") or ""),
    }
    fields.update({f"options.{key}": field(value) for key, value in (content.get("options") or {}).items()})
    return fields


@override_settings(ROOT_URLCONF="core.test_library_auto_export")
class AutoExportTests(ExportFixture, TestCase):
    def post(self, payload):
        return self.client.post(
            "/api/library/export-auto",
            json.dumps(payload),
            content_type="application/json",
            HTTP_X_QB_REQUEST="1",
        )

    def test_docx_export_needs_no_rendered_fields_from_the_caller(self):
        first = self.publication(
            stem="下面哪一项正确（　）",
            kind="single_choice",
            options={"A": "甲", "B": "乙", "C": "丙", "D": "丁"},
            answer="B",
            origin="",
        )
        second = self.publication(stem="计算二分之一加三分之一。", answer="六分之五", analysis="通分后再相加")
        expected = {str(first.id): auto_fields(first), str(second.id): auto_fields(second)}
        with mock.patch.object(library_auto_export, "_serialize_fields", return_value=expected) as serialize:
            response = self.post(
                {
                    "ids": [str(first.id), str(second.id)],
                    "title": "自动卷",
                    "format": "docx",
                    "print_options": {"document": "combined", "answer_layout": "appendix", "answer_space": 0},
                }
            )
        self.assertEqual(response.status_code, 200, response.content[:400])
        self.assertTrue(response["Content-Type"].startswith("application/vnd.openxmlformats"))
        self.assertEqual(response["X-Question-Count"], "2")
        serialize.assert_called_once()
        ids, options, output_format, _solutions = serialize.call_args.args
        self.assertEqual(ids, [str(first.id), str(second.id)])
        self.assertEqual(options["document"], "combined")
        self.assertEqual(output_format, "docx")
        with zipfile.ZipFile(io.BytesIO(response.content)) as archive:
            tree = etree.fromstring(archive.read("word/document.xml"))
        self.assertEqual(tree.findall(".//w:tbl", NS), [])
        self.assertIn("自动卷", "".join(tree.itertext()))

    def test_split_zip_and_rejection_paths(self):
        pub = self.publication(stem="解答题", answer="42", analysis="过程")
        expected = {str(pub.id): auto_fields(pub)}
        with mock.patch.object(library_auto_export, "_serialize_fields", return_value=expected):
            response = self.post(
                {
                    "ids": [str(pub.id)],
                    "title": "分卷",
                    "format": "split",
                    "print_options": {"document": "questions"},
                }
            )
        self.assertEqual(response.status_code, 200)
        self.assertTrue(response["Content-Type"].startswith("application/zip"))
        with zipfile.ZipFile(io.BytesIO(response.content)) as archive:
            names = archive.namelist()
        self.assertEqual(len(names), 2)
        self.assertIn("题目卷", names[0])

        bad = self.client.post(
            "/api/library/export-auto",
            json.dumps({"ids": [str(pub.id)], "format": "exe"}),
            content_type="application/json",
            HTTP_X_QB_REQUEST="1",
        )
        self.assertEqual(bad.status_code, 400)
        self.assertIn("导出格式", bad.json()["error"])

        with mock.patch.object(library_auto_export, "_field_document", return_value="<html></html>"):
            with mock.patch.object(library_auto_export, "_evaluate_fields", return_value={}):
                broken = self.post({"ids": [str(pub.id)], "format": "pdf"})
        self.assertEqual(broken.status_code, 422)
        self.assertIn("自动排版结果", broken.json()["error"])

    def test_unknown_extra_field_is_rejected(self):
        pub = self.publication(stem="题干")
        response = self.post({"ids": [str(pub.id)], "format": "pdf", "rendered_fields": {}})
        self.assertEqual(response.status_code, 400)
        self.assertIn("不支持的字段", response.json()["error"])

    def test_duplicate_ids_rejected_before_browser(self):
        pub = self.publication(stem="题干")
        response = self.post({"ids": [str(pub.id), str(pub.id)], "format": "docx"})
        self.assertEqual(response.status_code, 400)
        self.assertIn("重复", response.json()["error"])


@unittest.skipUnless(
    os.environ.get("QB_EXPORT_BROWSER_TEST") == "1", "set QB_EXPORT_BROWSER_TEST=1 to run the real browser export"
)
@override_settings(ROOT_URLCONF="core.test_library_auto_export")
class AutoExportBrowserTests(ExportFixture, TestCase):
    def post(self, payload):
        return self.client.post(
            "/api/library/export-auto",
            json.dumps(payload),
            content_type="application/json",
            HTTP_X_QB_REQUEST="1",
        )

    def test_real_browser_typesets_formulas_for_both_pdf_and_docx(self):
        choice = self.publication(
            stem="集合 $A=\\{1,2\\}$ 的子集个数是（　）",
            kind="single_choice",
            options={"A": "$2$", "B": "$3$", "C": "$4$", "D": "$5$"},
            answer="C",
            origin="",
        )
        solution = self.publication(
            stem="化简 $\\frac{1}{2}+\\frac{1}{3}$ 并求值。",
            kind="fill_blank",
            answer="$\\frac{5}{6}$",
            analysis="通分得 $\\frac{3}{6}+\\frac{2}{6}=\\frac{5}{6}$。",
        )
        payload = {
            "ids": [str(choice.id), str(solution.id)],
            "title": "自动排版实测",
            "print_options": {"document": "combined", "answer_layout": "appendix", "answer_space": 0},
        }
        docx = self.post({**payload, "format": "docx"})
        self.assertEqual(docx.status_code, 200, docx.content[:300])
        self.assertEqual(docx["X-Question-Count"], "2")
        self.assertEqual(docx["Content-Type"].split(";")[0], "application/vnd.openxmlformats-officedocument.wordprocessingml.document")
        with zipfile.ZipFile(io.BytesIO(docx.content)) as archive:
            tree = etree.fromstring(archive.read("word/document.xml"))
        self.assertNotEqual(tree.findall(".//m:oMath", NS), [], "公式必须以 OMML 写入 Word")
        self.assertEqual(tree.findall(".//w:tbl", NS), [], "选项仍应走制表位，绝不出现表格")

        pdf = self.post({**payload, "format": "pdf"})
        self.assertEqual(pdf.status_code, 200, pdf.content[:300])
        self.assertEqual(pdf["Content-Type"], "application/pdf")
        self.assertTrue(pdf.content.startswith(b"%PDF-"))
        self.assertGreaterEqual(int(pdf["X-Page-Count"]), 1)

        options = library_drafts._print_options(payload["print_options"], {"answer_layout": "appendix"})
        self.assertEqual(options["answer_space"], 0)