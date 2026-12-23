"use strict";
const assert = require("node:assert/strict");
const layout = require("./exam-layout.js");
assert.deepEqual(layout.normalize(), { pagination: "compact", option_layout: "auto", option_overrides: {}, answer_space: "none", answer_space_overrides: {}, question_breaks: [], figure_align: "right", figure_overrides: {} });
assert.deepEqual(layout.normalize({ pagination: "keep", option_layout: "four", option_overrides: { a: "two", b: "no" }, question_breaks: ["a", "a", 3] }),
  { pagination: "keep", option_layout: "four", option_overrides: { a: "two" }, answer_space: "none", answer_space_overrides: {}, question_breaks: ["a"], figure_align: "right", figure_overrides: {} });
assert.equal(layout.keepWhole(900, layout.BODY_HEIGHT, "compact"), false);
assert.equal(layout.keepWhole(900, layout.BODY_HEIGHT, "keep"), true);
assert.equal(layout.keepWhole(1200, layout.BODY_HEIGHT, "keep"), false, "An oversized question must be allowed to continue instead of creating an empty sheet");
assert.equal(layout.requestedColumns("four", 4), 4);
assert.equal(layout.requestedColumns("four", 5), 2, "Five real options must survive a four-column preference");
assert.equal(layout.requestedColumns("two", 4), 2);
assert.equal(layout.requestedColumns("auto", 4), 0);
assert.equal(layout.requestedColumns("vertical", 4), 1);
assert.equal(layout.requestedColumns("vertical", 5), 1, "A vertical layout retains a genuine fifth option");
assert.equal(layout.normalize({ option_layout: "vertical", option_overrides: { a: "vertical" }, answer_space: "small", answer_space_overrides: { a: "large", b: "none", invalid: "custom" } }).option_overrides.a, "vertical");
assert.deepEqual(layout.normalize({ answer_space_overrides: { a: "large", b: "none", invalid: "custom" } }).answer_space_overrides, { a: 60, b: 0 },
  "Legacy space names collapse into millimetres; unknown values drop out");
assert.deepEqual(layout.normalize({ answer_space_overrides: { a: 25 } }).answer_space_overrides, { a: 25 },
  "An arbitrary millimetre value survives normalisation");
assert.equal(layout.normalize({ answer_space: "auto" }).answer_space, "auto");
assert.equal(layout.normalize({ answer_space: 25 }).answer_space, 25);
for (const [mode, mm] of [["none", 0], ["small", 12], ["medium", 30], ["large", 60]]) assert.equal(layout.answerSpaceMm(mode), mm);
assert.equal(layout.answerSpaceMm(25), 25);
assert.equal(layout.answerSpaceMm("auto", "free_response"), 30);
assert.equal(layout.answerSpaceMm("auto", "single_choice"), 0);
assert.equal(layout.answerSpace("free_response", "a", { document: "questions", answer_space: "small" }), 12);
assert.equal(layout.answerSpace("free_response", "a", { document: "questions", answer_space: "small", answer_space_overrides: { a: "none" } }), 0,
  "A free-response question can be set to zero space (the old 8 mm floor is gone)");
assert.equal(layout.answerSpace("free_response", "a", { document: "combined", answer_layout: "appendix", answer_space_overrides: { a: "large" } }), 60);
assert.equal(layout.answerSpace("free_response", "a", { document: "questions", answer_space_overrides: { a: 25 } }), 25,
  "An arbitrary millimetre value reaches the paper");
for (const mode of [{ document: "answers" }, { document: "combined", answer_layout: "inline" }]) {
  assert.equal(layout.answerSpace("free_response", "a", { ...mode, answer_space: "large", answer_space_overrides: { a: "medium" } }), 0, "Answers and inline teacher papers cannot acquire student space via an override");
}
assert.equal(layout.answerSpace("single_choice", "a", { document: "questions", answer_space: "large" }), 60,
  "Every question type can carry writing space");
assert.equal(layout.answerSpace("single_choice", "a", { document: "questions", answer_space: "auto" }), 0,
  "The smart setting leaves choice questions blank");
assert.equal(layout.answerSpace("single_choice", "a", { document: "questions", answer_space: "auto", answer_space_overrides: { a: 18 } }), 18,
  "A choice question can be given room to write");
assert.equal(layout.answerSpace("free_response", "a", { document: "questions", answer_space: "auto" }), 30,
  "The smart setting gives a free-response question 30 mm");
assert.equal(layout.answerSpace("free_response", "a", {}), 0, "Without a setting a free-response question stays without extra space");
assert.equal(layout.FREE_RESPONSE_MIN, 0, "Free-response space has no forced floor any more");
assert.equal(layout.answerSpace("single_choice", "a", {}), 0, "Without a setting a choice question stays blank");
for (const [first, expected] of [
  [{ nodeType: 3, textContent: "如图，求 " }, "inline"],
  [{ nodeType: 1, matches: () => false }, "inline"],
  [{ nodeType: 1, matches: () => true }, "block"]
]) {
  const stem = { dataset: {}, querySelector: () => ({ childNodes: [{ nodeType: 3, textContent: "  " }, first] }) };
  layout.alignQuestionNumber({ querySelector: () => stem });
  assert.equal(stem.dataset.examFirstLine, expected);
}
assert(Math.abs(layout.BODY_HEIGHT - 986.45669) < .001);
assert(Math.abs(layout.BODY_WIDTH - 672.755906) < .001);

// 配图排版：老师在「调整单题」里改的东西要真的落到预览上，而且换行只能多出该有的那
// 一份间距。上面那套假节点没有 before()/ownerDocument，这里单独搭一个最小的。
function figureRowFixture(count, id = "q1") {
  const doc = { createElement: tag => ({ tagName: tag.toUpperCase(), className: "", style: {}, attributes: {}, setAttribute(key, value) { this.attributes[key] = value; } }) };
  const row = { nodeType: 1, ownerDocument: doc, style: {}, pictures: [] };
  for (let index = 0; index < count; index += 1) {
    const image = { dataset: {} };
    const picture = { nodeType: 1, className: "qb-figure", dataset: {}, image,
      classList: { contains: name => name === "qb-figure" },
      querySelector: selector => (selector === "img" ? image : null),
      before(node) { row.pictures.splice(row.pictures.indexOf(this), 0, node); } };
    row.pictures.push(picture);
  }
  row.children = row.pictures;
  const question = { nodeType: 1, dataset: { questionId: id }, row, querySelector: selector => (selector === ".qb-figures" ? row : null) };
  return { work: { querySelectorAll: selector => (selector === ".print-question" ? [question] : []) }, question, row };
}
{
  const { work, row } = figureRowFixture(3);
  layout.applyFigureOverrides(work, layout.normalize({ figure_overrides: { q1: { width: { 0: 60, 2: 35.5 }, align: "left" } } }));
  assert.equal(row.style.justifyContent, "flex-start", "老师选了靠左，这一行就得靠左");
  assert.deepEqual(row.pictures.map(picture => picture.image.dataset.figureWidth), ["60", undefined, "35.5"],
    "只改老师动过的那几张，没动过的留空走原来的默认大小");
  assert.equal(row.style.rowGap, undefined, "不换行就不要碰行距：flex 自己的换行间距不能被改坏");
}
{
  const { work, row } = figureRowFixture(3);
  layout.applyFigureOverrides(work, layout.normalize({ figure_overrides: { q1: { breaks: [9, 2, 1, 0] } } }));
  assert.equal(row.style.rowGap, "0", "插了空隙就得把 flex 的行距让出来，否则行与行之间会多出一整份间距");
  assert.deepEqual(row.pictures.map(picture => picture.className),
    ["qb-figure", "qb-figure-break", "qb-figure", "qb-figure-break", "qb-figure"],
    "第 1 张本来就在行首、第 10 张这张题里没有，都不该插空隙；剩下的按从前往后插");
  assert.deepEqual(row.pictures.filter(picture => picture.className === "qb-figure-break").map(spacer => spacer.style.height), ["14px", "14px"],
    "空隙自己长到 14px，正好等于 .qb-figures 自己的 gap，也就是 Word 两行之间那道 3.70mm");
}
{
  const { work, row } = figureRowFixture(2);
  layout.applyFigureOverrides(work, layout.normalize({ figure_overrides: { other: { align: "left", width: { 0: 99 } } } }));
  assert.equal(row.style.justifyContent, "flex-end", "没单独设位置时跟随全卷默认靠右");
  assert.equal(row.pictures[0].image.dataset.figureWidth, undefined, "别的题的图宽不能落到这道题上");
}
{
  const { work, row } = figureRowFixture(2);
  layout.applyFigureOverrides(work, layout.normalize({ figure_align: "center", figure_overrides: {} }));
  assert.equal(row.style.justifyContent, "center", "全卷改成居中时，预览整行也要居中");
}
assert.deepEqual(
  layout.normalize({ figure_overrides: { a: { align: "center" }, b: { width: { "-1": 20, x: 20 } }, c: { width: { 0: -5 }, align: "top" } } }).figure_overrides,
  { a: { align: "center" } },
  "单题显式居中留下；序号不对、宽度为负、位置不认识的丢掉"
);
assert.equal(layout.normalize({}).figure_align, "right", "全卷配图默认靠右");
console.log("A figure row follows the teacher's width, position and line breaks: OK");
assert.rejects(layout.paginate(null), /缺少/).then(() => console.log("A4 layout options and pagination boundaries: OK"));

// Real DOM Range can flatten several body paragraphs when a fragment starts
// inside one paragraph and ends inside another. Keep them in the body cell.
const fs = require("node:fs"), vm = require("node:vm"), path = require("node:path");
const source = fs.readFileSync(path.join(__dirname, "exam-layout.js"), "utf8");
class DomNode {
  constructor(tag, doc) { this.tagName = tag.toUpperCase(); this.nodeType = 1; this.ownerDocument = doc; this.childNodes = []; this.dataset = {}; this.className = ""; this.classList = { add: value => { this.className += ` ${value}`; } }; }
  get children() { return this.childNodes.filter(child => child.nodeType === 1); }
  get firstElementChild() { return this.children[0]; }
  get lastElementChild() { return this.children.at(-1); }
  append(...children) { for (const child of children) { if (child.nodeType === 11) this.append(...child.childNodes); else { child.parentNode = this; this.childNodes.push(child); } } }
  prepend(...children) { this.childNodes.unshift(...children); }
  matches(selector) { return selector.split(",").some(value => value.trim().startsWith(".") ? this.className.split(/\s+/).includes(value.trim().slice(1)) : this.tagName === value.trim().toUpperCase()); }
  querySelector(selector) { return this.children.find(child => child.matches(selector)) || this.children.map(child => child.querySelector(selector)).find(Boolean) || null; }
  querySelectorAll() { return []; }
  cloneNode(deep) { const result = new DomNode(this.tagName, this.ownerDocument); result.className = this.className; result.dataset = { ...this.dataset }; if (deep) result.append(...this.childNodes.map(child => child.nodeType === 3 ? { ...child } : child.cloneNode(true))); return result; }
  get textContent() { return this.childNodes.map(child => child.textContent).join(""); }
  set textContent(value) { this.childNodes = [{ nodeType: 3, textContent: value }]; }
}
const doc = { createElement: tag => new DomNode(tag, doc), createRange: () => ({ setStart() {}, setEnd() {}, cloneContents: () => ({ nodeType: 11, childNodes: [first.cloneNode(true), second.cloneNode(true)] }) }) };
const row = new DomNode("div", doc); row.className = "print-answer-row";
const label = new DomNode("strong", doc); label.textContent = "1.";
const body = new DomNode("div", doc); const first = new DomNode("div", doc), second = new DomNode("div", doc);
first.className = second.className = "qb-analysis"; first.textContent = "第 4 步完整横排正文"; second.textContent = "第 5 步完整横排正文";
body.append(first, second); row.append(label, body);
const measured = new WeakMap();
const context = { element: (owner, tag, className, text) => { const value = owner.createElement(tag); value.className = className; value.textContent = text; return value; },
  outerHeight: (node) => measured.get(node) || 0 };
vm.createContext(context); vm.runInContext(source.slice(source.indexOf("  function boundaries("), source.indexOf("  async function paginate(")), context);
const points = context.boundaries(row, 900);
assert.equal(points[0].node, body); assert.equal(points.at(-1).node, body, "Answer splitting must stay inside the wide body cell");
for (const continued of [false, true]) {
  const part = context.fragment(row, points, 0, points.length - 1, continued);
  assert.equal(part.children.length, 2, "Every fragment has exactly the number cell and the body cell");
  assert.equal(part.firstElementChild.tagName, "STRONG"); assert.equal(part.lastElementChild.tagName, "DIV");
  assert.equal(part.lastElementChild.children.length, 2, "Multiple paragraphs remain together in the wide column");
  assert.equal(part.lastElementChild.textContent, first.textContent + second.textContent);
}
console.log("Long answer fragments retain one full-width body cell and preserve every paragraph: OK");

// A figure row that fills a page must still be able to move on: the real sample is
// 九上第 227 题, a row of six figures measuring 985px on a 986px page. Treating
// the row as one unbreakable block leaves the binary search with nothing that
// fits, and the whole paper export fails. Each figure stays whole; the row may
// break between them.
{
  const doc = { createElement: tag => new DomNode(tag, doc) };
  const question = new DomNode("div", doc); question.className = "print-question";
  const stem = new DomNode("div", doc); stem.className = "qb-stem";
  const body = new DomNode("span", doc); body.className = "qb-stem-body";
  body.append({ nodeType: 3, textContent: "如图，画出图象。" });
  stem.append(body);
  const row = new DomNode("div", doc); row.className = "qb-figures";
  const pictures = [new DomNode("figure", doc), new DomNode("figure", doc)];
  pictures.forEach(picture => { picture.className = "qb-figure"; measured.set(picture, 600); });
  row.append(...pictures);
  question.append(stem, row);
  measured.set(row, 1200);

  // boundaries() 在 vm 里跑，返回的数组原型属于那个 realm；assert/strict 的
  // deepEqual 会比原型，直接比必然红。先在本地 realm 取成普通数组再比。
  const rowOffsets = points => { const out = []; for (const point of Array.from(points)) if (point.node === row) out.push(point.offset); return out; };
  assert.deepEqual(rowOffsets(context.boundaries(question, 900)), [0, 1, 2],
    "两张图之间要留断点：图本身不拆，图与图之间可以分页，整组不能被当成一块");
  // 一组本来就放得下的小图也照旧只在图之间留断点——分不分页由放不放得下决定。
  measured.set(row, 400); measured.set(pictures[0], 200); measured.set(pictures[1], 200);
  assert.deepEqual(rowOffsets(context.boundaries(question, 900)), [0, 1, 2]);
  console.log("A figure row splits between its figures instead of failing the whole export: OK");
}

// 一整块图表常常「自己放得下、跟在它前面的文字就放不下」。没有块前断点时，
// 二分找不到任何能放下的片段，整卷导出直接失败。整块照旧不许拆，该分的是分页。
{
  const doc = { createElement: tag => new DomNode(tag, doc) };
  const question = new DomNode("div", doc); question.className = "print-question";
  const stem = new DomNode("div", doc); stem.className = "qb-stem";
  stem.append({ nodeType: 3, textContent: "如图，已知 AB = 5cm，请用量角器量出 ∠A 的度数，并写出做法。" });
  const picture = new DomNode("figure", doc); picture.className = "qb-figure"; measured.set(picture, 900);
  question.append(stem, picture);
  // 收尾断点和最后一条断点会重合（同一 node 同一 offset），对分页没影响，断言看去重后的。
  const offsetsOf = (points, owner) => [...new Set(Array.from(points, point => point.node === owner ? point.offset : -1))].filter(offset => offset >= 0);
  assert.deepEqual(offsetsOf(context.boundaries(question, 986), question), [0, 1, 2], "文字后面跟一张高图，图前面要能分页；图本身仍不许拆");
  console.log("A whole block keeps a break point in front of it: OK");
}

// 报错要指出是哪道题，否则老师只能一题题自己试。
{
  const doc = { createElement: tag => new DomNode(tag, doc) };
  const question = new DomNode("div", doc); question.className = "print-question"; question.dataset.questionId = "1150";
  const number = new DomNode("span", doc); number.className = "qb-number"; number.textContent = "227.";
  question.append(number);
  assert.equal(context.describe(question), "第 227 题", "报错要念出卷面上印的题号，不是数据库主键");
  const answerRow = new DomNode("div", doc); answerRow.className = "print-answer-row";
  assert.equal(context.describe(answerRow), "答题区");
  const heading = new DomNode("div", doc); heading.className = "print-section";
  assert.equal(context.describe(heading), "分区标题");
  // 只测 describe() 证明不了「报错真的用上了它」。两道「放不下」的出口都要点名，
  // 而且必须是紧跟在 throw new Error( 后面的模板字面量——挪到别处或注释里都不算数。
  const layoutThrows = source.match(/throw new Error\(`[^`]*(?:高于一页 A4|无法放进 A4)[^`]*`\)/g) || [];
  assert.equal(layoutThrows.length, 2, "两道放不下的报错出口各一处，少一处就有一道题还会报不出题号");
  for (const text of layoutThrows) assert.match(text, /throw new Error\(`\$\{describe\(node\)\}/,
    "报错要念出题号：${describe(node)} 必须紧跟在 throw new Error( 后面");
  console.log("Export failures name the question on paper: OK");
}

// Explicit vertical must win over the renderer's compact default, including
// picture-only options and a fifth real choice; labels/content stay untouched.
const fit = { requestedColumns: layout.requestedColumns };
vm.runInNewContext(source.slice(source.indexOf("  function fitOptions("), source.indexOf("  // Character boundaries")), fit);
const optionNodes = ["A", "B", "C", "D", "E"].map(label => ({ label }));
const list = { children: optionNodes, dataset: { cols: "4" }, style: {},
  classList: { contains: () => true, remove() {}, add() {} }, querySelectorAll: () => [] };
const question = { dataset: { questionId: "a" }, querySelectorAll: () => [list] };
fit.fitOptions(question, layout.normalize({ option_layout: "two", option_overrides: { a: "vertical" } }), []);
assert.equal(list.dataset.examColumns, "1");
assert.equal(list.style.gridTemplateColumns, "repeat(1, minmax(0, 1fr))");
assert.deepEqual(list.children.map(option => option.label), ["A", "B", "C", "D", "E"]);
console.log("Explicit vertical option layout preserves all option nodes: OK");

// 公式选项在四栏里会于运算符处断行（\ln(y-x+1)>0 的 + 后面断，>0 掉到第二行）。
// 打印样式 .print-paper .katex-html { white-space: normal } 允许这样断；
// 量宽时只把 .qb-option-body 按住 nowrap 是不够的 —— 公式自己折行后
// scrollWidth 正好等于 clientWidth，四栏就被当成「放得下」带进了 Word。
// 这里用假 DOM 复现：只有正文和公式都被按住 nowrap，126 才量得出来。
{
  const formula = {
    style: { whiteSpace: "normal" },
    querySelectorAll: () => [],
  };
  const formulaList = {};
  const body = {
    className: "qb-option-body",
    style: { whiteSpace: "normal", removeProperty(prop) { delete this[prop]; } },
    get clientWidth() {
      return String(formulaList.style?.gridTemplateColumns || "").includes("repeat(2") ? 284 : 115;
    },
    classList: { contains: name => name === "qb-option-body" },
    querySelectorAll: selector => (selector === ".katex, .katex-html, .katex .base" ? [formula] : []),
    closest: () => body,
  };
  Object.defineProperty(body, "scrollWidth", {
    get: () => (body.style.whiteSpace === "nowrap" && formula.style.whiteSpace === "nowrap" ? 126 : 115),
  });
  Object.assign(formulaList, {
    children: ["A", "B", "C", "D"].map(label => ({ label })),
    dataset: { cols: "4" },
    style: {},
    classList: { contains: () => true, remove() {}, add() {} },
    querySelectorAll: selector => {
      if (selector === ".qb-option-body") return [body];
      if (selector === ".qb-option-body, .qb-figure, .katex-html") return [body];
      return [];
    },
  });
  const formulaQuestion = {
    dataset: { questionId: "formula" },
    querySelector: selector => (selector === ".qb-number" ? { textContent: "5." } : null),
    querySelectorAll: () => [formulaList],
  };
  fit.fitOptions(formulaQuestion, layout.normalize({ option_layout: "four" }), []);
  assert.equal(formulaList.dataset.examColumns, "2",
    "公式在四栏里明明会断成两行，却被量成放得下：Word 会照四栏排，>0 掉到第二行");
  assert.equal(formulaList.style.gridTemplateColumns, "repeat(2, minmax(0, 1fr))");
  assert.equal(body.style.whiteSpace, "normal", "量完必须把正文的 nowrap 还原");
  assert.equal(formula.style.whiteSpace, "normal", "量完必须把公式的 nowrap 还原");
}
console.log("A wrapped formula reduces the option columns: OK");

// A preview/PDF fit is based on the final field width, clears a stale screen
// size, and reports an unfit formula instead of silently shrinking below 12px.
const fitted=[];
function formula(width, fieldWidth, fontSize) {
  const math={dataset:{},style:{removeProperty:()=>{},setProperty:(key,value)=>fitted.push([key,value])}};
  const html={children:[{getBoundingClientRect:()=>({width})}]};
  const span={querySelector:selector=>selector===".katex"?math:null,closest:()=>({clientWidth:fieldWidth})};
  math.querySelector=()=>html;
  const root={ownerDocument:{defaultView:{getComputedStyle:()=>({fontSize:String(fontSize)})}},querySelectorAll:selector=>selector===".katex"?[math]:[span]};
  return {root,math};
}
let sample=formula(700,674,18);
assert.equal(layout.fitFormulas(sample.root),0);assert.equal(fitted.at(-1)[0],"--print-math-size");
assert(Math.abs(parseFloat(fitted.at(-1)[1])-18*668/700)<.0001);
sample=formula(1800,674,18);assert.equal(layout.fitFormulas(sample.root),1);assert.equal(sample.math.dataset.examMathOverflow,"1");
sample=formula(100,674,18);assert.equal(layout.fitFormulas(sample.root),0);
console.log("Shared A4 formula fit retains readable minimum width and reports overflow: OK");

// 环绕图的题干是 flow-root 里的行内 span：clientWidth === 0，但包围盒宽度可用。
// 不能把“量不到”当成“放不下”，否则第 3 题的小分数也会被标成超宽并让 PDF 导出 422。
{
  const inlineField = (rectWidth, rectHeight = 17) => ({
    clientWidth: 0,
    getBoundingClientRect: () => ({ width: rectWidth, height: rectHeight }),
  });
  const inlineRoot = (widest, field) => {
    const math = { dataset: {}, style: { removeProperty: () => {}, setProperty: () => {} } };
    const html = { children: [{ getBoundingClientRect: () => ({ width: widest }) }] };
    math.querySelector = () => html;
    const span = { querySelector: selector => (selector === ".katex" ? math : null), closest: () => field };
    return { root: { ownerDocument: { defaultView: { getComputedStyle: () => ({ fontSize: "18px" }) } }, querySelectorAll: selector => (selector === ".katex" ? [math] : [span]) }, math };
  };
  let s = inlineRoot(17, inlineField(402));
  assert.equal(layout.fitFormulas(s.root), 0, "行内 btn 题干预留小分数不该被标超宽");
  assert.equal(s.math.dataset.examMathOverflow, undefined);
  s = inlineRoot(5000, inlineField(402));
  assert.equal(layout.fitFormulas(s.root), 1, "行内题干里真正放不下的长公式仍要报超宽");
  s = inlineRoot(17, inlineField(0));
  assert.equal(layout.fitFormulas(s.root), 0, "彻底量不到宽度（0×0）时跳过，不冤枉成超宽");
}
console.log("Inline stem fields fall back to their bounding box for the formula fit: OK");

// A question that runs onto the next page has both page ends inside the same
// .qb-stem-body, and cloneContents() only returns what the range covers — the
// shared ancestors are dropped. The fragment must put them back: only
// .qb-stem-body carries white-space: pre-wrap, so a bare fragment turns every
// blank line in the stem into a space and the whole continuation reads as one
// paragraph.
{
  const covered = { nodeType: 3, textContent: "。∵ 第二步\n∴ 第三步\n" };
  const pageDoc = {
    createElement: tag => new DomNode(tag, pageDoc),
    createRange: () => ({
      startNode: null,
      setStart(node) { this.startNode = node; },
      setEnd(node) { this.endNode = node; },
      // Both ends sit in the same node, so the range covers part of it and its
      // shared ancestors: exactly what the browser hands back in this case.
      get commonAncestorContainer() { return this.startNode; },
      cloneContents: () => ({ nodeType: 11, childNodes: [{ nodeType: 3, textContent: covered.textContent.slice(1) }] })
    })
  };
  const stemBody = new DomNode("span", pageDoc); stemBody.className = "qb-stem-body";
  const stem = new DomNode("div", pageDoc); stem.className = "qb-stem";
  const question = new DomNode("div", pageDoc); question.className = "print-question";
  stemBody.append(covered); stem.append(stemBody); question.append(stem);
  DomNode.prototype.contains = function (node) { for (let up = node; up; up = up.parentNode) { if (up === this) return true; } return false; };

  const points = [{ node: covered, offset: 0 }, { node: covered, offset: covered.textContent.length }];
  const continued = context.fragment(question, points, 1, 1, true);
  const wrapped = continued.querySelector(".qb-stem-body");
  assert.ok(wrapped, "续页仍要有 .qb-stem-body，否则题面里的空行会被折成空格");
  assert.equal(wrapped.className, "qb-stem-body");
  assert.equal(wrapped.textContent, "∵ 第二步\n∴ 第三步\n", "题面文字一个都不能少");
  assert.equal(continued.querySelector(".qb-stem").className, "qb-stem");
  // 续页仍要带着题号出现。
  const continued2 = context.fragment(question, points, 1, 1, true);
  assert.ok(continued2.querySelector(".qb-stem").querySelector(".qb-number").textContent.includes("（续）"));

  // 起止都还在题目这一层时（首页片段），不额外套壳。
  const whole = { node: question, offset: 0 };
  const first = context.fragment(question, [whole, whole], 0, 1, false);
  assert.equal(first.children.length, 0, "首页片段直接放内容，不多套一层");
  assert.equal(first.childNodes.length, 1);
  console.log("Continued pages keep the stem body, its blank lines and the question number: OK");
}

// A writing-space sliver thinner than a text line is not writing space. The real
// sample is 胜利初四月考 第 22 题: page 6 kept 1 mm of the 30 mm block, invisible
// on paper, and page 7 opened with 「第 22 题答题区（续）」 — where the student then
// wrote all 30 mm. Slicing a remainder that thin cannot help anybody.
//
// writingSpace() lives inside paginate() and needs a laid-out document, so this
// guards the two things that decide the behaviour: that a floor exists at all, and
// that it is a real writing height rather than a token value that barely filters.
{
  const floor = source.match(/const MIN_WRITABLE = (\d+);/);
  assert.ok(floor, "答题区切分必须有一个下限，没有下限就会切出 0~1mm 的碎片");
  const pixels = Number(floor[1]);
  assert.ok(pixels >= 60, `下限 ${pixels}px 不够一行（20mm≈76px），等于没修`);
  assert.match(source, /remaining <= available \+ \.5 \? remaining : Math\.max\(0, available\)/,
    "本页放得下整段留白就直接放：不再因为不足两行把一截小留白甩到下一页");
  assert.match(source, /if \(!hasMore\) \{[\s\S]{0,420}?return;\s*\}/,
    "卷末最后一块内容放不下的留白不能另开一页——否则卷末会多出一张只有「第 N 题答题区（续）」的空白页");
  assert.doesNotMatch(source, /if \(remaining < MIN_WRITABLE\)/,
    "中间题的留白沿用原规则：切出来的碎屑不足一行不要，整段换页");
  assert.match(source, /compose\(node\.cloneNode\(true\), hasQuestion && options\.question_breaks\.includes\(node\.dataset\.questionId\), flowHasMore\(childIndex\)\)/,
    "要把「这道题后面还有没有内容」传给 compose / writingSpace");
  assert.match(source, /if \(allocated < MIN_WRITABLE\) \{ newPage\(\); continue; \}/,
    "整段留白本页只剩一道缝时，必须整块换页，而不是切一小块留在当前页");
  assert.doesNotMatch(source, /if \(available <= \.5\) \{ newPage\(\); continue; \}/,
    "旧的 0.5px 下限会把 1mm 碎片照切不误");
  console.log("Answer space is never sliced below one text line: OK");
}
