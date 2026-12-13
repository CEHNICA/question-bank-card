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

    const compRaw = data.companion && typeof data.companion === "object" ? data.companion : null;
    const compSettings = compRaw?.settings || null;
    const companionDraft = compSettings
      ? {
          dual_mode: compSettings.dual_mode || "dual",
          fast_mode: compSettings.fast_mode || "auto",
          fast_provider: compSettings.fast_provider || "",
          fast_model: compSettings.fast_model || "",
          persona: compSettings.persona || "lively",
          custom_persona_name: compSettings.custom_persona_name || "",
          custom_persona_prompt: compSettings.custom_persona_prompt || "",
        }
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
      companion: companionDraft,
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
      companion: draft.companion
        ? {
            dual_mode: draft.companion.dual_mode,
            fast_mode: draft.companion.fast_mode,
            fast_provider: draft.companion.fast_mode === "custom" ? draft.companion.fast_provider : "",
            fast_model: draft.companion.fast_mode === "custom" ? draft.companion.fast_model : "",
            persona: draft.companion.persona,
            custom_persona_name: draft.companion.custom_persona_name || "",
            custom_persona_prompt: draft.companion.custom_persona_prompt || "",
          }
        : null,
    });
  }

  function hasUnsavedChanges() {
    if (!state.draft || !state.baselineSignature) return false;
    return draftDirtySignature(state.draft) !== state.baselineSignature;
  }

  function isMutating() {
    return Boolean(state.saving || state.testingTarget);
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
  function wireDetailsPersistence(detailsEl, key, defaultOpen = false) {
    const stored = state.openDetails.get(key);
    detailsEl.open = stored !== undefined ? stored : Boolean(defaultOpen);
    detailsEl.addEventListener("toggle", () => {
      if (detailsEl.isConnected === false) return;
      state.openDetails.set(key, Boolean(detailsEl.open));
      if (!detailsEl.open && key === "more-credentials") hideSecrets();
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

  function readingBadgeState(draft, activeSpec) {
    if (!activeSpec || draft.reading.primary === "assistant") {
      return { tone: "", text: "暂不调用云端" };
    }
    const st = serviceEffectiveState(activeSpec.key);
    const currentModel = draft.reading.models[activeSpec.key] ?? activeSpec.reading_default_model ?? "";
    const verifiedModel = state.readingVerified.get(activeSpec.key);
    if (st.pending) {
      return { tone: "is-pending", text: st.configured ? "待保存密钥" : "待清除密钥" };
    }
    const planMatches = activeSpec.key !== "minimax" ||
      draft.reading.plans.minimax === (state.serverData?.reading?.plans?.minimax || "auto");
    if (verifiedModel !== undefined && verifiedModel === currentModel && st.configured && planMatches) {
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

  const ANSWER_SUGGESTED_MODELS = Object.freeze({
    minimax: ["MiniMax-M3.1-Flash-Preview", "MiniMax-M3"],
    deepseek: ["deepseek-chat", "deepseek-reasoner", "deepseek-v4-pro"],
    nvidia: [
      "nvidia/nemotron-3.5-super-vl-120b-a12b",
      "nvidia/nemotron-3-ultra-550b-a55b",
      "nvidia/nemotron-3.5-lightning-30b-a3b",
    ],
    zhipu: ["glm-4.5-flash", "glm-4-flash-250414", "glm-4.6v-flash"],
    openrouter: ["openrouter/free"],
    gemini: ["gemini-2.5-flash", "gemini-2.5-flash-lite", "gemini-2.5-pro"],
    modelscope: ["Qwen/Qwen3.5-35B-A3B", "Qwen/Qwen3.5-122B-A10B", "Qwen/Qwen3.5-397B-A17B", "Qwen/Qwen3.5-27B"],
    siliconflow: ["Qwen/Qwen3-VL-32B-Instruct", "Qwen/Qwen3-VL-30B-A3B-Thinking", "Qwen/Qwen3-VL-30B-A3B-Instruct"],
    opencode_go: ["deepseek-v4.1-flash", "minimax-m3", "qwen3.8-flash", "glm-5.3-flash", "gemini-4-argon"],
  });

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

  function buildReadingSection(data, draft, refs) {
    const card = createEl("section", "credential-service api-unified-section");
    card.id = "apiSettingsReadingPanel";
    const head = createEl("div", "credential-service-head");
    const title = createEl("h3", "", "看图读题");
    const visionServices = (data.catalog?.services || []).filter((spec) => spec.roles?.includes("reading"));
    const activeSpec = visionServices.find((spec) => spec.engine === draft.reading.primary);
    const badgeState = readingBadgeState(draft, activeSpec);
    const badge = createEl("span", `api-state ${badgeState.tone}`, badgeState.text);
    head.append(title, badge);
    card.append(head);

    card.append(createEl("p", "credential-purpose", "识别题图里的文字与公式。"));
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
      consentLabel.append(consentBox, createEl("span", "", "允许发 1 张合成图测试（耗微量额度）"));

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
    const title = createEl("h3", "", "MinerU 自动切题");
    title.id = "apiMineruTitle";
    const badge = createEl("span", "api-state");
    heading.append(title, badge);
    description.append(heading,
      createEl("p", "credential-purpose", "扫描卷、拍照卷自动切题与提图；纯手工切题可不填。"));
    section.append(description, renderCredentialCard(spec, draft, refs, { inline: true }));
    refs.serviceCards.set(spec.key, badge);
    return section;
  }

  function buildIntakeSection(data, draft, refs) {
    const section = createEl("section", "credential-service api-unified-section api-intake-card");
    section.setAttribute("aria-labelledby", "apiIntakeTitle");
    const heading = createEl("div", "credential-service-head");
    const title = createEl("h3", "", "推理与伴学（慢脑 · 快脑）");
    title.id = "apiIntakeTitle";
    const badge = createEl("span", "api-state", "正在查看…");
    badge.id = "intakeEngineBadge";
    heading.append(title, badge);
    section.append(
      heading,
      createEl("p", "credential-purpose", "慢脑用于整卷录题与白板难题深算，快脑用于白板日常秒回；直接共用已填密钥。")
    );

    const grid = createEl("div", draft.companion ? "api-dual-brain-grid" : "api-dual-brain-grid is-single");

    // 左列：慢脑（深度推理引擎）
    const slowCol = createEl("div", "api-brain-pane");
    const slowHead = createEl("div", "api-brain-pane-head");
    slowHead.append(createEl("strong", "", "慢脑 · 深度推理"), createEl("span", "api-brain-pane-tag", "录题 / 难题细算"));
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
    slowFields.append(engineRow, modelRow);

    const testBtn = createEl("button", "button small", "保存并测试");
    testBtn.type = "button";
    testBtn.id = "intakeEngineTest";
    const status = createEl("span", "settings-save-result", "");
    status.id = "intakeEngineStatus";
    status.setAttribute("role", "status");
    const actions = createEl("div", "api-intake-actions");
    actions.append(testBtn, status);

    slowCol.append(slowFields, actions);
    grid.append(slowCol);
    refs.intake = { select, modelInput, datalist, testBtn, badge, status };

    select.addEventListener("change", () => {
      const entry = (state.intakeEngines || []).find((item) => item.provider === select.value);
      if (entry) modelInput.value = entry.default_model || "";
      fillIntakeModelList(select.value);
      updateIntakeStatus();
    });
    testBtn.addEventListener("click", () => { void testIntakeEngine(); });

    // 右列：快脑与伴学性格（直接由 /api/settings/api-config 的 companion 字段驱动，零额外请求）
    if (draft.companion) {
      const comp = draft.companion;
      const compMeta = data.companion || {};
      const fastInfo = compMeta.status?.fast_brain || {};
      const engines = Array.isArray(compMeta.engines) ? compMeta.engines : [];
      const personas = Array.isArray(compMeta.personas) && compMeta.personas.length
        ? compMeta.personas
        : [
            { key: "lively", label: "活泼同桌" },
            { key: "gentle", label: "温柔学姐" },
            { key: "mentor", label: "沉稳名师" },
            { key: "minimal", label: "极简安静" },
          ];

      const fastCol = createEl("div", "api-brain-pane");
      const fastHead = createEl("div", "api-brain-pane-head");
      fastHead.append(createEl("strong", "", "快脑 · 白板伴学"), createEl("span", "api-brain-pane-tag", "秒回沟通与性格"));
      fastCol.append(fastHead);

      // 协作方式
      const modeRow = createEl("div", "api-brain-control-row");
      modeRow.append(createEl("span", "api-brain-label", "响应策略"));
      const modeSeg = createEl("div", "api-seg-pills");
      modeSeg.id = "apiCompanionDualMode";
      for (const [val, label] of [["dual", "双脑协作"], ["fast_only", "仅快脑"], ["deep_only", "仅慢脑"]]) {
        const btn = createEl("button", `api-seg-pill${comp.dual_mode === val ? " is-active" : ""}`, label);
        btn.type = "button";
        btn.disabled = isMutating();
        btn.addEventListener("click", () => {
          comp.dual_mode = val;
          renderContent();
        });
        modeSeg.append(btn);
      }
      modeRow.append(modeSeg);
      fastCol.append(modeRow);

      // 快脑模型来源（仅非 deep_only 时展示）
      if (comp.dual_mode !== "deep_only") {
        const fastSrcRow = createEl("div", "api-brain-control-row");
        fastSrcRow.append(createEl("span", "api-brain-label", "快脑模型"));
        const srcSeg = createEl("div", "api-seg-pills");
        for (const [val, label] of [["auto", "自动极速"], ["custom", "自定义"]]) {
          const btn = createEl("button", `api-seg-pill${comp.fast_mode === val ? " is-active" : ""}`, label);
          btn.type = "button";
          btn.disabled = isMutating();
          btn.addEventListener("click", () => {
            comp.fast_mode = val;
            if (val === "custom" && !comp.fast_provider && engines.length) {
              const firstReady = engines.find((e) => e.configured) || engines[0];
              comp.fast_provider = firstReady.provider;
              comp.fast_model = firstReady.models?.[0] || "";
            }
            renderContent();
          });
          srcSeg.append(btn);
        }
        fastSrcRow.append(srcSeg);
        fastCol.append(fastSrcRow);

        if (comp.fast_mode === "custom") {
          const customFields = createEl("div", "api-compact-fields");
          const fpLabel = createEl("label", "model-id-field");
          fpLabel.append(createEl("span", "", "快脑服务商"));
          const fpSelect = createEl("select");
          fpSelect.id = "apiFastProviderSelect";
          fpSelect.disabled = isMutating();
          for (const eng of engines) {
            const opt = createEl("option");
            opt.value = eng.provider;
            const liveConfigured = serviceEffectiveState(eng.provider).configured || eng.configured;
            opt.textContent = eng.label + (liveConfigured ? "" : "（未填密钥）");
            fpSelect.append(opt);
          }
          if (!comp.fast_provider && engines.length) {
            comp.fast_provider = (engines.find((e) => e.configured) || engines[0]).provider;
          }
          fpSelect.value = comp.fast_provider;
          fpSelect.addEventListener("change", () => {
            comp.fast_provider = fpSelect.value;
            const eng = engines.find((e) => e.provider === comp.fast_provider);
            comp.fast_model = eng?.models?.[0] || "";
            renderContent();
          });
          fpLabel.append(fpSelect);

          const fmLabel = createEl("label", "model-id-field");
          fmLabel.append(createEl("span", "", "快脑模型 ID"));
          const fmList = createEl("datalist");
          fmList.id = "apiFastModelList";
          const activeEng = engines.find((e) => e.provider === comp.fast_provider);
          for (const m of activeEng?.models || []) {
            const opt = createEl("option");
            opt.value = m;
            fmList.append(opt);
          }
          const fmInput = createEl("input");
          fmInput.id = "apiFastModelInput";
          fmInput.type = "text";
          fmInput.setAttribute("list", "apiFastModelList");
          fmInput.autocomplete = "off";
          fmInput.spellcheck = false;
          fmInput.placeholder = "例如 MiniMax-M3";
          fmInput.value = comp.fast_model || "";
          fmInput.disabled = isMutating();
          fmInput.addEventListener("input", () => {
            comp.fast_model = fmInput.value.trim();
            syncDirtyIndicator();
          });
          bindEnterToSave(fmInput);
          fmLabel.append(fmInput, fmList);
          customFields.append(fpLabel, fmLabel);
          fastCol.append(customFields);
        } else {
          const autoDesc = fastInfo.model
            ? `当前自动：${fastInfo.model}（${fastInfo.mode_label || "极速档"}）`
            : "自动优先使用已配置的极速看图模型，或同引擎低思考档";
          fastCol.append(createEl("p", "api-brain-auto-note", autoDesc));
        }
      }

      // 默认伴学性格
      const personaRow = createEl("div", "api-brain-control-row");
      personaRow.append(createEl("span", "api-brain-label", "伴学性格"));
      const personaSeg = createEl("div", "api-seg-pills");
      personaSeg.id = "apiCompanionPersona";
      const personaOptions = [
        ...personas,
        { key: "custom", label: "自定义" },
      ];
      for (const p of personaOptions) {
        const btn = createEl("button", `api-seg-pill${comp.persona === p.key ? " is-active" : ""}`, p.label);
        btn.type = "button";
        btn.disabled = isMutating();
        btn.addEventListener("click", () => {
          comp.persona = p.key;
          renderContent();
        });
        personaSeg.append(btn);
      }
      personaRow.append(personaSeg);
      fastCol.append(personaRow);

      if (comp.persona === "custom") {
        const customPersonaFields = createEl("div", "api-compact-fields");
        const nameRow = createEl("label", "model-id-field");
        nameRow.append(createEl("span", "", "称呼"));
        const nameInput = createEl("input");
        nameInput.id = "apiCustomPersonaName";
        nameInput.type = "text";
        nameInput.maxLength = 16;
        nameInput.autocomplete = "off";
        nameInput.placeholder = "如：毒舌学长、高冷猫娘";
        nameInput.value = comp.custom_persona_name || "";
        nameInput.disabled = isMutating();
        nameInput.addEventListener("input", () => {
          comp.custom_persona_name = nameInput.value;
          syncDirtyIndicator();
        });
        bindEnterToSave(nameInput);
        nameRow.append(nameInput);

        const promptRow = createEl("label", "model-id-field");
        promptRow.append(createEl("span", "", "性格描述"));
        const promptInput = createEl("input");
        promptInput.id = "apiCustomPersonaPrompt";
        promptInput.type = "text";
        promptInput.maxLength = 240;
        promptInput.autocomplete = "off";
        promptInput.placeholder = "一句话描述性格和说话风格";
        promptInput.value = comp.custom_persona_prompt || "";
        promptInput.disabled = isMutating();
        promptInput.addEventListener("input", () => {
          comp.custom_persona_prompt = promptInput.value;
          syncDirtyIndicator();
        });
        bindEnterToSave(promptInput);
        promptRow.append(promptInput);

        customPersonaFields.append(nameRow, promptRow);
        fastCol.append(customPersonaFields);
      }

      grid.append(fastCol);
    }

    section.append(grid);
    if (state.intakeConfig && state.intakeEngines) fillIntakeSection(refs.intake);
    else void loadIntakeConfig();
    return section;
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
      option.textContent = engine.label + (engine.available || engine.provider === state.intakeConfig.provider ? "" : "（缺少 Key）");
      return option;
    }));
    refs.select.value = state.intakeConfig.provider;
    refs.modelInput.value = state.intakeConfig.model || "";
    fillIntakeModelList(state.intakeConfig.provider, refs);
    updateIntakeStatus(refs);
  }

  function updateIntakeStatus(refs = state.dom?.intake, message = "", tone = "") {
    if (!refs) return;
    const config = state.intakeConfig;
    if (message) {
      refs.status.textContent = message;
      refs.status.className = `settings-save-result ${tone}`;
    } else if (!config) {
      refs.status.textContent = "";
    } else if (!config.key_configured) {
      refs.status.textContent = "这个引擎还没有可用的 Key，请在下方填写。";
      refs.status.className = "settings-save-result is-error";
    } else if (!config.ready) {
      refs.status.textContent = "模型已填写，尚未测试。点「保存并测试」。";
      refs.status.className = "settings-save-result";
    } else {
      refs.status.textContent = `已测试 · ${config.resolved_model || config.model}`;
      refs.status.className = "settings-save-result is-ok";
    }
    if (refs.badge) {
      refs.badge.textContent = !config ? "正在查看…" : config.ready ? "已测试" : config.key_configured ? "未测试" : "缺 Key";
      refs.badge.className = `api-state ${config?.ready ? "is-ok" : config && !config.key_configured ? "is-error" : ""}`.trim();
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
    state.testingTarget = "intake";
    refs.testBtn.disabled = true;
    refs.select.disabled = true;
    refs.modelInput.disabled = true;
    updateIntakeStatus(refs, "正在测试连接…");
    try {
      const payload = await requestJson("/api/intake-agent/config", {
        method: "POST",
        body: { action: "test", provider: refs.select.value, model: refs.modelInput.value.trim() },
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
    }
  }

  function buildCredentialsSection(data, draft, refs) {
    const section = createEl("section", "credential-service api-unified-section api-extra-services");
    section.id = "apiSettingsCredentialPanel";
    const services = data.catalog?.services || [];
    const otherServices = services.filter((spec) => !refs.inputRows.has(spec.key));
    if (otherServices.length > 0) {
      const more = createEl("details", "api-more-credentials");
      wireDetailsPersistence(more, "more-credentials");
      const savedCount = otherServices.filter((spec) => draft.credentials[spec.key]?.configured).length;
      const summary = createEl("summary");
      const title = createEl("span", "api-detail-copy");
      title.append(createEl("strong", "", "备用服务密钥"), createEl("small", "", "管理目前未选中的服务"));
      summary.append(title);
      if (savedCount) summary.append(createEl("span", "api-state", savedCount + " 家已保存"));
      more.append(summary);
      const grid = createEl("div", "api-credential-grid");
      for (const spec of otherServices) grid.append(renderCredentialCard(spec, draft, refs));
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
    const title = createEl("h3", "", "答案与标签建议");
    const badgeState = answeringBadgeState(data, draft);
    const badge = createEl("span", `api-state ${badgeState.tone}`, badgeState.text);
    head.append(title, badge);
    panel.append(head);
    refs.answeringBadge = badge;

    panel.append(createEl("p", "credential-purpose", "在题库生成参考答案与标签建议。"));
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
      for (const m of ANSWER_SUGGESTED_MODELS[ans.provider] || activeSpec?.reading_suggested_models || []) {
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
      modelInput.addEventListener("input", () => {
        profile.model = modelInput.value.trim();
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
      baseInput.placeholder = ans.provider === "custom" ? "例如 https://api.example.com/v1" : "";
      baseInput.readOnly = ans.provider !== "custom";
      baseInput.disabled = isMutating();
      baseInput.addEventListener("input", () => {
        profile.base_url = baseInput.value.trim();
        syncDirtyIndicator();
      });
      bindEnterToSave(baseInput);
      baseField.append(baseInput);
      advanced.append(baseField);

      const capsBox = createEl("div", "api-answering-switches");
      capsBox.append(
        createSwitchRow("支持看图输入", "勾选后向该模型附带题目原图或配图", Boolean(profile.supports_images), (checked) => {
          profile.supports_images = checked;
          syncDirtyIndicator();
        }),
        createSwitchRow("启用深度思考（Thinking）", "关闭可加快响应；部分仅支持思考的模型需保持开启", Boolean(profile.thinking), (checked) => {
          profile.thinking = checked;
          syncDirtyIndicator();
        })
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
    if (hint) textWrap.append(createEl("small", "", hint));
    const input = createEl("input");
    input.type = "checkbox";
    input.setAttribute("role", "switch");
    input.checked = Boolean(checked);
    input.disabled = disabled || isMutating();
    input.addEventListener("change", () => onChange(input.checked));
    label.append(textWrap, input);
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
      readingBadge: null,
      readingActiveSpec: null,
      readingProbe: null,
      answeringBadge: null,
      answeringProbe: null,
    };

    const body = createEl("div", "credential-body");
    const intro = createEl("header", "api-settings-intro");
    intro.append(createEl("h2", "", "API 配置"), createEl("p", "", "粘贴密钥按回车即可保存，全部密钥仅加密存于本机。"));
    const main = createEl("div", "api-purpose-grid");
    main.append(
      buildReadingSection(state.serverData, state.draft, refs),
      buildAnsweringSection(state.serverData, state.draft, refs)
    );
    body.append(intro);
    const mineru = state.serverData.catalog?.services?.find((spec) => spec.key === "mineru");
    if (mineru) body.append(buildMineruSection(mineru, state.draft, refs));
    body.append(main, buildIntakeSection(state.serverData, state.draft, refs), buildCredentialsSection(state.serverData, state.draft, refs));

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
        thinking: Boolean(activeProfile.thinking),
        reasoning_effort: activeProfile.reasoning_effort || "high",
        features: { ...ans.features },
        on_intake: { tags: false, answer: Boolean(ans.on_intake.answer) },
        provider_profiles: extraProfiles,
      },
    };
    if (draft.companion) {
      payload.companion = {
        dual_mode: draft.companion.dual_mode || "dual",
        fast_mode: draft.companion.fast_mode || "auto",
        fast_provider: draft.companion.fast_mode === "custom" ? (draft.companion.fast_provider || "") : "",
        fast_model: draft.companion.fast_mode === "custom" ? (draft.companion.fast_model || "") : "",
        persona: draft.companion.persona || "lively",
        custom_persona_name: draft.companion.custom_persona_name || "",
        custom_persona_prompt: draft.companion.custom_persona_prompt || "",
      };
    }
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
    save,
    discard,
    prepareLeave,
    hasUnsavedChanges,
    isMutating,
    hideSecrets,
    scrollToAnswering,
    // 仅供前端单元测试检查核心逻辑
    _test: {
      parseAccountsInput,
      draftDirtySignature,
      cloneDraftFromServer,
      state,
    },
  });
})();
