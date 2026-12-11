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

  // 2. figureJobNotice 必须带「刷新题卡」按钮，并区分 MinerU 后台抠图文案；同时避免与 flags 重复两条。
  const noticeStart = app.indexOf("  function figureJobNotice(");
  const noticeEnd = app.indexOf("  function inkAuditPanel(");
  const flagStart = app.indexOf("  function pendingFigureFlagItem(");
  const flagEnd = app.indexOf("  async function refreshPendingFigureCard(");
  const panelStart = app.indexOf("  function figureReviewPanel(");
  const panelEnd = app.indexOf("  function excludedInkEntries(");
  assert.ok(noticeStart >= 0 && noticeEnd > noticeStart, "could not slice figureJobNotice");
  assert.ok(flagStart >= 0 && flagEnd > flagStart, "could not slice pendingFigureFlagItem");
  assert.ok(panelStart >= 0 && panelEnd > panelStart, "could not slice figureReviewPanel");

  function fakeNode(tag, className = "", text = "") {
    const node = {
      tag,
      className,
      textContent: text,
      dataset: {},
      children: [],
      attrs: {},
      setAttribute(k, v) { this.attrs[k] = v; },
      append(...items) { this.children.push(...items); },
    };
    return node;
  }
  function collectButtons(node, out = []) {
    if (!node || typeof node !== "object") return out;
    if (node.tag === "button") out.push(node.textContent);
    for (const child of node.children || []) collectButtons(child, out);
    return out;
  }
  function collectText(node, out = []) {
    if (typeof node === "string") { out.push(node); return out; }
    if (!node || typeof node !== "object") return out;
    if (node.textContent) out.push(node.textContent);
    for (const child of node.children || []) collectText(child, out);
    return out;
  }

  let retriedId = null;
  let refreshedCount = 0;
  const uiCtx = {
    el: fakeNode,
    icon: (name) => fakeNode("svg", name),
    document: { createTextNode: (t) => String(t) },
    button(label, cls, onClick) {
      const btn = fakeNode("button", cls, label);
      btn.onClick = onClick;
      return btn;
    },
    FIGURE_REVIEW_BLOCKS: new Set(["blocked_missing", "conflict"]),
    figureReview: (q) => q.figure_review || null,
    figureReviewCopy: (r) => r.status === "blocked_missing" ? { title: "可能漏图", text: "缺少配图" } : null,
    figureJob: (q) => q.figure_job || null,
    figureJobPending: (q) => Boolean(q?.figure_job_pending || ["queued", "running"].includes(q?.figure_job?.status)),
    figureJobFailed: (q) => q?.figure_job?.status === "failed"
      && !(Array.isArray(q?.figures) && q.figures.length)
      && !q?.approved
      && !["ok", "confirmed_no_figure"].includes(q?.figure_review?.status),
    openFigureEditor() {},
    adjustQuestionRegions() {},
    confirmNoFigure() {},
    confirmCurrentFigures() {},
    resetNoFigure() {},
    unclassifiedCandidates: () => [],
    refreshPendingFigureCard() { refreshedCount += 1; },
    retryFigureJob(q) { retriedId = q.id; },
  };
  vm.runInNewContext(
    `${app.slice(panelStart, panelEnd)}\n${app.slice(noticeStart, noticeEnd)}\n${app.slice(flagStart, flagEnd)}`,
    uiCtx
  );

  const pendingMineruQ = {
    id: 11,
    number: 1,
    figure_job: { kind: "mineru_followup", status: "running" },
    figure_job_pending: true,
    parallel_figure_pending: true,
    can_mineru_figure_followup: false,
    flags: ["截图配图还在后台抠图，稍后刷新题卡查看。"],
    figure_review: { status: "blocked_missing" },
  };
  const notice = uiCtx.figureJobNotice(pendingMineruQ);
  assert.ok(collectText(notice).join(" ").includes("MinerU 正在后台自动抠图"));
  assert.deepEqual(collectButtons(notice), ["刷新题卡", "手动框图", "确认无图"]);
  notice.children[1].children[0].onClick();
  assert.equal(refreshedCount, 1);
  assert.equal(uiCtx.pendingFigureFlagItem(pendingMineruQ), null, "已有 mineru_followup 提示条时不重复渲染第二条刷新旗标");

  // 已经配上图（或老师已确认过配图）后，旧的失败任务不再显示红色横幅。
  const completedQ = {
    id: 14,
    number: 1,
    figure_job: { kind: "mineru_followup", status: "failed", error: "MinerU 账号池中没有可用账号" },
    figures: [{ slot: "stem", page_idx: 0, bbox: [100, 100, 400, 260], source: "manual" }],
    figure_review: { status: "ok", source: "human" },
  };
  assert.equal(uiCtx.figureJobNotice(completedQ), null, "已有配图时不再显示后台配图失败");
  assert.equal(uiCtx.figureJobFailed(completedQ), false);

  // 直接跑 app.js 里的真实函数，防止测试夹具和页面逻辑分叉。
  const failedStart = app.indexOf("  function figureJobFailed(");
  const failedEnd = app.indexOf("  function anyFigureJobPending(");
  assert.ok(failedStart >= 0 && failedEnd > failedStart, "could not slice figureJobFailed");
  const failedCtx = {
    figureJob: (q) => (q && typeof q.figure_job === "object" ? q.figure_job : null),
  };
  vm.runInNewContext(app.slice(failedStart, failedEnd), failedCtx);
  assert.equal(failedCtx.figureJobFailed(completedQ), false);
  assert.equal(
    failedCtx.figureJobFailed({ figure_job: { status: "failed" }, figures: [], figure_review: { status: "ok" } }),
    false
  );
  assert.equal(failedCtx.figureJobFailed({ figure_job: { status: "failed" }, figures: [] }), true);

  const stuckQ = {
    id: 12,
    number: 1,
    figure_job: null,
    figure_job_pending: false,
    can_mineru_figure_followup: true,
    figure_review: { status: "blocked_missing" },
  };
  const stuckPanel = uiCtx.figureReviewPanel(stuckQ);
  const stuckButtons = collectButtons(stuckPanel);
  assert.ok(stuckButtons.includes("自动补图 (MinerU)"), "可后台 MinerU 补图的漏图卡应显示自动补图按钮");
  stuckPanel.children[2].children[1].onClick();
  assert.equal(retriedId, 12);

  const unauthQ = { ...stuckQ, id: 13, can_mineru_figure_followup: false };
  assert.ok(!collectButtons(uiCtx.figureReviewPanel(unauthQ)).includes("自动补图 (MinerU)"));
  assert.ok(!collectButtons(uiCtx.figureReviewPanel(pendingMineruQ)).includes("自动补图 (MinerU)"));

  // 3. 后台 MinerU 完成后同时更新左侧 regions 与右侧 figures 时，题卡签名必须变化并触发重绘。
  const sigStart = app.indexOf("  const questionJsonCache = new WeakMap();");
  const sigEnd = app.indexOf("  function renderCards(");
  assert.ok(sigStart >= 0 && sigEnd > sigStart, "could not slice questionSignature");
  const sigCtx = { state: { expanded: new Set(), paper: { pages_version: "v1" } } };
  vm.runInNewContext(app.slice(sigStart, sigEnd), sigCtx);
  const beforeCard = {
    id: 21,
    regions: [{ page_idx: 0, bbox: [0, 0, 1000, 1000] }],
    figures: [],
    parallel_figure_pending: true,
  };
  const afterBothSides = {
    id: 21,
    regions: [{ page_idx: 0, bbox: [40, 200, 960, 810] }],
    figures: [{ slot: "stem", page_idx: 0, bbox: [160, 440, 840, 790], source: "mineru_parallel" }],
    parallel_figure_pending: false,
  };
  assert.notEqual(
    sigCtx.questionSignature(beforeCard),
    sigCtx.questionSignature(afterBothSides),
    "左侧范围收窄与右侧配图挂载后签名必须变化以刷新左右两侧"
  );

  console.log("background figure refresh: OK");
})().catch((error) => { console.error(error); process.exitCode = 1; });
