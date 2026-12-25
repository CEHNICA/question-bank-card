"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { eagleSource, functionSource } = require("./test_eagle_source");

const EAGLE_DIR = path.join(__dirname, "eagle");
const html = eagleSource();

test("Eagle 文件夹树预加载缓存与模块化拆分回归", async (t) => {
  await t.test("1. getFolderTreeRoots 复用单次预加载上下文，避免重复扫描 localStorage 与重复深拷贝", () => {
    const store = new Map();
    const papersData = [];
    const questionsData = [];
    const userFolders = [];
    for (let b = 0; b < 5; b += 1) {
      papersData.push({ id: `b${b}`, name: `教材 ${b}`, materialType: "book", published: 20, createdAt: new Date(1700000000000) });
      papersData.push({ id: `p${b}`, name: `试卷 ${b}`, materialType: "exam", published: 10, createdAt: new Date(1700000000000) });
      for (let i = 0; i < 20; i += 1) {
        questionsData.push({ id: `qb_${b}_${i}`, documentId: `b${b}`, section: `1.${(i % 4) + 1} 节`, paperPage: i + 1, number: i + 1, tags: [] });
      }
      for (let i = 0; i < 10; i += 1) {
        questionsData.push({ id: `qp_${b}_${i}`, documentId: `p${b}`, section: "", number: i + 1, tags: [] });
      }
    }
    for (let f = 0; f < 30; f += 1) {
      userFolders.push({
        id: `uf_${f}`,
        name: `目录 ${f}`,
        parentId: f % 3 === 0 ? `book:b${f % 5}` : (f > 2 ? `uf_${f - 1}` : null),
        questionIds: [`qb_${f % 5}_0`, `qp_${f % 5}_0`],
      });
    }
    store.set("eagle_user_folders_v1", JSON.stringify(userFolders));
    store.set("eagle_custom_tree_docs_v1", JSON.stringify(["b0", "b1"]));
    store.set("eagle_doc_placements_v1", JSON.stringify({ p0: { parentId: "uf_1", sortOrder: 0 } }));
    store.set("eagle_doc_folder_overrides_v1", JSON.stringify({ b0: { added: ["qp_1_0"], removed: ["qb_0_1"] } }));

    const getCounts = new Map();
    const ctx = {
      Map,
      Set,
      Array,
      String,
      Number,
      Boolean,
      Math,
      JSON,
      Date,
      Object,
      RegExp,
      Intl,
      localStorage: {
        getItem(k) {
          getCounts.set(k, (getCounts.get(k) || 0) + 1);
          return store.has(k) ? store.get(k) : null;
        },
        setItem(k, v) {
          store.set(k, String(v));
        },
      },
      papersData,
      questionsData,
      tagCatalogue: [],
      favoritesSet: new Set(),
      textbookChapterOf: new Map(),
      textbookSectionOf: new Map(),
      folderTreeState: { expanded: new Set(["section:folders", "group:books", "group:papers"]), activeId: "all", search: "" },
      folderNodeRegistry: new Map(),
      folderParentRegistry: new Map(),
      filterState: { smartFilter: "" },
      VALID_FOLDER_SORT_MODES: new Set(["time_desc", "time_asc", "name", "count_desc", "manual"]),
      FOLDER_SORT_MODES_STORAGE_KEY: "folder_sort_modes_v1",
      FOLDER_SORT_ORDERS_MIRROR_KEY: "eagle_folder_sort_orders_v1",
      USER_FOLDERS_STORAGE_KEY: "eagle_user_folders_v1",
      EAGLE_DOC_FOLDER_OVERRIDES_KEY: "eagle_doc_folder_overrides_v1",
      EAGLE_DOC_PLACEMENTS_KEY: "eagle_doc_placements_v1",
      EAGLE_CUSTOM_TREE_DOCS_KEY: "eagle_custom_tree_docs_v1",
      CUSTOM_SMART_FOLDERS_STORAGE_KEY: "eagle_custom_smart_folders",
      currentPaperSort: "time_desc",
      ZH_NUM_DIGITS: { 零: 0, 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 },
      ZH_NUM_UNITS: { 十: 10, 百: 100, 千: 1000 },
      PEP_A_COMPULSORY_1_CHAPTERS: {},
      PEP_A_COMPULSORY_1_SECTIONS: [],
      escapeHtml: (s) => String(s),
      escapeInlineJsArg: (s) => String(s),
      getHeartIconSvg: () => "",
      readCustomSmartFolders: () => [],
      buildCustomSmartFolderTreeNodes: () => [],
      readRecentQuestions: () => [],
      countRecentViewedQuestions: () => 0,
      resolveRecentWindowKey: (k) => k || "30d",
      readPreferredRecentWindow: () => "30d",
      recentWindowLabel: () => "30d",
      collectTagIds: () => [],
    };
    const fnNames = [
      "readFolderSortModes", "getExplicitFolderSortMode", "resolveFolderSortMode",
      "parseChineseNumeral", "normalizeLabelForNaturalSort", "compareNaturalZhLabels",
      "folderCreatedAtMs", "formatFolderCreatedLabel", "compareFolderTreeNodes", "sortFolderTreeNodes",
      "folderIconFor", "isSystemFolderParentId", "isActiveSystemFolderParentId",
      "readFolderSortOrdersMirror", "applyFolderSortOrdersMirror",
      "readUserFolders", "readUserFoldersCached", "readDocFolderOverrides", "readDocFolderOverridesCached",
      "readDocPlacements", "readDocPlacementsCached", "readCustomTreeDocs", "writeCustomTreeDocs", "isCustomTreeDoc",
      "getEffectiveDocParentId", "collectFolderSubtreeIds", "isQuestionInDocFolder",
      "collectMountedSubfolderQuestionIds", "collectUserFolderQuestionIds", "collectDocFolderQuestionIds",
      "buildUserFolderChildMap", "buildUserFolderTreeNodesForParent", "buildUserFolderTreeNodes",
      "strongChapterAnchor", "textbookGroupKey", "parseBookSectionParts", "isCompoundBookQuestions",
      "isPepACompulsory1Book", "textbookChapterTitleOf", "chapterOfQuestion", "sectionOfQuestion",
      "assignTextbookChapters", "parseTextbookTitle", "buildPaperTreeNodes", "buildPlacedDocTreeNodesForParent",
      "buildTextbookTreeNodes", "buildFolderTreePreloadContext", "getFolderTreeRoots", "buildQuestionTagIndexMap",
      "buildTagTreeNodes", "countQuestionsForTagIdSet",
    ];
    const src = `${fnNames.map((n) => functionSource(html, n)).filter(Boolean).join("\n\n")}\nlet folderSortModes = readFolderSortModes();`;
    vm.runInNewContext(src, ctx);

    getCounts.clear();
    const roots = ctx.getFolderTreeRoots();
    const foldersSection = roots.find((r) => r.id === "section:folders");
    assert.ok(foldersSection);
    // Single-pass preload invariant: each backing key is read once during getFolderTreeRoots()
    assert.equal(getCounts.get("eagle_custom_tree_docs_v1"), 1, "readCustomTreeDocs 在单次构树中应只读盘 1 次");
    assert.equal(getCounts.get("eagle_user_folders_v1"), 1, "readUserFolders 在单次构树中应只读盘 1 次");
    assert.equal(getCounts.get("eagle_doc_folder_overrides_v1"), 1, "readDocFolderOverrides 在单次构树中应只读盘 1 次");
    assert.equal(getCounts.get("eagle_doc_placements_v1"), 1, "readDocPlacements 在单次构树中应只读盘 1 次");
    // Custom doc set caching & invalidation
    const setBefore = ctx.readCustomTreeDocs({ _asSet: true });
    assert.strictEqual(ctx.readCustomTreeDocs({ _asSet: true }), setBefore, "未失效时应复用同一 Set 实例");
    assert.equal(ctx.isCustomTreeDoc("b0", setBefore), true);
    ctx.writeCustomTreeDocs(["b2"]);
    assert.equal(ctx.isCustomTreeDoc("b0"), false);
    assert.equal(ctx.isCustomTreeDoc("b2"), true);
    // Nested folder + placed paper union count matches expected deduplicated set
    const uf1Count = ctx.collectUserFolderQuestionIds("uf_1", ctx.readUserFoldersCached()).size;
    assert.ok(uf1Count >= 12, `uf_1 应汇总挂载试卷 p0 与嵌套子文件夹去重题数，实际=${uf1Count}`);
  });

  await t.test("2. 拆分出的 4 个工作台模块均在 index.html、urls.py 与磁盘中正确挂载", () => {
    const indexHtml = fs.readFileSync(path.join(EAGLE_DIR, "index.html"), "utf8");
    const urlsPy = fs.readFileSync(path.join(__dirname, "..", "backend", "qb_server", "urls.py"), "utf8");
    const modules = [
      ["workbench-onenote.js", "openOneNotePractice"],
      ["workbench-quicklook.js", "openQuickLookModal"],
      ["workbench-export.js", "runBasketExport"],
      ["workbench-recycle.js", "renderRecycleBinPanel"],
      ["workbench-context-menu.js", "openQuestionTagContextMenu"],
      ["workbench-filters.js", "computeFilteredQuestions"],
      ["workbench-batch.js", "toggleSelectAll"],
      ["workbench-tagging.js", "resetInspectorDifficultyStars"],
      ["workbench-folder-tree.js", "applyFolderNode"],
      ["workbench-filter-ui.js", "syncTagLogicButtons"],
    ];
    const wbPos = indexHtml.indexOf('<script src="/eagle/workbench.js"></script>');
    assert.ok(wbPos > 0);
    for (const [fileName, fnName] of modules) {
      const modPos = indexHtml.indexOf(`<script src="/eagle/${fileName}"></script>`);
      assert.ok(modPos > 0 && modPos < wbPos, `${fileName} 必须在 workbench.js 之前加载`);
      assert.ok(urlsPy.includes(`"eagle/${fileName}"`), `urls.py 必须注册 ${fileName}`);
      const content = fs.readFileSync(path.join(EAGLE_DIR, fileName), "utf8");
      assert.ok(content.includes(`function ${fnName}(`), `${fileName} 必须包含 ${fnName}`);
    }
  });
});

test("单题和批量收藏同步徽标，依赖收藏的智能目录重新排序", () => {
  const badge = {};
  const treeNode = {};
  const folders = [];
  const ctx = {
    favoritesSet: new Set(["a"]),
    folderNodeRegistry: new Map([["smart:favorites", treeNode]]),
    document: { getElementById: () => badge },
    readCustomSmartFolders: () => folders,
    updateFavoritesBadge() {},
    redraws: 0,
  };
  vm.createContext(ctx);
  vm.runInContext("function renderFolderTree() { redraws++; }" + functionSource(html, "refreshFavoriteCounts"), ctx);
  for (const name of ["toggleFavorite", "batchToggleFavorite"]) {
    assert.match(functionSource(html, name), /refreshFavoriteCounts\(\)/);
  }
  for (const count of [1, 0]) {
    if (!count) ctx.favoritesSet.clear();
    vm.runInContext("refreshFavoriteCounts()", ctx);
    assert.equal(treeNode.count, count);
    assert.equal(badge.textContent, String(count));
    assert.equal(ctx.redraws, 0);
  }
  folders.push({ filter: { smartFilter: "favorites" } });
  vm.runInContext("refreshFavoriteCounts()", ctx);
  assert.equal(ctx.redraws, 1);
});

test("批量粘贴逐题保存，部分失败时只计成功题，整批只刷新一次", async () => {
  const questions = ["a", "b", "c"].map(id => ({ id, tags: [], tagRevision: 1 }));
  const paints = [];
  const messages = [];
  const ctx = {
    questionsData: questions,
    copiedQuestionTags: [{ id: "x" }],
    resolveTargetQuestionIds: ids => ids,
    API_BASE: "",
    window: { location: { href: "" } },
    makeRequestId: () => "test",
    recordTagUndo: () => {},
    fetch: async url => ({ json: async () => ({}), ok: !url.includes("/b/"), status: 409, text: async () => "conflict" }),
    refreshQuestionFromServer: async q => { q.tags = [{ id: "x" }]; },
    renderFolderTree: () => paints.push("tree"),
    renderRightInspector: () => paints.push("inspector"),
    applyFilters: () => paints.push("filters"),
    showToast: message => messages.push(message),
  };
  vm.createContext(ctx);
  vm.runInContext(["assignTagsToQuestion", "pasteQuestionTags"].map(name => functionSource(html, name)).join("\n"), ctx);
  assert.equal(await ctx.pasteQuestionTags(["a", "b", "c"]), 2);
  assert.deepEqual(questions.map(q => q.tags.length), [1, 0, 1]);
  assert.deepEqual(paints, ["inspector", "tree", "filters"]);
  assert.match(messages.at(-1), /2 道，1 道保存失败/);
});
