"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const fs = require("node:fs");
const path = require("node:path");
const { eagleSource, functionSource } = require("./test_eagle_source");

const html = eagleSource();
const utilsSrc = fs.readFileSync(path.join(__dirname, "eagle", "workbench-utils.js"), "utf8");
const folderSrc = fs.readFileSync(path.join(__dirname, "eagle", "workbench-folder.js"), "utf8");

function buildEnv(options = {}) {
  const menuEl = { innerHTML: "" };
  const fetchCalls = [];
  const toasts = [];
  const ensuredDocs = [];
  const ensuredRecent = [];
  const releases = [];

  const papersData = options.papersData || [];
  const questionsData = (options.questionsData || []).slice();
  const tagCatalogue = options.tagCatalogue || [];
  const userFolders = options.userFolders || [];
  const customSmartFolders = options.customSmartFolders || [];
  const docOverrides = options.docOverrides || {};
  const docPlacements = options.docPlacements || {};
  const favoritesSet = new Set(options.favorites || []);
  const selectedQuestionIds = new Set(options.selected || ["preselected-only"]);

  const ctx = {
    Map,
    Set,
    Date,
    Math,
    Array,
    Object,
    Number,
    String,
    Boolean,
    JSON,
    RegExp,
    console,
    API_BASE: "",
    ONE_NOTE_OPEN_STEPS: [{ title: "open", detail: "open" }],
    ONE_NOTE_CREATE_STEPS: [{ title: "create", detail: "create" }],
    MAX_FOLDER_DEPTH: 8,
    VALID_FOLDER_SORT_MODES: new Set(["time_desc", "time_asc", "name", "count_desc", "manual"]),
    currentPaperSort: "time_desc",
    folderSortModes: {},
    activeContextMenuPaperId: null,
    activeContextMenuSortTargetId: null,
    usageBatchesCache: [],
    randomShuffleSeed: 1,
    libraryTotalCount: options.libraryTotalCount != null ? options.libraryTotalCount : questionsData.length,
    libraryBackgroundPending: Boolean(options.libraryBackgroundPending),
    libraryOnDemandMode: Boolean(options.libraryOnDemandMode),
    loadedSourceQuestionIds: new Set(),
    papersData,
    questionsData,
    tagCatalogue,
    favoritesSet,
    selectedQuestionIds,
    filteredQuestions: [],
    filterState: Object.assign(
      {
        keyword: "",
        paperId: "",
        paperName: "",
        chapter: "",
        smartFilter: "",
        recentWindow: "30d",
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
      options.filterState || {}
    ),
    folderNodeRegistry: new Map(),
    folderParentRegistry: new Map(),
    textbookChapterOf: new Map(),
    textbookSectionOf: new Map(),
    folderTreeState: { expanded: new Set(["section:folders", "section:tags", "section:custom", "group:papers", "group:books", "group:knowledge", "group:method"]), activeId: "all", search: "" },
    window: { innerWidth: 1280, innerHeight: 800, location: { href: "http://127.0.0.1:8000/library" } },
    document: {
      getElementById: (id) => (id === "eagleContextMenu" ? menuEl : null),
    },
    localStorage: {
      getItem: () => null,
      setItem: () => {},
    },
    escapeHtml: (v) => String(v == null ? "" : v).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"),
    escapeInlineJsArg: (v) => String(v || "").replace(/\\/g, "\\\\").replace(/'/g, "\\'"),
    getHeartIconSvg: () => "♥",
    positionEagleContextMenu: () => {},
    hideEagleContextMenu: () => {},
    resolveContextSortTargetId: (id) => id,
    treeSortMenuBlock: () => "<div>排序方式</div>",
    eagleMenuFlyout: ({ title, itemsHtml }) => `<div>${title}${itemsHtml}</div>`,
    folderDescendantMenu: () => "",
    getFolderParentDepth: () => 1,
    treeTagHasOwnQuestions: () => true,
    trashTotalCount: () => 0,
    readUserFolders: () => userFolders,
    readUserFoldersCached: () => userFolders,
    readCustomSmartFolders: () => customSmartFolders,
    readDocFolderOverrides: () => docOverrides,
    readDocFolderOverridesCached: () => docOverrides,
    readDocPlacements: () => docPlacements,
    readRecentQuestions: () => options.recentLocal || [],
    resolveDateFilterRange: () => null,
    questionPublishedMs: () => 0,
    questionMatchesKeyword: (q, kw) => String(q.rawStem || "").includes(kw),
    questionMatchesTagAgePreset: () => true,
    isQuestionUsedWithinDays: () => false,
    isQuestionUncategorized: () => false,
    buildCategorizedQuestionIdSet: () => new Set(),
    hasQuestionOneNote: (q) => Boolean(q && q.onenote && (q.onenote.page_id || q.onenote.url)),
    oneNoteBusyBlocked: () => false,
    showOneNoteBusy: () => 1,
    hideOneNoteBusy: () => {},
    refreshOneNoteFilterAndCounts: () => {},
    releaseAppTopmostForExternalApp: () => releases.push("release"),
    showToast: (msg, kind) => toasts.push({ msg, kind }),
    assignTextbookChapters: () => {
      if (options.assignTextbookChapters) options.assignTextbookChapters(ctx);
    },
    chapterOfQuestion: (q) => (q._chapterNo != null ? q._chapterNo : null),
    sectionOfQuestion: (q) => (q._tocSection != null ? q._tocSection : null),
    parseBookSectionParts: (raw) => {
      const s = String(raw || "");
      const idx = s.indexOf(" · ");
      if (idx > 0) return { isCompound: true, groupName: s.slice(0, idx), subName: s.slice(idx + 3) };
      return { isCompound: false, groupName: "", subName: s };
    },
    getEffectiveDocParentId: (docId, mtype) => {
      const p = docPlacements[String(docId)];
      if (p && p.parentId) return p.parentId;
      return mtype === "book" ? "group:books" : "group:papers";
    },
    ensureDocumentQuestionsLoaded: async (docId, paper, wantTotal, opts) => {
      ensuredDocs.push({ docId, wantTotal, opts });
      if (options.onEnsureDoc) return await options.onEnsureDoc(docId, ctx);
      return { ok: true, loadError: "" };
    },
    ensureRecentViewedLoaded: async (win, opts) => {
      ensuredRecent.push({ win, opts });
      if (options.onEnsureRecent) await options.onEnsureRecent(win, opts, ctx);
    },
    convertLibraryListItem: (item, idx) => ({
      id: String(item.id),
      documentId: String(item.document_id || ""),
      questionNumber: item.number || idx + 1,
      rawStem: (item.content && item.content.stem) || "",
      tags: Array.isArray(item.tags) ? item.tags : [],
      onenote: item.onenote || null,
      lastViewedMs: item.last_viewed_ms || 0,
      viewCount: item.view_count || 0,
    }),
    fetch: async (url, opts) => {
      fetchCalls.push({ url, opts });
      if (options.onFetch) return await options.onFetch(url, opts, ctx);
      return {
        ok: true,
        json: async () => ({
          ok: true,
          date: "2026-12-02",
          onenote: { page_id: "new-page", attempts: [{ label: "今天 笔记", outline_id: "o1" }] },
          records: {},
        }),
      };
    },
  };

  vm.createContext(ctx);

  // 1. Load recent-window & tag-collection helpers from workbench-utils.js
  const utilsStart = utilsSrc.indexOf("const EAGLE_RECENT_WINDOW_KEY");
  const utilsEnd = utilsSrc.indexOf("function isEditableKeyTarget");
  vm.runInContext(utilsSrc.slice(utilsStart, utilsEnd), ctx);
  vm.runInContext(functionSource(utilsSrc, "collectTagIds"), ctx);

  // 2. Load folder matching helpers from workbench-folder.js
  for (const name of [
    "treeMenuHeader",
    "treeMenuItem",
    "treeMenuDivider",
    "folderSectionMatchesForSpec",
    "folderMatchesQuestionForSpec",
    "isQuestionInDocFolder",
    "collectMountedSubfolderQuestionIds",
    "collectFolderSubtreeIds",
  ]) {
    vm.runInContext(functionSource(folderSrc, name), ctx);
  }

  vm.runInContext("let oneNoteReturnQuestions = null;", ctx);

  // 3. Load targeted functions from workbench.js (via eagleSource)
  for (const name of [
    "upsertLibraryItemsById",
    "openEagleContextMenu",
    "handleFolderTreeContextMenu",
    "goOneNote",
    "prepareOneNoteReturn",
    "openOneNotePage",
    "startOneNoteAttempt",
    "openOneNotePractice",
    "resolveFolderTreeNode",
    "buildFolderNodeFilterSpec",
    "collectFolderNodeDocumentIds",
    "fetchAndUpsertLibrarySlice",
    "fetchMissingLibraryQuestionsByIds",
    "ensureFolderNodeQuestionsLoaded",
    "resolveFolderNodeQuestions",
    "openFolderNodeOneNote",
    "openFolderOneNotePractice",
    "questionMatchesFilterSpec",
    "questionTargetTagsForSpec",
    "questionRelevantTagTimeMs",
    "buildFilterMembershipCache",
    "sortQuestionsForSpec",
    "collectDocFolderQuestionIds",
    "collectUserFolderQuestionIds",
  ]) {
    const body = functionSource(html, name);
    assert.ok(body, `应能取到 ${name}`);
    vm.runInContext(body, ctx);
  }

  return { ctx, menuEl, fetchCalls, toasts, ensuredDocs, ensuredRecent, releases };
}

test("左栏所有带题文件夹节点右键都显示「去 OneNote 做题」，非题目容器不显示", () => {
  const { ctx, menuEl } = buildEnv({
    papersData: [
      { id: "p1", name: "2025 测试卷", published: 2, materialType: "exam" },
      { id: "b1", name: "人教A版必修第一册", published: 2, materialType: "book" },
    ],
    userFolders: [{ id: "uf1", name: "我的错题", parentId: null, questionIds: [] }],
    customSmartFolders: [{ id: "csf1", name: "高频导数", parentId: null, filter: {} }],
  });

  const nodes = [
    { id: "all", type: "all", label: "全部题库", children: [] },
    { id: "smart:favorites", type: "smart", smartKey: "favorites", label: "我收藏的试题", children: [] },
    { id: "smart:recent", type: "smart", smartKey: "recent", label: "最近浏览", children: [] },
    { id: "userfolder:uf1", type: "userfolder", folderId: "uf1", label: "我的错题", children: [] },
    { id: "paper:p1", type: "paper", paperId: "p1", label: "2025 测试卷", children: [] },
    { id: "book:b1", type: "book", paperId: "b1", label: "必修第一册", children: [] },
    { id: "bookchap:b1:1", type: "bookchapter", paperId: "b1", chapterNo: 1, label: "第1章", children: [] },
    { id: "booksec:b1:1:1", type: "booksection", paperId: "b1", chapterNo: 1, sectionName: "1.1 集合", label: "1.1 集合", children: [] },
    { id: "custom:csf1", type: "custom", customId: "csf1", label: "高频导数", children: [] },
    { id: "tag:t1", type: "tag", tagId: "t1", tagKind: "knowledge", label: "函数", children: [] },
    { id: "group:papers", type: "group", label: "试卷", children: [{ id: "paper:p1", type: "paper", paperId: "p1" }] },
    { id: "group:knowledge", type: "group", label: "知识点", children: [{ id: "tag:t1", type: "tag", tagId: "t1" }] },
  ];
  nodes.forEach((n) => ctx.folderNodeRegistry.set(n.id, n));

  const fakeEvt = { preventDefault() {}, stopPropagation() {}, clientX: 50, clientY: 50 };
  for (const n of nodes) {
    menuEl.innerHTML = "";
    ctx.handleFolderTreeContextMenu(fakeEvt, n.id);
    assert.match(menuEl.innerHTML, /去 OneNote 做题/, `${n.id} 右键必须包含「去 OneNote 做题」`);
    assert.match(menuEl.innerHTML, /openFolderNodeOneNote\(/, `${n.id} 必须绑定 openFolderNodeOneNote`);
  }

  const nonFolderNodes = [
    { id: "trash:root", type: "trash", label: "回收站", children: [] },
    { id: "section:folders", type: "section", sectionKind: "folders", label: "文件夹", children: [] },
    { id: "section:tags", type: "section", sectionKind: "tags", label: "标签", children: [] },
    { id: "section:custom", type: "section", sectionKind: "custom", label: "智能文件夹", children: [] },
    { id: "action:community", type: "action", actionKey: "community", label: "资源社区", children: [] },
  ];
  nonFolderNodes.forEach((n) => ctx.folderNodeRegistry.set(n.id, n));
  for (const n of nonFolderNodes) {
    menuEl.innerHTML = "";
    ctx.handleFolderTreeContextMenu(fakeEvt, n.id);
    assert.doesNotMatch(menuEl.innerHTML, /去 OneNote 做题/, `${n.id} 不应包含「去 OneNote 做题」`);
  }
});

test("各类文件夹节点统一视作特殊多选：按排序解析 ids 并直接进 OneNote", async () => {
  const { ctx, fetchCalls, toasts } = buildEnv({
    papersData: [
      { id: "p1", name: "一模试卷", published: 2, materialType: "exam" },
      { id: "b1", name: "必修一", published: 3, materialType: "book" },
    ],
    questionsData: [
      { id: "q1", documentId: "p1", questionNumber: 2, tags: [{ id: "t_child", needsReview: false }], difficultyStars: 5 },
      { id: "q2", documentId: "p1", questionNumber: 1, tags: [{ id: "t_root", needsReview: false }], difficultyStars: 2 },
      { id: "q3", documentId: "b1", questionNumber: 1, _chapterNo: 1, section: "1.1 集合", tags: [{ id: "t_candidate", needsReview: true }], difficultyStars: 3 },
      { id: "q4", documentId: "b1", questionNumber: 2, _chapterNo: 1, section: "1.2 集合关系", tags: [], difficultyStars: 4 },
      { id: "q5", documentId: "b1", questionNumber: 3, _chapterNo: 2, section: "2.1 不等式", tags: [], difficultyStars: 1 },
    ],
    tagCatalogue: [
      { id: "t_root", name: "函数", kind: "knowledge", parent_ids: [], active: true },
      { id: "t_child", name: "单调性", kind: "knowledge", parent_ids: ["t_root"], active: true },
      { id: "t_candidate", name: "待审核", kind: "knowledge", parent_ids: [], active: true },
    ],
    userFolders: [{ id: "uf1", name: "子夹", parentId: null, questionIds: ["q4", "q1"] }],
    customSmartFolders: [{ id: "csf1", name: "难题", parentId: null, filter: { difficultyMinStar: 4, sortBy: "difficulty" } }],
    favorites: ["q2", "q5"],
  });

  // 1. 试卷节点按当前 questionNumber 顺序收集并进入 practice
  ctx.folderNodeRegistry.set("paper:p1", { id: "paper:p1", type: "paper", paperId: "p1", label: "一模试卷", children: [] });
  await ctx.openFolderNodeOneNote("paper:p1");
  assert.equal(fetchCalls.at(-1).url, "/api/library/onenote/practice");
  assert.deepEqual(JSON.parse(fetchCalls.at(-1).opts.body), { ids: ["q2", "q1"] });

  // 2. 标签节点含子标签，且忽略 needsReview 候选标签
  ctx.folderNodeRegistry.set("tag:t_root", {
    id: "tag:t_root",
    type: "tag",
    tagId: "t_root",
    children: [{ id: "tag:t_child", type: "tag", tagId: "t_child", children: [] }],
  });
  await ctx.openFolderNodeOneNote("tag:t_root");
  assert.deepEqual(JSON.parse(fetchCalls.at(-1).opts.body), { ids: ["q2", "q1"] });

  // 3. 教材章节节点只取对应章
  ctx.folderNodeRegistry.set("bookchap:b1:1", {
    id: "bookchap:b1:1",
    type: "bookchapter",
    paperId: "b1",
    chapterNo: 1,
    children: [],
  });
  await ctx.openFolderNodeOneNote("bookchap:b1:1");
  assert.deepEqual(JSON.parse(fetchCalls.at(-1).opts.body), { ids: ["q3", "q4"] });

  // 4. 智能文件夹按自身保存的筛选和排序（难度倒序）解析
  ctx.folderNodeRegistry.set("custom:csf1", { id: "custom:csf1", type: "custom", customId: "csf1", children: [] });
  await ctx.openFolderNodeOneNote("custom:csf1");
  assert.deepEqual(JSON.parse(fetchCalls.at(-1).opts.body), { ids: ["q1", "q4"] });

  // 5. 我收藏的试题
  await ctx.openFolderNodeOneNote("smart:favorites");
  assert.deepEqual(JSON.parse(fetchCalls.at(-1).opts.body), { ids: ["q2", "q5"] });

  // 6. 勾选集合和当前筛选全程未受影响
  assert.deepEqual(Array.from(ctx.selectedQuestionIds), ["preselected-only"]);
  assert.equal(ctx.filterState.folderType, "all");
  assert.equal(toasts.filter((t) => t.kind === "error").length, 0);
});

test("数量边界：0 题提示空、1 题直接走单题笔记、超 50 题提示上限且不发请求", async () => {
  const manyQuestions = Array.from({ length: 51 }, (_, i) => ({
    id: `q-big-${i + 1}`,
    documentId: "p-big",
    questionNumber: i + 1,
    tags: [],
  }));
  const { ctx, fetchCalls, toasts } = buildEnv({
    papersData: [
      { id: "p-empty", name: "空卷", published: 0, materialType: "exam" },
      { id: "p-one-new", name: "单题未绑定", published: 1, materialType: "exam" },
      { id: "p-one-linked", name: "单题已绑定", published: 1, materialType: "exam" },
      { id: "p-big", name: "大卷", published: 51, materialType: "exam" },
    ],
    questionsData: [
      { id: "q-one-new", documentId: "p-one-new", questionNumber: 1 },
      { id: "q-one-linked", documentId: "p-one-linked", questionNumber: 1, onenote: { page_id: "existing-page" } },
      ...manyQuestions,
    ],
  });

  // 0 题
  const okEmpty = await ctx.openFolderNodeOneNote("paper:p-empty");
  assert.equal(okEmpty, false);
  assert.equal(fetchCalls.length, 0);
  assert.match(toasts.at(-1).msg, /暂无可做题/);

  // 1 题（未关联过 -> 走单题 attempt 创建，不走 practice）
  const okOneNew = await ctx.openFolderNodeOneNote("paper:p-one-new");
  assert.equal(okOneNew, true);
  assert.equal(fetchCalls.at(-1).url, "/api/library/q-one-new/onenote/attempt");

  // 1 题（已关联过 -> 走单题 open 打开原笔记）
  const okOneLinked = await ctx.openFolderNodeOneNote("paper:p-one-linked");
  assert.equal(okOneLinked, true);
  assert.equal(fetchCalls.at(-1).url, "/api/library/q-one-linked/onenote/open?wait=1");

  // > 50 题
  const countBefore = fetchCalls.length;
  const okBig = await ctx.openFolderNodeOneNote("paper:p-big");
  assert.equal(okBig, false);
  assert.equal(fetchCalls.length, countBefore);
  assert.match(toasts.at(-1).msg, /51.*最多支持 50 题/);
});

test("未加载完成的资料先静默补拉再进入 OneNote；加载失败时中止而不误报空", async () => {
  const { ctx, fetchCalls, ensuredDocs, toasts } = buildEnv({
    papersData: [
      { id: "p-lazy", name: "未加载试卷", published: 2, materialType: "exam" },
      { id: "p-fail", name: "失败试卷", published: 2, materialType: "exam" },
    ],
    questionsData: [],
    onEnsureDoc: async (docId, env) => {
      if (docId === "p-lazy") {
        env.questionsData.push(
          { id: "ql-1", documentId: "p-lazy", questionNumber: 1 },
          { id: "ql-2", documentId: "p-lazy", questionNumber: 2 }
        );
        return { ok: true, loadError: "" };
      }
      return { ok: false, loadError: "HTTP 500" };
    },
  });

  const okLazy = await ctx.openFolderNodeOneNote("paper:p-lazy");
  assert.equal(okLazy, true);
  assert.equal(ensuredDocs[0].docId, "p-lazy");
  assert.equal(ensuredDocs[0].opts.silentSentinel, true);
  assert.deepEqual(JSON.parse(fetchCalls.at(-1).opts.body), { ids: ["ql-1", "ql-2"] });

  const callsBeforeFail = fetchCalls.length;
  const toastsBeforeFail = toasts.length;
  const okFail = await ctx.openFolderNodeOneNote("paper:p-fail");
  assert.equal(okFail, false);
  assert.equal(fetchCalls.length, callsBeforeFail);
  assert.equal(toasts.length, toastsBeforeFail, "失败时不应再追加「暂无可做题」误导提示");
});

test("仅挂在 group:papers 下的自建文件夹不会误匹配全库题目", async () => {
  const { ctx, fetchCalls } = buildEnv({
    papersData: [],
    questionsData: [
      { id: "q-in", documentId: "other", questionNumber: 1 },
      { id: "q-out", documentId: "other", questionNumber: 2 },
    ],
    userFolders: [{ id: "uf-sub", name: "仅此子夹", parentId: "group:papers", questionIds: ["q-in"] }],
  });
  ctx.folderNodeRegistry.set("group:papers", {
    id: "group:papers",
    type: "group",
    label: "试卷",
    children: [{ id: "userfolder:uf-sub", type: "userfolder", folderId: "uf-sub", children: [] }],
  });

  await ctx.openFolderNodeOneNote("group:papers");
  assert.equal(fetchCalls.at(-1).url, "/api/library/q-in/onenote/attempt");
});

test("最近浏览、小节与未全量载入的自建夹/标签均能补齐并按顺序进 OneNote", async () => {
  const uuid1 = "11111111-1111-4111-8111-111111111111";
  const uuid2 = "22222222-2222-4222-8222-222222222222";
  const now = Date.now();
  const { ctx, fetchCalls, ensuredRecent } = buildEnv({
    libraryTotalCount: 100,
    libraryBackgroundPending: true,
    papersData: [{ id: "b1", name: "导引", published: 2, materialType: "book" }],
    questionsData: [
      { id: "qr-old", documentId: "b1", questionNumber: 1, section: "第1讲 · 例题", lastViewedMs: now - 3600000, onenote: { page_id: "p1", last_active_at: new Date(now - 3600000).toISOString() } },
      { id: "qr-new", documentId: "b1", questionNumber: 2, section: "第1讲 · 例题", lastViewedMs: now - 1000, onenote: { page_id: "p2", last_active_at: new Date(now - 1000).toISOString() } },
    ],
    userFolders: [{ id: "uf-lazy", name: "延迟夹", parentId: null, questionIds: [uuid1, uuid2] }],
    tagCatalogue: [{ id: "t-lazy", name: "导数", kind: "knowledge", parent_ids: [], active: true }],
    filterState: { smartFilter: "recent", recentWindow: "7d", recentOnlyOneNote: true },
    onFetch: async (url) => {
      if (url.startsWith("/api/library?ids=")) {
        return {
          ok: true,
          json: async () => ({
            items: [
              { id: uuid2, number: 1, content: { stem: "题1" }, tags: [] },
              { id: uuid1, number: 2, content: { stem: "题2" }, tags: [] },
            ],
          }),
        };
      }
      if (url.startsWith("/api/library?tag_any=")) {
        return {
          ok: true,
          json: async () => ({
            items: [
              { id: "qt-1", number: 1, content: { stem: "标1" }, tags: [{ id: "t-lazy", needs_review: false }] },
              { id: "qt-2", number: 2, content: { stem: "标2" }, tags: [{ id: "t-lazy", needs_review: false }] },
            ],
          }),
        };
      }
      return { ok: true, json: async () => ({ ok: true, date: "2026-12-02", records: {} }) };
    },
  });

  // 1. 最近浏览保留当前 7d + onlyOneNote 条件并按最近活动倒序
  await ctx.openFolderNodeOneNote("smart:recent");
  assert.deepEqual(JSON.parse(JSON.stringify(ensuredRecent[0])), { win: "7d", opts: { onlyOneNote: true } });
  assert.deepEqual(JSON.parse(fetchCalls.at(-1).opts.body), { ids: ["qr-new", "qr-old"] });

  // 2. 复合教材小节
  ctx.folderNodeRegistry.set("booksec:b1:g1:example", {
    id: "booksec:b1:g1:example",
    type: "booksection",
    paperId: "b1",
    chapterNo: null,
    chapterGroupName: "第1讲",
    sectionName: "例题",
    sectionMatchMode: "sub",
    children: [],
  });
  await ctx.openFolderNodeOneNote("booksec:b1:g1:example");
  assert.deepEqual(JSON.parse(fetchCalls.at(-1).opts.body), { ids: ["qr-old", "qr-new"] });

  // 3. 后台尚未加载完时，自建夹按 UUID 补全
  await ctx.openFolderNodeOneNote("userfolder:uf-lazy");
  assert.match(fetchCalls.at(-2).url, /\/api\/library\?ids=/);
  assert.deepEqual(JSON.parse(fetchCalls.at(-1).opts.body), { ids: [uuid2, uuid1] });

  // 4. 后台尚未加载完时，标签夹按 tag_any 补全
  await ctx.openFolderNodeOneNote("tag:t-lazy");
  assert.match(fetchCalls.at(-2).url, /\/api\/library\?tag_any=t-lazy/);
  assert.deepEqual(JSON.parse(fetchCalls.at(-1).opts.body), { ids: ["qt-1", "qt-2"] });
});
