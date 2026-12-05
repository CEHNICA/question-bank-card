"use strict";
// OneNote 答题页里的「复制题目 ID」：不用切回题库，也能把 Q-xxxxxxxx 发给 AI Agent。
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { eagleSource, functionSource } = require("./test_eagle_source");

const html = eagleSource();
const backendDir = path.join(__dirname, "..", "backend", "core");
const onenote = fs.readFileSync(path.join(backendDir, "library_onenote.py"), "utf8");
const protocol = fs.readFileSync(path.join(backendDir, "tiyouju_protocol.py"), "utf8");

test("OneNote 页面里的复制题目 ID", async (t) => {
  await t.test("1. 页面 XML 带上短码与复制链接", () => {
    assert.match(onenote, /def copy_locator_url\(/);
    assert.match(onenote, /f"\{BACKLINK_SCHEME\}:\/\/copy\/\{publication\.pk\}"/);
    assert.match(onenote, /复制题目 ID/);
    assert.match(onenote, /library\.short_id_for\(publication\.pk\)/);
  });

  await t.test("2. 协议解析 copy 并直接写剪贴板", () => {
    assert.match(protocol, /host == "copy"/);
    assert.match(protocol, /"action": "copy_locator"/);
    assert.match(protocol, /def copy_text_to_clipboard\(/);
    assert.match(protocol, /copy_text_to_clipboard\(short_id\)/);
    assert.match(protocol, /"copied": copied/);
  });

  await t.test("3. 前端收到深链后提示复制，不跳题", () => {
    const consume = functionSource(html, "consumeDeepLinkOnce");
    assert.match(consume, /action === 'copy_locator'/);
    assert.match(consume, /handleProtocolCopyLocator/);
    const handler = functionSource(html, "handleProtocolCopyLocator");
    assert.match(handler, /已复制题目 ID/);
    assert.match(handler, /writeClipboardText/);
  });

  await t.test("4. 复制失败时把题目 ID 留在提示里", () => {
    const handler = functionSource(html, "handleProtocolCopyLocator");
    assert.match(handler, /复制失败，题目 ID 为/);
  });
});
