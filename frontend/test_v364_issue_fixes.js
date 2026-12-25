"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const QBRender = require("./qb-render.js");

const read = (rel) => fs.readFileSync(path.join(__dirname, rel), "utf8");

test("#119 renderAdaptiveOptionsHtml filters empty option keys so cols and rows match", () => {
  const src = read("eagle/workbench.js");
  const match = src.match(/ {4}function renderAdaptiveOptionsHtml\([\s\S]*?\n {4}\}/);
  assert.ok(match, "renderAdaptiveOptionsHtml should exist");
  const context = {
    API_BASE: "",
    escapeHtml: (value) =>
      String(value ?? "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;"),
    readEagleOptionLayoutFor: () => "auto",
    window: { QBRender },
  };
  vm.runInNewContext(match[0], context);

  // Trailing empty option D must not appear under data-cols="3".
  const threeOptsHtml = context.renderAdaptiveOptionsHtml({ A: "42", B: "38", C: "70", D: "" }, {}, 1, "q1");
  assert.match(threeOptsHtml, /data-cols="3"/);
  assert.match(threeOptsHtml, /data-eagle-saved-field="A"/);
  assert.match(threeOptsHtml, /data-eagle-saved-field="B"/);
  assert.match(threeOptsHtml, /data-eagle-saved-field="C"/);
  assert.doesNotMatch(threeOptsHtml, /data-eagle-saved-field="D"/);

  // Whitespace and null options must also be dropped.
  const sparseHtml = context.renderAdaptiveOptionsHtml({ A: "42", B: "   ", C: "70", D: null }, {}, 2, "q2");
  assert.match(sparseHtml, /data-cols="2"/);
  assert.doesNotMatch(sparseHtml, /data-eagle-saved-field="B"/);
  assert.doesNotMatch(sparseHtml, /data-eagle-saved-field="D"/);

  // Image-only option D (empty text, valid figure url) must be preserved.
  const withImgHtml = context.renderAdaptiveOptionsHtml(
    { A: "42", B: "38", C: "70", D: "" },
    { D: { url: "/api/fig-d.png" } },
    3,
    "q3",
  );
  assert.match(withImgHtml, /data-eagle-saved-field="D"/);
  assert.match(withImgHtml, /\/api\/fig-d\.png/);

  // Stub image entry without url/file must not keep an empty option alive.
  const stubImgHtml = context.renderAdaptiveOptionsHtml(
    { A: "42", B: "38", C: "70", D: "" },
    { D: {} },
    4,
    "q4",
  );
  assert.doesNotMatch(stubImgHtml, /data-eagle-saved-field="D"/);
});

test("#120 home panel and question list stay strictly mutually exclusive", () => {
  const { eagleSource } = require("./test_eagle_source");
  const workbenchJs = eagleSource();
  const homeJs = read("tug-home.js");
  const themeCss = read("tug-theme.css");

  assert.match(
    workbenchJs,
    /const isHomeActive = document\.body\.classList\.contains\('tug-home-active'\)[\s\S]{0,240}if \(!isHomeActive\) container\.classList\.remove\('hidden'\);/,
  );
  assert.match(homeJs, /if \(isHomeOpen && !list\.classList\.contains\("hidden"\)\) \{\s*list\.classList\.add\("hidden"\);/);
  assert.doesNotMatch(homeJs, /isHomeOpen && Date\.now\(\) < bootGuardUntil && !list\.classList\.contains/);
  assert.match(
    themeCss,
    /body\.tug-home-active #rightInspectorPane,[\s\S]{0,120}body\.tug-home-active #questionListContainer[\s\S]{0,120}display:\s*none\s*!important/,
  );
});

test("#121 returning from whiteboard defers default render until NavReturn snapshot is ready", () => {
  const workbenchJs = read("eagle/workbench.js");
  const initMatch = workbenchJs.match(/async function init\(\)[\s\S]*?\n {4}\}/);
  assert.ok(initMatch, "init() should exist");
  const initSrc = initMatch[0];
  const peekIdx = initSrc.indexOf("peekViewState('eagle')");
  const loadIdx = initSrc.indexOf("loadRealData({ deferRender: deferInitialRender })");
  assert.ok(peekIdx >= 0 && loadIdx > peekIdx, "peekViewState must run before loadRealData");
  assert.match(initSrc, /listContainerEl\.style\.visibility = 'hidden'/);
  assert.match(initSrc, /flushDefaultRender\(\)/);

  const loadMatch = workbenchJs.match(/async function loadRealData\(options = \{\}\)[\s\S]*?\n {4}\}/);
  assert.ok(loadMatch, "loadRealData(options = {}) should exist");
  assert.match(loadMatch[0], /if \(!deferRender\) currentActiveQuestionId = questionsData\[0\]\?\.id \|\| null;/);
  assert.match(loadMatch[0], /if \(!deferRender\) \{\s*applyFilters\(\);/);

  const applyMatch = workbenchJs.match(/async function applyNavReturnView\(navView\)[\s\S]*?\n {4}\}/);
  assert.ok(applyMatch, "applyNavReturnView should exist");
  assert.match(applyMatch[0], /revealList\(\)/);
});

test("#122 whiteboard companion tip buttons support left-hand Q/W shortcuts safely", () => {
  const wbJs = read("whiteboard/whiteboard.js");
  const wbHtml = read("whiteboard/index.html");
  const wbCss = read("whiteboard/whiteboard.css");

  assert.match(wbJs, /expandBtn\.dataset\.wbTipAction = 'primary';[\s\S]{0,120}aria-keyshortcuts', 'Q'/);
  assert.match(wbJs, /dismissBtn\.dataset\.wbTipAction = 'later';[\s\S]{0,120}aria-keyshortcuts', 'W'/);
  assert.match(wbJs, /helpBtn\.dataset\.wbTipAction = 'primary';[\s\S]{0,120}aria-keyshortcuts', 'Q'/);
  assert.match(wbJs, /laterBtn\.dataset\.wbTipAction = 'later';[\s\S]{0,120}aria-keyshortcuts', 'W'/);
  assert.match(
    wbJs,
    /if \(\(lower === 'q' \|\| lower === 'w'\) && !evt\.repeat && !evt\.shiftKey && !hasBlockingWhiteboardOverlay\(\)\) \{[\s\S]{0,160}triggerCompanionTipShortcut\(lower === 'q' \? 'primary' : 'later'\)/,
  );
  assert.match(wbJs, /const target = buttons\[buttons\.length - 1\];[\s\S]{0,60}target\.click\(\);/);
  assert.match(wbCss, /\.wb-chip-kbd\s*\{/);
  assert.match(wbHtml, /伴学提示：听听看（给点方向） \/ 我再想想[\s\S]{0,120}<kbd>Q<\/kbd>[\s\S]{0,80}<kbd>W<\/kbd>/);
});
