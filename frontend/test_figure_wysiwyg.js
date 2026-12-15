"use strict";
// Word 级所见即所得题目配图交互（拖角缩放、磁吸、6种排布、段落拖放）与 A4/Eagle 接线测试
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const Wysiwyg = require("./qb-figure-wysiwyg.js");
const QB = require("./qb-render.js");
const ExamLayout = require("./exam-layout.js");
const { figuresFromBoxes } = require("./app.js");

const ROOT = path.resolve(__dirname, "..");

test("QBFigureWysiwyg: 拖角与左右边手柄计算与磁吸", () => {
  // 右下角向右拖 37.8px (+10mm)，从 60mm -> 70mm（恰好命中 70mm 磁吸点）
  const r1 = Wysiwyg.computeResizeMm({
    startWidthPx: 60 * Wysiwyg.PX_PER_MM,
    dx: 10 * Wysiwyg.PX_PER_MM,
    handle: "se",
  });
  assert.equal(r1.mm, 70);
  assert.equal(r1.snapped, true);

  // 左上角向左拖 -10mm 应放大（符号反转）
  const r2 = Wysiwyg.computeResizeMm({
    startWidthPx: 60 * Wysiwyg.PX_PER_MM,
    dx: -10 * Wysiwyg.PX_PER_MM,
    handle: "nw",
  });
  assert.equal(r2.mm, 70);
  assert.equal(r2.snapped, true);

  // 按住 Alt（disableSnap）关闭磁吸，落到精确 0.5mm 步进
  const r3 = Wysiwyg.computeResizeMm({
    startWidthPx: 60 * Wysiwyg.PX_PER_MM,
    dx: 9.2 * Wysiwyg.PX_PER_MM,
    handle: "e",
    disableSnap: true,
  });
  assert.equal(r3.mm, 69);
  assert.equal(r3.snapped, false);

  // 上下限钳制在 [5, 178]
  assert.equal(Wysiwyg.clampMm(2), 5);
  assert.equal(Wysiwyg.clampMm(300), 178);
});

test("QBFigureWysiwyg: 6 种 Word 排布预设、互斥与同行组清理", () => {
  const base = [
    { slot: "stem", url: "/f1.png", layout: "block", row_group: "r1", align: "right" },
    { slot: "stem", url: "/f2.png", layout: "block", row_group: "r1", align: "right" },
    { slot: "A", url: "/fa.png" },
  ];

  // 图 0 改为右上环绕：清掉 align 与 row_group，图 1 落单也自动清理 row_group
  const wrapped = Wysiwyg.applyLayoutPreset(base, 0, "wrap-right");
  assert.equal(wrapped[0].layout, "right");
  assert.equal(wrapped[0].align, undefined);
  assert.equal(wrapped[0].row_group, undefined);
  assert.equal(wrapped[1].row_group, undefined, "落单同行组应自动解绑");
  assert.equal(Wysiwyg.presetKeyFor(wrapped[0]), "wrap-right");

  // 整行居中
  const centered = Wysiwyg.applyLayoutPreset(wrapped, 0, "block-center");
  assert.equal(centered[0].layout, "block");
  assert.equal(centered[0].align, "center");
  assert.equal(Wysiwyg.presetKeyFor(centered[0]), "block-center");

  // 选项图不受环绕预设影响，但可调 width_mm
  const optResized = Wysiwyg.applyWidthMm(base, 2, 42.34);
  assert.equal(optResized[2].width_mm, 42.3);
  const patches = Wysiwyg.buildDisplayPatches(optResized);
  assert.equal(patches[2].width_mm, 42.3);
  assert.equal(patches[2].layout, undefined, "选项图补丁不写题干专用 layout/align");
});

test("QBFigureWysiwyg: 拖拽换位命中左/右环绕区与段落插入线", () => {
  const zones = [
    { kind: "wrap", preset: "wrap-left", rect: { left: 100, top: 100, right: 200, bottom: 200 } },
    { kind: "wrap", preset: "wrap-right", rect: { left: 400, top: 100, right: 500, bottom: 200 } },
    { kind: "anchor", anchor: "第一段结尾。", rect: { left: 100, top: 240, right: 500, bottom: 244 } },
    { kind: "anchor", anchor: "", rect: { left: 100, top: 340, right: 500, bottom: 344 } },
  ];
  assert.equal(Wysiwyg.computeDropTarget({ x: 450, y: 150 }, zones)?.preset, "wrap-right");
  assert.equal(Wysiwyg.computeDropTarget({ x: 130, y: 140 }, zones)?.preset, "wrap-left");
  assert.equal(Wysiwyg.computeDropTarget({ x: 260, y: 248 }, zones)?.anchor, "第一段结尾。");
  assert.equal(Wysiwyg.computeDropTarget({ x: 260, y: 335 }, zones)?.anchor, "");
  assert.equal(Wysiwyg.computeDropTarget({ x: 260, y: 500 }, zones), null);
});

test("QBRender + ExamLayout: width_mm、align 与 explicit 纸面环绕行为", () => {
  const mkNode = (tag, doc) => {
    const node = {
      tagName: String(tag).toUpperCase(),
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
          const s = new Set(node.className ? node.className.split(/\s+/).filter(Boolean) : []);
          c.forEach((x) => s.add(x));
          node.className = [...s].join(" ");
        },
        remove(...c) { node.className = node.className.split(/\s+/).filter((x) => x && !c.includes(x)).join(" "); },
        contains(c) { return node.className.split(/\s+/).includes(c); },
        toggle(c, force) { const n = force === undefined ? !this.contains(c) : Boolean(force); if (n) this.add(c); else this.remove(c); },
      },
      append(...kids) {
        kids.forEach((k) => {
          if (k && typeof k === "object") { k.parentElement = node; k.parentNode = node; }
          node.childNodes.push(k);
          if (k && k.nodeType !== 3) node.children.push(k);
        });
      },
      appendChild(k) { this.append(k); return k; },
      prepend(k) {
        if (k && typeof k === "object") { k.parentElement = node; k.parentNode = node; }
        node.childNodes.unshift(k);
        if (k && k.nodeType !== 3) node.children.unshift(k);
      },
      replaceChildren(...kids) { node.children = []; node.childNodes = []; this.append(...kids); },
      setAttribute(k, v) {
        node[k] = String(v);
        if (k.startsWith("data-")) {
          node.dataset[k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase())] = String(v);
        }
      },
      getAttribute(k) { return node[k] ?? null; },
      addEventListener() {},
      querySelectorAll(sel) {
        const out = [];
        const walk = (cur) => {
          for (const ch of cur.children || []) {
            if (sel === ".print-question" && ch.classList.contains("print-question")) out.push(ch);
            else if (sel === ".qb-figures" && ch.classList.contains("qb-figures")) out.push(ch);
            else if (sel === ".qb-figure" && ch.classList.contains("qb-figure")) out.push(ch);
            else if (sel === ".qb-stem > .qb-figure.is-print-float" && ch.classList.contains("is-print-float")) out.push(ch);
            else if (sel === "img" && ch.tagName === "IMG") out.push(ch);
            walk(ch);
          }
        };
        walk(node);
        return out;
      },
      querySelector(sel) { return this.querySelectorAll(sel)[0] || null; },
    };
    return node;
  };
  const doc = {
    createElement(tag) { return mkNode(tag, doc); },
    createTextNode(t) { return { nodeType: 3, textContent: String(t) }; },
  };
  const prevDoc = global.document;
  global.document = doc;
  try {
    const work = doc.createElement("div");
    const q = doc.createElement("div");
    q.className = "print-question";
    q.dataset.questionId = "q-wrap";
    QB.renderQuestion(q, {
      number: 1,
      stem: "如图，在平面直角坐标系中，已知抛物线经过点 A 和点 B，求三角形面积。",
      figures: [
        { slot: "stem", url: "/f1.png", layout: "right", width_mm: 55 },
        { slot: "stem", url: "/f2.png", layout: "block", align: "left", width_mm: 80 },
      ],
    }, { showAnswer: "none", floatStemFigures: "explicit" });
    work.append(q);

    const floats = q.querySelectorAll(".qb-stem > .qb-figure.is-print-float");
    assert.equal(floats.length, 1, "explicit 模式下显式 right 图进入题干环绕");
    assert.equal(floats[0].dataset.widthMm, "55");
    assert.equal(floats[0].querySelector("img").dataset.figureWidth, "55");

    const blockRow = q.querySelector(".qb-figures");
    assert.ok(blockRow, "block 图留在 .qb-figures");
    assert.equal(blockRow.getAttribute("data-fig-align"), "left");

    // 无单卷 align 覆写时保留题目持久化的 align="left"
    ExamLayout.applyFigureOverrides(work, { figure_align: "right" });
    assert.equal(blockRow.style.justifyContent, "flex-start");

    // 有单卷 align 覆写时，单卷覆写优先
    ExamLayout.applyFigureOverrides(work, {
      figure_align: "right",
      figure_overrides: { "q-wrap": { align: "center", width: { "0": 62 } } },
    });
    assert.equal(blockRow.style.justifyContent, "center");
    assert.equal(floats[0].querySelector("img").dataset.figureWidth, "62");
  } finally {
    global.document = prevDoc;
  }
});

test("figuresFromBoxes 透传 width_mm 与 align，未设置时不污染旧结构", () => {
  const plain = figuresFromBoxes([{ page_idx: 0, bbox: [10, 20, 110, 120], slot: "stem" }]);
  assert.equal("width_mm" in plain[0], false);
  assert.equal("align" in plain[0], false);

  const styled = figuresFromBoxes([{ page_idx: 0, bbox: [10, 20, 110, 120], slot: "stem", width_mm: 64.5, align: "center" }]);
  assert.equal(styled[0].width_mm, 64.5);
  assert.equal(styled[0].align, "center");
});

test("页面接线守护: index.html / library.html / eagle 全部加载 WYSIWYG 引擎与 Eagle 图宽滑杆", () => {
  for (const rel of ["frontend/index.html", "frontend/library.html", "frontend/eagle/index.html"]) {
    const html = fs.readFileSync(path.join(ROOT, rel), "utf8");
    assert.match(html, /qb-figure-wysiwyg\.css/, `${rel} 应引入 qb-figure-wysiwyg.css`);
    assert.match(html, /qb-figure-wysiwyg\.js/, `${rel} 应引入 qb-figure-wysiwyg.js`);
  }
  const appJs = fs.readFileSync(path.join(ROOT, "frontend/app.js"), "utf8");
  assert.match(appJs, /\/figure-display/, "录入题目页应接通 figure-display 免重审接口");
  assert.match(appJs, /QBFigureWysiwyg/, "录入题目页应挂载 QBFigureWysiwyg");
  const eaglePreview = fs.readFileSync(path.join(ROOT, "frontend/eagle/eagle-print-preview.js"), "utf8");
  assert.match(eaglePreview, /print-figure-width-slider/, "Eagle 组卷预览应补齐逐图宽度滑杆");
  assert.match(eaglePreview, /floatStemFigures:\s*"explicit"/, "Eagle 组卷预览应启用显式环绕");
});

test("#103 computePaperScale: 窄预览容器整体缩放保持 178mm 纸宽比例，宽容器为 1", () => {
  assert.equal(typeof Wysiwyg.computePaperScale, "function");
  assert.equal(Wysiwyg.computePaperScale({ availableWidthPx: 720, paperWidthMm: 178 }), 1);
  const narrow = Wysiwyg.computePaperScale({ availableWidthPx: 380, paperWidthMm: 178 });
  assert.ok(narrow > 0.5 && narrow < 0.65, `380px preview should scale ~0.56, got ${narrow}`);
  assert.equal(Wysiwyg.computePaperScale({ availableWidthPx: 0, paperWidthMm: 178 }), 1);
});
