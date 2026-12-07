"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { describe, it } = require("node:test");
const H = require("./qb-editor-helpers.js");
const ShortcutHelp = require("./shortcut-help.js");

const appJs = fs.readFileSync(path.join(__dirname, "app.js"), "utf8");
const indexHtml = fs.readFileSync(path.join(__dirname, "index.html"), "utf8");
const basketJs = fs.readFileSync(path.join(__dirname, "eagle", "workbench-export.js"), "utf8");

function makeFakeElement(tag, className = "", text = undefined) {
  const attrs = new Map();
  const listeners = new Map();
  const classes = new Set(String(className || "").split(/\s+/).filter(Boolean));
  const node = {
    tagName: String(tag).toUpperCase(),
    className: String(className || ""),
    children: [],
    dataset: {},
    hidden: false,
    disabled: false,
    tabIndex: 0,
    value: "",
    textContent: text === undefined || text === null ? "" : String(text),
    title: "",
    type: "",
    focused: false,
    classList: {
      add(...items) {
        items.forEach((c) => classes.add(c));
        node.className = [...classes].join(" ");
      },
      remove(...items) {
        items.forEach((c) => classes.delete(c));
        node.className = [...classes].join(" ");
      },
      toggle(c, force) {
        const next = force === undefined ? !classes.has(c) : Boolean(force);
        if (next) classes.add(c);
        else classes.delete(c);
        node.className = [...classes].join(" ");
        return next;
      },
      contains(c) {
        return classes.has(c);
      }
    },
    append(...items) {
      for (const item of items) {
        if (item !== null && item !== undefined) node.children.push(item);
      }
    },
    setAttribute(k, v) {
      attrs.set(k, String(v));
    },
    getAttribute(k) {
      return attrs.has(k) ? attrs.get(k) : null;
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    dispatchEvent(event) {
      const list = listeners.get(event.type) || [];
      for (const fn of list) fn(event);
      return true;
    },
    focus() {
      node.focused = true;
    },
    click() {
      node.dispatchEvent({ type: "click", preventDefault() {}, stopPropagation() {} });
    },
    key(key) {
      let prevented = false;
      node.dispatchEvent({
        type: "keydown",
        key,
        preventDefault() {
          prevented = true;
        },
        stopPropagation() {}
      });
      return prevented;
    }
  };
  return node;
}

describe("题型选择升级：元数据、纠偏建议与分段胶囊", () => {
  it("暴露 5 种标准题型与 1–5 快捷键映射", () => {
    assert.deepEqual(
      H.QUESTION_TYPE_META.map((m) => [m.code, m.short, m.key]),
      [
        ["single_choice", "单选", "1"],
        ["multiple_choice", "多选", "2"],
        ["fill_blank", "填空", "3"],
        ["true_false", "判断", "4"],
        ["free_response", "解答", "5"]
      ]
    );
    assert.equal(H.getQuestionTypeMeta("unknown").label, "题型未定");
    assert.equal(H.getQuestionTypeMeta("missing").code, "unknown");
  });

  it("parseTypeFlag 精确识别无空格填空与大题标题冲突旗标", () => {
    const noSlot = H.parseTypeFlag("题型标成填空题，但题干里没有可填的空格；请对照原卷选一下题型");
    assert.equal(noSlot?.kind, "fill_no_slot");

    const conflict = H.parseTypeFlag("卷面的大题标题写着这一段是解答题，卡上却是填空题；请在题卡上选一下题型");
    assert.equal(conflict?.kind, "section_conflict");
    assert.equal(conflict?.expectedType, "free_response");
    assert.equal(conflict?.currentType, "fill_blank");

    assert.equal(H.parseTypeFlag("选项 B 和 C 读成了一模一样的内容"), null);
  });

  it("suggestQuestionType 为无空格填空求最值题推荐解答题", () => {
    const rec = H.suggestQuestionType({
      question_type: "fill_blank",
      stem: "已知 $a^2+b^2=1$，求 $(a+1)(b+2)$ 的最大值",
      options: {},
      flags: ["题型标成填空题，但题干里没有可填的空格；请对照原卷选一下题型"]
    });
    assert.equal(rec?.type, "free_response");
    assert.equal(rec?.kind, "fill_no_slot");
  });

  it("suggestQuestionType 支持选项、判断、标题冲突与题型未定场景", () => {
    assert.equal(
      H.suggestQuestionType({
        question_type: "fill_blank",
        stem: "（多选）下列说法正确的是",
        options: { A: "1", B: "2" },
        flags: ["题型标成填空题，但题干里没有可填的空格；请对照原卷选一下题型"]
      })?.type,
      "multiple_choice"
    );
    assert.equal(
      H.suggestQuestionType({
        question_type: "fill_blank",
        stem: "判断正误：0 是最小的正整数。",
        options: {},
        flags: ["题型标成填空题，但题干里没有可填的空格；请对照原卷选一下题型"]
      })?.type,
      "true_false"
    );
    assert.equal(
      H.suggestQuestionType({
        question_type: "free_response",
        stem: "树高等于 ____ 米。",
        flags: ["卷面的大题标题写着这一段是填空题，卡上却是解答题；请在题卡上选一下题型"]
      })?.type,
      "fill_blank"
    );
    assert.equal(
      H.suggestQuestionType({
        question_type: "unknown",
        stem: "若 $x+1=3$，则 $x=$ ______。"
      })?.type,
      "fill_blank"
    );
    assert.equal(
      H.suggestQuestionType({
        question_type: "unknown",
        stem: "已知集合 $A$。\n(1) 求 $A$；\n(2) 证明 $A \\subset B$。"
      })?.type,
      "free_response"
    );
    assert.equal(
      H.suggestQuestionType({
        question_type: "free_response",
        stem: "计算 $1+1$。",
        flags: []
      }),
      null
    );
  });

  it("buildTypeSegmentControl 与隐藏原生 <select> 双向同步并支持方向键", () => {
    const select = makeFakeElement("select");
    select.setAttribute("aria-label", "题型");
    const optUnknown = makeFakeElement("option", "", "题型未定");
    optUnknown.value = "unknown";
    select.append(optUnknown);
    for (const meta of H.QUESTION_TYPE_META) {
      const opt = makeFakeElement("option", "", meta.label);
      opt.value = meta.code;
      select.append(opt);
    }
    select.value = "fill_blank";

    let changes = 0;
    select.addEventListener("change", () => {
      changes += 1;
    });

    const seg = H.buildTypeSegmentControl(select, {
      createEl: makeFakeElement,
      allowUnknown: true,
      unknownLabel: "未定",
      showIcons: false
    });
    assert.equal(select.hidden, true);
    assert.equal(select.getAttribute("aria-hidden"), "true");
    assert.equal(seg.buttons.get("fill_blank").getAttribute("aria-checked"), "true");

    // 点击解答题触发 select 同步与 change 事件
    seg.buttons.get("free_response").click();
    assert.equal(select.value, "free_response");
    assert.equal(changes, 1);
    assert.equal(seg.buttons.get("free_response").getAttribute("aria-checked"), "true");

    // 方向键向右循环切回未定/下一项
    const prevented = seg.buttons.get("free_response").key("ArrowLeft");
    assert.equal(prevented, true);
    assert.equal(select.value, "true_false");

    // 外部代码隐藏 unknown 并禁用 select 后 sync 同步
    optUnknown.hidden = true;
    select.disabled = true;
    seg.sync();
    assert.equal(seg.buttons.get("unknown").hidden, true);
    assert.equal(seg.buttons.get("single_choice").disabled, true);
  });

  it("快捷键说明与前端入口接线完整", () => {
    const reviewKeys = ShortcutHelp.reference("review").more.flatMap((r) => r.keys);
    const compareKeys = ShortcutHelp.reference("review", { comparison: true }).more.flatMap((r) => r.keys);
    assert.ok(reviewKeys.includes("T"));
    assert.ok(compareKeys.includes("T"));

    assert.match(indexHtml, /id="viewerTypeHost"/);
    assert.match(appJs, /function openTypePopover\(/);
    assert.match(appJs, /function typeDecisionStrip\(/);
    assert.match(appJs, /class="flag-type-action"|el\("li", "flag-type-action"\)/);
    assert.match(appJs, /confirm: true/);
    assert.match(appJs, /撤销（改回/);
    assert.match(appJs, /case "t":/);
    assert.match(basketJs, /applyBasketBulkQuestionType\('/);
    assert.match(basketJs, /saveBasketQuestionType\('/);
  });
});
