"use strict";

// 中转站（其他兼容服务）接口地址：前端归一化 + 录题弹窗/设置页的填写入口契约测试
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const apiJs = fs.readFileSync(path.join(__dirname, "api-settings.js"), "utf8");
const intakeJs = fs.readFileSync(path.join(__dirname, "intake-agent.js"), "utf8");
const html = fs.readFileSync(path.join(__dirname, "index.html"), "utf8");

const sandbox = { window: {}, console, setTimeout, clearTimeout };
vm.runInNewContext(apiJs, sandbox);
const normalize = sandbox.window.APISettings._test.normalizeRelayBaseUrl;
assert.equal(typeof normalize, "function", "normalizeRelayBaseUrl is exported for tests");

assert.equal(normalize(""), "", "empty stays empty");
assert.equal(normalize("   "), "", "blank stays empty");
assert.equal(normalize("https://relay.example.com"), "https://relay.example.com/v1", "bare host gets /v1");
assert.equal(normalize("https://relay.example.com/"), "https://relay.example.com/v1", "trailing slash trimmed before /v1");
assert.equal(normalize("https://relay.example.com/v1/"), "https://relay.example.com/v1", "trailing slash trimmed");
assert.equal(
  normalize("https://relay.example.com/v1/chat/completions"),
  "https://relay.example.com/v1",
  "pasted /chat/completions is stripped",
);
assert.equal(normalize("https://relay.example.com/api/v1"), "https://relay.example.com/api/v1", "custom path kept");
assert.equal(normalize("http://127.0.0.1:3000"), "http://127.0.0.1:3000/v1", "local relay gets /v1");

assert.match(html, /id="intakeBaseUrlRow"[^>]*hidden/, "intake dialog has a hidden Base URL row");
assert.match(html, /id="intakeBaseUrl"/, "intake dialog has a Base URL input");
assert.match(intakeJs, /provider === "custom"|=== "custom"/, "intake dialog only shows Base URL for custom provider");
assert.match(apiJs, /intakeBaseUrlInput/, "settings page intake section exposes a Base URL input");
assert.match(apiJs, /base_url: isCustom && refs\.baseUrlInput/, "intake test request sends base_url for custom provider");
assert.match(apiJs, /api-relay-hint/, "answering custom provider explains relay address rules");
console.log("relay base url tests passed");