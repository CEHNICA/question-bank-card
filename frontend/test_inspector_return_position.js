const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const root = __dirname;
const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");
const { eagleSource } = require("./test_eagle_source");

test("左上角「两侧栏」按钮回来：一次收/放左右两侧，收起后换成同一位置的展开入口", () => {
  const html = read("eagle/index.html");
  const css = read("eagle/workbench.css");
  const js = eagleSource();
  assert.ok(!/inspectorCollapsedRail/.test(html), "竖条已删除，不应再回到 index.html");
  assert.ok(!/eagle-inspector-rail/.test(css), "竖条样式应一并删除");
  assert.ok(
    /id="btnToggleLeftSidebar"[^>]*onclick="toggleBothSidebars\(\)"/.test(html),
    "「收起两侧栏」必须回来，并且双向开合"
  );
  assert.ok(!/id="btnToggleRightInspectorHead"/.test(html), "右栏头的收起箭头仍按用户要求保持删除");
  assert.ok(
    /id="btnReopenLeftSidebar"[\s\S]{0,200}onclick="toggleBothSidebars\(\)"/.test(html),
    "收起后出现的展开入口也用同一个开关"
  );
  const fn = js.match(/function toggleBothSidebars\(\)[\s\S]*?\n {4}\}/);
  assert.ok(fn, "toggleBothSidebars 应完整定义");
  assert.ok(/applyLeftSidebarCollapsed\(collapse\)/.test(fn[0]), "左栏跟着一起开合");
  assert.ok(/pane\.classList\.add\('collapsed'\)/.test(fn[0]), "要收起右栏");
  assert.ok(/pane\.classList\.remove\('force-open', 'collapsed'\)/.test(fn[0]), "宽屏右栏要放回来");
  assert.ok(
    /pane\.classList\.remove\('collapsed'\)[\s\S]{0,120}pane\.classList\.add\('force-open'\)/.test(fn[0]),
    "768–1100 这一档右栏要按浮层展开，否则展开后只剩 0 宽"
  );
  const utils = read("eagle/workbench-utils.js");
  const applyLeft = utils.match(/function applyLeftSidebarCollapsed\(collapsed\)[\s\S]*?\n {4}\}/);
  assert.ok(applyLeft, "applyLeftSidebarCollapsed 仍在");
  assert.ok(/btnToggleLeftSidebar/.test(applyLeft[0]), "收起时藏掉收起图标，只留一个同位置的展开图标");
});

test("右栏收起后仍有出口：偏好设置与 ] 快捷键", () => {
  const html = read("eagle/index.html");
  const js = read("eagle/workbench.js");
  assert.ok(
    /onclick="toggleRightInspector\(\)"/.test(html),
    "偏好设置里「◨ 显隐右栏」要还在，右栏收起后不吃没出口"
  );
  assert.ok(/e\.[a-z]+ === '\]'.*toggleRightInspector\(\)/s.test(js), "快捷键 ] 仍要能开合右栏");
});

test("从白板/画板返回时按题目定位，而不是只写 scrollTop", () => {
  const js = read("eagle/workbench.js");
  const snapshot = js.match(/function captureEagleViewSnapshot\(\)[\s\S]*?\n {4}\}/);
  assert.ok(snapshot, "应存在 captureEagleViewSnapshot");
  assert.ok(/cardOffset/.test(snapshot[0]), "快照要记下当前题卡片顶端偏移");
  const apply = js.match(/async function applyNavReturnView\(navView\)[\s\S]*?\n {4}\}/);
  assert.ok(apply, "应存在 applyNavReturnView");
  assert.ok(/eagleVirtualList\.scrollToQuestionId/.test(apply[0]), "恢复时要让虚拟列表按题目 id 滚过去");
  assert.ok(/cardOffset/.test(apply[0]), "恢复时要用快照里的题内偏移");
});
