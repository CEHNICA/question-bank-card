/* ==========================================================================
 * 题有据 · 内置开源白板（js-draw MIT）与右侧克制型伴学 Agent 控制器
 * ========================================================================== */
// Ink engine loaded from /whiteboard-ink-engine.js (single source of truth)

(() => {
  'use strict';

  const wbPerf = window.WhiteboardPerf
    ? window.WhiteboardPerf.createPerfTracker({
        perfEnabled: new URLSearchParams(window.location.search).get('perf') === '1',
      })
    : {
        mark() {},
        resetForSwitch() {},
        report() { return { marks: {}, durations: {}, editorMounts: 0, editorReuses: 0, overBudget: [] }; },
        flushConsoleLog() {},
        recordEditorMount() {},
        recordEditorReuse() {},
        recordBackgroundSave() {},
        setCacheHit() {},
        setHydrateMode() {},
        setStrokeCount() {},
      };
  wbPerf.mark('wb:boot:start');
  window.__wbPerf = () => wbPerf.report();
  const boardCache = window.WhiteboardPerf ? window.WhiteboardPerf.createBoardCache() : null;
  const scheduleIdleTask = window.WhiteboardPerf
    ? window.WhiteboardPerf.scheduleIdleTask
    : (fn) => { const t = setTimeout(fn, 48); return () => clearTimeout(t); };

  const STORAGE_KEYS = {
    companionMode: 'tiyouju_wb_companion_mode_v1',
    companionWidth: 'tiyouju_wb_companion_width_v1',
    companionOpen: 'tiyouju_wb_companion_open_v1',
    palmReject: 'tiyouju_wb_palm_reject_v1',
    paperStyle: 'tiyouju_wb_paper_style_v1',
    penConfigs: 'tiyouju_wb_pen_configs_v2',
    laserConfig: 'tiyouju_wb_laser_config_v1',
    holdDelayMs: 'tiyouju_wb_hold_delay_ms_v1',
    pressureCurve: 'tiyouju_wb_pressure_curve_v1',
    velocityPressure: 'tiyouju_wb_velocity_pressure_v1',
    stylusLowLatencyMigrated: 'tiyouju_wb_stylus_low_latency_v1',
    cardFigureWidth: 'tiyouju_wb_card_figure_width_v1',
    activePenTool: 'tiyouju_wb_active_pen_v1',
    gridSnap: 'tiyouju_wb_grid_snap_v1',
    mouseInteractOnly: 'tiyouju_wb_mouse_interact_only_v1',
  };

  const CARD_LABEL_PREFIX = 'tiyouju-question-card';
  const CARD_FIGURE_WIDTH_MIN = 140;
  const CARD_FIGURE_WIDTH_MAX = 780;
  const CARD_FIGURE_WIDTH_DEFAULT = 280;
  const CARD_FIGURE_ROW_MAX = 340;
  const CARD_IMAGE_ONLY_WIDTH_MIN = 220;
  const CARD_IMAGE_ONLY_WIDTH_MAX = 960;
  const CARD_IMAGE_ONLY_WIDTH_DEFAULT = 560;
  const CARD_SCALE_MIN = 0.55;
  const CARD_SCALE_MAX = 2.4;
  const CARD_WIDTH_MIN = 260;
  const CARD_WIDTH_MAX = 2200;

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

  const LASER_SWATCHES = [
    { hex: '#ef4444', name: '激光红' },
    { hex: '#f59e0b', name: '琥珀橙' },
    { hex: '#0ea5e9', name: '天青蓝' },
    { hex: '#10b981', name: '翡翠绿' },
  ];

  const PEN_DEFAULTS = [
    { color: '#1c242b', alpha: 1, thickness: 3.5, nib: 'fountain', shape: 'freehand', dashed: false, stabilization: false, autocorrect: true, scratchErase: true, snapAnchors: true, pressure: true, isHighlighter: false, presets: { small: 2, medium: 3.5, large: 7 }, max: 24 },
    { color: '#c93b2b', alpha: 1, thickness: 2.6, nib: 'ballpoint', shape: 'freehand', dashed: false, stabilization: false, autocorrect: true, scratchErase: true, snapAnchors: true, pressure: true, isHighlighter: false, presets: { small: 1.6, medium: 2.6, large: 5.5 }, max: 24 },
    { color: '#2255cc', alpha: 1, thickness: 2.6, nib: 'ballpoint', shape: 'freehand', dashed: false, stabilization: false, autocorrect: true, scratchErase: true, snapAnchors: true, pressure: true, isHighlighter: false, presets: { small: 1.6, medium: 2.6, large: 5.5 }, max: 24 },
    { color: '#157a5e', alpha: 1, thickness: 2.8, nib: 'fountain', shape: 'freehand', dashed: false, stabilization: false, autocorrect: true, scratchErase: true, snapAnchors: true, pressure: true, isHighlighter: false, presets: { small: 1.6, medium: 2.8, large: 5.5 }, max: 24 },
    { color: '#eab308', alpha: 0.36, thickness: 24, nib: 'highlighter', shape: 'freehand', dashed: false, stabilization: false, autocorrect: true, scratchErase: false, snapAnchors: false, pressure: false, isHighlighter: true, presets: { small: 14, medium: 24, large: 38 }, max: 52 },
  ];

  // #94: 固定画笔循环列表（仅含 5 支画笔 + 激光笔，绝不含橡皮/套索/抓手/插空/文字）
  const PEN_CYCLE_ORDER = Object.freeze(['pen-0', 'pen-1', 'pen-2', 'pen-3', 'pen-4', 'laser']);
  const PEN_TOOL_META = Object.freeze({
    'pen-0': Object.freeze({ name: '墨黑钢笔', index: 1, total: 6 }),
    'pen-1': Object.freeze({ name: '朱红批注笔', index: 2, total: 6 }),
    'pen-2': Object.freeze({ name: '钴蓝辅助笔', index: 3, total: 6 }),
    'pen-3': Object.freeze({ name: '松翠思路笔', index: 4, total: 6 }),
    'pen-4': Object.freeze({ name: '荧光笔', index: 5, total: 6 }),
    laser: Object.freeze({ name: '激光笔', index: 6, total: 6 }),
  });

  function isPenCycleTool(toolKey) {
    return PEN_CYCLE_ORDER.includes(String(toolKey || ''));
  }

  function computeNextPenTool({ activeTool, lastPenTool = 'pen-0', direction = 1, pendingTool = null } = {}) {
    const step = direction < 0 ? -1 : 1;
    const len = PEN_CYCLE_ORDER.length;
    if (pendingTool && isPenCycleTool(pendingTool)) {
      const pendingIdx = PEN_CYCLE_ORDER.indexOf(pendingTool);
      return PEN_CYCLE_ORDER[(pendingIdx + step + len) % len];
    }
    if (!isPenCycleTool(activeTool)) {
      return isPenCycleTool(lastPenTool) ? lastPenTool : PEN_CYCLE_ORDER[0];
    }
    const idx = PEN_CYCLE_ORDER.indexOf(activeTool);
    return PEN_CYCLE_ORDER[(idx + step + len) % len];
  }

  function computeStrokeSampleStyle(cfg) {
    if (!cfg || typeof cfg !== 'object') {
      return { color: '#1c242b', heightPx: 2.5, widthPx: 16, opacity: 1, dashed: false, dashPx: 4, gapPx: 2.5, isHighlighter: false };
    }
    const isHighlighter = Boolean(cfg.isHighlighter);
    const thickness = Number(cfg.thickness) || (isHighlighter ? 24 : 3);
    const heightPx = isHighlighter
      ? Math.max(4.5, Math.min(7.5, 3.4 + thickness * 0.11))
      : Math.max(1.8, Math.min(6.2, 1.4 + thickness * 0.38));
    const widthPx = isHighlighter ? 18 : 16;
    const opacity = isHighlighter ? Math.max(0.42, Math.min(0.75, (Number(cfg.alpha) || 0.36) * 1.65)) : 1;
    const dashed = Boolean(cfg.dashed);
    const dashPx = Math.max(3, Math.min(6, Math.round((heightPx * 1.45) * 10) / 10));
    const gapPx = Math.max(2, Math.min(4.5, Math.round((heightPx * 0.95) * 10) / 10));
    return {
      color: cfg.color || '#1c242b',
      heightPx: Math.round(heightPx * 10) / 10,
      widthPx,
      opacity: Math.round(opacity * 100) / 100,
      dashed,
      dashPx,
      gapPx,
      isHighlighter,
    };
  }

  function computePenHudPosition({ pointerPos = null, stageWidth = 960, stageHeight = 640, hudWidth = 148, hudHeight = 32 } = {}) {
    const sw = Math.max(200, Number(stageWidth) || 960);
    const sh = Math.max(160, Number(stageHeight) || 640);
    const hw = Math.max(80, Number(hudWidth) || 148);
    const hh = Math.max(24, Number(hudHeight) || 32);
    const margin = 12;
    const topSafe = 62;
    let x;
    let y;
    if (pointerPos && Number.isFinite(pointerPos.x) && Number.isFinite(pointerPos.y)) {
      const rightX = pointerPos.x + 18;
      x = rightX + hw + margin <= sw ? rightX : pointerPos.x - hw - 14;
      y = pointerPos.y - Math.round(hh / 2);
    } else {
      x = Math.round((sw - hw) / 2);
      y = Math.max(topSafe + 12, Math.round(sh * 0.22));
    }
    x = Math.max(margin, Math.min(sw - hw - margin, Math.round(x)));
    y = Math.max(topSafe, Math.min(sh - hh - margin, Math.round(y)));
    return { x, y };
  }

  /**
   * 判定数位笔悬停进入时是否触发「寻笔收缩光环」：
   * 仅当笔离开感应区超过 minAwayMs（默认 800ms）后再次靠近白板时触发，
   * 写字中途短暂抬笔换字不会重复闪动打扰注意力。
   */
  function shouldTriggerPenEntryBeacon({ prevSeenAt = 0, wasInside = false, nowMs = Date.now(), minAwayMs = 800 } = {}) {
    if (wasInside) return false;
    const prev = Number(prevSeenAt) || 0;
    const now = Number(nowMs) || 0;
    if (prev <= 0) return true;
    return (now - prev) >= Math.max(0, Number(minAwayMs) || 0);
  }

  /**
   * 计算空白新题卡下方「在此开始演算」起写锚点的舞台坐标；超出可视区域时返回 null。
   */
  function computeBlankBoardStartCuePos(cardStageRect, stageSize) {
    if (!cardStageRect || !stageSize) return null;
    const sw = Number(stageSize.width) || 0;
    const sh = Number(stageSize.height) || 0;
    if (sw < 240 || sh < 180 || cardStageRect.w < 80 || cardStageRect.h < 28) return null;
    const x = Math.round(cardStageRect.x + 14);
    const y = Math.round(cardStageRect.y + cardStageRect.h + 28);
    if (x < 16 || x > sw - 140 || y < 72 || y > sh - 36) return null;
    return { x, y };
  }

  window.WhiteboardPenCycle = {
    PEN_CYCLE_ORDER,
    PEN_TOOL_META,
    isPenCycleTool,
    computeNextPenTool,
    computeStrokeSampleStyle,
    computePenHudPosition,
    shouldTriggerPenEntryBeacon,
    computeBlankBoardStartCuePos,
  };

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
    lastPenTool: 'pen-0',
    isStrokeActive: false,
    pendingPenSwitch: null,
    lastPointerStagePos: null,
    penHudTimer: null,
    penHudHideTimer: null,
    openPopoverTool: null,
    penConfigs: PEN_DEFAULTS.map((cfg) => ({ ...cfg, presets: { ...cfg.presets } })),
    pressureCurve: 'standard',
    velocityPressure: false,
    stylusTelemetry: null,
    stylusUiUpdateAt: 0,
    laserConfig: { mode: 'trail', color: '#ef4444' },
    eraserConfig: { mode: 'full-stroke', thickness: 14 },
    selectConfig: { mode: 'lasso' },
    textConfig: { color: '#1e293b', size: 26 },
    // OneNote 级数学板书状态（激光笔 / 磁吸 / 直尺 / 垂直插空 / 遮罩帘 / 临时快捷键）
    holdDelayMs: 750,
    shapeAnchorMap: new Map(),
    snappedShapeMap: new Map(),
    lastSnappedEntry: null,
    lastFreehandStroke: null,
    lastBranchShapeEntry: null,
    snapPillAnchorCanvas: null,
    snapPillTimer: null,
    armedShapeMoveEntry: null,
    activeParamShapeEntry: null,
    paramHandleDrag: {
      active: false,
      entry: null,
      handleId: '',
      pointerId: null,
      previewShape: null,
      hint: '',
      degenerate: false,
      moved: false,
      snapTargets: null,
      snapState: null,
      extraSnapPoints: null,
      lastSnapMeta: null,
    },
    canvasClipboard: null,
    lastPointerCanvas: null,
    lastPenActivityAt: 0,
    lastPointerDownType: '',
    penHover: {
      active: false,
      stageX: 0,
      stageY: 0,
      lastSeenAt: 0,
      leftAt: 0,
      beacon: null,
      staleTimer: null,
    },
    inputMode: 'mouse',
    mouseInteractOnly: false,
    isParametricRebuild: false,
    sharedNodes: new Map(),
    sharedNodeByEndpoint: new Map(),
    selectedSharedNodeId: null,
    splitIgnorePairs: new Map(),
    sliderPreviewRaf: 0,
    shapeDrag: {
      active: false,
      mode: null,
      entry: null,
      pointerId: null,
      startClientX: 0,
      startClientY: 0,
      startCanvas: null,
      curCanvas: null,
      dxCanvas: 0,
      dyCanvas: 0,
      moved: false,
      detached: false,
      wasFromSnapPill: false,
      wasFromArmedMove: false,
      snapTargets: null,
      snapState: null,
      didFirstSnapEval: false,
    },
    suppressContextMenuUntil: 0,
    axesPrompt: {
      visible: false,
      arrowA: null,
      arrowB: null,
      pairKey: '',
      originCanvas: null,
      timer: null,
      checkTimer: null,
      hovering: false,
    },
    dismissedAxesPairs: new Set(),
    lastConsumedInkAt: 0,
    activeSnapRing: null,
    objectSnapFeedback: null,
    fxParticles: [],
    axesHover: null,
    axesInteraction: {
      active: false,
      mode: null,
      entry: null,
      pointerId: null,
      startClientX: 0,
      startClientY: 0,
      startPointId: null,
      startGx: 0,
      startGy: 0,
      curCanvas: null,
      targetSnap: null,
      moved: false,
      fromRight: false,
    },
    axesSnip: {
      armed: false,
      dragging: false,
      entry: null,
      pointerId: null,
      startStage: null,
      curStage: null,
      startCanvas: null,
      curCanvas: null,
    },
    axesContextTarget: null,
    mathPanel: {
      open: false,
      entry: null,
      tab: 'ink',
      color: '#2255cc',
      dashed: false,
      editingGraphId: null,
      previewParsed: null,
      recognizing: false,
      inkStrokes: [],
      activeInkStroke: null,
    },
    paramCard: {
      open: false,
      entry: null,
      livePreviewShape: null,
    },
    axesFeatureCache: new Map(),
    laserState: {
      rafId: 0,
      pointerDown: false,
      pointerId: null,
      hoverPt: null,
      trailPoints: [],
      lingerStrokes: [],
      activeLinger: null,
      spotlightRadius: 118,
    },
    ruler: {
      visible: false,
      cx: 480,
      cy: 320,
      angleDeg: 0,
      length: 480,
      height: 58,
      initialized: false,
    },
    curtain: {
      visible: false,
      side: 'bottom',
      ratio: 0.52,
    },
    spaceDrag: {
      active: false,
      pointerId: null,
      startScreenY: 0,
      curScreenY: 0,
      startCanvasY: 0,
      targets: [],
    },
    keyHold: {
      shift: false,
      alt: false,
      tempTool: null,
      prevTool: null,
      holdKey: null,
      holdStartedAt: 0,
      holdSwitched: false,
    },
    lassoBarVisible: false,
    questionQueue: [],
    questionIndex: 0,
    board: null,
    siblings: [],
    paperStyle: 'blank',
    gridSnap: false,
    palmReject: false,
    dirty: false,
    saving: false,
    archiveLastSnapshotAt: 0,
    lastArchiveSnapshotResult: null,
    saveTimer: null,
    suppressCommandEvents: false,
    companionPluginActive: false,
    companionOpen: false,
    companionUiMounted: false,
    companionUiInstance: null,
    companionGatedListeners: [],
    lastCompanionPluginVersion: '',
    stagePointerRect: null,
    spatialPins: [],
    questionCardElement: null,
    questionCardRegions: [],
    questionCardRegionsQuestionId: '',
    cardFigureWidth: CARD_FIGURE_WIDTH_DEFAULT,
    activeCardLayout: null,
    cardFigBarOpen: false,
    cardFigBarFigureIdx: 0,
    cardResizeBarOpen: false,
    cardResizeDrag: {
      active: false,
      pointerId: null,
      cardEl: null,
      linkedFigures: [],
      startClientX: 0,
      startClientY: 0,
      origCardBox: null,
      baseWidth: 0,
      currentMat: null,
      scaleFactor: 1,
      moved: false,
      detached: false,
    },
    cardResizing: false,
    pendingCardFigureWidth: null,
    cardFigDrag: {
      active: false,
      pointerId: null,
      startClientX: 0,
      startClientY: 0,
      startFigW: CARD_FIGURE_WIDTH_DEFAULT,
      targetFigW: CARD_FIGURE_WIDTH_DEFAULT,
      startFigScreen: null,
      vpScale: 1,
      aspect: 1.5,
      isImageOnly: false,
      startLayoutMode: 'row',
      minW: CARD_FIGURE_WIDTH_MIN,
      maxW: CARD_FIGURE_WIDTH_MAX,
      moved: false,
    },
    activeImageOverlay: null, // { element, showPill, subtle, armedMove }
    imageDrag: {
      active: false,
      kind: null, // 'resize' | 'move'
      mode: null, // 'left' | 'right' | 'handle'
      handle: null, // 'nw' | 'ne' | 'sw' | 'se'
      element: null,
      pointerId: null,
      startClientX: 0,
      startClientY: 0,
      startCanvas: null,
      origBBox: null,
      anchorCanvas: null,
      cornerCanvas: null,
      currentMat: null,
      scaleFactor: 1,
      dxCanvas: 0,
      dyCanvas: 0,
      moved: false,
      detached: false,
      wasFromPill: false,
      wasFromArmedMove: false,
    },
    suppressStrokeTelemetry: false,
    suppressPhotoOutsideClickUntil: 0,
    selectClickDown: null,
    seenStrokeElements: new Set(),
    lastBatchStrokeElements: [],
    strokeMetaMap: new Map(),
    strokeSeq: 0,
    recentEraseTrail: [],
    lastStrokeKinematics: null,
    canvasHistoryFrames: [],
    historyFrameTimer: null,
    ephemeralCues: [],
    ephemeralCueTimer: null,
    toastTimer: null,
    embeddedKatexCssPromise: null,
    autoPlaceToken: 0,
    autoPlaceSaveTimer: null,
    boardLoadToken: 0,
    lastStageWidth: 0,
    lastAutoScale: 1,
    resizingPanel: false,
    boardReadOnly: false,
  };

  function isLanDevice() {
    return Boolean(document.documentElement?.dataset?.qbLan === '1');
  }

  function isLanWriteEnabled() {
    return isLanDevice() && document.documentElement?.dataset?.qbLanWrite === '1';
  }

  function isCurrentBoardReadOnly() {
    if (!isLanDevice()) return false;
    if (!state.board) return !isLanWriteEnabled();
    if (state.board.lan_access && typeof state.board.lan_access.read_only === 'boolean') {
      return state.board.lan_access.read_only;
    }
    return !isLanWriteEnabled();
  }

  function syncLanReadOnlyUI() {
    const lan = isLanDevice();
    const canCreate = !lan || isLanWriteEnabled();
    const readOnly = isCurrentBoardReadOnly();
    state.boardReadOnly = readOnly;

    if (els.lanReadOnlyBar) {
      els.lanReadOnlyBar.hidden = !readOnly;
      if (readOnly && els.lanReadOnlyText) {
        const reason = state.board?.lan_access?.reason
          || (!canCreate
            ? '局域网只读查看模式 · 如需手写请在电脑设置中开启「局域网手写协作」'
            : '已有白板受保护（只读）· 可新建本设备演草页后同步回电脑');
        els.lanReadOnlyText.textContent = reason;
      }
      if (els.lanNewDraftBtn) {
        els.lanNewDraftBtn.hidden = !(readOnly && canCreate);
      }
    }

    if (els.newBoardBtn) els.newBoardBtn.disabled = !canCreate;
    if (els.saveBtn) els.saveBtn.disabled = readOnly;
    if (els.clearCanvasBtn) els.clearCanvasBtn.disabled = readOnly;
    if (els.undoBtn && readOnly) els.undoBtn.disabled = true;
    if (els.redoBtn && readOnly) els.redoBtn.disabled = true;
    if (els.stampQuestionBtn) els.stampQuestionBtn.disabled = readOnly;
    if (els.insertImageBtn) els.insertImageBtn.disabled = readOnly;

    // 保留平移缩放、激光笔指引、下载 PNG/SVG、查看题面；仅禁用写入类工具。
    document.querySelectorAll('#wbToolDock [data-tool]').forEach((btn) => {
      const tool = btn.getAttribute('data-tool') || '';
      const allowedReadOnly = tool === 'pan' || tool === 'laser';
      if (lan) btn.disabled = readOnly && !allowedReadOnly;
    });
    if (readOnly) {
      if (state.activeTool !== 'pan' && state.activeTool !== 'laser') {
        try { selectTool('pan'); } catch (_) { /* editor 尚未挂载时忽略 */ }
      }
      setSaveBadge('只读模式', 'clean');
    }
  }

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
    '.qb-table{border-collapse:collapse;margin:0 auto;white-space:normal;line-height:1.55;font-size:0.88em;}',
    '.qb-table td,.qb-table th{min-width:2.2em;height:1.9em;padding:.2em .6em;border:1px solid #161b22;text-align:center;vertical-align:middle;font-weight:400;}',
    // 白板画布无框题卡：彻底去除外框、绿色竖条、绿色徽章底色、顶栏灰底与图框/虚线占位框，让题目直接自然印在白板左上方
    '.qb-card.is-wb-frameless{background:transparent!important;border:none!important;border-left:none!important;border-radius:0!important;box-shadow:none!important;overflow:visible!important;}',
    '.qb-card.is-wb-frameless .qb-card-head{background:transparent!important;border-bottom:none!important;padding:0 0 0.3em 0!important;}',
    '.qb-card.is-wb-frameless .qb-card-badge{background:rgba(31,41,51,0.07)!important;color:#1f2933!important;}',
    '.qb-card.is-wb-frameless .qb-card-type-badge{background:rgba(31,41,51,0.045)!important;color:#52606d!important;}',
    '.qb-card.is-wb-frameless .qb-card-body{padding:0.2em 0 0.35em 0!important;}',
    '.qb-card.is-wb-frameless .qb-figure{border:none!important;border-radius:0!important;background:transparent!important;padding:0!important;}',
    '.qb-card.is-wb-frameless .qb-fig-anchor{border:none!important;border-radius:0!important;background:transparent!important;}',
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
    const early = window.wbInitialRead;
    const reuse = early && early.url === url && early.body === options.body
      && (options.method || 'GET') === (early.body ? 'POST' : 'GET');
    if (reuse) delete window.wbInitialRead;
    const resp = await (reuse ? early.pending : fetch(url, { ...options, headers }));
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok || data.ok === false) {
      const err = new Error(data.error || `请求失败（HTTP ${resp.status}）`);
      err.status = resp.status;
      err.payload = data;
      throw err;
    }
    return data;
  }

  /**
   * 安全地将一段含加粗/行内代码的单行文本与公式渲染进父节点（严禁使用 innerHTML）。
   */
  function appendInlineMarkdownMath(parent, text) {
    const raw = String(text || '');
    if (!raw) return;
    const tokenRe = /(\$\$[\s\S]*?\$\$|\\\[[\s\S]*?\\\]|\\\([\s\S]*?\\\)|(?<!\$)\$(?!\$)[^\n$]+?(?<!\\)\$|\*\*[^\n*]+?\*\*|`[^`\n]+?`)/g;
    let cursor = 0;
    let match;
    while ((match = tokenRe.exec(raw)) !== null) {
      if (match.index > cursor) {
        parent.appendChild(document.createTextNode(raw.slice(cursor, match.index)));
      }
      const tok = match[0];
      if (tok.startsWith('**') && tok.endsWith('**') && tok.length > 4) {
        const strong = document.createElement('strong');
        strong.className = 'wb-md-strong';
        renderMathText(strong, tok.slice(2, -2));
        parent.appendChild(strong);
      } else if (tok.startsWith('`') && tok.endsWith('`') && tok.length > 2) {
        const code = document.createElement('code');
        code.className = 'wb-md-code';
        code.textContent = tok.slice(1, -1);
        parent.appendChild(code);
      } else {
        const mathWrap = document.createElement('span');
        renderMathText(mathWrap, tok);
        parent.appendChild(mathWrap);
      }
      cursor = match.index + tok.length;
    }
    if (cursor < raw.length) {
      parent.appendChild(document.createTextNode(raw.slice(cursor)));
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

  /**
   * 切换「鼠标仅交互（手写笔书写）」模式：
   *  - 开启后鼠标在画笔工具下只作为标准鼠标用于点击/拖拽图形、手柄与坐标系点，绝不落墨画线；
   *  - 一旦检测到数位笔事件会自动开启并记忆，用户也可随时在菜单中手动开关。
   */
  function applyMouseInteractOnly(enabled, { persist = true, deferUi = false } = {}) {
    state.mouseInteractOnly = Boolean(enabled);
    if (persist) {
      writePref(STORAGE_KEYS.mouseInteractOnly, state.mouseInteractOnly ? '1' : '0');
    }
    const applyUi = () => {
      const enabledNow = state.mouseInteractOnly;
      if (els.canvasStage) {
        els.canvasStage.dataset.mouseInteractOnly = enabledNow ? '1' : '0';
      }
      if (document.documentElement?.dataset) {
        document.documentElement.dataset.wbMouseInteractOnly = enabledNow ? '1' : '0';
      }
      if (els.mouseInteractBtn) {
        els.mouseInteractBtn.setAttribute('aria-pressed', String(enabledNow));
        els.mouseInteractBtn.classList.toggle('is-active', enabledNow);
      }
      if (els.mouseInteractState) {
        els.mouseInteractState.textContent = enabledNow ? '开' : '关';
      }
    };
    if (deferUi && typeof Promise === 'function') {
      // 首次落笔检测到数位笔时，把工具栏/属性写入推迟到当前事件处理结束之后，
      // 避免在 pointerdown 里立刻触发整棵工具栏子树的样式重算。
      Promise.resolve().then(applyUi);
    } else {
      applyUi();
    }
  }

  function dispatchParametricRebuild(editor, cmd) {
    if (!editor || !cmd) return;
    const prev = state.isParametricRebuild;
    state.isParametricRebuild = true;
    try {
      editor.dispatch(cmd);
    } finally {
      state.isParametricRebuild = prev;
    }
  }

  /**
   * 手写笔模式禁止一切画布图形/坐标系交互，把画板还原为纯粹的书写画纸
   */
  function isPenInputBlocked(evt) {
    if (evt && evt.pointerType === 'pen') return true;
    return state.inputMode === 'pen';
  }

  /**
   * 几何参数手柄（含圆外侧半径点、坐标系刻度与角点等）严格限定仅鼠标可点击拖动
   */
  function isParametricHandleMouseAllowed(evt) {
    if (!evt || evt.pointerType !== 'mouse') return false;
    if (state.inputMode === 'pen') return false;
    if (['eraser', 'select', 'pan', 'laser', 'space', 'text', 'geo'].includes(state.activeTool)) return false;
    return true;
  }

  /**
   * 鼠标纯交互模式：在画笔工具下使用鼠标时，鼠标仅作为标准鼠标指针用于选择与交互，不充当画笔落墨
   */
  function isMousePureInteractMode(evt) {
    if (!state.mouseInteractOnly) return false;
    if (evt && evt.pointerType !== 'mouse') return false;
    if (state.inputMode === 'pen') return false;
    return String(state.activeTool || '').startsWith('pen-');
  }

  function getStylusTelemetry() {
    if (!state.stylusTelemetry && window.WhiteboardInkEngine && typeof window.WhiteboardInkEngine.createStylusTelemetryTracker === 'function') {
      state.stylusTelemetry = window.WhiteboardInkEngine.createStylusTelemetryTracker();
    }
    return state.stylusTelemetry;
  }

  function getActivePenSlot() {
    if (!state.activeTool || !state.activeTool.startsWith('pen-')) return null;
    const idx = Number(state.activeTool.slice(4));
    const tool = state.tools.pens[idx];
    const cfg = state.penConfigs[idx];
    if (!tool || !cfg) return null;
    return { idx, tool, cfg };
  }

  function updateStylusStatusUi({ force = false } = {}) {
    if (!els.stylusStatusBar || !els.stylusStatusText) return;
    if (!force && (!els.toolPopover || els.toolPopover.hidden || !els.popPen || els.popPen.hidden)) return;
    const now = performance.now();
    if (!force && now - state.stylusUiUpdateAt < 40) return;
    state.stylusUiUpdateAt = now;

    const tracker = getStylusTelemetry();
    const info = tracker ? tracker.getState() : null;
    const kind = info ? info.statusKind : 'idle';
    els.stylusStatusBar.classList.toggle('is-ready', kind === 'ready');
    els.stylusStatusBar.classList.toggle('is-warn', kind === 'warn');
    els.stylusStatusText.textContent = info ? info.statusText : '落笔自动检测数位笔压感与采样率';
    if (els.stylusMeterFill) {
      const pct = info && info.samples > 0 ? Math.max(4, Math.min(100, Math.round(info.lastPressure * 100))) : 0;
      els.stylusMeterFill.style.width = `${pct}%`;
    }
  }

  function attachCoalescedPenPipeline(editor) {
    if (!editor || typeof editor.handleHTMLPointerEvent !== 'function' || editor.__wbCoalescedPatched) return;
    editor.__wbCoalescedPatched = true;
    const origHandle = editor.handleHTMLPointerEvent.bind(editor);

    editor.handleHTMLPointerEvent = function (kind, evt) {
      const tracker = getStylusTelemetry();
      const isDown = kind === 'pointerdown';
      const isMove = kind === 'pointermove' && evt && evt.buttons !== 0;

      if (tracker && evt && (isDown || isMove)) {
        const coalescedForTel = isMove && typeof evt.getCoalescedEvents === 'function'
          ? evt.getCoalescedEvents()
          : null;
        if (coalescedForTel && coalescedForTel.length > 0) {
          for (let i = 0; i < coalescedForTel.length; i += 1) {
            const ce = coalescedForTel[i];
            tracker.record({
              pointerType: ce.pointerType || evt.pointerType,
              pressure: ce.pressure,
              timeStamp: ce.timeStamp,
              isDown: false,
              isMove: true,
            });
          }
        } else {
          tracker.record({
            pointerType: evt.pointerType,
            pressure: evt.pressure,
            timeStamp: evt.timeStamp,
            isDown,
            isMove,
          });
        }
        updateStylusStatusUi();
      }

      if (isMove && evt && window.jsdraw && window.jsdraw.Pointer && typeof window.jsdraw.Pointer.ofEvent === 'function') {
        const activeSlot = getActivePenSlot();
        const activePen = activeSlot ? activeSlot.tool : null;
        if (activePen && typeof activePen.__wbCanAcceptCoalesced === 'function' && activePen.__wbCanAcceptCoalesced(evt.pointerId)) {
          const coalesced = typeof evt.getCoalescedEvents === 'function' ? evt.getCoalescedEvents() : [];
          let pushedIntermediate = false;
          if (coalesced.length > 1) {
            for (let i = 0; i < coalesced.length - 1; i += 1) {
              const ptr = window.jsdraw.Pointer.ofEvent(coalesced[i], true, editor.viewport, editor.renderingRegion);
              if (activePen.__wbPushCoalescedPointer(ptr)) {
                pushedIntermediate = true;
              }
            }
          }
          const pushPredicted = () => {
            if (!activePen.builder || typeof activePen.builder.setPredictedPoints !== 'function') return;
            if (typeof evt.getPredictedEvents !== 'function') return;
            const rawPred = evt.getPredictedEvents();
            if (!rawPred || !rawPred.length) {
              activePen.builder.setPredictedPoints([]);
              return;
            }
            const predStrokePts = [];
            const limit = Math.min(2, rawPred.length);
            for (let i = 0; i < limit; i += 1) {
              const p = window.jsdraw.Pointer.ofEvent(rawPred[i], true, editor.viewport, editor.renderingRegion);
              if (p) predStrokePts.push(activePen.toStrokePoint(p));
            }
            activePen.builder.setPredictedPoints(predStrokePts);
          };

          // 合并单次 pointermove 内的湿墨重绘：拦截 origHandle 内部的 previewStroke，注入预测帧后统一只重绘一次
          const hasPreviewFn = typeof activePen.previewStroke === 'function';
          const realPreviewStroke = hasPreviewFn ? activePen.previewStroke : null;
          const hasOwnPreview = hasPreviewFn && Object.prototype.hasOwnProperty.call(activePen, 'previewStroke');
          let deferredPreview = false;
          if (hasPreviewFn) {
            activePen.previewStroke = function deferredPreviewShim() {
              deferredPreview = true;
            };
          }
          let handled = false;
          try {
            handled = origHandle(kind, evt);
          } finally {
            if (hasPreviewFn) {
              if (hasOwnPreview) activePen.previewStroke = realPreviewStroke;
              else delete activePen.previewStroke;
            }
          }
          if (!handled) {
            // js-draw 内置 2px 位移截断会吞掉写小汉字/下标时的细微笔画（笔/鼠/触控均适用），补回 >= 0.45px 细节并仅重绘一次
            const finalPtr = window.jsdraw.Pointer.ofEvent(evt, true, editor.viewport, editor.renderingRegion);
            const pushedFinal = activePen.__wbPushCoalescedPointer(finalPtr);
            if (pushedIntermediate || pushedFinal) {
              if (editor.pointers) editor.pointers[evt.pointerId] = finalPtr;
              pushPredicted();
              if (typeof activePen.previewStroke === 'function') activePen.previewStroke();
              if (typeof evt.preventDefault === 'function') evt.preventDefault();
              return true;
            }
            if (deferredPreview && typeof activePen.previewStroke === 'function') {
              activePen.previewStroke();
            }
          } else {
            if (typeof evt.getPredictedEvents === 'function') {
              pushPredicted();
              deferredPreview = true;
            }
            if (deferredPreview && typeof activePen.previewStroke === 'function') {
              activePen.previewStroke();
            }
          }
          return handled;
        }
      }

      return origHandle(kind, evt);
    };
  }

  function attachWebViewInkBoost(editor) {
    if (typeof state.inkCleanup === 'function') {
      state.inkCleanup();
      state.inkCleanup = null;
    }
    // #79 Part 2: js-draw 内置的 Pi Delegated Ink Presenter 已经通过 builder.inkTrailStyle()
    // 接管了 .imageEditorRenderArea 的硬件低延迟笔迹呈现；此处不再重复调用
    // navigator.ink.requestPresenter()，彻底消除双 presenter 竞争造成的光标闪烁与坐标跳动。
    void editor;
  }

  function hexToColor4(hex, alpha = 1) {
    const { Color4 } = window.jsdraw;
    const base = Color4.fromHex(hex || '#1e293b');
    if (alpha >= 0.999) return base;
    return Color4.ofRGBA(base.r, base.g, base.b, alpha);
  }

  function loadSavedPenConfigs() {
    try {
      const raw = readPref(STORAGE_KEYS.penConfigs, '');
      if (!raw) return;
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return;
      for (let i = 0; i < Math.min(state.penConfigs.length, parsed.length); i += 1) {
        const saved = parsed[i];
        if (!saved || typeof saved !== 'object') continue;
        const cfg = state.penConfigs[i];
        if (typeof saved.color === 'string' && /^#[0-9a-f]{6}$/i.test(saved.color)) cfg.color = saved.color;
        if (Number.isFinite(Number(saved.thickness)) && Number(saved.thickness) >= 1) {
          cfg.thickness = Math.min(cfg.max || 36, Math.max(1, Number(saved.thickness)));
        }
        if (typeof saved.nib === 'string' && ['fountain', 'ballpoint', 'marker'].includes(saved.nib) && !cfg.isHighlighter) {
          cfg.nib = saved.nib;
        }
        if (typeof saved.dashed === 'boolean') cfg.dashed = saved.dashed;
        if (typeof saved.stabilization === 'boolean') cfg.stabilization = saved.stabilization;
        if (typeof saved.autocorrect === 'boolean') cfg.autocorrect = saved.autocorrect;
        if (typeof saved.scratchErase === 'boolean') cfg.scratchErase = saved.scratchErase;
        if (typeof saved.snapAnchors === 'boolean') cfg.snapAnchors = saved.snapAnchors;
        if (typeof saved.pressure === 'boolean') cfg.pressure = saved.pressure;
      }
      // 一次性低延迟迁移：旧版默认开启弹簧防抖（造成数位板明显跟手滞后），升级后默认切换为直出低延迟，此后仍尊重用户手动开启
      if (readPref(STORAGE_KEYS.stylusLowLatencyMigrated, '') !== '1') {
        state.penConfigs.forEach((cfg) => { cfg.stabilization = false; });
        writePref(STORAGE_KEYS.stylusLowLatencyMigrated, '1');
        savePenConfigs();
      }
    } catch (_) {
      /* ignore corrupted pen prefs */
    }
    try {
      if (readPref(STORAGE_KEYS.stylusLowLatencyMigrated, '') !== '1') {
        writePref(STORAGE_KEYS.stylusLowLatencyMigrated, '1');
      }
      const savedCurve = readPref(STORAGE_KEYS.pressureCurve, 'standard');
      if (['soft', 'standard', 'firm'].includes(savedCurve)) {
        state.pressureCurve = savedCurve;
      }
      state.velocityPressure = readPref(STORAGE_KEYS.velocityPressure, '0') === '1';
      const rawLaser = readPref(STORAGE_KEYS.laserConfig, '');
      if (rawLaser) {
        const parsedLaser = JSON.parse(rawLaser);
        if (parsedLaser && ['trail', 'linger', 'spotlight'].includes(parsedLaser.mode)) {
          state.laserConfig.mode = parsedLaser.mode;
        }
        if (parsedLaser && typeof parsedLaser.color === 'string' && /^#[0-9a-f]{6}$/i.test(parsedLaser.color)) {
          state.laserConfig.color = parsedLaser.color;
        }
      }
      const savedHold = Number(readPref(STORAGE_KEYS.holdDelayMs, '750'));
      if ([500, 750, 1100].includes(savedHold)) {
        state.holdDelayMs = savedHold;
      }
      const savedPenTool = String(readPref(STORAGE_KEYS.activePenTool, '') || '').trim();
      if (isPenCycleTool(savedPenTool)) {
        state.lastPenTool = savedPenTool;
        state.activeTool = savedPenTool;
      }
    } catch (_) {
      /* ignore corrupted laser prefs */
    }
  }

  function savePenConfigs() {
    try {
      const payload = state.penConfigs.map((cfg) => ({
        color: cfg.color,
        thickness: cfg.thickness,
        nib: cfg.nib || (cfg.isHighlighter ? 'highlighter' : 'fountain'),
        dashed: Boolean(cfg.dashed),
        stabilization: Boolean(cfg.stabilization),
        autocorrect: Boolean(cfg.autocorrect),
        scratchErase: Boolean(cfg.scratchErase),
        snapAnchors: Boolean(cfg.snapAnchors),
        pressure: Boolean(cfg.pressure),
      }));
      writePref(STORAGE_KEYS.penConfigs, JSON.stringify(payload));
    } catch (_) {
      /* ignore storage errors */
    }
  }

  function saveLaserConfig() {
    try {
      writePref(STORAGE_KEYS.laserConfig, JSON.stringify(state.laserConfig));
    } catch (_) {
      /* ignore storage errors */
    }
    syncCurrentPenUI();
  }

  function resolveStrokeFactory(shape, pressure, cfg) {
    const jd = window.jsdraw;
    if (!jd) return null;
    const useCustomDirect = [
      'line', 'arrow', 'rect', 'circle', 'triangle', 'axes', 'parabola', 'hyperbola', 'check', 'cross',
      'cuboid', 'cylinder', 'cone', 'pyramid',
    ].includes(shape);
    if (useCustomDirect && window.WhiteboardInkEngine) {
      return createDirectShapeStrokeFactory(shape, cfg);
    }
    if (shape === 'line') return jd.makeLineBuilder;
    if (shape === 'arrow') return jd.makeArrowBuilder;
    if (shape === 'rect') return jd.makeOutlinedRectangleBuilder;
    if (shape === 'circle') return jd.makeOutlinedCircleBuilder;
    if (window.WhiteboardInkEngine && typeof window.WhiteboardInkEngine.createWritingStrokeFactory === 'function') {
      return window.WhiteboardInkEngine.createWritingStrokeFactory(jd, {
        nib: cfg?.isHighlighter ? 'highlighter' : (cfg?.nib || 'fountain'),
        pressureEnabled: Boolean(pressure),
        isHighlighter: Boolean(cfg?.isHighlighter),
        stabilization: Boolean(cfg?.stabilization),
      });
    }
    return pressure ? jd.makePressureSensitiveFreehandLineBuilder : jd.makeFreehandLineBuilder;
  }

  function getGridSnapStepPx() {
    if (!state.gridSnap) return 0;
    return state.paperStyle === 'grid' ? 28 : 24;
  }

  function getGridSnapStepCanvas(viewport) {
    const px = getGridSnapStepPx();
    if (!px || !viewport) return 0;
    const scale = Math.max(0.05, viewport.getScaleFactor ? viewport.getScaleFactor() : 1);
    return px / scale;
  }

  function createDirectShapeStrokeFactory(shapeType, cfg) {
    return (startPoint, viewport) => {
      const jd = window.jsdraw;
      const engine = window.WhiteboardInkEngine;
      let endPoint = startPoint;
      let builtShapeScreen = null;

      const buildStroke = () => {
        if (!jd || !engine || !viewport) return null;
        const p0 = viewport.canvasToScreen(startPoint.pos);
        const p1 = viewport.canvasToScreen(endPoint.pos);
        const gridStepPx = (!state.keyHold.alt && typeof getGridSnapStepPx === 'function') ? getGridSnapStepPx() : 0;
        const s0 = gridStepPx > 1 && engine.snapPointToGrid ? engine.snapPointToGrid({ x: p0.x, y: p0.y }, gridStepPx) : { x: p0.x, y: p0.y };
        let s1 = gridStepPx > 1 && engine.snapPointToGrid ? engine.snapPointToGrid({ x: p1.x, y: p1.y }, gridStepPx) : { x: p1.x, y: p1.y };
        const scale = Math.max(0.05, viewport.getScaleFactor ? viewport.getScaleFactor() : 1);
        const widthCanvas = Math.max(0.8, (cfg?.thickness || 3) / scale);
        const dashLen = Math.max(9, (cfg?.thickness || 3) * 3.1);
        const gapLen = Math.max(6, (cfg?.thickness || 3) * 2.2);
        const isDashed = Boolean(cfg?.dashed);
        const shiftHeld = Boolean(state.keyHold.shift);

        let shape = null;
        if (['triangle', 'axes', 'parabola', 'hyperbola', 'check', 'cross', 'cuboid', 'cylinder', 'cone', 'pyramid'].includes(shapeType)) {
          shape = engine.buildDirectShape(shapeType, s0, s1, { dashed: isDashed, shiftHeld, gridStep: gridStepPx });
        } else if (shapeType === 'line' || shapeType === 'arrow') {
          if (engine.dist(s0, s1) < 2) return null;
          const snapped = engine.snapSegmentAngle(s0, s1, {
            forceStepDeg: shiftHeld ? 15 : null,
            softOrthoDeg: 4,
            softDiagDeg: 2.5,
          });
          s1 = snapped.end;
          const len = engine.dist(snapped.start, snapped.end);
          shape = engine.recomputeAnchors({
            kind: shapeType,
            label: shapeType === 'arrow' ? '箭头' : '直线',
            start: snapped.start,
            end: snapped.end,
            headSize: Math.max(10, Math.min(26, len * 0.22)),
            dashed: isDashed,
          });
        } else if (shapeType === 'rect') {
          let w = s1.x - s0.x;
          let h = s1.y - s0.y;
          if (Math.abs(w) < 2 && Math.abs(h) < 2) return null;
          if (shiftHeld) {
            const side = Math.max(Math.abs(w), Math.abs(h));
            w = (w >= 0 ? 1 : -1) * side;
            h = (h >= 0 ? 1 : -1) * side;
          }
          shape = engine.recomputeAnchors({
            kind: 'rect',
            label: shiftHeld ? '正方形' : '矩形',
            vertices: [
              { x: s0.x, y: s0.y },
              { x: s0.x + w, y: s0.y },
              { x: s0.x + w, y: s0.y + h },
              { x: s0.x, y: s0.y + h },
            ],
            dashed: isDashed,
          });
        } else if (shapeType === 'circle') {
          const diam = engine.dist(s0, s1);
          if (diam < 4) return null;
          const cx = (s0.x + s1.x) / 2;
          const cy = (s0.y + s1.y) / 2;
          const r = Math.max(2, diam / 2);
          shape = engine.recomputeAnchors({
            kind: 'circle',
            label: '圆形',
            cx,
            cy,
            rx: r,
            ry: r,
            rotation: 0,
            dashed: isDashed,
            dashedBackHalf: false,
          });
        }

        builtShapeScreen = shape;
        if (!shape) return null;
        const subpaths = engine.buildShapeSubpaths(shape, { dashLen, gapLen });
        return engine.buildJsDrawStrokeFromSubpaths(jd, viewport, subpaths, {
          color: startPoint.color,
          widthCanvas,
          isScreenSpace: true,
        });
      };

      return {
        getBBox() {
          const st = buildStroke();
          return st ? st.getBBox() : new jd.Rect2(startPoint.pos.x, startPoint.pos.y, 1, 1);
        },
        addPoint(pt) {
          endPoint = pt;
        },
        preview(renderer) {
          const st = buildStroke();
          if (st) st.render(renderer, viewport.visibleRect);
        },
        build() {
          const st = buildStroke();
          if (st && builtShapeScreen) {
            const shapeCanvas = convertShapeScreenToCanvas(builtShapeScreen, viewport, jd);
            if (shapeCanvas && Array.isArray(shapeCanvas.anchors)) {
              state.shapeAnchorMap.set(st.getId(), shapeCanvas.anchors);
            }
            if (shapeCanvas) {
              const scale = Math.max(0.05, viewport.getScaleFactor ? viewport.getScaleFactor() : 1);
              const entry = registerSnappedShape({
                element: st,
                rawStroke: null,
                shapeScreen: shapeCanvas,
                color: startPoint.color,
                widthCanvas: Math.max(0.8, (cfg?.thickness || 3) / scale),
                dashLen: Math.max(9, (cfg?.thickness || 3) * 3.1) / scale,
                gapLen: Math.max(6, (cfg?.thickness || 3) * 2.2) / scale,
              });
              if (entry && shapeCanvas.kind === 'arrow' && typeof schedulePerpendicularAxesCheck === 'function') {
                schedulePerpendicularAxesCheck(entry);
              }
            }
          }
          if (st) return st;
          return jd.makeLineBuilder(startPoint, viewport).build();
        },
      };
    };
  }

  function applyPenConfig(index, { persist = false } = {}) {
    const tool = state.tools.pens[index];
    const cfg = state.penConfigs[index];
    if (!tool || !cfg || !window.jsdraw) return;
    if (typeof tool.setColor === 'function') tool.setColor(hexToColor4(cfg.color, cfg.alpha));
    if (typeof tool.setThickness === 'function') tool.setThickness(cfg.thickness);
    if (typeof tool.setPressureSensitivityEnabled === 'function') tool.setPressureSensitivityEnabled(Boolean(cfg.pressure));
    if (typeof tool.setHasStabilization === 'function') tool.setHasStabilization(Boolean(cfg.stabilization));
    if (cfg.stabilization && typeof tool.getInputMapper === 'function') {
      const mapper = tool.getInputMapper();
      const lowLagOpts = window.WhiteboardInkEngine && window.WhiteboardInkEngine.LOW_LAG_STABILIZER_OPTIONS;
      if (mapper && mapper.options && lowLagOpts) {
        Object.assign(mapper.options, lowLagOpts);
      }
    }
    // 由我们自定义的智能停顿图形引擎接管 Draw & Hold，关闭 js-draw 内置的简易矩形纠偏以免冲突
    if (typeof tool.setStrokeAutocorrectEnabled === 'function') tool.setStrokeAutocorrectEnabled(false);
    const factory = resolveStrokeFactory(cfg.shape, cfg.pressure, cfg);
    if (factory && typeof tool.setStrokeFactory === 'function') tool.setStrokeFactory(factory);

    applyPenBarSample(index);
    if (state.activeTool === `pen-${index}`) syncCanvasStageCursorAttr();
    syncCurrentPenUI();
    if (persist) savePenConfigs();
  }

  function applyPenBarSample(index) {
    const cfg = state.penConfigs[index];
    if (!cfg || !els.toolDock) return;
    const sample = computeStrokeSampleStyle(cfg);
    const btn = els.toolDock.querySelector(`button[data-tool="pen-${index}"]`);
    if (btn) {
      btn.classList.toggle('is-dashed-pen', sample.dashed);
      btn.style.setProperty('--pen-bar-color', sample.color);
      btn.style.setProperty('--pen-bar-h', `${sample.heightPx}px`);
      btn.style.setProperty('--pen-bar-w', `${sample.widthPx}px`);
      btn.style.setProperty('--pen-bar-alpha', String(sample.opacity));
      btn.style.setProperty('--pen-bar-dash', `${sample.dashPx}px`);
      btn.style.setProperty('--pen-bar-gap', `${sample.gapPx}px`);
    }
    const dot = els.toolDock.querySelector(`[data-dot="pen-${index}"]`);
    if (dot) {
      dot.style.backgroundColor = sample.color;
    }
  }

  function syncAllPenBarSamples() {
    for (let i = 0; i < state.penConfigs.length; i += 1) {
      applyPenBarSample(i);
    }
  }

  function applySwatchVisualToEl(el, toolKey) {
    if (!el) return;
    const isLaser = toolKey === 'laser';
    if (isLaser) {
      el.classList.add('is-laser');
      el.classList.remove('is-dashed', 'is-highlighter');
      el.style.setProperty('--swatch-color', state.laserConfig.color || '#ef4444');
      el.style.setProperty('--swatch-h', '10px');
      el.style.setProperty('--swatch-alpha', '1');
      return;
    }
    el.classList.remove('is-laser');
    const idx = String(toolKey || '').startsWith('pen-') ? Number(toolKey.slice(4)) : 0;
    const cfg = state.penConfigs[idx] || state.penConfigs[0];
    const sample = computeStrokeSampleStyle(cfg);
    el.classList.toggle('is-dashed', sample.dashed);
    el.classList.toggle('is-highlighter', sample.isHighlighter);
    el.style.setProperty('--swatch-color', sample.color);
    el.style.setProperty('--swatch-h', `${Math.max(2.4, sample.heightPx)}px`);
    el.style.setProperty('--swatch-alpha', String(sample.opacity));
    el.style.setProperty('--swatch-dash', `${sample.dashPx}px`);
    el.style.setProperty('--swatch-gap', `${sample.gapPx}px`);
  }

  function syncCurrentPenUI() {
    if (!els.currentPenPill) return;
    const activeIsPen = isPenCycleTool(state.activeTool);
    const displayTool = activeIsPen
      ? state.activeTool
      : (isPenCycleTool(state.lastPenTool) ? state.lastPenTool : 'pen-0');
    const meta = PEN_TOOL_META[displayTool] || PEN_TOOL_META['pen-0'];
    const indexText = `${meta.index}/${meta.total}`;
    els.currentPenPill.classList.toggle('is-non-pen', !activeIsPen);
    els.currentPenPill.classList.toggle('is-laser', activeIsPen && displayTool === 'laser');
    els.currentPenPill.dataset.penTool = displayTool;
    if (els.currentPenName) els.currentPenName.textContent = meta.name;
    if (els.currentPenIndex) els.currentPenIndex.textContent = indexText;
    applySwatchVisualToEl(els.currentPenSwatch, displayTool);
    els.currentPenPill.setAttribute(
      'aria-label',
      activeIsPen
        ? `当前画笔：${meta.name} ${indexText}，点击打开画笔属性`
        : `上次画笔：${meta.name} ${indexText}，按 X 可切回，点击打开属性`,
    );
  }

  function announceToolChange(toolKey) {
    if (!els.toolAnnouncer) return;
    const meta = PEN_TOOL_META[toolKey];
    if (!meta) return;
    const suffix = toolKey === 'laser' ? '（常驻激光）' : '';
    // 清空再赋值，确保读屏软件在连续切换时每次都播报
    els.toolAnnouncer.textContent = '';
    els.toolAnnouncer.textContent = `已切换到${meta.name}${suffix}，${meta.index}/${meta.total}`;
  }

  function showPenSwitchHud(toolKey) {
    if (!els.penHud || !els.canvasStage) return;
    const meta = PEN_TOOL_META[toolKey];
    if (!meta) return;
    if (els.penHudLabel) els.penHudLabel.textContent = meta.name;
    if (els.penHudIndex) els.penHudIndex.textContent = `${meta.index}/${meta.total}`;
    applySwatchVisualToEl(els.penHudSwatch, toolKey);
    els.penHud.dataset.penTool = toolKey;
    els.penHud.hidden = false;

    const stageW = els.canvasStage.clientWidth || 960;
    const stageH = els.canvasStage.clientHeight || 640;
    const hudW = els.penHud.offsetWidth || 152;
    const hudH = els.penHud.offsetHeight || 32;
    const pos = computePenHudPosition({
      pointerPos: state.lastPointerStagePos,
      stageWidth: stageW,
      stageHeight: stageH,
      hudWidth: hudW,
      hudHeight: hudH,
    });
    els.penHud.style.setProperty('--hud-x', `${pos.x}px`);
    els.penHud.style.setProperty('--hud-y', `${pos.y}px`);
    els.penHud.classList.add('is-visible');

    clearTimeout(state.penHudTimer);
    clearTimeout(state.penHudHideTimer);
    state.penHudTimer = setTimeout(() => {
      if (!els.penHud) return;
      els.penHud.classList.remove('is-visible');
      state.penHudHideTimer = setTimeout(() => {
        if (els.penHud && !els.penHud.classList.contains('is-visible')) {
          els.penHud.hidden = true;
        }
      }, 180);
    }, 1200);
  }

  function applyPenCycleSelection(toolKey, { showHud = true } = {}) {
    // 清除任意临时按住状态，确保循环到激光笔时是“常驻激光”而非临时态
    state.keyHold.tempTool = null;
    state.keyHold.prevTool = null;
    state.keyHold.holdKey = null;
    state.keyHold.holdStartedAt = 0;
    selectTool(toolKey, { togglePopover: false, temporary: false, persistPen: true, announce: true });
    if (showHud) showPenSwitchHud(toolKey);
    if (toolKey === 'laser') {
      showToast('激光笔（常驻）· 按 X 切回墨黑钢笔', 'info', 2000);
    }
  }

  function cyclePenTool(direction = 1, { showHud = true } = {}) {
    const nextTool = computeNextPenTool({
      activeTool: state.activeTool,
      lastPenTool: state.lastPenTool,
      direction,
      pendingTool: state.pendingPenSwitch ? state.pendingPenSwitch.toolKey : null,
    });
    if (state.isStrokeActive) {
      state.pendingPenSwitch = { toolKey: nextTool, showHud };
      return nextTool;
    }
    state.pendingPenSwitch = null;
    applyPenCycleSelection(nextTool, { showHud });
    return nextTool;
  }

  function flushPendingPenCycle() {
    const pending = state.pendingPenSwitch;
    if (!pending) return;
    state.pendingPenSwitch = null;
    applyPenCycleSelection(pending.toolKey, { showHud: pending.showHud });
  }

  // #156：5 枚 24×24 极简动态墨色 SVG 笔尖光标（占位色 #1F2933 在运行时替换为当前墨水色）
  const TOOL_CURSOR_SVGS = {
    fountain: {
      hx: 3,
      hy: 21,
      svg: '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none"><path d="M3 21L6.5 11.5L13.5 4.5L19.5 10.5L12.5 17.5L3 21Z" fill="#FFFFFF" fill-opacity="0.92" stroke="#374151" stroke-width="1.4" stroke-linejoin="round"/><path d="M3 21L9.5 14.5" stroke="#374151" stroke-width="1.2" stroke-linecap="round"/><circle cx="10.5" cy="13.5" r="1.4" fill="#1F2933"/><path d="M3 21L6.2 17.8L4.8 16.4L3 21Z" fill="#1F2933"/></svg>',
    },
    brush: {
      hx: 2,
      hy: 22,
      svg: '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" fill="none" viewBox="0 0 24 24"><path d="M12.8 11.2L19.6 4.4C20.2 3.8 21.1 3.8 21.6 4.3C22.1 4.8 22.1 5.7 21.5 6.3L14.7 13.1L12.8 11.2Z" fill="#FFFFFF" fill-opacity="0.94" stroke="#374151" stroke-width="1.35" stroke-linejoin="round"/><path d="M10.4 13.6L12.8 11.2L14.7 13.1L12.3 15.5L10.4 13.6Z" fill="#D1D5DB" stroke="#374151" stroke-width="1.2" stroke-linejoin="round"/><path d="M2 22C2.9 18.8 5.2 15.5 8.8 14.2C9.6 13.9 10.1 13.7 10.4 13.6L12.3 15.5C12.2 15.8 12 16.3 11.7 17.1C10.4 20.5 6.2 22 2 22Z" fill="#1F2933" stroke="#FFFFFF" stroke-width="0.9" stroke-linejoin="round"/></svg>',
    },
    pencil: {
      hx: 3,
      hy: 21,
      svg: '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none"><path d="M16.8 3.6L20.4 7.2L9.2 18.4L3 21L5.6 14.8L16.8 3.6Z" fill="#FFFFFF" fill-opacity="0.94" stroke="#374151" stroke-width="1.35" stroke-linejoin="round"/><path d="M14.2 6.2L17.8 9.8" stroke="#6B7280" stroke-width="1.1"/><path d="M5.6 14.8L9.2 18.4" stroke="#374151" stroke-width="1.2"/><path d="M3 21L4.7 16.9L7.1 19.3L3 21Z" fill="#1F2933"/></svg>',
    },
    fineliner: {
      hx: 3,
      hy: 21,
      svg: '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none"><path d="M17.2 3.8L20.2 6.8L10.6 16.4L7.6 13.4L17.2 3.8Z" fill="#FFFFFF" fill-opacity="0.94" stroke="#374151" stroke-width="1.35" stroke-linejoin="round"/><path d="M7.6 13.4L5.2 17.8L6.2 18.8L10.6 16.4Z" fill="#E5E7EB" stroke="#374151" stroke-width="1.2" stroke-linejoin="round"/><path d="M5.2 17.8L3 21" stroke="#1F2933" stroke-width="1.8" stroke-linecap="round"/><path d="M14.2 6.8L17.2 9.8" stroke="#1F2933" stroke-width="1.35"/></svg>',
    },
    highlighter: {
      hx: 4,
      hy: 20,
      svg: '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none"><path d="M15.4 3.8L20.2 8.6L11.6 17.2L6.8 12.4L15.4 3.8Z" fill="#FFFFFF" fill-opacity="0.92" stroke="#374151" stroke-width="1.35" stroke-linejoin="round"/><path d="M6.8 12.4L11.6 17.2L7.8 19.5L4 20L4.5 16.2L6.8 12.4Z" fill="#1F2933" fill-opacity="0.55" stroke="#374151" stroke-width="1.2" stroke-linejoin="round"/><line x1="4" y1="20" x2="7.8" y2="19.5" stroke="#1F2933" stroke-width="2" stroke-linecap="round"/></svg>',
    },
    eraser: {
      hx: 6,
      hy: 20,
      svg: '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none"><path d="M14.2 4.2L20.2 10.2C20.9 10.9 20.9 12 20.2 12.7L11.9 21H6.6L3.6 18C2.9 17.3 2.9 16.2 3.6 15.5L11.7 4.2C12.4 3.5 13.5 3.5 14.2 4.2Z" fill="#FFFFFF" fill-opacity="0.95" stroke="#374151" stroke-width="1.4" stroke-linejoin="round"/><path d="M8.6 9.8L14.6 15.8" stroke="#374151" stroke-width="1.2"/><path d="M3.6 15.5L6.6 18L11.9 21H6.6L3.6 18C2.9 17.3 2.9 16.2 3.6 15.5Z" fill="#E5E7EB"/></svg>',
    },
  };

  function buildToolCursorUrl(kind, inkHex = '#1F2933') {
    const tpl = TOOL_CURSOR_SVGS[kind];
    if (!tpl) return '';
    const safeInk = /^#[0-9a-fA-F]{3,8}$/.test(String(inkHex || '')) ? String(inkHex) : '#1F2933';
    const colored = tpl.svg.replaceAll('#1F2933', safeInk);
    const encoded = encodeURIComponent(colored)
      .replace(/%20/g, ' ')
      .replace(/%3D/g, '=')
      .replace(/%3A/g, ':')
      .replace(/%2F/g, '/');
    return `url("data:image/svg+xml,${encoded}") ${tpl.hx} ${tpl.hy}, crosshair`;
  }

  // 工具栏图标 ↔ 画布动态笔尖光标 1:1 映射（均 45° 朝左下，与设计稿完全一致）
  function resolveToolCursorKind(toolKey, penConfigs = state.penConfigs) {
    const key = String(toolKey || 'pen-0');
    if (key === 'eraser') return 'eraser';
    if (!key.startsWith('pen-')) return '';
    const idx = Number(key.slice(4));
    const cfg = Array.isArray(penConfigs) ? penConfigs[idx] : null;
    if (cfg?.isHighlighter || cfg?.nib === 'highlighter') return 'highlighter';
    if (cfg?.nib === 'brush' || cfg?.shape === 'brush' || cfg?.nib === 'marker') return 'brush';
    if (cfg?.nib === 'pencil') return 'pencil';
    if (idx === 1) return 'pencil';
    if (idx === 2) return 'fineliner';
    if (idx === 3) return 'brush';
    return 'fountain';
  }

  function syncCanvasStageCursorAttr() {
    if (!els.canvasStage) return;
    const toolKey = String(state.activeTool || 'pen-0');
    els.canvasStage.dataset.tool = toolKey;
    const cursorKind = resolveToolCursorKind(toolKey, state.penConfigs);
    if (toolKey.startsWith('pen-') && cursorKind) {
      const idx = Number(toolKey.slice(4));
      const cfg = state.penConfigs[idx];
      if (cfg) {
        els.canvasStage.dataset.nib = cfg.isHighlighter ? 'highlighter' : (cfg.nib || 'fountain');
      } else {
        delete els.canvasStage.dataset.nib;
      }
      const cursorUrl = buildToolCursorUrl(cursorKind, cfg?.color || '#1F2933');
      if (cursorUrl) {
        els.canvasStage.dataset.toolCursor = cursorKind;
        els.canvasStage.style.setProperty('--wb-tool-cursor', cursorUrl);
      }
    } else if (cursorKind === 'eraser') {
      delete els.canvasStage.dataset.nib;
      const cursorUrl = buildToolCursorUrl('eraser', '#1F2933');
      els.canvasStage.dataset.toolCursor = 'eraser';
      els.canvasStage.style.setProperty('--wb-tool-cursor', cursorUrl);
    } else {
      delete els.canvasStage.dataset.nib;
      delete els.canvasStage.dataset.toolCursor;
      els.canvasStage.style.removeProperty('--wb-tool-cursor');
    }
    if (state.penHover?.active && typeof ensureLaserLoop === 'function') {
      ensureLaserLoop();
    }
  }

  function updatePenSizeSliderPreviewLightweight(idx) {
    const cfg = state.penConfigs[idx];
    if (!cfg) return;
    if (els.popSizeValue) els.popSizeValue.textContent = `${cfg.thickness}px`;
    if (els.popStrokePath) {
      const strokePx = Math.max(1.4, Math.min(cfg.isHighlighter ? 16 : 10, cfg.thickness * (cfg.isHighlighter ? 0.52 : 0.95)));
      els.popStrokePath.setAttribute('d', 'M12 16 C 58 6, 98 22, 148 12 S 188 10, 208 14');
      els.popStrokePath.setAttribute('fill', 'none');
      els.popStrokePath.setAttribute('stroke', cfg.color);
      els.popStrokePath.setAttribute('stroke-width', String(strokePx));
      els.popStrokePath.setAttribute('stroke-opacity', String(cfg.alpha < 1 ? 0.52 : 1));
      if (cfg.dashed) {
        els.popStrokePath.setAttribute('stroke-dasharray', `${Math.max(7, strokePx * 2.5)} ${Math.max(5, strokePx * 1.8)}`);
      } else {
        els.popStrokePath.removeAttribute('stroke-dasharray');
      }
    }
    if (els.popPen) {
      els.popPen.querySelectorAll('[data-size-preset]').forEach((btn) => {
        const val = cfg.presets[btn.dataset.sizePreset];
        btn.classList.toggle('is-active', Math.abs(cfg.thickness - val) < 0.25);
      });
    }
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

  // 套索选区局部改造：不改动 vendor 的 js-draw bundle，只在题有据的 SelectionTool 实例上做行为修正。
  function patchLassoSelectionBuilder(tool) {
    const builder = tool?.selectionBuilder;
    if (!builder || builder.__wbLassoLoose || !Array.isArray(builder.boundaryPoints)) return;
    if (tool.modeValue && typeof tool.modeValue.get === 'function' && tool.modeValue.get() !== 'lasso') return;
    builder.__wbLassoLoose = true;
    builder.resolveInternal = function resolveLassoInternal(image) {
      if (typeof this.previewPath !== 'function' || typeof image?.getComponentsIntersecting !== 'function') return [];
      const path = this.previewPath();
      const candidates = image.getComponentsIntersecting(path.bbox) || [];
      return candidates.filter((component) => {
        if (!component || typeof component.getExactBBox !== 'function') return false;
        const bbox = component.getExactBBox();
        if (bbox && path.closedContainsRect(bbox)) return true;
        // 圈到包围盒中心或任一关键点即算选中：不再因套索线擦过笔画边缘而漏掉一半图形
        if (bbox?.center && path.closedContainsPoint(bbox.center)) return true;
        if (typeof component.keyPoints === 'function') {
          for (const pt of component.keyPoints() || []) {
            if (pt && path.closedContainsPoint(pt)) return true;
          }
        }
        return false;
      });
    };
  }

  function patchActiveLassoSelectionBox() {
    const tool = state.tools && state.tools.select;
    const box = tool?.selectionBox;
    if (!box || box.__wbLassoPatched) return;
    box.__wbLassoPatched = true;
    // 松手时选区中心出屏不再自动 scrollTo 平移视口
    box.scrollTo = () => false;
    // 隐藏并停用 js-draw 默认的缩放手柄/旋转手柄/右上角菜单命中（30x30 命中框覆盖选区内部会导致想移动却拉成变形）；
    // 统一使用选区空白/图形区域整体拖动，缩放等操作走套索魔法条 #wbLassoBar。
    box.innerContainer?.classList?.add('-hide-handles');
    for (const widget of box.childwidgets || []) {
      if (!widget) continue;
      if (typeof widget.containsPoint === 'function') widget.containsPoint = () => false;
      if (widget.element) widget.element.style.display = 'none';
    }
  }

  function configureLassoSelectionBehavior() {
    const tool = state.tools && state.tools.select;
    if (!tool) return;
    // 圈中后不自动 zoomToSelection（js-draw 默认会把选区平移/缩小到屏幕中心 4/5 区域，造成圈完物体集体换位）
    tool.zoomToSelection = () => {};
    if (tool.autoscroller && !tool.autoscroller.__wbLassoNoPan) {
      try { tool.autoscroller.stop?.(); } catch (_) { /* ignore */ }
      const noop = () => {};
      tool.autoscroller.start = noop;
      tool.autoscroller.stop = noop;
      tool.autoscroller.onPointerMove = noop;
      tool.autoscroller.__wbLassoNoPan = true;
    }
    if (tool.__wbLassoConfigured) {
      patchActiveLassoSelectionBox();
      return;
    }
    tool.__wbLassoConfigured = true;
    const origOnPointerDown = tool.onPointerDown;
    if (typeof origOnPointerDown === 'function') {
      tool.onPointerDown = function (...args) {
        const result = origOnPointerDown.apply(this, args);
        patchLassoSelectionBuilder(this);
        return result;
      };
    }
    const origSetSelection = tool.setSelection;
    if (typeof origSetSelection === 'function') {
      tool.setSelection = function (...args) {
        const result = origSetSelection.apply(this, args);
        patchActiveLassoSelectionBox();
        return result;
      };
    }
    const EditorEventType = window.jsdraw?.EditorEventType;
    if (EditorEventType?.SelectionUpdated && state.editor?.notifier?.on) {
      state.editor.notifier.on(EditorEventType.SelectionUpdated, () => {
        patchActiveLassoSelectionBox();
      });
    }
    patchActiveLassoSelectionBox();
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
    window.Undo?.notify?.('whiteboard');
    // 只有激光覆盖层上确有手柄 / 高亮 / 拖拽反馈时才重绘；普通笔迹提交后整屏清屏纯属浪费。
    const hasOverlay = Boolean(
      state.activeParamShapeEntry || state.armedShapeMoveEntry || state.lastSnappedEntry
      || state.activeSnapRing || state.objectSnapFeedback || state.selectedSharedNodeId
      || state.shapeDrag?.active || state.imageDrag?.active || state.cardFigDrag?.active || state.cardResizeDrag?.active
      || state.paramHandleDrag?.active || state.spaceDrag?.active
      || state.axesInteraction?.active || state.axesSnip?.dragging || state.axesHover
      || state.mathPanel?.open || state.paramCard?.open
      || state.fxParticles?.length
      || state.laserState?.trailPoints?.length || state.laserState?.lingerStrokes?.length
    );
    if (hasOverlay && typeof ensureLaserLoop === 'function') ensureLaserLoop();
  }

  function closeToolPopover() {
    const wasOpen = state.openPopoverTool != null
      || (els.toolPopover && !els.toolPopover.hidden)
      || Boolean(els.canvasStage?.classList.contains('has-popover'));
    state.openPopoverTool = null;
    if (!wasOpen) return;
    if (els.toolPopover) els.toolPopover.hidden = true;
    if (els.canvasStage) els.canvasStage.classList.remove('has-popover');
  }

  function renderSwatchRow(container, swatches, activeHex, onPick, { allowCustom = true } = {}) {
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
    if (allowCustom) {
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
  }

  function syncPopoverContents(toolKey) {
    const panes = [els.popPen, els.popLaser, els.popSpace, els.popEraser, els.popSelect, els.popText];
    panes.forEach((p) => { if (p) p.hidden = true; });

    if (toolKey.startsWith('pen-')) {
      const idx = Number(toolKey.slice(4));
      const cfg = state.penConfigs[idx];
      if (!cfg || !els.popPen) return;
      els.popPen.hidden = false;
      const swatches = cfg.isHighlighter ? HIGHLIGHT_SWATCHES : INK_SWATCHES;
      renderSwatchRow(els.popColors, swatches, cfg.color, (hex) => {
        cfg.color = hex;
        applyPenConfig(idx, { persist: true });
        syncPopoverContents(toolKey);
      });
      els.popSizeSlider.max = String(cfg.max || 24);
      els.popSizeSlider.value = String(cfg.thickness);
      els.popSizeValue.textContent = `${cfg.thickness}px`;
      if (els.popStrokePath) {
        const strokePx = Math.max(1.4, Math.min(20, cfg.thickness * (cfg.isHighlighter ? 0.56 : 1.05)));
        const engine = window.WhiteboardInkEngine;
        const canPreviewNib = Boolean(
          !cfg.isHighlighter
          && !cfg.dashed
          && engine
          && typeof engine.computeWritingStrokeOutline === 'function'
          && typeof engine.outlineToSvgPathD === 'function'
        );
        if (canPreviewNib) {
          const demoSamples = [];
          for (let k = 0; k <= 24; k += 1) {
            const u = k / 24;
            const x = 14 + u * 192;
            const y = 14 + Math.sin(u * Math.PI * 2.15) * 5.2;
            const speedBoost = u > 0.72 ? 4 : 18;
            const w = strokePx * (0.86 + Math.sin(u * Math.PI) * 0.28);
            demoSamples.push({ x, y, width: w, time: k * speedBoost });
          }
          const demoOutline = engine.computeWritingStrokeOutline(demoSamples, {
            nib: cfg.nib || 'fountain',
            scale: 1,
            isFinal: true,
            pressureEnabled: Boolean(cfg.pressure),
          });
          const demoD = engine.outlineToSvgPathD(demoOutline);
          if (demoD) {
            els.popStrokePath.setAttribute('d', demoD);
            els.popStrokePath.setAttribute('fill', cfg.color);
            els.popStrokePath.setAttribute('fill-opacity', String(cfg.alpha < 1 ? 0.52 : 1));
            els.popStrokePath.setAttribute('stroke', 'none');
            els.popStrokePath.removeAttribute('stroke-dasharray');
          }
        } else {
          els.popStrokePath.setAttribute('d', 'M12 16 C 58 6, 98 22, 148 12 S 188 10, 208 14');
          els.popStrokePath.setAttribute('fill', 'none');
          els.popStrokePath.setAttribute('stroke', cfg.color);
          els.popStrokePath.setAttribute('stroke-width', String(strokePx));
          els.popStrokePath.setAttribute('stroke-opacity', String(cfg.alpha < 1 ? 0.52 : 1));
          if (cfg.dashed) {
            els.popStrokePath.setAttribute('stroke-dasharray', `${Math.max(7, strokePx * 2.5)} ${Math.max(5, strokePx * 1.8)}`);
          } else {
            els.popStrokePath.removeAttribute('stroke-dasharray');
          }
        }
      }

      els.popPen.querySelectorAll('[data-size-preset]').forEach((btn) => {
        const val = cfg.presets[btn.dataset.sizePreset];
        btn.classList.toggle('is-active', Math.abs(cfg.thickness - val) < 0.25);
      });
      if (els.popNibRow) {
        els.popNibRow.hidden = Boolean(cfg.isHighlighter);
      }
      if (els.popNib) {
        const activeNib = cfg.nib || 'fountain';
        els.popNib.querySelectorAll('button[data-nib]').forEach((btn) => {
          btn.classList.toggle('is-active', btn.dataset.nib === activeNib);
        });
      }
      if (els.popLineStyle) {
        els.popLineStyle.querySelectorAll('button[data-line-style]').forEach((btn) => {
          btn.classList.toggle('is-active', (btn.dataset.lineStyle === 'dashed') === Boolean(cfg.dashed));
        });
      }
      els.popShapes.querySelectorAll('button[data-shape]').forEach((btn) => {
        btn.classList.toggle('is-active', btn.dataset.shape === cfg.shape);
      });
      if (els.popSolidShapes) {
        els.popSolidShapes.querySelectorAll('button[data-shape]').forEach((btn) => {
          btn.classList.toggle('is-active', btn.dataset.shape === cfg.shape);
        });
      }
      if (els.popStabBtn) els.popStabBtn.setAttribute('aria-pressed', String(Boolean(cfg.stabilization)));
      if (els.popAutoShapeBtn) els.popAutoShapeBtn.setAttribute('aria-pressed', String(Boolean(cfg.autocorrect)));
      if (els.popScratchBtn) els.popScratchBtn.setAttribute('aria-pressed', String(Boolean(cfg.scratchErase)));
      if (els.popSnapBtn) els.popSnapBtn.setAttribute('aria-pressed', String(Boolean(cfg.snapAnchors)));
      if (els.popGridSnapBtn) els.popGridSnapBtn.setAttribute('aria-pressed', String(Boolean(state.gridSnap)));
      if (els.popPressureBtn) els.popPressureBtn.setAttribute('aria-pressed', String(Boolean(cfg.pressure)));
      if (els.popVelocityPressureBtn) {
        els.popVelocityPressureBtn.hidden = Boolean(cfg.isHighlighter);
        els.popVelocityPressureBtn.setAttribute('aria-pressed', String(Boolean(state.velocityPressure)));
      }
      if (els.popPressureCurveRow) {
        els.popPressureCurveRow.hidden = Boolean(cfg.isHighlighter || !cfg.pressure);
      }
      if (els.popPressureCurve) {
        els.popPressureCurve.querySelectorAll('button[data-pressure-curve]').forEach((btn) => {
          btn.classList.toggle('is-active', btn.dataset.pressureCurve === state.pressureCurve);
        });
      }
      if (els.stylusStatusBar) {
        els.stylusStatusBar.hidden = Boolean(cfg.isHighlighter || !cfg.pressure);
        if (!els.stylusStatusBar.hidden) updateStylusStatusUi({ force: true });
      }
      if (els.popHoldDelayRow) els.popHoldDelayRow.hidden = !cfg.autocorrect;
      if (els.popHoldDelay) {
        els.popHoldDelay.querySelectorAll('button[data-hold-ms]').forEach((btn) => {
          btn.classList.toggle('is-active', Number(btn.dataset.holdMs) === state.holdDelayMs);
        });
      }
    } else if (toolKey === 'laser' && els.popLaser) {
      els.popLaser.hidden = false;
      if (els.popLaserMode) {
        els.popLaserMode.querySelectorAll('button[data-laser-mode]').forEach((btn) => {
          btn.classList.toggle('is-active', btn.dataset.laserMode === state.laserConfig.mode);
        });
      }
      renderSwatchRow(els.popLaserColors, LASER_SWATCHES, state.laserConfig.color, (hex) => {
        state.laserConfig.color = hex;
        saveLaserConfig();
        syncPopoverContents('laser');
      }, { allowCustom: false });
    } else if (toolKey === 'space' && els.popSpace) {
      els.popSpace.hidden = false;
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

  function closeAidsMenu() {
    if (!els.aidsPopover || els.aidsPopover.hidden) return;
    els.aidsPopover.hidden = true;
    if (els.aidsMenuBtn) els.aidsMenuBtn.setAttribute('aria-expanded', 'false');
  }

  function syncAidsMenuIndicator() {
    const active = Boolean(
      state.activeTool === 'laser'
      || state.activeTool === 'space'
      || state.ruler?.visible
      || state.curtain?.visible,
    );
    if (els.aidsMenuBtn) {
      els.aidsMenuBtn.classList.toggle('has-active-aid', active);
      els.aidsMenuBtn.classList.toggle('has-active-laser', state.activeTool === 'laser');
    }
    if (els.aidsActiveDot) els.aidsActiveDot.hidden = !active;
  }

  function openToolPopover(toolKey, anchorBtn) {
    if (!els.toolPopover || !els.canvasStage) return;
    const supported = ['pen-0', 'pen-1', 'pen-2', 'pen-3', 'pen-4', 'laser', 'space', 'eraser', 'select', 'text'];
    if (!supported.includes(toolKey)) {
      closeToolPopover();
      return;
    }
    const effectiveAnchor = (anchorBtn && els.aidsPopover && els.aidsPopover.contains(anchorBtn))
      ? (els.aidsMenuBtn || anchorBtn)
      : anchorBtn;
    closeAidsMenu();
    state.openPopoverTool = toolKey;
    syncPopoverContents(toolKey);
    els.toolPopover.hidden = false;
    els.canvasStage.classList.add('has-popover');

    // 紧贴点击图标的正下方对齐，且指向箭头精确对准按钮中心
    const stageRect = els.canvasStage.getBoundingClientRect();
    const btnRect = effectiveAnchor ? effectiveAnchor.getBoundingClientRect() : null;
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

  function selectTool(toolKey, { togglePopover = false, anchorBtn = null, temporary = false, persistPen = true, announce = false } = {}) {
    const wasActive = state.activeTool === toolKey;
    state.activeTool = toolKey;
    if (!temporary && isPenCycleTool(toolKey)) {
      state.lastPenTool = toolKey;
      if (persistPen) writePref(STORAGE_KEYS.activePenTool, toolKey);
    }
    syncCanvasStageCursorAttr();
    syncCurrentPenUI();
    syncAidsMenuIndicator();
    if (announce) announceToolChange(toolKey);
    if (els.toolDock) {
      els.toolDock.querySelectorAll('button[data-tool]').forEach((btn) => {
        const active = btn.dataset.tool === toolKey;
        btn.classList.toggle('is-active', active);
        btn.setAttribute('aria-pressed', String(active));
      });
    }

    const isLaser = toolKey === 'laser';
    const isSpace = toolKey === 'space';

    if (els.laserCanvas) {
      els.laserCanvas.classList.toggle('is-interactive', isLaser);
      if (!isLaser) {
        state.laserState.pointerDown = false;
        state.laserState.hoverPt = null;
        state.laserState.activeLinger = null;
      } else {
        ensureLaserLoop();
      }
    }
    syncInsertSpaceOverlay(isSpace);

    if (!isLaser && !isSpace) {
      let target = null;
      if (toolKey.startsWith('pen-')) target = state.tools.pens[Number(toolKey.slice(4))];
      else if (toolKey === 'eraser') target = state.tools.eraser;
      else if (toolKey === 'select') target = state.tools.select;
      else if (toolKey === 'text') target = state.tools.text;
      else if (toolKey === 'pan') target = state.tools.pan;

      if (target && typeof target.setEnabled === 'function') {
        target.setEnabled(true);
      }
    }

    if (toolKey !== 'select') {
      hideLassoMagicBar();
    } else {
      if (typeof hideSnapPill === 'function') hideSnapPill();
      configureLassoSelectionBehavior();
      setTimeout(() => {
        patchActiveLassoSelectionBox();
        syncLassoMagicBar();
      }, 20);
    }
    if (typeof cancelShapeDrag === 'function') cancelShapeDrag();
    if (typeof clearArmedShapeMove === 'function') clearArmedShapeMove();
    if (typeof hideAxesPrompt === 'function') hideAxesPrompt();
    if (typeof cancelPhotoManipulations === 'function') cancelPhotoManipulations();
    if (typeof syncPhotoOverlays === 'function') syncPhotoOverlays();

    if (toolKey === 'geo') {
      for (const penTool of (state.tools.pens || [])) penTool?.setEnabled?.(false);
      state.tools.eraser?.setEnabled?.(false);
      state.tools.select?.setEnabled?.(false);
      state.tools.text?.setEnabled?.(false);
      hideSnapPill();
      if (typeof closeAidsMenu === 'function') closeAidsMenu();
    }
    if (state.geoController) state.geoController.onToolChanged(toolKey);

    if (togglePopover && wasActive) {
      if (state.openPopoverTool === toolKey) closeToolPopover();
      else openToolPopover(toolKey, anchorBtn);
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
    state.shapeAnchorMap.clear();
    if (typeof cancelShapeDrag === 'function') cancelShapeDrag();
    if (typeof clearArmedShapeMove === 'function') clearArmedShapeMove();
    if (typeof clearCanvasImageOverlay === 'function') clearCanvasImageOverlay();
    if (typeof hideCardFigBar === 'function') hideCardFigBar();
    if (typeof hideCardResizeBar === 'function') hideCardResizeBar();
    if (typeof syncPhotoOverlays === 'function') syncPhotoOverlays();
    if (typeof hideAxesPrompt === 'function') hideAxesPrompt();
    if (state.dismissedAxesPairs) state.dismissedAxesPairs.clear();
    hideSnapPill();
    hideLassoMagicBar();
    closeToolPopover();
    showToast('已清空当前页（按 Ctrl+Z 可撤销）', 'info', 2400);
  }

  // ------------------------- OneNote 级智能图形 / 划拉擦除 / 磁吸 / 激光笔 / 教具引擎 -------------------------

  function collectCanvasAnchorsInScreenSpace(excludeId = null) {
    const editor = state.editor;
    const jd = window.jsdraw;
    if (!editor?.image || !editor?.viewport || !jd?.Vec2) return [];
    const vp = editor.viewport;
    const visible = vp.visibleRect;
    const elems = typeof editor.image.getElementsIntersectingRegion === 'function' && visible
      ? editor.image.getElementsIntersectingRegion(visible)
      : (typeof editor.image.getAllElements === 'function' ? editor.image.getAllElements() : []);
    const out = [];
    const seen = new Set();
    const pushPt = (canvasPt, kind) => {
      if (!canvasPt || !Number.isFinite(canvasPt.x) || !Number.isFinite(canvasPt.y)) return;
      const sp = vp.canvasToScreen(jd.Vec2.of(canvasPt.x, canvasPt.y));
      const key = `${Math.round(sp.x / 4)}:${Math.round(sp.y / 4)}`;
      if (seen.has(key)) return;
      seen.add(key);
      out.push({ x: sp.x, y: sp.y, kind });
    };

    for (let i = 0; i < elems.length; i += 1) {
      const el = elems[i];
      if (!el || (excludeId && el.getId?.() === excludeId)) continue;
      if (typeof el.isBackground === 'function' && el.isBackground()) continue;
      if (isQuestionCardComponent(el) || el === state.questionCardElement) continue;
      const elId = typeof el.getId === 'function' ? el.getId() : null;
      if (elId && state.shapeAnchorMap.has(elId)) {
        const stored = state.shapeAnchorMap.get(elId);
        for (let j = 0; j < stored.length; j += 1) pushPt(stored[j], stored[j].kind || 'vertex');
        continue;
      }
      // 对于从 SVG 载入或普通手写笔迹，提取起止端点便于辅助线对齐
      if (Array.isArray(el.parts) && el.parts.length > 0 && el.parts.length <= 16) {
        const firstPart = el.parts[0];
        const lastPart = el.parts[el.parts.length - 1];
        if (firstPart?.startPoint) pushPt(firstPart.startPoint, 'endpoint');
        const cmds = lastPart?.commands;
        if (Array.isArray(cmds) && cmds.length > 0) {
          const tail = cmds[cmds.length - 1];
          const tailPt = tail?.endPoint || tail?.point || null;
          if (tailPt) pushPt(tailPt, 'endpoint');
        }
      }
    }
    return out;
  }

  function setInputMode(mode) {
    const next = mode === 'pen' ? 'pen' : 'mouse';
    if (next === 'pen' && !state.mouseInteractOnly && readPref(STORAGE_KEYS.mouseInteractOnly, '') !== '0') {
      // 首次感知数位笔即自动分离「笔写字 / 鼠标仅交互」，避免放下笔用鼠标交互时误画出墨迹
      applyMouseInteractOnly(true, { persist: true, deferUi: true });
    }
    if (state.inputMode === next) return;
    // 先记下当前是否有任何需要激光覆盖层重绘的内容；空白画布第一次落笔不应触发整屏清屏。
    const hadOverlay = Boolean(
      state.axesHover || state.activeSnapRing || state.objectSnapFeedback
      || state.activeParamShapeEntry || state.armedShapeMoveEntry || state.lastSnappedEntry
      || state.selectedSharedNodeId || state.activeImageOverlay?.subtle || state.activeImageOverlay?.showPill
      || state.fxParticles?.length
      || state.laserState?.trailPoints?.length || state.laserState?.lingerStrokes?.length
      || els.canvasStage?.classList?.contains?.('is-shape-move-hover')
      || els.canvasStage?.classList?.contains?.('is-param-handle-hover')
      || els.canvasStage?.classList?.contains?.('is-eq-label-hover')
      || els.canvasStage?.classList?.contains?.('is-axes-interactive-hover')
    );
    state.inputMode = next;
    const applyModeUi = () => {
      const cur = state.inputMode === 'pen' ? 'pen' : 'mouse';
      if (els.canvasStage) els.canvasStage.dataset.inputMode = cur;
      if (document.documentElement?.dataset) document.documentElement.dataset.wbInputMode = cur;
      if (typeof syncQuestionCardResizeOverlay === 'function') syncQuestionCardResizeOverlay();
    };
    if (typeof Promise === 'function') {
      // 输入源切换多半发生在 pointerdown 首行，延后到事件结束再写 data 属性，
      // 避免抬笔/落笔路径上同步 flush 样式与布局。
      Promise.resolve().then(applyModeUi);
    } else {
      applyModeUi();
    }
    if (next === 'pen') {
      if (typeof hideCardResizeBar === 'function') hideCardResizeBar();
      if (els.cardResizeHandle) els.cardResizeHandle.hidden = true;
      if (state.activeImageOverlay?.subtle && !state.activeImageOverlay?.showPill) {
        clearCanvasImageOverlay();
      }
      if (state.axesHover) {
        state.axesHover = null;
        els.canvasStage?.classList.remove('is-axes-interactive-hover');
      }
      els.canvasStage?.classList.remove('is-param-handle-hover');
      setShapeMoveHover(false);
    } else if (typeof clearPenHoverState === 'function') {
      clearPenHoverState({ markLeft: false, redraw: true });
    }
    // 切换输入源时立即刷新覆盖层：仅当确有覆盖层需要擦除/重绘时才启动激光帧循环。
    if (hadOverlay && typeof ensureLaserLoop === 'function') ensureLaserLoop();
  }

  // #155：端点吸附自动合并为共享顶点，联动拖拽与显式 [分解]
  function sharedEndpointKey(elementId, handleId) {
    return `${elementId}:${handleId}`;
  }

  function sharedPairKey(a, b) {
    return a < b ? `${a}|${b}` : `${b}|${a}`;
  }

  function isSharedPairIgnored(keyA, keyB) {
    const now = Date.now();
    const key = sharedPairKey(keyA, keyB);
    const until = state.splitIgnorePairs.get(key);
    if (!until) return false;
    if (until <= now) {
      state.splitIgnorePairs.delete(key);
      return false;
    }
    return true;
  }

  function rebuildLineEntryGeometry(entry, nextShape) {
    const editor = state.editor;
    const jd = window.jsdraw;
    const engine = window.WhiteboardInkEngine;
    if (!entry?.element || !nextShape || !editor?.viewport || !jd || !engine) return null;
    const subpaths = engine.buildShapeSubpaths(nextShape, {
      dashLen: entry.dashLen || 12,
      gapLen: entry.gapLen || 8,
    });
    const rebuilt = engine.buildJsDrawStrokeFromSubpaths(jd, editor.viewport, subpaths, {
      color: entry.color,
      widthCanvas: entry.widthCanvas,
      isScreenSpace: false,
    });
    if (!rebuilt) return null;
    attachParametricMetadata(rebuilt, nextShape);
    return rebuilt;
  }

  function pruneStaleSharedNodes() {
    const liveIds = new Set(Array.from(state.snappedShapeMap.keys()));
    for (const [nodeId, node] of state.sharedNodes.entries()) {
      node.members = node.members.filter((m) => liveIds.has(m.elementId));
      if (node.members.length < 2) {
        node.members.forEach((m) => {
          state.sharedNodeByEndpoint.delete(sharedEndpointKey(m.elementId, m.handleId));
        });
        state.sharedNodes.delete(nodeId);
        if (state.selectedSharedNodeId === nodeId) {
          state.selectedSharedNodeId = null;
          hideSharedNodeSplitPill();
        }
      }
    }
  }

  function mergeLineEndpointsIntoSharedNodes(entry) {
    const elId = entry?.element?.getId?.();
    const shape = entry?.shapeScreen;
    if (!elId || !shape || (shape.kind !== 'line' && shape.kind !== 'arrow')) return;
    if (!shape.start || !shape.end) return;
    pruneStaleSharedNodes();
    const TOL = 10;
    const vp = state.editor?.viewport;
    const jd = window.jsdraw;
    let mergedAny = false;
    for (const handleId of ['start', 'end']) {
      const pt = shape[handleId];
      const selfKey = sharedEndpointKey(elId, handleId);
      if (state.sharedNodeByEndpoint.has(selfKey)) continue;
      let targetNode = null;
      let bestDist = TOL;
      for (const other of state.snappedShapeMap.values()) {
        const otherId = other?.element?.getId?.();
        const os = other?.shapeScreen;
        if (!otherId || otherId === elId || !os || (os.kind !== 'line' && os.kind !== 'arrow')) continue;
        if (!os.start || !os.end) continue;
        for (const otherHandle of ['start', 'end']) {
          const otherKey = sharedEndpointKey(otherId, otherHandle);
          if (isSharedPairIgnored(selfKey, otherKey)) continue;
          const opt = os[otherHandle];
          const d = Math.hypot(pt.x - opt.x, pt.y - opt.y);
          if (d <= bestDist) {
            bestDist = d;
            const existingNodeId = state.sharedNodeByEndpoint.get(otherKey);
            if (existingNodeId && state.sharedNodes.has(existingNodeId)) {
              targetNode = state.sharedNodes.get(existingNodeId);
            } else {
              const newId = `node_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
              targetNode = {
                id: newId,
                x: opt.x,
                y: opt.y,
                members: [{ elementId: otherId, handleId: otherHandle }],
              };
              state.sharedNodes.set(newId, targetNode);
              state.sharedNodeByEndpoint.set(otherKey, newId);
            }
          }
        }
      }
      if (targetNode) {
        if (!targetNode.members.some((m) => m.elementId === elId && m.handleId === handleId)) {
          targetNode.members.push({ elementId: elId, handleId });
        }
        state.sharedNodeByEndpoint.set(selfKey, targetNode.id);
        shape[handleId] = { x: targetNode.x, y: targetNode.y };
        mergedAny = true;
        if (vp && jd?.Vec2) {
          const sp = vp.canvasToScreen(jd.Vec2.of(targetNode.x, targetNode.y));
          showActiveSnapRing({ x: sp.x, y: sp.y });
          triggerFxRipple(sp.x, sp.y, '#374151');
        }
      }
    }
    if (mergedAny && typeof entry.element === 'object' && state.editor?.image) {
      if (Array.isArray(shape.anchors)) state.shapeAnchorMap.set(elId, shape.anchors);
    }
  }

  function hideSharedNodeSplitPill() {
    const pill = els.canvasStage?.querySelector?.('.wb-shared-node-pill');
    if (pill) pill.remove();
  }

  function showSharedNodeSplitPill(nodeId) {
    hideSharedNodeSplitPill();
    const node = state.sharedNodes.get(nodeId);
    const vp = state.editor?.viewport;
    const jd = window.jsdraw;
    if (!node || !els.canvasStage || !vp || !jd?.Vec2) return;
    const sp = vp.canvasToScreen(jd.Vec2.of(node.x, node.y));
    const pill = document.createElement('button');
    pill.type = 'button';
    pill.className = 'wb-shared-node-pill';
    pill.textContent = '分解';
    pill.style.left = `${Math.max(12, sp.x)}px`;
    pill.style.top = `${Math.max(16, sp.y - 26)}px`;
    pill.addEventListener('pointerdown', (e) => e.stopPropagation());
    pill.addEventListener('click', (e) => {
      e.stopPropagation();
      splitSharedNode(nodeId);
    });
    els.canvasStage.appendChild(pill);
  }

  function splitSharedNode(nodeId) {
    const node = state.sharedNodes.get(nodeId);
    const editor = state.editor;
    const jd = window.jsdraw;
    const engine = window.WhiteboardInkEngine;
    if (!node || !editor?.image || !jd || !engine) return;
    const expiresAt = Date.now() + 5000;
    const memberKeys = node.members.map((m) => sharedEndpointKey(m.elementId, m.handleId));
    for (let i = 0; i < memberKeys.length; i += 1) {
      for (let j = i + 1; j < memberKeys.length; j += 1) {
        state.splitIgnorePairs.set(sharedPairKey(memberKeys[i], memberKeys[j]), expiresAt);
      }
    }
    const cmds = [];
    const replacements = [];
    node.members.forEach((m) => {
      state.sharedNodeByEndpoint.delete(sharedEndpointKey(m.elementId, m.handleId));
      const entry = state.snappedShapeMap.get(m.elementId);
      if (!entry?.element || !entry.shapeScreen) return;
      const nextShape = engine.cloneShape(entry.shapeScreen);
      const other = m.handleId === 'start' ? nextShape.end : nextShape.start;
      const cur = nextShape[m.handleId];
      if (!other || !cur) return;
      const dx = other.x - cur.x;
      const dy = other.y - cur.y;
      const len = Math.max(1, Math.hypot(dx, dy));
      nextShape[m.handleId] = { x: cur.x + (dx / len) * 5, y: cur.y + (dy / len) * 5 };
      const rebuilt = rebuildLineEntryGeometry(entry, nextShape);
      if (!rebuilt) return;
      cmds.push(new jd.Erase([entry.element]));
      cmds.push(jd.EditorImage.addComponent(rebuilt, true));
      replacements.push({ oldId: m.elementId, entry, rebuilt, nextShape });
    });
    state.sharedNodes.delete(nodeId);
    state.selectedSharedNodeId = null;
    hideSharedNodeSplitPill();
    if (cmds.length) {
      if (typeof dispatchParametricRebuild === 'function') dispatchParametricRebuild(editor, jd.uniteCommands(cmds));
      else editor.dispatch(jd.uniteCommands(cmds));
      replacements.forEach(({ oldId, entry, rebuilt, nextShape }) => {
        state.shapeAnchorMap.delete(oldId);
        state.snappedShapeMap.delete(oldId);
        const nextEntry = {
          ...entry,
          element: rebuilt,
          shapeScreen: nextShape,
          lastBBox: snapshotElementBBox(rebuilt),
          createdAt: Date.now(),
        };
        const newId = rebuilt.getId?.();
        if (newId) {
          state.snappedShapeMap.set(newId, nextEntry);
          if (Array.isArray(nextShape.anchors)) state.shapeAnchorMap.set(newId, nextShape.anchors);
        }
      });
    }
    showToast('已分解共享顶点（5 秒内不自动回粘）', 'info', 2000);
    if (typeof ensureLaserLoop === 'function') ensureLaserLoop();
  }

  function hitSharedNodeAtClient(clientX, clientY) {
    const vp = state.editor?.viewport;
    const jd = window.jsdraw;
    if (!vp || !jd?.Vec2 || !state.sharedNodes.size) return null;
    const screenPt = getCanvasHitPointFromClient(clientX, clientY);
    if (!screenPt) return null;
    let best = null;
    let bestDist = 14;
    for (const node of state.sharedNodes.values()) {
      const sp = vp.canvasToScreen(jd.Vec2.of(node.x, node.y));
      const d = Math.hypot(sp.x - screenPt.x, sp.y - screenPt.y);
      if (d <= bestDist) {
        bestDist = d;
        best = node;
      }
    }
    return best;
  }

  function showActiveSnapRing(screenPt) {
    state.activeSnapRing = screenPt ? { x: screenPt.x, y: screenPt.y, at: performance.now() } : null;
    if (screenPt) ensureLaserLoop();
  }

  function triggerFxRipple(screenX, screenY, color = '#157a5e') {
    state.fxParticles.push({
      kind: 'ripple',
      x: screenX,
      y: screenY,
      color,
      bornAt: performance.now(),
      duration: 460,
    });
    ensureLaserLoop();
  }

  function triggerEraseDissolveFx(bbox) {
    if (!bbox) return;
    const now = performance.now();
    const count = 14;
    for (let i = 0; i < count; i += 1) {
      const x = bbox.minX + Math.random() * Math.max(12, bbox.width);
      const y = bbox.minY + Math.random() * Math.max(12, bbox.height);
      const ang = Math.random() * Math.PI * 2;
      const spd = 18 + Math.random() * 44;
      state.fxParticles.push({
        kind: 'crumb',
        x,
        y,
        vx: Math.cos(ang) * spd,
        vy: Math.sin(ang) * spd - 16,
        r: 2 + Math.random() * 2.5,
        bornAt: now,
        duration: 420 + Math.random() * 180,
      });
    }
    ensureLaserLoop();
  }

  function snapshotElementBBox(el) {
    const b = el?.getBBox?.();
    if (!b || !Number.isFinite(b.x) || !Number.isFinite(b.y)) return null;
    return { x: b.x, y: b.y, w: b.w, h: b.h };
  }

  function translateShapeGeometry(shape, dx, dy) {
    if (!shape || (!dx && !dy)) return shape;
    const shiftPt = (p) => (p ? { ...p, x: p.x + dx, y: p.y + dy } : p);
    if (shape.start) shape.start = shiftPt(shape.start);
    if (shape.end) shape.end = shiftPt(shape.end);
    if (typeof shape.cx === 'number') shape.cx += dx;
    if (typeof shape.cy === 'number') shape.cy += dy;
    if (typeof shape.x === 'number') shape.x += dx;
    if (typeof shape.y === 'number') shape.y += dy;
    if (shape.center) shape.center = shiftPt(shape.center);
    if (shape.apex) shape.apex = shiftPt(shape.apex);
    if (shape.vertex) shape.vertex = shiftPt(shape.vertex);
    if (shape.lastCircle) {
      shape.lastCircle = { ...shape.lastCircle, cx: shape.lastCircle.cx + dx, cy: shape.lastCircle.cy + dy };
    }
    if (shape.rightAngleMark && shape.rightAngleMark.vertex) {
      shape.rightAngleMark = { ...shape.rightAngleMark, vertex: shiftPt(shape.rightAngleMark.vertex) };
    }
    if (Array.isArray(shape.base)) shape.base = shape.base.map(shiftPt);
    if (Array.isArray(shape.vertices)) shape.vertices = shape.vertices.map(shiftPt);
    if (Array.isArray(shape.segments)) shape.segments = shape.segments.map((seg) => (Array.isArray(seg) ? seg.map(shiftPt) : { ...seg }));
    if (Array.isArray(shape.anchors)) shape.anchors = shape.anchors.map(shiftPt);
    if (Array.isArray(shape.alternatives)) shape.alternatives.forEach((alt) => translateShapeGeometry(alt, dx, dy));
    if (shape.origin) shape.origin = shiftPt(shape.origin);
    if (typeof shape.minX === 'number') shape.minX += dx;
    if (typeof shape.maxX === 'number') shape.maxX += dx;
    if (typeof shape.minY === 'number') shape.minY += dy;
    if (typeof shape.maxY === 'number') shape.maxY += dy;
    return shape;
  }

  function attachParametricMetadata(element, shape) {
    const engine = window.WhiteboardInkEngine;
    if (!element || !shape || !engine || typeof engine.serializeParametricShape !== 'function') return;
    const json = engine.serializeParametricShape(shape);
    if (!json) return;
    if (typeof element.getLoadSaveData === 'function' && typeof element.attachLoadSaveData === 'function') {
      const store = element.getLoadSaveData();
      if (store && Array.isArray(store.svgAttrs)) {
        const existing = store.svgAttrs.find((pair) => Array.isArray(pair) && pair[0] === 'data-wb-shape');
        if (existing) {
          existing[1] = json;
          return;
        }
      }
      element.attachLoadSaveData('svgAttrs', ['data-wb-shape', json]);
    }
  }

  function restoreParametricShapesFromSvg(svgText, editor) {
    const engine = window.WhiteboardInkEngine;
    if (!svgText || !editor?.image || !engine || typeof engine.deserializeParametricShape !== 'function') return 0;
    if (typeof DOMParser !== 'function') return 0;
    let doc;
    try {
      doc = new DOMParser().parseFromString(svgText, 'image/svg+xml');
    } catch (_) {
      return 0;
    }
    const taggedPaths = Array.from(doc.querySelectorAll('path[data-wb-shape]'));
    if (!taggedPaths.length) return 0;
    const allElements = editor.image.getAllElements?.() || [];
    const strokes = allElements.filter((el) => el && typeof el.getParts === 'function' && !isQuestionCardComponent(el));
    if (!strokes.length) return 0;

    const usedStrokes = new Set();
    let restored = 0;
    for (let i = 0; i < taggedPaths.length; i += 1) {
      const raw = taggedPaths[i].getAttribute('data-wb-shape');
      const shape = engine.deserializeParametricShape(raw);
      if (!shape) continue;
      const solidSubpaths = engine.buildShapeSubpaths({ ...shape, dashed: false, dashedBackHalf: false });
      const pts = [];
      solidSubpaths.forEach((sp) => (sp.points || []).forEach((p) => pts.push(p)));
      if (!pts.length) continue;
      const expectedBox = engine.bboxOfPoints(pts);

      let bestStroke = null;
      let bestScore = Infinity;
      for (let j = 0; j < strokes.length; j += 1) {
        const st = strokes[j];
        if (usedStrokes.has(st)) continue;
        const b = st.getBBox?.();
        if (!b || !Number.isFinite(b.x) || !Number.isFinite(b.y)) continue;
        const dx = Math.abs(b.x - expectedBox.minX) + Math.abs((b.x + b.w) - expectedBox.maxX);
        const dy = Math.abs(b.y - expectedBox.minY) + Math.abs((b.y + b.h) - expectedBox.maxY);
        const score = dx + dy;
        if (score < bestScore) {
          bestScore = score;
          bestStroke = st;
        }
      }
      if (!bestStroke || bestScore > 28) continue;
      usedStrokes.add(bestStroke);
      const firstPart = bestStroke.getParts?.()[0];
      const strokeColor = firstPart?.style?.stroke?.color || firstPart?.style?.fill || hexToColor4('#1c242b', 1);
      const strokeWidth = Math.max(0.8, Number(firstPart?.style?.stroke?.width) || 3);
      registerSnappedShape({
        element: bestStroke,
        rawStroke: null,
        shapeScreen: shape,
        color: strokeColor,
        widthCanvas: strokeWidth,
        dashLen: 12,
        gapLen: 8,
      });
      if (Array.isArray(shape.anchors) && typeof bestStroke.getId === 'function') {
        state.shapeAnchorMap.set(bestStroke.getId(), shape.anchors);
      }
      restored += 1;
    }
    return restored;
  }

  function restoreParametricShapesFromComponents(components, rawLoadSaveDataList = null, legacyParametricMap = null) {
    const engine = window.WhiteboardInkEngine;
    if (!engine || !Array.isArray(components) || typeof engine.deserializeParametricShape !== 'function') return 0;
    let restored = 0;
    const seenIds = new Set();
    for (let i = 0; i < components.length; i += 1) {
      const comp = components[i];
      if (!comp || typeof comp.getId !== 'function' || typeof comp.getBBox !== 'function') continue;
      if (typeof comp.getParts !== 'function' || (typeof isQuestionCardComponent === 'function' && isQuestionCardComponent(comp))) continue;
      const id = comp.getId();
      if (!id || seenIds.has(id) || state.snappedShapeMap.has(id)) continue;
      const lsd = (rawLoadSaveDataList && rawLoadSaveDataList[i]) || comp.getLoadSaveData?.() || null;
      const rawJson = typeof engine.extractDataWbShapeFromLoadSaveData === 'function'
        ? engine.extractDataWbShapeFromLoadSaveData(lsd)
        : '';
      let shape = rawJson ? engine.deserializeParametricShape(rawJson) : null;
      if (!shape && legacyParametricMap && legacyParametricMap[id]) {
        const leg = legacyParametricMap[id];
        const rawShape = leg?.shapeScreen || leg?.shape || null;
        if (rawShape && typeof rawShape.kind === 'string' && typeof engine.serializeParametricShape === 'function') {
          shape = engine.deserializeParametricShape(engine.serializeParametricShape(rawShape));
          if (shape) attachParametricMetadata(comp, shape);
        }
      }
      if (!shape || !shape.kind) continue;
      const firstPart = comp.getParts?.()[0];
      const strokeColor = firstPart?.style?.stroke?.color || firstPart?.style?.fill || hexToColor4('#1c242b', 1);
      const strokeWidth = Math.max(0.8, Number(firstPart?.style?.stroke?.width) || 3);
      const entry = registerSnappedShape({
        element: comp,
        rawStroke: null,
        shapeScreen: shape,
        color: strokeColor,
        widthCanvas: strokeWidth,
        dashLen: 12,
        gapLen: 8,
      });
      if (entry) {
        seenIds.add(id);
        restored += 1;
        if (Array.isArray(shape.anchors)) state.shapeAnchorMap.set(id, shape.anchors);
      }
    }
    const liveSet = new Set(state.editor?.image?.getAllElements?.() || []);
    for (const [key, item] of state.snappedShapeMap.entries()) {
      if (!item?.element || !liveSet.has(item.element)) state.snappedShapeMap.delete(key);
    }
    return restored;
  }

  function registerSnappedShape(entry) {
    const elId = entry?.element?.getId?.();
    if (!elId || !entry.shapeScreen) return null;
    if (typeof attachParametricMetadata === 'function') {
      attachParametricMetadata(entry.element, entry.shapeScreen);
    }
    entry.lastBBox = snapshotElementBBox(entry.element);
    entry.createdAt = entry.createdAt || Date.now();
    state.snappedShapeMap.set(elId, entry);
    // 防止超长会话累积过多已删除的旧记录
    if (state.snappedShapeMap.size > 240) {
      const liveSet = new Set(state.editor?.image?.getAllElements?.() || []);
      for (const [key, item] of state.snappedShapeMap.entries()) {
        if (state.snappedShapeMap.size <= 180) break;
        if (!liveSet.has(item.element)) state.snappedShapeMap.delete(key);
      }
    }
    if (typeof mergeLineEndpointsIntoSharedNodes === 'function') {
      mergeLineEndpointsIntoSharedNodes(entry);
    }
    if (entry.shapeScreen.kind === 'axes' && typeof ensureLaserLoop === 'function') {
      ensureLaserLoop();
    }
    return entry;
  }

  function tryUpgradeToInscribedPolygon(newLineEntry) {
    const editor = state.editor;
    const jd = window.jsdraw;
    const engine = window.WhiteboardInkEngine;
    if (
      !newLineEntry?.element ||
      newLineEntry.shapeScreen?.kind !== 'line' ||
      !editor?.image ||
      !editor?.viewport ||
      !jd ||
      !engine ||
      typeof engine.detectInscribedPolygonOnCircle !== 'function'
    ) {
      return null;
    }
    const liveSet = new Set(editor.image.getAllElements?.() || []);
    const liveCircles = [];
    const liveLines = [];
    for (const entry of state.snappedShapeMap.values()) {
      if (!entry?.element || !liveSet.has(entry.element) || !entry.shapeScreen) continue;
      syncSnappedEntryGeometry(entry);
      if (entry.shapeScreen.kind === 'circle') liveCircles.push(entry);
      else if (entry.shapeScreen.kind === 'line' && entry !== newLineEntry) {
        liveLines.push({ id: entry.element.getId(), entry, shape: entry.shapeScreen });
      }
    }
    if (!liveCircles.length || liveLines.length < 2) return null;
    liveLines.push({ id: newLineEntry.element.getId(), entry: newLineEntry, shape: newLineEntry.shapeScreen });

    const scale = Math.max(0.05, editor.viewport.getScaleFactor ? editor.viewport.getScaleFactor() : 1);
    const tolCanvas = 12 / scale;
    for (let i = liveCircles.length - 1; i >= 0; i -= 1) {
      const circleEntry = liveCircles[i];
      const detected = engine.detectInscribedPolygonOnCircle(circleEntry.shapeScreen, liveLines, tolCanvas);
      if (!detected || !detected.shape || !Array.isArray(detected.consumedItems) || detected.consumedItems.length < 3) {
        continue;
      }
      const consumedEntries = detected.consumedItems.map((it) => it.entry).filter(Boolean);
      const consumedElements = consumedEntries.map((e) => e.element).filter((el) => liveSet.has(el));
      if (consumedElements.length < 3) continue;

      const subpaths = engine.buildShapeSubpaths(detected.shape, {
        dashLen: newLineEntry.dashLen || 12 / scale,
        gapLen: newLineEntry.gapLen || 8 / scale,
      });
      const polyStroke = engine.buildJsDrawStrokeFromSubpaths(jd, editor.viewport, subpaths, {
        color: newLineEntry.color,
        widthCanvas: newLineEntry.widthCanvas,
        isScreenSpace: false,
      });
      if (!polyStroke) continue;
      attachParametricMetadata(polyStroke, detected.shape);

      const cmd = jd.uniteCommands([
        new jd.Erase(consumedElements),
        jd.EditorImage.addComponent(polyStroke, true),
      ]);
      if (typeof dispatchParametricRebuild === 'function') dispatchParametricRebuild(editor, cmd);
      else editor.dispatch(cmd);
      consumedElements.forEach((el) => {
        const cid = el.getId?.();
        if (cid) {
          state.shapeAnchorMap.delete(cid);
          state.snappedShapeMap.delete(cid);
        }
      });
      const polyEntry = registerSnappedShape({
        element: polyStroke,
        rawStroke: null,
        rawElements: consumedElements,
        shapeScreen: detected.shape,
        color: newLineEntry.color,
        widthCanvas: newLineEntry.widthCanvas,
        dashLen: newLineEntry.dashLen || 12 / scale,
        gapLen: newLineEntry.gapLen || 8 / scale,
      });
      if (polyEntry && Array.isArray(detected.shape.anchors)) {
        state.shapeAnchorMap.set(polyStroke.getId(), detected.shape.anchors);
      }
      state.activeParamShapeEntry = polyEntry;
      if (typeof ensureLaserLoop === 'function') ensureLaserLoop();
      showToast(`已识别为${detected.shape.label}（可拖动顶点沿圆周滑动 · Ctrl+Z 改回自由画）`, 'info', 2800);
      return polyEntry;
    }
    return null;
  }

  function getActiveParametricShapeEntry() {
    const entry = state.activeParamShapeEntry || state.lastSnappedEntry;
    if (!entry?.element || !entry.shapeScreen) return null;
    const liveElems = state.editor?.image?.getAllElements?.() || [];
    if (!liveElems.includes(entry.element)) {
      if (state.activeParamShapeEntry === entry) state.activeParamShapeEntry = null;
      return null;
    }
    syncSnappedEntryGeometry(entry);
    return entry;
  }

  function hitParametricHandleAtClient(clientX, clientY) {
    const entry = getActiveParametricShapeEntry();
    const editor = state.editor;
    const jd = window.jsdraw;
    const engine = window.WhiteboardInkEngine;
    if (!entry || !editor?.viewport || !jd?.Vec2 || !engine?.getParametricHandles) return null;
    const screenPt = getCanvasHitPointFromClient(clientX, clientY);
    if (!screenPt) return null;
    const handles = engine.getParametricHandles(entry.shapeScreen);
    if (!handles.length) return null;
    let best = null;
    let bestDist = 13;
    for (let i = 0; i < handles.length; i += 1) {
      const h = handles[i];
      const sp = editor.viewport.canvasToScreen(jd.Vec2.of(h.x, h.y));
      const d = Math.hypot(sp.x - screenPt.x, sp.y - screenPt.y);
      if (d <= bestDist) {
        bestDist = d;
        best = { entry, handle: h, dist: d };
      }
    }
    return best;
  }

  function isObjectMagnetSnapEnabled() {
    if (state.activeTool && state.activeTool.startsWith('pen-')) {
      const idx = Number(state.activeTool.slice(4));
      const cfg = state.penConfigs?.[idx];
      if (cfg && typeof cfg.snapAnchors === 'boolean') return cfg.snapAnchors;
    }
    const pen0 = state.penConfigs?.[0];
    return pen0 ? pen0.snapAnchors !== false : true;
  }

  function collectMagneticSnapTargets(excludeElement = null) {
    const editor = state.editor;
    if (!editor?.image || !state.snappedShapeMap?.size) return [];
    const liveElems = editor.image.getAllElements?.() || [];
    const liveSet = new Set(liveElems);
    const out = [];
    for (const [id, item] of state.snappedShapeMap.entries()) {
      if (!item?.element || !item.shapeScreen) continue;
      if (excludeElement && item.element === excludeElement) continue;
      if (!liveSet.has(item.element)) continue;
      if (typeof syncSnappedEntryGeometry === 'function') syncSnappedEntryGeometry(item);
      out.push({ id, shape: item.shapeScreen });
    }
    return out;
  }

  function setObjectSnapFeedback(snap) {
    if (!snap || (!snap.snapPoint && !(Array.isArray(snap.guides) && snap.guides.length))) {
      state.objectSnapFeedback = null;
      return;
    }
    state.objectSnapFeedback = {
      snapPoint: snap.snapPoint ? { x: snap.snapPoint.x, y: snap.snapPoint.y } : null,
      guides: Array.isArray(snap.guides) ? snap.guides.map((g) => ({
        from: { x: g.from.x, y: g.from.y },
        to: { x: g.to.x, y: g.to.y },
        axis: g.axis,
      })) : [],
      label: snap.label || '已吸附',
      tier: snap.tier || 'point',
      key: snap.key || '',
      at: performance.now(),
    };
  }

  function collectAxesFeatureSnapPoints(excludeElement = null) {
    const engine = window.WhiteboardInkEngine;
    if (!engine || typeof getLiveAxesEntries !== 'function' || typeof getAxesComputedFeatures !== 'function') {
      return [];
    }
    const axesEntries = getLiveAxesEntries();
    if (!axesEntries.length) return [];
    const out = [];
    for (let i = 0; i < axesEntries.length; i += 1) {
      const axEntry = axesEntries[i];
      if (!axEntry?.shapeScreen || (excludeElement && axEntry.element === excludeElement)) continue;
      const sh = axEntry.shapeScreen;
      const axId = axEntry.element?.getId?.() || `ax_${i}`;
      const feats = getAxesComputedFeatures(sh);
      for (let fi = 0; fi < feats.length; fi += 1) {
        const f = feats[fi];
        if (!f || !Number.isFinite(f.gx) || !Number.isFinite(f.gy)) continue;
        const cp = engine.axesMathToCanvas(sh, f.gx, f.gy);
        const coordText = typeof formatAxesCoordPair === 'function'
          ? formatAxesCoordPair(f.gx, f.gy, sh)
          : `(${Math.round(f.gx * 100) / 100}, ${Math.round(f.gy * 100) / 100})`;
        out.push({
          id: `${axId}:feat:${fi}`,
          x: cp.x,
          y: cp.y,
          label: `${f.label || '特征点'} ${coordText}`,
          priority: f.kind === 'intersection' ? 0.3 : 0.7,
          axesMeta: {
            axesId: axId,
            kind: f.kind || 'feature',
            gx: f.gx,
            gy: f.gy,
            label: f.label || '',
            axes: sh,
          },
        });
      }
    }
    return out;
  }

  function beginParametricHandleDrag(evt, entry, handle) {
    state.paramHandleDrag = {
      active: true,
      entry,
      handleId: handle.id,
      pointerId: evt.pointerId,
      previewShape: window.WhiteboardInkEngine.cloneShape(entry.shapeScreen),
      hint: '',
      degenerate: false,
      moved: false,
      snapTargets: collectMagneticSnapTargets(entry.element),
      snapState: null,
      extraSnapPoints: collectAxesFeatureSnapPoints(entry.element),
      lastSnapMeta: null,
    };
    state.activeParamShapeEntry = entry;
    setObjectSnapFeedback(null);
    hideSnapPill();
    els.canvasStage?.classList.add('is-param-handle-drag');
    if (typeof ensureLaserLoop === 'function') ensureLaserLoop();
  }

  function updateParametricHandleDrag(evt) {
    const drag = state.paramHandleDrag;
    const editor = state.editor;
    const jd = window.jsdraw;
    const engine = window.WhiteboardInkEngine;
    if (!drag?.active || !drag.entry || !editor?.viewport || !jd?.Vec2 || !engine?.applyParametricHandleDrag) return;
    const screenPt = getCanvasHitPointFromClient(evt.clientX, evt.clientY);
    if (!screenPt) return;
    const canvasVec = editor.viewport.screenToCanvas(jd.Vec2.of(screenPt.x, screenPt.y));
    const scale = Math.max(0.05, editor.viewport.getScaleFactor ? editor.viewport.getScaleFactor() : 1);
    const altHeld = Boolean(evt.altKey || state.keyHold.alt);
    let targetPt = { x: canvasVec.x, y: canvasVec.y };
    let snapHint = '';
    let snappedToObject = false;
    let activeSnapObj = null;

    // 手柄靠近其他对象特征点 / 坐标系已落点与整点 / 坐标轴 / 轮廓时自动磁吸，按 Alt 临时跳过
    if (
      typeof engine.resolvePointSnapWithHysteresis === 'function'
      && Array.isArray(drag.snapTargets)
      && drag.snapTargets.length
    ) {
      const prevLockKey = drag.snapState?.lock?.key || '';
      const magnetRes = engine.resolvePointSnapWithHysteresis(
        drag.snapState,
        targetPt,
        drag.snapTargets,
        {
          enabled: typeof isObjectMagnetSnapEnabled === 'function' ? isObjectMagnetSnapEnabled() : true,
          altKey: altHeld,
          pointTol: 13 / scale,
          curveTol: 9 / scale,
          alignTol: 7 / scale,
          releaseTol: 21 / scale,
          allowAxesGrid: true,
          extraSnapPoints: drag.extraSnapPoints || [],
        },
      );
      drag.snapState = magnetRes.nextState;
      if (magnetRes.snapped && magnetRes.pt && magnetRes.snap) {
        targetPt = magnetRes.pt;
        snapHint = magnetRes.snap.label || '';
        snappedToObject = true;
        activeSnapObj = magnetRes.snap;
        drag.lastSnapMeta = magnetRes.snap.axesMeta || null;
        if (magnetRes.snap.key && magnetRes.snap.key !== prevLockKey && magnetRes.snap.snapPoint && typeof triggerFxRipple === 'function') {
          const sp = editor.viewport.canvasToScreen(jd.Vec2.of(magnetRes.snap.snapPoint.x, magnetRes.snap.snapPoint.y));
          triggerFxRipple(sp.x, sp.y, '#157a5e');
        }
      } else {
        drag.lastSnapMeta = null;
      }
    } else {
      drag.lastSnapMeta = null;
    }

    const res = engine.applyParametricHandleDrag(
      drag.entry.shapeScreen,
      drag.handleId,
      targetPt,
      {
        shiftKey: Boolean(evt.shiftKey || state.keyHold.shift),
        altKey: altHeld,
        // 已吸附到画布对象或坐标系点时不再二次强拉回背景格点
        gridStep: snappedToObject ? 0 : getGridSnapStepCanvas(editor.viewport),
      },
    );

    // 拖动圆的外侧半径控制点时，结合关联坐标系实时标注精确半径（如 r = 5、r = √5），方便画出确定半径的圆
    let radiusHint = '';
    if (res.shape?.kind === 'circle' && drag.handleId === 'rx' && typeof engine.describeCircleRadiusInAxes === 'function') {
      let hostAxes = drag.lastSnapMeta?.axes || null;
      if (!hostAxes && typeof getLiveAxesEntries === 'function' && typeof engine.findHostAxesForShape === 'function') {
        const liveAxesShapes = getLiveAxesEntries().map((a) => a.shapeScreen);
        hostAxes = engine.findHostAxesForShape(res.shape, liveAxesShapes)?.axes || null;
      }
      if (hostAxes) {
        const rInfo = engine.describeCircleRadiusInAxes(res.shape, hostAxes, drag.lastSnapMeta);
        if (rInfo?.label) radiusHint = rInfo.label;
      }
    }

    const combinedHint = snapHint && radiusHint
      ? `${snapHint} · ${radiusHint}`
      : (snapHint || radiusHint || res.hint || '');

    if (typeof setObjectSnapFeedback === 'function') {
      if (activeSnapObj) {
        setObjectSnapFeedback({ ...activeSnapObj, label: combinedHint || activeSnapObj.label });
      } else {
        setObjectSnapFeedback(null);
      }
    }

    drag.previewShape = res.shape;
    drag.hint = combinedHint;
    drag.degenerate = Boolean(res.degenerate);
    drag.detached = Boolean(res.detached);
    drag.moved = true;
    if (state.paramCard?.open && typeof syncShapeParamCardUI === 'function') {
      if (state.paramCard.entry === drag.entry) {
        syncShapeParamCardUI({ previewShape: res.shape });
      } else if (drag.entry?.shapeScreen?.kind === 'axes') {
        syncShapeParamCardUI({ previewAxesShape: res.shape });
      }
    }
    if (typeof ensureLaserLoop === 'function') ensureLaserLoop();
  }

  function cancelParametricHandleDrag() {
    if (!state.paramHandleDrag?.active) return;
    state.paramHandleDrag.active = false;
    state.paramHandleDrag.entry = null;
    state.paramHandleDrag.previewShape = null;
    state.paramHandleDrag.pointerId = null;
    state.paramHandleDrag.snapTargets = null;
    state.paramHandleDrag.snapState = null;
    state.paramHandleDrag.extraSnapPoints = null;
    state.paramHandleDrag.lastSnapMeta = null;
    if (typeof setObjectSnapFeedback === 'function') setObjectSnapFeedback(null);
    els.canvasStage?.classList.remove('is-param-handle-drag');
    if (typeof ensureLaserLoop === 'function') ensureLaserLoop();
  }

  function finishParametricHandleDrag() {
    const drag = state.paramHandleDrag;
    const editor = state.editor;
    const jd = window.jsdraw;
    const engine = window.WhiteboardInkEngine;
    if (!drag?.active) return;
    const { entry, previewShape, hint, degenerate, detached, moved } = drag;
    cancelParametricHandleDrag();
    if (!moved || !entry?.element || !previewShape || !editor?.image || !jd || !engine) return;
    if (degenerate) {
      showToast('顶点接近重合或共线退化，已取消本次变形', 'info', 2000);
      return;
    }
    const subpaths = engine.buildShapeSubpaths(previewShape, {
      dashLen: entry.dashLen || 12,
      gapLen: entry.gapLen || 8,
    });
    const rebuilt = engine.buildJsDrawStrokeFromSubpaths(jd, editor.viewport, subpaths, {
      color: entry.color,
      widthCanvas: entry.widthCanvas,
      isScreenSpace: false,
    });
    if (!rebuilt) return;
    attachParametricMetadata(rebuilt, previewShape);
    const oldId = entry.element.getId?.();
    const sharedNodeId = oldId ? state.sharedNodeByEndpoint.get(sharedEndpointKey(oldId, drag.handleId)) : null;
    const sharedNode = sharedNodeId ? state.sharedNodes.get(sharedNodeId) : null;
    const cmds = [
      new jd.Erase([entry.element]),
      jd.EditorImage.addComponent(rebuilt, true),
    ];
    const linkedUpdates = [];
    if (sharedNode && previewShape[drag.handleId]) {
      const targetPt = previewShape[drag.handleId];
      sharedNode.x = targetPt.x;
      sharedNode.y = targetPt.y;
      sharedNode.members.forEach((m) => {
        if (m.elementId === oldId && m.handleId === drag.handleId) return;
        const linked = state.snappedShapeMap.get(m.elementId);
        if (!linked?.element || !linked.shapeScreen) return;
        const linkedNext = engine.cloneShape(linked.shapeScreen);
        linkedNext[m.handleId] = { x: targetPt.x, y: targetPt.y };
        const linkedRebuilt = rebuildLineEntryGeometry(linked, linkedNext);
        if (!linkedRebuilt) return;
        cmds.push(new jd.Erase([linked.element]));
        cmds.push(jd.EditorImage.addComponent(linkedRebuilt, true));
        linkedUpdates.push({ member: m, oldId: m.elementId, entry: linked, rebuilt: linkedRebuilt, shape: linkedNext });
      });
    }
    const cmd = jd.uniteCommands(cmds);
    if (typeof dispatchParametricRebuild === 'function') dispatchParametricRebuild(editor, cmd);
    else editor.dispatch(cmd);
    if (oldId) {
      state.shapeAnchorMap.delete(oldId);
      state.snappedShapeMap.delete(oldId);
    }
    const nextEntry = {
      ...entry,
      element: rebuilt,
      shapeScreen: previewShape,
      lastBBox: snapshotElementBBox(rebuilt),
      createdAt: Date.now(),
    };
    const newId = rebuilt.getId?.();
    if (newId) {
      state.snappedShapeMap.set(newId, nextEntry);
      if (Array.isArray(previewShape.anchors)) {
        state.shapeAnchorMap.set(newId, previewShape.anchors);
      }
      if (sharedNode) {
        state.sharedNodeByEndpoint.delete(sharedEndpointKey(oldId, drag.handleId));
        const selfMember = sharedNode.members.find((m) => m.elementId === oldId && m.handleId === drag.handleId);
        if (selfMember) selfMember.elementId = newId;
        state.sharedNodeByEndpoint.set(sharedEndpointKey(newId, drag.handleId), sharedNode.id);
      }
    }
    linkedUpdates.forEach(({ member, oldId: lOldId, entry: lEntry, rebuilt: lRebuilt, shape: lShape }) => {
      state.shapeAnchorMap.delete(lOldId);
      state.snappedShapeMap.delete(lOldId);
      const lNewId = lRebuilt.getId?.();
      if (lNewId) {
        state.snappedShapeMap.set(lNewId, {
          ...lEntry,
          element: lRebuilt,
          shapeScreen: lShape,
          lastBBox: snapshotElementBBox(lRebuilt),
          createdAt: Date.now(),
        });
        if (Array.isArray(lShape.anchors)) state.shapeAnchorMap.set(lNewId, lShape.anchors);
        state.sharedNodeByEndpoint.delete(sharedEndpointKey(lOldId, member.handleId));
        member.elementId = lNewId;
        state.sharedNodeByEndpoint.set(sharedEndpointKey(lNewId, member.handleId), sharedNode.id);
      }
    });
    state.activeParamShapeEntry = nextEntry;
    if (state.mathPanel?.entry === entry) {
      state.mathPanel.entry = nextEntry;
      if (state.mathPanel.open && typeof syncMathPanelUI === 'function') syncMathPanelUI();
    }
    if (state.paramCard?.entry === entry) {
      state.paramCard.entry = nextEntry;
      state.paramCard.livePreviewShape = null;
      if (state.paramCard.open && typeof syncShapeParamCardUI === 'function') syncShapeParamCardUI();
    } else if (state.paramCard?.open && previewShape.kind === 'axes' && typeof syncShapeParamCardUI === 'function') {
      syncShapeParamCardUI();
    }
    if (detached) {
      showToast(`已脱离圆约束，转为自由${previewShape.label || '多边形'}（Ctrl+Z 可撤销）`, 'info', 2200);
    } else if (hint) {
      showToast(`${hint}（Ctrl+Z 可撤销）`, 'info', 1800);
    }
    if (typeof ensureLaserLoop === 'function') ensureLaserLoop();
  }

  function remapShapeGeometryToBBox(shape, prevBBox, curBBox) {
    if (!shape || !prevBBox || !curBBox || prevBBox.w <= 0 || prevBBox.h <= 0) return;
    const sx = curBBox.w / prevBBox.w;
    const sy = curBBox.h / prevBBox.h;
    const mapX = (x) => curBBox.x + (Number(x) - prevBBox.x) * sx;
    const mapY = (y) => curBBox.y + (Number(y) - prevBBox.y) * sy;
    const mapPt = (p) => (p ? { ...p, x: mapX(p.x), y: mapY(p.y) } : p);
    if (shape.start) shape.start = mapPt(shape.start);
    if (shape.end) shape.end = mapPt(shape.end);
    if (typeof shape.cx === 'number') shape.cx = mapX(shape.cx);
    if (typeof shape.cy === 'number') shape.cy = mapY(shape.cy);
    if (typeof shape.x === 'number') shape.x = mapX(shape.x);
    if (typeof shape.y === 'number') shape.y = mapY(shape.y);
    if (shape.center) shape.center = mapPt(shape.center);
    if (shape.apex) shape.apex = mapPt(shape.apex);
    if (shape.vertex) shape.vertex = mapPt(shape.vertex);
    if (shape.lastCircle) shape.lastCircle = { ...shape.lastCircle, cx: mapX(shape.lastCircle.cx), cy: mapY(shape.lastCircle.cy) };
    if (shape.rightAngleMark?.vertex) shape.rightAngleMark = { ...shape.rightAngleMark, vertex: mapPt(shape.rightAngleMark.vertex) };
    if (Array.isArray(shape.base)) shape.base = shape.base.map(mapPt);
    if (Array.isArray(shape.vertices)) shape.vertices = shape.vertices.map(mapPt);
    if (Array.isArray(shape.segments)) shape.segments = shape.segments.map((seg) => (Array.isArray(seg) ? seg.map(mapPt) : { ...seg }));
    if (Array.isArray(shape.anchors)) shape.anchors = shape.anchors.map(mapPt);
    if (Array.isArray(shape.alternatives)) shape.alternatives.forEach((alt) => remapShapeGeometryToBBox(alt, prevBBox, curBBox));
    if (shape.origin) shape.origin = mapPt(shape.origin);
    if (typeof shape.minX === 'number') shape.minX = mapX(shape.minX);
    if (typeof shape.maxX === 'number') shape.maxX = mapX(shape.maxX);
    if (typeof shape.minY === 'number') shape.minY = mapY(shape.minY);
    if (typeof shape.maxY === 'number') shape.maxY = mapY(shape.maxY);
    if (typeof shape.r === 'number') shape.r = (Math.abs(shape.r) * (Math.abs(sx) + Math.abs(sy))) / 2;
    if (typeof shape.rx === 'number') shape.rx = Math.abs(shape.rx) * Math.abs(sx);
    if (typeof shape.ry === 'number') shape.ry = Math.abs(shape.ry) * Math.abs(sy);
    if (typeof shape.w === 'number') shape.w *= sx;
    if (typeof shape.h === 'number') shape.h *= sy;
    if (typeof shape.depthX === 'number') shape.depthX *= sx;
    if (typeof shape.depthY === 'number') shape.depthY *= sy;
    if (typeof shape.height === 'number') shape.height *= sy;
  }

  function syncSnappedEntryGeometry(entry) {
    if (!entry?.element || !entry.shapeScreen) return;
    const curBBox = snapshotElementBBox(entry.element);
    if (!curBBox) return;
    if (entry.lastBBox) {
      const dx = curBBox.x - entry.lastBBox.x;
      const dy = curBBox.y - entry.lastBBox.y;
      const dw = Math.abs(curBBox.w - entry.lastBBox.w);
      const dh = Math.abs(curBBox.h - entry.lastBBox.h);
      const moved = Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5;
      const scaled = dw > 0.5 || dh > 0.5;
      if (moved || scaled) {
        const elId = entry.element.getId?.();
        if (scaled && entry.lastBBox.w > 0 && entry.lastBBox.h > 0) {
          remapShapeGeometryToBBox(entry.shapeScreen, entry.lastBBox, curBBox);
          if (elId && state.shapeAnchorMap.has(elId)) {
            const prev = entry.lastBBox;
            const sx = curBBox.w / prev.w;
            const sy = curBBox.h / prev.h;
            state.shapeAnchorMap.set(
              elId,
              state.shapeAnchorMap.get(elId).map((a) => ({
                ...a,
                x: curBBox.x + (a.x - prev.x) * sx,
                y: curBBox.y + (a.y - prev.y) * sy,
              })),
            );
          }
        } else {
          translateShapeGeometry(entry.shapeScreen, dx, dy);
          if (elId && state.shapeAnchorMap.has(elId)) {
            state.shapeAnchorMap.set(
              elId,
              state.shapeAnchorMap.get(elId).map((a) => ({ ...a, x: a.x + dx, y: a.y + dy })),
            );
          }
        }
        if (typeof attachParametricMetadata === 'function') {
          attachParametricMetadata(entry.element, entry.shapeScreen);
        }
      }
    }
    entry.lastBBox = curBBox;
  }

  function syncAllSnappedEntryGeometry() {
    if (!state.editor?.image || !state.snappedShapeMap?.size) return;
    if (typeof state.editor.image.getAllElements !== 'function') return;
    const liveSet = new Set(state.editor.image.getAllElements());
    for (const entry of state.snappedShapeMap.values()) {
      if (!entry?.element || !liveSet.has(entry.element)) continue;
      syncSnappedEntryGeometry(entry);
    }
  }

  function pointToCanvasSegmentDist(px, py, ax, ay, bx, by) {
    const abx = bx - ax;
    const aby = by - ay;
    const lenSq = abx * abx + aby * aby;
    if (lenSq <= 1e-9) return Math.hypot(px - ax, py - ay);
    const t = Math.max(0, Math.min(1, ((px - ax) * abx + (py - ay) * aby) / lenSq));
    return Math.hypot(px - (ax + abx * t), py - (ay + aby * t));
  }

  function distanceToShapeCanvas(ptCanvas, shapeCanvas, engine) {
    if (!ptCanvas || !shapeCanvas || !engine) return Infinity;
    // 命测时按实线路径计算，确保右键点在虚线间隙上也能稳定命中
    const solidShape = { ...shapeCanvas, dashed: false, dashedBackHalf: false };
    const subpaths = engine.buildShapeSubpaths(solidShape);
    let best = Infinity;
    for (let i = 0; i < subpaths.length; i += 1) {
      const pts = subpaths[i]?.points;
      if (!Array.isArray(pts) || pts.length < 2) continue;
      for (let j = 1; j < pts.length; j += 1) {
        const d = pointToCanvasSegmentDist(ptCanvas.x, ptCanvas.y, pts[j - 1].x, pts[j - 1].y, pts[j].x, pts[j].y);
        if (d < best) best = d;
      }
    }
    return best;
  }

  function isPointInsideClosedShape(ptCanvas, shapeCanvas) {
    if (!ptCanvas || !shapeCanvas) return false;
    if (shapeCanvas.kind === 'circle' || shapeCanvas.kind === 'ellipse') {
      const rx = Math.max(1e-6, Number(shapeCanvas.rx) || 0);
      const ry = Math.max(1e-6, Number(shapeCanvas.ry) || 0);
      const dx = ptCanvas.x - shapeCanvas.cx;
      const dy = ptCanvas.y - shapeCanvas.cy;
      const rot = -(Number(shapeCanvas.rotation) || 0);
      const lx = dx * Math.cos(rot) - dy * Math.sin(rot);
      const ly = dx * Math.sin(rot) + dy * Math.cos(rot);
      return (lx * lx) / (rx * rx) + (ly * ly) / (ry * ry) <= 1;
    }
    if (!shapeCanvas.open && shapeCanvas.kind !== 'check' && shapeCanvas.kind !== 'cross' && Array.isArray(shapeCanvas.vertices) && shapeCanvas.vertices.length >= 3) {
      const verts = shapeCanvas.vertices;
      let inside = false;
      for (let i = 0, j = verts.length - 1; i < verts.length; j = i, i += 1) {
        const xi = verts[i].x;
        const yi = verts[i].y;
        const xj = verts[j].x;
        const yj = verts[j].y;
        const intersect = ((yi > ptCanvas.y) !== (yj > ptCanvas.y))
          && (ptCanvas.x < ((xj - xi) * (ptCanvas.y - yi)) / ((yj - yi) || 1e-9) + xi);
        if (intersect) inside = !inside;
      }
      return inside;
    }
    return false;
  }

  function extractPartPointsCanvas(part) {
    const pts = [];
    const pushPt = (p) => {
      if (p && Number.isFinite(p.x) && Number.isFinite(p.y)) {
        pts.push({ x: p.x, y: p.y });
      }
    };
    if (part?.startPoint) pushPt(part.startPoint);
    const cmds = Array.isArray(part?.commands) ? part.commands : [];
    for (let i = 0; i < cmds.length; i += 1) {
      const cmd = cmds[i];
      if (!cmd) continue;
      if (cmd.controlPoint) pushPt(cmd.controlPoint);
      if (cmd.controlPoint1) pushPt(cmd.controlPoint1);
      if (cmd.controlPoint2) pushPt(cmd.controlPoint2);
      if (cmd.point) pushPt(cmd.point);
      else if (cmd.endPoint) pushPt(cmd.endPoint);
    }
    if (pts.length > 2 && Math.hypot(pts[0].x - pts[pts.length - 1].x, pts[0].y - pts[pts.length - 1].y) < 1e-4) {
      pts.pop();
    }
    return pts;
  }

  function inferStraightLineEntryFromElement(el, canvasPt, scale, engine) {
    if (!el || typeof el.getParts !== 'function' || typeof el.getBBox !== 'function') return null;
    if (typeof el.isBackground === 'function' && el.isBackground()) return null;
    if (isQuestionCardComponent(el) || el === state.questionCardElement) return null;

    const bbox = snapshotElementBBox(el);
    if (!bbox) return null;
    const baseHitTolCanvas = 24 / scale;
    if (
      canvasPt.x < bbox.x - baseHitTolCanvas ||
      canvasPt.x > bbox.x + bbox.w + baseHitTolCanvas ||
      canvasPt.y < bbox.y - baseHitTolCanvas ||
      canvasPt.y > bbox.y + bbox.h + baseHitTolCanvas
    ) {
      return null;
    }

    const parts = el.getParts();
    if (!Array.isArray(parts) || !parts.length || parts.length > 120) return null;

    const fitCanvasPointsAsLine = (pts) => {
      if (!pts || pts.length < 2) return null;
      let mx = 0;
      let my = 0;
      for (let i = 0; i < pts.length; i += 1) {
        mx += pts[i].x;
        my += pts[i].y;
      }
      mx /= pts.length;
      my /= pts.length;
      let cxx = 0;
      let cyy = 0;
      let cxy = 0;
      for (let i = 0; i < pts.length; i += 1) {
        const dx = pts[i].x - mx;
        const dy = pts[i].y - my;
        cxx += dx * dx;
        cyy += dy * dy;
        cxy += dx * dy;
      }
      const theta = 0.5 * Math.atan2(2 * cxy, cxx - cyy);
      const ux = Math.cos(theta);
      const uy = Math.sin(theta);
      const nx = -uy;
      const ny = ux;

      let minT = Infinity;
      let maxT = -Infinity;
      let maxPerp = 0;
      for (let i = 0; i < pts.length; i += 1) {
        const dx = pts[i].x - mx;
        const dy = pts[i].y - my;
        const t = dx * ux + dy * uy;
        const p = Math.abs(dx * nx + dy * ny);
        if (t < minT) minT = t;
        if (t > maxT) maxT = t;
        if (p > maxPerp) maxPerp = p;
      }
      const lenCanvas = maxT - minT;
      const lenScreen = lenCanvas * scale;
      if (lenScreen < 20) return null;
      return {
        start: { x: mx + ux * minT, y: my + uy * minT },
        end: { x: mx + ux * maxT, y: my + uy * maxT },
        lenCanvas,
        lenScreen,
        maxPerpCanvas: maxPerp,
        maxPerpScreen: maxPerp * scale,
        mx,
        my,
        ux,
        uy,
        nx,
        ny,
        minT,
        maxT,
      };
    };

    const firstStyle = parts[0]?.style || {};
    const strokeStyle = firstStyle.stroke && firstStyle.stroke.width > 0 ? firstStyle.stroke : null;
    const fillStyle = firstStyle.fill && firstStyle.fill.a > 0 ? firstStyle.fill : null;

    let inferredStart = null;
    let inferredEnd = null;
    let isDashed = false;
    let color = null;
    let widthCanvas = 3 / scale;

    if (strokeStyle && parts.length === 1) {
      const pts = extractPartPointsCanvas(parts[0]);
      if (pts.length < 2) return null;
      const isExactSegment = pts.length === 2;
      const fit = fitCanvasPointsAsLine(pts);
      if (!fit) return null;
      if (!isExactSegment) {
        if (fit.lenScreen < 28) return null;
        const pathLen = engine.polylineLength(pts);
        const chord = engine.dist(pts[0], pts[pts.length - 1]);
        if (chord * scale < 24 || pathLen / Math.max(1e-6, chord) > 1.18) return null;
        if (fit.maxPerpScreen > Math.max(8, fit.lenScreen * 0.065)) return null;
      }
      inferredStart = isExactSegment ? pts[0] : fit.start;
      inferredEnd = isExactSegment ? pts[1] : fit.end;
      color = strokeStyle.color;
      widthCanvas = Math.max(0.8, Number(strokeStyle.width) || (3 / scale));
    } else if (strokeStyle && parts.length >= 2) {
      const allPts = [];
      for (let i = 0; i < parts.length; i += 1) {
        const pStyle = parts[i]?.style;
        if (!pStyle?.stroke || pStyle.stroke.width <= 0) return null;
        const pts = extractPartPointsCanvas(parts[i]);
        if (pts.length < 2 || pts.length > 4) return null;
        for (let j = 0; j < pts.length; j += 1) allPts.push(pts[j]);
      }
      const fit = fitCanvasPointsAsLine(allPts);
      const strokeScreenW = (Number(strokeStyle.width) || (3 / scale)) * scale;
      if (!fit || fit.lenScreen < 24 || fit.maxPerpScreen > Math.max(5, strokeScreenW + 2.5)) return null;
      inferredStart = fit.start;
      inferredEnd = fit.end;
      isDashed = true;
      color = strokeStyle.color;
      widthCanvas = Math.max(0.8, Number(strokeStyle.width) || (3 / scale));
    } else if (!strokeStyle && fillStyle && parts.length === 1) {
      const pts = extractPartPointsCanvas(parts[0]);
      if (pts.length < 4) return null;
      const fit = fitCanvasPointsAsLine(pts);
      if (!fit || fit.lenScreen < 28) return null;
      if (fit.maxPerpScreen > Math.max(10, fit.lenScreen * 0.075)) return null;
      if (fit.lenScreen / Math.max(1, fit.maxPerpScreen * 2) < 4.5) return null;

      let estWidthCanvas = fit.maxPerpCanvas * 2;
      if (pts.length > 6) {
        const slices = [];
        for (let s = 0; s < 3; s += 1) {
          const centerT = fit.minT + fit.lenCanvas * (0.25 + s * 0.25);
          const halfWin = fit.lenCanvas * 0.12;
          let lo = Infinity;
          let hi = -Infinity;
          let count = 0;
          for (let i = 0; i < pts.length; i += 1) {
            const dx = pts[i].x - fit.mx;
            const dy = pts[i].y - fit.my;
            const t = dx * fit.ux + dy * fit.uy;
            if (Math.abs(t - centerT) <= halfWin) {
              const p = dx * fit.nx + dy * fit.ny;
              if (p < lo) lo = p;
              if (p > hi) hi = p;
              count += 1;
            }
          }
          if (count >= 2 && hi > lo) slices.push(hi - lo);
        }
        if (slices.length) {
          slices.sort((a, b) => a - b);
          estWidthCanvas = slices[Math.floor(slices.length / 2)];
        }
      }
      inferredStart = fit.start;
      inferredEnd = fit.end;
      color = fillStyle;
      widthCanvas = Math.max(0.8, Math.min(28 / scale, estWidthCanvas || (3 / scale)));
    } else {
      return null;
    }

    if (!inferredStart || !inferredEnd || !color) return null;
    const strokeScreenW = widthCanvas * scale;
    const hitTolScreen = Math.max(24, strokeScreenW / 2 + 16);
    const distCanvas = pointToCanvasSegmentDist(
      canvasPt.x,
      canvasPt.y,
      inferredStart.x,
      inferredStart.y,
      inferredEnd.x,
      inferredEnd.y,
    );
    if (distCanvas * scale > hitTolScreen) return null;

    const shapeCanvas = engine.recomputeAnchors({
      kind: 'line',
      label: '直线',
      start: inferredStart,
      end: inferredEnd,
      dashed: isDashed,
    });
    const thicknessPx = Math.max(1.5, strokeScreenW);
    return {
      distScreen: distCanvas * scale,
      entry: {
        element: el,
        rawStroke: null,
        shapeScreen: shapeCanvas,
        color,
        widthCanvas,
        dashLen: Math.max(9, thicknessPx * 3.1) / scale,
        gapLen: Math.max(6, thicknessPx * 2.2) / scale,
        lastBBox: bbox,
        createdAt: Date.now(),
      },
    };
  }

  function inferAxesEntryFromElement(el, canvasPt, scale, engine) {
    if (!el || typeof el.getParts !== 'function' || typeof el.getBBox !== 'function') return null;
    if (typeof el.isBackground === 'function' && el.isBackground()) return null;
    if (isQuestionCardComponent(el) || el === state.questionCardElement) return null;

    const bbox = snapshotElementBBox(el);
    if (!bbox) return null;
    const hitTolScreen = 24;
    const hitTolCanvas = hitTolScreen / scale;
    if (
      canvasPt.x < bbox.x - hitTolCanvas ||
      canvasPt.x > bbox.x + bbox.w + hitTolCanvas ||
      canvasPt.y < bbox.y - hitTolCanvas ||
      canvasPt.y > bbox.y + bbox.h + hitTolCanvas
    ) {
      return null;
    }

    const parts = el.getParts();
    if (!Array.isArray(parts) || parts.length < 4 || parts.length > 600) return null;
    const firstStyle = parts[0]?.style || {};
    const strokeStyle = firstStyle.stroke && firstStyle.stroke.width > 0 ? firstStyle.stroke : null;
    const fillStyle = firstStyle.fill && firstStyle.fill.a > 0 ? firstStyle.fill : null;
    if (!strokeStyle || fillStyle) return null;

    const p0 = extractPartPointsCanvas(parts[0]);
    const p1 = extractPartPointsCanvas(parts[1]);
    const p2 = extractPartPointsCanvas(parts[2]);
    const p3 = extractPartPointsCanvas(parts[3]);
    if (p0.length !== 2 || p1.length !== 3 || p2.length !== 2 || p3.length !== 3) return null;
    if (Math.abs(p0[0].y - p0[1].y) * scale > 2 || Math.abs(p2[0].x - p2[1].x) * scale > 2) return null;

    const minX = Math.min(p0[0].x, p0[1].x);
    const maxX = Math.max(p0[0].x, p0[1].x);
    const minY = Math.min(p2[0].y, p2[1].y);
    const maxY = Math.max(p2[0].y, p2[1].y);
    if ((maxX - minX) * scale < 24 || (maxY - minY) * scale < 24) return null;

    const origin = { x: (p2[0].x + p2[1].x) / 2, y: (p0[0].y + p0[1].y) / 2 };
    if (origin.x < minX - 2 / scale || origin.x > maxX + 2 / scale) return null;
    if (origin.y < minY - 2 / scale || origin.y > maxY + 2 / scale) return null;

    // 校验坐标轴箭头尖端（parts[1][1] 在 +x 端，parts[3][1] 在 +y 端）
    const xTip = { x: maxX, y: origin.y };
    const yTip = { x: origin.x, y: minY };
    if (
      Math.hypot(p1[1].x - xTip.x, p1[1].y - xTip.y) * scale > 4 ||
      Math.hypot(p3[1].x - yTip.x, p3[1].y - yTip.y) * scale > 4
    ) {
      return null;
    }

    const distX = pointToCanvasSegmentDist(canvasPt.x, canvasPt.y, minX, origin.y, maxX, origin.y);
    const distY = pointToCanvasSegmentDist(canvasPt.x, canvasPt.y, origin.x, maxY, origin.x, minY);
    const distScreen = Math.min(distX, distY) * scale;
    const widthCanvas = Math.max(0.8, Number(strokeStyle.width) || (3 / scale));
    const effectiveTol = Math.max(hitTolScreen, (widthCanvas * scale) / 2 + 16);
    if (distScreen > effectiveTol) return null;

    const shapeCanvas = engine.recomputeAnchors({
      kind: 'axes',
      label: '直角坐标系',
      minX,
      maxX,
      minY,
      maxY,
      origin,
      dashed: false,
    });
    const thicknessPx = Math.max(1.5, widthCanvas * scale);
    return {
      distScreen,
      isOutline: true,
      area: Math.max(1, bbox.w * bbox.h),
      entry: {
        element: el,
        rawStroke: null,
        shapeScreen: shapeCanvas,
        color: strokeStyle.color,
        widthCanvas,
        dashLen: Math.max(9, thicknessPx * 3.1) / scale,
        gapLen: Math.max(6, thicknessPx * 2.2) / scale,
        lastBBox: bbox,
        createdAt: Date.now(),
      },
    };
  }

  function inferClosedShapeEntryFromElement(el, canvasPt, scale, engine) {
    if (!el || typeof el.getParts !== 'function' || typeof el.getBBox !== 'function') return null;
    if (typeof el.isBackground === 'function' && el.isBackground()) return null;
    if (isQuestionCardComponent(el) || el === state.questionCardElement) return null;

    const bbox = snapshotElementBBox(el);
    if (!bbox) return null;
    const diagScreen = Math.hypot(bbox.w, bbox.h) * scale;
    if (diagScreen < 22) return null;

    const hitTolScreen = 18;
    const hitTolCanvas = hitTolScreen / scale;
    if (
      canvasPt.x < bbox.x - hitTolCanvas ||
      canvasPt.x > bbox.x + bbox.w + hitTolCanvas ||
      canvasPt.y < bbox.y - hitTolCanvas ||
      canvasPt.y > bbox.y + bbox.h + hitTolCanvas
    ) {
      return null;
    }

    const parts = el.getParts();
    if (!Array.isArray(parts) || !parts.length || parts.length > 140) return null;
    const firstStyle = parts[0]?.style || {};
    const strokeStyle = firstStyle.stroke && firstStyle.stroke.width > 0 ? firstStyle.stroke : null;
    const fillStyle = firstStyle.fill && firstStyle.fill.a > 0 ? firstStyle.fill : null;
    // 仅识别规则描边图形，绝不误判自由压感手写曲线/半圆/字母
    if (!strokeStyle || fillStyle) return null;

    for (let i = 1; i < parts.length; i += 1) {
      const ps = parts[i]?.style;
      if (!ps?.stroke || ps.stroke.width <= 0 || (ps.fill && ps.fill.a > 0)) return null;
    }

    const widthCanvas = Math.max(0.8, Number(strokeStyle.width) || (3 / scale));
    const thicknessPx = Math.max(1.5, widthCanvas * scale);
    const effectiveTol = Math.max(hitTolScreen, thicknessPx / 2 + 12);

    let shapeCanvas = null;
    if (parts.length === 1) {
      const part = parts[0];
      const cmds = Array.isArray(part?.commands) ? part.commands : [];
      if (!part?.startPoint || cmds.length < 3) return null;
      const tailCmd = cmds[cmds.length - 1];
      const tailPt = tailCmd?.point || tailCmd?.endPoint || null;
      if (!tailPt) return null;
      const closeGapScreen = Math.hypot(part.startPoint.x - tailPt.x, part.startPoint.y - tailPt.y) * scale;
      if (closeGapScreen > Math.max(8, diagScreen * 0.06)) return null;

      const pts = extractPartPointsCanvas(part);
      if (pts.length === 3) {
        shapeCanvas = engine.recomputeAnchors({
          kind: 'triangle',
          label: '三角形',
          vertices: pts.map((p) => ({ x: p.x, y: p.y })),
          dashed: false,
        });
      } else if (pts.length === 4) {
        shapeCanvas = engine.recomputeAnchors({
          kind: 'rect',
          label: '矩形',
          vertices: pts.map((p) => ({ x: p.x, y: p.y })),
          dashed: false,
        });
      } else if (pts.length >= 10 && typeof engine.recognizeShape === 'function') {
        const scaledLoop = pts.concat([pts[0]]).map((p) => ({ x: p.x * scale, y: p.y * scale }));
        const rec = engine.recognizeShape(scaledLoop, { minDimPx: 20 });
        if (rec && !['line', 'arrow', 'arc'].includes(rec.kind)) {
          shapeCanvas = scaleShapeCoordinates(rec, 1 / scale, engine);
        }
      }
    } else if (parts.length === 2) {
      // 重载后的实线箭头（parts[0] 为 2 点箭杆，parts[1] 为 3 点箭头 V 字折线 [left, tip, right]）
      const s0 = extractPartPointsCanvas(parts[0]);
      const head = extractPartPointsCanvas(parts[1]);
      if (s0.length === 2 && head.length === 3) {
        const shaftLen = Math.hypot(s0[1].x - s0[0].x, s0[1].y - s0[0].y);
        const h1Len = Math.hypot(head[0].x - head[1].x, head[0].y - head[1].y);
        const h2Len = Math.hypot(head[2].x - head[1].x, head[2].y - head[1].y);
        const tipDistScreen = Math.hypot(head[1].x - s0[1].x, head[1].y - s0[1].y) * scale;
        if (
          shaftLen * scale >= 24 &&
          h1Len * scale >= 6 && h2Len * scale >= 6 &&
          Math.max(h1Len, h2Len) <= shaftLen * 0.48 &&
          tipDistScreen <= 4
        ) {
          shapeCanvas = engine.recomputeAnchors({
            kind: 'arrow',
            label: '箭头',
            start: { x: s0[0].x, y: s0[0].y },
            end: { x: s0[1].x, y: s0[1].y },
            headSize: (h1Len + h2Len) / 2,
            dashed: false,
          });
        }
      }
      // #102 B: 非闭合两笔叉号 × 独立分支（放在虚线闭合图形分支之前）
      if (!shapeCanvas && s0.length >= 2 && head.length >= 2 && typeof engine.recognizeMultiStroke === 'function') {
        const s0Scaled = s0.map((p) => ({ x: p.x * scale, y: p.y * scale }));
        const s1Scaled = head.map((p) => ({ x: p.x * scale, y: p.y * scale }));
        const crossRec = engine.recognizeMultiStroke([s0Scaled, s1Scaled], { minArmPx: 14 });
        if (crossRec && crossRec.kind === 'cross') {
          shapeCanvas = scaleShapeCoordinates(crossRec, 1 / scale, engine);
        }
      }
    }

    if (!shapeCanvas && parts.length >= 2 && typeof engine.recognizeShape === 'function') {
      // 重载后的虚线圆/椭圆/三角形/四边形或 3D 半虚线圆
      const allPts = [];
      for (let i = 0; i < parts.length; i += 1) {
        const pts = extractPartPointsCanvas(parts[i]);
        for (let j = 0; j < pts.length; j += 1) allPts.push(pts[j]);
      }
      if (allPts.length >= 6) {
        const closeGapScreen = Math.hypot(allPts[0].x - allPts[allPts.length - 1].x, allPts[0].y - allPts[allPts.length - 1].y) * scale;
        if (closeGapScreen <= Math.max(48, diagScreen * 0.35)) {
          const scaledLoop = allPts.concat([allPts[0]]).map((p) => ({ x: p.x * scale, y: p.y * scale }));
          const rec = engine.recognizeShape(scaledLoop, { minDimPx: 20 });
          if (rec && !['line', 'arrow', 'arc'].includes(rec.kind)) {
            shapeCanvas = scaleShapeCoordinates(rec, 1 / scale, engine);
            const firstPts = extractPartPointsCanvas(parts[0]);
            if ((shapeCanvas.kind === 'circle' || shapeCanvas.kind === 'ellipse') && firstPts.length >= 16) {
              shapeCanvas.dashedBackHalf = true;
              shapeCanvas.dashed = false;
            } else {
              shapeCanvas.dashed = true;
              shapeCanvas.dashedBackHalf = false;
            }
          }
        }
      }
    }

    if (!shapeCanvas) return null;
    const isArrow = shapeCanvas.kind === 'arrow';
    const tol = isArrow ? Math.max(24, thicknessPx / 2 + 16) : effectiveTol;
    const distScreen = distanceToShapeCanvas(canvasPt, shapeCanvas, engine) * scale;
    const hitOutline = distScreen <= tol;
    const hitInterior = !isArrow && isPointInsideClosedShape(canvasPt, shapeCanvas);
    if (!hitOutline && !hitInterior) return null;

    return {
      distScreen: hitOutline ? distScreen : Infinity,
      isOutline: hitOutline,
      area: Math.max(1, bbox.w * bbox.h),
      entry: {
        element: el,
        rawStroke: null,
        shapeScreen: shapeCanvas,
        color: strokeStyle.color,
        widthCanvas,
        dashLen: Math.max(9, thicknessPx * 3.1) / scale,
        gapLen: Math.max(6, thicknessPx * 2.2) / scale,
        lastBBox: bbox,
        createdAt: Date.now(),
      },
    };
  }

  function scaleShapeCoordinates(shape, factor, engine) {
    if (!shape || !Number.isFinite(factor)) return shape;
    const copy = engine.cloneShape(shape);
    const sc = (p) => (p ? { ...p, x: p.x * factor, y: p.y * factor } : p);
    if (copy.start) copy.start = sc(copy.start);
    if (copy.end) copy.end = sc(copy.end);
    if (typeof copy.cx === 'number') copy.cx *= factor;
    if (typeof copy.cy === 'number') copy.cy *= factor;
    if (typeof copy.rx === 'number') copy.rx *= factor;
    if (typeof copy.ry === 'number') copy.ry *= factor;
    if (typeof copy.r === 'number') copy.r *= factor;
    if (typeof copy.headSize === 'number') copy.headSize *= factor;
    if (typeof copy.x === 'number') copy.x *= factor;
    if (typeof copy.y === 'number') copy.y *= factor;
    if (typeof copy.w === 'number') copy.w *= factor;
    if (typeof copy.h === 'number') copy.h *= factor;
    if (typeof copy.depthX === 'number') copy.depthX *= factor;
    if (typeof copy.depthY === 'number') copy.depthY *= factor;
    if (typeof copy.height === 'number') copy.height *= factor;
    if (copy.center) copy.center = sc(copy.center);
    if (copy.apex) copy.apex = sc(copy.apex);
    if (copy.vertex) copy.vertex = sc(copy.vertex);
    if (copy.kind === 'parabola') {
      if (typeof copy.uMax === 'number') copy.uMax *= factor;
      // v = a * u^2，坐标按 factor 缩放时曲率系数 a 按 1/factor 缩放
      if (typeof copy.a === 'number' && Math.abs(factor) > 1e-6) copy.a /= factor;
    } else if (copy.kind === 'hyperbola') {
      if (typeof copy.a === 'number') copy.a *= factor;
      if (typeof copy.b === 'number') copy.b *= factor;
    }
    if (copy.lastCircle) {
      copy.lastCircle = { cx: copy.lastCircle.cx * factor, cy: copy.lastCircle.cy * factor, r: copy.lastCircle.r * factor };
    }
    if (copy.rightAngleMark && copy.rightAngleMark.vertex) {
      copy.rightAngleMark = {
        ...copy.rightAngleMark,
        vertex: sc(copy.rightAngleMark.vertex),
        size: (Number(copy.rightAngleMark.size) || 10) * factor,
      };
    }
    if (Array.isArray(copy.base)) copy.base = copy.base.map(sc);
    if (Array.isArray(copy.vertices)) copy.vertices = copy.vertices.map(sc);
    if (Array.isArray(copy.segments)) copy.segments = copy.segments.map((seg) => (Array.isArray(seg) ? seg.map(sc) : { ...seg }));
    if (Array.isArray(copy.alternatives)) copy.alternatives = copy.alternatives.map((alt) => scaleShapeCoordinates(alt, factor, engine));
    if (copy.origin) copy.origin = sc(copy.origin);
    if (typeof copy.minX === 'number') copy.minX *= factor;
    if (typeof copy.maxX === 'number') copy.maxX *= factor;
    if (typeof copy.minY === 'number') copy.minY *= factor;
    if (typeof copy.maxY === 'number') copy.maxY *= factor;
    if (typeof copy.unitPx === 'number') copy.unitPx *= factor;
    return engine.recomputeAnchors(copy);
  }

  function findSnappedShapeAtScreenPoint(screenPt) {
    const editor = state.editor;
    const jd = window.jsdraw;
    const engine = window.WhiteboardInkEngine;
    if (!screenPt || !editor?.image || !editor?.viewport || !jd?.Vec2 || !engine) {
      return null;
    }
    const vp = editor.viewport;
    const scale = Math.max(0.05, vp.getScaleFactor ? vp.getScaleFactor() : 1);
    const canvasPt = vp.screenToCanvas(jd.Vec2.of(screenPt.x, screenPt.y));
    const liveElems = editor.image.getAllElements?.() || [];
    if (!liveElems.length) return null;
    const liveSet = new Set(liveElems);

    let bestOutline = null;
    let bestOutlineDist = Infinity;
    let bestInterior = null;
    let bestInteriorArea = Infinity;

    for (const entry of state.snappedShapeMap.values()) {
      if (!entry?.element || !liveSet.has(entry.element)) continue;
      syncSnappedEntryGeometry(entry);
      const bbox = entry.lastBBox || snapshotElementBBox(entry.element);
      if (!bbox) continue;
      const strokeScreenW = (entry.widthCanvas || 2) * scale;
      const kind = entry.shapeScreen?.kind || '';
      const isOpenShape = kind === 'line' || kind === 'arrow' || kind === 'arc' || kind === 'axes' || kind === 'parabola' || kind === 'hyperbola';
      const hitTolScreen = Math.max(isOpenShape ? 24 : 18, strokeScreenW / 2 + (isOpenShape ? 16 : 12));
      const hitTolCanvas = hitTolScreen / scale;

      if (
        canvasPt.x < bbox.x - hitTolCanvas ||
        canvasPt.x > bbox.x + bbox.w + hitTolCanvas ||
        canvasPt.y < bbox.y - hitTolCanvas ||
        canvasPt.y > bbox.y + bbox.h + hitTolCanvas
      ) {
        continue;
      }

      const distCanvas = distanceToShapeCanvas(canvasPt, entry.shapeScreen, engine);
      const distScreen = distCanvas * scale;
      if (distScreen <= hitTolScreen) {
        const isCloser = distScreen < bestOutlineDist - 2;
        const isTieNewer = Math.abs(distScreen - bestOutlineDist) <= 2 && (!bestOutline || (entry.createdAt || 0) > (bestOutline.createdAt || 0));
        if (isCloser || isTieNewer) {
          bestOutline = entry;
          bestOutlineDist = distScreen;
        }
        continue;
      }

      if (!bestOutline && isPointInsideClosedShape(canvasPt, entry.shapeScreen)) {
        const area = Math.max(1, bbox.w * bbox.h);
        if (area < bestInteriorArea) {
          bestInterior = entry;
          bestInteriorArea = area;
        }
      }
    }
    if (bestOutline || bestInterior) {
      return bestOutline || bestInterior;
    }

    // 兜底识别画布上未登记的规则图形（重载后的圆/三角形/矩形/坐标系/箭头，以及直拉/手绘快画直线）
    let bestFallbackOutline = null;
    let bestFallbackDist = Infinity;
    let bestFallbackInterior = null;
    let bestFallbackArea = Infinity;
    for (let i = liveElems.length - 1; i >= 0; i -= 1) {
      const el = liveElems[i];
      const elId = el?.getId?.();
      if (elId && state.snappedShapeMap.has(elId)) continue;
      let inferred = null;
      if (typeof inferAxesEntryFromElement === 'function') {
        inferred = inferAxesEntryFromElement(el, canvasPt, scale, engine);
      }
      if (!inferred && typeof inferClosedShapeEntryFromElement === 'function') {
        inferred = inferClosedShapeEntryFromElement(el, canvasPt, scale, engine);
      }
      if (!inferred) {
        inferred = inferStraightLineEntryFromElement(el, canvasPt, scale, engine);
      }
      if (!inferred) continue;
      const isOutline = inferred.isOutline !== false && Number.isFinite(inferred.distScreen);
      if (isOutline) {
        if (inferred.distScreen < bestFallbackDist - 2) {
          bestFallbackOutline = inferred.entry;
          bestFallbackDist = inferred.distScreen;
        }
      } else if (!bestFallbackOutline) {
        const area = inferred.area || Infinity;
        if (area < bestFallbackArea) {
          bestFallbackInterior = inferred.entry;
          bestFallbackArea = area;
        }
      }
    }
    const chosenFallback = bestFallbackOutline || bestFallbackInterior;
    if (chosenFallback) {
      registerSnappedShape(chosenFallback);
      return chosenFallback;
    }
    return null;
  }

  function getCanvasHitPointFromClient(clientX, clientY) {
    if (!els.canvasHost || !els.canvasStage) return null;
    // pointerdown / pointermove 已经量过舞台矩形时直接复用，避免每次落点命中都
    // querySelector + getBoundingClientRect 触发一次同步布局。
    let hitRect = state.stagePointerRect || null;
    if (!hitRect) {
      const cachedEl = state.renderAreaEl;
      const renderArea = cachedEl && cachedEl.isConnected
        ? cachedEl
        : els.canvasHost.querySelector('.imageEditorRenderArea');
      if (renderArea) state.renderAreaEl = renderArea;
      hitRect = (renderArea || els.canvasStage).getBoundingClientRect();
    }
    if (!hitRect || (!hitRect.width && !hitRect.height)) return null;
    return { x: clientX - hitRect.left, y: clientY - hitRect.top };
  }

  function isScreenPointOnShapeEntry(screenPt, entry) {
    const editor = state.editor;
    const jd = window.jsdraw;
    const engine = window.WhiteboardInkEngine;
    if (!screenPt || !entry?.element || !entry.shapeScreen || !editor?.image || !editor?.viewport || !jd?.Vec2 || !engine) {
      return false;
    }
    const liveElems = editor.image.getAllElements?.() || [];
    if (!liveElems.includes(entry.element)) return false;
    syncSnappedEntryGeometry(entry);
    const bbox = entry.lastBBox || snapshotElementBBox(entry.element);
    if (!bbox) return false;
    const vp = editor.viewport;
    const scale = Math.max(0.05, vp.getScaleFactor ? vp.getScaleFactor() : 1);
    const canvasPt = vp.screenToCanvas(jd.Vec2.of(screenPt.x, screenPt.y));
    const strokeScreenW = (entry.widthCanvas || 2) * scale;
    const kind = entry.shapeScreen?.kind || '';
    const isOpenShape = kind === 'line' || kind === 'arrow' || kind === 'arc' || kind === 'axes' || kind === 'parabola' || kind === 'hyperbola';
    const hitTolScreen = Math.max(isOpenShape ? 24 : 18, strokeScreenW / 2 + (isOpenShape ? 16 : 12));
    const hitTolCanvas = hitTolScreen / scale;
    if (
      canvasPt.x < bbox.x - hitTolCanvas ||
      canvasPt.x > bbox.x + bbox.w + hitTolCanvas ||
      canvasPt.y < bbox.y - hitTolCanvas ||
      canvasPt.y > bbox.y + bbox.h + hitTolCanvas
    ) {
      return false;
    }
    const distScreen = distanceToShapeCanvas(canvasPt, entry.shapeScreen, engine) * scale;
    if (distScreen <= hitTolScreen) return true;
    return isPointInsideClosedShape(canvasPt, entry.shapeScreen);
  }

  function getActiveMovableShapeEntry() {
    if (state.armedShapeMoveEntry) return state.armedShapeMoveEntry;
    if (state.lastSnappedEntry && els.snapPill && !els.snapPill.hidden) {
      return state.lastSnappedEntry;
    }
    return null;
  }

  function setShapeMoveHover(active) {
    if (els.canvasStage) {
      els.canvasStage.classList.toggle('is-shape-move-hover', Boolean(active));
    }
  }

  function armShapeForMove(entry) {
    state.armedShapeMoveEntry = entry || null;
    if (typeof ensureLaserLoop === 'function') ensureLaserLoop();
  }

  function clearArmedShapeMove() {
    if (!state.armedShapeMoveEntry) {
      if (!state.lastSnappedEntry || !els.snapPill || els.snapPill.hidden) {
        setShapeMoveHover(false);
      }
      return;
    }
    state.armedShapeMoveEntry = null;
    setShapeMoveHover(false);
    if (typeof ensureLaserLoop === 'function') ensureLaserLoop();
  }

  function translateSnappedEntryBy(entry, dxCanvas, dyCanvas) {
    const editor = state.editor;
    const jd = window.jsdraw;
    if (!entry?.element || !editor || !jd?.Mat33 || !jd?.Vec2) return false;
    if (!Number.isFinite(dxCanvas) || !Number.isFinite(dyCanvas)) return false;
    if (Math.hypot(dxCanvas, dyCanvas) <= 1e-4) return false;
    const liveElems = editor.image?.getAllElements?.() || [];
    if (!liveElems.includes(entry.element)) return false;
    if (typeof entry.element.transformBy !== 'function') return false;

    const mat = jd.Mat33.translation(jd.Vec2.of(dxCanvas, dyCanvas));
    editor.dispatch(entry.element.transformBy(mat));
    translateShapeGeometry(entry.shapeScreen, dxCanvas, dyCanvas);
    if (typeof attachParametricMetadata === 'function') {
      attachParametricMetadata(entry.element, entry.shapeScreen);
    }
    entry.lastBBox = snapshotElementBBox(entry.element);

    const elId = entry.element.getId?.();
    if (elId && state.shapeAnchorMap.has(elId)) {
      state.shapeAnchorMap.set(
        elId,
        state.shapeAnchorMap.get(elId).map((a) => ({ ...a, x: a.x + dxCanvas, y: a.y + dyCanvas })),
      );
    }
    return true;
  }

  function renderShapeDragWetInk(drag) {
    const editor = state.editor;
    const jd = window.jsdraw;
    if (!drag?.entry?.element || !editor?.display?.getWetInkRenderer || !editor?.viewport || !jd?.Mat33 || !jd?.Vec2) {
      return;
    }
    const wet = editor.display.getWetInkRenderer();
    if (!wet) return;
    wet.clear();
    const mat = jd.Mat33.translation(jd.Vec2.of(drag.dxCanvas, drag.dyCanvas));
    wet.pushTransform(mat);
    try {
      const vis = editor.viewport.visibleRect;
      const clip = vis && typeof vis.transformedBoundingBox === 'function'
        ? vis.transformedBoundingBox(mat.inverse())
        : vis;
      drag.entry.element.render(wet, clip);
    } finally {
      wet.popTransform();
    }
  }

  function resetShapeDragState() {
    state.shapeDrag = {
      active: false,
      mode: null,
      entry: null,
      pointerId: null,
      startClientX: 0,
      startClientY: 0,
      startCanvas: null,
      curCanvas: null,
      dxCanvas: 0,
      dyCanvas: 0,
      moved: false,
      detached: false,
      wasFromSnapPill: false,
      wasFromArmedMove: false,
      snapTargets: null,
      snapState: null,
      didFirstSnapEval: false,
    };
  }

  function restoreDetachedDragElement(drag) {
    const editor = state.editor;
    if (!drag || !drag.detached || !drag.entry?.element || !editor?.image) return;
    drag.detached = false;
    const el = drag.entry.element;
    const alreadyIn = typeof editor.image.findParent === 'function'
      ? Boolean(editor.image.findParent(el))
      : (editor.image.getAllElements?.() || []).includes(el);
    if (!alreadyIn && typeof editor.image.addComponentDirectly === 'function') {
      editor.image.addComponentDirectly(el);
    }
  }

  function cancelShapeDrag() {
    const drag = state.shapeDrag;
    if (!drag || !drag.active) return;
    const editor = state.editor;
    const hadDetached = drag.detached;
    restoreDetachedDragElement(drag);
    resetShapeDragState();
    if (typeof setObjectSnapFeedback === 'function') setObjectSnapFeedback(null);
    editor?.clearWetInk?.();
    if (hadDetached) editor?.queueRerender?.();
    if (els.canvasStage) els.canvasStage.classList.remove('is-dragging-shape');
    if (typeof ensureLaserLoop === 'function') ensureLaserLoop();
  }

  function beginShapeDrag(evt, entry, { mode = 'left', fromSnapPill = false, fromArmedMove = false } = {}) {
    const editor = state.editor;
    const jd = window.jsdraw;
    if (!evt || !entry?.element || !editor?.viewport || !jd?.Vec2) return false;
    cancelShapeDrag();
    syncSnappedEntryGeometry(entry);
    const screenPt = getCanvasHitPointFromClient(evt.clientX, evt.clientY);
    if (!screenPt) return false;
    const startCanvas = editor.viewport.screenToCanvas(jd.Vec2.of(screenPt.x, screenPt.y));
    if (typeof setObjectSnapFeedback === 'function') setObjectSnapFeedback(null);
    state.shapeDrag = {
      active: true,
      mode,
      entry,
      pointerId: evt.pointerId,
      startClientX: evt.clientX,
      startClientY: evt.clientY,
      startCanvas: { x: startCanvas.x, y: startCanvas.y },
      curCanvas: { x: startCanvas.x, y: startCanvas.y },
      dxCanvas: 0,
      dyCanvas: 0,
      moved: false,
      detached: false,
      wasFromSnapPill: Boolean(fromSnapPill),
      wasFromArmedMove: Boolean(fromArmedMove),
      snapTargets: typeof collectMagneticSnapTargets === 'function' ? collectMagneticSnapTargets(entry.element) : [],
      snapState: null,
      didFirstSnapEval: false,
    };
    return true;
  }

  function updateShapeDrag(evt) {
    const drag = state.shapeDrag;
    const editor = state.editor;
    const jd = window.jsdraw;
    if (!drag?.active || !evt || evt.pointerId !== drag.pointerId || !editor?.viewport || !jd?.Vec2) {
      return false;
    }
    const moveDistPx = Math.hypot(evt.clientX - drag.startClientX, evt.clientY - drag.startClientY);
    const thresholdPx = drag.mode === 'right' ? 5 : 3;
    if (!drag.moved) {
      if (moveDistPx < thresholdPx) return true;
      drag.moved = true;
      if (drag.mode === 'right') {
        state.suppressContextMenuUntil = Date.now() + 700;
      }
      hideSnapPill({ keepArmedMove: true });
      hideAxesPrompt();
      setShapeMoveHover(false);
      if (els.canvasStage) els.canvasStage.classList.add('is-dragging-shape');
      if (typeof editor.image?.removeElementDirectly === 'function' && drag.entry?.element) {
        editor.image.removeElementDirectly(drag.entry.element);
        drag.detached = true;
        editor.queueRerender?.().then(() => {
          if (state.shapeDrag === drag && drag.active && drag.moved) {
            renderShapeDragWetInk(drag);
          }
        });
      }
    }

    const screenPt = getCanvasHitPointFromClient(evt.clientX, evt.clientY);
    if (!screenPt) return true;
    const curCanvas = editor.viewport.screenToCanvas(jd.Vec2.of(screenPt.x, screenPt.y));
    let dx = curCanvas.x - drag.startCanvas.x;
    let dy = curCanvas.y - drag.startCanvas.y;
    if (state.keyHold.shift) {
      if (Math.abs(dx) >= Math.abs(dy)) dy = 0;
      else dx = 0;
    }

    // 对象靠近自动磁吸（特征点 / 相切 / 落线 / 中心对齐），带滞回拉脱手感与 Alt 临时跳过
    const engine = window.WhiteboardInkEngine;
    if (
      engine
      && typeof engine.resolveSnapWithHysteresis === 'function'
      && drag.entry?.shapeScreen
      && Array.isArray(drag.snapTargets)
      && drag.snapTargets.length
    ) {
      const scale = Math.max(0.05, editor.viewport.getScaleFactor ? editor.viewport.getScaleFactor() : 1);
      const prevLockKey = drag.snapState?.lock?.key || '';
      const magnetRes = engine.resolveSnapWithHysteresis(
        drag.snapState,
        dx,
        dy,
        drag.entry.shapeScreen,
        drag.snapTargets,
        {
          enabled: typeof isObjectMagnetSnapEnabled === 'function' ? isObjectMagnetSnapEnabled() : true,
          altKey: Boolean(evt.altKey || state.keyHold.alt),
          pointTol: 12 / scale,
          tangentTol: 10 / scale,
          curveTol: 9 / scale,
          alignTol: 7 / scale,
          releaseTol: 22 / scale,
          initialReleaseTol: 14 / scale,
          isInitialMove: !drag.didFirstSnapEval,
        },
      );
      drag.didFirstSnapEval = true;
      drag.snapState = magnetRes.nextState;
      if (magnetRes.snapped && magnetRes.snap) {
        dx = magnetRes.dx;
        dy = magnetRes.dy;
        if (typeof setObjectSnapFeedback === 'function') setObjectSnapFeedback(magnetRes.snap);
        if (magnetRes.snap.key && magnetRes.snap.key !== prevLockKey && magnetRes.snap.snapPoint && typeof triggerFxRipple === 'function') {
          const sp = editor.viewport.canvasToScreen(jd.Vec2.of(magnetRes.snap.snapPoint.x, magnetRes.snap.snapPoint.y));
          triggerFxRipple(sp.x, sp.y, '#157a5e');
        }
      } else if (typeof setObjectSnapFeedback === 'function') {
        setObjectSnapFeedback(null);
      }
    }

    drag.curCanvas = { x: drag.startCanvas.x + dx, y: drag.startCanvas.y + dy };
    drag.dxCanvas = dx;
    drag.dyCanvas = dy;
    if (drag.mode === 'right') {
      state.suppressContextMenuUntil = Date.now() + 700;
    }
    renderShapeDragWetInk(drag);
    if (typeof ensureLaserLoop === 'function') ensureLaserLoop();
    return true;
  }

  function finishShapeDrag(evt) {
    const drag = state.shapeDrag;
    const editor = state.editor;
    if (!drag?.active || (evt && evt.pointerId !== drag.pointerId)) return false;

    const { entry, mode, moved, dxCanvas, dyCanvas, wasFromSnapPill, wasFromArmedMove } = drag;
    restoreDetachedDragElement(drag);
    resetShapeDragState();
    if (typeof setObjectSnapFeedback === 'function') setObjectSnapFeedback(null);
    editor?.clearWetInk?.();
    if (els.canvasStage) els.canvasStage.classList.remove('is-dragging-shape');

    if (moved) {
      if (mode === 'right') {
        state.suppressContextMenuUntil = Date.now() + 700;
      }
      const committed = translateSnappedEntryBy(entry, dxCanvas, dyCanvas);
      if (!committed) editor?.queueRerender?.();
      clearArmedShapeMove();
      setShapeMoveHover(false);
      if (committed && state.paramCard?.open && typeof syncShapeParamCardUI === 'function') {
        syncShapeParamCardUI();
      }
      if (
        committed
        && ['hyperbola', 'parabola', 'circle', 'ellipse'].includes(entry?.shapeScreen?.kind)
        && typeof window.WhiteboardInkEngine?.findHostAxesForShape === 'function'
      ) {
        const liveAxesShapes = typeof getLiveAxesEntries === 'function'
          ? getLiveAxesEntries().map((a) => a.shapeScreen)
          : [];
        const hostInfo = window.WhiteboardInkEngine.findHostAxesForShape(entry.shapeScreen, liveAxesShapes);
        if (hostInfo?.isOriginAligned) {
          showToast('已对齐坐标系原点 · 右键可调参数与查看方程', 'info', 2200);
        }
      }
      if (typeof ensureLaserLoop === 'function') ensureLaserLoop();
      if (committed && entry?.shapeScreen?.kind === 'arrow') {
        schedulePerpendicularAxesCheck(entry);
      }
      return true;
    }

    if (mode === 'left') {
      if (wasFromSnapPill) {
        hideSnapPill();
      } else if (wasFromArmedMove && entry) {
        // 刚点了「拖动位置」时轻点图形不误取消，便于直接按住拖动
        armShapeForMove(entry);
      }
    }
    if (typeof ensureLaserLoop === 'function') ensureLaserLoop();
    return true;
  }

  function hideSnapPill({ keepArmedMove = false } = {}) {
    clearTimeout(state.snapPillTimer);
    state.snapPillTimer = null;
    const hadSnapState = Boolean(
      state.lastSnappedEntry || state.snapPillAnchorCanvas || state.activeParamShapeEntry
      || state.activeSnapRing || state.objectSnapFeedback,
    );
    state.lastSnappedEntry = null;
    state.snapPillAnchorCanvas = null;
    let changed = hadSnapState;
    if (els.snapPill) {
      if (!els.snapPill.hidden) {
        els.snapPill.hidden = true;
        changed = true;
      }
      if (els.snapPill.classList?.contains?.('is-below')) {
        els.snapPill.classList.remove('is-below');
        changed = true;
      }
    }
    if (!keepArmedMove && state.armedShapeMoveEntry) {
      state.armedShapeMoveEntry = null;
      changed = true;
    }
    if (!state.armedShapeMoveEntry && els.canvasStage?.classList?.contains?.('is-shape-move-hover')) {
      els.canvasStage.classList.remove('is-shape-move-hover');
      changed = true;
    }
    // 空白画布落笔时没有任何磁吸/手柄覆盖层，跳过无意义的整屏激光 Canvas 清屏。
    if (changed && typeof ensureLaserLoop === 'function') ensureLaserLoop();
  }

  function showSnapPill(entry, { anchorScreen = null } = {}) {
    if (!els.snapPill || !els.canvasStage || !state.editor?.viewport || !window.jsdraw?.Vec2 || !entry) return;
    clearTimeout(state.snapPillTimer);
    state.snapPillTimer = null;
    state.lastSnappedEntry = entry;
    state.activeParamShapeEntry = entry;
    state.armedShapeMoveEntry = null;
    if (typeof hideAxesPrompt === 'function') hideAxesPrompt();
    const vp = state.editor.viewport;
    if (anchorScreen && Number.isFinite(anchorScreen.x) && Number.isFinite(anchorScreen.y)) {
      state.snapPillAnchorCanvas = vp.screenToCanvas(window.jsdraw.Vec2.of(anchorScreen.x, anchorScreen.y));
    }

    let anchorPt = null;
    if (state.snapPillAnchorCanvas) {
      anchorPt = vp.canvasToScreen(state.snapPillAnchorCanvas);
    } else {
      const bbox = entry.element?.getBBox?.();
      if (!bbox) return;
      anchorPt = vp.canvasToScreen(window.jsdraw.Vec2.of(bbox.x + bbox.w / 2, bbox.y));
    }

    const stageW = els.canvasStage.clientWidth || 1000;
    const stageH = els.canvasStage.clientHeight || 700;
    const left = Math.max(156, Math.min(stageW - 156, anchorPt.x));
    const placeBelow = anchorPt.y < 76;
    const top = placeBelow
      ? Math.max(18, Math.min(stageH - 44, anchorPt.y + 14))
      : Math.max(54, Math.min(stageH - 28, anchorPt.y - 12));

    els.snapPill.classList.toggle('is-below', placeBelow);
    els.snapPill.style.left = `${Math.round(left)}px`;
    els.snapPill.style.top = `${Math.round(top)}px`;
    if (els.snapPillLabel) els.snapPillLabel.textContent = entry.shapeScreen?.label || '已规整';

    const kind = entry.shapeScreen?.kind || '';
    const moveBtn = els.snapPill.querySelector('[data-snap-action="move"]');
    const shapeParamsBtn = els.snapPill.querySelector('[data-snap-action="shape-params"]');
    const axesPropsBtn = els.snapPill.querySelector('[data-snap-action="axes-props"]');
    const dashBtn = els.snapPill.querySelector('[data-snap-action="dashed"]');
    const arrowBtn = els.snapPill.querySelector('[data-snap-action="arrow"]');
    const altBtn = els.snapPill.querySelector('[data-snap-action="alt"]');
    const backDashBtn = els.snapPill.querySelector('[data-snap-action="back-dash"]');
    const focusDirectrixBtn = els.snapPill.querySelector('[data-snap-action="focus-directrix"]');
    const asymptotesBtn = els.snapPill.querySelector('[data-snap-action="asymptotes"]');
    const solidAxisBtn = els.snapPill.querySelector('[data-snap-action="solid-axis"]');
    const labelsBtn = els.snapPill.querySelector('[data-snap-action="labels"]');
    const unbindBtn = els.snapPill.querySelector('[data-snap-action="unbind"]');
    const rebindBtn = els.snapPill.querySelector('[data-snap-action="rebind"]');
    const perpBisectorBtn = els.snapPill.querySelector('[data-snap-action="perp-bisector"]');
    const altitudeBtn = els.snapPill.querySelector('[data-snap-action="altitude"]');
    const angleBisectorBtn = els.snapPill.querySelector('[data-snap-action="angle-bisector"]');
    const medianBtn = els.snapPill.querySelector('[data-snap-action="median"]');
    const circumcircleBtn = els.snapPill.querySelector('[data-snap-action="circumcircle"]');
    const tangentBtn = els.snapPill.querySelector('[data-snap-action="tangent"]');
    const axesFormulaBtn = els.snapPill.querySelector('[data-snap-action="axes-formula"]');
    const axesSnipBtn = els.snapPill.querySelector('[data-snap-action="axes-snip-formula"]');
    const axesGridBtn = els.snapPill.querySelector('[data-snap-action="axes-grid"]');
    const axesNumbersBtn = els.snapPill.querySelector('[data-snap-action="axes-numbers"]');
    const axesPiBtn = els.snapPill.querySelector('[data-snap-action="axes-pi"]');
    const axesExtendBtn = els.snapPill.querySelector('[data-snap-action="axes-toggle-extend"]');
    const axesDelPointBtn = els.snapPill.querySelector('[data-snap-action="axes-delete-point"]');
    const axesDelSegBtn = els.snapPill.querySelector('[data-snap-action="axes-delete-segment"]');
    const revertBtn = els.snapPill.querySelector('[data-snap-action="revert"]');
    if (moveBtn) {
      moveBtn.hidden = false;
      moveBtn.classList.remove('is-active');
    }
    const isConicKind = kind === 'hyperbola' || kind === 'parabola' || kind === 'circle' || kind === 'ellipse';
    if (shapeParamsBtn) {
      shapeParamsBtn.hidden = !isConicKind;
    }
    if (axesPropsBtn) {
      axesPropsBtn.hidden = kind !== 'axes';
    }
    if (dashBtn) {
      dashBtn.hidden = kind === 'axes';
      dashBtn.classList.toggle('is-active', Boolean(entry.shapeScreen?.dashed));
      dashBtn.textContent = entry.shapeScreen?.dashed ? '实线' : '虚线';
    }
    if (arrowBtn) {
      arrowBtn.hidden = !(kind === 'line' || kind === 'arrow');
      arrowBtn.classList.toggle('is-active', kind === 'arrow');
      arrowBtn.textContent = kind === 'arrow' ? '改成直线' : '改成向量';
    }
    if (altBtn) {
      const alts = Array.isArray(entry.shapeScreen?.alternatives) ? entry.shapeScreen.alternatives : [];
      const primaryAlt = alts.find((a) => {
        if (!a || !a.kind || a.kind === kind) return false;
        // 直线/向量已由 arrowBtn 直接处理，避免重复按钮
        if ((kind === 'line' && a.kind === 'arrow') || (kind === 'arrow' && a.kind === 'line')) return false;
        return true;
      });
      if (primaryAlt) {
        altBtn.hidden = false;
        const altLabelMap = {
          arc: '这是圆弧？',
          parabola: '改成抛物线',
          hyperbola: '改成双曲线',
          line: '改成直线',
          check: '改成对号',
          cross: '改成叉号',
          circle: '改成正圆',
          ellipse: '改成椭圆',
          triangle: '改成三角形',
        };
        altBtn.textContent = altLabelMap[primaryAlt.kind] || `改成${primaryAlt.label || '另一图形'}`;
      } else {
        altBtn.hidden = true;
      }
    }
    if (backDashBtn) {
      backDashBtn.hidden = !(kind === 'ellipse' || kind === 'circle');
      backDashBtn.classList.toggle('is-active', Boolean(entry.shapeScreen?.dashedBackHalf));
    }
    if (focusDirectrixBtn) {
      const isParab = kind === 'parabola';
      const isHyp = kind === 'hyperbola';
      focusDirectrixBtn.hidden = !(isParab || isHyp);
      if (isParab) {
        const active = Boolean(entry.shapeScreen?.showFocusDirectrix);
        focusDirectrixBtn.classList.toggle('is-active', active);
        focusDirectrixBtn.textContent = active ? '隐藏准线' : '焦点准线';
      } else if (isHyp) {
        const active = Boolean(entry.shapeScreen?.showFoci);
        focusDirectrixBtn.classList.toggle('is-active', active);
        focusDirectrixBtn.textContent = active ? '隐藏焦点' : '显示焦点';
      }
    }
    if (asymptotesBtn) {
      const isHyp = kind === 'hyperbola';
      asymptotesBtn.hidden = !isHyp;
      if (isHyp) {
        const active = Boolean(entry.shapeScreen?.showAsymptotes);
        asymptotesBtn.classList.toggle('is-active', active);
        asymptotesBtn.textContent = active ? '隐藏渐近线' : '渐近线';
      }
    }
    if (solidAxisBtn) {
      const isSolidWithAxis = kind === 'cylinder' || kind === 'cone' || kind === 'pyramid';
      solidAxisBtn.hidden = !isSolidWithAxis;
      solidAxisBtn.classList.toggle('is-active', Boolean(entry.shapeScreen?.showAxis));
      solidAxisBtn.textContent = entry.shapeScreen?.showAxis ? '隐藏高线' : '显示高线';
    }
    if (labelsBtn) {
      const hasVerts = kind === 'inscribedPolygon'
        || kind === 'cuboid'
        || kind === 'pyramid'
        || (!entry.shapeScreen?.open && kind !== 'check' && Array.isArray(entry.shapeScreen?.vertices) && entry.shapeScreen.vertices.length >= 3);
      labelsBtn.hidden = !hasVerts;
      labelsBtn.classList.toggle('is-active', Boolean(entry.shapeScreen?.showLabels));
      labelsBtn.textContent = entry.shapeScreen?.showLabels ? '隐藏字母' : '标字母';
    }
    const isTri = (kind === 'triangle' && Array.isArray(entry.shapeScreen?.vertices) && entry.shapeScreen.vertices.length === 3)
      || (kind === 'inscribedPolygon' && Array.isArray(entry.shapeScreen?.angles) && entry.shapeScreen.angles.length === 3);
    const isFreePoly = !entry.shapeScreen?.open
      && kind !== 'inscribedPolygon'
      && kind !== 'check'
      && kind !== 'cuboid'
      && kind !== 'pyramid'
      && Array.isArray(entry.shapeScreen?.vertices)
      && entry.shapeScreen.vertices.length >= 3;
    const hasRebindCircle = isFreePoly && Boolean(findNearestLiveCircleForShape(entry.shapeScreen));
    if (unbindBtn) unbindBtn.hidden = kind !== 'inscribedPolygon';
    if (rebindBtn) rebindBtn.hidden = !hasRebindCircle;
    if (perpBisectorBtn) perpBisectorBtn.hidden = !(kind === 'line' || kind === 'arrow');
    if (altitudeBtn) altitudeBtn.hidden = !isTri;
    if (angleBisectorBtn) angleBisectorBtn.hidden = !isTri;
    if (medianBtn) medianBtn.hidden = !isTri;
    if (circumcircleBtn) circumcircleBtn.hidden = !isTri;
    if (tangentBtn) tangentBtn.hidden = kind !== 'circle';
    const isAxes = kind === 'axes';
    const ctxTarget = (isAxes && state.axesContextTarget && state.axesContextTarget.entryId === entry.element?.getId?.())
      ? state.axesContextTarget
      : null;
    if (axesFormulaBtn) axesFormulaBtn.hidden = !isAxes;
    if (axesSnipBtn) axesSnipBtn.hidden = !isAxes;
    if (axesGridBtn) {
      axesGridBtn.hidden = !isAxes;
      const gridOn = Boolean(entry.shapeScreen?.showSubGrid);
      axesGridBtn.classList.toggle('is-active', gridOn);
      axesGridBtn.textContent = gridOn ? '隐藏网格' : '网格线';
    }
    if (axesNumbersBtn) {
      axesNumbersBtn.hidden = !isAxes;
      const numsOn = entry.shapeScreen?.showNumbers !== false;
      axesNumbersBtn.classList.toggle('is-active', numsOn);
      axesNumbersBtn.textContent = numsOn ? '隐藏数字' : '数字刻度';
    }
    if (axesPiBtn) {
      axesPiBtn.hidden = !isAxes;
      const piOn = entry.shapeScreen?.scaleMode === 'pi';
      axesPiBtn.classList.toggle('is-active', piOn);
      axesPiBtn.textContent = piOn ? '数字刻度' : 'π 刻度';
    }
    if (axesDelPointBtn) {
      axesDelPointBtn.hidden = !(isAxes && ctxTarget?.pointId);
    }
    if (axesDelSegBtn) {
      axesDelSegBtn.hidden = !(isAxes && ctxTarget?.segmentId);
    }
    if (axesExtendBtn) {
      const targetSeg = (isAxes && ctxTarget?.segmentId && Array.isArray(entry.shapeScreen?.segments))
        ? entry.shapeScreen.segments.find((s) => s && s.id === ctxTarget.segmentId)
        : null;
      axesExtendBtn.hidden = !targetSeg;
      if (targetSeg) {
        axesExtendBtn.classList.toggle('is-active', Boolean(targetSeg.extendLine));
        axesExtendBtn.textContent = targetSeg.extendLine ? '改为线段' : '延展直线';
      }
    }
    if (revertBtn) {
      revertBtn.hidden = !entry.rawStroke && !(Array.isArray(entry.rawElements) && entry.rawElements.length);
    }

    els.snapPill.hidden = false;
    if (typeof setShapeMoveHover === 'function' && anchorScreen) {
      setShapeMoveHover(true);
    }
    if (typeof ensureLaserLoop === 'function') ensureLaserLoop();
  }

  function findNearestLiveCircleForShape(polyShape) {
    if (!polyShape) return null;
    const liveSet = new Set(state.editor?.image?.getAllElements?.() || []);
    const verts = Array.isArray(polyShape.vertices) ? polyShape.vertices : [];
    const cx = verts.length ? verts.reduce((s, p) => s + p.x, 0) / verts.length : 0;
    const cy = verts.length ? verts.reduce((s, p) => s + p.y, 0) / verts.length : 0;
    let bestCircle = null;
    let bestDist = Infinity;
    for (const item of state.snappedShapeMap.values()) {
      if (!item?.element || !liveSet.has(item.element) || item.shapeScreen?.kind !== 'circle') continue;
      syncSnappedEntryGeometry(item);
      const c = item.shapeScreen;
      const d = Math.hypot((c.cx || 0) - cx, (c.cy || 0) - cy);
      if (d < bestDist) {
        bestDist = d;
        bestCircle = c;
      }
    }
    if (bestCircle) return bestCircle;
    if (polyShape.lastCircle && Number.isFinite(polyShape.lastCircle.cx) && Number.isFinite(polyShape.lastCircle.r)) {
      return { kind: 'circle', cx: polyShape.lastCircle.cx, cy: polyShape.lastCircle.cy, rx: polyShape.lastCircle.r, ry: polyShape.lastCircle.r, r: polyShape.lastCircle.r };
    }
    return null;
  }

  function commitConstructedShape(shapeCanvas, sourceEntry, toastText) {
    const editor = state.editor;
    const jd = window.jsdraw;
    const engine = window.WhiteboardInkEngine;
    if (!shapeCanvas || !editor || !jd || !engine) return null;
    const subpaths = engine.buildShapeSubpaths(shapeCanvas, {
      dashLen: sourceEntry?.dashLen || 12,
      gapLen: sourceEntry?.gapLen || 8,
    });
    const stroke = engine.buildJsDrawStrokeFromSubpaths(jd, editor.viewport, subpaths, {
      color: sourceEntry?.color || hexToColor4('#157a5e', 1),
      widthCanvas: Math.max(0.8, (sourceEntry?.widthCanvas || 2.4) * 0.9),
      isScreenSpace: false,
    });
    if (!stroke) return null;
    attachParametricMetadata(stroke, shapeCanvas);
    editor.dispatch(jd.EditorImage.addComponent(stroke, true));
    const entry = registerSnappedShape({
      element: stroke,
      rawStroke: null,
      shapeScreen: shapeCanvas,
      color: sourceEntry?.color || hexToColor4('#157a5e', 1),
      widthCanvas: Math.max(0.8, (sourceEntry?.widthCanvas || 2.4) * 0.9),
      dashLen: sourceEntry?.dashLen || 12,
      gapLen: sourceEntry?.gapLen || 8,
    });
    if (entry && Array.isArray(shapeCanvas.anchors)) {
      state.shapeAnchorMap.set(stroke.getId(), shapeCanvas.anchors);
    }
    state.activeParamShapeEntry = entry;
    if (typeof ensureLaserLoop === 'function') ensureLaserLoop();
    if (toastText) showToast(toastText, 'info', 2000);
    return entry;
  }

  function applySnapPillAction(action) {
    const entry = state.lastSnappedEntry;
    const editor = state.editor;
    const jd = window.jsdraw;
    const engine = window.WhiteboardInkEngine;
    if (!entry || !editor || !jd || !engine) return;

    const currentElems = editor.image?.getAllElements?.() || [];
    if (!currentElems.includes(entry.element)) {
      hideSnapPill();
      return;
    }

    if (action === 'move') {
      if (typeof armShapeForMove === 'function') {
        armShapeForMove(entry);
      } else {
        state.armedShapeMoveEntry = entry;
      }
      hideSnapPill({ keepArmedMove: true });
      if (typeof setShapeMoveHover === 'function') setShapeMoveHover(true);
      showToast('按住图形拖动调整位置（按 Esc 或点空白处结束）', 'info', 2200);
      return;
    }

    if (action === 'shape-params' || action === 'axes-props') {
      hideSnapPill();
      if (typeof openShapeParamCard === 'function') openShapeParamCard(entry);
      return;
    }

    if (action === 'axes-formula') {
      hideSnapPill();
      if (typeof openMathPanel === 'function') openMathPanel(entry, { tab: 'ink' });
      return;
    }

    if (action === 'axes-snip-formula') {
      hideSnapPill();
      if (typeof startAxesFormulaSnip === 'function') startAxesFormulaSnip(entry);
      return;
    }

    if (action === 'axes-grid' && entry.shapeScreen?.kind === 'axes') {
      const nextAxes = engine.cloneShape(entry.shapeScreen);
      nextAxes.showSubGrid = !nextAxes.showSubGrid;
      hideSnapPill();
      if (typeof rebuildAxesEntry === 'function') {
        rebuildAxesEntry(entry, nextAxes, { toastText: nextAxes.showSubGrid ? '已开启坐标系网格线' : '已隐藏坐标系网格线' });
      }
      return;
    }

    if (action === 'axes-numbers' && entry.shapeScreen?.kind === 'axes') {
      entry.shapeScreen.showNumbers = entry.shapeScreen.showNumbers === false;
      attachParametricMetadata(entry.element, entry.shapeScreen);
      state.dirty = true;
      scheduleAutoSave();
      hideSnapPill();
      if (typeof ensureLaserLoop === 'function') ensureLaserLoop();
      showToast(entry.shapeScreen.showNumbers ? '已显示坐标刻度数字与点标签' : '已隐藏坐标刻度数字与点标签', 'info', 1600);
      return;
    }

    if (action === 'axes-pi' && entry.shapeScreen?.kind === 'axes') {
      const nextAxes = engine.cloneShape(entry.shapeScreen);
      nextAxes.scaleMode = nextAxes.scaleMode === 'pi' ? 'numeric' : 'pi';
      hideSnapPill();
      if (typeof rebuildAxesEntry === 'function') {
        rebuildAxesEntry(entry, nextAxes, {
          toastText: nextAxes.scaleMode === 'pi' ? '已切换为 π/2 三角函数刻度（1格 = π/2）' : '已切回普通数字刻度（1格 = 1）',
        });
      }
      return;
    }

    if (action === 'axes-delete-point' && entry.shapeScreen?.kind === 'axes') {
      const pid = state.axesContextTarget?.pointId;
      state.axesContextTarget = null;
      hideSnapPill();
      if (pid && typeof deletePointOnAxes === 'function') deletePointOnAxes(entry, pid);
      return;
    }

    if (action === 'axes-delete-segment' && entry.shapeScreen?.kind === 'axes') {
      const sid = state.axesContextTarget?.segmentId;
      state.axesContextTarget = null;
      hideSnapPill();
      if (sid && typeof deleteSegmentOnAxes === 'function') deleteSegmentOnAxes(entry, sid);
      return;
    }

    if (action === 'axes-toggle-extend' && entry.shapeScreen?.kind === 'axes') {
      const sid = state.axesContextTarget?.segmentId;
      state.axesContextTarget = null;
      hideSnapPill();
      if (sid && typeof toggleSegmentExtendOnAxes === 'function') toggleSegmentExtendOnAxes(entry, sid);
      return;
    }

    if (action === 'labels') {
      entry.shapeScreen.showLabels = !entry.shapeScreen.showLabels;
      attachParametricMetadata(entry.element, entry.shapeScreen);
      state.dirty = true;
      scheduleAutoSave();
      hideSnapPill();
      if (typeof ensureLaserLoop === 'function') ensureLaserLoop();
      showToast(entry.shapeScreen.showLabels ? '已开启顶点字母标注（A/B/C…）' : '已隐藏顶点字母标注', 'info', 1600);
      return;
    }

    if (['perp-bisector', 'altitude', 'angle-bisector', 'median', 'circumcircle', 'tangent'].includes(action)) {
      let constructed = null;
      let toast = '';
      if (action === 'perp-bisector' && typeof engine.buildPerpendicularBisector === 'function') {
        constructed = engine.buildPerpendicularBisector(entry.shapeScreen);
        toast = '已构造线段中垂线（含直角记号 · Ctrl+Z 可撤销）';
      } else if (action === 'altitude' && typeof engine.buildTriangleAltitude === 'function') {
        const idx = Number(entry._altVertexIdx || 0) % 3;
        entry._altVertexIdx = (idx + 1) % 3;
        constructed = engine.buildTriangleAltitude(entry.shapeScreen, idx);
        toast = `已从顶点 ${'ABC'[idx]} 向对边作高（再点切换下一顶点 · Ctrl+Z 可撤销）`;
      } else if (action === 'angle-bisector' && typeof engine.buildTriangleAngleBisector === 'function') {
        const idx = Number(entry._bisVertexIdx || 0) % 3;
        entry._bisVertexIdx = (idx + 1) % 3;
        constructed = engine.buildTriangleAngleBisector(entry.shapeScreen, idx);
        toast = `已作 ∠${'ABC'[idx]} 的角平分线（再点切换下一顶点 · Ctrl+Z 可撤销）`;
      } else if (action === 'median' && typeof engine.buildTriangleMedian === 'function') {
        const idx = Number(entry._medVertexIdx || 0) % 3;
        entry._medVertexIdx = (idx + 1) % 3;
        constructed = engine.buildTriangleMedian(entry.shapeScreen, idx);
        toast = `已作顶点 ${'ABC'[idx]} 的中线（再点切换下一顶点 · Ctrl+Z 可撤销）`;
      } else if (action === 'circumcircle' && typeof engine.buildTriangleCircumcircle === 'function') {
        constructed = engine.buildTriangleCircumcircle(entry.shapeScreen);
        toast = '已构造三角形外接圆（Ctrl+Z 可撤销）';
      } else if (action === 'tangent' && typeof engine.buildCircleTangent === 'function') {
        const anchor = state.snapPillAnchorCanvas;
        const ang = anchor
          ? Math.atan2(anchor.y - entry.shapeScreen.cy, anchor.x - entry.shapeScreen.cx)
          : -Math.PI / 4;
        constructed = engine.buildCircleTangent(entry.shapeScreen, ang);
        toast = '已过右键点附近构造圆的切线（含直角记号 · Ctrl+Z 可撤销）';
      }
      hideSnapPill();
      if (constructed) {
        commitConstructedShape(constructed, entry, toast);
      } else {
        showToast('当前图形无法完成该几何构造', 'info', 1800);
      }
      return;
    }

    if (action === 'revert') {
      if (!entry.rawStroke && Array.isArray(entry.rawElements) && entry.rawElements.length) {
        const cmd = jd.uniteCommands([
          new jd.Erase([entry.element]),
          ...entry.rawElements.map((el) => jd.EditorImage.addComponent(el, true)),
        ]);
        if (typeof dispatchParametricRebuild === 'function') dispatchParametricRebuild(editor, cmd);
        else editor.dispatch(cmd);
        state.shapeAnchorMap.delete(entry.element.getId());
        state.snappedShapeMap.delete(entry.element.getId());
        if (state.activeParamShapeEntry === entry) state.activeParamShapeEntry = null;
        hideSnapPill();
        showToast('已还原为独立线段', 'info', 1600);
        return;
      }
      if (!entry.rawStroke) {
        hideSnapPill();
        return;
      }
      let strokeToRestore = entry.rawStroke;
      const curBox = entry.element.getBBox?.();
      const rawBox = entry.rawStroke.getBBox?.();
      if (
        curBox &&
        rawBox &&
        typeof entry.rawStroke.clone === 'function' &&
        typeof entry.rawStroke.applyTransformation === 'function' &&
        jd.Mat33 &&
        jd.Vec2
      ) {
        const dx = (curBox.x + curBox.w / 2) - (rawBox.x + rawBox.w / 2);
        const dy = (curBox.y + curBox.h / 2) - (rawBox.y + rawBox.h / 2);
        if (Math.hypot(dx, dy) > 1) {
          strokeToRestore = entry.rawStroke.clone();
          strokeToRestore.applyTransformation(jd.Mat33.translation(jd.Vec2.of(dx, dy)));
        }
      }
      const cmd = jd.uniteCommands([
        new jd.Erase([entry.element]),
        jd.EditorImage.addComponent(strokeToRestore, true),
      ]);
      if (typeof dispatchParametricRebuild === 'function') dispatchParametricRebuild(editor, cmd);
      else editor.dispatch(cmd);
      state.shapeAnchorMap.delete(entry.element.getId());
      if (state.paramCard?.entry === entry && typeof closeShapeParamCard === 'function') {
        closeShapeParamCard();
      }
      hideSnapPill();
      showToast('已还原手绘笔迹', 'info', 1600);
      return;
    }

    let nextShape = engine.cloneShape(entry.shapeScreen);
    if (action === 'alt') {
      const alts = Array.isArray(entry.shapeScreen?.alternatives) ? entry.shapeScreen.alternatives : [];
      const curKind = entry.shapeScreen?.kind || '';
      const altTarget = alts.find((a) => {
        if (!a || !a.kind || a.kind === curKind) return false;
        if ((curKind === 'line' && a.kind === 'arrow') || (curKind === 'arrow' && a.kind === 'line')) return false;
        return true;
      });
      if (!altTarget) {
        hideSnapPill();
        return;
      }
      const swapped = engine.cloneShape(altTarget);
      swapped.dashed = Boolean(entry.shapeScreen?.dashed);
      const prevClone = engine.cloneShape(entry.shapeScreen);
      prevClone.alternatives = [];
      swapped.alternatives = [prevClone];
      nextShape = engine.recomputeAnchors(swapped);
    } else if (action === 'dashed') {
      nextShape.dashed = !nextShape.dashed;
      if (nextShape.dashed) nextShape.dashedBackHalf = false;
    } else if (action === 'arrow') {
      if (nextShape.kind === 'line') {
        const vpScale = Math.max(0.05, editor.viewport?.getScaleFactor ? editor.viewport.getScaleFactor() : 1);
        nextShape.kind = 'arrow';
        nextShape.label = '向量';
        nextShape.headSize = Math.max(11 / vpScale, Math.min(26 / vpScale, engine.dist(nextShape.start, nextShape.end) * 0.22));
      } else if (nextShape.kind === 'arrow') {
        nextShape.kind = 'line';
        nextShape.label = '直线';
      }
    } else if (action === 'back-dash') {
      nextShape.dashedBackHalf = !nextShape.dashedBackHalf;
      if (nextShape.dashedBackHalf) nextShape.dashed = false;
    } else if (action === 'focus-directrix') {
      if (nextShape.kind === 'parabola') {
        nextShape.showFocusDirectrix = !nextShape.showFocusDirectrix;
      } else if (nextShape.kind === 'hyperbola') {
        nextShape.showFoci = !nextShape.showFoci;
      }
    } else if (action === 'asymptotes' && nextShape.kind === 'hyperbola') {
      nextShape.showAsymptotes = !nextShape.showAsymptotes;
    } else if (action === 'solid-axis') {
      nextShape.showAxis = !nextShape.showAxis;
    } else if (action === 'unbind' && typeof engine.unbindInscribedPolygon === 'function') {
      const unbound = engine.unbindInscribedPolygon(entry.shapeScreen);
      if (!unbound) {
        hideSnapPill();
        return;
      }
      nextShape = unbound;
    } else if (action === 'rebind' && typeof engine.rebindPolygonToCircle === 'function') {
      const targetCircle = findNearestLiveCircleForShape(entry.shapeScreen);
      const rebound = targetCircle ? engine.rebindPolygonToCircle(entry.shapeScreen, targetCircle) : null;
      if (!rebound) {
        hideSnapPill();
        showToast('未能找到可吸附的目标圆或顶点重合', 'info', 1800);
        return;
      }
      nextShape = rebound;
    }

    const subpaths = engine.buildShapeSubpaths(nextShape, {
      dashLen: entry.dashLen || 12,
      gapLen: entry.gapLen || 8,
    });
    const rebuilt = engine.buildJsDrawStrokeFromSubpaths(jd, entry.viewportSnapshot || editor.viewport, subpaths, {
      color: entry.color,
      widthCanvas: entry.widthCanvas,
      isScreenSpace: false,
    });
    if (!rebuilt) {
      hideSnapPill();
      return;
    }
    if (typeof attachParametricMetadata === 'function') {
      attachParametricMetadata(rebuilt, nextShape);
    }

    const cmd = jd.uniteCommands([
      new jd.Erase([entry.element]),
      jd.EditorImage.addComponent(rebuilt, true),
    ]);
    if (typeof dispatchParametricRebuild === 'function') dispatchParametricRebuild(editor, cmd);
    else editor.dispatch(cmd);
    const oldId = entry.element.getId();
    const oldAnchors = state.shapeAnchorMap.get(oldId);
    state.shapeAnchorMap.delete(oldId);
    const nextAnchors = Array.isArray(nextShape.anchors) && nextShape.anchors.length ? nextShape.anchors : oldAnchors;
    if (nextAnchors) state.shapeAnchorMap.set(rebuilt.getId(), nextAnchors);

    // 保留旧 element 的历史快照，确保 Ctrl+Z / Ctrl+Y 后右键微调依然精准匹配当前版本
    const nextEntry = {
      ...entry,
      element: rebuilt,
      shapeScreen: nextShape,
      lastBBox: snapshotElementBBox(rebuilt),
      createdAt: Date.now(),
    };
    state.snappedShapeMap.set(rebuilt.getId(), nextEntry);
    if (state.activeParamShapeEntry === entry) state.activeParamShapeEntry = nextEntry;
    if (state.paramCard?.entry === entry) {
      state.paramCard.entry = nextEntry;
      state.paramCard.livePreviewShape = null;
      if (state.paramCard.open && typeof syncShapeParamCardUI === 'function') syncShapeParamCardUI();
    }
    hideSnapPill();
    if (nextShape.kind === 'arrow' && typeof schedulePerpendicularAxesCheck === 'function') {
      schedulePerpendicularAxesCheck(nextEntry);
    }
  }

  // ------------------------- 交互式坐标系（鼠标整点 / 拖点连线 / 挪点 / 公式画图引擎） -------------------------

  const AXES_GRAPH_PALETTE = ['#2255cc', '#c93b2b', '#157a5e', '#c57614', '#1c242b'];

  function getMathEngine() {
    return window.WhiteboardMathEngine || window.WhiteboardInkEngine?.MathEngine || null;
  }

  function genAxesObjId(prefix) {
    return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  }

  function nextAxesPointLabel(axes) {
    const used = new Set((Array.isArray(axes?.points) ? axes.points : []).map((p) => String(p?.label || '').trim()));
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
    for (let i = 0; i < alphabet.length; i += 1) {
      const ch = alphabet[i];
      if (!used.has(ch)) return ch;
    }
    for (let n = 1; n <= 99; n += 1) {
      const lbl = `P${n}`;
      if (!used.has(lbl)) return lbl;
    }
    return 'P';
  }

  function nextAxesGraphColor(axes) {
    const graphs = Array.isArray(axes?.graphs) ? axes.graphs : [];
    const lastColor = graphs.length ? graphs[graphs.length - 1]?.color : '';
    const startIdx = graphs.length % AXES_GRAPH_PALETTE.length;
    const cand = AXES_GRAPH_PALETTE[startIdx];
    if (cand && cand !== lastColor) return cand;
    return AXES_GRAPH_PALETTE[(startIdx + 1) % AXES_GRAPH_PALETTE.length];
  }

  function getLiveAxesEntries() {
    const editor = state.editor;
    if (!editor?.image) return [];
    const liveElems = editor.image.getAllElements?.() || [];
    if (!liveElems.length) return [];
    const liveSet = new Set(liveElems);
    const list = [];
    for (const entry of state.snappedShapeMap.values()) {
      if (!entry?.element || !liveSet.has(entry.element)) continue;
      if (entry.shapeScreen?.kind !== 'axes') continue;
      syncSnappedEntryGeometry(entry);
      list.push(entry);
    }
    return list;
  }

  function findAxesContainingScreenPoint(screenPt) {
    const editor = state.editor;
    const jd = window.jsdraw;
    if (!screenPt || !editor?.viewport || !jd?.Vec2) return null;
    const cp = editor.viewport.screenToCanvas(jd.Vec2.of(screenPt.x, screenPt.y));
    const axesList = getLiveAxesEntries();
    let best = null;
    let bestArea = Infinity;
    for (let i = 0; i < axesList.length; i += 1) {
      const entry = axesList[i];
      const sh = entry.shapeScreen;
      if (cp.x >= sh.minX - 6 && cp.x <= sh.maxX + 6 && cp.y >= sh.minY - 6 && cp.y <= sh.maxY + 6) {
        const area = Math.max(1, (sh.maxX - sh.minX) * (sh.maxY - sh.minY));
        if (area < bestArea) {
          bestArea = area;
          best = entry;
        }
      }
    }
    return best;
  }

  function getAxesComputedFeatures(axes) {
    const engine = window.WhiteboardInkEngine;
    const me = getMathEngine();
    if (!axes || axes.kind !== 'axes' || !engine || !me) return [];
    const graphs = Array.isArray(axes.graphs) ? axes.graphs.filter((g) => g && g.visible !== false && g.expr) : [];
    if (!graphs.length) return [];
    const unitPx = engine.getAxesUnitPx(axes);
    const yStep = typeof engine.getAxesYUnitValue === 'function' ? engine.getAxesYUnitValue(axes) : 1;
    const sig = [
      Math.round(axes.minX),
      Math.round(axes.maxX),
      Math.round(axes.minY),
      Math.round(axes.maxY),
      Math.round(axes.origin?.x || 0),
      Math.round(axes.origin?.y || 0),
      Math.round(unitPx * 10),
      axes.scaleMode || 'numeric',
      yStep,
      graphs.map((g) => g.expr).join('|'),
    ].join(';');
    const cached = state.axesFeatureCache?.get(sig);
    if (cached) return cached;

    const bounds = engine.getAxesMathBounds(axes);
    const parsedList = [];
    const out = [];
    const pushUnique = (f) => {
      if (!f || !Number.isFinite(f.gx) || !Number.isFinite(f.gy)) return;
      const dup = out.find((item) => Math.hypot(item.gx - f.gx, item.gy - f.gy) < 0.08);
      if (dup) {
        if (f.kind === 'intersection' && dup.kind !== 'intersection') {
          dup.kind = f.kind;
          dup.label = f.label;
        }
        return;
      }
      out.push(f);
    };

    for (let i = 0; i < graphs.length; i += 1) {
      const parsed = me.parseMathEquation(graphs[i].expr);
      if (!parsed?.ok) continue;
      parsedList.push(parsed);
      const feats = me.findEquationFeatures(parsed, bounds);
      for (let j = 0; j < feats.length; j += 1) pushUnique(feats[j]);
    }
    for (let i = 0; i < parsedList.length; i += 1) {
      for (let j = i + 1; j < parsedList.length; j += 1) {
        const crosses = me.findPairwiseIntersections(parsedList[i], parsedList[j], bounds);
        for (let k = 0; k < crosses.length; k += 1) pushUnique(crosses[k]);
      }
    }

    if (state.axesFeatureCache) {
      if (state.axesFeatureCache.size > 40) state.axesFeatureCache.clear();
      state.axesFeatureCache.set(sig, out);
    }
    return out;
  }

  function rebuildAxesEntry(entry, nextShape, { toastText = '', syncPanel = true } = {}) {
    const editor = state.editor;
    const jd = window.jsdraw;
    const engine = window.WhiteboardInkEngine;
    if (!entry?.element || !nextShape || !editor?.image || !editor?.viewport || !jd || !engine) return null;
    const currentElems = editor.image.getAllElements?.() || [];
    if (!currentElems.includes(entry.element)) return null;

    const shapeReady = engine.recomputeAnchors(nextShape);
    const subpaths = engine.buildShapeSubpaths(shapeReady, {
      dashLen: entry.dashLen || 12,
      gapLen: entry.gapLen || 8,
      mathEngine: getMathEngine(),
    });
    const rebuilt = engine.buildJsDrawStrokeFromSubpaths(jd, editor.viewport, subpaths, {
      color: entry.color,
      widthCanvas: entry.widthCanvas,
      isScreenSpace: false,
    });
    if (!rebuilt) return null;
    attachParametricMetadata(rebuilt, shapeReady);

    const cmd = jd.uniteCommands([
      new jd.Erase([entry.element]),
      jd.EditorImage.addComponent(rebuilt, true),
    ]);
    if (typeof dispatchParametricRebuild === 'function') dispatchParametricRebuild(editor, cmd);
    else editor.dispatch(cmd);

    const oldId = entry.element.getId?.();
    if (oldId) {
      state.shapeAnchorMap.delete(oldId);
      state.snappedShapeMap.delete(oldId);
    }
    const newId = rebuilt.getId?.();
    if (newId && Array.isArray(shapeReady.anchors)) {
      state.shapeAnchorMap.set(newId, shapeReady.anchors);
    }

    const nextEntry = {
      ...entry,
      element: rebuilt,
      shapeScreen: shapeReady,
      lastBBox: snapshotElementBBox(rebuilt),
      createdAt: Date.now(),
    };
    if (newId) state.snappedShapeMap.set(newId, nextEntry);
    if (state.activeParamShapeEntry === entry) state.activeParamShapeEntry = nextEntry;
    if (state.lastSnappedEntry === entry) state.lastSnappedEntry = nextEntry;
    if (state.mathPanel?.entry === entry) state.mathPanel.entry = nextEntry;
    if (state.axesSnip?.entry === entry) state.axesSnip.entry = nextEntry;
    if (state.paramCard?.entry === entry) {
      state.paramCard.entry = nextEntry;
      state.paramCard.livePreviewShape = null;
    }

    state.dirty = true;
    scheduleAutoSave();
    if (syncPanel && state.mathPanel?.open && state.mathPanel.entry === nextEntry) {
      syncMathPanelUI();
    }
    if (state.paramCard?.open && typeof syncShapeParamCardUI === 'function') {
      syncShapeParamCardUI();
    }
    if (typeof ensureLaserLoop === 'function') ensureLaserLoop();
    if (toastText) showToast(toastText, 'info', 2200);
    return nextEntry;
  }

  function formatAxesCoordPair(gx, gy, axes) {
    const me = getMathEngine();
    const scaleMode = axes?.scaleMode === 'pi' ? 'pi' : 'numeric';
    const xText = me ? me.formatCoordNumber(gx, scaleMode) : String(Math.round(gx * 100) / 100);
    const yText = me ? me.formatCoordNumber(gy, 'numeric') : String(Math.round(gy * 100) / 100);
    return `(${xText}, ${yText})`;
  }

  function addPointToAxes(entry, gx, gy, { label = '', color = '#157a5e' } = {}) {
    const engine = window.WhiteboardInkEngine;
    if (!entry?.shapeScreen || entry.shapeScreen.kind !== 'axes' || !engine) return null;
    const nextAxes = engine.cloneShape(entry.shapeScreen);
    if (!Array.isArray(nextAxes.points)) nextAxes.points = [];
    const existing = nextAxes.points.find((p) => Math.hypot(p.gx - gx, p.gy - gy) < 1e-3);
    if (existing) {
      showToast(`点 ${existing.label || ''}${formatAxesCoordPair(existing.gx, existing.gy, nextAxes)} 已存在`, 'info', 1400);
      return entry;
    }
    const ptLabel = label || nextAxesPointLabel(nextAxes);
    const pt = {
      id: genAxesObjId('pt'),
      gx: Math.round(gx * 10000) / 10000,
      gy: Math.round(gy * 10000) / 10000,
      label: ptLabel,
      color,
    };
    nextAxes.points.push(pt);
    const updated = rebuildAxesEntry(entry, nextAxes, {
      toastText: `已落点 ${ptLabel}${formatAxesCoordPair(pt.gx, pt.gy, nextAxes)}（拖动此点可连线）`,
    });
    if (updated && state.editor?.viewport && window.jsdraw?.Vec2 && typeof triggerFxRipple === 'function') {
      const cp = engine.axesMathToCanvas(nextAxes, pt.gx, pt.gy);
      const sp = state.editor.viewport.canvasToScreen(window.jsdraw.Vec2.of(cp.x, cp.y));
      triggerFxRipple(sp.x, sp.y, '#157a5e');
    }
    return updated;
  }

  function connectPointsOnAxes(entry, fromPointId, targetSnap, { extendLine = false } = {}) {
    const engine = window.WhiteboardInkEngine;
    const me = getMathEngine();
    if (!entry?.shapeScreen || entry.shapeScreen.kind !== 'axes' || !engine || !targetSnap) return null;
    const nextAxes = engine.cloneShape(entry.shapeScreen);
    if (!Array.isArray(nextAxes.points)) nextAxes.points = [];
    if (!Array.isArray(nextAxes.segments)) nextAxes.segments = [];
    const pA = nextAxes.points.find((p) => p.id === fromPointId);
    if (!pA) return null;

    let pB = null;
    if (targetSnap.kind === 'point' && targetSnap.point?.id) {
      pB = nextAxes.points.find((p) => p.id === targetSnap.point.id) || null;
    }
    if (!pB && Number.isFinite(targetSnap.gx) && Number.isFinite(targetSnap.gy)) {
      pB = nextAxes.points.find((p) => Math.hypot(p.gx - targetSnap.gx, p.gy - targetSnap.gy) < 1e-3) || null;
      if (!pB) {
        pB = {
          id: genAxesObjId('pt'),
          gx: Math.round(targetSnap.gx * 10000) / 10000,
          gy: Math.round(targetSnap.gy * 10000) / 10000,
          label: nextAxesPointLabel(nextAxes),
          color: '#157a5e',
        };
        nextAxes.points.push(pB);
      }
    }
    if (!pB || pB.id === pA.id) return null;

    const existingSeg = nextAxes.segments.find(
      (s) => (s.fromId === pA.id && s.toId === pB.id) || (s.fromId === pB.id && s.toId === pA.id),
    );
    if (existingSeg) {
      existingSeg.extendLine = Boolean(extendLine);
    } else {
      nextAxes.segments.push({
        id: genAxesObjId('seg'),
        fromId: pA.id,
        toId: pB.id,
        extendLine: Boolean(extendLine),
        dashed: false,
        color: '#157a5e',
      });
    }

    const geom = me ? me.describeTwoPointsGeometry(pA, pB) : null;
    const pairName = `${pA.label || 'A'}${pB.label || 'B'}`;
    const kindWord = extendLine ? '直线' : '线段';
    const detail = geom ? ` · ${geom.equation} · 长 ${geom.exactDist}` : '';
    return rebuildAxesEntry(entry, nextAxes, {
      toastText: `已连接${kindWord} ${pairName}${detail}`,
    });
  }

  function movePointOnAxes(entry, pointId, nextGx, nextGy) {
    const engine = window.WhiteboardInkEngine;
    if (!entry?.shapeScreen || entry.shapeScreen.kind !== 'axes' || !engine) return null;
    const nextAxes = engine.cloneShape(entry.shapeScreen);
    const pt = Array.isArray(nextAxes.points) ? nextAxes.points.find((p) => p.id === pointId) : null;
    if (!pt) return null;
    pt.gx = Math.round(nextGx * 10000) / 10000;
    pt.gy = Math.round(nextGy * 10000) / 10000;
    return rebuildAxesEntry(entry, nextAxes, {
      toastText: `已将点 ${pt.label || ''} 移至 ${formatAxesCoordPair(pt.gx, pt.gy, nextAxes)}`,
    });
  }

  function deletePointOnAxes(entry, pointId) {
    const engine = window.WhiteboardInkEngine;
    if (!entry?.shapeScreen || entry.shapeScreen.kind !== 'axes' || !engine) return null;
    const nextAxes = engine.cloneShape(entry.shapeScreen);
    const target = Array.isArray(nextAxes.points) ? nextAxes.points.find((p) => p.id === pointId) : null;
    if (!target) return null;
    nextAxes.points = nextAxes.points.filter((p) => p.id !== pointId);
    nextAxes.segments = (Array.isArray(nextAxes.segments) ? nextAxes.segments : []).filter(
      (s) => s && s.fromId !== pointId && s.toId !== pointId,
    );
    return rebuildAxesEntry(entry, nextAxes, {
      toastText: `已删除点 ${target.label || ''}（Ctrl+Z 可恢复）`,
    });
  }

  function deleteSegmentOnAxes(entry, segmentId) {
    const engine = window.WhiteboardInkEngine;
    if (!entry?.shapeScreen || entry.shapeScreen.kind !== 'axes' || !engine) return null;
    const nextAxes = engine.cloneShape(entry.shapeScreen);
    nextAxes.segments = (Array.isArray(nextAxes.segments) ? nextAxes.segments : []).filter((s) => s && s.id !== segmentId);
    return rebuildAxesEntry(entry, nextAxes, { toastText: '已删除该连线（Ctrl+Z 可恢复）' });
  }

  function toggleSegmentExtendOnAxes(entry, segmentId) {
    const engine = window.WhiteboardInkEngine;
    if (!entry?.shapeScreen || entry.shapeScreen.kind !== 'axes' || !engine) return null;
    const nextAxes = engine.cloneShape(entry.shapeScreen);
    const seg = Array.isArray(nextAxes.segments) ? nextAxes.segments.find((s) => s && s.id === segmentId) : null;
    if (!seg) return null;
    seg.extendLine = !seg.extendLine;
    return rebuildAxesEntry(entry, nextAxes, {
      toastText: seg.extendLine ? '已延展为贯穿坐标系的整条直线' : '已切回两点间线段',
    });
  }

  function upsertGraphOnAxes(entry, { id = null, expr, color = '#2255cc', dashed = false } = {}) {
    const engine = window.WhiteboardInkEngine;
    const me = getMathEngine();
    if (!entry?.shapeScreen || entry.shapeScreen.kind !== 'axes' || !engine || !me) return null;
    const cleaned = String(expr || '').trim();
    const parsed = me.parseMathEquation(cleaned);
    if (!parsed?.ok) {
      showToast(parsed?.error || '无法解析公式，请检查写法', 'error', 2400);
      return null;
    }
    const nextAxes = engine.cloneShape(entry.shapeScreen);
    if (!Array.isArray(nextAxes.graphs)) nextAxes.graphs = [];
    const existing = id ? nextAxes.graphs.find((g) => g.id === id) : null;
    if (existing) {
      existing.expr = cleaned;
      existing.color = color;
      existing.dashed = Boolean(dashed);
      existing.visible = true;
    } else {
      nextAxes.graphs.push({
        id: genAxesObjId('fn'),
        expr: cleaned,
        color,
        dashed: Boolean(dashed),
        visible: true,
      });
    }
    return rebuildAxesEntry(entry, nextAxes, {
      toastText: existing ? `已更新图像：${cleaned}` : `已画出图像：${cleaned}（Ctrl+Z 可撤销）`,
    });
  }

  function isAxesMouseInteractionAllowed(evt) {
    if (evt && evt.pointerType === 'pen') return false;
    if (state.inputMode === 'pen') return false;
    if (state.isStrokeActive || state.paramHandleDrag?.active || state.shapeDrag?.active || state.imageDrag?.active || state.cardFigDrag?.active || state.cardResizeDrag?.active || state.spaceDrag?.active) {
      return false;
    }
    if (state.axesSnip?.armed || state.axesSnip?.dragging) return false;
    if (['eraser', 'select', 'pan', 'laser', 'space', 'text', 'geo'].includes(state.activeTool)) return false;
    if (String(state.activeTool || '').startsWith('pen-')) {
      const idx = Number(state.activeTool.slice(4));
      const cfg = state.penConfigs[idx];
      if (cfg && cfg.shape && cfg.shape !== 'freehand') return false;
    }
    return true;
  }

  function hitTestAxesInteractive(screenPt, { allowGrid = true, allowFeature = true, allowSegment = true, excludePointId = null, preferEntry = null } = {}) {
    const editor = state.editor;
    const jd = window.jsdraw;
    const engine = window.WhiteboardInkEngine;
    const me = getMathEngine();
    if (!screenPt || !editor?.viewport || !jd?.Vec2 || !engine) return null;

    const vp = editor.viewport;
    const scale = Math.max(0.05, vp.getScaleFactor ? vp.getScaleFactor() : 1);
    const canvasPt = vp.screenToCanvas(jd.Vec2.of(screenPt.x, screenPt.y));
    const candidates = preferEntry ? [preferEntry] : getLiveAxesEntries();
    if (!candidates.length) return null;

    let bestPoint = null;
    let bestFeature = null;
    let bestGrid = null;
    let bestSegment = null;

    for (let ai = 0; ai < candidates.length; ai += 1) {
      const entry = candidates[ai];
      const sh = entry?.shapeScreen;
      if (!sh || sh.kind !== 'axes' || !sh.origin) continue;
      const padC = 18 / scale;
      if (
        canvasPt.x < sh.minX - padC
        || canvasPt.x > sh.maxX + padC
        || canvasPt.y < sh.minY - padC
        || canvasPt.y > sh.maxY + padC
      ) {
        continue;
      }

      const unitPx = engine.getAxesUnitPx(sh);
      const unitScreen = unitPx * scale;
      const head = Math.max(9, Math.min(16, Math.min(sh.maxX - sh.minX, sh.maxY - sh.minY) * 0.08));

      // 1. 已落下的点（最高优先）
      const pts = Array.isArray(sh.points) ? sh.points : [];
      for (let pi = 0; pi < pts.length; pi += 1) {
        const pt = pts[pi];
        if (!pt || pt.id === excludePointId) continue;
        const cp = engine.axesMathToCanvas(sh, pt.gx, pt.gy);
        const dScreen = Math.hypot(cp.x - canvasPt.x, cp.y - canvasPt.y) * scale;
        if (dScreen <= 13.5 && (!bestPoint || dScreen < bestPoint.screenDist)) {
          bestPoint = { kind: 'point', entry, point: pt, gx: pt.gx, gy: pt.gy, canvasPt: cp, screenDist: dScreen };
        }
      }

      // 2. 函数交点 / 零点 / 截距 / 极值点
      if (allowFeature && !bestPoint) {
        const feats = getAxesComputedFeatures(sh);
        for (let fi = 0; fi < feats.length; fi += 1) {
          const f = feats[fi];
          const cp = engine.axesMathToCanvas(sh, f.gx, f.gy);
          const dScreen = Math.hypot(cp.x - canvasPt.x, cp.y - canvasPt.y) * scale;
          const bonus = f.kind === 'intersection' ? 2.5 : 0;
          if (dScreen <= 12.5 && (!bestFeature || (dScreen - bonus) < (bestFeature.screenDist - (bestFeature.feature.kind === 'intersection' ? 2.5 : 0)))) {
            bestFeature = { kind: 'feature', entry, feature: f, gx: f.gx, gy: f.gy, label: f.label, canvasPt: cp, screenDist: dScreen };
          }
        }
      }

      // 3. 整点格点（鼠标悬停主动提示落点）
      if (allowGrid && !bestPoint && !bestFeature && unitScreen >= 12) {
        const mathPt = engine.axesCanvasToMath(sh, canvasPt.x, canvasPt.y);
        const xUnit = engine.getAxesXUnitValue(sh);
        const yUnit = typeof engine.getAxesYUnitValue === 'function' ? engine.getAxesYUnitValue(sh) : 1;
        const ix = Math.round(mathPt.gx / xUnit);
        const iy = Math.round(mathPt.gy / yUnit);
        const gx = ix * xUnit;
        const gy = iy * yUnit;
        const gCanvas = engine.axesMathToCanvas(sh, gx, gy);
        const inSafeInner = gCanvas.x >= sh.minX + 5
          && gCanvas.x <= sh.maxX - head * 1.15
          && gCanvas.y >= sh.minY + head * 1.15
          && gCanvas.y <= sh.maxY - 5;
        if (inSafeInner) {
          const dScreen = Math.hypot(gCanvas.x - canvasPt.x, gCanvas.y - canvasPt.y) * scale;
          const hitR = Math.min(13.5, Math.max(7.5, unitScreen * 0.34));
          if (dScreen <= hitR && (!bestGrid || dScreen < bestGrid.screenDist)) {
            bestGrid = { kind: 'grid', entry, ix, iy, gx, gy, canvasPt: gCanvas, screenDist: dScreen };
          }
        }
      }

      // 4. 点间连线（悬停展示斜率、精确根式距离与直线方程）
      if (allowSegment && !bestPoint && !bestFeature && !bestGrid && Array.isArray(sh.segments) && sh.segments.length) {
        const ptMap = new Map(pts.map((p) => [p.id, p]));
        for (let si = 0; si < sh.segments.length; si += 1) {
          const seg = sh.segments[si];
          if (!seg || typeof seg !== 'object' || Array.isArray(seg)) continue;
          const pA = ptMap.get(seg.fromId);
          const pB = ptMap.get(seg.toId);
          if (!pA || !pB) continue;
          const cA = engine.axesMathToCanvas(sh, pA.gx, pA.gy);
          const cB = engine.axesMathToCanvas(sh, pB.gx, pB.gy);
          const pair = seg.extendLine
            ? (engine.clipInfiniteLineToBox(cA, cB, sh.minX + 4, sh.minY + head, sh.maxX - head, sh.maxY - 4) || [cA, cB])
            : [cA, cB];
          const dScreen = pointToCanvasSegmentDist(canvasPt.x, canvasPt.y, pair[0].x, pair[0].y, pair[1].x, pair[1].y) * scale;
          if (dScreen <= 9.5 && (!bestSegment || dScreen < bestSegment.screenDist)) {
            bestSegment = {
              kind: 'segment',
              entry,
              segment: seg,
              pA,
              pB,
              geom: me ? me.describeTwoPointsGeometry(pA, pB) : null,
              canvasPt: { x: (cA.x + cB.x) / 2, y: (cA.y + cB.y) / 2 },
              screenDist: dScreen,
            };
          }
        }
      }
    }

    return bestPoint || bestFeature || bestGrid || bestSegment || null;
  }

  function beginAxesInteraction(evt, hit, mode, { fromRight = false } = {}) {
    if (!hit?.entry) return;
    const inter = state.axesInteraction;
    inter.active = true;
    inter.mode = mode;
    inter.entry = hit.entry;
    inter.pointerId = evt.pointerId;
    inter.startClientX = evt.clientX;
    inter.startClientY = evt.clientY;
    inter.startPointId = hit.point?.id || null;
    inter.startGx = hit.gx;
    inter.startGy = hit.gy;
    inter.curCanvas = hit.canvasPt ? { ...hit.canvasPt } : null;
    inter.targetSnap = null;
    inter.moved = false;
    inter.fromRight = Boolean(fromRight);
    state.axesHover = null;
    if (mode === 'connect' || mode === 'move-point') {
      els.canvasStage?.classList.add('is-axes-connect-drag');
    }
    if (typeof ensureLaserLoop === 'function') ensureLaserLoop();
  }

  function updateAxesInteraction(evt) {
    const inter = state.axesInteraction;
    const editor = state.editor;
    const jd = window.jsdraw;
    const engine = window.WhiteboardInkEngine;
    if (!inter?.active || !editor?.viewport || !jd?.Vec2 || !engine) return;

    const movedDist = Math.hypot(evt.clientX - inter.startClientX, evt.clientY - inter.startClientY);
    if (!inter.moved && movedDist >= 5) {
      inter.moved = true;
      if (inter.fromRight) {
        state.suppressContextMenuUntil = Date.now() + 700;
      }
      hideSnapPill();
    }

    const sp = getCanvasHitPointFromClient(evt.clientX, evt.clientY);
    if (!sp) return;
    const cp = editor.viewport.screenToCanvas(jd.Vec2.of(sp.x, sp.y));
    inter.curCanvas = { x: cp.x, y: cp.y };

    const sh = inter.entry?.shapeScreen;
    if (!sh || sh.kind !== 'axes') return;

    if (inter.mode === 'connect') {
      const snapHit = hitTestAxesInteractive(sp, {
        allowGrid: true,
        allowFeature: true,
        allowSegment: false,
        excludePointId: inter.startPointId,
        preferEntry: inter.entry,
      });
      inter.targetSnap = snapHit || null;
    } else if (inter.mode === 'move-point') {
      if (evt.ctrlKey || evt.metaKey) {
        // 按住 Ctrl 允许在坐标网格间自由放置小数坐标
        const mathPt = engine.axesCanvasToMath(sh, cp.x, cp.y);
        const rx = Math.round(mathPt.gx * 10) / 10;
        const ry = Math.round(mathPt.gy * 10) / 10;
        inter.targetSnap = {
          kind: 'free',
          entry: inter.entry,
          gx: rx,
          gy: ry,
          canvasPt: engine.axesMathToCanvas(sh, rx, ry),
        };
      } else {
        const snapHit = hitTestAxesInteractive(sp, {
          allowGrid: true,
          allowFeature: true,
          allowSegment: false,
          excludePointId: inter.startPointId,
          preferEntry: inter.entry,
        });
        if (snapHit && snapHit.kind !== 'point') {
          inter.targetSnap = snapHit;
        } else {
          // 即使鼠标离整点稍远，拖动挪点时也温和吸附到最近整点
          const mathPt = engine.axesCanvasToMath(sh, cp.x, cp.y);
          const xUnit = engine.getAxesXUnitValue(sh);
          const yUnit = typeof engine.getAxesYUnitValue === 'function' ? engine.getAxesYUnitValue(sh) : 1;
          const gx = Math.round(mathPt.gx / xUnit) * xUnit;
          const gy = Math.round(mathPt.gy / yUnit) * yUnit;
          inter.targetSnap = {
            kind: 'grid',
            entry: inter.entry,
            gx,
            gy,
            canvasPt: engine.axesMathToCanvas(sh, gx, gy),
          };
        }
      }
    }

    if (typeof ensureLaserLoop === 'function') ensureLaserLoop();
  }

  function cancelAxesInteraction() {
    const inter = state.axesInteraction;
    if (!inter?.active) return;
    inter.active = false;
    inter.mode = null;
    inter.entry = null;
    inter.pointerId = null;
    inter.startPointId = null;
    inter.curCanvas = null;
    inter.targetSnap = null;
    inter.moved = false;
    inter.fromRight = false;
    els.canvasStage?.classList.remove('is-axes-connect-drag');
    if (typeof ensureLaserLoop === 'function') ensureLaserLoop();
  }

  function finishAxesInteraction(evt) {
    const inter = state.axesInteraction;
    if (!inter?.active) return;
    const snap = { ...inter };
    cancelAxesInteraction();

    if (snap.mode === 'click-point') {
      const movedDist = evt ? Math.hypot(evt.clientX - snap.startClientX, evt.clientY - snap.startClientY) : 0;
      if (movedDist <= 10) {
        addPointToAxes(snap.entry, snap.startGx, snap.startGy);
      }
      return;
    }

    if (snap.mode === 'connect') {
      if (snap.moved && snap.targetSnap) {
        const extendLine = Boolean(evt?.shiftKey || state.keyHold?.shift);
        connectPointsOnAxes(snap.entry, snap.startPointId, snap.targetSnap, { extendLine });
      }
      return;
    }

    if (snap.mode === 'move-point') {
      if (snap.moved && snap.targetSnap && Number.isFinite(snap.targetSnap.gx) && Number.isFinite(snap.targetSnap.gy)) {
        if (snap.fromRight) {
          state.suppressContextMenuUntil = Date.now() + 700;
        }
        movePointOnAxes(snap.entry, snap.startPointId, snap.targetSnap.gx, snap.targetSnap.gy);
      }
    }
  }

  // ------------------------- 框选白板公式识图 -------------------------

  function startAxesFormulaSnip(entry) {
    if (!entry?.shapeScreen || entry.shapeScreen.kind !== 'axes') return;
    cancelAxesInteraction();
    hideSnapPill();
    closeToolPopover();
    state.axesSnip = {
      armed: true,
      dragging: false,
      entry,
      pointerId: null,
      startStage: null,
      curStage: null,
      startCanvas: null,
      curCanvas: null,
    };
    if (els.snipBanner) els.snipBanner.hidden = false;
    els.canvasStage?.classList.add('is-axes-snip-mode');
    if (typeof ensureLaserLoop === 'function') ensureLaserLoop();
  }

  function cancelAxesFormulaSnip() {
    if (!state.axesSnip?.armed && !state.axesSnip?.dragging) return;
    state.axesSnip.armed = false;
    state.axesSnip.dragging = false;
    state.axesSnip.pointerId = null;
    state.axesSnip.startStage = null;
    state.axesSnip.curStage = null;
    state.axesSnip.startCanvas = null;
    state.axesSnip.curCanvas = null;
    if (els.snipBanner) els.snipBanner.hidden = true;
    els.canvasStage?.classList.remove('is-axes-snip-mode');
    if (typeof ensureLaserLoop === 'function') ensureLaserLoop();
  }

  function finishAxesFormulaSnip() {
    const snip = state.axesSnip;
    const editor = state.editor;
    if (!snip?.dragging || !snip.startCanvas || !snip.curCanvas || !editor?.image) {
      cancelAxesFormulaSnip();
      return;
    }
    const targetEntry = snip.entry;
    const rx1 = Math.min(snip.startCanvas.x, snip.curCanvas.x);
    const ry1 = Math.min(snip.startCanvas.y, snip.curCanvas.y);
    const rx2 = Math.max(snip.startCanvas.x, snip.curCanvas.x);
    const ry2 = Math.max(snip.startCanvas.y, snip.curCanvas.y);
    cancelAxesFormulaSnip();

    if (rx2 - rx1 < 10 || ry2 - ry1 < 10) {
      showToast('框选区域过小，请拖动框住完整公式', 'info', 2000);
      return;
    }

    const allElems = editor.image.getAllElements?.() || [];
    const hits = allElems.filter((el) => {
      if (!el || el === targetEntry?.element) return false;
      if (typeof el.isBackground === 'function' && el.isBackground()) return false;
      if (isQuestionCardComponent(el) || el === state.questionCardElement) return false;
      const b = el.getBBox?.();
      if (!b || !Number.isFinite(b.x)) return false;
      return !(b.x + b.w < rx1 || b.x > rx2 || b.y + b.h < ry1 || b.y > ry2);
    });
    if (!hits.length) {
      showToast('选区内未找到手写笔迹，请框住白板上的手写公式', 'info', 2200);
      return;
    }
    const rendered = renderElementsToPngDataUrl(hits, { pad: 24, dpr: 2, maxDim: 1200 });
    if (!rendered?.dataUrl) {
      showToast('截取笔迹失败，请重试或在浮窗中手写', 'error', 2200);
      return;
    }
    openMathPanel(targetEntry, { tab: 'ink' });
    void recognizeFormulaImage(rendered.dataUrl, { source: 'snip' });
  }

  // ------------------------- 坐标系 · 数学公式浮窗控制器 -------------------------

  function renderLatexIntoElement(el, rawExpr) {
    if (!el) return;
    const me = getMathEngine();
    const cleaned = String(rawExpr || '').trim();
    if (!cleaned) {
      el.textContent = '输入或识别后将在此显示公式与坐标系实时预览';
      el.classList.add('is-empty');
      return;
    }
    el.classList.remove('is-empty');
    const latex = me && typeof me.expressionToLatex === 'function' ? me.expressionToLatex(cleaned) : cleaned;
    if (window.katex && typeof window.katex.render === 'function') {
      try {
        window.katex.render(latex, el, { throwOnError: false, strict: false, displayMode: false });
        return;
      } catch (_) {
        /* fallback to textContent */
      }
    }
    el.textContent = cleaned;
  }

  function setMathRecStatus(text, tone = '') {
    if (!els.mathRecStatus) return;
    els.mathRecStatus.textContent = String(text || '');
    els.mathRecStatus.className = `wb-math-status${tone === 'error' ? ' is-error' : tone === 'ok' ? ' is-ok' : ''}`;
  }

  function redrawMathInkCanvas() {
    const canvas = els.mathInkCanvas;
    if (!canvas) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const rectW = Math.max(260, canvas.clientWidth || 316);
    const rectH = Math.max(110, canvas.clientHeight || 128);
    if (canvas.width !== Math.round(rectW * dpr) || canvas.height !== Math.round(rectH * dpr)) {
      canvas.width = Math.round(rectW * dpr);
      canvas.height = Math.round(rectH * dpr);
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, rectW, rectH);
    ctx.strokeStyle = '#1c242b';
    ctx.lineWidth = 2.6;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    const allStrokes = state.mathPanel.activeInkStroke
      ? state.mathPanel.inkStrokes.concat([state.mathPanel.activeInkStroke])
      : state.mathPanel.inkStrokes;
    for (let s = 0; s < allStrokes.length; s += 1) {
      const pts = allStrokes[s];
      if (!Array.isArray(pts) || !pts.length) continue;
      if (pts.length === 1) {
        ctx.fillStyle = '#1c242b';
        ctx.beginPath();
        ctx.arc(pts[0].x, pts[0].y, 1.6, 0, Math.PI * 2);
        ctx.fill();
        continue;
      }
      ctx.beginPath();
      ctx.moveTo(pts[0].x, pts[0].y);
      for (let i = 1; i < pts.length - 1; i += 1) {
        const mx = (pts[i].x + pts[i + 1].x) * 0.5;
        const my = (pts[i].y + pts[i + 1].y) * 0.5;
        ctx.quadraticCurveTo(pts[i].x, pts[i].y, mx, my);
      }
      const last = pts[pts.length - 1];
      ctx.lineTo(last.x, last.y);
      ctx.stroke();
    }
    ctx.restore();

    const hasInk = allStrokes.length > 0;
    if (els.mathInkPlaceholder) els.mathInkPlaceholder.classList.toggle('is-hidden', hasInk);
    if (els.mathInkUndoBtn) els.mathInkUndoBtn.disabled = state.mathPanel.inkStrokes.length === 0;
    if (els.mathInkClearBtn) els.mathInkClearBtn.disabled = state.mathPanel.inkStrokes.length === 0;
  }

  function exportMathInkCanvasDataUrl() {
    const strokes = state.mathPanel.inkStrokes;
    if (!Array.isArray(strokes) || !strokes.length) return '';
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    strokes.forEach((pts) => pts.forEach((p) => {
      if (p.x < minX) minX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.x > maxX) maxX = p.x;
      if (p.y > maxY) maxY = p.y;
    }));
    const pad = 22;
    const w = Math.max(120, Math.ceil(maxX - minX + pad * 2));
    const h = Math.max(72, Math.ceil(maxY - minY + pad * 2));
    const out = document.createElement('canvas');
    out.width = w * 2;
    out.height = h * 2;
    const ctx = out.getContext('2d');
    if (!ctx) return '';
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, out.width, out.height);
    ctx.scale(2, 2);
    ctx.translate(-minX + pad, -minY + pad);
    ctx.strokeStyle = '#111827';
    ctx.lineWidth = 3;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    strokes.forEach((pts) => {
      if (pts.length === 1) {
        ctx.fillStyle = '#111827';
        ctx.beginPath();
        ctx.arc(pts[0].x, pts[0].y, 1.8, 0, Math.PI * 2);
        ctx.fill();
        return;
      }
      ctx.beginPath();
      ctx.moveTo(pts[0].x, pts[0].y);
      for (let i = 1; i < pts.length - 1; i += 1) {
        ctx.quadraticCurveTo(pts[i].x, pts[i].y, (pts[i].x + pts[i + 1].x) * 0.5, (pts[i].y + pts[i + 1].y) * 0.5);
      }
      ctx.lineTo(pts[pts.length - 1].x, pts[pts.length - 1].y);
      ctx.stroke();
    });
    return out.toDataURL('image/png');
  }

  function cleanRecognizedFormulaText(raw) {
    let s = String(raw || '').trim();
    // 剥离模型偶发的代码块或首行说明
    s = s.replace(/^```(?:latex|tex|math|text)?\s*/i, '').replace(/```$/i, '').trim();
    const lines = s.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    if (lines.length > 1) {
      const mathLine = lines.find((l) => /[=xy^\\]|sin|cos|tan|sqrt|frac/i.test(l));
      s = mathLine || lines[0];
    }
    s = s.replace(/^\$\$|\$\$$/g, '').replace(/^\$|\$$/g, '').trim();
    return s;
  }

  async function recognizeFormulaImage(dataUrl, { source = 'ink' } = {}) {
    if (!dataUrl) {
      setMathRecStatus('请先在画板中写下公式，再点击识别', 'error');
      return;
    }
    if (state.mathPanel.recognizing) return;
    state.mathPanel.recognizing = true;
    if (els.mathRecognizeBtn) {
      els.mathRecognizeBtn.disabled = true;
      els.mathRecognizeBtn.textContent = '识别中…';
    }
    setMathRecStatus(source === 'snip' ? '正在识别框选公式…' : '正在识别手写公式…');

    const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), 45000) : null;
    try {
      const data = await apiJson('/api/whiteboards/recognize-formula', {
        method: 'POST',
        body: JSON.stringify({
          image_data_url: dataUrl,
        }),
        signal: ctrl?.signal,
      });
      const formula = cleanRecognizedFormulaText(data.formula || data.reply || data.text || '');
      if (!formula) {
        setMathRecStatus('未识别到清晰数学公式，请重写或直接在下方键盘输入', 'error');
        return;
      }
      if (els.mathExprInput) {
        els.mathExprInput.value = formula;
        els.mathExprInput.focus();
      }
      updateMathPanelLivePreview();
      if (state.mathPanel.previewParsed?.ok) {
        setMathRecStatus('识别成功！已在坐标系显示虚线预览，点击「画入坐标系」确认', 'ok');
      } else {
        setMathRecStatus('已填入识别结果，请微调公式写法后点击「画入坐标系」', 'error');
      }
    } catch (err) {
      const isTimeout = err?.name === 'AbortError';
      const msg = isTimeout
        ? '识别超时，可直接用下方键盘输入公式（离线可用）'
        : (err?.message || '公式识别失败，请检查「偏好设置 → API 配置」或直接在下方键盘输入公式');
      setMathRecStatus(msg, 'error');
    } finally {
      if (timer) clearTimeout(timer);
      state.mathPanel.recognizing = false;
      if (els.mathRecognizeBtn) {
        els.mathRecognizeBtn.disabled = false;
        els.mathRecognizeBtn.textContent = '识别公式';
      }
    }
  }

  function updateMathPanelLivePreview() {
    const me = getMathEngine();
    const raw = els.mathExprInput ? els.mathExprInput.value.trim() : '';
    renderLatexIntoElement(els.mathKatexPreview, raw);
    if (!raw) {
      state.mathPanel.previewParsed = null;
      if (els.mathParseHint) {
        els.mathParseHint.textContent = '';
        els.mathParseHint.className = 'wb-math-parse-hint';
      }
      if (els.mathPlotBtn) els.mathPlotBtn.disabled = true;
      if (typeof ensureLaserLoop === 'function') ensureLaserLoop();
      return;
    }
    const parsed = me ? me.parseMathEquation(raw) : null;
    state.mathPanel.previewParsed = parsed && parsed.ok ? parsed : null;
    if (els.mathParseHint) {
      if (parsed?.ok) {
        const modeName = parsed.mode === 'explicit_y'
          ? '显式函数 y = f(x)'
          : (parsed.mode === 'explicit_x' ? '反显式函数 x = g(y)' : '隐式方程 F(x, y) = 0');
        els.mathParseHint.textContent = `✓ ${modeName} · 坐标系实时预览中`;
        els.mathParseHint.className = 'wb-math-parse-hint is-ok';
      } else {
        els.mathParseHint.textContent = parsed?.error || '公式尚未完整';
        els.mathParseHint.className = 'wb-math-parse-hint is-error';
      }
    }
    if (els.mathPlotBtn) els.mathPlotBtn.disabled = !(parsed && parsed.ok);
    if (typeof ensureLaserLoop === 'function') ensureLaserLoop();
  }

  function setMathPanelTab(tab) {
    const next = tab === 'type' ? 'type' : 'ink';
    state.mathPanel.tab = next;
    if (els.mathInkPane) els.mathInkPane.hidden = next !== 'ink';
    if (els.mathPanel) {
      els.mathPanel.querySelectorAll('[data-math-tab]').forEach((btn) => {
        const active = btn.dataset.mathTab === next;
        btn.classList.toggle('is-active', active);
        btn.setAttribute('aria-selected', active ? 'true' : 'false');
      });
    }
    if (next === 'ink') {
      requestAnimationFrame(() => redrawMathInkCanvas());
    } else if (els.mathExprInput) {
      els.mathExprInput.focus();
    }
  }

  function syncMathPanelUI() {
    const mp = state.mathPanel;
    const axes = mp.entry?.shapeScreen;
    if (!els.mathPanel || !axes || axes.kind !== 'axes') return;

    if (els.mathScaleBadge) {
      const yStep = typeof window.WhiteboardInkEngine?.getAxesYUnitValue === 'function'
        ? window.WhiteboardInkEngine.getAxesYUnitValue(axes)
        : 1;
      els.mathScaleBadge.textContent = axes.scaleMode === 'pi' ? '1格 = π/2' : `1格 = ${yStep}`;
    }
    if (els.mathPlotBtn) {
      els.mathPlotBtn.textContent = mp.editingGraphId ? '更新曲线' : '画入坐标系';
    }
    if (els.mathDashedBtn) {
      els.mathDashedBtn.classList.toggle('is-active', Boolean(mp.dashed));
      els.mathDashedBtn.setAttribute('aria-pressed', mp.dashed ? 'true' : 'false');
    }
    if (els.mathColors) {
      els.mathColors.querySelectorAll('[data-math-color]').forEach((dot) => {
        dot.classList.toggle('is-active', String(dot.dataset.mathColor || '').toLowerCase() === String(mp.color || '').toLowerCase());
      });
    }

    const graphs = Array.isArray(axes.graphs) ? axes.graphs : [];
    const points = Array.isArray(axes.points) ? axes.points : [];
    const hasAny = graphs.length > 0 || points.length > 0;
    if (els.mathObjectsBox) els.mathObjectsBox.hidden = !hasAny;

    if (els.mathGraphListWrap && els.mathGraphList) {
      els.mathGraphListWrap.hidden = graphs.length === 0;
      els.mathGraphList.replaceChildren();
      graphs.forEach((g) => {
        const row = document.createElement('div');
        row.className = `wb-math-graph-item${g.visible === false ? ' is-hidden' : ''}${mp.editingGraphId === g.id ? ' is-editing' : ''}`;

        const sw = document.createElement('span');
        sw.className = 'wb-math-graph-swatch';
        sw.style.background = g.color || '#2255cc';
        row.appendChild(sw);

        const exprEl = document.createElement('div');
        exprEl.className = 'wb-math-graph-expr';
        exprEl.title = '点击编辑此函数公式';
        renderLatexIntoElement(exprEl, g.expr);
        exprEl.addEventListener('click', () => {
          mp.editingGraphId = g.id;
          mp.color = g.color || '#2255cc';
          mp.dashed = Boolean(g.dashed);
          if (els.mathExprInput) els.mathExprInput.value = g.expr || '';
          syncMathPanelUI();
          updateMathPanelLivePreview();
        });
        row.appendChild(exprEl);

        const visBtn = document.createElement('button');
        visBtn.type = 'button';
        visBtn.className = 'wb-math-graph-act';
        visBtn.textContent = g.visible === false ? '显示' : '隐藏';
        visBtn.addEventListener('click', () => {
          const nextAxes = window.WhiteboardInkEngine.cloneShape(mp.entry.shapeScreen);
          const item = nextAxes.graphs?.find((x) => x.id === g.id);
          if (item) {
            item.visible = item.visible === false;
            rebuildAxesEntry(mp.entry, nextAxes);
          }
        });
        row.appendChild(visBtn);

        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'wb-math-graph-act is-del';
        delBtn.textContent = '×';
        delBtn.title = '删除曲线';
        delBtn.addEventListener('click', () => {
          if (mp.editingGraphId === g.id) mp.editingGraphId = null;
          const nextAxes = window.WhiteboardInkEngine.cloneShape(mp.entry.shapeScreen);
          nextAxes.graphs = (nextAxes.graphs || []).filter((x) => x.id !== g.id);
          rebuildAxesEntry(mp.entry, nextAxes, { toastText: '已删除曲线（Ctrl+Z 可恢复）' });
        });
        row.appendChild(delBtn);

        els.mathGraphList.appendChild(row);
      });
    }

    if (els.mathPointListWrap && els.mathPointList) {
      els.mathPointListWrap.hidden = points.length === 0;
      els.mathPointList.replaceChildren();
      points.forEach((pt) => {
        const chip = document.createElement('span');
        chip.className = 'wb-math-point-chip';
        const txt = document.createElement('span');
        txt.textContent = `${pt.label || ''}${formatAxesCoordPair(pt.gx, pt.gy, axes)}`;
        chip.appendChild(txt);
        const del = document.createElement('button');
        del.type = 'button';
        del.textContent = '×';
        del.title = `删除点 ${pt.label || ''}`;
        del.addEventListener('click', () => {
          deletePointOnAxes(mp.entry, pt.id);
        });
        chip.appendChild(del);
        els.mathPointList.appendChild(chip);
      });
    }
  }

  function openMathPanel(entry, { tab = 'ink' } = {}) {
    if (!entry?.shapeScreen || entry.shapeScreen.kind !== 'axes' || !els.mathPanel) return;
    closeToolPopover();
    hideSnapPill();
    if (typeof closeShapeParamCard === 'function') closeShapeParamCard();
    state.mathPanel.open = true;
    state.mathPanel.entry = entry;
    state.mathPanel.editingGraphId = null;
    state.mathPanel.color = nextAxesGraphColor(entry.shapeScreen);
    state.mathPanel.dashed = false;
    state.mathPanel.previewParsed = null;
    state.mathPanel.inkStrokes = [];
    state.mathPanel.activeInkStroke = null;
    if (els.mathExprInput) els.mathExprInput.value = '';
    setMathRecStatus('');
    els.mathPanel.hidden = false;
    setMathPanelTab(tab);
    syncMathPanelUI();
    updateMathPanelLivePreview();
    requestAnimationFrame(() => redrawMathInkCanvas());
  }

  function closeMathPanel() {
    if (!state.mathPanel?.open) return;
    state.mathPanel.open = false;
    state.mathPanel.previewParsed = null;
    state.mathPanel.editingGraphId = null;
    state.mathPanel.activeInkStroke = null;
    if (els.mathPanel) els.mathPanel.hidden = true;
    if (typeof ensureLaserLoop === 'function') ensureLaserLoop();
  }

  function commitMathPanelFormula() {
    const mp = state.mathPanel;
    if (!mp.open || !mp.entry || !els.mathExprInput) return;
    const raw = els.mathExprInput.value.trim();
    if (!raw) return;
    const updated = upsertGraphOnAxes(mp.entry, {
      id: mp.editingGraphId,
      expr: raw,
      color: mp.color,
      dashed: mp.dashed,
    });
    if (updated) {
      mp.entry = updated;
      mp.editingGraphId = null;
      mp.color = nextAxesGraphColor(updated.shapeScreen);
      mp.dashed = false;
      mp.inkStrokes = [];
      mp.activeInkStroke = null;
      els.mathExprInput.value = '';
      setMathRecStatus('');
      redrawMathInkCanvas();
      syncMathPanelUI();
      updateMathPanelLivePreview();
    }
  }

  function bindMathPanelEvents() {
    if (!els.mathPanel) return;
    els.mathPanel.addEventListener('pointerdown', (evt) => evt.stopPropagation());
    els.mathPanel.addEventListener('contextmenu', (evt) => evt.stopPropagation());
    els.mathPanel.addEventListener('wheel', (evt) => evt.stopPropagation(), { passive: true });

    if (els.mathCloseBtn) {
      els.mathCloseBtn.addEventListener('click', () => closeMathPanel());
    }
    if (els.mathSnipBtn) {
      els.mathSnipBtn.addEventListener('click', () => {
        const entry = state.mathPanel.entry;
        closeMathPanel();
        if (entry) startAxesFormulaSnip(entry);
      });
    }
    if (els.snipCancelBtn) {
      els.snipCancelBtn.addEventListener('click', () => cancelAxesFormulaSnip());
    }
    if (els.snipBanner) {
      els.snipBanner.addEventListener('pointerdown', (evt) => evt.stopPropagation());
    }

    // 标题栏可拖拽调整浮窗位置，不挡坐标系图像
    const header = els.mathPanel.querySelector('.wb-math-header');
    if (header) {
      let panelDrag = null;
      header.addEventListener('pointerdown', (evt) => {
        if (evt.button !== 0 || evt.target.closest('button')) return;
        evt.preventDefault();
        const stageRect = els.canvasStage?.getBoundingClientRect();
        const panelRect = els.mathPanel.getBoundingClientRect();
        if (!stageRect) return;
        panelDrag = {
          pointerId: evt.pointerId,
          offsetX: evt.clientX - panelRect.left,
          offsetY: evt.clientY - panelRect.top,
          stageRect,
        };
        try { header.setPointerCapture(evt.pointerId); } catch (_) {}
      });
      header.addEventListener('pointermove', (evt) => {
        if (!panelDrag || evt.pointerId !== panelDrag.pointerId) return;
        const sr = panelDrag.stageRect;
        const w = els.mathPanel.offsetWidth || 348;
        const h = els.mathPanel.offsetHeight || 360;
        const left = Math.max(8, Math.min(sr.width - w - 8, evt.clientX - sr.left - panelDrag.offsetX));
        const top = Math.max(56, Math.min(sr.height - Math.min(h, 160) - 8, evt.clientY - sr.top - panelDrag.offsetY));
        els.mathPanel.style.left = `${Math.round(left)}px`;
        els.mathPanel.style.top = `${Math.round(top)}px`;
        els.mathPanel.style.right = 'auto';
      });
      const endPanelDrag = (evt) => {
        if (panelDrag && evt.pointerId === panelDrag.pointerId) panelDrag = null;
      };
      header.addEventListener('pointerup', endPanelDrag);
      header.addEventListener('pointercancel', endPanelDrag);
    }

    els.mathPanel.querySelectorAll('[data-math-tab]').forEach((btn) => {
      btn.addEventListener('click', () => setMathPanelTab(btn.dataset.mathTab));
    });

    // 手写公式画板交互（支持鼠标与数位笔）
    if (els.mathInkCanvas) {
      const inkCanvas = els.mathInkCanvas;
      let inkPointerId = null;
      const getInkPt = (evt) => {
        const r = inkCanvas.getBoundingClientRect();
        return { x: evt.clientX - r.left, y: evt.clientY - r.top };
      };
      inkCanvas.addEventListener('pointerdown', (evt) => {
        if (evt.button !== 0 && evt.pointerType === 'mouse') return;
        evt.preventDefault();
        evt.stopPropagation();
        inkPointerId = evt.pointerId;
        state.mathPanel.activeInkStroke = [getInkPt(evt)];
        try { inkCanvas.setPointerCapture(evt.pointerId); } catch (_) {}
        redrawMathInkCanvas();
      });
      inkCanvas.addEventListener('pointermove', (evt) => {
        if (inkPointerId !== evt.pointerId || !state.mathPanel.activeInkStroke) return;
        evt.preventDefault();
        const pt = getInkPt(evt);
        const arr = state.mathPanel.activeInkStroke;
        const prev = arr[arr.length - 1];
        if (!prev || Math.hypot(pt.x - prev.x, pt.y - prev.y) >= 1.5) {
          arr.push(pt);
          redrawMathInkCanvas();
        }
      });
      const finishInkStroke = (evt) => {
        if (inkPointerId !== evt.pointerId) return;
        inkPointerId = null;
        if (state.mathPanel.activeInkStroke && state.mathPanel.activeInkStroke.length) {
          state.mathPanel.inkStrokes.push(state.mathPanel.activeInkStroke);
        }
        state.mathPanel.activeInkStroke = null;
        redrawMathInkCanvas();
      };
      inkCanvas.addEventListener('pointerup', finishInkStroke);
      inkCanvas.addEventListener('pointercancel', finishInkStroke);
    }

    if (els.mathInkUndoBtn) {
      els.mathInkUndoBtn.addEventListener('click', () => {
        state.mathPanel.inkStrokes.pop();
        redrawMathInkCanvas();
      });
    }
    if (els.mathInkClearBtn) {
      els.mathInkClearBtn.addEventListener('click', () => {
        state.mathPanel.inkStrokes = [];
        state.mathPanel.activeInkStroke = null;
        setMathRecStatus('');
        redrawMathInkCanvas();
      });
    }
    if (els.mathRecognizeBtn) {
      els.mathRecognizeBtn.addEventListener('click', () => {
        const dataUrl = exportMathInkCanvasDataUrl();
        void recognizeFormulaImage(dataUrl, { source: 'ink' });
      });
    }

    if (els.mathKeypad) {
      els.mathKeypad.addEventListener('click', (evt) => {
        const btn = evt.target.closest('button[data-math-insert]');
        if (!btn || !els.mathExprInput) return;
        const ins = btn.dataset.mathInsert || '';
        const back = Number(btn.dataset.cursorBack || 0);
        const input = els.mathExprInput;
        const start = Number.isFinite(input.selectionStart) ? input.selectionStart : input.value.length;
        const end = Number.isFinite(input.selectionEnd) ? input.selectionEnd : input.value.length;
        input.value = input.value.slice(0, start) + ins + input.value.slice(end);
        const caret = Math.max(0, start + ins.length - back);
        input.focus();
        try { input.setSelectionRange(caret, caret); } catch (_) {}
        updateMathPanelLivePreview();
      });
    }

    if (els.mathExprInput) {
      els.mathExprInput.addEventListener('input', () => updateMathPanelLivePreview());
      els.mathExprInput.addEventListener('keydown', (evt) => {
        if (evt.key === 'Enter') {
          evt.preventDefault();
          commitMathPanelFormula();
        } else if (evt.key === 'Escape') {
          evt.preventDefault();
          closeMathPanel();
        }
      });
    }

    if (els.mathColors) {
      els.mathColors.addEventListener('click', (evt) => {
        const dot = evt.target.closest('[data-math-color]');
        if (!dot) return;
        state.mathPanel.color = dot.dataset.mathColor || '#2255cc';
        syncMathPanelUI();
        if (typeof ensureLaserLoop === 'function') ensureLaserLoop();
      });
    }
    if (els.mathDashedBtn) {
      els.mathDashedBtn.addEventListener('click', () => {
        state.mathPanel.dashed = !state.mathPanel.dashed;
        syncMathPanelUI();
        if (typeof ensureLaserLoop === 'function') ensureLaserLoop();
      });
    }
    if (els.mathPlotBtn) {
      els.mathPlotBtn.addEventListener('click', () => commitMathPanelFormula());
    }
    if (els.mathClearGraphsBtn) {
      els.mathClearGraphsBtn.addEventListener('click', () => {
        const mp = state.mathPanel;
        if (!mp.entry) return;
        const nextAxes = window.WhiteboardInkEngine.cloneShape(mp.entry.shapeScreen);
        nextAxes.graphs = [];
        mp.editingGraphId = null;
        rebuildAxesEntry(mp.entry, nextAxes, { toastText: '已清空当前坐标系曲线（Ctrl+Z 可恢复）' });
      });
    }
    if (els.mathClearPointsBtn) {
      els.mathClearPointsBtn.addEventListener('click', () => {
        const mp = state.mathPanel;
        if (!mp.entry) return;
        const nextAxes = window.WhiteboardInkEngine.cloneShape(mp.entry.shapeScreen);
        nextAxes.points = [];
        nextAxes.segments = [];
        rebuildAxesEntry(mp.entry, nextAxes, { toastText: '已清空当前坐标系落点与连线（Ctrl+Z 可恢复）' });
      });
    }
  }

  // ------------------------- 圆锥曲线参数与方程 / 坐标系刻度轻浮卡 -------------------------

  function renderRawLatexIntoElement(el, latex, fallbackText = '') {
    if (!el) return;
    const tex = String(latex || '').trim();
    if (!tex) {
      el.textContent = String(fallbackText || '');
      return;
    }
    if (window.katex && typeof window.katex.render === 'function') {
      try {
        window.katex.render(tex, el, { throwOnError: false, strict: false, displayMode: false });
        return;
      } catch (_) {
        /* fallback to plain text */
      }
    }
    el.textContent = String(fallbackText || tex);
  }

  function commitShapeParamUpdate(entry, nextShape, { toastText = '', syncCard = true } = {}) {
    if (!entry || !nextShape) return null;
    if (nextShape.kind === 'axes') {
      if (entry.shapeScreen && typeof rebuildAxesEntry === 'function') {
        const aSer = window.WhiteboardInkEngine?.serializeParametricShape?.(entry.shapeScreen);
        const bSer = window.WhiteboardInkEngine?.serializeParametricShape?.(nextShape);
        if (aSer && aSer === bSer && !toastText) {
          if (state.paramCard?.entry === entry) { state.paramCard.livePreviewShape = null; ensureLaserLoop?.(); }
          return entry;
        }
      }
      return rebuildAxesEntry(entry, nextShape, { toastText, syncPanel: true });
    }
    const editor = state.editor;
    const jd = window.jsdraw;
    const engine = window.WhiteboardInkEngine;
    if (!entry.element || !editor?.image || !editor?.viewport || !jd || !engine) return null;
    // 同值不重建：不擦除重画、不弹新撤销记录、不触发多余自动保存
    if (entry.shapeScreen && typeof engine.serializeParametricShape === 'function') {
      const prevSer = engine.serializeParametricShape(entry.shapeScreen);
      const nextSer = engine.serializeParametricShape(nextShape);
      if (prevSer && prevSer === nextSer) {
        if (state.paramCard?.entry === entry && state.paramCard.livePreviewShape) {
          state.paramCard.livePreviewShape = null;
          if (typeof ensureLaserLoop === 'function') ensureLaserLoop();
        }
        if (toastText && typeof showToast === 'function') showToast('参数已是当前设置，无需重复修改', 'info', 1800);
        return entry;
      }
    }
    const currentElems = editor.image.getAllElements?.() || [];
    if (!currentElems.includes(entry.element)) return null;

    const shapeReady = engine.recomputeAnchors(nextShape);
    const subpaths = engine.buildShapeSubpaths(shapeReady, {
      dashLen: entry.dashLen || 12,
      gapLen: entry.gapLen || 8,
    });
    const rebuilt = engine.buildJsDrawStrokeFromSubpaths(jd, editor.viewport, subpaths, {
      color: entry.color,
      widthCanvas: entry.widthCanvas,
      isScreenSpace: false,
    });
    if (!rebuilt) return null;
    attachParametricMetadata(rebuilt, shapeReady);

    const cmd = jd.uniteCommands([
      new jd.Erase([entry.element]),
      jd.EditorImage.addComponent(rebuilt, true),
    ]);
    if (typeof dispatchParametricRebuild === 'function') dispatchParametricRebuild(editor, cmd);
    else editor.dispatch(cmd);

    const oldId = entry.element.getId?.();
    if (oldId) {
      state.shapeAnchorMap.delete(oldId);
      state.snappedShapeMap.delete(oldId);
    }
    const newId = rebuilt.getId?.();
    if (newId && Array.isArray(shapeReady.anchors)) {
      state.shapeAnchorMap.set(newId, shapeReady.anchors);
    }

    const nextEntry = {
      ...entry,
      element: rebuilt,
      shapeScreen: shapeReady,
      lastBBox: snapshotElementBBox(rebuilt),
      createdAt: Date.now(),
    };
    if (newId) state.snappedShapeMap.set(newId, nextEntry);
    if (state.activeParamShapeEntry === entry) state.activeParamShapeEntry = nextEntry;
    if (state.lastSnappedEntry === entry) state.lastSnappedEntry = nextEntry;
    if (state.paramCard?.entry === entry) {
      state.paramCard.entry = nextEntry;
      state.paramCard.livePreviewShape = null;
    }

    state.dirty = true;
    scheduleAutoSave();
    if (syncCard && state.paramCard?.open && typeof syncShapeParamCardUI === 'function') {
      syncShapeParamCardUI();
    }
    if (typeof ensureLaserLoop === 'function') ensureLaserLoop();
    if (toastText) showToast(toastText, 'info', 2000);
    return nextEntry;
  }

  function closeShapeParamCard() {
    if (!state.paramCard) return;
    state.paramCard.open = false;
    state.paramCard.livePreviewShape = null;
    if (els.paramCard) els.paramCard.hidden = true;
    if (typeof ensureLaserLoop === 'function') ensureLaserLoop();
  }

  function openShapeParamCard(entry) {
    const kind = entry?.shapeScreen?.kind || '';
    if (!els.paramCard || !entry?.element || !['hyperbola', 'parabola', 'circle', 'ellipse', 'axes'].includes(kind)) {
      return;
    }
    closeToolPopover();
    hideSnapPill();
    if (typeof closeMathPanel === 'function') closeMathPanel();
    syncSnappedEntryGeometry(entry);
    state.paramCard.open = true;
    state.paramCard.entry = entry;
    state.paramCard.livePreviewShape = null;
    state.activeParamShapeEntry = entry;
    els.paramCard.hidden = false;
    syncShapeParamCardUI();
    if (typeof ensureLaserLoop === 'function') ensureLaserLoop();
  }

  function syncShapeParamCardUI({ previewShape = null, previewAxesShape = null } = {}) {
    const pc = state.paramCard;
    const engine = window.WhiteboardInkEngine;
    if (!pc?.open || !pc.entry || !els.paramCard || !els.paramControls || !engine) return;

    const liveElems = state.editor?.image?.getAllElements?.() || [];
    if (!liveElems.includes(pc.entry.element)) {
      closeShapeParamCard();
      return;
    }
    syncSnappedEntryGeometry(pc.entry);
    const entry = pc.entry;
    const shape = previewShape || entry.shapeScreen;
    if (!shape) {
      closeShapeParamCard();
      return;
    }

    const controls = els.paramControls;
    controls.replaceChildren();

    const makeChip = (text, { active = false, onClick } = {}) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `wb-param-chip${active ? ' is-active' : ''}`;
      btn.textContent = text;
      if (typeof onClick === 'function') btn.addEventListener('click', onClick);
      return btn;
    };

    const addSegmentedRow = (labelText, items) => {
      const wrap = document.createElement('div');
      wrap.className = 'wb-param-seg-row';
      const lbl = document.createElement('span');
      lbl.className = 'wb-param-label';
      lbl.textContent = labelText;
      const seg = document.createElement('div');
      seg.className = 'wb-param-seg';
      items.forEach((it) => seg.appendChild(makeChip(it.label, { active: Boolean(it.active), onClick: it.onClick })));
      wrap.appendChild(lbl);
      wrap.appendChild(seg);
      controls.appendChild(wrap);
    };

    if (shape.kind === 'axes') {
      const unitPx = Math.round(engine.getAxesUnitPx(shape));
      const yStep = typeof engine.getAxesYUnitValue === 'function' ? engine.getAxesYUnitValue(shape) : 1;
      const bounds = engine.getAxesMathBounds(shape);
      const formatAxesHeaderSummary = (ax) => {
        const b = engine.getAxesMathBounds(ax);
        const u = Math.round(engine.getAxesUnitPx(ax));
        const st = typeof engine.getAxesYUnitValue === 'function' ? engine.getAxesYUnitValue(ax) : 1;
        const xRange = ax.scaleMode === 'pi'
          ? `x 约 ${Math.round(b.xMin / (Math.PI / 2))}~${Math.round(b.xMax / (Math.PI / 2))} 格 (π/2)`
          : `x: ${Math.ceil(b.xMin)} ~ ${Math.floor(b.xMax)}`;
        const yRange = `y: ${Math.ceil(b.yMin)} ~ ${Math.floor(b.yMax)}`;
        if (els.paramCardBadge) {
          els.paramCardBadge.textContent = ax.scaleMode === 'pi' ? '1格 = π/2' : `1格 = ${st}`;
          els.paramCardBadge.classList.add('is-linked');
        }
        if (els.paramEqBox) els.paramEqBox.hidden = false;
        if (els.paramEqLatex) els.paramEqLatex.textContent = `${xRange} · ${yRange}`;
        if (els.paramEqSummary) {
          els.paramEqSummary.textContent = `单位长度 ${u}px · 画幅 ${Math.round(ax.maxX - ax.minX)}×${Math.round(ax.maxY - ax.minY)}`;
        }
      };

      if (els.paramCardTitle) els.paramCardTitle.textContent = '坐标系 · 尺寸与刻度';
      formatAxesHeaderSummary(shape);

      // 单位长度滑块 + 数值框
      const row = document.createElement('div');
      row.className = 'wb-param-row';
      const head = document.createElement('div');
      head.className = 'wb-param-row-head';
      const lbl = document.createElement('span');
      lbl.className = 'wb-param-label';
      lbl.textContent = '单位长度 (px)';
      const numInput = document.createElement('input');
      numInput.type = 'text';
      numInput.className = 'wb-param-num-input';
      numInput.value = String(unitPx);
      numInput.setAttribute('aria-label', '单位长度像素');
      const range = document.createElement('input');
      range.type = 'range';
      range.className = 'wb-param-range';
      range.min = '14';
      range.max = '68';
      range.step = '1';
      range.value = String(Math.max(14, Math.min(68, unitPx)));

      range.addEventListener('input', () => {
        const val = Number(range.value);
        numInput.value = String(val);
        const liveNext = engine.updateAxesProperties(entry.shapeScreen, { unitPx: val });
        state.paramCard.livePreviewShape = liveNext;
        formatAxesHeaderSummary(liveNext);
        if (typeof ensureLaserLoop === 'function') ensureLaserLoop();
      });
      range.addEventListener('change', () => {
        const val = Number(range.value);
        const nextAxes = engine.updateAxesProperties(entry.shapeScreen, { unitPx: val });
        commitShapeParamUpdate(entry, nextAxes);
      });
      const commitUnitText = () => {
        const val = engine.parsePositiveParamExpr(numInput.value);
        if (!Number.isFinite(val)) {
          numInput.classList.add('is-invalid');
          return;
        }
        numInput.classList.remove('is-invalid');
        const nextAxes = engine.updateAxesProperties(entry.shapeScreen, { unitPx: Math.max(14, Math.min(72, Math.round(val))) });
        commitShapeParamUpdate(entry, nextAxes);
      };
      numInput.addEventListener('keydown', (evt) => {
        if (evt.key === 'Enter') {
          evt.preventDefault();
          commitUnitText();
        }
      });
      numInput.addEventListener('blur', commitUnitText);

      head.appendChild(lbl);
      head.appendChild(numInput);
      row.appendChild(head);
      row.appendChild(range);
      controls.appendChild(row);

      addSegmentedRow('每格步长', [
        {
          label: '1',
          active: shape.scaleMode !== 'pi' && yStep === 1,
          onClick: () => commitShapeParamUpdate(entry, engine.updateAxesProperties(entry.shapeScreen, { stepValue: 1, scaleMode: 'numeric' })),
        },
        {
          label: '2',
          active: shape.scaleMode !== 'pi' && yStep === 2,
          onClick: () => commitShapeParamUpdate(entry, engine.updateAxesProperties(entry.shapeScreen, { stepValue: 2, scaleMode: 'numeric' })),
        },
        {
          label: '5',
          active: shape.scaleMode !== 'pi' && yStep === 5,
          onClick: () => commitShapeParamUpdate(entry, engine.updateAxesProperties(entry.shapeScreen, { stepValue: 5, scaleMode: 'numeric' })),
        },
        {
          label: 'π/2',
          active: shape.scaleMode === 'pi',
          onClick: () => commitShapeParamUpdate(entry, engine.updateAxesProperties(entry.shapeScreen, { scaleMode: 'pi' })),
        },
      ]);

      addSegmentedRow('画幅尺寸', [
        {
          label: '缩小 -20%',
          onClick: () => commitShapeParamUpdate(entry, engine.updateAxesProperties(entry.shapeScreen, { sizeFactor: 0.8 }), { toastText: '已缩小坐标系画幅（Ctrl+Z 可撤销）' }),
        },
        {
          label: '放大 +25%',
          onClick: () => commitShapeParamUpdate(entry, engine.updateAxesProperties(entry.shapeScreen, { sizeFactor: 1.25 }), { toastText: '已放大坐标系画幅（Ctrl+Z 可撤销）' }),
        },
      ]);

      const isFirstQuadrant = (shape.origin.x - shape.minX) <= Math.max(52, (shape.maxX - shape.minX) * 0.2)
        && (shape.maxY - shape.origin.y) <= Math.max(52, (shape.maxY - shape.minY) * 0.2);
      addSegmentedRow('象限布局', [
        {
          label: '四象限',
          active: !isFirstQuadrant,
          onClick: () => commitShapeParamUpdate(entry, engine.updateAxesProperties(entry.shapeScreen, { quadrantMode: 'all' }), { toastText: '已切换为标准四象限' }),
        },
        {
          label: '仅第一象限',
          active: isFirstQuadrant,
          onClick: () => commitShapeParamUpdate(entry, engine.updateAxesProperties(entry.shapeScreen, { quadrantMode: 'first' }), { toastText: '已切换为第一象限为主' }),
        },
      ]);

      const actions = document.createElement('div');
      actions.className = 'wb-param-actions';
      actions.appendChild(makeChip(shape.showSubGrid ? '网格线 ✓' : '网格线', {
        active: Boolean(shape.showSubGrid),
        onClick: () => commitShapeParamUpdate(entry, engine.updateAxesProperties(entry.shapeScreen, { showSubGrid: !entry.shapeScreen.showSubGrid })),
      }));
      actions.appendChild(makeChip(shape.showNumbers !== false ? '数字刻度 ✓' : '数字刻度', {
        active: shape.showNumbers !== false,
        onClick: () => commitShapeParamUpdate(entry, engine.updateAxesProperties(entry.shapeScreen, { showNumbers: entry.shapeScreen.showNumbers === false })),
      }));
      actions.appendChild(makeChip('公式画图', {
        onClick: () => {
          closeShapeParamCard();
          if (typeof openMathPanel === 'function') openMathPanel(entry, { tab: 'ink' });
        },
      }));
      controls.appendChild(actions);

      const hint = document.createElement('div');
      hint.className = 'wb-param-hint';
      hint.textContent = `当前约铺开 ${Math.max(1, Math.round((bounds.xMax - bounds.xMin) / Math.max(0.1, yStep)))}×${Math.max(1, Math.round((bounds.yMax - bounds.yMin) / Math.max(0.1, yStep)))} 格 · 也可直接拖左上/右下角句柄拉伸画幅`;
      controls.appendChild(hint);
      return;
    }

    // 圆锥曲线模式（双曲线 / 抛物线 / 圆 / 椭圆）
    const liveAxesEntries = typeof getLiveAxesEntries === 'function' ? getLiveAxesEntries() : [];
    const liveAxesShapes = liveAxesEntries.map((axE) => (
      previewAxesShape && state.paramHandleDrag?.entry === axE ? previewAxesShape : axE.shapeScreen
    ));
    const hostInfo = engine.findHostAxesForShape(shape, liveAxesShapes);
    const hostAxes = hostInfo?.axes || null;
    const eqInfo = engine.extractConicEquationInfo(shape, hostAxes);
    if (!eqInfo) {
      closeShapeParamCard();
      return;
    }

    const titleMap = {
      hyperbola: '双曲线参数',
      parabola: '抛物线参数',
      circle: '圆参数',
      ellipse: '椭圆参数',
    };
    if (els.paramCardTitle) els.paramCardTitle.textContent = titleMap[shape.kind] || '图形参数';
    if (els.paramCardBadge) {
      if (hostInfo?.isOriginAligned) {
        els.paramCardBadge.textContent = '已对齐原点';
        els.paramCardBadge.classList.add('is-linked');
      } else if (hostAxes) {
        els.paramCardBadge.textContent = '已关联坐标系';
        els.paramCardBadge.classList.add('is-linked');
      } else {
        els.paramCardBadge.textContent = '自由比例';
        els.paramCardBadge.classList.remove('is-linked');
      }
    }

    const updateEqHeader = (infoObj) => {
      if (!infoObj) return;
      if (els.paramEqBox) els.paramEqBox.hidden = false;
      renderRawLatexIntoElement(els.paramEqLatex, infoObj.latex, infoObj.plainText);
      if (els.paramEqSummary) els.paramEqSummary.textContent = infoObj.summary;
    };
    updateEqHeader(eqInfo);

    const addParamSliderRow = ({ label, key, value, min, max, step }) => {
      const row = document.createElement('div');
      row.className = 'wb-param-row';
      const head = document.createElement('div');
      head.className = 'wb-param-row-head';
      const lbl = document.createElement('span');
      lbl.className = 'wb-param-label';
      lbl.textContent = label;
      const input = document.createElement('input');
      input.type = 'text';
      input.className = 'wb-param-num-input';
      input.value = String(value);
      input.setAttribute('aria-label', label);

      const range = document.createElement('input');
      range.type = 'range';
      range.className = 'wb-param-range';
      range.min = String(min);
      range.max = String(max);
      range.step = String(step);
      range.value = String(Math.max(min, Math.min(max, Number(value) || min)));

      range.addEventListener('input', () => {
        const num = Number(range.value);
        input.value = String(num);
        input.classList.remove('is-invalid');
        const liveNext = engine.applyConicParameters(entry.shapeScreen, { [key]: num }, hostAxes);
        state.paramCard.livePreviewShape = liveNext;
        const liveInfo = engine.extractConicEquationInfo(liveNext, hostAxes);
        updateEqHeader(liveInfo);
        if (typeof ensureLaserLoop === 'function') ensureLaserLoop();
      });
      range.addEventListener('change', () => {
        const num = Number(range.value);
        const nextShape = engine.applyConicParameters(entry.shapeScreen, { [key]: num }, hostAxes);
        commitShapeParamUpdate(entry, nextShape);
      });

      let lastCommittedVal = Number(value) || 0;
      const commitText = () => {
        const parsedVal = engine.parsePositiveParamExpr(input.value);
        if (!Number.isFinite(parsedVal)) {
          input.classList.add('is-invalid');
          return;
        }
        input.classList.remove('is-invalid');
        if (Math.abs(parsedVal - lastCommittedVal) < 1e-9) {
          input.value = String(lastCommittedVal);
          return;
        }
        lastCommittedVal = parsedVal;
        input.value = String(parsedVal);
        const nextShape = engine.applyConicParameters(entry.shapeScreen, { [key]: parsedVal }, hostAxes);
        commitShapeParamUpdate(entry, nextShape);
      };
      input.addEventListener('keydown', (evt) => {
        if (evt.key === 'Enter') {
          evt.preventDefault();
          commitText();
          input.blur();
        }
      });
      input.addEventListener('blur', commitText);

      head.appendChild(lbl);
      head.appendChild(input);
      row.appendChild(head);
      row.appendChild(range);
      controls.appendChild(row);
    };

    const p = eqInfo.params;
    if (shape.kind === 'hyperbola') {
      addParamSliderRow({ label: '实半轴 a', key: 'a', value: p.a, min: 0.4, max: 8, step: 0.1 });
      addParamSliderRow({ label: '虚半轴 b', key: 'b', value: p.b, min: 0.4, max: 8, step: 0.1 });
      addParamSliderRow({ label: '臂长', key: 'tMax', value: p.tMax, min: 0.6, max: 1.9, step: 0.05 });
      addSegmentedRow('焦点所在轴', [
        {
          label: '焦点在 x 轴',
          active: p.orientation === 'x',
          onClick: () => commitShapeParamUpdate(entry, engine.applyConicParameters(entry.shapeScreen, { orientation: 'x' }, hostAxes)),
        },
        {
          label: '焦点在 y 轴',
          active: p.orientation === 'y',
          onClick: () => commitShapeParamUpdate(entry, engine.applyConicParameters(entry.shapeScreen, { orientation: 'y' }, hostAxes)),
        },
      ]);
    } else if (shape.kind === 'parabola') {
      addParamSliderRow({ label: '焦准距 p', key: 'p', value: p.p, min: 0.2, max: 8, step: 0.1 });
      addParamSliderRow({ label: '臂长', key: 'uMaxUnits', value: p.uMaxUnits, min: 0.8, max: 10, step: 0.2 });
      addSegmentedRow('开口方向', [
        { label: '向上', active: p.direction === 'up', onClick: () => commitShapeParamUpdate(entry, engine.applyConicParameters(entry.shapeScreen, { direction: 'up' }, hostAxes)) },
        { label: '向下', active: p.direction === 'down', onClick: () => commitShapeParamUpdate(entry, engine.applyConicParameters(entry.shapeScreen, { direction: 'down' }, hostAxes)) },
        { label: '向右', active: p.direction === 'right', onClick: () => commitShapeParamUpdate(entry, engine.applyConicParameters(entry.shapeScreen, { direction: 'right' }, hostAxes)) },
        { label: '向左', active: p.direction === 'left', onClick: () => commitShapeParamUpdate(entry, engine.applyConicParameters(entry.shapeScreen, { direction: 'left' }, hostAxes)) },
      ]);
    } else if (shape.kind === 'circle') {
      addParamSliderRow({ label: '半径 r', key: 'r', value: p.r, min: 0.4, max: 10, step: 0.1 });
    } else if (shape.kind === 'ellipse') {
      addParamSliderRow({ label: '横半轴 rx', key: 'rx', value: p.rx, min: 0.4, max: 10, step: 0.1 });
      addParamSliderRow({ label: '纵半轴 ry', key: 'ry', value: p.ry, min: 0.4, max: 10, step: 0.1 });
    }

    // 关联坐标系时允许直接输入中心 / 顶点坐标 (h, k)
    if (hostAxes) {
      const coordWrap = document.createElement('div');
      coordWrap.className = 'wb-param-row';
      const coordLabel = document.createElement('span');
      coordLabel.className = 'wb-param-label';
      coordLabel.textContent = shape.kind === 'parabola' ? '顶点坐标 (h, k)' : '中心坐标 (h, k)';
      const grid = document.createElement('div');
      grid.className = 'wb-param-coord-grid';

      const buildCoordCell = (axisName, fieldKey, curVal) => {
        const cell = document.createElement('label');
        cell.className = 'wb-param-coord-cell';
        const tag = document.createElement('span');
        tag.textContent = axisName;
        const inp = document.createElement('input');
        inp.type = 'text';
        inp.className = 'wb-param-num-input';
        inp.value = String(curVal);
        let lastCommittedCoord = Number(curVal) || 0;
        const commitCoord = () => {
          const v = engine.parsePositiveParamExpr(inp.value, { allowZero: true, allowNegative: true });
          if (!Number.isFinite(v)) {
            inp.classList.add('is-invalid');
            return;
          }
          inp.classList.remove('is-invalid');
          if (Math.abs(v - lastCommittedCoord) < 1e-9) {
            inp.value = String(lastCommittedCoord);
            return;
          }
          lastCommittedCoord = v;
          inp.value = String(v);
          const nextSh = engine.applyConicParameters(entry.shapeScreen, { [fieldKey]: v }, hostAxes);
          commitShapeParamUpdate(entry, nextSh);
        };
        inp.addEventListener('keydown', (evt) => {
          if (evt.key === 'Enter') {
            evt.preventDefault();
            commitCoord();
            inp.blur();
          }
        });
        inp.addEventListener('blur', commitCoord);
        cell.appendChild(tag);
        cell.appendChild(inp);
        return cell;
      };

      grid.appendChild(buildCoordCell('h =', 'h', p.h));
      grid.appendChild(buildCoordCell('k =', 'k', p.k));
      coordWrap.appendChild(coordLabel);
      coordWrap.appendChild(grid);
      controls.appendChild(coordWrap);
    }

    // 快捷动作芯片
    const actions = document.createElement('div');
    actions.className = 'wb-param-actions';
    if (shape.kind === 'hyperbola') {
      actions.appendChild(makeChip('等轴 a=b', {
        active: Math.abs(p.a - p.b) <= 0.05,
        onClick: () => commitShapeParamUpdate(entry, engine.applyConicParameters(entry.shapeScreen, { b: p.a }, hostAxes), { toastText: '已设为等轴双曲线（a = b）' }),
      }));
      actions.appendChild(makeChip(p.showAsymptotes ? '渐近线 ✓' : '渐近线', {
        active: p.showAsymptotes,
        onClick: () => commitShapeParamUpdate(entry, engine.applyConicParameters(entry.shapeScreen, { showAsymptotes: !p.showAsymptotes }, hostAxes)),
      }));
      actions.appendChild(makeChip(p.showFoci ? '焦点 ✓' : '焦点', {
        active: p.showFoci,
        onClick: () => commitShapeParamUpdate(entry, engine.applyConicParameters(entry.shapeScreen, { showFoci: !p.showFoci }, hostAxes)),
      }));
    } else if (shape.kind === 'parabola') {
      actions.appendChild(makeChip(p.showFocusDirectrix ? '焦点准线 ✓' : '焦点准线', {
        active: p.showFocusDirectrix,
        onClick: () => commitShapeParamUpdate(entry, engine.applyConicParameters(entry.shapeScreen, { showFocusDirectrix: !p.showFocusDirectrix }, hostAxes)),
      }));
    }

    actions.appendChild(makeChip('参数取整', {
      onClick: () => commitShapeParamUpdate(entry, engine.snapConicParametersToClean(entry.shapeScreen, hostAxes), { toastText: '已将方程分母与半轴参数规整为干净数值（Ctrl+Z 可撤销）' }),
    }));
    if (hostAxes && !hostInfo?.isOriginAligned) {
      actions.appendChild(makeChip('居中原点', {
        onClick: () => commitShapeParamUpdate(entry, engine.applyConicParameters(entry.shapeScreen, { h: 0, k: 0 }, hostAxes), { toastText: '已对齐至坐标系原点 (0, 0)' }),
      }));
    }
    actions.appendChild(makeChip(p.showEquation ? '贴出方程 ✓' : '贴出方程', {
      active: Boolean(p.showEquation && hostAxes),
      onClick: () => {
        if (!p.showEquation && !hostAxes) {
          showToast('曲线尚未关联坐标系：请先放入坐标系再贴标准方程，避免印出误导方程', 'info', 3200);
          return;
        }
        commitShapeParamUpdate(entry, engine.applyConicParameters(entry.shapeScreen, { showEquation: !p.showEquation }, hostAxes));
      },
    }));
    controls.appendChild(actions);

    const hint = document.createElement('div');
    hint.className = 'wb-param-hint';
    hint.textContent = hostAxes
      ? '支持输入 √3、sqrt(2)、3/2 等表达式 · 贴出的公式可直接拖拽换位 · Ctrl+Z 可撤销'
      : '未关联坐标系，暂不提供标准方程标签 · 支持输入 √3、3/2 · Ctrl+Z 可撤销';
    controls.appendChild(hint);
  }

  function bindShapeParamCardEvents() {
    if (!els.paramCard) return;
    els.paramCard.addEventListener('pointerdown', (evt) => evt.stopPropagation());
    els.paramCard.addEventListener('contextmenu', (evt) => evt.stopPropagation());
    els.paramCard.addEventListener('wheel', (evt) => evt.stopPropagation(), { passive: true });

    if (els.paramCardCloseBtn) {
      els.paramCardCloseBtn.addEventListener('click', () => closeShapeParamCard());
    }

    const header = els.paramCard.querySelector('.wb-param-header');
    if (header) {
      let cardDrag = null;
      header.addEventListener('pointerdown', (evt) => {
        if (evt.button !== 0 || evt.target.closest('button')) return;
        evt.preventDefault();
        const stageRect = els.canvasStage?.getBoundingClientRect();
        const cardRect = els.paramCard.getBoundingClientRect();
        if (!stageRect) return;
        cardDrag = {
          pointerId: evt.pointerId,
          offsetX: evt.clientX - cardRect.left,
          offsetY: evt.clientY - cardRect.top,
          stageRect,
        };
        try { header.setPointerCapture(evt.pointerId); } catch (_) {}
      });
      header.addEventListener('pointermove', (evt) => {
        if (!cardDrag || evt.pointerId !== cardDrag.pointerId) return;
        const sr = cardDrag.stageRect;
        const w = els.paramCard.offsetWidth || 296;
        const h = els.paramCard.offsetHeight || 280;
        const left = Math.max(8, Math.min(sr.width - w - 8, evt.clientX - sr.left - cardDrag.offsetX));
        const top = Math.max(56, Math.min(sr.height - Math.min(h, 140) - 8, evt.clientY - sr.top - cardDrag.offsetY));
        els.paramCard.style.left = `${Math.round(left)}px`;
        els.paramCard.style.top = `${Math.round(top)}px`;
        els.paramCard.style.right = 'auto';
      });
      const endCardDrag = (evt) => {
        if (!cardDrag || evt.pointerId !== cardDrag.pointerId) return;
        cardDrag = null;
        try { header.releasePointerCapture(evt.pointerId); } catch (_) {}
      };
      header.addEventListener('pointerup', endCardDrag);
      header.addEventListener('pointercancel', endCardDrag);
    }
  }

  // ------------------------- 垂直双箭头轻提示生成可移动坐标系 -------------------------

  function arrowShapeToScreen(shapeCanvas, vp, jd) {
    if (!shapeCanvas || shapeCanvas.kind !== 'arrow' || !shapeCanvas.start || !shapeCanvas.end || !vp || !jd?.Vec2) {
      return null;
    }
    const s = vp.canvasToScreen(jd.Vec2.of(shapeCanvas.start.x, shapeCanvas.start.y));
    const e = vp.canvasToScreen(jd.Vec2.of(shapeCanvas.end.x, shapeCanvas.end.y));
    return {
      kind: 'arrow',
      start: { x: s.x, y: s.y },
      end: { x: e.x, y: e.y },
    };
  }

  function findPerpendicularArrowCandidate(anchorEntry) {
    const editor = state.editor;
    const jd = window.jsdraw;
    const engine = window.WhiteboardInkEngine;
    if (
      !anchorEntry?.element ||
      anchorEntry.shapeScreen?.kind !== 'arrow' ||
      !editor?.image ||
      !editor?.viewport ||
      !jd?.Vec2 ||
      !engine?.detectPerpendicularAxesFromArrows
    ) {
      return null;
    }
    const liveElems = editor.image.getAllElements?.() || [];
    if (!liveElems.includes(anchorEntry.element)) return null;
    const liveSet = new Set(liveElems);
    const vp = editor.viewport;
    syncSnappedEntryGeometry(anchorEntry);
    const aScreen = arrowShapeToScreen(anchorEntry.shapeScreen, vp, jd);
    if (!aScreen) return null;
    const anchorId = anchorEntry.element.getId?.() || '';

    let best = null;
    for (const other of state.snappedShapeMap.values()) {
      if (!other?.element || other.element === anchorEntry.element || !liveSet.has(other.element)) continue;
      if (other.shapeScreen?.kind !== 'arrow') continue;
      const otherId = other.element.getId?.() || '';
      const pairKey = [anchorId, otherId].sort().join('|');
      if (state.dismissedAxesPairs && state.dismissedAxesPairs.has(pairKey)) continue;
      syncSnappedEntryGeometry(other);
      const bScreen = arrowShapeToScreen(other.shapeScreen, vp, jd);
      if (!bScreen) continue;
      const detection = engine.detectPerpendicularAxesFromArrows(aScreen, bScreen, { scale: 1 });
      if (!detection) continue;
      const better = !best
        || detection.gapPx < best.detection.gapPx - 3
        || (Math.abs(detection.gapPx - best.detection.gapPx) <= 3 && (other.createdAt || 0) > (best.arrowB.createdAt || 0));
      if (better) {
        best = {
          arrowA: anchorEntry,
          arrowB: other,
          pairKey,
          detection,
        };
      }
    }
    return best;
  }

  function hideAxesPrompt() {
    const ap = state.axesPrompt;
    if (!ap) return;
    const hasPromptState = ap.visible || ap.timer || ap.checkTimer || ap.arrowA || ap.arrowB
      || ap.pairKey || ap.originCanvas || ap.hovering
      || Boolean(els.axesPrompt && !els.axesPrompt.hidden);
    if (!hasPromptState) return;
    clearTimeout(ap.timer);
    clearTimeout(ap.checkTimer);
    ap.timer = null;
    ap.checkTimer = null;
    ap.visible = false;
    ap.arrowA = null;
    ap.arrowB = null;
    ap.pairKey = '';
    ap.originCanvas = null;
    ap.hovering = false;
    if (els.axesPrompt) {
      els.axesPrompt.hidden = true;
      els.axesPrompt.classList.remove('is-below');
    }
  }

  function positionAxesPrompt() {
    const ap = state.axesPrompt;
    if (!ap?.visible || !ap.originCanvas || !els.axesPrompt || !els.canvasStage || !state.editor?.viewport || !window.jsdraw?.Vec2) {
      return;
    }
    const vp = state.editor.viewport;
    const pt = vp.canvasToScreen(window.jsdraw.Vec2.of(ap.originCanvas.x, ap.originCanvas.y));
    const stageW = els.canvasStage.clientWidth || 1000;
    const stageH = els.canvasStage.clientHeight || 700;
    const left = Math.max(170, Math.min(stageW - 170, pt.x));
    const placeBelow = pt.y < 96;
    const top = placeBelow
      ? Math.max(24, Math.min(stageH - 46, pt.y + 20))
      : Math.max(60, Math.min(stageH - 30, pt.y - 18));
    els.axesPrompt.classList.toggle('is-below', placeBelow);
    els.axesPrompt.style.left = `${Math.round(left)}px`;
    els.axesPrompt.style.top = `${Math.round(top)}px`;
  }

  function armAxesPromptAutoHide() {
    const ap = state.axesPrompt;
    if (!ap || !ap.visible) return;
    clearTimeout(ap.timer);
    ap.timer = setTimeout(() => {
      if (state.axesPrompt?.visible && !state.axesPrompt.hovering) {
        hideAxesPrompt();
      }
    }, 9000);
  }

  function showAxesPrompt(candidate) {
    if (!candidate || !els.axesPrompt || !els.canvasStage || !state.editor?.viewport || !window.jsdraw?.Vec2) return;
    const ap = state.axesPrompt;
    clearTimeout(ap.timer);
    ap.timer = null;
    const originScreen = candidate.detection.origin;
    const originCanvas = state.editor.viewport.screenToCanvas(window.jsdraw.Vec2.of(originScreen.x, originScreen.y));
    ap.visible = true;
    ap.arrowA = candidate.arrowA;
    ap.arrowB = candidate.arrowB;
    ap.pairKey = candidate.pairKey;
    ap.originCanvas = { x: originCanvas.x, y: originCanvas.y };
    ap.hovering = false;
    positionAxesPrompt();
    els.axesPrompt.hidden = false;
    if (typeof triggerFxRipple === 'function') {
      triggerFxRipple(originScreen.x, originScreen.y, '#157a5e');
    }
    armAxesPromptAutoHide();
  }

  function dismissAxesPrompt({ remember = true } = {}) {
    if (remember && state.axesPrompt?.pairKey && state.dismissedAxesPairs) {
      state.dismissedAxesPairs.add(state.axesPrompt.pairKey);
    }
    hideAxesPrompt();
  }

  function schedulePerpendicularAxesCheck(arrowEntry) {
    const ap = state.axesPrompt;
    if (!ap || !arrowEntry || arrowEntry.shapeScreen?.kind !== 'arrow') return;
    clearTimeout(ap.checkTimer);
    ap.checkTimer = setTimeout(() => {
      ap.checkTimer = null;
      const candidate = findPerpendicularArrowCandidate(arrowEntry);
      if (candidate) {
        showAxesPrompt(candidate);
      }
    }, 40);
  }

  function confirmCreateAxesFromPrompt() {
    const ap = state.axesPrompt;
    const editor = state.editor;
    const jd = window.jsdraw;
    const engine = window.WhiteboardInkEngine;
    if (!ap?.visible || !ap.arrowA?.element || !ap.arrowB?.element || !editor?.image || !editor?.viewport || !jd || !engine) {
      hideAxesPrompt();
      return null;
    }
    const liveElems = editor.image.getAllElements?.() || [];
    if (!liveElems.includes(ap.arrowA.element) || !liveElems.includes(ap.arrowB.element)) {
      hideAxesPrompt();
      return null;
    }

    const vp = editor.viewport;
    syncSnappedEntryGeometry(ap.arrowA);
    syncSnappedEntryGeometry(ap.arrowB);
    const aScreen = arrowShapeToScreen(ap.arrowA.shapeScreen, vp, jd);
    const bScreen = arrowShapeToScreen(ap.arrowB.shapeScreen, vp, jd);
    const detection = engine.detectPerpendicularAxesFromArrows(aScreen, bScreen, { scale: 1 });
    if (!detection || !detection.axesShape) {
      hideAxesPrompt();
      return null;
    }

    const color = ap.arrowA.color || ap.arrowB.color || hexToColor4('#1c242b', 1);
    const widthCanvas = ap.arrowA.widthCanvas || ap.arrowB.widthCanvas || (3 / Math.max(0.05, vp.getScaleFactor ? vp.getScaleFactor() : 1));
    const subpaths = engine.buildShapeSubpaths(detection.axesShape);
    const axesStroke = engine.buildJsDrawStrokeFromSubpaths(jd, vp, subpaths, {
      color,
      widthCanvas,
      isScreenSpace: true,
    });
    if (!axesStroke) {
      hideAxesPrompt();
      return null;
    }

    const arrowA = ap.arrowA;
    const arrowB = ap.arrowB;
    const cmd = jd.uniteCommands([
      new jd.Erase([arrowA.element, arrowB.element]),
      jd.EditorImage.addComponent(axesStroke, true),
    ]);
    if (typeof dispatchParametricRebuild === 'function') dispatchParametricRebuild(editor, cmd);
    else editor.dispatch(cmd);

    state.shapeAnchorMap.delete(arrowA.element.getId?.());
    state.shapeAnchorMap.delete(arrowB.element.getId?.());

    const shapeCanvas = convertShapeScreenToCanvas(detection.axesShape, vp, jd);
    if (shapeCanvas && Array.isArray(shapeCanvas.anchors)) {
      state.shapeAnchorMap.set(axesStroke.getId(), shapeCanvas.anchors);
    }
    const scale = Math.max(0.05, vp.getScaleFactor ? vp.getScaleFactor() : 1);
    const axesEntry = {
      element: axesStroke,
      rawStroke: null,
      shapeScreen: shapeCanvas,
      color,
      widthCanvas,
      dashLen: Math.max(9, widthCanvas * scale * 3.1) / scale,
      gapLen: Math.max(6, widthCanvas * scale * 2.2) / scale,
    };
    registerSnappedShape(axesEntry);
    hideAxesPrompt();
    if (typeof triggerFxRipple === 'function') {
      triggerFxRipple(detection.origin.x, detection.origin.y, '#157a5e');
    }
    showToast('已生成直角坐标系（鼠标可点整点与拖点连线，右键可公式画图）', 'info', 2600);
    return axesEntry;
  }

  /**
   * 尝试执行 OneNote 乱划擦除：
   * 检测单笔急折返涂抹，若实际穿过已有笔迹（且非题面卡），撤销涂抹本身并一次性擦除被盖笔迹
   */
  function tryScratchEraseAfterFreehand(rawScreenPts, durationMs, addedStroke) {
    const editor = state.editor;
    const jd = window.jsdraw;
    const engine = window.WhiteboardInkEngine;
    if (!editor?.image || !editor?.viewport || !jd || !engine) return false;

    const res = engine.detectScratchEraseGesture(rawScreenPts, { durationMs });
    if (!res.detected) return false;

    const vp = editor.viewport;
    const pad = 4;
    const box = res.coreBBox || res.bbox;
    const tl = vp.screenToCanvas(jd.Vec2.of(box.minX - pad, box.minY - pad));
    const br = vp.screenToCanvas(jd.Vec2.of(box.maxX + pad, box.maxY + pad));
    const searchRect = jd.Rect2.fromCorners(tl, br);
    const candidates = editor.image.getElementsIntersectingRegion(searchRect);
    const addedId = addedStroke && typeof addedStroke.getId === 'function' ? addedStroke.getId() : null;
    const scale = Math.max(0.05, vp.getScaleFactor ? vp.getScaleFactor() : 1);
    const hitHalfCanvas = 5.5 / scale;
    const coreDiagCanvas = Math.max(1, (box.diag || Math.hypot(box.w || 1, box.h || 1)) / scale);

    const sampleCanvasRects = (res.hitPoints || rawScreenPts).map((p) => {
      const cp = vp.screenToCanvas(jd.Vec2.of(p.x, p.y));
      return new jd.Rect2(cp.x - hitHalfCanvas, cp.y - hitHalfCanvas, hitHalfCanvas * 2, hitHalfCanvas * 2);
    });

    const victims = [];
    for (let i = 0; i < candidates.length; i += 1) {
      const el = candidates[i];
      if (!el) continue;
      if (addedId && el.getId?.() === addedId) continue;
      if (typeof el.isBackground === 'function' && el.isBackground()) continue;
      if (isQuestionCardComponent(el) || el === state.questionCardElement) continue;
      // #79 Part 1: 要求密集涂抹核心区多点命中，避免引笔/收笔尾巴轻擦 1px 就整条删掉旁边的字或坐标轴
      let hitCount = 0;
      const elBox = el.getBBox?.();
      for (let j = 0; j < sampleCanvasRects.length; j += 1) {
        const sr = sampleCanvasRects[j];
        if (elBox && !elBox.intersects(sr)) continue;
        if (typeof el.intersectsRect === 'function') {
          if (el.intersectsRect(sr)) hitCount += 1;
        } else {
          hitCount += 1;
        }
      }
      if (hitCount === 0) continue;
      const elMaxDim = elBox ? Math.max(elBox.w || 0, elBox.h || 0) : 0;
      const elDiag = elBox ? Math.hypot(elBox.w || 0, elBox.h || 0) : 0;
      const isTinyMark = elMaxDim <= 28 / scale;
      if (!isTinyMark && hitCount < 2) continue;
      // 对远大于涂抹区的长直线/坐标系/大图形要求足够比例的重叠，防止擦字时顺带删掉穿过的坐标轴
      if (elDiag > coreDiagCanvas * 2.4 && hitCount < Math.max(3, Math.ceil(sampleCanvasRects.length * 0.28))) {
        continue;
      }
      victims.push(el);
    }

    if (!victims.length) return false;

    // 先静默回退刚落下的涂抹笔迹，再派发一次干净的 Erase(victims)
    // 这样按一次 Ctrl+Z 只会复原被擦掉的笔记，涂抹本身绝不会重新出现！
    state.lastConsumedInkAt = Date.now();
    state.suppressCommandEvents = true;
    try {
      if (editor.history && editor.history.undoStackSize > 0) {
        editor.history.undo();
      }
    } finally {
      state.suppressCommandEvents = false;
    }

    editor.dispatch(new jd.Erase(victims));
    victims.forEach((v) => {
      if (typeof v.getId === 'function') state.shapeAnchorMap.delete(v.getId());
    });
    triggerEraseDissolveFx(res.bbox);
    showToast(`已划拉擦除 ${victims.length} 笔（Ctrl+Z 可复原）`, 'info', 1800);
    return true;
  }

  function convertShapeScreenToCanvas(shapeScreen, vp, jd) {
    const engine = window.WhiteboardInkEngine;
    if (!shapeScreen || !vp || !jd || !engine) return null;
    const toC = (p) => {
      const v = vp.screenToCanvas(jd.Vec2.of(p.x, p.y));
      return { x: v.x, y: v.y };
    };
    const scale = Math.max(0.05, vp.getScaleFactor ? vp.getScaleFactor() : 1);
    const out = engine.cloneShape(shapeScreen);
    if (out.start) out.start = toC(out.start);
    if (out.end) out.end = toC(out.end);
    if (typeof out.cx === 'number' && typeof out.cy === 'number') {
      const c = toC({ x: out.cx, y: out.cy });
      out.cx = c.x;
      out.cy = c.y;
    }
    if (typeof out.rx === 'number') out.rx /= scale;
    if (typeof out.ry === 'number') out.ry /= scale;
    if (typeof out.r === 'number') out.r /= scale;
    if (typeof out.headSize === 'number') out.headSize /= scale;
    if (typeof out.x === 'number' && typeof out.y === 'number') {
      const topLeft = toC({ x: out.x, y: out.y });
      out.x = topLeft.x;
      out.y = topLeft.y;
    }
    if (typeof out.w === 'number') out.w /= scale;
    if (typeof out.h === 'number') out.h /= scale;
    if (typeof out.depthX === 'number') out.depthX /= scale;
    if (typeof out.depthY === 'number') out.depthY /= scale;
    if (typeof out.height === 'number') out.height /= scale;
    if (out.center) out.center = toC(out.center);
    if (out.apex) out.apex = toC(out.apex);
    if (out.vertex) out.vertex = toC(out.vertex);
    if (out.kind === 'parabola') {
      if (typeof out.uMax === 'number') out.uMax /= scale;
      // 屏幕转画布坐标按 1/scale 缩放，抛物线曲率系数 a 按 scale 倍缩放保持 v = a*u^2 维度一致
      if (typeof out.a === 'number') out.a *= scale;
    } else if (out.kind === 'hyperbola') {
      if (typeof out.a === 'number') out.a /= scale;
      if (typeof out.b === 'number') out.b /= scale;
    }
    if (out.lastCircle) {
      const lc = toC({ x: out.lastCircle.cx, y: out.lastCircle.cy });
      out.lastCircle = { cx: lc.x, cy: lc.y, r: out.lastCircle.r / scale };
    }
    if (out.rightAngleMark && out.rightAngleMark.vertex) {
      out.rightAngleMark = {
        ...out.rightAngleMark,
        vertex: toC(out.rightAngleMark.vertex),
        size: (Number(out.rightAngleMark.size) || 10) / scale,
      };
    }
    if (Array.isArray(out.base)) out.base = out.base.map(toC);
    if (Array.isArray(out.vertices)) out.vertices = out.vertices.map(toC);
    if (Array.isArray(out.segments)) out.segments = out.segments.map((seg) => (Array.isArray(seg) ? seg.map(toC) : { ...seg }));
    if (Array.isArray(out.alternatives)) {
      out.alternatives = out.alternatives
        .map((alt) => convertShapeScreenToCanvas(alt, vp, jd))
        .filter(Boolean);
    }
    if (out.origin) out.origin = toC(out.origin);
    if (typeof out.minX === 'number' && typeof out.minY === 'number') {
      const tl = toC({ x: out.minX, y: out.minY });
      const br = toC({ x: out.maxX, y: out.maxY });
      out.minX = tl.x;
      out.minY = tl.y;
      out.maxX = br.x;
      out.maxY = br.y;
    }
    if (typeof out.unitPx === 'number') out.unitPx /= scale;
    return engine.recomputeAnchors(out);
  }

  /**
   * 为每支 js-draw PenTool 注入 OneNote 级能力：
   *  - 停顿 380ms 智能规整（直线/箭头/正圆/椭圆/三角形/四边形/圆弧）
   *  - 规整后不抬笔继续拖动实时橡皮筋微调
   *  - Shift 直拉 15° 锁角直线、虚拟直尺贴边划线、端点/圆心磁吸
   *  - 虚线笔自由绘制与图形虚线
   *  - 抬笔后 OneNote 乱划擦除
   */
  function enhancePenTool(tool, penIndex) {
    if (!tool || tool.__wbEnhanced) return;
    tool.__wbEnhanced = true;

    const origDown = tool.onPointerDown.bind(tool);
    const origMove = tool.onPointerMove.bind(tool);
    const origUp = tool.onPointerUp.bind(tool);
    const origCleanup = tool.postGestureCleanup.bind(tool);

    let session = null;
    let smoothedPressure = null;
    let lastRawScreenPt = null;
    let lastRawTime = 0;
    let velocityEma = 0;

    const resetPressureSmoothing = () => {
      smoothedPressure = null;
      lastRawScreenPt = null;
      lastRawTime = 0;
      velocityEma = 0;
    };

    // 覆盖 js-draw 内置 toStrokePoint：消除 0.3 轻压死区，使用针对高漫/Wacom 等 8192 级数位板校准的非线性压感曲线
    tool.toStrokePoint = function (pointer) {
      const cfg = state.penConfigs[penIndex];
      const engine = window.WhiteboardInkEngine;
      const pressureOn = typeof tool.getPressureSensitivityEnabled === 'function'
        ? tool.getPressureSensitivityEnabled()
        : Boolean(cfg?.pressure);
      const multiplier = typeof tool.getPressureMultiplier === 'function'
        ? tool.getPressureMultiplier()
        : ((cfg?.thickness || 3) / Math.max(0.05, tool.editor?.viewport?.getScaleFactor?.() || 1));
      const color = (tool.style && tool.style.color) || hexToColor4(cfg?.color || '#1c242b', cfg?.alpha ?? 1);

      if (!pressureOn || cfg?.isHighlighter || !engine || typeof engine.computeStylusWidthFactor !== 'function') {
        return {
          pos: pointer.canvasPos,
          width: 0.5 * multiplier,
          color,
          time: pointer.timeStamp,
        };
      }

      const rawP = Number.isFinite(Number(pointer.pressure)) ? Number(pointer.pressure) : 0.5;
      const isPen = pointer.device === 0;
      const curScreen = pointer.screenPos ? { x: pointer.screenPos.x, y: pointer.screenPos.y } : null;
      const curTime = Number(pointer.timeStamp) || 0;
      if (curScreen && lastRawScreenPt && curTime > lastRawTime) {
        const dt = curTime - lastRawTime;
        if (dt >= 0.5 && dt <= 200) {
          const speed = engine.dist(lastRawScreenPt, curScreen) / dt;
          velocityEma = velocityEma > 0 ? (velocityEma * 0.55 + speed * 0.45) : speed;
        }
      }
      if (curScreen) lastRawScreenPt = curScreen;
      if (curTime > 0) lastRawTime = curTime;

      const tracker = getStylusTelemetry();
      const telState = tracker ? tracker.getState() : null;
      const hardwareLive = isPen && (Boolean(telState?.hasRealPressure) || Math.abs(rawP - 0.5) > 0.004);

      const activeNib = cfg?.nib || 'fountain';
      let factor;
      if (hardwareLive) {
        smoothedPressure = smoothedPressure === null ? rawP : (smoothedPressure * 0.42 + rawP * 0.58);
        factor = engine.computeStylusWidthFactor(smoothedPressure, {
          curve: state.pressureCurve,
          pressureEnabled: true,
          nib: activeNib,
          calibratedMin: telState?.calibratedMin ?? null,
          calibratedMax: telState?.calibratedMax ?? null,
        });
      } else if (state.velocityPressure || telState?.autoVelocityFallback) {
        factor = engine.computeStylusWidthFactor(0.5, {
          curve: state.pressureCurve,
          useVelocity: true,
          velocityPxPerMs: velocityEma,
          pressureEnabled: true,
          nib: activeNib,
        });
      } else {
        factor = 0.5;
      }

      return {
        pos: pointer.canvasPos,
        width: factor * multiplier,
        color,
        time: pointer.timeStamp,
      };
    };

    const ensureSessionAnchors = () => {
      if (!session) return [];
      if (Array.isArray(session.anchors)) return session.anchors;
      const cfg = state.penConfigs[penIndex];
      session.anchors = (cfg && cfg.snapAnchors) ? collectCanvasAnchorsInScreenSpace() : [];
      return session.anchors;
    };

    tool.__wbCanAcceptCoalesced = (pointerId) => {
      const cfg = state.penConfigs[penIndex];
      return Boolean(
        session
        && session.pointerId === pointerId
        && !session.rulerMode
        && !session.shiftLine
        && !session.snapped
        && cfg
        && cfg.shape === 'freehand'
        && !cfg.dashed
        && tool.builder
        && !(typeof tool.getInputMapper === 'function' && tool.getInputMapper())
      );
    };

    tool.__wbPushCoalescedPointer = (pointer) => {
      if (!tool.builder || !session || !pointer) return false;
      const engine = window.WhiteboardInkEngine;
      const pt = { x: pointer.screenPos.x, y: pointer.screenPos.y };
      const prev = session.lastCoalescedScreenPt || session.lastScreenPt;
      if (prev && engine && engine.dist(prev, pt) < 0.45) return false;
      session.lastCoalescedScreenPt = pt;
      session.lastScreenPt = pt;
      const rawPrev = session.rawScreenPts[session.rawScreenPts.length - 1];
      if (!rawPrev || (engine && engine.dist(rawPrev, pt) >= 2.2)) {
        session.rawScreenPts.push(pt);
        if (session.rawScreenPts.length > 600 && engine) {
          session.rawScreenPts = engine.resamplePolyline(session.rawScreenPts, 4);
        }
      }
      const strokePt = tool.toStrokePoint(pointer);
      tool.builder.addPoint(strokePt);
      tool.lastPoint = strokePt;
      return true;
    };

    const clearSessionTimers = () => {
      if (session && session.holdTimer) {
        clearTimeout(session.holdTimer);
        session.holdTimer = null;
      }
      if (state.activePenRawMove === handleRawDomMove) {
        state.activePenRawMove = null;
      }
      showActiveSnapRing(null);
    };

    // 双曲线/叉号等两笔合体停顿预览期间，先把第一支从干墨水层临时隐藏，避免预览或微调时双影重叠；
    // 若手势取消或在真正原子提交前，由 restoreConsumedPreview 无损复原。
    const detachConsumedPreview = (elem) => {
      if (!elem || !tool.editor?.image || typeof tool.editor.image.removeElementDirectly !== 'function') return false;
      const live = tool.editor.image.getAllElements?.() || [];
      if (!live.includes(elem)) return false;
      const removed = tool.editor.image.removeElementDirectly(elem);
      if (removed) {
        if (typeof tool.editor.queueRerender === 'function') tool.editor.queueRerender();
        return true;
      }
      return false;
    };
    const restoreConsumedPreview = (cur) => {
      const elem = cur?.hiddenPrevElement;
      if (!elem) return;
      cur.hiddenPrevElement = null;
      if (!tool.editor?.image || typeof tool.editor.image.addComponentDirectly !== 'function') return;
      const live = tool.editor.image.getAllElements?.() || [];
      if (!live.includes(elem)) {
        tool.editor.image.addComponentDirectly(elem);
        if (typeof tool.editor.queueRerender === 'function') tool.editor.queueRerender();
      }
    };

    const buildStrokeForScreenShape = (shapeScreen, cfg, color, widthCanvas, vp) => {
      const jd = window.jsdraw;
      const engine = window.WhiteboardInkEngine;
      if (!jd || !engine || !shapeScreen) return null;
      const dashLen = Math.max(9, (cfg?.thickness || 3) * 3.1);
      const gapLen = Math.max(6, (cfg?.thickness || 3) * 2.2);
      const subpaths = engine.buildShapeSubpaths(shapeScreen, { dashLen, gapLen });
      return engine.buildJsDrawStrokeFromSubpaths(jd, vp, subpaths, {
        color,
        widthCanvas,
        isScreenSpace: true,
      });
    };

    const triggerHoldRecognition = () => {
      if (!session || session.snapped || !tool.builder) return;
      const engine = window.WhiteboardInkEngine;
      const jd = window.jsdraw;
      const vp = tool.editor?.viewport;
      if (!engine || !jd || !vp) return;

      const cfg = state.penConfigs[penIndex];
      if (!cfg || !cfg.autocorrect || cfg.shape !== 'freehand') return;

      if (session.rawPhysicalPt && session.rawScreenPts.length) {
        const tail = session.rawScreenPts[session.rawScreenPts.length - 1];
        if (engine.dist(tail, session.rawPhysicalPt) >= 4) {
          session.rawScreenPts.push({ ...session.rawPhysicalPt });
          session.lastScreenPt = { ...session.rawPhysicalPt };
        }
      }

      // #98 F: 收集画布近期线段作为标角上下文先验
      const collectContextSegmentsScreen = () => {
        const segs = [];
        for (const item of state.snappedShapeMap.values()) {
          const sh = item?.shapeScreen;
          if (!sh) continue;
          if ((sh.kind === 'line' || sh.kind === 'arrow') && sh.start && sh.end) {
            const p0 = vp.canvasToScreen(jd.Vec2.of(sh.start.x, sh.start.y));
            const p1 = vp.canvasToScreen(jd.Vec2.of(sh.end.x, sh.end.y));
            segs.push({ start: { x: p0.x, y: p0.y }, end: { x: p1.x, y: p1.y } });
          } else if (!sh.open && Array.isArray(sh.vertices) && sh.vertices.length >= 3) {
            for (let vi = 0; vi < sh.vertices.length; vi += 1) {
              const va = sh.vertices[vi];
              const vb = sh.vertices[(vi + 1) % sh.vertices.length];
              const p0 = vp.canvasToScreen(jd.Vec2.of(va.x, va.y));
              const p1 = vp.canvasToScreen(jd.Vec2.of(vb.x, vb.y));
              segs.push({ start: { x: p0.x, y: p0.y }, end: { x: p1.x, y: p1.y } });
            }
          }
        }
        return segs;
      };

      // 收集画布已有直角坐标系（屏幕空间），供双曲线识别时中心微吸坐标原点
      const collectContextAxesScreen = () => {
        const axesList = [];
        for (const item of state.snappedShapeMap.values()) {
          const sh = item?.shapeScreen;
          if (!sh || sh.kind !== 'axes' || !sh.origin) continue;
          const o = vp.canvasToScreen(jd.Vec2.of(sh.origin.x, sh.origin.y));
          axesList.push({ origin: { x: o.x, y: o.y } });
        }
        return axesList;
      };
      const contextAxes = collectContextAxesScreen();

      // #102 B + 圆锥曲线：多笔识别（两笔交叉叉号 × / 两笔背向双曲线）
      let recognized = null;
      let consumedPrevElement = null;
      const liveElems = tool.editor?.image?.getAllElements?.() || [];
      const prevFree = state.lastFreehandStroke;
      if (
        prevFree
        && prevFree.element
        && Date.now() - (prevFree.createdAt || 0) <= 6500
        && Array.isArray(prevFree.screenPts)
        && prevFree.screenPts.length >= 2
        && typeof engine.recognizeMultiStroke === 'function'
      ) {
        if (liveElems.includes(prevFree.element)) {
          const prevPtsScreen = Array.isArray(prevFree.canvasPts) && prevFree.canvasPts.length >= 2
            ? prevFree.canvasPts.map((p) => {
                const sp = vp.canvasToScreen(jd.Vec2.of(p.x, p.y));
                return { x: sp.x, y: sp.y };
              })
            : prevFree.screenPts;
          const multiMatch = engine.recognizeMultiStroke([prevPtsScreen, session.rawScreenPts], { contextAxes });
          if (multiMatch && (multiMatch.kind === 'cross' || multiMatch.kind === 'hyperbola')) {
            // 叉号保持 4.5s 紧时间窗，双曲线放宽至 6.5s 便于左右两支从容落笔
            if (multiMatch.kind === 'hyperbola' || Date.now() - (prevFree.createdAt || 0) <= 4500) {
              recognized = multiMatch;
              consumedPrevElement = prevFree.element;
            }
          }
        }
      }

      // 场景 ②：若第一支已经停顿规整为抛物线或圆弧（10 秒内），在对面紧接着画第二支停顿同样自动合体为双曲线
      if (
        !recognized
        && state.lastBranchShapeEntry?.element
        && Date.now() - (state.lastBranchShapeEntry.createdAt || 0) <= 10000
        && typeof engine.detectHyperbolaFromExistingBranch === 'function'
      ) {
        const prevBranch = state.lastBranchShapeEntry;
        if (liveElems.includes(prevBranch.element) && prevBranch.shapeScreen) {
          syncSnappedEntryGeometry(prevBranch);
          const toScreenPt = (p) => {
            const sp = vp.canvasToScreen(jd.Vec2.of(p.x, p.y));
            return { x: sp.x, y: sp.y };
          };
          const vpScale = Math.max(0.05, vp.getScaleFactor ? vp.getScaleFactor() : 1);
          const prevScreenShape = engine.cloneShape(prevBranch.shapeScreen);
          if (prevScreenShape.kind === 'parabola' && prevScreenShape.vertex) {
            prevScreenShape.vertex = toScreenPt(prevScreenShape.vertex);
            prevScreenShape.uMax *= vpScale;
            prevScreenShape.a /= vpScale;
          } else if (prevScreenShape.kind === 'arc') {
            const c = toScreenPt({ x: prevScreenShape.cx, y: prevScreenShape.cy });
            prevScreenShape.cx = c.x;
            prevScreenShape.cy = c.y;
            prevScreenShape.r *= vpScale;
          }
          const hypMatch = engine.detectHyperbolaFromExistingBranch(prevScreenShape, session.rawScreenPts, { contextAxes });
          if (hypMatch && hypMatch.kind === 'hyperbola') {
            recognized = hypMatch;
            consumedPrevElement = prevBranch.element;
          }
        }
      }

      if (!recognized) {
        recognized = engine.recognizeShape(session.rawScreenPts, {
          minDimPx: 28,
          contextSegments: collectContextSegmentsScreen(),
        });
      }
      if (!recognized) return;

      session.multiStrokeConsumedElement = consumedPrevElement;
      recognized.dashed = Boolean(cfg.dashed);

      // 直线/箭头起止端点磁吸
      if (cfg.snapAnchors && (recognized.kind === 'line' || recognized.kind === 'arrow')) {
        const anchors = ensureSessionAnchors();
        if (anchors.length) {
          const sSnap = engine.findNearestAnchor(recognized.start, anchors, 14);
          const eSnap = engine.findNearestAnchor(recognized.end, anchors, 14);
          if (sSnap) recognized.start = { x: sSnap.x, y: sSnap.y };
          if (eSnap) {
            recognized.end = { x: eSnap.x, y: eSnap.y };
            showActiveSnapRing(eSnap);
          }
          engine.recomputeAnchors(recognized);
        }
      }

      const stroke = buildStrokeForScreenShape(recognized, cfg, session.color, session.widthCanvas, vp);
      if (!stroke || stroke.getBBox().area <= 0) return;

      session.snapped = true;
      session.baseShape = engine.cloneShape(recognized);
      session.currentShape = recognized;
      session.holdAnchorPt = { ...session.lastScreenPt };
      if (consumedPrevElement && detachConsumedPreview(consumedPrevElement)) {
        session.hiddenPrevElement = consumedPrevElement;
      }
      tool.autocorrectedShape = stroke;
      tool.lastAutocorrectedShape = stroke;
      tool.previewStroke();

      const lastPt = session.lastScreenPt;
      triggerFxRipple(lastPt.x, lastPt.y, cfg.color || '#157a5e');
    };

    const scheduleHoldCheck = (delayMs) => {
      if (!session || session.holdTimer) return;
      session.holdTimer = setTimeout(() => {
        if (!session || session.snapped) return;
        const remaining = (session.holdDelayMs || 750) - (Date.now() - (session.lastHoldMoveAt || 0));
        if (remaining > 0) {
          session.holdTimer = null;
          scheduleHoldCheck(remaining);
          return;
        }
        session.holdTimer = null;
        triggerHoldRecognition();
      }, Math.max(0, delayMs));
    };
    const armHoldTimer = (originPt) => {
      if (!session || session.snapped || session.rulerMode || session.shiftLine) return;
      const cfg = state.penConfigs[penIndex];
      if (!cfg || !cfg.autocorrect || cfg.shape !== 'freehand') return;
      session.holdOrigin = originPt ? { ...originPt } : { ...session.lastScreenPt };
      session.lastHoldMoveAt = Date.now();
      session.holdDelayMs = Math.max(400, Number(state.holdDelayMs) || 750);
      // 连续书写时只更新“最后一次移动”时间，定时器到点后再按剩余停顿续约，
      // 避免每次 pointermove 都 clearTimeout + setTimeout。
      scheduleHoldCheck(session.holdDelayMs);
    };

    // 原始 DOM pointermove 回调：绕过防抖弹簧滞后，用 7px 严格静止半径防止慢画三角函数/曲线误触发
    const handleRawDomMove = (rawPt) => {
      if (!session || session.snapped || session.rulerMode || session.shiftLine) return;
      const cfg = state.penConfigs[penIndex];
      if (!cfg || !cfg.autocorrect || cfg.shape !== 'freehand') return;
      const engine = window.WhiteboardInkEngine;
      if (!engine) return;
      session.rawPhysicalPt = rawPt;
      session.hasRawDomMove = true;
      if (!session.rawHoldOrigin || engine.dist(session.rawHoldOrigin, rawPt) > 7 || !session.holdTimer) {
        session.rawHoldOrigin = rawPt;
        armHoldTimer(rawPt);
      }
    };

    tool.onPointerDown = function (evt) {
      // 鼠标纯交互模式下，画笔工具拒绝接管鼠标按下事件，彻底杜绝鼠标意外落墨
      if (state.mouseInteractOnly && state.lastPointerDownType === 'mouse') {
        return false;
      }
      hideSnapPill();
      clearSessionTimers();
      restoreConsumedPreview(session);

      const cfg = state.penConfigs[penIndex];
      const engine = window.WhiteboardInkEngine;
      const jd = window.jsdraw;
      const vp = tool.editor?.viewport;
      const cur = evt?.current;

      // 虚拟直尺贴边判定（刻度条已透传，贴尺边或尺外 30px 内均可直接吸附拉直线）
      let rulerSnap = null;
      if (cur && cfg && cfg.shape === 'freehand' && state.ruler.visible && engine && vp && jd) {
        const proj = engine.projectPointOntoRulerEdge(
          { x: cur.screenPos.x, y: cur.screenPos.y },
          state.ruler,
          { snapBandPx: 30, paddingPx: 14 },
        );
        if (proj) {
          rulerSnap = proj;
          const snappedCanvas = vp.screenToCanvas(jd.Vec2.of(proj.x, proj.y));
          evt = {
            ...evt,
            current: cur.withScreenPosition
              ? cur.withScreenPosition(jd.Vec2.of(proj.x, proj.y), vp)
              : { ...cur, screenPos: jd.Vec2.of(proj.x, proj.y), canvasPos: snappedCanvas },
          };
        }
      }

      const accepted = (() => {
        resetPressureSmoothing();
        return origDown(evt);
      })();
      if (!accepted || !cur || !vp || !jd) return accepted;

      const scale = Math.max(0.05, vp.getScaleFactor ? vp.getScaleFactor() : 1);
      const startScreen = rulerSnap
        ? { x: rulerSnap.x, y: rulerSnap.y }
        : { x: cur.screenPos.x, y: cur.screenPos.y };
      const needEagerAnchors = Boolean(cfg && cfg.snapAnchors && (state.keyHold.shift || cfg.shape === 'line' || cfg.shape === 'arrow'));
      const anchors = needEagerAnchors ? collectCanvasAnchorsInScreenSpace() : null;
      let snappedStart = startScreen;
      if (needEagerAnchors && anchors && anchors.length) {
        const hit = engine?.findNearestAnchor(startScreen, anchors, 14);
        if (hit) {
          snappedStart = { x: hit.x, y: hit.y };
          showActiveSnapRing(hit);
        }
      }

      session = {
        pointerId: cur.id,
        startedAt: Date.now(),
        startScreenPt: snappedStart,
        lastScreenPt: snappedStart,
        lastCoalescedScreenPt: snappedStart,
        rawScreenPts: [snappedStart],
        holdOrigin: snappedStart,
        holdTimer: null,
        snapped: false,
        baseShape: null,
        currentShape: null,
        holdAnchorPt: null,
        rulerMode: Boolean(rulerSnap),
        rulerEdge: rulerSnap ? rulerSnap.edge : null,
        shiftLine: Boolean(state.keyHold.shift && cfg && cfg.shape === 'freehand' && !rulerSnap),
        anchors,
        color: hexToColor4(cfg?.color || '#1c242b', cfg?.alpha ?? 1),
        widthCanvas: Math.max(0.8, (cfg?.thickness || 3) / scale),
      };
      state.activePenRawMove = handleRawDomMove;
      // 落笔瞬间立即预览起笔墨点，消除小数点/轻点顿笔时的“落笔空白感”
      if (cfg && cfg.shape === 'freehand' && !cfg.dashed && !rulerSnap && !session.shiftLine && typeof tool.previewStroke === 'function') {
        tool.previewStroke();
      }
      return accepted;
    };

    tool.onPointerMove = function (evt) {
      const cur = evt?.current;
      const cfg = state.penConfigs[penIndex];
      const engine = window.WhiteboardInkEngine;
      const jd = window.jsdraw;
      const vp = tool.editor?.viewport;

      if (!session || !cur || cur.id !== session.pointerId || !tool.builder || !engine || !jd || !vp) {
        return origMove(evt);
      }

      let pt = { x: cur.screenPos.x, y: cur.screenPos.y };

      // 1. 虚拟直尺贴边划线模式：起笔锁边，实时拉出绝对贴边的直线（支持实线与虚线）
      if (session.rulerMode && state.ruler.visible) {
        const proj = engine.projectPointOntoRulerEdge(pt, state.ruler, {
          forceEdge: session.rulerEdge,
          paddingPx: 28,
        });
        if (proj) pt = { x: proj.x, y: proj.y };
        session.lastScreenPt = pt;
        const shape = engine.recomputeAnchors({
          kind: 'line',
          label: '直尺直线',
          start: session.startScreenPt,
          end: pt,
          dashed: Boolean(cfg?.dashed),
        });
        const stroke = buildStrokeForScreenShape(shape, cfg, session.color, session.widthCanvas, vp);
        if (stroke) {
          session.currentShape = shape;
          tool.autocorrectedShape = stroke;
          tool.lastAutocorrectedShape = stroke;
          tool.previewStroke();
        }
        return;
      }

      // 2. Shift 按住直拉直线模式（锁 15° 角 + 端点磁吸）
      if (session.shiftLine) {
        let targetPt = pt;
        let snapHit = null;
        if (cfg?.snapAnchors) {
          const anchors = ensureSessionAnchors();
          if (anchors.length) {
            snapHit = engine.findNearestAnchor(pt, anchors, 14);
            if (snapHit) targetPt = { x: snapHit.x, y: snapHit.y };
          }
        }
        const snapped = snapHit
          ? { start: session.startScreenPt, end: targetPt }
          : engine.snapSegmentAngle(session.startScreenPt, targetPt, { forceStepDeg: 15 });
        showActiveSnapRing(snapHit);
        session.lastScreenPt = snapped.end;
        const shape = engine.recomputeAnchors({
          kind: 'line',
          label: '直线',
          start: snapped.start,
          end: snapped.end,
          dashed: Boolean(cfg?.dashed),
        });
        const stroke = buildStrokeForScreenShape(shape, cfg, session.color, session.widthCanvas, vp);
        if (stroke) {
          session.currentShape = shape;
          tool.autocorrectedShape = stroke;
          tool.lastAutocorrectedShape = stroke;
          tool.previewStroke();
        }
        return;
      }

      // 3. 停顿已规整后不抬笔继续拖动 → 橡皮筋实时微调（绝不取消规整！）
      if (session.snapped && session.baseShape) {
        let dragPt = pt;
        let snapHit = null;
        if (cfg?.snapAnchors && (session.baseShape.kind === 'line' || session.baseShape.kind === 'arrow')) {
          const anchors = ensureSessionAnchors();
          if (anchors.length) {
            snapHit = engine.findNearestAnchor(pt, anchors, 14);
            if (snapHit) dragPt = { x: snapHit.x, y: snapHit.y };
          }
        }
        showActiveSnapRing(snapHit);
        const adjusted = engine.adjustShapeWithPointer(
          session.baseShape,
          session.holdAnchorPt,
          dragPt,
          { shiftHeld: Boolean(state.keyHold.shift) },
        );
        if (snapHit && (adjusted.kind === 'line' || adjusted.kind === 'arrow')) {
          adjusted.end = { x: snapHit.x, y: snapHit.y };
          engine.recomputeAnchors(adjusted);
        }
        const stroke = buildStrokeForScreenShape(adjusted, cfg, session.color, session.widthCanvas, vp);
        if (stroke) {
          session.currentShape = adjusted;
          session.lastScreenPt = dragPt;
          tool.autocorrectedShape = stroke;
          tool.lastAutocorrectedShape = stroke;
          tool.previewStroke();
        }
        return;
      }

      // 4. 正常自由书写路径记录 + 380ms 静止检测
      const prev = session.rawScreenPts[session.rawScreenPts.length - 1];
      if (!prev || engine.dist(prev, pt) >= 2.2) {
        session.rawScreenPts.push(pt);
        if (session.rawScreenPts.length > 600) {
          session.rawScreenPts = engine.resamplePolyline(session.rawScreenPts, 4);
        }
      }
      session.lastScreenPt = pt;

      if (cfg && cfg.autocorrect && cfg.shape === 'freehand' && !session.hasRawDomMove) {
        const movedFromHold = engine.dist(session.holdOrigin, pt);
        if (movedFromHold > 7 || !session.holdTimer) {
          armHoldTimer(pt);
        }
      }

      // 虚线自由书写实时预览
      if (cfg && cfg.dashed && cfg.shape === 'freehand' && session.rawScreenPts.length >= 2) {
        const dashStroke = engine.buildDashedFreehandStroke(jd, vp, session.rawScreenPts, {
          color: session.color,
          widthCanvas: session.widthCanvas,
          dashPx: Math.max(9, cfg.thickness * 3.1),
          gapPx: Math.max(6, cfg.thickness * 2.2),
        });
        if (dashStroke) {
          tool.autocorrectedShape = dashStroke;
          tool.previewStroke();
          return;
        }
      }

      return origMove(evt);
    };

    tool.onPointerUp = function (evt) {
      const curSession = session;
      clearSessionTimers();

      const cfg = state.penConfigs[penIndex];
      const engine = window.WhiteboardInkEngine;
      const jd = window.jsdraw;
      const vp = tool.editor?.viewport;

      if (!curSession || !evt?.current || evt.current.id !== curSession.pointerId) {
        restoreConsumedPreview(curSession);
        session = null;
        return origUp(evt);
      }

      const durationMs = Date.now() - curSession.startedAt;
      let rawFreehandStroke = null;
      if (curSession.snapped) {
        try {
          if (cfg && cfg.dashed && engine && jd && vp && curSession.rawScreenPts.length >= 2) {
            rawFreehandStroke = engine.buildDashedFreehandStroke(jd, vp, curSession.rawScreenPts, {
              color: curSession.color,
              widthCanvas: curSession.widthCanvas,
              dashPx: Math.max(9, cfg.thickness * 3.1),
              gapPx: Math.max(6, cfg.thickness * 2.2),
            });
          } else if (tool.builder) {
            rawFreehandStroke = tool.builder.build();
          }
        } catch (_) {
          rawFreehandStroke = null;
        }
      }

      const finalSnappedStroke = (curSession.snapped || curSession.rulerMode || curSession.shiftLine)
        ? tool.autocorrectedShape
        : null;

      // 自由虚线笔落定
      if (!finalSnappedStroke && cfg && cfg.dashed && cfg.shape === 'freehand' && engine && jd && vp && curSession.rawScreenPts.length >= 2) {
        const dashedFinal = engine.buildDashedFreehandStroke(jd, vp, curSession.rawScreenPts, {
          color: curSession.color,
          widthCanvas: curSession.widthCanvas,
          dashPx: Math.max(9, cfg.thickness * 3.1),
          gapPx: Math.max(6, cfg.thickness * 2.2),
        });
        if (dashedFinal) {
          tool.autocorrectedShape = dashedFinal;
          tool.lastAutocorrectedShape = dashedFinal;
        }
      }

      const consumedPrev = curSession.multiStrokeConsumedElement || null;
      const canAtomicReplace = Boolean(
        curSession.snapped
        && consumedPrev
        && finalSnappedStroke
        && tool.editor
        && jd?.Erase
        && jd?.uniteCommands
        && jd?.EditorImage?.addComponent
      );

      let ret;
      let newlyAdded = null;
      let alreadyErasedConsumed = false;
      if (canAtomicReplace) {
        // 先无损复原预览阶段临时隐藏的旧笔迹，再用单条 uniteCommands 原子完成「擦除旧支 + 添加合成图形」，
        // 避免两条独立撤销记录导致按一次 Ctrl+Z 把旧左支重新弹回画布。
        restoreConsumedPreview(curSession);
        const liveBeforeAtomic = tool.editor.image?.getAllElements?.() || [];
        const hasPrevLive = liveBeforeAtomic.includes(consumedPrev);
        session = null;
        resetPressureSmoothing();
        origCleanup();
        const atomicCmd = hasPrevLive
          ? jd.uniteCommands([
              new jd.Erase([consumedPrev]),
              jd.EditorImage.addComponent(finalSnappedStroke, false),
            ])
          : jd.EditorImage.addComponent(finalSnappedStroke, false);
        if (typeof dispatchParametricRebuild === 'function') dispatchParametricRebuild(tool.editor, atomicCmd);
        else tool.editor.dispatch(atomicCmd);
        alreadyErasedConsumed = true;
        newlyAdded = finalSnappedStroke;
        ret = false;
      } else {
        restoreConsumedPreview(curSession);
        const beforeElems = tool.editor?.image?.getAllElements?.() || [];
        ret = origUp(evt);
        session = null;

        // 刚提交的笔迹元素：按前后集合差集精确捕获，避免画布存在高 zIndex 元素时取末位抓错旧对象
        const afterElems = tool.editor?.image?.getAllElements?.() || [];
        const beforeSet = new Set(beforeElems);
        newlyAdded = finalSnappedStroke
          || afterElems.find((el) => !beforeSet.has(el))
          || (afterElems.length > beforeElems.length ? afterElems[afterElems.length - 1] : null);
      }

      // A. 若为智能规整图形 / 直尺线 / Shift 直线：静默记录几何锚点与右键微调元数据（不自动弹浮条打断后续书写）
      if ((curSession.snapped || curSession.rulerMode || curSession.shiftLine) && curSession.currentShape && newlyAdded && vp && jd) {
        state.lastConsumedInkAt = Date.now();
        const shapeCanvas = convertShapeScreenToCanvas(curSession.currentShape, vp, jd);
        if (shapeCanvas && Array.isArray(shapeCanvas.anchors)) {
          state.shapeAnchorMap.set(newlyAdded.getId(), shapeCanvas.anchors);
        }
        if (shapeCanvas) {
          const scale = Math.max(0.05, vp.getScaleFactor ? vp.getScaleFactor() : 1);
          state.lastFreehandStroke = null;
          const entry = registerSnappedShape({
            element: newlyAdded,
            rawStroke: curSession.snapped && !consumedPrev ? rawFreehandStroke : null,
            rawElements: consumedPrev ? [consumedPrev, rawFreehandStroke].filter(Boolean) : null,
            shapeScreen: shapeCanvas,
            color: curSession.color,
            widthCanvas: curSession.widthCanvas,
            dashLen: Math.max(9, (cfg?.thickness || 3) * 3.1) / scale,
            gapLen: Math.max(6, (cfg?.thickness || 3) * 2.2) / scale,
          });
          if (consumedPrev) {
            if (!alreadyErasedConsumed && tool.editor && jd.Erase) {
              const liveElems = tool.editor.image?.getAllElements?.() || [];
              if (liveElems.includes(consumedPrev)) {
                if (typeof dispatchParametricRebuild === 'function') dispatchParametricRebuild(tool.editor, new jd.Erase([consumedPrev]));
                else tool.editor.dispatch(new jd.Erase([consumedPrev]));
              }
            }
            const prevId = consumedPrev.getId?.();
            if (prevId) {
              state.shapeAnchorMap.delete(prevId);
              state.snappedShapeMap.delete(prevId);
            }
            if (state.lastBranchShapeEntry?.element === consumedPrev) {
              state.lastBranchShapeEntry = null;
            }
          }
          if (entry && (shapeCanvas.kind === 'parabola' || shapeCanvas.kind === 'arc')) {
            state.lastBranchShapeEntry = entry;
          } else {
            state.lastBranchShapeEntry = null;
          }
          if (shapeCanvas.kind === 'arrow' && shapeCanvas.mildFlick) {
            showToast('已识别为向量 · 若要直线按 Ctrl+Z', 'info', 2600);
          } else if (shapeCanvas.kind === 'arc' && shapeCanvas.angleContext) {
            showToast('已识别为标角弧（角 1 / 角 2 / 角 3）· 右键可微调', 'info', 2400);
          } else if (shapeCanvas.kind === 'hyperbola' && consumedPrev) {
            showToast(`已合成为标准${shapeCanvas.label || '双曲线'}（右键可显隐渐近线与焦点 · Ctrl+Z 可拆回）`, 'info', 2600);
          }
          if (entry && shapeCanvas.kind === 'arrow' && typeof schedulePerpendicularAxesCheck === 'function') {
            schedulePerpendicularAxesCheck(entry);
          } else if (entry && shapeCanvas.kind === 'line') {
            tryUpgradeToInscribedPolygon(entry);
          }
        }
        return ret;
      }

      // B. 若为正常自由书写且开启了「划拉擦除」：检查是否触发 OneNote 涂抹擦除
      if (newlyAdded && curSession.rawScreenPts.length >= 2) {
        const canvasPts = vp && jd
          ? curSession.rawScreenPts.map((p) => {
              const cv = vp.screenToCanvas(jd.Vec2.of(p.x, p.y));
              return { x: cv.x, y: cv.y };
            })
          : null;
        state.lastFreehandStroke = {
          element: newlyAdded,
          screenPts: curSession.rawScreenPts.slice(),
          canvasPts,
          createdAt: Date.now(),
        };
      }
      if (cfg && cfg.scratchErase && !cfg.isHighlighter && cfg.shape === 'freehand' && !cfg.dashed && newlyAdded) {
        tryScratchEraseAfterFreehand(curSession.rawScreenPts, durationMs, newlyAdded);
      }
      return ret;
    };

    tool.postGestureCleanup = function () {
      clearSessionTimers();
      resetPressureSmoothing();
      restoreConsumedPreview(session);
      session = null;
      return origCleanup();
    };
  }

  // ------------------------- 60/120fps 激光笔 + 磁吸光圈 + 动效 Canvas -------------------------

  function resizeLaserCanvas() {
    const canvas = els.laserCanvas;
    const stage = els.canvasStage;
    if (!canvas || !stage) return;
    const w = Math.max(1, stage.clientWidth || 1);
    const h = Math.max(1, stage.clientHeight || 1);
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
  }

  function ensureLaserLoop() {
    if (state.laserState.rafId) return;
    state.laserState.rafId = window.requestAnimationFrame(renderLaserFrame);
  }

  function renderLaserFrame(now) {
    state.laserState.rafId = 0;
    const canvas = els.laserCanvas;
    if (!canvas) return;
    resizeLaserCanvas();
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = canvas.width / dpr;
    const h = canvas.height / dpr;
    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, w, h);

    let keepRunning = false;
    const ls = state.laserState;
    const isLaserActive = state.activeTool === 'laser';
    const laserColor = state.laserConfig.color || '#ef4444';

    // 1. 聚光灯模式（轻压暗周边，圆形亮斑聚焦讲解区）
    if (isLaserActive && state.laserConfig.mode === 'spotlight' && ls.hoverPt) {
      keepRunning = true;
      const r = ls.spotlightRadius || 118;
      ctx.save();
      ctx.fillStyle = 'rgba(15, 23, 42, 0.44)';
      ctx.fillRect(0, 0, w, h);
      ctx.globalCompositeOperation = 'destination-out';
      const grad = ctx.createRadialGradient(ls.hoverPt.x, ls.hoverPt.y, r * 0.72, ls.hoverPt.x, ls.hoverPt.y, r * 1.12);
      grad.addColorStop(0, 'rgba(0,0,0,1)');
      grad.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(ls.hoverPt.x, ls.hoverPt.y, r * 1.15, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();

      // 亮斑边缘微光圈
      ctx.save();
      ctx.strokeStyle = laserColor;
      ctx.globalAlpha = 0.65;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(ls.hoverPt.x, ls.hoverPt.y, r * 0.94, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    // 2. 激光拖尾光点（trail 模式）
    const trailLifetime = 760;
    if (ls.trailPoints.length) {
      ls.trailPoints = ls.trailPoints.filter((p) => now - p.t < trailLifetime);
      if (ls.trailPoints.length >= 2) {
        keepRunning = true;
        ctx.save();
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        for (let i = 1; i < ls.trailPoints.length; i += 1) {
          const p0 = ls.trailPoints[i - 1];
          const p1 = ls.trailPoints[i];
          if (p1.breakBefore) continue;
          const life = Math.max(0, 1 - (now - p1.t) / trailLifetime);
          if (life <= 0) continue;
          ctx.strokeStyle = p1.color || laserColor;
          ctx.globalAlpha = life * 0.34;
          ctx.lineWidth = 10 * life + 2;
          ctx.beginPath();
          ctx.moveTo(p0.x, p0.y);
          ctx.lineTo(p1.x, p1.y);
          ctx.stroke();

          ctx.strokeStyle = '#ffffff';
          ctx.globalAlpha = life * 0.85;
          ctx.lineWidth = 3.2 * life + 0.8;
          ctx.beginPath();
          ctx.moveTo(p0.x, p0.y);
          ctx.lineTo(p1.x, p1.y);
          ctx.stroke();
        }
        ctx.restore();
      }
      if (ls.trailPoints.length) keepRunning = true;
    }

    // 3. 激光滞留圈画（linger 模式：停留 1.8s 后 0.7s 平滑淡出）
    if (ls.lingerStrokes.length) {
      const holdMs = 1800;
      const fadeMs = 700;
      ls.lingerStrokes = ls.lingerStrokes.filter((st) => !st.endedAt || now - st.endedAt < holdMs + fadeMs);
      if (ls.lingerStrokes.length) {
        keepRunning = true;
        ctx.save();
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        for (let s = 0; s < ls.lingerStrokes.length; s += 1) {
          const st = ls.lingerStrokes[s];
          if (st.points.length < 2) continue;
          let alpha = 1;
          if (st.endedAt) {
            const elapsed = now - st.endedAt;
            if (elapsed > holdMs) alpha = Math.max(0, 1 - (elapsed - holdMs) / fadeMs);
          }
          if (alpha <= 0.01) continue;
          ctx.beginPath();
          ctx.moveTo(st.points[0].x, st.points[0].y);
          for (let i = 1; i < st.points.length; i += 1) {
            ctx.lineTo(st.points[i].x, st.points[i].y);
          }
          ctx.strokeStyle = st.color || laserColor;
          ctx.globalAlpha = alpha * 0.34;
          ctx.lineWidth = 12;
          ctx.stroke();

          ctx.globalAlpha = alpha * 0.92;
          ctx.lineWidth = 4.2;
          ctx.stroke();

          ctx.strokeStyle = '#ffffff';
          ctx.globalAlpha = alpha * 0.75;
          ctx.lineWidth = 1.6;
          ctx.stroke();
        }
        ctx.restore();
      }
    }

    // 激光笔当前光斑头
    if (isLaserActive && state.laserConfig.mode !== 'spotlight' && ls.hoverPt) {
      keepRunning = true;
      const pt = ls.hoverPt;
      ctx.save();
      const halo = ctx.createRadialGradient(pt.x, pt.y, 1, pt.x, pt.y, ls.pointerDown ? 18 : 13);
      halo.addColorStop(0, laserColor);
      halo.addColorStop(0.45, `${laserColor}66`);
      halo.addColorStop(1, `${laserColor}00`);
      ctx.fillStyle = halo;
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, ls.pointerDown ? 18 : 13, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = '#ffffff';
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, ls.pointerDown ? 4 : 3, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    // 4. 端点/圆心磁吸光圈
    if (state.activeSnapRing) {
      const sr = state.activeSnapRing;
      keepRunning = true;
      ctx.save();
      ctx.strokeStyle = '#157a5e';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(sr.x, sr.y, 8, 0, Math.PI * 2);
      ctx.stroke();
      ctx.fillStyle = 'rgba(21, 122, 94, 0.24)';
      ctx.beginPath();
      ctx.arc(sr.x, sr.y, 5, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    // 4b. 对象靠近磁吸反馈（对齐/切线虚线 + 接触点松翠光圈 + 语义微标签）
    if (state.objectSnapFeedback && state.editor?.viewport && window.jsdraw?.Vec2) {
      const fb = state.objectSnapFeedback;
      const vpFb = state.editor.viewport;
      const jdFb = window.jsdraw;
      const renderAreaFb = els.canvasHost?.querySelector('.imageEditorRenderArea');
      const hitRectFb = (renderAreaFb || els.canvasStage)?.getBoundingClientRect?.();
      const stageRectFb = els.canvasStage?.getBoundingClientRect?.();
      const fbOffX = hitRectFb && stageRectFb ? (hitRectFb.left - stageRectFb.left) : 0;
      const fbOffY = hitRectFb && stageRectFb ? (hitRectFb.top - stageRectFb.top) : 0;
      const toStageFb = (ptC) => {
        const sp = vpFb.canvasToScreen(jdFb.Vec2.of(ptC.x, ptC.y));
        return { x: sp.x + fbOffX, y: sp.y + fbOffY };
      };
      keepRunning = true;
      ctx.save();
      if (Array.isArray(fb.guides) && fb.guides.length) {
        ctx.strokeStyle = 'rgba(21, 122, 94, 0.72)';
        ctx.lineWidth = 1.35;
        ctx.setLineDash([4, 4]);
        for (let gi = 0; gi < fb.guides.length; gi += 1) {
          const g = fb.guides[gi];
          const p0 = toStageFb(g.from);
          const p1 = toStageFb(g.to);
          ctx.beginPath();
          ctx.moveTo(p0.x, p0.y);
          ctx.lineTo(p1.x, p1.y);
          ctx.stroke();
        }
        ctx.setLineDash([]);
      }
      if (fb.snapPoint) {
        const sp = toStageFb(fb.snapPoint);
        ctx.strokeStyle = '#157a5e';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(sp.x, sp.y, 9, 0, Math.PI * 2);
        ctx.stroke();
        ctx.fillStyle = 'rgba(21, 122, 94, 0.24)';
        ctx.beginPath();
        ctx.arc(sp.x, sp.y, 5, 0, Math.PI * 2);
        ctx.fill();
        if (fb.label) {
          ctx.font = '600 11px system-ui, sans-serif';
          const tw = ctx.measureText(fb.label).width + 14;
          const bx = Math.max(8, Math.min(w - tw - 8, sp.x - tw / 2));
          const by = sp.y > 36 ? sp.y - 30 : sp.y + 14;
          ctx.fillStyle = 'rgba(21, 122, 94, 0.94)';
          ctx.beginPath();
          ctx.roundRect ? ctx.roundRect(bx, by, tw, 20, 6) : ctx.fillRect(bx, by, tw, 20);
          ctx.fill();
          ctx.fillStyle = '#ffffff';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(fb.label, bx + tw / 2, by + 10);
        }
      }
      ctx.restore();
    }

    // 5. 垂直插空目标预览虚线框
    if (state.spaceDrag.active && state.spaceDrag.targets.length && state.editor?.viewport && window.jsdraw?.Vec2) {
      keepRunning = true;
      const dyScreen = state.spaceDrag.curScreenY - state.spaceDrag.startScreenY;
      const vp = state.editor.viewport;
      ctx.save();
      ctx.strokeStyle = 'rgba(21, 122, 94, 0.55)';
      ctx.fillStyle = 'rgba(21, 122, 94, 0.06)';
      ctx.setLineDash([5, 4]);
      ctx.lineWidth = 1.25;
      for (let i = 0; i < Math.min(40, state.spaceDrag.targets.length); i += 1) {
        const b = state.spaceDrag.targets[i].getBBox?.();
        if (!b) continue;
        const tl = vp.canvasToScreen(window.jsdraw.Vec2.of(b.x, b.y));
        const br = vp.canvasToScreen(window.jsdraw.Vec2.of(b.x + b.w, b.y + b.h));
        ctx.fillRect(tl.x, tl.y + dyScreen, Math.max(4, br.x - tl.x), Math.max(4, br.y - tl.y));
        ctx.strokeRect(tl.x, tl.y + dyScreen, Math.max(4, br.x - tl.x), Math.max(4, br.y - tl.y));
      }
      ctx.restore();
    }

    // 5b. 右键选中 / 拖动规整图形或坐标系时的柔和高亮轮廓（手写笔模式下隐藏，保持纯粹画纸体验）
    const dragHighlightEntry = state.shapeDrag?.active && state.shapeDrag.moved ? state.shapeDrag.entry : null;
    const staticHighlightEntry = (!dragHighlightEntry && state.inputMode !== 'pen') ? getActiveMovableShapeEntry() : null;
    const highlightEntry = dragHighlightEntry || staticHighlightEntry;
    if (highlightEntry?.shapeScreen && state.editor?.viewport && window.jsdraw?.Vec2 && window.WhiteboardInkEngine) {
      const liveElems = state.editor.image?.getAllElements?.() || [];
      const isLiveOrDetached = Boolean(dragHighlightEntry) || liveElems.includes(highlightEntry.element);
      if (isLiveOrDetached) {
        const vp = state.editor.viewport;
        const jd = window.jsdraw;
        const engine = window.WhiteboardInkEngine;
        const dxC = dragHighlightEntry ? (state.shapeDrag.dxCanvas || 0) : 0;
        const dyC = dragHighlightEntry ? (state.shapeDrag.dyCanvas || 0) : 0;
        const renderArea = els.canvasHost?.querySelector('.imageEditorRenderArea');
        const hitRect = (renderArea || els.canvasStage)?.getBoundingClientRect?.();
        const stageRect = els.canvasStage?.getBoundingClientRect?.();
        const offX = hitRect && stageRect ? (hitRect.left - stageRect.left) : 0;
        const offY = hitRect && stageRect ? (hitRect.top - stageRect.top) : 0;
        const toStage = (ptCanvas) => {
          const sp = vp.canvasToScreen(jd.Vec2.of(ptCanvas.x + dxC, ptCanvas.y + dyC));
          return { x: sp.x + offX, y: sp.y + offY };
        };

        const shape = highlightEntry.shapeScreen;
        ctx.save();
        ctx.strokeStyle = dragHighlightEntry
          ? 'rgba(21, 122, 94, 0.82)'
          : (state.armedShapeMoveEntry ? 'rgba(21, 122, 94, 0.78)' : 'rgba(21, 122, 94, 0.56)');
        ctx.fillStyle = dragHighlightEntry ? 'rgba(21, 122, 94, 0.08)' : 'rgba(21, 122, 94, 0.045)';
        ctx.lineWidth = dragHighlightEntry ? 1.8 : 1.5;
        ctx.setLineDash([6, 4]);
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';

        if (shape.kind === 'axes' && typeof shape.minX === 'number' && typeof shape.maxX === 'number') {
          const tl = toStage({ x: shape.minX, y: shape.minY });
          const br = toStage({ x: shape.maxX, y: shape.maxY });
          const pad = 10;
          ctx.fillRect(tl.x - pad, tl.y - pad, Math.max(8, br.x - tl.x) + pad * 2, Math.max(8, br.y - tl.y) + pad * 2);
          ctx.strokeRect(tl.x - pad, tl.y - pad, Math.max(8, br.x - tl.x) + pad * 2, Math.max(8, br.y - tl.y) + pad * 2);
          if (shape.origin) {
            const oPt = toStage(shape.origin);
            ctx.setLineDash([]);
            ctx.fillStyle = 'rgba(21, 122, 94, 0.85)';
            ctx.beginPath();
            ctx.arc(oPt.x, oPt.y, 3.5, 0, Math.PI * 2);
            ctx.fill();
          }
        } else {
          const solidShape = { ...shape, dashed: false, dashedBackHalf: false };
          const subpaths = engine.buildShapeSubpaths(solidShape);
          const isClosed = shape.kind === 'circle' || shape.kind === 'ellipse' || (Array.isArray(shape.vertices) && shape.vertices.length >= 3);
          for (let i = 0; i < subpaths.length; i += 1) {
            const pts = subpaths[i]?.points;
            if (!Array.isArray(pts) || pts.length < 2) continue;
            ctx.beginPath();
            const first = toStage(pts[0]);
            ctx.moveTo(first.x, first.y);
            for (let j = 1; j < pts.length; j += 1) {
              const sp = toStage(pts[j]);
              ctx.lineTo(sp.x, sp.y);
            }
            if (isClosed) {
              ctx.closePath();
              ctx.fill();
            }
            ctx.stroke();
          }
          if (dragHighlightEntry && state.keyHold.shift && state.shapeDrag.startCanvas && state.shapeDrag.curCanvas) {
            const s0 = vp.canvasToScreen(jd.Vec2.of(state.shapeDrag.startCanvas.x, state.shapeDrag.startCanvas.y));
            const s1 = vp.canvasToScreen(jd.Vec2.of(state.shapeDrag.curCanvas.x, state.shapeDrag.curCanvas.y));
            ctx.setLineDash([3, 3]);
            ctx.strokeStyle = 'rgba(21, 122, 94, 0.42)';
            ctx.lineWidth = 1.2;
            ctx.beginPath();
            ctx.moveTo(s0.x + offX, s0.y + offY);
            ctx.lineTo(s1.x + offX, s1.y + offY);
            ctx.stroke();
          }
        }
        ctx.restore();
      }
    }

    // 5c. #87 P0 参数化几何控制手柄、拖拽实时预览与 A/B/C 顶点字母标注
    if (state.editor?.viewport && window.jsdraw?.Vec2 && window.WhiteboardInkEngine) {
      const vp = state.editor.viewport;
      const jd = window.jsdraw;
      const engine = window.WhiteboardInkEngine;
      const renderArea = els.canvasHost?.querySelector('.imageEditorRenderArea');
      const hitRect = (renderArea || els.canvasStage)?.getBoundingClientRect?.();
      const stageRect = els.canvasStage?.getBoundingClientRect?.();
      const offX = hitRect && stageRect ? (hitRect.left - stageRect.left) : 0;
      const offY = hitRect && stageRect ? (hitRect.top - stageRect.top) : 0;
      const toStageP = (ptCanvas) => {
        const sp = vp.canvasToScreen(jd.Vec2.of(ptCanvas.x, ptCanvas.y));
        return { x: sp.x + offX, y: sp.y + offY };
      };
      const liveSetP = new Set(state.editor.image?.getAllElements?.() || []);

      // 渲染所有开启了 showLabels 的规整图形顶点字母（A / B / C …）
      const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
      for (const entry of state.snappedShapeMap.values()) {
        if (!entry?.element || !liveSetP.has(entry.element) || !entry.shapeScreen?.showLabels) continue;
        const sh = (state.paramHandleDrag?.active && state.paramHandleDrag.entry === entry && state.paramHandleDrag.previewShape)
          ? state.paramHandleDrag.previewShape
          : entry.shapeScreen;
        const verts = sh.kind === 'inscribedPolygon'
          ? engine.inscribedPolygonVertices(sh)
          : (Array.isArray(sh.vertices) ? sh.vertices : []);
        if (verts.length < 2) continue;
        const cx = verts.reduce((s, v) => s + v.x, 0) / verts.length;
        const cy = verts.reduce((s, v) => s + v.y, 0) / verts.length;
        const cStage = toStageP({ x: cx, y: cy });
        ctx.save();
        ctx.font = '600 13px "Cambria Math", "Times New Roman", serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        verts.forEach((v, idx) => {
          const sv = toStageP(v);
          const vx = sv.x - cStage.x;
          const vy = sv.y - cStage.y;
          const len = Math.max(1, Math.hypot(vx, vy));
          const lx = sv.x + (vx / len) * 16;
          const ly = sv.y + (vy / len) * 16;
          const ch = (Array.isArray(sh.vertexLabels) && sh.vertexLabels[idx])
            ? sh.vertexLabels[idx]
            : letters[idx % letters.length];
          ctx.fillStyle = 'rgba(255,255,255,0.88)';
          ctx.beginPath();
          ctx.arc(lx, ly, ch.length > 1 ? 10 : 9, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = '#0f172a';
          ctx.fillText(ch, lx, ly + 0.5);
        });
        ctx.restore();
      }

      // 渲染当前活跃参数化图形的交互控制点（仅鼠标模式可见；手写笔靠近时彻底隐藏，画板即纯粹画纸）
      const paramEntry = state.paramHandleDrag?.active
        ? state.paramHandleDrag.entry
        : (state.inputMode === 'pen' ? null : getActiveParametricShapeEntry());
      if (paramEntry && engine.getParametricHandles) {
        const activeShape = (state.paramHandleDrag?.active && state.paramHandleDrag.previewShape)
          ? state.paramHandleDrag.previewShape
          : paramEntry.shapeScreen;
        const handles = engine.getParametricHandles(activeShape);
        if (state.paramHandleDrag?.active && state.paramHandleDrag.previewShape) {
          keepRunning = true;
          const previewSub = engine.buildShapeSubpaths({ ...activeShape, dashed: false, dashedBackHalf: false });
          ctx.save();
          ctx.strokeStyle = state.paramHandleDrag.degenerate ? '#dc2626' : '#157a5e';
          ctx.lineWidth = 2;
          ctx.setLineDash([5, 4]);
          previewSub.forEach((sp) => {
            const pts = sp?.points;
            if (!Array.isArray(pts) || pts.length < 2) return;
            ctx.beginPath();
            const p0 = toStageP(pts[0]);
            ctx.moveTo(p0.x, p0.y);
            for (let j = 1; j < pts.length; j += 1) {
              const pj = toStageP(pts[j]);
              ctx.lineTo(pj.x, pj.y);
            }
            ctx.stroke();
          });
          // 拖动圆外侧半径点旋转/伸缩时，绘制从圆心到半径点的辅助半径线，直观如圆规作图
          if (activeShape.kind === 'circle' && state.paramHandleDrag.handleId === 'rx') {
            const cH = handles.find((x) => x.id === 'center');
            const rH = handles.find((x) => x.id === 'rx');
            if (cH && rH) {
              const sc = toStageP(cH);
              const sr = toStageP(rH);
              ctx.strokeStyle = 'rgba(21, 122, 94, 0.78)';
              ctx.lineWidth = 1.6;
              ctx.setLineDash([4, 3]);
              ctx.beginPath();
              ctx.moveTo(sc.x, sc.y);
              ctx.lineTo(sr.x, sr.y);
              ctx.stroke();
            }
          }
          ctx.restore();
        }
        if (handles.length) {
          ctx.save();
          handles.forEach((h) => {
            const sp = toStageP(h);
            const isDraggingThis = state.paramHandleDrag?.active && state.paramHandleDrag.handleId === h.id;
            const r = isDraggingThis ? 7 : 5.5;
            const strokeCol = (state.paramHandleDrag?.degenerate && isDraggingThis) ? '#dc2626' : '#157a5e';
            if (h.role === 'inscribed-vertex') {
              // 受圆约束的半自由顶点（glider）：外细环 + 实心松绿圆点
              ctx.beginPath();
              ctx.arc(sp.x, sp.y, r + 2.5, 0, Math.PI * 2);
              ctx.strokeStyle = 'rgba(21, 122, 94, 0.45)';
              ctx.lineWidth = 1.4;
              ctx.stroke();
              ctx.beginPath();
              ctx.arc(sp.x, sp.y, r - 0.5, 0, Math.PI * 2);
              ctx.fillStyle = strokeCol;
              ctx.fill();
              ctx.lineWidth = 1.8;
              ctx.strokeStyle = '#ffffff';
              ctx.stroke();
            } else if (h.role === 'vertex') {
              // 自由顶点：空心方块 + 绿框（与受约束顶点一目了然区分）
              const side = r * 1.85;
              ctx.fillStyle = '#ffffff';
              ctx.strokeStyle = strokeCol;
              ctx.lineWidth = isDraggingThis ? 2.4 : 2;
              ctx.fillRect(sp.x - side / 2, sp.y - side / 2, side, side);
              ctx.strokeRect(sp.x - side / 2, sp.y - side / 2, side, side);
            } else if (h.role === 'focus') {
              // 圆锥曲线焦点 / 渐近线参数手柄：菱形松翠标，清晰区分焦点与顶点
              const dr = r + 1.5;
              ctx.beginPath();
              ctx.moveTo(sp.x, sp.y - dr);
              ctx.lineTo(sp.x + dr, sp.y);
              ctx.lineTo(sp.x, sp.y + dr);
              ctx.lineTo(sp.x - dr, sp.y);
              ctx.closePath();
              ctx.fillStyle = '#ecfdf5';
              ctx.fill();
              ctx.lineWidth = isDraggingThis ? 2.4 : 2;
              ctx.strokeStyle = strokeCol;
              ctx.stroke();
            } else {
              ctx.beginPath();
              ctx.arc(sp.x, sp.y, r, 0, Math.PI * 2);
              ctx.fillStyle = h.role === 'center' ? '#ecfdf5' : '#ffffff';
              ctx.fill();
              ctx.lineWidth = isDraggingThis ? 2.4 : 2;
              ctx.strokeStyle = strokeCol;
              ctx.stroke();
              if (h.role === 'center') {
                ctx.beginPath();
                ctx.arc(sp.x, sp.y, 2, 0, Math.PI * 2);
                ctx.fillStyle = '#157a5e';
                ctx.fill();
              }
            }
          });
          // 若磁吸反馈层已在当前点绘制合并标签，避免双标签重叠
          const snapAlreadyBadged = Boolean(state.objectSnapFeedback?.snapPoint && state.objectSnapFeedback?.label);
          if (state.paramHandleDrag?.active && (state.paramHandleDrag.degenerate || (state.paramHandleDrag.hint && !snapAlreadyBadged))) {
            const dragH = handles.find((x) => x.id === state.paramHandleDrag.handleId) || handles[0];
            const sp = toStageP(dragH);
            const badge = state.paramHandleDrag.degenerate ? '顶点重合' : state.paramHandleDrag.hint;
            ctx.font = '600 11px system-ui, sans-serif';
            const tw = ctx.measureText(badge).width + 14;
            const bx = sp.x - tw / 2;
            const by = sp.y - 26;
            ctx.fillStyle = state.paramHandleDrag.degenerate ? '#dc2626' : '#157a5e';
            ctx.beginPath();
            ctx.roundRect ? ctx.roundRect(bx, by, tw, 20, 6) : ctx.fillRect(bx, by, tw, 20);
            ctx.fill();
            ctx.fillStyle = '#ffffff';
            ctx.textAlign = 'center';
            ctx.textBaseline = 'middle';
            ctx.fillText(badge, sp.x, by + 10);
          }
          ctx.restore();
        }
      }
      if (state.inputMode !== 'pen' && state.selectedSharedNodeId && state.sharedNodes.has(state.selectedSharedNodeId)) {
        const sn = state.sharedNodes.get(state.selectedSharedNodeId);
        const sp = toStageP({ x: sn.x, y: sn.y });
        ctx.save();
        ctx.beginPath();
        ctx.arc(sp.x, sp.y, 10, 0, Math.PI * 2);
        ctx.strokeStyle = 'rgba(55, 65, 81, 0.35)';
        ctx.lineWidth = 2;
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(sp.x, sp.y, 5.5, 0, Math.PI * 2);
        ctx.fillStyle = '#ffffff';
        ctx.fill();
        ctx.strokeStyle = '#1f2933';
        ctx.lineWidth = 2;
        ctx.stroke();
        ctx.restore();
      }
    }

    // 5d. 交互式坐标系（刻度数字 / x-y-O 标号 / 落点 A(1,1) 标签 / 公式实时预览 / 鼠标整点悬停 / 拖点连线与挪点 / 框选公式）
    if (state.editor?.viewport && window.jsdraw?.Vec2 && window.WhiteboardInkEngine) {
      const vpA = state.editor.viewport;
      const jdA = window.jsdraw;
      const engineA = window.WhiteboardInkEngine;
      const meA = typeof getMathEngine === 'function' ? getMathEngine() : null;
      const renderAreaA = els.canvasHost?.querySelector('.imageEditorRenderArea');
      const hitRectA = (renderAreaA || els.canvasStage)?.getBoundingClientRect?.();
      const stageRectA = els.canvasStage?.getBoundingClientRect?.();
      const offAX = hitRectA && stageRectA ? (hitRectA.left - stageRectA.left) : 0;
      const offAY = hitRectA && stageRectA ? (hitRectA.top - stageRectA.top) : 0;
      const toStageA = (ptC) => {
        const sp = vpA.canvasToScreen(jdA.Vec2.of(ptC.x, ptC.y));
        return { x: sp.x + offAX, y: sp.y + offAY };
      };
      const drawBadgeA = (cx, cy, text, bg = 'rgba(21, 122, 94, 0.94)', fg = '#ffffff') => {
        if (!text) return;
        ctx.save();
        ctx.font = '600 11px system-ui, -apple-system, sans-serif';
        const tw = ctx.measureText(text).width + 14;
        const bx = Math.max(8, Math.min(w - tw - 8, cx - tw / 2));
        const by = cy > 34 ? cy - 28 : cy + 14;
        ctx.fillStyle = bg;
        ctx.beginPath();
        if (ctx.roundRect) ctx.roundRect(bx, by, tw, 20, 6);
        else ctx.rect(bx, by, tw, 20);
        ctx.fill();
        ctx.fillStyle = fg;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(text, bx + tw / 2, by + 10);
        ctx.restore();
      };

      // 公式浮窗实时预览曲线
      if (state.mathPanel?.open && state.mathPanel.previewParsed?.ok && state.mathPanel.entry?.shapeScreen?.kind === 'axes' && meA) {
        const shPrev = state.mathPanel.entry.shapeScreen;
        const boundsPrev = engineA.getAxesMathBounds(shPrev);
        const mathLines = meA.sampleEquationMathPolylines(state.mathPanel.previewParsed, boundsPrev);
        if (mathLines.length) {
          ctx.save();
          ctx.strokeStyle = state.mathPanel.color || '#2255cc';
          ctx.globalAlpha = 0.72;
          ctx.lineWidth = 2.4;
          ctx.setLineDash([7, 5]);
          ctx.lineCap = 'round';
          ctx.lineJoin = 'round';
          for (let li = 0; li < mathLines.length; li += 1) {
            const line = mathLines[li];
            if (line.length < 2) continue;
            ctx.beginPath();
            const s0 = toStageA(engineA.axesMathToCanvas(shPrev, line[0].x, line[0].y));
            ctx.moveTo(s0.x, s0.y);
            for (let j = 1; j < line.length; j += 1) {
              const sj = toStageA(engineA.axesMathToCanvas(shPrev, line[j].x, line[j].y));
              ctx.lineTo(sj.x, sj.y);
            }
            ctx.stroke();
          }
          ctx.restore();
        }
      }

      // 鼠标模式整点 / 特征点 / 已落点 / 连线悬停主动提示
      const ah = (!state.axesInteraction?.active && !state.axesSnip?.dragging && state.inputMode !== 'pen') ? state.axesHover : null;
      if (ah?.entry?.shapeScreen?.kind === 'axes') {
        const shH = ah.entry.shapeScreen;
        ctx.save();
        if (ah.kind === 'grid' && ah.canvasPt) {
          const sp = toStageA(ah.canvasPt);
          const xProj = toStageA({ x: ah.canvasPt.x, y: shH.origin.y });
          const yProj = toStageA({ x: shH.origin.x, y: ah.canvasPt.y });
          ctx.strokeStyle = 'rgba(21, 122, 94, 0.42)';
          ctx.lineWidth = 1.15;
          ctx.setLineDash([3.5, 3.5]);
          ctx.beginPath();
          ctx.moveTo(sp.x, sp.y);
          ctx.lineTo(xProj.x, xProj.y);
          ctx.moveTo(sp.x, sp.y);
          ctx.lineTo(yProj.x, yProj.y);
          ctx.stroke();
          ctx.setLineDash([]);
          ctx.beginPath();
          ctx.arc(sp.x, sp.y, 8.5, 0, Math.PI * 2);
          ctx.fillStyle = 'rgba(21, 122, 94, 0.14)';
          ctx.fill();
          ctx.strokeStyle = '#157a5e';
          ctx.lineWidth = 1.8;
          ctx.stroke();
          ctx.beginPath();
          ctx.arc(sp.x, sp.y, 3.2, 0, Math.PI * 2);
          ctx.fillStyle = '#157a5e';
          ctx.fill();
          drawBadgeA(sp.x, sp.y, `${formatAxesCoordPair(ah.gx, ah.gy, shH)} · 点击落点`);
        } else if (ah.kind === 'feature' && ah.canvasPt) {
          const sp = toStageA(ah.canvasPt);
          ctx.beginPath();
          ctx.arc(sp.x, sp.y, 9, 0, Math.PI * 2);
          ctx.fillStyle = 'rgba(197, 118, 20, 0.18)';
          ctx.fill();
          ctx.strokeStyle = '#c57614';
          ctx.lineWidth = 2;
          ctx.stroke();
          ctx.beginPath();
          ctx.arc(sp.x, sp.y, 3.5, 0, Math.PI * 2);
          ctx.fillStyle = '#c57614';
          ctx.fill();
          drawBadgeA(sp.x, sp.y, `${ah.label || '特征点'} ${formatAxesCoordPair(ah.gx, ah.gy, shH)} · 点击落点`, 'rgba(180, 99, 12, 0.94)');
        } else if (ah.kind === 'point' && ah.canvasPt && ah.point) {
          const sp = toStageA(ah.canvasPt);
          ctx.beginPath();
          ctx.arc(sp.x, sp.y, 10.5, 0, Math.PI * 2);
          ctx.fillStyle = 'rgba(21, 122, 94, 0.18)';
          ctx.fill();
          ctx.strokeStyle = '#157a5e';
          ctx.lineWidth = 2;
          ctx.stroke();
          drawBadgeA(sp.x, sp.y, `${ah.point.label || ''}${formatAxesCoordPair(ah.gx, ah.gy, shH)} · 拖动连线 · 右键挪点`);
        } else if (ah.kind === 'segment' && ah.pA && ah.pB) {
          const cA = engineA.axesMathToCanvas(shH, ah.pA.gx, ah.pA.gy);
          const cB = engineA.axesMathToCanvas(shH, ah.pB.gx, ah.pB.gy);
          const headH = Math.max(9, Math.min(16, Math.min(shH.maxX - shH.minX, shH.maxY - shH.minY) * 0.08));
          const pair = ah.segment?.extendLine
            ? (engineA.clipInfiniteLineToBox(cA, cB, shH.minX + 4, shH.minY + headH, shH.maxX - headH, shH.maxY - 4) || [cA, cB])
            : [cA, cB];
          const sA = toStageA(pair[0]);
          const sB = toStageA(pair[1]);
          ctx.strokeStyle = 'rgba(21, 122, 94, 0.36)';
          ctx.lineWidth = 7;
          ctx.lineCap = 'round';
          ctx.beginPath();
          ctx.moveTo(sA.x, sA.y);
          ctx.lineTo(sB.x, sB.y);
          ctx.stroke();
          const mid = toStageA({ x: (cA.x + cB.x) / 2, y: (cA.y + cB.y) / 2 });
          const g = ah.geom;
          const segLabel = g
            ? `${ah.pA.label || 'A'}${ah.pB.label || 'B'}: ${g.equation} · k=${g.slopeText} · 长 ${g.exactDist}`
            : `${ah.pA.label || 'A'}${ah.pB.label || 'B'}`;
          drawBadgeA(mid.x, mid.y, segLabel, 'rgba(30, 41, 59, 0.92)');
        }
        ctx.restore();
      }

      // 拖点连线 / 挪点实时橡皮筋预览
      const inter = state.axesInteraction;
      if (inter?.active && inter.moved && inter.entry?.shapeScreen?.kind === 'axes') {
        const shI = inter.entry.shapeScreen;
        const headI = Math.max(9, Math.min(16, Math.min(shI.maxX - shI.minX, shI.maxY - shI.minY) * 0.08));
        ctx.save();
        if (inter.mode === 'connect') {
          const startC = engineA.axesMathToCanvas(shI, inter.startGx, inter.startGy);
          const endC = inter.targetSnap?.canvasPt || inter.curCanvas;
          if (startC && endC) {
            const s0 = toStageA(startC);
            const s1 = toStageA(endC);
            if (state.keyHold?.shift) {
              const ext = engineA.clipInfiniteLineToBox(startC, endC, shI.minX + 4, shI.minY + headI, shI.maxX - headI, shI.maxY - 4);
              if (ext) {
                const e0 = toStageA(ext[0]);
                const e1 = toStageA(ext[1]);
                ctx.strokeStyle = 'rgba(21, 122, 94, 0.55)';
                ctx.lineWidth = 2;
                ctx.setLineDash([6, 4]);
                ctx.beginPath();
                ctx.moveTo(e0.x, e0.y);
                ctx.lineTo(e1.x, e1.y);
                ctx.stroke();
                ctx.setLineDash([]);
              }
            }
            ctx.strokeStyle = '#157a5e';
            ctx.lineWidth = 2.4;
            ctx.lineCap = 'round';
            ctx.beginPath();
            ctx.moveTo(s0.x, s0.y);
            ctx.lineTo(s1.x, s1.y);
            ctx.stroke();

            if (inter.targetSnap) {
              ctx.beginPath();
              ctx.arc(s1.x, s1.y, 9, 0, Math.PI * 2);
              ctx.fillStyle = 'rgba(21, 122, 94, 0.22)';
              ctx.fill();
              ctx.strokeStyle = '#157a5e';
              ctx.lineWidth = 2;
              ctx.stroke();
              const g = meA ? meA.describeTwoPointsGeometry({ gx: inter.startGx, gy: inter.startGy }, inter.targetSnap) : null;
              const prefix = state.keyHold?.shift ? '整条直线 · ' : '';
              const txt = g
                ? `${prefix}${g.equation} · 长 ${g.exactDist}${state.keyHold?.shift ? '' : '（按 Shift 延展）'}`
                : `${prefix}松手连线`;
              drawBadgeA(s1.x, s1.y, txt);
            } else {
              drawBadgeA(s1.x, s1.y, '拖向另一点或整点松手连线（Shift 延展整线）', 'rgba(51, 65, 85, 0.88)');
            }
          }
        } else if (inter.mode === 'move-point' && inter.targetSnap?.canvasPt) {
          const dstC = inter.targetSnap.canvasPt;
          const dstS = toStageA(dstC);
          const ptsI = Array.isArray(shI.points) ? shI.points : [];
          const segsI = Array.isArray(shI.segments) ? shI.segments : [];
          const ptMapI = new Map(ptsI.map((p) => [p.id, p]));
          ctx.strokeStyle = 'rgba(21, 122, 94, 0.72)';
          ctx.lineWidth = 2;
          ctx.setLineDash([5, 4]);
          for (let si = 0; si < segsI.length; si += 1) {
            const sg = segsI[si];
            if (!sg || (sg.fromId !== inter.startPointId && sg.toId !== inter.startPointId)) continue;
            const otherId = sg.fromId === inter.startPointId ? sg.toId : sg.fromId;
            const otherPt = ptMapI.get(otherId);
            if (!otherPt) continue;
            const otherC = engineA.axesMathToCanvas(shI, otherPt.gx, otherPt.gy);
            const pair = sg.extendLine
              ? (engineA.clipInfiniteLineToBox(dstC, otherC, shI.minX + 4, shI.minY + headI, shI.maxX - headI, shI.maxY - 4) || [dstC, otherC])
              : [dstC, otherC];
            const p0 = toStageA(pair[0]);
            const p1 = toStageA(pair[1]);
            ctx.beginPath();
            ctx.moveTo(p0.x, p0.y);
            ctx.lineTo(p1.x, p1.y);
            ctx.stroke();
          }
          ctx.setLineDash([]);
          ctx.beginPath();
          ctx.arc(dstS.x, dstS.y, 7.5, 0, Math.PI * 2);
          ctx.fillStyle = 'rgba(21, 122, 94, 0.25)';
          ctx.fill();
          ctx.strokeStyle = '#157a5e';
          ctx.lineWidth = 2;
          ctx.stroke();
          drawBadgeA(dstS.x, dstS.y, `移至 ${formatAxesCoordPair(inter.targetSnap.gx, inter.targetSnap.gy, shI)}（Ctrl 自由微调）`);
        }
        ctx.restore();
      }

      // 5e. 参数浮卡滑块拖动实时预览 + 开启「贴出方程」的圆锥曲线画布方程标签
      if (state.paramCard?.open && state.paramCard.livePreviewShape) {
        const previewSh = state.paramCard.livePreviewShape;
        const prevSubs = engineA.buildShapeSubpaths({ ...previewSh, dashed: false, dashedBackHalf: false }, { mathEngine: meA });
        if (prevSubs.length) {
          ctx.save();
          ctx.strokeStyle = '#157a5e';
          ctx.lineWidth = 2.2;
          ctx.setLineDash([6, 4]);
          ctx.lineCap = 'round';
          ctx.lineJoin = 'round';
          for (let si = 0; si < prevSubs.length; si += 1) {
            const pts = prevSubs[si]?.points;
            if (!Array.isArray(pts) || pts.length < 2) continue;
            ctx.beginPath();
            const p0 = toStageA(pts[0]);
            ctx.moveTo(p0.x, p0.y);
            for (let j = 1; j < pts.length; j += 1) {
              const pj = toStageA(pts[j]);
              ctx.lineTo(pj.x, pj.y);
            }
            ctx.stroke();
          }
          ctx.restore();
        }
      }

      drawPersistentAnnotationsToContext(ctx, {
        toOut: toStageA,
        fontScale: 1,
        width: w,
        height: h,
        collectHits: true,
        includeLivePreview: true,
        fitToBounds: true,
      });

      // 框选白板公式选框预览
      if (state.axesSnip?.dragging && state.axesSnip.startStage && state.axesSnip.curStage) {
        const s0 = state.axesSnip.startStage;
        const s1 = state.axesSnip.curStage;
        const bx = Math.min(s0.x, s1.x);
        const by = Math.min(s0.y, s1.y);
        const bw = Math.abs(s1.x - s0.x);
        const bh = Math.abs(s1.y - s0.y);
        ctx.save();
        ctx.fillStyle = 'rgba(21, 122, 94, 0.1)';
        ctx.strokeStyle = '#157a5e';
        ctx.lineWidth = 1.8;
        ctx.setLineDash([6, 4]);
        ctx.fillRect(bx, by, bw, bh);
        ctx.strokeRect(bx, by, bw, bh);
        ctx.setLineDash([]);
        drawBadgeA(bx + bw / 2, by, '松手识别框内公式');
        ctx.restore();
      }
    }

    // 6. 规整脉冲波纹 & 划拉擦除纸屑消散粒子
    if (state.fxParticles.length) {
      state.fxParticles = state.fxParticles.filter((p) => now - p.bornAt < p.duration);
      if (state.fxParticles.length) {
        keepRunning = true;
        ctx.save();
        for (let i = 0; i < state.fxParticles.length; i += 1) {
          const p = state.fxParticles[i];
          const t = Math.max(0, Math.min(1, (now - p.bornAt) / p.duration));
          if (p.kind === 'ripple') {
            ctx.strokeStyle = p.color || '#157a5e';
            ctx.globalAlpha = (1 - t) * 0.72;
            ctx.lineWidth = 2.2 * (1 - t * 0.5);
            ctx.beginPath();
            ctx.arc(p.x, p.y, 7 + t * 24, 0, Math.PI * 2);
            ctx.stroke();
          } else if (p.kind === 'crumb') {
            const sec = (now - p.bornAt) / 1000;
            const px = p.x + p.vx * sec;
            const py = p.y + p.vy * sec + 42 * sec * sec;
            ctx.fillStyle = '#64748b';
            ctx.globalAlpha = (1 - t) * 0.65;
            ctx.beginPath();
            ctx.arc(px, py, p.r * (1 - t * 0.5), 0, Math.PI * 2);
            ctx.fill();
          }
        }
        ctx.restore();
      }
    }

    // 7. 数位笔入场「寻笔收缩光环」+ 悬停高对比彩色焦点准星（落笔瞬间隐去，零遮挡字迹）
    const ph = state.penHover;
    if (ph) {
      if (ph.beacon) {
        const elapsed = now - ph.beacon.bornAt;
        if (elapsed >= ph.beacon.duration) {
          ph.beacon = null;
        } else {
          keepRunning = true;
          const t = Math.max(0, Math.min(1, elapsed / Math.max(1, ph.beacon.duration)));
          const ease = 1 - Math.pow(1 - t, 3);
          const bx = ph.active ? ph.stageX : ph.beacon.x;
          const by = ph.active ? ph.stageY : ph.beacon.y;
          const radius = 44 - (44 - 9) * ease;
          const fade = t < 0.2 ? (t / 0.2) : (1 - (t - 0.2) / 0.8);
          const color = ph.beacon.color || '#1c242b';
          ctx.save();
          // 柔和收缩填充光晕
          ctx.fillStyle = color;
          ctx.globalAlpha = Math.max(0, fade * 0.14);
          ctx.beginPath();
          ctx.arc(bx, by, Math.max(4, radius * 0.42), 0, Math.PI * 2);
          ctx.fill();
          // 白色外描边 + 墨色收缩环，在浅色纸面与深色题干上都一眼可辨
          ctx.strokeStyle = 'rgba(255, 255, 255, 0.9)';
          ctx.globalAlpha = Math.max(0, fade * 0.85);
          ctx.lineWidth = 4;
          ctx.beginPath();
          ctx.arc(bx, by, radius, 0, Math.PI * 2);
          ctx.stroke();

          ctx.strokeStyle = color;
          ctx.globalAlpha = Math.max(0, fade * 0.88);
          ctx.lineWidth = 2.1;
          ctx.beginPath();
          ctx.arc(bx, by, radius, 0, Math.PI * 2);
          ctx.stroke();
          ctx.restore();
        }
      }

      if (
        state.inputMode === 'pen' &&
        ph.active &&
        !state.isStrokeActive &&
        !(isLaserActive && state.laserConfig.mode === 'spotlight')
      ) {
        const style = resolveActivePenReticleStyle();
        const px = ph.stageX;
        const py = ph.stageY;
        ctx.save();
        if (style.mode === 'eraser') {
          const er = style.radius || 10;
          ctx.strokeStyle = 'rgba(255, 255, 255, 0.92)';
          ctx.lineWidth = 3.2;
          ctx.beginPath();
          ctx.arc(px, py, er, 0, Math.PI * 2);
          ctx.stroke();
          ctx.strokeStyle = '#475569';
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.arc(px, py, er, 0, Math.PI * 2);
          ctx.stroke();
        } else {
          const outerR = style.mode === 'highlighter' ? 12 : 9;
          const dotR = style.mode === 'highlighter' ? 4.2 : 3.2;
          // 外淡圈（带白边增强对比）
          ctx.strokeStyle = 'rgba(255, 255, 255, 0.86)';
          ctx.lineWidth = 2.6;
          ctx.beginPath();
          ctx.arc(px, py, outerR, 0, Math.PI * 2);
          ctx.stroke();
          ctx.strokeStyle = style.color;
          ctx.globalAlpha = style.mode === 'highlighter' ? 0.55 : 0.42;
          ctx.lineWidth = 1.35;
          ctx.beginPath();
          ctx.arc(px, py, outerR, 0, Math.PI * 2);
          ctx.stroke();
          // 笔尖实心焦点圆点 + 白色描边
          ctx.globalAlpha = 0.96;
          ctx.fillStyle = style.color;
          ctx.beginPath();
          ctx.arc(px, py, dotR, 0, Math.PI * 2);
          ctx.fill();
          ctx.strokeStyle = 'rgba(255, 255, 255, 0.95)';
          ctx.lineWidth = 1.3;
          ctx.stroke();
        }
        ctx.restore();
      }
    }

    ctx.restore();
    if (keepRunning) {
      state.laserState.rafId = window.requestAnimationFrame(renderLaserFrame);
    }
  }

  function resolveActivePenReticleStyle() {
    const toolKey = String(state.activeTool || 'pen-0');
    if (toolKey === 'eraser') {
      const thickness = Number(state.eraserConfig?.thickness) || 14;
      return {
        mode: 'eraser',
        color: '#475569',
        radius: Math.max(7, Math.min(18, Math.round(thickness * 0.58))),
      };
    }
    if (toolKey === 'laser') {
      return { mode: 'pen', color: state.laserConfig?.color || '#ef4444', radius: 9 };
    }
    if (toolKey.startsWith('pen-')) {
      const idx = Number(toolKey.slice(4));
      const cfg = state.penConfigs[idx];
      if (cfg) {
        return {
          mode: cfg.isHighlighter ? 'highlighter' : 'pen',
          color: cfg.color || '#1c242b',
          radius: cfg.isHighlighter ? 12 : 9,
        };
      }
    }
    return { mode: 'dot', color: '#157a5e', radius: 8 };
  }

  function clearPenHoverState({ markLeft = false, redraw = true } = {}) {
    const ph = state.penHover;
    if (!ph) return;
    if (ph.staleTimer) {
      clearTimeout(ph.staleTimer);
      ph.staleTimer = null;
    }
    const hadVisual = Boolean(ph.active || ph.beacon);
    ph.active = false;
    ph.beacon = null;
    if (markLeft) ph.leftAt = Date.now();
    if (redraw && hadVisual && typeof ensureLaserLoop === 'function') {
      ensureLaserLoop();
    }
  }

  function updatePenHoverFromEvent(evt) {
    if (!evt || evt.pointerType !== 'pen' || evt.buttons !== 0 || state.isStrokeActive || !els.canvasStage) return;
    const ph = state.penHover;
    if (!ph) return;
    const rect = state.stagePointerRect || els.canvasStage.getBoundingClientRect();
    const stageX = evt.clientX - rect.left;
    const stageY = evt.clientY - rect.top;
    if (!Number.isFinite(stageX) || !Number.isFinite(stageY)) return;
    const nowMs = Date.now();
    if (shouldTriggerPenEntryBeacon({ prevSeenAt: ph.lastSeenAt, wasInside: ph.active, nowMs, minAwayMs: 800 })) {
      const style = resolveActivePenReticleStyle();
      ph.beacon = {
        x: stageX,
        y: stageY,
        bornAt: performance.now(),
        duration: 340,
        color: style.color,
      };
    }
    ph.active = true;
    ph.stageX = stageX;
    ph.stageY = stageY;
    ph.lastSeenAt = nowMs;
    if (ph.staleTimer) clearTimeout(ph.staleTimer);
    // Windows 数位笔垂直抬离感应区时常不立刻发 pointerleave，650ms 无悬停信号自动隐去焦点并在下次靠近时重新触发寻笔光环
    ph.staleTimer = setTimeout(() => {
      ph.staleTimer = null;
      if (ph.active && !state.isStrokeActive) {
        ph.active = false;
        ph.leftAt = Date.now();
        if (typeof ensureLaserLoop === 'function') ensureLaserLoop();
      }
    }, 650);
    if (typeof ensureLaserLoop === 'function') ensureLaserLoop();
  }

  function setupLaserPointer() {
    const canvas = els.laserCanvas;
    if (!canvas) return;

    const getPt = (evt) => {
      const rect = canvas.getBoundingClientRect();
      return { x: evt.clientX - rect.left, y: evt.clientY - rect.top };
    };

    canvas.addEventListener('pointerdown', (evt) => {
      if (state.activeTool !== 'laser') return;
      evt.preventDefault();
      closeToolPopover();
      const pt = getPt(evt);
      const ls = state.laserState;
      ls.pointerDown = true;
      ls.pointerId = evt.pointerId;
      ls.hoverPt = pt;
      state.isStrokeActive = true;
      try { canvas.setPointerCapture(evt.pointerId); } catch (_) {}

      const now = performance.now();
      if (state.laserConfig.mode === 'trail') {
        ls.trailPoints.push({ x: pt.x, y: pt.y, t: now, color: state.laserConfig.color, breakBefore: true });
      } else if (state.laserConfig.mode === 'linger') {
        const stroke = { color: state.laserConfig.color, points: [pt], endedAt: 0 };
        ls.activeLinger = stroke;
        ls.lingerStrokes.push(stroke);
      }
      ensureLaserLoop();
    });

    canvas.addEventListener('pointermove', (evt) => {
      if (state.activeTool !== 'laser') return;
      const pt = getPt(evt);
      const ls = state.laserState;
      ls.hoverPt = pt;
      if (ls.pointerDown && evt.pointerId === ls.pointerId) {
        const now = performance.now();
        if (state.laserConfig.mode === 'trail') {
          ls.trailPoints.push({ x: pt.x, y: pt.y, t: now, color: state.laserConfig.color });
          if (ls.trailPoints.length > 260) ls.trailPoints.shift();
        } else if (state.laserConfig.mode === 'linger' && ls.activeLinger) {
          const pts = ls.activeLinger.points;
          const prev = pts[pts.length - 1];
          if (!prev || Math.hypot(pt.x - prev.x, pt.y - prev.y) >= 2.5) {
            pts.push(pt);
          }
        }
      }
      ensureLaserLoop();
    });

    const endLaser = (evt) => {
      const ls = state.laserState;
      if (!ls.pointerDown || (evt && evt.pointerId !== ls.pointerId)) return;
      ls.pointerDown = false;
      ls.pointerId = null;
      state.isStrokeActive = false;
      if (ls.activeLinger) {
        ls.activeLinger.endedAt = performance.now();
        ls.activeLinger = null;
      }
      ensureLaserLoop();
      if (state.pendingPenSwitch) {
        queueMicrotask(() => flushPendingPenCycle());
      }
    };

    canvas.addEventListener('pointerup', endLaser);
    canvas.addEventListener('pointercancel', endLaser);
    canvas.addEventListener('pointerleave', () => {
      if (!state.laserState.pointerDown) {
        state.laserState.hoverPt = null;
      }
    });
    canvas.addEventListener('wheel', (evt) => {
      if (state.activeTool === 'laser' && state.laserConfig.mode === 'spotlight') {
        evt.preventDefault();
        const delta = evt.deltaY < 0 ? 14 : -14;
        state.laserState.spotlightRadius = Math.max(54, Math.min(280, (state.laserState.spotlightRadius || 118) + delta));
        ensureLaserLoop();
      }
    }, { passive: false });
  }

  // ------------------------- OneNote 垂直插空工具 -------------------------

  function syncInsertSpaceOverlay(visible) {
    if (!els.spaceGuide) return;
    els.spaceGuide.hidden = !visible;
    if (!visible) {
      state.spaceDrag.active = false;
      state.spaceDrag.targets = [];
      if (els.spaceBand) els.spaceBand.style.height = '0px';
    } else {
      const h = els.canvasStage?.clientHeight || 600;
      if (els.spaceLine) els.spaceLine.style.top = `${Math.round(h * 0.45)}px`;
      if (els.spaceBand) {
        els.spaceBand.style.top = `${Math.round(h * 0.45)}px`;
        els.spaceBand.style.height = '0px';
      }
      if (els.spaceBadge) els.spaceBadge.textContent = '↕ 按住上下拖动：下方笔迹同步腾空 / 收紧';
    }
  }

  function setupInsertSpaceOverlay() {
    if (!els.spaceGuide) return;
    const getRelY = (evt) => {
      const rect = els.canvasStage.getBoundingClientRect();
      return evt.clientY - rect.top;
    };

    els.spaceGuide.addEventListener('pointermove', (evt) => {
      if (state.activeTool !== 'space') return;
      const y = getRelY(evt);
      if (!state.spaceDrag.active) {
        if (els.spaceLine) els.spaceLine.style.top = `${Math.round(y)}px`;
        if (els.spaceBand) {
          els.spaceBand.style.top = `${Math.round(y)}px`;
          els.spaceBand.style.height = '0px';
        }
        return;
      }
      if (evt.pointerId !== state.spaceDrag.pointerId) return;
      state.spaceDrag.curScreenY = y;
      const dy = Math.round(y - state.spaceDrag.startScreenY);
      const top = Math.min(state.spaceDrag.startScreenY, y);
      const height = Math.abs(dy);
      if (els.spaceBand) {
        els.spaceBand.style.top = `${Math.round(top)}px`;
        els.spaceBand.style.height = `${Math.round(height)}px`;
      }
      if (els.spaceLine) els.spaceLine.style.top = `${Math.round(y)}px`;
      if (els.spaceBadge) {
        const count = state.spaceDrag.targets.length;
        if (dy >= 0) els.spaceBadge.textContent = `↓ 向下腾空 +${dy}px（移动 ${count} 笔）`;
        else els.spaceBadge.textContent = `↑ 向上收紧 ${dy}px（移动 ${count} 笔）`;
      }
      ensureLaserLoop();
    });

    els.spaceGuide.addEventListener('pointerdown', (evt) => {
      if (state.activeTool !== 'space' || !state.editor?.image || !state.editor?.viewport || !window.jsdraw?.Vec2) return;
      evt.preventDefault();
      closeToolPopover();
      const y = getRelY(evt);
      const vp = state.editor.viewport;
      const startCanvas = vp.screenToCanvas(window.jsdraw.Vec2.of(0, y));
      const allElems = state.editor.image.getAllElements();
      const targets = allElems.filter((el) => {
        if (!el) return false;
        if (typeof el.isBackground === 'function' && el.isBackground()) return false;
        if (isActualQuestionCardElement(el)) return false;
        const b = el.getBBox?.();
        if (!b) return false;
        return (b.y + b.h * 0.35) >= startCanvas.y;
      });
      state.spaceDrag = {
        active: true,
        pointerId: evt.pointerId,
        startScreenY: y,
        curScreenY: y,
        startCanvasY: startCanvas.y,
        targets,
      };
      try { els.spaceGuide.setPointerCapture(evt.pointerId); } catch (_) {}
      ensureLaserLoop();
    });

    const finishSpaceDrag = (evt) => {
      if (!state.spaceDrag.active || (evt && evt.pointerId !== state.spaceDrag.pointerId)) return;
      const drag = state.spaceDrag;
      const dyScreen = drag.curScreenY - drag.startScreenY;
      state.spaceDrag = { active: false, pointerId: null, startScreenY: 0, curScreenY: 0, startCanvasY: 0, targets: [] };
      if (els.spaceBand) els.spaceBand.style.height = '0px';
      if (els.spaceBadge) els.spaceBadge.textContent = '↕ 按住上下拖动：下方笔迹同步腾空 / 收紧';

      const editor = state.editor;
      const jd = window.jsdraw;
      if (Math.abs(dyScreen) < 6 || !drag.targets.length || !editor?.viewport || !jd?.Mat33 || !jd?.Vec2) {
        if (Math.abs(dyScreen) >= 6 && !drag.targets.length) {
          showToast('分界线下方没有可移动的手写笔迹', 'info', 1800);
        }
        return;
      }

      const scale = Math.max(0.05, editor.viewport.getScaleFactor ? editor.viewport.getScaleFactor() : 1);
      const dyCanvas = dyScreen / scale;
      const transform = jd.Mat33.translation(jd.Vec2.of(0, dyCanvas));
      const cmds = drag.targets
        .filter((el) => typeof el.transformBy === 'function')
        .map((el) => el.transformBy(transform));
      if (!cmds.length) return;
      editor.dispatch(jd.uniteCommands(cmds));

      // 同步更新受影响图形的磁吸锚点坐标与右键微调几何坐标
      drag.targets.forEach((el) => {
        const id = el.getId?.();
        if (id && state.shapeAnchorMap.has(id)) {
          state.shapeAnchorMap.set(
            id,
            state.shapeAnchorMap.get(id).map((a) => ({ ...a, y: a.y + dyCanvas })),
          );
        }
        if (id && state.snappedShapeMap.has(id)) {
          const entry = state.snappedShapeMap.get(id);
          translateShapeGeometry(entry.shapeScreen, 0, dyCanvas);
          entry.lastBBox = snapshotElementBBox(el);
        }
      });
      showToast(
        dyScreen > 0
          ? `已向下腾出空白（移动 ${cmds.length} 笔，Ctrl+Z 可还原）`
          : `已向上收紧留白（移动 ${cmds.length} 笔，Ctrl+Z 可还原）`,
        'info',
        2100,
      );
    };

    els.spaceGuide.addEventListener('pointerup', finishSpaceDrag);
    els.spaceGuide.addEventListener('pointercancel', finishSpaceDrag);
  }

  // ------------------------- 虚拟数学直尺 -------------------------

  function updateRulerTransform() {
    if (!els.ruler) return;
    const r = state.ruler;
    els.ruler.style.width = `${Math.round(r.length)}px`;
    els.ruler.style.height = `${Math.round(r.height)}px`;
    els.ruler.style.transform = `translate(${Math.round(r.cx - r.length / 2)}px, ${Math.round(r.cy - r.height / 2)}px) rotate(${r.angleDeg}deg)`;
    if (els.rulerAngle) {
      const displayDeg = Math.round(r.angleDeg * 10) / 10;
      els.rulerAngle.textContent = `${displayDeg}°`;
    }
  }

  function toggleRuler(force) {
    const next = typeof force === 'boolean' ? force : !state.ruler.visible;
    state.ruler.visible = next;
    if (next && !state.ruler.initialized && els.canvasStage) {
      state.ruler.cx = Math.round((els.canvasStage.clientWidth || 960) / 2);
      state.ruler.cy = Math.round((els.canvasStage.clientHeight || 640) * 0.54);
      state.ruler.angleDeg = 0;
      state.ruler.initialized = true;
    }
    if (els.ruler) els.ruler.hidden = !next;
    if (els.rulerBtn) {
      els.rulerBtn.classList.toggle('is-active', next);
      els.rulerBtn.setAttribute('aria-pressed', String(next));
    }
    syncAidsMenuIndicator();
    if (next) updateRulerTransform();
  }

  function setupVirtualRuler() {
    if (!els.ruler) return;
    let dragMode = null; // 'move' | 'rotate'
    let dragPointerId = null;
    let startClient = { x: 0, y: 0 };
    let startCenter = { cx: 0, cy: 0 };
    let startAngleDeg = 0;
    let startPointerAngle = 0;

    els.ruler.addEventListener('pointerdown', (evt) => {
      if (evt.target.closest('#wbRulerCloseBtn')) return;
      evt.preventDefault();
      evt.stopPropagation();
      const isRot = Boolean(evt.target.closest('[data-ruler-rotate]'));
      dragMode = isRot ? 'rotate' : 'move';
      dragPointerId = evt.pointerId;
      startClient = { x: evt.clientX, y: evt.clientY };
      startCenter = { cx: state.ruler.cx, cy: state.ruler.cy };
      startAngleDeg = state.ruler.angleDeg;
      const stageRect = els.canvasStage.getBoundingClientRect();
      startPointerAngle = Math.atan2(
        (evt.clientY - stageRect.top) - state.ruler.cy,
        (evt.clientX - stageRect.left) - state.ruler.cx,
      );
      els.ruler.classList.add('is-dragging');
      try { els.ruler.setPointerCapture(evt.pointerId); } catch (_) {}
    });

    els.ruler.addEventListener('pointermove', (evt) => {
      if (!dragMode || evt.pointerId !== dragPointerId) return;
      if (dragMode === 'move') {
        state.ruler.cx = startCenter.cx + (evt.clientX - startClient.x);
        state.ruler.cy = startCenter.cy + (evt.clientY - startClient.y);
      } else if (dragMode === 'rotate') {
        const stageRect = els.canvasStage.getBoundingClientRect();
        const curAng = Math.atan2(
          (evt.clientY - stageRect.top) - state.ruler.cy,
          (evt.clientX - stageRect.left) - state.ruler.cx,
        );
        const rawDeg = startAngleDeg + ((curAng - startPointerAngle) * 180) / Math.PI;
        state.ruler.angleDeg = window.WhiteboardInkEngine
          ? window.WhiteboardInkEngine.snapRulerAngleDeg(rawDeg, 3.5)
          : Math.round(rawDeg);
      }
      updateRulerTransform();
    });

    const endRulerDrag = (evt) => {
      if (!dragMode || (evt && evt.pointerId !== dragPointerId)) return;
      dragMode = null;
      dragPointerId = null;
      els.ruler.classList.remove('is-dragging');
    };
    els.ruler.addEventListener('pointerup', endRulerDrag);
    els.ruler.addEventListener('pointercancel', endRulerDrag);

    els.ruler.addEventListener('wheel', (evt) => {
      evt.preventDefault();
      evt.stopPropagation();
      const step = evt.shiftKey ? 15 : 5;
      const raw = state.ruler.angleDeg + (evt.deltaY > 0 ? step : -step);
      state.ruler.angleDeg = window.WhiteboardInkEngine
        ? window.WhiteboardInkEngine.snapRulerAngleDeg(raw, 2)
        : raw;
      updateRulerTransform();
    }, { passive: false });

    if (els.rulerCloseBtn) {
      els.rulerCloseBtn.addEventListener('click', (evt) => {
        evt.stopPropagation();
        toggleRuler(false);
      });
    }
  }

  // ------------------------- 讲课渐进遮罩帘 -------------------------

  function renderCurtainPosition() {
    if (!els.curtain) return;
    const pct = Math.max(10, Math.min(90, Math.round(state.curtain.ratio * 100)));
    els.curtain.classList.toggle('is-bottom', state.curtain.side === 'bottom');
    els.curtain.classList.toggle('is-top', state.curtain.side === 'top');
    if (state.curtain.side === 'bottom') {
      els.curtain.style.top = `${pct}%`;
      els.curtain.style.bottom = '0px';
    } else {
      els.curtain.style.top = '0px';
      els.curtain.style.bottom = `${100 - pct}%`;
    }
  }

  function toggleCurtain(force) {
    const next = typeof force === 'boolean' ? force : !state.curtain.visible;
    state.curtain.visible = next;
    if (els.curtain) els.curtain.hidden = !next;
    if (els.curtainBtn) {
      els.curtainBtn.classList.toggle('is-active', next);
      els.curtainBtn.setAttribute('aria-pressed', String(next));
    }
    syncAidsMenuIndicator();
    if (next) renderCurtainPosition();
  }

  function setupClassroomCurtain() {
    if (!els.curtain || !els.curtainGrip) return;
    let dragging = false;
    let pointerId = null;

    els.curtainGrip.addEventListener('pointerdown', (evt) => {
      if (evt.target.closest('button')) return;
      evt.preventDefault();
      evt.stopPropagation();
      dragging = true;
      pointerId = evt.pointerId;
      try { els.curtainGrip.setPointerCapture(evt.pointerId); } catch (_) {}
    });

    els.curtainGrip.addEventListener('pointermove', (evt) => {
      if (!dragging || evt.pointerId !== pointerId || !els.canvasStage) return;
      const rect = els.canvasStage.getBoundingClientRect();
      const rel = (evt.clientY - rect.top) / Math.max(1, rect.height);
      state.curtain.ratio = Math.max(0.12, Math.min(0.88, rel));
      renderCurtainPosition();
    });

    const endDrag = (evt) => {
      if (!dragging || (evt && evt.pointerId !== pointerId)) return;
      dragging = false;
      pointerId = null;
    };
    els.curtainGrip.addEventListener('pointerup', endDrag);
    els.curtainGrip.addEventListener('pointercancel', endDrag);

    if (els.curtainFlipBtn) {
      els.curtainFlipBtn.addEventListener('click', (evt) => {
        evt.stopPropagation();
        state.curtain.side = state.curtain.side === 'bottom' ? 'top' : 'bottom';
        renderCurtainPosition();
      });
    }
    if (els.curtainCloseBtn) {
      els.curtainCloseBtn.addEventListener('click', (evt) => {
        evt.stopPropagation();
        toggleCurtain(false);
      });
    }
  }

  // ------------------------- 套索魔法操作条（改色 / 复制 / 变虚线 / 存为解析图 / 删） -------------------------

  function hideLassoMagicBar() {
    state.lassoBarVisible = false;
    if (els.lassoBar) els.lassoBar.hidden = true;
  }

  function getActiveSelectedElements() {
    const selTool = state.tools.select;
    const box = selTool && selTool.selectionBox;
    if (!box || typeof box.getSelectedObjects !== 'function') return [];
    return box.getSelectedObjects().filter(Boolean);
  }

  function syncLassoMagicBar() {
    if (!els.lassoBar || !els.canvasStage || state.activeTool !== 'select') {
      hideLassoMagicBar();
      return;
    }
    const selTool = state.tools.select;
    const box = selTool && selTool.selectionBox;
    const elems = getActiveSelectedElements();
    if (!box || !elems.length) {
      hideLassoMagicBar();
      return;
    }
    const screenRegion = typeof box.getScreenRegion === 'function' ? box.getScreenRegion() : null;
    if (!screenRegion) {
      hideLassoMagicBar();
      return;
    }
    const imagesOnly = elems.length > 0 && elems.every((el) => isCanvasImageComponent(el));
    els.lassoBar.classList.toggle('is-images-only', imagesOnly);
    renderLassoExtensionSlot(imagesOnly);
    const stageW = els.canvasStage.clientWidth || 1000;
    const stageH = els.canvasStage.clientHeight || 700;
    const barHalfW = imagesOnly ? 135 : 195;
    const centerX = screenRegion.x + screenRegion.w / 2;
    const left = Math.max(barHalfW, Math.min(stageW - barHalfW, centerX));
    const preferredTop = screenRegion.y - 30;
    const top = preferredTop >= 76 ? preferredTop : Math.min(stageH - 22, screenRegion.y + screenRegion.h + 46);

    els.lassoBar.style.left = `${Math.round(left)}px`;
    els.lassoBar.style.top = `${Math.round(top)}px`;
    els.lassoBar.hidden = false;
    state.lassoBarVisible = true;
    const pasteBtn = els.lassoBar.querySelector('button[data-lasso-action="paste"]');
    if (pasteBtn) {
      pasteBtn.hidden = !(state.canvasClipboard && Array.isArray(state.canvasClipboard.elements) && state.canvasClipboard.elements.length > 0);
    }
    if (elems.length === 1) {
      const singleId = elems[0]?.getId?.();
      const paramEntry = singleId ? state.snappedShapeMap.get(singleId) : null;
      if (paramEntry) {
        state.activeParamShapeEntry = paramEntry;
        if (typeof ensureLaserLoop === 'function') ensureLaserLoop();
      }
    }
  }

  function copyElementsToCanvasClipboard(elems) {
    const engine = window.WhiteboardInkEngine;
    if (!Array.isArray(elems) || !elems.length) return false;
    let union = null;
    const clonedElements = [];
    const clonedShapes = [];
    elems.forEach((el) => {
      if (!el || typeof el.clone !== 'function') return;
      const copy = el.clone();
      clonedElements.push(copy);
      const b = el.getBBox?.();
      if (b && Number.isFinite(b.x) && Number.isFinite(b.y)) {
        union = union ? union.union(b) : b;
      }
      const origId = el.getId?.();
      const entry = origId ? state.snappedShapeMap.get(origId) : null;
      clonedShapes.push(
        entry && entry.shapeScreen && engine
          ? {
              shapeScreen: engine.cloneShape(entry.shapeScreen),
              color: entry.color,
              widthCanvas: entry.widthCanvas,
              dashLen: entry.dashLen,
              gapLen: entry.gapLen,
            }
          : null,
      );
    });
    if (!clonedElements.length || !union) return false;
    state.canvasClipboard = {
      elements: clonedElements,
      shapes: clonedShapes,
      unionBox: { x: union.x, y: union.y, w: union.w, h: union.h },
      copiedAt: Date.now(),
      pasteCount: 0,
    };
    const pasteBtn = els.lassoBar?.querySelector?.('button[data-lasso-action="paste"]');
    if (pasteBtn) pasteBtn.hidden = false;
    showToast(`已复制 ${clonedElements.length} 项，按 Ctrl+V 在鼠标位置粘贴`, 'info', 2000);
    return true;
  }

  function pasteCanvasClipboardAt(targetCanvasPt = null) {
    const clip = state.canvasClipboard;
    const editor = state.editor;
    const jd = window.jsdraw;
    const engine = window.WhiteboardInkEngine;
    if (!clip || !Array.isArray(clip.elements) || !clip.elements.length || !editor?.image || !editor?.viewport || !jd) {
      return false;
    }
    const vp = editor.viewport;
    const scale = Math.max(0.05, vp.getScaleFactor ? vp.getScaleFactor() : 1);
    let destCenter = targetCanvasPt;
    if (!destCenter || !Number.isFinite(destCenter.x) || !Number.isFinite(destCenter.y)) {
      if (state.lastPointerCanvas && Number.isFinite(state.lastPointerCanvas.x) && Number.isFinite(state.lastPointerCanvas.y)) {
        destCenter = { x: state.lastPointerCanvas.x, y: state.lastPointerCanvas.y };
      } else {
        const stageW = els.canvasStage?.clientWidth || 1000;
        const stageH = els.canvasStage?.clientHeight || 700;
        const c = vp.screenToCanvas(jd.Vec2.of(stageW / 2, stageH / 2));
        destCenter = { x: c.x, y: c.y };
      }
    }
    const srcCx = clip.unionBox.x + clip.unionBox.w / 2;
    const srcCy = clip.unionBox.y + clip.unionBox.h / 2;
    const jitter = (clip.pasteCount || 0) * (12 / scale);
    const dx = (destCenter.x - srcCx) + (Math.hypot(destCenter.x - srcCx, destCenter.y - srcCy) < 8 / scale ? (24 / scale + jitter) : 0);
    const dy = (destCenter.y - srcCy) + (Math.hypot(destCenter.x - srcCx, destCenter.y - srcCy) < 8 / scale ? (18 / scale + jitter) : 0);
    const transMat = jd.Mat33.translation(jd.Vec2.of(dx, dy));

    const freshCopies = [];
    const addCmds = [];
    const metaPairs = [];
    clip.elements.forEach((templateEl, idx) => {
      if (!templateEl || typeof templateEl.clone !== 'function') return;
      const cloneEl = templateEl.clone();
      if (typeof cloneEl.applyTransformation === 'function') {
        cloneEl.applyTransformation(transMat);
      }
      const shapeMeta = clip.shapes && clip.shapes[idx];
      if (shapeMeta && shapeMeta.shapeScreen && engine) {
        const movedShape = engine.cloneShape(shapeMeta.shapeScreen);
        translateShapeGeometry(movedShape, dx, dy);
        attachParametricMetadata(cloneEl, movedShape);
        metaPairs.push({ element: cloneEl, shapeMeta, movedShape });
      }
      freshCopies.push(cloneEl);
      addCmds.push(jd.EditorImage.addComponent(cloneEl, true));
    });
    if (!addCmds.length) return false;

    editor.dispatch(jd.uniteCommands(addCmds));
    clip.pasteCount = (clip.pasteCount || 0) + 1;

    metaPairs.forEach(({ element, shapeMeta, movedShape }) => {
      const reg = registerSnappedShape({
        element,
        rawStroke: null,
        shapeScreen: movedShape,
        color: shapeMeta.color,
        widthCanvas: shapeMeta.widthCanvas,
        dashLen: shapeMeta.dashLen,
        gapLen: shapeMeta.gapLen,
      });
      if (reg && Array.isArray(movedShape.anchors)) {
        state.shapeAnchorMap.set(element.getId(), movedShape.anchors);
      }
    });

    if (typeof state.tools.select?.setSelection === 'function') {
      if (state.activeTool !== 'select') selectTool('select');
      state.tools.select.setSelection(freshCopies);
      setTimeout(() => syncLassoMagicBar(), 20);
    }
    showToast(`已粘贴 ${freshCopies.length} 项（Ctrl+Z 可撤销）`, 'info', 1600);
    return true;
  }

  function duplicateSelectedElementsOffset(elems) {
    const editor = state.editor;
    const jd = window.jsdraw;
    const engine = window.WhiteboardInkEngine;
    if (!editor || !jd || !Array.isArray(elems) || !elems.length) return false;
    const scale = Math.max(0.05, editor.viewport?.getScaleFactor ? editor.viewport.getScaleFactor() : 1);
    const dx = 32 / scale;
    const dy = 22 / scale;
    const dupCmd = new jd.Duplicate(elems);
    const offset = jd.Mat33.translation(jd.Vec2.of(dx, dy));
    const shiftCmds = dupCmd.duplicates
      .filter((d) => typeof d.transformBy === 'function')
      .map((d) => d.transformBy(offset));
    editor.dispatch(jd.uniteCommands([dupCmd, ...shiftCmds]));

    if (engine && Array.isArray(dupCmd.duplicates)) {
      dupCmd.duplicates.forEach((dupEl, idx) => {
        const srcEl = elems[idx];
        const srcEntry = srcEl?.getId ? state.snappedShapeMap.get(srcEl.getId()) : null;
        if (srcEntry && srcEntry.shapeScreen && dupEl) {
          const movedShape = engine.cloneShape(srcEntry.shapeScreen);
          translateShapeGeometry(movedShape, dx, dy);
          registerSnappedShape({
            ...srcEntry,
            element: dupEl,
            rawStroke: null,
            shapeScreen: movedShape,
          });
        }
      });
    }
    if (typeof state.tools.select?.setSelection === 'function' && dupCmd.duplicates?.length) {
      state.tools.select.setSelection(dupCmd.duplicates);
      setTimeout(() => syncLassoMagicBar(), 20);
    } else {
      state.tools.select?.clearSelection?.();
      hideLassoMagicBar();
    }
    showToast(`已再放一份（${elems.length} 项，可直接拖动）`, 'info', 1800);
    return true;
  }

  function extractNormalizedStrokesFromElements(elems, union) {
    const jd = window.jsdraw;
    if (!jd || !Array.isArray(elems) || !union || union.w <= 0 || union.h <= 0) return null;
    const size = Math.max(union.w, union.h, 1);
    const padX = (size - union.w) * 0.5;
    const padY = (size - union.h) * 0.5;
    const norm = (x, y) => [
      Number(Math.max(0, Math.min(1, (x - union.x + padX) / size)).toFixed(4)),
      Number(Math.max(0, Math.min(1, (y - union.y + padY) / size)).toFixed(4)),
    ];
    const strokes = [];
    for (const el of elems) {
      if (strokes.length >= 16) break;
      if (!(el instanceof jd.Stroke) || !Array.isArray(el.parts) || !el.parts.length) continue;
      const pts = [];
      for (const part of el.parts) {
        if (part?.startPoint && Number.isFinite(part.startPoint.x) && Number.isFinite(part.startPoint.y)) {
          pts.push(norm(part.startPoint.x, part.startPoint.y));
        }
        if (Array.isArray(part?.commands)) {
          for (const cmd of part.commands) {
            const p = cmd?.point || cmd?.endPoint;
            if (p && Number.isFinite(p.x) && Number.isFinite(p.y)) {
              pts.push(norm(p.x, p.y));
            }
          }
        }
      }
      if (pts.length) {
        if (pts.length > 128) {
          const step = (pts.length - 1) / 127;
          const sampled = [];
          for (let i = 0; i < 128; i += 1) sampled.push(pts[Math.round(i * step)]);
          strokes.push(sampled);
        } else {
          strokes.push(pts);
        }
      }
    }
    return strokes.length ? strokes : null;
  }

  function renderElementsToPngDataUrl(elems, { pad = 20, dpr = 2, maxDim = 2200 } = {}) {
    const jd = window.jsdraw;
    if (!jd || !Array.isArray(elems) || !elems.length) return null;
    let union = null;
    let strokeCount = 0;
    elems.forEach((el) => {
      if (el instanceof jd.Stroke) strokeCount += 1;
      const b = el.getBBox?.();
      if (!b || !Number.isFinite(b.x) || !Number.isFinite(b.y)) return;
      union = union ? union.union(b) : b;
    });
    if (!union || union.w <= 0 || union.h <= 0) return null;

    const outW = Math.min(maxDim, Math.max(80, Math.round((union.w + pad * 2) * dpr)));
    const outH = Math.min(maxDim, Math.max(80, Math.round((union.h + pad * 2) * dpr)));
    const scale = Math.min(outW / (union.w + pad * 2), outH / (union.h + pad * 2));

    const canvas = document.createElement('canvas');
    canvas.width = outW;
    canvas.height = outH;
    const ctx = typeof canvas.getContext === 'function' ? canvas.getContext('2d') : null;
    if (!ctx) return null;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, outW, outH);

    const vp = new jd.Viewport(() => {});
    vp.updateScreenSize(jd.Vec2.of(outW, outH));
    vp.resetTransform(
      jd.Mat33.scaling2D(scale).rightMul(jd.Mat33.translation(jd.Vec2.of(-union.x + pad, -union.y + pad))),
    );
    const renderer = new jd.CanvasRenderer(ctx, vp);
    elems.forEach((el) => {
      try { el.render(renderer, vp.visibleRect); } catch (_) {}
    });

    const dataUrl = typeof canvas.toDataURL === 'function' ? canvas.toDataURL('image/png') : '';
    const bbox = { x: union.x, y: union.y, w: union.w, h: union.h };
    const strokes = extractNormalizedStrokesFromElements(elems, union);
    return { dataUrl, bbox, strokeCount, strokes };
  }

  async function saveSelectedRegionAsSolutionImage(elems) {
    if (!state.board || !state.board.publication_id) {
      showToast('自由白板未绑定题目，请使用菜单下载 PNG/SVG', 'info', 2400);
      return;
    }
    const rendered = renderElementsToPngDataUrl(elems);
    if (!rendered || !rendered.dataUrl) return;
    try {
      const data = await apiJson(`/api/whiteboards/${encodeURIComponent(state.board.id)}/save-solution-image`, {
        method: 'POST',
        body: JSON.stringify({ snapshot_data_url: rendered.dataUrl }),
      });
      showToast(data.message || '已将选区图形存为本题解析配图', 'success', 3400);
    } catch (err) {
      showToast(err.message || '保存解析配图失败', 'error', 3600);
    }
  }

  function convertSelectedStrokesToDashed(elems) {
    const editor = state.editor;
    const jd = window.jsdraw;
    const engine = window.WhiteboardInkEngine;
    if (!editor || !jd || !engine) return;

    const strokes = elems.filter((el) => el instanceof jd.Stroke && Array.isArray(el.parts) && el.parts.length > 0);
    if (!strokes.length) {
      showToast('请选中至少一条手写笔迹', 'info', 1800);
      return;
    }

    const scale = Math.max(0.05, editor.viewport?.getScaleFactor ? editor.viewport.getScaleFactor() : 1);
    const dashCanvas = 11 / scale;
    const gapCanvas = 7.5 / scale;
    const toAdd = [];
    const toErase = [];

    strokes.forEach((st) => {
      const styleInfo = st.getStyle ? st.getStyle() : {};
      const color = styleInfo.color || jd.Color4.fromHex('#1c242b');
      const firstPart = st.parts[0];
      const strokeWidth = firstPart?.style?.stroke?.width || (3 / scale);
      const subpaths = [];

      st.parts.forEach((part) => {
        const pts = [];
        if (part.startPoint) pts.push({ x: part.startPoint.x, y: part.startPoint.y });
        if (Array.isArray(part.commands)) {
          part.commands.forEach((cmd) => {
            if (cmd.point) pts.push({ x: cmd.point.x, y: cmd.point.y });
            else if (cmd.endPoint) pts.push({ x: cmd.endPoint.x, y: cmd.endPoint.y });
          });
        }
        if (pts.length >= 2) {
          const dashedSegs = engine.dashPolyline(pts, dashCanvas, gapCanvas);
          dashedSegs.forEach((seg) => subpaths.push({ points: seg, closed: false }));
        }
      });

      const rebuilt = engine.buildJsDrawStrokeFromSubpaths(jd, editor.viewport, subpaths, {
        color,
        widthCanvas: strokeWidth,
        isScreenSpace: false,
      });
      if (rebuilt) {
        toErase.push(st);
        toAdd.push(rebuilt);
      }
    });

    if (!toAdd.length) return;
    const cmds = [
      new jd.Erase(toErase),
      ...toAdd.map((s) => jd.EditorImage.addComponent(s, true)),
    ];
    editor.dispatch(jd.uniteCommands(cmds));
    state.tools.select?.clearSelection?.();
    hideLassoMagicBar();
    showToast(`已将 ${toAdd.length} 笔转为虚线`, 'info', 1800);
  }

  // 通用插件套索选区扩展槽（与任何具体插件完全解耦，无插件注册时隐藏零占位）
  const lassoExtensionActions = new Map();

  function renderLassoExtensionSlot(imagesOnly = false) {
    const slot = els.lassoExtSlot;
    if (!slot) return;
    slot.replaceChildren();
    let visibleCount = 0;
    for (const spec of lassoExtensionActions.values()) {
      if (spec.hideWhenImagesOnly && imagesOnly) continue;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'wb-lasso-btn';
      btn.dataset.lassoExtId = spec.id;
      btn.textContent = spec.label;
      btn.title = spec.title || spec.label;
      slot.appendChild(btn);
      visibleCount += 1;
    }
    slot.hidden = visibleCount === 0;
  }

  function registerLassoAction(spec) {
    if (
      !spec ||
      typeof spec !== 'object' ||
      typeof spec.id !== 'string' ||
      !spec.id.trim() ||
      typeof spec.label !== 'string' ||
      !spec.label.trim() ||
      typeof spec.onSelect !== 'function'
    ) {
      return () => {};
    }
    const id = spec.id.trim();
    const entry = {
      id,
      label: spec.label.trim().slice(0, 16),
      title: String(spec.title || spec.label).trim().slice(0, 80),
      hideWhenImagesOnly: Boolean(spec.hideWhenImagesOnly),
      onSelect: spec.onSelect,
    };
    lassoExtensionActions.set(id, entry);
    renderLassoExtensionSlot(Boolean(els.lassoBar?.classList?.contains('is-images-only')));
    return () => {
      if (lassoExtensionActions.get(id) === entry) {
        lassoExtensionActions.delete(id);
        renderLassoExtensionSlot(Boolean(els.lassoBar?.classList?.contains('is-images-only')));
      }
    };
  }

  function setupLassoMagicBar() {
    if (!els.lassoBar) return;
    els.lassoBar.addEventListener('pointerdown', (evt) => evt.stopPropagation());
    els.lassoBar.addEventListener('click', (evt) => {
      evt.stopPropagation();
      const editor = state.editor;
      const jd = window.jsdraw;
      const elems = getActiveSelectedElements();
      if (!editor || !jd || !elems.length) {
        hideLassoMagicBar();
        return;
      }

      const extBtn = evt.target.closest('button[data-lasso-ext-id]');
      if (extBtn) {
        const spec = lassoExtensionActions.get(extBtn.dataset.lassoExtId);
        if (spec) {
          const rendered = renderElementsToPngDataUrl(elems);
          if (rendered && rendered.dataUrl) {
            const rawScreenRegion = state.tools.select?.selectionBox?.getScreenRegion?.() || null;
            const screenRegion = rawScreenRegion
              ? {
                  x: Math.round(rawScreenRegion.x || 0),
                  y: Math.round(rawScreenRegion.y || 0),
                  w: Math.round(rawScreenRegion.w || 0),
                  h: Math.round(rawScreenRegion.h || 0),
                }
              : null;
            try {
              spec.onSelect({
                dataUrl: rendered.dataUrl,
                bbox: rendered.bbox,
                screenRegion,
                widthPx: screenRegion ? screenRegion.w : Math.round(rendered.bbox?.w || 0),
                heightPx: screenRegion ? screenRegion.h : Math.round(rendered.bbox?.h || 0),
                strokeCount: rendered.strokeCount,
                strokes: rendered.strokes,
                clearSelection: () => {
                  state.tools.select?.clearSelection?.();
                  hideLassoMagicBar();
                },
              });
            } catch (err) {
              console.error('[whiteboard] lasso extension action failed:', err);
            }
          }
        }
        return;
      }

      const colorBtn = evt.target.closest('button[data-lasso-color]');
      if (colorBtn) {
        const color = hexToColor4(colorBtn.dataset.lassoColor, 1);
        const cmds = elems
          .filter((el) => typeof el.updateStyle === 'function')
          .map((el) => el.updateStyle({ color }));
        if (cmds.length) {
          editor.dispatch(jd.uniteCommands(cmds));
          showToast('已批量更换选中笔迹颜色', 'info', 1600);
        }
        return;
      }

      const actBtn = evt.target.closest('button[data-lasso-action]');
      if (!actBtn) return;
      const action = actBtn.dataset.lassoAction;

      if (action === 'scale-down' || action === 'scale-up') {
        const factor = action === 'scale-up' ? 1.18 : 0.85;
        let union = null;
        elems.forEach((el) => {
          const b = el.getBBox?.();
          if (!b || !Number.isFinite(b.x) || !Number.isFinite(b.y)) return;
          union = union ? union.union(b) : b;
        });
        if (!union || union.w <= 0 || union.h <= 0) return;
        const nextW = union.w * factor;
        const nextH = union.h * factor;
        if (Math.min(nextW, nextH) < 32 || Math.max(nextW, nextH) > 4200) {
          showToast(action === 'scale-up' ? '已达到最大缩放尺寸' : '已达到最小缩放尺寸', 'info', 1400);
          return;
        }
        const center = jd.Vec2.of(union.x + union.w / 2, union.y + union.h / 2);
        const scaleMat = jd.Mat33.scaling2D(factor, center);
        const cmds = elems
          .map((el) => {
            if (typeof el.setZIndexAndTransformBy === 'function' && typeof el.getZIndex === 'function') {
              const z = el.getZIndex();
              return el.setZIndexAndTransformBy(scaleMat, z, z);
            }
            if (typeof el.transformBy === 'function') return el.transformBy(scaleMat);
            return null;
          })
          .filter(Boolean);
        if (cmds.length) {
          state.suppressStrokeTelemetry = elems.every((el) => isCanvasImageComponent(el));
          try {
            editor.dispatch(jd.uniteCommands(cmds));
          } finally {
            state.suppressStrokeTelemetry = false;
          }
          if (typeof state.tools.select?.setSelection === 'function') {
            state.tools.select.setSelection(elems);
          }
          setTimeout(() => syncLassoMagicBar(), 20);
        }
      } else if (action === 'copy') {
        copyElementsToCanvasClipboard(elems);
      } else if (action === 'duplicate-offset' || action === 'duplicate') {
        duplicateSelectedElementsOffset(elems);
      } else if (action === 'paste') {
        pasteCanvasClipboardAt();
      } else if (action === 'dashed') {
        convertSelectedStrokesToDashed(elems);
      } else if (action === 'save-solution-fig') {
        void saveSelectedRegionAsSolutionImage(elems);
      } else if (action === 'delete') {
        editor.dispatch(new jd.Erase(elems));
        state.tools.select?.clearSelection?.();
        hideLassoMagicBar();
        showToast(`已删除 ${elems.length} 项（Ctrl+Z 可恢复）`, 'info', 1800);
      }
    });
  }

  function fitAllContentToView({ fromShortcut = false } = {}) {
    if (
      fromShortcut &&
      (els.canvasStage?.classList.contains('is-ink-drawing') || Date.now() - (state.lastPenActivityAt || 0) < 550)
    ) {
      return;
    }
    const editor = state.editor;
    const jd = window.jsdraw;
    if (!editor?.image || !editor?.viewport || !jd?.Mat33 || !jd?.Vec2) return;
    const elems = editor.image.getAllElements().filter((el) => el && !(typeof el.isBackground === 'function' && el.isBackground()));
    if (!elems.length) {
      editor.viewport.resetTransform(jd.Mat33.identity);
      editor.queueRerender?.();
      showToast('已回到默认画布视野', 'info', 1400);
      return;
    }
    let union = null;
    elems.forEach((el) => {
      const b = el.getBBox?.();
      if (!b || !Number.isFinite(b.x) || !Number.isFinite(b.y)) return;
      union = union ? union.union(b) : b;
    });
    if (!union || union.w <= 0 || union.h <= 0) return;

    const stageW = els.canvasStage?.clientWidth || 1000;
    const stageH = els.canvasStage?.clientHeight || 700;
    const padX = 48;
    const topPad = 76;
    const botPad = 36;
    const availW = Math.max(120, stageW - padX * 2);
    const availH = Math.max(120, stageH - topPad - botPad);
    const scale = Math.max(0.2, Math.min(1.8, Math.min(availW / union.w, availH / union.h)));
    const tx = Math.round((stageW - union.w * scale) / 2 - union.x * scale);
    const ty = Math.round(topPad + (availH - union.h * scale) / 2 - union.y * scale);
    applyViewportSpec({ scale, tx, ty });
    showToast('已缩放适应全部板书', 'info', 1400);
  }

  function toggleShortcutsModal(force) {
    if (!els.shortcutsModal) return;
    const willOpen = typeof force === 'boolean' ? force : els.shortcutsModal.hidden;
    els.shortcutsModal.hidden = !willOpen;
    if (willOpen) {
      closeToolPopover();
      if (els.exportMenu) els.exportMenu.hidden = true;
    }
  }

  function adjustActivePenThickness(delta) {
    if (state.activeTool && state.activeTool.startsWith('pen-')) {
      const idx = Number(state.activeTool.slice(4));
      const cfg = state.penConfigs[idx];
      if (!cfg) return;
      const step = cfg.isHighlighter ? 4 : (delta > 0 ? 0.5 : -0.5);
      const next = Math.max(1, Math.min(cfg.max || 24, Math.round((cfg.thickness + (delta > 0 ? Math.abs(step) : -Math.abs(step))) * 2) / 2));
      cfg.thickness = next;
      applyPenConfig(idx, { persist: true });
      if (state.openPopoverTool === state.activeTool) syncPopoverContents(state.activeTool);
      showToast(`当前画笔粗细：${next}px`, 'info', 1100);
    } else if (state.activeTool === 'eraser') {
      const next = Math.max(4, Math.min(60, state.eraserConfig.thickness + (delta > 0 ? 4 : -4)));
      state.eraserConfig.thickness = next;
      applyEraserConfig();
      if (state.openPopoverTool === 'eraser') syncPopoverContents('eraser');
      showToast(`橡皮擦范围：${next}px`, 'info', 1100);
    }
  }

  function toggleActivePenDashed() {
    if (!state.activeTool || !state.activeTool.startsWith('pen-')) {
      showToast('切换到画笔后再按 D 切换虚线', 'info', 1500);
      return;
    }
    const idx = Number(state.activeTool.slice(4));
    const cfg = state.penConfigs[idx];
    if (!cfg) return;
    cfg.dashed = !cfg.dashed;
    applyPenConfig(idx, { persist: true });
    if (state.openPopoverTool === state.activeTool) syncPopoverContents(state.activeTool);
    showToast(cfg.dashed ? '已切为虚线（辅助线模式）' : '已切回实线', 'info', 1500);
  }

  function clearEditorOverlayState() {
    state.shapeAnchorMap.clear();
    state.snappedShapeMap.clear();
    if (typeof cancelShapeDrag === 'function') cancelShapeDrag();
    if (typeof clearArmedShapeMove === 'function') clearArmedShapeMove();
    if (typeof hideAxesPrompt === 'function') hideAxesPrompt();
    if (typeof cancelPhotoManipulations === 'function') cancelPhotoManipulations();
    if (typeof clearCanvasImageOverlay === 'function') clearCanvasImageOverlay();
    if (typeof hideCardFigBar === 'function') hideCardFigBar();
    if (els.cardFigHandle) els.cardFigHandle.hidden = true;
    if (typeof hideCardResizeBar === 'function') hideCardResizeBar();
    if (els.cardResizeHandle) els.cardResizeHandle.hidden = true;
    if (state.dismissedAxesPairs) state.dismissedAxesPairs.clear();
    hideSnapPill();
    hideLassoMagicBar();
  }

  function softResetEditorInstance(editor) {
    const jd = window.jsdraw;
    if (!editor || !editor.image || !jd) return false;
    try {
      clearEditorOverlayState();
      state.suppressCommandEvents = true;
      try {
        const elems = typeof editor.image.getAllElements === 'function' ? editor.image.getAllElements() : [];
        const bgs = typeof editor.image.getBackgroundComponents === 'function' ? editor.image.getBackgroundComponents() : [];
        const toErase = [...elems, ...bgs].filter(Boolean);
        if (toErase.length > 0 && jd.Erase) {
          editor.dispatchNoAnnounce(new jd.Erase(toErase), false);
        } else if (toErase.length > 0 && typeof editor.image.removeElementDirectly === 'function') {
          toErase.forEach((el) => editor.image.removeElementDirectly(el));
        }
        // O(1) 清空 undo/redo 历史栈，不销毁 Editor 实例与 DOM
        if (editor.history && typeof editor.history.constructor === 'function') {
          try {
            editor.history = new editor.history.constructor(
              editor,
              editor.history.announceRedoCallback,
              editor.history.announceUndoCallback,
            );
          } catch (_) {
            /* ignore custom history ctor */
          }
        }
        if (editor.viewport && jd.Mat33?.identity && typeof editor.viewport.resetTransform === 'function') {
          editor.viewport.resetTransform(jd.Mat33.identity);
        }
        editor.clearWetInk?.();
        editor.queueRerender?.();
      } finally {
        state.suppressCommandEvents = false;
      }
      syncUndoRedoButtons();
      wbPerf.recordEditorReuse();
      wbPerf.mark('wb:editor:mounted');
      return true;
    } catch (_) {
      return false;
    }
  }

  function mountEditor({ forceRebuild = false } = {}) {
    if (!window.jsdraw || !window.jsdraw.Editor) {
      showToast('未能加载 js-draw 白板引擎，请刷新重试', 'error', 5000);
      return null;
    }
    // #95 C: 切换画板优先复用已有 Editor 实例（软重置文档与历史栈），避免销毁重建引擎与清空画布 DOM
    if (state.editor && !forceRebuild && softResetEditorInstance(state.editor)) {
      return state.editor;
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
    clearEditorOverlayState();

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
    // #95 C: 复用 Editor 的同时缓存 getAllElements() 结果：该调用会遍历整棵元素树并排序，
    // 一次落笔会在 CommandDone/存档/激光定位等多处重复调用；在增删元素或重排时失效即可。
    try {
      if (typeof window.WhiteboardPerf?.installElementListCache === 'function') {
        window.WhiteboardPerf.installElementListCache(editor.image);
      }
    } catch (_) {
      /* 旧版 perf 脚本或异常时保持原始 getAllElements 行为 */
    }
    // 使用题有据定制悬浮工具台，不再挂载 js-draw 默认工具栏与移动弹窗
    // #70 Part 2: 修复 Windows HiDPI（125%/150%/200%）下 js-draw RenderingCache 把
    // maxScale 钳死在 Math.max(1, 1.3/dpr) 导致 2 次打开白板后题卡与笔迹退化为 1× 模糊瓦片的问题，
    // 同时在干/湿墨水层和瓦片渲染器上启用高质量重采样（imageSmoothingQuality = 'high'）。
    try {
      const dpr = Math.max(1, Number(window.devicePixelRatio) || 1);
      const disp = editor.display;
      const applyHighQuality = (renderer) => {
        const c = renderer && renderer.ctx;
        if (c) {
          c.imageSmoothingEnabled = true;
          if ('imageSmoothingQuality' in c) c.imageSmoothingQuality = 'high';
        }
        return renderer;
      };
      if (disp) {
        applyHighQuality(disp.dryInkRenderer);
        applyHighQuality(disp.wetInkRenderer);
        const cacheProps = disp.cache?.sharedState?.props;
        if (cacheProps) {
          cacheProps.maxScale = Math.min(1, 1.05 / dpr);
          if (typeof cacheProps.createRenderer === 'function') {
            const origCreate = cacheProps.createRenderer;
            cacheProps.createRenderer = () => applyHighQuality(origCreate());
          }
        }
      }
    } catch (_) {
      /* graceful fallback on older/mocked display */
    }

    const basePens = editor.toolController.getMatchingTools(PenTool);
    // 扩展到 5 支 OneNote 风格独立画笔槽（墨黑 / 朱红 / 钴蓝 / 松翠 / 荧光笔）
    const extraPens = [];
    while (basePens.length + extraPens.length < state.penConfigs.length) {
      const slotIdx = basePens.length + extraPens.length;
      const newPen = new PenTool(editor, `画笔 ${slotIdx + 1}`, {
        color: hexToColor4(state.penConfigs[slotIdx].color, state.penConfigs[slotIdx].alpha),
        thickness: state.penConfigs[slotIdx].thickness,
      });
      if (typeof newPen.setToolGroup === 'function' && editor.toolController.primaryToolGroup) {
        newPen.setToolGroup(editor.toolController.primaryToolGroup);
      }
      extraPens.push(newPen);
    }
    if (extraPens.length && basePens.length && typeof editor.toolController.insertToolsAfter === 'function') {
      editor.toolController.insertToolsAfter(basePens[basePens.length - 1], extraPens);
    } else {
      extraPens.forEach((p) => editor.toolController.addPrimaryTool?.(p));
    }

    const pens = editor.toolController.getMatchingTools(PenTool);
    const eraser = editor.toolController.getMatchingTools(EraserTool)[0] || null;
    const select = editor.toolController.getMatchingTools(SelectionTool)[0] || null;
    const text = editor.toolController.getMatchingTools(TextTool)[0] || null;
    const panTools = editor.toolController.getMatchingTools(PanZoomTool);
    const primaryPan = panTools.find((t) => editor.toolController.getPrimaryTools().includes(t)) || panTools[1] || null;
    // 禁用 js-draw 内置的键盘旋转/缩放/单键切工具（会与 R 直尺 / I 插空 / L 激光笔 / 1-5 画笔冲突）
    panTools.forEach((t) => {
      if (t !== primaryPan && typeof t.setModeEnabled === 'function' && window.jsdraw.PanZoomMode) {
        t.setModeEnabled(window.jsdraw.PanZoomMode.Keyboard, false);
      }
    });
    if (window.jsdraw.ToolSwitcherShortcut) {
      editor.toolController.getMatchingTools(window.jsdraw.ToolSwitcherShortcut).forEach((t) => {
        if (typeof t.setEnabled === 'function') t.setEnabled(false);
      });
    }

    state.tools = { pens, eraser, select, text, pan: primaryPan };
    for (let i = 0; i < Math.min(state.penConfigs.length, pens.length); i += 1) {
      enhancePenTool(pens[i], i);
      applyPenConfig(i);
    }
    applyEraserConfig();
    applySelectConfig();
    configureLassoSelectionBehavior();
    applyTextConfig();

    editor.notifier.on(EditorEventType.ViewportChanged, () => {
      repositionSpatialPins();
      repositionVisualCues();
      if (state.lassoBarVisible) syncLassoMagicBar();
      if (typeof syncPhotoOverlays === 'function') syncPhotoOverlays();
      if (state.lastSnappedEntry && els.snapPill && !els.snapPill.hidden) {
        showSnapPill(state.lastSnappedEntry);
      }
      if (state.axesPrompt?.visible) {
        positionAxesPrompt();
      }
      if (state.armedShapeMoveEntry || (state.lastSnappedEntry && els.snapPill && !els.snapPill.hidden)) {
        ensureLaserLoop();
      }
    });

    editor.notifier.on(EditorEventType.UndoRedoStackUpdated, (evt) => {
      syncUndoRedoButtons();
      archiveRuntime.nextCommandIsRedo = Boolean(evt && Number(evt.stackUpdateType) === 2);
    });

    editor.notifier.on(EditorEventType.CommandDone, (evt) => {
      syncUndoRedoButtons();
      if (typeof syncQuestionCardReference === 'function') syncQuestionCardReference();
      if (typeof syncPhotoOverlays === 'function') syncPhotoOverlays();
      syncAllSnappedEntryGeometry();
      if (state.suppressCommandEvents) return;
      state.dirty = true;
      setSaveBadge('未保存…', 'dirty');
      const nowMs = Date.now();
      const cmd = evt && evt.command;
      const isParametricRebuild = Boolean(state.isParametricRebuild);
      const isErase = !isParametricRebuild && Boolean(Erase && cmd instanceof Erase);
      const wasRedo = Boolean(archiveRuntime.nextCommandIsRedo);
      archiveRuntime.nextCommandIsRedo = false;
      archiveRecordBoardChange(wasRedo ? 'redo' : 'done', wasRedo ? {} : { erase_command: isErase });
      let answerSlot = null;
      const companionMonitoring = isCompanionMonitoringEnabled();
      if (!state.suppressStrokeTelemetry) {
        syncStrokeTimeline({ now: nowMs, isParametricRebuild });
        scheduleHistoryFrameCapture({ force: isErase });
        if (!isErase && !isParametricRebuild) {
          const slotHit = companionMonitoring ? detectLatestStrokeAnswerSlot() : null;
          if (slotHit) answerSlot = { answerZone: slotHit.zone, answerTarget: slotHit.target };
        }
      }
      if (companionMonitoring) {
        emitCompanionEvent('ink', {
          kind: isErase ? 'erase' : 'stroke',
          nowMs,
          suppressTelemetry: Boolean(state.suppressStrokeTelemetry),
          answerSlot,
        });
      }
      scheduleAutoSave();
      if (state.activeTool === 'select') setTimeout(() => syncLassoMagicBar(), 30);
    });

    editor.notifier.on(EditorEventType.CommandUndone, () => {
      syncUndoRedoButtons();
      cancelShapeDrag();
      clearArmedShapeMove();
      hideAxesPrompt();
      hideSnapPill();
      if (typeof cancelPhotoManipulations === 'function') cancelPhotoManipulations();
      if (typeof syncQuestionCardReference === 'function') syncQuestionCardReference();
      if (typeof syncPhotoOverlays === 'function') syncPhotoOverlays();
      if (state.suppressCommandEvents) return;
      state.dirty = true;
      setSaveBadge('未保存…', 'dirty');
      syncStrokeTimeline({ now: Date.now() });
      scheduleHistoryFrameCapture({ force: true });
      archiveRecordBoardChange('undo');
      if (isCompanionMonitoringEnabled()) {
        emitCompanionEvent('ink', { kind: 'undo', nowMs: Date.now(), suppressTelemetry: false });
      }
      scheduleAutoSave();
      if (state.activeTool === 'select') setTimeout(() => syncLassoMagicBar(), 30);
    });

    state.editor = editor;
    if (!state.geoController && window.WhiteboardGeoUI?.createGeoController) {
      state.geoController = window.WhiteboardGeoUI.createGeoController({
        getState: () => state,
        getEditor: () => state.editor,
        getCanvasHost: () => els.canvasHost,
        showToast,
        hideSnapPill,
        hideLassoMagicBar,
        closeToolPopover,
        selectTool,
      });
      window.__wbGeo = state.geoController;
    }
    if (state.geoController) state.geoController.syncFromCanvas();
    selectTool(state.activeTool || 'pen-0');
    applyPalmRejection(state.palmReject);
    attachCoalescedPenPipeline(editor);
    attachWebViewInkBoost(editor);
    syncUndoRedoButtons();
    resizeLaserCanvas();
    wbPerf.recordEditorMount();
    wbPerf.mark('wb:editor:mounted');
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

  function computeTightSnapshotCrop(
    contentRects,
    screenW,
    screenH,
    { pad = 36, minW = 320, minH = 200, maxAreaRatio = 0.78 } = {},
  ) {
    const sw = Math.max(1, Number(screenW) || 1);
    const sh = Math.max(1, Number(screenH) || 1);
    const full = { x: 0, y: 0, w: sw, h: sh, cropped: false };
    if (!Array.isArray(contentRects) || contentRects.length === 0) return full;

    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    let found = false;
    contentRects.forEach((r) => {
      if (!r) return;
      const rx = Number(r.x);
      const ry = Number(r.y);
      const rw = Number(r.w);
      const rh = Number(r.h);
      if (![rx, ry, rw, rh].every(Number.isFinite) || rw <= 0 || rh <= 0) return;
      const ix1 = Math.max(0, rx);
      const iy1 = Math.max(0, ry);
      const ix2 = Math.min(sw, rx + rw);
      const iy2 = Math.min(sh, ry + rh);
      if (ix2 <= ix1 || iy2 <= iy1) return;
      minX = Math.min(minX, ix1);
      minY = Math.min(minY, iy1);
      maxX = Math.max(maxX, ix2);
      maxY = Math.max(maxY, iy2);
      found = true;
    });
    if (!found) return full;

    let x1 = Math.max(0, minX - pad);
    let y1 = Math.max(0, minY - pad);
    let x2 = Math.min(sw, maxX + pad);
    let y2 = Math.min(sh, maxY + pad);

    const effMinW = Math.min(sw, Math.max(1, minW));
    const effMinH = Math.min(sh, Math.max(1, minH));
    if (x2 - x1 < effMinW) {
      const cx = (x1 + x2) / 2;
      x1 = cx - effMinW / 2;
      x2 = cx + effMinW / 2;
      if (x1 < 0) { x2 = Math.min(sw, x2 - x1); x1 = 0; }
      if (x2 > sw) { x1 = Math.max(0, x1 - (x2 - sw)); x2 = sw; }
    }
    if (y2 - y1 < effMinH) {
      const cy = (y1 + y2) / 2;
      y1 = cy - effMinH / 2;
      y2 = cy + effMinH / 2;
      if (y1 < 0) { y2 = Math.min(sh, y2 - y1); y1 = 0; }
      if (y2 > sh) { y1 = Math.max(0, y1 - (y2 - sh)); y2 = sh; }
    }

    const x = Math.max(0, Math.floor(x1));
    const y = Math.max(0, Math.floor(y1));
    const w = Math.max(1, Math.min(sw - x, Math.ceil(x2) - x));
    const h = Math.max(1, Math.min(sh - y, Math.ceil(y2) - y));
    if ((w * h) >= (sw * sh * maxAreaRatio)) return full;
    return { x, y, w, h, cropped: true };
  }

  function formatQuestionCardLabel({ figureWidth = 0, cardWidth = 0, layoutMode = 'row', independent = false, frameless = false, framelessVersion = 3 } = {}) {
    const fw = Math.max(0, Math.round(Number(figureWidth) || 0));
    const cw = Math.max(0, Math.round(Number(cardWidth) || 0));
    const ly = layoutMode === 'column' ? 'column' : 'row';
    let label = `${CARD_LABEL_PREFIX}|fw=${fw}|cw=${cw}|ly=${ly}`;
    if (independent) label += '|ind=1';
    if (frameless) label += `|fl=${Math.max(1, Math.round(Number(framelessVersion) || 3))}`;
    return label;
  }

  function parseQuestionCardLabel(rawLabel) {
    const text = String(rawLabel || '').trim();
    if (!text.startsWith(CARD_LABEL_PREFIX)) {
      return { isCard: false, legacy: false, figureWidth: null, cardWidth: null, layoutMode: null, independent: false, frameless: false, framelessVersion: 0 };
    }
    const meta = { isCard: true, legacy: false, figureWidth: null, cardWidth: null, layoutMode: null, independent: false, frameless: false, framelessVersion: 0 };
    text.split('|').slice(1).forEach((part) => {
      const idx = part.indexOf('=');
      if (idx <= 0) return;
      const k = part.slice(0, idx).trim();
      const v = part.slice(idx + 1).trim();
      if (k === 'fw') {
        const n = Number(v);
        if (Number.isFinite(n) && n >= 0) meta.figureWidth = n;
      } else if (k === 'cw') {
        const n = Number(v);
        if (Number.isFinite(n) && n > 0) meta.cardWidth = n;
      } else if (k === 'ly' && (v === 'row' || v === 'column')) {
        meta.layoutMode = v;
      } else if (k === 'ind') {
        meta.independent = v === '1' || v === 'true';
      } else if (k === 'fl') {
        const num = Number(v);
        if (Number.isFinite(num) && num >= 1) {
          meta.frameless = true;
          meta.framelessVersion = Math.trunc(num);
        } else if (v === 'true') {
          meta.frameless = true;
          meta.framelessVersion = 1;
        }
      }
    });
    return meta;
  }

  const CARD_FIGURE_LABEL_PREFIX = 'tiyouju-question-figure';
  const FIGURE_ANCHOR_SNAP_PX = 24;

  function formatQuestionFigureLabel({ figId = '', slot = 'stem', figIndex = 0, widthMm = 0, ax = 0, ay = 0 } = {}) {
    const cleanId = String(figId || '').replace(/\|/g, '_');
    const cleanSlot = window.QBCard ? window.QBCard.normalizeSlot(slot) : (String(slot || 'stem') || 'stem');
    const idx = Number.isInteger(Number(figIndex)) ? Number(figIndex) : 0;
    const wmm = Math.round(Math.max(0, Number(widthMm) || 0) * 10) / 10;
    const rx = Math.round((Number(ax) || 0) * 10000) / 10000;
    const ry = Math.round((Number(ay) || 0) * 10000) / 10000;
    return `${CARD_FIGURE_LABEL_PREFIX}|id=${cleanId}|slot=${cleanSlot}|idx=${idx}|wmm=${wmm}|ax=${rx}|ay=${ry}`;
  }

  function parseQuestionFigureLabel(rawLabel) {
    const text = String(rawLabel || '').trim();
    if (!text.startsWith(CARD_FIGURE_LABEL_PREFIX)) {
      return { isFigure: false, figId: '', slot: 'stem', figIndex: -1, widthMm: null, ax: null, ay: null };
    }
    const meta = { isFigure: true, figId: '', slot: 'stem', figIndex: -1, widthMm: null, ax: null, ay: null };
    text.split('|').slice(1).forEach((part) => {
      const idx = part.indexOf('=');
      if (idx <= 0) return;
      const k = part.slice(0, idx).trim();
      const v = part.slice(idx + 1).trim();
      if (k === 'id') meta.figId = v;
      else if (k === 'slot') meta.slot = v || 'stem';
      else if (k === 'idx' && Number.isFinite(Number(v))) meta.figIndex = Math.trunc(Number(v));
      else if (k === 'wmm' && Number.isFinite(Number(v)) && Number(v) > 0) meta.widthMm = Math.round(Number(v) * 10) / 10;
      else if (k === 'ax' && Number.isFinite(Number(v))) meta.ax = Number(v);
      else if (k === 'ay' && Number.isFinite(Number(v))) meta.ay = Number(v);
    });
    return meta;
  }

  function computeFigureAnchorSnap(droppedCanvasPt, anchorCanvasPt, vpScale = 1, snapThresholdPx = FIGURE_ANCHOR_SNAP_PX) {
    if (!droppedCanvasPt || !anchorCanvasPt) return { snapped: false, x: droppedCanvasPt?.x || 0, y: droppedCanvasPt?.y || 0 };
    const scale = Math.max(0.05, Number(vpScale) || 1);
    const distScreen = Math.hypot(droppedCanvasPt.x - anchorCanvasPt.x, droppedCanvasPt.y - anchorCanvasPt.y) * scale;
    if (distScreen <= snapThresholdPx) {
      return { snapped: true, x: anchorCanvasPt.x, y: anchorCanvasPt.y, distScreen };
    }
    return { snapped: false, x: droppedCanvasPt.x, y: droppedCanvasPt.y, distScreen };
  }

  function resolveQuestionFigureAnchorCanvasPos(figMeta) {
    if (!figMeta?.isFigure) return null;
    const cardEl = findLiveQuestionCardElement();
    const cardBox = cardEl ? safeElementBBox(cardEl) : null;
    if (!cardBox || cardBox.w <= 0 || cardBox.h <= 0) return null;
    const regions = Array.isArray(state.questionCardRegions) ? state.questionCardRegions : [];
    const matched = regions.find((r) => r && r.kind === 'figure' && figMeta.figId && r.figId === figMeta.figId);
    const rx = matched ? matched.rx : figMeta.ax;
    const ry = matched ? matched.ry : figMeta.ay;
    if (!Number.isFinite(rx) || !Number.isFinite(ry)) return null;
    return { x: cardBox.x + rx * cardBox.w, y: cardBox.y + ry * cardBox.h };
  }

  function persistQuestionFigureWidthMm(el, figMeta, rawWidthMm) {
    if (!figMeta?.isFigure) return null;
    const clampedMm = window.QBCard ? window.QBCard.clampWidthMm(rawWidthMm) : Math.round(Math.max(5, Math.min(178, Number(rawWidthMm) || 40)) * 10) / 10;
    if (!clampedMm) return null;
    const updatedLabel = formatQuestionFigureLabel({ ...figMeta, widthMm: clampedMm });
    try {
      if (el?.image?.image && typeof el.image.image.setAttribute === 'function') {
        el.image.image.setAttribute('alt', updatedLabel);
        el.image.image.setAttribute('aria-label', updatedLabel);
      }
      if (typeof el?.setAltText === 'function') el.setAltText(updatedLabel);
    } catch (_) {
      /* ignore js-draw internal label setter differences */
    }
    const q = state.board && state.board.question;
    const figs = q?.content && Array.isArray(q.content.figures) ? q.content.figures : null;
    if (figs && figMeta.figIndex >= 0 && figMeta.figIndex < figs.length && figs[figMeta.figIndex] && typeof figs[figMeta.figIndex] === 'object') {
      figs[figMeta.figIndex].width_mm = clampedMm;
      const pubId = q.publication_id || q.id;
      const sourceQid = q.question_id;
      const patchBody = JSON.stringify({ figures: [{ index: figMeta.figIndex, width_mm: clampedMm }], by: 'human' });
      const headers = { 'Content-Type': 'application/json', 'X-QB-Request': '1' };
      if (pubId) {
        fetch(`/api/library/${encodeURIComponent(pubId)}/figure-display`, { method: 'POST', headers, body: patchBody }).catch(() => {});
      } else if (sourceQid) {
        fetch(`/api/questions/${encodeURIComponent(sourceQid)}/figure-display`, { method: 'POST', headers, body: patchBody }).catch(() => {});
      }
    }
    if (typeof scheduleAutoSave === 'function') scheduleAutoSave();
    return clampedMm;
  }

  function isCanvasImageComponent(el) {
    if (!el) return false;
    const ImageComp = window.jsdraw && window.jsdraw.ImageComponent;
    return Boolean(ImageComp && el instanceof ImageComp);
  }

  function isActualQuestionCardElement(el) {
    if (!el) return false;
    if (state.questionCardElement && el === state.questionCardElement) return true;
    if (!isCanvasImageComponent(el)) return false;
    const alt = typeof el.getAltText === 'function' ? String(el.getAltText() || '').trim() : '';
    if (alt.startsWith(CARD_LABEL_PREFIX)) return true;
    if (alt) return false;
    if (!state.board || !state.board.question) return false;
    const b = typeof el.getBBox === 'function' ? el.getBBox() : null;
    return Boolean(b && b.w >= 260 && b.h >= 60);
  }

  function findLiveQuestionCardElement(elementsOverride = null) {
    const elements = Array.isArray(elementsOverride)
      ? elementsOverride
      : (state.editor && state.editor.image && typeof state.editor.image.getAllElements === 'function'
          ? state.editor.image.getAllElements()
          : []);
    if (!elements.length) return null;
    if (state.questionCardElement && elements.includes(state.questionCardElement)) {
      return state.questionCardElement;
    }
    const tagged = elements.find((el) => {
      if (!isCanvasImageComponent(el)) return false;
      const alt = typeof el.getAltText === 'function' ? String(el.getAltText() || '').trim() : '';
      return alt.startsWith(CARD_LABEL_PREFIX);
    });
    if (tagged) {
      state.questionCardElement = tagged;
      return tagged;
    }
    if (!state.board || !state.board.question) return null;
    const legacy = elements.find((el) => {
      if (!isCanvasImageComponent(el)) return false;
      const alt = typeof el.getAltText === 'function' ? String(el.getAltText() || '').trim() : '';
      if (alt) return false;
      const b = typeof el.getBBox === 'function' ? el.getBBox() : null;
      return Boolean(b && b.w >= 260 && b.h >= 60);
    }) || null;
    if (legacy) state.questionCardElement = legacy;
    return legacy;
  }

  function isQuestionCardComponent(el) {
    if (!el) return false;
    if (state.questionCardElement && el === state.questionCardElement) return true;
    return isCanvasImageComponent(el);
  }

  function getLiveQuestionFigureElements(elementsOverride = null) {
    const elements = Array.isArray(elementsOverride)
      ? elementsOverride
      : (state.editor && state.editor.image && typeof state.editor.image.getAllElements === 'function'
          ? state.editor.image.getAllElements()
          : []);
    if (!elements.length) return [];
    return elements.filter((el) => {
      if (!el || !isCanvasImageComponent(el) || isActualQuestionCardElement(el)) return false;
      const alt = typeof el.getAltText === 'function' ? String(el.getAltText() || '').trim() : '';
      return alt.startsWith(CARD_FIGURE_LABEL_PREFIX);
    });
  }

  function elementToScreenRect(el, vp) {
    if (!el || typeof el.getBBox !== 'function' || !vp || typeof vp.canvasToScreen !== 'function') {
      return null;
    }
    if (!window.jsdraw || !window.jsdraw.Vec2) return null;
    const b = el.getBBox();
    if (!b || !Number.isFinite(b.x) || !Number.isFinite(b.y) || b.w < 0 || b.h < 0) return null;
    const w = Math.max(0.5, b.w);
    const h = Math.max(0.5, b.h);
    const Vec2 = window.jsdraw.Vec2;
    const corners = [
      vp.canvasToScreen(Vec2.of(b.x, b.y)),
      vp.canvasToScreen(Vec2.of(b.x + w, b.y)),
      vp.canvasToScreen(Vec2.of(b.x, b.y + h)),
      vp.canvasToScreen(Vec2.of(b.x + w, b.y + h)),
    ].filter((pt) => pt && Number.isFinite(pt.x) && Number.isFinite(pt.y));
    if (corners.length === 0) return null;
    const minX = Math.min(...corners.map((p) => p.x));
    const minY = Math.min(...corners.map((p) => p.y));
    const maxX = Math.max(...corners.map((p) => p.x));
    const maxY = Math.max(...corners.map((p) => p.y));
    return { x: minX, y: minY, w: Math.max(1, maxX - minX), h: Math.max(1, maxY - minY), canvasBBox: b };
  }

  function collectCanvasScreenRects(vp) {
    if (!state.editor || !state.editor.image || typeof state.editor.image.getAllElements !== 'function') {
      return [];
    }
    const rects = [];
    state.editor.image.getAllElements().forEach((el) => {
      const r = elementToScreenRect(el, vp);
      if (r && r.canvasBBox && r.canvasBBox.w > 0 && r.canvasBBox.h > 0) {
        rects.push({ x: r.x, y: r.y, w: r.w, h: r.h });
      }
    });
    return rects;
  }

  function collectActiveStrokeElements() {
    if (!state.editor || !state.editor.image || typeof state.editor.image.getAllElements !== 'function') {
      return [];
    }
    const elements = state.editor.image.getAllElements();
    return elements.filter((el) => el && el !== state.questionCardElement && !isQuestionCardComponent(el));
  }

  function safeElementBBox(el) {
    if (!el || typeof el.getBBox !== 'function') return null;
    const b = el.getBBox();
    if (!b || !Number.isFinite(b.x) || !Number.isFinite(b.y) || !Number.isFinite(b.w) || !Number.isFinite(b.h)) {
      return null;
    }
    return { x: b.x, y: b.y, w: Math.max(0, b.w), h: Math.max(0, b.h) };
  }

  function syncStrokeTimeline({ now = Date.now(), isHydrate = false, savedTimeline = null, isParametricRebuild = false } = {}) {
    const activeEls = collectActiveStrokeElements();
    if (isHydrate) {
      state.strokeMetaMap.clear();
      state.recentEraseTrail = [];
      state.strokeSeq = 0;
      const saved = Array.isArray(savedTimeline) ? savedTimeline : [];
      const usedSaved = new Set();
      let maxSeq = 0;
      activeEls.forEach((el, idx) => {
        const bbox = safeElementBBox(el) || { x: 0, y: 0, w: 0, h: 0 };
        let matched = null;
        if (saved[idx] && !usedSaved.has(idx)) {
          const cand = saved[idx];
          if (Math.hypot((cand.x || 0) - bbox.x, (cand.y || 0) - bbox.y) <= 18) {
            matched = { idx, item: cand };
          }
        }
        if (!matched) {
          let bestDist = 20;
          for (let j = 0; j < saved.length; j += 1) {
            if (usedSaved.has(j)) continue;
            const cand = saved[j];
            if (!cand) continue;
            const d = Math.hypot((cand.x || 0) - bbox.x, (cand.y || 0) - bbox.y);
            if (d < bestDist) {
              bestDist = d;
              matched = { idx: j, item: cand };
            }
          }
        }
        if (matched) {
          usedSaved.add(matched.idx);
          const seq = Math.max(1, Number(matched.item.seq) || (idx + 1));
          const createdAt = Number(matched.item.created_at) || 0;
          maxSeq = Math.max(maxSeq, seq);
          state.strokeMetaMap.set(el, {
            seq,
            createdAt,
            timestampKnown: createdAt > 0,
            bbox,
          });
        } else {
          const seq = maxSeq + 1;
          maxSeq = seq;
          state.strokeMetaMap.set(el, {
            seq,
            createdAt: 0,
            timestampKnown: false,
            bbox,
          });
        }
      });
      state.strokeSeq = maxSeq;
      return;
    }

    const activeSet = new Set(activeEls);
    for (const [el, meta] of Array.from(state.strokeMetaMap.entries())) {
      if (!activeSet.has(el)) {
        // 参数化图形/坐标系原地重绘（调半径、落点连线等）不是学生擦掉草稿，不记入擦改残影，避免误导伴学
        if (!isParametricRebuild && meta && meta.bbox) {
          const erasedPaths = Array.isArray(meta.pathStrings) && meta.pathStrings.length > 0
            ? meta.pathStrings
            : extractElementPathStrings(el);
          state.recentEraseTrail.push({
            at: now,
            x: meta.bbox.x,
            y: meta.bbox.y,
            w: meta.bbox.w,
            h: meta.bbox.h,
            pathStrings: erasedPaths.slice(0, 6),
          });
          if (state.recentEraseTrail.length > 16) {
            state.recentEraseTrail = state.recentEraseTrail.slice(-16);
          }
        }
        state.strokeMetaMap.delete(el);
      }
    }

    const recentKin =
      state.lastStrokeKinematics && now - state.lastStrokeKinematics.endedAt <= 2500
        ? state.lastStrokeKinematics
        : null;
    // 普通落笔只新增笔迹，旧元素几何不变；只为新元素测量，同长度变化（移动/缩放/撤销重做）仍全量刷新。
    const addedElements = activeEls.length > state.strokeMetaMap.size;
    activeEls.forEach((el) => {
      const existing = state.strokeMetaMap.get(el);
      if (!existing) {
        const bbox = safeElementBBox(el) || { x: 0, y: 0, w: 0, h: 0 };
        state.strokeSeq += 1;
        state.strokeMetaMap.set(el, {
          seq: state.strokeSeq,
          createdAt: now,
          timestampKnown: true,
          bbox,
          pathStrings: extractElementPathStrings(el),
          hesitant: Boolean(recentKin && recentKin.hesitant),
          durationMs: recentKin ? recentKin.durationMs : 0,
        });
        return;
      }
      if (addedElements) return;
      const bbox = safeElementBBox(el) || { x: 0, y: 0, w: 0, h: 0 };
      existing.bbox = bbox;
      if (!Array.isArray(existing.pathStrings) || existing.pathStrings.length === 0) {
        existing.pathStrings = extractElementPathStrings(el);
      }
    });
  }

  function serializeStrokeTimeline() {
    syncStrokeTimeline({ now: Date.now() });
    const activeEls = collectActiveStrokeElements();
    const out = [];
    activeEls.forEach((el) => {
      const meta = state.strokeMetaMap.get(el);
      const bbox = safeElementBBox(el);
      if (!meta || !bbox) return;
      out.push({
        seq: meta.seq,
        created_at: meta.timestampKnown ? Math.round(meta.createdAt) : 0,
        x: Math.round(bbox.x),
        y: Math.round(bbox.y),
        w: Math.round(bbox.w),
        h: Math.round(bbox.h),
      });
    });
    return out.slice(-150);
  }

  function resolveQuestionCardBox() {
    const cardEl = findLiveQuestionCardElement();
    if (!cardEl) return null;
    const b = safeElementBBox(cardEl);
    return b && b.w > 0 && b.h > 0 ? b : null;
  }

  function computeCanvasSpatiotemporalState(now = Date.now()) {
    syncStrokeTimeline({ now });
    const cardBox = resolveQuestionCardBox();
    const activeEls = collectActiveStrokeElements();
    const records = [];
    activeEls.forEach((el, idx) => {
      const bbox = safeElementBBox(el);
      if (!bbox) return;
      const meta = state.strokeMetaMap.get(el);
      records.push({
        el,
        seq: meta ? meta.seq : (idx + 1),
        createdAt: meta ? meta.createdAt : 0,
        timestampKnown: Boolean(meta && meta.timestampKnown),
        hesitant: Boolean(meta && meta.hesitant),
        x: bbox.x,
        y: bbox.y,
        w: bbox.w,
        h: bbox.h,
        isDiagram: isParametricDiagramElement(el),
      });
    });
    const builder = window.WhiteboardCompanion && window.WhiteboardCompanion.buildStrokeSpatiotemporalGroups;
    if (typeof builder !== 'function') {
      return { groups: [], latestGroup: null, recentErases: [], timelineSummary: '', cardBox };
    }
    const built = builder(records, cardBox, state.questionCardRegions, {
      now,
      recentErases: state.recentEraseTrail,
      maxGroups: 8,
    });
    return { ...built, cardBox };
  }

  function canvasBBoxToScreenRect(bbox, vp) {
    if (!bbox || !vp || typeof vp.canvasToScreen !== 'function' || !window.jsdraw || !window.jsdraw.Vec2) {
      return null;
    }
    const Vec2 = window.jsdraw.Vec2;
    const w = Math.max(1, bbox.w);
    const h = Math.max(1, bbox.h);
    const corners = [
      vp.canvasToScreen(Vec2.of(bbox.x, bbox.y)),
      vp.canvasToScreen(Vec2.of(bbox.x + w, bbox.y)),
      vp.canvasToScreen(Vec2.of(bbox.x, bbox.y + h)),
      vp.canvasToScreen(Vec2.of(bbox.x + w, bbox.y + h)),
    ].filter((pt) => pt && Number.isFinite(pt.x) && Number.isFinite(pt.y));
    if (corners.length === 0) return null;
    const minX = Math.min(...corners.map((p) => p.x));
    const minY = Math.min(...corners.map((p) => p.y));
    const maxX = Math.max(...corners.map((p) => p.x));
    const maxY = Math.max(...corners.map((p) => p.y));
    return { x: minX, y: minY, w: Math.max(1, maxX - minX), h: Math.max(1, maxY - minY) };
  }

  function drawRoundedRectPath(ctx, x, y, w, h, r) {
    const rad = Math.max(0, Math.min(r, w / 2, h / 2));
    ctx.beginPath();
    ctx.moveTo(x + rad, y);
    ctx.lineTo(x + w - rad, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + rad);
    ctx.lineTo(x + w, y + h - rad);
    ctx.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
    ctx.lineTo(x + rad, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - rad);
    ctx.lineTo(x, y + rad);
    ctx.quadraticCurveTo(x, y, x + rad, y);
    ctx.closePath();
  }

  function extractElementPathStrings(el) {
    if (!el || typeof el.getParts !== 'function') return [];
    const out = [];
    try {
      const parts = el.getParts();
      if (!Array.isArray(parts)) return [];
      parts.forEach((part) => {
        const p = part && part.path;
        if (!p) return;
        const d =
          typeof p.toString === 'function'
            ? p.toString()
            : (typeof p.serialize === 'function' ? p.serialize() : '');
        if (d && d.length > 2) out.push(d);
      });
    } catch (_) {
      return [];
    }
    return out;
  }

  function applyWorldToOutputTransform(ctx, outW, outH, crop, vp) {
    if (!ctx || !crop || crop.w <= 0 || crop.h <= 0 || !vp || typeof vp.canvasToScreen !== 'function') {
      return false;
    }
    if (!window.jsdraw || !window.jsdraw.Vec2) return false;
    const Vec2 = window.jsdraw.Vec2;
    const p0 = vp.canvasToScreen(Vec2.of(0, 0));
    const px = vp.canvasToScreen(Vec2.of(1, 0));
    const py = vp.canvasToScreen(Vec2.of(0, 1));
    if (!p0 || !px || !py || ![p0.x, p0.y, px.x, px.y, py.x, py.y].every(Number.isFinite)) {
      return false;
    }
    const sxScale = outW / crop.w;
    const syScale = outH / crop.h;
    ctx.setTransform(
      (px.x - p0.x) * sxScale,
      (px.y - p0.y) * syScale,
      (py.x - p0.x) * sxScale,
      (py.y - p0.y) * syScale,
      (p0.x - crop.x) * sxScale,
      (p0.y - crop.y) * syScale,
    );
    return true;
  }

  function drawFlowArrow(ctx, fromBox, toBox, isLatestHop) {
    const fx = fromBox.x + fromBox.w / 2;
    const fy = fromBox.y + fromBox.h / 2;
    const tx = toBox.x + toBox.w / 2;
    const ty = toBox.y + toBox.h / 2;
    const dx = tx - fx;
    const dy = ty - fy;
    const dist = Math.hypot(dx, dy);
    if (dist < 40) return false;
    const ux = dx / dist;
    const uy = dy / dist;

    // 起点与终点停在各自框边缘之外，绝不穿透框内文字
    const startOff = Math.min(dist * 0.35, Math.hypot((fromBox.w / 2) * ux, (fromBox.h / 2) * uy) + 8);
    const endOff = Math.min(dist * 0.35, Math.hypot((toBox.w / 2) * ux, (toBox.h / 2) * uy) + 10);
    if (startOff + endOff >= dist - 14) return false;

    const sx = fx + ux * startOff;
    const sy = fy + uy * startOff;
    const ex = tx - ux * endOff;
    const ey = ty - uy * endOff;
    const curve = Math.min(28, dist * 0.14);
    const mx = (sx + ex) / 2 - uy * curve;
    const my = (sy + ey) / 2 + ux * curve;

    ctx.save();
    ctx.strokeStyle = isLatestHop ? 'rgba(234, 88, 12, 0.52)' : 'rgba(100, 116, 139, 0.42)';
    ctx.fillStyle = isLatestHop ? 'rgba(234, 88, 12, 0.62)' : 'rgba(100, 116, 139, 0.50)';
    ctx.lineWidth = isLatestHop ? 2 : 1.5;
    ctx.setLineDash([5, 4]);
    ctx.beginPath();
    ctx.moveTo(sx, sy);
    ctx.quadraticCurveTo(mx, my, ex, ey);
    ctx.stroke();

    const angle = Math.atan2(ey - my, ex - mx);
    const headLen = 7;
    ctx.setLineDash([]);
    ctx.beginPath();
    ctx.moveTo(ex, ey);
    ctx.lineTo(ex - headLen * Math.cos(angle - Math.PI / 6), ey - headLen * Math.sin(angle - Math.PI / 6));
    ctx.lineTo(ex - headLen * Math.cos(angle + Math.PI / 6), ey - headLen * Math.sin(angle + Math.PI / 6));
    ctx.closePath();
    ctx.fill();
    ctx.restore();
    return true;
  }

  /**
   * 离屏二维时空感官引擎（绝不改动学生真实画布）：
   *   1. 离屏分色通道：印刷题面淡化灰黑 / 较早手写藏青 / 最新手写朱砂橙
   *   2. 犹豫热力光晕：反复擦改或写得犹豫处底衬淡琥珀光晕
   *   3. 幽灵墨迹：刚擦掉的矢量笔迹绘成淡玫瑰红虚线残影 + 已擦时间标
   *   4. 思考轨迹连线：淡虚线弯箭头串联 ① ⇢ ② ⇢ ③ ⇢ ④
   *   5. 时空编号框：外置非遮挡标签清晰区分先后与最新
   */
  function drawPerceptualLayersOnCanvas(
    ctx,
    outW,
    outH,
    crop,
    vp,
    { groups = [], ghostErases = [], colorChannels = true, boxesAndFlow = true } = {},
  ) {
    const flags = {
      hasTemporalOverlay: false,
      hasColorChannels: false,
      hasGhostInk: false,
      hasFlowArrows: false,
      hasHesitationHalo: false,
      hasCoordRuler: false,
      adaptiveDenseMode: false,
    };
    if (!ctx || !crop || crop.w <= 0 || crop.h <= 0 || !vp) return flags;

    const list = Array.isArray(groups) ? groups : [];
    const ghosts = Array.isArray(ghostErases) ? ghostErases : [];
    const densityPlan =
      typeof window.WhiteboardCompanion?.planPerceptualOverlayDensity === 'function'
        ? window.WhiteboardCompanion.planPerceptualOverlayDensity(list)
        : {
            denseMode: list.length >= 5,
            flowStartIndex: list.length >= 5 ? Math.max(0, list.length - 3) : 0,
            items: list.map((g, idx) => ({
              index: idx,
              isLatest: Boolean(g && g.is_latest),
              isRecentFocus: list.length < 5 || idx >= Math.max(0, list.length - 3),
              showBox: list.length < 5 || idx >= Math.max(0, list.length - 3),
              compactBadge: list.length >= 5 && idx < Math.max(0, list.length - 3),
              inkColor: g && g.is_latest ? '#ea580c' : '#1d4ed8',
              badgeText: String(g?.badge_text || g?.marker || ''),
            })),
          };
    flags.adaptiveDenseMode = Boolean(densityPlan.denseMode);

    // 预投影各组在输出画布中的像素矩形
    const projectedGroups = list
      .map((g, idx) => {
        const sr = canvasBBoxToScreenRect(g.bbox, vp);
        if (!sr) return null;
        const ox = ((sr.x - crop.x) / crop.w) * outW;
        const oy = ((sr.y - crop.y) / crop.h) * outH;
        const ow = (sr.w / crop.w) * outW;
        const oh = (sr.h / crop.h) * outH;
        if (ox + ow < 0 || oy + oh < 0 || ox > outW || oy > outH) return null;
        const pad = g.is_latest ? 7 : 5;
        const fx = Math.max(2, Math.floor(ox - pad));
        const fy = Math.max(2, Math.floor(oy - pad));
        const fx2 = Math.min(outW - 2, Math.ceil(ox + ow + pad));
        const fy2 = Math.min(outH - 2, Math.ceil(oy + oh + pad));
        const planItem = densityPlan.items[idx] || {
          showBox: true,
          compactBadge: false,
          inkColor: g.is_latest ? '#ea580c' : '#1d4ed8',
          badgeText: String(g.badge_text || g.marker || ''),
        };
        return { g, idx, planItem, box: { x: fx, y: fy, w: Math.max(8, fx2 - fx), h: Math.max(8, fy2 - fy) } };
      })
      .filter(Boolean);

    // 1. 离屏分色通道 + 犹豫热力底衬 + 幽灵墨迹（矢量级精确渲染）
    const canPath2D = typeof Path2D === 'function';
    if (canPath2D && (colorChannels || ghosts.length > 0)) {
      const coloredBatches = [];
      if (colorChannels) {
        list.forEach((g, idx) => {
          const elsInGroup = Array.isArray(g.elements) ? g.elements : [];
          const paths = [];
          elsInGroup.forEach((el) => {
            const meta = state.strokeMetaMap.get(el);
            const pList =
              meta && Array.isArray(meta.pathStrings) && meta.pathStrings.length > 0
                ? meta.pathStrings
                : extractElementPathStrings(el);
            if (pList.length > 0) paths.push(...pList);
          });
          if (paths.length > 0) {
            const planItem = densityPlan.items[idx];
            coloredBatches.push({
              isLatest: Boolean(g.is_latest),
              inkColor: planItem?.inkColor || (g.is_latest ? '#ea580c' : '#1d4ed8'),
              paths,
            });
          }
        });
      }

      if (coloredBatches.length > 0) {
        // 柔和降淡印刷题面对比度，让彩色手写笔迹瞬间与印刷横线/符号/原图剥离
        ctx.save();
        ctx.fillStyle = 'rgba(255, 255, 255, 0.22)';
        ctx.fillRect(0, 0, outW, outH);
        ctx.restore();
      }

      // 1b. 犹豫/反复涂改热力光晕（画在笔迹底层，零遮挡）
      if (boxesAndFlow) {
        projectedGroups.forEach(({ g, box }) => {
          if (!g.hesitant) return;
          ctx.save();
          ctx.fillStyle = 'rgba(251, 191, 36, 0.16)';
          drawRoundedRectPath(ctx, Math.max(0, box.x - 4), Math.max(0, box.y - 4), box.w + 8, box.h + 8, 10);
          ctx.fill();
          ctx.restore();
          flags.hasHesitationHalo = true;
        });
      }

      // 1c. 幽灵墨迹（最近刚擦掉的矢量笔迹，淡玫瑰红残影）
      if (boxesAndFlow && ghosts.length > 0) {
        ctx.save();
        if (applyWorldToOutputTransform(ctx, outW, outH, crop, vp)) {
          ghosts.forEach((gh) => {
            const pList = Array.isArray(gh.pathStrings) ? gh.pathStrings : [];
            pList.forEach((d) => {
              try {
                const p2d = new Path2D(d);
                ctx.fillStyle = 'rgba(225, 29, 72, 0.24)';
                ctx.fill(p2d);
                ctx.strokeStyle = 'rgba(225, 29, 72, 0.44)';
                ctx.lineWidth = 0.8;
                ctx.setLineDash([4, 3]);
                ctx.stroke(p2d);
                flags.hasGhostInk = true;
              } catch (_) {}
            });
          });
        }
        ctx.restore();
      }

      // 1d. 重绘分色手写笔迹：较早藏青(密草稿时更柔和浅蓝) / 最新朱砂橙 #ea580c
      if (coloredBatches.length > 0) {
        ctx.save();
        if (applyWorldToOutputTransform(ctx, outW, outH, crop, vp)) {
          coloredBatches.forEach((batch) => {
            const inkColor = batch.inkColor || (batch.isLatest ? '#ea580c' : '#1d4ed8');
            ctx.fillStyle = inkColor;
            ctx.strokeStyle = inkColor;
            ctx.lineWidth = batch.isLatest ? 0.65 : 0.45;
            batch.paths.forEach((d) => {
              try {
                const p2d = new Path2D(d);
                ctx.fill(p2d);
                ctx.stroke(p2d);
                flags.hasColorChannels = true;
              } catch (_) {}
            });
          });
        }
        ctx.restore();
      }
    }

    if (!boxesAndFlow) return flags;

    // 1e. 内边缘极淡 0~1000 归一化刻度尺（不增加画幅偏移，零坐标畸变校准视觉模型定位）
    if (outW >= 320 && outH >= 180) {
      ctx.save();
      ctx.setLineDash([]);
      ctx.strokeStyle = 'rgba(100, 116, 139, 0.34)';
      ctx.fillStyle = 'rgba(71, 85, 105, 0.48)';
      ctx.font = '600 9px "Consolas", "Segoe UI", monospace';
      ctx.lineWidth = 1;
      [200, 400, 600, 800].forEach((tick) => {
        const tx = Math.round((tick / 1000) * outW);
        ctx.beginPath();
        ctx.moveTo(tx + 0.5, 0);
        ctx.lineTo(tx + 0.5, 5);
        ctx.stroke();
        ctx.textAlign = 'center';
        ctx.textBaseline = 'top';
        ctx.fillText(String(tick), tx, 5);

        const ty = Math.round((tick / 1000) * outH);
        ctx.beginPath();
        ctx.moveTo(0, ty + 0.5);
        ctx.lineTo(5, ty + 0.5);
        ctx.stroke();
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText(String(tick), 6, ty);
      });
      ctx.restore();
      flags.hasCoordRuler = true;
    }

    // 2. 思考轨迹弯箭头 ① ⇢ ② ⇢ ③ ⇢ ④（密草稿时仅连结最近关键步，保持高信噪比）
    const arrowStart = Math.max(0, Number(densityPlan.flowStartIndex || 0));
    for (let i = 0; i < projectedGroups.length - 1; i += 1) {
      if (projectedGroups[i].idx < arrowStart) continue;
      const drawn = drawFlowArrow(
        ctx,
        projectedGroups[i].box,
        projectedGroups[i + 1].box,
        i === projectedGroups.length - 2,
      );
      if (drawn) flags.hasFlowArrows = true;
    }

    const fontSize = Math.max(11, Math.min(14, Math.round(outW / 80)));
    const pillH = fontSize + 8;
    const placedBadges = [];
    const placeBadge = (fx, fy, fw, fh, label, bgColor) => {
      ctx.save();
      ctx.setLineDash([]);
      ctx.font = `700 ${fontSize}px "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif`;
      const textW = Math.ceil(ctx.measureText(label).width);
      const pw = Math.min(outW - 4, textW + 12);
      let px = Math.max(2, Math.min(outW - pw - 2, fx));
      let py = fy - pillH - 3;
      if (py < 2) py = fy + fh + 3;
      if (py + pillH > outH - 2) py = Math.max(2, Math.min(outH - pillH - 2, fy + 2));

      const collides = (x, y) =>
        placedBadges.some((b) => !(x + pw + 2 < b.x || x > b.x + b.w + 2 || y + pillH + 2 < b.y || y > b.y + b.h + 2));
      for (let attempt = 0; attempt < 4 && collides(px, py); attempt += 1) {
        if (px + pw + 6 < outW - pw) px += pw + 4;
        else py = Math.min(outH - pillH - 2, py + pillH + 3);
      }
      placedBadges.push({ x: px, y: py, w: pw, h: pillH });

      ctx.fillStyle = bgColor;
      drawRoundedRectPath(ctx, px, py, pw, pillH, 5);
      ctx.fill();
      ctx.fillStyle = '#ffffff';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, px + 6, py + pillH / 2 + 0.5);
      ctx.restore();
    };

    // 3. 幽灵墨迹外置轻标（已擦·XX秒前）
    if (flags.hasGhostInk) {
      ghosts.forEach((gh) => {
        if (!gh.bbox || !Array.isArray(gh.pathStrings) || gh.pathStrings.length === 0) return;
        const sr = canvasBBoxToScreenRect(gh.bbox, vp);
        if (!sr) return;
        const ox = ((sr.x - crop.x) / crop.w) * outW;
        const oy = ((sr.y - crop.y) / crop.h) * outH;
        const ow = (sr.w / crop.w) * outW;
        const oh = (sr.h / crop.h) * outH;
        if (ox + ow < 0 || oy + oh < 0 || ox > outW || oy > outH) return;
        const label = `已擦·${gh.time_label || '刚刚'}`;
        placeBadge(Math.max(2, ox), Math.max(2, oy), Math.max(12, ow), Math.max(12, oh), label, 'rgba(190, 18, 60, 0.72)');
      });
    }

    // 4. 时空虚线框与编号时间胶囊（自适应信噪比：密草稿旧簇省去虚线框，仅留轻量数字徽标）
    projectedGroups.forEach(({ g, planItem, box }) => {
      if (planItem.showBox) {
        ctx.save();
        ctx.strokeStyle = g.is_latest ? 'rgba(234, 88, 12, 0.92)' : 'rgba(29, 78, 216, 0.45)';
        ctx.lineWidth = g.is_latest ? 2.4 : 1.4;
        ctx.setLineDash(g.is_latest ? [8, 4] : [5, 4]);
        drawRoundedRectPath(ctx, box.x, box.y, box.w, box.h, 6);
        ctx.stroke();
        ctx.restore();
      }

      const label = String(planItem.badgeText || g.badge_text || g.marker || '');
      const bg = g.is_latest
        ? 'rgba(234, 88, 12, 0.92)'
        : (planItem.compactBadge ? 'rgba(71, 85, 105, 0.62)' : 'rgba(30, 64, 175, 0.78)');
      placeBadge(box.x, box.y, box.w, box.h, label, bg);
      flags.hasTemporalOverlay = true;
    });

    return flags;
  }

  /**
   * 去底纯墨双拼特写：当最新落笔直接压在印刷题干/下划线/选项上时，
   * 上格保留淡灰底图语境，下格纯白底只渲染该组手写矢量路径，彻底剥离下划线与印刷干扰。
   */
  function renderDeUnderlinedCloseup(canvases, screenW, screenH, crop, latestGroup, vp) {
    if (!latestGroup || !vp || typeof Path2D !== 'function') return null;
    const elsInGroup = Array.isArray(latestGroup.elements) ? latestGroup.elements : [];
    const paths = [];
    elsInGroup.forEach((el) => {
      const meta = state.strokeMetaMap.get(el);
      const pList =
        meta && Array.isArray(meta.pathStrings) && meta.pathStrings.length > 0
          ? meta.pathStrings
          : extractElementPathStrings(el);
      if (pList.length > 0) paths.push(...pList);
    });
    if (paths.length === 0) return null;

    const dprHints = canvases.map((c) => c.width / screenW).filter((r) => Number.isFinite(r) && r > 0);
    const backingDpr = dprHints.length > 0 ? Math.max(1, ...dprHints) : 1;
    const desiredScale = Math.max(2, Math.min(2.5, backingDpr));
    const maxPanelW = 900;
    const maxPanelH = 420;
    const scale = Math.min(desiredScale, maxPanelW / Math.max(1, crop.w), maxPanelH / Math.max(1, crop.h));
    const panelW = Math.max(160, Math.round(crop.w * scale));
    const panelH = Math.max(88, Math.round(crop.h * scale));
    const headH = 22;
    const gap = 6;
    const totalW = panelW + 8;
    const totalH = (headH + panelH) * 2 + gap + 8;

    const out = document.createElement('canvas');
    out.width = totalW;
    out.height = totalH;
    const ctx = out.getContext('2d');
    ctx.fillStyle = '#f1f5f9';
    ctx.fillRect(0, 0, totalW, totalH);

    const drawHeader = (y, text, bg) => {
      ctx.fillStyle = bg;
      drawRoundedRectPath(ctx, 4, y, panelW, headH, 5);
      ctx.fill();
      ctx.fillStyle = '#ffffff';
      ctx.font = '700 11px "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(text, 12, y + headH / 2 + 0.5);
    };

    // 上格：带原题位置语境（保留真实笔色，无伪着色覆盖）
    const topHeadY = 4;
    const topBodyY = topHeadY + headH;
    drawHeader(topHeadY, '① [后台辅助·学生不可见] 原题位置语境', '#475569');
    ctx.save();
    ctx.translate(4, topBodyY);
    ctx.beginPath();
    ctx.rect(0, 0, panelW, panelH);
    ctx.clip();
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, panelW, panelH);
    const rx = crop.x / screenW;
    const ry = crop.y / screenH;
    const rw = crop.w / screenW;
    const rh = crop.h / screenH;
    canvases.forEach((c) => {
      if (c.width > 0 && c.height > 0) {
        ctx.drawImage(
          c,
          rx * c.width,
          ry * c.height,
          Math.max(1, rw * c.width),
          Math.max(1, rh * c.height),
          0,
          0,
          panelW,
          panelH,
        );
      }
    });
    ctx.restore();

    // 下格：纯白底去印刷字纯手写（彻底剥离横线/选项文字/题干符号干扰，中性深墨色）
    const botHeadY = topBodyY + panelH + gap;
    const botBodyY = botHeadY + headH;
    drawHeader(botHeadY, '② [后台辅助·学生不可见] 去底纯手写（已剥离印刷横线与底图）', '#334155');
    ctx.save();
    ctx.translate(4, botBodyY);
    ctx.beginPath();
    ctx.rect(0, 0, panelW, panelH);
    ctx.clip();
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, panelW, panelH);
    if (applyWorldToOutputTransform(ctx, panelW, panelH, crop, vp)) {
      ctx.fillStyle = '#111827';
      ctx.strokeStyle = '#111827';
      ctx.lineWidth = 0.85;
      paths.forEach((d) => {
        try {
          const p2d = new Path2D(d);
          ctx.fill(p2d);
          ctx.stroke(p2d);
        } catch (_) {}
      });
    }
    ctx.restore();

    return out.toDataURL('image/png');
  }

  function buildSemanticAnchorMap(groups) {
    const anchorMap = {
      clusters: (Array.isArray(groups) ? groups : []).map((g) => ({
        index: g.index,
        marker: g.marker,
        bbox: g.bbox,
      })),
      options: {},
      stem: null,
      figures: [],
    };
    if (!state.editor || !state.editor.image || typeof state.editor.image.getAllElements !== 'function') {
      return anchorMap;
    }
    const elements = state.editor.image.getAllElements();
    const cardEl = findLiveQuestionCardElement(elements);
    const cardBox = cardEl && typeof cardEl.getBBox === 'function' ? cardEl.getBBox() : null;
    if (!cardBox || !Number.isFinite(cardBox.x) || cardBox.w <= 0 || cardBox.h <= 0) {
      return anchorMap;
    }
    const regions = Array.isArray(state.questionCardRegions) ? state.questionCardRegions : [];
    regions.forEach((r) => {
      if (!r) return;
      const box = {
        x: cardBox.x + r.rx * cardBox.w,
        y: cardBox.y + r.ry * cardBox.h,
        w: Math.max(4, r.rw * cardBox.w),
        h: Math.max(4, r.rh * cardBox.h),
      };
      if (r.kind === 'stem') {
        anchorMap.stem = box;
      } else if (r.kind === 'option' && r.key) {
        anchorMap.options[String(r.key).toUpperCase()] = box;
      } else if (r.kind === 'figure') {
        anchorMap.figures.push(box);
      }
    });
    return anchorMap;
  }

  function renderCanvasesCrop(
    canvases,
    screenW,
    screenH,
    crop,
    {
      maxEdge = 1280,
      minZoomScale = 1,
      overlayGroups = null,
      ghostErases = null,
      colorChannels = false,
      boxesAndFlow = false,
      vp = null,
      includePersistentAnnotations = false,
    } = {},
  ) {
    const dprHints = canvases.map((c) => c.width / screenW).filter((r) => Number.isFinite(r) && r > 0);
    const backingDpr = dprHints.length > 0 ? Math.max(1, ...dprHints) : 1;
    const desiredScale = crop.cropped ? Math.max(minZoomScale, Math.min(2, backingDpr)) : 1;
    const scale = Math.min(desiredScale, maxEdge / Math.max(1, Math.max(crop.w, crop.h)));
    const out = document.createElement('canvas');
    out.width = Math.max(1, Math.round(crop.w * scale));
    out.height = Math.max(1, Math.round(crop.h * scale));
    const ctx = out.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, out.width, out.height);
    const rx = crop.x / screenW;
    const ry = crop.y / screenH;
    const rw = crop.w / screenW;
    const rh = crop.h / screenH;
    canvases.forEach((c) => {
      if (c.width > 0 && c.height > 0) {
        ctx.drawImage(
          c,
          rx * c.width,
          ry * c.height,
          Math.max(1, rw * c.width),
          Math.max(1, rh * c.height),
          0,
          0,
          out.width,
          out.height,
        );
      }
    });
    if (includePersistentAnnotations) {
      const vpRef = vp || state.editor?.viewport;
      const jdCrop = window.jsdraw;
      if (vpRef && jdCrop?.Vec2) {
        try {
          const sxOut = out.width / Math.max(1, crop.w);
          const syOut = out.height / Math.max(1, crop.h);
          drawPersistentAnnotationsToContext(ctx, {
            toOut: (ptC) => {
              const sp = vpRef.canvasToScreen(jdCrop.Vec2.of(ptC.x, ptC.y));
              return { x: (sp.x - crop.x) * sxOut, y: (sp.y - crop.y) * syOut };
            },
            fontScale: Math.max(0.6, Math.min(2.2, Math.sqrt(sxOut * syOut))),
            width: out.width,
            height: out.height,
            collectHits: false,
            includeLivePreview: false,
            includeDragShift: false,
            fitToBounds: false,
          });
        } catch (_) { /* 标注绘制失败不影响原画布 */ }
      }
    }
    let perceptualFlags = {
      hasTemporalOverlay: false,
      hasColorChannels: false,
      hasGhostInk: false,
      hasFlowArrows: false,
      hasHesitationHalo: false,
      hasCoordRuler: false,
      adaptiveDenseMode: false,
    };
    if (vp && (colorChannels || boxesAndFlow)) {
      perceptualFlags = drawPerceptualLayersOnCanvas(ctx, out.width, out.height, crop, vp, {
        groups: overlayGroups || [],
        ghostErases: ghostErases || [],
        colorChannels,
        boxesAndFlow,
      });
    }
    return { dataUrl: out.toDataURL('image/png'), ...perceptualFlags };
  }

  function scheduleHistoryFrameCapture({ force = false } = {}) {
    clearTimeout(state.historyFrameTimer);
    const run = () => {
      // 正在落笔时不做整帧 canvas 编码，避免把 15–30ms 的同步截图塞进书写帧里。
      if (state.isStrokeActive) {
        state.historyFrameTimer = setTimeout(run, 300);
        return;
      }
      state.historyFrameTimer = null;
      captureHistoryFrameNow({ force });
    };
    state.historyFrameTimer = setTimeout(run, force ? 450 : 1600);
  }

  function captureHistoryFrameNow({ force = false } = {}) {
    if (!state.editor || !els.canvasHost) return;
    if (state.isStrokeActive) return;
    const activeEls = collectActiveStrokeElements();
    if (activeEls.length === 0) return;
    const now = Date.now();
    const last = state.canvasHistoryFrames[state.canvasHistoryFrames.length - 1];
    if (!force && last && now - last.at < 18_000 && Math.abs(activeEls.length - last.strokeCount) < 3) {
      return;
    }
    const canvases = Array.from(els.canvasHost.querySelectorAll('.imageEditorRenderArea canvas'));
    if (canvases.length === 0) return;
    try {
      const vp = state.editor.viewport;
      const screenSize = vp && typeof vp.getScreenRectSize === 'function' ? vp.getScreenRectSize() : null;
      const screenW = Math.max(1, Math.round(screenSize?.x || els.canvasHost.clientWidth || 1000));
      const screenH = Math.max(1, Math.round(screenSize?.y || els.canvasHost.clientHeight || 600));
      const crop = computeTightSnapshotCrop(collectCanvasScreenRects(vp), screenW, screenH);
      const frame = renderCanvasesCrop(canvases, screenW, screenH, crop, { maxEdge: 440, minZoomScale: 1 });
      if (!frame.dataUrl) return;
      state.canvasHistoryFrames.push({ at: now, strokeCount: activeEls.length, dataUrl: frame.dataUrl });
      if (state.canvasHistoryFrames.length > 10) {
        state.canvasHistoryFrames = state.canvasHistoryFrames.slice(-10);
      }
    } catch (_) {
      /* ignore background thumbnail failure */
    }
  }

  function loadImageForCanvas(dataUrl) {
    return new Promise((resolve) => {
      if (!dataUrl) {
        resolve(null);
        return;
      }
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => resolve(null);
      img.src = dataUrl;
    });
  }

  /**
   * 三格漫画式时间折叠：将关键历史帧 [较早 | 刚才 | 此刻] 拼成单张横幅给慢脑，
   * 仅占 1 张图成本，却能完整呈现做题思路的演变和涂改历程。
   */
  async function buildTemporalFilmstripDataUrl(currentCleanDataUrl, now = Date.now()) {
    const frames = state.canvasHistoryFrames;
    if (!currentCleanDataUrl || frames.length < 2) return '';
    const oldest = frames[0];
    if (!oldest || now - oldest.at < 18_000) return '';
    const midCandidate = frames.length >= 3 ? frames[Math.floor(frames.length / 2)] : frames[frames.length - 1];
    const fmtAge = window.WhiteboardCompanion?.formatRelativeAge || ((s) => `${s}秒前`);
    const panels = [
      { label: `① 较早 · ${fmtAge(Math.round((now - oldest.at) / 1000))}`, url: oldest.dataUrl },
      { label: `② 刚才 · ${fmtAge(Math.round((now - midCandidate.at) / 1000))}`, url: midCandidate.dataUrl },
      { label: '③ 此刻最新', url: currentCleanDataUrl },
    ];
    const imgs = await Promise.all(panels.map((p) => loadImageForCanvas(p.url)));
    if (imgs.some((im) => !im)) return '';

    const panelW = 400;
    const panelH = 260;
    const headH = 26;
    const gap = 8;
    const totalW = panelW * 3 + gap * 4;
    const totalH = headH + panelH + gap * 2;
    const out = document.createElement('canvas');
    out.width = totalW;
    out.height = totalH;
    const ctx = out.getContext('2d');
    ctx.fillStyle = '#f1f5f9';
    ctx.fillRect(0, 0, totalW, totalH);

    panels.forEach((panel, idx) => {
      const im = imgs[idx];
      const px = gap + idx * (panelW + gap);
      const py = gap;
      ctx.fillStyle = idx === 2 ? '#ea580c' : '#475569';
      drawRoundedRectPath(ctx, px, py, panelW, headH, 6);
      ctx.fill();
      ctx.fillStyle = '#ffffff';
      ctx.font = '700 12px "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif';
      ctx.textBaseline = 'middle';
      ctx.fillText(panel.label, px + 10, py + headH / 2 + 0.5);

      const boxY = py + headH + 2;
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(px, boxY, panelW, panelH);
      const iw = Math.max(1, im.naturalWidth || im.width);
      const ih = Math.max(1, im.naturalHeight || im.height);
      const scale = Math.min(panelW / iw, panelH / ih);
      const dw = Math.round(iw * scale);
      const dh = Math.round(ih * scale);
      ctx.drawImage(im, px + Math.round((panelW - dw) / 2), boxY + Math.round((panelH - dh) / 2), dw, dh);
      ctx.strokeStyle = idx === 2 ? '#fb923c' : '#cbd5e1';
      ctx.lineWidth = idx === 2 ? 2 : 1;
      ctx.strokeRect(px + 0.5, boxY + 0.5, panelW - 1, panelH - 1);
    });
    return out.toDataURL('image/png');
  }

  const strokeDiffIds = new WeakMap();
  let nextStrokeDiffId = 1;

  function getStrokeDiffId(el) {
    if (!el || (typeof el !== 'object' && typeof el !== 'function')) return '';
    let id = strokeDiffIds.get(el);
    if (!id) {
      id = `s-${nextStrokeDiffId}`;
      nextStrokeDiffId += 1;
      strokeDiffIds.set(el, id);
    }
    return id;
  }

  function detectOffscreenElements(elementBoxes, viewportBounds, margin = 12) {
    const out = { above: 0, below: 0, left: 0, right: 0, total: 0 };
    if (!Array.isArray(elementBoxes) || elementBoxes.length === 0) return out;
    const vx = Number(viewportBounds?.x) || 0;
    const vy = Number(viewportBounds?.y) || 0;
    const vw = Math.max(1, Number(viewportBounds?.w) || 0);
    const vh = Math.max(1, Number(viewportBounds?.h) || 0);
    const m = Math.max(0, Number(margin) || 0);
    const vRight = vx + vw;
    const vBottom = vy + vh;
    elementBoxes.forEach((b) => {
      if (!b || !Number.isFinite(b.x) || !Number.isFinite(b.y)) return;
      const bw = Math.max(0, Number(b.w) || 0);
      const bh = Math.max(0, Number(b.h) || 0);
      const isLeft = b.x + bw < vx - m;
      const isRight = b.x > vRight + m;
      const isAbove = b.y + bh < vy - m;
      const isBelow = b.y > vBottom + m;
      if (isLeft) out.left += 1;
      if (isRight) out.right += 1;
      if (isAbove) out.above += 1;
      if (isBelow) out.below += 1;
      if (isLeft || isRight || isAbove || isBelow) out.total += 1;
    });
    return out;
  }

  function computeCanvasSpatialDiff(prevEntries, currEntries, { recentErases = 0, recentUndos = 0 } = {}) {
    const currList = Array.isArray(currEntries) ? currEntries : [];
    const eraseBurst = (Number(recentErases) || 0) + (Number(recentUndos) || 0) >= 3;
    const collectZones = (list) => {
      const seen = new Set();
      const zones = [];
      list.forEach((item) => {
        const z = String(item?.zone || '').trim();
        if (z && !seen.has(z)) {
          seen.add(z);
          if (zones.length < 6) zones.push(z);
        }
      });
      return zones;
    };

    if (!Array.isArray(prevEntries)) {
      const addedZones = collectZones(currList);
      const addedCount = currList.length;
      let summary = '';
      if (addedCount > 0) {
        summary = `首次查看当前画布，共有 ${addedCount} 笔`;
        if (addedZones.length > 0) summary += `（分布在 ${addedZones.slice(0, 3).join('、')}）`;
      }
      return {
        has_changes: addedCount > 0 || eraseBurst,
        added_count: addedCount,
        removed_count: 0,
        added_zones: addedZones,
        removed_zones: [],
        summary,
        recent_erase_burst: eraseBurst,
      };
    }

    const prevMap = new Map();
    prevEntries.forEach((item) => {
      if (item && item.id) prevMap.set(item.id, item);
    });
    const currMap = new Map();
    currList.forEach((item) => {
      if (item && item.id) currMap.set(item.id, item);
    });

    const added = currList.filter((item) => item && item.id && !prevMap.has(item.id));
    const removed = prevEntries.filter((item) => item && item.id && !currMap.has(item.id));
    const addedZones = collectZones(added);
    const removedZones = collectZones(removed);
    const recentEraseBurst = eraseBurst || removed.length >= 3;
    const hasChanges = added.length > 0 || removed.length > 0 || recentEraseBurst;

    const parts = [];
    if (added.length > 0) {
      parts.push(`新增 ${added.length} 笔${addedZones.length > 0 ? `（落在 ${addedZones.slice(0, 3).join('、')}）` : ''}`);
    }
    if (removed.length > 0) {
      parts.push(`擦除/改写 ${removed.length} 笔${removedZones.length > 0 ? `（原在 ${removedZones.slice(0, 3).join('、')}）` : ''}`);
    } else if (recentEraseBurst) {
      parts.push('近期有连续擦改动作');
    }

    return {
      has_changes: hasChanges,
      added_count: added.length,
      removed_count: removed.length,
      added_zones: addedZones,
      removed_zones: removedZones,
      summary: parts.join('；').slice(0, 200),
      recent_erase_burst: recentEraseBurst,
    };
  }

  function expandSameLineFocusElements(baseElements, allStrokeElements) {
    const base = Array.isArray(baseElements) ? baseElements.filter(Boolean) : [];
    const pool = Array.isArray(allStrokeElements) ? allStrokeElements.filter(Boolean) : [];
    if (base.length === 0 || pool.length <= base.length) return base;
    const getBox = (el) => {
      if (!el || typeof el.getBBox !== 'function') return null;
      const b = el.getBBox();
      if (!b || !Number.isFinite(b.x) || !Number.isFinite(b.y) || b.w < 0 || b.h < 0) return null;
      return b;
    };
    let minY = Infinity;
    let maxY = -Infinity;
    base.forEach((el) => {
      const b = getBox(el);
      if (!b) return;
      minY = Math.min(minY, b.y);
      maxY = Math.max(maxY, b.y + Math.max(1, b.h));
    });
    if (!Number.isFinite(minY)) return base;
    const bandH = Math.max(28, maxY - minY);
    const padY = Math.max(24, bandH * 0.65);
    const chosen = new Set(base);
    pool.forEach((el) => {
      if (chosen.has(el)) return;
      const b = getBox(el);
      if (!b) return;
      const cy = b.y + b.h / 2;
      if (cy >= minY - padY && cy <= maxY + padY) {
        chosen.add(el);
      }
    });
    return [...chosen];
  }

  async function captureViewportSnapshotForCompanion({ interactive = false, fullBoard = false, spatiotemporal = null } = {}) {
    if (!state.editor) {
      return {
        dataUrl: '',
        recentCloseupDataUrl: '',
        diagnosticOverlayDataUrl: '',
        hasTemporalOverlay: false,
        capturedStrokeElements: [],
        newStrokeElements: [],
        viewport: null,
        screenW: 0,
        screenH: 0,
        crop: null,
        capturedFullBoard: false,
        canvasBounds: null,
      };
    }
    const vp = state.editor.viewport;
    const screenSize = vp && typeof vp.getScreenRectSize === 'function' ? vp.getScreenRectSize() : null;
    const screenW = Math.max(1, Math.round(screenSize?.x || els.canvasHost.clientWidth || 1000));
    const screenH = Math.max(1, Math.round(screenSize?.y || els.canvasHost.clientHeight || 600));
    const clonedVp = vp && typeof vp.getTemporaryClone === 'function' ? vp.getTemporaryClone() : null;
    const useVp = clonedVp || vp;

    const screenRects = collectCanvasScreenRects(useVp);
    const offscreenInfo = detectOffscreenElements(screenRects, { x: 0, y: 0, w: screenW, h: screenH });
    const crop = computeTightSnapshotCrop(screenRects, screenW, screenH);
    const fullCrop = { x: 0, y: 0, w: screenW, h: screenH, cropped: false };

    const stState = spatiotemporal || computeCanvasSpatiotemporalState(Date.now());
    const groups = Array.isArray(stState.groups) ? stState.groups : [];
    const latestGroup = stState.latestGroup || null;

    const capturedStrokeElements = collectActiveStrokeElements();
    const newStrokeElements = capturedStrokeElements.filter((el) => !state.seenStrokeElements.has(el));
    // 特写焦点优先瞄准「时间上最新的一批笔迹」(latestGroup)，即使自动巡检刚刚看过、用户随即追问依然精准聚焦
    let focusCandidates = [];
    if (latestGroup && Array.isArray(latestGroup.elements) && latestGroup.elements.length > 0) {
      focusCandidates = latestGroup.elements;
    } else if (newStrokeElements.length > 0) {
      focusCandidates = newStrokeElements;
    } else if (interactive) {
      focusCandidates = state.lastBatchStrokeElements.filter((el) => capturedStrokeElements.includes(el));
    }

    const anchorMap = buildSemanticAnchorMap(groups);
    if (
      fullBoard &&
      offscreenInfo.total > 0 &&
      state.editor.image &&
      typeof state.editor.image.getAllElements === 'function' &&
      typeof state.editor.image.setExportRectDirectly === 'function' &&
      typeof state.editor.image.getImportExportRect === 'function' &&
      window.jsdraw &&
      window.jsdraw.Rect2
    ) {
      const worldBoxes = state.editor.image
        .getAllElements()
        .map((el) => (el && typeof el.getBBox === 'function' ? el.getBBox() : null))
        .filter((b) => b && Number.isFinite(b.x) && Number.isFinite(b.y) && b.w >= 0 && b.h >= 0);
      if (worldBoxes.length > 0) {
        const pad = 28;
        const minX = Math.min(...worldBoxes.map((b) => b.x)) - pad;
        const minY = Math.min(...worldBoxes.map((b) => b.y)) - pad;
        const maxX = Math.max(...worldBoxes.map((b) => b.x + Math.max(1, b.w))) + pad;
        const maxY = Math.max(...worldBoxes.map((b) => b.y + Math.max(1, b.h))) + pad;
        const width = Math.max(200, maxX - minX);
        const height = Math.max(160, maxY - minY);
        const prevRect = state.editor.image.getImportExportRect();
        let fullDataUrl = '';
        try {
          state.editor.image.setExportRectDirectly(new window.jsdraw.Rect2(minX, minY, width, height));
          const rawFull = await exportCompositedPngDataUrl();
          fullDataUrl = rawFull ? await downscaleDataUrl(rawFull, 1440) : '';
        } catch (_) {
          fullDataUrl = '';
        } finally {
          if (prevRect) {
            try {
              state.editor.image.setExportRectDirectly(prevRect);
            } catch (_) {
              /* ignore restore failure */
            }
          }
        }
        if (fullDataUrl) {
          // 即使走整板全景导出，也同步附带最新一行笔迹的 2x 局部高清特写，防止小字母在全景中缩糊
          let fullBoardCloseupUrl = '';
          if (focusCandidates.length > 0) {
            const lineFocusEls = expandSameLineFocusElements(focusCandidates, capturedStrokeElements);
            const closeupRendered = renderElementsToPngDataUrl(lineFocusEls, { pad: 28, dpr: 2, maxDim: 1080 });
            if (closeupRendered && closeupRendered.dataUrl) {
              fullBoardCloseupUrl = closeupRendered.dataUrl;
            }
          }
          return {
            dataUrl: fullDataUrl,
            recentCloseupDataUrl: fullBoardCloseupUrl,
            diagnosticOverlayDataUrl: '',
            hasTemporalOverlay: false,
            perceptualLayers: {
              clean_main_canvas: true,
              diagnostic_overlay: false,
              ink_only_closeup: false,
              figure_anchors: anchorMap.figures.length > 0,
            },
            capturedStrokeElements,
            newStrokeElements,
            viewport: clonedVp,
            screenW,
            screenH,
            crop: fullCrop,
            capturedFullBoard: true,
            canvasBounds: { minX, minY, width, height },
            anchorMap,
          };
        }
      }
    }

    try { await prewarmEquationLabelRasters(); } catch (_) { /* ignore */ }
    const canvases = Array.from(els.canvasHost.querySelectorAll('.imageEditorRenderArea canvas'));
    if (canvases.length > 0) {
      try {
        const ghostErases = Array.isArray(stState.ghostErases) ? stState.ghostErases : [];
        // 图 1：学生真实原画布（100% 保留真实笔色与完整式子，零伪色覆盖、零框线遮挡）
        const renderedMain = renderCanvasesCrop(canvases, screenW, screenH, crop, {
          maxEdge: 1280,
          minZoomScale: 1.5,
          colorChannels: false,
          boxesAndFlow: false,
          includePersistentAnnotations: true,
          vp: state.editor?.viewport || null,
        });
        const cleanMainForFilmstrip =
          state.canvasHistoryFrames.length >= 2
            ? renderCanvasesCrop(canvases, screenW, screenH, crop, { maxEdge: 440, minZoomScale: 1, includePersistentAnnotations: true, vp: state.editor?.viewport || null }).dataUrl
            : '';
        let recentCloseupDataUrl = '';
        let diagnosticOverlayDataUrl = '';
        let hasInkOnlyCloseup = false;
        let diagFlags = {
          hasTemporalOverlay: false,
          hasColorChannels: false,
          hasGhostInk: false,
          hasFlowArrows: false,
          hasHesitationHalo: false,
          hasCoordRuler: false,
          adaptiveDenseMode: false,
        };
        const overlapsCard = Boolean(
          latestGroup &&
          (
            latestGroup.location === 'on_stem' ||
            String(latestGroup.location || '').startsWith('on_option') ||
            String(latestGroup.location || '').startsWith('on_blank')
          ),
        );
        // 图 2A：最新落笔压在印刷题卡/横线/选项上时，发送包含同一行完整语境的去底双拼图（剥离印刷干扰）
        if (overlapsCard && focusCandidates.length > 0) {
          const lineFocusEls = expandSameLineFocusElements(focusCandidates, capturedStrokeElements);
          const allFocusRects = lineFocusEls
            .map((el) => elementToScreenRect(el, useVp))
            .filter(Boolean);
          const meaningfulFocusRects = allFocusRects.filter(
            (r) => r.canvasBBox && Math.max(r.canvasBBox.w, r.canvasBBox.h) >= 4,
          );
          const targetRects = meaningfulFocusRects.length > 0 ? meaningfulFocusRects : allFocusRects;
          if (targetRects.length > 0) {
            const closeupCrop = computeTightSnapshotCrop(
              targetRects.map((r) => ({ x: r.x, y: r.y, w: r.w, h: r.h })),
              screenW,
              screenH,
              { pad: 52, minW: 260, minH: 140, maxAreaRatio: 0.78 },
            );
            const lineGroup = latestGroup ? { ...latestGroup, elements: lineFocusEls } : { elements: lineFocusEls };
            const dualInkUrl = renderDeUnderlinedCloseup(canvases, screenW, screenH, closeupCrop, lineGroup, useVp);
            if (dualInkUrl) {
              recentCloseupDataUrl = dualInkUrl;
              hasInkOnlyCloseup = true;
            }
          }
        }
        // 图 2A-2：空白手写区最新一行笔迹也生成高清局部特写（1.85x 放大），避免小字母在整板图里被压成 1-2 个视觉方块
        if (!recentCloseupDataUrl && focusCandidates.length > 0) {
          const lineFocusEls = expandSameLineFocusElements(focusCandidates, capturedStrokeElements);
          const allFocusRects = lineFocusEls
            .map((el) => elementToScreenRect(el, useVp))
            .filter(Boolean);
          const meaningfulFocusRects = allFocusRects.filter(
            (r) => r.canvasBBox && Math.max(r.canvasBBox.w, r.canvasBBox.h) >= 4,
          );
          const targetRects = meaningfulFocusRects.length > 0 ? meaningfulFocusRects : allFocusRects;
          if (targetRects.length > 0) {
            const closeupCrop = computeTightSnapshotCrop(
              targetRects.map((r) => ({ x: r.x, y: r.y, w: r.w, h: r.h })),
              screenW,
              screenH,
              { pad: 44, minW: 220, minH: 120, maxAreaRatio: 0.72 },
            );
            if (closeupCrop && closeupCrop.cropped) {
              const renderedCloseup = renderCanvasesCrop(canvases, screenW, screenH, closeupCrop, {
                maxEdge: 960,
                minZoomScale: 1.85,
                colorChannels: false,
                boxesAndFlow: false,
                includePersistentAnnotations: true,
                vp: state.editor?.viewport || null,
              });
              if (renderedCloseup && renderedCloseup.dataUrl && renderedCloseup.dataUrl !== renderedMain.dataUrl) {
                recentCloseupDataUrl = renderedCloseup.dataUrl;
              }
            }
          }
        }
        // 图 2B：空白手写区有手写或近期擦改时，发送全画布后台诊断层（标注先后顺序/擦除残影/刻度，供 AI 拼出整题图景）
        if (!hasInkOnlyCloseup && (groups.length > 0 || ghostErases.length > 0)) {
          const renderedDiag = renderCanvasesCrop(canvases, screenW, screenH, crop, {
            maxEdge: 1120,
            minZoomScale: 1.4,
            overlayGroups: groups,
            ghostErases,
            colorChannels: groups.length > 0,
            boxesAndFlow: true,
            vp: useVp,
          });
          diagnosticOverlayDataUrl = renderedDiag.dataUrl || '';
          diagFlags = renderedDiag;
        }
        return {
          dataUrl: renderedMain.dataUrl,
          cleanMainForFilmstrip,
          recentCloseupDataUrl,
          diagnosticOverlayDataUrl,
          hasTemporalOverlay: diagFlags.hasTemporalOverlay,
          perceptualLayers: {
            clean_main_canvas: true,
            diagnostic_overlay: Boolean(diagnosticOverlayDataUrl),
            color_channels: Boolean(diagFlags.hasColorChannels),
            ghost_ink: Boolean(diagFlags.hasGhostInk),
            flow_arrows: Boolean(diagFlags.hasFlowArrows),
            hesitation_halo: Boolean(diagFlags.hasHesitationHalo),
            temporal_overlay: Boolean(diagFlags.hasTemporalOverlay),
            coord_ruler: Boolean(diagFlags.hasCoordRuler),
            adaptive_dense_mode: Boolean(diagFlags.adaptiveDenseMode),
            ink_only_closeup: Boolean(hasInkOnlyCloseup),
            figure_anchors: anchorMap.figures.length > 0,
          },
          capturedStrokeElements,
          newStrokeElements,
          viewport: clonedVp,
          screenW,
          screenH,
          crop,
          capturedFullBoard: false,
          canvasBounds: null,
          anchorMap,
        };
      } catch (_) {
        /* fallback to js-draw export */
      }
    }
    const fallbackUrl = await exportCompositedPngDataUrl();
    return {
      dataUrl: fallbackUrl,
      recentCloseupDataUrl: '',
      diagnosticOverlayDataUrl: '',
      hasTemporalOverlay: false,
      perceptualLayers: {
        clean_main_canvas: true,
        diagnostic_overlay: false,
        figure_anchors: anchorMap.figures.length > 0,
      },
      capturedStrokeElements,
      newStrokeElements,
      viewport: clonedVp,
      screenW,
      screenH,
      crop: fullCrop,
      capturedFullBoard: false,
      canvasBounds: null,
      anchorMap,
    };
  }

  function classifyStrokesAgainstQuestionCard(cardBox, regions, strokeBoxes, newStrokeBoxes = null) {
    if (!cardBox || !Number.isFinite(cardBox.x) || !Number.isFinite(cardBox.y) || cardBox.w <= 0 || cardBox.h <= 0) {
      return null;
    }
    const strokes = Array.isArray(strokeBoxes)
      ? strokeBoxes.filter((s) => s && Number.isFinite(s.x) && Number.isFinite(s.y) && s.w >= 0 && s.h >= 0)
      : [];
    if (strokes.length === 0) {
      return {
        total_strokes: 0,
        on_options: [],
        on_stem_strokes: 0,
        below_card_strokes: 0,
        latest_location: 'none',
        summary: '',
      };
    }

    const regList = Array.isArray(regions) ? regions : [];
    const blankRegions = regList
      .filter((r) => r && r.kind === 'blank')
      .map((r, idx) => ({
        index: Number(r.index || (idx + 1)),
        slot_kind: String(r.slot_kind || 'parens'),
        label: String(r.label || (r.slot_kind === 'underline' ? '题干横线作答空' : '题干括号作答区')),
        x: cardBox.x + r.rx * cardBox.w,
        y: cardBox.y + r.ry * cardBox.h,
        w: Math.max(12, r.rw * cardBox.w),
        h: Math.max(14, r.rh * cardBox.h),
      }));
    const optionRegions = regList
      .filter((r) => r && r.kind === 'option' && r.key)
      .map((r) => ({
        key: String(r.key),
        text: String(r.text || '').trim().slice(0, 60),
        x: cardBox.x + r.rx * cardBox.w,
        y: cardBox.y + r.ry * cardBox.h,
        w: Math.max(1, r.rw * cardBox.w),
        h: Math.max(1, r.rh * cardBox.h),
      }));
    const stemReg = regList.find((r) => r && r.kind === 'stem');
    const stemRect = stemReg
      ? {
          x: cardBox.x + stemReg.rx * cardBox.w,
          y: cardBox.y + stemReg.ry * cardBox.h,
          w: Math.max(1, stemReg.rw * cardBox.w),
          h: Math.max(1, stemReg.rh * cardBox.h),
        }
      : cardBox;

    const overlapArea = (a, b) => {
      const ix = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x));
      const iy = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
      return ix * iy;
    };

    const describeStemZone = (cx) => {
      const rel = (cx - stemRect.x) / Math.max(1, stemRect.w);
      if (rel < 0.36) return '题干左侧';
      if (rel < 0.68) return '题干中部';
      return '题干右侧';
    };

    const isPrimaryHitOnAnswerRegion = (strokeBox, cx, cy, region, expanded, ov) => {
      const inside = cx >= expanded.x && cx <= expanded.x + expanded.w && cy >= expanded.y && cy <= expanded.y + expanded.h;
      if (inside) {
        // 超高大型作图（如坐标轴/大圆）中心偶发落入外扩边沿时，仍需满足合理尺寸约束
        return strokeBox.h <= Math.max(region.h * 3.4, 150) && strokeBox.w <= Math.max(cardBox.w * 0.85, 360);
      }
      if (ov <= 0) return false;
      const strokeArea = Math.max(1, strokeBox.w * strokeBox.h);
      const overlapRatio = ov / strokeArea;
      // 仅当笔迹主体（>=35% 面积）真正压在作答空/选项上，且高度不是跨区域大图时才算命中
      return overlapRatio >= 0.35 && strokeBox.h <= Math.max(region.h * 2.6, 110);
    };

    const classifySingle = (sb) => {
      const cx = sb.x + sb.w / 2;
      const cy = sb.y + sb.h / 2;
      const strokeBox = { x: sb.x, y: sb.y, w: Math.max(4, sb.w), h: Math.max(4, sb.h) };

      // 坐标系等参数化作图元素绝不误归为「在题干空或选项上作答」
      if (!sb.isDiagram) {
        // 优先探测选择题括号作答区 / 填空横线作答空（允许手写字母略大于印刷括号）
        let matchedBlank = null;
        let bestBlankScore = -1;
        blankRegions.forEach((blank) => {
          const padX = Math.max(16, blank.w * 0.45);
          const padY = Math.max(14, blank.h * 0.65);
          const expanded = {
            x: blank.x - padX,
            y: blank.y - padY,
            w: blank.w + padX * 2,
            h: blank.h + padY * 2,
          };
          const ov = overlapArea(strokeBox, expanded);
          if (!isPrimaryHitOnAnswerRegion(strokeBox, cx, cy, blank, expanded, ov)) return;
          const inside = cx >= expanded.x && cx <= expanded.x + expanded.w && cy >= expanded.y && cy <= expanded.y + expanded.h;
          const exactOv = overlapArea(strokeBox, blank);
          const bCx = blank.x + blank.w / 2;
          const bCy = blank.y + blank.h / 2;
          const distSq = (cx - bCx) * (cx - bCx) + (cy - bCy) * (cy - bCy);
          const score = exactOv * 1200 + ov * 12 + (inside ? 600 : 0) - distSq * 0.01;
          if (score > bestBlankScore) {
            bestBlankScore = score;
            matchedBlank = blank;
          }
        });
        if (matchedBlank) {
          const zoneLabel = blankRegions.length > 1
            ? `题干第 ${matchedBlank.index} 个作答空`
            : matchedBlank.label;
          return { kind: 'blank', blank: matchedBlank, option: null, location: `on_blank:${matchedBlank.index}`, zone: zoneLabel };
        }

        let matchedOpt = null;
        let bestScore = -1;
        optionRegions.forEach((opt) => {
          const padX = Math.max(16, cardBox.w * 0.025);
          const padY = Math.max(10, opt.h * 0.4);
          const expanded = {
            x: opt.x - padX,
            y: opt.y - padY,
            w: opt.w + padX * 2,
            h: opt.h + padY * 2,
          };
          const ov = overlapArea(strokeBox, expanded);
          if (!isPrimaryHitOnAnswerRegion(strokeBox, cx, cy, opt, expanded, ov)) return;
          const inside = cx >= expanded.x && cx <= expanded.x + expanded.w && cy >= expanded.y && cy <= expanded.y + expanded.h;
          const exactOv = overlapArea(strokeBox, opt);
          const optCx = opt.x + opt.w / 2;
          const optCy = opt.y + opt.h / 2;
          const distSq = (cx - optCx) * (cx - optCx) + (cy - optCy) * (cy - optCy);
          const score = exactOv * 1000 + ov * 10 + (inside ? 500 : 0) - distSq * 0.01;
          if (score > bestScore) {
            bestScore = score;
            matchedOpt = opt;
          }
        });

        if (matchedOpt) {
          return { kind: 'option', option: matchedOpt, location: `on_option:${matchedOpt.key}`, zone: '' };
        }
      }

      const stemExpanded = {
        x: stemRect.x - 10,
        y: stemRect.y - 8,
        w: stemRect.w + 20,
        h: stemRect.h + 16,
      };
      const cardExpanded = {
        x: cardBox.x - 10,
        y: cardBox.y - 8,
        w: cardBox.w + 20,
        h: cardBox.h + 16,
      };
      const stemOv = overlapArea(strokeBox, stemExpanded);
      const cardOv = overlapArea(strokeBox, cardExpanded);
      const strokeArea = Math.max(1, strokeBox.w * strokeBox.h);
      const centerInCard = cx >= cardExpanded.x && cx <= cardExpanded.x + cardExpanded.w
        && cy >= cardExpanded.y && cy <= cardExpanded.y + cardExpanded.h;
      if (!sb.isDiagram && (centerInCard || Math.max(stemOv, cardOv) / strokeArea >= 0.35)) {
        return { kind: 'stem', option: null, location: 'on_stem', zone: describeStemZone(cx) };
      }
      if (cy > cardBox.y + cardBox.h + 4) {
        return { kind: 'below', option: null, location: 'below_card', zone: '题卡下方手写区' };
      }
      return { kind: 'around', option: null, location: 'around_card', zone: '题卡旁边空白区' };
    };

    const hasMeaningful = strokes.some((s) => Math.max(s.w, s.h) >= 4);
    const blankCounts = new Map();
    const optionCounts = new Map();
    let onStemStrokes = 0;
    let belowCardStrokes = 0;
    let latestLocation = 'around_card';
    let latestOption = null;
    let latestBlank = null;
    let latestZone = '';

    strokes.forEach((sb) => {
      const cls = classifySingle(sb);
      const isTinyDot = hasMeaningful && Math.max(sb.w, sb.h) < 4;
      if (cls.kind === 'blank' && cls.blank) {
        const prev = blankCounts.get(cls.blank.index) || {
          index: cls.blank.index,
          slot_kind: cls.blank.slot_kind,
          label: cls.zone,
          strokes: 0,
        };
        prev.strokes += 1;
        blankCounts.set(cls.blank.index, prev);
        onStemStrokes += 1;
        if (!isTinyDot) {
          latestLocation = cls.location;
          latestBlank = prev;
          latestOption = null;
          latestZone = cls.zone;
        }
        return;
      }
      if (cls.kind === 'option' && cls.option) {
        const prev = optionCounts.get(cls.option.key) || { key: cls.option.key, text: cls.option.text, strokes: 0 };
        prev.strokes += 1;
        optionCounts.set(cls.option.key, prev);
        if (!isTinyDot) {
          latestLocation = cls.location;
          latestOption = prev;
          latestBlank = null;
          latestZone = '';
        }
        return;
      }
      if (cls.kind === 'stem') {
        onStemStrokes += 1;
        if (!isTinyDot) {
          latestLocation = cls.location;
          latestOption = null;
          latestBlank = null;
          latestZone = cls.zone;
        }
        return;
      }
      if (cls.kind === 'below') {
        belowCardStrokes += 1;
      }
      if (!isTinyDot) {
        latestLocation = cls.location;
        latestOption = null;
        latestBlank = null;
        latestZone = cls.zone;
      }
    });

    const onBlanks = Array.from(blankCounts.values());
    const onOptions = Array.from(optionCounts.values());
    let summary = '';
    if (latestBlank) {
      summary = `最新笔迹落在「${latestBlank.label}」内`;
    } else if (latestOption) {
      const optDesc = latestOption.text ? `选项 ${latestOption.key}（${latestOption.text}）` : `选项 ${latestOption.key}`;
      summary = `最新笔迹落在题卡「${optDesc}」区域上`;
    } else if (latestLocation === 'on_stem') {
      summary = latestZone ? `最新笔迹直接标注在题卡${latestZone}上` : '最新笔迹直接标注在题卡题干区域上';
    } else if (latestLocation === 'below_card') {
      summary = '最新笔迹写在题卡下方手写区';
    } else {
      summary = '最新笔迹落在题卡旁边空白区';
    }

    const out = {
      total_strokes: strokes.length,
      on_blanks: onBlanks,
      on_options: onOptions,
      on_stem_strokes: onStemStrokes,
      below_card_strokes: belowCardStrokes,
      latest_location: latestLocation,
      answer_zone_hit: latestBlank ? 'blank' : (latestOption ? 'option' : ''),
      answer_zone_detail: latestBlank
        ? latestBlank.label
        : (latestOption ? `选项 ${latestOption.key} 附近` : ''),
      summary,
    };

    if (Array.isArray(newStrokeBoxes) && newStrokeBoxes.length > 0) {
      const validNew = newStrokeBoxes.filter(
        (s) => s && Number.isFinite(s.x) && Number.isFinite(s.y) && s.w >= 0 && s.h >= 0,
      );
      const meaningfulNew = validNew.filter((s) => Math.max(s.w, s.h) >= 4);
      const effectiveNew = meaningfulNew.length > 0 ? meaningfulNew : validNew;
      if (effectiveNew.length > 0) {
        const lastNewCls = classifySingle(effectiveNew[effectiveNew.length - 1]);
        let newDesc = '';
        if (lastNewCls.kind === 'blank' && lastNewCls.blank) {
          newDesc = `本次新增 ${effectiveNew.length} 笔，落在「${lastNewCls.zone}」内`;
          out.answer_zone_hit = 'blank';
          out.answer_zone_detail = lastNewCls.zone;
        } else if (lastNewCls.kind === 'option' && lastNewCls.option) {
          const optText = lastNewCls.option.text
            ? `选项 ${lastNewCls.option.key}（${lastNewCls.option.text}）`
            : `选项 ${lastNewCls.option.key}`;
          newDesc = `本次新增 ${effectiveNew.length} 笔，落在题卡「${optText}」区域上`;
          out.answer_zone_hit = 'option';
          out.answer_zone_detail = `选项 ${lastNewCls.option.key} 附近`;
        } else if (lastNewCls.kind === 'stem') {
          newDesc = `本次新增 ${effectiveNew.length} 笔，直接写在${lastNewCls.zone || '题卡题干区域'}上`;
        } else if (lastNewCls.kind === 'below') {
          newDesc = `本次新增 ${effectiveNew.length} 笔，写在题卡下方手写区`;
        } else {
          newDesc = `本次新增 ${effectiveNew.length} 笔，落在题卡旁边空白区`;
        }
        out.new_strokes_count = effectiveNew.length;
        out.new_strokes_location = lastNewCls.location;
        out.new_strokes_zone = lastNewCls.zone || '';
        out.new_strokes_summary = newDesc;
      }
    }

    return out;
  }

  function isParametricDiagramElement(el) {
    if (!el) return false;
    const id = typeof el.getId === 'function' ? el.getId() : '';
    const entry = id ? state.snappedShapeMap?.get(id) : null;
    const kind = entry?.shapeScreen?.kind || el?.__wbParametricMeta?.kind || '';
    return kind === 'axes' || kind === 'hyperbola' || kind === 'parabola' || kind === 'cuboid' || kind === 'cylinder' || kind === 'cone' || kind === 'pyramid';
  }

  function collectCanvasSpatialContext(
    newStrokeElements = null,
    spatiotemporal = null,
    hasTemporalOverlay = false,
    perceptualLayers = null,
  ) {
    if (!state.editor || !state.editor.image || typeof state.editor.image.getAllElements !== 'function') {
      return null;
    }
    const elements = state.editor.image.getAllElements();
    const cardEl = findLiveQuestionCardElement(elements);
    const vp = state.editor.viewport;
    const screenSize = vp && typeof vp.getScreenRectSize === 'function' ? vp.getScreenRectSize() : null;
    const screenW = Math.max(1, Math.round(screenSize?.x || els.canvasHost?.clientWidth || 1000));
    const screenH = Math.max(1, Math.round(screenSize?.y || els.canvasHost?.clientHeight || 600));
    const newSet = Array.isArray(newStrokeElements) ? new Set(newStrokeElements) : null;
    const strokeBoxes = [];
    const newStrokeBoxes = [];
    const strokeScreenBoxes = [];
    elements.forEach((el) => {
      if (!el || el === cardEl || typeof el.getBBox !== 'function') return;
      if (isQuestionCardComponent(el)) return;
      const b = el.getBBox();
      if (!b || !Number.isFinite(b.x) || !Number.isFinite(b.y)) return;
      const box = {
        x: b.x,
        y: b.y,
        w: Math.max(0, b.w),
        h: Math.max(0, b.h),
        isDiagram: isParametricDiagramElement(el),
      };
      strokeBoxes.push(box);
      if (newSet && newSet.has(el)) {
        newStrokeBoxes.push(box);
      }
      if (vp) {
        const sr = elementToScreenRect(el, vp);
        if (sr) strokeScreenBoxes.push({ x: sr.x, y: sr.y, w: sr.w, h: sr.h });
      }
    });
    const offscreen = vp
      ? detectOffscreenElements(strokeScreenBoxes, { x: 0, y: 0, w: screenW, h: screenH })
      : { above: 0, below: 0, left: 0, right: 0, total: 0 };

    const st = spatiotemporal || computeCanvasSpatiotemporalState(Date.now());
    const clusters = (Array.isArray(st?.groups) ? st.groups : []).map((g) => ({
      index: g.index,
      marker: g.marker,
      is_latest: Boolean(g.is_latest),
      stroke_count: g.stroke_count,
      location: g.location,
      zone: g.zone,
      relative_to_latest: String(g.relative_to_latest || ''),
      rework_count: Number(g.rework_count || 0),
      hesitant: Boolean(g.hesitant),
      hesitation_note: String(g.hesitation_note || ''),
      timestamp_known: Boolean(g.timestamp_known),
      age_seconds: g.age_seconds,
      time_label: g.time_label,
      badge_text: g.badge_text,
      bbox: g.bbox,
    }));
    const latestCluster = clusters.length > 0 ? clusters[clusters.length - 1] : null;
    const temporalFields = {
      clusters,
      latest_cluster: latestCluster,
      recent_erases_trail: Array.isArray(st?.recentErases) ? st.recentErases : [],
      timeline_summary: String(st?.timelineSummary || ''),
      has_temporal_overlay: Boolean(hasTemporalOverlay),
      perceptual_layers: perceptualLayers || null,
    };

    if (!cardEl || typeof cardEl.getBBox !== 'function') {
      if (offscreen.total > 0 || clusters.length > 0) {
        return {
          total_strokes: strokeBoxes.length,
          on_options: [],
          on_stem_strokes: 0,
          below_card_strokes: 0,
          latest_location: latestCluster?.location || '',
          summary: clusters.length > 0 ? `自由白板上共有 ${strokeBoxes.length} 笔手写内容` : '',
          ...(offscreen.total > 0 ? { offscreen } : {}),
          ...temporalFields,
        };
      }
      return null;
    }
    const cardBox = cardEl.getBBox();
    if (!cardBox || cardBox.w <= 0 || cardBox.h <= 0) return null;
    const out = classifyStrokesAgainstQuestionCard(cardBox, state.questionCardRegions, strokeBoxes, newStrokeBoxes);
    if (!out) return null;
    if (offscreen.total > 0) {
      out.offscreen = offscreen;
    }
    return { ...out, ...temporalFields };
  }

  function detectLatestStrokeAnswerSlot() {
    if (!state.editor || !state.editor.image || typeof state.editor.image.getAllElements !== 'function') {
      return null;
    }
    const regions = Array.isArray(state.questionCardRegions) ? state.questionCardRegions : [];
    if (regions.length === 0) return null;
    const hasAnswerSlots = regions.some((r) => r && (r.kind === 'blank' || r.kind === 'option'));
    if (!hasAnswerSlots) return null;
    const elements = state.editor.image.getAllElements();
    const cardEl = findLiveQuestionCardElement(elements);
    if (!cardEl || typeof cardEl.getBBox !== 'function') return null;
    const cardBox = cardEl.getBBox();
    if (!cardBox || cardBox.w <= 0 || cardBox.h <= 0) return null;

    let latestBox = null;
    for (let i = elements.length - 1; i >= 0; i -= 1) {
      const el = elements[i];
      if (!el || el === cardEl || isQuestionCardComponent(el) || typeof el.getBBox !== 'function') continue;
      if (isParametricDiagramElement(el)) return null;
      const b = el.getBBox();
      if (!b || !Number.isFinite(b.x) || !Number.isFinite(b.y)) continue;
      latestBox = { x: b.x, y: b.y, w: Math.max(0, b.w), h: Math.max(0, b.h), isDiagram: false };
      break;
    }
    if (!latestBox) return null;

    const res = classifyStrokesAgainstQuestionCard(cardBox, regions, [latestBox], [latestBox]);
    if (!res || !res.answer_zone_hit) return null;
    return {
      zone: res.answer_zone_hit,
      target: res.answer_zone_detail || (res.answer_zone_hit === 'blank' ? '题干作答空' : '选项附近'),
    };
  }

  function buildStrokeDiffEntries() {
    if (!state.editor || !state.editor.image || typeof state.editor.image.getAllElements !== 'function') {
      return [];
    }
    const elements = state.editor.image.getAllElements();
    const cardEl = findLiveQuestionCardElement(elements);
    const cardBox = cardEl && typeof cardEl.getBBox === 'function' ? cardEl.getBBox() : null;
    const regions = Array.isArray(state.questionCardRegions) ? state.questionCardRegions : [];
    const blankRegions = cardBox
      ? regions
          .filter((r) => r && r.kind === 'blank')
          .map((r, idx) => {
            const bw = Math.max(12, r.rw * cardBox.w);
            const bh = Math.max(14, r.rh * cardBox.h);
            const padX = Math.max(16, bw * 0.45);
            const padY = Math.max(14, bh * 0.65);
            return {
              label: String(r.label || (r.slot_kind === 'underline' ? '题干横线作答空' : '题干括号作答区')),
              index: Number(r.index || (idx + 1)),
              x: cardBox.x + r.rx * cardBox.w - padX,
              y: cardBox.y + r.ry * cardBox.h - padY,
              w: bw + padX * 2,
              h: bh + padY * 2,
            };
          })
      : [];
    const optionRegions = cardBox
      ? regions
          .filter((r) => r && r.kind === 'option' && r.key)
          .map((r) => ({
            key: String(r.key),
            x: cardBox.x + r.rx * cardBox.w - Math.max(16, cardBox.w * 0.025),
            y: cardBox.y + r.ry * cardBox.h - Math.max(10, r.rh * cardBox.h * 0.4),
            w: Math.max(1, r.rw * cardBox.w) + Math.max(16, cardBox.w * 0.025) * 2,
            h: Math.max(1, r.rh * cardBox.h) + Math.max(10, r.rh * cardBox.h * 0.4) * 2,
          }))
      : [];

    const resolveZone = (b, el) => {
      if (!cardBox || !b) return '画布手写区';
      if (isParametricDiagramElement(el)) {
        return (b.y + b.h / 2) > cardBox.y + cardBox.h + 4 ? '题卡下方手写区' : '画布作图区';
      }
      const cx = b.x + b.w / 2;
      const cy = b.y + b.h / 2;
      const maxAnswerH = 150;
      if (b.h <= maxAnswerH) {
        for (let i = 0; i < blankRegions.length; i += 1) {
          const blk = blankRegions[i];
          if (cx >= blk.x && cx <= blk.x + blk.w && cy >= blk.y && cy <= blk.y + blk.h) {
            return blankRegions.length > 1 ? `题干第 ${blk.index} 空` : blk.label;
          }
        }
        for (let i = 0; i < optionRegions.length; i += 1) {
          const opt = optionRegions[i];
          if (cx >= opt.x && cx <= opt.x + opt.w && cy >= opt.y && cy <= opt.y + opt.h) {
            return `选项 ${opt.key}`;
          }
        }
      }
      if (cx >= cardBox.x - 10 && cx <= cardBox.x + cardBox.w + 10 && cy >= cardBox.y - 8 && cy <= cardBox.y + cardBox.h + 8) {
        const rel = (cx - cardBox.x) / Math.max(1, cardBox.w);
        if (rel < 0.36) return '题干左侧';
        if (rel < 0.68) return '题干中部';
        return '题干右侧';
      }
      if (cy > cardBox.y + cardBox.h + 4) return '题卡下方手写区';
      return '题卡旁边空白区';
    };

    const entries = [];
    elements.forEach((el) => {
      if (!el || el === cardEl || typeof el.getBBox !== 'function' || isQuestionCardComponent(el)) return;
      const b = el.getBBox();
      if (!b || !Number.isFinite(b.x) || !Number.isFinite(b.y)) return;
      if (Math.max(b.w, b.h) < 4) return;
      entries.push({ id: getStrokeDiffId(el), zone: resolveZone(b, el) });
    });
    return entries;
  }

  function clearSpatialPins() {
    state.spatialPins = [];
    if (els.pinLayer) els.pinLayer.innerHTML = '';
  }

  function clearVisualCues() {
    clearTimeout(state.ephemeralCueTimer);
    state.ephemeralCueTimer = null;
    state.ephemeralCues = [];
    if (els.cueOverlay) els.cueOverlay.innerHTML = '';
  }

  function normPointToCanvasWorld(normX, normY, captureInfo) {
    const nx = Math.max(0, Math.min(1000, Number(normX) || 500));
    const ny = Math.max(0, Math.min(1000, Number(normY) || 500));
    const hasScreen = Boolean(captureInfo && captureInfo.screenW > 0 && captureInfo.screenH > 0);
    if (
      captureInfo &&
      captureInfo.canvasBounds &&
      captureInfo.canvasBounds.width > 0 &&
      captureInfo.canvasBounds.height > 0
    ) {
      return {
        canvasX: captureInfo.canvasBounds.minX + (nx / 1000) * captureInfo.canvasBounds.width,
        canvasY: captureInfo.canvasBounds.minY + (ny / 1000) * captureInfo.canvasBounds.height,
        normX: nx,
        normY: ny,
      };
    }
    const crop =
      captureInfo && captureInfo.crop && captureInfo.crop.w > 0 && captureInfo.crop.h > 0
        ? captureInfo.crop
        : (hasScreen ? { x: 0, y: 0, w: captureInfo.screenW, h: captureInfo.screenH } : null);
    const sx = crop ? crop.x + (nx / 1000) * crop.w : nx;
    const sy = crop ? crop.y + (ny / 1000) * crop.h : ny;
    if (captureInfo && captureInfo.viewport && window.jsdraw && window.jsdraw.Vec2 && hasScreen) {
      const worldPt = captureInfo.viewport.screenToCanvas(window.jsdraw.Vec2.of(sx, sy));
      if (worldPt && Number.isFinite(worldPt.x) && Number.isFinite(worldPt.y)) {
        return {
          canvasX: worldPt.x,
          canvasY: worldPt.y,
          normX: (sx / captureInfo.screenW) * 1000,
          normY: (sy / captureInfo.screenH) * 1000,
        };
      }
    }
    return {
      canvasX: NaN,
      canvasY: NaN,
      normX: hasScreen ? (sx / captureInfo.screenW) * 1000 : nx,
      normY: hasScreen ? (sy / captureInfo.screenH) * 1000 : ny,
    };
  }

  function resolveCueScreenPoint(pt) {
    const stageW = els.canvasStage ? (els.canvasStage.clientWidth || 1000) : 1000;
    const stageH = els.canvasStage ? (els.canvasStage.clientHeight || 600) : 600;
    if (
      state.editor &&
      state.editor.viewport &&
      window.jsdraw &&
      window.jsdraw.Vec2 &&
      Number.isFinite(pt.canvasX) &&
      Number.isFinite(pt.canvasY)
    ) {
      const s = state.editor.viewport.canvasToScreen(window.jsdraw.Vec2.of(pt.canvasX, pt.canvasY));
      if (s && Number.isFinite(s.x) && Number.isFinite(s.y)) {
        return { x: s.x, y: s.y };
      }
    }
    return { x: (pt.normX / 1000) * stageW, y: (pt.normY / 1000) * stageH };
  }

  function renderVisualCues() {
    if (!els.cueOverlay) return;
    const ns = 'http://www.w3.org/2000/svg';
    els.cueOverlay.innerHTML = '';
    if (!Array.isArray(state.ephemeralCues) || state.ephemeralCues.length === 0) return;

    const appendLabel = (group, x, y, text, isLink) => {
      if (!text) return;
      const safeText = String(text).slice(0, 22);
      const pillW = Math.max(44, safeText.length * 11 + 16);
      const pillH = 22;
      const px = Math.max(6, x - pillW / 2);
      const py = Math.max(6, y - pillH - 8);
      const rect = document.createElementNS(ns, 'rect');
      rect.setAttribute('x', String(px));
      rect.setAttribute('y', String(py));
      rect.setAttribute('width', String(pillW));
      rect.setAttribute('height', String(pillH));
      rect.setAttribute('rx', '6');
      rect.setAttribute('class', `wb-cue-pill-bg${isLink ? ' is-link' : ''}`);
      const labelEl = document.createElementNS(ns, 'text');
      labelEl.setAttribute('x', String(px + pillW / 2));
      labelEl.setAttribute('y', String(py + pillH / 2 + 4));
      labelEl.setAttribute('text-anchor', 'middle');
      labelEl.setAttribute('class', 'wb-cue-pill-text');
      labelEl.textContent = safeText;
      group.append(rect, labelEl);
    };

    state.ephemeralCues.forEach((cue) => {
      const g = document.createElementNS(ns, 'g');
      g.setAttribute('class', `wb-cue-group${cue.fading ? ' is-fading' : ''}`);
      if (cue.kind === 'pulse_ring') {
        const p = resolveCueScreenPoint(cue.p1);
        const r = Math.max(18, Math.min(72, Number(cue.r) || 34));
        const outer = document.createElementNS(ns, 'circle');
        outer.setAttribute('cx', String(p.x));
        outer.setAttribute('cy', String(p.y));
        outer.setAttribute('r', String(r));
        outer.setAttribute('class', 'wb-cue-ring-outer');
        const ring = document.createElementNS(ns, 'circle');
        ring.setAttribute('cx', String(p.x));
        ring.setAttribute('cy', String(p.y));
        ring.setAttribute('r', String(r));
        ring.setAttribute('class', 'wb-cue-ring');
        g.append(outer, ring);
        appendLabel(g, p.x, p.y - r, cue.label, false);
      } else if (cue.kind === 'dashed_guide') {
        const p1 = resolveCueScreenPoint(cue.p1);
        const p2 = resolveCueScreenPoint(cue.p2);
        const line = document.createElementNS(ns, 'line');
        line.setAttribute('x1', String(p1.x));
        line.setAttribute('y1', String(p1.y));
        line.setAttribute('x2', String(p2.x));
        line.setAttribute('y2', String(p2.y));
        line.setAttribute('class', 'wb-cue-guide');
        g.append(line);
        appendLabel(g, (p1.x + p2.x) / 2, Math.min(p1.y, p2.y), cue.label, false);
      } else if (cue.kind === 'link_focus') {
        const p1 = resolveCueScreenPoint(cue.p1);
        const p2 = resolveCueScreenPoint(cue.p2);
        const mx = (p1.x + p2.x) / 2;
        const my = (p1.y + p2.y) / 2 - Math.min(36, Math.hypot(p2.x - p1.x, p2.y - p1.y) * 0.22);
        const path = document.createElementNS(ns, 'path');
        path.setAttribute('d', `M ${p1.x} ${p1.y} Q ${mx} ${my} ${p2.x} ${p2.y}`);
        path.setAttribute('class', 'wb-cue-link');
        const c1 = document.createElementNS(ns, 'circle');
        c1.setAttribute('cx', String(p1.x));
        c1.setAttribute('cy', String(p1.y));
        c1.setAttribute('r', '5.5');
        c1.setAttribute('class', 'wb-cue-dot');
        const c2 = document.createElementNS(ns, 'circle');
        c2.setAttribute('cx', String(p2.x));
        c2.setAttribute('cy', String(p2.y));
        c2.setAttribute('r', '5.5');
        c2.setAttribute('class', 'wb-cue-dot');
        g.append(path, c1, c2);
        appendLabel(g, mx, my, cue.label, true);
      }
      els.cueOverlay.appendChild(g);
    });
  }

  function repositionVisualCues() {
    if (state.ephemeralCues.length > 0) renderVisualCues();
  }

  function resolveCueEndpoint(anchorSpec, normX, normY, captureInfo) {
    const resolver = window.WhiteboardCompanion?.resolveSemanticAnchorPoint;
    if (anchorSpec && typeof resolver === 'function' && captureInfo?.anchorMap) {
      const hit = resolver(anchorSpec, captureInfo.anchorMap);
      if (hit && Number.isFinite(hit.canvasX) && Number.isFinite(hit.canvasY)) {
        return {
          canvasX: hit.canvasX,
          canvasY: hit.canvasY,
          normX: Number.isFinite(Number(normX)) ? Number(normX) : 500,
          normY: Number.isFinite(Number(normY)) ? Number(normY) : 500,
          radius: hit.radius,
          matchedAnchor: hit.matched,
        };
      }
    }
    if (normX == null || normY == null || !Number.isFinite(Number(normX)) || !Number.isFinite(Number(normY))) {
      return null;
    }
    return normPointToCanvasWorld(normX, normY, captureInfo);
  }

  function showVisualCues(rawCues, captureInfo) {
    if (!Array.isArray(rawCues) || rawCues.length === 0) return [];
    clearVisualCues();
    const mapped = [];
    rawCues.slice(0, 2).forEach((item) => {
      if (!item || typeof item !== 'object') return;
      const kind = String(item.kind || '').trim();
      const label = String(item.label || '').trim().slice(0, 24);
      if (kind === 'pulse_ring') {
        const p1 = resolveCueEndpoint(item.target, item.x, item.y, captureInfo);
        if (!p1) return;
        const explicitR = item.r != null && Number.isFinite(Number(item.r)) ? Number(item.r) : null;
        const r = Math.max(18, Math.min(72, explicitR || p1.radius || 34));
        mapped.push({
          kind,
          p1,
          r,
          label,
          fading: false,
        });
      } else if (kind === 'dashed_guide' || kind === 'link_focus') {
        const fromSpec = item.from || item.figure_from || '';
        const toSpec = item.to || item.figure_to || '';
        const p1 = resolveCueEndpoint(fromSpec, item.x1, item.y1, captureInfo);
        const p2 = resolveCueEndpoint(toSpec, item.x2, item.y2, captureInfo);
        if (!p1 || !p2) return;
        mapped.push({
          kind,
          p1,
          p2,
          label,
          fading: false,
        });
      }
    });
    if (mapped.length === 0) return [];
    state.ephemeralCues = mapped;
    renderVisualCues();
    state.ephemeralCueTimer = setTimeout(() => {
      state.ephemeralCues.forEach((c) => { c.fading = true; });
      renderVisualCues();
      state.ephemeralCueTimer = setTimeout(() => {
        clearVisualCues();
      }, 650);
    }, 7_500);
    return mapped.map((c) => ({ ...c, fading: false }));
  }

  function replayVisualCues(mappedCues) {
    if (!Array.isArray(mappedCues) || mappedCues.length === 0) return;
    clearVisualCues();
    state.ephemeralCues = mappedCues.map((c) => ({ ...c, fading: false }));
    renderVisualCues();
    state.ephemeralCueTimer = setTimeout(() => {
      state.ephemeralCues.forEach((c) => { c.fading = true; });
      renderVisualCues();
      state.ephemeralCueTimer = setTimeout(() => {
        clearVisualCues();
      }, 650);
    }, 7_500);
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
          emitCompanionEvent('pin-detail', { tipId: pin.tipId });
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
    const rawNormX = Math.max(12, Math.min(988, Number(pinData.x) || 500));
    const rawNormY = Math.max(12, Math.min(988, Number(pinData.y) || 350));
    const hasScreen = Boolean(captureInfo && captureInfo.screenW > 0 && captureInfo.screenH > 0);
    let normX = rawNormX;
    let normY = rawNormY;
    let canvasX = NaN;
    let canvasY = NaN;

    if (
      captureInfo &&
      captureInfo.canvasBounds &&
      captureInfo.canvasBounds.width > 0 &&
      captureInfo.canvasBounds.height > 0
    ) {
      canvasX = captureInfo.canvasBounds.minX + (rawNormX / 1000) * captureInfo.canvasBounds.width;
      canvasY = captureInfo.canvasBounds.minY + (rawNormY / 1000) * captureInfo.canvasBounds.height;
      if (captureInfo.viewport && window.jsdraw && window.jsdraw.Vec2 && hasScreen) {
        const pt = captureInfo.viewport.canvasToScreen(window.jsdraw.Vec2.of(canvasX, canvasY));
        if (pt && Number.isFinite(pt.x) && Number.isFinite(pt.y)) {
          normX = Math.max(24, Math.min(976, (pt.x / captureInfo.screenW) * 1000));
          normY = Math.max(24, Math.min(976, (pt.y / captureInfo.screenH) * 1000));
        }
      }
    } else {
      const crop = (captureInfo && captureInfo.crop && captureInfo.crop.w > 0 && captureInfo.crop.h > 0)
        ? captureInfo.crop
        : (hasScreen ? { x: 0, y: 0, w: captureInfo.screenW, h: captureInfo.screenH } : null);
      const sx = crop ? (crop.x + (rawNormX / 1000) * crop.w) : rawNormX;
      const sy = crop ? (crop.y + (rawNormY / 1000) * crop.h) : rawNormY;
      normX = hasScreen ? Math.max(24, Math.min(976, (sx / captureInfo.screenW) * 1000)) : rawNormX;
      normY = hasScreen ? Math.max(24, Math.min(976, (sy / captureInfo.screenH) * 1000)) : rawNormY;
      if (captureInfo && captureInfo.viewport && window.jsdraw && window.jsdraw.Vec2 && hasScreen) {
        const worldPt = captureInfo.viewport.screenToCanvas(window.jsdraw.Vec2.of(sx, sy));
        if (worldPt && Number.isFinite(worldPt.x) && Number.isFinite(worldPt.y)) {
          canvasX = worldPt.x;
          canvasY = worldPt.y;
        }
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


  // ------------------------- 持久教学标注：KaTeX 方程标签 / 避障 / 拖拽 / 导出共用 -------------------------

  const EQ_LABEL_CONIC_KINDS = new Set(['hyperbola', 'parabola', 'circle', 'ellipse']);
  const eqLabelRasterCache = new Map(); // latex -> { status, canvas?, cssW?, cssH? }
  const eqLabelRasterPending = new Map(); // latex -> Promise<entry>
  let eqLabelRasterHostWrap = null;
  let eqLabelMeasureCanvas = null;

  function getEqLabelMeasureCtx() {
    if (!eqLabelMeasureCanvas) eqLabelMeasureCanvas = document.createElement('canvas');
    const c = eqLabelMeasureCanvas.getContext('2d');
    if (c) c.font = '600 14px "Cambria Math", "Times New Roman", serif';
    return c;
  }

  function ensureEqLabelRasterHost() {
    if (eqLabelRasterHostWrap && eqLabelRasterHostWrap.isConnected) return eqLabelRasterHostWrap;
    const wrap = document.createElement('div');
    wrap.style.cssText = 'position:fixed;left:-12000px;top:0;width:auto;height:auto;pointer-events:none;opacity:0;overflow:visible;z-index:-1;';
    wrap.setAttribute('aria-hidden', 'true');
    document.body.appendChild(wrap);
    eqLabelRasterHostWrap = wrap;
    return wrap;
  }

  async function rasterizeEquationLatexNow(latex) {
    const tex = String(latex || '').trim();
    if (!tex || !window.katex || typeof window.katex.render !== 'function' || typeof XMLSerializer !== 'function') {
      return { status: 'error' };
    }
    const wrap = ensureEqLabelRasterHost();
    const host = document.createElement('div');
    host.style.cssText = ';line-height:1.25;display:inline-block;padding:2px;box-sizing:border-box;white-space:nowrap;margin:0;';
    host.style.fontSize = '15px';
    wrap.appendChild(host);
    try {
      try {
        window.katex.render(tex, host, { throwOnError: false, strict: false, displayMode: false, output: 'html' });
      } catch (_) {
        window.katex.render(tex, host, { throwOnError: false, strict: false, displayMode: false });
      }
      const rect = host.getBoundingClientRect();
      const cssW = Math.max(16, Math.ceil(rect.width) + 2);
      const cssH = Math.max(18, Math.ceil(rect.height) + 2);

      const css = typeof getEmbeddedKatexCss === 'function' ? await getEmbeddedKatexCss() : '';
      const box = document.createElement('div');
      box.style.cssText = ';line-height:1.25;display:inline-block;padding:2px;box-sizing:border-box;white-space:nowrap;margin:0;';
      box.style.fontSize = '15px';
      box.innerHTML = host.innerHTML;
      const styleEl = document.createElement('style');
      styleEl.textContent = css;
      box.appendChild(styleEl);
      const serialized = new XMLSerializer().serializeToString(box);
      const svgText = '<svg xmlns="http://www.w3.org/2000/svg" width="' + cssW + '" height="' + cssH + '" viewBox="0 0 ' + cssW + ' ' + cssH + '">'
        + '<foreignObject x="0" y="0" width="' + cssW + '" height="' + cssH + '">' + serialized + '</foreignObject></svg>';

      const img = await new Promise((resolve) => {
        const im = new Image();
        im.onload = () => resolve(im);
        im.onerror = () => resolve(null);
        im.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svgText);
      });
      if (!img) return { status: 'error' };
      const dpr = 2;
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(cssW * dpr));
      canvas.height = Math.max(1, Math.round(cssH * dpr));
      const ctx = canvas.getContext('2d');
      if (!ctx) return { status: 'error' };
      ctx.drawImage(img, 0, 0, cssW * dpr, cssH * dpr);
      return { status: 'ready', canvas, cssW, cssH };
    } catch (_) {
      return { status: 'error' };
    } finally {
      host.remove();
    }
  }

  function getEquationLabelRasterSync(latex, kickOff = true) {
    const key = String(latex || '');
    if (!key) return null;
    const hit = eqLabelRasterCache.get(key);
    if (hit && hit.status === 'ready') return hit;
    if (hit && hit.status === 'error') return null;
    if (kickOff && !eqLabelRasterPending.has(key)) {
      const p = rasterizeEquationLatexNow(key).then((entry) => {
        eqLabelRasterPending.delete(key);
        eqLabelRasterCache.set(key, entry);
        while (eqLabelRasterCache.size > 80) {
          const oldest = eqLabelRasterCache.keys().next().value;
          if (oldest === undefined) break;
          eqLabelRasterCache.delete(oldest);
        }
        if (entry && entry.status === 'ready' && typeof ensureLaserLoop === 'function') ensureLaserLoop();
        return entry;
      }).catch(() => {
        eqLabelRasterPending.delete(key);
        const errEntry = { status: 'error' };
        eqLabelRasterCache.set(key, errEntry);
        return errEntry;
      });
      eqLabelRasterPending.set(key, p);
    }
    return null;
  }

  async function prewarmEquationLabelRasters(timeoutMs = 2200) {
    if (!window.katex || typeof window.WhiteboardInkEngine?.extractConicEquationInfo !== 'function') return;
    try {
      const { conics } = collectBoardAnnotationSources({ includeLivePreview: false, includeDragShift: false });
      const tasks = [];
      const seen = new Set();
      for (const item of conics) {
        const tex = item?.info?.latex;
        if (!tex || seen.has(tex)) continue;
        seen.add(tex);
        if (eqLabelRasterCache.get(tex)?.status === 'ready') continue;
        getEquationLabelRasterSync(tex, true);
        if (eqLabelRasterPending.get(tex)) tasks.push(eqLabelRasterPending.get(tex));
      }
      if (!tasks.length) return;
      const allDone = Promise.all(tasks.map((t) => t.catch(() => null)));
      await Promise.race([
        allDone,
        new Promise((resolve) => setTimeout(resolve, Math.max(300, timeoutMs))),
      ]);
    } catch (_) {
      /* 预热失败时回退纯文本，不阻塞导出 */
    }
  }

  function resolveOverlayShapeForEntry(entry, liveAxesShapesMap = null, includeLivePreview = false, includeDragShift = false) {
    const engine = window.WhiteboardInkEngine;
    let sh = entry?.shapeScreen;
    if (!sh) return null;
    if (includeLivePreview) {
      if (state.paramHandleDrag?.active && state.paramHandleDrag.entry === entry && state.paramHandleDrag.previewShape) {
        sh = state.paramHandleDrag.previewShape;
      } else if (state.paramCard?.open && state.paramCard.entry === entry && state.paramCard.livePreviewShape) {
        sh = state.paramCard.livePreviewShape;
      }
    }
    if (includeDragShift && state.shapeDrag?.active && state.shapeDrag.moved && state.shapeDrag.entry === entry
        && (state.shapeDrag.dxCanvas || state.shapeDrag.dyCanvas)) {
      const clone = engine.cloneShape(sh);
      translateShapeGeometry(clone, state.shapeDrag.dxCanvas || 0, state.shapeDrag.dyCanvas || 0);
      sh = clone;
    }
    return sh;
  }

  function collectBoardAnnotationSources({ includeLivePreview = false, includeDragShift = false } = {}) {
    const engine = window.WhiteboardInkEngine;
    const axes = [];
    const conics = [];
    const byKey = new Map();
    if (!engine || !state.editor?.image) return { axes, conics, byKey };

    const liveAxesEntries = typeof getLiveAxesEntries === 'function' ? getLiveAxesEntries() : [];
    const effectiveAxesShapes = [];
    for (const axE of liveAxesEntries) {
      const axSh = resolveOverlayShapeForEntry(axE, null, includeLivePreview, includeDragShift);
      if (axSh && axSh.kind === 'axes' && axSh.origin) {
        axes.push({ key: String(axE.element?.getId?.() || ''), shape: axSh });
        effectiveAxesShapes.push(axSh);
      }
    }

    const liveElems = new Set(state.editor.image.getAllElements?.() || []);
    const seenElements = new Set();
    for (const cEntry of state.snappedShapeMap.values()) {
      if (!cEntry?.element || !liveElems.has(cEntry.element) || seenElements.has(cEntry.element)) continue;
      seenElements.add(cEntry.element);
      const baseSh = cEntry.shapeScreen;
      if (!baseSh || !EQ_LABEL_CONIC_KINDS.has(baseSh.kind) || !baseSh.showEquation) continue;
      if (typeof engine.extractConicEquationInfo !== 'function') continue;
      const evalSh = resolveOverlayShapeForEntry(cEntry, null, includeLivePreview, includeDragShift);
      if (!evalSh) continue;
      let hostAxes = null;
      if (typeof engine.findHostAxesForShape === 'function') {
        const hostRes = engine.findHostAxesForShape(evalSh, effectiveAxesShapes);
        hostAxes = hostRes?.axes || null;
      }
      if (!hostAxes) continue; // 未关联坐标系不画误导标准方程
      const infoEq = engine.extractConicEquationInfo(evalSh, hostAxes);
      if (!infoEq || !infoEq.linkedToAxes) continue;
      const key = String(cEntry.element.getId?.() || '');
      const isDraggingLabel = Boolean(state.eqLabelDrag?.active && state.eqLabelDrag.entry === cEntry);
      const baseUserOff = (Number(evalSh.equationLabelDx) || Number(evalSh.equationLabelDy))
        ? { dx: Number(evalSh.equationLabelDx) || 0, dy: Number(evalSh.equationLabelDy) || 0 }
        : null;
      conics.push({
        key,
        shape: evalSh,
        info: infoEq,
        userOffset: baseUserOff,
        previewOffset: isDraggingLabel
          ? { dx: state.eqLabelDrag.curDx, dy: state.eqLabelDrag.curDy }
          : null,
        activeDrag: isDraggingLabel,
      });
      byKey.set(key, { entry: cEntry, shape: evalSh, hostAxes });
    }
    return { axes, conics, byKey };
  }

  function drawPersistentAnnotationsToContext(ctx, {
    toOut,
    fontScale = 1,
    width,
    height,
    collectHits = false,
    includeLivePreview = false,
    includeDragShift = false,
    fitToBounds = true,
  } = {}) {
    if (!ctx || typeof window.WhiteboardInkEngine?.computeBoardAnnotationPrimitives !== 'function') return [];
    const engine = window.WhiteboardInkEngine;
    const s = Math.max(0.3, Number(fontScale) || 1);
    const sources = collectBoardAnnotationSources({ includeLivePreview, includeDragShift });
    const me = typeof getMathEngine === 'function' ? getMathEngine() : null;
    const measureCtx = getEqLabelMeasureCtx();
    const plainFont = (primS) => '600 ' + (14 * primS).toFixed(1) + 'px "Cambria Math", "Times New Roman", serif';

    const primitives = engine.computeBoardAnnotationPrimitives({
      axes: sources.axes,
      conics: sources.conics,
      bounds: { minX: 8 * s, minY: 8 * s, maxX: width - 8 * s, maxY: height - 8 * s },
      fontScale: s,
      toOut,
      formatTickNumber: (val, mode) => me ? me.formatCoordNumber(val, mode) : String(Math.round(val * 100) / 100),
      formatPointLabel: (pt, sh) => (pt.label || '') + formatAxesCoordPair(pt.gx, pt.gy, sh),
      measurePlainText: (txt) => {
        if (!measureCtx) return 0;
        ctx.save();
        ctx.font = plainFont(s);
        const wPx = ctx.measureText(txt).width;
        ctx.restore();
        return wPx;
      },
      rasterSizeOfLatex: (latex) => {
        const r = getEquationLabelRasterSync(latex, collectHits || includeLivePreview);
        return r && r.status === 'ready' ? { cssW: r.cssW, cssH: r.cssH } : null;
      },
      fitToBounds,
      visibleBounds: { minX: 0, minY: 0, maxX: width, maxY: height },
    });

    const hitBoxes = [];
    for (const prim of primitives) {
      ctx.save();
      if (prim.type === 'text') {
        ctx.font = prim.font;
        ctx.textAlign = prim.align || 'center';
        ctx.textBaseline = 'middle';
        if (prim.halo !== false) {
          ctx.lineJoin = 'round';
          ctx.lineWidth = 3.2 * s;
          ctx.strokeStyle = 'rgba(255, 255, 255, 0.9)';
          ctx.strokeText(prim.text, prim.x, prim.y);
        }
        ctx.fillStyle = prim.color || '#334155';
        ctx.fillText(prim.text, prim.x, prim.y);
      } else if (prim.type === 'label') {
        ctx.beginPath();
        if (ctx.roundRect) ctx.roundRect(prim.x, prim.y, prim.w, prim.h, 7 * s);
        else ctx.rect(prim.x, prim.y, prim.w, prim.h);
        ctx.fillStyle = 'rgba(255, 255, 255, 0.96)';
        ctx.strokeStyle = prim.activeDrag ? 'rgba(15, 118, 110, 0.95)' : 'rgba(21, 122, 94, 0.45)';
        ctx.lineWidth = (prim.activeDrag ? 1.8 : 1.25) * s;
        ctx.fill();
        ctx.stroke();

        const raster = getEquationLabelRasterSync(prim.latex, false);
        if (raster && raster.status === 'ready' && raster.canvas) {
          const cw = prim.w - prim.padX * 2;
          const ch = prim.h - prim.padY * 2;
          ctx.drawImage(raster.canvas, prim.x + prim.padX, prim.y + prim.padY, cw, ch);
        } else {
          ctx.font = plainFont(s);
          ctx.fillStyle = '#0f172a';
          ctx.textAlign = 'left';
          ctx.textBaseline = 'middle';
          ctx.fillText(prim.plainText, prim.x + prim.padX, prim.y + prim.h / 2, Math.max(10, prim.w - prim.padX * 2));
        }
        if (collectHits) {
          const boundItem = sources.byKey.get(prim.key);
          if (boundItem) hitBoxes.push({ key: prim.key, prim, entry: boundItem.entry });
        }
      }
      ctx.restore();
    }
    if (collectHits) state.eqLabelHitRects = hitBoxes;
    return primitives;
  }

  function hitEquationLabelAtClient(clientX, clientY) {
    const list = state.eqLabelHitRects;
    if (!Array.isArray(list) || !list.length || !els.canvasStage) return null;
    const rect = els.canvasStage.getBoundingClientRect();
    const x = clientX - rect.left;
    const y = clientY - rect.top;
    for (let i = list.length - 1; i >= 0; i -= 1) {
      const item = list[i];
      const p = item?.prim;
      if (!p || !item.entry?.shapeScreen?.showEquation) continue;
      if (x >= p.x - 3 && x <= p.x + p.w + 3 && y >= p.y - 3 && y <= p.y + p.h + 3) {
        return item;
      }
    }
    return null;
  }

  function beginEquationLabelDrag(evt, hitItem) {
    const cEntry = hitItem?.entry;
    const p = hitItem?.prim;
    if (!cEntry || !p) return;
    const startOffDx = p.x - (Number.isFinite(p.defaultX) ? p.defaultX : p.x);
    const startOffDy = p.y - (Number.isFinite(p.defaultY) ? p.defaultY : p.y);
    const pointerId = evt.pointerId;
    state.eqLabelDrag = {
      active: true,
      pointerId,
      entry: cEntry,
      startClientX: evt.clientX,
      startClientY: evt.clientY,
      origDx: Number(cEntry.shapeScreen?.equationLabelDx) || 0,
      origDy: Number(cEntry.shapeScreen?.equationLabelDy) || 0,
      startOffDx,
      startOffDy,
      curDx: startOffDx,
      curDy: startOffDy,
      moved: false,
    };
    els.canvasStage?.classList.add('is-eq-label-drag');
    hideSnapPill?.();
    if (typeof ensureLaserLoop === 'function') ensureLaserLoop();

    const cleanup = () => {
      window.removeEventListener('pointermove', onMove, true);
      window.removeEventListener('pointerup', onUp, true);
      window.removeEventListener('pointercancel', onCancel, true);
      els.canvasStage?.classList.remove('is-eq-label-drag');
    };
    const finish = (commit) => {
      const drag = state.eqLabelDrag;
      cleanup();
      state.eqLabelDrag = null;
      if (commit && drag?.entry && drag.moved && typeof commitShapeParamUpdate === 'function') {
        const engine = window.WhiteboardInkEngine;
        const finalDx = Math.abs(drag.curDx) < 0.05 ? 0 : Math.round(drag.curDx * 10) / 10;
        const finalDy = Math.abs(drag.curDy) < 0.05 ? 0 : Math.round(drag.curDy * 10) / 10;
        const axesEntries = typeof getLiveAxesEntries === 'function' ? getLiveAxesEntries() : [];
        const liveAxesShapes = axesEntries.map((a) => a.shapeScreen).filter(Boolean);
        const hostAxes = engine.findHostAxesForShape(drag.entry.shapeScreen, liveAxesShapes)?.axes || null;
        const nextShape = engine.applyConicParameters(
          drag.entry.shapeScreen,
          { equationLabelDx: finalDx, equationLabelDy: finalDy },
          hostAxes,
        );
        commitShapeParamUpdate(drag.entry, nextShape, { syncCard: false });
      } else if (typeof ensureLaserLoop === 'function') {
        ensureLaserLoop();
      }
    };
    const onMove = (e) => {
      const drag = state.eqLabelDrag;
      if (!drag?.active || e.pointerId !== pointerId) return;
      const mdx = e.clientX - drag.startClientX;
      const mdy = e.clientY - drag.startClientY;
      if (Math.hypot(mdx, mdy) > 2) drag.moved = true;
      drag.curDx = drag.startOffDx + mdx;
      drag.curDy = drag.startOffDy + mdy;
      if (typeof ensureLaserLoop === 'function') ensureLaserLoop();
    };
    const onUp = (e) => {
      if (e.pointerId !== pointerId) return;
      e.stopPropagation();
      finish(true);
    };
    const onCancel = (e) => {
      if (e.pointerId !== pointerId) return;
      finish(false);
    };
    window.addEventListener('pointermove', onMove, true);
    window.addEventListener('pointerup', onUp, true);
    window.addEventListener('pointercancel', onCancel, true);
  }

  // 在导出的 SVG 末尾追加持久教学标注图层（不依赖外部字体，使用矢量 <text> + 白底圆角 <rect>）
  function appendPersistentAnnotationsToSvgElement(svgEl) {
    if (!svgEl || typeof document.createElementNS !== 'function') return svgEl;
    const engine = window.WhiteboardInkEngine;
    if (!engine || typeof engine.computeBoardAnnotationPrimitives !== 'function') return svgEl;
    const NS = 'http://www.w3.org/2000/svg';
    const vbAttr = String(svgEl.getAttribute('viewBox') || '').trim().split(/[\s,]+/).map(Number);
    const svgW = Number.parseFloat(svgEl.getAttribute('width')) || 800;
    const svgH = Number.parseFloat(svgEl.getAttribute('height')) || 600;
    const vx = vbAttr.length === 4 && vbAttr.every(Number.isFinite) ? vbAttr[0] : 0;
    const vy = vbAttr.length === 4 && vbAttr.every(Number.isFinite) ? vbAttr[1] : 0;
    const vw = vbAttr.length === 4 && vbAttr[2] > 0 ? vbAttr[2] : svgW;
    const vh = vbAttr.length === 4 && vbAttr[3] > 0 ? vbAttr[3] : svgH;
    // toSVG 内部将渲染视口 resetTransform(identity)，故 SVG 用户单位即画布世界坐标
    const fontScale = Math.max(0.25, vw / Math.max(1, svgW));
    const sources = collectBoardAnnotationSources({ includeLivePreview: false, includeDragShift: false });
    const me = typeof getMathEngine === 'function' ? getMathEngine() : null;
    const measureCtx = getEqLabelMeasureCtx();

    const primitives = engine.computeBoardAnnotationPrimitives({
      axes: sources.axes,
      conics: sources.conics,
      bounds: { minX: vx + 8 * fontScale, minY: vy + 8 * fontScale, maxX: vx + vw - 8 * fontScale, maxY: vy + vh - 8 * fontScale },
      fontScale,
      toOut: (pt) => ({ x: pt.x, y: pt.y }),
      formatTickNumber: (val, mode) => me ? me.formatCoordNumber(val, mode) : String(Math.round(val * 100) / 100),
      formatPointLabel: (pt, sh) => (pt.label || '') + formatAxesCoordPair(pt.gx, pt.gy, sh),
      measurePlainText: (txt) => {
        if (!measureCtx) return String(txt).length * 8 * fontScale;
        ctxMeasureForSvg(measureCtx, fontScale);
        return measureCtx.measureText(txt).width;
      },
      rasterSizeOfLatex: null,
    });

    const group = document.createElementNS(NS, 'g');
    group.setAttribute('data-wb-persistent-annotations', '1');
    for (const prim of primitives) {
      if (prim.type === 'text') {
        const t = document.createElementNS(NS, 'text');
        t.setAttribute('x', String(Math.round(prim.x * 100) / 100));
        t.setAttribute('y', String(Math.round(prim.y * 100) / 100));
        t.setAttribute('fill', prim.color || '#334155');
        t.setAttribute('text-anchor', prim.align === 'left' ? 'start' : prim.align === 'right' ? 'end' : 'middle');
        t.setAttribute('dominant-baseline', 'central');
        const sz = (prim.font || '').match(/(\d+(?:\.\d+)?)px/);
        if (sz) t.setAttribute('font-size', sz[1]);
        if (/italic/.test(prim.font || '')) t.setAttribute('font-style', 'italic');
        t.setAttribute('font-weight', /600|700/.test(prim.font || '') ? '600' : '500');
        t.setAttribute('font-family', /Cambria Math/.test(prim.font || '') ? 'Cambria Math, Times New Roman, serif' : 'system-ui, sans-serif');
        if (prim.halo !== false) {
          t.setAttribute('stroke', 'rgba(255,255,255,0.9)');
          t.setAttribute('stroke-width', String((3.2 * fontScale).toFixed(2)));
          t.setAttribute('paint-order', 'stroke');
        }
        t.textContent = prim.text;
        group.appendChild(t);
      } else if (prim.type === 'label') {
        const rect = document.createElementNS(NS, 'rect');
        rect.setAttribute('x', String(Math.round(prim.x * 100) / 100));
        rect.setAttribute('y', String(Math.round(prim.y * 100) / 100));
        rect.setAttribute('width', String(Math.round(prim.w * 100) / 100));
        rect.setAttribute('height', String(Math.round(prim.h * 100) / 100));
        rect.setAttribute('rx', String(Math.round(7 * prim.fontScale * 100) / 100));
        rect.setAttribute('fill', 'rgba(255,255,255,0.96)');
        rect.setAttribute('stroke', 'rgba(21,122,94,0.45)');
        rect.setAttribute('stroke-width', String((1.25 * fontScale).toFixed(2)));
        group.appendChild(rect);
        const t = document.createElementNS(NS, 'text');
        t.setAttribute('x', String(Math.round((prim.x + prim.w / 2) * 100) / 100));
        t.setAttribute('y', String(Math.round((prim.y + prim.h / 2) * 100) / 100));
        t.setAttribute('text-anchor', 'middle');
        t.setAttribute('dominant-baseline', 'central');
        t.setAttribute('font-size', String(Math.round(14 * prim.fontScale * 100) / 100));
        t.setAttribute('font-weight', '600');
        t.setAttribute('fill', '#0f172a');
        t.setAttribute('font-family', 'Cambria Math, KaTeX_Main, Times New Roman, serif');
        t.textContent = String(prim.plainText || '').replace(/\^2/g, '²').replace(/\*/g, '·');
        group.appendChild(t);
      }
    }
    svgEl.appendChild(group);
    return svgEl;
  }

  function ctxMeasureForSvg(c, s) {
    if (c) c.font = '600 ' + (14 * s).toFixed(1) + 'px "Cambria Math", "Times New Roman", serif';
  }

  async function exportCompositedPngDataUrl() {
    if (!state.editor) return '';
    try { await prewarmEquationLabelRasters(); } catch (_) { /* ignore raster prewarm errors */ }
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
          // 叠加持久标注（轴刻度、点标签、KaTeX 方程标签），排除激光笔/悬停等瞬时层
          try {
            const expVp = state.editor.image?.getImportExportViewport?.();
            const jd = window.jsdraw;
            if (expVp && jd?.Vec2) {
              const size = expVp.getScreenRectSize();
              const sx = canvas.width / Math.max(1, size.x);
              const sy = canvas.height / Math.max(1, size.y);
              const screenScale = Math.max(0.05, state.editor.viewport?.getScaleFactor?.() || sx);
              drawPersistentAnnotationsToContext(ctx, {
                toOut: (ptC) => {
                  const sp = expVp.canvasToScreen(jd.Vec2.of(ptC.x, ptC.y));
                  return { x: sp.x * sx, y: sp.y * sy };
                },
                fontScale: Math.max(0.65, Math.min(1.6, Math.sqrt(Math.min(sx, sy) / screenScale))),
                width: canvas.width,
                height: canvas.height,
                collectHits: false,
                includeLivePreview: false,
                includeDragShift: false,
                fitToBounds: true,
              });
            }
          } catch (_) { /* 标注失败时仍输出底图 */ }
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
    if (!svgEl) return '';
    try { appendPersistentAnnotationsToSvgElement(svgEl); } catch (_) { /* keep base SVG */ }
    return svgEl.outerHTML;
  }

  async function exportSvgTextAsync() {
    if (!state.editor) return '';
    try { await prewarmEquationLabelRasters(1200); } catch (_) { /* ignore */ }
    if (typeof state.editor.toSVGAsync === 'function') {
      try {
        const svgEl = await state.editor.toSVGAsync({ minDimension: 600, pauseAfterCount: 100 });
        if (svgEl) {
          try { appendPersistentAnnotationsToSvgElement(svgEl); } catch (_) { /* keep base SVG */ }
          return svgEl.outerHTML;
        }
      } catch (_) {
        /* fallback to sync toSVG */
      }
    }
    return exportSvgText();
  }

  function serializeBoardSceneJson(editorOverride = null) {
    const editor = editorOverride || state.editor;
    if (!editor?.image || typeof editor.image.getAllElements !== 'function') return null;
    try {
      const elems = editor.image.getAllElements();
      const serialized = [];
      for (let i = 0; i < elems.length; i += 1) {
        const el = elems[i];
        if (!el || typeof el.serialize !== 'function') return null;
        serialized.push(el.serialize());
      }
      const rect = typeof editor.getImportExportRect === 'function' ? editor.getImportExportRect() : null;
      const parametric = {};
      const liveSetForParam = new Set(elems);
      if (state.snappedShapeMap && state.snappedShapeMap.size > 0) {
        state.snappedShapeMap.forEach((entry, key) => {
          const id = typeof key === 'string' ? key : (entry?.element?.getId?.() || '');
          const shape = entry?.shapeScreen || entry?.shape;
          if (id && entry?.element && shape && liveSetForParam.has(entry.element)) {
            try { syncSnappedEntryGeometry(entry); } catch (_) { /* keep last known geometry */ }
            parametric[id] = { shape: entry.shapeScreen || shape, strokeConfig: entry.strokeConfig || null };
          }
        });
      }
      return {
        version: 1,
        importExportRect: rect
          ? { x: Number(rect.x) || 0, y: Number(rect.y) || 0, w: Number(rect.w) || 600, h: Number(rect.h) || 600 }
          : null,
        elements: serialized,
        parametric,
        geo: state.geoController ? state.geoController.serializeNodesForSave() : [],
      };
    } catch (_) {
      return null;
    }
  }

  // 白板是无限画布。固定导出区会让 js-draw 绘制灰色页框，并裁掉框外笔迹。
  function enableBoardAutoresize(editor) {
    const image = editor.image;
    if (image?.getAutoresizeEnabled?.() === false) {
      editor.dispatchNoAnnounce(image.setAutoresizeEnabled(true), false);
    }
  }

  async function loadBoardSvg(editor, svg) {
    const SVGLoader = window.jsdraw?.SVGLoader;
    if (typeof SVGLoader?.fromString === 'function') {
      const loader = SVGLoader.fromString(svg, { sanitize: true, loadMethod: 'domparser' });
      // 旧 SVG 可能仅有 viewBox。首帧就恢复自动扩展，避免大画板分批加载时闪框。
      await editor.loadFrom({
        start: (add, progress, setBounds) => loader.start(add, progress, (rect, options) =>
          setBounds(rect, { ...options, autoresize: true })),
      });
    } else {
      await editor.loadFromSVG(svg, true);
    }
    enableBoardAutoresize(editor);
  }

  function hydrateEditorFromSceneJson(editor, sceneJson) {
    const jd = window.jsdraw;
    if (!editor?.image || !jd?.AbstractComponent?.deserialize) return false;
    if (!sceneJson || !Array.isArray(sceneJson.elements)) return false;
    try {
      const components = [];
      for (let i = 0; i < sceneJson.elements.length; i += 1) {
        const raw = sceneJson.elements[i];
        if (!raw || (typeof jd.AbstractComponent.isNotDeserializable === 'function' && jd.AbstractComponent.isNotDeserializable(raw))) {
          return false;
        }
        const comp = jd.AbstractComponent.deserialize(raw);
        if (!comp) return false;
        // js-draw 原生 deserialize 不还原 loadSaveData（安全 TODO），这里只回填可信数组形式的 svgAttrs 白名单字段，
        // 以保留参数化图形 data-wb-shape 与几何画板 data-wb-geo / data-wb-geo-label 约束元数据
        const rawSvgAttrs = raw.loadSaveData && Array.isArray(raw.loadSaveData.svgAttrs) ? raw.loadSaveData.svgAttrs : null;
        if (rawSvgAttrs && typeof comp.getLoadSaveData === 'function') {
          const store = comp.getLoadSaveData();
          store.svgAttrs = [];
          for (const pair of rawSvgAttrs) {
            if (Array.isArray(pair) && pair.length === 2 && typeof pair[0] === 'string' && typeof pair[1] === 'string') {
              if (pair[0] === 'data-wb-shape' || pair[0] === 'data-wb-geo' || pair[0] === 'data-wb-geo-label') {
                store.svgAttrs.push([pair[0], pair[1]]);
              }
            }
          }
        }
        components.push(comp);
        // Reuse the persisted scene on entry. Do not serialize every old stroke
        // again on the first frame of a large board.
        archiveRuntime.loadedVersions.set(comp, raw);
      }
      editor.display?.setDraftMode?.(true);
      try {
        if (components.length > 0) {
          const cmds = components.map((comp) => jd.EditorImage.addComponent(comp, false));
          const batchCmd = cmds.length > 1 && typeof jd.uniteCommands === 'function' ? jd.uniteCommands(cmds) : cmds[0];
          editor.dispatchNoAnnounce(batchCmd, false);
        }
        // 旧快照的 importExportRect 只反映当时的内容范围，不能锁定后续书写区域。
        enableBoardAutoresize(editor);
      } finally {
        editor.display?.setDraftMode?.(false);
      }
      // 首选直接从每个元素序列化时携带的 data-wb-shape（loadSaveData.svgAttrs）精确恢复，
      // 兼容旧版 scene_json.parametric 字段兜底；两者统一走 registerSnappedShape。
      restoreParametricShapesFromComponents(
        components,
        sceneJson.elements.map((raw) => raw && raw.loadSaveData),
        sceneJson.parametric && typeof sceneJson.parametric === 'object' ? sceneJson.parametric : null,
      );
      editor.queueRerender?.();
      return true;
    } catch (_) {
      return false;
    }
  }

  function extractVisibleQuestionMedia(question) {
    if (!question) return [];
    if (window.QBCard && typeof window.QBCard.extractMedia === 'function') {
      return window.QBCard.extractMedia(question);
    }
    const content = question.content || {};
    const figures = Array.isArray(content.figures) ? content.figures : [];
    const sourceImages = Array.isArray(content.question_images) ? content.question_images : [];
    const out = [];
    const seen = new Set();
    const pushItem = (urlRaw, slot, figId, figIndex, label, widthMm = null, isOriginalCrop = false) => {
      const url = String(urlRaw || '').trim();
      const key = `${slot}|${url}`;
      if (!url || seen.has(key)) return;
      seen.add(key);
      out.push({ url, slot, figId, figIndex, label, widthMm, isOriginalCrop });
    };
    figures.forEach((fig, idx) => {
      if (fig && typeof fig === 'object') {
        if (String(fig.position || '').toLowerCase() === 'answer' || fig.missing) return;
      }
      const rawSlot = typeof fig === 'object' && fig ? String(fig.slot || 'stem').trim() : 'stem';
      const slot = /^[A-Ha-h]$/.test(rawSlot) ? rawSlot.toUpperCase() : 'stem';
      const fileName = typeof fig === 'object' && fig ? (fig.file || fig.name || `figure-${idx + 1}.png`) : '';
      const url = typeof fig === 'string'
        ? fig
        : ((fig && fig.url) || (fileName ? `/api/library/${question.id}/figures/${encodeURIComponent(fileName)}` : ''));
      const figId = (fig && typeof fig === 'object' && (fig.id || fig.candidate_key || fig.file || fig.name))
        ? String(fig.id || fig.candidate_key || fig.file || fig.name)
        : `fig-${slot}-${idx}`;
      const widthMm = typeof fig === 'object' && fig && Number(fig.width_mm) > 0 ? Number(fig.width_mm) : null;
      pushItem(url, slot, figId, idx, slot === 'stem' ? `配图 ${idx + 1}` : `选项 ${slot} 配图`, widthMm, false);
    });
    const isSourceImageMode = String(content.body_mode || '').toLowerCase() === 'source_image';
    sourceImages.forEach((img, idx) => {
      if (typeof img === 'object' && img && !img.url && !isSourceImageMode) return;
      const fileName = typeof img === 'object' && img ? (img.file || img.name || `question-${idx + 1}.png`) : '';
      const url = typeof img === 'string'
        ? img
        : ((img && img.url) || (fileName ? `/api/library/${question.id}/question-images/${encodeURIComponent(fileName)}` : ''));
      pushItem(url, 'stem', `src-${idx}`, -1 - idx, `原图 ${idx + 1}`, null, true);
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
      const CACHE_NAME = 'tiyouju-wb-katex-css-v1';
      const CACHE_KEY = '/__wb_cache__/embedded-katex.css';
      try {
        if (typeof caches !== 'undefined' && typeof caches.open === 'function') {
          const cache = await caches.open(CACHE_NAME);
          const cached = await cache.match(CACHE_KEY);
          if (cached) {
            const txt = await cached.text();
            if (txt && txt.length > 200) return txt;
          }
        }
      } catch (_) {
        /* ignore Cache API unavailable */
      }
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
        const compiled = rawCss
          .replace(/url\(([^)]+)\)\s*format\(["']?(?:woff|truetype)["']?\)\s*,?\s*/gi, '')
          .replace(/url\(([^)]+)\)/g, (full, inner) => {
            const key = inner.replace(/['"]/g, '').trim();
            return fontDataMap[key] ? `url("${fontDataMap[key]}")` : full;
          });
        try {
          if (compiled && typeof caches !== 'undefined' && typeof caches.open === 'function' && typeof Response !== 'undefined') {
            const cache = await caches.open(CACHE_NAME);
            void cache.put(CACHE_KEY, new Response(compiled, { headers: { 'Content-Type': 'text/css; charset=utf-8' } })).catch(() => {});
          }
        } catch (_) {
          /* ignore cache write failure */
        }
        return compiled;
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
    const header = [question.source_filename || question.origin || '']
      .filter((s) => s && s !== '其他')
      .join(' · ');
    if (header) lines.push(header);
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

  function extractCardRegionsFromDom(card, cardW, cardH) {
    if (!card || cardW <= 0 || cardH <= 0) return [];
    const baseRect = card.getBoundingClientRect();
    const ox = baseRect.left || 0;
    const oy = baseRect.top || 0;
    const w = Math.max(1, baseRect.width || cardW);
    const h = Math.max(1, baseRect.height || cardH);
    const regions = [];
    const stemEl = card.querySelector('[data-wb-region="stem"]');
    if (stemEl) {
      const r = stemEl.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) {
        regions.push({
          kind: 'stem',
          rx: (r.left - ox) / w,
          ry: (r.top - oy) / h,
          rw: r.width / w,
          rh: r.height / h,
        });
      }
      // 探测题干内的作答括号（qb-bracket）与填空横线（qb-blank），支持纯本地 0-Token 作答区感知
      let blankIdx = 0;
      stemEl.querySelectorAll('.qb-bracket, .qb-blank').forEach((slotEl) => {
        const sr = slotEl.getBoundingClientRect();
        if (sr.width <= 0 || sr.height <= 0) return;
        blankIdx += 1;
        const isUnderline = slotEl.classList.contains('qb-blank');
        regions.push({
          kind: 'blank',
          index: blankIdx,
          slot_kind: isUnderline ? 'underline' : 'parens',
          label: isUnderline ? '题干横线作答空' : '题干括号作答区',
          rx: (sr.left - ox) / w,
          ry: (sr.top - oy) / h,
          rw: sr.width / w,
          rh: sr.height / h,
        });
      });
      if (blankIdx === 0 && typeof document.createTreeWalker === 'function' && typeof document.createRange === 'function') {
        const walker = document.createTreeWalker(stemEl, NodeFilter.SHOW_TEXT);
        const slotRe = /[（(][\s\u3000]*[)）]|_{2,}|＿{2,}/g;
        let node = walker.nextNode();
        while (node) {
          const parent = node.parentElement;
          if (!parent || !parent.closest('.katex')) {
            const text = String(node.nodeValue || '');
            let m = slotRe.exec(text);
            while (m) {
              try {
                const rng = document.createRange();
                rng.setStart(node, m.index);
                rng.setEnd(node, m.index + m[0].length);
                const sr = rng.getBoundingClientRect();
                if (sr.width > 0 && sr.height > 0) {
                  blankIdx += 1;
                  const isUnderline = /^[_＿]/.test(m[0]);
                  regions.push({
                    kind: 'blank',
                    index: blankIdx,
                    slot_kind: isUnderline ? 'underline' : 'parens',
                    label: isUnderline ? '题干横线作答空' : '题干括号作答区',
                    rx: (sr.left - ox) / w,
                    ry: (sr.top - oy) / h,
                    rw: sr.width / w,
                    rh: sr.height / h,
                  });
                }
              } catch (_) {
                /* ignore range error */
              }
              m = slotRe.exec(text);
            }
            slotRe.lastIndex = 0;
          }
          node = walker.nextNode();
        }
      }
    }
    card.querySelectorAll('[data-wb-option-key]').forEach((optEl) => {
      const key = String(optEl.dataset.wbOptionKey || '').trim();
      if (!key) return;
      const r = optEl.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) return;
      regions.push({
        kind: 'option',
        key,
        text: String(optEl.dataset.wbOptionText || '').trim().slice(0, 60),
        rx: (r.left - ox) / w,
        ry: (r.top - oy) / h,
        rw: r.width / w,
        rh: r.height / h,
      });
    });
    card.querySelectorAll('[data-wb-figure-idx]').forEach((figEl) => {
      if (figEl.tagName === 'IMG' && figEl.closest('figure[data-wb-figure-idx]')) return;
      const idx = Number(figEl.dataset.wbFigureIdx || 0);
      const r = figEl.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) return;
      regions.push({
        kind: 'figure',
        index: idx,
        figId: String(figEl.dataset.wbFigId || ''),
        slot: String(figEl.dataset.wbFigSlot || figEl.dataset.figSlot || 'stem'),
        widthMm: Number(figEl.dataset.widthMm || 0) || null,
        isAnchor: Boolean(figEl.dataset.wbFigAnchor),
        rx: (r.left - ox) / w,
        ry: (r.top - oy) / h,
        rw: r.width / w,
        rh: r.height / h,
      });
    });
    return regions;
  }

  function isImageOnlyQuestion(question, mediaListOverride = null) {
    if (!question) return false;
    const content = question.content || {};
    const rawStem = String(content.stem || '').trim();
    const opts = content.options && typeof content.options === 'object' ? content.options : {};
    const optKeys = Object.keys(opts).filter((k) => String(opts[k] || '').trim());
    const media = Array.isArray(mediaListOverride) ? mediaListOverride : extractVisibleQuestionMedia(question);
    return !rawStem && optKeys.length === 0 && media.length > 0;
  }

  function computeFigureDisplayDimensions(naturalW, naturalH, targetW, maxH) {
    const nw = Number(naturalW) || 0;
    const nh = Number(naturalH) || 0;
    const tw = Math.max(80, Number(targetW) || CARD_FIGURE_WIDTH_DEFAULT);
    const mh = Math.max(80, Number(maxH) || Math.round(tw * 1.25));
    if (nw <= 0 || nh <= 0) {
      return { width: Math.round(tw), height: Math.round(Math.min(mh, tw * 0.68)) };
    }
    const aspect = nw / nh;
    let w = tw;
    let h = w / aspect;
    if (h > mh) {
      h = mh;
      w = h * aspect;
    }
    return {
      width: Math.max(40, Math.round(w)),
      height: Math.max(40, Math.round(h)),
    };
  }

  /**
   * 依据题干篇幅、选项数量与舞台宽度，自动规划题目区与配图区的协调比例，
   * 让配图首帧即以克制、清晰的教材比例贴合在题干旁，无需用户进画板后手动挪动或缩小。
   */
  function planWhiteboardQuestionProportion(question, stageW, { hasDiagrams = false, isImageOnly = false, figureCount = 0 } = {}) {
    const sw = Math.max(360, Number(stageW) || 1000);
    if (!hasDiagrams) {
      const cardWidth = Math.round(Math.max(Math.min(460, sw - 48), Math.min(720, sw - 72)));
      return { cardWidth, figureWidth: 0, maxFigureHeightPx: 0, layoutMode: 'row', isImageOnly: false };
    }
    if (isImageOnly) {
      const cardWidth = Math.round(Math.max(320, Math.min(600, sw - 64)));
      return {
        cardWidth,
        figureWidth: Math.max(240, cardWidth - 24),
        maxFigureHeightPx: 0,
        layoutMode: 'column',
        isImageOnly: true,
      };
    }

    const content = (question && question.content) || {};
    const stem = String(content.stem || '').trim();
    const opts = content.options && typeof content.options === 'object' ? content.options : {};
    const optCount = Object.keys(opts).filter((k) => String(opts[k] || '').trim()).length;
    // 估算题干阅读行数（去掉 LaTeX 命令干扰，按每行约 26 字估算，换行符独立计行）
    const plainLen = stem.replace(/\\[a-zA-Z]+/g, 'xx').replace(/[{}$\\]/g, '').length;
    const explicitLines = stem ? stem.split(/\r?\n/).length : 1;
    const estLines = Math.max(explicitLines, Math.ceil(plainLen / 26)) + (optCount > 0 ? Math.ceil(optCount / 2) + 1 : 0);

    // 紧贴题干的黄金图幅：短题（1-4行）配图约 195×160 以内，中题约 215×185，长题约 235×215；多图自动折行紧凑并排
    let figMaxW = estLines <= 4 ? 196 : (estLines <= 7 ? 216 : 236);
    let figMaxH = estLines <= 4 ? 160 : (estLines <= 7 ? 188 : 215);
    if (figureCount >= 2) {
      figMaxW = 200;
      figMaxH = 155;
    }
    // 左上角整体题面占画布舒适宽度（约 660~740px），留出右侧与下方大片纯净演算区
    const maxBlockW = Math.max(320, Math.min(740, sw - 64));
    const canSideBySide = figureCount <= 1 && maxBlockW >= 540 && (maxBlockW - figMaxW - 24) >= 310;
    if (canSideBySide) {
      const textColW = Math.min(500, Math.max(340, maxBlockW - figMaxW - 24));
      return {
        cardWidth: Math.round(Math.min(maxBlockW, textColW + figMaxW + 24)),
        figureWidth: figMaxW,
        maxFigureHeightPx: figMaxH,
        layoutMode: 'row',
        isImageOnly: false,
      };
    }
    return {
      cardWidth: Math.round(maxBlockW),
      figureWidth: Math.min(figMaxW, Math.max(160, maxBlockW - 24)),
      maxFigureHeightPx: figMaxH,
      layoutMode: 'column',
      isImageOnly: false,
    };
  }

  function computeQuestionCardLayout(
    stageW,
    { hasDiagrams = false, isImageOnly = false, figureWidthPref = 0, forceLayoutMode = null } = {},
  ) {
    const sw = Math.max(360, Number(stageW) || 1000);
    const minCardW = Math.min(460, Math.max(280, sw - 48));
    if (!hasDiagrams) {
      const cardWidth = Math.round(Math.max(minCardW, Math.min(720, sw - 72)));
      return { cardWidth, figureWidth: 0, layoutMode: 'row', isImageOnly: false };
    }
    if (isImageOnly) {
      const maxCardW = Math.max(minCardW, Math.min(CARD_IMAGE_ONLY_WIDTH_MAX + 44, sw - 48));
      const maxFigW = Math.max(CARD_IMAGE_ONLY_WIDTH_MIN, maxCardW - 44);
      const rawPref = Number(figureWidthPref);
      const defaultFigW = Math.min(CARD_IMAGE_ONLY_WIDTH_DEFAULT, maxFigW);
      const figureWidth = Math.round(
        Math.max(CARD_IMAGE_ONLY_WIDTH_MIN, Math.min(maxFigW, rawPref > 0 ? rawPref : defaultFigW)),
      );
      const cardWidth = Math.round(Math.max(minCardW, Math.min(maxCardW, Math.max(540, figureWidth + 44))));
      return {
        cardWidth,
        figureWidth: Math.min(figureWidth, Math.max(CARD_IMAGE_ONLY_WIDTH_MIN, cardWidth - 44)),
        layoutMode: 'column',
        isImageOnly: true,
      };
    }
    const maxStageCardW = Math.max(minCardW, Math.min(820, sw - 64));
    const maxFigW = Math.max(CARD_FIGURE_WIDTH_MIN, Math.min(CARD_FIGURE_WIDTH_MAX, maxStageCardW - 44));
    const rawPref = Number(figureWidthPref);
    const figureWidth = Math.round(
      Math.max(CARD_FIGURE_WIDTH_MIN, Math.min(maxFigW, rawPref > 0 ? rawPref : CARD_FIGURE_WIDTH_DEFAULT)),
    );
    const desiredRowCardW = Math.max(minCardW, Math.min(Math.max(760, figureWidth + 452), maxStageCardW));
    const remainingTextW = desiredRowCardW - 32 - 16 - (figureWidth + 12);
    const canUseRow = figureWidth <= CARD_FIGURE_ROW_MAX && remainingTextW >= 290;
    const useRow = forceLayoutMode === 'row' ? remainingTextW >= 220 : (forceLayoutMode === 'column' ? false : canUseRow);
    if (useRow) {
      return {
        cardWidth: Math.round(desiredRowCardW),
        figureWidth,
        layoutMode: 'row',
        isImageOnly: false,
      };
    }
    const colCardW = Math.round(Math.max(minCardW, Math.min(Math.max(760, figureWidth + 52), maxStageCardW)));
    const clampedFigW = Math.round(Math.min(figureWidth, Math.max(CARD_FIGURE_WIDTH_MIN, colCardW - 44)));
    return {
      cardWidth: colCardW,
      figureWidth: clampedFigW,
      layoutMode: 'column',
      isImageOnly: false,
    };
  }

  function loadImageDimensions(src, timeoutMs = 450) {
    if (!src) return Promise.resolve({ width: 0, height: 0 });
    return new Promise((resolve) => {
      let settled = false;
      const done = (w, h) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve({ width: Number(w) || 0, height: Number(h) || 0 });
      };
      const timer = setTimeout(() => done(0, 0), timeoutMs);
      const img = new Image();
      img.onload = () => done(img.naturalWidth || img.width, img.naturalHeight || img.height);
      img.onerror = () => done(0, 0);
      img.src = src;
    });
  }

  function buildQuestionCardDomTree(question, maxCssWidth, validMedia, options = {}) {
    if (window.QBCard && typeof window.QBCard.buildDom === 'function') {
      const built = window.QBCard.buildDom(question, {
        widthPx: maxCssWidth,
        media: validMedia,
        layoutMode: options.layoutMode,
        figureWidth: options.figureWidth,
        maxFigureHeightPx: options.maxFigureHeightPx || 0,
        clampExplicitToBox: Boolean(options.clampExplicitToBox),
        independentFigures: Boolean(options.independentFigures),
        optionLayout: options.optionLayout || 'auto',
        showBadges: false,
        xhtml: true,
        renderMath: renderMathText,
      });
      if (built?.card && options.frameless !== false) {
        built.card.classList.add('is-wb-frameless');
      }
      return built;
    }
    const content = (question && question.content) || {};
    const host = document.createElement('div');
    host.style.cssText = `position:fixed;left:-99999px;top:0;width:${maxCssWidth}px;pointer-events:none;z-index:-1;`;
    const card = document.createElement('div');
    card.className = options.frameless !== false ? 'qb-card qb-question is-wb-frameless' : 'qb-card qb-question';
    card.textContent = String(content.stem || '题目');
    host.appendChild(card);
    return { host, card, independentFigures: false, isSourceImageMode: false };
  }

  async function ensureQuestionCardRegions({ force = false } = {}) {
    const q = state.board && state.board.question;
    if (!q) return [];
    const cardEl = findLiveQuestionCardElement();
    const labelMeta = cardEl && typeof cardEl.getAltText === 'function'
      ? parseQuestionCardLabel(cardEl.getAltText())
      : { isCard: false, legacy: false, figureWidth: null, cardWidth: null, layoutMode: null };
    const stageW = els.canvasStage ? (els.canvasStage.clientWidth || 1000) : 1000;
    const mediaList = extractVisibleQuestionMedia(q);
    const isImageOnly = isImageOnlyQuestion(q, mediaList);
    const isLegacyCard = Boolean(cardEl && !labelMeta.isCard);
    let targetWidth;
    let figureWidth;
    let layoutMode;
    if (labelMeta.isCard && labelMeta.cardWidth) {
      targetWidth = labelMeta.cardWidth;
      figureWidth = Number(labelMeta.figureWidth) || 0;
      layoutMode = labelMeta.layoutMode || (isImageOnly ? 'column' : 'row');
    } else if (isLegacyCard) {
      const legacyMaxCap = mediaList.length > 0 ? 760 : 700;
      const imgNatW = Number(cardEl?.image?.image?.width || 0);
      targetWidth = imgNatW >= 400 ? Math.round(imgNatW / 2) : Math.max(460, Math.min(legacyMaxCap, stageW - 88));
      figureWidth = mediaList.length > 0 ? 192 : 0;
      layoutMode = isImageOnly ? 'column' : 'row';
    } else {
      const layout = computeQuestionCardLayout(stageW, {
        hasDiagrams: mediaList.length > 0,
        isImageOnly,
        figureWidthPref: state.cardFigureWidth,
      });
      targetWidth = layout.cardWidth;
      figureWidth = layout.figureWidth;
      layoutMode = layout.layoutMode;
    }

    const hasLiveIndependentFigs = getLiveQuestionFigureElements().length > 0;
    const useIndependentForRegions = Boolean(labelMeta.independent || hasLiveIndependentFigs);
    const useFramelessForRegions = labelMeta.isCard ? Boolean(labelMeta.frameless) : true;
    const qid = `${String(q.id || '')}|${targetWidth}|${figureWidth}|${layoutMode}|${isLegacyCard ? '1' : '0'}|${useIndependentForRegions ? '1' : '0'}|${useFramelessForRegions ? '1' : '0'}`;
    if (!force && state.questionCardRegions.length > 0 && state.questionCardRegionsQuestionId === qid) {
      return state.questionCardRegions;
    }
    const placeholders = await Promise.all(
      mediaList.map(async (m) => {
        const dims = await loadImageDimensions(m.url, 400);
        return { ...m, dataUrl: '', naturalWidth: dims.width, naturalHeight: dims.height };
      }),
    );
    const { host, card } = buildQuestionCardDomTree(q, targetWidth, placeholders, {
      figureWidth,
      layoutMode,
      independentFigures: useIndependentForRegions,
      frameless: useFramelessForRegions,
      legacy: isLegacyCard,
    });
    document.body.appendChild(host);
    try {
      const cardH = Math.max(84, Math.ceil(card.getBoundingClientRect().height));
      state.questionCardRegions = extractCardRegionsFromDom(card, targetWidth, cardH);
      state.questionCardRegionsQuestionId = qid;
      state.activeCardLayout = { cardWidth: targetWidth, figureWidth, layoutMode, isImageOnly, legacy: isLegacyCard };
      if (typeof syncCardFigureOverlay === 'function') syncCardFigureOverlay();
      if (typeof syncPopoverFigureSizeUI === 'function') syncPopoverFigureSizeUI();
      return state.questionCardRegions;
    } finally {
      host.remove();
    }
  }

  async function renderQuestionCardImage(question, maxCssWidth = 680, options = {}) {
    const mediaList = extractVisibleQuestionMedia(question);
    const embeddedMedia = await Promise.all(
      mediaList.map(async (m) => {
        const dataUrl = await fetchAsDataUrl(m.url);
        const dims = dataUrl ? await loadImageDimensions(dataUrl, 800) : { width: 0, height: 0 };
        return {
          ...m,
          dataUrl,
          naturalWidth: dims.width,
          naturalHeight: dims.height,
        };
      }),
    );
    const validMedia = embeddedMedia.filter((m) => Boolean(m.dataUrl));
    const built = buildQuestionCardDomTree(question, maxCssWidth, validMedia, options);
    const { host, card } = built;
    document.body.appendChild(host);

    try {
      const hasMath = Boolean(card.querySelector('.katex'));
      const [katexCss, cardCss] = await Promise.all([
        hasMath ? getEmbeddedKatexCss() : Promise.resolve(''),
        window.QBCard && typeof window.QBCard.getCardCssText === 'function'
          ? window.QBCard.getCardCssText()
          : Promise.resolve(''),
        // 等待内嵌图片尺寸稳定后再读取精确高度
        Promise.all(
          [...card.querySelectorAll('img')].map((imgEl) => (
            imgEl.complete ? Promise.resolve() : new Promise((res) => { imgEl.onload = res; imgEl.onerror = res; })
          )),
        ),
      ]);
      const cardW = maxCssWidth;
      const cardH = Math.max(84, Math.ceil(card.getBoundingClientRect().height) + 6);
      const regions = extractCardRegionsFromDom(card, cardW, cardH);
      const figureAnchors = built.independentFigures
        ? regions
            .filter((r) => r.kind === 'figure' && r.isAnchor)
            .map((r) => {
              const mediaItem = validMedia[r.index] || validMedia.find((m) => m.figId === r.figId) || null;
              return mediaItem ? { ...r, media: mediaItem } : null;
            })
            .filter(Boolean)
        : [];
      const serializer = new XMLSerializer();
      const cardXhtml = serializer.serializeToString(card);
      const svgMarkup = `<svg xmlns="http://www.w3.org/2000/svg" width="${cardW}" height="${cardH}" viewBox="0 0 ${cardW} ${cardH}">
        <foreignObject width="100%" height="100%">
          <div xmlns="http://www.w3.org/1999/xhtml" style="margin:0;padding:0;">
            <style>${katexCss}\n${cardCss}\n${QB_TYPESET_CARD_CSS}</style>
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
      // 为中等宽度题卡采用 3x 栅格化，确保用户在白板中放大题目后文字与公式依然锐利清晰
      const dpr = Math.min(3, Math.max(cardW <= 820 ? 3 : 2, Math.ceil(Number(window.devicePixelRatio) || 1)));
      const outCanvas = document.createElement('canvas');
      outCanvas.width = cardW * dpr;
      outCanvas.height = cardH * dpr;
      const outCtx = outCanvas.getContext('2d');
      outCtx.imageSmoothingEnabled = true;
      if ('imageSmoothingQuality' in outCtx) outCtx.imageSmoothingQuality = 'high';
      outCtx.scale(dpr, dpr);
      outCtx.drawImage(rasterImg, 0, 0, cardW, cardH);
      return {
        dataUrl: outCanvas.toDataURL('image/png'),
        logicalWidth: cardW,
        logicalHeight: cardH,
        regions,
        figureAnchors,
        independentFigures: Boolean(built.independentFigures),
      };
    } catch (_) {
      const fb = await buildFallbackQuestionCardPng(question, maxCssWidth);
      return { ...fb, regions: [], figureAnchors: [], independentFigures: false };
    } finally {
      host.remove();
    }
  }

  async function insertImageUrlOntoCanvas(url, label = '插入题目配图', options = {}) {
    if (!state.editor || !window.jsdraw) return null;
    try {
      const img = await new Promise((resolve, reject) => {
        const el = new Image();
        el.crossOrigin = 'anonymous';
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error('图片加载失败'));
        el.src = url;
      });
      const cleanLabel = String(label || '白板图片').trim() || '白板图片';
      img.setAttribute('alt', cleanLabel);
      img.setAttribute('aria-label', cleanLabel);

      const jd = window.jsdraw;
      const vp = state.editor.viewport;
      const stageW = els.canvasStage ? (els.canvasStage.clientWidth || 1000) : 1000;
      const stageH = els.canvasStage ? (els.canvasStage.clientHeight || 700) : 700;
      const vpScale = typeof vp.getScaleFactor === 'function' ? Math.max(0.05, vp.getScaleFactor() || 1) : 1;
      const natW = Math.max(1, img.naturalWidth || img.width);
      const natH = Math.max(1, img.naturalHeight || img.height);

      let desiredScreenW = Number(options.targetScreenWidth) || 0;
      if (desiredScreenW <= 0) {
        const minComfortW = Math.min(420, Math.max(280, stageW * 0.42));
        const maxComfortW = Math.min(680, Math.max(360, stageW * 0.62));
        desiredScreenW = natW < 320 ? minComfortW : Math.min(maxComfortW, Math.max(minComfortW, natW));
      }
      const maxScreenH = Math.max(220, stageH * 0.62);
      let imgScaleScreen = desiredScreenW / natW;
      if (natH * imgScaleScreen > maxScreenH) {
        imgScaleScreen = maxScreenH / natH;
      }
      const canvasScale = Math.max(0.05, imgScaleScreen / vpScale);
      const dispWCanvas = natW * canvasScale;
      const dispHCanvas = natH * canvasScale;

      let topLeftCanvas;
      const cardBox = options.belowCard ? resolveQuestionCardBox() : null;
      if (cardBox) {
        const cx = cardBox.x + cardBox.w / 2;
        topLeftCanvas = jd.Vec2.of(cx - dispWCanvas / 2, cardBox.y + cardBox.h + 24);
      } else {
        const vis = vp.visibleRect;
        if (vis && Number.isFinite(vis.x) && Number.isFinite(vis.y)) {
          topLeftCanvas = jd.Vec2.of(
            vis.x + (vis.w - dispWCanvas) / 2,
            vis.y + Math.max(72 / vpScale, (vis.h - dispHCanvas) / 2),
          );
        } else {
          const centerScreen = jd.Vec2.of((stageW - dispWCanvas * vpScale) / 2, Math.max(88, (stageH - dispHCanvas * vpScale) / 2));
          topLeftCanvas = vp.screenToCanvas(centerScreen);
        }
      }

      const transform = jd.Mat33.translation(topLeftCanvas).rightMul(jd.Mat33.scaling2D(canvasScale));
      const comp = await jd.ImageComponent.fromImage(img, transform);
      state.suppressStrokeTelemetry = true;
      try {
        state.editor.dispatch(jd.EditorImage.addComponent(comp, false));
      } finally {
        state.suppressStrokeTelemetry = false;
      }
      if (typeof selectCanvasImage === 'function') {
        selectCanvasImage(comp, { showPill: true, subtle: false, armedMove: false });
      }
      showToast('已贴入白板，拖四角可自由缩放，右键可拖动位置，直接落笔可画辅助线', 'success', 3200);
      return comp;
    } catch (err) {
      showToast(err.message || '图片贴入白板失败', 'error');
      return null;
    }
  }

  function resolveBoardFocusBox(cardBox, elementBoxes, stageW, stageH = 700) {
    const validCard =
      cardBox && Number.isFinite(cardBox.x) && Number.isFinite(cardBox.y) && cardBox.w > 0 && cardBox.h > 0
        ? cardBox
        : null;
    const boxes = Array.isArray(elementBoxes)
      ? elementBoxes.filter((b) => b && Number.isFinite(b.x) && Number.isFinite(b.y) && b.w >= 0 && b.h >= 0)
      : [];
    if (boxes.length === 0) return validCard;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    boxes.forEach((b) => {
      minX = Math.min(minX, b.x);
      minY = Math.min(minY, b.y);
      maxX = Math.max(maxX, b.x + Math.max(1, b.w));
      maxY = Math.max(maxY, b.y + Math.max(1, b.h));
    });
    const unionBox = {
      x: minX,
      y: minY,
      w: Math.max(1, maxX - minX),
      h: Math.max(1, maxY - minY),
    };
    if (!validCard) return unionBox;
    const sw = Math.max(320, Number(stageW) || 1000);
    const sh = Math.max(240, Number(stageH) || 700);
    // 若板面主笔迹紧贴题卡四周且总宽能被当前可用舞台容纳，连同题卡和周围笔迹一起居中展示；否则以题卡本身为居中锚点
    if (unionBox.w <= Math.max(validCard.w + 180, sw - 64) && unionBox.h <= sh * 1.45) {
      return {
        x: unionBox.x,
        y: Math.min(unionBox.y, validCard.y),
        w: unionBox.w,
        h: Math.max(validCard.h, unionBox.h),
      };
    }
    return validCard;
  }

  function computeStageCenteredViewportSpec(
    focusBox,
    currentView,
    stageSize,
    { mode = 'reflow', prevStageWidth = 0 } = {},
  ) {
    if (!focusBox || !Number.isFinite(focusBox.x) || !Number.isFinite(focusBox.y) || focusBox.w <= 0 || focusBox.h <= 0) {
      return null;
    }
    const stageW = Math.max(320, Number(stageSize?.width) || 1000);
    const stageH = Math.max(240, Number(stageSize?.height) || 700);
    const padX = stageW < 760 ? 18 : 32;
    const topClearance = 64;
    const rawFitScale = Math.min(1, Math.max(0.42, (stageW - padX * 2) / Math.max(1, focusBox.w)));
    const fitScale = rawFitScale >= 0.96 && focusBox.w <= stageW - 24 ? 1 : rawFitScale;

    const curScale = Number.isFinite(Number(currentView?.scale)) && Number(currentView.scale) > 0 ? Number(currentView.scale) : 1;
    const curTx = Number.isFinite(Number(currentView?.tx)) ? Number(currentView.tx) : 0;
    const curTy = Number.isFinite(Number(currentView?.ty)) ? Number(currentView.ty) : 0;
    const wasAutoScaled = Boolean(currentView?.wasAutoScaled);

    if (mode === 'initial') {
      const targetScale = fitScale;
      // 题目锚定在画板左上方（留出右侧与下方大片纯净演算区）；仅当超宽时平滑微缩适配
      const isTopLeftAnchored = focusBox.x <= 96;
      const desiredLeft = isTopLeftAnchored ? padX : Math.round((stageW - focusBox.w * targetScale) / 2);
      const tx = Math.round(desiredLeft - focusBox.x * targetScale);
      const normalTopBand = Math.abs(targetScale - 1) < 0.01 && focusBox.y >= 56 && focusBox.y <= Math.max(120, stageH * 0.22);
      const ty = normalTopBand ? 0 : Math.round(topClearance - focusBox.y * targetScale);
      return { scale: targetScale, tx, ty, isAutoFit: targetScale < 0.995 };
    }

    const prevW = Number(prevStageWidth) > 0 ? Number(prevStageWidth) : stageW;
    const curLeft = curScale * focusBox.x + curTx;
    const curRight = curLeft + focusBox.w * curScale;
    const curTop = curScale * focusBox.y + curTy;
    const curBottom = curTop + focusBox.h * curScale;
    // 若用户已经把画布手动平移到远离题卡的位置，不强行拉回视野
    if (curRight < -48 || curLeft > prevW + 48 || curBottom < -140 || curTop > stageH + 140) {
      return null;
    }

    const isDefaultOrAutoZoom = wasAutoScaled || Math.abs(curScale - 1) <= 0.08;
    const targetScale = isDefaultOrAutoZoom ? fitScale : Math.min(curScale, fitScale);
    const keepTopLeft = focusBox.x <= 96 && curLeft >= -16 && curLeft <= 96;
    let tx;
    if (keepTopLeft) {
      tx = Math.round(padX - focusBox.x * targetScale);
    } else if (isDefaultOrAutoZoom || curScale > fitScale) {
      const desiredLeft = Math.round((stageW - focusBox.w * targetScale) / 2);
      tx = Math.round(desiredLeft - focusBox.x * targetScale);
    } else {
      const shiftedLeft = curLeft + (stageW - prevW) / 2;
      const maxLeft = Math.max(padX, stageW - padX - focusBox.w * targetScale);
      const clampedLeft = Math.max(padX, Math.min(maxLeft, shiftedLeft));
      tx = Math.round(clampedLeft - focusBox.x * targetScale);
    }
    const keepTop =
      Math.abs(targetScale - curScale) > 0.01 && curTop >= 48 && curTop <= 88
        ? topClearance
        : Math.round(curTop);
    const ty = Math.round(keepTop - focusBox.y * targetScale);
    return { scale: targetScale, tx, ty, isAutoFit: targetScale < 0.995 };
  }

  function readCurrentViewportState(vp) {
    if (!vp || !window.jsdraw?.Vec2) return { scale: 1, tx: 0, ty: 0 };
    const scale = typeof vp.getScaleFactor === 'function' ? Number(vp.getScaleFactor() || 1) : 1;
    const origin = vp.canvasToScreen(window.jsdraw.Vec2.of(0, 0));
    return {
      scale: Number.isFinite(scale) && scale > 0 ? scale : 1,
      tx: origin && Number.isFinite(origin.x) ? origin.x : 0,
      ty: origin && Number.isFinite(origin.y) ? origin.y : 0,
    };
  }

  function applyViewportSpec(spec) {
    const editor = state.editor;
    if (!spec || !editor?.viewport || !window.jsdraw?.Mat33 || !window.jsdraw?.Vec2) return false;
    const jd = window.jsdraw;
    const cur = readCurrentViewportState(editor.viewport);
    if (
      Math.abs(cur.scale - spec.scale) < 0.002 &&
      Math.abs(cur.tx - spec.tx) < 1.5 &&
      Math.abs(cur.ty - spec.ty) < 1.5
    ) {
      return false;
    }
    const matrix = jd.Mat33.translation(jd.Vec2.of(spec.tx, spec.ty)).rightMul(jd.Mat33.scaling2D(spec.scale));
    editor.viewport.resetTransform(matrix);
    if (typeof editor.queueRerender === 'function') editor.queueRerender();
    state.lastAutoScale = spec.scale;
    return true;
  }

  function reframeBoardForStage({ mode = 'reflow', prevStageWidth = 0 } = {}) {
    const editor = state.editor;
    if (!editor?.image || !editor?.viewport) return false;
    const stageW = els.canvasStage ? (els.canvasStage.clientWidth || 1000) : 1000;
    const stageH = els.canvasStage ? (els.canvasStage.clientHeight || 700) : 700;
    const elements = typeof editor.image.getAllElements === 'function' ? editor.image.getAllElements() : [];
    if (elements.length === 0) return false;

    const cardEl = findLiveQuestionCardElement(elements);
    const cardBox = cardEl && typeof cardEl.getBBox === 'function' ? cardEl.getBBox() : null;
    const boxes = elements
      .map((el) => (el && typeof el.getBBox === 'function' ? el.getBBox() : null))
      .filter((b) => b && Number.isFinite(b.x) && Number.isFinite(b.y) && b.w >= 0 && b.h >= 0);

    const focusBox = resolveBoardFocusBox(cardBox, boxes, stageW, stageH);
    if (!focusBox) return false;

    if (mode === 'initial') {
      const unionMinX = Math.min(...boxes.map((b) => b.x));
      const unionMinY = Math.min(...boxes.map((b) => b.y));
      const unionMaxX = Math.max(...boxes.map((b) => b.x + Math.max(1, b.w)));
      const unionMaxY = Math.max(...boxes.map((b) => b.y + Math.max(1, b.h)));
      const refW = prevStageWidth > 0 ? prevStageWidth : stageW;
      const withinInitialRegion =
        unionMaxX > -100 && unionMinX < Math.max(refW, 1400) * 1.4 && unionMaxY > -100 && unionMinY < stageH * 2;
      if (!withinInitialRegion && !cardBox) {
        return false;
      }
    }

    const cur = readCurrentViewportState(editor.viewport);
    const wasAutoScaled = Math.abs(cur.scale - (state.lastAutoScale || 1)) < 0.015;
    const spec = computeStageCenteredViewportSpec(
      focusBox,
      { ...cur, wasAutoScaled },
      { width: stageW, height: stageH },
      { mode, prevStageWidth: prevStageWidth || state.lastStageWidth || stageW },
    );
    if (!spec) return false;
    state.lastStageWidth = stageW;
    return applyViewportSpec(spec);
  }

  async function placeQuestionCardOnCanvas({ auto = false, figureWidthOverride = null } = {}) {
    const q = state.board && state.board.question;
    if (!q || !state.editor || !window.jsdraw) return false;
    const token = state.autoPlaceToken;
    const stageW = els.canvasStage ? (els.canvasStage.clientWidth || 1000) : 1000;
    const mediaList = extractVisibleQuestionMedia(q);
    const hasDiagrams = mediaList.length > 0;
    const isImageOnly = isImageOnlyQuestion(q, mediaList);
    const stemFigCount = mediaList.filter((m) => !m.slot || m.slot === 'stem').length;
    const layout = Number(figureWidthOverride) > 0
      ? computeQuestionCardLayout(stageW, {
          hasDiagrams,
          isImageOnly,
          figureWidthPref: Number(figureWidthOverride),
        })
      : planWhiteboardQuestionProportion(q, stageW, {
          hasDiagrams,
          isImageOnly,
          figureCount: stemFigCount,
        });

    try {
      const isSourceImage = String(q.content?.body_mode || '').toLowerCase() === 'source_image' || isImageOnly;
      const rendered = await renderQuestionCardImage(q, layout.cardWidth, {
        figureWidth: layout.figureWidth,
        maxFigureHeightPx: layout.maxFigureHeightPx || 0,
        clampExplicitToBox: !(Number(figureWidthOverride) > 0) && !isSourceImage,
        layoutMode: layout.layoutMode,
        independentFigures: !isSourceImage && mediaList.length > 0,
        frameless: true,
      });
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

      const cardLabel = formatQuestionCardLabel({
        ...layout,
        independent: Boolean(rendered.independentFigures),
        frameless: true,
        framelessVersion: 3,
      });
      img.setAttribute('aria-label', cardLabel);
      img.setAttribute('alt', cardLabel);

      const jd = window.jsdraw;
      const vp = state.editor.viewport;
      const liveStageW = els.canvasStage ? (els.canvasStage.clientWidth || stageW) : stageW;
      // 题目固定锚定在画板左上方，右侧与下方留作完整演算与作图空间
      const leftScreen = liveStageW < 760 ? 18 : 32;
      const topScreen = 64;
      const worldTopLeft = vp.screenToCanvas(jd.Vec2.of(leftScreen, topScreen));
      const vpScale = typeof vp.getScaleFactor === 'function' ? (vp.getScaleFactor() || 1) : 1;
      const imgScale = rendered.logicalWidth / (Math.max(1, img.naturalWidth || img.width) * vpScale);
      const transform = jd.Mat33.translation(worldTopLeft).rightMul(jd.Mat33.scaling2D(imgScale));
      const comp = await jd.ImageComponent.fromImage(img, transform);
      const cardWorldW = rendered.logicalWidth / vpScale;
      const cardWorldH = rendered.logicalHeight / vpScale;
      const addCommands = [state.editor.image.addElement(comp)];

      // #97: 非整页裁片题卡的题干图与选项图全部升格为独立 js-draw ImageComponent，落位在对应锚点上
      if (rendered.independentFigures && Array.isArray(rendered.figureAnchors) && rendered.figureAnchors.length > 0) {
        const figComps = await Promise.all(
          rendered.figureAnchors.map(async (anchor) => {
            const media = anchor.media;
            if (!media || !media.dataUrl) return null;
            try {
              const figImg = await new Promise((resolve, reject) => {
                const el = new Image();
                el.onload = () => resolve(el);
                el.onerror = () => reject(new Error('配图加载失败'));
                el.src = media.dataUrl;
              });
              const figLabel = formatQuestionFigureLabel({
                figId: media.figId,
                slot: media.slot,
                figIndex: media.figIndex,
                widthMm: anchor.widthMm || media.widthMm || (window.QBCard ? window.QBCard.pxToMm(anchor.rw * rendered.logicalWidth) : 40),
                ax: anchor.rx,
                ay: anchor.ry,
              });
              figImg.setAttribute('aria-label', figLabel);
              figImg.setAttribute('alt', figLabel);
              const figWorldX = worldTopLeft.x + anchor.rx * cardWorldW;
              const figWorldY = worldTopLeft.y + anchor.ry * cardWorldH;
              const figWorldW = Math.max(12 / vpScale, anchor.rw * cardWorldW);
              const figScale = figWorldW / Math.max(1, figImg.naturalWidth || figImg.width);
              const figTransform = jd.Mat33.translation(jd.Vec2.of(figWorldX, figWorldY)).rightMul(jd.Mat33.scaling2D(figScale));
              return await jd.ImageComponent.fromImage(figImg, figTransform);
            } catch (_) {
              return null;
            }
          }),
        );
        figComps.filter(Boolean).forEach((figComp) => {
          addCommands.push(state.editor.image.addElement(figComp));
        });
      }

      const addCmd = addCommands.length > 1 ? jd.uniteCommands(addCommands) : addCommands[0];
      state.questionCardElement = comp;
      state.questionCardRegions = Array.isArray(rendered.regions) ? rendered.regions : [];
      state.questionCardRegionsQuestionId = `${String(q.id || '')}|${layout.cardWidth}|${layout.figureWidth}|${layout.layoutMode}|0`;
      state.activeCardLayout = { ...layout, legacy: false };
      state.lastStageWidth = liveStageW;
      state.lastAutoScale = vpScale;

      if (auto) {
        state.suppressCommandEvents = true;
        try {
          state.editor.dispatchNoAnnounce(addCmd, false);
        } finally {
          state.suppressCommandEvents = false;
        }
        reframeBoardForStage({ mode: 'initial' });
        requestAnimationFrame(() => {
          reframeBoardForStage({ mode: 'initial' });
          if (typeof syncPhotoOverlays === 'function') syncPhotoOverlays();
        });
        if (els.stampQuestionBtn) els.stampQuestionBtn.textContent = '再贴一份';
        if (typeof syncPhotoOverlays === 'function') syncPhotoOverlays();
        if (typeof syncPopoverFigureSizeUI === 'function') syncPopoverFigureSizeUI();
        // 延迟 500ms 静默落盘初始题卡，避免刚打开/重开白板瞬间做 2x PNG 合成阻塞主线程导致卡顿
        clearTimeout(state.autoPlaceSaveTimer);
        const expectedBoardId = state.board?.id || '';
        state.autoPlaceSaveTimer = setTimeout(() => {
          state.autoPlaceSaveTimer = null;
          if (!state.board || state.board.id !== expectedBoardId || state.autoPlaceToken !== token) return;
          void saveCurrentBoard({ silent: true, markQuestionPlaced: true });
        }, 500);
      } else {
        state.suppressStrokeTelemetry = true;
        try {
          state.editor.dispatch(addCmd);
        } finally {
          state.suppressStrokeTelemetry = false;
        }
        reframeBoardForStage({ mode: 'initial' });
        requestAnimationFrame(() => {
          reframeBoardForStage({ mode: 'initial' });
          if (typeof syncPhotoOverlays === 'function') syncPhotoOverlays();
        });
        if (els.stampQuestionBtn) els.stampQuestionBtn.textContent = '再贴一份';
        if (typeof syncPhotoOverlays === 'function') syncPhotoOverlays();
        if (typeof syncPopoverFigureSizeUI === 'function') syncPopoverFigureSizeUI();
        showToast('已将题目贴入画板左上方，配图已按比例排好（如需微调，悬停四角可缩放）', 'success');
      }
      return true;
    } catch (err) {
      if (!auto) showToast(err.message || '题卡贴入白板失败', 'error');
      return false;
    }
  }

  async function resizeQuestionCardFigure(targetFigureWidth, { persist = true, silent = false } = {}) {
    const q = state.board && state.board.question;
    const editor = state.editor;
    const jd = window.jsdraw;
    if (!q || !editor?.image || !editor?.viewport || !jd) return false;
    const mediaList = extractVisibleQuestionMedia(q);
    if (mediaList.length === 0) return false;
    const oldCard = findLiveQuestionCardElement();
    if (!oldCard) {
      return placeQuestionCardOnCanvas({ auto: false, figureWidthOverride: targetFigureWidth });
    }
    const liveIndepFigs = getLiveQuestionFigureElements();
    if (liveIndepFigs.length > 0) {
      // 画布上已存在独立配图时，直接等比缩放独立配图，绝不向题卡内烘焙第二张重复图片
      const desiredW = Math.max(60, Math.min(CARD_FIGURE_WIDTH_MAX, Math.round(Number(targetFigureWidth) || CARD_FIGURE_WIDTH_DEFAULT)));
      const stemFigs = liveIndepFigs.filter((el) => {
        const meta = typeof el.getAltText === 'function' ? parseQuestionFigureLabel(el.getAltText()) : { slot: 'stem' };
        return !meta.slot || meta.slot === 'stem';
      });
      const targets = stemFigs.length > 0 ? stemFigs : liveIndepFigs;
      let resizedAny = false;
      targets.forEach((el) => {
        const box = safeElementBBox(el);
        if (!box || box.w <= 0) return;
        const factor = desiredW / box.w;
        if (Math.abs(factor - 1) > 0.015) {
          if (scaleCanvasImageElement(el, factor)) resizedAny = true;
        }
      });
      if (persist) {
        state.cardFigureWidth = desiredW;
        writePref(STORAGE_KEYS.cardFigureWidth, desiredW);
      }
      const oldMetaCheck = typeof oldCard.getAltText === 'function' ? parseQuestionCardLabel(oldCard.getAltText()) : { isCard: false };
      if (!oldMetaCheck.independent || !oldMetaCheck.frameless) {
        void healQuestionCardLayoutOnBoard({ silent: true, preserveStrokes: true });
      }
      syncPhotoOverlays();
      syncPopoverFigureSizeUI();
      if (!silent) {
        showToast(resizedAny ? `配图已调整为 ${desiredW}px（Ctrl+Z 可还原）` : `当前配图已是 ${desiredW}px`, 'info', 1600);
      }
      return true;
    }
    if (state.cardResizing) {
      state.pendingCardFigureWidth = { targetFigureWidth, persist, silent };
      return false;
    }

    const stageW = els.canvasStage ? (els.canvasStage.clientWidth || 1000) : 1000;
    const isImageOnly = isImageOnlyQuestion(q, mediaList);
    const layout = computeQuestionCardLayout(stageW, {
      hasDiagrams: true,
      isImageOnly,
      figureWidthPref: targetFigureWidth,
    });
    const oldMeta = typeof oldCard.getAltText === 'function' ? parseQuestionCardLabel(oldCard.getAltText()) : { isCard: false };
    if (
      oldMeta.isCard &&
      oldMeta.frameless &&
      Number(oldMeta.figureWidth) === layout.figureWidth &&
      Number(oldMeta.cardWidth) === layout.cardWidth &&
      oldMeta.layoutMode === layout.layoutMode
    ) {
      if (!silent) showToast(`当前配图已是 ${layout.figureWidth}px`, 'info', 1400);
      return true;
    }

    const oldBox = safeElementBBox(oldCard);
    if (!oldBox || oldBox.w <= 0 || oldBox.h <= 0) return false;
    const oldNatW = Number(oldCard?.image?.image?.width || 0);
    const oldLogicalW = oldMeta.cardWidth || (oldNatW >= 400 ? oldNatW / 2 : oldBox.w);
    const canvasPerCss = Math.max(0.25, Math.min(4, oldBox.w / Math.max(1, oldLogicalW)));
    const oldZ = typeof oldCard.getZIndex === 'function' ? oldCard.getZIndex() : 0;

    state.cardResizing = true;
    try {
      const rendered = await renderQuestionCardImage(q, layout.cardWidth, {
        figureWidth: layout.figureWidth,
        layoutMode: layout.layoutMode,
        independentFigures: false,
        frameless: true,
      });
      if (!rendered || !rendered.dataUrl) return false;
      const liveElems = editor.image.getAllElements?.() || [];
      if (!liveElems.includes(oldCard)) return false;

      const img = await new Promise((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error('题卡图像重绘失败'));
        el.src = rendered.dataUrl;
      });
      const cardLabel = formatQuestionCardLabel({ ...layout, independent: false, frameless: true });
      img.setAttribute('aria-label', cardLabel);
      img.setAttribute('alt', cardLabel);

      const newCanvasW = rendered.logicalWidth * canvasPerCss;
      const imgScale = newCanvasW / Math.max(1, img.naturalWidth || img.width);
      const transform = jd.Mat33.translation(jd.Vec2.of(oldBox.x, oldBox.y)).rightMul(jd.Mat33.scaling2D(imgScale));
      const newComp = await jd.ImageComponent.fromImage(img, transform);
      const cmds = [
        new jd.Erase([oldCard]),
        jd.EditorImage.addComponent(newComp, false),
      ];
      if (typeof newComp.setZIndex === 'function') {
        cmds.push(newComp.setZIndex(oldZ));
      } else {
        newComp.zIndex = oldZ;
      }

      state.questionCardElement = newComp;
      state.questionCardRegions = Array.isArray(rendered.regions) ? rendered.regions : [];
      state.questionCardRegionsQuestionId = `${String(q.id || '')}|${layout.cardWidth}|${layout.figureWidth}|${layout.layoutMode}|0`;
      state.activeCardLayout = { ...layout, legacy: false };
      if (!isImageOnly && persist) {
        state.cardFigureWidth = layout.figureWidth;
        writePref(STORAGE_KEYS.cardFigureWidth, layout.figureWidth);
      }

      state.suppressStrokeTelemetry = true;
      try {
        editor.dispatch(jd.uniteCommands(cmds));
      } finally {
        state.suppressStrokeTelemetry = false;
      }
      repositionSpatialPins();
      repositionVisualCues();
      syncCardFigureOverlay();
      syncPopoverFigureSizeUI();
      if (!silent) {
        const modeHint = !isImageOnly && layout.layoutMode === 'column' ? ' · 下方大图模式' : '';
        showToast(`配图已调整为 ${layout.figureWidth}px${modeHint}（Ctrl+Z 可还原）`, 'info', 1800);
      }
      return true;
    } catch (err) {
      if (!silent) showToast(err.message || '调整题卡配图大小失败', 'error');
      return false;
    } finally {
      state.cardResizing = false;
      const queued = state.pendingCardFigureWidth;
      if (queued) {
        state.pendingCardFigureWidth = null;
        void resizeQuestionCardFigure(queued.targetFigureWidth, {
          persist: queued.persist,
          silent: queued.silent,
        });
      }
    }
  }

  /**
   * 自动修复旧版带框题卡或曾因旧缩放入口产生的卡内重复配图：
   * - 无手写笔迹时：静默升级为全画板居中、无框 + 单一独立配图，清理重复图；
   * - 已有手写笔迹时：严格保护文字原位置与宽度，仅当检测到卡内重复图且已存在独立配图时剔除卡内重复图。
   */
  async function healQuestionCardLayoutOnBoard({ silent = true, preserveStrokes = true } = {}) {
    const q = state.board && state.board.question;
    const editor = state.editor;
    const jd = window.jsdraw;
    if (!q || !editor?.image || !editor?.viewport || !jd || state.cardResizing || isCurrentBoardReadOnly()) return false;
    const oldCard = findLiveQuestionCardElement();
    if (!oldCard) return false;
    const allElems = editor.image.getAllElements?.() || [];
    const oldMeta = typeof oldCard.getAltText === 'function' ? parseQuestionCardLabel(oldCard.getAltText()) : { isCard: false };
    const mediaList = extractVisibleQuestionMedia(q);
    const isImageOnly = isImageOnlyQuestion(q, mediaList);
    const isSourceImage = String(q.content?.body_mode || '').toLowerCase() === 'source_image' || isImageOnly;
    const liveIndepFigs = getLiveQuestionFigureElements(allElems);
    const hasStrokes = collectActiveStrokeElements().length > 0;

    // 找出历史“贴出大图”留下的题目配图副本（alt 命中配图标签但非独立前缀）
    const mediaLabels = new Set(['题目配图', '插入题目配图', ...mediaList.map((m) => String(m.label || '').trim()).filter(Boolean)]);
    const detachedCopies = allElems.filter((el) => {
      if (!el || !isCanvasImageComponent(el) || isActualQuestionCardElement(el) || liveIndepFigs.includes(el)) return false;
      const alt = typeof el.getAltText === 'function' ? String(el.getAltText() || '').trim() : '';
      return mediaLabels.has(alt) || /^配图\s*\d+$/.test(alt);
    });

    const hasBakedDup = !isSourceImage && mediaList.length > 0 && !oldMeta.independent && (liveIndepFigs.length > 0 || detachedCopies.length > 0);
    const needsCleanHeaderUpgrade = (oldMeta.framelessVersion || 0) < 3;
    const needsFramelessUpgrade = needsCleanHeaderUpgrade || (!hasStrokes && ((oldMeta.framelessVersion || 0) < 2 || (!isSourceImage && mediaList.length > 0 && !oldMeta.independent)));
    if (!hasBakedDup && !needsFramelessUpgrade) return false;

    const oldBox = safeElementBBox(oldCard);
    if (!oldBox || oldBox.w <= 0 || oldBox.h <= 0) return false;
    const oldZ = typeof oldCard.getZIndex === 'function' ? oldCard.getZIndex() : 0;
    const stageW = els.canvasStage ? (els.canvasStage.clientWidth || 1000) : 1000;
    const vp = editor.viewport;
    const vpScale = typeof vp.getScaleFactor === 'function' ? Math.max(0.1, vp.getScaleFactor() || 1) : 1;

    state.cardResizing = true;
    try {
      const wantIndependent = !isSourceImage && mediaList.length > 0;
      const stemFigCount = mediaList.filter((m) => !m.slot || m.slot === 'stem').length;
      const layout = hasStrokes && preserveStrokes && oldMeta.cardWidth
        ? {
            cardWidth: oldMeta.cardWidth,
            figureWidth: Number(oldMeta.figureWidth) || CARD_FIGURE_WIDTH_DEFAULT,
            maxFigureHeightPx: 0,
            layoutMode: oldMeta.layoutMode || 'row',
            isImageOnly,
          }
        : planWhiteboardQuestionProportion(q, stageW, {
            hasDiagrams: mediaList.length > 0,
            isImageOnly,
            figureCount: stemFigCount,
          });
      const rendered = await renderQuestionCardImage(q, layout.cardWidth, {
        figureWidth: layout.figureWidth,
        maxFigureHeightPx: layout.maxFigureHeightPx || 0,
        clampExplicitToBox: !(hasStrokes && preserveStrokes) && !isSourceImage,
        layoutMode: layout.layoutMode,
        independentFigures: wantIndependent,
        frameless: true,
      });
      if (!rendered?.dataUrl) return false;
      const curElems = editor.image.getAllElements?.() || [];
      if (!curElems.includes(oldCard)) return false;

      const img = await new Promise((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error('题卡刷新失败'));
        el.src = rendered.dataUrl;
      });
      const nextLabel = formatQuestionCardLabel({
        ...layout,
        independent: Boolean(rendered.independentFigures),
        frameless: true,
        framelessVersion: 3,
      });
      img.setAttribute('aria-label', nextLabel);
      img.setAttribute('alt', nextLabel);

      let targetX = oldBox.x;
      let targetY = oldBox.y;
      let newCanvasW = rendered.logicalWidth / vpScale;
      if (hasStrokes && preserveStrokes) {
        const oldNatW = Number(oldCard?.image?.image?.width || 0);
        const oldLogicalW = oldMeta.cardWidth || (oldNatW >= 400 ? oldNatW / 2 : oldBox.w);
        const canvasPerCss = Math.max(0.25, Math.min(4, oldBox.w / Math.max(1, oldLogicalW)));
        newCanvasW = rendered.logicalWidth * canvasPerCss;
      } else {
        targetX = stageW < 760 ? 18 : 32;
        targetY = 64;
        newCanvasW = rendered.logicalWidth;
      }
      const imgScale = newCanvasW / Math.max(1, img.naturalWidth || img.width);
      const transform = jd.Mat33.translation(jd.Vec2.of(targetX, targetY)).rightMul(jd.Mat33.scaling2D(imgScale));
      const newCard = await jd.ImageComponent.fromImage(img, transform);
      const newCardWorldH = (rendered.logicalHeight * newCanvasW) / Math.max(1, rendered.logicalWidth);

      const toErase = [oldCard];
      const toAdd = [newCard];
      if (!hasStrokes && wantIndependent && Array.isArray(rendered.figureAnchors) && rendered.figureAnchors.length > 0) {
        // 无手写笔迹的损坏/旧版画板：清理所有旧重复配图，按新无框排版锚点放回唯一清晰的独立配图
        liveIndepFigs.forEach((el) => { if (curElems.includes(el)) toErase.push(el); });
        detachedCopies.forEach((el) => { if (curElems.includes(el)) toErase.push(el); });
        const figComps = await Promise.all(
          rendered.figureAnchors.map(async (anchor) => {
            const media = anchor.media;
            if (!media?.dataUrl) return null;
            try {
              const figImg = await new Promise((resolve, reject) => {
                const el = new Image();
                el.onload = () => resolve(el);
                el.onerror = () => reject(new Error('配图加载失败'));
                el.src = media.dataUrl;
              });
              const figLabel = formatQuestionFigureLabel({
                figId: media.figId,
                slot: media.slot,
                figIndex: media.figIndex,
                widthMm: anchor.widthMm || media.widthMm || (window.QBCard ? window.QBCard.pxToMm(anchor.rw * rendered.logicalWidth) : 40),
                ax: anchor.rx,
                ay: anchor.ry,
              });
              figImg.setAttribute('aria-label', figLabel);
              figImg.setAttribute('alt', figLabel);
              const figWorldX = targetX + anchor.rx * newCanvasW;
              const figWorldY = targetY + anchor.ry * newCardWorldH;
              const figWorldW = Math.max(12 / vpScale, anchor.rw * newCanvasW);
              const figScale = figWorldW / Math.max(1, figImg.naturalWidth || figImg.width);
              const figTransform = jd.Mat33.translation(jd.Vec2.of(figWorldX, figWorldY)).rightMul(jd.Mat33.scaling2D(figScale));
              return await jd.ImageComponent.fromImage(figImg, figTransform);
            } catch (_) {
              return null;
            }
          }),
        );
        figComps.filter(Boolean).forEach((fc) => toAdd.push(fc));
      } else if (hasStrokes && liveIndepFigs.length === 0 && detachedCopies.length > 0) {
        // 已有笔迹但卡内图与贴出图并存时，只清卡内重复，不删用户已定位的图
      }

      const cmds = [
        new jd.Erase(toErase),
        ...toAdd.map((el) => jd.EditorImage.addComponent(el, false)),
      ];
      if (typeof newCard.setZIndex === 'function') {
        cmds.push(newCard.setZIndex(oldZ));
      } else {
        newCard.zIndex = oldZ;
      }
      state.questionCardElement = newCard;
      state.questionCardRegions = Array.isArray(rendered.regions) ? rendered.regions : [];
      state.questionCardRegionsQuestionId = `${String(q.id || '')}|${layout.cardWidth}|${layout.figureWidth}|${layout.layoutMode}|0|${wantIndependent ? '1' : '0'}|1`;
      state.activeCardLayout = { ...layout, legacy: false };
      state.suppressCommandEvents = true;
      state.suppressStrokeTelemetry = true;
      try {
        editor.dispatchNoAnnounce(jd.uniteCommands(cmds), false);
      } finally {
        state.suppressCommandEvents = false;
        state.suppressStrokeTelemetry = false;
      }
      if (!hasStrokes) {
        if (editor.viewport && jd.Mat33?.identity && typeof editor.viewport.resetTransform === 'function') {
          editor.viewport.resetTransform(jd.Mat33.identity);
        }
        reframeBoardForStage({ mode: 'initial' });
        requestAnimationFrame(() => reframeBoardForStage({ mode: 'initial' }));
      }
      syncPhotoOverlays();
      syncPopoverFigureSizeUI();
      scheduleAutoSave();
      if (!silent) showToast('已去除题卡边框并修复重复配图', 'success', 1800);
      return true;
    } catch (_) {
      return false;
    } finally {
      state.cardResizing = false;
    }
  }

  // ------------------------- 照片 / 配图自由缩放与拖动交互 -------------------------

  function computeCornerResizeTransformSpec(origBBox, handle, pointerCanvas, { minDim = 36, maxDim = 3600 } = {}) {
    if (!origBBox || origBBox.w <= 0 || origBBox.h <= 0 || !pointerCanvas) return null;
    const h = String(handle || 'se');
    const signX = h === 'se' || h === 'ne' ? 1 : -1;
    const signY = h === 'se' || h === 'sw' ? 1 : -1;
    const anchor = {
      x: signX > 0 ? origBBox.x : origBBox.x + origBBox.w,
      y: signY > 0 ? origBBox.y : origBBox.y + origBBox.h,
    };
    const rawW = (Number(pointerCanvas.x) - anchor.x) * signX;
    const rawH = (Number(pointerCanvas.y) - anchor.y) * signY;
    const sx = rawW / Math.max(1, origBBox.w);
    const sy = rawH / Math.max(1, origBBox.h);
    let factor = Math.abs(sx - 1) >= Math.abs(sy - 1) ? sx : sy;
    if (!Number.isFinite(factor)) factor = 1;
    const minSide = Math.max(1, Math.min(origBBox.w, origBBox.h));
    const maxSide = Math.max(1, Math.max(origBBox.w, origBBox.h));
    const minFactor = Math.max(0.08, minDim / minSide);
    const maxFactor = Math.min(12, maxDim / maxSide);
    factor = Math.max(minFactor, Math.min(maxFactor, factor));
    const nextW = origBBox.w * factor;
    const nextH = origBBox.h * factor;
    return {
      anchor,
      factor,
      nextBox: {
        x: signX > 0 ? anchor.x : anchor.x - nextW,
        y: signY > 0 ? anchor.y : anchor.y - nextH,
        w: nextW,
        h: nextH,
      },
    };
  }

  function getRenderAreaStageOffset() {
    if (!els.canvasStage || !els.canvasHost) return { dx: 0, dy: 0 };
    const renderArea = els.canvasHost.querySelector('.imageEditorRenderArea');
    if (!renderArea) return { dx: 0, dy: 0 };
    const rRect = renderArea.getBoundingClientRect();
    const sRect = els.canvasStage.getBoundingClientRect();
    return { dx: rRect.left - sRect.left, dy: rRect.top - sRect.top };
  }

  function canvasBoxToStageRect(box) {
    const vp = state.editor?.viewport;
    const jd = window.jsdraw;
    if (!box || !vp || !jd?.Vec2 || box.w <= 0 || box.h <= 0) return null;
    const off = getRenderAreaStageOffset();
    const corners = [
      vp.canvasToScreen(jd.Vec2.of(box.x, box.y)),
      vp.canvasToScreen(jd.Vec2.of(box.x + box.w, box.y)),
      vp.canvasToScreen(jd.Vec2.of(box.x, box.y + box.h)),
      vp.canvasToScreen(jd.Vec2.of(box.x + box.w, box.y + box.h)),
    ].filter((pt) => pt && Number.isFinite(pt.x) && Number.isFinite(pt.y));
    if (!corners.length) return null;
    const minX = Math.min(...corners.map((p) => p.x)) + off.dx;
    const minY = Math.min(...corners.map((p) => p.y)) + off.dy;
    const maxX = Math.max(...corners.map((p) => p.x)) + off.dx;
    const maxY = Math.max(...corners.map((p) => p.y)) + off.dy;
    return { x: minX, y: minY, w: Math.max(1, maxX - minX), h: Math.max(1, maxY - minY) };
  }

  function getCardFigureScreenMetrics() {
    const q = state.board && state.board.question;
    if (!q || !state.editor?.viewport) return null;
    const cardEl = findLiveQuestionCardElement();
    if (!cardEl) return null;
    const cardBox = safeElementBBox(cardEl);
    if (!cardBox || cardBox.w <= 0 || cardBox.h <= 0) return null;
    const figRegions = (Array.isArray(state.questionCardRegions) ? state.questionCardRegions : [])
      .filter((r) => r && r.kind === 'figure' && r.rw > 0 && r.rh > 0);
    if (!figRegions.length) return null;

    let minRx = Infinity;
    let minRy = Infinity;
    let maxRx = -Infinity;
    let maxRy = -Infinity;
    const perFigStage = [];
    figRegions.forEach((r, idx) => {
      minRx = Math.min(minRx, r.rx);
      minRy = Math.min(minRy, r.ry);
      maxRx = Math.max(maxRx, r.rx + r.rw);
      maxRy = Math.max(maxRy, r.ry + r.rh);
      const cBox = {
        x: cardBox.x + r.rx * cardBox.w,
        y: cardBox.y + r.ry * cardBox.h,
        w: Math.max(4, r.rw * cardBox.w),
        h: Math.max(4, r.rh * cardBox.h),
      };
      const sBox = canvasBoxToStageRect(cBox);
      if (sBox) perFigStage.push({ index: Number(r.index ?? idx), stageRect: sBox, canvasBox: cBox });
    });
    const unionCanvas = {
      x: cardBox.x + minRx * cardBox.w,
      y: cardBox.y + minRy * cardBox.h,
      w: Math.max(4, (maxRx - minRx) * cardBox.w),
      h: Math.max(4, (maxRy - minRy) * cardBox.h),
    };
    const figScreen = canvasBoxToStageRect(unionCanvas);
    if (!figScreen) return null;

    const labelMeta = typeof cardEl.getAltText === 'function' ? parseQuestionCardLabel(cardEl.getAltText()) : { isCard: false };
    const isImageOnly = isImageOnlyQuestion(q);
    const figureWidth = labelMeta.isCard && Number(labelMeta.figureWidth) > 0
      ? Math.round(labelMeta.figureWidth)
      : (state.activeCardLayout?.figureWidth > 0 ? Math.round(state.activeCardLayout.figureWidth) : (isImageOnly ? CARD_IMAGE_ONLY_WIDTH_DEFAULT : 192));
    const layoutMode = labelMeta.isCard && labelMeta.layoutMode
      ? labelMeta.layoutMode
      : (state.activeCardLayout?.layoutMode || (isImageOnly ? 'column' : 'row'));

    return {
      cardEl,
      cardBox,
      figCanvas: unionCanvas,
      figScreen,
      perFigStage,
      figureWidth,
      layoutMode,
      isImageOnly,
    };
  }

  function findCardFigureAtStagePoint(stagePt) {
    if (!stagePt) return null;
    const metrics = getCardFigureScreenMetrics();
    if (!metrics) return null;
    for (let i = 0; i < metrics.perFigStage.length; i += 1) {
      const r = metrics.perFigStage[i].stageRect;
      if (
        stagePt.x >= r.x - 6 &&
        stagePt.x <= r.x + r.w + 6 &&
        stagePt.y >= r.y - 6 &&
        stagePt.y <= r.y + r.h + 6
      ) {
        return { ...metrics, hitFigureIdx: metrics.perFigStage[i].index };
      }
    }
    const u = metrics.figScreen;
    if (
      stagePt.x >= u.x - 6 &&
      stagePt.x <= u.x + u.w + 6 &&
      stagePt.y >= u.y - 6 &&
      stagePt.y <= u.y + u.h + 6
    ) {
      return { ...metrics, hitFigureIdx: 0 };
    }
    return null;
  }

  function findStandaloneImageAtScreenPoint(screenPt) {
    if (!screenPt || !state.editor?.image || !state.editor?.viewport) return null;
    const vp = state.editor.viewport;
    const elems = state.editor.image.getAllElements?.() || [];
    for (let i = elems.length - 1; i >= 0; i -= 1) {
      const el = elems[i];
      if (!el || !isCanvasImageComponent(el) || isActualQuestionCardElement(el)) continue;
      const r = elementToScreenRect(el, vp);
      if (!r) continue;
      if (
        screenPt.x >= r.x - 4 &&
        screenPt.x <= r.x + r.w + 4 &&
        screenPt.y >= r.y - 4 &&
        screenPt.y <= r.y + r.h + 4
      ) {
        return el;
      }
    }
    return null;
  }

  function findAnyCanvasImageAtScreenPoint(screenPt) {
    if (!screenPt || !state.editor?.image || !state.editor?.viewport) return null;
    const vp = state.editor.viewport;
    const elems = state.editor.image.getAllElements?.() || [];
    for (let i = elems.length - 1; i >= 0; i -= 1) {
      const el = elems[i];
      if (!el || !isCanvasImageComponent(el)) continue;
      const r = elementToScreenRect(el, vp);
      if (!r) continue;
      if (
        screenPt.x >= r.x &&
        screenPt.x <= r.x + r.w &&
        screenPt.y >= r.y &&
        screenPt.y <= r.y + r.h
      ) {
        return el;
      }
    }
    return null;
  }

  function resolveQuestionCardBaseWidth(cardEl, fallbackBox = null) {
    if (cardEl && typeof cardEl.getAltText === 'function') {
      const meta = parseQuestionCardLabel(cardEl.getAltText());
      if (meta.isCard && Number(meta.cardWidth) > 0) return Number(meta.cardWidth);
    }
    if (state.activeCardLayout && Number(state.activeCardLayout.cardWidth) > 0) {
      return Number(state.activeCardLayout.cardWidth);
    }
    const natW = Number(cardEl?.image?.image?.width || 0);
    if (natW >= 400) return Math.round(natW / 2);
    return fallbackBox && fallbackBox.w > 0 ? fallbackBox.w : 680;
  }

  /**
   * 计算导入题卡从右下角等比缩放的目标几何（以左上角为锚点，防止过度缩扁或撑爆画布）
   */
  function computeQuestionCardResizeSpec(
    origCardBox,
    pointerCanvas,
    {
      baseWidth = 0,
      minScale = CARD_SCALE_MIN,
      maxScale = CARD_SCALE_MAX,
      minWidth = CARD_WIDTH_MIN,
      maxWidth = CARD_WIDTH_MAX,
    } = {},
  ) {
    if (!origCardBox || origCardBox.w <= 0 || origCardBox.h <= 0 || !pointerCanvas) return null;
    const anchor = { x: origCardBox.x, y: origCardBox.y };
    const rawW = Number(pointerCanvas.x) - anchor.x;
    const rawH = Number(pointerCanvas.y) - anchor.y;
    const sx = rawW / Math.max(1, origCardBox.w);
    const sy = rawH / Math.max(1, origCardBox.h);
    let factor = Math.abs(sx - 1) >= Math.abs(sy - 1) ? sx : sy;
    if (!Number.isFinite(factor)) factor = 1;
    const refBaseW = Number(baseWidth) > 0 ? Number(baseWidth) : origCardBox.w;
    const effMinW = Math.max(minWidth, refBaseW * minScale);
    const effMaxW = Math.min(maxWidth, refBaseW * maxScale);
    const minFactor = Math.max(0.15, effMinW / Math.max(1, origCardBox.w));
    const maxFactor = Math.max(minFactor, effMaxW / Math.max(1, origCardBox.w));
    factor = Math.max(minFactor, Math.min(maxFactor, factor));
    const nextW = origCardBox.w * factor;
    const nextH = origCardBox.h * factor;
    return {
      anchor,
      factor,
      scaleRatio: nextW / Math.max(1, refBaseW),
      nextBox: { x: anchor.x, y: anchor.y, w: nextW, h: nextH },
    };
  }

  /**
   * 筛出仍贴合在题卡内的独立配图，缩放题卡时随题干以同一左上角锚点联动等比缩放；
   * 已被用户拖离题卡另放他处的独立配图保持不动。
   */
  function collectAnchoredCardFigures(cardBox, figureEntries, { pad = 36 } = {}) {
    if (!cardBox || cardBox.w <= 0 || cardBox.h <= 0 || !Array.isArray(figureEntries)) return [];
    const left = cardBox.x - pad;
    const right = cardBox.x + cardBox.w + pad;
    const top = cardBox.y - pad;
    const bottom = cardBox.y + cardBox.h + pad;
    return figureEntries.filter((entry) => {
      const box = entry && entry.bbox;
      if (!box || box.w <= 0 || box.h <= 0) return false;
      const cx = box.x + box.w / 2;
      const cy = box.y + box.h / 2;
      return cx >= left && cx <= right && cy >= top && cy <= bottom;
    });
  }

  function getAnchoredLiveQuestionFigures(cardBox) {
    if (!cardBox || cardBox.w <= 0 || cardBox.h <= 0) return [];
    const entries = getLiveQuestionFigureElements()
      .map((el) => ({ el, bbox: safeElementBBox(el) }))
      .filter((item) => item.bbox);
    return collectAnchoredCardFigures(cardBox, entries).map((item) => item.el);
  }

  function hideCardResizeBar() {
    const wasOpen = Boolean(state.cardResizeBarOpen)
      || Boolean(els.cardResizeBar && !els.cardResizeBar.hidden)
      || Boolean(els.cardResizeHandle && els.cardResizeHandle.classList.contains('is-active'));
    state.cardResizeBarOpen = false;
    if (!wasOpen) return;
    if (els.cardResizeBar) els.cardResizeBar.hidden = true;
    if (els.cardResizeHandle) els.cardResizeHandle.classList.remove('is-active');
  }

  function openCardResizeBar() {
    if (state.inputMode !== 'mouse') return;
    state.cardResizeBarOpen = true;
    hideCardFigBar();
    hideCardResizeBar();
    clearCanvasImageOverlay();
    hideSnapPill();
    syncQuestionCardResizeOverlay();
  }

  function syncQuestionCardResizeOverlay() {
    if (!els.cardResizeHandle || !els.canvasStage) return;
    // 严格仅在监测到鼠标输入模式时展示题卡右下角缩放按钮，手写笔模式下彻底隐藏不干扰落笔
    const canShow = Boolean(
      state.inputMode === 'mouse'
      && !isCurrentBoardReadOnly()
      && state.activeTool !== 'select'
      && !state.cardResizeDrag?.active
      && !state.cardFigDrag?.active
      && !state.imageDrag?.active
      && !state.shapeDrag?.active
    );
    if (!canShow) {
      els.cardResizeHandle.hidden = true;
      if (els.cardResizeBar) els.cardResizeBar.hidden = true;
      return;
    }
    const cardEl = findLiveQuestionCardElement();
    const cardBox = cardEl ? safeElementBBox(cardEl) : null;
    const rect = cardBox ? canvasBoxToStageRect(cardBox) : null;
    if (!cardEl || !cardBox || !rect) {
      els.cardResizeHandle.hidden = true;
      hideCardResizeBar();
      return;
    }
    const stageW = els.canvasStage.clientWidth || 1000;
    const stageH = els.canvasStage.clientHeight || 700;
    const hx = rect.x + rect.w;
    const hy = rect.y + rect.h;
    const visible = hx >= 24 && hx <= stageW - 8 && hy >= 56 && hy <= stageH - 8 && rect.w >= 48 && rect.h >= 32;
    if (!visible) {
      els.cardResizeHandle.hidden = true;
      if (els.cardResizeBar) els.cardResizeBar.hidden = true;
      return;
    }
    els.cardResizeHandle.style.left = `${Math.round(hx)}px`;
    els.cardResizeHandle.style.top = `${Math.round(hy)}px`;
    els.cardResizeHandle.hidden = false;
    els.cardResizeHandle.classList.toggle('is-active', Boolean(state.cardResizeBarOpen));

    if (els.cardResizeBar) {
      if (!state.cardResizeBarOpen) {
        els.cardResizeBar.hidden = true;
      } else {
        const baseWidth = resolveQuestionCardBaseWidth(cardEl, cardBox);
        const pct = Math.max(20, Math.round((cardBox.w / Math.max(1, baseWidth)) * 100));
        if (els.cardResizeScaleLabel) els.cardResizeScaleLabel.textContent = `${pct}%`;
        els.cardResizeBar.querySelectorAll('button[data-card-resize-preset]').forEach((btn) => {
          const presetPct = Math.round((Number(btn.dataset.cardResizePreset) || 1) * 100);
          btn.classList.toggle('is-active', Math.abs(pct - presetPct) <= 3);
        });
        const barHalfW = 136;
        const left = Math.max(barHalfW + 8, Math.min(stageW - barHalfW - 8, hx - 36));
        const preferBelow = hy + 18;
        const showBelow = preferBelow + 38 <= stageH || hy - 18 < 92;
        const top = showBelow ? Math.min(stageH - 42, preferBelow) : (hy - 18);
        els.cardResizeBar.style.left = `${Math.round(left)}px`;
        els.cardResizeBar.style.top = `${Math.round(top)}px`;
        els.cardResizeBar.classList.toggle('is-below', showBelow);
        els.cardResizeBar.hidden = false;
      }
    }
  }

  function applyQuestionCardScaleTransform(cardEl, factor, { toast = true, linkedFiguresOverride = null } = {}) {
    const editor = state.editor;
    const jd = window.jsdraw;
    if (!cardEl || !editor?.image || !jd?.Mat33 || !jd?.Vec2) return false;
    const allElems = editor.image.getAllElements?.() || [];
    if (!allElems.includes(cardEl)) return false;
    const origBox = safeElementBBox(cardEl);
    if (!origBox || origBox.w <= 0 || origBox.h <= 0) return false;
    const baseWidth = resolveQuestionCardBaseWidth(cardEl, origBox);
    const effMinW = Math.max(CARD_WIDTH_MIN, baseWidth * CARD_SCALE_MIN);
    const effMaxW = Math.min(CARD_WIDTH_MAX, baseWidth * CARD_SCALE_MAX);
    const minFactor = Math.max(0.15, effMinW / Math.max(1, origBox.w));
    const maxFactor = Math.max(minFactor, effMaxW / Math.max(1, origBox.w));
    const clampedFactor = Math.max(minFactor, Math.min(maxFactor, Number(factor) || 1));
    if (Math.abs(clampedFactor - 1) < 0.004) {
      if (toast && Math.abs((Number(factor) || 1) - 1) >= 0.01) {
        showToast(Number(factor) > 1 ? '题目已放大到上限' : '题目已缩小到下限', 'info', 1400);
      }
      return false;
    }

    const anchor = jd.Vec2.of(origBox.x, origBox.y);
    const mat = jd.Mat33.scaling2D(clampedFactor, anchor);
    const linkedFigs = Array.isArray(linkedFiguresOverride)
      ? linkedFiguresOverride.filter((el) => el && el !== cardEl && allElems.includes(el))
      : getAnchoredLiveQuestionFigures(origBox);
    const targets = [cardEl, ...linkedFigs];
    const cmds = targets.map((el) => {
      const origZ = typeof el.getZIndex === 'function' ? el.getZIndex() : 0;
      return typeof el.setZIndexAndTransformBy === 'function'
        ? el.setZIndexAndTransformBy(mat, origZ, origZ)
        : el.transformBy(mat);
    });
    const combined = cmds.length > 1 ? jd.uniteCommands(cmds) : cmds[0];
    state.suppressStrokeTelemetry = true;
    try {
      editor.dispatch(combined);
    } finally {
      state.suppressStrokeTelemetry = false;
    }
    repositionSpatialPins();
    repositionVisualCues();
    syncPhotoOverlays();
    scheduleAutoSave();
    if (toast) {
      const nextBox = safeElementBBox(cardEl);
      const nextPct = nextBox ? Math.round((nextBox.w / Math.max(1, baseWidth)) * 100) : Math.round(clampedFactor * 100);
      showToast(`题目大小已调整为 ${nextPct}%（Ctrl+Z 可还原）`, 'info', 1600);
    }
    return true;
  }

  function scaleQuestionCardToRatio(targetRatio, { toast = true } = {}) {
    const cardEl = findLiveQuestionCardElement();
    const cardBox = cardEl ? safeElementBBox(cardEl) : null;
    if (!cardEl || !cardBox || cardBox.w <= 0) return false;
    const baseWidth = resolveQuestionCardBaseWidth(cardEl, cardBox);
    const desiredW = Math.max(CARD_WIDTH_MIN, Math.min(CARD_WIDTH_MAX, baseWidth * (Number(targetRatio) || 1)));
    const factor = desiredW / cardBox.w;
    if (Math.abs(factor - 1) < 0.01) {
      if (toast) showToast(`当前题目已是 ${Math.round((Number(targetRatio) || 1) * 100)}%`, 'info', 1400);
      return true;
    }
    return applyQuestionCardScaleTransform(cardEl, factor, { toast });
  }

  function hideCardFigBar() {
    const wasOpen = Boolean(state.cardFigBarOpen)
      || Boolean(els.cardFigBar && !els.cardFigBar.hidden)
      || Boolean(els.cardFigHandle && els.cardFigHandle.classList.contains('is-active'));
    state.cardFigBarOpen = false;
    if (!wasOpen) return;
    if (els.cardFigBar) els.cardFigBar.hidden = true;
    if (els.cardFigHandle) els.cardFigHandle.classList.remove('is-active');
  }

  function openCardFigBar(figureIdx = 0) {
    state.cardFigBarOpen = true;
    state.cardFigBarFigureIdx = Math.max(0, Number(figureIdx) || 0);
    clearCanvasImageOverlay();
    hideSnapPill();
    syncCardFigureOverlay();
  }

  function syncCardFigureOverlay() {
    if (!els.cardFigHandle || !els.canvasStage) return;
    if (
      state.activeTool === 'select' ||
      state.cardFigDrag?.active ||
      state.cardResizeDrag?.active ||
      state.imageDrag?.active ||
      state.shapeDrag?.active ||
      getLiveQuestionFigureElements().length > 0
    ) {
      els.cardFigHandle.hidden = true;
      if (els.cardFigBar) els.cardFigBar.hidden = true;
      return;
    }
    const metrics = getCardFigureScreenMetrics();
    if (!metrics) {
      els.cardFigHandle.hidden = true;
      hideCardFigBar();
      return;
    }
    const stageW = els.canvasStage.clientWidth || 1000;
    const stageH = els.canvasStage.clientHeight || 700;
    const r = metrics.figScreen;
    const hx = r.x + r.w;
    const hy = r.y + r.h;
    const visible = hx >= 20 && hx <= stageW - 10 && hy >= 58 && hy <= stageH - 12 && r.w >= 28 && r.h >= 24;
    if (!visible) {
      els.cardFigHandle.hidden = true;
      if (els.cardFigBar) els.cardFigBar.hidden = true;
      return;
    }
    let figHandleX = Math.round(hx);
    const figHandleY = Math.round(hy);
    // 若同时展示题卡右下角整体缩放按钮且两按钮重叠，则将配图微手柄轻微左移避让
    if (els.cardResizeHandle && !els.cardResizeHandle.hidden) {
      const crX = parseFloat(els.cardResizeHandle.style.left) || 0;
      const crY = parseFloat(els.cardResizeHandle.style.top) || 0;
      if (Math.hypot(figHandleX - crX, figHandleY - crY) < 30) {
        figHandleX = Math.max(22, figHandleX - 30);
      }
    }
    els.cardFigHandle.style.left = `${figHandleX}px`;
    els.cardFigHandle.style.top = `${figHandleY}px`;
    els.cardFigHandle.hidden = false;
    els.cardFigHandle.classList.toggle('is-active', Boolean(state.cardFigBarOpen));

    if (els.cardFigBar) {
      if (!state.cardFigBarOpen) {
        els.cardFigBar.hidden = true;
      } else {
        if (els.cardFigSizeLabel) els.cardFigSizeLabel.textContent = `${metrics.figureWidth}px`;
        if (els.cardFigPresetBtn) {
          const isBig = metrics.isImageOnly ? metrics.figureWidth >= 620 : metrics.figureWidth >= 420;
          els.cardFigPresetBtn.textContent = isBig ? '紧凑' : '大图';
          els.cardFigPresetBtn.classList.toggle('is-active', isBig);
        }
        const barHalfW = 148;
        const left = Math.max(barHalfW, Math.min(stageW - barHalfW, r.x + r.w / 2));
        const preferBelow = r.y + r.h + 14;
        const showBelow = preferBelow + 38 <= stageH || r.y - 10 < 92;
        const top = showBelow ? Math.min(stageH - 42, preferBelow) : (r.y - 10);
        els.cardFigBar.style.left = `${Math.round(left)}px`;
        els.cardFigBar.style.top = `${Math.round(top)}px`;
        els.cardFigBar.classList.toggle('is-below', showBelow);
        els.cardFigBar.hidden = false;
      }
    }
  }

  function syncPopoverFigureSizeUI() {
    if (!els.popoverFigSizeRow || !els.popoverFigSizeSeg) return;
    const q = state.board && state.board.question;
    const hasMedia = Boolean(q && extractVisibleQuestionMedia(q).length > 0);
    els.popoverFigSizeRow.hidden = !hasMedia;
    if (!hasMedia) return;
    const curW = state.activeCardLayout?.figureWidth || state.cardFigureWidth || CARD_FIGURE_WIDTH_DEFAULT;
    let bestBtn = null;
    let bestDiff = Infinity;
    els.popoverFigSizeSeg.querySelectorAll('button[data-card-fig-preset]').forEach((btn) => {
      const v = Number(btn.dataset.cardFigPreset) || 280;
      const diff = Math.abs(v - curW);
      if (diff < bestDiff) {
        bestDiff = diff;
        bestBtn = btn;
      }
      btn.classList.remove('is-active');
    });
    if (bestBtn) bestBtn.classList.add('is-active');
  }

  function clearCanvasImageOverlay() {
    state.activeImageOverlay = null;
    if (els.imageFrame) {
      els.imageFrame.hidden = true;
      els.imageFrame.classList.remove('is-subtle', 'is-armed-move');
    }
    if (els.imagePill) els.imagePill.hidden = true;
    if (!getActiveMovableShapeEntry()) setShapeMoveHover(false);
  }

  function selectCanvasImage(el, { showPill = true, subtle = false, armedMove = false } = {}) {
    if (!el || !isCanvasImageComponent(el) || isActualQuestionCardElement(el)) {
      clearCanvasImageOverlay();
      return;
    }
    state.activeImageOverlay = {
      element: el,
      showPill: Boolean(showPill),
      subtle: Boolean(subtle),
      armedMove: Boolean(armedMove),
    };
    if (showPill) {
      hideCardFigBar();
      hideSnapPill();
    }
    syncCanvasImageOverlay();
  }

  function syncCanvasImageOverlay() {
    if (!els.imageFrame || !els.imagePill || !els.canvasStage) return;
    const overlay = state.activeImageOverlay;
    if (
      !overlay?.element ||
      state.activeTool === 'select' ||
      state.imageDrag?.active ||
      state.cardFigDrag?.active ||
      state.cardResizeDrag?.active ||
      state.shapeDrag?.active
    ) {
      els.imageFrame.hidden = true;
      els.imagePill.hidden = true;
      return;
    }
    const elems = state.editor?.image?.getAllElements?.() || [];
    if (!elems.includes(overlay.element)) {
      clearCanvasImageOverlay();
      return;
    }
    const box = safeElementBBox(overlay.element);
    const rect = box ? canvasBoxToStageRect(box) : null;
    if (!rect || rect.w < 12 || rect.h < 12) {
      els.imageFrame.hidden = true;
      els.imagePill.hidden = true;
      return;
    }
    els.imageFrame.style.left = `${Math.round(rect.x)}px`;
    els.imageFrame.style.top = `${Math.round(rect.y)}px`;
    els.imageFrame.style.width = `${Math.round(rect.w)}px`;
    els.imageFrame.style.height = `${Math.round(rect.h)}px`;
    els.imageFrame.classList.toggle('is-subtle', Boolean(overlay.subtle && !overlay.showPill));
    els.imageFrame.classList.toggle('is-armed-move', Boolean(overlay.armedMove));
    els.imageFrame.hidden = false;

    if (!overlay.showPill) {
      els.imagePill.hidden = true;
      return;
    }
    const stageW = els.canvasStage.clientWidth || 1000;
    const stageH = els.canvasStage.clientHeight || 700;
    if (els.imageSizeLabel) {
      const figMeta = typeof overlay.element.getAltText === 'function'
        ? parseQuestionFigureLabel(overlay.element.getAltText())
        : { isFigure: false };
      if (figMeta.isFigure && window.QBCard) {
        const wMm = window.QBCard.pxToMm(box.w);
        const slotTag = figMeta.slot === 'stem' ? '题干图' : `选项${figMeta.slot}`;
        els.imageSizeLabel.textContent = `${slotTag} ${wMm}mm`;
      } else {
        els.imageSizeLabel.textContent = `${Math.round(box.w)}px`;
      }
    }
    const moveBtn = els.imagePill.querySelector('button[data-img-action="move"]');
    if (moveBtn) moveBtn.classList.toggle('is-active', Boolean(overlay.armedMove));
    const barHalfW = 136;
    const left = Math.max(barHalfW, Math.min(stageW - barHalfW, rect.x + rect.w / 2));
    const preferAbove = rect.y - 12;
    const showBelow = preferAbove < 92;
    const top = showBelow ? Math.min(stageH - 42, rect.y + rect.h + 12) : preferAbove;
    els.imagePill.style.left = `${Math.round(left)}px`;
    els.imagePill.style.top = `${Math.round(top)}px`;
    els.imagePill.classList.toggle('is-below', showBelow);
    els.imagePill.hidden = false;
  }

  function syncBlankQuestionStartCue() {
    if (!els.startWriteCue || !els.canvasStage) return;
    const canShow = Boolean(
      !isCurrentBoardReadOnly()
      && state.activeTool !== 'select'
      && state.activeTool !== 'geo'
      && !state.isStrokeActive
      && !state.cardResizeDrag?.active
      && !state.cardFigDrag?.active
      && !state.imageDrag?.active
      && !state.shapeDrag?.active
    );
    if (!canShow) {
      els.startWriteCue.hidden = true;
      return;
    }
    const cardEl = findLiveQuestionCardElement();
    if (!cardEl || collectActiveStrokeElements().length > 0) {
      els.startWriteCue.hidden = true;
      return;
    }
    const cardBox = safeElementBBox(cardEl);
    const rect = cardBox ? canvasBoxToStageRect(cardBox) : null;
    const pos = rect
      ? computeBlankBoardStartCuePos(rect, {
          width: els.canvasStage.clientWidth || 1000,
          height: els.canvasStage.clientHeight || 700,
        })
      : null;
    if (!pos) {
      els.startWriteCue.hidden = true;
      return;
    }
    els.startWriteCue.style.left = `${pos.x}px`;
    els.startWriteCue.style.top = `${pos.y}px`;
    els.startWriteCue.hidden = false;
  }

  function syncPhotoOverlays() {
    syncQuestionCardResizeOverlay();
    syncCardFigureOverlay();
    syncCanvasImageOverlay();
    syncBlankQuestionStartCue();
  }

  function syncQuestionCardReference() {
    const editor = state.editor;
    if (!editor?.image || typeof editor.image.getAllElements !== 'function') return;
    const elems = editor.image.getAllElements();
    if (state.questionCardElement && elems.includes(state.questionCardElement)) return;
    state.questionCardElement = null;
    const found = findLiveQuestionCardElement(elems);
    if (found) {
      state.questionCardRegionsQuestionId = '';
      void ensureQuestionCardRegions({ force: true });
    } else {
      state.questionCardRegions = [];
      state.questionCardRegionsQuestionId = '';
      state.activeCardLayout = null;
      syncPhotoOverlays();
    }
  }

  function detachCardFigureToCanvas(figureIdx = 0) {
    const liveIndep = getLiveQuestionFigureElements();
    if (liveIndep.length > 0) {
      const targetEl = liveIndep[Math.min(Math.max(0, Number(figureIdx) || 0), liveIndep.length - 1)];
      hideCardFigBar();
      if (targetEl && typeof selectCanvasImage === 'function') {
        selectCanvasImage(targetEl, { showPill: true, subtle: false, armedMove: false });
        showToast('配图已可自由拖四角缩小/放大，右键可拖动位置', 'info', 2000);
      }
      return;
    }
    const q = state.board && state.board.question;
    if (!q) return;
    const media = extractVisibleQuestionMedia(q);
    if (!media.length) return;
    const target = media[Math.min(Math.max(0, Number(figureIdx) || 0), media.length - 1)];
    if (!target || !target.url) return;
    const stageW = els.canvasStage ? (els.canvasStage.clientWidth || 1000) : 1000;
    hideCardFigBar();
    void insertImageUrlOntoCanvas(target.url, target.label || '题目配图', {
      belowCard: true,
      targetScreenWidth: Math.min(540, Math.max(380, Math.round(stageW * 0.5))),
    });
  }

  function scaleCanvasImageElement(el, factor) {
    const editor = state.editor;
    const jd = window.jsdraw;
    if (!el || !editor || !jd?.Mat33 || !jd?.Vec2) return false;
    const elems = editor.image?.getAllElements?.() || [];
    if (!elems.includes(el)) return false;
    const box = safeElementBBox(el);
    if (!box || box.w <= 0 || box.h <= 0) return false;
    const nextW = box.w * factor;
    const nextH = box.h * factor;
    if (Math.min(nextW, nextH) < 36 || Math.max(nextW, nextH) > 3600) {
      showToast(factor > 1 ? '图片已放大到上限' : '图片已缩小到下限', 'info', 1400);
      return false;
    }
    const center = jd.Vec2.of(box.x + box.w / 2, box.y + box.h / 2);
    const mat = jd.Mat33.scaling2D(factor, center);
    const origZ = typeof el.getZIndex === 'function' ? el.getZIndex() : 0;
    const cmd = typeof el.setZIndexAndTransformBy === 'function'
      ? el.setZIndexAndTransformBy(mat, origZ, origZ)
      : el.transformBy(mat);
    state.suppressStrokeTelemetry = true;
    try {
      editor.dispatch(cmd);
    } finally {
      state.suppressStrokeTelemetry = false;
    }
    const figMeta = typeof el.getAltText === 'function' ? parseQuestionFigureLabel(el.getAltText()) : { isFigure: false };
    if (figMeta.isFigure && window.QBCard) {
      const updatedBox = safeElementBBox(el);
      if (updatedBox && updatedBox.w > 0) {
        persistQuestionFigureWidthMm(el, figMeta, window.QBCard.pxToMm(updatedBox.w));
      }
    }
    syncCanvasImageOverlay();
    return true;
  }

  function resetCanvasImageSize(el) {
    const box = safeElementBBox(el);
    if (!box || box.w <= 0) return false;
    const stageW = els.canvasStage ? (els.canvasStage.clientWidth || 1000) : 1000;
    const vpScale = state.editor?.viewport?.getScaleFactor ? Math.max(0.25, state.editor.viewport.getScaleFactor()) : 1;
    const natW = Number(el?.image?.image?.width || 440);
    const targetScreenW = Math.min(520, Math.max(360, Math.min(natW, stageW * 0.48)));
    const targetCanvasW = targetScreenW / vpScale;
    const factor = targetCanvasW / box.w;
    if (Math.abs(factor - 1) < 0.02) return true;
    return scaleCanvasImageElement(el, factor);
  }

  function resetImageDragState() {
    state.imageDrag = {
      active: false,
      kind: null,
      mode: null,
      handle: null,
      element: null,
      pointerId: null,
      startClientX: 0,
      startClientY: 0,
      startCanvas: null,
      origBBox: null,
      anchorCanvas: null,
      cornerCanvas: null,
      currentMat: null,
      scaleFactor: 1,
      dxCanvas: 0,
      dyCanvas: 0,
      moved: false,
      detached: false,
      wasFromPill: false,
      wasFromArmedMove: false,
    };
  }

  function restoreDetachedImageDrag(drag) {
    const editor = state.editor;
    if (!drag || !drag.detached || !drag.element || !editor?.image) return;
    drag.detached = false;
    const el = drag.element;
    const alreadyIn = typeof editor.image.findParent === 'function'
      ? Boolean(editor.image.findParent(el))
      : (editor.image.getAllElements?.() || []).includes(el);
    if (!alreadyIn && typeof editor.image.addComponentDirectly === 'function') {
      editor.image.addComponentDirectly(el);
    }
  }

  function renderImageDragWetInk(drag) {
    const editor = state.editor;
    if (!drag?.element || !drag.currentMat || !editor?.display?.getWetInkRenderer || !editor?.viewport) return;
    const wet = editor.display.getWetInkRenderer();
    if (!wet) return;
    wet.clear();
    wet.pushTransform(drag.currentMat);
    try {
      const vis = editor.viewport.visibleRect;
      const clip = vis && typeof vis.transformedBoundingBox === 'function'
        ? vis.transformedBoundingBox(drag.currentMat.inverse())
        : vis;
      drag.element.render(wet, clip);
    } finally {
      wet.popTransform();
    }
  }

  function hidePhotoResizePreview() {
    if (els.photoResizePreview) els.photoResizePreview.hidden = true;
  }

  function showPhotoResizePreview(stageRect, badgeText) {
    if (!els.photoResizePreview || !stageRect) return;
    els.photoResizePreview.style.left = `${Math.round(stageRect.x)}px`;
    els.photoResizePreview.style.top = `${Math.round(stageRect.y)}px`;
    els.photoResizePreview.style.width = `${Math.max(16, Math.round(stageRect.w))}px`;
    els.photoResizePreview.style.height = `${Math.max(16, Math.round(stageRect.h))}px`;
    if (els.photoResizeBadge) els.photoResizeBadge.textContent = String(badgeText || '');
    els.photoResizePreview.hidden = false;
  }

  function cancelImageDrag() {
    const drag = state.imageDrag;
    if (!drag || !drag.active) return;
    const editor = state.editor;
    const hadDetached = drag.detached;
    restoreDetachedImageDrag(drag);
    resetImageDragState();
    editor?.clearWetInk?.();
    if (hadDetached) editor?.queueRerender?.();
    hidePhotoResizePreview();
    if (els.canvasStage) els.canvasStage.classList.remove('is-dragging-shape');
    syncPhotoOverlays();
  }

  function cancelCardFigDrag() {
    if (!state.cardFigDrag?.active) return;
    state.cardFigDrag.active = false;
    state.cardFigDrag.pointerId = null;
    state.cardFigDrag.moved = false;
    hidePhotoResizePreview();
    syncCardFigureOverlay();
  }

  function resetCardResizeDragState() {
    state.cardResizeDrag = {
      active: false,
      pointerId: null,
      cardEl: null,
      linkedFigures: [],
      startClientX: 0,
      startClientY: 0,
      origCardBox: null,
      baseWidth: 0,
      currentMat: null,
      scaleFactor: 1,
      moved: false,
      detached: false,
    };
  }

  function restoreDetachedCardResizeDrag(drag) {
    const editor = state.editor;
    if (!drag || !drag.detached || !editor?.image) return;
    drag.detached = false;
    const targets = [drag.cardEl, ...(Array.isArray(drag.linkedFigures) ? drag.linkedFigures : [])].filter(Boolean);
    targets.forEach((el) => {
      const alreadyIn = typeof editor.image.findParent === 'function'
        ? Boolean(editor.image.findParent(el))
        : (editor.image.getAllElements?.() || []).includes(el);
      if (!alreadyIn && typeof editor.image.addComponentDirectly === 'function') {
        editor.image.addComponentDirectly(el);
      }
    });
  }

  function renderCardResizeWetInk(drag) {
    const editor = state.editor;
    if (!drag?.cardEl || !drag.currentMat || !editor?.display?.getWetInkRenderer || !editor?.viewport) return;
    const wet = editor.display.getWetInkRenderer();
    if (!wet) return;
    wet.clear();
    wet.pushTransform(drag.currentMat);
    try {
      const vis = editor.viewport.visibleRect;
      const clip = vis && typeof vis.transformedBoundingBox === 'function'
        ? vis.transformedBoundingBox(drag.currentMat.inverse())
        : vis;
      drag.cardEl.render(wet, clip);
      (drag.linkedFigures || []).forEach((figEl) => {
        if (figEl && typeof figEl.render === 'function') {
          figEl.render(wet, clip);
        }
      });
    } finally {
      wet.popTransform();
    }
  }

  function cancelCardResizeDrag() {
    const drag = state.cardResizeDrag;
    if (!drag || !drag.active) return;
    const editor = state.editor;
    const hadDetached = drag.detached;
    restoreDetachedCardResizeDrag(drag);
    resetCardResizeDragState();
    editor?.clearWetInk?.();
    if (hadDetached) editor?.queueRerender?.();
    hidePhotoResizePreview();
    syncPhotoOverlays();
  }

  function beginCardResizeDrag(evt, cardEl) {
    const editor = state.editor;
    const jd = window.jsdraw;
    if (!evt || !cardEl || !editor?.viewport || !jd?.Vec2 || !jd?.Mat33) return false;
    if (evt.pointerType === 'pen' || state.inputMode === 'pen') return false;
    cancelPhotoManipulations();
    const origCardBox = safeElementBBox(cardEl);
    if (!origCardBox || origCardBox.w <= 0 || origCardBox.h <= 0) return false;
    state.cardResizeDrag = {
      active: true,
      pointerId: evt.pointerId,
      cardEl,
      linkedFigures: getAnchoredLiveQuestionFigures(origCardBox),
      startClientX: evt.clientX,
      startClientY: evt.clientY,
      origCardBox,
      baseWidth: resolveQuestionCardBaseWidth(cardEl, origCardBox),
      currentMat: jd.Mat33.identity,
      scaleFactor: 1,
      moved: false,
      detached: false,
    };
    return true;
  }

  function updateCardResizeDrag(evt) {
    const drag = state.cardResizeDrag;
    const editor = state.editor;
    const jd = window.jsdraw;
    if (!drag?.active || !evt || evt.pointerId !== drag.pointerId || !editor?.viewport || !jd?.Vec2 || !jd?.Mat33) {
      return false;
    }
    const moveDistPx = Math.hypot(evt.clientX - drag.startClientX, evt.clientY - drag.startClientY);
    if (!drag.moved) {
      if (moveDistPx < 4) return true;
      drag.moved = true;
      hideCardResizeBar();
      hideCardFigBar();
      clearCanvasImageOverlay();
      hideSnapPill();
      if (els.cardResizeHandle) els.cardResizeHandle.hidden = true;
      if (els.cardFigHandle) els.cardFigHandle.hidden = true;
      if (typeof editor.image?.removeElementDirectly === 'function' && drag.cardEl) {
        editor.image.removeElementDirectly(drag.cardEl);
        (drag.linkedFigures || []).forEach((figEl) => {
          if (figEl) editor.image.removeElementDirectly(figEl);
        });
        drag.detached = true;
        editor.queueRerender?.().then(() => {
          if (state.cardResizeDrag === drag && drag.active && drag.moved) {
            renderCardResizeWetInk(drag);
          }
        });
      }
    }

    const screenPt = getCanvasHitPointFromClient(evt.clientX, evt.clientY);
    if (!screenPt) return true;
    const curCanvas = editor.viewport.screenToCanvas(jd.Vec2.of(screenPt.x, screenPt.y));
    const spec = computeQuestionCardResizeSpec(
      drag.origCardBox,
      { x: curCanvas.x, y: curCanvas.y },
      { baseWidth: drag.baseWidth },
    );
    if (!spec) return true;
    drag.scaleFactor = spec.factor;
    drag.currentMat = jd.Mat33.scaling2D(spec.factor, jd.Vec2.of(spec.anchor.x, spec.anchor.y));
    renderCardResizeWetInk(drag);
    const previewRect = canvasBoxToStageRect(spec.nextBox);
    if (previewRect) {
      const pct = Math.max(20, Math.round(spec.scaleRatio * 100));
      showPhotoResizePreview(
        previewRect,
        `${pct}% · ${Math.round(spec.nextBox.w)} × ${Math.round(spec.nextBox.h)}`,
      );
    }
    return true;
  }

  function finishCardResizeDrag(evt) {
    const drag = state.cardResizeDrag;
    const editor = state.editor;
    if (!drag?.active || (evt && evt.pointerId !== drag.pointerId)) return false;
    const { cardEl, linkedFigures, moved, scaleFactor } = drag;
    restoreDetachedCardResizeDrag(drag);
    resetCardResizeDragState();
    editor?.clearWetInk?.();
    hidePhotoResizePreview();
    state.suppressPhotoOutsideClickUntil = Date.now() + 280;

    if (moved && cardEl) {
      if (Math.abs(scaleFactor - 1) > 0.004) {
        applyQuestionCardScaleTransform(cardEl, scaleFactor, {
          toast: true,
          linkedFiguresOverride: linkedFigures,
        });
      } else {
        editor?.queueRerender?.();
        syncPhotoOverlays();
      }
      return true;
    }

    if (state.cardResizeBarOpen) {
      hideCardResizeBar();
    } else {
      openCardResizeBar();
    }
    return true;
  }

  function cancelPhotoManipulations() {
    cancelCardResizeDrag();
    cancelCardFigDrag();
    cancelImageDrag();
  }

  function beginImageMoveDrag(evt, el, { mode = 'right', fromPill = false, fromArmedMove = false } = {}) {
    const editor = state.editor;
    const jd = window.jsdraw;
    if (!evt || !el || !editor?.viewport || !jd?.Vec2 || !jd?.Mat33) return false;
    cancelPhotoManipulations();
    const screenPt = getCanvasHitPointFromClient(evt.clientX, evt.clientY);
    const origBBox = safeElementBBox(el);
    if (!screenPt || !origBBox) return false;
    const startCanvas = editor.viewport.screenToCanvas(jd.Vec2.of(screenPt.x, screenPt.y));
    state.imageDrag = {
      active: true,
      kind: 'move',
      mode,
      handle: null,
      element: el,
      pointerId: evt.pointerId,
      startClientX: evt.clientX,
      startClientY: evt.clientY,
      startCanvas: { x: startCanvas.x, y: startCanvas.y },
      origBBox,
      anchorCanvas: null,
      cornerCanvas: null,
      currentMat: jd.Mat33.identity,
      scaleFactor: 1,
      dxCanvas: 0,
      dyCanvas: 0,
      moved: false,
      detached: false,
      wasFromPill: Boolean(fromPill),
      wasFromArmedMove: Boolean(fromArmedMove),
    };
    return true;
  }

  function beginImageResizeDrag(evt, el, handle) {
    const editor = state.editor;
    const jd = window.jsdraw;
    if (!evt || !el || !editor?.viewport || !jd?.Vec2 || !jd?.Mat33) return false;
    cancelPhotoManipulations();
    const origBBox = safeElementBBox(el);
    if (!origBBox || origBBox.w <= 0 || origBBox.h <= 0) return false;
    state.imageDrag = {
      active: true,
      kind: 'resize',
      mode: 'handle',
      handle: String(handle || 'se'),
      element: el,
      pointerId: evt.pointerId,
      startClientX: evt.clientX,
      startClientY: evt.clientY,
      startCanvas: null,
      origBBox,
      anchorCanvas: null,
      cornerCanvas: null,
      currentMat: jd.Mat33.identity,
      scaleFactor: 1,
      dxCanvas: 0,
      dyCanvas: 0,
      moved: false,
      detached: false,
      wasFromPill: false,
      wasFromArmedMove: false,
    };
    return true;
  }

  function updateImageDrag(evt) {
    const drag = state.imageDrag;
    const editor = state.editor;
    const jd = window.jsdraw;
    if (!drag?.active || !evt || evt.pointerId !== drag.pointerId || !editor?.viewport || !jd?.Vec2 || !jd?.Mat33) {
      return false;
    }
    const moveDistPx = Math.hypot(evt.clientX - drag.startClientX, evt.clientY - drag.startClientY);
    const thresholdPx = drag.mode === 'right' ? 5 : 2;
    if (!drag.moved) {
      if (moveDistPx < thresholdPx) return true;
      drag.moved = true;
      if (drag.mode === 'right') {
        state.suppressContextMenuUntil = Date.now() + 700;
      }
      if (els.imageFrame) els.imageFrame.hidden = true;
      if (els.imagePill) els.imagePill.hidden = true;
      hideCardFigBar();
      hideSnapPill();
      if (els.canvasStage && drag.kind === 'move') els.canvasStage.classList.add('is-dragging-shape');
      if (typeof editor.image?.removeElementDirectly === 'function' && drag.element) {
        editor.image.removeElementDirectly(drag.element);
        drag.detached = true;
        editor.queueRerender?.().then(() => {
          if (state.imageDrag === drag && drag.active && drag.moved) {
            renderImageDragWetInk(drag);
          }
        });
      }
    }

    const screenPt = getCanvasHitPointFromClient(evt.clientX, evt.clientY);
    if (!screenPt) return true;
    const curCanvas = editor.viewport.screenToCanvas(jd.Vec2.of(screenPt.x, screenPt.y));

    if (drag.kind === 'move') {
      let dx = curCanvas.x - drag.startCanvas.x;
      let dy = curCanvas.y - drag.startCanvas.y;
      if (state.keyHold.shift) {
        if (Math.abs(dx) >= Math.abs(dy)) dy = 0;
        else dx = 0;
      }
      drag.dxCanvas = dx;
      drag.dyCanvas = dy;
      drag.currentMat = jd.Mat33.translation(jd.Vec2.of(dx, dy));
      if (drag.mode === 'right') state.suppressContextMenuUntil = Date.now() + 700;
      renderImageDragWetInk(drag);
      return true;
    }

    if (drag.kind === 'resize') {
      const spec = computeCornerResizeTransformSpec(drag.origBBox, drag.handle, { x: curCanvas.x, y: curCanvas.y });
      if (!spec) return true;
      drag.scaleFactor = spec.factor;
      drag.currentMat = jd.Mat33.scaling2D(spec.factor, jd.Vec2.of(spec.anchor.x, spec.anchor.y));
      renderImageDragWetInk(drag);
      const previewRect = canvasBoxToStageRect(spec.nextBox);
      if (previewRect) {
        const figMeta = typeof drag.element?.getAltText === 'function'
          ? parseQuestionFigureLabel(drag.element.getAltText())
          : { isFigure: false };
        const label = figMeta.isFigure && window.QBCard
          ? `${window.QBCard.pxToMm(spec.nextBox.w)}mm (${Math.round(spec.nextBox.w)} × ${Math.round(spec.nextBox.h)})`
          : `${Math.round(spec.nextBox.w)} × ${Math.round(spec.nextBox.h)}`;
        showPhotoResizePreview(previewRect, label);
      }
      return true;
    }
    return true;
  }

  function finishImageDrag(evt) {
    const drag = state.imageDrag;
    const editor = state.editor;
    if (!drag?.active || (evt && evt.pointerId !== drag.pointerId)) return false;
    const { element, kind, mode, moved, currentMat, dxCanvas, dyCanvas, scaleFactor, wasFromArmedMove } = drag;
    restoreDetachedImageDrag(drag);
    resetImageDragState();
    editor?.clearWetInk?.();
    hidePhotoResizePreview();
    if (els.canvasStage) els.canvasStage.classList.remove('is-dragging-shape');

    if (moved && element && currentMat) {
      state.suppressPhotoOutsideClickUntil = Date.now() + 280;
      if (mode === 'right') state.suppressContextMenuUntil = Date.now() + 700;
      const figMeta = typeof element.getAltText === 'function'
        ? parseQuestionFigureLabel(element.getAltText())
        : { isFigure: false };
      let finalMat = currentMat;
      if (kind === 'move' && figMeta.isFigure && drag.origBBox && window.jsdraw?.Mat33 && window.jsdraw?.Vec2) {
        const anchorPos = resolveQuestionFigureAnchorCanvasPos(figMeta);
        if (anchorPos) {
          const vpScale = editor?.viewport?.getScaleFactor ? editor.viewport.getScaleFactor() : 1;
          const snap = computeFigureAnchorSnap(
            { x: drag.origBBox.x + dxCanvas, y: drag.origBBox.y + dyCanvas },
            anchorPos,
            vpScale,
            FIGURE_ANCHOR_SNAP_PX,
          );
          if (snap.snapped) {
            finalMat = window.jsdraw.Mat33.translation(
              window.jsdraw.Vec2.of(snap.x - drag.origBBox.x, snap.y - drag.origBBox.y),
            );
          }
        }
      }
      const changed = kind === 'move' ? Math.hypot(dxCanvas, dyCanvas) > 1e-3 : Math.abs(scaleFactor - 1) > 1e-3;
      if (changed) {
        const origZ = typeof element.getZIndex === 'function' ? element.getZIndex() : 0;
        const cmd = typeof element.setZIndexAndTransformBy === 'function'
          ? element.setZIndexAndTransformBy(finalMat, origZ, origZ)
          : element.transformBy(finalMat);
        state.suppressStrokeTelemetry = true;
        try {
          editor.dispatch(cmd);
        } finally {
          state.suppressStrokeTelemetry = false;
        }
        if (kind === 'resize' && figMeta.isFigure && window.QBCard) {
          const nextBox = safeElementBBox(element);
          if (nextBox && nextBox.w > 0) {
            const wMm = persistQuestionFigureWidthMm(element, figMeta, window.QBCard.pxToMm(nextBox.w));
            if (wMm) showToast(`已调整为 ${wMm}mm（Ctrl+Z 可撤销）`, 'info', 1400);
          }
        }
      } else {
        editor?.queueRerender?.();
      }
      selectCanvasImage(element, { showPill: true, subtle: false, armedMove: false });
      return true;
    }

    if (kind === 'move' && mode === 'left' && wasFromArmedMove && element) {
      selectCanvasImage(element, { showPill: true, subtle: false, armedMove: true });
    } else if (element && state.activeImageOverlay?.element === element) {
      syncCanvasImageOverlay();
    }
    return true;
  }

  function setupPhotoResizeInteractions() {
    if (els.cardResizeHandle) {
      els.cardResizeHandle.addEventListener('pointerdown', (evt) => {
        if (evt.button !== 0 || evt.pointerType === 'pen' || state.inputMode === 'pen') return;
        const cardEl = findLiveQuestionCardElement();
        if (!cardEl) return;
        evt.preventDefault();
        evt.stopPropagation();
        if (beginCardResizeDrag(evt, cardEl)) {
          try { els.cardResizeHandle.setPointerCapture(evt.pointerId); } catch (_) {}
        }
      });
    }

    if (els.cardResizeBar) {
      els.cardResizeBar.addEventListener('pointerdown', (evt) => evt.stopPropagation());
      els.cardResizeBar.addEventListener('contextmenu', (evt) => evt.preventDefault());
      els.cardResizeBar.addEventListener('click', (evt) => {
        evt.stopPropagation();
        const presetBtn = evt.target.closest('button[data-card-resize-preset]');
        if (presetBtn) {
          const targetRatio = Number(presetBtn.dataset.cardResizePreset) || 1;
          scaleQuestionCardToRatio(targetRatio, { toast: true });
          return;
        }
        const btn = evt.target.closest('button[data-card-resize-action]');
        if (!btn) return;
        const action = btn.dataset.cardResizeAction;
        const cardEl = findLiveQuestionCardElement();
        if (!cardEl) {
          hideCardResizeBar();
          return;
        }
        if (action === 'shrink') {
          applyQuestionCardScaleTransform(cardEl, 1 / 1.15, { toast: true });
        } else if (action === 'grow') {
          applyQuestionCardScaleTransform(cardEl, 1.15, { toast: true });
        } else if (action === 'reset') {
          scaleQuestionCardToRatio(1, { toast: true });
        }
      });
    }

    if (els.cardFigHandle) {
      els.cardFigHandle.addEventListener('pointerdown', (evt) => {
        if (evt.button !== 0) return;
        evt.preventDefault();
        evt.stopPropagation();
        const metrics = getCardFigureScreenMetrics();
        if (!metrics) return;
        const vpScale = state.editor?.viewport?.getScaleFactor ? Math.max(0.25, state.editor.viewport.getScaleFactor()) : 1;
        const stageW = els.canvasStage ? (els.canvasStage.clientWidth || 1000) : 1000;
        const maxW = metrics.isImageOnly
          ? Math.max(CARD_IMAGE_ONLY_WIDTH_MIN, Math.min(CARD_IMAGE_ONLY_WIDTH_MAX, stageW - 92))
          : Math.max(CARD_FIGURE_WIDTH_MIN, Math.min(CARD_FIGURE_WIDTH_MAX, stageW - 108));
        const minW = metrics.isImageOnly ? CARD_IMAGE_ONLY_WIDTH_MIN : CARD_FIGURE_WIDTH_MIN;
        const aspect = metrics.figScreen.w / Math.max(1, metrics.figScreen.h);
        state.cardFigDrag = {
          active: true,
          pointerId: evt.pointerId,
          startClientX: evt.clientX,
          startClientY: evt.clientY,
          startFigW: metrics.figureWidth,
          targetFigW: metrics.figureWidth,
          startFigScreen: { ...metrics.figScreen },
          vpScale,
          aspect: Math.max(0.45, Math.min(3.2, aspect)),
          isImageOnly: metrics.isImageOnly,
          startLayoutMode: metrics.layoutMode,
          minW,
          maxW,
          moved: false,
        };
        try { els.cardFigHandle.setPointerCapture(evt.pointerId); } catch (_) {}
      });
    }

    if (els.cardFigBar) {
      els.cardFigBar.addEventListener('pointerdown', (evt) => evt.stopPropagation());
      els.cardFigBar.addEventListener('contextmenu', (evt) => evt.preventDefault());
      els.cardFigBar.addEventListener('click', (evt) => {
        evt.stopPropagation();
        const btn = evt.target.closest('button[data-card-fig-action]');
        if (!btn) return;
        const action = btn.dataset.cardFigAction;
        const metrics = getCardFigureScreenMetrics();
        const isImgOnly = Boolean(metrics?.isImageOnly);
        const curW = metrics?.figureWidth || (isImgOnly ? CARD_IMAGE_ONLY_WIDTH_DEFAULT : state.cardFigureWidth || CARD_FIGURE_WIDTH_DEFAULT);
        if (action === 'shrink') {
          const step = curW >= 440 ? 80 : 60;
          void resizeQuestionCardFigure(curW - step);
        } else if (action === 'grow') {
          const step = curW >= 360 ? 80 : 60;
          void resizeQuestionCardFigure(curW + step);
        } else if (action === 'reset') {
          void resizeQuestionCardFigure(isImgOnly ? CARD_IMAGE_ONLY_WIDTH_DEFAULT : CARD_FIGURE_WIDTH_DEFAULT);
        } else if (action === 'toggle-large') {
          if (isImgOnly) {
            void resizeQuestionCardFigure(curW >= 620 ? 440 : 720);
          } else {
            void resizeQuestionCardFigure(curW >= 420 ? CARD_FIGURE_WIDTH_DEFAULT : 480);
          }
        } else if (action === 'detach') {
          detachCardFigureToCanvas(state.cardFigBarFigureIdx);
        }
      });
    }

    if (els.popoverFigSizeSeg) {
      els.popoverFigSizeSeg.addEventListener('click', (evt) => {
        const btn = evt.target.closest('button[data-card-fig-preset]');
        if (!btn) return;
        const presetW = Number(btn.dataset.cardFigPreset) || CARD_FIGURE_WIDTH_DEFAULT;
        void resizeQuestionCardFigure(presetW);
      });
    }

    if (els.imageFrame) {
      els.imageFrame.addEventListener('pointerdown', (evt) => {
        const handleBtn = evt.target.closest('button[data-img-handle]');
        if (!handleBtn || evt.button !== 0) return;
        const targetEl = state.activeImageOverlay?.element;
        if (!targetEl) return;
        evt.preventDefault();
        evt.stopPropagation();
        beginImageResizeDrag(evt, targetEl, handleBtn.dataset.imgHandle);
      });
    }

    if (els.imagePill) {
      els.imagePill.addEventListener('pointerdown', (evt) => evt.stopPropagation());
      els.imagePill.addEventListener('contextmenu', (evt) => evt.preventDefault());
      els.imagePill.addEventListener('click', (evt) => {
        evt.stopPropagation();
        const btn = evt.target.closest('button[data-img-action]');
        if (!btn) return;
        const action = btn.dataset.imgAction;
        const targetEl = state.activeImageOverlay?.element;
        if (!targetEl || !state.editor || !window.jsdraw) {
          clearCanvasImageOverlay();
          return;
        }
        if (action === 'move') {
          const nextArmed = !state.activeImageOverlay?.armedMove;
          selectCanvasImage(targetEl, { showPill: true, subtle: false, armedMove: nextArmed });
          if (nextArmed) {
            showToast('按住图片拖动调整位置（也可直接右键拖动图片）', 'info', 2000);
          }
        } else if (action === 'shrink') {
          scaleCanvasImageElement(targetEl, 0.85);
        } else if (action === 'grow') {
          scaleCanvasImageElement(targetEl, 1.18);
        } else if (action === 'reset') {
          resetCanvasImageSize(targetEl);
        } else if (action === 'delete') {
          state.suppressStrokeTelemetry = true;
          try {
            state.editor.dispatch(new window.jsdraw.Erase([targetEl]));
          } finally {
            state.suppressStrokeTelemetry = false;
          }
          clearCanvasImageOverlay();
          showToast('已删除图片（Ctrl+Z 可恢复）', 'info', 1800);
        }
      });
    }
  }


  // ------------------------- 永久思考档案：异步增量记录 -------------------------

  const archiveRuntime = {
    client: null,
    panel: null,
    knownEls: new Map(),
    lastEls: null,
    loadedVersions: new WeakMap(),
    lastOpen: { boardId: '', at: 0 },
    initialized: false,
    nextCommandIsRedo: false,
  };

  function initArchiveRuntime() {
    if (archiveRuntime.initialized) return;
    archiveRuntime.initialized = true;
    // 局域网设备只保存白板，不启动仅限本机的思考档案客户端，也不向被拒绝的接口排队重试。
    if (document.documentElement?.dataset?.qbLan === '1') {
      document.getElementById('wbArchiveBtn')?.remove();
      return;
    }
    const api = window.WhiteboardArchive;
    if (!api || typeof api.createArchiveClient !== 'function') return;
    const client = api.createArchiveClient();
    archiveRuntime.client = client;
    try {
      client.bindLifecycle(window);
    } catch (_) {
      /* ignore lifecycle binding errors */
    }
    window.WhiteboardReplay?.mount({
      getBoard: () => state.board,
      freeze: () => serializeBoardSceneJson(state.editor),
      flush: () => client.retry(),
      renderMath: renderMathText,
      async branch(original, scene, svg, at) {
        if (state.board?.id !== original.id || state.saving) throw Error('请等当前白板保存完成再试');
        if (state.dirty && !(await saveCurrentBoard({ silent:true }))) throw Error('请先保存当前白板');
        if (state.board?.id !== original.id) throw Error('原页已切换，请重新打开回放');
        const created = await apiJson('/api/whiteboards', {
          method:'POST', body:JSON.stringify({
            publication_id:original.publication_id || null, ensure_latest:false,
            paper_style:original.paper_style, title:'重新探索 · '+new Date(at).toLocaleString('zh-CN'),
          }),
        });
        const id = created.board?.id;
        if (!created.created || !id || id===original.id) throw Error('没有确认新页，原页已保留');
        try {
          await writeBoard(id, {scene_json:scene, svg, stroke_count:0, mark_question_placed:true,
            archive_snapshot:'manual', archive_label:'重新探索的起点'});
        } catch (_) { throw Error('新页已创建，复制板书未成功。原页已保留。'); }
        client.record('page_created', {from_board:original.id, from_at:at}, {boardId:id});
        archiveRuntime.panel?.close();
        await loadBoardById(id);
        showToast('已在新草稿中继续，原页已保留','success');
      },
    });
    archiveRuntime.panel = api.mountArchivePanel({
      client,
      getBoardId: () => (state.board && state.board.id) || '',
      getBoardTitle: () => (state.board && state.board.title) || '',
      renderMathText: (el, text) => renderMathText(el, text),
      showToast: (message, kind) => showToast(message, kind || 'info'),
      onJumpBoard: (boardId) => {
        if (!boardId || boardId === ((state.board && state.board.id) || '')) return;
        void loadBoardById(boardId);
      },
      onSnapshotRequest: async () => {
        if (!state.board || !state.board.id) return false;
        const targetId = state.board.id;
        state.lastArchiveSnapshotResult = null;
        // 如果此刻正有一次自动保存在进行，先等它落盘，再带手动存档标记保存一次，避免读到上一版板书。
        for (let i = 0; i < 80 && state.saving; i += 1) {
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
        if (!state.board || state.board.id !== targetId) return false;
        const ok = await saveCurrentBoard({ silent: true, archiveSnapshot: 'manual', archiveLabel: '手动存档' });
        const result = state.lastArchiveSnapshotResult;
        if (!ok || state.board?.id !== targetId || !result) {
          showToast('尚未确认这次板书快照，请稍后重试', 'error');
          return false;
        }
        if (result.duplicate) {
          showToast('当前板书与上一张快照相同，未重复保存', 'info');
        } else if (!result.stored) {
          showToast('未保存快照，请检查板书和档案服务后重试', 'error');
          return false;
        } else {
          showToast('已记下此刻板书', 'success');
        }
        return true;
      },
    });
  }

  function archiveCollectEls() {
    try {
      return state.editor && state.editor.image && typeof state.editor.image.getAllElements === 'function'
        ? state.editor.image.getAllElements()
        : [];
    } catch (_) {
      return [];
    }
  }

  // Save immutable serialized element versions. Ordinary pen strokes only
  // serialize the new objects. In-place moves and restyles compare versions.
  function archiveVersion(el, loaded = null) {
    const value = loaded || el.serialize();
    if (!value) throw new Error('unknown component');
    const entry = typeof el.getId === 'function' ? state.snappedShapeMap?.get(el.getId()) : null;
    const shapeScreen = entry?.shapeScreen || entry?.shape || null;
    const version = { id: el.getId?.(), component: value,
      parametric: shapeScreen ? { shape: shapeScreen, strokeConfig: entry.strokeConfig || null } : undefined };
    return loaded && !shapeScreen ? version : JSON.stringify(version);
  }

  function archiveReadVersion(version) {
    return typeof version === 'string' ? JSON.parse(version) : version;
  }

  function archiveSyncKnownElements(reset = false) {
    const current = archiveCollectEls();
    const prev = archiveRuntime.knownEls;
    const next = new Map();
    const added = [], removed = [], changed = [];
    const inplace = !reset && current.length === prev.size && current.every(el => prev.has(el));
    try {
      const last = archiveRuntime.lastEls;
      if (!reset && Array.isArray(last) && prev.size === last.length && current.length > last.length) {
        let appendOnly = true;
        for (let i = 0; i < last.length; i += 1) {
          if (current[i] !== last[i]) {
            appendOnly = false;
            break;
          }
        }
        if (appendOnly) {
          const addedFast = [];
          const pendingVersions = [];
          for (let i = last.length; i < current.length; i += 1) {
            const el = current[i];
            const value = archiveVersion(el);
            pendingVersions.push([el, value]);
            addedFast.push(JSON.parse(value));
          }
          for (const [el, value] of pendingVersions) prev.set(el, value);
          archiveRuntime.lastEls = current;
          return { added: addedFast, removed: [], changed: [] };
        }
      }
      for (const el of current) {
        const old = prev.get(el);
        const value = reset ? archiveVersion(el, archiveRuntime.loadedVersions.get(el))
          : (!old || inplace ? archiveVersion(el) : old);
        next.set(el, value);
        if (reset) continue;
        if (!old) added.push(JSON.parse(value));
        else if (old !== value && (typeof old === 'string' || JSON.stringify(old) !== value)) {
          changed.push({ before: archiveReadVersion(old), after: archiveReadVersion(value) });
        }
      }
      if (!reset) {
        for (const [el, value] of prev) if (!next.has(el)) removed.push(archiveReadVersion(value));
      }
      if (reset) archiveRuntime.loadedVersions = new WeakMap();
      archiveRuntime.knownEls = next;
      archiveRuntime.lastEls = current;
      return { added, removed, changed };
    } catch (_) {
      if (reset) archiveRuntime.knownEls = new Map();
      archiveRuntime.lastEls = null;
      showToast('部分图形无法记录，请保留白板并手动存档', 'error');
      return null;
    }
  }

  function archiveRecordBoardChange(kind, extra = {}) {
    const client = archiveRuntime.client;
    if (!client || !state.board?.id) return;
    const delta = archiveSyncKnownElements(false);
    if (!delta) return;
    const { added, removed, changed } = delta;
    let eventKind = kind;
    if (kind === 'done') {
      eventKind = removed.length ? 'stroke_erase' : (added.length ? 'stroke_add' : 'board_change');
    }
    const payload = {
      added: added.length, removed: removed.length, changed: changed.length,
      stroke_count: archiveRuntime.knownEls.size, ...extra,
      added_elements: added, removed_elements: removed, changed_elements: changed,
    };
    const raw = JSON.stringify(payload);
    if (raw.length <= 240000) {
      client.record(eventKind, payload);
      return;
    }
    // Split very large images / bulk erases below the server byte limit.
    const group = window.crypto?.randomUUID?.() || Date.now() + '-' + Math.random();
    const parts = [];
    for (let i = 0; i < raw.length;) {
      let end = Math.min(raw.length, i + 120000);
      if (end < raw.length && /[\uD800-\uDBFF]/.test(raw[end - 1])) end--;
      parts.push(raw.slice(i, end));
      i = end;
    }
    parts.forEach((chunk, index) => client.record(index ? 'board_change' : eventKind, {
      group, index, count: parts.length, chunk,
      ...(index ? {} : { added: added.length, removed: removed.length }),
    }));
  }

  function archiveSetBoard(boardData, { fromCache = false } = {}) {
    const client = archiveRuntime.client;
    if (!client || !boardData || !boardData.id) return;
    const previousId = client.getBoardId();
    if (previousId && previousId !== boardData.id) {
      client.record('board_leave', { reason: 'switch' }, { boardId: previousId });
      state.archiveLastSnapshotAt = 0;
    }
    client.setBoard(boardData.id);
    archiveSyncKnownElements(true);
    const now = Date.now();
    if (archiveRuntime.lastOpen.boardId === boardData.id && now - archiveRuntime.lastOpen.at < 30000) {
      return;
    }
    archiveRuntime.lastOpen = { boardId: boardData.id, at: now };
    client.record('board_open', {
      title: String(boardData.title || '').slice(0, 120),
      from_cache: Boolean(fromCache),
      stroke_count: Number(boardData.stroke_count || 0),
      paper_style: String(boardData.paper_style || ''),
      has_question: Boolean(boardData.question),
    });
    window.setTimeout(() => {
      try {
        archiveRuntime.panel?.refreshIfOpen?.();
      } catch (_) {
        /* ignore panel refresh errors */
      }
    }, 180);
  }

  // ------------------------- 保存与载入 -------------------------

  // Keep the last PUT for each page ordered, without holding up another page.
  const boardWrites = new Map();
  const departures = new Map();
  let editRevision = 0;
  let activeSave = null;

  function writeBoard(id, body) {
    const prior = boardWrites.get(id);
    const write = (prior || Promise.resolve()).catch(() => {}).then(async () => {
      const result = await apiJson(`/api/whiteboards/${encodeURIComponent(id)}`, {
        method: 'PUT', body: JSON.stringify(body),
      });
      if (result?.board?.id !== id) throw new Error('未收到该页的保存确认');
      return result;
    }).finally(() => {
      if (boardWrites.get(id) === write) boardWrites.delete(id);
    });
    boardWrites.set(id, write);
    return write;
  }

  function scheduleAutoSave() {
    if (state.boardReadOnly || isCurrentBoardReadOnly()) return;
    editRevision++;
    state.dirty = true;
    clearTimeout(state.saveTimer);
    const run = () => {
      // 用户停笔超过 1.8s 后又起笔时，自动保存可能正好撞上这一笔的书写过程；
      // 把含 PNG 编码的保存推迟到抬笔之后，避免写字中途掉帧。
      if (state.isStrokeActive) {
        state.saveTimer = setTimeout(run, 300);
        return;
      }
      state.saveTimer = null;
      void saveCurrentBoard({ silent: true });
    };
    state.saveTimer = setTimeout(run, 1800);
  }

  function setSyncBarVisible(visible) {
    if (els.syncBar) els.syncBar.hidden = !visible;
  }

  function flushDirtyBoardInBackground() {
    if (!state.dirty || !state.board?.id || !state.editor) return;
    if (state.boardReadOnly || isCurrentBoardReadOnly()) {
      state.dirty = false;
      return;
    }
    const outgoingId = state.board.id;
    const sceneJson = serializeBoardSceneJson(state.editor);
    // The next page reuses and clears this editor. Capture its SVG now.
    const svg = exportSvgText();
    if (!svg) throw new Error('上一页导出失败，已保留当前画布');
    const tel = state.monitor
      ? (typeof state.monitor.telemetry === 'function' ? state.monitor.telemetry() : state.monitor.getTelemetry?.())
      : null;
    const strokeCount = tel && typeof tel.stroke_count === 'number'
      ? tel.stroke_count
      : (state.board.stroke_count || 0);
    const paperStyle = state.paperStyle;
    const strokeTimeline = serializeStrokeTimeline();
    const snapshotBoard = {
      ...state.board,
      paper_style: paperStyle,
      stroke_count: strokeCount,
      scene_json: sceneJson,
      updated_at: new Date().toISOString(),
    };
    snapshotBoard.svg = svg;
    const body = {
      svg, paper_style: paperStyle, stroke_count: strokeCount,
      stroke_timeline: strokeTimeline, archive_snapshot: 'leave',
    };
    if (sceneJson) body.scene_json = sceneJson;
    editRevision++;
    state.dirty = false;
    clearTimeout(state.saveTimer);
    wbPerf.recordBackgroundSave();
    departures.set(outgoingId, snapshotBoard);
    if (boardCache) void boardCache.put(snapshotBoard);
    // Large boards exceed the browser's keepalive quota. Page switches are
    // in-document, so use a normal PUT and track it through acknowledgement.
    void writeBoard(outgoingId, body).then((data) => {
      if (departures.get(outgoingId) !== snapshotBoard) return;
      departures.delete(outgoingId);
      if (boardCache) void boardCache.put({ ...snapshotBoard, ...data.board, svg, scene_json: sceneJson });
    }).catch(() => {
      if (departures.get(outgoingId) !== snapshotBoard) return;
      if (state.board?.id === outgoingId) {
        state.dirty = true;
        setSaveBadge('保存失败', 'error');
      }
      showToast('上一页保存失败，内容暂存中。请回到该页点保存，暂勿关闭白板。', 'error', 6000);
    });
  }

  async function saveCurrentBoard({ silent = false, markQuestionPlaced = false, archiveSnapshot = '', archiveLabel = '' } = {}) {
    if (!state.board || !state.editor) return false;
    if (state.boardReadOnly || isCurrentBoardReadOnly()) {
      if (!silent) showToast(state.board?.lan_access?.reason || '当前白板为只读模式，无法修改。', 'info');
      return false;
    }
    if (state.saving) {
      if (state.dirty) {
        clearTimeout(state.saveTimer);
        state.saveTimer = setTimeout(() => { void saveCurrentBoard({ silent: true }); }, 800);
      }
      return false;
    }
    clearTimeout(state.saveTimer);
    clearTimeout(state.autoPlaceSaveTimer);
    state.autoPlaceSaveTimer = null;
    const target = state.board.id;
    const revision = editRevision;
    const ticket = {};
    activeSave = ticket;
    const current = () => activeSave === ticket && target === state.board?.id && editRevision === revision;
    state.saving = true;
    setSaveBadge('正在保存…', 'dirty');
    try {
      const sceneJson = serializeBoardSceneJson(state.editor);
      const svg = await exportSvgTextAsync();
      if (!current()) return false;
      const tel = state.monitor
        ? (typeof state.monitor.telemetry === 'function' ? state.monitor.telemetry() : state.monitor.getTelemetry?.())
        : null;
      const strokeCount = tel && typeof tel.stroke_count === 'number'
        ? tel.stroke_count
        : (state.board.stroke_count || 0);
      // #70 Part 5: 初始自动贴题且 0 笔迹时跳过耗时的 2x PNG 二次编码，避免打开白板 500ms 后主线程掉帧
      const skipHeavyPreview = Boolean(markQuestionPlaced && strokeCount === 0);
      const previewDataUrl = skipHeavyPreview ? '' : await exportCompositedPngDataUrl();
      if (!current()) return false;
      const body = {
        svg,
        preview_data_url: previewDataUrl,
        paper_style: state.paperStyle,
        stroke_count: strokeCount,
        stroke_timeline: serializeStrokeTimeline(),
      };
      if (sceneJson) body.scene_json = sceneJson;
      if (markQuestionPlaced) body.mark_question_placed = true;
      let archiveReason = String(archiveSnapshot || '').trim();
      if (!archiveReason && !markQuestionPlaced && strokeCount > 0) {
        const lastArchiveAt = Number(state.archiveLastSnapshotAt || 0);
        if (!lastArchiveAt || Date.now() - lastArchiveAt >= 5 * 60 * 1000) archiveReason = 'periodic';
      }
      if (archiveReason) {
        body.archive_snapshot = archiveReason;
        if (archiveLabel) body.archive_label = String(archiveLabel);
      }
      const data = await writeBoard(target, body);
      if (!current()) return false;
      departures.delete(target);
      state.board = { ...state.board, ...data.board, svg, scene_json: sceneJson };
      if (boardCache) void boardCache.put(state.board);
      state.dirty = false;
      if (data && data.archive_snapshot) {
        state.lastArchiveSnapshotResult = data.archive_snapshot;
        if (archiveReason) state.archiveLastSnapshotAt = Date.now();
      }
      setSaveBadge(markQuestionPlaced ? '已就绪' : '已自动保存', 'clean');
      if (!silent) showToast('白板已保存', 'success');
      return true;
    } catch (err) {
      if (!current()) return false;
      state.dirty = true;
      setSaveBadge('保存失败', 'error');
      if (!silent) showToast(err.message || '保存白板失败', 'error');
      return false;
    } finally {
      if (activeSave === ticket) {
        activeSave = null;
        state.saving = false;
      }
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
        setQuestionPopoverOpen(false);
        void insertImageUrlOntoCanvas(item.url, label, { belowCard: true });
      });
      els.figuresStrip.appendChild(btn);
    });
    syncPopoverFigureSizeUI();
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

  function cacheBeforeServer(read, server) {
    // A successful server read can skip a slow IDB transaction. On failure
    // still let the local snapshot render before reporting the sync error.
    return Promise.race([read, server.then(() => null, () => read)]);
  }

  async function loadBoardById(boardId) {
    const isSwitch = Boolean(state.board?.id);
    if (isSwitch) wbPerf.resetForSwitch();
    if (state.board?.id && state.board.id !== boardId) {
      emitCompanionEvent('board-before-switch', { fromBoardId: state.board.id, toBoardId: boardId });
    }
    const loadToken = (state.boardLoadToken += 1);
    clearTimeout(state.autoPlaceSaveTimer);
    state.autoPlaceSaveTimer = null;
    // #95 D: 脏保存改后台异步落盘，绝不串联阻塞新画板打开
    if (state.dirty) flushDirtyBoardInBackground();
    if (loadToken !== state.boardLoadToken) return;
    setSaveBadge('正在载入…');

    // #95 F: IndexedDB stale-while-revalidate —— 缓存命中即刻首帧出图，后台校准服务器最新版本
    const readPage = () => apiJson(`/api/whiteboards/${encodeURIComponent(boardId)}`);
    const pending = boardWrites.get(boardId);
    const serverPromise = pending ? pending.then(readPage, readPage) : readPage();
    let hydratedCache = null;
    if (boardCache) {
      const cached = await cacheBeforeServer(boardCache.get(boardId), serverPromise);
      if (cached && loadToken === state.boardLoadToken) {
        hydratedCache = cached;
        wbPerf.setCacheHit(true);
        wbPerf.mark('wb:board:fetched');
        setSyncBarVisible(true);
        await hydrateBoard(cached, { fromCache: true });
      }
    }

    const data = await serverPromise;
    setSyncBarVisible(false);
    if (loadToken !== state.boardLoadToken) return;
    const outgoing = departures.get(data.board?.id);
    const freshBoard = outgoing ? { ...data.board, ...outgoing, siblings: data.board.siblings } : data.board;
    if (boardCache && freshBoard && !outgoing) void boardCache.put(freshBoard);

    if (hydratedCache) {
      const newer = window.WhiteboardPerf
        ? window.WhiteboardPerf.isServerBoardNewer(hydratedCache, freshBoard)
        : true;
      if (!newer && !outgoing) {
        if (state.dirty) return;
        state.board = { ...state.board, ...freshBoard };
        state.siblings = Array.isArray(freshBoard.siblings) ? freshBoard.siblings : state.siblings;
        renderBoardSelector();
        setSaveBadge('已就绪', 'clean');
        return;
      }
      if (state.dirty) {
        // 用户在缓存首帧上已经开始落笔：不覆盖用户新笔迹，保留当前画布并更新元信息
        state.board = { ...state.board, siblings: freshBoard.siblings || state.siblings };
        renderBoardSelector();
        return;
      }
    } else {
      wbPerf.mark('wb:board:fetched');
    }
    await hydrateBoard(freshBoard);
  }

  async function openOrCreateForQuestion(publicationId, { forceNew = false } = {}) {
    const isSwitch = Boolean(state.board?.id);
    if (isSwitch) wbPerf.resetForSwitch();
    const loadToken = (state.boardLoadToken += 1);
    clearTimeout(state.autoPlaceSaveTimer);
    state.autoPlaceSaveTimer = null;
    if (state.board?.id) {
      emitCompanionEvent('board-before-switch', { fromBoardId: state.board.id, toBoardId: '' });
    }
    // #95 D: 脏保存后台异步执行，不阻断新板打开
    if (state.dirty) flushDirtyBoardInBackground();
    if (loadToken !== state.boardLoadToken) return;
    setSaveBadge('正在打开…');

    const paperStylePref = readPref(STORAGE_KEYS.paperStyle, 'blank');
    // 局域网只读模式：仅读取已有白板展示，绝不发起会被 403 拒绝的 POST 创建请求。
    if (isLanDevice() && !isLanWriteEnabled() && !forceNew) {
      const query = publicationId ? `?publication_id=${encodeURIComponent(publicationId)}` : '?standalone=1';
      const listData = await apiJson(`/api/whiteboards${query}`);
      if (loadToken !== state.boardLoadToken) return;
      const boards = Array.isArray(listData.boards) ? listData.boards : [];
      if (boards.length > 0) {
        await loadBoardById(boards[boards.length - 1].id);
        return;
      }
      state.board = null;
      state.siblings = [];
      state.dirty = false;
      syncLanReadOnlyUI();
      setSaveBadge('暂无白板（只读）', 'clean');
      showToast('这道题目前还没有白板；如需新建并手写，请在电脑端开启「局域网手写协作」。', 'info', 4200);
      return;
    }
    const serverPromise = apiJson('/api/whiteboards', {
      method: 'POST',
      body: JSON.stringify({
        publication_id: publicationId || null,
        ensure_latest: !forceNew,
        paper_style: paperStylePref,
      }),
    });

    let hydratedCache = null;
    if (boardCache && publicationId && !forceNew) {
      const cached = await cacheBeforeServer(boardCache.getLatestForPub(publicationId), serverPromise);
      if (cached && loadToken === state.boardLoadToken) {
        hydratedCache = cached;
        wbPerf.setCacheHit(true);
        wbPerf.mark('wb:board:fetched');
        setSyncBarVisible(true);
        await hydrateBoard(cached, { fromCache: true });
      }
    }

    const data = await serverPromise;
    setSyncBarVisible(false);
    if (loadToken !== state.boardLoadToken) return;
    const outgoing = departures.get(data.board?.id);
    const freshBoard = outgoing ? { ...data.board, ...outgoing, siblings: data.board.siblings } : data.board;
    if (boardCache && freshBoard && !outgoing) void boardCache.put(freshBoard);

    if (hydratedCache) {
      const newer = window.WhiteboardPerf
        ? window.WhiteboardPerf.isServerBoardNewer(hydratedCache, freshBoard)
        : true;
      if (!newer && !outgoing) {
        if (state.dirty) return;
        state.board = { ...state.board, ...freshBoard };
        state.siblings = Array.isArray(freshBoard.siblings) ? freshBoard.siblings : state.siblings;
        renderBoardSelector();
        setSaveBadge('已就绪', 'clean');
        return;
      }
      if (state.dirty) {
        state.board = { ...state.board, siblings: freshBoard.siblings || state.siblings };
        renderBoardSelector();
        return;
      }
    } else {
      wbPerf.mark('wb:board:fetched');
    }
    await hydrateBoard(freshBoard);
  }

  async function hydrateBoard(boardData, { fromCache = false } = {}) {
    // A last stroke can land while the next page is being fetched.
    if (state.dirty && state.board?.id !== boardData.id) flushDirtyBoardInBackground();
    const unsaved = departures.get(boardData.id);
    if (unsaved) boardData = { ...boardData, ...unsaved, siblings: boardData.siblings };
    editRevision++;
    activeSave = null;
    state.saving = false;
    clearTimeout(state.saveTimer);
    const emptyShell = !state.board && !state.dirty && state.editor
      && state.editor.image?.getAllElements?.().length === 0;
    state.autoPlaceToken += 1;
    clearTimeout(state.autoPlaceSaveTimer);
    state.autoPlaceSaveTimer = null;
    state.board = boardData;
    state.siblings = Array.isArray(boardData.siblings) ? boardData.siblings : [boardData];
    state.dirty = false;
    state.seenStrokeElements.clear();
    state.lastBatchStrokeElements = [];
    state.questionCardElement = null;
    state.questionCardRegions = [];
    state.questionCardRegionsQuestionId = '';
    state.activeCardLayout = null;
    hideCardFigBar();
    hideCardResizeBar();
    clearCanvasImageOverlay();
    clearSpatialPins();
    clearVisualCues();
    state.canvasHistoryFrames = [];
    clearTimeout(state.historyFrameTimer);
    state.historyFrameTimer = null;
    emitCompanionEvent('board-hydrate-reset', { board: boardData });

    const editor = emptyShell ? state.editor : mountEditor();
    if (!editor) return;

    state.suppressCommandEvents = true;
    try {
      applyPaperStyle(boardData.paper_style || 'blank', { persist: false, applyToEditor: true });
      // #95 补充根因: 优先用 js-draw 结构化 JSON 一次性批量注入（跳过 XML/DOMParser 与逐 path 重建），失败时无缝回退 SVGLoader
      let hydratedViaJson = false;
      if (boardData.scene_json && Array.isArray(boardData.scene_json.elements)) {
        hydratedViaJson = hydrateEditorFromSceneJson(editor, boardData.scene_json);
        if (hydratedViaJson) {
          wbPerf.setHydrateMode('json');
          reframeBoardForStage({ mode: 'initial' });
          requestAnimationFrame(() => {
            reframeBoardForStage({ mode: 'initial' });
            syncPhotoOverlays();
          });
        }
      }
      if (!hydratedViaJson && boardData.svg && boardData.svg.trim()) {
        wbPerf.setHydrateMode('svg');
        await loadBoardSvg(editor, boardData.svg);
        // #87 P0: 从保存的 SVG data-wb-shape 属性无损恢复参数化几何与圆内接多边形元数据
        restoreParametricShapesFromSvg(boardData.svg, editor);
        if (state.geoController?.restoreFromSvg) state.geoController.restoreFromSvg(boardData.svg);
        // loadFrom 默认会把导出矩形居中缩放，恢复 1:1 顶部对齐视野并在当前可用舞台内自适应居中，避免被右侧伴学栏遮挡
        reframeBoardForStage({ mode: 'initial' });
        requestAnimationFrame(() => {
          reframeBoardForStage({ mode: 'initial' });
          syncPhotoOverlays();
        });
      } else if (!hydratedViaJson) {
        wbPerf.setHydrateMode('empty');
      }
    } catch (err) {
      showToast(`载入旧笔迹时遇到格式异常：${err.message || ''}`, 'error');
    } finally {
      state.suppressCommandEvents = false;
    }
    if (state.geoController) state.geoController.syncFromCanvas();

    wbPerf.setStrokeCount(Number(boardData.stroke_count || 0));
    wbPerf.mark('wb:strokes:hydrated');

    renderQuestionHeader(boardData.question || null);
    renderBoardSelector();
    updateQuestionNavUI();
    setSaveBadge(fromCache ? '正在同步…' : '已就绪', 'clean');

    const elements = typeof editor.image?.getAllElements === 'function' ? editor.image.getAllElements() : [];
    const existingCard = findLiveQuestionCardElement(elements);
    if (existingCard) {
      state.questionCardElement = existingCard;
      syncPhotoOverlays();
      const regionBoardId = boardData.id;
      const scheduleRegions = () => {
        if (state.board && state.board.id === regionBoardId) {
          void ensureQuestionCardRegions({ force: true });
          void healQuestionCardLayoutOnBoard({ silent: true, preserveStrokes: true });
        }
      };
      scheduleIdleTask(scheduleRegions, { timeout: 600 });
    }
    syncStrokeTimeline({
      now: Date.now(),
      isHydrate: true,
      savedTimeline: boardData.companion_state?.stroke_timeline,
    });
    const alreadyPlaced = Boolean(boardData.companion_state?.question_placed);
    const isFreshEmpty =
      !String(boardData.svg || '').trim() &&
      !(boardData.scene_json && Array.isArray(boardData.scene_json.elements) && boardData.scene_json.elements.length > 0) &&
      elements.length === 0 &&
      Number(boardData.stroke_count || 0) === 0 &&
      !boardData.has_preview &&
      !alreadyPlaced;
    if (els.stampQuestionBtn) {
      els.stampQuestionBtn.textContent = alreadyPlaced || elements.length > 0 || isFreshEmpty ? '再贴一份' : '贴入画布';
    }
    if (boardData.question && isFreshEmpty && !fromCache && !isCurrentBoardReadOnly()) {
      const expectedToken = state.autoPlaceToken;
      requestAnimationFrame(() => {
        if (state.autoPlaceToken === expectedToken) {
          void placeQuestionCardOnCanvas({ auto: true });
        }
      });
    }
    syncLanReadOnlyUI();

    // 更新浏览器地址栏：首次打开用 replaceState，切到另一块白板时用 pushState 让浏览器后退键可逐级返回。
    try {
      const url = new URL(window.location.href);
      const prevBoardId = (url.searchParams.get('board') || '').trim();
      url.searchParams.set('board', boardData.id);
      if (prevBoardId && prevBoardId !== boardData.id && !state._hydratingFromPopstate) {
        window.history.pushState({ boardId: boardData.id }, '', url.toString());
      } else {
        window.history.replaceState({ boardId: boardData.id }, '', url.toString());
      }
    } catch (_) {
      /* ignore history update errors */
    }
    scheduleIdleTask(() => {
      if (state.board && state.board.id === boardData.id) {
        emitCompanionEvent('board-loaded', { board: boardData, fromCache: Boolean(fromCache) });
      }
    }, { timeout: fromCache ? 120 : 600 });
    archiveSetBoard(boardData, { fromCache });
    if (!isLanDevice()) void loadLocalHistory(boardData);
    if (unsaved && departures.get(boardData.id) === unsaved && !boardWrites.has(boardData.id)) {
      state.dirty = true;
      setSaveBadge('保存失败，点保存重试', 'error');
    }
    requestAnimationFrame(() => {
      wbPerf.mark('wb:interactive');
      wbPerf.flushConsoleLog();
    });
  }

  // ------------------------- 伴学插件宿主协议 (TugWhiteboardHost v2) -------------------------

  const companionListeners = new Map();
  const COMPANION_GATED_INPUT_EVENTS = new Set([
    'pointerdown',
    'pointermove',
    'pointerup',
    'mousedown',
    'mousemove',
    'mouseup',
    'touchstart',
    'touchmove',
    'touchend',
  ]);

  /**
   * 仅当伴学插件已启用且右侧伴学栏处于展开状态时，才允许监测白板上的反应（写问号、停顿、擦改、作答区等）。
   * 收起伴学栏后停止一切白板行为监测与被动提醒。
   */
  function isCompanionMonitoringEnabled() {
    return Boolean(state.companionPluginActive && state.companionOpen);
  }

  function createEmptyCompanionSnapshot() {
    return {
      dataUrl: '',
      recentCloseupDataUrl: '',
      diagnosticOverlayDataUrl: '',
      hasTemporalOverlay: false,
      capturedStrokeElements: [],
      newStrokeElements: [],
      viewport: null,
      screenW: 0,
      screenH: 0,
      crop: null,
      capturedFullBoard: false,
      canvasBounds: null,
    };
  }

  function clearCollapsedCompanionIndicators() {
    if (!els.topCompanionDot) return;
    els.topCompanionDot.classList.remove('is-watching', 'is-tip', 'is-unread', 'is-active');
  }

  function markAllCurrentStrokesSeenForCompanion() {
    const activeEls = collectActiveStrokeElements();
    activeEls.forEach((el) => state.seenStrokeElements.add(el));
    state.recentEraseTrail = [];
    state.lastStrokeKinematics = null;
  }

  /**
   * 判定一次伴学检查请求是否属于白板自动监测触发（问号、停顿、擦除等），
   * 在伴学栏收起时屏蔽此类自动监测请求，避免后台打扰与误耗额度。
   */
  function isProactiveCompanionCheckRequest(url, options = {}) {
    const rawUrl = String(url || '');
    if (!/\/companion\/check(?:\?|$)/.test(rawUrl) || rawUrl.includes('/companion/check/cancel')) {
      return false;
    }
    let payload = null;
    if (options && typeof options.body === 'string' && options.body.trim()) {
      try {
        payload = JSON.parse(options.body);
      } catch (_) {
        payload = null;
      }
    } else if (options && options.body && typeof options.body === 'object') {
      payload = options.body;
    }
    if (!payload || typeof payload !== 'object') return true;
    if (payload.interactive === true) return false;
    if (String(payload.user_message || '').trim()) return false;
    const trigger = String(payload.trigger || payload.mode || payload.reason || '').trim().toLowerCase();
    if (['manual', 'ask', 'chat', 'user', 'lasso', 'quote', 'followup', 'button'].includes(trigger)) {
      return false;
    }
    return true;
  }

  /**
   * 包装闭源伴学运行库 API：当右侧伴学栏收起时，屏蔽笔画分析、问号手势探测、入场自动问候以及定时巡检计数。
   */
  function wrapWhiteboardCompanionApi(rawApi, isEnabledFn) {
    if (!rawApi || typeof rawApi !== 'object') return rawApi;
    const base = rawApi.__rawCompanionApi || rawApi;
    const enabled = typeof isEnabledFn === 'function' ? isEnabledFn : () => true;
    const wrapped = Object.assign({}, base);

    if (typeof base.analyzeStroke === 'function') {
      wrapped.analyzeStroke = function (...args) {
        if (!enabled()) return null;
        return base.analyzeStroke.apply(base, args);
      };
    }
    if (typeof base.detectQuestionMarkGesture === 'function') {
      wrapped.detectQuestionMarkGesture = function (...args) {
        if (!enabled()) return null;
        return base.detectQuestionMarkGesture.apply(base, args);
      };
    }
    if (typeof base.shouldScheduleEntryGreeting === 'function') {
      wrapped.shouldScheduleEntryGreeting = function (...args) {
        if (!enabled()) return { allow: false, should: false, delayMs: 0 };
        return base.shouldScheduleEntryGreeting.apply(base, args);
      };
    }
    if (typeof base.createCompanionMonitor === 'function') {
      wrapped.createCompanionMonitor = function (...args) {
        const mon = base.createCompanionMonitor.apply(base, args);
        if (!mon || typeof mon !== 'object') return mon;
        return new Proxy(mon, {
          get(target, prop) {
            if (prop === 'recordStroke' || prop === 'recordErase' || prop === 'recordUndo') {
              const fn = Reflect.get(target, prop, target);
              if (typeof fn !== 'function') return fn;
              return (...a) => (enabled() ? fn.apply(target, a) : undefined);
            }
            if (prop === 'evaluateTick') {
              const fn = Reflect.get(target, prop, target);
              if (typeof fn !== 'function') return fn;
              return (...a) => (enabled() ? fn.apply(target, a) : null);
            }
            const val = Reflect.get(target, prop, target);
            return typeof val === 'function' ? val.bind(target) : val;
          },
        });
      };
    }
    Object.defineProperty(wrapped, '__rawCompanionApi', { value: base, enumerable: false });
    Object.defineProperty(wrapped, '__tugMonitoringGuarded', { value: true, enumerable: false });
    return Object.freeze(wrapped);
  }

  function clearCompanionGatedListeners() {
    if (!Array.isArray(state.companionGatedListeners) || state.companionGatedListeners.length === 0) return;
    state.companionGatedListeners.forEach((rec) => {
      try {
        rec.origRemove.call(rec.target, rec.type, rec.wrapped, rec.options);
      } catch (_) {
        /* ignore listener cleanup errors */
      }
    });
    state.companionGatedListeners = [];
  }

  /**
   * 挂载伴学插件 UI 时为其在画布/文档上注册的指针采样监听器加门控：
   * 伴学栏收起期间直接丢弃指针采样，避免写问号或落笔在后台被识别触发反应；
   * 同时保持宿主传出的 DOM 元素为真实原生节点，并在卸载插件时自动回收所有监听器。
   */
  function mountCompanionUiWithGatedInputListeners(mod, host, isEnabledFn) {
    const enabled = typeof isEnabledFn === 'function' ? isEnabledFn : () => true;
    const targets = [els.canvasHost, els.canvasStage, document, window].filter(
      (t) => t && typeof t.addEventListener === 'function' && typeof t.removeEventListener === 'function',
    );
    const originals = targets.map((target) => ({
      target,
      hadOwnAdd: Object.prototype.hasOwnProperty.call(target, 'addEventListener'),
      origAdd: target.addEventListener,
      origRemove: target.removeEventListener,
    }));

    originals.forEach(({ target, origAdd, origRemove }) => {
      target.addEventListener = function (type, listener, options) {
        if (listener && COMPANION_GATED_INPUT_EVENTS.has(String(type || '').toLowerCase())) {
          const wrapped = (evt) => {
            if (!enabled()) return;
            if (typeof listener === 'function') listener.call(target, evt);
            else if (typeof listener.handleEvent === 'function') listener.handleEvent(evt);
          };
          state.companionGatedListeners.push({ target, type, wrapped, options, origRemove });
          return origAdd.call(target, type, wrapped, options);
        }
        return origAdd.call(target, type, listener, options);
      };
    });

    try {
      return mod.mount(host);
    } finally {
      originals.forEach(({ target, hadOwnAdd, origAdd }) => {
        if (hadOwnAdd) {
          target.addEventListener = origAdd;
        } else {
          delete target.addEventListener;
        }
      });
    }
  }

  function companionHostApiJson(url, options) {
    if (!isCompanionMonitoringEnabled() && isProactiveCompanionCheckRequest(url, options)) {
      return Promise.resolve({ ok: true, skipped: true, silent: true, reason: 'panel_collapsed' });
    }
    return apiJson(url, options);
  }

  function onCompanionEvent(eventName, handler) {
    if (!eventName || typeof handler !== 'function') return () => {};
    let set = companionListeners.get(eventName);
    if (!set) {
      set = new Set();
      companionListeners.set(eventName, set);
    }
    set.add(handler);
    return () => offCompanionEvent(eventName, handler);
  }

  function offCompanionEvent(eventName, handler) {
    const set = companionListeners.get(eventName);
    if (set) set.delete(handler);
  }

  function emitCompanionEvent(eventName, payload) {
    const set = companionListeners.get(eventName);
    if (!set || set.size === 0) return;
    set.forEach((fn) => {
      try {
        fn(payload);
      } catch (_) {
        /* isolate plugin handler errors from core whiteboard */
      }
    });
  }

  function loadDynamicScript(src) {
    return new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = src;
      script.async = false;
      script.onload = () => resolve();
      script.onerror = () => reject(new Error(`脚本加载失败：${src}`));
      document.head.append(script);
    });
  }

  function loadDynamicStylesheet(id, href) {
    return new Promise((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        resolve();
      };
      let link = document.getElementById(id);
      if (!link) {
        link = document.createElement('link');
        link.id = id;
        link.rel = 'stylesheet';
        document.head.appendChild(link);
      }
      link.onload = done;
      link.onerror = done;
      link.href = href;
      setTimeout(done, 1500);
    });
  }

  let _companionSettingsLoadPromise = null;
  function ensureCompanionPluginSettingsLoaded(opts = {}) {
    if (window.TugPlugins && typeof window.TugPlugins.ensureCompanionSettingsLoaded === 'function') {
      return window.TugPlugins.ensureCompanionSettingsLoaded(opts);
    }
    const existing = window.CompanionPluginSettings;
    if (!opts.forceReload && existing && !existing.__stub && typeof existing.openModal === 'function') {
      return Promise.resolve(existing);
    }
    if (!opts.forceReload && _companionSettingsLoadPromise) return _companionSettingsLoadPromise;
    const bust = Date.now();
    _companionSettingsLoadPromise = loadDynamicStylesheet(
      'tugCompanionSettingsCss',
      `/static/companion-plugin-settings.css?v=${bust}`,
    ).then(() => new Promise((resolve) => {
      const script = document.createElement('script');
      script.src = `/static/companion-plugin-settings.js?v=${bust}`;
      script.async = true;
      script.onload = () => {
        const mod = window.CompanionPluginSettings || null;
        if (!mod || mod.__stub) _companionSettingsLoadPromise = null;
        resolve(mod);
      };
      script.onerror = () => {
        _companionSettingsLoadPromise = null;
        resolve(null);
      };
      document.head.appendChild(script);
    }));
    return _companionSettingsLoadPromise;
  }

  function buildTugWhiteboardHost(initialStatus = null) {
    return {
      version: 2,
      initialStatus,
      mountEl: els.companionMount,
      resizerEl: els.resizer,
      toggleBtn: els.toggleCompanionBtn,
      dividerEl: els.companionDivider,
      topDotEl: els.topCompanionDot,
      discoverySlotEl: els.discoverySlot,
      canvasStageEl: els.canvasStage,
      canvasHostEl: els.canvasHost,
      pinLayerEl: els.pinLayer,
      getBoard: () => state.board,
      getQuestionMeta: () => state.board?.question || null,
      getQuestionQueue: () => ({ queue: state.questionQueue, index: state.questionIndex }),
      setQuestionIndex: (idx) => { state.questionIndex = Number(idx) || 0; },
      openOrCreateForQuestion: (pubId, opts) => openOrCreateForQuestion(pubId, opts),
      getActiveTool: () => state.activeTool,
      getLastConsumedInkAt: () => state.lastConsumedInkAt || 0,
      setLastStrokeKinematics: (k) => {
        if (!isCompanionMonitoringEnabled()) return;
        state.lastStrokeKinematics = k;
      },
      markStrokesSeen: (capturedEls, newEls) => {
        if (Array.isArray(newEls) && newEls.length > 0) {
          state.lastBatchStrokeElements = newEls.slice();
        }
        if (Array.isArray(capturedEls)) {
          capturedEls.forEach((el) => state.seenStrokeElements.add(el));
        }
      },
      isLanDevice,
      isCompanionActive: () => Boolean(state.companionPluginActive),
      isPanelOpen: () => Boolean(state.companionOpen),
      setPanelOpen: (forceOpen, opts) => toggleCompanionPanel(forceOpen, opts),
      captureSnapshot: (opts) => {
        if (!isCompanionMonitoringEnabled() && !opts?.interactive) {
          return Promise.resolve(createEmptyCompanionSnapshot());
        }
        return captureViewportSnapshotForCompanion(opts || {});
      },
      ensureQuestionCardRegions: (opts) => ensureQuestionCardRegions(opts),
      computeCanvasSpatiotemporalState: (nowMs) => computeCanvasSpatiotemporalState(nowMs),
      collectCanvasSpatialContext: (...args) => collectCanvasSpatialContext(...args),
      buildStrokeDiffEntries: () => buildStrokeDiffEntries(),
      computeCanvasSpatialDiff: (...args) => computeCanvasSpatialDiff(...args),
      buildTemporalFilmstripDataUrl: (...args) => buildTemporalFilmstripDataUrl(...args),
      downscaleDataUrl: (...args) => downscaleDataUrl(...args),
      reframeBoardForStage: (opts) => reframeBoardForStage(opts),
      addSpatialPin: (pinData, captureInfo, tipId) => {
        if (!isCompanionMonitoringEnabled()) return;
        return addSpatialPin(pinData, captureInfo, tipId);
      },
      clearSpatialPins: () => clearSpatialPins(),
      getSpatialPinCount: () => state.spatialPins.length,
      repositionSpatialPins: () => repositionSpatialPins(),
      showVisualCues: (rawCues, captureInfo) => {
        if (!isCompanionMonitoringEnabled()) return [];
        return showVisualCues(rawCues, captureInfo);
      },
      replayVisualCues: (mappedCues) => {
        if (!isCompanionMonitoringEnabled()) return;
        return replayVisualCues(mappedCues);
      },
      clearVisualCues: () => clearVisualCues(),
      apiJson: companionHostApiJson,
      showToast,
      escapeHtml,
      renderMathText,
      appendInlineMarkdownMath,
      readPref,
      writePref,
      openCompanionSettings: (opts) =>
        ensureCompanionPluginSettingsLoaded(opts).then((mod) => mod?.openModal?.(opts)),
      registerLassoAction,
      refreshPluginState: () => refreshCompanionApiStatus(),
      reloadCompanionPlugin: () => handleCompanionHotInstalled(),
      recordArchiveUserMessage: (payload, opts) => archiveRuntime.client?.record('user_message', payload, opts),
      getJournalEvents: (board) => journalEvents(board),
      on: onCompanionEvent,
      off: offCompanionEvent,
    };
  }

  let _companionUiLoadPromise = null;

  function unloadCompanionWhiteboardPlugin() {
    try {
      state.companionUiInstance?.unmount?.();
    } catch (_) {}
    try {
      window.TiyoujuCompanionWhiteboardUI?.unmount?.();
    } catch (_) {}
    clearCompanionGatedListeners();
    state.companionUiInstance = null;
    state.companionUiMounted = false;
    _companionUiLoadPromise = null;
    if (els.companionMount) els.companionMount.replaceChildren();
  }

  async function loadCompanionWhiteboardPlugin({ forceReload = false, initialStatus = null } = {}) {
    if (isLanDevice() || !els.companionMount) return null;
    const existingApi = window.TiyoujuCompanionWhiteboardUI;
    if (!forceReload && state.companionUiMounted && existingApi && !existingApi.__stub) {
      if (initialStatus) {
        emitCompanionEvent('status-refresh', { status: initialStatus });
        if (!isCompanionMonitoringEnabled()) clearCollapsedCompanionIndicators();
      }
      return state.companionUiInstance;
    }
    if (!forceReload && _companionUiLoadPromise) return _companionUiLoadPromise;

    const run = async () => {
      if (forceReload || state.companionUiMounted) {
        unloadCompanionWhiteboardPlugin();
      }
      const bust = Date.now();
      await loadDynamicStylesheet('tugCompanionWhiteboardUiCss', `/whiteboard-companion-ui.css?v=${bust}`);
      try {
        await loadDynamicScript(`/whiteboard-companion.js?v=${bust}`);
        if (window.WhiteboardCompanion) {
          window.WhiteboardCompanion = wrapWhiteboardCompanionApi(
            window.WhiteboardCompanion,
            isCompanionMonitoringEnabled,
          );
        }
        await loadDynamicScript(`/whiteboard-stickers.js?v=${bust}`);
        await loadDynamicScript(`/whiteboard-companion-ui.js?v=${bust}`);
      } catch (err) {
        showToast(err?.message || '伴学侧栏模块加载失败', 'error', 3200);
        return null;
      }
      if (!state.companionPluginActive || isLanDevice()) return null;
      const mod = window.TiyoujuCompanionWhiteboardUI;
      if (!mod || typeof mod.mount !== 'function') return null;
      const host = buildTugWhiteboardHost(initialStatus);
      window.TugWhiteboardHost = host;
      state.companionUiInstance = mountCompanionUiWithGatedInputListeners(
        mod,
        host,
        isCompanionMonitoringEnabled,
      );
      state.companionUiMounted = true;
      if (!isCompanionMonitoringEnabled()) {
        clearCollapsedCompanionIndicators();
      }
      return state.companionUiInstance;
    };

    const p = run().finally(() => {
      if (_companionUiLoadPromise === p) _companionUiLoadPromise = null;
    });
    _companionUiLoadPromise = p;
    return p;
  }

  async function handleCompanionHotInstalled() {
    if (isLanDevice()) return;
    if (window.TugPlugins?.loadActive) {
      await window.TugPlugins.loadActive({ force: true }).catch(() => null);
    }
    await refreshCompanionApiStatus({ forceReload: true, autoOpen: true });
  }

  async function applyCompanionPluginAvailability(isActive, statusData = null, { forceReload = false, autoOpen = false } = {}) {
    const active = Boolean(isActive) && !isLanDevice();
    const wasActive = state.companionPluginActive;
    state.companionPluginActive = active;

    if (els.toggleCompanionBtn) els.toggleCompanionBtn.hidden = !active;
    if (els.companionDivider) els.companionDivider.hidden = !active;

    if (!active) {
      unloadCompanionWhiteboardPlugin();
      const prevStageW = els.canvasStage ? (els.canvasStage.clientWidth || state.lastStageWidth || 0) : 0;
      state.companionOpen = false;
      if (els.companionMount) els.companionMount.hidden = true;
      if (els.resizer) els.resizer.hidden = true;
      if (!isLanDevice() && els.discoverySlot && window.TugPlugins?.renderDiscoveryPrompt) {
        window.TugPlugins.renderDiscoveryPrompt({
          pluginId: 'tiyouju-companion',
          container: els.discoverySlot,
          onInstalled: () => {
            void handleCompanionHotInstalled();
          },
        });
      }
      requestAnimationFrame(() => {
        const nextStageW = els.canvasStage ? (els.canvasStage.clientWidth || 0) : 0;
        if (nextStageW > 0 && prevStageW > 0 && Math.abs(nextStageW - prevStageW) >= 4) {
          state.lastStageWidth = nextStageW;
          reframeBoardForStage({ mode: 'reflow', prevStageWidth: prevStageW });
        }
        repositionSpatialPins();
        repositionVisualCues();
      });
      return;
    }

    if (els.discoverySlot) {
      els.discoverySlot.replaceChildren();
      els.discoverySlot.hidden = true;
    }
    await loadCompanionWhiteboardPlugin({ forceReload, initialStatus: statusData });
    if (!state.companionPluginActive) return;
    if (autoOpen) {
      toggleCompanionPanel(true, { persist: true });
    } else if (!wasActive) {
      const wantOpen = readPref(STORAGE_KEYS.companionOpen, '1') !== '0';
      toggleCompanionPanel(wantOpen, { persist: false });
    }
    if (statusData) {
      emitCompanionEvent('status-refresh', { status: statusData });
      if (!isCompanionMonitoringEnabled()) {
        clearCollapsedCompanionIndicators();
      }
    }
  }

  async function refreshCompanionApiStatus({ forceReload = false, autoOpen = false } = {}) {
    if (isLanDevice()) {
      await applyCompanionPluginAvailability(false);
      return;
    }
    const prevStageW = els.canvasStage ? (els.canvasStage.clientWidth || 0) : 0;
    let effectiveForceReload = Boolean(forceReload);
    try {
      if (window.TugPlugins?.loadActive) {
        const snap = await window.TugPlugins.loadActive({ force: true }).catch(() => null);
        const compInfo = snap?.plugins?.['tiyouju-companion'];
        if (compInfo && (!compInfo.enabled || !compInfo.installed)) {
          state.lastCompanionPluginVersion = '';
          await applyCompanionPluginAvailability(false);
          return;
        }
        const nextVer = String(compInfo?.version || '').trim();
        if (nextVer && state.lastCompanionPluginVersion && nextVer !== state.lastCompanionPluginVersion) {
          effectiveForceReload = true;
        }
        if (nextVer) state.lastCompanionPluginVersion = nextVer;
      }
      const data = await apiJson('/api/whiteboards/companion/status');
      const installed = !(data?.engine_installed === false);
      await applyCompanionPluginAvailability(installed, data, { forceReload: effectiveForceReload, autoOpen });
      const nextStageW = els.canvasStage ? (els.canvasStage.clientWidth || 0) : 0;
      if (prevStageW > 0 && nextStageW > 0 && Math.abs(nextStageW - prevStageW) > 12) {
        requestAnimationFrame(() => reframeBoardForStage({ mode: 'reflow', prevStageWidth: prevStageW }));
      }
    } catch (_) {
      await applyCompanionPluginAvailability(false);
    }
  }

  // ------------------------- 开源思考档案：旧浏览器记录迁移助手 -------------------------

  let journalDB;
  function journalKey(board) {
    return board.publication_id ? 'question:' + board.publication_id : 'board:' + board.id;
  }

  function openJournalDB() {
    if (!journalDB) {
      journalDB = new Promise((resolve, reject) => {
        const req = indexedDB.open('tiyouju-study-journal', 1);
        req.onupgradeneeded = () => {
          const store = req.result.createObjectStore('events', { autoIncrement: true });
          store.createIndex('topic', 'topic');
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      }).catch((err) => {
        journalDB = null;
        throw err;
      });
    }
    return journalDB;
  }

  async function journalEvents(board) {
    const db = await openJournalDB();
    return new Promise((resolve, reject) => {
      const rows = [];
      const req = db.transaction('events').objectStore('events').index('topic').openCursor(journalKey(board));
      req.onsuccess = () => {
        const cursor = req.result;
        if (!cursor) return resolve(rows);
        rows.push({ ...cursor.value, key: cursor.primaryKey });
        cursor.continue();
      };
      req.onerror = () => reject(req.error);
    });
  }

  async function copyLocalText(board, row) {
    const text = '【' + row.role + '】\n' + row.text;
    const response = await fetch('/api/whiteboards/' + encodeURIComponent(board.id) + '/archive/notes', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-QB-Request': '1' },
      body: JSON.stringify({
        kind: 'private',
        private: true,
        at: row.at,
        journal_key: String(row.at) + ':' + row.key,
        text,
      }),
    });
    const data = await response.json();
    if (response.ok && data.ok !== false) return true;
    if (data.error === '笔记编号已存在') return false;
    throw new Error(data.error || '无法写入思考档案');
  }

  async function loadLocalHistory(board) {
    const legacyBtn = $('wbLegacyBtn');
    const legacyDialog = $('wbLegacyDialog');
    if (legacyBtn) legacyBtn.hidden = true;
    if (legacyDialog?.open) legacyDialog.close();
    try {
      const rows = await journalEvents(board);
      if (state.board !== board) return;
      if (legacyBtn) legacyBtn.hidden = rows.length === 0;
    } catch (_) {
      if (state.board === board && legacyBtn) legacyBtn.hidden = false;
    }
  }

  function setupLegacyJournalUI() {
    if (isLanDevice()) return;
    const closeBtn = $('wbLegacyClose');
    const openBtn = $('wbLegacyBtn');
    if (closeBtn) closeBtn.onclick = () => $('wbLegacyDialog')?.close?.();
    if (openBtn) {
      openBtn.onclick = async () => {
        const board = state.board;
        if (!board) return;
        const dialog = $('wbLegacyDialog');
        const status = $('wbLegacyStatus');
        const copy = $('wbLegacyImport');
        const backup = $('wbLegacyBackup');
        const list = $('wbLegacyList');
        if (!dialog || !status || !copy || !backup || !list) return;
        status.textContent = '正在读取…';
        list.textContent = '';
        copy.disabled = backup.disabled = true;
        dialog.showModal();
        try {
          const rows = await journalEvents(board);
          if (state.board !== board || !dialog.open) return;
          const matching = rows.filter((r) => r.board === board.id && r.text);
          list.textContent = rows.map((r) => [r.at, r.role, r.text, r.image ? '（含图片）' : ''].join(' ')).join('\n\n');
          status.textContent = '本题 ' + rows.length + ' 条，本页可导入 ' + matching.length + ' 条。';
          backup.disabled = !rows.length;
          copy.disabled = !matching.length;
          backup.onclick = () => {
            const a = document.createElement('a');
            a.download = '题有据-本题旧记录-' + board.id + '.json';
            a.href = URL.createObjectURL(new Blob([JSON.stringify(rows)], { type: 'application/json' }));
            a.click();
            setTimeout(() => URL.revokeObjectURL(a.href), 30000);
          };
          copy.onclick = async () => {
            copy.disabled = true;
            let created = 0, skipped = 0, failed = 0;
            for (const row of matching) {
              if (!dialog.open || state.board !== board) return;
              try {
                if (await copyLocalText(board, row)) created++;
                else skipped++;
              } catch (_) { failed++; }
            }
            if (state.board !== board) return;
            status.textContent = '已导入 ' + created + ' 条，已存在 ' + skipped + ' 条，失败 ' + failed + ' 条。原记录已保留。';
            copy.disabled = false;
            if (created) void archiveRuntime.panel?.refreshIfOpen?.();
          };
        } catch (_) {
          status.textContent = '无法读取当前浏览器的旧记录，请检查本地存储权限。';
        }
      };
    }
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
    const savedWidth = rawSaved ? Number(rawSaved) : 324;
    const initialWidth = rawSaved === '266' || rawSaved === '308' ? 324 : savedWidth;
    if (els.companionMount && Number.isFinite(initialWidth) && initialWidth >= 256 && initialWidth <= 460) {
      els.companionMount.style.width = `${initialWidth}px`;
    }
    state.lastStageWidth = els.canvasStage ? (els.canvasStage.clientWidth || 0) : 0;
    let dragging = false;
    els.resizer.addEventListener('pointerdown', (evt) => {
      dragging = true;
      state.resizingPanel = true;
      els.resizer.classList.add('is-dragging');
      els.resizer.setPointerCapture(evt.pointerId);
    });
    els.resizer.addEventListener('pointermove', (evt) => {
      if (!dragging || !els.companionMount) return;
      const prevW = els.canvasStage ? (els.canvasStage.clientWidth || state.lastStageWidth) : state.lastStageWidth;
      const next = Math.max(256, Math.min(460, window.innerWidth - evt.clientX));
      els.companionMount.style.width = `${Math.round(next)}px`;
      const nextW = els.canvasStage ? (els.canvasStage.clientWidth || prevW) : prevW;
      if (Math.abs(nextW - prevW) >= 2) {
        reframeBoardForStage({ mode: 'reflow', prevStageWidth: prevW });
        state.lastStageWidth = nextW;
      }
      emitCompanionEvent('panel-resize', {});
    });
    const finish = () => {
      if (!dragging) return;
      dragging = false;
      state.resizingPanel = false;
      els.resizer.classList.remove('is-dragging');
      if (els.companionMount) {
        writePref(STORAGE_KEYS.companionWidth, parseInt(els.companionMount.style.width, 10) || 324);
      }
      const nextW = els.canvasStage ? (els.canvasStage.clientWidth || 0) : 0;
      if (nextW > 0 && nextW !== state.lastStageWidth) {
        reframeBoardForStage({ mode: 'reflow', prevStageWidth: state.lastStageWidth });
        state.lastStageWidth = nextW;
      }
      emitCompanionEvent('panel-resize', {});
    };
    els.resizer.addEventListener('pointerup', finish);
    els.resizer.addEventListener('pointercancel', finish);
    if (typeof ResizeObserver === 'function' && els.companionMount) {
      const ro = new ResizeObserver(() => {
        emitCompanionEvent('panel-resize', {});
      });
      ro.observe(els.companionMount);
    }
    if (typeof ResizeObserver === 'function' && els.canvasStage) {
      const stageRo = new ResizeObserver(() => {
        state.stagePointerRect = null;
        const nextW = els.canvasStage ? (els.canvasStage.clientWidth || 0) : 0;
        if (nextW > 0 && Math.abs(nextW - (state.lastStageWidth || 0)) >= 4) {
          const prevW = state.lastStageWidth || nextW;
          state.lastStageWidth = nextW;
          reframeBoardForStage({ mode: 'reflow', prevStageWidth: prevW });
        }
        repositionSpatialPins();
        repositionVisualCues();
        syncPhotoOverlays();
      });
      stageRo.observe(els.canvasStage);
    }
  }

  function toggleCompanionPanel(forceOpen, { persist = true } = {}) {
    const prevStageW = els.canvasStage ? (els.canvasStage.clientWidth || state.lastStageWidth || 0) : 0;
    if (!state.companionPluginActive) {
      state.companionOpen = false;
      if (els.companionMount) els.companionMount.hidden = true;
      if (els.resizer) els.resizer.hidden = true;
      if (els.canvasStage) els.canvasStage.dataset.companionMonitoring = 'paused';
      clearCollapsedCompanionIndicators();
      const nextStageW = els.canvasStage ? (els.canvasStage.clientWidth || 0) : 0;
      if (nextStageW > 0 && prevStageW > 0 && Math.abs(nextStageW - prevStageW) >= 4) {
        state.lastStageWidth = nextStageW;
        reframeBoardForStage({ mode: 'reflow', prevStageWidth: prevStageW });
      }
      syncPhotoOverlays();
      return;
    }
    const wasOpen = Boolean(state.companionOpen);
    const next = typeof forceOpen === 'boolean' ? forceOpen : !state.companionOpen;
    if (!next) {
      // 收起伴学栏时立刻清掉残余视觉提示与笔画动力学状态，停止监测白板反应
      clearVisualCues();
      state.lastStrokeKinematics = null;
      state.recentEraseTrail = [];
    } else if (!wasOpen) {
      // 重新展开伴学栏时把收起期间写下的笔迹（含问号）记为已见，避免刚展开就被旧笔迹误触发反应
      markAllCurrentStrokesSeenForCompanion();
    }
    state.companionOpen = next;
    if (els.companionMount) els.companionMount.hidden = !next;
    if (els.resizer) els.resizer.hidden = !next;
    if (els.canvasStage) els.canvasStage.dataset.companionMonitoring = next ? 'active' : 'paused';
    if (els.toggleCompanionBtn) {
      els.toggleCompanionBtn.classList.toggle('is-active', next);
      els.toggleCompanionBtn.setAttribute('aria-expanded', String(next));
    }
    if (persist) writePref(STORAGE_KEYS.companionOpen, next ? '1' : '0');
    emitCompanionEvent('panel-toggle', { open: next });
    if (!next) {
      clearCollapsedCompanionIndicators();
    }
    const syncLayoutViewport = () => {
      const nextStageW = els.canvasStage ? (els.canvasStage.clientWidth || 0) : 0;
      if (nextStageW > 0) {
        const refPrevW = prevStageW || state.lastStageWidth || nextStageW;
        if (Math.abs(nextStageW - refPrevW) >= 4) {
          state.lastStageWidth = nextStageW;
          reframeBoardForStage({ mode: 'reflow', prevStageWidth: refPrevW });
        } else {
          state.lastStageWidth = nextStageW;
        }
      }
      repositionSpatialPins();
      repositionVisualCues();
      syncPhotoOverlays();
    };
    syncLayoutViewport();
    requestAnimationFrame(syncLayoutViewport);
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
      const fromAids = Boolean(els.aidsPopover && els.aidsPopover.contains(btn));
      selectTool(btn.dataset.tool, { togglePopover: true, anchorBtn: btn });
      if (fromAids) closeAidsMenu();
    });
    if (els.aidsMenuBtn && els.aidsPopover) {
      els.aidsMenuBtn.addEventListener('click', (evt) => {
        evt.stopPropagation();
        closeToolPopover();
        if (els.exportMenu && !els.exportMenu.hidden) {
          els.exportMenu.hidden = true;
          els.exportMenuBtn?.setAttribute('aria-expanded', 'false');
          els.exportMenuBtn?.closest('.wb-dropdown-wrap')?.classList.remove('is-open');
        }
        const willOpen = els.aidsPopover.hidden;
        els.aidsPopover.hidden = !willOpen;
        els.aidsMenuBtn.setAttribute('aria-expanded', String(willOpen));
      });
    }
    els.toolDock.addEventListener('contextmenu', (evt) => {
      const btn = evt.target.closest('button[data-tool]');
      if (!btn) return;
      evt.preventDefault();
      evt.stopPropagation();
      const toolKey = btn.dataset.tool;
      selectTool(toolKey);
      openToolPopover(toolKey, btn);
    });

    if (els.cyclePenBtn) {
      els.cyclePenBtn.addEventListener('click', (evt) => {
        evt.stopPropagation();
        closeAidsMenu();
        cyclePenTool(1, { showHud: true });
      });
    }
    if (els.currentPenPill) {
      els.currentPenPill.addEventListener('click', (evt) => {
        evt.stopPropagation();
        const targetTool = isPenCycleTool(state.activeTool)
          ? state.activeTool
          : (isPenCycleTool(state.lastPenTool) ? state.lastPenTool : 'pen-0');
        if (state.activeTool === targetTool && state.openPopoverTool === targetTool) {
          closeToolPopover();
          return;
        }
        selectTool(targetTool, { togglePopover: false, temporary: false, persistPen: true });
        openToolPopover(targetTool, els.currentPenPill);
      });
    }

    if (els.canvasStage) {
      const trackStagePointer = (evt) => {
        const rect = els.canvasStage.getBoundingClientRect();
        if (!rect || (!rect.width && !rect.height)) return;
        state.lastPointerStagePos = { x: evt.clientX - rect.left, y: evt.clientY - rect.top };
      };
      els.canvasStage.addEventListener('pointermove', trackStagePointer, { passive: true });
      els.canvasStage.addEventListener('pointerdown', trackStagePointer, { passive: true });
    }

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
      // #79 Part 3: 拖动期间仅做 O(1) 轻量 rAF 预览，不调 syncPopoverContents 隐藏面板/重建色板/写 localStorage
      if (state.sliderPreviewRaf) window.cancelAnimationFrame(state.sliderPreviewRaf);
      state.sliderPreviewRaf = window.requestAnimationFrame(() => {
        state.sliderPreviewRaf = 0;
        applyPenConfig(idx, { persist: false });
        updatePenSizeSliderPreviewLightweight(idx);
      });
    });
    els.popSizeSlider.addEventListener('change', () => {
      if (!state.openPopoverTool || !state.openPopoverTool.startsWith('pen-')) return;
      const idx = Number(state.openPopoverTool.slice(4));
      const cfg = state.penConfigs[idx];
      if (!cfg) return;
      cfg.thickness = Number(els.popSizeSlider.value) || 3;
      applyPenConfig(idx, { persist: true });
      syncPopoverContents(state.openPopoverTool);
    });
    els.popPen.querySelectorAll('[data-size-preset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (!state.openPopoverTool || !state.openPopoverTool.startsWith('pen-')) return;
        const idx = Number(state.openPopoverTool.slice(4));
        const cfg = state.penConfigs[idx];
        if (!cfg) return;
        cfg.thickness = cfg.presets[btn.dataset.sizePreset] || cfg.thickness;
        applyPenConfig(idx, { persist: true });
        syncPopoverContents(state.openPopoverTool);
      });
    });
    if (els.popNib) {
      els.popNib.addEventListener('click', (evt) => {
        const btn = evt.target.closest('button[data-nib]');
        if (!btn || !state.openPopoverTool || !state.openPopoverTool.startsWith('pen-')) return;
        const idx = Number(state.openPopoverTool.slice(4));
        const cfg = state.penConfigs[idx];
        if (!cfg || cfg.isHighlighter) return;
        const nib = btn.dataset.nib;
        if (!['fountain', 'ballpoint', 'marker'].includes(nib)) return;
        cfg.nib = nib;
        applyPenConfig(idx, { persist: true });
        syncPopoverContents(state.openPopoverTool);
      });
    }
    if (els.popLineStyle) {
      els.popLineStyle.addEventListener('click', (evt) => {
        const btn = evt.target.closest('button[data-line-style]');
        if (!btn || !state.openPopoverTool || !state.openPopoverTool.startsWith('pen-')) return;
        const idx = Number(state.openPopoverTool.slice(4));
        const cfg = state.penConfigs[idx];
        if (!cfg) return;
        cfg.dashed = btn.dataset.lineStyle === 'dashed';
        applyPenConfig(idx, { persist: true });
        syncPopoverContents(state.openPopoverTool);
      });
    }
    const handlePopShapeClick = (evt) => {
      const btn = evt.target.closest('button[data-shape]');
      if (!btn || !state.openPopoverTool || !state.openPopoverTool.startsWith('pen-')) return;
      const idx = Number(state.openPopoverTool.slice(4));
      const cfg = state.penConfigs[idx];
      if (!cfg) return;
      cfg.shape = btn.dataset.shape;
      applyPenConfig(idx);
      syncPopoverContents(state.openPopoverTool);
    };
    els.popShapes.addEventListener('click', handlePopShapeClick);
    if (els.popSolidShapes) {
      els.popSolidShapes.addEventListener('click', handlePopShapeClick);
    }
    els.popStabBtn.addEventListener('click', () => {
      if (!state.openPopoverTool || !state.openPopoverTool.startsWith('pen-')) return;
      const idx = Number(state.openPopoverTool.slice(4));
      const cfg = state.penConfigs[idx];
      if (!cfg) return;
      cfg.stabilization = !cfg.stabilization;
      applyPenConfig(idx, { persist: true });
      syncPopoverContents(state.openPopoverTool);
    });
    els.popAutoShapeBtn.addEventListener('click', () => {
      if (!state.openPopoverTool || !state.openPopoverTool.startsWith('pen-')) return;
      const idx = Number(state.openPopoverTool.slice(4));
      const cfg = state.penConfigs[idx];
      if (!cfg) return;
      cfg.autocorrect = !cfg.autocorrect;
      applyPenConfig(idx, { persist: true });
      syncPopoverContents(state.openPopoverTool);
    });
    if (els.popScratchBtn) {
      els.popScratchBtn.addEventListener('click', () => {
        if (!state.openPopoverTool || !state.openPopoverTool.startsWith('pen-')) return;
        const idx = Number(state.openPopoverTool.slice(4));
        const cfg = state.penConfigs[idx];
        if (!cfg) return;
        cfg.scratchErase = !cfg.scratchErase;
        applyPenConfig(idx, { persist: true });
        syncPopoverContents(state.openPopoverTool);
      });
    }
    if (els.popSnapBtn) {
      els.popSnapBtn.addEventListener('click', () => {
        if (!state.openPopoverTool || !state.openPopoverTool.startsWith('pen-')) return;
        const idx = Number(state.openPopoverTool.slice(4));
        const cfg = state.penConfigs[idx];
        if (!cfg) return;
        cfg.snapAnchors = !cfg.snapAnchors;
        applyPenConfig(idx, { persist: true });
        syncPopoverContents(state.openPopoverTool);
      });
    }
    if (els.popGridSnapBtn) {
      els.popGridSnapBtn.addEventListener('click', () => {
        state.gridSnap = !state.gridSnap;
        writePref(STORAGE_KEYS.gridSnap, state.gridSnap ? '1' : '0');
        if (state.openPopoverTool) syncPopoverContents(state.openPopoverTool);
        showToast(state.gridSnap ? '已开启格点吸附（按住 Alt 可临时跳过）' : '已关闭格点吸附', 'info', 1600);
      });
    }
    els.popPressureBtn.addEventListener('click', () => {
      if (!state.openPopoverTool || !state.openPopoverTool.startsWith('pen-')) return;
      const idx = Number(state.openPopoverTool.slice(4));
      const cfg = state.penConfigs[idx];
      if (!cfg) return;
      cfg.pressure = !cfg.pressure;
      applyPenConfig(idx, { persist: true });
      syncPopoverContents(state.openPopoverTool);
    });
    if (els.popVelocityPressureBtn) {
      els.popVelocityPressureBtn.addEventListener('click', () => {
        state.velocityPressure = !state.velocityPressure;
        writePref(STORAGE_KEYS.velocityPressure, state.velocityPressure ? '1' : '0');
        if (state.openPopoverTool) syncPopoverContents(state.openPopoverTool);
      });
    }
    if (els.popPressureCurve) {
      els.popPressureCurve.addEventListener('click', (evt) => {
        const btn = evt.target.closest('button[data-pressure-curve]');
        if (!btn) return;
        const curve = btn.dataset.pressureCurve;
        if (!['soft', 'standard', 'firm'].includes(curve)) return;
        state.pressureCurve = curve;
        writePref(STORAGE_KEYS.pressureCurve, curve);
        if (state.openPopoverTool) syncPopoverContents(state.openPopoverTool);
      });
    }
    if (els.popHoldDelay) {
      els.popHoldDelay.addEventListener('click', (evt) => {
        const btn = evt.target.closest('button[data-hold-ms]');
        if (!btn) return;
        const ms = Number(btn.dataset.holdMs);
        if (![500, 750, 1100].includes(ms)) return;
        state.holdDelayMs = ms;
        writePref(STORAGE_KEYS.holdDelayMs, String(ms));
        if (state.openPopoverTool) syncPopoverContents(state.openPopoverTool);
      });
    }
    if (els.popLaserMode) {
      els.popLaserMode.addEventListener('click', (evt) => {
        const btn = evt.target.closest('button[data-laser-mode]');
        if (!btn) return;
        state.laserConfig.mode = btn.dataset.laserMode;
        saveLaserConfig();
        syncPopoverContents('laser');
        ensureLaserLoop();
      });
    }
    if (els.rulerBtn) {
      els.rulerBtn.addEventListener('click', (evt) => {
        evt.stopPropagation();
        closeToolPopover();
        closeAidsMenu();
        toggleRuler();
      });
    }
    if (els.curtainBtn) {
      els.curtainBtn.addEventListener('click', (evt) => {
        evt.stopPropagation();
        closeToolPopover();
        closeAidsMenu();
        toggleCurtain();
      });
    }
    if (els.snapPill) {
      els.snapPill.addEventListener('pointerdown', (evt) => evt.stopPropagation());
      els.snapPill.addEventListener('contextmenu', (evt) => evt.preventDefault());
      els.snapPill.addEventListener('click', (evt) => {
        evt.stopPropagation();
        const btn = evt.target.closest('button[data-snap-action]');
        if (btn) applySnapPillAction(btn.dataset.snapAction);
      });
    }
    if (typeof bindMathPanelEvents === 'function') {
      bindMathPanelEvents();
    }
    if (typeof bindShapeParamCardEvents === 'function') {
      bindShapeParamCardEvents();
    }
    if (els.axesPrompt) {
      els.axesPrompt.addEventListener('pointerdown', (evt) => evt.stopPropagation());
      els.axesPrompt.addEventListener('contextmenu', (evt) => evt.preventDefault());
      els.axesPrompt.addEventListener('pointerenter', () => {
        if (state.axesPrompt) {
          state.axesPrompt.hovering = true;
          clearTimeout(state.axesPrompt.timer);
          state.axesPrompt.timer = null;
        }
      });
      els.axesPrompt.addEventListener('pointerleave', () => {
        if (state.axesPrompt) {
          state.axesPrompt.hovering = false;
          armAxesPromptAutoHide();
        }
      });
      els.axesPrompt.addEventListener('click', (evt) => {
        evt.stopPropagation();
        const btn = evt.target.closest('button[data-axes-action]');
        if (!btn) return;
        if (btn.dataset.axesAction === 'create') {
          confirmCreateAxesFromPrompt();
        } else if (btn.dataset.axesAction === 'dismiss') {
          dismissAxesPrompt({ remember: true });
        }
      });
    }
    if (els.stylusSettingsBtn) {
      els.stylusSettingsBtn.addEventListener('click', (evt) => {
        evt.stopPropagation();
        if (els.exportMenu) els.exportMenu.hidden = true;
        if (els.exportMenuBtn) {
          els.exportMenuBtn.setAttribute('aria-expanded', 'false');
          els.exportMenuBtn.closest('.wb-dropdown-wrap')?.classList.remove('is-open');
        }
        const targetPenKey = String(state.activeTool || '').startsWith('pen-') ? state.activeTool : 'pen-0';
        if (state.activeTool !== targetPenKey) selectTool(targetPenKey);
        const anchorBtn = els.toolDock?.querySelector(`button[data-tool="${targetPenKey}"]`);
        openToolPopover(targetPenKey, anchorBtn);
        if (els.stylusStatusBar && typeof els.stylusStatusBar.scrollIntoView === 'function') {
          els.stylusStatusBar.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        }
      });
    }
    if (typeof window !== 'undefined') {
      const syncExternalWbPrefs = () => {
        loadSavedPenConfigs();
    syncAllPenBarSamples();
    syncCurrentPenUI();
        for (let i = 0; i < state.penConfigs.length; i += 1) {
          applyPenConfig(i);
        }
        applyPaperStyle(readPref(STORAGE_KEYS.paperStyle, 'blank'), { persist: false, applyToEditor: true });
        applyPalmRejection(readPref(STORAGE_KEYS.palmReject, '0') === '1');
        if (state.openPopoverTool) syncPopoverContents(state.openPopoverTool);
      };
      window.addEventListener('storage', (evt) => {
        if (evt && evt.key && Object.values(STORAGE_KEYS).includes(evt.key)) {
          syncExternalWbPrefs();
        }
      });
      window.addEventListener('tug:whiteboard-settings-changed', syncExternalWbPrefs);
    }
    if (els.fitViewBtn) {
      els.fitViewBtn.addEventListener('click', () => {
        els.exportMenu.hidden = true;
        fitAllContentToView();
      });
    }
    if (els.shortcutsBtn) {
      els.shortcutsBtn.addEventListener('click', () => {
        els.exportMenu.hidden = true;
        toggleShortcutsModal(true);
      });
    }
    if (els.shortcutsCloseBtn) {
      els.shortcutsCloseBtn.addEventListener('click', () => toggleShortcutsModal(false));
    }
    if (els.shortcutsModal) {
      els.shortcutsModal.addEventListener('click', (evt) => {
        if (evt.target === els.shortcutsModal) toggleShortcutsModal(false);
      });
    }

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
      if (els.popEraserValue) els.popEraserValue.textContent = `${state.eraserConfig.thickness}px`;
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
      closeAidsMenu();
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
    let stylusBarrelPrevTool = null;
    let rightClickDownPt = null;
    els.canvasHost.addEventListener('pointerdown', (evt) => {
      if (state.activeTool === 'geo') return;
      state.lastPointerDownType = evt.pointerType || '';
      if (evt.pointerType === 'pen') {
        state.lastPenActivityAt = Date.now();
        if (state.penHover) state.penHover.lastSeenAt = state.lastPenActivityAt;
        clearPenHoverState({ markLeft: false, redraw: true });
        setInputMode('pen');
      } else if (evt.pointerType === 'mouse') {
        if (Date.now() - (state.lastPenActivityAt || 0) < 320) return;
        setInputMode('mouse');
      }
      if (els.canvasStage) {
        state.stagePointerRect = els.canvasStage.getBoundingClientRect();
      }
      if (state.editor?.viewport && window.jsdraw?.Vec2) {
        const sp = getCanvasHitPointFromClient(evt.clientX, evt.clientY);
        if (sp) {
          const cp = state.editor.viewport.screenToCanvas(window.jsdraw.Vec2.of(sp.x, sp.y));
          state.lastPointerCanvas = { x: cp.x, y: cp.y };
        }
      }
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
      emitCompanionEvent('close-popovers', {});
      hideAxesPrompt();

      // 框选白板公式模式：左键拉框截取引出识别
      if (state.axesSnip?.armed && evt.button === 0) {
        const sp = getCanvasHitPointFromClient(evt.clientX, evt.clientY);
        const stageRect = els.canvasStage?.getBoundingClientRect();
        if (sp && stageRect && state.editor?.viewport && window.jsdraw?.Vec2) {
          evt.stopPropagation();
          evt.preventDefault();
          const cp = state.editor.viewport.screenToCanvas(window.jsdraw.Vec2.of(sp.x, sp.y));
          const stPt = { x: evt.clientX - stageRect.left, y: evt.clientY - stageRect.top };
          state.axesSnip.dragging = true;
          state.axesSnip.pointerId = evt.pointerId;
          state.axesSnip.startStage = stPt;
          state.axesSnip.curStage = stPt;
          state.axesSnip.startCanvas = { x: cp.x, y: cp.y };
          state.axesSnip.curCanvas = { x: cp.x, y: cp.y };
          if (typeof ensureLaserLoop === 'function') ensureLaserLoop();
          return;
        }
      }

      // 右键按下：命中坐标系已落点时允许直接右键拖动挪点（松手未拖则弹菜单删此点）；否则命中规整图形/坐标系时截停画布平移
      if (evt.button === 2 && evt.pointerType !== 'pen') {
        rightClickDownPt = { x: evt.clientX, y: evt.clientY };
        const screenPt = getCanvasHitPointFromClient(evt.clientX, evt.clientY);
        if (screenPt && typeof hitTestAxesInteractive === 'function') {
          const ptHit = hitTestAxesInteractive(screenPt, { allowGrid: false, allowFeature: false, allowSegment: false });
          if (ptHit && ptHit.kind === 'point') {
            evt.stopPropagation();
            evt.preventDefault();
            beginAxesInteraction(evt, ptHit, 'move-point', { fromRight: true });
            return;
          }
        }
        const hit = screenPt ? findSnappedShapeAtScreenPoint(screenPt) : null;
        if (hit) {
          evt.stopPropagation();
          evt.preventDefault();
          beginShapeDrag(evt, hit, { mode: 'right' });
          return;
        }
        const hitImg = screenPt ? findStandaloneImageAtScreenPoint(screenPt) : null;
        if (hitImg) {
          evt.stopPropagation();
          evt.preventDefault();
          hideSnapPill();
          hideCardFigBar();
          hideCardResizeBar();
          beginImageMoveDrag(evt, hitImg, { mode: 'right' });
          return;
        }
        hideSnapPill();
      } else {
        rightClickDownPt = null;
        const penBlocked = isPenInputBlocked(evt);
        const pureMouseInteract = isMousePureInteractMode(evt);
        if (evt.button === 0 && !penBlocked) {
          // 方程标签拖拽优先于共享顶点/参数手柄/曲线整体拖动（仅鼠标、非笔模式）
          if (isParametricHandleMouseAllowed(evt)) {
            const eqLabelHit = hitEquationLabelAtClient(evt.clientX, evt.clientY);
            if (eqLabelHit) {
              evt.stopPropagation();
              evt.preventDefault();
              beginEquationLabelDrag(evt, eqLabelHit);
              return;
            }
          }
          const hitNode = hitSharedNodeAtClient(evt.clientX, evt.clientY);
          if (hitNode && evt.pointerType === 'mouse') {
            state.selectedSharedNodeId = hitNode.id;
            showSharedNodeSplitPill(hitNode.id);
          } else if (state.selectedSharedNodeId) {
            state.selectedSharedNodeId = null;
            hideSharedNodeSplitPill();
          }
          // 几何参数手柄（含圆最外侧半径点、圆心、坐标系原点/刻度/角点等）严格仅允许鼠标点击拖动
          const paramHit = isParametricHandleMouseAllowed(evt)
            ? hitParametricHandleAtClient(evt.clientX, evt.clientY)
            : null;
          if (paramHit) {
            evt.stopPropagation();
            evt.preventDefault();
            beginParametricHandleDrag(evt, paramHit.entry, paramHit.handle);
            return;
          }
          // 鼠标模式下坐标系整点落点、曲线特征点/交点落点、拖点连线与 Alt 挪点（手写笔彻底屏蔽）
          if (typeof isAxesMouseInteractionAllowed === 'function' && isAxesMouseInteractionAllowed(evt)) {
            const axScreenPt = getCanvasHitPointFromClient(evt.clientX, evt.clientY);
            const axHit = axScreenPt
              ? hitTestAxesInteractive(axScreenPt, { allowGrid: true, allowFeature: true, allowSegment: false })
              : null;
            if (axHit) {
              evt.stopPropagation();
              evt.preventDefault();
              hideSnapPill();
              if (axHit.kind === 'point') {
                beginAxesInteraction(evt, axHit, evt.altKey ? 'move-point' : 'connect', { fromRight: false });
              } else {
                beginAxesInteraction(evt, axHit, 'click-point', { fromRight: false });
              }
              return;
            }
          }
        }
        const movable = (!penBlocked && evt.button === 0 && state.activeTool !== 'select') ? getActiveMovableShapeEntry() : null;
        if (movable) {
          const screenPt = getCanvasHitPointFromClient(evt.clientX, evt.clientY);
          if (screenPt && isScreenPointOnShapeEntry(screenPt, movable)) {
            evt.stopPropagation();
            evt.preventDefault();
            state.activeParamShapeEntry = movable;
            beginShapeDrag(evt, movable, {
              mode: 'left',
              fromSnapPill: !state.armedShapeMoveEntry,
              fromArmedMove: Boolean(state.armedShapeMoveEntry),
            });
            return;
          }
        }
        if (!penBlocked && state.activeTool !== 'select' && evt.button === 0 && state.activeImageOverlay?.armedMove && state.activeImageOverlay.element) {
          const screenPt = getCanvasHitPointFromClient(evt.clientX, evt.clientY);
          const hitImg = screenPt ? findStandaloneImageAtScreenPoint(screenPt) : null;
          if (hitImg && hitImg === state.activeImageOverlay.element) {
            evt.stopPropagation();
            evt.preventDefault();
            beginImageMoveDrag(evt, hitImg, { mode: 'left', fromPill: true, fromArmedMove: true });
            return;
          }
        }
        // 鼠标纯交互模式（笔书写、鼠交互）：鼠标左键单击任意图形直接选中唤出控制柄并支持拖移，点空白处仅取消选中绝不落墨
        if (!penBlocked && pureMouseInteract && evt.button === 0) {
          const screenPt = getCanvasHitPointFromClient(evt.clientX, evt.clientY);
          const hitShape = screenPt ? findSnappedShapeAtScreenPoint(screenPt) : null;
          if (hitShape) {
            evt.stopPropagation();
            evt.preventDefault();
            hideSnapPill();
            hideCardFigBar();
            hideCardResizeBar();
            clearCanvasImageOverlay();
            state.activeParamShapeEntry = hitShape;
            beginShapeDrag(evt, hitShape, { mode: 'left', fromSnapPill: false, fromArmedMove: false });
            if (typeof ensureLaserLoop === 'function') ensureLaserLoop();
            return;
          }
          const hitImg = screenPt ? findStandaloneImageAtScreenPoint(screenPt) : null;
          if (hitImg) {
            evt.stopPropagation();
            evt.preventDefault();
            hideSnapPill();
            hideCardFigBar();
            hideCardResizeBar();
            selectCanvasImage(hitImg, { showPill: true, subtle: false, armedMove: true });
            beginImageMoveDrag(evt, hitImg, { mode: 'left', fromPill: true, fromArmedMove: true });
            return;
          }
          // 鼠标左键点在空白处：清空选中态并截停事件，不把鼠标当成画笔落墨
          evt.stopPropagation();
          evt.preventDefault();
          hideSnapPill();
          hideCardFigBar();
          hideCardResizeBar();
          clearCanvasImageOverlay();
          if (state.activeParamShapeEntry) {
            state.activeParamShapeEntry = null;
            if (typeof ensureLaserLoop === 'function') ensureLaserLoop();
          }
          return;
        }
        hideSnapPill();
        hideCardFigBar();
        hideCardResizeBar();
        if (state.activeImageOverlay?.showPill) {
          const screenPt = getCanvasHitPointFromClient(evt.clientX, evt.clientY);
          const hitImg = screenPt ? findStandaloneImageAtScreenPoint(screenPt) : null;
          if (!hitImg || hitImg !== state.activeImageOverlay.element) {
            clearCanvasImageOverlay();
          } else {
            // 在已选中的独立图片上直接落笔写字：收起操作胶囊，保留淡框方便画完再调
            selectCanvasImage(hitImg, { showPill: false, subtle: true, armedMove: false });
          }
        }
        if (evt.button === 0 && state.activeTool === 'select') {
          state.selectClickDown = { clientX: evt.clientX, clientY: evt.clientY, pointerId: evt.pointerId };
        } else {
          state.selectClickDown = null;
        }
        if (
          evt.button === 0 &&
          (String(state.activeTool || '').startsWith('pen-') || state.activeTool === 'eraser' || state.activeTool === 'laser')
        ) {
          els.canvasStage?.classList.add('is-ink-drawing');
          state.isStrokeActive = true;
        }
      }

      // 数位笔侧键（barrel button，兼容压下笔尖同时按侧键的位掩码 buttons & 2）与尾部橡皮擦（buttons & 32）
      if (
        evt.pointerType === 'pen' &&
        ((evt.buttons & 2) !== 0 || (evt.buttons & 32) !== 0 || evt.button === 5) &&
        String(state.activeTool || '').startsWith('pen-')
      ) {
        stylusBarrelPrevTool = state.activeTool;
        selectTool('eraser');
      }
    }, true);

    // 右键画布上的规整图形/坐标系时弹出微调胶囊（拖动位置 / 虚线 / 加箭头 / 半虚线 / 还原手绘）；若命中题卡配图或独立照片则弹出照片缩放条
    els.canvasHost.addEventListener('contextmenu', (evt) => {
      const downPt = rightClickDownPt;
      rightClickDownPt = null;
      evt.preventDefault();
      if (state.activeTool === 'geo') {
        hideSnapPill();
        return;
      }
      if (Date.now() < (state.suppressContextMenuUntil || 0)) {
        evt.stopPropagation();
        return;
      }
      if (state.shapeDrag?.active && state.shapeDrag.mode === 'right' && state.shapeDrag.moved) {
        evt.stopPropagation();
        return;
      }
      if (state.imageDrag?.active && state.imageDrag.mode === 'right' && state.imageDrag.moved) {
        evt.stopPropagation();
        return;
      }
      if (downPt && Math.hypot(evt.clientX - downPt.x, evt.clientY - downPt.y) > 16) {
        return;
      }
      if (!els.canvasStage) return;
      const renderArea = els.canvasHost.querySelector('.imageEditorRenderArea');
      const hitRect = (renderArea || els.canvasStage).getBoundingClientRect();
      const stageRect = els.canvasStage.getBoundingClientRect();
      const screenPt = { x: evt.clientX - hitRect.left, y: evt.clientY - hitRect.top };
      const anchorScreen = { x: evt.clientX - stageRect.left, y: evt.clientY - stageRect.top };
      let hit = findSnappedShapeAtScreenPoint(screenPt);
      let axesHitMeta = null;
      if (typeof hitTestAxesInteractive === 'function') {
        const axHit = hitTestAxesInteractive(screenPt, { allowGrid: false, allowFeature: false, allowSegment: true });
        if (axHit && (axHit.kind === 'point' || axHit.kind === 'segment')) {
          hit = axHit.entry;
          axesHitMeta = {
            entryId: axHit.entry.element?.getId?.() || '',
            pointId: axHit.kind === 'point' ? axHit.point.id : null,
            segmentId: axHit.kind === 'segment' ? axHit.segment.id : null,
          };
        }
      }
      if (!hit && typeof findAxesContainingScreenPoint === 'function') {
        hit = findAxesContainingScreenPoint(screenPt);
      }
      state.axesContextTarget = axesHitMeta;
      if (hit) {
        evt.stopPropagation();
        closeToolPopover();
        emitCompanionEvent('close-popovers', {});
        hideCardFigBar();
        hideCardResizeBar();
        clearCanvasImageOverlay();
        showSnapPill(hit, { anchorScreen });
      } else {
        hideSnapPill();
        const hitImg = findStandaloneImageAtScreenPoint(screenPt);
        if (hitImg) {
          evt.stopPropagation();
          closeToolPopover();
          emitCompanionEvent('close-popovers', {});
          selectCanvasImage(hitImg, { showPill: true, subtle: false, armedMove: false });
          return;
        }
        const hitCardFig = getLiveQuestionFigureElements().length === 0 ? findCardFigureAtStagePoint(anchorScreen) : null;
        if (hitCardFig) {
          evt.stopPropagation();
          closeToolPopover();
          emitCompanionEvent('close-popovers', {});
          openCardFigBar(hitCardFig.hitFigureIdx);
        } else {
          hideCardFigBar();
        }
      }
    }, true);

    els.canvasHost.addEventListener('pointermove', (evt) => {
      if (evt.pointerType === 'pen') {
        state.lastPenActivityAt = Date.now();
        if (state.penHover) state.penHover.lastSeenAt = state.lastPenActivityAt;
        clearPenHoverState({ markLeft: false, redraw: true });
        setInputMode('pen');
      } else if (evt.pointerType === 'mouse') {
        if (Date.now() - (state.lastPenActivityAt || 0) < 320) return;
        setInputMode('mouse');
      }
      if (els.canvasStage && !state.stagePointerRect) {
        state.stagePointerRect = els.canvasStage.getBoundingClientRect();
      }
      if (state.editor?.viewport && window.jsdraw?.Vec2) {
        const sp = getCanvasHitPointFromClient(evt.clientX, evt.clientY);
        if (sp) {
          const cp = state.editor.viewport.screenToCanvas(window.jsdraw.Vec2.of(sp.x, sp.y));
          state.lastPointerCanvas = { x: cp.x, y: cp.y };
        }
      }
      if (state.paramHandleDrag?.active || state.shapeDrag?.active || state.imageDrag?.active || state.cardFigDrag?.active || state.cardResizeDrag?.active || state.eqLabelDrag?.active) return;
      if (evt.buttons === 0) {
        if (evt.pointerType === 'pen') {
          updatePenHoverFromEvent(evt);
        }
        const isPenHover = evt.pointerType === 'pen' || state.inputMode === 'pen';
        const paramHover = isParametricHandleMouseAllowed(evt) && Boolean(hitParametricHandleAtClient(evt.clientX, evt.clientY));
        const eqLabelHover = !paramHover && isParametricHandleMouseAllowed(evt) && Boolean(hitEquationLabelAtClient(evt.clientX, evt.clientY));
        els.canvasStage?.classList.toggle('is-param-handle-hover', paramHover);
        els.canvasStage?.classList.toggle('is-eq-label-hover', eqLabelHover);
        const screenPt = getCanvasHitPointFromClient(evt.clientX, evt.clientY);
        const movable = getActiveMovableShapeEntry();
        let moveHover = false;
        if (!isPenHover && movable && screenPt && isScreenPointOnShapeEntry(screenPt, movable)) {
          moveHover = true;
        }
        // 鼠标模式下坐标系整点/特征点/落点/连线悬停提示（数位笔模式彻底屏蔽）
        let nextAxesHover = null;
        if (!paramHover && !moveHover && screenPt && typeof isAxesMouseInteractionAllowed === 'function' && isAxesMouseInteractionAllowed(evt)) {
          nextAxesHover = hitTestAxesInteractive(screenPt, { allowGrid: true, allowFeature: true, allowSegment: true });
        }
        // 鼠标纯交互模式下悬停到任意规整图形（且未命中坐标系落点/整点）时显示可移动/选中光标
        if (!isPenHover && !paramHover && !moveHover && !nextAxesHover && isMousePureInteractMode(evt) && screenPt) {
          if (findSnappedShapeAtScreenPoint(screenPt)) {
            moveHover = true;
          }
        }
        if (state.activeTool !== 'select' && screenPt) {
          if (isPenHover) {
            if (state.activeImageOverlay?.subtle && !state.activeImageOverlay?.showPill) {
              clearCanvasImageOverlay();
            }
          } else {
            const hitImg = findStandaloneImageAtScreenPoint(screenPt);
            if (state.activeImageOverlay?.armedMove && hitImg === state.activeImageOverlay.element) {
              moveHover = true;
            }
            if (!state.activeImageOverlay || !state.activeImageOverlay.showPill) {
              if (hitImg) {
                if (!state.activeImageOverlay || state.activeImageOverlay.element !== hitImg) {
                  selectCanvasImage(hitImg, { showPill: false, subtle: true, armedMove: false });
                }
              } else if (state.activeImageOverlay?.subtle) {
                clearCanvasImageOverlay();
              }
            }
          }
        }
        if (moveHover !== Boolean(els.canvasStage?.classList?.contains?.('is-shape-move-hover'))) {
          setShapeMoveHover(moveHover);
        }
        const prevH = state.axesHover;
        const hoverChanged = Boolean(prevH) !== Boolean(nextAxesHover)
          || (prevH && nextAxesHover && (
            prevH.kind !== nextAxesHover.kind
            || prevH.entry !== nextAxesHover.entry
            || prevH.gx !== nextAxesHover.gx
            || prevH.gy !== nextAxesHover.gy
            || prevH.point?.id !== nextAxesHover.point?.id
            || prevH.segment?.id !== nextAxesHover.segment?.id
          ));
        if (hoverChanged) {
          state.axesHover = nextAxesHover;
          els.canvasStage?.classList.toggle(
            'is-axes-interactive-hover',
            Boolean(nextAxesHover && (nextAxesHover.kind === 'grid' || nextAxesHover.kind === 'feature' || nextAxesHover.kind === 'point')),
          );
          if (typeof ensureLaserLoop === 'function') ensureLaserLoop();
        }
      }
      if (!state.activePenRawMove || !els.canvasStage) return;
      const rect = state.stagePointerRect || els.canvasStage.getBoundingClientRect();
      state.activePenRawMove({ x: evt.clientX - rect.left, y: evt.clientY - rect.top });
    }, { passive: true });

    els.canvasHost.addEventListener('pointerleave', () => {
      clearPenHoverState({ markLeft: true, redraw: true });
      if (state.axesHover) {
        state.axesHover = null;
        els.canvasStage?.classList.remove('is-axes-interactive-hover');
        if (typeof ensureLaserLoop === 'function') ensureLaserLoop();
      }
    });

    window.addEventListener('pointermove', (evt) => {
      if (state.axesSnip?.dragging && evt.pointerId === state.axesSnip.pointerId) {
        evt.preventDefault();
        evt.stopPropagation();
        const sp = getCanvasHitPointFromClient(evt.clientX, evt.clientY);
        const stageRect = els.canvasStage?.getBoundingClientRect();
        if (sp && stageRect && state.editor?.viewport && window.jsdraw?.Vec2) {
          const cp = state.editor.viewport.screenToCanvas(window.jsdraw.Vec2.of(sp.x, sp.y));
          state.axesSnip.curStage = { x: evt.clientX - stageRect.left, y: evt.clientY - stageRect.top };
          state.axesSnip.curCanvas = { x: cp.x, y: cp.y };
          if (typeof ensureLaserLoop === 'function') ensureLaserLoop();
        }
        return;
      }
      if (state.axesInteraction?.active && evt.pointerId === state.axesInteraction.pointerId) {
        evt.preventDefault();
        evt.stopPropagation();
        updateAxesInteraction(evt);
        return;
      }
      if (state.cardResizeDrag?.active && evt.pointerId === state.cardResizeDrag.pointerId) {
        evt.preventDefault();
        evt.stopPropagation();
        updateCardResizeDrag(evt);
        return;
      }
      if (state.cardFigDrag?.active && evt.pointerId === state.cardFigDrag.pointerId) {
        evt.preventDefault();
        evt.stopPropagation();
        const drag = state.cardFigDrag;
        const dx = evt.clientX - drag.startClientX;
        const dy = evt.clientY - drag.startClientY;
        if (!drag.moved && Math.hypot(dx, dy) < 4) return;
        if (!drag.moved) {
          drag.moved = true;
          hideCardFigBar();
          if (els.cardFigHandle) els.cardFigHandle.hidden = true;
        }
        const deltaScreen = Math.abs(dx) >= Math.abs(dy * 0.85)
          ? dx
          : dy * Math.max(0.6, Math.min(2.2, drag.aspect));
        const nextFigW = Math.round(
          Math.max(drag.minW, Math.min(drag.maxW, drag.startFigW + deltaScreen / Math.max(0.25, drag.vpScale))),
        );
        drag.targetFigW = nextFigW;
        const previewW = nextFigW * drag.vpScale;
        const previewH = (nextFigW / Math.max(0.35, drag.aspect)) * drag.vpScale;
        const willStack = !drag.isImageOnly && nextFigW > CARD_FIGURE_ROW_MAX;
        const badgeText = willStack && drag.startLayoutMode === 'row'
          ? `${nextFigW}px · 下方大图`
          : `${nextFigW}px`;
        showPhotoResizePreview(
          {
            x: drag.startFigScreen.x,
            y: drag.startFigScreen.y,
            w: previewW,
            h: previewH,
          },
          badgeText,
        );
        return;
      }
      if (state.imageDrag?.active && evt.pointerId === state.imageDrag.pointerId) {
        evt.preventDefault();
        evt.stopPropagation();
        updateImageDrag(evt);
        return;
      }
      if (state.paramHandleDrag?.active && evt.pointerId === state.paramHandleDrag.pointerId) {
        evt.preventDefault();
        evt.stopPropagation();
        updateParametricHandleDrag(evt);
        return;
      }
      if (state.shapeDrag?.active && evt.pointerId === state.shapeDrag.pointerId) {
        evt.preventDefault();
        evt.stopPropagation();
        updateShapeDrag(evt);
      }
    }, true);

    window.addEventListener('pointercancel', (evt) => {
      els.canvasStage?.classList.remove('is-ink-drawing');
      state.isStrokeActive = false;
      state.stagePointerRect = null;
      state.selectClickDown = null;
      if (state.axesSnip?.dragging && evt.pointerId === state.axesSnip.pointerId) {
        cancelAxesFormulaSnip();
      }
      if (state.axesInteraction?.active && evt.pointerId === state.axesInteraction.pointerId) {
        cancelAxesInteraction();
      }
      if (state.cardResizeDrag?.active && evt.pointerId === state.cardResizeDrag.pointerId) {
        cancelCardResizeDrag();
      }
      if (state.cardFigDrag?.active && evt.pointerId === state.cardFigDrag.pointerId) {
        cancelCardFigDrag();
      }
      if (state.imageDrag?.active && evt.pointerId === state.imageDrag.pointerId) {
        cancelImageDrag();
      }
      if (state.paramHandleDrag?.active && evt.pointerId === state.paramHandleDrag.pointerId) {
        cancelParametricHandleDrag();
      }
      if (state.shapeDrag?.active && evt.pointerId === state.shapeDrag.pointerId) {
        cancelShapeDrag();
      }
      if (stylusBarrelPrevTool) {
        const restore = stylusBarrelPrevTool;
        stylusBarrelPrevTool = null;
        selectTool(restore);
      }
      if (state.pendingPenSwitch) {
        queueMicrotask(() => flushPendingPenCycle());
      }
    }, true);

    window.addEventListener('pointerup', (evt) => {
      els.canvasStage?.classList.remove('is-ink-drawing');
      const hadPendingPenSwitch = Boolean(state.pendingPenSwitch);
      state.isStrokeActive = false;
      state.stagePointerRect = null;
      if (evt.pointerType === 'pen' && state.penHover) {
        state.penHover.lastSeenAt = Date.now();
      }
      if (hadPendingPenSwitch) {
        // 延后到当前抬笔事件被 js-draw 完成提交后再切换笔，保证这一笔完整使用原来的笔
        setTimeout(() => flushPendingPenCycle(), 0);
      }
      if (state.axesSnip?.dragging && evt.pointerId === state.axesSnip.pointerId) {
        finishAxesFormulaSnip();
        return;
      }
      if (state.axesInteraction?.active && evt.pointerId === state.axesInteraction.pointerId) {
        if (state.axesInteraction.moved && state.axesInteraction.fromRight) {
          rightClickDownPt = null;
        }
        finishAxesInteraction(evt);
        return;
      }
      if (state.cardResizeDrag?.active && evt.pointerId === state.cardResizeDrag.pointerId) {
        finishCardResizeDrag(evt);
        return;
      }
      if (state.cardFigDrag?.active && evt.pointerId === state.cardFigDrag.pointerId) {
        const drag = state.cardFigDrag;
        const moved = drag.moved;
        const targetFigW = drag.targetFigW;
        drag.active = false;
        drag.pointerId = null;
        drag.moved = false;
        hidePhotoResizePreview();
        state.suppressPhotoOutsideClickUntil = Date.now() + 280;
        if (moved) {
          void resizeQuestionCardFigure(targetFigW);
        } else if (state.cardFigBarOpen) {
          hideCardFigBar();
        } else {
          openCardFigBar(0);
        }
        return;
      }
      if (state.imageDrag?.active && evt.pointerId === state.imageDrag.pointerId) {
        if (state.imageDrag.moved) {
          rightClickDownPt = null;
        }
        finishImageDrag(evt);
        return;
      }
      if (state.paramHandleDrag?.active && evt.pointerId === state.paramHandleDrag.pointerId) {
        finishParametricHandleDrag();
        return;
      }
      if (state.shapeDrag?.active && evt.pointerId === state.shapeDrag.pointerId) {
        if (state.shapeDrag.moved) {
          rightClickDownPt = null;
        }
        finishShapeDrag(evt);
      }
      if (stylusBarrelPrevTool) {
        const restore = stylusBarrelPrevTool;
        stylusBarrelPrevTool = null;
        selectTool(restore);
      }
      if (state.activeTool === 'select') {
        patchActiveLassoSelectionBox();
        const down = state.selectClickDown;
        state.selectClickDown = null;
        if (
          down &&
          down.pointerId === evt.pointerId &&
          Math.hypot(evt.clientX - down.clientX, evt.clientY - down.clientY) <= 6
        ) {
          const screenPt = getCanvasHitPointFromClient(evt.clientX, evt.clientY);
          setTimeout(() => {
            if (state.activeTool !== 'select') return;
            if (getActiveSelectedElements().length === 0 && screenPt) {
              const hitImg = findAnyCanvasImageAtScreenPoint(screenPt);
              if (hitImg && typeof state.tools.select?.setSelection === 'function') {
                state.tools.select.setSelection([hitImg]);
              }
            }
            syncLassoMagicBar();
          }, 25);
        } else {
          setTimeout(() => syncLassoMagicBar(), 30);
        }
      }
    }, true);

    window.addEventListener('copy', (evt) => {
      if (isEditableTarget(evt.target) || isEditableTarget(document.activeElement)) return;
      const elems = getActiveSelectedElements();
      if (!elems.length) return;
      if (copyElementsToCanvasClipboard(elems)) {
        evt.preventDefault();
        try {
          evt.clipboardData?.setData('application/x-tiyouju-wb', String(state.canvasClipboard.copiedAt));
          evt.clipboardData?.setData('text/plain', '');
        } catch (_) {}
      }
    }, true);

    window.addEventListener('paste', (evt) => {
      if (isEditableTarget(evt.target) || isEditableTarget(document.activeElement)) return;
      const dt = evt.clipboardData;
      const types = dt && dt.types ? Array.from(dt.types) : [];
      if (types.includes('application/x-tiyouju-wb') && state.canvasClipboard?.elements?.length) {
        evt.preventDefault();
        evt.stopPropagation();
        pasteCanvasClipboardAt();
        return;
      }
      const items = dt && dt.items;
      if (items && items.length) {
        for (const item of items) {
          if (item.type && item.type.startsWith('image/')) {
            const file = item.getAsFile();
            if (!file) continue;
            evt.preventDefault();
            evt.stopPropagation();
            const reader = new FileReader();
            reader.onload = () => {
              if (typeof reader.result === 'string') {
                void insertImageUrlOntoCanvas(reader.result, '粘贴图片');
              }
            };
            reader.readAsDataURL(file);
            return;
          }
        }
      }
      if (state.canvasClipboard?.elements?.length) {
        evt.preventDefault();
        evt.stopPropagation();
        pasteCanvasClipboardAt();
      }
    }, true);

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

    if (els.mouseInteractBtn) {
      els.mouseInteractBtn.addEventListener('click', () => {
        applyMouseInteractOnly(!state.mouseInteractOnly, { persist: true });
        showToast(
          state.mouseInteractOnly
            ? '已开启「鼠标仅交互」：手写笔专注书写，鼠标仅点击与拖动交互'
            : '已关闭「鼠标仅交互」：鼠标与手写笔均可书写',
          'info',
          2400,
        );
      });
    }

    // 在舞台外缘也轻嗅探数位笔靠近，确保拿起笔的第一毫秒即切入纯粹画纸模式
    document.addEventListener('pointermove', (evt) => {
      if (evt.pointerType === 'pen') {
        state.lastPenActivityAt = Date.now();
        setInputMode('pen');
      } else if (evt.pointerType === 'mouse' && state.inputMode === 'pen') {
        if (Date.now() - (state.lastPenActivityAt || 0) >= 320) {
          setInputMode('mouse');
        }
      }
    }, { passive: true });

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
      closeAidsMenu();
      emitCompanionEvent('close-popovers', {});
      const willOpen = els.exportMenu.hidden;
      els.exportMenu.hidden = !willOpen;
      els.exportMenuBtn.setAttribute('aria-expanded', String(willOpen));
      els.exportMenuBtn.closest('.wb-dropdown-wrap')?.classList.toggle('is-open', willOpen);
    });
    document.addEventListener('click', (evt) => {
      closeToolPopover();
      if (!els.aidsMenuWrap || !(evt.target instanceof Node) || !els.aidsMenuWrap.contains(evt.target)) {
        closeAidsMenu();
      }
      const inCanvas = Boolean(els.canvasHost && evt.target instanceof Node && els.canvasHost.contains(evt.target));
      hideSnapPill({ keepArmedMove: inCanvas });
      if (!els.axesPrompt || !(evt.target instanceof Node) || !els.axesPrompt.contains(evt.target)) {
        hideAxesPrompt();
      }
      const inPhotoUi =
        evt.target instanceof Node &&
        Boolean(
          (els.cardResizeHandle && els.cardResizeHandle.contains(evt.target)) ||
          (els.cardResizeBar && els.cardResizeBar.contains(evt.target)) ||
          (els.cardFigHandle && els.cardFigHandle.contains(evt.target)) ||
          (els.cardFigBar && els.cardFigBar.contains(evt.target)) ||
          (els.imageFrame && els.imageFrame.contains(evt.target)) ||
          (els.imagePill && els.imagePill.contains(evt.target)),
        );
      if (!inPhotoUi && !inCanvas && Date.now() >= (state.suppressPhotoOutsideClickUntil || 0)) {
        hideCardResizeBar();
        hideCardFigBar();
        clearCanvasImageOverlay();
      }
      if (!els.exportMenu.hidden) {
        els.exportMenu.hidden = true;
        els.exportMenuBtn.setAttribute('aria-expanded', 'false');
        els.exportMenuBtn.closest('.wb-dropdown-wrap')?.classList.remove('is-open');
      }
      emitCompanionEvent('close-popovers', {});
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
    if (els.lanNewDraftBtn) {
      els.lanNewDraftBtn.addEventListener('click', () => {
        if (!isLanWriteEnabled()) return;
        void openOrCreateForQuestion(state.board?.publication_id || null, { forceNew: true });
      });
    }
    els.deleteBoardBtn.addEventListener('click', () => {
      els.exportMenu.hidden = true;
      void deleteCurrentBoard();
    });

    els.toggleCompanionBtn.addEventListener('click', () => toggleCompanionPanel());

    window.addEventListener('tug:companion-settings-changed', () => {
      void refreshCompanionApiStatus();
    });
    window.addEventListener('tug:plugins-changed', () => {
      void refreshCompanionApiStatus();
    });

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

    setupLegacyJournalUI();

    const releaseTempHoldTool = ({ force = false } = {}) => {
      const kh = state.keyHold;
      if (!kh.tempTool || !kh.prevTool) {
        kh.tempTool = null;
        kh.prevTool = null;
        kh.holdKey = null;
        return;
      }
      const heldMs = Date.now() - (kh.holdStartedAt || 0);
      const isSpace = kh.holdKey === ' ';
      const shouldBounceBack = force || isSpace || heldMs >= 230;
      const restore = kh.prevTool;
      const stayedTool = kh.tempTool;
      kh.tempTool = null;
      kh.prevTool = null;
      kh.holdKey = null;
      kh.holdStartedAt = 0;
      if (shouldBounceBack) {
        selectTool(restore, { temporary: false, persistPen: false });
      } else if (isPenCycleTool(stayedTool) && state.activeTool === stayedTool) {
        // 轻点 L 转为常驻激光，此时才记入 lastPenTool 并持久化
        state.lastPenTool = stayedTool;
        writePref(STORAGE_KEYS.activePenTool, stayedTool);
        syncCurrentPenUI();
      }
    };

    document.addEventListener('keydown', (evt) => {
      if (evt.isComposing || evt.keyCode === 229) return;
      if (evt.key === 'Shift') {
        state.keyHold.shift = true;
        if (state.axesInteraction?.active && typeof ensureLaserLoop === 'function') ensureLaserLoop();
      }
      if (evt.key === 'Alt') state.keyHold.alt = true;
      if ((evt.ctrlKey || evt.metaKey) && evt.key.toLowerCase() === 's') {
        evt.preventDefault();
        evt.stopPropagation();
        void saveCurrentBoard({ silent: false });
        return;
      }
      if (evt.key === 'Escape') {
        if (state.selectedSharedNodeId) {
          state.selectedSharedNodeId = null;
          hideSharedNodeSplitPill();
        }
        toggleShortcutsModal(false);
        closeToolPopover();
        cancelParametricHandleDrag();
        state.activeParamShapeEntry = null;
        cancelShapeDrag();
        clearArmedShapeMove();
        cancelPhotoManipulations();
        hideCardResizeBar();
        hideCardFigBar();
        clearCanvasImageOverlay();
        hideAxesPrompt();
        hideSnapPill();
        if (typeof cancelAxesFormulaSnip === 'function') cancelAxesFormulaSnip();
        if (typeof cancelAxesInteraction === 'function') cancelAxesInteraction();
        if (typeof closeMathPanel === 'function') closeMathPanel();
        if (typeof closeShapeParamCard === 'function') closeShapeParamCard();
        closeAidsMenu();
        emitCompanionEvent('escape', {});
        if (!els.exportMenu.hidden) {
          els.exportMenu.hidden = true;
          els.exportMenuBtn.setAttribute('aria-expanded', 'false');
          els.exportMenuBtn.closest('.wb-dropdown-wrap')?.classList.remove('is-open');
        }
        return;
      }
      if (isEditableTarget(evt.target) || isEditableTarget(document.activeElement)) return;

      const hasBlockingWhiteboardOverlay = () => {
        if (els.shortcutsModal && !els.shortcutsModal.hidden) return true;
        if (els.toolPopover && !els.toolPopover.hidden) return true;
        if (els.aidsPopover && !els.aidsPopover.hidden) return true;
        if (els.exportMenu && !els.exportMenu.hidden) return true;
        const overlayCheck = { blocked: false };
        emitCompanionEvent('has-blocking-overlay', overlayCheck);
        if (overlayCheck.blocked) return true;
        return Boolean(document.querySelector('[role="dialog"]:not([hidden]), dialog[open]'));
      };
      const triggerCompanionTipShortcut = (action) => {
        const evtObj = { action, consumed: false };
        emitCompanionEvent('tip-shortcut', evtObj);
        return Boolean(evtObj.consumed);
      };

      const consume = () => {
        evt.preventDefault();
        evt.stopPropagation();
      };

      // Delete / Backspace 删除当前套索选区或已选中的独立照片
      if (evt.key === 'Delete' || evt.key === 'Backspace') {
        if (state.activeTool === 'select') {
          const elems = getActiveSelectedElements();
          if (elems.length && state.editor && window.jsdraw?.Erase) {
            consume();
            state.editor.dispatch(new window.jsdraw.Erase(elems));
            state.tools.select?.clearSelection?.();
            hideLassoMagicBar();
            return;
          }
        } else if (
          state.activeImageOverlay?.showPill &&
          state.activeImageOverlay.element &&
          state.editor &&
          window.jsdraw?.Erase
        ) {
          consume();
          const targetEl = state.activeImageOverlay.element;
          state.suppressStrokeTelemetry = true;
          try {
            state.editor.dispatch(new window.jsdraw.Erase([targetEl]));
          } finally {
            state.suppressStrokeTelemetry = false;
          }
          clearCanvasImageOverlay();
          showToast('已删除图片（Ctrl+Z 可恢复）', 'info', 1800);
          return;
        }
      }

      // #86: 套索选区 Ctrl+C / Ctrl+X / Ctrl+D 与 Ctrl+0 适应视野
      if ((evt.ctrlKey || evt.metaKey) && !evt.altKey && !evt.shiftKey) {
        const ctrlKey = evt.key.toLowerCase();
        if (ctrlKey === '0') {
          consume();
          fitAllContentToView({ fromShortcut: true });
          return;
        }
        if (ctrlKey === 'c') {
          const elems = getActiveSelectedElements();
          if (elems.length) {
            consume();
            copyElementsToCanvasClipboard(elems);
            return;
          }
        }
        if (ctrlKey === 'x') {
          const elems = getActiveSelectedElements();
          if (elems.length && state.editor && window.jsdraw?.Erase) {
            consume();
            if (copyElementsToCanvasClipboard(elems)) {
              state.editor.dispatch(new window.jsdraw.Erase(elems));
              state.tools.select?.clearSelection?.();
              hideLassoMagicBar();
              showToast(`已剪切 ${elems.length} 项，按 Ctrl+V 粘贴`, 'info', 1800);
            }
            return;
          }
        }
        if (ctrlKey === 'd') {
          const elems = getActiveSelectedElements();
          if (elems.length) {
            consume();
            duplicateSelectedElementsOffset(elems);
            return;
          }
        }
      }

      if (!evt.ctrlKey && !evt.metaKey && !evt.altKey) {
        if (evt.key === '?' || (evt.shiftKey && evt.key === '/')) {
          consume();
          toggleShortcutsModal();
          return;
        }
        if (evt.key === ' ' && !evt.repeat) {
          consume();
          if (state.activeTool !== 'pan' && !state.keyHold.tempTool) {
            state.keyHold.prevTool = state.activeTool;
            state.keyHold.tempTool = 'pan';
            state.keyHold.holdKey = ' ';
            state.keyHold.holdStartedAt = Date.now();
            selectTool('pan', { temporary: true });
          }
          return;
        }
        const lower = evt.key.toLowerCase();
        if (lower === 'x') {
          consume();
          cyclePenTool(evt.shiftKey ? -1 : 1, { showHud: true });
          return;
        }
        if (lower === '1') { consume(); selectTool('pen-0', { announce: true }); return; }
        if (lower === '2') { consume(); selectTool('pen-1', { announce: true }); return; }
        if (lower === '3') { consume(); selectTool('pen-2', { announce: true }); return; }
        if (lower === '4') { consume(); selectTool('pen-3', { announce: true }); return; }
        if (lower === '5') { consume(); selectTool('pen-4', { announce: true }); return; }
        if ((lower === 'l' || lower === 'e') && !evt.repeat) {
          consume();
          const targetTool = lower === 'l' ? 'laser' : 'eraser';
          if (state.activeTool !== targetTool && !state.keyHold.tempTool) {
            state.keyHold.prevTool = state.activeTool;
            state.keyHold.tempTool = targetTool;
            state.keyHold.holdKey = lower;
            state.keyHold.holdStartedAt = Date.now();
          }
          selectTool(targetTool, { temporary: true });
          return;
        }
        if (lower === 's') { consume(); selectTool('select'); return; }
        if (lower === 'i') { consume(); selectTool('space'); return; }
        if (lower === 't') { consume(); selectTool('text'); return; }
        if (lower === 'h') { consume(); selectTool('pan'); return; }
        if (lower === 'd') { consume(); toggleActivePenDashed(); return; }
        if (lower === '[') { consume(); adjustActivePenThickness(-1); return; }
        if (lower === ']') { consume(); adjustActivePenThickness(1); return; }
        if (lower === 'r') { consume(); toggleRuler(); return; }
        if (lower === 'm') { consume(); toggleCurtain(); return; }
        if ((lower === 'q' || lower === 'w') && !evt.repeat && !evt.shiftKey && !hasBlockingWhiteboardOverlay()) {
          if (triggerCompanionTipShortcut(lower === 'q' ? 'primary' : 'later')) {
            consume();
            return;
          }
        }
        if (lower === 'c' && state.companionPluginActive) {
          consume();
          emitCompanionEvent('focus-ask', {});
          return;
        }
      }
      const isPrevQuestionKey =
        ((evt.ctrlKey || evt.metaKey) && !evt.altKey && !evt.shiftKey && (evt.key === 'PageUp' || evt.key === 'ArrowLeft' || evt.key === ',')) ||
        (!evt.ctrlKey && !evt.metaKey && evt.altKey && !evt.shiftKey && (evt.key === 'ArrowLeft' || evt.key === 'ArrowUp')) ||
        ((evt.ctrlKey || evt.metaKey) && evt.altKey && !evt.shiftKey && evt.key === 'ArrowUp');
      const isNextQuestionKey =
        ((evt.ctrlKey || evt.metaKey) && !evt.altKey && !evt.shiftKey && (evt.key === 'PageDown' || evt.key === 'ArrowRight' || evt.key === '.')) ||
        (!evt.ctrlKey && !evt.metaKey && evt.altKey && !evt.shiftKey && (evt.key === 'ArrowRight' || evt.key === 'ArrowDown')) ||
        ((evt.ctrlKey || evt.metaKey) && evt.altKey && !evt.shiftKey && evt.key === 'ArrowDown');
      if (state.questionQueue.length > 1 && (isPrevQuestionKey || isNextQuestionKey)) {
        consume();
        if (isPrevQuestionKey) {
          if (state.questionIndex > 0) {
            state.questionIndex -= 1;
            void openOrCreateForQuestion(state.questionQueue[state.questionIndex]);
          } else {
            showToast('已经是本组第 1 题', 'info', 1400);
          }
        } else if (state.questionIndex < state.questionQueue.length - 1) {
          state.questionIndex += 1;
          void openOrCreateForQuestion(state.questionQueue[state.questionIndex]);
        } else {
          showToast('已经是本组最后 1 题', 'info', 1400);
        }
      }
    }, true);

    document.addEventListener('keyup', (evt) => {
      if (evt.key === 'Shift') {
        state.keyHold.shift = false;
        if (state.axesInteraction?.active && typeof ensureLaserLoop === 'function') ensureLaserLoop();
      }
      if (evt.key === 'Alt') state.keyHold.alt = false;
      const lower = evt.key === ' ' ? ' ' : evt.key.toLowerCase();
      if (state.keyHold.holdKey && lower === state.keyHold.holdKey) {
        releaseTempHoldTool({ force: false });
      }
    });

    window.addEventListener('blur', () => {
      state.keyHold.shift = false;
      state.keyHold.alt = false;
      state.isStrokeActive = false;
      els.canvasStage?.classList.remove('is-ink-drawing');
      if (state.pendingPenSwitch) flushPendingPenCycle();
      cancelShapeDrag();
      cancelPhotoManipulations();
      if (state.keyHold.holdKey === ' ') releaseTempHoldTool({ force: true });
    });

    window.addEventListener('resize', () => {
      state.stagePointerRect = null;
      const nextW = els.canvasStage ? (els.canvasStage.clientWidth || 0) : 0;
      if (nextW > 0 && Math.abs(nextW - (state.lastStageWidth || 0)) >= 4) {
        const prevW = state.lastStageWidth || nextW;
        state.lastStageWidth = nextW;
        reframeBoardForStage({ mode: 'reflow', prevStageWidth: prevW });
      }
      resizeLaserCanvas();
      if (state.axesPrompt?.visible) positionAxesPrompt();
      if (state.armedShapeMoveEntry || (state.lastSnappedEntry && els.snapPill && !els.snapPill.hidden)) {
        ensureLaserLoop();
      }
      repositionSpatialPins();
      repositionVisualCues();
      syncPhotoOverlays();
      if (state.lassoBarVisible) syncLassoMagicBar();
    });

    // A clean return stays on the normal navigation path. On a dirty return
    // wait for the local PUT, then replay the original, validated back action.
    const backLink = $('wbBackLink');
    let returning = false;
    backLink?.addEventListener('click', async (event) => {
      if (event.ctrlKey || event.shiftKey || event.metaKey || event.altKey || event.button !== 0) return;
      if (!state.dirty && !departures.size && !boardWrites.size) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      if (returning) return;
      returning = true;
      const target = state.board?.id;
      try {
        if (state.dirty) flushDirtyBoardInBackground();
        setSaveBadge('正在保存…', 'dirty');
        await Promise.allSettled([...boardWrites.values()]);
        if (target !== state.board?.id) return;
        if (state.dirty || departures.size || boardWrites.size) {
          setSaveBadge('仍有未保存的板书', 'error');
          showToast('仍有板书未保存，请检查并重试。已留在白板。', 'error');
          return;
        }
        setSaveBadge('已保存', 'clean');
        backLink.click();
      } catch (err) {
        showToast(err.message || '保存失败，已留在当前页', 'error');
      } finally {
        returning = false;
      }
    }, true);
    window.addEventListener('beforeunload', (evt) => {
      if (state.dirty || departures.size || boardWrites.size) {
        evt.preventDefault();
        evt.returnValue = '';
      }
    });
  }

  async function init() {
    els.toolDock = $('wbToolDock');
    els.aidsMenuWrap = $('wbAidsMenuWrap');
    els.aidsMenuBtn = $('wbAidsMenuBtn');
    els.aidsPopover = $('wbAidsPopover');
    els.aidsActiveDot = $('wbAidsActiveDot');
    els.undoBtn = $('wbUndoBtn');
    els.redoBtn = $('wbRedoBtn');
    els.insertImageBtn = $('wbInsertImageBtn');
    els.insertImageInput = $('wbInsertImageInput');
    els.cyclePenBtn = $('wbCyclePenBtn');
    els.currentPenPill = $('wbCurrentPenPill');
    els.currentPenSwatch = $('wbCurrentPenSwatch');
    els.currentPenName = $('wbCurrentPenName');
    els.currentPenIndex = $('wbCurrentPenIndex');
    els.penHud = $('wbPenHud');
    els.penHudSwatch = $('wbPenHudSwatch');
    els.penHudLabel = $('wbPenHudLabel');
    els.penHudIndex = $('wbPenHudIndex');
    els.toolAnnouncer = $('wbToolAnnouncer');
    els.toolPopover = $('wbToolPopover');
    els.popoverArrow = $('wbPopoverArrow');
    els.popPen = $('wbPopPen');
    els.popColors = $('wbPopColors');
    els.popStrokePath = $('wbPopStrokePath');
    els.popSizeSlider = $('wbPopSizeSlider');
    els.popSizeValue = $('wbPopSizeValue');
    els.popShapes = $('wbPopShapes');
    els.popSolidShapes = $('wbPopSolidShapes');
    els.popNibRow = $('wbPopNibRow');
    els.popNib = $('wbPopNib');
    els.popLineStyle = $('wbPopLineStyle');
    els.popStabBtn = $('wbPopStabBtn');
    els.popAutoShapeBtn = $('wbPopAutoShapeBtn');
    els.popScratchBtn = $('wbPopScratchBtn');
    els.popSnapBtn = $('wbPopSnapBtn');
    els.popGridSnapBtn = $('wbPopGridSnapBtn');
    els.popPressureBtn = $('wbPopPressureBtn');
    els.popVelocityPressureBtn = $('wbPopVelocityPressureBtn');
    els.popPressureCurveRow = $('wbPopPressureCurveRow');
    els.popPressureCurve = $('wbPopPressureCurve');
    els.stylusStatusBar = $('wbStylusStatusBar');
    els.stylusStatusText = $('wbStylusStatusText');
    els.stylusMeterFill = $('wbStylusMeterFill');
    els.popHoldDelayRow = $('wbPopHoldDelayRow');
    els.popHoldDelay = $('wbPopHoldDelay');
    els.popLaser = $('wbPopLaser');
    els.popLaserMode = $('wbPopLaserMode');
    els.popLaserColors = $('wbPopLaserColors');
    els.popSpace = $('wbPopSpace');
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
    els.rulerBtn = $('wbRulerBtn');
    els.curtainBtn = $('wbCurtainBtn');
    els.laserCanvas = $('wbLaserCanvas');
    els.ruler = $('wbRuler');
    els.rulerAngle = $('wbRulerAngle');
    els.rulerCloseBtn = $('wbRulerCloseBtn');
    els.spaceGuide = $('wbSpaceGuide');
    els.spaceBand = els.spaceGuide ? els.spaceGuide.querySelector('.wb-space-band') : null;
    els.spaceLine = els.spaceGuide ? els.spaceGuide.querySelector('.wb-space-line') : null;
    els.spaceBadge = $('wbSpaceBadge');
    els.snapPill = $('wbSnapPill');
    els.snapPillLabel = $('wbSnapPillLabel');
    els.axesPrompt = $('wbAxesPrompt');
    els.snipBanner = $('wbSnipBanner');
    els.snipCancelBtn = $('wbSnipCancelBtn');
    els.mathPanel = $('wbMathPanel');
    els.mathScaleBadge = $('wbMathScaleBadge');
    els.mathSnipBtn = $('wbMathSnipBtn');
    els.mathCloseBtn = $('wbMathCloseBtn');
    els.mathInkPane = $('wbMathInkPane');
    els.mathInkCanvas = $('wbMathInkCanvas');
    els.mathInkPlaceholder = $('wbMathInkPlaceholder');
    els.mathInkUndoBtn = $('wbMathInkUndoBtn');
    els.mathInkClearBtn = $('wbMathInkClearBtn');
    els.mathRecognizeBtn = $('wbMathRecognizeBtn');
    els.mathRecStatus = $('wbMathRecStatus');
    els.mathKeypad = $('wbMathKeypad');
    els.mathExprInput = $('wbMathExprInput');
    els.mathKatexPreview = $('wbMathKatexPreview');
    els.mathParseHint = $('wbMathParseHint');
    els.mathColors = $('wbMathColors');
    els.mathDashedBtn = $('wbMathDashedBtn');
    els.mathPlotBtn = $('wbMathPlotBtn');
    els.mathObjectsBox = $('wbMathObjectsBox');
    els.mathGraphListWrap = $('wbMathGraphListWrap');
    els.mathGraphList = $('wbMathGraphList');
    els.mathClearGraphsBtn = $('wbMathClearGraphsBtn');
    els.mathPointListWrap = $('wbMathPointListWrap');
    els.mathPointList = $('wbMathPointList');
    els.mathClearPointsBtn = $('wbMathClearPointsBtn');
    els.paramCard = $('wbShapeParamCard');
    els.paramCardTitle = $('wbParamCardTitle');
    els.paramCardBadge = $('wbParamCardBadge');
    els.paramCardCloseBtn = $('wbParamCardCloseBtn');
    els.paramEqBox = $('wbParamEqBox');
    els.paramEqLatex = $('wbParamEqLatex');
    els.paramEqSummary = $('wbParamEqSummary');
    els.paramControls = $('wbParamControls');
    els.lassoBar = $('wbLassoBar');
    els.lassoExtSlot = $('wbLassoExtSlot');
    els.startWriteCue = $('wbStartWriteCue');
    els.cardResizeHandle = $('wbCardResizeHandle');
    els.cardResizeBar = $('wbCardResizeBar');
    els.cardResizeScaleLabel = $('wbCardResizeScaleLabel');
    els.cardFigHandle = $('wbCardFigHandle');
    els.cardFigBar = $('wbCardFigBar');
    els.cardFigSizeLabel = $('wbCardFigSizeLabel');
    els.cardFigPresetBtn = $('wbCardFigPresetBtn');
    els.imageFrame = $('wbImageFrame');
    els.imagePill = $('wbImagePill');
    els.imagePillLabel = $('wbImagePillLabel');
    els.imageSizeLabel = $('wbImageSizeLabel');
    els.photoResizePreview = $('wbPhotoResizePreview');
    els.photoResizeBadge = $('wbPhotoResizeBadge');
    els.popoverFigSizeRow = $('wbPopoverFigSizeRow');
    els.popoverFigSizeSeg = $('wbPopoverFigSizeSeg');
    els.curtain = $('wbCurtain');
    els.curtainGrip = $('wbCurtainGrip');
    els.curtainFlipBtn = $('wbCurtainFlipBtn');
    els.curtainCloseBtn = $('wbCurtainCloseBtn');
    els.fitViewBtn = $('wbFitViewBtn');
    els.shortcutsBtn = $('wbShortcutsBtn');
    els.shortcutsModal = $('wbShortcutsModal');
    els.shortcutsCloseBtn = $('wbShortcutsCloseBtn');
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
    els.stylusSettingsBtn = $('wbStylusSettingsBtn');
    els.palmRejectBtn = $('wbPalmRejectBtn');
    els.palmRejectState = $('wbPalmRejectState');
    els.mouseInteractBtn = $('wbMouseInteractBtn');
    els.mouseInteractState = $('wbMouseInteractState');
    els.saveBadge = $('wbSaveBadge');
    els.saveBtn = $('wbSaveBtn');
    els.exportMenuBtn = $('wbExportMenuBtn');
    els.exportMenu = $('wbExportMenu');
    els.exportPngBtn = $('wbExportPngBtn');
    els.exportSvgBtn = $('wbExportSvgBtn');
    els.saveSolutionImgBtn = $('wbSaveSolutionImgBtn');
    els.deleteBoardBtn = $('wbDeleteBoardBtn');
    els.insertImageBtn = $('wbInsertImageBtn');
    els.lanReadOnlyBar = $('wbLanReadOnlyBar');
    els.lanReadOnlyText = $('wbLanReadOnlyText');
    els.lanNewDraftBtn = $('wbLanNewDraftBtn');
    els.toggleCompanionBtn = $('wbToggleCompanionBtn');
    els.topCompanionDot = $('wbTopCompanionDot');
    els.questionBar = $('wbQuestionBar');
    els.questionSource = $('wbQuestionSource');
    els.stampQuestionBtn = $('wbStampQuestionBtn');
    els.collapseQuestionBtn = $('wbCollapseQuestionBtn');
    els.stemContent = $('wbStemContent');
    els.optionsGrid = $('wbOptionsGrid');
    els.figuresStrip = $('wbFiguresStrip');
    els.canvasStage = $('wbCanvasStage');
    els.syncBar = $('wbSyncBar');
    els.canvasHost = $('wbCanvasHost');
    els.cueOverlay = $('wbCueOverlay');
    els.pinLayer = $('wbPinLayer');
    els.resizer = $('wbResizer');
    els.companionMount = $('wbCompanionMount');
    els.companionDivider = $('wbCompanionDivider');
    els.discoverySlot = $('wbCompanionDiscoverySlot');
    els.tooltip = $('wbTooltip');
    els.toast = $('wbToast');

    state.palmReject = readPref(STORAGE_KEYS.palmReject, '0') === '1';
    const savedMouseInteract = readPref(STORAGE_KEYS.mouseInteractOnly, '');
    applyMouseInteractOnly(savedMouseInteract === '1', { persist: false });
    if (els.mouseInteractState && savedMouseInteract === '') {
      els.mouseInteractState.textContent = '自动';
    }
    if (els.canvasStage) els.canvasStage.dataset.inputMode = state.inputMode;
    if (document.documentElement?.dataset) document.documentElement.dataset.wbInputMode = state.inputMode;
    state.paperStyle = readPref(STORAGE_KEYS.paperStyle, 'blank');
    state.gridSnap = readPref(STORAGE_KEYS.gridSnap, '0') === '1';
    const savedCardFigW = Number(readPref(STORAGE_KEYS.cardFigureWidth, String(CARD_FIGURE_WIDTH_DEFAULT)));
    if (Number.isFinite(savedCardFigW) && savedCardFigW >= CARD_FIGURE_WIDTH_MIN && savedCardFigW <= CARD_FIGURE_WIDTH_MAX) {
      state.cardFigureWidth = Math.round(savedCardFigW);
    }
    // 默认无侧栏全宽画布；仅在确认伴学插件已安装并启用后再按需加载并展开侧栏
    toggleCompanionPanel(false, { persist: false });

    window.TugWhiteboardHost = buildTugWhiteboardHost();

    loadSavedPenConfigs();
    syncAllPenBarSamples();
    syncCurrentPenUI();
    applyPaperStyle(state.paperStyle || 'blank', { persist: false, applyToEditor: false });
    // #91: 注册全站统一撤销服务作用域适配器（js-draw editor.history → UndoService）
    if (window.Undo && typeof window.Undo.scope === 'function') {
      const wbUndo = window.Undo.scope('whiteboard');
      wbUndo.registerAdapter({
        priority: 10,
        isActive: () => Boolean(state.editor && state.editor.history),
        canUndo: () => Boolean(state.editor?.history && state.editor.history.undoStackSize > 0),
        canRedo: () => Boolean(state.editor?.history && state.editor.history.redoStackSize > 0),
        peekUndoLabel: () => '白板绘图',
        peekRedoLabel: () => '白板绘图',
        undo: () => {
          if (!state.editor?.history || state.editor.history.undoStackSize <= 0) return false;
          state.editor.history.undo();
          syncUndoRedoButtons();
          return true;
        },
        redo: () => {
          if (!state.editor?.history || state.editor.history.redoStackSize <= 0) return false;
          state.editor.history.redo();
          syncUndoRedoButtons();
          return true;
        },
      });
      window.Undo.activeScope = 'whiteboard';
    }
    bindEvents();
    window.NavReturn?.capture?.();
    window.NavReturn?.bindBackLinks?.(document);
    if (window.NavReturn?.wasInvalidParamRejected?.()) {
      showToast('检测到非法的返回链接参数，已自动回退到题库工作台', 'info', 3600);
    }
    window.addEventListener('popstate', () => {
      const nextParams = new URLSearchParams(window.location.search);
      const nextBoardId = (nextParams.get('board') || '').trim();
      if (nextBoardId && nextBoardId !== state.board?.id) {
        state._hydratingFromPopstate = true;
        void loadBoardById(nextBoardId).finally(() => {
          state._hydratingFromPopstate = false;
        });
      }
    });
    wbPerf.mark('wb:dom:ready');
    initArchiveRuntime();
    if (isLanDevice()) {
      // 局域网设备上移除仅限本机的入口，避免出现点击必 403 的按钮噪音。
      els.deleteBoardBtn?.remove();
      els.saveSolutionImgBtn?.remove();
      document.querySelector('[data-lasso-action="save-solution-fig"]')?.remove();
      void applyCompanionPluginAvailability(false);
    }
    syncLanReadOnlyUI();

    // #95 B: 壳与数据分离 —— 首帧前立刻挂好空画布壳体与纸面背景，不等网络往返
    mountEditor();
    requestAnimationFrame(() => {
      wbPerf.mark('wb:first:frame');
    });

    // #95 D: 非关键交互（激光/直尺/伴学健康探测/手势追踪/辅助浮层）推到首帧之后空闲期执行，延后不丢失
    scheduleIdleTask(() => {
      setupGlobalTooltip();
      setupResizer();
      setupLaserPointer();
      setupInsertSpaceOverlay();
      setupVirtualRuler();
      setupClassroomCurtain();
      setupLassoMagicBar();
      setupPhotoResizeInteractions();
      if (!isLanDevice()) {
        void refreshCompanionApiStatus();
      }
    }, { timeout: 600, fallbackDelay: 32 });

    const params = new URLSearchParams(window.location.search);
    const boardId = (params.get('board') || '').trim();
    const qidsRaw = (params.get('qids') || '').trim();
    const qid = (params.get('qid') || params.get('publication_id') || '').trim();
    const qqueueMode = (params.get('qqueue') || '').trim();
    const forceNew = params.get('new') === '1';

    if (qqueueMode === 'session') {
      try {
        const rawQueue = sessionStorage.getItem('tiyouju_wb_pending_queue_v1') || '';
        const parsedQueue = rawQueue ? JSON.parse(rawQueue) : [];
        if (Array.isArray(parsedQueue) && parsedQueue.length > 0) {
          state.questionQueue = parsedQueue.map((s) => String(s || '').trim()).filter(Boolean);
        }
      } catch (_) {
        /* ignore corrupted session queue */
      }
    }
    if (state.questionQueue.length === 0) {
      if (qidsRaw) {
        state.questionQueue = qidsRaw.split(',').map((s) => s.trim()).filter(Boolean);
      } else if (qid) {
        state.questionQueue = [qid];
      }
    }
    if (qid && state.questionQueue.length > 0) {
      const idx = state.questionQueue.indexOf(qid);
      if (idx >= 0) state.questionIndex = idx;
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
        } else if (isLanDevice() && !isLanWriteEnabled()) {
          syncLanReadOnlyUI();
          setSaveBadge('暂无白板（只读）', 'clean');
          showToast('目前还没有自由白板；如需新建并手写，请在电脑端开启「局域网手写协作」。', 'info', 4200);
        } else {
          await openOrCreateForQuestion(null, { forceNew: true });
        }
      }
    } catch (err) {
      setSaveBadge('载入失败', 'error');
      showToast(err.message || '打开白板失败', 'error', 4000);
    }
  }

  window.WhiteboardFigures = {
    formatQuestionFigureLabel,
    parseQuestionFigureLabel,
    computeFigureAnchorSnap,
    computeFigureDisplayDimensions,
    computeQuestionCardResizeSpec,
    collectAnchoredCardFigures,
    serializeBoardSceneJson,
    hydrateEditorFromSceneJson,
  };

  document.addEventListener('DOMContentLoaded', () => {
    void init();
  });
})();
