"use strict";

// 白板伴学记忆 Harness 前端契约测试：
// 1. 白板侧栏必须保持完全隐形（不新增记忆按钮或气泡反馈按钮），仅在后台静默触发 dream；
// 2. 设置页「伴学记忆」卡片渲染与开关/新增硬规则/置顶/删除/整理/清空交互完整。
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const wbHtml = fs.readFileSync(path.join(__dirname, "whiteboard", "index.html"), "utf8");
const wbJs = fs.readFileSync(path.join(__dirname, "whiteboard", "whiteboard.js"), "utf8");
const compSettingsJs = fs.readFileSync(path.join(__dirname, "companion-plugin-settings.js"), "utf8");

// 1. 白板界面保持零新增记忆按钮（完全隐形无感）
assert.doesNotMatch(wbHtml, /伴学记忆|memoryDrawer|wbMemoryBtn/i, "白板 HTML 不应新增可见记忆按钮或抽屉");
assert.match(wbJs, /\/api\/whiteboards\/companion\/memory\/dream/, "whiteboard.js 应静默对接睡眠整合接口");
assert.match(wbJs, /triggerSilentDream\('wrap_up'/, "完题时静默触发睡眠整合");
assert.match(wbJs, /triggerSilentDream\('switch_board'/, "切题/切板时静默触发睡眠整合");
assert.match(wbJs, /triggerSilentDream\('idle'/, "空闲停顿 >=180s 时静默触发睡眠整合");

// 2. 设置页伴学记忆卡片完整交互测试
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
  focus() {}
}

function makeSettingsSandbox() {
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

  let memoryState = {
    recording_paused: false,
    active_items: [
      {
        id: "mem_001",
        kind: "preference",
        kind_label: "引导偏好",
        text: "只确认我刚写的式子，别代写后面的",
        source: "explicit",
        status: "active",
        pinned: false,
        score: 82.0,
        mentions: 2,
        helpful_count: 2,
        harmful_count: 0,
        board_count: 2,
      },
      {
        id: "mem_strat_1",
        kind: "strategy",
        kind_label: "伴学自省规则",
        text: "对方受挫时只拆第一步，不直接端出最终得数",
        source: "inferred",
        status: "active",
        pinned: false,
        score: 72.0,
        mentions: 2,
        helpful_count: 1,
        harmful_count: 0,
        board_count: 2,
      },
    ],
    candidate_items: [
      {
        id: "mem_cand_1",
        kind: "habit",
        kind_label: "做题习惯与薄弱点",
        text: "移项偶尔漏变号",
        source: "inferred",
        status: "candidate",
        pinned: false,
        score: 42.0,
        mentions: 1,
        board_count: 1,
      },
    ],
    cold_items: [],
    active_count: 2,
    candidate_count: 1,
    cold_count: 0,
    pending_count: 1,
    hot_block: "- 偏好：只确认我刚写的式子，别代写后面的",
    stats: { last_dream_summary: "" },
  };

  const calls = [];
  const samplePayload = () => ({
    catalog: {
      services: [
        { key: "mineru", label: "MinerU", roles: ["cutting"], supports_test: false },
        {
          key: "modelscope",
          label: "魔搭",
          engine: "modelscope_qwen",
          roles: ["reading", "answering"],
          recommended: true,
          reading_default_model: "Qwen/Qwen3.5-35B-A3B",
          reading_suggested_models: [],
          answer_defaults: { model: "Qwen/Qwen3.5-35B-A3B", base_url: "https://example.invalid", supports_images: true, thinking: true },
          supports_test: true,
        },
      ],
      vision_order: ["modelscope"],
      answer_order: ["modelscope"],
    },
    max_accounts: 8,
    credentials: { mineru: { configured: false, count: 0 }, modelscope: { configured: true, count: 1 } },
    reading: { primary: "modelscope_qwen", models: { modelscope: "Qwen/Qwen3.5-35B-A3B" }, plans: {}, readiness: { ready: true } },
    answering: { mode: "api", provider: "modelscope", features: { ai_answer: false, knowledge_tags: false }, on_intake: { answer: false } },
    companion: {
      settings: { dual_mode: "dual", fast_mode: "auto", fast_provider: "", fast_model: "", persona: "gentle", custom_persona_name: "", custom_persona_prompt: "" },
      status: { api_ready: true, fast_brain: { ready: true, model: "MiniMax-M3", mode_label: "自动快脑" } },
      engines: [{ provider: "modelscope", label: "魔搭", configured: true, models: ["Qwen/Qwen3.5-35B-A3B"] }],
      personas: [{ key: "gentle", label: "温柔学姐" }],
      memory: memoryState,
    },
  });

  const document = {
    readyState: "complete",
    hidden: false,
    activeElement: null,
    createElement: (tag) => new FakeElement(tag),
    getElementById: (id) => byId.get(id) || null,
    addEventListener() {},
    dispatchEvent() {},
  };
  const windowObj = {
    location: { pathname: "/settings", hash: "" },
    confirm: () => true,
    setTimeout,
    clearTimeout,
    addEventListener() {},
  };
  const sandbox = {
    window: windowObj,
    document,
    HTMLElement: FakeElement,
    AbortController,
    CustomEvent: class { constructor(type, init) { this.type = type; this.detail = init?.detail; } },
    setTimeout,
    clearTimeout,
    fetch: async (url, opts = {}) => {
      const method = (opts.method || "GET").toUpperCase();
      const body = opts.body ? JSON.parse(opts.body) : null;
      calls.push({ url, method, body });
      if (url === "/api/whiteboards/companion/settings" && method === "GET") {
        return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, ...samplePayload().companion }) };
      }
      if (url === "/api/settings/api-config") {
        return { ok: true, status: 200, text: async () => JSON.stringify(samplePayload()) };
      }
      if (url === "/api/settings/intake-agent") {
        return { ok: true, status: 200, text: async () => JSON.stringify({ config: { provider: "modelscope", model: "Qwen/Qwen3.5-35B-A3B", ready: true }, engines: [], models: {} }) };
      }
      if (url === "/api/whiteboards/companion/memory" && method === "PUT") {
        memoryState = { ...memoryState, recording_paused: Boolean(body.recording_paused) };
        return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, memory: memoryState }) };
      }
      if (url === "/api/whiteboards/companion/memory" && method === "POST") {
        const added = {
          id: "mem_manual_1",
          kind: body.kind,
          kind_label: "引导偏好",
          text: body.text,
          source: "manual",
          status: "active",
          pinned: true,
          score: 100.0,
          mentions: 1,
          board_count: 0,
        };
        memoryState = {
          ...memoryState,
          active_items: [added, ...memoryState.active_items],
          active_count: memoryState.active_items.length + 1,
        };
        return { ok: true, status: 201, text: async () => JSON.stringify({ ok: true, item: added, memory: memoryState }) };
      }
      if (url === "/api/whiteboards/companion/memory/dream" && method === "POST") {
        memoryState = { ...memoryState, pending_count: 0, stats: { last_dream_summary: "整理完成：已合并 1 条" } };
        return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, summary: "整理完成：已合并 1 条", memory: memoryState }) };
      }
      if (url === "/api/whiteboards/companion/memory" && method === "DELETE") {
        memoryState = {
          ...memoryState,
          active_items: [],
          candidate_items: [],
          cold_items: [],
          active_count: 0,
          candidate_count: 0,
          cold_count: 0,
          pending_count: 0,
        };
        return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, memory: memoryState }) };
      }
      return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, memory: memoryState }) };
    },
  };
  vm.runInNewContext(compSettingsJs, sandbox);
  return { windowObj, byId, calls };
}

(async () => {
  const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
  const { windowObj, byId, calls } = makeSettingsSandbox();
  windowObj.confirm = () => true;
  windowObj.CompanionPluginSettings.mount(byId.get("settingsCredentialHost"));
  await flush();

  assert.ok(byId.get("apiCompanionMemoryPanel"), "伴学插件设置页应渲染伴学记忆卡片");
  assert.equal(byId.get("apiCompanionMemoryBadge").textContent, "已记住 2 条");
  const kindSelect = byId.get("apiMemoryAddKind");
  assert.ok(kindSelect.children.some((opt) => opt.value === "strategy"), "记忆类别下拉框应包含伴学自省规则（strategy）");

  // 1. 切换暂停记录开关
  const recSwitch = byId.get("apiCompanionMemoryRecordSwitch");
  assert.equal(recSwitch.checked, true);
  recSwitch.checked = false;
  await recSwitch.trigger("change");
  await flush();
  assert.ok(calls.some((c) => c.url === "/api/whiteboards/companion/memory" && c.method === "PUT" && c.body.recording_paused === true));
  assert.equal(byId.get("apiCompanionMemoryBadge").textContent, "已暂停记录");

  // 2. 手动添加置顶硬规则
  const textInput = byId.get("apiMemoryAddText");
  textInput.value = "先让我自己写完再验算";
  await textInput.trigger("input");
  await byId.get("apiMemoryAddBtn").trigger("click");
  await flush();
  assert.ok(calls.some((c) => c.url === "/api/whiteboards/companion/memory" && c.method === "POST" && c.body.pinned === true));

  // 3. 手动点击立即整理（autoDream）
  await byId.get("apiMemoryDreamBtn").trigger("click");
  await flush();
  assert.ok(calls.some((c) => c.url === "/api/whiteboards/companion/memory/dream" && c.method === "POST" && c.body.force === true));
  assert.equal(byId.get("apiMemoryStatus").textContent, "整理完成：已合并 1 条");

  // 4. 一键清空记忆
  await byId.get("apiMemoryClearBtn").trigger("click");
  await flush();
  assert.ok(calls.some((c) => c.url === "/api/whiteboards/companion/memory" && c.method === "DELETE"));
  assert.equal(byId.get("apiMemoryClearBtn").disabled, true);

  console.log("companion memory UI & invisibility checks: OK");
})();
