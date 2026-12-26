(() => {
  "use strict";

  const state = {
    mounts: new Set(),
    plugins: [],
    activeSnapshot: null,
    activePromise: null,
    busyId: "",
    busyAction: "",
    refreshing: false,
    updateInfoById: {},
    cardStatusById: {},
    statusText: "",
    statusTone: "",
    infoDialog: null,
    wbSettingsDialog: null,
    companionSettingsLoadPromise: null,
  };

  function invalidateCompanionAssetCache() {
    state.companionSettingsLoadPromise = null;
  }

  function loadStylesheetOnce(id, href, { forceReload = false } = {}) {
    if (typeof document === "undefined") return Promise.resolve();
    let link = document.getElementById(id);
    if (link && !forceReload) return Promise.resolve();
    return new Promise((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        resolve();
      };
      const timer = typeof setTimeout === "function" ? setTimeout(finish, 1500) : null;
      const onDone = () => {
        if (timer) clearTimeout(timer);
        finish();
      };
      if (!link) {
        link = document.createElement("link");
        link.id = id;
        link.rel = "stylesheet";
        document.head.append(link);
      }
      link.onload = onDone;
      link.onerror = onDone;
      link.href = href;
    });
  }

  function loadScriptDynamic(src) {
    return new Promise((resolve) => {
      if (typeof document === "undefined") {
        resolve(false);
        return;
      }
      const script = document.createElement("script");
      script.src = src;
      script.async = true;
      script.onload = () => resolve(true);
      script.onerror = () => resolve(false);
      document.head.append(script);
    });
  }

  function ensureCompanionSettingsLoaded({ forceReload = false } = {}) {
    const existing = typeof window !== "undefined" ? window.CompanionPluginSettings : null;
    if (!forceReload && existing && !existing.__stub && typeof existing.openModal === "function") {
      return Promise.resolve(existing);
    }
    if (!forceReload && state.companionSettingsLoadPromise) {
      return state.companionSettingsLoadPromise;
    }
    const bust = Date.now();
    const task = (async () => {
      const cssReady = loadStylesheetOnce("tugCompanionSettingsCss", `/static/companion-plugin-settings.css?v=${bust}`, {
        forceReload: true,
      });
      if (
        typeof window !== "undefined" &&
        (!window.WhiteboardStickers || !Array.isArray(window.WhiteboardStickers.STICKER_ORDER) || !window.WhiteboardStickers.STICKER_ORDER.length)
      ) {
        await loadScriptDynamic(`/static/whiteboard-stickers.js?v=${bust}`);
      }
      await Promise.all([cssReady, loadScriptDynamic(`/static/companion-plugin-settings.js?v=${bust}`)]);
      const loaded = typeof window !== "undefined" ? window.CompanionPluginSettings || null : null;
      if (!loaded || loaded.__stub) {
        state.companionSettingsLoadPromise = null;
      }
      return loaded;
    })();
    state.companionSettingsLoadPromise = task;
    return task;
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

  async function requestJson(url, { method = "GET", body } = {}) {
    const headers = { Accept: "application/json", "X-QB-Request": "1" };
    const init = { method, headers, cache: "no-store" };
    if (body !== undefined) {
      headers["Content-Type"] = "application/json";
      init.body = JSON.stringify(body);
    }
    const resp = await fetch(url, init);
    const text = await resp.text();
    let data = {};
    if (text) {
      try {
        data = JSON.parse(text);
      } catch (_) {
        data = { error: text };
      }
    }
    if (!resp.ok || data.ok === false) {
      throw new Error(data.error || `操作失败（HTTP ${resp.status}）`);
    }
    return data;
  }

  async function loadActive({ force = false } = {}) {
    if (!force && state.activeSnapshot) return state.activeSnapshot;
    if (!force && state.activePromise) return state.activePromise;
    state.activePromise = requestJson("/api/plugins/active")
      .then((data) => {
        state.activeSnapshot = data;
        return data;
      })
      .finally(() => {
        state.activePromise = null;
      });
    return state.activePromise;
  }

  function isEnabled(pluginId) {
    return Boolean(state.activeSnapshot?.plugins?.[pluginId]?.enabled);
  }

  function isRunning(pluginId) {
    return Boolean(state.activeSnapshot?.plugins?.[pluginId]?.running);
  }

  function isPromptDismissed(pluginId) {
    return Boolean(state.activeSnapshot?.plugins?.[pluginId]?.prompt_dismissed);
  }

  function broadcastChange(detail = {}) {
    if (typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent("tug:plugins-changed", { detail }));
    }
  }

  function setCardStatus(pluginId, text, tone = "") {
    if (!pluginId) return;
    if (!text) {
      delete state.cardStatusById[pluginId];
    } else {
      state.cardStatusById[pluginId] = { text, tone };
    }
  }

  function deriveActiveSnapshotFromList(listData) {
    const pluginsList = Array.isArray(listData?.plugins) ? listData.plugins : [];
    const map = {};
    for (const p of pluginsList) {
      if (!p || !p.id) continue;
      map[p.id] = {
        enabled: Boolean(p.enabled),
        installed: Boolean(p.installed),
        running: Boolean(p.running),
        version: String(p.version || ""),
        prompt_dismissed: Boolean(p.prompt_dismissed),
        discovery_prompt: p.discovery_prompt || null,
        entitlement: p.entitlement || null,
      };
    }
    return {
      ok: true,
      app_version: String(listData?.app_version || ""),
      plugins: map,
      dismissed_prompts: Array.isArray(listData?.dismissed_prompts) ? listData.dismissed_prompts : [],
      onenote_detected: Boolean(listData?.onenote_detected),
    };
  }

  async function refreshAll({ manual = false } = {}) {
    if (state.refreshing) return null;
    state.refreshing = true;
    if (manual) {
      state.statusText = "正在同步本机插件运行状态…";
      state.statusTone = "";
    }
    renderAllMounts();
    try {
      const listData = await requestJson("/api/plugins");
      state.plugins = Array.isArray(listData.plugins) ? listData.plugins : [];
      state.activeSnapshot = deriveActiveSnapshotFromList(listData);
      if (manual) {
        state.statusText = "已同步本机插件安装与运行状态（如需检查云端新版，请点对应插件的「检查更新」）";
        state.statusTone = "is-success";
        notify("已刷新本机插件状态", "success");
      }
      return listData;
    } catch (error) {
      state.statusText = error.message || "未能读取扩展列表";
      state.statusTone = "is-error";
      if (manual) notify(state.statusText, "error");
      return null;
    } finally {
      state.refreshing = false;
      renderAllMounts();
    }
  }

  async function togglePlugin(pluginId, enabled) {
    if (state.busyId) return;
    state.busyId = pluginId;
    state.statusText = enabled ? "正在启用插件…" : "正在停用插件…";
    state.statusTone = "";
    renderAllMounts();
    try {
      const res = await requestJson(`/api/plugins/${encodeURIComponent(pluginId)}/toggle`, {
        method: "POST",
        body: { enabled: Boolean(enabled) },
      });
      await refreshAll();
      const extra =
        Array.isArray(res.cascade_disabled) && res.cascade_disabled.length
          ? "（已联动停用依赖插件）"
          : Array.isArray(res.cascade_enabled) && res.cascade_enabled.length
            ? "（已联动开启前置插件）"
            : "";
      state.statusText = `${res.plugin?.name || pluginId}${enabled ? "已启用" : "已停用"}${extra}`;
      state.statusTone = "is-success";
      notify(state.statusText, "success");
      broadcastChange({ pluginId, action: "toggle", enabled: Boolean(enabled), active: state.activeSnapshot });
    } catch (error) {
      state.statusText = error.message || "切换插件状态失败";
      state.statusTone = "is-error";
      notify(state.statusText, "error");
    } finally {
      state.busyId = "";
      renderAllMounts();
    }
  }

  async function installPlugin(pluginId) {
    if (state.busyId) return null;
    state.busyId = pluginId;
    state.statusText = "正在免费安装并启动插件…";
    state.statusTone = "";
    renderAllMounts();
    try {
      const res = await requestJson(`/api/plugins/${encodeURIComponent(pluginId)}/install`, {
        method: "POST",
      });
      if (pluginId === "tiyouju-companion") invalidateCompanionAssetCache();
      await refreshAll();
      state.statusText = `${res.plugin?.name || pluginId} 已安装并启用`;
      state.statusTone = "is-success";
      notify(state.statusText, "success");
      broadcastChange({ pluginId, action: "install", enabled: true, active: state.activeSnapshot });
      return res;
    } catch (error) {
      state.statusText = error.message || "安装插件失败";
      state.statusTone = "is-error";
      notify(state.statusText, "error");
      throw error;
    } finally {
      state.busyId = "";
      renderAllMounts();
    }
  }

  async function installPluginArchive(pluginId, file) {
    if (!file || state.busyId) return null;
    state.busyId = pluginId;
    state.statusText = `正在导入离线插件包 ${file.name}…`;
    state.statusTone = "";
    renderAllMounts();
    try {
      const form = new FormData();
      form.append("archive", file);
      const resp = await fetch(`/api/plugins/${encodeURIComponent(pluginId)}/install-archive`, {
        method: "POST",
        headers: { Accept: "application/json", "X-QB-Request": "1" },
        body: form,
        cache: "no-store",
      });
      const text = await resp.text();
      const data = text ? JSON.parse(text) : {};
      if (!resp.ok || data.ok === false) {
        throw new Error(data.error || `导入失败（HTTP ${resp.status}）`);
      }
      await refreshAll();
      state.statusText = `${data.plugin?.name || pluginId} 已从离线包安装并启用`;
      state.statusTone = "is-success";
      notify(state.statusText, "success");
      broadcastChange({ pluginId, action: "install-archive", enabled: true, active: state.activeSnapshot });
      return data;
    } catch (error) {
      state.statusText = error.message || "导入插件包失败";
      state.statusTone = "is-error";
      notify(state.statusText, "error");
      throw error;
    } finally {
      state.busyId = "";
      state.busyAction = "";
      renderAllMounts();
    }
  }

  async function checkPluginUpdate(pluginId, pluginName = "") {
    if (state.busyId) return null;
    state.busyId = pluginId;
    state.busyAction = "check-update";
    const checkingMsg = `正在检查「${pluginName || pluginId}」是否有新版本…`;
    state.statusText = checkingMsg;
    state.statusTone = "";
    setCardStatus(pluginId, "正在检查云端版本…", "");
    renderAllMounts();
    try {
      const res = await requestJson(`/api/plugins/${encodeURIComponent(pluginId)}/check-update`);
      state.updateInfoById[pluginId] = res;
      if (res.requires_host_upgrade && res.min_host_version) {
        state.statusText = `云端新版（v${res.latest_version || ""}）需要题有据主程序 ≥ v${res.min_host_version}，请先升级主程序`;
        state.statusTone = "";
        setCardStatus(pluginId, state.statusText, "");
      } else if (res.has_update && res.latest_version) {
        state.statusText = `${pluginName || pluginId} 发现新版 v${res.latest_version}，点击「更新至 v${res.latest_version}」即可在线升级（数据自动保留）`;
        state.statusTone = "is-success";
        setCardStatus(pluginId, `发现新版 v${res.latest_version}，点击上方按钮即可在线更新（个人数据自动保留）`, "is-success");
      } else if (res.local_newer) {
        state.statusText = `本机 v${res.current_version} 领先云端 v${res.latest_version}，无需更新`;
        state.statusTone = "is-success";
        setCardStatus(pluginId, state.statusText, "is-success");
      } else if (!res.download_available) {
        state.statusText = "官方云端暂未提供该插件的在线更新包，可通过「导入更新包」手动升级";
        state.statusTone = "";
        setCardStatus(pluginId, "云端暂未提供在线更新包，可通过「导入更新包」升级", "");
      } else {
        const verLabel = res.latest_version || res.current_version;
        state.statusText = `${pluginName || pluginId} 已是最新版本${verLabel ? `（v${verLabel}）` : ""}`;
        state.statusTone = "is-success";
        setCardStatus(pluginId, `已是云端最新版${verLabel ? `（v${verLabel}）` : ""}`, "is-success");
      }
      notify(state.statusText, "info");
      return res;
    } catch (error) {
      state.statusText = error.message || "检查插件更新失败";
      state.statusTone = "is-error";
      setCardStatus(pluginId, state.statusText, "is-error");
      notify(state.statusText, "error");
      throw error;
    } finally {
      state.busyId = "";
      state.busyAction = "";
      renderAllMounts();
    }
  }

  async function updatePluginOnline(pluginId, pluginName = "") {
    if (state.busyId) return null;
    state.busyId = pluginId;
    state.busyAction = "update";
    state.statusText = `正在在线下载并更新「${pluginName || pluginId}」（个人数据将安全保留）…`;
    state.statusTone = "";
    setCardStatus(pluginId, "正在下载并替换插件程序（约 20 MB，个人数据将自动保留）…", "");
    renderAllMounts();
    try {
      const res = await requestJson(`/api/plugins/${encodeURIComponent(pluginId)}/update`, {
        method: "POST",
      });
      delete state.updateInfoById[pluginId];
      if (pluginId === "tiyouju-companion") invalidateCompanionAssetCache();
      await refreshAll();
      const verLabel = res.version || res.plugin?.version || "";
      state.statusText = `${res.plugin?.name || pluginName || pluginId} 已更新至${verLabel ? ` v${verLabel}` : "最新版"}（用户数据已保留）`;
      state.statusTone = "is-success";
      setCardStatus(pluginId, `已更新至${verLabel ? ` v${verLabel}` : "最新版"}（用户数据已保留）`, "is-success");
      notify(state.statusText, "success");
      broadcastChange({ pluginId, action: "update", enabled: Boolean(res.plugin?.enabled), active: state.activeSnapshot });
      return res;
    } catch (error) {
      state.statusText = error.message || "在线更新插件失败";
      state.statusTone = "is-error";
      setCardStatus(pluginId, state.statusText, "is-error");
      notify(state.statusText, "error");
      throw error;
    } finally {
      state.busyId = "";
      state.busyAction = "";
      renderAllMounts();
    }
  }

  async function uninstallPlugin(pluginId, pluginName) {
    if (state.busyId) return;
    if (typeof window !== "undefined" && typeof window.confirm === "function") {
      const ok = window.confirm(
        `确定卸载「${pluginName || pluginId}」程序文件？\n\n你的伴学记忆、个人设置和白板草稿都会安全保留，随时可免费重新安装。`
      );
      if (!ok) return;
    }
    state.busyId = pluginId;
    state.statusText = "正在卸载插件程序（保留用户数据）…";
    state.statusTone = "";
    renderAllMounts();
    try {
      await requestJson(`/api/plugins/${encodeURIComponent(pluginId)}/uninstall`, { method: "POST" });
      await refreshAll();
      state.statusText = `${pluginName || pluginId} 已卸载（用户数据已保留）`;
      state.statusTone = "is-success";
      notify(state.statusText, "success");
      broadcastChange({ pluginId, action: "uninstall", enabled: false, active: state.activeSnapshot });
    } catch (error) {
      state.statusText = error.message || "卸载失败";
      state.statusTone = "is-error";
      notify(state.statusText, "error");
    } finally {
      state.busyId = "";
      renderAllMounts();
    }
  }

  async function dismissPrompt(pluginId) {
    const res = await requestJson(`/api/plugins/${encodeURIComponent(pluginId)}/dismiss-prompt`, {
      method: "POST",
    });
    if (state.activeSnapshot?.plugins?.[pluginId]) {
      state.activeSnapshot.plugins[pluginId].prompt_dismissed = true;
    }
    if (state.activeSnapshot && Array.isArray(res.dismissed_prompts)) {
      state.activeSnapshot.dismissed_prompts = res.dismissed_prompts;
    }
    broadcastChange({ pluginId, action: "dismiss-prompt", active: state.activeSnapshot });
    return res;
  }

  function openSimpleInfoDialog(title, lines) {
    if (!state.infoDialog || !state.infoDialog.isConnected) {
      const dlg = createEl("dialog", "tug-plugin-dialog");
      dlg.id = "tugPluginInfoDialog";
      dlg.style.width = "min(520px, calc(100vw - 28px))";
      dlg.addEventListener("click", (e) => {
        if (e.target === dlg && typeof dlg.close === "function") dlg.close();
      });
      document.body.append(dlg);
      state.infoDialog = dlg;
    }
    const dlg = state.infoDialog;
    const head = createEl("header", "tug-plugin-dialog-head");
    const tw = createEl("div", "tug-plugin-dialog-title-wrap");
    tw.append(createEl("h2", "tug-plugin-dialog-title", title));
    const closeBtn = createEl("button", "tug-plugin-dialog-close", "✕");
    closeBtn.type = "button";
    closeBtn.addEventListener("click", () => {
      if (typeof dlg.close === "function") dlg.close();
      else dlg.removeAttribute("open");
    });
    head.append(tw, closeBtn);
    const body = createEl("div", "tug-plugin-dialog-body");
    for (const line of lines) {
      body.append(createEl("p", "tug-plugin-summary", line));
    }
    dlg.replaceChildren(head, body);
    if (typeof dlg.showModal === "function") {
      if (!dlg.open) dlg.showModal();
    } else {
      dlg.setAttribute("open", "open");
    }
  }

  const WB_STORAGE_KEYS = Object.freeze({
    penConfigs: "tiyouju_wb_pen_configs_v2",
    pressureCurve: "tiyouju_wb_pressure_curve_v1",
    velocityPressure: "tiyouju_wb_velocity_pressure_v1",
    holdDelayMs: "tiyouju_wb_hold_delay_ms_v1",
    paperStyle: "tiyouju_wb_paper_style_v1",
    palmReject: "tiyouju_wb_palm_reject_v1",
    stylusLowLatencyMigrated: "tiyouju_wb_stylus_low_latency_v1",
  });

  const WB_DEFAULT_PEN_SLOTS = Object.freeze([
    { color: "#1c242b", alpha: 1, thickness: 3.5, nib: "fountain", dashed: false, stabilization: false, autocorrect: true, scratchErase: true, snapAnchors: true, pressure: true },
    { color: "#c93b2b", alpha: 1, thickness: 2.6, nib: "ballpoint", dashed: false, stabilization: false, autocorrect: true, scratchErase: true, snapAnchors: true, pressure: true },
    { color: "#2255cc", alpha: 1, thickness: 2.6, nib: "ballpoint", dashed: false, stabilization: false, autocorrect: true, scratchErase: true, snapAnchors: true, pressure: true },
    { color: "#157a5e", alpha: 1, thickness: 2.8, nib: "fountain", dashed: false, stabilization: false, autocorrect: true, scratchErase: true, snapAnchors: true, pressure: true },
    { color: "#eab308", alpha: 0.36, thickness: 24, nib: "highlighter", dashed: false, stabilization: false, autocorrect: true, scratchErase: false, snapAnchors: false, pressure: false },
  ]);

  function readLocalPref(key, fallback) {
    try {
      const val = window.localStorage.getItem(key);
      return val == null ? fallback : val;
    } catch (_) {
      return fallback;
    }
  }

  function writeLocalPref(key, value) {
    try {
      window.localStorage.setItem(key, String(value));
    } catch (_) {
      /* ignore storage errors */
    }
  }

  function loadWhiteboardSettingsDraft() {
    const slots = WB_DEFAULT_PEN_SLOTS.map((item) => ({ ...item }));
    try {
      const raw = readLocalPref(WB_STORAGE_KEYS.penConfigs, "");
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          for (let i = 0; i < Math.min(slots.length, parsed.length); i += 1) {
            if (parsed[i] && typeof parsed[i] === "object") {
              slots[i] = { ...slots[i], ...parsed[i] };
            }
          }
        }
      }
    } catch (_) {
      /* ignore corrupted prefs */
    }
    const primary = slots[0];
    const curve = readLocalPref(WB_STORAGE_KEYS.pressureCurve, "standard");
    const hold = Number(readLocalPref(WB_STORAGE_KEYS.holdDelayMs, "750"));
    const paper = readLocalPref(WB_STORAGE_KEYS.paperStyle, "blank");
    return {
      slots,
      nib: ["fountain", "ballpoint", "marker"].includes(primary.nib) ? primary.nib : "fountain",
      pressure: primary.pressure !== false,
      pressureCurve: ["soft", "standard", "firm"].includes(curve) ? curve : "standard",
      velocityPressure: readLocalPref(WB_STORAGE_KEYS.velocityPressure, "0") === "1",
      stabilization: Boolean(primary.stabilization),
      autocorrect: primary.autocorrect !== false,
      holdDelayMs: [500, 750, 1100].includes(hold) ? hold : 750,
      scratchErase: primary.scratchErase !== false,
      snapAnchors: primary.snapAnchors !== false,
      paperStyle: ["blank", "dot", "grid", "ruled"].includes(paper) ? paper : "blank",
      palmReject: readLocalPref(WB_STORAGE_KEYS.palmReject, "0") === "1",
    };
  }

  function saveWhiteboardSettingsDraft(draft) {
    const nextSlots = (Array.isArray(draft.slots) ? draft.slots : WB_DEFAULT_PEN_SLOTS).map((slot, idx) => {
      if (idx === 4) {
        return {
          ...slot,
          nib: "highlighter",
          autocorrect: Boolean(draft.autocorrect),
        };
      }
      return {
        ...slot,
        nib: idx === 0 ? draft.nib : (slot.nib || draft.nib),
        pressure: Boolean(draft.pressure),
        stabilization: Boolean(draft.stabilization),
        autocorrect: Boolean(draft.autocorrect),
        scratchErase: Boolean(draft.scratchErase),
        snapAnchors: Boolean(draft.snapAnchors),
      };
    });
    writeLocalPref(WB_STORAGE_KEYS.penConfigs, JSON.stringify(nextSlots));
    writeLocalPref(WB_STORAGE_KEYS.stylusLowLatencyMigrated, "1");
    writeLocalPref(WB_STORAGE_KEYS.pressureCurve, draft.pressureCurve);
    writeLocalPref(WB_STORAGE_KEYS.velocityPressure, draft.velocityPressure ? "1" : "0");
    writeLocalPref(WB_STORAGE_KEYS.holdDelayMs, String(draft.holdDelayMs));
    writeLocalPref(WB_STORAGE_KEYS.paperStyle, draft.paperStyle);
    writeLocalPref(WB_STORAGE_KEYS.palmReject, draft.palmReject ? "1" : "0");
    if (typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent("tug:whiteboard-settings-changed", { detail: draft }));
    }
  }

  function openWhiteboardSettingsDialog(plugin) {
    if (!state.wbSettingsDialog || !state.wbSettingsDialog.isConnected) {
      const dlg = createEl("dialog", "tug-plugin-dialog tug-wb-settings-dialog");
      dlg.id = "tugWhiteboardSettingsDialog";
      dlg.addEventListener("click", (e) => {
        if (e.target === dlg && typeof dlg.close === "function") dlg.close();
      });
      document.body.append(dlg);
      state.wbSettingsDialog = dlg;
    }
    const dlg = state.wbSettingsDialog;
    let draft = loadWhiteboardSettingsDraft();
    let statusMsg = "";

    const renderDlg = () => {
      const head = createEl("header", "tug-plugin-dialog-head");
      const tw = createEl("div", "tug-plugin-dialog-title-wrap");
      const verStr = String(plugin?.version || "").trim().replace(/^v/i, "");
      tw.append(
        createEl("h2", "tug-plugin-dialog-title", "手写白板 · 数位板与书写设置"),
        createEl(
          "p",
          "tug-plugin-dialog-sub",
          "与白板内「点击当前画笔 / 右上角菜单」共用同一份本机偏好，保存后立即同步生效。"
        )
      );
      const headRight = createEl("div", "tug-plugin-dialog-head-right");
      if (verStr) {
        headRight.append(createEl("span", "tug-dialog-version-pill", `内置 v${verStr}`));
      }
      const closeBtn = createEl("button", "tug-plugin-dialog-close", "✕");
      closeBtn.type = "button";
      closeBtn.setAttribute("aria-label", "关闭手写白板设置");
      closeBtn.addEventListener("click", () => {
        if (typeof dlg.close === "function") dlg.close();
        else dlg.removeAttribute("open");
      });
      headRight.append(closeBtn);
      head.append(tw, headRight);

      const body = createEl("div", "tug-plugin-dialog-body");

      const mkSegRow = (label, hint, items, current, onPick) => {
        const row = createEl("div", "tug-wb-set-row");
        const meta = createEl("div", "tug-wb-set-meta");
        meta.append(createEl("strong", "", label), createEl("small", "", hint));
        const seg = createEl("div", "tug-wb-set-seg");
        for (const [val, text] of items) {
          const btn = createEl("button", `tug-wb-set-pill${current === val ? " is-active" : ""}`, text);
          btn.type = "button";
          btn.addEventListener("click", () => {
            onPick(val);
            renderDlg();
          });
          seg.append(btn);
        }
        row.append(meta, seg);
        return row;
      };

      const mkSwitchRow = (label, hint, checked, onChange) => {
        const row = createEl("label", "tug-wb-set-row is-switch");
        const meta = createEl("div", "tug-wb-set-meta");
        meta.append(createEl("strong", "", label), createEl("small", "", hint));
        const input = createEl("input");
        input.type = "checkbox";
        input.setAttribute("role", "switch");
        input.checked = Boolean(checked);
        input.addEventListener("change", () => {
          onChange(Boolean(input.checked));
          renderDlg();
        });
        row.append(meta, input);
        return row;
      };

      const cardStylus = createEl("section", "tug-wb-set-card");
      cardStylus.append(createEl("h3", "", "数位板压感与低延迟跟手"));
      cardStylus.append(
        mkSegRow(
          "主笔默认笔锋",
          "决定墨黑主笔的起收笔锋与折角锐度",
          [
            ["fountain", "钢笔"],
            ["ballpoint", "中性笔"],
            ["marker", "板书笔"],
          ],
          draft.nib,
          (v) => { draft.nib = v; }
        ),
        mkSwitchRow(
          "数位笔硬件压感",
          "随 Wacom / 绘王 / XP-Pen / 高漫 / 友基 / Surface 等数位板压感自然变化粗细（需在驱动勾选 Windows Ink）",
          draft.pressure,
          (v) => { draft.pressure = v; }
        ),
        mkSegRow(
          "压感手感曲线",
          "轻柔更容易出粗细变化，锋利适合写小字公式",
          [
            ["soft", "轻柔"],
            ["standard", "标准"],
            ["firm", "锋利"],
          ],
          draft.pressureCurve,
          (v) => { draft.pressureCurve = v; }
        ),
        mkSwitchRow(
          "笔速模拟笔锋",
          "鼠标或未开压感时按行笔快慢模拟粗细；检测到真硬件压感时自动让位",
          draft.velocityPressure,
          (v) => { draft.velocityPressure = v; }
        ),
        mkSwitchRow(
          "低延迟防抖（数位板建议保持关闭）",
          "关闭可获得最低跟手延迟；手抖明显或用鼠标写字时再开启",
          draft.stabilization,
          (v) => { draft.stabilization = v; }
        )
      );

      const cardAssist = createEl("section", "tug-wb-set-card");
      cardAssist.append(createEl("h3", "", "智能绘图辅助与纸面"));
      cardAssist.append(
        mkSwitchRow(
          "停顿规整图形",
          "画直线、圆、三角形、矩形、坐标系后停顿片刻自动规整",
          draft.autocorrect,
          (v) => { draft.autocorrect = v; }
        ),
        mkSegRow(
          "规整停顿时长",
          "慢画函数曲线易误触发时可调至 1.1s",
          [
            [500, "0.5s 快"],
            [750, "0.75s 适中"],
            [1100, "1.1s 稳"],
          ],
          draft.holdDelayMs,
          (v) => { draft.holdDelayMs = v; }
        ),
        mkSwitchRow(
          "划拉擦除",
          "来回乱划涂抹即可擦除笔迹（Ctrl+Z 可撤销）",
          draft.scratchErase,
          (v) => { draft.scratchErase = v; }
        ),
        mkSwitchRow(
          "端点与顶点磁吸",
          "画几何图形靠近已有端点、交点或圆心时自动吸附",
          draft.snapAnchors,
          (v) => { draft.snapAnchors = v; }
        ),
        mkSegRow(
          "默认纸张底纹",
          "白板画布背景样式",
          [
            ["blank", "空白"],
            ["dot", "点阵"],
            ["grid", "方格"],
            ["ruled", "横线"],
          ],
          draft.paperStyle,
          (v) => { draft.paperStyle = v; }
        ),
        mkSwitchRow(
          "触屏防误触",
          "开启后单指触摸仅拖动画布，避免手掌靠屏误画",
          draft.palmReject,
          (v) => { draft.palmReject = v; }
        )
      );

      const tip = createEl(
        "p",
        "tug-plugin-summary",
        "流畅度提示：各类数位板（Wacom / 绘王 / XP-Pen / 高漫 / 友基等）均建议在驱动中勾选「启用 Windows Ink」并关闭此处「防抖」；在白板内点右上角「··· → 手写板与笔触设置」也可随时查看实时采样率（Hz）与压感条。"
      );

      const footer = createEl("div", "tug-wb-set-actions");
      const saveBtn = createEl("button", "button small primary", "保存手写板设置");
      saveBtn.id = "tugWbSettingsSaveBtn";
      saveBtn.type = "button";
      saveBtn.addEventListener("click", () => {
        saveWhiteboardSettingsDraft(draft);
        statusMsg = "已保存手写白板设置（下次打开或切换白板即生效）";
        notify("已保存手写白板设置", "success");
        renderDlg();
      });
      const resetBtn = createEl("button", "button small quiet", "恢复默认低延迟配置");
      resetBtn.id = "tugWbSettingsResetBtn";
      resetBtn.type = "button";
      resetBtn.addEventListener("click", () => {
        draft = {
          slots: WB_DEFAULT_PEN_SLOTS.map((item) => ({ ...item })),
          nib: "fountain",
          pressure: true,
          pressureCurve: "standard",
          velocityPressure: false,
          stabilization: false,
          autocorrect: true,
          holdDelayMs: 750,
          scratchErase: true,
          snapAnchors: true,
          paperStyle: "blank",
          palmReject: false,
        };
        saveWhiteboardSettingsDraft(draft);
        statusMsg = "已恢复默认低延迟推荐配置";
        notify(statusMsg, "success");
        renderDlg();
      });
      footer.append(saveBtn, resetBtn);
      if (statusMsg) {
        footer.append(createEl("span", "tug-plugin-status is-success", statusMsg));
      }

      body.append(cardStylus, cardAssist, tip, footer);
      dlg.replaceChildren(head, body);
    };

    renderDlg();
    if (typeof dlg.showModal === "function") {
      if (!dlg.open) dlg.showModal();
    } else {
      dlg.setAttribute("open", "open");
    }
  }

  function openPluginSettings(plugin) {
    if (plugin.id === "tiyouju-whiteboard") {
      openWhiteboardSettingsDialog(plugin);
      return;
    }
    if (plugin.id === "tiyouju-companion") {
      if (window.CompanionPluginSettings?.openModal) {
        window.CompanionPluginSettings.openModal();
      } else {
        notify("伴学插件设置模块尚未加载", "error");
      }
      return;
    }
    if (plugin.id === "tiyouju-assistant-bridge") {
      if (window.AssistantConnect?.openModal) {
        window.AssistantConnect.openModal();
      } else {
        openSimpleInfoDialog("外部 AI 助手 / MCP 设置", [
          "通过本机 tiyouju.exe CLI 或 MCP 协议接入 Codex、Claude、Antigravity 等外部 AI 助手。",
          "你可以在「设置 → 关于」或工作台右上角 AI 连接入口打开一键接入向导与技能包导出。",
        ]);
      }
      return;
    }
    if (plugin.id === "tiyouju-onenote") {
      openSimpleInfoDialog("OneNote 联动插件说明", [
        plugin.onenote_detected
          ? "已检测到本机安装了桌面版 OneNote，开启插件后即可在题卡和工作台菜单中一键发送到 OneNote 手写做题，并查看按天刷题时间轴。"
          : "暂未在注册表中检测到桌面版 OneNote（Office/OneNote 2016 桌面版）。如已安装仍可直接使用，网页版与微软商店 UWP 版暂不支持 COM 自动建页。",
        "快捷键提示：在 OneNote 练习页中可使用 Ctrl + Alt + ↑ / ↓（或 Ctrl + PageUp / PageDown）快速翻题；关闭插件仅隐藏界面入口，绝不删除已关联的 OneNote 笔记。",
      ]);
      return;
    }
    if (plugin.id === "tiyouju-knowledge-graph") {
      openSimpleInfoDialog("知识图谱扩展说明", [
        "零配置即时可用：默认基于你本地题库的知识点层级、关联方法与综合题共现关系自动生成知识网络，点击任意节点或共现边即可一键去白板刷关联真题。",
        "兼容导入外部标准图谱包：支持一键导入或本地拖入 xiaoyang111222/cn-math-taxonomy（4,412 知识点 · 7,068 先修边，CC BY-NC 4.0 个人非商用协议），也可新建考研/竞赛等自定义学科图谱。",
        "所有导入数据包、自定义边与标签映射均保存在插件独立数据目录并随整库备份带走，停用插件绝不删除数据，也不修改任何正式题面或标签。",
      ]);
      return;
    }
    if (plugin.id === "tiyouju-reader") {
      openSimpleInfoDialog("资料阅读器扩展说明", [
        "统一阅读本机所有已上传的原卷与教辅（PDF、多张手机照片、Word 渲染页），支持书架检索、目录书签、页览缩略图与护眼纸底。",
        "独立多图层无损批注：可自由新建「备课批注」「课堂板书」等独立图层，支持纸笔级手写（钢笔/中性笔/板书笔/透字荧光笔）、支持 KaTeX 的公式文字批注与点击揭晓答案遮罩，原 PDF 与原图绝不修改一个字节。",
        "本地题库双向联动：书页自动叠加已切分题目热区，点击即可展开答案解析、标签与白板演草，也可把文字批注或题旁手写推导显式沉淀到题目备注或解析配图。所有图层数据保存在插件独立目录并随整库备份带走。",
      ]);
    }
  }

  function renderPluginCard(plugin) {
    const card = createEl("article", `tug-plugin-card${plugin.enabled ? " is-enabled" : ""}`);
    card.dataset.pluginId = plugin.id;

    const top = createEl("div", "tug-plugin-card-top");
    const titleWrap = createEl("div", "tug-plugin-title-wrap");
    titleWrap.append(createEl("h4", "tug-plugin-name", plugin.name));

    const badges = createEl("div", "tug-plugin-badges");
    badges.append(
      createEl(
        "span",
        `tug-plugin-badge ${plugin.open_source ? "is-free" : "is-official"}`,
        plugin.open_source ? "开源免费" : plugin.entitlement?.label || "官方免费开放"
      )
    );
    if (plugin.kind === "sidecar" && !plugin.installed) {
      badges.append(createEl("span", "tug-plugin-badge is-off", "未安装"));
    } else if (plugin.enabled) {
      badges.append(
        createEl(
          "span",
          "tug-plugin-badge is-on",
          plugin.kind === "sidecar" && !plugin.running ? "已启用（待启动）" : "已启用"
        )
      );
    } else {
      badges.append(createEl("span", "tug-plugin-badge is-off", "已停用"));
    }
    const cleanVer = String(plugin.version || "").trim().replace(/^v/i, "");
    if (cleanVer) {
      badges.append(
        createEl(
          "span",
          "tug-plugin-badge is-version",
          plugin.kind === "builtin" ? `内置 v${cleanVer}` : `v${cleanVer}`
        )
      );
    }
    const updateInfo = state.updateInfoById[plugin.id];
    if (plugin.kind === "sidecar" && plugin.installed && updateInfo?.has_update && updateInfo?.latest_version) {
      badges.append(createEl("span", "tug-plugin-badge is-update", `新版 v${updateInfo.latest_version}`));
    }
    titleWrap.append(badges);
    top.append(titleWrap);

    if (plugin.kind === "builtin" || plugin.installed) {
      const swLabel = createEl("label", "tug-plugin-switch");
      const sw = createEl("input");
      sw.type = "checkbox";
      sw.setAttribute("role", "switch");
      sw.setAttribute("aria-label", `开关 ${plugin.name}`);
      sw.checked = Boolean(plugin.enabled);
      sw.disabled = state.busyId === plugin.id;
      sw.addEventListener("change", () => {
        void togglePlugin(plugin.id, sw.checked);
      });
      swLabel.append(sw);
      top.append(swLabel);
    }

    const summary = createEl("p", "tug-plugin-summary", plugin.summary || "");
    const meta = createEl("div", "tug-plugin-meta");
    if (Array.isArray(plugin.depends_on) && plugin.depends_on.length) {
      meta.append(createEl("span", "", "前置依赖：手写白板"));
    }
    if (plugin.id === "tiyouju-onenote") {
      meta.append(createEl("span", "", plugin.onenote_detected ? "本机已检测到桌面版 OneNote" : "需要桌面版 OneNote"));
    }

    const actions = createEl("div", "tug-plugin-actions");
    const busy = state.busyId === plugin.id;

    if (plugin.kind === "sidecar") {
      const archiveInput = createEl("input");
      archiveInput.type = "file";
      archiveInput.accept = ".tugplugin,.zip";
      archiveInput.hidden = true;
      archiveInput.addEventListener("change", () => {
        if (archiveInput.files?.[0]) {
          void installPluginArchive(plugin.id, archiveInput.files[0]);
          archiveInput.value = "";
        }
      });
      actions.append(archiveInput);

      if (!plugin.installed) {
        const installBtn = createEl("button", "button small primary", busy ? "安装中…" : "免费安装");
        installBtn.type = "button";
        installBtn.disabled = busy;
        installBtn.addEventListener("click", () => {
          void installPlugin(plugin.id).catch(() => {});
        });
        const importBtn = createEl("button", "button small quiet", "导入本地包 (.tugplugin)");
        importBtn.type = "button";
        importBtn.disabled = busy;
        importBtn.addEventListener("click", () => archiveInput.click());
        actions.append(installBtn, importBtn);
      } else {
        if (plugin.has_settings && plugin.enabled) {
          const cfgBtn = createEl("button", "button small", "设置");
          cfgBtn.type = "button";
          cfgBtn.disabled = busy;
          cfgBtn.addEventListener("click", () => openPluginSettings(plugin));
          actions.append(cfgBtn);
        }
        if (updateInfo?.has_update && updateInfo?.latest_version) {
          const onlineUpgradeBtn = createEl(
            "button",
            "button small primary",
            busy && state.busyAction === "update" ? "更新中…" : `更新至 v${updateInfo.latest_version}`
          );
          onlineUpgradeBtn.type = "button";
          onlineUpgradeBtn.disabled = busy;
          onlineUpgradeBtn.addEventListener("click", () => {
            void updatePluginOnline(plugin.id, plugin.name).catch(() => {});
          });
          actions.append(onlineUpgradeBtn);
        } else {
          const checkUpdateBtn = createEl(
            "button",
            "button small quiet",
            busy && state.busyAction === "check-update" ? "检查中…" : "检查更新"
          );
          checkUpdateBtn.type = "button";
          checkUpdateBtn.disabled = busy;
          checkUpdateBtn.addEventListener("click", () => {
            void checkPluginUpdate(plugin.id, plugin.name).catch(() => {});
          });
          actions.append(checkUpdateBtn);
        }
        const updateBtn = createEl("button", "button small quiet", "导入更新包");
        updateBtn.type = "button";
        updateBtn.disabled = busy;
        updateBtn.addEventListener("click", () => archiveInput.click());
        const uninstallBtn = createEl("button", "button small quiet", "卸载程序");
        uninstallBtn.type = "button";
        uninstallBtn.disabled = busy;
        uninstallBtn.addEventListener("click", () => {
          void uninstallPlugin(plugin.id, plugin.name);
        });
        actions.append(updateBtn, uninstallBtn);
      }
    } else if (plugin.has_settings && plugin.enabled) {
      if (plugin.id === "tiyouju-knowledge-graph") {
        const openBtn = createEl("a", "button small primary", "打开知识图谱");
        openBtn.href = "/knowledge-graph";
        actions.append(openBtn);
      }
      if (plugin.id === "tiyouju-reader") {
        const openBtn = createEl("a", "button small primary", "打开资料阅读器");
        openBtn.href = "/reader";
        actions.append(openBtn);
      }
      const cfgBtn = createEl("button", "button small quiet", "设置与说明");
      cfgBtn.type = "button";
      cfgBtn.disabled = busy;
      cfgBtn.addEventListener("click", () => openPluginSettings(plugin));
      actions.append(cfgBtn);
    }

    const body = createEl("div");
    body.style.display = "flex";
    body.style.flexDirection = "column";
    body.style.gap = "8px";
    body.append(top, summary);
    if (meta.childNodes.length) body.append(meta);
    card.append(body);
    if (actions.childNodes.length) card.append(actions);
    const cardNote = state.cardStatusById[plugin.id];
    if (cardNote?.text) {
      const noteEl = createEl("p", `tug-plugin-card-status ${cardNote.tone || ""}`, cardNote.text);
      noteEl.setAttribute("role", "status");
      card.append(noteEl);
    }
    return card;
  }

  function renderInto(container) {
    const root = createEl("div", "tug-plugins-root");
    const head = createEl("section", "settings-section");
    const headRow = createEl("div", "tug-plugins-head");
    const headCopy = createEl("div", "tug-plugins-head-copy");
    headCopy.append(
      createEl("h3", "", "扩展中心"),
      createEl(
        "p",
        "tug-plugins-lead",
        "按需开启或安装扩展模块。未启用的插件不占用主界面空间；停用或卸载均保留你的本地笔记、草稿与记忆数据。"
      )
    );
    const refreshBtn = createEl("button", "button small quiet tug-plugins-refresh-btn", state.refreshing ? "刷新中…" : "刷新状态");
    refreshBtn.type = "button";
    refreshBtn.disabled = state.refreshing || Boolean(state.busyId);
    refreshBtn.title = "重新检测本机插件的安装、启停与运行状态（检查云端更新请点对应插件的「检查更新」）";
    refreshBtn.addEventListener("click", () => {
      void refreshAll({ manual: true });
    });
    headRow.append(headCopy, refreshBtn);
    head.append(headRow);

    const statusLine = createEl("p", `tug-plugin-status ${state.statusTone || ""}`, state.statusText || "");
    statusLine.setAttribute("role", "status");
    if (state.statusText) head.append(statusLine);
    root.append(head);

    const grid = createEl("div", "tug-plugins-grid");
    if (!state.plugins.length) {
      grid.append(createEl("p", "settings-footnote", "正在读取扩展列表…"));
    } else {
      for (const plugin of state.plugins) {
        grid.append(renderPluginCard(plugin));
      }
    }
    root.append(grid);
    container.replaceChildren(root);
  }

  function renderAllMounts() {
    for (const mountEl of state.mounts) {
      if (!mountEl || !mountEl.isConnected) {
        state.mounts.delete(mountEl);
        continue;
      }
      renderInto(mountEl);
    }
  }

  function mount(container) {
    if (!container) return;
    state.mounts.add(container);
    renderInto(container);
    void refreshAll();
  }

  /**
   * 渲染一个克制的场景化借机轻提示，带「立即免费安装/开启」与「以后不再提示」。
   */
  function renderDiscoveryPrompt({ pluginId, container, inline = false, onInstalled } = {}) {
    if (!container) return null;
    const info = state.activeSnapshot?.plugins?.[pluginId];
    if (!info || info.enabled || info.prompt_dismissed || !info.discovery_prompt) {
      container.replaceChildren();
      container.hidden = true;
      return null;
    }

    const prompt = info.discovery_prompt;
    const card = createEl("div", `tug-discovery-card${inline ? " is-inline" : ""}`);
    card.dataset.discoveryPlugin = pluginId;
    const copy = createEl("div", "tug-discovery-copy");
    copy.append(
      createEl("div", "tug-discovery-title", prompt.title || "推荐扩展"),
      createEl("div", "tug-discovery-body", prompt.body || "")
    );

    const status = createEl("div", "tug-discovery-status", "");
    status.hidden = true;

    const actions = createEl("div", "tug-discovery-actions");
    const installBtn = createEl("button", "tug-discovery-btn is-primary", prompt.cta || "立即免费安装");
    installBtn.type = "button";
    const dismissBtn = createEl("button", "tug-discovery-btn is-quiet", "以后不再提示");
    dismissBtn.type = "button";

    installBtn.addEventListener("click", async () => {
      installBtn.disabled = true;
      dismissBtn.disabled = true;
      status.hidden = false;
      status.className = "tug-discovery-status";
      status.textContent = pluginId === "tiyouju-companion" ? "正在免费安装并启动伴学插件…" : "正在开启插件…";
      try {
        const res = await installPlugin(pluginId);
        container.replaceChildren();
        container.hidden = true;
        if (typeof onInstalled === "function") onInstalled(res);
      } catch (error) {
        installBtn.disabled = false;
        dismissBtn.disabled = false;
        status.hidden = false;
        status.className = "tug-discovery-status is-error";
        status.textContent = error.message || "安装失败，可前往「设置 → 扩展」重试或导入本地包";
      }
    });

    dismissBtn.addEventListener("click", async () => {
      dismissBtn.disabled = true;
      try {
        await dismissPrompt(pluginId);
      } catch (_) {
        /* ignore */
      }
      container.replaceChildren();
      container.hidden = true;
    });

    actions.append(installBtn, dismissBtn);
    copy.append(actions, status);
    card.append(copy);
    container.replaceChildren(card);
    container.hidden = false;
    return card;
  }

  window.TugPlugins = {
    mount,
    refresh: refreshAll,
    loadActive,
    isEnabled,
    isRunning,
    isPromptDismissed,
    togglePlugin,
    installPlugin,
    installPluginArchive,
    checkPluginUpdate,
    updatePluginOnline,
    uninstallPlugin,
    dismissPrompt,
    renderDiscoveryPrompt,
    ensureCompanionSettingsLoaded,
    openCompanionSettings: (opts) =>
      ensureCompanionSettingsLoaded(opts || {}).then((mod) => mod?.openModal?.(opts)),
    openWhiteboardSettings: (plugin) => openWhiteboardSettingsDialog(plugin || { id: "tiyouju-whiteboard" }),
  };
})();
