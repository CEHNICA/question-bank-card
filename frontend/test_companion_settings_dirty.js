"use strict";
// #100 伴学双脑设置：轻控件即时保存、失败回滚 UI、草稿重同步、脏状态与离开守卫、回落原因黄字提示
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const code = fs.readFileSync(path.join(__dirname, "companion-plugin-settings.js"), "utf8");

class FakeEl {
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
    this.isConnected = true;
    this.type = "";
    this.href = "";
    this.dataset = {};
    this.attributes = {};
    this.children = [];
    this.listeners = new Map();
    this.classList = {
      _set: new Set(),
      add(...c) { c.forEach((x) => this._set.add(x)); },
      remove(...c) { c.forEach((x) => this._set.delete(x)); },
      toggle(c, f) { if (f === undefined ? !this._set.has(c) : f) this._set.add(c); else this._set.delete(c); },
      contains(c) { return this._set.has(c); },
    };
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
  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(fn);
  }
  trigger(type, extra = {}) {
    const ev = { target: this, preventDefault() { ev.defaultPrevented = true; }, defaultPrevented: false, ...extra };
    for (const fn of this.listeners.get(type) || []) fn(ev);
    return ev;
  }
  setAttribute(k, v) {
    this.attributes[k] = String(v);
    if (k === "open") this.open = true;
  }
  removeAttribute(k) {
    delete this.attributes[k];
    if (k === "open") this.open = false;
  }
  showModal() { this.open = true; }
  close() { this.open = false; }
  focus() {}
  scrollIntoView() {}
}

function findAll(root, pred, out = []) {
  if (!root) return out;
  if (pred(root)) out.push(root);
  for (const c of root.children || []) findAll(c, pred, out);
  return out;
}

function createPayload(overrides = {}) {
  return {
    ok: true,
    settings: {
      dual_mode: "dual",
      fast_mode: "auto",
      fast_provider: "",
      fast_model: "",
      persona: "lively",
      custom_persona_name: "",
      custom_persona_prompt: "",
      ...(overrides.settings || {}),
    },
    status: {
      api_ready: true,
      fast_fallback_reason: overrides.fast_fallback_reason ?? "mode_auto",
      fast_brain: { ready: true, provider: "minimax", provider_label: "MiniMax", model: "MiniMax-M3", mode_label: "自动快脑", fallback_reason: overrides.fast_fallback_reason ?? "mode_auto" },
      deep_brain: { ready: true, provider: "minimax", provider_label: "MiniMax", model: "MiniMax-M4" },
    },
    engines: overrides.engines || [
      { provider: "minimax", label: "MiniMax", configured: true, models: ["DeepSeek-Flash", "MiniMax-M3", "MiniMax-M4"] },
      { provider: "gemini", label: "Google Gemini", configured: false, models: ["gemini-2.5-flash"] },
    ],
    personas: [
      { key: "lively", label: "活泼陪学" },
      { key: "strict", label: "严师督导" },
    ],
    intake: {
      config: { provider: "minimax", model: "MiniMax-M4" },
      engines: [{ provider: "minimax", label: "MiniMax", available: true, default_model: "MiniMax-M4", models: ["MiniMax-M4", "MiniMax-M3"] }],
      models: { minimax: ["MiniMax-M4", "MiniMax-M3"] },
    },
    override_key: { configured: false },
    usage: { summary: {} },
  };
}

function makeSandbox(fetchHandler) {
  const nodes = new Map();
  const register = (node) => {
    if (!node) return;
    if (node.id) nodes.set(node.id, node);
    for (const c of node.children || []) register(c);
  };
  const bodyChildren = [];
  const winListeners = new Map();
  const toasts = [];
  const confirms = [];
  let confirmResult = false;

  const document = {
    createElement: (tag) => new FakeEl(tag),
    getElementById: (id) => {
      for (const root of bodyChildren) {
        const hit = findAll(root, (n) => n.id === id)[0];
        if (hit) return hit;
      }
      return nodes.get(id) || null;
    },
    body: {
      append(...items) {
        bodyChildren.push(...items);
        items.forEach(register);
      },
    },
  };

  const storage = new Map();
  const localStorage = {
    getItem: (key) => (storage.has(key) ? storage.get(key) : null),
    setItem: (key, value) => { storage.set(key, String(value)); },
  };

  const windowObj = {
    location: { pathname: "/whiteboard", search: "" },
    setTimeout,
    clearTimeout,
    showToast: (msg, tone) => toasts.push({ msg, tone }),
    confirm: (msg) => {
      confirms.push(msg);
      return confirmResult;
    },
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, []);
      winListeners.get(type).push(fn);
    },
    dispatchEvent() {},
    setConfirmResult(v) { confirmResult = v; },
    triggerWindow(type) {
      const ev = { defaultPrevented: false, returnValue: undefined, preventDefault() { ev.defaultPrevented = true; } };
      for (const fn of winListeners.get(type) || []) fn(ev);
      return ev;
    },
  };

  const sandbox = {
    window: windowObj,
    document,
    localStorage,
    AbortController,
    CustomEvent: class { constructor(type, init) { this.type = type; this.detail = init?.detail; } },
    setTimeout,
    clearTimeout,
    fetch: fetchHandler,
  };
  vm.runInNewContext(code, sandbox);
  return {
    CPS: windowObj.CompanionPluginSettings,
    document,
    windowObj,
    storage,
    toasts,
    confirms,
  };
}

async function flush() {
  for (let i = 0; i < 12; i += 1) await Promise.resolve();
}

test("#100 伴学双脑：即时保存、失败回滚、脏守卫与回落提示", async (t) => {
  await t.test("1. 点选自定义快脑即刻保存，且服务端清洗后重同步草稿无漂移", async () => {
    const puts = [];
    let current = createPayload();
    const { CPS, document } = makeSandbox(async (url, opts = {}) => {
      if (opts.method === "PUT") {
        const body = JSON.parse(opts.body);
        puts.push(body);
        // 模拟服务端归一化：fast_mode=auto 时清空 fast_provider/fast_model
        const normalized = {
          ...body,
          fast_provider: body.fast_mode === "custom" ? body.fast_provider : "",
          fast_model: body.fast_mode === "custom" ? body.fast_model : "",
        };
        current = createPayload({
          settings: normalized,
          fast_fallback_reason: body.fast_mode === "custom" ? "" : "mode_auto",
        });
        return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, settings: current.settings, status: current.status }) };
      }
      return { ok: true, status: 200, text: async () => JSON.stringify(current) };
    });

    CPS.openModal();
    await flush();
    const panel = document.getElementById("companionPluginBrainPanel");
    const customBtn = findAll(panel, (n) => n.tagName === "BUTTON" && n.textContent === "自定义")[0];
    assert.ok(customBtn, "自定义按钮存在");
    customBtn.trigger("click");
    await flush();

    assert.equal(puts.length, 1, "点选自定义立即 PUT 保存");
    assert.deepEqual(Object.keys(puts[0]).sort(), ["dual_mode", "fast_mode", "fast_model", "fast_provider"],
      "空白教学约定不能触发旧版插件的自定义性格必填校验");
    assert.equal(puts[0].fast_mode, "custom");
    assert.equal(puts[0].fast_provider, "minimax");
    assert.equal(CPS.hasUnsavedChanges(), false, "保存后草稿与服务端一致");

    // 切回自动极速 -> 服务端清空 provider/model，本地草稿重同步无漂移
    const panel2 = document.getElementById("companionPluginBrainPanel");
    const autoBtn = findAll(panel2, (n) => n.tagName === "BUTTON" && n.textContent === "自动极速")[0];
    autoBtn.trigger("click");
    await flush();
    assert.equal(puts.length, 2);
    assert.equal(CPS.hasUnsavedChanges(), false);
  });

  await t.test("编辑模型 ID 不提前保存，自动保存与回滚都不覆盖教学约定草稿", async () => {
    const current = createPayload();
    const puts = [];
    let reject = false;
    const { CPS, document } = makeSandbox(async (_url, opts = {}) => {
      if (opts.method === "PUT") {
        const body = JSON.parse(opts.body);
        puts.push(body);
        if (reject || (body.persona === "custom" && !body.custom_persona_prompt)) {
          return { ok: false, status: 400, text: async () => JSON.stringify({ error: "保存失败" }) };
        }
        Object.assign(current.settings, body);
      }
      return { ok: true, status: 200, text: async () => JSON.stringify(current) };
    });
    CPS.openModal();
    await flush();
    const get = (id) => document.getElementById(id);
    const click = async (label) => {
      findAll(get("companionPluginBrainPanel"), el => el.tagName === "BUTTON" && el.textContent === label)[0].trigger("click");
      await flush();
    };
    const prompt = get("apiCustomPersonaPrompt");
    prompt.value = "先让我独立思考";
    prompt.trigger("input");
    await click("自定义");
    assert.ok(get("apiFastModelSelect"));
    assert.equal(get("apiCustomPersonaPrompt").value, prompt.value);
    assert.equal(current.settings.custom_persona_prompt, "");
    assert.equal(CPS.hasUnsavedChanges(), true);
    const select = get("apiFastModelSelect");
    select.value = "__custom__";
    select.trigger("change");
    const field = get("apiFastModelInput");
    assert.equal(field.hidden, false);
    field.value = "my-model";
    field.trigger("input");
    await new Promise(resolve => setTimeout(resolve, 350));
    assert.equal(puts.length, 1, "输到一半停顿不能提交模型并销毁输入框");
    field.trigger("keydown", { key: "Enter", isComposing: true });
    assert.equal(puts.length, 1);
    field.trigger("keydown", { key: "Enter" });
    await flush();
    assert.equal(puts[1].fast_model, "my-model");
    reject = true;
    await click("仅慢脑");
    assert.equal(get("apiCustomPersonaPrompt").value, prompt.value);
    assert.equal(current.settings.custom_persona_prompt, "");
    assert.match(get("teacherSaveState").textContent, /未保存/);
    assert.equal(CPS.hasUnsavedChanges(), true);
  });

  await t.test("2. 选择未配密钥的服务商时立即显示黄色回落提示「自定义未生效」", async () => {
    const current = createPayload({
      settings: { fast_mode: "custom", fast_provider: "minimax", fast_model: "MiniMax-M3" },
      fast_fallback_reason: "",
    });
    const { CPS, document } = makeSandbox(async () => ({
      ok: true,
      status: 200,
      text: async () => JSON.stringify(current),
    }));

    CPS.openModal();
    await flush();
    const provSel = document.getElementById("apiFastProviderSelect");
    assert.ok(provSel, "快脑服务商下拉存在");
    provSel.value = "gemini";
    provSel.trigger("change");
    await flush();

    const warn = document.getElementById("apiFastFallbackWarn");
    assert.ok(warn, "未配密钥时显示黄色回落提示");
    const warnText = findAll(warn, () => true).map((n) => n.textContent).join(" ");
    assert.match(warnText, /自定义未生效/);
    assert.match(warnText, /尚未配置密钥/);
    assert.match(warnText, /去配置/);
  });

  await t.test("3. 断网/保存失败时显示错误并把轻控件回滚为服务端真实值，不留假选中态", async () => {
    const current = createPayload({ settings: { dual_mode: "dual" } });
    const { CPS, document, toasts } = makeSandbox(async (_url, opts = {}) => {
      if (opts.method === "PUT") {
        return { ok: false, status: 500, text: async () => JSON.stringify({ error: "网络异常" }) };
      }
      return { ok: true, status: 200, text: async () => JSON.stringify(current) };
    });

    CPS.openModal();
    await flush();
    const modeSeg = document.getElementById("apiCompanionDualMode");
    const fastOnlyBtn = findAll(modeSeg, (n) => n.tagName === "BUTTON" && n.textContent === "仅快脑")[0];
    fastOnlyBtn.trigger("click");
    await flush();

    assert.ok(toasts.some((t) => t.tone === "error"), "保存失败必须弹错误提示");
    const modeSegAfter = document.getElementById("apiCompanionDualMode");
    const dualBtnAfter = findAll(modeSegAfter, (n) => n.tagName === "BUTTON" && n.textContent === "双脑协作")[0];
    const fastOnlyAfter = findAll(modeSegAfter, (n) => n.tagName === "BUTTON" && n.textContent === "仅快脑")[0];
    assert.match(dualBtnAfter.className, /is-active/, "失败后回滚为服务端原值「双脑协作」");
    assert.doesNotMatch(fastOnlyAfter.className, /is-active/, "失败的按钮不得保留假的 is-active");
    assert.equal(CPS.hasUnsavedChanges(), false, "回滚后不再处于脏状态");
  });

  await t.test("4. 自定义性格未保存时标记脏状态，并拦截关闭弹窗与 beforeunload", async () => {
    const current = createPayload({ settings: { persona: "custom", custom_persona_name: "老称呼", custom_persona_prompt: "旧描述" } });
    const { CPS, document, windowObj, confirms } = makeSandbox(async () => ({
      ok: true,
      status: 200,
      text: async () => JSON.stringify(current),
    }));

    CPS.openModal();
    await flush();
    assert.equal(CPS.hasUnsavedChanges(), false);

    const nameInput = document.getElementById("apiCustomPersonaName");
    nameInput.value = "新学长";
    nameInput.trigger("input");

    assert.equal(CPS.hasUnsavedChanges(), true, "改动自定义称呼应触发 hasUnsavedChanges");
    const dirtyTag = document.getElementById("apiFastDirtyTag");
    assert.equal(dirtyTag.hidden, true, "修改称呼不应把模型设置标记为未保存");
    assert.match(document.getElementById("teacherSaveState").textContent, /未保存/, "教学约定页提示尚未保存");

    const unloadEv = windowObj.triggerWindow("beforeunload");
    assert.equal(unloadEv.defaultPrevented, true, "未保存时 beforeunload 必须拦截");

    // 取消保存关闭 -> 弹出确认并放弃修改
    windowObj.setConfirmResult(false);
    CPS.closeModal();
    assert.equal(confirms.length, 1, "关面板时弹出未保存确认");
    assert.equal(CPS.hasUnsavedChanges(), false, "放弃修改后恢复干净状态");
  });
  await t.test("随堂老师是唯一入口，切换分区保留草稿，实际慢脑与配置不符时提示", async () => {
    const current = createPayload({ settings: { persona: "custom", custom_persona_name: "随堂老师", custom_persona_prompt: "按原思路核对" } });
    current.status.deep_brain.model = "another-model";
    const puts = [];
    const { CPS, document } = makeSandbox(async (url, opts = {}) => {
      if (opts.method === "PUT") {
        current.settings = JSON.parse(opts.body);
        puts.push(current.settings);
      }
      return {ok: true, status: 200, text: async () => JSON.stringify(current)};
    });
    CPS.openModal();
    await flush();
    const get = (id) => document.getElementById(id);
    assert.equal(get("companionTeacherPanel").hidden, false);
    assert.equal(get("companionPluginBrainPanel").hidden, true);
    assert.equal(get("companionDialogLivePill").textContent, "慢脑与选择不一致");
    const prompt = get("apiCustomPersonaPrompt");
    prompt.value = "说明依据，保留原思路";
    prompt.trigger("input");
    const nav = (key) => findAll(get("companionPluginSettingsDialog"), el => el.dataset?.section === key)[0].trigger("click");
    nav("brain");
    assert.equal(get("companionTeacherPanel").hidden, true);
    assert.equal(get("companionPluginBrainPanel").hidden, false);
    nav("teacher");
    assert.equal(get("apiCustomPersonaPrompt").value, prompt.value);
    get("saveTeacher").trigger("click");
    await flush();
    assert.equal(puts.length, 1);
    assert.deepEqual(Object.keys(puts[0]).sort(), ["custom_persona_name", "custom_persona_prompt", "persona"]);
    assert.equal(puts[0].persona, "custom");
    assert.equal(puts[0].custom_persona_prompt, prompt.value);
    assert.equal(CPS.hasUnsavedChanges(), false);
  });
  await t.test("讲解方式出现在伴学设置并与白板共用偏好", async () => {
    const current = createPayload();
    const { CPS, document, storage } = makeSandbox(async () => ({
      ok: true, status: 200, text: async () => JSON.stringify(current),
    }));
    CPS.openModal();
    await flush();
    const get = (id) => document.getElementById(id);
    const nav = (key) => findAll(get("companionPluginSettingsDialog"), el => el.dataset?.section === key)[0].trigger("click");
    nav("brain");
    const panel = get("companionPluginBrainPanel");
    const labels = findAll(panel, el => el.tagName === "BUTTON" &&
      ["随堂老师", "随堂老师 + Codex", "仅 Codex"].includes(el.textContent)).map(el => el.textContent);
    assert.deepEqual(labels, ["随堂老师", "随堂老师 + Codex", "仅 Codex"]);
    const hybrid = findAll(panel, el => el.tagName === "BUTTON" && el.textContent === "随堂老师 + Codex")[0];
    hybrid.trigger("click");
    assert.equal(storage.get("tiyouju_wb_tutor_v1"), "hybrid");
  });
});
