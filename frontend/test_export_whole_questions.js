// 整题同页：预览里整道排在一页的题，Word 也必须整题同页。
//
// 实测出来的缺陷（19 题对照卷，「两行两个」布局，真 Word 渲染）：
//   预览：第 5 题（四个选项图）整道在第 2 页顶部，2×2 两栏。
//   Word：题干留在第 1 页页底，四个选项图甩到第 2 页 —— 半道题。
//
// 修法：前端把预览里「整道排在同一页（没被跨页切成 .exam-fragment 续片）」的
// 题目编号名单（measured_whole_questions）随 print_options 送进导出；后端 Word
// 照单把这道题的题目内容链成同页（keepNext/keepLines），放不下整道挪下一页。
//
// 守护测试用 vm 沙箱真跑两处测量函数（exam-export.js 与 library.js 各一份口径），
// 必须逐字一致；后端 _pagination 的行为由 core.test_word_whole_question_pagination 守。

const path = require("node:path");
const fs = require("node:fs");
const vm = require("node:vm");
const test = require("node:test");
const assert = require("node:assert/strict");

const ROOT = path.resolve(__dirname, "..");
function read(envName, rel) {
  return fs.readFileSync(process.env[envName] || path.join(ROOT, rel), "utf8");
}
const libJs = read("QB_LIB_JS", "frontend/library.js");
const exportJs = read("QB_EXPORT_JS", "frontend/exam-export.js");

// 从源码里抠出一个函数的完整源码（配对花括号）。
function extractFunction(src, name) {
  const start = src.indexOf("function " + name + "(");
  if (start < 0) return null;
  let index = src.indexOf("(", start);
  let parens = 0;
  while (index < src.length) {
    const ch = src[index];
    if (ch === "(") parens += 1;
    else if (ch === ")") parens -= 1;
    index += 1;
    if (parens === 0) break;
  }
  if (parens !== 0) return null;
  const open = src.indexOf("{", index);
  if (open < 0) return null;
  let depth = 0;
  for (let i = open; i < src.length; i += 1) {
    if (src[i] === "{") depth += 1;
    else if (src[i] === "}") {
      depth -= 1;
      if (depth === 0) return src.slice(start, i + 1);
    }
  }
  return null;
}

// ── 假 DOM ──────────────────────────────────────────────────────────
function fakeBlock({ id, fragment = false, columns = 0 }) {
  const options = { dataset: { examColumns: String(columns) } };
  return {
    dataset: { questionId: id },
    classList: { contains: (cls) => cls === "exam-fragment" && fragment === true },
    querySelector: (sel) => (sel === ".qb-options" ? options : null),
    querySelectorAll: () => [],
  };
}

function fakePaper(blocks) {
  return {
    style: { getPropertyValue: () => "" },
    querySelectorAll: (sel) => {
      if (sel === ".print-question") return blocks;
      if (sel === ".exam-page-body") return [{ children: blocks }];
      return [];
    },
  };
}

function fakeComputedStyle(node) {
  return { height: node.height };
}

function plain(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function runExport(names, context, call) {
  const sources = names.map((name) => {
    const source = extractFunction(exportJs, name);
    assert.ok(source, `尺子自检：exam-export.js 里找不到 function ${name}(`);
    return source;
  });
  if (!context.getComputedStyle) context.getComputedStyle = fakeComputedStyle;
  vm.createContext(context);
  vm.runInContext(sources.join("\n") + "\n" + call, context);
  return context.__out;
}

function runLibrary(name, context, call) {
  const source = extractFunction(libJs, name);
  assert.ok(source, `尺子自检：library.js 里找不到 function ${name}(`);
  if (!context.getComputedStyle) context.getComputedStyle = fakeComputedStyle;
  vm.createContext(context);
  vm.runInContext(source + "\n" + call, context);
  return context.__out;
}

// ── 0. 尺子自检 ────────────────────────────────────────────────────
test("尺子自检：能抠出并跑起两处的整题名单测量函数", () => {
  assert.ok(extractFunction(exportJs, "measureWholeQuestions"), "抠不出 measureWholeQuestions");
  assert.ok(extractFunction(libJs, "measuredWholeQuestions"), "抠不出 measuredWholeQuestions");
  assert.ok(extractFunction(exportJs, "fillMeasured"), "抠不出 fillMeasured");
  assert.equal(extractFunction(exportJs, "measureWholeQuestionsXYZ"), null,
    "尺子自检：查找器对不存在的函数也返回了东西");
});

// ── 1. 整道在一页的题进名单 ────────────────────────────────────────
test("预览：没被切片的题块按页面顺序进整题名单", () => {
  const paper = fakePaper([
    fakeBlock({ id: "q1", columns: 4 }),
    fakeBlock({ id: "q2", columns: 2 }),
  ]);
  const out = runExport(["measureWholeQuestions"], { paper },
    "globalThis.__out = measureWholeQuestions(paper);");
  assert.deepEqual(plain(out), ["q1", "q2"], "整题名单没按顺序量出来");
});

// ── 2. 跨页切片（.exam-fragment）的题不算整题 ────────────────────────
test("预览：被跨页切片的题（含续片）不进整题名单", () => {
  const paper = fakePaper([
    fakeBlock({ id: "q1", columns: 4 }),
    fakeBlock({ id: "q2", fragment: true, columns: 2 }),
    fakeBlock({ id: "q2", fragment: true, columns: 2 }),
    fakeBlock({ id: "q3", columns: 4 }),
  ]);
  const out = runExport(["measureWholeQuestions"], { paper },
    "globalThis.__out = measureWholeQuestions(paper);");
  assert.deepEqual(plain(out), ["q1", "q3"], "被切片的题混进了整题名单：Word 会把它强行绑到一页");
});

// ── 3. 同一道题的同页块不重复 ──────────────────────────────────────
test("预览：同一道题出现多次也只进名单一次", () => {
  const paper = fakePaper([fakeBlock({ id: "q1" }), fakeBlock({ id: "q1" })]);
  const out = runExport(["measureWholeQuestions"], { paper },
    "globalThis.__out = measureWholeQuestions(paper);");
  assert.deepEqual(plain(out), ["q1"]);
});

// ── 4. 同口径：两份实现一致 ────────────────────────────────────────
test("同口径：exam-export.js 与 library.js 量出来的整题名单必须一致", () => {
  const paper = fakePaper([
    fakeBlock({ id: "q1", columns: 4 }),
    fakeBlock({ id: "q2", fragment: true, columns: 2 }),
    fakeBlock({ id: "q3", columns: 2 }),
  ]);
  const fromExport = runExport(["measureWholeQuestions"], { paper },
    "globalThis.__out = measureWholeQuestions(paper);");
  const fromLibrary = runLibrary("measuredWholeQuestions", { ui: { paper } },
    "globalThis.__out = measuredWholeQuestions();");
  assert.deepEqual(plain(fromExport), plain(fromLibrary),
    "两份口径不一致：题库工作台和经典题库页会导出两种整题名单");
});

// ── 5. 兜底：没人给就自己量 / 给了就不改 ──────────────────────────
test("兜底：调用方没给整题名单时，导出模块自己量一份", () => {
  const paper = fakePaper([fakeBlock({ id: "q1", columns: 4 })]);
  const options = { document: "questions" };
  const out = runExport(["measureOptionColumns", "measureFigureWidths", "measureTableOffsets", "measureAnswerSpaceSplits", "measureWholeQuestions", "fillMeasured"], { options, paper },
    "globalThis.__out = fillMeasured(options, paper);");
  assert.deepEqual(plain(out.measured_whole_questions), ["q1"],
    "没人给整题名单时没有自己量：Word 不知道哪些题要整题同页");
});

test("兜底：调用方自己量过的整题名单不许被覆盖", () => {
  const paper = fakePaper([fakeBlock({ id: "q1", columns: 4 })]);
  const options = { measured_whole_questions: ["q9"] };
  const out = runExport(["measureOptionColumns", "measureFigureWidths", "measureTableOffsets", "measureAnswerSpaceSplits", "measureWholeQuestions", "fillMeasured"], { options, paper },
    "globalThis.__out = fillMeasured(options, paper);");
  assert.deepEqual(plain(out.measured_whole_questions), ["q9"], "调用方给的整题名单被覆盖了");
});

// ── 6. 经典题库页必须把整题名单放进导出请求 ────────────────────────
test("导出：经典题库页的导出请求里必须带上整题同页名单", () => {
  assert.match(libJs, /measured_whole_questions\s*:\s*measuredWholeQuestions\(\)/,
    "经典题库页的导出选项里没有整题同页名单：Word 会把整道题拆成半道");
});

// ── 7. 导出链路必须真的裁剪掉没选的题 ──────────────────────────────
test("导出：没选中的题，整题名单不许送出去", () => {
  const src = extractFunction(exportJs, "download");
  assert.ok(src, "尺子自检：抠不出 download()");
  assert.match(src, /measured_whole_questions/,
    "导出链路里没有处理整题名单：没选中的题也会被送出去");
});