"use strict";

// 题有据（TUG）反馈箱、无干扰快捷键与全站设置入口契约测试。
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const feedback = require("./feedback.js");

// 1. 快捷键匹配与防干扰守卫（组合键匹配、IME 组字屏蔽、长按屏蔽、非冲突拦截）
assert.equal(
  feedback.matchShortcutEvent({ altKey: true, shiftKey: true, ctrlKey: false, metaKey: false, code: "KeyF", key: "F" }, "Alt+Shift+F"),
  true,
  "default Alt+Shift+F should match KeyF",
);
assert.equal(
  feedback.matchShortcutEvent({ altKey: true, shiftKey: true, ctrlKey: false, metaKey: false, code: "KeyF", key: "ƒ" }, "Alt+Shift+F"),
  true,
  "KeyF should match even when Alt+Shift alters event.key",
);
assert.equal(
  feedback.matchShortcutEvent({ altKey: true, shiftKey: true, ctrlKey: false, metaKey: false, code: "KeyF", isComposing: true }, "Alt+Shift+F"),
  false,
  "IME composition must never trigger feedback capture",
);
assert.equal(
  feedback.matchShortcutEvent({ altKey: true, shiftKey: true, ctrlKey: false, metaKey: false, code: "KeyF", keyCode: 229 }, "Alt+Shift+F"),
  false,
  "IME keyCode 229 must never trigger feedback capture",
);
assert.equal(
  feedback.matchShortcutEvent({ altKey: true, shiftKey: true, ctrlKey: false, metaKey: false, code: "KeyF", repeat: true }, "Alt+Shift+F"),
  false,
  "key repeat must not spam screenshots",
);
assert.equal(
  feedback.matchShortcutEvent({ altKey: false, shiftKey: false, ctrlKey: false, metaKey: false, code: "F9", key: "F9" }, "F9"),
  true,
  "F9 function key shortcut should match",
);

// 2. 自定义录制器拦截单键与高冲突系统/常用键
assert.equal(feedback.formatShortcutFromEvent({ ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, code: "KeyF", key: "f" }).ok, false);
assert.equal(feedback.formatShortcutFromEvent({ ctrlKey: true, altKey: false, shiftKey: false, metaKey: false, code: "KeyS", key: "s" }).ok, false);
assert.equal(feedback.formatShortcutFromEvent({ ctrlKey: true, altKey: false, shiftKey: false, metaKey: false, code: "KeyC", key: "c" }).ok, false);
assert.equal(feedback.formatShortcutFromEvent({ ctrlKey: false, altKey: false, shiftKey: false, metaKey: true, code: "KeyF", key: "f" }).ok, false);
assert.deepEqual(
  feedback.formatShortcutFromEvent({ ctrlKey: true, altKey: true, shiftKey: false, metaKey: false, code: "KeyB", key: "b" }),
  { ok: true, shortcut: "Ctrl+Alt+B" },
);

// 3. 页面 wiring 检查：设置页、Eagle 偏好弹窗、旧题库、白板均接入反馈模块
const indexHtml = fs.readFileSync(path.join(__dirname, "index.html"), "utf8");
const appJs = fs.readFileSync(path.join(__dirname, "app.js"), "utf8");
const eagleHtml = fs.readFileSync(path.join(__dirname, "eagle", "index.html"), "utf8");
const eagleJs = fs.readFileSync(path.join(__dirname, "eagle", "workbench.js"), "utf8");
const libraryHtml = fs.readFileSync(path.join(__dirname, "library.html"), "utf8");
const wbHtml = fs.readFileSync(path.join(__dirname, "whiteboard", "index.html"), "utf8");
const feedbackJs = fs.readFileSync(path.join(__dirname, "feedback.js"), "utf8");

assert.match(indexHtml, /data-settings-tab="settingsFeedback"/, "/settings must expose dedicated 反馈 tab");
assert.match(indexHtml, /id="feedbackSettingsMount"/, "/settings must have feedback mount container");
assert.match(indexHtml, /data-feedback-trigger-slot="review"/, "review page must include subtle capture trigger slot");
assert.match(indexHtml, /\/static\/feedback\.js/, "/settings and review page must load feedback.js");
assert.match(appJs, /settingsFeedback:\s*"feedback"/, "app.js must map #feedback hash to settingsFeedback");
assert.match(appJs, /window\.TugFeedback\?\.mount/, "app.js must mount feedback panel");

assert.match(eagleHtml, /data-pref-tab="feedback"/, "Eagle preferences modal must expose 反馈箱 tab");
assert.match(eagleHtml, /id="eaglePrefFeedbackMount"/, "Eagle preferences modal must have feedback mount container");
assert.match(eagleHtml, /data-feedback-trigger-slot="eagle"/, "Eagle toolbar must include capture trigger slot");
assert.match(eagleHtml, /\/static\/feedback\.js/, "Eagle workbench must load feedback.js");
assert.match(eagleJs, /eaglePrefFeedbackMount/, "workbench.js must mount feedback pane");

assert.match(libraryHtml, /\/static\/feedback\.js/, "library.html must load feedback.js");
assert.match(wbHtml, /\/static\/feedback\.js/, "whiteboard must load feedback.js");

// 4. 关键交互文案与标注能力检查
assert.match(feedbackJs, /已送入反馈箱/, "capture toast must say 已送入反馈箱");
assert.match(feedbackJs, /去反馈箱编辑/, "reminder bar must offer 去反馈箱编辑");
assert.match(feedbackJs, /发送给作者/, "feedback box must offer 发送给作者");
assert.match(feedbackJs, /导出反馈包/, "feedback box must offer 导出反馈包 for sending to others");
assert.match(feedbackJs, /马赛克打码/, "annotator must offer mosaic tool for privacy");

// 5. Issue #88：默认隐藏快捷截图小按钮，白板绝不挂右下角悬浮小相机，截图期隐藏角标，保留菜单与快捷键入口
assert.equal(feedback.DEFAULT_PREFS.button_visible, false, "button_visible must default to false");
assert.equal(feedback.DEFAULT_PREFS.shortcut_enabled, true, "shortcut must remain enabled by default");
assert.match(feedbackJs, /isWhiteboardPage\s*=\s*\/\^\\\/whiteboard/, "whiteboard must never mount floating corner dock");
const feedbackCss = fs.readFileSync(path.join(__dirname, "feedback.css"), "utf8");
assert.match(feedbackCss, /body\.tug-fb-capturing-clean\s+\.tug-fb-corner-dock/, "capturing-clean must hide corner dock");
assert.match(wbHtml, /id="wbFeedbackSnapBtn"/, "whiteboard more menu must provide reachable feedback capture entry");
assert.match(eagleJs, /TugFeedback\?\.captureNow/, "Eagle context menu must provide reachable feedback capture entry");
const shortcutHelpJs = fs.readFileSync(path.join(__dirname, "shortcut-help.js"), "utf8");
assert.match(shortcutHelpJs, /默认不显示小相机/, "shortcut help copy must reflect default-hidden button");

console.log("test_feedback.js passed");
