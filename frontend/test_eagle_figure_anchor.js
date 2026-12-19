"use strict";
// 配图随文：figure.anchor 指向正文里引用它的那句话，题卡把图贴回那句话旁边。
// 这些断言盯的是源码文本 —— 前端测试本来就是这么写的。
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { eagleSource } = require("./test_eagle_source");
const App = require("./app.js");

const html = eagleSource();

// 1. 随文用的五个函数都得在
for (const name of [
  "eagleFigureHtml",
  "eagleMathSpans",
  "eagleFigureAnchors",
  "renderEagleStemWithFiguresHtml",
  "renderEagleAnalysisWithFiguresHtml",
]) {
  assert.match(html, new RegExp(`function ${name}\\(`), `缺函数 ${name}`);
}

// 2. 解析专用图（anchor_host='analysis'）不能在题面里出现
assert.match(
  html,
  /filter\(f => f && \(f\.anchor_host \|\| 'stem'\) !== 'analysis'\)/,
  "题面渲染必须跳过解析专用图",
);
assert.match(html, /filter\(f => f && \(f\.anchor_host \|\| 'stem'\) === 'analysis'\)/);

// 3. 锚定图右浮、竖排；容器要建立 BFC 才包得住浮图
assert.match(html, /\.eagle-q-figure-anchor \{ float: right; clear: right;/);
assert.match(html, /\.eagle-analysis-body \{ display: flow-root; \}/);

// 4. 三处题面渲染、两处解析渲染都接到随文函数上
assert.match(html, /renderEagleStemWithFiguresHtml\(String\(rawStem \|\| ''\), stemFigures, qNum,/);
assert.match(html, /renderEagleAnalysisWithFiguresHtml\(q\.rawAnalysis, q\.rawFigures/);
assert.match(html, /renderEagleAnalysisWithFiguresHtml\(savedSol\.analysis, q\.rawFigures/);

// 5. 锚点要唯一、落点不能切进公式中间
assert.match(html, /if \(src\.indexOf\(anchor, at \+ 1\) >= 0\) continue;/);
assert.match(html, /if \(spans\.some\(span => end > span\[0\] && end < span\[1\]\)\) continue;/);

// 6. 没有锚点的图仍排在末尾（只是改成网格排）
assert.match(html, /return formatEagleStemBlocksHtml\(src\) \+ eagleFigureGridHtml\(figs, qNum, \{/);

// 7. 多张题面图排成网格，别竖着摞成一列
assert.match(html, /function eagleFigureGridHtml\(figures, qNum, opts\)/);
assert.match(html, /<div class="eagle-q-figure-grid">/);
assert.match(
  html,
  /\.eagle-q-figure-grid \{ display: grid; grid-template-columns: repeat\(2, minmax\(0, 1fr\)\);/,
);
assert.match(html, /\.eagle-q-figure-grid \.eagle-q-figure \{ margin: 0; \}/);

// 8. #116 选配图菜单「解析」选项：isAnalysis 必须在 aria-label 之前声明，避免 TDZ ReferenceError
const appJs = fs.readFileSync(path.join(__dirname, "app.js"), "utf8");
const boxBlock = appJs.match(/const joined = dialog\.mode === "figures" && box\.join && joinHost\(box\);[\s\S]{0,600}/)?.[0] || "";
const isAnalysisIdx = boxBlock.indexOf("const isAnalysis =");
const ariaLabelIdx = boxBlock.indexOf('node.setAttribute("aria-label"');
assert.ok(isAnalysisIdx >= 0 && ariaLabelIdx > isAnalysisIdx, "isAnalysis 必须在 aria-label 前声明");

// 9. 无锚点「解析」标记通过 figuresFromBoxes 正确往返与清除
assert.equal("anchor_host" in App.figuresFromBoxes([{ page_idx: 0, bbox: [1, 2, 3, 4], slot: "stem" }])[0], false);
assert.equal(App.figuresFromBoxes([{ page_idx: 0, bbox: [1, 2, 3, 4], slot: "stem", anchor_host: "analysis" }])[0].anchor_host, "analysis");
assert.equal(App.figuresFromBoxes([{ page_idx: 0, bbox: [1, 2, 3, 4], slot: "stem", anchor_host: "stem" }])[0].anchor_host, "stem");
assert.equal("anchor_host" in App.figuresFromBoxes([{ page_idx: 0, bbox: [1, 2, 3, 4], slot: "A", anchor_host: "analysis" }])[0], false);

console.log("配图随文：OK");
