"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const vm = require("node:vm");
const { eagleSource, functionSource } = require("./test_eagle_source");

function createMockElement(id = "", initialClasses = []) {
  const classSet = new Set(initialClasses);
  return {
    id,
    innerHTML: "",
    textContent: "",
    classList: {
      toggle(cls, force) {
        if (force === undefined) {
          if (classSet.has(cls)) classSet.delete(cls);
          else classSet.add(cls);
          return classSet.has(cls);
        }
        if (force) classSet.add(cls);
        else classSet.delete(cls);
        return force;
      },
      contains: (cls) => classSet.has(cls),
      add: (...clsList) => clsList.forEach((c) => classSet.add(c)),
      remove: (...clsList) => clsList.forEach((c) => classSet.delete(c)),
    },
    closest: () => null,
  };
}

test("1. Eagle 文件夹 Ctrl/Shift 多选、范围选择、禁止组节点与 Delete 焦点隔离", () => {
  const source = eagleSource();
  const visibleIds = ["group:papers", "paper:p1", "userfolder:uf1", "userfolder:uf2", "userfolder:uf3", "tag:t1"];
  const elMap = new Map(visibleIds.map((nid) => [`ftree-${nid}`, createMockElement(`ftree-${nid}`)]));
  const barEl = createMockElement("folderMultiSelectBar", ["hidden"]);
  const countEl = createMockElement("folderMultiSelectCount");
  elMap.set("folderMultiSelectBar", barEl);
  elMap.set("folderMultiSelectCount", countEl);

  const treeContainer = {
    contains: (target) => Boolean(target && target._inTree),
    querySelectorAll: () => visibleIds.map((nid) => elMap.get(`ftree-${nid}`)),
  };
  elMap.set("folderTreeContainer", treeContainer);

  let appliedCount = 0;
  const deleteCalls = [];
  const doc = {
    activeElement: { _inTree: true, closest: () => elMap.get("ftree-userfolder:uf1") },
    getElementById: (id) => elMap.get(id) || null,
  };
  const ctx = {
    document: doc,
    window: {},
    folderKeyboardArmed: true,
    folderKeyboardCursorId: "userfolder:uf1",
    folderTreeState: { activeId: "paper:p1", expanded: new Set(), selectedIds: new Set(), selectionAnchorId: "" },
    folderNodeRegistry: new Map([
      ["group:papers", { id: "group:papers", type: "group", label: "试卷" }],
      ["paper:p1", { id: "paper:p1", type: "paper", paperId: "p1", label: "高一试卷" }],
      ["userfolder:uf1", { id: "userfolder:uf1", type: "userfolder", folderId: "uf1", label: "夹一" }],
      ["userfolder:uf2", { id: "userfolder:uf2", type: "userfolder", folderId: "uf2", label: "夹二" }],
      ["userfolder:uf3", { id: "userfolder:uf3", type: "userfolder", folderId: "uf3", label: "夹三" }],
      ["tag:t1", { id: "tag:t1", type: "tag", tagId: "t1", label: "函数" }],
    ]),
    listEnterableFolderRowIds: () => visibleIds,
    armFolderKeyboardIfTreeEvent: () => {},
    focusFolderKeyboardRow: () => {},
    folderKeyboardBlockedByModal: () => false,
    folderTreeHasKeyboardFocus: () => true,
    applyFolderNode: () => { appliedCount += 1; },
    confirmDeleteFolderNodes: (targets) => { deleteCalls.push([...targets]); },
    renderFolderTree: () => {},
    paintFolderKeyboardCursor: () => {},
    beginInlineTreeRename: () => {},
    blurFolderKeyboard: () => {},
    moveFolderKeyboardCursor: () => {},
    goQuestionHistoryBack: () => false,
    goQuestionHistoryForward: () => false,
    Set, Array, Map, Boolean, Math,
  };

  const fns = [
    "isFolderNodeMultiSelectable",
    "getSelectedFolderNodeIds",
    "syncFolderTreeMultiSelectVisuals",
    "clearFolderMultiSelection",
    "handleFolderTreeMultiSelectClick",
    "handleFolderKeyboardEvent",
  ].map((name) => functionSource(source, name)).join("\n");
  vm.runInNewContext(fns, ctx);

  const plain = (v) => JSON.parse(JSON.stringify(v));
  // 非多选类节点（组节点/标签）应被拒绝
  assert.equal(ctx.handleFolderTreeMultiSelectClick({ ctrlKey: true, preventDefault() {} }, "group:papers"), false);
  assert.equal(ctx.handleFolderTreeMultiSelectClick({ ctrlKey: true, preventDefault() {} }, "tag:t1"), false);
  assert.deepEqual(plain(ctx.getSelectedFolderNodeIds()), []);

  // Ctrl 点击 userfolder:uf1：应顺带选中当前激活的可多选 activeId（paper:p1）且不切右侧题列表
  assert.equal(ctx.handleFolderTreeMultiSelectClick({ ctrlKey: true, preventDefault() {} }, "userfolder:uf1"), true);
  assert.deepEqual(plain(ctx.getSelectedFolderNodeIds()), ["paper:p1", "userfolder:uf1"]);
  assert.equal(appliedCount, 0);
  assert.equal(barEl.classList.contains("hidden"), false);
  assert.equal(countEl.textContent, "已选 2 项");
  assert.equal(elMap.get("ftree-userfolder:uf1").classList.contains("ftree-selected"), true);

  // Shift 从锚点 uf1 到 uf3 进行可见区间选择
  assert.equal(ctx.handleFolderTreeMultiSelectClick({ shiftKey: true, preventDefault() {} }, "userfolder:uf3"), true);
  assert.deepEqual(plain(ctx.getSelectedFolderNodeIds()), ["userfolder:uf1", "userfolder:uf2", "userfolder:uf3"]);
  assert.equal(countEl.textContent, "已选 3 项");

  // Delete 键在焦点隔离模式下优先删选中的文件夹，返回 true 阻止穿透删题
  let prevented = false;
  const handled = ctx.handleFolderKeyboardEvent({
    key: "Delete",
    ctrlKey: false,
    altKey: false,
    metaKey: false,
    shiftKey: false,
    target: { _inTree: true },
    preventDefault() { prevented = true; },
  });
  assert.equal(handled, true);
  assert.equal(prevented, true);
  assert.deepEqual(plain(deleteCalls), [["userfolder:uf1", "userfolder:uf2", "userfolder:uf3"]]);

  // 当已选中 >=2 个文件夹，即便焦点离开目录树，按 Delete 仍拦截给文件夹多选
  ctx.folderKeyboardArmed = false;
  ctx.folderTreeHasKeyboardFocus = () => false;
  doc.activeElement = { _inTree: false, closest: () => null };
  assert.equal(ctx.handleFolderKeyboardEvent({
    key: "Delete", ctrlKey: false, altKey: false, metaKey: false, shiftKey: false, preventDefault() {},
  }), true);
  assert.equal(deleteCalls.length, 2);

  ctx.clearFolderMultiSelection();
  assert.deepEqual(plain(ctx.getSelectedFolderNodeIds()), []);
  assert.equal(barEl.classList.contains("hidden"), true);
});

test("2. 空文件夹免弹窗直删带撤销；混合非空夹+试卷走分类单弹窗", () => {
  const source = eagleSource();
  const modals = [];
  const trashes = [];
  let batchExecuted = null;
  let clearedCount = 0;

  const foldersStore = [
    { id: "empty1", name: "空夹一", parentId: null, questionIds: [] },
    { id: "emptyChild", name: "空子夹", parentId: "empty1", questionIds: [] },
    { id: "full1", name: "错题集", parentId: null, questionIds: ["q1", "q2"] },
  ];
  const smartStore = [{ id: "sf1", name: "空智能夹", parentId: null, filters: {} }];
  const papersData = [{ id: "p1", name: "月考卷", published: 5 }];

  const ctx = {
    readUserFolders: () => foldersStore,
    readCustomSmartFolders: () => smartStore,
    readDocPlacements: () => ({}),
    papersData,
    collectFolderSubtreeIds: (list, rootId) => {
      const ids = new Set([rootId]);
      let added = true;
      while (added) {
        added = false;
        list.forEach((item) => {
          if (item.parentId && ids.has(item.parentId) && !ids.has(item.id)) {
            ids.add(item.id);
            added = true;
          }
        });
      }
      return ids;
    },
    moveLocalFoldersAndSmartsToTrash: (ufIds, csfIds, label, toast) => {
      trashes.push({ ufIds, csfIds, label, toast });
    },
    clearFolderMultiSelection: () => { clearedCount += 1; },
    openDeleteConfirmModal: (cfg) => modals.push(cfg),
    executeBatchFolderTrash: async (payload) => { batchExecuted = payload; },
    confirmDeletePaper: () => { throw new Error("混合多选不应走单卷删除"); },
    confirmDeleteUserFolder: () => { throw new Error("混合多选不应走单夹删除"); },
    Set, Array, Map, Math, Number, String, Boolean, Object,
  };

  vm.runInNewContext(
    ["dedupeAncestorRoots", "confirmDeleteFolderNodes"].map((name) => functionSource(source, name)).join("\n"),
    ctx,
  );

  const plain = (v) => JSON.parse(JSON.stringify(v));
  // 空自建夹（含空子夹去重为根） + 空智能夹：免弹窗直进回收站
  ctx.confirmDeleteFolderNodes(["userfolder:empty1", "userfolder:emptyChild", "custom:sf1"]);
  assert.equal(modals.length, 0);
  assert.equal(trashes.length, 1);
  assert.deepEqual(plain(trashes[0].ufIds), ["empty1"]);
  assert.deepEqual(plain(trashes[0].csfIds), ["sf1"]);
  assert.match(trashes[0].toast, /Ctrl\+Z 撤销/);
  assert.equal(clearedCount, 1);

  // 混合非空夹 + 试卷：弹出单一分类确认弹窗，列明影响计数
  ctx.confirmDeleteFolderNodes(["userfolder:full1", "paper:p1"]);
  assert.equal(modals.length, 1);
  assert.match(modals[0].title, /所选 2 项/);
  assert.ok(modals[0].impacts.some((line) => line.includes("自建文件夹 1 个") && line.includes("2 道题目引用")));
  assert.ok(modals[0].impacts.some((line) => line.includes("试卷/教材 1 份") && line.includes("保留其中 5 道题目")));
  assert.ok(modals[0].option && modals[0].option.checked === false, "默认不勾选删题");
  modals[0].onConfirm(false);
  assert.deepEqual(plain(batchExecuted), { userFolderIds: ["full1"], smartFolderIds: [], paperIds: ["p1"], deleteQuestions: false });
});

test("3. 精简 SVG 右键菜单与新增批量操作（多选/合并/清空/清理空夹/去录题页）", () => {
  const source = eagleSource();
  const menuEl = { innerHTML: "" };
  const toasts = [];
  const moved = [];
  const undos = [];
  let ufStore = [
    { id: "uf1", name: "错题本A", parentId: null, questionIds: ["q1", "q2"] },
    { id: "uf2", name: "错题本B", parentId: null, questionIds: ["q2", "q3"] },
    { id: "empty1", name: "空夹", parentId: null, questionIds: [] },
  ];

  const nodeMap = new Map([
    ["paper:p1", { id: "paper:p1", type: "paper", paperId: "p1", label: "试卷1", children: [] }],
    ["userfolder:uf1", { id: "userfolder:uf1", type: "userfolder", folderId: "uf1", label: "错题本A", children: [] }],
    ["userfolder:uf2", { id: "userfolder:uf2", type: "userfolder", folderId: "uf2", label: "错题本B", children: [] }],
    ["userfolder:empty1", { id: "userfolder:empty1", type: "userfolder", folderId: "empty1", label: "空夹", children: [] }],
    ["section:folders", { id: "section:folders", type: "section", sectionKind: "folders", label: "文件夹", children: [] }],
  ]);

  const ctx = {
    document: { getElementById: (id) => (id === "eagleContextMenu" ? menuEl : null) },
    window: { prompt: (_msg, def) => `${def}_合并` },
    papersData: [{ id: "p1", name: "月考卷", materialType: "exam", total: 10, published: 8 }],
    folderNodeRegistry: nodeMap,
    folderTreeState: { activeId: "all", expanded: new Set(), selectedIds: new Set(["userfolder:uf1", "userfolder:uf2"]) },
    getSelectedFolderNodeIds: () => Array.from(ctx.folderTreeState.selectedIds),
    clearFolderMultiSelection: () => { ctx.folderTreeState.selectedIds.clear(); },
    resolveContextSortTargetId: () => null,
    positionEagleContextMenu: () => {},
    hideEagleContextMenu: () => {},
    treeSortMenuBlock: () => "",
    treeExpandCollapseLabels: () => ({ expand: "展开", collapse: "收起" }),
    escapeInlineJsArg: (v) => String(v || "").replace(/'/g, "\\'"),
    escapeHtml: (v) => String(v || ""),
    isCustomTreeDoc: () => false,
    getFolderParentDepth: () => 1,
    MAX_FOLDER_DEPTH: 10,
    readUserFolders: () => ufStore,
    writeUserFolders: (next) => { ufStore = next; },
    readDocPlacements: () => ({}),
    writeDocPlacements: () => {},
    collectFolderSubtreeIds: (_list, id) => new Set([id]),
    canPlaceFolderUnderParent: () => true,
    beginFolderUndo: (label) => ({ label }),
    commitFolderUndo: (tok) => undos.push(tok),
    moveUserFolderRootsToTrash: (ids, label, msg) => moved.push({ ids, label, msg }),
    applyFolderNode: () => {},
    renderFolderTree: () => {},
    renderRightInspector: () => {},
    applyFilters: () => {},
    filterState: { userFolderId: "" },
    showToast: (msg, type, action) => toasts.push({ msg, type, action }),
    Set, Array, Map, String, Number, Boolean, Object,
  };

  const prelude = "let activeContextMenuPaperId = null; let activeContextMenuSortTargetId = null;\n";
  const fnNames = [
    "treeMenuHeader",
    "treeMenuItem",
    "treeMenuDivider",
    "eagleMenuFlyout",
    "folderDescendantMenu",
    "openMultiFolderContextMenu",
    "openEagleContextMenu",
    "handleFolderTreeBlankContextMenu",
    "handleFolderTreeContextMenu",
    "dedupeAncestorRoots",
    "clearUserFolderQuestions",
    "cleanEmptyUserFolders",
    "mergeSelectedUserFolders",
  ];
  vm.runInNewContext(prelude + fnNames.map((n) => functionSource(source, n)).join("\n"), ctx);

  // 1) 多选右键菜单：SVG 图标、Del 快捷键、加入试题篮、移动到...、合并文件夹
  ctx.handleFolderTreeContextMenu({ preventDefault() {}, stopPropagation() {}, clientX: 10, clientY: 10 }, "userfolder:uf1");
  assert.match(menuEl.innerHTML, /已选 2 项/);
  assert.match(menuEl.innerHTML, /<svg /);
  assert.match(menuEl.innerHTML, /加入试题篮/);
  assert.match(menuEl.innerHTML, /移动到\.\.\./);
  assert.match(menuEl.innerHTML, /合并文件夹/);
  assert.match(menuEl.innerHTML, /<kbd class="eagle-ctx-kbd">Del<\/kbd>/);

  // 2) 非空 userfolder 单选右键包含「清空题目」与 F2/Del；空文件夹不含「清空题目」
  ctx.folderTreeState.selectedIds.clear();
  ctx.handleFolderTreeContextMenu({ preventDefault() {}, stopPropagation() {} }, "userfolder:uf1");
  assert.match(menuEl.innerHTML, /清空题目/);
  assert.match(menuEl.innerHTML, /<kbd class="eagle-ctx-kbd">F2<\/kbd>/);
  assert.match(menuEl.innerHTML, /confirmDeleteFolderNodes\(/);

  ctx.handleFolderTreeContextMenu({ preventDefault() {}, stopPropagation() {} }, "userfolder:empty1");
  assert.doesNotMatch(menuEl.innerHTML, /清空题目/);

  // 3) 试卷右键含「加入试题篮」「去 OneNote 做题」「查看原卷」「去录题页」「重命名」+「更多」
  ctx.handleFolderTreeContextMenu({ preventDefault() {}, stopPropagation() {} }, "paper:p1");
  assert.match(menuEl.innerHTML, /加入试题篮/);
  assert.match(menuEl.innerHTML, /去 OneNote 做题/);
  assert.match(menuEl.innerHTML, /查看原卷/);
  assert.match(menuEl.innerHTML, /去录题页/);
  assert.match(menuEl.innerHTML, /openPaperInIntake\(/);

  // 4) 空白区与「文件夹」分组含「清理空文件夹」
  ctx.handleFolderTreeBlankContextMenu({ preventDefault() {}, stopPropagation() {}, target: {} });
  assert.match(menuEl.innerHTML, /清理空文件夹/);
  ctx.handleFolderTreeContextMenu({ preventDefault() {}, stopPropagation() {} }, "section:folders");
  assert.match(menuEl.innerHTML, /清理空文件夹/);

  const plain = (v) => JSON.parse(JSON.stringify(v));
  // 5) 清理空文件夹仅清 0 题空夹，且不发双 toast
  const cleaned = ctx.cleanEmptyUserFolders();
  assert.equal(cleaned, 1);
  assert.deepEqual(plain(moved[0].ids), ["empty1"]);
  assert.equal(moved[0].msg, null);
  assert.equal(toasts.length, 1);
  assert.equal(toasts[0].action.label, "撤销");

  // 6) 合并文件夹自动去重并提交撤销栈
  const merged = ctx.mergeSelectedUserFolders(["userfolder:uf1", "userfolder:uf2"]);
  assert.equal(merged.name, "错题本A_合并");
  assert.deepEqual(plain(merged.questionIds), ["q1", "q2", "q3"]);
  assert.equal(ufStore.some((f) => f.id === "uf2"), false);
  assert.ok(undos.length >= 1);

  // 7) 清空文件夹内题目保留文件夹本体
  const clearedQ = ctx.clearUserFolderQuestions("uf1");
  assert.equal(clearedQ, 3);
  assert.deepEqual(plain(ufStore.find((f) => f.id === "uf1").questionIds), []);
});

test("4. 活跃时间排序 (latestPublishedAt) 与外部变更同步 (含编辑守卫)", async () => {
  const source = eagleSource();
  const listEl = { innerHTML: "" };
  const papersData = [
    {
      id: "new_empty",
      name: "新卷",
      filename: "新卷.pdf",
      materialType: "exam",
      total: 2,
      published: 1,
      createdAt: new Date("2026-04-08T10:00:00Z"),
      latestPublishedAt: "2026-04-08T10:00:00Z",
    },
    {
      id: "old_reingested",
      name: "重录高代",
      filename: "高代.pdf",
      materialType: "exam",
      total: 3,
      published: 3,
      createdAt: new Date("2026-03-01T10:00:00Z"),
      latestPublishedAt: "2026-04-10T10:00:00Z",
    },
  ];

  let reloadCount = 0;
  let remoteRevision = { papers: "p1", library: "l1", folders: "f1", tags: "t1", combined: "c1" };
  let fetchCount = 0;

  const ctx = {
    API_BASE: "",
    window: { location: { href: "http://127.0.0.1/eagle" } },
    document: {
      hidden: false,
      getElementById: (id) => (id === "paperProjectsList" ? listEl : null),
      querySelector: () => null,
    },
    papersData,
    paperSearchKeyword: "",
    currentPaperSort: "time_desc",
    filterState: { paperId: "" },
    escapeHtml: (v) => String(v || ""),
    compareNaturalZhLabels: (a, b) => String(a).localeCompare(String(b)),
    folderCreatedAtMs: (item) => (item?.createdAt instanceof Date ? item.createdAt.getTime() : 0),
    resolveFolderSortMode: () => "time_desc",
    readDocFolderOverrides: () => ({}),
    readUserFolders: () => [],
    readDocPlacements: () => ({}),
    getEffectiveDocParentId: () => "group:papers",
    getExplicitFolderSortMode: () => null,
    buildUserFolderTreeNodesForParent: () => [],
    buildPlacedDocTreeNodesForParent: () => [],
    sortFolderTreeNodes: (arr) => arr,
    collectDocFolderQuestionIds: () => new Set(),
    folderIconFor: () => "paper",
    formatFolderCreatedLabel: () => "",
    fetch: async () => {
      fetchCount += 1;
      return { ok: true, json: async () => remoteRevision };
    },
    foldersHaveUnsyncedLocalEdits: () => false,
    reloadEagleDataSilently: async () => { reloadCount += 1; return true; },
    Promise, Date, Math, Number, String, Boolean, Array, Set, Map, Object,
  };

  const prelude = "let lastSyncedRevisions = null; let externalSyncInFlight = false;\n";
  const fns = [
    "sortAndRenderPapers",
    "buildPaperTreeNodes",
    "fetchSyncRevision",
    "captureSyncRevisionBaseline",
    "checkEagleExternalSync",
  ].map((n) => functionSource(source, n)).join("\n");
  // 用 test 注入可控的 isEagleEditingBusy
  vm.runInNewContext(`${prelude}function isEagleEditingBusy() { return __busy; }\n` + fns, Object.assign(ctx, { __busy: false }));

  // 排序检查：old_reingested 虽然 createdAt 更早，但 latestPublishedAt 最新，应排在前面
  ctx.sortAndRenderPapers("time_desc");
  assert.ok(listEl.innerHTML.indexOf("paper_row_old_reingested") < listEl.innerHTML.indexOf("paper_row_new_empty"));
  const treeNodes = ctx.buildPaperTreeNodes("time_desc");
  const reNode = treeNodes.find((n) => n.id === "paper:old_reingested");
  assert.equal(reNode.createdAtMs, Date.parse("2026-04-10T10:00:00Z"));

  // 同步基线 + 无变更跳过 + 编辑忙碌延后 + 外部变更拉取
  await ctx.captureSyncRevisionBaseline();
  assert.equal(await ctx.checkEagleExternalSync(), false);
  assert.equal(reloadCount, 0);

  remoteRevision = { papers: "p2", library: "l2", folders: "f1", tags: "t1", combined: "c2" };
  ctx.__busy = true;
  assert.equal(await ctx.checkEagleExternalSync(), false);
  assert.equal(reloadCount, 0);

  ctx.__busy = false;
  assert.equal(await ctx.checkEagleExternalSync(), true);
  assert.equal(reloadCount, 1);
  assert.ok(fetchCount >= 3);
});
