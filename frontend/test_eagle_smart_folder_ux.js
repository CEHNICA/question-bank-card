"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const { eagleSource, functionSource } = require("./test_eagle_source");

const src = eagleSource();

function makeEl(id) {
  const classes = new Set();
  const attrs = {};
  return {
    id,
    value: "",
    innerHTML: "",
    innerText: "",
    textContent: "",
    className: "",
    options: [],
    attrs,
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
    setAttribute(k, v) { attrs[k] = String(v); },
    getAttribute(k) { return attrs[k]; },
    removeAttribute(k) { delete attrs[k]; },
    appendChild(opt) { this.options.push(opt); },
    focus() {},
  };
}

function createUxEnv() {
  const ids = [
    "smartFolderModal",
    "smartFolderModalTitle",
    "smartFolderModalSubtitle",
    "smartFolderSubmitBtn",
    "smartFolderParentHint",
    "smartFolderImportRow",
    "smartFolderImportCurrentBtn",
    "smartFolderPresetList",
    "smartFolderNameInput",
    "sfmTagLogicAnd",
    "sfmTagLogicOr",
    "sfmSelectedTagsBar",
    "sfmTagSearchInput",
    "sfmTagPickerList",
    "sfmKeywordInput",
    "sfmTypeOptions",
    "sfmStarOptions",
    "sfmStatusOptions",
    "sfmSpecialScopeSelect",
    "sfmExcludeUsedSelect",
    "sfmSortSelect",
    "sfmExtraScopeBar",
    "smartFolderModalError",
    "sfmLiveCountBadge",
    "sfmResetDraftBtn",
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
  const store = new Map();
  const toasts = [];
  const fetchCalls = [];
  const folderNodeRegistry = new Map([["all", { id: "all", type: "all", label: "全部题库", children: [] }]]);
  const folderParentRegistry = new Map();
  const expanded = new Set(["section:custom"]);
  const favoritesSet = new Set(["q-3"]);

  const tagCatalogue = [
    { id: "tag-buhui", name: "不会", kind: "custom", active: true, child_ids: [] },
    { id: "tag-deriv", name: "导数", kind: "knowledge", active: true, child_ids: [] },
    { id: "tag-mastered", name: "已掌握", kind: "custom", active: true, child_ids: [] },
  ];

  const questionsData = [
    {
      id: "q-1",
      documentId: "p-1",
      questionTypeCode: "free_response",
      difficultyStars: 5,
      hasAnswer: true,
      hasAnalysis: false,
      hasOneNote: false,
      isSourceImage: false,
      tagRevision: 1,
      content: "求函数的极值",
      tags: [{ id: "tag-buhui", name: "不会", kind: "custom" }],
    },
    {
      id: "q-2",
      documentId: "p-1",
      questionTypeCode: "single_choice",
      difficultyStars: 4,
      hasAnswer: true,
      hasAnalysis: true,
      hasOneNote: true,
      isSourceImage: false,
      tagRevision: 2,
      content: "导数单调性判断",
      tags: [
        { id: "tag-buhui", name: "不会", kind: "custom" },
        { id: "tag-deriv", name: "导数", kind: "knowledge" },
      ],
    },
    {
      id: "q-3",
      documentId: "p-2",
      questionTypeCode: "fill_blank",
      difficultyStars: 2,
      hasAnswer: false,
      hasAnalysis: false,
      hasOneNote: false,
      isSourceImage: true,
      tagRevision: 3,
      content: "向量计算",
      tags: [{ id: "tag-mastered", name: "已掌握", kind: "custom" }],
    },
  ];

  const papersData = [
    { id: "p-1", name: "模拟卷一", published: 2, materialType: "exam" },
    { id: "p-2", name: "模拟卷二", published: 1, materialType: "exam" },
  ];

  const filterState = {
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
    missingAnswer: false,
    hasAnalysis: false,
    missingAnalysis: false,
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
  };

  let customFolders = [];
  let userFolders = [{ id: "uf-1", name: "期中冲刺", parentId: null, questionIds: [] }];
  let folderOrganizeUndoStack = [];
  let folderOrganizeRedoStack = [];
  let _suppressFolderUndoCapture = false;
  let _suppressFoldersSync = false;
  let folderSortModes = {};
  let currentPaperSort = "time_desc";
  let libraryTotalCount = 3;
  let libraryBackgroundPending = false;
  let libraryOnDemandMode = false;
  let folderNodeLoading = false;
  let folderNodeLoadingToken = 0;

  const ctx = {
    console,
    Date,
    Math,
    JSON,
    Set,
    Map,
    Array,
    Object,
    String,
    Number,
    Boolean,
    RegExp,
    URLSearchParams,
    encodeURIComponent,
    setTimeout: (fn) => { fn(); return 0; },
    clearTimeout: () => {},
    API_BASE: "http://127.0.0.1:8000",
    MAX_FOLDER_DEPTH: 5,
    FOLDER_UNDO_LIMIT: 20,
    CUSTOM_SMART_FOLDERS_STORAGE_KEY: "custom_smart_folders_v1",
    FOLDER_SORT_MODES_STORAGE_KEY: "folder_sort_modes_v1",
    VALID_FOLDER_SORT_MODES: new Set(["time_desc"]),
    SORT_MODE_OPTIONS: [
      { mode: "number", label: "题号升序" },
      { mode: "difficulty", label: "评分由高到低" },
      { mode: "published_desc", label: "最新添加" },
      { mode: "viewed_desc", label: "最近查看" },
    ],
    FILTER_TYPE_OPTIONS: [
      { code: "single_choice", label: "单选题" },
      { code: "multiple_choice", label: "多选题" },
      { code: "fill_blank", label: "填空题" },
      { code: "true_false", label: "判断题" },
      { code: "free_response", label: "解答题" },
      { code: "unknown", label: "题型未定" },
    ],
    FILTER_CHIP_STYLE: {
      tag: "bg-emerald-50",
      tagx: "bg-rose-50",
      type: "bg-sky-50",
      star: "bg-amber-50",
      status: "bg-teal-50",
    },
    expandedFilterGroups: new Set(),
    tagCatalogue,
    tagGroupsData: [],
    questionsData,
    papersData,
    favoritesSet,
    usageBatchesCache: [],
    filterState,
    folderNodeRegistry,
    folderParentRegistry,
    folderTreeState: { activeId: "all", expanded, selectedIds: new Set() },
    get folderOrganizeUndoStack() { return folderOrganizeUndoStack; },
    set folderOrganizeUndoStack(v) { folderOrganizeUndoStack = v; },
    get folderOrganizeRedoStack() { return folderOrganizeRedoStack; },
    set folderOrganizeRedoStack(v) { folderOrganizeRedoStack = v; },
    get _suppressFolderUndoCapture() { return _suppressFolderUndoCapture; },
    set _suppressFolderUndoCapture(v) { _suppressFolderUndoCapture = v; },
    get _suppressFoldersSync() { return _suppressFoldersSync; },
    set _suppressFoldersSync(v) { _suppressFoldersSync = v; },
    get folderSortModes() { return folderSortModes; },
    set folderSortModes(v) { folderSortModes = v; },
    get currentPaperSort() { return currentPaperSort; },
    set currentPaperSort(v) { currentPaperSort = v; },
    get libraryTotalCount() { return libraryTotalCount; },
    set libraryTotalCount(v) { libraryTotalCount = v; },
    get libraryBackgroundPending() { return libraryBackgroundPending; },
    set libraryBackgroundPending(v) { libraryBackgroundPending = v; },
    get libraryOnDemandMode() { return libraryOnDemandMode; },
    set libraryOnDemandMode(v) { libraryOnDemandMode = v; },
    get folderNodeLoading() { return folderNodeLoading; },
    set folderNodeLoading(v) { folderNodeLoading = v; },
    get folderNodeLoadingToken() { return folderNodeLoadingToken; },
    set folderNodeLoadingToken(v) { folderNodeLoadingToken = v; },
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => { store.set(k, String(v)); },
    },
    window: { location: { href: "http://127.0.0.1:8000/eagle/" }, __syncEagleSearchClearUI: () => {} },
    document: {
      getElementById: (id) => elements.get(id) || null,
      createElement: (tag) => makeEl(tag),
      querySelectorAll: () => [],
    },
    escapeHtml: (s) => String(s || "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" }[c])),
    escapeInlineJsArg: (s) => String(s || "").replace(/\\/g, "\\\\").replace(/'/g, "\\'"),
    shortFilterLabel: (s) => String(s || ""),
    filterTagName: (id) => (tagCatalogue.find(t => t.id === id)?.name || id),
    hideEagleContextMenu: () => {},
    showToast: (msg, level) => { toasts.push({ msg, level: level || "info" }); },
    readCustomSmartFolders: () => customFolders.map(x => ({ ...x, filter: JSON.parse(JSON.stringify(x.filter || {})) })),
    writeCustomSmartFolders: (list) => { customFolders = JSON.parse(JSON.stringify(list || [])); },
    readUserFolders: () => userFolders.map(x => ({ ...x, questionIds: (x.questionIds || []).slice() })),
    writeUserFolders: (list) => { userFolders = JSON.parse(JSON.stringify(list || [])); },
    writeExpandedFolderNodes: () => {},
    canPlaceFolderUnderParent: () => true,
    nextSiblingSortOrder: (list) => (list.length + 1),
    cloneFolderJson: (x) => JSON.parse(JSON.stringify(x)),
    snapshotFolderWorkspace: () => ({
      user_folders: JSON.parse(JSON.stringify(userFolders)),
      smart_folders: JSON.parse(JSON.stringify(customFolders)),
      doc_overrides: {},
      doc_placements: {},
      custom_tree_docs: [],
      sort_modes: {},
      paper_sort_mode: "time_desc",
      trash: { folders: [], smartFolders: [], questions: [] },
    }),
    recentWindowLabel: (w) => ({ "7d": "近 7 天", "30d": "近 30 天", older_30d: "超过 30 天未看", older_60d: "超过 60 天未看" }[w] || w),
    resolveRecentWindowKey: (w) => w || "30d",
    sortModeMeta: (m) => ({ number: { label: "题号升序" }, difficulty: { label: "评分由高到低" }, published_desc: { label: "最新添加" }, viewed_desc: { label: "最近查看" } }[m] || { label: m }),
    tagAgePresetLabel: (k) => k,
    hasQuestionOneNote: (q) => Boolean(q && q.hasOneNote),
    folderMatchesQuestionForSpec: () => true,
    questionMatchesKeyword: (q, kw) => String(q.content || "").includes(kw),
    resolveDateFilterRange: () => null,
    collectUserFolderQuestionIds: (fid) => {
      const uf = userFolders.find(x => String(x.id) === String(fid));
      return new Set(uf && Array.isArray(uf.questionIds) ? uf.questionIds.map(String) : []);
    },
    questionMatchesTagAgePreset: () => true,
    questionPublishedMs: () => 0,
    syncExcludeUsedSelectUi: () => {},
    syncFilterDropdownStates: () => {},
    renderTagFilterDropdownList: () => {},
    syncSearchInputScopeHint: () => {},
    syncFolderTreeActiveHighlight: () => false,
    updateFavoritesBadge: () => {},
    refreshFavoriteCounts: () => {},
    renderRightInspector: () => {},
    sortAndRenderPapers: () => {},
    pulseFolderDropReceive: () => {},
    applyFilters: () => {},
    resetServerLibrarySearchState: () => {},
    makeRequestId: () => "req-test",
    reloadTagCatalogue: async () => {},
    upsertLibraryItemsById: (items) => {
      items.forEach(item => {
        if (!questionsData.some(x => x.id === item.id)) questionsData.push(item);
      });
    },
    convertLibraryListItem: (it) => ({
      id: it.id,
      documentId: it.document_id || "p-9",
      questionTypeCode: it.question_type || "free_response",
      difficultyStars: 3,
      hasAnswer: false,
      hasAnalysis: false,
      hasOneNote: false,
      isSourceImage: false,
      tagRevision: 0,
      content: it.stem || "",
      tags: [],
    }),
    addQuestionsToUserFolder: (qids, fid) => {
      const target = userFolders.find(f => f.id === fid);
      if (target) qids.forEach(id => { if (!target.questionIds.includes(id)) target.questionIds.push(id); });
    },
    fetch: async (url, init) => {
      fetchCalls.push({ url, init });
      if (String(url).includes("/api/library/tags/assignments/batch")) {
        const body = JSON.parse(init.body);
        const byPub = {};
        body.publication_ids.forEach(pid => {
          const added = body.add.map(tid => {
            const meta = tagCatalogue.find(t => t.id === tid);
            return { tag: { id: meta.id, name: meta.name, kind: meta.kind, color: "" }, source: "human", needs_review: false };
          });
          byPub[pid] = added;
        });
        return {
          ok: true,
          json: async () => ({
            operation_id: "op-1",
            revisions: Object.fromEntries(body.publication_ids.map(pid => [pid, 9])),
            assignments_by_publication: byPub,
          }),
        };
      }
      if (String(url).includes("has_analysis=no")) {
        return {
          ok: true,
          json: async () => ({
            items: [{ id: "q-remote-1", document_id: "p-9", question_type: "free_response", stem: "补拉的缺解析题" }],
          }),
        };
      }
      return { ok: true, json: async () => ({ items: [] }) };
    },
    recordTagUndo: () => {},
  };

  vm.createContext(ctx);
  const fns = [
    "createDefaultSmartFolderFilter",
    "normalizeSmartFolderFilter",
    "hasMeaningfulSmartFolderRules",
    "lookupSmartFolderTagName",
    "summarizeSmartFolderFilter",
    "setSmartFolderModalError",
    "countSmartFolderDraftMatches",
    "updateSmartFolderModalPreview",
    "markSmartFolderDraftDirty",
    "renderSmartFolderModalPresets",
    "renderSmartFolderModalTags",
    "renderSmartFolderModalPillsAndSelects",
    "syncSmartFolderModalUi",
    "applySmartFolderPreset",
    "importCurrentFiltersIntoSmartFolderModal",
    "handleSmartFolderModalNameInput",
    "handleSmartFolderModalTagSearch",
    "handleSmartFolderModalKeywordInput",
    "setSmartFolderModalTagLogic",
    "toggleSmartFolderModalIncludeTag",
    "toggleSmartFolderModalExcludeTag",
    "toggleSmartFolderModalType",
    "selectSmartFolderModalStar",
    "toggleSmartFolderModalStatus",
    "handleSmartFolderModalSpecialScopeChange",
    "handleSmartFolderModalExcludeUsedChange",
    "handleSmartFolderModalSortChange",
    "clearSmartFolderModalExtraScope",
    "resetSmartFolderModalDraft",
    "closeSmartFolderModal",
    "openSmartFolderModal",
    "submitSmartFolderModal",
    "saveCurrentAsSmartFolder",
    "snapshotCurrentFilter",
    "describeCurrentFilter",
    "clearCustomSmartFolderCriteria",
    "applyCustomSmartFolder",
    "overwriteCustomSmartFolder",
    "beginFolderUndo",
    "commitFolderUndo",
    "restoreFolderWorkspace",
    "questionMatchesFilterSpec",
    "getActiveCustomSmartFilter",
    "countExtraCustomSmartFilters",
    "countContentFilters",
    "updateFilterPillBadges",
    "hasActiveLibraryFilters",
    "renderFilterChip",
    "renderFilterGroupChips",
    "folderCoversPaperChip",
    "renderInlineActiveChips",
    "assignTagToQuestions",
    "inspectSmartFolderQuestionDrop",
    "dropQuestionsIntoCustomSmartFolder",
    "canAcceptFolderDrop",
    "handleFolderDrop",
    "buildFolderNodeFilterSpec",
    "collectFolderNodeDocumentIds",
    "fetchAndUpsertLibrarySlice",
    "buildCustomSmartFolderLibraryQueryParams",
    "ensureFolderNodeQuestionsLoaded",
    "nodeNeedsOnDemandFolderLoad",
    "renderFolderTreeNode",
  ];
  const prelude = `
    const SMART_FOLDER_PRESETS = ${src.match(/const SMART_FOLDER_PRESETS = \[[\s\S]*?\];/)[0].replace("const SMART_FOLDER_PRESETS = ", "")}
    const smartFolderModalState = {
      open: false, mode: 'create', parentId: null, editingId: '',
      activePresetKey: '', nameTouched: false, tagSearch: '',
      confirmEmptyOnce: false, draft: null
    };
    function countQuestionsForFilterSpec(spec) {
      let n = 0;
      for (let i = 0; i < questionsData.length; i += 1) {
        if (questionMatchesFilterSpec(questionsData[i], spec)) n += 1;
      }
      return n;
    }
    function renderFolderTree() {
      const list = readCustomSmartFolders();
      for (const item of list) {
        folderNodeRegistry.set('custom:' + item.id, {
          id: 'custom:' + item.id,
          type: 'custom',
          customId: item.id,
          label: item.name,
          icon: '🔖',
          count: countQuestionsForFilterSpec(item.filter),
          ruleSummary: summarizeSmartFolderFilter(item.filter),
          createdLabel: '创建于 2027-01-01',
          children: [],
        });
      }
    }
    function undoLastFolderOrganizeAction() {
      const entry = folderOrganizeUndoStack.pop();
      if (!entry) return false;
      return restoreFolderWorkspace(entry.before);
    }
  `;
  const code = prelude + "\n" + fns.map(name => functionSource(src, name)).join("\n\n");
  vm.runInContext(code, ctx);
  ctx.smartFolderModalState_reset = () => ctx.openSmartFolderModal({ mode: "create" });

  return { ctx, elements, toasts, fetchCalls, getCustom: () => customFolders, getUsers: () => userFolders, filterState, questionsData };
}

test("1. 规则摘要与空规则判定覆盖 AND/OR 标签、排除标签、缺解析与超过30天未看", () => {
  const { ctx } = createUxEnv();
  assert.equal(ctx.hasMeaningfulSmartFolderRules({ sortBy: "difficulty" }), false);
  assert.equal(ctx.summarizeSmartFolderFilter({}), "未限定条件（匹配全部试题）");

  const summary = ctx.summarizeSmartFolderFilter(
    {
      selectedTagIds: ["tag-buhui", "tag-deriv"],
      excludedTagIds: ["tag-mastered"],
      tagLogic: "or",
      missingAnalysis: true,
      difficultyMinStar: 4,
      smartFilter: "recent",
      recentWindow: "older_30d",
      sortBy: "difficulty",
    },
    { includeSort: true }
  );
  assert.match(summary, /标签任一：不会、导数/);
  assert.match(summary, /排除标签：已掌握/);
  assert.match(summary, /缺解析/);
  assert.match(summary, /4★及以上/);
  assert.match(summary, /超过 30 天未看/);
  assert.match(summary, /按评分由高到低/);
});

test("2. 可视化弹窗支持教学预设、空规则防呆、保存创建与 Ctrl+Z 完整撤销", () => {
  const { ctx, elements, getCustom, filterState } = createUxEnv();

  // 左侧 + 入口优先打开可视化弹窗而非 prompt
  ctx.saveCurrentAsSmartFolder(null);
  assert.equal(elements.get("smartFolderModal").classList.contains("hidden"), false);

  // 空规则首次保存拦截提醒
  elements.get("smartFolderNameInput").value = "空白夹";
  assert.equal(ctx.submitSmartFolderModal(), null);
  assert.equal(elements.get("smartFolderModalError").classList.contains("hidden"), false);
  assert.match(elements.get("smartFolderModalError").textContent, /尚未设置任何筛选规则/);

  // 点击「4星以上」预设：中性命名，不绑死难度语义
  elements.get("smartFolderNameInput").value = "";
  ctx.handleSmartFolderModalNameInput("");
  ctx.applySmartFolderPreset("four_star_plus");
  assert.equal(elements.get("smartFolderNameInput").value, "4星以上");

  // 点击「缺解析待补」预设：自动填条件并实时算出命中 2 题（q-1 与 q-3）
  elements.get("smartFolderNameInput").value = "";
  ctx.handleSmartFolderModalNameInput("");
  ctx.applySmartFolderPreset("missing_analysis");
  assert.equal(elements.get("smartFolderNameInput").value, "缺解析待补");
  assert.equal(elements.get("sfmLiveCountBadge").textContent, "当前命中 2 道题");

  const created = ctx.submitSmartFolderModal();
  assert.ok(created && created.id);
  assert.equal(getCustom().length, 1);
  assert.equal(filterState.missingAnalysis, true);
  assert.equal(filterState.folderType, "custom");

  // 左侧树悬停气泡始终展示规则摘要
  const nodeHtml = ctx.renderFolderTreeNode(ctx.folderNodeRegistry.get("custom:" + created.id), 0, null);
  assert.match(nodeHtml, /data-tip-always="1"/);
  assert.match(nodeHtml, /规则：缺解析/);

  // 临时叠加标签筛选 -> 顶栏出现「更新到当前智能夹」与编辑规则按钮
  filterState.selectedTagIds = ["tag-buhui"];
  ctx.renderInlineActiveChips();
  const chipsHtml = elements.get("inlineActiveChipsContainer").innerHTML;
  assert.match(chipsHtml, /编辑智能文件夹规则/);
  assert.match(chipsHtml, /更新到当前智能夹/);
  assert.match(chipsHtml, /另存为新智能夹/);

  // 一键回写并撤销回旧规则
  ctx.overwriteCustomSmartFolder(created.id);
  assert.deepEqual(Array.from(getCustom()[0].filter.selectedTagIds), ["tag-buhui"]);
  ctx.undoLastFolderOrganizeAction();
  assert.deepEqual(Array.from(getCustom()[0].filter.selectedTagIds), []);
  assert.equal(filterState.selectedTagIds.length, 0);

  // 再撤销一次新建 -> 回退到「全部题库」
  ctx.undoLastFolderOrganizeAction();
  assert.equal(getCustom().length, 0);
  assert.equal(ctx.folderTreeState.activeId, "all");
  assert.equal(filterState.missingAnalysis, false);
});

test("3. 拖拽试题到智能文件夹自动贴多标签 AND、只读/OR 规则给出明确提示", async () => {
  const { ctx, toasts, fetchCalls, getCustom, getUsers } = createUxEnv();

  // 允许把题目拖入 custom 节点
  assert.equal(ctx.canAcceptFolderDrop({ kind: "questions", ids: ["q-3"] }, { type: "custom", customId: "x" }, "into"), true);

  // 创建 AND 多标签智能夹 + 自建文件夹联动
  ctx.writeCustomSmartFolders([
    {
      id: "csf_and",
      name: "不会且导数",
      filter: { selectedTagIds: ["tag-buhui", "tag-deriv"], tagLogic: "and", userFolderId: "uf-1" },
    },
    {
      id: "csf_or",
      name: "不会或导数",
      filter: { selectedTagIds: ["tag-buhui", "tag-deriv"], tagLogic: "or" },
    },
    {
      id: "csf_readonly",
      name: "4星难题",
      filter: { difficultyMinStar: 4 },
    },
  ]);

  const okAnd = await ctx.dropQuestionsIntoCustomSmartFolder(["q-3"], "csf_and", null);
  assert.equal(okAnd, true);
  assert.equal(fetchCalls.length, 1);
  const sentBody = JSON.parse(fetchCalls[0].init.body);
  assert.deepEqual(Array.from(sentBody.add), ["tag-buhui", "tag-deriv"]);
  assert.deepEqual(Array.from(getUsers()[0].questionIds), ["q-3"]);

  // 多标签 OR 与纯星级智能夹不可静默误写
  const okOr = await ctx.dropQuestionsIntoCustomSmartFolder(["q-3"], "csf_or", null);
  assert.equal(okOr, false);
  assert.match(toasts[toasts.length - 1].msg, /任一/);

  const okReadonly = await ctx.dropQuestionsIntoCustomSmartFolder(["q-3"], "csf_readonly", null);
  assert.equal(okReadonly, false);
  assert.match(toasts[toasts.length - 1].msg, /无法通过拖入自动归类/);
  assert.equal(getCustom().length, 3);
});

test("4. 大题库未全量载入时，自定义智能文件夹自动按规则向 /api/library 按需补拉", async () => {
  const { ctx, fetchCalls, questionsData } = createUxEnv();
  ctx.libraryTotalCount = 4000;
  ctx.writeCustomSmartFolders([
    {
      id: "csf_missing",
      name: "缺解析待补",
      filter: { missingAnalysis: true, selectedTagIds: [], excludedTagIds: [], tagLogic: "and" },
    },
  ]);
  const node = { id: "custom:csf_missing", type: "custom", customId: "csf_missing", label: "缺解析待补" };
  const spec = ctx.buildFolderNodeFilterSpec(node);
  assert.equal(spec.missingAnalysis, true);
  assert.equal(ctx.nodeNeedsOnDemandFolderLoad(node, spec), true);

  const ok = await ctx.ensureFolderNodeQuestionsLoaded(node, spec);
  assert.equal(ok, true);
  assert.ok(fetchCalls.some(c => String(c.url).includes("/api/library?has_analysis=no&bulk=1&limit=500&offset=0&slim=1")));
  assert.ok(questionsData.some(q => q.id === "q-remote-1"));
});
