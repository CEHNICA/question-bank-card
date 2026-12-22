"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { functionSource } = require("./test_eagle_source");

const js = fs.readFileSync(path.join(__dirname, "eagle/workbench.js"), "utf8");

test("关键词搜索只采用服务端命中，不再并回本地题目", () => {
  const ctx = {
    filterState: { keyword: "不会", smartFilter: "", folderType: "all" },
    serverSearchActive: false,
    serverSearchItems: [],
    questionsData: [{ id: "local-match" }],
    buildFilterMembershipCache: () => ({}),
    questionMatchesFilterSpec: () => true,
    sortQuestionsForSpec: list => list,
  };
  vm.runInNewContext(functionSource(js, "computeFilteredQuestions"), ctx);
  assert.deepEqual(Array.from(ctx.computeFilteredQuestions()), [], "搜索请求未返回时保持空，不显示本地兜底");

  ctx.serverSearchActive = true;
  ctx.serverSearchItems = [{ id: "server-1" }, { id: "server-2" }];
  const result = ctx.computeFilteredQuestions();
  assert.deepEqual(Array.from(result, q => q.id), ["server-1", "server-2"]);
  assert.equal(result.some(q => q.id === "local-match"), false, "本地旧匹配不得混入服务端结果");
});

test("服务端搜索命中总数与客户端二次筛选后的计数口径", () => {
  const ctx = {
    filterState: { keyword: "函数" },
    serverSearchActive: true,
    serverSearchTotal: 42,
    filteredQuestions: [{ id: "a" }, { id: "b" }],
    hasClientOnlyLibraryFilters: () => false,
    libraryFilterSignature: "",
    libraryBackgroundPending: false,
    libraryTotalCount: 100,
    folderNodeLoading: false,
    getActiveFolderExpectedCount: () => 0,
  };
  vm.runInNewContext(functionSource(js, "libraryEffectiveTotal"), ctx);
  assert.equal(ctx.libraryEffectiveTotal(), 42);
  ctx.hasClientOnlyLibraryFilters = () => true;
  assert.equal(ctx.libraryEffectiveTotal(), 2);
});

test("服务端搜索调度：防抖合并、取消旧请求、筛选签名变化才重查", () => {
  const calls = [];
  const timers = [];
  let aborted = 0;
  class FakeAbortController {
    constructor() { this.signal = { aborted: false }; }
    abort() { this.signal.aborted = true; aborted += 1; }
  }
  const ctx = {
    filterState: { keyword: "函数", tagLogic: "and" },
    buildServerLibraryFilterParams: kw => ({ toString: () => `q=${encodeURIComponent(kw)}&logic=${ctx.filterState.tagLogic}` }),
    AbortController: FakeAbortController,
    setTimeout: (fn, delay) => { timers.push({ fn, delay }); return timers.length; },
    clearTimeout: () => {},
    runServerLibrarySearch: async kw => { calls.push(kw); },
  };
  const prefix = `let serverSearchDebounceTimer = null;
let serverSearchLoading = false;
let serverSearchError = false;
let serverSearchActive = false;
let serverSearchToken = 0;
let serverSearchTotal = 0;
let serverSearchNextOffset = null;
let serverSearchItems = [];
let serverSearchEngine = '';
let serverSearchAbortController = null;
let serverSearchRequestSignature = '';
`;
  const names = ["scheduleServerLibrarySearch", "maybeScheduleServerSearch", "resetServerLibrarySearchState"];
  const code = prefix + names.map(n => functionSource(js, n)).join("\n") + "\nthis.__ctx = { get loading(){return serverSearchLoading;}, get controller(){return serverSearchAbortController;}, get token(){return serverSearchToken;}, setController(c){serverSearchAbortController=c;} };";
  vm.runInNewContext(code, ctx);
  ctx.client = ctx.__ctx;

  ctx.maybeScheduleServerSearch();
  assert.equal(ctx.client.loading, true);
  assert.equal(timers.length, 1);
  assert.equal(timers[0].delay, 160);
  const firstController = new FakeAbortController();
  ctx.client.setController(firstController);
  ctx.maybeScheduleServerSearch();
  assert.equal(timers.length, 1, "同一筛选签名不重复排队");
  const tokenBefore = ctx.client.token;
  ctx.filterState.tagLogic = "or";
  ctx.maybeScheduleServerSearch();
  assert.equal(timers.length, 2, "筛选签名变化后重新调度");
  assert.equal(aborted, 1, "变化时取消旧请求");
  assert.equal(firstController.signal.aborted, true);
  assert.ok(ctx.client.token > tokenBefore, "取消旧请求时同时作废旧响应令牌");
  timers[1].fn();
  void calls;
  // runServerLibrarySearch 是异步 stub，这里只验证调度器把关键字交给了它
  assert.match(functionSource(js, "scheduleServerLibrarySearch"), /void runServerLibrarySearch\(q\)/);
});

test("服务端搜索在回收站/OneNote时间轴视图不误触发，且支持排序参数映射", () => {
  const timers = [];
  const ctx = {
    filterState: { keyword: "函数", folderType: "trash", smartFilter: "", sortBy: "published_desc" },
    buildServerLibraryFilterParams: kw => ({ toString: () => `q=${encodeURIComponent(kw)}` }),
    parseRecentWindowSpec: () => ({ mode: "within" }),
    resolveRecentWindowKey: w => w || "30d",
    setTimeout: (fn, delay) => { timers.push({ fn, delay }); return timers.length; },
    clearTimeout: () => {},
    runServerLibrarySearch: async () => {},
  };
  const prefix = `let serverSearchDebounceTimer = null;
let serverSearchLoading = false;
let serverSearchError = false;
let serverSearchActive = false;
let serverSearchToken = 0;
let serverSearchAbortController = null;
let serverSearchRequestSignature = '';
`;
  const names = ["resolveServerSearchSortParam", "scheduleServerLibrarySearch", "maybeScheduleServerSearch"];
  vm.runInNewContext(prefix + names.map(n => functionSource(js, n)).join("\n"), ctx);

  ctx.maybeScheduleServerSearch();
  assert.equal(timers.length, 0, "回收站视图不调度题库搜索");
  ctx.filterState.folderType = "smart";
  ctx.filterState.smartFilter = "onenote_timeline";
  ctx.maybeScheduleServerSearch();
  assert.equal(timers.length, 0, "OneNote 时间轴视图不调度题库搜索");

  ctx.filterState.folderType = "all";
  ctx.filterState.smartFilter = "";
  assert.equal(ctx.resolveServerSearchSortParam(), "recent", "published_desc 映射到服务端 sort=recent");
  ctx.filterState.sortBy = "tagged_desc";
  assert.equal(ctx.resolveServerSearchSortParam(), "tagged_desc");
  ctx.filterState.sortBy = "number";
  assert.equal(ctx.resolveServerSearchSortParam(), "display");
});

test("前端父标签筛选与后端一致：自动包含子孙标签，不误杀服务端搜索命中", () => {
  const ctx = {
    tagCatalogue: [
      { id: "parent-func", name: "函数", child_ids: ["child-deriv"] },
      { id: "child-deriv", name: "导数", child_ids: ["grand-extreme"] },
      { id: "grand-extreme", name: "极值", child_ids: [] },
    ],
    folderMatchesQuestionForSpec: () => true,
    resolveDateFilterRange: () => null,
    questionMatchesKeyword: () => true,
    hasQuestionOneNote: () => false,
    questionMatchesTagAgePreset: () => true,
  };
  vm.runInNewContext(functionSource(js, "questionMatchesFilterSpec"), ctx);
  const qGrand = { id: "q1", tags: [{ id: "grand-extreme", name: "极值" }] };
  assert.equal(
    ctx.questionMatchesFilterSpec(qGrand, { selectedTagIds: ["parent-func"], excludedTagIds: [], tagLogic: "and" }),
    true,
    "选中父标签时应命中带子孙标签的题目"
  );
  assert.equal(
    ctx.questionMatchesFilterSpec(qGrand, { selectedTagIds: [], excludedTagIds: ["parent-func"], tagLogic: "and" }),
    false,
    "排除父标签时应同时排除带子孙标签的题目"
  );
});

test("客户端筛选叠加 >200 条搜索命中时：通过 ids_only 补齐候选集，且失败态防死循环并支持显式重试", () => {
  const runSrc = functionSource(js, "runServerLibrarySearch");
  assert.match(runSrc, /api\/library\?ids_only=1/, "存在客户端筛选且 has_more 时走 ids_only 补齐");
  assert.match(runSrc, /serverSearchError = true;/, "失败时标记错误态");
  assert.match(js, /function retryServerLibrarySearch\(/, "提供搜索失败重试入口");
  const sentinelSrc = functionSource(js, "updateChunkSentinelStatus");
  assert.match(sentinelSrc, /retryServerLibrarySearch\(\)/, "底栏失败态提供重试按钮");
  const chunkSrc = functionSource(js, "renderNextQuestionChunk");
  assert.match(chunkSrc, /继续查找更多命中/, "仍有未拉取分页时零结果空态保留继续查找入口");

  // 行为验证：失败态不会在同签名 applyFilters 下死循环重试；点击重试或切换客户端筛选（has_more 时）才会重查
  const timers = [];
  const runCalls = [];
  const ctx = {
    filterState: { keyword: "函数", folderType: "all", smartFilter: "", sortBy: "number" },
    buildServerLibraryFilterParams: kw => ({ toString: () => `q=${encodeURIComponent(kw)}` }),
    hasClientOnlyLibraryFilters: spec => Boolean(spec.smartFilter === "favorites"),
    isClientOnlyLibrarySort: () => false,
    setTimeout: (fn, delay) => { timers.push({ fn, delay }); return timers.length; },
    clearTimeout: () => {},
    runServerLibrarySearch: async kw => { runCalls.push(kw); },
  };
  const prefix = `let serverSearchDebounceTimer = null;
let serverSearchLoading = false;
let serverSearchError = false;
let serverSearchActive = false;
let serverSearchToken = 0;
let serverSearchNextOffset = 200;
let serverSearchAbortController = null;
let serverSearchRequestSignature = 'q=%E5%87%BD%E6%95%B0';
`;
  const names = ["scheduleServerLibrarySearch", "maybeScheduleServerSearch", "retryServerLibrarySearch"];
  const code = prefix + names.map(n => functionSource(js, n)).join("\n")
    + "\nthis.__set = (o) => { if ('err' in o) serverSearchError = o.err; if ('active' in o) serverSearchActive = o.active; if ('next' in o) serverSearchNextOffset = o.next; };";
  vm.runInNewContext(code, ctx);

  // 1. 失败态同签名不自动重试
  ctx.__set({ err: true, active: true, next: null });
  ctx.maybeScheduleServerSearch();
  assert.equal(timers.length, 0, "失败后同签名不得自动无限重试");

  // 2. 显式点重试立即发起查询
  ctx.retryServerLibrarySearch();
  assert.equal(runCalls.length, 1, "点击重试按钮立刻触发 runServerLibrarySearch");

  // 3. 已有第 1 页命中（has_more=true）时切到客户端筛选「收藏」，触发补齐调度
  ctx.__set({ err: false, active: true, next: 200 });
  ctx.filterState.smartFilter = "favorites";
  ctx.maybeScheduleServerSearch();
  assert.equal(timers.length, 1, "切到客户端独有筛选且尚有未加载页时，触发补齐全量命中集");
});
