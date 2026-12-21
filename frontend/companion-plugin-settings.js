(() => {
  "use strict";

  const REQUEST_TIMEOUT_MS = 20000;
  const SLOW_REQUEST_TIMEOUT_MS = 65000;

  const CUSTOM_MODEL_SENTINEL = "__custom__";
  const TUTOR_ROUTE_KEY = "tiyouju_wb_tutor_v1";
  const TUTOR_ROUTE_LABELS = {
    native: "随堂老师",
    hybrid: "随堂老师 + Codex",
    codex: "仅 Codex",
  };

  function readTutorRoute() {
    try {
      const saved = localStorage.getItem(TUTOR_ROUTE_KEY);
      return Object.prototype.hasOwnProperty.call(TUTOR_ROUTE_LABELS, saved) ? saved : "native";
    } catch (_) {
      return "native";
    }
  }

  function writeTutorRoute(route) {
    if (!Object.prototype.hasOwnProperty.call(TUTOR_ROUTE_LABELS, route)) return;
    try {
      localStorage.setItem(TUTOR_ROUTE_KEY, route);
    } catch (_) {
      /* storage unavailable: still notify the current board */
    }
    try {
      window.dispatchEvent(new CustomEvent("tiyouju-tutor-route", { detail: route }));
    } catch (_) {
      /* older clients read the preference on next open */
    }
  }

  const state = {
    host: null,
    dialog: null,
    loading: false,
    data: null,
    draft: null,
    intakeData: null,
    slowDraft: { provider: "", model: "" },
    slowBusy: false,
    slowTestBusy: false,
    slowMessage: "",
    slowTone: "",
    fastTestBusy: false,
    fastTestMessage: "",
    fastTestTone: "",
    savingTeacher: false,
    teacherMessage: "",
    teacherTone: "",
    beforeUnloadBound: false,
    overrideDraft: { provider: "", model: "", base_url: "", api_key: "" },
    fastBusy: false,
    fastMessage: "",
    fastTone: "",
    overrideBusy: false,
    overrideMessage: "",
    overrideTone: "",
    memoryBusy: false,
    memoryAddKind: "preference",
    memoryAddText: "",
    memoryStatusMessage: "",
    memoryStatusTone: "",
    stickerBusy: false,
    stickerUploadEmotion: "",
    stickerUploadAutoTag: true,
    stickerStatusMessage: "",
    stickerStatusTone: "",
    usageDays: 7,
    usageBusy: false,
    usageStatusMessage: "",
    usageStatusTone: "",
    usageDetailsOpen: false,
    loadError: "",
    activeSection: "teacher",
    mainScrollEl: null,
    livePill: null,
    versionBadge: null,
    pluginUpdateBusy: false,
    pluginUpdateAction: "",
    pluginUpdateInfo: null,
    pluginUpdateMessage: "",
    pluginUpdateTone: "",
    navButtons: [],
  };

  const SECTION_ICONS = {
    brain:
      '<svg viewBox="0 0 20 20" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 3.2a3.3 3.3 0 0 0-3.3 3.3c0 .4.07.78.2 1.13A2.8 2.8 0 0 0 5 10.2c0 1.02.55 1.92 1.37 2.4a2.9 2.9 0 0 0 3.63 3.8V3.2Z"/><path d="M10 3.2a3.3 3.3 0 0 1 3.3 3.3c0 .4-.07.78-.2 1.13A2.8 2.8 0 0 1 15 10.2c0 1.02-.55 1.92-1.37 2.4A2.9 2.9 0 0 1 10 16.4V3.2Z"/></svg>',
    key:
      '<svg viewBox="0 0 20 20" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="7" cy="12.5" r="3.8"/><path d="m9.8 9.8 6.4-6.4M13.8 5.8l2 2M11.8 7.8l1.6 1.6"/></svg>',
    usage:
      '<svg viewBox="0 0 20 20" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.5 16.5h13"/><rect x="4.5" y="10.2" width="2.8" height="6.3" rx="0.8"/><rect x="8.6" y="6.2" width="2.8" height="10.3" rx="0.8"/><rect x="12.7" y="3.5" width="2.8" height="13" rx="0.8"/></svg>',
    memory:
      '<svg viewBox="0 0 20 20" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4.2 4.8A2.2 2.2 0 0 1 6.4 2.6h9.4v14.8H6.4a2.2 2.2 0 0 1-2.2-2.2V4.8Z"/><path d="M4.2 14.6A2.2 2.2 0 0 1 6.4 12.4h9.4"/><path d="M8 6.5h4.8M8 9.2h3.4"/></svg>',
    stickers:
      '<svg viewBox="0 0 20 20" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="10" cy="10" r="7.2"/><path d="M7.3 8.4h.01M12.7 8.4h.01"/><path d="M7 12.2c.8 1.25 1.85 1.85 3 1.85s2.2-.6 3-1.85"/></svg>',
    chevron:
      '<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 3.8 4.2 4.2L6 12.2"/></svg>',
    close:
      '<svg viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" aria-hidden="true"><path d="m4 4 8 8M12 4l-8 8"/></svg>',
    emblem:
      '<svg viewBox="0 0 28 28" width="22" height="22" fill="none" aria-hidden="true"><circle cx="14" cy="15.2" r="8.2" fill="url(#tugCompOrg)"/><path d="M14 7.2c.6-2 2.1-3.1 4-3.2-.3 1.9-1.5 3.1-3.4 3.4" fill="#0e7c5c"/><path d="M14 7.2c-.3-1.4-.9-2.4-1.8-3" stroke="#095f46" stroke-width="1.5" stroke-linecap="round"/><circle cx="11.2" cy="14.5" r="1.15" fill="#141c1a"/><circle cx="16.8" cy="14.5" r="1.15" fill="#141c1a"/><path d="M11.6 17.5c.75.95 1.55 1.35 2.4 1.35s1.65-.4 2.4-1.35" stroke="#141c1a" stroke-width="1.45" stroke-linecap="round"/><circle cx="22.4" cy="7.4" r="2.1" fill="#10b981"/><defs><linearGradient id="tugCompOrg" x1="8" y1="8" x2="21" y2="23" gradientUnits="userSpaceOnUse"><stop stop-color="#ffb85c"/><stop offset="1" stop-color="#f28422"/></linearGradient></defs></svg>',
  };

  const DUAL_MODE_LABELS = {
    dual: "双脑协作",
    fast_only: "仅快脑",
    deep_only: "仅慢脑",
  };

  function createIconSpan(iconKey, className = "tug-comp-icon") {
    const span = createEl("span", className);
    span.setAttribute("aria-hidden", "true");
    span.innerHTML = SECTION_ICONS[iconKey] || "";
    return span;
  }

  function createSectionHead(iconKey, titleText, badgeEl, { titleId = "", subtitle = "" } = {}) {
    const head = createEl("div", "credential-service-head tug-comp-card-head");
    const left = createEl("div", "tug-comp-card-title-row");
    left.append(createIconSpan(iconKey, "tug-comp-card-icon"));
    const copy = createEl("div", "tug-comp-card-title-copy");
    const h3 = createEl("h3", "", titleText);
    if (titleId) h3.id = titleId;
    copy.append(h3);
    if (subtitle) copy.append(createEl("p", "credential-purpose", subtitle));
    left.append(copy);
    head.append(left);
    if (badgeEl) head.append(badgeEl);
    return head;
  }

  function createDisclosureSummary(labelText) {
    const summary = createEl("summary", "tug-comp-summary");
    summary.append(createEl("span", "tug-comp-summary-label", labelText), createIconSpan("chevron", "tug-comp-chevron"));
    return summary;
  }

  function createEl(tag, className, text) {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (text != null) el.textContent = text;
    return el;
  }

  function notify(message, type = "info") {
    if (typeof window !== "undefined" && typeof window.showToast === "function") {
      window.showToast(message, type);
    }
  }

  async function requestJson(url, { method = "GET", body, timeoutMs = REQUEST_TIMEOUT_MS } = {}) {
    const controller = typeof AbortController === "function" ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
    try {
      const headers = { Accept: "application/json", "X-QB-Request": "1" };
      const init = { method, headers, cache: "no-store" };
      if (body !== undefined) {
        headers["Content-Type"] = "application/json";
        init.body = JSON.stringify(body);
      }
      if (controller) init.signal = controller.signal;
      const response = await fetch(url, init);
      const text = await response.text();
      let data = {};
      if (text) {
        try {
          data = JSON.parse(text);
        } catch (_) {
          data = { error: text };
        }
      }
      if (!response.ok || data.ok === false) {
        throw new Error(data.error || `请求失败（HTTP ${response.status}）`);
      }
      return data;
    } catch (error) {
      if (error && error.name === "AbortError") {
        throw new Error("请求超时，请检查本地伴学引擎状态");
      }
      throw error;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  function settingsHrefWithReturn(hash = "#apiSettingsCredentialPanel") {
    try {
      const loc = window.location;
      if (loc && /^\/whiteboard(?:\/|$)/.test(loc.pathname || "")) {
        const ret = `${loc.pathname}${loc.search || ""}`;
        return `/settings?return=${encodeURIComponent(ret)}${hash}`;
      }
    } catch (_) { /* ignore */ }
    return `/settings${hash}`;
  }

  function buildModelSelectControl({
    selectId,
    inputId,
    models,
    currentValue,
    placeholder,
    disabled = false,
    allowEmpty = false,
    emptyLabel = "使用默认模型",
    onPresetSelect,
    onCustomInput,
    onCustomCommit,
    testButton = null,
  }) {
    const cleanModels = Array.from(
      new Set((Array.isArray(models) ? models : []).map((m) => String(m || "").trim()).filter(Boolean))
    );
    const val = String(currentValue || "").trim();
    const isCustom = Boolean(val) && !cleanModels.includes(val);

    const wrap = createEl("div", "tug-model-combo");
    const row = createEl("div", "tug-model-select-row");
    const select = createEl("select", "tug-model-select");
    if (selectId) select.id = selectId;
    select.disabled = Boolean(disabled);
    if (allowEmpty) {
      const emptyOpt = createEl("option", "", emptyLabel);
      emptyOpt.value = "";
      select.append(emptyOpt);
    }
    for (const modelId of cleanModels) {
      const opt = createEl("option", "", modelId);
      opt.value = modelId;
      select.append(opt);
    }
    const customOpt = createEl("option", "", "自定义模型 ID…");
    customOpt.value = CUSTOM_MODEL_SENTINEL;
    select.append(customOpt);

    if (isCustom) select.value = CUSTOM_MODEL_SENTINEL;
    else if (val) select.value = val;
    else if (allowEmpty) select.value = "";
    else if (cleanModels.length) select.value = cleanModels[0];
    else select.value = CUSTOM_MODEL_SENTINEL;

    const input = createEl("input", "tug-model-custom-input");
    if (inputId) input.id = inputId;
    input.type = "text";
    input.autocomplete = "off";
    input.spellcheck = false;
    input.placeholder = placeholder || "输入自定义模型 ID，回车生效";
    input.value = val;
    input.disabled = Boolean(disabled);
    input.hidden = select.value !== CUSTOM_MODEL_SENTINEL;

    select.addEventListener("change", () => {
      if (select.value === CUSTOM_MODEL_SENTINEL) {
        input.hidden = false;
        input.focus();
        input.select?.();
      } else {
        input.hidden = true;
        input.value = select.value;
        if (typeof onPresetSelect === "function") onPresetSelect(select.value);
      }
    });
    input.addEventListener("input", () => {
      if (typeof onCustomInput === "function") onCustomInput(input.value.trim());
    });
    // Saving rebuilds the dialog. Do not commit an old preset or a half-typed model ID.
    function commitModelId() {
      const value = input.value.trim();
      if (!input.hidden && value !== val && typeof onCustomCommit === "function") onCustomCommit(value);
    }
    input.addEventListener("keydown", (evt) => {
      if (evt.isComposing || evt.keyCode === 229) return;
      if (evt.key === "Enter") {
        evt.preventDefault();
        commitModelId();
      }
    });
    input.addEventListener("blur", commitModelId);

    row.append(select);
    if (testButton) row.append(testButton);
    wrap.append(row, input);
    return wrap;
  }

  function createSwitchRow(title, hint, checked, onChange, disabled) {
    const label = createEl("label", "settings-switch");
    const textBox = createEl("span");
    textBox.append(createEl("strong", "", title), createEl("small", "", hint));
    const input = createEl("input");
    input.type = "checkbox";
    input.setAttribute("role", "switch");
    input.checked = Boolean(checked);
    input.disabled = Boolean(disabled);
    input.addEventListener("change", () => onChange(Boolean(input.checked)));
    label.append(textBox, input);
    return label;
  }

  function modelFields(obj) {
    const src = obj && typeof obj === "object" ? obj : {};
    const fastMode = String(src.fast_mode || "auto");
    return {
      dual_mode: String(src.dual_mode || "dual"),
      fast_mode: fastMode,
      fast_provider: fastMode === "custom" ? String(src.fast_provider || "").trim() : "",
      fast_model: fastMode === "custom" ? String(src.fast_model || "").trim() : "",
    };
  }

  function hasUnsavedBrainChanges() {
    if (!state.draft || !state.data) return false;
    const saved = state.data.settings && typeof state.data.settings === "object" ? state.data.settings : {};
    return JSON.stringify(modelFields(state.draft)) !== JSON.stringify(modelFields(saved));
  }

  function hasUnsavedSlowChanges() {
    const saved = state.intakeData?.config && typeof state.intakeData.config === "object" ? state.intakeData.config : null;
    if (!saved || !state.slowDraft) return false;
    return (
      String(state.slowDraft.provider || "").trim() !== String(saved.provider || "").trim() ||
      String(state.slowDraft.model || "").trim() !== String(saved.model || "").trim()
    );
  }

  function hasUnsavedChanges() {
    return hasUnsavedTeacherChanges() || hasUnsavedBrainChanges() || hasUnsavedSlowChanges();
  }

  function syncDirtyUi() {
    const dirty = hasUnsavedBrainChanges() || hasUnsavedSlowChanges();
    const teacherState = document.getElementById("teacherSaveState");
    if (teacherState && hasUnsavedTeacherChanges()) {
      teacherState.textContent = "有未保存的修改";
      teacherState.className = "settings-save-result";
    } else if (teacherState) {
      teacherState.textContent = "";
    }
    const tag = document.getElementById("apiFastDirtyTag");
    if (tag) tag.hidden = !dirty;
    const btn = document.getElementById("apiFastApplyBtn");
    if (btn) {
      btn.className = `button small primary${dirty ? " is-dirty" : ""}`;
      if (!state.fastBusy) {
        btn.textContent = dirty ? "保存修改" : "保存模型设置";
      }
    }
  }

  function ensureBeforeUnloadGuard() {
    if (state.beforeUnloadBound || typeof window === "undefined" || typeof window.addEventListener !== "function") return;
    state.beforeUnloadBound = true;
    window.addEventListener("beforeunload", (event) => {
      if (!hasUnsavedChanges()) return;
      event.preventDefault();
      event.returnValue = "";
    });
  }

  function syncDraftFromServer(data, intakeData = null) {
    const s = data?.settings && typeof data.settings === "object" ? data.settings : {};
    state.draft = {
      dual_mode: s.dual_mode || "dual",
      fast_mode: s.fast_mode || "auto",
      fast_provider: s.fast_provider || "",
      fast_model: s.fast_model || "",
      custom_persona_name: s.custom_persona_name || "",
      custom_persona_prompt: s.custom_persona_prompt || "",
    };
    const cfg = intakeData?.config && typeof intakeData.config === "object" ? intakeData.config : null;
    if (cfg) {
      state.slowDraft = {
        provider: cfg.provider || "",
        model: cfg.model || "",
      };
    }
    const ov = data?.override_key && typeof data.override_key === "object" ? data.override_key : {};
    state.overrideDraft = {
      provider: ov.provider || "",
      model: ov.model || "",
      base_url: ov.base_url || "",
      api_key: "",
    };
  }

  async function loadCompanionSettings() {
    state.loading = true;
    state.loadError = "";
    render();
    try {
      const data = await requestJson("/api/whiteboards/companion/settings");
      const editedTeacher = pendingTeacherEdits();
      state.data = data;
      state.intakeData = data?.intake || state.intakeData;
      syncDraftFromServer(state.data, state.intakeData);
      Object.assign(state.draft, editedTeacher);
    } catch (error) {
      state.data = null;
      state.draft = null;
      state.loadError = error.message || "未能读取伴学插件设置";
    } finally {
      state.loading = false;
      render();
    }
  }

  async function saveSlowBrain({ silent = false, rollbackOnError = false } = {}) {
    if (state.slowBusy) return false;
    const provider = String(state.slowDraft?.provider || "").trim();
    const model = String(state.slowDraft?.model || "").trim();
    if (!provider || !model) {
      state.slowMessage = "请选择慢脑服务商并填写模型 ID";
      state.slowTone = "is-error";
      render();
      return false;
    }
    state.slowBusy = true;
    state.slowMessage = "正在保存慢脑模型…";
    state.slowTone = "";
    render();
    try {
      const res = await requestJson("/api/intake-agent/config", {
        method: "POST",
        body: { action: "save", provider, model },
      });
      state.intakeData = res;
      state.slowDraft = {
        provider: res?.config?.provider || provider,
        model: res?.config?.model || model,
      };
      let actual;
      try {
        const refreshed = await requestJson("/api/whiteboards/companion/settings");
        if (state.data && refreshed?.status) {
          state.data.status = refreshed.status;
          actual = refreshed.status.deep_brain;
        }
      } catch (_) { /* 保存成功，但尚不能确认运行中的模型。 */ }
      const confirmed = actual?.ready && actual.provider === provider && actual.model === model;
      state.slowMessage = confirmed ? `慢脑已切换为 ${model}` : "已保存选择，尚未确认切换生效";
      state.slowTone = confirmed ? "is-success" : "";
      if (!silent) notify(state.slowMessage, confirmed ? "success" : "info");
      if (typeof window !== "undefined") {
        window.dispatchEvent(new CustomEvent("tug:companion-settings-changed", { detail: { status: state.data?.status } }));
      }
      return true;
    } catch (error) {
      if (rollbackOnError && state.intakeData?.config) {
        state.slowDraft = {
          provider: state.intakeData.config.provider || "",
          model: state.intakeData.config.model || "",
        };
      }
      state.slowMessage = error.message || "保存慢脑模型失败";
      state.slowTone = "is-error";
      notify(state.slowMessage, "error");
      return false;
    } finally {
      state.slowBusy = false;
      render();
    }
  }

  async function runNonBlockingBrainTest(role) {
    const isSlow = role === "slow";
    if (isSlow ? state.slowTestBusy : state.fastTestBusy) return;
    const provider = isSlow
      ? String(state.slowDraft?.provider || "").trim()
      : String(state.draft?.fast_provider || "").trim();
    const model = isSlow
      ? String(state.slowDraft?.model || "").trim()
      : String(state.draft?.fast_model || "").trim();
    if (!provider || !model) {
      if (isSlow) {
        state.slowMessage = "请先选择服务商与模型 ID";
        state.slowTone = "is-error";
      } else {
        state.fastTestMessage = "请先选择服务商与模型 ID";
        state.fastTestTone = "is-error";
      }
      render();
      return;
    }
    if (isSlow) {
      state.slowTestBusy = true;
      state.slowMessage = "测试连通性中…";
      state.slowTone = "";
    } else {
      state.fastTestBusy = true;
      state.fastTestMessage = "测试连通性中…";
      state.fastTestTone = "";
    }
    render();
    try {
      const res = await requestJson("/api/whiteboards/companion/test", {
        method: "POST",
        body: { provider, model, role: isSlow ? "slow" : "fast" },
      });
      if (res.ok) {
        const msg = res.message || `测通 · ${res.latency_ms ?? 0}ms`;
        if (isSlow) {
          state.slowMessage = msg;
          state.slowTone = "is-success";
        } else {
          state.fastTestMessage = msg;
          state.fastTestTone = "is-success";
        }
      } else {
        const msg = res.error || "探测未通过（仅作参考，不影响保存和使用）";
        if (isSlow) {
          state.slowMessage = msg;
          state.slowTone = "is-warn";
        } else {
          state.fastTestMessage = msg;
          state.fastTestTone = "is-warn";
        }
      }
    } catch (error) {
      const msg = `${error.message || "测试异常"}（仅作参考，不影响保存和使用）`;
      if (isSlow) {
        state.slowMessage = msg;
        state.slowTone = "is-warn";
      } else {
        state.fastTestMessage = msg;
        state.fastTestTone = "is-warn";
      }
    } finally {
      if (isSlow) state.slowTestBusy = false;
      else state.fastTestBusy = false;
      render();
    }
  }

  function pendingTeacherEdits() {
    const changes = {};
    for (const key of ["custom_persona_name", "custom_persona_prompt"]) {
      if (state.draft && state.draft[key] !== (state.data?.settings?.[key] || "")) {
        changes[key] = state.draft[key];
      }
    }
    return changes;
  }

  function hasUnsavedTeacherChanges() {
    return Object.keys(pendingTeacherEdits()).length > 0;
  }

  // The engine accepts partial updates. Keep unsaved edits and unrelated key/slow-model drafts local.
  function syncSavedFields({ saveModel, saveTeacher }) {
    const saved = state.data?.settings;
    if (!saved || !state.draft) return;
    if (saveModel) Object.assign(state.draft, modelFields(saved));
    if (saveTeacher) {
      state.draft.custom_persona_name = saved.custom_persona_name || "";
      state.draft.custom_persona_prompt = saved.custom_persona_prompt || "";
    }
  }

  async function saveCompanionSettings({ silent = false, rollbackOnError = false, saveModel = true, saveTeacher = false } = {}) {
    if (!state.draft || state.fastBusy) return false;
    const comp = state.draft;
    const body = saveModel ? modelFields(comp) : {};
    if (saveTeacher) {
      if (!comp.custom_persona_prompt.trim()) {
        syncNavActiveVisual("teacher");
        state.teacherTone = "is-error";
        state.teacherMessage = "请先写下教学约定";
        render();
        document.getElementById("apiCustomPersonaPrompt")?.focus();
        return false;
      }
      Object.assign(body, {
        persona: "custom",
        custom_persona_name: comp.custom_persona_name.trim() || "随堂老师",
        custom_persona_prompt: comp.custom_persona_prompt.trim(),
      });
    }
    state.fastBusy = true;
    state.savingTeacher = saveTeacher;
    const messageKey = saveTeacher ? "teacherMessage" : "fastMessage";
    const toneKey = saveTeacher ? "teacherTone" : "fastTone";
    state[messageKey] = silent ? "正在自动保存…" : "正在保存伴学设置…";
    state[toneKey] = "";
    render();
    try {
      const res = await requestJson("/api/whiteboards/companion/settings", { method: "PUT", body });
      if (state.data) {
        if (res.settings) state.data.settings = res.settings;
        if (res.status) state.data.status = res.status;
      }
      syncSavedFields({ saveModel, saveTeacher });
      state[messageKey] = saveTeacher ? "教学约定已保存" : "模型设置已保存";
      state[toneKey] = "is-success";
      if (!silent) notify(state[messageKey], "success");
      if (typeof window !== "undefined") {
        window.dispatchEvent(new CustomEvent("tug:companion-settings-changed", { detail: res }));
      }
      return true;
    } catch (error) {
      // 轻控件乐观更新失败时必须回滚 UI 到服务端真实值，绝不留假的 is-active 状态。
      if (rollbackOnError) syncSavedFields({ saveModel, saveTeacher });
      state[messageKey] = error.message || "保存伴学配置失败";
      state[toneKey] = "is-error";
      notify(state[messageKey], "error");
      return false;
    } finally {
      state.fastBusy = false;
      state.savingTeacher = false;
      render();
    }
  }

  async function refreshUsage(days = state.usageDays) {
    if (state.usageBusy) return;
    const targetDays = Number.isFinite(Number(days)) ? Math.max(0, Math.min(365, Number(days))) : 7;
    state.usageDays = targetDays;
    state.usageBusy = true;
    state.usageStatusMessage = "正在同步用量账单…";
    state.usageStatusTone = "";
    render();
    try {
      const res = await requestJson(
        `/api/whiteboards/companion/usage?days=${encodeURIComponent(String(targetDays))}&limit=40`
      );
      if (state.data && res.usage) state.data.usage = res.usage;
      state.usageStatusMessage = "";
      state.usageStatusTone = "";
    } catch (error) {
      state.usageStatusMessage = error.message || "未能读取伴学用量账单";
      state.usageStatusTone = "is-error";
    } finally {
      state.usageBusy = false;
      render();
    }
  }

  async function clearUsageLedger() {
    if (state.usageBusy) return;
    if (
      typeof window !== "undefined" &&
      typeof window.confirm === "function" &&
      !window.confirm("确定清空本地伴学 Token 用量统计记录？此操作不可恢复。")
    ) {
      return;
    }
    state.usageBusy = true;
    state.usageStatusMessage = "正在清空本地用量记录…";
    state.usageStatusTone = "";
    render();
    try {
      const res = await requestJson("/api/whiteboards/companion/usage", { method: "DELETE" });
      if (state.data && res.usage) state.data.usage = res.usage;
      state.usageStatusMessage = "已清空本地用量记录";
      state.usageStatusTone = "is-success";
      notify("已清空本地伴学用量记录", "success");
    } catch (error) {
      state.usageStatusMessage = error.message || "清空用量记录失败";
      state.usageStatusTone = "is-error";
      notify(state.usageStatusMessage, "error");
    } finally {
      state.usageBusy = false;
      render();
    }
  }

  function formatTokenCount(n) {
    const val = Math.max(0, Math.round(Number(n || 0)));
    if (val >= 1_000_000) return `${(val / 1_000_000).toFixed(2)}M`;
    if (val >= 10_000) return `${(val / 1_000).toFixed(1)}k`;
    return val.toLocaleString("zh-CN");
  }

  function formatUsageTime(iso) {
    if (!iso) return "--";
    const dt = new Date(iso);
    if (Number.isNaN(dt.getTime())) return String(iso).slice(5, 16).replace("T", " ");
    const mm = String(dt.getMonth() + 1).padStart(2, "0");
    const dd = String(dt.getDate()).padStart(2, "0");
    const hh = String(dt.getHours()).padStart(2, "0");
    const mi = String(dt.getMinutes()).padStart(2, "0");
    return `${mm}-${dd} ${hh}:${mi}`;
  }

  const USAGE_KIND_LABELS = {
    check: "白板伴学",
    prethink: "后台预思考",
    dream: "记忆整理",
    sticker_autotag: "表情识图",
  };

  function buildUsageCard() {
    const usage = state.data?.usage && typeof state.data.usage === "object" ? state.data.usage : null;
    if (!usage) return null;

    const section = createEl("section", "tug-companion-settings-card tug-usage-card");
    section.id = "companionUsagePanel";

    const periodSummary = usage.period && typeof usage.period === "object" ? usage.period : usage.all_time || {};
    const upstreamCnt = Number(periodSummary.upstream_calls || 0);
    const estCnt = Number(periodSummary.estimated_calls || 0);
    const sourceBadge = createEl(
      "span",
      `tug-plugin-badge ${upstreamCnt > 0 ? "is-free" : ""}`,
      estCnt > 0 ? `实测 ${upstreamCnt} 笔 · 估算 ${estCnt} 笔` : `上游实测 ${upstreamCnt} 笔`
    );
    sourceBadge.id = "companionUsageSourceBadge";
    section.append(
      createSectionHead("usage", "伴学用量账单（Token 透明统计）", sourceBadge, {
        subtitle: "按次记录伴学实际消耗的输入、缓存命中、输出与思考 Token，不含任何对话原文与敏感凭据，方便核对与对账。",
      })
    );

    const toolbar = createEl("div", "tug-usage-toolbar");
    const periodSeg = createEl("div", "tug-usage-periods");
    const periods = [
      { days: 1, label: "今日" },
      { days: 7, label: "近 7 天" },
      { days: 30, label: "近 30 天" },
      { days: 0, label: "全部" },
    ];
    for (const p of periods) {
      const btn = createEl("button", `button small ${state.usageDays === p.days ? "primary" : "quiet"}`, p.label);
      btn.type = "button";
      btn.dataset.usageDays = String(p.days);
      btn.disabled = state.usageBusy;
      btn.addEventListener("click", () => {
        void refreshUsage(p.days);
      });
      periodSeg.append(btn);
    }

    const toolActions = createEl("div", "tug-companion-actions");
    const refreshBtn = createEl("button", "button small quiet", state.usageBusy ? "同步中…" : "刷新");
    refreshBtn.id = "companionUsageRefreshBtn";
    refreshBtn.type = "button";
    refreshBtn.disabled = state.usageBusy;
    refreshBtn.addEventListener("click", () => {
      void refreshUsage(state.usageDays);
    });
    const exportLink = createEl("a", "button small quiet", "导出对账 CSV");
    exportLink.id = "companionUsageExportLink";
    exportLink.href = `/api/whiteboards/companion/usage/export.csv?days=${encodeURIComponent(String(state.usageDays))}`;
    exportLink.setAttribute("download", "tiyouju-companion-usage.csv");
    const clearBtn = createEl("button", "button small quiet", "清空统计");
    clearBtn.id = "companionUsageClearBtn";
    clearBtn.type = "button";
    clearBtn.disabled = state.usageBusy;
    clearBtn.addEventListener("click", () => {
      void clearUsageLedger();
    });
    toolActions.append(refreshBtn, exportLink, clearBtn);
    toolbar.append(periodSeg, toolActions);
    section.append(toolbar);

    const today = usage.today || {};
    const allTime = usage.all_time || {};
    const cacheRate = Math.max(0, Math.min(100, Number(periodSummary.cache_hit_rate || 0)));
    const reasoningShare = Math.max(0, Math.min(100, Number(periodSummary.reasoning_share || 0)));
    const kpiGrid = createEl("div", "tug-usage-kpi-grid");
    const kpis = [
      {
        label: state.usageDays === 0 ? "累计总 Token" : state.usageDays === 1 ? "今日总 Token" : `近 ${state.usageDays} 天总 Token`,
        value: formatTokenCount(periodSummary.total_tokens),
        sub: `计费调用 ${Number(periodSummary.calls || 0)} 次 · 图片 ${Number(periodSummary.image_count || 0)} 张`,
        primary: true,
      },
      {
        label: "输入 Token（缓存命中）",
        value: formatTokenCount(periodSummary.prompt_tokens),
        sub: `命中缓存 ${formatTokenCount(periodSummary.cached_tokens)}（${Number(periodSummary.cache_hit_rate || 0)}%）`,
        meterPct: cacheRate,
        meterTone: "is-pine",
      },
      {
        label: "输出 Token（含思考）",
        value: formatTokenCount(periodSummary.completion_tokens),
        sub: `其中思考链 ${formatTokenCount(periodSummary.reasoning_tokens)}（${Number(periodSummary.reasoning_share || 0)}%）`,
        meterPct: reasoningShare,
        meterTone: "is-amber",
      },
      {
        label: "今日 / 历史累计",
        value: `${formatTokenCount(today.total_tokens)} / ${formatTokenCount(allTime.total_tokens)}`,
        sub: `今日 ${Number(today.calls || 0)} 次 · 历史共 ${Number(allTime.calls || 0)} 次`,
      },
    ];
    for (const kpi of kpis) {
      const tile = createEl("div", `tug-usage-kpi${kpi.primary ? " is-primary" : ""}`);
      tile.append(
        createEl("span", "tug-usage-kpi-label", kpi.label),
        createEl("strong", "tug-usage-kpi-val", kpi.value),
        createEl("span", "tug-usage-kpi-sub", kpi.sub)
      );
      if (typeof kpi.meterPct === "number") {
        const meter = createEl("div", "tug-kpi-meter");
        const fill = createEl("span", `tug-kpi-meter-fill ${kpi.meterTone || ""}`);
        fill.setAttribute("style", `width:${kpi.meterPct}%`);
        meter.append(fill);
        tile.append(meter);
      }
      kpiGrid.append(tile);
    }
    section.append(kpiGrid);

    const byKind = Array.isArray(usage.by_kind) ? usage.by_kind : [];
    const byModel = Array.isArray(usage.by_model) ? usage.by_model : [];
    if (byKind.length || byModel.length) {
      const breakdownRow = createEl("div", "tug-usage-chips");
      for (const item of byKind) {
        breakdownRow.append(
          createEl(
            "span",
            "tug-plugin-badge",
            `${item.label || USAGE_KIND_LABELS[item.kind] || item.kind} ${formatTokenCount(item.total_tokens)}（${Number(item.calls || 0)}次）`
          )
        );
      }
      for (const m of byModel.slice(0, 4)) {
        breakdownRow.append(
          createEl("span", "tug-plugin-badge is-official", `${m.model || m.key} · ${formatTokenCount(m.total_tokens)}`)
        );
      }
      section.append(breakdownRow);
    }

    const events = Array.isArray(usage.recent_events) ? usage.recent_events : [];
    if (events.length) {
      const toggleBtn = createEl(
        "button",
        "button small quiet tug-usage-toggle",
        state.usageDetailsOpen ? `收起近期明细（${events.length} 条）` : `查看近期调用明细（${events.length} 条）`
      );
      toggleBtn.id = "companionUsageToggleBtn";
      toggleBtn.type = "button";
      toggleBtn.addEventListener("click", () => {
        state.usageDetailsOpen = !state.usageDetailsOpen;
        render();
      });
      section.append(toggleBtn);

      if (state.usageDetailsOpen) {
        const tableWrap = createEl("div", "tug-usage-table-wrap");
        const table = createEl("table", "tug-usage-table");
        const thead = createEl("thead");
        const hr = createEl("tr");
        for (const h of ["时间", "题目/白板", "环节", "模型", "输入(缓存)", "输出(思考)", "总计", "口径"]) {
          hr.append(createEl("th", "", h));
        }
        thead.append(hr);
        const tbody = createEl("tbody");
        for (const ev of events.slice(0, 25)) {
          const tr = createEl("tr");
          const kindLbl = USAGE_KIND_LABELS[ev.kind] || ev.kind || "--";
          const brainLbl = ev.brain === "fast" ? "快" : ev.brain === "deep" ? "慢" : "";
          const stageTxt = brainLbl ? `${kindLbl}·${brainLbl}` : kindLbl;
          const pt = Number(ev.prompt_tokens || 0);
          const ct = Number(ev.cached_tokens || 0);
          const outT = Number(ev.completion_tokens || 0);
          const rsnT = Number(ev.reasoning_tokens || 0);
          const srcTxt = !ev.billable
            ? "未计费"
            : ev.usage_source === "upstream"
              ? "实测"
              : "估算";
          const srcCls = !ev.billable
            ? "is-src is-src-free"
            : ev.usage_source === "upstream"
              ? "is-src is-src-upstream"
              : "is-src is-src-estimated";
          const cells = [
            { text: formatUsageTime(ev.at) },
            { text: ev.question_label || (ev.board_id ? ev.board_id.slice(0, 8) : "--") },
            { text: stageTxt },
            { text: ev.model || "--", cls: "is-mono" },
            { text: ct > 0 ? `${formatTokenCount(pt)} (${formatTokenCount(ct)})` : formatTokenCount(pt), cls: "is-num" },
            { text: rsnT > 0 ? `${formatTokenCount(outT)} (${formatTokenCount(rsnT)})` : formatTokenCount(outT), cls: "is-num" },
            { text: formatTokenCount(ev.total_tokens), cls: "is-num is-strong" },
            { text: srcTxt, cls: srcCls },
          ];
          for (const c of cells) {
            tr.append(createEl("td", c.cls || "", c.text));
          }
          tbody.append(tr);
        }
        table.append(thead, tbody);
        tableWrap.append(table);
        section.append(tableWrap);
      }
    } else {
      section.append(
        createEl("p", "settings-footnote api-memory-empty", "当前统计时段内暂无伴学调用记录。")
      );
    }

    const statusEl = createEl(
      "p",
      `settings-save-result ${state.usageStatusTone || ""}`,
      state.usageStatusMessage || ""
    );
    statusEl.id = "companionUsageStatus";
    statusEl.setAttribute("role", "status");
    statusEl.hidden = !state.usageStatusMessage;
    section.append(statusEl);
    return section;
  }

  async function saveOverrideKey() {
    if (state.overrideBusy) return;
    const ov = state.overrideDraft;
    if (!ov.provider) {
      state.overrideMessage = "请先选择伴学专用服务商";
      state.overrideTone = "is-error";
      render();
      return;
    }
    state.overrideBusy = true;
    state.overrideMessage = "正在保存伴学专用密钥…";
    state.overrideTone = "";
    render();
    try {
      const res = await requestJson("/api/plugins/tiyouju-companion/override-key", {
        method: "PUT",
        body: {
          provider: ov.provider,
          model: ov.model || "",
          base_url: ov.base_url || "",
          api_key: ov.api_key || "",
        },
      });
      if (state.data) state.data.override_key = res.override_key;
      state.overrideDraft.api_key = "";
      state.overrideMessage = "已保存伴学专用密钥（仅本机加密存储）";
      state.overrideTone = "is-success";
      notify("已保存伴学专用密钥", "success");
      await loadCompanionSettings();
    } catch (error) {
      state.overrideMessage = error.message || "保存专用密钥失败";
      state.overrideTone = "is-error";
      notify(state.overrideMessage, "error");
    } finally {
      state.overrideBusy = false;
      render();
    }
  }

  async function clearOverrideKey() {
    if (state.overrideBusy) return;
    state.overrideBusy = true;
    state.overrideMessage = "";
    state.overrideTone = "";
    render();
    try {
      const res = await requestJson("/api/plugins/tiyouju-companion/override-key", { method: "DELETE" });
      if (state.data) state.data.override_key = res.override_key;
      state.overrideDraft = { provider: "", model: "", base_url: "", api_key: "" };
      state.overrideMessage = "已恢复默认共用题有据底座 API 密钥";
      state.overrideTone = "is-success";
      notify("已恢复共用主程序 API 密钥", "success");
      await loadCompanionSettings();
    } catch (error) {
      state.overrideMessage = error.message || "清空专用密钥失败";
      state.overrideTone = "is-error";
    } finally {
      state.overrideBusy = false;
      render();
    }
  }

  function applyUpdatedMemory(memoryPayload, message = "", tone = "") {
    if (state.data && memoryPayload && typeof memoryPayload === "object") {
      state.data.memory = memoryPayload;
    }
    state.memoryStatusMessage = message;
    state.memoryStatusTone = tone;
    render();
  }

  async function toggleMemoryRecording(paused) {
    if (state.memoryBusy) return;
    state.memoryBusy = true;
    state.memoryStatusMessage = "";
    state.memoryStatusTone = "";
    render();
    try {
      const res = await requestJson("/api/whiteboards/companion/memory", {
        method: "PUT",
        body: { recording_paused: Boolean(paused) },
      });
      applyUpdatedMemory(
        res.memory,
        paused ? "已暂停写入新记忆（仍按已有偏好伴学）" : "已恢复自动记录伴学记忆",
        "is-success"
      );
    } catch (error) {
      state.memoryStatusMessage = error.message || "切换记录状态失败";
      state.memoryStatusTone = "is-error";
    } finally {
      state.memoryBusy = false;
      render();
    }
  }

  async function addMemoryRule() {
    if (state.memoryBusy) return;
    const text = String(state.memoryAddText || "").trim();
    if (!text) {
      state.memoryStatusMessage = "请先填写一条想让伴学记住的偏好或规则";
      state.memoryStatusTone = "is-error";
      render();
      return;
    }
    state.memoryBusy = true;
    state.memoryStatusMessage = "";
    state.memoryStatusTone = "";
    render();
    try {
      const res = await requestJson("/api/whiteboards/companion/memory", {
        method: "POST",
        body: { kind: state.memoryAddKind || "preference", text, pinned: true },
      });
      state.memoryAddText = "";
      applyUpdatedMemory(res.memory, "已添加并置顶硬规则，白板伴学下一轮立即生效", "is-success");
    } catch (error) {
      state.memoryStatusMessage = error.message || "添加伴学记忆失败";
      state.memoryStatusTone = "is-error";
    } finally {
      state.memoryBusy = false;
      render();
    }
  }

  async function mutateMemoryItem(itemId, body, okMessage) {
    if (state.memoryBusy || !itemId) return;
    state.memoryBusy = true;
    state.memoryStatusMessage = "";
    state.memoryStatusTone = "";
    render();
    try {
      const res = await requestJson(`/api/whiteboards/companion/memory/${encodeURIComponent(itemId)}`, {
        method: "PATCH",
        body,
      });
      applyUpdatedMemory(res.memory, okMessage, "is-success");
    } catch (error) {
      state.memoryStatusMessage = error.message || "更新记忆条目失败";
      state.memoryStatusTone = "is-error";
    } finally {
      state.memoryBusy = false;
      render();
    }
  }

  async function removeMemoryItem(itemId) {
    if (state.memoryBusy || !itemId) return;
    state.memoryBusy = true;
    state.memoryStatusMessage = "";
    state.memoryStatusTone = "";
    render();
    try {
      const res = await requestJson(`/api/whiteboards/companion/memory/${encodeURIComponent(itemId)}`, {
        method: "DELETE",
      });
      applyUpdatedMemory(res.memory, "已删除该条记忆", "is-success");
    } catch (error) {
      state.memoryStatusMessage = error.message || "删除记忆条目失败";
      state.memoryStatusTone = "is-error";
    } finally {
      state.memoryBusy = false;
      render();
    }
  }

  async function triggerManualDream() {
    if (state.memoryBusy) return;
    state.memoryBusy = true;
    state.memoryStatusMessage = "正在执行睡眠整理与打分重编…";
    state.memoryStatusTone = "";
    render();
    try {
      const res = await requestJson("/api/whiteboards/companion/memory/dream", {
        method: "POST",
        body: { trigger: "manual", force: true },
        timeoutMs: SLOW_REQUEST_TIMEOUT_MS,
      });
      applyUpdatedMemory(res.memory, res.summary || "已完成伴学记忆整理", "is-success");
    } catch (error) {
      state.memoryStatusMessage = error.message || "记忆整理失败";
      state.memoryStatusTone = "is-error";
    } finally {
      state.memoryBusy = false;
      render();
    }
  }

  async function clearMemoryAll() {
    if (state.memoryBusy) return;
    if (typeof window !== "undefined" && typeof window.confirm === "function") {
      if (!window.confirm("确定清空全部伴学记忆？清空后不可恢复。")) return;
    }
    state.memoryBusy = true;
    state.memoryStatusMessage = "";
    state.memoryStatusTone = "";
    render();
    try {
      const res = await requestJson("/api/whiteboards/companion/memory", {
        method: "DELETE",
        body: { keep_pinned: false },
      });
      applyUpdatedMemory(res.memory, "已清空全部伴学记忆", "is-success");
    } catch (error) {
      state.memoryStatusMessage = error.message || "清空伴学记忆失败";
      state.memoryStatusTone = "is-error";
    } finally {
      state.memoryBusy = false;
      render();
    }
  }

  function applyUpdatedStickers(stickersPayload, message = "", tone = "") {
    if (state.data && stickersPayload && typeof stickersPayload === "object") {
      state.data.stickers = stickersPayload;
    }
    state.stickerStatusMessage = message;
    state.stickerStatusTone = tone;
    render();
  }

  async function updateStickerPersonaMode(personaKey, mode) {
    if (state.stickerBusy) return;
    state.stickerBusy = true;
    state.stickerStatusMessage = "";
    state.stickerStatusTone = "";
    render();
    try {
      const res = await requestJson("/api/whiteboards/companion/stickers", {
        method: "PUT",
        body: { persona_modes: { [personaKey]: mode } },
      });
      applyUpdatedStickers(res.stickers, "已保存老师的贴纸设置", "is-success");
    } catch (error) {
      state.stickerStatusMessage = error.message || "更新贴纸策略失败";
      state.stickerStatusTone = "is-error";
    } finally {
      state.stickerBusy = false;
      render();
    }
  }

  async function uploadStickerFiles(fileList) {
    const files = Array.from(fileList || []).filter(Boolean);
    if (!files.length || state.stickerBusy) return;
    state.stickerBusy = true;
    state.stickerStatusMessage = files.length > 1 ? `正在上传 ${files.length} 张表情包…` : "正在上传表情包…";
    state.stickerStatusTone = "";
    render();
    let uploaded = 0;
    let dupCount = 0;
    let vlmCount = 0;
    let latestStickers = null;
    try {
      for (const file of files.slice(0, 12)) {
        const form = new FormData();
        form.append("file", file);
        if (state.stickerUploadEmotion) form.append("emotion", state.stickerUploadEmotion);
        if (state.stickerUploadAutoTag && !state.stickerUploadEmotion) form.append("auto_tag", "1");
        const response = await fetch("/api/whiteboards/companion/stickers", {
          method: "POST",
          headers: { Accept: "application/json", "X-QB-Request": "1" },
          body: form,
          cache: "no-store",
        });
        const text = await response.text();
        const data = text ? JSON.parse(text) : {};
        if (!response.ok || data.ok === false) {
          throw new Error(data.error || `上传失败（HTTP ${response.status}）`);
        }
        if (data.stickers) latestStickers = data.stickers;
        if (data.duplicate) dupCount += 1;
        else uploaded += 1;
        if (data.vlm_tagged) vlmCount += 1;
      }
      const parts = [];
      if (uploaded) parts.push(`已上传 ${uploaded} 张`);
      if (vlmCount) parts.push(`AI 自动打标 ${vlmCount} 张`);
      if (dupCount) parts.push(`跳过重复 ${dupCount} 张`);
      applyUpdatedStickers(latestStickers, parts.join(" · ") || "已完成上传", "is-success");
    } catch (error) {
      if (latestStickers && state.data) state.data.stickers = latestStickers;
      state.stickerStatusMessage = error.message || "上传表情包失败";
      state.stickerStatusTone = "is-error";
    } finally {
      state.stickerBusy = false;
      render();
    }
  }

  async function mutateStickerItem(stickerId, body, okMessage) {
    if (state.stickerBusy || !stickerId) return;
    state.stickerBusy = true;
    state.stickerStatusMessage = "";
    state.stickerStatusTone = "";
    render();
    try {
      const res = await requestJson(`/api/whiteboards/companion/stickers/${encodeURIComponent(stickerId)}`, {
        method: "PATCH",
        body,
      });
      applyUpdatedStickers(res.stickers, okMessage, "is-success");
    } catch (error) {
      state.stickerStatusMessage = error.message || "更新表情包失败";
      state.stickerStatusTone = "is-error";
    } finally {
      state.stickerBusy = false;
      render();
    }
  }

  async function autoTagStickerItem(stickerId) {
    if (state.stickerBusy || !stickerId) return;
    state.stickerBusy = true;
    state.stickerStatusMessage = "正在调用看图模型识别情绪与画面梗…";
    state.stickerStatusTone = "";
    render();
    try {
      const res = await requestJson(`/api/whiteboards/companion/stickers/${encodeURIComponent(stickerId)}/auto-tag`, {
        method: "POST",
        body: {},
        timeoutMs: SLOW_REQUEST_TIMEOUT_MS,
      });
      applyUpdatedStickers(res.stickers, "已完成 AI 识图双标签标注", "is-success");
    } catch (error) {
      state.stickerStatusMessage = error.message || "AI 识图打标失败";
      state.stickerStatusTone = "is-error";
    } finally {
      state.stickerBusy = false;
      render();
    }
  }

  async function removeStickerItem(stickerId) {
    if (state.stickerBusy || !stickerId) return;
    state.stickerBusy = true;
    state.stickerStatusMessage = "";
    state.stickerStatusTone = "";
    render();
    try {
      const res = await requestJson(`/api/whiteboards/companion/stickers/${encodeURIComponent(stickerId)}`, {
        method: "DELETE",
      });
      applyUpdatedStickers(res.stickers, "已删除自定义表情包", "is-success");
    } catch (error) {
      state.stickerStatusMessage = error.message || "删除表情包失败";
      state.stickerStatusTone = "is-error";
    } finally {
      state.stickerBusy = false;
      render();
    }
  }

  function slowModelMismatch() {
    const config = state.intakeData?.config;
    const live = state.data?.status?.deep_brain;
    return state.draft?.dual_mode !== "fast_only" && live?.ready && config?.model &&
      (live.provider !== config.provider || live.model !== config.model);
  }

  function buildTeacherCard() {
    const draft = state.draft;
    const card = createEl("section", "tug-companion-settings-card teacher-profile");
    card.id = "companionTeacherPanel";
    const identity = createEl("div", "teacher-identity");
    const photo = createEl("img", "teacher-photo");
    photo.alt = "";
    const avatar = state.data.status?.avatar_url;
    photo.src = avatar?.startsWith("/api/whiteboards/companion/avatar") ? avatar : "/whiteboard/avatars/gentle.webp?v=1";
    const name = createEl("label", "teacher-name");
    const input = createEl("input");
    input.id = "apiCustomPersonaName";
    input.type = "text";
    input.maxLength = 16;
    input.value = draft.custom_persona_name || "随堂老师";
    input.disabled = state.fastBusy;
    input.addEventListener("input", () => {
      draft.custom_persona_name = input.value;
      syncDirtyUi();
    });
    name.append(createEl("span", "", "老师的称呼"), input);
    identity.append(photo, name);
    const field = createEl("label", "teacher-guidance");
    const heading = createEl("span", "teacher-guidance-head");
    const count = createEl("small");
    heading.append(createEl("strong", "", "教学约定"), count);
    const prompt = createEl("textarea");
    prompt.id = "apiCustomPersonaPrompt";
    prompt.placeholder = "写下你希望老师怎样核对、讲解和复盘。";
    prompt.maxLength = 240;
    prompt.rows = 7;
    prompt.value = draft.custom_persona_prompt || "";
    prompt.disabled = state.fastBusy;
    const updateCount = () => { count.textContent = `${prompt.value.length} / 240`; };
    updateCount();
    prompt.addEventListener("input", () => {
      draft.custom_persona_prompt = prompt.value;
      updateCount();
      syncDirtyUi();
    });
    field.append(heading, prompt);
    const footer = createEl("div", "teacher-footer");
    const feedback = createEl("span", "settings-save-result " + state.teacherTone,
      state.teacherTone === "is-error" || state.savingTeacher ? state.teacherMessage : hasUnsavedTeacherChanges() ? "有未保存的修改" : state.teacherMessage);
    feedback.id = "teacherSaveState";
    feedback.setAttribute("role", "status");
    const save = createEl("button", "button primary", state.savingTeacher ? "保存中…" : "保存教学约定");
    save.id = "saveTeacher";
    save.type = "button";
    save.disabled = state.fastBusy;
    save.addEventListener("click", () => {
      void saveCompanionSettings({ saveTeacher: true, saveModel: false });
    });
    footer.append(feedback, save);
    card.append(identity, field, footer);
    return card;
  }

  function buildBrainAndPersonaCard() {
    const comp = state.draft;
    const data = state.data || {};
    const engines = Array.isArray(data.engines) ? data.engines : [];
    const fastInfo = data.status?.fast_brain || {};
    const deepInfo = data.status?.deep_brain || {};

    const card = createEl("section", "tug-companion-settings-card tug-brain-card");
    card.id = "companionPluginBrainPanel";
    const statusBadge = createEl(
      "span",
      `api-state ${data.status?.api_ready ? "is-ready" : ""}`,
      data.status?.api_ready ? "模型已就绪" : "待配置模型"
    );
    card.append(
      createSectionHead("brain", "模型与分工", statusBadge, {
        subtitle: "快脑负责即时核对，慢脑负责推导和复盘。菜单中选择的模型可能暂未生效。",
      })
    );

    const controlGroup = createEl("div", "tug-comp-control-group");

    const tutorRow = createEl("div", "api-brain-control-row");
    const tutorMeta = createEl("div", "tug-brain-label-wrap");
    tutorMeta.append(
      createEl("span", "api-brain-label", "讲解方式"),
      createEl("small", "tug-brain-sublabel", "主动提问与「我做完了」由谁讲解；Codex 需先启动本机桥接，未连接时由随堂老师继续")
    );
    tutorRow.append(tutorMeta);
    const tutorSeg = createEl("div", "api-seg-pills");
    tutorSeg.id = "companionTutorRoute";
    const tutorButtons = [];
    let activeRoute = readTutorRoute();
    for (const [val, label] of Object.entries(TUTOR_ROUTE_LABELS)) {
      const btn = createEl("button", `api-seg-pill${activeRoute === val ? " is-active" : ""}`, label);
      btn.type = "button";
      btn.dataset.tutorRoute = val;
      btn.addEventListener("click", () => {
        activeRoute = val;
        for (const item of tutorButtons) item.classList.toggle("is-active", item.dataset.tutorRoute === val);
        writeTutorRoute(val);
      });
      tutorButtons.push(btn);
      tutorSeg.append(btn);
    }
    tutorRow.append(tutorSeg);
    controlGroup.append(tutorRow);

    const modeRow = createEl("div", "api-brain-control-row");
    const modeMeta = createEl("div", "tug-brain-label-wrap");
    modeMeta.append(
      createEl("span", "api-brain-label", "响应策略"),
      createEl("small", "tug-brain-sublabel", "选择需要启用的模型")
    );
    modeRow.append(modeMeta);
    const modeSeg = createEl("div", "api-seg-pills");
    modeSeg.id = "apiCompanionDualMode";
    for (const [val, label] of [["dual", "双脑协作"], ["fast_only", "仅快脑"], ["deep_only", "仅慢脑"]]) {
      const btn = createEl("button", `api-seg-pill${comp.dual_mode === val ? " is-active" : ""}`, label);
      btn.type = "button";
      btn.disabled = state.fastBusy;
      btn.addEventListener("click", () => {
        comp.dual_mode = val;
        void saveCompanionSettings({ silent: true, rollbackOnError: true });
      });
      modeSeg.append(btn);
    }
    modeRow.append(modeSeg);
    controlGroup.append(modeRow);

    if (comp.dual_mode !== "deep_only") {
      const fastSrcRow = createEl("div", "api-brain-control-row");
      const fastMeta = createEl("div", "tug-brain-label-wrap");
      fastMeta.append(
        createEl("span", "api-brain-label", "快脑模型"),
        createEl("small", "tug-brain-sublabel", "查看画布并核对当前步骤")
      );
      fastSrcRow.append(fastMeta);
      const srcSeg = createEl("div", "api-seg-pills");
      for (const [val, label] of [["auto", "自动极速"], ["custom", "自定义"]]) {
        const btn = createEl("button", `api-seg-pill${comp.fast_mode === val ? " is-active" : ""}`, label);
        btn.type = "button";
        btn.disabled = state.fastBusy;
        btn.addEventListener("click", () => {
          comp.fast_mode = val;
          if (val === "custom" && !comp.fast_provider && engines.length) {
            const firstReady = engines.find((e) => e.configured) || engines[0];
            comp.fast_provider = firstReady.provider;
            comp.fast_model = firstReady.models?.[0] || "";
          }
          const pickedEng = engines.find((e) => e.provider === comp.fast_provider);
          if (val === "auto" || (comp.fast_provider && comp.fast_model && pickedEng?.configured)) {
            void saveCompanionSettings({ silent: true, rollbackOnError: true });
          } else {
            render();
          }
        });
        srcSeg.append(btn);
      }
      fastSrcRow.append(srcSeg);
      controlGroup.append(fastSrcRow);

      if (comp.fast_mode === "custom") {
        const fields = createEl("div", "tug-companion-fields tug-comp-inset-fields");
        const fpLabel = createEl("label", "tug-companion-field");
        fpLabel.append(createEl("span", "", "快脑服务商"));
        const fpSelect = createEl("select");
        fpSelect.id = "apiFastProviderSelect";
        fpSelect.disabled = state.fastBusy;
        for (const eng of engines) {
          const opt = createEl("option", "", eng.label + (eng.configured ? "" : "（未填密钥）"));
          opt.value = eng.provider;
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
          state.fastTestMessage = "";
          if (eng?.configured && comp.fast_model) {
            void saveCompanionSettings({ silent: true, rollbackOnError: true });
          } else {
            render();
          }
        });
        fpLabel.append(fpSelect);

        const fmLabel = createEl("div", "tug-companion-field");
        fmLabel.append(createEl("span", "", "快脑模型 ID"));
        const activeEng = engines.find((e) => e.provider === comp.fast_provider);
        const fastTestBtn = createEl("button", "button small quiet tug-model-test-btn", state.fastTestBusy ? "测试中…" : "测试");
        fastTestBtn.id = "apiFastTestBtn";
        fastTestBtn.type = "button";
        fastTestBtn.title = "发送极短探测检查耗时；测试仅作诊断参考，无论是否通过均可正常使用";
        fastTestBtn.disabled = state.fastBusy || state.fastTestBusy || !comp.fast_provider || !comp.fast_model;
        fastTestBtn.addEventListener("click", () => {
          void runNonBlockingBrainTest("fast");
        });
        const fastModelCombo = buildModelSelectControl({
          selectId: "apiFastModelSelect",
          inputId: "apiFastModelInput",
          models: activeEng?.models || [],
          currentValue: comp.fast_model || "",
          placeholder: "例如 DeepSeek-Flash 或 MiniMax-M3",
          disabled: state.fastBusy,
          testButton: fastTestBtn,
          onPresetSelect: (modelId) => {
            comp.fast_model = modelId;
            state.fastTestMessage = "";
            if (activeEng?.configured) void saveCompanionSettings({ silent: true, rollbackOnError: true });
            else {
              render();
            }
          },
          onCustomInput: (modelId) => {
            comp.fast_model = modelId;
            syncDirtyUi();
          },
          onCustomCommit: (modelId) => {
            comp.fast_model = modelId;
            if (modelId && activeEng?.configured) void saveCompanionSettings({ silent: true, rollbackOnError: false });
          },
        });
        fmLabel.append(fastModelCombo);
        if (state.fastTestMessage) {
          const ftNote = createEl("small", `tug-test-status ${state.fastTestTone || ""}`, state.fastTestMessage);
          ftNote.id = "apiFastTestStatus";
          fmLabel.append(ftNote);
        }
        fields.append(fpLabel, fmLabel);

        const serverFallbackReason = String(
          data.status?.fast_fallback_reason || fastInfo.fallback_reason || ""
        );
        const liveFallbackReason = !comp.fast_provider
          ? "provider_empty"
          : !activeEng?.configured
            ? "key_missing"
            : !String(comp.fast_model || "").trim()
              ? "model_empty"
              : serverFallbackReason;
        if (["key_missing", "model_empty", "provider_empty"].includes(liveFallbackReason)) {
          const warnBox = createEl("div", "tug-brain-fallback-warn");
          warnBox.id = "apiFastFallbackWarn";
          warnBox.setAttribute("role", "alert");
          if (liveFallbackReason === "key_missing") {
            warnBox.append(createEl("span", "", "自定义未生效：该服务商尚未配置密钥，当前已回落至自动快脑。"));
            const cfgLink = createEl("a", "tug-fallback-link", "去配置 →");
            cfgLink.href = settingsHrefWithReturn("#apiSettingsCredentialPanel");
            warnBox.append(cfgLink);
          } else if (liveFallbackReason === "model_empty") {
            warnBox.append(createEl("span", "", "自定义未生效：尚未填写快脑模型 ID，当前已回落至自动快脑。"));
          } else {
            warnBox.append(createEl("span", "", "自定义未生效：请选择有效的快脑服务商，当前已回落至自动快脑。"));
          }
          fields.append(warnBox);
        }
        controlGroup.append(fields);
      } else {
        const routeStrip = createEl("div", "tug-brain-route-strip");
        routeStrip.append(createEl("span", `tug-route-dot${fastInfo.model ? " is-live" : ""}`));
        const routeCopy = createEl("div", "tug-route-copy");
        if (fastInfo.model) {
          routeCopy.append(
            createEl("span", "tug-route-kicker", "当前自动"),
            createEl(
              "code",
              "tug-route-model",
              `${fastInfo.provider_label ? `${fastInfo.provider_label} · ` : ""}${fastInfo.model}`
            ),
            createEl("span", "tug-route-mode", fastInfo.mode_label || "极速档")
          );
          if (comp.dual_mode === "dual" && deepInfo.model) {
            routeCopy.append(
              createEl("span", "tug-route-sep", "→"),
              createEl("span", "tug-route-kicker", "慢脑"),
              createEl("code", "tug-route-model is-deep", deepInfo.model)
            );
          }
        } else {
          routeCopy.append(
            createEl("span", "tug-route-fallback", "自动优先使用底座已配置的极速看图模型，或同引擎低思考档")
          );
        }
        routeStrip.append(routeCopy);
        controlGroup.append(routeStrip);
      }
    } else if (deepInfo.model) {
      const routeStrip = createEl("div", "tug-brain-route-strip");
      routeStrip.append(createEl("span", "tug-route-dot is-live"));
      const routeCopy = createEl("div", "tug-route-copy");
      routeCopy.append(
        createEl("span", "tug-route-kicker", "慢脑直答"),
        createEl(
          "code",
          "tug-route-model is-deep",
          `${deepInfo.provider_label ? `${deepInfo.provider_label} · ` : ""}${deepInfo.model}`
        )
      );
      routeStrip.append(routeCopy);
      controlGroup.append(routeStrip);
    }

    // 慢脑模型配置（与「设置 → API 配置 → 推理引擎」双向同步；选完即生效且测试不阻塞使用）
    if (comp.dual_mode !== "fast_only") {
      const intakeEngines = Array.isArray(state.intakeData?.engines) && state.intakeData.engines.length
        ? state.intakeData.engines
        : engines.map((e) => ({
            provider: e.provider,
            label: e.label,
            available: e.configured,
            default_model: e.models?.[0] || "",
            models: e.models || [],
          }));
      const slowRow = createEl("div", "api-brain-control-row");
      const slowMeta = createEl("div", "tug-brain-label-wrap");
      slowMeta.append(
        createEl("span", "api-brain-label", "慢脑模型"),
        createEl("small", "tug-brain-sublabel", "与主设置的推理引擎同步，选择后自动保存")
      );
      slowRow.append(slowMeta);
      controlGroup.append(slowRow);
      const mismatch = slowModelMismatch();
      const actual = createEl("div", "teacher-model" + (mismatch ? " is-fallback" : ""));
      actual.append(createEl("strong", "", mismatch ? "慢脑正在使用其他模型" : "当前慢脑"),
        createEl("span", "", deepInfo.ready ? [deepInfo.provider_label || deepInfo.provider, deepInfo.model].filter(Boolean).join(" · ") : "尚未就绪"));
      if (mismatch) {
        actual.append(createEl("small", "", `下方保存的选择尚未生效。当前来源为${deepInfo.source_label || data.status?.source_label || "其他配置"}。`));
      }
      controlGroup.append(actual);

      if (intakeEngines.length) {
        const slowFields = createEl("div", "tug-companion-fields tug-comp-inset-fields");
        const spLabel = createEl("label", "tug-companion-field");
        spLabel.append(createEl("span", "", "慢脑服务商"));
        const spSelect = createEl("select");
        spSelect.id = "apiSlowProviderSelect";
        spSelect.disabled = state.slowBusy;
        for (const eng of intakeEngines) {
          const opt = createEl("option", "", eng.label + (eng.available ? "" : "（未填密钥）"));
          opt.value = eng.provider;
          spSelect.append(opt);
        }
        if (!state.slowDraft.provider) {
          const fallbackEng = intakeEngines.find((e) => e.available) || intakeEngines[0];
          state.slowDraft.provider = fallbackEng.provider;
          state.slowDraft.model = fallbackEng.default_model || fallbackEng.models?.[0] || "";
        }
        spSelect.value = state.slowDraft.provider;
        spSelect.addEventListener("change", () => {
          state.slowDraft.provider = spSelect.value;
          const eng = intakeEngines.find((e) => e.provider === state.slowDraft.provider);
          const choices = state.intakeData?.models?.[state.slowDraft.provider] || eng?.models || [];
          state.slowDraft.model = eng?.default_model || choices[0] || "";
          state.slowMessage = "";
          if (state.slowDraft.model) void saveSlowBrain({ silent: true, rollbackOnError: true });
          else render();
        });
        spLabel.append(spSelect);

        const smLabel = createEl("div", "tug-companion-field");
        smLabel.append(createEl("span", "", "慢脑模型 ID"));
        const activeSlowEng = intakeEngines.find((e) => e.provider === state.slowDraft.provider);
        const slowChoices = state.intakeData?.models?.[state.slowDraft.provider] || activeSlowEng?.models || [];
        const slowTestBtn = createEl("button", "button small quiet tug-model-test-btn", state.slowTestBusy ? "测试中…" : "测试");
        slowTestBtn.id = "apiSlowTestBtn";
        slowTestBtn.type = "button";
        slowTestBtn.title = "发送极短探测检查耗时；测试仅作诊断参考，无论是否通过均可正常使用";
        slowTestBtn.disabled = state.slowBusy || state.slowTestBusy || !state.slowDraft.provider || !state.slowDraft.model;
        slowTestBtn.addEventListener("click", () => {
          void runNonBlockingBrainTest("slow");
        });
        const slowModelCombo = buildModelSelectControl({
          selectId: "apiSlowModelSelect",
          inputId: "apiSlowModelInput",
          models: slowChoices,
          currentValue: state.slowDraft.model || "",
          placeholder: "例如 MiniMax-M4、deepseek-reasoner",
          disabled: state.slowBusy,
          testButton: slowTestBtn,
          onPresetSelect: (modelId) => {
            state.slowDraft.model = modelId;
            void saveSlowBrain({ silent: true, rollbackOnError: true });
          },
          onCustomInput: (modelId) => {
            state.slowDraft.model = modelId;
            syncDirtyUi();
          },
          onCustomCommit: (modelId) => {
            state.slowDraft.model = modelId;
            if (modelId) void saveSlowBrain({ silent: true });
          },
        });
        smLabel.append(slowModelCombo);
        if (state.slowMessage) {
          const smNote = createEl("small", `tug-test-status ${state.slowTone || ""}`, state.slowMessage);
          smNote.id = "apiSlowStatus";
          smLabel.append(smNote);
        }
        slowFields.append(spLabel, smLabel);
        controlGroup.append(slowFields);
      }
    }

    card.append(controlGroup);

    const actions = createEl("div", "tug-companion-actions tug-card-footer-actions");
    const dirty = hasUnsavedBrainChanges() || hasUnsavedSlowChanges();
    const saveBtn = createEl(
      "button",
      `button small primary${dirty ? " is-dirty" : ""}`,
      state.fastBusy && !state.savingTeacher ? "保存中…" : dirty ? "保存修改" : "保存模型设置"
    );
    saveBtn.id = "apiFastApplyBtn";
    saveBtn.type = "button";
    saveBtn.disabled = state.fastBusy;
    saveBtn.addEventListener("click", () => {
      void saveCompanionSettings({ silent: false, rollbackOnError: false });
      if (state.slowDraft?.provider && state.slowDraft?.model && hasUnsavedSlowChanges()) {
        void saveSlowBrain({ silent: true, rollbackOnError: false });
      }
    });
    const dirtyTag = createEl("span", "tug-dirty-tag", "有未保存的改动");
    dirtyTag.id = "apiFastDirtyTag";
    dirtyTag.hidden = !dirty;
    const keyPoolLink = createEl("a", "button small quiet", "去主设置管理共享 API 密钥 →");
    keyPoolLink.href = settingsHrefWithReturn("#apiSettingsCredentialPanel");
    actions.append(saveBtn, dirtyTag, keyPoolLink);
    if (data.status?.monitor_enabled) {
      const monLink = createEl("a", "button small quiet", "后台实时监控 ↗");
      monLink.href = "/whiteboard/monitor";
      monLink.target = "_blank";
      monLink.rel = "noopener";
      actions.append(monLink);
    }
    if (state.fastMessage) {
      const status = createEl("span", `settings-save-result ${state.fastTone || ""}`, state.fastMessage);
      status.id = "apiFastStatus";
      status.setAttribute("role", "status");
      actions.append(status);
    }
    card.append(actions);
    return card;
  }

  function buildOverrideKeyCard() {
    const data = state.data || {};
    const engines = Array.isArray(data.engines) ? data.engines : [];
    const current = data.override_key || {};
    const ov = state.overrideDraft;

    const card = createEl("section", "tug-companion-settings-card tug-override-card");
    card.id = "companionOverrideKeyPanel";
    const ovBadge = createEl(
      "span",
      `api-state ${current.configured ? "is-ready" : ""}`,
      current.configured ? `已覆盖 · ${current.provider}` : "默认共用底座"
    );
    card.append(
      createSectionHead("key", "伴学专用 API 密钥（可选覆盖）", ovBadge, {
        subtitle: current.configured
          ? `当前伴学单独使用 ${current.provider}（${current.model || "默认模型"}，密钥 ${current.masked || "已加密"}），不影响主程序录题与答题密钥。`
          : "默认自动复用主程序「设置 → API 配置」里的密钥池；仅当你希望给伴学单独配一家服务商/密钥时才需要展开填写。",
      })
    );

    const details = createEl("details", "settings-advanced tug-comp-disclosure");
    details.open = Boolean(current.configured);
    details.append(
      createDisclosureSummary(current.configured ? "修改或清空伴学专用密钥" : "展开为伴学单独指定专用密钥")
    );

    const fields = createEl("div", "tug-companion-fields");
    const provLabel = createEl("label", "tug-companion-field");
    provLabel.append(createEl("span", "", "专用服务商"));
    const provSel = createEl("select");
    provSel.id = "companionOverrideProvider";
    provSel.disabled = state.overrideBusy;
    const emptyOpt = createEl("option", "", "请选择服务商…");
    emptyOpt.value = "";
    provSel.append(emptyOpt);
    for (const eng of engines) {
      const opt = createEl("option", "", eng.label);
      opt.value = eng.provider;
      provSel.append(opt);
    }
    provSel.value = ov.provider || "";
    provSel.addEventListener("change", () => {
      ov.provider = provSel.value;
      const eng = engines.find((e) => e.provider === ov.provider);
      if (eng && !ov.model) ov.model = eng.models?.[0] || "";
      render();
    });
    provLabel.append(provSel);

    const modelLabel = createEl("div", "tug-companion-field");
    modelLabel.append(createEl("span", "", "模型 ID"));
    const ovEng = engines.find((e) => e.provider === ov.provider);
    const ovModelCombo = buildModelSelectControl({
      selectId: "companionOverrideModelSelect",
      inputId: "companionOverrideModel",
      models: ovEng?.models || [],
      currentValue: ov.model || "",
      placeholder: "留空则用该厂家默认模型",
      disabled: state.overrideBusy,
      allowEmpty: true,
      emptyLabel: "使用该厂家默认模型",
      onPresetSelect: (modelId) => {
        ov.model = modelId;
      },
      onCustomInput: (modelId) => {
        ov.model = modelId;
      },
      onCustomCommit: (modelId) => {
        ov.model = modelId;
      },
    });
    modelLabel.append(ovModelCombo);

    const keyLabel = createEl("label", "tug-companion-field");
    keyLabel.append(createEl("span", "", "专用 API 密钥"));
    const keyInput = createEl("input");
    keyInput.id = "companionOverrideApiKey";
    keyInput.type = "password";
    keyInput.autocomplete = "off";
    keyInput.placeholder = current.configured ? "已保存（留空沿用当前密钥，输入则替换）" : "粘贴伴学专用 API Key";
    keyInput.value = ov.api_key || "";
    keyInput.disabled = state.overrideBusy;
    keyInput.addEventListener("input", () => {
      ov.api_key = keyInput.value;
    });
    keyLabel.append(keyInput);

    const urlLabel = createEl("label", "tug-companion-field");
    urlLabel.append(createEl("span", "", "自定义接口地址（可选）"));
    const urlInput = createEl("input");
    urlInput.id = "companionOverrideBaseUrl";
    urlInput.type = "url";
    urlInput.placeholder = "留空使用官方默认地址";
    urlInput.value = ov.base_url || "";
    urlInput.disabled = state.overrideBusy;
    urlInput.addEventListener("input", () => {
      ov.base_url = urlInput.value.trim();
    });
    urlLabel.append(urlInput);

    fields.append(provLabel, modelLabel, keyLabel, urlLabel);
    details.append(fields);

    const actions = createEl("div", "tug-companion-actions is-spaced");
    const saveOvBtn = createEl("button", "button small", state.overrideBusy ? "保存中…" : "保存专用密钥");
    saveOvBtn.id = "companionOverrideSaveBtn";
    saveOvBtn.type = "button";
    saveOvBtn.disabled = state.overrideBusy;
    saveOvBtn.addEventListener("click", () => {
      void saveOverrideKey();
    });
    actions.append(saveOvBtn);
    if (current.configured) {
      const clearOvBtn = createEl("button", "button small quiet", "清空并恢复共用底座");
      clearOvBtn.id = "companionOverrideClearBtn";
      clearOvBtn.type = "button";
      clearOvBtn.disabled = state.overrideBusy;
      clearOvBtn.addEventListener("click", () => {
        void clearOverrideKey();
      });
      actions.append(clearOvBtn);
    }
    if (state.overrideMessage) {
      const msg = createEl("span", `settings-save-result ${state.overrideTone || ""}`, state.overrideMessage);
      msg.setAttribute("role", "status");
      actions.append(msg);
    }
    details.append(actions);
    card.append(details);
    return card;
  }

  function renderMemoryItemRow(item, { mode = "active" } = {}) {
    const row = createEl("div", `api-memory-item${item.pinned ? " is-pinned" : ""}`);
    const main = createEl("div", "api-memory-item-main");
    main.append(createEl("div", "api-memory-item-text", item.text || ""));
    const meta = createEl("div", "api-memory-item-meta");
    if (item.pinned) {
      meta.append(createEl("span", "api-memory-chip is-pin", "置顶硬规则"));
    } else if (mode === "candidate") {
      meta.append(createEl("span", "api-memory-chip", `候选观察 · 跨 ${item.board_count || 1}/2 题`));
    } else if (mode === "cold") {
      meta.append(createEl("span", "api-memory-chip", `冷归档 · 分值 ${item.score ?? 0}`));
    } else {
      meta.append(createEl("span", "api-memory-chip", `分值 ${item.score ?? 0}`));
      meta.append(createEl("span", "api-memory-chip", `提及 ${item.mentions || 1} 次`));
      if ((item.board_count || 0) >= 2) {
        meta.append(createEl("span", "api-memory-chip", `跨 ${item.board_count} 题`));
      }
    }
    if ((item.helpful_count || 0) > 0 || (item.harmful_count || 0) > 0) {
      const utilParts = [];
      if ((item.helpful_count || 0) > 0) utilParts.push(`有效 ${item.helpful_count}`);
      if ((item.harmful_count || 0) > 0) utilParts.push(`待调 ${item.harmful_count}`);
      meta.append(createEl("span", "api-memory-chip", utilParts.join(" · ")));
    }
    if (mode !== "active" && item.kind_label) {
      meta.append(createEl("span", "api-memory-chip", item.kind_label));
    }
    if (item.origin === "ai_inference") {
      meta.append(createEl("span", "api-memory-chip", "AI 推断"));
    } else if (item.origin === "manual" || item.origin === "user_statement") {
      meta.append(createEl("span", "api-memory-chip", "本人设定"));
    }
    main.append(meta);
    if (Array.isArray(item.evidence) && item.evidence.length > 0) {
      const ev = item.evidence[0];
      const parts = [];
      if (ev.question_label) parts.push(ev.question_label);
      if (ev.date) parts.push(ev.date);
      if (ev.quote) parts.push(`「${ev.quote.slice(0, 48)}」`);
      if (parts.length) {
        main.append(createEl("div", "settings-footnote", `证据：${parts.join(" · ")}`));
      }
    }

    const ops = createEl("div", "api-memory-item-ops");
    if (mode === "cold") {
      const restoreBtn = createEl("button", "button small quiet", "恢复活跃");
      restoreBtn.type = "button";
      restoreBtn.disabled = state.memoryBusy;
      restoreBtn.addEventListener("click", () => {
        void mutateMemoryItem(item.id, { restore: true }, "已恢复为活跃记忆");
      });
      ops.append(restoreBtn);
    } else if (mode === "candidate") {
      const promoteBtn = createEl("button", "button small quiet", "置顶转正");
      promoteBtn.type = "button";
      promoteBtn.disabled = state.memoryBusy;
      promoteBtn.addEventListener("click", () => {
        void mutateMemoryItem(item.id, { pinned: true }, "已转正并置顶锁定");
      });
      ops.append(promoteBtn);
    } else {
      const pinBtn = createEl("button", "button small quiet", item.pinned ? "取消置顶" : "置顶");
      pinBtn.type = "button";
      pinBtn.disabled = state.memoryBusy;
      pinBtn.addEventListener("click", () => {
        void mutateMemoryItem(
          item.id,
          { pinned: !item.pinned },
          item.pinned ? "已取消置顶" : "已置顶为硬规则（慢脑不可改写）"
        );
      });
      ops.append(pinBtn);
    }
    const delBtn = createEl("button", "button small quiet", "删除");
    delBtn.type = "button";
    delBtn.disabled = state.memoryBusy;
    delBtn.addEventListener("click", () => {
      void removeMemoryItem(item.id);
    });
    ops.append(delBtn);
    row.append(main, ops);
    return row;
  }

  function buildMemoryCard() {
    const mem = state.data?.memory;
    if (!mem || typeof mem !== "object") return null;

    const section = createEl("section", "tug-companion-settings-card api-memory-card");
    section.id = "apiCompanionMemoryPanel";
    section.setAttribute("aria-labelledby", "apiCompanionMemoryTitle");

    const activeItems = Array.isArray(mem.active_items) ? mem.active_items : [];
    const candidateItems = Array.isArray(mem.candidate_items) ? mem.candidate_items : [];
    const coldItems = Array.isArray(mem.cold_items) ? mem.cold_items : [];
    const suppressedItems = Array.isArray(mem.suppressed_items) ? mem.suppressed_items : [];
    const pendingCount = Number(mem.pending_count || 0);
    const badgeTone = mem.recording_paused ? "is-pending" : activeItems.length ? "is-ready" : "";
    const badgeText = mem.recording_paused
      ? "已暂停记录"
      : activeItems.length
        ? `已记住 ${activeItems.length} 条`
        : "待积累";
    const badge = createEl("span", `api-state ${badgeTone}`, badgeText);
    badge.id = "apiCompanionMemoryBadge";
    section.append(
      createSectionHead("memory", "伴学记忆（快慢脑学习档案）", badge, {
        titleId: "apiCompanionMemoryTitle",
        subtitle: "白板伴学在后台静默学习你的引导偏好、做题习惯与节奏默契；全部保存在插件专属数据目录，随整库备份一起带走。",
      })
    );

    const pauseSwitch = createSwitchRow(
      "自动记录伴学记忆",
      "关闭后暂停写入新记忆，仍按已有偏好伴学",
      !mem.recording_paused,
      (checked) => {
        void toggleMemoryRecording(!checked);
      },
      state.memoryBusy
    );
    const pauseInput = pauseSwitch.querySelector("input");
    if (pauseInput) pauseInput.id = "apiCompanionMemoryRecordSwitch";
    section.append(pauseSwitch);

    const addRow = createEl("div", "api-memory-add-row");
    const kindLabel = createEl("label", "api-memory-field-kind");
    const kindSelect = createEl("select");
    kindSelect.id = "apiMemoryAddKind";
    kindSelect.disabled = state.memoryBusy;
    for (const [val, label] of [
      ["preference", "引导偏好"],
      ["strategy", "伴学自省规则"],
      ["habit", "做题习惯与薄弱点"],
      ["familiarity", "节奏默契"],
    ]) {
      const opt = createEl("option", "", label);
      opt.value = val;
      kindSelect.append(opt);
    }
    kindSelect.value = state.memoryAddKind || "preference";
    kindSelect.addEventListener("change", () => {
      state.memoryAddKind = kindSelect.value;
    });
    kindLabel.append(kindSelect);

    const textLabel = createEl("label", "api-memory-field-text");
    const textInput = createEl("input");
    textInput.id = "apiMemoryAddText";
    textInput.type = "text";
    textInput.maxLength = 160;
    textInput.autocomplete = "off";
    textInput.placeholder = "手动加一条硬规则（例如：我只写第一个式子时，别替我把后面式子全写出来）";
    textInput.value = state.memoryAddText || "";
    textInput.disabled = state.memoryBusy;
    textInput.addEventListener("input", () => {
      state.memoryAddText = textInput.value;
    });
    textInput.addEventListener("keydown", (event) => {
      if (!event || event.isComposing || event.keyCode === 229) return;
      if (event.key === "Enter" && !event.shiftKey && !event.ctrlKey && !event.metaKey) {
        if (typeof event.preventDefault === "function") event.preventDefault();
        void addMemoryRule();
      }
    });
    textLabel.append(textInput);

    const addBtn = createEl("button", "button small", "添加并置顶");
    addBtn.id = "apiMemoryAddBtn";
    addBtn.type = "button";
    addBtn.disabled = state.memoryBusy;
    addBtn.addEventListener("click", () => {
      void addMemoryRule();
    });
    addRow.append(kindLabel, textLabel, addBtn);
    section.append(addRow);

    const listWrap = createEl("div", "api-memory-groups");
    if (!activeItems.length) {
      listWrap.append(
        createEl(
          "p",
          "settings-footnote api-memory-empty",
          "当前还没有生效中的伴学记忆。你在白板聊天里随口纠正她，她会自动记住并跨题生效。"
        )
      );
    } else {
      for (const [kindKey, groupLabel] of [
        ["preference", "引导偏好与红线"],
        ["strategy", "伴学自省规则"],
        ["habit", "做题习惯与薄弱点"],
        ["familiarity", "节奏默契"],
      ]) {
        const groupItems = activeItems.filter((it) => it.kind === kindKey);
        if (!groupItems.length) continue;
        const groupBox = createEl("div", "api-memory-group");
        groupBox.append(createEl("div", "api-memory-group-title", `${groupLabel}（${groupItems.length}）`));
        for (const item of groupItems) {
          groupBox.append(renderMemoryItemRow(item, { mode: "active" }));
        }
        listWrap.append(groupBox);
      }
    }
    section.append(listWrap);

    if (candidateItems.length || coldItems.length) {
      const archiveDetails = createEl("details", "settings-advanced tug-comp-disclosure api-memory-archive");
      archiveDetails.append(
        createDisclosureSummary(`候选观察（${candidateItems.length}）与冷归档（${coldItems.length}）`)
      );
      const archiveBody = createEl("div", "api-memory-groups");
      for (const item of candidateItems) archiveBody.append(renderMemoryItemRow(item, { mode: "candidate" }));
      for (const item of coldItems) archiveBody.append(renderMemoryItemRow(item, { mode: "cold" }));
      archiveDetails.append(archiveBody);
      section.append(archiveDetails);
    }

    if (suppressedItems.length) {
      const supDetails = createEl("details", "settings-advanced tug-comp-disclosure api-memory-archive");
      supDetails.append(createDisclosureSummary(`已纠正/删除的 AI 判断（${suppressedItems.length}，不会再生效）`));
      const supBody = createEl("div", "api-memory-groups");
      for (const sup of suppressedItems) {
        const sRow = createEl("div", "api-memory-item");
        const sMain = createEl("div", "api-memory-item-main");
        const label = sup.reason === "corrected" ? "已纠正" : "已删除";
        sMain.append(createEl("div", "api-memory-item-text", `${sup.text}${sup.replacement ? ` → ${sup.replacement}` : ""}`));
        const sMeta = createEl("div", "api-memory-item-meta");
        sMeta.append(createEl("span", "api-memory-chip", label));
        if (sup.at) sMeta.append(createEl("span", "api-memory-chip", String(sup.at).slice(0, 10)));
        sMain.append(sMeta);
        const sOps = createEl("div", "api-memory-item-ops");
        const undoBtn = createEl("button", "button small quiet", "撤销抑制");
        undoBtn.type = "button";
        undoBtn.disabled = state.memoryBusy;
        undoBtn.addEventListener("click", () => {
          void (async () => {
            state.memoryBusy = true;
            render();
            try {
              const res = await requestJson(`/api/whiteboards/companion/memory/suppressed/${encodeURIComponent(sup.id)}`, { method: "DELETE" });
              if (state.data && res.memory) state.data.memory = res.memory;
              state.memoryStatusMessage = "已撤销抑制记录";
              state.memoryStatusTone = "is-success";
            } catch (err) {
              state.memoryStatusMessage = err.message || "撤销抑制失败";
              state.memoryStatusTone = "is-error";
            } finally {
              state.memoryBusy = false;
              render();
            }
          })();
        });
        sOps.append(undoBtn);
        sRow.append(sMain, sOps);
        supBody.append(sRow);
      }
      supDetails.append(supBody);
      section.append(supDetails);
    }

    const actions = createEl("div", "api-memory-actions");
    const dreamBtn = createEl(
      "button",
      "button small",
      state.memoryBusy ? "处理中…" : pendingCount ? `立即整理（${pendingCount} 条新线索）` : "立即整理"
    );
    dreamBtn.id = "apiMemoryDreamBtn";
    dreamBtn.type = "button";
    dreamBtn.disabled = state.memoryBusy;
    dreamBtn.addEventListener("click", () => {
      void triggerManualDream();
    });

    const totalAny = activeItems.length + candidateItems.length + coldItems.length + pendingCount;
    const clearBtn = createEl("button", "button small quiet", "清空记忆");
    clearBtn.id = "apiMemoryClearBtn";
    clearBtn.type = "button";
    clearBtn.disabled = state.memoryBusy || totalAny === 0;
    clearBtn.addEventListener("click", () => {
      void clearMemoryAll();
    });

    const statusText = state.memoryStatusMessage || mem.stats?.last_dream_summary || "";
    const statusEl = createEl("span", `settings-save-result ${state.memoryStatusTone || ""}`, statusText);
    statusEl.id = "apiMemoryStatus";
    statusEl.setAttribute("role", "status");
    actions.append(dreamBtn, clearBtn, statusEl);
    section.append(actions);
    return section;
  }

  function buildStickersCard() {
    const stk = state.data?.stickers;
    if (!stk || typeof stk !== "object" || stk.enabled !== true) return null;

    const section = createEl("section", "tug-companion-settings-card api-sticker-card");
    section.id = "apiCompanionStickerPanel";
    section.setAttribute("aria-labelledby", "apiCompanionStickerTitle");

    const customList = Array.isArray(stk.custom_stickers) ? stk.custom_stickers : [];
    const emotions = Array.isArray(stk.emotions) && stk.emotions.length
      ? stk.emotions
      : [
          { key: "cheer", label: "庆祝撒花" },
          { key: "proud", label: "点赞很稳" },
          { key: "pat", label: "摸摸安抚" },
          { key: "sweat", label: "擦汗笑哭" },
          { key: "shock", label: "瞳孔地震" },
          { key: "smug", label: "墨镜拿捏" },
          { key: "think", label: "灵光一闪" },
          { key: "coffee", label: "歇口打气" },
        ];
    const modes = stk.persona_modes || {};

    const badgeText = customList.length ? `8 张小橘子 · ${customList.length} 张自定义` : "内置 8 张动态小橘子";
    const badge = createEl("span", "api-state is-ready", badgeText);
    badge.id = "apiCompanionStickerBadge";
    section.append(
      createSectionHead("stickers", "伴学表情与贴纸", badge, {
        titleId: "apiCompanionStickerTitle",
        subtitle: "气泡贴纸默认克制偶发，优先匹配你教她或上传的表情包，内置小橘子兜底；也可直接在白板聊天框发图教她学表情包。",
      })
    );

    const modeGrid = createEl("div", "api-sticker-persona-grid");
    {
      const pkey = "custom";
      const plabel = "老师的贴纸";
      const row = createEl("label", "api-sticker-persona-row");
      row.append(createEl("span", "", plabel));
      const sel = createEl("select");
      sel.id = `apiStickerMode-${pkey}`;
      sel.disabled = state.stickerBusy;
      for (const [mval, mlabel] of [
        ["mixed", "优先自定义 + 小橘子"],
        ["builtin", "仅内置小橘子"],
        ["custom", "仅我的表情包"],
        ["off", "关闭贴纸"],
      ]) {
        const opt = createEl("option", "", mlabel);
        opt.value = mval;
        sel.append(opt);
      }
      sel.value = modes[pkey] || "mixed";
      sel.addEventListener("change", () => {
        void updateStickerPersonaMode(pkey, sel.value);
      });
      row.append(sel);
      modeGrid.append(row);
    }
    section.append(modeGrid);

    const builtinDetails = createEl("details", "settings-advanced tug-comp-disclosure api-sticker-builtin-box");
    builtinDetails.append(createDisclosureSummary("预览内置 8 张原创动态小橘子贴纸"));
    const builtinStrip = createEl("div", "api-sticker-builtin-strip");
    for (const em of emotions) {
      const tile = createEl("div", "api-sticker-builtin-tile");
      const art = createEl("div", "api-sticker-builtin-art");
      if (typeof window !== "undefined" && window.WhiteboardStickers?.renderBuiltinStickerSvg) {
        art.innerHTML = window.WhiteboardStickers.renderBuiltinStickerSvg(em.key);
      } else {
        art.textContent = em.caption || em.label;
      }
      tile.append(art, createEl("span", "api-sticker-builtin-label", em.label));
      builtinStrip.append(tile);
    }
    builtinDetails.append(builtinStrip);
    section.append(builtinDetails);

    const uploadRow = createEl("div", "api-sticker-upload-row");
    const emLabel = createEl("label", "api-sticker-upload-emotion");
    const emSel = createEl("select");
    emSel.id = "apiStickerUploadEmotion";
    emSel.disabled = state.stickerBusy;
    const autoOpt = createEl("option", "", "自动识别情绪分类");
    autoOpt.value = "";
    emSel.append(autoOpt);
    for (const em of emotions) {
      const opt = createEl("option", "", em.label);
      opt.value = em.key;
      emSel.append(opt);
    }
    emSel.value = state.stickerUploadEmotion || "";
    emSel.addEventListener("change", () => {
      state.stickerUploadEmotion = emSel.value;
    });
    emLabel.append(emSel);

    const autoTagLabel = createEl("label", "api-sticker-autotag-check");
    const autoTagBox = createEl("input");
    autoTagBox.id = "apiStickerUploadAutoTag";
    autoTagBox.type = "checkbox";
    autoTagBox.checked = Boolean(state.stickerUploadAutoTag);
    autoTagBox.disabled = state.stickerBusy;
    autoTagBox.addEventListener("change", () => {
      state.stickerUploadAutoTag = autoTagBox.checked;
    });
    autoTagLabel.append(autoTagBox, createEl("span", "", "上传时 AI 识图打标"));

    const fileInput = createEl("input");
    fileInput.id = "apiStickerFileInput";
    fileInput.type = "file";
    fileInput.accept = "image/png,image/gif,image/webp,image/jpeg";
    fileInput.multiple = true;
    fileInput.hidden = true;
    fileInput.addEventListener("change", () => {
      if (fileInput.files?.length) {
        void uploadStickerFiles(fileInput.files);
        fileInput.value = "";
      }
    });

    const uploadBtn = createEl("button", "button small", state.stickerBusy ? "处理中…" : "上传表情包");
    uploadBtn.id = "apiStickerUploadBtn";
    uploadBtn.type = "button";
    uploadBtn.disabled = state.stickerBusy;
    uploadBtn.addEventListener("click", () => {
      if (typeof fileInput.click === "function") fileInput.click();
    });
    uploadRow.append(emLabel, autoTagLabel, fileInput, uploadBtn);
    section.append(uploadRow);

    if (customList.length) {
      const gallery = createEl("div", "api-sticker-custom-grid");
      for (const item of customList) {
        const card = createEl("div", `api-sticker-custom-item${item.pinned ? " is-pinned" : ""}`);
        const thumb = createEl("img", "api-sticker-custom-thumb");
        thumb.src = item.url;
        thumb.alt = item.caption || item.emotion_label || "自定义表情包";
        thumb.loading = "lazy";

        const info = createEl("div", "api-sticker-custom-info");
        const itemEmSel = createEl("select");
        itemEmSel.disabled = state.stickerBusy;
        for (const em of emotions) {
          const opt = createEl("option", "", em.label);
          opt.value = em.key;
          itemEmSel.append(opt);
        }
        itemEmSel.value = item.emotion || "cheer";
        itemEmSel.addEventListener("change", () => {
          void mutateStickerItem(item.id, { emotion: itemEmSel.value }, "已更新表情情绪分类");
        });

        const tagsWrap = createEl("div", "api-memory-item-meta");
        if (item.pinned) tagsWrap.append(createEl("span", "api-memory-chip is-pin", "收藏置顶"));
        if (item.animated) tagsWrap.append(createEl("span", "api-memory-chip", "动图"));
        for (const t of (item.content_tags || []).slice(0, 3)) {
          tagsWrap.append(createEl("span", "api-memory-chip", t));
        }
        info.append(itemEmSel, tagsWrap);

        const itemOps = createEl("div", "api-sticker-custom-ops");
        const tagBtn = createEl("button", "button small quiet", "AI 打标");
        tagBtn.type = "button";
        tagBtn.disabled = state.stickerBusy;
        tagBtn.addEventListener("click", () => {
          void autoTagStickerItem(item.id);
        });
        const pinBtn = createEl("button", "button small quiet", item.pinned ? "取消置顶" : "置顶");
        pinBtn.type = "button";
        pinBtn.disabled = state.stickerBusy;
        pinBtn.addEventListener("click", () => {
          void mutateStickerItem(
            item.id,
            { pinned: !item.pinned },
            item.pinned ? "已取消置顶" : "已置顶收藏（抽样优先）"
          );
        });
        const delBtn = createEl("button", "button small quiet", "删除");
        delBtn.type = "button";
        delBtn.disabled = state.stickerBusy;
        delBtn.addEventListener("click", () => {
          void removeStickerItem(item.id);
        });
        itemOps.append(tagBtn, pinBtn, delBtn);

        card.append(thumb, info, itemOps);
        gallery.append(card);
      }
      section.append(gallery);
    } else {
      section.append(
        createEl(
          "p",
          "settings-footnote api-memory-empty",
          "尚未上传自定义表情包；当前默认使用内置 8 张原创动态小橘子。"
        )
      );
    }

    const statusEl = createEl(
      "p",
      `settings-save-result api-sticker-status ${state.stickerStatusTone || ""}`,
      state.stickerStatusMessage || ""
    );
    statusEl.id = "apiStickerStatus";
    statusEl.setAttribute("role", "status");
    statusEl.hidden = !state.stickerStatusMessage;
    section.append(statusEl);
    return section;
  }

  function currentPluginVersion() {
    const raw =
      state.pluginUpdateInfo?.current_version ||
      state.data?.plugin_version ||
      state.data?.status?.engine_version ||
      "";
    return String(raw || "").trim().replace(/^v/i, "");
  }

  async function checkCompanionPluginUpdate() {
    if (state.pluginUpdateBusy) return;
    state.pluginUpdateBusy = true;
    state.pluginUpdateAction = "check";
    state.pluginUpdateMessage = "正在检查伴学插件更新…";
    state.pluginUpdateTone = "";
    render();
    try {
      const res = await requestJson("/api/plugins/tiyouju-companion/check-update");
      state.pluginUpdateInfo = res;
      if (res.has_update && res.latest_version) {
        state.pluginUpdateMessage = `发现新版 v${res.latest_version}（个人记忆与设置自动保留）`;
        state.pluginUpdateTone = "is-success";
      } else if (!res.download_available) {
        state.pluginUpdateMessage = "云端暂未发布在线更新包，可在扩展中心导入本地包升级";
        state.pluginUpdateTone = "";
      } else {
        const ver = res.latest_version || res.current_version || currentPluginVersion();
        state.pluginUpdateMessage = `已是最新版本${ver ? `（v${ver}）` : ""}`;
        state.pluginUpdateTone = "is-success";
      }
    } catch (error) {
      state.pluginUpdateMessage = error.message || "检查更新失败";
      state.pluginUpdateTone = "is-error";
      notify(state.pluginUpdateMessage, "error");
    } finally {
      state.pluginUpdateBusy = false;
      state.pluginUpdateAction = "";
      render();
    }
  }

  async function applyCompanionPluginUpdate() {
    if (state.pluginUpdateBusy) return;
    state.pluginUpdateBusy = true;
    state.pluginUpdateAction = "update";
    state.pluginUpdateMessage = "正在下载并替换伴学插件（约 20 MB，数据安全保留）…";
    state.pluginUpdateTone = "";
    render();
    try {
      const res = await requestJson("/api/plugins/tiyouju-companion/update", {
        method: "POST",
        timeoutMs: 150000,
      });
      const ver = String(res.version || res.plugin?.version || "").trim().replace(/^v/i, "");
      state.pluginUpdateInfo = null;
      state.pluginUpdateMessage = `已更新至${ver ? ` v${ver}` : "最新版"}`;
      state.pluginUpdateTone = "is-success";
      notify(`白板伴学助手已更新至${ver ? ` v${ver}` : "最新版"}`, "success");
      if (typeof window !== "undefined") {
        window.dispatchEvent(new CustomEvent("tug:plugins-changed", { detail: { pluginId: "tiyouju-companion", action: "update" } }));
      }
      await loadCompanionSettings();
    } catch (error) {
      state.pluginUpdateMessage = error.message || "在线更新插件失败";
      state.pluginUpdateTone = "is-error";
      notify(state.pluginUpdateMessage, "error");
    } finally {
      state.pluginUpdateBusy = false;
      state.pluginUpdateAction = "";
      render();
    }
  }

  function updateDialogLivePill() {
    if (state.versionBadge) {
      const ver = currentPluginVersion();
      if (ver) {
        state.versionBadge.textContent = `v${ver}`;
        state.versionBadge.hidden = false;
      } else {
        state.versionBadge.hidden = true;
      }
    }
    if (!state.livePill) return;
    if (state.loading && !state.data) {
      state.livePill.className = "tug-dialog-live-pill";
      state.livePill.textContent = "同步状态…";
      return;
    }
    const status = state.data?.status;
    if (!status) {
      state.livePill.className = "tug-dialog-live-pill is-warn";
      state.livePill.textContent = "引擎未连接";
      return;
    }
    if (slowModelMismatch()) {
      state.livePill.className = "tug-dialog-live-pill is-warn";
      state.livePill.textContent = "慢脑与选择不一致";
    } else if (status.api_ready) {
      const modeLbl = DUAL_MODE_LABELS[state.draft?.dual_mode || status.dual_mode || "dual"] || "双脑协作";
      state.livePill.className = "tug-dialog-live-pill is-ready";
      state.livePill.textContent = `${modeLbl} · 已就绪`;
    } else {
      state.livePill.className = "tug-dialog-live-pill is-warn";
      state.livePill.textContent = "待配置模型";
    }
  }

  function syncNavActiveVisual(activeKey) {
    state.activeSection = activeKey;
    for (const entry of state.navButtons || []) {
      if (!entry || !entry.btn) continue;
      const isOn = entry.key === activeKey;
      entry.card.hidden = !isOn;
      entry.btn.className = `tug-companion-nav-btn${isOn ? " is-active" : ""}`;
      entry.btn.setAttribute("aria-current", isOn ? "true" : "false");
    }
  }

  function buildSectionNav(sections) {
    const nav = createEl("nav", "tug-companion-nav");
    nav.setAttribute("aria-label", "伴学插件设置分区");
    const list = createEl("div", "tug-companion-nav-list");
    state.navButtons = [];
    for (const sec of sections) {
      const isOn = state.activeSection === sec.key;
      const btn = createEl("button", `tug-companion-nav-btn${isOn ? " is-active" : ""}`);
      btn.type = "button";
      btn.dataset.section = sec.key;
      btn.setAttribute("aria-current", isOn ? "true" : "false");
      btn.append(createIconSpan(sec.icon, "tug-companion-nav-icon"));
      const copy = createEl("span", "tug-companion-nav-copy");
      copy.append(
        createEl("span", "tug-companion-nav-label", sec.label),
        createEl("small", "tug-companion-nav-sub", sec.sub || "")
      );
      btn.append(copy);
      btn.addEventListener("click", () => {
        syncNavActiveVisual(sec.key);
        if (state.mainScrollEl) state.mainScrollEl.scrollTop = 0;
      });
      state.navButtons.push({ key: sec.key, btn, card: sec.card });
      list.append(btn);
    }
    nav.append(list);

    const footer = createEl("div", "tug-companion-nav-foot");
    const verBox = createEl("div", "tug-companion-version-box");
    const ver = currentPluginVersion();
    const verRow = createEl("div", "tug-companion-version-row");
    verRow.append(
      createEl("span", "tug-companion-version-label", ver ? `插件版本 v${ver}` : "白板伴学助手")
    );
    const updInfo = state.pluginUpdateInfo;
    if (updInfo?.has_update && updInfo?.latest_version) {
      const updBtn = createEl(
        "button",
        "button small primary tug-companion-update-btn",
        state.pluginUpdateBusy && state.pluginUpdateAction === "update" ? "更新中…" : `更新至 v${updInfo.latest_version}`
      );
      updBtn.id = "companionDialogUpdateBtn";
      updBtn.type = "button";
      updBtn.disabled = state.pluginUpdateBusy;
      updBtn.addEventListener("click", () => {
        void applyCompanionPluginUpdate();
      });
      verRow.append(updBtn);
    } else {
      const chkBtn = createEl(
        "button",
        "button small quiet tug-companion-update-btn",
        state.pluginUpdateBusy && state.pluginUpdateAction === "check" ? "检查中…" : "检查更新"
      );
      chkBtn.id = "companionDialogCheckUpdateBtn";
      chkBtn.type = "button";
      chkBtn.disabled = state.pluginUpdateBusy;
      chkBtn.addEventListener("click", () => {
        void checkCompanionPluginUpdate();
      });
      verRow.append(chkBtn);
    }
    verBox.append(verRow);
    if (state.pluginUpdateMessage) {
      const msgEl = createEl(
        "p",
        `tug-companion-version-msg ${state.pluginUpdateTone || ""}`,
        state.pluginUpdateMessage
      );
      msgEl.id = "companionDialogUpdateStatus";
      msgEl.setAttribute("role", "status");
      verBox.append(msgEl);
    }
    footer.append(verBox);

    const keyLink = createEl("a", "tug-companion-nav-link", "管理共享 API 密钥 →");
    keyLink.href = "/settings#apiSettingsCredentialPanel";
    footer.append(keyLink);
    if (state.data?.status?.monitor_enabled) {
      const monLink = createEl("a", "tug-companion-nav-link", "后台实时监控 ↗");
      monLink.href = "/whiteboard/monitor";
      monLink.target = "_blank";
      monLink.rel = "noopener";
      footer.append(monLink);
    }
    nav.append(footer);
    return nav;
  }

  function render() {
    if (!state.host) return;
    const prevScrollTop =
      state.mainScrollEl && typeof state.mainScrollEl.scrollTop === "number" ? state.mainScrollEl.scrollTop : 0;
    updateDialogLivePill();

    const root = createEl("div", "tug-companion-settings-root");
    if (state.loading && !state.data) {
      const loadingBox = createEl("div", "tug-companion-loading");
      loadingBox.append(
        createEl("span", "tug-companion-spinner"),
        createEl("p", "settings-footnote", "正在读取伴学插件设置…")
      );
      root.append(loadingBox);
      state.mainScrollEl = null;
      state.host.replaceChildren(root);
      return;
    }
    if (!state.data || !state.draft) {
      const box = createEl("section", "tug-companion-settings-card tug-companion-error-card");
      box.append(createEl("p", "settings-save-result is-error", state.loadError || "独立伴学引擎未启用或暂不可达"));
      const retry = createEl("button", "button small primary", "重新读取");
      retry.type = "button";
      retry.addEventListener("click", () => {
        void loadCompanionSettings();
      });
      box.append(retry);
      root.append(box);
      state.mainScrollEl = null;
      state.host.replaceChildren(root);
      return;
    }

    const brainCard = buildBrainAndPersonaCard();
    const overrideCard = buildOverrideKeyCard();
    const usageCard = buildUsageCard();
    const memCard = buildMemoryCard();
    const stkCard = buildStickersCard();

    const teacherName = state.draft.custom_persona_name || "随堂老师";
    const ovConfigured = Boolean(state.data.override_key?.configured);
    const todayTokens = state.data.usage?.today?.total_tokens;
    const memObj = state.data.memory;
    const activeMemCount = Array.isArray(memObj?.active_items) ? memObj.active_items.length : 0;
    const customStickerCount = Array.isArray(state.data.stickers?.custom_stickers)
      ? state.data.stickers.custom_stickers.length
      : 0;

    const sections = [
      { key: "teacher", icon: "emblem", label: "我的老师", sub: teacherName, card: buildTeacherCard() },
      { key: "memory", icon: "memory", label: "长期记忆",
        sub: memObj?.recording_paused ? "已暂停记录" : `已记住 ${activeMemCount} 条`, card: memCard },
      { key: "brain", icon: "brain", label: "模型与分工",
        sub: slowModelMismatch() ? "慢脑与选择不一致" : DUAL_MODE_LABELS[state.draft.dual_mode] || "双脑协作", card: brainCard },
      { key: "usage", icon: "usage", label: "用量账单",
        sub: todayTokens ? `今日 ${formatTokenCount(todayTokens)}` : "查看调用记录", card: usageCard },
      { key: "stickers", icon: "stickers", label: "表情与贴纸",
        sub: `8 张内置 · ${customStickerCount} 张自定义`, card: stkCard },
      { key: "override", icon: "key", label: "专用 API 密钥",
        sub: ovConfigured ? state.data.override_key.provider : "使用主程序密钥", card: overrideCard },
    ].filter((section) => section.card);
    if (!sections.some((s) => s.key === state.activeSection)) {
      state.activeSection = sections[0]?.key || "brain";
    }

    const layout = createEl("div", "tug-companion-layout");
    const navEl = buildSectionNav(sections);
    const mainCol = createEl("div", "tug-companion-main");
    for (const sec of sections) {
      sec.card.hidden = sec.key !== state.activeSection;
      mainCol.append(sec.card);
    }

    layout.append(navEl, mainCol);
    root.append(layout);
    state.mainScrollEl = mainCol;
    state.host.replaceChildren(root);
    if (prevScrollTop > 0 && typeof mainCol.scrollTop === "number") {
      mainCol.scrollTop = prevScrollTop;
    }
  }

  function ensureDialog() {
    if (state.dialog && state.dialog.isConnected) return state.dialog;
    const dialog = createEl("dialog", "tug-plugin-dialog tug-companion-dialog");
    dialog.id = "companionPluginSettingsDialog";
    dialog.tabIndex = -1;
    dialog.setAttribute("aria-labelledby", "companionPluginSettingsTitle");

    const head = createEl("header", "tug-plugin-dialog-head");
    const headLeft = createEl("div", "tug-plugin-dialog-head-left");
    const emblem = createEl("div", "tug-plugin-dialog-emblem");
    emblem.setAttribute("aria-hidden", "true");
    emblem.innerHTML = SECTION_ICONS.emblem;
    const titleWrap = createEl("div", "tug-plugin-dialog-title-wrap");
    const title = createEl("h2", "tug-plugin-dialog-title", "伴学设置");
    title.id = "companionPluginSettingsTitle";
    const sub = createEl("p", "tug-plugin-dialog-sub", "在这里调整老师的讲解方式，查看记忆和模型用量。");
    titleWrap.append(title, sub);
    headLeft.append(emblem, titleWrap);

    const headRight = createEl("div", "tug-plugin-dialog-head-right");
    const versionBadge = createEl("span", "tug-dialog-version-pill", "");
    versionBadge.id = "companionDialogVersionBadge";
    versionBadge.hidden = true;
    state.versionBadge = versionBadge;
    const livePill = createEl("span", "tug-dialog-live-pill", "同步状态…");
    livePill.id = "companionDialogLivePill";
    state.livePill = livePill;
    const closeBtn = createEl("button", "tug-plugin-dialog-close");
    closeBtn.type = "button";
    closeBtn.setAttribute("aria-label", "关闭伴学设置");
    closeBtn.innerHTML = SECTION_ICONS.close;
    closeBtn.addEventListener("click", () => closeModal());
    headRight.append(versionBadge, livePill, closeBtn);
    head.append(headLeft, headRight);

    const body = createEl("div", "tug-plugin-dialog-body");
    dialog.append(head, body);
    dialog.addEventListener("click", (event) => {
      if (event.target === dialog) closeModal();
    });
    dialog.addEventListener("cancel", (event) => {
      event.preventDefault();
      closeModal();
    });
    ensureBeforeUnloadGuard();
    document.body.append(dialog);
    state.dialog = dialog;
    state.host = body;
    return dialog;
  }

  function openModal() {
    state.activeSection = "teacher";
    state.teacherMessage = "";
    state.teacherTone = "";
    state.fastMessage = "";
    state.fastTone = "";
    ensureBeforeUnloadGuard();
    const dialog = ensureDialog();
    if (typeof dialog.showModal === "function") {
      if (!dialog.open) dialog.showModal();
    } else {
      dialog.setAttribute("open", "open");
    }
    if (typeof dialog.focus === "function") {
      dialog.focus({ preventScroll: true });
    }
    void loadCompanionSettings();
  }

  function closeModal() {
    if (!state.dialog || state.fastBusy || state.slowBusy) return;
    if (hasUnsavedChanges() && !state.fastBusy) {
      const saveFirst = typeof window.confirm === "function"
        ? window.confirm("当前伴学设置尚未保存，点击「确定」立即保存并关闭，点击「取消」放弃修改。")
        : false;
      if (saveFirst) {
        void Promise.all([
          hasUnsavedBrainChanges() || hasUnsavedTeacherChanges()
            ? saveCompanionSettings({ silent: true, saveModel: hasUnsavedBrainChanges(), saveTeacher: hasUnsavedTeacherChanges() })
            : Promise.resolve(true),
          hasUnsavedSlowChanges()
            ? saveSlowBrain({ silent: true })
            : Promise.resolve(),
        ]).then((results) => {
          if (results.includes(false)) return;
          if (typeof state.dialog?.close === "function" && state.dialog.open) state.dialog.close();
          else state.dialog?.removeAttribute("open");
        });
        return;
      }
      if (state.data) syncDraftFromServer(state.data, state.intakeData);
    }
    if (typeof state.dialog.close === "function" && state.dialog.open) {
      state.dialog.close();
    } else {
      state.dialog.removeAttribute("open");
    }
  }

  function mount(container) {
    if (!container) return;
    ensureBeforeUnloadGuard();
    state.host = container;
    void loadCompanionSettings();
  }

  window.CompanionPluginSettings = {
    mount,
    openModal,
    closeModal,
    hasUnsavedChanges,
    refresh: loadCompanionSettings,
  };
})();
