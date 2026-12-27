"use strict";

// 回归守卫：白板套索整体移动与圈中后位置稳定修复。
// 根因：js-draw 默认选中即 zoomToSelection/拖动边缘 autoscroll/松手 scrollTo 平移视口；
// 30x30 手柄命中框覆盖选区内部导致拖动被抢成缩放/旋转；套索严格包含且拒绝触线笔画导致漏选；
// canvasHost 捕获阶段 movable / armedMove 未排除 select 工具导致截停成单图形拖动；
// 参数化图形 shapeScreen/data-wb-shape 在套索移动或缩放后未同步导致后续手柄拖动跳回旧几何。
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const WB_DIR = path.join(__dirname, "whiteboard");
const js = fs.readFileSync(path.join(WB_DIR, "whiteboard.js"), "utf8");

function extractFunction(source, signature, endMarker) {
  const start = source.indexOf(signature);
  assert.ok(start >= 0, `未找到函数：${signature}`);
  const end = source.indexOf(endMarker, start);
  assert.ok(end > start, `未找到函数结束标记：${endMarker}`);
  return source.slice(start, end);
}

const patchBuilderSrc = extractFunction(
  js,
  "  function patchLassoSelectionBuilder(tool) {",
  "\n  function patchActiveLassoSelectionBox()"
);
const patchBoxSrc = extractFunction(
  js,
  "  function patchActiveLassoSelectionBox() {",
  "\n  function configureLassoSelectionBehavior()"
);

test("套索 resolveInternal 选中包围盒中心/关键点在圈内的笔画，不再因套索线相交漏选", () => {
  const sandbox = {};
  vm.runInNewContext(`${patchBuilderSrc}; this.__patch = patchLassoSelectionBuilder;`, sandbox);

  const insideComp = {
    getExactBBox: () => ({ x: 10, y: 10, w: 20, h: 20, center: { x: 20, y: 20 } }),
    keyPoints: () => [{ x: 20, y: 20 }],
  };
  // 包围盒不完全在圈内、包围盒中心也不在圈内，但关键顶点在圈内（笔画被圈边擦过）
  const partialComp = {
    getExactBBox: () => ({ x: 90, y: 10, w: 30, h: 20, center: { x: 105, y: 20 } }),
    keyPoints: () => [{ x: 95, y: 15 }, { x: 120, y: 15 }],
  };
  const outsideComp = {
    getExactBBox: () => ({ x: 200, y: 200, w: 20, h: 20, center: { x: 210, y: 210 } }),
    keyPoints: () => [{ x: 210, y: 210 }],
  };

  const pathObj = {
    bbox: { x: 0, y: 0, w: 120, h: 100 },
    closedContainsRect: (r) => r.x >= 0 && r.y >= 0 && r.x + r.w <= 100 && r.y + r.h <= 100,
    closedContainsPoint: (p) => p.x >= 0 && p.x <= 100 && p.y >= 0 && p.y <= 100,
  };
  const tool = {
    modeValue: { get: () => "lasso" },
    selectionBuilder: {
      boundaryPoints: [{ x: 0, y: 0 }, { x: 100, y: 0 }],
      previewPath: () => pathObj,
    },
  };
  sandbox.__patch(tool);
  assert.equal(tool.selectionBuilder.__wbLassoLoose, true);
  const image = {
    getComponentsIntersecting: () => [insideComp, partialComp, outsideComp],
  };
  const selected = tool.selectionBuilder.resolveInternal(image);
  assert.deepEqual(selected, [insideComp, partialComp]);
});

test("选区实例停用 scrollTo 与默认手柄/菜单命中，手柄 DOM 隐藏", () => {
  const handles = ["resize-x", "resize-xy", "selection-menu"].map((kind) => ({
    containsPoint: () => true,
    element: { className: `selection-tool-handle selection-tool-${kind}`, style: {} },
  }));
  const box = {
    childwidgets: handles,
    innerContainer: { classList: { add(cls) { this.added = cls; } } },
    scrollTo: () => true,
  };
  const state = { tools: { select: { selectionBox: box } } };
  const sandbox = { state };
  vm.runInNewContext(`${patchBoxSrc}; this.__patchBox = patchActiveLassoSelectionBox;`, sandbox);
  sandbox.__patchBox();

  assert.equal(box.scrollTo(), false);
  assert.equal(box.innerContainer.classList.added, "-hide-handles");
  for (const h of handles) {
    assert.equal(h.containsPoint({ x: 0, y: 0 }), false);
    assert.equal(h.element.style.display, "none");
  }
});

test("whiteboard.js 静态接线：关闭自动缩放/平移、select 工具排除单图形拖动拦截、CommandDone 同步参数元数据", () => {
  assert.match(js, /tool\.zoomToSelection = \(\) => \{\};/);
  assert.match(js, /tool\.autoscroller\.start = noop;/);
  assert.match(js, /if \(toolKey !== 'select'\) \{\s*hideLassoMagicBar\(\);\s*\} else \{\s*if \(typeof hideSnapPill === 'function'\) hideSnapPill\(\);\s*configureLassoSelectionBehavior\(\);/);
  assert.match(js, /const movable = \(!penBlocked && evt\.button === 0 && state\.activeTool !== 'select'\) \? getActiveMovableShapeEntry\(\) : null;/);
  assert.match(js, /if \(!penBlocked && state\.activeTool !== 'select' && evt\.button === 0 && state\.activeImageOverlay\?\.armedMove/);
  assert.match(js, /function syncAllSnappedEntryGeometry\(\)/);
  assert.match(js, /remapShapeGeometryToBBox\(entry\.shapeScreen, entry\.lastBBox, curBBox\)/);
  assert.match(js, /editor\.notifier\.on\(EditorEventType\.CommandDone, \(evt\) => \{\s*syncUndoRedoButtons\(\);\s*if \(typeof syncQuestionCardReference === 'function'\) syncQuestionCardReference\(\);\s*if \(typeof syncPhotoOverlays === 'function'\) syncPhotoOverlays\(\);\s*syncAllSnappedEntryGeometry\(\);/);
  assert.match(js, /applySelectConfig\(\);\s*configureLassoSelectionBehavior\(\);/);
});
