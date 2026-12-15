const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");
const UndoService = require("./undo-service.js");

function makeKeyEvent(key, opts = {}) {
  let prevented = false;
  let stopped = false;
  return {
    key,
    ctrlKey: Boolean(opts.ctrlKey),
    metaKey: Boolean(opts.metaKey),
    shiftKey: Boolean(opts.shiftKey),
    altKey: Boolean(opts.altKey),
    repeat: Boolean(opts.repeat),
    isComposing: Boolean(opts.isComposing),
    keyCode: opts.keyCode || 0,
    defaultPrevented: Boolean(opts.defaultPrevented),
    target: opts.target || { tagName: "DIV", closest: () => null },
    preventDefault() { prevented = true; this.defaultPrevented = true; },
    stopPropagation() { stopped = true; },
    get prevented() { return prevented; },
    get stopped() { return stopped; },
  };
}

test("#91: single site-wide Ctrl+Z entry in undo-service.js, 6 adapters wired, and AGENTS.md institutionalized", () => {
  const urlsPy = fs.readFileSync(path.join(root, "backend/qb_server/urls.py"), "utf8");
  const agentsMd = fs.readFileSync(path.join(root, "AGENTS.md"), "utf8");
  const undoJs = fs.readFileSync(path.join(root, "frontend/undo-service.js"), "utf8");

  assert.match(urlsPy, /"undo-service\.js"/, "urls.py must serve undo-service.js");
  assert.match(undoJs, /addEventListener\("keydown",\s*handleGlobalKeydown,\s*true\)/, "undo-service attaches capture-phase keydown");
  assert.match(agentsMd, /UndoService/, "AGENTS.md institutionalizes UndoService gate");

  const htmlEntries = [
    "frontend/index.html",
    "frontend/library.html",
    "frontend/eagle/index.html",
    "frontend/whiteboard/index.html",
    "frontend/reader/index.html",
    "frontend/knowledge-graph/index.html",
  ];
  for (const rel of htmlEntries) {
    const html = fs.readFileSync(path.join(root, rel), "utf8");
    assert.match(html, /\/undo-service\.js/, `${rel} must load /undo-service.js`);
  }

  // Every migrated file registers an Undo.scope(...) adapter and removes its own document Ctrl+Z handler
  const migratedAdapters = [
    ["frontend/whiteboard/whiteboard.js", "whiteboard"],
    ["frontend/reader/reader.js", "reader"],
    ["frontend/feedback.js", "feedback-annotate"],
    ["frontend/eagle/workbench.js", "eagle-workbench"],
    ["frontend/library.js", "library-inspector"],
    ["frontend/original-paper-layout.js", "original-paper-layout"],
    ["frontend/app.js", "crop-dialog"],
  ];
  for (const [rel, scopeName] of migratedAdapters) {
    const src = fs.readFileSync(path.join(root, rel), "utf8");
    assert.ok(
      src.includes(`scope('${scopeName}')`) || src.includes(`scope("${scopeName}")`),
      `${rel} must register Undo.scope("${scopeName}")`,
    );
  }

  // Confirm duplicate Ctrl+Z listeners were removed from reader.js, library.js, eagle/workbench.js, original-paper-layout.js
  const noDirectCtrlZ = [
    "frontend/reader/reader.js",
    "frontend/library.js",
    "frontend/eagle/workbench.js",
    "frontend/original-paper-layout.js",
  ];
  const directCtrlZRe = /\(\s*(?:e|ev|evt|event)\.(?:ctrlKey|metaKey)[\s\S]{0,120}(?:key(?:\.toLowerCase\(\))?\s*===\s*['"]z['"]|\["s",\s*"z"\])/i;
  for (const rel of noDirectCtrlZ) {
    const src = fs.readFileSync(path.join(root, rel), "utf8");
    assert.doesNotMatch(src, directCtrlZRe, `${rel} must not intercept Ctrl+Z directly outside UndoService`);
  }
  // Reader's bare `z` zoom-box shortcut remains intact
  const readerSrc = fs.readFileSync(path.join(root, "frontend/reader/reader.js"), "utf8");
  assert.match(readerSrc, /else if \(key === 'z'\) toggleZoomBox\(\);/, "Reader bare z zoom-box stays intact");
});

test("#91: scope isolation, Ctrl+Z/Ctrl+Shift+Z/Ctrl+Y, native input guard, and Excalidraw changed=false rule", () => {
  const svc = UndoService.createService({ autoAttach: false });
  const wbLog = [];
  const libLog = [];

  const wb = svc.scope("whiteboard");
  const lib = svc.scope("library");

  wb.push({ label: "移动顶点", apply: () => wbLog.push("apply:v1"), revert: () => wbLog.push("revert:v1") });
  lib.push({ label: "改标签", apply: () => libLog.push("apply:t1"), revert: () => libLog.push("revert:t1") });

  // Active scope = whiteboard -> Ctrl+Z only affects whiteboard, never library
  svc.activeScope = "whiteboard";
  const evUndoWb = makeKeyEvent("z", { ctrlKey: true });
  assert.equal(svc.handleGlobalKeydown(evUndoWb), true);
  assert.equal(evUndoWb.prevented, true);
  assert.deepEqual(wbLog, ["revert:v1"]);
  assert.deepEqual(libLog, []);

  // No-op push (changed: false) does NOT clear redo stack
  wb.push({ label: "无变化", changed: false, apply: () => {}, revert: () => {} });
  assert.equal(wb.canRedo(), true);

  // Ctrl+Shift+Z and Ctrl+Y both redo
  const evRedoShift = makeKeyEvent("Z", { ctrlKey: true, shiftKey: true });
  assert.equal(svc.handleGlobalKeydown(evRedoShift), true);
  assert.deepEqual(wbLog, ["revert:v1", "apply:v1"]);

  wb.undo();
  const evRedoY = makeKeyEvent("y", { ctrlKey: true });
  assert.equal(svc.handleGlobalKeydown(evRedoY), true);
  assert.deepEqual(wbLog, ["revert:v1", "apply:v1", "revert:v1", "apply:v1"]);

  // Native search <input> without data-undo-scope MUST NOT be intercepted
  const searchInput = { tagName: "INPUT", type: "search", closest: (sel) => (sel.includes("input") ? searchInput : null) };
  const evSearch = makeKeyEvent("z", { ctrlKey: true, target: searchInput });
  assert.equal(svc.handleGlobalKeydown(evSearch), false);
  assert.equal(evSearch.prevented, false);

  // Explicit [data-undo-scope="library"] input routes directly to library scope
  const richEl = {
    tagName: "DIV",
    isContentEditable: true,
    getAttribute: (k) => (k === "data-undo-scope" ? "library" : null),
    closest: (sel) => (sel === "[data-undo-scope]" ? richEl : (sel.includes("contenteditable") ? richEl : null)),
  };
  const evRich = makeKeyEvent("z", { ctrlKey: true, target: richEl });
  assert.equal(svc.handleGlobalKeydown(evRich), true);
  assert.deepEqual(libLog, ["revert:t1"]);
});

test("#91: coalescing (20 rapid chars -> 1 undo), batch rollback, async server failure preservation, and bindButton UI sync", async () => {
  const svc = UndoService.createService({ autoAttach: false });
  const stemScope = svc.scope("rich-stem");
  svc.activeScope = "rich-stem";

  // 1. Coalesce 20 rapid typed characters into 1 semantic undo step
  let text = "原题干";
  const initialText = text;
  for (let i = 1; i <= 20; i += 1) {
    const nextText = initialText + "字".repeat(i);
    stemScope.push({
      label: "编辑题干",
      coalesceKey: "stem-input",
      coalesceMs: 500,
      apply: () => { text = nextText; },
      revert: () => { text = initialText; },
      execute: true,
    });
  }
  assert.equal(text, initialText + "字".repeat(20));
  assert.equal(stemScope.size().undo, 1, "20 rapid chars coalesce into 1 semantic undo command");
  stemScope.undo();
  assert.equal(text, initialText);

  // 2. Batch 20 tag edits -> 1 command reverts all 20
  const tags = Array.from({ length: 20 }, (_, i) => `old-${i}`);
  const batchScope = svc.scope("batch-tags");
  batchScope.push({
    label: "批量改 20 题标签",
    apply: () => tags.forEach((_, i) => { tags[i] = `new-${i}`; }),
    revert: () => tags.forEach((_, i) => { tags[i] = `old-${i}`; }),
    execute: true,
  });
  assert.equal(tags[19], "new-19");
  batchScope.undo();
  assert.equal(tags[19], "old-19");

  // 3. Async backend rollback failure MUST restore stack and emit error
  const events = [];
  svc.subscribe((e) => events.push(e));
  const netScope = svc.scope("server-op");
  netScope.push({
    label: "移动文件夹",
    apply: () => Promise.resolve(true),
    revert: () => Promise.reject(new Error("500 server error")),
  });
  const res = await netScope.undo();
  assert.equal(res.ok, false);
  assert.equal(netScope.canUndo(), true, "failed backend undo keeps command on undo stack");
  assert.equal(netScope.canRedo(), false, "failed backend undo does not move command to redo stack");
  assert.ok(events.some((e) => e.type === "error" && e.scopeId === "server-op"));

  // 4. Unified bindButton syncs disabled & tooltip label automatically
  const listeners = new Map();
  const btn = {
    disabled: false,
    title: "",
    addEventListener(t, fn) { listeners.set(t, fn); },
    removeEventListener(t) { listeners.delete(t); },
  };
  const miniScope = svc.scope("mini-panel");
  const unbind = svc.bindButton(btn, { scopeId: "mini-panel", kind: "undo", defaultTitle: "撤销" });
  assert.equal(btn.disabled, true);
  assert.equal(btn.title, "撤销");

  let val = 0;
  miniScope.push({ label: "调字号", apply: () => { val = 14; }, revert: () => { val = 12; }, execute: true });
  assert.equal(btn.disabled, false);
  assert.equal(btn.title, "撤销：调字号");

  // Clicking bound button or pressing Ctrl+Z with zero custom keydown listeners works automatically
  svc.activeScope = "mini-panel";
  const evMini = makeKeyEvent("z", { ctrlKey: true });
  assert.equal(svc.handleGlobalKeydown(evMini), true);
  assert.equal(val, 12);
  assert.equal(btn.disabled, true);
  unbind();
});
