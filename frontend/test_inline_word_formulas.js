"use strict";

// Word 旧版公式（Equation 3.0/MathType）降级图：题干/解析里的【公式N】占位
// 要按 Word 显示尺寸行内还原成图片，不能再作为块级配图堆在题后。
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const QB = require("./qb-render.js");

function makeDoc() {
  const doc = {
    createElement(tag) {
      const node = {
        tagName: String(tag).toUpperCase(),
        children: [],
        dataset: {},
        style: {},
        className: "",
        textContent: "",
        ownerDocument: doc,
        classList: {
          add(...cls) {
            node.className = [...new Set(`${node.className} ${cls.join(" ")}`.trim().split(/\s+/).filter(Boolean))].join(" ");
          },
          remove(...cls) {
            node.className = node.className.split(/\s+/).filter(Boolean).filter((c) => !cls.includes(c)).join(" ");
          },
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
        remove() {},
        setAttribute(k, v) { node[k] = v; },
        getAttribute(k) { return node[k] ?? null; },
        addEventListener() {},
        querySelectorAll(selector) {
          const parts = String(selector).split(",").map((s) => s.trim()).filter(Boolean);
          const matches = (n) => parts.some((sel) => {
            if (sel.startsWith(".")) return n.classList?.contains(sel.slice(1));
            return n.tagName === sel.toUpperCase();
          });
          const out = [];
          const walk = (n) => {
            if (!n || typeof n !== "object") return;
            if (n.tagName && matches(n)) out.push(n);
            (n.children || []).forEach(walk);
          };
          (node.children || []).forEach(walk);
          return out;
        },
        querySelector(selector) { return node.querySelectorAll(selector)[0] || null; },
      };
      return node;
    },
    createTextNode(text) { return { nodeType: 3, textContent: String(text) }; },
  };
  return doc;
}

function textOf(node) {
  if (node === null || node === undefined) return "";
  if (typeof node === "string") return node;
  if (node.nodeType === 3) return node.textContent || "";
  return [node.textContent || "", ...(node.children || []).map(textOf)].join("");
}

const doc = makeDoc();
const previousDocument = global.document;
global.document = doc;
try {
  // 1) 题干里的【公式N】换成行内图，尺寸按 pt × 96/72 换算；不再出块级配图。
  const box = doc.createElement("div");
  QB.renderQuestion(box, {
    stem: "已知【公式1】（【公式2】为正整数），则【公式3】的值为（　　）",
    figures: [
      { slot: "stem", url: "/api/questions/1/figures/0", formula_seq: 1, display_w_pt: 207.7, display_h_pt: 16.85 },
      { slot: "stem", url: "/api/questions/1/figures/1", formula_seq: 2, display_w_pt: 11.45, display_h_pt: 9.9 },
      // 占位在正文里被删掉的公式图仍按普通配图保留，不能凭空消失。
      { slot: "stem", url: "/api/questions/1/figures/2", formula_seq: 9, display_w_pt: 20, display_h_pt: 12 },
    ],
  }, { showNumber: false, showAnswer: "none" });
  const inline = box.querySelectorAll(".qb-inline-formula");
  assert.equal(inline.length, 2, "两个占位各还原成一张行内公式图");
  assert.equal(inline[0].src, "/api/questions/1/figures/0");
  assert.equal(inline[0].style.width, `${(207.7 * 96 / 72).toFixed(2)}px`);
  assert.equal(inline[0].style.height, "auto");
  assert.equal(inline[0].alt, "公式1");
  assert.equal(inline[1].style.width, `${(11.45 * 96 / 72).toFixed(2)}px`);
  const stemText = textOf(box.querySelector(".qb-stem-body"));
  assert.ok(!stemText.includes("【公式1】") && !stemText.includes("【公式2】"), "占位被行内图替换");
  assert.ok(stemText.includes("已知") && stemText.includes("为正整数"), "周围文字保留");
  const blockFigures = box.querySelectorAll("figure");
  assert.equal(blockFigures.length, 1, "已行内还原的公式图不再当块级配图");
  assert.equal(blockFigures[0].querySelector("img").src, "/api/questions/1/figures/2");

  // 2) 选项里的【公式N】同样行内还原。
  const optBox = doc.createElement("div");
  QB.renderQuestion(optBox, {
    question_type: "single_choice",
    stem: "选出正确选项",
    options: { A: "【公式5】", B: "2" },
    expected_option_count: 2,
    figures: [{ slot: "A", url: "/f5.png", formula_seq: 5, display_w_pt: 30, display_h_pt: 14 }],
  }, { showNumber: false, showAnswer: "none" });
  const optInline = optBox.querySelectorAll(".qb-inline-formula");
  assert.equal(optInline.length, 1);
  assert.equal(optInline[0].src, "/f5.png");
  assert.equal(optBox.querySelectorAll("figure").length, 0, "选项公式图不再作为块级配图挂在选项里");

  // 3) 解析里的【公式N】用 solution_figures 行内还原，且不再在解析末尾重复列块图。
  const ansBox = doc.createElement("div");
  QB.renderQuestion(ansBox, {
    stem: "求值。",
    answer: "【公式7】",
    analysis: "由题意知【公式8】，所以【公式7】成立。",
    solution_figures: [
      { url: "/sol/7.png", formula_seq: 7, display_w_pt: 13.2, display_h_pt: 12.25, position: "after" },
      { url: "/sol/8.png", formula_seq: 8, display_w_pt: 97.65, display_h_pt: 15, position: "after" },
      { url: "/sol/plain.png", display_width: 45, position: "after" },
    ],
  }, { showNumber: false, showAnswer: "open" });
  const solInline = ansBox.querySelectorAll(".qb-inline-formula");
  assert.equal(solInline.length, 3, "答案一处 + 解析两处行内公式（【公式7】出现两次）");
  assert.equal(solInline[0].src, "/sol/7.png");
  assert.equal(solInline[1].src, "/sol/8.png");
  assert.equal(solInline[2].src, "/sol/7.png");
  assert.equal(solInline[1].style.width, `${(97.65 * 96 / 72).toFixed(2)}px`);
  const solBlock = ansBox.querySelectorAll(".qb-solution-figure");
  assert.equal(solBlock.length, 1, "只剩没有 formula_seq 的普通解析配图");
  assert.equal(solBlock[0].querySelector("img").src, "/sol/plain.png");
  const answerText = textOf(ansBox.querySelector(".qb-answer-body"));
  assert.ok(!answerText.includes("【公式7】"), "答案占位已替换");

  // 4) 逐字原文模式不还原，保留【公式N】原文供核对。
  const literalBox = doc.createElement("div");
  QB.renderQuestion(literalBox, {
    stem: "已知【公式1】成立",
    figures: [{ slot: "stem", url: "/f1.png", formula_seq: 1, display_w_pt: 20, display_h_pt: 10 }],
  }, { literal: true, showNumber: false, showAnswer: "none" });
  assert.equal(literalBox.querySelectorAll(".qb-inline-formula").length, 0);
  assert.ok(textOf(literalBox).includes("【公式1】"));
} finally {
  global.document = previousDocument;
}

// 样式契约：行内公式图限制在容器宽度内、白底融进纸面。
const css = fs.readFileSync(path.join(__dirname, "styles.css"), "utf8");
assert.match(css, /\.qb-inline-formula\s*\{[^}]*display:\s*inline-block[^}]*max-width:\s*100%[^}]*height:\s*auto/);

// 审核页要带上解析原图（solution_figures），题卡渲染才能行内还原解析公式。
const appSource = fs.readFileSync(path.join(__dirname, "app.js"), "utf8");
assert.match(appSource, /solution_figures:\s*q\.solution_figures \|\| \[\]/);

console.log("inline word formula checks: OK");