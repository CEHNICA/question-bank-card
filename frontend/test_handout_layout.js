"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const fixture = JSON.parse(fs.readFileSync(path.join(__dirname, "testdata", "handout_layout.json"), "utf8"));
const ExamExport = require("./exam-export.js");
const QBRender = require("./qb-render.js");

function fakeDocument() {
  class FakeElement {
    constructor(tag, doc) {
      this.tagName = tag.toUpperCase();
      this.ownerDocument = doc;
      this.className = "";
      this.children = [];
      this.dataset = {};
      this.style = {};
      this._text = "";
      this.classList = {
        add: (...names) => {
          const set = new Set(this.className.split(/\s+/).filter(Boolean));
          names.forEach((n) => set.add(n));
          this.className = [...set].join(" ");
        },
        toggle: (name, force) => {
          const set = new Set(this.className.split(/\s+/).filter(Boolean));
          const has = set.has(name);
          const next = force === undefined ? !has : Boolean(force);
          if (next) set.add(name);
          else set.delete(name);
          this.className = [...set].join(" ");
        },
      };
    }
    set textContent(v) {
      this._text = String(v ?? "");
      this.children = [];
    }
    get textContent() {
      return this._text + this.children.map((c) => (typeof c === "string" ? c : c.textContent)).join("");
    }
    append(...nodes) {
      this.children.push(...nodes);
    }
    replaceChildren(...nodes) {
      this._text = "";
      this.children = [...nodes];
    }
    addEventListener() {}
    querySelectorAll() {
      return [];
    }
    querySelector(selector) {
      const cls = selector.startsWith(".") ? selector.slice(1) : null;
      const walk = (node) => {
        for (const child of node.children || []) {
          if (typeof child === "string") continue;
          if (cls && child.className.split(/\s+/).includes(cls)) return child;
          const hit = walk(child);
          if (hit) return hit;
        }
        return null;
      };
      return walk(this);
    }
  }
  const doc = {
    createElement: (tag) => new FakeElement(tag, doc),
    createTextNode: (text) => String(text),
  };
  return doc;
}

let passed = 0;
function test(name, fn) {
  fn();
  passed += 1;
  console.log(`PASS ${name}`);
}

test("handoutEntries matches shared fixture across all cases", () => {
  assert.equal(ExamExport.HANDOUT_INDENT_STEP_MM, fixture.step_mm);
  assert.equal(ExamExport.HANDOUT_MAX_DEPTH, fixture.max_depth);
  for (const c of fixture.cases) {
    const items = c.ids.map((id) => ({ id, question_type: "free_response", content: { stem: `题 ${id}` } }));
    const actual = ExamExport.handoutEntries(items, { guiding_edges: c.edges }).map((entry) => ({
      id: entry.id,
      depth: entry.depth,
      display_depth: entry.display_depth,
      label: entry.label,
      indent_mm: entry.indent_mm,
      parent_id: entry.parent_id,
      note: entry.note,
    }));
    assert.deepEqual(actual, c.expected, `case failed: ${c.name}`);
    assert.equal(
      ExamExport.paperOrder(items, { group_mode: "handout_tree", guiding_edges: c.edges }).length,
      c.ids.length
    );
  }
});

test("paperGroups and questionScorePrefix support handout_tree", () => {
  const items = [
    { id: "r1", question_type: "single_choice", content: { stem: "主线" } },
    { id: "c1", question_type: "fill_blank", content: { stem: "引导" } },
  ];
  const groups = ExamExport.paperGroups(items, {
    group_mode: "handout_tree",
    guiding_edges: [{ parent_id: "r1", child_id: "c1", relation_type: "guiding", sort_order: 1 }],
  });
  assert.equal(groups.length, 1);
  assert.equal(groups[0][0], null);
  assert.deepEqual(groups[0][1].map((x) => x.id), ["r1", "c1"]);

  const prefix = ExamExport.questionScorePrefix(items[0], items, {
    scoring_enabled: true,
    group_mode: "handout_tree",
  });
  assert.equal(prefix, "（5 分）");
});

test("QBRender.renderQuestion formats integer and hierarchical numbers without double dot", () => {
  const doc = fakeDocument();
  global.document = doc;

  const a = doc.createElement("div");
  QBRender.renderQuestion(a, { stem: "主线题", options: {}, figures: [] }, { number: 1, showAnswer: "none" });
  assert.equal(a.querySelector(".qb-number").textContent, "1.");

  const b = doc.createElement("div");
  QBRender.renderQuestion(b, { stem: "引导子问", options: {}, figures: [] }, { number: "1.1", showAnswer: "none" });
  assert.equal(b.querySelector(".qb-number").textContent, "1.1");

  const c = doc.createElement("div");
  QBRender.renderQuestion(c, { body_mode: "source_image", question_images: [] }, { number: "2.1.1", showAnswer: "none" });
  assert.equal(c.querySelector(".qb-number").textContent, "2.1.1");
});

console.log(`ALL ${passed} handout layout tests passed.`);
