"use strict";

// 滚动条和侧栏拖拽手柄在边界上重叠。鼠标在滚动条那侧（列表右边缘往左 12px，
// 或左栏右边缘往左 12px）时，给面板加 is-near-scrollbar，让拖拽手柄让开命中区。

const assert = require("node:assert/strict");
const { describe, it } = require("node:test");
const vm = require("node:vm");
const { eagleSource, functionRange } = require("./test_eagle_source");

const source = eagleSource();

function makeElement(rect = {}) {
  const classes = new Set();
  return {
    classes,
    getBoundingClientRect: () => ({ left: 0, right: 0, ...rect }),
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
});
