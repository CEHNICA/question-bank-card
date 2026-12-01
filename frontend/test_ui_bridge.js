"use strict";
// 界面桥的纯函数与“每个页面都加载脚本”的护栏。
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const bridge = require("./ui-bridge.js");

function fake(tag, props = {}) {
  return {
    tagName: tag,
    type: props.type,
    multiple: Boolean(props.multiple),
    isContentEditable: Boolean(props.contentEditable),
    id: props.id || "",
    name: props.name || "",
    getAttribute(name) { return name in props ? props[name] : null; },
    hasAttribute(name) { return name in props; },
    closest() { return null; },
    matches() { return false; },
    ...props,
  };
}

assert.equal(bridge.normalizeText("  第 1 题\u200b\n  保存  "), "第 1 题 保存");
assert.equal(bridge.clip("abcdef", 4), "abc…");

assert.equal(bridge.roleFor(fake("BUTTON")), "button");
assert.equal(bridge.roleFor(fake("A", { href: "/library" })), "link");
assert.equal(bridge.roleFor(fake("A")), "");
assert.equal(bridge.roleFor(fake("INPUT", { type: "password" })), "textbox");
assert.equal(bridge.roleFor(fake("INPUT", { type: "search" })), "searchbox");
assert.equal(bridge.roleFor(fake("INPUT", { type: "checkbox" })), "checkbox");
assert.equal(bridge.roleFor(fake("INPUT", { type: "range" })), "slider");
assert.equal(bridge.roleFor(fake("SELECT", { multiple: true })), "listbox");
assert.equal(bridge.roleFor(fake("SELECT")), "combobox");
assert.equal(bridge.roleFor(fake("P")), "paragraph");
assert.equal(bridge.roleFor(fake("H2")), "heading");
assert.equal(bridge.roleFor(fake("DIALOG")), "dialog");
assert.equal(bridge.roleFor(fake("DIV", { role: "tab" })), "tab");

assert.equal(bridge.isSecretElement(fake("INPUT", { type: "password" }), "textbox"), true);
assert.equal(bridge.isSecretElement(fake("INPUT", { type: "text", "aria-label": "API 密钥" }), "textbox"), true);
assert.equal(bridge.isSecretElement(fake("BUTTON", { type: "button" }), "button"), false, "获取密钥按钮不是密钥字段");
assert.equal(bridge.isSecretElement({ ...fake("CODE"), matches: (selector) => selector.includes("credential-secret-text") }, ""), true);

assert.equal(bridge.isHumanOnlyName("通过"), true);
assert.equal(bridge.isHumanOnlyName("批量通过"), true);
assert.equal(bridge.isHumanOnlyName("获取密钥"), false);
assert.equal(bridge.isHumanOnlyName("关闭"), false);

// display:contents 的容器没有自己的盒子，但子按钮仍然在屏幕上（Eagle 窄屏工具栏）。
const originalComputedStyle = global.getComputedStyle;
global.getComputedStyle = () => ({ display: "contents" });
try {
  const contents = { isConnected: true, checkVisibility: () => true, getBoundingClientRect: () => ({ width: 0, height: 0 }) };
  assert.equal(bridge.isVisible(contents), true, "display:contents 不能被当成隐藏");
  const hidden = { isConnected: true, checkVisibility: () => false, getBoundingClientRect: () => ({ width: 10, height: 10 }) };
  assert.equal(bridge.isVisible(hidden), false, "checkVisibility 说隐藏就是隐藏");
} finally {
  global.getComputedStyle = originalComputedStyle;
}

for (const file of ["index.html", "library.html", "practice.html", "eagle/index.html"]) {
  const html = fs.readFileSync(path.join(__dirname, file), "utf8");
  assert.ok(
    html.includes('src="/ui-bridge.js"'),
    `${file} 必须加载 ui-bridge.js，否则这一页对 AI 是隐形的`,
  );
}

const source = fs.readFileSync(path.join(__dirname, "ui-bridge.js"), "utf8");
assert.ok(!/\beval\s*\(/.test(source), "界面桥不能执行任意脚本");
assert.ok(!/new\s+Function\s*\(/.test(source), "界面桥不能动态构造脚本");
assert.ok(!source.includes("XMLHttpRequest"), "当前页面只用 fetch；新增 XHR 时要同步补记录");
assert.ok(source.includes('data-qb-agent-ui'), "Agent 在场提示必须标记出来，不能混进界面快照");
assert.ok(source.includes("qb-agent-highlight"), "AI 看向某个控件时要有可见高亮");

console.log("UI bridge: helpers, page wiring, and no-eval guard: OK");
