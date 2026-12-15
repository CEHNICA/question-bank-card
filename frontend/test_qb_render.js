"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const QB = require("./qb-render.js");

// 本地规则补出的首题必须在题卡旁直接提示人工核对；范围人工调整
// 仍具有更高显示优先级，不能只把说明藏到任务设置里。
const appSource = fs.readFileSync(path.join(__dirname, "app.js"), "utf8");
assert.match(appSource, /q\.regions_changed \?[^:]+:\s*q\.start_source === "inferred"/s);
assert.match(appSource, /题号由本地规则补出，请对照原卷核对 · 点击放大对照/);

// 平行四边形符号必须成为独立的 Unicode 显示片段，不能送进 KaTeX 的
// \\square。后面的顶点字母仍然作为数学片段排版。
const plain = QB.typesetSegments("在▱ABCD中");
assert.equal(plain.filter((part) => part.type === "parallelogram").length, 1);
assert.equal(plain.find((part) => part.type === "parallelogram").start, 1);
assert.equal(plain.find((part) => part.type === "math" && part.start === 2).latex, "ABCD");
assert.ok(!plain.some((part) => String(part.latex || "").includes("\\square")));

// 显式公式中的 Unicode ▱ 也要保留语义。
const explicit = QB.typesetSegments("$▱ABCD$");
assert.deepEqual(explicit.map((part) => part.type), ["parallelogram", "math"]);
assert.equal(explicit[1].latex, "ABCD");

const explicitText = QB.typesetSegments("$\\text{▱}ABCD$");
assert.deepEqual(explicitText.map((part) => part.type), ["parallelogram", "math"]);
assert.equal(explicitText[1].latex, "ABCD");

// 后端可能给符号套 text/mathrm/mathbf；展示公式拆分后仍应属于同一个
// 横向居中组，不能变成四个竖排块。
const display = QB.typesetSegments("$$\\text{▱}ABCD \\cong \\mathbf{▱}EFGH$$");
assert.deepEqual(display.map((part) => part.type), ["parallelogram", "math", "parallelogram", "math"]);
assert.ok(display[0].displayGroup);
assert.ok(display.every((part) => part.displayGroup === display[0].displayGroup));
assert.ok(display.every((part) => part.display === false));
assert.equal(display[1].latex, "ABCD \\cong ");
assert.equal(display[3].latex, "EFGH");

// 真正的方框 / LaTeX \\square 不能被误改成平行四边形。
assert.equal(QB.runToLatex("□"), "\\square ");
const square = QB.typesetSegments("$\\square$");
assert.equal(square.length, 1);
assert.equal(square[0].type, "math");
assert.equal(square[0].latex, "\\square");
assert.equal(square.some((part) => part.type === "parallelogram"), false);

// ▱ 与 □ 不是同义符号；比对时必须作为实质差异处理。
assert.equal(QB.compareTexts("▱ABCD", "□ABCD").level, "content");
// 向量加粗（\boldsymbol / \mathbf）与普通标量字母不同；两者之间则是同义写法差异。
assert.equal(QB.compareTexts("$\\boldsymbol{a}$", "$a$").level, "content");
assert.equal(QB.compareTexts("$\\boldsymbol{a}$", "$\\mathbf{a}$").level, "format");

// 放大对照默认必须同时适合宽度和高度；固定高度的跨页连接条也要计入。
assert.equal(QB.fitScale((scale) => ({ width: 900 * scale, height: 600 * scale }), 900, 700), 1);
const tallFit = QB.fitScale((scale) => ({ width: 900 * scale, height: 1400 * scale }), 900, 700);
assert.ok(tallFit > 0.49 && tallFit <= 0.501);
const joinedFit = QB.fitScale((scale) => ({ width: 900 * scale, height: 40 + 1200 * scale }), 900, 640);
assert.ok(joinedFit > 0.49 && joinedFit <= 0.501);
assert.equal(QB.fitScale(() => ({ width: 900, height: 9000 }), 900, 100, { min: 0.04 }), 0.04);

console.log("qb-render regression checks: OK");

// A fifth option is shown only when printed; short ones sit on one row.
assert.deepEqual(QB.shownOptionKeys({ A: "1", B: "2", C: "3", D: "4" }), ["A", "B", "C", "D"]);
assert.deepEqual(QB.shownOptionKeys({ A: "0个", B: "1个", C: "2个", D: "3个", E: "4个" }), ["A", "B", "C", "D", "E"]);
assert.deepEqual(QB.shownOptionKeys({}, [{ slot: "E" }]), ["A", "B", "C", "D", "E"]);
assert.equal(QB.optionColumns({ A: "0个", B: "1个", C: "2个", D: "3个", E: "4个" }), 5);
assert.equal(QB.optionColumns({ A: "1", B: "2", C: "3", D: "4" }), 4);
// 公式命令的实际宽度大于字符数；\ln(...) 若按 4 列会把 >0 挤到第二行。
assert.equal(
  QB.optionColumns({
    A: "\\ln(y-x+1)>0",
    B: "\\ln(y-x+1)<0",
    C: "\\ln|x-y|>0",
    D: "\\ln|x-y|<0",
  }),
  2,
);

// English stems: words stay text (with their spaces); only the maths inside is typeset.
{
  const runs = (text) => QB.detectRuns(text).map((run) => run.text);
  assert.deepEqual(runs("The graph below shows the temperature during a morning experiment."), []);
  assert.deepEqual(runs("At what time did the temperature first reach 18°C?"), ["18°C"]);
  assert.deepEqual(runs("Find the value of x when x + 1 = 3."), ["x", "x + 1 = 3"]);
  assert.deepEqual(runs("If AB = 5 and BC = 3, find AC."), ["AB = 5", "BC = 3", "AC"]);
  assert.deepEqual(runs("Let a be a number and a + b = 2"), ["a", "a + b = 2"]);
  // Chinese stems keep their old behaviour.
  assert.deepEqual(runs("在Rt△ABC中，AB=5"), ["Rt△ABC", "AB=5"]);
  assert.deepEqual(runs("sin A + cos B"), ["sin A + cos B"]);
  const segments = QB.typesetSegments("The graph below shows the temperature.");
  assert.ok(segments.every((segment) => segment.type !== "math"), JSON.stringify(segments));
}
console.log("english prose checks: OK");
assert.match(QB.runToLatex("18°C"), /\\mathrm\{C\}$/);
assert.doesNotMatch(QB.runToLatex("∠ACB"), /mathrm/);
console.log("temperature unit checks: OK");

// 「图 6-2」这类编号是连字符，不是减法：排成公式会显示成 6 − 2。
{
  const runs = (text) => QB.detectRuns(text).map((run) => run.text);
  assert.deepEqual(runs("如图 6-2，在菱形中"), []);
  assert.deepEqual(runs("如图6-23，在正方形中"), []);
  assert.deepEqual(runs("图 9－33 是模型房"), []);
  assert.deepEqual(runs("图 1－10 所示"), []);
  assert.deepEqual(runs("图 9−33 所示"), []);
  assert.deepEqual(runs("观察图9-5和图9-6，回答下列问题"), []);
  const kept = QB.typesetSegments("如图 6-2，在菱形 $ABCD$ 中");
  assert.deepEqual(kept.map((segment) => segment.type), ["text", "math", "text"]);
  assert.equal(kept[1].latex, "ABCD");
  // 显式公式照排：$5-3$ 仍然是减法。
  assert.deepEqual(QB.typesetSegments("计算 $5-3$ 的值").map((segment) => segment.latex).filter(Boolean), ["5-3"]);
  assert.deepEqual(QB.typesetSegments("求 $2x-3$ 的值").map((segment) => segment.latex).filter(Boolean), ["2x-3"]);
  assert.deepEqual(QB.typesetSegments("计算 $-3$ 的值").map((segment) => segment.latex).filter(Boolean), ["-3"]);
}
console.log("figure number checks: OK");

// 1.26.18：一道题缺了两张配图时，原来会连着出现两句一模一样的话
// （"这道题的配图没在原卷目录里…"），看着像同一句话重复了两遍。
// 现在要说清是哪一张。
{
  const document = {
    createElement(tag) {
      const node = {
        tagName: String(tag).toUpperCase(),
        children: [], dataset: {}, style: {}, className: "", textContent: "",
        ownerDocument: document,
        classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
        append(...kids) { kids.forEach((kid) => node.children.push(kid)); },
        appendChild(kid) { node.children.push(kid); return kid; },
        prepend(kid) { node.children.unshift(kid); },
        replaceChildren(...kids) { node.children = kids; },
        remove() {}, setAttribute() {}, getAttribute() { return null; },
        querySelectorAll() { return []; }, querySelector() { return null; },
        addEventListener() {},
      };
      return node;
    },
    createTextNode(text) { return { nodeType: 3, textContent: String(text) }; },
  };
  // qb-render.js 里有一处直接用全局 document 建文本节点。
  const previousDocument = global.document;
  global.document = document;
  try {
    const root = document.createElement("div");
    QB.renderQuestion(root, {
      stem: "如图1，AB 是 ⊙O 的直径。",
      figures: [
        { slot: "stem", missing: true, url: "/media/1.png" },
        { slot: "stem", missing: true, url: "/media/2.png" },
        { slot: "B", missing: true, url: "/media/3.png" },
      ],
    }, { literal: true, showNumber: false });
    const notes = [];
    (function walk(node) {
      if (node.className === "qb-image-error") notes.push(node.textContent);
      (node.children || []).forEach(walk);
    })(root);
    assert.equal(notes.length, 3, "三张缺失配图各说一句");
    assert.notEqual(notes[0], notes[1], "两张题干配图不能说同一句话");
    assert.notEqual(notes[1], notes[2], "题干配图和选项配图也不能说同一句话");
    assert.match(notes[0], /题干配图/);
    assert.match(notes[1], /第 2 张题干配图/);
    assert.match(notes[2], /选项 B/);
    assert.ok(notes.every((note) => note.includes("没在原卷目录里")));
    assert.ok(notes.every((note) => note.includes("题面和答案不受影响")));
  } finally {
    global.document = previousDocument;
  }
}
console.log("missing figure notes: OK");

// 1.27：选项扩展支持 A–H，含 6 选项 3 列（cols-3）、7–8 选项 4 列（cols-4）与解析配图内联预览。
{
  assert.deepEqual(
    QB.shownOptionKeys({ A: "1", B: "2", C: "3", D: "4", E: "5", F: "6", G: "7", H: "8" }),
    ["A", "B", "C", "D", "E", "F", "G", "H"]
  );
  assert.deepEqual(
    QB.shownOptionKeys({ A: "1", B: "2", C: "3", D: "4" }, [{ slot: "F" }]),
    ["A", "B", "C", "D", "E", "F"]
  );
  assert.deepEqual(
    QB.shownOptionKeys({ A: "1", B: "2", C: "3", D: "4" }, [{ slot: "H" }]),
    ["A", "B", "C", "D", "E", "F", "G", "H"]
  );
  assert.equal(QB.optionColumns({ A: "1", B: "2", C: "3", D: "4", E: "5", F: "6" }), 3);
  assert.equal(QB.optionColumns({ A: "1", B: "2", C: "3", D: "4", E: "5", F: "6", G: "7" }), 4);
  assert.equal(QB.optionColumns({ A: "1", B: "2", C: "3", D: "4", E: "5", F: "6", G: "7", H: "8" }), 4);

  const mkDoc = () => {
    const doc = {
      createElement(tag) {
        const node = {
          tagName: String(tag).toUpperCase(),
          children: [], dataset: {}, style: {}, className: "", textContent: "",
          ownerDocument: doc,
          classList: {
            add(...cls) { node.className = [...new Set(`${node.className} ${cls.join(" ")}`.trim().split(/\s+/).filter(Boolean))].join(" "); },
            remove(...cls) { node.className = node.className.split(/\s+/).filter(Boolean).filter((c) => !cls.includes(c)).join(" "); },
            toggle(c, force) {
              const has = node.className.split(/\s+/).includes(c);
              const next = force === undefined ? !has : Boolean(force);
              if (next) this.add(c); else this.remove(c);
            },
            contains(c) { return node.className.split(/\s+/).includes(c); },
          },
          append(...kids) { kids.forEach((kid) => node.children.push(kid)); },
          appendChild(kid) { node.children.push(kid); return kid; },
          prepend(kid) { node.children.unshift(kid); },
          replaceChildren(...kids) { node.children = kids; },
          remove() {}, setAttribute(k, v) { node[k] = v; }, getAttribute(k) { return node[k] ?? null; },
          querySelectorAll(sel) {
            const cls = sel.startsWith(".") ? sel.slice(1) : null;
            const out = [];
            const walk = (n) => {
              if (!n || typeof n !== "object") return;
              if (cls ? n.classList?.contains(cls) : n.tagName === sel.toUpperCase()) out.push(n);
              (n.children || []).forEach(walk);
            };
            (node.children || []).forEach(walk);
            return out;
          },
          querySelector(sel) { return this.querySelectorAll(sel)[0] || null; },
          addEventListener() {},
        };
        return node;
      },
      createTextNode(text) { return { nodeType: 3, textContent: String(text) }; },
    };
    return doc;
  };
  const previousDocument = global.document;
  global.document = mkDoc();
  try {
    const reading = {
      stem: "选择正确的答案。",
      question_type: "single_choice",
      options: { A: "1", B: "2", C: "3" },
    };
    const review = global.document.createElement("div");
    QB.renderQuestion(review, { ...reading, expected_option_count: 3 });
    assert.deepEqual(review.querySelectorAll(".qb-option-label").map((label) => label.textContent), ["A.", "B.", "C."]);
    QB.renderQuestion(review, { ...reading, expected_option_count: 4 });
    assert.equal(review.querySelectorAll(".qb-option-label").at(-1).textContent, "D.");
    const optionBodyText = () => review.querySelectorAll(".qb-option-body").at(-1).children.map((node) => node.textContent).join("");
    assert.equal(optionBodyText(), "（未识读）");
    QB.renderQuestion(review, {
      ...reading,
      expected_option_count: 4,
      figures: [{ slot: "D", url: "/media/option-d.png" }],
    });
    assert.equal(optionBodyText(), "");
    assert.equal(review.querySelectorAll(".qb-option").at(-1).querySelector("img").src, "/media/option-d.png");

    const editor = require("./qb-editor-helpers.js").buildDynamicOptionEditor;
    const threeOptions = editor({ initialOptions: reading.options, expectedCount: 3 });
    assert.deepEqual(threeOptions.getVisibleKeys(), ["A", "B", "C"]);
    const fourOptions = editor({ initialOptions: reading.options, expectedCount: 4 });
    assert.deepEqual(fourOptions.getVisibleKeys(), ["A", "B", "C", "D"]);
    assert.equal(fourOptions.inputs.D.placeholder, "未识读，请对照原卷补充");
    assert.equal(fourOptions.inputs.D.value, "");

    const box6 = global.document.createElement("div");
    QB.renderQuestion(box6, {
      stem: "六选多选题",
      options: { A: "1", B: "2", C: "3", D: "4", E: "5", F: "6" },
      answer: "ABCF",
      analysis: "解析正文",
    }, {
      showNumber: false,
      showAnswer: "open",
      solutionFigures: [{ url: "/media/sol-1.png", display_width: 45, position: "after" }],
    });
    const optList6 = box6.querySelector(".qb-options");
    assert.ok(optList6.classList.contains("cols-3"), "6 个短选项应排成 3 列 (cols-3)");
    assert.equal(optList6.querySelectorAll(".qb-option").length, 6);

    // #72 Part 4: 5 个短选项应单行 1x5 排布，且支持 single_row / two / four / vertical 覆盖
    const fiveShort = { A: "1", B: "2", C: "3", D: "4", E: "5" };
    assert.equal(QB.optionColumns(fiveShort), 5, "5 个短选项默认 1x5 单行");
    assert.equal(QB.optionColumns(fiveShort, "single_row"), 5, "single_row 偏好应排 5 列");
    assert.equal(QB.optionColumns(fiveShort, "two"), 2, "two 偏好应排 2 列");
    assert.equal(QB.optionColumns(fiveShort, "four"), 4, "four 偏好应排 4 列");
    assert.equal(QB.optionColumns(fiveShort, "vertical"), 1, "vertical 偏好应排 1 列");
    const box5 = global.document.createElement("div");
    QB.renderQuestion(box5, { stem: "五选一", options: fiveShort }, { showNumber: false });
    assert.ok(box5.querySelector(".qb-options").classList.contains("cols-5"), "5 个短选项渲染 cols-5");
    const solImgs = box6.querySelectorAll("img").filter((img) => img.src === "/media/sol-1.png");
    assert.equal(solImgs.length, 1, "预览应内联显示 solutionFigures 解析配图");

    const box8 = global.document.createElement("div");
    QB.renderQuestion(box8, {
      stem: "八选多选题",
      options: { A: "1", B: "2", C: "3", D: "4", E: "5", F: "6", G: "7", H: "8" },
      answer: "ABGH",
    }, { showNumber: false });
    const optList8 = box8.querySelector(".qb-options");
    assert.ok(optList8.classList.contains("cols-4"), "8 个短选项应排成 4 列 (cols-4)");
    assert.equal(optList8.querySelectorAll(".qb-option").length, 8);

    const floatBox = global.document.createElement("div");
    QB.renderQuestion(floatBox, {
      stem: "如图，先看右上角的图。",
      figures: [
        { slot: "stem", url: "/media/float.png", layout: "right" },
        { slot: "stem", url: "/media/below.png", layout: "block" },
      ],
    }, { showNumber: false, showAnswer: "none" });
    const floated = floatBox.querySelector(".qb-stem").querySelectorAll("figure");
    assert.equal(floated.length, 1, "right 排法的题干图进入题干正文");
    assert.ok(floated[0].classList.contains("is-float-right"));
    assert.equal(floatBox.querySelector(".qb-figures").querySelectorAll("figure").length, 1, "block 排法的图仍留在整行");

    const autoShort = global.document.createElement("div");
    QB.renderQuestion(autoShort, {
      stem: "短题干。",
      figures: [{ slot: "stem", url: "/media/auto.png", layout: "auto" }],
    }, { showNumber: false, showAnswer: "none" });
    assert.equal(autoShort.querySelector(".qb-stem").querySelectorAll("figure").length, 0, "短题干不自动环绕");
    assert.equal(autoShort.querySelector(".qb-figures").querySelectorAll("figure").length, 1);

    const autoLong = global.document.createElement("div");
    QB.renderQuestion(autoLong, {
      stem: "这是一段足够长的题干，用来验证自动环绕只在正文有足够行数时才生效。".repeat(4),
      figures: [{ slot: "stem", url: "/media/auto.png", layout: "auto" }],
    }, { showNumber: false, showAnswer: "none" });
    assert.equal(autoLong.querySelector(".qb-stem").querySelectorAll("figure").length, 1, "长题干自动环绕");

    const printBox = global.document.createElement("div");
    QB.renderQuestion(printBox, {
      stem: "打印时图回到整行。",
      figures: [{ slot: "stem", url: "/media/float.png", layout: "right" }],
    }, { showNumber: false, showAnswer: "none", floatStemFigures: false });
    assert.equal(printBox.querySelector(".qb-stem").querySelectorAll("figure").length, 0, "纸面不把图塞进题干行内");
    assert.equal(printBox.querySelector(".qb-figures").querySelectorAll("figure").length, 1);
  } finally {
    global.document = previousDocument;
  }
}
console.log("options A-H and solution figure preview checks: OK");

// A 2x2 set of source subfigures must stay 2x2 in the card even when an older
// card has no row_group metadata.  A plain 3+1 flex wrap is exactly what made
// the review card disagree with the original paper.
{
  const sourceFigures = [
    { slot: "stem", page_idx: 0, bbox: [40, 40, 440, 240], caption: "甲", url: "/media/1.png" },
    { slot: "stem", page_idx: 0, bbox: [540, 40, 940, 240], caption: "乙", url: "/media/2.png" },
    { slot: "stem", page_idx: 0, bbox: [40, 300, 440, 500], caption: "丙", url: "/media/3.png" },
    { slot: "stem", page_idx: 0, bbox: [540, 300, 940, 500], caption: "丁", url: "/media/4.png" },
  ];
  const rows = QB.inferFigureRows(sourceFigures);
  assert.deepEqual(rows.map((row) => row.map((fig) => fig.caption)), [["甲", "乙"], ["丙", "丁"]]);
  assert.equal(
    QB.inferFigureRows(sourceFigures.map((figure) => ({ ...figure, row_group: "paper_r1" }))),
    null,
    "explicit row metadata must win"
  );
  assert.deepEqual(
    QB.inferFigureRows(sourceFigures.slice(0, 3).map((figure, index) => ({
      ...figure, bbox: [40 + index * 320, 40, 360 + index * 320, 240],
    }))).map((row) => row.length),
    [3]
  );
  assert.deepEqual(
    QB.inferFigureRows(sourceFigures.map(({ bbox, ...figure }) => figure)).map((row) => row.length),
    [2, 2],
    "four captioned subfigures without boxes default to 2x2"
  );

  const document = {
    createElement(tag) {
      const node = {
        tagName: String(tag).toUpperCase(), children: [], dataset: {}, style: {}, className: "", textContent: "",
        ownerDocument: document,
        classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
        append(...kids) { kids.forEach((kid) => node.children.push(kid)); },
        appendChild(kid) { node.children.push(kid); return kid; },
        prepend(kid) { node.children.unshift(kid); },
        replaceChildren(...kids) { node.children = kids; },
        remove() {}, setAttribute() {}, getAttribute() { return null; },
        querySelectorAll() { return []; }, querySelector() { return null; }, addEventListener() {},
      };
      return node;
    },
    createTextNode(text) { return { nodeType: 3, textContent: String(text) }; },
  };
  const previousDocument = global.document;
  global.document = document;
  try {
    const root = document.createElement("div");
    QB.renderQuestion(root, { stem: "如图，在下列各小题中。", figures: sourceFigures }, {
      showNumber: false, showAnswer: "none",
    });
    const find = (node, cls, found = []) => {
      if (String(node.className || "").split(/\s+/).includes(cls)) found.push(node);
      (node.children || []).forEach((child) => find(child, cls, found));
      return found;
    };
    const groups = find(root, "qb-figure-row-group");
    assert.deepEqual(groups.map((group) => group.children.length), [2, 2]);
    assert.ok(groups.every((group) => group.dataset.inferred === "1"));
  } finally {
    global.document = previousDocument;
  }
}
console.log("source 2x2 figure rows: OK");
