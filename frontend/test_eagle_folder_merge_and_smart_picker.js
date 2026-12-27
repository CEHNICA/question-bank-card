"use strict";
// Eagle 全类型文件夹合并（多选条/多选右键/单选「合并到…」/异步撤销）、
// 放入文件夹弹窗（Eagle 规范 + 纯本机多路智能预测 + 大库默认收起资料夹）与同步防回滚回归测试。
const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const { eagleSource, functionSource } = require("./test_eagle_source");

const source = eagleSource();

function plain(value) {
  return JSON.parse(JSON.stringify(value));
}

function extractFunction(name) {
  const direct = functionSource(source, name);
  if (direct) return direct;
  // 个别函数内单行注释含 `:/` 时，functionRange 会误判正则字面量；回退按 4 空格顶层缩进精确截取
  const markers = [`    async function ${name}(`, `    function ${name}(`];
  for (const marker of markers) {
    const start = source.indexOf(marker);
    if (start < 0) continue;
    const end = source.indexOf("\n    }\n", start);
    if (end >= 0) return source.slice(start, end + 6);
  }
  throw new Error(`未能从源码中提取函数：${name}`);
}

function makeClassList(initial = []) {
  const set = new Set(initial);
  return {
    add(...cls) { cls.forEach((c) => set.add(c)); },
    remove(...cls) { cls.forEach((c) => set.delete(c)); },
    toggle(c, force) {
      if (force === undefined) {
        if (set.has(c)) { set.delete(c); return false; }
        set.add(c);
        return true;
      }
      if (force) set.add(c);
      else set.delete(c);
      return force;
    },
    contains(c) { return set.has(c); },
  };
}

function createMergeAndPickerHarness(initial = {}) {
  const store = new Map();
  const localStorage = {
    getItem(k) { return store.has(k) ? store.get(k) : null; },
    setItem(k, v) { store.set(k, String(v)); },
    removeItem(k) { store.delete(k); },
  };
  if (initial.userFolders) {
    localStorage.setItem("eagle_user_folders_v1", JSON.stringify(initial.userFolders));
  }
  if (initial.docOverrides) {
    localStorage.setItem("eagle_doc_folder_overrides_v1", JSON.stringify(initial.docOverrides));
  }
  if (initial.docPlacements) {
    localStorage.setItem("eagle_doc_placements_v1", JSON.stringify(initial.docPlacements));
  }
  if (initial.smartFolders) {
    localStorage.setItem("eagle_custom_smart_folders", JSON.stringify(initial.smartFolders));
  }
  if (initial.recentTargets) {
    localStorage.setItem("eagle_recent_folder_targets_v1", JSON.stringify(initial.recentTargets));
  }

  const barEl = { id: "folderMultiSelectBar", classList: makeClassList(["hidden"]) };
  const countEl = { id: "folderMultiSelectCount", textContent: "" };
  const mergeBtnEl = { id: "folderMultiSelectMergeBtn", classList: makeClassList(["hidden"]) };
  const menuEl = { id: "eagleContextMenu", innerHTML: "" };
  const pickerModal = { id: "folderPickerModal", classList: makeClassList(["hidden"]) };
  const pickerTitle = { id: "folderPickerTitle", innerText: "" };
  const pickerSub = { id: "folderPickerSubtitle", innerText: "" };
  const pickerNewBtn = { id: "folderPickerNewBtn", classList: makeClassList([]) };
  const pickerSearchInput = { id: "folderPickerSearchInput", value: "" };
  const pickerList = { id: "folderPickerTreeList", innerHTML: "" };

  const apiCalls = [];
  const toasts = [];
  let renderTreeCount = 0;
  let renderInspectorCount = 0;
  let applyFiltersCount = 0;

  const ctx = {
    Map, Set, Array, Object, Number, String, Boolean, Math, Date, JSON, RegExp, Promise,
    localStorage,
    console,
    setTimeout,
    clearTimeout,
    window: {
      prompt: initial.prompt || ((_msg, def) => `${def}_合并`),
      location: { href: "http://127.0.0.1/eagle" },
    },
    document: {
      getElementById(id) {
        if (id === "folderMultiSelectBar") return barEl;
        if (id === "folderMultiSelectCount") return countEl;
        if (id === "folderMultiSelectMergeBtn") return mergeBtnEl;
        if (id === "eagleContextMenu") return menuEl;
        if (id === "folderPickerModal") return pickerModal;
        if (id === "folderPickerTitle") return pickerTitle;
        if (id === "folderPickerSubtitle") return pickerSub;
        if (id === "folderPickerNewBtn") return pickerNewBtn;
        if (id === "folderPickerSearchInput") return pickerSearchInput;
        if (id === "folderPickerTreeList") return pickerList;
        return null;
      },
    },
    API_BASE: "",
    USER_FOLDERS_STORAGE_KEY: "eagle_user_folders_v1",
    EAGLE_DOC_FOLDER_OVERRIDES_KEY: "eagle_doc_folder_overrides_v1",
    EAGLE_DOC_PLACEMENTS_KEY: "eagle_doc_placements_v1",
    EAGLE_CUSTOM_TREE_DOCS_KEY: "eagle_custom_tree_docs_v1",
    CUSTOM_SMART_FOLDERS_STORAGE_KEY: "eagle_custom_smart_folders",
    EAGLE_LAST_FOLDER_KEY: "eagle_last_used_folder_v1",
    FOLDER_SORT_MODES_STORAGE_KEY: "folder_sort_modes_v1",
    VALID_FOLDER_SORT_MODES: new Set(["time_desc", "time_asc", "name", "count_desc", "manual"]),
    MAX_FOLDER_DEPTH: 8,
    currentPaperSort: "time_desc",
    folderSortModes: {},
    _suppressFoldersSync: false,
    papersData: initial.papersData || [],
    questionsData: initial.questionsData || [],
    tagCatalogue: initial.tagCatalogue || [],
    favoritesSet: new Set(),
    folderTreeState: {
      activeId: initial.activeId || "all",
      expanded: new Set(["section:folders", "group:papers", "group:books"]),
      selectedIds: new Set(initial.selectedIds || []),
      selectionAnchorId: "",
      search: "",
    },
    folderNodeRegistry: new Map(initial.nodeEntries || []),
    folderParentRegistry: new Map(),
    filterState: {
      keyword: "",
      paperId: "",
      paperName: "",
      userFolderId: initial.activeUserFolderId || "",
      folderType: "all",
      folderPaperIds: [],
      folderTagIds: [],
      folderSections: [],
      smartFilter: "",
    },
    escapeHtml(v) {
      return String(v == null ? "" : v)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");
    },
    escapeInlineJsArg(v) {
      return String(v || "").replace(/\\/g, "\\\\").replace(/'/g, "\\'");
    },
    hideEagleContextMenu() {},
    positionEagleContextMenu() {},
    resolveContextSortTargetId: () => null,
    treeSortMenuBlock: () => "",
    treeExpandCollapseLabels: () => ({ expand: "展开", collapse: "收起" }),
    isCustomTreeDoc: () => false,
    isEaglePluginEnabled: () => true,
    sortAndRenderPapers() {},
    writeExpandedFolderNodes() {},
    expandFolderAncestors() {},
    scheduleFoldersSync() {},
    readLocalTrash: () => ({ folders: [], smartFolders: [], questions: [] }),
    writeLocalTrash() {},
    readCustomTreeDocs: () => [],
    writeCustomTreeDocs() {},
    readFolderSortModes: () => ({}),
    countQuestionsForFilterSpec: () => 0,
    parseTextbookTitle: (raw) => ({ label: String(raw || "") }),
    buildTextbookTreeNodes: () => [],
    applyFolderNode(nid) { ctx.folderTreeState.activeId = nid; },
    renderFolderTree() { renderTreeCount += 1; },
    renderRightInspector() { renderInspectorCount += 1; },
    applyFilters() { applyFiltersCount += 1; },
    showToast(msg, type, action) { toasts.push({ msg, type, action }); },
    eagleApiPost: async (url, body) => {
      apiCalls.push({ url, body });
      return { ok: true };
    },
  };

  const fnNames = [
    "cloneFolderJson",
    "folderCreatedAtMs",
    "parseChineseNumeral",
    "normalizeLabelForNaturalSort",
    "compareNaturalZhLabels",
    "isSystemFolderParentId",
    "isActiveSystemFolderParentId",
    "normalizePickerParentId",
    "isValidUserFolderParent",
    "collectFolderSubtreeIds",
    "isFolderDescendantOrSelf",
    "getFolderParentDepth",
    "getFolderSubtreeHeight",
    "canPlaceFolderUnderParent",
    "getUserFolderFullPath",
    "readFolderSortOrdersMirror",
    "writeFolderSortOrdersMirror",
    "updateFolderSortOrdersMirrorFromList",
    "applyFolderSortOrdersMirror",
    "readUserFolders",
    "readUserFoldersCached",
    "writeUserFolders",
    "readDocFolderOverrides",
    "readDocFolderOverridesCached",
    "writeDocFolderOverrides",
    "readDocPlacements",
    "writeDocPlacements",
    "readCustomSmartFolders",
    "getEffectiveDocParentId",
    "isQuestionInDocFolder",
    "collectMountedSubfolderQuestionIds",
    "collectUserFolderQuestionIds",
    "collectDocFolderQuestionIds",
    "nextSiblingSortOrder",
    "snapshotFolderWorkspace",
    "beginFolderUndo",
    "commitFolderUndo",
    "restoreFolderWorkspace",
    "undoServerAction",
    "undoLastFolderOrganizeAction",
    "dedupeAncestorRoots",
    "isFolderNodeMultiSelectable",
    "getSelectedFolderNodeIds",
    "syncFolderTreeMultiSelectVisuals",
    "clearFolderMultiSelection",
    "treeMenuHeader",
    "treeMenuItem",
    "treeMenuDivider",
    "eagleMenuFlyout",
    "folderDescendantMenu",
    "openMultiFolderContextMenu",
    "openEagleContextMenu",
    "handleFolderTreeContextMenu",
    "mergeSelectedUserFolders",
    "parseUnifiedFolderNodeRef",
    "getUnifiedFolderNodeLabel",
    "collectDirectDocFolderQuestionIds",
    "ensureDocsLoadedForFolderMerge",
    "hideMergedDocFolders",
    "restoreMergedDocFolders",
    "mergeSelectedFolderNodes",
    "mergeFolderNodeIntoTarget",
    "normalizeUserFolderDropId",
    "unionUserFoldersByDrag",
    "addQuestionsToUserFolder",
    "addQuestionsToFolderTarget",
    "readRecentFolderTargets",
    "recordRecentFolderTarget",
    "predictRecommendedFoldersForQuestions",
    "togglePickerNodeExpand",
    "handleFolderPickerSearch",
    "initFolderPickerExpandedState",
    "openFolderPickerForQuestions",
    "openFolderPickerForMove",
    "openFolderPickerForMerge",
    "buildPickerFolderRowsHtml",
    "renderFolderPickerTreeList",
    "selectFolderFromPicker",
    "closeFolderPickerModal",
  ];

  const prelude = [
    "let activeContextMenuPaperId = null;",
    "let activeContextMenuSortTargetId = null;",
    "let folderPickerState = null;",
    "const EAGLE_RECENT_FOLDER_TARGETS_KEY = 'eagle_recent_folder_targets_v1';",
    "let folderPickerExpanded = new Set();",
    "let folderPickerSearch = '';",
    "const folderPickerNodeMeta = new Map();",
    "const FOLDER_SORT_ORDERS_MIRROR_KEY = 'eagle_folder_sort_orders_v1';",
    "const FOLDER_UNDO_LIMIT = 40;",
    "const folderOrganizeUndoStack = [];",
    "let folderOrganizeRedoStack = [];",
    "let _suppressFolderUndoCapture = false;",
    "const ZH_NUM_DIGITS = {'零':0,'〇':0,'一':1,'二':2,'两':2,'三':3,'四':4,'五':5,'六':6,'七':7,'八':8,'九':9};",
    "const ZH_NUM_UNITS = {'十':10,'百':100,'千':1000};",
  ].join("\n");

  const code = prelude + "\n" + fnNames.map((n) => extractFunction(n)).join("\n\n");
  vm.runInNewContext(code, ctx);

  return {
    ctx,
    store,
    barEl,
    countEl,
    mergeBtnEl,
    menuEl,
    pickerModal,
    pickerTitle,
    pickerSub,
    pickerList,
    apiCalls,
    toasts,
    getCounts: () => ({ renderTreeCount, renderInspectorCount, applyFiltersCount }),
  };
}

test("1. 多选栏「合并」按钮与单选/多选右键菜单入口全面支持试卷、教材与自建文件夹", () => {
  const h = createMergeAndPickerHarness({
    papersData: [
      { id: "p1", name: "page_95.jpg", materialType: "exam", published: 2 },
      { id: "p2", name: "page_43.jpg", materialType: "exam", published: 2 },
    ],
    userFolders: [
      { id: "uf1", name: "错题本", parentId: null, questionIds: ["q1"], createdAt: 100 },
    ],
    nodeEntries: [
      ["paper:p1", { id: "paper:p1", type: "paper", paperId: "p1", label: "page_95.jpg", children: [] }],
      ["paper:p2", { id: "paper:p2", type: "paper", paperId: "p2", label: "page_43.jpg", children: [] }],
      ["userfolder:uf1", { id: "userfolder:uf1", type: "userfolder", folderId: "uf1", label: "错题本", children: [] }],
      ["custom:sf1", { id: "custom:sf1", type: "custom", customId: "sf1", label: "高难导数", children: [] }],
      ["custom:sf2", { id: "custom:sf2", type: "custom", customId: "sf2", label: "近七天", children: [] }],
    ],
  });

  // 选中两个试卷文件夹：多选栏出现「合并」，多选右键菜单出现「合并文件夹」
  h.ctx.folderTreeState.selectedIds = new Set(["paper:p1", "paper:p2"]);
  h.ctx.syncFolderTreeMultiSelectVisuals();
  assert.equal(h.barEl.classList.contains("hidden"), false);
  assert.equal(h.mergeBtnEl.classList.contains("hidden"), false, "多选两个试卷文件夹应显示合并按钮");
  h.ctx.openMultiFolderContextMenu(null, ["paper:p1", "paper:p2"]);
  assert.match(h.menuEl.innerHTML, /合并文件夹/);
  assert.match(h.menuEl.innerHTML, /mergeSelectedFolderNodes\(/);

  // 选中 1 个试卷 + 1 个自建夹：同样允许合并
  h.ctx.folderTreeState.selectedIds = new Set(["paper:p1", "userfolder:uf1"]);
  h.ctx.syncFolderTreeMultiSelectVisuals();
  assert.equal(h.mergeBtnEl.classList.contains("hidden"), false, "混合多选试卷与自建夹应显示合并按钮");

  // 选中 2 个智能文件夹：不允许合并
  h.ctx.folderTreeState.selectedIds = new Set(["custom:sf1", "custom:sf2"]);
  h.ctx.syncFolderTreeMultiSelectVisuals();
  assert.equal(h.mergeBtnEl.classList.contains("hidden"), true, "智能文件夹不应显示合并按钮");

  // 单选试卷右键菜单与单选自建夹右键菜单均含「合并到...」
  h.ctx.folderTreeState.selectedIds.clear();
  h.ctx.openEagleContextMenu(null, "tree", "p1");
  assert.match(h.menuEl.innerHTML, /合并到\.\.\./);
  assert.match(h.menuEl.innerHTML, /openFolderPickerForMerge\('paper:p1'\)/);

  h.ctx.handleFolderTreeContextMenu(null, "userfolder:uf1");
  assert.match(h.menuEl.innerHTML, /合并到\.\.\./);
  assert.match(h.menuEl.innerHTML, /openFolderPickerForMerge\('userfolder:uf1'\)/);
});

test("2. 两个试卷文件夹多选合并为一个文件夹，保留原题原卷并支持 Ctrl+Z 完整撤销", async () => {
  const h = createMergeAndPickerHarness({
    prompt: () => "合并后的散页练习",
    papersData: [
      { id: "p1", name: "page_95.jpg", materialType: "exam", published: 2, folderHidden: false },
      { id: "p2", name: "page_43.jpg", materialType: "exam", published: 2, folderHidden: false },
    ],
    questionsData: [
      { id: "q1", documentId: "p1" },
      { id: "q2", documentId: "p1" },
      { id: "q3", documentId: "p2" },
    ],
    docOverrides: {
      p2: { added: ["q2", "q4"], removed: [] },
    },
    userFolders: [
      { id: "uf_sub", name: "p1子夹", parentId: "paper:p1", questionIds: ["q5"], createdAt: 100 },
    ],
  });

  const merged = await h.ctx.mergeSelectedFolderNodes(["paper:p1", "paper:p2"]);
  assert.ok(merged && merged.name === "合并后的散页练习");
  assert.deepEqual(Array.from(merged.questionIds).sort(), ["q1", "q2", "q3", "q4"]);
  // p1 下挂载的子夹应改挂到新合并文件夹下
  const foldersAfter = h.ctx.readUserFolders();
  assert.equal(foldersAfter.find((f) => f.id === "uf_sub").parentId, merged.id);
  // 两份旧试卷通过 archive(folder_hidden=true) 仅隐藏文件夹入口，绝不删题
  assert.equal(h.apiCalls.length, 2);
  assert.equal(h.apiCalls[0].url, "/api/papers/p1/archive");
  assert.deepEqual(plain(h.apiCalls[0].body), { folder_hidden: true });
  assert.equal(h.apiCalls[1].url, "/api/papers/p2/archive");
  assert.equal(h.ctx.papersData[0].folderHidden, true);
  assert.equal(h.ctx.papersData[1].folderHidden, true);

  // Ctrl+Z 异步撤销：还原两份旧试卷可见性并恢复旧文件夹结构
  await h.ctx.undoLastFolderOrganizeAction();
  assert.equal(h.ctx.papersData[0].folderHidden, false);
  assert.equal(h.ctx.papersData[1].folderHidden, false);
  assert.equal(h.apiCalls.filter((c) => c.url.endsWith("/restore")).length, 2);
  const foldersRestored = h.ctx.readUserFolders();
  assert.equal(foldersRestored.some((f) => f.name === "合并后的散页练习"), false);
  assert.equal(foldersRestored.find((f) => f.id === "uf_sub").parentId, "paper:p1");
});

test("3. 单选「合并到…」支持 试卷→试卷、试卷→自建夹、自建夹→试卷 且弹窗禁止自合并", async () => {
  const h = createMergeAndPickerHarness({
    papersData: [
      { id: "p1", name: "page_95.jpg", materialType: "exam", published: 1, folderHidden: false },
      { id: "p2", name: "page_43.jpg", materialType: "exam", published: 1, folderHidden: false },
    ],
    questionsData: [
      { id: "q1", documentId: "p1" },
      { id: "q2", documentId: "p2" },
    ],
    userFolders: [
      { id: "uf1", name: "圆锥曲线", parentId: null, questionIds: ["q3"], createdAt: 100 },
      { id: "uf_child_of_p1", name: "p1内部子夹", parentId: "paper:p1", questionIds: [], createdAt: 110 },
    ],
  });

  // 打开合并弹窗：源文件夹 paper:p1 及其子夹应置灰不可选，目标 paper:p2 与 uf1 可选
  h.ctx.openFolderPickerForMerge("paper:p1");
  assert.match(h.pickerTitle.innerText, /合并文件夹/);
  assert.match(h.pickerList.innerHTML, /page_95\.jpg（源文件夹\/子夹）/);
  assert.match(h.pickerList.innerHTML, /p1内部子夹（源文件夹\/子夹）/);
  assert.match(h.pickerList.innerHTML, /selectFolderFromPicker\('paper:p2'\)/);
  assert.match(h.pickerList.innerHTML, /selectFolderFromPicker\('uf1'\)/);

  // 执行 paper:p1 合并到 paper:p2
  const ok1 = await h.ctx.mergeFolderNodeIntoTarget("paper:p1", "paper:p2");
  assert.equal(ok1, true);
  assert.equal(h.ctx.papersData[0].folderHidden, true);
  assert.deepEqual(Array.from(h.ctx.readDocFolderOverrides().p2.added), ["q1"]);

  // 撤销后再测 userfolder:uf1 合并到 paper:p2
  await h.ctx.undoLastFolderOrganizeAction();
  assert.equal(h.ctx.papersData[0].folderHidden, false);

  const ok2 = await h.ctx.mergeFolderNodeIntoTarget("userfolder:uf1", "paper:p2");
  assert.equal(ok2, true);
  assert.equal(h.ctx.readUserFolders().some((f) => f.id === "uf1"), false);
  assert.deepEqual(Array.from(h.ctx.readDocFolderOverrides().p2.added), ["q3"]);

  // 撤销还原 uf1
  h.ctx.undoLastFolderOrganizeAction();
  assert.equal(h.ctx.readUserFolders().some((f) => f.id === "uf1"), true);
});

test("4. 放入弹窗（Eagle 规范）：智能预测置顶、不含标签与智能夹、标记已在且大库自动折叠资料区", () => {
  const now = Date.now();
  const manyExams = Array.from({ length: 15 }, (_, idx) => ({
    id: `exam_${idx + 1}`,
    name: `page_${idx + 1}.jpg`,
    materialType: "exam",
    published: 2,
    folderHidden: false,
  }));

  const h = createMergeAndPickerHarness({
    papersData: manyExams,
    questionsData: [
      // 当前待放题目：来自 exam_1，已贴正式标签 t_deriv
      { id: "q_target", documentId: "exam_1", tags: [{ id: "t_deriv", name: "导数", needsReview: false }] },
      // 同卷另一道题：已归档进 uf_same_doc
      { id: "q_peer_doc", documentId: "exam_1", tags: [] },
      // 同标签另一道题：已归档进 uf_same_tag
      { id: "q_peer_tag", documentId: "exam_2", tags: [{ id: "t_deriv", name: "导数", needsReview: false }] },
    ],
    tagCatalogue: [
      { id: "t_deriv", name: "导数压轴标签", kind: "knowledge", active: true },
    ],
    smartFolders: [
      { id: "csf_1", name: "我的智能高难视图", parentId: null, filter: {} },
    ],
    userFolders: [
      { id: "uf_old", name: "最老文件夹", parentId: null, questionIds: [], createdAt: now - 30 * 86400 * 1000 },
      { id: "uf_already", name: "已在其中夹", parentId: null, questionIds: ["q_target"], createdAt: now - 5 * 86400 * 1000 },
      { id: "uf_same_doc", name: "同卷归档夹", parentId: null, questionIds: ["q_peer_doc"], createdAt: now - 10 * 86400 * 1000 },
      { id: "uf_same_tag", name: "导数专题夹", parentId: null, questionIds: ["q_peer_tag"], createdAt: now - 10 * 86400 * 1000 },
      { id: "uf_recent", name: "刚刚放过夹", parentId: null, questionIds: [], createdAt: now - 20 * 86400 * 1000 },
      // 游离孤儿夹（原资料已不存在）不应混入根目录
      { id: "uf_orphan", name: "已归档旧书子夹", parentId: "book:deleted_book", questionIds: [], createdAt: now - 1000 },
    ],
    recentTargets: [
      { id: "uf_recent", at: now - 2 * 60 * 1000, count: 3 },
    ],
  });

  h.ctx.openFolderPickerForQuestions(["q_target"]);
  const out = h.pickerList.innerHTML;

  // 1) 顶部展示「猜你想放」，且预测顺序符合：最近放入 > 同卷常用 > 同类题常用
  assert.match(out, /猜你想放/);
  const recMatches = [...out.matchAll(/data-picker-rec="1" onclick="selectFolderFromPicker\('([^']+)'\)"/g)].map((m) => m[1]);
  assert.equal(recMatches[0], "uf_recent", "最近放入的文件夹应排第一推荐");
  assert.ok(recMatches.includes("uf_same_doc"), "同卷常用文件夹应被猜出置顶");
  assert.ok(recMatches.includes("uf_same_tag"), "同标签共现文件夹应被猜出置顶");
  assert.notEqual(recMatches[0], "uf_already", "已在其中的文件夹不应抢占首位推荐");

  // 2) 不包含标签与智能文件夹，也不把已归档资料的孤儿夹混入根目录
  assert.doesNotMatch(out, /导数压轴标签/, "弹窗绝不能混入系统标签");
  assert.doesNotMatch(out, /我的智能高难视图/, "弹窗按 Eagle 规范不列出动态智能文件夹");
  assert.doesNotMatch(out, /已归档旧书子夹/, "原资料已归档的孤儿夹不应混入我的文件夹根目录");

  // 3) 已在其中的文件夹显示「✓ 已在」标记
  assert.match(out, /已在其中夹[\s\S]*?✓ 已在/);

  // 4) 大题库（>12 份试卷）时，「试卷与教材文件夹」默认收起为折叠条；搜索或点击后立刻展开
  assert.match(out, /id="folderPickerDocsToggle"/);
  assert.doesNotMatch(out, /page_15\.jpg/, "大题库默认应先收起海量试卷列表，保持聚焦普通文件夹");

  h.ctx.handleFolderPickerSearch("page_15");
  assert.match(h.pickerList.innerHTML, /page_15\.jpg/, "搜索试卷名时应自动展开并匹配");

  h.ctx.handleFolderPickerSearch("");
  h.ctx.togglePickerNodeExpand("section:docs");
  assert.match(h.pickerList.innerHTML, /page_15\.jpg/, "点击折叠条后应展开试卷与教材文件夹");

  // 5) 放题后自动记录最近历史
  h.ctx.addQuestionsToFolderTarget(["q_target"], "uf_same_doc");
  const recentAfter = h.ctx.readRecentFolderTargets();
  assert.equal(recentAfter[0].id, "uf_same_doc", "新放题的目标夹应立即记为最近使用第一名");
});

test("5. 文件夹同步遇到服务端 revision 领先（stale）时合并本地放题改动重试，不静默丢失；跨卷按需加载识别 added", async () => {
  const store = new Map();
  const server = {
    revision: 5,
    user_folders: [
      { id: "uf_a", name: "错题本", parentId: null, questionIds: ["q_server"] },
      { id: "uf_ext", name: "外部新建夹", parentId: null, questionIds: [] },
    ],
    doc_overrides: {},
  };
  // 本地停留在旧 revision=4，刚把 q_local 放进 uf_a
  store.set("eagle_user_folders_v1", JSON.stringify([
    { id: "uf_a", name: "错题本", parentId: null, questionIds: ["q_local"] },
  ]));
  store.set("eagle_doc_folder_overrides_v1", JSON.stringify({}));

  const posts = [];
  const ctx = {
    console, JSON, Number, Array, Object, Boolean, String, Set, Map, Promise, setTimeout, clearTimeout,
    API_BASE: "",
    window: { location: { href: "http://127.0.0.1/eagle" } },
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
    },
    USER_FOLDERS_STORAGE_KEY: "eagle_user_folders_v1",
    EAGLE_DOC_FOLDER_OVERRIDES_KEY: "eagle_doc_folder_overrides_v1",
    CUSTOM_SMART_FOLDERS_STORAGE_KEY: "eagle_custom_smart_folders",
    FOLDER_SORT_MODES_STORAGE_KEY: "folder_sort_modes_v1",
    VALID_FOLDER_SORT_MODES: new Set(["time_desc"]),
    currentPaperSort: "time_desc",
    papersData: [{ id: "p1", name: "卷1", published: 1 }],
    questionsData: [{ id: "q_own", documentId: "p1" }],
    libraryBackgroundPending: false,
    libraryOnDemandMode: false,
    libraryTotalCount: 2,
    readUserFolders: () => JSON.parse(store.get("eagle_user_folders_v1") || "[]"),
    readDocFolderOverrides: () => JSON.parse(store.get("eagle_doc_folder_overrides_v1") || "{}"),
    readFolderSortModes: () => ({}),
    renderFolderTree() {}, sortAndRenderPapers() {}, renderRightInspector() {}, applyFilters() {}, showToast() {},
    fetch: async (_url, options = {}) => {
      const body = JSON.parse(options.body);
      posts.push(body);
      if (body.revision < server.revision) {
        return {
          ok: true,
          json: async () => ({
            stale: true,
            revision: server.revision,
            user_folders: server.user_folders,
            doc_overrides: server.doc_overrides,
          }),
        };
      }
      server.user_folders = body.user_folders;
      server.doc_overrides = body.doc_overrides;
      server.revision += 1;
      return { ok: true, json: async () => ({ synced: true, revision: server.revision }) };
    },
  };

  const start = source.indexOf("let libraryFoldersRevision = 0;");
  const end = source.indexOf("function applyServerFoldersState", start);
  const code = [
    source.slice(start, end),
    functionSource(source, "applyServerFoldersState"),
    functionSource(source, "scheduleFoldersSync"),
    functionSource(source, "syncFoldersToServer"),
    functionSource(source, "nodeNeedsOnDemandFolderLoad"),
    "({ scheduleFoldersSync, syncFoldersToServer, nodeNeedsOnDemandFolderLoad, setRev(v) { libraryFoldersRevision = v; }, setDirty(v) { _foldersSyncDirty = v; } })",
  ].join("\n");
  const api = vm.runInNewContext(code, ctx);
  api.setRev(4);
  api.setDirty(true);

  await api.syncFoldersToServer();
  assert.equal(posts.length, 2, "遇到 stale 后应自动合并最新 revision 并重试一次");
  const ufA = server.user_folders.find((f) => f.id === "uf_a");
  assert.ok(ufA.questionIds.includes("q_local"), "本机刚放入的题目不能被 stale 静默冲掉");
  assert.ok(ufA.questionIds.includes("q_server"), "服务端已有的题目应保留");
  assert.ok(server.user_folders.some((f) => f.id === "uf_ext"), "服务端外部新建文件夹应保留");

  // 跨卷按需加载：p1 直属题已满（1/1），但 doc_overrides.p1.added 含未载入的 q_cross，应返回 true
  store.set("eagle_doc_folder_overrides_v1", JSON.stringify({ p1: { added: ["q_cross"], removed: [] } }));
  assert.equal(
    api.nodeNeedsOnDemandFolderLoad({ type: "paper", paperId: "p1" }, { paperId: "p1" }),
    true,
    "存在未载入的跨卷放入题目时必须触发按需补拉"
  );
});
