"use strict";

// 白板侧伴学记忆隐形无感契约测试（伴学设置弹窗内的记忆管理卡片测试已随组件迁入闭源侧车仓 tiyouju-companion）：
// 白板侧栏必须保持完全隐形（不新增记忆按钮或气泡反馈按钮），仅在后台静默触发 dream。
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const wbHtml = fs.readFileSync(path.join(__dirname, "whiteboard", "index.html"), "utf8");
const wbJs = fs.readFileSync(path.join(__dirname, "whiteboard", "whiteboard.js"), "utf8");

assert.doesNotMatch(wbHtml, /伴学记忆|memoryDrawer|wbMemoryBtn/i, "白板 HTML 不应新增可见记忆按钮或抽屉");
assert.match(wbJs, /\/api\/whiteboards\/companion\/memory\/dream/, "whiteboard.js 应静默对接睡眠整合接口");
assert.match(wbJs, /triggerSilentDream\('wrap_up'/, "完题时静默触发睡眠整合");
assert.match(wbJs, /triggerSilentDream\('switch_board'/, "切题/切板时静默触发睡眠整合");
assert.match(wbJs, /triggerSilentDream\('idle'/, "空闲停顿 >=180s 时静默触发睡眠整合");

console.log("companion memory host invisibility checks: OK");
