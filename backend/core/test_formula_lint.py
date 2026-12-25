"""Regression tests for formula/mojibake linting and bordered array conversion (#153)."""

from __future__ import annotations

from django.test import SimpleTestCase

from core import formula_lint


class FormulaLintTests(SimpleTestCase):
    def test_unicode_inside_math_is_converted_without_nested_dollars(self):
        raw = "如图，在正方形$ABCD$中，$PE⊥AB,PF⊥BC,$求证：$DP⊥EF.$且 AB∥CD。"
        fixed = formula_lint.normalize_math_unicode_text(raw)
        self.assertIn(r"$PE\perp AB,PF\perp BC,$", fixed)
        self.assertIn(r"$DP\perp EF.$", fixed)
        self.assertIn(r"AB$\parallel$CD", fixed)
        self.assertNotIn(r"$\perp$", fixed)

    def test_unicode_inside_display_and_bracket_math_keeps_delimiters(self):
        raw = r"$$a≤b$$ 与 \(∠ABC=90°\) 以及 \[x≠y\]"
        fixed = formula_lint.normalize_math_unicode_text(raw)
        self.assertEqual(fixed, r"$$a\leq b$$ 与 \(\angle ABC=90°\) 以及 \[x\neq y\]")

    def test_detects_issue_153_rendering_errors(self):
        bad_table = (
            "用向量解决常见平面几何问题的技巧\n"
            "$$\\begin{array}{|c|c|c|}\n"
            "\\hline\n"
            "问题类型 & 知识点 & 公式表示 \\\\ \\hline\n"
            "垂直问题 & 数量积 & $ \\boldsymbol{a} \\perp \\boldsymbol{b} \\Leftrightarrow \\text{（____）} $ \\\\ \\hline\n"
            "\\end{array}$$"
        )
        codes = {item["code"] for item in formula_lint.lint_text_field(bad_table)}
        self.assertIn("nested_dollar_in_display", codes)
        self.assertIn("bordered_array_table", codes)
        self.assertIn("text_special_char", codes)

    def test_detects_percent_in_text_unmatched_dollar_unicode_and_mojibake(self):
        issues = formula_lint.lint_question_fields(
            stem=r"$\text{航班正点率/%}$ $PE⊥AB$",
            options={"A": "缺半边 $x+1", "B": "坏字\ufffd"},
            analysis=r"\begin{array}{cc}a&b",
            check_empty_answer=True,
        )
        codes = {(item["field"], item["code"]) for item in issues}
        self.assertIn(("stem", "text_special_char"), codes)
        self.assertIn(("stem", "unicode_in_math"), codes)
        self.assertIn(("option_A", "unmatched_dollar"), codes)
        self.assertIn(("option_B", "mojibake_char"), codes)
        self.assertIn(("analysis", "unbalanced_env"), codes)
        self.assertIn(("answer", "empty_answer"), codes)

    def test_clean_question_returns_no_issues(self):
        issues = formula_lint.lint_question_fields(
            stem=r"已知 $a \perp b$，且价格为 \$5，求 $\text{正点率/\%}$。",
            options={"A": r"$x \leq 1$", "B": r"$x \geq 2$"},
            answer="A",
            analysis="代入验证即可。",
            check_empty_answer=True,
        )
        self.assertEqual(issues, [])

    def test_convert_bordered_array_to_markdown_table(self):
        raw = (
            "$$\n\\begin{array}{|c|c|}\n\\hline\n"
            "项目 & 公式 \\\\ \\hline\n"
            "平行 & $\\boldsymbol{a} \\parallel \\boldsymbol{b}$ \\\\ \\hline\n"
            "\\end{array}\n$$"
        )
        md = formula_lint.convert_bordered_array_to_markdown(raw)
        self.assertEqual(md, "| 项目 | 公式 |\n| --- | --- |\n| 平行 | $\\boldsymbol{a} \\parallel \\boldsymbol{b}$ |")
        self.assertEqual(formula_lint.lint_text_field(md), [])
