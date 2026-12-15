const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const root = __dirname;
const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");

test("两侧栏不再留竖条和收起图标，只保留「展开两侧栏」当出口", () => {
  const html = read("eagle/index.html");
  const css = read("eagle/workbench.css");
  const js = read("eagle/workbench.js");
  assert.ok(!/inspectorCollapsedRail/.test(html), "竖条已删除，不应再回到 index.html");
  assert.ok(!/eagle-inspector-rail/.test(css), "竖条样式应一并删除");
  assert.ok(!/id="btnToggleLeftSidebar"/.test(html), "顶栏「收起两侧栏」按钮已按用户要求删除");
  assert.ok(!/id="btnToggleRightInspectorHead"/.test(html), "右栏头的收起箭头已按用户要求删除");
  assert.ok(
    /id="btnReopenLeftSidebar"[\s\S]{0,200}onclick="expandBothSidebars\(\)"/.test(html),
    "「展开两侧栏」保留，收起后还能点回来"
  );
  assert.ok(!/function toggleBothSidebars/.test(js), "旧的二合一开关已删掉，避免和展开按钮语义打架");
  const fn = js.match(/function expandBothSidebars\(\)[\s\S]*?\n {4}\}/);
  assert.ok(fn, "expandBothSidebars 应完整定义");
  assert.ok(/applyLeftSidebarCollapsed\(false\)/.test(fn[0]), "左栏必须开");
  assert.ok(/pane\.classList\.remove\('force-open', 'collapsed'\)/.test(fn[0]), "宽屏右栏要放回来");
  assert.ok(
    /pane\.classList\.remove\('collapsed'\)[\s\S]{0,120}pane\.classList\.add\('force-open'\)/.test(fn[0]),
    "768–1100 这一档右栏要按浮层展开，否则展开后只剩 0 宽"
  );
  const utils = read("eagle/workbench-utils.js");
  assert.ok(
    /function applyLeftSidebarCollapsed\(collapsed\)/.test(utils),
    "applyLeftSidebarCollapsed 仍在"
  );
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
