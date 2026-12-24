"use strict";
// 删除资料文件夹安全 + 自建夹三态合并/交集（前端行为测试）：
//   1. confirmDeletePaper 默认勾选状态为 false，明确提示“只删文件夹、题目保留”
//   2. 删除确认弹窗支持可选复选框，executePendingDelete 把勾选结果传给 onConfirm
//   3. movePaperToTrash / executeBatchFolderTrash 仅在 deleteQuestions=true 时才下架题目
const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const { eagleSource } = require("./test_eagle_source");

const html = eagleSource();

function fnBody(name) {
  const lines = html.split(/\r?\n/);
  const start = lines.findIndex((l) => new RegExp(`^\\s*(async )?function ${name}\\(`).test(l));
  assert.ok(start >= 0, `应能找到函数 ${name}`);
  const indent = lines[start].match(/^\s*/)[0].length;
  let end = -1;
  for (let i = start + 1; i < lines.length; i += 1) {
    if (new RegExp(`^\\s{${indent}}\\}\\s*$`).test(lines[i])) {
      end = i;
      break;
    }
  }
  assert.ok(end > start, `应能找到函数 ${name} 的结束`);
  return lines.slice(start, end + 1).join("\n");
}

function makeClassList() {
  const cls = new Set();
  return {
    add(...names) { names.forEach((n) => cls.add(String(n))); },
    remove(...names) { names.forEach((n) => cls.delete(String(n))); },
    contains(n) { return cls.has(String(n)); },
  };
}

function makeEl(extra = {}) {
  return {
    innerText: "",
    innerHTML: "",
    className: "",
    classList: makeClassList(),
    checked: false,
    disabled: false,
    ...extra,
  };
}

function createDeleteHarness() {
  const els = {
    deleteConfirmModal: makeEl(),
    deleteConfirmHeader: makeEl(),
    deleteConfirmIcon: makeEl(),
    deleteConfirmTitle: makeEl(),
    deleteConfirmSummary: makeEl(),
    deleteConfirmImpactList: makeEl(),
    deleteConfirmBtn: makeEl(),
    deleteConfirmOptionWrap: makeEl(),
    deleteConfirmOption: makeEl(),
    deleteConfirmOptionText: makeEl(),
  };
  els.deleteConfirmModal.classList.add("hidden");
  els.deleteConfirmOptionWrap.classList.add("hidden");

  const calls = [];
  const qMapStore = {};
  const toasts = [];
  const ctx = {
    document: {
      getElementById(id) { return els[id] || null; },
    },
    escapeHtml(v) { return String(v == null ? "" : v).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"); },
    papersData: [
      { id: "p1", name: "高一上期末卷", materialType: "exam", published: 3 },
      { id: "p2", name: "周测", materialType: "book", published: 0 },
    ],
    filterState: { folderPaperIds: [], paperId: "", paperName: "", folderType: "all" },
    folderTreeState: { activeId: "all" },
    readUserFolders() { return []; },
    readPaperTrashQidsMap() { return { ...qMapStore }; },
    writePaperTrashQidsMap(map) { Object.keys(qMapStore).forEach((k) => delete qMapStore[k]); Object.assign(qMapStore, map || {}); },
    async eagleApiPost(url, body) {
      calls.push({ url, body });
      if (url === "/api/library/withdraw-batch") return { withdrawn: ["q1", "q2"] };
      return { ok: true };
    },
    async loadInitialLibraryData() {},
    async refreshLibraryTrash() {},
    renderFolderTree() {},
    renderInlineActiveChips() {},
    applyFilters() {},
    clearFolderMultiSelection() {},
    showToast(msg, kind) { toasts.push({ msg, kind }); },
    moveLocalFoldersAndSmartsToTrash() {},
    calls,
    toasts,
    els,
    qMapStore,
  };
  const snippets = [
    fnBody("openDeleteConfirmModal"),
    fnBody("closeDeleteConfirmModal"),
    fnBody("executePendingDelete"),
    fnBody("confirmDeletePaper"),
    fnBody("movePaperToTrash"),
    fnBody("executeBatchFolderTrash"),
    `let deleteConfirmState = null;`,
  ];
  vm.runInNewContext(snippets.join("\n\n"), ctx);
  return ctx;
}

test("删除资料文件夹安全行为", async (t) => {
  await t.test("1. confirmDeletePaper 默认只删文件夹（不勾选删题），文案明确保留题目", async () => {
    const ctx = createDeleteHarness();
    let captured = null;
    const moved = [];
    ctx.openDeleteConfirmModal = (config) => { captured = config; };
    ctx.movePaperToTrash = async (id, opts) => { moved.push({ id, opts }); };
    ctx.confirmDeletePaper("p1");
    assert.ok(captured, "应弹出确认框");
    assert.equal(captured.title, "删除资料文件夹");
    assert.equal(captured.confirmLabel, "删除文件夹");
    assert.ok(captured.option, "有题目时应提供“同时删题”可选复选框");
    assert.equal(captured.option.checked, false, "默认不勾选 = 题目保留");
    assert.match(captured.option.label, /不勾选 = 只删文件夹，题目保留/);
    assert.ok(captured.impacts.some((x) => x.includes("仍保留在「全部题库」和其他文件夹中")));
    await captured.onConfirm(false);
    await captured.onConfirm(true);
    assert.equal(moved.length, 2);
    assert.equal(moved[0].id, "p1");
    assert.equal(moved[0].opts.deleteQuestions, false);
    assert.equal(moved[1].id, "p1");
    assert.equal(moved[1].opts.deleteQuestions, true);
  });

  await t.test("2. 无已发布题的资料不显示删题复选框", () => {
    const ctx = createDeleteHarness();
    let captured = null;
    ctx.openDeleteConfirmModal = (config) => { captured = config; };
    ctx.confirmDeletePaper("p2");
    assert.equal(captured.option, null);
  });

  await t.test("3. 交互层：复选框可选，executePendingDelete 把勾选结果传给 onConfirm", async () => {
    const ctx = createDeleteHarness();
    let got = null;
    ctx.openDeleteConfirmModal({
      title: "删除资料文件夹",
      option: { label: "同时把文件夹内 3 道题目移入回收站", checked: false },
      onConfirm: async (checked) => { got = checked; },
    });
    assert.equal(ctx.els.deleteConfirmOptionWrap.classList.contains("hidden"), false);
    assert.equal(ctx.els.deleteConfirmOptionText.innerText, "同时把文件夹内 3 道题目移入回收站");
    assert.equal(ctx.els.deleteConfirmOption.checked, false);
    assert.equal(ctx.els.deleteConfirmModal.classList.contains("hidden"), false);

    ctx.els.deleteConfirmOption.checked = true;
    await ctx.executePendingDelete();
    assert.equal(got, true, "勾选后应把 true 传给 onConfirm");
    assert.equal(ctx.els.deleteConfirmModal.classList.contains("hidden"), true);
    assert.equal(ctx.els.deleteConfirmBtn.disabled, true);

    // 不传 option 时应隐藏且复位为未勾选
    ctx.els.deleteConfirmOption.checked = true;
    ctx.openDeleteConfirmModal({ title: "删除自建文件夹", onConfirm: async () => {} });
    assert.equal(ctx.els.deleteConfirmOptionWrap.classList.contains("hidden"), true);
    assert.equal(ctx.els.deleteConfirmOption.checked, false);
  });

  await t.test("4. movePaperToTrash 默认只归档资料并标记 folder_hidden，不调用 withdraw-batch；显式删题才下架", async () => {
    const ctx = createDeleteHarness();
    await ctx.movePaperToTrash("p1", { deleteQuestions: false });
    assert.deepEqual(ctx.calls.map((c) => c.url), ["/api/papers/p1/archive"]);
    assert.equal(ctx.calls[0].body.folder_hidden, true);
    assert.deepEqual(ctx.qMapStore, {});
    ctx.calls.length = 0;
    await ctx.movePaperToTrash("p1", { deleteQuestions: true });
    assert.deepEqual(ctx.calls.map((c) => c.url), [
      "/api/papers/p1/archive",
      "/api/library/withdraw-batch",
    ]);
    assert.equal(ctx.calls[0].body.folder_hidden, true);
    assert.deepEqual(ctx.qMapStore.p1, ["q1", "q2"]);
  });

  await t.test("5. executeBatchFolderTrash 也只有 deleteQuestions=true 才批量下架，且归档带 folder_hidden", async () => {
    const ctx = createDeleteHarness();
    await ctx.executeBatchFolderTrash({ paperIds: ["p1"], deleteQuestions: false });
    assert.deepEqual(ctx.calls.map((c) => c.url), ["/api/papers/p1/archive"]);
    assert.equal(ctx.calls[0].body.folder_hidden, true);
    ctx.calls.length = 0;
    await ctx.executeBatchFolderTrash({ paperIds: ["p1"], deleteQuestions: true });
    assert.deepEqual(ctx.calls.map((c) => c.url), [
      "/api/papers/p1/archive",
      "/api/library/withdraw-batch",
    ]);
    assert.equal(ctx.calls[0].body.folder_hidden, true);
  });

  await t.test("6. mapPaperApiItemToModel 把 folder_hidden 映射为 folderHidden", () => {
    const ctx = {};
    vm.runInNewContext(fnBody("mapPaperApiItemToModel"), ctx);
    const hidden = ctx.mapPaperApiItemToModel({
      id: "p1", name: "隐藏教材", material_type: "book", archived: true, folder_hidden: true,
      counts: { total: 3, published: 2 }, created_at: "2026-12-23T00:00:00Z",
    });
    assert.equal(hidden.folderHidden, true);
    assert.equal(hidden.entryArchived, true);
    const visible = ctx.mapPaperApiItemToModel({
      id: "p2", filename: "x.pdf", material_type: "exam", archived: false, folder_hidden: false,
      counts: { total: 1, published: 1 }, created_at: "2026-12-23T00:00:00Z",
    });
    assert.equal(visible.folderHidden, false);
  });
});