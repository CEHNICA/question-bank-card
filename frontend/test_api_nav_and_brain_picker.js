"use strict";

// 快慢脑快捷选择 + 设置页 API 快捷定位与缺 Key 一键跳转契约测试
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const wbHtml = fs.readFileSync(path.join(__dirname, "whiteboard", "index.html"), "utf8");
const wbJs = fs.readFileSync(path.join(__dirname, "whiteboard", "whiteboard.js"), "utf8");
const apiJs = fs.readFileSync(path.join(__dirname, "api-settings.js"), "utf8");
const compSettingsJs = fs.readFileSync(path.join(__dirname, "companion-plugin-settings.js"), "utf8");
const appJs = fs.readFileSync(path.join(__dirname, "app.js"), "utf8");

// 1. 白板页顶部提供快脑 / 慢脑选择入口与弹层，并直达 API 密钥管理
assert.match(wbHtml, /id="wbBrainBtn"/, "whiteboard exposes fast/slow brain trigger button");
assert.match(wbHtml, /id="wbBrainPopover"/, "whiteboard exposes fast/slow brain popover");
assert.match(wbHtml, /id="wbBrainDualSeg"/, "whiteboard popover supports dual/fast_only/deep_only switch");
assert.match(wbHtml, /id="wbBrainFastModeSeg"/, "whiteboard popover supports fast brain auto/custom switch");
assert.match(wbHtml, /id="wbBrainFastSaveBtn"/, "whiteboard popover can apply custom fast brain");
assert.match(wbHtml, /id="wbBrainSlowTestBtn"/, "whiteboard popover can save & test slow brain");
assert.match(wbHtml, /href="\/settings#apiSettingsCredentialPanel"/, "whiteboard popover links straight to API key pool");
assert.match(wbJs, /function toggleBrainDrawer\(/, "whiteboard.js toggles brain drawer");
assert.match(wbJs, /function saveBrainFastCustom\(/, "whiteboard.js persists custom fast brain");
assert.match(wbJs, /function saveAndTestBrainSlow\(/, "whiteboard.js saves & tests slow brain");
assert.match(appJs, /apiSettingsCredentialPanel:\s*\{\s*id:\s*"apiSettingsCredentialPanel",\s*openDetailsKey:\s*"more-credentials"/, "app.js deep-links #apiSettingsCredentialPanel and expands details");
assert.match(appJs, /apiIntakeTitle:\s*\{\s*id:\s*"apiIntakeTitle"/, "app.js deep-links #apiIntakeTitle");

// 2. 设置页 API 配置：快捷定位栏、密钥池前移至记忆/贴纸之前、缺 Key 一键展开并聚焦、快脑立即应用
class FakeElement {
  constructor(tag = "div") {
    this.tagName = tag.toUpperCase();
    this.id = "";
    this.className = "";
    this.textContent = "";
    this.value = "";
    this.checked = false;
    this.disabled = false;
    this.hidden = false;
    this.open = false;
    this.readOnly = false;
    this.type = "";
    this.dataset = {};
    this.attributes = {};
    this.children = [];
    this.listeners = new Map();
    this.focused = false;
    this.scrolledWith = null;
  }
  append(...items) {
    for (const item of items) {
      if (item && typeof item === "object") {
        this.children.push(item);
        item.parentElement = this;
      }
    }
  }
  replaceChildren(...items) {
    this.children = [];
    this.append(...items);
  }
  addEventListener(name, fn) {
    const list = this.listeners.get(name) || [];
    list.push(fn);
    this.listeners.set(name, list);
  }
  async trigger(name, event = {}) {
    for (const fn of this.listeners.get(name) || []) {
      await fn(event);
    }
  }
  setAttribute(name, value) {
    this.attributes[name] = String(value);
  }
  querySelector(selector) {
    const tag = selector.toUpperCase();
    const walk = (node) => {
      for (const child of node.children || []) {
        if (child.tagName === tag) return child;
        const hit = walk(child);
        if (hit) return hit;
      }
      return null;
    };
    return walk(this);
  }
  querySelectorAll() {
    return [];
  }
  focus() {
    this.focused = true;
  }
  scrollIntoView(opts) {
    this.scrolledWith = opts;
  }
}

(async () => {
  const byId = new Map();
  const registerTree = (node) => {
    if (node?.id) byId.set(node.id, node);
    for (const child of node?.children || []) registerTree(child);
  };
  const host = new FakeElement("div");
  host.id = "settingsCredentialHost";
  const origReplace = host.replaceChildren.bind(host);
  host.replaceChildren = (...items) => {
    byId.clear();
    byId.set("settingsCredentialHost", host);
    origReplace(...items);
    for (const item of items) registerTree(item);
  };
  byId.set("settingsCredentialHost", host);

  const calls = [];
  const sampleApiConfig = {
    catalog: {
      services: [
        { key: "mineru", label: "MinerU", roles: ["cutting"], signup: "", note: "", supports_test: false },
        {
          key: "modelscope",
          label: "魔搭",
          engine: "modelscope_qwen",
          roles: ["reading", "answering"],
          recommended: true,
          reading_default_model: "Qwen/Qwen3.5-35B-A3B",
          reading_suggested_models: ["Qwen/Qwen3.5-35B-A3B"],
          answer_defaults: { model: "Qwen/Qwen3.5-35B-A3B", base_url: "https://api-inference.modelscope.cn/v1", supports_images: true, thinking: true },
          supports_test: true,
        },
        {
          key: "deepseek",
          label: "DeepSeek",
          roles: ["answering"],
          answer_defaults: { model: "deepseek-v4-pro", base_url: "https://api.deepseek.com", supports_images: false, thinking: true },
          supports_test: true,
        },
        {
          key: "gemini",
          label: "Google Gemini",
          roles: ["answering"],
          answer_defaults: { model: "gemini-2.5-flash", base_url: "https://generativelanguage.googleapis.com", supports_images: true, thinking: true },
          supports_test: true,
        },
      ],
      vision_order: ["modelscope"],
      answer_order: ["deepseek", "modelscope", "gemini"],
    },
    max_accounts: 8,
    credentials: {
      mineru: { configured: true, count: 1 },
      modelscope: { configured: true, count: 1 },
      deepseek: { configured: true, count: 1 },
      gemini: { configured: false, count: 0 },
    },
    reading: { primary: "modelscope_qwen", models: { modelscope: "Qwen/Qwen3.5-35B-A3B" }, plans: { minimax: "auto" }, readiness: { ready: true } },
    answering: { mode: "api", provider: "deepseek", features: { ai_answer: false, knowledge_tags: false }, on_intake: { answer: false }, backlog: { missing_answer: 0 } },
    companion: {
      settings: { dual_mode: "dual", fast_mode: "auto", fast_provider: "", fast_model: "", persona: "lively" },
      status: { fast_brain: { ready: true, provider: "modelscope", provider_label: "魔搭", model: "Qwen/Qwen3.5-35B-A3B", mode_label: "自动极速" } },
      engines: [
        { provider: "modelscope", label: "魔搭", configured: true, models: ["Qwen/Qwen3.5-35B-A3B"] },
        { provider: "gemini", label: "Google Gemini", configured: false, models: ["gemini-2.5-flash", "gemini-2.5-pro"] },
      ],
      personas: [{ key: "lively", label: "活泼同桌" }],
      memory: { recording_paused: false, active_items: [], candidate_items: [], cold_items: [], pending_count: 0, stats: {} },
      stickers: { enabled: false, persona_modes: { lively: "off" }, emotions: [{ key: "cheer", label: "加油" }], custom_stickers: [] },
    },
  };
  const sampleIntakeConfig = {
    config: { provider: "gemini", model: "gemini-2.5-pro", key_configured: false, ready: false },
    engines: [
      { provider: "gemini", label: "Google Gemini", available: false, default_model: "gemini-2.5-pro", models: ["gemini-2.5-pro", "gemini-2.5-flash"] },
      { provider: "modelscope", label: "魔搭", available: true, default_model: "Qwen/Qwen3.5-35B-A3B", models: ["Qwen/Qwen3.5-35B-A3B"] },
    ],
    models: { gemini: ["gemini-2.5-pro", "gemini-2.5-flash"], modelscope: ["Qwen/Qwen3.5-35B-A3B"] },
  };

  const sandbox = {
    window: {
      location: { pathname: "/settings", hash: "" },
      setTimeout,
      clearTimeout,
      addEventListener() {},
    },
    document: {
      readyState: "complete",
      hidden: false,
      activeElement: null,
      createElement: (tag) => new FakeElement(tag),
      getElementById: (id) => byId.get(id) || null,
      addEventListener() {},
      dispatchEvent() {},
    },
    HTMLElement: FakeElement,
    AbortController,
    CustomEvent: class { constructor(type, init) { this.type = type; this.detail = init?.detail; } },
    setTimeout,
    clearTimeout,
    fetch: async (url, options = {}) => {
      calls.push({ url, method: options.method || "GET", body: options.body ? JSON.parse(options.body) : null });
      if (url === "/api/settings/api-config") {
        return { ok: true, status: 200, text: async () => JSON.stringify(sampleApiConfig) };
      }
      if (url === "/api/intake-agent/config") {
        return { ok: true, status: 200, text: async () => JSON.stringify(sampleIntakeConfig) };
      }
      if (url === "/api/whiteboards/companion/settings" && (options.method || "GET") === "GET") {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ ok: true, ...sampleApiConfig.companion }),
        };
      }
      if (url === "/api/whiteboards/companion/settings" && options.method === "PUT") {
        const body = JSON.parse(options.body || "{}");
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            ok: true,
            settings: { ...sampleApiConfig.companion.settings, ...body },
            status: { fast_brain: { ready: true, provider: body.fast_provider, model: body.fast_model } },
          }),
        };
      }
      throw new Error(`unexpected fetch: ${url}`);
    },
  };
  vm.runInNewContext(apiJs, sandbox);

  await sandbox.window.APISettings.mount(host, { mode: "inline" });
  // Wait a microtask tick for async loadIntakeConfig()
  await new Promise((r) => setTimeout(r, 20));

  // Quick nav bar rendered cleanly without companion panels in core API settings
  const quickNav = byId.get("apiSettingsQuickNav");
  assert.ok(quickNav, "quick jump nav bar is rendered");
  assert.ok(quickNav.children.length >= 4, "quick jump nav has jumps for cutting, reading/answering, reasoning, credentials");

  const credPanel = byId.get("apiSettingsCredentialPanel");
  assert.ok(credPanel, "core credentials panel is rendered");
  assert.equal(byId.get("apiCompanionMemoryPanel"), undefined, "companion memory moved out of core api-settings");
  assert.equal(byId.get("apiCompanionStickerPanel"), undefined, "companion stickers moved out of core api-settings");

  // Slow brain missing key -> jump button visible & opens more-credentials + focuses #apiKeyInput-gemini
  const jumpBtn = byId.get("intakeJumpKeyBtn");
  assert.ok(jumpBtn && !jumpBtn.hidden, "slow brain missing-key jump button is visible");
  assert.match(jumpBtn.textContent, /Google Gemini/, "jump button names the missing provider");
  const moreDetails = credPanel.querySelector("details");
  assert.equal(moreDetails.open, false, "more-credentials details starts collapsed");
  await jumpBtn.trigger("click");
  assert.equal(moreDetails.open, true, "clicking jump button expands more-credentials details");
  assert.equal(byId.get("apiKeyInput-gemini").focused, true, "clicking jump button focuses target provider key input");

  // Companion plugin settings hosts fast-brain, persona, optional override key, memory & stickers
  sandbox.window.dispatchEvent = () => {};
  vm.runInNewContext(compSettingsJs, sandbox);
  sandbox.window.CompanionPluginSettings.mount(host);
  await new Promise((r) => setTimeout(r, 20));
  assert.ok(byId.get("companionPluginBrainPanel"), "companion plugin settings renders brain/persona card");
  assert.ok(byId.get("companionOverrideKeyPanel"), "companion plugin settings renders optional override key card");
  assert.ok(byId.get("apiCompanionMemoryPanel"), "companion plugin settings renders memory card");
  assert.equal(byId.get("apiCompanionStickerPanel"), undefined, "companion plugin settings hides sticker card when stickers are disabled");

  const applyFastBtn = byId.get("apiFastApplyBtn");
  assert.ok(applyFastBtn && !applyFastBtn.disabled, "companion plugin settings provides save button");
  await applyFastBtn.trigger("click");
  await new Promise((r) => setTimeout(r, 20));
  const putCall = calls.find((c) => c.url === "/api/whiteboards/companion/settings" && c.method === "PUT");
  assert.ok(putCall, "saving companion settings sends PUT /api/whiteboards/companion/settings");
  assert.match(byId.get("apiFastStatus")?.textContent || "", /已保存/, "companion plugin settings shows confirmation status");

  console.log("API nav & dual-brain picker checks: OK");
})();
