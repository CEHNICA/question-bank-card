"use strict";

// 配图归属补「解析图」：题目配图的位置下拉里必须有这一项，且选中后走解析图的既有通道
// （/solution-images 上传 + 从题目配图列表摘除），而不是只改一个字段。
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const src = fs.readFileSync(path.join(__dirname, "library-unified-editor.js"), "utf8");

assert.match(src, /const analysisOpt = node\("option", "", "解析图"\);/, "figure slot select offers 解析图");
assert.match(src, /analysisOpt\.value = "analysis";/, "解析图 option carries the analysis value");
assert.match(
  src,
  /const hostAnalysis = fig\.slot === "stem" && fig\.anchor_host === "analysis";/,
  "an already-analysis figure shows 解析图 as its current slot",
);
assert.match(src, /async function moveFigureToSolution\(fig\)/, "moving a figure to the analysis host has its own step");
assert.match(
  src,
  /\/solution-images`[\s\S]{0,200}"POST"/,
  "analysis figures are uploaded through the existing solution-images endpoint",
);
assert.match(
  src,
  /targetRecord\.questionFigures\.splice\(at, 1\)/,
  "the moved figure is taken out of the question figures",
);
assert.match(src, /renderSolutionFigures\(\);/, "analysis figure list refreshes after the move");
assert.match(
  src,
  /if \(fig\.anchor_host === "analysis"\) fig\.anchor_host = "stem";/,
  "changing the slot back to 题干/选项 clears the analysis host",
);

// 反例守卫：不能把「解析图」写成 slot 取值，后端只认 stem 与 A–H。
assert.doesNotMatch(src, /fig\.slot = "analysis"/, "解析图 is expressed as anchor_host, never as a slot value");
console.log("question figure to solution tests passed");
