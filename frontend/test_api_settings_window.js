"use strict";

// 统一 API 配置窗口与协调层契约测试（验证单宿主渲染、无重复表单与兼容委托）
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const html = fs.readFileSync(path.join(__dirname, "index.html"), "utf8");
const apiJs = fs.readFileSync(path.join(__dirname, "api-settings.js"), "utf8");
const compatJs = fs.readFileSync(path.join(__dirname, "library-ai-settings.js"), "utf8");

// 确认历史冗余的三套重复表单卡片、隐藏阴影控件和 DOM 搬运容器已彻底清理
assert.doesNotMatch(html, /id="credentialUi"/, "legacy hidden #credentialUi shell is removed");
assert.doesNotMatch(html, /id="credentialVisionProvider"/, "legacy hidden vision <select> is removed");
assert.doesNotMatch(html, /id="modelSettingsForm"/, "legacy hidden <form> is removed");
assert.doesNotMatch(html, /id="libraryAIAPISettingsMount"/, "legacy second mount is removed");
assert.match(html, /id="settingsCredentialHost"/, "settings page exposes inline unified mount host");
assert.match(html, /id="credentialDialogBody"/, "modal dialog exposes body mount host");
assert.match(html, /<script src="\/static\/api-settings\.js" defer><\/script>/, "api-settings.js is loaded");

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
    this.modalOpens = 0;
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
  setAttribute(name, value) {
    this.attributes[name] = String(value);
  }
  querySelectorAll() {
    return [];
  }
  querySelector() {
    return null;
  }
  showModal() {
    this.open = true;
    this.modalOpens += 1;
  }
  close() {
    if (!this.open) return;
    this.open = false;
    for (const fn of this.listeners.get("close") || []) fn({});
  }
  focus() {
    this.focused = true;
  }
  scrollIntoView(opts) {
    this.scrolledWith = opts;
  }
}

function makeSandbox(pathname = "/") {
  const byId = new Map();
  const registerTree = (node) => {
    if (node?.id) byId.set(node.id, node);
    for (const child of node?.children || []) registerTree(child);
  };
  const createEl = (tag) => new FakeElement(tag);
  const credentialDialog = new FakeElement("dialog");
  credentialDialog.id = "credentialDialog";
  const credentialDialogBody = new FakeElement("div");
  credentialDialogBody.id = "credentialDialogBody";
  const origReplace = credentialDialogBody.replaceChildren.bind(credentialDialogBody);
  credentialDialogBody.replaceChildren = (...items) => {
    origReplace(...items);
    for (const item of items) registerTree(item);
  };
  byId.set("credentialDialog", credentialDialog);
  byId.set("credentialDialogBody", credentialDialogBody);

  const document = {
    readyState: "complete",
    hidden: false,
    activeElement: null,
    createElement: createEl,
    getElementById: (id) => byId.get(id) || null,
    addEventListener() {},
    dispatchEvent() {},
  };
  const windowObj = {
    location: { pathname, hash: "" },
    setTimeout,
    clearTimeout,
    addEventListener() {},
  };
  const samplePayload = {
    catalog: {
      services: [
        { key: "mineru", label: "MinerU", roles: ["cutting"], signup: "", note: "", supports_test: false },
        { key: "modelscope", label: "魔搭", engine: "modelscope_qwen", roles: ["reading", "answering"], recommended: true, reading_default_model: "Qwen/Qwen3.5-35B-A3B", reading_suggested_models: [], answer_defaults: { model: "Qwen/Qwen3.5-35B-A3B", base_url: "https://api-inference.modelscope.cn/v1", supports_images: true, thinking: true }, supports_test: true },
        { key: "deepseek", label: "DeepSeek", roles: ["answering"], answer_defaults: { model: "deepseek-v4-pro", base_url: "https://api.deepseek.com", supports_images: false, thinking: true }, supports_test: true },
      ],
      vision_order: ["modelscope"],
      answer_order: ["deepseek", "modelscope"],
    },
    max_accounts: 8,
    credentials: {
      mineru: { configured: true, count: 1 },
      modelscope: { configured: false, count: 0 },
      deepseek: { configured: false, count: 0 },
    },
    reading: { primary: "modelscope_qwen", models: { modelscope: "Qwen/Qwen3.5-35B-A3B" }, plans: { minimax: "auto" }, readiness: { ready: false } },
    answering: { mode: "assistant", provider: "deepseek", features: { ai_answer: false, knowledge_tags: false }, on_intake: { answer: false }, backlog: { missing_answer: 3 } },
  };
  const requests = [];
  let fetchResponder = null;
  const setFetchResponder = (fn) => {
    fetchResponder = fn;
  };
  const sandbox = {
    window: windowObj,
    document,
    HTMLElement: FakeElement,
    AbortController,
    CustomEvent: class { constructor(type, init) { this.type = type; this.detail = init?.detail; } },
    setTimeout,
    clearTimeout,
    fetch: async (url, init) => {
      requests.push(url);
      if (fetchResponder) {
        const custom = await fetchResponder(url, init);
        if (custom) return custom;
      }
      return { ok: true, status: 200, text: async () => JSON.stringify(samplePayload) };
    },
  };
  windowObj.setTimeout = setTimeout;
  windowObj.clearTimeout = clearTimeout;
  vm.runInNewContext(apiJs + "\n" + compatJs, sandbox);
  return { sandbox, windowObj, document, byId, requests, samplePayload, setFetchResponder };
}

(async () => {
  // 1. 非设置页调用 APISettings.open() 会打开统一弹窗并从 /api/settings/api-config 拉取三段配置
  const modal = makeSandbox("/");
  await modal.windowObj.APISettings.open();
  assert.equal(modal.byId.get("credentialDialog").open, true, "APISettings.open opens #credentialDialog");
  assert.equal(modal.requests[0], "/api/settings/api-config", "uses single unified config endpoint");
  assert.ok(modal.byId.get("apiSettingsReadingPanel"), "renders reading section");
  assert.ok(modal.byId.get("apiSettingsCredentialPanel"), "renders unified credential pool section");
  assert.ok(modal.byId.get("credentialAnswerPanel"), "renders answering section");
  const mineruCard = modal.byId.get("apiMineruTitle").parentElement.parentElement.parentElement;
  const readingSection = modal.byId.get("apiSettingsReadingPanel").parentElement;
  const sections = readingSection.parentElement.children;
  assert.equal(sections.indexOf(mineruCard), sections.indexOf(readingSection) - 1, "MinerU is visible ahead of reading and answering");
  assert.equal(modal.byId.get("apiKeyInput-mineru").parentElement.parentElement.parentElement, mineruCard);
  assert.equal(mineruCard.children[0].children[0].children[1].textContent, "已保存 · 1 个 Token");


  // 2. 兼容门面 LibraryAISettings.open() 也只打开同一份统一弹窗，不再另起弹窗或第二份表单
  const compat = makeSandbox("/");
  await compat.windowObj.LibraryAISettings.open();
  assert.equal(compat.byId.get("credentialDialog").open, true, "LibraryAISettings delegates to APISettings");

  // 3. 在 /settings 页面内再次调用 open() 不会重复弹模态框
  const onSettings = makeSandbox("/settings");
  await onSettings.windowObj.APISettings.open({ section: "answering" });
  assert.equal(onSettings.byId.get("credentialDialog").open, false, "stays inline on /settings");

  // 4. #100 F：字段级脏判定遍历——每个可编辑字段改动后，hasUnsavedChanges() 都必须为 true
  const dirtyBox = makeSandbox("/");
  await dirtyBox.windowObj.APISettings.open();
  assert.equal(dirtyBox.windowObj.APISettings.hasUnsavedChanges(), false, "clean after initial load");

  const walkNodes = (node, pred, acc = []) => {
    if (!node) return acc;
    if (pred(node)) acc.push(node);
    for (const c of node.children || []) walkNodes(c, pred, acc);
    return acc;
  };
  const triggerNode = (node, type) => {
    for (const fn of node.listeners.get(type) || []) fn({ target: node, preventDefault() {} });
  };
  const resetDirty = async () => {
    const discardBtn = dirtyBox.byId.get("credentialDiscard");
    if (discardBtn) triggerNode(discardBtn, "click");
    for (let i = 0; i < 6; i += 1) await Promise.resolve();
    assert.equal(dirtyBox.windowObj.APISettings.hasUnsavedChanges(), false, "reset to clean before next field check");
  };

  // (a) 密钥输入框
  const keyInput = dirtyBox.byId.get("apiKeyInput-deepseek");
  assert.ok(keyInput, "deepseek key input exists");
  keyInput.value = "sk-dirty-check";
  triggerNode(keyInput, "input");
  assert.equal(dirtyBox.windowObj.APISettings.hasUnsavedChanges(), true, "key input change triggers dirty");
  await resetDirty();

  // (b) 读题模型 ID 输入框
  const readingPanel = dirtyBox.byId.get("apiSettingsReadingPanel");
  const readingModelInput = walkNodes(readingPanel, (n) => n.tagName === "INPUT" && n.attributes.list === "apiReadingModels-modelscope")[0];
  assert.ok(readingModelInput, "reading model input exists");
  readingModelInput.value = "Qwen/Qwen3.5-27B";
  triggerNode(readingModelInput, "input");
  assert.equal(dirtyBox.windowObj.APISettings.hasUnsavedChanges(), true, "reading model change triggers dirty");
  await resetDirty();

  // (c) 切换读题服务商单选
  const assistantRadio = dirtyBox.byId.get("apiUnifiedVisionProvider-assistant");
  assert.ok(assistantRadio, "reading provider radio exists");
  assistantRadio.checked = true;
  triggerNode(assistantRadio, "change");
  assert.equal(dirtyBox.windowObj.APISettings.hasUnsavedChanges(), true, "reading provider change triggers dirty");
  await resetDirty();

  // (d) 切换解题服务商单选（deepseek -> modelscope）
  const ansProviderRadio = dirtyBox.byId.get("apiAnswerProvider-modelscope");
  assert.ok(ansProviderRadio, "answering provider radio exists");
  ansProviderRadio.checked = true;
  triggerNode(ansProviderRadio, "change");
  assert.equal(dirtyBox.windowObj.APISettings.hasUnsavedChanges(), true, "answering provider change triggers dirty");
  await resetDirty();

  // (e) 修改解题模型 ID
  const ansModelInput = walkNodes(dirtyBox.byId.get("credentialAnswerPanel"), (n) => n.tagName === "INPUT" && n.attributes.list === "apiAnswerModels-deepseek")[0];
  assert.ok(ansModelInput, "answering model input exists");
  ansModelInput.value = "deepseek-reasoner";
  triggerNode(ansModelInput, "input");
  assert.equal(dirtyBox.windowObj.APISettings.hasUnsavedChanges(), true, "answering model change triggers dirty");
  await resetDirty();

  // (f) 切换支持看图与启用深度思考开关
  for (const labelKeyword of ["支持看图输入", "启用深度思考", "自动路由"]) {
    const swRow = walkNodes(dirtyBox.byId.get("credentialAnswerPanel"), (n) => n.className === "settings-switch")
      .find((r) => r.children[0]?.children?.[0]?.textContent?.includes(labelKeyword));
    assert.ok(swRow && swRow._switchInput, `${labelKeyword} switch exists`);
    swRow._switchInput.checked = !swRow._switchInput.checked;
    triggerNode(swRow._switchInput, "change");
    assert.equal(dirtyBox.windowObj.APISettings.hasUnsavedChanges(), true, `${labelKeyword} toggle triggers dirty`);
    await resetDirty();
  }

  // 5. 模型目录状态栏与手动刷新：刷新不覆盖未保存草稿，成功后展示官网最新状态
  const catalogBox = makeSandbox("/");
  await catalogBox.windowObj.APISettings.open();
  const catalogStatusBefore = catalogBox.byId.get("apiCatalogStatus");
  const catalogBtn = catalogBox.byId.get("apiCatalogRefresh");
  assert.ok(catalogStatusBefore, "catalog status bar is rendered");
  assert.match(catalogStatusBefore.textContent, /模型目录：安装包内置/, "default source is bundled");
  assert.ok(catalogBtn && !catalogBtn.disabled, "refresh catalog button is enabled");
  const catalogReadingInput = walkNodes(catalogBox.byId.get("apiSettingsReadingPanel"), (n) => n.tagName === "INPUT" && n.attributes.list === "apiReadingModels-modelscope")[0];
  catalogReadingInput.value = "Qwen/Dirty-Unsaved";
  triggerNode(catalogReadingInput, "input");
  assert.equal(catalogBox.windowObj.APISettings.hasUnsavedChanges(), true, "draft dirty before refreshing catalog");
  const refreshedPayload = JSON.parse(JSON.stringify(catalogBox.samplePayload));
  refreshedPayload.catalog_status = { source: "remote", updated_at: "2026-12-22T01:02:03Z", stale: false, refreshing: false, last_error: "" };
  refreshedPayload.catalog.services = refreshedPayload.catalog.services.map((spec) => spec.key === "modelscope"
    ? { ...spec, reading_default_model: "Qwen/Qwen4-Plus", reading_suggested_models: ["Qwen/Qwen4-Plus"] }
    : spec);
  let refreshCalls = 0;
  catalogBox.setFetchResponder(async (url, init) => {
    if (url !== "/api/settings/model-catalog/refresh") return null;
    refreshCalls += 1;
    assert.equal(init.method, "POST", "catalog refresh uses POST");
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({
        ok: true,
        changed: true,
        message: "模型目录已更新",
        catalog_status: refreshedPayload.catalog_status,
        state: refreshedPayload,
      }),
    };
  });
  triggerNode(catalogBtn, "click");
  for (let i = 0; i < 12; i += 1) await Promise.resolve();
  assert.equal(refreshCalls, 1, "refresh button hits /api/settings/model-catalog/refresh once");
  const catalogStatusAfter = catalogBox.byId.get("apiCatalogStatus");
  assert.match(catalogStatusAfter.textContent, /模型目录：官网最新/, "status shows remote source after refresh");
  assert.match(catalogStatusAfter.textContent, /更新于/, "status shows update time");
  assert.equal(catalogBox.windowObj.APISettings.hasUnsavedChanges(), true, "unsaved draft remains dirty after refresh");
  const catalogReadingInputAfter = walkNodes(catalogBox.byId.get("apiSettingsReadingPanel"), (n) => n.tagName === "INPUT" && n.attributes.list === "apiReadingModels-modelscope")[0];
  assert.equal(catalogReadingInputAfter.value, "Qwen/Dirty-Unsaved", "unsaved draft value is preserved");
  assert.match(catalogBox.windowObj.APISettings._test.state.lastStatusMessage, /未保存的改动已保留/, "status explains draft was kept");

  console.log("unified API settings window checks: OK");
})();
