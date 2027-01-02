"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const { eagleSource, functionSource } = require("./test_eagle_source");

const src = eagleSource();

function makeEl(id) {
  const classes = new Set();
  return {
    id,
    value: "",
    innerHTML: "",
    innerText: "",
    textContent: "",
    className: "",
    attrs: {},
    classList: {
      add(...xs) { xs.forEach(x => classes.add(x)); },
      remove(...xs) { xs.forEach(x => classes.delete(x)); },
      contains(x) { return classes.has(x); },
      toggle(x, force) {
        const on = typeof force === "boolean" ? force : !classes.has(x);
        if (on) classes.add(x);
        else classes.delete(x);
        return on;
      },
    },
    setAttribute(k, v) { this.attrs[k] = String(v); },
    getAttribute(k) { return this.attrs[k]; },
  };
}

function createSmartFolderEnv() {
  const ids = [
    "inlineActiveChipsContainer",
    "btnClearAllFilters",
    "activeFilterStrip",
    "pillLabelTag",
    "pillBadgeTag",
    "pillBadgeType",
    "pillBadgeStar",
    "pillBadgeStatus",
    "pillBadgeDate",
    "pillBadgeUsage",
    "filterPanelBadge",
    "globalSearchInput",
    "dropTagListContainer",
  ];
  const elements = new Map(ids.map(id => [id, makeEl(id)]));
  const customFolders = [
    {
      id: "csf_buhui",
      name: "不会",
      parentId: null,
      filter: {
        selectedTagIds: ["tag-buhui"],
        excludedTagIds: [],
        tagLogic: "and",
        questionTypes: [],
        difficultyStars: [],
        difficultyMinStar: null,
        hasAnswer: false,
        hasAnalysis: false,
        hasOneNote: false,
        bodyMode: "",
        keyword: "",
        chapter: "",
        datePreset: "",
        dateFrom: "",
        dateTo: "",
        excludeUsedMode: "",
        tagAgePreset: "",
        sortBy: "number",
      },
    },
  ];
  const folderNodeRegistry = new Map([
    ["all", { id: "all", type: "all", label: "全部题库", children: [] }],
    ["custom:csf_buhui", { id: "custom:csf_buhui", type: "custom", customId: "csf_buhui", label: "不会", children: [] }],
    ["userfolder:uf_practice", { id: "userfolder:uf_practice", type: "userfolder", folderId: "uf_practice", label: "练习", children: [] }],
    ["paper:p1", { id: "paper:p1", type: "paper", paperId: "p1", label: "期中卷", children: [] }],
  ]);

  let serverSearchResetCount = 0;
  let clearUiSyncedCount = 0;
  let applyFiltersCalls = 0;
  let tagListRenderCount = 0;

  const ctx = {
    FILTER_CHIP_STYLE: {
      tag: "bg-emerald-50 text-emerald-900 border-emerald-200",
      tagx: "bg-rose-50 text-rose-900 border-rose-200",
      type: "bg-sky-50 text-sky-900 border-sky-200",
      star: "bg-amber-50 text-amber-800 border-amber-200",
      status: "bg-teal-50 text-teal-900 border-teal-200",
    },
    FILTER_TYPE_OPTIONS: [
      { code: "single_choice", label: "单选题" },
      { code: "free_response", label: "解答题" },
    ],
    expandedFilterGroups: new Set(),
    folderTreeState: { activeId: "all", expanded: new Set(), selectedIds: new Set(), selectionAnchorId: "" },
    folderNodeRegistry,
    folderReadingPositions: new Map(),
    filterState: {
      keyword: "",
      paperId: "",
      paperName: "",
      userFolderId: "",
      folderType: "all",
      folderPaperIds: [],
      folderTagIds: [],
      folderSections: [],
      smartFilter: "",
      recentWindow: "",
      recentOnlyOneNote: false,
      chapter: "",
      questionTypes: [],
      difficultyStars: [],
      difficultyMinStar: null,
      hasAnswer: false,
      hasAnalysis: false,
      hasOneNote: false,
      bodyMode: "",
      selectedTagIds: [],
      excludedTagIds: [],
      tagLogic: "and",
      tagAgePreset: "",
      sortBy: "number",
      datePreset: "",
      dateFrom: "",
      dateTo: "",
      excludeUsedMode: "",
    },
    tagCatalogue: [
      { id: "tag-buhui", name: "不会", count: 3, active: true },
      { id: "tag-vec", name: "向量", count: 5, active: true },
    ],
    tagGroupsData: [],
    papersData: [{ id: "p1", name: "期中卷", published: 2 }],
    questionsData: [
      { id: "q1", documentId: "p1", tags: [{ id: "tag-buhui", name: "不会" }] },
      { id: "q2", documentId: "p1", tags: [{ id: "tag-vec", name: "向量" }] },
    ],
    usageBatchesCache: [],
    document: { getElementById: id => elements.get(id) || null },
    window: {
      event: null,
      __syncEagleSearchClearUI() { clearUiSyncedCount += 1; },
    },
    escapeHtml: s => String(s || "").replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c])),
    shortFilterLabel: s => String(s || ""),
    filterTagName: id => ({ "tag-buhui": "不会", "tag-vec": "向量" }[id] || id),
    tagAgePresetLabel: p => p,
    readCustomSmartFolders: () => customFolders,
    readUserFolders: () => [{ id: "uf_practice", name: "练习", questionIds: ["q2"] }],
    collectUserFolderQuestionIds: id => new Set(id === "uf_practice" ? ["q2"] : []),
    folderMatchesQuestionForSpec: (q, spec) => {
      if (spec.folderPaperIds && spec.folderPaperIds.length) {
        return spec.folderPaperIds.includes(q.documentId);
      }
      return true;
    },
    resolveDateFilterRange: () => null,
    questionMatchesKeyword: (q, kw) => String(q.id).includes(kw),
    questionMatchesTagAgePreset: () => true,
    syncExcludeUsedSelectUi() {},
    syncFilterDropdownStates() {},
    syncFolderTreeActiveHighlight: () => true,
    renderFolderTree() {},
    updateFavoritesBadge() {},
    syncSearchInputScopeHint() {},
    resetServerLibrarySearchState() { serverSearchResetCount += 1; },
    renderTagFilterDropdownList() { tagListRenderCount += 1; },
    expandFolderAncestors() {},
    ensurePaperFolderQuestionsLoaded() {},
    clearFolderMultiSelection() {},
    cancelRecentQuestionDwell() {},
    renderInlineActiveChips: () => {},
    applyFilters() { applyFiltersCalls += 1; },
    get _stats() {
      return { serverSearchResetCount, clearUiSyncedCount, applyFiltersCalls, tagListRenderCount };
    },
  };

  const fnNames = [
    "folderCoversPaperChip",
    "getActiveCustomSmartFilter",
    "countExtraCustomSmartFilters",
    "countContentFilters",
    "updateFilterPillBadges",
    "renderFilterChip",
    "renderFilterGroupHead",
    "renderFilterGroupChips",
    "hasActiveLibraryFilters",
    "renderInlineActiveChips",
    "clearActiveFolderScope",
    "clearCustomSmartFolderCriteria",
    "applyCustomSmartFolder",
    "applyFolderNode",
    "clearTagFilters",
    "handleTagFilterClick",
    "updateTagFilterRow",
    "scheduleTagFilterApply",
    "questionMatchesFilterSpec",
  ];
  vm.createContext(ctx);
  vm.runInContext(
    "let tagFilterView = 'all';\nlet tagFilterApplyScheduled = false;\n" +
      fnNames.map(name => functionSource(src, name)).join("\n"),
    ctx
  );
  return { ctx, elements };
}

test("自定义智能文件夹「不会」不渲染重复标签芯片或徽标，额外叠加条件照常显示", () => {
  const { ctx, elements } = createSmartFolderEnv();
  ctx.applyCustomSmartFolder("csf_buhui");

  const chipsHtml = elements.get("inlineActiveChipsContainer").innerHTML;
  assert.equal((chipsHtml.match(/不会/g) || []).length, 2, "仅在 data-tip-title 与文案中各出现一次，不再画第二枚绿色「不会」芯片");
  assert.equal(chipsHtml.includes("🏷 不会"), false, "不得重复渲染智能文件夹已内置的标签芯片");
  assert.equal(elements.get("pillBadgeTag").classList.contains("hidden"), true, "内置标签不得计入「标签筛选」角标");
  assert.equal(elements.get("filterPanelBadge").classList.contains("hidden"), true, "内置标签不得计入「筛选」总角标");

  // 叠加额外标签与题型后，只显示和计数额外项
  ctx.filterState.selectedTagIds.push("tag-vec");
  ctx.filterState.questionTypes.push("free_response");
  ctx.renderInlineActiveChips();
  const overlayHtml = elements.get("inlineActiveChipsContainer").innerHTML;
  assert.equal(overlayHtml.includes("🏷 不会"), false);
  assert.equal(overlayHtml.includes("🏷 向量"), true);
  assert.equal(overlayHtml.includes("解答题"), true);
  assert.equal(elements.get("pillBadgeTag").textContent, "1");
  assert.equal(elements.get("pillBadgeType").textContent, "1");
  assert.equal(elements.get("filterPanelBadge").textContent, "2");
});

test("从自定义智能文件夹切到普通文件夹或点清除芯片时彻底清理内置条件，普通文件夹互切保留手动筛选", () => {
  const { ctx, elements } = createSmartFolderEnv();
  ctx.applyCustomSmartFolder("csf_buhui");
  ctx.filterState.keyword = "向量";
  ctx.filterState.difficultyMinStar = 4;
  elements.get("globalSearchInput").value = "向量";

  // 从智能文件夹「不会」切到普通文件夹「练习」：必须清空「不会」等残留条件
  ctx.applyFolderNode("userfolder:uf_practice");
  assert.equal(ctx.folderTreeState.activeId, "userfolder:uf_practice");
  assert.equal(ctx.filterState.folderType, "userfolder");
  assert.deepEqual(Array.from(ctx.filterState.selectedTagIds), []);
  assert.equal(ctx.filterState.keyword, "");
  assert.equal(ctx.filterState.difficultyMinStar, null);
  assert.equal(elements.get("globalSearchInput").value, "");
  assert.ok(ctx._stats.serverSearchResetCount >= 1);
  // 验证普通文件夹里的 q2（没有「不会」标签）不再被误过滤
  assert.equal(ctx.questionMatchesFilterSpec(ctx.questionsData[1], ctx.filterState), true);

  // 普通文件夹之间切换时，用户手动设置的筛选必须保留
  ctx.filterState.selectedTagIds = ["tag-vec"];
  ctx.filterState.keyword = "手动";
  ctx.applyFolderNode("paper:p1");
  assert.deepEqual(Array.from(ctx.filterState.selectedTagIds), ["tag-vec"]);
  assert.equal(ctx.filterState.keyword, "手动");

  // 再次进入自定义智能文件夹并点范围芯片 ×：必须彻底清空并回到全部题库
  ctx.applyCustomSmartFolder("csf_buhui");
  ctx.clearActiveFolderScope();
  assert.equal(ctx.folderTreeState.activeId, "all");
  assert.equal(ctx.filterState.folderType, "all");
  assert.deepEqual(Array.from(ctx.filterState.selectedTagIds), []);
  assert.equal(ctx.filterState.keyword, "");
});

test("右栏标签增删 0ms 乐观更新、免二次详情 GET、失败精确回滚、连点串行递增 revision", async () => {
  const q = {
    id: "pub-1",
    tags: [{ id: "tag-a", name: "平面向量", kind: "knowledge", color: "", source: "human", needsReview: false }],
    tagRevision: 3,
    tagSuggestion: null,
    detailReadError: "",
  };
  const searchCopy = { id: "pub-1", tags: q.tags.slice(), tagRevision: 3 };
  const requests = [];
  const pendingResolvers = [];
  const renders = [];
  const toasts = [];
  const tagCatalogue = [
    { id: "tag-a", name: "平面向量", kind: "knowledge", color: "", count: 2, direct_count: 2, subtree_count: 2 },
    { id: "tag-b", name: "不会", kind: "custom", color: "", count: 1, direct_count: 1, subtree_count: 1 },
  ];
  const tagGroupsData = [
    { id: "g1", tags: [{ id: "tag-a", name: "平面向量", useCount: 2 }] },
    { id: "g2", tags: [{ id: "tag-b", name: "不会", useCount: 1 }] },
  ];

  const ctx = {
    API_BASE: "",
    window: { location: { href: "http://127.0.0.1/eagle/" } },
    questionsData: [q],
    serverSearchItems: [searchCopy],
    currentActiveQuestionId: "pub-1",
    tagCatalogue,
    tagGroupsData,
    makeRequestId: prefix => `${prefix}-${requests.length + 1}`,
    recordTagUndo() {},
    showToast: (msg, tone) => toasts.push({ msg, tone }),
    renderRightInspector: () => renders.push(["inspector", q.tags.map(t => t.id)]),
    applyFilters: () => renders.push(["filters", q.tags.map(t => t.id)]),
    renderFolderTree: () => renders.push(["tree", tagCatalogue.map(t => t.count)]),
    reloadTagCatalogue: async () => null,
    fetch: (url, opts) => {
      requests.push({ url, opts, body: opts && opts.body ? JSON.parse(opts.body) : null });
      return new Promise(resolve => {
        pendingResolvers.push(resolve);
      });
    },
    console,
  };
  vm.createContext(ctx);
  vm.runInContext(
    ["assignTagsToQuestion", "refreshQuestionFromServer", "addTagToCurrent", "removeTagFromCurrent"]
      .map(name => functionSource(src, name))
      .join("\n"),
    ctx
  );

  // 1. 移除 tag-a 与添加 tag-b 连点：fetch 未 resolve 前 UI 与搜索副本已立即生效
  const tagIdsOf = (arr) => Array.from((arr || []).map(t => t.id));
  const pRemove = ctx.removeTagFromCurrent("tag-a");
  assert.deepEqual(tagIdsOf(q.tags), [], "fetch 返回前应立即移除标签");
  assert.deepEqual(tagIdsOf(searchCopy.tags), [], "搜索副本应同步清空");
  assert.equal(tagCatalogue[0].count, 1, "目录计数应立即 -1");
  assert.deepEqual([renders[0][0], Array.from(renders[0][1])], ["inspector", []]);

  const pAdd = ctx.addTagToCurrent("tag-b");
  assert.deepEqual(tagIdsOf(q.tags), ["tag-b"], "fetch 返回前应立即显示新增标签");
  assert.deepEqual(tagIdsOf(searchCopy.tags), ["tag-b"]);
  assert.equal(tagCatalogue[1].count, 2, "目录计数应立即 +1");
  // 第二次请求必须排队等待第一次请求完成
  assert.equal(requests.length, 1);
  assert.equal(requests[0].body.expected_revisions["pub-1"], 3);

  // 第一次请求返回成功且携带最新 assignments：不得覆盖仍在排队的 tag-b，也不发 GET /api/library/pub-1
  pendingResolvers.shift()({
    ok: true,
    status: 200,
    json: async () => ({
      ok: true,
      operation_id: "op-1",
      revisions: { "pub-1": 4 },
      assignments: [],
    }),
  });
  await pRemove;
  assert.equal(q.tagRevision, 4);
  assert.deepEqual(tagIdsOf(q.tags), ["tag-b"], "中间请求不得把更晚的乐观新增覆盖掉");

  // 等待队列启动第二次请求，验证 expected_revisions 已串行递增到 4
  for (let i = 0; i < 10 && requests.length < 2; i += 1) {
    await Promise.resolve();
  }
  assert.equal(requests.length, 2);
  assert.equal(requests[1].body.expected_revisions["pub-1"], 4);
  pendingResolvers.shift()({
    ok: true,
    status: 200,
    json: async () => ({
      ok: true,
      operation_id: "op-2",
      revisions: { "pub-1": 5 },
      assignments: [{ tag: { id: "tag-b", name: "不会", kind: "custom", color: "" }, source: "human", needs_review: false }],
    }),
  });
  await pAdd;
  assert.equal(q.tagRevision, 5);
  assert.deepEqual(tagIdsOf(q.tags), ["tag-b"]);
  assert.equal(requests.some(r => r.url === "/api/library/pub-1"), false, "写接口带 assignments 时不得额外请求 GET 详情");

  // 2. 失败精确回滚（移除 tag-b 失败时恢复 tag-b 与目录计数）
  const pFail = ctx.removeTagFromCurrent("tag-b");
  assert.deepEqual(tagIdsOf(q.tags), []);
  pendingResolvers.shift()({
    ok: false,
    status: 500,
    text: async () => "boom",
  });
  await pFail;
  assert.deepEqual(tagIdsOf(q.tags), ["tag-b"]);
  assert.deepEqual(tagIdsOf(searchCopy.tags), ["tag-b"]);
  assert.equal(tagCatalogue[1].count, 2);
  assert.ok(toasts.some(t => t.tone === "error"));

  // 3. refreshQuestionFromServer 必须携带 cache: 'no-store'，且失败保留 detailReadError
  const pRefresh = ctx.refreshQuestionFromServer(q);
  const refreshReq = requests[requests.length - 1];
  assert.equal(refreshReq.url, "/api/library/pub-1");
  assert.equal(refreshReq.opts.cache, "no-store");
  pendingResolvers.shift()({ ok: false, status: 500 });
  await pRefresh;
  assert.match(q.detailReadError, /HTTP 500/);
});

test("打标签高性能优化：大题库联想去 O(T×Q) 冻结，单题加减标签就地刷新题卡且不触发整页重绘", async () => {
  const src = eagleSource();

  // 1. 4000 标签 × 4000 题目下 computeTagSuggestions 走 O(1) 集合缓存，输入不卡顿
  const tags = [];
  for (let i = 0; i < 4000; i += 1) {
    tags.push({
      id: `t-${i}`,
      name: i === 2999 ? "平面向量数量积" : `自定义标签${i}`,
      kind: i % 3 === 0 ? "custom" : "knowledge",
      count: i % 3 === 0 ? 0 : 1,
      active: true,
      pinyin: i === 2999 ? "pingmianxiangliangshuliangji" : `zidingyi${i}`,
      initials: i === 2999 ? "pmxlslj" : `zdy${i}`,
      search_keys: i === 2999 ? ["平面向量数量积", "pmxlslj"] : [`自定义标签${i}`, `zdy${i}`],
    });
  }
  const questions = [];
  for (let i = 0; i < 4000; i += 1) {
    questions.push({
      id: `q-${i}`,
      tags: [{ id: `t-${(i * 3) % 4000}`, name: "tag" }],
    });
  }
  const suggestCtx = {
    TAG_SUGGEST_MAX: 12,
    tagCatalogue: tags,
    questionsData: questions,
    selectedQuestionIds: new Set(),
    currentActiveQuestionId: "q-0",
    Set,
    Array,
    String,
    Number,
    Boolean,
  };
  vm.createContext(suggestCtx);
  vm.runInContext(
    ["tagSearchKeys", "matchTagByQuery", "currentQuestionTagIds", "tagIsUnusedCustom", "computeTagSuggestions"]
      .map(name => functionSource(src, name))
      .join("\n"),
    suggestCtx,
  );
  const t0 = Date.now();
  const hits = suggestCtx.computeTagSuggestions("向量");
  const elapsedMs = Date.now() - t0;
  assert.equal(hits.length, 1);
  assert.equal(hits[0].id, "t-2999");
  assert.ok(elapsedMs < 250, `4000×4000 标签联想应毫秒级返回，实测 ${elapsedMs}ms`);
  assert.equal(suggestCtx.tagIsUnusedCustom._usedIdSet, null, "执行完毕应清理临时缓存避免脏状态");

  // 2. 单题加减标签：未改变当前筛选成员时走 tagsOnly + 就地更新题卡，不整页重建列表，也不在服务端回包一致时二次重绘
  const q = {
    id: "pub-fast-1",
    tags: [{ id: "tag-a", name: "平面向量", kind: "knowledge", color: "", source: "human", needsReview: false }],
    tagRevision: 1,
    tagSuggestion: null,
    detailReadError: "",
  };
  let inspectorTagsOnlyCalls = 0;
  let applyFiltersCalls = 0;
  let inPlaceCardPatches = 0;
  let folderTreeCalls = 0;
  const timers = [];
  const fastCtx = {
    API_BASE: "",
    window: { location: { href: "http://127.0.0.1/eagle/" } },
    document: {},
    setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
    clearTimeout: () => {},
    questionsData: [q],
    filteredQuestions: [q],
    filterState: { selectedTagIds: [], excludedTagIds: [], sortBy: "default" },
    tagCatalogue: [
      { id: "tag-a", name: "平面向量", kind: "knowledge", color: "", count: 2 },
      { id: "tag-b", name: "不会", kind: "custom", color: "", count: 1 },
    ],
    tagGroupsData: [],
    makeRequestId: () => "req-fast-1",
    recordTagUndo() {},
    showToast() {},
    questionMatchesFilterSpec: (item, spec) => {
      if (!spec.selectedTagIds.length) return true;
      return spec.selectedTagIds.every(id => (item.tags || []).some(t => String(t.id) === String(id)));
    },
    updateQuestionCardTagsDisplay: () => { inPlaceCardPatches += 1; return true; },
    renderRightInspector: (opts) => { if (opts && opts.tagsOnly) inspectorTagsOnlyCalls += 1; },
    applyFilters: () => { applyFiltersCalls += 1; },
    renderFolderTree: () => { folderTreeCalls += 1; },
    reloadTagCatalogue: async () => null,
    fetch: async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        ok: true,
        operation_id: "op-fast",
        revisions: { "pub-fast-1": 2 },
        assignments: [
          { tag: { id: "tag-a", name: "平面向量", kind: "knowledge", color: "" }, source: "human", needs_review: false },
          { tag: { id: "tag-b", name: "不会", kind: "custom", color: "" }, source: "human", needs_review: false },
        ],
      }),
    }),
    console,
  };
  vm.createContext(fastCtx);
  vm.runInContext(
    ["assignTagsToQuestion", "refreshQuestionFromServer"].map(name => functionSource(src, name)).join("\n"),
    fastCtx,
  );

  await fastCtx.assignTagsToQuestion(q, ["tag-b"], []);
  assert.equal(inspectorTagsOnlyCalls, 1, "服务端回包与乐观态一致时只刷新 1 次轻量标签区，不做二次重绘");
  assert.equal(inPlaceCardPatches, 1, "命中当前列表且不改变筛选归属时应就地刷新单张题卡标签行");
  assert.equal(applyFiltersCalls, 0, "无需销毁重建整个题目列表");
  assert.equal(folderTreeCalls, 0, "左侧目录树应经防抖合并延后刷新");
  assert.ok(timers.some(t => t.ms <= 120), "应调度轻量防抖刷新左侧目录树");
  assert.ok(timers.some(t => t.ms >= 1000), "目录全量回拉应合并延后，不阻塞每次点击");

  // 若当前正按「不会」筛选且移除「不会」，题目归属发生变化 -> 仍必须走 applyFilters 把该题移出视图
  fastCtx.filterState.selectedTagIds = ["tag-b"];
  fastCtx.fetch = async () => ({
    ok: true,
    status: 200,
    json: async () => ({
      ok: true,
      operation_id: "op-fast-2",
      revisions: { "pub-fast-1": 3 },
      assignments: [
        { tag: { id: "tag-a", name: "平面向量", kind: "knowledge", color: "" }, source: "human", needs_review: false },
      ],
    }),
  });
  await fastCtx.assignTagsToQuestion(q, [], ["tag-b"]);
  assert.equal(applyFiltersCalls, 1, "在标签筛选视图中移除命中的筛选标签时，必须立即更新列表归属");
});
