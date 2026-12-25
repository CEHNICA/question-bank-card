// 统一 API 配置与密钥管理前端模块（全站唯一入口：凭据池 + 读题模型 + 解题与标签 AI）
// 设计原则：
// 1. 服务商目录、默认值、凭据计数、解题与读题配置全部由单一接口 GET/POST /api/settings/api-config 驱动；
// 2. 任何时候只在一个宿主容器内就地渲染，不在页面与弹窗之间搬运 DOM 节点，杜绝表单状态错乱；
// 3. 密钥查看采用统一的 60 秒自动隐藏组件，严格本机同源、切后台/关闭立即清零明文；
// 4. 所有改动统一收敛到一个「保存全部 API 配置」动作和一套未保存离开守卫。
(function () {
  "use strict";

  const MINIMAX_PLANS = [
    ["auto", "自动适应（推荐）"],
    ["plus", "Token Plan · Plus"],
    ["max", "Token Plan · Max"],
    ["ultra", "Token Plan · Ultra"],
    ["payg", "按量付费（Pay-As-You-Go）"],
  ];

  const SECRET_REVEAL_TIMEOUT_MS = 60000;
  const REQUEST_TIMEOUT_MS = 15000;
  const TEST_REQUEST_TIMEOUT_MS = 100000;
  const CREDENTIAL_MASK = "****************";

  const state = {
    host: null,
    mode: "inline", // "inline" | "modal"
    options: {},
    serverData: null,
    draft: null,
    baselineSignature: "",
    loadEpoch: 0,
    loading: false,
    saving: false,
    testingTarget: "", // "" | "reading:<svc>" | "answering"
    catalogRefreshing: false,
    closing: false,
    closeTask: null,
    returnFocus: null,
    lastStatusMessage: "",
    lastStatusTone: "",
    // key -> { value, timerId, pending, error }，key 形如 `${service}:${index}`
    revealedKeys: new Map(),
    revealEpoch: 0,
    // 折叠面板展开态、输入框本地明文查看态与当前会话已测通的读题模型记录
    openDetails: new Map(),
    visibleInputs: new Set(),
    readingVerified: new Map(),
    dom: null,
  };

  /**
   * 构造无 XSS 风险的安全 DOM 节点。
   * @param {string} tag 标签名
   * @param {string} [className] 类名
   * @param {string} [text] 纯文本内容
   * @returns {HTMLElement}
   */
  function createEl(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined && text !== null) node.textContent = String(text);
    return node;
  }

  function showToast(message, tone = "") {
    if (typeof state.options.toast === "function") {
      state.options.toast(message, tone);
      return;
    }
    if (typeof window.showToast === "function") {
      window.showToast(message, tone);
    }
  }

  /**
   * 在文本输入框内按 Enter 时直接触发保存（避开输入法选词与组合键）。
   * @param {HTMLInputElement} input 输入框节点
   */
  function bindEnterToSave(input) {
    input.addEventListener("keydown", (event) => {
      if (!event || event.isComposing || event.keyCode === 229) return;
      if (event.key !== "Enter" || event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return;
      if (typeof event.preventDefault === "function") event.preventDefault();
      if (isMutating()) return;
      if (hasUnsavedChanges()) {
        void save();
      } else {
        showToast("当前配置已是最新，无需保存", "success");
      }
    });
  }

  async function askConfirm(options) {
    if (typeof state.options.confirm === "function") {
      return Boolean(await state.options.confirm(options));
    }
    if (typeof window.confirm === "function") {
      return window.confirm(`${options.title || ""}\n\n${options.text || ""}`.trim());
    }
    return false;
  }

  /**
   * 封装带超时控制与防缓存的同源 JSON 请求。
   * @param {string} url 请求地址
   * @param {object} [options] 请求选项
   */
  async function requestJson(url, { method = "GET", body, timeoutMs = REQUEST_TIMEOUT_MS } = {}) {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), timeoutMs);
    const headers = { Accept: "application/json" };
    if (method !== "GET") {
      headers["Content-Type"] = "application/json";
      headers["X-QB-Request"] = "1";
    }
    try {
      const response = await fetch(url, {
        method,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
        cache: "no-store",
        signal: controller.signal,
      });
      const text = await response.text();
      let payload = null;
      try {
        payload = text ? JSON.parse(text) : {};
      } catch {
        payload = null;
      }
      if (!response.ok) {
        // 连接测试在探测失败时返回 HTTP 409 与 { ok: false, message, state }，
        // 若仅读取 payload.error 会把真实诊断信息吞掉，只剩「请求失败（HTTP 409）」。
        const message = (payload && (payload.error || payload.message)) || `请求失败（HTTP ${response.status}）`;
        const err = new Error(message);
        err.status = response.status;
        err.payload = payload;
        throw err;
      }
      if (!payload || typeof payload !== "object") {
        throw new Error("服务返回了无效的配置数据");
      }
      return payload;
    } catch (error) {
      if (error && error.name === "AbortError") {
        throw new Error("请求超时，请检查本地服务后重试");
      }
      throw error;
    } finally {
      window.clearTimeout(timer);
    }
  }

  function parseAccountsInput(raw) {
    return String(raw || "")
      .split(/[;\n\r]+/)
      .map((item) => item.trim())
      .filter(Boolean);
  }

  /**
   * 归一化中转站 / 其他兼容服务的接口地址：
   * 去掉末尾斜杠与误粘贴的 /chat/completions；只填了域名时自动补 /v1。
   * @param {string} raw 用户输入的地址
   * @returns {string}
   */
  function normalizeRelayBaseUrl(raw) {
    let value = String(raw || "").trim();
    if (!value) return "";
    value = value
      .replace(/\/+$/, "")
      .replace(/\/chat\/completions$/i, "")
      .replace(/\/+$/, "");
    const match = /^https?:\/\/[^/]+(\/.*)?$/i.exec(value);
    if (match && (!match[1] || match[1] === "/")) value += "/v1";
    return value;
  }

  function cloneDraftFromServer(data) {
    const reading = data.reading || {};
    const answering = data.answering || {};
    const credentials = data.credentials || {};
    const services = data.catalog?.services || [];
    const credDraft = {};
    for (const spec of services) {
      const info = credentials[spec.key] || { configured: false, count: 0 };
      credDraft[spec.key] = {
        input: "",
        clear: false,
        configured: Boolean(info.configured),
        count: Number(info.count || 0),
      };
    }

    const answerProfiles = {};
    for (const name of data.catalog?.answer_order || []) {
      const existing = answering.provider_profiles?.[name];
      const spec = services.find((item) => item.key === name);
      const defaults = spec?.answer_defaults || {};
      answerProfiles[name] = {
        model: existing?.model ?? defaults.model ?? "",
        base_url: existing?.base_url ?? defaults.base_url ?? "",
        supports_images: Boolean(existing?.supports_images ?? defaults.supports_images ?? false),
        thinking: Boolean(existing?.thinking ?? defaults.thinking ?? true),
        reasoning_effort: existing?.reasoning_effort || "high",
      };
    }
    if (answering.provider && answerProfiles[answering.provider]) {
      answerProfiles[answering.provider] = {
        model: answering.model ?? answerProfiles[answering.provider].model,
        base_url: answering.base_url ?? answerProfiles[answering.provider].base_url,
        supports_images: Boolean(answering.supports_images),
        thinking: Boolean(answering.thinking),
        reasoning_effort: answering.reasoning_effort || "high",
      };
    }

    const bgFeature = Array.isArray(data.features)
      ? data.features.find((item) => item && item.key === "auto_tag_background")
      : null;
    const autoRouteFeature = Array.isArray(data.features)
      ? data.features.find((item) => item && item.key === "ai_auto_route")
      : null;

    return {
      reading: {
        primary: reading.primary || "minimax_m3",
        models: { ...(reading.models || {}) },
        plans: { minimax: reading.plans?.minimax || "auto" },
        testConsent: false,
        testResult: "",
        testTone: "",
      },
      credentials: credDraft,
      answering: {
        mode: "api",
        provider: answering.provider || "deepseek",
        profiles: answerProfiles,
        features: {
          ai_answer: Boolean(answering.features?.ai_answer),
          knowledge_tags: Boolean(answering.features?.knowledge_tags),
        },
        autoTagBackground: Boolean(bgFeature?.enabled),
        autoRoute: Boolean(autoRouteFeature?.enabled),
        on_intake: {
          answer: Boolean(answering.on_intake?.answer),
        },
        testConsent: false,
        testResult: "",
        testTone: "",
      },
    };
  }

  /**
   * 计算影响后端状态的干净草稿签名，用于准确判定「是否有未保存修改」。
   * 注意：纯 UI 测试勾选框与临时提示文案不计入未保存变更，避免点测试框误触发离开拦截。
   */
  function draftDirtySignature(draft) {
    if (!draft) return "";
    const credChanges = {};
    for (const [key, item] of Object.entries(draft.credentials || {})) {
      if (item.clear) credChanges[key] = "clear";
      else if (String(item.input || "").trim()) credChanges[key] = item.input;
    }
    return JSON.stringify({
      reading: {
        primary: draft.reading.primary,
        models: draft.reading.models,
        plans: draft.reading.plans,
      },
      credentials: credChanges,
      answering: {
        mode: draft.answering.mode,
        provider: draft.answering.provider,
        profiles: draft.answering.profiles,
        features: draft.answering.features,
        autoTagBackground: Boolean(draft.answering.autoTagBackground),
        autoRoute: Boolean(draft.answering.autoRoute),
        on_intake: draft.answering.on_intake,
      },
    });
  }

  function hasUnsavedChanges() {
    if (!state.draft || !state.baselineSignature) return false;
    return draftDirtySignature(state.draft) !== state.baselineSignature;
  }

  function isMutating() {
    return Boolean(state.saving || state.testingTarget || state.catalogRefreshing);
  }

  function formatCatalogTime(value) {
    const text = String(value || "").trim();
    if (!text) return "";
    const date = new Date(text);
    if (Number.isNaN(date.getTime())) return text;
    try {
      return date.toLocaleString("zh-CN", {
        hour12: false,
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
      });
    } catch {
      return text;
    }
  }

  function catalogStatusText(info) {
    const data = info && typeof info === "object" ? info : {};
    const sourceLabels = { remote: "官网最新", cache: "本地缓存", bundled: "安装包内置" };
    let text = `模型目录：${sourceLabels[data.source] || "安装包内置"}`;
    const time = formatCatalogTime(data.updated_at || data.fetched_at);
    if (time) text += ` · 更新于 ${time}`;
    if (data.refreshing) text += " · 正在刷新";
    else if (data.stale && data.source !== "bundled") text += " · 待刷新";
    if (data.last_error) text += " · 上次刷新失败";
    return text;
  }

  async function refreshModelCatalog() {
    if (state.catalogRefreshing) return false;
    const hadDraft = hasUnsavedChanges();
    state.catalogRefreshing = true;
    state.lastStatusMessage = "正在从官网刷新模型目录…";
    state.lastStatusTone = "";
    renderContent();
    try {
      const result = await requestJson("/api/settings/model-catalog/refresh", {
        method: "POST",
        timeoutMs: TEST_REQUEST_TIMEOUT_MS,
      });
      if (result.state) {
        state.serverData = result.state;
        updateStepTracks(result.state);
        if (!hadDraft) {
          state.draft = cloneDraftFromServer(result.state);
          state.baselineSignature = draftDirtySignature(state.draft);
        }
      }
      const baseMessage = result.message || "模型目录已是最新";
      state.lastStatusMessage = hadDraft
        ? `${baseMessage}；未保存的改动已保留，请核对所选模型。`
        : baseMessage;
      state.lastStatusTone = "is-success";
      showToast(baseMessage, "success");
      return true;
    } catch (error) {
      state.lastStatusMessage = error.message || "模型目录刷新失败";
      state.lastStatusTone = "is-error";
      if (state.serverData) {
        state.serverData = {
          ...state.serverData,
          catalog_status: {
            ...(state.serverData.catalog_status || {}),
            last_error: state.lastStatusMessage,
          },
        };
      }
      showToast(state.lastStatusMessage, "error");
      return false;
    } finally {
      state.catalogRefreshing = false;
      renderContent();
    }
  }

  function hideSecretEntry(entryKey) {
    const item = state.revealedKeys.get(entryKey);
    if (!item) return;
    if (item.timerId) window.clearTimeout(item.timerId);
    state.revealedKeys.delete(entryKey);
    const [service, indexStr] = entryKey.split(":");
    const row = state.host?.querySelector?.(`[data-secret-row="${service}:${indexStr}"]`);
    if (row) {
      const code = row.querySelector(".credential-secret-text");
      const btn = row.querySelector(".credential-reveal-btn");
      if (code) code.textContent = CREDENTIAL_MASK;
      if (btn) btn.textContent = "查看";
    }
  }

  function hideSecrets() {
    state.revealEpoch += 1;
    for (const key of Array.from(state.revealedKeys.keys())) {
      hideSecretEntry(key);
    }
    state.visibleInputs.clear();
    if (state.dom?.inputRows) {
      for (const row of state.dom.inputRows.values()) {
        if (row.input) row.input.type = "password";
        if (row.toggleBtn) {
          row.toggleBtn.textContent = "显示";
          row.toggleBtn.setAttribute("aria-pressed", "false");
          row.toggleBtn.setAttribute("aria-label", "显示正在输入的 " + row.label + " 密钥");
        }
      }
    }
  }

  /**
   * 记忆 <details> 折叠面板的展开态，避免交互重绘时意外收起。
   * @param {HTMLDetailsElement} detailsEl 折叠节点
   * @param {string} key 状态键
   * @param {boolean} defaultOpen 初始默认是否展开
   */
  function wireDetailsPersistence(detailsEl, key, defaultOpen = false, refs = null) {
    const stored = state.openDetails.get(key);
    detailsEl.open = stored !== undefined ? stored : Boolean(defaultOpen);
    if (refs?.detailsByKey) refs.detailsByKey.set(key, detailsEl);
    detailsEl.addEventListener("toggle", () => {
      if (detailsEl.isConnected === false) return;
      state.openDetails.set(key, Boolean(detailsEl.open));
      if (!detailsEl.open && key === "more-credentials") hideSecrets();
    });
  }

  function flashAnchorElement(el) {
    if (!el || !el.classList || typeof el.classList.add !== "function") return;
    el.classList.remove("api-anchor-flash");
    void el.offsetWidth;
    el.classList.add("api-anchor-flash");
    if (typeof window !== "undefined" && typeof window.setTimeout === "function") {
      window.setTimeout(() => {
        el.classList?.remove?.("api-anchor-flash");
      }, 1400);
    }
  }

  function scrollToTarget(targetId, { openDetailsKey = "", focusInputId = "" } = {}) {
    const cleanId = String(targetId || "").replace(/^#/, "").trim();
    if (openDetailsKey) {
      state.openDetails.set(openDetailsKey, true);
      const detailsEl = state.dom?.detailsByKey?.get?.(openDetailsKey);
      if (detailsEl) detailsEl.open = true;
    }
    const targetEl = cleanId ? document.getElementById(cleanId) : null;
    const focusEl = focusInputId ? document.getElementById(focusInputId) : null;
    const scrollNode = focusEl || targetEl;
    if (scrollNode && typeof scrollNode.scrollIntoView === "function") {
      scrollNode.scrollIntoView({ behavior: "smooth", block: "center" });
    }
    if (targetEl) {
      const highlightNode = typeof targetEl.closest === "function"
        ? (targetEl.closest(".credential-card, .credential-service") || targetEl)
        : targetEl;
      flashAnchorElement(highlightNode);
    }
    if (focusEl && !focusEl.disabled && typeof focusEl.focus === "function") {
      focusEl.focus({ preventScroll: true });
    }
    return Boolean(scrollNode);
  }

  function focusServiceKeyInput(serviceKey) {
    const key = String(serviceKey || "").trim();
    if (!key) return false;
    const inputId = `apiKeyInput-${key}`;
    const inMore = Boolean(state.dom?.moreCredentialKeys?.has?.(key));
    return scrollToTarget(inputId, {
      openDetailsKey: inMore ? "more-credentials" : "",
      focusInputId: inputId,
    });
  }

  async function toggleSecretReveal(service, index) {
    const entryKey = `${service}:${index}`;
    if (state.revealedKeys.has(entryKey)) {
      hideSecretEntry(entryKey);
      return;
    }
    // 同一时间只明文展示一条，避免满屏明文
    hideSecrets();
    const row = state.host?.querySelector?.(`[data-secret-row="${service}:${index}"]`);
    const btn = row?.querySelector?.(".credential-reveal-btn");
    const code = row?.querySelector?.(".credential-secret-text");
    if (btn) btn.disabled = true;
    const revealEpoch = state.revealEpoch;
    try {
      const data = await requestJson("/api/settings/api-config/key/reveal", {
        method: "POST",
        body: { service, index },
      });
      if (revealEpoch !== state.revealEpoch || (row && row.isConnected === false)) return;
      const timerId = window.setTimeout(() => hideSecretEntry(entryKey), SECRET_REVEAL_TIMEOUT_MS);
      state.revealedKeys.set(entryKey, { value: data.key || "", timerId });
      if (code) code.textContent = data.key || "";
      if (btn) btn.textContent = "隐藏";
    } catch (error) {
      if (revealEpoch === state.revealEpoch) showToast(error.message || "无法读取已保存的密钥", "error");
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  function serviceEffectiveState(serviceKey) {
    const cred = state.draft?.credentials?.[serviceKey];
    const isMineru = serviceKey === "mineru";
    if (!cred) return { configured: false, count: 0, label: "未配置", pending: false };
    const newAccounts = parseAccountsInput(cred.input);
    if (newAccounts.length > 0) {
      return { configured: true, count: newAccounts.length, label: `待保存 · ${newAccounts.length} 个${isMineru ? " Token" : "密钥"}`, pending: true };
    }
    if (cred.clear) {
      return { configured: false, count: 0, label: "密钥池待清空", pending: true };
    }
    if (cred.configured && cred.count > 0) {
      return { configured: true, count: cred.count, label: `已保存 · ${cred.count} 个${isMineru ? " Token" : "密钥"}`, pending: false };
    }
    return { configured: false, count: 0, label: "未配置", pending: false };
  }

  function updateStepTracks(data) {
    if (!data) return;
    const mineruStep = document.getElementById("apiStepTrack-mineru");
    if (mineruStep && data.credentials?.mineru) {
      const mineruReady = Boolean(data.credentials.mineru.configured);
      mineruStep.className = mineruReady ? "done" : "todo";
      const mineruText = mineruStep.querySelector?.(".api-step-state");
      if (mineruText) mineruText.textContent = mineruReady ? "已配置" : "还没配";
    }

    const readerStep = document.getElementById("apiStepTrack-reader");
    if (readerStep && data.reading) {
      const visionSpecs = (data.catalog?.services || []).filter((spec) => spec.roles?.includes("reading"));
      const activeSpec = visionSpecs.find((spec) => spec.engine === data.reading.primary);
      const assistantMode = Boolean(data.reading.assistant_mode || data.reading.primary === "assistant");
      const ready = Boolean(data.reading?.readiness?.ready);
      readerStep.className = ready || assistantMode ? "done" : "todo";
      const readerText = readerStep.querySelector?.(".api-step-state");
      if (readerText) {
        if (assistantMode) {
          readerText.textContent = "AI 助手";
        } else if (activeSpec) {
          const verifiedModel = state.readingVerified.get(activeSpec.key);
          const savedModel = data.reading.models?.[activeSpec.key] ?? activeSpec.reading_default_model ?? "";
          if (verifiedModel !== undefined && verifiedModel === savedModel) {
            readerText.textContent = `${activeSpec.label} 已测通`;
          } else if (ready) {
            readerText.textContent = `${activeSpec.label}（已填密钥）`;
          } else {
            readerText.textContent = "还没配";
          }
        } else {
          readerText.textContent = ready ? (data.reading?.readiness?.label || "已配置") : "还没配";
        }
      }
    }

    const ansStep = document.getElementById("apiStepTrack-answers");
    if (ansStep && data.answering) {
      const ans = data.answering;
      const ready = Boolean(ans.ready);
      ansStep.className = ready ? "done" : "todo";
      const text = ansStep.querySelector?.(".api-step-state");
      if (text) {
        if (ans.mode === "assistant") text.textContent = "AI 助手";
        else if (ans.verified) text.textContent = `${ans.provider || "独立 API"} 已测通`;
        else if (ans.configured) text.textContent = "待测试连接";
        else text.textContent = "未配置";
      }
    }
  }

  function activeReadingContext(data, draft) {
    const visionServices = (data?.catalog?.services || []).filter((spec) => spec.roles?.includes("reading"));
    const activeSpec = visionServices.find((spec) => spec.engine === draft?.reading?.primary) || null;
    const isAssistant = !activeSpec || draft?.reading?.primary === "assistant";
    if (isAssistant) {
      return { activeSpec: null, isAssistant: true, hasKey: false, model: "", verified: false };
    }
    const st = serviceEffectiveState(activeSpec.key);
    const model = draft.reading.models[activeSpec.key] ?? activeSpec.reading_default_model ?? "";
    const verifiedModel = state.readingVerified.get(activeSpec.key);
    const planMatches = activeSpec.key !== "minimax" ||
      draft.reading.plans.minimax === (data?.reading?.plans?.minimax || "auto");
    const syncedIntakeVerified = Boolean(
      state.intakeConfig?.ready &&
      state.intakeConfig.synced_from === "reading" &&
      state.intakeConfig.provider === activeSpec.key &&
      (!state.intakeConfig.model || state.intakeConfig.model === model)
    );
    const verified = Boolean(
      st.configured && !st.pending && planMatches &&
      ((verifiedModel !== undefined && verifiedModel === model) || syncedIntakeVerified)
    );
    return { activeSpec, isAssistant: false, hasKey: st.configured, pending: st.pending, model, verified };
  }

  function readingBadgeState(draft, activeSpec) {
    if (!activeSpec || draft.reading.primary === "assistant") {
      return { tone: "", text: "暂不调用云端" };
    }
    const st = serviceEffectiveState(activeSpec.key);
    if (st.pending) {
      return { tone: "is-pending", text: st.configured ? "待保存密钥" : "待清除密钥" };
    }
    const ctx = activeReadingContext(state.serverData, draft);
    if (ctx.verified) {
      return { tone: "is-ready", text: "已测通 ✓" };
    }
    if (st.configured) {
      return { tone: "is-warn", text: "已填密钥（未测试）" };
    }
    return { tone: "", text: "未配密钥" };
  }

  function answeringMatchesSaved(ansData, draft) {
    const profile = draft.answering.profiles[draft.answering.provider];
    if (!profile || draft.answering.provider !== ansData?.provider ||
        serviceEffectiveState(ansData.provider).pending) return false;
    return profile.model === ansData.model && profile.base_url === ansData.base_url &&
      profile.supports_images === Boolean(ansData.supports_images) &&
      profile.thinking === Boolean(ansData.thinking) &&
      profile.reasoning_effort === (ansData.reasoning_effort || "high");
  }

  function answeringInlineHintText(ansData, matchesSaved) {
    const unverifiedReason = matchesSaved && String(ansData?.unverified_reason || "").trim();
    if (!ansData?.verified && unverifiedReason) {
      return `上次连接校验已失效（${unverifiedReason}）。请核对密钥和模型，再测试一次。`;
    }
    return "测试通过后，就能用这家服务生成答案和标签建议。";
  }

  function answeringBadgeState(data, draft) {
    const ansData = data?.answering || {};
    const ans = draft.answering;
    const st = serviceEffectiveState(ans.provider);
    if (st.pending) {
      return { tone: "is-pending", text: st.configured ? "待保存密钥" : "待清除密钥" };
    }
    if (st.configured && answeringMatchesSaved(ansData, draft) && ans.testTone === "is-error" && ans.testResult) {
      return { tone: "is-warn", text: "测试未通过" };
    }
    if (st.configured && ansData.verified && answeringMatchesSaved(ansData, draft)) {
      return { tone: "is-ready", text: "已测通 ✓" };
    }
    if (st.configured) {
      return { tone: "is-warn", text: "待测试连接" };
    }
    return { tone: "", text: "未配密钥" };
  }

  function modelThinkingPolicy(spec, modelId) {
    const id = String(modelId || "").trim();
    if (!id) return "optional";
    const meta = spec?.model_metadata?.[id];
    if (meta && typeof meta.thinking === "string") return meta.thinking;
    if (spec?.key === "minimax" && /^minimax-m3\.1(?:\b|[-_+.])/i.test(id)) return "required";
    return "optional";
  }

  function buildProviderPicker({ id, group, label, activeLabel, options, activeValue, onSelect, refs }) {
    const details = createEl("details", "api-provider-choice");
    const summary = createEl("summary", "api-provider-summary");
    summary.append(createEl("span", "api-provider-current", label), createEl("strong", "", activeLabel),
      createEl("span", "api-provider-change", "更换"));
    details.append(summary);
    const fieldset = createEl("fieldset", "provider-picker");
    fieldset.id = id;
    fieldset.append(createEl("legend", "api-visually-hidden", label));
    for (const option of options) {
      const row = createEl("label", "provider-option");
      const radio = createEl("input");
      radio.type = "radio";
      radio.name = group;
      radio.id = group + "-" + option.value;
      radio.value = option.value;
      radio.checked = option.value === activeValue;
      radio.disabled = isMutating();
      radio.addEventListener("change", () => {
        const keyboardFocus = Boolean(radio.matches?.(":focus-visible"));
        hideSecrets();
        onSelect(option.value);
        renderContent();
        const newPicker = document.getElementById(id)?.parentElement;
        if (keyboardFocus && newPicker) {
          newPicker.open = true;
          document.getElementById(radio.id)?.focus({ preventScroll: true });
        } else {
          newPicker?.querySelector?.("summary")?.focus({ preventScroll: true });
        }
      });
      const copy = createEl("span", "api-provider-option-copy");
      copy.append(createEl("strong", "", option.label));
      const note = option.key ? serviceEffectiveState(option.key).label : "无需密钥";
      const status = createEl("span", "provider-option-state", note);
      if (option.key) refs.providerStates.push({ key: option.key, status });
      copy.append(status);
      row.append(radio, copy);
      fieldset.append(row);
    }
    details.append(fieldset);
    return details;
  }

  function buildSetupOverview(data, draft, refs) {
    const box = createEl("section", "api-setup-overview");
    box.id = "apiSetupOverview";
    box.setAttribute("aria-label", "快速上手总览");

    const grid = createEl("div", "api-setup-overview-grid");

    const makeCard = ({ stepKey, tag, title, desc, btnText, onAction }) => {
      const card = createEl("div", "api-setup-step");
      card.dataset.setupStep = stepKey;
      const top = createEl("div", "api-setup-step-head");
      top.append(createEl("span", "api-setup-step-tag", tag));
      const badge = createEl("span", "api-state", "");
      top.append(badge);
      const heading = createEl("strong", "api-setup-step-title", title);
      const note = createEl("p", "api-setup-step-desc", desc);
      const btn = createEl("button", "button small quiet api-setup-step-btn", btnText);
      btn.type = "button";
      btn.addEventListener("click", onAction);
      card.append(top, heading, note, btn);
      return { card, badge, note, btn };
    };

    const primary = makeCard({
      stepKey: "primary",
      tag: "步骤 1 · 必选",
      title: "主模型（看图与录题）",
      desc: "选 1 家图文模型填 Key 并测通一次，整页直出录题与单题读图全站生效。",
      btnText: "去配置",
      onAction: () => {
        const ctx = activeReadingContext(state.serverData, state.draft);
        if (ctx.activeSpec && !ctx.hasKey) {
          focusServiceKeyInput(ctx.activeSpec.key);
        } else {
          scrollToTarget("apiSettingsReadingPanel");
        }
      },
    });

    const mineru = makeCard({
      stepKey: "mineru",
      tag: "步骤 2 · 推荐免费",
      title: "MinerU 版面与抠图",
      desc: "为拍照卷/扫描卷提供精准题框与配图定位；不填也能直接纯视觉录题。",
      btnText: "去填写",
      onAction: () => {
        if (!serviceEffectiveState("mineru").configured) {
          scrollToTarget("apiMineruTitle", { focusInputId: "apiKeyInput-mineru" });
        } else {
          scrollToTarget("apiMineruTitle");
        }
      },
    });

    const optional = makeCard({
      stepKey: "optional",
      tag: "进阶 · 按需",
      title: "答案标签 / 独立录题",
      desc: "整页录题默认跟随主模型；如需题库生成答案/标签或单独接中转站再配置。",
      btnText: "查看进阶",
      onAction: () => {
        if (state.intakeConfig && !state.intakeConfig.ready) {
          scrollToTarget("apiIntakeTitle", { openDetailsKey: "intake-override" });
        } else {
          scrollToTarget("credentialAnswerPanel");
        }
      },
    });

    grid.append(primary.card, mineru.card, optional.card);
    box.append(grid);
    refs.overview = { primary, mineru, optional };
    syncSetupOverview(refs);
    return box;
  }

  function syncSetupOverview(refs = state.dom) {
    const ov = refs?.overview;
    if (!ov || !state.draft) return;

    const ctx = activeReadingContext(state.serverData, state.draft);
    if (ctx.isAssistant) {
      ov.primary.badge.className = "api-state is-ready";
      ov.primary.badge.textContent = "已选 AI 助手";
      ov.primary.card.className = "api-setup-step is-done";
      ov.primary.btn.textContent = "更换模型";
    } else if (ctx.pending) {
      ov.primary.badge.className = "api-state is-pending";
      ov.primary.badge.textContent = ctx.hasKey ? "待保存密钥" : "待清除密钥";
      ov.primary.card.className = "api-setup-step";
      ov.primary.btn.textContent = "去保存并测试";
    } else if (ctx.verified) {
      ov.primary.badge.className = "api-state is-ready";
      ov.primary.badge.textContent = `已就绪 · ${ctx.activeSpec.label}`;
      ov.primary.card.className = "api-setup-step is-done";
      ov.primary.btn.textContent = "查看配置";
    } else if (ctx.hasKey) {
      ov.primary.badge.className = "api-state is-warn";
      ov.primary.badge.textContent = `${ctx.activeSpec.label} · 待测试`;
      ov.primary.card.className = "api-setup-step";
      ov.primary.btn.textContent = "去点一次测试";
    } else {
      ov.primary.badge.className = "api-state";
      ov.primary.badge.textContent = "待配置";
      ov.primary.card.className = "api-setup-step";
      ov.primary.btn.textContent = `去填 ${ctx.activeSpec?.label || "主模型"} 密钥`;
    }

    const mineruSt = serviceEffectiveState("mineru");
    if (mineruSt.pending) {
      ov.mineru.badge.className = "api-state is-pending";
      ov.mineru.badge.textContent = mineruSt.configured ? "待保存 Token" : "待清空";
      ov.mineru.card.className = "api-setup-step";
      ov.mineru.btn.textContent = "查看 Token";
    } else if (mineruSt.configured) {
      ov.mineru.badge.className = "api-state is-ready";
      ov.mineru.badge.textContent = `已配置 · ${mineruSt.count} 个`;
      ov.mineru.card.className = "api-setup-step is-done";
      ov.mineru.btn.textContent = "管理 Token";
    } else {
      ov.mineru.badge.className = "api-state";
      ov.mineru.badge.textContent = "可选 · 1000页/天";
      ov.mineru.card.className = "api-setup-step";
      ov.mineru.btn.textContent = "去填 Token";
    }

    const ansBadge = answeringBadgeState(state.serverData, state.draft);
    const ansVerified = ansBadge.tone === "is-ready";
    const intakeCfg = state.intakeConfig;
    const intakeSynced = Boolean(
      intakeCfg?.ready && ctx.activeSpec &&
      (intakeCfg.synced_from === "reading" || intakeCfg.provider === ctx.activeSpec.key)
    );
    if (intakeSynced && ansVerified) {
      ov.optional.badge.className = "api-state is-ready";
      ov.optional.badge.textContent = "录题与解题均就绪";
      ov.optional.card.className = "api-setup-step is-done";
      ov.optional.btn.textContent = "查看进阶";
    } else if (intakeSynced) {
      ov.optional.badge.className = "api-state is-ready";
      ov.optional.badge.textContent = "录题已跟随主模型";
      ov.optional.card.className = "api-setup-step is-done";
      ov.optional.btn.textContent = "配置答案/标签";
    } else if (intakeCfg?.ready) {
      ov.optional.badge.className = "api-state is-ready";
      ov.optional.badge.textContent = "已配独立录题模型";
      ov.optional.card.className = "api-setup-step is-done";
      ov.optional.btn.textContent = "查看进阶";
    } else if (ansVerified) {
      ov.optional.badge.className = "api-state is-ready";
      ov.optional.badge.textContent = "解题已测通";
      ov.optional.card.className = "api-setup-step is-done";
      ov.optional.btn.textContent = "查看进阶";
    } else {
      ov.optional.badge.className = "api-state";
      ov.optional.badge.textContent = "默认跟随主模型";
      ov.optional.card.className = "api-setup-step";
      ov.optional.btn.textContent = "按需查看";
    }
  }

  function buildReadingSection(data, draft, refs) {
    const card = createEl("section", "credential-service api-unified-section");
    card.id = "apiSettingsReadingPanel";
    const head = createEl("div", "credential-service-head");
    const title = createEl("h3", "", "主模型 · 看图与录题");
    const visionServices = (data.catalog?.services || []).filter((spec) => spec.roles?.includes("reading"));
    const activeSpec = visionServices.find((spec) => spec.engine === draft.reading.primary);
    const badgeState = readingBadgeState(draft, activeSpec);
    const badge = createEl("span", `api-state ${badgeState.tone}`, badgeState.text);
    head.append(title, badge);
    card.append(head);

    card.append(createEl("p", "credential-purpose", "核心必选：选 1 家图文模型填密钥并测通一次，整页直出录题、单题识图与公式识别全站生效。"));
    card.append(buildProviderPicker({
      id: "credentialVisionPicker",
      group: "apiUnifiedVisionProvider",
      label: "读题服务",
      activeLabel: activeSpec?.label || "交给 AI 助手",
      options: [
        ...visionServices.map((spec) => ({ key: spec.key, label: spec.label, value: spec.engine })),
        { value: "assistant", label: "交给 AI 助手" },
      ],
      activeValue: draft.reading.primary,
      onSelect(value) {
        draft.reading.primary = value;
        draft.reading.testConsent = false;
        draft.reading.testResult = "";
      },
      refs,
    }));

    refs.readingBadge = badge;
    refs.readingActiveSpec = activeSpec || null;

    if (activeSpec) {
      card.append(renderCredentialCard(activeSpec, draft, refs, { inline: true }));
      const currentModel = draft.reading.models[activeSpec.key] ?? activeSpec.reading_default_model ?? "";
      const advanced = createEl("details", "settings-advanced api-answer-advanced");
      wireDetailsPersistence(
        advanced,
        `reading-advanced:${activeSpec.key}`,
        Boolean(currentModel && currentModel !== activeSpec.reading_default_model)
      );
      advanced.append(createEl("summary", "", `读题模型（${currentModel || "默认"}）`));

      const modelRow = createEl("label", "model-id-field");
      modelRow.append(createEl("span", "", `${activeSpec.label} 读题模型名称`));
      const listId = `apiReadingModels-${activeSpec.key}`;
      const datalist = createEl("datalist");
      datalist.id = listId;
      for (const m of activeSpec.reading_suggested_models || []) {
        const opt = document.createElement("option");
        opt.value = m;
        datalist.append(opt);
      }
      const input = createEl("input");
      input.type = "text";
      input.setAttribute("list", listId);
      input.autocomplete = "off";
      input.spellcheck = false;
      input.value = currentModel;
      input.placeholder = activeSpec.reading_default_model || "填写视觉模型 ID";
      input.disabled = isMutating();
      input.addEventListener("input", () => {
        draft.reading.models[activeSpec.key] = input.value.trim();
        syncDirtyIndicator();
      });
      bindEnterToSave(input);
      modelRow.append(input, datalist);
      advanced.append(modelRow);

      if (activeSpec.key === "minimax") {
        const planLabel = createEl("label", "model-id-field");
        planLabel.append(createEl("span", "", "MiniMax 会员档位（决定并发上限）"));
        const select = createEl("select");
        select.disabled = isMutating();
        for (const [val, text] of MINIMAX_PLANS) {
          const opt = document.createElement("option");
          opt.value = val;
          opt.textContent = text;
          select.append(opt);
        }
        select.value = draft.reading.plans.minimax || "auto";
        select.addEventListener("change", () => {
          draft.reading.plans.minimax = select.value;
          syncDirtyIndicator();
        });
        planLabel.append(select);
        advanced.append(planLabel);
      }
      card.append(advanced);

      // 读题连接测试（明确确认才发送合成图；未填密钥时先引导去填密钥）
      const hasKey = serviceEffectiveState(activeSpec.key).configured;
      const probeBox = createEl("div", "credential-connection-test");
      const consentLabel = createEl("label", "credential-consent");
      const consentBox = createEl("input");
      consentBox.type = "checkbox";
      consentBox.checked = draft.reading.testConsent;
      consentBox.disabled = isMutating() || !hasKey;
      consentBox.addEventListener("change", () => {
        draft.reading.testConsent = consentBox.checked;
        syncDirtyIndicator();
      });
      consentLabel.append(consentBox, createEl("span", "", "允许发 1 张合成图测试（耗微量额度；测通后自动同步用于整页录题）"));

      const actions = createEl("div", "credential-connection-actions");
      const dirty = hasUnsavedChanges();
      const testBtn = createEl(
        "button",
        "button small",
        state.testingTarget === `reading:${activeSpec.key}`
          ? "正在测试…"
          : dirty
            ? `保存并测试 ${activeSpec.label} 看图连接`
            : `测试 ${activeSpec.label} 看图连接`
      );
      testBtn.type = "button";
      testBtn.disabled = isMutating() || !hasKey || !draft.reading.testConsent;
      testBtn.addEventListener("click", () => {
        void runConnectionTest("reading", activeSpec.key);
      });
      const resultSpan = createEl("span", "settings-save-result");
      resultSpan.setAttribute("role", "status");
      actions.append(testBtn, resultSpan);
      probeBox.append(consentLabel, actions);
      card.append(probeBox);
      refs.readingProbe = {
        resultSpan,
        serviceKey: activeSpec.key,
        label: activeSpec.label,
        probeBox,
        consentBox,
        testBtn,
      };
    } else {
      card.append(createEl("p", "settings-footnote", "切题后可直接原图审核或交由 AI 助手读取。"));
    }
    return card;
  }

  function renderCredentialCard(spec, draft, refs, { inline = false } = {}) {
    const cred = draft.credentials[spec.key];
    const keyLabel = spec.key === "mineru" ? "Token" : "密钥";
    const card = createEl("article", inline ? "api-inline-key" : "credential-service api-service-card");
    card.dataset.service = spec.key;
    const head = createEl("div", "credential-service-head api-key-head");
    const title = createEl("label", "api-key-label", inline ? keyLabel : spec.label);
    title.htmlFor = "apiKeyInput-" + spec.key;
    head.append(title);
    if (!inline) {
      const badge = createEl("span", "api-state");
      head.append(badge);
      refs.serviceCards.set(spec.key, badge);
    }
    if (spec.signup) {
      const link = createEl("a", "api-signup-link", spec.key === "mineru" ? "获取 Token ↗" : "获取密钥 ↗");
      link.href = spec.signup;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      head.append(link);
    }
    card.append(head);

    // 已保存密钥行（按 count 渲染 0..N 行；子节点顺序受 test_credential_saved_keys.js 契约保护）
    if (cred.configured && cred.count > 0 && !cred.clear) {
      const ul = createEl("ul", "credential-saved-list");
      ul.setAttribute("aria-label", `${spec.label} 已保存的 ${keyLabel}`);
      for (let idx = 0; idx < cred.count; idx++) {
        const li = createEl("li", "credential-saved-row");
        li.dataset.secretRow = `${spec.key}:${idx}`;
        const entryKey = `${spec.key}:${idx}`;
        const revealed = state.revealedKeys.get(entryKey);
        const idxLabel = createEl("span", "credential-saved-index", `#${idx + 1}`);
        const code = createEl("code", "credential-secret-text", revealed ? revealed.value : CREDENTIAL_MASK);
        const toggleBtn = createEl("button", "button small quiet credential-reveal-btn", revealed ? "隐藏" : "查看");
        toggleBtn.type = "button";
        toggleBtn.addEventListener("click", () => {
          void toggleSecretReveal(spec.key, idx);
        });
        li.append(idxLabel, code, toggleBtn);
        ul.append(li);
      }
      card.append(ul);
    }

    // 输入新密钥（保持 apiKeyInput-mineru 在 mineruCard 内 3 层深度契约不变）
    const inputId = `apiKeyInput-${spec.key}`;
    const isInputVisible = state.visibleInputs.has(spec.key);
    const inputWrap = createEl("div", "api-secret-input-wrap");
    const input = createEl("input");
    input.id = inputId;
    input.type = isInputVisible ? "text" : "password";
    input.autocomplete = "off";
    input.setAttribute("autocapitalize", "off");
    input.setAttribute("autocorrect", "off");
    input.spellcheck = false;
    input.dataset.lpignore = "true";
    input.dataset["1pIgnore"] = "true";
    input.placeholder = cred.configured && !cred.clear
      ? `粘贴新${keyLabel}替换，回车保存`
      : `粘贴${keyLabel}，回车即可保存`;
    input.value = cred.input;
    input.disabled = isMutating();
    input.addEventListener("input", () => {
      cred.input = input.value;
      if (input.value.trim()) cred.clear = false;
      syncDirtyIndicator();
    });
    bindEnterToSave(input);

    const visToggleBtn = createEl("button", "button small api-secret-toggle", isInputVisible ? "隐藏" : "显示");
    visToggleBtn.type = "button";
    visToggleBtn.disabled = isMutating();
    visToggleBtn.setAttribute("aria-pressed", isInputVisible ? "true" : "false");
    visToggleBtn.setAttribute("aria-label", `${isInputVisible ? "隐藏" : "显示"}正在输入的 ${spec.label} 密钥`);
    visToggleBtn.addEventListener("click", () => {
      const nextVisible = !state.visibleInputs.has(spec.key);
      if (nextVisible) state.visibleInputs.add(spec.key);
      else state.visibleInputs.delete(spec.key);
      input.type = nextVisible ? "text" : "password";
      visToggleBtn.textContent = nextVisible ? "隐藏" : "显示";
      visToggleBtn.setAttribute("aria-pressed", nextVisible ? "true" : "false");
      visToggleBtn.setAttribute("aria-label", (nextVisible ? "隐藏" : "显示") + "正在输入的 " + spec.label + " 密钥");
    });
    inputWrap.append(input, visToggleBtn);
    refs.inputRows.set(spec.key, { input, toggleBtn: visToggleBtn, label: spec.label });
    card.append(inputWrap);

    const foot = createEl("div", "api-key-foot");
    const help = createEl("span", "api-key-help", cred.configured
      ? `多条用 ; 分隔，填写并保存将替换原${keyLabel}`
      : `支持多条用 ; 分隔，自动轮换备用`);
    help.id = `${inputId}-help`;
    input.setAttribute("aria-describedby", help.id);
    foot.append(help);

    if (cred.configured) {
      const clearBtn = createEl("button", "api-inline-clear credential-delete", cred.clear ? "撤销清空" : "清空");
      clearBtn.type = "button";
      clearBtn.disabled = isMutating();
      clearBtn.addEventListener("click", () => {
        cred.clear = !cred.clear;
        if (cred.clear) cred.input = "";
        renderContent();
      });
      foot.append(clearBtn);
    }
    card.append(foot);

    return card;
  }

  function buildMineruSection(spec, draft, refs) {
    const section = createEl("section", "credential-service api-unified-section api-mineru-card");
    section.setAttribute("aria-labelledby", "apiMineruTitle");
    const description = createEl("div", "api-mineru-copy");
    const heading = createEl("div", "credential-service-head");
    const title = createEl("h3", "", "MinerU 版面与抠图");
    title.id = "apiMineruTitle";
    const badge = createEl("span", "api-state");
    heading.append(title, badge);
    description.append(heading,
      createEl("p", "credential-purpose", "可选（每天 1000 页免费）：为拍照卷、扫描卷提供精准题框与配图定位；不填也能直接纯视觉录题。"));
    section.append(description, renderCredentialCard(spec, draft, refs, { inline: true }));
    refs.serviceCards.set(spec.key, badge);
    return section;
  }

  function buildIntakeSection(data, draft, refs) {
    const section = createEl("section", "credential-service api-unified-section api-intake-card");
    section.setAttribute("aria-labelledby", "apiIntakeTitle");
    const heading = createEl("div", "credential-service-head");
    const title = createEl("h3", "", "录题推理引擎（进阶覆盖）");
    title.id = "apiIntakeTitle";
    const badge = createEl("span", "api-state", "正在查看…");
    badge.id = "intakeEngineBadge";
    heading.append(title, badge);
    section.append(
      heading,
      createEl("p", "credential-purpose", "测通上方「主模型」后会自动同步用于整页直出录题，通常无需重复配置；仅在想单独换推理模型或接中转站时再展开调整。")
    );

    const overrideDetails = createEl("details", "api-intake-override");
    overrideDetails.id = "intakeOverrideDetails";
    overrideDetails.open = state.openDetails.has("intake-override")
      ? Boolean(state.openDetails.get("intake-override"))
      : true;
    if (refs?.detailsByKey) refs.detailsByKey.set("intake-override", overrideDetails);
    overrideDetails.addEventListener("toggle", () => {
      if (overrideDetails.isConnected === false) return;
      if (overrideDetails._autoOpenPending !== undefined && Boolean(overrideDetails.open) === overrideDetails._autoOpenPending) {
        overrideDetails._autoOpenPending = undefined;
        return;
      }
      overrideDetails._autoOpenPending = undefined;
      state.openDetails.set("intake-override", Boolean(overrideDetails.open));
    });
    const overrideSummary = createEl("summary", "api-intake-override-summary");
    overrideSummary.id = "intakeOverrideSummary";
    const overrideSummaryText = createEl("span", "api-intake-override-text", "展开选择独立录题模型或中转站");
    const overrideSummaryAction = createEl("span", "api-intake-override-toggle", "自定义 / 展开");
    overrideSummary.append(overrideSummaryText, overrideSummaryAction);
    overrideDetails.append(overrideSummary);

    const grid = createEl("div", "api-dual-brain-grid is-single");

    // 深度推理引擎
    const slowCol = createEl("div", "api-brain-pane");
    const slowHead = createEl("div", "api-brain-pane-head");
    slowHead.append(createEl("strong", "", "独立录题推理模型"), createEl("span", "api-brain-pane-tag", "整页直出 / 中转站覆盖"));
    slowCol.append(slowHead);

    const slowFields = createEl("div", "api-compact-fields");
    const engineRow = createEl("label", "model-id-field");
    engineRow.append(createEl("span", "", "服务商"));
    const select = createEl("select");
    select.id = "intakeEngineSelect";
    engineRow.append(select);

    const modelRow = createEl("label", "model-id-field");
    modelRow.append(createEl("span", "", "模型"));
    const datalist = createEl("datalist");
    datalist.id = "intakeModelList";
    const modelInput = createEl("input");
    modelInput.id = "intakeModelInput";
    modelInput.setAttribute("list", "intakeModelList");
    modelInput.setAttribute("autocomplete", "off");
    modelRow.append(modelInput, datalist);

    // 只有「其他兼容服务（中转站）」才需要自己填接口地址；官方服务固定走官方地址。
    const baseUrlRow = createEl("label", "model-id-field");
    baseUrlRow.append(createEl("span", "", "接口地址（Base URL）"));
    const baseUrlInput = createEl("input");
    baseUrlInput.id = "intakeBaseUrlInput";
    baseUrlInput.type = "text";
    baseUrlInput.setAttribute("autocomplete", "off");
    baseUrlInput.spellcheck = false;
    baseUrlInput.placeholder = "例如 https://你的中转站域名/v1";
    baseUrlInput.addEventListener("blur", () => {
      const normalized = normalizeRelayBaseUrl(baseUrlInput.value);
      if (normalized !== baseUrlInput.value) baseUrlInput.value = normalized;
      if (state.intakeConfig && (state.intakeConfig.provider || "") === "custom") {
        state.intakeConfig = { ...state.intakeConfig, base_url: normalized };
      }
    });
    baseUrlRow.append(baseUrlInput);
    baseUrlRow.hidden = true;
    slowFields.append(engineRow, modelRow, baseUrlRow);

    const testBtn = createEl("button", "button small", "保存并测试");
    testBtn.type = "button";
    testBtn.id = "intakeEngineTest";
    const followMainBtn = createEl("button", "button small quiet api-key-jump-btn", "跟随主模型并测试");
    followMainBtn.type = "button";
    followMainBtn.id = "intakeFollowMainBtn";
    followMainBtn.hidden = true;
    followMainBtn.addEventListener("click", () => {
      void followMainIntakeModel();
    });
    const jumpKeyBtn = createEl("button", "button small quiet api-key-jump-btn", "去填写密钥 ↓");
    jumpKeyBtn.type = "button";
    jumpKeyBtn.id = "intakeJumpKeyBtn";
    jumpKeyBtn.hidden = true;
    jumpKeyBtn.addEventListener("click", () => {
      const prov = select.value || state.intakeConfig?.provider || "";
      if (prov) focusServiceKeyInput(prov);
    });
    const status = createEl("span", "settings-save-result", "");
    status.id = "intakeEngineStatus";
    status.setAttribute("role", "status");
    const actions = createEl("div", "api-intake-actions");
    actions.append(testBtn, followMainBtn, jumpKeyBtn, status);

    slowCol.append(slowFields, actions);
    grid.append(slowCol);
    overrideDetails.append(grid);
    refs.intake = {
      select,
      modelInput,
      datalist,
      baseUrlRow,
      baseUrlInput,
      testBtn,
      followMainBtn,
      jumpKeyBtn,
      badge,
      status,
      overrideDetails,
      overrideSummaryText,
    };

    select.addEventListener("change", () => {
      const entry = (state.intakeEngines || []).find((item) => item.provider === select.value);
      if (entry) modelInput.value = entry.default_model || "";
      fillIntakeModelList(select.value);
      const custom = select.value === "custom";
      if (baseUrlRow) baseUrlRow.hidden = !custom;
      if (!custom && baseUrlInput) baseUrlInput.value = "";
      updateIntakeStatus();
    });
    modelInput.addEventListener("input", () => {
      updateIntakeStatus();
    });
    testBtn.addEventListener("click", () => { void testIntakeEngine(); });

    section.append(overrideDetails);
    if (state.intakeConfig && state.intakeEngines) fillIntakeSection(refs.intake);
    else void loadIntakeConfig();
    return section;
  }

  async function followMainIntakeModel() {
    const refs = state.dom?.intake;
    if (!refs || isMutating()) return;
    const ctx = activeReadingContext(state.serverData, state.draft);
    if (!ctx.activeSpec || !ctx.hasKey) return;
    if (hasUnsavedChanges()) {
      const ok = await save();
      if (!ok) return;
    }
    const latestRefs = state.dom?.intake;
    if (!latestRefs) return;
    latestRefs.select.value = ctx.activeSpec.key;
    fillIntakeModelList(ctx.activeSpec.key, latestRefs);
    latestRefs.modelInput.value = ctx.model || ctx.activeSpec.reading_default_model || "";
    if (latestRefs.baseUrlRow) latestRefs.baseUrlRow.hidden = true;
    if (latestRefs.baseUrlInput) latestRefs.baseUrlInput.value = "";
    await testIntakeEngine();
  }

  function fillIntakeModelList(provider, refs = state.dom?.intake) {
    if (!refs) return;
    const models = state.intakeModels?.[provider] || [];
    refs.datalist.replaceChildren(...models.map((name) => {
      const option = createEl("option");
      option.value = name;
      return option;
    }));
  }

  function fillIntakeSection(refs = state.dom?.intake) {
    if (!refs || !state.intakeConfig) return;
    refs.select.replaceChildren(...(state.intakeEngines || []).map((engine) => {
      const option = createEl("option");
      option.value = engine.provider;
      const liveConfigured = state.draft?.credentials?.[engine.provider]
        ? serviceEffectiveState(engine.provider).configured
        : Boolean(engine.available);
      option.textContent = engine.label + (liveConfigured || engine.provider === state.intakeConfig.provider ? "" : "（缺少 Key）");
      return option;
    }));
    refs.select.value = state.intakeConfig.provider;
    refs.modelInput.value = state.intakeConfig.model || "";
    const custom = state.intakeConfig.provider === "custom";
    if (refs.baseUrlRow) refs.baseUrlRow.hidden = !custom;
    if (refs.baseUrlInput) refs.baseUrlInput.value = custom ? (state.intakeConfig.base_url || "") : "";
    fillIntakeModelList(state.intakeConfig.provider, refs);
    updateIntakeStatus(refs);
  }

  function updateIntakeStatus(refs = state.dom?.intake, message = "", tone = "") {
    if (!refs) return;
    const config = state.intakeConfig;
    const selectedProv = String(refs.select?.value || config?.provider || "");
    const selectedEng = (state.intakeEngines || []).find((item) => item.provider === selectedProv);
    const hasKey = selectedProv && state.draft?.credentials?.[selectedProv]
      ? serviceEffectiveState(selectedProv).configured
      : selectedEng
        ? Boolean(selectedEng.available)
        : Boolean(config?.key_configured);
    const sameProvider = Boolean(config && selectedProv === config.provider);
    const baseUrlValue = refs.baseUrlInput ? normalizeRelayBaseUrl(refs.baseUrlInput.value) : "";
    const needsBaseUrl = selectedProv === "custom" && !baseUrlValue;
    const readingCtx = activeReadingContext(state.serverData, state.draft);
    const syncedWithMain = Boolean(
      config && sameProvider && config.ready && readingCtx.activeSpec &&
      (config.synced_from === "reading" || config.provider === readingCtx.activeSpec.key)
    );
    if (message) {
      refs.status.textContent = message;
      refs.status.className = `settings-save-result ${tone}`;
    } else if (!config) {
      refs.status.textContent = "";
    } else if (!hasKey) {
      refs.status.textContent = "这个引擎还没有可用的 Key，请先填写。";
      refs.status.className = "settings-save-result is-error";
    } else if (needsBaseUrl) {
      refs.status.textContent = "请填写中转站接口地址（Base URL），例如 https://你的中转站域名/v1。";
      refs.status.className = "settings-save-result is-error";
    } else if (!sameProvider || !config.ready) {
      refs.status.textContent = "模型已填写，尚未测试。点「保存并测试」。";
      refs.status.className = "settings-save-result";
    } else {
      refs.status.textContent = syncedWithMain
        ? `已与主模型同步 · ${config.resolved_model || config.model}`
        : `已测试 · ${config.resolved_model || config.model}`;
      refs.status.className = "settings-save-result is-ok";
    }
    if (refs.followMainBtn) {
      const readingEngineAvailable = Boolean(
        readingCtx.activeSpec &&
        readingCtx.hasKey &&
        (state.intakeEngines || []).some((item) => item.provider === readingCtx.activeSpec.key)
      );
      const currentInputModel = String(refs.modelInput?.value || "").trim();
      const differsFromMain = Boolean(
        readingCtx.activeSpec &&
        (selectedProv !== readingCtx.activeSpec.key || (readingCtx.model && currentInputModel !== readingCtx.model))
      );
      const showFollow = Boolean(readingEngineAvailable && (!config?.ready || differsFromMain));
      refs.followMainBtn.hidden = !showFollow;
      if (showFollow) {
        refs.followMainBtn.textContent = `跟随主模型（${readingCtx.activeSpec.label}）并测试`;
      }
    }
    if (refs.jumpKeyBtn) {
      const needKey = Boolean(selectedProv && !hasKey);
      refs.jumpKeyBtn.hidden = !needKey;
      if (needKey) {
        refs.jumpKeyBtn.textContent = `去填写 ${selectedEng?.label || selectedProv} 密钥 ↓`;
      }
    }
    if (refs.badge) {
      refs.badge.textContent = !config
        ? "正在查看…"
        : (sameProvider && config.ready)
          ? (syncedWithMain ? "已跟随主模型 ✓" : "已测试 ✓")
          : hasKey
            ? (needsBaseUrl ? "缺地址" : "未测试")
            : "缺 Key";
      refs.badge.className = `api-state ${sameProvider && config?.ready ? "is-ready" : config && (!hasKey || needsBaseUrl) ? "is-error" : ""}`.trim();
    }
    if (refs.overrideSummaryText) {
      const provLabel = selectedEng?.label || selectedProv || "未选择";
      const modelLabel = config?.resolved_model || config?.model || refs.modelInput?.value || "";
      if (syncedWithMain) {
        refs.overrideSummaryText.textContent = `已与主模型同步 · ${provLabel}${modelLabel ? ` / ${modelLabel}` : ""}（点此可单独换模型或中转站）`;
      } else if (sameProvider && config?.ready) {
        refs.overrideSummaryText.textContent = `独立录题模型 · ${provLabel}${modelLabel ? ` / ${modelLabel}` : ""}`;
      } else {
        refs.overrideSummaryText.textContent = "展开选择独立录题模型或中转站";
      }
    }
    if (refs.overrideDetails && !state.openDetails.has("intake-override")) {
      const desiredOpen = !syncedWithMain;
      if (refs.overrideDetails.open !== desiredOpen) {
        refs.overrideDetails._autoOpenPending = desiredOpen;
        refs.overrideDetails.open = desiredOpen;
      }
    }
    syncSetupOverview();
    if (state.dom?.readingBadge) {
      const rb = readingBadgeState(state.draft, state.dom.readingActiveSpec);
      state.dom.readingBadge.className = `api-state ${rb.tone}`;
      state.dom.readingBadge.textContent = rb.text;
    }
  }

  async function loadIntakeConfig() {
    if (state.intakeConfig && state.intakeEngines) {
      fillIntakeSection(state.dom?.intake);
      return;
    }
    try {
      const payload = await requestJson("/api/intake-agent/config");
      state.intakeConfig = payload.config || null;
      state.intakeEngines = payload.engines || [];
      state.intakeModels = payload.models || {};
      fillIntakeSection(state.dom?.intake);
    } catch (error) {
      updateIntakeStatus(state.dom?.intake, error.message || "读取录题推理配置失败", "is-error");
    }
  }

  async function testIntakeEngine() {
    const refs = state.dom?.intake;
    if (!refs || isMutating()) return;
    const isCustom = refs.select.value === "custom";
    if (isCustom && refs.baseUrlInput) {
      refs.baseUrlInput.value = normalizeRelayBaseUrl(refs.baseUrlInput.value);
    }
    state.testingTarget = "intake";
    refs.testBtn.disabled = true;
    refs.select.disabled = true;
    refs.modelInput.disabled = true;
    if (refs.baseUrlInput) refs.baseUrlInput.disabled = true;
    updateIntakeStatus(refs, "正在测试连接…");
    try {
      const payload = await requestJson("/api/intake-agent/config", {
        method: "POST",
        body: {
          action: "test",
          provider: refs.select.value,
          model: refs.modelInput.value.trim(),
          base_url: isCustom && refs.baseUrlInput ? refs.baseUrlInput.value.trim() : "",
        },
        timeoutMs: 120000,
      });
      state.intakeConfig = payload.config || null;
      state.intakeEngines = payload.engines || state.intakeEngines;
      state.intakeModels = payload.models || state.intakeModels;
      fillIntakeSection(refs);
      showToast("录题推理模型已测试通过");
    } catch (error) {
      updateIntakeStatus(refs, error.message || "测试失败", "is-error");
    } finally {
      state.testingTarget = "";
      refs.testBtn.disabled = false;
      refs.select.disabled = false;
      refs.modelInput.disabled = false;
      if (refs.baseUrlInput) refs.baseUrlInput.disabled = false;
    }
  }

  function buildCredentialsSection(data, draft, refs) {
    const section = createEl("section", "credential-service api-unified-section api-extra-services");
    section.id = "apiSettingsCredentialPanel";
    const services = data.catalog?.services || [];
    const otherServices = services.filter((spec) => !refs.inputRows.has(spec.key));
    if (otherServices.length > 0) {
      const more = createEl("details", "api-more-credentials");
      wireDetailsPersistence(more, "more-credentials", false, refs);
      const savedCount = otherServices.filter((spec) => draft.credentials[spec.key]?.configured).length;
      const summary = createEl("summary");
      const title = createEl("span", "api-detail-copy");
      title.append(
        createEl("strong", "", "更多服务商 API 密钥"),
        createEl("small", "", "慢脑 / 快脑 / 备用服务共用，粘贴后按回车即可保存")
      );
      summary.append(title);
      if (savedCount) summary.append(createEl("span", "api-state", savedCount + " 家已保存"));
      more.append(summary);
      const grid = createEl("div", "api-credential-grid");
      for (const spec of otherServices) {
        refs.moreCredentialKeys?.add(spec.key);
        grid.append(renderCredentialCard(spec, draft, refs));
      }
      more.append(grid);
      section.append(more);
    }
    return section;
  }

  function findRecommendedAnswerService(data, draft) {
    const services = data.catalog?.services || [];
    const candidates = services.filter((spec) => spec.roles?.includes("answering") &&
      spec.key !== draft.answering.provider && serviceEffectiveState(spec.key).configured);
    return candidates.find((spec) => spec.engine === draft.reading.primary) || candidates[0];
  }

  function buildAnsweringSection(data, draft, refs) {
    const panel = createEl("section", "credential-service api-unified-section");
    panel.id = "credentialAnswerPanel";
    const ansData = data.answering || {};
    const ans = draft.answering;

    const head = createEl("div", "credential-service-head");
    const title = createEl("h3", "", "答案与标签建议（可选）");
    const badgeState = answeringBadgeState(data, draft);
    const badge = createEl("span", `api-state ${badgeState.tone}`, badgeState.text);
    head.append(title, badge);
    panel.append(head);
    refs.answeringBadge = badge;

    panel.append(createEl("p", "credential-purpose", "按需开启：在题库生成参考答案与考点标签；同服务商自动共用上方密钥，未开开关不消耗额度。"));
    const activeProviderConfigured = serviceEffectiveState(ans.provider).configured;

    // 功能开关区（主开关 + 缩进子开关）
    const switchesBox = createEl("div", "api-answering-switches");
    const answerSwitch = createSwitchRow(
      "AI 参考答案",
      `开启后可在题库内生成参考答案${typeof ansData.backlog?.missing_answer === "number" ? `（当前缺答案 ${ansData.backlog.missing_answer} 题）` : ""}`,
      ans.features.ai_answer,
      (checked) => {
        ans.features.ai_answer = checked;
        if (!checked) ans.on_intake.answer = false;
        renderContent();
      }
    );
    const intakeSwitch = createSwitchRow(
      "新入库题目自动排入生成参考答案",
      "仅在开启上方「AI 参考答案」时生效",
      ans.on_intake.answer,
      (checked) => {
        ans.on_intake.answer = checked;
        syncDirtyIndicator();
      },
      !ans.features.ai_answer
    );
    intakeSwitch.className = "settings-switch api-sub-switch";
    const kSummary = ansData.knowledge || {};
    const tagSwitch = createSwitchRow(
      "AI 标签建议",
      kSummary.total ? `按正式题库标签目录建议（共 ${kSummary.chapters || 0} 章 ${kSummary.total} 个考点）` : "从正式题库标签目录筛选建议考点，点一下即可采纳",
      ans.features.knowledge_tags,
      (checked) => {
        ans.features.knowledge_tags = checked;
        if (!checked) ans.autoTagBackground = false;
        renderContent();
      }
    );
    const bgTagSwitch = createSwitchRow(
      "无标签题目后台自动慢跑",
      "开启后，后台低优先级并行为还没打标签的题目生成候选建议；你在工作台点单题会立刻插队到最前",
      ans.autoTagBackground,
      (checked) => {
        ans.autoTagBackground = checked;
        syncDirtyIndicator();
      },
      !ans.features.knowledge_tags
    );
    bgTagSwitch.className = "settings-switch api-sub-switch";
    const poolProviders = (data.catalog?.answer_order || []).filter((key) => serviceEffectiveState(key).configured);
    const poolLabels = poolProviders
      .map((key) => (data.catalog?.services || []).find((spec) => spec.key === key)?.label || key)
      .join(" · ");
    const poolTotalKeys = poolProviders.reduce((sum, key) => sum + (serviceEffectiveState(key).count || 0), 0);
    const autoRouteHint = poolProviders.length
      ? `当前池子已配 ${poolProviders.length} 家 / ${poolTotalKeys} 个账号（${poolLabels}）；哪家有额度或未限流就自动走哪家`
      : "开启后，填过密钥的服务商自动加入 API 池，限流、拥堵或额度耗尽时自动切到下一家";
    const autoRouteSwitch = createSwitchRow(
      "自动路由（多免费 API 池）",
      autoRouteHint,
      ans.autoRoute,
      (checked) => {
        ans.autoRoute = checked;
        syncDirtyIndicator();
      }
    );
    switchesBox.append(answerSwitch, intakeSwitch, tagSwitch, bgTagSwitch, autoRouteSwitch);
    const featureDetails = createEl("details", "settings-advanced api-answer-advanced");
    wireDetailsPersistence(featureDetails, "answering-features");
    featureDetails.append(createEl("summary", "", "答案与标签功能开关"), switchesBox);

    {
      const answerServices = (data.catalog?.answer_order || []).map(
        (key) => (data.catalog?.services || []).find((spec) => spec.key === key)
      ).filter(Boolean);

      const activeSpec = answerServices.find((spec) => spec.key === ans.provider);
      panel.append(buildProviderPicker({
        id: "credentialAnswerPicker",
        group: "apiAnswerProvider",
        label: "解题服务",
        activeLabel: activeSpec?.label || ans.provider,
        options: answerServices.map((spec) => ({ key: spec.key, label: spec.label, value: spec.key })),
        activeValue: ans.provider,
        onSelect(value) {
          ans.provider = value;
          ans.testConsent = false;
          ans.testResult = "";
        },
        refs,
      }));
      if (activeSpec && refs.inputRows.has(activeSpec.key)) {
        const sharedRow = createEl("div", "api-shared-key");
        const edit = createEl("button", "button small quiet", "查看密钥池");
        edit.type = "button";
        edit.disabled = isMutating();
        edit.addEventListener("click", () => {
          const input = refs.inputRows.get(activeSpec.key).input;
          input.scrollIntoView?.({ block: "nearest" });
          input.focus?.({ preventScroll: true });
        });
        sharedRow.append(createEl("span", "", "与看图读题共用 " + activeSpec.label + " 密钥池"), edit);
        panel.append(sharedRow);
      } else if (activeSpec) {
        panel.append(renderCredentialCard(activeSpec, draft, refs, { inline: true }));
      }

      const recommended = !activeProviderConfigured && findRecommendedAnswerService(data, draft);
      if (recommended) {
        const reuse = createEl("button", "button small quiet api-quick-reuse", "改用已配置的 " + recommended.label);
        reuse.type = "button";
        reuse.disabled = isMutating();
        reuse.addEventListener("click", () => {
          hideSecrets();
          ans.provider = recommended.key;
          ans.testConsent = false;
          ans.testResult = "";
          renderContent();
          document.getElementById("credentialAnswerPicker")?.parentElement?.querySelector?.("summary")?.focus();
        });
        panel.append(reuse);
      }

      const profile = ans.profiles[ans.provider] || {
        model: "",
        base_url: "",
        supports_images: false,
        thinking: true,
      };

      const advanced = createEl("details", "settings-advanced api-answer-advanced");
      wireDetailsPersistence(
        advanced,
        `answering-advanced:${ans.provider}`,
        ans.provider === "custom" || ans.provider === "doubao" || !profile.model
      );
      advanced.append(createEl("summary", "", `解题模型（${profile.model || "未填写"}）`));

      const modelField = createEl("label", "model-id-field");
      modelField.append(createEl("span", "", ans.provider === "doubao" ? "火山方舟 Endpoint ID（以 ep- 开头）" : "模型 ID"));
      const ansModelListId = `apiAnswerModels-${ans.provider}`;
      const ansDatalist = createEl("datalist");
      ansDatalist.id = ansModelListId;
      for (const m of activeSpec?.answer_suggested_models || activeSpec?.reading_suggested_models || []) {
        const opt = document.createElement("option");
        opt.value = m;
        ansDatalist.append(opt);
      }
      const modelInput = createEl("input");
      modelInput.type = "text";
      modelInput.setAttribute("list", ansModelListId);
      modelInput.autocomplete = "off";
      modelInput.spellcheck = false;
      modelInput.value = profile.model;
      modelInput.placeholder = ans.provider === "doubao" ? "例如 ep-20250101xxxxxx-yyyy" : "填写服务商控制台的模型 ID";
      modelInput.disabled = isMutating();
      let syncThinkingLock = () => {};
      modelInput.addEventListener("input", () => {
        profile.model = modelInput.value.trim();
        syncThinkingLock();
        syncDirtyIndicator();
      });
      bindEnterToSave(modelInput);
      modelField.append(modelInput, ansDatalist);
      advanced.append(modelField);

      const baseField = createEl("label", "model-id-field");
      baseField.append(createEl("span", "", "API 服务地址（Base URL）"));
      const baseInput = createEl("input");
      baseInput.type = "text";
      baseInput.autocomplete = "off";
      baseInput.spellcheck = false;
      baseInput.value = profile.base_url;
      baseInput.placeholder = ans.provider === "custom" ? "例如 https://你的中转站域名/v1" : "";
      baseInput.readOnly = ans.provider !== "custom";
      baseInput.disabled = isMutating();
      baseInput.addEventListener("input", () => {
        profile.base_url = baseInput.value.trim();
        syncDirtyIndicator();
      });
      baseInput.addEventListener("blur", () => {
        if (ans.provider !== "custom") return;
        const normalized = normalizeRelayBaseUrl(baseInput.value);
        if (normalized !== baseInput.value) baseInput.value = normalized;
        if (profile.base_url !== normalized) {
          profile.base_url = normalized;
          syncDirtyIndicator();
        }
      });
      bindEnterToSave(baseInput);
      baseField.append(baseInput);
      advanced.append(baseField);
      if (ans.provider === "custom") {
        advanced.append(createEl(
          "p",
          "settings-footnote api-relay-hint",
          "用中转站：接口地址通常以 /v1 结尾（不要带 /chat/completions）；密钥填中转站发给你的 Key，与官方 Key 不通用。"
        ));
      }

      const capsBox = createEl("div", "api-answering-switches");
      const defaultThinkingHint = "关闭可加快响应；部分仅支持思考的模型需保持开启";
      const thinkingRequired = modelThinkingPolicy(activeSpec, profile.model) === "required";
      const thinkingRow = createSwitchRow(
        "启用深度思考（Thinking）",
        thinkingRequired ? "该模型思考不可关闭" : defaultThinkingHint,
        thinkingRequired || Boolean(profile.thinking),
        (checked) => {
          if (modelThinkingPolicy(activeSpec, profile.model) === "required") {
            profile.thinking = true;
            syncThinkingLock();
            return;
          }
          profile.thinking = checked;
          syncDirtyIndicator();
        },
        thinkingRequired
      );
      syncThinkingLock = () => {
        const required = modelThinkingPolicy(activeSpec, profile.model) === "required";
        const switchInput = thinkingRow._switchInput || thinkingRow.querySelector("input");
        const hintEl = thinkingRow._hintEl || thinkingRow.querySelector("small");
        if (required) {
          profile.thinking = true;
          if (switchInput) {
            switchInput.checked = true;
            switchInput.disabled = true;
          }
          if (hintEl) hintEl.textContent = "该模型思考不可关闭";
        } else {
          if (switchInput) switchInput.disabled = isMutating();
          if (hintEl) hintEl.textContent = defaultThinkingHint;
        }
      };
      capsBox.append(
        createSwitchRow("支持看图输入", "勾选后向该模型附带题目原图或配图", Boolean(profile.supports_images), (checked) => {
          profile.supports_images = checked;
          syncDirtyIndicator();
        }),
        thinkingRow
      );
      advanced.append(capsBox);
      panel.append(advanced);

      // 独立解题连接测试（未填密钥时先引导填写，禁止空发请求）
      const probeBox = createEl("div", "credential-connection-test");
      const inlineHint = createEl("p", "api-inline-hint");
      probeBox.append(inlineHint);

      const consentLabel = createEl("label", "credential-consent");
      const consentBox = createEl("input");
      consentBox.type = "checkbox";
      consentBox.checked = ans.testConsent;
      consentBox.disabled = isMutating() || !activeProviderConfigured;
      consentBox.addEventListener("change", () => {
        ans.testConsent = consentBox.checked;
        syncDirtyIndicator();
      });
      consentLabel.append(consentBox, createEl("span", "", "允许发 1 道合成题测试（耗微量额度）"));
      const actions = createEl("div", "credential-connection-actions");
      const dirty = hasUnsavedChanges();
      const testBtn = createEl(
        "button",
        "button small",
        state.testingTarget === "answering"
          ? "正在测试…"
          : dirty
            ? "保存并测试解题连接"
            : "测试解题连接"
      );
      testBtn.type = "button";
      testBtn.disabled = isMutating() || !activeProviderConfigured || !ans.testConsent;
      testBtn.addEventListener("click", () => {
        void runConnectionTest("answering", ans.provider);
      });
      const resSpan = createEl("span", "settings-save-result");
      resSpan.setAttribute("role", "status");
      actions.append(testBtn, resSpan);
      probeBox.append(consentLabel, actions);
      panel.append(probeBox);
      refs.answeringProbe = {
        resultSpan: resSpan,
        probeBox,
        inlineHint,
        consentBox,
        testBtn,
      };
    }

    panel.append(featureDetails);
    return panel;
  }

  function createSwitchRow(title, hint, checked, onChange, disabled = false) {
    const label = createEl("label", "settings-switch");
    const textWrap = createEl("span");
    textWrap.append(createEl("strong", "", title));
    let hintEl = null;
    if (hint) {
      hintEl = createEl("small", "", hint);
      textWrap.append(hintEl);
    }
    const input = createEl("input");
    input.type = "checkbox";
    input.setAttribute("role", "switch");
    input.checked = Boolean(checked);
    input.disabled = disabled || isMutating();
    input.addEventListener("change", () => onChange(input.checked));
    label.append(textWrap, input);
    label._switchInput = input;
    label._hintEl = hintEl;
    return label;
  }

  function syncDirtyIndicator() {
    if (!state.dom || !state.draft) return;
    const dirty = hasUnsavedChanges();
    const {
      footer,
      saveBtn,
      discardBtn,
      dirtyTag,
      serviceCards,
      providerStates,
      statusMsg,
      readingBadge,
      readingActiveSpec,
      readingProbe,
      answeringBadge,
      answeringProbe,
    } = state.dom;

    for (const [key, badge] of serviceCards) {
      const st = serviceEffectiveState(key);
      const tone = st.pending ? "is-pending" : st.configured ? "is-ready" : "";
      badge.className = "api-state " + tone;
      badge.textContent = st.label;
    }
    for (const { key, status } of providerStates) status.textContent = serviceEffectiveState(key).label;
    if (readingBadge) {
      const rb = readingBadgeState(state.draft, readingActiveSpec);
      readingBadge.className = `api-state ${rb.tone}`;
      readingBadge.textContent = rb.text;
    }
    if (readingProbe) {
      const hasKey = serviceEffectiveState(readingProbe.serviceKey).configured;
      const reading = state.draft.reading;
      const saved = state.serverData.reading || {};
      const matchesSaved = hasKey && !serviceEffectiveState(readingProbe.serviceKey).pending &&
        reading.primary === saved.primary && reading.models[readingProbe.serviceKey] === saved.models?.[readingProbe.serviceKey] &&
        (readingProbe.serviceKey !== "minimax" || reading.plans.minimax === (saved.plans?.minimax || "auto"));
      readingProbe.resultSpan.textContent = matchesSaved ? reading.testResult : "";
      readingProbe.resultSpan.className = `settings-save-result ${matchesSaved ? reading.testTone : ""}`;
      readingProbe.probeBox.hidden = !hasKey;
      readingProbe.consentBox.disabled = isMutating() || !hasKey;
      readingProbe.testBtn.disabled = isMutating() || !hasKey || !state.draft.reading.testConsent;
      readingProbe.testBtn.textContent = state.testingTarget === `reading:${readingProbe.serviceKey}`
        ? "正在测试…"
        : dirty
          ? `保存并测试 ${readingProbe.label} 看图连接`
          : `测试 ${readingProbe.label} 看图连接`;
    }

    const ans = state.draft.answering;
    const ansHasKey = serviceEffectiveState(ans.provider).configured;
    if (answeringBadge) {
      const ab = answeringBadgeState(state.serverData, state.draft);
      answeringBadge.className = `api-state ${ab.tone}`;
      answeringBadge.textContent = ab.text;
    }
    if (answeringProbe) {
      const ansServer = state.serverData?.answering || {};
      const matchesSaved = ansHasKey && answeringMatchesSaved(ansServer, state.draft);
      const verified = matchesSaved && ansServer.verified && !(ans.testTone === "is-error" && ans.testResult);
      answeringProbe.resultSpan.textContent = matchesSaved ? (ans.testResult ||
        (verified ? `已测通（模型：${ansServer.resolved_model || ansServer.model}）` : "")) : "";
      answeringProbe.resultSpan.className = `settings-save-result ${matchesSaved && ans.testResult ? ans.testTone : verified ? "is-success" : ""}`;
      answeringProbe.inlineHint.textContent = answeringInlineHintText(ansServer, matchesSaved);
      answeringProbe.probeBox.hidden = !ansHasKey;
      answeringProbe.inlineHint.hidden = !ansHasKey || verified || (matchesSaved && Boolean(ans.testResult));
      answeringProbe.consentBox.disabled = isMutating() || !ansHasKey;
      answeringProbe.testBtn.disabled = isMutating() || !ansHasKey || !ans.testConsent;
      answeringProbe.testBtn.textContent = state.testingTarget === "answering"
        ? "正在测试…"
        : dirty
          ? "保存并测试解题连接"
          : "测试解题连接";
    }

    if (saveBtn) {
      // 没有未保存的改动就不留保存按钮：上面那行「API 配置已保存」已经把话说完了，
      // 旁边再摆一个按钮，只会让人以为还有东西没存。保存中也不留按钮，改由结果行
      // 显示「正在加密保存配置…」。
      saveBtn.hidden = !dirty || state.saving;
      saveBtn.disabled = isMutating();
      saveBtn.textContent = "保存更改";
    }
    if (discardBtn) {
      discardBtn.hidden = !dirty || state.saving;
      discardBtn.disabled = isMutating();
    }
    if (dirtyTag) {
      dirtyTag.hidden = !dirty;
      dirtyTag.textContent = dirty ? "有未保存的改动" : "";
    }
    if (statusMsg) statusMsg.hidden = dirty && state.lastStatusTone === "is-success";
    if (footer) {
      const clean = !dirty && !state.saving;
      footer.className = `credential-actions${dirty ? " is-dirty" : ""}${clean ? " is-clean" : ""}`;
      footer.hidden = state.mode !== "modal" && clean && !state.lastStatusMessage;
    }
    syncSetupOverview();
  }

  function renderContent() {
    if (!state.host) return;
    const activeEl = typeof document !== "undefined" ? document.activeElement : null;
    const activeId = activeEl && activeEl.id && typeof state.host.contains === "function" && state.host.contains(activeEl)
      ? activeEl.id
      : "";

    const root = createEl("div", "credential-ui api-unified-root");
    root.addEventListener("keydown", (event) => {
      if (!event || event.isComposing || event.keyCode === 229) return;
      const key = String(event.key || "").toLowerCase();
      if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && key === "s") {
        if (typeof event.preventDefault === "function") event.preventDefault();
        if (!isMutating() && hasUnsavedChanges()) {
          void save();
        }
      }
    });

    if (state.loading && !state.draft) {
      root.append(createEl("p", "settings-footnote", "正在读取全部 API 与密钥状态…"));
      state.host.replaceChildren(root);
      return;
    }
    if (!state.serverData || !state.draft) {
      const errBox = createEl("div", "credential-service");
      errBox.append(createEl("p", "settings-save-result is-error", state.lastStatusMessage || "未能读取配置"));
      const retry = createEl("button", "button small", "重试加载");
      retry.type = "button";
      retry.addEventListener("click", () => {
        void loadConfig();
      });
      errBox.append(retry);
      root.append(errBox);
      state.host.replaceChildren(root);
      return;
    }

    const refs = {
      providerStates: [],
      serviceCards: new Map(),
      inputRows: new Map(),
      detailsByKey: new Map(),
      moreCredentialKeys: new Set(),
      readingBadge: null,
      readingActiveSpec: null,
      readingProbe: null,
      answeringBadge: null,
      answeringProbe: null,
    };

    const body = createEl("div", "credential-body");
    const intro = createEl("header", "api-settings-intro");
    intro.append(
      createEl("h2", "", "API 配置"),
      createEl("p", "", "只需配 1 家主模型 Key 并测通一次，即可直接开始整页录题与读图；全部密钥仅加密存于本机，粘贴后按回车即可保存。")
    );
    const catalogInfo = state.serverData.catalog_status || {};
    const catalogBar = createEl("div", "api-catalog-bar");
    const catalogStatus = createEl("span", "api-catalog-status", catalogStatusText(catalogInfo));
    catalogStatus.id = "apiCatalogStatus";
    if (catalogInfo.last_error) {
      catalogStatus.title = `上次刷新失败：${catalogInfo.last_error}`;
    }
    const catalogBtn = createEl("button", "button small api-catalog-refresh", state.catalogRefreshing ? "正在刷新…" : "刷新模型目录");
    catalogBtn.id = "apiCatalogRefresh";
    catalogBtn.type = "button";
    catalogBtn.disabled = isMutating() || Boolean(catalogInfo.refreshing);
    catalogBtn.addEventListener("click", () => {
      void refreshModelCatalog();
    });
    catalogBar.append(catalogStatus, catalogBtn);
    intro.append(catalogBar, buildSetupOverview(state.serverData, state.draft, refs));
    const main = createEl("div", "api-purpose-grid");
    main.append(
      buildReadingSection(state.serverData, state.draft, refs),
      buildAnsweringSection(state.serverData, state.draft, refs)
    );
    const mineru = state.serverData.catalog?.services?.find((spec) => spec.key === "mineru");
    const mineruSection = mineru ? buildMineruSection(mineru, state.draft, refs) : null;
    const intakeSection = buildIntakeSection(state.serverData, state.draft, refs);
    const credentialsSection = buildCredentialsSection(state.serverData, state.draft, refs);

    const quickNav = createEl("nav", "api-quick-nav");
    quickNav.id = "apiSettingsQuickNav";
    quickNav.setAttribute("aria-label", "API 配置快捷定位");
    const navItems = [
      ...(mineruSection ? [{ label: "MinerU 版面", target: "apiMineruTitle" }] : []),
      { label: "主模型与答题", target: "apiSettingsReadingPanel" },
      { label: "录题推理覆盖", target: "apiIntakeTitle", openDetailsKey: "intake-override" },
      { label: "全部 API 密钥", target: "apiSettingsCredentialPanel", openDetailsKey: "more-credentials" },
    ];
    for (const item of navItems) {
      const pill = createEl("button", "api-quick-pill", item.label);
      pill.type = "button";
      pill.dataset.jumpTarget = item.target;
      pill.addEventListener("click", () => {
        scrollToTarget(item.target, { openDetailsKey: item.openDetailsKey || "" });
      });
      quickNav.append(pill);
    }
    intro.append(quickNav);

    body.append(intro);
    if (mineruSection) body.append(mineruSection);
    body.append(main, intakeSection, credentialsSection);

    const footer = createEl("footer", "credential-actions");
    const statusMsg = createEl("span", `settings-save-result ${state.lastStatusTone || ""}`, state.lastStatusMessage || "");
    statusMsg.id = "credentialResult";
    statusMsg.setAttribute("role", "status");
    const dirtyTag = createEl("span", "api-dirty-badge");
    dirtyTag.hidden = true;
    const discardBtn = createEl("button", "button quiet", "放弃更改");
    discardBtn.id = "credentialDiscard";
    discardBtn.type = "button";
    discardBtn.hidden = true;
    discardBtn.addEventListener("click", () => {
      void discard();
    });
    const saveBtn = createEl("button", "button primary", "保存更改");
    saveBtn.id = "credentialSave";
    saveBtn.type = "button";
    saveBtn.hidden = true;
    saveBtn.addEventListener("click", () => {
      void save();
    });

    footer.append(statusMsg, dirtyTag, discardBtn, saveBtn);
    if (state.mode === "modal") {
      const cancelBtn = createEl("button", "button", "关闭");
      cancelBtn.id = "credentialCancel";
      cancelBtn.type = "button";
      cancelBtn.disabled = isMutating();
      cancelBtn.addEventListener("click", () => {
        void requestModalClose();
      });
      footer.append(cancelBtn);
    }

    root.append(body, footer);
    state.host.replaceChildren(root);
    state.dom = { ...refs, footer, saveBtn, discardBtn, statusMsg, dirtyTag };
    syncDirtyIndicator();

    if (activeId) {
      const restored = document.getElementById(activeId);
      if (restored && !restored.disabled && typeof restored.focus === "function") {
        restored.focus({ preventScroll: true });
      }
    }
  }

  async function loadConfig({ preserveDraftIfDirty = false } = {}) {
    const epoch = ++state.loadEpoch;
    state.loading = true;
    renderContent();
    try {
      const data = await requestJson("/api/settings/api-config");
      if (epoch !== state.loadEpoch) return null;
      // A fresh snapshot only contains account counts. It cannot prove a cached probe used the same key.
      state.readingVerified.clear();
      if (state.draft) state.draft.reading.testResult = "";
      state.serverData = data;
      updateStepTracks(data);
      if (!preserveDraftIfDirty || !hasUnsavedChanges()) {
        state.draft = cloneDraftFromServer(data);
        state.baselineSignature = draftDirtySignature(state.draft);
      }
      state.lastStatusMessage = "";
      state.lastStatusTone = "";
      return data;
    } catch (error) {
      if (epoch !== state.loadEpoch) return null;
      state.lastStatusMessage = error.message || "读取配置失败";
      state.lastStatusTone = "is-error";
      return null;
    } finally {
      if (epoch === state.loadEpoch) {
        state.loading = false;
        renderContent();
      }
    }
  }

  function buildSavePayload() {
    const draft = state.draft;
    const credOps = {};
    for (const [service, item] of Object.entries(draft.credentials)) {
      const accounts = parseAccountsInput(item.input);
      if (accounts.length > 0) {
        credOps[service] = { action: "replace", accounts };
      } else if (item.clear) {
        credOps[service] = { action: "clear" };
      } else {
        credOps[service] = { action: "keep" };
      }
    }

    const ans = draft.answering;
    const activeProfile = ans.profiles[ans.provider] || {};
    const activeSpec = (state.serverData?.catalog?.services || []).find((spec) => spec.key === ans.provider);
    const extraProfiles = {};
    for (const [name, profile] of Object.entries(ans.profiles)) {
      if (name !== ans.provider) extraProfiles[name] = { ...profile };
    }

    const payload = {
      credentials: credOps,
      reading: {
        primary: draft.reading.primary,
        models: { ...draft.reading.models },
        plans: { ...draft.reading.plans },
      },
      answering: {
        mode: ans.mode,
        provider: ans.provider,
        model: activeProfile.model ?? "",
        base_url: activeProfile.base_url ?? "",
        supports_images: Boolean(activeProfile.supports_images),
        thinking: modelThinkingPolicy(activeSpec, activeProfile.model) === "required" || Boolean(activeProfile.thinking),
        reasoning_effort: activeProfile.reasoning_effort || "high",
        features: { ...ans.features },
        on_intake: { tags: false, answer: Boolean(ans.on_intake.answer) },
        provider_profiles: extraProfiles,
      },
    };
    return payload;
  }

  async function save() {
    if (!state.draft || isMutating()) return false;
    state.saving = true;
    state.lastStatusMessage = "正在加密保存配置…";
    state.lastStatusTone = "";
    renderContent();
    try {
      const prevBg = Boolean(
        Array.isArray(state.serverData?.features)
          ? state.serverData.features.find((item) => item && item.key === "auto_tag_background")?.enabled
          : false
      );
      const prevAutoRoute = Boolean(
        Array.isArray(state.serverData?.features)
          ? state.serverData.features.find((item) => item && item.key === "ai_auto_route")?.enabled
          : false
      );
      const nextBg = Boolean(state.draft.answering.autoTagBackground);
      const nextAutoRoute = Boolean(state.draft.answering.autoRoute);
      const payload = buildSavePayload();
      const updated = await requestJson("/api/settings/api-config", {
        method: "POST",
        body: payload,
      });
      const featureUpdates = {};
      if (nextBg !== prevBg) featureUpdates.auto_tag_background = nextBg;
      if (nextAutoRoute !== prevAutoRoute) featureUpdates.ai_auto_route = nextAutoRoute;
      if (Object.keys(featureUpdates).length > 0) {
        const featRes = await requestJson("/api/settings/features", {
          method: "POST",
          body: { features: featureUpdates },
        });
        if (featRes && Array.isArray(featRes.features)) {
          updated.features = featRes.features;
        }
      }
      for (const [service, op] of Object.entries(payload.credentials || {})) {
        if (op.action === "replace" || op.action === "clear") {
          state.readingVerified.delete(service);
        }
      }
      const savedModels = payload.reading?.models || {};
      for (const [service, verifiedModel] of Array.from(state.readingVerified.entries())) {
        const spec = updated.catalog?.services?.find((item) => item.key === service);
        const savedModel = savedModels[service] ?? spec?.reading_default_model ?? "";
        if (savedModel !== verifiedModel || (service === "minimax" &&
            payload.reading.plans.minimax !== (state.serverData?.reading?.plans?.minimax || "auto"))) {
          state.readingVerified.delete(service);
        }
      }
      hideSecrets();
      state.serverData = updated;
      if (updated.intake && updated.intake.config) {
        state.intakeConfig = updated.intake.config;
        state.intakeEngines = updated.intake.engines || state.intakeEngines;
        state.intakeModels = updated.intake.models || state.intakeModels;
      }
      state.draft = cloneDraftFromServer(updated);
      state.baselineSignature = draftDirtySignature(state.draft);
      state.lastStatusMessage = updated.message || "API 配置已保存";
      state.lastStatusTone = "is-success";
      updateStepTracks(updated);
      showToast(state.lastStatusMessage, "success");
      if (typeof state.options.onStatusChange === "function") {
        void state.options.onStatusChange(updated);
      }
      document.dispatchEvent(new CustomEvent("api-config-saved", { detail: updated }));
      document.dispatchEvent(new CustomEvent("library-ai-settings-saved", { detail: updated.answering }));
      return true;
    } catch (error) {
      state.lastStatusMessage = error.message || "保存失败，请检查填写内容";
      state.lastStatusTone = "is-error";
      showToast(state.lastStatusMessage, "error");
      return false;
    } finally {
      state.saving = false;
      renderContent();
    }
  }

  async function runConnectionTest(target, service) {
    if (!state.draft || isMutating()) return;
    if (hasUnsavedChanges()) {
      const ok = await save();
      if (!ok) return;
    }
    state.testingTarget = target === "reading" ? `reading:${service}` : "answering";
    renderContent();
    try {
      const res = await requestJson("/api/settings/api-config/test", {
        method: "POST",
        body: target === "reading" ? { target: "reading", service, confirm: true } : { target: "answering", confirm: true },
        timeoutMs: TEST_REQUEST_TIMEOUT_MS,
      });
      if (res.state) {
        state.serverData = res.state;
      }
      if (res.intake && res.intake.config) {
        state.intakeConfig = res.intake.config;
        state.intakeEngines = res.intake.engines || state.intakeEngines;
        state.intakeModels = res.intake.models || state.intakeModels;
        if (res.intake_synced) {
          state.openDetails.delete("intake-override");
        }
      }
      const msg = res.message || (res.ok ? "连接测试通过" : "连接测试未通过");
      if (target === "reading") {
        if (res.ok) {
          const spec = state.serverData?.catalog?.services?.find((item) => item.key === service);
          state.readingVerified.set(service, state.draft.reading.models[service] ?? spec?.reading_default_model ?? "");
        } else {
          state.readingVerified.delete(service);
        }
        state.draft.reading.testResult = msg;
        state.draft.reading.testTone = res.ok ? "is-success" : "is-error";
      } else {
        state.draft.answering.testResult = msg;
        state.draft.answering.testTone = res.ok ? "is-success" : "is-error";
      }
      if (state.serverData) updateStepTracks(state.serverData);
      showToast(msg, res.ok ? "success" : "error");
    } catch (error) {
      if (error && error.payload && error.payload.state) {
        state.serverData = error.payload.state;
      }
      const msg = error.message || "连接测试失败";
      if (target === "reading") {
        state.readingVerified.delete(service);
        state.draft.reading.testResult = msg;
        state.draft.reading.testTone = "is-error";
      } else {
        state.draft.answering.testResult = msg;
        state.draft.answering.testTone = "is-error";
      }
      if (state.serverData) updateStepTracks(state.serverData);
      showToast(msg, "error");
    } finally {
      state.testingTarget = "";
      renderContent();
    }
  }

  async function discard() {
    if (isMutating()) return false;
    hideSecrets();
    if (state.serverData) {
      state.draft = cloneDraftFromServer(state.serverData);
      state.baselineSignature = draftDirtySignature(state.draft);
    }
    state.lastStatusMessage = "";
    state.lastStatusTone = "";
    renderContent();
    return true;
  }

  async function prepareLeave() {
    if (isMutating()) {
      showToast("正在保存或测试 API 配置，请稍候再离开。", "warn");
      return false;
    }
    if (!hasUnsavedChanges()) return true;
    const discardChanges = await askConfirm({
      title: "API 配置还没保存",
      text: "你有尚未保存的密钥、模型或开关改动；离开会放弃本次修改，已保存的配置保持原样。",
      ok: "放弃并离开",
      cancel: "留下继续设置",
      danger: true,
      focusCancel: true,
    });
    if (!discardChanges) return false;
    await discard();
    return true;
  }

  async function requestModalClose() {
    const dialog = document.getElementById("credentialDialog");
    if (!dialog || !dialog.open) return true;
    if (isMutating()) {
      showToast("正在保存或测试，请稍候。", "warn");
      return false;
    }
    if (!hasUnsavedChanges()) {
      hideSecrets();
      dialog.close();
      return true;
    }
    if (state.closing) return false;
    state.closing = true;
    try {
      const saveAndClose = await askConfirm({
        title: "API 配置有未保存改动",
        text: "要保存本次修改，还是放弃改动直接关闭窗口？",
        ok: "保存并关闭",
        cancel: "放弃改动",
      });
      if (saveAndClose) {
        const ok = await save();
        if (!ok) return false;
      } else {
        await discard();
      }
      hideSecrets();
      if (dialog.open) dialog.close();
      return true;
    } finally {
      state.closing = false;
    }
  }

  async function mount(hostElement, options = {}) {
    if (!hostElement) return null;
    if (state.host && state.host !== hostElement) {
      hideSecrets();
      state.host.replaceChildren();
    }
    state.host = hostElement;
    state.mode = options.mode === "modal" ? "modal" : "inline";
    state.options = { ...state.options, ...options };
    return loadConfig({ preserveDraftIfDirty: Boolean(options.preserveDraftIfDirty) });
  }

  async function open(options = {}) {
    const { section = "", ...rest } = options || {};
    state.options = { ...state.options, ...rest };
    const dialog = document.getElementById("credentialDialog");
    const modalBody = document.getElementById("credentialDialogBody");
    if (!dialog || !modalBody) return;
    if (window.location.pathname === "/settings") {
      // 如果已在设置页，直接滚动定位而不重复弹窗
      if (section === "answering") scrollToAnswering();
      return;
    }
    state.returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    hideSecrets();
    if (!dialog.open) dialog.showModal();
    await mount(modalBody, { ...state.options, mode: "modal" });
    if (section === "answering") scrollToAnswering();
  }

  function scrollToAnswering() {
    const target = document.getElementById("credentialAnswerPanel");
    if (target && typeof target.scrollIntoView === "function") {
      target.scrollIntoView({ block: "start" });
    }
  }

  function wireDialogGuards() {
    const dialog = document.getElementById("credentialDialog");
    if (dialog && !dialog.dataset.unifiedWired) {
      dialog.dataset.unifiedWired = "1";
      dialog.addEventListener("cancel", (event) => {
        event.preventDefault();
        void requestModalClose();
      });
      dialog.querySelectorAll("[data-close]").forEach((btn) => {
        btn.addEventListener("click", () => {
          void requestModalClose();
        });
      });
      dialog.addEventListener("close", () => {
        hideSecrets();
        const back = state.returnFocus;
        state.returnFocus = null;
        if (back && typeof back.focus === "function") back.focus({ preventScroll: true });
      });
    }
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) hideSecrets();
    });
    window.addEventListener("pagehide", () => hideSecrets());
  }

  if (typeof document !== "undefined") {
    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", wireDialogGuards, { once: true });
    } else {
      wireDialogGuards();
    }
  }

  window.APISettings = Object.freeze({
    mount,
    open,
    close: requestModalClose,
    refresh: loadConfig,
    refreshCatalog: refreshModelCatalog,
    save,
    discard,
    prepareLeave,
    hasUnsavedChanges,
    isMutating,
    hideSecrets,
    scrollToAnswering,
    scrollToTarget,
    focusServiceKeyInput,
    // 仅供前端单元测试检查核心逻辑
    _test: {
      parseAccountsInput,
      normalizeRelayBaseUrl,
      draftDirtySignature,
      cloneDraftFromServer,
      state,
    },
  });
})();
