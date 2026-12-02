"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const espree = require("espree");
const { eagleSource, functionSource } = require("./test_eagle_source");
const html = eagleSource();

// 按函数名取源码，不靠「这些函数和 setupEventListeners 在同一份 <script> 里」定位：
// 脚本拆文件后，需要的函数未必还躺在同一份脚本里。
function extractFunction(name) {
  const code = functionSource(html, name);
  assert.ok(code, "应能抽出 " + name);
  return code;
}

const functions = ["beginInlineTreeRename", "isEditableKeyTarget", "toggleFolderNode"].map((name) => extractFunction(name));
const setupSource = extractFunction("setupEventListeners");
const setup = espree.parse(setupSource, { ecmaVersion: "latest", range: true }).body[0];
const listenerNode = setup.body.body.find(n => n.expression?.callee?.object?.name === "document" && n.expression?.callee?.property?.name === "addEventListener" && n.expression.arguments[0]?.value === "keydown");
assert.ok(listenerNode, "setupEventListeners 里应有 document keydown 监听");
const listener = setupSource.slice(...listenerNode.range);
const nav = html.slice(html.indexOf("// --- folder-keyboard-nav ---"), html.indexOf("// --- /folder-keyboard-nav ---"));
assert.ok(nav, "应能抽出 folder-keyboard-nav 区段");

function harness() {
  const id = "userfolder:one", writes = [], listeners = new Map();
  const node = { id, type: "userfolder", folderId: "one", label: "虚构旧名称" };
  const label = { input: null, textContent: node.label, querySelector() { return this.input; }, appendChild(input) { this.input = input; } };
  const row = { id: "ftree-" + id, tagName: "DIV", closest: selector => selector === '[data-folder-enterable="1"]' ? row : null, classList: { add() {}, remove() {} }, focus() { document.activeElement = row; } };
  const body = { tagName: "BODY", closest: () => null };
  const container = { contains: el => el === row || el === label.input, querySelectorAll: () => [] };
  const modal = { classList: { contains: () => true } };
  const document = {
    activeElement: row, body,
    getElementById: key => key === "folderTreeContainer" ? container : key === row.id ? row : ["quickLookModal", "originalPaperModal"].includes(key) ? modal : null,
    querySelector: () => label,
    addEventListener: (key, fn) => listeners.set(key, fn),
    createElement() {
      const callbacks = new Map();
      return { tagName: "INPUT", value: "", select() {}, focus() { document.activeElement = this; }, closest: selector => selector.includes("input") ? this : row,
        addEventListener: (key, fn) => callbacks.set(key, fn),
        blur() { document.activeElement = body; callbacks.get("blur")?.(); },
        fire(key, extra = {}) {
          const event = { key, code: key, target: this, prevented: false, stopped: false, preventDefault() { this.prevented = true; }, stopPropagation() { this.stopped = true; }, ...extra };
          callbacks.get("keydown")?.(event);
          if (!event.stopped) listeners.get("keydown")(event);
          return event;
        },
      };
    },
  };
  let focusToggles = 0;
  const context = { document, folderTreeState: { activeId: id, expanded: new Set() }, folderNodeRegistry: new Map([[id, node]]),
    hideEagleContextMenu() {}, showToast() {}, renderInlineActiveChips() {},
    writeExpandedFolderNodes() {}, ensureExpandedFolderInView() {},
    readUserFolders: () => [{ id: "one", name: node.label }],
    writeUserFolders(list) { writes.push(list[0].name); node.label = list[0].name; },
    renderFolderTree() { label.input = null; label.textContent = node.label; document.activeElement = body; },
    toggleFocusMode() { focusToggles++; },
  };
  vm.createContext(context); vm.runInContext([...functions, nav, listener].join("\n"), context);
  context.armFolderKeyboardIfTreeEvent({ type: "click", target: row });
  function press(key) { const e = { key, code: key, target: document.activeElement, prevented: false, preventDefault() { this.prevented = true; } }; listeners.get("keydown")(e); return e; }
  return { context, document, label, row, modal, writes, press, focusToggles: () => focusToggles };
}

test("Enter改名后再次Enter确认：真实输入事件与全局快捷键不会重新打开输入框", () => {
  const h = harness(); h.press("Enter"); assert.ok(h.label.input);
  h.label.input.value = "虚构新名称"; h.label.input.fire("Enter");
  assert.deepEqual(h.writes, ["虚构新名称"]); assert.equal(h.label.input, null); assert.equal(h.label.textContent, "虚构新名称");
});
test("中文输入法确认和长按Enter不提前保存；Escape只取消改名", () => {
  const h = harness(); h.press("F2"); const input = h.label.input; input.value = "虚构候选";
  input.fire("Enter", { isComposing: true }); assert.equal(h.writes.length, 0); assert.equal(h.label.input, input);
  input.fire("Enter", { repeat: true }); assert.equal(h.writes.length, 0); assert.equal(h.label.input, input);
  const cancel = input.fire("Escape"); assert.equal(cancel.stopped, true); assert.equal(h.writes.length, 0); assert.equal(h.label.input, null);
});
test("目录键盘动作优先当前焦点行，不改名之前选中的其他目录", () => {
  const h = harness(); const focused = { ...h.row, id: "ftree-userfolder:two" }; focused.closest = () => focused;
  h.context.document.getElementById = key => key === "folderTreeContainer" ? { contains: el => el === focused } : null;
  h.document.activeElement = focused; const renamed = []; h.context.beginInlineTreeRename = id => renamed.push(id);
  h.context.handleFolderKeyboardEvent({ key: "Enter", preventDefault() {} }); assert.deepEqual(renamed, ["userfolder:two"]);
});
test("单击展开箭头重画目录后，仍把键盘焦点交给原目录供Enter改名", () => {
  const h = harness();
  h.context.toggleFolderNode("userfolder:one", { target: h.row });
  assert.equal(h.document.activeElement, h.row);
  h.press("Enter"); assert.ok(h.label.input);
});
test("快速审题里的Tab保留原生焦点移动，主页面仍保留Tab专注模式", () => {
  const h = harness(); h.modal.classList.contains = () => false;
  assert.equal(h.press("Tab").prevented, false); assert.equal(h.focusToggles(), 0);
  h.modal.classList.contains = () => true;
  assert.equal(h.press("Tab").prevented, true); assert.equal(h.focusToggles(), 1);
});
