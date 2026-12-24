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

  await t.test("2b. 删除资料文件夹（folderHidden=true）后即使题目仍在库，也视为已移出书架且章节夹收进原资料已归档", () => {
    const folders = [
      { id: "uf_ch1", name: "第1章", parentId: "book:b_hidden", questionIds: [] },
      { id: "uf_root", name: "普通自建夹", parentId: null, questionIds: ["q_live"] },
    ];
    const h = createRecycleHarness({
      papersData: [
        {
          id: "b_hidden", name: "已删除文件夹的教材", materialType: "book",
          entryArchived: true, archived: true, folderHidden: true, published: 2,
        },
      ],
      userFolders: folders,
    });
    assert.equal(h.ctx.isActiveSystemFolderParentId("book:b_hidden"), false);
    const { childMap } = h.ctx.buildUserFolderChildMap(folders);
    assert.deepEqual(Array.from(childMap.get("__detached__") || [], (x) => x.id), ["uf_ch1"]);
    const roots = h.ctx.getFolderTreeRoots();
    const foldersSection = roots.find((r) => r.id === "section:folders");
    assert.equal(foldersSection.folderCount, 2, "隐藏的资料文件夹不应计入文件夹总数（只算 2 个自建夹）");
    assert.ok(!foldersSection.children.some((c) => c.id === "book:b_hidden"));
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

  await t.test("5. 回收站单份彻底删除：即便资料名下仍有在库正式题，也能先撤回再彻底清理并移除随资料孤儿夹", async () => {
    const calls = [];
    const store = new Map([
      ["eagle_user_folders_v1", JSON.stringify([
        { id: "uf_keep", name: "保留文件夹", parentId: null, questionIds: [] },
        { id: "uf_sub", name: "章节夹", parentId: "book:b_live", questionIds: [] },
        { id: "uf_sub_child", name: "小节夹", parentId: "uf_sub", questionIds: [] },
      ])],
      ["eagle_paper_trash_qids_v1", JSON.stringify({ b_live: ["q_w1"] })],
    ]);
    let confirmCfg = null;
    const toasts = [];
    const ctx = {
      console, Set, Array, String, Number, Boolean, Object, JSON, Promise,
      USER_FOLDERS_STORAGE_KEY: "eagle_user_folders_v1",
      libraryTrashCache: {
        counts: { papers: 1, questions: 1 },
        archivedPapers: [{ id: "b_live", name: "含在库题的教材", archived: true, published: 2 }],
        withdrawnQuestions: [{ id: "q_w1", documentId: "b_live" }],
        detailLoaded: true,
        error: "",
      },
      filterState: { folderType: "trash" },
      readUserFolders: () => JSON.parse(store.get("eagle_user_folders_v1") || "[]"),
      writeUserFolders: (v) => store.set("eagle_user_folders_v1", JSON.stringify(v)),
      readDocPlacements: () => ({}),
      writeDocPlacements: () => {},
      collectFolderSubtreeIds: (list, rootId) => {
        const res = new Set([rootId]);
        let added = true;
        while (added) {
          added = false;
          list.forEach((x) => {
            if (x.parentId && res.has(x.parentId) && !res.has(x.id)) { res.add(x.id); added = true; }
          });
        }
        return res;
      },
      readPaperTrashQidsMap: () => JSON.parse(store.get("eagle_paper_trash_qids_v1") || "{}"),
      writePaperTrashQidsMap: (v) => store.set("eagle_paper_trash_qids_v1", JSON.stringify(v)),
      ensureLibraryTrashDetail: async () => {},
      eagleApiPost: async (url, body) => {
        calls.push({ url, body });
        return { ok: true, withdrawn: ["q_live1", "q_live2"] };
      },
      postBatchIdsAction: async (url, ids) => {
        calls.push({ url, ids });
        return { purged: ids, skipped: [] };
      },
      fetch: async (url, init) => {
        calls.push({ url, method: init?.method || "GET" });
        return { ok: true, json: async () => ({ ok: true }) };
      },
      loadInitialLibraryData: async () => { calls.push({ fn: "loadInitialLibraryData" }); },
      applyFilters: () => { calls.push({ fn: "applyFilters" }); },
      refreshLibraryTrash: async () => { calls.push({ fn: "refreshLibraryTrash" }); },
      renderFolderTree: () => { calls.push({ fn: "renderFolderTree" }); },
      renderRecycleBinPanel: () => { calls.push({ fn: "renderRecycleBinPanel" }); },
      openDeleteConfirmModal: (cfg) => { confirmCfg = cfg; },
      showToast: (msg, tone) => { toasts.push({ msg, tone }); },
    };
    const fns = [
      "removeDetachedSubfoldersForPapers",
      "purgeSinglePaperWithQuestions",
      "purgeTrashPaper",
    ].map((n) => functionSource(html, n));
    fns.forEach((f, idx) => assert.ok(f, `缺少函数 ${idx}`));
    vm.runInNewContext(fns.join("\n\n"), ctx);

    ctx.purgeTrashPaper("b_live", "含在库题的教材");
    assert.ok(confirmCfg, "应打开确认弹窗");
    assert.ok(confirmCfg.impacts.some((s) => /正式题库撤回并永久清除.*2 道试题/.test(s)), "弹窗应写明会一并撤回并删除在库试题");
    await confirmCfg.onConfirm();

    assert.deepEqual(JSON.parse(JSON.stringify(calls[0])), { url: "/api/library/withdraw-batch", body: { document_id: "b_live" } });
    assert.equal(calls[1].url, "/api/library/purge-batch");
    assert.deepEqual(new Set(calls[1].ids), new Set(["q_w1", "q_live1", "q_live2"]));
    assert.deepEqual(JSON.parse(JSON.stringify(calls[2])), { url: "/api/papers/b_live", method: "DELETE" });
    const leftFolders = JSON.parse(store.get("eagle_user_folders_v1"));
    assert.deepEqual(leftFolders.map((x) => x.id), ["uf_keep"], "被永久删除资料名下的孤儿文件夹应同步清理");
    assert.equal(toasts[0]?.tone, "info");
  });

  await t.test("6. 清空回收站：不会再因为 archived=true 跳过所有资料，且能撤回并彻底清除在库试题", async () => {
    const calls = [];
    const store = new Map([
      ["eagle_user_folders_v1", JSON.stringify([
        { id: "uf_root", name: "正常文件夹", parentId: null, questionIds: [] },
        { id: "uf_orphan", name: "随卷归档夹", parentId: "paper:p_zero", questionIds: [] },
      ])],
      ["eagle_trash_v1", JSON.stringify({ folders: [{ trashId: "t1" }], smartFolders: [] })],
      ["eagle_paper_trash_qids_v1", JSON.stringify({ p_zero: [], p_live: ["q_w"] })],
    ]);
    let confirmCfg = null;
    const toasts = [];
    const ctx = {
      console, Set, Array, String, Number, Boolean, Object, JSON, Promise,
      libraryTrashCache: {
        counts: { papers: 2, questions: 1 },
        archivedPapers: [
          { id: "p_zero", name: "无在库题试卷", archived: true, published: 0 },
          { id: "p_live", name: "有在库题试卷", archived: true, published: 1 },
        ],
        withdrawnQuestions: [{ id: "q_w", documentId: "p_live" }],
        detailLoaded: true,
        error: "",
      },
      filterState: { folderType: "trash" },
      readLocalTrash: () => JSON.parse(store.get("eagle_trash_v1") || "{}"),
      writeLocalTrash: (v) => store.set("eagle_trash_v1", JSON.stringify(v)),
      readUserFolders: () => JSON.parse(store.get("eagle_user_folders_v1") || "[]"),
      writeUserFolders: (v) => store.set("eagle_user_folders_v1", JSON.stringify(v)),
      readDocPlacements: () => ({}),
      writeDocPlacements: () => {},
      collectFolderSubtreeIds: (_list, id) => new Set([id]),
      readPaperTrashQidsMap: () => JSON.parse(store.get("eagle_paper_trash_qids_v1") || "{}"),
      writePaperTrashQidsMap: (v) => store.set("eagle_paper_trash_qids_v1", JSON.stringify(v)),
      ensureLibraryTrashDetail: async () => {},
      eagleApiPost: async (url, body) => {
        calls.push({ url, body });
        return { ok: true, withdrawn: body.document_id === "p_live" ? ["q_live"] : [] };
      },
      postBatchIdsAction: async (url, ids) => {
        calls.push({ url, ids });
        return { purged: ids, skipped: [] };
      },
      fetch: async (url, init) => {
        calls.push({ url, method: init?.method || "GET" });
        return { ok: true, json: async () => ({ ok: true }) };
      },
      loadInitialLibraryData: async () => {},
      applyFilters: () => {},
      refreshLibraryTrash: async () => {},
      renderFolderTree: () => {},
      renderRecycleBinPanel: () => {},
      openDeleteConfirmModal: (cfg) => { confirmCfg = cfg; },
      showToast: (msg, tone) => { toasts.push({ msg, tone }); },
    };
    const fns = [
      "removeDetachedSubfoldersForPapers",
      "purgeSinglePaperWithQuestions",
      "confirmEmptyRecycleBin",
    ].map((n) => functionSource(html, n));
    vm.runInNewContext(fns.join("\n\n"), ctx);

    await ctx.confirmEmptyRecycleBin();
    assert.ok(confirmCfg, "应打开清空回收站确认弹窗");
    await confirmCfg.onConfirm();

    const deletedUrls = calls.filter((c) => c.method === "DELETE").map((c) => c.url);
    assert.deepEqual(deletedUrls, ["/api/papers/p_zero", "/api/papers/p_live"], "两份归档资料都必须真正调用 DELETE");
    assert.deepEqual(JSON.parse(store.get("eagle_user_folders_v1")).map((x) => x.id), ["uf_root"]);
    assert.equal(toasts[0]?.tone, "success");
  });

  await t.test("7. 「原资料已归档」分组支持一键整组删除（移入回收站），清空后分组消失且不影响正常文件夹", async () => {
    const store = new Map([
      ["eagle_user_folders_v1", JSON.stringify([
        { id: "uf_root", name: "正常文件夹", parentId: null, questionIds: [] },
        { id: "uf_det1", name: "旧书第一章", parentId: "book:gone_book", questionIds: ["q1"] },
        { id: "uf_det1_sub", name: "1.1 小节", parentId: "uf_det1", questionIds: [] },
        { id: "uf_det2", name: "旧卷子夹", parentId: "paper:gone_paper", questionIds: [] },
      ])],
      ["eagle_trash_v1", JSON.stringify({ folders: [], smartFolders: [] })],
    ]);
    let confirmCfg = null;
    const toasts = [];
    const ctx = {
      console, Map, Set, Array, String, Number, Boolean, Math, JSON, Date,
      USER_FOLDERS_STORAGE_KEY: "eagle_user_folders_v1",
      EAGLE_TRASH_STORAGE_KEY: "eagle_trash_v1",
      papersData: [],
      questionsData: [],
      favoritesSet: new Set(),
      tagCatalogue: [],
      folderNodeRegistry: new Map(),
      folderParentRegistry: new Map(),
      textbookChapterOf: new Map(),
      textbookSectionOf: new Map(),
      folderTreeState: { expanded: new Set(["section:folders", "group:detached"]), activeId: "group:detached", search: "" },
      filterState: { folderType: "group", userFolderId: "" },
      readUserFolders: () => JSON.parse(store.get("eagle_user_folders_v1") || "[]"),
      writeUserFolders: (v) => store.set("eagle_user_folders_v1", JSON.stringify(v)),
      readLocalTrash: () => JSON.parse(store.get("eagle_trash_v1") || '{"folders":[],"smartFolders":[]}'),
      writeLocalTrash: (v) => store.set("eagle_trash_v1", JSON.stringify(v)),
      readDocPlacements: () => ({}),
      writeDocPlacements: () => {},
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
      beginFolderUndo: () => "tok",
      commitFolderUndo: () => {},
      applyFilters: () => {},
      renderFolderTree: () => {},
      renderInlineActiveChips: () => {},
      renderRecycleBinPanel: () => {},
      openDeleteConfirmModal: (cfg) => { confirmCfg = cfg; },
      showToast: (msg, tone) => { toasts.push({ msg, tone }); },
    };
    const fns = [
      "isSystemFolderParentId",
      "isActiveSystemFolderParentId",
      "collectFolderSubtreeIds",
      "collectUserFolderQuestionIds",
      "buildUserFolderChildMap",
      "buildUserFolderTreeNodesForParent",
      "buildUserFolderTreeNodes",
      "getFolderTreeRoots",
      "moveUserFolderRootsToTrash",
      "moveDetachedFoldersToTrash",
      "confirmDeleteDetachedFolders",
    ].map((n) => functionSource(html, n));
    fns.forEach((f, idx) => assert.ok(f, `缺少函数 ${idx}`));
    vm.runInNewContext(fns.join("\n\n"), ctx);

    assert.match(html, /node\.id === 'group:detached'[\s\S]{0,800}confirmDeleteDetachedFolders\(\)/);
    ctx.confirmDeleteDetachedFolders();
    assert.ok(confirmCfg, "右键清空「原资料已归档」应弹出确认框");
    assert.match(confirmCfg.summary, /2 组文件夹（共 3 个节点）/);
    await confirmCfg.onConfirm();

    const remaining = JSON.parse(store.get("eagle_user_folders_v1"));
    assert.deepEqual(remaining.map((x) => x.id), ["uf_root"], "只保留正常根文件夹");
    const trash = JSON.parse(store.get("eagle_trash_v1"));
    assert.equal(trash.folders.length, 2, "两组孤儿文件夹子树均已进入回收站");
    const foldersSection = ctx.getFolderTreeRoots().find((r) => r.id === "section:folders");
    assert.ok(!foldersSection.children.some((c) => c.id === "group:detached"), "清空后「原资料已归档」分组应从目录树消失");
    assert.equal(ctx.folderTreeState.activeId, "all", "当前激活节点为 group:detached 时应自动切回全部");
    assert.equal(toasts[0]?.tone, "info");
  });
});
