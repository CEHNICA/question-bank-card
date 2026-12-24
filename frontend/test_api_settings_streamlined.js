"use strict";

// 精简版 API 配置页契约测试：
// 1. 顶部三步快速总览卡（#apiSetupOverview）实时反映主模型、MinerU 与进阶分工状态；
// 2. 主模型看图测试通过并同步录题推理引擎后，徽章立即转绿且 #intakeOverrideDetails 自动折叠；
// 3. 录题引擎未就绪或与主模型不一致时保持展开，提供「跟随主模型并测试」一键同步入口；
// 4. 用户手动展开/折叠 #intakeOverrideDetails 后状态得以记忆。
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const apiJs = fs.readFileSync(path.join(__dirname, "api-settings.js"), "utf8");

class FakeEl {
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
      await fn({ target: this, preventDefault() {}, ...event });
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
  focus() {
    this.focused = true;
  }
  scrollIntoView(opts) {
    this.scrolledWith = opts;
  }
}

function collectNodes(root, pred, acc = []) {
  if (!root) return acc;
  if (pred(root)) acc.push(root);
  for (const child of root.children || []) collectNodes(child, pred, acc);
  return acc;
}

function makeConfigPayload({ msConfigured = true, mineruConfigured = false } = {}) {
  return {
    catalog: {
      services: [
        { key: "mineru", label: "MinerU", roles: ["cutting"], signup: "", note: "" },
        {
          key: "modelscope",
          label: "魔搭",
          engine: "modelscope_qwen",
          roles: ["reading", "answering"],
          recommended: true,
          reading_default_model: "Qwen/Qwen4-35B-A3B",
          reading_suggested_models: ["Qwen/Qwen4-35B-A3B"],
          answer_defaults: {
            model: "Qwen/Qwen4-35B-A3B",
            base_url: "https://api-inference.modelscope.cn/v1",
            supports_images: true,
            thinking: true,
          },
        },
        {
          key: "deepseek",
          label: "DeepSeek",
          roles: ["answering"],
          answer_defaults: {
            model: "deepseek-v4-pro",
            base_url: "https://api.deepseek.com",
            supports_images: false,
            thinking: true,
          },
        },
      ],
      vision_order: ["modelscope"],
      answer_order: ["deepseek", "modelscope"],
    },
    max_accounts: 8,
    credentials: {
      mineru: { configured: mineruConfigured, count: mineruConfigured ? 1 : 0 },
      modelscope: { configured: msConfigured, count: msConfigured ? 1 : 0 },
      deepseek: { configured: false, count: 0 },
    },
    reading: {
      primary: "modelscope_qwen",
      models: { modelscope: "Qwen/Qwen4-35B-A3B" },
      plans: { minimax: "auto" },
      readiness: { ready: msConfigured },
    },
    answering: {
      mode: "api",
      provider: "deepseek",
      features: { ai_answer: false, knowledge_tags: false },
      on_intake: { answer: false },
      backlog: { missing_answer: 0 },
    },
  };
}

function createHarness(fetcher) {
  const byId = new Map();
  const register = (node) => {
    if (node?.id) byId.set(node.id, node);
    for (const c of node?.children || []) register(c);
  };
  const host = new FakeEl("div");
  host.id = "settingsCredentialHost";
  const origReplace = host.replaceChildren.bind(host);
  host.replaceChildren = (...items) => {
    byId.clear();
    byId.set("settingsCredentialHost", host);
    origReplace(...items);
    for (const item of items) register(item);
  };
  byId.set("settingsCredentialHost", host);

  const toasts = [];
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
      createElement: (tag) => new FakeEl(tag),
      getElementById: (id) => byId.get(id) || null,
      addEventListener() {},
      dispatchEvent() {},
    },
    HTMLElement: FakeEl,
    AbortController,
    CustomEvent: class {
      constructor(type, init) {
        this.type = type;
        this.detail = init?.detail;
      }
    },
    setTimeout,
    clearTimeout,
    fetch: fetcher,
  };
  vm.runInNewContext(apiJs, sandbox);
  return { windowObj: sandbox.window, byId, host, toasts };
}

(async () => {
  // 场景 1：测通主模型看图连接后，后端返回 intake_synced=true，界面一步转绿并自动收起进阶覆盖区
  let intakeState = {
    config: {
      provider: "deepseek",
      model: "deepseek-v4-pro",
      key_configured: false,
      ready: false,
      synced_from: "",
    },
    engines: [
      { provider: "deepseek", label: "DeepSeek", available: false, default_model: "deepseek-v4-pro", models: ["deepseek-v4-pro"] },
      { provider: "modelscope", label: "魔搭", available: true, default_model: "Qwen/Qwen4-35B-A3B", models: ["Qwen/Qwen4-35B-A3B"] },
    ],
    models: { deepseek: ["deepseek-v4-pro"], modelscope: ["Qwen/Qwen4-35B-A3B"] },
  };
  const intakePosts = [];
  const h1 = createHarness(async (url, opts = {}) => {
    if (url === "/api/settings/api-config") {
      return { ok: true, status: 200, text: async () => JSON.stringify(makeConfigPayload({ msConfigured: true, mineruConfigured: false })) };
    }
    if (url === "/api/intake-agent/config" && (opts.method || "GET") === "GET") {
      return { ok: true, status: 200, text: async () => JSON.stringify(intakeState) };
    }
    if (url === "/api/settings/api-config/test" && opts.method === "POST") {
      intakeState = {
        ...intakeState,
        config: {
          provider: "modelscope",
          model: "Qwen/Qwen4-35B-A3B",
          resolved_model: "Qwen/Qwen4-35B-A3B",
          key_configured: true,
          verified: true,
          ready: true,
          synced_from: "reading",
        },
      };
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({
          target: "reading",
          ok: true,
          model: "Qwen/Qwen4-35B-A3B",
          message: "连接成功：魔搭 的 Qwen/Qwen4-35B-A3B 能用，已自动同步用于整页直出录题。",
          intake_synced: true,
          intake: intakeState,
          state: makeConfigPayload({ msConfigured: true, mineruConfigured: false }),
        }),
      };
    }
    if (url === "/api/intake-agent/config" && opts.method === "POST") {
      const body = JSON.parse(opts.body);
      intakePosts.push(body);
      intakeState = {
        ...intakeState,
        config: {
          provider: body.provider,
          model: body.model,
          resolved_model: body.model,
          key_configured: true,
          verified: true,
          ready: true,
          synced_from: "",
        },
      };
      return { ok: true, status: 200, text: async () => JSON.stringify(intakeState) };
    }
    throw new Error(`unexpected fetch: ${url}`);
  });

  await h1.windowObj.APISettings.mount(h1.host, {
    mode: "inline",
    toast: (m, t) => h1.toasts.push({ m, t }),
  });
  await new Promise((r) => setTimeout(r, 20));

  // 顶部总览三卡存在且初始状态正确
  const overview = h1.byId.get("apiSetupOverview");
  assert.ok(overview, "setup overview card is rendered");
  const steps = collectNodes(overview, (n) => Boolean(n.dataset?.setupStep));
  assert.equal(steps.length, 3, "renders 3 concise overview step cards");
  assert.equal(h1.byId.get("intakeOverrideDetails").open, true, "intake override stays open when intake engine is not ready");

  // 「跟随主模型并测试」按钮在未就绪且主模型有 Key 时显示
  const followBtn = h1.byId.get("intakeFollowMainBtn");
  assert.ok(followBtn && !followBtn.hidden, "follow-main button is visible when reading model has key and intake is unready");
  assert.match(followBtn.textContent, /跟随主模型（魔搭）并测试/);

  // 测通主模型看图连接
  const readingPanel = h1.byId.get("apiSettingsReadingPanel");
  const consent = collectNodes(readingPanel, (n) => n.tagName === "INPUT" && n.type === "checkbox")[0];
  const testBtn = collectNodes(readingPanel, (n) => n.tagName === "BUTTON" && n.textContent.includes("看图连接"))[0];
  consent.checked = true;
  await consent.trigger("change");
  await testBtn.trigger("click");
  await new Promise((r) => setTimeout(r, 20));

  assert.match(h1.byId.get("intakeEngineBadge").textContent, /已跟随主模型/, "intake badge immediately shows synced with main model");
  assert.equal(h1.byId.get("intakeOverrideDetails").open, false, "intake override auto-collapses once synced with main model");
  assert.match(h1.byId.get("intakeOverrideSummary").children[0].textContent, /已与主模型同步.*魔搭/, "collapsed summary names synced provider");
  const primaryStep = collectNodes(h1.byId.get("apiSetupOverview"), (n) => n.dataset?.setupStep === "primary")[0];
  const optionalStep = collectNodes(h1.byId.get("apiSetupOverview"), (n) => n.dataset?.setupStep === "optional")[0];
  assert.ok(primaryStep.className.includes("is-done"), "primary overview card turns done after probe");
  assert.ok(optionalStep.className.includes("is-done"), "optional overview card turns done after intake auto-sync");

  // 手动展开进阶覆盖区后，状态得到记忆
  const overrideDetails = h1.byId.get("intakeOverrideDetails");
  overrideDetails.open = true;
  await overrideDetails.trigger("toggle");
  assert.equal(h1.windowObj.APISettings._test.state.openDetails.get("intake-override"), true, "manual expand is persisted");

  // 场景 2：点击「跟随主模型并测试」可直接采用主模型服务商和模型 ID 并发起一次测试
  const h2 = createHarness(async (url, opts = {}) => {
    if (url === "/api/settings/api-config") {
      return { ok: true, status: 200, text: async () => JSON.stringify(makeConfigPayload({ msConfigured: true, mineruConfigured: true })) };
    }
    if (url === "/api/intake-agent/config" && (opts.method || "GET") === "GET") {
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({
          config: { provider: "deepseek", model: "deepseek-v4-pro", key_configured: false, ready: false, synced_from: "" },
          engines: [
            { provider: "deepseek", label: "DeepSeek", available: false, default_model: "deepseek-v4-pro", models: ["deepseek-v4-pro"] },
            { provider: "modelscope", label: "魔搭", available: true, default_model: "Qwen/Qwen4-35B-A3B", models: ["Qwen/Qwen4-35B-A3B"] },
          ],
          models: { deepseek: ["deepseek-v4-pro"], modelscope: ["Qwen/Qwen4-35B-A3B"] },
        }),
      };
    }
    if (url === "/api/intake-agent/config" && opts.method === "POST") {
      const body = JSON.parse(opts.body);
      intakePosts.push(body);
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({
          config: {
            provider: body.provider,
            model: body.model,
            resolved_model: body.model,
            key_configured: true,
            verified: true,
            ready: true,
            synced_from: "",
          },
          engines: [
            { provider: "modelscope", label: "魔搭", available: true, default_model: "Qwen/Qwen4-35B-A3B", models: ["Qwen/Qwen4-35B-A3B"] },
            { provider: "deepseek", label: "DeepSeek", available: false, default_model: "deepseek-v4-pro", models: ["deepseek-v4-pro"] },
          ],
          models: { deepseek: ["deepseek-v4-pro"], modelscope: ["Qwen/Qwen4-35B-A3B"] },
        }),
      };
    }
    throw new Error(`unexpected fetch: ${url}`);
  });

  await h2.windowObj.APISettings.mount(h2.host, {
    mode: "inline",
    toast: (m, t) => h2.toasts.push({ m, t }),
  });
  await new Promise((r) => setTimeout(r, 20));
  const follow2 = h2.byId.get("intakeFollowMainBtn");
  assert.ok(follow2 && !follow2.hidden, "follow-main button appears in scenario 2");
  await follow2.trigger("click");
  await new Promise((r) => setTimeout(r, 20));

  assert.equal(intakePosts.length, 1, "clicking follow-main triggers one intake test request");
  assert.deepEqual(intakePosts[0], {
    action: "test",
    provider: "modelscope",
    model: "Qwen/Qwen4-35B-A3B",
    base_url: "",
  });
  assert.match(h2.byId.get("intakeEngineBadge").textContent, /已跟随主模型/, "badge updates to synced after follow-main test");

  console.log("streamlined API settings tests: OK");
})();
