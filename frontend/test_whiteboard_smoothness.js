"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const perfCode = fs.readFileSync(path.join(__dirname, "whiteboard/whiteboard-perf.js"), "utf8");
const wbCode = fs.readFileSync(path.join(__dirname, "whiteboard/whiteboard.js"), "utf8");

function loadPerf() {
  const ctx = {};
  vm.runInNewContext(perfCode, ctx);
  return ctx.WhiteboardPerf;
}

function extract(name) {
  const start = wbCode.indexOf("  function " + name + "(");
  assert.notEqual(start, -1, name);
  return wbCode.slice(start, wbCode.indexOf("\n  }", start) + 4);
}

test("白板视口覆盖层同步按帧合并，同一帧内只跑一次", () => {
  const perf = loadPerf();
  const frames = [];
  let runs = 0;
  const coalesced = perf.createRafCoalescer(
    () => { runs += 1; },
    (cb) => { frames.push(cb); },
  );
  coalesced();
  coalesced();
  coalesced();
  assert.equal(frames.length, 1);
  assert.equal(runs, 0);
  frames.shift()();
  assert.equal(runs, 1);
  coalesced();
  assert.equal(frames.length, 1);
  frames.shift()();
  assert.equal(runs, 2);
  assert.match(wbCode, /WhiteboardPerf\.createRafCoalescer\(syncViewportOverlays\)/);
});

test("新增笔迹只测量新元素，同长度变化仍全量刷新包围盒", () => {
  const elements = [];
  let nextId = 1;
  const makeEl = () => ({
    id: nextId++,
    bboxCalls: 0,
    getBBox() {
      this.bboxCalls += 1;
      return { x: this.id, y: 0, w: 10, h: 10 };
    },
    getParts() { return []; },
  });
  const a = makeEl();
  const b = makeEl();
  const ctx = {
    Date,
    Math,
    Set,
    Array,
    Number,
    Object,
    isQuestionCardComponent: () => false,
    state: {
      editor: { image: { getAllElements: () => elements.slice() } },
      questionCardElement: null,
      strokeMetaMap: new Map(),
      recentEraseTrail: [],
      strokeSeq: 0,
      lastStrokeKinematics: null,
    },
  };
  const names = ["collectActiveStrokeElements", "safeElementBBox", "extractElementPathStrings", "syncStrokeTimeline"];
  vm.runInNewContext(names.map(extract).join("\n"), ctx);

  elements.push(a, b);
  ctx.syncStrokeTimeline({ now: 1000 });
  assert.equal(a.bboxCalls, 1);
  assert.equal(b.bboxCalls, 1);
  assert.equal(ctx.state.strokeMetaMap.size, 2);

  a.bboxCalls = 0;
  b.bboxCalls = 0;
  const c = makeEl();
  elements.push(c);
  ctx.syncStrokeTimeline({ now: 2000 });
  assert.equal(a.bboxCalls, 0, "旧笔迹不重复取 bbox");
  assert.equal(b.bboxCalls, 0, "旧笔迹不重复取 bbox");
  assert.equal(c.bboxCalls, 1, "新笔迹只测量一次");
  assert.equal(ctx.state.strokeMetaMap.size, 3);
  assert.equal(ctx.state.strokeMetaMap.get(c).seq, 3);

  a.bboxCalls = 0;
  b.bboxCalls = 0;
  c.bboxCalls = 0;
  a.getBBox = () => {
    a.bboxCalls += 1;
    return { x: 50, y: 0, w: 10, h: 10 };
  };
  ctx.syncStrokeTimeline({ now: 3000 });
  assert.equal(a.bboxCalls, 1);
  assert.equal(b.bboxCalls, 1);
  assert.equal(c.bboxCalls, 1);
  assert.equal(ctx.state.strokeMetaMap.get(a).bbox.x, 50);
});

test("落笔/拖动期间 pointermove 先走笔迹通道，跳过悬停命中与位置换算", () => {
  assert.match(
    wbCode,
    /if \(evt\.buttons !== 0\) \{[\s\S]{0,500}?state\.activePenRawMove\([\s\S]{0,120}?return;/,
  );
});
