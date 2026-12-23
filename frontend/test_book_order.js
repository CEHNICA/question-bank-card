"use strict";
// 教材「原书顺序」：小节根目录混排例题/练习，按 PDF 版面顺序而不是题号。
const test = require("node:test");
const assert = require("node:assert/strict");
const bookOrder = require("./book-order.js");
const { eagleSource } = require("./test_eagle_source");

test("原书顺序：有版面锚点时按锚点穿插例题与练习", () => {
  const questions = [
    { id: "ex2", documentId: "book-6.2", questionNumber: 2, section: "第6章 · 6.2 平面向量的运算 · 例题", source_anchor_seq: 200 },
    { id: "pr2", documentId: "book-6.2", questionNumber: 12, section: "第6章 · 6.2 平面向量的运算 · 练习", source_anchor_seq: 260 },
    { id: "ex1", documentId: "book-6.2", questionNumber: 1, section: "第6章 · 6.2 平面向量的运算 · 例题", source_anchor_seq: 100 },
    { id: "pr1", documentId: "book-6.2", questionNumber: 11, section: "第6章 · 6.2 平面向量的运算 · 练习", source_anchor_seq: 150 },
  ];
  assert.deepEqual(
    bookOrder.sortByOriginalOrder(questions).map(item => item.id),
    ["ex1", "pr1", "ex2", "pr2"]
  );
});

test("原书顺序：没有锚点时按页码 + bbox 阅读位置兜底，没位置的排最后", () => {
  const questions = [
    { id: "no-pos", documentId: "book-new", questionNumber: 1 },
    { id: "page2", documentId: "book-new", questionNumber: 9, regions: [{ page_idx: 1, bbox: [10, 20, 100, 80] }] },
    { id: "page1-low", documentId: "book-new", questionNumber: 8, regions: [{ page_idx: 0, bbox: [10, 300, 100, 360] }] },
    { id: "page1-high", documentId: "book-new", questionNumber: 3, regions: [{ page_idx: 0, bbox: [10, 100, 100, 160] }] },
  ];
  assert.deepEqual(
    bookOrder.sortByOriginalOrder(questions).map(item => item.id),
    ["page1-high", "page1-low", "page2", "no-pos"]
  );
});

test("原书顺序：有锚点的题排在无锚点题前，锚点相同再按位置", () => {
  const questions = [
    { id: "fallback", documentId: "doc", source_anchor_seq: null, regions: [{ page_idx: 0, bbox: [0, 1] }] },
    { id: "anchored", documentId: "doc", source_anchor_seq: 50 },
  ];
  assert.deepEqual(
    bookOrder.sortByOriginalOrder(questions).map(item => item.id),
    ["anchored", "fallback"]
  );
});

test("原书顺序：不同 PDF 的锚点不跨书比较，先按来源文档分组", () => {
  const questions = [
    { id: "b-early", documentId: "book-b.pdf", source_anchor_seq: 1 },
    { id: "a-late", documentId: "book-a.pdf", source_anchor_seq: 999 },
    { id: "a-early", documentId: "book-a.pdf", source_anchor_seq: 2 },
    { id: "b-late", documentId: "book-b.pdf", source_anchor_seq: 800 },
  ];
  assert.deepEqual(
    bookOrder.sortByOriginalOrder(questions).map(item => item.id),
    ["a-early", "a-late", "b-early", "b-late"]
  );
});

test("小节尾巴解析：只把例题/练习认作分层栏目", () => {
  assert.equal(bookOrder.sectionPart("第6章 平面向量及其应用 · 6.2 平面向量的运算 · 例题 3"), "例题");
  assert.equal(bookOrder.sectionPart("第6章 平面向量及其应用 · 6.2 平面向量的运算 · 练习"), "练习");
  assert.equal(bookOrder.sectionPart("第6章 平面向量及其应用 · 6.2 平面向量的运算"), "");
  assert.equal(bookOrder.sectionPart(""), "");
});

test("工具栏：筛选旁有排序按钮，且加载了书序模块", () => {
  const html = eagleSource();
  assert.match(html, /id="btnSortMenu"/);
  assert.match(html, /id="sortDropdownMenu"/);
  assert.match(html, /src="\/book-order\.js"/);
  assert.match(html, /const SORT_MODE_OPTIONS = \[/);
  assert.match(html, /mode: 'original'/);
  assert.match(html, /function renderSortToolbarMenu/);
  assert.match(html, /function renderBookSourceHintsHtml/);
  assert.match(html, /filterState\.sortBy = resolveSortForNode\(node\)/);
});