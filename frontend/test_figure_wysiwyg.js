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
  for (const rel of [
    "frontend/index.html",
    "frontend/library.html",
    "frontend/eagle/index.html",
    "frontend/eagle/eagle-print-preview.html",
  ]) {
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
  assert.match(eaglePreview, /QBFigureWysiwyg/, "Eagle A4 预览应挂载 QBFigureWysiwyg 支持直接拖拽移位与缩放");
  const stylesCss = fs.readFileSync(path.join(ROOT, "frontend/styles.css"), "utf8");
  assert.match(stylesCss, /\.exam-page\s+\.qb-stem\.has-print-float\s+\.qb-table-wrap\s*\{[^}]*display:\s*flow-root/, "表格与环绕图并排应恢复 flow-root BFC");
  assert.match(stylesCss, /\.exam-page\s+\.qb-stem\.has-print-float\s+\.qb-table-wrap\s*\+\s*\.qb-text-run\s*\{[^}]*clear:\s*both/, "表格后正文应清浮另起行");
  const wysiwygCss = fs.readFileSync(path.join(ROOT, "frontend/qb-figure-wysiwyg.css"), "utf8");
  assert.match(wysiwygCss, /@media print[\s\S]*\.qb-fig-row-pill/, "打印介质应隐藏并排开关胶囊");
});

test("QBFigureWysiwyg: findStemTableTargets 与 applyLayoutAndAnchor 支持表格左/右侧一键并排", () => {
  const stem = [
    "某校统计了问卷测试成绩，分为 A、B、C、D 四组：",
    "测试成绩统计表",
    "| 组别 | 分数/分 | 频数 |",
    "| --- | --- | --- |",
    "| A | $60 < x \\le 70$ | 38 |",
    "| B | $70 < x \\le 80$ | 72 |",
    "依据以上统计信息，解答下列问题：",
    "(1) 求 $m$ 的值。",
  ].join("\n");
  const choices = QB.stemParagraphAnchors(stem);
  const targets = Wysiwyg.findStemTableTargets(stem, choices, QB.findTables);
  assert.equal(targets.length, 1);
  assert.equal(targets[0].beforeAnchor, "测试成绩统计表");
  assert.equal(targets[0].rowCount, 3);

  const base = [{ slot: "stem", url: "/pie.png", layout: "block", align: "center", row_group: "r1" }];
  const next = Wysiwyg.applyLayoutAndAnchor(base, 0, "wrap-right", targets[0].beforeAnchor);
  assert.equal(next[0].layout, "right");
  assert.equal(next[0].anchor, "测试成绩统计表");
  assert.equal(next[0].anchor_host, "stem");
  assert.equal(next[0].align, undefined);
  assert.equal(next[0].row_group, undefined);

  // 表格位于题干第一块时，beforeAnchor 为空串（挂首块环绕）
  const tableFirstStem = "| x | y |\n| --- | --- |\n| 1 | 2 |\n求 $x+y$。";
  const t2 = Wysiwyg.findStemTableTargets(tableFirstStem, QB.stemParagraphAnchors(tableFirstStem), QB.findTables);
  assert.equal(t2.length, 1);
  assert.equal(t2[0].beforeAnchor, "");
});

test("Eagle A4 预览: applyWysiwygChangeToFigureOverride 与 buildEffectiveFiguresForWysiwyg 映射正确", () => {
  const vm = require("node:vm");
  const src = fs.readFileSync(path.join(ROOT, "frontend/eagle/eagle-print-preview.js"), "utf8");
  const sandbox = {
    window: {
      QBRender: QB,
      LibrarySolutions: {},
      addEventListener() {},
      postMessage() {},
      parent: null,
    },
    document: { documentElement: { classList: { add() {} } }, querySelectorAll: () => [] },
    cancelAnimationFrame() {},
    requestAnimationFrame() {},
    console,
  };
  sandbox.window.parent = sandbox.window;
  vm.runInNewContext(src, sandbox);
  const helpers = sandbox.window.__EaglePrintPreviewHelpers;
  assert.ok(helpers, "应暴露预览 WYSIWYG 映射辅助函数");

  const plain = (obj) => JSON.parse(JSON.stringify(obj));
  const idxMap = new Map([[0, 0], [2, 1]]);
  // 1. 单图题拖角缩放写顶层 width，不动 layout/anchor
  const s1Single = helpers.applyWysiwygChangeToFigureOverride(
    { layout: "right", anchor: "测试成绩统计表" },
    [{ slot: "stem" }, { slot: "A" }],
    { type: "resize", figIndex: 0, width_mm: 58.36 },
    new Map([[0, 0]])
  );
  assert.deepEqual(plain(s1Single), { layout: "right", anchor: "测试成绩统计表", width: { "0": 58.4 } });

  // 1b. 多图题拖角缩放与移位走稳定题干序号 items[stemOrd]，不误伤兄弟图
  const s1Multi = helpers.applyWysiwygChangeToFigureOverride(
    { items: { "0": { anchor: "第一段。", layout: "block", align: "left", width_mm: 48 } } },
    [{ slot: "stem" }, { slot: "A" }, { slot: "stem" }],
    { type: "resize", figIndex: 2, width_mm: 58.36 },
    idxMap
  );
  assert.deepEqual(plain(s1Multi), {
    items: {
      "0": { anchor: "第一段。", layout: "block", align: "left", width_mm: 48 },
      "1": { width_mm: 58.4 },
    },
  });
  const s1MultiMove = helpers.applyWysiwygChangeToFigureOverride(
    s1Multi,
    [{ slot: "stem" }, { slot: "A" }, { slot: "stem" }],
    { type: "layout", figIndex: 2, preset: "wrap-right", anchor: "测试成绩统计表" },
    idxMap
  );
  assert.equal(s1MultiMove.items["0"].anchor, "第一段。", "移动图 2 不得改动图 1 的段位");
  assert.equal(s1MultiMove.items["1"].layout, "right");
  assert.equal(s1MultiMove.items["1"].anchor, "测试成绩统计表");

  // 1c. 多图题「合并同行」(same_row_merge) 汇总到目标段位并保留各自自定义宽度
  const s1Merged = helpers.applyWysiwygChangeToFigureOverride(
    s1MultiMove,
    [{ slot: "stem" }, { slot: "A" }, { slot: "stem" }],
    { type: "same_row_merge", figIndex: 2, anchor: "第一段。", enabled: true },
    idxMap
  );
  assert.equal(s1Merged.same_row, true);
  assert.equal(s1Merged.anchor, "第一段。");
  assert.equal(s1Merged.items["0"].width_mm, 48);
  assert.equal(s1Merged.items["1"].width_mm, 58.4);
  assert.equal(s1Merged.items["1"].layout, "block");
  assert.equal(s1Merged.items["1"].anchor, undefined);

  // 2. 单图题拖到「表格右侧并排」同时写 layout="right" 和 anchor，并清理 align/same_row
  const s2 = helpers.applyWysiwygChangeToFigureOverride(
    { align: "center", same_row: true, width: { "0": 60 } },
    [{ slot: "stem" }],
    { type: "layout", figIndex: 0, preset: "wrap-right", anchor: "测试成绩统计表" },
    idxMap
  );
  assert.deepEqual(plain(s2), { width: { "0": 60 }, layout: "right", anchor: "测试成绩统计表" });

  // 3. 单图题拖到段落插入线（clearFloat=true）把环绕图切回整行并更新段位
  const s3 = helpers.applyWysiwygChangeToFigureOverride(
    s2,
    [{ slot: "stem", layout: "block" }],
    { type: "anchor", figIndex: 0, anchor: "依据以上统计信息", clearFloat: true },
    idxMap
  );
  assert.equal(s3.layout, "block");
  assert.equal(s3.anchor, "依据以上统计信息");

  // 4. buildEffectiveFiguresForWysiwyg 合并 width / items 与 align 到对应题干图
  const item = {
    id: "q1",
    content: {
      figures: [
        { slot: "stem", url: "/1.png" },
        { slot: "A", url: "/a.png" },
        { slot: "stem", url: "/2.png" },
      ],
    },
  };
  const eff = helpers.buildEffectiveFiguresForWysiwyg(
    item,
    { items: { "0": { align: "left", width_mm: 50 }, "1": { align: "right", width_mm: 72 } } },
    idxMap
  );
  assert.equal(eff[0].align, "left");
  assert.equal(eff[0].width_mm, 50);
  assert.equal(eff[1].align, undefined, "选项图不应被写题干 align");
  assert.equal(eff[2].align, "right");
  assert.equal(eff[2].width_mm, 72);

  // 5. 多图题 reset 只清本图 items，不误删兄弟图；单图题 reset 全清
  const s4Multi = helpers.applyWysiwygChangeToFigureOverride(
    { items: { "0": { width_mm: 55, layout: "right" }, "1": { width_mm: 72, align: "center" } } },
    [{ slot: "stem" }, { slot: "A" }, { slot: "stem" }],
    { type: "reset", figIndex: 0 },
    idxMap
  );
  assert.deepEqual(plain(s4Multi), { items: { "1": { width_mm: 72, align: "center" } } });

  const s4Single = helpers.applyWysiwygChangeToFigureOverride(
    { layout: "right", anchor: "测试成绩统计表", width: { "0": 55 } },
    [{ slot: "stem" }],
    { type: "reset", figIndex: 0 },
    new Map([[0, 0]])
  );
  assert.deepEqual(plain(s4Single), {});
});

test("QBFigureWysiwyg + QBRender: 宽图缩窄后允许环绕、每段至多1张显式环绕图、same_row 落点命中与快捷条挂载", () => {
  // 1. 原本 130mm 超宽图经 override.width 缩到 55mm 后，applyFigureLayoutOverrides 同步 width_mm 使环绕生效
  const applied = QB.applyFigureLayoutOverrides(
    [{ slot: "stem", url: "/wide.png", width_mm: 130 }],
    { layout: "right", width: { "0": 55 } }
  );
  assert.equal(applied[0].width_mm, 55);
  assert.equal(applied[0].layout, "right");

  // 2. computeDropTarget 优先命中 same_row 合并区
  const target = Wysiwyg.computeDropTarget(
    { x: 150, y: 120 },
    [
      { kind: "same_row", targetFigIndex: 0, targetAnchor: "第一段。", rect: { left: 100, top: 80, right: 200, bottom: 160 } },
      { kind: "anchor", anchor: "第二段。", rect: { left: 80, top: 122, right: 400, bottom: 126 } },
    ]
  );
  assert.equal(target?.kind, "same_row");
  assert.equal(target?.targetAnchor, "第一段。");

  // 3. workbench-export.js 具备 pendingOverrideRender 防抢跑守卫与最新所见即所得文案
  const wbExport = fs.readFileSync(path.join(ROOT, "frontend/eagle/workbench-export.js"), "utf8");
  assert.match(wbExport, /pendingOverrideRender/, "拖完图后立刻点导出必须等待预览重排完成再测宽与核对页数");
  const eagleHtml = fs.readFileSync(path.join(ROOT, "frontend/eagle/index.html"), "utf8");
  assert.match(eagleHtml, /导出的 PDF 与 Word 均按当前排版生成/, "预览顶栏应明确告知导出所见即所得");
});

test("QBFigureWysiwyg.attach: 支持 getScale 缩放画布、stemOnly 与行内像素宽高实时跟手/取消还原", () => {
  const winListeners = new Map();
  const docListeners = new Map();
  const addMap = (map, type, fn) => { if (!map.has(type)) map.set(type, new Set()); map.get(type).add(fn); };
  const remMap = (map, type, fn) => { map.get(type)?.delete(fn); };
  const emitMap = (map, type, ev) => { (map.get(type) || []).forEach((fn) => fn(ev)); };

  const mkEl = (tag, doc) => {
    const listeners = new Map();
    const el = {
      tagName: String(tag).toUpperCase(),
      className: "",
      dataset: {},
      children: [],
      childNodes: [],
      parentElement: null,
      parentNode: null,
      ownerDocument: doc,
      isConnected: true,
      naturalWidth: 400,
      naturalHeight: 200,
      style: {
        width: "",
        height: "",
        _props: {},
        setProperty(k, v) { this._props[k] = String(v); },
        getPropertyValue(k) { return this._props[k] || ""; },
        removeProperty(k) { delete this._props[k]; },
      },
      classList: {
        add(...c) { const s = new Set(el.className.split(/\s+/).filter(Boolean)); c.forEach((x) => s.add(x)); el.className = [...s].join(" "); },
        remove(...c) { el.className = el.className.split(/\s+/).filter((x) => x && !c.includes(x)).join(" "); },
        contains(c) { return el.className.split(/\s+/).includes(c); },
        toggle(c, f) { const n = f === undefined ? !this.contains(c) : Boolean(f); if (n) this.add(c); else this.remove(c); },
      },
      append(...kids) {
        kids.forEach((k) => {
          if (k && typeof k === "object") { k.parentElement = el; k.parentNode = el; el.children.push(k); el.childNodes.push(k); }
        });
      },
      remove() {
        if (el.parentElement) {
          el.parentElement.children = el.parentElement.children.filter((x) => x !== el);
          el.parentElement.childNodes = el.parentElement.childNodes.filter((x) => x !== el);
        }
      },
      contains(target) {
        if (target === el) return true;
        return el.children.some((ch) => ch.contains?.(target));
      },
      closest(sel) {
        for (let cur = el; cur; cur = cur.parentElement) {
          if (sel.includes(".qb-figure[data-fig-index]") && cur.classList.contains("qb-figure") && cur.dataset.figIndex !== undefined) return cur;
          if (sel.includes(".qb-options") && (cur.classList.contains("qb-options") || cur.classList.contains("qb-option"))) return cur;
          if (sel.includes(".qb-fig-handle") && cur.classList.contains("qb-fig-handle")) return cur;
        }
        return null;
      },
      setAttribute(k, v) { el[k] = String(v); },
      getAttribute(k) { return el[k] ?? null; },
      addEventListener(type, fn) { addMap(listeners, type, fn); },
      removeEventListener(type, fn) { remMap(listeners, type, fn); },
      dispatch(type, ev) { emitMap(listeners, type, ev); },
      getBoundingClientRect() { return el._rect || { left: 0, top: 0, right: 170.08, bottom: 85.04, width: 170.08, height: 85.04 }; },
      querySelectorAll(sel) {
        const out = [];
        const walk = (cur) => {
          for (const ch of cur.children) {
            if (sel === ".qb-figure[data-fig-index]" && ch.classList.contains("qb-figure") && ch.dataset.figIndex !== undefined) out.push(ch);
            else if (sel === "img" && ch.tagName === "IMG") out.push(ch);
            else if (sel === ".qb-fig-handle" && ch.classList.contains("qb-fig-handle")) out.push(ch);
            else if (sel === ".qb-fig-hover-pill" && ch.classList.contains("qb-fig-hover-pill")) out.push(ch);
            else if (sel.startsWith('.qb-figure[data-fig-index="')) {
              const want = sel.slice('.qb-figure[data-fig-index="'.length, -2);
              if (ch.classList.contains("qb-figure") && ch.dataset.figIndex === want) out.push(ch);
            } else if (sel.includes(".qb-fig-handle") && (ch.classList.contains("qb-fig-handle") || ch.classList.contains("qb-fig-layout-trigger") || ch.classList.contains("qb-fig-size-badge") || ch.classList.contains("qb-fig-row-pill"))) {
              out.push(ch);
            }
            walk(ch);
          }
        };
        walk(el);
        return out;
      },
      querySelector(sel) { return this.querySelectorAll(sel)[0] || null; },
    };
    return el;
  };

  const win = {
    innerWidth: 1280,
    innerHeight: 800,
    QBRender: QB,
    addEventListener(t, f) { addMap(winListeners, t, f); },
    removeEventListener(t, f) { remMap(winListeners, t, f); },
  };
  const doc = {
    defaultView: win,
    body: null,
    createElement(tag) { return mkEl(tag, doc); },
    createTextNode(t) { return { nodeType: 3, textContent: String(t) }; },
    addEventListener(t, f) { addMap(docListeners, t, f); },
    removeEventListener(t, f) { remMap(docListeners, t, f); },
  };
  doc.body = mkEl("body", doc);

  const container = mkEl("div", doc);
  const stemFig = mkEl("figure", doc);
  stemFig.className = "qb-figure";
  stemFig.dataset.figIndex = "0";
  stemFig.dataset.figSlot = "stem";
  const img = mkEl("img", doc);
  // 模拟 exam-layout.js 在 0.75 倍缩放画布下写入的行内像素宽高（原宽 60mm = 226.77px，缩后 170.08px）
  img.style.width = `${(60 * Wysiwyg.PX_PER_MM).toFixed(1)}px`;
  img.style.height = `${(30 * Wysiwyg.PX_PER_MM).toFixed(1)}px`;
  img._rect = { left: 0, top: 0, right: 60 * Wysiwyg.PX_PER_MM * 0.75, bottom: 30 * Wysiwyg.PX_PER_MM * 0.75, width: 60 * Wysiwyg.PX_PER_MM * 0.75, height: 30 * Wysiwyg.PX_PER_MM * 0.75 };
  stemFig.append(img);

  const optFig = mkEl("figure", doc);
  optFig.className = "qb-figure";
  optFig.dataset.figIndex = "1";
  optFig.dataset.figSlot = "A";
  container.append(stemFig, optFig);

  const changes = [];
  const ctrl = Wysiwyg.attach(container, {
    stemOnly: true,
    quickBar: true,
    lockPaperWidth: false,
    paperWidthMm: 178,
    getScale: () => 0.75,
    getFigures: () => [{ slot: "stem", url: "/1.png" }, { slot: "A", url: "/a.png" }],
    getStem: () => "测试题干",
    onChange: (next, meta) => changes.push({ next, meta }),
  });

  // stemOnly 应只给题干图挂提示胶囊，不给选项图挂；同时关闭原生 img.draggable 防止浏览器拖影劫持
  assert.equal(stemFig.querySelectorAll(".qb-fig-hover-pill").length, 1);
  assert.equal(optFig.querySelectorAll(".qb-fig-hover-pill").length, 0);
  assert.equal(img.draggable, false);
  ctrl.select(1);
  assert.equal(ctrl.getSelectedIndex(), null, "stemOnly 下不应选中选项配图");

  ctrl.select(0);
  assert.equal(ctrl.getSelectedIndex(), 0);
  assert.ok(doc.body.children.some((el) => el.classList.contains("qb-fig-quickbar")), "quickBar=true 选中后应在 body 挂载悬浮快捷工具条");
  const seHandle = stemFig.querySelectorAll(".qb-fig-handle").find((h) => h.dataset.handle === "se");
  assert.ok(seHandle, "选中后应挂载右下角缩放手柄");

  // 屏幕拖 +15mm * 0.75 缩放像素 -> 纸面应正好从 60mm 涨到 75mm（按住 Alt 关闭磁吸）
  const startOrigW = img.style.width;
  seHandle.dispatch("pointerdown", { button: 0, clientX: 100, pointerId: 1, currentTarget: seHandle, preventDefault() {}, stopPropagation() {} });
  emitMap(winListeners, "pointermove", { clientX: 100 + 15 * Wysiwyg.PX_PER_MM * 0.75, altKey: true });
  assert.equal(stemFig.style.getPropertyValue("--fig-width-mm"), "75mm");
  assert.equal(img.style.width, `${(75 * Wysiwyg.PX_PER_MM).toFixed(1)}px`, "拖拽过程中应同步更新行内 img.style.width");

  // 触发 pointercancel 应干净还原原行内宽高，不发 onChange
  emitMap(winListeners, "pointercancel", { pointerId: 1 });
  assert.equal(img.style.width, startOrigW, "取消拖拽应还原行内像素宽度");
  assert.equal(changes.length, 0);

  // 正常松手应按 0.75 缩放换算发出 75mm resize 事件
  seHandle.dispatch("pointerdown", { button: 0, clientX: 100, pointerId: 2, currentTarget: seHandle, preventDefault() {}, stopPropagation() {} });
  emitMap(winListeners, "pointermove", { clientX: 100 + 15 * Wysiwyg.PX_PER_MM * 0.75, altKey: true });
  emitMap(winListeners, "pointerup", { pointerId: 2 });
  assert.equal(changes.length, 1);
  assert.equal(changes[0].meta.type, "resize");
  assert.equal(changes[0].meta.width_mm, 75);
  ctrl.destroy();
});

test("#103 computePaperScale: 窄预览容器整体缩放保持 178mm 纸宽比例，宽容器为 1", () => {
  assert.equal(typeof Wysiwyg.computePaperScale, "function");
  assert.equal(Wysiwyg.computePaperScale({ availableWidthPx: 720, paperWidthMm: 178 }), 1);
  const narrow = Wysiwyg.computePaperScale({ availableWidthPx: 380, paperWidthMm: 178 });
  assert.ok(narrow > 0.5 && narrow < 0.65, `380px preview should scale ~0.56, got ${narrow}`);
  assert.equal(Wysiwyg.computePaperScale({ availableWidthPx: 0, paperWidthMm: 178 }), 1);
});
