"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const H = require("./qb-editor-helpers.js");
const QB = require("./qb-render.js");
const S = require("./library-solutions.js");

class MiniEl {
  constructor(tag) {
    this.tagName = String(tag).toUpperCase();
    this.children = [];
    this.listeners = {};
    this.style = {};
    this.dataset = {};
    this.value = "";
    this.checked = false;
    this.disabled = false;
    this.hidden = false;
    this.open = false;
    this.isConnected = true;
    this.className = "";
    this.files = [];
    this.selectionStart = 0;
    this.selectionEnd = 0;
    this.classList = {
      add: (...names) => {
        const set = new Set(String(this.className || "").split(/\s+/).filter(Boolean));
        names.forEach((n) => set.add(n));
        this.className = [...set].join(" ");
      },
      remove: (...names) => {
        const set = new Set(String(this.className || "").split(/\s+/).filter(Boolean));
        names.forEach((n) => set.delete(n));
        this.className = [...set].join(" ");
      },
      toggle: (name, enabled) => {
        const set = new Set(String(this.className || "").split(/\s+/).filter(Boolean));
        const want = enabled === undefined ? !set.has(name) : Boolean(enabled);
        if (want) set.add(name);
        else set.delete(name);
        this.className = [...set].join(" ");
      },
      contains: (name) => String(this.className || "").split(/\s+/).includes(name)
    };
  }
  append(...items) {
    for (const item of items) {
      if (item && typeof item === "object") item.parentNode = this;
      this.children.push(item);
    }
  }
  replaceChildren(...items) {
    this.children = [];
    this.append(...items);
  }
  setAttribute(name, val) { this[name] = val; }
  removeAttribute(name) { delete this[name]; }
  addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
  dispatchEvent(ev) {
    const type = typeof ev === "string" ? ev : ev?.type;
    for (const fn of this.listeners[type] || []) fn({ preventDefault() {}, stopPropagation() {}, target: this, ...(typeof ev === "object" ? ev : {}) });
    return true;
  }
  async emit(type, event = {}) {
    if (type === "click" && this.disabled) return;
    const ev = { preventDefault() {}, stopPropagation() {}, target: this, ...event };
    for (const fn of this.listeners[type] || []) await fn(ev);
  }
  showModal() { this.open = true; }
  close() { this.open = false; }
  focus() { if (this._doc) this._doc.activeElement = this; }
  select() {}
  setSelectionRange(a, b) { this.selectionStart = a; this.selectionEnd = b; }
  getBoundingClientRect() { return { left: 0, top: 0, width: 100, height: 100 }; }
  querySelectorAll(sel) {
    const parts = sel.split(",").map((s) => s.trim());
    return descend(this).slice(1).filter((el) => parts.some((p) => {
      if (p.startsWith(".")) return el.classList.contains(p.slice(1));
      return el.tagName === p.toUpperCase();
    }));
  }
  querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
  get textContent() {
    return (this._text || "") + this.children.map((c) => (typeof c === "string" ? c : c.textContent || "")).join("");
  }
  set textContent(val) { this._text = String(val); this.children = []; }
}

function descend(el) {
  return [el, ...(el.children || []).filter((c) => c && typeof c === "object").flatMap(descend)];
}

function makeNode(doc) {
  return (tag, className = "", text) => {
    const el = new MiniEl(tag);
    el._doc = doc;
    el.className = className;
    if (text !== undefined) el.textContent = text;
    return el;
  };
}

test("Option D can be removed, 3-option questions hide D-H, and CSS [hidden] rule beats .field", async () => {
  const css = fs.readFileSync(path.join(__dirname, "question-editor.css"), "utf8");
  assert.match(css, /dialog\.qb-editor-shell \.field\[hidden\]/);
  assert.match(css, /dialog\.qb-editor-shell \.field\.option-row\[hidden\]/);
  assert.match(css, /dialog\.qb-editor-shell \.editor-figure-manager\[hidden\]/);

  const doc = { activeElement: null };
  const node = makeNode(doc);

  // 1) 4-option choice question: D has × button and collapses cleanly to A-C
  let removeCount = 0;
  const ed4 = H.buildDynamicOptionEditor({
    optionKeys: H.OPTION_KEYS,
    initialOptions: { A: "甲", B: "乙", C: "丙", D: "丁" },
    createEl: node,
    onRemove: () => { removeCount += 1; }
  });
  ed4.syncVisibility("single_choice", []);
  assert.equal(ed4.rows.A.querySelector(".option-remove-btn"), null, "A/B keep minimum 2 options");
  assert.equal(ed4.rows.B.querySelector(".option-remove-btn"), null);
  assert.ok(ed4.rows.C.querySelector(".option-remove-btn"), "C has a remove button");
  const removeD = ed4.rows.D.querySelector(".option-remove-btn");
  assert.ok(removeD, "D has a remove button");
  assert.equal(ed4.rows.D.hidden, false);
  assert.equal(ed4.rows.E.hidden, true);

  await removeD.emit("click");
  assert.equal(removeCount, 1);
  assert.equal(ed4.inputs.D.value, "");
  assert.equal(ed4.rows.D.hidden, true, "Removing D hides row D");
  assert.deepEqual(ed4.collectValues(), { A: "甲", B: "乙", C: "丙" });

  // 2) 3-option choice question opens with only A-C visible
  const ed3 = H.buildDynamicOptionEditor({
    optionKeys: H.OPTION_KEYS,
    initialOptions: { A: "1", B: "2", C: "3" },
    createEl: node
  });
  ed3.syncVisibility("single_choice", []);
  assert.equal(ed3.rows.A.hidden, false);
  assert.equal(ed3.rows.C.hidden, false);
  assert.equal(ed3.rows.D.hidden, true, "3-option question does not force an empty D row");
  assert.equal(ed3.rows.E.hidden, true);
  assert.equal(ed3.addButton.textContent, "+ 添加选项（D）");
  await ed3.addButton.emit("click");
  assert.equal(ed3.rows.D.hidden, false);

  // 3) Empty new choice question defaults to A-D visible, E-H hidden
  const edEmpty = H.buildDynamicOptionEditor({
    optionKeys: H.OPTION_KEYS,
    initialOptions: {},
    createEl: node
  });
  edEmpty.syncVisibility("single_choice", []);
  assert.equal(edEmpty.rows.D.hidden, false);
  assert.equal(edEmpty.rows.E.hidden, true);

  // 4) QBRender.shownOptionKeys omits ghost D for 3-option questions
  assert.deepEqual(QB.shownOptionKeys({ A: "1", B: "2", C: "3" }), ["A", "B", "C"]);
  assert.deepEqual(QB.shownOptionKeys({}), ["A", "B", "C", "D"]);
});

test("Answer images render inside answer block in LibrarySolutions and QBRender", () => {
  const doc = { activeElement: null };
  const node = makeNode(doc);
  const qbStub = { renderTypeset: (target, val) => target.append(val) };

  const sol = {
    answer: "",
    analysis: "画图说明",
    figures: [
      { id: "ans-1", url: "/api/img/ans1", display_width: 60, layout: "block", position: "answer", paragraph: 0 },
      { id: "ana-1", url: "/api/img/ana1", display_width: 70, layout: "block", position: "after", paragraph: 0 }
    ]
  };
  assert.equal(S.payload(sol).figures[0].position, "answer");

  const host = node("div");
  S.render(host, sol, { node, QB: qbStub });
  const resultBlock = host.children.find((c) => c.className === "solution-result");
  assert.ok(resultBlock, "Image-only answer still renders .solution-result");
  const resultImgs = descend(resultBlock).filter((el) => el.tagName === "IMG");
  assert.equal(resultImgs.length, 1);
  assert.equal(resultImgs[0].src, "/api/img/ans1");
  const analysisImgs = host.children
    .filter((c) => c !== resultBlock)
    .flatMap(descend)
    .filter((el) => el.tagName === "IMG");
  assert.equal(analysisImgs.length, 1);
  assert.equal(analysisImgs[0].src, "/api/img/ana1");

  // QBRender.renderQuestion preview
  const origDoc = global.document;
  global.document = {
    createElement: (tag) => node(tag),
    createTextNode: (t) => String(t)
  };
  try {
    const preview = node("div");
    QB.renderQuestion(
      preview,
      { stem: "画一画", options: {}, answer: "", analysis: "步骤一", figures: [] },
      { showNumber: false, showAnswer: "open", showEmptyAnswer: true, solutionFigures: sol.figures }
    );
    const ansBody = descend(preview).find((el) => el.classList.contains("qb-answer-body"));
    assert.ok(ansBody);
    assert.equal(ansBody.textContent.includes("原卷未提供"), false, "Answer image suppresses empty placeholder");
    assert.equal(descend(ansBody).filter((el) => el.tagName === "IMG")[0]?.src, "/api/img/ans1");
    const anaBox = descend(preview).find((el) => el.classList.contains("qb-analysis"));
    assert.equal(descend(anaBox).filter((el) => el.tagName === "IMG")[0]?.src, "/api/img/ana1");
  } finally {
    global.document = origDoc;
  }
});

test("Unified editor routes Ctrl+V pasted images by focus across stem, options, answer, and analysis", async () => {
  const doc = { body: new MiniEl("body"), activeElement: null, createTextNode: (t) => String(t), addEventListener() {} };
  const node = makeNode(doc);
  const reqs = [];
  let qFigSeq = 0;
  let solFigSeq = 0;

  const root = {
    LibrarySolutions: S,
    localStorage: { getItem: () => null, setItem() {} },
    addEventListener() {},
    setTimeout: (cb, d) => setTimeout(cb, d),
    clearTimeout,
    requestAnimationFrame: (cb) => setTimeout(cb, 0),
    cancelAnimationFrame: clearTimeout,
    document: doc,
    fetch: async (url, opts = {}) => {
      reqs.push({ url, opts });
      if (url.endsWith("/question")) {
        return {
          ok: true,
          json: async () => ({
            ok: true,
            editable: true,
            revision: 1,
            content_hash: "h".repeat(64),
            body_mode: "text",
            question_type: "single_choice",
            stem: "原题",
            options: { A: "1", B: "2", C: "3" },
            figures: [],
            publication: {
              id: "pub-1",
              content_hash: "h".repeat(64),
              question_type: "single_choice",
              content: { stem: "原题", options: { A: "1", B: "2", C: "3" }, figures: [] }
            }
          })
        };
      }
      if (url.endsWith("/solution")) {
        return { ok: true, json: async () => ({ solution: null, base_revision: null, origin: { answer: "", analysis: "" }, history: [] }) };
      }
      if (url.endsWith("/question-figures")) {
        const slot = opts.body.get("slot");
        const name = `pasted-${++qFigSeq}.png`;
        return {
          ok: true,
          json: async () => ({
            ok: true,
            figure: { file: "", uploaded_asset: name, slot, layout: "auto", url: `/staged/${name}` }
          })
        };
      }
      if (url.endsWith("/solution-images")) {
        const id = `sol-${++solFigSeq}`;
        return {
          ok: true,
          json: async () => ({
            figure: { id, url: `/sol/${id}`, display_width: 60, position: "after", paragraph: 0 }
          })
        };
      }
      throw new Error("unexpected url " + url);
    }
  };
  const qbStub = {
    OPTION_KEYS: H.OPTION_KEYS,
    renderQuestion: () => {},
    renderTypeset: () => {},
    typesetSegments: QB.typesetSegments,
    previewSelection: () => null,
    fitOptions: () => {}
  };
  const ctx = {
    window: root, document: doc, fetch: root.fetch, AbortController, FormData,
    Event: class MockEvent { constructor(type, opts) { this.type = type; Object.assign(this, opts || {}); } },
    setTimeout, clearTimeout, requestAnimationFrame: root.requestAnimationFrame, cancelAnimationFrame: clearTimeout,
    console
  };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(__dirname, "qb-editor-helpers.js"), "utf8"), ctx);
  vm.runInContext(fs.readFileSync(path.join(__dirname, "library-unified-editor.js"), "utf8"), ctx);

  const api = async (url, opts) => {
    const res = await root.fetch(url, opts);
    return res.json();
  };
  const editor = root.LibraryUnifiedEditor.create({
    node, QB: qbStub, S, W: {}, api, post: (url, body) => api(url, { method: "POST", body: JSON.stringify(body) }),
    notify() {}, confirm: async () => true, onSaved() {}
  });

  await editor.open([{ id: "pub-1", number: 1, content: { stem: "原题", options: { A: "1", B: "2", C: "3" } } }], { focus: "pub-1" });
  await new Promise((r) => setTimeout(r, 25));

  const dialog = descend(doc.body).find((el) => el.id === "unifiedEditorDialog");
  assert.ok(dialog);
  const stemInput = dialog.querySelector(".stem-input");
  const optRows = dialog.querySelectorAll(".option-row");
  const optBInput = optRows.find((r) => r.querySelector(".option-key-label")?.textContent === "B").querySelector("input");
  const answerInput = dialog.querySelector(".editor-answer-input");
  const analysisInput = dialog.querySelector(".editor-analysis-input");

  const fakeFile = new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" });
  const pasteEvent = () => ({ clipboardData: { items: [{ kind: "file", type: "image/png", getAsFile: () => fakeFile }] } });

  // 1) Paste in stem -> question-figures slot=stem
  stemInput.focus();
  await dialog.emit("paste", pasteEvent());
  await new Promise((r) => setTimeout(r, 15));
  let qUploads = reqs.filter((r) => r.url.endsWith("/question-figures"));
  assert.equal(qUploads.length, 1);
  assert.equal(qUploads[0].opts.body.get("slot"), "stem");

  // 2) Paste in option B -> question-figures slot=B
  optBInput.focus();
  await dialog.emit("paste", pasteEvent());
  await new Promise((r) => setTimeout(r, 15));
  qUploads = reqs.filter((r) => r.url.endsWith("/question-figures"));
  assert.equal(qUploads.length, 2);
  assert.equal(qUploads[1].opts.body.get("slot"), "B");

  // 3) Paste in answer -> solution-images with position="answer"
  answerInput.focus();
  await dialog.emit("paste", pasteEvent());
  await new Promise((r) => setTimeout(r, 15));
  const posSelect1 = descend(dialog).find((el) => el["aria-label"] === "解析图 1 插入位置");
  assert.ok(posSelect1);
  assert.equal(posSelect1.value, "answer", "Pasting while focused on Answer puts figure inside Answer");

  // 4) Paste in analysis -> solution-images with position="after"
  analysisInput.focus();
  await dialog.emit("paste", pasteEvent());
  await new Promise((r) => setTimeout(r, 15));
  const posSelect2 = descend(dialog).find((el) => el["aria-label"] === "解析图 2 插入位置");
  assert.ok(posSelect2);
  assert.equal(posSelect2.value, "after", "Pasting while focused on Analysis puts figure inside Analysis");

  // 5) Draft review editor (app.js) also wires paste + FormData upload
  const appJs = fs.readFileSync(path.join(__dirname, "app.js"), "utf8");
  assert.match(appJs, /\/api\/questions\/\$\{q\.id\}\/figures\/upload.*method:\s*"POST",\s*form/);
  assert.match(appJs, /editor\.addEventListener\("paste"/);
});

test("Standalone LibraryAnswerEditor routes pasted images to Answer vs Analysis preview independently", async () => {
  const doc = { body: new MiniEl("body"), activeElement: null, createTextNode: (t) => String(t), addEventListener() {} };
  const node = makeNode(doc);
  let seq = 0;
  const root = {
    LibrarySolutions: S,
    QBControlWording: require("./control-wording.js"),
    localStorage: { getItem: () => null, setItem() {} },
    addEventListener() {},
    setTimeout: (cb, d) => setTimeout(cb, d),
    clearTimeout,
    requestAnimationFrame: (cb) => setTimeout(cb, 0),
    cancelAnimationFrame: clearTimeout,
    navigator: { clipboard: { writeText: async () => {} } },
    fetch: async (url, opts = {}) => {
      if (url === "/api/settings/library-ai") return { ok: true, json: async () => ({ configured: false, api_ready: false }) };
      if (url.startsWith("/api/library/jobs?")) return { ok: true, json: async () => ({ jobs: [] }) };
      if (url.endsWith("/solution")) return { ok: true, json: async () => ({ solution: null, base_revision: null, origin: { answer: "", analysis: "" }, history: [] }) };
      if (opts.method === "POST" && url.endsWith("/solution-images")) {
        const id = `afig-${++seq}`;
        return { ok: true, json: async () => ({ figure: { id, url: `/sol/${id}`, display_width: 60, position: "after", paragraph: 0 } }) };
      }
      throw new Error("unexpected url " + url);
    }
  };
  const qbStub = { renderQuestion: () => {}, renderTypeset: (t, v) => t.append(v) };
  const ctx = { window: root, document: doc, AbortController, FormData, setTimeout, clearTimeout };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(path.join(__dirname, "library-answer-editor.js"), "utf8"), ctx);

  const editor = root.LibraryAnswerEditor.create({ node, QB: qbStub, notify() {}, confirm: async () => true, onSaved() {} });
  await editor.open([{ id: "pub-a", number: 1, content: { stem: "画一画", answer: "", analysis: "" } }], { scope: "library" });
  await new Promise((r) => setTimeout(r, 20));

  const dialog = descend(doc.body).find((el) => el.id === "answerEditorDialog");
  const answerInput = descend(dialog).find((el) => el.id === "answerEditorResult");
  const analysisInput = descend(dialog).find((el) => el.id === "answerEditorAnalysis");
  const previews = descend(dialog).filter((el) => el.className === "paper answer-editor-preview");
  const [answerPreview, analysisPreview] = previews;

  const fakeFile = new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" });
  const pasteEvent = () => ({ clipboardData: { items: [{ kind: "file", type: "image/png", getAsFile: () => fakeFile }] } });

  answerInput.focus();
  await dialog.emit("paste", pasteEvent());
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(descend(answerPreview).filter((el) => el.tagName === "IMG").length, 1, "Answer paste renders in Answer preview");
  assert.equal(descend(analysisPreview).filter((el) => el.tagName === "IMG").length, 0, "Answer paste does not leak into Analysis preview");

  analysisInput.focus();
  await dialog.emit("paste", pasteEvent());
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(descend(answerPreview).filter((el) => el.tagName === "IMG").length, 1);
  assert.equal(descend(analysisPreview).filter((el) => el.tagName === "IMG").length, 1, "Analysis paste renders in Analysis preview");
});
