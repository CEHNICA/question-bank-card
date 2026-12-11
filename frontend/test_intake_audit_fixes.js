"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const appSource = fs.readFileSync(path.join(__dirname, "app.js"), "utf8");
const splitCanvasModule = require("./intake-split-canvas");

function sliceBetween(source, startMarker, endMarker) {
  const start = source.indexOf(startMarker);
  const end = endMarker ? source.indexOf(endMarker, start) : source.length;
  assert.ok(start >= 0 && end > start, `missing slice: ${startMarker}`);
  return source.slice(start, end);
}

function makeFakeElement(tag = "div") {
  const children = [];
  const listeners = new Map();
  const classSet = new Set();
  const node = {
    tagName: tag.toUpperCase(),
    dataset: {},
    style: {},
    hidden: false,
    disabled: false,
    textContent: "",
    title: "",
    type: "",
    alt: "",
    src: "",
    loading: "",
    decoding: "",
    draggable: false,
    parentElement: null,
    children,
    classList: {
      add: (...cls) => cls.forEach((c) => classSet.add(c)),
      remove: (...cls) => cls.forEach((c) => classSet.delete(c)),
      contains: (c) => classSet.has(c),
      toggle: (c, force) => {
        if (force === undefined) {
          if (classSet.has(c)) classSet.delete(c);
          else classSet.add(c);
        } else if (force) classSet.add(c);
        else classSet.delete(c);
      },
    },
    setAttribute() {},
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    click() {
      (listeners.get("click") || []).forEach((fn) => fn({ preventDefault() {}, stopPropagation() {} }));
    },
    append(...items) {
      for (const item of items) {
        if (item && typeof item === "object") item.parentElement = node;
        children.push(item);
      }
    },
    replaceChildren(...items) {
      children.forEach((c) => {
        if (c && typeof c === "object") c.parentElement = null;
      });
      children.length = 0;
      node.append(...items);
    },
    replaceWith(next) {
      if (node.parentElement) {
        const idx = node.parentElement.children.indexOf(node);
        if (idx >= 0) {
          node.parentElement.children[idx] = next;
          next.parentElement = node.parentElement;
          node.parentElement = null;
        }
      }
    },
    remove() {
      if (node.parentElement) {
        const idx = node.parentElement.children.indexOf(node);
        if (idx >= 0) node.parentElement.children.splice(idx, 1);
        node.parentElement = null;
      }
    },
    querySelector(selector) {
      const cls = selector.startsWith(".") ? selector.slice(1) : null;
      if (!cls) return null;
      for (const child of children) {
        if (child && typeof child === "object" && child.classList?.contains(cls)) return child;
      }
      return null;
    },
    scrollIntoView() {},
  };
  return node;
}

test("pollFigureJobs clears stale job entries and sets deferredFigureRefresh while editing", async () => {
  const fnSource = sliceBetween(appSource, "  let paperRefreshToken = 0;", "  // 1.26.36：这份资料");
  let refreshCalls = 0;
  let renderCalls = 0;
  const toasts = [];
  const context = {
    state: {
      paperId: "p1",
      paper: { id: "p1", status: "ready", pages_version: "v1" },
      questions: [
        { id: 101, figure_job: { status: "running" }, figure_job_pending: true },
        { id: 102, figure_job: { status: "queued" }, figure_job_pending: true },
      ],
      editing: new Set([101]),
      papers: [],
      rendered: new Map(),
      expanded: new Set(),
      autoExpanded: new Set(),
      cropDraftAttention: new Map(),
    },
    ACTIVE_STATUS: new Set(["queued", "parsing", "segmenting", "reading"]),
    viewer: { id: null },
    clearTimeout() {},
    setTimeout() { return 1; },
    $: () => ({ open: false }),
    figureJobPending: (q) => Boolean(q?.figure_job_pending || ["queued", "running"].includes(q?.figure_job?.status)),
    anyFigureJobPending: () => context.state.questions.some((q) => context.figureJobPending(q)),
    renderPaper: () => { renderCalls += 1; },
    toast: (msg) => { toasts.push(msg); },
    api: async (url) => {
      if (url.endsWith("/figure-jobs")) {
        return { jobs: { 102: { status: "queued" } }, active_count: 1 };
      }
      refreshCalls += 1;
      return { paper: context.state.paper, questions: context.state.questions };
    },
    normalizeRegionRead: (q) => q,
    autoCopyClipboardReads() {},
    renderPaperList() {},
    readNewlyCutUpload() {},
    regionReadPending: () => false,
    clearStaleReviewPaper() {},
    clearPaperSelection: async () => true,
    loadPapers: async () => {},
  };
  vm.runInNewContext(
    `${fnSource}\nfunction renderViewer() {\n  viewerDraws += 1;\n  const q = questionById(1);\n  lastViewerRenderKey = JSON.stringify([q, state.paper?.pages_version]);\n}\n`,
    context
  );
  await context.pollFigureJobs("p1");
  assert.equal(refreshCalls, 0, "editing 期间不能直接 refreshPaper");
  assert.equal(renderCalls, 1);
  assert.equal(context.state.questions[0].figure_job, null, "已完成不在返回里的任务必须清成 null");
  assert.equal(context.state.questions[0].figure_job_pending, false);
  assert.match(toasts[0], /保存当前编辑后将显示最新配图/);
  assert.match(appSource, /deferredFigureRefresh = true/);
  assert.match(appSource, /if \(deferredFigureRefresh && state\.editing\.size === 0\)/);
});

test("refreshPaper stops polling on 404 and skips redundant renderViewer when unchanged", async () => {
  const fnSource = sliceBetween(appSource, "  let paperRefreshToken = 0;", "  // 1.26.36：这份资料");
  let viewerDraws = 0;
  let clearedStale = 0;
  let clearedSelection = 0;
  let loadedPapers = 0;
  let timers = 0;
  const q1 = { id: 1, stem: "x", parallel_figure_pending: true, ocr_pending: false };
  const context = {
    state: {
      paperId: "p1",
      paper: { id: "p1", status: "ready", pages_version: "v1" },
      questions: [q1],
      papers: [],
    },
    ACTIVE_STATUS: new Set(["queued", "parsing", "segmenting", "reading"]),
    viewer: { id: 1 },
    clearTimeout() {},
    setTimeout() { timers += 1; return timers; },
    $: (id) => (id === "viewerDialog" ? { open: true } : { hidden: false }),
    questionById: (id) => context.state.questions.find((q) => q.id === id) || null,
    figureJobPending: () => false,
    anyFigureJobPending: () => false,
    renderPaper() {},
    renderPaperList() {},
    onViewerDraw() { viewerDraws += 1; },
    readNewlyCutUpload() {},
    regionReadPending: () => false,
    autoCopyClipboardReads() {},
    normalizeRegionRead: (q) => q,
    toast() {},
    clearStaleReviewPaper: () => { clearedStale += 1; },
    clearPaperSelection: async () => { clearedSelection += 1; return true; },
    loadPapers: async () => { loadedPapers += 1; },
    api: async () => ({
      paper: { id: "p1", status: "ready", pages_version: "v1" },
      questions: [{ ...q1 }],
    }),
  };
  vm.runInNewContext(
    `${fnSource}\nvar renderViewer = function() {\n  onViewerDraw();\n  const q = questionById(1);\n  lastViewerRenderKey = JSON.stringify([q, state.paper?.pages_version]);\n};\n`,
    context
  );
  context.renderViewer();
  assert.equal(viewerDraws, 1);
  await context.refreshPaper();
  assert.equal(viewerDraws, 1, "未变化的查看题不重复 renderViewer");
  assert.equal(timers, 1);

  context.api = async () => {
    const err = new Error("Not found");
    err.status = 404;
    throw err;
  };
  const ok = await context.refreshPaper();
  assert.equal(ok, false);
  assert.equal(clearedStale, 1);
  assert.equal(clearedSelection, 1);
  assert.equal(loadedPapers, 1);
  assert.equal(timers, 1, "404 后不继续定时轮询");
});

test("renderEntryChapterNav uses isDone and expandCompactCardSynchronously expands compact cards immediately", () => {
  assert.match(appSource, /if \(isDone\(q\)\) chapter\.approved \+= 1;/);
  assert.match(appSource, /function expandCompactCardSynchronously\(q\)/);
  assert.match(appSource, /else if \(figureJobPending\(q\)\) toast\("配图还在后台处理中/);
  assert.match(appSource, /let paperSelectToken = 0;/);
  assert.match(appSource, /if \(!state\.paperId \|\| \(state\.paper && state\.paper\.id !== state\.paperId\)\) return;/);
  assert.match(appSource, /if \(anyDialogOpen\(\)\) return;/);

  const expandSource = sliceBetween(appSource, "  function expandCompactCardSynchronously(q)", "  function cardNodes()");
  const parent = makeFakeElement("div");
  const compactCard = makeFakeElement("article");
  compactCard.classList.add("compact");
  parent.append(compactCard);
  const expandedCard = makeFakeElement("article");
  let stopped = 0;
  let watched = 0;
  const q = { id: 42, stem: "test" };
  const context = {
    state: { expanded: new Set(), rendered: new Map([[42, "old"]]), paper: { pages_version: "p" } },
    document: { querySelector: () => compactCard },
    renderCard: () => expandedCard,
    stopWatchingCardOptions: () => { stopped += 1; },
    watchCardOptions: () => { watched += 1; },
  };
  vm.runInNewContext(expandSource, context);
  const out = context.expandCompactCardSynchronously(q);
  assert.equal(out, expandedCard);
  assert.equal(context.state.expanded.has(42), true);
  assert.equal(stopped, 1);
  assert.equal(watched, 1);
  assert.equal(parent.children[0], expandedCard);
});

test("MinerU witness and the doubt filter only use concrete doubts", () => {
  const source = sliceBetween(appSource, "  function aiReadLooksComplete(", "  function splitBatchWarningCount(");
  const ctx = { figureBlocksApproval: () => false, typeBlocksApproval: () => false };
  vm.runInNewContext(source, ctx);
  assert.equal(ctx.mineruWitness({ reads: { c: { witness: "题", agrees: true } } }).state, "agree");
  assert.equal(ctx.mineruWitness({ reads: { c: { witness: "题", objections: [{ reading: "甲" }] } } }).state, "diff");
  assert.equal(ctx.mineruWitness({ reads: { c: { witness: "题" } } }).state, "unknown");
  assert.equal(ctx.mineruWitness({ reads: { c: {} } }).state, "missing");
  const base = {
    body_mode: "text",
    state: "yellow",
    stem: "题",
    question_type: "fill_blank",
    options: {},
    reads: { a: {} },
    error: "",
  };
  assert.equal(ctx.needsDoubt(base), false);
  assert.equal(
    ctx.needsDoubt({ ...base, reads: { a: {}, c: { witness: "题", agrees: true } } }),
    false
  );
  assert.equal(
    ctx.needsDoubt({ ...base, reads: { a: {}, c: { witness: "题", objections: [{ reading: "甲" }] } } }),
    true
  );
  assert.equal(ctx.needsDoubt({ ...base, reads: { a: { error: "读取失败" } } }), true);
  assert.equal(ctx.needsDoubt({ ...base, stem: "" }), true);
  assert.equal(ctx.needsDoubt({ ...base, flags: ["未取得 MinerU 单题范围，无法按原卷整页裁切"] }), true);
  assert.equal(ctx.needsDoubt({ ...base, flags: ["原题卡范围按 MinerU 版面切到本题；题号没有完全对上"] }), false);
  assert.equal(ctx.needsDoubt({ ...base, doubt_recheck: { status: "queued" } }), true);
  assert.equal(ctx.needsDoubt({ ...base, doubt_recheck: { status: "running" } }), true);
  assert.equal(ctx.needsDoubt({ ...base, doubt_recheck: { status: "diff" } }), true);
  assert.equal(ctx.needsDoubt({ ...base, doubt_recheck: { status: "incomplete" } }), true);
  assert.equal(ctx.needsDoubt({ ...base, doubt_recheck: { status: "failed" } }), true);
  assert.equal(ctx.needsDoubt({ ...base, doubt_recheck: { status: "cancelled" } }), true);
  assert.equal(ctx.needsDoubt({ ...base, doubt_recheck: { status: "confirmed" } }), false);
  assert.equal(ctx.needsDoubt({ ...base, doubt_recheck: { status: "corrected" } }), false);
  assert.equal(
    ctx.aiReadLooksComplete({ ...base, reads: { a: { error: "读取失败" } }, doubt_recheck: { status: "confirmed" } }),
    true
  );
  assert.equal(
    ctx.needsDoubt({ ...base, reads: { a: { error: "读取失败" } }, doubt_recheck: { status: "confirmed" } }),
    false
  );
});

test("read history says whether the enlarged recheck used the same or another model", () => {
  const source = sliceBetween(appSource, "  function readsNode(", "  function toggleReadsNear(");
  const el = (tag, cls, text) => {
    const node = makeFakeElement(tag);
    node.className = cls || "";
    if (text !== undefined) node.textContent = String(text);
    return node;
  };
  const ctx = { el, R: { renderLiteral() {} }, OPTION_KEYS: ["A", "B"] };
  vm.runInNewContext(`${source}\nfunction runReads(q) { return readsNode(q); }`, ctx);
  const labelsFor = (mode) => {
    const q = {
      id: 1,
      reads: { a: { stem: "首次" }, b: { stem: "复核", recheck: true, mode, engine: "same-model" } },
      doubt_recheck: { status: "confirmed" },
    };
    return ctx.runReads(q).children.map((item) => item.children[0]?.textContent || "");
  };
  assert.ok(labelsFor("same_model").some((label) => label.includes("放大复核（同模型）")));
  assert.ok(labelsFor("cross_model").some((label) => label.includes("放大复核（换模型）")));
});

test("batch split warnings collapse to one paper-level notice", () => {
  const source = sliceBetween(appSource, "  const BATCH_SPLIT_FLAG_PREFIXES = [", "  function pendingFigureFlagItem(");
  const flags = [
    "自动拆分，请核对：这张卡是从一张多题截图里拆出来的",
    "原题卡范围按 MinerU 版面切到本题；题号没有完全对上",
  ];
  const q1 = {
    approved: false,
    state: "yellow",
    body_mode: "text",
    question_type: "single_choice",
    options: { A: "1" },
    stem: "已知……",
    reads: { a: {} },
    flags,
  };
  const q2 = {
    approved: false,
    state: "yellow",
    body_mode: "text",
    question_type: "single_choice",
    options: {},
    stem: "",
    reads: { a: {} },
    flags: [flags[0]],
  };
  const ctx = {
    state: { questions: [q1, q2] },
    isApproved: (q) => Boolean(q?.approved),
    figureReview: () => null,
    typeBlocksApproval: () => false,
    FIGURE_REVIEW_BLOCKS: new Set(),
    TYPE_REMINDER: /^题目没有定类型/,
  };
  vm.runInNewContext(source, ctx);
  assert.equal(ctx.questionFlags(q1).length, 0, "AI 已读完整的卡不再显示自动拆分提示");
  assert.equal(ctx.questionFlags(q1, { inViewer: true }).length, 0, "全屏看单题时，AI 已读完整的卡也不再重复");
  assert.equal(ctx.questionFlags(q2).length, 0, "未读完整的卡由卷面提示统一说明");
  assert.equal(ctx.questionFlags(q2, { inViewer: true }).length, q2.flags.length, "全屏查看未读完整的卡仍保留提示");

  const noticeSource = sliceBetween(appSource, "  function renderSplitBatchNotice() {", "  function renderActiveStatusClock() {");
  const notice = { hidden: true };
  const text = { textContent: "" };
  let count = 2;
  const noticeCtx = {
    $: (id) => (id === "splitBatchNotice" ? notice : id === "splitBatchNoticeText" ? text : null),
    splitBatchWarningCount: () => count,
    splitRangePending: () => false,
  };
  vm.runInNewContext(noticeSource, noticeCtx);
  noticeCtx.renderSplitBatchNotice();
  assert.equal(notice.hidden, false);
  assert.match(text.textContent, /2 张/);
  assert.match(text.textContent, /还没读到完整题文/);
  count = 0;
  noticeCtx.renderSplitBatchNotice();
  assert.equal(notice.hidden, true);
});

test("split canvas fullscreen button expands the original pane and toggles back", () => {
  const nodes = {
    paperWorkspace: makeFakeElement("div"),
    intakeSplitPane: makeFakeElement("section"),
    splitCanvasToggle: makeFakeElement("button"),
    splitCanvasStage: makeFakeElement("div"),
    splitPageIndicator: makeFakeElement("span"),
    splitPagePrev: makeFakeElement("button"),
    splitPageNext: makeFakeElement("button"),
    splitZoomLabel: makeFakeElement("span"),
    splitOpenCutDialog: makeFakeElement("button"),
    splitBoxesToggle: makeFakeElement("button"),
    splitFullscreen: makeFakeElement("button"),
    splitFullscreenLabel: makeFakeElement("span"),
  };
  const paper = { id: "paper-1", name: "试卷", pages_version: "v1", pages: [{ page_idx: 0 }] };
  const questions = [{ id: 1, number: 1, state: "green", regions: [{ page_idx: 0, bbox: [100, 100, 900, 300] }] }];
  const controller = splitCanvasModule.createController({
    $: (id) => nodes[id] || null,
    el: (tag, cls, text) => {
      const n = makeFakeElement(tag);
      if (cls) cls.split(/\s+/).filter(Boolean).forEach((c) => n.classList.add(c));
      if (text !== undefined) n.textContent = text;
      return n;
    },
    getPaper: () => paper,
    getQuestions: () => questions,
    getCurrentId: () => 1,
  });

  controller.bindEvents();
  nodes.splitFullscreen.click();
  assert.equal(nodes.intakeSplitPane.classList.contains("split-canvas-fullscreen"), true);
  assert.equal(nodes.splitFullscreenLabel.textContent, "退出全屏");

  nodes.splitFullscreen.click();
  assert.equal(nodes.intakeSplitPane.classList.contains("split-canvas-fullscreen"), false);
  assert.equal(nodes.splitFullscreenLabel.textContent, "全屏");
});

test("intake-split-canvas reuses sheet & image DOM across same page selection changes", () => {
  const nodes = {
    paperWorkspace: makeFakeElement("div"),
    intakeSplitPane: makeFakeElement("section"),
    splitCanvasToggle: makeFakeElement("button"),
    splitCanvasStage: makeFakeElement("div"),
    splitPageIndicator: makeFakeElement("span"),
    splitPagePrev: makeFakeElement("button"),
    splitPageNext: makeFakeElement("button"),
    splitZoomLabel: makeFakeElement("span"),
    splitOpenCutDialog: makeFakeElement("button"),
    splitBoxesToggle: makeFakeElement("button"),
  };
  let currentId = 1;
  const paper = { id: "paper-1", name: "测试卷", pages_version: "v1", pages: [{ page_idx: 0 }] };
  const questions = [
    { id: 1, number: 1, state: "green", regions: [{ page_idx: 0, bbox: [100, 100, 900, 300] }] },
    { id: 2, number: 2, state: "green", regions: [{ page_idx: 0, bbox: [100, 400, 900, 600] }] },
  ];
  const controller = splitCanvasModule.createController({
    $: (id) => nodes[id] || null,
    el: (tag, cls, text) => {
      const n = makeFakeElement(tag);
      if (cls) cls.split(/\s+/).filter(Boolean).forEach((c) => n.classList.add(c));
      if (text !== undefined) n.textContent = text;
      return n;
    },
    getPaper: () => paper,
    getQuestions: () => questions,
    getCurrentId: () => currentId,
  });

  controller.syncPaper(paper);
  const firstSheet = nodes.splitCanvasStage.children[0];
  const firstImg = firstSheet.querySelector(".split-canvas-image");
  assert.ok(firstImg);

  currentId = 2;
  controller.renderCanvas();
  const secondSheet = nodes.splitCanvasStage.children[0];
  const secondImg = secondSheet.querySelector(".split-canvas-image");
  assert.equal(secondSheet, firstSheet, "同一页切换题卡应复用 .split-canvas-sheet");
  assert.equal(secondImg, firstImg, "同一页切换题卡不应重建 <img>");
});
