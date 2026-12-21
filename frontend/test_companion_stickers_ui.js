"use strict";

// 伴学表情与贴纸系统前端壳层契约测试（内置 SVG 贴纸引擎已迁入独立闭源 Sidecar 模块）：
// 1. B 层：白板顶栏小橘子包含完整微表情 SVG 分层与动态 mood 驱动；
// 2. C 层：设置页伴学表情与贴纸卡片支持人设策略切换、内置预览、自定义项操作。
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const MOCK_STICKER_ORDER = ["cheer", "pat", "shock", "sweat", "smug", "think", "coffee", "proud"];
const MOCK_STICKER_SPECS = Object.fromEntries(
  MOCK_STICKER_ORDER.map((k) => [k, { key: k, label: k, caption: k, svg: `<svg class="wb-stk-svg"></svg>` }])
);
const stickersMod = {
  STICKER_ORDER: MOCK_STICKER_ORDER,
  STICKER_SPECS: MOCK_STICKER_SPECS,
  getBuiltinSticker: (k) => MOCK_STICKER_SPECS[k] || null,
  renderBuiltinStickerSvg: (k) => MOCK_STICKER_SPECS[k]?.svg || "",
  createStickerElement: () => null,
};
const wbHtml = fs.readFileSync(path.join(__dirname, "whiteboard", "index.html"), "utf8");
const wbCss = fs.readFileSync(path.join(__dirname, "whiteboard", "whiteboard.css"), "utf8");
const wbJs = fs.readFileSync(path.join(__dirname, "whiteboard", "whiteboard.js"), "utf8");
const compSettingsJs = fs.readFileSync(path.join(__dirname, "companion-plugin-settings.js"), "utf8");

// 2. Layer B: Whiteboard hero mascot micro-expressions + script wiring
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

// 3. Layer C: Settings sticker management card interaction
class FakeElement {
  constructor(tag = "div") {
    this.tagName = tag.toUpperCase();
    this.id = "";
    this.className = "";
    this.textContent = "";
    this.innerHTML = "";
    this.value = "";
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
  querySelector() {
    return null;
  }
  querySelectorAll() {
    return [];
  }
  focus() {}
}

function makeSandbox({ stickersEnabled = false } = {}) {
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

  let stickersState = {
    enabled: Boolean(stickersEnabled),
    persona_modes: { lively: "mixed", gentle: "mixed", mentor: "mixed", minimal: "off", custom: "mixed" },
    builtin_stickers: [],
    custom_stickers: [
      {
        id: "stk_001",
        kind: "custom",
        url: "/api/whiteboards/companion/stickers/files/stk_001",
        animated: true,
        emotion: "cheer",
        emotion_label: "庆祝撒花",
        emotion_tags: ["庆祝撒花"],
        content_tags: ["橘猫"],
        caption: "稳了",
        personas: [],
        pinned: false,
        use_count: 1,
      },
    ],
    custom_count: 1,
    emotions: stickersMod.STICKER_ORDER.map((k) => ({
      key: k,
      label: stickersMod.STICKER_SPECS[k].label,
      caption: stickersMod.STICKER_SPECS[k].caption,
    })),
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
      settings: { dual_mode: "dual", fast_mode: "auto", fast_provider: "", fast_model: "", persona: "lively", custom_persona_name: "", custom_persona_prompt: "" },
      status: { api_ready: true, fast_brain: { ready: true, model: "MiniMax-M3", mode_label: "自动快脑" } },
      engines: [{ provider: "modelscope", label: "魔搭", configured: true, models: ["Qwen/Qwen3.5-35B-A3B"] }],
      personas: [{ key: "lively", label: "活泼同桌" }],
      memory: { recording_paused: false, active_items: [], candidate_items: [], cold_items: [], pending_count: 0, stats: {} },
      stickers: stickersState,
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
    WhiteboardStickers: stickersMod,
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
      const body = opts.body && typeof opts.body === "string" ? JSON.parse(opts.body) : null;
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
      if (url === "/api/whiteboards/companion/stickers" && method === "PUT") {
        stickersState = { ...stickersState, persona_modes: { ...stickersState.persona_modes, ...(body?.persona_modes || {}) } };
        return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, stickers: stickersState }) };
      }
      return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, stickers: stickersState }) };
    },
  };
  vm.runInNewContext(compSettingsJs, sandbox);
  return { windowObj, byId, calls };
}

(async () => {
  const flush = () => new Promise((r) => setTimeout(r, 0));

  // 默认关闭态：伴学插件设置页隐藏表情与贴纸卡片
  const disabledBox = makeSandbox({ stickersEnabled: false });
  disabledBox.windowObj.CompanionPluginSettings.mount(disabledBox.byId.get("settingsCredentialHost"));
  await flush();
  assert.equal(disabledBox.byId.get("apiCompanionStickerPanel"), undefined, "表情包系统关闭时不应渲染贴纸卡片");

  // 显式重开态：保留的贴纸卡片仍可完整渲染并切换人设策略
  const { windowObj, byId, calls } = makeSandbox({ stickersEnabled: true });
  windowObj.CompanionPluginSettings.mount(byId.get("settingsCredentialHost"));
  await flush();

  assert.ok(byId.get("apiCompanionStickerPanel"), "显式开启表情包系统时应渲染伴学表情与贴纸卡片");
  assert.equal(byId.get("apiCompanionStickerBadge").textContent, "8 张小橘子 · 1 张自定义");
  for (const key of ["minimal", "mentor", "gentle", "lively"]) assert.ok(!byId.get("apiStickerMode-" + key));
  const teacherSelect = byId.get("apiStickerMode-custom");
  teacherSelect.value = "builtin";
  await teacherSelect.trigger("change");
  await flush();
  assert.ok(
    calls.some((c) => c.url === "/api/whiteboards/companion/stickers" && c.method === "PUT" && c.body.persona_modes.custom === "builtin")
  );
  assert.equal(byId.get("apiStickerMode-custom").value, "builtin");

  console.log("companion stickers A+B+C UI checks: OK");
})();
