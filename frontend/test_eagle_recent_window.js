"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const fs = require("node:fs");
const path = require("node:path");
const { eagleSource } = require("./test_eagle_source");

function extractFunction(src, name) {
  const marker = "function " + name + "(";
  const start = src.indexOf(marker);
  assert.ok(start >= 0, "missing function " + name);
  const bodyStart = src.indexOf("{", start);
  let depth = 0;
  for (let i = bodyStart; i < src.length; i++) {
    if (src[i] === "{") depth++;
    else if (src[i] === "}") {
      depth--;
      if (depth === 0) return src.slice(start, i + 1);
    }
  }
  throw new Error("unclosed function " + name);
}

const utilsSrc = fs.readFileSync(path.join(__dirname, "eagle", "workbench-utils.js"), "utf8");
const workbenchSrc = fs.readFileSync(path.join(__dirname, "eagle", "workbench.js"), "utf8");
const combinedHtml = eagleSource();

function createRecentTestEnv(initialQuestions, initialLocalStorage = {}) {
  const storage = new Map(Object.entries(initialLocalStorage));
  const elements = {};
  const makeEl = (id, extra = {}) => {
    const classes = new Set(extra.classes || []);
    return {
      id,
      innerHTML: "",
      innerText: "",
      value: "",
      placeholder: "",
      textContent: "",
      lastElementChild: extra.lastElementChild || null,
      classList: {
        add: (...c) => c.forEach(x => classes.add(x)),
        remove: (...c) => c.forEach(x => classes.delete(x)),
        contains: (c) => classes.has(c),
        toggle: (c, force) => (force === undefined ? (classes.has(c) ? classes.delete(c) : classes.add(c)) : (force ? classes.add(c) : classes.delete(c))),
      },
      ...extra,
    };
  };
  elements.inlineActiveChipsContainer = makeEl("inlineActiveChipsContainer");
  elements.btnClearAllFilters = makeEl("btnClearAllFilters");
  elements.activeFilterStrip = makeEl("activeFilterStrip", { classes: ["hidden"] });
  elements.pillLabelTag = makeEl("pillLabelTag");
  elements.globalSearchInput = makeEl("globalSearchInput");
  elements.dropdownRecentWindow = makeEl("dropdownRecentWindow", { classes: ["hidden"] });
  elements.menuBadgeRecent = makeEl("menuBadgeRecent");
  const treeBadge = { textContent: "" };
  elements["ftree-smart:recent"] = makeEl("ftree-smart:recent", { lastElementChild: treeBadge });

  const calls = { applyFilters: 0, serverSearch: [], ensureRecent: [], renderFolderTree: 0 };

  const ctx = {
    Map, Set, Date, Math, Array, Object, Number, String, Boolean, JSON, RegExp, URLSearchParams,
    localStorage: {
      getItem: (k) => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => storage.set(k, String(v)),
      removeItem: (k) => storage.delete(k),
    },
    document: {
      getElementById: (id) => elements[id] || null,
      querySelectorAll: () => [],
    },
    window: { location: { href: "http://127.0.0.1:8000/library" } },
    questionsData: initialQuestions.slice(),
    papersData: [],
    tagCatalogue: [{ id: "tag-unknown", name: "不会", kind: "knowledge" }],
    favoritesSet: new Set(),
    usageBatchesCache: [],
    folderNodeRegistry: new Map([["smart:recent", { id: "smart:recent", type: "smart", smartKey: "recent", label: "最近浏览" }]]),
    folderTreeState: { activeId: "all", expanded: new Set() },
    filterState: {
      keyword: "",
      paperId: "",
      paperName: "",
      chapter: "",
      smartFilter: "",
      recentWindow: "",
      recentOnlyOneNote: false,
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
      folderType: "all",
      folderPaperIds: [],
      folderTagIds: [],
      userFolderId: "",
      folderSections: [],
      datePreset: "",
      dateFrom: "",
      dateTo: "",
      excludeUsedMode: "",
    },
    serverSearchActive: false,
    serverSearchItems: [],
    libraryOnDemandMode: false,
    libraryBackgroundPending: false,
    libraryTotalCount: initialQuestions.length,
    randomShuffleSeed: 1,
    EAGLE_RECENT_KEY: "eagle_recent_questions_v1",
    EAGLE_RECENT_MAX: 2000,
    FILTER_TYPE_OPTIONS: [],
    escapeHtml: (s) => String(s || "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"),
    shortFilterLabel: (s) => String(s || ""),
    folderCoversPaperChip: () => false,
    folderMatchesQuestionForSpec: () => true,
    resolveDateFilterRange: () => null,
    questionPublishedMs: () => 0,
    hasQuestionOneNote: (q) => Boolean(q && q.onenote && (q.onenote.page_id || q.onenote.url)),
    getQuestionShortId: (q) => q.shortId || "",
    getQuestionAnnotation: (id) => (ctx._annotations && ctx._annotations[id]) || { name: "", note: "", url: "" },
    readUserFolders: () => [],
    readUserFoldersCached: () => [],
    readDocFolderOverrides: () => ({}),
    readDocFolderOverridesCached: () => ({}),
    collectDocFolderQuestionIds: () => new Set(),
    collectUserFolderQuestionIds: () => new Set(),
    renderFilterChip: (_k, label) => `<span>${label}</span>`,
    renderFilterGroupHead: (label) => `<span>${label}</span>`,
    renderFilterGroupChips: (_k, chips) => chips.join(""),
    filterTagName: (id) => (id === "tag-unknown" ? "不会" : id),
    tagAgePresetLabel: (p) => p,
    getHeartIconSvg: () => "<svg/>",
    updateFilterPillBadges: () => {},
    updateFavoritesBadge: () => {},
    syncExcludeUsedSelectUi: () => {},
    syncFilterDropdownStates: () => {},
    syncFolderTreeActiveHighlight: () => true,
    renderFolderTree: () => { calls.renderFolderTree += 1; },
    applyFilters: () => { calls.applyFilters += 1; },
    ensureRecentViewedLoaded: (win) => { calls.ensureRecent.push(win); },
    runServerLibrarySearch: (kw) => { calls.serverSearch.push(kw); },
    readCustomSmartFolders: () => ctx._customFolders || [],
    _customFolders: [],
    _annotations: {},
    _elements: elements,
    _calls: calls,
  };

  vm.createContext(ctx);

  // Load recent-window constants & functions from workbench-utils.js
  const utilsStart = utilsSrc.indexOf("const EAGLE_RECENT_WINDOW_KEY");
  const utilsEnd = utilsSrc.indexOf("function isEditableKeyTarget");
  assert.ok(utilsStart > 0 && utilsEnd > utilsStart);
  vm.runInContext(utilsSrc.slice(utilsStart, utilsEnd), ctx);

  // Load targeted functions from workbench.js
  const fns = [
    "readRecentQuestions",
    "writeRecentQuestions",
    "updateRecentViewBadges",
    "buildServerLibraryFilterParams",
    "hasClientOnlyLibraryFilters",
    "questionMatchesKeyword",
    "questionMatchesFilterSpec",
    "buildFilterMembershipCache",
    "sortQuestionsForSpec",
    "computeFilteredQuestions",
    "clearSmartFilter",
    "setRecentWindow",
    "toggleRecentOnlyOneNote",
    "toggleRecentWindowMenu",
    "syncSearchInputScopeHint",
    "snapshotCurrentFilter",
    "describeCurrentFilter",
    "applyCustomSmartFolder",
    "hasActiveLibraryFilters",
    "renderInlineActiveChips",
  ];
  for (const fn of fns) {
    vm.runInContext(extractFunction(workbenchSrc, fn), ctx);
  }
  return ctx;
}

test("最近浏览按 7/30/60 天与翻旧账时间窗过滤，不再受 30 条上限截断", () => {
  const now = Date.now();
  const day = 86400000;
  const qs = [];
  // 构造 45 道已浏览题，覆盖近 5 天、近 25 天、45 天前、80 天前
  for (let i = 1; i <= 45; i++) {
    const ageDays = i <= 10 ? 5 : (i <= 25 ? 25 : (i <= 38 ? 45 : 80));
    qs.push({
      id: `q-${i}`,
      questionNumber: i,
      rawStem: i % 5 === 0 ? `第 ${i} 题 不会` : `第 ${i} 题 常规`,
      tags: i % 5 === 0 ? [{ id: "tag-unknown", name: "不会" }] : [],
      lastViewedAt: new Date(now - ageDays * day).toISOString(),
      lastViewedMs: now - ageDays * day,
      viewCount: 1,
    });
  }
  // 再加一道从未浏览但带「不会」的题
  qs.push({
    id: "q-never",
    questionNumber: 99,
    rawStem: "从未浏览但不会的题",
    tags: [{ id: "tag-unknown", name: "不会" }],
    lastViewedAt: "",
    lastViewedMs: 0,
    viewCount: 0,
  });

  const ctx = createRecentTestEnv(qs);
  assert.equal(ctx.countRecentViewedQuestions("7d"), 10);
  assert.equal(ctx.countRecentViewedQuestions("30d"), 25);
  assert.equal(ctx.countRecentViewedQuestions("60d"), 38);
  assert.equal(ctx.countRecentViewedQuestions("any"), 45, "全部浏览记录必须突破 30 条旧上限");
  assert.equal(ctx.countRecentViewedQuestions("older_30d"), 20);
  assert.equal(ctx.countRecentViewedQuestions("older_60d"), 7);

  // 近 30 天浏览 + 搜索「不会」交集：q-5, q-10, q-15, q-20, q-25（共 5 道）
  ctx.filterState.smartFilter = "recent";
  ctx.filterState.recentWindow = "30d";
  ctx.filterState.keyword = "不会";
  // 新逻辑：关键词命中由服务端全库搜索给出，再叠加时间窗/收藏等客户端筛选。
  ctx.serverSearchActive = true;
  ctx.serverSearchItems = qs.filter(q => String(q.rawStem || '').includes('不会'));
  const hit30 = ctx.computeFilteredQuestions();
  assert.equal(hit30.length, 5);
  assert.ok(hit30[0].lastViewedMs >= hit30[hit30.length - 1].lastViewedMs, "近 N 天应按最近浏览倒序");

  // 扩大到近 60 天：新增 q-30, q-35（共 7 道）
  ctx.setRecentWindow("60d");
  const hit60 = ctx.computeFilteredQuestions();
  assert.equal(hit60.length, 7);
  assert.equal(ctx.localStorage.getItem("eagle_recent_window_v1"), "60d");

  // 翻旧账（超过 30 天未看 + 不会）：q-30, q-35, q-40, q-45（共 4 道），且越久没看的排越前
  ctx.setRecentWindow("older_30d");
  const hitOlder = ctx.computeFilteredQuestions();
  assert.equal(hitOlder.length, 4);
  assert.ok(hitOlder[0].lastViewedMs <= hitOlder[hitOlder.length - 1].lastViewedMs, "翻旧账应按最久未看升序");
});

test("芯片顺序「范围在前、搜索在后」，点 × 只移除最近浏览而保留「不会」搜索", () => {
  const now = Date.now();
  const day = 86400000;
  const qs = [
    { id: "q-1", questionNumber: 1, rawStem: "不会的导数题", tags: [], lastViewedMs: now - 5 * day },
    { id: "q-2", questionNumber: 2, rawStem: "不会的数列题", tags: [], lastViewedMs: now - 45 * day },
    { id: "q-3", questionNumber: 3, rawStem: "不会的立体几何", tags: [], lastViewedMs: 0 },
  ];
  const ctx = createRecentTestEnv(qs);
  ctx.filterState.smartFilter = "recent";
  ctx.filterState.recentWindow = "30d";
  ctx.filterState.keyword = "不会";
  ctx.folderTreeState.activeId = "smart:recent";
  ctx.serverSearchActive = true;
  ctx.serverSearchItems = qs.slice();

  ctx.renderInlineActiveChips();
  const chipsHtml = ctx._elements.inlineActiveChipsContainer.innerHTML;
  const recentIdx = chipsHtml.indexOf("最近浏览 · 近 30 天");
  const keywordIdx = chipsHtml.indexOf("搜索「不会」");
  assert.ok(recentIdx >= 0, "芯片必须显示当前浏览时间窗口");
  assert.ok(keywordIdx > recentIdx, "「最近浏览」作用域芯片必须排在「搜索「不会」」前面");
  assert.match(chipsHtml, /id="pillBtnRecentWindow"/);
  assert.match(chipsHtml, /onclick="clearSmartFilter\(\)"/);
  assert.equal(ctx._elements.globalSearchInput.placeholder, "在「最近浏览 · 近30天」中搜索…");

  // 打开时间窗浮层：能看到各时间窗内命中「不会」的实时题数 + 改在全库查找入口
  ctx.toggleRecentWindowMenu();
  const menuHtml = ctx._elements.dropdownRecentWindow.innerHTML;
  assert.equal(ctx._elements.dropdownRecentWindow.classList.contains("hidden"), false);
  assert.match(menuHtml, /近 30 天[\s\S]*?1 题/);
  assert.match(menuHtml, /近 60 天[\s\S]*?2 题/);
  assert.match(menuHtml, /改在全部题库中查找[\s\S]*?3 题/);

  // 点 × 调 clearSmartFilter()：只移除最近浏览，保留搜索「不会」
  ctx.clearSmartFilter();
  assert.equal(ctx.filterState.smartFilter, "");
  assert.equal(ctx.filterState.recentWindow, "");
  assert.equal(ctx.filterState.keyword, "不会");
  assert.equal(ctx.computeFilteredQuestions().length, 3);
});

test("自定义智能文件夹完整保存并恢复 recentWindow，且服务端筛选携带 viewed 参数", () => {
  const ctx = createRecentTestEnv([]);
  ctx.filterState.smartFilter = "recent";
  ctx.filterState.recentWindow = "60d";
  ctx.filterState.keyword = "不会";

  assert.equal(ctx.describeCurrentFilter(), "近 60 天浏览 · 不会");
  const snap = ctx.snapshotCurrentFilter();
  assert.equal(snap.smartFilter, "recent");
  assert.equal(snap.recentWindow, "60d");
  assert.equal(snap.keyword, "不会");

  // 服务端搜索参数必须带上 viewed=60d，且不被误判为纯前端过滤
  const params = ctx.buildServerLibraryFilterParams("不会");
  assert.equal(params.get("q"), "不会");
  assert.equal(params.get("viewed"), "60d");
  assert.equal(ctx.hasClientOnlyLibraryFilters(ctx.filterState), false);

  // 恢复自定义智能文件夹
  ctx._customFolders = [{ id: "csf_60d", name: "近 60 天不会", filter: snap }];
  ctx.filterState.smartFilter = "";
  ctx.filterState.recentWindow = "";
  ctx.filterState.keyword = "";
  ctx.applyCustomSmartFolder("csf_60d");
  assert.equal(ctx.filterState.smartFilter, "recent");
  assert.equal(ctx.filterState.recentWindow, "60d");
  assert.equal(ctx.filterState.keyword, "不会");
  assert.equal(ctx._elements.globalSearchInput.value, "不会");
});

test("空状态区分「真没看过」与「时间窗/搜索交集为空」，提供扩大时间窗和全库搜索出口", () => {
  assert.match(combinedHtml, /扩大到近 60 天/);
  assert.match(combinedHtml, /改在全部题库中查找/);
  assert.match(combinedHtml, /\/api\/library\/\$\{encodeURIComponent\(id\)\}\/view/);
  assert.match(combinedHtml, /\/api\/library\/views\/sync/);
});

test("最近浏览叠加开关「最近在 OneNote 做题」：按 OneNote 活动时间过滤排序，并保留时间窗切换与芯片/智能夹状态", () => {
  const now = Date.now();
  const day = 86400000;
  const qs = [
    {
      id: "q-prac-3d",
      questionNumber: 1,
      rawStem: "导数连续练习题",
      lastViewedMs: 0,
      onenote: {
        page_id: "p-prac",
        kind: "practice",
        practices: [{ page_id: "p-prac", created_at: new Date(now - 3 * day).toISOString() }],
      },
    },
    {
      id: "q-open-1d",
      questionNumber: 2,
      rawStem: "导数单题重做笔记",
      lastViewedMs: now - 1 * day,
      onenote: {
        page_id: "p-open",
        updated_at: new Date(now - 40 * day).toISOString(),
        last_opened_at: new Date(now - 1 * day).toISOString(),
        last_active_at: new Date(now - 1 * day).toISOString(),
      },
    },
    {
      id: "q-stale-50d",
      questionNumber: 3,
      rawStem: "导数五十天前笔记但今天仅在题库卡片停留",
      lastViewedMs: now - 3600 * 1000,
      onenote: {
        page_id: "p-stale",
        updated_at: new Date(now - 50 * day).toISOString(),
      },
    },
    {
      id: "q-legacy",
      questionNumber: 4,
      rawStem: "早期无时间戳笔记",
      lastViewedMs: 0,
      onenote: { page_id: "p-legacy", url: "onenote:legacy" },
    },
    {
      id: "q-plain-1d",
      questionNumber: 5,
      rawStem: "普通浏览导数题（无 OneNote）",
      lastViewedMs: now - 1 * day,
    },
  ];

  const ctx = createRecentTestEnv(qs);
  ctx.filterState.smartFilter = "recent";
  ctx.filterState.recentWindow = "30d";
  ctx.folderTreeState.activeId = "smart:recent";

  // 1) 未开叠加开关：命中近 30 天内浏览过的 q-open-1d, q-stale-50d, q-plain-1d
  assert.equal(ctx.computeFilteredQuestions().length, 3);

  // 打开下拉菜单可见「叠加筛选 → 最近在 OneNote 做题」且预估当前时间窗命中 2 题
  ctx.toggleRecentWindowMenu();
  const menuBefore = ctx._elements.dropdownRecentWindow.innerHTML;
  assert.match(menuBefore, /id="btnRecentOnlyOneNote"/);
  assert.match(menuBefore, /最近在 OneNote 做题[\s\S]*?2 题/);

  // 2) 点叠加开关（保持菜单打开）：保留近 30 天窗口，仅命中最近在 OneNote 处理过的 q-open-1d 和 q-prac-3d，按 OneNote 活动时间倒序
  ctx.toggleRecentOnlyOneNote(null, { keepMenuOpen: true });
  assert.equal(ctx.filterState.recentOnlyOneNote, true);
  assert.equal(ctx.filterState.recentWindow, "30d");
  assert.equal(ctx._elements.dropdownRecentWindow.classList.contains("hidden"), false);
  const hit30OneNote = ctx.computeFilteredQuestions();
  assert.deepEqual(hit30OneNote.map(q => q.id), ["q-open-1d", "q-prac-3d"]);
  assert.equal(ctx._elements.menuBadgeRecent.innerText, "2");

  // 下拉菜单内的时间窗数字同步切为 OneNote 口径（近 60 天=3题，超过 30 天未看=1题）
  const menuAfter = ctx._elements.dropdownRecentWindow.innerHTML;
  assert.match(menuAfter, /aria-checked="true"/);
  assert.match(menuAfter, /近 60 天[\s\S]*?3 题/);
  assert.match(menuAfter, /超过 30 天未看[\s\S]*?1 题/);

  // 3) 芯片条与搜索框占位符体现叠加状态，且点单个 × 仅关闭 OneNote 叠加
  ctx.filterState.keyword = "导数";
  ctx.renderInlineActiveChips();
  const chipsHtml = ctx._elements.inlineActiveChipsContainer.innerHTML;
  assert.match(chipsHtml, /最近浏览 · 近 30 天/);
  assert.match(chipsHtml, /仅 OneNote 做题/);
  assert.ok(chipsHtml.indexOf("仅 OneNote 做题") < chipsHtml.indexOf("搜索「导数」"));
  assert.equal(ctx._elements.globalSearchInput.placeholder, "在「最近浏览 · 近30天 · OneNote」中搜索…");

  // 服务端搜索参数携带 viewed + viewed_source=onenote，不误判为纯前端过滤
  const srvParams = ctx.buildServerLibraryFilterParams("导数");
  assert.equal(srvParams.get("viewed"), "30d");
  assert.equal(srvParams.get("viewed_source"), "onenote");
  assert.equal(ctx.hasClientOnlyLibraryFilters(ctx.filterState), false);

  // 保存/恢复智能文件夹保留 recentOnlyOneNote
  const snap = ctx.snapshotCurrentFilter();
  assert.equal(snap.recentOnlyOneNote, true);
  assert.match(ctx.describeCurrentFilter(), /OneNote/);
  ctx._customFolders = [{ id: "csf_on", name: "近30天OneNote", filter: snap }];

  // 4) 切时间窗到「超过 30 天未看」时保留叠加开关，命中 q-stale-50d；切到「全部记录」包含无时间戳旧关联
  ctx.filterState.keyword = "";
  ctx.setRecentWindow("older_30d");
  assert.equal(ctx.filterState.recentOnlyOneNote, true);
  assert.deepEqual(ctx.computeFilteredQuestions().map(q => q.id), ["q-stale-50d"]);

  ctx.setRecentWindow("any");
  assert.deepEqual(ctx.computeFilteredQuestions().map(q => q.id), ["q-open-1d", "q-prac-3d", "q-stale-50d", "q-legacy"]);

  // 点「仅 OneNote 做题 ×」只关掉叠加，仍停留在最近浏览
  ctx.toggleRecentOnlyOneNote();
  assert.equal(ctx.filterState.recentOnlyOneNote, false);
  assert.equal(ctx.filterState.smartFilter, "recent");

  // 恢复自定义智能文件夹会重新开启叠加开关，clearSmartFilter 会一并清零
  ctx.applyCustomSmartFolder("csf_on");
  assert.equal(ctx.filterState.recentOnlyOneNote, true);
  assert.equal(ctx.filterState.recentWindow, "30d");
  ctx.clearSmartFilter();
  assert.equal(ctx.filterState.recentOnlyOneNote, false);
  assert.equal(ctx.filterState.smartFilter, "");
});

test("批量 OneNote 连续练习同步写入最近浏览，OneNote 空状态提示与回退按钮就绪", () => {
  assert.match(combinedHtml, /recordRecentQuestionsBatch\(practicedIds\)/);
  assert.match(combinedHtml, /还没有在 OneNote 做过题/);
  assert.match(combinedHtml, /关闭「只看 OneNote」/);
});
