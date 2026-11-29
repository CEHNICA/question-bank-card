"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const espree = require("espree");
const html = fs.readFileSync(path.join(__dirname, "eagle/index.html"), "utf8");
const names = new Set(["escapeHtml", "escapeInlineJsArg", "renderFolderTreeNode", "renderFolderTree", "expandFolderAncestors", "applyFolderNode", "applyCustomSmartFolder", "collapseFolderBranch", "toggleFolderNode", "toggleFolderByDoubleClick", "collectTagIds", "syncQuickLookStemFrame"]);
const functions = [];
for (const match of html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)) {
  if (!match[1].includes("function renderFolderTreeNode")) continue;
  const ast = espree.parse(match[1], { ecmaVersion: "latest", range: true });
  for (const node of ast.body) if (node.type === "FunctionDeclaration" && names.has(node.id.name)) functions.push(match[1].slice(...node.range));
}

function fixture(type, expanded) {
  const id = type === "userfolder" ? "userfolder:p" : type === "custom" ? "custom:s" : `${type}:p`;
  const root = { id, type, folderId: "p", customId: "s", paperId: "p", tagId: "p", label: "虚构目录", count: 0, icon: "", children: [{ id: "userfolder:child", type: "userfolder", label: "虚构下级", children: [] }] };
  const container = { innerHTML: "" };
  const context = {
    folderTreeState: { activeId: "", search: "", expanded: new Set(expanded ? [id, "userfolder:child"] : []) },
    folderNodeRegistry: new Map(), folderParentRegistry: new Map(), filterState: {},
    papersData: [], questionsData: [], tagCatalogue: [], currentPaperSort: "", event: { stopPropagation() {} },
    document: { getElementById: key => key === "folderTreeContainer" ? container : null },
    getFolderTreeRoots: () => [root], readUserFolders: () => [{ id: "p", parentId: null }],
    readCustomSmartFolders: () => [{ id: "s", filter: { keyword: "虚构条件" } }],
    syncFolderTreeActiveHighlight: () => true,
  };
  for (const name of ["updateEagleAppMainMenuCounts", "writeExpandedFolderNodes", "ensureExpandedFolderInView", "armFolderKeyboardIfTreeEvent", "settleFolderKeyboardAfterApply", "renderInlineActiveChips", "updateFavoritesBadge", "applyFilters", "syncExcludeUsedSelectUi", "syncFilterDropdownStates"]) context[name] = () => {};
  vm.createContext(context); vm.runInContext(functions.join("\n"), context); context.renderFolderTree();
  return { context, container, id };
}

for (const type of ["userfolder", "paper", "book", "bookchapter", "booksection", "tag", "group", "custom"]) {
  test(`${type}：真实行绑定的单击、单击、双击只改变一次展开状态`, () => {
    for (const expanded of [false, true]) {
      const { context, container, id } = fixture(type, expanded);
      const initial = container.innerHTML;
      const click = initial.match(/onclick="([^"]+)"/)[1];
      const doubleClick = initial.match(/ondblclick="([^"]+)"/)?.[1];
      assert.ok(doubleClick, `${type} 缺少双击入口`);
      vm.runInContext(click, context);
      vm.runInContext(click, context);
      assert.equal(context.folderTreeState.activeId, id);
      assert.equal(context.folderTreeState.expanded.has(id), expanded, "两次单击只选中，不能提前展开或重画目录");
      assert.equal(container.innerHTML, initial, "双击到来前 DOM 不能被替换");
      vm.runInContext(doubleClick, context);
      assert.equal(context.folderTreeState.expanded.has(id), !expanded);
      if (expanded) assert.equal(context.folderTreeState.expanded.has("userfolder:child"), false);
    }
  });
}
test("程序定位仍展开目标，鼠标单击仍应用智能文件夹条件", () => {
  const { context, id } = fixture("userfolder", false);
  context.applyFolderNode(id);
  assert.ok(context.folderTreeState.expanded.has(id));
  const smart = fixture("custom", false);
  vm.runInContext(smart.container.innerHTML.match(/onclick="([^"]+)"/)[1], smart.context);
  assert.equal(smart.context.filterState.keyword, "虚构条件");
});

test("快速审题淡出后 Tab 聚焦按钮会恢复按钮，键盘操作期间不会再淡出", () => {
  const start = html.indexOf("const QL_CHROME_HIDE_DELAY_MS");
  const end = html.indexOf("function openQuickLookModal", start);
  const classes = new Set(), handlers = {}, callbacks = [];
  const button = { matches: () => true };
  const panel = { contains: node => node === panel || node === button, addEventListener: (name, fn) => { handlers[name] = fn; } };
  const modal = { dataset: {}, querySelector: () => panel, contains: () => true, addEventListener: (name, fn) => { handlers[`modal:${name}`] = fn; }, classList: { add: name => classes.add(name), toggle(name, enabled) { if (enabled) classes.add(name); else classes.delete(name); } } };
  const context = { document: { getElementById: () => modal, activeElement: null }, window: { matchMedia: () => ({ matches: true }) }, setTimeout: fn => { callbacks.push(fn); return callbacks.length; }, clearTimeout() {} };
  vm.createContext(context); vm.runInContext(html.slice(start, end), context); context.installQuickLookIdleHover();
  const leave = () => handlers["modal:pointerover"]({ pointerType: "mouse", target: { nodeType: 1 }, relatedTarget: panel });
  leave(); callbacks.at(-1)(); assert.ok(classes.has("is-idle"));
  context.document.activeElement = button;
  assert.equal(typeof handlers.focusin, "function"); handlers.focusin(); assert.equal(classes.has("is-idle"), false);
  leave(); callbacks.at(-1)(); assert.equal(classes.has("is-idle"), false);
});

test("长题滚动仅显示阅读区内的题卡，不能挡住顶栏和底栏", () => {
  for (const [cardTop, height] of [[-200, 2000], [100, 200]]) {
    const paneRect = { top: 60, bottom: 700 };
    const stem = { offsetHeight: height, style: {}, getBoundingClientRect: () => ({ top: cardTop, bottom: cardTop + height }) };
    const gap = { style: {}, getBoundingClientRect: () => ({ top: cardTop, left: 20, width: 500 }) };
    const panel = { getBoundingClientRect: () => ({ top: 0, left: 0 }) };
    const pane = { getBoundingClientRect: () => paneRect };
    const context = { document: { querySelector: key => key.endsWith(".ql-panel") ? panel : stem, getElementById: key => key === "qlStemGap" ? gap : pane } };
    vm.createContext(context); vm.runInContext(functions.join("\n"), context); context.syncQuickLookStemFrame();
    assert.ok(stem.style.clipPath, "独立题卡图层也必须裁剪滚动区域");
    const [top, , bottom] = stem.style.clipPath.match(/-?[\d.]+/g).map(Number);
    assert.ok(cardTop + top >= paneRect.top);
    assert.ok(cardTop + height - bottom <= paneRect.bottom);
    if (height === 200) assert.equal(top + bottom, 0, "短题不应多裁掉内容");
  }
});
