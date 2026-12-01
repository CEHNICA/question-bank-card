"use strict";

// 列表滑到底再往下滚时，给一次「弹一下」的反馈。
// Windows 上的 Chromium 没有橡皮筋，到底了毫无提示，老师会以为题没加载完。
// 这里只验证触发条件：必须在到底时往下滚才弹，滚回上面/列表本来就不够长都不弹。

const assert = require("node:assert/strict");
const { describe, it } = require("node:test");
const vm = require("node:vm");
const { eagleSource, functionRange } = require("./test_eagle_source");

const source = eagleSource();

function makeElement({ scrollHeight = 1000, clientHeight = 400, scrollTop = 600 } = {}) {
  const classes = new Set();
  const listeners = {};
  return {
    dataset: {},
    scrollHeight,
    clientHeight,
    scrollTop,
    classes,
    classList: {
      add: (name) => classes.add(name),
      remove: (name) => classes.delete(name),
      contains: (name) => classes.has(name),
    },
    addEventListener: (type, listener) => {
      listeners[type] = listener;
    },
    emit(type, event = {}) {
      if (listeners[type]) listeners[type](event);
    },
  };
}

function loadBounce() {
  const range = functionRange(source, "bindListBottomBounce");
  assert.ok(range.start >= 0, "workbench.js 必须提供 bindListBottomBounce");
  const sandbox = { setTimeout, clearTimeout };
  vm.runInNewContext(
    `${source.slice(range.start, range.end)}\nthis.bindListBottomBounce = bindListBottomBounce;`,
    sandbox
  );
  return sandbox.bindListBottomBounce;
}

describe("题库列表滑到底的弹动反馈", () => {
  it("1. 到底后继续往下滚才弹，往上滚或不到底不弹", () => {
    const bind = loadBounce();
    const el = makeElement();
    bind(el);

    el.emit("wheel", { deltaY: -120 });
    assert.equal(el.classList.contains("is-bottom-bounce"), false, "往上滚不该弹");

    el.scrollTop = 400;
    el.emit("wheel", { deltaY: 120 });
    assert.equal(el.classList.contains("is-bottom-bounce"), false, "还没到底不该弹");

    el.scrollTop = 600;
    el.emit("wheel", { deltaY: 120 });
    assert.equal(el.classList.contains("is-bottom-bounce"), true, "到底后继续往下滚应弹一下");
  });

  it("2. 列表本身不够长（没有滚动条）时不弹", () => {
    const bind = loadBounce();
    const el = makeElement({ scrollHeight: 400, clientHeight: 400, scrollTop: 0 });
    bind(el);
    el.emit("wheel", { deltaY: 120 });
    assert.equal(el.classList.contains("is-bottom-bounce"), false);
  });

  it("3. 同一次弹动结束后才能再弹，重复绑定不会叠加监听", () => {
    const bind = loadBounce();
    const el = makeElement();
    bind(el);
    bind(el);

    el.emit("wheel", { deltaY: 120 });
    assert.equal(el.classList.contains("is-bottom-bounce"), true);

    el.emit("animationend", { animationName: "listBottomBounce" });
    assert.equal(el.classList.contains("is-bottom-bounce"), false, "动画结束后应清掉类名，下一次还能弹");

    el.emit("wheel", { deltaY: 120 });
    assert.equal(el.classList.contains("is-bottom-bounce"), true);
  });
});
