"use strict";

// MinerU 的配图是题卡交出来之后才补上的：题卡上的「稍后刷新」不能真的
// 让老师自己找刷新入口。这里锁住「自动轮询 + 手动刷新」两条路。
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const app = fs.readFileSync(path.join(__dirname, "app.js"), "utf8");

assert.match(app, /function parallelFigurePending\(\)/);
assert.match(
  app,
  /question\.split_range_pending\s*\|\|\s*question\.parallel_figure_pending/,
  "后台补图必须和后台切范围一样继续轮询"
);
assert.match(app, /q\.parallel_figure_pending \? pendingFigureFlagItem\(q\) : null/);
assert.match(app, /button\("刷新题卡", "small", \(\) => \{ void refreshPendingFigureCard\(\); \}/);
assert.match(app, /toast\("MinerU 还在后台抠图，完成后会自动刷新到题卡上"\)/);

async function refreshWith(question) {
  const start = app.indexOf("  async function refreshPaper(");
  const end = app.indexOf("  // AI 助手通过");
  assert.ok(start >= 0 && end > start, "could not slice refreshPaper");
  const source = app.slice(start, end);
  const timers = [];
  const context = {
    state: {
      paperId: "paper-1",
      papers: [],
      questions: [],
      selected: new Set(),
      selectionAnchor: null,
    },
    paperRefreshToken: 0,
    ACTIVE_STATUS: new Set(),
    clearTimeout() {},
    setTimeout(callback, ms) { timers.push({ callback, ms }); return timers.length; },
    $: () => ({ open: false }),
    normalizeRegionRead: (q) => q,
    renderPaper() {},
    renderPaperList() {},
    renderViewer() {},
    readNewlyCutUpload() {},
    regionReadPending: () => false,
    autoCopyClipboardReads() {},
    toast() {},
    api: async () => ({ paper: { id: "paper-1", status: "ready" }, questions: [question] }),
  };
  await vm.runInNewContext(`${source}\nrefreshPaper();`, context);
  return timers;
}

(async () => {
  const pending = await refreshWith({ id: 1, parallel_figure_pending: true, ocr_pending: false });
  assert.deepEqual(pending.map((timer) => timer.ms), [2500], "后台补图还没回来时必须继续轮询");
  const settled = await refreshWith({ id: 2, parallel_figure_pending: false, ocr_pending: false });
  assert.deepEqual(settled, [], "图已经补好、题卡没有别的事时不能再轮询");
  console.log("background figure refresh: OK");
})().catch((error) => { console.error(error); process.exitCode = 1; });
