"use strict";
// 题干段间插图 + 原卷同行多图组 + 2行双线底对齐 + A4/Word 缩放一致性测试
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const QB = require("./qb-render.js");
const ExamLayout = require("./exam-layout.js");
const { figuresFromBoxes } = require("./app.js");

function mkDoc() {
  const doc = {
    createElement(tag) {
      const node = {
        tagName: tag.toUpperCase(),
        className: "",
        children: [],
        childNodes: [],
        textContent: "",
        dataset: {},
        style: {
          _props: {},
          setProperty(k, v) { this._props[k] = String(v); },
          getPropertyValue(k) { return this._props[k] || ""; },
        },
        ownerDocument: doc,
        parentElement: null,
        parentNode: null,
        classList: {
          add(...c) {
            const set = new Set(node.className ? node.className.split(/\s+/).filter(Boolean) : []);
            c.forEach((x) => set.add(x));
            node.className = [...set].join(" ");
          },
          remove(...c) {
            node.className = node.className.split(/\s+/).filter((x) => x && !c.includes(x)).join(" ");
          },
          contains(c) {
            return node.className.split(/\s+/).includes(c);
          },
          toggle(c, force) {
            const has = this.contains(c);
            const next = force === undefined ? !has : Boolean(force);
            if (next) this.add(c); else this.remove(c);
          },
        },
        append(...kids) {
          kids.forEach((kid) => {
            if (kid && kid._isFragment) {
              this.append(...kid.children);
              return;
            }
            if (kid && typeof kid === "object") {
              kid.parentElement = node;
              kid.parentNode = node;
            }
            node.childNodes.push(kid);
            if (kid && kid.nodeType !== 3) node.children.push(kid);
          });
        },
        appendChild(kid) { this.append(kid); return kid; },
        prepend(kid) {
          if (kid && typeof kid === "object") { kid.parentElement = node; kid.parentNode = node; }
          node.childNodes.unshift(kid);
          if (kid && kid.nodeType !== 3) node.children.unshift(kid);
        },
        replaceChildren(...kids) { node.children = []; node.childNodes = []; this.append(...kids); },
        before(...siblings) {
          const parent = node.parentElement;
          if (!parent) return;
          const idx = parent.children.indexOf(node);
          const flat = [];
          siblings.forEach((s) => (s && s._isFragment ? flat.push(...s.children) : flat.push(s)));
          flat.forEach((s) => { if (s && typeof s === "object") { s.parentElement = parent; s.parentNode = parent; } });
          if (idx >= 0) parent.children.splice(idx, 0, ...flat);
          const cnIdx = parent.childNodes.indexOf(node);
          if (cnIdx >= 0) parent.childNodes.splice(cnIdx, 0, ...flat);
        },
        replaceWith(...replacements) {
          const parent = node.parentElement;
          if (!parent) return;
          const flat = [];
          replacements.forEach((r) => (r && r._isFragment ? flat.push(...r.children) : flat.push(r)));
          flat.forEach((r) => { if (r && typeof r === "object") { r.parentElement = parent; r.parentNode = parent; } });
          const idx = parent.children.indexOf(node);
          if (idx >= 0) parent.children.splice(idx, 1, ...flat);
          const cnIdx = parent.childNodes.indexOf(node);
          if (cnIdx >= 0) parent.childNodes.splice(cnIdx, 1, ...flat);
        },
        remove() { this.replaceWith(); },
        setAttribute(k, v) {
          node[k] = String(v);
          if (k.startsWith("data-")) {
            const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
            node.dataset[camel] = String(v);
          }
        },
        getAttribute(k) { return node[k] ?? null; },
        get firstElementChild() { return node.children[0] || null; },
        get previousElementSibling() {
          const p = node.parentElement;
          if (!p) return null;
          const idx = p.children.indexOf(node);
          return idx > 0 ? p.children[idx - 1] : null;
        },
        querySelectorAll(sel) {
          const parts = sel.trim().split(/\s+/);
          const matchOne = (el, token) => {
            if (!el || el.nodeType === 3) return false;
            if (token.startsWith(".")) return el.classList?.contains(token.slice(1));
            if (token.startsWith("[") && token.endsWith("]")) {
              const attr = token.slice(1, -1);
              return attr in el || (attr.startsWith("data-") && attr.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase()) in (el.dataset || {}));
            }
            return el.tagName === token.toUpperCase();
          };
          const out = [];
          const walk = (n, ancestors) => {
            if (!n || typeof n !== "object") return;
            for (const child of n.children || []) {
              const chain = [...ancestors, child];
              if (matchOne(child, parts[parts.length - 1])) {
                let pIdx = parts.length - 2;
                let aIdx = chain.length - 2;
                while (pIdx >= 0 && aIdx >= 0) {
                  if (matchOne(chain[aIdx], parts[pIdx])) pIdx -= 1;
                  aIdx -= 1;
                }
                if (pIdx < 0) out.push(child);
              }
              walk(child, chain);
            }
          };
          walk(node, []);
          return out;
        },
        querySelector(sel) { return this.querySelectorAll(sel)[0] || null; },
        addEventListener() {},
        getBoundingClientRect() { return { left: 0, top: 0, width: 100, height: 20 }; },
      };
      return node;
    },
    createTextNode(text) { return { nodeType: 3, textContent: String(text), nodeValue: String(text), length: String(text).length }; },
    createDocumentFragment() {
      const frag = {
        _isFragment: true,
        children: [],
        append(...kids) { kids.forEach((k) => (k && k._isFragment ? frag.children.push(...k.children) : frag.children.push(k))); },
      };
      return frag;
    },
    createRange() {
      return { setStart() {}, setEnd() {}, getClientRects: () => [{ left: 10, top: 10, width: 8, height: 18 }] };
    },
  };
  return doc;
}

const PHYSICS_STEM = [
  "某同学想把一个有清晰刻度，但量程和内阻未知的电流表 $A_x$ 改装成一个大量程的电压表，他设计如图甲的电路测量 $A_x$ 的量程及内阻，可供使用的器材如下。",
  "A、待测电流表 $A_x$；B、标准电流表 $A_0$（内阻未知）；C、电阻箱 $R_0$；D、定值电阻 $R_1$；E、滑动变阻器 $R$；F、开关 $S$、导线若干",
  "（1）请在图乙的实物图中，用笔画线将电路连接完整。",
  "（2）处理实验数据，得到如图丙所示的线性关系图像。",
].join("\n");

test("resolveStemFigureAnchors: 四图共享锚点归入同一段间插入组，单换行不被吞", () => {
  const figs = ["甲", "乙", "丙", "丁"].map((cap, i) => ({
    slot: "stem",
    url: `/media/f${i}.png`,
    bbox: [50 + i * 220, 200, 250 + i * 220, 380],
    caption: cap,
    anchor: "可供使用的器材如下。",
    anchor_host: "stem",
    row_group: "r1",
  }));
  const chunks = QB.resolveStemFigureAnchors(PHYSICS_STEM, figs);
  assert.equal(chunks.length, 2);
  assert.equal(PHYSICS_STEM.slice(chunks[0].start, chunks[0].end).endsWith("可供使用的器材如下。"), true);
  assert.equal(chunks[0].figures.length, 4);
  assert.equal(PHYSICS_STEM.slice(chunks[1].start, chunks[1].end).startsWith("A、待测电流表"), true);
  assert.equal(chunks[1].figures.length, 0);
});

test("resolveStemFigureAnchors: 标点微改可归一化续配，公式内/重复词安全回退末尾", () => {
  const modified = PHYSICS_STEM.replace("可供使用的器材如下。", "可供使用的器材如下：");
  const ok = QB.resolveStemFigureAnchors(modified, [{ slot: "stem", anchor: "可供使用的器材如下。" }]);
  assert.equal(ok.length, 2, "仅改句末标点不应脱锚");
  assert.equal(modified.slice(ok[0].start, ok[0].end).endsWith("如下："), true);

  // 公式内部不切分
  const mathStem = "已知 $a + b = c$，则后续还有一段完整文字说明。";
  const inMath = QB.resolveStemFigureAnchors(mathStem, [{ slot: "stem", anchor: "a + b" }]);
  assert.equal(inMath.length, 1, "锚点落在公式内部必须回退到末尾");

  // 重复出现的短词不乱插
  const dupStem = "如图所示，求值。\n如图所示，求面积。";
  const dup = QB.resolveStemFigureAnchors(dupStem, [{ slot: "stem", anchor: "如图所示" }]);
  assert.equal(dup.length, 1, "重复锚点必须安全回退末尾");
});

test("stemParagraphAnchors: 列出可插图段落且不重复列出末尾段", () => {
  const choices = QB.stemParagraphAnchors(PHYSICS_STEM);
  assert.equal(choices.length, 3, "共 4 段，前 3 段可作为段间插图点");
  assert.equal(choices[0].index, 0);
  assert.ok(choices[0].anchor.endsWith("可供使用的器材如下。"));
});

test("stemParagraphAnchors: 下拉摘要是人话，不露 LaTeX 与表格源码", () => {
  const stem = [
    "绘制了如下统计图表：",
    "| 组别 | 分数/分 | 频数 |",
    "| --- | --- | --- |",
    "| $A$ | $60 < x \\le 70$ | 38 |",
    "| $D$ | $90 < x \\le 100$ | $m$ |",
    "（1）求得 $m=$___，$n=$___；",
    "（2）求 $\\frac{1}{2}\\pi$ 的值。",
  ].join("\n");
  const previews = QB.stemParagraphAnchors(stem).map((item) => item.preview);
  assert.ok(previews.includes("〔表格 3 行〕"), previews.join(" / "));
  assert.ok(previews.some((text) => text.includes("m=___")), previews.join(" / "));
  previews.forEach((text) => assert.doesNotMatch(text, /[$\\{}]/, `摘要不该出现源码字符：${text}`));
  assert.equal(QB.readableStemPreview("$90 < x \\le 100$"), "90 < x ≤ 100");
  assert.equal(QB.readableStemPreview("$\\frac{1}{2}\\pi$"), "(1)/(2)π");
});

test("renderQuestion: 同行 4 图段间插图渲染为 .qb-figure-row-group.has-captions 且保留原比例权重", () => {
  const prevDoc = global.document;
  global.document = mkDoc();
  try {
    const host = global.document.createElement("div");
    const figs = [
      { slot: "stem", url: "/m/1.png", bbox: [50, 200, 270, 380], caption: "甲", anchor: "可供使用的器材如下。", row_group: "r1", layout: "auto" },
      { slot: "stem", url: "/m/2.png", bbox: [280, 200, 500, 380], caption: "乙", anchor: "可供使用的器材如下。", row_group: "r1", layout: "auto" },
      { slot: "stem", url: "/m/3.png", bbox: [510, 200, 670, 380], caption: "丙", anchor: "可供使用的器材如下。", row_group: "r1", layout: "auto" },
      { slot: "stem", url: "/m/4.png", bbox: [680, 200, 900, 380], caption: "丁", anchor: "可供使用的器材如下。", row_group: "r1", layout: "auto" },
    ];
    QB.renderQuestion(host, { number: 12, stem: PHYSICS_STEM, figures: figs }, { showAnswer: "none", trackSource: true });
    // 同级拓扑：.qb-stem -> .qb-figures -> .qb-stem.qb-stem-cont
    assert.equal(host.children.length, 3);
    assert.equal(host.children[0].className, "qb-stem");
    assert.equal(host.children[1].classList.contains("qb-figures"), true);
    assert.equal(host.children[2].classList.contains("qb-stem-cont"), true);
    // 锚定+同行组的 layout:"auto" 绝不能被劫持成右上浮动
    assert.equal(host.querySelectorAll(".is-float-auto").length, 0);
    const group = host.querySelector(".qb-figure-row-group");
    assert.ok(group, "必须渲染同行容器");
    assert.equal(group.classList.contains("has-captions"), true);
    assert.equal(group.getAttribute("data-count"), "4");
    assert.match(group.style.gridTemplateColumns, /220\.00fr.*220\.00fr.*160\.00fr.*220\.00fr/);
    assert.equal(host.querySelectorAll(".qb-figure-caption").length, 4);
    // previewSelection 能跨续段定位光标
    const contOffset = PHYSICS_STEM.indexOf("请在图乙");
    const hit = QB.previewSelection(host, { field: "stem", start: contOffset, end: contOffset });
    assert.ok(hit, "多段题干中续段光标定位仍须有效");
    assert.equal(hit.field, "stem");
  } finally {
    global.document = prevDoc;
  }
});

test("exam-layout applyFigureOverrides: 支持多处 .qb-figures 与同行组内手动 breaks 拆分", () => {
  const doc = mkDoc();
  const work = doc.createElement("div");
  const q = doc.createElement("div");
  q.className = "print-question";
  q.dataset.questionId = "q-exp";

  const row1 = doc.createElement("div");
  row1.className = "qb-figures has-row-group";
  const group = doc.createElement("div");
  group.className = "qb-figure-row-group has-captions";
  group.dataset.rowGroup = "r1";
  for (let i = 0; i < 4; i += 1) {
    const f = doc.createElement("figure");
    f.className = "qb-figure";
    const img = doc.createElement("img");
    f.append(img);
    group.append(f);
  }
  row1.append(group);

  const row2 = doc.createElement("div");
  row2.className = "qb-figures";
  const f5 = doc.createElement("figure");
  f5.className = "qb-figure";
  f5.append(doc.createElement("img"));
  row2.append(f5);

  q.append(row1, row2);
  work.append(q);

  ExamLayout.applyFigureOverrides(work, {
    figure_align: "center",
    figure_overrides: {
      "q-exp": { width: { 0: 40, 4: 55 }, breaks: [2] },
    },
  });

  // 第 0 张和第 4 张（跨第二个 .qb-figures）都正确写入 width
  const allImgs = q.querySelectorAll(".qb-figure img");
  assert.equal(allImgs.length, 5);
  assert.equal(allImgs[0].dataset.figureWidth, "40");
  assert.equal(allImgs[4].dataset.figureWidth, "55");
  // breaks:[2] 把 4 图同行组拆成 2 + spacer + 2
  const groups = row1.querySelectorAll(".qb-figure-row-group");
  assert.equal(groups.length, 2);
  assert.equal(groups[0].children.length, 2);
  assert.equal(groups[1].children.length, 2);
  assert.equal(row1.querySelectorAll(".qb-figure-break").length, 1);
});

test("figuresFromBoxes: 透传 anchor / row_group / layout，未设置时不污染旧结构", () => {
  const plain = figuresFromBoxes([{ page_idx: 0, bbox: [10, 10, 50, 50], slot: "stem" }]);
  assert.equal("anchor" in plain[0], false);
  assert.equal("row_group" in plain[0], false);
  const rich = figuresFromBoxes([
    { page_idx: 0, bbox: [10, 10, 50, 50], slot: "stem", anchor: "器材如下。", anchor_host: "stem", row_group: "r1", caption: "甲" },
  ]);
  assert.equal(rich[0].anchor, "器材如下。");
  assert.equal(rich[0].anchor_host, "stem");
  assert.equal(rich[0].row_group, "r1");
  assert.equal(rich[0].caption, "甲");
});

test("样式与剪贴板守护: 保留原契约并新增宽图与同行组样式", () => {
  const styles = fs.readFileSync(path.join(__dirname, "styles.css"), "utf8");
  const libCss = fs.readFileSync(path.join(__dirname, "library.css"), "utf8");
  assert.match(styles, /\.qb-figure-row-group\.has-captions > \.qb-figure \{[\s\S]*grid-template-rows:\s*subgrid/);
  assert.match(styles, /\.rendered \.qb-figure\[data-wide-figure="1"\] img \{ max-width: min\(100%, 640px\)/);
  assert.match(libCss, /\.print-flow \.qb-figure-row-group/);
});

test("组卷本卷临时覆写: applyFigureLayoutOverrides + ExamLayout.normalize + 侧边栏与 Eagle 接线", () => {
  const original = [
    { slot: "stem", url: "/m/1.png", caption: "甲" },
    { slot: "stem", url: "/m/2.png", caption: "乙" },
    { slot: "A", url: "/m/a.png" },
  ];
  // 强制段间插图 + 同行横排（不修改原数组对象）
  const forced = QB.applyFigureLayoutOverrides(original, { anchor: "可供使用的器材如下。", same_row: true });
  assert.equal("anchor" in original[0], false, "绝不能就地污染题库原数据");
  assert.equal(forced[0].anchor, "可供使用的器材如下。");
  assert.equal(forced[1].row_group, "paper_r1");
  assert.equal("anchor" in forced[2], false, "选项图不受题干位置覆写影响");
  assert.equal("row_group" in forced[2], false);

  // 强制退回末尾 + 取消同行
  const unwrapped = QB.applyFigureLayoutOverrides(forced, { anchor: "", same_row: false });
  assert.equal("anchor" in unwrapped[0], false);
  assert.equal("row_group" in unwrapped[0], false);

  // 只点「同行一行」、没指定位置：挂在不同段落后的两张图要自动归拢到同一位置，
  // 否则分块渲染会把它们拆成上下两行。
  const scattered = [
    { slot: "stem", url: "/m/1.png", anchor: "第一段。", anchor_host: "stem" },
    { slot: "stem", url: "/m/2.png", anchor: "第二段。", anchor_host: "stem" },
    { slot: "A", url: "/m/a.png" },
  ];
  const gathered = QB.applyFigureLayoutOverrides(scattered, { same_row: true });
  assert.equal(gathered[0].anchor, "第一段。");
  assert.equal(gathered[1].anchor, "第一段。", "第二张图跟随第一张图的位置");
  assert.equal(gathered[1].row_group, "paper_r1");
  assert.equal(scattered[1].anchor, "第二段。", "不能污染原数据");
  assert.equal("anchor" in gathered[2], false, "选项图不受影响");
  // 第一张图本来就在题干末尾：整组都回到末尾
  const tailFirst = QB.applyFigureLayoutOverrides([
    { slot: "stem", url: "/m/1.png" },
    { slot: "stem", url: "/m/2.png", anchor: "第二段。", anchor_host: "stem" },
  ], { same_row: true });
  assert.equal("anchor" in tailFirst[1], false);
  assert.equal(tailFirst[1].row_group, "paper_r1");

  // ExamLayout.normalize 保留本卷 anchor 和 same_row
  const normalized = ExamLayout.normalize({
    figure_overrides: {
      q1: { anchor: "可供使用的器材如下。", same_row: true, align: "center" },
      q2: { anchor: "", same_row: false },
    },
  });
  assert.deepEqual(normalized.figure_overrides.q1, { align: "center", anchor: "可供使用的器材如下。", same_row: true });
  assert.deepEqual(normalized.figure_overrides.q2, { anchor: "", same_row: false });

  // 正式题库组卷侧边栏与 Eagle 预览面板均已接线
  const libHtml = fs.readFileSync(path.join(__dirname, "library.html"), "utf8");
  const libJs = fs.readFileSync(path.join(__dirname, "library.js"), "utf8");
  const eaglePreview = fs.readFileSync(path.join(__dirname, "eagle", "eagle-print-preview.js"), "utf8");
  assert.match(libHtml, /id="printFigureAnchor"/);
  assert.match(libHtml, /id="printFigureRowMode"/);
  assert.match(libHtml, /id="printFigureResetAll"/);
  assert.match(libJs, /applyFigureLayoutOverrides/);
  assert.match(eaglePreview, /figure_overrides:\s*state\.overrides\.figure_overrides/);
  assert.match(eaglePreview, /applyFigureLayoutOverrides/);
});
