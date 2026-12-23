"use strict";
// Eagle 大一统数据驱动文件夹树测试：
//   1. 8 层深度上限（8 层允许，第 9 层拒绝）
//   2. custom_tree_docs 启用后彻底跳过人教A版必修一硬编码表与「 · 」拆两层，直接按数据树渲染多级目录
//   3. doc_placements 允许将书本/试卷移入自建夹或根目录，父夹自动汇总题数，且可拖拽改位置/同级拖排并 Ctrl+Z 撤销
//   4. applyServerFoldersState 同步持久 doc_placements 与 custom_tree_docs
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

function createFakeEl(tagName = "div", rect = { top: 100, left: 0, width: 200, height: 40, right: 200, bottom: 140 }) {
  const classes = new Set();
  const attrs = new Map();
  let inner = "";
  let opSpans = [];
  const el = {
    tagName: String(tagName).toUpperCase(),
    children: [],
    parentNode: null,
    innerHTML: "",
    getBoundingClientRect() {
      return el.__rect || rect;
    },
    setAttribute(k, v) { attrs.set(String(k), String(v)); },
    getAttribute(k) { return attrs.has(String(k)) ? attrs.get(String(k)) : null; },
    appendChild(child) {
      el.children.push(child);
      child.parentNode = el;
      return child;
    },
    removeChild(child) {
      el.children = el.children.filter((c) => c !== child);
      child.parentNode = null;
      return child;
    },
    querySelector(sel) {
      if (String(sel).includes("ftree-drop-ops")) {
        return el.children.find((c) => String(c.className || "").includes("ftree-drop-ops")) || null;
      }
      return null;
    },
    querySelectorAll(sel) {
      if (String(sel).includes("span[data-op]")) return opSpans;
      return [];
    },
  };
  Object.defineProperty(el, "innerHTML", {
    get() { return inner; },
    set(v) {
      inner = String(v);
      opSpans = [];
      const re = /data-op="([^"]+)"/g;
      let m;
      while ((m = re.exec(inner))) {
        const span = createFakeEl("span");
        span.setAttribute("data-op", m[1]);
        span.className = "";
        opSpans.push(span);
      }
    },
  });
  el.className = "";
  el.classList = {
    add(...names) {
      names.forEach((n) => classes.add(String(n)));
      el.className = Array.from(classes).join(" ");
    },
    remove(...names) {
      names.forEach((n) => classes.delete(String(n)));
      el.className = Array.from(classes).join(" ");
    },
    contains(n) { return classes.has(String(n)); },
    toggle(n, force) {
      const key = String(n);
      const next = force === undefined ? !classes.has(key) : !!force;
      if (next) classes.add(key);
      else classes.delete(key);
      el.className = Array.from(classes).join(" ");
      return next;
    },
  };
  return el;
}

function createUnifiedTreeHarness(initialState = {}) {
  const store = new Map();
  const localStorage = {
    getItem(k) {
      return store.has(k) ? store.get(k) : null;
    },
    setItem(k, v) {
      store.set(k, String(v));
    },
    removeItem(k) {
      store.delete(k);
    },
  };
  if (initialState.userFolders) {
    localStorage.setItem("eagle_user_folders_v1", JSON.stringify(initialState.userFolders));
  }
  if (initialState.docPlacements) {
    localStorage.setItem("eagle_doc_placements_v1", JSON.stringify(initialState.docPlacements));
  }
  if (initialState.customTreeDocs) {
    localStorage.setItem("eagle_custom_tree_docs_v1", JSON.stringify(initialState.customTreeDocs));
  }
  if (initialState.sortModes) {
    localStorage.setItem("folder_sort_modes_v1", JSON.stringify(initialState.sortModes));
  }

  const folderTreeContainer = { innerHTML: "" };
  const toasts = [];
  const context = {
    Map,
    Set,
    Array,
    Object,
    Number,
    String,
    Boolean,
    Math,
    Date,
    JSON,
    RegExp,
    localStorage,
    console,
    setTimeout,
    clearTimeout,
    window: { innerWidth: 1280, innerHeight: 800 },
    document: {
      getElementById(id) {
        if (id === "folderTreeContainer") return folderTreeContainer;
        return null;
      },
      querySelectorAll() {
        return [];
      },
      createElement(tag) {
        return createFakeEl(tag);
      },
    },
    readDragPayload() {
      return (context.window && context.window.__eagleDragPayload) || null;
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
    getHeartIconSvg() {
      return "♥";
    },
    updateEagleAppMainMenuCounts() {},
    sortAndRenderPapers() {},
    renderRightInspector() {},
    renderInlineActiveChips() {},
    applyFilters() {},
    hideEagleContextMenu() {},
    showToast(msg, kind) {
      toasts.push({ msg, kind });
    },
    scheduleFoldersSync() {},
    writeExpandedFolderNodes() {},
    readRecentQuestions() {
      return [];
    },
    countQuestionsForFilterSpec() {
      return 0;
    },
    countQuestionsForTagIdSet() {
      return 0;
    },
    buildTagTreeNodes() {
      return [];
    },
    readCustomSmartFolders() {
      return [];
    },
    buildCustomSmartFolderTreeNodes() {
      return [];
    },
    USER_FOLDERS_STORAGE_KEY: "eagle_user_folders_v1",
    EAGLE_DOC_FOLDER_OVERRIDES_KEY: "eagle_doc_folder_overrides_v1",
    EAGLE_DOC_PLACEMENTS_KEY: "eagle_doc_placements_v1",
    EAGLE_CUSTOM_TREE_DOCS_KEY: "eagle_custom_tree_docs_v1",
    CUSTOM_SMART_FOLDERS_STORAGE_KEY: "eagle_custom_smart_folders",
    FOLDER_SORT_MODES_STORAGE_KEY: "folder_sort_modes_v1",
    EAGLE_TRASH_STORAGE_KEY: "eagle_trash_v1",
    EAGLE_LAST_FOLDER_KEY: "eagle_last_folder_v1",
    VALID_FOLDER_SORT_MODES: new Set(["time_desc", "time_asc", "name", "count_desc", "manual"]),
    FOLDER_UNDO_LIMIT: 40,
    folderOrganizeUndoStack: [],
    folderOrganizeRedoStack: [],
    _suppressFolderUndoCapture: false,
    _suppressFoldersSync: false,
    libraryFoldersRevision: 0,
    papersData: initialState.papersData || [],
    questionsData: initialState.questionsData || [],
    tagCatalogue: [],
    favoritesSet: new Set(),
    folderTreeState: {
      expanded: new Set(["section:folders", "group:books", "group:papers"]),
      activeId: "all",
      search: "",
    },
    folderNodeRegistry: new Map(),
    folderParentRegistry: new Map(),
    textbookChapterOf: new Map(),
    textbookSectionOf: new Map(),
    filterState: { userFolderId: "", smartFilter: "", folderPaperIds: [], paperId: "" },
    toasts,
    folderTreeContainer,
    API_BASE: "/api",
  };

  const snippets = [
    `let currentPaperSort = 'time_desc';`,
    `const VALID_FOLDER_SORT_MODES = new Set(['time_desc', 'time_asc', 'name', 'count_desc', 'manual']);`,
    `const FOLDER_SORT_ORDERS_MIRROR_KEY = 'eagle_folder_sort_orders_v1';`,
    fnBody("readFolderSortModes"),
    fnBody("writeFolderSortModes"),
    `let folderSortModes = readFolderSortModes();`,
    fnBody("getExplicitFolderSortMode"),
    fnBody("resolveFolderSortMode"),
    fnBody("setPaperSortMode"),
    fnBody("setFolderSortMode"),
    fnBody("applyServerFoldersState"),
    `const ZH_NUM_DIGITS = {'零':0,'〇':0,'一':1,'二':2,'两':2,'三':3,'四':4,'五':5,'六':6,'七':7,'八':8,'九':9};`,
    `const ZH_NUM_UNITS = {'十':10,'百':100,'千':1000};`,
    fnBody("parseChineseNumeral"),
    fnBody("normalizeLabelForNaturalSort"),
    fnBody("compareNaturalZhLabels"),
    fnBody("folderCreatedAtMs"),
    fnBody("formatFolderCreatedLabel"),
    fnBody("compareFolderTreeNodes"),
    fnBody("sortFolderTreeNodes"),
    fnBody("folderIconFor"),
    fnBody("isSystemFolderParentId"),
    fnBody("isActiveSystemFolderParentId"),
    fnBody("readFolderSortOrdersMirror"),
    fnBody("writeFolderSortOrdersMirror"),
    fnBody("updateFolderSortOrdersMirrorFromList"),
    fnBody("applyFolderSortOrdersMirror"),
    fnBody("readUserFolders"),
    fnBody("writeUserFolders"),
    fnBody("readDocFolderOverrides"),
    fnBody("writeDocFolderOverrides"),
    fnBody("readDocPlacements"),
    fnBody("writeDocPlacements"),
    fnBody("readCustomTreeDocs"),
    fnBody("writeCustomTreeDocs"),
    fnBody("isCustomTreeDoc"),
    fnBody("toggleDocCustomTree"),
    fnBody("canonicalDocNodeParentId"),
    fnBody("getEffectiveDocParentId"),
    `var MAX_FOLDER_DEPTH = 8;`,
    fnBody("isFolderDescendantOrSelf"),
    fnBody("getFolderParentDepth"),
    fnBody("getFolderSubtreeHeight"),
    fnBody("canPlaceFolderUnderParent"),
    fnBody("collectFolderSubtreeIds"),
    fnBody("cloneFolderJson"),
    fnBody("readLocalTrash"),
    fnBody("writeLocalTrash"),
    fnBody("snapshotFolderWorkspace"),
    fnBody("beginFolderUndo"),
    fnBody("commitFolderUndo"),
    fnBody("restoreFolderWorkspace"),
    fnBody("undoLastFolderOrganizeAction"),
    fnBody("redoLastFolderOrganizeAction"),
    fnBody("isQuestionInDocFolder"),
    fnBody("collectUserFolderQuestionIds"),
    fnBody("collectMountedSubfolderQuestionIds"),
    fnBody("collectDocFolderQuestionIds"),
    fnBody("buildUserFolderChildMap"),
    fnBody("buildUserFolderTreeNodesForParent"),
    fnBody("buildUserFolderTreeNodes"),
    fnBody("strongChapterAnchor"),
    fnBody("textbookGroupKey"),
    fnBody("parseBookSectionParts"),
    fnBody("isCompoundBookQuestions"),
    `const PEP_A_COMPULSORY_1_CHAPTERS = { 1: '第1章 集合与常用逻辑用语' };`,
    `const PEP_A_COMPULSORY_1_SECTIONS = [{ ch: 1, lo: 1, hi: 20, label: '1.1 集合的概念' }];`,
    fnBody("isPepACompulsory1Book"),
    fnBody("textbookChapterTitleOf"),
    fnBody("chapterOfQuestion"),
    fnBody("sectionOfQuestion"),
    fnBody("assignTextbookChapters"),
    fnBody("parseTextbookTitle"),
    fnBody("buildPaperTreeNodes"),
    fnBody("buildPlacedDocTreeNodesForParent"),
    fnBody("buildTextbookTreeNodes"),
    fnBody("getFolderTreeRoots"),
    fnBody("renderFolderTreeNode"),
    `function renderFolderTree() {
      const container = document.getElementById('folderTreeContainer');
      if (!container) return;
      folderNodeRegistry.clear();
      folderParentRegistry.clear();
      const roots = getFolderTreeRoots();
      const htmlOut = roots.map(r => renderFolderTreeNode(r, 0, null)).filter(Boolean).join('');
      container.innerHTML = htmlOut || '';
    }`,
    fnBody("resolveQuestionTextbookLeafInfo"),
    fnBody("togglePaperMaterialType"),
    fnBody("moveDocFolder"),
    fnBody("nextUnifiedSiblingSortOrder"),
    fnBody("reorderUnifiedSiblingNode"),
    fnBody("expandFolderAncestors"),
    fnBody("getUserFolderFullPath"),
    fnBody("moveUserFolderRootsToTrash"),
    fnBody("moveUserFolderToTrash"),
    fnBody("getFolderDropZoneFromEvent"),
    fnBody("clearFolderDropVisual"),
    fnBody("resolveFolderDropZone"),
    fnBody("ensureFolderDropOpPill"),
    fnBody("applyFolderDropVisual"),
    fnBody("normalizeUserFolderDropId"),
    fnBody("unionUserFoldersByDrag"),
    fnBody("intersectUserFoldersByDrag"),
    fnBody("canAcceptFolderDrop"),
    fnBody("handleFolderDrop"),
  ];

  vm.runInNewContext(snippets.join("\n\n"), context);
  return context;
}

test("Eagle 大一统数据驱动文件夹树", async (t) => {
  await t.test("1. MAX_FOLDER_DEPTH 为 8 层（8 层允许，第 9 层拒绝）", () => {
    const folders = [];
    for (let i = 1; i <= 8; i += 1) {
      folders.push({
        id: `uf_${i}`,
        name: `第${i}层`,
        parentId: i === 1 ? null : `uf_${i - 1}`,
        questionIds: [],
        createdAt: i,
      });
    }
    const ctx = createUnifiedTreeHarness({ userFolders: folders });
    assert.equal(ctx.MAX_FOLDER_DEPTH, 8);
    assert.equal(ctx.canPlaceFolderUnderParent(folders, null, "uf_7", false), true);
    assert.equal(ctx.canPlaceFolderUnderParent(folders, null, "uf_8", false), false);
  });

  await t.test("2. 书本启用 custom_tree_docs 后彻底跳过硬编码页码表与「 · 」拆分，直接渲染数据驱动多级目录", () => {
    const doc = {
      id: "pep_a1",
      name: "（A版）必修 第一册.pdf",
      filename: "（A版）必修 第一册.pdf",
      materialType: "book",
      published: 2,
      createdAt: new Date("2025-05-01"),
    };
    const qs = [
      { id: "q1", documentId: "pep_a1", section: "1.1 集合的概念", paperPage: 5, number: 1 },
      { id: "q2", documentId: "pep_a1", section: "思考", paperPage: 45, number: 2 },
    ];
    const folders = [
      { id: "uf_part1", name: "自定义篇一", parentId: "book:pep_a1", questionIds: [], createdAt: 10, sortOrder: 10 },
      { id: "uf_part2", name: "自定义篇二（空目录）", parentId: "book:pep_a1", questionIds: [], createdAt: 20, sortOrder: 0 },
      { id: "uf_sec1", name: "集合核心题型", parentId: "uf_part1", questionIds: ["q1"], createdAt: 30, sortOrder: 0 },
      { id: "uf_sub1", name: "题型1 · 子集计数", parentId: "uf_sec1", questionIds: ["q1", "q2"], createdAt: 40, sortOrder: 0 },
    ];
    const ctx = createUnifiedTreeHarness({
      papersData: [doc],
      questionsData: qs,
      userFolders: folders,
      customTreeDocs: ["pep_a1"],
      sortModes: { "book:pep_a1": "manual" },
    });
    ctx.renderFolderTree();

    const bookNode = ctx.folderNodeRegistry.get("book:pep_a1");
    assert.ok(bookNode, "应渲染教材节点");
    assert.deepEqual(
      Array.from(bookNode.children, (c) => c.label),
      ["自定义篇二（空目录）", "自定义篇一"],
      "应严格按 sortOrder 渲染自定义目录（含空目录），不走硬编码第1章/5章"
    );
    assert.equal(bookNode.children[1].children[0].children[0].label, "题型1 · 子集计数");
    assert.equal(bookNode.children[1].children[0].count, 2);

    const leaf = ctx.resolveQuestionTextbookLeafInfo(qs[0], doc);
    assert.equal(leaf.sectionName, "", "接管后不再按硬编码页码表制造第二套章节路径");
  });

  await t.test("3. 资料节点可自由归入自建文件夹或根目录，支持混合手动拖排及 Ctrl+Z 撤销", () => {
    const docBook = {
      id: "b1",
      name: "高中数学思想方法导引",
      materialType: "book",
      published: 2,
      createdAt: new Date("2025-05-01"),
    };
    const docExam = {
      id: "p1",
      name: "高一上期末卷",
      materialType: "exam",
      published: 1,
      createdAt: new Date("2025-06-01"),
    };
    const qs = [
      { id: "q1", documentId: "b1", section: "", number: 1 },
      { id: "q2", documentId: "b1", section: "", number: 2 },
      { id: "q3", documentId: "p1", section: "", number: 1 },
    ];
    const folders = [
      { id: "uf_topic", name: "一轮复习总览", parentId: null, questionIds: [], createdAt: 100, sortOrder: 0 },
      { id: "uf_inner", name: "补充好题", parentId: "uf_topic", questionIds: ["q3"], createdAt: 200, sortOrder: 10 },
    ];
    const ctx = createUnifiedTreeHarness({
      papersData: [docBook, docExam],
      questionsData: qs,
      userFolders: folders,
    });
    ctx.renderFolderTree();

    // Drag book into topic folder
    assert.equal(ctx.moveDocFolder("book:b1", "uf_topic"), true);
    ctx.renderFolderTree();

    const topicNode = ctx.folderNodeRegistry.get("userfolder:uf_topic");
    assert.ok(topicNode, "主题夹应存在");
    assert.equal(topicNode.count, 3, "父夹计数应自动汇总内部书本的 2 题 + 子夹的 1 题");
    assert.equal(ctx.folderNodeRegistry.get("group:books"), undefined, "所有教材均移走后「教材版本」分组自动收起");

    // Mix-reorder book before inner userfolder inside topic folder
    assert.equal(ctx.reorderUnifiedSiblingNode("book:b1", "uf_inner", "before"), true);
    ctx.renderFolderTree();
    const updatedTopic = ctx.folderNodeRegistry.get("userfolder:uf_topic");
    assert.deepEqual(
      Array.from(updatedTopic.children, (c) => c.id),
      ["book:b1", "userfolder:uf_inner"]
    );

    const plain = (v) => JSON.parse(JSON.stringify(v));

    // Ctrl+Z undoes reorder, then undoes moveDocFolder
    assert.equal(ctx.undoLastFolderOrganizeAction(), true);
    assert.equal(ctx.undoLastFolderOrganizeAction(), true);
    assert.deepEqual(plain(ctx.readDocPlacements()), {});

    // Deleting folder containing a placed doc releases the doc safely back to default group
    ctx.moveDocFolder("book:b1", "uf_topic");
    ctx.moveUserFolderToTrash("uf_topic");
    assert.deepEqual(plain(ctx.readDocPlacements()), {});
    ctx.undoLastFolderOrganizeAction();
    assert.equal(ctx.readDocPlacements().b1.parentId, "uf_topic");
  });

  await t.test("4. applyServerFoldersState 正确同步 doc_placements 与 custom_tree_docs", () => {
    const ctx = createUnifiedTreeHarness();
    ctx.applyServerFoldersState({
      revision: 9,
      user_folders: [],
      doc_overrides: {},
      doc_placements: { b1: { parentId: "section:folders", sortOrder: 0 } },
      custom_tree_docs: ["b1"],
      smart_folders: [],
      sort_modes: { "section:folders": "manual" },
      paper_sort_mode: "manual",
    });
    const plain = (v) => JSON.parse(JSON.stringify(v));
    assert.deepEqual(plain(ctx.readDocPlacements()), { b1: { parentId: "section:folders", sortOrder: 0 } });
    assert.deepEqual(plain(ctx.readCustomTreeDocs()), ["b1"]);
    assert.equal(ctx.libraryFoldersRevision, 9);
  });

  await t.test("5. 修复教材转类型后拖到试卷/教材分组前排序会消失", () => {
    const docBook = {
      id: "b1",
      name: "教材",
      materialType: "book",
      published: 2,
      createdAt: new Date("2025-05-01"),
    };
    const docExam = {
      id: "p1",
      name: "试卷",
      materialType: "exam",
      published: 1,
      createdAt: new Date("2025-06-01"),
    };
    const ctx = createUnifiedTreeHarness({
      papersData: [docBook, docExam],
      questionsData: [{ id: "qb1", documentId: "b1", number: 1, section: "" }],
      userFolders: [],
      // 模拟历史遗留：教材转换后 placement 里还残留 group:papers
      docPlacements: { b1: { parentId: "group:papers", sortOrder: 0 } },
    });
    // getEffectiveDocParentId 不再盲信错配分组，自动按当前类型归位
    assert.equal(ctx.getEffectiveDocParentId("b1", "book", [], { b1: { parentId: "group:papers" } }), "group:books");
    assert.equal(ctx.reorderUnifiedSiblingNode("book:b1", "paper:p1", "before"), false);
    assert.ok(ctx.toasts.some((x) => String(x.msg).includes("不同分组")), "应提示不同分组不能交叉排序");
    assert.equal(ctx.moveDocFolder("book:b1", "group:papers"), false);
    ctx.renderFolderTree();
    assert.ok(ctx.folderNodeRegistry.get("book:b1"), "教材不应再因错配分组而消失");
    assert.ok(ctx.folderTreeContainer.innerHTML.includes("ftree-book:b1"), "教材节点应出现在渲染出的树里");
    assert.equal(ctx.readDocPlacements().b1.parentId, "group:papers", "拒绝后不应写入更坏的 placement");
  });

  await t.test("6. 教材互转后，挂在它下面的自建子夹前缀自动迁移并正确挂到教材树", () => {
    const docBook = {
      id: "b1",
      name: "教材",
      materialType: "book",
      published: 1,
      createdAt: new Date("2025-05-01"),
    };
    const folders = [
      { id: "uf_sub", name: "教材子夹", parentId: "paper:b1", questionIds: [], createdAt: 100 },
    ];
    const ctx = createUnifiedTreeHarness({
      papersData: [docBook],
      questionsData: [],
      userFolders: folders,
    });
    const { childMap } = ctx.buildUserFolderChildMap(ctx.readUserFolders());
    assert.ok(
      (childMap.get("book:b1") || []).some((x) => x.id === "uf_sub"),
      "旧 paper: 前缀应按当前教材类型归到 book:b1 下"
    );
    assert.equal(childMap.get("paper:b1"), undefined);

    // 转换入口：paper ↔ book 后子夹 parentId 与 expanded 键一起迁移
    const ctx2 = createUnifiedTreeHarness({
      papersData: [{ id: "p1", name: "试卷转教材", materialType: "exam", published: 1 }],
      questionsData: [],
      userFolders: [{ id: "uf_sub2", name: "子夹", parentId: "paper:p1", questionIds: [], createdAt: 100 }],
    });
    ctx2.folderTreeState.expanded.add("paper:p1");
    ctx2.folderTreeState.activeId = "paper:p1";
    ctx2.window.location = { href: "http://localhost/eagle" };
    ctx2.fetch = async () => ({ ok: true, text: async () => "" });
    return ctx2.togglePaperMaterialType("p1").then(() => {
      assert.equal(ctx2.papersData[0].materialType, "book");
      assert.equal(ctx2.readUserFolders()[0].parentId, "book:p1");
      assert.equal(ctx2.folderTreeState.expanded.has("paper:p1"), false);
      assert.equal(ctx2.folderTreeState.expanded.has("book:p1"), true);
      assert.equal(ctx2.folderTreeState.activeId, "book:p1");
    });
  });

  await t.test("7. 自建文件夹拖拽三态：放入 / ∩ 交集 / ∪ 并集 + 胶囊高亮", () => {
    const ctx = createUnifiedTreeHarness({ userFolders: [], papersData: [], questionsData: [] });
    const el = createFakeEl("div", { top: 100, left: 0, width: 200, height: 40, right: 200, bottom: 140 });
    const payload = { kind: "folder", folderType: "userfolder", itemId: "uf_a" };
    const target = { type: "userfolder", id: "userfolder:uf_b", folderId: "uf_b" };
    const zoneAt = (x, y) => ctx.resolveFolderDropZone({ clientX: x, clientY: y }, el, payload, target);
    assert.equal(zoneAt(30, 120), "into", "左 1/3 = 放入");
    assert.equal(zoneAt(100, 120), "intersect", "中 1/3 = 交集");
    assert.equal(zoneAt(170, 120), "union", "右 1/3 = 并集");
    assert.equal(zoneAt(100, 102), "before", "上沿仍是同级排前");
    assert.equal(zoneAt(100, 138), "after", "下沿仍是同级排后");
    const paperTarget = { type: "paper", id: "paper:p1", paperId: "p1" };
    assert.equal(ctx.resolveFolderDropZone({ clientX: 170, clientY: 120 }, el, payload, paperTarget), "into");
    // 没有 clientX 的旧事件回退 into
    assert.equal(ctx.resolveFolderDropZone({ clientY: 120 }, el, payload, target), "into");

    ctx.applyFolderDropVisual(el, "union", payload, {}, target);
    assert.ok(el.classList.contains("ftree-drop-union"));
    const pill = el.querySelector(".ftree-drop-ops");
    assert.ok(pill, "悬停时应出现三态胶囊");
    const active = pill.querySelectorAll("span[data-op]").filter((s) => s.classList.contains("is-active"));
    assert.equal(active.length, 1);
    assert.equal(active[0].getAttribute("data-op"), "union");
    ctx.applyFolderDropVisual(el, "intersect", payload, {}, target);
    assert.ok(el.classList.contains("ftree-drop-intersect"));
    assert.equal(el.classList.contains("ftree-drop-union"), false);
    assert.equal(
      el.querySelector(".ftree-drop-ops").querySelectorAll("span[data-op]").find((s) => s.classList.contains("is-active")).getAttribute("data-op"),
      "intersect"
    );
    ctx.applyFolderDropVisual(el, "before", payload, {}, target);
    assert.ok(el.classList.contains("ftree-drop-before"));
    assert.equal(el.querySelector(".ftree-drop-ops"), null);
  });

  await t.test("8. 并集 ∪：source 并入 target（qid 去重、子夹与挂载资料改挂、可撤销）", () => {
    const docBook = { id: "b1", name: "教材", materialType: "book", published: 1, createdAt: new Date("2025-05-01") };
    const folders = [
      { id: "uf_a", name: "A", parentId: null, questionIds: ["q1", "q2"], createdAt: 100, sortOrder: 0 },
      { id: "uf_a_child", name: "A子", parentId: "uf_a", questionIds: ["qa"], createdAt: 110, sortOrder: 0 },
      { id: "uf_b", name: "B", parentId: null, questionIds: ["q2", "q3"], createdAt: 200, sortOrder: 10 },
      { id: "uf_b_child", name: "B子", parentId: "uf_b", questionIds: ["qb"], createdAt: 210, sortOrder: 0 },
    ];
    const ctx = createUnifiedTreeHarness({
      papersData: [docBook],
      questionsData: [],
      userFolders: folders,
      docPlacements: { b1: { parentId: "uf_a", sortOrder: 0 } },
    });
    const merged = ctx.unionUserFoldersByDrag("uf_a", "uf_b");
    assert.ok(merged && merged.id === "uf_b");
    let list = ctx.readUserFolders();
    assert.equal(list.some((f) => f.id === "uf_a"), false);
    const target = list.find((f) => f.id === "uf_b");
    assert.equal(target.name, "B", "并集保留目标名称");
    assert.equal(target.sortOrder, 10, "并集保留目标位置");
    assert.deepEqual(Array.from(target.questionIds), ["q2", "q3", "q1"]);
    assert.equal(list.find((f) => f.id === "uf_a_child").parentId, "uf_b");
    assert.equal(ctx.readDocPlacements().b1.parentId, "uf_b");
    // Ctrl+Z 撤销恢复 source 与挂载关系
    assert.equal(ctx.undoLastFolderOrganizeAction(), true);
    list = ctx.readUserFolders();
    assert.ok(list.some((f) => f.id === "uf_a"));
    assert.equal(list.find((f) => f.id === "uf_a_child").parentId, "uf_a");
    assert.equal(ctx.readDocPlacements().b1.parentId, "uf_a");
    assert.deepEqual(Array.from(list.find((f) => f.id === "uf_b").questionIds), ["q2", "q3"]);
  });

  await t.test("9. 交集 ∩：新建 target 同级紧后的交集夹，不改原文件夹，可撤销", () => {
    const folders = [
      { id: "uf_a", name: "A", parentId: null, questionIds: ["q1", "q2"], createdAt: 100, sortOrder: 0 },
      { id: "uf_a_child", name: "A子", parentId: "uf_a", questionIds: ["q4"], createdAt: 110, sortOrder: 0 },
      { id: "uf_b", name: "B", parentId: null, questionIds: ["q2", "q3"], createdAt: 200, sortOrder: 10 },
      { id: "uf_c", name: "C", parentId: null, questionIds: [], createdAt: 300, sortOrder: 20 },
    ];
    const ctx = createUnifiedTreeHarness({ userFolders: folders, papersData: [], questionsData: [] });
    const created = ctx.intersectUserFoldersByDrag("uf_a", "uf_b");
    assert.ok(created);
    assert.equal(created.name, "A ∩ B");
    assert.equal(created.parentId, null);
    assert.deepEqual(Array.from(created.questionIds), ["q2"]);
    assert.equal(created.sortOrder, 15, "排在 target(10) 与下一个兄弟(20) 之间");
    const list = ctx.readUserFolders();
    assert.equal(list.length, 5);
    assert.deepEqual(Array.from(list.find((f) => f.id === "uf_a").questionIds), ["q1", "q2"]);
    assert.deepEqual(Array.from(list.find((f) => f.id === "uf_b").questionIds), ["q2", "q3"]);
    assert.equal(ctx.undoLastFolderOrganizeAction(), true);
    assert.equal(ctx.readUserFolders().some((f) => f.name === "A ∩ B"), false);
  });

  await t.test("10. handleFolderDrop 按三态路由：并集吃下 source，交集新建文件夹", () => {
    const folders = [
      { id: "uf_a", name: "A", parentId: null, questionIds: ["q1", "q2"], createdAt: 100, sortOrder: 0 },
      { id: "uf_b", name: "B", parentId: null, questionIds: ["q2", "q3"], createdAt: 200, sortOrder: 10 },
    ];
    const ctx = createUnifiedTreeHarness({ userFolders: folders, papersData: [], questionsData: [] });
    ctx.renderFolderTree();
    assert.ok(ctx.folderNodeRegistry.get("userfolder:uf_b"));
    const el = createFakeEl("div", { top: 100, left: 0, width: 200, height: 40, right: 200, bottom: 140 });
    const makeEvt = (x, y) => ({
      clientX: x,
      clientY: y,
      preventDefault() {},
      stopPropagation() {},
      dataTransfer: {},
    });
    // 先拖 uf_a 到 uf_b 中间 → 交集
    ctx.window.__eagleDragPayload = { kind: "folder", folderType: "userfolder", itemId: "uf_a" };
    ctx.handleFolderDrop(makeEvt(100, 120), "userfolder:uf_b", el);
    assert.ok(ctx.readUserFolders().some((f) => f.name === "A ∩ B"));
    // 再拖 uf_a 到 uf_b 右侧 → 并集
    ctx.window.__eagleDragPayload = { kind: "folder", folderType: "userfolder", itemId: "uf_a" };
    ctx.handleFolderDrop(makeEvt(170, 120), "userfolder:uf_b", el);
    const list = ctx.readUserFolders();
    assert.equal(list.some((f) => f.id === "uf_a"), false);
    assert.ok(list.find((f) => f.id === "uf_b").questionIds.includes("q1"));
  });
});
