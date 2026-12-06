"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const QB = require("./qb-render.js");
const { figuresFromBoxes } = require("./app.js");

function mkDoc() {
  const doc = {
    createElement(tag) {
      const node = {
        tagName: tag.toUpperCase(),
        className: "",
        children: [],
        textContent: "",
        ownerDocument: doc,
        classList: {
          add(...c) {
            const set = new Set(node.className ? node.className.split(/\s+/) : []);
            c.forEach((x) => set.add(x));
            node.className = [...set].join(" ");
          },
          remove(...c) {
            node.className = node.className
              .split(/\s+/)
              .filter((x) => x && !c.includes(x))
              .join(" ");
          },
          toggle(c, force) {
            const has = node.className.split(/\s+/).includes(c);
            const next = force === undefined ? !has : Boolean(force);
            if (next) this.add(c);
            else this.remove(c);
          },
          contains(c) {
            return node.className.split(/\s+/).includes(c);
          },
        },
        append(...kids) {
          kids.forEach((kid) => node.children.push(kid));
        },
        appendChild(kid) {
          node.children.push(kid);
          return kid;
        },
        prepend(kid) {
          node.children.unshift(kid);
        },
        replaceChildren(...kids) {
          node.children = kids;
        },
        remove() {},
        setAttribute(k, v) {
          node[k] = v;
        },
        getAttribute(k) {
          return node[k] ?? null;
        },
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
        querySelector(sel) {
          return this.querySelectorAll(sel)[0] || null;
        },
        addEventListener() {},
      };
      return node;
    },
    createTextNode(text) {
      return { nodeType: 3, textContent: String(text) };
    },
  };
  return doc;
}

const prevDoc = global.document;
global.document = mkDoc();
try {
  // 1. Empty / blank / missing caption renders zero .qb-figure-caption DOM nodes.
  const emptyHost = global.document.createElement("div");
  QB.renderQuestion(
    emptyHost,
    {
      stem: "看图。",
      figures: [
        { slot: "stem", url: "/media/a.png" },
        { slot: "stem", url: "/media/b.png", caption: "   " },
      ],
    },
    { showNumber: false, showAnswer: "none" }
  );
  assert.equal(emptyHost.querySelectorAll(".qb-figure").length, 2);
  assert.equal(emptyHost.querySelectorAll(".qb-figure-caption").length, 0);

  // 2. Non-empty caption renders figcaption.qb-figure-caption with textContent.
  const capHost = global.document.createElement("div");
  QB.renderQuestion(
    capHost,
    {
      stem: "如图。",
      figures: [
        { slot: "stem", url: "/media/a.png", caption: "甲图" },
        { slot: "stem", url: "/media/b.png" },
      ],
    },
    { showNumber: false, showAnswer: "none" }
  );
  const caps = capHost.querySelectorAll(".qb-figure-caption");
  assert.equal(caps.length, 1);
  assert.equal(caps[0].tagName, "FIGCAPTION");
  assert.equal(caps[0].textContent, "甲图");
} finally {
  global.document = prevDoc;
}

// 3. figuresFromBoxes keeps explicit caption (including "") and omits untouched caption.
const raw = figuresFromBoxes([{ page_idx: 0, bbox: [10, 10, 50, 50], slot: "stem" }]);
assert.equal("caption" in raw[0], false);
const withCap = figuresFromBoxes([{ page_idx: 0, bbox: [10, 10, 50, 50], slot: "stem", caption: "甲图" }]);
assert.equal(withCap[0].caption, "甲图");
const clearedCap = figuresFromBoxes([{ page_idx: 0, bbox: [10, 10, 50, 50], slot: "stem", caption: "" }]);
assert.equal(clearedCap[0].caption, "");

// 4. Eagle figure rendering includes caption for non-inline and skips inline/empty.
const workbenchJs = fs.readFileSync(path.join(__dirname, "eagle", "workbench.js"), "utf8");
assert.match(workbenchJs, /options\.layout === 'inline'[\s\S]*return `<span class="eagle-q-figure eagle-q-figure-inline[\s\S]*<\/span>`;/);
assert.match(workbenchJs, /eagle-q-figure-caption/);

// 5. Editors and CSS include caption support and flex-wrap width constraint.
const unifiedJs = fs.readFileSync(path.join(__dirname, "library-unified-editor.js"), "utf8");
assert.match(unifiedJs, /editor-figure-caption/);
const stylesCss = fs.readFileSync(path.join(__dirname, "styles.css"), "utf8");
assert.match(stylesCss, /\.qb-figure-caption[\s\S]*width:\s*0;\s*min-width:\s*100%/);

console.log("figure caption frontend checks: OK");
