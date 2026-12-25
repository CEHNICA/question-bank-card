/*
 * 题有据（TUG）反馈箱：全站低打扰快捷截图收集、积攒轻提醒、设置→反馈分区与 Canvas 标注/打码。
 *
 * 隐私边界：
 * - 快捷截图只存本机 data/feedback/，绝不自动上传。
 * - 只有用户在「设置 → 反馈」中编辑文字并手动点击「发送给作者」，才通过本机后端发往社区接收端。
 * - 同时提供「导出反馈包 (.zip)」和「复制文字摘要」，方便直接发给同事、群友或离线转交。
 */
(function (root, factory) {
  "use strict";
  const api = factory(root);
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.TugFeedback = api;
})(typeof window === "object" ? window : globalThis, function (root) {
  "use strict";

  const DEFAULT_PREFS = {
    button_visible: false,
    shortcut_enabled: true,
    shortcut: "Alt+Shift+F",
    remind_threshold: 3,
  };

  const CATEGORIES = [
    { key: "bug", label: "界面或功能问题" },
    { key: "suggestion", label: "功能建议" },
    { key: "question", label: "使用疑问" },
    { key: "other", label: "其他反馈" },
  ];

  const BLOCKED_SHORTCUTS = new Set([
    "Ctrl+C", "Ctrl+V", "Ctrl+X", "Ctrl+Z", "Ctrl+Y", "Ctrl+A",
    "Ctrl+S", "Ctrl+P", "Ctrl+F", "Ctrl+R", "Ctrl+W", "Ctrl+N",
    "Ctrl+T", "Ctrl+I", "Ctrl+,", "Ctrl+Shift+Z", "Ctrl+Shift+I",
    "Ctrl+Shift+S", "Alt+F4",
  ]);

  const ICON_CAMERA =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
    '<path d="M4 8a2 2 0 0 1 2-2h2.2l1.2-1.6A1.5 1.5 0 0 1 10.6 4h2.8a1.5 1.5 0 0 1 1.2.6L15.8 6H18a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V8Z"/>' +
    '<circle cx="12" cy="12.5" r="3.2"/>' +
    "</svg>";

  const state = {
    initialized: false,
    loaded: false,
    capturing: false,
    sending: false,
    exporting: false,
    recordingShortcut: false,
    data: {
      app_version: "",
      max_inbox_items: 12,
      max_send_images: 6,
      prefs: { ...DEFAULT_PREFS },
      draft: { category: "bug", message: "", contact: "" },
      items: [],
      count: 0,
      selected_count: 0,
      reminded_count: 0,
      remind_threshold: 3,
      history: [],
    },
    mounts: new Set(),
    statusMessage: "",
    statusTone: "",
    toastTimer: null,
    draftTimer: null,
    channel: null,
    dom: {
      cornerDock: null,
      flash: null,
      toast: null,
      reminder: null,
      annotator: null,
    },
  };

  function el(doc, tag, className, text) {
    const node = doc.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  }

  function formatShortTime(iso) {
    if (!iso) return "";
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return String(iso).slice(0, 16);
    const pad = (n) => String(n).padStart(2, "0");
    return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }

  function formatBytes(bytes) {
    const n = Number(bytes || 0);
    if (n < 1024) return `${n} B`;
    if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
    return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  }

  function detectScene() {
    const loc = root.location || { pathname: "" };
    const path = String(loc.pathname || "/");
    if (path.startsWith("/eagle") || path === "/preview.html") return "题库工作台";
    if (path.startsWith("/whiteboard")) return "讲题白板";
    if (path.startsWith("/library")) return "题库浏览";
    if (path.startsWith("/practice")) return "新手练习";
    if (path.startsWith("/settings")) return "系统设置";
    return "录入与核对";
  }

  function normalizeEventMainKey(event) {
    const code = String(event?.code || "");
    if (/^Key([A-Z])$/.test(code)) return code.slice(3);
    if (/^Digit([0-9])$/.test(code)) return code.slice(5);
    if (/^F(?:[2-4]|[6-9]|10)$/.test(code)) return code;
    if (code === "Backquote" || code === "Slash") return code;
    const key = String(event?.key || "");
    if (key.length === 1 && /[a-z0-9]/i.test(key)) return key.toUpperCase();
    if (/^F(?:[2-4]|[6-9]|10)$/i.test(key)) return key.toUpperCase();
    if (key === "`") return "Backquote";
    if (key === "/") return "Slash";
    return "";
  }

  function formatShortcutFromEvent(event) {
    if (!event) return { ok: false, error: "未识别按键。" };
    if (event.metaKey) return { ok: false, error: "请不要使用系统键（Win / Command）。" };
    const main = normalizeEventMainKey(event);
    if (!main) return { ok: false, error: "请按字母、数字或 F2–F10（不含 F5）键。" };
    const isFn = /^F(?:[2-4]|[6-9]|10)$/.test(main);
    if (!isFn && !event.ctrlKey && !event.altKey) {
      return { ok: false, error: "字母或数字键必须配合 Ctrl 或 Alt，以免影响正常打字与审题。" };
    }
    const parts = [];
    if (event.ctrlKey) parts.push("Ctrl");
    if (event.altKey) parts.push("Alt");
    if (event.shiftKey) parts.push("Shift");
    parts.push(main);
    const combo = parts.join("+");
    if (BLOCKED_SHORTCUTS.has(combo)) {
      return { ok: false, error: `${combo} 与常用功能冲突，请换一个组合（推荐 Alt+Shift+F）。` };
    }
    return { ok: true, shortcut: combo };
  }

  function matchShortcutEvent(event, shortcutStr) {
    if (!event || !shortcutStr) return false;
    if (event.repeat || event.isComposing || event.keyCode === 229 || event.metaKey) return false;
    const parts = String(shortcutStr)
      .split("+")
      .map((s) => s.trim())
      .filter(Boolean);
    if (!parts.length) return false;
    const needCtrl = parts.includes("Ctrl");
    const needAlt = parts.includes("Alt");
    const needShift = parts.includes("Shift");
    const main = parts[parts.length - 1];
    if (Boolean(event.ctrlKey) !== needCtrl) return false;
    if (Boolean(event.altKey) !== needAlt) return false;
    if (Boolean(event.shiftKey) !== needShift) return false;
    return normalizeEventMainKey(event) === main;
  }

  async function requestJson(url, { method = "GET", body, isForm = false } = {}) {
    const headers = { Accept: "application/json", "X-QB-Request": "1" };
    const init = { method, headers, cache: "no-store" };
    if (body !== undefined) {
      if (isForm) {
        init.body = body;
      } else {
        headers["Content-Type"] = "application/json";
        init.body = JSON.stringify(body);
      }
    }
    const resp = await root.fetch(url, init);
    const raw = await resp.text();
    let data = {};
    if (raw) {
      try {
        data = JSON.parse(raw);
      } catch (_) {
        data = { error: raw };
      }
    }
    if (!resp.ok || data.ok === false) {
      throw new Error(data.error || `操作失败（HTTP ${resp.status}）`);
    }
    return data;
  }

  function broadcastSync() {
    try {
      state.channel?.postMessage({ type: "refresh", at: Date.now() });
    } catch (_) {
      /* ignore */
    }
    try {
      root.localStorage?.setItem("tug-feedback-sync-at", String(Date.now()));
    } catch (_) {
      /* ignore */
    }
  }

  function applyState(nextData) {
    if (!nextData || typeof nextData !== "object") return;
    state.loaded = true;
    state.data = {
      ...state.data,
      ...nextData,
      prefs: { ...DEFAULT_PREFS, ...(nextData.prefs || {}) },
      draft: { category: "bug", message: "", contact: "", ...(nextData.draft || {}) },
      items: Array.isArray(nextData.items) ? nextData.items : [],
      history: Array.isArray(nextData.history) ? nextData.history : [],
    };
    state.data.count = state.data.items.length;
    state.data.selected_count = state.data.items.filter((i) => i.selected !== false).length;
    updateTriggers();
    renderAllMounts();
  }

  async function refresh() {
    try {
      const data = await requestJson("/api/feedback/state");
      applyState(data);
      return data;
    } catch (_) {
      return null;
    }
  }

  function openInbox() {
    hideReminder();
    hideToast();
    if (typeof root.openEaglePreferencesModal === "function") {
      root.openEaglePreferencesModal("feedback");
      return;
    }
    const loc = root.location || { pathname: "" };
    if (loc.pathname === "/settings") {
      const tabBtn = root.document?.querySelector?.('[data-settings-tab="settingsFeedback"]');
      if (tabBtn) tabBtn.click();
      return;
    }
    if (typeof root.openSettingsOverlay === "function") {
      root.openSettingsOverlay({ tab: "settingsFeedback" });
      return;
    }
    if (root.location) {
      root.location.href = "/settings#feedback";
    }
  }

  function ensureOverlayChrome() {
    const doc = root.document;
    if (!doc?.body) return;
    if (!state.dom.flash) {
      const flash = el(doc, "div", "tug-fb-flash");
      flash.setAttribute("aria-hidden", "true");
      doc.body.appendChild(flash);
      state.dom.flash = flash;
    }
    if (!state.dom.toast) {
      const toast = el(doc, "div", "tug-fb-toast");
      toast.setAttribute("role", "status");
      toast.setAttribute("aria-live", "polite");
      toast.hidden = true;
      doc.body.appendChild(toast);
      state.dom.toast = toast;
    }
    if (!state.dom.reminder) {
      const box = el(doc, "aside", "tug-fb-reminder");
      box.setAttribute("role", "region");
      box.setAttribute("aria-label", "反馈箱提醒");
      box.hidden = true;
      doc.body.appendChild(box);
      state.dom.reminder = box;
    }
  }

  function flashShutter() {
    ensureOverlayChrome();
    const flash = state.dom.flash;
    if (!flash) return;
    flash.classList.add("is-active");
    root.setTimeout(() => flash.classList.remove("is-active"), 180);
  }

  function hideToast() {
    if (state.toastTimer) {
      root.clearTimeout(state.toastTimer);
      state.toastTimer = null;
    }
    if (state.dom.toast) state.dom.toast.hidden = true;
  }

  function showToast(text, { error = false, showView = false, durationMs = 2800 } = {}) {
    ensureOverlayChrome();
    const doc = root.document;
    const toast = state.dom.toast;
    if (!toast || !doc) return;
    if (state.toastTimer) root.clearTimeout(state.toastTimer);
    toast.className = `tug-fb-toast${error ? " is-error" : ""}`;
    toast.textContent = "";
    toast.appendChild(el(doc, "span", "tug-fb-toast-dot"));
    toast.appendChild(el(doc, "span", "", text));
    if (showView) {
      const btn = el(doc, "button", "tug-fb-toast-link", "去查看");
      btn.type = "button";
      btn.addEventListener("click", () => openInbox());
      toast.appendChild(btn);
    }
    toast.hidden = false;
    state.toastTimer = root.setTimeout(() => {
      toast.hidden = true;
      state.toastTimer = null;
    }, durationMs);
  }

  function hideReminder() {
    if (state.dom.reminder) state.dom.reminder.hidden = true;
  }

  function showReminder(count) {
    ensureOverlayChrome();
    const doc = root.document;
    const box = state.dom.reminder;
    if (!box || !doc) return;
    box.textContent = "";
    const head = el(doc, "div", "tug-fb-reminder-head");
    head.appendChild(el(doc, "h4", "tug-fb-reminder-title", `反馈箱已收集 ${count} 张截图`));
    const closeBtn = el(doc, "button", "tug-fb-reminder-close", "✕");
    closeBtn.type = "button";
    closeBtn.setAttribute("aria-label", "稍后再说");
    closeBtn.addEventListener("click", () => {
      hideReminder();
      void requestJson("/api/feedback/dismiss-reminder", { method: "POST" }).catch(() => {});
    });
    head.appendChild(closeBtn);
    box.appendChild(head);

    box.appendChild(
      el(
        doc,
        "p",
        "tug-fb-reminder-desc",
        "要不要现在去反馈箱里写几句说明，发给作者或导出发给其他人？截图仍保存在本机，未点击发送前不会上传。",
      ),
    );

    const actions = el(doc, "div", "tug-fb-reminder-actions");
    const laterBtn = el(doc, "button", "tug-fb-btn is-small", "稍后再说");
    laterBtn.type = "button";
    laterBtn.addEventListener("click", () => {
      hideReminder();
      void requestJson("/api/feedback/dismiss-reminder", { method: "POST" }).catch(() => {});
    });
    const goBtn = el(doc, "button", "tug-fb-btn is-primary is-small", "去反馈箱编辑");
    goBtn.type = "button";
    goBtn.addEventListener("click", () => openInbox());
    actions.append(laterBtn, goBtn);
    box.appendChild(actions);
    box.hidden = false;
  }

  function buildTriggerNode(doc) {
    const wrap = el(doc, "span", "tug-fb-trigger");
    wrap.dataset.feedbackTrigger = "1";

    const snapBtn = el(doc, "button", "tug-fb-snap-btn");
    snapBtn.type = "button";
    snapBtn.dataset.feedbackSnapBtn = "1";
    snapBtn.innerHTML = ICON_CAMERA;
    snapBtn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      void captureNow();
    });
    snapBtn.addEventListener("contextmenu", (ev) => {
      ev.preventDefault();
      openInbox();
    });

    const countBtn = el(doc, "button", "tug-fb-count-btn", "0");
    countBtn.type = "button";
    countBtn.dataset.feedbackCountBtn = "1";
    countBtn.hidden = true;
    countBtn.title = "打开反馈箱查看已收集截图";
    countBtn.setAttribute("aria-label", "打开反馈箱");
    countBtn.addEventListener("click", (ev) => {
      ev.stopPropagation();
      openInbox();
    });

    wrap.append(snapBtn, countBtn);
    return wrap;
  }

  function mountTriggers() {
    const doc = root.document;
    if (!doc?.body) return;
    const pathname = String(root.location?.pathname || "");
    const isSettingsPage = pathname === "/settings";
    // 反馈入口只保留在 设置→反馈 面板内：不在任何业务页面挂载悬浮小相机或触发按钮。
    if (isSettingsPage) {
      const slots = Array.from(doc.querySelectorAll("[data-feedback-trigger-slot]"));
      for (const slot of slots) {
        if (!slot.querySelector("[data-feedback-trigger]")) {
          slot.appendChild(buildTriggerNode(doc));
        }
      }
    }
    updateTriggers();
  }

  function updateTriggers() {
    const doc = root.document;
    if (!doc) return;
    const prefs = state.data.prefs || DEFAULT_PREFS;
    const visible = Boolean(prefs.button_visible);
    const count = Number(state.data.count || 0);
    const keyHint = prefs.shortcut_enabled && prefs.shortcut ? ` (${prefs.shortcut})` : "";
    const tip = `反馈截图：截当前界面送入反馈箱${keyHint}；右键打开反馈箱`;

    if (state.dom.cornerDock) {
      state.dom.cornerDock.hidden = !visible;
    }
    doc.querySelectorAll("[data-feedback-trigger]").forEach((wrap) => {
      wrap.hidden = !visible;
      const snapBtn = wrap.querySelector("[data-feedback-snap-btn]");
      const countBtn = wrap.querySelector("[data-feedback-count-btn]");
      if (snapBtn) {
        snapBtn.title = tip;
        snapBtn.setAttribute("aria-label", tip);
        snapBtn.disabled = state.capturing;
      }
      if (countBtn) {
        countBtn.hidden = count <= 0;
        countBtn.textContent = String(count);
        countBtn.title = `反馈箱已有 ${count} 张截图，点击打开编辑发送`;
      }
    });
  }

  async function waitFrame(ms = 35) {
    await new Promise((resolve) => {
      if (typeof root.requestAnimationFrame === "function") {
        root.requestAnimationFrame(() => root.setTimeout(resolve, ms));
      } else {
        root.setTimeout(resolve, ms);
      }
    });
  }

  async function captureBrowserFallback() {
    const media = root.navigator?.mediaDevices;
    if (!media || typeof media.getDisplayMedia !== "function") {
      return { ok: false, reason: "browser_unsupported" };
    }
    let stream = null;
    try {
      stream = await media.getDisplayMedia({
        video: { displaySurface: "browser" },
        audio: false,
        preferCurrentTab: true,
        selfBrowserSurface: "include",
      });
      const video = root.document.createElement("video");
      video.srcObject = stream;
      video.muted = true;
      await video.play();
      await waitFrame(60);
      const w = video.videoWidth || 1280;
      const h = video.videoHeight || 720;
      const canvas = root.document.createElement("canvas");
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext("2d");
      ctx.drawImage(video, 0, 0, w, h);
      return { ok: true, data_url: canvas.toDataURL("image/png") };
    } catch (_) {
      return { ok: false, reason: "browser_cancelled" };
    } finally {
      if (stream) {
        stream.getTracks().forEach((track) => track.stop());
      }
    }
  }

  async function captureNow() {
    if (state.capturing) return null;
    state.capturing = true;
    updateTriggers();
    const body = root.document?.body;
    try {
      if (body) body.classList.add("tug-fb-capturing-clean");
      await waitFrame(36);

      let shot = null;
      const pyApi = root.pywebview?.api;
      if (pyApi && typeof pyApi.capture_window_screenshot === "function") {
        shot = await pyApi.capture_window_screenshot();
      } else {
        if (body) body.classList.remove("tug-fb-capturing-clean");
        shot = await captureBrowserFallback();
      }
      if (body) body.classList.remove("tug-fb-capturing-clean");

      if (!shot || !shot.ok || !shot.data_url) {
        if (shot?.reason === "browser_cancelled") {
          showToast("已取消本次截屏；也可以先截图，再进反馈箱 Ctrl+V 粘贴。", { showView: true });
        } else {
          showToast("当前环境未能直接截屏，可截图后进入反馈箱 Ctrl+V 粘贴。", { error: true, showView: true, durationMs: 4200 });
        }
        return null;
      }

      flashShutter();
      const res = await requestJson("/api/feedback/items", {
        method: "POST",
        body: {
          image_data_url: shot.data_url,
          page_path: String(root.location?.pathname || "/"),
          page_title: String(root.document?.title || "题有据"),
          scene: detectScene(),
        },
      });
      applyState(res);
      broadcastSync();
      showToast(`已送入反馈箱（第 ${res.count} 张），可继续操作`, { showView: true });
      if (res.should_remind) {
        root.setTimeout(() => showReminder(res.count), 420);
      }
      return res;
    } catch (error) {
      if (body) body.classList.remove("tug-fb-capturing-clean");
      showToast(error?.message || "截图送入反馈箱失败。", { error: true, showView: true, durationMs: 4200 });
      return null;
    } finally {
      state.capturing = false;
      updateTriggers();
    }
  }

  async function uploadDataUrlToInbox(dataUrl, sceneLabel = "手动粘贴/添加") {
    const res = await requestJson("/api/feedback/items", {
      method: "POST",
      body: {
        image_data_url: dataUrl,
        page_path: String(root.location?.pathname || "/"),
        page_title: String(root.document?.title || "题有据"),
        scene: sceneLabel,
      },
    });
    applyState(res);
    broadcastSync();
    return res;
  }

  async function pasteClipboardToInbox() {
    const pyApi = root.pywebview?.api;
    if (pyApi && typeof pyApi.read_clipboard_image === "function") {
      const clip = await pyApi.read_clipboard_image();
      if (clip && clip.ok && clip.data_url) {
        await uploadDataUrlToInbox(clip.data_url, "剪贴板截图");
        setPanelStatus("已把剪贴板截图加入反馈箱。", "is-ok");
        return true;
      }
    }
    if (root.navigator?.clipboard?.read) {
      try {
        const items = await root.navigator.clipboard.read();
        for (const item of items) {
          const imgType = item.types.find((t) => t.startsWith("image/"));
          if (!imgType) continue;
          const blob = await item.getType(imgType);
          const dataUrl = await blobToDataUrl(blob);
          await uploadDataUrlToInbox(dataUrl, "剪贴板截图");
          setPanelStatus("已把剪贴板截图加入反馈箱。", "is-ok");
          return true;
        }
      } catch (_) {
        /* fallback message below */
      }
    }
    setPanelStatus("剪贴板里没有图片。可先用系统截图（Win+Shift+S），再按 Ctrl+V 直接粘贴到这里。", "is-error");
    return false;
  }

  function blobToDataUrl(blob) {
    return new Promise((resolve, reject) => {
      const reader = new root.FileReader();
      reader.onload = () => resolve(String(reader.result || ""));
      reader.onerror = () => reject(new Error("读取图片失败"));
      reader.readAsDataURL(blob);
    });
  }

  function setPanelStatus(message, tone = "") {
    state.statusMessage = message;
    state.statusTone = tone;
    renderAllMounts();
  }

  function scheduleDraftSave() {
    if (state.draftTimer) root.clearTimeout(state.draftTimer);
    state.draftTimer = root.setTimeout(() => {
      state.draftTimer = null;
      void requestJson("/api/feedback/draft", {
        method: "POST",
        body: { ...state.data.draft },
      }).catch(() => {});
    }, 350);
  }

  const pendingCaptionTimers = new Map();
  const pendingCaptionValues = new Map();

  function scheduleCaptionSave(itemId, caption) {
    if (!itemId) return;
    pendingCaptionValues.set(itemId, String(caption || ""));
    if (pendingCaptionTimers.has(itemId)) root.clearTimeout(pendingCaptionTimers.get(itemId));
    const timer = root.setTimeout(() => {
      pendingCaptionTimers.delete(itemId);
      const val = pendingCaptionValues.get(itemId);
      pendingCaptionValues.delete(itemId);
      if (val === undefined) return;
      void requestJson(`/api/feedback/items/${encodeURIComponent(itemId)}`, {
        method: "PATCH",
        body: { caption: val },
      }).catch(() => {});
    }, 350);
    pendingCaptionTimers.set(itemId, timer);
  }

  async function flushPendingCaptionSaves() {
    const entries = Array.from(pendingCaptionValues.entries());
    for (const timer of pendingCaptionTimers.values()) {
      root.clearTimeout(timer);
    }
    pendingCaptionTimers.clear();
    pendingCaptionValues.clear();
    await Promise.all(
      entries.map(([itemId, val]) =>
        requestJson(`/api/feedback/items/${encodeURIComponent(itemId)}`, {
          method: "PATCH",
          body: { caption: val },
        }).catch(() => {}),
      ),
    );
  }

  // ---------- Canvas 图片标注 / 打码弹窗 ----------
  function openAnnotator(item) {
    const doc = root.document;
    if (!doc?.body || !item) return;
    closeAnnotator();

    const backdrop = el(doc, "div", "tug-fb-modal-backdrop");
    backdrop.setAttribute("role", "dialog");
    backdrop.setAttribute("aria-modal", "true");
    backdrop.setAttribute("aria-label", "标注或打码反馈截图");

    const modal = el(doc, "div", "tug-fb-annotator");
    const head = el(doc, "div", "tug-fb-annotator-head");
    const tools = el(doc, "div", "tug-fb-annotator-tools");
    const rightBtns = el(doc, "div", "tug-fb-annotator-tools");

    let activeTool = "rect";
    const undoStack = [];
    const MAX_UNDO = 25;
    const rectNotes = [];
    let drawing = false;
    let imageLoaded = false;
    let startPt = null;
    let lastRect = null;
    let snapshotBeforeDrag = null;
    let resetRequested = false;
    let activeNoteEl = null;

    const toolButtons = {};
    const toolDefs = [
      ["rect", "红框圈出"],
      ["pen", "红笔涂鸦"],
      ["mosaic", "马赛克打码"],
    ];
    for (const [key, label] of toolDefs) {
      const b = el(doc, "button", `tug-fb-tool-btn${key === activeTool ? " is-active" : ""}`, label);
      b.type = "button";
      b.addEventListener("click", () => {
        activeTool = key;
        for (const [k, btn] of Object.entries(toolButtons)) {
          btn.classList.toggle("is-active", k === activeTool);
        }
      });
      toolButtons[key] = b;
      tools.appendChild(b);
    }

    const undoBtn = el(doc, "button", "tug-fb-tool-btn", "撤销");
    undoBtn.type = "button";
    undoBtn.disabled = true;

    const resetBtn = el(doc, "button", "tug-fb-tool-btn", "恢复原图");
    resetBtn.type = "button";

    const cancelBtn = el(doc, "button", "tug-fb-btn is-small", "取消");
    cancelBtn.type = "button";
    const saveBtn = el(doc, "button", "tug-fb-btn is-primary is-small", "保存标注");
    saveBtn.type = "button";

    rightBtns.append(undoBtn, resetBtn, cancelBtn, saveBtn);
    head.append(tools, rightBtns);

    const stage = el(doc, "div", "tug-fb-annotator-stage");
    const canvas = doc.createElement("canvas");
    canvas.classList.add("is-loading");
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    stage.appendChild(canvas);

    const foot = el(doc, "div", "tug-fb-annotator-foot");
    foot.appendChild(el(doc, "span", "", "提示：用「红框」标出问题位置（松手可顺手写说明，可留空），用「马赛克」遮住隐私信息。"));
    const sizeInfo = el(doc, "span", "", `${item.width || 0} × ${item.height || 0}`);
    foot.appendChild(sizeInfo);

    modal.append(head, stage, foot);
    backdrop.appendChild(modal);
    doc.body.appendChild(backdrop);
    state.dom.annotator = backdrop;

    function closeRectNote() {
      if (!activeNoteEl) return;
      activeNoteEl.remove();
      activeNoteEl = null;
    }

    function drawBoxBadge(box, num) {
      const r = Math.max(12, Math.round(strokeLineWidth() * 2.4));
      const bx = Math.max(r + 2, Math.min(canvas.width - r - 2, box.x + r * 0.4));
      const by = Math.max(r + 2, Math.min(canvas.height - r - 2, box.y + r * 0.4));
      ctx.save();
      ctx.fillStyle = "#ef4444";
      ctx.beginPath();
      ctx.arc(bx, by, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.lineWidth = Math.max(2, Math.round(r * 0.16));
      ctx.strokeStyle = "#ffffff";
      ctx.stroke();
      ctx.fillStyle = "#ffffff";
      ctx.font = `700 ${Math.round(r * 1.15)}px sans-serif`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(String(num), bx, by + 1);
      ctx.restore();
    }

    function openRectNotePopover(box) {
      closeRectNote();
      const stageRect = stage.getBoundingClientRect();
      const canvasRect = canvas.getBoundingClientRect();
      const scaleX = canvasRect.width / Math.max(1, canvas.width);
      const scaleY = canvasRect.height / Math.max(1, canvas.height);
      const rawLeft = canvasRect.left - stageRect.left + stage.scrollLeft + (box.x + box.w) * scaleX - 240;
      const rawTop = canvasRect.top - stageRect.top + stage.scrollTop + (box.y + box.h) * scaleY + 8;
      const maxLeft = Math.max(8, stage.scrollLeft + stageRect.width - 292);
      const maxTop = Math.max(8, stage.scrollTop + stageRect.height - 52);

      const pop = el(doc, "div", "tug-fb-box-note");
      pop.style.left = `${Math.max(8, Math.min(maxLeft, rawLeft))}px`;
      pop.style.top = `${Math.max(8, Math.min(maxTop, rawTop))}px`;
      const input = doc.createElement("input");
      input.type = "text";
      input.className = "tug-fb-box-note-input";
      input.maxLength = 120;
      input.placeholder = "这处有什么问题？（可选，Enter 确认）";
      const okBtn = el(doc, "button", "tug-fb-box-note-ok", "确定");
      okBtn.type = "button";

      const commitNote = () => {
        const text = String(input.value || "").trim();
        closeRectNote();
        if (!text) return;
        const num = rectNotes.length + 1;
        rectNotes.push({ num, text });
        drawBoxBadge(box, num);
      };

      input.addEventListener("keydown", (ev) => {
        if (ev.key === "Enter") {
          ev.preventDefault();
          ev.stopPropagation();
          commitNote();
        } else if (ev.key === "Escape") {
          ev.preventDefault();
          ev.stopPropagation();
          ev.stopImmediatePropagation?.();
          closeRectNote();
        }
      });
      okBtn.addEventListener("click", commitNote);
      pop.append(input, okBtn);
      stage.appendChild(pop);
      activeNoteEl = pop;
      root.setTimeout(() => {
        if (input.isConnected) input.focus({ preventScroll: true });
      }, 0);
    }

    function pushUndo() {
      if (!canvas.width || !canvas.height) return;
      undoStack.push(ctx.getImageData(0, 0, canvas.width, canvas.height));
      if (undoStack.length > MAX_UNDO) undoStack.shift();
      undoBtn.disabled = undoStack.length === 0;
    }

    function loadImageUrl(url) {
      imageLoaded = false;
      canvas.classList.add("is-loading");
      const img = new root.Image();
      img.onload = () => {
        canvas.width = img.naturalWidth || img.width;
        canvas.height = img.naturalHeight || img.height;
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(img, 0, 0);
        sizeInfo.textContent = `${canvas.width} × ${canvas.height}`;
        imageLoaded = true;
        canvas.classList.remove("is-loading");
      };
      img.onerror = () => {
        sizeInfo.textContent = "图片加载失败";
      };
      img.src = url;
    }

    loadImageUrl(item.image_url);

    function pointOf(ev) {
      const rect = canvas.getBoundingClientRect();
      const scaleX = canvas.width / Math.max(1, rect.width);
      const scaleY = canvas.height / Math.max(1, rect.height);
      return {
        x: Math.max(0, Math.min(canvas.width, (ev.clientX - rect.left) * scaleX)),
        y: Math.max(0, Math.min(canvas.height, (ev.clientY - rect.top) * scaleY)),
      };
    }

    function drawMosaicBrush(cx, cy) {
      const brushRadius = Math.max(16, Math.round(Math.max(canvas.width, canvas.height) * 0.02));
      const block = Math.max(10, Math.round(Math.max(canvas.width, canvas.height) * 0.012));
      const x0 = Math.max(0, Math.floor((cx - brushRadius) / block) * block);
      const y0 = Math.max(0, Math.floor((cy - brushRadius) / block) * block);
      const x1 = Math.min(canvas.width, Math.ceil((cx + brushRadius) / block) * block);
      const y1 = Math.min(canvas.height, Math.ceil((cy + brushRadius) / block) * block);
      for (let by = y0; by < y1; by += block) {
        for (let bx = x0; bx < x1; bx += block) {
          const bw = Math.min(block, canvas.width - bx);
          const bh = Math.min(block, canvas.height - by);
          if (bw <= 0 || bh <= 0) continue;
          const data = ctx.getImageData(bx, by, bw, bh).data;
          let r = 0, g = 0, b = 0, n = 0;
          for (let i = 0; i < data.length; i += 4) {
            r += data[i];
            g += data[i + 1];
            b += data[i + 2];
            n += 1;
          }
          if (n > 0) {
            ctx.fillStyle = `rgb(${Math.round(r / n)}, ${Math.round(g / n)}, ${Math.round(b / n)})`;
            ctx.fillRect(bx, by, bw, bh);
          }
        }
      }
    }

    function strokeLineWidth() {
      return Math.max(3, Math.round(Math.max(canvas.width, canvas.height) * 0.0032));
    }

    canvas.addEventListener("pointerdown", (ev) => {
      if (ev.button !== 0 || !imageLoaded) return;
      ev.preventDefault();
      closeRectNote();
      canvas.setPointerCapture?.(ev.pointerId);
      resetRequested = false;
      pushUndo();
      drawing = true;
      lastRect = null;
      startPt = pointOf(ev);
      if (activeTool === "rect") {
        snapshotBeforeDrag = ctx.getImageData(0, 0, canvas.width, canvas.height);
      } else if (activeTool === "pen") {
        ctx.save();
        ctx.strokeStyle = "#ef4444";
        ctx.lineWidth = strokeLineWidth();
        ctx.lineCap = "round";
        ctx.lineJoin = "round";
        ctx.beginPath();
        ctx.moveTo(startPt.x, startPt.y);
      } else if (activeTool === "mosaic") {
        drawMosaicBrush(startPt.x, startPt.y);
      }
    });

    canvas.addEventListener("pointermove", (ev) => {
      if (!drawing || !startPt) return;
      const pt = pointOf(ev);
      if (activeTool === "rect" && snapshotBeforeDrag) {
        ctx.putImageData(snapshotBeforeDrag, 0, 0);
        const rx = Math.min(startPt.x, pt.x);
        const ry = Math.min(startPt.y, pt.y);
        const rw = Math.abs(pt.x - startPt.x);
        const rh = Math.abs(pt.y - startPt.y);
        lastRect = { x: rx, y: ry, w: rw, h: rh };
        const lw = strokeLineWidth();
        ctx.save();
        ctx.strokeStyle = "rgba(255,255,255,0.88)";
        ctx.lineWidth = lw + 3;
        ctx.strokeRect(rx, ry, rw, rh);
        ctx.strokeStyle = "#ef4444";
        ctx.lineWidth = lw;
        ctx.strokeRect(rx, ry, rw, rh);
        ctx.restore();
      } else if (activeTool === "pen") {
        ctx.lineTo(pt.x, pt.y);
        ctx.stroke();
      } else if (activeTool === "mosaic") {
        drawMosaicBrush(pt.x, pt.y);
      }
    });

    function finishStroke() {
      if (!drawing) return;
      const doneRect = activeTool === "rect" ? lastRect : null;
      if (activeTool === "pen") ctx.restore();
      drawing = false;
      startPt = null;
      lastRect = null;
      snapshotBeforeDrag = null;
      if (doneRect && doneRect.w >= 12 && doneRect.h >= 12) {
        openRectNotePopover(doneRect);
      }
    }

    canvas.addEventListener("pointerup", finishStroke);
    canvas.addEventListener("pointercancel", finishStroke);
    root.addEventListener("blur", finishStroke);

    const applyFeedbackUndo = () => {
      closeRectNote();
      const prev = undoStack.pop();
      if (prev) ctx.putImageData(prev, 0, 0);
      undoBtn.disabled = undoStack.length === 0;
      window.Undo?.notify?.("feedback-annotate");
      return Boolean(prev);
    };

    undoBtn.addEventListener("click", () => {
      applyFeedbackUndo();
    });

    resetBtn.addEventListener("click", () => {
      closeRectNote();
      rectNotes.length = 0;
      undoStack.length = 0;
      undoBtn.disabled = true;
      window.Undo?.notify?.("feedback-annotate");
      resetRequested = true;
      const baseUrl = item.has_original
        ? `/api/feedback/images/${encodeURIComponent(item.id)}?original=1&t=${Date.now()}`
        : `${item.image_url}&t=${Date.now()}`;
      loadImageUrl(baseUrl);
    });

    if (window.Undo && typeof window.Undo.scope === "function") {
      const fbUndo = window.Undo.scope("feedback-annotate");
      fbUndo.registerAdapter({
        priority: 90,
        isActive: () => backdrop.isConnected,
        canUndo: () => undoStack.length > 0,
        canRedo: () => false,
        peekUndoLabel: () => "截图标注",
        undo: applyFeedbackUndo,
      });
      window.Undo.pushActiveScope("feedback-annotate");
    }

    const onEsc = (ev) => {
      if (ev.key === "Escape") {
        ev.preventDefault();
        ev.stopPropagation();
        ev.stopImmediatePropagation?.();
        if (activeNoteEl) {
          closeRectNote();
          return;
        }
        closeAnnotator();
      }
    };
    doc.addEventListener("keydown", onEsc, true);
    backdrop._cleanup = () => {
      closeRectNote();
      doc.removeEventListener("keydown", onEsc, true);
      root.removeEventListener("blur", finishStroke);
      if (window.Undo && typeof window.Undo.scope === "function") {
        window.Undo.popActiveScope("feedback-annotate");
        window.Undo.scope("feedback-annotate").unregisterAdapter();
      }
    };

    cancelBtn.addEventListener("click", closeAnnotator);
    backdrop.addEventListener("click", (ev) => {
      if (ev.target === backdrop) closeAnnotator();
    });

    saveBtn.addEventListener("click", async () => {
      if (activeNoteEl) {
        const input = activeNoteEl.querySelector("input");
        const pendingText = String(input?.value || "").trim();
        if (pendingText && lastRect) {
          const num = rectNotes.length + 1;
          rectNotes.push({ num, text: pendingText });
          drawBoxBadge(lastRect, num);
        }
        closeRectNote();
      }
      saveBtn.disabled = true;
      saveBtn.textContent = "保存中…";
      try {
        const body = resetRequested
          ? { reset_image: true }
          : { image_data_url: canvas.toDataURL("image/png") };
        if (!resetRequested && rectNotes.length) {
          const noteSummary = rectNotes.map((n) => `[${n.num}] ${n.text}`).join("；");
          const existing = String(item.caption || "").trim();
          body.caption = (existing ? `${existing}；${noteSummary}` : noteSummary).slice(0, 300);
        }
        const res = await requestJson(`/api/feedback/items/${encodeURIComponent(item.id)}`, {
          method: "PATCH",
          body,
        });
        applyState(res);
        broadcastSync();
        closeAnnotator();
        setPanelStatus(resetRequested ? "已恢复原图。" : "截图标注已保存。", "is-ok");
      } catch (err) {
        saveBtn.disabled = false;
        saveBtn.textContent = "保存标注";
        showToast(err?.message || "保存标注失败。", { error: true });
      }
    });
  }

  function closeAnnotator() {
    const cur = state.dom.annotator;
    if (!cur) return;
    if (typeof cur._cleanup === "function") cur._cleanup();
    cur.remove();
    state.dom.annotator = null;
  }

  // ---------- 设置 → 反馈 分区渲染 ----------
  async function handleSendToAuthor() {
    if (state.sending) return;
    const message = String(state.data.draft.message || "").trim();
    if (!message) {
      setPanelStatus("请先填写几句反馈说明（比如遇到了什么现象、希望怎么改），再点击发送。", "is-error");
      return;
    }
    const selectedIds = state.data.items.filter((i) => i.selected !== false).map((i) => i.id);
    if (selectedIds.length > state.data.max_send_images) {
      setPanelStatus(`单次最多发送 ${state.data.max_send_images} 张截图，请先取消勾选几张。`, "is-error");
      return;
    }
    state.sending = true;
    setPanelStatus("正在发送给作者…", "");
    try {
      await flushPendingCaptionSaves();
      const res = await requestJson("/api/feedback/send", {
        method: "POST",
        body: {
          category: state.data.draft.category,
          message,
          contact: state.data.draft.contact,
          item_ids: selectedIds,
        },
      });
      applyState(res);
      broadcastSync();
      const idNote = res.remote_id ? `（编号 ${res.remote_id}）` : "";
      const mailNote = res.notified ? "，已同步邮件提醒作者" : "";
      setPanelStatus(`发送成功${idNote}！作者后台已收到你的反馈${mailNote}。`, "is-ok");
      showToast(`反馈已发送给作者${idNote}`, { durationMs: 3200 });
    } catch (error) {
      setPanelStatus(error?.message || "发送失败，请稍后再试或先导出反馈包发给作者。", "is-error");
    } finally {
      state.sending = false;
      renderAllMounts();
    }
  }

  async function handleExportBundle() {
    if (state.exporting) return;
    const message = String(state.data.draft.message || "").trim();
    const selectedIds = state.data.items.filter((i) => i.selected !== false).map((i) => i.id);
    if (!message && !selectedIds.length) {
      setPanelStatus("请先收集至少一张截图，或填写说明文字再导出反馈包。", "is-error");
      return;
    }
    state.exporting = true;
    setPanelStatus("正在打包反馈包 (.zip)…", "");
    try {
      await flushPendingCaptionSaves();
      const resp = await root.fetch("/api/feedback/export", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-QB-Request": "1",
          "X-QB-Export-Delivery": "configured",
        },
        body: JSON.stringify({
          category: state.data.draft.category,
          message,
          contact: state.data.draft.contact,
          item_ids: selectedIds,
        }),
      });
      const ct = String(resp.headers.get("Content-Type") || "").toLowerCase();
      if (!resp.ok) {
        const errData = ct.includes("json") ? await resp.json().catch(() => ({})) : {};
        throw new Error(errData.error || `导出失败（HTTP ${resp.status}）`);
      }
      if (ct.includes("application/json")) {
        const receipt = await resp.json();
        await refresh();
        setPanelStatus(`反馈包已保存到导出目录：${receipt.path || receipt.filename}，可直接微信/QQ 发给作者或同事。`, "is-ok");
      } else {
        const blob = await resp.blob();
        const url = root.URL.createObjectURL(blob);
        const a = root.document.createElement("a");
        a.href = url;
        a.download = `题有据反馈包-${new Date().toISOString().slice(0, 10)}.zip`;
        root.document.body.appendChild(a);
        a.click();
        a.remove();
        root.setTimeout(() => root.URL.revokeObjectURL(url), 1500);
        await refresh();
        setPanelStatus("反馈包 (.zip) 已开始下载，可直接发给作者或同事。", "is-ok");
      }
    } catch (error) {
      setPanelStatus(error?.message || "导出反馈包失败。", "is-error");
    } finally {
      state.exporting = false;
      renderAllMounts();
    }
  }

  async function handleCopySummary() {
    const cat = CATEGORIES.find((c) => c.key === state.data.draft.category)?.label || "问题反馈";
    const chosen = state.data.items.filter((i) => i.selected !== false);
    const lines = [
      `【题有据反馈 · ${cat}】`,
      `版本：题有据 ${state.data.app_version || ""}`.trim(),
      state.data.draft.contact ? `联系：${state.data.draft.contact}` : "",
      "",
      String(state.data.draft.message || "").trim() || "（请补充说明）",
    ].filter((line, idx) => idx >= 3 || line);
    if (chosen.length) {
      lines.push("", `附带截图 ${chosen.length} 张：`);
      chosen.forEach((item, i) => {
        lines.push(`${i + 1}. ${item.scene || item.page_path || "界面"}${item.caption ? `：${item.caption}` : ""}`);
      });
    }
    const text = lines.join("\n");
    try {
      await root.navigator.clipboard.writeText(text);
      setPanelStatus("已复制反馈文字摘要到剪贴板。", "is-ok");
    } catch (_) {
      setPanelStatus("浏览器未授予剪贴板权限，请手动复制输入框内容。", "is-error");
    }
  }

  function renderSettingsInto(container) {
    const doc = root.document;
    if (!container || !doc) return;
    // Preserve active focus inside textarea/input when re-rendering? Only full-rerender when needed.
    const activeEl = doc.activeElement;
    const focusKey = activeEl && container.contains(activeEl) ? activeEl.dataset?.fbFocusKey || "" : "";
    const selStart = typeof activeEl?.selectionStart === "number" ? activeEl.selectionStart : null;
    const selEnd = typeof activeEl?.selectionEnd === "number" ? activeEl.selectionEnd : null;

    const d = state.data;
    const prefs = d.prefs || DEFAULT_PREFS;
    const items = d.items || [];
    const selectedCount = items.filter((i) => i.selected !== false).length;

    container.textContent = "";
    const wrap = el(doc, "div", "tug-fb-root");

    // 卡片 1：反馈箱
    const inboxCard = el(doc, "section", "tug-fb-card");
    const inboxHead = el(doc, "div", "tug-fb-card-head");
    const headLeft = el(doc, "div");
    const titleEl = el(doc, "h3", "tug-fb-card-title", "反馈箱");
    titleEl.appendChild(el(doc, "span", "tug-fb-pill", `已收 ${items.length} / ${d.max_inbox_items} 张`));
    headLeft.append(
      titleEl,
      el(
        doc,
        "p",
        "tug-fb-sub",
        "在设置里遇到问题就在这里反馈：截取当前设置页、粘贴或添加截图，写好说明后发给作者；题库、录入、白板和右键菜单里不再出现悬浮小相机。",
      ),
    );

    const toolbar = el(doc, "div", "tug-fb-toolbar");
    const pasteBtn = el(doc, "button", "tug-fb-btn is-soft is-small", "粘贴剪贴板截图");
    pasteBtn.type = "button";
    pasteBtn.addEventListener("click", () => void pasteClipboardToInbox());

    const fileInput = doc.createElement("input");
    fileInput.type = "file";
    fileInput.accept = "image/png,image/jpeg,image/webp";
    fileInput.multiple = true;
    fileInput.hidden = true;
    fileInput.addEventListener("change", async () => {
      const files = Array.from(fileInput.files || []);
      fileInput.value = "";
      for (const file of files) {
        try {
          const dataUrl = await blobToDataUrl(file);
          await uploadDataUrlToInbox(dataUrl, "本地添加图片");
        } catch (err) {
          setPanelStatus(err?.message || "添加图片失败。", "is-error");
          return;
        }
      }
      if (files.length) setPanelStatus(`已添加 ${files.length} 张图片到反馈箱。`, "is-ok");
    });

    const addFileBtn = el(doc, "button", "tug-fb-btn is-small", "添加本地图片");
    addFileBtn.type = "button";
    addFileBtn.addEventListener("click", () => fileInput.click());

    const clearBtn = el(doc, "button", "tug-fb-btn is-danger is-small", "清空截图");
    clearBtn.type = "button";
    clearBtn.disabled = items.length === 0;
    clearBtn.addEventListener("click", async () => {
      if (!root.confirm?.("清空当前反馈箱里所有未发送的截图？（不会删除上面的文字草稿）")) return;
      try {
        const res = await requestJson("/api/feedback/clear", { method: "POST", body: { clear_draft: false } });
        applyState(res);
        broadcastSync();
        setPanelStatus("反馈箱截图已清空。", "is-ok");
      } catch (err) {
        setPanelStatus(err?.message || "清空失败。", "is-error");
      }
    });

    const snapNowBtn = el(doc, "button", "tug-fb-btn is-primary is-small", "截取当前设置页");
    snapNowBtn.type = "button";
    snapNowBtn.disabled = state.capturing;
    snapNowBtn.addEventListener("click", () => void captureNow());

    toolbar.append(snapNowBtn, pasteBtn, addFileBtn, fileInput, clearBtn);
    inboxHead.append(headLeft, toolbar);
    inboxCard.appendChild(inboxHead);

    if (state.statusMessage) {
      const banner = el(doc, "div", `tug-fb-status ${state.statusTone}`, state.statusMessage);
      banner.setAttribute("role", "status");
      inboxCard.appendChild(banner);
    }

    if (!items.length) {
      const empty = el(doc, "div", "tug-fb-empty");
      empty.append(
        el(doc, "strong", "", "反馈箱目前是空的"),
        doc.createElement("br"),
        doc.createTextNode(
          "点上方「截取当前设置页」或按 Ctrl+V 粘贴截图；也可以直接在这里写文字发给作者。",
        ),
      );
      inboxCard.appendChild(empty);
    } else {
      const gallery = el(doc, "div", "tug-fb-gallery");
      items.forEach((item, idx) => {
        const selected = item.selected !== false;
        const card = el(doc, "article", `tug-fb-item ${selected ? "is-selected" : "is-unselected"}`);

        const top = el(doc, "div", "tug-fb-item-head");
        const checkLabel = el(doc, "label", "tug-fb-check-label");
        const cb = doc.createElement("input");
        cb.type = "checkbox";
        cb.checked = selected;
        cb.addEventListener("change", async () => {
          try {
            const res = await requestJson(`/api/feedback/items/${encodeURIComponent(item.id)}`, {
              method: "PATCH",
              body: { selected: cb.checked },
            });
            applyState(res);
          } catch (err) {
            setPanelStatus(err?.message || "更新勾选状态失败。", "is-error");
          }
        });
        checkLabel.append(cb, el(doc, "span", "", `图 ${idx + 1} · ${item.scene || item.page_path || "界面"}`));
        top.appendChild(checkLabel);
        if (item.annotated) top.appendChild(el(doc, "span", "tug-fb-tag", "已标注"));

        const thumbWrap = el(doc, "div", "tug-fb-thumb-wrap");
        thumbWrap.title = "点击打开标注 / 查看大图";
        const img = doc.createElement("img");
        img.src = item.image_url;
        img.alt = `反馈截图 ${idx + 1}`;
        img.loading = "lazy";
        thumbWrap.appendChild(img);
        thumbWrap.addEventListener("click", () => openAnnotator(item));

        const meta = el(doc, "div", "tug-fb-meta");
        meta.append(
          el(doc, "span", "", formatShortTime(item.created_at)),
          el(doc, "span", "", `${item.width}×${item.height} · ${formatBytes(item.size_bytes)}`),
        );

        const captionInput = doc.createElement("input");
        captionInput.type = "text";
        captionInput.className = "tug-fb-caption";
        captionInput.maxLength = 300;
        captionInput.placeholder = "这张图哪里有问题？（可选）";
        captionInput.value = item.caption || "";
        captionInput.dataset.fbFocusKey = `caption:${item.id}`;
        captionInput.addEventListener("input", () => {
          item.caption = captionInput.value;
          scheduleCaptionSave(item.id, captionInput.value);
        });
        captionInput.addEventListener("blur", () => {
          if (pendingCaptionTimers.has(item.id)) {
            root.clearTimeout(pendingCaptionTimers.get(item.id));
            pendingCaptionTimers.delete(item.id);
          }
          pendingCaptionValues.delete(item.id);
          void requestJson(`/api/feedback/items/${encodeURIComponent(item.id)}`, {
            method: "PATCH",
            body: { caption: captionInput.value },
          }).catch(() => {});
        });

        const actions = el(doc, "div", "tug-fb-item-actions");
        const editBtn = el(doc, "button", "tug-fb-btn is-small", "标注 / 打码");
        editBtn.type = "button";
        editBtn.addEventListener("click", () => openAnnotator(item));
        const delBtn = el(doc, "button", "tug-fb-btn is-danger is-small", "删除");
        delBtn.type = "button";
        delBtn.addEventListener("click", async () => {
          try {
            const res = await requestJson(`/api/feedback/items/${encodeURIComponent(item.id)}`, { method: "DELETE" });
            applyState(res);
            broadcastSync();
          } catch (err) {
            setPanelStatus(err?.message || "删除截图失败。", "is-error");
          }
        });
        actions.append(editBtn, delBtn);

        card.append(top, thumbWrap, meta, captionInput, actions);
        gallery.appendChild(card);
      });
      inboxCard.appendChild(gallery);
    }

    // 反馈类型
    const catField = el(doc, "div", "tug-fb-field");
    catField.appendChild(el(doc, "label", "", "反馈类型"));
    const catRow = el(doc, "div", "tug-fb-cats");
    for (const c of CATEGORIES) {
      const btn = el(doc, "button", `tug-fb-cat-btn${d.draft.category === c.key ? " is-active" : ""}`, c.label);
      btn.type = "button";
      btn.addEventListener("click", () => {
        d.draft.category = c.key;
        scheduleDraftSave();
        renderAllMounts();
      });
      catRow.appendChild(btn);
    }
    catField.appendChild(catRow);
    inboxCard.appendChild(catField);

    // 汉字反馈正文
    const msgField = el(doc, "div", "tug-fb-field");
    const msgLabel = el(doc, "label", "", "反馈说明");
    msgLabel.htmlFor = "tugFeedbackMessage";
    const textarea = doc.createElement("textarea");
    textarea.id = "tugFeedbackMessage";
    textarea.className = "tug-fb-textarea";
    textarea.maxLength = 4000;
    textarea.placeholder = "请写下你遇到的问题、操作步骤或改进建议（在这里也可以直接按 Ctrl+V 粘贴截图）…";
    textarea.value = d.draft.message || "";
    textarea.dataset.fbFocusKey = "draft:message";
    textarea.addEventListener("input", () => {
      d.draft.message = textarea.value;
      scheduleDraftSave();
    });
    msgField.append(msgLabel, textarea);
    inboxCard.appendChild(msgField);

    // 可选联系方式
    const ctcField = el(doc, "div", "tug-fb-field");
    const ctcLabel = el(doc, "label", "", "联系方式（选填）");
    ctcLabel.htmlFor = "tugFeedbackContact";
    const contactInput = doc.createElement("input");
    contactInput.id = "tugFeedbackContact";
    contactInput.type = "text";
    contactInput.className = "tug-fb-input";
    contactInput.maxLength = 120;
    contactInput.placeholder = "微信号 / 邮箱 / 称呼（方便作者回复你，不填也能发送）";
    contactInput.value = d.draft.contact || "";
    contactInput.dataset.fbFocusKey = "draft:contact";
    contactInput.addEventListener("input", () => {
      d.draft.contact = contactInput.value;
      scheduleDraftSave();
    });
    ctcField.append(ctcLabel, contactInput);
    inboxCard.appendChild(ctcField);

    inboxCard.appendChild(
      el(
        doc,
        "p",
        "tug-fb-privacy-note",
        `隐私说明：所有截图先只保存在你的电脑里。只有点击「发送给作者」后，才会通过 HTTPS 发送上方文字、本次勾选的 ${selectedCount} 张截图与软件版本号（题有据 ${d.app_version || ""}），绝不包含任何 API 密钥或题库原卷。涉及学生姓名可先点图片「标注 / 打码」涂抹。`,
      ),
    );

    const submitRow = el(doc, "div", "tug-fb-submit-row");
    const sendBtn = el(
      doc,
      "button",
      "tug-fb-btn is-primary",
      state.sending ? "正在发送…" : selectedCount > 0 ? `发送给作者（含 ${selectedCount} 张图）` : "发送给作者",
    );
    sendBtn.type = "button";
    sendBtn.disabled = state.sending;
    sendBtn.addEventListener("click", () => void handleSendToAuthor());

    const exportBtn = el(
      doc,
      "button",
      "tug-fb-btn",
      state.exporting ? "正在打包…" : "导出反馈包 (.zip) 发给其他人",
    );
    exportBtn.type = "button";
    exportBtn.disabled = state.exporting;
    exportBtn.addEventListener("click", () => void handleExportBundle());

    const copyBtn = el(doc, "button", "tug-fb-btn", "复制文字摘要");
    copyBtn.type = "button";
    copyBtn.addEventListener("click", () => void handleCopySummary());

    submitRow.append(sendBtn, exportBtn, copyBtn);
    inboxCard.appendChild(submitRow);
    wrap.appendChild(inboxCard);

    // 卡片 2：快捷截图与提醒设置
    const prefCard = el(doc, "section", "tug-fb-card");
    const prefHead = el(doc, "div", "tug-fb-card-head");
    const prefLeft = el(doc, "div");
    prefLeft.append(
      el(doc, "h3", "tug-fb-card-title", "快捷截图（仅设置页内生效）"),
      el(doc, "p", "tug-fb-sub", "反馈入口只留在 设置→反馈。不会在题库、录入、白板界面显示悬浮小相机，也不会在其它页面响应全局快捷键。"),
    );
    prefHead.appendChild(prefLeft);
    prefCard.appendChild(prefHead);

    // 开关 1：启用快捷键
    const rowKeyOn = el(doc, "div", "tug-fb-setting-row");
    const copyKeyOn = el(doc, "div", "tug-fb-setting-copy");
    copyKeyOn.append(
      el(doc, "strong", "", "启用设置页内快捷截图键"),
      el(doc, "small", "", "仅当前 设置→反馈 面板打开时生效，切到别的页面不响应，输入法组字时也不触发。"),
    );
    const cbKeyOn = doc.createElement("input");
    cbKeyOn.type = "checkbox";
    cbKeyOn.setAttribute("role", "switch");
    cbKeyOn.checked = prefs.shortcut_enabled !== false;
    cbKeyOn.addEventListener("change", () => void savePrefs({ shortcut_enabled: cbKeyOn.checked }));
    rowKeyOn.append(copyKeyOn, cbKeyOn);
    prefCard.appendChild(rowKeyOn);

    // 行 3：自定义快捷键
    const rowKeyBind = el(doc, "div", "tug-fb-setting-row");
    const copyKeyBind = el(doc, "div", "tug-fb-setting-copy");
    copyKeyBind.append(
      el(doc, "strong", "", "截图快捷键"),
      el(doc, "small", "", "推荐使用带 Alt/Ctrl 的组合键或 F9，自动拦截与复制/保存/审题冲突的按键。"),
    );
    const kbdGroup = el(doc, "div", "tug-fb-kbd-group");
    const kbdSpan = el(
      doc,
      "span",
      `tug-fb-kbd${state.recordingShortcut ? " is-recording" : ""}`,
      state.recordingShortcut ? "请按下新组合键 (Esc 取消)" : prefs.shortcut || DEFAULT_PREFS.shortcut,
    );
    const recordBtn = el(
      doc,
      "button",
      "tug-fb-btn is-small",
      state.recordingShortcut ? "取消录制" : "修改快捷键",
    );
    recordBtn.type = "button";
    recordBtn.disabled = prefs.shortcut_enabled === false;
    recordBtn.addEventListener("click", () => {
      state.recordingShortcut = !state.recordingShortcut;
      renderAllMounts();
    });
    const resetKeyBtn = el(doc, "button", "tug-fb-btn is-small", "恢复默认");
    resetKeyBtn.type = "button";
    resetKeyBtn.disabled = prefs.shortcut === DEFAULT_PREFS.shortcut;
    resetKeyBtn.addEventListener("click", () => {
      state.recordingShortcut = false;
      void savePrefs({ shortcut: DEFAULT_PREFS.shortcut });
    });
    kbdGroup.append(kbdSpan, recordBtn, resetKeyBtn);
    rowKeyBind.append(copyKeyBind, kbdGroup);
    prefCard.appendChild(rowKeyBind);

    wrap.appendChild(prefCard);

    // 卡片 3：最近发送与导出记录
    const histCard = el(doc, "section", "tug-fb-card");
    histCard.appendChild(el(doc, "h3", "tug-fb-card-title", "最近发送与导出记录"));
    const history = d.history || [];
    if (!history.length) {
      histCard.appendChild(el(doc, "p", "tug-fb-sub", "还没有发送或导出过反馈。"));
    } else {
      const list = el(doc, "div", "tug-fb-history-list");
      for (const rec of history.slice(0, 10)) {
        const row = el(doc, "div", "tug-fb-history-row");
        const left = el(doc, "div");
        const tag = rec.channel === "export" ? "导出反馈包" : "已发给作者";
        left.append(
          el(doc, "strong", "", `${tag} `),
          rec.remote_id ? el(doc, "span", "tug-fb-history-id", `${rec.remote_id} `) : doc.createTextNode(""),
          el(doc, "span", "", `· ${rec.image_count || 0} 张图 · ${rec.message_preview || "（无文字）"}`),
        );
        row.append(left, el(doc, "span", "", formatShortTime(rec.sent_at)));
        list.appendChild(row);
      }
      histCard.appendChild(list);
    }
    wrap.appendChild(histCard);

    container.appendChild(wrap);

    if (focusKey) {
      const restored = container.querySelector(`[data-fb-focus-key="${focusKey}"]`);
      if (restored && typeof restored.focus === "function") {
        restored.focus({ preventScroll: true });
        if (selStart != null && selEnd != null && typeof restored.setSelectionRange === "function") {
          restored.setSelectionRange(selStart, selEnd);
        }
      }
    }
  }

  async function savePrefs(patch) {
    try {
      const res = await requestJson("/api/feedback/settings", { method: "POST", body: patch });
      applyState(res);
      broadcastSync();
      setPanelStatus("反馈设置已保存。", "is-ok");
    } catch (err) {
      setPanelStatus(err?.message || "保存反馈设置失败。", "is-error");
    }
  }

  function renderAllMounts() {
    for (const container of Array.from(state.mounts)) {
      if (!container.isConnected) {
        state.mounts.delete(container);
        continue;
      }
      renderSettingsInto(container);
    }
  }

  function mount(container) {
    if (!container) return;
    state.mounts.add(container);
    renderSettingsInto(container);
    void refresh();
  }

  function hasVisibleMount() {
    for (const container of state.mounts) {
      if (!container.isConnected) continue;
      if (container.closest?.("[hidden], .hidden")) continue;
      return true;
    }
    return false;
  }

  function onGlobalKeyDown(event) {
    if (state.recordingShortcut) {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        state.recordingShortcut = false;
        renderAllMounts();
        return;
      }
      // Ignore pure modifier presses while recording
      if (["Control", "Alt", "Shift", "Meta"].includes(event.key)) return;
      event.preventDefault();
      event.stopPropagation();
      const parsed = formatShortcutFromEvent(event);
      if (!parsed.ok) {
        setPanelStatus(parsed.error, "is-error");
        return;
      }
      state.recordingShortcut = false;
      void savePrefs({ shortcut: parsed.shortcut });
      return;
    }

    const prefs = state.data.prefs || DEFAULT_PREFS;
    if (!prefs.shortcut_enabled) return;
    if (!hasVisibleMount()) return;
    if (state.dom.annotator) return;
    if (!matchShortcutEvent(event, prefs.shortcut)) return;
    event.preventDefault();
    event.stopPropagation();
    void captureNow();
  }

  function onGlobalPaste(event) {
    if (!hasVisibleMount() || state.dom.annotator) return;
    const files = Array.from(event.clipboardData?.files || []).filter((f) => String(f.type || "").startsWith("image/"));
    if (!files.length) return;
    event.preventDefault();
    void (async () => {
      for (const file of files) {
        try {
          const dataUrl = await blobToDataUrl(file);
          await uploadDataUrlToInbox(dataUrl, "粘贴截图");
        } catch (err) {
          setPanelStatus(err?.message || "粘贴截图失败。", "is-error");
          return;
        }
      }
      setPanelStatus(`已粘贴 ${files.length} 张截图到反馈箱。`, "is-ok");
    })();
  }

  function init() {
    if (state.initialized || !root.document) return;
    // 反馈箱只在独立的 设置 页面初始化；即使共享入口脚本被其它路由加载也不挂载任何触发器。
    if (String(root.location?.pathname || "") !== "/settings") return;
    state.initialized = true;
    // 局域网设备无法调用本机反馈接口，跳过初始化请求并避免多余 403。
    if (root.document.documentElement?.dataset?.qbLan === "1") {
      return;
    }
    mountTriggers();
    root.addEventListener("keydown", onGlobalKeyDown, true);
    root.document.addEventListener("paste", onGlobalPaste);
    if (typeof root.BroadcastChannel === "function") {
      try {
        state.channel = new root.BroadcastChannel("tug-feedback-sync");
        state.channel.addEventListener("message", () => void refresh());
      } catch (_) {
        state.channel = null;
      }
    }
    root.addEventListener("storage", (ev) => {
      if (ev.key === "tug-feedback-sync-at") void refresh();
    });
    void refresh();
  }

  if (root.document) {
    if (root.document.readyState === "loading") {
      root.document.addEventListener("DOMContentLoaded", init, { once: true });
    } else {
      init();
    }
  }

  return {
    init,
    mount,
    refresh,
    captureNow,
    openInbox,
    getState: () => state.data,
    matchShortcutEvent,
    formatShortcutFromEvent,
    DEFAULT_PREFS,
  };
});
