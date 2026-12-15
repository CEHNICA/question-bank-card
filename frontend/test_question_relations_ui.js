"use strict";
// 覆盖 #104（属性栏移除常驻行、右键一级 flyout 缓存零阻塞、浮层 dialog 懒加载与防竞态、去除 questionsData[0] 兜底）
// 与 #105（公式按段安全截断、KaTeX 渲染、去 -webkit-line-clamp、显示 short_id、浮层定位与滚动上限）
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { eagleSource } = require("./test_eagle_source");

const relationsCode = fs.readFileSync(
  path.join(__dirname, "eagle", "workbench-relations.js"),
  "utf8"
);
const indexHtml = fs.readFileSync(path.join(__dirname, "eagle", "index.html"), "utf8");
const workbenchCss = fs.readFileSync(path.join(__dirname, "eagle", "workbench.css"), "utf8");
const workbenchBundle = eagleSource();

function makeEl(tag, id = "") {
  const attrs = new Map();
  const listeners = new Map();
  const classSet = new Set();
  const styleObj = {
    _props: new Map(),
    setProperty(k, v) {
      this._props.set(k, v);
    },
  };
  const el = {
    tagName: tag.toUpperCase(),
    id,
    hidden: false,
    open: false,
    disabled: false,
    draggable: false,
    isConnected: true,
    className: "",
    textContent: "",
    title: "",
    dataset: {},
    style: styleObj,
    children: [],
    elements: {
      namedItem(name) {
        return el._formFields?.[name] || null;
      },
    },
    classList: {
      add(...cls) {
        cls.forEach((c) => classSet.add(c));
      },
      remove(...cls) {
        cls.forEach((c) => classSet.delete(c));
      },
      toggle(c, force) {
        if (force === undefined) {
          if (classSet.has(c)) classSet.delete(c);
          else classSet.add(c);
        } else if (force) classSet.add(c);
        else classSet.delete(c);
      },
      contains(c) {
        return classSet.has(c);
      },
    },
    setAttribute(k, v) {
      attrs.set(k, String(v));
      if (k === "open") el.open = true;
    },
    removeAttribute(k) {
      attrs.delete(k);
      if (k === "open") el.open = false;
    },
    getAttribute(k) {
      return attrs.get(k) || null;
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    dispatchEvent(ev) {
      const list = listeners.get(ev.type) || [];
      for (const fn of list) fn(ev);
    },
    append(...nodes) {
      for (const n of nodes) el.children.push(n);
    },
    replaceChildren(...nodes) {
      el.children = [...nodes];
    },
    get childElementCount() {
      return el.children.length;
    },
    querySelector(sel) {
      if (sel === "section") return el._section || null;
      if (sel === "[role=status]") return el._status || null;
      if (sel === "form") return el._form || null;
      if (sel === ".inspector-relations-count") return el._countEl || null;
      return null;
    },
    reset() {
      el._resetCount = (el._resetCount || 0) + 1;
    },
    showModal() {
      el.open = true;
    },
    close() {
      el.open = false;
    },
    getBoundingClientRect() {
      return el._rect || { left: 960, right: 1000, top: 48, bottom: 72, width: 40, height: 24 };
    },
    offsetHeight: 220,
  };
  return el;
}

function createSandbox(opts = {}) {
  const katexCalls = [];
  const fetchCalls = [];
  const bodyChildren = [];
  const inspectorBtn = makeEl("button", "inspectorRelationsBtn");
  inspectorBtn.classList.add("hidden");
  inspectorBtn._countEl = makeEl("span");
  inspectorBtn._countEl.hidden = true;

  const dialog = makeEl("dialog", "questionRelationsDialog");
  dialog._section = makeEl("section");
  dialog._status = makeEl("p");
  dialog._form = makeEl("form");
  dialog._form._formFields = {
    child: { value: "" },
    kind: { value: "guiding" },
  };
  const closeBtn = makeEl("button", "questionRelationsDialogClose");
  const idBadge = makeEl("span", "questionRelationsDialogId");

  const byId = new Map([
    ["inspectorRelationsBtn", inspectorBtn],
    ["questionRelationsDialog", dialog],
    ["questionRelationsDialogClose", closeBtn],
    ["questionRelationsDialogId", idBadge],
  ]);

  const document = {
    getElementById(id) {
      return byId.get(id) || null;
    },
    createElement(tag) {
      return makeEl(tag);
    },
    body: {
      append(...nodes) {
        bodyChildren.push(...nodes);
      },
    },
  };

  const windowObj = {
    innerWidth: 1280,
    innerHeight: 800,
    CSS: { supports: () => false },
    setTimeout,
    clearTimeout,
    confirm: () => true,
    triggerKaTeX(target) {
      katexCalls.push(target);
    },
  };

  const fetchImpl =
    opts.fetch ||
    (async (url, init) => {
      const payload = JSON.parse(init.body);
      fetchCalls.push({ url, payload });
      return {
        ok: true,
        async json() {
          return {
            root: payload.parent_id,
            parents: [],
            edges: [
              { id: "e1", parent_id: payload.parent_id, child_id: "q2", relation_type: "guiding", sort_order: 1, note: "" },
            ],
            nodes: {
              [payload.parent_id]: { short_id: "Q-root01", number: 1, stem: "主线题" },
              q2: {
                short_id: "Q-child2",
                number: 2,
                stem: "设 $\\alpha_1,\\alpha_2$ 是 $K^s$ 中的列向量组，求 $\\frac{a}{b}$。",
              },
            },
          };
        },
      };
    });

  const ctx = vm.createContext({
    window: windowObj,
    document,
    fetch: fetchImpl,
    setTimeout,
    clearTimeout,
  });
  vm.runInContext(relationsCode, ctx);
  return {
    QR: windowObj.QuestionRelations,
    renderQuestionRelations: windowObj.renderQuestionRelations,
    inspectorBtn,
    dialog,
    closeBtn,
    idBadge,
    katexCalls,
    fetchCalls,
    bodyChildren,
  };
}

test("#104 & #105 问题脉络：结构、公式安全截断、渲染与竞态守卫", async (t) => {
  await t.test("1. 属性栏移除常驻 <details id=questionRelations>，保留标题不占行入口与 <dialog>", () => {
    assert.doesNotMatch(indexHtml, /<details\s+id="questionRelations"/);
    assert.match(indexHtml, /id="inspectorRelationsBtn"/);
    assert.match(indexHtml, /<dialog\s+id="questionRelationsDialog"/);
  });

  await t.test("2. CSS 移除 -webkit-line-clamp 防止拦腰截断高公式，并声明双向 anchor fallback 与滚动上限", () => {
    assert.doesNotMatch(workbenchCss, /#questionRelations[\s\S]{0,200}-webkit-line-clamp/);
    assert.match(workbenchCss, /position-try-fallbacks:\s*flip-block,\s*flip-inline,\s*flip-block flip-inline/);
    assert.match(workbenchCss, /position-visibility:\s*anchors-visible/);
    assert.match(workbenchCss, /\.relation-hover-popover[\s\S]{0,240}max-block-size:/);
    assert.match(workbenchCss, /\.relation-hover-popover[\s\S]{0,240}overflow-y:\s*auto/);
  });

  await t.test("3. 右键一级飞出包含「问题脉络」（不在更多中），并调用 triggerKaTeX，批量模式下隐藏", () => {
    assert.match(workbenchBundle, /title:\s*'问题脉络'/);
    assert.match(workbenchBundle, /const isBatchContext = selectedQuestionIds\.size > 1;/);
    assert.match(workbenchBundle, /menuEl\.innerHTML = menuHtml;\s*if \(typeof triggerKaTeX === 'function'\) triggerKaTeX\(menuEl\);/);
    assert.match(workbenchBundle, /window\.renderQuestionRelations\?\.\(explicitCurr\?\.id \|\| null,/);
  });

  await t.test("4. truncateMathText 绝不切在 $...$ / $$...$$ 内部，且输出 $ 个数为偶数", () => {
    const { QR } = createSandbox();
    const longStem =
      "设 $\\alpha_1,\\alpha_2,\\cdots,\\alpha_n$ 是 $K^s$ 中的列向量组。" +
      "如果这个列向量组线性相关，它跟线性方程组有什么联系？" +
      "把定义中的关系式 $c_1\\alpha_1 + c_2\\alpha_2 + c_3\\alpha_3 = 0$ 写成矩阵形式。";
    const clipped = QR.truncateMathText(longStem, 90);
    assert.ok(clipped.endsWith("…"));
    assert.equal((clipped.match(/\$/g) || []).length % 2, 0);
    assert.ok(!clipped.slice(0, -1).endsWith("$"));

    const displayStem = "甲".repeat(75) + "$$\\frac{a+b}{c+d} + \\sum_{i=1}^{n} x_i = 0$$" + "后缀";
    const clippedDisp = QR.truncateMathText(displayStem, 80);
    assert.equal(clippedDisp, "甲".repeat(75) + "…");
    assert.equal((clippedDisp.match(/\$/g) || []).length, 0);
  });

  await t.test("5. 切题和右键构建 flyout 绝不发网络请求；未缓存不显示数字，已缓存显示准确条数/未关联", () => {
    const { QR, renderQuestionRelations, inspectorBtn, fetchCalls } = createSandbox();
    renderQuestionRelations("q1", "", () => {}, () => {});
    assert.equal(fetchCalls.length, 0, "切题不得发起网络请求");
    assert.equal(inspectorBtn.classList.contains("hidden"), false);

    // 未缓存：current 为空字符串，不谎称「未关联」
    const uncached = QR.buildContextMenuFlyout("q1");
    assert.equal(uncached.current, "");
    assert.match(uncached.itemsHtml, /打开问题脉络面板…/);
    assert.equal(fetchCalls.length, 0, "右键构建 flyout 不得发请求");

    // 已缓存 2 条：显示「2 条」+ short_id + 可点击跳转
    QR.setCachedForTest("q1", {
      root: "q1",
      parents: [{ id: "p1", parent_id: "q0", child_id: "q1", relation_type: "guiding" }],
      edges: [{ id: "e1", parent_id: "q1", child_id: "q2", relation_type: "guiding" }],
      nodes: {
        q0: { short_id: "Q-main00", stem: "主线 $\\sin x$" },
        q2: { short_id: "Q-sub002", stem: "子问 $\\cos x$" },
      },
    });
    const cachedTwo = QR.buildContextMenuFlyout("q1");
    assert.equal(cachedTwo.current, "2 条");
    assert.match(cachedTwo.itemsHtml, /Q-main00/);
    assert.match(cachedTwo.itemsHtml, /Q-sub002/);

    // 已缓存 0 条：显示「未关联」
    QR.setCachedForTest("qEmpty", { root: "qEmpty", parents: [], edges: [], nodes: {} });
    const cachedZero = QR.buildContextMenuFlyout("qEmpty");
    assert.equal(cachedZero.current, "未关联");
    assert.match(cachedZero.itemsHtml, /尚未关联其他题目/);
  });

  await t.test("6. 打开浮层懒加载、调用 triggerKaTeX、展示 short_id，且防快速切题竞态", async () => {
    /** @type {Array<(v: any) => void>} */
    const resolvers = [];
    const { QR, dialog, katexCalls } = createSandbox({
      fetch: (_url, init) => {
        const body = JSON.parse(init.body);
        return new Promise((resolve) => {
          resolvers.push((data) =>
            resolve({
              ok: true,
              async json() {
                return data || { root: body.parent_id, parents: [], edges: [], nodes: {} };
              },
            })
          );
        });
      },
    });

    QR.setActive("q1", "", () => {}, () => {});
    QR.openModal("q1");
    assert.equal(dialog.open, true);
    // 快速切换到 q2，旧请求后返回也不得覆盖 q2 的内容
    QR.openModal("q2");
    assert.equal(resolvers.length, 2);

    // 先让新请求 (q2) 返回
    resolvers[1]({
      root: "q2",
      parents: [],
      edges: [{ id: "e2", parent_id: "q2", child_id: "q9", relation_type: "guiding", sort_order: 1 }],
      nodes: {
        q2: { short_id: "Q-new002", stem: "新题" },
        q9: { short_id: "Q-sub009", stem: "求解 $\\frac{1}{x}$" },
      },
    });
    await new Promise((r) => setImmediate(r));
    assert.ok(katexCalls.includes(dialog._section), "浮层列表渲染后必须调 triggerKaTeX");
    const renderedText = JSON.stringify(dialog._section.children);
    assert.match(renderedText, /Q-sub009/);

    // 旧请求 (q1) 迟到返回，应被 revision 守卫丢弃
    resolvers[0]({
      root: "q1",
      parents: [],
      edges: [{ id: "e1", parent_id: "q1", child_id: "qOld", relation_type: "guiding", sort_order: 1 }],
      nodes: {
        q1: { short_id: "Q-old001", stem: "旧题" },
        qOld: { short_id: "Q-stale9", stem: "过期数据" },
      },
    });
    await new Promise((r) => setImmediate(r));
    const afterStale = JSON.stringify(dialog._section.children);
    assert.doesNotMatch(afterStale, /Q-stale9/, "过期请求不得覆盖当前浮层内容");
    assert.match(afterStale, /Q-sub009/);
  });
});
