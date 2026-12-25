"use strict";

// 题有据（TUG）反馈箱入口收敛回归守卫：
// 反馈箱只允许出现在独立的 设置→反馈 面板里；题库、录入、Eagle、白板、右键菜单和快捷键说明都不再出现反馈入口。
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const read = (...parts) => fs.readFileSync(path.join(__dirname, ...parts), "utf8");

const indexHtml = read("index.html");
const appJs = read("app.js");
const apiRedesignCss = read("api-redesign.css");
const feedbackJs = read("feedback.js");
const feedbackCss = read("feedback.css");

// 1. 设置页保留唯一的「反馈」标签与挂载容器（/settings 与录入页共享 index.html）
assert.match(indexHtml, /data-settings-tab="settingsFeedback"/, "设置页保留唯一的反馈标签");
assert.match(indexHtml, /id="settingsFeedback"/, "设置页保留反馈页面容器");
assert.match(indexHtml, /id="feedbackSettingsMount"/, "设置页保留反馈面板挂载点");
assert.match(indexHtml, /\/static\/feedback\.css/, "设置页加载反馈样式");
assert.match(indexHtml, /\/static\/feedback\.js/, "设置页加载反馈脚本");
assert.match(appJs, /settingsFeedback:\s*"feedback"/, "app.js 保留 #feedback 设置路由");
assert.match(appJs, /window\.TugFeedback\?\.mount\?\.\(\$\("feedbackSettingsMount"\)\)/, "app.js 仅在反馈标签内挂载反馈面板");
assert.match(apiRedesignCss, /data-settings-tab="settingsFeedback"\]::before/, "设置页反馈标签保留矢量图标");

// 2. 业务页面不再加载脚本、不再预留触发器、不再有菜单/快捷键/右键入口
const businessPages = [
  ["index.html", indexHtml],
  ["app.js", appJs],
  ["eagle/index.html", read("eagle", "index.html")],
  ["eagle/workbench.js", read("eagle", "workbench.js")],
  ["eagle/workbench-utils.js", read("eagle", "workbench-utils.js")],
  ["library.html", read("library.html")],
  ["whiteboard/index.html", read("whiteboard", "index.html")],
  ["whiteboard/whiteboard.js", read("whiteboard", "whiteboard.js")],
  ["shortcut-help.js", read("shortcut-help.js")],
];

for (const [name, src] of businessPages) {
  assert.doesNotMatch(src, /data-feedback-trigger-slot/, `${name} 不再预留反馈截图挂载点`);
  assert.doesNotMatch(src, /eaglePrefPaneFeedback|eaglePrefFeedbackMount/, `${name} 不再暴露反馈偏好面板`);
  assert.doesNotMatch(src, /wbFeedbackSnapBtn|feedbackSnapBtn/, `${name} 不再包含白板反馈截图按钮`);
  assert.doesNotMatch(src, /反馈截图|反馈箱/, `${name} 不再出现反馈截图/反馈箱入口文案`);
  if (name !== "index.html" && name !== "app.js") {
    assert.doesNotMatch(src, /\/static\/feedback\.(js|css)/, `${name} 不再加载反馈脚本/样式`);
    assert.doesNotMatch(src, /TugFeedback/, `${name} 不再调用反馈模块`);
  }
}

// 3. feedback.js 自身也只允许在 /settings 初始化；业务页共享加载时立即返回，不挂悬浮小相机、不装快捷键
assert.match(feedbackJs, /if \(String\(root\.location\?\.pathname \|\| ""\) !== "\/settings"\) return;/, "非设置页不初始化反馈箱");
assert.doesNotMatch(feedbackJs, /doc\.body\.appendChild\(dock\)/, "不再创建任何悬浮小相机 dock");
assert.match(feedbackJs, /if \(!hasVisibleMount\(\)\) return;/, "快捷截图键只在反馈设置面板可见时生效");
assert.match(feedbackJs, /截取当前设置页/, "设置页反馈面板提供仅截当前设置页的按钮");
assert.match(feedbackJs, /仅设置页内生效/, "反馈面板说明快捷截图只限设置页");
assert.doesNotMatch(feedbackJs, /在界面显示快捷截图小按钮|显示低调小相机图标/, "反馈面板不再提供让相机显示到业务页面的开关");
assert.match(feedbackCss, /tug-fb-card/, "反馈样式保留供设置页使用");

// 4. #136：反馈浮层/标注弹窗层级永远高于 Eagle 弹窗；Esc capture 防穿透；图片加载前禁用交互；blur 兜底；说明防抖保存 + 画框批注输入框
assert.match(feedbackCss, /\.tug-fb-toast\s*\{[\s\S]*?z-index:\s*20010;/);
assert.match(feedbackCss, /\.tug-fb-reminder\s*\{[\s\S]*?z-index:\s*20020;/);
assert.match(feedbackCss, /\.tug-fb-modal-backdrop\s*\{[\s\S]*?z-index:\s*20050;/);
assert.match(feedbackCss, /\.tug-fb-flash\s*\{[\s\S]*?z-index:\s*20090;/);
assert.match(feedbackCss, /\.tug-fb-box-note\b/);
assert.match(feedbackJs, /doc\.addEventListener\("keydown", onEsc, true\)/);
assert.match(feedbackJs, /ev\.stopPropagation\(\)/);
assert.match(feedbackJs, /root\.addEventListener\("blur", finishStroke\)/);
assert.match(feedbackJs, /openRectNotePopover\(/);
assert.match(feedbackJs, /scheduleCaptionSave\(/);
assert.match(feedbackJs, /await flushPendingCaptionSaves\(\)/);