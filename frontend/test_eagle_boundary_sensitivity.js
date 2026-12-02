"use strict";

// 滚动条和侧栏拖拽手柄在边界上重叠。鼠标在滚动条那侧（列表右边缘往左 12px，
// 或左栏右边缘往左 12px）时，给面板加 is-near-scrollbar，让拖拽手柄让开命中区。

const assert = require("node:assert/strict");
const { describe, it } = require("node:test");
const vm = require("node:vm");
const { eagleSource, functionRange } = require("./test_eagle_source");

const source = eagleSource();

function makeElement(rect = {}, extra = {}) {
  const classes = new Set();
  return {
    classes,
    scrollHeight: extra.scrollHeight ?? 0,
    clientHeight: extra.clientHeight ?? 0,
    clientWidth: extra.clientWidth ?? 0,
    getBoundingClientRect: () => ({ left: 0, right: 0, top: 0, bottom: 800, width: 200, height: 800, ...rect }),
    classList: {
      add: (name) => classes.add(name),
      remove: (name) => classes.delete(name),
      toggle: (name, force) => {
        if (force) classes.add(name);
        else classes.delete(name);
        return !!force;
      },
      contains: (name) => classes.has(name),
    },
  };
}

function load() {
  const range = functionRange(source, "bindBoundarySensitivity");
  assert.ok(range.start >= 0, "workbench.js 必须提供 bindBoundarySensitivity");
  const doc = {
    listeners: {},
    addEventListener(type, listener) {
      this.listeners[type] = listener;
    },
  };
  const sandbox = { document: doc };
  vm.runInNewContext(
    `${source.slice(range.start, range.end)}\nthis.bindBoundarySensitivity = bindBoundarySensitivity;`,
    sandbox
  );
  return { sandbox, doc };
}

describe("靠近滚动条时降低侧栏拖拽灵敏度", () => {
  it("鼠标在滚动条那侧 12px 内让开手柄，离开就恢复", () => {
    const { sandbox, doc } = load();
    const rightPane = makeElement({ left: 1000 });
    const leftSidebar = makeElement({ right: 200 });
    sandbox.bindBoundarySensitivity({ rightPane, leftSidebar, doc });

    doc.listeners.mousemove({ clientX: 995, clientY: 100 });
    assert.equal(rightPane.classList.contains("is-near-scrollbar"), true, "右侧滚动条 5px 内要让开");

    doc.listeners.mousemove({ clientX: 1001, clientY: 100 });
    assert.equal(rightPane.classList.contains("is-near-scrollbar"), false, "进入右侧属性栏就恢复手柄");

    doc.listeners.mousemove({ clientX: 195, clientY: 100 });
    assert.equal(leftSidebar.classList.contains("is-near-scrollbar"), true, "左侧滚动条 5px 内要让开");

    doc.listeners.mousemove({ clientX: 205, clientY: 100 });
    assert.equal(leftSidebar.classList.contains("is-near-scrollbar"), false, "进入中间列表就恢复手柄");

    doc.listeners.mouseleave();
    assert.equal(rightPane.classList.contains("is-near-scrollbar"), false);
    assert.equal(leftSidebar.classList.contains("is-near-scrollbar"), false);
  });

  it("靠近垂直滚动条 22px 内容器获得 is-scrollbar-hot 放大滑块，拖拽时保持放大", () => {
    const { sandbox, doc } = load();
    const rightPane = makeElement({ left: 1000 });
    const leftSidebar = makeElement({ right: 200 });
    const listBox = makeElement(
      { left: 200, right: 1000, top: 60, bottom: 760, width: 800, height: 700 },
      { scrollHeight: 1600, clientHeight: 700, clientWidth: 792 }
    );
    const shortTree = makeElement(
      { left: 0, right: 200, top: 60, bottom: 760, width: 200, height: 700 },
      { scrollHeight: 500, clientHeight: 700, clientWidth: 192 }
    );
    sandbox.bindBoundarySensitivity({
      rightPane,
      leftSidebar,
      doc,
      scrollContainers: [listBox, shortTree],
    });

    // 远离滚动条但仍在容器内：显现 3px 滚动条（is-scrollbar-visible），不加 is-scrollbar-hot
    doc.listeners.mousemove({ clientX: 900, clientY: 300 });
    assert.equal(listBox.classList.contains("is-scrollbar-visible"), true);
    assert.equal(listBox.classList.contains("is-scrollbar-hot"), false);
    assert.equal(shortTree.classList.contains("is-scrollbar-visible"), false);
    assert.equal(shortTree.classList.contains("is-scrollbar-hot"), false);

    // 挪出容器到左侧栏或顶栏外：滚动条立刻隐藏
    doc.listeners.mousemove({ clientX: 100, clientY: 300 });
    assert.equal(listBox.classList.contains("is-scrollbar-visible"), false);

    // 进入右侧 22px 热区且纵向在容器内：既显现又放大滚动条；无溢出的目录树保持不激活
    doc.listeners.mousemove({ clientX: 985, clientY: 300 });
    assert.equal(listBox.classList.contains("is-scrollbar-visible"), true);
    assert.equal(listBox.classList.contains("is-scrollbar-hot"), true);
    assert.equal(shortTree.classList.contains("is-scrollbar-hot"), false);

    // 纵向超出顶部工具栏区域：不显现也不放大
    doc.listeners.mousemove({ clientX: 985, clientY: 20 });
    assert.equal(listBox.classList.contains("is-scrollbar-visible"), false);
    assert.equal(listBox.classList.contains("is-scrollbar-hot"), false);

    // 按住滚动条拖拽即使鼠标横向偏离也保持显现与放大，松开恢复细态
    doc.listeners.mousedown({ clientX: 996, clientY: 200 });
    doc.listeners.mousemove({ clientX: 920, clientY: 300 });
    assert.equal(listBox.classList.contains("is-scrollbar-visible"), true);
    assert.equal(listBox.classList.contains("is-scrollbar-hot"), true);
    doc.listeners.mouseup({ clientX: 920, clientY: 300 });
    assert.equal(listBox.classList.contains("is-scrollbar-visible"), true);
    assert.equal(listBox.classList.contains("is-scrollbar-hot"), false);
  });
});
