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

  const PERSONA_COPY = {
    lively: {
      label: '活泼同桌',
      calmTitle: '随时都在，放心算你的',
      calmAuto: '写顺了我不出声 · 卡住就画个 ? 叫我',
      calmManual: '卡住了就画个 ?，或者直接戳我聊天',
    },
    gentle: {
      label: '温柔学姐',
      calmTitle: '安心演算，我就在旁边',
      calmAuto: '顺畅书写时安静陪着 · 画 ? 随时喊我',
      calmManual: '遇到卡壳可以画个 ?，慢慢来不着急',
    },
    mentor: {
      label: '沉稳名师',
      calmTitle: '专注演算，静候召唤',
      calmAuto: '推演顺畅时静默观察 · 画 ? 或停顿再点拨',
      calmManual: '需要方向时点「看一眼进度」或画个 ?',
    },
    minimal: {
      label: '极简安静',
      calmTitle: '伴学在侧',
      calmAuto: '静默伴学 · 画 ? 呼唤',
      calmManual: '画 ? 或点下方按钮',
    },
    custom: {
      label: '自定义伙伴',
      calmTitle: '随时都在，放心算你的',
      calmAuto: '写顺了我不出声 · 卡住就画个 ? 叫我',
      calmManual: '卡住了就画个 ?，或者直接戳我聊天',
    },
  };

  const INK_SWATCHES = [
    { hex: '#1c242b', name: '墨黑' },
    { hex: '#475569', name: '石墨' },
    { hex: '#c93b2b', name: '朱砂' },
    { hex: '#2255cc', name: '钴蓝' },
    { hex: '#157a5e', name: '松翠' },
    { hex: '#c57614', name: '琥珀' },
    { hex: '#6d3ec4', name: '紫檀' },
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
    { color: '#1c242b', alpha: 1, thickness: 3.5, shape: 'freehand', stabilization: true, autocorrect: false, pressure: true, presets: { small: 2, medium: 3.5, large: 7 }, max: 24 },
    { color: '#c93b2b', alpha: 1, thickness: 2.6, shape: 'freehand', stabilization: true, autocorrect: false, pressure: true, presets: { small: 1.6, medium: 2.6, large: 5.5 }, max: 24 },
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
    companionApi: {
      api_ready: false,
      vision_ready: false,
      supports_images: false,
      reason: '',
      dual_mode: 'dual',
      fast_mode: 'auto',
      persona: 'lively',
      persona_label: '活泼同桌',
      custom_persona_name: '',
      custom_persona_prompt: '',
      fast_brain: { ready: false, model: '', provider: '', provider_label: '', mode_label: '' },
      deep_brain: { ready: false, model: '', provider: '', provider_label: '', source_label: '' },
    },
    companionBusy: false,
    companionBusyBrain: '',
    companionSeq: 0,
    companionTurnId: 0,
    pendingUser: null,
    fastAbortController: null,
    deepAbortController: null,
    deepStartedStrokeCount: 0,
    streamRafId: null,
    streamPendingTipId: '',
    prethinkTimer: null,
    prethinkAbortController: null,
    activeThinkingCaption: '',
    customPersonaEditing: false,
    companionTips: [],
    spatialPins: [],
    gestureTracker: {
      pointerId: null,
      points: [],
      lastStroke: null,
      pendingTimer: null,
      lastTriggeredAt: 0,
      askChipEl: null,
      askChipTimer: null,
    },
    lastCheckedSnapshot: '',
    quietNodText: '',
    quietNodUntil: 0,
    solutionRevealed: false,
    monitor: null,
    tickTimer: null,
    toastTimer: null,
    embeddedKatexCssPromise: null,
    autoPlaceToken: 0,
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

  const QB_TYPESET_CARD_CSS = [
    '.qb-typeset{white-space:pre-wrap;overflow-wrap:anywhere;}',
    '.qb-text-run{display:block;}',
    '.qb-blank{display:inline-block;width:3.8em;height:1.05em;margin:0 .2em;border-bottom:1px solid currentColor;vertical-align:baseline;}',
    '.qb-math{margin:0 .12em;}',
    '.qb-math.is-display{display:block;margin:.38em 0;text-align:center;}',
    '.qb-math-display-group{display:block;margin:.38em 0;text-align:center;}',
    '.qb-parallelogram-symbol{display:inline-block;margin:0 .08em;font-family:"Segoe UI Symbol","Noto Sans Symbols 2",sans-serif;font-size:1.05em;line-height:1;}',
    '.qb-table-wrap{display:block;max-width:100%;margin:.45em 0 .55em;}',
    '.qb-table{border-collapse:collapse;margin:0 auto;white-space:normal;line-height:1.55;font-size:13.5px;}',
    '.qb-table td,.qb-table th{min-width:2.2em;height:1.9em;padding:.2em .6em;border:1px solid #161b22;text-align:center;vertical-align:middle;font-weight:400;}',
  ].join('');

  function renderMathText(container, rawText) {
    if (!container) return;
    const text = String(rawText || '').trim();
    if (!text) {
      container.replaceChildren();
      return;
    }
    if (window.QBRender && typeof window.QBRender.renderTypeset === 'function') {
      window.QBRender.renderTypeset(container, text, { empty: '' });
      return;
    }
    container.textContent = text;
    container.style.whiteSpace = 'pre-wrap';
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
        /* KaTeX fallback to plain text */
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

  async function apiStreamCompanion(url, payload, { signal, onDelta, onThinking } = {}) {
    const resp = await fetch(url, {
      method: 'POST',
      signal,
      headers: {
        'X-QB-Request': '1',
        'Content-Type': 'application/json',
        Accept: 'text/event-stream, application/json',
      },
      body: JSON.stringify({ ...payload, stream: true }),
    });
    const contentType = String(resp.headers.get('Content-Type') || '').toLowerCase();
    if (!resp.ok) {
      const errData = await resp.json().catch(() => ({}));
      const err = new Error(errData.error || `请求失败（HTTP ${resp.status}）`);
      err.status = resp.status;
      err.payload = errData;
      throw err;
    }
    if (!contentType.includes('text/event-stream') || !resp.body || typeof resp.body.getReader !== 'function') {
      const data = await resp.json().catch(() => ({}));
      if (data.ok === false) {
        const err = new Error(data.error || '伴学请求失败');
        err.payload = data;
        throw err;
      }
      return data;
    }

    const reader = resp.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let buffer = '';
    let finalPayload = null;
    let streamError = null;

    const handleBlock = (rawBlock) => {
      const block = rawBlock.replace(/\r\n/g, '\n').trim();
      if (!block) return;
      let eventName = 'message';
      const dataLines = [];
      block.split('\n').forEach((line) => {
        if (line.startsWith(':')) return;
        if (line.startsWith('event:')) {
          eventName = line.slice(6).trim();
        } else if (line.startsWith('data:')) {
          dataLines.push(line.slice(5).trimStart());
        }
      });
      if (dataLines.length === 0) return;
      let obj = null;
      try {
        obj = JSON.parse(dataLines.join('\n'));
      } catch (_) {
        return;
      }
      if (eventName === 'delta') {
        const piece = typeof obj?.text === 'string' ? obj.text : '';
        if (piece && typeof onDelta === 'function') onDelta(piece);
      } else if (eventName === 'thinking') {
        const cap = typeof obj?.caption === 'string' ? obj.caption : '';
        if (cap && typeof onThinking === 'function') onThinking(cap);
      } else if (eventName === 'done') {
        finalPayload = obj;
      } else if (eventName === 'error') {
        streamError = new Error(obj?.error || '伴学流式回复中断');
      }
    };

    try {
      let reading = true;
      while (reading) {
        const { done, value } = await reader.read();
        if (done) {
          reading = false;
          buffer += decoder.decode();
        } else if (value) {
          buffer += decoder.decode(value, { stream: true });
        }
        const normalized = buffer.replace(/\r\n/g, '\n');
        const parts = normalized.split('\n\n');
        buffer = parts.pop() || '';
        parts.forEach(handleBlock);
        if (streamError) throw streamError;
      }
      if (buffer.trim()) handleBlock(buffer);
      if (streamError) throw streamError;
      if (!finalPayload) {
        throw new Error('伴学流式回复未收到完成信号');
      }
      if (finalPayload.ok === false) {
        const err = new Error(finalPayload.error || '伴学分析未完成');
        err.payload = finalPayload;
        throw err;
      }
      return finalPayload;
    } finally {
      try {
        reader.releaseLock();
      } catch (_) {
        /* reader already released */
      }
    }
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
    const next = valid.includes(style) ? style : 'blank';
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
      btn.style.setProperty('--swatch-ring', sw.hex);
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
      if (els.popStrokePath) {
        const strokePx = Math.max(1.4, Math.min(20, cfg.thickness * (idx === 2 ? 0.56 : 1.05)));
        els.popStrokePath.setAttribute('stroke', cfg.color);
        els.popStrokePath.setAttribute('stroke-width', String(strokePx));
        els.popStrokePath.setAttribute('stroke-opacity', String(cfg.alpha < 1 ? 0.52 : 1));
      }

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

    // 紧贴点击图标的正下方对齐，且指向箭头精确对准按钮中心
    const stageRect = els.canvasStage.getBoundingClientRect();
    const btnRect = anchorBtn ? anchorBtn.getBoundingClientRect() : null;
    const popW = els.toolPopover.offsetWidth || 256;
    const anchorCenterX = btnRect
      ? (btnRect.left - stageRect.left) + (btnRect.width / 2)
      : stageRect.width / 2;
    let left = anchorCenterX - (popW / 2);
    left = Math.max(12, Math.min(stageRect.width - popW - 12, left));
    els.toolPopover.style.left = `${Math.round(left)}px`;
    if (els.popoverArrow) {
      const arrowLeft = Math.max(18, Math.min(popW - 18, anchorCenterX - left));
      els.popoverArrow.style.left = `${Math.round(arrowLeft)}px`;
    }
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
      // Barge-In 打断：慢脑推演期间学生又连续落了 4 笔以上，说明自己有思路了，立刻取消过期推演
      if (!isErase && state.companionBusy && state.companionBusyBrain === 'deep' && state.monitor) {
        const curStrokes = Number(state.monitor.telemetry(Date.now()).stroke_count || 0);
        if (curStrokes - state.deepStartedStrokeCount >= 4) {
          abortPendingDeepThink({ removeStallTip: true });
        }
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

  function extractVisibleQuestionMedia(question) {
    if (!question) return [];
    const content = question.content || {};
    const figures = Array.isArray(content.figures) ? content.figures : [];
    const sourceImages = Array.isArray(content.question_images) ? content.question_images : [];
    const out = [];
    const seen = new Set();
    const pushItem = (rawUrl, label, isOriginalCrop = false) => {
      const url = String(rawUrl || '').trim();
      if (!url || seen.has(url)) return;
      seen.add(url);
      out.push({ url, label, isOriginalCrop });
    };
    figures.forEach((fig, idx) => {
      if (fig && typeof fig === 'object') {
        if (String(fig.position || '').toLowerCase() === 'answer' || fig.missing) return;
      }
      const fileName = typeof fig === 'object' && fig ? (fig.file || fig.name || `figure-${idx + 1}.png`) : '';
      const url = typeof fig === 'string'
        ? fig
        : ((fig && fig.url) || (fileName ? `/api/library/${question.id}/figures/${encodeURIComponent(fileName)}` : ''));
      pushItem(url, `配图 ${idx + 1}`, false);
    });
    const isSourceImageMode = String(content.body_mode || '').toLowerCase() === 'source_image';
    sourceImages.forEach((img, idx) => {
      if (typeof img === 'object' && img && !img.url && !isSourceImageMode) return;
      const fileName = typeof img === 'object' && img ? (img.file || img.name || `question-${idx + 1}.png`) : '';
      const url = typeof img === 'string'
        ? img
        : ((img && img.url) || (fileName ? `/api/library/${question.id}/question-images/${encodeURIComponent(fileName)}` : ''));
      pushItem(url, `原图 ${idx + 1}`, true);
    });
    return out;
  }

  async function fetchAsDataUrl(url) {
    if (!url) return '';
    if (String(url).startsWith('data:')) return url;
    try {
      const resp = await fetch(url);
      if (!resp.ok) return '';
      const blob = await resp.blob();
      return await new Promise((resolve) => {
        const reader = new FileReader();
        reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
        reader.onerror = () => resolve('');
        reader.readAsDataURL(blob);
      });
    } catch (_) {
      return '';
    }
  }

  function arrayBufferToBase64(buffer) {
    const bytes = new Uint8Array(buffer);
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) {
      bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    }
    return btoa(bin);
  }

  async function getEmbeddedKatexCss() {
    if (state.embeddedKatexCssPromise) return state.embeddedKatexCssPromise;
    state.embeddedKatexCssPromise = (async () => {
      try {
        const resp = await fetch('/vendor/katex/katex.min.css');
        if (!resp.ok) return '';
        const rawCss = await resp.text();
        const urlMatches = [...rawCss.matchAll(/url\(([^)]+)\)/g)].map((m) => m[1].replace(/['"]/g, '').trim());
        const woff2Urls = [...new Set(urlMatches.filter((u) => /\.woff2(?:[?#].*)?$/i.test(u)))];
        const fontDataMap = {};
        await Promise.all(
          woff2Urls.map(async (rel) => {
            try {
              const cleanPath = rel.startsWith('/') ? rel : `/vendor/katex/${rel.replace(/^\.\//, '')}`;
              const r = await fetch(cleanPath);
              if (!r.ok) return;
              const buf = await r.arrayBuffer();
              fontDataMap[rel] = `data:font/woff2;base64,${arrayBufferToBase64(buf)}`;
            } catch (_) {
              /* skip missing font subset */
            }
          }),
        );
        // 内联 woff2 字体，并清理未内联的 woff/ttf 相对路径，防止 SVG foreignObject 产生外部资源拦截
        return rawCss
          .replace(/url\(([^)]+)\)\s*format\(["']?(?:woff|truetype)["']?\)\s*,?\s*/gi, '')
          .replace(/url\(([^)]+)\)/g, (full, inner) => {
            const key = inner.replace(/['"]/g, '').trim();
            return fontDataMap[key] ? `url("${fontDataMap[key]}")` : full;
          });
      } catch (_) {
        return '';
      }
    })();
    return state.embeddedKatexCssPromise;
  }

  async function buildFallbackQuestionCardPng(question, targetCssWidth) {
    const content = (question && question.content) || {};
    const stem = String(content.stem || '').trim();
    const options = content.options && typeof content.options === 'object' ? content.options : {};
    const lines = [];
    const header = [question.number ? `第 ${question.number} 题` : '题目', question.question_type_label || '', question.source_filename || '']
      .filter((s) => s && s !== '其他')
      .join(' · ');
    lines.push(header);
    if (stem) lines.push(stem);
    Object.keys(options).forEach((key) => {
      const val = String(options[key] || '').trim();
      if (val) lines.push(`${key}. ${val}`);
    });

    const width = Math.round(targetCssWidth * 2);
    const padX = 48;
    const padY = 40;
    const lineHeight = 46;
    const measureCanvas = document.createElement('canvas');
    const mctx = measureCanvas.getContext('2d');
    const wrapped = [];
    lines.forEach((rawLine, idx) => {
      mctx.font = idx === 0
        ? '600 26px "Microsoft YaHei UI", "Noto Sans SC", sans-serif'
        : '30px "Microsoft YaHei UI", "Noto Sans SC", sans-serif';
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

    const height = Math.max(180, padY * 2 + wrapped.length * lineHeight + 16);
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, width, height);
    ctx.strokeStyle = '#d6e0db';
    ctx.lineWidth = 2;
    ctx.strokeRect(1, 1, width - 2, height - 2);
    ctx.fillStyle = '#157a5e';
    ctx.fillRect(0, 0, 8, height);

    let y = padY + 28;
    wrapped.forEach((row) => {
      ctx.font = row.header
        ? '600 26px "Microsoft YaHei UI", "Noto Sans SC", sans-serif'
        : '30px "Microsoft YaHei UI", "Noto Sans SC", sans-serif';
      ctx.fillStyle = row.header ? '#0e5c47' : '#161b22';
      ctx.fillText(row.text, padX, y);
      y += lineHeight;
    });
    return { dataUrl: canvas.toDataURL('image/png'), logicalWidth: targetCssWidth, logicalHeight: height / 2 };
  }

  async function renderQuestionCardImage(question, maxCssWidth = 680) {
    const content = (question && question.content) || {};
    const rawStem = String(content.stem || '').trim();
    const opts = content.options && typeof content.options === 'object' ? content.options : {};
    const optKeys = Object.keys(opts).filter((k) => String(opts[k] || '').trim());
    const mediaList = extractVisibleQuestionMedia(question).slice(0, 3);

    const [katexCss, embeddedMedia] = await Promise.all([
      getEmbeddedKatexCss(),
      Promise.all(mediaList.map(async (m) => ({
        ...m,
        dataUrl: await fetchAsDataUrl(m.url),
      }))),
    ]);
    const validMedia = embeddedMedia.filter((m) => Boolean(m.dataUrl));

    const numText = question.number ? `第 ${question.number} 题` : (question.display_name || '题目');
    const rawType = String(question.question_type || '').toLowerCase();
    const typeLabel = String(question.question_type_label || '').trim();
    const showType = Boolean(typeLabel) && rawType !== 'other' && rawType !== 'unknown' && typeLabel.toLowerCase() !== 'other';
    const sourceText = String(question.source_filename || question.origin || '').trim();
    const isImageOnly = !rawStem && optKeys.length === 0 && validMedia.length > 0;

    // 离屏构造与视觉完全一致的 HTML+KaTeX DOM 节点进行精确高度测量与 XHTML 序列化
    const xhtmlNs = 'http://www.w3.org/1999/xhtml';
    const host = document.createElement('div');
    host.style.cssText = `position:fixed;left:-99999px;top:0;width:${maxCssWidth}px;pointer-events:none;z-index:-1;`;

    const card = document.createElementNS(xhtmlNs, 'div');
    card.setAttribute('xmlns', xhtmlNs);
    card.style.cssText = [
      'box-sizing:border-box',
      `width:${maxCssWidth}px`,
      'background:#ffffff',
      'border:1px solid #d5e0db',
      'border-left:4px solid #157a5e',
      'border-radius:12px',
      'overflow:hidden',
      'color:#161b22',
      'font-family:"HarmonyOS Sans SC","Noto Sans SC","Microsoft YaHei UI","PingFang SC",sans-serif',
    ].join(';');

    const head = document.createElementNS(xhtmlNs, 'div');
    head.style.cssText = [
      'display:flex',
      'align-items:center',
      'justify-content:space-between',
      'gap:10px',
      'padding:8px 16px',
      'background:#f7faf8',
      'border-bottom:1px solid #e6ede9',
    ].join(';');

    const headLeft = document.createElementNS(xhtmlNs, 'div');
    headLeft.style.cssText = 'display:flex;align-items:center;gap:6px;min-width:0;';

    const numBadge = document.createElementNS(xhtmlNs, 'span');
    numBadge.style.cssText = 'display:inline-flex;align-items:center;padding:2px 8px;border-radius:999px;background:#ebf5f0;color:#0e5c47;font-size:11.5px;font-weight:700;white-space:nowrap;';
    numBadge.textContent = numText;
    headLeft.appendChild(numBadge);

    if (showType) {
      const typeBadge = document.createElementNS(xhtmlNs, 'span');
      typeBadge.style.cssText = 'display:inline-flex;align-items:center;padding:2px 7px;border-radius:999px;background:#eef2f1;color:#475569;font-size:11px;font-weight:500;white-space:nowrap;';
      typeBadge.textContent = typeLabel;
      headLeft.appendChild(typeBadge);
    } else if (isImageOnly) {
      const imgBadge = document.createElementNS(xhtmlNs, 'span');
      imgBadge.style.cssText = 'display:inline-flex;align-items:center;padding:2px 7px;border-radius:999px;background:#eef2f1;color:#475569;font-size:11px;font-weight:500;white-space:nowrap;';
      imgBadge.textContent = '原卷裁片';
      headLeft.appendChild(imgBadge);
    }

    head.appendChild(headLeft);
    if (sourceText) {
      const srcEl = document.createElementNS(xhtmlNs, 'span');
      srcEl.style.cssText = 'font-size:11px;color:#64748b;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:240px;';
      srcEl.textContent = sourceText;
      head.appendChild(srcEl);
    }
    card.appendChild(head);

    const body = document.createElementNS(xhtmlNs, 'div');
    body.style.cssText = [
      'display:flex',
      isImageOnly ? 'flex-direction:column' : 'flex-direction:row',
      'align-items:flex-start',
      'gap:16px',
      'padding:13px 16px 15px',
    ].join(';');

    if (!isImageOnly) {
      const mainCol = document.createElementNS(xhtmlNs, 'div');
      mainCol.style.cssText = 'flex:1;min-width:0;';

      const stemDiv = document.createElementNS(xhtmlNs, 'div');
      stemDiv.style.cssText = 'font-size:15.5px;line-height:1.72;color:#161b22;word-break:break-word;';
      renderMathText(stemDiv, rawStem || '（暂无文字题干）');
      stemDiv.querySelectorAll('p').forEach((p, idx, arr) => {
        p.style.margin = idx === arr.length - 1 ? '0' : '0 0 6px 0';
      });
      mainCol.appendChild(stemDiv);

      if (optKeys.length > 0) {
        const maxOptLen = Math.max(...optKeys.map((k) => String(opts[k] || '').trim().length));
        const hasNewline = optKeys.some((k) => String(opts[k] || '').includes('\n'));
        let cols = 1;
        if (!hasNewline) {
          if (maxOptLen <= 10 && optKeys.length >= 3 && validMedia.length === 0) cols = Math.min(4, optKeys.length);
          else if (maxOptLen <= 24 && optKeys.length >= 2) cols = 2;
        }
        const optGrid = document.createElementNS(xhtmlNs, 'div');
        optGrid.style.cssText = [
          'margin-top:9px',
          'display:grid',
          `grid-template-columns:repeat(${cols},minmax(0,1fr))`,
          'gap:5px 16px',
          'font-size:14.5px',
          'line-height:1.6',
          'color:#24303c',
        ].join(';');
        optKeys.forEach((key) => {
          const item = document.createElementNS(xhtmlNs, 'div');
          item.style.cssText = 'display:flex;align-items:baseline;gap:5px;min-width:0;';
          const kEl = document.createElementNS(xhtmlNs, 'span');
          kEl.style.cssText = 'font-weight:700;color:#0e5c47;flex-shrink:0;';
          kEl.textContent = `${key}.`;
          const vEl = document.createElementNS(xhtmlNs, 'span');
          vEl.style.cssText = 'min-width:0;word-break:break-word;';
          renderMathText(vEl, opts[key]);
          vEl.querySelectorAll('p').forEach((p) => {
            p.style.margin = '0';
          });
          item.append(kEl, vEl);
          optGrid.appendChild(item);
        });
        mainCol.appendChild(optGrid);
      }
      body.appendChild(mainCol);
    }

    if (validMedia.length > 0) {
      const figCol = document.createElementNS(xhtmlNs, 'div');
      figCol.style.cssText = isImageOnly
        ? 'display:flex;flex-wrap:wrap;gap:10px;width:100%;'
        : 'width:205px;flex-shrink:0;display:flex;flex-direction:column;gap:8px;';
      validMedia.forEach((m) => {
        const figBox = document.createElementNS(xhtmlNs, 'div');
        figBox.style.cssText = 'padding:5px;border:1px solid #e2e8f0;border-radius:8px;background:#ffffff;display:flex;align-items:center;justify-content:center;';
        const imgEl = document.createElementNS(xhtmlNs, 'img');
        imgEl.setAttribute('src', m.dataUrl);
        imgEl.setAttribute('alt', m.label);
        imgEl.style.cssText = isImageOnly
          ? 'max-width:100%;max-height:280px;object-fit:contain;display:block;'
          : 'max-width:192px;max-height:170px;object-fit:contain;display:block;';
        figBox.appendChild(imgEl);
        figCol.appendChild(figBox);
      });
      body.appendChild(figCol);
    }

    card.appendChild(body);
    host.appendChild(card);
    document.body.appendChild(host);

    try {
      // 等待内嵌图片尺寸稳定后再读取精确高度
      await Promise.all(
        [...card.querySelectorAll('img')].map((imgEl) => (
          imgEl.complete ? Promise.resolve() : new Promise((res) => { imgEl.onload = res; imgEl.onerror = res; })
        )),
      );
      const cardW = maxCssWidth;
      const cardH = Math.max(84, Math.ceil(card.getBoundingClientRect().height));
      const serializer = new XMLSerializer();
      const cardXhtml = serializer.serializeToString(card);
      const svgMarkup = `<svg xmlns="http://www.w3.org/2000/svg" width="${cardW}" height="${cardH}">
        <foreignObject width="100%" height="100%">
          <div xmlns="http://www.w3.org/1999/xhtml" style="margin:0;padding:0;">
            <style>${katexCss}\n${QB_TYPESET_CARD_CSS}</style>
            ${cardXhtml}
          </div>
        </foreignObject>
      </svg>`;
      const svgUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svgMarkup)}`;
      const rasterImg = await new Promise((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error('SVG foreignObject rasterize error'));
        el.src = svgUrl;
      });
      const dpr = 2;
      const outCanvas = document.createElement('canvas');
      outCanvas.width = cardW * dpr;
      outCanvas.height = cardH * dpr;
      const outCtx = outCanvas.getContext('2d');
      outCtx.scale(dpr, dpr);
      outCtx.drawImage(rasterImg, 0, 0, cardW, cardH);
      return { dataUrl: outCanvas.toDataURL('image/png'), logicalWidth: cardW, logicalHeight: cardH };
    } catch (_) {
      return await buildFallbackQuestionCardPng(question, maxCssWidth);
    } finally {
      host.remove();
    }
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

  async function placeQuestionCardOnCanvas({ auto = false } = {}) {
    const q = state.board && state.board.question;
    if (!q || !state.editor || !window.jsdraw) return false;
    const token = state.autoPlaceToken;
    const stageW = els.canvasStage ? (els.canvasStage.clientWidth || 1000) : 1000;
    const hasDiagrams = extractVisibleQuestionMedia(q).length > 0;
    const maxCap = hasDiagrams ? 760 : 700;
    const targetWidth = Math.max(460, Math.min(maxCap, stageW - 88));

    try {
      const rendered = await renderQuestionCardImage(q, targetWidth);
      if (!rendered || !rendered.dataUrl) return false;
      if (auto && (token !== state.autoPlaceToken || !state.editor || state.editor.image.getAllElements().length > 0)) {
        return false;
      }

      const img = await new Promise((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error('题卡图像装载失败'));
        el.src = rendered.dataUrl;
      });
      if (auto && (token !== state.autoPlaceToken || !state.editor || state.editor.image.getAllElements().length > 0)) {
        return false;
      }

      const jd = window.jsdraw;
      const vp = state.editor.viewport;
      const leftScreen = Math.max(24, Math.round((stageW - rendered.logicalWidth) / 2));
      const topScreen = 64;
      const worldTopLeft = vp.screenToCanvas(jd.Vec2.of(leftScreen, topScreen));
      const vpScale = typeof vp.getScaleFactor === 'function' ? (vp.getScaleFactor() || 1) : 1;
      const imgScale = rendered.logicalWidth / (Math.max(1, img.naturalWidth || img.width) * vpScale);
      const transform = jd.Mat33.translation(worldTopLeft).rightMul(jd.Mat33.scaling2D(imgScale));
      const comp = await jd.ImageComponent.fromImage(img, transform);
      const addCmd = state.editor.image.addElement(comp);

      if (auto) {
        state.suppressCommandEvents = true;
        try {
          state.editor.dispatchNoAnnounce(addCmd, false);
        } finally {
          state.suppressCommandEvents = false;
        }
        if (els.stampQuestionBtn) els.stampQuestionBtn.textContent = '再贴一份';
        // 静默持久化初始题卡布局并记为已放置，保持「无未保存红点」与「0 笔书写计数」
        void saveCurrentBoard({ silent: true, markQuestionPlaced: true });
      } else {
        state.editor.dispatch(addCmd);
        if (els.stampQuestionBtn) els.stampQuestionBtn.textContent = '再贴一份';
        showToast('已将题卡贴入当前视野顶部，可用钢笔批注或套索移动', 'success');
      }
      return true;
    } catch (err) {
      if (!auto) showToast(err.message || '题卡贴入白板失败', 'error');
      return false;
    }
  }

  // ------------------------- 保存与载入 -------------------------

  function scheduleAutoSave() {
    clearTimeout(state.saveTimer);
    state.saveTimer = setTimeout(() => {
      void saveCurrentBoard({ silent: true });
    }, 1800);
  }

  async function saveCurrentBoard({ silent = false, markQuestionPlaced = false } = {}) {
    if (!state.board || !state.editor) return false;
    if (state.saving) return false;
    clearTimeout(state.saveTimer);
    state.saving = true;
    setSaveBadge('正在保存…', 'dirty');
    try {
      const svg = exportSvgText();
      const previewDataUrl = await exportCompositedPngDataUrl();
      const strokeCount = state.monitor ? state.monitor.telemetry().stroke_count : (state.board.stroke_count || 0);
      const body = {
        svg,
        preview_data_url: previewDataUrl,
        paper_style: state.paperStyle,
        stroke_count: strokeCount,
      };
      if (markQuestionPlaced) body.mark_question_placed = true;
      const data = await apiJson(`/api/whiteboards/${encodeURIComponent(state.board.id)}`, {
        method: 'PUT',
        body: JSON.stringify(body),
      });
      state.board = { ...state.board, ...data.board };
      state.dirty = false;
      setSaveBadge(markQuestionPlaced ? '已就绪' : '已自动保存', 'clean');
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
    const allMedia = extractVisibleQuestionMedia(question);

    allMedia.forEach((item, idx) => {
      const label = `贴入${item.label || `配图 ${idx + 1}`}`;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'wb-figure-chip';
      btn.title = '点击贴入白板，可直接在图上画辅助线';
      btn.innerHTML = `<img src="${escapeHtml(item.url)}" alt="${escapeHtml(label)}"><span>+ ${escapeHtml(label)}</span>`;
      btn.addEventListener('click', () => {
        void insertImageUrlOntoCanvas(item.url, label);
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
        paper_style: readPref(STORAGE_KEYS.paperStyle, 'blank'),
      }),
    });
    await hydrateBoard(data.board);
  }

  function cancelPendingPrethink() {
    clearTimeout(state.prethinkTimer);
    state.prethinkTimer = null;
    if (state.prethinkAbortController) {
      try {
        state.prethinkAbortController.abort();
      } catch (_) {
        /* ignore abort errors */
      }
      state.prethinkAbortController = null;
    }
  }

  function scheduleSilentPrethink(boardData) {
    cancelPendingPrethink();
    if (!boardData || !boardData.id || !boardData.publication_id) return;
    if (boardData.companion_state?.blackboard?.prethink?.ready) return;
    if (!state.companionApi?.api_ready || state.companionApi?.dual_mode === 'fast_only') return;

    const targetBoardId = boardData.id;
    // 2.5s 停留防抖：快速切题时不白耗慢脑额度；停下来审题时慢脑静默在后台做透存黑板，绝不主动开口
    state.prethinkTimer = setTimeout(() => {
      state.prethinkTimer = null;
      if (!state.board || state.board.id !== targetBoardId) return;
      if (!state.companionApi?.api_ready || state.companionApi?.dual_mode === 'fast_only') return;
      const controller = new AbortController();
      state.prethinkAbortController = controller;
      void fetch(`/api/whiteboards/${encodeURIComponent(targetBoardId)}/companion/prethink`, {
        method: 'POST',
        signal: controller.signal,
        headers: { 'X-QB-Request': '1', 'Content-Type': 'application/json' },
        body: '{}',
      })
        .then((resp) => resp.json().catch(() => ({})))
        .then((data) => {
          if (state.prethinkAbortController === controller) state.prethinkAbortController = null;
          if (data && data.ready && state.board && state.board.id === targetBoardId) {
            state.board.companion_state = state.board.companion_state || {};
            state.board.companion_state.blackboard = state.board.companion_state.blackboard || {};
            state.board.companion_state.blackboard.prethink = { ready: true };
          }
        })
        .catch(() => {
          if (state.prethinkAbortController === controller) state.prethinkAbortController = null;
        });
    }, 2500);
  }

  async function hydrateBoard(boardData) {
    state.autoPlaceToken += 1;
    cancelPendingPrethink();
    abortPendingDeepThink({ removeStallTip: false, silent: true });
    clearGesturePending();
    state.board = boardData;
    state.companionTurnId = Number(boardData.companion_state?.blackboard?.latest_turn_id || 0);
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
      applyPaperStyle(boardData.paper_style || 'blank', { persist: false, applyToEditor: true });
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
        // loadFrom 默认会把导出矩形居中缩放，若内容在常规 1:1 视口区域内，恢复 1:1 顶部对齐视野
        const loadedEls = typeof editor.image?.getAllElements === 'function' ? editor.image.getAllElements() : [];
        if (loadedEls.length > 0 && window.jsdraw.Mat33 && typeof editor.viewport?.resetTransform === 'function') {
          let minX = Infinity;
          let minY = Infinity;
          let maxX = -Infinity;
          let maxY = -Infinity;
          loadedEls.forEach((el) => {
            const b = typeof el.getBBox === 'function' ? el.getBBox() : null;
            if (!b) return;
            minX = Math.min(minX, b.x);
            minY = Math.min(minY, b.y);
            maxX = Math.max(maxX, b.x + b.w);
            maxY = Math.max(maxY, b.y + b.h);
          });
          const stageW = els.canvasStage ? (els.canvasStage.clientWidth || 1000) : 1000;
          const stageH = els.canvasStage ? (els.canvasStage.clientHeight || 800) : 800;
          if (maxX > -100 && minX < stageW * 1.4 && maxY > -100 && minY < stageH * 2) {
            editor.viewport.resetTransform(window.jsdraw.Mat33.identity);
            if (typeof editor.queueRerender === 'function') editor.queueRerender();
          }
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

    const elements = typeof editor.image?.getAllElements === 'function' ? editor.image.getAllElements() : [];
    const alreadyPlaced = Boolean(boardData.companion_state?.question_placed);
    const isFreshEmpty =
      !String(boardData.svg || '').trim() &&
      elements.length === 0 &&
      Number(boardData.stroke_count || 0) === 0 &&
      !boardData.has_preview &&
      !alreadyPlaced;
    if (els.stampQuestionBtn) {
      els.stampQuestionBtn.textContent = alreadyPlaced || elements.length > 0 || isFreshEmpty ? '再贴一份' : '贴入画布';
    }
    if (boardData.question && isFreshEmpty) {
      const expectedToken = state.autoPlaceToken;
      requestAnimationFrame(() => {
        if (state.autoPlaceToken === expectedToken) {
          void placeQuestionCardOnCanvas({ auto: true });
        }
      });
    }

    // 更新浏览器地址栏，刷新不丢当前白板
    try {
      const url = new URL(window.location.href);
      url.searchParams.set('board', boardData.id);
      window.history.replaceState({}, '', url.toString());
    } catch (_) {
      /* ignore history update errors */
    }
    scheduleSilentPrethink(boardData);
  }

  // ------------------------- 右侧伴学 Agent 逻辑 -------------------------

  function setCompanionMode(mode) {
    const normalized = state.monitor ? state.monitor.setMode(mode) : 'manual';
    writePref(STORAGE_KEYS.companionMode, normalized);
    els.companionModeSeg.querySelectorAll('button[data-mode]').forEach((btn) => {
      btn.classList.toggle('is-active', btn.dataset.mode === normalized);
    });
    updateRhythmUI();
    renderCompanionFeed();
    if (normalized === 'restrained') {
      if (!state.companionApi.api_ready) {
        showToast('已开启本地观察；请先在设置里配置伴学模型', 'info', 3400);
      } else {
        showToast('已开启自主伴学：你写顺时我保持静默，卡住或画 ? 时轻声提醒', 'success', 3200);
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
        if (state.companionBusyBrain === 'deep') {
          els.rhythmPhase.textContent = state.activeThinkingCaption || '正在仔细思考…';
        } else {
          els.rhythmPhase.textContent = '正在看一眼画布…';
        }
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
    let panelMood = 'calm';
    if (info.code === 'snoozed') {
      setCompanionDots('is-snoozed');
      panelMood = 'snoozed';
    } else if (state.companionBusy || state.pendingUser) {
      setCompanionDots('is-watching');
      panelMood = 'thinking';
    } else if (nodActive) {
      setCompanionDots('is-nod');
      panelMood = 'nod';
    } else if (hasUnreadCollapsed || state.spatialPins.length > 0) {
      setCompanionDots('is-tip');
      panelMood = 'tip';
    } else {
      setCompanionDots('is-calm');
    }
    if (els.companionPanel) els.companionPanel.dataset.mood = panelMood;
  }

  function abortPendingDeepThink({ removeStallTip = true, silent = false } = {}) {
    state.pendingUser = null;
    if (state.fastAbortController) {
      try {
        state.fastAbortController.abort();
      } catch (_) {
        /* ignore abort errors */
      }
      state.fastAbortController = null;
    }
    if (state.deepAbortController) {
      try {
        state.deepAbortController.abort();
      } catch (_) {
        /* ignore abort errors */
      }
      state.deepAbortController = null;
    }
    if (state.streamRafId) {
      cancelAnimationFrame(state.streamRafId);
      state.streamRafId = null;
      state.streamPendingTipId = '';
    }
    state.companionSeq += 1;
    if (removeStallTip) {
      state.companionTips = state.companionTips.filter((t) => !t.deepPending && !t.streaming);
    } else {
      state.companionTips.forEach((t) => {
        if (t.deepPending) t.deepPending = false;
        if (t.streaming) t.streaming = false;
      });
    }
    state.companionBusy = false;
    state.companionBusyBrain = '';
    state.activeThinkingCaption = '';
    if (state.monitor) state.monitor.setInFlight(false);
    if (!silent) {
      renderCompanionFeed();
      updateRhythmUI();
    }
  }

  function activePersonaKey() {
    const raw = String(state.companionApi?.persona || 'lively');
    return PERSONA_COPY[raw] ? raw : 'lively';
  }

  function syncPersonaUI() {
    const key = activePersonaKey();
    const copy = PERSONA_COPY[key] || PERSONA_COPY.lively;
    const customName = String(state.companionApi?.custom_persona_name || '').trim();
    const customPrompt = String(state.companionApi?.custom_persona_prompt || '').trim();
    const displayLabel = key === 'custom'
      ? (customName || state.companionApi?.persona_label || copy.label)
      : (state.companionApi?.persona_label || copy.label);
    if (els.personaPillText) {
      els.personaPillText.textContent = displayLabel;
    }
    if (els.companionPanel) {
      els.companionPanel.dataset.persona = key;
    }
    if (els.askInput) {
      els.askInput.placeholder = `跟${displayLabel}聊聊这题…`;
    }
    if (els.customPersonaPreview) {
      if (customPrompt) {
        const snippet = customPrompt.length > 24 ? `${customPrompt.slice(0, 24)}…` : customPrompt;
        els.customPersonaPreview.textContent = customName ? `${customName} · ${snippet}` : snippet;
      } else {
        els.customPersonaPreview.textContent = '写一句话，定制专属称呼和说话风格';
      }
    }
    const highlightKey = state.customPersonaEditing ? 'custom' : key;
    if (els.personaOptions) {
      els.personaOptions.querySelectorAll('button[data-persona]').forEach((btn) => {
        const active = btn.dataset.persona === highlightKey;
        btn.classList.toggle('is-active', active);
        btn.setAttribute('aria-checked', String(active));
      });
    }
    if (els.customPersonaBox) {
      const showBox = state.customPersonaEditing || key === 'custom';
      els.customPersonaBox.hidden = !showBox;
      if (showBox && document.activeElement !== els.customPersonaName && document.activeElement !== els.customPersonaPrompt) {
        if (els.customPersonaName && !els.customPersonaName.value && customName) {
          els.customPersonaName.value = customName;
        }
        if (els.customPersonaPrompt && !els.customPersonaPrompt.value && customPrompt) {
          els.customPersonaPrompt.value = customPrompt;
        }
      }
    }
  }

  function applyCompanionStatusUI(data) {
    state.companionApi = data || state.companionApi;
    syncPersonaUI();
    if (!data?.api_ready || !data?.vision_ready) {
      els.apiNotice.hidden = false;
      els.apiNoticeText.textContent = data?.api_ready ? '当前模型不支持看图' : '未配伴学模型';
      els.apiNotice.title = data?.reason || '请在「设置 → API 配置」中配置推理与伴学模型';
    } else {
      els.apiNotice.hidden = true;
    }
    renderCompanionFeed();
  }

  async function refreshCompanionApiStatus() {
    try {
      const data = await apiJson('/api/whiteboards/companion/status');
      applyCompanionStatusUI(data);
    } catch (_) {
      syncPersonaUI();
      els.apiNotice.hidden = true;
    }
  }

  function togglePersonaDrawer(forceOpen) {
    if (!els.personaPopover || !els.personaPill) return;
    const willOpen = typeof forceOpen === 'boolean' ? forceOpen : els.personaPopover.hidden;
    if (!willOpen) {
      state.customPersonaEditing = false;
    } else {
      if (els.customPersonaName) {
        els.customPersonaName.value = String(state.companionApi?.custom_persona_name || '');
      }
      if (els.customPersonaPrompt) {
        els.customPersonaPrompt.value = String(state.companionApi?.custom_persona_prompt || '');
      }
    }
    els.personaPopover.hidden = !willOpen;
    els.personaPill.setAttribute('aria-expanded', String(willOpen));
    if (willOpen) syncPersonaUI();
  }

  async function saveCustomPersona() {
    const name = String(els.customPersonaName?.value || '').trim();
    const prompt = String(els.customPersonaPrompt?.value || '').trim();
    if (!prompt) {
      showToast('请先用一句话描述想要的伴学性格或说话风格', 'info', 2600);
      if (els.customPersonaPrompt) els.customPersonaPrompt.focus();
      return;
    }
    if (els.saveCustomPersonaBtn) els.saveCustomPersonaBtn.disabled = true;
    try {
      const data = await apiJson('/api/whiteboards/companion/settings', {
        method: 'PUT',
        body: JSON.stringify({
          persona: 'custom',
          custom_persona_name: name,
          custom_persona_prompt: prompt,
        }),
      });
      state.customPersonaEditing = false;
      if (data.status) applyCompanionStatusUI(data.status);
      togglePersonaDrawer(false);
      renderCompanionFeed();
      showToast(`已切换伴学性格：${data.status?.persona_label || name || '自定义伙伴'}`, 'success', 2200);
    } catch (err) {
      showToast(err.message || '保存自定义性格失败', 'error', 3000);
    } finally {
      if (els.saveCustomPersonaBtn) els.saveCustomPersonaBtn.disabled = false;
    }
  }

  async function selectCompanionPersona(personaKey) {
    if (!PERSONA_COPY[personaKey]) return;
    if (personaKey === 'custom') {
      state.customPersonaEditing = true;
      if (els.customPersonaName && !els.customPersonaName.value) {
        els.customPersonaName.value = String(state.companionApi?.custom_persona_name || '');
      }
      if (els.customPersonaPrompt && !els.customPersonaPrompt.value) {
        els.customPersonaPrompt.value = String(state.companionApi?.custom_persona_prompt || '');
      }
      syncPersonaUI();
      if (els.customPersonaPrompt) {
        (els.customPersonaName && !els.customPersonaName.value ? els.customPersonaName : els.customPersonaPrompt).focus();
      }
      return;
    }
    state.customPersonaEditing = false;
    const prev = activePersonaKey();
    const prevLabel = state.companionApi.persona_label;
    state.companionApi.persona = personaKey;
    state.companionApi.persona_label = PERSONA_COPY[personaKey].label;
    syncPersonaUI();
    togglePersonaDrawer(false);
    renderCompanionFeed();
    try {
      const data = await apiJson('/api/whiteboards/companion/settings', {
        method: 'PUT',
        body: JSON.stringify({ persona: personaKey }),
      });
      if (data.status) applyCompanionStatusUI(data.status);
      showToast(`已切换伴学性格：${PERSONA_COPY[personaKey].label}`, 'success', 2000);
    } catch (err) {
      state.companionApi.persona = prev;
      state.companionApi.persona_label = prevLabel || PERSONA_COPY[prev].label;
      syncPersonaUI();
      renderCompanionFeed();
      showToast(err.message || '切换伴学性格失败', 'error', 3000);
    }
  }

  function clearGesturePending() {
    const g = state.gestureTracker;
    if (!g) return;
    clearTimeout(g.pendingTimer);
    g.pendingTimer = null;
    clearTimeout(g.askChipTimer);
    g.askChipTimer = null;
    if (g.askChipEl) {
      g.askChipEl.remove();
      g.askChipEl = null;
    }
    g.lastStroke = null;
    g.points = [];
    g.pointerId = null;
  }

  function clearManualGestureChip() {
    const g = state.gestureTracker;
    if (!g) return;
    clearTimeout(g.askChipTimer);
    g.askChipTimer = null;
    if (g.askChipEl) {
      g.askChipEl.remove();
      g.askChipEl = null;
    }
  }

  function showGestureRipple(screenX, screenY) {
    if (!els.pinLayer) return;
    const ring = document.createElement('div');
    ring.className = 'wb-gesture-ripple';
    ring.style.left = `${Math.round(screenX)}px`;
    ring.style.top = `${Math.round(screenY)}px`;
    els.pinLayer.appendChild(ring);
    setTimeout(() => ring.remove(), 1200);
  }

  function showManualGestureAskChip(screenX, screenY, gesture) {
    if (!els.pinLayer) return;
    clearManualGestureChip();
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'wb-gesture-ask-chip';
    chip.style.left = `${Math.round(Math.max(76, Math.min((els.canvasStage?.clientWidth || 800) - 76, screenX)))}px`;
    chip.style.top = `${Math.round(Math.max(92, screenY))}px`;
    chip.innerHTML = '<span>?</span><span>问伴学这里</span>';
    chip.addEventListener('pointerdown', (evt) => evt.stopPropagation());
    chip.addEventListener('click', (evt) => {
      evt.stopPropagation();
      clearManualGestureChip();
      toggleCompanionPanel(true);
      void requestCompanionCheck({ trigger: 'gesture_question', hintLevel: 1, gesture });
    });
    els.pinLayer.appendChild(chip);
    state.gestureTracker.askChipEl = chip;
    state.gestureTracker.askChipTimer = setTimeout(() => clearManualGestureChip(), 8500);
  }

  function setupQuestionMarkGestureTracker() {
    if (!els.canvasHost || !window.WhiteboardCompanion?.analyzeStroke) return;
    const tracker = state.gestureTracker;
    const getRelPos = (evt) => {
      const rect = els.canvasStage.getBoundingClientRect();
      return { x: evt.clientX - rect.left, y: evt.clientY - rect.top };
    };

    els.canvasHost.addEventListener('pointerdown', (evt) => {
      clearTimeout(tracker.pendingTimer);
      tracker.pendingTimer = null;
      clearManualGestureChip();
      if (!String(state.activeTool || '').startsWith('pen-')) return;
      if (evt.pointerType === 'mouse' && evt.button !== 0) return;
      tracker.pointerId = evt.pointerId;
      tracker.points = [getRelPos(evt)];
    }, { passive: true });

    els.canvasHost.addEventListener('pointermove', (evt) => {
      if (tracker.pointerId === null || evt.pointerId !== tracker.pointerId) return;
      const pt = getRelPos(evt);
      const prev = tracker.points[tracker.points.length - 1];
      if (!prev || Math.hypot(pt.x - prev.x, pt.y - prev.y) >= 3) {
        tracker.points.push(pt);
        if (tracker.points.length > 240) tracker.points.shift();
      }
    }, { passive: true });

    const finishStroke = (evt) => {
      if (tracker.pointerId === null || evt.pointerId !== tracker.pointerId) return;
      const pt = getRelPos(evt);
      tracker.points.push(pt);
      const points = tracker.points;
      tracker.pointerId = null;
      tracker.points = [];

      const now = Date.now();
      const analyzed = window.WhiteboardCompanion.analyzeStroke(points, now);
      if (!analyzed) return;

      const detected = window.WhiteboardCompanion.detectQuestionMarkGesture(tracker.lastStroke, analyzed);
      if (detected) {
        tracker.lastStroke = null;
        const stageW = els.canvasStage.clientWidth || 1000;
        const stageH = els.canvasStage.clientHeight || 600;
        const normX = Math.round(Math.max(24, Math.min(976, (detected.centerX / stageW) * 1000)));
        const normY = Math.round(Math.max(24, Math.min(976, (detected.centerY / stageH) * 1000)));
        const gesture = { kind: 'question_mark', x: normX, y: normY };

        showGestureRipple(detected.centerX, detected.centerY);

        const isAutoMode = Boolean(state.monitor && state.monitor.getMode() === 'restrained');
        const hasAnyBrain = Boolean(state.companionApi.api_ready || state.companionApi.fast_brain?.ready);
        if (isAutoMode && hasAnyBrain && now - tracker.lastTriggeredAt >= 4000) {
          if (els.rhythmPhase) els.rhythmPhase.textContent = '收到你的小问号…';
          clearTimeout(tracker.pendingTimer);
          tracker.pendingTimer = setTimeout(() => {
            tracker.pendingTimer = null;
            tracker.lastTriggeredAt = Date.now();
            toggleCompanionPanel(true);
            void requestCompanionCheck({ trigger: 'gesture_question', hintLevel: 1, gesture });
          }, 850);
        } else {
          showManualGestureAskChip(detected.centerX, detected.centerY, gesture);
        }
        return;
      }
      tracker.lastStroke = analyzed;
    };

    els.canvasHost.addEventListener('pointerup', finishStroke, { passive: true });
    els.canvasHost.addEventListener('pointercancel', () => {
      tracker.pointerId = null;
      tracker.points = [];
    }, { passive: true });
  }

  function buddyAvatarMarkup(size = 26) {
    return [
      `<svg class="wb-buddy-svg" viewBox="0 0 48 48" width="${size}" height="${size}" fill="none" aria-hidden="true">`,
      '  <path class="wb-buddy-stem" d="M24 13.5C24 9.5 25.8 7 27.6 5.8" stroke="#166534" stroke-width="2.4" stroke-linecap="round"/>',
      '  <path class="wb-buddy-leaf" d="M25.6 10.6C27.2 4.6 34.4 3.4 37.8 6.8C35.8 11.4 30.2 13.2 25.6 10.6Z" fill="#22B573"/>',
      '  <path d="M27.4 9.8C30 8.6 32.8 7.7 35.4 7.2" stroke="#D1FAE5" stroke-width="1.2" stroke-linecap="round"/>',
      '  <circle class="wb-buddy-body" cx="24" cy="27.5" r="15.8" fill="#FF842D"/>',
      '  <ellipse cx="18.2" cy="19.6" rx="5.2" ry="2.7" transform="rotate(-24 18.2 19.6)" fill="#FFF4E6" opacity="0.52"/>',
      '  <ellipse cx="15.2" cy="29.8" rx="2.7" ry="1.6" fill="#FF5A36" opacity="0.34"/>',
      '  <ellipse cx="32.8" cy="29.8" rx="2.7" ry="1.6" fill="#FF5A36" opacity="0.34"/>',
      '  <g class="wb-buddy-eyes">',
      '    <rect x="17.3" y="23.8" width="3.1" height="4.4" rx="1.55" fill="#2C1A0E"/>',
      '    <rect x="27.6" y="23.8" width="3.1" height="4.4" rx="1.55" fill="#2C1A0E"/>',
      '    <circle cx="18.3" cy="25.0" r="0.75" fill="#FFFFFF"/>',
      '    <circle cx="28.6" cy="25.0" r="0.75" fill="#FFFFFF"/>',
      '  </g>',
      '  <g class="wb-buddy-glasses">',
      '    <circle cx="18.9" cy="26.0" r="4.1" stroke="#3F2A1D" stroke-width="1.4" fill="rgba(255,255,255,0.18)"/>',
      '    <circle cx="29.1" cy="26.0" r="4.1" stroke="#3F2A1D" stroke-width="1.4" fill="rgba(255,255,255,0.18)"/>',
      '    <path d="M23.0 26.0H25.0" stroke="#3F2A1D" stroke-width="1.4"/>',
      '  </g>',
      '  <path class="wb-buddy-mouth" d="M21.0 31.3Q24 33.9 27.0 31.3" stroke="#2C1A0E" stroke-width="1.8" stroke-linecap="round"/>',
      '</svg>',
    ].join('');
  }

  function wrapWithBuddyAvatar(contentNode, { thinking = false } = {}) {
    const row = document.createElement('div');
    row.className = `wb-tip-row${thinking ? ' is-thinking' : ''}`;
    const avatar = document.createElement('div');
    avatar.className = 'wb-mini-avatar';
    avatar.setAttribute('aria-hidden', 'true');
    avatar.innerHTML = buddyAvatarMarkup(24);
    row.append(avatar, contentNode);
    return row;
  }

  function renderCompanionFeed() {
    const feed = els.companionFeed;
    if (!feed) return;
    const visibleTips = state.companionTips.filter((t) => !t.dismissed);
    feed.innerHTML = '';

    if (visibleTips.length === 0 && !state.solutionRevealed && !state.pendingUser) {
      const card = document.createElement('div');
      card.id = 'wbCalmEmpty';
      card.className = 'wb-calm-card';
      const isAutoMode = Boolean(state.monitor && state.monitor.getMode() === 'restrained');
      const pCopy = PERSONA_COPY[activePersonaKey()] || PERSONA_COPY.lively;
      const subText = isAutoMode ? pCopy.calmAuto : pCopy.calmManual;
      card.innerHTML = [
        `<div class="wb-calm-mascot" aria-hidden="true">${buddyAvatarMarkup(58)}</div>`,
        `<div class="wb-calm-title">${escapeHtml(pCopy.calmTitle)}</div>`,
        `<div id="wbCalmSub" class="wb-calm-sub">${escapeHtml(subText)}</div>`,
      ].join('');
      const starters = document.createElement('div');
      starters.className = 'wb-starter-pills';
      const s1 = document.createElement('button');
      s1.type = 'button';
      s1.className = 'wb-starter-pill';
      s1.textContent = '这题从哪下手？';
      s1.addEventListener('click', () => {
        void requestCompanionCheck({ trigger: 'hint_step', hintLevel: 1 });
      });
      const s2 = document.createElement('button');
      s2.type = 'button';
      s2.className = 'wb-starter-pill is-sage';
      s2.textContent = '先看一眼画布';
      s2.addEventListener('click', () => {
        void requestCompanionCheck({ trigger: 'manual_check', hintLevel: 1 });
      });
      starters.append(s1, s2);
      card.appendChild(starters);
      feed.appendChild(card);
      return;
    }

    visibleTips.forEach((tip, tipIdx) => {
      const isLatestTip = tipIdx === visibleTips.length - 1;
      if (tip.user_message) {
        const userBubble = document.createElement('div');
        userBubble.className = 'wb-msg-user';
        userBubble.textContent = tip.user_message;
        feed.appendChild(userBubble);
      }

      const card = document.createElement('article');
      const isCelebrate = tip.action === 'celebrate_wrap' || tip.status === 'completed';
      const statusCls = isCelebrate
        ? 'is-celebrate'
        : tip.status === 'minor_slip'
          ? 'is-minor_slip'
          : tip.urgency === 'nudge'
            ? 'is-nudge'
            : '';
      card.className = `wb-tip-card ${statusCls}${tip.collapsed ? ' is-collapsed' : ''}${tip.deepPending ? ' is-thinking' : ''}${tip.streaming ? ' is-streaming' : ''}`;
      card.dataset.tipId = tip.id;

      if (tip.collapsed) {
        const row = document.createElement('div');
        row.className = 'wb-tip-collapsed-row';
        const preview = document.createElement('span');
        preview.className = 'wb-tip-collapsed-text';
        renderMathText(preview, tip.headline || '有个小想法，要听听吗？');
        row.appendChild(preview);
        card.appendChild(row);

        const actions = document.createElement('div');
        actions.className = 'wb-tip-actions';
        const expandBtn = document.createElement('button');
        expandBtn.type = 'button';
        expandBtn.className = 'wb-inline-chip is-primary';
        expandBtn.textContent = '听听看';
        expandBtn.addEventListener('click', () => {
          tip.collapsed = false;
          renderCompanionFeed();
          updateRhythmUI();
        });
        const dismissBtn = document.createElement('button');
        dismissBtn.type = 'button';
        dismissBtn.className = 'wb-inline-chip is-quiet';
        dismissBtn.textContent = '我再想想';
        dismissBtn.addEventListener('click', () => {
          tip.dismissed = true;
          if (state.monitor) state.monitor.snooze(5 * 60_000);
          renderCompanionFeed();
          updateRhythmUI();
        });
        actions.append(expandBtn, dismissBtn);
        card.appendChild(actions);
        feed.appendChild(wrapWithBuddyAvatar(card));
        return;
      }

      const body = document.createElement('div');
      body.className = 'wb-tip-body';
      const msgText = String(tip.suggestion || tip.headline || '').trim();
      const sg = document.createElement('div');
      sg.className = 'wb-stream-text';
      if (tip.streaming) {
        renderStreamingText(sg, tip.suggestion || '');
      } else {
        renderMathText(sg, msgText);
      }
      body.appendChild(sg);

      if (tip.deepPending && !tip.streaming) {
        const waitBar = document.createElement('div');
        waitBar.className = 'wb-thinking-indicator';
        waitBar.innerHTML = `<span class="wb-thinking-dots" aria-hidden="true"><i></i><i></i><i></i></span><span>${escapeHtml(tip.thinkingCaption || '思考中…')}</span>`;
        body.appendChild(waitBar);
      }

      const lv = Number(tip.hint_level || 1);
      const actions = document.createElement('div');
      actions.className = 'wb-tip-actions';
      if (tip.streaming) {
        /* streaming in progress: hold action chips until final done */
      } else if (tip.isGreetingCheck && !tip.deepPending) {
        const helpBtn = document.createElement('button');
        helpBtn.type = 'button';
        helpBtn.className = 'wb-inline-chip is-primary';
        helpBtn.textContent = '给点方向';
        helpBtn.addEventListener('click', () => {
          tip.isGreetingCheck = false;
          void requestCompanionCheck({ trigger: 'hint_step', hintLevel: 1 });
        });
        const laterBtn = document.createElement('button');
        laterBtn.type = 'button';
        laterBtn.className = 'wb-inline-chip is-quiet';
        laterBtn.textContent = '我再想想';
        laterBtn.addEventListener('click', () => {
          tip.isGreetingCheck = false;
          renderCompanionFeed();
        });
        actions.append(helpBtn, laterBtn);
      } else if (isCelebrate) {
        if (state.board && state.board.publication_id) {
          const saveImgBtn = document.createElement('button');
          saveImgBtn.type = 'button';
          saveImgBtn.className = 'wb-inline-chip is-primary';
          saveImgBtn.textContent = '存为解析图';
          saveImgBtn.addEventListener('click', () => { void saveAsSolutionImage(); });
          actions.appendChild(saveImgBtn);
        }
        if (state.questionIndex < state.questionQueue.length - 1) {
          const nextBtn = document.createElement('button');
          nextBtn.type = 'button';
          nextBtn.className = 'wb-inline-chip';
          nextBtn.textContent = '下一题 ›';
          nextBtn.addEventListener('click', () => {
            state.questionIndex += 1;
            void openOrCreateForQuestion(state.questionQueue[state.questionIndex]);
          });
          actions.appendChild(nextBtn);
        }
      } else if (isLatestTip && lv < 4 && !tip.isLocalSystem && !tip.deepPending && !tip.wasGreeting) {
        const nextLv = Math.min(4, Math.max(lv + 1, Number(tip.next_hint_level || lv + 1)));
        const deeperBtn = document.createElement('button');
        deeperBtn.type = 'button';
        deeperBtn.className = 'wb-inline-chip is-quiet';
        deeperBtn.textContent = '再点拨一步 ›';
        deeperBtn.addEventListener('click', () => {
          void requestCompanionCheck({ trigger: 'hint_step', hintLevel: nextLv });
        });
        actions.appendChild(deeperBtn);
      }

      card.appendChild(body);
      if (actions.childElementCount > 0) card.appendChild(actions);
      feed.appendChild(wrapWithBuddyAvatar(card, { thinking: Boolean(tip.deepPending || tip.streaming) }));
    });

    if (state.pendingUser) {
      // 乐观上屏：点发送的瞬间就显示用户气泡与「正在输入」，不必等截图与模型返回
      const pendingBubble = document.createElement('div');
      pendingBubble.className = 'wb-msg-user';
      pendingBubble.textContent = state.pendingUser.text;
      feed.appendChild(pendingBubble);
      const typing = document.createElement('div');
      typing.className = 'wb-typing-bubble';
      typing.setAttribute('aria-label', '正在输入');
      typing.innerHTML = '<span class="wb-thinking-dots" aria-hidden="true"><i></i><i></i><i></i></span>';
      feed.appendChild(wrapWithBuddyAvatar(typing, { thinking: true }));
    }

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

  function hasBalancedInlineMath(text) {
    const str = String(text || '');
    if (!str.includes('$')) return false;
    let count = 0;
    for (let i = 0; i < str.length; i += 1) {
      if (str[i] === '\\') {
        i += 1;
        continue;
      }
      if (str[i] === '$') count += 1;
    }
    return count >= 2 && count % 2 === 0;
  }

  function renderStreamingText(container, text) {
    if (!container) return;
    const content = String(text || '');
    if (content && hasBalancedInlineMath(content)) {
      renderMathText(container, content);
    } else {
      container.textContent = content;
      container.style.whiteSpace = 'pre-wrap';
    }
    const caret = document.createElement('span');
    caret.className = 'wb-stream-caret';
    caret.setAttribute('aria-hidden', 'true');
    container.appendChild(caret);
  }

  function scheduleStreamingTipPaint(tip) {
    if (!tip) return;
    if (typeof tip.streamTarget !== 'string') {
      tip.streamTarget = String(tip.suggestion || '');
    }
    const reducedMotion = Boolean(
      window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches,
    );
    state.streamPendingTipId = tip.id;
    if (state.streamRafId) return;

    const stepFrame = () => {
      state.streamRafId = null;
      const targetId = state.streamPendingTipId;
      const activeTip = state.companionTips.find((item) => item.id === targetId);
      if (!activeTip || !activeTip.streaming || !els.companionFeed) {
        state.streamPendingTipId = '';
        return;
      }
      const target = String(activeTip.streamTarget || '');
      const current = String(activeTip.suggestion || '');
      if (current.length < target.length) {
        const remaining = target.length - current.length;
        const step = reducedMotion ? remaining : Math.max(1, Math.min(8, Math.ceil(remaining / 8)));
        activeTip.suggestion = target.slice(0, current.length + step);
      }
      const card = els.companionFeed.querySelector(`.wb-tip-card[data-tip-id="${targetId}"]`);
      const textEl = card ? card.querySelector('.wb-stream-text') : null;
      if (textEl) {
        renderStreamingText(textEl, activeTip.suggestion || '');
        els.companionFeed.scrollTop = els.companionFeed.scrollHeight;
      } else {
        renderCompanionFeed();
      }
      if ((activeTip.suggestion || '').length < target.length) {
        state.streamRafId = requestAnimationFrame(stepFrame);
      } else {
        state.streamPendingTipId = '';
        if (typeof activeTip._onStreamDrain === 'function') {
          const cb = activeTip._onStreamDrain;
          activeTip._onStreamDrain = null;
          cb();
        }
      }
    };

    state.streamRafId = requestAnimationFrame(stepFrame);
  }

  function waitForStreamReveal(tip, finalText, { maxWaitMs = 420 } = {}) {
    if (!tip || !tip.streaming) return Promise.resolve();
    const target = String(finalText || tip.streamTarget || tip.suggestion || '');
    tip.streamTarget = target;
    if ((tip.suggestion || '').length >= target.length) return Promise.resolve();
    scheduleStreamingTipPaint(tip);
    return new Promise((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        tip._onStreamDrain = null;
        resolve();
      };
      tip._onStreamDrain = finish;
      setTimeout(finish, maxWaitMs);
    });
  }

  async function requestCompanionCheck({
    trigger = 'manual_check',
    hintLevel = 1,
    userMessage = '',
    blankPrompt = false,
    gesture = null,
  } = {}) {
    if (!state.board) return;
    const isAuto = trigger.startsWith('auto_');
    if (isAuto && state.companionBusy) return;
    const dualMode = state.companionApi.dual_mode || 'dual';
    const fastReady = Boolean(state.companionApi.fast_brain?.ready);
    const deepReady = Boolean(state.companionApi.deep_brain?.ready);
    if (isAuto && !state.companionApi.api_ready && !fastReady) return;
    // Barge-In：正在流式输出或深度思考时用户主动发新提问/点按钮，立刻中断旧轮次
    if (!isAuto && state.companionBusy) {
      abortPendingDeepThink({ removeStallTip: state.companionBusyBrain === 'deep' });
    }

    const seq = ++state.companionSeq;
    const turnId = ++state.companionTurnId;
    const boardId = state.board.id;
    const firstBrain = (dualMode === 'deep_only' || !fastReady) ? 'deep' : 'fast';
    if (userMessage && !isAuto) {
      state.pendingUser = { seq, text: userMessage };
      renderCompanionFeed();
    }
    const clearPendingUser = () => {
      if (state.pendingUser && state.pendingUser.seq === seq) {
        state.pendingUser = null;
        renderCompanionFeed();
      }
    };

    const fastController = new AbortController();
    state.fastAbortController = fastController;
    state.companionBusy = true;
    state.companionBusyBrain = firstBrain;
    state.activeThinkingCaption = '';
    if (state.monitor) state.monitor.setInFlight(true);
    if (!isAuto && state.monitor && typeof state.monitor.extendBudget === 'function') {
      const b = state.monitor.budgetInfo ? state.monitor.budgetInfo() : null;
      if (b && b.exhausted) state.monitor.extendBudget(5);
    }
    updateRhythmUI();

    let handoffStarted = false;
    let tip = null;
    const tipId = `${Date.now()}-${seq}`;
    try {
      const captureInfo = await captureViewportSnapshotForCompanion();
      const snapshot = captureInfo.dataUrl;
      const previousSnapshot = state.lastCheckedSnapshot || '';
      const telemetry = state.monitor ? state.monitor.telemetry(Date.now()) : {};

      const data = await apiStreamCompanion(
        `/api/whiteboards/${encodeURIComponent(boardId)}/companion/check`,
        {
          trigger,
          hint_level: hintLevel,
          brain: firstBrain,
          turn_id: turnId,
          user_message: userMessage,
          gesture,
          snapshot_data_url: snapshot,
          previous_snapshot_data_url: firstBrain === 'deep' ? previousSnapshot : '',
          telemetry,
        },
        {
          signal: fastController.signal,
          onThinking: (caption) => {
            if (seq !== state.companionSeq) return;
            state.activeThinkingCaption = caption;
            updateRhythmUI();
          },
          onDelta: (piece) => {
            if (seq !== state.companionSeq || !state.board || state.board.id !== boardId) return;
            if (!tip) {
              const firstChars = piece.slice(0, 2);
              tip = {
                id: tipId,
                trigger,
                brain: firstBrain,
                action: 'soft_whisper',
                hint_level: hintLevel,
                status: 'on_track',
                urgency: 'gentle',
                detected_stage: '沟通中',
                headline: '',
                suggestion: firstChars,
                streamTarget: piece,
                streaming: true,
                deepPending: false,
                thinkingCaption: '',
                isGreetingCheck: false,
                wasGreeting: false,
                next_hint_level: Math.min(4, hintLevel + 1),
                user_message: userMessage,
                collapsed: false,
                dismissed: false,
              };
              if (state.pendingUser && state.pendingUser.seq === seq) state.pendingUser = null;
              state.companionTips.push(tip);
              renderCompanionFeed();
              updateRhythmUI();
              if (piece.length > firstChars.length) scheduleStreamingTipPaint(tip);
            } else {
              tip.streamTarget = `${tip.streamTarget ?? tip.suggestion ?? ''}${piece}`;
              scheduleStreamingTipPaint(tip);
            }
          },
        },
      );
      if (state.fastAbortController === fastController) state.fastAbortController = null;
      if (seq !== state.companionSeq || !state.board || state.board.id !== boardId) return;

      const now = Date.now();
      if (state.monitor) {
        state.monitor.markChecked(now, { countAsBlankPrompt: blankPrompt, isAuto });
      }

      const res = data.result || {};
      const shouldHandoff = Boolean(
        firstBrain === 'fast' &&
        dualMode === 'dual' &&
        deepReady &&
        !data.skipped &&
        res.need_deep === true,
      );
      const thinkingCaption = String(res.thinking_caption || '').trim() || '思考中…';

      if (!shouldHandoff && snapshot) {
        state.lastCheckedSnapshot = await downscaleDataUrl(snapshot, 720);
      }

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
      if (data.skipped) {
        if (tip) {
          state.companionTips = state.companionTips.filter((t) => t.id !== tip.id);
          renderCompanionFeed();
        }
        return;
      }

      if (typeof res.progress_percent === 'number' && res.progress_percent > 0) {
        setProgressPercent(res.progress_percent);
      }

      const action = String(res.action || (res.should_speak ? 'soft_whisper' : 'stay_silent'));

      if (action === 'stay_silent' && !res.should_speak && !shouldHandoff) {
        if (tip) {
          state.companionTips = state.companionTips.filter((t) => t.id !== tip.id);
          renderCompanionFeed();
        }
        return;
      }

      if (action === 'quiet_nod' && !res.should_speak && !shouldHandoff) {
        if (tip) {
          state.companionTips = state.companionTips.filter((t) => t.id !== tip.id);
          renderCompanionFeed();
        }
        state.quietNodText = String(res.headline || '思路很稳').slice(0, 12);
        state.quietNodUntil = Date.now() + 8_000;
        updateRhythmUI();
        return;
      }

      const hasCardText = Boolean(res.suggestion || res.headline);
      if ((res.should_speak || shouldHandoff) && hasCardText) {
        const finalCollapsed = shouldHandoff
          ? false
          : window.WhiteboardCompanion.shouldStartCollapsed({
              trigger,
              action,
              status: res.status || 'on_track',
              urgency: res.urgency || 'gentle',
            });
        if (tip) {
          const finalText = res.suggestion || (res.pin && res.pin.note) || res.headline || tip.suggestion;
          if (tip.streaming && !finalCollapsed) {
            await waitForStreamReveal(tip, finalText);
            if (seq !== state.companionSeq || !state.board || state.board.id !== boardId) return;
          }
          tip.streaming = false;
          tip.streamTarget = finalText;
          tip.action = action;
          tip.status = res.status || 'on_track';
          tip.urgency = res.urgency || 'gentle';
          tip.detected_stage = res.detected_stage || '';
          tip.headline = res.headline || '';
          tip.suggestion = finalText;
          tip.deepPending = shouldHandoff;
          tip.thinkingCaption = shouldHandoff ? thinkingCaption : '';
          tip.isGreetingCheck = Boolean(trigger === 'gesture_question' && firstBrain === 'fast' && !shouldHandoff);
          tip.wasGreeting = Boolean(trigger === 'gesture_question' && firstBrain === 'fast' && !shouldHandoff);
          tip.next_hint_level = Math.min(4, Math.max(hintLevel + 1, Number(res.next_hint_level || hintLevel + 1)));
          tip.collapsed = finalCollapsed;
        } else {
          tip = {
            id: tipId,
            trigger,
            brain: firstBrain,
            action,
            hint_level: hintLevel,
            status: res.status || 'on_track',
            urgency: res.urgency || 'gentle',
            detected_stage: res.detected_stage || '',
            headline: res.headline || '',
            suggestion: res.suggestion || (res.pin && res.pin.note) || res.headline || '',
            streaming: false,
            deepPending: shouldHandoff,
            thinkingCaption: shouldHandoff ? thinkingCaption : '',
            isGreetingCheck: Boolean(trigger === 'gesture_question' && firstBrain === 'fast' && !shouldHandoff),
            wasGreeting: Boolean(trigger === 'gesture_question' && firstBrain === 'fast' && !shouldHandoff),
            next_hint_level: Math.min(4, Math.max(hintLevel + 1, Number(res.next_hint_level || hintLevel + 1))),
            user_message: userMessage,
            collapsed: finalCollapsed,
            dismissed: false,
          };
          if (state.pendingUser && state.pendingUser.seq === seq) state.pendingUser = null;
          state.companionTips.push(tip);
        }
        renderCompanionFeed();
      }

      if (res.pin && res.pin.note) {
        addSpatialPin(res.pin, captureInfo, hasCardText ? tipId : '');
      }
      updateRhythmUI();

      // Stage 2：快脑判断需要认真推演时，后台无缝接力推理脑并流式升级卡片（支持 Barge-In 打断与过期丢弃）
      if (shouldHandoff) {
        handoffStarted = true;
        state.companionBusyBrain = 'deep';
        state.activeThinkingCaption = thinkingCaption;
        state.deepStartedStrokeCount = Number(
          state.monitor ? state.monitor.telemetry(Date.now()).stroke_count : telemetry.stroke_count || 0,
        );
        const deepController = new AbortController();
        state.deepAbortController = deepController;
        updateRhythmUI();
        const fastSummary = String(res.suggestion || res.headline || '').trim();
        const deepFocus = String(res.deep_focus || '').trim();
        void (async () => {
          let deepStreamStarted = false;
          try {
            const deepData = await apiStreamCompanion(
              `/api/whiteboards/${encodeURIComponent(boardId)}/companion/check`,
              {
                trigger,
                hint_level: hintLevel,
                brain: 'deep',
                turn_id: turnId,
                deep_focus: deepFocus,
                user_message: userMessage,
                fast_reply: fastSummary,
                gesture,
                snapshot_data_url: snapshot,
                previous_snapshot_data_url: previousSnapshot,
                telemetry,
              },
              {
                signal: deepController.signal,
                onThinking: (caption) => {
                  if (seq !== state.companionSeq) return;
                  state.activeThinkingCaption = caption;
                  if (tip && tip.deepPending && !deepStreamStarted) {
                    tip.thinkingCaption = caption;
                  }
                  updateRhythmUI();
                },
                onDelta: (piece) => {
                  if (seq !== state.companionSeq || !state.board || state.board.id !== boardId) return;
                  if (!deepStreamStarted) {
                    deepStreamStarted = true;
                    const firstChars = piece.slice(0, 2);
                    if (tip) {
                      tip.brain = 'deep';
                      tip.deepPending = false;
                      tip.thinkingCaption = '';
                      tip.streaming = true;
                      tip.suggestion = firstChars;
                      tip.streamTarget = piece;
                      renderCompanionFeed();
                      if (piece.length > firstChars.length) scheduleStreamingTipPaint(tip);
                    } else {
                      tip = {
                        id: `${Date.now()}-${seq}-d`,
                        trigger,
                        brain: 'deep',
                        action: 'soft_whisper',
                        hint_level: hintLevel,
                        status: 'on_track',
                        urgency: 'gentle',
                        detected_stage: '推导中',
                        headline: '',
                        suggestion: firstChars,
                        streamTarget: piece,
                        streaming: true,
                        deepPending: false,
                        thinkingCaption: '',
                        isGreetingCheck: false,
                        next_hint_level: Math.min(4, hintLevel + 1),
                        user_message: userMessage,
                        collapsed: false,
                        dismissed: false,
                      };
                      state.companionTips.push(tip);
                      renderCompanionFeed();
                      if (piece.length > firstChars.length) scheduleStreamingTipPaint(tip);
                    }
                    updateRhythmUI();
                  } else if (tip) {
                    tip.streamTarget = `${tip.streamTarget ?? tip.suggestion ?? ''}${piece}`;
                    scheduleStreamingTipPaint(tip);
                  }
                },
              },
            );
            if (state.deepAbortController === deepController) state.deepAbortController = null;
            if (seq !== state.companionSeq || !state.board || state.board.id !== boardId) return;
            if (deepData.skipped) {
              if (tip) {
                tip.deepPending = false;
                tip.streaming = false;
                renderCompanionFeed();
              }
              return;
            }
            if (snapshot) {
              state.lastCheckedSnapshot = await downscaleDataUrl(snapshot, 720);
            }
            const deepRes = deepData.result || {};
            if (state.monitor && typeof state.monitor.applyAgentSchedule === 'function') {
              state.monitor.applyAgentSchedule(
                {
                  nextCheckInSeconds: deepRes.next_check_in_seconds,
                  wakeOn: deepRes.wake_on,
                  action: deepRes.action,
                },
                Date.now(),
              );
            }
            if (typeof deepRes.progress_percent === 'number' && deepRes.progress_percent > 0) {
              setProgressPercent(deepRes.progress_percent);
            }
            const deepAction = String(deepRes.action || 'soft_whisper');
            if (tip) {
              const deepFinalText = deepRes.should_speak
                ? (deepRes.suggestion || (deepRes.pin && deepRes.pin.note) || tip.suggestion)
                : tip.suggestion;
              if (tip.streaming) {
                await waitForStreamReveal(tip, deepFinalText);
                if (seq !== state.companionSeq || !state.board || state.board.id !== boardId) return;
              }
              tip.deepPending = false;
              tip.streaming = false;
              tip.streamTarget = deepFinalText;
              tip.thinkingCaption = '';
              tip.isGreetingCheck = false;
              if (deepRes.should_speak && (deepRes.suggestion || deepRes.headline)) {
                tip.brain = 'deep';
                tip.action = deepAction;
                tip.status = deepRes.status || tip.status;
                tip.urgency = deepRes.urgency || tip.urgency;
                tip.detected_stage = deepRes.detected_stage || tip.detected_stage;
                tip.headline = deepRes.headline || tip.headline;
                tip.suggestion = deepFinalText;
                tip.next_hint_level = Math.min(
                  4,
                  Math.max(hintLevel + 1, Number(deepRes.next_hint_level || hintLevel + 1)),
                );
              }
              renderCompanionFeed();
            } else if (deepRes.should_speak && (deepRes.suggestion || deepRes.headline)) {
              const newTipId = `${Date.now()}-${seq}-d`;
              state.companionTips.push({
                id: newTipId,
                trigger,
                brain: 'deep',
                action: deepAction,
                hint_level: hintLevel,
                status: deepRes.status || 'on_track',
                urgency: deepRes.urgency || 'gentle',
                detected_stage: deepRes.detected_stage || '',
                headline: deepRes.headline || '',
                suggestion: deepRes.suggestion || (deepRes.pin && deepRes.pin.note) || deepRes.headline || '',
                streaming: false,
                deepPending: false,
                thinkingCaption: '',
                isGreetingCheck: false,
                next_hint_level: Math.min(
                  4,
                  Math.max(hintLevel + 1, Number(deepRes.next_hint_level || hintLevel + 1)),
                ),
                user_message: userMessage,
                collapsed: window.WhiteboardCompanion.shouldStartCollapsed({
                  trigger,
                  action: deepAction,
                  status: deepRes.status || 'on_track',
                  urgency: deepRes.urgency || 'gentle',
                }),
                dismissed: false,
              });
              renderCompanionFeed();
            }
            if (deepRes.pin && deepRes.pin.note) {
              addSpatialPin(deepRes.pin, captureInfo, tip ? tip.id : '');
            }
          } catch (err) {
            if (err && err.name === 'AbortError') return;
            if (tip && seq === state.companionSeq) {
              tip.deepPending = false;
              tip.streaming = false;
              tip.thinkingCaption = '';
              renderCompanionFeed();
            }
          } finally {
            if (state.deepAbortController === deepController) state.deepAbortController = null;
            if (seq === state.companionSeq) {
              state.companionBusy = false;
              state.companionBusyBrain = '';
              state.activeThinkingCaption = '';
              if (state.monitor) state.monitor.setInFlight(false);
              updateRhythmUI();
            }
          }
        })();
      }
    } catch (err) {
      if (state.fastAbortController === fastController) state.fastAbortController = null;
      if (err && err.name === 'AbortError') return;
      if (tip) {
        tip.streaming = false;
        if (!String(tip.suggestion || '').trim()) {
          state.companionTips = state.companionTips.filter((t) => t.id !== tip.id);
        }
        renderCompanionFeed();
      }
      if (!isAuto) {
        showToast(err.message || '伴学助手暂时不可用', 'error', 3600);
      }
      if (state.monitor) state.monitor.markChecked(Date.now(), { countAsBlankPrompt: blankPrompt, isAuto });
    } finally {
      if (state.fastAbortController === fastController) state.fastAbortController = null;
      clearPendingUser();
      if (!handoffStarted && seq === state.companionSeq) {
        state.companionBusy = false;
        state.companionBusyBrain = '';
        state.activeThinkingCaption = '';
        if (state.monitor) state.monitor.setInFlight(false);
        updateRhythmUI();
      }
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
      if (els.questionBar && !els.questionBar.hidden && els.questionToggleBtn && els.questionToggleBtn.contains(target)) {
        hide();
        return;
      }
      if (els.personaPopover && !els.personaPopover.hidden && els.personaPill && els.personaPill.contains(target)) {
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
    document.addEventListener('click', () => hide(), true);
    document.addEventListener('scroll', () => hide(), true);
    window.addEventListener('blur', () => hide());
  }

  function setupResizer() {
    const rawSaved = readPref(STORAGE_KEYS.companionWidth, '');
    const savedWidth = rawSaved ? Number(rawSaved) : 308;
    const initialWidth = rawSaved === '266' ? 308 : savedWidth;
    if (Number.isFinite(initialWidth) && initialWidth >= 256 && initialWidth <= 460) {
      els.companionPanel.style.width = `${initialWidth}px`;
    }
    let dragging = false;
    els.resizer.addEventListener('pointerdown', (evt) => {
      dragging = true;
      els.resizer.classList.add('is-dragging');
      els.resizer.setPointerCapture(evt.pointerId);
    });
    els.resizer.addEventListener('pointermove', (evt) => {
      if (!dragging) return;
      const next = Math.max(256, Math.min(460, window.innerWidth - evt.clientX));
      els.companionPanel.style.width = `${Math.round(next)}px`;
    });
    const finish = () => {
      if (!dragging) return;
      dragging = false;
      els.resizer.classList.remove('is-dragging');
      writePref(STORAGE_KEYS.companionWidth, parseInt(els.companionPanel.style.width, 10) || 308);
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
      togglePersonaDrawer(false);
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
      togglePersonaDrawer(false);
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
      void placeQuestionCardOnCanvas({ auto: false });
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

    if (els.personaPill) {
      els.personaPill.addEventListener('click', (evt) => {
        evt.stopPropagation();
        togglePersonaDrawer();
      });
    }
    if (els.personaPopover) {
      els.personaPopover.addEventListener('click', (evt) => evt.stopPropagation());
    }
    if (els.personaOptions) {
      els.personaOptions.addEventListener('click', (evt) => {
        const btn = evt.target.closest('button[data-persona]');
        if (!btn) return;
        void selectCompanionPersona(btn.dataset.persona);
      });
    }
    if (els.saveCustomPersonaBtn) {
      els.saveCustomPersonaBtn.addEventListener('click', () => {
        void saveCustomPersona();
      });
    }
    if (els.customPersonaName) {
      els.customPersonaName.addEventListener('keydown', (evt) => {
        if (evt.isComposing || evt.keyCode === 229) return;
        if (evt.key === 'Enter') {
          evt.preventDefault();
          if (els.customPersonaPrompt && !String(els.customPersonaPrompt.value || '').trim()) {
            els.customPersonaPrompt.focus();
          } else {
            void saveCustomPersona();
          }
        }
      });
    }
    if (els.customPersonaPrompt) {
      els.customPersonaPrompt.addEventListener('keydown', (evt) => {
        if (evt.isComposing || evt.keyCode === 229) return;
        if (evt.key === 'Enter' && (evt.ctrlKey || evt.metaKey)) {
          evt.preventDefault();
          void saveCustomPersona();
        }
      });
    }

    els.revealSolutionBtn.addEventListener('click', () => {
      const q = state.board && state.board.question;
      if (q && q.has_reference_solution) {
        state.solutionRevealed = true;
        renderCompanionFeed();
      } else {
        void requestCompanionCheck({ trigger: 'hint_step', hintLevel: 4 });
      }
    });

    const autoGrowAskInput = () => {
      if (!els.askInput) return;
      els.askInput.style.height = 'auto';
      els.askInput.style.height = `${Math.min(92, Math.max(24, els.askInput.scrollHeight))}px`;
    };
    const sendQuestion = () => {
      const text = String(els.askInput.value || '').trim();
      if (!text) return;
      els.askInput.value = '';
      autoGrowAskInput();
      void requestCompanionCheck({ trigger: 'user_question', hintLevel: 2, userMessage: text });
    };
    els.askSendBtn.addEventListener('click', sendQuestion);
    els.askInput.addEventListener('input', autoGrowAskInput);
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
        togglePersonaDrawer(false);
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
    els.popoverArrow = $('wbPopoverArrow');
    els.popPen = $('wbPopPen');
    els.popColors = $('wbPopColors');
    els.popStrokePath = $('wbPopStrokePath');
    els.popSizeSlider = $('wbPopSizeSlider');
    els.popSizeValue = $('wbPopSizeValue');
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
    els.personaPill = $('wbPersonaPill');
    els.personaPillText = $('wbPersonaPillText');
    els.personaPopover = $('wbPersonaPopover');
    els.personaOptions = $('wbPersonaOptions');
    els.customPersonaPreview = $('wbCustomPersonaPreview');
    els.customPersonaBox = $('wbCustomPersonaBox');
    els.customPersonaName = $('wbCustomPersonaName');
    els.customPersonaPrompt = $('wbCustomPersonaPrompt');
    els.saveCustomPersonaBtn = $('wbSaveCustomPersonaBtn');
    els.progressFill = $('wbProgressFill');
    els.apiNotice = $('wbApiNotice');
    els.apiNoticeText = $('wbApiNoticeText');
    els.companionFeed = $('wbCompanionFeed');
    els.revealSolutionBtn = $('wbRevealSolutionBtn');
    els.askInput = $('wbAskInput');
    els.askSendBtn = $('wbAskSendBtn');
    els.tooltip = $('wbTooltip');
    els.toast = $('wbToast');

    state.monitor = window.WhiteboardCompanion.createCompanionMonitor({
      pauseAfterWriteMs: 10_000,
      cooldownMs: 22_000,
      minCooldownMs: 12_000,
      minStrokesForPause: 2,
    });
    state.palmReject = readPref(STORAGE_KEYS.palmReject, '0') === '1';
    state.paperStyle = readPref(STORAGE_KEYS.paperStyle, 'blank');
    setCompanionMode(readPref(STORAGE_KEYS.companionMode, 'manual'));
    toggleCompanionPanel(readPref(STORAGE_KEYS.companionOpen, '1') !== '0', { persist: false });

    setupGlobalTooltip();
    setupResizer();
    setupQuestionMarkGestureTracker();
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
