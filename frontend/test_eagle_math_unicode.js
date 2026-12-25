"use strict";

// #153 回归测试：workbench normalizeMathUnicodeText 在数学环境内不二次包 $，
// 只在数学环境外包 $，避免 $PE⊥AB$ 炸成 $PE$\perp$AB$。
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const test = require("node:test");

const { functionSource } = require("./test_eagle_source");

function loadNormalizer() {
  const wbJs = fs.readFileSync(path.join(__dirname, "eagle", "workbench.js"), "utf8");
  const qbJs = fs.readFileSync(path.join(__dirname, "qb-render.js"), "utf8");
  const dictMatch = wbJs.match(/const MATH_UNICODE_TO_LATEX = \{[\s\S]*?\};/);
  assert.ok(dictMatch, "应找到 MATH_UNICODE_TO_LATEX");
  const escapedSrc = functionSource(wbJs, "isEscapedAt");
  const innerSrc = functionSource(wbJs, "replaceMathUnicodeInsideMath");
  const textSrc = functionSource(wbJs, "normalizeMathUnicodeText");
  assert.ok(escapedSrc && innerSrc && textSrc, "应找到 normalizeMathUnicodeText 辅助函数");

  const ctx = { RegExp, Math, Array, String };
  vm.runInNewContext(
    `${dictMatch[0]}\nconst MATH_UNICODE_RE = /[∥⊥∠≤≥≠≈≡≌∽△∵∴]/g;\n${escapedSrc}\n${innerSrc}\n${textSrc}`,
    ctx,
  );
  return { normalizeMathUnicodeText: ctx.normalizeMathUnicodeText, qbJs };
}

test("#153: math delimiters with Unicode symbols never get nested $", () => {
  const { normalizeMathUnicodeText } = loadNormalizer();
  const sample = "如图，在正方形$ABCD$中，$P$为对角线$AC$上任一点，$PE⊥AB,PF⊥BC,$求证：$DP⊥EF.$且 AB∥CD";
  const got = normalizeMathUnicodeText(sample);
  assert.equal(
    got,
    "如图，在正方形$ABCD$中，$P$为对角线$AC$上任一点，$PE\\perp AB,PF\\perp BC,$求证：$DP\\perp EF.$且 AB$\\parallel$CD",
  );
});

test("#153: display, bracket, paren, and escaped dollar cases behave safely", () => {
  const { normalizeMathUnicodeText, qbJs } = loadNormalizer();
  assert.equal(normalizeMathUnicodeText("$$a≤b$$ 与 \\(∠ABC=90°\\) 以及 \\[x≠y\\]"), "$$a\\leq b$$ 与 \\(\\angle ABC=90°\\) 以及 \\[x\\neq y\\]");
  assert.equal(normalizeMathUnicodeText("价格 \\$5，AB⊥CD"), "价格 \\$5，AB$\\perp$CD");
  assert.equal(normalizeMathUnicodeText("$x≈y$ 且 $△ABC≌△DEF$"), "$x\\approx y$ 且 $\\triangle ABC\\cong\\triangle DEF$");
  assert.match(qbJs, /function normalizeUnicodeInsideTex\(/, "qb-render.js 应在交给 KaTeX 前归一化公式内 Unicode 数学符号");
});
