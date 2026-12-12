"use strict";

// 放大镜残留回归测试：滚动（含内部容器）、切窗失焦、隐藏页面、鼠标离开/移出题图、
// 按键/右键/拖拽、打开弹窗或覆盖层，以及后台刷新替换题卡 DOM 时，放大镜必须立即收起。
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const vm = require("node:vm");

const appSource = fs.readFileSync(path.join(__dirname, "app.js"), "utf8");
const cssSource = fs.readFileSync(path.join(__dirname, "styles.css"), "utf8");

function makeEventTarget(extra = {}) {
  const listeners = new Map();
  return {
    ...extra,
    addEventListener(type, fn, options) {
      const capture = typeof options === "boolean" ? options : Boolean(options?.capture);
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push({ fn, capture, options });
    },
    emit(type, event = {}, { captureOnly = false } = {}) {
      for (const entry of listeners.get(type) || []) {
        if (captureOnly && !entry.capture) continue;
        entry.fn(event);
      }
    },
    listenerEntries(type) {
      return listeners.get(type) || [];
    },
  };
}

function makeNode(extra = {}) {
  const classes = new Set();
  const attrs = new Map();
  return makeEventTarget({
    style: {},
    offsetWidth: 340,
    offsetHeight: 190,
    classList: {
      add: (...names) => names.forEach((n) => classes.add(n)),
      remove: (...names) => names.forEach((n) => classes.delete(n)),
      toggle: (name, force) => (force ? classes.add(name) : classes.delete(name)),
      contains: (name) => classes.has(name),
    },
    setAttribute: (k, v) => attrs.set(k, String(v)),
    getAttribute: (k) => attrs.get(k) ?? null,
    querySelector: () => null,
    contains: () => false,
    ...extra,
  });
}

function loadLensHarness() {
  const start = appSource.indexOf("  // ---------------------------------------------------------------- 放大镜");
  const end = appSource.indexOf("  // ---------------------------------------------------------------- 原卷对照（大图）");
  assert.ok(start >= 0 && end > start, "could not slice magnifier block from app.js");
  const block = appSource.slice(start, end);

  const nodes = new Map();
  const $ = (id) => {
    if (!nodes.has(id)) nodes.set(id, makeNode({ id }));
    return nodes.get(id);
  };
  const lens = $("lens");
  const documentElement = makeNode({ tagName: "HTML" });
  const document = makeEventTarget({
    documentElement,
    hidden: false,
    activeElement: null,
  });
  const window = makeEventTarget({
    innerWidth: 1280,
    innerHeight: 800,
  });

  const state = { lens: true, paperId: "paper-1", current: null };
  let dialogOpen = false;
  let settingsOverlayOpen = false;

  const context = {
    $,
    document,
    window,
    state,
    get settingsOverlayOpen() { return settingsOverlayOpen; },
    set settingsOverlayOpen(v) { settingsOverlayOpen = Boolean(v); },
    anyDialogOpen: () => dialogOpen,
    writePref() {},
    releaseToggleFocus() {},
    renderSettingsTask() {},
    closePaperContextMenu() {},
    openPaperContextMenu() {},
    requestAnimationFrame(cb) { cb(); return 1; },
  };
  vm.runInNewContext(`${block}\nthis.__hideLens = hideLens; this.__getLensTarget = () => lensTarget;`, context);

  const image = {
    complete: true,
    naturalWidth: 600,
    currentSrc: "/api/papers/paper-1/pages/0/preview",
    src: "/api/papers/paper-1/pages/0/preview",
    getBoundingClientRect: () => ({ left: 100, top: 120, right: 500, bottom: 520, width: 400, height: 400 }),
  };
  const innerSpot = {
    closest: (selector) => (selector === "#cards .crop-seg" ? segment : null),
  };
  const outsideNode = {
    closest: () => null,
  };
  const segment = {
    isConnected: true,
    querySelector: (selector) => (selector === "img" ? image : null),
    closest: (selector) => (selector === "#cards .crop-seg" ? segment : null),
    contains: (node) => node === segment || node === innerSpot,
    getBoundingClientRect: () => ({ left: 100, top: 120, right: 500, bottom: 520, width: 400, height: 400 }),
  };

  function showLensAt(clientX = 250, clientY = 300, extra = {}) {
    document.emit("pointermove", {
      pointerType: "mouse",
      buttons: 0,
      clientX,
      clientY,
      target: segment,
      ...extra,
    });
  }

  return {
    lens,
    document,
    documentElement,
    window,
    state,
    $,
    segment,
    image,
    innerSpot,
    outsideNode,
    showLensAt,
    setDialogOpen(v) { dialogOpen = v; },
    setSettingsOverlayOpen(v) { settingsOverlayOpen = v; },
    hideLens: context.__hideLens,
    getLensTarget: context.__getLensTarget,
  };
}

test("lens activates over #cards .crop-seg and hides on scroll, wheel, blur, leave, and input interrupts", () => {
  const h = loadLensHarness();

  const assertDismissedBy = (label, trigger) => {
    h.showLensAt(260, 320);
    assert.equal(h.lens.classList.contains("on"), true, `lens should open before testing ${label}`);
    assert.equal(h.lens.getAttribute("aria-hidden"), "false");
    trigger();
    assert.equal(h.lens.classList.contains("on"), false, `lens must hide on ${label}`);
    assert.equal(h.lens.getAttribute("aria-hidden"), "true", `aria-hidden must reset on ${label}`);
    assert.equal(h.getLensTarget(), null, `lensTarget must clear on ${label}`);
  };

  assertDismissedBy("capture scroll from inner overflow container", () => {
    h.document.emit("scroll", {}, { captureOnly: true });
  });
  assertDismissedBy("window wheel", () => {
    h.window.emit("wheel", {});
  });
  assertDismissedBy("window blur (Alt+Tab / screenshot tool)", () => {
    h.window.emit("blur", {});
  });
  assertDismissedBy("window resize", () => {
    h.window.emit("resize", {});
  });
  assertDismissedBy("document hidden via visibilitychange", () => {
    h.document.hidden = true;
    h.document.emit("visibilitychange", {});
    h.document.hidden = false;
  });
  assertDismissedBy("documentElement mouseleave", () => {
    h.documentElement.emit("mouseleave", {});
  });
  assertDismissedBy("pointerout leaving viewport (relatedTarget=null)", () => {
    h.document.emit("pointerout", { relatedTarget: null }, { captureOnly: true });
  });
  assertDismissedBy("pointerout moving from crop-seg to sibling element", () => {
    h.document.emit("pointerout", { relatedTarget: h.outsideNode }, { captureOnly: true });
  });
  assertDismissedBy("pointercancel", () => {
    h.document.emit("pointercancel", {});
  });
  assertDismissedBy("capture pointerdown", () => {
    h.document.emit("pointerdown", {}, { captureOnly: true });
  });
  assertDismissedBy("capture contextmenu", () => {
    h.document.emit("contextmenu", {}, { captureOnly: true });
  });
  assertDismissedBy("capture dragstart", () => {
    h.document.emit("dragstart", {}, { captureOnly: true });
  });
  assertDismissedBy("capture dragenter", () => {
    h.document.emit("dragenter", {}, { captureOnly: true });
  });
  assertDismissedBy("capture Escape keydown", () => {
    h.document.emit("keydown", { key: "Escape" }, { captureOnly: true });
  });
  assertDismissedBy("focusin moving into open modal dialog", () => {
    h.document.emit("focusin", {
      target: { closest: (sel) => (sel.includes("dialog[open]") ? {} : null) },
    }, { captureOnly: true });
  });

  // 鼠标在 .crop-seg 内部子元素之间移动时，pointerout 不应误关放大镜。
  h.showLensAt(260, 320);
  h.document.emit("pointerout", { relatedTarget: h.innerSpot }, { captureOnly: true });
  assert.equal(h.lens.classList.contains("on"), true, "moving within the same crop-seg must not flicker off");
});

test("lens pointermove guards reject dragging, dialogs, overlays, menus, detached segments, and out-of-bounds pointers", () => {
  const h = loadLensHarness();
  assert.ok(
    h.document.listenerEntries("pointermove").some((entry) => entry.capture),
    "pointermove listener must use capture so child stopPropagation cannot trap the lens"
  );

  h.showLensAt(260, 320);
  assert.equal(h.lens.classList.contains("on"), true);

  h.showLensAt(260, 320, { buttons: 1 });
  assert.equal(h.lens.classList.contains("on"), false, "dragging with mouse button pressed must hide lens");

  h.showLensAt(260, 320);
  h.setDialogOpen(true);
  h.showLensAt(260, 320);
  assert.equal(h.lens.classList.contains("on"), false, "any open dialog must suppress lens");
  h.setDialogOpen(false);

  h.showLensAt(260, 320);
  h.setSettingsOverlayOpen(true);
  h.showLensAt(260, 320);
  assert.equal(h.lens.classList.contains("on"), false, "open settings overlay must suppress lens");
  h.setSettingsOverlayOpen(false);

  h.showLensAt(260, 320);
  h.$("paperMenu").open = true;
  h.showLensAt(260, 320);
  assert.equal(h.lens.classList.contains("on"), false, "open paper menu must suppress lens");
  h.$("paperMenu").open = false;

  h.showLensAt(260, 320);
  h.showLensAt(520, 320);
  assert.equal(h.lens.classList.contains("on"), false, "pointer outside segment bounds must hide lens");

  h.showLensAt(260, 320);
  h.segment.isConnected = false;
  h.showLensAt(260, 320);
  assert.equal(h.lens.classList.contains("on"), false, "detached crop-seg must hide lens");
});

test("DOM transitions and CSS visibility rules prevent stale lens ghosts", () => {
  assert.match(cssSource, /\.lens\s*\{[^}]*opacity:\s*0;[^}]*visibility:\s*hidden;/);
  assert.match(cssSource, /\.lens\.on\s*\{[^}]*opacity:\s*1;[^}]*visibility:\s*visible;/);
  assert.match(appSource, /if \(lensTarget && !lensTarget\.isConnected\) hideLens\(\);/);
  assert.match(appSource, /if \(lensTarget && card && card\.contains\?\.\(lensTarget\)\) hideLens\(\);/);
  assert.match(appSource, /async function clearPaperSelection\(\) \{\s*if \(!\(await discardEdits\(\)\)\) return false;\s*if \(typeof hideLens === "function"\) hideLens\(\);/);
  assert.match(appSource, /function setFilter\(key\) \{[\s\S]{0,160}hideLens\(\);/);
  assert.match(appSource, /function setReviewFullscreen\(on\) \{[\s\S]{0,180}hideLens\(\);/);
  assert.match(appSource, /function openSettingsOverlay\([^)]*\) \{[\s\S]{0,160}hideLens\(\);/);
});
