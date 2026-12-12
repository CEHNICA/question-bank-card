"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const {
  resizeCropBox,
  orderedFigureIndices,
  pickSpatialNeighborBox,
  quickFillLabels,
  cropShortcutAction,
} = require("./app.js");

const read = (name) => fs.readFileSync(path.join(__dirname, name), "utf8");
const keyEvent = (key, extra = {}) => ({
  key,
  ctrlKey: false,
  metaKey: false,
  shiftKey: false,
  altKey: false,
  repeat: false,
  defaultPrevented: false,
  isComposing: false,
  keyCode: 0,
  ...extra,
});

test("resizeCropBox: 四边独立推拉、边界钳位与最小尺寸保护", () => {
  // Right / bottom expand & shrink
  assert.deepEqual(resizeCropBox([100, 100, 300, 250], 0, 0, 6, 0), [100, 100, 306, 250]);
  assert.deepEqual(resizeCropBox([100, 100, 300, 250], 0, 0, 0, -6), [100, 100, 300, 244]);
  // Left / top expand & shrink
  assert.deepEqual(resizeCropBox([100, 100, 300, 250], -6, 0, 0, 0), [94, 100, 300, 250]);
  assert.deepEqual(resizeCropBox([100, 100, 300, 250], 0, 6, 0, 0), [100, 106, 300, 250]);
  // Clamp at [0, 1000]
  assert.deepEqual(resizeCropBox([2, 3, 998, 997], -10, -10, 10, 10), [0, 0, 1000, 1000]);
  // Min size guard (12) prevents collapsing a box into an invisible line
  assert.deepEqual(resizeCropBox([100, 100, 114, 114], 0, 0, -20, -20), [100, 100, 112, 112]);
  assert.deepEqual(resizeCropBox([100, 100, 114, 114], 20, 20, 0, 0), [102, 102, 114, 114]);
});

test("orderedFigureIndices & pickSpatialNeighborBox: 多行乱序图按阅读序排布与空间就近切换", () => {
  // 2x2 grid in scrambled array order: [丙(bot-left), 乙(top-right), 丁(bot-right), 甲(top-left)]
  const boxes = [
    { page_idx: 0, bbox: [100, 420, 300, 560], slot: "stem" }, // 0: 丙
    { page_idx: 0, bbox: [420, 120, 620, 260], slot: "stem" }, // 1: 乙
    { page_idx: 0, bbox: [420, 420, 620, 560], slot: "stem" }, // 2: 丁
    { page_idx: 0, bbox: [100, 110, 300, 260], slot: "stem" }, // 3: 甲
    { page_idx: 1, bbox: [100, 100, 300, 260], slot: "stem" }, // 4: other page
  ];
  assert.deepEqual(orderedFigureIndices(boxes, 0), [3, 1, 0, 2]);
  // Unselected defaults to first box in reading order (甲 = index 3)
  assert.equal(pickSpatialNeighborBox(boxes, null, "ArrowRight", 0), 3);
  // Spatial navigation from 甲(3) -> right=乙(1), down=丙(0), left=null, up=null
  assert.equal(pickSpatialNeighborBox(boxes, 3, "ArrowRight", 0), 1);
  assert.equal(pickSpatialNeighborBox(boxes, 3, "ArrowDown", 0), 0);
  assert.equal(pickSpatialNeighborBox(boxes, 3, "ArrowLeft", 0), null);
  assert.equal(pickSpatialNeighborBox(boxes, 3, "ArrowUp", 0), null);
  // From 乙(1) -> left=甲(3), down=丁(2); from 丁(2) -> up=乙(1), left=丙(0)
  assert.equal(pickSpatialNeighborBox(boxes, 1, "ArrowLeft", 0), 3);
  assert.equal(pickSpatialNeighborBox(boxes, 1, "ArrowDown", 0), 2);
  assert.equal(pickSpatialNeighborBox(boxes, 2, "ArrowUp", 0), 1);
  assert.equal(pickSpatialNeighborBox(boxes, 2, "ArrowLeft", 0), 0);
});

test("quickFillLabels: 甲乙丙丁 / 图1-4 / (a)-(d) 预设生成正确", () => {
  assert.deepEqual(quickFillLabels("tiangan", 4), ["甲", "乙", "丙", "丁"]);
  assert.deepEqual(quickFillLabels("fig_num", 4), ["图1", "图2", "图3", "图4"]);
  assert.deepEqual(quickFillLabels("alpha", 4), ["(a)", "(b)", "(c)", "(d)"]);
});

test("cropShortcutAction: figures 模式全键盘映射、四边调大小与安全守卫", () => {
  const figCtx = {
    open: true,
    mode: "figures",
    saving: false,
    closing: false,
    otherDialog: false,
    menuOpen: false,
    editing: false,
    onControl: false,
    canvasFocused: true,
  };
  // Enter / / / F2 enter caption edit
  assert.equal(cropShortcutAction(keyEvent("/"), figCtx), "edit-caption");
  assert.equal(cropShortcutAction(keyEvent("F2"), figCtx), "edit-caption");
  assert.equal(cropShortcutAction(keyEvent("Enter"), figCtx), "edit-caption");
  assert.equal(cropShortcutAction(keyEvent("Enter", { repeat: true }), figCtx), null);
  // M opens slot menu (G stays free for option G inside slot menu)
  assert.equal(cropShortcutAction(keyEvent("m"), figCtx), "open-slot-menu");
  assert.equal(cropShortcutAction(keyEvent("M"), figCtx), "open-slot-menu");
  assert.equal(cropShortcutAction(keyEvent("g"), figCtx), null);
  // Bare arrows select spatially; Shift+arrows move; Ctrl+arrows resize right/bottom; Ctrl+Shift+arrows resize left/top
  assert.equal(cropShortcutAction(keyEvent("ArrowRight"), figCtx), "select-right");
  assert.equal(cropShortcutAction(keyEvent("ArrowUp"), figCtx), "select-up");
  assert.equal(cropShortcutAction(keyEvent("ArrowLeft", { shiftKey: true }), figCtx), "move-left");
  assert.equal(cropShortcutAction(keyEvent("ArrowDown", { shiftKey: true }), figCtx), "move-down");
  assert.equal(cropShortcutAction(keyEvent("ArrowRight", { ctrlKey: true }), figCtx), "resize-right-inc");
  assert.equal(cropShortcutAction(keyEvent("ArrowLeft", { ctrlKey: true }), figCtx), "resize-right-dec");
  assert.equal(cropShortcutAction(keyEvent("ArrowDown", { ctrlKey: true }), figCtx), "resize-bottom-inc");
  assert.equal(cropShortcutAction(keyEvent("ArrowUp", { ctrlKey: true }), figCtx), "resize-bottom-dec");
  assert.equal(cropShortcutAction(keyEvent("ArrowLeft", { ctrlKey: true, shiftKey: true }), figCtx), "resize-left-dec");
  assert.equal(cropShortcutAction(keyEvent("ArrowRight", { ctrlKey: true, shiftKey: true }), figCtx), "resize-left-inc");
  assert.equal(cropShortcutAction(keyEvent("ArrowUp", { ctrlKey: true, shiftKey: true }), figCtx), "resize-top-dec");
  assert.equal(cropShortcutAction(keyEvent("ArrowDown", { ctrlKey: true, shiftKey: true }), figCtx), "resize-top-inc");
  // Ctrl+Z / Ctrl+Shift+Z undo & redo in figures mode
  assert.equal(cropShortcutAction(keyEvent("z", { ctrlKey: true }), figCtx), "undo");
  assert.equal(cropShortcutAction(keyEvent("z", { ctrlKey: true, shiftKey: true }), figCtx), "redo");
  // IME / editing / menuOpen / otherDialog guards block all canvas shortcuts
  for (const blocked of [
    { ...figCtx, editing: true },
    { ...figCtx, menuOpen: true },
    { ...figCtx, otherDialog: true },
    { ...figCtx, onControl: true },
  ]) {
    assert.equal(cropShortcutAction(keyEvent("ArrowRight"), blocked), null);
    assert.equal(cropShortcutAction(keyEvent("/"), blocked), null);
    assert.equal(cropShortcutAction(keyEvent("m"), blocked), null);
  }
  assert.equal(cropShortcutAction(keyEvent("Enter", { isComposing: true }), figCtx), null);
  assert.equal(cropShortcutAction(keyEvent("Enter", { keyCode: 229 }), figCtx), null);

  // Regions mode keeps bare arrows for box movement (not select) while gaining Ctrl 4-edge resize!
  const regCtx = { ...figCtx, mode: "regions" };
  assert.equal(cropShortcutAction(keyEvent("ArrowRight"), regCtx), null);
  assert.equal(cropShortcutAction(keyEvent("ArrowRight", { ctrlKey: true }), regCtx), "resize-right-inc");
  assert.equal(cropShortcutAction(keyEvent("ArrowLeft", { ctrlKey: true, shiftKey: true }), regCtx), "resize-left-dec");
});

test("DOM 与源码接线守护: 紧凑上下文栏、画布实时小字徽章、Esc 不关弹窗与同行组联动移动", () => {
  const html = read("index.html");
  const css = read("styles.css");
  const app = read("app.js");

  assert.match(html, /id="pageFigureContext"/);
  assert.match(html, /id="pageFigureQuickFill"/);
  assert.match(html, /data-quick-fill="tiangan"/);
  assert.match(html, /data-quick-fill="fig_num"/);
  assert.match(html, /data-quick-fill="alpha"/);
  assert.match(css, /\.page-figure-caption-bar input\[type="text"\][^{]*\{[^}]*clamp\(92px/);
  assert.match(css, /\.edit-box\.figure \.box-caption-badge/);
  assert.match(app, /cancelFigureCaptionEdit/);
  assert.match(app, /enterFigureCaptionEdit/);
  assert.match(app, /syncBoxCaptionBadge/);
  assert.match(app, /ignored:\s*\[\.\.\.\(dialog\.ignoredCandidates/);
  assert.match(app, /已将同行组 \$\{moving\.length\} 张图一起移至新位置/);
});
