"use strict";

// 题有据（TUG）反馈箱已从用户界面全部摘除的回归守卫。
// 保留 feedback.js / feedback.css 与后端数据接口仅作历史数据兼容，任何页面都不再加载入口。
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const read = (...parts) => fs.readFileSync(path.join(__dirname, ...parts), "utf8");

const pages = [
  ["index.html", read("index.html")],
  ["app.js", read("app.js")],
  ["eagle/index.html", read("eagle", "index.html")],
  ["eagle/workbench.js", read("eagle", "workbench.js")],
  ["eagle/workbench-utils.js", read("eagle", "workbench-utils.js")],
  ["library.html", read("library.html", )],
  ["whiteboard/index.html", read("whiteboard", "index.html")],
  ["whiteboard/whiteboard.js", read("whiteboard", "whiteboard.js")],
  ["shortcut-help.js", read("shortcut-help.js")],
];

for (const [name, src] of pages) {
  assert.doesNotMatch(src, /\/static\/feedback\.(js|css)/, `${name} 不再加载反馈箱脚本/样式`);
  assert.doesNotMatch(src, /TugFeedback/, `${name} 不再调用反馈箱模块`);
  assert.doesNotMatch(src, /data-feedback-trigger-slot/, `${name} 不再预留反馈截图挂载点`);
  assert.doesNotMatch(src, /data-settings-tab="settingsFeedback"|settingsFeedback:|settingsFeedback"/, `${name} 不再暴露反馈设置区`);
  assert.doesNotMatch(src, /eaglePrefPaneFeedback|eaglePrefFeedbackMount/, `${name} 不再暴露反馈偏好面板`);
  assert.doesNotMatch(src, /wbFeedbackSnapBtn|feedbackSnapBtn/, `${name} 不再包含白板反馈截图按钮`);
  assert.doesNotMatch(src, /反馈截图|反馈箱/, `${name} 不再出现反馈截图/反馈箱文案`);
}