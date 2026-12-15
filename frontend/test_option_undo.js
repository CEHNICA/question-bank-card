"use strict";
// #92 录题/题库编辑器：删除选择题选项后 Ctrl+Z 完整复原（含行可见性与内容）、多步撤销、Ctrl+Shift+Z/Ctrl+Y 重做、配图锁定保护、作用域隔离
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const helpersCode = fs.readFileSync(path.join(__dirname, "qb-editor-helpers.js"), "utf8");

class FakeEl {
  constructor(tag = "div", className = "", text = "") {
    this.tagName = tag.toUpperCase();
    this.className = className || "";
    this.textContent = text || "";
    this.value = "";
    this.hidden = false;
    this.disabled = false;
    this.tabIndex = 0;
    this.attributes = {};
    this.children = [];
    this.parentElement = null;
    this.listeners = new Map();
    this.classList = {
      _set: new Set(String(className || "").split(/\s+/).filter(Boolean)),
      add(...cls) { cls.forEach((c) => this._set.add(c)); },
      remove(...cls) { cls.forEach((c) => this._set.delete(c)); },
      contains(c) { return this._set.has(c); },
    };
  }
  append(...items) {
    for (const item of items) {
      if (item && typeof item === "object") {
        this.children.push(item);
        item.parentElement = this;
      }
    }
  }
  contains(node) {
    if (!node) return false;
    if (node === this) return true;
    return this.children.some((c) => c.contains?.(node));
  }
  querySelector(sel) {
    if (sel.startsWith(".")) {
      const cls = sel.slice(1);
      for (const c of this.children) {
        if (c.classList.contains(cls)) return c;
        const nested = c.querySelector?.(sel);
        if (nested) return nested;
      }
    }
    return null;
  }
  setAttribute(k, v) { this.attributes[k] = String(v); }
  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(fn);
  }
  dispatchEvent(ev) {
    const type = ev?.type || "";
    let cur = this;
    while (cur) {
      for (const fn of cur.listeners.get(type) || []) fn(ev);
      if (!ev?.bubbles) break;
      cur = cur.parentElement;
    }
  }
  focus() { this._focused = true; }
  click() {
    this.dispatchEvent({ type: "click", target: this, preventDefault() {}, stopPropagation() {} });
  }
}

function loadHelpers() {
  const windowObj = {};
  const sandbox = {
    window: windowObj,
    Event: class { constructor(type, init = {}) { this.type = type; this.bubbles = Boolean(init.bubbles); } },
  };
  vm.runInNewContext(helpersCode, sandbox);
  return windowObj.QBEditorHelpers;
}

function makeKeyEvent(key, { ctrlKey = true, shiftKey = false, target = null } = {}) {
  const ev = {
    type: "keydown",
    key,
    ctrlKey,
    metaKey: false,
    shiftKey,
    altKey: false,
    isComposing: false,
    target,
    defaultPrevented: false,
    stopped: false,
    preventDefault() { ev.defaultPrevented = true; },
    stopPropagation() { ev.stopped = true; },
  };
  return ev;
}

test("#92 选择题选项删除与 Ctrl+Z / Ctrl+Shift+Z 撤销重做", async (t) => {
  const H = loadHelpers();
  const createEl = (tag, cls, text) => new FakeEl(tag, cls, text);

  await t.test("1. 点 D 的 × 后按 Ctrl+Z，D 行和内容一起恢复，并弹可恢复提示", () => {
    const form = createEl("form", "editor");
    const toasts = [];
    let changeCount = 0;
    const ed = H.buildDynamicOptionEditor({
      optionKeys: ["A", "B", "C", "D", "E", "F"],
      initialOptions: { A: "1", B: "2", C: "3", D: "4" },
      initialFigures: [],
      createEl,
      shortcutRoot: form,
      onToast: (msg, tone) => toasts.push({ msg, tone }),
      onRemove: () => { changeCount += 1; },
      onChange: () => { changeCount += 1; },
    });
    form.append(ed.container);

    const removeD = ed.rows.D.querySelector(".option-remove-btn");
    assert.ok(removeD, "D 选项应有删除按钮");
    removeD.click();

    assert.equal(ed.rows.D.hidden, true, "删除后 D 行隐藏");
    assert.equal(ed.inputs.D.value, "", "删除后 D 内容清空");
    assert.deepEqual(ed.getVisibleKeys(), ["A", "B", "C"]);
    assert.ok(toasts.some((x) => x.msg.includes("已删除选项 D") && x.msg.includes("Ctrl+Z")));

    // 模拟按 Ctrl+Z（焦点在选项容器或弹窗根部）
    const ev = makeKeyEvent("z", { target: ed.container });
    form.dispatchEvent(ev);
    assert.equal(ev.defaultPrevented, true, "应拦截 Ctrl+Z");
    assert.equal(ed.rows.D.hidden, false, "Ctrl+Z 后 D 行必须重新显示");
    assert.equal(ed.inputs.D.value, "4", "Ctrl+Z 后 D 内容完整复原");
    assert.deepEqual({ ...ed.collectValues() }, { A: "1", B: "2", C: "3", D: "4" });
    assert.ok(changeCount >= 2, "删除与撤销均同步刷新状态");
  });

  await t.test("2. 连续删 C 再删 D -> 两次 Ctrl+Z 逐条逆序复原，Ctrl+Shift+Z / Ctrl+Y 重做", () => {
    const form = createEl("form", "editor");
    const ed = H.buildDynamicOptionEditor({
      optionKeys: ["A", "B", "C", "D"],
      initialOptions: { A: "甲", B: "乙", C: "丙", D: "丁" },
      initialFigures: [],
      createEl,
      shortcutRoot: form,
    });
    form.append(ed.container);

    ed.rows.C.querySelector(".option-remove-btn").click();
    assert.equal(ed.inputs.C.value, "");
    assert.equal(ed.rows.D.hidden, false, "D 有值，仍显示 4 行");

    ed.rows.D.querySelector(".option-remove-btn").click();
    assert.deepEqual(ed.getVisibleKeys(), ["A", "B"], "C/D 都清空后收缩到 minKeepCount=2");

    // 第一次 Ctrl+Z：恢复 D（C 仍为空）
    form.dispatchEvent(makeKeyEvent("z", { target: form }));
    assert.deepEqual(ed.getVisibleKeys(), ["A", "B", "C", "D"]);
    assert.equal(ed.inputs.D.value, "丁");
    assert.equal(ed.inputs.C.value, "");

    // 第二次 Ctrl+Z：恢复 C
    form.dispatchEvent(makeKeyEvent("z", { target: form }));
    assert.equal(ed.inputs.C.value, "丙");
    assert.equal(ed.inputs.D.value, "丁");

    // Ctrl+Shift+Z 重做删除 C
    form.dispatchEvent(makeKeyEvent("Z", { shiftKey: true, target: form }));
    assert.equal(ed.inputs.C.value, "");
    assert.equal(ed.inputs.D.value, "丁");

    // Ctrl+Y 重做删除 D
    form.dispatchEvent(makeKeyEvent("y", { target: form }));
    assert.deepEqual(ed.getVisibleKeys(), ["A", "B"]);
  });

  await t.test("3. 焦点在题干输入框时按 Ctrl+Z 不拦截，不串台撤销选项", () => {
    const form = createEl("form", "editor");
    const stemInput = createEl("textarea", "stem-input");
    form.append(stemInput);
    const ed = H.buildDynamicOptionEditor({
      optionKeys: ["A", "B", "C", "D"],
      initialOptions: { A: "1", B: "2", C: "3", D: "4" },
      createEl,
      shortcutRoot: form,
    });
    form.append(ed.container);

    ed.rows.D.querySelector(".option-remove-btn").click();
    assert.equal(ed.rows.D.hidden, true);

    const stemEv = makeKeyEvent("z", { target: stemInput });
    form.dispatchEvent(stemEv);
    assert.equal(stemEv.defaultPrevented, false, "焦点在题干框时绝不拦截 Ctrl+Z");
    assert.equal(ed.rows.D.hidden, true, "选项不应被连带撤销");
  });

  await t.test("4. 槽位被配图占用时不可删，且撤销/重做与 minKeepCount 下限始终守住", () => {
    const form = createEl("form", "editor");
    const ed = H.buildDynamicOptionEditor({
      optionKeys: ["A", "B", "C", "D"],
      initialOptions: { A: "1", B: "2", C: "3", D: "4" },
      initialFigures: [{ slot: "D", removed: false }],
      minKeepCount: 2,
      createEl,
      shortcutRoot: form,
    });
    form.append(ed.container);

    const removeD = ed.rows.D.querySelector(".option-remove-btn");
    assert.equal(removeD.hidden, true, "带配图的 D 槽位隐藏删除按钮");
    removeD.click();
    assert.equal(ed.inputs.D.value, "4", "强点也不可删带配图的槽位");

    // 删掉 C 再加图锁定 C -> 重做也不能把带图槽位隐藏，且 A/B 下限成立
    ed.rows.C.querySelector(".option-remove-btn").click();
    assert.equal(ed.rows.D.hidden, false);
    ed.undoOptions();
    assert.equal(ed.inputs.C.value, "3");
    ed.updateFigures([{ slot: "C", removed: false }, { slot: "D", removed: false }]);
    ed.redoOptions();
    assert.equal(ed.rows.C.hidden, false, "被配图锁住的槽位在重做时也不能被隐藏");
    assert.ok(ed.getVisibleKeys().length >= 2, "minKeepCount 下限始终成立");
  });
});
