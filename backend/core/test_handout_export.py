"""讲义模式（handout_tree）三端一致性与 Word/PDF/接口验收测试。"""

import io
import json
import re
import xml.etree.ElementTree as ET
import zipfile
from pathlib import Path

from django.conf import settings
from django.test import SimpleTestCase

from . import (
    library_drafts,
    library_export,
    library_pdf,
    question_relations as relations,
    test_library_transfer as transfer_tests,
)

W_NS = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"


def _rendered_text_field(text: str) -> dict:
    src = str(text or "")
    if not src:
        return {"source": "", "blocks": []}
    return {
        "source": src,
        "blocks": [
            {"type": "text", "start": 0, "end": len(src), "segments": [{"type": "text", "start": 0, "end": len(src)}]}
        ],
    }


def _rendered_fields_for(pub) -> dict:
    content = pub.content or {}
    fields = {"stem": _rendered_text_field(content.get("stem", ""))}
    options = content.get("options") or {}
    for key in "ABCDEFGH":
        fields[f"options.{key}"] = _rendered_text_field(options.get(key, ""))
    fields["answer"] = _rendered_text_field(content.get("answer", ""))
    fields["analysis"] = _rendered_text_field(content.get("analysis", ""))
    return fields


class HandoutFixtureTests(SimpleTestCase):
    def test_python_handout_layout_matches_shared_fixture(self):
        fixture_path = Path(settings.FRONTEND_ROOT) / "testdata" / "handout_layout.json"
        fixture = json.loads(fixture_path.read_text(encoding="utf-8"))
        self.assertEqual(relations.HANDOUT_INDENT_STEP_MM, fixture["step_mm"])
        self.assertEqual(relations.HANDOUT_MAX_DEPTH, fixture["max_depth"])
        for case in fixture["cases"]:
            with self.subTest(case=case["name"]):
                actual = relations.handout_layout(case["ids"], edges=case["edges"])
                self.assertEqual(actual, case["expected"])
                self.assertEqual(len(actual), len(case["ids"]))

    def test_print_options_accepts_handout_tree(self):
        parsed = library_drafts._print_options({"group_mode": "handout_tree"})
        self.assertEqual(parsed["group_mode"], "handout_tree")
        with self.assertRaises(library_drafts.DraftError):
            library_drafts._print_options({"group_mode": "invalid_mode"})


class HandoutExportIntegrationTests(transfer_tests.TransferFixture):
    _publish = transfer_tests.SelectiveExportTests._publish

    def setUp(self):
        super().setUp()
        self.a, self.b, self.c = [self._publish(q) for q in self.questions]
        relations.handle(
            {
                "action": "add",
                "parent_id": str(self.a.pk),
                "child_id": str(self.b.pk),
                "relation_type": "guiding",
                "sort_order": 1,
                "note": "先判断单调性",
            }
        )
        relations.handle(
            {
                "action": "add",
                "parent_id": str(self.b.pk),
                "child_id": str(self.c.pk),
                "relation_type": "guiding",
                "sort_order": 1,
                "note": "再讨论参数范围",
            }
        )

    def test_batch_reports_missing_guiding_count_and_expand_chain_fills_it(self):
        res = self.client.post(
            "/api/library/batch",
            data=json.dumps({"ids": [str(self.a.pk)]}),
            content_type="application/json",
            HTTP_X_QB_REQUEST="1",
        )
        self.assertEqual(res.status_code, 200)
        body = res.json()
        self.assertEqual(body["missing_guiding_count"], 2)
        self.assertEqual(body["guiding_edges"], [])

        exp = self.client.post(
            "/api/library/relations",
            data=json.dumps({"action": "expand_chain", "ids": [str(self.a.pk)]}),
            content_type="application/json",
            HTTP_X_QB_REQUEST="1",
        )
        self.assertEqual(exp.status_code, 200)
        exp_body = exp.json()
        self.assertEqual(exp_body["ids"], [str(self.a.pk), str(self.b.pk), str(self.c.pk)])
        self.assertEqual(exp_body["added_ids"], [str(self.b.pk), str(self.c.pk)])
        self.assertEqual(exp_body["added_count"], 2)
        self.assertEqual(len(exp_body["guiding_edges"]), 2)

        res2 = self.client.post(
            "/api/library/batch",
            data=json.dumps({"ids": exp_body["ids"]}),
            content_type="application/json",
            HTTP_X_QB_REQUEST="1",
        )
        self.assertEqual(res2.status_code, 200)
        self.assertEqual(res2.json()["missing_guiding_count"], 0)
        self.assertEqual(len(res2.json()["guiding_edges"]), 2)

    def test_word_export_handout_tree_indents_levels_and_preserves_by_type(self):
        pubs = [self.a, self.b, self.c]
        ids = [str(p.pk) for p in pubs]
        rendered_fields = {str(p.pk): _rendered_fields_for(p) for p in pubs}
        payload = {
            "ids": ids,
            "title": "函数单调性讲义",
            "print_options": {"group_mode": "handout_tree", "document": "combined", "answer_layout": "appendix"},
            "rendered_fields": rendered_fields,
            "format": "docx",
        }
        docx_bytes, _filename, _content_type, count = library_export.export(payload)
        self.assertEqual(count, 3)

        with zipfile.ZipFile(io.BytesIO(docx_bytes)) as zf:
            xml_bytes = zf.read("word/document.xml")
        root = ET.fromstring(xml_bytes)

        paragraphs = []
        for para in root.iter(f"{W_NS}p"):
            text = "".join(t.text or "" for t in para.iter(f"{W_NS}t"))
            p_pr = para.find(f"{W_NS}pPr")
            ind = p_pr.find(f"{W_NS}ind") if p_pr is not None else None
            p_bdr = p_pr.find(f"{W_NS}pBdr") if p_pr is not None else None
            left_twips = int(ind.attrib[f"{W_NS}left"]) if (ind is not None and f"{W_NS}left" in ind.attrib) else 0
            hanging_twips = (
                int(ind.attrib[f"{W_NS}hanging"]) if (ind is not None and f"{W_NS}hanging" in ind.attrib) else 0
            )
            has_rail = p_bdr is not None and p_bdr.find(f"{W_NS}left") is not None
            paragraphs.append((text, left_twips, hanging_twips, has_rail))

        all_text = "\n".join(text for text, *_ in paragraphs)
        self.assertIn("先判断单调性", all_text)
        self.assertIn("再讨论参数范围", all_text)

        # 找到 1. / 1.1 / 1.1.1 三道题首段，验证视觉起点 (left - hanging) 严格按 0 / 8mm / 16mm 递增
        def find_first(prefix: str):
            for entry in paragraphs:
                if entry[0].startswith(prefix):
                    return entry
            self.fail(f"未找到以 {prefix!r} 开头的题干段落")

        p1 = find_first("1.")
        p11 = find_first("1.1")
        p111 = find_first("1.1.1")
        # 8mm = 8 / 25.4 * 1440 ≈ 453.5 twips
        start_1 = p1[1] - p1[2]
        start_11 = p11[1] - p11[2]
        start_111 = p111[1] - p111[2]
        self.assertAlmostEqual(start_1, 0, delta=15)
        self.assertAlmostEqual(start_11, 454, delta=15)
        self.assertAlmostEqual(start_111, 907, delta=15)
        self.assertFalse(p1[3])
        self.assertTrue(p11[3])
        self.assertTrue(p111[3])

        # 常规 by_type 导出绝不带讲义左引导线
        normal_payload = {**payload, "print_options": {"group_mode": "by_type", "document": "questions"}}
        normal_bytes, _, _, _ = library_export.export(normal_payload)
        with zipfile.ZipFile(io.BytesIO(normal_bytes)) as zf:
            normal_xml = zf.read("word/document.xml").decode("utf-8")
        self.assertNotIn("CBD5E1", normal_xml)

    def test_pdf_html_document_embeds_handout_layout_and_css(self):
        pubs = [self.a, self.b, self.c]
        ids = [str(p.pk) for p in pubs]
        rendered_fields = {str(p.pk): _rendered_fields_for(p) for p in pubs}
        options = library_drafts._print_options({"group_mode": "handout_tree", "document": "combined"}, ids=ids)
        captured, _use_ai = library_export._capture(ids, rendered_fields, options, "pdf")
        html_doc = library_pdf._html_document(captured, "函数讲义", options)
        self.assertIn('.print-question[data-handout-depth="1"]', html_doc)
        self.assertIn(".print-handout-note", html_doc)
        match = re.search(r'<script[^>]*id="examData"[^>]*>([\s\S]*?)</script>', html_doc)
        self.assertIsNotNone(match)
        data = json.loads(match.group(1))
        self.assertEqual(data["sectionHeadings"], {})
        self.assertEqual([e["label"] for e in data["handoutLayout"]], ["1", "1.1", "1.1.1"])
        self.assertEqual([e["indent_mm"] for e in data["handoutLayout"]], [0.0, 8.0, 16.0])
        self.assertEqual(data["handoutLayout"][1]["note"], "先判断单调性")
