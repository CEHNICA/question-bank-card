"""Issue #84 & PR #85 regression tests: bold vector preservation across intake, textnorm, OMML import, and OneNote."""

from __future__ import annotations

import json
import xml.etree.ElementTree as ET

from django.test import SimpleTestCase, TestCase

from . import intake_agent, intake_panels, library_onenote, readers, textnorm, word_omml
from .models import Paper


class VectorBoldTests(SimpleTestCase):
    def test_prompts_require_bold_vectors_and_subscript_outside(self):
        for prompt in (intake_agent.RULES, intake_panels.TRANSCRIBE, readers.TRANSCRIBE_RULES):
            self.assertIn(r"\boldsymbol{a}", prompt)
            self.assertIn(r"\boldsymbol{0}", prompt)
            self.assertIn(r"\boldsymbol{e}_1", prompt)
            self.assertIn(r"\overrightarrow{AB}", prompt)
            self.assertIn(r"\bm", prompt)
        self.assertIn("图片", intake_agent.RULES)
        self.assertIn("图片", readers.TRANSCRIBE_RULES)

    def test_repair_json_latex_escapes_and_fix_symbols(self):
        # Single-backslash "\boldsymbol{a}" in raw JSON decodes to "\x08oldsymbol{a}"
        raw = '{"questions":[{"number":1,"stem":"已知 $\\boldsymbol{a}$ 与 $\\bm{e_1}$ 及 $\\frac{1}{2}$"}]}'
        broken_raw = raw.replace(r"\\boldsymbol", r"\boldsymbol").replace(r"\\bm", r"\bm").replace(r"\\frac", r"\frac")
        decoded = intake_panels.decode(broken_raw)
        repaired_stem = textnorm.fix_symbols(decoded["questions"][0]["stem"])
        self.assertEqual(repaired_stem, r"已知 $\boldsymbol{a}$ 与 $\boldsymbol{e}_1$ 及 $\frac{1}{2}$")
        self.assertNotIn("\x08", repaired_stem)
        self.assertNotIn("\x0c", repaired_stem)

        self.assertEqual(
            textnorm.fix_symbols(r"设 $\bm{a} + \boldsymbol{e_{12}} = \boldsymbol{0}$"),
            r"设 $\boldsymbol{a} + \boldsymbol{e}_{12} = \boldsymbol{0}$",
        )

    def test_same_reading_detects_missing_bold_while_witness_tolerates_mineru(self):
        bold = {"stem": r"已知向量 $\boldsymbol{a}=(1,2)$", "options": {}}
        mathbf = {"stem": r"已知向量 $\mathbf{a}=(1,2)$", "options": {}}
        plain = {"stem": r"已知向量 $a=(1,2)$", "options": {}}

        self.assertFalse(textnorm.same_reading(bold, plain))
        self.assertTrue(textnorm.same_reading(bold, mathbf))
        self.assertEqual(textnorm.witness_key(bold["stem"]), textnorm.witness_key(plain["stem"]))

    def test_audit_flags_missing_vector_bold_without_false_positives(self):
        missing = [
            {"number": 1, "stem": r"已知平面向量 $a$，$b$ 满足 $|a|=2$。", "options": {}, "regions": [], "figures": []}
        ]
        notes = intake_agent.audit(missing, [], [0])
        self.assertTrue(any("向量" in n and r"\boldsymbol" in n for n in notes), notes)

        ok_bold = [
            {
                "number": 2,
                "stem": r"已知平面向量 $\boldsymbol{a}$ 满足 $|\boldsymbol{a}|=2$。",
                "options": {},
                "regions": [],
                "figures": [],
            }
        ]
        self.assertFalse(any("向量字重" in n for n in intake_agent.audit(ok_bold, [], [0])))

        ok_arrow = [
            {
                "number": 3,
                "stem": r"已知向量 $\overrightarrow{AB}$ 的模为 $2$。",
                "options": {},
                "regions": [],
                "figures": [],
            }
        ]
        self.assertFalse(any("向量字重" in n for n in intake_agent.audit(ok_arrow, [], [0])))

        non_vector = [
            {
                "number": 4,
                "stem": r"建立函数模型，求两直线夹角 $\theta$ 与参数 $a$。",
                "options": {},
                "regions": [],
                "figures": [],
            }
        ]
        self.assertFalse(any("向量字重" in n for n in intake_agent.audit(non_vector, [], [0])))

    def test_word_omml_import_preserves_bold_vectors(self):
        # 1. Explicit OMML <m:rPr><m:sty m:val="bi"/>
        xml_sty = (
            f'<m:oMath xmlns:m="{word_omml.OMML_NS}" xmlns:w="{word_omml.WORD_NS}">'
            "<m:sSub>"
            '<m:e><m:r><m:rPr><m:sty m:val="bi"/></m:rPr><m:t>e</m:t></m:r></m:e>'
            "<m:sub><m:r><m:t>1</m:t></m:r></m:sub>"
            "</m:sSub>"
            "<m:r><m:t>+</m:t></m:r>"
            '<m:r><m:rPr><m:sty m:val="b"/></m:rPr><m:t>0</m:t></m:r>'
            "</m:oMath>"
        )
        tex, _ = word_omml.omml_to_latex(ET.fromstring(xml_sty))
        self.assertEqual(tex, r"\boldsymbol{e}_{1}+\boldsymbol{0}")

        # 2. Unicode Mathematical Bold Italic '𝒂' + '𝟎' without double-wrapping
        xml_uni = (
            f'<m:oMath xmlns:m="{word_omml.OMML_NS}">'
            '<m:r><m:rPr><m:sty m:val="bi"/></m:rPr><m:t>\U0001d482</m:t></m:r>'
            "<m:r><m:t>=</m:t></m:r>"
            "<m:r><m:t>\U0001d7ce</m:t></m:r>"
            "</m:oMath>"
        )
        tex_uni, _ = word_omml.omml_to_latex(ET.fromstring(xml_uni))
        self.assertEqual(tex_uni, r"\boldsymbol{a}=\boldsymbol{0}")

    def test_onenote_latex_to_plain_strips_boldsymbol_and_bm(self):
        self.assertEqual(library_onenote.latex_to_plain(r"$\boldsymbol{a} + \bm{b} = \boldsymbol{0}$"), "a + b = 0")


class VectorBoldDatabaseTests(TestCase):
    def test_parse_page_repairs_json_backspace_in_boldsymbol(self):
        paper = Paper.objects.create(
            filename="vector-test.pdf",
            kind="pdf",
            sha256="a" * 64,
            source_path="vector-test.pdf",
            pages=[{"page_idx": 0, "width": 1000, "height": 1400}],
        )
        raw = (
            (
                '{"questions":[{"number":1,"section":"一、向量","question_type":"free_response",'
                '"boxes":[[50,100,900,260]],"stem":"已知向量 $\\boldsymbol{a}$ 与 $\\bm{e_1}$",'
                '"options":{},"figures":[],"continued":false}],"warnings":[]}'
            )
            .replace(r"\\boldsymbol", r"\boldsymbol")
            .replace(r"\\bm", r"\bm")
        )
        cards, _ = intake_agent.parse_page(raw, paper, 0, None)
        self.assertEqual(len(cards), 1)
        self.assertEqual(cards[0]["stem"], r"已知向量 $\boldsymbol{a}$ 与 $\boldsymbol{e}_1$")

    def test_local_page_cards_bails_to_vision_for_unbolded_vector_page(self):
        paper = Paper.objects.create(
            filename="vector-book.pdf",
            kind="pdf",
            sha256="b" * 64,
            source_path="vector-book.pdf",
            pages=[{"page_idx": 0, "width": 1000, "height": 1400}],
            processing_plan={"mode": "mineru"},
        )
        blocks = [
            {
                "seq": 0,
                "page_idx": 0,
                "type": "text",
                "bbox": [60, 100, 900, 220],
                "text": r"1. 已知平面向量 $a$，$b$ 满足 $|a|=1$，求 $a \cdot b$。",
                "html": "",
            }
        ]
        plan = [{"number": 1, "regions": [{"page_idx": 0, "bbox": [50, 90, 920, 240]}]}]
        self.assertIsNone(intake_agent._local_page_cards(paper, blocks, plan, 0))

        # When MinerU already preserved bold or arrow notation, the fast shortcut remains available.
        blocks_ok = [
            {
                "seq": 0,
                "page_idx": 0,
                "type": "text",
                "bbox": [60, 100, 900, 220],
                "text": r"1. 已知平面向量 $\boldsymbol{a}$ 满足 $|\boldsymbol{a}|=1$。",
                "html": "",
            }
        ]
        shortcut = intake_agent._local_page_cards(paper, blocks_ok, plan, 0)
        self.assertIsNotNone(shortcut)
        self.assertEqual(len(shortcut[0]), 1)
