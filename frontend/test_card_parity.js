const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.join(__dirname, "..");
const QBCard = require("./qb-card.js");

function createMiniDocument() {
  const makeEl = (tag) => {
    const attrs = new Map();
    const styles = new Map();
    const children = [];
    const el = {
      tagName: String(tag).toUpperCase(),
      namespaceURI: "",
      parentNode: null,
      children,
      dataset: new Proxy({}, {
        get: (_, key) => attrs.get(`data-${String(key).replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)}`),
        set: (_, key, val) => {
          attrs.set(`data-${String(key).replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)}`, String(val));
          return true;
        },
      }),
      style: new Proxy({}, {
        get: (_, key) => {
          if (key === "setProperty") return (k, v) => styles.set(String(k), String(v));
          if (key === "getPropertyValue") return (k) => styles.get(String(k)) || "";
          return styles.get(String(key)) || "";
        },
        set: (_, key, val) => {
          styles.set(String(key), String(val));
          return true;
        },
      }),
      get className() { return attrs.get("class") || ""; },
      set className(v) { attrs.set("class", String(v || "")); },
      textContent: "",
      setAttribute(k, v) { attrs.set(String(k), String(v)); },
      getAttribute(k) { return attrs.has(String(k)) ? attrs.get(String(k)) : null; },
      appendChild(child) {
        child.parentNode = el;
        children.push(child);
        return child;
      },
      append(...nodes) {
        nodes.forEach((n) => el.appendChild(n));
      },
      querySelectorAll(selector) {
        const out = [];
        const match = (node) => {
          if (selector.startsWith(".")) {
            return node.className.split(/\s+/).includes(selector.slice(1));
          }
          if (selector.startsWith("[") && selector.endsWith("]")) {
            const inner = selector.slice(1, -1);
            const [k, rawV] = inner.split("=");
            if (rawV === undefined) return node.getAttribute(k) !== null;
            return node.getAttribute(k) === rawV.replace(/^"|"$/g, "");
          }
          return node.tagName.toLowerCase() === selector.toLowerCase();
        };
        const walk = (node) => {
          for (const c of node.children) {
            if (match(c)) out.push(c);
            walk(c);
          }
        };
        walk(el);
        return out;
      },
      querySelector(selector) {
        return el.querySelectorAll(selector)[0] || null;
      },
    };
    return el;
  };
  return {
    createElement: (tag) => makeEl(tag),
    createElementNS: (ns, tag) => {
      const el = makeEl(tag);
      el.namespaceURI = ns;
      return el;
    },
  };
}

function functionSource(source, name) {
  const marker = `function ${name}(`;
  const start = source.indexOf(marker);
  assert.notEqual(start, -1, `missing function ${name}`);
  let parenDepth = 0;
  let braceStart = -1;
  for (let i = source.indexOf("(", start); i < source.length; i += 1) {
    if (source[i] === "(") parenDepth += 1;
    else if (source[i] === ")") {
      parenDepth -= 1;
      if (parenDepth === 0) {
        braceStart = source.indexOf("{", i);
        break;
      }
    }
  }
  let depth = 0;
  for (let i = braceStart; i < source.length; i += 1) {
    if (source[i] === "{") depth += 1;
    else if (source[i] === "}") {
      depth -= 1;
      if (depth === 0) return source.slice(start, i + 1);
    }
  }
  throw new Error(`unclosed function ${name}`);
}

test("#96: single-source CSS (--qb-fs: 12pt) wired everywhere and zero bare font-size px in whiteboard.js", () => {
  const cardCss = fs.readFileSync(path.join(root, "frontend/qb-card.css"), "utf8");
  const libCss = fs.readFileSync(path.join(root, "frontend/library.css"), "utf8");
  const wbHtml = fs.readFileSync(path.join(root, "frontend/whiteboard/index.html"), "utf8");
  const eagleHtml = fs.readFileSync(path.join(root, "frontend/eagle/index.html"), "utf8");
  const libHtml = fs.readFileSync(path.join(root, "frontend/library.html"), "utf8");
  const urlsPy = fs.readFileSync(path.join(root, "backend/qb_server/urls.py"), "utf8");
  const wbJs = fs.readFileSync(path.join(root, "frontend/whiteboard/whiteboard.js"), "utf8");

  assert.match(cardCss, /--qb-fs:\s*12pt;/, "qb-card.css defines --qb-fs: 12pt as single source of truth");
  assert.match(cardCss, /font-size:\s*var\(--qb-fs,\s*12pt\)/, "card & stem typography derive from --qb-fs");
  assert.match(libCss, /var\(--exam-font-size,\s*var\(--qb-fs,\s*12pt\)\)/, "library.css inherits --qb-fs");
  assert.match(wbHtml, /\/qb-card\.css/, "whiteboard loads qb-card.css");
  assert.match(wbHtml, /\/qb-card\.js/, "whiteboard loads qb-card.js");
  assert.match(eagleHtml, /\/qb-card\.css/, "eagle loads qb-card.css");
  assert.match(libHtml, /\/qb-card\.css/, "library loads qb-card.css");
  assert.match(urlsPy, /"qb-card\.js"/, "urls.py serves qb-card.js");
  assert.match(urlsPy, /"qb-card\.css"/, "urls.py serves qb-card.css");

  const barePxMatches = wbJs.match(/font-size:\s*\d+(?:\.\d+)?px/g) || [];
  assert.deepEqual(barePxMatches, [], `whiteboard.js must not contain bare font-size:NNpx, found: ${barePxMatches.join(", ")}`);
  assert.doesNotMatch(wbJs, /maxOptLen\s*<=\s*10/, "character-length option column guessing must be removed");
});

test("#96: library container vs whiteboard offscreen container produce identical DOM metrics, columns, math, and figure widths", () => {
  const doc = createMiniDocument();
  const sampleQuestion = {
    id: "q-parity-1",
    number: 12,
    question_type: "single_choice",
    question_type_label: "单选题",
    source_filename: "2026 模拟卷",
    content: {
      stem: "已知函数 $f(x)=\\frac{x^2+1}{x-1}$，若 $a=\\frac{1}{2}$，则下列说法正确的是（   ）",
      options: { A: "$1$", B: "$2$", C: "$3$", D: "$4$" },
      figures: [
        { id: "stem-f1", slot: "stem", url: "/api/library/q-parity-1/figures/f1.png", width_mm: 62, caption: "图1" },
      ],
    },
  };

  const renderMath = (container, text) => {
    const parts = String(text || "").split(/(\$[^$]+\$)/g);
    parts.forEach((part) => {
      if (!part) return;
      if (part.startsWith("$") && part.endsWith("$")) {
        const span = doc.createElement("span");
        span.className = "qb-math katex";
        span.textContent = part.slice(1, -1);
        container.appendChild(span);
      } else {
        const span = doc.createElement("span");
        span.textContent = part;
        container.appendChild(span);
      }
    });
  };

  const widthPx = Math.round(QBCard.mmToPx(178));
  const libraryDom = QBCard.buildDom(sampleQuestion, {
    document: doc,
    widthPx,
    fontSize: "12pt",
    xhtml: false,
    renderMath,
  });
  const wbDom = QBCard.buildDom(sampleQuestion, {
    document: doc,
    widthPx,
    fontSize: "12pt",
    xhtml: true,
    renderMath,
  });

  // Same font-size variable, same option column count, same math nodes, same figure pixel width (<= 1px)
  assert.equal(libraryDom.card.style.getPropertyValue("--qb-fs"), wbDom.card.style.getPropertyValue("--qb-fs"));
  assert.equal(libraryDom.optionColumns, wbDom.optionColumns);
  assert.equal(libraryDom.card.querySelector(".qb-options").dataset.cols, wbDom.card.querySelector(".qb-options").dataset.cols);
  assert.equal(libraryDom.card.querySelectorAll(".qb-option").length, 4);
  assert.equal(wbDom.card.querySelectorAll(".qb-option").length, 4);
  assert.equal(libraryDom.card.querySelectorAll(".qb-math").length, wbDom.card.querySelectorAll(".qb-math").length);

  const libImgW = parseFloat(libraryDom.card.querySelector("img").style.width);
  const wbImgW = parseFloat(wbDom.card.querySelector("img").style.width);
  assert.ok(Math.abs(libImgW - wbImgW) <= 1, `figure width mismatch: library=${libImgW}px vs whiteboard=${wbImgW}px`);
  assert.ok(Math.abs(libImgW - QBCard.mmToPx(62)) <= 1, `62mm must render to ~${Math.round(QBCard.mmToPx(62))}px, got ${libImgW}px`);

  // Changing --qb-fs to 13pt updates both containers identically
  const lib13 = QBCard.buildDom(sampleQuestion, { document: doc, widthPx, fontSize: "13pt", xhtml: false, renderMath });
  const wb13 = QBCard.buildDom(sampleQuestion, { document: doc, widthPx, fontSize: "13pt", xhtml: true, renderMath });
  assert.equal(lib13.card.style.getPropertyValue("--qb-fs"), "13pt");
  assert.equal(wb13.card.style.getPropertyValue("--qb-fs"), "13pt");
});

test("#97: slot-aware media extraction, option figure placement, 5 independent anchors, mm persistence, and 24px snap", () => {
  const doc = createMiniDocument();
  const qWith5Figs = {
    id: "q-slot-5",
    number: 5,
    question_type: "single_choice",
    content: {
      stem: "已知某函数图像如图所示，选出正确的选项图。",
      options: { A: "图像 A", B: "图像 B", C: "图像 C", D: "图像 D" },
      figures: [
        { id: "f-stem", slot: "stem", url: "/fig/stem.png", width_mm: 70 },
        { id: "f-a", slot: "A", url: "/fig/a.png", width_mm: 36 },
        { id: "f-b", slot: "B", url: "/fig/b.png", width_mm: 62 },
        { id: "f-c", slot: "C", url: "/fig/c.png", width_mm: 36 },
        { id: "f-d", slot: "D", url: "/fig/d.png", width_mm: 36 },
        { id: "f-ans", slot: "stem", position: "answer", url: "/fig/ans.png" },
      ],
    },
  };

  // 1. Media extraction preserves slot and filters answer figures
  const media = QBCard.extractMedia(qWith5Figs);
  assert.equal(media.length, 5);
  assert.deepEqual(media.map((m) => m.slot), ["stem", "A", "B", "C", "D"]);
  assert.equal(media[2].widthMm, 62);

  // 2. Option figures render inside their respective .qb-option elements, NOT in stem .qb-figures
  const built = QBCard.buildDom(qWith5Figs, { document: doc, widthPx: 672, independentFigures: true });
  assert.equal(built.independentFigures, true);
  const stemAnchors = built.card.querySelector(".qb-figures").querySelectorAll(".qb-fig-anchor");
  assert.equal(stemAnchors.length, 1, "only stem figure belongs in .qb-figures");
  assert.equal(stemAnchors[0].dataset.wbFigAnchor, "stem");

  const optionItems = built.card.querySelectorAll(".qb-option");
  assert.equal(optionItems.length, 4);
  ["A", "B", "C", "D"].forEach((slot, idx) => {
    const optAnchor = optionItems[idx].querySelector(".qb-fig-anchor");
    assert.ok(optAnchor, `option ${slot} must hold its own independent figure anchor`);
    assert.equal(optAnchor.dataset.wbFigAnchor, slot);
    assert.equal(optAnchor.dataset.wbFigId, `f-${slot.toLowerCase()}`);
  });
  const bAnchor = optionItems[1].querySelector(".qb-fig-anchor");
  assert.equal(Number(bAnchor.dataset.widthMm), 62);
  assert.ok(Math.abs(parseFloat(bAnchor.style.width) - QBCard.mmToPx(62)) <= 1);
  assert.ok(Math.abs(QBCard.pxToMm(parseFloat(bAnchor.style.width)) - 62) <= 0.2);

  // 3. source_image cards must stay whole (independentFigures === false)
  const sourceImgQuestion = {
    id: "q-src-img",
    number: 8,
    content: {
      body_mode: "source_image",
      stem: "",
      question_images: [{ url: "/q/page0.png" }],
    },
  };
  const srcBuilt = QBCard.buildDom(sourceImgQuestion, { document: doc, widthPx: 672, independentFigures: true });
  assert.equal(srcBuilt.independentFigures, false, "source_image cards must NOT split into separate figures");
  assert.equal(srcBuilt.card.querySelectorAll(".qb-fig-anchor").length, 0);

  // 4. Label encode/decode + 24px anchor snap semantics (within 24px snaps; 200px detached stays free)
  const wbJs = fs.readFileSync(path.join(root, "frontend/whiteboard/whiteboard.js"), "utf8");
  const ctx = {
    Math,
    Number,
    String,
    Boolean,
    window: { QBCard },
  };
  vm.runInNewContext(
    [
      "const CARD_FIGURE_LABEL_PREFIX = 'tiyouju-question-figure';",
      "const FIGURE_ANCHOR_SNAP_PX = 24;",
      functionSource(wbJs, "formatQuestionFigureLabel"),
      functionSource(wbJs, "parseQuestionFigureLabel"),
      functionSource(wbJs, "computeFigureAnchorSnap"),
    ].join("\n"),
    ctx,
  );

  const label = ctx.formatQuestionFigureLabel({ figId: "f-b", slot: "B", figIndex: 2, widthMm: 62, ax: 0.52, ay: 0.68 });
  const parsed = ctx.parseQuestionFigureLabel(label);
  assert.equal(parsed.isFigure, true);
  assert.equal(parsed.figId, "f-b");
  assert.equal(parsed.slot, "B");
  assert.equal(parsed.figIndex, 2);
  assert.equal(parsed.widthMm, 62);

  const nearSnap = ctx.computeFigureAnchorSnap({ x: 112, y: 210 }, { x: 100, y: 200 }, 1, 24);
  assert.equal(nearSnap.snapped, true, "drop within 24px snaps back to anchor");
  assert.equal(nearSnap.x, 100);
  assert.equal(nearSnap.y, 200);

  const farDrop = ctx.computeFigureAnchorSnap({ x: 300, y: 200 }, { x: 100, y: 200 }, 1, 24);
  assert.equal(farDrop.snapped, false, "drop 200px away stays free as callout");
  assert.equal(farDrop.x, 300);
  assert.equal(farDrop.y, 200);
});

test("白板题卡无框化、防双图重影、左上角锚定与题图比例自动规划回归校验", () => {
  const doc = createMiniDocument();
  const wbJs = fs.readFileSync(path.join(root, "frontend/whiteboard/whiteboard.js"), "utf8");
  const wbCss = fs.readFileSync(path.join(root, "frontend/whiteboard/whiteboard.css"), "utf8");

  // 1. independentFigures + row 排版允许题干与独立配图左右紧贴排布，且受 maxFigureHeightPx 约束不偏大
  const q = {
    id: "q-wb-frameless-1",
    number: 1,
    question_type: "solution",
    question_type_label: "解答题",
    content: {
      stem: "如图1.1-9，已知平行四边形 $ABCD$，过平面 $AC$ 外一点 $O$ 作射线 $OA,OB,OC,OD$，求证：$E,F,G,H$ 四点共面。",
      figures: [{ id: "f1", slot: "stem", url: "/fig/f1.png", width_mm: 110, naturalWidth: 420, naturalHeight: 440 }],
    },
  };
  const rowBuilt = QBCard.buildDom(q, {
    document: doc,
    widthPx: 720,
    layoutMode: "row",
    figureWidth: 196,
    maxFigureHeightPx: 160,
    clampExplicitToBox: true,
    independentFigures: true,
    media: [{
      url: "/fig/f1.png",
      slot: "stem",
      figId: "f1",
      figIndex: 0,
      widthMm: 110,
      naturalWidth: 420,
      naturalHeight: 440,
    }],
  });
  assert.equal(rowBuilt.independentFigures, true);
  assert.ok(rowBuilt.card.querySelector(".qb-card-badge"), "默认题卡仍保留题号徽章");
  assert.ok(rowBuilt.card.querySelector(".qb-card-type-badge"), "默认题卡仍保留题型徽章");
  const cleanBuilt = QBCard.buildDom(q, { document: doc, widthPx: 720, showBadges: false });
  assert.equal(cleanBuilt.card.querySelector(".qb-card-badge"), null, "白板题卡不再渲染重复题号徽章");
  assert.equal(cleanBuilt.card.querySelector(".qb-card-type-badge"), null, "白板题卡不再渲染题型徽章");
  assert.equal(cleanBuilt.card.querySelector(".qb-card-head"), null, "无来源时白板题卡不保留空表头");
  const cleanWithSource = QBCard.buildDom({ ...q, source_filename: "高中数学思想方法导引" }, { document: doc, widthPx: 720, showBadges: false });
  assert.equal(cleanWithSource.card.querySelector(".qb-card-badge"), null);
  assert.equal(cleanWithSource.card.querySelector(".qb-card-type-badge"), null);
  assert.equal(cleanWithSource.card.querySelector(".qb-card-source").textContent, "高中数学思想方法导引", "题卡来源仍应保留");
  assert.ok(rowBuilt.card.querySelector(".qb-card-body").className.includes("is-row"), "独立配图应与题干左右协调排布");
  const anchor = rowBuilt.card.querySelector(".qb-fig-anchor");
  assert.ok(anchor, "应生成独立配图锚点");
  assert.ok(parseFloat(anchor.style.height) <= 160, `方/高立体几何图高度应克制在 160px 内，实得 ${anchor.style.height}`);
  assert.ok(parseFloat(anchor.style.width) <= 196, `配图宽度应克制在 196px 内，实得 ${anchor.style.width}`);

  // 2. 白板无框样式仅作用于 .is-wb-frameless，彻底去除绿框、外框、绿徽章、图框与虚线占位框
  assert.ok(wbJs.includes(".qb-card.is-wb-frameless{background:transparent!important;border:none!important;border-left:none!important"), "QB_TYPESET_CARD_CSS 应去除白板题卡外框与绿竖条");
  assert.ok(wbJs.includes(".qb-card.is-wb-frameless .qb-card-badge{background:rgba(31,41,51,0.07)!important;"), "白板无框模式应去绿徽章");
  assert.ok(wbJs.includes(".qb-card.is-wb-frameless .qb-fig-anchor{border:none!important;border-radius:0!important;background:transparent!important;}"), "白板题卡独立图占位锚点不应绘制虚线框");
  assert.match(wbCss, /\.wb-image-frame\.is-subtle\s*\{[\s\S]*?border-color:\s*transparent;/, "独立配图悬停时只展示四角句柄，不再显示虚线框");

  // 3. 题卡标签支持 ind=1|fl=2 往返，自动比例规划与左上角锚定视口回归
  const ctx = {
    Math,
    Number,
    String,
    Boolean,
    Array,
    Object,
    Infinity,
  };
  vm.runInNewContext(
    [
      "const CARD_LABEL_PREFIX = 'tiyouju-question-card';",
      "const CARD_FIGURE_WIDTH_MIN = 140;",
      "const CARD_FIGURE_WIDTH_MAX = 780;",
      "const CARD_FIGURE_WIDTH_DEFAULT = 280;",
      "const CARD_FIGURE_ROW_MAX = 340;",
      "const CARD_IMAGE_ONLY_WIDTH_MIN = 220;",
      "const CARD_IMAGE_ONLY_WIDTH_MAX = 960;",
      "const CARD_IMAGE_ONLY_WIDTH_DEFAULT = 560;",
      functionSource(wbJs, "formatQuestionCardLabel"),
      functionSource(wbJs, "parseQuestionCardLabel"),
      functionSource(wbJs, "planWhiteboardQuestionProportion"),
      functionSource(wbJs, "computeStageCenteredViewportSpec"),
    ].join("\n"),
    ctx,
  );

  const lbl = ctx.formatQuestionCardLabel({ figureWidth: 196, cardWidth: 720, layoutMode: "row", independent: true, frameless: true, framelessVersion: 2 });
  const parsed = ctx.parseQuestionCardLabel(lbl);
  assert.equal(parsed.isCard, true);
  assert.equal(parsed.independent, true);
  assert.equal(parsed.frameless, true);
  assert.equal(parsed.framelessVersion, 2);

  const plannedShort = ctx.planWhiteboardQuestionProportion(q, 1440, { hasDiagrams: true, isImageOnly: false, figureCount: 1 });
  assert.equal(plannedShort.layoutMode, "row");
  assert.ok(plannedShort.cardWidth >= 640 && plannedShort.cardWidth <= 740, `短题块宽应克制在左上角 640~740px，实得 ${plannedShort.cardWidth}px`);
  assert.ok(plannedShort.figureWidth <= 200 && plannedShort.maxFigureHeightPx <= 165, "短题配图应克制比例无需手动挪动缩小");

  const initTopLeft = ctx.computeStageCenteredViewportSpec(
    { x: 32, y: 64, w: 720, h: 170 },
    { scale: 1, tx: 0, ty: 0, wasAutoScaled: false },
    { width: 1440, height: 900 },
    { mode: "initial" },
  );
  assert.equal(initTopLeft.scale, 1);
  assert.equal(initTopLeft.tx + 32, 32, "题目应稳稳锚定在画板左上方而非被推到屏幕中间");

  const reflowTopLeft = ctx.computeStageCenteredViewportSpec(
    { x: 32, y: 64, w: 720, h: 170 },
    { scale: 1, tx: 0, ty: 0, wasAutoScaled: false },
    { width: 1100, height: 900 },
    { mode: "reflow", prevStageWidth: 1440 },
  );
  assert.equal(reflowTopLeft.tx + 32, 32, "伴学侧栏开关后左上角题面仍保持左上方锚定");

  // 4. 防双图重影契约
  const syncOverlaySrc = functionSource(wbJs, "syncCardFigureOverlay");
  assert.ok(syncOverlaySrc.includes("getLiveQuestionFigureElements().length > 0"), "存在独立配图时必须隐藏旧 #wbCardFigHandle 避免冲突出双图");
  const resizeSrc = functionSource(wbJs, "resizeQuestionCardFigure");
  assert.ok(resizeSrc.includes("const liveIndepFigs = getLiveQuestionFigureElements()"), "resizeQuestionCardFigure 必须优先缩放现有独立配图而非烘焙重复图");
  assert.ok(wbJs.includes("async function healQuestionCardLayoutOnBoard("), "应包含旧版带框/双图画板自动无损自愈逻辑");
});
