"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const wbJs = fs.readFileSync(path.join(__dirname, "whiteboard/whiteboard.js"), "utf8");

function extract(name) {
  const start = wbJs.indexOf("  function " + name + "(");
  assert.notEqual(start, -1, name);
  return wbJs.slice(start, wbJs.indexOf("\n  }", start) + 4);
}

test("思考档案同步：追加笔迹只序列化新元素，同长度变换与删除仍正确识别", () => {
  const elements = [];
  const serializeCalls = {};
  const makeEl = (id) => ({
    id,
    payload: 1,
    getId() { return id; },
    serialize() {
      serializeCalls[id] = (serializeCalls[id] || 0) + 1;
      return { type: "stroke", id, payload: this.payload };
    },
  });
  const ctx = {
    state: { editor: { image: { getAllElements: () => elements } }, snappedShapeMap: new Map() },
    archiveRuntime: { knownEls: new Map(), lastEls: null, loadedVersions: new WeakMap() },
    showToast() {},
    Map,
    WeakMap,
    JSON,
    Array,
    Object,
    Error,
  };
  const names = ["archiveCollectEls", "archiveVersion", "archiveReadVersion", "archiveSyncKnownElements"];
  vm.runInNewContext(names.map(extract).join("\n"), ctx);

  const a = makeEl("a");
  const b = makeEl("b");
  elements.push(a, b);
  ctx.archiveSyncKnownElements(true);
  assert.equal(ctx.archiveRuntime.knownEls.size, 2);
  assert.equal(ctx.archiveRuntime.lastEls.length, 2);

  serializeCalls.a = 0;
  serializeCalls.b = 0;
  const c = makeEl("c");
  elements.push(c);
  const appendDelta = ctx.archiveSyncKnownElements(false);
  assert.equal(appendDelta.added.length, 1);
  assert.equal(appendDelta.added[0].component.id, "c");
  assert.equal(appendDelta.removed.length, 0);
  assert.equal(appendDelta.changed.length, 0);
  assert.equal(serializeCalls.a, 0, "旧元素不重复序列化");
  assert.equal(serializeCalls.b, 0, "旧元素不重复序列化");
  assert.equal(serializeCalls.c, 1, "只序列化新元素");
  assert.equal(ctx.archiveRuntime.knownEls.size, 3);

  serializeCalls.a = 0;
  serializeCalls.b = 0;
  serializeCalls.c = 0;
  b.payload = 2;
  const changeDelta = ctx.archiveSyncKnownElements(false);
  assert.equal(changeDelta.changed.length, 1);
  assert.equal(changeDelta.changed[0].after.id, "b");
  assert.equal(serializeCalls.a, 1);
  assert.equal(serializeCalls.b, 1);
  assert.equal(serializeCalls.c, 1, "同长度变换必须全量核对版本");

  elements.splice(0, 1);
  const removeDelta = ctx.archiveSyncKnownElements(false);
  assert.equal(removeDelta.removed.length, 1);
  assert.equal(removeDelta.removed[0].id, "a");
  assert.equal(ctx.archiveRuntime.knownEls.size, 2);
});

test("笔迹时间线：追加新笔迹不重测旧元素，同长度变化仍刷新包围盒", () => {
  const elements = [];
  const makeEl = (id) => ({
    id,
    bboxCalls: 0,
    getBBox() { this.bboxCalls += 1; return { x: this.id === "a" ? 1 : 2, y: 0, w: 10, h: 10 }; },
    getParts() { return []; },
  });
  const a = makeEl("a");
  const b = makeEl("b");
  const ctx = {
    state: {
      editor: { image: { getAllElements: () => elements } },
      questionCardElement: null,
      strokeMetaMap: new Map(),
      recentEraseTrail: [],
      strokeSeq: 0,
      lastStrokeKinematics: null,
    },
    isQuestionCardComponent: () => false,
    Date,
    Math,
    Set,
    Array,
    Number,
    Object,
  };
  const names = ["collectActiveStrokeElements", "safeElementBBox", "extractElementPathStrings", "syncStrokeTimeline"];
  vm.runInNewContext(names.map(extract).join("\n"), ctx);

  elements.push(a, b);
  ctx.syncStrokeTimeline({ now: 1000 });
  a.bboxCalls = 0;
  b.bboxCalls = 0;
  const c = makeEl("c");
  elements.push(c);
  ctx.syncStrokeTimeline({ now: 2000 });
  assert.equal(a.bboxCalls, 0);
  assert.equal(b.bboxCalls, 0);
  assert.equal(c.bboxCalls, 1);
  assert.equal(ctx.state.strokeMetaMap.size, 3);

  a.bboxCalls = 0;
  b.bboxCalls = 0;
  c.bboxCalls = 0;
  b.getBBox = () => { b.bboxCalls += 1; return { x: 41, y: 0, w: 10, h: 10 }; };
  ctx.syncStrokeTimeline({ now: 3000 });
  assert.equal(a.bboxCalls, 1);
  assert.equal(b.bboxCalls, 1);
  assert.equal(c.bboxCalls, 1);
  assert.equal(ctx.state.strokeMetaMap.get(b).bbox.x, 41);
});

test("停顿规整计时器按最后一次移动续约，不在每次 pointermove 重置定时器", () => {
  assert.match(wbJs, /const scheduleHoldCheck = /);
  assert.match(wbJs, /session\.lastHoldMoveAt = Date\.now\(\)/);
  const arm = wbJs.slice(wbJs.indexOf("const armHoldTimer = "), wbJs.indexOf("const handleRawDomMove = "));
  assert.match(arm, /scheduleHoldCheck\(session\.holdDelayMs\)/);
  assert.doesNotMatch(arm, /clearTimeout\(session\.holdTimer\)/);
});
