"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const { eagleSource, functionSource } = require("./test_eagle_source");

const html = eagleSource();
const funcs = [
  "prepareOneNoteReturn",
  "consumeOneNoteReturn",
  "consumeDeepLinkOnce",
  "goOneNote",
  "openOneNotePage",
  "startOneNoteAttempt",
  "resolveFolderTreeNode",
  "buildFolderNodeFilterSpec",
  "collectFolderNodeDocumentIds",
  "fetchAndUpsertLibrarySlice",
  "fetchMissingLibraryQuestionsByIds",
  "ensureFolderNodeQuestionsLoaded",
  "resolveFolderNodeQuestions",
  "openFolderNodeOneNote",
  "openFolderOneNotePractice",
  "batchOpenOneNote",
  "openOneNotePractice",
].map((name) => {
  const body = functionSource(html, name);
  assert.ok(body, `应能取到 ${name}`);
  return body;
}).join("\n");

function fixture({ warning = "", failure = false, linked = true, folderId = "" } = {}) {
  const calls = [], messages = [], releases = [];
  const q = { id: "fake", questionNumber: 2, ...(linked ? { onenote: { page_id: "old" } } : {}) };
  const q2 = { id: "second", questionNumber: 1 };
  const q3 = { id: "unselected", questionNumber: 3 };
  const ctx = {
    questionsData: [q, q2, q3], API_BASE: "", ONE_NOTE_OPEN_STEPS: [], ONE_NOTE_CREATE_STEPS: [],
    papersData: [], tagCatalogue: [], favoritesSet: new Set(), randomShuffleSeed: 1,
    filterState: { userFolderId: folderId, sortBy: "number" },
    filteredQuestions: [{ id: "second" }, { id: "fake" }, { id: "unselected" }],
    selectedQuestionIds: new Set(["fake", "second", "offscreen"]),
    folderNodeRegistry: new Map(),
    readUserFolders: () => [{ id: "uf_sample", name: "虚构小节", parentId: null, questionIds: ["fake", "second", "unselected"] }],
    readCustomSmartFolders: () => [],
    readDocFolderOverridesCached: () => ({}),
    readUserFoldersCached: () => [{ id: "uf_sample", name: "虚构小节", parentId: null, questionIds: ["fake", "second", "unselected"] }],
    collectUserFolderQuestionIds: () => new Set(["fake", "second", "unselected"]),
    buildFilterMembershipCache: () => ({ userFolderSet: new Set(["fake", "second", "unselected"]) }),
    questionMatchesFilterSpec: (item, spec, cache) => !cache?.userFolderSet || cache.userFolderSet.has(item.id),
    sortQuestionsForSpec: (list) => list.slice().sort((a, b) => a.questionNumber - b.questionNumber),
    hasQuestionOneNote: item => Boolean(item.onenote?.page_id || item.onenote?.url),
    releaseAppTopmostForExternalApp: () => releases.push("release"),
    oneNoteBusyBlocked: () => false, showOneNoteBusy: () => 1, hideOneNoteBusy: () => {},
    refreshOneNoteFilterAndCounts: () => {}, showToast: (...args) => messages.push(args),
    fetch: async (url, opts) => {
      calls.push({ url, opts });
      return { ok: !failure, json: async () => failure ? { error: "虚构失败" } : {
        ok: true, warning, section: "虚构小节", onenote: { page_id: "old", attempts: [{ label: "今日重做", outline_id: "new" }] }
      } };
    }
  };
  vm.runInNewContext("let oneNoteReturnQuestions = null;\n" + funcs, ctx);
  return { ctx, calls, messages, q, releases };
}

test("普通打开只走 open，加号走 attempt 并采用新区域记录", async () => {
  const f = fixture();
  await f.ctx.openOneNotePage("fake");
  await f.ctx.startOneNoteAttempt("fake");
  assert.equal(f.calls[0].url, "/api/library/fake/onenote/open?wait=1");
  assert.equal(f.calls[1].url, "/api/library/fake/onenote/attempt");
  assert.equal(f.q.onenote.attempts[0].outline_id, "new");
  assert.match(f.messages[1][0], /已新增并打开/);
  assert.equal(f.releases.length, 2, "打开和新建 OneNote 前都要先让出全屏置顶");
});

test("文件夹看作特殊多选，按排序解析为有序 ids 进入连续练习且不改勾选状态", async () => {
  const f = fixture({ linked: false, folderId: "uf_sample" });
  const beforeSelected = Array.from(f.ctx.selectedQuestionIds);
  await f.ctx.openFolderOneNotePractice("uf_sample");
  assert.equal(f.calls[0].url, "/api/library/onenote/practice");
  assert.equal(f.calls[0].opts.headers["X-QB-Request"], "1");
  assert.deepEqual(JSON.parse(f.calls[0].opts.body), {
    ids: ["second", "fake", "unselected"],
  });
  assert.deepEqual(Array.from(f.ctx.selectedQuestionIds), beforeSelected);
  assert.match(f.messages[0][0], /已打开第一题/);
});

test("单题记笔记与当前文件夹无关", async () => {
  const f = fixture({ linked: false, folderId: "uf_sample" });
  await f.ctx.startOneNoteAttempt("fake");
  assert.deepEqual(JSON.parse(f.calls[0].opts.body), {});
  assert.equal(f.messages[0][0], "已创建并打开 OneNote 笔记");
});

test("定位失败仍保存新记录，但显示后端提醒而非成功定位", async () => {
  const warning = "已新增，请向右查看，无需再次点击＋";
  const f = fixture({ warning });
  await f.ctx.startOneNoteAttempt("fake");
  assert.equal(f.calls.length, 1);
  assert.equal(f.q.onenote.attempts[0].outline_id, "new");
  assert.deepEqual(f.messages[0], [warning, "info"]);
});

test("写入失败保留原关联并给出错误", async () => {
  const f = fixture({ failure: true });
  await f.ctx.startOneNoteAttempt("fake");
  assert.equal(f.q.onenote.attempts, undefined);
  assert.deepEqual(f.messages[0], ["虚构失败", "error"]);
});

test("多选直接按显示顺序打开连续练习，不再重复快捷键提示", async () => {
  const f = fixture();
  const steps = [];
  f.ctx.showOneNoteBusy = (_id, rows) => steps.push(...rows);
  await f.ctx.batchOpenOneNote();
  assert.equal(f.calls[0].url, "/api/library/onenote/practice");
  assert.deepEqual(JSON.parse(f.calls[0].opts.body), { ids: ["second", "fake", "offscreen"] });
  assert.match(steps[0].hint, /Ctrl\+Alt\+↑ \/ ↓/, "等待条里应提示题有据自己的 OneNote 翻页键");
  assert.doesNotMatch(steps[0].hint, /PageDown|PgUp|PgDn|Fn\+/);
  assert.doesNotMatch(steps[0].detail, /Ctrl \+ Page (Down|Up)/);
  assert.match(f.messages[0][0], /已打开第一题/);
  assert.doesNotMatch(f.messages[0][0], /Ctrl \+ Page (Down|Up)/);
  assert.equal(f.releases.length, 1, "连续做题前也要先让出全屏置顶");
});

test("OneNote 回到当前窗口时保留原视图，其他深链继续定位", async () => {
  const f = fixture();
  const located = [];
  const openedOrders = [];
  let backlink = {};
  const fetchOriginal = f.ctx.fetch;
  f.ctx.fetch = async (url, options) => url === "/api/deep-link"
    ? { ok: true, json: async () => backlink }
    : fetchOriginal(url, options);
  f.ctx.locateQuestionById = id => located.push(id);
  f.ctx.openOneNotePracticeOrder = id => openedOrders.push(id);

  await f.ctx.openOneNotePage("fake");
  backlink = { q: "fake" };
  assert.equal(await f.ctx.consumeDeepLinkOnce(), true);
  assert.deepEqual(located, []);

  await f.ctx.batchOpenOneNote();
  backlink = { action: "practice", payload: { practice_id: "mock-practice" } };
  assert.equal(await f.ctx.consumeDeepLinkOnce(), true);
  assert.deepEqual(openedOrders, ["mock-practice"]);
  backlink = { q: "second" };
  assert.equal(await f.ctx.consumeDeepLinkOnce(), true);
  assert.deepEqual(located, []);

  backlink = { q: "unselected" };
  assert.equal(await f.ctx.consumeDeepLinkOnce(), true);
  assert.deepEqual(located, ["unselected"]);
});

test("打开 OneNote 失败后，旧笔记的回链仍按题目定位", async () => {
  const f = fixture({ failure: true });
  await f.ctx.startOneNoteAttempt("fake");
  const located = [];
  f.ctx.locateQuestionById = id => located.push(id);
  f.ctx.fetch = async () => ({ ok: true, json: async () => ({ q: "fake" }) });
  assert.equal(await f.ctx.consumeDeepLinkOnce(), true);
  assert.deepEqual(located, ["fake"]);
});

test("更新 OneNote 记录沿用当前题目的滚动锚点", () => {
  const calls = [];
  const ctx = {
    applyFilters: options => calls.push(options.preserveQuestionPosition),
    renderFolderTree: () => calls.push("tree"),
    renderRightInspector: () => calls.push("inspector"),
  };
  vm.runInNewContext(functionSource(html, "refreshOneNoteFilterAndCounts"), ctx);
  ctx.refreshOneNoteFilterAndCounts();
  assert.deepEqual(calls, [true, "tree", "inspector"]);
});

// 2026-12-01 用户要求：Ctrl + Page Up / Page Down 本来就是 OneNote 的翻页键，
// 题面、气泡和 toast 都不必再写一遍；批量条按钮也不要挂 title 盖住题面。
test("OneNote 连续练习不再向用户重复快捷键提示", () => {
  const button = html.match(/<button[^>]*onclick="batchOpenOneNote\(\)"[^>]*>/);
  assert.ok(button, "应能取到批量条上的「在 OneNote 连续做题」按钮");
  assert.doesNotMatch(button[0], /\btitle\s*=/, "按钮不该再带 title，否则悬停气泡会盖住题面");
  assert.doesNotMatch(html, /ONE_NOTE_PRACTICE_KEYS/, "快捷键常量应已删除");
  assert.doesNotMatch(html, /下一题 Ctrl \+ Page Down/);
  assert.match(functionSource(html, "openOneNotePractice"), /知道了/);
});

test("部分写入或失败时保留提示且错误 toast 停留时间长于普通提示", async () => {
  const showToastSource = functionSource(html, "showToast");
  assert.ok(showToastSource, "应能取到 showToast");
  assert.match(showToastSource, /type === 'error' \? 8000 : 2400/);

  const f = fixture();
  f.ctx.fetch = async () => ({
    ok: false,
    json: async () => ({
      ok: false,
      records: { second: { page_id: "p2", kind: "practice" } },
      error: "已写入 1 道题，连续练习未完整打开",
    }),
  });
  const ok = await f.ctx.openOneNotePractice({ ids: ["second", "fake"] });
  assert.equal(ok, false);
  assert.equal(f.messages[0][0], "已写入 1 道题，连续练习未完整打开");
  assert.equal(f.messages[0][1], "error");
  assert.equal(f.messages[0][2]?.label, "知道了");
});

test("Ctrl+Shift+M 给当前题新建一次 OneNote 练习", () => {
  const setup = functionSource(html, "setupEventListeners");
  assert.ok(setup, "应能取到 setupEventListeners");
  assert.match(
    setup,
    /e\.ctrlKey && e\.shiftKey && !e\.altKey && !e\.metaKey && \(e\.key === 'M' \|\| e\.key === 'm'\)/,
    "Ctrl+Shift+M 应进入新建练习分支",
  );
  assert.match(setup, /startOneNoteAttempt\(targetId\)/, "分支应调用 startOneNoteAttempt");
  assert.match(html, /Ctrl \+ Shift \+ M/, "快捷键说明里应写上 Ctrl+Shift+M");
});
