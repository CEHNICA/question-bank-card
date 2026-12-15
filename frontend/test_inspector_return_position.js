const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const root = __dirname;
const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8");

test("属性栏收起后，窄栏是能点开的出口", () => {
  const html = read("eagle/index.html");
  const css = read("eagle/workbench.css");
  const rail = html.match(/<div id="inspectorCollapsedRail"[^>]*>/);
  assert.ok(rail, "index.html 里应保留 #inspectorCollapsedRail");
  const tag = rail[0];
  assert.ok(!/\shidden/.test(tag), "窄栏不能带 hidden 属性，否则收起后看不见");
  assert.ok(/onclick="toggleRightInspector\(\)"/.test(tag), "窄栏点击必须能展开属性栏");
  assert.ok(/role="button"/.test(tag), "窄栏要有按钮语义");
  assert.ok(/eagle-inspector-rail-label/.test(html), "窄栏要有「题目属性」文字提示");
  // 收起态必须把窄栏显示出来，并且给属性栏留出宽度（含 767 以下的 !important 覆盖）
  assert.ok(
    /#rightInspectorPane\.collapsed:not\(\.force-open\)\s*\{[^}]*width: 3rem/.test(css),
    "收起态应保留 3rem 窄栏宽度"
  );
  assert.ok(
    /#rightInspectorPane\.collapsed:not\(\.force-open\) \.eagle-inspector-rail\s*\{[^}]*display: flex/.test(css),
    "收起态应显示窄栏"
  );
  assert.ok(
    /@media \(max-width: 767px\)[\s\S]*\.collapsed:not\(\.force-open\)[\s\S]*width: 3rem !important/.test(css),
    "767 以下的 0 宽规则要允许收起态露窄栏"
  );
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
