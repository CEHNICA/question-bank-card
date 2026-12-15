const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const WB_DIR = path.join(__dirname, 'whiteboard');
const WB_JS = fs.readFileSync(path.join(WB_DIR, 'whiteboard.js'), 'utf8');
const WB_HTML = fs.readFileSync(path.join(WB_DIR, 'index.html'), 'utf8');
const WB_CSS = fs.readFileSync(path.join(WB_DIR, 'whiteboard.css'), 'utf8');

function loadWhiteboardPenCycle() {
  const windowObj = {
    addEventListener() {},
    removeEventListener() {},
    requestAnimationFrame: (fn) => setTimeout(fn, 0),
    cancelAnimationFrame: (id) => clearTimeout(id),
    location: { href: 'http://127.0.0.1:8000/whiteboard', search: '', pathname: '/whiteboard' },
  };
  const documentObj = {
    addEventListener() {},
    removeEventListener() {},
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
  };
  const sandbox = {
    window: windowObj,
    self: windowObj,
    globalThis: windowObj,
    document: documentObj,
    console,
    Math,
    Date,
    Number,
    String,
    Boolean,
    Array,
    Object,
    Map,
    Set,
    JSON,
    RegExp,
    URLSearchParams,
    setTimeout,
    clearTimeout,
    queueMicrotask,
    performance: { now: () => Date.now() },
    localStorage: {
      _map: new Map(),
      getItem(k) { return this._map.has(k) ? this._map.get(k) : null; },
      setItem(k, v) { this._map.set(k, String(v)); },
      removeItem(k) { this._map.delete(k); },
    },
  };
  vm.runInNewContext(WB_JS, sandbox, { filename: 'whiteboard.js' });
  return windowObj.WhiteboardPenCycle;
}

test('#94: PEN_CYCLE_ORDER contains only the 5 pens and laser in fixed order (no eraser/select/pan)', () => {
  const api = loadWhiteboardPenCycle();
  assert.ok(api, 'window.WhiteboardPenCycle should be exported');
  assert.deepEqual(
    Array.from(api.PEN_CYCLE_ORDER),
    ['pen-0', 'pen-1', 'pen-2', 'pen-3', 'pen-4', 'laser'],
  );
  for (const excluded of ['eraser', 'select', 'pan', 'space', 'text']) {
    assert.equal(api.isPenCycleTool(excluded), false, `${excluded} must not be in pen cycle`);
  }
});

test('#94: X forward cycle and Shift+X backward cycle wrap cleanly around 6 tools', () => {
  const api = loadWhiteboardPenCycle();
  let cur = 'pen-0';
  const forward = [];
  for (let i = 0; i < 6; i += 1) {
    cur = api.computeNextPenTool({ activeTool: cur, lastPenTool: cur, direction: 1 });
    forward.push(cur);
  }
  assert.deepEqual(forward, ['pen-1', 'pen-2', 'pen-3', 'pen-4', 'laser', 'pen-0']);

  const backward = [];
  for (let i = 0; i < 6; i += 1) {
    cur = api.computeNextPenTool({ activeTool: cur, lastPenTool: cur, direction: -1 });
    backward.push(cur);
  }
  assert.deepEqual(backward, ['laser', 'pen-4', 'pen-3', 'pen-2', 'pen-1', 'pen-0']);
});

test('#94: pressing X from eraser/select/pan restores lastPenTool instead of jumping to pen-0', () => {
  const api = loadWhiteboardPenCycle();
  for (const nonPen of ['eraser', 'select', 'pan', 'space', 'text']) {
    const next = api.computeNextPenTool({ activeTool: nonPen, lastPenTool: 'pen-3', direction: 1 });
    assert.equal(next, 'pen-3', `from ${nonPen} should restore lastPenTool pen-3`);
    const prev = api.computeNextPenTool({ activeTool: nonPen, lastPenTool: 'laser', direction: -1 });
    assert.equal(prev, 'laser', `from ${nonPen} should restore lastPenTool laser`);
  }
  // Mid-stroke repeated X steps from pendingTool rather than repeating the same target
  const q1 = api.computeNextPenTool({ activeTool: 'pen-0', lastPenTool: 'pen-0', direction: 1, pendingTool: null });
  const q2 = api.computeNextPenTool({ activeTool: 'pen-0', lastPenTool: 'pen-0', direction: 1, pendingTool: q1 });
  assert.equal(q1, 'pen-1');
  assert.equal(q2, 'pen-2');
});

test('#94: stroke sample style reflects thickness, color, opacity, highlighter, and dashed state', () => {
  const api = loadWhiteboardPenCycle();
  const fine = api.computeStrokeSampleStyle({ color: '#c93b2b', thickness: 1.6, alpha: 1, dashed: false, isHighlighter: false });
  const thick = api.computeStrokeSampleStyle({ color: '#2255cc', thickness: 7, alpha: 1, dashed: true, isHighlighter: false });
  const hl = api.computeStrokeSampleStyle({ color: '#eab308', thickness: 24, alpha: 0.36, dashed: false, isHighlighter: true });

  assert.equal(fine.color, '#c93b2b');
  assert.equal(fine.dashed, false);
  assert.equal(fine.opacity, 1);
  assert.ok(thick.heightPx > fine.heightPx, 'thicker pen must render taller stroke sample');
  assert.equal(thick.dashed, true);
  assert.ok(thick.dashPx > 0 && thick.gapPx > 0);
  assert.equal(hl.isHighlighter, true);
  assert.ok(hl.opacity < 1 && hl.opacity > 0.4, 'highlighter swatch must be semi-transparent');
  assert.ok(hl.heightPx >= 4.5, 'highlighter swatch must be visibly wider');
});

test('#94: HUD positioning floats beside cursor and stays clamped inside canvas stage', () => {
  const api = loadWhiteboardPenCycle();
  const normal = api.computePenHudPosition({
    pointerPos: { x: 300, y: 240 },
    stageWidth: 1000,
    stageHeight: 700,
    hudWidth: 150,
    hudHeight: 32,
  });
  assert.equal(normal.x, 318);
  assert.equal(normal.y, 224);

  // Near right edge: flips to left of pointer instead of clipping
  const nearRight = api.computePenHudPosition({
    pointerPos: { x: 940, y: 240 },
    stageWidth: 1000,
    stageHeight: 700,
    hudWidth: 150,
    hudHeight: 32,
  });
  assert.ok(nearRight.x < 940 - 100 && nearRight.x + 150 <= 988);

  // Without pointer position: falls back to centered upper-safe region
  const fallback = api.computePenHudPosition({
    pointerPos: null,
    stageWidth: 1000,
    stageHeight: 700,
    hudWidth: 150,
    hudHeight: 32,
  });
  assert.ok(fallback.x > 300 && fallback.x < 500);
  assert.ok(fallback.y >= 62);
});

test('#94: HTML, CSS, and whiteboard.js wire all 4 visual layers, shortcuts, mid-stroke defer, persistence, and a11y', () => {
  // HTML elements: HUD, persistent capsule, touch cycle button, aria-live announcer, shortcuts modal row
  assert.match(WB_HTML, /id="wbCyclePenBtn"/);
  assert.match(WB_HTML, /id="wbCurrentPenPill"/);
  assert.match(WB_HTML, /id="wbCurrentPenSwatch"/);
  assert.match(WB_HTML, /id="wbCurrentPenName"/);
  assert.match(WB_HTML, /id="wbCurrentPenIndex"/);
  assert.match(WB_HTML, /id="wbPenHud"/);
  assert.match(WB_HTML, /id="wbToolAnnouncer"[^>]*aria-live="polite"/);
  assert.match(WB_HTML, /<kbd>X<\/kbd>[\s\S]{0,60}<kbd>Shift\+X<\/kbd>/);

  // CSS rules for HUD, capsule, and real stroke sample CSS custom properties
  assert.match(WB_CSS, /\.wb-pen-hud\b/);
  assert.match(WB_CSS, /\.wb-current-pen-pill\b/);
  assert.match(WB_CSS, /--pen-bar-h/);
  assert.match(WB_CSS, /--pen-bar-alpha/);

  // JS wiring: X / Shift+X without !evt.repeat, Ctrl+X untouched, editable guard, mid-stroke defer, persistent laser vs temp L, localStorage persistence
  assert.match(WB_JS, /activePenTool:\s*'tiyouju_wb_active_pen_v1'/);
  assert.match(WB_JS, /if\s*\(isEditableTarget\(evt\.target\)\s*\|\|\s*isEditableTarget\(document\.activeElement\)\)\s*return;/);
  assert.match(WB_JS, /if\s*\(lower === 'x'\)\s*\{\s*consume\(\);\s*cyclePenTool\(evt\.shiftKey \? -1 : 1/);
  assert.match(WB_JS, /if\s*\(state\.isStrokeActive\)\s*\{\s*state\.pendingPenSwitch\s*=/);
  assert.match(WB_JS, /flushPendingPenCycle/);
  assert.match(WB_JS, /激光笔（常驻）/);
  assert.match(WB_JS, /selectTool\(targetTool,\s*\{\s*temporary:\s*true\s*\}\)/);
});
