"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const { functionSource } = require("./test_eagle_source");

function readFile(rel) {
  return fs.readFileSync(path.join(__dirname, rel), "utf8");
}

function makeFakeElement(tag, cls = "", text = "") {
  const classes = new Set(String(cls).split(/\s+/).filter(Boolean));
  const listeners = new Map();
  const node = {
    tagName: String(tag || "").toUpperCase(),
    className: cls,
    textContent: text,
    hidden: false,
    children: [],
    dataset: {},
    style: { setProperty() {} },
    attributes: {},
    scrollTop: 0,
    classList: {
      toggle(c, force) {
        if (force === undefined) {
          if (classes.has(c)) classes.delete(c);
          else classes.add(c);
        } else if (force) classes.add(c);
        else classes.delete(c);
      },
      contains: (c) => classes.has(c),
      add: (...list) => list.forEach((c) => classes.add(c)),
      remove: (...list) => list.forEach((c) => classes.delete(c)),
    },
    setAttribute(k, v) { this.attributes[k] = String(v); },
    addEventListener(type, fn) { listeners.set(type, fn); },
    trigger(type, ev = {}) {
      const fn = listeners.get(type);
      if (fn) return fn(ev);
      return undefined;
    },
    append(...items) { this.children.push(...items); },
    replaceChildren(...items) { this.children = [...items]; },
    after() {},
    contains: () => false,
    closest: () => null,
    querySelectorAll(sel) {
      if (sel === ".paper-item[data-paper-id]") {
        return this.children.filter((c) => c.dataset && c.dataset.paperId);
      }
      return [];
    },
  };
  return node;
}

test("1. 录题页 HTML/CSS 结构与 loadPapers 契约完整", () => {
  const html = readFile("index.html");
  const css = readFile("styles.css");
  const appJs = readFile("app.js");

  assert.match(html, /id="paperBatchBar" class="paper-batch-bar" hidden/);
  assert.match(html, /id="paperBatchMenu" class="menu-panel paper-batch-menu" role="menu"/);
  assert.match(css, /\.paper-item\.selected \.paper-link/);
  assert.match(css, /\.paper-batch-bar\[hidden\]/);
  assert.match(css, /\.paper-batch-menu\[hidden\]/);

  // 必须保持 /api/papers 不带 ?slim=1，与 test_eagle_papers_slim.js 契约一致
  const loadPapersSrc = functionSource(appJs, "loadPapers");
  assert.match(loadPapersSrc, /api\("\/api\/papers"\)/);
  assert.doesNotMatch(loadPapersSrc, /\?slim=1/);
  assert.ok(appJs.includes("\n  function renderPaperList() {"));
});

test("2. 录题页左侧 #paperList 支持 Ctrl/Shift 多选且不切换中间正在查看的试卷", async () => {
  const appJs = readFile("app.js");
  const domMap = new Map([
    ["paperList", makeFakeElement("ol")],
    ["paperCount", makeFakeElement("span")],
    ["paperBatchBar", makeFakeElement("div")],
    ["paperBatchCount", makeFakeElement("span")],
    ["paperBatchMenu", makeFakeElement("div")],
    ["paperBatchMenuHead", makeFakeElement("p")],
  ]);
  domMap.get("paperBatchBar").hidden = true;
  domMap.get("paperBatchMenu").hidden = true;

  const selectedCalls = [];
  const state = {
    paperId: "p1",
    papers: [
      { id: "p1", filename: "一月.pdf", status: "ready", counts: { total: 4, published: 4 } },
      { id: "p2", filename: "二月.pdf", status: "ready", counts: { total: 4, published: 2 } },
      { id: "p3", filename: "三月.pdf", status: "ready", counts: { total: 4, published: 0 } },
      { id: "p4", filename: "四月.pdf", status: "ready", counts: { total: 4, published: 1 } },
    ],
    editing: new Set(),
    multiPaperIds: new Set(),
    paperAnchorId: "",
    batchPaperTargets: [],
  };

  const ctx = {
    $: (id) => domMap.get(id) || null,
    el: (tag, cls, text) => makeFakeElement(tag, cls, text),
    state,
    ACTIVE_STATUS: new Set(["queued", "parsing", "segmenting", "reading"]),
    finishedUnseen: new Set(),
    entryPaperList: (papers = state.papers) => papers,
    paperDisplayName: (p) => p.filename,
    paperSummary: () => "摘要",
    miniMeter: () => null,
    prefetchPaperOnIntent: () => {},
    selectPaper: async (id) => { selectedCalls.push(id); state.paperId = id; },
    closePaperContextMenu: () => {},
    openPaperContextMenu: async () => {},
    hideLens: () => {},
    Set, Array, Map, Boolean, Math, String,
  };

  const fns = [
    "closePaperBatchMenu",
    "syncPaperMultiSelectVisuals",
    "clearPaperMultiSelection",
    "handlePaperItemClick",
    "renderPaperList",
  ].map((n) => functionSource(appJs, n)).join("\n");
  vm.runInNewContext(fns, ctx);

  ctx.renderPaperList();

  // Ctrl 点击 p3：顺带把当前正在看的 p1 一起选中，不切走中间视图
  ctx.handlePaperItemClick({ ctrlKey: true, preventDefault() {} }, "p3");
  assert.deepEqual(Array.from(state.multiPaperIds), ["p1", "p3"]);
  assert.equal(selectedCalls.length, 0);
  assert.equal(domMap.get("paperBatchBar").hidden, false);
  assert.equal(domMap.get("paperBatchCount").textContent, "已选 2 份");

  // 切回基准并测试 Shift 连续范围选择 (p2..p4)
  ctx.clearPaperMultiSelection();
  assert.equal(domMap.get("paperBatchBar").hidden, true);
  ctx.handlePaperItemClick({ ctrlKey: true, preventDefault() {} }, "p2");
  ctx.handlePaperItemClick({ shiftKey: true, preventDefault() {} }, "p4");
  assert.deepEqual(Array.from(state.multiPaperIds), ["p2", "p3", "p4"]);
  assert.equal(domMap.get("paperBatchCount").textContent, "已选 3 份");

  // 普通单击：清空多选并正常切换到目标试卷
  ctx.handlePaperItemClick({}, "p4");
  assert.equal(state.multiPaperIds.size, 0);
  assert.deepEqual(selectedCalls, ["p4"]);
});

test("3. 批量归档、批量移入回收站（跳过处理中、撤题失败回滚）与同步检测", async () => {
  const appJs = readFile("app.js");
  const apiCalls = [];
  const confirms = [];
  const toasts = [];
  let clearSelectionCount = 0;
  let reselectedId = "";
  let failWithdrawForP3 = true;

  const state = {
    paperId: "p1",
    papers: [
      { id: "p1", filename: "一月.pdf", status: "ready", counts: { total: 5, published: 3 } },
      { id: "p2", filename: "二月.pdf", status: "reading", background_processing: true, counts: { total: 2, published: 0 } },
      { id: "p3", filename: "三月.pdf", status: "ready", counts: { total: 4, published: 4 } },
    ],
    editing: new Set(),
    multiPaperIds: new Set(["p1", "p2", "p3"]),
    paperAnchorId: "p1",
    batchPaperTargets: [],
    listTimer: 0,
  };

  let revResponse = { papers: "rev-1" };
  let editingBusy = false;

  const scroller = { scrollTop: 120 };
  const paperListEl = makeFakeElement("ol");
  paperListEl.closest = () => scroller;

  const ctx = {
    $: (id) => (id === "paperList" ? paperListEl : id === "paperBatchMenu" ? makeFakeElement("div") : null),
    state,
    document: { hidden: false, activeElement: null },
    ACTIVE_STATUS: new Set(["queued", "parsing", "segmenting", "reading"]),
    editGuard: { hasPendingWork: () => editingBusy },
    anyDialogOpen: () => false,
    entryPaperList: (papers = state.papers) => papers,
    discardEdits: async () => true,
    confirmDialog: async (cfg) => { confirms.push(cfg); return true; },
    enqueuePaperMutation: async (_pid, fn) => fn(),
    clearPaperSelection: async () => { clearSelectionCount += 1; state.paperId = null; },
    selectPaper: async (id) => { reselectedId = id; state.paperId = id; },
    noteFinishedPapers: () => {},
    renderPaperList: () => {},
    listPollDelay: () => 60000,
    leaveFor: () => {},
    toast: (msg, kind, action) => toasts.push({ msg, kind, action }),
    api: async (url, opts) => {
      apiCalls.push({ url, opts });
      if (url === "/api/sync/revision") return revResponse;
      if (url === "/api/papers") return { papers: state.papers };
      if (url === "/api/library/withdraw-batch" && opts?.body?.document_id === "p3" && failWithdrawForP3) {
        throw new Error("模拟撤题失败");
      }
      return { ok: true };
    },
    clearTimeout,
    setTimeout: () => 1,
    Set, Array, Map, Boolean, Number, String,
  };

  const vars = "let lastEntryPapersRevision = ''; let entrySyncInFlight = false; let entrySyncTimer = 0; const ENTRY_SYNC_POLL_MS = 12000;\n";
  const fns = [
    "closePaperBatchMenu",
    "isEntryEditingBusy",
    "captureEntrySyncBaseline",
    "checkEntryPapersSync",
    "loadPapers",
    "batchArchivePapers",
    "batchMovePapersToTrash",
  ].map((n) => functionSource(appJs, n)).join("\n");
  vm.runInNewContext(vars + fns, ctx);

  // 1) 批量移入回收站：p2 因处理中被跳过；p1 成功归档+撤题；p3 撤题失败则自动回滚 restore 且留在列表中
  const trashedCount = await ctx.batchMovePapersToTrash(["p1", "p2", "p3"]);
  assert.equal(trashedCount, 1);
  assert.equal(confirms.length, 1);
  assert.match(confirms[0].text, /自动跳过/);
  assert.ok(apiCalls.some((c) => c.url === "/api/papers/p1/archive"));
  assert.ok(apiCalls.some((c) => c.url === "/api/library/withdraw-batch" && c.opts?.body?.document_id === "p1"));
  assert.ok(apiCalls.some((c) => c.url === "/api/papers/p3/restore"), "撤题失败应尝试回滚 restore");
  assert.deepEqual(state.papers.map((p) => p.id), ["p2", "p3"]);
  assert.equal(clearSelectionCount, 1);
  assert.equal(reselectedId, "p2");

  // 2) 批量归档 p3，并验证撤销 toast 能恢复
  failWithdrawForP3 = false;
  const archivedCount = await ctx.batchArchivePapers(["p3"]);
  assert.equal(archivedCount, 1);
  assert.deepEqual(state.papers.map((p) => p.id), ["p2"]);
  const archiveToast = toasts.at(-1);
  assert.equal(archiveToast.action.label, "撤销归档");
  await archiveToast.action.onClick();
  assert.ok(apiCalls.some((c) => c.url === "/api/papers/p3/restore"));

  // 3) /api/sync/revision 轻量同步检查：未变化跳过，编辑忙碌延后，变更后刷新 /api/papers 并保持滚动
  await ctx.captureEntrySyncBaseline();
  const prevApiLen = apiCalls.length;
  assert.equal(await ctx.checkEntryPapersSync(), false);
  assert.equal(apiCalls.filter((c) => c.url === "/api/papers").length, apiCalls.slice(0, prevApiLen).filter((c) => c.url === "/api/papers").length);

  revResponse = { papers: "rev-2" };
  editingBusy = true;
  assert.equal(await ctx.checkEntryPapersSync(), false);

  editingBusy = false;
  assert.equal(await ctx.checkEntryPapersSync(), true);
  assert.equal(scroller.scrollTop, 120);
});
