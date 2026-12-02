"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const { eagleSource, functionSource } = require("./test_eagle_source");

const html = eagleSource();

function makeClassList(initial = []) {
  const set = new Set(initial);
  return {
    add: (...cls) => cls.forEach((c) => set.add(c)),
    remove: (...cls) => cls.forEach((c) => set.delete(c)),
    toggle: (c, force) => {
      const next = force === undefined ? !set.has(c) : Boolean(force);
      if (next) set.add(c);
      else set.delete(c);
      return next;
    },
    contains: (c) => set.has(c),
  };
}

function createRecycleHarness(opts = {}) {
  const store = new Map();
  store.set(
    "eagle_user_folders_v1",
    JSON.stringify(opts.userFolders || []),
  );
  store.set(
    "eagle_trash_v1",
    JSON.stringify(
      opts.localTrash || { folders: [], smartFolders: [] },
    ),
  );
  const elements = {
    recycleBinTotalBadge: { innerText: "", classList: makeClassList() },
    recycleBinEmptyBtn: { disabled: false },
    matchedQuestionCount: { innerText: "" },
    recycleBinFilterTabs: { innerHTML: "" },
    recycleBinListContainer: { innerHTML: "", classList: makeClassList() },
  };
  const ctx = {
    console,
    Map,
    Set,
    Array,
    String,
    Number,
    Boolean,
    Math,
    JSON,
    Date,
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
    },
    document: {
      getElementById: (id) => elements[id] || null,
    },
    papersData: opts.papersData || [],
    questionsData: opts.questionsData || [],
    favoritesSet: new Set(),
    tagCatalogue: [],
    folderNodeRegistry: new Map(),
    folderParentRegistry: new Map(),
    textbookChapterOf: new Map(),
    textbookSectionOf: new Map(),
    folderTreeState: {
      expanded: new Set(["section:folders", "group:detached", "group:books", "group:papers"]),
      activeId: "all",
      search: "",
    },
    filterState: {
      folderType: opts.folderType || "trash",
      userFolderId: "",
      smartFilter: "",
      folderPaperIds: [],
      paperId: "",
    },
    activeRecycleTab: opts.activeRecycleTab || "all",
    libraryTrashCache: opts.libraryTrashCache || {
      counts: { papers: 0, questions: 0 },
      archivedPapers: [],
      withdrawnQuestions: [],
      detailLoaded: true,
      error: "",
    },
    readDocPlacements: () => ({}),
    readDocFolderOverrides: () => ({}),
    readCustomSmartFolders: () => [],
    buildCustomSmartFolderTreeNodes: () => [],
    buildTagTreeNodes: () => [],
    countQuestionsForTagIdSet: () => 0,
    buildPaperTreeNodes: () => [],
    buildTextbookTreeNodes: () => [],
    buildPlacedDocTreeNodesForParent: () => [],
    assignTextbookChapters: () => {},
    getHeartIconSvg: () => "",
    resolveRecentWindowKey: (k) => k || "30d",
    readPreferredRecentWindow: () => "30d",
    countRecentViewedQuestions: () => 0,
    recentWindowLabel: () => "近 30 天",
    getExplicitFolderSortMode: () => "",
    resolveFolderSortMode: () => "name",
    folderCreatedAtMs: () => 0,
    formatFolderCreatedLabel: () => "",
    sortFolderTreeNodes: (nodes) => nodes,
    folderIconFor: (_id, hasKids) => (hasKids ? "📂" : "📁"),
    USER_FOLDERS_STORAGE_KEY: "eagle_user_folders_v1",
    EAGLE_TRASH_STORAGE_KEY: "eagle_trash_v1",
    VALID_FOLDER_SORT_MODES: new Set(["time_desc", "time_asc", "name", "count_desc", "manual"]),
  };

  const fns = [
    "escapeHtml",
    "escapeInlineJsArg",
    "readUserFolders",
    "readLocalTrash",
    "isSystemFolderParentId",
    "isActiveSystemFolderParentId",
    "collectFolderSubtreeIds",
    "collectUserFolderQuestionIds",
    "buildUserFolderChildMap",
    "buildUserFolderTreeNodesForParent",
    "buildUserFolderTreeNodes",
    "getFolderTreeRoots",
    "questionIdentity",
    "questionPosition",
    "renderRecycleBinPanel",
  ];
  const src = fns
    .map((name) => {
      const body = functionSource(html, name);
      assert.ok(body, `应能找到函数 ${name}`);
      return body;
    })
    .join("\n\n");

  vm.runInNewContext(src, ctx);
  return { ctx, elements };
}

test("PR #55：回收站改版 + 随资料归档文件夹归位与防散落根节点", async (t) => {
  await t.test("1. 资料被删（移除或 entryArchived=true 且无发布题）时，旗下章节夹收进「原资料已归档」而不污染根目录", () => {
    const folders = [
      { id: "uf_root", name: "独立自建夹", parentId: null, questionIds: ["q_live"] },
      { id: "uf_ch1", name: "第1章 有理数", parentId: "book:b_trashed", questionIds: [] },
      { id: "uf_sec1", name: "1.1 正数和负数", parentId: "uf_ch1", questionIds: [] },
    ];
    const h = createRecycleHarness({
      papersData: [
        { id: "b_trashed", name: "七年级数学", materialType: "book", entryArchived: true, published: 0 },
      ],
      userFolders: folders,
    });

    assert.equal(h.ctx.isActiveSystemFolderParentId("book:b_trashed"), false);
    const { childMap } = h.ctx.buildUserFolderChildMap(folders);
    assert.deepEqual(Array.from(childMap.get("__root__") || [], (x) => x.id), ["uf_root"]);
    assert.deepEqual(Array.from(childMap.get("__detached__") || [], (x) => x.id), ["uf_ch1"]);

    const roots = h.ctx.getFolderTreeRoots();
    const foldersSection = roots.find((r) => r.id === "section:folders");
    assert.ok(foldersSection);
    const rootIds = foldersSection.children.map((c) => c.id);
    assert.ok(rootIds.includes("userfolder:uf_root"), "普通根级自建夹仍在根目录");
    assert.ok(!rootIds.includes("userfolder:uf_ch1"), "被删教材章节夹不能冒充根级文件夹");
    const detachedGroup = foldersSection.children.find((c) => c.id === "group:detached");
    assert.ok(detachedGroup, "应生成「原资料已归档」分组");
    assert.equal(detachedGroup.label, "原资料已归档");
    assert.equal(detachedGroup.children[0].id, "userfolder:uf_ch1");
    assert.equal(detachedGroup.children[0].children[0].id, "userfolder:uf_sec1");
  });

  await t.test("2. 刚恢复的资料（entryArchived=false, published 暂为 0）仍视为存活，不判成孤儿", () => {
    const folders = [
      { id: "uf_ch1", name: "第1章", parentId: "book:b_restored", questionIds: [] },
    ];
    const h = createRecycleHarness({
      papersData: [
        { id: "b_restored", name: "刚恢复教材", materialType: "book", entryArchived: false, published: 0 },
      ],
      userFolders: folders,
    });
    assert.equal(h.ctx.isActiveSystemFolderParentId("book:b_restored"), true);
    const { childMap } = h.ctx.buildUserFolderChildMap(folders);
    assert.equal((childMap.get("__detached__") || []).length, 0);
    assert.deepEqual(Array.from(childMap.get("book:b_restored") || [], (x) => x.id), ["uf_ch1"]);
  });

  await t.test("3. 回收站「文件夹」分类按资料聚合随资料归档的文件夹簇（支持明细加载前先占位）", () => {
    const folders = [
      { id: "uf_ch1", name: "第1章", parentId: "book:b1", questionIds: [] },
      { id: "uf_s1", name: "1.1", parentId: "uf_ch1", questionIds: [] },
      { id: "uf_ch2", name: "第2章", parentId: "book:b1", questionIds: [] },
    ];
    // 先模拟明细还没回来
    const h = createRecycleHarness({
      papersData: [{ id: "b1", entryArchived: true, published: 0 }],
      userFolders: folders,
      activeRecycleTab: "folders",
      libraryTrashCache: {
        counts: { papers: 1, questions: 5 },
        archivedPapers: [],
        withdrawnQuestions: [],
        detailLoaded: false,
        error: "",
      },
    });
    h.ctx.renderRecycleBinPanel();
    assert.match(h.elements.recycleBinFilterTabs.innerHTML, /文件夹<span class="n">1<\/span>/);
    assert.match(h.elements.recycleBinListContainer.innerHTML, /已归档的教材 下的 2 个文件夹/);
    assert.match(h.elements.recycleBinListContainer.innerHTML, /随资料归档 · 3 个节点/);
    assert.match(h.elements.recycleBinListContainer.innerHTML, /restoreTrashPaper\('b1'\)/);

    // 明细回来后补上真名，「试卷/教材」卡也显示附带文件夹数
    h.ctx.libraryTrashCache.detailLoaded = true;
    h.ctx.libraryTrashCache.archivedPapers = [
      { id: "b1", name: "七年级数学解题", material_type: "book", questionCount: 5, archived_at: "2026-12-02T11:00:00" },
    ];
    h.ctx.renderRecycleBinPanel();
    assert.match(h.elements.recycleBinListContainer.innerHTML, /七年级数学解题 下的 2 个文件夹/);
    assert.equal(h.elements.recycleBinEmptyBtn.disabled, false);

    h.ctx.activeRecycleTab = "papers";
    h.ctx.renderRecycleBinPanel();
    assert.match(h.elements.recycleBinListContainer.innerHTML, /其下 2 个文件夹随资料一起归档/);
  });

  await t.test("4. 回收站空态、面板结构与确认删除文案契合设计", () => {
    const h = createRecycleHarness({ activeRecycleTab: "all" });
    h.ctx.renderRecycleBinPanel();
    assert.equal(h.elements.recycleBinTotalBadge.innerText, "空");
    assert.equal(h.elements.recycleBinEmptyBtn.disabled, true);
    assert.equal(h.elements.recycleBinListContainer.classList.contains("is-empty"), true);

    assert.match(html, /class="eagle-main /);
    assert.match(html, /id="recycleBinPanel"[^>]*rb-panel/);
    assert.match(html, /id="recycleBinEmptyBtn"[^>]*rb-btn-empty/);
    assert.match(html, /#questionListContainer\.hidden[\s\S]*?display:\s*none/);
    assert.doesNotMatch(html, /#recycleBinPanel\.rb-panel\s*\{[^}]*position:\s*absolute/);
    assert.match(html, /随资料一起收进「原资料已归档」，资料恢复后回到原位/);
  });
});
