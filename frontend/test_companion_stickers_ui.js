"use strict";

// 白板侧伴学表情与贴纸壳层契约测试（内置 SVG 贴纸引擎与设置弹窗贴纸管理已迁入闭源侧车仓 tiyouju-companion）：
// Layer B：白板顶栏小橘子包含完整微表情 SVG 分层与动态 mood 驱动。
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const wbHtml = fs.readFileSync(path.join(__dirname, "whiteboard", "index.html"), "utf8");
const wbCss = fs.readFileSync(path.join(__dirname, "whiteboard", "whiteboard.css"), "utf8");
const wbJs = fs.readFileSync(path.join(__dirname, "whiteboard", "whiteboard.js"), "utf8");

assert.match(wbHtml, /\/whiteboard-stickers\.js/, "白板页应加载 whiteboard-stickers.js");
for (const cls of [
  "wb-buddy-eyes-happy",
  "wb-buddy-eyes-shock",
  "wb-buddy-shades",
  "wb-buddy-mouth-o",
  "wb-buddy-mouth-wave",
  "wb-buddy-sweat",
  "wb-buddy-confetti",
  "wb-buddy-heart",
]) {
  assert.ok(wbHtml.includes(cls), `顶栏小橘子应包含微表情层 ${cls}`);
}
assert.match(wbCss, /\[data-mood="cheer"\]/, "CSS 应支持 cheer 微表情");
assert.match(wbCss, /\[data-mood="shock"\]/, "CSS 应支持 shock 微表情");
assert.match(wbCss, /\[data-mood="smug"\]/, "CSS 应支持 smug 微表情");
assert.match(wbJs, /setTransientAvatarMood/, "whiteboard.js 应驱动动态微表情状态");
assert.match(wbJs, /isCompanionStickersEnabled/, "whiteboard.js 应通过总开关门控贴纸与收图逻辑");
assert.match(wbJs, /createStickerElement/, "whiteboard.js 保留贴纸渲染能力以便日后重开");
assert.match(wbHtml, /id="wbAskImageBtn"/, "白板聊天框应保留普通发图按钮");
assert.match(wbHtml, /id="wbAskAttachTeachBtn"[^>]*\bhidden\b/, "白板聊天框预览条默认应隐藏「收为表情包」开关");
assert.doesNotMatch(wbHtml, /placeholder="[^"]*表情包/, "白板聊天框默认占位提示不应提及表情包");
assert.match(wbJs, /user_image_data_url/, "whiteboard.js 应支持向伴学发送聊天图片");
assert.match(wbJs, /wb-learned-sticker-pill/, "whiteboard.js 保留学会表情包轻标签以便日后重开");

console.log("companion stickers host Layer B checks: OK");
