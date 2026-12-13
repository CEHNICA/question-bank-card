/* ==========================================================================
 * 题有据 · 内置开源白板（js-draw MIT）与右侧克制型伴学 Agent 控制器
 * ========================================================================== */
(() => {
  'use strict';

  const STORAGE_KEYS = {
    companionMode: 'tiyouju_wb_companion_mode_v1',
    companionWidth: 'tiyouju_wb_companion_width_v1',
    companionOpen: 'tiyouju_wb_companion_open_v1',
    palmReject: 'tiyouju_wb_palm_reject_v1',
    paperStyle: 'tiyouju_wb_paper_style_v1',
  };

  const LEVEL_BADGES = {
    1: 'Lv.1 方向',
    2: 'Lv.2 关键步',
    3: 'Lv.3 核对',
    4: 'Lv.4 完整思路',
  };

  const INK_SWATCHES = [
    { hex: '#1e293b', name: '墨黑' },
    { hex: '#475569', name: '石墨' },
    { hex: '#dc2626', name: '朱红' },
    { hex: '#2563eb', name: '宝蓝' },
    { hex: '#0f9668', name: '松翠' },
    { hex: '#d97706', name: '琥珀' },
    { hex: '#7c3aed', name: '鸢尾' },
  ];

  const HIGHLIGHT_SWATCHES = [
    { hex: '#eab308', name: '明黄' },
    { hex: '#10b981', name: '青绿' },
    { hex: '#38bdf8', name: '天蓝' },
    { hex: '#fb7185', name: '珊瑚' },
    { hex: '#a78bfa', name: '淡紫' },
    { hex: '#fb923c', name: '暖橙' },
    { hex: '#94a3b8', name: '浅灰' },
  ];

  const PEN_DEFAULTS = [
    { color: '#1e293b', alpha: 1, thickness: 3.5, shape: 'freehand', stabilization: true, autocorrect: false, pressure: true, presets: { small: 2, medium: 3.5, large: 7 }, max: 24 },
    { color: '#dc2626', alpha: 1, thickness: 3.2, shape: 'freehand', stabilization: true, autocorrect: false, pressure: true, presets: { small: 2, medium: 3.2, large: 6.5 }, max: 24 },
    { color: '#eab308', alpha: 0.36, thickness: 24, shape: 'freehand', stabilization: true, autocorrect: false, pressure: false, presets: { small: 14, medium: 24, large: 38 }, max: 52 },
  ];

  const state = {
    editor: null,
    inkCleanup: null,
    tools: {
      pens: [],
      eraser: null,
      select: null,
      text: null,
      pan: null,
    },
    activeTool: 'pen-0',
    openPopoverTool: null,
    penConfigs: PEN_DEFAULTS.map((cfg) => ({ ...cfg })),
    eraserConfig: { mode: 'full-stroke', thickness: 14 },
    selectConfig: { mode: 'lasso' },
    textConfig: { color: '#1e293b', size: 26 },
    questionQueue: [],
    questionIndex: 0,
    board: null,
    siblings: [],
    paperStyle: 'blank',
    palmReject: false,
    dirty: false,
    saving: false,
    saveTimer: null,
    suppressCommandEvents: false,
    companionOpen: true,
    companionApi: { api_ready: false, vision_ready: false, supports_images: false, reason: '' },
    companionBusy: false,
    companionTips: [],
    spatialPins: [],
    lastCheckedSnapshot: '',
    quietNodText: '',
    quietNodUntil: 0,
    solutionRevealed: false,
    monitor: null,
    tickTimer: null,
    toastTimer: null,
  };

  const els = {};

  function $(id) {
    return document.getElementById(id);
  }

  function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, (ch) => (
      { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]
    ));
  }

  function renderMathText(container, rawText) {
    if (!container) return;
    const text = String(rawText || '').trim();
    if (!text) {
      container.innerHTML = '';
      return;
    }
    const paragraphs = text.split(/\n{2,}/).map((block) => (
      `<p>${escapeHtml(block).replace(/\n/g, '<br>')}</p>`
    ));
    container.innerHTML = paragraphs.join('');
    if (typeof window.renderMathInElement === 'function') {
      try {
        window.renderMathInElement(container, {
          delimiters: [
            { left: '$$', right: '$$', display: true },
            { left: '\\[', right: '\\]', display: true },
            { left: '$', right: '$', display: false },
            { left: '\\(', right: '\\)', display: false },
          ],
          throwOnError: false,
        });
      } catch (_) {
        /* KaTeX fallback to plain escaped text */
      }
    }
  }

  function showToast(message, kind = 'info', durationMs = 2600) {
    const el = els.toast;
    if (!el) return;
    el.textContent = String(message || '');
    el.className = `wb-toast is-visible${kind === 'error' ? ' is-error' : kind === 'success' ? ' is-success' : ''}`;
    clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(() => {
      el.classList.remove('is-visible');
    }, durationMs);
  }

  function readPref(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw === null ? fallback : raw;
    } catch (_) {
      return fallback;
    }
  }

  function writePref(key, value) {
    try {
      localStorage.setItem(key, String(value));
    } catch (_) {
      /* ignore storage errors */
    }
  }

  async function apiJson(url, options = {}) {
    const headers = Object.assign({ 'X-QB-Request': '1' }, options.headers || {});
    if (options.body && !headers['Content-Type']) {
      headers['Content-Type'] = 'application/json';
    }
    const resp = await fetch(url, { ...options, headers });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok || data.ok === false) {
      const err = new Error(data.error || `请求失败（HTTP ${resp.status}）`);
      err.status = resp.status;
      err.payload = data;
      throw err;
    }
    return data;
  }

  function setSaveBadge(text, mode = 'clean') {
    if (!els.saveBadge) return;
    els.saveBadge.setAttribute('data-tip', text);
    els.saveBadge.setAttribute('aria-label', text);
    els.saveBadge.className = `wb-save-dot${mode === 'dirty' ? ' is-dirty' : mode === 'error' ? ' is-error' : ''}`;
  }

  function isEditableTarget(target) {
    if (!target || typeof target !== 'object') return false;
    const tag = String(target.tagName || '').toUpperCase();
    return tag === 'TEXTAREA' || tag === 'INPUT' || tag === 'SELECT' || Boolean(target.isContentEditable);
  }

  // ------------------------- js-draw 画布适配层 -------------------------

  function applyPaperStyle(style, { persist = true, applyToEditor = true } = {}) {
    const valid = ['blank', 'grid', 'dot', 'ruled'];
    const next = valid.includes(style) ? style : 'grid';
    state.paperStyle = next;
    writePref(STORAGE_KEYS.paperStyle, next);

    if (els.canvasStage) {
      els.canvasStage.classList.remove('paper-blank', 'paper-grid', 'paper-dot', 'paper-ruled');
      els.canvasStage.classList.add(`paper-${next}`);
    }
    if (els.paperSegmented) {
      els.paperSegmented.querySelectorAll('button[data-paper]').forEach((btn) => {
        btn.classList.toggle('is-active', btn.dataset.paper === next);
      });
    }

    if (applyToEditor && state.editor && window.jsdraw) {
      const { BackgroundComponentBackgroundType, Color4 } = window.jsdraw;
      const bgType =
        next === 'grid'
          ? BackgroundComponentBackgroundType.Grid
          : next === 'blank'
            ? BackgroundComponentBackgroundType.SolidColor
            : BackgroundComponentBackgroundType.None;
      const bgColor =
        next === 'grid' || next === 'blank'
          ? Color4.ofRGBA(0.992, 0.996, 0.994, 1)
          : Color4.transparent;
      state.suppressCommandEvents = true;
      try {
        state.editor.dispatchNoAnnounce(
          state.editor.setBackgroundStyle({
            color: bgColor,
            type: bgType,
            autoresize: true,
          }),
          false,
        );
      } finally {
        state.suppressCommandEvents = false;
      }
      if (persist && state.board) scheduleAutoSave();
    }
  }

  function applyPalmRejection(enabled) {
    state.palmReject = Boolean(enabled);
    writePref(STORAGE_KEYS.palmReject, state.palmReject ? '1' : '0');
    if (els.palmRejectBtn) {
      els.palmRejectBtn.setAttribute('aria-pressed', String(state.palmReject));
      els.palmRejectBtn.classList.toggle('is-active', state.palmReject);
    }
    if (els.palmRejectState) {
      els.palmRejectState.textContent = state.palmReject ? '开' : '关';
    }
    if (state.editor && window.jsdraw) {
      const panTools = state.editor.toolController.getMatchingTools(window.jsdraw.PanZoomTool);
      panTools.forEach((tool) => {
        if (typeof tool.setModeEnabled === 'function') {
          tool.setModeEnabled(window.jsdraw.PanZoomMode.OneFingerTouchGestures, state.palmReject);
        }
      });
    }
  }

  function attachWebViewInkBoost(editor) {
    if (typeof state.inkCleanup === 'function') {
      state.inkCleanup();
      state.inkCleanup = null;
    }
    if (!navigator.ink || typeof navigator.ink.requestPresenter !== 'function') return;
    const root = editor.getRootElement();
    const renderArea = root ? root.querySelector('.imageEditorRenderArea') : null;
    if (!renderArea) return;

    let presenter = null;
    let disposed = false;
    navigator.ink
      .requestPresenter({ presentationArea: renderArea })
      .then((p) => {
        if (!disposed) presenter = p;
      })
      .catch(() => {
        /* Delegated Ink Trails unavailable on this OS/driver; silently fall back */
      });

    const onPointerMove = (evt) => {
      if (!presenter || evt.pointerType !== 'pen' || evt.buttons === 0) return;
      try {
        const events = typeof evt.getCoalescedEvents === 'function' ? evt.getCoalescedEvents() : [evt];
        const last = events.length ? events[events.length - 1] : evt;
        const diameter = Math.max(2, Math.min(12, (evt.pressure || 0.45) * 7));
        presenter.updateInkTrailStartPoint(last, {
          color: 'rgba(17, 24, 39, 0.85)',
          diameter,
        });
      } catch (_) {
        /* ignore presenter transient errors */
      }
    };
    renderArea.addEventListener('pointermove', onPointerMove, { passive: true });
    state.inkCleanup = () => {
      disposed = true;
      presenter = null;
      renderArea.removeEventListener('pointermove', onPointerMove);
    };
  }

  function hexToColor4(hex, alpha = 1) {
    const { Color4 } = window.jsdraw;
    const base = Color4.fromHex(hex || '#1e293b');
    if (alpha >= 0.999) return base;
    return Color4.ofRGBA(base.r, base.g, base.b, alpha);
  }

  function resolveStrokeFactory(shape, pressure) {
    const jd = window.jsdraw;
    if (!jd) return null;
    if (shape === 'line') return jd.makeLineBuilder;
    if (shape === 'arrow') return jd.makeArrowBuilder;
    if (shape === 'rect') return jd.makeOutlinedRectangleBuilder;
    if (shape === 'circle') return jd.makeOutlinedCircleBuilder;
    return pressure ? jd.makePressureSensitiveFreehandLineBuilder : jd.makeFreehandLineBuilder;
  }

  function applyPenConfig(index) {
    const tool = state.tools.pens[index];
    const cfg = state.penConfigs[index];
    if (!tool || !cfg || !window.jsdraw) return;
    if (typeof tool.setColor === 'function') tool.setColor(hexToColor4(cfg.color, cfg.alpha));
    if (typeof tool.setThickness === 'function') tool.setThickness(cfg.thickness);
    if (typeof tool.setPressureSensitivityEnabled === 'function') tool.setPressureSensitivityEnabled(Boolean(cfg.pressure));
    if (typeof tool.setHasStabilization === 'function') tool.setHasStabilization(Boolean(cfg.stabilization));
    if (typeof tool.setStrokeAutocorrectEnabled === 'function') tool.setStrokeAutocorrectEnabled(Boolean(cfg.autocorrect));
    const factory = resolveStrokeFactory(cfg.shape, cfg.pressure);
    if (factory && typeof tool.setStrokeFactory === 'function') tool.setStrokeFactory(factory);
    const dot = els.toolDock && els.toolDock.querySelector(`[data-dot="pen-${index}"]`);
    if (dot) dot.style.backgroundColor = cfg.color;
  }

  function applyEraserConfig() {
    const tool = state.tools.eraser;
    if (!tool) return;
    if (typeof tool.setThickness === 'function') tool.setThickness(state.eraserConfig.thickness);
    const modeVal = typeof tool.getModeValue === 'function' ? tool.getModeValue() : null;
    if (modeVal && typeof modeVal.set === 'function') {
      modeVal.set(state.eraserConfig.mode);
    }
  }

  function applySelectConfig() {
    const tool = state.tools.select;
    if (!tool || !tool.modeValue || typeof tool.modeValue.set !== 'function') return;
    tool.modeValue.set(state.selectConfig.mode);
  }

  function applyTextConfig() {
    const tool = state.tools.text;
    if (!tool || !window.jsdraw) return;
    if (typeof tool.setColor === 'function') tool.setColor(hexToColor4(state.textConfig.color, 1));
    if (typeof tool.setFontSize === 'function') tool.setFontSize(state.textConfig.size);
  }

  function syncUndoRedoButtons() {
    const hist = state.editor && state.editor.history;
    if (els.undoBtn) els.undoBtn.disabled = !(hist && hist.undoStackSize > 0);
    if (els.redoBtn) els.redoBtn.disabled = !(hist && hist.redoStackSize > 0);
  }

  function closeToolPopover() {
    state.openPopoverTool = null;
    if (els.toolPopover) els.toolPopover.hidden = true;
    if (els.canvasStage) els.canvasStage.classList.remove('has-popover');
  }

  function renderSwatchRow(container, swatches, activeHex, onPick) {
    if (!container) return;
    container.innerHTML = '';
    const normActive = String(activeHex || '').toLowerCase();
    let matchedPreset = false;
    swatches.forEach((sw) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      const isActive = sw.hex.toLowerCase() === normActive;
      if (isActive) matchedPreset = true;
      btn.className = `wb-swatch${isActive ? ' is-active' : ''}`;
      btn.style.backgroundColor = sw.hex;
      btn.setAttribute('data-tip', sw.name);
      btn.setAttribute('aria-label', sw.name);
      btn.addEventListener('click', () => onPick(sw.hex));
      container.appendChild(btn);
    });
    const wrap = document.createElement('label');
    wrap.className = `wb-swatch-custom${!matchedPreset ? ' is-active' : ''}`;
    wrap.setAttribute('data-tip', '自定义颜色');
    const picker = document.createElement('input');
    picker.type = 'color';
    picker.value = /^#[0-9a-f]{6}$/i.test(activeHex || '') ? activeHex : '#1e293b';
    picker.setAttribute('aria-label', '自定义颜色');
    picker.addEventListener('input', () => onPick(picker.value));
    wrap.appendChild(picker);
    container.appendChild(wrap);
  }

  function syncPopoverContents(toolKey) {
    const panes = [els.popPen, els.popEraser, els.popSelect, els.popText];
    panes.forEach((p) => { if (p) p.hidden = true; });

    if (toolKey.startsWith('pen-')) {
      const idx = Number(toolKey.slice(4));
      const cfg = state.penConfigs[idx];
      if (!cfg || !els.popPen) return;
      els.popPen.hidden = false;
      const swatches = idx === 2 ? HIGHLIGHT_SWATCHES : INK_SWATCHES;
      renderSwatchRow(els.popColors, swatches, cfg.color, (hex) => {
        cfg.color = hex;
        applyPenConfig(idx);
        syncPopoverContents(toolKey);
      });
      els.popSizeSlider.max = String(cfg.max || 24);
      els.popSizeSlider.value = String(cfg.thickness);
      els.popSizeValue.textContent = `${cfg.thickness}px`;
      const dotPx = Math.max(3, Math.min(16, cfg.thickness * (idx === 2 ? 0.38 : 1.3)));
      els.popSizeDot.style.width = `${dotPx}px`;
      els.popSizeDot.style.height = `${dotPx}px`;
      els.popSizeDot.style.backgroundColor = cfg.color;
      els.popSizeDot.style.opacity = String(cfg.alpha < 1 ? 0.6 : 1);

      els.popPen.querySelectorAll('[data-size-preset]').forEach((btn) => {
        const val = cfg.presets[btn.dataset.sizePreset];
        btn.classList.toggle('is-active', Math.abs(cfg.thickness - val) < 0.25);
      });
      els.popShapes.querySelectorAll('button[data-shape]').forEach((btn) => {
        btn.classList.toggle('is-active', btn.dataset.shape === cfg.shape);
      });
      els.popStabBtn.setAttribute('aria-pressed', String(Boolean(cfg.stabilization)));
      els.popAutoShapeBtn.setAttribute('aria-pressed', String(Boolean(cfg.autocorrect)));
      els.popPressureBtn.setAttribute('aria-pressed', String(Boolean(cfg.pressure)));
    } else if (toolKey === 'eraser' && els.popEraser) {
      els.popEraser.hidden = false;
      els.popEraserMode.querySelectorAll('button[data-eraser-mode]').forEach((btn) => {
        btn.classList.toggle('is-active', btn.dataset.eraserMode === state.eraserConfig.mode);
      });
      els.popEraserSlider.value = String(state.eraserConfig.thickness);
      els.popEraserValue.textContent = `${state.eraserConfig.thickness}px`;
    } else if (toolKey === 'select' && els.popSelect) {
      els.popSelect.hidden = false;
      els.popSelectMode.querySelectorAll('button[data-select-mode]').forEach((btn) => {
        btn.classList.toggle('is-active', btn.dataset.selectMode === state.selectConfig.mode);
      });
    } else if (toolKey === 'text' && els.popText) {
      els.popText.hidden = false;
      renderSwatchRow(els.popTextColors, INK_SWATCHES, state.textConfig.color, (hex) => {
        state.textConfig.color = hex;
        applyTextConfig();
        syncPopoverContents(toolKey);
      });
      els.popTextSizes.querySelectorAll('button[data-text-size]').forEach((btn) => {
        btn.classList.toggle('is-active', Number(btn.dataset.textSize) === state.textConfig.size);
      });
    }
  }

  function openToolPopover(toolKey, anchorBtn) {
    if (!els.toolPopover || !els.canvasStage) return;
    if (!['pen-0', 'pen-1', 'pen-2', 'eraser', 'select', 'text'].includes(toolKey)) {
      closeToolPopover();
      return;
    }
    state.openPopoverTool = toolKey;
    syncPopoverContents(toolKey);
    els.toolPopover.hidden = false;
    els.canvasStage.classList.add('has-popover');

    // 紧贴点击图标的正下方对齐，且不超出画布左右边界
    const stageRect = els.canvasStage.getBoundingClientRect();
    const btnRect = anchorBtn ? anchorBtn.getBoundingClientRect() : null;
    const popW = els.toolPopover.offsetWidth || 244;
    let left = btnRect
      ? (btnRect.left - stageRect.left) + (btnRect.width / 2) - (popW / 2)
      : (stageRect.width - popW) / 2;
    left = Math.max(12, Math.min(stageRect.width - popW - 12, left));
    els.toolPopover.style.left = `${Math.round(left)}px`;
  }

  function selectTool(toolKey, { togglePopover = false, anchorBtn = null } = {}) {
    const wasActive = state.activeTool === toolKey;
    state.activeTool = toolKey;
    if (els.toolDock) {
      els.toolDock.querySelectorAll('button[data-tool]').forEach((btn) => {
        const active = btn.dataset.tool === toolKey;
        btn.classList.toggle('is-active', active);
        btn.setAttribute('aria-pressed', String(active));
      });
    }

    let target = null;
    if (toolKey.startsWith('pen-')) target = state.tools.pens[Number(toolKey.slice(4))];
    else if (toolKey === 'eraser') target = state.tools.eraser;
    else if (toolKey === 'select') target = state.tools.select;
    else if (toolKey === 'text') target = state.tools.text;
    else if (toolKey === 'pan') target = state.tools.pan;

    if (target && typeof target.setEnabled === 'function') {
      target.setEnabled(true);
    }

    if (togglePopover && wasActive) {
      if (state.openPopoverTool === toolKey) closeToolPopover();
      else openToolPopover(toolKey, anchorBtn);
    } else if (!togglePopover) {
      closeToolPopover();
    } else {
      closeToolPopover();
    }
  }

  function clearCurrentCanvas() {
    if (!state.editor || !window.jsdraw || !window.jsdraw.Erase) return;
    const elements = typeof state.editor.image?.getAllElements === 'function'
      ? state.editor.image.getAllElements()
      : [];
    if (!elements.length) {
      showToast('当前画布已经是空白的', 'info', 1800);
      closeToolPopover();
      return;
    }
    state.editor.dispatch(new window.jsdraw.Erase(elements));
    closeToolPopover();
    showToast('已清空当前页（按 Ctrl+Z 可撤销）', 'info', 2400);
  }

  function mountEditor() {
    if (!window.jsdraw || !window.jsdraw.Editor) {
      showToast('未能加载 js-draw 白板引擎，请刷新重试', 'error', 5000);
      return null;
    }
    if (state.editor) {
      if (typeof state.inkCleanup === 'function') {
        state.inkCleanup();
        state.inkCleanup = null;
      }
      try {
        state.editor.remove();
      } catch (_) {
        /* ignore cleanup errors */
      }
      state.editor = null;
    }
    els.canvasHost.innerHTML = '';

    const {
      Editor,
      EditorEventType,
      PenTool,
      EraserTool,
      SelectionTool,
      TextTool,
      PanZoomTool,
      Erase,
      getLocalizationTable,
    } = window.jsdraw;
    const editor = new Editor(els.canvasHost, {
      localization: getLocalizationTable(['zh', 'zh-CN']),
      wheelEventsEnabled: true,
      minZoom: 0.15,
      maxZoom: 8,
      appInfo: {
        name: '题有据 · 内置白板',
        description: '离线数学手写白板（基于 MIT 开源引擎 js-draw）',
      },
    });
    // 使用题有据定制悬浮工具台，不再挂载 js-draw 默认工具栏与移动弹窗

    const pens = editor.toolController.getMatchingTools(PenTool);
    const eraser = editor.toolController.getMatchingTools(EraserTool)[0] || null;
    const select = editor.toolController.getMatchingTools(SelectionTool)[0] || null;
    const text = editor.toolController.getMatchingTools(TextTool)[0] || null;
    const panTools = editor.toolController.getMatchingTools(PanZoomTool);
    const primaryPan = panTools.find((t) => editor.toolController.getPrimaryTools().includes(t)) || panTools[1] || null;

    state.tools = { pens, eraser, select, text, pan: primaryPan };
    for (let i = 0; i < Math.min(3, pens.length); i += 1) {
      applyPenConfig(i);
    }
    applyEraserConfig();
    applySelectConfig();
    applyTextConfig();

    editor.notifier.on(EditorEventType.ViewportChanged, () => {
      repositionSpatialPins();
    });

    editor.notifier.on(EditorEventType.UndoRedoStackUpdated, () => {
      syncUndoRedoButtons();
    });

    editor.notifier.on(EditorEventType.CommandDone, (evt) => {
      syncUndoRedoButtons();
      if (state.suppressCommandEvents) return;
      state.dirty = true;
      setSaveBadge('未保存…', 'dirty');
      const cmd = evt && evt.command;
      const isErase = Boolean(Erase && cmd instanceof Erase);
      if (state.monitor) {
        if (isErase) state.monitor.recordErase();
        else state.monitor.recordStroke();
      }
      updateRhythmUI();
      scheduleAutoSave();
    });

    editor.notifier.on(EditorEventType.CommandUndone, () => {
      syncUndoRedoButtons();
      if (state.suppressCommandEvents) return;
      state.dirty = true;
      setSaveBadge('未保存…', 'dirty');
      if (state.monitor) state.monitor.recordUndo();
      updateRhythmUI();
      scheduleAutoSave();
    });

    state.editor = editor;
    selectTool(state.activeTool || 'pen-0');
    applyPalmRejection(state.palmReject);
    attachWebViewInkBoost(editor);
    syncUndoRedoButtons();
    return editor;
  }

  function downscaleDataUrl(dataUrl, maxEdge = 720) {
    if (!dataUrl) return Promise.resolve('');
    return new Promise((resolve) => {
      const img = new Image();
      img.onload = () => {
        try {
          const w = Math.max(1, img.naturalWidth || img.width);
          const h = Math.max(1, img.naturalHeight || img.height);
          const longest = Math.max(w, h);
          const ratio = longest > maxEdge ? maxEdge / longest : 1;
          const canvas = document.createElement('canvas');
          canvas.width = Math.max(1, Math.round(w * ratio));
          canvas.height = Math.max(1, Math.round(h * ratio));
          const ctx = canvas.getContext('2d');
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
          resolve(canvas.toDataURL('image/png'));
        } catch (_) {
          resolve(dataUrl);
        }
      };
      img.onerror = () => resolve(dataUrl);
      img.src = dataUrl;
    });
  }

  async function captureViewportSnapshotForCompanion() {
    if (!state.editor) return { dataUrl: '', viewport: null, screenW: 0, screenH: 0 };
    const vp = state.editor.viewport;
    const screenSize = vp && typeof vp.getScreenRectSize === 'function' ? vp.getScreenRectSize() : null;
    const screenW = Math.max(1, Math.round(screenSize?.x || els.canvasHost.clientWidth || 1000));
    const screenH = Math.max(1, Math.round(screenSize?.y || els.canvasHost.clientHeight || 600));
    const clonedVp = vp && typeof vp.getTemporaryClone === 'function' ? vp.getTemporaryClone() : null;

    const canvases = Array.from(els.canvasHost.querySelectorAll('.imageEditorRenderArea canvas'));
    if (canvases.length > 0) {
      try {
        const maxEdge = 1280;
        const scale = Math.min(1, maxEdge / Math.max(screenW, screenH));
        const out = document.createElement('canvas');
        out.width = Math.max(1, Math.round(screenW * scale));
        out.height = Math.max(1, Math.round(screenH * scale));
        const ctx = out.getContext('2d');
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, out.width, out.height);
        canvases.forEach((c) => {
          if (c.width > 0 && c.height > 0) {
            ctx.drawImage(c, 0, 0, out.width, out.height);
          }
        });
        return { dataUrl: out.toDataURL('image/png'), viewport: clonedVp, screenW, screenH };
      } catch (_) {
        /* fallback to js-draw export */
      }
    }
    const fallbackUrl = await exportCompositedPngDataUrl();
    return { dataUrl: fallbackUrl, viewport: clonedVp, screenW, screenH };
  }

  function clearSpatialPins() {
    state.spatialPins = [];
    if (els.pinLayer) els.pinLayer.innerHTML = '';
  }

  function positionPinElement(pin, el) {
    if (!el || !els.canvasStage) return;
    const stageW = els.canvasStage.clientWidth || 1000;
    const stageH = els.canvasStage.clientHeight || 600;
    let sx = (pin.normX / 1000) * stageW;
    let sy = (pin.normY / 1000) * stageH;
    if (
      state.editor &&
      state.editor.viewport &&
      window.jsdraw &&
      window.jsdraw.Vec2 &&
      Number.isFinite(pin.canvasX) &&
      Number.isFinite(pin.canvasY)
    ) {
      const pt = state.editor.viewport.canvasToScreen(window.jsdraw.Vec2.of(pin.canvasX, pin.canvasY));
      if (pt && Number.isFinite(pt.x) && Number.isFinite(pt.y)) {
        sx = pt.x;
        sy = pt.y;
      }
    }
    const offscreen = sx < -24 || sy < -24 || sx > stageW + 24 || sy > stageH + 24;
    el.hidden = offscreen;
    if (offscreen) return;
    el.style.left = `${Math.round(sx)}px`;
    el.style.top = `${Math.round(sy)}px`;
    el.classList.toggle('is-flip-top', sy > stageH - 140);
    el.classList.toggle('is-align-left', sx < 130);
    el.classList.toggle('is-align-right', sx > stageW - 130);
  }

  function repositionSpatialPins() {
    if (!els.pinLayer) return;
    state.spatialPins.forEach((pin) => {
      const el = els.pinLayer.querySelector(`[data-pin-id="${pin.id}"]`);
      if (el) positionPinElement(pin, el);
    });
  }

  function renderSpatialPins() {
    if (!els.pinLayer) return;
    els.pinLayer.innerHTML = '';
    state.spatialPins.forEach((pin) => {
      const wrap = document.createElement('div');
      wrap.className = `wb-spot-pin${pin.open ? ' is-open' : ''}`;
      wrap.dataset.pinId = pin.id;

      const dot = document.createElement('button');
      dot.type = 'button';
      dot.className = 'wb-spot-pin-dot';
      dot.setAttribute('aria-label', `伴学画布提示：${pin.note}`);
      dot.addEventListener('click', (evt) => {
        evt.stopPropagation();
        pin.open = !pin.open;
        wrap.classList.toggle('is-open', pin.open);
      });

      const bubble = document.createElement('div');
      bubble.className = 'wb-spot-pin-bubble';
      bubble.addEventListener('click', (evt) => evt.stopPropagation());
      bubble.addEventListener('pointerdown', (evt) => evt.stopPropagation());

      const noteEl = document.createElement('div');
      noteEl.className = 'wb-spot-pin-note';
      renderMathText(noteEl, pin.note);

      const foot = document.createElement('div');
      foot.className = 'wb-spot-pin-foot';
      const tag = document.createElement('span');
      tag.className = 'wb-spot-pin-tag';
      tag.textContent = '伴学标注';

      const actions = document.createElement('div');
      actions.className = 'wb-spot-pin-actions';
      if (pin.tipId) {
        const detailBtn = document.createElement('button');
        detailBtn.type = 'button';
        detailBtn.className = 'wb-spot-pin-btn is-primary';
        detailBtn.textContent = '看详解';
        detailBtn.addEventListener('click', () => {
          toggleCompanionPanel(true);
          const match = state.companionTips.find((t) => t.id === pin.tipId);
          if (match) {
            match.collapsed = false;
            match.dismissed = false;
            renderCompanionFeed();
          }
        });
        actions.appendChild(detailBtn);
      }
      const closeBtn = document.createElement('button');
      closeBtn.type = 'button';
      closeBtn.className = 'wb-spot-pin-btn';
      closeBtn.textContent = '知道了';
      closeBtn.addEventListener('click', () => {
        state.spatialPins = state.spatialPins.filter((item) => item.id !== pin.id);
        renderSpatialPins();
      });
      actions.appendChild(closeBtn);
      foot.append(tag, actions);
      bubble.append(noteEl, foot);
      wrap.append(dot, bubble);
      els.pinLayer.appendChild(wrap);
      positionPinElement(pin, wrap);
    });
  }

  function addSpatialPin(pinData, captureInfo, tipId = '') {
    if (!pinData || !pinData.note) return;
    const normX = Math.max(24, Math.min(976, Number(pinData.x) || 500));
    const normY = Math.max(24, Math.min(976, Number(pinData.y) || 350));
    let canvasX = NaN;
    let canvasY = NaN;
    if (captureInfo && captureInfo.viewport && window.jsdraw && window.jsdraw.Vec2) {
      const sx = (normX / 1000) * captureInfo.screenW;
      const sy = (normY / 1000) * captureInfo.screenH;
      const worldPt = captureInfo.viewport.screenToCanvas(window.jsdraw.Vec2.of(sx, sy));
      if (worldPt && Number.isFinite(worldPt.x) && Number.isFinite(worldPt.y)) {
        canvasX = worldPt.x;
        canvasY = worldPt.y;
      }
    }
    const nextPin = {
      id: `pin-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      normX,
      normY,
      canvasX,
      canvasY,
      note: String(pinData.note).trim(),
      tipId,
      open: false,
    };
    state.spatialPins.push(nextPin);
    if (state.spatialPins.length > 3) {
      state.spatialPins = state.spatialPins.slice(-3);
    }
    renderSpatialPins();
  }

  async function exportCompositedPngDataUrl() {
    if (!state.editor) return '';
    const raw = state.editor.toDataURL('image/png');
    if (!raw) return '';
    return await new Promise((resolve) => {
      const img = new Image();
      img.onload = () => {
        try {
          const canvas = document.createElement('canvas');
          canvas.width = Math.max(1, img.naturalWidth || img.width);
          canvas.height = Math.max(1, img.naturalHeight || img.height);
          const ctx = canvas.getContext('2d');
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          ctx.drawImage(img, 0, 0);
          resolve(canvas.toDataURL('image/png'));
        } catch (_) {
          resolve(raw);
        }
      };
      img.onerror = () => resolve(raw);
      img.src = raw;
    });
  }

  function exportSvgText() {
    if (!state.editor) return '';
    const svgEl = state.editor.toSVG({ minDimension: 600 });
    return svgEl ? svgEl.outerHTML : '';
  }

  async function insertImageUrlOntoCanvas(url, label = '插入题目配图') {
    if (!state.editor || !window.jsdraw) return;
    try {
      const img = await new Promise((resolve, reject) => {
        const el = new Image();
        el.crossOrigin = 'anonymous';
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error('图片加载失败'));
        el.src = url;
      });
      const comp = await window.jsdraw.ImageComponent.fromImage(img, window.jsdraw.Mat33.identity);
      await state.editor.addAndCenterComponents([comp], true, label);
      showToast('已贴入白板，可用套索拖动或直接在图上作辅助线', 'success');
    } catch (err) {
      showToast(err.message || '图片贴入白板失败', 'error');
    }
  }

  async function stampQuestionTextOntoCanvas() {
    const q = state.board && state.board.question;
    if (!q || !state.editor) return;
    const content = q.content || {};
    const stem = String(content.stem || '').trim();
    const options = content.options && typeof content.options === 'object' ? content.options : {};
    const lines = [];
    const header = [q.number ? `第 ${q.number} 题` : '题目', q.question_type_label || '', q.source_filename || '']
      .filter(Boolean)
      .join(' · ');
    lines.push(header);
    if (stem) lines.push(stem);
    Object.keys(options).forEach((key) => {
      const val = String(options[key] || '').trim();
      if (val) lines.push(`${key}. ${val}`);
    });

    const width = 920;
    const padX = 28;
    const padY = 24;
    const lineHeight = 30;
    const measureCanvas = document.createElement('canvas');
    const mctx = measureCanvas.getContext('2d');
    mctx.font = '18px "Microsoft YaHei UI", "Noto Sans SC", sans-serif';

    const wrapped = [];
    lines.forEach((rawLine, idx) => {
      const font = idx === 0
        ? 'bold 16px "Microsoft YaHei UI", "Noto Sans SC", sans-serif'
        : '18px "Microsoft YaHei UI", "Noto Sans SC", sans-serif';
      mctx.font = font;
      rawLine.split('\n').forEach((segment) => {
        let cur = '';
        for (const ch of segment) {
          if (mctx.measureText(cur + ch).width > width - padX * 2) {
            wrapped.push({ text: cur, header: idx === 0 });
            cur = ch;
          } else {
            cur += ch;
          }
        }
        wrapped.push({ text: cur, header: idx === 0 });
      });
    });

    const height = Math.max(120, padY * 2 + wrapped.length * lineHeight + 12);
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, width, height);
    ctx.strokeStyle = '#cbd6d1';
    ctx.lineWidth = 2;
    ctx.strokeRect(1, 1, width - 2, height - 2);
    ctx.fillStyle = '#0f9668';
    ctx.fillRect(0, 0, 6, height);

    let y = padY + 18;
    wrapped.forEach((row) => {
      ctx.font = row.header
        ? 'bold 15px "Microsoft YaHei UI", "Noto Sans SC", sans-serif'
        : '18px "Microsoft YaHei UI", "Noto Sans SC", sans-serif';
      ctx.fillStyle = row.header ? '#047857' : '#111827';
      ctx.fillText(row.text, padX, y);
      y += lineHeight;
    });

    await insertImageUrlOntoCanvas(canvas.toDataURL('image/png'), '贴入题干卡片');
  }

  // ------------------------- 保存与载入 -------------------------

  function scheduleAutoSave() {
    clearTimeout(state.saveTimer);
    state.saveTimer = setTimeout(() => {
      void saveCurrentBoard({ silent: true });
    }, 1800);
  }

  async function saveCurrentBoard({ silent = false } = {}) {
    if (!state.board || !state.editor) return false;
    if (state.saving) return false;
    clearTimeout(state.saveTimer);
    state.saving = true;
    setSaveBadge('正在保存…', 'dirty');
    try {
      const svg = exportSvgText();
      const previewDataUrl = await exportCompositedPngDataUrl();
      const strokeCount = state.monitor ? state.monitor.telemetry().stroke_count : (state.board.stroke_count || 0);
      const data = await apiJson(`/api/whiteboards/${encodeURIComponent(state.board.id)}`, {
        method: 'PUT',
        body: JSON.stringify({
          svg,
          preview_data_url: previewDataUrl,
          paper_style: state.paperStyle,
          stroke_count: strokeCount,
        }),
      });
      state.board = { ...state.board, ...data.board };
      state.dirty = false;
      setSaveBadge('已自动保存', 'clean');
      if (!silent) showToast('白板已保存', 'success');
      return true;
    } catch (err) {
      setSaveBadge('保存失败', 'error');
      if (!silent) showToast(err.message || '保存白板失败', 'error');
      return false;
    } finally {
      state.saving = false;
    }
  }

  function setQuestionPopoverOpen(open) {
    const hasQuestion = Boolean(state.board && state.board.question);
    const show = hasQuestion && Boolean(open);
    if (els.questionBar) {
      els.questionBar.hidden = !show;
      els.questionBar.classList.toggle('is-collapsed', !show);
    }
    if (els.questionToggleBtn) {
      els.questionToggleBtn.setAttribute('aria-expanded', String(show));
    }
    if (els.questionCaret) {
      els.questionCaret.hidden = !hasQuestion;
    }
  }

  function renderQuestionHeader(question) {
    if (!question) {
      setQuestionPopoverOpen(false);
      els.saveSolutionImgBtn.disabled = true;
      els.headerTitle.textContent = (state.board && state.board.title) || '白板';
      return;
    }
    els.saveSolutionImgBtn.disabled = false;
    const numText = question.number ? `第 ${question.number} 题` : (question.display_name || '题目');
    els.headerTitle.textContent = numText;
    els.questionNumberChip.textContent = numText;
    const rawType = String(question.question_type || '').toLowerCase();
    const typeLabel = String(question.question_type_label || '').trim();
    const showType = Boolean(typeLabel) && rawType !== 'other' && rawType !== 'unknown' && typeLabel.toLowerCase() !== 'other';
    els.questionTypeChip.hidden = !showType;
    els.questionTypeChip.textContent = showType ? typeLabel : '';
    els.questionSource.textContent = question.source_filename || question.origin || '';
    els.questionSource.title = els.questionSource.textContent;
    // 默认收起浮卡，留出最大书写空白；点击左上角题号随时展开或贴入画布
    setQuestionPopoverOpen(false);

    const content = question.content || {};
    renderMathText(els.stemContent, content.stem || '（本题为原图题或暂无文字题干，可点击下方原图贴入画布）');

    const opts = content.options && typeof content.options === 'object' ? content.options : {};
    const optKeys = Object.keys(opts).filter((k) => String(opts[k] || '').trim());
    els.optionsGrid.innerHTML = '';
    optKeys.forEach((key) => {
      const row = document.createElement('div');
      row.className = 'wb-option-item';
      const kSpan = document.createElement('span');
      kSpan.className = 'wb-option-key';
      kSpan.textContent = `${key}.`;
      const vSpan = document.createElement('span');
      renderMathText(vSpan, opts[key]);
      row.append(kSpan, vSpan);
      els.optionsGrid.appendChild(row);
    });

    els.figuresStrip.innerHTML = '';
    const figures = Array.isArray(content.figures) ? content.figures : [];
    const sourceImages = Array.isArray(content.question_images) ? content.question_images : [];
    const allMedia = [];
    figures.forEach((fig, idx) => {
      const url = typeof fig === 'string' ? fig : (fig && (fig.url || (fig.name ? `/api/library/${question.id}/figures/${encodeURIComponent(fig.name)}` : '')));
      if (url) allMedia.push({ url, label: `贴入配图 ${idx + 1}` });
    });
    sourceImages.forEach((img, idx) => {
      const url = typeof img === 'string' ? img : (img && (img.url || (img.name ? `/api/library/${question.id}/question-images/${encodeURIComponent(img.name)}` : '')));
      if (url) allMedia.push({ url, label: `贴入原图 ${idx + 1}` });
    });

    allMedia.forEach((item) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'wb-figure-chip';
      btn.title = '点击贴入白板，可直接在图上画辅助线';
      btn.innerHTML = `<img src="${escapeHtml(item.url)}" alt="${escapeHtml(item.label)}"><span>+ ${escapeHtml(item.label)}</span>`;
      btn.addEventListener('click', () => {
        void insertImageUrlOntoCanvas(item.url, item.label);
      });
      els.figuresStrip.appendChild(btn);
    });
  }

  function renderBoardSelector() {
    const sel = els.boardSelect;
    sel.innerHTML = '';
    const list = state.siblings.length ? state.siblings : (state.board ? [state.board] : []);
    list.forEach((item) => {
      const opt = document.createElement('option');
      opt.value = item.id;
      opt.textContent = item.title || '白板草稿';
      if (state.board && item.id === state.board.id) opt.selected = true;
      sel.appendChild(opt);
    });
  }

  function updateQuestionNavUI() {
    const total = state.questionQueue.length;
    if (total <= 1) {
      els.questionNav.hidden = true;
      return;
    }
    els.questionNav.hidden = false;
    els.questionCounter.textContent = `${state.questionIndex + 1}/${total}`;
    els.prevQuestionBtn.disabled = state.questionIndex <= 0;
    els.nextQuestionBtn.disabled = state.questionIndex >= total - 1;
  }

  async function loadBoardById(boardId) {
    if (state.dirty) await saveCurrentBoard({ silent: true });
    setSaveBadge('正在载入…');
    const data = await apiJson(`/api/whiteboards/${encodeURIComponent(boardId)}`);
    await hydrateBoard(data.board);
  }

  async function openOrCreateForQuestion(publicationId, { forceNew = false } = {}) {
    if (state.dirty) await saveCurrentBoard({ silent: true });
    setSaveBadge('正在打开…');
    const data = await apiJson('/api/whiteboards', {
      method: 'POST',
      body: JSON.stringify({
        publication_id: publicationId || null,
        ensure_latest: !forceNew,
        paper_style: readPref(STORAGE_KEYS.paperStyle, 'grid'),
      }),
    });
    await hydrateBoard(data.board);
  }

  async function hydrateBoard(boardData) {
    state.board = boardData;
    state.siblings = Array.isArray(boardData.siblings) ? boardData.siblings : [boardData];
    state.dirty = false;
    state.solutionRevealed = false;
    state.lastCheckedSnapshot = '';
    state.quietNodText = '';
    state.quietNodUntil = 0;
    clearSpatialPins();
    state.companionTips = Array.isArray(boardData.companion_state?.tips)
      ? boardData.companion_state.tips.map((tip) => ({ ...tip, collapsed: false }))
      : [];

    const editor = mountEditor();
    if (!editor) return;

    state.suppressCommandEvents = true;
    try {
      applyPaperStyle(boardData.paper_style || 'grid', { persist: false, applyToEditor: true });
      if (boardData.svg && boardData.svg.trim()) {
        if (window.jsdraw && window.jsdraw.SVGLoader && typeof window.jsdraw.SVGLoader.fromString === 'function') {
          const loader = window.jsdraw.SVGLoader.fromString(boardData.svg, {
            sanitize: true,
            loadMethod: 'domparser',
          });
          await editor.loadFrom(loader);
        } else {
          await editor.loadFromSVG(boardData.svg, true);
        }
      }
    } catch (err) {
      showToast(`载入旧笔迹时遇到格式异常：${err.message || ''}`, 'error');
    } finally {
      state.suppressCommandEvents = false;
    }

    if (state.monitor) {
      state.monitor.reset(Date.now(), Number(boardData.stroke_count || 0));
    }

    renderQuestionHeader(boardData.question || null);
    renderBoardSelector();
    updateQuestionNavUI();
    renderCompanionFeed();
    updateRhythmUI();
    setProgressPercent(Number(boardData.companion_state?.last_progress || 0));
    setSaveBadge('已就绪', 'clean');

    // 更新浏览器地址栏，刷新不丢当前白板
    try {
      const url = new URL(window.location.href);
      url.searchParams.set('board', boardData.id);
      window.history.replaceState({}, '', url.toString());
    } catch (_) {
      /* ignore history update errors */
    }
  }

  // ------------------------- 右侧伴学 Agent 逻辑 -------------------------

  function setCompanionMode(mode) {
    const normalized = state.monitor ? state.monitor.setMode(mode) : 'manual';
    writePref(STORAGE_KEYS.companionMode, normalized);
    els.companionModeSeg.querySelectorAll('button[data-mode]').forEach((btn) => {
      btn.classList.toggle('is-active', btn.dataset.mode === normalized);
    });
    updateRhythmUI();
    if (normalized === 'restrained') {
      if (!state.companionApi.api_ready) {
        showToast('已开启本地观察；请先配置推理引擎以启用自主伴学', 'info', 3400);
      } else {
        showToast('已开启自主伴学：由大模型自己判断何时静默、点头、落锚点与回看', 'success', 3200);
      }
    }
  }

  function setProgressPercent(percent) {
    const clamped = Math.max(0, Math.min(100, Number(percent) || 0));
    if (els.progressFill) els.progressFill.style.width = `${clamped}%`;
  }

  function setCompanionDots(stateClass) {
    [els.companionDot, els.topCompanionDot].forEach((dot) => {
      if (!dot) return;
      dot.className = `wb-status-dot ${stateClass}`;
    });
  }

  function updateRhythmUI() {
    if (!state.monitor) return;
    const now = Date.now();
    const info = state.monitor.describePhase(now);
    const sched = typeof state.monitor.scheduleInfo === 'function' ? state.monitor.scheduleInfo(now) : null;
    const nodActive = Boolean(state.quietNodText && state.quietNodUntil > now);
    if (els.rhythmPhase) {
      if (state.companionBusy) {
        els.rhythmPhase.textContent = '正在安静看一眼画布…';
      } else if (nodActive) {
        els.rhythmPhase.textContent = `✓ ${state.quietNodText}`;
      } else {
        els.rhythmPhase.textContent = info.label;
      }
      if (state.monitor.getMode() === 'restrained' && info.budget) {
        const nextHint = sched && sched.hasSchedule && sched.secondsUntilNext !== null
          ? `约 ${sched.secondsUntilNext}s 后回看`
          : '等待有新笔迹后自主观察';
        els.rhythmPhase.setAttribute(
          'data-tip',
          `自主伴学 · ${nextHint} · 本页剩余 ${info.budget.remaining}/${info.budget.limit} 次`,
        );
      } else {
        els.rhythmPhase.setAttribute('data-tip', '手动模式 · 随时点下方按钮看进度');
      }
    }
    if (els.strokeMetric) els.strokeMetric.textContent = `${info.telemetry.stroke_count} 笔`;
    if (els.timerMetric) els.timerMetric.textContent = window.WhiteboardCompanion.formatDuration(info.telemetry.elapsed_seconds);

    if (els.snoozeBtn) {
      const snoozed = info.code === 'snoozed';
      els.snoozeBtn.classList.toggle('is-active', snoozed);
      const label = snoozed ? '免打扰中（点击恢复）' : '免打扰 5 分钟';
      els.snoozeBtn.setAttribute('data-tip', label);
      els.snoozeBtn.setAttribute('aria-label', label);
    }

    const hasUnreadCollapsed = state.companionTips.some((item) => item.collapsed && !item.dismissed);
    if (info.code === 'snoozed') {
      setCompanionDots('is-snoozed');
    } else if (state.companionBusy) {
      setCompanionDots('is-watching');
    } else if (nodActive) {
      setCompanionDots('is-nod');
    } else if (hasUnreadCollapsed || state.spatialPins.length > 0) {
      setCompanionDots('is-tip');
    } else {
      setCompanionDots('is-calm');
    }
  }

  async function refreshCompanionApiStatus() {
    try {
      const data = await apiJson('/api/whiteboards/companion/status');
      state.companionApi = data;
      if (els.enginePill) {
        if (data.api_ready) {
          const modelLabel = data.model || data.provider_label || '';
          els.enginePill.textContent = modelLabel;
          els.enginePill.title = `${data.source_label || '推理引擎'}（${data.provider_label || data.provider || ''} / ${modelLabel}）`;
          els.enginePill.hidden = !modelLabel;
        } else {
          els.enginePill.hidden = true;
        }
      }
      if (!data.api_ready || !data.vision_ready) {
        els.apiNotice.hidden = false;
        els.apiNoticeText.textContent = data.api_ready ? '当前模型不支持看图' : '未配推理引擎';
        els.apiNotice.title = data.reason || '请在「设置 → API 配置 → 推理引擎」中填写密钥并测试通过';
      } else {
        els.apiNotice.hidden = true;
      }
    } catch (_) {
      if (els.enginePill) els.enginePill.hidden = true;
      els.apiNotice.hidden = true;
    }
  }

  function renderCompanionFeed() {
    const feed = els.companionFeed;
    if (!feed) return;
    const visibleTips = state.companionTips.filter((t) => !t.dismissed);
    feed.innerHTML = '';

    if (visibleTips.length === 0 && !state.solutionRevealed) {
      const empty = document.createElement('div');
      empty.className = 'wb-calm-empty';
      empty.textContent = '写题时保持安静';
      feed.appendChild(empty);
      return;
    }

    visibleTips.forEach((tip) => {
      const card = document.createElement('article');
      const isCelebrate = tip.action === 'celebrate_wrap' || tip.status === 'completed';
      const statusCls = isCelebrate
        ? 'is-celebrate'
        : tip.status === 'minor_slip'
          ? 'is-minor_slip'
          : tip.urgency === 'nudge'
            ? 'is-nudge'
            : '';
      card.className = `wb-tip-card ${statusCls}${tip.collapsed ? ' is-collapsed' : ''}`;

      const head = document.createElement('div');
      head.className = 'wb-tip-head';

      const titleWrap = document.createElement('div');
      const headline = document.createElement('div');
      headline.className = 'wb-tip-headline';
      headline.textContent = tip.headline || '伴学小提示';

      const meta = document.createElement('div');
      meta.className = 'wb-tip-meta';
      const lv = Number(tip.hint_level || 1);
      const isAuto = String(tip.trigger || '').startsWith('auto_');
      const tagText = isCelebrate
        ? '完成收尾'
        : tip.action === 'spot_pin'
          ? '画布标注'
          : isAuto
            ? '自主伴学'
            : (LEVEL_BADGES[lv] || '伴学提示');
      meta.innerHTML = `<span class="wb-level-tag${statusCls && !isCelebrate ? ' is-gold' : ''}">${escapeHtml(
        tagText,
      )}</span><span>${escapeHtml(tip.detected_stage || '')}</span>`;
      titleWrap.append(headline, meta);
      head.appendChild(titleWrap);

      const body = document.createElement('div');
      body.className = 'wb-tip-body';
      if (tip.user_message) {
        const qLine = document.createElement('div');
        qLine.style.cssText = 'font-size:11.5px;color:#526068;margin-bottom:6px;';
        qLine.textContent = `你的提问：${tip.user_message}`;
        body.appendChild(qLine);
      }
      const sg = document.createElement('div');
      renderMathText(sg, tip.suggestion || '');
      body.appendChild(sg);

      const actions = document.createElement('div');
      actions.className = 'wb-tip-actions';
      if (tip.collapsed) {
        const expandBtn = document.createElement('button');
        expandBtn.type = 'button';
        expandBtn.className = 'wb-btn is-sm is-active';
        expandBtn.textContent = '展开建议';
        expandBtn.addEventListener('click', () => {
          tip.collapsed = false;
          renderCompanionFeed();
          updateRhythmUI();
        });

        const dismissBtn = document.createElement('button');
        dismissBtn.type = 'button';
        dismissBtn.className = 'wb-btn is-sm is-ghost';
        dismissBtn.textContent = '我自己再想想';
        dismissBtn.addEventListener('click', () => {
          tip.dismissed = true;
          if (state.monitor) state.monitor.snooze(5 * 60_000);
          renderCompanionFeed();
          updateRhythmUI();
        });
        actions.append(expandBtn, dismissBtn);
      } else if (isCelebrate) {
        if (state.board && state.board.publication_id) {
          const saveImgBtn = document.createElement('button');
          saveImgBtn.type = 'button';
          saveImgBtn.className = 'wb-btn is-sm is-active';
          saveImgBtn.textContent = '存为解析图';
          saveImgBtn.addEventListener('click', () => { void saveAsSolutionImage(); });
          actions.appendChild(saveImgBtn);
        }
        if (state.questionIndex < state.questionQueue.length - 1) {
          const nextBtn = document.createElement('button');
          nextBtn.type = 'button';
          nextBtn.className = 'wb-btn is-sm';
          nextBtn.textContent = '下一题 ›';
          nextBtn.addEventListener('click', () => {
            state.questionIndex += 1;
            void openOrCreateForQuestion(state.questionQueue[state.questionIndex]);
          });
          actions.appendChild(nextBtn);
        }
      } else if (lv < 4 && !tip.isLocalSystem) {
        const nextLv = Math.min(4, Number(tip.next_hint_level || lv + 1));
        const deeperBtn = document.createElement('button');
        deeperBtn.type = 'button';
        deeperBtn.className = 'wb-btn is-sm is-ghost';
        deeperBtn.textContent = `再进一层（${LEVEL_BADGES[nextLv]}）`;
        deeperBtn.addEventListener('click', () => {
          void requestCompanionCheck({ trigger: 'hint_step', hintLevel: nextLv });
        });
        actions.appendChild(deeperBtn);
      }

      card.append(head, body);
      if (actions.childElementCount > 0) card.appendChild(actions);
      feed.appendChild(card);
    });

    if (state.solutionRevealed) {
      renderReferenceSolutionCard(feed);
    }

    feed.scrollTop = feed.scrollHeight;
  }

  function renderReferenceSolutionCard(feed) {
    const q = state.board && state.board.question;
    const ref = q && q.reference_solution;
    const box = document.createElement('section');
    box.className = 'wb-ref-card';
    const title = document.createElement('div');
    title.className = 'wb-ref-title';
    title.innerHTML = `<span>${escapeHtml((ref && ref.source_label) || '参考解析')}</span>`;
    const hideBtn = document.createElement('button');
    hideBtn.type = 'button';
    hideBtn.className = 'wb-btn is-sm is-ghost';
    hideBtn.textContent = '收起';
    hideBtn.addEventListener('click', () => {
      state.solutionRevealed = false;
      renderCompanionFeed();
    });
    title.appendChild(hideBtn);
    box.appendChild(title);

    if (ref && (ref.answer || ref.analysis || (ref.figures && ref.figures.length))) {
      if (ref.answer) {
        const ans = document.createElement('div');
        ans.className = 'wb-ref-section';
        renderMathText(ans, `答案：${ref.answer}`);
        box.appendChild(ans);
      }
      if (ref.analysis) {
        const ana = document.createElement('div');
        ana.className = 'wb-ref-section';
        renderMathText(ana, ref.analysis);
        box.appendChild(ana);
      }
      if (Array.isArray(ref.figures) && ref.figures.length) {
        const figs = document.createElement('div');
        figs.className = 'wb-ref-figures';
        ref.figures.forEach((fig) => {
          if (fig && fig.url) {
            const img = document.createElement('img');
            img.src = fig.url;
            img.alt = '参考解析配图';
            figs.appendChild(img);
          }
        });
        box.appendChild(figs);
      }
    } else {
      const emptyRef = document.createElement('div');
      emptyRef.className = 'wb-ref-section';
      emptyRef.textContent = '这道题目前还没有保存参考解析。可以点击下方「Lv.3 验算」或直接向伴学助手提问。';
      box.appendChild(emptyRef);
    }
    feed.appendChild(box);
  }

  async function requestCompanionCheck({
    trigger = 'manual_check',
    hintLevel = 1,
    userMessage = '',
    blankPrompt = false,
  } = {}) {
    if (!state.board || state.companionBusy) return;
    const isAuto = trigger.startsWith('auto_');
    if (isAuto && !state.companionApi.api_ready) return;

    state.companionBusy = true;
    if (state.monitor) state.monitor.setInFlight(true);
    if (!isAuto && state.monitor && typeof state.monitor.extendBudget === 'function') {
      const b = state.monitor.budgetInfo ? state.monitor.budgetInfo() : null;
      if (b && b.exhausted) state.monitor.extendBudget(5);
    }
    updateRhythmUI();

    try {
      const captureInfo = await captureViewportSnapshotForCompanion();
      const snapshot = captureInfo.dataUrl;
      const previousSnapshot = state.lastCheckedSnapshot || '';
      const telemetry = state.monitor ? state.monitor.telemetry(Date.now()) : {};
      const data = await apiJson(`/api/whiteboards/${encodeURIComponent(state.board.id)}/companion/check`, {
        method: 'POST',
        body: JSON.stringify({
          trigger,
          hint_level: hintLevel,
          user_message: userMessage,
          snapshot_data_url: snapshot,
          previous_snapshot_data_url: previousSnapshot,
          telemetry,
        }),
      });
      const now = Date.now();
      if (state.monitor) {
        state.monitor.markChecked(now, { countAsBlankPrompt: blankPrompt, isAuto });
      }
      if (snapshot) {
        state.lastCheckedSnapshot = await downscaleDataUrl(snapshot, 720);
      }

      const res = data.result || {};
      if (state.monitor && typeof state.monitor.applyAgentSchedule === 'function') {
        state.monitor.applyAgentSchedule(
          {
            nextCheckInSeconds: res.next_check_in_seconds,
            wakeOn: res.wake_on,
            action: res.action,
          },
          now,
        );
      }
      if (data.skipped) return;

      if (typeof res.progress_percent === 'number' && res.progress_percent > 0) {
        setProgressPercent(res.progress_percent);
      }

      const action = String(res.action || (res.should_speak ? 'soft_whisper' : 'stay_silent'));

      // 1. 完全静默：界面纹丝不动
      if (action === 'stay_silent' && !res.should_speak) {
        return;
      }

      // 2. 安静点头：伴学绿点温柔呼吸 + 状态行简短确认，绝不弹卡片
      if (action === 'quiet_nod' && !res.should_speak) {
        state.quietNodText = String(res.headline || '思路很稳').slice(0, 12);
        state.quietNodUntil = Date.now() + 8_000;
        updateRhythmUI();
        return;
      }

      // 3. 空间锚点 / 侧栏轻提示 / 完题收尾
      const tipId = String(Date.now());
      const hasCardText = Boolean(res.suggestion || res.headline);
      if (res.should_speak && hasCardText) {
        const tip = {
          id: tipId,
          trigger,
          action,
          hint_level: hintLevel,
          status: res.status || 'on_track',
          urgency: res.urgency || 'gentle',
          detected_stage: res.detected_stage || '',
          headline: res.headline || '伴学建议',
          suggestion: res.suggestion || (res.pin && res.pin.note) || '',
          next_hint_level: res.next_hint_level || Math.min(4, hintLevel + 1),
          user_message: userMessage,
          collapsed: window.WhiteboardCompanion.shouldStartCollapsed({ trigger, action }),
          dismissed: false,
        };
        state.companionTips.push(tip);
        renderCompanionFeed();
      }

      if (res.pin && res.pin.note) {
        addSpatialPin(res.pin, captureInfo, hasCardText ? tipId : '');
      }
      updateRhythmUI();
    } catch (err) {
      if (!isAuto) {
        showToast(err.message || '伴学助手暂时不可用', 'error', 3600);
      }
      if (state.monitor) state.monitor.markChecked(Date.now(), { countAsBlankPrompt: blankPrompt, isAuto });
    } finally {
      state.companionBusy = false;
      if (state.monitor) state.monitor.setInFlight(false);
      updateRhythmUI();
    }
  }

  function startCompanionTicker() {
    clearInterval(state.tickTimer);
    state.tickTimer = setInterval(() => {
      updateRhythmUI();
      if (!state.monitor || state.companionBusy || !state.board) return;
      const decision = state.monitor.evaluateTick(Date.now());
      if (decision) {
        void requestCompanionCheck({
          trigger: decision.trigger,
          hintLevel: decision.hintLevel,
          blankPrompt: Boolean(decision.blankPrompt),
        });
      }
    }, 1000);
  }

  // ------------------------- 导出与题库回写 -------------------------

  async function downloadPng() {
    const url = await exportCompositedPngDataUrl();
    if (!url) return;
    const link = document.createElement('a');
    link.href = url;
    link.download = `${(state.board?.title || '白板笔记').replace(/[\\/:*?"<>|]/g, '_')}.png`;
    link.click();
    showToast('已导出 PNG 图片', 'success');
  }

  function downloadSvg() {
    const svg = exportSvgText();
    if (!svg) return;
    const blob = new Blob([svg], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${(state.board?.title || '白板笔记').replace(/[\\/:*?"<>|]/g, '_')}.svg`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    showToast('已导出矢量 SVG', 'success');
  }

  async function saveAsSolutionImage() {
    if (!state.board || !state.board.publication_id) {
      showToast('自由白板未绑定题目，请直接下载 PNG/SVG', 'info');
      return;
    }
    const snapshot = await exportCompositedPngDataUrl();
    try {
      const data = await apiJson(`/api/whiteboards/${encodeURIComponent(state.board.id)}/save-solution-image`, {
        method: 'POST',
        body: JSON.stringify({ snapshot_data_url: snapshot }),
      });
      showToast(data.message || '已存为本题解析配图', 'success', 3400);
    } catch (err) {
      showToast(err.message || '保存解析配图失败', 'error', 3600);
    }
  }

  async function deleteCurrentBoard() {
    if (!state.board) return;
    const label = state.board.title || '当前草稿页';
    if (!window.confirm(`确定要删除「${label}」吗？删除后无法恢复。`)) return;
    const pubId = state.board.publication_id;
    try {
      await apiJson(`/api/whiteboards/${encodeURIComponent(state.board.id)}`, { method: 'DELETE' });
      state.dirty = false;
      showToast('已删除当前草稿页', 'success');
      if (pubId) {
        await openOrCreateForQuestion(pubId, { forceNew: false });
      } else {
        await openOrCreateForQuestion(null, { forceNew: true });
      }
    } catch (err) {
      showToast(err.message || '删除草稿页失败', 'error');
    }
  }

  // ------------------------- 布局与事件绑定 -------------------------

  function setupGlobalTooltip() {
    const tipEl = els.tooltip;
    if (!tipEl) return;
    let activeTarget = null;

    const hide = () => {
      activeTarget = null;
      tipEl.classList.remove('is-visible');
      tipEl.setAttribute('aria-hidden', 'true');
    };

    const show = (target) => {
      const text = target && target.getAttribute('data-tip');
      if (!text) {
        hide();
        return;
      }
      if (state.openPopoverTool && els.toolDock && els.toolDock.contains(target)) {
        hide();
        return;
      }
      if (els.exportMenu && !els.exportMenu.hidden && els.exportMenuBtn && els.exportMenuBtn.contains(target)) {
        hide();
        return;
      }
      activeTarget = target;
      tipEl.textContent = text;
      const preferTop = target.getAttribute('data-tip-pos') === 'top';
      tipEl.classList.toggle('is-above', preferTop);
      tipEl.style.left = '-9999px';
      tipEl.style.top = '-9999px';
      tipEl.classList.add('is-visible');
      tipEl.setAttribute('aria-hidden', 'false');

      const rect = target.getBoundingClientRect();
      const tipRect = tipEl.getBoundingClientRect();
      const gap = 8;
      const pad = 8;

      let left = rect.left + (rect.width - tipRect.width) / 2;
      left = Math.max(pad, Math.min(window.innerWidth - tipRect.width - pad, left));

      let useTop = preferTop;
      let top = useTop ? rect.top - tipRect.height - gap : rect.bottom + gap;
      if (!useTop && top + tipRect.height > window.innerHeight - pad) {
        useTop = true;
        top = rect.top - tipRect.height - gap;
      } else if (useTop && top < pad) {
        useTop = false;
        top = rect.bottom + gap;
      }
      top = Math.max(pad, Math.min(window.innerHeight - tipRect.height - pad, top));

      tipEl.classList.toggle('is-above', useTop);
      tipEl.style.left = `${Math.round(left)}px`;
      tipEl.style.top = `${Math.round(top)}px`;
    };

    document.addEventListener('pointerover', (evt) => {
      const target = evt.target && evt.target.closest ? evt.target.closest('[data-tip]') : null;
      if (!target) return;
      if (target !== activeTarget) show(target);
    });
    document.addEventListener('pointerout', (evt) => {
      if (!activeTarget) return;
      const related = evt.relatedTarget && evt.relatedTarget.closest ? evt.relatedTarget.closest('[data-tip]') : null;
      if (related === activeTarget) return;
      if (related) show(related);
      else hide();
    });
    document.addEventListener('focusin', (evt) => {
      const target = evt.target && evt.target.closest ? evt.target.closest('[data-tip]') : null;
      if (target) show(target);
    });
    document.addEventListener('focusout', () => hide());
    document.addEventListener('pointerdown', () => hide(), true);
    document.addEventListener('scroll', () => hide(), true);
    window.addEventListener('blur', () => hide());
  }

  function setupResizer() {
    const savedWidth = Number(readPref(STORAGE_KEYS.companionWidth, '252'));
    if (Number.isFinite(savedWidth) && savedWidth >= 220 && savedWidth <= 440) {
      els.companionPanel.style.width = `${savedWidth}px`;
    }
    let dragging = false;
    els.resizer.addEventListener('pointerdown', (evt) => {
      dragging = true;
      els.resizer.classList.add('is-dragging');
      els.resizer.setPointerCapture(evt.pointerId);
    });
    els.resizer.addEventListener('pointermove', (evt) => {
      if (!dragging) return;
      const next = Math.max(220, Math.min(440, window.innerWidth - evt.clientX));
      els.companionPanel.style.width = `${Math.round(next)}px`;
    });
    const finish = () => {
      if (!dragging) return;
      dragging = false;
      els.resizer.classList.remove('is-dragging');
      writePref(STORAGE_KEYS.companionWidth, parseInt(els.companionPanel.style.width, 10) || 252);
    };
    els.resizer.addEventListener('pointerup', finish);
    els.resizer.addEventListener('pointercancel', finish);
  }

  function toggleCompanionPanel(forceOpen, { persist = true } = {}) {
    const next = typeof forceOpen === 'boolean' ? forceOpen : !state.companionOpen;
    state.companionOpen = next;
    els.companionPanel.hidden = !next;
    els.resizer.hidden = !next;
    els.toggleCompanionBtn.classList.toggle('is-active', next);
    els.toggleCompanionBtn.setAttribute('aria-expanded', String(next));
    if (persist) writePref(STORAGE_KEYS.companionOpen, next ? '1' : '0');
    requestAnimationFrame(() => repositionSpatialPins());
  }

  function bindEvents() {
    // 定制悬浮工具台事件
    els.undoBtn.addEventListener('click', () => {
      if (state.editor && state.editor.history) state.editor.history.undo();
      syncUndoRedoButtons();
    });
    els.redoBtn.addEventListener('click', () => {
      if (state.editor && state.editor.history) state.editor.history.redo();
      syncUndoRedoButtons();
    });

    els.toolDock.addEventListener('click', (evt) => {
      evt.stopPropagation();
      const btn = evt.target.closest('button[data-tool]');
      if (!btn) return;
      selectTool(btn.dataset.tool, { togglePopover: true, anchorBtn: btn });
    });
    els.toolDock.addEventListener('contextmenu', (evt) => {
      const btn = evt.target.closest('button[data-tool]');
      if (!btn) return;
      evt.preventDefault();
      evt.stopPropagation();
      const toolKey = btn.dataset.tool;
      selectTool(toolKey);
      openToolPopover(toolKey, btn);
    });

    els.toolPopover.addEventListener('click', (evt) => {
      evt.stopPropagation();
    });
    els.toolPopover.addEventListener('pointerdown', (evt) => {
      evt.stopPropagation();
    });

    els.popSizeSlider.addEventListener('input', () => {
      if (!state.openPopoverTool || !state.openPopoverTool.startsWith('pen-')) return;
      const idx = Number(state.openPopoverTool.slice(4));
      const cfg = state.penConfigs[idx];
      if (!cfg) return;
      cfg.thickness = Number(els.popSizeSlider.value) || 3;
      applyPenConfig(idx);
      syncPopoverContents(state.openPopoverTool);
    });
    els.popPen.querySelectorAll('[data-size-preset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (!state.openPopoverTool || !state.openPopoverTool.startsWith('pen-')) return;
        const idx = Number(state.openPopoverTool.slice(4));
        const cfg = state.penConfigs[idx];
        if (!cfg) return;
        cfg.thickness = cfg.presets[btn.dataset.sizePreset] || cfg.thickness;
        applyPenConfig(idx);
        syncPopoverContents(state.openPopoverTool);
      });
    });
    els.popShapes.addEventListener('click', (evt) => {
      const btn = evt.target.closest('button[data-shape]');
      if (!btn || !state.openPopoverTool || !state.openPopoverTool.startsWith('pen-')) return;
      const idx = Number(state.openPopoverTool.slice(4));
      const cfg = state.penConfigs[idx];
      if (!cfg) return;
      cfg.shape = btn.dataset.shape;
      applyPenConfig(idx);
      syncPopoverContents(state.openPopoverTool);
    });
    els.popStabBtn.addEventListener('click', () => {
      if (!state.openPopoverTool || !state.openPopoverTool.startsWith('pen-')) return;
      const idx = Number(state.openPopoverTool.slice(4));
      const cfg = state.penConfigs[idx];
      if (!cfg) return;
      cfg.stabilization = !cfg.stabilization;
      applyPenConfig(idx);
      syncPopoverContents(state.openPopoverTool);
    });
    els.popAutoShapeBtn.addEventListener('click', () => {
      if (!state.openPopoverTool || !state.openPopoverTool.startsWith('pen-')) return;
      const idx = Number(state.openPopoverTool.slice(4));
      const cfg = state.penConfigs[idx];
      if (!cfg) return;
      cfg.autocorrect = !cfg.autocorrect;
      applyPenConfig(idx);
      syncPopoverContents(state.openPopoverTool);
    });
    els.popPressureBtn.addEventListener('click', () => {
      if (!state.openPopoverTool || !state.openPopoverTool.startsWith('pen-')) return;
      const idx = Number(state.openPopoverTool.slice(4));
      const cfg = state.penConfigs[idx];
      if (!cfg) return;
      cfg.pressure = !cfg.pressure;
      applyPenConfig(idx);
      syncPopoverContents(state.openPopoverTool);
    });

    els.popEraserMode.addEventListener('click', (evt) => {
      const btn = evt.target.closest('button[data-eraser-mode]');
      if (!btn) return;
      state.eraserConfig.mode = btn.dataset.eraserMode;
      applyEraserConfig();
      syncPopoverContents('eraser');
    });
    els.popEraserSlider.addEventListener('input', () => {
      state.eraserConfig.thickness = Number(els.popEraserSlider.value) || 14;
      applyEraserConfig();
      syncPopoverContents('eraser');
    });
    els.clearCanvasBtn.addEventListener('click', () => clearCurrentCanvas());

    els.popSelectMode.addEventListener('click', (evt) => {
      const btn = evt.target.closest('button[data-select-mode]');
      if (!btn) return;
      state.selectConfig.mode = btn.dataset.selectMode;
      applySelectConfig();
      syncPopoverContents('select');
    });
    els.popTextSizes.addEventListener('click', (evt) => {
      const btn = evt.target.closest('button[data-text-size]');
      if (!btn) return;
      state.textConfig.size = Number(btn.dataset.textSize) || 26;
      applyTextConfig();
      syncPopoverContents('text');
    });

    els.insertImageBtn.addEventListener('click', (evt) => {
      evt.stopPropagation();
      closeToolPopover();
      els.insertImageInput.click();
    });
    els.insertImageInput.addEventListener('change', () => {
      const file = els.insertImageInput.files && els.insertImageInput.files[0];
      els.insertImageInput.value = '';
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        if (typeof reader.result === 'string') {
          void insertImageUrlOntoCanvas(reader.result, file.name || '插入图片');
        }
      };
      reader.readAsDataURL(file);
    });

    // 在纸面上落笔时立即收起属性浮卡、更多菜单与展开的画布锚点气泡，完全不挡写字
    els.canvasHost.addEventListener('pointerdown', () => {
      closeToolPopover();
      state.spatialPins.forEach((pin) => { pin.open = false; });
      if (els.pinLayer) {
        els.pinLayer.querySelectorAll('.wb-spot-pin.is-open').forEach((node) => node.classList.remove('is-open'));
      }
      if (!els.exportMenu.hidden) {
        els.exportMenu.hidden = true;
        els.exportMenuBtn.setAttribute('aria-expanded', 'false');
        els.exportMenuBtn.closest('.wb-dropdown-wrap')?.classList.remove('is-open');
      }
    });

    els.boardSelect.addEventListener('change', () => {
      const nextId = els.boardSelect.value;
      if (nextId && (!state.board || nextId !== state.board.id)) {
        void loadBoardById(nextId);
      }
    });

    els.newBoardBtn.addEventListener('click', () => {
      const pubId = state.board ? state.board.publication_id : (state.questionQueue[state.questionIndex] || null);
      void openOrCreateForQuestion(pubId, { forceNew: true });
    });

    els.paperSegmented.addEventListener('click', (evt) => {
      const btn = evt.target.closest('button[data-paper]');
      if (!btn) return;
      applyPaperStyle(btn.dataset.paper, { persist: true, applyToEditor: true });
    });

    els.palmRejectBtn.addEventListener('click', () => {
      applyPalmRejection(!state.palmReject);
      showToast(state.palmReject ? '防误触已开启：单指仅平移，笔/鼠标书写' : '已关闭防误触', 'info', 2000);
    });

    els.saveBtn.addEventListener('click', () => {
      els.exportMenu.hidden = true;
      els.exportMenuBtn.setAttribute('aria-expanded', 'false');
      void saveCurrentBoard({ silent: false });
    });

    els.exportMenu.addEventListener('click', (evt) => {
      evt.stopPropagation();
    });
    els.exportMenuBtn.addEventListener('click', (evt) => {
      evt.stopPropagation();
      closeToolPopover();
      const willOpen = els.exportMenu.hidden;
      els.exportMenu.hidden = !willOpen;
      els.exportMenuBtn.setAttribute('aria-expanded', String(willOpen));
      els.exportMenuBtn.closest('.wb-dropdown-wrap')?.classList.toggle('is-open', willOpen);
    });
    document.addEventListener('click', () => {
      closeToolPopover();
      if (!els.exportMenu.hidden) {
        els.exportMenu.hidden = true;
        els.exportMenuBtn.setAttribute('aria-expanded', 'false');
        els.exportMenuBtn.closest('.wb-dropdown-wrap')?.classList.remove('is-open');
      }
    });
    els.exportPngBtn.addEventListener('click', () => {
      els.exportMenu.hidden = true;
      void downloadPng();
    });
    els.exportSvgBtn.addEventListener('click', () => {
      els.exportMenu.hidden = true;
      downloadSvg();
    });
    els.saveSolutionImgBtn.addEventListener('click', () => {
      els.exportMenu.hidden = true;
      void saveAsSolutionImage();
    });
    els.deleteBoardBtn.addEventListener('click', () => {
      els.exportMenu.hidden = true;
      void deleteCurrentBoard();
    });

    els.toggleCompanionBtn.addEventListener('click', () => toggleCompanionPanel());
    if (els.closeCompanionBtn) {
      els.closeCompanionBtn.addEventListener('click', () => toggleCompanionPanel(false));
    }

    if (els.questionToggleBtn) {
      els.questionToggleBtn.addEventListener('click', () => {
        if (!state.board || !state.board.question) return;
        setQuestionPopoverOpen(els.questionBar.hidden);
      });
    }

    els.collapseQuestionBtn.addEventListener('click', () => {
      setQuestionPopoverOpen(false);
    });

    els.stampQuestionBtn.addEventListener('click', () => {
      setQuestionPopoverOpen(false);
      void stampQuestionTextOntoCanvas();
    });

    els.prevQuestionBtn.addEventListener('click', () => {
      if (state.questionIndex > 0) {
        state.questionIndex -= 1;
        void openOrCreateForQuestion(state.questionQueue[state.questionIndex]);
      }
    });
    els.nextQuestionBtn.addEventListener('click', () => {
      if (state.questionIndex < state.questionQueue.length - 1) {
        state.questionIndex += 1;
        void openOrCreateForQuestion(state.questionQueue[state.questionIndex]);
      }
    });

    els.companionModeSeg.addEventListener('click', (evt) => {
      const btn = evt.target.closest('button[data-mode]');
      if (!btn) return;
      setCompanionMode(btn.dataset.mode);
    });

    els.snoozeBtn.addEventListener('click', () => {
      if (!state.monitor) return;
      if (state.monitor.isSnoozed()) {
        state.monitor.clearSnooze();
        showToast('已恢复伴学轻巡检', 'info', 1800);
      } else {
        state.monitor.snooze(5 * 60_000);
        showToast('已开启免打扰 5 分钟，专心做题吧', 'info', 2200);
      }
      updateRhythmUI();
    });

    els.manualCheckBtn.addEventListener('click', () => {
      void requestCompanionCheck({ trigger: 'manual_check', hintLevel: 1 });
    });

    document.querySelectorAll('.wb-ladder-btn[data-hint-level]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const level = Number(btn.dataset.hintLevel || 1);
        void requestCompanionCheck({ trigger: 'hint_step', hintLevel: level });
      });
    });

    els.revealSolutionBtn.addEventListener('click', () => {
      const q = state.board && state.board.question;
      if (q && q.has_reference_solution) {
        state.solutionRevealed = true;
        renderCompanionFeed();
      } else {
        void requestCompanionCheck({ trigger: 'hint_step', hintLevel: 4 });
      }
    });

    const sendQuestion = () => {
      const text = String(els.askInput.value || '').trim();
      if (!text) return;
      els.askInput.value = '';
      void requestCompanionCheck({ trigger: 'user_question', hintLevel: 2, userMessage: text });
    };
    els.askSendBtn.addEventListener('click', sendQuestion);
    els.askInput.addEventListener('keydown', (evt) => {
      if (evt.isComposing || evt.keyCode === 229) return;
      if (evt.key === 'Enter' && !evt.shiftKey) {
        evt.preventDefault();
        sendQuestion();
      }
    });

    document.addEventListener('keydown', (evt) => {
      if (evt.isComposing || evt.keyCode === 229) return;
      if ((evt.ctrlKey || evt.metaKey) && evt.key.toLowerCase() === 's') {
        evt.preventDefault();
        void saveCurrentBoard({ silent: false });
        return;
      }
      if (evt.key === 'Escape') {
        closeToolPopover();
        if (!els.exportMenu.hidden) {
          els.exportMenu.hidden = true;
          els.exportMenuBtn.setAttribute('aria-expanded', 'false');
          els.exportMenuBtn.closest('.wb-dropdown-wrap')?.classList.remove('is-open');
        }
        return;
      }
      if (isEditableTarget(document.activeElement)) return;
      if (!evt.ctrlKey && !evt.metaKey && !evt.altKey) {
        const lower = evt.key.toLowerCase();
        if (lower === '1') { selectTool('pen-0'); return; }
        if (lower === '2') { selectTool('pen-1'); return; }
        if (lower === '3') { selectTool('pen-2'); return; }
        if (lower === 'e') { selectTool('eraser'); return; }
        if (lower === 's') { selectTool('select'); return; }
        if (lower === 't') { selectTool('text'); return; }
        if (lower === 'h') { selectTool('pan'); return; }
      }
      if ((evt.ctrlKey || evt.metaKey) && evt.key === 'PageUp' && state.questionIndex > 0) {
        evt.preventDefault();
        state.questionIndex -= 1;
        void openOrCreateForQuestion(state.questionQueue[state.questionIndex]);
      } else if (
        (evt.ctrlKey || evt.metaKey) &&
        evt.key === 'PageDown' &&
        state.questionIndex < state.questionQueue.length - 1
      ) {
        evt.preventDefault();
        state.questionIndex += 1;
        void openOrCreateForQuestion(state.questionQueue[state.questionIndex]);
      }
    });

    window.addEventListener('resize', () => repositionSpatialPins());

    window.addEventListener('beforeunload', (evt) => {
      if (state.dirty) {
        evt.preventDefault();
        evt.returnValue = '';
      }
    });
  }

  async function init() {
    els.toolDock = $('wbToolDock');
    els.undoBtn = $('wbUndoBtn');
    els.redoBtn = $('wbRedoBtn');
    els.insertImageBtn = $('wbInsertImageBtn');
    els.insertImageInput = $('wbInsertImageInput');
    els.toolPopover = $('wbToolPopover');
    els.popPen = $('wbPopPen');
    els.popColors = $('wbPopColors');
    els.popSizeSlider = $('wbPopSizeSlider');
    els.popSizeValue = $('wbPopSizeValue');
    els.popSizeDot = $('wbPopSizeDot');
    els.popShapes = $('wbPopShapes');
    els.popStabBtn = $('wbPopStabBtn');
    els.popAutoShapeBtn = $('wbPopAutoShapeBtn');
    els.popPressureBtn = $('wbPopPressureBtn');
    els.popEraser = $('wbPopEraser');
    els.popEraserMode = $('wbPopEraserMode');
    els.popEraserSlider = $('wbPopEraserSlider');
    els.popEraserValue = $('wbPopEraserValue');
    els.clearCanvasBtn = $('wbClearCanvasBtn');
    els.popSelect = $('wbPopSelect');
    els.popSelectMode = $('wbPopSelectMode');
    els.popText = $('wbPopText');
    els.popTextColors = $('wbPopTextColors');
    els.popTextSizes = $('wbPopTextSizes');
    els.headerTitle = $('wbHeaderTitle');
    els.questionToggleBtn = $('wbQuestionToggleBtn');
    els.questionCaret = $('wbQuestionCaret');
    els.questionNav = $('wbQuestionNav');
    els.prevQuestionBtn = $('wbPrevQuestionBtn');
    els.nextQuestionBtn = $('wbNextQuestionBtn');
    els.questionCounter = $('wbQuestionCounter');
    els.boardSelect = $('wbBoardSelect');
    els.newBoardBtn = $('wbNewBoardBtn');
    els.paperSegmented = $('wbPaperSegmented');
    els.palmRejectBtn = $('wbPalmRejectBtn');
    els.palmRejectState = $('wbPalmRejectState');
    els.saveBadge = $('wbSaveBadge');
    els.saveBtn = $('wbSaveBtn');
    els.exportMenuBtn = $('wbExportMenuBtn');
    els.exportMenu = $('wbExportMenu');
    els.exportPngBtn = $('wbExportPngBtn');
    els.exportSvgBtn = $('wbExportSvgBtn');
    els.saveSolutionImgBtn = $('wbSaveSolutionImgBtn');
    els.deleteBoardBtn = $('wbDeleteBoardBtn');
    els.toggleCompanionBtn = $('wbToggleCompanionBtn');
    els.closeCompanionBtn = $('wbCloseCompanionBtn');
    els.topCompanionDot = $('wbTopCompanionDot');
    els.questionBar = $('wbQuestionBar');
    els.questionNumberChip = $('wbQuestionNumberChip');
    els.questionTypeChip = $('wbQuestionTypeChip');
    els.questionSource = $('wbQuestionSource');
    els.stampQuestionBtn = $('wbStampQuestionBtn');
    els.collapseQuestionBtn = $('wbCollapseQuestionBtn');
    els.stemContent = $('wbStemContent');
    els.optionsGrid = $('wbOptionsGrid');
    els.figuresStrip = $('wbFiguresStrip');
    els.canvasStage = $('wbCanvasStage');
    els.canvasHost = $('wbCanvasHost');
    els.pinLayer = $('wbPinLayer');
    els.resizer = $('wbResizer');
    els.companionPanel = $('wbCompanionPanel');
    els.companionDot = $('wbCompanionDot');
    els.snoozeBtn = $('wbSnoozeBtn');
    els.companionModeSeg = $('wbCompanionModeSeg');
    els.manualCheckBtn = $('wbManualCheckBtn');
    els.rhythmPhase = $('wbRhythmPhase');
    els.strokeMetric = $('wbStrokeMetric');
    els.timerMetric = $('wbTimerMetric');
    els.enginePill = $('wbEnginePill');
    els.progressFill = $('wbProgressFill');
    els.apiNotice = $('wbApiNotice');
    els.apiNoticeText = $('wbApiNoticeText');
    els.companionFeed = $('wbCompanionFeed');
    els.revealSolutionBtn = $('wbRevealSolutionBtn');
    els.askInput = $('wbAskInput');
    els.askSendBtn = $('wbAskSendBtn');
    els.tooltip = $('wbTooltip');
    els.toast = $('wbToast');

    state.monitor = window.WhiteboardCompanion.createCompanionMonitor();
    state.palmReject = readPref(STORAGE_KEYS.palmReject, '0') === '1';
    state.paperStyle = readPref(STORAGE_KEYS.paperStyle, 'blank');
    setCompanionMode(readPref(STORAGE_KEYS.companionMode, 'manual'));
    toggleCompanionPanel(readPref(STORAGE_KEYS.companionOpen, '1') !== '0', { persist: false });

    setupGlobalTooltip();
    setupResizer();
    bindEvents();
    startCompanionTicker();
    await refreshCompanionApiStatus();

    const params = new URLSearchParams(window.location.search);
    const boardId = (params.get('board') || '').trim();
    const qidsRaw = (params.get('qids') || '').trim();
    const qid = (params.get('qid') || '').trim();
    const forceNew = params.get('new') === '1';

    if (qidsRaw) {
      state.questionQueue = qidsRaw.split(',').map((s) => s.trim()).filter(Boolean);
    } else if (qid) {
      state.questionQueue = [qid];
    }

    try {
      if (boardId) {
        await loadBoardById(boardId);
      } else if (state.questionQueue.length > 0) {
        await openOrCreateForQuestion(state.questionQueue[0], { forceNew });
      } else {
        // 打开最近的自由白板，如果没有则新建一张
        const list = await apiJson('/api/whiteboards?standalone=1');
        if (Array.isArray(list.boards) && list.boards.length > 0 && !forceNew) {
          await loadBoardById(list.boards[0].id);
        } else {
          await openOrCreateForQuestion(null, { forceNew: true });
        }
      }
    } catch (err) {
      setSaveBadge('载入失败', 'error');
      showToast(err.message || '打开白板失败', 'error', 4000);
    }
  }

  document.addEventListener('DOMContentLoaded', () => {
    void init();
  });
})();
