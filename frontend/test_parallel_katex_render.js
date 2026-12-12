"use strict";

// 回归测试：\parallel / \nparallel 的 KaTeX 宏不能把 \mkern 裹在 \mathrel{...} 里，
// 否则 KaTeX 输出 <mo>...<mspace/>...</mo>，HTML5 解析 innerHTML 时会把 .katex-html
// 吞进 1px 隐藏的 .katex-mathml 里，导致整条含平行号的公式在页面上凭空消失。
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const katex = require("./vendor/katex/katex.min.js");

const MACRO_FILES = [
  path.join(__dirname, "qb-render.js"),
  path.join(__dirname, "eagle", "workbench.js"),
  path.join(__dirname, "eagle-filter-bar.js"),
  path.join(__dirname, "..", "backend", "core", "library_export.py"),
];

const MACROS = {
  "\\parallel": "\\mkern5mu/\\mkern-6mu/\\mkern5mu",
  "\\nparallel": "\\mkern5mu/\\mkern-6mu/\\mkern-11mu\\backslash\\mkern5mu",
};

test("all KaTeX parallel/nparallel macros avoid <mo><mspace/> MathML nesting", () => {
  for (const file of MACRO_FILES) {
    const source = fs.readFileSync(file, "utf8");
    assert.doesNotMatch(
      source,
      /["']\\\\mathrel\{\/\\\\mkern/,
      `${path.basename(file)} must not wrap \\mkern inside \\mathrel{...}`
    );
    assert.match(source, /\\\\mkern5mu\/\\\\mkern-6mu\/\\\\mkern5mu/, `${path.basename(file)} should use safe \\parallel macro`);
    assert.match(
      source,
      /\\\\mkern5mu\/\\\\mkern-6mu\/\\\\mkern-11mu\\\\backslash\\\\mkern5mu/,
      `${path.basename(file)} should use safe \\nparallel macro`
    );
  }
});

test("KaTeX renderToString output for \\parallel and \\nparallel emits valid MathML without <mo>< nesting", () => {
  for (const expr of ["AD \\parallel", "AB \\parallel CD", "AB \\nparallel CD"]) {
    const html = katex.renderToString(expr, {
      displayMode: false,
      throwOnError: true,
      strict: "ignore",
      macros: MACROS,
    });
    const split = html.indexOf('<span class="katex-html"');
    assert.ok(split > 0, `expected .katex-html in output for ${expr}`);
    const mathml = html.slice(0, split);
    assert.equal(mathml.includes("<mo><"), false, `invalid <mo>< nesting in MathML for ${expr}: ${mathml}`);
    assert.ok(html.slice(split).includes("/"), `expected visible slash glyphs in .katex-html for ${expr}`);
  }
});
