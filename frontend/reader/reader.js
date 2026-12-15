/* ==========================================================================
 * 题有据 · 资料阅读器（tiyouju-reader）
 *  - 统一阅读原卷（PDF / 照片合集 / Word 渲染页），底层原文件绝对只读
 *  - 独立多图层（备课批注 / 课堂板书 / 自定义图层）按页归一化 0-1000 坐标落盘
 *  - 复用 WhiteboardInkEngine 纸笔级书写引擎（One-Euro + 折角保真 + 出锋 + 预测帧）
 *  - 支持 KaTeX 公式文字框、答案遮罩块、激光笔与本地题库双向联动
 * ========================================================================== */
(() => {
  'use strict';

  const INK_SWATCHES = ['#1c242b', '#c93b2b', '#2255cc', '#157a5e', '#c57614', '#7c3aed'];
  const HI_SWATCHES = ['#eab308', '#34d399', '#38bdf8', '#fb7185', '#c084fc'];
  const TINT_LABELS = { original: '原色', warm: '护眼', dark: '暗色' };
  const TINT_ORDER = ['original', 'warm', 'dark'];

  const PEN_SLOTS = [
    { color: '#1c242b', width: 3.2, nib: 'fountain', alpha: 1, isHighlighter: false },
    { color: '#c93b2b', width: 2.6, nib: 'ballpoint', alpha: 1, isHighlighter: false },
    { color: '#eab308', width: 24, nib: 'highlighter', alpha: 0.36, isHighlighter: true },
  ];

  const state = {
    documents: [],
    shelfFilterMat: '',
    shelfQuery: '',
    paperId: null,
    doc: null,
    pages: [],
    toc: [],
    meta: null,
    anchors: [],
    anchorsByPage: new Map(),
    currentPageIdx: 0,
    activeTool: 'browse',
    openPenPopSlot: null,
    penSlots: PEN_SLOTS.map((p) => ({ ...p })),
    palmReject: false,
    // Per-page runtime state: { ann, loaded, loading, dirty, saveTimer, undoStack, redoStack, mounted, dom }
    pageStates: new Map(),
    selectedQuestionId: null,
    selectedQuestionDetail: null,
    revealedMasks: new Set(),
    observer: null,
    toastTimer: null,
    laserState: { activePageIdx: null, points: [], rafId: 0 },
    zoomBox: {
      open: false,
      pageIdx: 0,
      x: 90,
      y: 200,
      w: 360,
      h: 120,
      originX: 90,
      showGuides: true,
      autoAdvance: true,
    },
    thumbFilter: 'all',
    spacePanning: false,
    pendingSnip: null,
    exportScope: 'all',
  };

  const els = {};
  const $ = (id) => document.getElementById(id);

  function bindElements() {
    els.disabledGate = $('rdDisabledGate');
    els.enableNowBtn = $('rdEnableNowBtn');
    els.shell = $('rdShell');
    els.docTitle = $('rdDocTitle');
    els.toggleLeftBtn = $('rdToggleLeftBtn');
    els.toggleRightBtn = $('rdToggleRightBtn');
    els.leftPane = $('rdLeftPane');
    els.rightPane = $('rdRightPane');
    els.toolbar = $('rdToolbar');
    els.undoBtn = $('rdUndoBtn');
    els.redoBtn = $('rdRedoBtn');
    els.pageInput = $('rdPageInput');
    els.pageTotal = $('rdPageTotal');
    els.zoomOutBtn = $('rdZoomOutBtn');
    els.zoomResetBtn = $('rdZoomResetBtn');
    els.zoomInBtn = $('rdZoomInBtn');
    els.tintBtn = $('rdTintBtn');
    els.anchorToggleBtn = $('rdAnchorToggleBtn');
    els.exportPdfBtn = $('rdExportPdfBtn');
    els.bookmarkBtn = $('rdBookmarkBtn');
    els.zoomBoxToggleBtn = $('rdZoomBoxToggleBtn');
    els.zoomBoxDrawer = $('rdZoomBoxDrawer');
    els.zoomBoxInfo = $('rdZoomBoxInfo');
    els.zoomMagGroup = $('rdZoomMagGroup');
    els.zoomLeftBtn = $('rdZoomLeftBtn');
    els.zoomRightBtn = $('rdZoomRightBtn');
    els.zoomNewlineBtn = $('rdZoomNewlineBtn');
    els.zoomGuideBtn = $('rdZoomGuideBtn');
    els.zoomAutoAdvBtn = $('rdZoomAutoAdvBtn');
    els.zoomCloseBtn = $('rdZoomCloseBtn');
    els.zoomTrayWrap = $('rdZoomTrayWrap');
    els.zoomStaticCanvas = $('rdZoomStaticCanvas');
    els.zoomWetCanvas = $('rdZoomWetCanvas');
    els.zoomAdvanceZone = $('rdZoomAdvanceZone');
    els.snipModal = $('rdSnipModal');
    els.snipSummary = $('rdSnipSummary');
    els.snipNumberInput = $('rdSnipNumberInput');
    els.snipTypeSelect = $('rdSnipTypeSelect');
    els.snipSectionInput = $('rdSnipSectionInput');
    els.snipCancelTop = $('rdSnipCancelTop');
    els.snipCancelBtn = $('rdSnipCancelBtn');
    els.snipConfirmBtn = $('rdSnipConfirmBtn');
    els.exportModal = $('rdExportModal');
    els.exportScopeSeg = $('rdExportScopeSeg');
    els.exportLayerList = $('rdExportLayerList');
    els.exportMasksChk = $('rdExportMasksChk');
    els.exportCancelTop = $('rdExportCancelTop');
    els.exportCancelBtn = $('rdExportCancelBtn');
    els.exportConfirmBtn = $('rdExportConfirmBtn');
    els.saveBadge = $('rdSaveBadge');
    els.penPopover = $('rdPenPopover');
    els.popColors = $('rdPopColors');
    els.popWidthVal = $('rdPopWidthVal');
    els.popWidthSlider = $('rdPopWidthSlider');
    els.popNibSection = $('rdPopNibSection');
    els.popNibGroup = $('rdPopNibGroup');
    els.palmRejectChk = $('rdPalmRejectChk');
    els.shelfSearchInput = $('rdShelfSearchInput');
    els.shelfList = $('rdShelfList');
    els.bookmarkList = $('rdBookmarkList');
    els.tocList = $('rdTocList');
    els.thumbFilters = $('rdThumbFilters');
    els.thumbGrid = $('rdThumbGrid');
    els.viewport = $('rdViewport');
    els.emptyState = $('rdEmptyState');
    els.pageStack = $('rdPageStack');
    els.layerList = $('rdLayerList');
    els.addLayerBtn = $('rdAddLayerBtn');
    els.clearLayerPageBtn = $('rdClearLayerPageBtn');
    els.maskBulkRow = $('rdMaskBulkRow');
    els.toggleMasksBtn = $('rdToggleMasksBtn');
    els.pageQCount = $('rdPageQCount');
    els.pageAnnCount = $('rdPageAnnCount');
    els.linkedBadge = $('rdLinkedBadge');
    els.questionEmpty = $('rdQuestionEmpty');
    els.questionCard = $('rdQuestionCard');
    els.toast = $('rdToast');
  }

  function showToast(msg, ms = 2200) {
    if (!els.toast) return;
    els.toast.textContent = String(msg || '');
    els.toast.hidden = false;
    if (state.toastTimer) clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(() => {
      els.toast.hidden = true;
    }, ms);
  }

  function setSaveBadge(text, cls = '') {
    if (!els.saveBadge) return;
    els.saveBadge.textContent = text;
    els.saveBadge.className = `rd-save-badge${cls ? ` ${cls}` : ''}`;
  }

  function uid(prefix) {
    return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
  }

  function escapeHtml(raw) {
    return String(raw || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function renderMathIn(container) {
    if (!container || typeof window.renderMathInElement !== 'function') return;
    try {
      window.renderMathInElement(container, {
        delimiters: [
          { left: '$$', right: '$$', display: true },
          { left: '$', right: '$', display: false },
          { left: '\\(', right: '\\)', display: false },
          { left: '\\[', right: '\\]', display: true },
        ],
        throwOnError: false,
      });
    } catch (_) {
      /* ignore KaTeX parse fallback */
    }
  }

  async function apiJson(url, opts = {}) {
    const headers = { ...(opts.headers || {}) };
    if (opts.method && opts.method !== 'GET') {
      headers['X-QB-Request'] = '1';
      if (opts.body && !headers['Content-Type']) {
        headers['Content-Type'] = 'application/json';
      }
    }
    const resp = await fetch(url, { ...opts, headers });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      const err = new Error(data.error || `请求失败 (${resp.status})`);
      err.status = resp.status;
      err.data = data;
      throw err;
    }
    return data;
  }

  function cloneAnn(ann) {
    return JSON.parse(JSON.stringify(ann || { strokes: [], texts: [], masks: [] }));
  }

  function getActiveLayer() {
    if (!state.meta || !Array.isArray(state.meta.layers)) return null;
    return state.meta.layers.find((l) => l.id === state.meta.active_layer_id) || state.meta.layers[0] || null;
  }

  function getLayerMap() {
    const map = new Map();
    if (state.meta && Array.isArray(state.meta.layers)) {
      state.meta.layers.forEach((l) => map.set(l.id, l));
    }
    return map;
  }

  function canEditActiveLayer({ notify = true } = {}) {
    const layer = getActiveLayer();
    if (!layer) return false;
    if (layer.locked) {
      if (notify) showToast(`当前图层「${layer.name}」已锁定，请先解锁或切换图层`);
      return false;
    }
    if (!layer.visible) {
      if (notify) showToast(`当前图层「${layer.name}」已隐藏，请先开启可见性`);
      return false;
    }
    return true;
  }

  // ==================== 插件启用检查与初始化 ====================
  async function boot() {
    bindElements();
    bindGlobalEvents();
    try {
      const data = await apiJson('/api/reader/documents');
      els.disabledGate.hidden = true;
      els.shell.hidden = false;
      state.documents = data.documents || [];
      renderShelf();

      const params = new URLSearchParams(window.location.search);
      const qPaper = params.get('paper');
      const qPage = params.get('page');
      const qQuestion = params.get('question');

      if (qPaper) {
        await openDocument(qPaper, {
          targetPageIdx: qPage !== null && qPage !== '' ? Number(qPage) : null,
          targetQuestionId: qQuestion ? Number(qQuestion) : null,
        });
      } else if (state.documents.length > 0) {
        await openDocument(state.documents[0].paper_id);
      } else {
        els.emptyState.hidden = false;
      }
    } catch (err) {
      if (err.status === 403 && err.data && err.data.plugin_disabled) {
        els.shell.hidden = true;
        els.disabledGate.hidden = false;
        return;
      }
      els.shell.hidden = false;
      els.emptyState.hidden = false;
      showToast(err.message || '加载资料阅读器失败', 3600);
    }
  }

  async function enablePluginNow() {
    if (!els.enableNowBtn) return;
    els.enableNowBtn.disabled = true;
    els.enableNowBtn.textContent = '开启中…';
    try {
      await apiJson('/api/plugins/tiyouju-reader/toggle', {
        method: 'POST',
        body: JSON.stringify({ enabled: true }),
      });
      await boot();
    } catch (err) {
      showToast(err.message || '开启插件失败', 3200);
      els.enableNowBtn.disabled = false;
      els.enableNowBtn.textContent = '免费开启资料阅读器';
    }
  }

  // ==================== 书架 / 目录 / 缩略图 ====================
  function renderShelf() {
    if (!els.shelfList) return;
    const q = state.shelfQuery.trim().toLowerCase();
    const mat = state.shelfFilterMat;
    const filtered = state.documents.filter((doc) => {
      if (mat && doc.material_type !== mat) return false;
      if (q && !String(doc.name || '').toLowerCase().includes(q) && !String(doc.filename || '').toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
    if (!filtered.length) {
      els.shelfList.innerHTML = '<div class="rd-q-empty">暂无匹配的本地资料。先在主页上传一份 PDF、照片或 Word 原卷即可在此阅读。</div>';
      return;
    }
    els.shelfList.innerHTML = filtered
      .map((doc) => {
        const active = doc.paper_id === state.paperId ? ' is-active' : '';
        const typeLabel = doc.material_type === 'book' ? '书籍' : '试卷';
        const inkTag = doc.annotated_page_count > 0
          ? `<span class="rd-pill-tag is-ink">${doc.annotated_page_count} 页有批注</span>`
          : '';
        return `
          <button type="button" class="rd-shelf-item${active}" data-rd-paper="${escapeHtml(doc.paper_id)}">
            <span class="rd-shelf-title">${escapeHtml(doc.name)}</span>
            <span class="rd-shelf-meta">
              <span class="rd-pill-tag">${typeLabel} · ${doc.page_count} 页</span>
              <span class="rd-pill-tag">${doc.published_count}/${doc.question_count} 题入库</span>
              ${inkTag}
            </span>
          </button>
        `;
      })
      .join('');
  }

  function renderTocAndBookmarks() {
    if (els.bookmarkList) {
      const bms = (state.meta && state.meta.bookmarks) || [];
      if (!bms.length) {
        els.bookmarkList.innerHTML = '<div class="rd-q-empty" style="padding:6px 4px">暂无书签，点右上角书签图标即可收藏当前页。</div>';
      } else {
        els.bookmarkList.innerHTML = bms
          .map((bm) => `
            <button type="button" class="rd-toc-item" data-rd-jump="${bm.page_idx}">
              <span>${escapeHtml(bm.label)}</span>
              <span class="rd-toc-page">第 ${bm.page_idx + 1} 页</span>
            </button>
          `)
          .join('');
      }
    }
    if (els.tocList) {
      if (!state.toc.length) {
        els.tocList.innerHTML = '<div class="rd-q-empty" style="padding:6px 4px">该资料暂无内置目录或章节分组，可切到「页览」快速翻页。</div>';
      } else {
        els.tocList.innerHTML = state.toc
          .map((item) => {
            const pad = Math.max(0, (Number(item.level) || 1) - 1) * 12;
            return `
              <button type="button" class="rd-toc-item" style="padding-left:${8 + pad}px" data-rd-jump="${item.page_idx}">
                <span>${escapeHtml(item.title)}</span>
                <span class="rd-toc-page">P${item.page_idx + 1}</span>
              </button>
            `;
          })
          .join('');
      }
    }
  }

  function renderThumbs() {
    if (!els.thumbGrid) return;
    const filtered = state.pages.filter((p) => {
      const ps = state.pageStates.get(p.page_idx);
      const hasAnn = ps && ps.loaded
        ? ((ps.ann.strokes.length + ps.ann.texts.length + ps.ann.masks.length) > 0)
        : p.has_annotations;
      if (state.thumbFilter === 'annotated') return hasAnn;
      if (state.thumbFilter === 'questions') return Number(p.question_count || 0) > 0;
      return true;
    });
    if (!filtered.length) {
      const tip = state.thumbFilter === 'annotated' ? '暂无已批注的页面' : '暂无已切分题区的页面';
      els.thumbGrid.innerHTML = `<div class="rd-q-empty" style="grid-column:1/-1;text-align:center">${tip}</div>`;
      return;
    }
    els.thumbGrid.innerHTML = filtered
      .map((p) => {
        const active = p.page_idx === state.currentPageIdx ? ' is-active' : '';
        const ps = state.pageStates.get(p.page_idx);
        const hasAnn = ps && ps.loaded
          ? ((ps.ann.strokes.length + ps.ann.texts.length + ps.ann.masks.length) > 0)
          : p.has_annotations;
        return `
          <button type="button" class="rd-thumb-card${active}" data-rd-jump="${p.page_idx}">
            <div class="rd-thumb-img-box">
              <img loading="lazy" src="${escapeHtml(p.preview_url)}" alt="第 ${p.page_idx + 1} 页">
            </div>
            <div class="rd-thumb-foot">
              <span>第 ${p.page_idx + 1} 页</span>
              <span class="rd-thumb-dots">
                ${p.question_count > 0 ? '<span class="rd-dot-q" title="有题库锚点"></span>' : ''}
                ${hasAnn ? '<span class="rd-dot-ink" title="有图层批注"></span>' : ''}
              </span>
            </div>
          </button>
        `;
      })
      .join('');
  }

  // ==================== 打开资料与虚拟化页面栈 ====================
  async function openDocument(paperId, { targetPageIdx = null, targetQuestionId = null } = {}) {
    setSaveBadge('加载资料中…', 'is-saving');
    const data = await apiJson(`/api/reader/documents/${encodeURIComponent(paperId)}`);
    state.paperId = data.document.paper_id;
    state.doc = data.document;
    state.pages = data.pages || [];
    state.toc = data.toc || [];
    state.meta = data.meta;
    state.anchors = data.anchors || [];
    state.anchorsByPage = new Map();
    state.anchors.forEach((a) => {
      (a.regions || []).forEach((reg) => {
        if (!state.anchorsByPage.has(reg.page_idx)) state.anchorsByPage.set(reg.page_idx, []);
        state.anchorsByPage.get(reg.page_idx).push({ anchor: a, bbox: reg.bbox });
      });
    });

    state.pageStates.forEach((ps) => {
      if (ps.saveTimer) clearTimeout(ps.saveTimer);
    });
    state.pageStates.clear();
    state.selectedQuestionId = null;
    state.selectedQuestionDetail = null;
    state.revealedMasks.clear();
    if (state.zoomBox.open) toggleZoomBox(false);
    closeSnipModal();
    closeExportModal();

    els.emptyState.hidden = true;
    els.docTitle.textContent = state.doc.name;
    els.docTitle.title = state.doc.name;
    els.pageTotal.textContent = String(state.pages.length);
    els.pageInput.max = String(Math.max(1, state.pages.length));

    applyTint(state.meta.paper_tint || 'original', { persist: false });
    applyAnchorVisibility(Boolean(state.meta.show_question_anchors), { persist: false });
    updateZoomLabel();
    renderShelf();
    renderTocAndBookmarks();
    renderLayerList();
    buildPageStack();
    renderThumbs();

    // Update URL without reloading
    const nextUrl = new URL(window.location.href);
    nextUrl.searchParams.set('paper', state.paperId);
    window.history.replaceState({}, '', nextUrl.toString());

    let startPage = state.meta.last_page_idx || 0;
    if (targetQuestionId) {
      const matched = state.anchors.find(
        (a) => a.question_id === targetQuestionId || String(a.publication_id) === String(targetQuestionId)
      );
      if (matched) {
        startPage = matched.first_page_idx;
      }
    }
    if (Number.isInteger(targetPageIdx) && targetPageIdx >= 0 && targetPageIdx < state.pages.length) {
      startPage = targetPageIdx;
    }

    scrollToPage(startPage, { instant: true });
    if (targetQuestionId) {
      const matched = state.anchors.find(
        (a) => a.question_id === targetQuestionId || String(a.publication_id) === String(targetQuestionId)
      );
      if (matched) {
        void selectQuestion(matched.question_id);
      }
    }
    setSaveBadge('无损就绪', 'is-saved');
  }

  function computePageDisplaySize(pageSpec) {
    const availW = Math.max(360, (els.viewport ? els.viewport.clientWidth : 900) - 64);
    const baseW = Math.min(860, availW);
    const zoom = (state.meta && state.meta.zoom) || 1.0;
    const width = Math.max(260, Math.round(baseW * zoom));
    const ratio = (pageSpec.height || 1414) / Math.max(1, pageSpec.width || 1000);
    const height = Math.max(260, Math.round(width * ratio));
    return { width, height };
  }

  function buildPageStack() {
    if (state.observer) {
      state.observer.disconnect();
      state.observer = null;
    }
    els.pageStack.innerHTML = '';

    state.pages.forEach((p) => {
      const { width, height } = computePageDisplaySize(p);
      const wrap = document.createElement('div');
      wrap.className = 'rd-page-wrap';
      wrap.dataset.pageIdx = String(p.page_idx);

      const stage = document.createElement('div');
      stage.className = `rd-page-stage ${toolStageClass()}`;
      stage.style.width = `${width}px`;
      stage.style.height = `${height}px`;
      stage.dataset.pageIdx = String(p.page_idx);

      const loading = document.createElement('div');
      loading.className = 'rd-page-loading';
      loading.textContent = `第 ${p.page_idx + 1} 页`;
      stage.appendChild(loading);

      const caption = document.createElement('div');
      caption.className = 'rd-page-caption';
      caption.textContent = `第 ${p.page_idx + 1} / ${state.pages.length} 页${p.question_count ? ` · ${p.question_count} 题` : ''}`;

      wrap.append(stage, caption);
      els.pageStack.appendChild(wrap);

      state.pageStates.set(p.page_idx, {
        spec: p,
        ann: { strokes: [], texts: [], masks: [] },
        loaded: false,
        loading: false,
        dirty: false,
        saveTimer: null,
        undoStack: [],
        redoStack: [],
        mounted: false,
        dom: { wrap, stage, loading, img: null, staticCanvas: null, wetCanvas: null, anchorLayer: null, overlayLayer: null },
      });
    });

    if (typeof IntersectionObserver === 'function') {
      state.observer = new IntersectionObserver(
        (entries) => {
          let bestVisible = null;
          let bestRatio = 0;
          entries.forEach((entry) => {
            const idx = Number(entry.target.dataset.pageIdx);
            if (!Number.isInteger(idx)) return;
            if (entry.isIntersecting) {
              mountPage(idx);
              if (entry.intersectionRatio > bestRatio) {
                bestRatio = entry.intersectionRatio;
                bestVisible = idx;
              }
            }
          });
          if (bestVisible !== null && bestVisible !== state.currentPageIdx) {
            setCurrentPage(bestVisible);
          }
          pruneDistantPages();
        },
        { root: els.viewport, rootMargin: '600px 0px', threshold: [0.01, 0.35, 0.65] }
      );
      state.pageStates.forEach((ps) => state.observer.observe(ps.dom.wrap));
    } else {
      for (let i = 0; i < Math.min(state.pages.length, 6); i += 1) {
        mountPage(state.pages[i].page_idx);
      }
    }
  }

  function pruneDistantPages() {
    // 300 页大书内存保护：远离当前视口 6 页以外释放重型 Canvas，保留占位与已载入数据
    state.pageStates.forEach((ps, idx) => {
      if (!ps.mounted) return;
      if (Math.abs(idx - state.currentPageIdx) > 6 && !ps.dirty) {
        unmountPage(idx);
      }
    });
  }

  function unmountPage(pageIdx) {
    const ps = state.pageStates.get(pageIdx);
    if (!ps || !ps.mounted) return;
    ps.mounted = false;
    const { stage, loading } = ps.dom;
    stage.innerHTML = '';
    stage.appendChild(loading);
    ps.dom.img = null;
    ps.dom.staticCanvas = null;
    ps.dom.wetCanvas = null;
    ps.dom.anchorLayer = null;
    ps.dom.overlayLayer = null;
  }

  function mountPage(pageIdx) {
    const ps = state.pageStates.get(pageIdx);
    if (!ps || ps.mounted) return;
    ps.mounted = true;
    const { stage, loading } = ps.dom;

    const img = document.createElement('img');
    img.className = 'rd-page-base';
    img.alt = `第 ${pageIdx + 1} 页原卷`;
    img.draggable = false;
    img.onload = () => {
      loading.hidden = true;
      if (state.zoomBox.open && state.zoomBox.pageIdx === pageIdx) {
        renderZoomBoxStatic();
      }
    };
    img.src = ps.spec.preview_url;

    const anchorLayer = document.createElement('div');
    anchorLayer.className = 'rd-anchor-layer';
    anchorLayer.hidden = !(state.meta && state.meta.show_question_anchors);

    const staticCanvas = document.createElement('canvas');
    staticCanvas.className = 'rd-static-canvas';

    const wetCanvas = document.createElement('canvas');
    wetCanvas.className = 'rd-wet-canvas';

    const overlayLayer = document.createElement('div');
    overlayLayer.className = 'rd-overlay-layer';

    stage.append(img, anchorLayer, staticCanvas, wetCanvas, overlayLayer);
    ps.dom.img = img;
    ps.dom.anchorLayer = anchorLayer;
    ps.dom.staticCanvas = staticCanvas;
    ps.dom.wetCanvas = wetCanvas;
    ps.dom.overlayLayer = overlayLayer;

    bindPageCanvasEvents(pageIdx, wetCanvas);
    renderPageAnchors(pageIdx);
    resizePageCanvases(pageIdx);

    if (ps.loaded) {
      renderPageStaticLayers(pageIdx);
      renderPageOverlays(pageIdx);
    } else if (!ps.loading) {
      void loadPageAnnotations(pageIdx);
    }
  }

  async function loadPageAnnotations(pageIdx) {
    const ps = state.pageStates.get(pageIdx);
    if (!ps || ps.loaded || ps.loading || !state.paperId) return;
    ps.loading = true;
    try {
      const data = await apiJson(`/api/reader/documents/${encodeURIComponent(state.paperId)}/pages/${pageIdx}/annotations`);
      const ann = data.annotations || {};
      ps.ann = {
        strokes: Array.isArray(ann.strokes) ? ann.strokes : [],
        texts: Array.isArray(ann.texts) ? ann.texts : [],
        masks: Array.isArray(ann.masks) ? ann.masks : [],
      };
      ps.loaded = true;
      if (ps.mounted) {
        renderPageStaticLayers(pageIdx);
        renderPageOverlays(pageIdx);
        if (state.zoomBox.open && state.zoomBox.pageIdx === pageIdx) {
          renderZoomBoxStatic();
        }
      }
      if (pageIdx === state.currentPageIdx) updateCurrentPageStats();
    } catch (_) {
      ps.loaded = true;
    } finally {
      ps.loading = false;
    }
  }

  function resizePageCanvases(pageIdx) {
    const ps = state.pageStates.get(pageIdx);
    if (!ps || !ps.mounted) return;
    const { width, height } = computePageDisplaySize(ps.spec);
    ps.dom.stage.style.width = `${width}px`;
    ps.dom.stage.style.height = `${height}px`;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    [ps.dom.staticCanvas, ps.dom.wetCanvas].forEach((cv) => {
      if (!cv) return;
      const tw = Math.max(1, Math.round(width * dpr));
      const th = Math.max(1, Math.round(height * dpr));
      if (cv.width !== tw || cv.height !== th) {
        cv.width = tw;
        cv.height = th;
      }
    });
  }

  function resizeAllPages() {
    state.pageStates.forEach((ps, idx) => {
      const { width, height } = computePageDisplaySize(ps.spec);
      ps.dom.stage.style.width = `${width}px`;
      ps.dom.stage.style.height = `${height}px`;
      if (ps.mounted) {
        resizePageCanvases(idx);
        renderPageStaticLayers(idx);
      }
    });
    if (state.zoomBox.open) renderZoomBoxStatic();
  }

  function setCurrentPage(pageIdx) {
    state.currentPageIdx = pageIdx;
    if (els.pageInput) els.pageInput.value = String(pageIdx + 1);
    updateBookmarkButton();
    updateCurrentPageStats();
    syncUndoRedoBtns();
    if (els.thumbGrid) {
      els.thumbGrid.querySelectorAll('.rd-thumb-card').forEach((card) => {
        card.classList.toggle('is-active', Number(card.dataset.rdJump) === pageIdx);
      });
    }
    if (state.meta && state.meta.last_page_idx !== pageIdx) {
      state.meta.last_page_idx = pageIdx;
      scheduleMetaSave();
    }
    if (state.zoomBox.open && state.zoomBox.pageIdx !== pageIdx) {
      state.zoomBox.pageIdx = pageIdx;
      mountPage(pageIdx);
      renderZoomBoxTarget();
      renderZoomBoxStatic();
    }
  }

  function scrollToPage(pageIdx, { instant = false } = {}) {
    const ps = state.pageStates.get(pageIdx);
    if (!ps) return;
    mountPage(pageIdx);
    if (pageIdx > 0) mountPage(pageIdx - 1);
    if (pageIdx + 1 < state.pages.length) mountPage(pageIdx + 1);
    ps.dom.wrap.scrollIntoView({ behavior: instant ? 'auto' : 'smooth', block: 'start' });
    setCurrentPage(pageIdx);
  }

  function updateCurrentPageStats() {
    const ps = state.pageStates.get(state.currentPageIdx);
    if (els.pageQCount) els.pageQCount.textContent = String(ps ? ps.spec.question_count : 0);
    if (els.pageAnnCount) {
      const cnt = ps && ps.loaded
        ? (ps.ann.strokes.length + ps.ann.texts.length + ps.ann.masks.length)
        : (ps ? ps.spec.annotation_count : 0);
      els.pageAnnCount.textContent = String(cnt);
    }
    if (els.maskBulkRow && els.toggleMasksBtn) {
      const layerMap = getLayerMap();
      const visMasks = ps && ps.loaded
        ? (ps.ann.masks || []).filter((mk) => {
            const l = layerMap.get(mk.layer_id);
            return !l || l.visible;
          })
        : [];
      els.maskBulkRow.hidden = visMasks.length === 0;
      if (visMasks.length > 0) {
        const allRevealed = visMasks.every((mk) => state.revealedMasks.has(mk.id));
        els.toggleMasksBtn.textContent = allRevealed
          ? `盖回本页全部答案遮罩 (${visMasks.length})`
          : `掀开本页全部答案遮罩 (${visMasks.length})`;
      }
    }
  }

  // ==================== L1 题目热区渲染 ====================
  function renderPageAnchors(pageIdx) {
    const ps = state.pageStates.get(pageIdx);
    if (!ps || !ps.mounted || !ps.dom.anchorLayer) return;
    const layer = ps.dom.anchorLayer;
    layer.innerHTML = '';
    const list = state.anchorsByPage.get(pageIdx) || [];
    const seenFirst = new Set();

    list.forEach(({ anchor, bbox }) => {
      const [x0, y0, x1, y1] = bbox;
      const box = document.createElement('div');
      box.className = `rd-anchor-box${anchor.published ? '' : ' is-draft'}${anchor.question_id === state.selectedQuestionId ? ' is-selected' : ''}`;
      box.style.left = `${x0 / 10}%`;
      box.style.top = `${y0 / 10}%`;
      box.style.width = `${Math.max(1, (x1 - x0) / 10)}%`;
      box.style.height = `${Math.max(1, (y1 - y0) / 10)}%`;
      box.title = `第 ${anchor.number} 题 · ${anchor.question_type_label}${anchor.published ? '（已入库）' : '（待核对）'} · 点击查看题库解析`;

      if (!seenFirst.has(anchor.question_id)) {
        seenFirst.add(anchor.question_id);
        const pill = document.createElement('span');
        pill.className = `rd-anchor-pill${y0 < 28 ? ' is-inside' : ''}`;
        pill.textContent = `第 ${anchor.number} 题`;
        box.appendChild(pill);
      }
      box.addEventListener('click', (evt) => {
        evt.stopPropagation();
        void selectQuestion(anchor.question_id);
      });
      layer.appendChild(box);
    });
  }

  function refreshAnchorSelections() {
    state.pageStates.forEach((ps, idx) => {
      if (ps.mounted) renderPageAnchors(idx);
    });
  }

  // ==================== L2 静态图层渲染（复用 WhiteboardInkEngine 纸笔引擎） ====================
  function renderStrokeListToCtx(ctx, strokes, widthPx, heightPx, { isFinal = true } = {}) {
    const engine = window.WhiteboardInkEngine;
    if (!ctx || !engine || !Array.isArray(strokes) || !strokes.length) return;
    const scaleX = widthPx / 1000;
    const scaleY = heightPx / 1000;

    for (let i = 0; i < strokes.length; i += 1) {
      const st = strokes[i];
      if (!st || !Array.isArray(st.points) || !st.points.length) continue;
      const samples = st.points.map((pt) => ({
        x: pt[0] * scaleX,
        y: pt[1] * scaleY,
        width: (Number(pt[2]) || st.width || 3) * scaleX,
        time: Number(pt[3]) || 0,
      }));
      if (st.nib === 'highlighter') {
        engine.renderHighlighterStrokeToCtx(ctx, samples, st.color, (st.width || 22) * scaleX, {
          scale: 1,
          alpha: st.alpha ?? 0.36,
          multiply: true,
        });
      } else {
        const outline = engine.computeWritingStrokeOutline(samples, {
          nib: st.nib || 'fountain',
          scale: 1,
          isFinal,
          pressureEnabled: true,
        });
        engine.renderWritingOutlineToCtx(ctx, outline, st.color, { alpha: st.alpha ?? 1 });
      }
    }
  }

  function renderPageStaticLayers(pageIdx) {
    const ps = state.pageStates.get(pageIdx);
    if (!ps || !ps.mounted || !ps.dom.staticCanvas) return;
    const cv = ps.dom.staticCanvas;
    const ctx = cv.getContext('2d');
    if (!ctx) return;

    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = cv.width / dpr;
    const h = cv.height / dpr;
    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const layers = (state.meta && state.meta.layers) || [];
    const strokesByLayer = new Map();
    (ps.ann.strokes || []).forEach((st) => {
      if (!strokesByLayer.has(st.layer_id)) strokesByLayer.set(st.layer_id, []);
      strokesByLayer.get(st.layer_id).push(st);
    });

    layers.forEach((layer) => {
      if (!layer.visible) return;
      const list = strokesByLayer.get(layer.id);
      if (!list || !list.length) return;
      ctx.save();
      ctx.globalAlpha = Number(layer.opacity ?? 1);
      renderStrokeListToCtx(ctx, list, w, h, { isFinal: true });
      ctx.restore();
    });
    ctx.restore();
  }

  function rerenderAllMountedPages() {
    state.pageStates.forEach((ps, idx) => {
      if (ps.mounted) {
        renderPageStaticLayers(idx);
        renderPageOverlays(idx);
      }
    });
    if (state.zoomBox.open) renderZoomBoxStatic();
  }

  // ==================== L4 文字/公式框 & 答案遮罩 ====================
  function renderPageOverlays(pageIdx) {
    const ps = state.pageStates.get(pageIdx);
    if (!ps || !ps.mounted || !ps.dom.overlayLayer) return;
    const host = ps.dom.overlayLayer;
    host.innerHTML = '';
    const layerMap = getLayerMap();

    // 1. 答案遮罩
    (ps.ann.masks || []).forEach((mk) => {
      const layer = layerMap.get(mk.layer_id);
      if (layer && !layer.visible) return;
      const revealed = state.revealedMasks.has(mk.id);
      const el = document.createElement('div');
      el.className = `rd-answer-mask${revealed ? ' is-revealed' : ''}`;
      el.style.left = `${mk.x / 10}%`;
      el.style.top = `${mk.y / 10}%`;
      el.style.width = `${mk.w / 10}%`;
      el.style.height = `${mk.h / 10}%`;
      if (layer) el.style.opacity = String(layer.opacity ?? 1);

      const lbl = document.createElement('span');
      lbl.className = 'rd-answer-mask-label';
      lbl.textContent = revealed ? '点击盖回' : (mk.label || '点击揭晓答案');
      el.appendChild(lbl);

      if (!layer || !layer.locked) {
        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'rd-mask-del';
        delBtn.textContent = '×';
        delBtn.title = '删除遮罩';
        delBtn.addEventListener('click', (evt) => {
          evt.stopPropagation();
          mutatePageAnn(pageIdx, (ann) => {
            ann.masks = ann.masks.filter((item) => item.id !== mk.id);
          });
        });
        el.appendChild(delBtn);
      }

      el.addEventListener('click', (evt) => {
        evt.stopPropagation();
        if (state.activeTool === 'eraser') {
          if (!canEditActiveLayer()) return;
          if (mk.layer_id !== state.meta.active_layer_id) {
            showToast('该遮罩在另一个图层上，请先切到对应图层再擦除');
            return;
          }
          mutatePageAnn(pageIdx, (ann) => {
            ann.masks = ann.masks.filter((item) => item.id !== mk.id);
          });
          return;
        }
        if (state.revealedMasks.has(mk.id)) state.revealedMasks.delete(mk.id);
        else state.revealedMasks.add(mk.id);
        renderPageOverlays(pageIdx);
        if (pageIdx === state.currentPageIdx) updateCurrentPageStats();
        if (state.zoomBox.open && state.zoomBox.pageIdx === pageIdx) renderZoomBoxStatic();
      });
      host.appendChild(el);
    });

    // 2. 文字与公式批注框
    const NOTE_COLORS = ['#1c242b', '#c93b2b', '#2255cc', '#157a5e'];
    (ps.ann.texts || []).forEach((tx) => {
      const layer = layerMap.get(tx.layer_id);
      if (layer && !layer.visible) return;
      const locked = Boolean(layer && layer.locked);

      const card = document.createElement('div');
      card.className = `rd-text-note${locked ? ' is-locked' : ''}`;
      card.style.left = `${tx.x / 10}%`;
      card.style.top = `${tx.y / 10}%`;
      card.style.width = `${tx.width / 10}%`;
      card.style.color = tx.color || '#1c242b';
      card.style.fontSize = `${Math.max(11, tx.font_size || 15)}px`;
      if (layer) card.style.opacity = String(layer.opacity ?? 1);

      const tools = document.createElement('div');
      tools.className = 'rd-note-tools';
      const editBtn = document.createElement('button');
      editBtn.type = 'button';
      editBtn.textContent = '编辑';
      editBtn.addEventListener('click', (evt) => {
        evt.stopPropagation();
        openInlineTextEditor(pageIdx, tx, card);
      });
      tools.appendChild(editBtn);

      const colorBtn = document.createElement('button');
      colorBtn.type = 'button';
      colorBtn.textContent = '换色';
      colorBtn.title = '切换批注文字颜色（墨黑/朱红/藏青/松绿）';
      colorBtn.addEventListener('click', (evt) => {
        evt.stopPropagation();
        const curIdx = NOTE_COLORS.findIndex((c) => c.toLowerCase() === String(tx.color || '#1c242b').toLowerCase());
        const nextColor = NOTE_COLORS[(curIdx + 1) % NOTE_COLORS.length];
        mutatePageAnn(pageIdx, (ann) => {
          const item = ann.texts.find((t) => t.id === tx.id);
          if (item) item.color = nextColor;
        });
      });
      tools.appendChild(colorBtn);

      const smallBtn = document.createElement('button');
      smallBtn.type = 'button';
      smallBtn.textContent = 'A-';
      smallBtn.title = '缩小字号';
      smallBtn.addEventListener('click', (evt) => {
        evt.stopPropagation();
        mutatePageAnn(pageIdx, (ann) => {
          const item = ann.texts.find((t) => t.id === tx.id);
          if (item) item.font_size = Math.max(11, (Number(item.font_size) || 15) - 2);
        });
      });
      tools.appendChild(smallBtn);

      const bigBtn = document.createElement('button');
      bigBtn.type = 'button';
      bigBtn.textContent = 'A+';
      bigBtn.title = '放大字号';
      bigBtn.addEventListener('click', (evt) => {
        evt.stopPropagation();
        mutatePageAnn(pageIdx, (ann) => {
          const item = ann.texts.find((t) => t.id === tx.id);
          if (item) item.font_size = Math.min(30, (Number(item.font_size) || 15) + 2);
        });
      });
      tools.appendChild(bigBtn);

      if (state.selectedQuestionDetail && state.selectedQuestionDetail.publication_id) {
        const pushNoteBtn = document.createElement('button');
        pushNoteBtn.type = 'button';
        pushNoteBtn.textContent = '存为题备注';
        pushNoteBtn.title = `将此批注追加到第 ${state.selectedQuestionDetail.number} 题的题库备注`;
        pushNoteBtn.addEventListener('click', async (evt) => {
          evt.stopPropagation();
          try {
            const res = await apiJson(
              `/api/reader/publications/${encodeURIComponent(state.selectedQuestionDetail.publication_id)}/append-note`,
              { method: 'POST', body: JSON.stringify({ text: tx.text }) }
            );
            state.selectedQuestionDetail.note = res.note;
            renderQuestionCard();
            showToast(`已将文字批注追加到第 ${state.selectedQuestionDetail.number} 题备注`);
          } catch (err) {
            showToast(err.message || '写入备注失败', 3000);
          }
        });
        tools.appendChild(pushNoteBtn);
      }

      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.textContent = '删';
      delBtn.addEventListener('click', (evt) => {
        evt.stopPropagation();
        mutatePageAnn(pageIdx, (ann) => {
          ann.texts = ann.texts.filter((item) => item.id !== tx.id);
        });
      });
      tools.appendChild(delBtn);

      const body = document.createElement('div');
      body.className = 'rd-text-body';
      body.innerHTML = escapeHtml(tx.text).replace(/\n/g, '<br>');
      renderMathIn(body);

      card.append(tools, body);

      // 双击编辑
      card.addEventListener('dblclick', (evt) => {
        evt.stopPropagation();
        if (!locked) openInlineTextEditor(pageIdx, tx, card);
      });

      // 拖拽移动位置（归一化 0–1000）
      card.addEventListener('pointerdown', (evt) => {
        if (locked || card.classList.contains('is-editing') || evt.target.closest('button, textarea')) return;
        if (state.activeTool === 'eraser') {
          evt.stopPropagation();
          if (!canEditActiveLayer()) return;
          if (tx.layer_id !== state.meta.active_layer_id) {
            showToast('该文字框在另一个图层上，请先切到对应图层');
            return;
          }
          mutatePageAnn(pageIdx, (ann) => {
            ann.texts = ann.texts.filter((item) => item.id !== tx.id);
          });
          return;
        }
        evt.stopPropagation();
        const rect = ps.dom.stage.getBoundingClientRect();
        const startX = evt.clientX;
        const startY = evt.clientY;
        const origX = tx.x;
        const origY = tx.y;
        let moved = false;

        const onMove = (me) => {
          const dx = ((me.clientX - startX) / Math.max(1, rect.width)) * 1000;
          const dy = ((me.clientY - startY) / Math.max(1, rect.height)) * 1000;
          if (Math.hypot(dx, dy) > 2) moved = true;
          const nx = Math.max(0, Math.min(960, origX + dx));
          const ny = Math.max(0, Math.min(960, origY + dy));
          card.style.left = `${nx / 10}%`;
          card.style.top = `${ny / 10}%`;
        };
        const onUp = (ue) => {
          window.removeEventListener('pointermove', onMove);
          window.removeEventListener('pointerup', onUp);
          if (!moved) return;
          const dx = ((ue.clientX - startX) / Math.max(1, rect.width)) * 1000;
          const dy = ((ue.clientY - startY) / Math.max(1, rect.height)) * 1000;
          mutatePageAnn(pageIdx, (ann) => {
            const target = ann.texts.find((item) => item.id === tx.id);
            if (target) {
              target.x = Math.round(Math.max(0, Math.min(960, origX + dx)) * 100) / 100;
              target.y = Math.round(Math.max(0, Math.min(960, origY + dy)) * 100) / 100;
            }
          });
        };
        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
      });

      host.appendChild(card);
    });

    if (state.zoomBox.open && state.zoomBox.pageIdx === pageIdx) {
      attachZoomBoxTargetToOverlay(pageIdx);
    }
  }

  function openInlineTextEditor(pageIdx, tx, cardEl) {
    cardEl.classList.add('is-editing');
    const body = cardEl.querySelector('.rd-text-body');
    if (!body) return;
    const ta = document.createElement('textarea');
    ta.className = 'rd-text-editor';
    ta.value = tx.text || '';
    ta.placeholder = '输入批注文字，支持 $x^2+y^2=1$ 数学公式…（Ctrl+Enter 完成）';
    body.replaceWith(ta);
    ta.focus();
    ta.setSelectionRange(ta.value.length, ta.value.length);

    let finished = false;
    const commit = () => {
      if (finished) return;
      finished = true;
      const val = ta.value.trim();
      mutatePageAnn(pageIdx, (ann) => {
        if (!val) {
          ann.texts = ann.texts.filter((item) => item.id !== tx.id);
        } else {
          const existing = ann.texts.find((item) => item.id === tx.id);
          if (existing) existing.text = val;
          else ann.texts.push({ ...tx, text: val });
        }
      });
    };
    ta.addEventListener('blur', commit);
    ta.addEventListener('keydown', (evt) => {
      if ((evt.ctrlKey || evt.metaKey) && evt.key === 'Enter') {
        evt.preventDefault();
        commit();
      } else if (evt.key === 'Escape') {
        evt.preventDefault();
        finished = true;
        renderPageOverlays(pageIdx);
      }
    });
  }

  // ==================== L3 纸笔书写 / 橡皮 / 遮罩 / 激光笔交互 ====================
  function activePenConfig() {
    if (!state.activeTool.startsWith('pen-')) return null;
    const idx = Number(state.activeTool.slice(4));
    return state.penSlots[idx] || null;
  }

  function bindPageCanvasEvents(pageIdx, wetCanvas) {
    const engine = window.WhiteboardInkEngine;
    let drawSession = null;
    let maskSession = null;
    let snipSession = null;
    let eraseSession = null;
    let laserDown = false;

    const toNorm = (evt) => {
      const rect = wetCanvas.getBoundingClientRect();
      const x = ((evt.clientX - rect.left) / Math.max(1, rect.width)) * 1000;
      const y = ((evt.clientY - rect.top) / Math.max(1, rect.height)) * 1000;
      return { x, y, w: rect.width, h: rect.height };
    };

    const drawWetStroke = (strokeObj, predictedPts = []) => {
      const ctx = wetCanvas.getContext('2d');
      if (!ctx) return;
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const w = wetCanvas.width / dpr;
      const h = wetCanvas.height / dpr;
      ctx.save();
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);
      if (strokeObj) {
        const layer = getActiveLayer();
        ctx.globalAlpha = Number(layer?.opacity ?? 1);
        const merged = predictedPts.length
          ? { ...strokeObj, points: strokeObj.points.concat(predictedPts) }
          : strokeObj;
        renderStrokeListToCtx(ctx, [merged], w, h, { isFinal: false });
      }
      ctx.restore();
    };

    const clearWet = () => {
      const ctx = wetCanvas.getContext('2d');
      if (!ctx) return;
      ctx.clearRect(0, 0, wetCanvas.width, wetCanvas.height);
    };

    wetCanvas.addEventListener('pointerdown', (evt) => {
      if (state.spacePanning || evt.button === 1) return;
      if (evt.button !== 0 && evt.pointerType === 'mouse') return;
      if (state.palmReject && evt.pointerType === 'touch') return;
      setCurrentPage(pageIdx);
      closePenPopover();

      const tool = state.activeTool;
      const pos = toNorm(evt);

      // Alt + 点击书页：放大写字框开启时瞬移绿框到此位置
      if (evt.altKey && state.zoomBox.open) {
        evt.preventDefault();
        state.zoomBox.pageIdx = pageIdx;
        state.zoomBox.x = round2(Math.max(0, Math.min(1000 - state.zoomBox.w, pos.x - state.zoomBox.w * 0.25)));
        state.zoomBox.y = round2(Math.max(0, Math.min(1000 - state.zoomBox.h, pos.y - state.zoomBox.h * 0.5)));
        state.zoomBox.originX = state.zoomBox.x;
        renderZoomBoxTarget();
        renderZoomBoxStatic();
        return;
      }

      // 1. 激光笔
      if (tool === 'laser') {
        evt.preventDefault();
        wetCanvas.setPointerCapture(evt.pointerId);
        laserDown = true;
        pushLaserPoint(pageIdx, pos.x, pos.y);
        return;
      }

      // 2. 文字/公式框：点击即新建并进入内联编辑
      if (tool === 'text') {
        evt.preventDefault();
        if (!canEditActiveLayer()) return;
        const ps = state.pageStates.get(pageIdx);
        const draft = {
          id: uid('tx'),
          layer_id: state.meta.active_layer_id,
          x: Math.round(Math.max(0, Math.min(760, pos.x)) * 100) / 100,
          y: Math.round(Math.max(0, Math.min(920, pos.y)) * 100) / 100,
          width: 240,
          font_size: 15,
          color: '#1c242b',
          bg: 'paper',
          text: '',
        };
        const tempCard = document.createElement('div');
        tempCard.className = 'rd-text-note is-editing';
        tempCard.style.left = `${draft.x / 10}%`;
        tempCard.style.top = `${draft.y / 10}%`;
        tempCard.style.width = `${draft.width / 10}%`;
        const body = document.createElement('div');
        body.className = 'rd-text-body';
        tempCard.appendChild(body);
        ps.dom.overlayLayer.appendChild(tempCard);
        openInlineTextEditor(pageIdx, draft, tempCard);
        return;
      }

      // 3. 答案遮罩：拖动矩形框
      if (tool === 'mask') {
        evt.preventDefault();
        if (!canEditActiveLayer()) return;
        wetCanvas.setPointerCapture(evt.pointerId);
        maskSession = { pointerId: evt.pointerId, x0: pos.x, y0: pos.y, x1: pos.x, y1: pos.y };
        return;
      }

      // 3b. 随手框选摘题：拖动矩形框摘录到待核对题卡
      if (tool === 'snip') {
        evt.preventDefault();
        wetCanvas.setPointerCapture(evt.pointerId);
        snipSession = { pointerId: evt.pointerId, x0: pos.x, y0: pos.y, x1: pos.x, y1: pos.y };
        return;
      }

      // 4. 橡皮擦（含手写笔笔尾橡皮 buttons===32）
      if (tool === 'eraser' || (evt.pointerType === 'pen' && evt.buttons === 32)) {
        evt.preventDefault();
        if (!canEditActiveLayer()) return;
        wetCanvas.setPointerCapture(evt.pointerId);
        eraseSession = { pointerId: evt.pointerId, hitIds: new Set() };
        eraseAtPoint(pageIdx, pos.x, pos.y, eraseSession);
        return;
      }

      // 5. 纸笔手写（钢笔 / 批注笔 / 荧光笔）
      const pen = activePenConfig();
      if (!pen) return;
      evt.preventDefault();
      if (!canEditActiveLayer()) return;
      wetCanvas.setPointerCapture(evt.pointerId);

      const preset = engine && engine.WRITING_NIB_PRESETS ? (engine.WRITING_NIB_PRESETS[pen.nib] || engine.WRITING_NIB_PRESETS.fountain) : null;
      const filter = engine && engine.createOneEuroFilter2D
        ? engine.createOneEuroFilter2D(preset || { minCutoff: 1.9, beta: 0.11, dCutoff: 5.0 })
        : null;

      const scaleX = pos.w / 1000;
      const baseNormW = pen.width / Math.max(0.1, scaleX);
      const initW = computePointNormWidth(evt, pen, baseNormW);
      const filtered = filter ? filter.filter(pos.x, pos.y, evt.timeStamp, { scale: scaleX }) : { x: pos.x, y: pos.y, time: evt.timeStamp };

      drawSession = {
        pointerId: evt.pointerId,
        pen,
        baseNormW,
        scaleX,
        filter,
        stroke: {
          id: uid('st'),
          layer_id: state.meta.active_layer_id,
          nib: pen.nib,
          color: pen.color,
          width: Math.round(baseNormW * 100) / 100,
          alpha: pen.alpha,
          points: [[round2(filtered.x), round2(filtered.y), round2(initW), round1(filtered.time)]],
        },
      };
      drawWetStroke(drawSession.stroke);
    });

    wetCanvas.addEventListener('pointermove', (evt) => {
      if (laserDown && state.activeTool === 'laser') {
        const pos = toNorm(evt);
        pushLaserPoint(pageIdx, pos.x, pos.y);
        return;
      }

      if (maskSession && evt.pointerId === maskSession.pointerId) {
        const pos = toNorm(evt);
        maskSession.x1 = pos.x;
        maskSession.y1 = pos.y;
        drawRectPreview(wetCanvas, maskSession, { fill: 'rgba(21, 122, 94, 0.14)', stroke: '#157a5e' });
        return;
      }

      if (snipSession && evt.pointerId === snipSession.pointerId) {
        const pos = toNorm(evt);
        snipSession.x1 = pos.x;
        snipSession.y1 = pos.y;
        drawRectPreview(wetCanvas, snipSession, { fill: 'rgba(197, 118, 20, 0.15)', stroke: '#c57614' });
        return;
      }

      if (eraseSession && evt.pointerId === eraseSession.pointerId) {
        const pos = toNorm(evt);
        eraseAtPoint(pageIdx, pos.x, pos.y, eraseSession);
        return;
      }

      if (!drawSession || evt.pointerId !== drawSession.pointerId) return;
      evt.preventDefault();
      const events = typeof evt.getCoalescedEvents === 'function' ? evt.getCoalescedEvents() : [evt];
      const list = events.length ? events : [evt];
      const pts = drawSession.stroke.points;

      for (let i = 0; i < list.length; i += 1) {
        const ce = list[i];
        const p = toNorm(ce);
        const f = drawSession.filter
          ? drawSession.filter.filter(p.x, p.y, ce.timeStamp || evt.timeStamp, { scale: drawSession.scaleX })
          : { x: p.x, y: p.y, time: ce.timeStamp || evt.timeStamp };
        const prev = pts[pts.length - 1];
        if (prev && Math.hypot((f.x - prev[0]) * drawSession.scaleX, (f.y - prev[1]) * drawSession.scaleX) < 0.45) {
          continue;
        }
        const pw = computePointNormWidth(ce, drawSession.pen, drawSession.baseNormW);
        pts.push([round2(f.x), round2(f.y), round2(pw), round1(f.time)]);
      }

      const predPts = [];
      if (typeof evt.getPredictedEvents === 'function') {
        const rawPred = evt.getPredictedEvents();
        const limit = Math.min(2, rawPred ? rawPred.length : 0);
        const last = pts[pts.length - 1];
        for (let i = 0; i < limit; i += 1) {
          const pe = rawPred[i];
          const pp = toNorm(pe);
          if (last && Math.hypot((pp.x - last[0]) * drawSession.scaleX, (pp.y - last[1]) * drawSession.scaleX) > 26) break;
          predPts.push([round2(pp.x), round2(pp.y), last ? last[2] : drawSession.baseNormW, round1(pe.timeStamp || evt.timeStamp)]);
        }
      }
      drawWetStroke(drawSession.stroke, predPts);
    });

    const finishPointer = (evt) => {
      if (laserDown) {
        laserDown = false;
      }
      if (maskSession && evt.pointerId === maskSession.pointerId) {
        const ms = maskSession;
        maskSession = null;
        clearWet();
        const x = Math.max(0, Math.min(ms.x0, ms.x1));
        const y = Math.max(0, Math.min(ms.y0, ms.y1));
        const w = Math.abs(ms.x1 - ms.x0);
        const h = Math.abs(ms.y1 - ms.y0);
        if (w >= 14 && h >= 10) {
          mutatePageAnn(pageIdx, (ann) => {
            ann.masks.push({
              id: uid('mk'),
              layer_id: state.meta.active_layer_id,
              x: round2(x),
              y: round2(y),
              w: round2(Math.min(1000 - x, w)),
              h: round2(Math.min(1000 - y, h)),
              style: 'frost',
              label: '点击揭晓答案',
            });
          });
        }
        return;
      }

      if (snipSession && evt.pointerId === snipSession.pointerId) {
        const ss = snipSession;
        snipSession = null;
        clearWet();
        const x0 = Math.max(0, Math.min(ss.x0, ss.x1));
        const y0 = Math.max(0, Math.min(ss.y0, ss.y1));
        const x1 = Math.min(1000, Math.max(ss.x0, ss.x1));
        const y1 = Math.min(1000, Math.max(ss.y0, ss.y1));
        if (x1 - x0 >= 12 && y1 - y0 >= 10) {
          openSnipModal(pageIdx, [round2(x0), round2(y0), round2(x1), round2(y1)]);
        } else {
          showToast('框选范围太小，请拖框包住完整题目');
        }
        return;
      }

      if (eraseSession && evt.pointerId === eraseSession.pointerId) {
        const es = eraseSession;
        eraseSession = null;
        if (es.hitIds.size > 0) {
          mutatePageAnn(pageIdx, (ann) => {
            ann.strokes = ann.strokes.filter((s) => !es.hitIds.has(s.id));
          });
        }
        return;
      }

      if (!drawSession || evt.pointerId !== drawSession.pointerId) return;
      const finished = drawSession.stroke;
      drawSession = null;
      clearWet();
      if (finished.points.length > 0) {
        mutatePageAnn(pageIdx, (ann) => {
          ann.strokes.push(finished);
        });
      }
    };

    wetCanvas.addEventListener('pointerup', finishPointer);
    wetCanvas.addEventListener('pointercancel', finishPointer);
  }

  function round2(v) {
    return Math.round(v * 100) / 100;
  }

  function round1(v) {
    return Math.round(v * 10) / 10;
  }

  function computePointNormWidth(evt, pen, baseNormW) {
    if (pen.isHighlighter) return baseNormW;
    const engine = window.WhiteboardInkEngine;
    if (evt.pointerType === 'pen' && Number.isFinite(evt.pressure) && Math.abs(evt.pressure - 0.5) > 0.008 && engine && engine.computeStylusWidthFactor) {
      const factor = engine.computeStylusWidthFactor(evt.pressure, { curve: 'standard', nib: pen.nib, pressureEnabled: true });
      return Math.max(0.5, baseNormW * factor * 1.45);
    }
    return baseNormW;
  }

  function drawRectPreview(canvas, ms, { fill = 'rgba(21, 122, 94, 0.14)', stroke = '#157a5e' } = {}) {
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = canvas.width / dpr;
    const h = canvas.height / dpr;
    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const x = (Math.min(ms.x0, ms.x1) / 1000) * w;
    const y = (Math.min(ms.y0, ms.y1) / 1000) * h;
    const rw = (Math.abs(ms.x1 - ms.x0) / 1000) * w;
    const rh = (Math.abs(ms.y1 - ms.y0) / 1000) * h;
    ctx.fillStyle = fill;
    ctx.strokeStyle = stroke;
    ctx.lineWidth = 1.6;
    ctx.setLineDash([5, 4]);
    ctx.fillRect(x, y, rw, rh);
    ctx.strokeRect(x, y, rw, rh);
    ctx.restore();
  }

  function eraseAtPoint(pageIdx, nx, ny, eraseSession) {
    const ps = state.pageStates.get(pageIdx);
    if (!ps || !ps.loaded) return;
    const activeLayerId = state.meta && state.meta.active_layer_id;
    const hitTol = 16; // 归一化 16/1000 页宽
    let changed = false;

    for (let i = 0; i < ps.ann.strokes.length; i += 1) {
      const st = ps.ann.strokes[i];
      if (st.layer_id !== activeLayerId || eraseSession.hitIds.has(st.id)) continue;
      for (let j = 0; j < st.points.length; j += 1) {
        const pt = st.points[j];
        if (Math.hypot(pt[0] - nx, pt[1] - ny) <= Math.max(hitTol, (st.width || 4) * 1.4)) {
          eraseSession.hitIds.add(st.id);
          changed = true;
          break;
        }
      }
    }
    if (changed) {
      // 实时预览移除效果（pointerup 正式提交到撤销栈并落盘）
      const prev = ps.ann.strokes;
      ps.ann.strokes = prev.filter((s) => !eraseSession.hitIds.has(s.id));
      renderPageStaticLayers(pageIdx);
      if (state.zoomBox.open && state.zoomBox.pageIdx === pageIdx) {
        renderZoomBoxStatic();
      }
      ps.ann.strokes = prev;
    }
  }

  function pushLaserPoint(pageIdx, nx, ny) {
    state.laserState.activePageIdx = pageIdx;
    state.laserState.points.push({ x: nx, y: ny, t: performance.now() });
    if (state.laserState.points.length > 48) state.laserState.points.shift();
    if (!state.laserState.rafId) {
      state.laserState.rafId = requestAnimationFrame(renderLaserLoop);
    }
  }

  function renderLaserLoop(now) {
    state.laserState.rafId = 0;
    const pageIdx = state.laserState.activePageIdx;
    const ps = state.pageStates.get(pageIdx);
    if (!ps || !ps.mounted || !ps.dom.wetCanvas) {
      state.laserState.points = [];
      return;
    }
    state.laserState.points = state.laserState.points.filter((pt) => now - pt.t < 700);
    const cv = ps.dom.wetCanvas;
    const ctx = cv.getContext('2d');
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = cv.width / dpr;
    const h = cv.height / dpr;
    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const pts = state.laserState.points;
    if (pts.length >= 2) {
      for (let i = 1; i < pts.length; i += 1) {
        const a = pts[i - 1];
        const b = pts[i];
        const age = 1 - Math.min(1, (now - b.t) / 700);
        ctx.strokeStyle = `rgba(239, 68, 68, ${age * 0.85})`;
        ctx.lineWidth = Math.max(1.5, age * 6);
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo((a.x / 1000) * w, (a.y / 1000) * h);
        ctx.lineTo((b.x / 1000) * w, (b.y / 1000) * h);
        ctx.stroke();
      }
      const head = pts[pts.length - 1];
      ctx.fillStyle = '#ef4444';
      ctx.beginPath();
      ctx.arc((head.x / 1000) * w, (head.y / 1000) * h, 5, 0, Math.PI * 2);
      ctx.fill();
      state.laserState.rafId = requestAnimationFrame(renderLaserLoop);
    }
    ctx.restore();
  }

  // ==================== 撤销/重做与按页原子保存 ====================
  function mutatePageAnn(pageIdx, mutator) {
    const ps = state.pageStates.get(pageIdx);
    if (!ps) return;
    ps.undoStack.push(cloneAnn(ps.ann));
    if (ps.undoStack.length > 40) ps.undoStack.shift();
    ps.redoStack = [];
    mutator(ps.ann);
    ps.loaded = true;
    ps.dirty = true;
    renderPageStaticLayers(pageIdx);
    renderPageOverlays(pageIdx);
    if (state.zoomBox.open && state.zoomBox.pageIdx === pageIdx) {
      renderZoomBoxStatic();
    }
    if (pageIdx === state.currentPageIdx) updateCurrentPageStats();
    syncUndoRedoBtns();
    window.Undo?.notify?.('reader');
    schedulePageSave(pageIdx);
  }

  function undoCurrentPage() {
    const ps = state.pageStates.get(state.currentPageIdx);
    if (!ps || !ps.undoStack.length) return;
    ps.redoStack.push(cloneAnn(ps.ann));
    ps.ann = ps.undoStack.pop();
    ps.dirty = true;
    renderPageStaticLayers(state.currentPageIdx);
    renderPageOverlays(state.currentPageIdx);
    if (state.zoomBox.open && state.zoomBox.pageIdx === state.currentPageIdx) renderZoomBoxStatic();
    updateCurrentPageStats();
    syncUndoRedoBtns();
    schedulePageSave(state.currentPageIdx);
  }

  function redoCurrentPage() {
    const ps = state.pageStates.get(state.currentPageIdx);
    if (!ps || !ps.redoStack.length) return;
    ps.undoStack.push(cloneAnn(ps.ann));
    ps.ann = ps.redoStack.pop();
    ps.dirty = true;
    renderPageStaticLayers(state.currentPageIdx);
    renderPageOverlays(state.currentPageIdx);
    if (state.zoomBox.open && state.zoomBox.pageIdx === state.currentPageIdx) renderZoomBoxStatic();
    updateCurrentPageStats();
    syncUndoRedoBtns();
    schedulePageSave(state.currentPageIdx);
  }

  function syncUndoRedoBtns() {
    const ps = state.pageStates.get(state.currentPageIdx);
    if (els.undoBtn) els.undoBtn.disabled = !(ps && ps.undoStack.length > 0);
    if (els.redoBtn) els.redoBtn.disabled = !(ps && ps.redoStack.length > 0);
  }

  function schedulePageSave(pageIdx) {
    const ps = state.pageStates.get(pageIdx);
    if (!ps || !state.paperId) return;
    setSaveBadge('待保存…', 'is-saving');
    if (ps.saveTimer) clearTimeout(ps.saveTimer);
    ps.saveTimer = setTimeout(() => {
      void flushPageSave(pageIdx);
    }, 450);
  }

  async function flushPageSave(pageIdx, { keepalive = false } = {}) {
    const ps = state.pageStates.get(pageIdx);
    if (!ps || !ps.dirty || !state.paperId) return;
    if (ps.saveTimer) {
      clearTimeout(ps.saveTimer);
      ps.saveTimer = null;
    }
    setSaveBadge('保存图层中…', 'is-saving');
    try {
      const url = `/api/reader/documents/${encodeURIComponent(state.paperId)}/pages/${pageIdx}/annotations`;
      if (keepalive) {
        ps.dirty = false;
        void fetch(url, {
          method: 'PUT',
          headers: { 'X-QB-Request': '1', 'Content-Type': 'application/json' },
          body: JSON.stringify(ps.ann),
          keepalive: true,
        });
        return;
      }
      const res = await apiJson(url, { method: 'PUT', body: JSON.stringify(ps.ann) });
      ps.dirty = false;
      ps.spec.annotation_count = Number(res.count || 0);
      ps.spec.has_annotations = ps.spec.annotation_count > 0;
      setSaveBadge('已无损保存', 'is-saved');
      renderThumbs();
    } catch (err) {
      setSaveBadge('保存失败', '');
      showToast(err.message || '保存批注失败', 3200);
    }
  }

  function flushAllDirty({ keepalive = false } = {}) {
    const tasks = [];
    state.pageStates.forEach((ps, idx) => {
      if (ps.dirty) tasks.push(flushPageSave(idx, { keepalive }));
    });
    if (metaSaveTimer && state.paperId && state.meta) {
      clearTimeout(metaSaveTimer);
      metaSaveTimer = null;
      const metaUrl = `/api/reader/documents/${encodeURIComponent(state.paperId)}/meta`;
      if (keepalive) {
        void fetch(metaUrl, {
          method: 'PUT',
          headers: { 'X-QB-Request': '1', 'Content-Type': 'application/json' },
          body: JSON.stringify(state.meta),
          keepalive: true,
        });
      } else {
        tasks.push(apiJson(metaUrl, { method: 'PUT', body: JSON.stringify(state.meta) }).catch(() => {}));
      }
    }
    return Promise.all(tasks);
  }

  let metaSaveTimer = null;
  function scheduleMetaSave() {
    if (!state.paperId || !state.meta) return;
    if (metaSaveTimer) clearTimeout(metaSaveTimer);
    metaSaveTimer = setTimeout(async () => {
      metaSaveTimer = null;
      try {
        await apiJson(`/api/reader/documents/${encodeURIComponent(state.paperId)}/meta`, {
          method: 'PUT',
          body: JSON.stringify(state.meta),
        });
      } catch (_) {
        /* non-fatal meta sync error */
      }
    }, 350);
  }

  // ==================== 右侧栏：独立图层管理 ====================
  function renderLayerList() {
    if (!els.layerList || !state.meta) return;
    const layers = state.meta.layers || [];
    els.layerList.innerHTML = layers
      .map((layer) => {
        const isActive = layer.id === state.meta.active_layer_id;
        return `
          <div class="rd-layer-item${isActive ? ' is-active' : ''}" data-rd-layer="${escapeHtml(layer.id)}">
            <div class="rd-layer-row">
              <span class="rd-layer-name" title="双击重命名">${escapeHtml(layer.name)}</span>
              <span class="rd-layer-ctrls">
                <button type="button" class="rd-layer-ctrl-btn${layer.visible ? ' is-on' : ''}" data-layer-act="vis">${layer.visible ? '显示' : '隐藏'}</button>
                <button type="button" class="rd-layer-ctrl-btn${layer.locked ? ' is-on' : ''}" data-layer-act="lock">${layer.locked ? '已锁' : '锁定'}</button>
                ${layers.length > 1 ? '<button type="button" class="rd-layer-ctrl-btn" data-layer-act="del" title="删除此图层">删</button>' : ''}
              </span>
            </div>
            <div class="rd-layer-opacity">
              <span>不透明度</span>
              <input type="range" min="0.15" max="1" step="0.05" value="${layer.opacity ?? 1}" data-layer-opacity="${escapeHtml(layer.id)}">
              <span>${Math.round((layer.opacity ?? 1) * 100)}%</span>
            </div>
          </div>
        `;
      })
      .join('');
  }

  // ==================== 右侧栏：题库联动卡片 ====================
  async function selectQuestion(questionId) {
    state.selectedQuestionId = questionId;
    refreshAnchorSelections();
    switchRightTab('question');
    if (els.linkedBadge) els.linkedBadge.hidden = false;
    if (els.questionEmpty) els.questionEmpty.hidden = true;
    if (els.questionCard) {
      els.questionCard.hidden = false;
      els.questionCard.innerHTML = '<div class="rd-q-empty">正在加载题库联动信息…</div>';
    }
    try {
      const data = await apiJson(`/api/reader/questions/${questionId}`);
      state.selectedQuestionDetail = data.question;
      renderQuestionCard();
      // 刷新当前页文字批注的操作条（此时出现「存为题备注」）
      const ps = state.pageStates.get(state.currentPageIdx);
      if (ps && ps.mounted) renderPageOverlays(state.currentPageIdx);
    } catch (err) {
      if (els.questionCard) {
        els.questionCard.innerHTML = `<div class="rd-q-empty">加载题目失败：${escapeHtml(err.message)}</div>`;
      }
    }
  }

  function renderQuestionCard() {
    const q = state.selectedQuestionDetail;
    if (!q || !els.questionCard) return;

    const optsHtml = q.options && Object.keys(q.options).length
      ? `<div class="rd-q-options">${Object.entries(q.options).map(([k, v]) => `<div><strong>${escapeHtml(k)}.</strong> ${escapeHtml(v)}</div>`).join('')}</div>`
      : '';
    const figsHtml = (q.figures || []).length
      ? `<div class="rd-q-figs">${q.figures.map((f) => `<img src="${escapeHtml(f.url || '')}" alt="题干配图">`).join('')}</div>`
      : '';
    const tagsHtml = (q.tags || []).length
      ? `<div class="rd-q-tags">${q.tags.map((t) => `<span class="rd-q-tag">${escapeHtml(t.name)}</span>`).join('')}</div>`
      : '';

    const sol = q.solution;
    const solHtml = sol
      ? `
        <details class="rd-sol-details">
          <summary>查看答案与解析（${escapeHtml(sol.source_label || '参考解析')}）</summary>
          <div class="rd-sol-body">
            ${sol.answer ? `<div><strong>答案：</strong>${escapeHtml(sol.answer).replace(/\n/g, '<br>')}</div>` : ''}
            ${sol.analysis ? `<div style="margin-top:6px"><strong>解析：</strong><br>${escapeHtml(sol.analysis).replace(/\n/g, '<br>')}</div>` : ''}
            ${(sol.figures || []).length ? `<div class="rd-q-figs">${sol.figures.map((f) => `<img src="${escapeHtml(f.url || '')}" alt="解析配图">`).join('')}</div>` : ''}
          </div>
        </details>
      `
      : '<div class="rd-q-box" style="color:var(--rd-muted)">暂无已保存解析，可在原书上直接手写推导并存为解析图。</div>';

    const noteHtml = q.note
      ? `<div><div class="rd-q-section-title">个人备注</div><div class="rd-q-box">${escapeHtml(q.note).replace(/\n/g, '<br>')}</div></div>`
      : '';

    const linksHtml = (q.links || []).length
      ? `<div><div class="rd-q-section-title">参考讲解链接</div><div class="rd-q-links">${q.links.map((lk) => `<a href="${escapeHtml(lk.url || '#')}" target="_blank" rel="noopener">${escapeHtml(lk.title || lk.url)}</a>`).join('')}</div></div>`
      : '';

    const relHtml = (q.relations || []).length
      ? `<div><div class="rd-q-section-title">关联与变式题</div><div class="rd-toc-list">${q.relations.map((r) => `<button type="button" class="rd-toc-item" data-rel-paper="${escapeHtml(r.paper_id || '')}" data-rel-q="${r.question_id || ''}"><span>[${escapeHtml(r.relation_label)}] ${escapeHtml(r.stem_preview || `第 ${r.number} 题`)}</span></button>`).join('')}</div></div>`
      : '';

    els.questionCard.innerHTML = `
      <div class="rd-q-header">
        <span class="rd-q-num">第 ${q.number} 题</span>
        <span class="rd-q-badge ${q.published ? 'is-pub' : 'is-draft'}">${q.published ? `已入库 v${q.version}` : '待核对'}</span>
        <span class="rd-q-badge">${escapeHtml(q.question_type_label)}</span>
        ${q.origin ? `<span class="rd-q-badge">${escapeHtml(q.origin)}</span>` : ''}
      </div>
      ${tagsHtml}
      <div class="rd-q-box">
        <div>${escapeHtml(q.stem || '（原图题或尚未识读题干）').replace(/\n/g, '<br>')}</div>
        ${optsHtml}
        ${figsHtml}
      </div>
      ${solHtml}
      ${noteHtml}
      ${linksHtml}
      ${relHtml}
      <div class="rd-q-actions">
        ${q.whiteboard_url ? `<a class="rd-btn is-primary is-sm" href="${escapeHtml(q.whiteboard_url)}">去手写白板演草${q.whiteboard_count ? ` (${q.whiteboard_count})` : ''}</a>` : ''}
        ${q.published ? '<button type="button" id="rdSaveQRegionFigBtn" class="rd-btn is-sm">将此题批注存为解析图</button>' : ''}
        <a class="rd-btn is-sm" href="${escapeHtml(q.review_url)}">前往原卷核对</a>
      </div>
    `;

    renderMathIn(els.questionCard);

    const saveFigBtn = $('rdSaveQRegionFigBtn');
    if (saveFigBtn) {
      saveFigBtn.addEventListener('click', () => void captureQuestionRegionAsSolutionFigure(q));
    }
    els.questionCard.querySelectorAll('button[data-rel-paper]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const pid = btn.dataset.relPaper;
        const qid = Number(btn.dataset.relQ);
        if (pid) void openDocument(pid, { targetQuestionId: Number.isFinite(qid) ? qid : null });
      });
    });
  }

  async function captureQuestionRegionAsSolutionFigure(q) {
    if (!q || !q.publication_id || !Array.isArray(q.regions) || !q.regions.length) return;
    const reg = q.regions[0];
    const ps = state.pageStates.get(reg.page_idx);
    if (!ps || !ps.mounted || !ps.dom.img || !ps.dom.img.complete) {
      showToast('请先滚动到该题所在页再截取解析图');
      return;
    }
    const img = ps.dom.img;
    const natW = img.naturalWidth || 1200;
    const natH = img.naturalHeight || 1600;
    const [x0, y0, x1, y1] = reg.bbox;
    // 向外略扩 30/1000 边距以包含老师写在题旁的批注
    const cx0 = Math.max(0, x0 - 25);
    const cy0 = Math.max(0, y0 - 15);
    const cx1 = Math.min(1000, x1 + 45);
    const cy1 = Math.min(1000, y1 + 45);

    const sx = Math.floor((cx0 / 1000) * natW);
    const sy = Math.floor((cy0 / 1000) * natH);
    const sw = Math.max(40, Math.ceil(((cx1 - cx0) / 1000) * natW));
    const sh = Math.max(40, Math.ceil(((cy1 - cy0) / 1000) * natH));

    const out = document.createElement('canvas');
    out.width = sw;
    out.height = sh;
    const ctx = out.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, sw, sh);
    ctx.drawImage(img, sx, sy, sw, sh, 0, 0, sw, sh);

    // 合成当前可见独立图层的笔迹
    ctx.save();
    ctx.translate(-sx, -sy);
    const layers = (state.meta && state.meta.layers) || [];
    layers.forEach((layer) => {
      if (!layer.visible) return;
      const list = (ps.ann.strokes || []).filter((s) => s.layer_id === layer.id);
      if (!list.length) return;
      ctx.save();
      ctx.globalAlpha = Number(layer.opacity ?? 1);
      renderStrokeListToCtx(ctx, list, natW, natH, { isFinal: true });
      ctx.restore();
    });
    ctx.restore();

    try {
      const dataUrl = out.toDataURL('image/png');
      const res = await apiJson(
        `/api/reader/publications/${encodeURIComponent(q.publication_id)}/save-solution-figure`,
        { method: 'POST', body: JSON.stringify({ snapshot_data_url: dataUrl }) }
      );
      showToast(res.message || '已存为本题解析配图', 2800);
      await selectQuestion(q.question_id);
    } catch (err) {
      showToast(err.message || '保存解析配图失败', 3200);
    }
  }

  // ==================== 工具切换 / 视图模式 / 弹窗 ====================
  function toolStageClass() {
    if (state.activeTool === 'browse') return 'is-browse';
    if (state.activeTool === 'eraser') return 'is-eraser';
    if (state.activeTool === 'mask') return 'is-mask';
    if (state.activeTool === 'snip') return 'is-snip';
    if (state.activeTool === 'text') return 'is-text';
    if (state.activeTool === 'laser') return 'is-laser';
    return 'is-drawing';
  }

  function selectTool(toolKey) {
    const samePen = toolKey === state.activeTool && toolKey.startsWith('pen-');
    state.activeTool = toolKey;
    if (els.toolbar) {
      els.toolbar.querySelectorAll('button[data-rd-tool]').forEach((btn) => {
        const active = btn.dataset.rdTool === toolKey;
        btn.classList.toggle('is-active', active);
        btn.setAttribute('aria-pressed', String(active));
      });
    }
    const cls = toolStageClass();
    state.pageStates.forEach((ps) => {
      ps.dom.stage.className = `rd-page-stage ${cls}`;
    });

    if (samePen) {
      const slotIdx = Number(toolKey.slice(4));
      if (state.openPenPopSlot === slotIdx) closePenPopover();
      else openPenPopover(slotIdx);
    } else {
      closePenPopover();
    }
  }

  function openPenPopover(slotIdx) {
    const pen = state.penSlots[slotIdx];
    if (!pen || !els.penPopover) return;
    state.openPenPopSlot = slotIdx;
    els.penPopover.hidden = false;
    const swatches = pen.isHighlighter ? HI_SWATCHES : INK_SWATCHES;
    els.popColors.innerHTML = swatches
      .map((hex) => `<button type="button" class="rd-swatch${hex.toLowerCase() === pen.color.toLowerCase() ? ' is-active' : ''}" data-rd-hex="${hex}" style="background:${hex}" aria-label="选择颜色 ${hex}"></button>`)
      .join('');
    els.popWidthSlider.max = pen.isHighlighter ? '48' : '18';
    els.popWidthSlider.value = String(pen.width);
    els.popWidthVal.textContent = `${pen.width}`;
    els.popNibSection.hidden = Boolean(pen.isHighlighter);
    els.popNibGroup.querySelectorAll('button[data-rd-nib]').forEach((btn) => {
      btn.classList.toggle('is-active', btn.dataset.rdNib === pen.nib);
    });
    if (els.palmRejectChk) els.palmRejectChk.checked = state.palmReject;
  }

  function closePenPopover() {
    state.openPenPopSlot = null;
    if (els.penPopover) els.penPopover.hidden = true;
  }

  function applyTint(tint, { persist = true } = {}) {
    const clean = TINT_LABELS[tint] ? tint : 'original';
    if (state.meta) state.meta.paper_tint = clean;
    if (els.viewport) {
      els.viewport.classList.remove('tint-original', 'tint-warm', 'tint-dark');
      els.viewport.classList.add(`tint-${clean}`);
    }
    if (els.tintBtn) els.tintBtn.textContent = TINT_LABELS[clean];
    if (state.zoomBox.open) renderZoomBoxStatic();
    if (persist) scheduleMetaSave();
  }

  function applyAnchorVisibility(show, { persist = true } = {}) {
    if (state.meta) state.meta.show_question_anchors = Boolean(show);
    if (els.anchorToggleBtn) {
      els.anchorToggleBtn.classList.toggle('is-active', Boolean(show));
      els.anchorToggleBtn.setAttribute('aria-pressed', String(Boolean(show)));
    }
    state.pageStates.forEach((ps) => {
      if (ps.mounted && ps.dom.anchorLayer) ps.dom.anchorLayer.hidden = !show;
    });
    if (persist) scheduleMetaSave();
  }

  function updateZoomLabel() {
    const z = (state.meta && state.meta.zoom) || 1.0;
    if (els.zoomResetBtn) els.zoomResetBtn.textContent = `${Math.round(z * 100)}%`;
  }

  function setZoom(nextZoom) {
    if (!state.meta) return;
    state.meta.zoom = Math.round(Math.max(0.5, Math.min(2.6, nextZoom)) * 100) / 100;
    updateZoomLabel();
    resizeAllPages();
    scheduleMetaSave();
  }

  function updateBookmarkButton() {
    if (!els.bookmarkBtn || !state.meta) return;
    const exists = (state.meta.bookmarks || []).some((bm) => bm.page_idx === state.currentPageIdx);
    els.bookmarkBtn.classList.toggle('is-active', exists);
    els.bookmarkBtn.setAttribute('aria-pressed', String(exists));
  }

  function switchLeftTab(tabName) {
    document.querySelectorAll('button[data-rd-left-tab]').forEach((btn) => {
      const on = btn.dataset.rdLeftTab === tabName;
      btn.classList.toggle('is-active', on);
      btn.setAttribute('aria-selected', String(on));
    });
    $('rdLeftShelf').hidden = tabName !== 'shelf';
    $('rdLeftToc').hidden = tabName !== 'toc';
    $('rdLeftThumbs').hidden = tabName !== 'thumbs';
  }

  function switchRightTab(tabName) {
    document.querySelectorAll('button[data-rd-right-tab]').forEach((btn) => {
      const on = btn.dataset.rdRightTab === tabName;
      btn.classList.toggle('is-active', on);
      btn.setAttribute('aria-selected', String(on));
    });
    $('rdRightLayers').hidden = tabName !== 'layers';
    $('rdRightQuestion').hidden = tabName !== 'question';
  }

  // ==================== V2-1：页边放大写字框 (Zoom Box) ====================
  let zoomAutoAdvTimer = null;

  function syncZoomBoxAspect() {
    const zb = state.zoomBox;
    const ps = state.pageStates.get(zb.pageIdx);
    if (!ps || !els.zoomTrayWrap) return;
    const trayW = els.zoomTrayWrap.clientWidth || 720;
    const trayH = els.zoomTrayWrap.clientHeight || 196;
    const pageW = Number(ps.spec.width) || 595;
    const pageH = Number(ps.spec.height) || 842;
    // 严格保持 X/Y 等比放大，避免写圆变椭圆
    const h = zb.w * (trayH / Math.max(40, trayW)) * (pageW / Math.max(40, pageH));
    zb.h = round2(Math.max(42, Math.min(460, h)));
    zb.x = round2(Math.max(0, Math.min(1000 - zb.w, zb.x)));
    zb.y = round2(Math.max(0, Math.min(1000 - zb.h, zb.y)));
  }

  function toggleZoomBox(force) {
    const next = typeof force === 'boolean' ? force : !state.zoomBox.open;
    if (next && !state.pages.length) {
      showToast('请先打开一份资料再使用放大写字框');
      return;
    }
    if (zoomAutoAdvTimer) {
      clearTimeout(zoomAutoAdvTimer);
      zoomAutoAdvTimer = null;
    }
    state.zoomBox.open = next;
    if (els.zoomBoxDrawer) els.zoomBoxDrawer.hidden = !next;
    if (els.zoomBoxToggleBtn) {
      els.zoomBoxToggleBtn.classList.toggle('is-active', next);
      els.zoomBoxToggleBtn.setAttribute('aria-pressed', String(next));
    }
    if (!next) {
      renderZoomBoxTarget();
      return;
    }
    state.zoomBox.pageIdx = state.currentPageIdx;
    mountPage(state.zoomBox.pageIdx);
    if (!state.activeTool.startsWith('pen-') && state.activeTool !== 'eraser') {
      selectTool('pen-0');
    }
    if (els.zoomGuideBtn) {
      els.zoomGuideBtn.classList.toggle('is-active', state.zoomBox.showGuides);
      els.zoomGuideBtn.setAttribute('aria-pressed', String(state.zoomBox.showGuides));
    }
    if (els.zoomAutoAdvBtn) {
      els.zoomAutoAdvBtn.classList.toggle('is-active', state.zoomBox.autoAdvance);
      els.zoomAutoAdvBtn.setAttribute('aria-pressed', String(state.zoomBox.autoAdvance));
    }
    if (els.zoomAdvanceZone) els.zoomAdvanceZone.hidden = !state.zoomBox.autoAdvance;

    requestAnimationFrame(() => {
      syncZoomBoxAspect();
      renderZoomBoxTarget();
      renderZoomBoxStatic();
    });
  }

  function renderZoomBoxTarget() {
    if (els.pageStack) {
      els.pageStack.querySelectorAll('.rd-zoom-target').forEach((el) => el.remove());
    }
    if (!state.zoomBox.open) return;
    attachZoomBoxTargetToOverlay(state.zoomBox.pageIdx);
  }

  function attachZoomBoxTargetToOverlay(pageIdx) {
    const zb = state.zoomBox;
    if (!zb.open || zb.pageIdx !== pageIdx) return;
    const ps = state.pageStates.get(pageIdx);
    if (!ps || !ps.mounted || !ps.dom.overlayLayer) return;

    ps.dom.overlayLayer.querySelectorAll('.rd-zoom-target').forEach((el) => el.remove());
    if (els.zoomBoxInfo) {
      els.zoomBoxInfo.textContent = `放大写字框 · 第 ${pageIdx + 1} 页`;
    }

    const box = document.createElement('div');
    box.className = 'rd-zoom-target';
    box.title = '拖动选框移动放大写字位置，拖动右下角调整放大倍率';
    box.style.left = `${zb.x / 10}%`;
    box.style.top = `${zb.y / 10}%`;
    box.style.width = `${zb.w / 10}%`;
    box.style.height = `${zb.h / 10}%`;

    const handle = document.createElement('div');
    handle.className = 'rd-zoom-target-handle';
    handle.title = '拖拽调整放大选区大小';
    box.appendChild(handle);

    const startDrag = (evt, mode) => {
      evt.stopPropagation();
      evt.preventDefault();
      const stageRect = ps.dom.stage.getBoundingClientRect();
      const sx = evt.clientX;
      const sy = evt.clientY;
      const ox = zb.x;
      const oy = zb.y;
      const ow = zb.w;

      const onMove = (me) => {
        const dx = ((me.clientX - sx) / Math.max(1, stageRect.width)) * 1000;
        const dy = ((me.clientY - sy) / Math.max(1, stageRect.height)) * 1000;
        if (mode === 'move') {
          zb.x = round2(Math.max(0, Math.min(1000 - zb.w, ox + dx)));
          zb.y = round2(Math.max(0, Math.min(1000 - zb.h, oy + dy)));
          zb.originX = zb.x;
        } else {
          const nextW = Math.max(140, Math.min(880, ow + dx));
          zb.w = round2(Math.min(1000 - zb.x, nextW));
          syncZoomBoxAspect();
        }
        box.style.left = `${zb.x / 10}%`;
        box.style.top = `${zb.y / 10}%`;
        box.style.width = `${zb.w / 10}%`;
        box.style.height = `${zb.h / 10}%`;
        renderZoomBoxStatic();
      };
      const onUp = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
      };
      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
    };

    box.addEventListener('pointerdown', (evt) => {
      if (evt.target === handle) return;
      startDrag(evt, 'move');
    });
    handle.addEventListener('pointerdown', (evt) => startDrag(evt, 'resize'));
    ps.dom.overlayLayer.appendChild(box);
  }

  function renderZoomBoxStatic() {
    const zb = state.zoomBox;
    if (!zb.open || !els.zoomTrayWrap || !els.zoomStaticCanvas || !els.zoomWetCanvas) return;
    const trayW = els.zoomTrayWrap.clientWidth;
    const trayH = els.zoomTrayWrap.clientHeight;
    if (trayW < 20 || trayH < 20) return;

    syncZoomBoxAspect();
    if (els.zoomAdvanceZone) els.zoomAdvanceZone.hidden = !zb.autoAdvance;

    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const tw = Math.max(1, Math.round(trayW * dpr));
    const th = Math.max(1, Math.round(trayH * dpr));
    [els.zoomStaticCanvas, els.zoomWetCanvas].forEach((cv) => {
      if (cv.width !== tw || cv.height !== th) {
        cv.width = tw;
        cv.height = th;
      }
    });

    const ctx = els.zoomStaticCanvas.getContext('2d');
    if (!ctx) return;
    const tint = (state.meta && state.meta.paper_tint) || 'original';
    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = tint === 'dark' ? '#1c2026' : (tint === 'warm' ? '#f7f1e3' : '#ffffff');
    ctx.fillRect(0, 0, trayW, trayH);

    const ps = state.pageStates.get(zb.pageIdx);
    if (ps && ps.mounted && ps.dom.img && ps.dom.img.complete && ps.dom.img.naturalWidth > 0) {
      const natW = ps.dom.img.naturalWidth;
      const natH = ps.dom.img.naturalHeight;
      const sx = (zb.x / 1000) * natW;
      const sy = (zb.y / 1000) * natH;
      const sw = Math.max(1, (zb.w / 1000) * natW);
      const sh = Math.max(1, (zb.h / 1000) * natH);
      ctx.save();
      if (tint === 'warm') ctx.filter = 'sepia(0.18) brightness(0.98)';
      else if (tint === 'dark') ctx.filter = 'invert(0.9) hue-rotate(180deg) contrast(0.92)';
      ctx.drawImage(ps.dom.img, sx, sy, sw, sh, 0, 0, trayW, trayH);
      ctx.restore();
    }

    // 仅在放大框内绘制辅助横线（纯视觉辅助，不写入书页图层）
    if (zb.showGuides) {
      ctx.save();
      ctx.strokeStyle = tint === 'dark' ? 'rgba(94, 234, 212, 0.2)' : 'rgba(21, 122, 94, 0.16)';
      ctx.lineWidth = 1;
      [0.32, 0.62, 0.86].forEach((ratio) => {
        const gy = Math.round(trayH * ratio) + 0.5;
        ctx.beginPath();
        ctx.moveTo(0, gy);
        ctx.lineTo(trayW, gy);
        ctx.stroke();
      });
      ctx.restore();
    }

    // 合成当前页可见图层中的笔迹、遮罩与文字批注预览（等比映射到放大框）
    if (ps && ps.loaded) {
      const fullVirtualW = (1000 / Math.max(1, zb.w)) * trayW;
      const fullVirtualH = (1000 / Math.max(1, zb.h)) * trayH;
      const offX = -(zb.x / Math.max(1, zb.w)) * trayW;
      const offY = -(zb.y / Math.max(1, zb.h)) * trayH;
      const layers = (state.meta && state.meta.layers) || [];

      ctx.save();
      ctx.translate(offX, offY);
      layers.forEach((layer) => {
        if (!layer.visible) return;
        const list = (ps.ann.strokes || []).filter((s) => s.layer_id === layer.id);
        if (list.length) {
          ctx.save();
          ctx.globalAlpha = Number(layer.opacity ?? 1);
          renderStrokeListToCtx(ctx, list, fullVirtualW, fullVirtualH, { isFinal: true });
          ctx.restore();
        }
        const masks = (ps.ann.masks || []).filter((m) => m.layer_id === layer.id && !state.revealedMasks.has(m.id));
        if (masks.length) {
          ctx.save();
          ctx.fillStyle = 'rgba(235, 238, 242, 0.88)';
          ctx.strokeStyle = 'rgba(24, 34, 46, 0.22)';
          ctx.lineWidth = 1;
          masks.forEach((mk) => {
            const mx = (mk.x / 1000) * fullVirtualW;
            const my = (mk.y / 1000) * fullVirtualH;
            const mw = (mk.w / 1000) * fullVirtualW;
            const mh = (mk.h / 1000) * fullVirtualH;
            ctx.fillRect(mx, my, mw, mh);
            ctx.strokeRect(mx, my, mw, mh);
          });
          ctx.restore();
        }
        const texts = (ps.ann.texts || []).filter((t) => t.layer_id === layer.id);
        if (texts.length) {
          ctx.save();
          ctx.globalAlpha = Number(layer.opacity ?? 1) * 0.92;
          texts.forEach((tx) => {
            const txX = (tx.x / 1000) * fullVirtualW;
            const txY = (tx.y / 1000) * fullVirtualH;
            const fontPx = Math.max(13, Math.round((Number(tx.font_size) || 15) * (fullVirtualW / 840)));
            ctx.font = `${fontPx}px "Microsoft YaHei", sans-serif`;
            const preview = String(tx.text || '').split('\n')[0].slice(0, 42);
            const twBox = Math.min((tx.width / 1000) * fullVirtualW, ctx.measureText(preview).width + 16);
            ctx.fillStyle = 'rgba(255, 253, 245, 0.92)';
            ctx.strokeStyle = 'rgba(24, 34, 46, 0.18)';
            ctx.fillRect(txX, txY, twBox, fontPx + 10);
            ctx.strokeRect(txX, txY, twBox, fontPx + 10);
            ctx.fillStyle = tx.color || '#1c242b';
            ctx.fillText(preview, txX + 7, txY + fontPx + 1);
          });
          ctx.restore();
        }
      });
      ctx.restore();
    }
    ctx.restore();
  }

  function moveZoomBox(dir) {
    const zb = state.zoomBox;
    if (!zb.open) return;
    if (dir === 'left') {
      zb.x = round2(Math.max(0, zb.x - zb.w * 0.55));
    } else if (dir === 'right') {
      if (zb.x + zb.w >= 992) {
        zb.x = round2(Math.max(0, Math.min(1000 - zb.w, zb.originX)));
        zb.y = round2(Math.min(1000 - zb.h, zb.y + zb.h * 0.85));
      } else {
        zb.x = round2(Math.min(1000 - zb.w, zb.x + zb.w * 0.55));
      }
    } else if (dir === 'newline') {
      zb.x = round2(Math.max(0, Math.min(1000 - zb.w, zb.originX)));
      zb.y = round2(Math.min(1000 - zb.h, zb.y + zb.h * 0.85));
    }
    renderZoomBoxTarget();
    renderZoomBoxStatic();
  }

  function bindZoomBoxCanvasEvents() {
    const wetCanvas = els.zoomWetCanvas;
    if (!wetCanvas) return;
    const engine = window.WhiteboardInkEngine;
    let drawSession = null;
    let eraseSession = null;

    const toTrayAndNorm = (evt) => {
      const rect = wetCanvas.getBoundingClientRect();
      const lx = evt.clientX - rect.left;
      const ly = evt.clientY - rect.top;
      const zb = state.zoomBox;
      const nx = zb.x + (lx / Math.max(1, rect.width)) * zb.w;
      const ny = zb.y + (ly / Math.max(1, rect.height)) * zb.h;
      return { lx, ly, nx, ny, trayW: rect.width, trayH: rect.height };
    };

    const drawTrayWet = (strokeObj, predictedPts = []) => {
      const ctx = wetCanvas.getContext('2d');
      if (!ctx) return;
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const trayW = wetCanvas.width / dpr;
      const trayH = wetCanvas.height / dpr;
      const zb = state.zoomBox;
      ctx.save();
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, trayW, trayH);
      if (strokeObj) {
        const layer = getActiveLayer();
        ctx.globalAlpha = Number(layer?.opacity ?? 1);
        const fullVirtualW = (1000 / Math.max(1, zb.w)) * trayW;
        const fullVirtualH = (1000 / Math.max(1, zb.h)) * trayH;
        ctx.translate(-(zb.x / Math.max(1, zb.w)) * trayW, -(zb.y / Math.max(1, zb.h)) * trayH);
        const merged = predictedPts.length
          ? { ...strokeObj, points: strokeObj.points.concat(predictedPts) }
          : strokeObj;
        renderStrokeListToCtx(ctx, [merged], fullVirtualW, fullVirtualH, { isFinal: false });
      }
      ctx.restore();
    };

    const clearTrayWet = () => {
      const ctx = wetCanvas.getContext('2d');
      if (ctx) ctx.clearRect(0, 0, wetCanvas.width, wetCanvas.height);
    };

    wetCanvas.addEventListener('pointerdown', (evt) => {
      if (!state.zoomBox.open) return;
      if (evt.button !== 0 && evt.pointerType === 'mouse') return;
      if (state.palmReject && evt.pointerType === 'touch') return;
      if (zoomAutoAdvTimer) {
        clearTimeout(zoomAutoAdvTimer);
        zoomAutoAdvTimer = null;
      }
      if (!canEditActiveLayer()) return;
      evt.preventDefault();

      const zb = state.zoomBox;
      const pos = toTrayAndNorm(evt);

      // 橡皮擦或数位笔笔尾橡皮
      if (state.activeTool === 'eraser' || (evt.pointerType === 'pen' && evt.buttons === 32)) {
        wetCanvas.setPointerCapture(evt.pointerId);
        eraseSession = { pointerId: evt.pointerId, hitIds: new Set() };
        eraseAtPoint(zb.pageIdx, pos.nx, pos.ny, eraseSession);
        return;
      }

      const pen = activePenConfig() || state.penSlots[0];
      wetCanvas.setPointerCapture(evt.pointerId);

      const preset = engine && engine.WRITING_NIB_PRESETS ? (engine.WRITING_NIB_PRESETS[pen.nib] || engine.WRITING_NIB_PRESETS.fountain) : null;
      const filter = engine && engine.createOneEuroFilter2D
        ? engine.createOneEuroFilter2D(preset || { minCutoff: 1.9, beta: 0.11, dCutoff: 5.0 })
        : null;

      // 放大框内用舒适字号写字 -> 换算为页内精细归一化笔宽
      const trayScaleX = pos.trayW / Math.max(1, zb.w);
      const baseNormW = Math.max(0.6, pen.width / Math.max(0.1, trayScaleX));
      const initW = computePointNormWidth(evt, pen, baseNormW);
      const filtered = filter
        ? filter.filter(pos.nx, pos.ny, evt.timeStamp, { scale: trayScaleX })
        : { x: pos.nx, y: pos.ny, time: evt.timeStamp };

      drawSession = {
        pointerId: evt.pointerId,
        pageIdx: zb.pageIdx,
        pen,
        baseNormW,
        trayScaleX,
        trayW: pos.trayW,
        maxTrayX: pos.lx,
        filter,
        stroke: {
          id: uid('st'),
          layer_id: state.meta.active_layer_id,
          nib: pen.nib,
          color: pen.color,
          width: round2(baseNormW),
          alpha: pen.alpha,
          points: [[round2(filtered.x), round2(filtered.y), round2(initW), round1(filtered.time)]],
        },
      };
      drawTrayWet(drawSession.stroke);
    });

    wetCanvas.addEventListener('pointermove', (evt) => {
      if (eraseSession && evt.pointerId === eraseSession.pointerId) {
        const pos = toTrayAndNorm(evt);
        eraseAtPoint(state.zoomBox.pageIdx, pos.nx, pos.ny, eraseSession);
        return;
      }
      if (!drawSession || evt.pointerId !== drawSession.pointerId) return;
      evt.preventDefault();
      const events = typeof evt.getCoalescedEvents === 'function' ? evt.getCoalescedEvents() : [evt];
      const list = events.length ? events : [evt];
      const pts = drawSession.stroke.points;

      for (let i = 0; i < list.length; i += 1) {
        const ce = list[i];
        const p = toTrayAndNorm(ce);
        if (p.lx > drawSession.maxTrayX) drawSession.maxTrayX = p.lx;
        const f = drawSession.filter
          ? drawSession.filter.filter(p.nx, p.ny, ce.timeStamp || evt.timeStamp, { scale: drawSession.trayScaleX })
          : { x: p.nx, y: p.ny, time: ce.timeStamp || evt.timeStamp };
        const prev = pts[pts.length - 1];
        if (prev && Math.hypot((f.x - prev[0]) * drawSession.trayScaleX, (f.y - prev[1]) * drawSession.trayScaleX) < 0.45) {
          continue;
        }
        const pw = computePointNormWidth(ce, drawSession.pen, drawSession.baseNormW);
        pts.push([round2(f.x), round2(f.y), round2(pw), round1(f.time)]);
      }

      const predPts = [];
      if (typeof evt.getPredictedEvents === 'function') {
        const rawPred = evt.getPredictedEvents();
        const limit = Math.min(2, rawPred ? rawPred.length : 0);
        const last = pts[pts.length - 1];
        for (let i = 0; i < limit; i += 1) {
          const pe = rawPred[i];
          const pp = toTrayAndNorm(pe);
          if (last && Math.hypot((pp.nx - last[0]) * drawSession.trayScaleX, (pp.ny - last[1]) * drawSession.trayScaleX) > 26) break;
          predPts.push([round2(pp.nx), round2(pp.ny), last ? last[2] : drawSession.baseNormW, round1(pe.timeStamp || evt.timeStamp)]);
        }
      }
      drawTrayWet(drawSession.stroke, predPts);
    });

    const finishTrayPointer = (evt) => {
      if (eraseSession && evt.pointerId === eraseSession.pointerId) {
        const es = eraseSession;
        eraseSession = null;
        if (es.hitIds.size > 0) {
          mutatePageAnn(state.zoomBox.pageIdx, (ann) => {
            ann.strokes = ann.strokes.filter((s) => !es.hitIds.has(s.id));
          });
        }
        return;
      }
      if (!drawSession || evt.pointerId !== drawSession.pointerId) return;
      const ds = drawSession;
      drawSession = null;
      clearTrayWet();
      if (ds.stroke.points.length > 0) {
        mutatePageAnn(ds.pageIdx, (ann) => {
          ann.strokes.push(ds.stroke);
        });
      }
      // 自动右移续写：笔迹进入右侧 18% 淡绿区后短暂停顿自动平移，避免中文多笔画写一半滑走
      if (state.zoomBox.open && state.zoomBox.autoAdvance && ds.maxTrayX >= ds.trayW * 0.82) {
        if (zoomAutoAdvTimer) clearTimeout(zoomAutoAdvTimer);
        zoomAutoAdvTimer = setTimeout(() => {
          zoomAutoAdvTimer = null;
          if (state.zoomBox.open && state.zoomBox.autoAdvance) {
            moveZoomBox('right');
          }
        }, 550);
      }
    };

    wetCanvas.addEventListener('pointerup', finishTrayPointer);
    wetCanvas.addEventListener('pointercancel', finishTrayPointer);
  }

  // ==================== V2-2：随手框选摘题弹窗 ====================
  function openSnipModal(pageIdx, bbox) {
    if (!els.snipModal || !state.paperId) return;
    state.pendingSnip = { pageIdx, bbox };
    const maxNum = state.anchors.reduce((mx, a) => Math.max(mx, Number(a.number) || 0), 0);
    if (els.snipNumberInput) els.snipNumberInput.value = String(maxNum + 1);
    if (els.snipTypeSelect) els.snipTypeSelect.value = 'unknown';
    if (els.snipSectionInput) els.snipSectionInput.value = '';
    if (els.snipSummary) {
      const wPct = Math.max(1, Math.round((bbox[2] - bbox[0]) / 10));
      const hPct = Math.max(1, Math.round((bbox[3] - bbox[1]) / 10));
      els.snipSummary.textContent = `已在第 ${pageIdx + 1} 页框选题目区域（宽 ${wPct}% × 高 ${hPct}%）。`;
    }
    els.snipModal.hidden = false;
    if (els.snipNumberInput) {
      els.snipNumberInput.focus();
      els.snipNumberInput.select();
    }
  }

  function closeSnipModal() {
    state.pendingSnip = null;
    if (els.snipModal) els.snipModal.hidden = true;
  }

  async function confirmSnipQuestion() {
    if (!state.pendingSnip || !state.paperId || !els.snipConfirmBtn) return;
    const { pageIdx, bbox } = state.pendingSnip;
    const number = Number(els.snipNumberInput ? els.snipNumberInput.value : 0);
    const questionType = els.snipTypeSelect ? els.snipTypeSelect.value : 'unknown';
    const section = els.snipSectionInput ? els.snipSectionInput.value.trim() : '';

    els.snipConfirmBtn.disabled = true;
    els.snipConfirmBtn.textContent = '摘录中…';
    try {
      const res = await apiJson(`/api/reader/documents/${encodeURIComponent(state.paperId)}/snip-question`, {
        method: 'POST',
        body: JSON.stringify({
          page_idx: pageIdx,
          bbox,
          number: Number.isInteger(number) && number >= 1 ? number : undefined,
          question_type: questionType,
          section,
        }),
      });
      const anchor = res.anchor;
      if (anchor) {
        state.anchors.push(anchor);
        (anchor.regions || []).forEach((reg) => {
          if (!state.anchorsByPage.has(reg.page_idx)) state.anchorsByPage.set(reg.page_idx, []);
          state.anchorsByPage.get(reg.page_idx).push({ anchor, bbox: reg.bbox });
        });
      }
      const ps = state.pageStates.get(pageIdx);
      if (ps) {
        ps.spec.question_count = Number(ps.spec.question_count || 0) + 1;
        const cap = ps.dom.wrap.querySelector('.rd-page-caption');
        if (cap) {
          cap.textContent = `第 ${pageIdx + 1} / ${state.pages.length} 页 · ${ps.spec.question_count} 题`;
        }
      }
      const shelfItem = state.documents.find((d) => d.paper_id === state.paperId);
      if (shelfItem) shelfItem.question_count = Number(shelfItem.question_count || 0) + 1;
      if (state.meta && !state.meta.show_question_anchors) {
        applyAnchorVisibility(true);
      }
      renderPageAnchors(pageIdx);
      renderThumbs();
      renderShelf();
      updateCurrentPageStats();
      closeSnipModal();
      showToast(res.message || '已摘录到待核对队列', 2800);
      if (res.question_id) void selectQuestion(res.question_id);
    } catch (err) {
      showToast(err.message || '摘题失败', 3200);
    } finally {
      els.snipConfirmBtn.disabled = false;
      els.snipConfirmBtn.textContent = '确认摘录';
    }
  }

  // ==================== V2-3：按图层无损导出 PDF 弹窗 ====================
  function openExportModal() {
    if (!state.paperId || !state.meta || !els.exportModal) {
      showToast('请先打开一份资料再导出');
      return;
    }
    state.exportScope = 'all';
    if (els.exportScopeSeg) {
      els.exportScopeSeg.querySelectorAll('button[data-export-scope]').forEach((btn) => {
        btn.classList.toggle('is-active', btn.dataset.exportScope === state.exportScope);
      });
    }
    if (els.exportLayerList) {
      const layers = state.meta.layers || [];
      els.exportLayerList.innerHTML = layers
        .map((layer) => `
          <label class="rd-check-line">
            <input type="checkbox" value="${escapeHtml(layer.id)}" ${layer.visible ? 'checked' : ''}>
            <span>${escapeHtml(layer.name)}</span>
            <span class="rd-pill-tag" style="margin-left:auto">${layer.visible ? '当前显示' : '当前隐藏'} · ${Math.round((layer.opacity ?? 1) * 100)}%</span>
          </label>
        `)
        .join('');
    }
    if (els.exportMasksChk) els.exportMasksChk.checked = true;
    els.exportModal.hidden = false;
  }

  function closeExportModal() {
    if (els.exportModal) els.exportModal.hidden = true;
  }

  async function confirmExportPdf() {
    if (!state.paperId || !els.exportConfirmBtn) return;
    // 若当前页或图层元数据有防抖未落盘的改动，先立即落盘确保导出最新笔迹与图层
    await flushAllDirty();

    const layerIds = els.exportLayerList
      ? Array.from(els.exportLayerList.querySelectorAll('input[type="checkbox"]:checked')).map((el) => el.value)
      : [];
    const includeMasks = Boolean(els.exportMasksChk ? els.exportMasksChk.checked : true);

    els.exportConfirmBtn.disabled = true;
    els.exportConfirmBtn.textContent = '正在生成 PDF…';
    try {
      const resp = await fetch(`/api/reader/documents/${encodeURIComponent(state.paperId)}/export-pdf`, {
        method: 'POST',
        headers: {
          'X-QB-Request': '1',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          layer_ids: layerIds,
          page_scope: state.exportScope,
          page_idx: state.currentPageIdx,
          include_masks: includeMasks,
        }),
      });
      if (!resp.ok) {
        const errData = await resp.json().catch(() => ({}));
        throw new Error(errData.error || `导出 PDF 失败 (${resp.status})`);
      }
      const blob = await resp.blob();
      const cd = resp.headers.get('Content-Disposition') || '';
      let filename = `${(state.doc && state.doc.name) || '资料'}-带批注副本.pdf`;
      const starMatch = cd.match(/filename\*=UTF-8''([^;]+)/i);
      if (starMatch && starMatch[1]) {
        try {
          filename = decodeURIComponent(starMatch[1]);
        } catch (_) {
          /* fallback filename */
        }
      }
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
      closeExportModal();
      showToast(`已生成并下载无损批注 PDF：${filename}`, 3000);
    } catch (err) {
      showToast(err.message || '导出带批注 PDF 失败', 3400);
    } finally {
      els.exportConfirmBtn.disabled = false;
      els.exportConfirmBtn.textContent = '生成并下载 PDF';
    }
  }

  // ==================== 事件绑定 ====================
  let globalEventsBound = false;
  function bindGlobalEvents() {
    if (globalEventsBound) return;
    globalEventsBound = true;
    if (els.enableNowBtn) els.enableNowBtn.addEventListener('click', () => void enablePluginNow());

    els.toggleLeftBtn.addEventListener('click', () => {
      const nextHidden = !els.leftPane.hidden;
      els.leftPane.hidden = nextHidden;
      els.toggleLeftBtn.classList.toggle('is-active', !nextHidden);
      els.toggleLeftBtn.setAttribute('aria-pressed', String(!nextHidden));
      resizeAllPages();
    });

    els.toggleRightBtn.addEventListener('click', () => {
      const nextHidden = !els.rightPane.hidden;
      els.rightPane.hidden = nextHidden;
      els.toggleRightBtn.classList.toggle('is-active', !nextHidden);
      els.toggleRightBtn.setAttribute('aria-pressed', String(!nextHidden));
      resizeAllPages();
    });

    document.querySelectorAll('button[data-rd-left-tab]').forEach((btn) => {
      btn.addEventListener('click', () => switchLeftTab(btn.dataset.rdLeftTab));
    });
    document.querySelectorAll('button[data-rd-right-tab]').forEach((btn) => {
      btn.addEventListener('click', () => switchRightTab(btn.dataset.rdRightTab));
    });

    els.toolbar.addEventListener('click', (evt) => {
      const btn = evt.target.closest('button[data-rd-tool]');
      if (!btn) return;
      selectTool(btn.dataset.rdTool);
    });

    // V2: Zoom Box controls
    if (els.zoomBoxToggleBtn) els.zoomBoxToggleBtn.addEventListener('click', () => toggleZoomBox());
    if (els.zoomCloseBtn) els.zoomCloseBtn.addEventListener('click', () => toggleZoomBox(false));
    if (els.zoomLeftBtn) els.zoomLeftBtn.addEventListener('click', () => moveZoomBox('left'));
    if (els.zoomRightBtn) els.zoomRightBtn.addEventListener('click', () => moveZoomBox('right'));
    if (els.zoomNewlineBtn) els.zoomNewlineBtn.addEventListener('click', () => moveZoomBox('newline'));
    if (els.zoomMagGroup) {
      els.zoomMagGroup.addEventListener('click', (evt) => {
        const btn = evt.target.closest('button[data-rd-zoom-w]');
        if (!btn) return;
        const w = Number(btn.dataset.rdZoomW);
        if (!Number.isFinite(w)) return;
        state.zoomBox.w = Math.max(160, Math.min(640, w));
        els.zoomMagGroup.querySelectorAll('button[data-rd-zoom-w]').forEach((b) => b.classList.toggle('is-active', b === btn));
        syncZoomBoxAspect();
        renderZoomBoxTarget();
        renderZoomBoxStatic();
      });
    }
    if (els.zoomGuideBtn) {
      els.zoomGuideBtn.addEventListener('click', () => {
        state.zoomBox.showGuides = !state.zoomBox.showGuides;
        els.zoomGuideBtn.classList.toggle('is-active', state.zoomBox.showGuides);
        els.zoomGuideBtn.setAttribute('aria-pressed', String(state.zoomBox.showGuides));
        renderZoomBoxStatic();
      });
    }
    if (els.zoomAutoAdvBtn) {
      els.zoomAutoAdvBtn.addEventListener('click', () => {
        state.zoomBox.autoAdvance = !state.zoomBox.autoAdvance;
        els.zoomAutoAdvBtn.classList.toggle('is-active', state.zoomBox.autoAdvance);
        els.zoomAutoAdvBtn.setAttribute('aria-pressed', String(state.zoomBox.autoAdvance));
        if (els.zoomAdvanceZone) els.zoomAdvanceZone.hidden = !state.zoomBox.autoAdvance;
      });
    }
    bindZoomBoxCanvasEvents();

    // V2: Snip Question modal
    if (els.snipCancelTop) els.snipCancelTop.addEventListener('click', closeSnipModal);
    if (els.snipCancelBtn) els.snipCancelBtn.addEventListener('click', closeSnipModal);
    if (els.snipConfirmBtn) els.snipConfirmBtn.addEventListener('click', () => void confirmSnipQuestion());
    if (els.snipModal) {
      els.snipModal.addEventListener('click', (evt) => {
        if (evt.target === els.snipModal) closeSnipModal();
      });
    }

    // V2: Export Annotated PDF modal
    if (els.exportPdfBtn) els.exportPdfBtn.addEventListener('click', openExportModal);
    if (els.exportCancelTop) els.exportCancelTop.addEventListener('click', closeExportModal);
    if (els.exportCancelBtn) els.exportCancelBtn.addEventListener('click', closeExportModal);
    if (els.exportConfirmBtn) els.exportConfirmBtn.addEventListener('click', () => void confirmExportPdf());
    if (els.exportScopeSeg) {
      els.exportScopeSeg.addEventListener('click', (evt) => {
        const btn = evt.target.closest('button[data-export-scope]');
        if (!btn) return;
        state.exportScope = btn.dataset.exportScope;
        els.exportScopeSeg.querySelectorAll('button[data-export-scope]').forEach((b) => {
          b.classList.toggle('is-active', b === btn);
        });
      });
    }
    if (els.exportModal) {
      els.exportModal.addEventListener('click', (evt) => {
        if (evt.target === els.exportModal) closeExportModal();
      });
    }

    els.undoBtn.addEventListener('click', undoCurrentPage);
    els.redoBtn.addEventListener('click', redoCurrentPage);

    els.pageInput.addEventListener('change', () => {
      const p1 = Number(els.pageInput.value);
      if (Number.isInteger(p1) && p1 >= 1 && p1 <= state.pages.length) {
        scrollToPage(p1 - 1);
      } else {
        els.pageInput.value = String(state.currentPageIdx + 1);
      }
      els.pageInput.blur();
    });
    els.pageInput.addEventListener('keydown', (evt) => {
      if (evt.key === 'Enter') {
        evt.preventDefault();
        els.pageInput.dispatchEvent(new Event('change'));
      }
    });

    els.zoomOutBtn.addEventListener('click', () => setZoom(((state.meta && state.meta.zoom) || 1) - 0.15));
    els.zoomInBtn.addEventListener('click', () => setZoom(((state.meta && state.meta.zoom) || 1) + 0.15));
    els.zoomResetBtn.addEventListener('click', () => setZoom(1.0));

    els.tintBtn.addEventListener('click', () => {
      const cur = (state.meta && state.meta.paper_tint) || 'original';
      const next = TINT_ORDER[(TINT_ORDER.indexOf(cur) + 1) % TINT_ORDER.length];
      applyTint(next);
    });

    els.anchorToggleBtn.addEventListener('click', () => {
      applyAnchorVisibility(!(state.meta && state.meta.show_question_anchors));
    });

    els.bookmarkBtn.addEventListener('click', () => {
      if (!state.meta) return;
      const bms = state.meta.bookmarks || [];
      const existsIdx = bms.findIndex((bm) => bm.page_idx === state.currentPageIdx);
      if (existsIdx >= 0) {
        bms.splice(existsIdx, 1);
        showToast(`已取消第 ${state.currentPageIdx + 1} 页书签`);
      } else {
        bms.push({ page_idx: state.currentPageIdx, label: `第 ${state.currentPageIdx + 1} 页` });
        bms.sort((a, b) => a.page_idx - b.page_idx);
        showToast(`已收藏第 ${state.currentPageIdx + 1} 页书签`);
      }
      state.meta.bookmarks = bms;
      updateBookmarkButton();
      renderTocAndBookmarks();
      scheduleMetaSave();
    });

    // Pen popover
    els.popColors.addEventListener('click', (evt) => {
      const sw = evt.target.closest('button[data-rd-hex]');
      if (!sw || state.openPenPopSlot === null) return;
      const pen = state.penSlots[state.openPenPopSlot];
      pen.color = sw.dataset.rdHex;
      const bar = els.toolbar.querySelector(`[data-rd-bar="pen-${state.openPenPopSlot}"]`);
      if (bar) bar.style.background = pen.color;
      openPenPopover(state.openPenPopSlot);
    });
    els.popWidthSlider.addEventListener('input', () => {
      if (state.openPenPopSlot === null) return;
      const pen = state.penSlots[state.openPenPopSlot];
      pen.width = Number(els.popWidthSlider.value) || pen.width;
      els.popWidthVal.textContent = String(pen.width);
    });
    els.popNibGroup.addEventListener('click', (evt) => {
      const btn = evt.target.closest('button[data-rd-nib]');
      if (!btn || state.openPenPopSlot === null) return;
      state.penSlots[state.openPenPopSlot].nib = btn.dataset.rdNib;
      openPenPopover(state.openPenPopSlot);
    });
    els.palmRejectChk.addEventListener('change', () => {
      state.palmReject = Boolean(els.palmRejectChk.checked);
    });

    // Shelf search & filters
    els.shelfSearchInput.addEventListener('input', () => {
      state.shelfQuery = els.shelfSearchInput.value;
      renderShelf();
    });
    document.querySelectorAll('button[data-rd-mat]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.shelfFilterMat = btn.dataset.rdMat;
        document.querySelectorAll('button[data-rd-mat]').forEach((b) => b.classList.toggle('is-active', b === btn));
        renderShelf();
      });
    });
    els.shelfList.addEventListener('click', (evt) => {
      const item = evt.target.closest('button[data-rd-paper]');
      if (!item) return;
      void openDocument(item.dataset.rdPaper);
    });

    // TOC / Bookmarks / Thumbs jumps
    const handleJumpClick = (evt) => {
      const btn = evt.target.closest('[data-rd-jump]');
      if (!btn) return;
      const idx = Number(btn.dataset.rdJump);
      if (Number.isInteger(idx)) scrollToPage(idx);
    };
    els.bookmarkList.addEventListener('click', handleJumpClick);
    els.tocList.addEventListener('click', handleJumpClick);
    els.thumbGrid.addEventListener('click', handleJumpClick);
    if (els.thumbFilters) {
      els.thumbFilters.addEventListener('click', (evt) => {
        const btn = evt.target.closest('button[data-rd-thumb-filter]');
        if (!btn) return;
        state.thumbFilter = btn.dataset.rdThumbFilter || 'all';
        els.thumbFilters.querySelectorAll('button[data-rd-thumb-filter]').forEach((b) => {
          b.classList.toggle('is-active', b === btn);
        });
        renderThumbs();
      });
    }

    if (els.toggleMasksBtn) {
      els.toggleMasksBtn.addEventListener('click', () => {
        const ps = state.pageStates.get(state.currentPageIdx);
        if (!ps || !ps.loaded) return;
        const layerMap = getLayerMap();
        const visMasks = (ps.ann.masks || []).filter((mk) => {
          const l = layerMap.get(mk.layer_id);
          return !l || l.visible;
        });
        if (!visMasks.length) return;
        const allRevealed = visMasks.every((mk) => state.revealedMasks.has(mk.id));
        visMasks.forEach((mk) => {
          if (allRevealed) state.revealedMasks.delete(mk.id);
          else state.revealedMasks.add(mk.id);
        });
        renderPageOverlays(state.currentPageIdx);
        updateCurrentPageStats();
        if (state.zoomBox.open && state.zoomBox.pageIdx === state.currentPageIdx) renderZoomBoxStatic();
      });
    }

    // Layer management
    els.addLayerBtn.addEventListener('click', () => {
      if (!state.meta) return;
      if (state.meta.layers.length >= 12) {
        showToast('最多支持 12 个独立图层');
        return;
      }
      const nextNum = state.meta.layers.length + 1;
      const name = window.prompt('新建图层名称（例如：高三2班板书、易错点批注）', `自定义图层 ${nextNum}`);
      if (name === null) return;
      const newLayer = {
        id: uid('layer'),
        name: name.trim() || `自定义图层 ${nextNum}`,
        visible: true,
        locked: false,
        opacity: 1.0,
      };
      state.meta.layers.push(newLayer);
      state.meta.active_layer_id = newLayer.id;
      renderLayerList();
      scheduleMetaSave();
      showToast(`已新建并切换到图层「${newLayer.name}」`);
    });

    els.clearLayerPageBtn.addEventListener('click', () => {
      const layer = getActiveLayer();
      if (!layer || !canEditActiveLayer()) return;
      const ps = state.pageStates.get(state.currentPageIdx);
      if (!ps || !ps.loaded) return;
      const hasAny = ps.ann.strokes.some((s) => s.layer_id === layer.id)
        || ps.ann.texts.some((t) => t.layer_id === layer.id)
        || ps.ann.masks.some((m) => m.layer_id === layer.id);
      if (!hasAny) {
        showToast(`当前页在「${layer.name}」上暂无批注`);
        return;
      }
      mutatePageAnn(state.currentPageIdx, (ann) => {
        ann.strokes = ann.strokes.filter((s) => s.layer_id !== layer.id);
        ann.texts = ann.texts.filter((t) => t.layer_id !== layer.id);
        ann.masks = ann.masks.filter((m) => m.layer_id !== layer.id);
      });
      showToast(`已清空第 ${state.currentPageIdx + 1} 页「${layer.name}」（Ctrl+Z 可撤销）`);
    });

    els.layerList.addEventListener('click', (evt) => {
      if (!state.meta) return;
      const card = evt.target.closest('.rd-layer-item');
      if (!card) return;
      const lid = card.dataset.rdLayer;
      const layer = state.meta.layers.find((l) => l.id === lid);
      if (!layer) return;

      const actBtn = evt.target.closest('button[data-layer-act]');
      if (actBtn) {
        evt.stopPropagation();
        const act = actBtn.dataset.layerAct;
        if (act === 'vis') {
          layer.visible = !layer.visible;
          renderLayerList();
          rerenderAllMountedPages();
          scheduleMetaSave();
        } else if (act === 'lock') {
          layer.locked = !layer.locked;
          renderLayerList();
          rerenderAllMountedPages();
          scheduleMetaSave();
        } else if (act === 'del' && state.meta.layers.length > 1) {
          state.meta.layers = state.meta.layers.filter((l) => l.id !== lid);
          if (state.meta.active_layer_id === lid) {
            state.meta.active_layer_id = state.meta.layers[0].id;
          }
          renderLayerList();
          rerenderAllMountedPages();
          scheduleMetaSave();
        }
        return;
      }

      if (evt.target.tagName === 'INPUT') return;
      state.meta.active_layer_id = lid;
      renderLayerList();
      scheduleMetaSave();
    });

    els.layerList.addEventListener('dblclick', (evt) => {
      const nameEl = evt.target.closest('.rd-layer-name');
      const card = evt.target.closest('.rd-layer-item');
      if (!nameEl || !card || !state.meta) return;
      const layer = state.meta.layers.find((l) => l.id === card.dataset.rdLayer);
      if (!layer) return;
      const renamed = window.prompt('重命名图层', layer.name);
      if (renamed !== null && renamed.trim()) {
        layer.name = renamed.trim().slice(0, 60);
        renderLayerList();
        scheduleMetaSave();
      }
    });

    els.layerList.addEventListener('input', (evt) => {
      const slider = evt.target.closest('input[data-layer-opacity]');
      if (!slider || !state.meta) return;
      const layer = state.meta.layers.find((l) => l.id === slider.dataset.layerOpacity);
      if (!layer) return;
      layer.opacity = Number(slider.value) || 1;
      const valSpan = slider.nextElementSibling;
      if (valSpan) valSpan.textContent = `${Math.round(layer.opacity * 100)}%`;
      rerenderAllMountedPages();
      scheduleMetaSave();
    });

    // Global click dismiss popover
    document.addEventListener('pointerdown', (evt) => {
      if (!els.penPopover.hidden && !els.penPopover.contains(evt.target) && !els.toolbar.contains(evt.target)) {
        closePenPopover();
      }
    });

    // Keyboard shortcuts
    document.addEventListener('keydown', (evt) => {
      if (evt.key === 'Escape') {
        if (els.snipModal && !els.snipModal.hidden) {
          evt.preventDefault();
          closeSnipModal();
          return;
        }
        if (els.exportModal && !els.exportModal.hidden) {
          evt.preventDefault();
          closeExportModal();
          return;
        }
        if (els.penPopover && !els.penPopover.hidden) {
          closePenPopover();
          return;
        }
      }
      if ((els.snipModal && !els.snipModal.hidden) || (els.exportModal && !els.exportModal.hidden)) return;
      const tag = (evt.target && evt.target.tagName) || '';
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || evt.target?.isContentEditable) return;

      if ((evt.ctrlKey || evt.metaKey) && evt.key.toLowerCase() === 's') {
        evt.preventDefault();
        void flushAllDirty().then(() => showToast('已立即无损保存所有图层'));
        return;
      }
      // #91: Ctrl+Z / Ctrl+Shift+Z / Ctrl+Y 统一由 window.Undo (reader 作用域适配器) 处理，此处仅保留裸键 z 放大镜。
      if (evt.code === 'Space' && !evt.ctrlKey && !evt.metaKey && !evt.altKey) {
        evt.preventDefault();
        if (!state.spacePanning) {
          state.spacePanning = true;
          if (els.viewport) els.viewport.classList.add('is-space-pan');
        }
        return;
      }
      if (evt.ctrlKey || evt.metaKey || evt.altKey) return;
      const key = evt.key.toLowerCase();
      if (key === 'v') selectTool('browse');
      else if (key === '1') selectTool('pen-0');
      else if (key === '2') selectTool('pen-1');
      else if (key === '3') selectTool('pen-2');
      else if (key === 't') selectTool('text');
      else if (key === 'm') selectTool('mask');
      else if (key === 'q') selectTool('snip');
      else if (key === 'e') selectTool('eraser');
      else if (key === 'l') selectTool('laser');
      else if (key === 'z') toggleZoomBox();
      else if (evt.key === 'PageDown' && state.currentPageIdx + 1 < state.pages.length) {
        evt.preventDefault();
        scrollToPage(state.currentPageIdx + 1);
      } else if (evt.key === 'PageUp' && state.currentPageIdx > 0) {
        evt.preventDefault();
        scrollToPage(state.currentPageIdx - 1);
      }
    });

    // Space-hold or middle-mouse drag hand-pan over viewport (never leaves current pen tool)
    document.addEventListener('keyup', (evt) => {
      if (evt.code === 'Space' && state.spacePanning) {
        state.spacePanning = false;
        if (els.viewport) els.viewport.classList.remove('is-space-pan', 'is-panning');
      }
    });
    window.addEventListener('blur', () => {
      if (state.spacePanning) {
        state.spacePanning = false;
        if (els.viewport) els.viewport.classList.remove('is-space-pan', 'is-panning');
      }
    });
    if (els.viewport) {
      let panSession = null;
      els.viewport.addEventListener('pointerdown', (evt) => {
        if (!state.spacePanning && evt.button !== 1) return;
        evt.preventDefault();
        panSession = {
          pointerId: evt.pointerId,
          sx: evt.clientX,
          sy: evt.clientY,
          sl: els.viewport.scrollLeft,
          st: els.viewport.scrollTop,
        };
        els.viewport.classList.add('is-space-pan', 'is-panning');
        const onMove = (me) => {
          if (!panSession || me.pointerId !== panSession.pointerId) return;
          els.viewport.scrollLeft = panSession.sl - (me.clientX - panSession.sx);
          els.viewport.scrollTop = panSession.st - (me.clientY - panSession.sy);
        };
        const onUp = (ue) => {
          if (!panSession || ue.pointerId !== panSession.pointerId) return;
          panSession = null;
          els.viewport.classList.remove('is-panning');
          if (!state.spacePanning) els.viewport.classList.remove('is-space-pan');
          window.removeEventListener('pointermove', onMove);
          window.removeEventListener('pointerup', onUp);
        };
        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
      });
    }

    // Zero-data-loss keepalive flush when leaving page or hiding window
    window.addEventListener('pagehide', () => {
      void flushAllDirty({ keepalive: true });
    });
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') {
        void flushAllDirty({ keepalive: true });
      }
    });

    // Ctrl + Wheel zoom
    els.viewport.addEventListener(
      'wheel',
      (evt) => {
        if (!evt.ctrlKey) return;
        evt.preventDefault();
        const delta = evt.deltaY < 0 ? 0.12 : -0.12;
        setZoom(((state.meta && state.meta.zoom) || 1) + delta);
      },
      { passive: false }
    );

    window.addEventListener('resize', () => {
      if (state.pages.length) resizeAllPages();
    });

    // #91: 注册阅读器撤销适配器，接入全站唯一 Ctrl+Z/Ctrl+Shift+Z/Ctrl+Y 入口
    if (window.Undo && typeof window.Undo.scope === 'function') {
      const readerUndo = window.Undo.scope('reader');
      readerUndo.registerAdapter({
        priority: 10,
        isActive: () => !(els.snipModal && !els.snipModal.hidden) && !(els.exportModal && !els.exportModal.hidden),
        canUndo: () => {
          const ps = state.pageStates.get(state.currentPageIdx);
          return Boolean(ps && ps.undoStack.length > 0);
        },
        canRedo: () => {
          const ps = state.pageStates.get(state.currentPageIdx);
          return Boolean(ps && ps.redoStack.length > 0);
        },
        peekUndoLabel: () => '阅读器批注',
        peekRedoLabel: () => '阅读器批注',
        undo: () => {
          undoCurrentPage();
          return true;
        },
        redo: () => {
          redoCurrentPage();
          return true;
        },
      });
      window.Undo.activeScope = 'reader';
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => void boot());
  } else {
    void boot();
  }
})();
