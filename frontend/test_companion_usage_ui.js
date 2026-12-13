"use strict";

// 伴学透明用量账单（插件设置弹窗内）契约与交互测试：
// 1. 不含任何价格换算或内部机密字段，仅展示结构化 Token 与对账出口；
// 2. 支持切换统计周期、展开调用明细、导出 CSV 链接同步、清空本地记录。
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const compSettingsJs = fs.readFileSync(path.join(__dirname, "companion-plugin-settings.js"), "utf8");

assert.match(compSettingsJs, /\/api\/whiteboards\/companion\/usage/, "插件设置应接入伴学用量接口");
assert.match(compSettingsJs, /\/api\/whiteboards\/companion\/usage\/export\.csv/, "插件设置应提供对账 CSV 导出入口");
assert.doesNotMatch(compSettingsJs, /prompt_text|raw_reasoning/, "用户侧用量面板绝不渲染提示词或思考链机密");

class FakeElement {
  constructor(tag = "div") {
    this.tagName = tag.toUpperCase();
    this.id = "";
    this.className = "";
    this.textContent = "";
    this.value = "";
    this.href = "";
    this.checked = false;
    this.disabled = false;
    this.hidden = false;
    this.open = false;
    this.type = "";
    this.dataset = {};
    this.attributes = {};
    this.children = [];
    this.listeners = new Map();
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
  findAll(predicate) {
    const out = [];
    const walk = (node) => {
      if (predicate(node)) out.push(node);
      for (const child of node.children || []) walk(child);
    };
    walk(this);
    return out;
  }
}

function makeSandbox() {
  const byId = new Map();
  const registerTree = (node) => {
    if (node?.id) byId.set(node.id, node);
    for (const child of node?.children || []) registerTree(child);
  };
  const host = new FakeElement("div");
  const origReplace = host.replaceChildren.bind(host);
  host.replaceChildren = (...items) => {
    byId.clear();
    origReplace(...items);
    for (const item of items) registerTree(item);
  };

  let usageState = {
    days: 7,
    today: { calls: 2, prompt_tokens: 3000, cached_tokens: 1500, completion_tokens: 500, reasoning_tokens: 200, total_tokens: 3500, image_count: 2, cache_hit_rate: 50.0, reasoning_share: 40.0, upstream_calls: 2, estimated_calls: 0 },
    all_time: { calls: 5, prompt_tokens: 9000, cached_tokens: 3600, completion_tokens: 1800, reasoning_tokens: 900, total_tokens: 10800, image_count: 5, cache_hit_rate: 40.0, reasoning_share: 50.0, upstream_calls: 4, estimated_calls: 1 },
    period: { calls: 3, prompt_tokens: 6000, cached_tokens: 2400, completion_tokens: 1200, reasoning_tokens: 600, total_tokens: 7200, image_count: 3, cache_hit_rate: 40.0, reasoning_share: 50.0, upstream_calls: 3, estimated_calls: 0 },
    by_kind: [{ kind: "check", label: "白板伴学", calls: 2, total_tokens: 4200 }, { kind: "prethink", label: "后台预思考", calls: 1, total_tokens: 3000 }],
    by_model: [{ key: "minimax/MiniMax-M3.1", model: "MiniMax-M3.1", calls: 3, total_tokens: 7200 }],
    recent_events: [
      {
        usage_id: "usg_demo_1",
        at: "2026-12-13T12:00:00+00:00",
        question_label: "第 3 题",
        kind: "check",
        brain: "fast",
        model: "MiniMax-M3",
        prompt_tokens: 2000,
        cached_tokens: 1000,
        completion_tokens: 120,
        reasoning_tokens: 0,
        total_tokens: 2120,
        usage_source: "upstream",
        billable: true,
      },
    ],
  };

  const calls = [];
  const windowObj = {
    confirm: () => true,
    dispatchEvent: () => {},
    showToast: () => {},
  };
  const sandbox = {
    window: windowObj,
    document: {
      createElement: (tag) => new FakeElement(tag),
      body: new FakeElement("body"),
    },
    CustomEvent: class CustomEvent {
      constructor(type, init = {}) {
        this.type = type;
        this.detail = init.detail;
      }
    },
    fetch: async (url, init = {}) => {
      const method = (init.method || "GET").toUpperCase();
      calls.push({ method, url });
      if (url === "/api/whiteboards/companion/settings") {
        return {
          ok: true,
          status: 200,
          text: async () =>
            JSON.stringify({
              ok: true,
              engine_installed: true,
              settings: { dual_mode: "dual", fast_mode: "auto", persona: "lively" },
              status: { ok: true, api_ready: true, monitor_enabled: false, fast_brain: { ready: true }, deep_brain: { ready: true } },
              engines: [],
              personas: [{ key: "lively", label: "活泼同桌" }],
              override_key: {},
              memory: { recording_paused: false, active_items: [], candidate_items: [], cold_items: [], stats: {} },
              stickers: { builtin_stickers: [], custom_stickers: [], emotions: [], persona_modes: {} },
              usage: usageState,
            }),
        };
      }
      if (url.startsWith("/api/whiteboards/companion/usage") && method === "GET") {
        const nextDays = url.includes("days=30") ? 30 : 7;
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({ ok: true, usage: { ...usageState, days: nextDays } }),
        };
      }
      if (url === "/api/whiteboards/companion/usage" && method === "DELETE") {
        usageState = {
          days: 7,
          today: { calls: 0, total_tokens: 0, prompt_tokens: 0, cached_tokens: 0, completion_tokens: 0, reasoning_tokens: 0, cache_hit_rate: 0, reasoning_share: 0, upstream_calls: 0, estimated_calls: 0 },
          all_time: { calls: 0, total_tokens: 0, prompt_tokens: 0, cached_tokens: 0, completion_tokens: 0, reasoning_tokens: 0, cache_hit_rate: 0, reasoning_share: 0, upstream_calls: 0, estimated_calls: 0 },
          period: { calls: 0, total_tokens: 0, prompt_tokens: 0, cached_tokens: 0, completion_tokens: 0, reasoning_tokens: 0, cache_hit_rate: 0, reasoning_share: 0, upstream_calls: 0, estimated_calls: 0 },
          by_kind: [],
          by_model: [],
          recent_events: [],
        };
        return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, usage: usageState }) };
      }
      throw new Error(`Unexpected fetch: ${method} ${url}`);
    },
    setTimeout,
    clearTimeout,
    AbortController,
    URLSearchParams,
    Date,
    Number,
    Math,
    JSON,
    console,
  };
  vm.createContext(sandbox);
  vm.runInContext(compSettingsJs, sandbox);
  return { sandbox, host, byId, calls };
}

(async () => {
  const { sandbox, host, byId, calls } = makeSandbox();
  sandbox.window.CompanionPluginSettings.mount(host);
  await new Promise((r) => setTimeout(r, 20));

  const panel = byId.get("companionUsagePanel");
  assert.ok(panel, "应渲染伴学用量账单卡片");
  assert.equal(calls.length, 1, "首次打开应随 settings 一次拉回，不发额外请求");

  const badge = byId.get("companionUsageSourceBadge");
  assert.match(badge.textContent, /上游实测 3 笔/, "应准确标出实测笔数");

  // 展开明细表
  const toggleBtn = byId.get("companionUsageToggleBtn");
  assert.ok(toggleBtn, "应有展开明细按钮");
  await toggleBtn.trigger("click");
  const tables = host.findAll((n) => n.tagName === "TABLE");
  assert.equal(tables.length, 1, "点击展开后应渲染调用明细表");
  const cellsText = tables[0].findAll((n) => n.tagName === "TD").map((n) => n.textContent).join(" ");
  assert.match(cellsText, /第 3 题/, "明细表应展示题目/白板名称");
  assert.match(cellsText, /MiniMax-M3/, "明细表应展示模型名");
  assert.match(cellsText, /实测/, "明细表应展示计费口径");

  // 切换近 30 天并核对导出链接同步
  const btn30 = host.findAll((n) => n.tagName === "BUTTON" && n.dataset.usageDays === "30")[0];
  assert.ok(btn30, "应有近 30 天切换按钮");
  await btn30.trigger("click");
  await new Promise((r) => setTimeout(r, 15));
  assert.ok(calls.some((c) => c.method === "GET" && c.url.includes("/api/whiteboards/companion/usage?days=30")));
  assert.equal(byId.get("companionUsageExportLink").href, "/api/whiteboards/companion/usage/export.csv?days=30");

  // 清空统计
  const clearBtn = byId.get("companionUsageClearBtn");
  await clearBtn.trigger("click");
  await new Promise((r) => setTimeout(r, 15));
  assert.ok(calls.some((c) => c.method === "DELETE" && c.url === "/api/whiteboards/companion/usage"));
  assert.equal(byId.get("companionUsageStatus").textContent, "已清空本地用量记录");

  console.log("test_companion_usage_ui.js passed");
})();
