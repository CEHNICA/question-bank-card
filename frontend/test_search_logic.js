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
