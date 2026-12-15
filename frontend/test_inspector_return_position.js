const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const root = __dirname;
const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");

test("右侧属性栏不再留竖条，改由「收起/展开两侧栏」按钮统一开合", () => {
  const html = read("eagle/index.html");
  const css = read("eagle/workbench.css");
  const js = read("eagle/workbench.js");
  assert.ok(!/inspectorCollapsedRail/.test(html), "竖条已删除，不应再回到 index.html");
  assert.ok(!/eagle-inspector-rail/.test(css), "竖条样式应一并删除");
  assert.ok(
    /id="btnToggleLeftSidebar"[^>]*onclick="toggleBothSidebars\(\)"/.test(html),
    "「收起两侧栏」必须调用 toggleBothSidebars"
  );
  assert.ok(
    /id="btnReopenLeftSidebar"[\s\S]{0,200}onclick="toggleBothSidebars\(\)"/.test(html),
    "「展开两侧栏」也必须调用 toggleBothSidebars，再点就能两边回来"
  );
  assert.ok(/function toggleBothSidebars\(\)/.test(js), "应存在 toggleBothSidebars");
  const fn = js.match(/function toggleBothSidebars\(\)[\s\S]*?\n {4}\}/);
  assert.ok(fn, "toggleBothSidebars 应完整定义");
  assert.ok(/applyLeftSidebarCollapsed\(collapse\)/.test(fn[0]), "要开合左栏");
  assert.ok(/pane\.classList\.add\('collapsed'\)/.test(fn[0]), "要收起右栏");
  assert.ok(/pane\.classList\.remove\('force-open', 'collapsed'\)/.test(fn[0]), "再点时要把右栏放回来");
  const utils = read("eagle/workbench-utils.js");
  const applyLeft = utils.match(/function applyLeftSidebarCollapsed\(collapsed\)[\s\S]*?\n {4}\}/);
  assert.ok(applyLeft, "应存在 applyLeftSidebarCollapsed");
  assert.ok(/btnToggleLeftSidebar/.test(applyLeft[0]), "收起后要藏掉「收起两侧栏」，免得顶栏并排两个图标");
});

test("收起/展开按钮不再找不存在的 #btnToggleInspector", () => {
  const js = read("eagle/workbench.js");
  const utils = read("eagle/workbench-utils.js");
  assert.ok(/btnToggleRightInspectorHead/.test(js), "toggleRightInspector 要认得真正的按钮 id");
  assert.ok(/btnToggleRightInspectorHead/.test(utils), "syncInspectorToggleButton 要认得真正的按钮 id");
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
