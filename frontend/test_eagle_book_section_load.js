"use strict";
// Eagle 后台补拉刷新与教材章节按需补全回归测试：
//   1. 后台补拉完成时即使中途改过筛选（如点击「全部题库」或教材小节），
//      refreshLibraryAfterBackgroundLoad 仍须刷新文件夹树与总数，不能因提前 return 冻在 150 / 每节 1 题；
//   2. 点击或展开教材「章 / 栏目」（bookchapter / booksection）时也须触发整本教材的已入库补拉，
//      且补拉完成时若当前停留在 folderSections 筛选下，须去重入库并重算 applyFilters()；
//   3. getFolderTreeRoots 在后台补拉/按需加载期间对「全部题库」报 libraryTotalCount，
//      补完后恢复 questionsData.length。

const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const { eagleSource } = require("./test_eagle_source");

const html = eagleSource();

function fnBody(name) {
  const lines = html.split(/\r?\n/);
  const start = lines.findIndex((l) =>
    new RegExp(`^\\s*(async )?function ${name}\\(`).test(l)
  );
  assert.ok(start >= 0, `应能找到函数 ${name}`);
  const indent = lines[start].match(/^\s*/)[0].length;
  let end = -1;
  for (let i = start + 1; i < lines.length; i += 1) {
    if (new RegExp(`^\\s{${indent}}\\}\\s*$`).test(lines[i])) {
      end = i;
      break;
    }
  }
  assert.ok(end > start, `应能找到函数 ${name} 的结束`);
  return lines.slice(start, end + 1).join("\n");
}

function constLine(name) {
  const m = html.match(new RegExp(`^\\s*const ${name}\\s*=[^;]+;`, "m"));
  assert.ok(m, `应能找到常量 ${name}`);
  return m[0].trim();
}

test("Eagle 后台补拉与教材章节展开/点击补全行为", async (t) => {
  await t.test("1. refreshLibraryAfterBackgroundLoad 在 filterChanged 时仍刷新文件夹树与计数", () => {
    let applyFiltersCalls = 0;
    let renderFolderTreeCalls = 0;
    let smartCountCalls = 0;
    let inspectorCalls = 0;
    let sentinelCalls = 0;
    const context = {
      JSON,
      filterState: { folderType: "all" },
      libraryFilterSignature: JSON.stringify({ folderType: "" }),
      filteredQuestions: [],
      renderedQuestionCount: 0,
      currentViewMode: "card",
      libraryLoadIncomplete: null,
      document: { getElementById: () => ({ innerText: "" }) },
      applyFilters(opts) {
        applyFiltersCalls += 1;
        assert.equal(Boolean(opts && opts.preserveQuestionPosition), true);
      },
      computeFilteredQuestions: () => [{ id: "q1" }, { id: "q2" }],
      updateSmartFolderCounts() { smartCountCalls += 1; },
      updateFavoritesBadge() {},
      updateRecentViewBadges() {},
      updateBatchActionBar() {},
      renderFolderTree() { renderFolderTreeCalls += 1; },
      renderRightInspector() { inspectorCalls += 1; },
      renderLibraryLoadIncompleteNotice() {},
      updateChunkSentinelStatus() { sentinelCalls += 1; },
    };
    vm.createContext(context);
    vm.runInContext(fnBody("refreshLibraryAfterBackgroundLoad"), context);

    context.refreshLibraryAfterBackgroundLoad();

    assert.equal(applyFiltersCalls, 1, "筛选变化时仍要重跑 applyFilters");
    assert.equal(renderFolderTreeCalls, 1, "不能提前 return，必须重画左栏文件夹树");
    assert.equal(smartCountCalls, 1, "必须刷新侧栏计数");
    assert.equal(inspectorCalls, 1, "必须刷新右侧详情");
    assert.equal(sentinelCalls, 1, "必须更新底部状态条");
  });

  await t.test("2. 点击 bookchapter/booksection 与展开 book 均会按需补拉整本教材并去重刷新", async () => {
    const fetchUrls = [];
    const fetchedPageItems = [
      {
        id: "11111111-1111-4111-8111-111111111111",
        document_id: "book-guide",
        number: 1,
        question_type: "free_response",
        content: { stem: "例题1", section: "第8节 综合法 · 例题1", options: {}, figures: [] },
        published_at: "2026-12-01T00:00:00Z",
      },
      {
        id: "22222222-2222-4222-8222-222222222222",
        document_id: "book-guide",
        number: 2,
        question_type: "free_response",
        content: { stem: "例题2", section: "第8节 综合法 · 例题2", options: {}, figures: [] },
        published_at: "2026-12-01T00:00:00Z",
      },
      {
        id: "33333333-3333-4333-8333-333333333333",
        document_id: "book-guide",
        number: 3,
        question_type: "free_response",
        content: { stem: "例题3", section: "第8节 综合法 · 例题3", options: {}, figures: [] },
        published_at: "2026-12-01T00:00:00Z",
      },
    ];

    const sentinelEl = { innerText: "" };
    let applyFiltersCalls = 0;
    let renderFolderTreeCalls = 0;
    let pendingEnsurePromise = null;

    const context = {
      Map,
      Set,
      Array,
      Object,
      Number,
      String,
      Boolean,
      Math,
      JSON,
      Promise,
      API_BASE: "",
      encodeURIComponent,
      window: { location: { href: "http://127.0.0.1:8768/library" }, event: null },
      document: {
        getElementById(id) {
          if (id === "chunkSentinel") return sentinelEl;
          return null;
        },
      },
      console,
      papersData: [
        { id: "book-guide", name: "高中数学思想方法导引", materialType: "book", published: 3 },
      ],
      questionsData: [
        {
          id: "11111111-1111-4111-8111-111111111111",
          documentId: "book-guide",
          number: 1,
          section: "第8节 综合法 · 例题1",
        },
      ],
      loadedSourceQuestionIds: new Set(),
      pendingLocateQuestionId: null,
      favoritesSet: new Set(),
      folderReadingPositions: new Map(),
      folderTreeState: { activeId: "all", expanded: new Set() },
      folderNodeRegistry: new Map([
        ["book:book-guide", { id: "book:book-guide", type: "book", label: "高中数学思想方法导引", paperId: "book-guide" }],
        [
          "bookchap:book-guide:g_8",
          {
            id: "bookchap:book-guide:g_8",
            type: "bookchapter",
            paperId: "book-guide",
            chapterNo: null,
            chapterGroupName: "第8节 综合法",
          },
        ],
        [
          "booksec:book-guide:g_8:ex",
          {
            id: "booksec:book-guide:g_8:ex",
            type: "booksection",
            paperId: "book-guide",
            chapterNo: null,
            chapterGroupName: "第8节 综合法",
            sectionName: "例题",
            sectionMatchMode: "sub",
          },
        ],
      ]),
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
      },
      async fetch(url) {
        fetchUrls.push(url);
        return {
          ok: true,
          async json() {
            return { total: fetchedPageItems.length, items: fetchedPageItems };
          },
        };
      },
      convertLibraryListItem(item) {
        return {
          id: String(item.id),
          documentId: String(item.document_id),
          number: item.number,
          section: (item.content && item.content.section) || "",
        };
      },
      updateSmartFolderCounts() {},
      renderFolderTree() { renderFolderTreeCalls += 1; },
      renderRightInspector() {},
      renderInlineActiveChips() {},
      updateFavoritesBadge() {},
      expandFolderAncestors() {},
      writeExpandedFolderNodes() {},
      ensureExpandedFolderInView() {},
      applyFilters() { applyFiltersCalls += 1; },
      showToast() {},
      revealLocatedQuestion() {},
    };
    vm.createContext(context);
    vm.runInContext(constLine("_documentLoadInFlight"), context);
    vm.runInContext(fnBody("upsertLibraryItemsById"), context);
    vm.runInContext(fnBody("ensureDocumentQuestionsLoaded"), context);
    vm.runInContext(fnBody("ensurePaperFolderQuestionsLoaded"), context);
    vm.runInContext(fnBody("toggleFolderNode"), context);
    vm.runInContext(fnBody("applyFolderNode"), context);

    const origEnsure = context.ensureDocumentQuestionsLoaded;
    context.ensureDocumentQuestionsLoaded = function (...args) {
      pendingEnsurePromise = origEnsure.apply(this, args);
      return pendingEnsurePromise;
    };

    // 2a. 点击 booksection（例题）时只加载了 1 题（published=3），必须触发补拉并在回到内存后重跑 applyFilters
    context.applyFolderNode("booksec:book-guide:g_8:ex");
    assert.ok(pendingEnsurePromise, "点击教材小节时缺题必须触发 ensureDocumentQuestionsLoaded");
    await pendingEnsurePromise;
    assert.equal(fetchUrls.length, 1, "应拉取该本教材的已入库分页接口");
    assert.match(fetchUrls[0], /document=book-guide/, "请求必须带 document=book-guide");
    assert.equal(context.questionsData.length, 3, "补拉后应去重合并为全部 3 道题");
    assert.ok(applyFiltersCalls >= 2, "补拉完成后应对当前 folderSections 视图重新 applyFilters()");
    assert.ok(renderFolderTreeCalls >= 2, "补拉完成后必须重画左栏树");

    // 2b. 若另一本书只载入 1 题，点击 bookchapter 或展开 book 同样触发补拉
    context.papersData.push({ id: "book-2", name: "第二本书", materialType: "book", published: 5 });
    context.questionsData.push({ id: "b2-q1", documentId: "book-2", number: 1, section: "第1节 · 例题1" });
    context.folderNodeRegistry.set("book:book-2", { id: "book:book-2", type: "book", label: "第二本书", paperId: "book-2" });
    context.folderNodeRegistry.set("bookchap:book-2:g_1", {
      id: "bookchap:book-2:g_1",
      type: "bookchapter",
      paperId: "book-2",
      chapterNo: null,
      chapterGroupName: "第1节",
    });

    pendingEnsurePromise = null;
    context.applyFolderNode("bookchap:book-2:g_1");
    assert.ok(pendingEnsurePromise, "点击教材章节（bookchapter）时缺题也必须触发补拉");
    await pendingEnsurePromise;

    pendingEnsurePromise = null;
    context.toggleFolderNode("book:book-2");
    assert.ok(pendingEnsurePromise, "展开未载全的教材节点时也必须触发补拉");
    await pendingEnsurePromise;
  });

  await t.test("3. getFolderTreeRoots 在后台补拉期间显示 libraryTotalCount，完成后用 questionsData.length", () => {
    const context = {
      Map,
      Set,
      Array,
      Object,
      Number,
      String,
      Boolean,
      Math,
      JSON,
      questionsData: Array.from({ length: 150 }, (_, i) => ({ id: "q-" + i })),
      papersData: [],
      favoritesSet: new Set(),
      tagCatalogue: [],
      libraryBackgroundPending: true,
      libraryOnDemandMode: false,
      libraryTotalCount: 645,
      filterState: { smartFilter: "", recentWindow: "", recentOnlyOneNote: false },
      getHeartIconSvg: () => "♥",
      readPreferredRecentWindow: () => "30d",
      countRecentViewedQuestions: () => 0,
      recentWindowLabel: () => "近 30 天",
      buildQuestionTagIndexMap: () => new Map(),
      buildTagTreeNodes: () => [],
      countQuestionsForTagIdSet: () => 0,
      resolveFolderSortMode: () => "time_desc",
      getExplicitFolderSortMode: () => null,
      sortFolderTreeNodes: (x) => x,
      readCustomSmartFolders: () => [],
      buildCustomSmartFolderTreeNodes: () => [],
      buildPlacedDocTreeNodesForParent: () => [],
      buildUserFolderTreeNodes: () => [],
      buildPaperTreeNodes: () => [],
      buildUserFolderTreeNodesForParent: () => [],
      buildTextbookTreeNodes: () => [],
      readUserFolders: () => [],
      folderIconFor: () => "📁",
    };
    vm.createContext(context);
    vm.runInContext(fnBody("getFolderTreeRoots"), context);

    const duringRoots = context.getFolderTreeRoots();
    assert.equal(duringRoots.find((r) => r.id === "all").count, 645, "后台补拉期间全部题库计数应为服务端总数");
    assert.equal(duringRoots.find((r) => r.id === "section:folders").count, 645);

    context.libraryBackgroundPending = false;
    context.questionsData = Array.from({ length: 645 }, (_, i) => ({ id: "q-" + i }));
    const afterRoots = context.getFolderTreeRoots();
    assert.equal(afterRoots.find((r) => r.id === "all").count, 645);
  });
});
