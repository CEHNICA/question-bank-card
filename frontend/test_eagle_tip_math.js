"use strict";

// 紧凑行 / 试题篮的题干速览气泡：带 LaTeX 的题干不能在气泡里露出 $...$ 源码。
const assert = require("node:assert/strict");
const { eagleSource } = require("./test_eagle_source");

const html = eagleSource();

// 1. 两个题干速览入口（紧凑行 + 试题篮）都声明了「这段提示含数学公式」
const mathTipCount = (html.match(/data-tip-math="1"/g) || []).length;
assert.ok(mathTipCount >= 2, `紧凑行与试题篮的题干气泡都应带 data-tip-math，实际 ${mathTipCount} 处`);
assert.match(
  html,
  /class="eagle-compact-stem[^"]*"\$\{q\.isSourceImage \? '' : ` data-tip-title="\$\{escapeHtml\(\(q\.rawStem[\s\S]{0,80}data-tip-math="1"`\}/,
  "紧凑行题干气泡必须带 data-tip-math",
);
assert.match(
  html,
  /<p class="truncate text-slate-600 text-xs font-serif min-w-0"\$\{q\.isSourceImage \? '' : ` data-tip-title="\$\{escapeHtml\(\(q\.rawStem[\s\S]{0,80}data-tip-math="1"`\}>/,
  "试题篮题干气泡必须带 data-tip-math",
);

// 2. 气泡显示时：题干放进正文层，正文仍用 textContent 写入，再对公式提示调用 KaTeX（不把题干当 HTML 注入）
assert.match(html, /function renderEagleTipMath\(el\) \{/);
assert.match(html, /window\.renderMathInElement\(el, \{/);
assert.match(
  html,
  /const mathTip = anchor\.getAttribute\('data-tip-math'\) === '1';/,
  "只有显式标记的题干气泡才排公式",
);
assert.match(html, /\(mathTip && !body && title\)/, "题干速览放进正文层，不用标题粗体样式");
assert.match(html, /const mathBody = mathTip && Boolean\(body\);/);
assert.match(html, /bodyEl\.classList\.toggle\('eagle-hover-tip-math', mathBody\);/);
assert.match(html, /if \(mathBody\) renderEagleTipMath\(bodyEl\);/);
const showTipBody = html.slice(html.indexOf("function showEagleHoverTip("));
const bodyAssign = showTipBody.indexOf("bodyEl.textContent = body;");
const mathCall = showTipBody.indexOf("if (mathBody) renderEagleTipMath(bodyEl);");
assert.ok(bodyAssign >= 0 && mathCall > bodyAssign, "先 textContent 再排公式，顺序不能反");

// 3. 气泡里的公式样式
assert.match(html, /#eagleHoverTip \.eagle-hover-tip-body\.eagle-hover-tip-math/);

console.log("eagle tip math tests passed");