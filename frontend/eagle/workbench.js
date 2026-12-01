    // 对齐既有题库 Devin 规范：引入公共排版与比对引擎
    const QB = window.QBRender || window.QB || {};
    window.QB = QB;

    // ================= 全局核心数据与响应式状态 =================
    // API 同源：这个页面本来就由题有据后端自己提供，接口跟着当前端口走。
    // 以前写死 8768，换个端口（比如在副本库上验收）就全打到别的服务上，
    // 表现成「加载遇到网络波动」——其实是自己打错了门。
    const API_BASE = '';

    // 标签体系分组定义（初始为空：真实标签一律由 /api/library/tags 灌入，杜绝假标签）
    const tagGroupsData = [
      { id: 'grp_knowledge', name: '考点知识', color: 'emerald', tags: [] },
      { id: 'grp_method',    name: '解题思想与方法', color: 'blue', tags: [] },
      { id: 'grp_source',    name: '真题年份与省份', color: 'amber', tags: [] }
    ];

    // 全量标签目录（保留父子关系与真实计数），供文件夹树 / 标签管理中心使用
    let tagCatalogue = [];
    let tagCatalogueRevision = 0;
    // 标签目录上一次读取失败的原因（空串 = 上次读到了）。
    // 读不到目录不是「目录是空的」，也不能当刷新成功悄悄咽下去。
    let tagCatalogueReadError = '';

    let papersData = [];
    let paperSearchKeyword = '';
    const questionsData = [];
    // 已入库题目的"源题 id"集合（core_question.id）。
    // /api/library 的条目 id 是已发布记录 uuid，真正的源题 id 在 draft_id；
    // /api/papers/{id} 的题目 id 就是源题 id。两者同源，故可用它做去重。
    const loadedSourceQuestionIds = new Set();
    let filteredQuestions = [];
    let renderedQuestionCount = 0;
    const CHUNK_SIZE = 25; // 每次增量渲染 25 题，彻底杜绝整页卡死

    // 首屏只画这一批，剩下的题目后台补拉。
    // 以前是把 810 道题一次拉完才画第一张卡片：光这一条接口就要两百多毫秒，
    // 首屏还得多等一整轮 JSON 解析跟渲染。改成先画首批，其余在后台悄悄补上，
    // 用户不用盯着空列表干等。
    const LIBRARY_FIRST_BATCH = 150;
    const LIBRARY_EAGER_PRELOAD_CAP = 2000;
    let libraryTotalCount = 0;      // 服务端给的整库题数
    let libraryBackgroundPending = false;  // 后台补拉还没完
    let libraryLoadGeneration = 0;   // 每次整库重载 +1，旧的补拉结果直接作废
    let libraryFilterSignature = ''; // 首屏渲染时的筛选快照，后台补完用来判断用户有没有中途改筛选
    // 后台补拉断在半路时的状态 { loaded, total }，null = 没断过。
    // 断了又不说话的话，用户看到的是「已呈现全部 150 道试题」，
    // 而库里其实有 810 道 —— 他会以为题库就这么大，或者数据丢了。
    let libraryLoadIncomplete = null;
    let libraryBackgroundOffset = 0;  // 补拉已经拉到第几条（重试要从这里接着拉）
    let libraryOnDemandMode = false;
    let libraryOnDemandLoading = false;
    let serverSearchActive = false;
    let serverSearchToken = 0;
    let serverSearchTotal = 0;
    let serverSearchNextOffset = null;
    let serverSearchItems = [];
    let serverSearchEngine = '';
    let serverSearchLoading = false;
    let serverSearchDebounceTimer = null;

    let currentActiveQuestionId = null;
    const selectedQuestionIds = new Set();
    const basketQuestionIds = new Set();
    const favoritesSet = new Set();
    const expandedAnalysisQuestionIds = new Set();

    // 列表只保留大卡片，不再切换紧凑行
    const currentViewMode = 'card';

    // 试题篮与收藏从 localStorage 中恢复
    try {
      const savedBasket = localStorage.getItem('qb-basket');
      if (savedBasket) {
        const arr = JSON.parse(savedBasket);
        if (Array.isArray(arr)) arr.forEach(id => basketQuestionIds.add(String(id)));
      }
      const savedFav = localStorage.getItem('qb-favorites');
      if (savedFav) {
        const arr = JSON.parse(savedFav);
        if (Array.isArray(arr)) arr.forEach(id => favoritesSet.add(String(id)));
      }
    } catch (e) {
      console.warn('Load storage error:', e);
    }

    // 筛选与排序状态
    const filterState = {
      keyword: '',
      paperId: '',
      paperName: '',
      chapter: '',
      smartFilter: '',
      questionTypes: [],
      difficultyStars: [],
      hasAnswer: false,
      hasAnalysis: false,
      hasOneNote: false,
      bodyMode: '',
      selectedTagIds: [],
      excludedTagIds: [],
      tagLogic: 'and',
      tagAgePreset: '',          // '' | 'within_7d' | 'within_30d' | 'older_30d' | 'older_90d' | 'older_180d' | 'older_365d'
      difficultyMinStar: null,   // N★及以上；与 difficultyStars（精确匹配）互斥
      sortBy: 'number', // number, year, published_desc, tagged_desc, tagged_asc, difficulty
      // 文件夹树（B3）：试卷 / 知识点 / 方法 / 自定义文件夹 统一成 Eagle 式文件夹
      folderType: '',      // all | paper | tag | group | smart | custom | userfolder | book | bookchapter | booksection
      folderPaperIds: [],  // 选中的试卷子集
      folderTagIds: [],    // 选中的标签子集（含子孙）
      userFolderId: '',    // 选中的用户自定义文件夹 ID（含子孙文件夹并集）
      // 教材版本树选中的「章 / 小节」：[{paperId, kind:'chapter'|'section', value}]
      // 这是并集语义（同一个文件夹内任一小节命中即算命中），跟 folderTagIds 的并集一致
      folderSections: [],
      datePreset: '',      // today | 7d | 30d | custom
      dateFrom: '',         // YYYY-MM-DD
      dateTo: '',
      excludeUsedMode: ''   // '' | '30' | '90' | 'all' | 'batch:<id>'
    };


    // ================= Eagle：最近浏览 / TAB 专注 / 内联改名 / 时间筛选 =================
    const EAGLE_RECENT_KEY = 'eagle_recent_questions_v1';
    const EAGLE_RECENT_MAX = 30;
    const EAGLE_UI_SCALE_KEY = 'eagle_ui_scale_v1';
    const EAGLE_UI_SCALE_MIN = 0.9;
    const EAGLE_UI_SCALE_MAX = 1.5;
    const EAGLE_UI_SCALE_STEP = 0.05;
    const EAGLE_UI_SCALE_DEFAULT = 1;

    let focusMode = false;
    let focusModeSaved = { leftCollapsed: false, rightCollapsed: false, rightForceOpen: false };

    function clampEagleUiScale(value) {
      const n = Number(value);
      if (!Number.isFinite(n)) return EAGLE_UI_SCALE_DEFAULT;
      const stepped = Math.round(n / EAGLE_UI_SCALE_STEP) * EAGLE_UI_SCALE_STEP;
      return Math.min(EAGLE_UI_SCALE_MAX, Math.max(EAGLE_UI_SCALE_MIN, Number(stepped.toFixed(2))));
    }

    function readEagleUiScale() {
      try {
        const raw = localStorage.getItem(EAGLE_UI_SCALE_KEY);
        if (raw == null || raw === '') return EAGLE_UI_SCALE_DEFAULT;
        return clampEagleUiScale(raw);
      } catch (_) {
        return EAGLE_UI_SCALE_DEFAULT;
      }
    }

    function syncEagleUiScaleControls(scale) {
      const pct = `${Math.round(scale * 100)}%`;
      const badge = document.getElementById('eagleUiScaleBadge');
      if (badge) badge.textContent = pct;
      const label = document.getElementById('eagleUiScaleMenuLabel');
      if (label) label.textContent = pct;
      const range = document.getElementById('eagleUiScaleRange');
      if (range) range.value = String(Math.round(scale * 100));
    }

    function setEagleUiScale(value, { toast = false } = {}) {
      const next = clampEagleUiScale(value);
      document.documentElement.style.zoom = String(next);
      document.documentElement.dataset.eagleUiScale = String(next);
      try {
        localStorage.setItem(EAGLE_UI_SCALE_KEY, String(next));
      } catch (_) { /* ignore */ }
      syncEagleUiScaleControls(next);
      if (typeof positionEagleAppMainMenu === 'function') {
        const appMenuEl = document.getElementById('eagleAppMainMenu');
        if (appMenuEl && !appMenuEl.classList.contains('hidden')) {
          positionEagleAppMainMenu();
        }
      }
      if (toast && typeof showToast === 'function') {
        showToast(`界面大小 ${Math.round(next * 100)}%`, 'info');
      }
      return next;
    }

    function bumpEagleUiScale(delta, opts) {
      return setEagleUiScale(readEagleUiScale() + Number(delta || 0), opts);
    }

    function resetEagleUiScale(opts) {
      return setEagleUiScale(EAGLE_UI_SCALE_DEFAULT, opts);
    }

    /**
     * 绑定 Ctrl + 鼠标滚轮调整整个工作台界面大小（字号、按钮与间距统一缩放）。
     * 避让原卷图片预览视口（#opViewport），防止与图片独立缩放快捷键冲突。
     */
    function bindEagleUiScaleWheel() {
      const WHEEL_STEP_THRESHOLD = 40;
      let wheelDeltaAccum = 0;
      let wheelResetTimer = 0;

      window.addEventListener('wheel', (event) => {
        if (!event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return;
        // 原卷对照弹窗内 Ctrl+滚轮 专用于缩放原卷图片，不联动调整界面字号
        if (event.defaultPrevented || (event.target && event.target.closest && event.target.closest('#opViewport'))) {
          return;
        }
        event.preventDefault();
        if (!event.deltaY) return;

        const deltaPx = event.deltaY * (
          event.deltaMode === 1 ? 16 : (event.deltaMode === 2 ? window.innerHeight : 1)
        );
        // 反向滚动时重置累积量，保证切方向立刻响应
        if (wheelDeltaAccum && (wheelDeltaAccum > 0) !== (deltaPx > 0)) {
          wheelDeltaAccum = 0;
        }
        wheelDeltaAccum += deltaPx;
        clearTimeout(wheelResetTimer);
        wheelResetTimer = setTimeout(() => { wheelDeltaAccum = 0; }, 250);

        if (Math.abs(wheelDeltaAccum) < WHEEL_STEP_THRESHOLD) return;
        const direction = wheelDeltaAccum < 0 ? 1 : -1;
        wheelDeltaAccum = 0;
        bumpEagleUiScale(direction * EAGLE_UI_SCALE_STEP, { toast: true });
      }, { passive: false });
    }

    // 控件晚于首屏脚本出现时，把当前缩放同步到按钮/滑块上。
    setEagleUiScale(readEagleUiScale());

    const EAGLE_FIGURE_ALIGN_KEY = 'eagle_question_figure_align';

    function readQuestionFigureAlign() {
      try {
        const raw = localStorage.getItem(EAGLE_FIGURE_ALIGN_KEY);
        if (raw === 'left' || raw === 'center' || raw === 'right') return raw;
      } catch (_) {}
      return 'right';
    }

    /* ---- 配图排布设置（Word 式：单图环绕 + 多图排列）----
       存本机 localStorage：零后端改动，改完立刻生效，也不用重新入库。
       单图 key = 资料|题号|页码|裁框 —— 换了裁框就是换了张图，设置自然重来。 */
    const EAGLE_FIGURE_LAYOUT_KEY = 'eagle_figure_layout_v1';
    const EAGLE_FIGURE_MULTI_KEY = 'eagle_figure_multi_v1';
    const EAGLE_FIGURE_LAYOUT_DEFAULT_KEY = 'eagle_figure_layout_default_v1';
    const EAGLE_FIGURE_MULTI_DEFAULT_KEY = 'eagle_figure_multi_default_v1';
    const FIGURE_LAYOUTS = [
      { key: 'auto', label: '自动', hint: '配了锚点就随文，没配就排末尾' },
      { key: 'inline', label: '嵌入', hint: '图跟在文字流里，同行' },
      { key: 'float', label: '环绕', hint: '图右浮，文字绕着走' },
      { key: 'block', label: '上下', hint: '图独占一行，文字在上下' },
      { key: 'behind', label: '衬底', hint: '图铺在文字当背景' },
    ];
    const FIGURE_MULTIS = [
      { key: 'grid', label: '横排', hint: '两列并排' },
      { key: 'stack', label: '竖排', hint: '一列往下' },
    ];

    function readJsonStore(key) {
      try {
        const raw = localStorage.getItem(key);
        const obj = raw ? JSON.parse(raw) : null;
        return obj && typeof obj === 'object' ? obj : {};
      } catch (_) { return {}; }
    }
    function writeJsonStore(key, value) {
      try { localStorage.setItem(key, JSON.stringify(value || {})); } catch (_) {}
    }
    function readFigureLayoutDefault() {
      try {
        const raw = localStorage.getItem(EAGLE_FIGURE_LAYOUT_DEFAULT_KEY);
        if (FIGURE_LAYOUTS.some(item => item.key === raw)) return raw;
      } catch (_) {}
      return 'auto';
    }
    function readFigureMultiDefault() {
      try {
        const raw = localStorage.getItem(EAGLE_FIGURE_MULTI_DEFAULT_KEY);
        if (FIGURE_MULTIS.some(item => item.key === raw)) return raw;
      } catch (_) {}
      return 'grid';
    }
    function setFigureLayoutDefault(layout) {
      const next = FIGURE_LAYOUTS.some(item => item.key === layout) ? layout : 'auto';
      try { localStorage.setItem(EAGLE_FIGURE_LAYOUT_DEFAULT_KEY, next); } catch (_) {}
      document.querySelectorAll('#eagleFigureAlignRow [data-figure-layout]').forEach(btn => {
        btn.setAttribute('aria-pressed', btn.getAttribute('data-figure-layout') === next ? 'true' : 'false');
      });
      refreshEagleFigureLayouts();
    }
    function setFigureMultiDefault(multi) {
      const next = FIGURE_MULTIS.some(item => item.key === multi) ? multi : 'grid';
      try { localStorage.setItem(EAGLE_FIGURE_MULTI_DEFAULT_KEY, next); } catch (_) {}
      document.querySelectorAll('#eagleFigureAlignRow [data-figure-multi]').forEach(btn => {
        btn.setAttribute('aria-pressed', btn.getAttribute('data-figure-multi') === next ? 'true' : 'false');
      });
      refreshEagleFigureLayouts();
    }
    function figureLayoutKey(fig, docId, number) {
      const bbox = Array.isArray(fig && fig.bbox) ? fig.bbox.join(',') : '';
      return `${docId || ''}|${number == null ? '' : number}|${fig && fig.page_idx != null ? fig.page_idx : ''}|${bbox}`;
    }
    function figureLayoutOf(fig, docId, number) {
      const store = readJsonStore(EAGLE_FIGURE_LAYOUT_KEY);
      const key = figureLayoutKey(fig, docId, number);
      const own = store[key];
      if (own && FIGURE_LAYOUTS.some(item => item.key === own)) return own;
      return readFigureLayoutDefault();
    }
    function figureMultiOf(docId, number) {
      const store = readJsonStore(EAGLE_FIGURE_MULTI_KEY);
      const key = `${docId || ''}|${number == null ? '' : number}`;
      const own = store[key];
      if (own && FIGURE_MULTIS.some(item => item.key === own)) return own;
      return readFigureMultiDefault();
    }
    function setFigureLayoutFor(key, layout) {
      const store = readJsonStore(EAGLE_FIGURE_LAYOUT_KEY);
      if (layout === 'auto' || !layout) delete store[key];
      else store[key] = layout;
      writeJsonStore(EAGLE_FIGURE_LAYOUT_KEY, store);
      refreshEagleFigureLayouts();
    }
    function setFigureMultiFor(docId, number, multi) {
      const store = readJsonStore(EAGLE_FIGURE_MULTI_KEY);
      const key = `${docId || ''}|${number == null ? '' : number}`;
      if (!multi || multi === 'grid') delete store[key];
      else store[key] = multi;
      writeJsonStore(EAGLE_FIGURE_MULTI_KEY, store);
      refreshEagleFigureLayouts();
    }
    /* 排布改了要重画题卡；重画后把滚动位置放回去，别把用户甩回列表顶部 */
    function refreshEagleFigureLayouts() {
      try {
        const scroller = document.getElementById('questionListContainer');
        const top = scroller ? scroller.scrollTop : 0;
        if (typeof renderQuestions === 'function') renderQuestions();
        if (scroller) scroller.scrollTop = top;
      } catch (_) {}
    }
    /* 单图右键：改这张图的环绕方式 */
    function openFigureLayoutMenu(e, key, docId, number) {
      if (e) { e.preventDefault(); e.stopPropagation(); }
      const menuEl = document.getElementById('eagleContextMenu');
      if (!menuEl) return;
      const store = readJsonStore(EAGLE_FIGURE_LAYOUT_KEY);
      const current = store[key] || readFigureLayoutDefault();
      const items = FIGURE_LAYOUTS.map(item => `
        <div data-ctx-item="1" onclick="setFigureLayoutFor('${key}', '${item.key}'); hideEagleContextMenu();"
             class="flex items-center gap-2 px-2.5 py-1.5 rounded text-slate-700 hover:bg-emerald-50 hover:text-emerald-800 cursor-pointer transition-colors"
             title="${escapeHtml(item.hint)}">
          <span class="text-sm shrink-0">${item.key === current ? '●' : '○'}</span><span class="truncate">${item.label}</span>
        </div>`).join('');
      const multiItems = FIGURE_MULTIS.map(item => `
        <div data-ctx-item="1" onclick="setFigureMultiFor('${docId || ''}', '${number == null ? '' : number}', '${item.key}'); hideEagleContextMenu();"
             class="flex items-center gap-2 px-2.5 py-1.5 rounded text-slate-700 hover:bg-emerald-50 hover:text-emerald-800 cursor-pointer transition-colors"
             title="${escapeHtml(item.hint)}">
          <span class="text-sm shrink-0">${item.key === 'grid' ? '▦' : '▤'}</span><span class="truncate">多图${item.label}</span>
        </div>`).join('');
      menuEl.innerHTML = `
        <div class="px-3 py-1.5 text-[11px] font-bold text-slate-700 border-b border-slate-100 bg-slate-50/80 rounded-t-lg">图片排布</div>
        <div class="p-1 space-y-0.5">${items}</div>
        <div class="px-3 pt-2 pb-1 text-[10px] font-bold text-slate-400 border-t border-slate-100">多张图怎么排</div>
        <div class="p-1 space-y-0.5">${multiItems}</div>`;
      positionEagleContextMenu(menuEl, e, 240, 320);
    }

    function setQuestionFigureAlign(align) {
      const next = (align === 'left' || align === 'center') ? align : 'right';
      if (document?.documentElement?.dataset) document.documentElement.dataset.qFigureAlign = next;
      try { localStorage.setItem(EAGLE_FIGURE_ALIGN_KEY, next); } catch (_) {}
      if (typeof document !== 'undefined' && typeof document.querySelectorAll === 'function') {
        document.querySelectorAll('#eagleFigureAlignRow [data-figure-align]').forEach(btn => {
          btn.setAttribute('aria-pressed', btn.getAttribute('data-figure-align') === next ? 'true' : 'false');
        });
      }
    }

    setQuestionFigureAlign(readQuestionFigureAlign());
    /* 面板按钮的按下状态跟着存的值走；这里只同步状态，不重画（首屏还没渲染） */
    (function syncFigureLayoutButtons() {
      if (typeof document === 'undefined' || typeof document.querySelectorAll !== 'function') return;
      const layout = readFigureLayoutDefault();
      document.querySelectorAll('#eagleFigureAlignRow [data-figure-layout]').forEach(btn => {
        btn.setAttribute('aria-pressed', btn.getAttribute('data-figure-layout') === layout ? 'true' : 'false');
      });
      const multi = readFigureMultiDefault();
      document.querySelectorAll('#eagleFigureAlignRow [data-figure-multi]').forEach(btn => {
        btn.setAttribute('aria-pressed', btn.getAttribute('data-figure-multi') === multi ? 'true' : 'false');
      });
    })();
    bindEagleUiScaleWheel();

    function readRecentQuestions() {
      try {
        const raw = localStorage.getItem(EAGLE_RECENT_KEY);
        const arr = raw ? JSON.parse(raw) : [];
        return Array.isArray(arr) ? arr.filter(x => x && x.id) : [];
      } catch (_) {
        return [];
      }
    }

    function writeRecentQuestions(list) {
      try {
        localStorage.setItem(EAGLE_RECENT_KEY, JSON.stringify(list.slice(0, EAGLE_RECENT_MAX)));
      } catch (_) {}
    }

    function recordRecentQuestion(qid) {
      const id = String(qid || '');
      if (!id) return;
      const list = readRecentQuestions().filter(x => String(x.id) !== id);
      list.unshift({ id, at: Date.now() });
      writeRecentQuestions(list);
    }

    function recentQuestionIdSet() {
      return new Set(readRecentQuestions().map(x => String(x.id)));
    }

    function isEditableKeyTarget(el) {
      if (!el) return false;
      const tag = (el.tagName || '').toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select') return true;
      if (el.isContentEditable) return true;
      return !!(el.closest && el.closest('input, textarea, select, [contenteditable="true"]'));
    }

    function syncInspectorToggleButton() {
      const pane = document.getElementById('rightInspectorPane');
      const btn = document.getElementById('btnToggleInspector');
      if (!pane || !btn) return;
      const open = pane.classList.contains('force-open')
        ? true
        : !pane.classList.contains('collapsed');
      btn.textContent = open ? '\u203A' : '\u2039';
      btn.title = open ? '收起' : '展开';
      btn.setAttribute('aria-label', btn.title);
    }

    function applyLeftSidebarCollapsed(collapsed) {
      const side = document.getElementById('leftFolderSidebar');
      const reopenBtn = document.getElementById('btnReopenLeftSidebar');
      const collapsedMenuBtn = document.getElementById('btnCollapsedAppMenu');
      if (!side) return;
      side.classList.toggle('collapsed', !!collapsed);
      syncSidebarsCollapsed(!!collapsed);
      [reopenBtn, collapsedMenuBtn].forEach(btn => {
        if (!btn) return;
        if (collapsed) {
          btn.classList.remove('hidden');
          btn.classList.add('inline-flex');
        } else {
          btn.classList.add('hidden');
          btn.classList.remove('inline-flex');
        }
      });
    }

    // 窄屏下左栏抽屉和右侧属性浮层都是 position:fixed 的浮层，一起开会互相盖死：
    //   左栏抽屉占 0..256px，右栏浮层占 102..390px，重叠 154px；
    //   抽屉的「收起」按钮(223..247px)被右栏整个盖住，
    //   而中栏的「◫ 侧栏」按钮又被抽屉盖住 —— 用户点不到任何出口，只能刷新。
    // 所以窄屏下两个浮层互斥：开一个就关另一个。
    function closeNarrowRightInspectorOverlay() {
      const pane = document.getElementById('rightInspectorPane');
      if (!pane) return;
      if (!pane.classList.contains('force-open')) return;
      pane.classList.remove('force-open');
      pane.classList.add('collapsed');
      syncInspectorToggleButton();
    }

    // 窄屏下左栏自动收起。
    // 768px 以下左栏固定占 256px，中栏会被挤成一条缝（实测 390px 时正文只剩
    // 62px，题干每行 3 个字）。用户手动开合过就听用户的，别跟人较劲。
    const LEFT_SIDEBAR_NARROW_BREAKPOINT = 768;
    let leftSidebarNarrowAuto = false;   // 当前收起状态是自动收的，不是用户点的
    let leftSidebarUserPref = null;      // 用户手动选择：true=收起 / false=展开
    let leftSidebarResizeTimer = null;

    function applyResponsiveLeftSidebar() {
      const side = document.getElementById('leftFolderSidebar');
      if (!side) return;
      const narrow = window.innerWidth < LEFT_SIDEBAR_NARROW_BREAKPOINT;
      const collapsed = side.classList.contains('collapsed');
      if (!narrow) {
        // 回到宽屏：把自动收起的那次还原成用户原本的样子
        if (leftSidebarNarrowAuto) {
          applyLeftSidebarCollapsed(false);
          leftSidebarNarrowAuto = false;
        }
        return;
      }
      // 窄屏
      if (leftSidebarUserPref === false) return;   // 用户明确要展开，听用户的
      if (leftSidebarUserPref === null && !collapsed) {
        // 用户还没表过态：第一次进窄屏自动收起
        applyLeftSidebarCollapsed(true);
        leftSidebarNarrowAuto = true;
        return;
      }
      if (leftSidebarUserPref === true && !collapsed) {
        applyLeftSidebarCollapsed(true);
        leftSidebarNarrowAuto = false;
      }
    }

    // 窄屏下抽屉没有遮罩，点中栏空白处就收回去（跟右侧属性浮层一个规矩）：
    // 点抽屉自己内部、点可交互控件都不关，免得抢点击。
    // 实测 390px 下点 (350,400) 落在题卡配图上，抽屉纹丝不动 —— 用户想
    // 看正文却得先找那个 24px 的小 ◫ 按钮，体验很轴。
    document.addEventListener('click', (ev) => {
      const side = document.getElementById('leftFolderSidebar');
      if (!side || side.classList.contains('collapsed')) return;
      if (window.innerWidth >= LEFT_SIDEBAR_NARROW_BREAKPOINT) return;
      const t = ev.target;
      if (!t || !t.closest) return;
      if (side.contains(t)) return;
      if (!t.closest('main')) return;
      if (t.closest('button,a,input,select,textarea,label,[role="button"],[contenteditable="true"]')) return;
      toggleLeftSidebar();
    }, true);

    function toggleFocusMode() {
      const left = document.getElementById('leftFolderSidebar');
      const right = document.getElementById('rightInspectorPane');
      if (!focusMode) {
        focusModeSaved = {
          leftCollapsed: !!(left && left.classList.contains('collapsed')),
          rightCollapsed: !!(right && right.classList.contains('collapsed')),
          rightForceOpen: !!(right && right.classList.contains('force-open'))
        };
        applyLeftSidebarCollapsed(true);
        if (right) {
          right.classList.remove('force-open');
          right.classList.add('collapsed');
          syncInspectorToggleButton();
        }
        focusMode = true;
        showToast('专注模式：左右栏已收起（再按 Tab 恢复）', 'info');
      } else {
        applyLeftSidebarCollapsed(!!focusModeSaved.leftCollapsed);
        if (right) {
          right.classList.toggle('collapsed', !!focusModeSaved.rightCollapsed);
          right.classList.toggle('force-open', !!focusModeSaved.rightForceOpen);
          syncInspectorToggleButton();
        }
        focusMode = false;
        showToast('已退出专注模式', 'info');
      }
    }

    function questionPublishedMs(q) {
      const raw = q && (q.publishedAt || q.published_at);
      const ms = Date.parse(raw || '');
      return Number.isFinite(ms) ? ms : 0;
    }

    function resolveDateFilterRange(spec) {
      const s = spec || filterState;
      const preset = s.datePreset || '';
      if (!preset) return null;
      const now = new Date();
      const end = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999).getTime();
      let start = 0;
      if (preset === 'today') {
        start = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
      } else if (preset === '7d') {
        start = end - 7 * 86400000;
      } else if (preset === '30d') {
        start = end - 30 * 86400000;
      } else if (preset === 'custom') {
        const from = s.dateFrom ? Date.parse(s.dateFrom + 'T00:00:00') : NaN;
        const to = s.dateTo ? Date.parse(s.dateTo + 'T23:59:59') : NaN;
        return {
          start: Number.isFinite(from) ? from : 0,
          end: Number.isFinite(to) ? to : end
        };
      } else {
        return null;
      }
      return { start, end };
    }

    function setDatePreset(preset) {
      filterState.datePreset = (filterState.datePreset === preset && preset !== 'custom') ? '' : preset;
      if (filterState.datePreset !== 'custom') {
        filterState.dateFrom = '';
        filterState.dateTo = '';
      }
      syncDateFilterUI();
      applyFilters();
    }

    function setDateCustomRange() {
      const fromEl = document.getElementById('dateFilterFrom');
      const toEl = document.getElementById('dateFilterTo');
      filterState.datePreset = 'custom';
      filterState.dateFrom = fromEl ? fromEl.value : '';
      filterState.dateTo = toEl ? toEl.value : '';
      syncDateFilterUI();
      applyFilters();
    }

    function clearDateFilter() {
      filterState.datePreset = '';
      filterState.dateFrom = '';
      filterState.dateTo = '';
      syncDateFilterUI();
      applyFilters();
    }

    function syncDateFilterUI() {
      const label = document.getElementById('pillLabelDate');
      const badge = document.getElementById('pillBadgeDate');
      const names = { today: '今天', '7d': '近7天', '30d': '近30天', custom: '自定义' };
      if (label) {
        label.innerText = filterState.datePreset
          ? ('时间·' + (names[filterState.datePreset] || filterState.datePreset))
          : '入库时间';
      }
      if (badge) {
        if (filterState.datePreset) {
          badge.textContent = '1';
          badge.classList.remove('hidden');
        } else {
          badge.classList.add('hidden');
          badge.textContent = '';
        }
      }
      ['datePresetToday', 'datePreset7d', 'datePreset30d', 'datePresetCustom'].forEach(id => {
        const el = document.getElementById(id);
        if (!el) return;
        const key = id.replace('datePreset', '').replace('Today', 'today').replace('Custom', 'custom').toLowerCase();
        const map = { today: 'today', '7d': '7d', '30d': '30d', custom: 'custom' };
        const preset = map[key] || key;
        const on = filterState.datePreset === preset;
        el.className = 'w-full text-left px-2 py-1.5 rounded-md border text-xs cursor-pointer transition-colors ' +
          (on ? 'bg-violet-500 border-violet-500 text-white font-bold' : 'bg-white border-slate-200 text-slate-700 hover:border-violet-400');
      });
      const customBox = document.getElementById('dateCustomRangeBox');
      if (customBox) customBox.classList.toggle('hidden', filterState.datePreset !== 'custom');
      const fromEl = document.getElementById('dateFilterFrom');
      const toEl = document.getElementById('dateFilterTo');
      if (fromEl && document.activeElement !== fromEl) fromEl.value = filterState.dateFrom || '';
      if (toEl && document.activeElement !== toEl) toEl.value = filterState.dateTo || '';
    }

    function beginInlineTreeRename(nodeId) {
      hideEagleContextMenu();
      const node = folderNodeRegistry.get(nodeId);
      if (!node) return;
      const renamable = (
        node.type === 'userfolder' ||
        node.type === 'custom' ||
        node.type === 'paper' ||
        node.type === 'book' ||
        node.type === 'tag'
      );
      if (!renamable) {
        showToast(node.type === 'bookchapter' || node.type === 'booksection'
          ? '这是按原卷生成的章节目录，暂不支持在这里改名。'
          : '这是系统目录，暂不支持直接改名。', 'info');
        return;
      }
      const labelEl = document.querySelector('[data-tree-label="' + String(nodeId).replace(/"/g, '\\"') + '"]');
      if (!labelEl) {
        showToast('请先在左侧树中展开并找到该文件夹', 'info');
        return;
      }
      if (labelEl.querySelector('input')) return;
      const oldName = node.label || '';
      const input = document.createElement('input');
      input.type = 'text';
      input.value = oldName;
      input.className = 'w-full min-w-[6rem] text-[11px] px-1 py-0.5 rounded border border-emerald-500 bg-white shadow-inner outline-none focus:ring-1 focus:ring-emerald-500 text-slate-800';
      input.onclick = (e) => e.stopPropagation();
      input.ondblclick = (e) => e.stopPropagation();
      labelEl.textContent = '';
      labelEl.appendChild(input);
      input.focus();
      input.select();
      let finished = false;
      const cancel = () => {
        if (finished) return;
        finished = true;
        renderFolderTree();
      };
      const commit = async () => {
        if (finished) return;
        finished = true;
        const next = (input.value || '').trim();
        if (!next || next === oldName) {
          renderFolderTree();
          return;
        }
        if (node.type === 'userfolder') {
          const list = readUserFolders();
          const item = list.find(x => x.id === node.folderId);
          if (!item) { renderFolderTree(); return; }
          item.name = next;
          writeUserFolders(list);
          renderFolderTree();
          renderInlineActiveChips();
          showToast('已重命名为「' + next + '」', 'success');
        } else if (node.type === 'custom') {
          const list = readCustomSmartFolders();
          const item = list.find(x => x.id === node.customId);
          if (!item) { renderFolderTree(); return; }
          item.name = next;
          writeCustomSmartFolders(list);
          renderFolderTree();
          showToast('已重命名为「' + next + '」', 'success');
        } else if (node.type === 'paper' || node.type === 'book') {
          await commitRenamePaper(node.paperId, next, oldName);
          renderFolderTree();
        } else if (node.type === 'tag') {
          const ok = await mutateCatalogue({
            action: 'update_tag',
            tag_id: node.tagId,
            name: next
          });
          if (ok) showToast('已重命名为「' + next + '」', 'success');
          else renderFolderTree();
        }
      };
      input.addEventListener('keydown', (evt) => {
        if (evt.isComposing || evt.keyCode === 229) {
          evt.stopPropagation();
          return;
        }
        if (evt.key === 'Enter') {
          evt.preventDefault();
          evt.stopPropagation();
          if (evt.repeat) return;
          input.blur();
        } else if (evt.key === 'Escape') {
          evt.preventDefault();
          evt.stopPropagation();
          cancel();
        }
      });
      input.addEventListener('blur', () => { commit(); });
    }


    let currentPaperSort = localStorage.getItem('paper_sort_mode') || 'time_desc';
    const FOLDER_SORT_MODES_STORAGE_KEY = 'folder_sort_modes_v1';
    const VALID_FOLDER_SORT_MODES = new Set(['time_desc', 'time_asc', 'name', 'count_desc', 'manual']);

    /**
     * 读取按文件夹记录的子文件夹排序偏好
     * @returns {Record<string, string>} 文件夹节点 ID 到排序模式的映射
     */
    function readFolderSortModes() {
      try {
        const raw = localStorage.getItem(FOLDER_SORT_MODES_STORAGE_KEY);
        const parsed = raw ? JSON.parse(raw) : null;
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
        const clean = {};
        Object.entries(parsed).forEach(([key, val]) => {
          if (key && VALID_FOLDER_SORT_MODES.has(val)) clean[String(key)] = val;
        });
        return clean;
      } catch (e) {
        return {};
      }
    }

    /**
     * 保存按文件夹记录的子文件夹排序偏好
     * @param {Record<string, string>} map 排序映射表
     */
    function writeFolderSortModes(map) {
      try {
        localStorage.setItem(FOLDER_SORT_MODES_STORAGE_KEY, JSON.stringify(map || {}));
      } catch (e) {}
      if (typeof scheduleFoldersSync === 'function') scheduleFoldersSync();
    }

    let folderSortModes = readFolderSortModes();
    let libraryFoldersRevision = 0;
    let _suppressFoldersSync = false;
    let _foldersSyncTimer = null;

    function applyServerFoldersState(data) {
      if (!data || typeof data !== 'object') return false;
      const nextRev = Number(data.revision) || 0;
      _suppressFoldersSync = true;
      try {
        if (Array.isArray(data.user_folders)) {
          let folders = data.user_folders;
          if (typeof applyFolderSortOrdersMirror === 'function') {
            folders = applyFolderSortOrdersMirror(folders, 'user');
            if (typeof updateFolderSortOrdersMirrorFromList === 'function') {
              updateFolderSortOrdersMirrorFromList(folders, 'user');
            }
          }
          localStorage.setItem(USER_FOLDERS_STORAGE_KEY, JSON.stringify(folders));
        }
        if (data.doc_overrides && typeof data.doc_overrides === 'object') {
          localStorage.setItem(EAGLE_DOC_FOLDER_OVERRIDES_KEY, JSON.stringify(data.doc_overrides));
        }
        if (data.doc_placements && typeof data.doc_placements === 'object' && typeof EAGLE_DOC_PLACEMENTS_KEY === 'string') {
          localStorage.setItem(EAGLE_DOC_PLACEMENTS_KEY, JSON.stringify(data.doc_placements));
        }
        if (Array.isArray(data.custom_tree_docs) && typeof EAGLE_CUSTOM_TREE_DOCS_KEY === 'string') {
          localStorage.setItem(EAGLE_CUSTOM_TREE_DOCS_KEY, JSON.stringify(data.custom_tree_docs));
        }
        if (Array.isArray(data.smart_folders)) {
          let smarts = data.smart_folders;
          if (typeof applyFolderSortOrdersMirror === 'function') {
            smarts = applyFolderSortOrdersMirror(smarts, 'smart');
            if (typeof updateFolderSortOrdersMirrorFromList === 'function') {
              updateFolderSortOrdersMirrorFromList(smarts, 'smart');
            }
          }
          localStorage.setItem(CUSTOM_SMART_FOLDERS_STORAGE_KEY, JSON.stringify(smarts));
        }
        if (data.sort_modes && typeof data.sort_modes === 'object') {
          localStorage.setItem(FOLDER_SORT_MODES_STORAGE_KEY, JSON.stringify(data.sort_modes));
          folderSortModes = readFolderSortModes();
        }
        if (typeof data.paper_sort_mode === 'string' && VALID_FOLDER_SORT_MODES.has(data.paper_sort_mode)) {
          currentPaperSort = data.paper_sort_mode;
          localStorage.setItem('paper_sort_mode', currentPaperSort);
        }
        libraryFoldersRevision = nextRev;
      } catch (e) {
      } finally {
        _suppressFoldersSync = false;
      }
      return true;
    }

    function scheduleFoldersSync() {
      if (_suppressFoldersSync || typeof fetch !== 'function') return;
      clearTimeout(_foldersSyncTimer);
      _foldersSyncTimer = setTimeout(() => { void syncFoldersToServer(); }, 180);
    }

    async function syncFoldersToServer() {
      if (_suppressFoldersSync || typeof fetch !== 'function') return;
      try {
        const res = await fetch(`${API_BASE}/api/library/folders`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-QB-Request': '1',
            'Referer': window.location.href
          },
          body: JSON.stringify({
            action: 'sync',
            revision: libraryFoldersRevision,
            user_folders: typeof readUserFolders === 'function' ? readUserFolders() : [],
            doc_overrides: typeof readDocFolderOverrides === 'function' ? readDocFolderOverrides() : {},
            doc_placements: typeof readDocPlacements === 'function' ? readDocPlacements() : {},
            custom_tree_docs: typeof readCustomTreeDocs === 'function' ? readCustomTreeDocs() : [],
            smart_folders: typeof readCustomSmartFolders === 'function' ? readCustomSmartFolders() : [],
            sort_modes: readFolderSortModes(),
            paper_sort_mode: currentPaperSort
          })
        });
        if (!res.ok) return;
        const data = await res.json().catch(() => null);
        if (!data) return;
        if (data.stale) {
          applyServerFoldersState(data);
          renderFolderTree();
          sortAndRenderPapers(currentPaperSort);
          renderRightInspector();
          applyFilters();
        } else if (typeof data.revision === 'number') {
          libraryFoldersRevision = data.revision;
        }
      } catch (e) {}
    }

    async function loadFoldersFromServer({ rerender = true } = {}) {
      if (typeof fetch !== 'function') return false;
      try {
        const res = await fetch(`${API_BASE}/api/library/folders?tree=0`, {
          headers: { 'X-QB-Request': '1', 'Referer': window.location.href },
          cache: 'no-store'
        });
        if (!res.ok) return false;
        const data = await res.json().catch(() => null);
        if (!data) return false;
        const serverRev = Number(data.revision) || 0;
        if (serverRev > 0) {
          const changed = serverRev !== libraryFoldersRevision;
          applyServerFoldersState(data);
          if (changed && rerender) {
            renderFolderTree();
            sortAndRenderPapers(currentPaperSort);
            renderRightInspector();
            applyFilters();
          }
          return changed;
        }
        // 后端尚未初始化而本地已有文件夹/排序时，自动上行迁移
        const hasLocal = (typeof readUserFolders === 'function' && readUserFolders().length > 0)
          || (typeof readCustomSmartFolders === 'function' && readCustomSmartFolders().length > 0)
          || Object.keys(readFolderSortModes()).length > 0
          || (typeof readDocFolderOverrides === 'function' && Object.keys(readDocFolderOverrides()).length > 0)
          || (typeof readDocPlacements === 'function' && Object.keys(readDocPlacements()).length > 0)
          || (typeof readCustomTreeDocs === 'function' && readCustomTreeDocs().length > 0)
          || currentPaperSort !== 'time_desc';
        if (hasLocal) {
          await syncFoldersToServer();
        }
      } catch (e) {}
      return false;
    }

    /**
     * 获取指定文件夹显式设置的排序方式（不含继承）
     * @param {string|null} nodeId 树节点 ID
     * @returns {string|null} 排序模式或 null
     */
    function getExplicitFolderSortMode(nodeId) {
      if (!nodeId) return null;
      const mode = folderSortModes[String(nodeId)];
      return VALID_FOLDER_SORT_MODES.has(mode) ? mode : null;
    }

    /**
     * 解析指定文件夹生效的排序方式（自身优先，其次沿父级向上继承，最终回退全局）
     * @param {string|null} nodeId 树节点 ID
     * @param {string} [fallbackMode] 回退排序模式
     * @returns {string} 生效的排序模式
     */
    function resolveFolderSortMode(nodeId, fallbackMode = currentPaperSort) {
      let cursor = nodeId ? String(nodeId) : null;
      const visited = new Set();
      while (cursor && !visited.has(cursor)) {
        visited.add(cursor);
        const explicit = getExplicitFolderSortMode(cursor);
        if (explicit) return explicit;
        cursor = (typeof folderParentRegistry !== 'undefined' && folderParentRegistry.has(cursor))
          ? folderParentRegistry.get(cursor)
          : null;
      }
      return VALID_FOLDER_SORT_MODES.has(fallbackMode) ? fallbackMode : currentPaperSort;
    }

    let isPaperSectionCollapsed = localStorage.getItem('paper_section_collapsed') === 'true';
    let activeContextMenuPaperId = null;
    let activeContextMenuSortTargetId = null;

    // 审题状态
    let quickLookQuestionIndex = 0;
    let recentEagleSave = null;
    let recentEagleSaveTimer = 0;
    let quickLookShowAnalysis = false;

    // KaTeX 标准配置与宏定义
    const KATEX_OPTIONS = {
      delimiters: [
        {left: '$$', right: '$$', display: true},
        {left: '\\[', right: '\\]', display: true},
        {left: '$', right: '$', display: false},
        {left: '\\(', right: '\\)', display: false}
      ],
      throwOnError: false,
      errorColor: '#dc2626',
      strict: false,
      trust: true,
      macros: Object.assign({
        "\\parallel": "\\mathrel{/\\mkern-6mu/}",
        "\\nparallel": "\\mathrel{/\\mkern-6mu/\\mkern-11mu\\backslash}",
        "\\wideparen": "\\overgroup",
        "\\overparen": "\\overgroup"
      }, (window.QBRender && window.QBRender.KATEX_MACROS) || {})
    };

    /**
     * 裸 Unicode 数学符号 → LaTeX 命令。
     * 只收「关系符 / 几何符」这类写成字符就明显不对的符号；
     * 度号（°）不在其中 —— 正体度号本来就好看，改成上标反而多余。
     */
    const MATH_UNICODE_TO_LATEX = {
      '∥': '\\parallel',
      '⊥': '\\perp',
      '∠': '\\angle',
      '≤': '\\leq',
      '≥': '\\geq',
      '≠': '\\neq',
      '≈': '\\approx',
      '≡': '\\equiv',
      '≌': '\\cong',
      '∽': '\\sim',
      '△': '\\triangle',
      '∵': '\\because',
      '∴': '\\therefore'
    };

    /**
     * 把裸 Unicode 数学符号包进 KaTeX 数学模式，再交给 KaTeX 渲染。
     *
     * 为什么需要：正文里常见「AB ∥ CD」这种裸字符，不在 $...$ 里，KaTeX 不会碰它。
     * U+2225 于是用正文字体显示 —— 字形是两条直竖线，看着像「平行被写成竖杠」，
     * 还和题干里 $AB\parallel DC$ 渲染出来的样子对不上。
     * 统一包成 $\parallel$ 之后，题干、选项、解析、AI 结果里的平行符号才长得一样。
     */
    function normalizeMathUnicodeIn(root) {
      if (!root || typeof root.querySelectorAll !== 'function') return;
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      const textNodes = [];
      let node;
      while ((node = walker.nextNode())) textNodes.push(node);
      textNodes.forEach((textNode) => {
        const value = textNode.nodeValue;
        const hasUnicode = Boolean(value && /[∥⊥∠≤≥≠≈≡≌∽△∵∴]/.test(value));
        const hasArc = Boolean(value && /\\(?:wide|over)paren\b/.test(value));
        if (!hasUnicode && !hasArc) return;
        // KaTeX 已经渲染过的（含 MathML 可访问性副本）不能再改写
        const parent = textNode.parentElement;
        if (parent && parent.closest && parent.closest('.katex')) return;
        let nextValue = value;
        if (hasArc && window.QBRender && typeof window.QBRender.normalizeArcInMathText === 'function') {
          nextValue = window.QBRender.normalizeArcInMathText(nextValue);
        }
        if (hasUnicode) {
          nextValue = nextValue.replace(
            /[∥⊥∠≤≥≠≈≡≌∽△∵∴]/g,
            (ch) => `$${MATH_UNICODE_TO_LATEX[ch]}$`
          );
        }
        if (nextValue !== value) textNode.nodeValue = nextValue;
      });
    }

    // KaTeX 延后排版：auto-render 不管元素可见性，扫到什么就排什么。
    // 题目解析框 analysis_box 默认带 hidden 类，但列表分块渲染时对整块调用
    // renderMathInElement，于是折叠着的解析框里几十个公式照样被排版，白占几千个
    // DOM 节点。做法：渲染前把"自身不可见"的容器打上 katex-defer 并塞进
    // ignoredClasses，auto-render 会整棵跳过；标记是临时的（每次渲染前清干净、
    // 按当前可见性重算），展开解析框时再调一次 triggerKaTeX 就能补上。
    function collectKatexDeferredContainers(root) {
      const marks = [];
      if (!root || typeof root.querySelectorAll !== 'function') return marks;
      const nodes = root.querySelectorAll('*');
      for (const el of nodes) {
        const cs = getComputedStyle(el);
        if (cs.display !== 'none' && cs.visibility !== 'hidden') continue;
        // 只有真的含公式文本的隐藏容器才值得标记
        if ((el.textContent || '').indexOf('$') === -1) continue;
        marks.push(el);
      }
      return marks;
    }

    function triggerKaTeX(targetElement = null) {
      if (typeof window.renderMathInElement !== 'function') return;
      const target = targetElement || document.getElementById('questionListContainer');
      if (!target) return;
      let deferred = [];
      try {
        normalizeMathUnicodeIn(target);
        // 先清掉上一轮留下的延后标记，再按当前可见性重算
        target.querySelectorAll('.katex-defer').forEach((el) => {
          el.classList.remove('katex-defer');
        });
        deferred = collectKatexDeferredContainers(target);
        deferred.forEach((el) => el.classList.add('katex-defer'));
        const katexOptions = Object.assign({}, KATEX_OPTIONS, {
          ignoredClasses: (KATEX_OPTIONS.ignoredClasses || ['katex']).concat(['katex-defer'])
        });
        window.renderMathInElement(target, katexOptions);
      } catch (err) {
        console.warn('KaTeX render error:', err);
      } finally {
        // 标记必须撤掉：否则展开解析框时那一层会被 ignoredClasses 挡回来，公式永远排不出来
        deferred.forEach((el) => el.classList.remove('katex-defer'));
      }
    }

    function escapeHtml(str) {
      if (!str) return '';
      return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#039;');
    }

    /**
     * 将题干按段落切分为 HTML，同时保留跨行显示公式/表格块（$$...$$、\[...\]、裸 \begin{array}...\end{array}），
     * 避免按 \n 拆成多个 <p> 后导致 KaTeX auto-render 无法跨节点匹配定界符。
     */
    /* ── 配图随文 ────────────────────────────────────────────────────
       figure.anchor 写的是正文里引用它的那句话，渲染时把图插到那句话后面并右浮，
       跟书上「文在左、图在右」的版式一样，图不再全堆在题干末尾占满屏幕。
       figure.anchor_host='analysis' 的图属于解析正文，插在解析里。
       没有 anchor、或者锚点落进公式中间的图，退回排在末尾（老行为）。 */
    /* opts: { layout: 'anchor'|'inline'|'float'|'block'|'behind'|'auto', anchored: bool, figKey: str } */
    function eagleFigureHtml(f, qNum, opts) {
      const options = (opts && typeof opts === 'object') ? opts : { anchored: !!opts };
      const imgUrl = (f.url && f.url.startsWith('/') && API_BASE) ? (API_BASE + f.url) : (f.url || f.file || '');
      if (!imgUrl) return '';
      const key = options.figKey || '';
      const ctxAttr = key ? ` oncontextmenu="openFigureLayoutMenu(event, '${key}', '${options.docId || ''}', '${options.number == null ? '' : options.number}')"` : '';
      const alt = `第 ${qNum} 题配图`;
      if (options.layout === 'inline') {
        return `<span class="eagle-q-figure eagle-q-figure-inline eagle-q-figure-layoutable"${ctxAttr}><img src="${escapeHtml(imgUrl)}" alt="${alt}" /></span>`;
      }
      if (options.layout === 'float') {
        return `<div class="my-3 eagle-q-figure eagle-q-figure-anchor eagle-q-figure-layoutable"${ctxAttr}><img src="${escapeHtml(imgUrl)}" alt="${alt}" /></div>`;
      }
      if (options.layout === 'block') {
        return `<div class="eagle-q-figure eagle-q-figure-block eagle-q-figure-layoutable"${ctxAttr}><img src="${escapeHtml(imgUrl)}" alt="${alt}" /></div>`;
      }
      if (options.layout === 'behind') {
        return `<div class="eagle-q-figure eagle-q-figure-behind eagle-q-figure-layoutable"${ctxAttr}><img src="${escapeHtml(imgUrl)}" alt="${alt}" /></div>`;
      }
      if (options.anchored) {
        return `<div class="my-3 eagle-q-figure eagle-q-figure-anchor eagle-q-figure-layoutable"${ctxAttr}><img src="${escapeHtml(imgUrl)}" alt="${alt}" /></div>`;
      }
      return `<div class="my-3 eagle-q-figure eagle-q-figure-layoutable"${ctxAttr}><img src="${escapeHtml(imgUrl)}" alt="${alt}" class="max-h-56 max-w-full inline-block rounded-lg border border-slate-200 bg-white p-1.5 shadow-2xs" /></div>`;
    }

    /* 多张题面图排成网格：书上这些图本来就是横排一行，竖着摞起来会占掉大半屏，
       左边还空一大块。一张图就没必要套网格。 */
    function eagleFigureGridHtml(figures, qNum, opts) {
      const list = Array.isArray(figures) ? figures : [];
      if (!list.length) return '';
      const options = (opts && typeof opts === 'object') ? opts : {};
      const multi = options.multi || 'grid';
      const make = (f) => eagleFigureHtml(f, qNum, {
        layout: options.layoutFor ? options.layoutFor(f) : 'auto',
        anchored: false,
        figKey: options.figKeyOf ? options.figKeyOf(f) : '',
        docId: options.docId,
        number: options.number,
      });
      // 环绕模式的图不能待在网格里（grid item 会把 float 压成 none），
      // 单独拿出来右浮在正文旁边。
      const floated = list.filter(f => (options.layoutFor ? options.layoutFor(f) : 'auto') === 'float');
      const rest = list.filter(f => floated.indexOf(f) < 0);
      const floatedHtml = floated.map(f => eagleFigureHtml(f, qNum, {
        layout: 'float', anchored: true, figKey: options.figKeyOf ? options.figKeyOf(f) : '',
        docId: options.docId, number: options.number,
      })).join('');
      if (!rest.length) return floatedHtml;
      if (rest.length === 1) return make(rest[0]) + floatedHtml;
      if (multi === 'stack') {
        return `<div class="eagle-q-figure-stack">${rest.map(make).join('')}</div>` + floatedHtml;
      }
      return `<div class="eagle-q-figure-grid">${rest.map(make).join('')}</div>` + floatedHtml;
    }

    /* 正文里的数学段区间。切分点落进公式中间会把公式劈成两半，这种锚点要作废。 */
    function eagleMathSpans(text) {
      const re = /(\$\$[\s\S]*?\$\$|\\\[[\s\S]*?\\\]|(?<!\\)\$[^$\n]+\$|\\\([^\n]*?\\\)|\\begin\{(array|cases|rcases|aligned|align\*?|alignedat|gather\*?|gathered|matrix|pmatrix|bmatrix|Bmatrix|vmatrix|Vmatrix|smallmatrix|split|multline\*?)\}[\s\S]*?\\end\{\2\})/g;
      const spans = [];
      let m;
      while ((m = re.exec(text)) !== null) {
        const bare = Boolean(m[2]);
        const multi = m[0].includes('\n') && (m[0].startsWith('$$') || m[0].startsWith('\\['));
        if (!bare && !multi) continue;
        spans.push([m.index, m.index + m[0].length]);
      }
      return spans;
    }

    /* 找出可以插图的锚点：锚点要在正文里只出现一次，落点也不能切进公式中间。 */
    function eagleFigureAnchors(text, figures) {
      const src = String(text || '');
      const spans = eagleMathSpans(src);
      const hits = [];
      for (const f of (Array.isArray(figures) ? figures : [])) {
        if (!f) continue;
        const anchor = f.anchor ? String(f.anchor) : '';
        if (!anchor) continue;
        const at = src.indexOf(anchor);
        if (at < 0) continue;
        if (src.indexOf(anchor, at + 1) >= 0) continue;
        const end = at + anchor.length;
        if (spans.some(span => end > span[0] && end < span[1])) continue;
        hits.push({ f: f, at: at, end: end });
      }
      hits.sort((a, b) => a.at - b.at);
      const kept = [];
      let guard = -1;
      for (const hit of hits) {
        if (hit.at >= guard) { kept.push(hit); guard = hit.end; }
      }
      return kept;
    }

    /* 题干 HTML：带 anchor 的图插到引用它的句子后面，没有 anchor 的排末尾。 */
    function renderEagleStemWithFiguresHtml(rawStem, stemFigures, qNum, opts) {
      const src = String(rawStem || '');
      const options = (opts && typeof opts === 'object') ? opts : {};
      // 解析专用图（anchor_host='analysis'）跟着解析走，题干里不出现
      const figs = (Array.isArray(stemFigures) ? stemFigures : []).filter(f => f && (f.anchor_host || 'stem') !== 'analysis');
      if (!figs.length) return formatEagleStemBlocksHtml(src);
      const docId = options.docId || '';
      const number = options.number == null ? qNum : options.number;
      const multi = options.multi || 'grid';
      const keyOf = (f) => (typeof figureLayoutKey === 'function' ? figureLayoutKey(f, docId, number) : '');
      const layoutOf = (f) => {
        if (typeof figureLayoutOf !== 'function') return 'auto';
        const own = figureLayoutOf(f, docId, number);
        return own === 'auto' ? 'auto' : own;
      };
      const kept = eagleFigureAnchors(src, figs);
      if (!kept.length) {
        return formatEagleStemBlocksHtml(src) + eagleFigureGridHtml(figs, qNum, { multi, docId, number, figKeyOf: keyOf, layoutFor: layoutOf });
      }
      const used = new Set(kept.map(hit => hit.f));
      const parts = [];
      let cursor = 0;
      for (const hit of kept) {
        parts.push(formatEagleStemBlocksHtml(src.slice(cursor, hit.end)));
        const layout = layoutOf(hit.f);
        const anchored = layout === 'auto' || layout === 'float';
        parts.push(eagleFigureHtml(hit.f, qNum, { layout: layout === 'auto' ? 'anchor' : layout, anchored, figKey: keyOf(hit.f), docId, number }));
        cursor = hit.end;
      }
      parts.push(formatEagleStemBlocksHtml(src.slice(cursor)));
      parts.push(eagleFigureGridHtml(figs.filter(f => !used.has(f)), qNum, { multi, docId, number, figKeyOf: keyOf, layoutFor: layoutOf }));
      return parts.join('');
    }

    /* 解析正文 HTML：解析自己引用的图（anchor_host='analysis'）插到对应句子后面。 */
    function renderEagleAnalysisWithFiguresHtml(rawAnalysis, figures, qNum, opts) {
      const src = String(rawAnalysis || '');
      if (!src.trim()) return '';
      const options = (opts && typeof opts === 'object') ? opts : {};
      const figs = (Array.isArray(figures) ? figures : []).filter(f => f && (f.anchor_host || 'stem') === 'analysis');
      const docId = options.docId || '';
      const number = options.number == null ? qNum : options.number;
      const multi = options.multi || 'grid';
      const keyOf = (f) => (typeof figureLayoutKey === 'function' ? figureLayoutKey(f, docId, number) : '');
      const layoutOf = (f) => (typeof figureLayoutOf === 'function' ? figureLayoutOf(f, docId, number) : 'auto');
      const kept = eagleFigureAnchors(src, figs);
      if (!kept.length) {
        return escapeHtml(src.trim()) + eagleFigureGridHtml(figs, qNum, { multi, docId, number, figKeyOf: keyOf, layoutFor: layoutOf });
      }
      const used = new Set(kept.map(hit => hit.f));
      const parts = [];
      let cursor = 0;
      for (const hit of kept) {
        parts.push(escapeHtml(src.slice(cursor, hit.end)));
        const layout = layoutOf(hit.f);
        const anchored = layout === 'auto' || layout === 'float';
        parts.push(eagleFigureHtml(hit.f, qNum, { layout: layout === 'auto' ? 'anchor' : layout, anchored, figKey: keyOf(hit.f), docId, number }));
        cursor = hit.end;
      }
      parts.push(escapeHtml(src.slice(cursor)));
      parts.push(eagleFigureGridHtml(figs.filter(f => !used.has(f)), qNum, { multi, docId, number, figKeyOf: keyOf, layoutFor: layoutOf }));
      return parts.join('');
    }

    function formatEagleStemBlocksHtml(rawStem) {
      const normalized = String(rawStem || '').replace(/\r\n?/g, '\n');
      if (!normalized.trim()) return '';

      // 列表题卡也使用公共表格解析器，避免逐行包进 <p> 后把管道表打散。
      const renderer = typeof window !== 'undefined' && window.QBRender;
      const tables = renderer && (normalized.includes('|') || /<table/i.test(normalized))
        ? renderer.findTables(normalized) : [];
      if (tables.length) {
        const blocks = [];
        let from = 0;
        tables.forEach((table) => {
          blocks.push(formatEagleStemBlocksHtml(normalized.slice(from, table.start)));
          const host = document.createElement('div');
          renderer.renderTypeset(host, normalized.slice(table.start, table.end), { empty: '' });
          blocks.push(host.innerHTML);
          from = table.end;
        });
        blocks.push(formatEagleStemBlocksHtml(normalized.slice(from)));
        return blocks.join('');
      }

      const pClass = 'font-serif leading-relaxed mb-2 text-slate-800 text-sm sm:text-base';
      const mathBlockClass = `eagle-stem-math ${pClass} overflow-x-auto`;
      const pushTextLines = (chunk, out) => {
        if (!chunk) return;
        chunk.split('\n').forEach((line) => {
          if (line.trim()) {
            out.push(`<p class="${pClass}">${escapeHtml(line)}</p>`);
          }
        });
      };

      const tokenRe = /(\$\$[\s\S]*?\$\$|\\\[[\s\S]*?\\\]|(?<!\\)\$[^$\n]+\$|\\\([^\n]*?\\\)|\\begin\{(array|cases|rcases|aligned|align\*?|alignedat|gather\*?|gathered|matrix|pmatrix|bmatrix|Bmatrix|vmatrix|Vmatrix|smallmatrix|split|multline\*?)\}[\s\S]*?\\end\{\2\})/g;
      const htmlParts = [];
      let cursor = 0;
      let match;

      while ((match = tokenRe.exec(normalized)) !== null) {
        const token = match[0];
        const isBareEnv = Boolean(match[2]);
        const isMultilineDisplay = token.includes('\n') && (token.startsWith('$$') || token.startsWith('\\['));
        if (!isBareEnv && !isMultilineDisplay) {
          continue;
        }
        const before = normalized.slice(cursor, match.index);
        // 避免把行尾反斜杠或半开定界符拆开；若前置切片只含空白则直接略过
        pushTextLines(before, htmlParts);
        const mathSource = isBareEnv ? `$$\n${token}\n$$` : token;
        htmlParts.push(`<div class="${mathBlockClass}">${escapeHtml(mathSource)}</div>`);
        cursor = match.index + token.length;
      }

      pushTextLines(normalized.slice(cursor), htmlParts);
      return htmlParts.join('');
    }

    /* ===== SANITIZER-BLOCK-START ===== */
    /*
     * 内容净化：题干 / 解析里混进来的 HTML 不能变成可执行内容。
     *
     * 规则（保守但够用）：
     *   1. script / style / iframe / object / embed / applet / noscript 连内容一起删；
     *      link / meta / base / frame / frameset 只删标签本身。
     *   2. 所有 on* 事件属性删掉 —— 双引号 / 单引号 / 无引号 / 大写 / 斜杠分隔都算。
     *   3. href / src / action / formaction 等属性里的 javascript: / vbscript: /
     *      data:text/html 伪协议删掉；data:image/* 保留（题目配图靠它）。
     *   4. 公式、MathML、KaTeX、正文里的尖括号（a<b>c、x < y）一律原样保留。
     */
    const SANITIZE_DROP_WITH_CONTENT = ['script', 'style', 'iframe', 'object', 'embed', 'applet', 'noscript'];
    const SANITIZE_SCRIPT_LIKE = ['script', 'style'];
    const SANITIZE_DROP_TAG_ONLY = ['link', 'meta', 'base', 'frame', 'frameset'];
    const SANITIZE_URL_ATTRS = ['xlink:href', 'href', 'src', 'action', 'formaction', 'poster', 'background', 'srcdoc'];

    function sanitizeMathHtml(html) {
      if (!html) return '';
      return sanitizeHtmlFragment(String(html));
    }

    function sanitizeHtmlFragment(html) {
      let out = '';
      let i = 0;
      const n = html.length;
      while (i < n) {
        const lt = html.indexOf('<', i);
        if (lt < 0) { out += html.slice(i); break; }
        out += html.slice(i, lt);
        const next = html[lt + 1] || '';
        // '<' 后面不是标签起始（多半是正文里的数学不等号）→ 当普通文本原样留着
        if (!/[a-zA-Z/!?]/.test(next)) { out += '<'; i = lt + 1; continue; }
        const end = findTagEnd(html, lt);
        if (end < 0) { out += html.slice(lt); break; }
        const tagText = html.slice(lt, end + 1);
        const match = /^<(\/?)\s*([a-zA-Z][a-zA-Z0-9:_.-]*)/.exec(tagText);
        const tagName = match ? match[2].toLowerCase() : '';
        const isEndTag = match ? match[1] === '/' : false;
        if (!isEndTag && SANITIZE_DROP_WITH_CONTENT.indexOf(tagName) >= 0) {
          const closeRe = new RegExp('<\\/\\s*' + tagName + '\\s*>', 'i');
          const rest = html.slice(end + 1);
          const hit = closeRe.exec(rest);
          if (hit) i = end + 1 + hit.index + hit[0].length;
          else i = SANITIZE_SCRIPT_LIKE.indexOf(tagName) >= 0 ? n : end + 1;
          continue;
        }
        if (!isEndTag && SANITIZE_DROP_TAG_ONLY.indexOf(tagName) >= 0) { i = end + 1; continue; }
        out += isEndTag ? tagText : sanitizeTagAttributes(tagText);
        i = end + 1;
      }
      return out;
    }

    // 找标签结束位置：引号里的 > 不算结束
    function findTagEnd(html, from) {
      let j = from + 1;
      let quote = '';
      while (j < html.length) {
        const ch = html[j];
        if (quote) { if (ch === quote) quote = ''; }
        else if (ch === '"' || ch === "'") quote = ch;
        else if (ch === '>') return j;
        j++;
      }
      return -1;
    }

    // 标签里的属性逐个过：事件属性删掉，危险伪协议删掉，其余原样保留
    function sanitizeTagAttributes(tagText) {
      const match = /^<([a-zA-Z][a-zA-Z0-9:_.-]*)([\s\S]*?)(\/?)>$/.exec(tagText);
      if (!match) return tagText;
      const name = match[1];
      const rawAttrs = match[2];
      const selfClose = match[3];
      const parts = rawAttrs.match(/[^\s=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'`<>]+))?/g) || [];
      const kept = [];
      for (const raw of parts) {
        const am = /^([^\s=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'`<>]+)))?$/.exec(raw);
        if (!am) continue;
        const attrName = am[1].replace(/^\//, '').toLowerCase();
        const hasValue = am[0].indexOf('=') >= 0;
        const value = am[2] !== undefined ? am[2] : (am[3] !== undefined ? am[3] : (am[4] !== undefined ? am[4] : ''));
        if (/^on[a-z0-9_-]*$/.test(attrName)) continue;
        if (hasValue && SANITIZE_URL_ATTRS.indexOf(attrName) >= 0 && isDangerousUrl(value)) continue;
        kept.push(raw);
      }
      return '<' + name + (kept.length ? ' ' + kept.join(' ') : '') + selfClose + '>';
    }

    // javascript: / vbscript: / data:text/html 一律危险；data:image/* 留着（题目配图）
    function isDangerousUrl(value) {
      const normalized = decodeUrlEntities(String(value == null ? '' : value))
        // eslint-disable-next-line no-control-regex -- 要还原的是被转义成 %00–%20 的空格与换行，必须匹配控制字符
        .replace(/[\s\u0000-\u0020]/g, '')
        .toLowerCase();
      if (!normalized) return false;
      if (normalized.indexOf('javascript:') === 0 || normalized.indexOf('vbscript:') === 0) return true;
      if (normalized.indexOf('data:') === 0) return normalized.indexOf('data:image/') !== 0;
      return false;
    }

    function decodeUrlEntities(text) {
      return String(text)
        .replace(/&#x([0-9a-f]+);?/gi, (m, hex) => { const code = parseInt(hex, 16); return Number.isFinite(code) ? String.fromCharCode(code) : ''; })
        .replace(/&#(\d+);?/g, (m, dec) => { const code = Number(dec); return Number.isFinite(code) ? String.fromCharCode(code) : ''; })
        .replace(/&colon;/gi, ':');
    }
    /* ===== SANITIZER-BLOCK-END ===== */

    // ---- 难度估算：只用真实信号（题型/分值/题干长度/配图/小问/解析长度） ----
    function estimateDifficultyStars(ctx) {
      const typeWeight = { single_choice: 0, multiple_choice: 1, fill_blank: 1, true_false: -1, free_response: 2 };
      let pts = typeWeight[ctx.questionType] || 0;
      const score = Number(ctx.score || 0);
      if (score >= 12) pts += 2; else if (score >= 10) pts += 1;
      const len = Number(ctx.stemLength || 0);
      if (len > 220) pts += 2; else if (len > 110) pts += 1;
      if (Number(ctx.figureCount || 0) > 0) pts += 1;
      if (Number(ctx.subCount || 0) > 1) pts += 1;
      if (Number(ctx.analysisLength || 0) > 400) pts += 1;
      if (pts <= -1) return 1;
      if (pts <= 0) return 2;
      if (pts <= 2) return 3;
      if (pts <= 3) return 4;
      return 5;
    }

    // ================= 初始化与数据拉取 =================
    // OneNote 回跳轮询：每波只盯一小会儿，拿到定位就收工。
    // 原来是无限定时器每 1.2 秒轮一次 —— 页面挂一天就是 7 万多个请求，
    // 后端每次都要去 runtime 目录把深链文件查一遍，纯烧电。
    // 窗口被协议置前时再开一波（visibility/focus），这样第二次从 OneNote 回来还能定位。
    const DEEP_LINK_POLL_WINDOW_MS = 300000;   // 单波最多盯 5 分钟
    const DEEP_LINK_POLL_FAST_MS = 1200;       // 开头密一点，尽快接住回跳
    const DEEP_LINK_POLL_SLOW_MS = 5000;
    const DEEP_LINK_POLL_FAST_UNTIL_MS = 60000;
    const DEEP_LINK_POLL_HIDDEN_MS = 3000;     // 页面不在前台时的歇脚间隔
    let deepLinkPollGeneration = 0;
    let deepLinkFocusArmTimer = 0;

    async function consumeDeepLinkOnce() {
      try {
        const resp = await fetch(`${API_BASE}/api/deep-link`, { headers: { 'X-QB-Request': '1' } });
        if (!resp.ok) return false;
        const data = await resp.json();
        const action = data && data.action ? String(data.action) : '';
        if (action === 'import_pack' && data.payload) {
          void handleProtocolImportPack(data.payload);
          return true;
        }
        if (action === 'community_auth') {
          void handleProtocolCommunityAuth(data.payload || {});
          return true;
        }
        const qid = data && data.q ? String(data.q) : '';
        if (!qid) return false;
        locateQuestionById(qid);
        return true;
      } catch (_) {
        return false; // 回跳轮询失败时静默，下一轮再试
      }
    }

    function startDeepLinkPolling() {
      const generation = ++deepLinkPollGeneration;
      const startedAt = Date.now();
      const schedule = async () => {
        if (generation !== deepLinkPollGeneration) return;
        const elapsed = Date.now() - startedAt;
        if (elapsed > DEEP_LINK_POLL_WINDOW_MS) return;
        // 页面切到后台就别打扰后端了，回前台再继续
        if (document.hidden) {
          setTimeout(schedule, DEEP_LINK_POLL_HIDDEN_MS);
          return;
        }
        const consumed = await consumeDeepLinkOnce();
        if (consumed) return; // 这一波定位到了，收工；下次置前再开新波
        const delay = elapsed < DEEP_LINK_POLL_FAST_UNTIL_MS
          ? DEEP_LINK_POLL_FAST_MS
          : DEEP_LINK_POLL_SLOW_MS;
        setTimeout(schedule, delay);
      };
      schedule();
    }

    function armDeepLinkPollingFromFocus() {
      if (document.hidden) return;
      window.clearTimeout(deepLinkFocusArmTimer);
      deepLinkFocusArmTimer = window.setTimeout(async () => {
        const hit = await consumeDeepLinkOnce();
        if (!hit) startDeepLinkPolling();
      }, 200);
    }

    /**
     * 启动时异步读取当前软件版本号，填到左上角 ≡ 主菜单（左下脚标已撤）。
     */
    async function loadEagleAppVersion() {
      try {
        const resp = await fetch('/api/status', { cache: 'no-store' });
        if (!resp.ok) return;
        const payload = await resp.json();
        const ver = payload && payload.app_version ? String(payload.app_version).trim() : '';
        if (!ver) return;
        const menuPill = document.getElementById('eagleMenuVersionPill');
        if (menuPill) {
          menuPill.textContent = `v${ver}`;
          menuPill.classList.remove('hidden');
        }
        void noticeOfficialUpdate();
      } catch {
        // 离线或独立静态预览场景下静默略过，不影响工作台加载
      }
    }

    let latestOfficialUpdateInfo = null;
    let eagleUpdatePopupBound = false;

    function updateDismissKey(latest) {
      return `tiyouju-update-dismissed:${String(latest || '').trim()}`;
    }

    function isUpdateDismissed(latest) {
      if (!latest) return false;
      try {
        return sessionStorage.getItem(updateDismissKey(latest)) === '1';
      } catch {
        return false;
      }
    }

    function dismissUpdatePopup(latest) {
      if (!latest) return;
      try {
        sessionStorage.setItem(updateDismissKey(latest), '1');
      } catch (_) {}
    }


    function formatUpdateBytes(bytes) {
      const n = Number(bytes) || 0;
      if (n <= 0) return '0 MB';
      if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
      return `${(n / (1024 * 1024)).toFixed(1)} MB`;
    }

    function formatUpdateSpeed(bps) {
      const n = Number(bps) || 0;
      if (n <= 0) return '测速中…';
      if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(2)} MB/s`;
      return `${(n / 1024).toFixed(0)} KB/s`;
    }

    function formatUpdateEta(seconds) {
      const s = Number(seconds);
      if (!Number.isFinite(s) || s <= 0) return '';
      if (s < 60) return ` · 约剩 ${Math.ceil(s)} 秒`;
      const m = Math.floor(s / 60);
      const rem = Math.ceil(s % 60);
      return ` · 约剩 ${m} 分 ${rem} 秒`;
    }

    function applyUpdateProgressCard(prefix, progress) {
      const box = document.getElementById(`${prefix}Progress`);
      const stageEl = document.getElementById(`${prefix}ProgressStage`);
      const pctEl = document.getElementById(`${prefix}ProgressPct`);
      const fillEl = document.getElementById(`${prefix}ProgressFill`);
      const bytesEl = document.getElementById(`${prefix}ProgressBytes`);
      const speedEl = document.getElementById(`${prefix}ProgressSpeed`);
      if (!box) return;
      if (!progress || ['idle', 'failed', 'cancelled'].includes(progress.status)) {
        box.classList.add('hidden');
        if (fillEl) fillEl.classList.remove('is-indeterminate');
        return;
      }
      box.classList.remove('hidden');
      const status = String(progress.status || '');
      const total = Number(progress.bytes_total) || 0;
      const done = Number(progress.bytes_downloaded) || 0;
      const pct = Number(progress.percent) || 0;
      const indeterminate = status === 'preparing' || (status === 'downloading' && total <= 0);
      if (stageEl) stageEl.textContent = progress.stage_label || '正在从官网下载更新…';
      if (pctEl) pctEl.textContent = indeterminate ? '准备中' : `${pct.toFixed(total > 0 && pct < 100 ? 1 : 0)}%`;
      if (fillEl) {
        fillEl.classList.toggle('is-indeterminate', indeterminate);
        fillEl.style.width = indeterminate ? '38%' : `${Math.max(0, Math.min(100, pct))}%`;
      }
      if (bytesEl) {
        bytesEl.textContent = total > 0
          ? `${formatUpdateBytes(done)} / ${formatUpdateBytes(total)}`
          : (done > 0 ? `已下载 ${formatUpdateBytes(done)}` : '正在连接 tiyouju.com…');
      }
      if (speedEl) {
        if (status === 'ready') speedEl.textContent = '安装包已校验';
        else if (status === 'cancelling') speedEl.textContent = '正在停止下载…';
        else if (status === 'verifying') speedEl.textContent = '正在校验 SHA-256…';
        else if (status === 'backing_up') speedEl.textContent = '正在备份题库…';
        else if (status === 'launching' || status === 'succeeded') speedEl.textContent = '即将启动安装程序';
        else speedEl.textContent = `${formatUpdateSpeed(progress.speed_bps)}${formatUpdateEta(progress.eta_seconds)}`;
      }
    }

    let eagleUpdateController = null;
    function getEagleUpdateController() {
      if (eagleUpdateController) return eagleUpdateController;
      eagleUpdateController = QBUpdate.create({
        request: async (path, options = {}) => {
          const resp = await fetch(`${API_BASE}${path}`, {
            cache: 'no-store', ...options,
            headers: { 'X-QB-Request': '1', 'Content-Type': 'application/json' },
            ...(options.body ? { body: JSON.stringify(options.body) } : {})
          });
          const data = await resp.json().catch(() => ({}));
          if (!resp.ok || (data.error && path !== '/api/update/progress')) {
            if (path.startsWith('/api/update/check')) latestOfficialUpdateInfo = null;
            throw new Error(data.error || '更新服务暂不可用，请稍后重试。');
          }
          if (path.startsWith('/api/update/check')) latestOfficialUpdateInfo = data;
          return data;
        },
        installBlock: () => {
          if (document.getElementById('unifiedEditorDialog')?.open || document.getElementById('answerEditorDialog')?.open
              || opState.recropActive || window.APISettings?.hasUnsavedChanges?.() || window.APISettings?.isMutating?.()) {
            return '安装包已校验。请先完成手头的编辑，再点「继续安装」。';
          }
          return '';
        },
        onChange: (state) => {
          QBUpdate.renderPlan(document.getElementById('eaglePrefUpdatePlan'), state);
          QBUpdate.renderPlan(document.getElementById('eagleUpdatePopupPlan'), state);
          QBUpdate.renderHandoff(state);
          const p = state.progress;
          applyUpdateProgressCard('eagleUpdatePopup', p);
          applyUpdateProgressCard('eaglePrefUpdate', p);
          for (const id of ['eagleUpdatePopupInstall', 'eaglePrefUpdateInstallBtn']) {
            const btn = document.getElementById(id);
            if (!btn) continue;
            btn.textContent = state.label;
            btn.disabled = state.disabled;
            btn.classList.toggle('hidden', !state.visible);
          }
          for (const id of ['eagleUpdatePopupCancel', 'eaglePrefUpdateCancelBtn']) {
            const btn = document.getElementById(id);
            if (!btn) continue;
            btn.classList.toggle('hidden', !state.cancelVisible);
            btn.disabled = state.cancelDisabled;
            btn.textContent = p.status === 'cancelling' ? '正在取消…' : '取消下载';
          }
          const checkBtn = document.getElementById('eaglePrefUpdateCheckBtn');
          if (checkBtn) { checkBtn.disabled = state.checkDisabled; checkBtn.textContent = state.checking ? '正在检查…' : '检查更新'; }
          const statusEl = document.getElementById('eaglePrefUpdateStatus');
          if (statusEl) {
            statusEl.textContent = p.active && !p.installing && !state.error ? '下载校验后会接着安装。需要停止时，请点「取消下载」。' : state.message;
            statusEl.setAttribute('role', 'status');
            statusEl.setAttribute('aria-live', 'polite');
          }
          setEagleUpdatePopupStatus(state.message, state.error);
        }
      });
      for (const id of ['eagleUpdatePopupCancel', 'eaglePrefUpdateCancelBtn']) {
        document.getElementById(id)?.addEventListener('click', () => { void eagleUpdateController.cancel(); });
      }
      return eagleUpdateController;
    }

    function syncEagleUpdateProgressUI(progress) {
      getEagleUpdateController().sync(progress);
    }

    function setEagleUpdatePopupStatus(text, isError = false) {
      const statusEl = document.getElementById('eagleUpdatePopupStatus');
      if (!statusEl) return;
      statusEl.textContent = text || '';
      statusEl.classList.toggle('hidden', !text);
      statusEl.classList.toggle('is-error', Boolean(isError));
    }

    async function triggerOfficialUpdateInstall() {
      await getEagleUpdateController().start();
    }

    function bindEagleUpdatePopupControls() {
      if (eagleUpdatePopupBound) return;
      const popup = document.getElementById('eagleUpdatePopup');
      if (!popup) return;
      eagleUpdatePopupBound = true;
      const installBtn = document.getElementById('eagleUpdatePopupInstall');
      const laterBtn = document.getElementById('eagleUpdatePopupLater');
      const closeBtn = document.getElementById('eagleUpdatePopupClose');
      const aboutBtn = document.getElementById('eagleUpdatePopupAbout');
      const dismiss = () => {
        if (latestOfficialUpdateInfo?.latest) dismissUpdatePopup(latestOfficialUpdateInfo.latest);
        popup.classList.add('hidden');
      };
      if (laterBtn) laterBtn.addEventListener('click', dismiss);
      if (closeBtn) closeBtn.addEventListener('click', dismiss);
      if (aboutBtn) {
        aboutBtn.addEventListener('click', () => {
          popup.classList.add('hidden');
          openEaglePreferencesModal('about');
        });
      }
      if (installBtn) installBtn.addEventListener('click', () => { void triggerOfficialUpdateInstall(); });
    }

    function showEagleUpdatePopup(data) {
      const popup = document.getElementById('eagleUpdatePopup');
      if (!popup || !data || !data.update_available) return;
      bindEagleUpdatePopupControls();
      const titleEl = document.getElementById('eagleUpdatePopupTitle');
      const subEl = document.getElementById('eagleUpdatePopupSub');
      const listEl = document.getElementById('eagleUpdatePopupHighlights');
      if (titleEl) titleEl.textContent = `v${data.latest}`;
      if (subEl) subEl.textContent = `当前版本 v${data.current} → 官网最新版 v${data.latest}`;
      if (listEl) {
        listEl.textContent = '';
        const items = Array.isArray(data.highlights) && data.highlights.length
          ? data.highlights.slice(0, 3)
          : [];
        items.forEach((item) => {
          const li = document.createElement('li');
          li.textContent = String(item);
          listEl.appendChild(li);
        });
        listEl.classList.toggle('hidden', items.length === 0);
      }
      getEagleUpdateController().updateLatest(data);
      popup.classList.remove('hidden');
    }

    function handleEagleVersionPillClick(event) {
      if (!latestOfficialUpdateInfo || !latestOfficialUpdateInfo.update_available) return;
      event.stopPropagation();
      hideEagleAppMainMenu();
      showEagleUpdatePopup(latestOfficialUpdateInfo);
    }
    window.handleEagleVersionPillClick = handleEagleVersionPillClick;

    function applyOfficialUpdateState(data, { allowPopup = true } = {}) {
      if (!data) return;
      latestOfficialUpdateInfo = data;
      getEagleUpdateController().updateLatest(data);
      if (!data.update_available) return;
      const pill = document.getElementById('eagleMenuVersionPill');
      if (pill) {
        pill.textContent = `v${data.current} · 可更新到 ${data.latest}`;
        pill.className = 'text-[10px] font-mono px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200 whitespace-nowrap';
        pill.closest('.eagle-menu-footer-link')?.classList.add('has-update-pill');
      }
      if (allowPopup && !isUpdateDismissed(data.latest)) {
        showEagleUpdatePopup(data);
      }
    }

    async function noticeOfficialUpdate() {
      void getEagleUpdateController().refresh().catch(() => {});
      try {
        const resp = await fetch('/api/update/check?auto=1', {
          method: 'POST',
          headers: { 'X-QB-Request': '1' }
        });
        if (!resp.ok) return;
        const data = await resp.json();
        applyOfficialUpdateState(data, { allowPopup: true });
      } catch (_) {}
    }

    let autoTagBackgroundEnabled = false;
    let autoTagBackgroundBusy = false;

    function ensureEagleHoverTipEl() {
      let tip = document.getElementById('eagleHoverTip');
      if (tip) return tip;
      tip = document.createElement('div');
      tip.id = 'eagleHoverTip';
      tip.setAttribute('role', 'tooltip');
      tip.innerHTML = '<div class="eagle-hover-tip-arrow" aria-hidden="true"></div><strong class="eagle-hover-tip-title"></strong><div class="eagle-hover-tip-body"></div>';
      document.body.appendChild(tip);
      return tip;
    }

    function restoreNativeTitleFromTip(el) {
      if (!el || !el.getAttribute) return;
      const native = el.getAttribute('data-tip-native');
      if (native == null) return;
      el.setAttribute('title', native);
      el.removeAttribute('data-tip-native');
    }

    function hideEagleHoverTip() {
      const tip = document.getElementById('eagleHoverTip');
      if (tip) tip.classList.remove('is-open');
      if (eagleHoverTipAnchor) restoreNativeTitleFromTip(eagleHoverTipAnchor);
    }

    function setEagleTip(el, titleOrOpts, bodyMaybe) {
      if (!el) return;
      let title = '';
      let body = '';
      let whenTruncated = false;
      if (titleOrOpts && typeof titleOrOpts === 'object') {
        title = String(titleOrOpts.title || '').trim();
        body = String(titleOrOpts.body || '').trim();
        whenTruncated = Boolean(titleOrOpts.whenTruncated);
      } else {
        title = String(titleOrOpts || '').trim();
        body = String(bodyMaybe || '').trim();
      }
      if (title) el.setAttribute('data-tip-title', title);
      else el.removeAttribute('data-tip-title');
      if (body) el.setAttribute('data-tip-body', body);
      else el.removeAttribute('data-tip-body');
      if (whenTruncated) el.setAttribute('data-tip-when-truncated', '1');
      else el.removeAttribute('data-tip-when-truncated');
      el.removeAttribute('title');
    }

    function isEagleTipHostTruncated(host) {
      if (!host) return false;
      const nodes = [host];
      try {
        host.querySelectorAll('.truncate').forEach((el) => nodes.push(el));
      } catch (_) {}
      for (let i = 0; i < nodes.length; i += 1) {
        const el = nodes[i];
        if (!el || el.nodeType !== 1) continue;
        if (el.scrollWidth > el.clientWidth + 1) return true;
        if (el.scrollHeight > el.clientHeight + 1) return true;
      }
      return false;
    }

    function shouldSkipRedundantNativeTip(anchor, text) {
      if (!anchor || !text) return false;
      if (anchor.getAttribute('data-tip-when-truncated') === '1') {
        return !isEagleTipHostTruncated(anchor);
      }
      const visible = String(anchor.textContent || '').replace(/\s+/g, ' ').trim();
      const tipText = String(text || '').replace(/\s+/g, ' ').trim();
      if (!visible || !tipText) return false;
      // 可见文字已经等于提示文案（或提示只是可见文字加括号说明）且并未截断 → 不必再弹。
      if (!isEagleTipHostTruncated(anchor) && (tipText === visible || tipText.startsWith(visible + '（') || tipText.startsWith(visible + ' ('))) {
        return true;
      }
      return false;
    }

    function showEagleHoverTip(anchor) {
      if (!anchor) return false;
      let title = (anchor.getAttribute('data-tip-title') || '').trim();
      let body = (anchor.getAttribute('data-tip-body') || '').trim();
      const nativeTitle = (
        anchor.getAttribute('data-tip-native')
        || anchor.getAttribute('title')
        || ''
      ).trim();
      // 还没迁到 data-tip 的旧 title：统一收进毛玻璃气泡，并临时摘掉 title 防系统黄条抢戏。
      if (!title && !body && nativeTitle) {
        if (shouldSkipRedundantNativeTip(anchor, nativeTitle)) {
          hideEagleHoverTip();
          return false;
        }
        title = nativeTitle;
      }
      if (!title && !body) return false;
      const alwaysShowTip = anchor.getAttribute('data-tip-always') === '1';
      // 仅用于「看全被挡住的字」时：没被截断就不弹，避免「全部题库」这种完整可见还冒泡。
      if (!alwaysShowTip && anchor.getAttribute('data-tip-when-truncated') === '1' && !isEagleTipHostTruncated(anchor)) {
        hideEagleHoverTip();
        return false;
      }
      if (anchor.hasAttribute('title')) {
        anchor.setAttribute('data-tip-native', anchor.getAttribute('title') || '');
        anchor.removeAttribute('title');
      }
      const tip = ensureEagleHoverTipEl();
      const titleEl = tip.querySelector('.eagle-hover-tip-title');
      const bodyEl = tip.querySelector('.eagle-hover-tip-body');
      if (titleEl) {
        // 只有一行原生 title 时，放进正文更像说明气泡；有独立 title/body 时保持分层。
        if (!body && !(anchor.getAttribute('data-tip-title') || '').trim()) {
          titleEl.textContent = '';
          titleEl.style.display = 'none';
          body = title;
          title = '';
        } else {
          titleEl.textContent = title;
          titleEl.style.display = title ? '' : 'none';
        }
      }
      if (bodyEl) {
        bodyEl.textContent = body;
        bodyEl.style.display = body ? '' : 'none';
      }
      const rect = anchor.getBoundingClientRect();
      tip.style.left = '0px';
      tip.style.top = '0px';
      const inFolderTree = Boolean(
        anchor.closest && anchor.closest('#folderTreeContainer, #leftFolderSidebar')
      );
      const treePeek = inFolderTree && (anchor.getAttribute('data-tip-when-truncated') === '1' || alwaysShowTip);
      tip.classList.toggle('is-tree-peek', treePeek);
      tip.classList.toggle('is-tree-peek-rich', treePeek && Boolean(body));
      tip.classList.add('is-open');
      const tipRect = tip.getBoundingClientRect();
      const gap = 10;
      let place = 'below';
      let top = rect.bottom + gap;
      let left = rect.right - tipRect.width;

      if (treePeek) {
        // 更好的办法：全名贴在左栏外侧，和当前行对齐，不再盖住下方文件夹。
        const sidebar = document.getElementById('leftFolderSidebar');
        const sideRect = sidebar ? sidebar.getBoundingClientRect() : rect;
        place = 'right';
        left = sideRect.right + 8;
        top = rect.top + (rect.height - tipRect.height) / 2;
        if (left + tipRect.width > window.innerWidth - 8) {
          left = Math.max(8, sideRect.left - tipRect.width - 8);
          place = 'left';
        }
        top = Math.max(8, Math.min(top, window.innerHeight - tipRect.height - 8));
      } else {
        if (top + tipRect.height > window.innerHeight - 8 && rect.top - gap - tipRect.height > 8) {
          place = 'above';
          top = rect.top - gap - tipRect.height;
        }
        left = Math.max(8, Math.min(left, window.innerWidth - tipRect.width - 8));
      }
      tip.dataset.place = place;
      tip.style.left = `${Math.round(left)}px`;
      tip.style.top = `${Math.round(top)}px`;
      return true;
    }

    let eagleHoverTipAnchor = null;
    function findEagleTipHost(node) {
      if (!node || !node.closest) return null;
      const dataHost = node.closest('[data-tip-title], [data-tip-body]');
      if (dataHost) return dataHost;
      const titleHost = node.closest('[title], [data-tip-native]');
      if (!titleHost) return null;
      if (titleHost.matches('input, textarea, select, option')) return null;
      const text = (titleHost.getAttribute('data-tip-native') || titleHost.getAttribute('title') || '').trim();
      if (!text) return null;
      return titleHost;
    }
    function installEagleHoverTipDelegation() {
      if (document.documentElement.dataset.eagleTipDelegation === '1') return;
      document.documentElement.dataset.eagleTipDelegation = '1';
      document.addEventListener('mouseover', (event) => {
        const host = findEagleTipHost(event.target);
        if (host === eagleHoverTipAnchor) return;
        if (eagleHoverTipAnchor) restoreNativeTitleFromTip(eagleHoverTipAnchor);
        eagleHoverTipAnchor = host;
        if (host) {
          if (!showEagleHoverTip(host)) eagleHoverTipAnchor = null;
        } else {
          hideEagleHoverTip();
        }
      }, true);
      document.addEventListener('mouseout', (event) => {
        if (!eagleHoverTipAnchor) return;
        const to = event.relatedTarget;
        if (to && eagleHoverTipAnchor.contains(to)) return;
        if (to && findEagleTipHost(to) === eagleHoverTipAnchor) return;
        const prev = eagleHoverTipAnchor;
        eagleHoverTipAnchor = null;
        restoreNativeTitleFromTip(prev);
        hideEagleHoverTip();
      }, true);
      document.addEventListener('focusin', (event) => {
        const host = findEagleTipHost(event.target);
        if (!host) return;
        if (eagleHoverTipAnchor && eagleHoverTipAnchor !== host) restoreNativeTitleFromTip(eagleHoverTipAnchor);
        eagleHoverTipAnchor = host;
        if (!showEagleHoverTip(host)) eagleHoverTipAnchor = null;
      }, true);
      document.addEventListener('focusout', (event) => {
        if (!eagleHoverTipAnchor) return;
        const to = event.relatedTarget;
        if (to && findEagleTipHost(to) === eagleHoverTipAnchor) return;
        const prev = eagleHoverTipAnchor;
        eagleHoverTipAnchor = null;
        restoreNativeTitleFromTip(prev);
        hideEagleHoverTip();
      }, true);
      document.addEventListener('scroll', () => {
        if (eagleHoverTipAnchor) restoreNativeTitleFromTip(eagleHoverTipAnchor);
        eagleHoverTipAnchor = null;
        hideEagleHoverTip();
      }, true);
      window.addEventListener('blur', () => {
        if (eagleHoverTipAnchor) restoreNativeTitleFromTip(eagleHoverTipAnchor);
        eagleHoverTipAnchor = null;
        hideEagleHoverTip();
      });
    }
    installEagleHoverTipDelegation();

    function renderAutoTagBackgroundToggle() {
      const btn = document.getElementById('aiBgTagToggleBtn');
      if (!btn) return;
      btn.disabled = autoTagBackgroundBusy;
      const on = autoTagBackgroundEnabled;
      const stateLabel = autoTagBackgroundBusy ? '切换中…' : (on ? '开' : '关');
      const tipTitle = autoTagBackgroundBusy ? '后台补标 · 切换中' : `后台补标 · ${stateLabel}`;
      const tipBody = autoTagBackgroundBusy
        ? '正在切换后台补标，请稍候。'
        : (on
          ? '已开启。无标签题目会在后台慢慢生成候选标签；点单题会立即插队。再点一次可关闭。'
          : '开启后，无标签题目会在后台慢慢生成候选标签；点单题会立即插队。');
      btn.className = `eagle-ai-bg-toggle ${on ? 'is-on' : 'is-off'}`;
      btn.setAttribute('aria-pressed', on ? 'true' : 'false');
      btn.setAttribute('aria-label', `后台补标：${stateLabel}`);
      setEagleTip(btn, tipTitle, tipBody);
      // 图标留在按钮里，只更新状态，不往按钮上写汉字。
      if (!btn.querySelector('svg')) {
        btn.innerHTML = `
          <svg viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <path d="M2.5 3.25h7.2l3.8 3.8v5.7A1.25 1.25 0 0 1 12.25 14H2.5A1.25 1.25 0 0 1 1.25 12.75V4.5A1.25 1.25 0 0 1 2.5 3.25Z" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/>
            <circle cx="5.4" cy="9.1" r="1.15" fill="currentColor"/>
            <path d="M10.2 2.2a3.1 3.1 0 0 1 2.95 2.2" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/>
            <path d="M13.55 3.05v1.55H12" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/>
          </svg>
        `;
      }
    }

    async function loadAutoTagBackgroundState() {
      try {
        const resp = await fetch(`${API_BASE}/api/settings/features`, { cache: 'no-store' });
        if (!resp.ok) return;
        const payload = await resp.json();
        const feat = Array.isArray(payload.features)
          ? payload.features.find((item) => item && item.key === 'auto_tag_background')
          : null;
        autoTagBackgroundEnabled = Boolean(feat && feat.enabled);
        renderAutoTagBackgroundToggle();
      } catch {
        // 离线或独立测试环境保持默认关
      }
    }

    async function toggleAutoTagBackground() {
      if (autoTagBackgroundBusy) return;
      const nextValue = !autoTagBackgroundEnabled;
      autoTagBackgroundBusy = true;
      renderAutoTagBackgroundToggle();
      try {
        const body = nextValue
          ? { features: { knowledge_tags: true, auto_tag_background: true } }
          : { features: { auto_tag_background: false } };
        const resp = await fetch(`${API_BASE}/api/settings/features`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-QB-Request': '1',
            'Referer': window.location.href
          },
          body: JSON.stringify(body)
        });
        if (!resp.ok) {
          const err = await resp.json().catch(() => null);
          throw new Error((err && err.error) || `保存失败（HTTP ${resp.status}）`);
        }
        const payload = await resp.json();
        const feat = Array.isArray(payload.features)
          ? payload.features.find((item) => item && item.key === 'auto_tag_background')
          : null;
        autoTagBackgroundEnabled = Boolean(feat ? feat.enabled : nextValue);
        showToast(
          autoTagBackgroundEnabled
            ? '已开启「无标签题目后台慢跑」：空闲时后台并行生成候选，手动点生成仍会插队到最前'
            : '已关闭后台自动补标签（已在进行的单题生成不受影响）',
          'success'
        );
      } catch (e) {
        showToast('切换失败：' + (e && e.message ? e.message : '未知错误'), 'error');
      } finally {
        autoTagBackgroundBusy = false;
        renderAutoTagBackgroundToggle();
      }
    }

    async function init() {
      syncFilterPanelUI();
      syncQuestionMetaCardUI();

      setupEventListeners();
      initInspectorResize();
      initSidebarResize();
      // 窄屏先把左栏收起来，别让中栏被挤成一条缝（宽度变了也跟着走）
      applyResponsiveLeftSidebar();
      window.addEventListener('resize', () => {
        clearTimeout(leftSidebarResizeTimer);
        leftSidebarResizeTimer = setTimeout(() => {
          applyResponsiveLeftSidebar();
          applyInspectorWidth(readStoredInspectorWidth(), { persist: false });
          applySidebarWidth(readStoredSidebarWidth(), { persist: false });
        }, 120);
      });
      document.addEventListener('visibilitychange', () => {
        if (!document.hidden) armDeepLinkPollingFromFocus();
      });
      window.addEventListener('focus', () => {
        armDeepLinkPollingFromFocus();
        if (typeof loadFoldersFromServer === 'function') void loadFoldersFromServer();
      });
      bindTagAutocomplete();
      updatePaperSectionCollapseUI();
      renderFolderTree();
      updateBasketBadges();
      updateFavoritesBadge();
      renderAutoTagBackgroundToggle();
      void loadEagleAppVersion();
      void loadAutoTagBackgroundState();
      await loadRealData();
      const urlParams = new URLSearchParams(window.location.search);
      const targetQid = urlParams.get('q');
      const rawReturnTo = urlParams.get('return_to') || '';
      const safeReturnTo = /^\/(?!\/)/.test(rawReturnTo) ? rawReturnTo : '';
      if (targetQid) {
        const located = locateQuestionById(targetQid);
        if (located && urlParams.get('edit_solution') === '1') {
          const cleanedUrl = new URL(window.location.href);
          cleanedUrl.searchParams.delete('edit_solution');
          cleanedUrl.searchParams.delete('return_to');
          window.history.replaceState(null, '', cleanedUrl.toString());
          requestAnimationFrame(() => openSolutionEditorForId(targetQid, { returnTo: safeReturnTo }));
        }
      }
      startDeepLinkPolling();
    }

    function updateFavoritesBadge() {
      const count = favoritesSet.size;
      const el = document.getElementById('sf_favorites_count');
      if (el) el.innerText = count;
    }

    /**
     * 统一生成扁平矢量爱心 SVG 图标
     * @param {boolean} isFilled 是否为已收藏（实心）状态
     * @param {string} cls Tailwind 尺寸与对齐类
     * @returns {string} SVG 字符串
     */
    function getHeartIconSvg(isFilled, cls = 'w-3.5 h-3.5') {
      if (isFilled) {
        return `<svg class="${cls} text-rose-500 inline-block shrink-0" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"/></svg>`;
      }
      return `<svg class="${cls} inline-block shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z"/></svg>`;
    }

    function renderInspectorFavoriteState(isFav) {
      const btn = document.getElementById('metaFavoriteBtn');
      const icon = document.getElementById('metaFavoriteIcon');
      const text = document.getElementById('metaFavoriteText');
      if (!btn) return;
      if (isFav) {
        btn.className = 'inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-md text-[11px] transition-all cursor-pointer font-medium bg-rose-50/90 text-rose-600 border border-rose-200/80 hover:bg-rose-100/80';
        if (icon) icon.innerHTML = getHeartIconSvg(true, 'w-3.5 h-3.5');
        if (text) text.innerText = '已收藏';
        btn.title = '已加入收藏（点击取消，快捷键: S）';
      } else {
        btn.className = 'inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-md text-[11px] transition-all cursor-pointer font-medium bg-white text-slate-500 border border-slate-200 hover:text-rose-600 hover:border-rose-200';
        if (icon) icon.innerHTML = getHeartIconSvg(false, 'w-3.5 h-3.5');
        if (text) text.innerText = '未收藏';
        btn.title = '点击加入收藏 (快捷键: S)';
      }
    }

    let oneNoteBusyQid = '';

    // 渲染右侧属性栏 OneNote 联动区域（支持横向同画布多刷与历史节点对象级回跳）
    function formatOneNoteAttemptShortTime(iso) {
      if (!iso) return '';
      const d = new Date(iso);
      if (Number.isNaN(d.getTime())) return String(iso).slice(5, 10);
      const m = String(d.getMonth() + 1).padStart(2, '0');
      const day = String(d.getDate()).padStart(2, '0');
      return `${m}-${day}`;
    }

    const oneNotePrewarmedIds = new Set();
    let oneNotePrewarmTimer = null;

    /**
     * 选中一道还没建 OneNote 页的题时，停留片刻后在后台把题面图提前渲染进缓存，
     * 这样点「记笔记」时能一次带图建页，不再先出文字、后补图片。
     */
    function scheduleOneNotePrewarm(qid) {
      const id = String(qid || '');
      if (!id || oneNotePrewarmedIds.has(id)) return;
      clearTimeout(oneNotePrewarmTimer);
      oneNotePrewarmTimer = setTimeout(() => {
        if (String(currentActiveQuestionId || '') !== id || oneNotePrewarmedIds.has(id)) return;
        oneNotePrewarmedIds.add(id);
        fetch(`${API_BASE}/api/library/${encodeURIComponent(id)}/onenote/prewarm`, {
          method: 'POST',
          headers: { 'X-QB-Request': '1' }
        }).catch(() => { oneNotePrewarmedIds.delete(id); });
      }, 800);
    }

    function renderInspectorOneNoteBox(q) {
      const box = document.getElementById('metaOneNoteBox');
      if (!box) return;
      if (!q) {
        box.innerHTML = '';
        box.classList.add('hidden');
        return;
      }
      box.classList.remove('hidden');
      const hasNote = hasQuestionOneNote(q);
      if (!hasNote) scheduleOneNotePrewarm(q.id);
      const noteTitle = (q.onenote && q.onenote.title) || '已关联笔记页';
      const attempts = (q.onenote && Array.isArray(q.onenote.attempts)) ? q.onenote.attempts : [];
      const busyHere = oneNoteBusyQid === String(q.id);
      const primaryLabel = busyHere
        ? (hasNote ? '正在打开…' : '正在创建…')
        : (hasNote ? '打开' : '记笔记');
      const primaryOnclick = hasNote
        ? `openOneNotePage('${escapeInlineJsArg(q.id)}')`
        : `startOneNoteAttempt('${escapeInlineJsArg(q.id)}')`;
      const btnClass = busyHere
        ? 'inline-flex items-center gap-1 px-2 py-0.5 rounded text-xs font-medium bg-purple-100 text-purple-700 border border-purple-200 cursor-wait whitespace-nowrap'
        : 'inline-flex items-center gap-1 px-2 py-0.5 rounded text-xs transition-all cursor-pointer font-medium bg-purple-50 text-purple-700 border border-purple-200 hover:bg-purple-100 whitespace-nowrap';
      box.innerHTML = `
        <div class="flex items-center justify-between gap-2 py-0.5">
          <span class="text-slate-400 shrink-0">OneNote:</span>
          <div class="flex items-center gap-1 flex-wrap justify-end">
            <button
              type="button"
              ${busyHere ? 'disabled' : `onclick="${primaryOnclick}"`}
              class="${btnClass}"
              title="${busyHere ? 'OneNote 正在处理，请稍候' : (hasNote ? '打开 OneNote 查看与书写：' + escapeHtml(noteTitle) : '在 OneNote 创建并打开本题笔记页')}"
            >
              ${busyHere ? '<span class="onenote-btn-spin" aria-hidden="true"></span>' : '<span>📝</span>'}
              <span>${primaryLabel}</span>
            </button>
            ${hasNote && !busyHere ? `
            <button
              type="button"
              onclick="startOneNoteAttempt('${escapeInlineJsArg(q.id)}')"
              class="px-2 py-0.5 rounded text-xs font-medium bg-emerald-50 text-emerald-700 border border-emerald-200 hover:bg-emerald-100 transition-colors cursor-pointer"
              title="在当前页右侧空白区追加本题配图并标注今天日期"
              aria-label="右侧追加今日重做"
            >+</button>
            <button
              type="button"
              onclick="unbindOneNotePage('${escapeInlineJsArg(q.id)}')"
              class="px-1.5 py-0.5 rounded text-slate-400 hover:text-rose-600 hover:bg-rose-50 border border-transparent hover:border-rose-200 text-xs transition-colors cursor-pointer"
              title="取消 OneNote 关联（不删除 OneNote 原页面）"
              aria-label="取消 OneNote 笔记关联"
            >✕</button>
            ` : ''}
          </div>
        </div>
      `;
    }

    function filterByFavorites() {
      // 快速进入/退出“我收藏的试题”筛选视图
      if (filterState.smartFilter === 'favorites' && folderTreeState.activeId === 'smart:favorites') {
        applyFolderNode('all');
        return;
      }
      folderTreeState.activeId = 'smart:favorites';
      filterState.smartFilter = 'favorites';
      filterState.folderType = 'smart';
      filterState.paperId = '';
      filterState.paperName = '';
      filterState.folderPaperIds = [];
      filterState.folderTagIds = [];
      filterState.folderSections = [];

      renderFolderTree();
      renderInlineActiveChips();
      applyFilters();
      updateFavoritesBadge();

      if (favoritesSet.size === 0) {
        showToast('暂无收藏试题，点击题目卡片上的爱心即可加入收藏', 'info');
      } else {
        showToast(`已筛选出 ${favoritesSet.size} 道我收藏的试题`, 'success');
      }
    }

    function toggleFavorite(qid) {
      const isNowFav = !favoritesSet.has(qid);
      if (isNowFav) {
        favoritesSet.add(qid);
        showToast('已加入我收藏的试题', 'success');
      } else {
        favoritesSet.delete(qid);
        showToast('已取消收藏', 'info');
      }
      try {
        localStorage.setItem('qb-favorites', JSON.stringify(Array.from(favoritesSet)));
      } catch (e) {}

      updateFavoritesBadge();
      renderFolderTree();

      // 更新大卡片收藏按钮 (矢量红心图标与高亮样式)
      const starBtn = document.getElementById(`star_btn_${qid}`);
      if (starBtn) {
        starBtn.innerHTML = getHeartIconSvg(isNowFav, 'w-3.5 h-3.5');
        starBtn.className = `ml-1 inline-flex items-center justify-center p-0.5 rounded transition-all cursor-pointer ${isNowFav ? 'text-rose-500 scale-105' : 'text-slate-300 hover:text-rose-500'}`;
        starBtn.title = isNowFav ? '已收藏此题（点击取消，快捷键: S）' : '收藏此题 (快捷键: S)';
      }

      // 更新紧凑行收藏按钮
      const compactBtn = document.getElementById(`compact_fav_btn_${qid}`);
      if (compactBtn) {
        compactBtn.innerHTML = getHeartIconSvg(isNowFav, 'w-3.5 h-3.5');
        compactBtn.className = `p-1 inline-flex items-center justify-center hover:bg-slate-100 rounded cursor-pointer shrink-0 transition-all ${isNowFav ? 'text-rose-500' : 'text-slate-400 hover:text-rose-500'}`;
        compactBtn.title = isNowFav ? '已收藏此题（点击取消）' : '收藏试题';
      }

      // 同步聚焦到当前题并刷新右侧属性卡片
      if (currentActiveQuestionId !== qid) {
        focusQuestion(qid);
      } else {
        renderInspectorFavoriteState(isNowFav);
      }
      renderQuickLookFavoriteState(isNowFav, qid);

      // 若当前在收藏筛选视图下，取消收藏时即刻动态刷新列表
      if (filterState.smartFilter === 'favorites') {
        applyFilters();
      }
    }

    
    /**
     * 将原始题干中的显示数学公式 ($$...$$, \\[...\\]) 规范化为单行行内公式 ($...$)
     * 防止在紧凑速览模式和试题篮列表中破坏单行排版或导致断句截断
     */
    function getCleanInlineStem(raw, fallback) {
      if (!raw) return (fallback || '题目内容');
      const s = String(raw)
        .replace(/\$\$([\s\S]*?)\$\$/g, '$$$1$$')
        .replace(/\\\[([\s\S]*?)\\\]/g, '$$$1$$')
        .replace(/\\\(([\s\S]*?)\\\)/g, '$$$1$$')
        .replace(/[\r\n]+/g, ' ')
        .trim();
      return escapeHtml(s);
    }

    /**
     * 单行速览用的题干占位：原图题没有文字题干，写「题目内容」等于骗人，
     * 直接说明这是原卷裁片题、共几段。
     */
    function inlineStemPreview(q) {
      if (q && q.isSourceImage) {
        const n = Array.isArray(q.questionImages) ? q.questionImages.length : 0;
        return n > 0 ? `原图题 · 原卷裁片 ${n} 段` : '原图题 · 原卷裁片';
      }
      return getCleanInlineStem(q ? q.rawStem : '');
    }

    /**
     * 将 /api/papers/:id 中未正式入库/待审题目的数据格式规范化为工作台统一试题对象
     * 支持《高中数学思想方法导引》等509道教材习题完美融入题库流与筛选器
     */
    function convertPaperQuestionToItem(pq, paper, idx) {
      const qNum = pq.number || (idx + 1);
      const rawStem = pq.stem || '';
      const rawOptions = (pq.options && typeof pq.options === 'object') ? pq.options : {};
      const rawFigures = Array.isArray(pq.figures) ? pq.figures : [];
      const rawAnswer = String(pq.answer || '').trim();
      const rawAnalysis = String(pq.analysis || '').trim();
      const qType = pq.question_type || 'free_response';

      const typeNames = {
        single_choice: '单选题',
        multiple_choice: '多选题',
        fill_blank: '填空题',
        true_false: '判断题',
        free_response: '解答题',
        unknown: '题型未定'
      };

      const optionFiguresMap = {};
      const stemFigures = [];
      rawFigures.forEach(f => {
        const slot = (f.slot || '').trim().toUpperCase();
        if (['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'].includes(slot)) {
          optionFiguresMap[slot] = f;
        } else {
          stemFigures.push(f);
        }
      });

      const qImages = Array.isArray(pq.question_images) ? pq.question_images : [];

      let formattedStem = formatEagleStemBlocksHtml(rawStem);

      // 若为纯图片裁片题，无文字识别则回退展现高分辨率原裁片
      if (!formattedStem.trim() && qImages.length > 0) {
        formattedStem = qImages.map((img, imgIdx) => {
          const imgUrl = (img.url && img.url.startsWith('/') && API_BASE) ? (API_BASE + img.url) : (img.url || '');
          if (!imgUrl) return '';
          const safeUrl = escapeHtml(imgUrl);
          return `
            <div class="my-2 eagle-q-figure">
              <img src="${safeUrl}" alt="原图题第 ${imgIdx + 1} 段" loading="lazy" class="max-w-full inline-block rounded-lg border border-slate-200 bg-white p-1.5 shadow-2xs" />
            </div>
          `;
        }).join('');
      } else if (stemFigures.length > 0) {
        formattedStem = renderEagleStemWithFiguresHtml(String(rawStem || ''), stemFigures, qNum, {
          docId: '', number: qNum, multi: figureMultiOf('', qNum),
        });
      }

      const optionsHtml = renderAdaptiveOptionsHtml(rawOptions, optionFiguresMap, qNum);
      if (optionsHtml) formattedStem += optionsHtml;

      const chapterName = (pq.group && pq.group.title) || (pq.section ? pq.section.split('·')[0].trim() : '思想方法');
      const sectionName = pq.section || chapterName;

      const tags = [
        { id: `tag_paper_${pq.id}`, name: paper.name || '高中数学思想方法导引', color: 'blue' },
        { id: `tag_ch_${pq.id}`, name: chapterName, color: 'purple' }
      ];
      if (pq.section && pq.section !== chapterName) {
        const secPart = pq.section.split('·')[1]?.trim() || pq.section;
        tags.push({ id: `tag_sec_${pq.id}`, name: secPart, color: 'emerald' });
      }

      const sourcePageIdx = (pq.regions && pq.regions[0] && Number.isInteger(pq.regions[0].page_idx))
        ? pq.regions[0].page_idx
        : 0;
      const sourcePage = sourcePageIdx + 1;

      // 默认未评分 (0 星)，仅读取用户手动打分记录
      const diffOverrides = (typeof getDifficultyOverrides === 'function') ? getDifficultyOverrides() : {};
      const savedStar = parseInt(diffOverrides[String(pq.id)], 10);
      const finalStars = (savedStar >= 1 && savedStar <= 5) ? savedStar : 0;

      return {
        id: String(pq.id),
        documentId: paper.id,
        questionNumber: qNum,
        questionType: typeNames[qType] || '解答题',
        questionTypeCode: qType,
        chapter: chapterName,
        section: sectionName,
        difficultyStars: finalStars,
        difficulty: finalStars > 0 ? '★'.repeat(finalStars) : '',
        content: formattedStem,
        rawStem: rawStem,
        rawOptions: rawOptions,
        rawFigures: rawFigures,
        rawAnswer: rawAnswer,
        rawAnalysis: rawAnalysis,
        hasAnswer: Boolean(rawAnswer),
        hasAnalysis: Boolean(rawAnalysis),
        source: paper.name || '高中数学思想方法导引',
        sourcePage: sourcePage,
        sourcePageIdx: sourcePageIdx,
        regions: Array.isArray(pq.regions) ? pq.regions : [],
        figures: Array.isArray(pq.figures) ? pq.figures : rawFigures,
        score: qType === 'single_choice' ? 5 : (qType === 'fill_blank' ? 5 : 12),
        tags: tags,
        aiAnswer: null,
        savedSolution: null,
        aiSuggestedTags: []
      };
    }

    const LIBRARY_TYPE_NAMES = {
      single_choice: '单选题',
      multiple_choice: '多选题',
      fill_blank: '填空题',
      true_false: '判断题',
      free_response: '解答题',
      unknown: '题型未定'
    };

    // 卡上那两句话统一由 QBQuestionLocator 说出来（全库只留一套说法）。
    //
    // 以前这里直接拼一句「第 N 题」。但同一本教材里题号从小节
    // 重新开始 —— 810 道题里 128 道都叫「第 1 题」，老师根本认不出是哪道题。
    // 页码是唯一的硬锚点：章节名（「练习」「思考」）全书几十处，题号也重号，
    // 只有「书上第几页」认得出来。所以卡头说「这是第几题」，旁边小字说
    // 「书上第几页、哪一节」。
    function questionIdentity(q) {
      const locator = typeof window !== 'undefined' ? window.QBQuestionLocator : null;
      if (locator && typeof locator.identityOf === 'function') {
        const text = String(locator.identityOf(q) || '').trim();
        if (text) return text;
      }
      // 模块没加载时的兜底：宁可退回裸题号，也不能白屏。
      const number = q && q.number;
      return (number !== undefined && number !== null && number !== '') ? `第 ${number} 题` : '栏目题';
    }

    function questionPosition(q) {
      const locator = typeof window !== 'undefined' ? window.QBQuestionLocator : null;
      if (locator && typeof locator.positionOf === 'function') {
        return String(locator.positionOf(q) || '').trim();
      }
      return '';
    }

    function extractQuestionYear(item, content, originSource) {
      const candidates = [
        originSource,
        content && content.origin,
        item && item.origin,
        item && item.source_filename,
        content && content.source_filename,
        content && content.section
      ];
      for (const raw of candidates) {
        const text = String(raw || '');
        if (!text) continue;
        const m = text.match(/(?:^|[^0-9])(199\d|20[0-3]\d)(?:[^0-9]|$)/);
        if (m) {
          const parsed = Number(m[1]);
          if (Number.isInteger(parsed) && parsed >= 1990 && parsed <= 2039) return parsed;
        }
      }
      return 0;
    }

    function convertLibraryListItem(item, idx) {
      const c = item.content || {};
      const qNum = item.number || (idx + 1);
      const rawStem = c.stem || c.question || '';
      const rawOptions = (c.options && typeof c.options === 'object') ? c.options : {};
      const rawFigures = Array.isArray(c.figures) ? c.figures : [];
      // 原图题（body_mode='source_image'）没有文字题干，正文全靠原卷裁片。
      // 少了这一段，题目在卡片里就是一片空白 —— 题干空、figures 也空。
      const rawQuestionImages = Array.isArray(c.question_images) ? c.question_images : [];
      const isSourceImage = c.body_mode === 'source_image' || (rawQuestionImages.length > 0 && !String(rawStem || '').trim());
      const rawAnswer = String(c.answer || '').trim();
      const rawAnalysis = String(c.analysis || '').trim();
      const aiAnswerObj = item.ai_answer || (item.extras && item.extras.ai_answer) || null;
      const savedSolutionObj = item.solution || null;
      const savedAnswer = String((savedSolutionObj && savedSolutionObj.answer) || '').trim();
      const savedAnalysis = String((savedSolutionObj && savedSolutionObj.analysis) || '').trim();
      const savedHasFigs = Boolean(savedSolutionObj && Array.isArray(savedSolutionObj.figures) && savedSolutionObj.figures.length);
      const optionFiguresMap = {};
      const stemFigures = [];
      rawFigures.forEach(f => {
        const slot = (f.slot || '').trim().toUpperCase();
        if (['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'].includes(slot)) optionFiguresMap[slot] = f;
        else stemFigures.push(f);
      });
      let formattedStem = formatEagleStemBlocksHtml(rawStem);
      if (stemFigures.length > 0) {
        formattedStem = renderEagleStemWithFiguresHtml(String(rawStem || ''), stemFigures, qNum, {
          docId: item.document_id || '', number: qNum, multi: figureMultiOf(item.document_id || '', qNum),
        });
      }
      // 原图题的正文：把原卷裁片逐段贴出来。裁片本身就是题目，缺了它卡片就是空的。
      if (rawQuestionImages.length > 0) {
        formattedStem += rawQuestionImages.map((img, idx) => {
          const imgUrl = (img.url && img.url.startsWith('/') && API_BASE) ? (API_BASE + img.url) : (img.url || '');
          if (!imgUrl) return '';
          const pageHint = Number.isInteger(img.page_idx) ? ` · 原卷第 ${img.page_idx + 1} 页` : '';
          const safeUrl = escapeHtml(imgUrl);
          return `<div class="my-2 eagle-q-figure"><img src="${safeUrl}" alt="原图题第 ${idx + 1} 段${escapeHtml(pageHint)}" loading="lazy" class="max-w-full inline-block rounded-lg border border-slate-200 bg-white p-1.5 shadow-2xs" /></div>`;
        }).join('');
      }
      const optionsHtml = renderAdaptiveOptionsHtml(rawOptions, optionFiguresMap, qNum);
      if (optionsHtml) formattedStem += optionsHtml;
      const diffOverrides = (typeof getDifficultyOverrides === 'function') ? getDifficultyOverrides() : {};
      const qidKey = String(item.id || `q_${idx}`);
      const savedStar = parseInt(diffOverrides[qidKey], 10);
      const stars = (savedStar >= 1 && savedStar <= 5) ? savedStar : 0;
      const realAssignments = Array.isArray(item.tag_assignments) ? item.tag_assignments : [];
      const parsedTags = realAssignments
        .filter(a => a && a.tag && a.tag.id)
        .map(a => ({
          id: a.tag.id,
          name: a.tag.name,
          kind: a.tag.kind,
          color: a.tag.color || '',
          source: a.source || '',
          needsReview: !!a.needs_review,
          createdAt: a.created_at || '',
          updatedAt: a.updated_at || '',
          useCount: 0,
          isPinned: false
        }));
      const tagSuggestion = item.tag_suggestion || null;
      const tagRevision = (typeof item.tag_revision === 'number') ? item.tag_revision : 0;
      const rawIdStr = String(item.id || `q_${idx}`);
      const shortId = item.short_id || `Q-${rawIdStr.replace(/-/g, '').slice(0, 8).toLowerCase()}`;
      const originSource = item.origin || c.origin || c.source_filename || item.source_filename || '真题资料';
      const sourcePageIdx = (Array.isArray(c.sources) && c.sources[0] && Number.isInteger(c.sources[0].page_idx))
        ? c.sources[0].page_idx
        : (item.page ? (item.page - 1) : 0);
      const usageSummary = (item.usage_summary && typeof item.usage_summary === 'object') ? item.usage_summary : null;
      const usageCount = usageSummary ? (Number(usageSummary.count) || 0) : 0;
      const lastUsedAt = usageSummary ? String(usageSummary.last_used_at || '') : '';
      const lastUsedTitle = usageSummary ? String(usageSummary.last_title || '') : '';
      const recentUsageBatches = (usageSummary && Array.isArray(usageSummary.recent_batches)) ? usageSummary.recent_batches : [];
      return {
        id: rawIdStr,
        shortId,
        locator: item.locator || null,
        questionNumber: qNum,
        isSourceImage,
        questionImages: rawQuestionImages,
        // 原卷题号与页码要单独留着：questionNumber 会在没有印刷题号时退回列表
        // 序号，那不是题号。定位模块（QBQuestionLocator）认的是这两个字段。
        number: (item.number !== undefined && item.number !== null) ? item.number : null,
        page: (item.page && item.page > 0) ? item.page : 0,
        chapter: c.section || '综合题库',
        section: (c && c.section) || '',
        questionType: LIBRARY_TYPE_NAMES[item.question_type] || '题型未定',
        questionTypeCode: item.question_type || 'unknown',
        documentId: item.document_id || '',
        sourcePage: sourcePageIdx + 1,
        sourcePageIdx,
        paperPage: (item.page && item.page > 0) ? item.page : 0,
        source: originSource,
        year: (typeof extractQuestionYear === 'function') ? extractQuestionYear(item, c, originSource) : 0,
        score: item.score || ((item.question_type === 'free_response') ? 12 : 5),
        rawStem,
        rawOptions,
        rawFigures,
        rawAnswer,
        rawAnalysis,
        aiAnswer: aiAnswerObj,
        savedSolution: savedSolutionObj,
        content: formattedStem,
        regions: Array.isArray(c.sources) ? c.sources : (Array.isArray(item.regions) ? item.regions : []),
        figures: rawFigures,
        hasAnswer: Boolean(rawAnswer || savedAnswer || savedAnalysis || savedHasFigs || (aiAnswerObj && aiAnswerObj.answer)),
        hasAnalysis: Boolean(rawAnalysis || savedAnalysis || savedHasFigs || (aiAnswerObj && aiAnswerObj.analysis)),
        difficulty: stars > 0 ? '★'.repeat(stars) : '',
        difficultyStars: stars,
        tags: parsedTags,
        tagSuggestion,
        tagRevision,
        publicationId: String(item.id || ''),
        evidenceSources: Array.isArray(item.evidence_sources) ? item.evidence_sources : [],
        variantGroupId: item.variant_group_id || null,
        variantPeers: Array.isArray(item.variant_peers) ? item.variant_peers : [],
        aiSuggestedTags: buildPendingTagSuggestions(tagSuggestion, parsedTags),
        onenote: item.onenote || (item.extras && item.extras.onenote) || null,
        sharedOneNoteIds: item.shared_onenote_solution_ids || [],
        publishedAt: item.published_at || item.publishedAt || '',
        usageSummary,
        usageCount,
        lastUsedAt,
        lastUsedTitle,
        recentUsageBatches
      };
    }

    const _documentLoadInFlight = new Map();

    /**
     * 按资料补拉已入库题（分页 /api/library?document=），禁止走 paper_detail 整卷裁片。
     */
    async function ensureDocumentQuestionsLoaded(paperId, targetPaper, wantTotal) {
      const key = String(paperId || '');
      if (!key) return;
      if (_documentLoadInFlight.has(key)) return _documentLoadInFlight.get(key);
      const sentinel = document.getElementById('chunkSentinel');
      const label = (targetPaper && (targetPaper.name || targetPaper.filename)) || '资料';
      const job = (async () => {
        if (sentinel) sentinel.innerText = `正在载入《${label}》的已入库试题...`;
        const pageSize = 500;
        let offset = 0;
        let total = Math.max(0, Number(wantTotal) || 0);
        const incoming = [];
        const seen = new Set(questionsData.map(q => String(q.id)));
        let loadError = '';
        while (offset < total || (total === 0 && offset === 0)) {
          const res = await fetch(
            `${API_BASE}/api/library?document=${encodeURIComponent(key)}&bulk=1&limit=${pageSize}&offset=${offset}&sort=source&slim=1`,
            { headers: { 'X-QB-Request': '1', 'Referer': window.location.href } }
          );
          // 失败不是「到头了」。以前这里直接 break：翻页中途 500 会静默停下，
          // 底下却还写「已入库 N 题已在列表中」，等于替失败作了假证。
          if (!res.ok) { loadError = `读取失败（HTTP ${res.status}）`; break; }
          const data = await res.json();
          if (typeof data.total === 'number') total = data.total;
          const items = Array.isArray(data.items) ? data.items : [];
          items.forEach((item, idx) => {
            const id = String(item.id || '');
            if (!id || seen.has(id)) return;
            seen.add(id);
            if (item.draft_id) loadedSourceQuestionIds.add(String(item.draft_id));
            incoming.push(convertLibraryListItem(item, offset + idx));
          });
          offset += items.length;
          if (!items.length) break;
          if (offset >= total) break;
        }
        if (incoming.length) {
          questionsData.push(...incoming);
          updateSmartFolderCounts();
          renderFolderTree();
          if (String(filterState.paperId) === key || (filterState.folderPaperIds || []).map(String).includes(key)) {
            applyFilters();
            if (pendingLocateQuestionId) revealLocatedQuestion(pendingLocateQuestionId);
          }
          renderRightInspector();
        } else if (sentinel && !loadError) {
          sentinel.innerText = total
            ? `— 《${label}》已入库 ${total} 题已在列表中 —`
            : `— 《${label}》还没有已入库试题；未入库的题请去「录入题目」—`;
        }
        if (loadError) {
          // 说清楚「没载入完」和「只到了一半」，别让半截数据冒充全量。
          const got = incoming.length;
          const tail = `《${label}》没有载入完：${loadError}。列表里只有已取到的 ${got} 道题（共 ${total} 道）；再点一次这份资料可重试。`;
          if (sentinel) sentinel.innerText = `— ${tail} —`;
          showToast(tail, 'error');
        }
      })().catch(err => {
        console.warn('Failed to load published questions for document:', err);
        const tail = `《${label}》没有载入完：${(err && err.message) || '读取失败'}。再点一次这份资料可重试。`;
        if (sentinel) sentinel.innerText = `— ${tail} —`;
        showToast(tail, 'error');
      });
      _documentLoadInFlight.set(key, job);
      try { await job; } finally { _documentLoadInFlight.delete(key); }
    }

    async function loadRealData() {
      const sentinel = document.getElementById('chunkSentinel');
      if (sentinel) sentinel.innerText = '正在载入题库数据与入库项目...';

      try {
        const [papersRes, tagsRes, libFirstRes] = await Promise.all([
          // 题库要看全部来源卷：录入页「归档」只是藏进录入列表，不等于从题库撤题。
          // slim=1：侧栏只要 id/名称/总题数/已入库数，别把每份资料的结构、页表和
          // 逐卡判定算一遍传过来（509 题的教材一份就够首屏卡半秒）。
          fetch(`${API_BASE}/api/papers?archived=1&slim=1`, {
            headers: { 'X-QB-Request': '1', 'Referer': window.location.href }
          }),
          fetch(`${API_BASE}/api/library/tags`, {
            headers: { 'X-QB-Request': '1', 'Referer': window.location.href }
          }),
          // 首屏只取一批（LIBRARY_FIRST_BATCH 道），先把卡片画出来；
          // 剩下的题目在后台补拉，用户不用等整库到齐。
          // 以前是把 810 道题一次拉完才画第一张卡片：光这一条接口两百多毫秒，
          // 首批 + 后台补之后，首屏这条只要六十毫秒。
          // sort=display：按「题号 + 入库时间」排 —— 跟列表真正显示的顺序一致，
          // 批次边界才对得上，补进来的题排在屏幕上这批后面，不会把卡片挤下去。
          // slim=1：列表只用得上题干、选项、配图、页码和标签名。配图核验快照
          // （真库 810 道题合计 37 万字节）和标签上的 AI 理由列表一个字节都不读，
          // 展开一道题时按 publication_id 另拉详情补齐。
          fetch(`${API_BASE}/api/library?bulk=1&limit=${LIBRARY_FIRST_BATCH}&offset=0&slim=1&sort=display`, {
            headers: { 'X-QB-Request': '1', 'Referer': window.location.href }
          })
        ]);
        await loadFoldersFromServer({ rerender: false });
        void loadPersonalTagGroups();

        // 1. 处理入库项目 (Papers)
        if (papersRes.ok) {
          const papersJson = await papersRes.json();
          if (papersJson && Array.isArray(papersJson.papers)) {
            papersData = papersJson.papers.map(p => {
              const displayName = p.name || p.task_name || p.filename || '未命名项目';
              return {
                id: p.id,
                name: displayName,
                filename: p.filename,
                total: (p.counts && p.counts.total) || p.total || 0,
                // published = 已入库（终审发布）题数：题库只显这部分，未入库仍在核验中
                published: (p.counts && p.counts.published) || 0,
                // material_type: exam（试卷/照片）| book（教材教辅）—— 教材版本树靠它分流
                materialType: p.material_type || 'exam',
                // 录入归档只影响录入列表；题库文件夹仍要能点开已入库题
                entryArchived: Boolean(p.archived),
                createdAt: new Date(p.created_at || Date.now()),
                createdStr: (p.created_at || '').slice(0, 10),
                counts: p.counts || {}
              };
            });
            sortAndRenderPapers(currentPaperSort);
          }
        }

        // 2. 处理标签系统 (306 真实考点/方法标签)
        if (tagsRes.ok) {
          const tagsData = await tagsRes.json();
          if (tagsData && Array.isArray(tagsData.tags) && tagsData.tags.length > 0) {
            const kindMap = {
              knowledge: tagGroupsData[0],
              method: tagGroupsData[1],
              source: tagGroupsData[2],
              legacy: tagGroupsData[2],
              custom: tagGroupsData[2]
            };
            tagGroupsData.forEach(g => g.tags = []);
            _filterTagNameCache = null;
            tagCatalogueRevision = tagsData.revision || 0;
            tagCatalogue = (tagsData.tags || []).map(t => ({
              id: t.id,
              name: t.name,
              kind: t.kind,
              description: t.description || '',
              color: t.color || '',
              aliases: t.aliases || [],
              levels: t.levels || [],
              active: t.active !== false,
              favorite: Boolean(t.favorite),
              parent_ids: t.parent_ids || [],
              child_ids: t.child_ids || [],
              count: t.count || 0,
              direct_count: t.direct_count || 0,
              subtree_count: t.subtree_count || 0,
              // 1.26.53：拼音搜索靠这三个字段。以前前端只读 tag.pinyin，
              // 后端从来没写过 → 拼音匹配永远命中不了。
              pinyin: t.pinyin || '',
              initials: t.initials || '',
              search_keys: t.search_keys || [],
              isPinned: Boolean(t.favorite)
            }));
            tagCatalogue.forEach(t => {
              const group = kindMap[t.kind] || tagGroupsData[0];
              group.tags.push({
                id: t.id,
                name: t.name,
                color: group.color,
                useCount: t.count || 0,
                isPinned: Boolean(t.favorite)
              });
            });
            renderTagFilterDropdownList();
          }
        } else {
          // 标签目录没读到 ≠ 没有标签。静默跳过的话，标签筛选和文件夹树空着，
          // 看着就像「这库本来就没标签」。
          tagCatalogueReadError = `读取失败（HTTP ${tagsRes.status}）`;
          showToast('标签目录没读到（HTTP ' + tagsRes.status + '）：标签筛选和文件夹树暂时是空的，不是真的没有标签。刷新页面再试。', 'error');
        }

        // 3. 处理试题数据：首批先画，剩下的后台补
        if (libFirstRes.ok) {
          const firstData = await libFirstRes.json();
          const firstRawItems = [...(firstData.items || [])];
          const totalCount = firstData.total || firstRawItems.length;
          libraryTotalCount = totalCount;
          // 「后台还在补」这个状态必须在画卡片之前就摆上。
          // 摆晚了的话，首屏第一帧的命中数会报 150（就这一批的条数），
          // 补完之后再跳成 810 —— 数字在老师眼皮底下闪一下，看着像出 bug。
          libraryBackgroundPending = totalCount > firstRawItems.length;

          const realItems = firstRawItems.map((item, idx) => convertLibraryListItem(item, idx));

          // 记录已终审入库题的源题 id（用于补拉时去重）
          firstRawItems.forEach(it => {
            if (it.draft_id) loadedSourceQuestionIds.add(String(it.draft_id));
          });

          // B2：题库只显示「已入库」（终审发布）的题。
          // 未入库的 559 题（导引 509 / IMG 28 / 微信卷 22）仍在核验中，
          // 由「录入题目」页承载，绝不混进题库工作台 —— 用户原话：
          // 「入库 = 已经成为题库的一部分，没入库还在核验中」。


          questionsData.push(...realItems);
          currentActiveQuestionId = questionsData[0]?.id || null;

          // 把后台跑完的答案任务结果（job.result）回填成 AI 初稿，
          // 这样刷新页面也能看到「⚡ AI 解析」草稿，而不是一片空白。
          await backfillAiAnswersFromJobs(realItems);

          updateSmartFolderCounts();
          updateFavoritesBadge();
          // 首屏只要徽标上的数字，别把 331 KB 的回收站明细拖回来。
          await refreshLibraryTrashSummary();
          // 录入归档 ≠ 题库下架：已入库题必须继续留在题库，不能按 archived 试卷剔掉。
          libraryFilterSignature = JSON.stringify(filterState);
          applyFilters();
          renderInlineActiveChips();
          syncFilterDropdownStates();
          renderRightInspector();
          renderFolderTree();

          // 剩下的题目后台补拉。首屏不等它 —— 用户已经能看题、能筛选了。
          if (totalCount > firstRawItems.length) {
            loadRemainingLibraryItems(libraryLoadGeneration, totalCount, firstRawItems.length);
          }
          void pollCommunityUploadTasks(true);
        }
      } catch (e) {
        console.warn('Real data loading fallback:', e);
        if (sentinel) sentinel.innerText = '加载遇到网络波动，已切换为本地安全视图。';
      }
    }

    /**
     * 把后台跑完的答案任务结果（job.result）回填成 AI 初稿，
     * 这样刷新页面也能看到「⚡ AI 解析」草稿，而不是一片空白。
     * @param {Array} questions 要回填的题目（首批或后台补进来的那批）
     */
    async function backfillAiAnswersFromJobs(questions) {
      if (!Array.isArray(questions) || !questions.length) return;
      try {
        // 后端一次最多收 500 个 ids（views.py:3945），题库 810 题一次塞满
        // 直接 400，整条「AI 初稿回填」就静废了 —— 必须分批发。
        // 还要先滤掉非法 id：后端拿 uuid.UUID() 解析，一个坏 id 能让整批 400。
        const uuidIds = questions
          .map(x => x.id)
          .filter(id => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id));
        const JOBS_BATCH = 500;
        const allJobs = [];
        for (let i = 0; i < uuidIds.length; i += JOBS_BATCH) {
          const chunk = uuidIds.slice(i, i + JOBS_BATCH);
          const jobRes = await fetch(`${API_BASE}/api/library/jobs?ids=${chunk.join(',')}&solution_scope=true`, {
            headers: { 'X-QB-Request': '1', 'Referer': window.location.href },
            cache: 'no-store'
          });
          if (!jobRes.ok) continue;
          const jobBody = await jobRes.json();
          (jobBody.jobs || []).forEach(j => allJobs.push(j));
        }
        const byPub = new Map();
        allJobs.forEach(j => {
          if (!j || !j.publication_id) return;
          const list = byPub.get(j.publication_id) || [];
          list.push(j);
          byPub.set(j.publication_id, list);
        });
        questions.forEach(q => {
          const list = byPub.get(q.id);
          if (list && list.length) applyAnswerJobResult(q, list);
        });
      } catch (e) { /* 拿不到就算了，不影响主流程 */ }
    }

    function upsertLibraryItemsById(realItems) {
      if (!Array.isArray(realItems) || !realItems.length) return [];
      const existing = new Set(questionsData.map(q => String(q.id)));
      const inserted = [];
      realItems.forEach(item => {
        const key = String(item.id);
        if (existing.has(key)) return;
        existing.add(key);
        questionsData.push(item);
        inserted.push(item);
      });
      return inserted;
    }

    function resetServerLibrarySearchState() {
      if (serverSearchDebounceTimer) {
        clearTimeout(serverSearchDebounceTimer);
        serverSearchDebounceTimer = null;
      }
      serverSearchToken += 1;
      serverSearchActive = false;
      serverSearchTotal = 0;
      serverSearchNextOffset = null;
      serverSearchItems = [];
      serverSearchEngine = '';
      serverSearchLoading = false;
    }

    function buildServerLibraryFilterParams(keyword) {
      const p = new URLSearchParams();
      const q = String(keyword || filterState.keyword || '').trim();
      if (q) p.set('q', q);
      if (filterState.paperId) p.set('document', String(filterState.paperId));
      if (Array.isArray(filterState.questionTypes) && filterState.questionTypes.length) {
        p.set('type', filterState.questionTypes.join(','));
      }
      if (filterState.hasAnswer) p.set('answer', 'yes');
      if (filterState.hasAnalysis) p.set('has_analysis', 'yes');
      if (filterState.bodyMode === 'source_image' || filterState.bodyMode === 'text') {
        p.set('body_mode', filterState.bodyMode);
      }
      if (filterState.excludeUsedMode) {
        if (filterState.excludeUsedMode.startsWith('batch:')) {
          p.set('exclude_used_batch', filterState.excludeUsedMode.slice(6));
        } else {
          p.set('exclude_used_days', filterState.excludeUsedMode);
        }
      }
      if (Array.isArray(filterState.selectedTagIds) && filterState.selectedTagIds.length) {
        p.set(filterState.tagLogic === 'or' ? 'tag_any' : 'tag_all', filterState.selectedTagIds.join(','));
      }
      if (Array.isArray(filterState.excludedTagIds) && filterState.excludedTagIds.length) {
        p.set('tag_not', filterState.excludedTagIds.join(','));
      }
      if (filterState.tagAgePreset) {
        p.set('tag_age', filterState.tagAgePreset);
      }
      return p;
    }

    async function runServerLibrarySearch(keyword, { append = false } = {}) {
      const q = String(keyword || '').trim();
      if (!q) {
        resetServerLibrarySearchState();
        applyFilters();
        return;
      }
      if (append && (serverSearchLoading || serverSearchNextOffset === null)) return;
      const token = append ? serverSearchToken : ++serverSearchToken;
      const offset = append ? (serverSearchNextOffset || 0) : 0;
      serverSearchLoading = true;
      try {
        const extra = buildServerLibraryFilterParams(q).toString();
        const url = `${API_BASE}/api/library?bulk=1&limit=200&offset=${offset}&slim=1&sort=display${extra ? '&' + extra : ''}`;
        const res = await fetch(url, {
          headers: { 'X-QB-Request': '1', 'Referer': window.location.href }
        });
        if (!res.ok) return;
        const data = await res.json();
        if (token !== serverSearchToken || filterState.keyword.trim() !== q) return;
        const rawItems = Array.isArray(data.items) ? data.items : [];
        const converted = rawItems.map((item, idx) => convertLibraryListItem(item, offset + idx));
        rawItems.forEach(it => {
          if (it.draft_id) loadedSourceQuestionIds.add(String(it.draft_id));
        });
        upsertLibraryItemsById(converted);
        if (append) {
          const seen = new Set(serverSearchItems.map(x => String(x.id)));
          converted.forEach(item => {
            if (!seen.has(String(item.id))) {
              seen.add(String(item.id));
              serverSearchItems.push(item);
            }
          });
        } else {
          serverSearchItems = converted;
        }
        serverSearchActive = true;
        serverSearchTotal = Number(data.total) || serverSearchItems.length;
        serverSearchNextOffset = data.has_more ? data.next_offset : null;
        serverSearchEngine = data.search_engine || '';
        void backfillAiAnswersFromJobs(converted);

        filteredQuestions = computeFilteredQuestions();
        const countEl = document.getElementById('matchedQuestionCount');
        if (countEl) countEl.innerText = String(Math.max(filteredQuestions.length, serverSearchTotal));
        renderedQuestionCount = filteredQuestions.length;
        if (typeof eagleVirtualList !== 'undefined') {
          eagleVirtualList.setItems(filteredQuestions, currentViewMode, {
            resetScroll: !append,
            forceRemount: !append
          });
        }
        updateChunkSentinelStatus();
        updateBatchActionBar();
      } catch (err) {
        console.warn('Server FTS search fallback:', err);
      } finally {
        serverSearchLoading = false;
      }
    }

    async function loadMoreServerSearchResults() {
      if (!serverSearchActive || serverSearchNextOffset === null || !filterState.keyword.trim()) return;
      await runServerLibrarySearch(filterState.keyword, { append: true });
    }

    async function loadNextOnDemandBatch() {
      if (!libraryOnDemandMode || libraryOnDemandLoading || libraryBackgroundOffset >= libraryTotalCount) return false;
      libraryOnDemandLoading = true;
      const gen = libraryLoadGeneration;
      const sentinel = document.getElementById('chunkSentinel');
      if (sentinel) {
        sentinel.innerText = `正在按需加载第 ${libraryBackgroundOffset + 1} ~ ${Math.min(libraryTotalCount, libraryBackgroundOffset + 1000)} 题…`;
      }
      try {
        const res = await fetch(`${API_BASE}/api/library?bulk=1&limit=1000&offset=${libraryBackgroundOffset}&slim=1&sort=display`, {
          headers: { 'X-QB-Request': '1', 'Referer': window.location.href }
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const page = await res.json();
        if (!page || !Array.isArray(page.items) || !page.items.length) {
          libraryOnDemandMode = false;
          refreshLibraryAfterBackgroundLoad();
          return false;
        }
        const realItems = page.items.map((item, idx) => convertLibraryListItem(item, libraryBackgroundOffset + idx));
        page.items.forEach(it => {
          if (it.draft_id) loadedSourceQuestionIds.add(String(it.draft_id));
        });
        await backfillAiAnswersFromJobs(realItems);
        if (gen !== libraryLoadGeneration) return false;
        upsertLibraryItemsById(realItems);
        libraryBackgroundOffset += page.items.length;
        libraryOnDemandMode = libraryBackgroundOffset < libraryTotalCount;
        libraryLoadIncomplete = null;
        refreshLibraryAfterBackgroundLoad();
        return true;
      } catch (e) {
        console.warn('On-demand batch load failed:', e);
        if (gen === libraryLoadGeneration) {
          showLibraryLoadIncompleteNotice(libraryBackgroundOffset, libraryTotalCount);
        }
        return false;
      } finally {
        libraryOnDemandLoading = false;
      }
    }

    async function selectAllMatchingFromServer() {
      try {
        const extra = buildServerLibraryFilterParams(filterState.keyword).toString();
        const url = `${API_BASE}/api/library?ids_only=1${extra ? '&' + extra : ''}`;
        const res = await fetch(url, {
          headers: { 'X-QB-Request': '1', 'Referer': window.location.href }
        });
        if (!res.ok) return;
        const data = await res.json();
        if (!data || !Array.isArray(data.ids)) return;
        const cb = document.getElementById('selectAllCheckbox');
        if (cb && !cb.checked) return;
        data.ids.forEach(id => selectedQuestionIds.add(String(id)));
        updateBatchActionBar();
        renderRightInspector();
      } catch (err) {
        console.warn('Select all server ids failed:', err);
      }
    }

    /**
     * 后台补拉剩下的题目。首屏不等它。
     * 补进来的题按「题号 + 入库时间」排在已画出来那批后面，屏幕上的卡片
     * 不用重画，只要把命中数和滚动提示更新到整库口径就行。
     */
    async function loadRemainingLibraryItems(generation, totalCount, offset) {
      libraryBackgroundOffset = offset;   // 断点续拉要知道从哪开始
      const eagerTarget = totalCount > LIBRARY_EAGER_PRELOAD_CAP
        ? Math.min(totalCount, LIBRARY_EAGER_PRELOAD_CAP)
        : totalCount;
      try {
        while (offset < eagerTarget) {
          const res = await fetch(`${API_BASE}/api/library?bulk=1&limit=1000&offset=${offset}&slim=1&sort=display`, {
            headers: { 'X-QB-Request': '1', 'Referer': window.location.href }
          });
          // 非 2xx 必须当失败处理：直接 break 会走正常收尾，界面上写
          // 「已呈现全部 N 道试题」，等于拿一句假话盖住一次失败。
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          const page = await res.json();
          if (!page || !Array.isArray(page.items) || !page.items.length) {
            throw new Error('返回的试题列表为空');
          }
          const realItems = page.items.map((item, idx) => convertLibraryListItem(item, offset + idx));
          page.items.forEach(it => {
            if (it.draft_id) loadedSourceQuestionIds.add(String(it.draft_id));
          });
          // 先回填 AI 初稿再入库：卡片滚到这一批时，AI 解析已经在手上。
          await backfillAiAnswersFromJobs(realItems);
          if (generation !== libraryLoadGeneration) return;  // 整库已经重载，这批作废
          upsertLibraryItemsById(realItems);
          offset += page.items.length;
          libraryBackgroundOffset = offset;
          await new Promise(resolve => setTimeout(resolve, 0));
        }
        if (generation !== libraryLoadGeneration) return;
        libraryBackgroundPending = false;
        libraryOnDemandMode = offset < totalCount;
        libraryLoadIncomplete = null;
        refreshLibraryAfterBackgroundLoad();
      } catch (e) {
        console.warn('Library background load failed:', e);
        if (generation === libraryLoadGeneration) {
          libraryBackgroundPending = false;
          libraryOnDemandMode = false;
          refreshLibraryAfterBackgroundLoad();
          showLibraryLoadIncompleteNotice(offset, totalCount);
        }
      }
    }

    /**
     * 后台补拉中断的可见提示：说清"库里一共多少、实际载入了多少"，并给重试入口。
     * 没有这个提示，界面上只剩一句「已呈现全部 N 道试题」，用户会把断档
     * 当成"题库本来就这么大"或者"数据丢了"。
     */
    function showLibraryLoadIncompleteNotice(loaded, total) {
      const safeLoaded = Math.max(0, Math.min(loaded, total));
      libraryLoadIncomplete = { loaded: safeLoaded, total };
      const missing = Math.max(0, total - safeLoaded);
      showToast(`题库加载中断：只载入了 ${safeLoaded} / ${total} 道试题，还有 ${missing} 道没载入`, 'error');
      renderLibraryLoadIncompleteNotice();
    }

    /** 把「加载中断 + 重试按钮」写进列表底部的提示条。 */
    function renderLibraryLoadIncompleteNotice() {
      if (!libraryLoadIncomplete) return;
      const { loaded, total } = libraryLoadIncomplete;
      const missing = Math.max(0, total - loaded);
      const sentinel = document.getElementById('chunkSentinel');
      if (!sentinel) return;
      sentinel.innerHTML = `
        <div class="py-2.5 px-3 rounded-md bg-amber-50 border border-amber-200 text-amber-900 text-left">
          <div class="text-xs font-medium">题库没有加载完：已载入 ${loaded} / ${total} 道，还有 ${missing} 道没载入</div>
          <button type="button" onclick="retryRemainingLibraryLoad()" class="mt-1 text-xs text-amber-800 underline hover:no-underline font-medium cursor-pointer">重新加载剩余试题</button>
        </div>`;
    }

    /** 从中断的地方接着拉剩下的试题。 */
    async function retryRemainingLibraryLoad() {
      if (libraryBackgroundPending) return;
      const gen = libraryLoadGeneration;
      libraryBackgroundPending = true;
      libraryLoadIncomplete = null;
      const sentinel = document.getElementById('chunkSentinel');
      if (sentinel) sentinel.innerText = `题库载入中… (${renderedQuestionCount} / ${libraryEffectiveTotal()})`;
      await loadRemainingLibraryItems(gen, libraryTotalCount, libraryBackgroundOffset);
    }

    function updateChunkSentinelStatus() {
      const sentinel = document.getElementById('chunkSentinel');
      if (!sentinel) return;
      if (libraryLoadIncomplete) {
        renderLibraryLoadIncompleteNotice();
        return;
      }
      if (serverSearchActive && filterState.keyword.trim()) {
        const badge = serverSearchEngine === 'fts5' ? '⚡ 全库 FTS5 秒搜' : '全库检索';
        sentinel.innerHTML = `<div class="inline-flex items-center gap-2 text-xs text-slate-500"><span>${badge}命中 <strong>${serverSearchTotal}</strong> 题，当前展示 ${filteredQuestions.length} 题</span>${serverSearchNextOffset !== null ? '<button type="button" onclick="loadMoreServerSearchResults()" class="px-2 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200 hover:bg-emerald-100 cursor-pointer font-medium">加载更多命中</button>' : ''}</div>`;
        return;
      }
      if (libraryBackgroundPending) {
        sentinel.innerText = `题库载入中… (${renderedQuestionCount} / ${libraryEffectiveTotal()})`;
        return;
      }
      if (libraryOnDemandMode && libraryBackgroundOffset < libraryTotalCount && JSON.stringify(filterState) === libraryFilterSignature) {
        sentinel.innerHTML = `<div class="inline-flex items-center gap-2 text-xs text-slate-500"><span>按需流式加载：已载入 ${questionsData.length} / ${libraryTotalCount} 题</span><button type="button" onclick="loadNextOnDemandBatch()" class="px-2 py-0.5 rounded bg-slate-100 text-slate-700 border border-slate-200 hover:bg-slate-200 cursor-pointer font-medium">继续载入 1000 题</button></div>`;
        return;
      }
      sentinel.innerText = renderedQuestionCount >= filteredQuestions.length
        ? `— 已呈现全部 ${filteredQuestions.length} 道试题 —`
        : `向下滚动加载更多 (${renderedQuestionCount} / ${filteredQuestions.length})...`;
    }

    /**
     * 后台补拉完成后的收尾：数字更新到整库口径，屏幕上的卡片保持不动。
     * 用户中途改过筛选的话例外 —— 那时命中集合变了，得重画一次。
     */
    function refreshLibraryAfterBackgroundLoad() {
      const filterChanged = (JSON.stringify(filterState) !== libraryFilterSignature);
      if (filterChanged) {
        applyFilters();
        return;
      }
      filteredQuestions = computeFilteredQuestions();
      const countEl = document.getElementById('matchedQuestionCount');
      if (countEl) countEl.innerText = filteredQuestions.length;
      renderedQuestionCount = filteredQuestions.length;
      if (typeof eagleVirtualList !== 'undefined') {
        eagleVirtualList.setItems(filteredQuestions, currentViewMode, { resetScroll: false, forceRemount: false });
      }
      updateSmartFolderCounts();
      updateFavoritesBadge();
      updateBatchActionBar();
      renderFolderTree();
      renderRightInspector();
      const sentinel = document.getElementById('chunkSentinel');
      if (sentinel) {
        if (libraryLoadIncomplete) {
          // 补拉断过：别再写「已呈现全部」，写中断提示 + 重试。
          renderLibraryLoadIncompleteNotice();
          return;
        }
        updateChunkSentinelStatus();
      }
    }

    /** 列表对外报的总题数：后台补拉没完时先报整库口径，免得数字闪一下。 */
    function libraryEffectiveTotal() {
      const pristine = JSON.stringify(filterState) === libraryFilterSignature;
      return (libraryBackgroundPending && pristine) ? libraryTotalCount : filteredQuestions.length;
    }

    async function loadInitialLibraryData() {
      questionsData.length = 0;
      loadedSourceQuestionIds.clear();
      libraryLoadGeneration += 1;
      libraryBackgroundPending = false;
      libraryTotalCount = 0;
      libraryLoadIncomplete = null;
      libraryBackgroundOffset = 0;
      libraryOnDemandMode = false;
      libraryOnDemandLoading = false;
      resetServerLibrarySearchState();
      await loadRealData();
    }
    window.loadInitialLibraryData = loadInitialLibraryData;

    /**
     * 自适应选项排版引擎 (解决选项公式不美观、拉扯过宽与图片脱节问题)
     */
    function renderAdaptiveOptionsHtml(options, optionFiguresMap, qNum) {
      const optKeysSet = new Set();
      if (options && typeof options === 'object') {
        Object.keys(options).forEach(k => {
          if (k && k.trim()) optKeysSet.add(k.trim().toUpperCase());
        });
      }
      Object.keys(optionFiguresMap).forEach(k => optKeysSet.add(k));
      const sortedKeys = Array.from(optKeysSet).sort();
      const hasFigures = Object.keys(optionFiguresMap).length > 0;

      if (sortedKeys.length === 0) return '';

      // 情况 A: 选项包含图片配图 -> 四宫格独立图卡展示
      if (hasFigures) {
        const optionCards = sortedKeys.map(k => {
          const optText = (options && (options[k] || options[k.toLowerCase()])) || '';
          const fig = optionFiguresMap[k];
          const imgUrl = fig ? ((fig.url && fig.url.startsWith('/') && API_BASE) ? (API_BASE + fig.url) : (fig.url || fig.file || '')) : '';

          return `
            <div data-eagle-saved-field="${escapeHtml(k)}" class="eagle-image-option group/opt flex flex-col rounded-lg border border-slate-200/90 bg-white p-2.5 transition-all duration-150 hover:border-emerald-400 hover:shadow-xs">
              <div class="flex items-start gap-2 mb-1.5">
                <span class="inline-flex items-center justify-center w-5 h-5 rounded-full bg-slate-100 text-slate-800 font-bold text-xs shrink-0 group-hover/opt:bg-emerald-100 group-hover/opt:text-emerald-800 transition-colors">${escapeHtml(k)}</span>
                ${optText ? `<div class="text-xs text-slate-800 font-serif leading-relaxed flex-1">${escapeHtml(optText)}</div>` : ''}
              </div>
              ${imgUrl ? `
                <button type="button" class="eagle-option-image-frame" data-eagle-option-preview aria-label="放大查看选项 ${escapeHtml(k)} 配图" title="点击放大查看原图">
                  <img 
                    src="${escapeHtml(imgUrl)}"
                    alt="选项 ${escapeHtml(k)} 配图" 
                    class="eagle-option-image"
                  />
                </button>
              ` : ''}
            </div>
          `;
        }).join('');

        return `<div class="eagle-image-options"><div class="eagle-image-options-grid">${optionCards}</div></div>`;
      }

      // 情况 B: 纯文字与数学公式选项 -> 动态测算最大有效长度
      const maxOptLen = Math.max(0, ...sortedKeys.map(k => {
        const val = (options && (options[k] || options[k.toLowerCase()])) || '';
        return val.replace(/\$|\\dfrac|\\frac|\\sqrt|\{|\}/g, '').length;
      }));

      let gridColsClass = 'grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-2';
      if (maxOptLen <= 10) {
        if (sortedKeys.length === 4 || sortedKeys.length >= 7) {
          gridColsClass = 'grid-cols-2 sm:grid-cols-4 gap-x-6 gap-y-2';
        } else if (sortedKeys.length === 6) {
          gridColsClass = 'grid-cols-2 sm:grid-cols-3 gap-x-6 gap-y-2';
        }
      } else if (maxOptLen > 26) {
        gridColsClass = 'grid-cols-1 gap-y-2';
      }

      const optRows = sortedKeys.map(k => {
        const optText = (options && (options[k] || options[k.toLowerCase()])) || '';
        return `
          <div data-eagle-saved-field="${escapeHtml(k)}" class="flex items-baseline gap-2 py-0.5 min-w-0">
            <span class="font-bold text-slate-800 font-sans text-xs shrink-0">${escapeHtml(k)}.</span>
            <span class="text-slate-800 font-serif text-xs sm:text-sm leading-relaxed flex-1">${escapeHtml(optText)}</span>
          </div>
        `;
      }).join('');

      return `
        <div class="grid ${gridColsClass} mt-3 pt-2 text-xs text-slate-800">
          ${optRows}
        </div>
      `;
    }

    // ================= 仿 Eagle 文件夹折叠与右键菜单交互体系 =================
    function updatePaperSectionCollapseUI() {
      const listEl = document.getElementById('paperProjectsList');
      const iconEl = document.getElementById('paperCollapseIcon');
      if (!listEl || !iconEl) return;

      if (isPaperSectionCollapsed) {
        listEl.classList.add('hidden');
        iconEl.style.transform = 'rotate(-90deg)';
      } else {
        listEl.classList.remove('hidden');
        iconEl.style.transform = 'rotate(0deg)';
      }
    }

    function togglePaperSectionCollapse() {
      isPaperSectionCollapsed = !isPaperSectionCollapsed;
      localStorage.setItem('paper_section_collapsed', isPaperSectionCollapsed ? 'true' : 'false');
      updatePaperSectionCollapseUI();
    }

    function handlePaperSearchInput(val) {
      paperSearchKeyword = (val || '').trim().toLowerCase();
      sortAndRenderPapers(currentPaperSort);
    }

    // 社区题包：先选文件夹，再问要不要附带原卷（默认不带），预览里不放答案。
    async function exportCommunityPack(paperId) {
      if (!paperId || typeof fetch !== 'function') return;
      const headers = { 'Content-Type': 'application/json', 'X-QB-Request': '1', 'Referer': window.location.href };
      try {
        const picked = await fetch(`${API_BASE}/api/backup/choose-directory`, { method: 'POST', headers, body: '{}' });
        const pickedBody = await picked.json().catch(() => ({}));
        if (!picked.ok) throw new Error(pickedBody.error || '没能打开文件夹选择窗口。');
        if (pickedBody.cancelled || !pickedBody.directory) return;
        const includeOriginals = window.confirm(
          '要把原卷 PDF / Word 一起放进社区题包吗？\n\n' +
          '默认不带：只放题目、配图、解析和标签。\n' +
          '只有原卷是你自己出的、或你确认有权分享时才点「确定」。'
        );
        showToast('正在打社区题包…', 'info');
        const res = await fetch(`${API_BASE}/api/backup/community-export`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ directory: pickedBody.directory, paper_ids: [paperId], include_originals: includeOriginals })
        });
        const body = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(body.error || '社区题包没打成，请重试。');
        const sizeMb = (Number(body.size || 0) / 1024 / 1024).toFixed(1);
        showToast(`社区题包已导出：${body.questions || 0} 道题，${sizeMb} MB（${body.include_originals ? '含原卷' : '不含原卷'}）。文件在 ${body.file}`, 'success');
      } catch (error) {
        showToast(error.message || '社区题包没打成，请重试。', 'error');
      }
    }
    window.exportCommunityPack = exportCommunityPack;

    function openEagleContextMenu(e, source, paperId = null) {
      if (e) {
        e.preventDefault();
        e.stopPropagation();
      }

      activeContextMenuPaperId = paperId;
      const menuEl = document.getElementById('eagleContextMenu');
      if (!menuEl) return;

      const targetPaper = paperId ? papersData.find(p => p.id === paperId) : null;
      const treeNodeId = (source === 'tree' && targetPaper)
        ? ((targetPaper.materialType === 'book' ? 'book:' : 'paper:') + targetPaper.id)
        : null;
      activeContextMenuSortTargetId = treeNodeId ? resolveContextSortTargetId(treeNodeId) : null;

      // 排序与次要动作收进悬停飞出，主菜单只留高频项。
      let menuHtml = treeSortMenuBlock();

      if (targetPaper) {
        const parentKey = (targetPaper.materialType === 'book' ? 'book:' : 'paper:') + targetPaper.id;
        const safeParentKey = escapeInlineJsArg(parentKey);
        const isCustomBook = targetPaper.materialType === 'book' && typeof isCustomTreeDoc === 'function' && isCustomTreeDoc(targetPaper.id);
        const moreItems = [
          treeMenuItem('📋', '复制项目完整名称', `copyPaperNameToClipboard('${targetPaper.id}'); hideEagleContextMenu();`),
          treeMenuItem('🔍', `仅查看该项目的试题 (${targetPaper.total} 题)`, `filterByPaper('${targetPaper.id}'); hideEagleContextMenu();`),
          treeMenuItem('📦', '移动到...', `openFolderPickerForMove('doc', '${safeParentKey}')`),
          treeMenuItem('🔄', targetPaper.materialType === 'book' ? '转为「试卷」文件夹' : '转为「教材版本」文件夹', `togglePaperMaterialType('${targetPaper.id}'); hideEagleContextMenu();`),
          treeMenuItem('➕', '在此文件夹下新建子文件夹', `createUserFolder('${safeParentKey}')`),
          treeMenuItem('🌐', '导出为社区题包…', `exportCommunityPack('${escapeInlineJsArg(targetPaper.id)}'); hideEagleContextMenu();`)
        ];
        if (targetPaper.materialType === 'book') {
          moreItems.push(treeMenuItem(
            isCustomBook ? '🔄' : '🌲',
            isCustomBook ? '恢复自动章节目录' : '启用自定义自由目录',
            `toggleDocCustomTree('${escapeInlineJsArg(targetPaper.id)}'); hideEagleContextMenu();`
          ));
        }
        const moreFlyout = eagleMenuFlyout({
          icon: '⋯',
          title: '更多',
          itemsHtml: moreItems.join('')
        });
        menuHtml += treeMenuDivider();
        menuHtml += treeMenuHeader('项目: ' + escapeHtml(targetPaper.name));
        menuHtml += '<div class="space-y-0.5">';
        menuHtml += treeMenuItem('☁️', '上传到资源社区…', `openCommunityPublishModal('${escapeInlineJsArg(targetPaper.id)}'); hideEagleContextMenu();`);
        menuHtml += treeMenuItem('✏️', '重命名此入库项目 (F2)', `startRenamePaper('${targetPaper.id}'); hideEagleContextMenu();`);
        menuHtml += treeMenuItem('📄', '查看原卷扫描核验件', `openOriginalPaperModal('${targetPaper.id}', 0, '${escapeHtml(targetPaper.name)}'); hideEagleContextMenu();`);
        menuHtml += folderDescendantMenu(parentKey);
        menuHtml += moreFlyout;
        menuHtml += treeMenuDivider();
        menuHtml += '<div data-ctx-item="1" onclick="confirmDeletePaper(\'' + targetPaper.id + '\'); hideEagleContextMenu();" class="flex items-center gap-2 px-2.5 py-1.5 rounded text-rose-600 hover:bg-rose-50 cursor-pointer transition-colors font-medium"><span class="shrink-0">🗑️</span><span class="truncate">删除（移入回收站）...</span></div>';
        menuHtml += '</div>';
      }

      menuHtml += treeMenuDivider();
      menuHtml += treeMenuItem('🔄', '刷新项目数据', 'refreshPapersData(); hideEagleContextMenu();');

      menuEl.innerHTML = menuHtml;
      positionEagleContextMenu(menuEl, e, 240, 280);
    }

    function hideEagleContextMenu() {
      const menuEl = document.getElementById('eagleContextMenu');
      if (menuEl) menuEl.classList.add('hidden');
      activeContextMenuPaperId = null;
      activeContextMenuSortTargetId = null;
    }

    function positionEagleContextMenu(menuEl, e, fallbackWidth = 240, fallbackHeight = 420) {
      // 临时移除 hidden 并设 visibility 为 hidden，用于测量菜单真实 DOM 尺寸
      menuEl.style.visibility = 'hidden';
      menuEl.classList.remove('hidden');

      const rect = menuEl.getBoundingClientRect();
      const actualWidth = rect.width || fallbackWidth;
      const actualHeight = rect.height || fallbackHeight;

      const clickX = e ? e.clientX : 200;
      const clickY = e ? e.clientY : 200;

      // 水平智能防溢出
      let posX = clickX;
      if (posX + actualWidth > window.innerWidth - 12) {
        posX = Math.max(10, window.innerWidth - actualWidth - 12);
      }

      // 垂直智能防遮挡：当往下排会超出屏幕时，智能翻转到鼠标上方显示
      let posY = clickY;
      if (posY + actualHeight > window.innerHeight - 12) {
        // 如果上方空间足够放置整个菜单，则向上翻转
        if (clickY - actualHeight >= 10) {
          posY = clickY - actualHeight;
        } else {
          // 上下都无法完全容纳时，贴紧底部（配合 max-h 和 overflow-y-auto 自由滚动）
          posY = Math.max(10, window.innerHeight - actualHeight - 12);
        }
      }

      menuEl.style.left = `${posX}px`;
      menuEl.style.top = `${posY}px`;
      menuEl.style.visibility = 'visible';
    }

    // ================= OneNote 知识库联动函数 =================
    // 建页要等题面图和 OneNote 一起完成，短提示会先消失。这条进度条停到本次操作结束。
    let oneNoteBusyTimer = null;
    let oneNoteBusyToken = 0;

    const ONE_NOTE_CREATE_STEPS = [
      { title: '正在操作 OneNote', detail: '正在建页并打开' },
      { title: '正在操作 OneNote', detail: '马上好' },
    ];
    const ONE_NOTE_OPEN_STEPS = [
      { title: '正在操作 OneNote', detail: '正在打开这道题的笔记' },
      { title: '正在操作 OneNote', detail: '马上好' },
    ];

    function oneNoteBusyBlocked() {
      if (!oneNoteBusyQid) return false;
      showToast('OneNote 还在处理，请稍候', 'info');
      return true;
    }

    function refreshOneNoteBusyButton() {
      if (typeof questionsData === 'undefined' || !Array.isArray(questionsData)) return;
      const visible = questionsData.find(item => item.id === currentActiveQuestionId);
      if (visible) renderInspectorOneNoteBox(visible);
    }

    function showOneNoteBusy(qid, steps) {
      const token = ++oneNoteBusyToken;
      oneNoteBusyQid = String(qid);
      const bar = document.getElementById('onenoteBusyBar');
      const titleEl = document.getElementById('onenoteBusyTitle');
      const detailEl = document.getElementById('onenoteBusyDetail');
      if (bar) bar.classList.remove('hidden');
      const started = Date.now();
      let stepIndex = 0;
      const paint = () => {
        if (token !== oneNoteBusyToken) return;
        const step = steps[Math.min(stepIndex, steps.length - 1)];
        const seconds = Math.floor((Date.now() - started) / 1000);
        if (titleEl) titleEl.textContent = step.title;
        if (detailEl) {
          detailEl.textContent = seconds > 0 ? `${step.detail} · 已用 ${seconds} 秒` : step.detail;
        }
      };
      paint();
      clearInterval(oneNoteBusyTimer);
      oneNoteBusyTimer = setInterval(() => {
        if (token !== oneNoteBusyToken) return;
        const elapsed = Math.floor((Date.now() - started) / 1000);
        if (stepIndex < steps.length - 1 && elapsed >= (stepIndex + 1) * 4) stepIndex += 1;
        paint();
      }, 1000);
      refreshOneNoteBusyButton();
      return token;
    }

    function hideOneNoteBusy(token) {
      if (token != null && token !== oneNoteBusyToken) return;
      oneNoteBusyQid = '';
      clearInterval(oneNoteBusyTimer);
      oneNoteBusyTimer = null;
      const bar = document.getElementById('onenoteBusyBar');
      if (bar) bar.classList.add('hidden');
      refreshOneNoteBusyButton();
    }

    /**
     * 统一入口：从题库进入 OneNote。
     * - 尚未关联：在 OneNote 中创建答题页并跳转过去；
     * - 已经关联：直接打开原来那一页（保留已写的手写内容，不会重新建页覆盖）。
     */
    async function goOneNote(qid) {
      if (oneNoteBusyBlocked()) return;
      const q = questionsData.find(item => item.id === qid);
      if (!q) return;
      if (hasQuestionOneNote(q)) {
        await openOneNotePage(qid);
        return;
      }
      await startOneNoteAttempt(qid);
    }

    async function openOneNotePage(qid, objectId = '') {
      const q = questionsData.find(item => item.id === qid);
      if (!q || !q.onenote || (!q.onenote.url && !q.onenote.page_id)) {
        showToast('该题目尚未关联 OneNote 笔记', 'error');
        return;
      }
      if (oneNoteBusyBlocked()) return;

      // 统一交由本机后端通过 COM / 系统协议直接唤起 OneNote，不在前端点击 <a target="_blank">，
      // 避免 Edge/Chrome 应用窗口(--app)模式弹出多余的空白浏览器窗口。
      const token = showOneNoteBusy(qid, ONE_NOTE_OPEN_STEPS);
      try {
        const fetchOpts = objectId
          ? {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', 'X-QB-Request': '1' },
              body: JSON.stringify({ object_id: String(objectId) })
            }
          : { method: 'POST', headers: { 'X-QB-Request': '1' } };
        const resp = await fetch(`${API_BASE}/api/library/${qid}/onenote/open?wait=1`, fetchOpts);
        const data = await resp.json().catch(() => ({}));
        if (data.ok) {
          showToast(objectId ? '已定位到 OneNote 指定刷题区' : '已在 OneNote 中打开', 'success');
          return;
        }
        showToast(data.error || '未能唤起 OneNote', 'error');
      } catch (_) {
        showToast('打开 OneNote 失败，请确认 OneNote 已启动', 'error');
      } finally {
        hideOneNoteBusy(token);
      }
    }

    async function openOneNoteAttempt(qid, objectId = '') {
      return openOneNotePage(qid, objectId);
    }

    async function startOneNoteAttempt(qid) {
      const q = questionsData.find(item => item.id === qid);
      if (!q) return;
      if (oneNoteBusyBlocked()) return;
      const token = showOneNoteBusy(qid, ONE_NOTE_CREATE_STEPS);
      try {
        const resp = await fetch(`${API_BASE}/api/library/${qid}/onenote/attempt`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-QB-Request': '1' },
          body: '{}'
        });
        const data = await resp.json().catch(() => ({}));
        if (!resp.ok || !data.ok) {
          showToast(data.error || '未能写入 OneNote 刷题区', 'error');
          return;
        }
        q.onenote = data.onenote;
        refreshOneNoteFilterAndCounts();
        const attempts = (data.onenote && Array.isArray(data.onenote.attempts)) ? data.onenote.attempts : [];
        const latest = attempts[attempts.length - 1];
        if (data.warning) {
          showToast(data.warning, 'info');
        } else {
          showToast(latest && latest.label ? `已新增并打开「${latest.label}」重做区` : '已创建并打开 OneNote 笔记', 'success');
        }
      } catch (err) {
        showToast('写入 OneNote 笔记异常: ' + err.message, 'error');
      } finally {
        hideOneNoteBusy(token);
      }
    }

    let oneNoteTimelineData = null;
    async function loadOneNoteTimeline() {
      const panel = document.getElementById('onenoteTimelinePanel');
      if (!panel) return;
      panel.innerHTML = `<div class="bg-white rounded-2xl border border-slate-200 p-8 text-center text-xs text-slate-400">正在加载 OneNote 刷题时间轴…</div>`;
      try {
        const resp = await fetch(`${API_BASE}/api/library/onenote/timeline`, {
          headers: { 'X-QB-Request': '1' }
        });
        const data = await resp.json().catch(() => ({}));
        if (!resp.ok || !data.ok) {
          throw new Error(data.error || '读取刷题时间轴失败');
        }
        oneNoteTimelineData = data;
        renderOneNoteTimeline(data);
      } catch (err) {
        panel.innerHTML = `<div class="bg-white rounded-2xl border border-rose-200 p-6 text-center text-xs text-rose-600">${escapeHtml(err.message || '加载时间轴失败')}</div>`;
      }
    }

    function renderOneNoteTimeline(data) {
      const panel = document.getElementById('onenoteTimelinePanel');
      if (!panel) return;
      const days = (data && Array.isArray(data.days)) ? data.days : [];
      const totalAttempts = Number((data && data.total_attempts) || 0);
      const totalQuestions = Number((data && data.total_questions) || 0);
      const headerHtml = `
        <div class="bg-white rounded-2xl border border-slate-200/90 px-5 py-4 flex flex-wrap items-center justify-between gap-3 shadow-xs">
          <div>
            <h2 class="text-sm font-bold text-slate-900 flex items-center gap-2"><span>📅</span><span>OneNote 刷题时间轴</span></h2>
            <p class="text-[11px] text-slate-500 mt-0.5">累计 ${totalAttempts} 次刷题记录 · 覆盖 ${totalQuestions} 道试题 · 点击任一节点直接回跳题卡或 OneNote 对应演算区</p>
          </div>
          <div class="flex items-center gap-2">
            <button type="button" onclick="loadOneNoteTimeline()" class="px-3 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-medium text-slate-700 cursor-pointer">🔄 刷新</button>
            <button type="button" onclick="applyFolderNode('all')" class="px-3 py-1.5 rounded-lg border border-slate-200 bg-slate-50 hover:bg-slate-100 text-xs font-medium text-slate-700 cursor-pointer">返回题库</button>
          </div>
        </div>
      `;
      if (!days.length) {
        panel.innerHTML = headerHtml + `
          <div class="bg-white rounded-2xl border border-dashed border-slate-300 p-10 text-center space-y-2">
            <div class="text-2xl">📝</div>
            <div class="text-xs font-semibold text-slate-700">还没有 OneNote 刷题时间轴记录</div>
            <p class="text-[11px] text-slate-400">选中任意试题，在右侧栏点击「去 OneNote 做题 (第1刷)」或「+ 第2刷」，每次书写坐标都会自动沉淀到这里。</p>
          </div>
        `;
        return;
      }
      const dayCards = days.map((day) => {
        const itemsHtml = (day.items || []).map((item) => {
          const timeText = item.created_at ? String(item.created_at).slice(11, 16) : '';
          const metaText = [item.source_filename, item.section, item.question_type, item.number ? `#${item.number}` : ''].filter(Boolean).join(' · ');
          const objArg = escapeInlineJsArg(item.object_id || '');
          const qidArg = escapeInlineJsArg(item.publication_id || '');
          return `
            <div class="flex items-start justify-between gap-3 p-3 rounded-xl border border-slate-200/80 bg-slate-50/70 hover:bg-white hover:border-emerald-300 transition-colors">
              <div class="min-w-0 flex-1 space-y-1">
                <div class="flex items-center gap-2 flex-wrap">
                  <span class="inline-flex items-center px-1.5 py-0.5 rounded bg-purple-50 text-purple-700 border border-purple-200 text-[10px] font-bold">${escapeHtml(item.label || `第${item.attempt || 1}刷`)}</span>
                  ${timeText ? `<span class="font-mono text-[10px] text-slate-400">${escapeHtml(timeText)}</span>` : ''}
                  ${metaText ? `<span class="text-[11px] text-slate-500 truncate">${escapeHtml(metaText)}</span>` : ''}
                </div>
                <div class="text-xs text-slate-800 line-clamp-2 leading-relaxed">${escapeHtml(item.stem_preview || '（原图题或无文字题干）')}</div>
              </div>
              <div class="flex items-center gap-1.5 shrink-0">
                <button type="button" onclick="jumpFromTimelineToQuestion('${qidArg}', false)" class="px-2.5 py-1 rounded-lg border border-slate-200 bg-white hover:bg-slate-100 text-[11px] font-medium text-slate-700 cursor-pointer">看题卡</button>
                <button type="button" onclick="jumpFromTimelineToQuestion('${qidArg}', true, '${objArg}')" class="px-2.5 py-1 rounded-lg bg-purple-600 hover:bg-purple-700 text-[11px] font-semibold text-white cursor-pointer">直跳笔迹</button>
              </div>
            </div>
          `;
        }).join('');
        return `
          <section class="bg-white rounded-2xl border border-slate-200/90 p-4 space-y-2.5 shadow-xs">
            <div class="flex items-center justify-between border-b border-slate-100 pb-2">
              <div class="flex items-center gap-2">
                <span class="w-2 h-2 rounded-full bg-emerald-500"></span>
                <h3 class="text-xs font-bold text-slate-800 font-mono">${escapeHtml(day.date)}</h3>
              </div>
              <span class="text-[11px] text-slate-500">${Number(day.count || (day.items || []).length)} 次刷题</span>
            </div>
            <div class="space-y-2">${itemsHtml}</div>
          </section>
        `;
      }).join('');
      panel.innerHTML = headerHtml + dayCards;
    }

    function jumpFromTimelineToQuestion(qid, alsoOpenOneNote, objectId = '') {
      if (!qid) return;
      applyFolderNode('all');
      if (typeof locateQuestionById === 'function') {
        locateQuestionById(qid);
      }
      if (alsoOpenOneNote) {
        void openOneNotePage(qid, objectId || '');
      }
    }

    // ================= 社区一键上传与自动下载导入 =================
    let communityPublishTarget = null;
    let communitySessionInfo = { connected: false, username: '', display_name: '', role: '', is_admin: false, site: 'https://community.tiyouju.com/' };
    let activeCommunityStagingId = '';
    let activeCommUploadTaskId = '';
    let commUploadTasksList = [];
    let commUploadHistoryList = [];
    let commUploadPollTimer = null;
    const _commUploadNotifiedDone = new Set();

    function formatUploadBytes(bytes) {
      const n = Number(bytes || 0);
      if (!n || n <= 0) return '0 B';
      if (n >= 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
      return `${Math.max(1, Math.round(n / 1024))} KB`;
    }

    function formatUploadTime(iso) {
      if (!iso) return '';
      try {
        const d = new Date(iso);
        if (Number.isNaN(d.getTime())) return '';
        const pad = n => String(n).padStart(2, '0');
        return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
      } catch (_) {
        return '';
      }
    }

    function activeRunningCommTask() {
      if (activeCommUploadTaskId) {
        const bound = commUploadTasksList.find(t => t && t.task_id === activeCommUploadTaskId);
        if (bound && bound.status === 'running') return bound;
      }
      return commUploadTasksList.find(t => t && t.status === 'running') || null;
    }

    async function refreshCommunityAuthStatus(forceRefresh = true) {
      const titleEl = document.getElementById('commPubAuthTitle');
      const subEl = document.getElementById('commPubAuthSub');
      const connBtn = document.getElementById('commPubConnectBtn');
      const discBtn = document.getElementById('commPubDisconnectBtn');
      const origLabelEl = document.getElementById('commPubIncludeOriginalsLabel');
      try {
        const qs = forceRefresh ? '?refresh=1' : '';
        const resp = await fetch(`${API_BASE}/api/community/session${qs}`, { headers: { 'X-QB-Request': '1' } });
        const data = await resp.json().catch(() => ({}));
        communitySessionInfo = { ...communitySessionInfo, ...data };
        const isAdmin = Boolean(data.is_admin || data.role === 'admin');
        if (data.connected) {
          const who = data.display_name || data.username || '已授权账号';
          if (titleEl) titleEl.textContent = `已连接资源社区：${who}${isAdmin ? '（作者 / 管理员）' : ''}`;
          if (subEl) {
            subEl.textContent = isAdmin
              ? `${data.site || getCommunitySiteUrl()} · 管理员不限单包题数与每日上传次数`
              : `${data.site || getCommunitySiteUrl()} · 普通账号单包限 100 题 / 15 MB（作者可在社区设为 admin 解除限制）`;
          }
          if (origLabelEl) {
            origLabelEl.textContent = isAdmin
              ? '附带原卷 PDF / Word 文件（默认不带；若含原卷则不可设价）'
              : '附带原卷 PDF / Word 文件（默认不带，限 8 MB 内；若含原卷则不可设价）';
          }
          if (connBtn) connBtn.textContent = '重新授权';
          if (discBtn) discBtn.classList.remove('hidden');
        } else {
          if (titleEl) titleEl.textContent = '尚未连接资源社区账号';
          if (subEl) subEl.textContent = '点击右侧按钮在浏览器登录并完成人机验证授权后即可直传';
          if (connBtn) connBtn.textContent = '去授权登录';
          if (discBtn) discBtn.classList.add('hidden');
        }
      } catch (_) {
        if (titleEl) titleEl.textContent = '无法读取社区授权状态';
      }
    }

    function connectCommunityAccount() {
      const base = (communitySessionInfo.site || getCommunitySiteUrl() || 'https://community.tiyouju.com').replace(/\/+$/, '');
      const url = `${base}/#/desktop-auth`;
      openExternalCommunityUrl(url);
      showToast('已在浏览器打开社区授权页，完成登录后将自动回传给题有据', 'info');
    }

    async function disconnectCommunityAccount() {
      try {
        await fetch(`${API_BASE}/api/community/disconnect`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-QB-Request': '1' },
          body: '{}'
        });
        await refreshCommunityAuthStatus();
        showToast('已断开资源社区桌面授权', 'info');
      } catch (_) {}
    }

    function openExternalCommunityUrl(url) {
      fetch(`${API_BASE}/api/community/open-url`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-QB-Request': '1' },
        body: JSON.stringify({ url })
      }).then((resp) => {
        if (!resp.ok && typeof window !== 'undefined' && window.open) {
          window.open(url, '_blank', 'noopener,noreferrer');
        }
      }).catch(() => {
        if (typeof window !== 'undefined' && window.open) {
          window.open(url, '_blank', 'noopener,noreferrer');
        }
      });
    }

    function syncCommPubPriceState() {
      const origEl = document.getElementById('commPubOriginality');
      const priceEl = document.getElementById('commPubPrice');
      const incOrigEl = document.getElementById('commPubIncludeOriginals');
      if (!origEl || !priceEl) return;
      const canPrice = origEl.value === 'original' && !(incOrigEl && incOrigEl.checked);
      priceEl.disabled = !canPrice;
      if (!canPrice) priceEl.value = '0';
    }

    function collectUserFolderPublicationIds(folderId) {
      const folders = typeof readUserFolders === 'function' ? readUserFolders() : [];
      const ids = [];
      const seenQ = new Set();
      const seenFolder = new Set();
      const queue = [String(folderId || '')];
      while (queue.length) {
        const curId = queue.shift();
        if (!curId || seenFolder.has(curId)) continue;
        seenFolder.add(curId);
        const cur = folders.find(f => String(f.id) === curId);
        if (!cur) continue;
        if (Array.isArray(cur.questionIds)) {
          for (const qid of cur.questionIds) {
            const s = String(qid || '').trim();
            if (s && !seenQ.has(s)) {
              seenQ.add(s);
              ids.push(s);
            }
          }
        }
        for (const child of folders) {
          if (String(child.parentId || '') === curId) queue.push(String(child.id));
        }
      }
      return ids;
    }

    function publishUserFolderToCommunity(folderId) {
      const folders = typeof readUserFolders === 'function' ? readUserFolders() : [];
      const folder = folders.find(f => String(f.id) === String(folderId));
      if (!folder) {
        showToast('未找到对应的自定义文件夹', 'error');
        return;
      }
      const pubIds = collectUserFolderPublicationIds(folderId);
      if (!pubIds.length) {
        showToast('这个文件夹里还没有题目，先放入题目再上传到社区', 'info');
        return;
      }
      openCommunityPublishModal({
        mode: 'folder',
        publicationIds: pubIds,
        defaultTitle: String(folder.name || '').trim(),
        sourceLabel: `文件夹：${folder.name || ''}（${pubIds.length} 题）`,
      });
    }

    function publishQuestionToCommunity(qid) {
      const q = (typeof questionsData !== 'undefined' ? questionsData : []).find(item => String(item.id) === String(qid));
      if (!q) {
        showToast('未找到要上传的题目', 'error');
        return;
      }
      const stemHint = String(q.stem || q.source || '').replace(/\s+/g, ' ').trim().slice(0, 32);
      const fallbackTitle = q.source ? `${q.source} · 第${q.number || ''}题` : (stemHint || '精选数学单题');
      openCommunityPublishModal({
        mode: 'question',
        publicationIds: [String(q.id)],
        defaultTitle: fallbackTitle.slice(0, 80),
        sourceLabel: `精选单题：${q.source || '题库题目'}（1 题）`,
      });
    }

    function batchPublishToCommunity() {
      const ids = Array.from(selectedQuestionIds || []).map(x => String(x)).filter(Boolean);
      if (!ids.length) {
        showToast('请先勾选至少一道要上传的题目', 'info');
        return;
      }
      if (ids.length === 1) {
        publishQuestionToCommunity(ids[0]);
        return;
      }
      openCommunityPublishModal({
        mode: 'selection',
        publicationIds: ids,
        defaultTitle: `精选合集（${ids.length} 题）`,
        sourceLabel: `已选题目合集（${ids.length} 题）`,
      });
    }

    function openCommunityPublishModal(target) {
      let resolved = null;
      if (typeof target === 'string' && target.trim()) {
        const paper = (typeof papersData !== 'undefined' ? papersData : []).find(p => String(p.id) === String(target));
        if (!paper) {
          showToast('未找到对应的试卷或教材项目', 'error');
          return;
        }
        resolved = {
          mode: 'paper',
          paperId: String(paper.id),
          publicationIds: [],
          defaultTitle: String(paper.name || '').slice(0, 80),
          sourceLabel: `${paper.materialType === 'book' ? '教材' : '试卷'}：${paper.name || ''}（${paper.published || paper.total || 0} 题）`,
        };
      } else if (target && typeof target === 'object') {
        const mode = String(target.mode || (target.paperId ? 'paper' : 'selection'));
        const publicationIds = Array.isArray(target.publicationIds) ? target.publicationIds.map(String).filter(Boolean) : [];
        if (mode === 'paper' && target.paperId) {
          return openCommunityPublishModal(String(target.paperId));
        }
        if (!publicationIds.length) {
          showToast('先选择至少一道要上传的题目', 'error');
          return;
        }
        if (mode === 'question' && publicationIds.length !== 1) {
          showToast('单题分享只能选择一道题，请重新打开这道题的分享入口。', 'error');
          return;
        }
        resolved = {
          mode,
          paperId: '',
          publicationIds,
          defaultTitle: String(target.defaultTitle || '').slice(0, 80),
          sourceLabel: String(target.sourceLabel || `已选 ${publicationIds.length} 题`),
        };
      }
      if (!resolved) {
        showToast('请先选择要上传的试卷、文件夹或题目', 'error');
        return;
      }

      communityPublishTarget = resolved;
      const modal = document.getElementById('communityPublishModal');
      if (!modal) return;
      const srcEl = document.getElementById('commPubSourceLabel');
      if (srcEl) srcEl.textContent = resolved.sourceLabel;
      const headingEl = document.getElementById('commPubHeading');
      if (headingEl) headingEl.textContent = resolved.mode === 'question' ? '分享这一道题' : '上传到题有据资源社区';
      const titleEl = document.getElementById('commPubTitle');
      if (titleEl) titleEl.value = resolved.defaultTitle;
      const titleLabelEl = document.getElementById('commPubTitleLabel');
      if (titleLabelEl) titleLabelEl.textContent = resolved.mode === 'question' ? '分享标题' : '题包标题';
      const tagsEl = document.getElementById('commPubTags');
      if (tagsEl) tagsEl.value = '';
      const descEl = document.getElementById('commPubDesc');
      if (descEl) descEl.value = '';
      const origEl = document.getElementById('commPubOriginality');
      if (origEl) origEl.value = 'compiled';

      const incOrigRow = document.getElementById('commPubIncludeOriginalsRow');
      const incOrigEl = document.getElementById('commPubIncludeOriginals');
      const allowOriginals = resolved.mode === 'paper';
      if (incOrigRow) incOrigRow.classList.toggle('hidden', !allowOriginals);
      if (incOrigEl) incOrigEl.checked = false;

      // 统计所选范围内已关联 OneNote 的题目数量，方便作者决定是否随题附带手写思考步骤
      const pool = typeof questionsData !== 'undefined' ? questionsData : [];
      const matchingQs = resolved.mode === 'paper'
        ? pool.filter(q => String(q.documentId || '') === String(resolved.paperId))
        : pool.filter(q => resolved.publicationIds.includes(String(q.id)));
      const oneNoteCount = matchingQs.filter(q => typeof hasQuestionOneNote === 'function' && hasQuestionOneNote(q)).length;
      const oneNoteRow = document.getElementById('commPubIncludeOneNoteRow');
      const oneNoteEl = document.getElementById('commPubIncludeOneNote');
      const oneNoteLabel = document.getElementById('commPubIncludeOneNoteLabel');
      if (oneNoteRow) oneNoteRow.classList.toggle('hidden', oneNoteCount === 0);
      if (oneNoteEl) oneNoteEl.checked = oneNoteCount > 0;
      if (oneNoteLabel) {
        oneNoteLabel.textContent = `📝 附带我的 OneNote 思考与做题步骤（已关联 ${oneNoteCount} 题；导为步骤图排在题目下方，分享页可点击放大）`;
      }

      const rightsEl = document.getElementById('commPubRights');
      if (rightsEl) rightsEl.checked = false;
      const statusEl = document.getElementById('commPubStatusLine');
      if (statusEl) {
        statusEl.className = 'hidden rounded-lg px-3 py-2 text-xs';
        statusEl.textContent = '';
      }
      const progCard = document.getElementById('commPubProgressCard');
      if (progCard) progCard.classList.add('hidden');
      const promptEl = document.getElementById('commUploadClosePrompt');
      if (promptEl) promptEl.classList.add('hidden');
      activeCommUploadTaskId = '';
      syncCommPublishButtons();
      syncCommPubPriceState();
      modal.classList.remove('hidden');
      void refreshCommunityAuthStatus(true);
    }

    function setCommPublishStatus(msg, kind = 'info') {
      const statusEl = document.getElementById('commPubStatusLine');
      if (!statusEl) return;
      if (!msg) {
        statusEl.className = 'hidden rounded-lg px-3 py-2 text-xs';
        statusEl.textContent = '';
        return;
      }
      statusEl.textContent = msg;
      statusEl.className = kind === 'error'
        ? 'rounded-lg px-3 py-2 text-xs bg-rose-50 text-rose-700 border border-rose-200'
        : (kind === 'success'
          ? 'rounded-lg px-3 py-2 text-xs bg-emerald-50 text-emerald-700 border border-emerald-200'
          : 'rounded-lg px-3 py-2 text-xs bg-slate-100 text-slate-700 border border-slate-200');
    }

    function syncCommPublishButtons() {
      const task = activeCommUploadTaskId
        ? commUploadTasksList.find(t => t && t.task_id === activeCommUploadTaskId)
        : null;
      const isRunning = Boolean(task && task.status === 'running');
      const btnEl = document.getElementById('commPubSubmitBtn');
      const cancelBtn = document.getElementById('commPubCancelBtn');
      const bgBtn = document.getElementById('commPubBgBtn');
      if (btnEl) {
        btnEl.disabled = isRunning;
        btnEl.classList.toggle('hidden', isRunning);
        btnEl.textContent = '打包并上传';
      }
      if (bgBtn) bgBtn.classList.toggle('hidden', !isRunning);
      if (cancelBtn) {
        cancelBtn.textContent = isRunning ? '取消上传' : '取消';
        cancelBtn.className = isRunning
          ? 'px-3.5 py-1.5 rounded-lg border border-rose-200 bg-rose-50 hover:bg-rose-100 text-xs font-semibold text-rose-700 cursor-pointer'
          : 'px-3.5 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-100 text-xs font-medium text-slate-700 cursor-pointer';
      }
    }

    function dismissCommunityUploadClosePrompt() {
      document.getElementById('commUploadClosePrompt')?.classList.add('hidden');
    }

    function closeCommunityPublishModal(force = false) {
      const modal = document.getElementById('communityPublishModal');
      if (!modal || modal.classList.contains('hidden')) return;
      const task = activeCommUploadTaskId
        ? commUploadTasksList.find(t => t && t.task_id === activeCommUploadTaskId)
        : null;
      if (!force && task && task.status === 'running') {
        const promptEl = document.getElementById('commUploadClosePrompt');
        const descEl = document.getElementById('commUploadClosePromptDesc');
        if (descEl) {
          descEl.textContent = `「${task.title || '题包'}」正在上传（${task.percent || 0}%），点击下方选择处理方式：`;
        }
        if (promptEl) {
          promptEl.classList.remove('hidden');
          return;
        }
      }
      dismissCommunityUploadClosePrompt();
      modal.classList.add('hidden');
    }

    function continueCommunityUploadInBackground() {
      dismissCommunityUploadClosePrompt();
      closeCommunityPublishModal(true);
      renderCommunityUploadIndicators();
      showToast('已转入后台继续打包上传，可在顶部或左下角查看进度', 'info');
    }

    async function cancelCommunityUploadTask(taskId) {
      if (!taskId) return false;
      try {
        const resp = await fetch(`${API_BASE}/api/backup/community-upload/${encodeURIComponent(taskId)}/cancel`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-QB-Request': '1' },
          body: '{}'
        });
        const data = await resp.json().catch(() => ({}));
        if (resp.ok && data.task) {
          const idx = commUploadTasksList.findIndex(t => t && t.task_id === taskId);
          if (idx >= 0) commUploadTasksList[idx] = data.task;
          else commUploadTasksList.unshift(data.task);
        }
        await pollCommunityUploadTasks(true);
        return true;
      } catch (_) {
        return false;
      }
    }

    async function confirmCancelCommunityUploadFromPrompt() {
      const taskId = activeCommUploadTaskId;
      dismissCommunityUploadClosePrompt();
      if (taskId) {
        await cancelCommunityUploadTask(taskId);
      }
      setCommPublishStatus('已取消本次上传。', 'info');
      syncCommPublishButtons();
      closeCommunityPublishModal(true);
      showToast('已取消社区上传', 'info');
    }

    async function handleCommPublishFooterCancel() {
      const task = activeCommUploadTaskId
        ? commUploadTasksList.find(t => t && t.task_id === activeCommUploadTaskId)
        : null;
      if (task && task.status === 'running') {
        await cancelCommunityUploadTask(task.task_id);
        setCommPublishStatus('已取消本次上传。', 'info');
        syncCommPublishButtons();
        showToast('已取消社区上传', 'info');
        return;
      }
      closeCommunityPublishModal(true);
    }

    async function cancelActiveFloatCommunityUpload() {
      const running = activeRunningCommTask();
      if (!running) return;
      await cancelCommunityUploadTask(running.task_id);
      showToast(`已取消上传「${running.title || '题包'}」`, 'info');
    }

    function renderCommPublishTaskState(task) {
      const progCard = document.getElementById('commPubProgressCard');
      const stageEl = document.getElementById('commPubProgressStage');
      const pctEl = document.getElementById('commPubProgressPercent');
      const barEl = document.getElementById('commPubProgressBar');
      const metaEl = document.getElementById('commPubProgressMeta');
      if (!task) {
        if (progCard) progCard.classList.add('hidden');
        syncCommPublishButtons();
        return;
      }
      if (progCard) progCard.classList.remove('hidden');
      const pct = Math.max(0, Math.min(100, Number(task.percent || 0)));
      if (stageEl) stageEl.textContent = task.message || '正在上传…';
      if (pctEl) pctEl.textContent = `${pct}%`;
      if (barEl) barEl.style.width = `${pct}%`;
      if (metaEl) {
        if (task.bytes_total > 0) {
          metaEl.textContent = `${formatUploadBytes(task.bytes_sent)} / ${formatUploadBytes(task.bytes_total)} · 点击右上角 ✕ 可取消或转入后台`;
        } else if (task.status === 'running') {
          metaEl.textContent = '正在准备与压缩题包，点击右上角 ✕ 可取消或转入后台';
        } else if (task.status === 'succeeded') {
          metaEl.textContent = `${task.questions || 0} 题 · ${formatUploadBytes(task.size)}`;
        } else if (task.status === 'cancelled') {
          metaEl.textContent = '已取消上传';
        } else if (task.status === 'failed') {
          metaEl.textContent = task.error || '上传失败';
        }
      }
      if (task.status === 'succeeded') {
        const noteExtra = task.onenote_count > 0 ? `，已附带 ${task.onenote_count} 题 OneNote 步骤图` : '';
        const skipExtra = task.onenote_skipped > 0 ? `（已跳过 ${task.onenote_skipped} 题无效 OneNote 页）` : '';
        const msg = task.pack_status === 'published'
          ? `已发布到资源社区（${task.questions || 0} 题${noteExtra}）${skipExtra}！`
          : `已上传提交审核（${task.questions || 0} 题${noteExtra}）${skipExtra}，审核通过后自动上架。`;
        setCommPublishStatus(msg, 'success');
      } else if (task.status === 'failed') {
        setCommPublishStatus(task.error || '上传社区失败。', 'error');
        if (task.needs_auth) void refreshCommunityAuthStatus(false);
      } else if (task.status === 'cancelled') {
        setCommPublishStatus('已取消本次上传。', 'info');
      }
      syncCommPublishButtons();
    }

    function renderCommunityUploadIndicators() {
      const running = commUploadTasksList.find(t => t && t.status === 'running') || null;
      const modal = document.getElementById('communityPublishModal');
      const modalOpen = Boolean(modal && !modal.classList.contains('hidden'));

      const labelEl = document.getElementById('commUploadToolbarLabel');
      const tbBtn = document.getElementById('btnCommunityUploadCenter');
      if (labelEl && tbBtn) {
        if (running) {
          labelEl.textContent = `${running.percent || 0}%`;
          labelEl.classList.remove('hidden');
          tbBtn.classList.add('bg-emerald-50', 'border-emerald-200', 'text-emerald-700');
          tbBtn.title = `正在上传「${running.title || '题包'}」(${running.percent || 0}%) · 点击查看详情与记录`;
        } else {
          labelEl.classList.add('hidden');
          labelEl.textContent = '';
          tbBtn.classList.remove('bg-emerald-50', 'border-emerald-200', 'text-emerald-700');
          tbBtn.title = `社区上传进度与记录（共 ${commUploadHistoryList.length} 条）`;
        }
      }

      const menuBadge = document.getElementById('menuBadgeUploadCount');
      if (menuBadge) {
        if (running) {
          menuBadge.textContent = `${running.percent || 0}%`;
          menuBadge.classList.remove('hidden');
          menuBadge.classList.add('is-accent');
        } else if (commUploadHistoryList.length > 0) {
          menuBadge.textContent = String(commUploadHistoryList.length);
          menuBadge.classList.remove('hidden', 'is-accent');
        } else {
          menuBadge.classList.add('hidden');
        }
      }

      const floatEl = document.getElementById('eagleUploadFloatingBar');
      if (floatEl) {
        if (running && !modalOpen) {
          floatEl.classList.remove('hidden');
          const tEl = document.getElementById('eagleUploadFloatTitle');
          const pEl = document.getElementById('eagleUploadFloatPct');
          const fEl = document.getElementById('eagleUploadFloatBarFill');
          const sEl = document.getElementById('eagleUploadFloatStage');
          if (tEl) tEl.textContent = running.title || '正在上传题包…';
          if (pEl) pEl.textContent = `${running.percent || 0}%`;
          if (fEl) fEl.style.width = `${Math.max(0, Math.min(100, Number(running.percent || 0)))}%`;
          if (sEl) sEl.textContent = running.message || '后台打包上传中…';
        } else {
          floatEl.classList.add('hidden');
        }
      }

      if (activeCommUploadTaskId) {
        const bound = commUploadTasksList.find(t => t && t.task_id === activeCommUploadTaskId);
        if (bound) renderCommPublishTaskState(bound);
      }

      const centerModal = document.getElementById('communityUploadCenterModal');
      if (centerModal && !centerModal.classList.contains('hidden')) {
        renderCommunityUploadCenterBody();
      }
    }

    function renderCommunityUploadCenterBody() {
      const bodyEl = document.getElementById('communityUploadCenterBody');
      if (!bodyEl) return;
      const runningTasks = commUploadTasksList.filter(t => t && t.status === 'running');
      const parts = [];

      if (runningTasks.length) {
        parts.push(`
          <div class="space-y-2">
            <div class="text-[11px] font-bold text-slate-500 uppercase tracking-wider">正在进行 (${runningTasks.length})</div>
            ${runningTasks.map(t => {
              const pct = Math.max(0, Math.min(100, Number(t.percent || 0)));
              const bytesText = t.bytes_total > 0 ? `${formatUploadBytes(t.bytes_sent)} / ${formatUploadBytes(t.bytes_total)}` : '';
              return `
                <div class="rounded-xl border border-emerald-200 bg-emerald-50/50 p-3 space-y-2">
                  <div class="flex items-center justify-between gap-2">
                    <div class="min-w-0">
                      <div class="font-bold text-slate-900 truncate">${escapeHtml(t.title || '未命名题包')}</div>
                      ${t.source_label ? `<div class="text-[11px] text-slate-500 truncate">${escapeHtml(t.source_label)}</div>` : ''}
                    </div>
                    <span class="font-mono font-bold text-emerald-700 shrink-0">${pct}%</span>
                  </div>
                  <div class="comm-progress-track"><div class="comm-progress-fill" style="width: ${pct}%;"></div></div>
                  <div class="flex items-center justify-between gap-2 text-[11px]">
                    <span class="text-slate-600 truncate">${escapeHtml(t.message || '上传中…')}${bytesText ? ` · ${escapeHtml(bytesText)}` : ''}</span>
                    <button type="button" onclick="cancelCommunityUploadTask('${escapeInlineJsArg(t.task_id)}')" class="px-2.5 py-1 rounded-md border border-rose-200 bg-white hover:bg-rose-50 text-rose-700 font-semibold cursor-pointer shrink-0">取消上传</button>
                  </div>
                </div>
              `;
            }).join('')}
          </div>
        `);
      }

      const statusMeta = (st) => {
        if (st === 'published' || st === 'approved' || st === 'succeeded') return { cls: 'bg-emerald-50 text-emerald-700 border-emerald-200', label: '已上架' };
        if (st === 'pending') return { cls: 'bg-amber-50 text-amber-800 border-amber-200', label: '已提交审核' };
        if (st === 'cancelled') return { cls: 'bg-slate-100 text-slate-600 border-slate-200', label: '已取消' };
        return { cls: 'bg-rose-50 text-rose-700 border-rose-200', label: '上传失败' };
      };

      parts.push(`
        <div class="space-y-2">
          <div class="text-[11px] font-bold text-slate-500 uppercase tracking-wider">上传记录 (${commUploadHistoryList.length})</div>
          ${commUploadHistoryList.length ? commUploadHistoryList.map(rec => {
            const sm = statusMeta(rec.status);
            const metaBits = [];
            if (rec.questions) metaBits.push(`${rec.questions} 题`);
            if (rec.size) metaBits.push(formatUploadBytes(rec.size));
            if (rec.onenote_count) metaBits.push(`含 ${rec.onenote_count} 题 OneNote 笔记`);
            const timeText = formatUploadTime(rec.finished_at || rec.created_at);
            if (timeText) metaBits.push(timeText);
            return `
              <div class="rounded-xl border border-slate-200 bg-white p-3 flex items-start justify-between gap-3">
                <div class="min-w-0 space-y-1 flex-1">
                  <div class="flex items-center gap-2 flex-wrap">
                    <span class="font-semibold text-slate-900 truncate">${escapeHtml(rec.title || '未命名题包')}</span>
                    <span class="px-1.5 py-0.5 rounded border text-[10px] font-semibold ${sm.cls}">${sm.label}</span>
                  </div>
                  ${rec.source_label ? `<div class="text-[11px] text-slate-500 truncate">${escapeHtml(rec.source_label)}</div>` : ''}
                  <div class="text-[11px] text-slate-400">${escapeHtml(metaBits.join(' · ') || '—')}</div>
                  ${rec.error ? `<div class="text-[11px] text-rose-600 break-words">${escapeHtml(rec.error)}</div>` : ''}
                </div>
                <div class="flex items-center gap-1.5 shrink-0">
                  ${rec.url ? `<button type="button" onclick="openExternalCommunityUrl('${escapeInlineJsArg(rec.url)}')" class="px-2.5 py-1 rounded-md border border-emerald-200 bg-emerald-50 hover:bg-emerald-100 text-emerald-700 font-medium cursor-pointer">查看</button>` : ''}
                  <button type="button" onclick="deleteCommunityUploadRecord('${escapeInlineJsArg(rec.id || '')}')" class="px-2 py-1 rounded-md border border-slate-200 bg-white hover:bg-slate-50 text-slate-500 cursor-pointer">删除</button>
                </div>
              </div>
            `;
          }).join('') : `
            <div class="rounded-xl border border-dashed border-slate-200 bg-slate-50/70 py-10 text-center text-slate-400">
              <div class="text-2xl mb-1.5">☁️</div>
              <div>还没有社区上传记录</div>
              <div class="text-[11px] mt-1">在左侧文件夹树或题卡上右键，选择「上传到社区」即可开始分享。</div>
            </div>
          `}
        </div>
      `);

      bodyEl.innerHTML = parts.join('');
    }

    function openCommunityUploadCenter() {
      const modal = document.getElementById('communityUploadCenterModal');
      if (!modal) return;
      modal.classList.remove('hidden');
      renderCommunityUploadCenterBody();
      void pollCommunityUploadTasks(true);
    }

    function closeCommunityUploadCenter() {
      document.getElementById('communityUploadCenterModal')?.classList.add('hidden');
    }

    async function deleteCommunityUploadRecord(recordId) {
      if (!recordId) return;
      try {
        await fetch(`${API_BASE}/api/backup/community-upload/history`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-QB-Request': '1' },
          body: JSON.stringify({ id: recordId })
        });
        await pollCommunityUploadTasks(true);
      } catch (_) {}
    }

    async function clearCommunityUploadHistory() {
      if (!commUploadHistoryList.length) return;
      if (!window.confirm('确认清空社区上传历史记录？（不会删除已上传到社区的题包）')) return;
      try {
        await fetch(`${API_BASE}/api/backup/community-upload/history`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-QB-Request': '1' },
          body: JSON.stringify({ action: 'clear' })
        });
        await pollCommunityUploadTasks(true);
      } catch (_) {}
    }

    async function pollCommunityUploadTasks(once = false) {
      if (typeof fetch !== 'function') return;
      try {
        const resp = await fetch(`${API_BASE}/api/backup/community-upload/tasks`, {
          headers: { 'X-QB-Request': '1' },
          cache: 'no-store'
        });
        if (!resp.ok) return;
        const data = await resp.json().catch(() => ({}));
        commUploadTasksList = Array.isArray(data.tasks) ? data.tasks : [];
        commUploadHistoryList = Array.isArray(data.history) ? data.history : [];

        for (const t of commUploadTasksList) {
          if (!t || !t.task_id) continue;
          if (t.status === 'succeeded' && !_commUploadNotifiedDone.has(t.task_id)) {
            _commUploadNotifiedDone.add(t.task_id);
            const modal = document.getElementById('communityPublishModal');
            const modalClosedOrOther = !modal || modal.classList.contains('hidden') || activeCommUploadTaskId !== t.task_id;
            if (modalClosedOrOther) {
              showToast(`「${t.title || '题包'}」已上传到资源社区（${t.questions || 0} 题）`, 'success');
            } else {
              showToast(`已上传提交（${t.questions || 0} 题）！`, 'success');
            }
          } else if (t.status === 'failed' && !_commUploadNotifiedDone.has(t.task_id)) {
            _commUploadNotifiedDone.add(t.task_id);
            const modal = document.getElementById('communityPublishModal');
            const modalClosedOrOther = !modal || modal.classList.contains('hidden') || activeCommUploadTaskId !== t.task_id;
            if (modalClosedOrOther) {
              showToast(`「${t.title || '题包'}」上传失败：${t.error || '请查看上传记录'}`, 'error');
            }
          }
        }

        renderCommunityUploadIndicators();
      } catch (_) {
      } finally {
        const hasRunning = commUploadTasksList.some(t => t && t.status === 'running');
        clearTimeout(commUploadPollTimer);
        if (hasRunning && !once) {
          commUploadPollTimer = setTimeout(() => { void pollCommunityUploadTasks(false); }, 600);
        } else if (hasRunning && once) {
          commUploadPollTimer = setTimeout(() => { void pollCommunityUploadTasks(false); }, 600);
        }
      }
    }

    async function submitCommunityPublish() {
      if (!communityPublishTarget) return;
      if (communityPublishTarget.mode === 'question' && communityPublishTarget.publicationIds?.length !== 1) {
        setCommPublishStatus('单题分享只能上传一道题，请重新选择。', 'error');
        return;
      }
      const title = (document.getElementById('commPubTitle')?.value || '').trim();
      const stage = (document.getElementById('commPubStage')?.value || '高中').trim();
      const subject = (document.getElementById('commPubSubject')?.value || '数学').trim();
      const year = Number(document.getElementById('commPubYear')?.value || 2026);
      const rawTags = (document.getElementById('commPubTags')?.value || '').trim();
      const tags = rawTags ? rawTags.split(/[,，]/).map(s => s.trim()).filter(Boolean) : [];
      const originality = (document.getElementById('commPubOriginality')?.value || 'compiled').trim();
      const priceYuan = (document.getElementById('commPubPrice')?.value || '0').trim();
      const description = (document.getElementById('commPubDesc')?.value || '').trim();
      const includeOriginals = communityPublishTarget.mode === 'paper' && Boolean(document.getElementById('commPubIncludeOriginals')?.checked);
      const includeOneNoteRow = document.getElementById('commPubIncludeOneNoteRow');
      const includeOneNote = Boolean(includeOneNoteRow && !includeOneNoteRow.classList.contains('hidden') && document.getElementById('commPubIncludeOneNote')?.checked);
      const rightsConfirmed = Boolean(document.getElementById('commPubRights')?.checked);

      if (!title) { setCommPublishStatus('请填写题包标题。', 'error'); return; }
      if (!rightsConfirmed) { setCommPublishStatus('请先勾选版权声明确认。', 'error'); return; }
      setCommPublishStatus('', 'info');

      try {
        const reqPayload = {
          share_kind: communityPublishTarget.mode === 'question' ? 'question' : 'collection',
          title,
          stage,
          subject,
          year,
          tags,
          originality,
          price_yuan: priceYuan,
          description,
          include_originals: includeOriginals,
          include_onenote: includeOneNote,
          rights_confirmed: rightsConfirmed,
          originals_confirmed: includeOriginals,
          source_label: communityPublishTarget.sourceLabel || '',
          site_url: getCommunitySiteUrl()
        };
        if (communityPublishTarget.mode === 'paper') {
          reqPayload.paper_ids = [communityPublishTarget.paperId];
        } else {
          reqPayload.publication_ids = communityPublishTarget.publicationIds;
        }
        const resp = await fetch(`${API_BASE}/api/backup/community-upload/start`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-QB-Request': '1' },
          body: JSON.stringify(reqPayload)
        });
        const body = await resp.json().catch(() => ({}));
        if (resp.status === 401 && body.needs_auth) {
          setCommPublishStatus(body.error || '请先在浏览器完成资源社区授权登录后再点击上传。', 'error');
          void refreshCommunityAuthStatus(false);
          return;
        }
        if (!resp.ok || !body.ok) {
          throw new Error(body.error || '启动上传任务失败，请稍后重试。');
        }
        activeCommUploadTaskId = body.task_id || '';
        if (body.task) {
          commUploadTasksList.unshift(body.task);
          renderCommPublishTaskState(body.task);
          renderCommunityUploadIndicators();
        }
        clearTimeout(commUploadPollTimer);
        commUploadPollTimer = setTimeout(() => { void pollCommunityUploadTasks(false); }, 400);
      } catch (err) {
        setCommPublishStatus(err.message || '上传社区失败。', 'error');
      }
    }

    async function handleProtocolCommunityAuth(payload) {
      await refreshCommunityAuthStatus();
      const name = (payload && (payload.display_name || payload.username)) || communitySessionInfo.display_name || communitySessionInfo.username || '社区账号';
      showToast(`资源社区已授权连接：${name}`, 'success');
    }

    function renderCommunityImportBody(data) {
      const bodyEl = document.getElementById('commImportBody');
      const confirmBtn = document.getElementById('commImportConfirmBtn');
      if (!bodyEl) return;
      const report = data.report || {};
      const titleText = data.title || '社区题包';
      const totalQ = Number(data.questions || 0);
      const totalP = Number(data.papers || 0);
      const added = Number(report.publications_added || report.added_questions || 0);
      const skipped = Number(report.publications_skipped || report.skipped_existing || 0);
      bodyEl.innerHTML = `
        <div class="rounded-xl border border-slate-200 bg-slate-50 p-3 space-y-1.5">
          <div class="font-bold text-slate-900 text-sm">${escapeHtml(titleText)}</div>
          <div class="text-[11px] text-slate-600">包含 ${totalP} 份资料 · ${totalQ} 道题 · 合并模式只增不减，不删原有题库</div>
          ${(added || skipped) ? `<div class="text-[11px] text-emerald-700 font-medium">预计新增 ${added} 题${skipped ? `，自动跳过已存在 ${skipped} 题` : ''}</div>` : ''}
        </div>
        <p class="text-[11px] text-slate-500 leading-relaxed">确认后会自动并入当前题库，导入后可立即在工作台查看并按原文件夹整理。</p>
      `;
      if (confirmBtn) confirmBtn.disabled = false;
    }

    async function handleProtocolImportPack(payload) {
      const url = (payload && payload.url) ? String(payload.url).trim() : '';
      if (!url) return;
      const modal = document.getElementById('communityImportModal');
      const bodyEl = document.getElementById('commImportBody');
      const confirmBtn = document.getElementById('commImportConfirmBtn');
      activeCommunityStagingId = '';
      if (confirmBtn) confirmBtn.disabled = true;
      if (bodyEl) bodyEl.innerHTML = `<p class="text-slate-600">正在下载并核对社区题包「${escapeHtml(payload.title || '题包')}」…</p>`;
      if (modal) modal.classList.remove('hidden');
      try {
        const resp = await fetch(`${API_BASE}/api/backup/fetch-and-inspect`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-QB-Request': '1' },
          body: JSON.stringify({
            url,
            title: payload.title || '',
            pack_id: payload.pack_id || ''
          })
        });
        const data = await resp.json().catch(() => ({}));
        if (!resp.ok) throw new Error(data.error || '未能下载或解析该社区题包');
        activeCommunityStagingId = String(data.staging_id || '');
        renderCommunityImportBody(data);
      } catch (err) {
        if (bodyEl) bodyEl.innerHTML = `<p class="text-rose-600 font-medium">${escapeHtml(err.message || '下载题包失败')}</p>`;
      }
    }

    async function handleLocalZipDropImport(file) {
      if (!file) return;
      const modal = document.getElementById('communityImportModal');
      const bodyEl = document.getElementById('commImportBody');
      const confirmBtn = document.getElementById('commImportConfirmBtn');
      activeCommunityStagingId = '';
      if (confirmBtn) confirmBtn.disabled = true;
      if (bodyEl) bodyEl.innerHTML = `<p class="text-slate-600">正在读取并检查本地题包「${escapeHtml(file.name)}」…</p>`;
      if (modal) modal.classList.remove('hidden');
      try {
        const resp = await fetch(`${API_BASE}/api/backup/inspect`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/zip',
            'X-QB-Request': '1',
            'X-Filename': encodeURIComponent(file.name || 'pack.zip')
          },
          body: file
        });
        const data = await resp.json().catch(() => ({}));
        if (!resp.ok) throw new Error(data.error || '不是有效的题有据题包文件');
        activeCommunityStagingId = String(data.staging_id || '');
        renderCommunityImportBody({ ...data, title: file.name.replace(/\.zip$/i, '') });
      } catch (err) {
        if (bodyEl) bodyEl.innerHTML = `<p class="text-rose-600 font-medium">${escapeHtml(err.message || '读取本地题包失败')}</p>`;
      }
    }

    async function confirmStagedCommunityImport() {
      if (!activeCommunityStagingId) return;
      const confirmBtn = document.getElementById('commImportConfirmBtn');
      if (confirmBtn) { confirmBtn.disabled = true; confirmBtn.textContent = '正在合并…'; }
      try {
        const resp = await fetch(`${API_BASE}/api/backup/import-staged`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-QB-Request': '1' },
          body: JSON.stringify({ staging_id: activeCommunityStagingId })
        });
        const data = await resp.json().catch(() => ({}));
        if (!resp.ok) throw new Error(data.error || '合并题包失败');
        activeCommunityStagingId = '';
        closeCommunityImportModal(true);
        const added = Number((data.report && (data.report.publications_added || data.report.added_questions || data.report['新增题目'])) || 0);
        const cloudHint = data.cloud_folder && data.cloud_folder.folder_name
          ? `，已默认放入「${data.cloud_folder.folder_name}」文件夹`
          : '';
        showToast((added ? `已合并入库：新增 ${added} 道题` : '题包已合并到题库') + cloudHint, 'success');
        if (typeof loadFoldersFromServer === 'function') await loadFoldersFromServer({ rerender: true });
        if (typeof loadInitialLibraryData === 'function') loadInitialLibraryData();
        if (typeof refreshPapersData === 'function') refreshPapersData();
      } catch (err) {
        showToast(err.message || '合并题包失败', 'error');
        if (confirmBtn) { confirmBtn.disabled = false; confirmBtn.textContent = '一键合并入库'; }
      }
    }

    function closeCommunityImportModal(skipDiscard = false) {
      const modal = document.getElementById('communityImportModal');
      if (modal) modal.classList.add('hidden');
      const confirmBtn = document.getElementById('commImportConfirmBtn');
      if (confirmBtn) { confirmBtn.disabled = true; confirmBtn.textContent = '一键合并入库'; }
      if (!skipDiscard && activeCommunityStagingId) {
        const sid = activeCommunityStagingId;
        activeCommunityStagingId = '';
        void fetch(`${API_BASE}/api/backup/discard-staged`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-QB-Request': '1' },
          body: JSON.stringify({ staging_id: sid })
        }).catch(() => {});
      }
    }

    // ================= Eagle 工作台内置偏好与系统设置弹窗 (Ctrl+,) =================
    const eaglePrefsMounted = { general: false, display: false, transfer: false, about: false };
    let eaglePrefsFeatureInit = false;

    const EAGLE_PREF_LEADS = {
      general: '配置整卷自动切题、看图读题和生成答案所用的服务。',
      display: '控制默认导出目录和题面整理显示，改动只影响这台电脑。',
      transfer: '备份打包到本机 data/backups/；导回只增不减，不删原有题库。',
      help: '常用快捷键、工作台使用指南与完整练习入口。',
      about: '查看软件版本、开源代码地址和官网自动更新状态。'
    };

    function switchEaglePrefTab(tabName) {
      const tab = tabName || 'general';
      if (tab !== 'general') window.APISettings?.hideSecrets?.();
      document.querySelectorAll('#eaglePreferencesModal [data-pref-tab]').forEach((btn) => {
        btn.setAttribute('aria-selected', String(btn.getAttribute('data-pref-tab') === tab));
      });
      document.querySelectorAll('#eaglePreferencesModal [data-pref-pane]').forEach((pane) => {
        pane.classList.toggle('hidden', pane.getAttribute('data-pref-pane') !== tab);
      });
      const leadEl = document.getElementById('eaglePrefLead');
      if (leadEl && EAGLE_PREF_LEADS[tab]) {
        leadEl.textContent = EAGLE_PREF_LEADS[tab];
      }
      mountEaglePreferencePane(tab);
    }

    function mountEaglePreferencePane(tab) {
      if (tab === 'general') {
        const host = document.getElementById('eaglePrefCredentialHost');
        if (host && window.APISettings && typeof window.APISettings.mount === 'function') {
          if (!eaglePrefsMounted.general) {
            window.APISettings.mount(host, {
              onSaved: () => {
                if (typeof refreshAiUnverifiedVisibility === 'function') {
                  void refreshAiUnverifiedVisibility();
                }
              }
            });
            eaglePrefsMounted.general = true;
          } else if (typeof window.APISettings.reload === 'function') {
            void window.APISettings.reload();
          }
        }
      } else if (tab === 'display') {
        const exportHost = document.getElementById('eaglePrefExportMount');
        if (exportHost && !eaglePrefsMounted.display && window.ExportSettings && typeof window.ExportSettings.mount === 'function') {
          window.ExportSettings.mount(exportHost);
          eaglePrefsMounted.display = true;
        }
        void loadEaglePrefFeatures();
      } else if (tab === 'transfer') {
        const trHost = document.getElementById('eaglePrefTransferMount');
        if (trHost && window.LibraryTransfer && typeof window.LibraryTransfer.mount === 'function') {
          window.LibraryTransfer.mount(trHost);
          eaglePrefsMounted.transfer = true;
        }
      } else if (tab === 'help') {
        const aiHost = document.getElementById('eaglePrefAiConnectMount');
        if (aiHost && window.AssistantConnect && typeof window.AssistantConnect.mount === 'function') {
          void window.AssistantConnect.mount(aiHost);
        }
      } else if (tab === 'about') {
        void loadEaglePrefAbout();
      }
    }

    async function loadEaglePrefFeatures() {
      const container = document.getElementById('eaglePrefFeatureSwitches');
      if (!container) return;
      if (eaglePrefsFeatureInit) return;
      eaglePrefsFeatureInit = true;
      try {
        const resp = await fetch(`${API_BASE}/api/settings/features`, { cache: 'no-store' });
        const data = await resp.json().catch(() => ({}));
        const items = [
          { key: 'normalize_stem_display', title: '整理题干显示格式', desc: '自动去掉扫描带来的多余空行和生硬换行，不修改原卷和数据库原文。', checked: Boolean(data.normalize_stem_display) },
          { key: 'knowledge_tags_visible', title: '在题卡展示知识点路径', desc: '允许开启/隐藏题库内知识点路径及 AI 核对视图。', checked: Boolean(data.knowledge_tags_visible) },
          { key: 'ai_answer_drafts', title: '允许生成 AI 参考答案初稿', desc: '控制是否在答案解析窗口允许发送模型答题请求（仍需人工核对并保存）。', checked: Boolean(data.ai_answer_drafts) }
        ];
        container.innerHTML = '';
        items.forEach((item) => {
          const row = document.createElement('label');
          row.className = 'settings-switch';
          row.innerHTML = `<span><strong>${escapeHtml(item.title)}</strong><small>${escapeHtml(item.desc)}</small></span><input type="checkbox" role="switch" ${item.checked ? 'checked' : ''}>`;
          const input = row.querySelector('input');
          input.addEventListener('change', async () => {
            try {
              const r = await fetch(`${API_BASE}/api/settings/features`, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json', 'X-QB-Request': '1' },
                body: JSON.stringify({ [item.key]: input.checked })
              });
              if (!r.ok) throw new Error('保存开关失败');
              showToast('设置已保存', 'success');
              if (item.key === 'knowledge_tags_visible' && typeof refreshAiUnverifiedVisibility === 'function') {
                void refreshAiUnverifiedVisibility();
              }
            } catch (err) {
              input.checked = !input.checked;
              showToast(err.message || '保存设置失败', 'error');
            }
          });
          container.appendChild(row);
        });
      } catch (_) {
        eaglePrefsFeatureInit = false;
        container.innerHTML = `<p class="settings-footnote">读取配置开关失败，可点击「检查或刷新」重试。</p>`;
      }
    }

    async function loadEaglePrefAbout() {
      const verEl = document.getElementById('eaglePrefAboutVersion');
      const statusEl = document.getElementById('eaglePrefUpdateStatus');
      const autoBox = document.getElementById('eaglePrefAutoUpdate');
      const checkBtn = document.getElementById('eaglePrefUpdateCheckBtn');
      const installBtn = document.getElementById('eaglePrefUpdateInstallBtn');
      try {
        const resp = await fetch(`${API_BASE}/api/status`, { cache: 'no-store' });
        if (resp.ok) {
          const st = await resp.json();
          if (verEl && st.app_version) verEl.textContent = `题有据 ${st.app_version}`;
        }
      } catch (_) {}
      const controller = getEagleUpdateController();
      if (latestOfficialUpdateInfo) controller.updateLatest(latestOfficialUpdateInfo);
      try { await controller.refresh(); }
      catch (_) { if (statusEl) statusEl.textContent = '暂时无法读取更新状态，重新打开此页可重试。'; }
      if (eaglePrefsMounted.about) return;
      eaglePrefsMounted.about = true;
      try {
        const uResp = await fetch(`${API_BASE}/api/update`, {
          cache: 'no-store',
          headers: { 'X-QB-Request': '1' }
        });
        if (uResp.ok && autoBox) {
          const uData = await uResp.json();
          autoBox.checked = uData.auto_check !== false;
        }
      } catch (_) {}
      if (autoBox) {
        autoBox.addEventListener('change', async () => {
          autoBox.disabled = true;
          try {
            const resp = await fetch(`${API_BASE}/api/update/settings`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', 'X-QB-Request': '1' },
              body: JSON.stringify({ auto_check: autoBox.checked })
            });
            if (!resp.ok) throw new Error('保存失败');
            autoBox.checked = (await resp.json()).auto_check !== false;
          } catch (_) {
            autoBox.checked = !autoBox.checked;
            if (statusEl) statusEl.textContent = '自动检查设置保存失败，请重试。';
          } finally { autoBox.disabled = false; }
        });
      }
      if (checkBtn) checkBtn.addEventListener('click', () => { void controller.check(); });
      if (installBtn) installBtn.addEventListener('click', () => { void triggerOfficialUpdateInstall(); });
    }

    function openEaglePreferencesModal(initialTab = 'general') {
      const modal = document.getElementById('eaglePreferencesModal');
      if (!modal) return;
      modal.classList.remove('hidden');
      switchEaglePrefTab(initialTab || 'general');
    }

    function closeEaglePreferencesModal() {
      window.APISettings?.hideSecrets?.();
      const modal = document.getElementById('eaglePreferencesModal');
      if (modal) modal.classList.add('hidden');
    }

    async function createOneNotePage(qid) {
      const q = questionsData.find(item => item.id === qid);
      if (!q) return;
      // 已关联：只打开原页，绝不再走创建（避免盖掉手写）。
      if (hasQuestionOneNote(q)) {
        await openOneNotePage(qid);
        return;
      }
      if (oneNoteBusyBlocked()) return;
      const token = showOneNoteBusy(qid, ONE_NOTE_CREATE_STEPS);
      try {
        const resp = await fetch(`${API_BASE}/api/library/${qid}/onenote/create`, { method: 'POST' });
        const data = await resp.json();
        if (!data.ok) {
          showToast(data.error || '创建 OneNote 页面失败', 'error');
          return;
        }
        q.onenote = data.onenote;
        refreshOneNoteFilterAndCounts();
        showToast('已打开 OneNote', 'success');
      } catch (err) {
        showToast('创建 OneNote 页面异常: ' + err.message, 'error');
      } finally {
        hideOneNoteBusy(token);
      }
    }

    function renderQuestions() {
      applyFilters();
    }

    /**
     * 刷新 OneNote 相关筛选结果与左侧边栏计数
     */
    function refreshOneNoteFilterAndCounts() {
      applyFilters();
      renderFolderTree();
      renderRightInspector();
    }

    async function executeUnbindOneNotePage(qid) {
      const q = questionsData.find(item => item.id === qid);
      if (!q) return;
      try {
        const resp = await fetch(`${API_BASE}/api/library/${qid}/onenote/unbind`, { method: 'POST' });
        const data = await resp.json();
        if (!data.ok) {
          showToast(data.error || '解绑失败', 'error');
          return;
        }
        delete q.onenote;
        refreshOneNoteFilterAndCounts();
        showToast('已取消 OneNote 笔记关联。', 'info');
      } catch (err) {
        showToast('解绑失败: ' + err.message, 'error');
      }
    }

    async function unbindOneNotePage(qid) {
      const q = questionsData.find(item => item.id === qid);
      if (!q) return;
      if (!window.confirm('取消后题库将不再记录该题与 OneNote 答题页的关联（OneNote 原页面不会被删除）。确定继续吗？')) return;
      await executeUnbindOneNotePage(qid);
    }

    // ================= 试题专属右键/更多操作上下文菜单 (Eagle 风格体验) =================
    const EAGLE_LAST_FOLDER_KEY = 'eagle_last_used_folder_v1';
    const EAGLE_COPIED_TAGS_KEY = 'eagle_copied_tags_v1';
    let copiedQuestionTags = [];
    try {
      const savedTags = localStorage.getItem(EAGLE_COPIED_TAGS_KEY);
      if (savedTags) {
        const parsed = JSON.parse(savedTags);
        if (Array.isArray(parsed)) copiedQuestionTags = parsed;
      }
    } catch (e) {}

    function filterEagleContextMenu(rawKw) {
      const menuEl = document.getElementById('eagleContextMenu');
      if (!menuEl) return;
      const kw = String(rawKw || '').trim().toLowerCase();
      menuEl.querySelectorAll('[data-ctx-item]').forEach(el => {
        // 飞出触发条本身不按字面隐藏；看子项有没有命中。
        if (el.classList.contains('eagle-menu-flyout-trigger')) return;
        const txt = (el.innerText || el.textContent || '').toLowerCase();
        if (!kw || txt.includes(kw)) el.classList.remove('hidden');
        else el.classList.add('hidden');
      });
      menuEl.querySelectorAll('[data-ctx-flyout]').forEach(host => {
        const items = Array.from(host.querySelectorAll('.eagle-menu-flyout [data-ctx-item]'));
        const any = !kw || items.some(el => !el.classList.contains('hidden'));
        host.classList.toggle('hidden', !any);
        const flyout = host.querySelector('.eagle-menu-flyout');
        if (flyout) flyout.classList.toggle('force-open', Boolean(kw) && any);
      });
      menuEl.querySelectorAll('[data-ctx-sep]').forEach(el => {
        if (kw) el.classList.add('hidden');
        else el.classList.remove('hidden');
      });
    }

    const TAG_AGE_OPTIONS = [
      { key: '', label: '不限', shortLabel: '不限' },
      { key: 'within_7d', label: '近 7 天内打标', shortLabel: '近7天' },
      { key: 'within_30d', label: '近 30 天内打标', shortLabel: '近30天' },
      { key: 'older_30d', label: '超过 30 天前打标', shortLabel: '>30天' },
      { key: 'older_90d', label: '超过 90 天前打标', shortLabel: '>90天' },
      { key: 'older_180d', label: '超过半年（180 天）前打标', shortLabel: '>半年' },
      { key: 'older_365d', label: '超过 1 年前打标', shortLabel: '>1年' }
    ];

    function tagAgePresetLabel(preset) {
      const hit = TAG_AGE_OPTIONS.find(opt => opt.key === preset);
      return hit ? hit.label : '';
    }

    function formatTagExactDateTime(isoStr) {
      const ms = Date.parse(String(isoStr || ''));
      if (!Number.isFinite(ms)) return '';
      const d = new Date(ms);
      const pad = (n) => String(n).padStart(2, '0');
      return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
    }

    function formatTagRelativeAndExactTime(isoStr, nowMs = Date.now()) {
      const ms = Date.parse(String(isoStr || ''));
      if (!Number.isFinite(ms)) {
        return { relative: '打标时间未记录', exact: '', ms: 0 };
      }
      const d = new Date(ms);
      const now = new Date(nowMs);
      const pad = (n) => String(n).padStart(2, '0');
      const hhmm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
      const exact = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${hhmm}`;
      const diffMs = Math.max(0, nowMs - ms);
      const diffDays = Math.floor(diffMs / 86400000);
      const sameDay = d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
      const yest = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
      const isYesterday = d.getFullYear() === yest.getFullYear() && d.getMonth() === yest.getMonth() && d.getDate() === yest.getDate();

      let relative = '';
      if (sameDay) {
        if (diffMs < 60000) relative = '刚刚';
        else if (diffMs < 3600000) relative = `${Math.floor(diffMs / 60000)} 分钟前`;
        else relative = `今天 ${hhmm}`;
      } else if (isYesterday) {
        relative = `昨天 ${hhmm}`;
      } else if (diffDays < 30) {
        relative = `${Math.max(1, diffDays)} 天前`;
      } else if (diffDays < 365) {
        const months = Math.max(1, Math.floor(diffDays / 30));
        const remDays = diffDays - months * 30;
        relative = remDays >= 10 ? `${months} 个月 ${remDays} 天前` : `${months} 个月前`;
      } else {
        const years = Math.floor(diffDays / 365);
        const remMonths = Math.floor((diffDays - years * 365) / 30);
        relative = remMonths > 0 ? `${years} 年 ${remMonths} 个月前` : `${years} 年前`;
      }
      return { relative, exact, ms };
    }

    function formatTagSourceLabel(source) {
      const map = {
        human: '人工添加',
        ai_accepted: '人工采纳 AI 建议',
        legacy_human: '旧版人工编辑',
        legacy_unknown: '旧标签待核对'
      };
      return map[String(source || '')] || '人工添加';
    }

    function focusQuestionTagOnly(tagId) {
      hideEagleContextMenu();
      const tid = String(tagId || '');
      if (!tid) return;
      const nodeId = 'tag:' + tid;
      if (typeof folderNodeRegistry !== 'undefined' && folderNodeRegistry.has(nodeId)) {
        applyFolderNode(nodeId);
        return;
      }
      filterState.selectedTagIds = [tid];
      filterState.excludedTagIds = filterState.excludedTagIds.filter(id => id !== tid);
      syncFilterDropdownStates();
      applyFilters();
    }

    /** 仿 Eagle：左键点标签 = 只看库中带这个标签的题（右键仍开菜单）。 */
    function onQuestionTagClick(event, tagId) {
      if (event) {
        event.preventDefault();
        event.stopPropagation();
      }
      const tid = String(tagId || '');
      if (!tid) return;
      const allFlat = (typeof tagGroupsData !== 'undefined' ? tagGroupsData : [])
        .flatMap(g => g.tags || []);
      const fromCatalogue = allFlat.find(t => t && String(t.id) === tid);
      const fromCard = (questionsData || [])
        .flatMap(q => q.tags || [])
        .find(t => t && String(t.id) === tid);
      const name = (fromCatalogue && fromCatalogue.name) || (fromCard && fromCard.name) || '';
      focusQuestionTagOnly(tid);
      showToast(name ? `已筛选标签「${name}」` : '已按该标签筛选', 'success');
    }

    function filterByQuestionTag(tagId, mode) {
      hideEagleContextMenu();
      const tid = String(tagId || '');
      if (!tid) return;
      if (mode === 'exclude') {
        if (!filterState.excludedTagIds.includes(tid)) filterState.excludedTagIds.push(tid);
        filterState.selectedTagIds = filterState.selectedTagIds.filter(id => id !== tid);
      } else {
        if (!filterState.selectedTagIds.includes(tid)) filterState.selectedTagIds.push(tid);
        filterState.excludedTagIds = filterState.excludedTagIds.filter(id => id !== tid);
      }
      syncFilterDropdownStates();
      applyFilters();
    }

    function filterByQuestionTagWithAge(tagId, preset) {
      hideEagleContextMenu();
      const tid = String(tagId || '');
      if (tid) {
        if (!filterState.selectedTagIds.includes(tid)) filterState.selectedTagIds.push(tid);
        filterState.excludedTagIds = filterState.excludedTagIds.filter(id => id !== tid);
      }
      filterState.tagAgePreset = String(preset || '');
      syncFilterDropdownStates();
      applyFilters();
    }

    function sortByQuestionTagTime(tagId, sortMode) {
      hideEagleContextMenu();
      const tid = String(tagId || '');
      const alreadyTargeted = tid && (
        (filterState.selectedTagIds || []).includes(tid) ||
        (filterState.folderTagIds || []).includes(tid)
      );
      if (tid && !alreadyTargeted) {
        filterState.selectedTagIds = [tid];
        filterState.excludedTagIds = filterState.excludedTagIds.filter(id => id !== tid);
      }
      filterState.sortBy = sortMode === 'tagged_asc' ? 'tagged_asc' : 'tagged_desc';
      syncFilterDropdownStates();
      applyFilters();
    }

    async function copyTagNameToClipboard(name) {
      hideEagleContextMenu();
      const text = String(name || '').trim();
      if (!text) return;
      try {
        if (navigator.clipboard && navigator.clipboard.writeText) {
          await navigator.clipboard.writeText(text);
        }
        showToast(`已复制标签「${text}」`, 'success');
      } catch (err) {
        showToast('复制标签名失败：' + (err?.message || err), 'error');
      }
    }

    async function removeTagFromQuestion(qid, tagId) {
      hideEagleContextMenu();
      const targetQ = questionsData.find(item => String(item.id) === String(qid));
      if (!targetQ || !tagId) return;
      const ok = await assignTagsToQuestion(targetQ, [], [tagId]);
      if (ok) showToast('已从本题移除标签', 'success');
    }

    function openQuestionTagContextMenu(e, qid, tagId) {
      if (e) {
        e.preventDefault();
        e.stopPropagation();
      }
      const q = questionsData.find(item => String(item.id) === String(qid));
      if (!q) return;
      const tagObj = (q.tags || []).find(t => t && String(t.id) === String(tagId));
      if (!tagObj) return;

      const menuEl = document.getElementById('eagleContextMenu');
      if (!menuEl) return;

      const timeInfo = formatTagRelativeAndExactTime(tagObj.createdAt);
      const updInfo = tagObj.updatedAt ? formatTagRelativeAndExactTime(tagObj.updatedAt) : null;
      const showUpdated = Boolean(
        updInfo && updInfo.ms && timeInfo.ms && (updInfo.ms - timeInfo.ms > 60000)
      );
      const srcLabel = formatTagSourceLabel(tagObj.source);
      const kindLabel = tagObj.kind === 'method' ? '解题方法' : (tagObj.kind === 'knowledge' ? '知识点' : '标签');
      const dotColor = /^#[0-9a-fA-F]{6}$/.test(String(tagObj.color || '')) ? tagObj.color : '#10b981';
      const safeQid = escapeInlineJsArg(q.id);
      const safeTagId = escapeInlineJsArg(tagObj.id);
      const safeTagName = escapeInlineJsArg(tagObj.name || '');

      const ageItemsHtml = TAG_AGE_OPTIONS.map(opt => {
        const active = (filterState.tagAgePreset || '') === opt.key && (filterState.selectedTagIds || []).includes(tagObj.id);
        const cls = active ? 'bg-emerald-50 text-emerald-800 font-semibold' : 'text-slate-700 hover:bg-slate-100';
        const check = active ? '<span class="text-emerald-600 font-bold text-xs">\u2713</span>' : '';
        return `<div data-ctx-item="1" onclick="filterByQuestionTagWithAge('${safeTagId}', '${opt.key}')" class="flex items-center justify-between px-2.5 py-1.5 rounded cursor-pointer transition-colors ${cls}"><span class="truncate">${escapeHtml(opt.label)}</span>${check}</div>`;
      }).join('');

      const ageFlyout = eagleMenuFlyout({
        icon: '🕒',
        title: '按打标时长筛选',
        current: filterState.tagAgePreset ? (TAG_AGE_OPTIONS.find(o => o.key === filterState.tagAgePreset)?.shortLabel || '') : '',
        itemsHtml: ageItemsHtml
      });

      const sortFlyout = eagleMenuFlyout({
        icon: '↕️',
        title: '按此标签时间排序',
        itemsHtml: `
          <div data-ctx-item="1" onclick="sortByQuestionTagTime('${safeTagId}', 'tagged_desc')" class="flex items-center gap-2 px-2.5 py-1.5 rounded text-slate-700 hover:bg-slate-100 cursor-pointer transition-colors">
            <span class="text-sm shrink-0">🏷️</span><span class="truncate">最新打标优先</span>
          </div>
          <div data-ctx-item="1" onclick="sortByQuestionTagTime('${safeTagId}', 'tagged_asc')" class="flex items-center gap-2 px-2.5 py-1.5 rounded text-slate-700 hover:bg-slate-100 cursor-pointer transition-colors">
            <span class="text-sm shrink-0">⏳</span><span class="truncate">最早打标优先（翻旧账）</span>
          </div>
        `
      });

      menuEl.innerHTML = `
        <div class="px-3 py-2 border-b border-slate-100 bg-slate-50/90 rounded-t-lg space-y-1">
          <div class="flex items-center justify-between gap-2">
            <div class="flex items-center gap-1.5 min-w-0">
              <span class="w-2 h-2 rounded-full shrink-0" style="background:${dotColor}"></span>
              <span class="font-bold text-slate-900 text-xs truncate">${escapeHtml(tagObj.name || '')}</span>
            </div>
            <span class="px-1.5 py-0.5 rounded bg-slate-200/70 text-slate-600 text-[10px] font-medium shrink-0">${kindLabel}</span>
          </div>
          <div id="tagCtxTimestampInfo" class="rounded-md bg-white border border-slate-200/80 px-2 py-1.5 space-y-0.5 select-text">
            <div class="flex items-center justify-between gap-2 text-[11px] font-semibold text-slate-800">
              <span>🕒 ${escapeHtml(timeInfo.ms ? ('打标于 ' + timeInfo.relative) : timeInfo.relative)}</span>
            </div>
            ${timeInfo.exact ? `<div class="text-[10px] text-slate-500 font-mono">${escapeHtml(timeInfo.exact)} · ${escapeHtml(srcLabel)}</div>` : `<div class="text-[10px] text-slate-400">${escapeHtml(srcLabel)}</div>`}
            ${showUpdated ? `<div class="text-[10px] text-slate-400 font-mono">最近更新：${escapeHtml(updInfo.exact)}</div>` : ''}
          </div>
        </div>
        <div class="p-1 space-y-0.5">
          ${treeMenuItem('📂', '只看该标签（含子标签）', `focusQuestionTagOnly('${safeTagId}')`)}
          ${treeMenuItem('🔍', '在当前结果中筛选此标签', `filterByQuestionTag('${safeTagId}', 'select')`)}
          ${treeMenuItem('🚫', '从当前结果排除此标签', `filterByQuestionTag('${safeTagId}', 'exclude')`)}
          ${treeMenuItem('📋', '复制标签名', `copyTagNameToClipboard('${safeTagName}')`)}
          <div data-ctx-sep="1" class="my-1 border-t border-slate-100"></div>
          ${ageFlyout}
          ${sortFlyout}
          <div data-ctx-sep="1" class="my-1 border-t border-slate-100"></div>
          <div data-ctx-item="1" onclick="removeTagFromQuestion('${safeQid}', '${safeTagId}')" class="flex items-center gap-2 px-2.5 py-1.5 rounded text-rose-600 hover:bg-rose-50 cursor-pointer transition-colors font-medium">
            <span class="text-sm shrink-0">✕</span><span class="truncate">从本题移除此标签</span>
          </div>
        </div>
      `;
      positionEagleContextMenu(menuEl, e, 260, 340);
    }

    function questionSortMenuBlock() {
      const modes = [
        ['number', '\u{1F522}', '题号升序'],
        ['year', '\u{1F4C5}', '最新年份优先'],
        ['published_desc', '\u{1F195}', '最近入库优先'],
        ['tagged_desc', '\u{1F3F7}\uFE0F', '最近打标优先'],
        ['tagged_asc', '\u23F3', '最早打标优先'],
        ['difficulty', '\u2B50', '评分由高到低']
      ];
      const current = (modes.find(([mode]) => mode === filterState.sortBy) || modes[0])[2];
      let itemsHtml = '';
      modes.forEach(([mode, icon, label]) => {
        const active = filterState.sortBy === mode;
        const cls = active
          ? 'bg-emerald-50 text-emerald-800 font-semibold'
          : 'text-slate-700 hover:bg-slate-100';
        const check = active ? '<span class="text-emerald-600 font-bold text-xs">\u2713</span>' : '';
        itemsHtml += `<div data-ctx-item="1" onclick="handleSortChange('${mode}')" class="flex items-center justify-between px-2.5 py-1.5 rounded cursor-pointer transition-colors ${cls}"><div class="flex items-center gap-2 min-w-0"><span class="text-sm shrink-0">${icon}</span><span class="truncate">${label}</span></div>${check}</div>`;
      });
      return eagleMenuFlyout({
        icon: '\u2195\uFE0F',
        title: '题目排序',
        current,
        itemsHtml
      });
    }

    function handleQuestionListBlankContextMenu(e) {
      if (!e) return;
      if (e.target && e.target.closest && e.target.closest('[id^="qcard_"]')) return;
      e.preventDefault();
      e.stopPropagation();
      const menuEl = document.getElementById('eagleContextMenu');
      if (!menuEl) return;
      menuEl.innerHTML = `
        <div class="px-3 py-1.5 text-[11px] font-bold text-slate-700 border-b border-slate-100 bg-slate-50/80 rounded-t-lg">列表</div>
        <div class="p-1 space-y-0.5">
          ${questionSortMenuBlock()}
        </div>
      `;
      positionEagleContextMenu(menuEl, e, 240, 220);
    }

    function openQuestionContextMenu(e, qid) {
      if (e) {
        e.preventDefault();
        e.stopPropagation();
      }
      const q = questionsData.find(item => item.id === qid);
      if (!q) return;

      currentActiveQuestionId = qid;
      focusQuestion(qid);

      const menuEl = document.getElementById('eagleContextMenu');
      if (!menuEl) return;

      // 卡片/右侧栏已有按钮的动作不进右键：收藏、试题篮、查看解析、核验证据、
      // OneNote 打开、写名字、贴标签、加文件夹——避免和界面按钮重复。
      const hasOneNote = hasQuestionOneNote(q);
      const hasCopiedTags = Array.isArray(copiedQuestionTags) && copiedQuestionTags.length > 0;

      const copyFlyout = eagleMenuFlyout({
        icon: '📋',
        title: '复制',
        itemsHtml: `
          <div data-ctx-item="1" onclick="copyQuestionImage('${q.id}'); hideEagleContextMenu();" class="flex items-center gap-2 px-2.5 py-1.5 rounded text-slate-700 hover:bg-emerald-50 hover:text-emerald-800 cursor-pointer transition-colors" title="将题目与公式排版为高清图片写入剪贴板 (Ctrl+Shift+C)">
            <span class="text-sm shrink-0">📷</span><span class="truncate font-medium">复制题目图片</span>
          </div>
          <div data-ctx-item="1" onclick="copyQuestionText('${q.id}', 'markdown'); hideEagleContextMenu();" class="flex items-center gap-2 px-2.5 py-1.5 rounded text-slate-700 hover:bg-slate-100 cursor-pointer transition-colors">
            <span class="text-sm shrink-0">📋</span><span class="truncate">复制题目 Markdown</span>
          </div>
          <div data-ctx-item="1" onclick="copyQuestionText('${q.id}', 'with_solution'); hideEagleContextMenu();" class="flex items-center gap-2 px-2.5 py-1.5 rounded text-slate-700 hover:bg-slate-100 cursor-pointer transition-colors">
            <span class="text-sm shrink-0">📝</span><span class="truncate">复制题干 + 参考解析</span>
          </div>
          <div data-ctx-item="1" onclick="copyQuestionTags('${q.id}'); hideEagleContextMenu();" class="flex items-center gap-2 px-2.5 py-1.5 rounded text-slate-700 hover:bg-slate-100 cursor-pointer transition-colors" title="复制标签 (Ctrl+Alt+C)">
            <span class="text-sm shrink-0">🔖</span><span class="truncate">复制标签</span>
          </div>
          <div data-ctx-item="1" onclick="pasteQuestionTags(['${q.id}']); hideEagleContextMenu();" class="flex items-center gap-2 px-2.5 py-1.5 rounded ${hasCopiedTags ? 'text-slate-700 hover:bg-slate-100 cursor-pointer' : 'text-slate-300 cursor-not-allowed'} transition-colors" title="${hasCopiedTags ? '粘贴已复制的 ' + copiedQuestionTags.length + ' 个标签 (Ctrl+Alt+V)' : '请先在任意题目上复制标签'}">
            <span class="text-sm shrink-0">📌</span><span class="truncate">粘贴标签${hasCopiedTags ? ' (' + copiedQuestionTags.length + ')' : ''}</span>
          </div>
        `
      });

      const moreFlyout = eagleMenuFlyout({
        icon: '⋯',
        title: '更多',
        itemsHtml: `
          <div data-ctx-item="1" onclick="openQuickLookModal('${q.id}'); hideEagleContextMenu();" class="flex items-center gap-2 px-2.5 py-1.5 rounded text-slate-700 hover:bg-slate-100 cursor-pointer transition-colors" title="全屏快速审题 (Space)">
            <span class="text-sm shrink-0">🔍</span><span class="truncate">全屏快速审题</span>
          </div>
          <div data-ctx-item="1" onclick="locateQuestionFolderInTree('${q.id}'); hideEagleContextMenu();" class="flex items-center gap-2 px-2.5 py-1.5 rounded text-slate-700 hover:bg-slate-100 cursor-pointer transition-colors">
            <span class="text-sm shrink-0">📍</span><span class="truncate">定位到所属文件夹</span>
          </div>
          ${filterState.userFolderId ? `
          <div data-ctx-item="1" onclick="removeQuestionsFromUserFolder(['${q.id}'], '${filterState.userFolderId}'); hideEagleContextMenu();" class="flex items-center gap-2 px-2.5 py-1.5 rounded text-rose-600 hover:bg-rose-50 cursor-pointer transition-colors">
            <span class="text-sm shrink-0">📤</span><span class="truncate">从当前文件夹移出</span>
          </div>
          ` : ''}
        `
      });

      const menuHtml = `
        <div class="px-3 py-1.5 text-[11px] font-bold text-slate-700 border-b border-slate-100 flex items-center justify-between bg-slate-50/80 rounded-t-lg">
          <span class="truncate max-w-[170px] text-slate-900">${escapeHtml(questionIdentity(q))} · ${escapeHtml(q.questionType)}</span>
          <span class="text-amber-500 font-bold ml-1">${q.difficultyStars > 0 ? '★'.repeat(q.difficultyStars) : ''}</span>
        </div>

        <div class="px-2 pt-1.5 pb-1 border-b border-slate-100 sticky top-0 bg-white/95 backdrop-blur-xs z-10">
          <input
            id="contextMenuSearchInput" aria-label="搜索菜单动作"
            type="text"
            placeholder="🔍 搜索菜单动作..."
            oninput="filterEagleContextMenu(this.value)"
            onclick="event.stopPropagation()"
            onkeydown="event.stopPropagation()"
            class="w-full px-2 py-1 text-[11px] rounded border border-slate-200 bg-slate-50 focus:bg-white focus:border-emerald-500 outline-none"
          >
        </div>

        <div class="p-1 space-y-0.5">
          <div
            data-ctx-item="1"
            onclick="openSolutionEditorForId('${q.id}', { focusField: 'stem' }); hideEagleContextMenu();"
            class="flex items-center gap-2 px-2.5 py-1.5 rounded text-slate-800 hover:bg-emerald-50 cursor-pointer transition-colors font-semibold"
            title="打开统一编辑工作台 (Ctrl+E)"
          >
            <span class="text-sm shrink-0">✏️</span>
            <span class="truncate">编辑</span>
          </div>
          <div
            data-ctx-item="1"
            onclick="openOriginalRecropModal('${q.id}'); hideEagleContextMenu();"
            class="flex items-center gap-2 px-2.5 py-1.5 rounded text-emerald-800 hover:bg-emerald-50 cursor-pointer transition-colors font-semibold"
            title="图片或题目文字少裁了一部分？直接在原卷上重框裁剪或重新 AI 识别 (Ctrl+U)"
          >
            <span class="text-sm shrink-0">✂️</span>
            <span class="truncate">原卷重框与重新识别</span>
          </div>
          ${q.isSourceImage ? `
          <div
            data-ctx-item="1"
            onclick="ocrUpgradeQuestion('${q.id}'); hideEagleContextMenu();"
            class="flex items-center justify-between px-2.5 py-1.5 rounded text-sky-800 hover:bg-sky-50 cursor-pointer transition-colors font-semibold"
            title="提交 AI 识读转为可编辑文字版，原图版保留在版本历史中"
          >
            <div class="flex items-center gap-2 min-w-0">
              <span class="text-sm shrink-0">🤖</span>
              <span class="truncate">AI 识别转文字</span>
            </div>
            <span class="text-[10px] text-sky-600 font-mono shrink-0">升级文字版</span>
          </div>
          ` : ''}
          <div data-ctx-sep="1" class="my-1 border-t border-slate-100"></div>
          ${!hasOneNote ? `
          <div 
            data-ctx-item="1"
            onclick="goOneNote('${q.id}'); hideEagleContextMenu();" 
            class="flex items-center justify-between px-2.5 py-1.5 rounded text-purple-900 bg-purple-50 hover:bg-purple-100 cursor-pointer transition-colors group font-semibold"
            title="自动在 OneNote 中创建该题的推导页并排版"
          >
            <div class="flex items-center gap-2">
              <span class="text-sm">📝</span>
              <span>在 OneNote 中做题</span>
            </div>
            <span class="text-[10px] text-purple-600 font-mono">一键拉起</span>
          </div>
          ` : `
          <div 
            data-ctx-item="1"
            onclick="unbindOneNotePage('${q.id}'); hideEagleContextMenu();" 
            class="flex items-center gap-2 px-2.5 py-1.5 rounded text-rose-600 hover:bg-rose-50 cursor-pointer transition-colors"
            title="取消关联（不删除 OneNote 原页面；打开笔记请点卡片上的 OneNote 按钮）"
          >
            <span class="text-sm">✕</span>
            <span>取消 OneNote 笔记关联</span>
          </div>
          `}
          <div data-ctx-sep="1" class="my-1 border-t border-slate-100"></div>
          ${copyFlyout}
          ${moreFlyout}
          ${questionSortMenuBlock()}
          <div data-ctx-sep="1" class="my-1 border-t border-slate-100"></div>
          <div
            data-ctx-item="1"
            onclick="publishQuestionToCommunity('${q.id}'); hideEagleContextMenu();"
            class="flex items-center gap-2 px-2.5 py-1.5 rounded text-emerald-700 hover:bg-emerald-50 cursor-pointer transition-colors font-medium"
            title="将此题（可选附带 OneNote 思考步骤）压缩打包并上传到资源社区"
          >
            <span class="text-sm">☁️</span>
            <span>分享这一道题…</span>
          </div>
          <div 
            data-ctx-item="1"
            onclick="confirmDeleteQuestions(['${q.id}']); hideEagleContextMenu();" 
            class="flex items-center gap-2 px-2.5 py-1.5 rounded text-rose-600 hover:bg-rose-50 cursor-pointer transition-colors font-medium"
            title="移入回收站 (Delete)"
          >
            <span class="text-sm">🗑️</span>
            <span>移入回收站（从题库下架）</span>
          </div>
        </div>
      `;

      menuEl.innerHTML = menuHtml;
      positionEagleContextMenu(menuEl, e, 270, 360);
    }

    // ---- 左栏文件夹树右键菜单 ----
    // B3 把左栏重写成统一文件夹树时，renderFolderTreeNode() 忘了挂 oncontextmenu，
    // 结果树上任何节点右键都弹浏览器自己的默认菜单。这轮补回来。
    function treeMenuHeader(text) {
      return '<div class="px-2.5 py-1 text-[10px] font-bold text-slate-400 uppercase tracking-wider truncate">' + text + '</div>';
    }

    function treeMenuItem(icon, label, onclick) {
      return '<div data-ctx-item="1" onclick="' + onclick + '" class="flex items-center gap-2 px-2.5 py-1.5 rounded text-slate-700 hover:bg-slate-100 cursor-pointer transition-colors">' +
        '<span class="shrink-0">' + icon + '</span><span class="truncate">' + label + '</span></div>';
    }

    function treeMenuDivider() {
      return '<div class="my-1.5 border-t border-slate-100"></div>';
    }

    function treeNodeSubtreeTagIds(node) {
      const ids = [];
      const walk = (n) => {
        if (n.type === 'tag' && n.tagId) ids.push(n.tagId);
        (n.children || []).forEach(walk);
      };
      walk(node);
      return ids;
    }

    function treeTagToFilter(nodeId, mode) {
      const node = folderNodeRegistry.get(nodeId);
      if (!node) return;
      hideEagleContextMenu();

      // select 只选它自己（标签筛选是 AND 语义，整棵子树一起选必然空集）
      // exclude 是「命中任一即排除」，所以带整棵子树是对的
      const ids = mode === 'exclude' ? treeNodeSubtreeTagIds(node) : (node.tagId ? [node.tagId] : []);
      if (!ids.length) {
        showToast('该文件夹下没有可用的标签', 'error');
        return;
      }

      if (mode === 'exclude') {
        filterState.excludedTagIds = filterState.excludedTagIds.filter(id => !ids.includes(id));
        ids.forEach(id => filterState.excludedTagIds.push(id));
        filterState.selectedTagIds = filterState.selectedTagIds.filter(id => !ids.includes(id));
      } else {
        filterState.selectedTagIds = filterState.selectedTagIds.filter(id => !ids.includes(id));
        ids.forEach(id => filterState.selectedTagIds.push(id));
        filterState.excludedTagIds = filterState.excludedTagIds.filter(id => !ids.includes(id));
      }
      renderTagFilterDropdownList();
      updateFilterPillBadges();
      applyFilters();
      showToast(mode === 'exclude'
        ? '已排除 ' + ids.length + ' 个标签（含子标签）'
        : '已在标签筛选中选中「' + node.label + '」', 'success');
    }

    // 这个标签自身是否真的挂着题。父标签 direct_count = 0，
    // 给它「在标签筛选中选中它」会让用户看到 0 结果，所以只在有题时才给这个菜单项。
    function treeTagHasOwnQuestions(node) {
      if (!node || node.type !== 'tag' || !node.tagId) return false;
      const t = tagCatalogue.find(x => x.id === node.tagId);
      return !!(t && (t.direct_count || 0) > 0);
    }

    function copyTreeNodeLabel(nodeId) {
      const node = folderNodeRegistry.get(nodeId);
      if (!node) return;
      const text = String(node.label || '');
      hideEagleContextMenu();
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(() => showToast('已复制: ' + text, 'success'));
      } else {
        showToast(text, 'info');
      }
    }

    function expandAllFolderNodes() {
      folderNodeRegistry.forEach(node => {
        if (node.children && node.children.length) folderTreeState.expanded.add(node.id);
      });
      writeExpandedFolderNodes();
      renderFolderTree();
      hideEagleContextMenu();
      showToast('已全部展开', 'success');
    }

    function collapseAllFolderNodes() {
      folderTreeState.expanded.clear();
      writeExpandedFolderNodes();
      renderFolderTree();
      hideEagleContextMenu();
      showToast('已全部收起', 'success');
    }

    function setFolderDescendantsExpanded(nodeId, expand) {
      const root = folderNodeRegistry.get(nodeId);
      if (!root || !(root.children || []).length) return;
      const seen = new Set([nodeId]);
      const stack = [...root.children];
      while (stack.length) {
        const node = stack.pop();
        if (!node || seen.has(node.id)) continue;
        seen.add(node.id);
        if (expand && (node.children || []).length) folderTreeState.expanded.add(node.id);
        else if (!expand) folderTreeState.expanded.delete(node.id);
        stack.push(...(node.children || []));
      }
      // 保留被右键的文件夹打开，只操作它下面的各级目录。
      folderTreeState.expanded.add(root.id);
      writeExpandedFolderNodes();
      renderFolderTree();
      hideEagleContextMenu();
      showToast(expand ? '已展开全部子项' : '已收起全部子项', 'success');
    }

    function folderDescendantMenu(nodeId) {
      const node = folderNodeRegistry.get(nodeId);
      if (!node || !(node.children || []).length) return '';
      const kind = node.type === 'tag' || node.sectionKind === 'tags' || node.id === 'group:knowledge' || node.id === 'group:method' ? 'tags'
        : node.type === 'custom' || node.sectionKind === 'custom' ? 'custom' : 'folders';
      const labels = treeExpandCollapseLabels(kind);
      const safeId = escapeInlineJsArg(nodeId);
      return treeMenuItem('📂', labels.expand, "setFolderDescendantsExpanded('" + safeId + "', true)")
        + treeMenuItem('📁', labels.collapse, "setFolderDescendantsExpanded('" + safeId + "', false)");
    }

    function toggleExpandCollapseAllFolders() {
      const expandable = [];
      folderNodeRegistry.forEach(node => {
        if (node.children && node.children.length && node.type !== 'section') expandable.push(node.id);
      });
      const anyCollapsed = expandable.some(id => !folderTreeState.expanded.has(id));
      if (anyCollapsed) {
        folderNodeRegistry.forEach(node => {
          if (node.children && node.children.length) folderTreeState.expanded.add(node.id);
        });
        showToast('已全部展开', 'info');
      } else {
        folderTreeState.expanded.clear();
        folderTreeState.expanded.add('section:folders');
        folderTreeState.expanded.add('section:custom');
        folderTreeState.expanded.add('section:tags');
        showToast('已全部收起', 'info');
      }
      writeExpandedFolderNodes();
      renderFolderTree();
    }

    function syncSidebarsCollapsed(collapsed) {
      const pane = document.getElementById('rightInspectorPane');
      if (!pane) return;
      if (window.innerWidth < INSPECTOR_COLLAPSE_BREAKPOINT) {
        if (collapsed) {
          pane.classList.remove('force-open');
          pane.classList.add('collapsed');
        }
        return;
      }
      pane.classList.remove('force-open');
      pane.classList.toggle('collapsed', !!collapsed);
    }

    function toggleLeftSidebar() {
      const side = document.getElementById('leftFolderSidebar');
      const reopenBtn = document.getElementById('btnReopenLeftSidebar');
      const collapsedMenuBtn = document.getElementById('btnCollapsedAppMenu');
      if (!side) return;
      side.classList.toggle('collapsed');
      const collapsed = side.classList.contains('collapsed');
      syncSidebarsCollapsed(collapsed);
      // 窄屏下开抽屉前先关掉右栏属性浮层：两个浮层一起开会把彼此的出口盖住
      if (!collapsed && window.innerWidth < LEFT_SIDEBAR_NARROW_BREAKPOINT) {
        closeNarrowRightInspectorOverlay();
      }
      [reopenBtn, collapsedMenuBtn].forEach(btn => {
        if (!btn) return;
        if (collapsed) {
          btn.classList.remove('hidden');
          btn.classList.add('inline-flex');
        } else {
          btn.classList.add('hidden');
          btn.classList.remove('inline-flex');
        }
      });
      // 用户手动开合：记住他的选择，窄屏自动收起别再跟他打架
      leftSidebarUserPref = collapsed;
      leftSidebarNarrowAuto = false;
    }

    /**
     * 同步更新左上角 ≡ 主菜单中收纳的专项视图与管理工具计数徽标（单遍扫描，O(N)）
     */
    function updateEagleAppMainMenuCounts() {
      const setTxt = (id, val) => {
        const el = document.getElementById(id);
        if (el) el.innerText = String(val);
      };
      setTxt('menuBadgeTagCount', Array.isArray(tagCatalogue) ? tagCatalogue.length : 0);
      const catSet = typeof buildCategorizedQuestionIdSet === 'function' ? buildCategorizedQuestionIdSet() : null;
      let oneNoteCount = 0;
      let uncategorizedCount = 0;
      let needTagsCount = 0;
      let aiUnverifiedCount = 0;
      for (const q of questionsData) {
        if (!q) continue;
        if (hasQuestionOneNote(q)) oneNoteCount += 1;
        if (catSet) {
          if (!catSet.has(String(q.id))) uncategorizedCount += 1;
        } else if (typeof isQuestionUncategorized === 'function' && isQuestionUncategorized(q.id)) {
          uncategorizedCount += 1;
        }
        if (!q.tags || q.tags.length <= 1 || q.tags.every(t => t.color === 'slate')) needTagsCount += 1;
        if (q.aiAnswer && !q.rawAnalysis) aiUnverifiedCount += 1;
      }
      setTxt('menuBadgeOneNote', oneNoteCount);
      setTxt('menuBadgeUncategorized', uncategorizedCount);
      setTxt('menuBadgeNeedTags', needTagsCount);
      setTxt('menuBadgeRecent', readRecentQuestions().length);
      setTxt('menuBadgeAiUnverified', aiUnverifiedCount);
      const aiBtn = document.getElementById('menuBtnAiUnverified');
      if (aiBtn) {
        if (aiUnverifiedCount > 0) aiBtn.classList.remove('hidden');
        else aiBtn.classList.add('hidden');
      }
      setTxt('menuBadgeTrash', typeof trashTotalCount === 'function' ? trashTotalCount() : 0);

      const menu = document.getElementById('eagleAppMainMenu');
      if (menu && typeof menu.querySelectorAll === 'function') {
        menu.querySelectorAll('[data-menu-node]').forEach(btn => {
          const targetId = btn.getAttribute('data-menu-node');
          const active = folderTreeState && folderTreeState.activeId === targetId;
          btn.classList.toggle('bg-emerald-50', active);
          btn.classList.toggle('text-emerald-800', active);
          btn.classList.toggle('font-semibold', active);
        });
      }
    }

    let _lastEagleMenuAnchorId = '';

    function getVisibleViewportHeight(vpH) {
      let visibleVpH = vpH;
      try {
        const availH = Number(window.screen && window.screen.availHeight);
        const availTop = Number((window.screen && window.screen.availTop) || 0);
        const screenY = Number(window.screenY);
        const outerH = Number(window.outerHeight);
        if (
          Number.isFinite(availH) &&
          availH > 200 &&
          Number.isFinite(screenY) &&
          Number.isFinite(outerH) &&
          outerH >= vpH
        ) {
          const chromeTop = Math.max(0, outerH - vpH - 8);
          const vpTopOnScreen = screenY + chromeTop;
          const workBottom = availTop + availH;
          const workLimit = workBottom - vpTopOnScreen;
          if (Number.isFinite(workLimit) && workLimit >= 180) {
            visibleVpH = Math.min(vpH, workLimit);
          }
        }
      } catch (_) {}
      return visibleVpH;
    }

    function positionEagleAppMainMenu(anchorEl) {
      const menu = document.getElementById('eagleAppMainMenu');
      if (!menu || !menu.style) return;
      const vpW = window.innerWidth || (document.documentElement && document.documentElement.clientWidth) || 1280;
      const vpH = window.innerHeight || (document.documentElement && document.documentElement.clientHeight) || 720;
      const safeVpH = getVisibleViewportHeight(vpH);

      let anchor = anchorEl;
      if (!anchor || (typeof anchor.getBoundingClientRect === 'function' && anchor.getBoundingClientRect().width === 0)) {
        const preferredId = _lastEagleMenuAnchorId;
        const c1 = preferredId ? document.getElementById(preferredId) : null;
        const c2 = document.getElementById('btnCollapsedAppMenu');
        const c3 = document.getElementById('btnEagleAppMenu');
        anchor = [c1, c2, c3].find(el => el && el.getBoundingClientRect && el.getBoundingClientRect().width > 0) || c3 || c2;
      }

      const rawZoom = Number((typeof readEagleUiScale === 'function' ? readEagleUiScale() : 1) || 1);
      const scaleGuess = (Number.isFinite(rawZoom) && rawZoom > 0) ? rawZoom : 1;
      const rect = (anchor && typeof anchor.getBoundingClientRect === 'function') ? anchor.getBoundingClientRect() : null;
      if (anchor && anchor.id) _lastEagleMenuAnchorId = anchor.id;

      menu.style.maxHeight = `${Math.max(160, Math.floor(safeVpH / scaleGuess - 24))}px`;
      const measuredScale = (menu.offsetWidth > 0 && typeof menu.getBoundingClientRect === 'function')
        ? (menu.getBoundingClientRect().width / menu.offsetWidth || scaleGuess)
        : scaleGuess;
      const scale = (Number.isFinite(measuredScale) && measuredScale > 0.2) ? measuredScale : scaleGuess;

      let topVisual = 56 * scale;
      let leftVisual = 8;
      if (rect && (rect.width > 0 || rect.height > 0)) {
        topVisual = rect.bottom + 6;
        leftVisual = rect.left;
      }
      const maxLeftCss = Math.max(8, Math.floor((vpW / scale) - (menu.offsetWidth || 272) - 8));
      const leftCss = Math.max(8, Math.min(Math.round(leftVisual / scale), maxLeftCss));
      const maxTopCss = Math.max(8, Math.floor((safeVpH / scale) - 160));
      const topCss = Math.max(8, Math.min(Math.round(topVisual / scale), maxTopCss));
      menu.style.left = `${leftCss}px`;
      menu.style.top = `${topCss}px`;

      const actualTop = typeof menu.getBoundingClientRect === 'function' ? menu.getBoundingClientRect().top : (topCss * scale);
      const availVisual = Math.max(120, safeVpH - actualTop - 16);
      menu.style.maxHeight = `${Math.max(120, Math.floor(availVisual / scale))}px`;
    }

    async function syncEagleFullscreenLabel() {
      const labelEl = document.getElementById('eagleMenuFullscreenLabel');
      if (!labelEl) return;
      let full = Boolean(document.fullscreenElement);
      try {
        if (window.pywebview?.api?.is_fullscreen) {
          full = Boolean(await window.pywebview.api.is_fullscreen());
        }
      } catch (_) {}
      labelEl.textContent = full ? '退出全屏' : '全屏显示';
    }

    async function toggleAppFullscreen() {
      let full = false;
      try {
        if (window.pywebview?.api?.toggle_fullscreen) {
          full = Boolean(await window.pywebview.api.toggle_fullscreen());
          await syncEagleFullscreenLabel();
          showToast(full ? '已进入全屏，再按 F11 退出' : '已退出全屏');
          return full;
        }
        if (document.fullscreenElement) {
          await document.exitFullscreen();
          full = false;
        } else if (document.documentElement?.requestFullscreen) {
          await document.documentElement.requestFullscreen();
          full = true;
        }
        await syncEagleFullscreenLabel();
        showToast(full ? '已进入全屏，再按 F11 退出' : '已退出全屏');
      } catch (_) {
        showToast('请按 F11 切换全屏显示');
      }
      return full;
    }

    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      const _repositionMenuIfOpen = () => {
        const menu = document.getElementById('eagleAppMainMenu');
        if (menu && !menu.classList.contains('hidden')) {
          positionEagleAppMainMenu();
        }
      };
      window.addEventListener('resize', _repositionMenuIfOpen);
      window.addEventListener('focus', _repositionMenuIfOpen);
      document.addEventListener('fullscreenchange', () => {
        void syncEagleFullscreenLabel();
        _repositionMenuIfOpen();
      });
    }

    function toggleEagleAppMainMenu(e) {
      if (e) {
        e.preventDefault();
        e.stopPropagation();
      }
      hideEagleContextMenu();
      const menu = document.getElementById('eagleAppMainMenu');
      if (!menu) return;
      const willOpen = menu.classList.contains('hidden');
      if (willOpen) {
        updateEagleAppMainMenuCounts();
        void syncEagleFullscreenLabel();
        const anchor = (e && e.currentTarget) || document.getElementById('btnEagleAppMenu');
        menu.classList.remove('hidden');
        positionEagleAppMainMenu(anchor);
      } else {
        menu.classList.add('hidden');
      }
    }

    function hideEagleAppMainMenu() {
      document.getElementById('eagleAppMainMenu')?.classList.add('hidden');
    }

    // ================= Eagle 风格：单题注释 + http:// 链接窗口 + 上次文件夹 / 标签剪贴板 =================
    const EAGLE_ANNOTATIONS_STORAGE_KEY = 'eagle_question_annotations_v1';
    let randomShuffleSeed = Date.now();

    function readQuestionAnnotations() {
      try {
        const raw = localStorage.getItem(EAGLE_ANNOTATIONS_STORAGE_KEY);
        const obj = raw ? JSON.parse(raw) : {};
        return (obj && typeof obj === 'object') ? obj : {};
      } catch (e) { return {}; }
    }

    function writeQuestionAnnotations(mapObj) {
      try {
        localStorage.setItem(EAGLE_ANNOTATIONS_STORAGE_KEY, JSON.stringify(mapObj || {}));
      } catch (e) {}
    }

    function getQuestionAnnotation(qid) {
      if (!qid) return { name: '', note: '', url: '' };
      const map = readQuestionAnnotations();
      const saved = map[String(qid)] || {};
      const q = questionsData.find(x => String(x.id) === String(qid));
      return {
        name: saved.name !== undefined ? String(saved.name) : String((q && q.userName) || ''),
        note: saved.note !== undefined ? String(saved.note) : String((q && q.userNote) || ''),
        url: saved.url !== undefined ? String(saved.url) : String((q && q.userUrl) || '')
      };
    }

    /**
     * 获取题目的自定义显示名称（去除首尾空白）
     * @param {Object|string} qOrId 试题对象或试题 ID
     * @returns {string} 题目名称
     */
    function getQuestionDisplayName(qOrId) {
      const qid = (qOrId && typeof qOrId === 'object') ? qOrId.id : qOrId;
      if (!qid) return '';
      return String(getQuestionAnnotation(qid).name || '').trim();
    }

    function setQuestionAnnotation(qid, data) {
      if (!qid) return;
      const key = String(qid);
      const map = readQuestionAnnotations();
      const prev = getQuestionAnnotation(key);
      const name = data && data.name !== undefined ? String(data.name).trim() : prev.name;
      const note = data && data.note !== undefined ? String(data.note) : prev.note;
      const url = data && data.url !== undefined ? String(data.url).trim() : prev.url;
      if (!name && !note && !url) delete map[key];
      else map[key] = { name, note, url };
      writeQuestionAnnotations(map);
      const q = questionsData.find(x => String(x.id) === key);
      if (q) {
        q.userName = name;
        q.userNote = note;
        q.userUrl = url;
      }
    }

    function updateInspectorUrlActions() {
      const urlEl = document.getElementById('inspectorUrlInput');
      const actEl = document.getElementById('inspectorUrlActions');
      if (!urlEl || !actEl) return;
      const val = String(urlEl.value || '').trim();
      if (val) actEl.classList.remove('hidden');
      else actEl.classList.add('hidden');
    }

    function isInspectorUrlFullySelected(el) {
      if (!el) return false;
      const len = String(el.value || '').length;
      return len > 0 && el.selectionStart === 0 && el.selectionEnd === len;
    }

    // 第一次点进链接框：全选，方便 Ctrl+C；再点一次：取消全选，光标落到点击处。
    function handleInspectorUrlMouseDown(event) {
      const el = event && event.currentTarget;
      if (!el) return;
      if (document.activeElement === el && isInspectorUrlFullySelected(el)) {
        el.dataset.skipSelectAll = '1';
      } else {
        delete el.dataset.skipSelectAll;
      }
    }

    function handleInspectorUrlFocus(event) {
      const el = event && event.target;
      if (!el) return;
      if (el.dataset.skipSelectAll === '1') {
        delete el.dataset.skipSelectAll;
        return;
      }
      const selectNow = () => {
        try { el.select(); } catch (_) {}
      };
      requestAnimationFrame(selectNow);
      // Chrome 会在 focus 后的 mouseup 里把全选冲掉，拦一次即可。
      const onUp = (ev) => {
        ev.preventDefault();
        el.removeEventListener('mouseup', onUp);
      };
      el.addEventListener('mouseup', onUp);
    }

    /**
     * 原地刷新题卡与试题篮中的题目名称展示，避免打断当前输入焦点的全量列表重绘
     * @param {string} qid 试题 ID
     */
    function refreshQuestionCardNameInDom(qid) {
      const q = questionsData.find(x => String(x.id) === String(qid));
      if (!q) return;
      if (typeof eagleVirtualList !== 'undefined' && eagleVirtualList.refreshSingleQuestion(q.id)) {
        // 已由虚拟列表原地替换并更新实测高度与公式缓存
      } else {
        const cardEl = document.getElementById(`qcard_${q.id}`);
        if (cardEl) {
          cardEl.outerHTML = currentViewMode === 'card'
            ? renderSingleQuestionCardHtml(q)
            : renderCompactQuestionRowHtml(q);
          const newCard = document.getElementById(`qcard_${q.id}`);
          if (newCard) triggerKaTeX(newCard);
        }
      }
      if (!document.getElementById('basketExportModal')?.classList.contains('hidden')) {
        renderBasketModalList();
      }
    }

    function saveInspectorNoteAndUrl() {
      const qid = currentActiveQuestionId || (questionsData[0] && questionsData[0].id);
      if (!qid) return;
      const nameEl = document.getElementById('inspectorNameInput');
      const noteEl = document.getElementById('inspectorNoteInput');
      const urlEl = document.getElementById('inspectorUrlInput');
      if (!noteEl || !urlEl) return;
      const prev = getQuestionAnnotation(qid);
      const nextName = nameEl ? String(nameEl.value || '').trim() : prev.name;
      const nextNote = String(noteEl.value || '');
      const nextUrl = String(urlEl.value || '').trim();
      if (prev.name === nextName && prev.note === nextNote && prev.url === nextUrl) return;
      setQuestionAnnotation(qid, { name: nextName, note: nextNote, url: nextUrl });
      if (nameEl && nameEl.value !== nextName) nameEl.value = nextName;
      if (prev.name !== nextName) {
        const titleEl = document.getElementById('inspectorTitle');
        if (titleEl) {
          const heading = inspectorHeading(questionsData.find(x => String(x.id) === String(qid)), nextName);
          titleEl.innerText = heading.text;
          setEagleTip(titleEl, heading.tipTitle, heading.tipBody);
        }
        refreshQuestionCardNameInDom(qid);
      }
      updateInspectorUrlActions();
      if (filterState.keyword) applyFilters();
    }

    /**
     * 在快速审题详情页保存当前题目的名字，并同步右侧检查器与列表卡片
     */
    function saveQuickLookQuestionName() {
      const q = filteredQuestions[quickLookQuestionIndex];
      if (!q) return;
      const qlNameEl = document.getElementById('qlNameInput');
      if (!qlNameEl) return;
      const prev = getQuestionAnnotation(q.id);
      const nextName = String(qlNameEl.value || '').trim();
      if (prev.name === nextName) return;
      setQuestionAnnotation(q.id, { name: nextName });
      if (qlNameEl.value !== nextName) qlNameEl.value = nextName;
      renderRightInspector();
      refreshQuestionCardNameInDom(q.id);
      if (filterState.keyword) applyFilters();
    }

    /**
     * 聚焦目标题目并展开右侧检查器，自动选中题目名称输入框以便直接输入
     * @param {string} qid 试题 ID
     */
    function focusInspectorNameInput(qid) {
      if (qid) focusQuestion(qid);
      const pane = document.getElementById('rightInspectorPane');
      if (pane) {
        const narrow = window.innerWidth < INSPECTOR_COLLAPSE_BREAKPOINT;
        if (narrow && !pane.classList.contains('force-open')) {
          toggleRightInspector();
        } else if (!narrow && pane.classList.contains('collapsed')) {
          toggleRightInspector();
        }
      }
      setTimeout(() => {
        const nameEl = document.getElementById('inspectorNameInput');
        if (nameEl) {
          nameEl.focus();
          if (typeof nameEl.select === 'function') nameEl.select();
        }
      }, 30);
    }

    function normalizeHttpUrl(rawUrl) {
      const trimmed = String(rawUrl || '').trim();
      if (!trimmed) return '';
      if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed)) return trimmed;
      return 'https://' + trimmed;
    }

    function openInspectorUrl() {
      const urlEl = document.getElementById('inspectorUrlInput');
      const raw = urlEl ? urlEl.value : (currentActiveQuestionId ? getQuestionAnnotation(currentActiveQuestionId).url : '');
      const target = normalizeHttpUrl(raw);
      if (!target) {
        showToast('请先输入 http:// 或 https:// 链接', 'info');
        return;
      }
      if (urlEl && urlEl.value.trim() !== target) {
        urlEl.value = target;
        saveInspectorNoteAndUrl();
      }
      window.open(target, '_blank', 'noopener');
    }

    function getLastUsedUserFolder() {
      try {
        const lastId = localStorage.getItem(EAGLE_LAST_FOLDER_KEY);
        if (!lastId) return null;
        if (lastId.startsWith('paper:') || lastId.startsWith('book:')) {
          const docId = lastId.slice(lastId.indexOf(':') + 1);
          const p = papersData.find(x => String(x.id) === String(docId) && (x.published || 0) > 0);
          if (!p) return null;
          const name = (p.materialType || 'exam') === 'book'
            ? parseTextbookTitle(p.name || p.filename).label
            : p.name;
          return { id: lastId, name, isDocFolder: true };
        }
        return readUserFolders().find(x => x.id === lastId) || null;
      } catch (e) { return null; }
    }

    function resolveTargetQuestionIds(qids) {
      if (Array.isArray(qids) && qids.length) {
        return Array.from(new Set(qids.map(String))).filter(Boolean);
      }
      if (selectedQuestionIds.size > 0) return Array.from(selectedQuestionIds);
      return currentActiveQuestionId ? [String(currentActiveQuestionId)] : [];
    }

    function addQuestionsToLastUsedFolder(qids) {
      const targetIds = resolveTargetQuestionIds(qids);
      if (!targetIds.length) {
        showToast('请先选中或聚焦至少一道试题', 'info');
        return 0;
      }
      const lastFolder = getLastUsedUserFolder();
      if (!lastFolder) {
        openFolderPickerForQuestions(targetIds);
        return 0;
      }
      return addQuestionsToFolderTarget(targetIds, lastFolder.id);
    }

    function locateQuestionFolderInTree(qid) {
      const q = questionsData.find(x => String(x.id) === String(qid));
      if (!q) {
        showToast('未找到该试题', 'info');
        return false;
      }
      let targetNodeId = '';
      let targetLabel = q.source || '';
      const overrides = typeof readDocFolderOverrides === 'function' ? readDocFolderOverrides() : {};
      const matchedDoc = papersData.find(p => (p.published || 0) > 0 && isQuestionInDocFolder(q, p.id, overrides));
      if (matchedDoc) {
        const isBook = (matchedDoc.materialType || 'exam') === 'book';
        if (isBook && typeof resolveQuestionTextbookLeafInfo === 'function' && typeof navigateToInspectorBookTarget === 'function') {
          const leafInfo = resolveQuestionTextbookLeafInfo(q, matchedDoc);
          navigateToInspectorBookTarget(matchedDoc.id, leafInfo.chapterKey, leafInfo.sectionName);
          showToast(`已定位至「${leafInfo.leafLabel}」`, 'success');
          return true;
        }
        targetNodeId = (isBook ? 'book:' : 'paper:') + matchedDoc.id;
        targetLabel = isBook ? parseTextbookTitle(matchedDoc.name || matchedDoc.filename).label : matchedDoc.name;
      } else {
        const uf = readUserFolders().find(f => Array.isArray(f.questionIds) && f.questionIds.some(x => String(x) === String(q.id)));
        if (uf) {
          targetNodeId = 'userfolder:' + uf.id;
          targetLabel = uf.name;
        }
      }
      if (!targetNodeId) {
        showToast('未找到该题所属文件夹', 'info');
        return false;
      }
      if (folderTreeState.search) {
        folderTreeState.search = '';
        const searchEl = document.getElementById('treeSearchInput');
        if (searchEl) searchEl.value = '';
      }
      if (typeof expandFolderAncestors === 'function') expandFolderAncestors(targetNodeId);
      renderFolderTree();
      if (folderNodeRegistry.has(targetNodeId)) {
        applyFolderNode(targetNodeId);
        if (typeof revealFolderNodeInLeftTree === 'function') revealFolderNodeInLeftTree(targetNodeId);
        showToast(`已定位至「${targetLabel}」`, 'success');
        return true;
      }
      showToast('左侧目录中未找到对应文件夹节点', 'info');
      return false;
    }

    function copyQuestionTags(qid) {
      const q = questionsData.find(x => String(x.id) === String(qid || currentActiveQuestionId));
      if (!q) {
        showToast('请先选中要复制标签的试题', 'info');
        return [];
      }
      copiedQuestionTags = (q.tags || []).map(t => ({ ...t }));
      try { localStorage.setItem(EAGLE_COPIED_TAGS_KEY, JSON.stringify(copiedQuestionTags)); } catch (e) {}
      showToast(`已复制 ${copiedQuestionTags.length} 个标签`, copiedQuestionTags.length ? 'success' : 'info');
      return copiedQuestionTags;
    }

    async function pasteQuestionTags(qids) {
      const targetIds = resolveTargetQuestionIds(qids);
      if (!targetIds.length) {
        showToast('请先选中要粘贴标签的试题', 'info');
        return 0;
      }
      if (!Array.isArray(copiedQuestionTags) || !copiedQuestionTags.length) {
        showToast('剪贴板中暂无已复制的标签', 'info');
        return 0;
      }
      let updatedQuestions = 0;
      for (const tid of targetIds) {
        const q = questionsData.find(x => String(x.id) === String(tid));
        if (!q) continue;
        const existingIds = new Set((q.tags || []).map(t => t.id));
        const toAdd = copiedQuestionTags.filter(t => t && t.id && !existingIds.has(t.id));
        if (!toAdd.length) continue;
        q.tags = (q.tags || []).concat(toAdd.map(t => ({ ...t })));
        updatedQuestions++;
        if (typeof assignTagsToQuestion === 'function') {
          await assignTagsToQuestion(q, toAdd.map(t => t.id), []);
        }
      }
      renderRightInspector();
      renderFolderTree();
      applyFilters();
      showToast(
        updatedQuestions > 0
          ? `已将标签粘贴到 ${updatedQuestions} 道试题`
          : '目标试题已包含全部所复制标签',
        updatedQuestions > 0 ? 'success' : 'info'
      );
      return updatedQuestions;
    }

    function buildCategorizedQuestionIdSet(preloadedFolders, preloadedOverrides) {
      const folders = preloadedFolders || (typeof readUserFoldersCached === 'function' ? readUserFoldersCached() : readUserFolders());
      const overrides = preloadedOverrides || (typeof readDocFolderOverridesCached === 'function' ? readDocFolderOverridesCached() : readDocFolderOverrides());
      const catSet = new Set();
      for (const f of folders) {
        if (f._qidSet) {
          f._qidSet.forEach(id => catSet.add(id));
        } else if (Array.isArray(f.questionIds)) {
          for (const x of f.questionIds) catSet.add(String(x));
        }
      }
      const publishedDocIds = new Set();
      for (const p of papersData) {
        if (p && (p.published || 0) > 0) publishedDocIds.add(String(p.id));
      }
      for (const docId of Object.keys(overrides)) {
        if (!publishedDocIds.has(docId)) continue;
        const ov = overrides[docId];
        if (ov && Array.isArray(ov.added)) {
          for (const id of ov.added) catSet.add(String(id));
        }
      }
      for (const q of questionsData) {
        if (!q || !q.documentId) continue;
        const idStr = String(q.id);
        if (catSet.has(idStr)) continue;
        const ov = overrides[String(q.documentId)];
        const isRemoved = ov && (ov._removedSet ? ov._removedSet.has(idStr) : (Array.isArray(ov.removed) && ov.removed.includes(idStr)));
        if (!isRemoved) catSet.add(idStr);
      }
      return catSet;
    }

    function isQuestionUncategorized(qid, prebuiltCatSet) {
      const idStr = String(qid);
      if (prebuiltCatSet) return !prebuiltCatSet.has(idStr);
      const folders = typeof readUserFoldersCached === 'function' ? readUserFoldersCached() : readUserFolders();
      for (const f of folders) {
        if (f._qidSet ? f._qidSet.has(idStr) : (Array.isArray(f.questionIds) && f.questionIds.some(x => String(x) === idStr))) {
          return false;
        }
      }
      const q = questionsData.find(x => String(x.id) === idStr);
      if (q) {
        const overrides = typeof readDocFolderOverridesCached === 'function'
          ? readDocFolderOverridesCached()
          : (typeof readDocFolderOverrides === 'function' ? readDocFolderOverrides() : {});
        for (const p of papersData) {
          if ((p.published || 0) > 0 && isQuestionInDocFolder(q, p.id, overrides)) {
            return false;
          }
        }
        // 兜底：若题目带 documentId 但对应试卷信息尚未载入且未被手动移出，则不视为未分类
        if (q.documentId) {
          const ov = overrides[String(q.documentId)];
          const isRemoved = ov && (ov._removedSet ? ov._removedSet.has(idStr) : (Array.isArray(ov.removed) && ov.removed.includes(idStr)));
          if (!isRemoved) return false;
        }
      }
      return true;
    }

    function renameCustomSmartFolder(customId) {
      beginInlineTreeRename('custom:' + customId);
    }

    function deleteCustomSmartFolder(customId) {
      hideEagleContextMenu();
      confirmDeleteCustomSmartFolder(customId);
    }

    function treeExpandCollapseLabels(kind) {
      // 标签树说「子标签」；文件夹树才说「子文件夹」。别混用。
      if (kind === 'tags') {
        return { expand: '展开全部子标签', collapse: '收起全部子标签' };
      }
      if (kind === 'custom') {
        return { expand: '展开全部', collapse: '收起全部' };
      }
      return { expand: '展开全部子文件夹', collapse: '收起全部子文件夹' };
    }

    function treeSortModeOptions() {
      return [
        ['time_desc', '\u{1F552}', '按创建时间 (新\u2192旧)'],
        ['time_asc', '\u{1F4C5}', '按创建时间 (旧\u2192新)'],
        ['name', '\u{1F520}', '按名称升序 (A-Z)'],
        ['count_desc', '\u{1F4CA}', '按包含试题数 (多到少)'],
        ['manual', '\u{1F4CC}', '手动排序 (拖拽位置)']
      ];
    }

    /**
     * 判断指定树节点是否处于教材默认章节序（未显式覆写排序模式）
     * @param {string|null} targetNodeId 排序目标节点 ID
     * @returns {boolean} 是否为教材默认章节序
     */
    function isBookNaturalSortDefault(targetNodeId) {
      if (!targetNodeId) return false;
      const id = String(targetNodeId);
      if (!id.startsWith('book:') && !id.startsWith('bookchap:')) return false;
      if (getExplicitFolderSortMode(id)) return false;
      if (id.startsWith('bookchap:')) {
        const parts = id.split(':');
        if (parts[1] && getExplicitFolderSortMode('book:' + parts[1])) return false;
      }
      return true;
    }

    /**
     * 根据右键点击的树节点解析实际排序目标（有子项则排自身子文件夹，叶节点则排所在父容器）
     * @param {string|null} nodeId 被右键点击的节点 ID
     * @returns {string|null} 目标容器节点 ID；null 表示全局默认
     */
    function resolveContextSortTargetId(nodeId) {
      if (!nodeId) return null;
      const node = folderNodeRegistry.get(nodeId);
      if (!node) return null;
      if (node.type === 'section' || node.type === 'group' || node.type === 'bookchapter') {
        return node.id;
      }
      if (node.type === 'booksection') {
        return (typeof folderParentRegistry !== 'undefined' && folderParentRegistry.get(node.id)) || null;
      }
      if (
        node.type === 'paper' ||
        node.type === 'book' ||
        node.type === 'userfolder' ||
        node.type === 'tag' ||
        node.type === 'custom'
      ) {
        if (Array.isArray(node.children) && node.children.length > 0) return node.id;
        return (typeof folderParentRegistry !== 'undefined' && folderParentRegistry.get(node.id)) || null;
      }
      return null;
    }

    function treeSortCurrentLabel(targetNodeId = activeContextMenuSortTargetId) {
      if (isBookNaturalSortDefault(targetNodeId)) return '默认章节序';
      const activeMode = targetNodeId ? resolveFolderSortMode(targetNodeId) : currentPaperSort;
      const hit = treeSortModeOptions().find(([mode]) => mode === activeMode);
      return hit ? hit[2] : '排序方式';
    }

    function eagleMenuFlyout({ icon, title, current, itemsHtml }) {
      // 全站右键共用：主菜单只留一行，选项悬停再飞出。
      return (
        '<div class="eagle-menu-flyout-host" data-ctx-flyout="1" onmouseenter="orientEagleMenuFlyout(this)">' +
          '<div class="eagle-menu-flyout-trigger" tabindex="0" data-ctx-item="1">' +
            '<div class="flex items-center gap-2 min-w-0">' +
              (icon ? `<span class="shrink-0">${icon}</span>` : '') +
              `<span class="truncate">${escapeHtml(title || '')}</span>` +
            '</div>' +
            '<span class="flex items-center gap-1 shrink-0 text-[10px] text-slate-400">' +
              (current ? `<span class="max-w-[7.5rem] truncate">${escapeHtml(current)}</span>` : '') +
              '<span aria-hidden="true">\u25B8</span>' +
            '</span>' +
          '</div>' +
          `<div class="eagle-menu-flyout space-y-0.5">${itemsHtml || ''}</div>` +
        '</div>'
      );
    }

    function treeSortMenuBlock(targetNodeId = activeContextMenuSortTargetId) {
      const modes = treeSortModeOptions();
      const explicit = targetNodeId ? getExplicitFolderSortMode(targetNodeId) : null;
      const bookNatural = isBookNaturalSortDefault(targetNodeId);
      const activeMode = bookNatural ? null : (targetNodeId ? resolveFolderSortMode(targetNodeId) : currentPaperSort);
      const safeTarget = targetNodeId ? escapeInlineJsArg(targetNodeId) : '';
      let itemsHtml = '';
      modes.forEach(([mode, icon, label]) => {
        const active = activeMode === mode;
        const cls = active
          ? 'bg-emerald-50 text-emerald-800 font-semibold'
          : 'text-slate-700 hover:bg-slate-100';
        const check = active ? '<span class="text-emerald-600 font-bold text-xs">\u2713</span>' : '';
        const clickFn = targetNodeId
          ? `setFolderSortMode('${safeTarget}', '${mode}')`
          : `setPaperSortMode('${mode}')`;
        itemsHtml += `<div data-ctx-item="1" onclick="${clickFn}" class="flex items-center justify-between px-2.5 py-1.5 rounded cursor-pointer transition-colors ${cls}"><div class="flex items-center gap-2 min-w-0"><span class="text-xs shrink-0">${icon}</span><span class="truncate">${label}</span></div>${check}</div>`;
      });
      if (targetNodeId && explicit) {
        const resetLabel = (String(targetNodeId).startsWith('book:') || String(targetNodeId).startsWith('bookchap:'))
          ? '恢复默认章节序'
          : '跟随全局默认';
        itemsHtml += treeMenuDivider();
        itemsHtml += `<div data-ctx-item="1" onclick="clearFolderSortMode('${safeTarget}')" class="flex items-center gap-2 px-2.5 py-1.5 rounded cursor-pointer transition-colors text-slate-600 hover:bg-slate-100"><span class="text-xs shrink-0">↩️</span><span class="truncate">${resetLabel}</span></div>`;
      }
      return eagleMenuFlyout({
        icon: '\u2195\uFE0F',
        title: '排序方式',
        current: treeSortCurrentLabel(targetNodeId),
        itemsHtml
      });
    }

    function orientEagleMenuFlyout(host) {
      const flyout = host && host.querySelector('.eagle-menu-flyout');
      if (!flyout) return;
      flyout.classList.remove('open-left');
      const rect = host.getBoundingClientRect();
      const need = 220;
      if (rect.right + need > window.innerWidth - 8) {
        flyout.classList.add('open-left');
      }
    }

    function handleFolderTreeBlankContextMenu(e) {
      if (!e) return;
      // 点在具体节点上时走节点自己的菜单，空白处才弹全局菜单
      if (e.target && e.target.closest && e.target.closest('[oncontextmenu*="handleFolderTreeContextMenu"]')) return;
      e.preventDefault();
      e.stopPropagation();
      const menuEl = document.getElementById('eagleContextMenu');
      if (!menuEl) return;
      activeContextMenuSortTargetId = null;
      let html = treeMenuHeader('文件夹树');
      html += '<div class="space-y-0.5">';
      html += treeMenuItem('\u{2795}', '新建根文件夹', 'createUserFolder(null)');
      html += treeMenuItem('\u{1F4C2}', '展开全部', 'expandAllFolderNodes()');
      html += treeMenuItem('\u{1F4C1}', '收起全部', 'collapseAllFolderNodes()');
      html += '</div>';
      html += treeMenuDivider();
      html += treeSortMenuBlock();
      html += treeMenuDivider();
      html += treeMenuItem('\u{1F504}', '刷新项目数据', 'refreshPapersData(); hideEagleContextMenu();');
      menuEl.innerHTML = html;
      positionEagleContextMenu(menuEl, e, 260, 360);
    }

    function handleFolderTreeContextMenu(e, nodeId) {
      if (e) {
        e.preventDefault();
        e.stopPropagation();
      }
      const node = folderNodeRegistry.get(nodeId);
      if (!node || node.type === 'hint') return;

      // 试卷 / 教材节点直接复用现成菜单（新建子文件夹/重命名/仅看该项目/移入回收站全都有）
      if (node.type === 'paper' || node.type === 'book') {
        openEagleContextMenu(e, 'tree', node.paperId);
        return;
      }

      const menuEl = document.getElementById('eagleContextMenu');
      if (!menuEl) return;

      activeContextMenuSortTargetId = resolveContextSortTargetId(nodeId);

      let html = '';
      if (node.type === 'trash') {
        html += treeMenuHeader('🗑️ 回收站');
        html += '<div class="space-y-0.5">';
        html += treeMenuItem('\u{1F4C2}', '打开回收站', "openRecycleBinView(); hideEagleContextMenu();");
        if (trashTotalCount() > 0) {
          html += treeMenuItem('\u{1F5D1}\u{FE0F}', '清空回收站（永久删除）', "hideEagleContextMenu(); confirmEmptyRecycleBin();");
        }
        html += '</div>';
      } else if (node.type === 'tag') {
        const safeTagId = escapeInlineJsArg(node.tagId);
        let filterItems = '';
        if (treeTagHasOwnQuestions(node)) {
          filterItems += treeMenuItem('\u{1F516}', '在标签筛选中选中它', "treeTagToFilter('" + nodeId + "','select')");
        }
        filterItems += treeMenuItem('\u{1F6AB}', '从当前结果排除（含子标签）', "treeTagToFilter('" + nodeId + "','exclude')");
        const manageFlyout = eagleMenuFlyout({
          icon: '\u2699\uFE0F',
          title: '管理',
          itemsHtml: [
            treeMenuItem('\u{1F517}', '设为多父…', "promptAddParentForTag('" + safeTagId + "')"),
            treeMenuItem('\u{1F4CB}', '复制标签名', "copyTreeNodeLabel('" + nodeId + "')")
          ].join('')
        });
        const filterFlyout = eagleMenuFlyout({
          icon: '\u{1F50D}',
          title: '筛选',
          itemsHtml: filterItems
        });
        html += treeMenuHeader('标签：' + escapeHtml(node.label));
        html += '<div class="space-y-0.5">';
        html += treeMenuItem('\u{1F4C2}', '只看该标签（含子标签）', "applyFolderNode('" + nodeId + "'); hideEagleContextMenu();");
        html += treeMenuItem('\u{2795}', '新建子标签', "promptCreateTreeTag('" + safeTagId + "', '" + escapeInlineJsArg(node.tagKind || '') + "')");
        html += treeMenuItem('\u{270F}\u{FE0F}', '重命名', "beginInlineTreeRename('" + nodeId + "')");
        html += filterFlyout;
        html += manageFlyout;
        html += treeMenuItem('\u{1F5D1}\u{FE0F}', '删除标签…', "confirmDeleteTreeTag('" + safeTagId + "')");
        html += '</div>';
        html += treeMenuDivider();
        html += treeSortMenuBlock();
      } else if (node.type === 'userfolder') {
        const ufDepth = getFolderParentDepth(node.folderId, readUserFolders(), false);
        const moreItems = [];
        if (ufDepth < MAX_FOLDER_DEPTH) {
          moreItems.push(treeMenuItem('\u{2795}', '新建子文件夹', "createUserFolder('" + escapeInlineJsArg(node.folderId) + "')"));
        }
        moreItems.push(treeMenuItem('\u{1F4E6}', '移动到...', "openFolderPickerForMove('user', '" + escapeInlineJsArg(node.folderId) + "')"));
        html += treeMenuHeader('文件夹：' + escapeHtml(node.label));
        html += '<div class="space-y-0.5">';
        html += treeMenuItem('\u{1F441}', '查看此文件夹', "applyFolderNode('" + nodeId + "'); hideEagleContextMenu();");
        html += treeMenuItem('\u{270F}\u{FE0F}', '重命名', "renameUserFolder('" + escapeInlineJsArg(node.folderId) + "')");
        html += treeMenuItem('☁️', '上传到资源社区…', "publishUserFolderToCommunity('" + escapeInlineJsArg(node.folderId) + "'); hideEagleContextMenu();");
        if (ufDepth >= MAX_FOLDER_DEPTH) {
          html += `<div class="flex items-center gap-2 px-2 py-1 text-[11px] text-slate-400 cursor-not-allowed select-none"><span>🚫</span><span>已达最多 ${MAX_FOLDER_DEPTH} 层上限</span></div>`;
        }
        html += eagleMenuFlyout({ icon: '\u22EF', title: '更多', itemsHtml: moreItems.join('') });
        html += treeMenuItem('\u{1F5D1}\u{FE0F}', '删除（移入回收站）...', "hideEagleContextMenu(); confirmDeleteUserFolder('" + escapeInlineJsArg(node.folderId) + "')");
        html += '</div>';
        html += treeMenuDivider();
        html += treeSortMenuBlock();
      } else if (node.type === 'custom') {
        const csfDepth = getFolderParentDepth(node.customId, readCustomSmartFolders(), true);
        const moreItems = [];
        if (csfDepth < MAX_FOLDER_DEPTH) {
          moreItems.push(treeMenuItem('\u{2795}', '新建子智能文件夹（保存当前筛选）', "saveCurrentAsSmartFolder('" + escapeInlineJsArg(node.customId) + "')"));
        }
        moreItems.push(treeMenuItem('\u{1F4BE}', '用当前筛选条件覆盖', "overwriteCustomSmartFolder('" + escapeInlineJsArg(node.customId) + "')"));
        moreItems.push(treeMenuItem('\u{1F4E6}', '移动到...', "openFolderPickerForMove('custom', '" + escapeInlineJsArg(node.customId) + "')"));
        html += treeMenuHeader('智能文件夹：' + escapeHtml(node.label));
        html += '<div class="space-y-0.5">';
        html += treeMenuItem('\u{1F441}', '设为当前视图', "applyFolderNode('" + nodeId + "'); hideEagleContextMenu();");
        html += treeMenuItem('\u{270F}\u{FE0F}', '重命名此智能文件夹', "renameCustomSmartFolder('" + escapeInlineJsArg(node.customId) + "')");
        if (csfDepth >= MAX_FOLDER_DEPTH) {
          html += `<div class="flex items-center gap-2 px-2 py-1 text-[11px] text-slate-400 cursor-not-allowed select-none"><span>🚫</span><span>已达最多 ${MAX_FOLDER_DEPTH} 层上限</span></div>`;
        }
        html += eagleMenuFlyout({ icon: '\u22EF', title: '更多', itemsHtml: moreItems.join('') });
        html += treeMenuItem('\u{1F5D1}\u{FE0F}', '删除（移入回收站）...', "hideEagleContextMenu(); confirmDeleteCustomSmartFolder('" + escapeInlineJsArg(node.customId) + "')");
        html += '</div>';
        html += treeMenuDivider();
        html += treeSortMenuBlock();
      } else if (node.type === 'section') {
        html += treeMenuHeader('分组：' + escapeHtml(node.label));
        html += '<div class="space-y-0.5">';
        if (node.sectionKind === 'folders') {
          html += treeMenuItem('\u{2795}', '新建根文件夹', 'createUserFolder(null)');
        } else if (node.sectionKind === 'custom') {
          html += treeMenuItem('\u{2795}', '保存当前筛选为智能文件夹', 'saveCurrentAsSmartFolder(null)');
        } else if (node.sectionKind === 'tags') {
          html += treeMenuItem('\u{2795}', '新建顶级标签', 'promptCreateTreeTag(null, null)');
          html += treeMenuItem('\u{1F4CB}', '打开标签管理', 'openTagManagerModal(); hideEagleContextMenu();');
        }
        html += '</div>';
        if (node.sectionKind === 'folders' || node.sectionKind === 'papers' || node.sectionKind === 'books' || node.sectionKind === 'tags' || node.sectionKind === 'custom') {
          html += treeMenuDivider();
          html += treeSortMenuBlock();
        }
      } else if (node.type === 'smart') {
        html += treeMenuHeader('智能视图：' + escapeHtml(node.label));
        html += '<div class="space-y-0.5">';
        html += treeMenuItem('\u{1F441}', '设为当前视图', "applyFolderNode('" + nodeId + "'); hideEagleContextMenu();");
        html += '</div>';
      } else if (node.type === 'bookchapter') {
        const safeNodeArg = escapeInlineJsArg(nodeId);
        html += treeMenuHeader('章节：' + escapeHtml(node.label));
        html += '<div class="space-y-0.5">';
        html += treeMenuItem('\u{1F441}', '查看此章节', "applyFolderNode('" + safeNodeArg + "'); hideEagleContextMenu();");
        html += '</div>';
        html += treeMenuDivider();
        html += treeSortMenuBlock();
      } else if (node.type === 'booksection') {
        const safeNodeArg = escapeInlineJsArg(nodeId);
        html += treeMenuHeader('小节：' + escapeHtml(node.label));
        html += '<div class="space-y-0.5">';
        html += treeMenuItem('\u{1F441}', '查看此小节', "applyFolderNode('" + safeNodeArg + "'); hideEagleContextMenu();");
        html += '</div>';
        html += treeMenuDivider();
        html += treeSortMenuBlock();
      } else {
        const groupIsTags = node.id === 'group:knowledge' || node.id === 'group:method';
        html += treeMenuHeader((groupIsTags ? '标签分组：' : '文件夹：') + escapeHtml(node.label));
        html += '<div class="space-y-0.5">';
        if (node.id === 'group:papers' || node.id === 'group:books') {
          html += treeMenuItem('\u{2795}', '新建子文件夹', "createUserFolder('" + escapeInlineJsArg(node.id) + "')");
        }
        if (groupIsTags) {
          const kind = node.id === 'group:method' ? 'method' : 'knowledge';
          html += treeMenuItem('\u{2795}', '新建顶级' + (kind === 'method' ? '方法' : '知识点') + '标签', "promptCreateTreeTag(null, '" + kind + "')");
        }
        html += '</div>';
        if (node.id === 'group:papers' || node.id === 'group:books' || groupIsTags) {
          html += treeMenuDivider();
          html += treeSortMenuBlock();
        }
      }

      html += treeMenuDivider();
      html += folderDescendantMenu(nodeId);
      html += treeMenuItem('\u{1F504}', '刷新项目数据', 'refreshPapersData(); hideEagleContextMenu();');

      menuEl.innerHTML = html;
      positionEagleContextMenu(menuEl, e, 260, 340);
    }

    function handlePaperSectionContextMenu(e) {
      openEagleContextMenu(e, 'header');
    }

    function handlePaperListContainerContextMenu(e) {
      if (e.target.closest('.paper-item')) return;
      openEagleContextMenu(e, 'container');
    }

    function handlePaperItemContextMenu(e, paperId) {
      openEagleContextMenu(e, 'item', paperId);
    }

    function setPaperSortMode(mode) {
      currentPaperSort = mode;
      try { localStorage.setItem('paper_sort_mode', mode); } catch (e) {}
      if (typeof scheduleFoldersSync === 'function') scheduleFoldersSync();
      sortAndRenderPapers(mode);
      renderFolderTree();
      const sel = document.getElementById('treeSortSelect');
      if (sel) sel.value = mode;
      if (typeof hideEagleContextMenu === 'function') hideEagleContextMenu();
    }

    /**
     * 为指定文件夹设置子文件夹排序方式
     * @param {string|null} targetNodeId 文件夹节点 ID；为空时改全局默认
     * @param {string} mode 排序模式
     */
    function setFolderSortMode(targetNodeId, mode) {
      if (!targetNodeId) {
        setPaperSortMode(mode);
        return;
      }
      if (!VALID_FOLDER_SORT_MODES.has(mode)) return;
      folderSortModes[String(targetNodeId)] = mode;
      writeFolderSortModes(folderSortModes);
      if (targetNodeId === 'group:papers') {
        sortAndRenderPapers(mode);
      }
      renderFolderTree();
      if (typeof hideEagleContextMenu === 'function') hideEagleContextMenu();
    }

    /**
     * 清除指定文件夹的独立排序设置，恢复继承/默认顺序
     * @param {string} targetNodeId 文件夹节点 ID
     */
    function clearFolderSortMode(targetNodeId) {
      if (!targetNodeId) return;
      delete folderSortModes[String(targetNodeId)];
      writeFolderSortModes(folderSortModes);
      if (targetNodeId === 'group:papers') {
        sortAndRenderPapers(currentPaperSort);
      }
      renderFolderTree();
      if (typeof hideEagleContextMenu === 'function') hideEagleContextMenu();
    }

    function setPaperSortModeLegacy(mode) {
      setPaperSortMode(mode);
    }

    function copyPaperNameToClipboard(paperId) {
      const p = papersData.find(item => item.id === paperId);
      if (!p) return;
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(p.name).then(() => {
          showToast(`已复制项目名称: ${p.name}`, 'success');
        });
      } else {
        showToast(p.name, 'info');
      }
    }

    async function togglePaperMaterialType(paperId) {
      const paper = papersData.find(p => p.id === paperId);
      if (!paper) return;
      const nextType = (paper.materialType || 'exam') === 'book' ? 'exam' : 'book';
      try {
        const res = await fetch(`${API_BASE}/api/papers/${paperId}`, {
          method: 'PATCH',
          headers: {
            'Content-Type': 'application/json',
            'X-QB-Request': '1',
            'Referer': window.location.href
          },
          body: JSON.stringify({ material_type: nextType })
        });
        if (!res.ok) {
          const txt = await res.text();
          showToast(`切换类型失败：${txt.slice(0, 120)}`, 'error');
          return;
        }
        paper.materialType = nextType;
        renderFolderTree();
        sortAndRenderPapers(currentPaperSort);
        showToast(nextType === 'book' ? '已转为教材版本文件夹' : '已转为试卷文件夹', 'success');
      } catch (e) {
        showToast('切换类型失败：' + e.message, 'error');
      }
    }

    async function refreshPapersData() {
      try {
        await loadFoldersFromServer({ rerender: false });
        const res = await fetch(`${API_BASE}/api/papers?archived=1&slim=1`, {
          headers: { 'X-QB-Request': '1', 'Referer': window.location.href }
        });
        if (res.ok) {
          const json = await res.json();
          if (json && Array.isArray(json.papers)) {
            papersData = json.papers.map(p => ({
              id: p.id,
              name: p.name || p.task_name || p.filename || '未命名项目',
              filename: p.filename,
              total: p.total || (p.counts && p.counts.total) || 0,
              published: (p.counts && p.counts.published) || 0,
              materialType: p.material_type || 'exam',
              entryArchived: Boolean(p.archived),
              createdAt: new Date(p.created_at || Date.now()),
              createdStr: (p.created_at || '').slice(0, 10),
              counts: p.counts || {}
            }));
            updateSmartFolderCounts();
            sortAndRenderPapers(currentPaperSort);
            renderFolderTree();
            showToast('入库项目数据已刷新', 'success');
          }
        }
      } catch (e) {
        showToast('刷新项目失败: ' + e.message, 'error');
      }
    }

    function sortAndRenderPapers(sortMode = currentPaperSort) {
      if (!papersData || papersData.length === 0) return;

      let list = [...papersData];
      if (paperSearchKeyword) {
        list = list.filter(p => p.name.toLowerCase().includes(paperSearchKeyword) || (p.filename && p.filename.toLowerCase().includes(paperSearchKeyword)));
      }

      if (sortMode === 'time_desc') {
        list.sort((a, b) => folderCreatedAtMs(b) - folderCreatedAtMs(a) || compareNaturalZhLabels(a.name, b.name));
      } else if (sortMode === 'time_asc') {
        list.sort((a, b) => folderCreatedAtMs(a) - folderCreatedAtMs(b) || compareNaturalZhLabels(a.name, b.name));
      } else if (sortMode === 'name') {
        list.sort((a, b) => compareNaturalZhLabels(a.name, b.name));
      } else if (sortMode === 'count_desc') {
        list.sort((a, b) => (b.published || 0) - (a.published || 0) || compareNaturalZhLabels(a.name, b.name));
      }

      const listContainer = document.getElementById('paperProjectsList');
      if (!listContainer) return;

      if (list.length === 0) {
        listContainer.innerHTML = '<div class="py-2 text-center text-[11px] text-slate-400">无匹配项目</div>';
        return;
      }

      listContainer.innerHTML = list.map(p => {
        const isActive = filterState.paperId === p.id;
        return `
          <div 
            id="paper_row_${p.id}"
            onclick="filterByPaper('${p.id}')"
            class="paper-item group flex items-center justify-between px-2 py-1.5 rounded text-xs cursor-pointer transition-all ${
              isActive 
                ? 'bg-emerald-50 text-emerald-900 font-semibold ring-1 ring-emerald-500/20 shadow-2xs' 
                : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
            }"
            title="${escapeHtml(p.name)} (${p.total} 题 · 入库时间: ${p.createdStr} · 右键或按 F2 重命名)"
            oncontextmenu="handlePaperItemContextMenu(event, '${p.id}')"
          >
            <div class="flex items-center gap-1.5 truncate flex-1 min-w-0" id="paper_title_box_${p.id}">
              <span class="text-[11px] shrink-0 ${isActive ? 'text-emerald-600' : 'text-slate-400'}">📄</span>
              <span id="paper_title_${p.id}" class="truncate text-[11px]">${escapeHtml(p.name)}</span>
            </div>
            <div class="flex items-center gap-1 shrink-0 ml-1">
              <button 
                type="button"
                onclick="startRenamePaper('${p.id}', event)"
                class="opacity-0 group-hover:opacity-100 p-0.5 text-slate-400 hover:text-emerald-700 hover:bg-slate-200/60 rounded transition-opacity"
                title="重命名项目"
              >
                <svg class="w-3 h-3" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M15.232 5.232l3.536 3.536m-2.036-5.036a2.5 2.5 0 113.536 3.536L6.5 21.036H3v-3.572L16.732 3.732z" />
                </svg>
              </button>
              <span id="paper_count_${p.id}" class="font-mono text-[10px] px-1 py-0.2 rounded ${
                isActive ? 'bg-emerald-200/60 text-emerald-900 font-bold' : 'bg-slate-100 text-slate-400'
              }">${p.published || p.total}</span>
            </div>
          </div>
        `;
      }).join('');
    }

    function startRenamePaper(paperId, e) {
      if (e) {
        e.preventDefault();
        e.stopPropagation();
      }
      const paper = papersData.find(p => p.id === paperId);
      if (!paper) return;
      const isBook = (paper.materialType || 'exam') === 'book';
      const nodeId = (isBook ? 'book:' : 'paper:') + paperId;
      if (folderNodeRegistry.has(nodeId)) {
        beginInlineTreeRename(nodeId);
        return;
      }
      // 旧列表标题节点兜底
      const titleEl = document.getElementById(`paper_title_${paperId}`);
      if (!titleEl) {
        showToast('请在左侧文件夹上按 F2，或右键选择重命名', 'info');
        return;
      }
      beginInlineTreeRename(nodeId);
    }

    async function commitRenamePaper(paperId, rawNewName, oldName) {
      const newName = (rawNewName || '').trim();
      if (!newName || newName === oldName) {
        sortAndRenderPapers();
        return;
      }

      const paper = papersData.find(p => p.id === paperId);
      if (!paper) {
        sortAndRenderPapers();
        return;
      }

      paper.name = newName;
      if (filterState.paperId === paperId) {
        filterState.paperName = newName;
        renderInlineActiveChips();
      }
      sortAndRenderPapers();

      try {
        const res = await fetch(`${API_BASE}/api/papers/${paperId}`, {
          method: 'PATCH',
          headers: {
            'Content-Type': 'application/json',
            'X-QB-Request': '1',
            'Referer': window.location.href
          },
          body: JSON.stringify({ name: newName })
        });

        if (!res.ok) {
          const errData = await res.json().catch(() => ({}));
          throw new Error(errData.error || `HTTP ${res.status}`);
        }

        questionsData.forEach(q => {
          if (q.documentId === paperId) {
            q.source = newName;
          }
        });

        sortAndRenderPapers();
        showToast(`项目名称已更新为「${newName}」`, 'success');
      } catch (err) {
        paper.name = oldName;
        if (filterState.paperId === paperId) {
          filterState.paperName = oldName;
          renderInlineActiveChips();
        }
        sortAndRenderPapers();
        showToast(`重命名失败: ${err.message || '网络异常'}`, 'error');
      }
    }

    function showToast(message, type = 'info', action = null) {
      let toastBox = document.getElementById('eagleToast');
      if (!toastBox) {
        toastBox = document.createElement('div');
        toastBox.id = 'eagleToast';
        toastBox.className = 'fixed bottom-5 right-5 z-[10008] transition-all duration-300 transform translate-y-2 opacity-0 pointer-events-none';
        document.body.appendChild(toastBox);
      }

      const bgClass = type === 'error' 
        ? 'bg-rose-600 text-white' 
        : (type === 'success' ? 'bg-slate-900 text-emerald-400 ring-1 ring-emerald-500/30' : 'bg-slate-800 text-white');
      const icon = type === 'error' ? '❌' : (type === 'success' ? '✓' : 'ℹ️');

      toastBox.innerHTML = `
        <div class="flex items-center gap-2 px-3.5 py-2 rounded-lg shadow-xl text-xs font-medium ${bgClass}">
          <span>${icon}</span>
          <span role="status">${escapeHtml(message)}</span>
        </div>
      `;
      if (action) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'pointer-events-auto shrink-0 rounded px-2 py-1 bg-white text-slate-900 font-semibold';
        button.textContent = action.label;
        button.addEventListener('click', () => {
          clearTimeout(toastBox._timer);
          toastBox.replaceChildren();
          action.run();
        });
        toastBox.firstElementChild.append(button);
      }

      toastBox.classList.remove('translate-y-2', 'opacity-0');
      toastBox.classList.add('translate-y-0', 'opacity-100');

      clearTimeout(toastBox._timer);
      toastBox._timer = setTimeout(() => {
        toastBox.classList.remove('translate-y-0', 'opacity-100');
        toastBox.classList.add('translate-y-2', 'opacity-0');
        if (action) toastBox.replaceChildren();
      }, action ? 12000 : 2400);
    }

    async function filterByPaper(paperId) {
      document.querySelectorAll('.sf-item').forEach(el => {
        el.className = 'sf-item flex items-center justify-between px-2.5 py-1.5 rounded-md text-slate-600 hover:bg-slate-100 transition-colors cursor-pointer text-xs';
      });

      if (!paperId || filterState.paperId === paperId) {
        filterState.paperId = '';
        filterState.paperName = '';
        document.getElementById('sf_all')?.classList.add('bg-emerald-50', 'text-emerald-900', 'font-semibold');
      } else {
        filterState.paperId = paperId;
        const targetPaper = papersData.find(p => p.id === paperId);
        filterState.paperName = targetPaper ? targetPaper.name : '入库项目';
        filterState.smartFilter = '';

        // 口径必须是 published（已入库数）而不是 total（含未入库）。
        const existingCount = questionsData.filter(q => String(q.documentId) === String(paperId)).length;
        const wantTotal = (targetPaper && targetPaper.published) || 0;
        if (existingCount < wantTotal && targetPaper && wantTotal > 0) {
          await ensureDocumentQuestionsLoaded(paperId, targetPaper, wantTotal);
        }
      }

      sortAndRenderPapers();
      applyFilters();
    }

    function updateSmartFolderCounts() {
      const totalCount = questionsData.length;
      const sfAllEl = document.getElementById('sf_all_count');
      if (sfAllEl) sfAllEl.innerText = totalCount;

      const derivCount = questionsData.filter(q => {
        const text = (q.content + ' ' + (q.chapter || '')).toLowerCase();
        const hasDeriv = text.includes('导数') || text.includes('极值') || text.includes('单调');
        const isHard = q.difficultyStars >= 4 || (q.score && q.score >= 10);
        return hasDeriv && isHard;
      }).length;
      const sfDerivEl = document.getElementById('sf_deriv_count');
      if (sfDerivEl) sfDerivEl.innerText = derivCount;

      const geoCount = questionsData.filter(q => {
        const text = (q.content + ' ' + (q.chapter || '')).toLowerCase();
        const isGeo = text.includes('几何') || text.includes('向量') || text.includes('垂直') || text.includes('平行');
        return isGeo && q.difficultyStars >= 4;
      }).length;
      const sfGeoEl = document.getElementById('sf_hard_geo_count');
      if (sfGeoEl) sfGeoEl.innerText = geoCount;

      const needTagsCount = questionsData.filter(q => !q.tags || q.tags.length <= 1 || q.tags.every(t => t.color === 'slate')).length;
      const sfNeedTagsEl = document.getElementById('sf_need_tags_count');
      if (sfNeedTagsEl) sfNeedTagsEl.innerText = needTagsCount;

      const aiUnverifiedCount = questionsData.filter(q => q.aiAnswer && !q.rawAnalysis).length;
      const sfAiEl = document.getElementById('sf_ai_unverified_count');
      if (sfAiEl) sfAiEl.innerText = aiUnverifiedCount;

      papersData.forEach(p => {
        const realCount = questionsData.filter(q => q.documentId === p.id).length;
        // 注意：不要再用 realCount 覆盖 p.total。
        // p.total 是该卷在数据库里的真实题量（用于补拉判定与"仅查看该项目的试题(N题)"菜单），
        // 覆盖成"当前已载入数"会把真实题量改小，导致部分卷显示成 3 而不是 25。
        const countBadge = document.getElementById(`paper_count_${p.id}`);
        if (countBadge) countBadge.innerText = p.published || realCount;
      });
    }

    // ================= 筛选与切片分批加载引擎 =================
    function folderMatchesQuestion(q) {
      return folderMatchesQuestionForSpec(q, filterState);
    }

    // 教材版本树的「章 / 小节」命中判定：并集语义（同一文件夹内任一小节命中即算命中）
    function folderSectionMatches(q) {
      return folderSectionMatchesForSpec(q, filterState);
    }

    /**
     * 判断试题是否已关联 OneNote 笔记
     * 后端存的字段是下划线（url / page_id / title），旧数据与测试数据可能是驼峰，两种都要认。
     * 只要有 page_id 也算已关联 —— 否则在拿不到深度链接时会被误判成"未关联"，
     * 一点进去就重新建页，把 OneNote 里手写的内容覆盖掉。
     * @param {Object} q 试题对象
     * @returns {boolean} 是否存在有效的 OneNote 关联
     */
    function hasQuestionOneNote(q) {
      if (!q || !q.onenote || typeof q.onenote !== 'object') return false;
      return !!(q.onenote.url || q.onenote.page_id || q.onenote.pageId || q.onenote.pageTitle);
    }

    /**
     * 顶栏关键词：对齐右侧详情里能看见的信息。
     * 题干 / 出处 / 自定义名称·注释·链接 / 已贴标签（含别名拼音）/
     * 所属文件夹与试卷名 / OneNote 页标题。
     */
    function getQuestionShortId(q) {
      if (!q) return '';
      if (q.shortId) return String(q.shortId);
      const hex = String(q.id || '').replace(/-/g, '').toLowerCase();
      return hex ? `Q-${hex.slice(0, 8)}` : '';
    }

    function buildQuestionLocatorText(q) {
      if (!q) return '';
      if (q.locator && q.locator.copy_text) return String(q.locator.copy_text);
      const sid = getQuestionShortId(q);
      const title = String(q.source || '未命名资料').trim();
      const numPart = q.number ? `第${q.number}题` : questionIdentity(q);
      return `[题有据题目 ${sid}] 《${title}》${numPart} (id: ${q.id})`;
    }

    function resetInspectorLocatorCopyButton(btnEl) {
      const btn = (btnEl && typeof btnEl.classList === 'object')
        ? btnEl
        : (typeof document !== 'undefined' ? document.getElementById('btnCopyInspectorLocator') : null);
      if (!btn) return;
      if (btn._copiedTimer) {
        clearTimeout(btn._copiedTimer);
        btn._copiedTimer = null;
      }
      if (btn.dataset && btn.dataset.defaultHtml) {
        btn.innerHTML = btn.dataset.defaultHtml;
      }
      btn.classList.remove('is-copied');
      btn.setAttribute('aria-label', '复制题目定位码');
      btn.setAttribute('title', '复制题目定位码');
    }

    function markInspectorLocatorCopied(btnEl) {
      const btn = (btnEl && typeof btnEl.classList === 'object')
        ? btnEl
        : (typeof document !== 'undefined' ? document.getElementById('btnCopyInspectorLocator') : null);
      if (!btn) return;
      if (btn.dataset && !btn.dataset.defaultHtml) {
        btn.dataset.defaultHtml = btn.innerHTML;
      }
      if (btn._copiedTimer) {
        clearTimeout(btn._copiedTimer);
      }
      btn.classList.add('is-copied');
      btn.innerHTML = '<svg class="w-3.5 h-3.5" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M3.2 8.4l3 3 6.6-6.8" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg><span class="text-[10px] font-medium leading-none ml-0.5">已复制</span>';
      btn.setAttribute('aria-label', '已复制题目定位码');
      btn.setAttribute('title', '已复制定位码');
      btn._copiedTimer = setTimeout(() => {
        resetInspectorLocatorCopyButton(btn);
      }, 1800);
    }

    async function copyQuestionLocator(qid, btnEl) {
      const q = questionsData.find(item => item.id === qid);
      if (!q) return;
      const text = buildQuestionLocatorText(q);
      try {
        if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
          await navigator.clipboard.writeText(text);
        } else {
          const ta = document.createElement('textarea');
          ta.value = text;
          ta.style.position = 'fixed';
          ta.style.opacity = '0';
          document.body.appendChild(ta);
          ta.select();
          document.execCommand('copy');
          ta.remove();
        }
        markInspectorLocatorCopied(btnEl);
        showToast(`已复制定位 ${getQuestionShortId(q)}，可直接发给 AI Agent`, 'success');
      } catch {
        showToast(`复制失败，定位码为 ${getQuestionShortId(q)}`, 'error');
      }
    }

    function questionMatchesKeyword(q, keyword) {
      const kw = String(keyword || '').trim().toLowerCase();
      if (!kw) return true;
      const sid = getQuestionShortId(q).toLowerCase();
      const qidLower = String(q.id || '').toLowerCase();
      if (sid && (sid.includes(kw) || kw.includes(sid))) return true;
      if (qidLower && (qidLower.includes(kw) || (kw.length >= 8 && kw.includes(qidLower)))) return true;
      if ((q.rawStem || '').toLowerCase().includes(kw)) return true;
      if ((q.source || '').toLowerCase().includes(kw)) return true;
      if (String(q.chapter || '').toLowerCase().includes(kw)) return true;
      if (String(q.questionType || '').toLowerCase().includes(kw)) return true;
      if (String(q.questionNumber || '').toLowerCase().includes(kw)) return true;

      const ann = (typeof getQuestionAnnotation === 'function')
        ? getQuestionAnnotation(q.id)
        : { name: '', note: '', url: '' };
      if ((ann.name || '').toLowerCase().includes(kw)) return true;
      if ((ann.note || '').toLowerCase().includes(kw)) return true;
      if ((ann.url || '').toLowerCase().includes(kw)) return true;

      const onenoteTitle = (q.onenote && (q.onenote.title || q.onenote.pageTitle)) || '';
      if (String(onenoteTitle).toLowerCase().includes(kw)) return true;

      const catalogueById = new Map();
      if (Array.isArray(tagCatalogue)) {
        tagCatalogue.forEach(t => {
          if (t && t.id) catalogueById.set(String(t.id), t);
        });
      }
      for (const tag of (q.tags || [])) {
        if (!tag) continue;
        const name = String(tag.name || '').toLowerCase();
        if (name && name.includes(kw)) return true;
        const full = catalogueById.get(String(tag.id)) || tag;
        if (typeof matchTagByQuery === 'function') {
          if (matchTagByQuery(full, kw)) return true;
        } else {
          const keys = [full.name, ...(full.aliases || []), full.pinyin, full.initials]
            .concat(Array.isArray(full.search_keys) ? full.search_keys : []);
          if (keys.some(key => String(key || '').toLowerCase().includes(kw))) return true;
        }
      }

      if (typeof readUserFoldersCached === 'function' || typeof readUserFolders === 'function') {
        const folders = typeof readUserFoldersCached === 'function' ? readUserFoldersCached() : readUserFolders();
        const qid = String(q.id);
        for (const f of folders) {
          if (f._qidSet ? f._qidSet.has(qid) : (Array.isArray(f.questionIds) && f.questionIds.some(x => String(x) === qid))) {
            if (String(f.name || '').toLowerCase().includes(kw)) return true;
          }
        }
      }

      if (Array.isArray(papersData) && typeof isQuestionInDocFolder === 'function') {
        const overrides = typeof readDocFolderOverridesCached === 'function'
          ? readDocFolderOverridesCached()
          : (typeof readDocFolderOverrides === 'function' ? readDocFolderOverrides() : {});
        for (const p of papersData) {
          if (!p || !p.id) continue;
          if (!isQuestionInDocFolder(q, p.id, overrides)) continue;
          if (String(p.name || '').toLowerCase().includes(kw)) return true;
          if (String(p.filename || '').toLowerCase().includes(kw)) return true;
        }
      }

      return false;
    }

    function folderSectionMatchesForSpec(q, spec, membershipCache) {
      const list = (spec && (spec.folderSections || spec.sections)) || [];
      if (!list.length) return false;
      const sec = String(q.section || '').trim();
      const overrides = (membershipCache && membershipCache.overrides)
        || (typeof readDocFolderOverridesCached === 'function' ? readDocFolderOverridesCached() : (typeof readDocFolderOverrides === 'function' ? readDocFolderOverrides() : {}));
      for (const item of list) {
        if (item.paperId) {
          if (typeof isQuestionInDocFolder === 'function') {
            if (!isQuestionInDocFolder(q, item.paperId, overrides) && q.documentId) continue;
          } else if (q.documentId && item.paperId !== q.documentId) {
            continue;
          }
          const ov = overrides[String(item.paperId)];
          const secOv = (q && ov && ov.sections) ? ov.sections[String(q.id)] : null;
          if (secOv) {
            const ovCk = secOv.chapterKey !== undefined && secOv.chapterKey !== null ? String(secOv.chapterKey) : 'none';
            if (item.kind === 'chapter') {
              if (item.groupName) {
                if (secOv.chapterGroupName === item.groupName) return true;
                continue;
              }
              const wantCk = (item.value === null || item.value === undefined) ? 'none' : String(item.value);
              if (ovCk === wantCk) return true;
              continue;
            }
            if (item.matchMode === 'sub') {
              if (secOv.chapterGroupName === (item.groupName || '') && String(secOv.sectionName || '') === String(item.value || '')) return true;
              continue;
            }
            if (item.chapterNo !== null && item.chapterNo !== undefined && ovCk !== String(item.chapterNo)) continue;
            if (String(secOv.sectionName || '') === String(item.value || '')) return true;
            continue;
          }
        }
        if (item.kind === 'chapter') {
          if (item.groupName) {
            const parts = typeof parseBookSectionParts === 'function' ? parseBookSectionParts(sec) : { isCompound: false };
            if (parts.isCompound && parts.groupName === item.groupName) return true;
            continue;
          }
          if (chapterOfQuestion(q) === item.value) return true;
        } else {
          if (item.matchMode === 'toc_section') {
            if (item.chapterNo !== null && item.chapterNo !== undefined && chapterOfQuestion(q) !== item.chapterNo) continue;
            const tocSec = typeof sectionOfQuestion === 'function' ? sectionOfQuestion(q) : null;
            if (tocSec === item.value) return true;
            continue;
          }
          if (item.matchMode === 'sub') {
            const parts = typeof parseBookSectionParts === 'function' ? parseBookSectionParts(sec) : { isCompound: false };
            if (parts.isCompound && parts.groupName === (item.groupName || '') && parts.subName === item.value) return true;
            continue;
          }
          if (sec !== item.value) continue;
          // 同一个小节名可能跨章（「1. 选择题」第4章第5章都有），必须连章号一起比
          if (item.chapterNo !== null && item.chapterNo !== undefined) {
            if (chapterOfQuestion(q) !== item.chapterNo) continue;
          }
          return true;
        }
      }
      return false;
    }

    function folderMatchesQuestionForSpec(q, spec, membershipCache) {
      const fp = (spec && (spec.folderPaperIds || spec.paperIds)) || [];
      const ft = (spec && (spec.folderTagIds || spec.tagIds)) || [];
      const fs = (spec && (spec.folderSections || spec.sections)) || [];
      if (!fp.length && !ft.length && !fs.length) return true;
      if (fp.length) {
        const cache = membershipCache || null;
        const overrides = cache ? cache.overrides : (typeof readDocFolderOverrides === 'function' ? readDocFolderOverrides() : {});
        const foldersList = cache ? cache.folders : (typeof readUserFolders === 'function' ? readUserFolders() : []);
        for (const pid of fp) {
          const key = String(pid);
          if (cache && cache.docSets && cache.docSets.has(key)) {
            if (cache.docSets.get(key).has(String(q.id))) return true;
            continue;
          }
          if (typeof isQuestionInDocFolder === 'function') {
            if (isQuestionInDocFolder(q, pid, overrides)) return true;
          } else if (q.documentId && String(q.documentId) === key) {
            return true;
          }
          if (typeof collectMountedSubfolderQuestionIds === 'function') {
            if (collectMountedSubfolderQuestionIds('paper:' + pid, foldersList).has(String(q.id))) return true;
            if (collectMountedSubfolderQuestionIds('book:' + pid, foldersList).has(String(q.id))) return true;
          }
        }
      }
      if (ft.length) {
        // 与标签树角标一致：只认正式标签，不含 needsReview 候选
        const qIds = (q.tags || []).filter(t => t && !t.needsReview).map(t => String(t.id));
        if (ft.some(id => qIds.includes(String(id)))) return true;
      }
      if (fs.length && folderSectionMatchesForSpec(q, spec, membershipCache)) return true;
      return false;
    }

    let usageBatchesCache = [];

    function formatUsageShortDate(iso) {
      const raw = String(iso || '');
      return raw.length >= 10 ? raw.slice(0, 10) : '';
    }

    function isQuestionUsedWithinDays(q, days) {
      if (!q || !q.usageCount) return false;
      if (!days || days === 'all') return true;
      const numDays = Number(days);
      if (!Number.isFinite(numDays) || numDays <= 0) return true;
      const ts = Date.parse(q.lastUsedAt || '');
      if (!Number.isFinite(ts)) return false;
      return (Date.now() - ts) <= (numDays * 86400000);
    }

    function renderUsageBadgeHtml(q) {
      if (!q || !q.usageCount) return '';
      const dateText = formatUsageShortDate(q.lastUsedAt);
      const tip = `已用 ${q.usageCount} 次 · 最近：${q.lastUsedTitle || '组卷导出'}${dateText ? ` (${dateText})` : ''}`;
      return `<button type="button" onclick="event.stopPropagation(); openUsageHistoryModal()" class="px-1.5 py-0.5 rounded bg-slate-100 hover:bg-slate-200 text-slate-600 border border-slate-200 text-[10px] font-semibold cursor-pointer transition-colors shrink-0" title="${escapeHtml(tip)}">🕒 用过${q.usageCount}次</button>`;
    }

    function syncExcludeUsedSelectUi() {
      const sel = document.getElementById('excludeUsedSelect');
      if (!sel) return;
      const mode = filterState.excludeUsedMode || '';
      const existingCustom = sel.querySelector('option[data-custom-batch="1"]');
      if (existingCustom) existingCustom.remove();
      if (mode.startsWith('batch:')) {
        const bid = mode.slice(6);
        const found = usageBatchesCache.find(b => String(b.id) === bid);
        const opt = document.createElement('option');
        opt.value = mode;
        opt.dataset.customBatch = '1';
        opt.textContent = `排除《${shortFilterLabel(found ? found.title : '指定试卷', 12)}》`;
        sel.appendChild(opt);
      }
      sel.value = mode;
    }

    async function handleExcludeUsedChange(mode) {
      const clean = String(mode || '').trim();
      if (clean.startsWith('batch:') && usageBatchesCache.length === 0) {
        await refreshUsageSummariesFromServer();
      }
      filterState.excludeUsedMode = clean;
      syncExcludeUsedSelectUi();
      applyFilters();
    }

    async function refreshUsageSummariesFromServer() {
      try {
        const res = await fetch(`${API_BASE}/api/library/usage`, {
          headers: { 'X-QB-Request': '1', 'Referer': window.location.href },
          cache: 'no-store'
        });
        if (!res.ok) return null;
        const data = await res.json();
        usageBatchesCache = Array.isArray(data.batches) ? data.batches : [];
        const byQ = new Map();
        usageBatchesCache.forEach(b => {
          const bid = String(b.id || '');
          const title = String(b.title || '未命名练习');
          const usedAt = String(b.used_at || '');
          const exportCount = Number(b.export_count) || 1;
          (b.ids || []).forEach(pid => {
            const key = String(pid);
            let entry = byQ.get(key);
            if (!entry) {
              entry = { count: 0, last_used_at: usedAt, last_title: title, recent_batches: [] };
              byQ.set(key, entry);
            }
            entry.count += 1;
            if (usedAt > entry.last_used_at) {
              entry.last_used_at = usedAt;
              entry.last_title = title;
            }
            if (entry.recent_batches.length < 5) {
              entry.recent_batches.push({ id: bid, title, used_at: usedAt, export_count: exportCount });
            }
          });
        });
        questionsData.forEach(q => {
          const s = byQ.get(String(q.id)) || null;
          q.usageSummary = s;
          q.usageCount = s ? s.count : 0;
          q.lastUsedAt = s ? s.last_used_at : '';
          q.lastUsedTitle = s ? s.last_title : '';
          q.recentUsageBatches = s ? s.recent_batches : [];
        });
        syncExcludeUsedSelectUi();
        if (typeof refreshLibraryAfterBackgroundLoad === 'function') {
          filteredQuestions = computeFilteredQuestions();
          const countEl = document.getElementById('matchedQuestionCount');
          if (countEl) countEl.innerText = filteredQuestions.length;
          renderedQuestionCount = filteredQuestions.length;
          if (typeof eagleVirtualList !== 'undefined') {
            eagleVirtualList.setItems(filteredQuestions, currentViewMode, { resetScroll: false, forceRemount: true });
          }
          renderInlineActiveChips();
        }
        const basketModal = document.getElementById('basketExportModal');
        if (basketModal && !basketModal.classList.contains('hidden')) {
          renderBasketModalList();
        }
        return usageBatchesCache;
      } catch (e) {
        return null;
      }
    }

    function openUsageHistoryModal() {
      const modal = document.getElementById('usageHistoryModal');
      if (!modal) return;
      modal.classList.remove('hidden');
      loadUsageHistoryList();
    }

    function closeUsageHistoryModal() {
      const modal = document.getElementById('usageHistoryModal');
      if (modal) modal.classList.add('hidden');
    }

    async function loadUsageHistoryList() {
      const container = document.getElementById('usageHistoryList');
      if (container && usageBatchesCache.length === 0) {
        container.innerHTML = '<div class="py-12 text-center text-slate-400">正在加载用题记录…</div>';
      }
      await refreshUsageSummariesFromServer();
      renderUsageHistoryList();
    }

    function renderUsageHistoryList() {
      const container = document.getElementById('usageHistoryList');
      const countBadge = document.getElementById('usageHistoryCountBadge');
      if (countBadge) countBadge.innerText = `${usageBatchesCache.length} 份`;
      if (!container) return;
      if (!usageBatchesCache.length) {
        container.innerHTML = `
          <div class="py-14 text-center text-slate-400">
            <span class="text-2xl block mb-2">🕒</span>
            <p class="text-xs">暂无历史组卷记录</p>
            <p class="text-[11px] text-slate-400 mt-1">在试题篮导出 Word 或 PDF 时，系统会自动按卷合并记账。</p>
          </div>`;
        return;
      }
      container.innerHTML = usageBatchesCache.map(b => {
        const bid = String(b.id || '');
        const specBadge = b.paper_spec === 'a3_2col' ? 'A3 双栏' : 'A4 单栏';
        const scoreBadge = (typeof b.total_score === 'number') ? `满分 ${b.total_score} 分` : '';
        const mergeBadge = (Number(b.export_count) || 1) > 1 ? `已合并导出 ${b.export_count} 次` : '';
        const dateLabel = escapeHtml(b.date_key || formatUsageShortDate(b.used_at));
        const activeBatch = filterState.excludeUsedMode === (`batch:${bid}`);
        return `
          <div class="flex items-center justify-between gap-3 p-3 rounded-lg border ${activeBatch ? 'border-emerald-400 bg-emerald-50/40' : 'border-slate-200 bg-white'}">
            <div class="min-w-0 flex-1 space-y-1">
              <div class="flex items-center gap-2 flex-wrap">
                <span class="font-bold text-slate-900 truncate">${escapeHtml(b.title || '未命名练习')}</span>
                <span class="px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 text-[10px] font-medium">${specBadge}</span>
                <span class="px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200/80 text-[10px] font-semibold">${Number(b.question_count) || (b.ids || []).length} 题</span>
                ${scoreBadge ? `<span class="px-1.5 py-0.5 rounded bg-amber-50 text-amber-800 border border-amber-200/80 text-[10px] font-semibold">${escapeHtml(scoreBadge)}</span>` : ''}
                ${mergeBadge ? `<span class="px-1.5 py-0.5 rounded bg-sky-50 text-sky-700 border border-sky-200/80 text-[10px] font-medium">${escapeHtml(mergeBadge)}</span>` : ''}
              </div>
              <div class="text-[11px] text-slate-400">出卷日期：${dateLabel || '近期'} · 格式：${escapeHtml((b.last_format || 'pdf').toUpperCase())}</div>
            </div>
            <div class="flex items-center gap-1.5 shrink-0">
              <button type="button" onclick="excludeUsageBatch('${escapeInlineJsArg(bid)}')" class="px-2.5 py-1 rounded border text-[11px] font-medium cursor-pointer ${activeBatch ? 'bg-emerald-600 text-white border-emerald-600' : 'bg-white hover:bg-emerald-50 text-emerald-700 border-emerald-200'}">
                ${activeBatch ? '✓ 正在排除' : '排除本卷题目'}
              </button>
              <button type="button" onclick="deleteUsageBatchRecord('${escapeInlineJsArg(bid)}')" class="px-2 py-1 rounded border border-rose-200 bg-white hover:bg-rose-50 text-rose-600 text-[11px] cursor-pointer" title="撤销该次用题记录">删除</button>
            </div>
          </div>`;
      }).join('');
    }

    function excludeUsageBatch(batchId) {
      const target = `batch:${batchId}`;
      filterState.excludeUsedMode = (filterState.excludeUsedMode === target) ? '' : target;
      syncExcludeUsedSelectUi();
      applyFilters();
      closeUsageHistoryModal();
    }

    async function deleteUsageBatchRecord(batchId) {
      try {
        const res = await fetch(`${API_BASE}/api/library/usage/${encodeURIComponent(batchId)}`, {
          method: 'DELETE',
          headers: { 'X-QB-Request': '1', 'Referer': window.location.href }
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        if (filterState.excludeUsedMode === `batch:${batchId}`) {
          filterState.excludeUsedMode = '';
        }
        await refreshUsageSummariesFromServer();
        renderUsageHistoryList();
        showToast('已删除该次用题记录', 'success');
      } catch (e) {
        showToast('删除用题记录失败：' + (e?.message || e), 'error');
      }
    }

    /**
     * 判断单道试题是否匹配指定筛选条件对象（同时用于列表实时筛选与智能文件夹计数）
     * @param {Object} q 试题对象
     * @param {Object} spec 筛选条件快照
     * @param {Object} [membershipCache] 预计算的资料夹/用户夹成员集合
     * @returns {boolean} 是否命中
     */
    function questionMatchesFilterSpec(q, spec, membershipCache) {
      const s = spec || {};
      if (!folderMatchesQuestionForSpec(q, s, membershipCache)) return false;

      if (s.excludeUsedMode) {
        if (s.excludeUsedMode === 'all' && q.usageCount > 0) return false;
        if ((s.excludeUsedMode === '30' || s.excludeUsedMode === '90') && isQuestionUsedWithinDays(q, s.excludeUsedMode)) return false;
        if (s.excludeUsedMode.startsWith('batch:')) {
          const bid = s.excludeUsedMode.slice(6);
          const bset = membershipCache && membershipCache.excludedBatchIds;
          if (bset ? bset.has(String(q.id)) : (Array.isArray(q.recentUsageBatches) && q.recentUsageBatches.some(b => String(b.id) === bid))) {
            return false;
          }
        }
      }

      if (s.userFolderId) {
        const memberSet = (membershipCache && membershipCache.userFolderSet)
          || collectUserFolderQuestionIds(s.userFolderId);
        if (!memberSet.has(q.id) && !memberSet.has(String(q.id))) return false;
      }

      if (s.paperId) {
        const key = String(s.paperId);
        let inDoc = false;
        if (membershipCache && membershipCache.docSets && membershipCache.docSets.has(key)) {
          inDoc = membershipCache.docSets.get(key).has(String(q.id));
        } else {
          inDoc = typeof isQuestionInDocFolder === 'function'
            ? (isQuestionInDocFolder(q, s.paperId) ||
               (typeof collectMountedSubfolderQuestionIds === 'function' &&
                (collectMountedSubfolderQuestionIds('paper:' + s.paperId).has(String(q.id)) ||
                 collectMountedSubfolderQuestionIds('book:' + s.paperId).has(String(q.id)))))
            : (q.documentId === s.paperId);
        }
        if (!inDoc) return false;
      }

      if (s.smartFilter === 'favorites') {
        if (!favoritesSet.has(q.id)) return false;
      } else if (s.smartFilter === 'onenote') {
        if (!hasQuestionOneNote(q)) return false;
      } else if (s.smartFilter === 'ai_unverified') {
        if (!q.aiAnswer || q.rawAnalysis) return false;
      } else if (s.smartFilter === 'deriv') {
        const text = ((q.content || '') + ' ' + (q.chapter || '')).toLowerCase();
        const hasDeriv = text.includes('导数') || text.includes('极值') || text.includes('单调');
        const isHard = q.difficultyStars >= 4 || (q.score && q.score >= 10);
        if (!hasDeriv || !isHard) return false;
      } else if (s.smartFilter === 'hard_geo') {
        const text = ((q.content || '') + ' ' + (q.chapter || '')).toLowerCase();
        const isGeo = text.includes('几何') || text.includes('向量') || text.includes('垂直') || text.includes('平行');
        if (!isGeo || q.difficultyStars < 4) return false;
      } else if (s.smartFilter === 'need_tags') {
        const isSimple = !q.tags || q.tags.length <= 1 || q.tags.every(t => t.color === 'slate');
        if (!isSimple) return false;
      } else if (s.smartFilter === 'uncategorized') {
        if (membershipCache && membershipCache.categorizedSet) {
          if (membershipCache.categorizedSet.has(String(q.id))) return false;
        } else if (typeof isQuestionUncategorized === 'function' && !isQuestionUncategorized(q.id)) {
          return false;
        }
      } else if (s.smartFilter === 'random') {
        // 随机模式保留全部符合其他筛选条件的试题并打乱顺序
      } else if (s.smartFilter === 'recent') {
        if (!recentQuestionIdSet().has(String(q.id))) return false;
      }

      const dateRange = resolveDateFilterRange(s);
      if (dateRange) {
        const ms = questionPublishedMs(q);
        if (!ms || ms < dateRange.start || ms > dateRange.end) return false;
      }

      if (s.keyword && !questionMatchesKeyword(q, s.keyword)) return false;

      if (s.chapter && q.chapter !== s.chapter) {
        return false;
      }

      const qTypes = s.questionTypes || [];
      if (qTypes.length > 0 && !qTypes.includes(q.questionTypeCode)) return false;
      const dStars = s.difficultyStars || [];
      if (dStars.length > 0 && !dStars.includes(q.difficultyStars)) return false;
      if (s.difficultyMinStar && (q.difficultyStars || 0) < s.difficultyMinStar) return false;
      if (s.hasAnswer && !q.hasAnswer) return false;
      if (s.hasAnalysis && !q.hasAnalysis) return false;
      if (s.hasOneNote && !hasQuestionOneNote(q)) return false;
      if (s.bodyMode === 'source_image' && !q.isSourceImage) return false;
      if (s.bodyMode === 'text' && q.isSourceImage) return false;

      const exclTags = s.excludedTagIds || [];
      if (exclTags.length > 0) {
        if ((q.tags || []).some(t => exclTags.includes(t.id))) return false;
      }

      const selTags = s.selectedTagIds || [];
      if (selTags.length > 0) {
        const qIds = (q.tags || []).map(t => t.id);
        if (s.tagLogic === 'and') {
          if (!selTags.every(id => qIds.includes(id))) return false;
        } else {
          if (!selTags.some(id => qIds.includes(id))) return false;
        }
      }

      if (s.tagAgePreset && !questionMatchesTagAgePreset(q, s)) {
        return false;
      }

      return true;
    }

    function questionTagMatchesAge(tagObj, preset, nowMs = Date.now()) {
      const p = String(preset || '').trim();
      if (!p) return true;
      const ms = Date.parse(String((tagObj && tagObj.createdAt) || ''));
      if (!Number.isFinite(ms)) return false;
      const ageMs = nowMs - ms;
      const dayMs = 86400000;
      if (p === 'within_7d') return ageMs <= 7 * dayMs;
      if (p === 'within_30d') return ageMs <= 30 * dayMs;
      if (p === 'older_30d') return ageMs >= 30 * dayMs;
      if (p === 'older_90d') return ageMs >= 90 * dayMs;
      if (p === 'older_180d') return ageMs >= 180 * dayMs;
      if (p === 'older_365d') return ageMs >= 365 * dayMs;
      return true;
    }

    function questionTargetTagsForSpec(q, spec) {
      const allTags = (q && Array.isArray(q.tags)) ? q.tags.filter(t => t && !t.needsReview) : [];
      const s = spec || filterState || {};
      const sel = Array.isArray(s.selectedTagIds) ? s.selectedTagIds : [];
      const folderTags = Array.isArray(s.folderTagIds) ? s.folderTagIds : [];
      const targetedIds = sel.length ? sel : folderTags;
      if (targetedIds.length) {
        const idSet = new Set(targetedIds.map(String));
        return allTags.filter(t => idSet.has(String(t.id)));
      }
      return allTags;
    }

    function questionMatchesTagAgePreset(q, spec, nowMs = Date.now()) {
      const s = spec || {};
      const preset = String(s.tagAgePreset || '').trim();
      if (!preset) return true;
      const sel = Array.isArray(s.selectedTagIds) ? s.selectedTagIds : [];
      const targets = questionTargetTagsForSpec(q, s);
      if (!targets.length) return false;
      if (sel.length && (s.tagLogic || 'and') === 'and') {
        const byId = new Map(targets.map(t => [String(t.id), t]));
        return sel.every(id => {
          const t = byId.get(String(id));
          return t && questionTagMatchesAge(t, preset, nowMs);
        });
      }
      return targets.some(t => questionTagMatchesAge(t, preset, nowMs));
    }

    function questionRelevantTagTimeMs(q, mode, spec) {
      const targets = questionTargetTagsForSpec(q, spec || filterState);
      const timestamps = targets
        .map(t => Date.parse(String((t && t.createdAt) || '')))
        .filter(ms => Number.isFinite(ms));
      if (!timestamps.length) return null;
      return mode === 'tagged_asc' ? Math.min(...timestamps) : Math.max(...timestamps);
    }

    /**
     * 统计符合指定筛选快照的试题总数（用于智能文件夹动态角标）
     * @param {Object} spec 筛选条件快照
     * @returns {number} 命中题数
     */
    function countQuestionsForFilterSpec(spec) {
      if (!spec || typeof spec !== 'object') return 0;
      const membershipCache = buildFilterMembershipCache(spec);
      let count = 0;
      for (const q of questionsData) {
        if (questionMatchesFilterSpec(q, spec, membershipCache)) count++;
      }
      return count;
    }

    /**
     * 一次算好资料夹 / 用户夹成员集合，避免 applyFilters 对每道题反复
     * JSON.parse(localStorage) + 扫文件夹树——点《思想方法导引》这类大卷会卡死。
     */
    function buildFilterMembershipCache(spec) {
      const s = spec || {};
      const overrides = typeof readDocFolderOverridesCached === 'function' ? readDocFolderOverridesCached() : readDocFolderOverrides();
      const folders = typeof readUserFoldersCached === 'function' ? readUserFoldersCached() : readUserFolders();
      const docSets = new Map();
      const pids = new Set([
        ...((s.folderPaperIds || s.paperIds) || []),
        s.paperId || ''
      ].map(String).filter(Boolean));
      pids.forEach(pid => {
        docSets.set(pid, collectDocFolderQuestionIds(pid, overrides, folders));
      });
      let userFolderSet = null;
      if (s.userFolderId) {
        userFolderSet = collectUserFolderQuestionIds(s.userFolderId, folders);
      }
      let excludedBatchIds = null;
      if (s.excludeUsedMode && s.excludeUsedMode.startsWith('batch:')) {
        const bid = s.excludeUsedMode.slice(6);
        const batch = usageBatchesCache.find(b => String(b.id) === bid);
        if (batch && Array.isArray(batch.ids)) {
          excludedBatchIds = new Set(batch.ids.map(String));
        }
      }
      let categorizedSet = null;
      if (s.smartFilter === 'uncategorized' && typeof buildCategorizedQuestionIdSet === 'function') {
        categorizedSet = buildCategorizedQuestionIdSet(folders, overrides);
      }
      return { docSets, userFolderSet, excludedBatchIds, overrides, folders, categorizedSet };
    }

    /**
     * 按当前筛选条件算出命中列表并排好序。
     * 单独拆出来，是因为后台补拉完题目后要重算一遍 —— 那时屏幕上这批卡片
     * 不用重画（补进来的题排在它们后面），只要数字对得上就行。
     */
    function computeFilteredQuestions() {
      const membershipCache = buildFilterMembershipCache(filterState);
      let list = questionsData.filter(q => questionMatchesFilterSpec(q, filterState, membershipCache));
      if (serverSearchActive && filterState.keyword && serverSearchItems.length) {
        const nonKeywordSpec = Object.assign({}, filterState, { keyword: '' });
        const byId = new Map();
        serverSearchItems.forEach(q => {
          if (questionMatchesFilterSpec(q, nonKeywordSpec, membershipCache)) {
            byId.set(String(q.id), q);
          }
        });
        list.forEach(q => {
          if (!byId.has(String(q.id))) byId.set(String(q.id), q);
        });
        list = Array.from(byId.values());
      }

      // 排序
      if (filterState.smartFilter === 'random') {
        const hashOf = (str) => {
          let h = (randomShuffleSeed ^ 0x9e3779b9) >>> 0;
          for (let i = 0; i < str.length; i++) {
            h = (Math.imul(h ^ str.charCodeAt(i), 2654435761)) >>> 0;
          }
          return h;
        };
        list.sort((a, b) => hashOf(String(a.id)) - hashOf(String(b.id)));
      } else if (filterState.smartFilter === 'recent') {
        const order = new Map(readRecentQuestions().map((x, i) => [String(x.id), i]));
        list.sort((a, b) => (order.get(String(a.id)) ?? 9999) - (order.get(String(b.id)) ?? 9999));
      } else if (filterState.sortBy === 'difficulty') {
        list.sort((a, b) => (b.difficultyStars - a.difficultyStars) || (a.questionNumber - b.questionNumber));
      } else if (filterState.sortBy === 'year') {
        list.sort((a, b) => ((b.year || 0) - (a.year || 0)) || (a.questionNumber - b.questionNumber));
      } else if (filterState.sortBy === 'published_desc') {
        list.sort((a, b) => (questionPublishedMs(b) - questionPublishedMs(a)) || (a.questionNumber - b.questionNumber));
      } else if (filterState.sortBy === 'tagged_desc') {
        list.sort((a, b) => {
          const ta = questionRelevantTagTimeMs(a, 'tagged_desc', filterState);
          const tb = questionRelevantTagTimeMs(b, 'tagged_desc', filterState);
          if (ta === null && tb === null) return a.questionNumber - b.questionNumber;
          if (ta === null) return 1;
          if (tb === null) return -1;
          return (tb - ta) || (a.questionNumber - b.questionNumber);
        });
      } else if (filterState.sortBy === 'tagged_asc') {
        list.sort((a, b) => {
          const ta = questionRelevantTagTimeMs(a, 'tagged_asc', filterState);
          const tb = questionRelevantTagTimeMs(b, 'tagged_asc', filterState);
          if (ta === null && tb === null) return a.questionNumber - b.questionNumber;
          if (ta === null) return 1;
          if (tb === null) return -1;
          return (ta - tb) || (a.questionNumber - b.questionNumber);
        });
      } else {
        list.sort((a, b) => a.questionNumber - b.questionNumber);
      }
      return list;
    }

    const eagleVirtualList = window.EagleVirtualList.createVirtualListController({
      getContainer: () => document.getElementById('questionListContainer'),
      isAnalysisExpanded: (qid) => expandedAnalysisQuestionIds.has(qid),
      renderItemHtml: (q, mode) => (mode === 'card' ? renderSingleQuestionCardHtml(q) : renderCompactQuestionRowHtml(q)),
      triggerKaTeX: (el) => {
        triggerKaTeX(el);
        if (recentEagleSave && el.id === `qcard_${recentEagleSave.qid}`) {
          paintEagleSavedFields(el, recentEagleSave.fields);
        }
      }
    });

    // 顶栏不再显示「共 N 题」；题序跳转仍留给定位/深链等程序调用。
    function jumpToQuestionOrder(rawValue) {
      const total = filteredQuestions.length;
      if (total === 0) return null;
      const parsed = Math.floor(Number(String(rawValue || '').trim()));
      if (!Number.isFinite(parsed) || parsed < 1) return null;
      const targetIdx = Math.max(1, Math.min(total, parsed));
      const targetQ = eagleVirtualList.scrollToOneBasedIndex(targetIdx);
      if (targetQ) focusQuestion(targetQ.id);
      return targetQ;
    }

    function applyFilters() {
      if (filterState.folderType === 'trash') {
        const container = document.getElementById('questionListContainer');
        if (container) container.innerHTML = '';
        container?.classList.add('hidden');
        document.getElementById('onenoteTimelinePanel')?.classList.add('hidden');
        document.getElementById('recycleBinPanel')?.classList.remove('hidden');
        renderRecycleBinPanel();
        renderInlineActiveChips();
        updateBatchActionBar();
        return;
      }
      if (filterState.smartFilter === 'onenote_timeline') {
        const container = document.getElementById('questionListContainer');
        if (container) container.innerHTML = '';
        container?.classList.add('hidden');
        document.getElementById('recycleBinPanel')?.classList.add('hidden');
        document.getElementById('onenoteTimelinePanel')?.classList.remove('hidden');
        renderInlineActiveChips();
        updateBatchActionBar();
        void loadOneNoteTimeline();
        return;
      }
      document.getElementById('recycleBinPanel')?.classList.add('hidden');
      document.getElementById('onenoteTimelinePanel')?.classList.add('hidden');
      document.getElementById('questionListContainer')?.classList.remove('hidden');
      filteredQuestions = computeFilteredQuestions();

      // 后台还在补拉时，命中数先按整库口径报（就是服务端给的总数），
      // 免得数字从 150 跳到 810 闪一下。用户中途改了筛选就按命中数报。
      const countEl = document.getElementById('matchedQuestionCount');
      if (countEl) {
        const pristine = JSON.stringify(filterState) === libraryFilterSignature;
        countEl.innerText = (libraryBackgroundPending && pristine) ? libraryTotalCount : filteredQuestions.length;
      }

      renderedQuestionCount = 0;
      const container = document.getElementById('questionListContainer');
      container.innerHTML = '<div id="chunkSentinel" class="py-4 text-center text-xs text-slate-400">正在载入试题...</div>';

      renderNextQuestionChunk();
      renderInlineActiveChips();
      updateBatchActionBar();
    }

    function renderNextQuestionChunk() {
      const container = document.getElementById('questionListContainer');
      const sentinel = document.getElementById('chunkSentinel');

      if (filteredQuestions.length === 0) {
        if (sentinel) {
          const isFavFilter = filterState.smartFilter === 'favorites';
          const isRecentFilter = filterState.smartFilter === 'recent';
          const isBlankLibrary = questionsData.length === 0 && !hasActiveLibraryFilters();
          sentinel.outerHTML = isRecentFilter ? `
            <div class="eagle-empty-wrap">
              <div class="eagle-empty-card space-y-2.5">
                <div class="eagle-empty-icon is-filter">
                  <svg class="w-6 h-6" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8" d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z"/></svg>
                </div>
                <div class="text-sm font-semibold text-slate-800">还没有浏览过题目</div>
                <div class="text-xs text-slate-500 leading-relaxed">点开任意题卡或双击快速审题后，最近看过的题目会留在这里。</div>
              </div>
            </div>
          ` : isFavFilter ? `
            <div class="eagle-empty-wrap">
              <div class="eagle-empty-card space-y-2.5">
                <div class="mx-auto flex justify-center">${getHeartIconSvg(true, 'w-9 h-9')}</div>
                <p class="text-sm font-semibold text-slate-800">暂无收藏的试题</p>
                <p class="text-xs text-slate-500 leading-relaxed">点击题卡上的爱心 ${getHeartIconSvg(true, 'w-3.5 h-3.5 align-text-bottom')}，即可快速收藏重点题目。</p>
                <div class="pt-2">
                  <button onclick="applyFolderNode('all')" class="inline-flex items-center gap-1.5 text-xs text-emerald-700 bg-emerald-50 hover:bg-emerald-100 px-3.5 py-1.5 rounded-lg font-semibold cursor-pointer border border-emerald-200 transition-colors">
                    <span>←</span><span>返回浏览全部题库</span>
                  </button>
                </div>
              </div>
            </div>
          ` : isBlankLibrary ? `
            <div class="eagle-empty-wrap">
              <div class="eagle-empty-card space-y-3">
                <div class="eagle-empty-icon">
                  <svg class="w-6 h-6" fill="none" viewBox="0 0 24 24" stroke="currentColor" aria-hidden="true">
                    <path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8" d="M19 11H5m14 0a2 2 0 012 2v6a2 2 0 01-2 2H5a2 2 0 01-2-2v-6a2 2 0 012-2m14 0V9a2 2 0 00-2-2M5 11V9a2 2 0 012-2m0 0V5a2 2 0 012-2h6a2 2 0 012 2v2M7 7h10"/>
                  </svg>
                </div>
                <div class="space-y-1">
                  <h2 class="text-sm font-bold text-slate-800">题库工作台还是空的</h2>
                  <p class="text-xs text-slate-500 leading-relaxed">上传试卷完成切题与人工核对后，已入库的题目卡片会汇聚在这里，支持多维标签筛选、智能视图与一键组卷。</p>
                </div>
                <div class="pt-1 flex items-center justify-center gap-2 flex-wrap">
                  <a href="/" class="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold shadow-xs transition-colors">
                    <span>前往上传 / 切题入库</span>
                  </a>
                  <button type="button" onclick="openEagleHelpModal()" class="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-medium cursor-pointer transition-colors">
                    <span>查看使用指南</span>
                  </button>
                </div>
              </div>
            </div>
          ` : `
            <div class="eagle-empty-wrap">
              <div class="eagle-empty-card space-y-2.5">
                <div class="eagle-empty-icon is-filter">
                  <svg class="w-6 h-6" fill="none" viewBox="0 0 24 24" stroke="currentColor" aria-hidden="true">
                    <path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8" d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z"/>
                  </svg>
                </div>
                <p class="text-sm font-semibold text-slate-800">无匹配试题</p>
                <p class="text-xs text-slate-500">当前搜索或筛选条件没有命中题目，可以放宽条件后再试。</p>
                <div class="pt-1">
                  <button onclick="resetAllFilters()" class="inline-flex items-center gap-1 px-3.5 py-1.5 rounded-lg text-xs text-emerald-700 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 font-semibold cursor-pointer transition-colors">清空所有筛选条件</button>
                </div>
              </div>
            </div>
          `;
        }
        return;
      }

      if (renderedQuestionCount >= filteredQuestions.length) {
        eagleVirtualList.syncWindow(false);
        if (sentinel) {
          if (libraryLoadIncomplete) {
            // 补拉断过：显示中断提示 + 重试按钮，别显示「已呈现全部」。
            renderLibraryLoadIncompleteNotice();
            return;
          }
          // 后台还在补拉时别写「已呈现全部」—— 整库还没到，写了就是骗人。
          sentinel.innerText = libraryBackgroundPending
            ? `题库载入中… (${renderedQuestionCount} / ${libraryEffectiveTotal()})`
            : `— 已呈现全部 ${filteredQuestions.length} 道试题 —`;
        }
        return;
      }

      const isInitialMount = renderedQuestionCount === 0;
      renderedQuestionCount = filteredQuestions.length;
      eagleVirtualList.setItems(filteredQuestions, currentViewMode, {
        resetScroll: isInitialMount,
        forceRemount: isInitialMount
      });

      if (sentinel) {
        if (libraryLoadIncomplete) {
          // 补拉断过：显示中断提示 + 重试按钮，别显示「已呈现全部」。
          renderLibraryLoadIncompleteNotice();
        } else if (libraryBackgroundPending) {
          sentinel.innerText = `题库载入中… (${renderedQuestionCount} / ${libraryEffectiveTotal()})`;
        } else if (serverSearchActive || (libraryOnDemandMode && libraryBackgroundOffset < libraryTotalCount)) {
          updateChunkSentinelStatus();
        } else if (renderedQuestionCount >= filteredQuestions.length) {
          sentinel.innerText = `— 已呈现全部 ${filteredQuestions.length} 道试题 —`;
        } else {
          sentinel.innerText = `向下滚动加载更多 (${renderedQuestionCount} / ${filteredQuestions.length})...`;
        }
      }
    }

    /**
     * 标准大卡片 HTML 模板
     */
    function renderSingleQuestionCardHtml(q) {
      const isFocused = currentActiveQuestionId === q.id;
      const isChecked = selectedQuestionIds.has(q.id);
      const inBasket = basketQuestionIds.has(q.id);
      const isFav = favoritesSet.has(q.id);
      const isAnalysisExpanded = expandedAnalysisQuestionIds.has(q.id);
      const qName = getQuestionDisplayName(q);

      return `
        <div 
          id="qcard_${q.id}"
          draggable="true"
          ondragstart="handleQuestionDragStart(event, '${q.id}')"
          ondragend="handleQuestionDragEnd(event)"
          onclick="focusQuestion('${q.id}')"
          ondblclick="openQuickLookModal('${q.id}')"
          oncontextmenu="openQuestionContextMenu(event, '${q.id}')"
          class="eagle-question-card bg-white rounded-lg border transition-all duration-150 p-3 cursor-pointer relative group ${
            isFocused ? 'border-emerald-500 shadow-sm ring-1 ring-emerald-500/20' : 'border-slate-200/80 hover:border-slate-300'
          }"
        >
          <!-- 卡片头部 -->
          <div class="flex items-center justify-between text-xs mb-2 pb-1.5 border-b border-slate-100 gap-2 whitespace-nowrap qc-card-head">
            <div class="flex items-center gap-2 shrink-0 whitespace-nowrap qc-card-head-left">
              <input 
                type="checkbox" 
                aria-label="选择题目 ${escapeHtml(questionIdentity(q))}"
                ${isChecked ? 'checked' : ''}
                onclick="event.stopPropagation(); toggleSelectQuestion('${q.id}', this.checked)"
                class="w-3.5 h-3.5 rounded text-emerald-600 border-slate-300 focus:ring-0 cursor-pointer"
              >
              <span class="font-bold text-slate-900 text-sm">${escapeHtml(questionIdentity(q))}</span>
              ${qName ? `<span onclick="event.stopPropagation(); focusInspectorNameInput('${q.id}')" class="px-2 py-0.5 rounded bg-emerald-50 text-emerald-800 border border-emerald-200/80 font-bold text-xs truncate max-w-[240px] cursor-pointer hover:bg-emerald-100 transition-colors" title="题目名称：${escapeHtml(qName)}（点击可修改）">${escapeHtml(qName)}</span>` : ''}
              <span class="text-slate-300">·</span>
              <span class="text-slate-600 font-medium">${escapeHtml(q.questionType)}</span>
              ${q.isSourceImage ? '<span class="px-1.5 py-0.5 rounded bg-amber-50 text-amber-800 border border-amber-200/80 text-[10px] font-semibold">原图题</span>' : ''}
              ${pendingOcrUpgradeIds.has(String(q.id)) ? '<span class="px-1.5 py-0.5 rounded bg-sky-50 text-sky-700 border border-sky-200/80 text-[10px] font-semibold">⏳ AI 转文字中</span>' : ''}
              ${Array.isArray(q.evidenceSources) && q.evidenceSources.length > 0 ? `<button type="button" onclick="event.stopPropagation(); openOriginalPaperModal('${escapeInlineJsArg(q.documentId || '')}', ${Number.isInteger(q.sourcePageIdx) ? q.sourcePageIdx : 0}, '${escapeInlineJsArg(q.source || '')}', '${escapeInlineJsArg(q.id)}')" class="px-1.5 py-0.5 rounded bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-200/90 text-[10px] font-semibold cursor-pointer transition-colors" title="该题合并归档了多份原卷或手写错题卷，点击切换核验证据">📄 证据(${1 + q.evidenceSources.length}源)</button>` : ''}
              ${Array.isArray(q.variantPeers) && q.variantPeers.length > 0 ? `<button type="button" onclick="event.stopPropagation(); openDedupCenterModal('groups')" class="px-1.5 py-0.5 rounded bg-indigo-50 hover:bg-indigo-100 text-indigo-700 border border-indigo-200/90 text-[10px] font-semibold cursor-pointer transition-colors" title="已绑定同源变式题组，组卷可一键换变式">🔄 变式(${1 + q.variantPeers.length})</button>` : ''}
              ${renderUsageBadgeHtml(q)}
              <span class="q-difficulty-stars text-amber-500 font-bold ml-1 transition-transform inline-block">${q.difficultyStars > 0 ? '★'.repeat(q.difficultyStars) : ''}</span>
              
              <button 
                id="star_btn_${q.id}"
                onclick="event.stopPropagation(); toggleFavorite('${q.id}')" 
                class="ml-1 inline-flex items-center justify-center p-0.5 rounded transition-all cursor-pointer ${isFav ? 'text-rose-500 scale-105' : 'text-slate-300 hover:text-rose-500'}"
                title="${isFav ? '已收藏此题（点击取消，快捷键: S）' : '收藏此题 (快捷键: S)'}"
              >
                ${getHeartIconSvg(isFav, 'w-3.5 h-3.5')}
              </button>

              ${hasQuestionOneNote(q) ? `
              <button 
                onclick="event.stopPropagation(); openOneNotePage('${q.id}')" 
                class="ml-1 text-[11px] font-semibold text-purple-700 bg-purple-50 hover:bg-purple-100 border border-purple-200/90 px-1.5 py-0.5 rounded flex items-center gap-1 cursor-pointer transition-colors shadow-2xs"
                title="OneNote 中有此题做题笔记（点击立即在 OneNote 中打开解答过程）"
              >
                <span>📝</span>
                <span>OneNote 有笔记</span>
              </button>
              ` : ''}
            </div>

            <div class="flex items-center gap-2 shrink-0 whitespace-nowrap qc-card-head-right"></div>
          </div>

          <!-- 题干与选项正文 (KaTeX 排版优雅呈现) -->
          <div class="eagle-q-stem text-slate-800 leading-relaxed overflow-x-auto">
            ${sanitizeMathHtml(q.content)}
          </div>

          <!-- 展开的解析区 (内联 0ms 秒开) -->
          <div id="analysis_box_${q.id}" class="${isAnalysisExpanded ? '' : 'hidden'} mt-3 pt-3 border-t border-slate-100 text-xs">
            ${renderAnalysisContentHtml(q)}
          </div>

          <!-- 卡片底部标签与精简操作栏 (其余丰富操作收纳进右击菜单与···更多菜单) -->
          <div class="mt-3 pt-2 flex items-center justify-between text-xs gap-2">
            <div class="flex flex-wrap gap-1 items-center">
              ${(q.tags || []).map(t => {
                const tagName = typeof t === 'string' ? t : (t.name || '');
                const tagId = (typeof t === 'object' && t && t.id) ? String(t.id) : '';
                const tagColor = (typeof t === 'object' && t.color) ? t.color : 'slate';
                const colorMap = {
                  emerald: 'bg-emerald-50 text-emerald-700 border-emerald-200/80',
                  blue: 'bg-blue-50 text-blue-700 border-blue-200/80',
                  purple: 'bg-purple-50 text-purple-700 border-purple-200/80',
                  amber: 'bg-amber-50 text-amber-700 border-amber-200/80',
                  slate: 'bg-slate-100 text-slate-600 border-slate-200/80'
                };
                const badgeCls = colorMap[tagColor] || colorMap.slate;
                const ctxAttr = tagId
                  ? ` onclick="onQuestionTagClick(event, '${escapeInlineJsArg(tagId)}')" oncontextmenu="openQuestionTagContextMenu(event, '${escapeInlineJsArg(q.id)}', '${escapeInlineJsArg(tagId)}')"`
                  : '';
                return `
                  <span${ctxAttr} class="eagle-q-tag px-2 py-0.5 rounded text-[11px] font-medium border ${badgeCls}">
                    ${escapeHtml(tagName)}
                  </span>
                `;
              }).join('')}
            </div>

            <div class="flex items-center gap-2 shrink-0 whitespace-nowrap">
              <button 
                id="btn_analysis_${q.id}"
                onclick="event.stopPropagation(); toggleAnalysisInstant('${q.id}')" 
                class="px-2.5 py-1 text-slate-600 hover:text-slate-900 hover:bg-slate-100 rounded font-medium transition-colors cursor-pointer shrink-0 whitespace-nowrap text-xs"
                title="展开或折叠卡片内参考解析与答案"
              >
                ${isAnalysisExpanded ? '收起解析' : '查看解析'}
              </button>

              ${q.sharedOneNoteIds?.length ? `<button onclick="event.stopPropagation(); SharedOneNote.open('${q.id}', API_BASE)" class="px-2 py-1 text-violet-700 hover:bg-violet-50 rounded text-xs" title="阅读随题保存的笔记，无需打开 OneNote">作者笔记</button>` : ''}

              <button 
                id="btn_basket_${q.id}"
                onclick="event.stopPropagation(); toggleBasketItem('${q.id}')" 
                class="px-3 py-1 rounded-md font-semibold text-xs transition-all cursor-pointer shrink-0 whitespace-nowrap shadow-2xs ${
                  inBasket 
                    ? 'bg-emerald-600 text-white hover:bg-emerald-700' 
                    : 'bg-emerald-50 text-emerald-700 hover:bg-emerald-100 border border-emerald-200/80'
                }"
                title="加入或移出试题篮 (快捷键: B)"
              >
                ${inBasket ? '✓ 已在试题篮' : '+ 试题篮'}
              </button>

              <button 
                onclick="event.stopPropagation(); openQuestionContextMenu(event, '${q.id}')" 
                class="p-1 px-1.5 text-slate-400 hover:text-slate-700 hover:bg-slate-100 rounded transition-colors cursor-pointer shrink-0 whitespace-nowrap text-sm font-bold leading-none tracking-widest"
                title="更多操作：复制图片/Markdown/编辑/审题/核验 (右键卡片也可直接打开)"
              >
                ···
              </button>
            </div>
          </div>
        </div>
      `;
    }

    /**
     * 紧凑单行题面流 HTML 模板 (Eagle 紧凑速览模式)
     */
    function renderCompactQuestionRowHtml(q) {
      const isChecked = selectedQuestionIds.has(q.id);
      const inBasket = basketQuestionIds.has(q.id);
      const isFav = favoritesSet.has(q.id);
      const isFocused = currentActiveQuestionId === q.id;
      const qName = getQuestionDisplayName(q);

      return `
        <div 
          id="qcard_${q.id}"
          draggable="true"
          ondragstart="handleQuestionDragStart(event, '${q.id}')"
          ondragend="handleQuestionDragEnd(event)"
          onclick="focusQuestion('${q.id}')"
          ondblclick="openQuickLookModal('${q.id}')"
          oncontextmenu="openQuestionContextMenu(event, '${q.id}')"
          class="compact-row bg-white rounded-lg border p-2.5 px-3 flex items-center justify-between gap-3 text-xs transition-all cursor-pointer shadow-2xs group hover:border-emerald-400 hover:shadow-xs ${
            isFocused ? 'border-emerald-500 ring-1 ring-emerald-500/20' : 'border-slate-200/90'
          }"
        >
          <!-- 左侧：题号、题型、星级、题干与行内公式 (独享弹性拉伸空间) -->
          <div class="flex items-center gap-2.5 min-w-0 flex-1">
            <input 
              type="checkbox" 
              aria-label="选择题目 ${escapeHtml(questionIdentity(q))}"
              ${isChecked ? 'checked' : ''}
              onclick="event.stopPropagation(); toggleSelectQuestion('${q.id}', this.checked)"
              class="w-3.5 h-3.5 rounded text-emerald-600 border-slate-300 focus:ring-0 cursor-pointer shrink-0"
            >
            <span class="font-bold text-slate-900 font-mono shrink-0">${escapeHtml(questionIdentity(q))}</span>
            ${qName ? `<span class="px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-800 border border-emerald-200/80 font-bold text-[11px] shrink-0 max-w-[160px] truncate" title="题目名称：${escapeHtml(qName)}">${escapeHtml(qName)}</span>` : ''}
            <span class="px-1.5 py-0.5 rounded text-[10px] bg-slate-100 text-slate-700 font-medium shrink-0 whitespace-nowrap">${escapeHtml(q.questionType)}</span>
            <span class="q-difficulty-stars text-amber-500 font-bold shrink-0 text-[11px] whitespace-nowrap transition-transform inline-block">${q.difficultyStars > 0 ? '★'.repeat(q.difficultyStars) : ''}</span>
            <div class="eagle-compact-stem truncate text-slate-700 font-serif flex-1 min-w-0 leading-normal text-xs" title="${q.isSourceImage ? '原图题：正文是原卷裁片' : escapeHtml((q.rawStem || '').replace(/\n+/g, ' '))}">
              ${inlineStemPreview(q)}
            </div>
          </div>

          <!-- 右侧：快捷操作按钮组 (防折行，在宽屏下辅助显示出处) -->
          <div class="flex items-center gap-1.5 shrink-0 whitespace-nowrap">
            ${Array.isArray(q.evidenceSources) && q.evidenceSources.length > 0 ? `<button type="button" onclick="event.stopPropagation(); openOriginalPaperModal('${escapeInlineJsArg(q.documentId || '')}', ${Number.isInteger(q.sourcePageIdx) ? q.sourcePageIdx : 0}, '${escapeInlineJsArg(q.source || '')}', '${escapeInlineJsArg(q.id)}')" class="px-1.5 py-0.5 rounded text-[10px] font-semibold text-amber-800 bg-amber-50 hover:bg-amber-100 border border-amber-200/90 cursor-pointer shrink-0">📄 ${1 + q.evidenceSources.length}源</button>` : ''}
            ${Array.isArray(q.variantPeers) && q.variantPeers.length > 0 ? `<span class="px-1.5 py-0.5 rounded text-[10px] font-semibold text-indigo-700 bg-indigo-50 border border-indigo-200/90 shrink-0">🔄 变式(${1 + q.variantPeers.length})</span>` : ''}
            ${renderUsageBadgeHtml(q)}
            ${hasQuestionOneNote(q) ? `
            <button 
              onclick="event.stopPropagation(); openOneNotePage('${q.id}')" 
              class="px-1.5 py-0.5 rounded text-[10px] font-semibold text-purple-700 bg-purple-50 hover:bg-purple-100 border border-purple-200/90 cursor-pointer transition-colors shrink-0 flex items-center gap-0.5"
              title="OneNote 中有此题做题笔记（点击立即在 OneNote 中打开解答过程）"
            >
              <span>📝</span>
              <span>有笔记</span>
            </button>
            ` : ''}
            <span class="text-[10px] text-slate-400 truncate max-w-[90px] hidden xl:inline-block font-mono" title="${escapeHtml(q.source)}">${escapeHtml(q.source)}</span>
            <button 
              onclick="event.stopPropagation(); openQuestionContextMenu(event, '${q.id}')" 
              class="p-1 px-1.5 text-slate-400 hover:text-slate-700 hover:bg-slate-100 rounded transition-colors cursor-pointer shrink-0 whitespace-nowrap text-xs font-bold leading-none tracking-widest"
              title="更多操作 (右键此行也可直接打开)"
            >
              ···
            </button>
            <button 
              id="compact_fav_btn_${q.id}"
              onclick="event.stopPropagation(); toggleFavorite('${q.id}')" 
              class="p-1 inline-flex items-center justify-center hover:bg-slate-100 rounded cursor-pointer shrink-0 transition-all ${isFav ? 'text-rose-500' : 'text-slate-400 hover:text-rose-500'}" 
              title="${isFav ? '已收藏此题（点击取消）' : '收藏试题'}"
            >
              ${getHeartIconSvg(isFav, 'w-3.5 h-3.5')}
            </button>

            <button 
              id="btn_basket_${q.id}"
              onclick="event.stopPropagation(); toggleBasketItem('${q.id}')" 
              class="px-2.5 py-0.8 rounded font-medium text-[11px] transition-all cursor-pointer shrink-0 whitespace-nowrap ${
                inBasket 
                  ? 'bg-emerald-600 text-white shadow-2xs hover:bg-emerald-700' 
                  : 'bg-emerald-50 text-emerald-700 hover:bg-emerald-100 border border-emerald-200'
              }"
            >
              ${inBasket ? '✓ 已入篮' : '+ 入篮'}
            </button>
          </div>
        </div>
      `;
    }

    function renderAnalysisContentHtml(q) {
      const savedSol = q.savedSolution && (
        q.savedSolution.answer
        || q.savedSolution.analysis
        || (Array.isArray(q.savedSolution.figures) && q.savedSolution.figures.length)
      ) ? q.savedSolution : null;
      const hasOfficial = Boolean(q.rawAnalysis || q.rawAnswer);
      const hasAi = Boolean(q.aiAnswer && (q.aiAnswer.analysis || q.aiAnswer.answer));

      if (savedSol) {
        return `
          <div class="space-y-2 bg-emerald-50/45 p-3.5 rounded-lg border border-emerald-200">
            <div class="flex items-center justify-between gap-2">
              <span class="font-bold text-emerald-950 text-xs">✓ 【正式答案与解析】</span>
              <button onclick="event.stopPropagation(); openSolutionEditorForId('${q.id}')" class="text-emerald-700 hover:text-emerald-900 text-[11px] font-semibold flex items-center gap-1 cursor-pointer shrink-0">
                <span>✎ 编辑正式解析</span>
              </button>
            </div>
            ${savedSol.answer ? `<div class="font-semibold text-emerald-900 text-xs">【答案】${escapeHtml(savedSol.answer)}</div>` : ''}
            ${savedSol.analysis ? `<div class="eagle-analysis-body text-slate-800 leading-relaxed font-serif text-xs">${renderEagleAnalysisWithFiguresHtml(savedSol.analysis, q.rawFigures, q.number || q.questionNumber || 1, { docId: q.documentId || '', number: q.number || q.questionNumber || 1, multi: figureMultiOf(q.documentId || '', q.number || q.questionNumber || 1) })}</div>` : ''}
            ${typeof SharedOneNote !== 'undefined' ? SharedOneNote.figuresHtml(savedSol, API_BASE) : ''}
          </div>
        `;
      }

      if (hasOfficial) {
        return `
          <div class="space-y-2 bg-slate-50 p-3.5 rounded-lg border border-slate-200">
            <div class="flex items-center justify-between gap-2">
              <span class="font-bold text-slate-900 text-xs">【原卷参考答案与解析】</span>
              <div class="flex items-center gap-2 shrink-0">
                <button onclick="event.stopPropagation(); openSolutionEditorForId('${q.id}')" class="text-emerald-700 hover:text-emerald-900 text-[11px] font-medium cursor-pointer">
                  <span>✎ 转为正式解析</span>
                </button>
                <button onclick="event.stopPropagation(); requestAiReAnalysis('${q.id}')" class="text-emerald-700 hover:text-emerald-900 text-[11px] font-medium flex items-center gap-1 cursor-pointer">
                  <span>⚡ AI 补充推导</span>
                </button>
              </div>
            </div>
            ${q.rawAnswer ? `<div class="font-semibold text-emerald-800 text-xs">【答案】${escapeHtml(q.rawAnswer)}</div>` : ''}
            <div class="eagle-analysis-body text-slate-700 leading-relaxed font-serif text-xs">${renderEagleAnalysisWithFiguresHtml(q.rawAnalysis, q.rawFigures, q.number || q.questionNumber || 1, { docId: q.documentId || '', number: q.number || q.questionNumber || 1, multi: figureMultiOf(q.documentId || '', q.number || q.questionNumber || 1) })}</div>
          </div>
        `;
      }

      if (hasAi) {
        return `
          <div class="space-y-2 bg-emerald-50/50 p-3.5 rounded-lg border border-emerald-200/90">
            <div class="flex items-center justify-between gap-2">
              <div class="flex items-center gap-1.5">
                <span class="font-bold text-emerald-950 text-xs">⚡ AI 智能解析与考点推导</span>
                <span class="text-[10px] px-1.5 py-0.2 rounded bg-emerald-200/60 text-emerald-900 font-mono">${escapeHtml((q.aiAnswer && q.aiAnswer.engine) || 'AI')} 推导</span>
              </div>
              <div class="flex items-center gap-2 shrink-0">
                <button onclick="event.stopPropagation(); openSolutionEditorForId('${q.id}')" class="text-emerald-700 hover:text-emerald-900 text-[11px] font-medium cursor-pointer">
                  <span>✎ 编辑并保存</span>
                </button>
                <button onclick="event.stopPropagation(); requestAiReAnalysis('${q.id}')" class="text-emerald-700 hover:text-emerald-900 text-[11px] font-medium flex items-center gap-1 cursor-pointer">
                  <span>↻ 重新推导</span>
                </button>
              </div>
            </div>
            ${q.aiAnswer.answer ? `<div class="font-semibold text-emerald-900 text-xs">【参考答案】${escapeHtml(q.aiAnswer.answer)}</div>` : ''}
            <div class="eagle-analysis-body text-slate-800 leading-relaxed font-serif text-xs">${escapeHtml(String(q.aiAnswer.analysis || '').trim())}</div>
          </div>
        `;
      }

      return `
        <div class="space-y-2 bg-amber-50/50 p-3.5 rounded-lg border border-amber-200/70" id="analysis_prompt_${q.id}">
          <div class="flex items-center justify-between gap-2">
            <span class="text-amber-900 text-xs">原卷暂无官方解析。</span>
            <div class="flex items-center gap-2 shrink-0">
              <button
                onclick="event.stopPropagation(); openSolutionEditorForId('${q.id}')"
                class="px-2.5 py-1 bg-white hover:bg-slate-50 text-slate-700 border border-slate-200 rounded font-medium shadow-2xs transition-colors text-xs cursor-pointer"
              >
                <span>✎ 录入正式解析</span>
              </button>
              <button 
                onclick="event.stopPropagation(); requestAiReAnalysis('${q.id}')" 
                class="px-2.5 py-1 bg-emerald-600 hover:bg-emerald-700 text-white rounded font-medium shadow-2xs transition-colors flex items-center gap-1 text-xs cursor-pointer"
              >
                <span>⚡ AI 一键生成推导与解析</span>
              </button>
            </div>
          </div>
        </div>
      `;
    }

    function toggleAnalysisInstant(qid) {
      const box = document.getElementById(`analysis_box_${qid}`);
      const btn = document.getElementById(`btn_analysis_${qid}`);
      if (!box) return;

      const isHidden = box.classList.contains('hidden');
      if (isHidden) {
        box.classList.remove('hidden');
        if (btn) btn.innerText = '收起解析';
        expandedAnalysisQuestionIds.add(qid);
        if (!box.dataset.katexDone) {
          triggerKaTeX(box);
          box.dataset.katexDone = 'true';
        }
        const qObj = questionsData.find(x => String(x.id) === String(qid));
        if (qObj) eagleVirtualList.cacheExpandedAnalysis(qObj, box);
        else eagleVirtualList.measureMountedCards(false);
      } else {
        box.classList.add('hidden');
        if (btn) btn.innerText = '查看解析';
        expandedAnalysisQuestionIds.delete(qid);
        eagleVirtualList.measureMountedCards(false);
      }
    }

    // ================= 真 AI 生成链路（B1：一次点击 = 排队两个后台任务） =================
    const AI_POLL_INTERVAL_MS = 2500;
    const AI_POLL_TIMEOUT_MS = 300000;
    const AI_QUEUE_SLOW_WARN_MS = 15000;
    const AI_RUNNING_SLOW_WARN_MS = 60000;
    // 排队/生成超过这个时间仍没结果，就不当「进行中」了——否则右栏会一直转圈、
    // 「重新生成」按钮也被锁死（真机上见过卡了将近两天的 queued）。
    const AI_TAG_STALE_MS = AI_POLL_TIMEOUT_MS;

    // 追踪每道题的 AI 标签建议生成进度（用于在右栏卡片实时显示阶段与已耗时）
    const aiTagJobStateByQuestion = new Map();
    const aiTagPollingPausedQuestions = new Set();
    let aiTagTimerHandle = null;

    /**
     * 将毫秒耗时格式化为 mm:ss（超过 1 小时则为 hh:mm:ss）
     * @param {number} ms 耗时毫秒数
     * @returns {string} 格式化后的计时文本
     */
    function formatAiElapsed(ms) {
      const totalSec = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
      const hours = Math.floor(totalSec / 3600);
      const mins = Math.floor((totalSec % 3600) / 60);
      const secs = totalSec % 60;
      const pad = (n) => String(n).padStart(2, '0');
      return hours > 0 ? `${pad(hours)}:${pad(mins)}:${pad(secs)}` : `${pad(mins)}:${pad(secs)}`;
    }

    /**
     * 解析题目当前的 AI 标签生成进行中状态（优先本地实时追踪，其次后端 queued/running 建议）
     * @param {Object} q 题目对象
     * @returns {Object|null} 进度对象或 null
     */
    function tagSuggestionAgeMs(suggestion) {
      if (!suggestion) return 0;
      const createdAt = Date.parse(suggestion.created_at || '') || 0;
      const updatedAt = Date.parse(suggestion.updated_at || '') || createdAt;
      const anchor = suggestion.status === 'running' ? updatedAt : createdAt;
      if (!anchor) return 0;
      return Math.max(0, Date.now() - anchor);
    }

    function isTagSuggestionStale(suggestion) {
      if (!suggestion) return false;
      if (suggestion.status !== 'queued' && suggestion.status !== 'running') return false;
      return tagSuggestionAgeMs(suggestion) >= AI_TAG_STALE_MS;
    }

    function resolveTagSuggestionProgress(q) {
      if (!q || !q.id) return null;
      // 轮询超时后进了暂停集合：不要再拿后端 queued 冒充「正在进行」。
      if (aiTagPollingPausedQuestions.has(q.id)) return null;
      const active = aiTagJobStateByQuestion.get(q.id);
      if (active) {
        const age = Math.max(0, Date.now() - (active.startedAt || active.queuedAt || Date.now()));
        if (age >= AI_TAG_STALE_MS) {
          aiTagJobStateByQuestion.delete(q.id);
          aiTagPollingPausedQuestions.add(q.id);
          return null;
        }
        return active;
      }
      const suggestion = q.tagSuggestion;
      if (!suggestion || (suggestion.status !== 'queued' && suggestion.status !== 'running')) return null;
      if (isTagSuggestionStale(suggestion)) return null;
      const createdAt = Date.parse(suggestion.created_at || '') || Date.now();
      const updatedAt = Date.parse(suggestion.updated_at || '') || createdAt;
      return {
        status: suggestion.status,
        startedAt: suggestion.status === 'running' ? updatedAt : createdAt,
        queuedAt: createdAt,
        jobIds: suggestion.job_id ? [String(suggestion.job_id)] : [],
        fromServerSuggestion: true
      };
    }

    /**
     * 获取队列较久或长耗时提示文案
     * @param {string} status 任务状态
     * @param {number} elapsedMs 已耗时毫秒
     * @returns {string} 提示文本（无提示返回空串）
     */
    function getAiTagStatusHintText(status, elapsedMs, progress) {
      if (progress && progress.executor === 'assistant') {
        return '该排队属于旧版助手待办，点下方「⚡ 优先重生成」直接用已配 API 生成。';
      }
      if (progress && progress.workerActive === false && status === 'queued') {
        return '后台工作者当前未启动；请确认通过桌面应用或 tiyouju start 打开，也可点「× 取消」。';
      }
      if (status === 'queued' && elapsedMs >= AI_QUEUE_SLOW_WARN_MS) {
        return (progress && Number(progress.priority) < 10)
          ? '当前处于后台低优队列；点「⚡ 优先插队」立刻排到最前面。'
          : '排队有点久。可稍等，或点「↻ 取消并重试」重新排在队首。';
      }
      if (status === 'running' && elapsedMs >= AI_RUNNING_SLOW_WARN_MS) {
        return '还在生成中，复杂题可能要一两分钟；不需要继续等待可点「× 取消」。';
      }
      return '';
    }

    function stopAiTagTimerIfIdle() {
      const curr = questionsData.find(q => q.id === currentActiveQuestionId) || null;
      const hasCurrentProgress = Boolean(curr && resolveTagSuggestionProgress(curr));
      if (aiTagJobStateByQuestion.size === 0 && !hasCurrentProgress) {
        if (aiTagTimerHandle != null && typeof clearTimeout === 'function') {
          clearTimeout(aiTagTimerHandle);
        }
        aiTagTimerHandle = null;
        return true;
      }
      return false;
    }

    function tickAiTagElapsedDisplay() {
      aiTagTimerHandle = null;
      if (stopAiTagTimerIfIdle()) return;
      const curr = questionsData.find(q => q.id === currentActiveQuestionId) || null;
      const progress = curr ? resolveTagSuggestionProgress(curr) : null;
      if (progress) {
        const elapsedMs = Math.max(0, Date.now() - (progress.startedAt || Date.now()));
        const elapsedEl = document.getElementById('aiTagElapsedText');
        if (elapsedEl) {
          elapsedEl.innerText = formatAiElapsed(elapsedMs);
        }
        const hintEl = document.getElementById('aiTagStatusHint');
        if (hintEl) {
          const hintText = getAiTagStatusHintText(progress.status, elapsedMs, progress);
          if (hintText) {
            hintEl.innerText = hintText;
            hintEl.classList.remove('hidden');
          } else {
            hintEl.innerText = '';
            hintEl.classList.add('hidden');
          }
        }
      }
      if (typeof setTimeout === 'function') {
        aiTagTimerHandle = setTimeout(tickAiTagElapsedDisplay, 1000);
      }
    }

    function ensureAiTagTimer() {
      if (aiTagTimerHandle != null || typeof setTimeout !== 'function') return;
      aiTagTimerHandle = setTimeout(tickAiTagElapsedDisplay, 1000);
    }

    /**
     * 恢复对后端仍处于 queued/running 的标签建议任务的轮询
     * @param {Object} q 题目对象
     */
    function resumeTagSuggestionPollingIfNeeded(q) {
      if (!q || !q.id) return;
      if (aiTagJobStateByQuestion.has(q.id) || aiTagPollingPausedQuestions.has(q.id)) return;
      const suggestion = q.tagSuggestion;
      if (!suggestion || (suggestion.status !== 'queued' && suggestion.status !== 'running')) return;
      // 已经过期的旧队列不要自动续轮询，否则一打开题库又空转五分钟。
      if (isTagSuggestionStale(suggestion)) {
        aiTagPollingPausedQuestions.add(q.id);
        return;
      }
      const createdAt = Date.parse(suggestion.created_at || '') || Date.now();
      const updatedAt = Date.parse(suggestion.updated_at || '') || createdAt;
      aiTagJobStateByQuestion.set(q.id, {
        status: suggestion.status,
        startedAt: suggestion.status === 'running' ? updatedAt : createdAt,
        queuedAt: createdAt,
        jobIds: suggestion.job_id ? [String(suggestion.job_id)] : [],
        polling: true
      });
      ensureAiTagTimer();
      pollTagSuggestionUntilSettled(q.id, { silent: true });
    }

    /**
     * 轮询指定题目的标签建议任务直到完成、失败或超时
     * @param {string} qid 题目 ID
     * @param {Object} opts 配置项（silent 为 true 时静默刷新界面不弹成功提示）
     */
    async function pollTagSuggestionUntilSettled(qid, opts = {}) {
      const q = questionsData.find(item => item.id === qid);
      if (!q) {
        aiTagJobStateByQuestion.delete(qid);
        stopAiTagTimerIfIdle();
        return;
      }
      const state = aiTagJobStateByQuestion.get(qid);
      if (!state) return;

      const deadline = Date.now() + AI_POLL_TIMEOUT_MS;
      while (Date.now() < deadline) {
        await new Promise(r => setTimeout(r, AI_POLL_INTERVAL_MS));
        const currentState = aiTagJobStateByQuestion.get(qid);
        if (!currentState) return;

        const { jobs: list, workerActive, error: jobReadError } = await fetchLibraryJobs(qid, 'tags');
        if (jobReadError) {
          // 读不到任务状态，不是「任务还在跑」。空转到 5 分钟再谎报「仍在后台排队」是骗人。
          aiTagJobStateByQuestion.delete(qid);
          aiTagPollingPausedQuestions.add(qid);
          if (q.tagJobReadError !== jobReadError) {
            q.tagJobReadError = jobReadError;
            if (currentActiveQuestionId === qid) renderRightInspector();
          }
          stopAiTagTimerIfIdle();
          showToast('读不到标签建议的任务状态：' + jobReadError + '。后台可能还在跑，过一会儿点「重新生成建议」再试一次。', 'error');
          return;
        }
        q.tagJobReadError = '';
        let mine = currentState.jobIds.length
          ? list.filter(j => currentState.jobIds.includes(String(j.id)))
          : list.filter(j => j && j.kind === 'tags' && (j.status === 'queued' || j.status === 'running'));
        if (!mine.length && !currentState.jobIds.length && list.length) {
          mine = [list[0]];
        }
        if (!mine.length) continue;

        if (!currentState.jobIds.length) {
          currentState.jobIds = mine.map(j => String(j.id));
        }

        const activeJobs = mine.filter(j => j.status === 'queued' || j.status === 'running');
        if (activeJobs.length) {
          const runningJob = activeJobs.find(j => j.status === 'running');
          const primaryJob = runningJob || activeJobs[0];
          const nextStatus = runningJob ? 'running' : 'queued';
          const nextQueueAhead = (primaryJob && typeof primaryJob.queue_ahead === 'number') ? primaryJob.queue_ahead : null;
          const nextPriority = (primaryJob && typeof primaryJob.priority === 'number') ? primaryJob.priority : currentState.priority || 0;
          const nextExecutor = (primaryJob && primaryJob.executor) || currentState.executor || 'api';
          const changed = currentState.status !== nextStatus
            || currentState.queueAhead !== nextQueueAhead
            || currentState.priority !== nextPriority
            || currentState.executor !== nextExecutor
            || currentState.workerActive !== workerActive;
          currentState.queueAhead = nextQueueAhead;
          currentState.priority = nextPriority;
          currentState.executor = nextExecutor;
          currentState.workerActive = workerActive;
          if (currentState.status !== nextStatus) {
            currentState.status = nextStatus;
            const refTime = runningJob
              ? (Date.parse(runningJob.started_at || runningJob.updated_at || '') || Date.now())
              : (Date.parse(activeJobs[0].created_at || '') || currentState.startedAt);
            currentState.startedAt = refTime;
            if (q.tagSuggestion) q.tagSuggestion.status = nextStatus;
          }
          if (changed && currentActiveQuestionId === qid) renderRightInspector();
          continue;
        }

        const failed = mine.filter(j => j.status === 'failed');
        aiTagJobStateByQuestion.delete(qid);
        aiTagPollingPausedQuestions.delete(qid);
        await refreshQuestionSolution(q);
        if (currentActiveQuestionId === qid) renderRightInspector();
        stopAiTagTimerIfIdle();
        if (!opts.silent) {
          if (failed.length) showToast('生成失败：' + (failed[0].error || '未知错误'), 'error');
          else showToast('标签建议已生成，在右侧点一下即可采纳', 'success');
        }
        return;
      }

      // 超过前端轮询窗口时保留后端真实状态展示，并暂停自动续轮询以免后台空转
      aiTagJobStateByQuestion.delete(qid);
      aiTagPollingPausedQuestions.add(qid);
      await refreshQuestionSolution(q);
      if (currentActiveQuestionId === qid) renderRightInspector();
      stopAiTagTimerIfIdle();
      if (!opts.silent) {
        showToast('仍在后台排队或处理中，已显示实时耗时；可稍后刷新或点重新生成查看', 'info');
      }
    }

    function aiBoxSpinner(text) {
      return `
        <div class="p-3.5 bg-emerald-50/60 rounded-lg border border-emerald-200 text-xs text-emerald-900 flex items-center gap-2">
          <svg class="animate-spin h-4 w-4 text-emerald-600 shrink-0" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24">
            <circle class="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" stroke-width="4"></circle>
            <path class="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
          </svg>
          <span>${escapeHtml(text)}</span>
        </div>
      `;
    }

    function aiBoxError(text) {
      return `
        <div class="p-3.5 bg-rose-50 rounded-lg border border-rose-200 text-xs text-rose-800">
          <div class="font-semibold mb-1">AI 没有生成成功</div>
          <div>${escapeHtml(text)}</div>
        </div>
      `;
    }

    async function queueLibraryJob(kind, publicationId, extra) {
      const payload = Object.assign({ kind: kind, ids: [publicationId] }, extra || {});
      const res = await fetch(`${API_BASE}/api/library/jobs`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-QB-Request': '1',
          'Referer': window.location.href
        },
        body: JSON.stringify(payload)
      });
      let body = null;
      try { body = await res.json(); } catch (e) { body = null; }
      if (!res.ok) throw new Error((body && body.error) || `排队失败（HTTP ${res.status}）`);
      return body || {};
    }

    // 读不到任务状态 ≠ 没有任务。
    // 以前这里失败就返回空数组，轮询会一路空转到 5 分钟超时，
    // 最后对外说「AI 还在后台跑」——那是拿「读不到」冒充「还在跑」。
    // 现在失败必须把原因带出来，由调用方如实告诉用户。
    async function fetchLibraryJobs(publicationId, scope) {
      const suffix = scope === 'tags' ? '&tag_scope=true' : '&solution_scope=true';
      try {
        const res = await fetch(`${API_BASE}/api/library/jobs?ids=${encodeURIComponent(publicationId)}${suffix}`, {
          headers: { 'X-QB-Request': '1', 'Referer': window.location.href },
          cache: 'no-store'
        });
        if (!res.ok) {
          return { jobs: [], error: `读取任务状态失败（HTTP ${res.status}）` };
        }
        const body = await res.json();
        return {
          jobs: Array.isArray(body.jobs) ? body.jobs : [],
          workerActive: typeof body.worker_active === 'boolean' ? body.worker_active : null,
          error: ''
        };
      } catch (e) {
        return { jobs: [], workerActive: null, error: `读取任务状态失败：${(e && e.message) || '网络错误'}` };
      }
    }

    // AI 初稿的真正去处。
    // 后端在 solution_scope=true 时只把 AI 结果写进 job.result，
    // 不写 publication.extras.ai_answer —— 所以 /api/library/{id}/solution 的
    // ai_answer 字段是 null，AI 草稿只能从任务结果里取。
    function applyAnswerJobResult(q, jobs) {
      if (!q || !Array.isArray(jobs)) return false;
      const done = jobs.filter(j => j && j.kind === 'answer' && j.status === 'done' && j.result);
      if (!done.length) return false;
      // 取最新一条
      done.sort((a, b) => (String(b.updated_at || b.id)).localeCompare(String(a.updated_at || a.id)));
      const res = done[0].result;
      const answer = typeof res.answer === 'string' ? res.answer : '';
      const analysis = typeof res.analysis === 'string' ? res.analysis : '';
      if (!answer && !analysis) return false;
      q.aiAnswer = {
        answer,
        analysis,
        engine: res.engine || res.model || 'AI',
        fingerprint: res.fingerprint || ''
      };
      q.hasAnswer = Boolean(answer) || q.hasAnswer;
      q.hasAnalysis = Boolean(analysis) || q.hasAnalysis;
      return true;
    }

    // 把后端回填的答案/解析/标签建议写回前端题目对象（真值，不造假）
    function applyAiPayloadToQuestion(q, item) {
      if (!q || !item) return;
      const solution = item.solution || null;
      if (Object.prototype.hasOwnProperty.call(item, 'solution')) {
        q.savedSolution = solution;
        if (solution && (solution.answer || solution.analysis || (Array.isArray(solution.figures) && solution.figures.length))) {
          q.hasAnswer = Boolean(solution.answer) || q.hasAnswer;
          q.hasAnalysis = Boolean(solution.analysis) || q.hasAnalysis;
        }
      }
      const ai = item.ai_answer || (item.extras && item.extras.ai_answer) || null;
      if (ai && (ai.analysis || ai.answer)) {
        q.aiAnswer = ai;
        q.hasAnalysis = Boolean(ai.analysis) || q.hasAnalysis;
        q.hasAnswer = Boolean(ai.answer) || q.hasAnswer;
      } else if (!q.aiAnswer && solution && (solution.analysis || solution.answer)) {
        // 正式解析里若没有 AI 标记，只能算「人工/原卷解析」，
        // 绝不能冒充 AI 初稿 —— 否则「AI 初稿对照」框里显示的是人写的东西。
        q.aiAnswer = {
          answer: solution.answer || '',
          analysis: solution.analysis || '',
          engine: solution.engine || '人工解析',
          manual: true
        };
        q.hasAnalysis = true;
        q.hasAnswer = true;
      }
      if (item.tag_suggestion) {
        q.tagSuggestion = item.tag_suggestion;
        q.aiSuggestedTags = buildPendingTagSuggestions(item.tag_suggestion, q.tags);
      }
      if (typeof item.tag_revision === 'number') q.tagRevision = item.tag_revision;
    }

    async function refreshQuestionSolution(q) {
      try {
        // 后台跑完的答案任务，结果只在 job.result 里，先把它捞回来。
        try {
          const { jobs } = await fetchLibraryJobs(q.id, 'answer');
          applyAnswerJobResult(q, jobs);
        } catch (e) { /* 拿不到就当没有 */ }
        const res = await fetch(`${API_BASE}/api/library/${q.id}`, {
          headers: { 'X-QB-Request': '1', 'Referer': window.location.href },
          cache: 'no-store'
        });
        // 读不到详情不是「没有详情」。记下来，渲染层才能说「读不到」而不是说「没有」。
        if (!res.ok) {
          if (q) q.detailReadError = `读取失败（HTTP ${res.status}）`;
          return null;
        }
        const data = await res.json();
        // 单题详情接口的载荷是 {publication:{...}, versions, history, ...}，
        // 取错字段会让 AI 标签建议整块丢失（右栏永远显示「暂无待采纳建议」）。
        const item = data.publication || data.item || data;
        applyAiPayloadToQuestion(q, item);
        if (q) q.detailReadError = '';
        return item;
      } catch (e) {
        console.warn('refreshQuestionSolution failed:', e);
        if (q) q.detailReadError = (e && e.message) || '读取失败';
        return null;
      }
    }

    function renderAiResultHtml(q, errs) {
      const a = q.aiAnswer || {};
      const pendingCount = (q.aiSuggestedTags || []).length;
      const engine = a.engine || 'AI';
      return `
        <div class="space-y-2.5 bg-emerald-50/60 p-3.5 rounded-lg border border-emerald-200">
          <div class="flex items-center justify-between gap-2">
            <span class="font-bold text-emerald-950 text-xs flex items-center gap-1.5">
              <span>⚡ AI 解析（${escapeHtml(engine)}）</span>
              <span class="text-[10px] px-1.5 py-0.2 rounded bg-emerald-200/60 text-emerald-900 font-mono">未核对</span>
            </span>
            <button
              onclick="saveAiSolutionToBank('${q.id}')"
              class="px-2 py-0.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded text-[11px] font-medium shadow-2xs transition-colors cursor-pointer shrink-0"
            >
              💾 采纳并保存为正式解析
            </button>
          </div>
          ${a.answer ? `<div class="font-semibold text-emerald-900 text-xs">【参考答案】${escapeHtml(a.answer)}</div>` : ''}
          <div class="eagle-analysis-body text-slate-800 leading-relaxed font-serif text-xs">${escapeHtml(String(a.analysis || '').trim())}</div>
          ${pendingCount ? `<div class="text-[11px] text-emerald-800">已同时生成 ${pendingCount} 条标签建议，去右侧「AI 建议」点一下即可采纳。</div>` : ''}
          ${(errs && errs.length) ? `<div class="text-[11px] text-rose-700">${errs.map(e => escapeHtml(e)).join('；')}</div>` : ''}
        </div>
      `;
    }

    const EAGLE_PROVIDER_LABELS = {
      minimax: 'MiniMax',
      modelscope: '魔搭',
      siliconflow: '硅基流动',
      deepseek: 'DeepSeek',
      nvidia: '英伟达 NIM',
      zhipu: '智谱 BigModel',
      openrouter: 'OpenRouter 免费池',
      gemini: 'Google Gemini',
      opencode_go: 'OpenCode Go',
      doubao: '豆包',
      custom: '其他兼容服务'
    };

    function eagleProviderLabel(key) {
      return EAGLE_PROVIDER_LABELS[key] || key || '未选择';
    }

    function pickReadyAnswerProvider(cfg) {
      const keys = (cfg && cfg.keys) || {};
      const order = ['minimax', 'modelscope', 'siliconflow', 'opencode_go', 'deepseek', 'nvidia', 'zhipu', 'openrouter', 'gemini', 'doubao', 'custom'];
      for (const k of order) {
        if (keys[k] && keys[k].configured) return k;
      }
      return '';
    }

    async function fetchLibraryAiStatusSafe() {
      try {
        const cfgRes = await fetch(`${API_BASE}/api/settings/library-ai`, {
          headers: { 'X-QB-Request': '1', 'Referer': window.location.href },
          cache: 'no-store'
        });
        if (cfgRes.ok) return await cfgRes.json();
      } catch (e) { /* 读不到则交由后端排队接口返回具体提示 */ }
      return null;
    }

    function renderAiSetupActionCard(cfg, qid, mode) {
      const providerName = eagleProviderLabel(cfg && cfg.provider);
      const readyFallback = pickReadyAnswerProvider(cfg);
      const readyLabel = eagleProviderLabel(readyFallback);
      const canSelfVerify = Boolean(cfg && cfg.configured && !cfg.verified);
      const canSwitchAndVerify = Boolean(!cfg?.configured && readyFallback);
      const isTags = mode === 'tags';
      const unverifiedReason = String((cfg && cfg.unverified_reason) || '').trim();

      const headline = canSelfVerify
        ? (unverifiedReason
          ? `「${providerName}${cfg.model ? ' · ' + cfg.model : ''}」上次连接校验失效（${unverifiedReason}），请重新点一次连接测试。`
          : `已保存「${providerName}${cfg.model ? ' · ' + cfg.model : ''}」密钥，首次使用需先点一次连接测试。`)
        : canSwitchAndVerify
          ? `当前答题服务「${providerName}」未填密钥；检测到你已配好「${readyLabel}」密钥，点下方一键切换即可使用。`
          : `还没有填好「${providerName}」密钥或模型参数，暂时无法直接调用 AI 生成${isTags ? '标签' : '答案'}。`;

      const actionHandler = `quickActivateEagleAi('${qid}', '${mode}', '${canSwitchAndVerify ? readyFallback : ''}')`;
      const actionLabel = canSelfVerify
        ? `⚡ 确认测试连接并立即生成${isTags ? '标签' : '解析'}`
        : `⚡ 一键改用 ${readyLabel} 并生成${isTags ? '标签' : '解析'}`;

      if (isTags) {
        return `
          <div class="eagle-ai-setup">
            <div class="eagle-ai-setup-title">需要先完成 API 就绪检查</div>
            <div>${escapeHtml(headline)}</div>
            <div class="flex flex-wrap items-center gap-3 pt-0.5">
              ${(canSelfVerify || canSwitchAndVerify) ? `
                <button type="button" onclick="${actionHandler}" class="eagle-ai-action is-primary">
                  ${escapeHtml(actionLabel.replace(/^⚡\s*/, ''))}
                </button>
              ` : ''}
              <a href="/settings#ai" class="eagle-ai-action">前往设置</a>
            </div>
          </div>
        `;
      }
      return `
        <div class="p-3.5 bg-amber-50/70 rounded-lg border border-amber-200 text-xs text-amber-950 space-y-2">
          <div class="font-semibold">AI 服务尚未就绪</div>
          <div class="leading-relaxed">${escapeHtml(headline)}</div>
          <div class="flex flex-wrap items-center gap-1.5 pt-0.5">
            ${(canSelfVerify || canSwitchAndVerify) ? `
              <button type="button" onclick="${actionHandler}" class="px-2 py-1 rounded bg-emerald-600 hover:bg-emerald-700 text-white font-medium cursor-pointer transition-colors">
                ${escapeHtml(actionLabel)}
              </button>
            ` : ''}
            <a href="/settings#ai" class="px-2 py-1 rounded bg-white border border-amber-300 hover:bg-amber-50 text-amber-900 font-medium inline-block">
              前往设置 →
            </a>
          </div>
        </div>
      `;
    }

    async function quickActivateEagleAi(qid, mode, switchProvider) {
      const q = questionsData.find(item => item.id === qid);
      const box = document.getElementById(`analysis_box_${qid}`) || document.getElementById(`qlAiStatusHost_${qid}`);
      if (mode === 'answer' && box) {
        box.innerHTML = aiBoxSpinner(switchProvider ? `正在切换到「${eagleProviderLabel(switchProvider)}」并测试连接…` : '正在运行一次连接测试，请稍候…');
      } else {
        showToast(switchProvider ? `正在切换到「${eagleProviderLabel(switchProvider)}」并测试连接…` : '正在测试 API 连接…', 'info');
      }
      try {
        if (switchProvider) {
          const saveRes = await fetch(`${API_BASE}/api/settings/api-config`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'X-QB-Request': '1',
              'Referer': window.location.href
            },
            body: JSON.stringify({
              answering: {
                mode: 'api',
                provider: switchProvider,
                features: { ai_answer: true, knowledge_tags: true }
              }
            })
          });
          const saveBody = await saveRes.json().catch(() => null);
          if (!saveRes.ok) throw new Error((saveBody && saveBody.error) || `切换服务失败（HTTP ${saveRes.status}）`);
        }
        const testRes = await fetch(`${API_BASE}/api/settings/api-config/test`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-QB-Request': '1',
            'Referer': window.location.href
          },
          body: JSON.stringify({ target: 'answering', confirm: true })
        });
        const testBody = await testRes.json().catch(() => null);
        if (!testRes.ok || (testBody && testBody.ok === false)) {
          throw new Error((testBody && (testBody.error || testBody.message)) || `连接测试失败（HTTP ${testRes.status}）`);
        }
        if (q) {
          q.tagIssue = null;
          q.tagJobReadError = '';
        }
        if (mode === 'tags') {
          await enableKnowledgeTagsAndGenerate(qid, { skipPrompt: true });
        } else {
          await requestAiReAnalysis(qid);
        }
      } catch (e) {
        const msg = (e && e.message) || '连接测试失败';
        if (mode === 'answer' && box) {
          box.innerHTML = aiBoxError(msg + '（请点击前往「设置 → API 配置」检查模型 ID 与密钥余额）');
        } else if (q) {
          q.tagJobReadError = msg;
          if (currentActiveQuestionId === qid) renderRightInspector();
          showToast(msg, 'error');
        }
      }
    }

    async function enableKnowledgeTagsAndGenerate(qid, { skipPrompt = false } = {}) {
      const q = questionsData.find(item => item.id === qid);
      try {
        const res = await fetch(`${API_BASE}/api/settings/features`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-QB-Request': '1',
            'Referer': window.location.href
          },
          body: JSON.stringify({ features: { knowledge_tags: true } })
        });
        const body = await res.json().catch(() => null);
        if (!res.ok) throw new Error((body && body.error) || `开启失败（HTTP ${res.status}）`);
        if (q) q.tagIssue = null;
        if (!skipPrompt) showToast('已开启「AI 标签建议」', 'success');
        await regenerateTagSuggestions(qid, { skipPrecheck: true });
      } catch (e) {
        showToast((e && e.message) || '未能开启 AI 标签建议', 'error');
      }
    }

    async function requestAiReAnalysis(qid) {
      const box = document.getElementById(`analysis_box_${qid}`) || document.getElementById(`qlAiStatusHost_${qid}`);
      if (!box) return;
      const q = questionsData.find(item => item.id === qid);
      if (!q) return;

      box.classList.remove('hidden');
      const btn = document.getElementById(`btn_analysis_${qid}`);
      if (btn) btn.innerText = '收起解析';
      box.innerHTML = aiBoxSpinner('正在检查服务配置并排队 AI 任务…');

      const cfg = await fetchLibraryAiStatusSafe();
      if (cfg && cfg.api_ready === false) {
        box.innerHTML = renderAiSetupActionCard(cfg, qid, 'answer');
        return;
      }

      const features = (cfg && cfg.features) || {};
      // 明确点击单题「AI 一键生成推导与解析」时，即使全局开关关闭也始终生成这道题的答案；
      // 若全局「AI 标签建议」已开启，则顺便一起生成标签建议。
      const wantAnswer = true;
      const wantTags = features.knowledge_tags === true;

      box.innerHTML = aiBoxSpinner(wantTags ? '正在排队 AI 任务（答案解析 + 标签建议）…' : '正在排队 AI 答案解析任务…');

      const startedAt = Date.now();
      const jobIds = [];
      const tagJobIds = [];
      const problems = [];
      if (wantAnswer) {
        try {
          const res = await queueLibraryJob('answer', qid, { solution_scope: true, executor: 'api', priority: 'high' });
          (res.jobs || []).forEach(j => jobIds.push(String(j.id)));
        } catch (e) { problems.push('答案解析：' + e.message); }
      }
      if (wantTags) {
        try {
          const res = await queueLibraryJob('tags', qid, { retry: true, api_only: true, priority: 'high' });
          (res.jobs || []).forEach(j => {
            const id = String(j.id);
            jobIds.push(id);
            tagJobIds.push(id);
          });
          if (tagJobIds.length) {
            aiTagPollingPausedQuestions.delete(qid);
            const firstTagJob = res.jobs[0];
            aiTagJobStateByQuestion.set(qid, {
              status: firstTagJob.status === 'running' ? 'running' : 'queued',
              priority: typeof firstTagJob.priority === 'number' ? firstTagJob.priority : 10,
              queueAhead: typeof firstTagJob.queue_ahead === 'number' ? firstTagJob.queue_ahead : null,
              executor: firstTagJob.executor || 'api',
              startedAt: Date.parse(firstTagJob.started_at || firstTagJob.created_at || '') || Date.now(),
              queuedAt: Date.parse(firstTagJob.created_at || '') || Date.now(),
              jobIds: tagJobIds,
              polling: true
            });
            ensureAiTagTimer();
            if (currentActiveQuestionId === qid) renderRightInspector();
          }
        } catch (e) { problems.push('标签建议：' + e.message); }
      }
      if (!jobIds.length) {
        box.innerHTML = aiBoxError('没能排上队：' + (problems.join('；') || '未知错误'));
        return;
      }
      if (problems.length) showToast(problems.join('；'), 'error');

      const deadline = Date.now() + AI_POLL_TIMEOUT_MS;
      let settled = false;
      let jobReadError = '';
      while (Date.now() < deadline) {
        await new Promise(r => setTimeout(r, AI_POLL_INTERVAL_MS));
        const fetched = await Promise.all([fetchLibraryJobs(qid, 'answer'), fetchLibraryJobs(qid, 'tags')]);
        jobReadError = fetched.map(f => f.error).filter(Boolean).join('；');
        if (jobReadError) {
          // 读不到任务状态就停，别空转到超时再对外说「还在后台跑」。
          break;
        }
        const mine = fetched.flatMap(f => f.jobs).filter(j => jobIds.includes(String(j.id)));
        if (!mine.length) continue;

        // 同步更新右栏 AI 标签建议的实时状态与耗时
        if (tagJobIds.length) {
          const tagMine = fetched[1].jobs.filter(j => tagJobIds.includes(String(j.id)));
          const activeTag = tagMine.find(j => j.status === 'queued' || j.status === 'running');
          if (activeTag) {
            const state = aiTagJobStateByQuestion.get(qid);
            if (state && state.status !== activeTag.status) {
              state.status = activeTag.status;
              if (activeTag.status === 'running') {
                state.startedAt = Date.parse(activeTag.started_at || activeTag.updated_at || '') || Date.now();
              }
              if (currentActiveQuestionId === qid) renderRightInspector();
            }
          } else if (tagMine.length && aiTagJobStateByQuestion.has(qid)) {
            aiTagJobStateByQuestion.delete(qid);
            await refreshQuestionSolution(q);
            if (currentActiveQuestionId === qid) renderRightInspector();
            stopAiTagTimerIfIdle();
          }
        }

        const active = mine.filter(j => j.status === 'queued' || j.status === 'running');
        const done = mine.filter(j => j.status === 'done');
        const failed = mine.filter(j => j.status === 'failed');
        if (active.length) {
          box.innerHTML = aiBoxSpinner(`AI 正在处理（已完成 ${done.length}/${mine.length} · 已耗时 ${formatAiElapsed(Date.now() - startedAt)}）…`);
          continue;
        }
        settled = true;
        if (aiTagJobStateByQuestion.has(qid)) {
          aiTagJobStateByQuestion.delete(qid);
          stopAiTagTimerIfIdle();
        }
        await refreshQuestionSolution(q);
        applyAnswerJobResult(q, mine);
        renderRightInspector();
        const errs = failed.map(j => `${j.kind === 'tags' ? '标签建议' : '答案解析'}：${j.error || '失败'}`);
        const hasAi = q.aiAnswer && (q.aiAnswer.analysis || q.aiAnswer.answer);
        box.innerHTML = (errs.length && !hasAi) ? aiBoxError(errs.join('；')) : renderAiResultHtml(q, errs);
        triggerKaTeX(box);
        applyFilters();
        // 若快速审题弹窗正好停在当前题，同步刷新其中的解析分层区
        const qlModal = document.getElementById('quickLookModal');
        const activeQlQ = filteredQuestions[quickLookQuestionIndex];
        if (qlModal && !qlModal.classList.contains('hidden') && activeQlQ && activeQlQ.id === qid) {
          renderQuickLookModal();
        }
        break;
      }
      if (!settled) {
        if (aiTagJobStateByQuestion.has(qid)) {
          aiTagJobStateByQuestion.delete(qid);
          aiTagPollingPausedQuestions.add(qid);
          stopAiTagTimerIfIdle();
          if (currentActiveQuestionId === qid) renderRightInspector();
        }
        if (jobReadError) {
          // 读不到 ≠ 还在跑。这句必须说人话。
          box.innerHTML = aiBoxError('读不到 AI 任务状态：' + jobReadError + '。这里显示的是「读不到」，不是「还在后台跑」。过一会儿点「重新生成建议」再试一次。');
          showToast('读不到 AI 任务状态：' + jobReadError, 'error');
        } else {
          box.innerHTML = aiBoxError('AI 还在后台跑（超过 5 分钟没回），过一会儿刷新题库就能看到结果。');
        }
      }
    }

    async function cancelTagSuggestionJob(qid, { silent = false } = {}) {
      const q = questionsData.find(item => item.id === qid);
      const tracked = aiTagJobStateByQuestion.get(qid);
      let jobIds = tracked && Array.isArray(tracked.jobIds) ? tracked.jobIds.slice() : [];
      if (!jobIds.length && q && q.tagSuggestion && q.tagSuggestion.job_id) {
        jobIds = [String(q.tagSuggestion.job_id)];
      }
      if (!jobIds.length) {
        const { jobs } = await fetchLibraryJobs(qid, 'tags');
        jobIds = jobs.filter(j => j && (j.status === 'queued' || j.status === 'running')).map(j => String(j.id));
      }
      if (jobIds.length) {
        const resp = await fetch(`${API_BASE}/api/library/jobs/cancel`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-QB-Request': '1',
            'Referer': window.location.href
          },
          body: JSON.stringify({ ids: jobIds, solution_scope: false })
        });
        if (!resp.ok) {
          const err = await resp.json().catch(() => null);
          throw new Error((err && err.error) || `取消失败（HTTP ${resp.status}）`);
        }
      }
      aiTagJobStateByQuestion.delete(qid);
      aiTagPollingPausedQuestions.delete(qid);
      if (q) await refreshQuestionSolution(q);
      if (currentActiveQuestionId === qid) renderRightInspector();
      stopAiTagTimerIfIdle();
      if (!silent) showToast('已取消本次标签排队，可随时重新生成', 'info');
    }

    async function prioritizeTagSuggestionJob(qid) {
      const q = questionsData.find(item => item.id === qid);
      if (!q) return;
      try {
        const res = await queueLibraryJob('tags', qid, { retry: false, api_only: true, priority: 'high' });
        const refJob = (res.jobs && res.jobs[0]) || null;
        if (refJob) {
          const state = aiTagJobStateByQuestion.get(qid);
          if (state) {
            state.priority = typeof refJob.priority === 'number' ? refJob.priority : 10;
            state.queueAhead = typeof refJob.queue_ahead === 'number' ? refJob.queue_ahead : 0;
            state.executor = refJob.executor || 'api';
          }
        }
        if (currentActiveQuestionId === qid) renderRightInspector();
        showToast('已将该题插队到队列最前面，并行通道将优先处理', 'success');
      } catch (e) {
        showToast('插队失败：' + (e && e.message ? e.message : '未知错误'), 'error');
      }
    }

    // 只重跑标签建议（右侧「生成建议 / 取消并重试」入口：始终走直连 API + 高优先级插队）
    async function regenerateTagSuggestions(qid, opts = {}) {
      const q = questionsData.find(item => item.id === qid);
      if (!q) return;
      const forceRestart = Boolean(opts && opts.forceRestart);
      if (aiTagJobStateByQuestion.has(qid)) {
        if (!forceRestart) {
          showToast('标签建议正在生成中，可点「× 取消」或「↻ 取消并重试」', 'info');
          return;
        }
        try {
          await cancelTagSuggestionJob(qid, { silent: true });
        } catch (e) {
          showToast('未能取消原任务：' + (e && e.message ? e.message : '未知错误'), 'error');
          return;
        }
      }
      if (!opts.skipPrecheck && !forceRestart) {
        const cfg = await fetchLibraryAiStatusSafe();
        if (cfg && cfg.api_ready === false) {
          q.tagIssue = { kind: 'api', cfg };
          q.tagJobReadError = '';
          if (currentActiveQuestionId === qid) renderRightInspector();
          showToast('当前尚未完成答题/标签 API 就绪测试，请按右侧卡片提示一键处理', 'error');
          return;
        }
        if (cfg && cfg.features && cfg.features.knowledge_tags === false) {
          q.tagIssue = { kind: 'feature_off', cfg };
          q.tagJobReadError = '';
          if (currentActiveQuestionId === qid) renderRightInspector();
          showToast('「AI 标签建议」尚未开启，点右侧按钮即可一键开启并生成', 'info');
          return;
        }
      }
      q.tagIssue = null;
      aiTagPollingPausedQuestions.delete(qid);
      const localStart = Date.now();
      aiTagJobStateByQuestion.set(qid, {
        status: 'queuing',
        priority: 10,
        queueAhead: null,
        executor: 'api',
        workerActive: null,
        startedAt: localStart,
        queuedAt: localStart,
        jobIds: [],
        polling: true
      });
      if (currentActiveQuestionId === qid) renderRightInspector();
      ensureAiTagTimer();
      showToast('已优先排在队列最前，正在生成标签建议…', 'info');

      try {
        const res = await queueLibraryJob('tags', qid, { retry: true, api_only: true, priority: 'high' });
        let jobs = (res.jobs || []).map(j => String(j.id));
        let refJob = (res.jobs && res.jobs[0]) || null;

        // 若后端因为已有活跃任务而跳过新建，则自动挂载到该题已有的 queued/running 任务上
        if (!jobs.length) {
          const { jobs: existing } = await fetchLibraryJobs(qid, 'tags');
          const activeExisting = existing.find(j => j && (j.status === 'queued' || j.status === 'running'));
          if (activeExisting) {
            jobs = [String(activeExisting.id)];
            refJob = activeExisting;
          }
        }

        if (!jobs.length) {
          aiTagJobStateByQuestion.delete(qid);
          if (currentActiveQuestionId === qid) renderRightInspector();
          stopAiTagTimerIfIdle();
          showToast(res.message || '没能排上队', 'error');
          return;
        }

        const state = aiTagJobStateByQuestion.get(qid);
        if (state) {
          state.jobIds = jobs;
          state.status = refJob && refJob.status === 'running' ? 'running' : 'queued';
          if (refJob) {
            state.priority = typeof refJob.priority === 'number' ? refJob.priority : 10;
            state.queueAhead = typeof refJob.queue_ahead === 'number' ? refJob.queue_ahead : null;
            state.executor = refJob.executor || 'api';
            state.queuedAt = Date.parse(refJob.created_at || '') || state.queuedAt;
            state.startedAt = refJob.status === 'running'
              ? (Date.parse(refJob.started_at || refJob.updated_at || '') || state.startedAt)
              : (Date.parse(refJob.created_at || '') || state.startedAt);
          }
        }
        if (currentActiveQuestionId === qid) renderRightInspector();
        ensureAiTagTimer();

        await pollTagSuggestionUntilSettled(qid, { silent: false });
      } catch (e) {
        aiTagJobStateByQuestion.delete(qid);
        if (currentActiveQuestionId === qid) renderRightInspector();
        stopAiTagTimerIfIdle();
        showToast('生成失败：' + e.message, 'error');
      }
    }

    async function saveAiSolutionToBank(qid, answer, analysis) {
      const q = questionsData.find(item => item.id === qid);
      if (!answer && q && q.aiAnswer) answer = q.aiAnswer.answer || '';
      if (!analysis && q && q.aiAnswer) analysis = q.aiAnswer.analysis || '';
      try {
        let baseRevision = q?.savedSolution?.id || null;
        if (baseRevision === null) {
          try {
            const revRes = await fetch(`${API_BASE}/api/library/${qid}/solution`, {
              headers: { 'X-QB-Request': '1', 'Referer': window.location.href },
              cache: 'no-store'
            });
            if (revRes.ok) {
              const revData = await revRes.json();
              baseRevision = revData?.base_revision || revData?.solution?.id || null;
            }
          } catch (e) { /* 读取失败时退回已有值 */ }
        }
        const res = await fetch(`${API_BASE}/api/library/${qid}/solution`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-QB-Request': '1',
            'Referer': window.location.href
          },
          body: JSON.stringify({
            answer: answer,
            analysis: analysis,
            base_revision: baseRevision,
            sync_library: true
          })
        });
        if (!res.ok) {
          const errData = await res.json().catch(() => ({}));
          showToast(errData?.error || `同步正式解析失败 (HTTP ${res.status})`, 'error');
          return;
        }
        const savedData = await res.json().catch(() => ({}));
        if (q) {
          q.savedSolution = savedData.solution || { answer, analysis };
          q.rawAnswer = answer;
          q.rawAnalysis = analysis;
          q.hasAnswer = Boolean(answer) || q.hasAnswer;
          q.hasAnalysis = Boolean(analysis) || q.hasAnalysis;
        }
        if (typeof renderQuestions === 'function') renderQuestions();
        showToast('已成功将解析采纳并同步至题库！', 'success');
      } catch (e) {
        showToast(e?.message || '同步正式解析请求失败', 'error');
      }
    }

    // 通用剪贴板复制，支持现代 API 与 document.execCommand 健壮兜底
    function copyTextToClipboard(text, successMsg = '题目与公式已复制到剪贴板！') {
      const fallbackCopy = () => {
        try {
          const textArea = document.createElement('textarea');
          textArea.value = text;
          textArea.style.position = 'fixed';
          textArea.style.left = '-9999px';
          textArea.style.top = '-9999px';
          textArea.setAttribute('readonly', '');
          document.body.appendChild(textArea);
          textArea.select();
          const ok = document.execCommand('copy');
          document.body.removeChild(textArea);
          if (ok) {
            showToast(successMsg, 'success');
          } else {
            showToast('复制失败，请手动选取复制', 'error');
          }
        } catch (err) {
          showToast('复制失败，请手动选取复制', 'error');
        }
      };

      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        navigator.clipboard.writeText(text).then(() => {
          showToast(successMsg, 'success');
        }).catch(() => {
          fallbackCopy();
        });
      } else {
        fallbackCopy();
      }
    }

    // ================= 试题复制系统 =================
    function copyQuestionText(qid, mode = 'markdown') {
      const q = questionsData.find(item => item.id === qid);
      if (!q) return;

      let textToCopy = `【${questionIdentity(q)} · ${q.questionType}】\n${q.rawStem}\n`;
      if (q.rawOptions && Object.keys(q.rawOptions).length > 0) {
        Object.keys(q.rawOptions).sort().forEach(k => {
          textToCopy += `${k}. ${q.rawOptions[k]}\n`;
        });
      }

      if (mode === 'with_solution') {
        textToCopy += `\n【参考答案】${q.rawAnswer || (q.aiAnswer && q.aiAnswer.answer) || '见解析'}\n`;
        textToCopy += `【解析推导】\n${q.rawAnalysis || (q.aiAnswer && q.aiAnswer.analysis) || ''}\n`;
      }

      copyTextToClipboard(textToCopy, '题目与公式已复制到剪贴板！');
    }

    // ================= 复制题目为图片 (原题库核心高价值能力) =================
    // 后端排一次版再写剪贴板，要一两秒；这段时间按钮写「正在生成…」，
    // 并且弹出实时提示。出图成功后直接将高清排版图写入操作系统剪贴板，
    // 粘到 OneNote 里能分开拖动位置，发微信/做课件直接 Ctrl+V。
    async function copyQuestionImage(qid, button = null) {
      const q = questionsData.find(item => item.id === qid);
      if (!q) {
        showToast('未找到题目信息', 'error');
        return;
      }

      const originalHtml = button ? button.innerHTML : '';
      if (button) {
        button.disabled = true;
        button.innerHTML = '<span>⏳ 正在生成…</span>';
      }

      showToast('正在生成并复制题目图片，稍候数秒即好…', 'info');

      try {
        const response = await fetch(`${API_BASE}/api/library/copy-image`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-QB-Request': '1',
            'Referer': window.location.href
          },
          body: JSON.stringify({
            publication_id: q.id,
            mode: 'combined'
          })
        });

        const body = await response.json();
        if (!response.ok) {
          throw new Error(body.error || '题目图片没有生成，请重试');
        }

        const msg = body.message || '已复制题目图片。';
        showToast(msg, 'success');
      } catch (err) {
        showToast(err.message || '题目图片没有生成，请重试', 'error');
      } finally {
        if (button) {
          button.disabled = false;
          button.innerHTML = originalHtml;
        }
      }
    }

    // ================= 原卷核验证据扫描件模态框（Devin 规范原卷交互） =================
    const opState = {
      paperId: '',
      pageIdx: 0,
      paperName: '',
      questionId: null,
      question: null,
      baseQuestion: null,
      activeSourceIndex: 0,
      fallbackCropUrl: '',
      showingFallbackCrop: false,
      mode: 'page', // 'page' (整页位置) 或 'question' (只看本题)
      zoom: 1.0,
      recropActive: false,
      recropStart: null,
      recropRect: null,
      recropOcrDraft: null,
      // 这份原卷实际有的页码（升序）。答案常常印在下一页，翻页得先知道有哪些页。
      pageList: [],
      // 这道题所在的那一页：翻到别处以后还能一键回来。
      questionPageIdx: null,
      isPanning: false,
      panStartX: 0,
      panStartY: 0,
      scrollStartX: 0,
      scrollStartY: 0,
      pointerId: null
    };

    // 同一份资料的页码清单不变，读一次就够（翻页时不用反复问后端）。
    const opPageCache = new Map();

    function extractQuestionRegions(q, pageIdx) {
      if (!q) return [];
      const content = q.content || {};
      const rawText = Array.isArray(q.regions) ? q.regions : (Array.isArray(content.sources) ? content.sources : []);
      const rawFigures = Array.isArray(q.figures) ? q.figures : (Array.isArray(q.rawFigures) ? q.rawFigures : (Array.isArray(content.figures) ? content.figures : []));

      const texts = rawText
        .filter(r => r && r.type !== 'image' && (pageIdx === undefined || r.page_idx === pageIdx))
        .map(r => ({ ...r, kind: 'text' }));

      const figures = rawFigures
        .flatMap(f => [f, ...(Array.isArray(f.parts) ? f.parts : [])])
        .filter(f => f && (pageIdx === undefined || f.page_idx === pageIdx))
        .map(f => ({ ...f, kind: 'figure' }));

      return [...texts, ...figures].filter(r => 
        Number.isInteger(r.page_idx) && r.page_idx >= 0 &&
        Array.isArray(r.bbox) && r.bbox.length === 4 &&
        r.bbox.every(Number.isFinite) &&
        r.bbox[0] >= 0 && r.bbox[1] >= 0 && r.bbox[2] <= 1000 && r.bbox[3] <= 1000 &&
        r.bbox[2] > r.bbox[0] && r.bbox[3] > r.bbox[1]
      );
    }

    function createSourceBoxElement(bbox, kind) {
      const el = document.createElement('div');
      el.className = `source-box ${kind}`;
      el.style.left = `${bbox[0] / 10}%`;
      el.style.top = `${bbox[1] / 10}%`;
      el.style.width = `${(bbox[2] - bbox[0]) / 10}%`;
      el.style.height = `${(bbox[3] - bbox[1]) / 10}%`;

      const badge = document.createElement('span');
      badge.className = 'source-box-badge';
      badge.textContent = kind === 'text' ? '题干文字' : '题目配图';
      el.appendChild(badge);
      return el;
    }

    function renderOriginalPaperBoxes() {
      const boxLayer = document.getElementById('opBoxLayer');
      const img = document.getElementById('opPaperImg');
      const canvas = document.getElementById('opCanvasContent');
      if (!boxLayer || !canvas) return;

      boxLayer.innerHTML = '';
      const q = opState.question;
      if (!q || opState.showingFallbackCrop) {
        canvas.classList.remove('overflow-hidden');
        canvas.style.aspectRatio = '';
        if (img) {
          img.style.position = '';
          img.style.width = '100%';
          img.style.maxWidth = '';
          img.style.left = '';
          img.style.top = '';
        }
        return;
      }

      const regions = extractQuestionRegions(q, opState.pageIdx);
      if (!regions.length) {
        canvas.classList.remove('overflow-hidden');
        canvas.style.aspectRatio = '';
        if (img) {
          img.style.position = '';
          img.style.width = '100%';
          img.style.maxWidth = '';
          img.style.left = '';
          img.style.top = '';
        }
        return;
      }

      if (opState.mode === 'question') {
        const bboxes = regions.map(r => r.bbox);
        const x0 = Math.max(0, Math.min(...bboxes.map(b => b[0])) - 10);
        const y0 = Math.max(0, Math.min(...bboxes.map(b => b[1])) - 10);
        const x1 = Math.min(1000, Math.max(...bboxes.map(b => b[2])) + 10);
        const y1 = Math.min(1000, Math.max(...bboxes.map(b => b[3])) + 10);
        const rw = Math.max(1, x1 - x0);
        const rh = Math.max(1, y1 - y0);

        canvas.classList.add('overflow-hidden');
        if (img && img.naturalWidth > 0) {
          canvas.style.aspectRatio = `${(rw * img.naturalWidth)} / ${(rh * img.naturalHeight)}`;
        }
        if (img) {
          img.style.position = 'absolute';
          img.style.width = `${100000 / rw}%`;
          img.style.maxWidth = 'none';
          img.style.left = `${-100 * x0 / rw}%`;
          img.style.top = `${-100 * y0 / rh}%`;
        }

        regions.forEach(region => {
          const adjBbox = [
            (region.bbox[0] - x0) * 1000 / rw,
            (region.bbox[1] - y0) * 1000 / rh,
            (region.bbox[2] - x0) * 1000 / rw,
            (region.bbox[3] - y0) * 1000 / rh
          ];
          boxLayer.appendChild(createSourceBoxElement(adjBbox, region.kind));
        });
      } else {
        canvas.classList.remove('overflow-hidden');
        canvas.style.aspectRatio = '';
        if (img) {
          img.style.position = '';
          img.style.width = '100%';
          img.style.maxWidth = '';
          img.style.left = '';
          img.style.top = '';
        }

        regions.forEach(region => {
          boxLayer.appendChild(createSourceBoxElement(region.bbox, region.kind));
        });
      }
    }

    function setOpMode(mode) {
      opState.mode = mode;
      const btnPage = document.getElementById('btnOpModePage');
      const btnQuestion = document.getElementById('btnOpModeQuestion');
      if (btnPage && btnQuestion) {
        if (mode === 'page') {
          btnPage.className = 'px-2.5 py-1 rounded border border-emerald-600 text-xs font-semibold bg-emerald-600 text-white shadow-2xs cursor-pointer';
          btnQuestion.className = 'px-2.5 py-1 rounded border border-slate-200 text-xs font-medium bg-slate-100 text-slate-700 hover:bg-slate-200 cursor-pointer';
        } else {
          btnPage.className = 'px-2.5 py-1 rounded border border-slate-200 text-xs font-medium bg-slate-100 text-slate-700 hover:bg-slate-200 cursor-pointer';
          btnQuestion.className = 'px-2.5 py-1 rounded border border-emerald-600 text-xs font-semibold bg-emerald-600 text-white shadow-2xs cursor-pointer';
        }
      }
      renderOriginalPaperBoxes();
      applyOpZoom();
      if (mode === 'page') {
        setTimeout(() => {
          const firstBox = document.querySelector('#opBoxLayer .source-box');
          if (firstBox) firstBox.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }, 60);
      }
    }

    // ---------------- 原卷翻页 ----------------
    // 一道题的答案常常印在下一页：题目在第 1 页、答案在第 2 页。
    // 以前「核验证据」只给题目所在的那一页，老师只能自己另开一份 PDF 对页码；
    // 这里把这份原卷的页码清单取回来，就能直接翻到答案所在的那一页。
    function fetchOpPageList(paperId) {
      if (!opPageCache.has(paperId)) {
        const pending = fetch(`${API_BASE}/api/papers/${encodeURIComponent(paperId)}/pages`, {
          headers: { 'X-QB-Request': '1', 'Referer': window.location.href },
          cache: 'no-store'
        })
          .then(res => (res.ok ? res.json() : null))
          .then(body => (
            body && Array.isArray(body.pages)
              ? body.pages.filter(page => Number.isInteger(page)).sort((a, b) => a - b)
              : []
          ))
          .catch(() => []);
        opPageCache.set(paperId, pending);
      }
      return opPageCache.get(paperId);
    }

    async function loadOpPageList(paperId) {
      if (!paperId) {
        opState.pageList = [];
        renderOpPageNav();
        return;
      }
      const pages = await fetchOpPageList(paperId);
      if (opState.paperId !== paperId) return;  // 期间换开了别的原卷
      opState.pageList = pages;
      renderOpPageNav();
    }

    function renderOpPageNav() {
      const nav = document.getElementById('opPageNav');
      const input = document.getElementById('opPageInput');
      const total = document.getElementById('opPageTotal');
      const prev = document.getElementById('btnOpPrevPage');
      const next = document.getElementById('btnOpNextPage');
      const back = document.getElementById('btnOpQuestionPage');
      if (!nav || !input) return;
      const list = opState.pageList;
      const current = opState.pageIdx;
      const position = list.indexOf(current);
      input.value = String(current + 1);
      if (total) total.textContent = list.length ? `/ 共 ${list.length} 页` : `第 ${current + 1} 页`;
      if (prev) prev.disabled = position <= 0;
      if (next) next.disabled = position < 0 || position >= list.length - 1;
      if (back) {
        const onQuestionPage = !Number.isInteger(opState.questionPageIdx) || opState.questionPageIdx === current;
        back.hidden = onQuestionPage;
        if (!onQuestionPage) back.textContent = `回到第 ${opState.questionPageIdx + 1} 页`;
      }
      // 只有一页可翻的时候，整条翻页条没有意义（跟以前一样不占地方）。
      nav.classList.toggle('hidden', list.length < 2);
    }

    function goToOpPage(pageIdx) {
      const target = Number(pageIdx);
      if (!Number.isInteger(target) || target < 0 || !opState.paperId) return;
      const list = opState.pageList;
      if (list.length && !list.includes(target)) return;
      if (target === opState.pageIdx) {
        renderOpPageNav();
        return;
      }
      opState.pageIdx = target;
      const img = document.getElementById('opPaperImg');
      const paperBadge = document.getElementById('opPaperNameBadge');
      const rawLink = document.getElementById('opRawImgLink');
      if (paperBadge) paperBadge.innerText = `${opState.paperName} · 第 ${target + 1} 页`;
      const previewUrl = opState.paperId
        ? `${API_BASE}/api/documents/${encodeURIComponent(opState.paperId)}/pages/${target}/preview`
        : '';
      if (rawLink) rawLink.href = previewUrl || '#';
      if (img) {
        img.style.display = 'block';
        img.src = previewUrl;
      }
      const viewport = document.getElementById('opViewport');
      if (viewport) viewport.scrollTo({ top: 0, left: 0 });
      renderOpPageNav();
    }

    function stepOpPage(delta) {
      const list = opState.pageList;
      if (!list.length) return;
      const position = list.indexOf(opState.pageIdx);
      if (position < 0) {
        goToOpPage(list[0]);
        return;
      }
      const next = position + delta;
      if (next < 0 || next >= list.length) return;
      goToOpPage(list[next]);
    }

    function jumpOpPageTo(value) {
      const wanted = Number.parseInt(value, 10);
      const input = document.getElementById('opPageInput');
      if (!Number.isInteger(wanted) || wanted < 1) {
        if (input) input.value = String(opState.pageIdx + 1);
        return;
      }
      const target = wanted - 1;  // 界面写的是「第 N 页」，内部是从 0 起的页序号
      const list = opState.pageList;
      if (list.length && !list.includes(target)) {
        showToast(`这份原卷没有第 ${wanted} 页`, 'info');
        renderOpPageNav();
        return;
      }
      goToOpPage(target);
    }

    function goToOpQuestionPage() {
      if (!Number.isInteger(opState.questionPageIdx)) return;
      goToOpPage(opState.questionPageIdx);
    }

    function renderOpSourceTabs() {
      const bar = document.getElementById('opSourceTabs');
      if (!bar) return;
      const q = opState.baseQuestion;
      const extras = (q && Array.isArray(q.evidenceSources)) ? q.evidenceSources : [];
      if (!extras.length) {
        bar.classList.add('hidden');
        bar.innerHTML = '';
        return;
      }
      bar.classList.remove('hidden');
      const mainActive = opState.activeSourceIndex === 0;
      const mainBtn = `
        <button type="button" onclick="switchOpEvidenceSource(0)" class="px-2.5 py-1 rounded border whitespace-nowrap shrink-0 cursor-pointer ${
          mainActive ? 'bg-amber-600 text-white border-amber-700 font-semibold shadow-2xs' : 'bg-white text-slate-700 border-slate-200 hover:bg-amber-100/60'
        }" title="查看最初入库原卷">
          📄 主原卷：${escapeHtml(q.source || '初始入库')}
        </button>
      `;
      const extraBtns = extras.map((ev, idx) => {
        const tabIdx = idx + 1;
        const active = opState.activeSourceIndex === tabIdx;
        const title = `${ev.source_filename || '归档证据'}${ev.number ? ' 第 ' + ev.number + ' 题' : ''}`;
        return `
          <span class="inline-flex items-center rounded border shrink-0 whitespace-nowrap overflow-hidden ${
            active ? 'bg-amber-600 text-white border-amber-700 font-semibold shadow-2xs' : 'bg-white text-slate-700 border-slate-200 hover:bg-amber-100/60'
          }">
            <button type="button" onclick="switchOpEvidenceSource(${tabIdx})" class="px-2 py-1 cursor-pointer max-w-[200px] truncate" title="${escapeHtml(title)}">
              ✍️ ${escapeHtml(title)}
            </button>
            <button type="button" onclick="detachArchivedEvidence('${escapeInlineJsArg(q.id)}', '${escapeInlineJsArg(ev.id)}')" class="px-1.5 py-1 opacity-75 hover:opacity-100 hover:text-rose-600 cursor-pointer border-l ${active ? 'border-amber-500/60' : 'border-slate-200'}" title="移除此条归档证据" aria-label="移除归档证据">×</button>
          </span>
        `;
      }).join('');
      bar.innerHTML = `<span class="text-amber-900 font-semibold shrink-0">多源证据:</span>${mainBtn}${extraBtns}`;
    }

    function applyOpSourcePayload(effectivePaperId, effectivePageIdx, effectivePaperName, activeQuestionObj, fallbackCropUrl) {
      const img = document.getElementById('opPaperImg');
      const paperBadge = document.getElementById('opPaperNameBadge');
      const rawLink = document.getElementById('opRawImgLink');
      opState.paperId = effectivePaperId;
      opState.pageIdx = effectivePageIdx;
      opState.paperName = effectivePaperName;
      opState.question = activeQuestionObj;
      opState.fallbackCropUrl = fallbackCropUrl || '';
      opState.showingFallbackCrop = false;
      opState.mode = 'page';
      opState.zoom = 1.0;
      opState.questionPageIdx = effectivePageIdx;
      opState.pageList = [];
      renderOpPageNav();
      if (paperBadge) paperBadge.innerText = `${effectivePaperName} · 第 ${effectivePageIdx + 1} 页`;
      const previewUrl = effectivePaperId
        ? `${API_BASE}/api/documents/${encodeURIComponent(effectivePaperId)}/pages/${effectivePageIdx}/preview`
        : '';
      if (rawLink) rawLink.href = previewUrl || fallbackCropUrl || '#';
      setOpMode('page');
      loadOpPageList(effectivePaperId);
      const errorNotice = document.getElementById('opErrorNotice');
      if (errorNotice) errorNotice.remove();
      const boxLayer = document.getElementById('opBoxLayer');
      if (boxLayer) boxLayer.innerHTML = '';
      if (img) {
        img.style.display = 'block';
        if (!previewUrl) {
          img.onerror();
        } else {
          img.src = previewUrl;
        }
      }
      applyOpZoom();
    }

    function switchOpEvidenceSource(sourceIdx) {
      const q = opState.baseQuestion;
      if (!q) return;
      opState.activeSourceIndex = sourceIdx;
      renderOpSourceTabs();
      if (sourceIdx <= 0) {
        const pageIdx = Number.isInteger(q.sourcePageIdx) ? q.sourcePageIdx : (q.sourcePage > 0 ? q.sourcePage - 1 : 0);
        applyOpSourcePayload(q.documentId || '', pageIdx, q.source || '所属试卷', q, '');
        return;
      }
      const ev = (q.evidenceSources || [])[sourceIdx - 1];
      if (!ev) return;
      const cropUrl = ev.crop_url
        ? ((ev.crop_url.startsWith('/') && API_BASE) ? (API_BASE + ev.crop_url) : ev.crop_url)
        : '';
      const proxyQ = {
        regions: Array.isArray(ev.regions) ? ev.regions : [],
        figures: Array.isArray(ev.figures) ? ev.figures : []
      };
      applyOpSourcePayload(
        ev.paper_id || '',
        Number.isInteger(ev.page_idx) ? ev.page_idx : 0,
        ev.source_filename || '归档手写卷',
        proxyQ,
        cropUrl
      );
    }

    async function detachArchivedEvidence(qid, evidenceId) {
      if (!qid || !evidenceId) return;
      if (!confirm('确定要从「核验证据」中移除这条归档记录吗？（不影响题库题目本身）')) return;
      try {
        const res = await fetch(`${API_BASE}/api/library/${encodeURIComponent(qid)}/evidence/${encodeURIComponent(evidenceId)}`, {
          method: 'DELETE',
          headers: { 'X-QB-Request': '1', 'Referer': window.location.href }
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || '移除归档证据失败');
        const q = questionsData.find(item => String(item.id) === String(qid));
        if (q) {
          q.evidenceSources = Array.isArray(data.evidence_sources) ? data.evidence_sources : [];
          eagleVirtualList.invalidateQuestion(q.id);
          refreshSingleQuestionCard(q.id);
        }
        switchOpEvidenceSource(0);
        showToast('已移除该条归档核验证据', 'info');
      } catch (e) {
        showToast(e?.message || '移除失败', 'error');
      }
    }

    function openOriginalPaperModal(paperId, pageIdx = 0, paperName = '', questionId = null, options = {}) {
      const modal = document.getElementById('originalPaperModal');
      const img = document.getElementById('opPaperImg');
      const paperBadge = document.getElementById('opPaperNameBadge');
      const qBadge = document.getElementById('opQuestionBadge');
      const rawLink = document.getElementById('opRawImgLink');
      if (!modal || !img) return;

      let q = null;
      if (questionId) {
        q = questionsData.find(item => item.id === String(questionId)) || null;
      }

      const effectivePaperId = paperId || (q && q.documentId) || '';
      let effectivePageIdx = Number.isInteger(pageIdx) ? pageIdx : 0;
      if (q) {
        if (Number.isInteger(q.sourcePageIdx)) {
          effectivePageIdx = q.sourcePageIdx;
        } else if (q.sourcePage && q.sourcePage > 0) {
          effectivePageIdx = q.sourcePage - 1;
        }
      }
      const effectivePaperName = paperName || (q && q.source) || '所属试卷';

      opState.baseQuestion = q;
      opState.activeSourceIndex = 0;
      opState.fallbackCropUrl = '';
      opState.showingFallbackCrop = false;
      opState.paperId = effectivePaperId;
      opState.pageIdx = effectivePageIdx;
      opState.paperName = effectivePaperName;
      opState.questionId = questionId;
      opState.question = q;
      opState.mode = 'page';
      opState.zoom = 1.0;
      // 这道题所在的那一页：翻去答案页以后还能一键回来。
      opState.questionPageIdx = effectivePageIdx;
      opState.pageList = [];
      renderOpSourceTabs();
      renderOpPageNav();

      if (paperBadge) paperBadge.innerText = `${effectivePaperName} · 第 ${effectivePageIdx + 1} 页`;
      if (qBadge) {
        if (q) {
          qBadge.classList.remove('hidden');
          qBadge.innerText = questionIdentity(q);
        } else {
          qBadge.classList.add('hidden');
        }
      }

      const previewUrl = effectivePaperId
        ? `${API_BASE}/api/documents/${encodeURIComponent(effectivePaperId)}/pages/${effectivePageIdx}/preview`
        : '';
      if (rawLink) rawLink.href = previewUrl || '#';

      setOpMode('page');
      initOpGestures();
      // 页码清单：取回来才知道能翻到哪一页（答案常常印在下一页）。
      loadOpPageList(effectivePaperId);

      const canvasContent = document.getElementById('opCanvasContent');
      const errorNotice = document.getElementById('opErrorNotice');
      if (errorNotice) errorNotice.remove();
      img.style.display = 'block';

      const boxLayer = document.getElementById('opBoxLayer');
      if (boxLayer) boxLayer.innerHTML = '';
      applyOpZoom();

      img.onload = () => {
        const errEl = document.getElementById('opErrorNotice');
        if (errEl) errEl.remove();
        img.style.display = 'block';
        renderOriginalPaperBoxes();
        applyOpZoom();
        setTimeout(() => {
          const firstBox = document.querySelector('#opBoxLayer .source-box');
          if (firstBox) {
            firstBox.scrollIntoView({ behavior: 'smooth', block: 'center' });
          }
        }, 100);
      };

      img.onerror = () => {
        if (opState.fallbackCropUrl && !opState.showingFallbackCrop) {
          opState.showingFallbackCrop = true;
          if (boxLayer) boxLayer.innerHTML = '';
          img.style.display = 'block';
          img.src = opState.fallbackCropUrl;
          if (rawLink) rawLink.href = opState.fallbackCropUrl;
          if (paperBadge) paperBadge.innerText = `${opState.paperName} · 归档手写原卷裁片`;
          return;
        }
        img.style.display = 'none';
        if (boxLayer) boxLayer.innerHTML = '';
        if (canvasContent && !document.getElementById('opErrorNotice')) {
          const notice = document.createElement('div');
          notice.id = 'opErrorNotice';
          notice.className = 'p-10 text-center bg-white rounded-lg flex flex-col items-center justify-center my-8';
          notice.innerHTML = `
            <div class="text-4xl mb-3">📄</div>
            <div class="text-base font-bold text-slate-800 mb-1.5">未找到高清原卷扫描件</div>
            <div class="text-xs text-slate-500 max-w-md leading-relaxed">
              该试卷扫描切片可能尚未下载到本地或由纯文本格式直接导入。您可以直接在工作台中查看题干、选项与推导解析。
            </div>
          `;
          canvasContent.appendChild(notice);
        }
      };

      if (!previewUrl) {
        if (q && Array.isArray(q.evidenceSources) && q.evidenceSources.length > 0) {
          switchOpEvidenceSource(1);
        } else {
          img.onerror();
        }
      } else {
        img.src = previewUrl;
      }
      modal.classList.remove('hidden');
      toggleOpRecropMode(Boolean(options && options.recrop));
    }

    function closeOriginalPaperModal() {
      stopOpPan();
      toggleOpRecropMode(false);
      const modal = document.getElementById('originalPaperModal');
      if (modal) modal.classList.add('hidden');
      const errNotice = document.getElementById('opErrorNotice');
      if (errNotice) errNotice.remove();
      const img = document.getElementById('opPaperImg');
      if (img) img.style.display = 'block';
      const backEditor = opState.returnToEditor;
      opState.returnToEditor = null;
      if (backEditor && backEditor.qid) {
        requestAnimationFrame(() => openSolutionEditorForId(backEditor.qid, {
          focusField: backEditor.focusField || 'answer',
          returnTo: backEditor.returnTo || ''
        }));
      }
    }

    function openOriginalRecropModal(qid, options = {}) {
      const targetId = qid || currentActiveQuestionId || (filteredQuestions[0] && filteredQuestions[0].id);
      const q = targetId ? questionsData.find(item => String(item.id) === String(targetId)) : null;
      if (!q || !q.documentId) {
        showToast('当前试题暂无关联原卷扫描页，无法重框', 'error');
        return;
      }
      opState.returnToEditor = options?.returnToEditor || null;
      const pageIdx = Number.isInteger(q.sourcePageIdx)
        ? q.sourcePageIdx
        : (q.sourcePage && q.sourcePage > 0 ? q.sourcePage - 1 : 0);
      openOriginalPaperModal(q.documentId, pageIdx, q.source || '原卷重框', q.id, { recrop: true });
    }

    function toggleOpRecropMode(forceState) {
      const next = (typeof forceState === 'boolean') ? forceState : !opState.recropActive;
      opState.recropActive = next;
      const overlay = document.getElementById('opCropOverlay');
      const panel = document.getElementById('opRecropPanel');
      const btn = document.getElementById('btnOpRecropMode');
      if (next && opState.mode !== 'page') {
        setOpMode('page');
      }
      if (overlay) overlay.classList.toggle('hidden', !next);
      if (panel) panel.classList.toggle('hidden', !next);
      if (btn) {
        btn.className = next
          ? 'px-2.5 py-1 rounded border border-emerald-600 text-xs font-semibold bg-emerald-600 text-white shadow-2xs cursor-pointer transition-colors'
          : 'px-2.5 py-1 rounded border border-emerald-200 text-xs font-semibold bg-emerald-50 text-emerald-700 hover:bg-emerald-100 cursor-pointer transition-colors';
      }
      if (next) {
        stopOpPan();
        populateOpRecropFigureTargets();
      } else {
        clearOpRecropSelection();
      }
      syncOpRecropButtons();
    }

    function clearOpRecropSelection() {
      opState.recropStart = null;
      opState.recropRect = null;
      opState.recropOcrDraft = null;
      const box = document.getElementById('opCropSelection');
      if (box) box.classList.add('hidden');
      document.getElementById('opRecropClearWrap')?.classList.add('hidden');
      const draftEl = document.getElementById('opRecropOcrDraft');
      if (draftEl) draftEl.classList.add('hidden');
      const errEl = document.getElementById('opRecropOcrError');
      if (errEl) { errEl.classList.add('hidden'); errEl.textContent = ''; }
      const coordEl = document.getElementById('opRecropCoordText');
      if (coordEl) coordEl.textContent = '请在左侧原卷上点选第一角，再点第二角固定范围';
      syncOpRecropButtons();
    }

    function renderOpCropSelection(normRect) {
      const box = document.getElementById('opCropSelection');
      if (!box || !normRect) return;
      const [x0, y0, x1, y1] = normRect;
      box.style.left = `${(x0 / 10).toFixed(2)}%`;
      box.style.top = `${(y0 / 10).toFixed(2)}%`;
      box.style.width = `${Math.max(0.2, (x1 - x0) / 10).toFixed(2)}%`;
      box.style.height = `${Math.max(0.2, (y1 - y0) / 10).toFixed(2)}%`;
      box.classList.remove('hidden');
    }

    function eventToOpNormalizedPoint(e) {
      const overlay = document.getElementById('opCropOverlay');
      if (!overlay) return null;
      const rect = overlay.getBoundingClientRect();
      if (!rect.width || !rect.height) return null;
      const nx = Math.max(0, Math.min(1000, ((e.clientX - rect.left) / rect.width) * 1000));
      const ny = Math.max(0, Math.min(1000, ((e.clientY - rect.top) / rect.height) * 1000));
      return [Math.round(nx * 10) / 10, Math.round(ny * 10) / 10];
    }

    function handleOpCropClick(e) {
      if (!opState.recropActive || e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      const pt = eventToOpNormalizedPoint(e);
      if (!pt) return;
      const coordEl = document.getElementById('opRecropCoordText');
      if (!opState.recropStart) {
        opState.recropStart = pt;
        opState.recropRect = null;
        opState.recropOcrDraft = null;
        document.getElementById('opRecropClearWrap')?.classList.add('hidden');
        document.getElementById('opRecropOcrDraft')?.classList.add('hidden');
        renderOpCropSelection([pt[0], pt[1], pt[0] + 2, pt[1] + 2]);
        if (coordEl) coordEl.textContent = '已定左上角，请移动鼠标并点击第二角完成框选（Esc 取消）';
        syncOpRecropButtons();
        return;
      }
      const x0 = Math.min(opState.recropStart[0], pt[0]);
      const y0 = Math.min(opState.recropStart[1], pt[1]);
      const x1 = Math.max(opState.recropStart[0], pt[0]);
      const y1 = Math.max(opState.recropStart[1], pt[1]);
      if (x1 - x0 < 5 || y1 - y0 < 5) {
        showToast('框选区域太小，请拉宽一点范围', 'info');
        return;
      }
      opState.recropStart = null;
      opState.recropRect = { page_idx: opState.pageIdx, bbox: [x0, y0, x1, y1] };
      renderOpCropSelection(opState.recropRect.bbox);
      document.getElementById('opRecropClearWrap')?.classList.remove('hidden');
      if (coordEl) coordEl.textContent = `第 ${opState.pageIdx + 1} 页 · [${Math.round(x0)}, ${Math.round(y0)}, ${Math.round(x1)}, ${Math.round(y1)}]`;
      syncOpRecropButtons();
    }

    function handleOpCropMove(e) {
      if (!opState.recropActive || !opState.recropStart) return;
      const pt = eventToOpNormalizedPoint(e);
      if (!pt) return;
      const x0 = Math.min(opState.recropStart[0], pt[0]);
      const y0 = Math.min(opState.recropStart[1], pt[1]);
      const x1 = Math.max(opState.recropStart[0], pt[0]);
      const y1 = Math.max(opState.recropStart[1], pt[1]);
      renderOpCropSelection([x0, y0, x1, y1]);
    }

    function populateOpRecropFigureTargets() {
      const q = opState.question;
      const figs = q ? (q.figures || q.rawFigures || []) : [];
      const row = document.getElementById('opRecropFigureSlotRow');
      const sel = document.getElementById('opRecropFigureIndex');
      const repBtn = document.getElementById('btnOpReplaceFigure');
      if (repBtn) repBtn.classList.toggle('hidden', figs.length === 0);
      if (!row || !sel) return;
      if (figs.length <= 1) {
        row.classList.add('hidden');
        sel.innerHTML = '<option value="0">第 1 张配图</option>';
        return;
      }
      row.classList.remove('hidden');
      sel.innerHTML = figs.map((f, idx) => {
        const slotName = (f.slot && f.slot !== 'stem') ? `选项 ${f.slot} 配图` : `题干第 ${idx + 1} 张配图`;
        return `<option value="${idx}">${escapeHtml(slotName)}</option>`;
      }).join('');
    }

    function syncOpRecropButtons() {
      const hasBox = Boolean(opState.recropRect);
      const q = opState.question;
      const hasPub = Boolean(q && q.id);
      const enable = hasBox && hasPub;
      ['btnOpReplaceFigure', 'btnOpAddFigure', 'btnOpReplaceSourceImg', 'btnOpRunReOcr'].forEach((id) => {
        const el = document.getElementById(id);
        if (el) el.disabled = !enable;
      });
    }

    function applyRecropServerResult(body) {
      const newPub = body && body.publication;
      if (!newPub) return;
      const prevId = String(body.previous_id || opState.questionId || newPub.id);
      if (typeof applyUnifiedSaveToEagle === 'function') {
        applyUnifiedSaveToEagle(
          { id: newPub.id, question_type: newPub.question_type, content: newPub.content },
          body.solution || null,
          { previousId: prevId, publication: newPub, questionChanged: true }
        );
      }
      const updatedQ = questionsData.find(item => String(item.id) === String(newPub.id))
        || questionsData.find(item => String(item.id) === prevId)
        || opState.question;
      if (updatedQ && Array.isArray(newPub.content?.question_images)) {
        const firstImg = newPub.content.question_images[0];
        if (firstImg && Number.isInteger(firstImg.page_idx)) {
          updatedQ.sourcePageIdx = firstImg.page_idx;
          updatedQ.sourcePage = firstImg.page_idx + 1;
        }
        if (firstImg && Array.isArray(firstImg.bbox)) {
          updatedQ.bbox = firstImg.bbox;
        }
      }
      opState.question = updatedQ;
      opState.questionId = updatedQ ? updatedQ.id : newPub.id;
      clearOpRecropSelection();
      populateOpRecropFigureTargets();
      renderOriginalPaperBoxes();
    }

    async function submitOpRecropFigure(action) {
      if (!opState.recropRect || !opState.question) return;
      const qid = opState.question.id;
      const figIdx = Number(document.getElementById('opRecropFigureIndex')?.value || 0);
      const repBtn = document.getElementById('btnOpReplaceFigure');
      const addBtn = document.getElementById('btnOpAddFigure');
      if (repBtn) repBtn.disabled = true;
      if (addBtn) addBtn.disabled = true;
      try {
        const resp = await fetch(`${API_BASE}/api/library/${encodeURIComponent(qid)}/recrop`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-QB-Request': '1' },
          body: JSON.stringify({
            action,
            page_idx: opState.recropRect.page_idx,
            bbox: opState.recropRect.bbox,
            figure_index: figIdx
          })
        });
        const data = await resp.json().catch(() => ({}));
        if (!resp.ok || !data.ok) throw new Error(data.error || '更新配图失败');
        applyRecropServerResult(data);
        showToast(action === 'replace_figure' ? '已替换题干配图并同步到题库' : '已新增题干配图并同步到题库', 'success');
      } catch (err) {
        showToast(err.message || '更新配图失败', 'error');
      } finally {
        syncOpRecropButtons();
      }
    }

    async function submitOpRecropSourceImage() {
      if (!opState.recropRect || !opState.question) return;
      const btn = document.getElementById('btnOpReplaceSourceImg');
      if (btn) btn.disabled = true;
      try {
        const resp = await fetch(`${API_BASE}/api/library/${encodeURIComponent(opState.question.id)}/recrop`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-QB-Request': '1' },
          body: JSON.stringify({
            action: 'replace_source_image',
            regions: [opState.recropRect]
          })
        });
        const data = await resp.json().catch(() => ({}));
        if (!resp.ok || !data.ok) throw new Error(data.error || '保存原图裁剪失败');
        applyRecropServerResult(data);
        showToast('已更新完整原图正文裁片', 'success');
      } catch (err) {
        showToast(err.message || '保存原图裁剪失败', 'error');
      } finally {
        syncOpRecropButtons();
      }
    }

    async function submitOpRecropOcrPreview() {
      if (!opState.recropRect || !opState.question) return;
      const btn = document.getElementById('btnOpRunReOcr');
      const errEl = document.getElementById('opRecropOcrError');
      const draftEl = document.getElementById('opRecropOcrDraft');
      if (btn) { btn.disabled = true; btn.textContent = '正在用新框识读…'; }
      if (errEl) { errEl.classList.add('hidden'); errEl.textContent = ''; }
      try {
        const resp = await fetch(`${API_BASE}/api/library/${encodeURIComponent(opState.question.id)}/recrop`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-QB-Request': '1' },
          body: JSON.stringify({
            action: 'ocr_preview',
            regions: [opState.recropRect]
          })
        });
        const data = await resp.json().catch(() => ({}));
        if (!resp.ok || !data.ok || !data.preview) throw new Error(data.error || '重新 AI 识别失败');
        const pv = data.preview;
        opState.recropOcrDraft = pv;
        const thumbEl = document.getElementById('opRecropOcrThumb');
        if (thumbEl && pv.image_data_url) thumbEl.src = pv.image_data_url;
        const engEl = document.getElementById('opRecropOcrEngine');
        if (engEl) engEl.textContent = pv.engine || '';
        const typeEl = document.getElementById('opRecropOcrType');
        if (typeEl && pv.question_type) typeEl.value = pv.question_type;
        const stemEl = document.getElementById('opRecropOcrStem');
        if (stemEl) stemEl.value = pv.stem || '';
        const optsBox = document.getElementById('opRecropOcrOptionsBox');
        if (optsBox) {
          const opts = pv.options || {};
          const keys = Object.keys(opts);
          if (keys.length) {
            optsBox.classList.remove('hidden');
            optsBox.innerHTML = keys.map(k => `
              <div class="flex items-center gap-1.5">
                <span class="font-mono font-bold text-slate-600 w-4 shrink-0">${escapeHtml(k)}</span>
                <input type="text" data-recrop-opt="${escapeHtml(k)}" aria-label="选项 ${escapeHtml(k)}" value="${escapeHtml(opts[k])}" class="flex-1 h-7 px-2 rounded border border-slate-200 bg-white text-xs">
              </div>
            `).join('');
          } else {
            optsBox.classList.add('hidden');
            optsBox.innerHTML = '';
          }
        }
        if (draftEl) draftEl.classList.remove('hidden');
      } catch (err) {
        if (errEl) {
          errEl.textContent = err.message || '重新 AI 识别失败';
          errEl.classList.remove('hidden');
        }
        if (draftEl) draftEl.classList.add('hidden');
      } finally {
        if (btn) { btn.textContent = '🤖 用新框重新 AI 识别'; }
        syncOpRecropButtons();
      }
    }

    async function applyOpRecropOcr() {
      if (!opState.question || !opState.recropOcrDraft) return;
      const btn = document.getElementById('btnOpApplyOcr');
      const stem = (document.getElementById('opRecropOcrStem')?.value || '').trim();
      const questionType = (document.getElementById('opRecropOcrType')?.value || 'free_response').trim();
      const options = {};
      document.querySelectorAll('#opRecropOcrOptionsBox [data-recrop-opt]').forEach((inp) => {
        const key = inp.getAttribute('data-recrop-opt');
        const val = (inp.value || '').trim();
        if (key && val) options[key] = val;
      });
      if (!stem) {
        showToast('识别后的题干不能为空', 'error');
        return;
      }
      if (btn) { btn.disabled = true; btn.textContent = '正在写入题库…'; }
      try {
        const resp = await fetch(`${API_BASE}/api/library/${encodeURIComponent(opState.question.id)}/recrop`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-QB-Request': '1' },
          body: JSON.stringify({
            action: 'apply_ocr',
            regions: opState.recropOcrDraft.regions || [opState.recropRect],
            stem,
            options,
            question_type: questionType
          })
        });
        const data = await resp.json().catch(() => ({}));
        if (!resp.ok || !data.ok) throw new Error(data.error || '写入新版试题失败');
        applyRecropServerResult(data);
        toggleOpRecropMode(false);
        showToast('已按新框识别结果更新题库，并保留原标签与笔记记录', 'success');
      } catch (err) {
        showToast(err.message || '写入新版试题失败', 'error');
      } finally {
        if (btn) { btn.disabled = false; btn.textContent = '✅ 采用并更新到题库'; }
      }
    }

    function initOpGestures() {
      const viewport = document.getElementById('opViewport');
      if (!viewport || viewport.dataset.gesturesBound === 'true') return;
      viewport.dataset.gesturesBound = 'true';

      viewport.addEventListener('wheel', (e) => {
        if (!e.ctrlKey) return;
        e.preventDefault();
        if (!e.deltaY) return;
        const delta = e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? viewport.clientHeight : 1);
        const factor = Math.exp(-Math.max(-240, Math.min(240, delta)) * 0.002);
        zoomOp(opState.zoom * factor, e.clientX, e.clientY);
      }, { passive: false });

      viewport.addEventListener('pointerdown', (e) => {
        if (opState.recropActive) return;
        if (e.button !== 0 || e.pointerType !== 'mouse' || e.altKey) return;
        if (e.target.closest('a, button, input, textarea, select')) return;
        e.preventDefault();
        stopOpPan();
        opState.isPanning = true;
        opState.pointerId = e.pointerId;
        opState.panStartX = e.clientX;
        opState.panStartY = e.clientY;
        opState.scrollStartX = viewport.scrollLeft;
        opState.scrollStartY = viewport.scrollTop;
        try { viewport.setPointerCapture(e.pointerId); } catch (_) {}
        viewport.style.cursor = 'grabbing';
      });

      viewport.addEventListener('pointermove', (e) => {
        if (!opState.isPanning || e.pointerId !== opState.pointerId) return;
        if (!(e.buttons & 1)) { stopOpPan(); return; }
        viewport.scrollLeft = opState.scrollStartX - (e.clientX - opState.panStartX);
        viewport.scrollTop = opState.scrollStartY - (e.clientY - opState.panStartY);
      });

      ['pointerup', 'pointercancel', 'lostpointercapture'].forEach(type => {
        viewport.addEventListener(type, stopOpPan);
      });
      viewport.addEventListener('dragstart', (e) => e.preventDefault());
      window.addEventListener('blur', stopOpPan);
    }

    function stopOpPan() {
      const viewport = document.getElementById('opViewport');
      if (opState.isPanning && opState.pointerId !== null && viewport) {
        if (viewport.hasPointerCapture(opState.pointerId)) {
          try { viewport.releasePointerCapture(opState.pointerId); } catch (_) {}
        }
      }
      opState.isPanning = false;
      opState.pointerId = null;
      if (viewport) viewport.style.cursor = 'grab';
    }

    function zoomOp(value, clientX, clientY) {
      const viewport = document.getElementById('opViewport');
      const canvas = document.getElementById('opCanvasContent');
      if (!viewport || !canvas) return;

      const next = Math.min(4.0, Math.max(0.25, Math.round(value * 100) / 100));
      if (next === opState.zoom) return;
      stopOpPan();

      const rect = viewport.getBoundingClientRect();
      const x = clientX ?? (rect.left + viewport.clientWidth / 2);
      const y = clientY ?? (rect.top + viewport.clientHeight / 2);

      const canvasRect = canvas.getBoundingClientRect();
      const relX = canvasRect.width ? (x - canvasRect.left) / canvasRect.width : 0.5;
      const relY = canvasRect.height ? (y - canvasRect.top) / canvasRect.height : 0.5;

      opState.zoom = next;
      applyOpZoom();

      const newCanvasRect = canvas.getBoundingClientRect();
      viewport.scrollLeft += (newCanvasRect.left + relX * newCanvasRect.width - x);
      viewport.scrollTop += (newCanvasRect.top + relY * newCanvasRect.height - y);
    }

    function changeOpZoom(delta) {
      zoomOp(opState.zoom + delta);
    }

    function applyOpZoom() {
      const canvas = document.getElementById('opCanvasContent');
      const badge = document.getElementById('opZoomPercentBadge');
      if (badge) badge.textContent = `${Math.round(opState.zoom * 100)}%`;
      if (canvas) {
        canvas.style.width = `${Math.round(opState.zoom * 1000)}px`;
        canvas.style.maxWidth = 'none';
      }
    }

    function fitOpWindow() {
      const viewport = document.getElementById('opViewport');
      const img = document.getElementById('opPaperImg');
      if (!viewport || !img || !img.naturalWidth) return;
      const vw = viewport.clientWidth - 48;
      const vh = viewport.clientHeight - 48;
      const ratio = Math.min(vw / 1000, vh / ((img.naturalHeight / img.naturalWidth) * 1000 || 1400));
      const fitZoom = Math.min(1.0, Math.max(0.25, Math.floor(ratio * 100) / 100));
      zoomOp(fitZoom);
      viewport.scrollTo({ top: 0, left: 0, behavior: 'smooth' });
    }

    // ================= 空格快速审题 (Spacebar Quick Look) =================
    /** 鼠标离开按钮后再等这么久，才淡出顶栏和底栏。 */
    const QL_CHROME_HIDE_DELAY_MS = 2000;
    let quickLookChromeHideTimer = 0;
    function clearQuickLookChromeHideTimer() {
      if (!quickLookChromeHideTimer) return;
      clearTimeout(quickLookChromeHideTimer);
      quickLookChromeHideTimer = 0;
    }

    /**
     * 安装快速审题栏的显隐监听。
     *
     * 只有鼠标移到周围黑色遮罩上，才开始 2 秒计时，然后外壳淡出。
     * 指针还在白底或题卡上时不计时。移出窗口也不算。
     * 鼠标回到按钮或顶栏/底栏上立刻去掉 .is-idle，外壳再淡入。
     * 题干上停留不把外壳叫出来。
     *
     * 黑色区域是弹窗自己（.ql-backdrop）里、白色卡片外面的那一圈。
     * 不能拿整块遮罩当「还在界面上」，否则指针停在黑边上也不会淡出。
     *
     * 状态唯一真源 = 弹窗根节点的 .is-idle class。
     * 挂上监听时加上 .ql-idle-js，:has() 兜底只在 JS 没接管时生效，
     * 避免打开的第一帧指针还没进卡片就把顶栏底栏藏掉。
     *
     * 触屏没有 hover：pointerType 不是 mouse 就直接不处理，
     * 加上 CSS 里 @media (hover: none) 强制全亮，双保险。
     */
    function installQuickLookIdleHover() {
      const modal = document.getElementById('quickLookModal');
      const panel = modal?.querySelector('.ql-panel');
      if (!modal || !panel) return;
      // JS 接管后 :has() 兜底退出。打开瞬间指针通常还不在刚出现的卡片上，
      // 那条兜底会先藏掉顶栏和底栏，过渡结束才淡回来。
      modal.classList.add('ql-idle-js');
      if (modal.dataset.qlIdleHover === '1') return;
      modal.dataset.qlIdleHover = '1';
      const setIdle = (idle) => {
        // 只认鼠标指针：触摸笔/手指的 enter/leave 语义不可靠
        if (idle && !window.matchMedia('(hover: hover)').matches) return;
        if (idle && document.activeElement?.matches?.(':focus-visible') && panel.contains(document.activeElement)) return;
        modal.classList.toggle('is-idle', idle);
      };
      const isQuickLookChrome = (node) => {
        if (!node || !node.closest || !panel.contains(node)) return false;
        return !!(node.closest('button') || node.closest('.ql-chrome'));
      };
      const isQuickLookBackdrop = (node) => {
        if (!node || node.nodeType !== 1 || !modal.contains(node)) return false;
        return !panel.contains(node);
      };
      const showChrome = () => {
        clearQuickLookChromeHideTimer();
        setIdle(false);
      };
      // Tab 进入按钮时同样恢复外壳，不能让键盘焦点停在透明按钮上。
      panel.addEventListener('focusin', showChrome);
      const scheduleHide = () => {
        clearQuickLookChromeHideTimer();
        quickLookChromeHideTimer = setTimeout(() => {
          quickLookChromeHideTimer = 0;
          setIdle(true);
        }, QL_CHROME_HIDE_DELAY_MS);
      };
      panel.addEventListener('pointerenter', (e) => {
        if (e.pointerType && e.pointerType !== 'mouse') return;
        // 回到白底或题卡上，取消还没到点的淡出
        clearQuickLookChromeHideTimer();
        if (isQuickLookChrome(e.target)) showChrome();
      });
      // 从题干移到按钮时，指针一直在卡片里，pointerenter 不会再响
      panel.addEventListener('pointerover', (e) => {
        if (e.pointerType && e.pointerType !== 'mouse') return;
        if (isQuickLookChrome(e.target)) showChrome();
      });
      // 只有从卡片进入黑色遮罩才开始计时。卡片内部移动、移出窗口都不算。
      modal.addEventListener('pointerover', (e) => {
        if (e.pointerType && e.pointerType !== 'mouse') return;
        if (!isQuickLookBackdrop(e.target) || isQuickLookBackdrop(e.relatedTarget)) return;
        scheduleHide();
      });
    }

    /**
     * 打开快速审题弹窗并定位到指定题目
     * @param {string} qid 题目 ID
     */
    function openQuickLookModal(qid) {
      const idx = filteredQuestions.findIndex(q => q.id === qid);
      if (idx === -1) return;
      quickLookQuestionIndex = idx;
      if (qid) recordRecentQuestion(qid);
      // 每次打开默认隐藏答案与解析，避免随机做题或审题时剧透
      quickLookShowAnalysis = false;
      renderQuickLookModal();
      const modal = document.getElementById('quickLookModal');
      if (modal) {
        // 先声明 JS 接管，再拿掉 hidden。顺序反了的话，显示的第一帧仍走 :has()
        // 兜底，顶栏和底栏会先没掉再淡回来。
        installQuickLookIdleHover();
        installQuickLookStemFrame();
        syncQuickLookStemFrame();
        // 上次离开留下的 2 秒计时不能作用到这次打开的题
        clearQuickLookChromeHideTimer();
        // 上次关闭时若指针在弹窗外，淡出态会留在 DOM 上 —— 打开先清掉，保证全亮
        modal.classList.remove('is-idle');
        modal.classList.remove('hidden');
      }
      const pane = document.getElementById('qlReadingPane');
      if (pane) pane.scrollTop = 0;
    }

    /**
     * 关闭快速审题弹窗
     */
    function closeQuickLookModal() {
      const modal = document.getElementById('quickLookModal');
      if (!modal) return;
      modal.classList.add('hidden');
      clearQuickLookChromeHideTimer();
      // 清掉淡出态：否则下次打开时若指针仍在弹窗外，会带着栏已经藏起的残态
      modal.classList.remove('is-idle');
    }

    /**
     * 在当前筛选列表内上下切题
     * @param {number} step 偏移量（-1 或 +1）
     */
    function navQuickLook(step) {
      const newIdx = quickLookQuestionIndex + step;
      if (newIdx < 0 || newIdx >= filteredQuestions.length) {
        showToast(step < 0 ? '已是第一道题' : '已是最后一道题', 'info');
        return;
      }
      quickLookQuestionIndex = newIdx;
      // 切题时自动重新隐藏下一题答案
      quickLookShowAnalysis = false;
      renderQuickLookModal();
      const pane = document.getElementById('qlReadingPane');
      if (pane) pane.scrollTop = 0;
    }

    /**
     * 切换快速审题中答案与解析的显示/隐藏状态
     */
    function toggleQuickLookAnalysis() {
      const q = filteredQuestions[quickLookQuestionIndex];
      if (!q) return;
      quickLookShowAnalysis = !quickLookShowAnalysis;
      const analysisContainer = document.getElementById('qlAnalysisContainer');
      renderQuickLookSolution(analysisContainer, q);
      if (quickLookShowAnalysis && analysisContainer) {
        triggerKaTeX(analysisContainer);
      }
    }

    /**
     * 同步更新快速审题顶栏的收藏按钮状态
     * @param {boolean} isFav 是否已收藏
     * @param {string|null} targetQid 限定仅当快速审题当前题匹配时更新
     */
    function renderQuickLookFavoriteState(isFav, targetQid = null) {
      if (targetQid) {
        const activeQ = filteredQuestions[quickLookQuestionIndex];
        if (!activeQ || activeQ.id !== targetQid) return;
      }
      const btn = document.getElementById('qlFavoriteBtn');
      const icon = document.getElementById('qlFavoriteIcon');
      const label = document.getElementById('qlFavoriteLabel');
      if (!btn) return;
      btn.className = isFav
        ? 'px-2.5 py-1.5 bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer flex items-center gap-1'
        : 'px-2.5 py-1.5 bg-white hover:bg-rose-50 text-slate-700 border border-slate-200 rounded-lg text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer flex items-center gap-1';
      if (icon) icon.innerText = isFav ? '♥' : '♡';
      if (label) label.innerText = isFav ? '已收藏' : '收藏';
    }

    /**
     * 将文本渲染为带 KaTeX 公式的安全排版节点（优先复用 QB.renderTypeset）
     * @param {HTMLElement} el 目标节点
     * @param {string} rawText 原始文本
     */
    function renderQuickLookTypeset(el, rawText) {
      if (!el) return;
      const text = String(rawText || '').trim();
      if (!text) {
        el.innerHTML = '<span class="text-slate-400 italic">（空）</span>';
        return;
      }
      const qb = window.QBRender || window.QB;
      if (qb && typeof qb.renderTypeset === 'function') {
        qb.renderTypeset(el, text);
      } else {
        el.innerHTML = sanitizeMathHtml(escapeHtml(text).replace(/\n/g, '<br>'));
      }
    }

    /**
     * 渲染快速审题左侧的题干与选项正文，并绑定配图点击放大
     * @param {HTMLElement} container 容器节点
     * @param {object} q 题目对象
     */
    function renderQuickLookStem(container, q) {
      if (!container) return;
      const qb = window.QBRender || window.QB;
      const hasStructuredStem = Boolean(q.rawStem && String(q.rawStem).trim());
      if (qb && typeof qb.renderQuestion === 'function' && hasStructuredStem) {
        qb.renderQuestion(container, {
          question_type: q.questionTypeCode || 'free_response',
          number: q.questionNumber || '',
          stem: q.rawStem || '',
          options: q.rawOptions || null,
          figures: Array.isArray(q.rawFigures) ? q.rawFigures : []
        }, {
          showNumber: false,
          showAnswer: 'none',
          trackSource: false
        });
      } else {
        container.innerHTML = sanitizeMathHtml(q.content || '<span class="text-slate-400">暂无题干内容</span>');
      }

      // 为题干内未绑定点击事件的图片统一绑定灯箱放大
      container.querySelectorAll('img').forEach((img, idx) => {
        if (!img.onclick) {
          img.title = img.title || '点击放大查看高清原图';
          img.onclick = (e) => {
            e.stopPropagation();
            previewImageModal(img.src, `${questionIdentity(q)} 配图 ${idx + 1}`);
          };
        }
      });
    }

    /**
     * 渲染快速审题里的附图缩略网格（可点击灯箱放大）
     * @param {Array} figures 配图数组
     * @param {string} titlePrefix 灯箱标题前缀
     * @returns {string} HTML 字符串
     */
    function buildQuickLookFiguresHtml(figures, titlePrefix) {
      const list = Array.isArray(figures) ? figures.filter(f => f && f.url) : [];
      if (!list.length) return '';
      return `
        <div class="flex flex-wrap gap-3 pt-2">
          ${list.map((fig, idx) => {
            const safeUrl = escapeHtml(fig.url);
            const safeTitle = escapeHtml(`${titlePrefix} 配图 ${idx + 1}`);
            const safeCap = fig.caption ? escapeHtml(fig.caption) : '';
            return `
              <figure class="ql-fig-card inline-flex flex-col items-center gap-1">
                <img src="${safeUrl}" alt="${safeTitle}" onclick="event.stopPropagation(); previewImageModal('${safeUrl}', '${safeTitle}')" title="点击放大查看原图" />
                ${safeCap ? `<figcaption class="text-[11px] text-slate-500 text-center max-w-[200px] truncate">${safeCap}</figcaption>` : ''}
              </figure>
            `;
          }).join('')}
        </div>
      `;
    }

    /**
     * 渲染快速审题的分层答案与解析区（正式解析 / 原卷答案 / AI 初稿）
     * @param {HTMLElement} container 容器节点
     * @param {object} q 题目对象
     */
    function renderQuickLookSolution(container, q) {
      if (!container) return;
      const saved = q.savedSolution && (q.savedSolution.answer || q.savedSolution.analysis || (Array.isArray(q.savedSolution.figures) && q.savedSolution.figures.length))
        ? q.savedSolution
        : null;
      const hasRaw = Boolean((q.rawAnswer && String(q.rawAnswer).trim()) || (q.rawAnalysis && String(q.rawAnalysis).trim()));
      const ai = q.aiAnswer && (q.aiAnswer.answer || q.aiAnswer.analysis) ? q.aiAnswer : null;

      // 更新顶栏解析状态徽标
      const statusBadge = document.getElementById('qlSolutionStatusBadge');
      if (statusBadge) {
        if (saved) {
          statusBadge.className = 'text-xs px-2.5 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200 font-semibold whitespace-nowrap shrink-0';
          statusBadge.innerText = '✓ 已有正式解析';
        } else if (hasRaw) {
          statusBadge.className = 'text-xs px-2.5 py-0.5 rounded-full bg-sky-50 text-sky-700 border border-sky-200 font-medium whitespace-nowrap shrink-0';
          statusBadge.innerText = '原卷含答案';
        } else if (ai) {
          statusBadge.className = 'text-xs px-2.5 py-0.5 rounded-full bg-amber-50 text-amber-700 border border-amber-200 font-medium whitespace-nowrap shrink-0';
          statusBadge.innerText = '⚡ 仅 AI 初稿';
        } else if (q.detailReadError) {
          // 读不到详情 ≠ 没有解析。以前这里一律说「暂无解析」，把读失败说成了没有内容。
          statusBadge.className = 'text-xs px-2.5 py-0.5 rounded-full bg-amber-50 text-amber-800 border border-amber-200 font-medium whitespace-nowrap shrink-0';
          statusBadge.innerText = '⚠ 解析没读到';
        } else {
          statusBadge.className = 'text-xs px-2.5 py-0.5 rounded-full bg-slate-100 text-slate-500 border border-slate-200 font-medium whitespace-nowrap shrink-0';
          statusBadge.innerText = '○ 暂无解析';
        }
      }

      const safeQid = escapeHtml(q.id);
      const hasAnySolution = Boolean(saved || hasRaw || ai);
      const blocks = [];

      if (hasAnySolution && !quickLookShowAnalysis) {
        const summaryHint = saved
          ? '已收录正式答案与解析'
          : (hasRaw ? '原卷含参考答案' : '已有 AI 解析初稿');
        blocks.push(`
          <div class="rounded-xl border border-slate-200/90 bg-white px-4 py-3 flex flex-wrap items-center justify-between gap-3 shadow-2xs">
            <div class="flex items-center gap-2 text-xs text-slate-600">
              <span class="font-semibold text-slate-800">答案与解析默认隐藏</span>
              <span class="text-slate-400">· ${summaryHint}</span>
            </div>
            <button type="button" id="qlToggleAnalysisBtn" onclick="toggleQuickLookAnalysis()" class="px-3 py-1.5 rounded-lg bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-200/80 text-xs font-semibold whitespace-nowrap shrink-0 cursor-pointer flex items-center gap-1.5 transition-colors">
              <span>👁 查看答案与解析</span>
              <span class="text-[10px] text-emerald-600/80 font-mono">V</span>
            </button>
          </div>
          <div id="qlAiStatusHost_${safeQid}" class="hidden"></div>
        `);
        container.innerHTML = blocks.join('');
        return;
      }

      const rawCardHtml = hasRaw ? `
        <section class="rounded-xl border border-slate-200 bg-white p-4 sm:p-5 space-y-2.5 shadow-2xs">
          <div class="flex items-center justify-between gap-2 pb-2 border-b border-slate-100">
            <span class="text-xs font-bold text-slate-700">原卷参考答案与解析</span>
            ${!saved ? `<button type="button" onclick="openSolutionEditorFromQuickLook()" class="text-[11px] font-medium text-emerald-700 hover:text-emerald-900 whitespace-nowrap cursor-pointer">转为正式解析 →</button>` : ''}
          </div>
          ${q.rawAnswer ? `
            <div class="flex items-baseline gap-2">
              <span class="text-xs font-bold text-slate-600 whitespace-nowrap shrink-0">【参考答案】</span>
              <div class="ql-sol-content font-semibold text-slate-900" data-ql-typeset="raw-answer"></div>
            </div>
          ` : ''}
          ${q.rawAnalysis ? `
            <div class="ql-sol-content font-serif text-slate-700" data-ql-typeset="raw-analysis"></div>
          ` : ''}
        </section>
      ` : '';

      const aiCardHtml = ai ? `
        <section class="rounded-xl border border-emerald-200/80 bg-white p-4 sm:p-5 space-y-2.5 shadow-2xs">
          <div class="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-emerald-100">
            <div class="flex items-center gap-2 min-w-0">
              <span class="text-xs font-bold text-emerald-800 whitespace-nowrap">⚡ AI 智能解析初稿</span>
              ${ai.model ? `<span class="text-[10px] px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 font-medium truncate max-w-[220px]">${escapeHtml(ai.model)}</span>` : ''}
            </div>
            <button type="button" onclick="triggerQuickLookAiAnalysis()" class="text-[11px] font-medium text-emerald-700 hover:text-emerald-900 whitespace-nowrap cursor-pointer">↻ 重新推导</button>
          </div>
          ${ai.answer ? `
            <div class="flex items-baseline gap-2">
              <span class="text-xs font-bold text-emerald-800 whitespace-nowrap shrink-0">【参考答案】</span>
              <div class="ql-sol-content font-semibold text-slate-900" data-ql-typeset="ai-answer"></div>
            </div>
          ` : ''}
          ${ai.analysis ? `
            <div class="ql-sol-content font-serif text-slate-800" data-ql-typeset="ai-analysis"></div>
          ` : ''}
        </section>
      ` : '';

      if (saved) {
        blocks.push(`
          <section class="rounded-xl border border-emerald-200 bg-emerald-50/45 p-4 sm:p-5 space-y-3 shadow-2xs">
            <div class="flex items-center justify-between gap-2 pb-2 border-b border-emerald-200/60">
              <span class="text-xs font-bold text-emerald-900 flex items-center gap-1.5"><span>✓</span><span>正式答案与解析</span></span>
              <button type="button" onclick="openSolutionEditorFromQuickLook()" class="text-[11px] font-semibold text-emerald-700 hover:text-emerald-900 whitespace-nowrap cursor-pointer">✎ 编辑正式解析</button>
            </div>
            ${saved.answer ? `
              <div class="flex items-baseline gap-2">
                <span class="text-xs font-bold text-emerald-800 whitespace-nowrap shrink-0">【答案】</span>
                <div class="ql-sol-content font-semibold text-emerald-950" data-ql-typeset="saved-answer"></div>
              </div>
            ` : ''}
            ${saved.analysis ? `
              <div class="space-y-1">
                <div class="text-xs font-bold text-emerald-800">【解析】</div>
                <div class="ql-sol-content font-serif" data-ql-typeset="saved-analysis"></div>
              </div>
            ` : ''}
            ${buildQuickLookFiguresHtml(saved.figures, `${questionIdentity(q)} 正式解析`)}
          </section>
        `);
        if (rawCardHtml || aiCardHtml) {
          blocks.push(`
            <details class="group rounded-xl border border-slate-200/80 bg-white/80 px-4 py-2.5 text-xs text-slate-600">
              <summary class="cursor-pointer select-none font-medium text-slate-500 hover:text-slate-800 flex items-center justify-between">
                <span>展开原卷答案 / AI 初稿对照</span>
                <span class="text-[11px] text-slate-400 group-open:hidden">点击展开</span>
              </summary>
              <div class="pt-3 space-y-3">${rawCardHtml}${aiCardHtml}</div>
            </details>
          `);
        }
      } else {
        if (rawCardHtml) blocks.push(rawCardHtml);
        if (aiCardHtml) blocks.push(aiCardHtml);
      }

      if (hasAnySolution && quickLookShowAnalysis) {
        blocks.unshift(`
          <div class="flex items-center justify-between px-1">
            <span class="text-[11px] font-semibold text-slate-400">答案与解析已展开</span>
            <button type="button" id="qlToggleAnalysisBtn" onclick="toggleQuickLookAnalysis()" class="px-2.5 py-1 rounded-md bg-white hover:bg-slate-100 text-slate-600 border border-slate-200 text-[11px] font-medium whitespace-nowrap cursor-pointer">
              🙈 收起答案 (V)
            </button>
          </div>
        `);
      }

      if (!blocks.length) {
        // 详情没读到 ≠ 这道题没有解析。以前这里一律说「还没有答案与解析」，把读失败说成了没有内容。
        const readFailed = Boolean(q.detailReadError);
        blocks.push(`
          <section class="rounded-xl border border-dashed ${readFailed ? 'border-amber-200 bg-amber-50/50' : 'border-slate-300 bg-white/80'} p-5 flex flex-wrap items-center justify-between gap-3">
            <div class="space-y-0.5">
              <div class="text-xs font-semibold ${readFailed ? 'text-amber-900' : 'text-slate-700'}">${readFailed ? '这道题的解析没读到' : '这道题还没有答案与解析'}</div>
              <div class="text-[11px] ${readFailed ? 'text-amber-800' : 'text-slate-400'}">${readFailed
                ? '读取详情失败（' + escapeHtml(q.detailReadError) + '）：这里显示的是「读不到」，不是「没有解析」。先重试读取，或直接录入正式解析。'
                : '可立即打开图文解析编辑器录入，或调用 AI 生成解题思路初稿'}</div>
            </div>
            <div class="flex items-center gap-2 shrink-0">
              ${readFailed
                ? `<button type="button" onclick="retryReadQuestionDetail('${safeQid}')" class="px-3 py-1.5 rounded-lg bg-white hover:bg-slate-50 text-amber-800 border border-amber-200 text-xs font-medium whitespace-nowrap cursor-pointer">↻ 重新读取</button>`
                : `<button type="button" onclick="openSolutionEditorFromQuickLook()" class="px-3 py-1.5 rounded-lg bg-white hover:bg-slate-50 text-slate-700 border border-slate-200 text-xs font-medium whitespace-nowrap cursor-pointer">✎ 录入正式解析</button>`}
              <button type="button" onclick="triggerQuickLookAiAnalysis()" class="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold whitespace-nowrap cursor-pointer shadow-2xs">⚡ AI 生成解析</button>
            </div>
          </section>
        `);
      }

      blocks.push(`<div id="qlAiStatusHost_${safeQid}" class="hidden"></div>`);
      container.innerHTML = blocks.join('');

      // 使用统一排版管线渲染每一段答案/解析中的 KaTeX 公式
      const textMap = {
        'saved-answer': saved?.answer || '',
        'saved-analysis': saved?.analysis || '',
        'raw-answer': q.rawAnswer || '',
        'raw-analysis': q.rawAnalysis || '',
        'ai-answer': ai?.answer || '',
        'ai-analysis': ai?.analysis || ''
      };
      container.querySelectorAll('[data-ql-typeset]').forEach(el => {
        const key = el.getAttribute('data-ql-typeset');
        renderQuickLookTypeset(el, textMap[key] || '');
      });
    }

    /**
     * 渲染快速审题里的已确认知识点标签与底部元数据（剔除未确认的 AI 推荐标签）
     * @param {object} q 题目对象
     */
    function renderQuickLookMeta(q) {
      const sourceEl = document.getElementById('qlSourceText');
      const paperBtn = document.getElementById('qlPaperBtn');
      const tagsContainer = document.getElementById('qlTagsContainer');

      const pageNum = q.paperPage || q.sourcePage || ((q.sourcePageIdx ?? 0) + 1);
      if (sourceEl) {
        const parts = [`出处：${q.source || '真题资料'}`];
        if (q.documentId) parts.push(`第 ${pageNum} 页`);
        if (q.section) parts.push(q.section);
        sourceEl.innerText = parts.join(' · ');
      }

      if (paperBtn) {
        const hasDoc = Boolean(q.documentId);
        paperBtn.disabled = !hasDoc;
        paperBtn.className = hasDoc
          ? 'px-2.5 py-1 bg-white hover:bg-slate-100 text-slate-700 border border-slate-200 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer flex items-center gap-1'
          : 'px-2.5 py-1 bg-slate-100 text-slate-400 border border-slate-200/70 rounded-md text-xs font-medium whitespace-nowrap shrink-0 cursor-not-allowed opacity-70 flex items-center gap-1';
        paperBtn.title = hasDoc ? `查看本题在原卷第 ${pageNum} 页的裁切区域` : '该题暂无关联原卷页面';
      }

      if (!tagsContainer) return;
      // 仅展示用户已确认的正式标签（过滤掉 needsReview 与未采纳的 aiSuggestedTags）
      const confirmedTags = Array.isArray(q.tags)
        ? q.tags.filter(t => t && !t.needsReview && (t.name || typeof t === 'string'))
        : [];

      if (!confirmedTags.length) {
        tagsContainer.innerHTML = '';
        tagsContainer.classList.add('hidden');
        tagsContainer.classList.remove('flex');
        return;
      }

      const kindStyle = {
        knowledge: 'bg-emerald-50 text-emerald-700 border-emerald-200',
        method: 'bg-sky-50 text-sky-700 border-sky-200',
        source: 'bg-amber-50 text-amber-700 border-amber-200'
      };
      tagsContainer.innerHTML = confirmedTags.map(t => {
        const name = typeof t === 'string' ? t : t.name;
        const cls = kindStyle[t.kind] || 'bg-slate-100 text-slate-700 border-slate-200';
        return `<span class="inline-flex items-center px-2 py-0.5 rounded-md border text-[11px] font-medium ${cls}">${escapeHtml(name)}</span>`;
      }).join('');
      tagsContainer.classList.remove('hidden');
      tagsContainer.classList.add('flex');
    }

    /**
     * 刷新快速审题弹窗的全部视图与状态
     */
    function renderQuickLookModal() {
      const q = filteredQuestions[quickLookQuestionIndex];
      if (!q) return;

      currentActiveQuestionId = q.id;

      document.getElementById('qlTitleBadge').innerText = `${questionIdentity(q)} · 快速审题 (${quickLookQuestionIndex + 1}/${filteredQuestions.length})`;
      const qlNameEl = document.getElementById('qlNameInput');
      if (qlNameEl) qlNameEl.value = getQuestionDisplayName(q);
      document.getElementById('qlTypeBadge').innerText = q.questionType;
      const starEl = document.getElementById('qlStarBadge');
      if (starEl) {
        const stars = q.difficultyStars > 0 ? '★'.repeat(q.difficultyStars) : '';
        starEl.innerText = stars;
        starEl.classList.toggle('hidden', !stars);
      }
      document.getElementById('qlScoreBadge').innerText = `${q.score || 5} 分`;

      const inBasket = basketQuestionIds.has(q.id);
      const basketBtn = document.getElementById('qlBasketBtn');
      if (basketBtn) {
        basketBtn.className = inBasket
          ? 'px-3 py-1.5 bg-emerald-600 text-white rounded-lg text-xs font-semibold shadow-2xs hover:bg-emerald-700 whitespace-nowrap shrink-0 cursor-pointer'
          : 'px-3 py-1.5 bg-emerald-50 text-emerald-700 hover:bg-emerald-100 border border-emerald-200 rounded-lg text-xs font-semibold whitespace-nowrap shrink-0 cursor-pointer';
        basketBtn.innerText = inBasket ? '✓ 已在试题篮' : '+ 试题篮';
      }

      renderQuickLookFavoriteState(favoritesSet.has(q.id));
      renderQuickLookStem(document.getElementById('qlContentContainer'), q);
      renderQuickLookSolution(document.getElementById('qlAnalysisContainer'), q);
      renderQuickLookMeta(q);

      triggerKaTeX(document.getElementById('quickLookModal'));
      syncQuickLookStemFrame();
      requestAnimationFrame(syncQuickLookStemFrame);
    }

    function syncQuickLookStemFrame() {
      const panel = document.querySelector('#quickLookModal .ql-panel');
      const gap = document.getElementById('qlStemGap');
      const stem = document.querySelector('#quickLookModal .ql-stem');
      if (!panel || !gap || !stem) return;
      const height = stem.offsetHeight;
      if (height) gap.style.height = height + 'px';
      const panelRect = panel.getBoundingClientRect();
      const gapRect = gap.getBoundingClientRect();
      stem.style.top = (gapRect.top - panelRect.top) + 'px';
      stem.style.left = (gapRect.left - panelRect.left) + 'px';
      stem.style.width = gapRect.width + 'px';
      // 题卡浮在淡出外壳之外，但滚动时仍须被阅读区裁剪，不能覆盖顶栏/底栏按钮。
      const pane = document.getElementById('qlReadingPane');
      if (pane) {
        const paneRect = pane.getBoundingClientRect();
        const stemRect = stem.getBoundingClientRect();
        const top = Math.max(0, paneRect.top - stemRect.top);
        const bottom = Math.max(0, stemRect.bottom - paneRect.bottom);
        stem.style.clipPath = `inset(${top}px 0px ${bottom}px 0px)`;
      }
    }

    function installQuickLookStemFrame() {
      const pane = document.getElementById('qlReadingPane');
      const stem = document.querySelector('#quickLookModal .ql-stem');
      if (!pane || !stem || pane.dataset.qlStemFrame === '1') return;
      pane.dataset.qlStemFrame = '1';
      pane.addEventListener('scroll', syncQuickLookStemFrame, { passive: true });
      if (window.ResizeObserver) {
        const observer = new ResizeObserver(syncQuickLookStemFrame);
        observer.observe(stem);
        observer.observe(pane);
      }
    }

    function toggleBasketFromQuickLook() {
      const q = filteredQuestions[quickLookQuestionIndex];
      if (!q) return;
      toggleBasketItem(q.id);
      renderQuickLookModal();
    }

    function toggleFavoriteFromQuickLook() {
      const q = filteredQuestions[quickLookQuestionIndex];
      if (!q) return;
      toggleFavorite(q.id);
    }

    function openSolutionEditorForId(qid, options = {}) {
      if (!qid) return;
      if (typeof window.openSolutionEditor === 'function') {
        window.openSolutionEditor([qid], {
          focusField: options.focusField || 'answer',
          returnTo: options.returnTo || ''
        });
      } else {
        showToast('统一编辑工作台脚本尚未就绪，请稍后再试', 'error');
      }
    }

    function openSolutionEditorFromQuickLook() {
      const q = filteredQuestions[quickLookQuestionIndex];
      if (!q) return;
      closeQuickLookModal();
      openSolutionEditorForId(q.id, { focusField: 'answer' });
    }

    function openEditFromQuickLook() {
      const q = filteredQuestions[quickLookQuestionIndex];
      if (!q) return;
      closeQuickLookModal();
      openSolutionEditorForId(q.id, { focusField: 'stem' });
    }

    /**
     * 在快速审题上方直接唤起原卷对照视口
     */
    function openPaperFromQuickLook() {
      const q = filteredQuestions[quickLookQuestionIndex];
      if (!q || !q.documentId) {
        showToast('当前试题暂无关联原卷图片', 'info');
        return;
      }
      const pageIdx = q.sourcePageIdx ?? (q.sourcePage ? q.sourcePage - 1 : 0);
      openOriginalPaperModal(q.documentId, pageIdx, q.source || '原卷查看', q.id);
    }

    function openRecropFromQuickLook() {
      const q = filteredQuestions[quickLookQuestionIndex];
      if (!q || !q.documentId) {
        showToast('当前试题暂无关联原卷图片', 'info');
        return;
      }
      openOriginalRecropModal(q.id);
    }

    /**
     * 复制当前快速审题题目的 Markdown 文本
     */
    function copyTextFromQuickLook() {
      const q = filteredQuestions[quickLookQuestionIndex];
      if (!q) return;
      copyQuestionText(q.id, 'markdown');
    }

    /**
     * 在快速审题弹窗内触发 AI 答案解析推导
     */
    function triggerQuickLookAiAnalysis() {
      const q = filteredQuestions[quickLookQuestionIndex];
      if (!q) return;
      quickLookShowAnalysis = true;
      requestAiReAnalysis(q.id);
    }

    function copyImageFromQuickLook() {
      const q = filteredQuestions[quickLookQuestionIndex];
      if (!q) return;
      const btn = document.getElementById('qlCopyImageBtn');
      copyQuestionImage(q.id, btn);
    }

    function copyCurrentImageFromInspector() {
      const targetId = currentActiveQuestionId || (filteredQuestions[0] && filteredQuestions[0].id);
      if (!targetId) {
        showToast('请先选择一道题目', 'info');
        return;
      }
      const btn = document.getElementById('metaCopyImageBtn');
      copyQuestionImage(targetId, btn);
    }

    function copyCurrentTextFromInspector() {
      const targetId = currentActiveQuestionId || (filteredQuestions[0] && filteredQuestions[0].id);
      if (!targetId) {
        showToast('请先选择一道题目', 'info');
        return;
      }
      copyQuestionText(targetId, 'markdown');
    }

    // ================= 批量操作浮动工具栏 =================
    function syncSelectAllCountTip(count = selectedQuestionIds.size) {
      const label = document.getElementById('selectAllLabel');
      if (label) setEagleTip(label, { title: `已勾选 ${count} 题` });
    }

    function updateBatchActionBar() {
      const bar = document.getElementById('batchActionBar');
      const countBadge = document.getElementById('batchCountBadge');
      const count = selectedQuestionIds.size;
      syncSelectAllCountTip(count);
      const selectAllCb = document.getElementById('selectAllCheckbox');
      if (selectAllCb) {
        const total = filteredQuestions.length;
        const hitInFiltered = total > 0 ? filteredQuestions.reduce((acc, q) => acc + (selectedQuestionIds.has(q.id) ? 1 : 0), 0) : 0;
        selectAllCb.checked = total > 0 && hitInFiltered === total;
        selectAllCb.indeterminate = hitInFiltered > 0 && hitInFiltered < total;
      }
      if (!bar) return;

      if (count >= 2) {
        bar.classList.remove('hidden');
        if (countBadge) countBadge.innerText = `已勾选 ${count} 题`;
      } else {
        bar.classList.add('hidden');
      }
    }

    function batchAddToBasket() {
      selectedQuestionIds.forEach(id => basketQuestionIds.add(id));
      try {
        localStorage.setItem('qb-basket', JSON.stringify(Array.from(basketQuestionIds)));
      } catch (e) {}
      updateBasketBadges();
      applyFilters();
      showToast(`已将选中的 ${selectedQuestionIds.size} 道试题加入试题篮！`, 'success');
    }

    function batchToggleFavorite() {
      selectedQuestionIds.forEach(id => favoritesSet.add(id));
      try {
        localStorage.setItem('qb-favorites', JSON.stringify(Array.from(favoritesSet)));
      } catch (e) {}
      updateFavoritesBadge();
      renderFolderTree();
      applyFilters();
      showToast(`已将选中的 ${selectedQuestionIds.size} 道试题加入收藏！`, 'success');
    }

    /**
     * 批量将勾选题目放入我的文件夹
     */
    function batchAssignToFolder() {
      const ids = Array.from(selectedQuestionIds);
      if (ids.length === 0) return;
      openFolderPickerForQuestions(ids);
    }

    function batchExportPaper() {
      selectedQuestionIds.forEach(id => basketQuestionIds.add(id));
      try {
        localStorage.setItem('qb-basket', JSON.stringify(Array.from(basketQuestionIds)));
      } catch (e) {}
      updateBasketBadges();
      openBasketExportModal();
    }

    function clearBatchSelection() {
      selectedQuestionIds.clear();
      document.querySelectorAll('#questionListContainer input[type="checkbox"]').forEach(cb => cb.checked = false);
      updateBatchActionBar();
      renderRightInspector();
    }

    // ================= 试题篮与组卷导出 =================
    let basketQuestionScores = {};
    let currentUsageBatchKey = '';

    function ensureUsageBatchKey() {
      if (!currentUsageBatchKey) {
        if (window.crypto && typeof window.crypto.randomUUID === 'function') {
          currentUsageBatchKey = window.crypto.randomUUID();
        } else {
          currentUsageBatchKey = `b_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
        }
      }
      return currentUsageBatchKey;
    }

    function readTypeScoresFromUi() {
      const defaults = (window.ExamExport && window.ExamExport.DEFAULT_TYPE_SCORES) || {
        single_choice: 5,
        multiple_choice: 6,
        fill_blank: 5,
        true_false: 2,
        free_response: 12,
        other: 5
      };
      const out = {};
      Object.keys(defaults).forEach(k => {
        const el = document.getElementById(`typeScore_${k}`);
        const num = Number(el && el.value);
        out[k] = (Number.isFinite(num) && num >= 0 && num <= 200) ? num : defaults[k];
      });
      return out;
    }

    function formatStage4ScoreText(val) {
      if (window.ExamExport && typeof window.ExamExport.formatScore === 'function') {
        return window.ExamExport.formatScore(val);
      }
      const n = Number(val);
      if (!Number.isFinite(n)) return '0';
      return Number.isInteger(n) ? String(n) : String(Number(n.toFixed(1)));
    }

    function updateScoringUiSummary() {
      const enabled = Boolean(document.getElementById('exportScoringEnabled')?.checked);
      const panel = document.getElementById('scoringConfigPanel');
      const badge = document.getElementById('exportTotalScoreBadge');
      if (panel) panel.classList.toggle('hidden', !enabled);
      if (!badge) return;
      if (!enabled) {
        badge.classList.add('hidden');
        return;
      }
      const basketList = Array.from(basketQuestionIds)
        .map(id => questionsData.find(q => String(q.id) === String(id)))
        .filter(Boolean);
      const typeScores = readTypeScoresFromUi();
      let total = 0;
      basketList.forEach(q => {
        const qid = String(q.id);
        const typeKey = q.questionTypeCode || 'other';
        if (Object.prototype.hasOwnProperty.call(basketQuestionScores, qid)) {
          total += Number(basketQuestionScores[qid]) || 0;
        } else {
          total += Object.prototype.hasOwnProperty.call(typeScores, typeKey) ? typeScores[typeKey] : (typeScores.other || 5);
        }
      });
      badge.textContent = `满分：${formatStage4ScoreText(total)} 分`;
      badge.classList.remove('hidden');
    }

    function syncExportPaperLabels() {
      const spec = document.getElementById('exportPaperSpec')?.value || 'a4';
      const isA3 = spec === 'a3_2col';
      const prevBtnLbl = document.getElementById('exportPreviewBtnLabel');
      const pdfBtnLbl = document.getElementById('exportPdfBtnLabel');
      const modalTitle = document.getElementById('basketPreviewModalTitle');
      const statusLine = document.getElementById('exportStatusLine');
      if (prevBtnLbl) prevBtnLbl.textContent = isA3 ? '👁 预览 A3 双栏试卷' : '👁 预览 A4 试卷';
      if (pdfBtnLbl) pdfBtnLbl.textContent = isA3 ? '📄 导出 PDF（A3 双栏）' : '📄 导出 PDF（A4 分页）';
      if (modalTitle) modalTitle.textContent = isA3 ? '👁 A3 双栏试卷预览' : '👁 A4 试卷预览';
      if (statusLine && !statusLine.dataset.customStatus) {
        statusLine.textContent = isA3
          ? '排版与内容由题库正式排版引擎完成：A3 横向双栏（可配正反镜像密封线），Word 与 PDF 三端一致。'
          : '排版与内容由题库正式排版引擎完成：Word 可继续编辑，PDF 为 A4 分页文件。';
      }
    }

    function onScoringToggleChanged() {
      updateScoringUiSummary();
      renderBasketModalList();
      onExportOptionsChanged();
    }

    function onTypeScoreInputChanged() {
      updateScoringUiSummary();
      renderBasketModalList();
      onExportOptionsChanged();
    }

    function setBasketQuestionScore(qid, rawValue) {
      const key = String(qid);
      const trimmed = String(rawValue == null ? '' : rawValue).trim();
      if (!trimmed) {
        delete basketQuestionScores[key];
      } else {
        const parsed = Number(trimmed);
        if (Number.isFinite(parsed) && parsed >= 0 && parsed <= 200) {
          basketQuestionScores[key] = parsed;
        }
      }
      updateScoringUiSummary();
      onExportOptionsChanged();
    }

    function removeRecentlyUsedFromBasket() {
      const toRemove = Array.from(basketQuestionIds).filter(id => {
        const q = questionsData.find(item => String(item.id) === String(id));
        return q && isQuestionUsedWithinDays(q, 30);
      });
      if (!toRemove.length) return;
      toRemove.forEach(id => {
        basketQuestionIds.delete(id);
        delete basketQuestionScores[String(id)];
      });
      if (basketQuestionIds.size === 0) currentUsageBatchKey = '';
      try {
        localStorage.setItem('qb-basket', JSON.stringify(Array.from(basketQuestionIds)));
      } catch (e) {}
      updateBasketBadges();
      renderBasketModalList();
      if (typeof eagleVirtualList !== 'undefined') {
        eagleVirtualList.setItems(filteredQuestions, currentViewMode, { resetScroll: false, forceRemount: true });
      }
      showToast(`已从试题篮移出 ${toRemove.length} 道近 30 天用过的题目`, 'info');
    }

    function toggleBasketItem(qid) {
      if (basketQuestionIds.has(qid)) {
        basketQuestionIds.delete(qid);
        delete basketQuestionScores[String(qid)];
        if (basketQuestionIds.size === 0) {
          currentUsageBatchKey = '';
        }
      } else {
        basketQuestionIds.add(qid);
      }

      try {
        localStorage.setItem('qb-basket', JSON.stringify(Array.from(basketQuestionIds)));
      } catch (e) {}

      updateBasketBadges();

      const btn = document.getElementById(`btn_basket_${qid}`);
      if (btn) {
        const inBasket = basketQuestionIds.has(qid);
        btn.className = `px-2.5 py-1 rounded font-medium transition-all cursor-pointer ${
          inBasket 
            ? 'bg-emerald-600 text-white shadow-2xs hover:bg-emerald-700' 
            : 'bg-emerald-50 text-emerald-700 hover:bg-emerald-100'
        }`;
        btn.innerText = inBasket ? '✓ 已在试题篮' : '+ 试题篮';
      }
    }

    function updateBasketBadges() {
      const count = basketQuestionIds.size;
      const hBadge = document.getElementById('headerBasketCount');
      if (hBadge) hBadge.innerText = count;

      const mBadge = document.getElementById('basketModalCountBadge');
      if (mBadge) mBadge.innerText = `${count} 题`;
    }

    function openBasketExportModal() {
      const modal = document.getElementById('basketExportModal');
      if (!modal) return;

      syncExportPaperLabels();
      updateScoringUiSummary();
      renderBasketModalList();
      updateBasketBadges();
      modal.classList.remove('hidden');
    }

    function closeBasketExportModal() {
      const modal = document.getElementById('basketExportModal');
      if (modal) modal.classList.add('hidden');
    }

    // ================= B7 组卷预览：真 A4 预览（与导出同一套引擎） =================
    // 旧版试题篮的主按钮叫「组卷预览」，弹窗里是货真价实的 A4 卷面 ——
    // 老师得先看见排好的样子，才敢印。这一版把它补回来：独立页面 + iframe，
    // 排版走 qb-render / exam-layout / exam-export，跟导出共用同一份分组定义。

    // pageCount 是预览排出来的页数。导出 PDF 时把它一起送回后台：后台排出来
    // 对不上就拒发 —— 老师印的必须是他刚在屏幕上看过的那一份卷子。
    const previewState = { ready: false, items: [], pageCount: 0 };

    function setPreviewStatus(text, tone) {
      const badge = document.getElementById('previewStatusBadge');
      const line = document.getElementById('previewStatusLine');
      if (badge) {
        badge.textContent = text;
        badge.className = 'text-[11px] px-2 py-0.5 rounded-full font-mono truncate ' + (tone === 'error'
          ? 'bg-rose-100 text-rose-700'
          : tone === 'ok' ? 'bg-emerald-100 text-emerald-700'
          : tone === 'warn' ? 'bg-amber-100 text-amber-800'
          : 'bg-slate-100 text-slate-600');
      }
      if (line && tone === 'error') line.textContent = text;
    }

    // 预览框懒加载：第一次打开预览时把 src 填上。
    // 预览页自己带一整套排版资源（styles.css / library.css / exam-layout.js …），
    // 首屏用不上，别让它们跟题库数据抢带宽。
    // 预览 HTML 由后端 _page 注入 ?v= 指纹；这里只负责第一次挂上 src。
    // 父页硬刷新后 iframe 会回到空 src，自然拿到新指纹，不会卡在一周缓存的旧排版脚本上。
    function ensurePreviewFrameLoaded() {
      const frame = document.getElementById('eaglePreviewFrame');
      if (!frame) return null;
      if (!frame.getAttribute('src') && frame.dataset.src) {
        previewState.ready = false;
        frame.setAttribute('src', frame.dataset.src);
      }
      return frame;
    }

    function postPreviewPayload() {
      const frame = document.getElementById('eaglePreviewFrame');
      if (!frame || !frame.contentWindow || !previewState.ready) return;
      const title = (document.getElementById('paperMainTitle')?.value || '练习').trim() || '练习';
      frame.contentWindow.postMessage({
        type: 'qbc:eagle-print-preview',
        items: previewState.items,
        options: collectExportPrintOptions(),
        title
      }, '*');
    }

    async function openBasketPreview() {
      if (basketQuestionIds.size === 0) {
        showToast('试题篮为空，请先选题再预览！', 'error');
        return;
      }
      const modal = document.getElementById('basketPreviewModal');
      if (!modal) return;
      modal.classList.remove('hidden');
      // 先把预览页拉起来，跟读取题目原文并行跑，别等题取回来才开始排版。
      ensurePreviewFrameLoaded();
      previewState.pageCount = 0;
      setPreviewStatus('正在读取题目原文…', '');
      try {
        const items = await loadExportItems(Array.from(basketQuestionIds));
        previewState.items = items;
        setPreviewStatus(`正在排版 ${items.length} 道题…`, '');
        postPreviewPayload();
      } catch (error) {
        const message = error && error.message ? error.message : '读取题目失败';
        setPreviewStatus(message, 'error');
        showToast(message, 'error');
      }
    }

    function closeBasketPreviewModal() {
      const modal = document.getElementById('basketPreviewModal');
      if (modal) modal.classList.add('hidden');
    }

    function refreshBasketPreview() {
      setPreviewStatus('正在重新排版…', '');
      postPreviewPayload();
    }

    // 排版设置改了，预览跟着改 —— 预览和设置栏得同时看得到才对得上。
    function onExportOptionsChanged() {
      // 选了「自定义…」才把毫米输入框放出来。
      const select = document.getElementById('exportAnswerSpace');
      const custom = document.getElementById('exportAnswerSpaceCustom');
      if (select && custom) custom.classList.toggle('hidden', select.value !== 'custom');
      syncExportPaperLabels();
      updateScoringUiSummary();
      const modal = document.getElementById('basketPreviewModal');
      // 预览没开着的时候改设置，屏幕上那份卷已经作废了，页数也跟着作废。
      // 不作废的话，导出会拿旧页数去跟后台对不上，白白把老师挡在门外。
      if (!modal || modal.classList.contains('hidden')) { previewState.pageCount = 0; return; }
      setPreviewStatus('正在按新设置排版…', '');
      postPreviewPayload();
    }

    window.addEventListener('message', (event) => {
      const data = event.data;
      if (!data || typeof data !== 'object') return;
      const frame = document.getElementById('eaglePreviewFrame');
      // 只认自己那个预览框的消息，别把别的 iframe 的当成自己的。
      if (frame && event.source && frame.contentWindow && event.source !== frame.contentWindow) return;
      if (data.type === 'qbc:eagle-print-preview-ready') {
        previewState.ready = true;
        // 题还没取回来就别先发一个空篮子过去 —— 预览页会把「试题篮是空的」
        // 当成真的结果报上来，状态栏会闪一下假消息。
        if (previewState.items.length) postPreviewPayload();
        return;
      }
      if (data.type === 'qbc:eagle-print-preview-result') {
        previewState.pageCount = Number(data.page_count) || 0;
        if (data.error) { setPreviewStatus(data.error, 'error'); return; }
        const warnings = Array.isArray(data.warnings) ? data.warnings : [];
        const specLabel = (document.getElementById('exportPaperSpec')?.value === 'a3_2col') ? 'A3 双栏' : 'A4';
        setPreviewStatus(
          warnings.length ? `${specLabel} · ${data.page_count} 页 · ${warnings.length} 处提醒` : `${specLabel} · 共 ${data.page_count} 页`,
          warnings.length ? 'warn' : 'ok'
        );
        return;
      }
      if (data.type === 'qbc:eagle-print-preview-overrides') {
        exportPreviewOverrides.option_overrides = Object.assign({}, data.option_overrides || {});
        exportPreviewOverrides.answer_space_overrides = Object.assign({}, data.answer_space_overrides || {});
        exportPreviewOverrides.figure_overrides = Object.assign({}, data.figure_overrides || {});
        exportPreviewOverrides.question_breaks = Array.isArray(data.question_breaks) ? data.question_breaks.slice() : [];
        return;
      }
    });

    function renderBasketModalList() {
      const container = document.getElementById('basketModalItemList');
      if (!container) return;

      if (basketQuestionIds.size === 0) {
        container.innerHTML = `
          <div class="py-16 text-center text-slate-400">
            <span class="text-2xl block mb-2">🧺</span>
            <p class="text-xs">试题篮目前是空的</p>
            <p class="text-[11px] text-slate-400 mt-1">在题库浏览中点击试题右下角「+ 试题篮」即可加入组卷</p>
          </div>
        `;
        return;
      }

      // 按试题篮顺序展示，确保上下调序和「按选题顺序混排」所见即所得。
      const basketList = Array.from(basketQuestionIds)
        .map(id => questionsData.find(q => String(q.id) === String(id)))
        .filter(Boolean);
      const undecided = basketList.filter(q => !q.questionTypeCode || q.questionTypeCode === 'unknown');
      const recentUsed = basketList.filter(q => isQuestionUsedWithinDays(q, 30));
      const scoringEnabled = Boolean(document.getElementById('exportScoringEnabled')?.checked);
      const typeScores = readTypeScoresFromUi();
      const currentGroupMode = document.getElementById('exportGroupMode')?.value || 'by_type';

      const recentUsedBanner = recentUsed.length > 0 ? `
        <div class="p-2.5 mb-2 rounded-lg border border-sky-200 bg-sky-50/90 text-sky-950 text-[11px] flex flex-wrap items-center justify-between gap-2">
          <div>
            <strong>防撞车提醒：</strong>篮中有 <strong>${recentUsed.length}</strong> 道题近 30 天内已组过卷（鼠标悬停题目「用过」徽标可看上次出卷日期）。
          </div>
          <button type="button" onclick="removeRecentlyUsedFromBasket()" class="px-2.5 py-1 rounded bg-sky-600 hover:bg-sky-700 text-white font-semibold cursor-pointer shrink-0">
            一键移出近期已用题
          </button>
        </div>
      ` : '';

      const alertBanner = undecided.length > 0 ? `
        <div class="p-2.5 mb-2 rounded-lg border border-amber-200 bg-amber-50/90 text-amber-950 text-[11px] space-y-2">
          <div class="leading-relaxed">
            <strong>提醒：</strong>篮中有 <strong>${undecided.length}</strong> 题为「题型未定」。按题型归组时未定题会落入“其他”，且解答题不会自动留白。建议直接补选题型（自动保存回题库），或切换右侧为「按选题顺序混排」。
          </div>
          <div class="flex flex-wrap items-center gap-1.5">
            <select id="basketBulkTypeSelect" class="px-2 py-1 border border-amber-300 rounded bg-white text-[11px] text-slate-800 focus:outline-none">
              <option value="single_choice">单选题</option>
              <option value="multiple_choice">多选题</option>
              <option value="fill_blank">填空题</option>
              <option value="true_false">判断题</option>
              <option value="free_response" selected>解答题</option>
            </select>
            <button type="button" onclick="applyBasketBulkQuestionType()" class="px-2.5 py-1 rounded bg-amber-600 hover:bg-amber-700 text-white font-semibold cursor-pointer">
              未定题批量设为此题型
            </button>
            ${currentGroupMode !== 'basket_order' ? `
              <button type="button" onclick="switchExportGroupMode('basket_order')" class="px-2 py-1 rounded border border-amber-300 bg-white hover:bg-amber-100 text-amber-900 font-medium cursor-pointer">
                改用按选题顺序混排
              </button>
            ` : '<span class="px-2 py-0.5 rounded bg-emerald-100 text-emerald-800 font-medium">已启用：按选题顺序混排</span>'}
          </div>
        </div>
      ` : '';

      const rowsHtml = basketList.map((q, idx) => {
        const qName = getQuestionDisplayName(q);
        const isUnknown = !q.questionTypeCode || q.questionTypeCode === 'unknown';
        const qid = String(q.id);
        const typeKey = q.questionTypeCode || 'other';
        const defaultScore = Object.prototype.hasOwnProperty.call(typeScores, typeKey) ? typeScores[typeKey] : (typeScores.other || 5);
        const hasOverride = Object.prototype.hasOwnProperty.call(basketQuestionScores, qid);
        const overrideVal = hasOverride ? String(basketQuestionScores[qid]) : '';
        return `
        <div class="flex items-center justify-between p-3 rounded-lg border ${isUnknown ? 'border-amber-300 bg-amber-50/30' : 'border-slate-200 bg-white'} hover:border-emerald-300 transition-colors text-xs">
          <div class="flex items-center gap-2.5 min-w-0 flex-1 mr-3">
            <span class="inline-flex items-center justify-center w-5 h-5 rounded bg-slate-100 text-slate-700 font-bold text-[11px] shrink-0 font-mono">${idx + 1}</span>
            <div class="min-w-0 flex-1">
              <div class="flex items-center gap-2 mb-0.5 flex-wrap">
                <span class="font-bold text-slate-900">${escapeHtml(questionIdentity(q))}</span>
                ${qName ? `<span class="px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-800 border border-emerald-200/80 font-bold text-[11px] shrink-0 max-w-[160px] truncate" title="题目名称：${escapeHtml(qName)}">${escapeHtml(qName)}</span>` : ''}
                ${isUnknown
                  ? `<select aria-label="快捷设置题型" onchange="saveBasketQuestionType('${q.id}', this.value)" class="px-1.5 py-0.5 rounded border border-amber-400 bg-white text-amber-900 text-[11px] font-semibold focus:border-emerald-500 outline-none">
                      <option value="unknown" selected>题型未定 · 请选</option>
                      <option value="single_choice">单选题</option>
                      <option value="multiple_choice">多选题</option>
                      <option value="fill_blank">填空题</option>
                      <option value="true_false">判断题</option>
                      <option value="free_response">解答题</option>
                    </select>`
                  : `<span class="text-slate-400 font-medium">· ${escapeHtml(q.questionType)}</span>`
                }
                <span class="text-amber-500 font-bold">${q.difficultyStars > 0 ? '★'.repeat(q.difficultyStars) : ''}</span>
                ${renderUsageBadgeHtml(q)}
              </div>
              <p class="truncate text-slate-600 text-xs font-serif min-w-0" title="${q.isSourceImage ? '原图题：正文是原卷裁片' : escapeHtml((q.rawStem || '').replace(/\n+/g, ' '))}">${inlineStemPreview(q)}</p>
            </div>
          </div>
          <div class="flex items-center gap-1 shrink-0">
            ${scoringEnabled ? `<input type="number" min="0" max="200" step="0.5" value="${escapeHtml(overrideVal)}" placeholder="${formatStage4ScoreText(defaultScore)}" aria-label="第 ${idx + 1} 题分值" onchange="setBasketQuestionScore('${q.id}', this.value)" class="w-14 px-1.5 py-0.5 border border-slate-200 rounded bg-white text-[11px] text-right font-mono focus:border-emerald-500 outline-none"><span class="text-[10px] text-slate-400 mr-1">分</span>` : ''}
            ${Array.isArray(q.variantPeers) && q.variantPeers.length > 0 ? `<button onclick="swapBasketVariant('${q.id}')" class="px-1.5 py-0.5 text-[11px] font-semibold text-indigo-700 bg-indigo-50 hover:bg-indigo-100 border border-indigo-200 rounded cursor-pointer mr-1" title="一键替换为同源变式题组的下一道（位置保持不变）">🔄 换变式</button>` : ''}
            <button onclick="moveBasketItem('${q.id}', -1)" class="p-1 text-slate-400 hover:text-slate-700 hover:bg-slate-100 rounded cursor-pointer" title="上移">↑</button>
            <button onclick="moveBasketItem('${q.id}', 1)" class="p-1 text-slate-400 hover:text-slate-700 hover:bg-slate-100 rounded cursor-pointer" title="下移">↓</button>
            <button onclick="toggleBasketItem('${q.id}'); renderBasketModalList();" class="p-1 text-rose-500 hover:text-rose-700 hover:bg-rose-50 rounded ml-1 cursor-pointer" title="移出">✕</button>
          </div>
        </div>
      `;
      }).join('');

      container.innerHTML = recentUsedBanner + alertBanner + rowsHtml;
      updateScoringUiSummary();
      triggerKaTeX(container);
    }

    function switchExportGroupMode(mode) {
      const sel = document.getElementById('exportGroupMode');
      if (!sel) return;
      sel.value = mode === 'basket_order' ? 'basket_order' : 'by_type';
      onExportOptionsChanged();
      renderBasketModalList();
    }

    async function persistLibraryQuestionType(qid, newType) {
      const q = questionsData.find(item => String(item.id) === String(qid));
      if (!q || !newType || newType === 'unknown') return false;
      const revRes = await fetch(`${API_BASE}/api/library/${encodeURIComponent(qid)}/question`, {
        headers: { 'X-QB-Request': '1', 'Referer': window.location.href },
        cache: 'no-store'
      });
      if (!revRes.ok) {
        const err = await revRes.json().catch(() => ({}));
        throw new Error(err?.error || `获取版本信息失败 (HTTP ${revRes.status})`);
      }
      const revInfo = await revRes.json();
      if (revInfo && revInfo.editable === false) {
        throw new Error(revInfo.reason || '当前题目暂不可修改，请先处理来源题卡');
      }
      const payload = {
        revision: (revInfo && typeof revInfo.revision === 'number') ? revInfo.revision : 1,
        content_hash: (revInfo && revInfo.content_hash) || '',
        body_mode: q.isSourceImage ? 'source_image' : 'text',
        question_type: newType,
        stem: q.isSourceImage ? (q.rawStem || '') : (q.rawStem || ''),
        options: q.isSourceImage ? {} : (q.rawOptions || {}),
        figures: (revInfo && revInfo.figures) || q.figures || []
      };
      const saveRes = await fetch(`${API_BASE}/api/library/${encodeURIComponent(qid)}/question`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-QB-Request': '1', 'Referer': window.location.href },
        body: JSON.stringify(payload)
      });
      if (!saveRes.ok) {
        const err = await saveRes.json().catch(() => ({}));
        throw new Error(err?.error || `题型保存失败 (HTTP ${saveRes.status})`);
      }
      const qData = await saveRes.json();
      const newPub = qData?.publication || null;
      const targetQid = String(newPub?.id || qid);
      if (targetQid !== String(qid)) {
        migrateQuestionIdAfterEdit(q, String(qid), targetQid, newPub);
      }
      q.questionTypeCode = (newPub && newPub.question_type) || newType;
      q.questionType = LIBRARY_TYPE_NAMES[q.questionTypeCode] || '题型未定';
      q.score = (newPub && newPub.score) || ((q.questionTypeCode === 'free_response') ? 12 : 5);
      return true;
    }

    async function saveBasketQuestionType(qid, newType) {
      if (!newType || newType === 'unknown') return;
      try {
        await persistLibraryQuestionType(qid, newType);
        previewState.pageCount = 0;
        previewState.items = [];
        renderBasketModalList();
        applyFilters();
        showToast(`已将题型更新为「${LIBRARY_TYPE_NAMES[newType] || newType}」并保存回题库`, 'success');
      } catch (err) {
        showToast(err?.message || '题型保存失败', 'error');
        renderBasketModalList();
      }
    }

    async function applyBasketBulkQuestionType() {
      const sel = document.getElementById('basketBulkTypeSelect');
      const newType = sel?.value;
      if (!newType || newType === 'unknown') return;
      const targets = Array.from(basketQuestionIds)
        .map(id => questionsData.find(q => String(q.id) === String(id)))
        .filter(q => q && (!q.questionTypeCode || q.questionTypeCode === 'unknown'));
      if (!targets.length) return;
      let updated = 0;
      try {
        for (const q of targets) {
          if (await persistLibraryQuestionType(q.id, newType)) updated += 1;
        }
        previewState.pageCount = 0;
        previewState.items = [];
        renderBasketModalList();
        applyFilters();
        showToast(`已将 ${updated} 道未定题型批量设为「${LIBRARY_TYPE_NAMES[newType] || newType}」`, 'success');
      } catch (err) {
        renderBasketModalList();
        applyFilters();
        showToast(updated > 0 ? `已保存 ${updated} 题，但中断：${err?.message || err}` : (err?.message || '批量设题型失败'), 'error');
      }
    }

    function moveBasketItem(qid, direction) {
      const arr = Array.from(basketQuestionIds);
      const idx = arr.indexOf(qid);
      if (idx === -1) return;
      const targetIdx = idx + direction;
      if (targetIdx < 0 || targetIdx >= arr.length) return;

      const temp = arr[idx];
      arr[idx] = arr[targetIdx];
      arr[targetIdx] = temp;

      basketQuestionIds.clear();
      arr.forEach(id => basketQuestionIds.add(id));

      try {
        localStorage.setItem('qb-basket', JSON.stringify(arr));
      } catch (e) {}

      renderBasketModalList();
    }

    async function swapBasketVariant(qid) {
      const q = questionsData.find(item => String(item.id) === String(qid));
      if (!q || !Array.isArray(q.variantPeers) || !q.variantPeers.length) {
        showToast('这道题暂无已绑定的变式题', 'info');
        return false;
      }
      const arr = Array.from(basketQuestionIds);
      const idx = arr.indexOf(String(qid));
      if (idx === -1) return false;

      const availablePeer = q.variantPeers.find(p => !basketQuestionIds.has(String(p.id))) || q.variantPeers[0];
      const nextId = String(availablePeer.id);
      if (nextId === String(qid)) return false;

      let nextObj = questionsData.find(item => String(item.id) === nextId);
      if (!nextObj) {
        try {
          const res = await fetch(`${API_BASE}/api/library?ids=${encodeURIComponent(nextId)}&slim=1`, {
            headers: { 'X-QB-Request': '1', 'Referer': window.location.href },
            cache: 'no-store'
          });
          if (res.ok) {
            const data = await res.json();
            const raw = (data.items && data.items[0]) || null;
            if (raw) {
              nextObj = convertLibraryListItem(raw, questionsData.length);
              questionsData.push(nextObj);
            }
          }
        } catch (e) {}
      }

      if (basketQuestionIds.has(nextId)) {
        showToast('同组变式题都已在试题篮中了', 'info');
        return false;
      }
      arr[idx] = nextId;
      basketQuestionIds.clear();
      arr.forEach(id => basketQuestionIds.add(id));
      try {
        localStorage.setItem('qb-basket', JSON.stringify(arr));
      } catch (e) {}

      updateBasketBadges();
      renderBasketModalList();
      if (typeof onExportOptionsChanged === 'function') onExportOptionsChanged();
      refreshSingleQuestionCard(String(qid));
      refreshSingleQuestionCard(nextId);
      showToast(`已将第 ${idx + 1} 题替换为变式 ${availablePeer.short_id || nextId.slice(0, 8)}`, 'success');
      return true;
    }

    async function batchBindVariantGroup() {
      const ids = Array.from(selectedQuestionIds);
      if (ids.length < 2) {
        showToast('请至少勾选 2 道同源题目再互绑为变式题组', 'info');
        return;
      }
      try {
        const res = await fetch(`${API_BASE}/api/library/variants/bind`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-QB-Request': '1', 'Referer': window.location.href },
          body: JSON.stringify({ publication_ids: ids })
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || '绑定变式题组失败');
        const groupIds = Array.isArray(data.publication_ids) ? data.publication_ids : ids;
        await refreshQuestionsInLibraryByIds(groupIds);
        clearBatchSelection();
        showToast(`已将 ${groupIds.length} 道题互绑为同源变式题组`, 'success');
      } catch (e) {
        showToast(e?.message || '绑定变式题组失败', 'error');
      }
    }

    async function refreshQuestionsInLibraryByIds(ids) {
      const unique = Array.from(new Set((ids || []).map(String).filter(Boolean)));
      if (!unique.length) return;
      try {
        const res = await fetch(`${API_BASE}/api/library?ids=${encodeURIComponent(unique.join(','))}&slim=1`, {
          headers: { 'X-QB-Request': '1', 'Referer': window.location.href },
          cache: 'no-store'
        });
        if (!res.ok) return;
        const data = await res.json();
        (data.items || []).forEach(raw => {
          const existing = questionsData.find(x => String(x.id) === String(raw.id));
          if (existing) {
            const conv = convertLibraryListItem(raw, 0);
            Object.assign(existing, {
              evidenceSources: conv.evidenceSources,
              variantGroupId: conv.variantGroupId,
              variantPeers: conv.variantPeers,
              tags: conv.tags && conv.tags.length ? conv.tags : existing.tags,
              rawAnswer: conv.rawAnswer,
              rawAnalysis: conv.rawAnalysis,
              hasAnswer: conv.hasAnswer,
              hasAnalysis: conv.hasAnalysis
            });
            eagleVirtualList.invalidateQuestion(existing.id);
          }
        });
        applyFilters();
      } catch (e) {}
    }

    function clearAllBasket() {
      if (basketQuestionIds.size === 0) return;
      if (!confirm('确定要清空试题篮中的全部试题吗？')) return;

      basketQuestionIds.clear();
      basketQuestionScores = {};
      currentUsageBatchKey = '';
      try {
        localStorage.setItem('qb-basket', JSON.stringify([]));
      } catch (e) {}

      updateBasketBadges();
      renderBasketModalList();

      document.querySelectorAll('[id^="btn_basket_"]').forEach(btn => {
        btn.className = 'px-2.5 py-1 rounded font-medium transition-all bg-emerald-50 text-emerald-700 hover:bg-emerald-100 cursor-pointer';
        btn.innerText = '+ 试题篮';
      });

      showToast('试题篮已清空', 'info');
    }

    // ================= B4 组卷导出：真链（后端 docx / pdf 排版引擎） =================
    // 以前这里是自己拼一个 HTML 丢进 window.print()：公式没排版、配图没有、
    // 没有 A4 分页、也导不出 Word。老子现在直接用题库正式排版引擎
    // （exam-export.js + 后端 library_export / library_pdf），排版口径和正式题库一致。

    // 预览里逐题调整的结果。权威持有者是这里 —— 预览页改完回传，
    // 导出时直接吃这份设置，「预览看到的」和「导出的」才是同一份。
    const exportPreviewOverrides = {
      option_overrides: {},
      answer_space_overrides: {},
      figure_overrides: {},
      question_breaks: []
    };

    function collectExportPrintOptions() {
      const documentMode = document.getElementById('exportDocument')?.value || 'questions';
      const answerLayout = document.getElementById('exportAnswerLayout')?.value || 'inline';
      const fontSize = parseInt(document.getElementById('exportFontSize')?.value || '12', 10);
      // 留白只有两种形态：「auto」按题型自动，其余是毫米数。
      const spaceRaw = document.getElementById('exportAnswerSpace')?.value || 'auto';
      let answerSpace = 'auto';
      if (spaceRaw === 'custom') {
        const custom = parseInt(document.getElementById('exportAnswerSpaceCustom')?.value || '', 10);
        answerSpace = Number.isFinite(custom) ? Math.max(0, Math.min(200, custom)) : 30;
      } else if (spaceRaw !== 'auto') {
        const millimetres = parseInt(spaceRaw, 10);
        answerSpace = Number.isFinite(millimetres) ? Math.max(0, Math.min(200, millimetres)) : 'auto';
      }
      const pagination = document.getElementById('exportPagination')?.value || 'compact';
      const optionLayout = document.getElementById('exportOptionLayout')?.value || 'auto';
      const figureAlignRaw = document.getElementById('exportFigureAlign')?.value || 'right';
      const figureAlign = ['left', 'center', 'right'].includes(figureAlignRaw) ? figureAlignRaw : 'right';
      const groupModeRaw = document.getElementById('exportGroupMode')?.value || 'by_type';
      const groupMode = groupModeRaw === 'basket_order' ? 'basket_order' : 'by_type';
      const mode = ['questions', 'answers', 'combined'].includes(documentMode) ? documentMode : 'questions';
      const paperSpec = document.getElementById('exportPaperSpec')?.value === 'a3_2col' ? 'a3_2col' : 'a4';
      const sealLine = Boolean(document.getElementById('exportSealLine')?.checked);
      const scoringEnabled = Boolean(document.getElementById('exportScoringEnabled')?.checked);
      const durationRaw = parseInt(document.getElementById('exportDurationMinutes')?.value || '0', 10);
      const durationMinutes = Number.isFinite(durationRaw) ? Math.max(0, Math.min(600, durationRaw)) : 0;
      const filteredQuestionScores = {};
      Object.keys(basketQuestionScores).forEach(qid => {
        if (basketQuestionIds.has(qid) || basketQuestionIds.has(String(qid))) {
          filteredQuestionScores[qid] = basketQuestionScores[qid];
        }
      });
      return {
        answers: mode !== 'questions',
        origin: Boolean(document.getElementById('exportOrigin')?.checked),
        ai_answers: Boolean(document.getElementById('exportAiAnswers')?.checked),
        answer_layout: answerLayout === 'appendix' ? 'appendix' : 'inline',
        document: mode,
        font_size: [12, 14, 16].includes(fontSize) ? fontSize : 12,
        answer_space: answerSpace,
        student_info: document.getElementById('exportStudentInfo')?.checked !== false,
        pagination: pagination === 'keep' ? 'keep' : 'compact',
        option_layout: ['auto', 'four', 'two', 'vertical'].includes(optionLayout) ? optionLayout : 'auto',
        figure_align: figureAlign,
        group_mode: groupMode,
        paper_spec: paperSpec,
        seal_line: sealLine,
        scoring_enabled: scoringEnabled,
        exam_duration_minutes: durationMinutes,
        type_scores: readTypeScoresFromUi(),
        question_scores: filteredQuestionScores,
        record_usage: Boolean(document.getElementById('exportRecordUsage')?.checked),
        usage_batch_key: ensureUsageBatchKey(),
        option_overrides: Object.assign({}, exportPreviewOverrides.option_overrides),
        answer_space_overrides: Object.assign({}, exportPreviewOverrides.answer_space_overrides),
        figure_overrides: Object.assign({}, exportPreviewOverrides.figure_overrides),
        question_breaks: exportPreviewOverrides.question_breaks.slice()
      };
    }

    function setExportStatus(text, tone = '') {
      const el = document.getElementById('exportStatusLine');
      if (el) {
        el.innerText = text;
        el.className = 'text-[11px] leading-relaxed ' + (tone === 'error'
          ? 'text-rose-600'
          : tone === 'ok' ? 'text-emerald-700' : 'text-slate-500');
      }
      const previewStatus = document.getElementById('previewStatusLine');
      if (previewStatus && tone) {
        previewStatus.innerText = text;
        previewStatus.className = 'text-[11px] leading-relaxed truncate ' + (tone === 'error'
          ? 'text-rose-600 font-medium'
          : tone === 'ok' ? 'text-emerald-700 font-medium' : 'text-slate-500');
      }
    }

    function setExportBusy(busy) {
      ['exportPdfBtn', 'exportWordBtn', 'exportSplitBtn', 'previewExportWordBtn', 'previewExportPdfBtn'].forEach(id => {
        const btn = document.getElementById(id);
        if (btn) btn.disabled = Boolean(busy);
      });
    }

    function convertQuestionDataToExportItem(q, idx) {
      return {
        id: String(q.id),
        number: q.questionNumber || (idx + 1),
        question_type: q.questionTypeCode || 'single_choice',
        score: q.score || (q.difficultyStars >= 4 ? 12 : 5),
        source_filename: q.source || '',
        origin: q.source || '',
        content: {
          stem: q.rawStem || (typeof q.content === 'string' ? q.content.replace(/<[^>]+>/g, '') : ''),
          options: q.rawOptions || {},
          answer: q.rawAnswer || (q.aiAnswer ? q.aiAnswer.answer : '') || '',
          analysis: q.rawAnalysis || (q.aiAnswer ? q.aiAnswer.analysis : '') || '',
          figures: q.figures || q.rawFigures || [],
          section: q.section || ''
        },
        ai_answer: q.aiAnswer || null
      };
    }

    // 取题目的完整原文（题面 / 选项 / 答案 / 解析 / 配图）。
    // 列表接口给的是渲染好的 HTML，导出要的是 LaTeX 原文，所以这里重新取一次。
    // 如果是未终审入库题目，后端 batch 会报 missing，在此处自动从本地 questionsData 兜底组装。
    async function loadExportItems(ids) {
      let items = [];
      let missing = [];
      try {
        const response = await fetch(`${API_BASE}/api/library/batch`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-QB-Request': '1' },
          body: JSON.stringify({ ids })
        });
        if (response.ok) {
          const body = await response.json();
          items = Array.isArray(body?.items) ? body.items : [];
          missing = Array.isArray(body?.missing) ? body.missing : [];
        } else {
          // 如果后端返回非 200（如 400 未发布试题），转为本地兜底处理
          missing = ids.map(id => ({ id, message: '未在正式题库中' }));
        }
      } catch (e) {
        missing = ids.map(id => ({ id, message: '网络请求异常' }));
      }

      if (missing.length > 0) {
        const stillMissing = [];
        for (const entry of missing) {
          const mId = typeof entry === 'string' ? entry : entry.id;
          const localQ = questionsData.find(q => String(q.id) === String(mId));
          if (localQ) {
            items.push(convertQuestionDataToExportItem(localQ, items.length));
          } else {
            stillMissing.push(entry);
          }
        }
        if (stillMissing.length > 0) {
          const reasons = stillMissing.map(entry => entry.message || '这道题当前不能使用');
          throw new Error(`有 ${stillMissing.length} 道题不能导出：${reasons.slice(0, 3).join('；')}`);
        }
      }

      if (!items.length) {
        throw new Error('题篮里的题都没能读出来，请重新选题');
      }

      // 保持题目导出顺序与传入的 ids 顺序一致
      const idOrderMap = new Map(ids.map((id, index) => [String(id), index]));
      items.sort((a, b) => (idOrderMap.get(String(a.id)) ?? 0) - (idOrderMap.get(String(b.id)) ?? 0));

      return items;
    }

    async function runBasketExport(format) {
      if (basketQuestionIds.size === 0) {
        showToast('试题篮为空，请先选题再组卷导出！', 'error');
        return;
      }
      if (!window.ExamExport || typeof window.ExamExport.download !== 'function') {
        setExportStatus('导出组件没载入（exam-export.js），请刷新页面后重试。', 'error');
        showToast('导出组件未载入，请刷新页面后重试', 'error');
        return;
      }
      const title = (document.getElementById('paperMainTitle')?.value || '练习').trim() || '练习';
      const ids = Array.from(basketQuestionIds);
      setExportBusy(true);
      setExportStatus('正在读取题目原文并排版，请稍等…');
      try {
        const items = await loadExportItems(ids);
        setExportStatus(`正在排版 ${items.length} 道题…`);
        // 看过预览才把页数带过去：后台排出来不是同一份卷，就拒发并让老师重新预览。
        // 篮里换了题、或者预览早就作废了，这种不带，免得白挡老师一次。
        const previewIds = previewState.items.map((item) => String(item.id));
        const currentIds = items.map((item) => String(item.id));
        const previewMatches = previewIds.length === currentIds.length
          && previewIds.every((id) => currentIds.includes(id));
        const printOpts = collectExportPrintOptions();
        const result = await window.ExamExport.download(items, {
          title,
          print_options: printOpts,
          solutions: {},
          format,
          ...(format === "pdf" && previewState.pageCount > 0 && previewMatches
            ? { preview_page_count: previewState.pageCount }
            : {})
        });
        if (printOpts.record_usage) {
          void refreshUsageSummariesFromServer();
        }
        const count = result.question_count || items.length;
        const suffix = result.warning ? `（${result.warning}）` : '';
        if (result.saved) {
          setExportStatus(`已导出 ${count} 道题${suffix}，文件在 ${result.path}`, 'ok');
        } else {
          setExportStatus(`已导出 ${count} 道题${suffix}：${result.filename}`, 'ok');
        }
        showToast(`${format === 'pdf' ? 'PDF' : format === 'split' ? '题目卷+答案卷' : 'Word'} 导出完成`, 'success');
      } catch (error) {
        const message = error && error.message ? error.message : '导出失败，请重试';
        setExportStatus(message, 'error');
        showToast(message, 'error');
      } finally {
        setExportBusy(false);
      }
    }


    function openNativeLibraryBasket() {
      // 旧「正式题库」页已下线，题库工作台就是本页面；
      // 试题篮由本页的 basketExportModal 承载，不再跳去别处。
      showToast('试题篮就在本页面，点顶部「试题篮」即可查看与导出', 'info');
    }

    // ================= 统一编辑同步与 ID 迁移（由 LibraryUnifiedEditor 保存后触发） =================
    function replaceSetQuestionId(targetSet, oldId, newId) {
      if (!targetSet || !targetSet.has(oldId)) return;
      targetSet.delete(oldId);
      targetSet.add(newId);
    }

    function migrateQuestionIdAfterEdit(q, oldId, newId, newPub) {
      if (!q || !oldId || !newId || oldId === newId) return;
      q.id = newId;
      q.publicationId = newId;
      if (newPub && typeof newPub.version === 'number') q.version = newPub.version;
      replaceSetQuestionId(basketQuestionIds, oldId, newId);
      replaceSetQuestionId(favoritesSet, oldId, newId);
      replaceSetQuestionId(selectedQuestionIds, oldId, newId);
      replaceSetQuestionId(expandedAnalysisQuestionIds, oldId, newId);
      if (currentActiveQuestionId === oldId) currentActiveQuestionId = newId;
      eagleVirtualList.invalidateQuestion(oldId);
      const oldCard = document.getElementById(`qcard_${oldId}`);
      if (oldCard) oldCard.id = `qcard_${newId}`;
    }

    function buildEagleCardContentHtml(q, rawStem, rawOptions, rawFigures, rawQuestionImages) {
      const qNum = q?.questionNumber || q?.number || 1;
      const optionFiguresMap = {};
      const stemFigures = [];
      (Array.isArray(rawFigures) ? rawFigures : []).forEach(f => {
        const slot = (f.slot || '').trim().toUpperCase();
        if (['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'].includes(slot)) optionFiguresMap[slot] = f;
        else stemFigures.push(f);
      });
      let formattedStem = formatEagleStemBlocksHtml(String(rawStem || ''));
      if (q?.isSourceImage && Array.isArray(rawQuestionImages) && rawQuestionImages.length > 0) {
        formattedStem += rawQuestionImages.map((img, idx) => {
          const imgUrl = (img.url && img.url.startsWith('/') && API_BASE) ? (API_BASE + img.url) : (img.url || '');
          if (!imgUrl) return '';
          const pageHint = Number.isInteger(img.page_idx) ? ` · 原卷第 ${img.page_idx + 1} 页` : '';
          return `<div class="my-2 eagle-q-figure"><img src="${escapeHtml(imgUrl)}" alt="原图题第 ${idx + 1} 段${escapeHtml(pageHint)}" loading="lazy" class="max-w-full inline-block rounded-lg border border-slate-200 bg-white p-1.5 shadow-2xs" /></div>`;
        }).join('');
      } else if (stemFigures.length > 0) {
        formattedStem = renderEagleStemWithFiguresHtml(String(rawStem || ''), stemFigures, qNum, {
          docId: q.documentId || '', number: q.number == null ? qNum : q.number,
          multi: figureMultiOf(q.documentId || '', q.number == null ? qNum : q.number),
        });
      }
      const optHtml = renderAdaptiveOptionsHtml(rawOptions || {}, optionFiguresMap, qNum);
      return `<div data-eagle-saved-field="stem">${formattedStem}</div>${optHtml}`;
    }

    function savedEagleFieldsLabel(fields) {
      const labels = {
        stem: '题干', question_type: '题型', body_mode: '题面形式', regions: '原卷范围',
        figures: '配图', answer: '答案', analysis: '解析', solution_figures: '解析配图'
      };
      return Object.keys(fields).map(key => labels[key] || `选项 ${key}`).join('、');
    }

    function paintEagleSavedFields(container, fields) {
      const marks = [];
      const formulas = value => (window.QBRender?.typesetSegments?.(String(value || '')) || [])
        .filter(part => part.type === 'math' && !part.auto).map(part => part.latex);
      const normalize = value => String(value || '').replace(/\s/g, '');
      for (const [key, change] of Object.entries(fields)) {
        const target = ['answer', 'analysis', 'solution_figures'].includes(key)
          ? container.querySelector('[data-eagle-saved-solution], [id^="analysis_box_"]')
          : container.querySelector(`[data-eagle-saved-field="${key}"], [data-qb-field="${key}"]`);
        if (!target) continue;
        const oldFormulas = formulas(change.before);
        const newFormulas = formulas(change.after).filter(latex => !oldFormulas.includes(latex));
        const formulaNodes = newFormulas.length === 1
          ? Array.from(target.querySelectorAll('.katex')).filter(el =>
            normalize(el.querySelector('annotation[encoding="application/x-tex"]')?.textContent) === normalize(newFormulas[0]))
          : [];
        const mark = formulaNodes.length === 1 ? formulaNodes[0] : target;
        mark.classList.add('eagle-recent-edit');
        marks.push(mark);
      }
      if (!marks.length) container.classList.add('eagle-recent-edit');
      return marks[0] || container;
    }

    function renderUnifiedSaveList() {
      const list = document.getElementById('questionListContainer');
      const scrollTop = list?.scrollTop ?? 0;
      renderQuestions();
      if (list) {
        list.scrollTop = scrollTop;
        eagleVirtualList.syncWindow(false);
      }
    }

    function openSavedEaglePreview(q, fields) {
      const modal = document.createElement('dialog');
      modal.className = 'eagle-saved-preview';
      const heading = document.createElement('h2');
      heading.id = 'eagleSavedPreviewTitle';
      heading.textContent = `${questionIdentity(q)} · ${q.questionType}`;
      modal.setAttribute('aria-labelledby', heading.id);
      const close = document.createElement('button');
      close.type = 'button';
      close.className = 'px-3 py-1.5 rounded border border-slate-300 text-sm';
      close.textContent = '关闭';
      close.addEventListener('click', () => modal.close());
      const toolbar = document.createElement('header');
      toolbar.append(heading, close);
      const content = document.createElement('div');
      content.className = 'eagle-q-stem';
      content.innerHTML = sanitizeMathHtml(q.content);
      modal.append(toolbar, content);
      if (['answer', 'analysis', 'solution_figures'].some(key => Object.hasOwn(fields, key))) {
        const solution = document.createElement('div');
        solution.dataset.eagleSavedSolution = '';
        solution.className = 'mt-4 pt-3 border-t border-slate-200';
        solution.innerHTML = renderAnalysisContentHtml(q);
        modal.append(solution);
      }
      modal.addEventListener('close', () => modal.remove(), { once: true });
      document.body.append(modal);
      modal.showModal();
      triggerKaTeX(modal);
      paintEagleSavedFields(modal, fields);
    }

    function revealSavedEagleQuestion(qid, fields) {
      const q = questionsData.find(item => String(item.id) === String(qid))
        || serverSearchItems.find(item => String(item.id) === String(qid));
      if (!q) return false;
      const label = savedEagleFieldsLabel(fields);
      const message = `${questionIdentity(q)} · ${label ? '已更新' + label : '已保存'}`;
      const index = filteredQuestions.findIndex(item => String(item.id) === String(qid));
      const quickLook = document.getElementById('quickLookModal');
      const quickLookOpen = quickLook && !quickLook.classList.contains('hidden');
      if (index === -1) {
        if (quickLookOpen) closeQuickLookModal();
        showToast(`${message}（${q.questionType}）`, 'success', {
          label: '查看此题',
          run: () => openSavedEaglePreview(q, fields)
        });
        return true;
      }

      if (recentEagleSave) recentEagleSave.clear();
      const list = document.getElementById('questionListContainer');
      const clear = () => {
        list?.querySelectorAll('.eagle-recent-edit').forEach(el => el.classList.remove('eagle-recent-edit'));
        document.getElementById('quickLookModal')?.querySelectorAll('.eagle-recent-edit')
          .forEach(el => el.classList.remove('eagle-recent-edit'));
        recentEagleSave = null;
      };
      recentEagleSave = { qid: String(qid), fields, clear };
      clearTimeout(recentEagleSaveTimer);
      recentEagleSaveTimer = setTimeout(clear, 6500);

      if (['answer', 'analysis', 'solution_figures'].some(key => Object.hasOwn(fields, key))) {
        expandedAnalysisQuestionIds.add(q.id);
        eagleVirtualList.refreshSingleQuestion(q.id);
      }
      eagleVirtualList.scrollToQuestionId(qid);
      const card = document.getElementById(`qcard_${qid}`);
      if (card) {
        focusQuestion(q.id);
        const mark = paintEagleSavedFields(card, fields);
        if (list && mark.getBoundingClientRect().bottom > list.getBoundingClientRect().bottom) {
          alignQuestionCard(mark);
        }
      }

      if (quickLookOpen) {
        quickLookQuestionIndex = index;
        renderQuickLookModal();
        paintEagleSavedFields(quickLook, fields);
      } else if (!card || currentViewMode !== 'card') {
        openSavedEaglePreview(q, fields);
      } else {
        card.tabIndex = -1;
        card.focus({ preventScroll: true });
      }
      showToast(message, 'success');
      return true;
    }

    function applyUnifiedSaveToEagle(item, solution, meta = {}) {
      const oldId = String(meta.previousId || item?.id || '');
      const newPub = meta.publication || null;
      const targetQid = String(newPub?.id || item?.id || oldId);
      const matches = (card) => [oldId, targetQid].includes(String(card.id));
      const q = questionsData.find(matches) || serverSearchItems.find(matches);
      if (!q) return;

      if (targetQid && oldId && targetQid !== oldId) {
        migrateQuestionIdAfterEdit(q, oldId, targetQid, newPub);
      }

      if (meta.questionChanged) {
        const pubContent = newPub?.content || item?.content || {};
        const nextType = newPub?.question_type || item?.question_type || q.questionTypeCode || 'free_response';
        const nextStem = pubContent.stem ?? q.rawStem ?? '';
        const nextOpts = (pubContent.options && typeof pubContent.options === 'object') ? pubContent.options : (q.rawOptions || {});
        const nextFigs = Array.isArray(pubContent.figures) ? pubContent.figures : (q.figures || q.rawFigures || []);
        const nextQImgs = Array.isArray(pubContent.question_images) ? pubContent.question_images : (q.questionImages || []);
        const nextSourceImg = pubContent.body_mode === 'source_image' || (nextQImgs.length > 0 && !String(nextStem).trim());

        q.isSourceImage = nextSourceImg;
        q.questionImages = nextQImgs;
        q.rawStem = nextStem;
        q.rawOptions = nextOpts;
        q.rawFigures = nextFigs;
        q.figures = nextFigs;
        q.questionTypeCode = nextType;
        q.questionType = LIBRARY_TYPE_NAMES[nextType] || '题型未定';
        if (newPub?.score != null || item?.score != null) {
          q.score = Number(newPub?.score ?? item?.score);
        }
        q.content = buildEagleCardContentHtml(q, nextStem, nextOpts, nextFigs, nextQImgs);
        q.solutionNeedsReview = Boolean(newPub?.solution_needs_review ?? item?.solution_needs_review);
        if (q.solutionNeedsReview && targetQid !== oldId) q.savedSolution = null;
      }
      serverSearchItems = serverSearchItems.map(card => matches(card) ? q : card);

      if (solution) {
        q.savedSolution = solution;
        const solHasFigs = Boolean(Array.isArray(solution.figures) && solution.figures.length);
        q.hasAnswer = Boolean(solution.answer || solution.analysis || solHasFigs || q.rawAnswer);
        q.hasAnalysis = Boolean(solution.analysis || solHasFigs || q.rawAnalysis);
        q.solutionNeedsReview = false;
      }

      if (!eagleVirtualList.refreshSingleQuestion(targetQid)) {
        const cardEl = document.getElementById(`qcard_${targetQid}`);
        if (cardEl) {
          cardEl.outerHTML = currentViewMode === 'card'
            ? renderSingleQuestionCardHtml(q)
            : renderCompactQuestionRowHtml(q);
          const newCard = document.getElementById(`qcard_${targetQid}`);
          if (newCard) triggerKaTeX(newCard);
        }
      }
      renderUnifiedSaveList();
      if (currentActiveQuestionId === targetQid && typeof renderRightInspector === 'function') {
        renderRightInspector();
      }
      if (typeof renderQuickLookModal === 'function' && window.quickLookQuestionId
        && String(window.quickLookQuestionId) === targetQid) {
        renderQuickLookModal();
      }
      if (!solution && !meta.solutionPending && typeof refreshQuestionSolution === 'function') {
        refreshQuestionSolution(q).then(() => {
          if (String(q.id) !== targetQid) return;
          renderUnifiedSaveList();
          if (currentActiveQuestionId === targetQid && typeof renderRightInspector === 'function') {
            renderRightInspector();
          }
        }).catch(() => {});
      }
    }

    function openEditQuestionModal(qid) {
      openSolutionEditorForId(qid, { focusField: 'stem' });
    }

    function closeEditQuestionModal() {
      if (typeof window.closeSolutionEditor === 'function') window.closeSolutionEditor();
    }

    // ================= 快捷键与弹窗通用逻辑 =================
    
    // 窄窗（<1100px）默认把右栏收成窄条，否则中栏被挤成一条缝；
    // 窄窗下第一次点按钮 = 强制展开，第二次点 = 收回。
    const INSPECTOR_COLLAPSE_BREAKPOINT = 1100;
    // 默认窄栏，和现在拖出来的样子一致：左 180、右 240。拖过以后以本机保存的宽度为准。
    const INSPECTOR_WIDTH_STORAGE_KEY = 'eagle_inspector_width_px';
    const INSPECTOR_WIDTH_DEFAULT = 240;
    const INSPECTOR_WIDTH_MIN = 180;
    const INSPECTOR_WIDTH_MAX = 560;
    const SIDEBAR_WIDTH_STORAGE_KEY = 'eagle_sidebar_width_px';
    const SIDEBAR_WIDTH_DEFAULT = 180;
    const SIDEBAR_WIDTH_MIN = 150;
    const SIDEBAR_WIDTH_MAX = 420;

    function clampInspectorWidth(px) {
      const raw = Number(px);
      const fallback = INSPECTOR_WIDTH_DEFAULT;
      const value = Number.isFinite(raw) ? raw : fallback;
      const maxByViewport = Math.max(
        INSPECTOR_WIDTH_MIN,
        Math.min(INSPECTOR_WIDTH_MAX, Math.floor(window.innerWidth * 0.45))
      );
      return Math.max(INSPECTOR_WIDTH_MIN, Math.min(maxByViewport, Math.round(value)));
    }

    function applyInspectorWidth(px, { persist = true } = {}) {
      const pane = document.getElementById('rightInspectorPane');
      if (!pane) return INSPECTOR_WIDTH_DEFAULT;
      const width = clampInspectorWidth(px);
      pane.style.setProperty('--inspector-width', `${width}px`);
      if (persist) {
        try { localStorage.setItem(INSPECTOR_WIDTH_STORAGE_KEY, String(width)); } catch (_) {}
      }
      return width;
    }

    function readStoredInspectorWidth() {
      try {
        const raw = localStorage.getItem(INSPECTOR_WIDTH_STORAGE_KEY);
        if (raw == null || raw === '') return INSPECTOR_WIDTH_DEFAULT;
        const n = Number(raw);
        return Number.isFinite(n) ? n : INSPECTOR_WIDTH_DEFAULT;
      } catch (_) {
        return INSPECTOR_WIDTH_DEFAULT;
      }
    }

    function initInspectorResize() {
      const pane = document.getElementById('rightInspectorPane');
      const handle = document.getElementById('inspectorResizeHandle');
      if (!pane || !handle || handle.dataset.bound === '1') return;
      handle.dataset.bound = '1';
      applyInspectorWidth(readStoredInspectorWidth(), { persist: false });

      let dragging = false;
      let startX = 0;
      let startWidth = INSPECTOR_WIDTH_DEFAULT;

      const onMove = (ev) => {
        if (!dragging) return;
        const clientX = ev.clientX != null ? ev.clientX : (ev.touches && ev.touches[0]?.clientX);
        if (clientX == null) return;
        // 右边栏：向左拖 = 变宽
        const next = startWidth + (startX - clientX);
        applyInspectorWidth(next, { persist: false });
      };
      const onUp = () => {
        if (!dragging) return;
        dragging = false;
        pane.classList.remove('resizing');
        document.body.style.cursor = '';
        document.body.style.userSelect = '';
        const computed = parseFloat(getComputedStyle(pane).getPropertyValue('--inspector-width')) || INSPECTOR_WIDTH_DEFAULT;
        applyInspectorWidth(computed, { persist: true });
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onUp);
      };

      handle.addEventListener('pointerdown', (ev) => {
        if (pane.classList.contains('collapsed')) return;
        if (window.innerWidth < INSPECTOR_COLLAPSE_BREAKPOINT && !pane.classList.contains('force-open')) return;
        if (ev.button != null && ev.button !== 0) return;
        ev.preventDefault();
        dragging = true;
        startX = ev.clientX;
        startWidth = clampInspectorWidth(
          parseFloat(getComputedStyle(pane).getPropertyValue('--inspector-width')) || pane.getBoundingClientRect().width
        );
        pane.classList.add('resizing');
        document.body.style.cursor = 'col-resize';
        document.body.style.userSelect = 'none';
        try { handle.setPointerCapture(ev.pointerId); } catch (_) {}
        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
        window.addEventListener('pointercancel', onUp);
      });

      handle.addEventListener('keydown', (ev) => {
        if (ev.ctrlKey || ev.altKey || ev.metaKey) return;
        if (ev.key !== 'ArrowLeft' && ev.key !== 'ArrowRight') return;
        ev.preventDefault();
        const current = clampInspectorWidth(
          parseFloat(getComputedStyle(pane).getPropertyValue('--inspector-width')) || INSPECTOR_WIDTH_DEFAULT
        );
        const step = ev.shiftKey ? 32 : 16;
        const delta = ev.key === 'ArrowLeft' ? step : -step;
        applyInspectorWidth(current + delta, { persist: true });
      });
    }

    function clampSidebarWidth(px) {
      const raw = Number(px);
      const value = Number.isFinite(raw) ? raw : SIDEBAR_WIDTH_DEFAULT;
      const maxByViewport = Math.max(
        SIDEBAR_WIDTH_MIN,
        Math.min(SIDEBAR_WIDTH_MAX, Math.floor(window.innerWidth * 0.36))
      );
      return Math.max(SIDEBAR_WIDTH_MIN, Math.min(maxByViewport, Math.round(value)));
    }

    function applySidebarWidth(px, { persist = true } = {}) {
      const side = document.getElementById('leftFolderSidebar');
      if (!side) return SIDEBAR_WIDTH_DEFAULT;
      const width = clampSidebarWidth(px);
      side.style.setProperty('--sidebar-width', `${width}px`);
      if (persist) {
        try { localStorage.setItem(SIDEBAR_WIDTH_STORAGE_KEY, String(width)); } catch (_) {}
      }
      return width;
    }

    function readStoredSidebarWidth() {
      try {
        const raw = localStorage.getItem(SIDEBAR_WIDTH_STORAGE_KEY);
        if (raw == null || raw === '') return SIDEBAR_WIDTH_DEFAULT;
        const n = Number(raw);
        return Number.isFinite(n) ? n : SIDEBAR_WIDTH_DEFAULT;
      } catch (_) {
        return SIDEBAR_WIDTH_DEFAULT;
      }
    }

    function initSidebarResize() {
      const side = document.getElementById('leftFolderSidebar');
      const handle = document.getElementById('sidebarResizeHandle');
      if (!side || !handle || handle.dataset.bound === '1') return;
      handle.dataset.bound = '1';
      applySidebarWidth(readStoredSidebarWidth(), { persist: false });

      let dragging = false;
      let startX = 0;
      let startWidth = SIDEBAR_WIDTH_DEFAULT;

      const onMove = (ev) => {
        if (!dragging) return;
        const clientX = ev.clientX != null ? ev.clientX : (ev.touches && ev.touches[0]?.clientX);
        if (clientX == null) return;
        // 左边栏：向右拖 = 变宽
        applySidebarWidth(startWidth + (clientX - startX), { persist: false });
      };
      const onUp = () => {
        if (!dragging) return;
        dragging = false;
        side.classList.remove('resizing');
        document.body.style.cursor = '';
        document.body.style.userSelect = '';
        const computed = parseFloat(getComputedStyle(side).getPropertyValue('--sidebar-width')) || SIDEBAR_WIDTH_DEFAULT;
        applySidebarWidth(computed, { persist: true });
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onUp);
      };

      handle.addEventListener('pointerdown', (ev) => {
        if (side.classList.contains('collapsed')) return;
        if (ev.button != null && ev.button !== 0) return;
        ev.preventDefault();
        dragging = true;
        startX = ev.clientX;
        startWidth = clampSidebarWidth(
          parseFloat(getComputedStyle(side).getPropertyValue('--sidebar-width')) || side.getBoundingClientRect().width
        );
        side.classList.add('resizing');
        document.body.style.cursor = 'col-resize';
        document.body.style.userSelect = 'none';
        try { handle.setPointerCapture(ev.pointerId); } catch (_) {}
        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
        window.addEventListener('pointercancel', onUp);
      });

      handle.addEventListener('keydown', (ev) => {
        if (ev.ctrlKey || ev.altKey || ev.metaKey) return;
        if (ev.key !== 'ArrowLeft' && ev.key !== 'ArrowRight') return;
        ev.preventDefault();
        const current = clampSidebarWidth(
          parseFloat(getComputedStyle(side).getPropertyValue('--sidebar-width')) || SIDEBAR_WIDTH_DEFAULT
        );
        const step = ev.shiftKey ? 32 : 16;
        const delta = ev.key === 'ArrowRight' ? step : -step;
        applySidebarWidth(current + delta, { persist: true });
      });
    }

    function toggleRightInspector() {
      const pane = document.getElementById('rightInspectorPane');
      if (!pane) return;
      const btn = document.getElementById('btnToggleInspector');
      const narrow = window.innerWidth < INSPECTOR_COLLAPSE_BREAKPOINT;
      if (narrow) {
        if (pane.classList.contains('force-open')) {
          pane.classList.remove('force-open');
          pane.classList.add('collapsed');
        } else {
          pane.classList.remove('collapsed');
          pane.classList.add('force-open');
          // 窄屏下左栏也是浮层，开属性栏前先把左栏抽屉收掉：
          // 390px 下右栏占 102..390px，会把抽屉的「收起」按钮整个盖住。
          if (window.innerWidth < LEFT_SIDEBAR_NARROW_BREAKPOINT) {
            const side = document.getElementById('leftFolderSidebar');
            if (side && !side.classList.contains('collapsed')) toggleLeftSidebar();
          }
        }
      } else {
        pane.classList.remove('force-open');
        pane.classList.toggle('collapsed');
      }
      const open = pane.classList.contains('force-open')
        ? true
        : !pane.classList.contains('collapsed');
      if (btn) {
        btn.textContent = open ? '\u203A' : '\u2039';
        btn.title = open ? '收起' : '展开';
        btn.setAttribute('aria-label', btn.title);
      }
    }

    // 窄屏下属性栏是浮层抽屉，盖住了大半个屏。手机上除了那个小箭头没别的出口，
    // 所以点抽屉外面的正文空白处就把它收回去（点到别的控件上不抢它的点击）。
    document.addEventListener('click', (ev) => {
      const pane = document.getElementById('rightInspectorPane');
      if (!pane || !pane.classList.contains('force-open')) return;
      if (window.innerWidth >= INSPECTOR_COLLAPSE_BREAKPOINT) return;
      const t = ev.target;
      if (!t || !t.closest) return;
      if (pane.contains(t)) return;
      if (!t.closest('main')) return;
      if (t.closest('button,a,input,select,textarea,label,[role="button"],[contenteditable="true"]')) return;
      pane.classList.remove('force-open');
      pane.classList.add('collapsed');
      syncInspectorToggleButton();
    }, true);

    function openShortcutsModal() {
      document.getElementById('shortcutsModal')?.classList.remove('hidden');
    }

    function closeShortcutsModal() {
      document.getElementById('shortcutsModal')?.classList.add('hidden');
    }

    function openEagleHelpModal() {
      document.getElementById('eagleHelpModal')?.classList.remove('hidden');
    }

    function closeEagleHelpModal() {
      document.getElementById('eagleHelpModal')?.classList.add('hidden');
    }

    // ================= 阶段 3：全库查重与同源变式整理中心 =================
    const dedupState = {
      activeTab: 'duplicates',
      data: null,
      loading: false
    };

    function openDedupCenterModal(initialTab = 'duplicates') {
      const modal = document.getElementById('dedupCenterModal');
      if (!modal) return;
      modal.classList.remove('hidden');
      const body = document.getElementById('dedupCenterBody');
      if (body) body.scrollTop = 0;
      switchDedupTab(initialTab || 'duplicates', false);
      loadDedupScanData();
    }

    function closeDedupCenterModal() {
      document.getElementById('dedupCenterModal')?.classList.add('hidden');
    }

    function switchDedupTab(tab, shouldRender = true) {
      dedupState.activeTab = ['duplicates', 'variants', 'groups'].includes(tab) ? tab : 'duplicates';
      const tabs = [
        ['dedupTabDuplicates', 'duplicates'],
        ['dedupTabVariants', 'variants'],
        ['dedupTabGroups', 'groups']
      ];
      tabs.forEach(([id, key]) => {
        const el = document.getElementById(id);
        if (!el) return;
        const active = dedupState.activeTab === key;
        el.className = active
          ? 'px-3 py-1.5 rounded-t-lg border border-b-0 border-emerald-200 bg-emerald-50 text-emerald-800 font-semibold cursor-pointer'
          : 'px-3 py-1.5 rounded-t-lg border border-b-0 border-transparent text-slate-600 hover:bg-slate-50 font-medium cursor-pointer';
      });
      if (shouldRender) renderDedupCenterBody();
    }

    async function loadDedupScanData() {
      const body = document.getElementById('dedupCenterBody');
      dedupState.loading = true;
      if (body) body.innerHTML = '<div class="py-12 text-center text-slate-400">正在本机扫描全部文字题干……</div>';
      try {
        const res = await fetch(`${API_BASE}/api/library/dedup/scan`, { cache: 'no-store' });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || `扫描失败 (HTTP ${res.status})`);
        dedupState.data = data;
        const cD = document.getElementById('dedupCountDuplicates');
        const cV = document.getElementById('dedupCountVariants');
        const cG = document.getElementById('dedupCountGroups');
        if (cD) cD.textContent = String((data.duplicate_groups || []).length);
        if (cV) cV.textContent = String((data.variant_suggestions || []).length);
        if (cG) cG.textContent = String((data.variant_groups || []).length);
        renderDedupCenterBody();
      } catch (e) {
        if (body) {
          body.innerHTML = `<div class="py-10 text-center text-rose-600">${escapeHtml(e?.message || '扫描失败')}</div>`;
        }
      } finally {
        dedupState.loading = false;
      }
    }

    function renderDedupItemSummaryCard(item) {
      const tagsHtml = (item.tags || []).slice(0, 4).map(t => (
        `<span class="px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 text-[10px]">${escapeHtml(t)}</span>`
      )).join('');
      return `
        <div class="p-3 rounded-lg border border-slate-200 bg-white space-y-1.5 min-w-0">
          <div class="flex items-center justify-between gap-2 text-[11px]">
            <span class="font-bold text-slate-900 font-mono truncate">${escapeHtml(item.short_id || '')} · 《${escapeHtml(item.source_filename || '资料')}》${item.number ? ' 第 ' + item.number + ' 题' : ''}</span>
            <span class="px-1.5 py-0.5 rounded shrink-0 ${item.has_answer ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-100 text-slate-500'}">${item.has_answer ? '有解析' : '无解析'}</span>
          </div>
          <div class="font-serif text-slate-800 leading-relaxed text-xs line-clamp-4">${escapeHtml(item.stem || '')}</div>
          ${tagsHtml ? `<div class="flex flex-wrap gap-1 pt-0.5">${tagsHtml}</div>` : ''}
        </div>
      `;
    }

    function renderDedupCenterBody() {
      const body = document.getElementById('dedupCenterBody');
      if (!body || !dedupState.data) return;
      const d = dedupState.data;

      if (dedupState.activeTab === 'duplicates') {
        const groups = d.duplicate_groups || [];
        if (!groups.length) {
          body.innerHTML = '<div class="py-12 text-center text-slate-500">🎉 当前题库文字题干净整洁，没有发现未整理的重复原题。</div>';
          return;
        }
        body.innerHTML = groups.map((grp, gIdx) => {
          const keepId = grp.keep_suggested_id;
          const mergeIds = (grp.items || []).map(it => it.publication_id).filter(id => id !== keepId);
          const firstItem = grp.items[0];
          const secondItem = grp.items[1];
          return `
            <div class="p-4 rounded-xl border border-slate-200 bg-white shadow-2xs space-y-3">
              <div class="flex flex-wrap items-center justify-between gap-2">
                <div class="flex items-center gap-2">
                  <span class="px-2 py-0.5 rounded bg-amber-100 text-amber-900 font-bold text-[11px]">重复组 #${gIdx + 1}（共 ${grp.items.length} 题）</span>
                  <span class="text-slate-500 text-[11px]">推荐保留 <strong>${escapeHtml((grp.items.find(x => x.publication_id === keepId) || firstItem).short_id)}</strong>，其余均完整保留核验证据后移入回收站</span>
                </div>
                <div class="flex items-center gap-2">
                  <button type="button" onclick='mergeDuplicateClusterInEagle("${escapeInlineJsArg(keepId)}", ${JSON.stringify(mergeIds)})' class="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-semibold cursor-pointer">
                    🔗 合并为 1 题（保留全部原卷/手写证据）
                  </button>
                  ${firstItem && secondItem ? `<button type="button" onclick="dismissSimilarityPairInEagle('${escapeInlineJsArg(firstItem.publication_id)}', '${escapeInlineJsArg(secondItem.publication_id)}')" class="px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-100 text-slate-600 cursor-pointer">仍保留独立题</button>` : ''}
                </div>
              </div>
              <div class="grid grid-cols-1 md:grid-cols-2 gap-3">
                ${(grp.items || []).map(it => renderDedupItemSummaryCard(it)).join('')}
              </div>
            </div>
          `;
        }).join('');
        triggerKaTeX(body);
        return;
      }

      if (dedupState.activeTab === 'variants') {
        const pairs = d.variant_suggestions || [];
        if (!pairs.length) {
          body.innerHTML = '<div class="py-12 text-center text-slate-500">当前没有新的疑似变式推荐。你可以在题库多选同源题点下方「互绑变式组」。</div>';
          return;
        }
        body.innerHTML = pairs.map((pair, idx) => `
          <div class="p-4 rounded-xl border border-slate-200 bg-white shadow-2xs space-y-3">
            <div class="flex items-center justify-between gap-2">
              <span class="px-2 py-0.5 rounded bg-indigo-50 text-indigo-800 border border-indigo-200 font-semibold text-[11px]">疑似变式 #${idx + 1} · 骨架相似度 ${Math.round((pair.score || 0) * 100)}%</span>
              <div class="flex items-center gap-2">
                <button type="button" onclick='bindVariantPairInEagle(${JSON.stringify([pair.a.publication_id, pair.b.publication_id])})' class="px-3 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white font-semibold cursor-pointer">🔄 互绑为变式题组</button>
                <button type="button" onclick="dismissSimilarityPairInEagle('${escapeInlineJsArg(pair.a.publication_id)}', '${escapeInlineJsArg(pair.b.publication_id)}')" class="px-2.5 py-1 rounded-lg border border-slate-200 bg-white hover:bg-slate-100 text-slate-600 cursor-pointer">忽略</button>
              </div>
            </div>
            <div class="grid grid-cols-1 md:grid-cols-2 gap-3">
              ${renderDedupItemSummaryCard(pair.a)}
              ${renderDedupItemSummaryCard(pair.b)}
            </div>
          </div>
        `).join('');
        triggerKaTeX(body);
        return;
      }

      const vGroups = d.variant_groups || [];
      if (!vGroups.length) {
        body.innerHTML = '<div class="py-12 text-center text-slate-500">还没有已绑定的变式题组。勾选 2 道以上题目点击底栏「🔄 互绑变式组」或从推荐列表绑定即可。</div>';
        return;
      }
      body.innerHTML = vGroups.map((vg, idx) => `
        <div class="p-4 rounded-xl border border-slate-200 bg-white shadow-2xs space-y-3">
          <div class="flex items-center justify-between">
            <span class="px-2 py-0.5 rounded bg-emerald-50 text-emerald-800 border border-emerald-200 font-bold text-[11px]">变式组 #${idx + 1}（共 ${(vg.items || []).length} 道可互换变式）</span>
            <span class="text-[11px] text-slate-400 font-mono">${escapeHtml(vg.variant_group_id)}</span>
          </div>
          <div class="grid grid-cols-1 md:grid-cols-2 gap-3">
            ${(vg.items || []).map(it => `
              <div class="relative">
                ${renderDedupItemSummaryCard(it)}
                <button type="button" onclick="unbindVariantInEagle('${escapeInlineJsArg(it.publication_id)}')" class="mt-1 text-[11px] text-rose-600 hover:underline cursor-pointer">从此变式组解绑</button>
              </div>
            `).join('')}
          </div>
        </div>
      `).join('');
      triggerKaTeX(body);
    }

    async function mergeDuplicateClusterInEagle(keepId, mergeIds) {
      try {
        const res = await fetch(`${API_BASE}/api/library/dedup/merge`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-QB-Request': '1', 'Referer': window.location.href },
          body: JSON.stringify({ keep_id: keepId, merge_ids: mergeIds })
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || '合并失败');
        const removed = new Set((data.merged_ids || mergeIds || []).map(String));
        for (let i = questionsData.length - 1; i >= 0; i -= 1) {
          if (removed.has(String(questionsData[i].id))) {
            questionsData.splice(i, 1);
          }
        }
        removed.forEach(id => {
          basketQuestionIds.delete(id);
          selectedQuestionIds.delete(id);
          eagleVirtualList.invalidateQuestion(id);
        });
        await refreshQuestionsInLibraryByIds([keepId]);
        updateBasketBadges();
        if (typeof refreshLibraryTrash === 'function') {
          refreshLibraryTrash().then(() => {
            if (typeof renderFolderTree === 'function') renderFolderTree();
          }).catch(() => {});
        }
        showToast(`已合并 ${removed.size} 题，多源核验证据与标签已全部归档`, 'success');
        await loadDedupScanData();
      } catch (e) {
        showToast(e?.message || '合并失败', 'error');
      }
    }

    async function dismissSimilarityPairInEagle(aId, bId) {
      try {
        const res = await fetch(`${API_BASE}/api/library/dedup/dismiss`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-QB-Request': '1', 'Referer': window.location.href },
          body: JSON.stringify({ a_id: aId, b_id: bId })
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || '操作失败');
        showToast('已记为独立题，不再提醒', 'info');
        await loadDedupScanData();
      } catch (e) {
        showToast(e?.message || '操作失败', 'error');
      }
    }

    async function bindVariantPairInEagle(ids) {
      try {
        const res = await fetch(`${API_BASE}/api/library/variants/bind`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-QB-Request': '1', 'Referer': window.location.href },
          body: JSON.stringify({ publication_ids: ids })
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || '绑定失败');
        await refreshQuestionsInLibraryByIds(data.publication_ids || ids);
        showToast('已互绑为同源变式题组', 'success');
        await loadDedupScanData();
      } catch (e) {
        showToast(e?.message || '绑定失败', 'error');
      }
    }

    async function unbindVariantInEagle(pubId) {
      const target = questionsData.find(x => String(x.id) === String(pubId));
      const affectedIds = [
        String(pubId),
        ...((target && Array.isArray(target.variantPeers)) ? target.variantPeers.map(p => String(p.id)) : [])
      ];
      try {
        const res = await fetch(`${API_BASE}/api/library/variants/unbind`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-QB-Request': '1', 'Referer': window.location.href },
          body: JSON.stringify({ publication_id: pubId })
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || '解绑失败');
        await refreshQuestionsInLibraryByIds(affectedIds);
        showToast('已解除该题的变式组绑定', 'info');
        await loadDedupScanData();
      } catch (e) {
        showToast(e?.message || '解绑失败', 'error');
      }
    }

    // 从 OneNote 回跳时，等卷子补载完再把题目对齐一次。用户自己滚动后就不再改位置。
    let pendingLocateQuestionId = '';
    let locateScrollToken = 0;

    function questionFolderNodeId(q) {
      if (!q) return '';
      const overrides = typeof readDocFolderOverrides === 'function' ? readDocFolderOverrides() : {};
      const matchedDoc = papersData.find(p => (p.published || 0) > 0 && isQuestionInDocFolder(q, p.id, overrides));
      if (matchedDoc) {
        const isBook = (matchedDoc.materialType || 'exam') === 'book';
        return (isBook ? 'book:' : 'paper:') + matchedDoc.id;
      }
      const folder = readUserFolders().find(f => Array.isArray(f.questionIds) && f.questionIds.some(x => String(x) === String(q.id)));
      return folder ? ('userfolder:' + folder.id) : '';
    }

    function alignQuestionCard(card) {
      const scroller = document.getElementById('questionListContainer');
      if (!scroller || !card || !scroller.contains(card)) return;
      const delta = card.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
      scroller.scrollTop += delta - 8;
    }

    function settleQuestionCard(qid) {
      const token = ++locateScrollToken;
      const align = () => {
        if (token !== locateScrollToken || pendingLocateQuestionId !== String(qid)) return;
        alignQuestionCard(document.getElementById(`qcard_${qid}`));
      };
      align();
      requestAnimationFrame(align);
      const scroller = document.getElementById('questionListContainer');
      if (scroller) {
        scroller.addEventListener('wheel', () => { locateScrollToken++; }, { once: true, passive: true });
        scroller.querySelectorAll('img').forEach(img => {
          if (img.complete) return;
          img.addEventListener('load', align, { once: true });
          img.addEventListener('error', align, { once: true });
        });
      }
      window.setTimeout(() => {
        align();
        if (token === locateScrollToken && pendingLocateQuestionId === String(qid)) pendingLocateQuestionId = '';
      }, 800);
    }

    function revealLocatedQuestion(qid) {
      const targetId = String(qid);
      if (pendingLocateQuestionId !== targetId) return false;
      eagleVirtualList.scrollToQuestionId(targetId);
      const card = document.getElementById(`qcard_${targetId}`);
      if (!card) return false;
      focusQuestion(targetId);
      settleQuestionCard(targetId);
      document.getElementById('ftree-' + folderTreeState.activeId)?.scrollIntoView({ block: 'nearest' });
      return true;
    }

    /**
     * 根据 URL 参数或回跳 ID 定位题目。
     * 先进入这道题所属的试卷或文件夹，再把题卡顶部对齐到列表上方，而不是停在长列表中间。
     */
    function locateQuestionById(qid) {
      if (!qid) return false;
      const targetId = String(qid);
      const q = questionsData.find(item => String(item.id) === targetId);
      if (!q) {
        if (typeof showToast === 'function') {
          showToast(`未在题库中找到对应题目 (${targetId.slice(0, 8)}…)`, 'error');
        }
        return false;
      }

      pendingLocateQuestionId = targetId;
      const nodeId = questionFolderNodeId(q);
      if (nodeId && folderNodeRegistry.has(nodeId) && folderTreeState.activeId !== nodeId) {
        if (typeof expandFolderAncestors === 'function') expandFolderAncestors(nodeId);
        applyFolderNode(nodeId);
      } else if (!filteredQuestions.some(item => String(item.id) === targetId)) {
        resetAllFilters();
      }
      return revealLocatedQuestion(targetId);
    }

    function focusQuestion(qid) {
      noteQuestionVisit(qid);
      currentActiveQuestionId = qid;
      if (qid) recordRecentQuestion(qid);
      document.querySelectorAll('[id^="qcard_"]').forEach(el => {
        el.className = el.className.replace('border-emerald-500 shadow-sm ring-1 ring-emerald-500/20', 'border-slate-200/80 hover:border-slate-300');
      });
      const card = document.getElementById(`qcard_${qid}`);
      if (card) {
        card.className = card.className.replace('border-slate-200/80 hover:border-slate-300', 'border-emerald-500 shadow-sm ring-1 ring-emerald-500/20');
      }
      renderRightInspector();
    }

    function toggleSelectQuestion(qid, checked) {
      if (checked) selectedQuestionIds.add(qid);
      else selectedQuestionIds.delete(qid);
      updateBatchActionBar();
      renderRightInspector();
    }

    function toggleSelectAll(checked) {
      if (checked) filteredQuestions.forEach(q => selectedQuestionIds.add(q.id));
      else selectedQuestionIds.clear();
      const container = document.getElementById('questionListContainer');
      container.querySelectorAll('input[type="checkbox"]').forEach(cb => cb.checked = checked);
      updateBatchActionBar();
      renderRightInspector();
      if (checked && ((serverSearchActive && filteredQuestions.length < serverSearchTotal)
        || (libraryOnDemandMode && !serverSearchActive && questionsData.length < libraryTotalCount))) {
        void selectAllMatchingFromServer();
      }
    }

    // ================= 试题评分持久化与右侧详情页打分交互 =================
    function getDifficultyOverrides() {
      try {
        return JSON.parse(localStorage.getItem('qb-difficulty-overrides') || '{}');
      } catch (e) {
        return {};
      }
    }

    function saveDifficultyOverride(qid, stars) {
      try {
        const overrides = getDifficultyOverrides();
        if (stars >= 1 && stars <= 5) {
          overrides[qid] = stars;
        } else {
          // 取消评分时移除持久化记录，恢复默认未评分状态
          delete overrides[qid];
        }
        localStorage.setItem('qb-difficulty-overrides', JSON.stringify(overrides));
      } catch (e) {}
    }

    /**
     * 右侧属性栏（详情页）：渲染 Eagle 风格 5 颗可点击评分控件（未评分为 0 星）
     */
    function renderInspectorDifficultyStars(q) {
      const starEl = document.getElementById('metaDifficultyStars');
      if (!starEl || !q) return;
      const raw = parseInt(q.difficultyStars, 10);
      const currentStars = (raw >= 1 && raw <= 5) ? raw : 0;

      const starsHtml = [1, 2, 3, 4, 5].map(starNum => {
        const isActive = starNum <= currentStars;
        const tipText = (starNum === currentStars)
          ? `当前 ${starNum} 星（再次点击取消评分）`
          : `点击评为 ${starNum} 星`;
        return `
          <button
            type="button"
            class="star-clickable cursor-pointer text-base leading-none transition-all duration-150 transform hover:scale-130 active:scale-95 p-0.5 focus:outline-none ${
              isActive ? 'text-amber-500 font-bold' : 'text-slate-300 hover:text-amber-400'
            }"
            data-star="${starNum}"
            onclick="event.stopPropagation(); setQuestionDifficultyFromInspector('${q.id}', ${starNum})"
            onmouseenter="hoverInspectorDifficultyStars(${starNum})"
            onmouseleave="resetInspectorDifficultyStars()"
            title="${tipText}"
            aria-label="评为 ${starNum} 星"
          >★</button>
        `;
      }).join('');

      starEl.innerHTML = starsHtml;
    }

    function hoverInspectorDifficultyStars(hoverStar) {
      const starEl = document.getElementById('metaDifficultyStars');
      if (!starEl) return;
      const buttons = starEl.querySelectorAll('.star-clickable');
      buttons.forEach(btn => {
        const val = parseInt(btn.dataset.star, 10);
        if (val <= hoverStar) {
          btn.classList.add('text-amber-500', 'font-bold');
          btn.classList.remove('text-slate-300');
        } else {
          btn.classList.remove('text-amber-500', 'font-bold');
          btn.classList.add('text-slate-300');
        }
      });
    }

    function resetInspectorDifficultyStars() {
      const curr = questionsData.find(q => q.id === currentActiveQuestionId) || questionsData[0];
      if (curr) {
        renderInspectorDifficultyStars(curr);
      }
    }

    /**
     * 点击评分星星：支持设置 1~5 星；再次点击当前已选的同一颗星可取消评分（回到 0 星）
     */
    function setQuestionDifficultyFromInspector(qid, newStars) {
      const q = questionsData.find(item => item.id === qid);
      if (!q) return;
      const clicked = Math.min(5, Math.max(1, parseInt(newStars, 10) || 0));
      const current = (q.difficultyStars >= 1 && q.difficultyStars <= 5) ? q.difficultyStars : 0;
      const stars = (current === clicked) ? 0 : clicked;
      q.difficultyStars = stars;
      q.difficulty = stars > 0 ? '★'.repeat(stars) : '';

      // 本地持久化保存
      saveDifficultyOverride(q.id, stars);

      // 重新渲染右侧栏星星
      renderInspectorDifficultyStars(q);

      // 原地更新中间列表中试题卡片上的星级图标
      updateQuestionCardDifficultyDisplay(q);

      // 若当前开启了评分筛选或按评分排序，同步刷新列表视图
      if (
        (typeof filterState !== 'undefined') && (
          filterState.sortBy === 'difficulty' ||
          (filterState.difficultyStars && filterState.difficultyStars.length > 0) ||
          filterState.difficultyMinStar
        )
      ) {
        applyFilters();
      }

      if (stars > 0) {
        showToast(`已将${questionIdentity(q)}评为 ${stars}★`, 'success');
      } else {
        showToast(`已取消${questionIdentity(q)}的评分`, 'info');
      }
    }

    /**
     * 原地无缝更新题卡或紧凑行上的评分星星展示（未评分时不显示星星）
     */
    function updateQuestionCardDifficultyDisplay(q) {
      const cardEl = document.getElementById(`qcard_${q.id}`);
      if (!cardEl) return;
      const starsSpan = cardEl.querySelector('.q-difficulty-stars');
      if (starsSpan) {
        const raw = parseInt(q.difficultyStars, 10);
        const stars = (raw >= 1 && raw <= 5) ? raw : 0;
        starsSpan.innerHTML = stars > 0 ? '★'.repeat(stars) : '';
        if (stars > 0) {
          starsSpan.classList.add('scale-125');
          setTimeout(() => starsSpan.classList.remove('scale-125'), 300);
        }
      }
    }

    window.setQuestionDifficultyFromInspector = setQuestionDifficultyFromInspector;
    window.renderInspectorDifficultyStars = renderInspectorDifficultyStars;
    window.getDifficultyOverrides = getDifficultyOverrides;
    window.saveDifficultyOverride = saveDifficultyOverride;

    /**
     * 解析教材试题在左侧目录树中的最末级节点与完整层级路径
     * @param {Object} q 试题对象
     * @param {Object} bookDoc 教材资料对象
     * @returns {{ leafLabel: string, fullPath: string, chapterKey: string, sectionName: string, hasSectionNode: boolean }}
     */
    function resolveQuestionTextbookLeafInfo(q, bookDoc) {
      const bookLabel = parseTextbookTitle(bookDoc.name || bookDoc.filename).label;
      if (typeof isCustomTreeDoc === 'function' && isCustomTreeDoc(bookDoc.id)) {
        return {
          leafLabel: bookLabel,
          fullPath: '教材版本 / ' + bookLabel,
          chapterKey: '',
          sectionName: '',
          hasSectionNode: false
        };
      }
      if (typeof assignTextbookChapters === 'function') assignTextbookChapters();
      const overrides = typeof readDocFolderOverrides === 'function' ? readDocFolderOverrides() : {};
      const ov = overrides[String(bookDoc.id)];
      const secOv = (q && ov && ov.sections) ? ov.sections[String(q.id)] : null;
      if (secOv) {
        const ovCk = secOv.chapterKey !== undefined && secOv.chapterKey !== null ? String(secOv.chapterKey) : 'none';
        const ovSec = String(secOv.sectionName || '').trim();
        const ovGroup = String(secOv.chapterGroupName || '').trim();
        const chapLabel = ovGroup
          || (secOv.chapterNo !== null && secOv.chapterNo !== undefined
            ? ((typeof textbookChapterTitleOf === 'function' && textbookChapterTitleOf(bookDoc, secOv.chapterNo)) || ('第' + secOv.chapterNo + '章'))
            : (ovCk !== 'none' && Number.isFinite(Number(ovCk))
              ? ((typeof textbookChapterTitleOf === 'function' && textbookChapterTitleOf(bookDoc, Number(ovCk))) || ('第' + ovCk + '章'))
              : (secOv.label || '其他小节')));
        if (ovSec) {
          return {
            leafLabel: ovGroup ? `${ovGroup} · ${ovSec}` : ovSec,
            fullPath: `教材版本 / ${bookLabel} / ${chapLabel} / ${ovSec}`,
            chapterKey: ovCk,
            sectionName: ovSec,
            hasSectionNode: true
          };
        }
        return {
          leafLabel: chapLabel,
          fullPath: `教材版本 / ${bookLabel} / ${chapLabel}`,
          chapterKey: ovCk,
          sectionName: '',
          hasSectionNode: false
        };
      }
      const belongsDirectly = q && String(q.documentId || '') === String(bookDoc.id);
      if (!belongsDirectly) {
        return {
          leafLabel: bookLabel,
          fullPath: '教材版本 / ' + bookLabel,
          chapterKey: '',
          sectionName: '',
          hasSectionNode: false
        };
      }
      const ch = typeof chapterOfQuestion === 'function' ? chapterOfQuestion(q) : null;
      const tocSec = typeof sectionOfQuestion === 'function' ? sectionOfQuestion(q) : null;
      const sec = String(tocSec || (q && q.section) || '').trim();
      if (ch === null || ch === undefined) {
        const parts = typeof parseBookSectionParts === 'function' ? parseBookSectionParts(sec) : { isCompound: false };
        if (parts.isCompound && parts.groupName) {
          const sub = parts.subName || '';
          const ck = typeof textbookGroupKey === 'function' ? textbookGroupKey(parts.groupName) : 'none';
          return {
            leafLabel: sub ? `${parts.groupName} · ${sub}` : parts.groupName,
            fullPath: sub
              ? `教材版本 / ${bookLabel} / ${parts.groupName} / ${sub}`
              : `教材版本 / ${bookLabel} / ${parts.groupName}`,
            chapterKey: ck,
            sectionName: sub,
            hasSectionNode: Boolean(sub)
          };
        }
      }
      const ck = (ch === null || ch === undefined) ? 'none' : String(ch);
      const chapLabel = (ch === null || ch === undefined)
        ? '其他小节'
        : ((typeof textbookChapterTitleOf === 'function' && textbookChapterTitleOf(bookDoc, ch)) || ('第' + ch + '章'));
      if (sec) {
        return {
          leafLabel: sec,
          fullPath: `教材版本 / ${bookLabel} / ${chapLabel} / ${sec}`,
          chapterKey: ck,
          sectionName: sec,
          hasSectionNode: true
        };
      }
      if (ch !== null && ch !== undefined) {
        return {
          leafLabel: chapLabel,
          fullPath: `教材版本 / ${bookLabel} / ${chapLabel}`,
          chapterKey: ck,
          sectionName: '',
          hasSectionNode: false
        };
      }
      return {
        leafLabel: bookLabel,
        fullPath: `教材版本 / ${bookLabel}`,
        chapterKey: '',
        sectionName: '',
        hasSectionNode: false
      };
    }

    /**
     * 在左侧文件夹树中展开、显示并将目标文件夹节点滚动到视野垂直中央
     * @param {string} nodeId 树节点 ID
     * @param {{ scrollBehavior?: ScrollBehavior, highlight?: boolean }} [opts] 可选滚动与高亮参数
     * @returns {boolean} 是否成功定位到 DOM 节点
     */
    function revealFolderNodeInLeftTree(nodeId, opts = {}) {
      if (!nodeId) return false;
      const scrollBehavior = opts.scrollBehavior || 'smooth';
      const highlight = opts.highlight !== false;

      const side = document.getElementById('leftFolderSidebar');
      const wasCollapsed = Boolean(side && side.classList && side.classList.contains('collapsed'));
      if (wasCollapsed && typeof toggleLeftSidebar === 'function') {
        toggleLeftSidebar();
      }

      if (typeof expandFolderAncestors === 'function') {
        expandFolderAncestors(nodeId);
      }

      if (folderTreeState.search) {
        if (typeof renderFolderTree === 'function') renderFolderTree();
        if (!document.getElementById('ftree-' + nodeId)) {
          folderTreeState.search = '';
          const searchEl = document.getElementById('treeSearchInput');
          if (searchEl) searchEl.value = '';
          if (typeof renderFolderTree === 'function') renderFolderTree();
        }
      } else if (!document.getElementById('ftree-' + nodeId) && typeof renderFolderTree === 'function') {
        renderFolderTree();
      }

      const centerEl = (behavior) => {
        const container = document.getElementById('folderTreeContainer');
        const el = document.getElementById('ftree-' + nodeId);
        if (!el) return false;
        if (container && typeof container.getBoundingClientRect === 'function' && typeof el.getBoundingClientRect === 'function') {
          const cRect = container.getBoundingClientRect();
          const eRect = el.getBoundingClientRect();
          if (cRect && eRect && cRect.height > 0) {
            const offsetWithinContainer = (eRect.top - cRect.top) + (container.scrollTop || 0);
            const targetTop = Math.max(0, offsetWithinContainer - (cRect.height / 2) + (eRect.height / 2));
            if (typeof container.scrollTo === 'function') {
              container.scrollTo({ top: targetTop, behavior });
            } else {
              container.scrollTop = targetTop;
            }
            return true;
          }
        }
        if (typeof el.scrollIntoView === 'function') {
          el.scrollIntoView({ behavior, block: 'center', inline: 'nearest' });
        }
        return true;
      };

      const el = document.getElementById('ftree-' + nodeId);
      if (!el) return false;

      centerEl(scrollBehavior);
      if (typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(() => { centerEl(scrollBehavior); });
      }
      if (wasCollapsed) {
        setTimeout(() => { centerEl(scrollBehavior); }, 180);
      }

      if (highlight && el.classList) {
        el.classList.add('ring-2', 'ring-emerald-400', 'bg-emerald-50/80');
        setTimeout(() => {
          const cur = document.getElementById('ftree-' + nodeId);
          if (cur && cur.classList) {
            cur.classList.remove('ring-2', 'ring-emerald-400', 'bg-emerald-50/80');
          }
        }, 1400);
      }
      return true;
    }

    /**
     * 从右侧详情栏点击普通/自定义文件夹胶囊后展开祖先、切换到对应视图并在左栏居中展示
     * @param {string} nodeId 树节点 ID
     */
    function navigateToInspectorFolderNode(nodeId) {
      if (!nodeId) return;
      if (folderTreeState.search) {
        folderTreeState.search = '';
        const searchEl = document.getElementById('treeSearchInput');
        if (searchEl) searchEl.value = '';
      }
      if (typeof expandFolderAncestors === 'function') expandFolderAncestors(nodeId);
      if (typeof renderFolderTree === 'function') renderFolderTree();
      if (folderNodeRegistry.has(nodeId)) {
        applyFolderNode(nodeId);
      }
      revealFolderNodeInLeftTree(nodeId);
    }

    /**
     * 从右侧详情栏点击教材最末级（章/小节/书名）胶囊后展开树、定位激活并在左栏居中展示
     * @param {string} bookId 教材 ID
     * @param {string} chapterKey 章键（数字字符串或 'none'）
     * @param {string} sectionName 小节名
     */
    function navigateToInspectorBookTarget(bookId, chapterKey, sectionName) {
      if (!bookId) return;
      if (folderTreeState.search) {
        folderTreeState.search = '';
        const searchEl = document.getElementById('treeSearchInput');
        if (searchEl) searchEl.value = '';
      }
      const bookNodeId = 'book:' + bookId;
      if (typeof expandFolderAncestors === 'function') expandFolderAncestors(bookNodeId);
      if (chapterKey) {
        folderTreeState.expanded.add('bookchap:' + bookId + ':' + chapterKey);
        if (typeof writeExpandedFolderNodes === 'function') writeExpandedFolderNodes();
      }
      if (typeof renderFolderTree === 'function') renderFolderTree();

      let targetNodeId = bookNodeId;
      if (sectionName) {
        for (const n of folderNodeRegistry.values()) {
          const nCk = n.chapterKey || ((n.chapterNo === null || n.chapterNo === undefined) ? 'none' : String(n.chapterNo));
          if (
            n.type === 'booksection' &&
            String(n.paperId) === String(bookId) &&
            (!chapterKey || nCk === String(chapterKey)) &&
            String(n.sectionName || '') === String(sectionName)
          ) {
            targetNodeId = n.id;
            break;
          }
        }
        if (targetNodeId === bookNodeId && chapterKey) {
          const chapId = 'bookchap:' + bookId + ':' + chapterKey;
          if (folderNodeRegistry.has(chapId)) targetNodeId = chapId;
        }
      } else if (chapterKey) {
        const chapId = 'bookchap:' + bookId + ':' + chapterKey;
        if (folderNodeRegistry.has(chapId)) targetNodeId = chapId;
      }

      if (folderNodeRegistry.has(targetNodeId)) {
        applyFolderNode(targetNodeId);
      }
      revealFolderNodeInLeftTree(targetNodeId);
    }

    window.revealFolderNodeInLeftTree = revealFolderNodeInLeftTree;
    window.navigateToInspectorFolderNode = navigateToInspectorFolderNode;
    window.navigateToInspectorBookTarget = navigateToInspectorBookTarget;

    function renderInspectorFolders(q) {
      const box = document.getElementById('inspectorFoldersContainer');
      if (!box) return;
      if (!q) {
        box.innerHTML = '';
        return;
      }
      const qidStr = String(q.id);
      const overrides = typeof readDocFolderOverrides === 'function' ? readDocFolderOverrides() : {};
      const allUserFolders = readUserFolders();

      // 计算所属自定义文件夹并按树分支去重：若同时命中同一分支祖先与子孙，仅展示最末级文件夹
      const matchedUserFolders = allUserFolders.filter(
        f => Array.isArray(f.questionIds) && f.questionIds.some(x => String(x) === qidStr)
      );
      const leafUserFolders = matchedUserFolders.filter(
        f => !matchedUserFolders.some(
          other => other.id !== f.id && isFolderDescendantOrSelf(allUserFolders, f.id, other.id)
        )
      );
      const coveredDocKeys = new Set();
      leafUserFolders.forEach(f => {
        const rootSys = typeof getUserFolderRootSystemId === 'function'
          ? getUserFolderRootSystemId(f.id, allUserFolders)
          : null;
        if (rootSys && (rootSys.startsWith('paper:') || rootSys.startsWith('book:'))) {
          coveredDocKeys.add(rootSys);
        }
      });

      // 1. 所属试卷 / 教材文件夹胶囊（仅展示最末级名，鼠标悬停提示完整层级路径）
      const matchedDocs = papersData.filter(p => (p.published || 0) > 0 && isQuestionInDocFolder(q, p.id, overrides));
      const docPills = [];
      matchedDocs.forEach(p => {
        const isBook = (p.materialType || 'exam') === 'book';
        const nodeId = (isBook ? 'book:' : 'paper:') + p.id;
        // 试卷下若已放入更深层的自定义子文件夹，或教材未到章/小节且已放入子文件夹，仅保留最末级自定义胶囊避免重复
        if (!isBook && coveredDocKeys.has(nodeId)) return;
        if (isBook) {
          const leafInfo = resolveQuestionTextbookLeafInfo(q, p);
          if (coveredDocKeys.has(nodeId) && !leafInfo.sectionName && !leafInfo.chapterKey) return;
          const alwaysTip = leafInfo.fullPath && leafInfo.fullPath !== leafInfo.leafLabel ? ' data-tip-always="1"' : '';
          docPills.push(`
            <span class="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-700 px-2 py-0.5 text-[11px] font-medium transition-colors max-w-full">
              <button type="button" onclick="navigateToInspectorBookTarget('${escapeInlineJsArg(p.id)}', '${escapeInlineJsArg(leafInfo.chapterKey)}', '${escapeInlineJsArg(leafInfo.sectionName)}')" class="truncate cursor-pointer hover:text-emerald-700" data-tip-title="${escapeHtml(leafInfo.leafLabel)}" data-tip-body="${escapeHtml(leafInfo.fullPath)} · 点击定位" data-tip-when-truncated="1"${alwaysTip}>📁 ${escapeHtml(leafInfo.leafLabel)}</button>
              <button type="button" onclick="event.stopPropagation(); removeQuestionsFromDocFolder(['${escapeInlineJsArg(q.id)}'], '${escapeInlineJsArg(p.id)}')" class="text-slate-400 hover:text-rose-600 font-bold leading-none px-0.5 cursor-pointer" data-tip-title="移出文件夹">×</button>
            </span>
          `);
          return;
        }
        const fullPath = `试卷 / ${p.name}`;
        docPills.push(`
          <span class="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-700 px-2 py-0.5 text-[11px] font-medium transition-colors max-w-full">
            <button type="button" onclick="navigateToInspectorFolderNode('${escapeInlineJsArg(nodeId)}')" class="truncate cursor-pointer hover:text-emerald-700" data-tip-title="${escapeHtml(p.name)}" data-tip-body="${escapeHtml(fullPath)} · 点击定位" data-tip-when-truncated="1" data-tip-always="1">📁 ${escapeHtml(p.name)}</button>
            <button type="button" onclick="event.stopPropagation(); removeQuestionsFromDocFolder(['${escapeInlineJsArg(q.id)}'], '${escapeInlineJsArg(p.id)}')" class="text-slate-400 hover:text-rose-600 font-bold leading-none px-0.5 cursor-pointer" data-tip-title="移出文件夹">×</button>
          </span>
        `);
      });

      // 兜底：当题目携带 documentId 但未匹配到已加载的 papersData 条目，且未被手动移出时，展示来源试卷最末级名
      if (!matchedDocs.length && q.documentId) {
        const ov = overrides[String(q.documentId)];
        const isRemoved = ov && Array.isArray(ov.removed) && ov.removed.includes(qidStr);
        if (!isRemoved && q.source) {
          const sec = String(q.section || '').trim();
          const leafLabel = sec || q.source;
          const fullPath = sec ? `${q.source} / ${sec}` : q.source;
          const alwaysTip = fullPath && fullPath !== leafLabel ? ' data-tip-always="1"' : '';
          docPills.push(`
            <span class="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-700 px-2 py-0.5 text-[11px] font-medium transition-colors max-w-full">
              <button type="button" onclick="locateQuestionFolderInTree('${escapeInlineJsArg(q.id)}')" class="truncate cursor-pointer hover:text-emerald-700" data-tip-title="${escapeHtml(leafLabel)}" data-tip-body="${escapeHtml(fullPath)} · 点击定位" data-tip-when-truncated="1"${alwaysTip}>📁 ${escapeHtml(leafLabel)}</button>
              <button type="button" onclick="event.stopPropagation(); removeQuestionsFromDocFolder(['${escapeInlineJsArg(q.id)}'], '${escapeInlineJsArg(q.documentId)}')" class="text-slate-400 hover:text-rose-600 font-bold leading-none px-0.5 cursor-pointer" data-tip-title="移出文件夹">×</button>
            </span>
          `);
        }
      }

      // 2. 所属自定义文件夹胶囊（仅展示最末级名称，悬停展示完整路径）
      const userPills = leafUserFolders.map(f => {
        const fullPath = typeof getUserFolderFullPath === 'function'
          ? getUserFolderFullPath(f.id, allUserFolders)
          : `文件夹 / ${f.name}`;
        const alwaysTip = fullPath && fullPath !== f.name ? ' data-tip-always="1"' : '';
        return `
          <span class="inline-flex items-center gap-1 rounded-md border border-emerald-200/80 bg-emerald-50/70 hover:bg-emerald-100/70 text-emerald-900 px-2 py-0.5 text-[11px] font-medium transition-colors max-w-full">
            <button type="button" onclick="navigateToInspectorFolderNode('userfolder:${escapeInlineJsArg(f.id)}')" class="truncate cursor-pointer hover:text-emerald-700" data-tip-title="${escapeHtml(f.name)}" data-tip-body="${escapeHtml(fullPath)} · 点击定位" data-tip-when-truncated="1"${alwaysTip}>📁 ${escapeHtml(f.name)}</button>
            <button type="button" onclick="event.stopPropagation(); removeQuestionsFromUserFolder(['${escapeInlineJsArg(q.id)}'], '${escapeInlineJsArg(f.id)}')" class="text-emerald-500 hover:text-rose-600 font-bold leading-none px-0.5 cursor-pointer" data-tip-title="移出文件夹">×</button>
          </span>
        `;
      });

      const allPills = docPills.concat(userPills).join('');
      const emptyHint = allPills ? '' : `<span class="text-[11px] text-slate-400">未归入文件夹</span>`;
      const addBtn = `<button type="button" onclick="openFolderPickerForQuestions(['${escapeInlineJsArg(q.id)}'])" class="inline-flex items-center justify-center w-6 h-6 rounded-md border border-dashed border-slate-300 text-slate-500 hover:border-emerald-500 hover:text-emerald-700 hover:bg-emerald-50 text-xs font-bold cursor-pointer transition-colors" data-tip-title="添加到文件夹">+</button>`;
      box.innerHTML = allPills + emptyHint + addBtn;
    }

    function openCurrentQuestionEvidence() {
      const curr = questionsData.find(q => q.id === currentActiveQuestionId) || questionsData[0];
      const hasExtra = curr && Array.isArray(curr.evidenceSources) && curr.evidenceSources.length > 0;
      if (!curr || (!curr.documentId && !hasExtra)) {
        showToast('当前试题暂无关联原卷图片', 'info');
        return;
      }
      const pageIdx = curr.sourcePageIdx ?? (curr.sourcePage ? curr.sourcePage - 1 : 0);
      openOriginalPaperModal(curr.documentId || '', pageIdx, curr.source || '原卷查看', curr.id);
    }

    function inspectorHeading() {
      return { text: '', tipTitle: '', tipBody: '' };
    }

    // 考题属性折叠：对齐 Eagle「基本信息」可收起；记住本机偏好，默认展开。
    let questionMetaCardOpen = true;
    try {
      const rawMetaOpen = localStorage.getItem('eagle_question_meta_open');
      if (rawMetaOpen === '0') questionMetaCardOpen = false;
      else if (rawMetaOpen === '1') questionMetaCardOpen = true;
    } catch (_) {}

    function syncQuestionMetaCardUI() {
      const card = document.getElementById('questionMetaCard');
      const btn = document.getElementById('btnToggleQuestionMetaCard');
      const body = document.getElementById('questionMetaCardBody');
      if (!card || !btn || !body) return;
      card.classList.toggle('is-collapsed', !questionMetaCardOpen);
      btn.setAttribute('aria-expanded', questionMetaCardOpen ? 'true' : 'false');
      setEagleTip(btn, questionMetaCardOpen ? '折叠基本信息' : '展开基本信息');
    }

    function toggleQuestionMetaCard(event) {
      if (event) event.stopPropagation();
      questionMetaCardOpen = !questionMetaCardOpen;
      try {
        localStorage.setItem('eagle_question_meta_open', questionMetaCardOpen ? '1' : '0');
      } catch (_) {}
      syncQuestionMetaCardUI();
    }

    function renderRightInspector() {
      const isBatch = selectedQuestionIds.size > 1;
      const titleEl = document.getElementById('inspectorTitle');
      const badgeEl = document.getElementById('inspectorBadge');
      const tagsContainer = document.getElementById('currentTagsContainer');
      const aiContainer = document.getElementById('aiSuggestedTagsContainer');
      const metaCard = document.getElementById('questionMetaCard');
      const topMetaEl = document.getElementById('inspectorEagleTopMeta');
      const idleCardEl = document.getElementById('inspectorIdleCard');
      const tagSectionEl = document.getElementById('inspectorTagSection');
      const aiSectionEl = document.getElementById('aiTagSuggestSection');
      const nameInput = document.getElementById('inspectorNameInput');
      const noteInput = document.getElementById('inspectorNoteInput');
      const urlInput = document.getElementById('inspectorUrlInput');

      if (!titleEl) return;

      if (badgeEl) {
        badgeEl.innerText = '';
        badgeEl.classList.add('hidden');
      }

      if (isBatch) {
        idleCardEl?.classList.add('hidden');
        tagSectionEl?.classList.remove('hidden');
        aiSectionEl?.classList.remove('hidden');
        titleEl.innerText = '批量打标模式';
        setEagleTip(titleEl, '批量打标模式');
        if (badgeEl) {
          badgeEl.innerText = `${selectedQuestionIds.size} 题`;
          badgeEl.classList.remove('hidden');
        }
        topMetaEl?.classList.add('hidden');
        metaCard?.classList.add('hidden');
        renderInspectorFolders(null);
        renderInspectorOneNoteBox(null);
      } else {
        const curr = questionsData.find(q => q.id === currentActiveQuestionId) || questionsData[0];
        if (curr) {
          idleCardEl?.classList.add('hidden');
          tagSectionEl?.classList.remove('hidden');
          aiSectionEl?.classList.remove('hidden');
          topMetaEl?.classList.remove('hidden');
          metaCard?.classList.remove('hidden');
          const locatorCodeEl = document.getElementById('inspectorLocatorCode');
          if (locatorCodeEl) locatorCodeEl.innerText = getQuestionShortId(curr);
          if (typeof resetInspectorLocatorCopyButton === 'function') resetInspectorLocatorCopyButton();
          const sourceTextEl = document.getElementById('inspectorSourceText');
          if (sourceTextEl) {
            const srcLabel = String(curr.source || '未命名资料').trim();
            sourceTextEl.innerText = srcLabel;
            setEagleTip(sourceTextEl, { title: '来源', body: srcLabel, whenTruncated: true });
          }
          const posTextEl = document.getElementById('inspectorPositionText');
          if (posTextEl) {
            const posLabel = questionPosition(curr) || (curr.sourcePage ? `第 ${curr.sourcePage} 页` : '—');
            posTextEl.innerText = posLabel;
            setEagleTip(posTextEl, { title: '原卷位置', body: posLabel, whenTruncated: true });
          }
          const ann = getQuestionAnnotation(curr.id);
          if (nameInput) nameInput.value = ann.name || '';
          const heading = inspectorHeading(curr, ann.name);
          titleEl.innerText = heading.text;
          setEagleTip(titleEl, heading.tipTitle, heading.tipBody);
          if (noteInput) noteInput.value = ann.note || '';
          if (urlInput) urlInput.value = ann.url || '';
          updateInspectorUrlActions();
          renderInspectorFolders(curr);
          renderInspectorDifficultyStars(curr);
          renderInspectorOneNoteBox(curr);
        } else {
          titleEl.innerText = '';
          setEagleTip(titleEl, '');
          idleCardEl?.classList.remove('hidden');
          tagSectionEl?.classList.add('hidden');
          aiSectionEl?.classList.add('hidden');
          topMetaEl?.classList.add('hidden');
          metaCard?.classList.add('hidden');
          renderInspectorFolders(null);
          renderInspectorOneNoteBox(null);
        }
      }

      const activeQ = questionsData.find(q => q.id === currentActiveQuestionId) || questionsData[0];
      const tags = (isBatch || !activeQ) ? [] : (activeQ.tags || []);

      if (tagsContainer) {
        const chipHtml = tags.map(t => `
            <span onclick="onQuestionTagClick(event, '${escapeInlineJsArg(t.id)}')" oncontextmenu="openQuestionTagContextMenu(event, '${escapeInlineJsArg(activeQ && activeQ.id || '')}', '${escapeInlineJsArg(t.id)}')" class="eagle-q-tag inline-flex items-center gap-1 rounded-md bg-slate-100 text-slate-700 px-2 py-0.5 text-[11px] font-medium border border-slate-200/80">
              <span>${escapeHtml(t.name)}</span>
              <button type="button" onclick="event.stopPropagation(); removeTagFromCurrent('${t.id}')" class="text-slate-400 hover:text-slate-700 cursor-pointer leading-none" title="移除该标签" aria-label="移除标签">×</button>
            </span>
          `).join('');
        const addTitle = isBatch ? '批量追加标签 (Ctrl+G)' : '添加标签 (Ctrl+G)';
        const addBtn = `<button type="button" id="eagleTagAddBtn" class="eagle-tag-add-btn${tagComposeOpen ? ' hidden' : ''}" onclick="openTagCompose()" title="${escapeHtml(addTitle)}" aria-label="${escapeHtml(addTitle)}">+</button>`;
        tagsContainer.innerHTML = chipHtml + addBtn;
        const wrap = document.getElementById('tagAutocompleteWrap');
        if (wrap) wrap.classList.toggle('hidden', !tagComposeOpen);
      }

      if (aiContainer) {
        const suggestion = activeQ ? activeQ.tagSuggestion : null;
        const pending = activeQ ? buildPendingTagSuggestions(suggestion, tags) : [];
        if (activeQ) activeQ.aiSuggestedTags = pending;
        const adoptHintEl = document.getElementById('aiTagAdoptHint');
        if (adoptHintEl) adoptHintEl.classList.toggle('hidden', pending.length === 0);
        const progress = (activeQ && !isBatch) ? resolveTagSuggestionProgress(activeQ) : null;
        const failedSuggestion = Boolean(suggestion && suggestion.status === 'failed');
        const parts = [];

        if (progress) {
          resumeTagSuggestionPollingIfNeeded(activeQ);
          ensureAiTagTimer();
          const elapsedMs = Math.max(0, Date.now() - (progress.startedAt || Date.now()));
          const elapsedText = formatAiElapsed(elapsedMs);
          const isLowPriority = progress.status === 'queued' && Number(progress.priority || 0) < 10;
          const queueDetail = (typeof progress.queueAhead === 'number' && progress.queueAhead > 0)
            ? ` · 前方 ${progress.queueAhead} 题`
            : '';
          const phaseLabel = progress.status === 'queuing'
            ? '正在插队提交…'
            : (progress.status === 'queued'
              ? (isLowPriority ? `后台低优排队${queueDetail}` : `优先排队中${queueDetail}`)
              : '正在生成…');
          const hintText = getAiTagStatusHintText(progress.status, elapsedMs, progress);
          parts.push(`
            <div class="eagle-ai-status">
              <div class="eagle-ai-status-row">
                <span class="eagle-ai-status-label min-w-0 truncate">
                  <span class="eagle-ai-spinner" aria-hidden="true"></span>
                  <span class="truncate">${escapeHtml(phaseLabel)}</span>
                </span>
                <span id="aiTagElapsedText" class="eagle-ai-elapsed">${elapsedText}</span>
              </div>
              <div id="aiTagStatusHint" class="eagle-ai-hint is-warn ${hintText ? '' : 'hidden'}">${escapeHtml(hintText)}</div>
            </div>
          `);
        } else if (activeQ && activeQ.tagIssue) {
          if (activeQ.tagIssue.kind === 'api') {
            parts.push(renderAiSetupActionCard(activeQ.tagIssue.cfg, activeQ.id, 'tags'));
          } else {
            parts.push(`
              <div class="eagle-ai-setup">
                <div class="eagle-ai-setup-title">尚未开启 AI 标签建议</div>
                <div>开启后可从正式题库目录推荐考点，也可后台慢慢补齐无标签题目。</div>
                <div class="flex flex-wrap items-center gap-3 pt-0.5">
                  <button type="button" onclick="enableKnowledgeTagsAndGenerate('${activeQ.id}')" class="eagle-ai-action is-primary">开启并生成</button>
                  <a href="/settings#ai" class="eagle-ai-action">前往设置</a>
                </div>
              </div>
            `);
          }
        } else if (pending.length) {
          parts.push(`<div class="flex flex-wrap gap-1">${pending.map((sg) => `
            <button type="button" onclick="acceptAiTagSuggestion(${sg._index})" class="eagle-ai-chip" title="${escapeHtml(sg.rationale || 'AI 建议')}\n${escapeHtml(sg.evidence || '')}">
              ${escapeHtml(sg.name)}
            </button>
          `).join('')}</div>`);
        } else if (failedSuggestion) {
          const failMsg = (suggestion.message || '').trim();
          parts.push(`<span class="eagle-ai-hint is-error" title="${escapeHtml(failMsg)}">上次生成没成功${failMsg ? '：' + escapeHtml(failMsg.slice(0, 60)) : ''}</span>`);
        } else if (suggestion && (suggestion.status === 'queued' || suggestion.status === 'running') && (aiTagPollingPausedQuestions.has(activeQ.id) || isTagSuggestionStale(suggestion))) {
          parts.push(`<span class="eagle-ai-hint is-warn">上次排队没有出结果 · 可重新生成</span>`);
        } else if (suggestion && suggestion.status === 'stale') {
          parts.push(`<span class="eagle-ai-hint is-warn">这批建议已过期 · 可重新生成</span>`);
        } else if (suggestion && suggestion.status === 'accepted') {
          parts.push(`<span class="eagle-ai-hint">这批建议已全部处理完</span>`);
        } else if (suggestion && suggestion.status === 'rejected') {
          parts.push(`<span class="eagle-ai-hint">这批建议已被拒绝</span>`);
        } else if (suggestion && suggestion.status === 'no_match') {
          parts.push(`<span class="eagle-ai-hint">未匹配到合适标签 · 可重试</span>`);
        } else if (suggestion && suggestion.status === 'review') {
          parts.push(`<span class="eagle-ai-hint is-warn">暂不能判断 · 可人工选择或重试</span>`);
        } else if (activeQ && activeQ.tagJobReadError) {
          // 读不到任务状态，不是「没有建议」。
          parts.push(`<span class="eagle-ai-hint is-warn">读不到任务状态（${escapeHtml(activeQ.tagJobReadError)}）：这里是「读不到」，不是「没有建议」。</span>`);
        } else if (activeQ && activeQ.detailReadError) {
          // 详情没读到，不是「没有建议」。
          parts.push(`<span class="eagle-ai-hint is-warn">这道题的详情没读到（${escapeHtml(activeQ.detailReadError)}）。</span>`);
          parts.push(`<button type="button" onclick="retryReadQuestionDetail('${activeQ.id}')" class="eagle-ai-action">重新读取</button>`);
        } else {
          parts.push(`<span class="eagle-ai-hint">暂无待采纳建议</span>`);
        }

        if (activeQ && !isBatch) {
          if (progress) {
            const actionBtns = [];
            if (progress.status === 'queued' && Number(progress.priority || 0) < 10 && progress.executor !== 'assistant') {
              actionBtns.push(`<button id="aiTagPriorityBtn" type="button" onclick="prioritizeTagSuggestionJob('${activeQ.id}')" class="eagle-ai-action is-primary"><svg class="eagle-ai-action-ico" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M8 2.5v7.2M8 9.7l-2.4-2.4M8 9.7l2.4-2.4M3.2 12.8h9.6" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg><span>优先插队</span></button>`);
            } else {
              actionBtns.push(`<button id="aiTagRegenBtn" type="button" onclick="regenerateTagSuggestions('${activeQ.id}', { forceRestart: true })" class="eagle-ai-action"><svg class="eagle-ai-action-ico" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M3.2 8a4.8 4.8 0 0 1 8.2-3.3M12.8 8a4.8 4.8 0 0 1-8.2 3.3" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/><path d="M11.1 2.4v2.8H8.3M4.9 13.6v-2.8h2.8" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg><span>取消并重试</span></button>`);
            }
            actionBtns.push(`<button id="aiTagCancelBtn" type="button" onclick="cancelTagSuggestionJob('${activeQ.id}')" class="eagle-ai-action is-danger"><span>取消</span></button>`);
            parts.push(`<div class="flex flex-wrap items-center gap-2">${actionBtns.join('')}</div>`);
          } else {
            const isFresh = tags.length === 0 && !pending.length;
            const genLabel = isFresh ? '✨ 建议' : '重生成';
            const genIcon = isFresh
              ? ''
              : '<svg class="eagle-ai-action-ico" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M3.2 8a4.8 4.8 0 0 1 8.2-3.3M12.8 8a4.8 4.8 0 0 1-8.2 3.3" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/><path d="M11.1 2.4v2.8H8.3M4.9 13.6v-2.8h2.8" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>';
            parts.push(`<div class="flex flex-wrap items-center gap-2"><button id="aiTagRegenBtn" type="button" onclick="regenerateTagSuggestions('${activeQ.id}')" class="eagle-ai-action is-primary" title="基于题干生成 AI 考点标签建议">${genIcon}<span>${genLabel}</span></button></div>`);
          }
        }
        aiContainer.innerHTML = parts.join('');
      }
    }

    // 右栏「读不到」的重试入口：只重读这道题的详情，不触发任何 AI 生成。
    async function retryReadQuestionDetail(qid) {
      const q = questionsData.find(item => item.id === qid);
      if (!q) return;
      const item = await refreshQuestionSolution(q);
      if (currentActiveQuestionId === qid) renderRightInspector();
      if (item) showToast('已重新读到这道题的详情', 'success');
      else showToast('还是没读到：' + (q.detailReadError || '读取失败'), 'error');
    }

    // ---- 真实落库：POST /api/library/{publication_id}/tags/assign ----
    async function assignTagsToQuestion(q, addIds, removeIds) {
      if (!q || !q.id) return false;
      const payload = {
        publication_ids: [q.id],
        add: addIds || [],
        remove: removeIds || [],
        scopes: {},
        expected_revisions: { [q.id]: q.tagRevision || 0 },
        request_id: makeRequestId('eagle-assign')
      };
      try {
        const res = await fetch(`${API_BASE}/api/library/${q.id}/tags/assign`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-QB-Request': '1',
            'Referer': window.location.href
          },
          body: JSON.stringify(payload)
        });
        if (!res.ok) {
          const txt = await res.text();
          showToast(`标签落库失败(${res.status})：${txt.slice(0, 140)}`, 'error');
          return false;
        }
        await refreshQuestionFromServer(q);
        renderRightInspector();
        applyFilters();
        renderFolderTree();
        return true;
      } catch (e) {
        showToast('标签落库失败：' + e.message, 'error');
        return false;
      }
    }

    // 从后端拉取该题的权威标签状态（真值回填）
    async function refreshQuestionFromServer(q) {
      try {
        const res = await fetch(`${API_BASE}/api/library/${q.id}`, {
          headers: { 'X-QB-Request': '1', 'Referer': window.location.href }
        });
        // 读不到不是「没有标签」。以前这里直接 return，右栏标签区就保持旧样子，
        // 用户以为标签没贴上。
        if (!res.ok) {
          if (q) q.detailReadError = `读取失败（HTTP ${res.status}）`;
          return;
        }
        const data = await res.json();
        // 同上：详情接口的真身是 data.publication。
        const item = data.publication || data.item || data;
        if (!item || !Array.isArray(item.tag_assignments)) return;
        const assignments = item.tag_assignments;
        q.tags = assignments.filter(a => a && a.tag && a.tag.id).map(a => ({
          id: a.tag.id,
          name: a.tag.name,
          kind: a.tag.kind,
          color: a.tag.color || '',
          source: a.source || '',
          needsReview: !!a.needs_review,
          createdAt: a.created_at || '',
          updatedAt: a.updated_at || '',
          useCount: 0,
          isPinned: false
        }));
        q.tagRevision = (typeof item.tag_revision === 'number') ? item.tag_revision : (q.tagRevision || 0);
        q.evidenceSources = Array.isArray(item.evidence_sources) ? item.evidence_sources : (q.evidenceSources || []);
        q.variantGroupId = item.variant_group_id || null;
        q.variantPeers = Array.isArray(item.variant_peers) ? item.variant_peers : [];
        if (item.tag_suggestion) {
          q.tagSuggestion = item.tag_suggestion;
          q.aiSuggestedTags = buildPendingTagSuggestions(item.tag_suggestion, q.tags);
        }
        if (q) q.detailReadError = '';
      } catch (e) {
        console.warn('refreshQuestionFromServer failed:', e);
        if (q) q.detailReadError = (e && e.message) || '读取失败';
      }
    }

    // 后端把 request_id 当 UUID 解析（uuid.UUID(...)），
    // 传 "eagle-123-abc" 这种自定义串一律 400「缺少有效的操作编号」。
    function makeRequestId(prefix) {
      const tag = prefix || 'eagle';
      if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
        return crypto.randomUUID();
      }
      const rnd = (typeof crypto !== 'undefined' && crypto.getRandomValues)
        ? Array.from(crypto.getRandomValues(new Uint8Array(16)))
        : Array.from({ length: 16 }, () => Math.floor(Math.random() * 256));
      rnd[6] = (rnd[6] & 0x0f) | 0x40;
      rnd[8] = (rnd[8] & 0x3f) | 0x80;
      const hex = rnd.map(b => b.toString(16).padStart(2, '0')).join('');
      return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
    }

    // 待采纳的 AI 标签建议。
    // 关键：resolve 接口的 indices 指的是「建议批次原始数组」的下标，
    // 前端过滤掉已采纳项后下标会错位，所以这里把原始下标一起带出来。
    function buildPendingTagSuggestions(suggestion, existingTags) {
      if (!suggestion || !Array.isArray(suggestion.suggestions)) return [];
      if (suggestion.status && suggestion.status !== 'pending') return [];
      const formalTags = (Array.isArray(existingTags) ? existingTags : []).filter(t => t && !t.needsReview);
      const existingIds = new Set(formalTags.map(t => t.id ? String(t.id) : '').filter(Boolean));
      const existingNames = new Set(formalTags.map(t => t.name ? String(t.name) : '').filter(Boolean));
      const out = [];
      suggestion.suggestions.forEach((sg, idx) => {
        if (!sg) return;
        if (sg.decision) return;              // 已采纳 / 已拒绝的不再提示
        if (!sg.tag_id && !sg.name) return;   // 既没有现成标签也没有名字的没法落库
        if (sg.tag_id && existingIds.has(String(sg.tag_id))) return;
        if (sg.name && existingNames.has(String(sg.name))) return;
        out.push(Object.assign({}, sg, { _index: idx }));
      });
      return out;
    }

    // 点一下采纳一条 AI 建议（用户规则：单条采纳，不批量）
    // 走 POST /api/library/tag-suggestions/{id}/resolve —— 这才会把建议批次标记为
    // accepted/rejected；直接贴 tags/assign 会绕过建议状态，建议会一直挂在右栏。
    async function acceptAiTagSuggestion(originalIndex) {
      const q = questionsData.find(x => x.id === currentActiveQuestionId);
      if (!q) { showToast('请先选中一道题', 'error'); return; }
      const suggestion = q.tagSuggestion;
      if (!suggestion || !suggestion.id) { showToast('没有可用的建议批次，请先重新生成', 'error'); return; }
      const raw = Array.isArray(suggestion.suggestions) ? suggestion.suggestions : [];
      const sg = raw[originalIndex];
      if (!sg) { showToast('该建议已变化，请刷新后重试', 'error'); return; }
      if (sg.decision) { showToast('这条建议已经处理过了', 'info'); return; }

      const payload = {
        action: 'accept',
        indices: [originalIndex],
        expected_revision: (typeof q.tagRevision === 'number') ? q.tagRevision : 0,
        new_tags: {},
        request_id: makeRequestId('eagle-accept')
      };
      // 建议里没有现成标签（AI 造了新标签）时，后端要拿到标签名才能建目录
      if (!sg.tag_id && sg.name) {
        payload.new_tags[String(originalIndex)] = {
          name: String(sg.name).slice(0, 60),
          kind: sg.kind === 'method' ? 'method' : 'knowledge',
          description: String(sg.description || '').slice(0, 300)
        };
      }

      try {
        const res = await fetch(`${API_BASE}/api/library/tag-suggestions/${suggestion.id}/resolve`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-QB-Request': '1',
            'Referer': window.location.href
          },
          body: JSON.stringify(payload)
        });
        let body = null;
        try { body = await res.json(); } catch (e) { body = null; }
        if (!res.ok) {
          const msg = (body && body.error) || `HTTP ${res.status}`;
          await refreshQuestionFromServer(q);
          const targetKind = sg.kind === 'method' ? 'method' : 'knowledge';
          let fallbackTag = null;
          if (sg.tag_id) {
            fallbackTag = tagCatalogue.find(t => t && t.active !== false && String(t.id) === String(sg.tag_id)) || null;
          }
          if (!fallbackTag && sg.name) {
            fallbackTag = tagCatalogue.find(
              t => t && t.active !== false && t.kind === targetKind && String(t.name) === String(sg.name)
            ) || null;
          }
          const fallbackTagId = fallbackTag ? fallbackTag.id : (tagCatalogue.length === 0 ? (sg.tag_id || '') : '');
          const alreadyAssigned = Boolean(
            fallbackTagId && (q.tags || []).some(t => !t.needsReview && String(t.id) === String(fallbackTagId))
          );
          if (alreadyAssigned) {
            renderRightInspector();
            showToast(`标签「${sg.name || '未命名'}」已在题目上`, 'info');
            return;
          }
          if (fallbackTagId) {
            const assigned = await assignTagsToQuestion(q, [fallbackTagId], []);
            if (assigned) {
              showToast(`已采纳标签「${sg.name || '未命名'}」`, 'success');
            } else {
              renderRightInspector();
            }
            return;
          }
          showToast(`采纳失败：${msg}`, 'error');
          renderRightInspector();
          return;
        }
        await refreshQuestionFromServer(q);
        renderRightInspector();
        applyFilters();
        renderFolderTree();
        showToast(`已采纳标签「${sg.name || '未命名'}」`, 'success');
      } catch (e) {
        showToast('采纳失败：' + e.message, 'error');
      }
    }

    async function addTagToCurrent(tagId) {
      const tag = tagCatalogue.find(t => t.id === tagId) || tagGroupsData.flatMap(g => g.tags).find(t => t.id === tagId);
      if (!tag) { showToast('标签不存在', 'error'); return; }
      const activeQ = questionsData.find(q => q.id === currentActiveQuestionId);
      if (!activeQ) { showToast('请先在中间列表选中一道题', 'error'); return; }
      if (activeQ.tags.some(t => t.id === tagId)) { showToast('该题已有此标签', 'info'); return; }
      const ok = await assignTagsToQuestion(activeQ, [tagId], []);
      if (ok) showToast(`已为题目追加标签「${tag.name}」`, 'success');
    }

    async function removeTagFromCurrent(tagId) {
      const activeQ = questionsData.find(q => q.id === currentActiveQuestionId);
      if (!activeQ) return;
      const ok = await assignTagsToQuestion(activeQ, [], [tagId]);
      if (ok) {
        showToast('已移除标签', 'success');
        scheduleUnusedCustomTagSweep();
      }
    }

    // ================= 快速联想打标框（按 T 聚焦） =================
    //
    // 1.26.53：这一块以前只有一具空壳 —— 输入框的 id 在 HTML 里，
    // 但全代码库没有任何一处给它绑过事件，联想下拉也从来没被填过。
    // 结果就是老师在这个框里打「李孟德」按 Enter，什么都不会发生。
    //
    // 现在补齐三件事：
    //   1) 输入即联想：中文名 / 别名 / 全拼 / 首字母都能命中；
    //   2) Enter 贴标：优先精确匹配，否则取当前高亮项；
    //   3) 目录里没有的名字可以直接新建（新建完立刻贴到当前题上）。
    // 没输入时不展开列表。空查询会按拼音把目录最前面十几条倒出来
    // （倍长中线、比例尺与相似比…），和当前题无关。

    const TAG_SUGGEST_MAX = 12;
    let tagSuggestMatches = [];
    let tagSuggestHighlight = -1;
    /** Eagle：平时只显示胶囊 +「+」；点 + / 按 T 才展开输入。 */
    let tagComposeOpen = false;
    let tagSuggestBound = false;

    /** 取当前题已贴的标签 id 集合（联想时要把它们标成「已贴」）。 */
    function currentQuestionTagIds() {
      const activeQ = questionsData.find(q => q.id === currentActiveQuestionId);
      return new Set((activeQ?.tags || []).map(t => t.id));
    }

    /**
     * 一个标签能被哪些字符串命中。
     * 后端已经算好 pinyin / initials / search_keys，这里只做兜底，
     * 免得后端没带这些字段时整个联想直接失效。
     */
    function tagSearchKeys(tag) {
      if (Array.isArray(tag.search_keys) && tag.search_keys.length) return tag.search_keys;
      const keys = [tag.name || ''];
      (tag.aliases || []).forEach(a => keys.push(a));
      if (tag.pinyin) keys.push(tag.pinyin);
      if (tag.initials) keys.push(tag.initials);
      return keys;
    }

    /** 拼音/别名匹配：查询串命中任意一个 key 即算匹配。 */
    function matchTagByQuery(tag, query) {
      const q = (query || '').trim().toLowerCase();
      if (!q) return true;
      return tagSearchKeys(tag).some(key => String(key || '').toLowerCase().includes(q));
    }

    /** 没有题目再用的自建标签不参与联想，避免误建的「平行」压过「平行四边形」。 */
    function tagIsUnusedCustom(tag) {
      if (!tag || tag.system_key) return false;
      if (tag.kind && tag.kind !== 'custom') return false;
      if (Array.isArray(tag.child_ids) && tag.child_ids.length) return false;
      const count = Number(tag.count || tag.direct_count || tag.useCount || 0);
      if (count > 0) return false;
      const id = String(tag.id || '');
      if (!id) return false;
      if (typeof questionsData !== 'undefined' && Array.isArray(questionsData)) {
        const stillUsed = questionsData.some(q => (q.tags || []).some(item => String(item.id) === id));
        if (stillUsed) return false;
      }
      return true;
    }

    /** 计算联想结果：先精确名匹配，再按命中位置和常用度排。没输入则不给候选。 */
    function computeTagSuggestions(query) {
      const q = (query || '').trim().toLowerCase();
      const existing = currentQuestionTagIds();
      if (!q) return [];
      const pool = tagCatalogue.filter(t => t.active !== false && !tagIsUnusedCustom(t));
      const scored = [];
      pool.forEach(tag => {
        const name = String(tag.name || '').toLowerCase();
        if (name === q) {
          scored.push({ tag, rank: 0 });
          return;
        }
        if (!matchTagByQuery(tag, q)) return;
        scored.push({ tag, rank: 1 });
      });
      scored.sort((a, b) => {
        if (a.rank !== b.rank) return a.rank - b.rank;
        const ca = a.tag.count || 0, cb = b.tag.count || 0;
        if (ca !== cb) return cb - ca;
        return String(a.tag.name || '').localeCompare(String(b.tag.name || ''), 'zh-Hans-CN');
      });
      return scored.slice(0, TAG_SUGGEST_MAX).map(item => ({
        ...item.tag,
        _alreadyApplied: existing.has(item.tag.id)
      }));
    }

    /** 渲染联想下拉。 */
    function renderTagSuggestDropdown() {
      const box = document.getElementById('tagSuggestDropdown');
      if (!box) return;
      const input = document.getElementById('tagAutocompleteInput');
      const query = input ? input.value : '';
      tagSuggestMatches = computeTagSuggestions(query);
      if (tagSuggestHighlight >= tagSuggestMatches.length) tagSuggestHighlight = tagSuggestMatches.length - 1;

      if (!tagSuggestMatches.length) {
        const trimmed = (query || '').trim();
        if (!trimmed) {
          box.innerHTML = '';
          box.classList.add('hidden');
          return;
        }
        // 目录里没有这个名字 → 给一条「新建」出口，否则老师只能干瞪眼。
        box.innerHTML = `
          <button type="button" class="w-full text-left px-2 py-1.5 rounded text-xs text-slate-600 hover:bg-emerald-50 hover:text-emerald-800 flex items-center justify-between gap-2 cursor-pointer" data-tag-create="${escapeHtml(trimmed)}">
            <span>＋ 新建标签「${escapeHtml(trimmed)}」</span>
            <span class="text-[10px] text-slate-400">回车建并贴上</span>
          </button>`;
        box.classList.remove('hidden');
        return;
      }

      box.innerHTML = tagSuggestMatches.map((tag, index) => {
        const active = index === tagSuggestHighlight;
        const kindLabel = tag.kind === 'method' ? '方法' : (tag.kind === 'custom' ? '自定义' : '考点');
        return `
          <button type="button"
            class="w-full text-left px-2 py-1.5 rounded text-xs flex items-center justify-between gap-2 cursor-pointer ${active ? 'bg-emerald-50 text-emerald-900' : 'text-slate-700 hover:bg-slate-50'}"
            data-tag-index="${index}"
            data-tag-id="${escapeHtml(tag.id)}">
            <span class="truncate">${escapeHtml(tag.name)}${tag._alreadyApplied ? '<span class="ml-1 text-[10px] text-emerald-600">已贴</span>' : ''}</span>
            <span class="text-[10px] text-slate-400 shrink-0">${kindLabel}</span>
          </button>`;
      }).join('');
      box.classList.remove('hidden');
    }

    /** 关闭联想下拉。 */
    function hideTagSuggestDropdown() {
      const box = document.getElementById('tagSuggestDropdown');
      if (box) box.classList.add('hidden');
      tagSuggestHighlight = -1;
    }

    /** 移动高亮项（方向键）。 */
    function moveTagSuggestHighlight(step) {
      if (!tagSuggestMatches.length) return;
      tagSuggestHighlight = (tagSuggestHighlight + step + tagSuggestMatches.length) % tagSuggestMatches.length;
      renderTagSuggestDropdown();
      const active = document.querySelector('#tagSuggestDropdown [data-tag-index="' + tagSuggestHighlight + '"]');
      if (active) active.scrollIntoView({ block: 'nearest' });
    }

    /** 在目录里新建标签，然后立刻贴到当前题上。 */
    async function createTagAndApply(rawName) {
      const name = (rawName || '').trim();
      if (!name) return;
      const activeQ = questionsData.find(q => q.id === currentActiveQuestionId);
      if (!activeQ) { showToast('请先在中间列表选中一道题', 'error'); return; }

      const buildBody = () => ({
        action: 'create_tag',
        name: name,
        kind: 'custom',
        levels: [],
        aliases: [],
        revision: tagCatalogueRevision,
        request_id: makeRequestId('eagle-create-tag')
      });

      try {
        let res = await fetch(`${API_BASE}/api/library/tags`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-QB-Request': '1',
            'Referer': window.location.href
          },
          body: JSON.stringify(buildBody())
        });

        // 1.26.53：目录是乐观锁（后端比对 revision）。页面开着不动的时候，
        // 别人（或自己在另一个标签页）改了目录，前端手里的 revision 就过期了，
        // 后端回 409「标签目录已在别处修改」。这时候不该甩一句「请刷新页面」
        // 给用户 —— 自己拉一份最新目录重试一次就行了。
        if (res.status === 409) {
          const fresh = await reloadTagCatalogue();
          if (fresh && typeof fresh.revision === 'number') {
            res = await fetch(`${API_BASE}/api/library/tags`, {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                'X-QB-Request': '1',
                'Referer': window.location.href
              },
              body: JSON.stringify(buildBody())
            });
          }
        }

        if (!res.ok) {
          const txt = await res.text();
          showToast(`新建标签失败(${res.status})：${txt.slice(0, 140)}`, 'error');
          return;
        }
        const data = await res.json();
        if (data.revision) tagCatalogueRevision = data.revision;

        // 后端 create_tag 返回的是整份目录（{ok, operation_id, revision, catalogue:{tags:[…]}}），
        // 不是单个标签对象。所以要从 catalogue 里按名字把新标签捞出来 ——
        // 早先按 data.after.tag 取，拿到 undefined，标签建出来了却贴不到题上。
        const catalogueTags = (data.catalogue && Array.isArray(data.catalogue.tags))
          ? data.catalogue.tags
          : null;
        let created = null;
        if (catalogueTags) {
          created = catalogueTags.find(t => t.name === name) || null;
          if (created) {
            // 目录整体换掉：这样新标签的拼音、别名、层级一次到位，
            // 后面再搜它也能搜到（只 push 单个对象会漏掉后端算的 pinyin）。
            tagCatalogue = catalogueTags.map(t => ({
              id: t.id,
              name: t.name,
              kind: t.kind,
              description: t.description || '',
              color: t.color || '',
              aliases: t.aliases || [],
              levels: t.levels || [],
              active: t.active !== false,
              favorite: Boolean(t.favorite),
              parent_ids: t.parent_ids || [],
              child_ids: t.child_ids || [],
              count: t.count || 0,
              direct_count: t.direct_count || 0,
              subtree_count: t.subtree_count || 0,
              pinyin: t.pinyin || '',
              initials: t.initials || '',
              search_keys: t.search_keys || [],
              isPinned: Boolean(t.favorite)
            }));
            tagGroupsData.forEach(g => { g.tags = []; });
            tagCatalogue.forEach(t => {
              const kindMap = { knowledge: 0, method: 1, source: 2, legacy: 2, custom: 2 };
              const group = tagGroupsData[kindMap[t.kind] ?? 0] || tagGroupsData[0];
              group.tags.push({
                id: t.id,
                name: t.name,
                color: group.color,
                useCount: t.count || 0,
                isPinned: Boolean(t.favorite)
              });
            });
          }
        }
        if (!created || !created.id) {
          showToast('新建标签没有返回标签编号，请刷新后重试', 'error');
          return;
        }
        const ok = await assignTagsToQuestion(activeQ, [created.id], []);
        if (ok) {
          showToast(`已新建并贴上标签「${created.name}」`, 'success');
          const input = document.getElementById('tagAutocompleteInput');
          if (input) input.value = '';
          hideTagSuggestDropdown();
        }
      } catch (e) {
        showToast('新建标签失败：' + e.message, 'error');
      }
    }

    /** 绿条优先：已经用上下键落到某一条时，就贴那一条，不要退回输入框里的原文。 */
    function pickTagSuggestTarget(query, matches, highlight) {
      const list = Array.isArray(matches) ? matches : [];
      const index = Number(highlight);
      if (index >= 0 && list[index] && list[index].id) {
        return { kind: 'match', tag: list[index] };
      }
      const q = String(query || '').trim().toLowerCase();
      const exact = q ? list.find(item => String(item.name || '').trim().toLowerCase() === q) : null;
      if (exact && exact.id) return { kind: 'match', tag: exact };
      const name = String(query || '').trim();
      if (name) return { kind: 'create', name: name };
      return { kind: 'none' };
    }

    /** Enter：绿条优先，其次精确匹配，最后才按输入新建。 */
    async function commitTagSuggest() {
      const input = document.getElementById('tagAutocompleteInput');
      if (!input) return;
      const query = (input.value || '').trim();
      const picked = pickTagSuggestTarget(query, tagSuggestMatches, tagSuggestHighlight);
      if (picked.kind === 'none') { hideTagSuggestDropdown(); return; }
      if (picked.kind === 'match') {
        if (picked.tag._alreadyApplied) { showToast('该题已有此标签', 'info'); return; }
        input.value = '';
        hideTagSuggestDropdown();
        await addTagToCurrent(picked.tag.id);
        openTagCompose({ keepValue: false });
        return;
      }
      await createTagAndApply(picked.name);
      openTagCompose({ keepValue: false });
    }

    /** 给联想框绑事件（只绑一次）。 */
    function bindTagAutocomplete() {
      if (tagSuggestBound) return;
      const input = document.getElementById('tagAutocompleteInput');
      const box = document.getElementById('tagSuggestDropdown');
      if (!input || !box) return;
      tagSuggestBound = true;

      input.addEventListener('input', () => {
        tagSuggestHighlight = -1;
        renderTagSuggestDropdown();
      });
      input.addEventListener('focus', () => {
        tagSuggestHighlight = -1;
        renderTagSuggestDropdown();
      });
      input.addEventListener('keydown', async (evt) => {
        if (evt.key === 'ArrowDown') {
          evt.preventDefault();
          moveTagSuggestHighlight(1);
          return;
        }
        if (evt.key === 'ArrowUp') {
          evt.preventDefault();
          moveTagSuggestHighlight(-1);
          return;
        }
        if (evt.key === 'Enter') {
          evt.preventDefault();
          await commitTagSuggest();
          return;
        }
        if (evt.key === 'Escape') {
          evt.preventDefault();
          closeTagCompose();
          return;
        }
      });
      box.addEventListener('mouseover', (evt) => {
        const item = evt.target.closest('[data-tag-index]');
        if (!item || !box.contains(item)) return;
        const index = Number(item.getAttribute('data-tag-index'));
        if (!Number.isFinite(index) || index === tagSuggestHighlight) return;
        tagSuggestHighlight = index;
        renderTagSuggestDropdown();
      });
      // 点下拉项：用 mousedown 抢在 blur 之前，并按按钮上的标签编号贴，不按输入框原文。
      box.addEventListener('mousedown', async (evt) => {
        const createBtn = evt.target.closest('[data-tag-create]');
        const item = evt.target.closest('[data-tag-id]');
        if (!createBtn && !item) return;
        evt.preventDefault();
        if (createBtn) {
          await createTagAndApply(createBtn.getAttribute('data-tag-create'));
          openTagCompose({ keepValue: false });
          return;
        }
        const tagId = item.getAttribute('data-tag-id');
        const tag = tagSuggestMatches.find(entry => String(entry.id) === String(tagId))
          || tagCatalogue.find(entry => String(entry.id) === String(tagId));
        if (!tag) return;
        if (tag._alreadyApplied) { showToast('该题已有此标签', 'info'); return; }
        input.value = '';
        hideTagSuggestDropdown();
        await addTagToCurrent(tag.id);
        openTagCompose({ keepValue: false });
      });
      input.addEventListener('blur', () => {
        // 延后关闭，给点击下拉项留出时间；空内容则收起回「+」态
        setTimeout(() => {
          hideTagSuggestDropdown();
          const still = document.getElementById('tagAutocompleteInput');
          if (!still) return;
          if (document.activeElement === still) return;
          if (String(still.value || '').trim()) return;
          closeTagCompose({ silent: true });
        }, 160);
      });
    }

    function openTagCompose(opts) {
      tagComposeOpen = true;
      const wrap = document.getElementById('tagAutocompleteWrap');
      const addBtn = document.getElementById('eagleTagAddBtn');
      const input = document.getElementById('tagAutocompleteInput');
      if (wrap) wrap.classList.remove('hidden');
      if (addBtn) addBtn.classList.add('hidden');
      if (!input) return;
      if (!(opts && opts.keepValue)) input.value = '';
      if (wrap && typeof wrap.scrollIntoView === 'function') {
        try { wrap.scrollIntoView({ block: 'nearest' }); } catch (err) {}
      }
      input.focus();
      if (!(opts && opts.keepValue)) input.select();
      tagSuggestHighlight = -1;
      renderTagSuggestDropdown();
    }

    function closeTagCompose(opts) {
      tagComposeOpen = false;
      const wrap = document.getElementById('tagAutocompleteWrap');
      const addBtn = document.getElementById('eagleTagAddBtn');
      const input = document.getElementById('tagAutocompleteInput');
      hideTagSuggestDropdown();
      if (input) {
        input.value = '';
        try { input.blur(); } catch (err) {}
      }
      if (wrap) wrap.classList.add('hidden');
      if (addBtn) addBtn.classList.remove('hidden');
      if (!(opts && opts.silent) && typeof renderRightInspector === 'function') {
        // 仅同步 + 按钮显隐时不必整栏重绘；这里轻量处理即可
      }
    }

    /** 聚焦联想框（右键菜单「关联/修改标签」与 T 快捷键都走这里）。 */
    function focusTagAutocompleteInput() {
      openTagCompose();
    }

    function applySmartFolder(key) {
      filterState.paperId = '';
      filterState.paperName = '';
      sortAndRenderPapers();

      document.querySelectorAll('.sf-item').forEach(el => {
        el.className = 'sf-item flex items-center justify-between px-2.5 py-1.5 rounded-md text-slate-600 hover:bg-slate-100 transition-colors cursor-pointer text-xs';
      });

      filterState.smartFilter = (key === 'all') ? '' : key;
      if (key === 'favorites' || key === 'onenote') {
        folderTreeState.activeId = 'smart:' + key;
      } else if (folderTreeState.activeId && folderTreeState.activeId.startsWith('smart:')) {
        folderTreeState.activeId = '';
      }

      if (key === 'all') {
        document.getElementById('sf_all')?.classList.add('bg-emerald-50', 'text-emerald-900', 'font-semibold');
        resetAllFilters();
      } else {
        document.getElementById(`sf_${key}`)?.classList.add('bg-emerald-50', 'text-emerald-900', 'font-semibold');
        renderFolderTree();
        updateFavoritesBadge();
        applyFilters();
      }
    }

    function filterByChapter(chapName) {
      document.querySelectorAll('.chap-item').forEach(el => el.classList.remove('bg-emerald-50', 'text-emerald-900', 'font-semibold'));
      const chapMap = {
        '函数与导数': 'chap_func',
        '立体几何': 'chap_geo',
        '圆锥曲线': 'chap_conic'
      };
      const el = document.getElementById(chapMap[chapName]);
      if (el) el.classList.add('bg-emerald-50', 'text-emerald-900', 'font-semibold');

      filterState.chapter = chapName;
      applyFilters();
    }

    // ================= Eagle 式统一文件夹树（用户文件夹 + 嵌套智能文件夹 + 题库目录） =================
    function readExpandedFolderNodes() {
      let set = null;
      try {
        const raw = localStorage.getItem('eagle_folder_tree_expanded');
        if (raw) {
          const arr = JSON.parse(raw);
          if (Array.isArray(arr)) set = new Set(arr);
        }
      } catch (e) {}
      if (!set) {
        set = new Set(['all', 'section:folders', 'group:papers', 'group:books', 'section:custom', 'section:tags']);
      }
      // 迁移旧版默认收起缓存（含 section:userfolders / section:library 或缺少迁移标记时自动展开关键文件夹分组）
      let migratedFlag = '';
      try { migratedFlag = localStorage.getItem('eagle_folder_tree_migrated_v2') || ''; } catch (e) {}
      if (set.has('section:userfolders') || set.has('section:library') || migratedFlag !== '1') {
        ['section:folders', 'group:papers', 'group:books', 'section:custom', 'section:tags'].forEach(k => set.add(k));
        try {
          localStorage.setItem('eagle_folder_tree_migrated_v2', '1');
          localStorage.setItem('eagle_folder_tree_expanded', JSON.stringify(Array.from(set)));
        } catch (e) {}
      }
      return set;
    }

    function writeExpandedFolderNodes() {
      try {
        localStorage.setItem('eagle_folder_tree_expanded', JSON.stringify(Array.from(folderTreeState.expanded)));
      } catch (e) {}
    }

    /**
     * 自动展开指定文件夹节点及其全部祖先节点，确保左侧目录树可见
     * @param {string} nodeId 树节点 ID
     */
    function expandFolderAncestors(nodeId) {
      if (!nodeId) return;
      folderTreeState.expanded.add('section:folders');
      if (nodeId.startsWith('paper:') || nodeId.startsWith('book:')) {
        let cur = nodeId;
        const visited = new Set();
        while (cur && !visited.has(cur)) {
          visited.add(cur);
          if (cur === 'section:folders') break;
          if (cur === 'group:papers' || cur === 'group:books') {
            folderTreeState.expanded.add(cur);
            break;
          }
          if (cur.startsWith('paper:') || cur.startsWith('book:')) {
            folderTreeState.expanded.add(cur);
            if (typeof getEffectiveDocParentId === 'function') {
              const docId = cur.slice(cur.indexOf(':') + 1);
              const doc = (typeof papersData !== 'undefined' ? papersData : []).find(p => String(p.id) === docId);
              const mtype = doc ? (doc.materialType || 'exam') : (cur.startsWith('book:') ? 'book' : 'exam');
              cur = getEffectiveDocParentId(docId, mtype);
              continue;
            }
            folderTreeState.expanded.add(cur.startsWith('paper:') ? 'group:papers' : 'group:books');
            break;
          }
          folderTreeState.expanded.add('userfolder:' + cur);
          const item = readUserFolders().find(x => x.id === cur);
          cur = item ? (item.parentId || null) : null;
        }
      } else if (nodeId.startsWith('bookchap:')) {
        const parts = nodeId.split(':');
        if (parts[1]) {
          expandFolderAncestors('book:' + parts[1]);
        }
        folderTreeState.expanded.add(nodeId);
      } else if (nodeId.startsWith('booksec:')) {
        const parts = nodeId.split(':');
        if (parts[1]) {
          expandFolderAncestors('book:' + parts[1]);
          if (parts[2]) folderTreeState.expanded.add('bookchap:' + parts[1] + ':' + parts[2]);
        }
      } else if (nodeId.startsWith('userfolder:')) {
        const list = readUserFolders();
        const byId = new Map(list.map(x => [x.id, x]));
        let curId = nodeId.slice('userfolder:'.length);
        const visited = new Set();
        while (curId && !visited.has(curId)) {
          visited.add(curId);
          if (curId === 'section:folders') break;
          if (curId === 'group:papers' || curId === 'group:books') {
            folderTreeState.expanded.add(curId);
            break;
          }
          if (curId.startsWith('paper:') || curId.startsWith('book:')) {
            folderTreeState.expanded.add(curId);
            if (typeof getEffectiveDocParentId === 'function') {
              const docId = curId.slice(curId.indexOf(':') + 1);
              const doc = (typeof papersData !== 'undefined' ? papersData : []).find(p => String(p.id) === docId);
              const mtype = doc ? (doc.materialType || 'exam') : (curId.startsWith('book:') ? 'book' : 'exam');
              curId = getEffectiveDocParentId(docId, mtype, list);
              continue;
            }
            folderTreeState.expanded.add(curId.startsWith('paper:') ? 'group:papers' : 'group:books');
            break;
          }
          folderTreeState.expanded.add('userfolder:' + curId);
          const item = byId.get(curId);
          curId = item ? (item.parentId || null) : null;
        }
      } else if (nodeId.startsWith('tag:') || nodeId === 'group:knowledge' || nodeId === 'group:method' || nodeId === 'section:tags') {
        folderTreeState.expanded.add('section:tags');
        if (nodeId === 'group:knowledge' || nodeId === 'group:method') {
          folderTreeState.expanded.add(nodeId);
        } else if (nodeId.startsWith('tag:')) {
          const tagId = nodeId.slice(4);
          const byId = new Map(tagCatalogue.map(t => [String(t.id), t]));
          const walkParents = (id, seen) => {
            if (!id || seen.has(id)) return;
            seen.add(id);
            folderTreeState.expanded.add('tag:' + id);
            const tag = byId.get(String(id));
            if (!tag) return;
            folderTreeState.expanded.add(tag.kind === 'method' ? 'group:method' : 'group:knowledge');
            (tag.parent_ids || []).forEach(pid => walkParents(pid, seen));
          };
          walkParents(tagId, new Set());
        }
      }
      writeExpandedFolderNodes();
    }

    const folderTreeState = {
      expanded: readExpandedFolderNodes(),
      activeId: 'all',
      search: ''
    };
    const folderNodeRegistry = new Map();
    const folderParentRegistry = new Map();
    const USER_FOLDERS_STORAGE_KEY = 'eagle_user_folders_v1';
    const EAGLE_DOC_FOLDER_OVERRIDES_KEY = 'eagle_doc_folder_overrides_v1';
    const EAGLE_DOC_PLACEMENTS_KEY = 'eagle_doc_placements_v1';
    const EAGLE_CUSTOM_TREE_DOCS_KEY = 'eagle_custom_tree_docs_v1';
    const CUSTOM_SMART_FOLDERS_STORAGE_KEY = 'eagle_custom_smart_folders';
    const EAGLE_TRASH_STORAGE_KEY = 'eagle_trash_v1';
    const EAGLE_PAPER_TRASH_QIDS_KEY = 'eagle_paper_trash_qids_v1';
    let folderPickerState = null;
    let activeRecycleTab = 'all';
    let deleteConfirmState = null;
    let libraryTrashCache = {
      archivedPapers: [],
      withdrawnQuestions: [],
      counts: { papers: 0, questions: 0 },
      loaded: false,
      // 明细（10 份资料 + 445 道下架题，真库实测 331 KB）是不是真的读过了。
      // 首屏只要徽标上的一个数字，明细等回收站面板真打开了再拉。
      detailLoaded: false,
      // 读失败时的话要看得见。静默失败时面板装作是空的，
      // 用户以为没删过东西，其实请求当场就被守卫拦下了。
      error: ''
    };

    function folderIconFor(nodeId, hasChildren) {
      return (hasChildren && folderTreeState.expanded.has(nodeId)) ? '📂' : '📁';
    }

    function isSystemFolderParentId(parentId) {
      const pid = String(parentId || '');
      return pid === 'group:papers' || pid === 'group:books' || pid.startsWith('paper:') || pid.startsWith('book:');
    }

    function isActiveSystemFolderParentId(parentId) {
      const pid = String(parentId || '');
      if (pid === 'group:papers' || pid === 'group:books') return true;
      if (pid.startsWith('paper:') || pid.startsWith('book:')) {
        const docId = pid.slice(pid.indexOf(':') + 1);
        return papersData.some(p => p.id === docId && (p.published || 0) > 0);
      }
      return false;
    }

    function buildQuestionTagIndexMap() {
      const idxMap = new Map();
      for (let i = 0; i < questionsData.length; i++) {
        const q = questionsData[i];
        const tags = q && Array.isArray(q.tags) ? q.tags : [];
        for (const t of tags) {
          if (!t || t.needsReview || !t.id) continue;
          const tid = String(t.id);
          let arr = idxMap.get(tid);
          if (!arr) {
            arr = [];
            idxMap.set(tid, arr);
          }
          arr.push(i);
        }
      }
      return idxMap;
    }

    /** 统计某组标签下「去重后的正式题数」（不含 needsReview；对齐目录 subtree_count）。 */
    function countQuestionsForTagIdSet(tagIds, prebuiltTagIndexMap = null) {
      if (!Array.isArray(tagIds) || !tagIds.length) return 0;
      if (prebuiltTagIndexMap) {
        if (tagIds.length === 1) {
          const hit = prebuiltTagIndexMap.get(String(tagIds[0]));
          return hit ? hit.length : 0;
        }
        const seenIdx = new Set();
        for (const id of tagIds) {
          const list = prebuiltTagIndexMap.get(String(id));
          if (!list) continue;
          for (const idx of list) seenIdx.add(idx);
        }
        return seenIdx.size;
      }
      const set = new Set(tagIds.map(String).filter(Boolean));
      if (!set.size) return 0;
      let n = 0;
      for (const q of questionsData) {
        const tags = q && Array.isArray(q.tags) ? q.tags : [];
        if (tags.some(t => t && !t.needsReview && set.has(String(t.id)))) n += 1;
      }
      return n;
    }

    /** @param {{ includeEmpty?: boolean, tagIndexMap?: Map }} [opts] includeEmpty：主树标签区要显示零题标签，便于建层级 */
    function buildTagTreeNodes(kind, opts) {
      const includeEmpty = !!(opts && opts.includeEmpty);
      const tagIndexMap = (opts && opts.tagIndexMap)
        || (typeof buildQuestionTagIndexMap === 'function' ? buildQuestionTagIndexMap() : null);
      const pool = tagCatalogue.filter(t => t.kind === kind && t.active !== false);
      if (!pool.length) return [];
      const byId = new Map(pool.map(t => [String(t.id), t]));
      const childMap = new Map();
      pool.forEach(t => {
        const parents = (t.parent_ids || []).map(String).filter(pid => byId.has(pid));
        if (!parents.length) {
          if (!childMap.has('__root__')) childMap.set('__root__', []);
          childMap.get('__root__').push(t);
        } else {
          parents.forEach(pid => {
            if (!childMap.has(pid)) childMap.set(pid, []);
            childMap.get(pid).push(t);
          });
        }
      });

      // 先收集每个节点的子孙 id（含自己），计数用去重题数，禁止把子节点 count 相加（多父级会翻倍）
      const descendantCache = new Map();
      const collectDesc = (tagId) => {
        const key = String(tagId);
        if (descendantCache.has(key)) return descendantCache.get(key);
        const out = [key];
        (childMap.get(key) || []).forEach(child => {
          out.push.apply(out, collectDesc(child.id));
        });
        // 同一题挂多个子孙时 id 会重复，后面用 Set 去重
        const uniq = Array.from(new Set(out));
        descendantCache.set(key, uniq);
        return uniq;
      };

      const questionsReady = Array.isArray(questionsData) && questionsData.length > 0;
      const sectionMode = resolveFolderSortMode('section:tags');
      const groupMode = getExplicitFolderSortMode('group:' + kind) || sectionMode;
      const build = (t, parentMode = groupMode) => {
        const tid = String(t.id);
        const tagMode = getExplicitFolderSortMode('tag:' + tid) || parentMode;
        const kids = sortFolderTreeNodes(
          (childMap.get(tid) || []).map(child => build(child, tagMode)).filter(Boolean),
          tagMode
        );
        const descIds = collectDesc(tid);
        // 目录投影 subtree_count = 点选浏览能刷出的题数；题库已加载时再与本机列表对齐取大，避免投影滞后
        const apiCount = Math.max(t.subtree_count || 0, t.count || 0, t.direct_count || 0);
        const liveCount = questionsReady ? countQuestionsForTagIdSet(descIds, tagIndexMap) : 0;
        const count = Math.max(apiCount, liveCount);
        if (!count && !includeEmpty) return null;
        return {
          id: 'tag:' + tid,
          type: 'tag',
          label: t.name,
          icon: kind === 'method' ? '\u{1F9E9}' : '\u{1F3F7}',
          tagId: tid,
          tagKind: kind,
          count,
          // 无 created_at 时时间排序会退回按名称，与文件夹缺时间字段时行为一致
          createdAtMs: 0,
          createdLabel: '',
          children: kids
        };
      };
      return sortFolderTreeNodes(
        (childMap.get('__root__') || []).map(rootTag => build(rootTag, groupMode)).filter(Boolean),
        groupMode
      );
    }

    const knowledgePanelState = {
      mode: 'tree', // tree | freq
      search: '',
      methodsCollapsed: true
    };

    function setKnowledgePanelMode(mode) {
      knowledgePanelState.mode = mode === 'freq' ? 'freq' : 'tree';
      const treeBtn = document.getElementById('knowledgeModeTree');
      const freqBtn = document.getElementById('knowledgeModeFreq');
      if (treeBtn && freqBtn) {
        const isTree = knowledgePanelState.mode === 'tree';
        treeBtn.setAttribute('aria-selected', isTree ? 'true' : 'false');
        freqBtn.setAttribute('aria-selected', isTree ? 'false' : 'true');
        treeBtn.className = isTree
          ? 'px-1.5 py-0.5 rounded text-[10px] font-semibold text-emerald-800 bg-white shadow-xs cursor-pointer'
          : 'px-1.5 py-0.5 rounded text-[10px] font-medium text-slate-500 hover:text-slate-700 cursor-pointer';
        freqBtn.className = !isTree
          ? 'px-1.5 py-0.5 rounded text-[10px] font-semibold text-emerald-800 bg-white shadow-xs cursor-pointer'
          : 'px-1.5 py-0.5 rounded text-[10px] font-medium text-slate-500 hover:text-slate-700 cursor-pointer';
      }
      renderKnowledgePanel();
    }

    function handleKnowledgeSearch(val) {
      knowledgePanelState.search = (val || '').trim().toLowerCase();
      renderKnowledgePanel();
    }

    function toggleKnowledgeMethodsSection() {
      knowledgePanelState.methodsCollapsed = !knowledgePanelState.methodsCollapsed;
      renderKnowledgePanel();
    }

    function registerKnowledgeTagNodes(nodes) {
      const walk = (n) => {
        if (!n) return;
        folderNodeRegistry.set(n.id, n);
        (n.children || []).forEach(walk);
      };
      (nodes || []).forEach(walk);
    }

    function knowledgeNodeMatchesSearch(node, kw) {
      if (!kw) return true;
      if (String(node.label || '').toLowerCase().includes(kw)) return true;
      const tag = tagCatalogue.find(t => t.id === node.tagId);
      if (tag && matchTagByQuery(tag, kw)) return true;
      return (node.children || []).some(c => knowledgeNodeMatchesSearch(c, kw));
    }

    function renderKnowledgeTreeNode(node, depth, kw) {
      if (!knowledgeNodeMatchesSearch(node, kw)) return '';
      folderNodeRegistry.set(node.id, node);
      const hasKids = !!(node.children && node.children.length);
      const isExpanded = kw ? true : folderTreeState.expanded.has(node.id);
      const isActive = folderTreeState.activeId === node.id;
      const safeNodeId = escapeInlineJsArg(node.id);
      const isMethod = node.tagKind === 'method';
      let kidsHtml = '';
      if (hasKids && (isExpanded || kw)) {
        const kidParts = node.children.map(c => renderKnowledgeTreeNode(c, depth + 1, kw)).filter(Boolean);
        if (kidParts.length) {
          kidsHtml = '<div class="ml-2 border-l border-slate-100 pl-0.5 space-y-0.5" data-ftree-kids="' + escapeHtml(node.id) + '">' + kidParts.join('') + '</div>';
        }
      }
      const arrow = hasKids
        ? '<span onclick="event.stopPropagation(); toggleFolderNode(\'' + safeNodeId + '\')" class="w-3 h-3 inline-flex items-center justify-center text-slate-400 hover:text-slate-700 cursor-pointer select-none shrink-0">' + (isExpanded ? '▾' : '▸') + '</span>'
        : '<span class="w-3 inline-block shrink-0"></span>';
      const countCls = isActive
        ? (isMethod ? 'text-violet-700' : 'text-emerald-700')
        : (node.count ? 'text-slate-400' : 'text-slate-300');
      const rowCls = isActive
        ? (isMethod ? 'bg-violet-50 text-violet-900 font-semibold' : 'bg-emerald-50 text-emerald-900 font-semibold')
        : 'text-slate-600 hover:bg-slate-100';
      return '<div id="ftree-' + escapeHtml(node.id) + '" class="flex items-center justify-between rounded-md px-1 py-0.5 transition-colors ' + rowCls + '" style="padding-left:' + (2 + depth * 10) + 'px"' +
        ' oncontextmenu="handleFolderTreeContextMenu(event, \'' + safeNodeId + '\')">' +
        '<div class="flex items-center gap-0.5 min-w-0 cursor-pointer flex-1" onclick="applyFolderNode(\'' + safeNodeId + '\')">' +
        arrow +
        '<span class="text-[10px] shrink-0 opacity-80">' + node.icon + '</span>' +
        '<span class="truncate text-[11px]">' + escapeHtml(node.label) + '</span>' +
        '</div>' +
        '<span class="font-mono text-[10px] shrink-0 ml-1 ' + countCls + '">' + (node.count || 0) + '</span>' +
        '</div>' + kidsHtml;
    }

    function renderKnowledgeFreqChips(kind, kw) {
      const pool = tagCatalogue.filter(t => t.kind === kind && t.active !== false);
      const scored = pool.map(t => {
        const count = t.count || t.subtree_count || 0;
        return { tag: t, count, rank: (t.favorite ? 0 : 1) + (count ? 0 : 2) };
      }).filter(item => !kw || matchTagByQuery(item.tag, kw));
      scored.sort((a, b) => {
        if (a.rank !== b.rank) return a.rank - b.rank;
        if (a.count !== b.count) return b.count - a.count;
        return String(a.tag.name || '').localeCompare(String(b.tag.name || ''), 'zh-CN');
      });
      const list = scored.slice(0, kw ? 60 : 36);
      if (!list.length) return '<div class="text-[10px] text-slate-400 px-1 py-1">暂无常用' + (kind === 'method' ? '方法' : '考点') + '</div>';
      const chipTone = kind === 'method'
        ? 'border-violet-200 bg-violet-50 text-violet-800 hover:bg-violet-100'
        : 'border-emerald-200 bg-emerald-50 text-emerald-800 hover:bg-emerald-100';
      const activeTone = kind === 'method'
        ? 'border-violet-400 bg-violet-100 text-violet-950 ring-1 ring-violet-300'
        : 'border-emerald-400 bg-emerald-100 text-emerald-950 ring-1 ring-emerald-300';
      return '<div class="flex flex-wrap gap-1 px-0.5">' + list.map(item => {
        const nodeId = 'tag:' + item.tag.id;
        const isActive = folderTreeState.activeId === nodeId;
        return '<button type="button" onclick="applyFolderNode(\'' + escapeInlineJsArg(nodeId) + '\')" class="inline-flex items-center gap-1 max-w-full px-1.5 py-0.5 rounded-md border text-[10px] font-medium cursor-pointer transition-colors ' +
          (isActive ? activeTone : chipTone) + '" title="' + escapeHtml(item.tag.name) + '">' +
          '<span class="truncate">' + escapeHtml(item.tag.name) + '</span>' +
          '<span class="font-mono opacity-70 shrink-0">' + item.count + '</span>' +
          '</button>';
      }).join('') + '</div>';
    }

    /** 标签已并入主文件夹树；侧栏底栏已撤，此函数保留为空操作以免旧调用报错。 */
    function renderKnowledgePanel() {
      return;
    }

    /** 兼容旧调用：Eagle 侧栏不再提供标签地图入口，改走 ≡ 菜单的标签管理中心。 */
    function openTagMapFromTree(tagId) {
      hideEagleContextMenu();
      openTagManagerModal();
      void tagId;
    }

    function promptCreateTreeTag(parentId, kindHint) {
      hideEagleContextMenu();
      let kind = kindHint;
      if (!kind && parentId) {
        const parent = tagCatalogue.find(t => String(t.id) === String(parentId));
        kind = parent ? parent.kind : '';
      }
      if (!kind) {
        const pick = window.prompt('新建标签类型：输入「知识点」或「方法」', '知识点');
        if (pick === null) return;
        const raw = String(pick || '').trim();
        kind = (raw === '方法' || raw === '解题方法' || raw === 'method') ? 'method' : 'knowledge';
      }
      if (kind !== 'method' && kind !== 'knowledge') kind = 'knowledge';
      const name = window.prompt(parentId ? '子标签名称：' : '顶级标签名称：', '');
      if (!name || !String(name).trim()) return;
      const payload = {
        action: 'create_tag',
        name: String(name).trim(),
        kind,
        levels: ['高中'],
        aliases: [],
        description: '',
        color: '',
        parent_ids: parentId ? [parentId] : [],
        related_method_ids: []
      };
      mutateCatalogue(payload).then(ok => {
        if (!ok) return;
        showToast('已新建标签「' + String(name).trim() + '」', 'success');
        if (parentId) {
          folderTreeState.expanded.add('section:tags');
          folderTreeState.expanded.add(kind === 'method' ? 'group:method' : 'group:knowledge');
          folderTreeState.expanded.add('tag:' + parentId);
          writeExpandedFolderNodes();
          renderFolderTree();
        }
      });
    }

    async function promptAddParentForTag(tagId) {
      hideEagleContextMenu();
      const tag = tagCatalogue.find(t => String(t.id) === String(tagId));
      if (!tag) { showToast('标签不存在，请刷新后重试', 'error'); return; }
      const name = window.prompt('额外挂到哪个父标签下？（输入完整名称，同类型）', '');
      if (!name || !String(name).trim()) return;
      const parent = tagCatalogue.find(t =>
        t.kind === tag.kind && t.active !== false && String(t.name) === String(name).trim()
      );
      if (!parent) { showToast('找不到同类型父标签「' + String(name).trim() + '」', 'error'); return; }
      if (String(parent.id) === String(tagId)) { showToast('不能把自己设为父级', 'error'); return; }
      if ((tag.parent_ids || []).map(String).includes(String(parent.id))) {
        showToast('已经挂在该父级下', 'info');
        return;
      }
      const ok = await mutateCatalogue({
        action: 'add_parent',
        tag_id: tagId,
        parent_id: parent.id
      });
      if (ok) showToast('已增加父级「' + parent.name + '」（可撤销）', 'success');
    }

    async function confirmDeleteTreeTag(tagId) {
      hideEagleContextMenu();
      const tag = tagCatalogue.find(t => String(t.id) === String(tagId));
      if (!tag) { showToast('标签不存在，请刷新后重试', 'error'); return; }
      try {
        const impactRes = await fetch(
          `${API_BASE}/api/library/tags/impact?action=delete_tag&tag_id=${encodeURIComponent(tagId)}`,
          { headers: { 'X-QB-Request': '1', 'Referer': window.location.href } }
        );
        if (!impactRes.ok) {
          const txt = await impactRes.text();
          showToast(`无法预览删除影响(${impactRes.status})：${txt.slice(0, 120)}`, 'error');
          return;
        }
        const impact = await impactRes.json();
        const qCount = impact.question_count || 0;
        const hCount = impact.historical_count || 0;
        const okConfirm = window.confirm(
          `删除标签「${tag.name}」？\n当前正式题 ${qCount} 道、历史 ${hCount} 道会失去此标签。\n此操作可撤销。`
        );
        if (!okConfirm) return;
        const ok = await mutateCatalogue({
          action: 'delete_tag',
          tag_id: tagId,
          impact_token: impact.token,
          confirmed: true,
          revision: typeof impact.revision === 'number' ? impact.revision : tagCatalogueRevision
        });
        if (ok) showToast('已删除标签「' + tag.name + '」（可撤销）', 'success');
      } catch (e) {
        showToast('删除失败：' + e.message, 'error');
      }
    }

    function isTagDescendantOf(ancestorId, maybeDescendantId) {
      if (!ancestorId || !maybeDescendantId) return false;
      if (String(ancestorId) === String(maybeDescendantId)) return true;
      const byId = new Map(tagCatalogue.map(t => [String(t.id), t]));
      const queue = [String(ancestorId)];
      const visited = new Set();
      while (queue.length) {
        const cur = queue.shift();
        if (visited.has(cur)) continue;
        visited.add(cur);
        const node = byId.get(cur);
        for (const cid of (node && node.child_ids) || []) {
          const id = String(cid);
          if (id === String(maybeDescendantId)) return true;
          queue.push(id);
        }
      }
      return false;
    }

    async function assignTagToQuestions(tagId, qids) {
      const ids = Array.from(new Set((qids || []).map(String))).filter(Boolean);
      if (!tagId || !ids.length) return false;
      const tag = tagCatalogue.find(t => String(t.id) === String(tagId));
      if (!tag) { showToast('标签不存在，请刷新后重试', 'error'); return false; }
      const expected = {};
      const missing = [];
      ids.forEach(id => {
        const q = questionsData.find(x => String(x.id) === id);
        if (!q) { missing.push(id); return; }
        expected[id] = typeof q.tagRevision === 'number' ? q.tagRevision : 0;
      });
      if (missing.length) {
        showToast('有题目未加载到前端，请刷新后重试', 'error');
        return false;
      }
      const payload = {
        publication_ids: ids,
        add: [String(tagId)],
        remove: [],
        scopes: { [String(tagId)]: { whole: true } },
        expected_revisions: expected,
        request_id: makeRequestId('eagle-tag-drop')
      };
      try {
        const res = await fetch(`${API_BASE}/api/library/tags/assignments/batch`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-QB-Request': '1',
            'Referer': window.location.href
          },
          body: JSON.stringify(payload)
        });
        if (!res.ok) {
          const txt = await res.text();
          showToast(`贴标失败(${res.status})：${txt.slice(0, 140)}`, 'error');
          return false;
        }
        const data = await res.json().catch(() => ({}));
        const revisions = data.revisions || {};
        for (const id of ids) {
          const q = questionsData.find(x => String(x.id) === id);
          if (!q) continue;
          if (typeof revisions[id] === 'number') q.tagRevision = revisions[id];
          await refreshQuestionFromServer(q);
        }
        await reloadTagCatalogue();
        renderRightInspector();
        applyFilters();
        renderFolderTree();
        showToast(`已给 ${ids.length} 道题贴上「${tag.name}」（可撤销）`, 'success');
        return true;
      } catch (e) {
        showToast('贴标失败：' + e.message, 'error');
        return false;
      }
    }

    async function reparentTagByDrop(tagId, toParentId, addOnly) {
      if (!tagId || !toParentId || String(tagId) === String(toParentId)) return false;
      if (isTagDescendantOf(tagId, toParentId)) {
        showToast('不能把父标签拖进自己的子标签里', 'error');
        return false;
      }
      const tag = tagCatalogue.find(t => String(t.id) === String(tagId));
      const parent = tagCatalogue.find(t => String(t.id) === String(toParentId));
      if (!tag || !parent) { showToast('标签不存在，请刷新后重试', 'error'); return false; }
      if (tag.kind !== parent.kind) {
        showToast('只能挂到同类型标签下（知识点 / 方法）', 'error');
        return false;
      }
      if (addOnly) {
        if ((tag.parent_ids || []).map(String).includes(String(toParentId))) {
          showToast('已经挂在该父级下', 'info');
          return true;
        }
        const ok = await mutateCatalogue({
          action: 'add_parent',
          tag_id: tagId,
          parent_id: toParentId
        });
        if (ok) showToast('已增加父级「' + parent.name + '」（多父级，可撤销）', 'success');
        return ok;
      }
      const parents = (tag.parent_ids || []).map(String);
      if (parents.includes(String(toParentId)) && parents.length === 1) {
        showToast('已在该父级下', 'info');
        return true;
      }
      if (!parents.length) {
        const ok = await mutateCatalogue({
          action: 'set_parents',
          tag_id: tagId,
          parent_ids: [toParentId]
        });
        if (ok) showToast('已挂到「' + parent.name + '」下（可撤销）', 'success');
        return ok;
      }
      const ok = await mutateCatalogue({
        action: 'move_parent',
        tag_id: tagId,
        from_parent_id: parents[0],
        to_parent_id: toParentId
      });
      if (ok) showToast('已改归属到「' + parent.name + '」（可撤销）', 'success');
      return ok;
    }

    /** 统一取出节点/资料的创建时间（毫秒）；缺省时尽量从 id 回填，保证时间排序可用。 */
    function folderCreatedAtMs(item) {
      if (!item) return 0;
      if (item.createdAt instanceof Date) {
        const t = item.createdAt.getTime();
        return Number.isFinite(t) ? t : 0;
      }
      const raw = item.createdAt ?? item.created_at ?? item.createdAtMs;
      if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) return raw;
      if (typeof raw === 'string' && raw.trim()) {
        const parsed = Date.parse(raw);
        if (Number.isFinite(parsed)) return parsed;
      }
      const id = String(item.id || item.folderId || '');
      const uf = id.match(/^uf_(\d+)/);
      if (uf) return Number(uf[1]) || 0;
      return 0;
    }

    function formatFolderCreatedLabel(ms) {
      if (!ms) return '创建时间未知';
      try {
        const date = new Date(ms);
        // try/catch 接不住 "Invalid Date"：new Date(坏值) 不会抛异常，只是把文本化成
        // "Invalid Date" 摆给老师看。无效就当不知道，不猜。
        if (Number.isNaN(date.getTime())) return '创建时间未知';
        return date.toLocaleString('zh-CN', { hour12: false });
      } catch (e) {
        return '创建时间未知';
      }
    }

    const ZH_NUM_DIGITS = {
      '零': 0, '〇': 0, '一': 1, '二': 2, '两': 2, '三': 3, '四': 4,
      '五': 5, '六': 6, '七': 7, '八': 8, '九': 9
    };
    const ZH_NUM_UNITS = { '十': 10, '百': 100, '千': 1000 };

    /**
     * 解析常见中文数字（零至九千九百九十九），无法识别时返回 null
     * @param {string} raw 中文数字串
     * @returns {number|null} 对应整数或 null
     */
    function parseChineseNumeral(raw) {
      const s = String(raw || '').trim();
      if (!s) return null;
      if (s === '零' || s === '〇') return 0;
      const total = 0;
      let section = 0;
      let number = 0;
      let hasAny = false;
      for (let i = 0; i < s.length; i++) {
        const ch = s[i];
        if (Object.prototype.hasOwnProperty.call(ZH_NUM_DIGITS, ch)) {
          number = ZH_NUM_DIGITS[ch];
          hasAny = true;
        } else if (Object.prototype.hasOwnProperty.call(ZH_NUM_UNITS, ch)) {
          const unit = ZH_NUM_UNITS[ch];
          hasAny = true;
          if (number === 0 && unit === 10 && total === 0 && section === 0) {
            // 处理「十」「十一」这类省略「一」的写法
            section += unit;
          } else {
            section += (number || 1) * unit;
            number = 0;
          }
        } else {
          return null;
        }
      }
      if (!hasAny) return null;
      return total + section + number;
    }

    /**
     * 将章节/讲次/题型常见中文序号规整为阿拉伯数字，便于自然排序
     * @param {string} raw 原始标题文本
     * @returns {string} 规整后的比较文本
     */
    function normalizeLabelForNaturalSort(raw) {
      let s = String(raw || '').trim();
      if (!s) return '';
      const toNum = (zh) => {
        const val = parseChineseNumeral(zh);
        return val === null ? zh : String(val);
      };
      // 1) 第X（第一讲、第十二章、第零节）
      s = s.replace(/第\s*([零〇一二两三四五六七八九十百千]+)/g, (_, zh) => '第' + toNum(zh));
      // 2) 括号/句首独立中文序号：（一）、(二)、一、...
      s = s.replace(/(^|[\s(（【[])([零〇一二三四五六七八九十百千]+)(?=[、.．:：\s)）】\]])/g, (_, pre, zh) => pre + toNum(zh));
      // 3) 专题/单元/必修等前缀 + 中文数字（专题一、必修二）
      s = s.replace(/(选择性必修|必修|选修|专题|单元|模块|部分|篇|章|节|讲|课|卷|册|步|关|例|题|组|类|型|级|轮|期|版)\s*([零〇一二两三四五六七八九十百千]+)/g, (_, kw, zh) => kw + toNum(zh));
      // 4) 中文数字 + 单位后缀（一讲、十章、二次函数）
      s = s.replace(/([零〇一二两三四五六七八九十百千]+)(?=(?:讲|章|节|课|篇|单元|部分|册|卷|题|问|步|关|组|类|次))/g, (_, zh) => toNum(zh));
      // 5) 上/中/下 册/篇/卷
      s = s.replace(/([上中下])(?=[册篇卷])/g, (_, pos) => (pos === '上' ? '1' : pos === '中' ? '2' : '3'));
      return s;
    }

    /**
     * 中文+数字自然序比较（支持 1 < 2 < 10、1.2 < 1.10、第一讲 < 第二讲 < 第十讲）
     * @param {string} a 标签 A
     * @param {string} b 标签 B
     * @returns {number} 比较结果
     */
    function compareNaturalZhLabels(a, b) {
      const sa = String(a || '').trim();
      const sb = String(b || '').trim();
      const isPlaceholder = (txt) => !txt || txt === '（未标注小节）' || txt === '其他小节';
      const pa = isPlaceholder(sa);
      const pb = isPlaceholder(sb);
      if (pa !== pb) return pa ? 1 : -1;
      const na = normalizeLabelForNaturalSort(sa);
      const nb = normalizeLabelForNaturalSort(sb);
      return na.localeCompare(nb, 'zh-CN', { numeric: true, sensitivity: 'base' })
        || sa.localeCompare(sb, 'zh-CN', { numeric: true });
    }

    /** 试卷 / 教材 / 自建夹共用同一套排序键（时间 / 名称 / 题量 / 手动）。 */
    function compareFolderTreeNodes(a, b, mode = currentPaperSort) {
      if (mode === 'manual') {
        const ao = Number(a.sortOrder);
        const bo = Number(b.sortOrder);
        const aHas = Number.isFinite(ao);
        const bHas = Number.isFinite(bo);
        if (aHas && bHas && ao !== bo) return ao - bo;
        if (aHas !== bHas) return aHas ? -1 : 1;
        return (a.createdAtMs || 0) - (b.createdAtMs || 0)
          || compareNaturalZhLabels(a.label, b.label);
      }
      if (mode === 'time_desc') {
        return (b.createdAtMs || 0) - (a.createdAtMs || 0)
          || compareNaturalZhLabels(a.label, b.label);
      }
      if (mode === 'time_asc') {
        return (a.createdAtMs || 0) - (b.createdAtMs || 0)
          || compareNaturalZhLabels(a.label, b.label);
      }
      if (mode === 'count_desc') {
        return (b.count || 0) - (a.count || 0)
          || compareNaturalZhLabels(a.label, b.label);
      }
      return compareNaturalZhLabels(a.label, b.label)
        || (b.createdAtMs || 0) - (a.createdAtMs || 0);
    }

    function sortFolderTreeNodes(nodes, mode = currentPaperSort) {
      const list = Array.isArray(nodes) ? nodes.slice() : [];
      list.sort((a, b) => compareFolderTreeNodes(a, b, mode));
      return list;
    }

    function buildPaperTreeNodes(inheritedMode = null, opts = null) {
      const list = papersData.filter(p => (p.published || 0) > 0 && (p.materialType || 'exam') !== 'book');
      const preloaded = opts && opts._preloaded;
      const overrides = (preloaded && preloaded.overrides) || readDocFolderOverrides();
      const foldersList = (preloaded && preloaded.foldersList) || readUserFolders();
      const placements = (preloaded && preloaded.placements)
        || (typeof readDocPlacements === 'function' ? readDocPlacements() : {});
      const papersMode = inheritedMode || resolveFolderSortMode('group:papers', resolveFolderSortMode('section:folders'));
      const targetParent = (opts && opts.targetParent) ? String(opts.targetParent) : 'group:papers';
      const includeAll = !!(opts && opts.includeAllPapers);
      const nodes = [];
      list.forEach(p => {
        if (!includeAll && typeof getEffectiveDocParentId === 'function') {
          const eff = getEffectiveDocParentId(p.id, 'exam', foldersList, placements);
          if (eff !== targetParent) return;
        }
        const nodeId = 'paper:' + p.id;
        const paperMode = getExplicitFolderSortMode(nodeId) || papersMode;
        const attached = buildUserFolderTreeNodesForParent(nodeId, paperMode);
        const childDocs = typeof buildPlacedDocTreeNodesForParent === 'function'
          ? buildPlacedDocTreeNodesForParent(nodeId, paperMode, { overrides, foldersList, placements, chaptersAssigned: !!(preloaded && preloaded.chaptersAssigned) })
          : [];
        const children = sortFolderTreeNodes(attached.concat(childDocs), paperMode);
        const docSet = collectDocFolderQuestionIds(p.id, overrides, foldersList);
        const ov = overrides[String(p.id)] || { added: [], removed: [] };
        const delta = (Array.isArray(ov.added) ? ov.added.length : 0) - (Array.isArray(ov.removed) ? ov.removed.length : 0);
        const adjustedPublished = Math.max(0, Number(p.published || 0) + delta);
        const count = Math.max(adjustedPublished, docSet.size);
        const createdAtMs = folderCreatedAtMs(p);
        const placement = placements[String(p.id)];
        const sortRaw = placement ? Number(placement.sortOrder) : NaN;
        nodes.push({
          id: nodeId,
          type: 'paper',
          label: p.name,
          icon: folderIconFor(nodeId, children.length > 0),
          paperId: p.id,
          count,
          createdAtMs,
          createdLabel: formatFolderCreatedLabel(createdAtMs),
          sortOrder: Number.isFinite(sortRaw) ? sortRaw : undefined,
          children
        });
      });
      return sortFolderTreeNodes(nodes, papersMode);
    }

    // ================= 通用嵌套树辅助（循环检测 / 子树收集） =================
    const MAX_FOLDER_DEPTH = 8;

    function readDocPlacements(opts) {
      try {
        const key = (typeof EAGLE_DOC_PLACEMENTS_KEY === 'string') ? EAGLE_DOC_PLACEMENTS_KEY : 'eagle_doc_placements_v1';
        const raw = localStorage.getItem(key) || '';
        const cache = readDocPlacements._cache || (readDocPlacements._cache = { raw: null, value: null });
        let out = (cache.raw === raw && cache.value) ? cache.value : null;
        if (!out) {
          const obj = raw ? JSON.parse(raw) : {};
          out = {};
          if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
            Object.keys(obj).forEach(k => {
              const entry = obj[k];
              if (!entry || typeof entry !== 'object') return;
              let pid = entry.parentId ? String(entry.parentId).trim() : null;
              if (pid && pid.startsWith('userfolder:')) pid = pid.slice('userfolder:'.length) || null;
              if (pid === '__root__' || pid === 'root') pid = 'section:folders';
              if (pid === 'default' || pid === '') pid = null;
              const sortRaw = Number(entry.sortOrder);
              const cleaned = { parentId: pid };
              if (Number.isFinite(sortRaw)) cleaned.sortOrder = sortRaw;
              if (cleaned.parentId !== null || Number.isFinite(cleaned.sortOrder)) {
                out[String(k)] = cleaned;
              }
            });
          }
          cache.raw = raw;
          cache.value = out;
        }
        if (opts && opts._cached === true) return out;
        const copy = {};
        Object.keys(out).forEach(k => { copy[k] = { ...out[k] }; });
        return copy;
      } catch (e) { return {}; }
    }

    function readDocPlacementsCached() {
      return typeof readDocPlacements === 'function' ? readDocPlacements({ _cached: true }) : {};
    }

    function writeDocPlacements(mapObj) {
      try {
        const key = (typeof EAGLE_DOC_PLACEMENTS_KEY === 'string') ? EAGLE_DOC_PLACEMENTS_KEY : 'eagle_doc_placements_v1';
        localStorage.setItem(key, JSON.stringify(mapObj || {}));
      } catch (e) {}
      if (typeof readDocPlacements === 'function') readDocPlacements._cache = null;
      if (typeof scheduleFoldersSync === 'function') scheduleFoldersSync();
    }

    function readCustomTreeDocs() {
      try {
        const key = (typeof EAGLE_CUSTOM_TREE_DOCS_KEY === 'string') ? EAGLE_CUSTOM_TREE_DOCS_KEY : 'eagle_custom_tree_docs_v1';
        const raw = localStorage.getItem(key);
        const arr = raw ? JSON.parse(raw) : [];
        if (!Array.isArray(arr)) return [];
        return Array.from(new Set(arr.map(x => String(x || '').trim()).filter(Boolean)));
      } catch (e) { return []; }
    }

    function writeCustomTreeDocs(list) {
      try {
        const key = (typeof EAGLE_CUSTOM_TREE_DOCS_KEY === 'string') ? EAGLE_CUSTOM_TREE_DOCS_KEY : 'eagle_custom_tree_docs_v1';
        const clean = Array.from(new Set((list || []).map(x => String(x || '').trim()).filter(Boolean)));
        localStorage.setItem(key, JSON.stringify(clean));
      } catch (e) {}
      if (typeof scheduleFoldersSync === 'function') scheduleFoldersSync();
    }

    function isCustomTreeDoc(docId) {
      if (!docId) return false;
      return readCustomTreeDocs().includes(String(docId));
    }

    function toggleDocCustomTree(docId) {
      if (!docId) return false;
      const key = String(docId);
      const list = readCustomTreeDocs();
      const currently = list.includes(key);
      const doc = (typeof papersData !== 'undefined' ? papersData : []).find(p => String(p.id) === key);
      const label = doc ? doc.name : key;
      const undoToken = beginFolderUndo((currently ? '恢复自动章节目录：' : '启用自定义自由目录：') + label);
      const next = currently ? list.filter(x => x !== key) : list.concat([key]);
      writeCustomTreeDocs(next);
      commitFolderUndo(undoToken, true);
      if (typeof renderFolderTree === 'function') renderFolderTree();
      if (typeof renderRightInspector === 'function') renderRightInspector();
      if (typeof showToast === 'function') {
        showToast(
          currently
            ? `已为「${label}」恢复自动章节目录（Ctrl+Z 撤销）`
            : `已为「${label}」启用自定义自由目录（Ctrl+Z 撤销）`,
          'success'
        );
      }
      return !currently;
    }

    function getEffectiveDocParentId(docId, materialType, preloadedFolders, preloadedPlacements) {
      const defaultParent = (materialType === 'book') ? 'group:books' : 'group:papers';
      if (!docId) return defaultParent;
      const placements = preloadedPlacements || readDocPlacements();
      const entry = placements[String(docId)];
      const rawPid = entry && entry.parentId ? String(entry.parentId).trim() : '';
      if (!rawPid) return defaultParent;
      if (rawPid === '__root__' || rawPid === 'root' || rawPid === 'section:folders') return 'section:folders';
      if (rawPid === 'group:papers' || rawPid === 'group:books') return rawPid;
      const cleanUf = rawPid.startsWith('userfolder:') ? rawPid.slice('userfolder:'.length) : rawPid;
      const folders = preloadedFolders || (typeof readUserFolders === 'function' ? readUserFolders() : []);
      if (folders.some(f => String(f.id) === cleanUf)) return cleanUf;
      if (rawPid.startsWith('paper:') || rawPid.startsWith('book:')) {
        const targetDocId = rawPid.slice(rawPid.indexOf(':') + 1);
        if (targetDocId && targetDocId !== String(docId)) {
          const docs = typeof papersData !== 'undefined' ? papersData : [];
          const targetDoc = docs.find(p => String(p.id) === targetDocId && (p.published || 0) > 0);
          if (targetDoc) return ((targetDoc.materialType || 'exam') === 'book' ? 'book:' : 'paper:') + targetDoc.id;
        }
      }
      return defaultParent;
    }

    /**
     * 判断 targetParentId 是否等于 sourceId 或位于 sourceId 的子孙分支中（防止移动成环）
     */
    function isFolderDescendantOrSelf(list, sourceId, targetParentId) {
      if (!sourceId || !targetParentId) return false;
      if (sourceId === targetParentId) return true;
      const byId = new Map((list || []).map(x => [x.id, x]));
      const placements = typeof readDocPlacements === 'function' ? readDocPlacements() : null;
      const docs = typeof papersData !== 'undefined' ? papersData : [];
      const visited = new Set();
      let cursor = targetParentId;
      while (cursor && !visited.has(cursor)) {
        if (cursor === sourceId) return true;
        visited.add(cursor);
        if (typeof cursor === 'string' && (cursor.startsWith('paper:') || cursor.startsWith('book:'))) {
          if (typeof getEffectiveDocParentId === 'function' && placements) {
            const docId = cursor.slice(cursor.indexOf(':') + 1);
            const doc = docs.find(p => String(p.id) === docId);
            const mtype = doc ? (doc.materialType || 'exam') : (cursor.startsWith('book:') ? 'book' : 'exam');
            cursor = getEffectiveDocParentId(docId, mtype, list, placements);
            continue;
          }
          break;
        }
        if (cursor === 'section:folders' || cursor === 'group:papers' || cursor === 'group:books') {
          break;
        }
        const node = byId.get(cursor);
        cursor = node ? (node.parentId || null) : null;
      }
      return false;
    }

    /**
     * 计算指定节点在文件夹树中的所在层级（0 表示顶层分段根，1..8 对应第 1..8 层）
     * @param {string|null} parentId 父节点 ID 或前缀树节点 ID
     * @param {Array} [list] 可选文件夹数组
     * @param {boolean} [isCustom=false] 是否为智能文件夹树
     * @returns {number} 当前节点所在层数（0..8+）
     */
    function getFolderParentDepth(parentId, list, isCustom = false) {
      if (!parentId || parentId === '__root__' || parentId === 'section:folders' || parentId === 'section:custom') {
        return 0;
      }
      let rawId = String(parentId);
      if (rawId.startsWith('userfolder:')) rawId = rawId.slice('userfolder:'.length);
      else if (rawId.startsWith('custom:')) rawId = rawId.slice('custom:'.length);

      if (!isCustom) {
        if (rawId === 'group:papers' || rawId === 'group:books') return 1;
        if (rawId.startsWith('bookchap:')) return 3;
        if (rawId.startsWith('booksec:')) return 4;
      }

      const items = list || (isCustom ? readCustomSmartFolders() : readUserFolders());
      const byId = new Map(items.map(x => [x.id, x]));
      const placements = (!isCustom && typeof readDocPlacements === 'function') ? readDocPlacements() : null;
      const docs = (!isCustom && typeof papersData !== 'undefined') ? papersData : [];
      let depth = 0;
      let curId = rawId;
      const visited = new Set();
      while (curId && !visited.has(curId)) {
        visited.add(curId);
        if (!isCustom) {
          if (curId === 'section:folders') return depth;
          if (curId === 'group:papers' || curId === 'group:books') return depth + 1;
          if (curId.startsWith('bookchap:')) return depth + 3;
          if (curId.startsWith('booksec:')) return depth + 4;
          if (curId.startsWith('paper:') || curId.startsWith('book:')) {
            depth += 1;
            if (typeof getEffectiveDocParentId === 'function' && placements) {
              const docId = curId.slice(curId.indexOf(':') + 1);
              const doc = docs.find(p => String(p.id) === docId);
              const mtype = doc ? (doc.materialType || 'exam') : (curId.startsWith('book:') ? 'book' : 'exam');
              curId = getEffectiveDocParentId(docId, mtype, items, placements);
              continue;
            }
            return depth + 1;
          }
        }
        const item = byId.get(curId);
        if (!item) break;
        depth += 1;
        curId = item.parentId || null;
      }
      return depth;
    }

    /**
     * 计算指定文件夹子树的最大高度（叶节点自身为 1）
     * @param {Array} list 文件夹数组
     * @param {string} folderId 文件夹 ID（或 paper:/book: 节点 ID）
     * @param {boolean} [isCustom=false] 是否为智能文件夹树
     * @returns {number} 子树高度（>= 1）
     */
    function getFolderSubtreeHeight(list, folderId, isCustom = false) {
      if (!folderId) return 0;
      const childrenByParent = new Map();
      (list || []).forEach(item => {
        const pid = item.parentId || null;
        if (!childrenByParent.has(pid)) childrenByParent.set(pid, []);
        childrenByParent.get(pid).push(item.id);
      });
      if (!isCustom && typeof getEffectiveDocParentId === 'function' && typeof papersData !== 'undefined') {
        const placements = typeof readDocPlacements === 'function' ? readDocPlacements() : {};
        papersData.forEach(p => {
          if (!p || (p.published || 0) <= 0) return;
          const mtype = p.materialType || 'exam';
          const eff = getEffectiveDocParentId(p.id, mtype, list, placements);
          const docNodeId = (mtype === 'book' ? 'book:' : 'paper:') + p.id;
          if (!childrenByParent.has(eff)) childrenByParent.set(eff, []);
          childrenByParent.get(eff).push(docNodeId);
        });
      }
      const visited = new Set();
      const walk = (id) => {
        if (!id || visited.has(id)) return 0;
        visited.add(id);
        const kids = childrenByParent.get(id) || [];
        let maxChild = 0;
        kids.forEach(kid => {
          maxChild = Math.max(maxChild, walk(kid));
        });
        return 1 + maxChild;
      };
      return Math.max(1, walk(folderId));
    }

    /**
     * 判断新建或移动后的文件夹树深度是否仍在 MAX_FOLDER_DEPTH (8 层) 以内
     * @param {Array} list 文件夹数组
     * @param {string|null} folderId 待移动文件夹 ID；为 null 时按新建 1 个子夹计算
     * @param {string|null} targetParentId 目标父节点 ID
     * @param {boolean} [isCustom=false] 是否为智能文件夹
     * @returns {boolean} 是否符合 8 层上限
     */
    function canPlaceFolderUnderParent(list, folderId, targetParentId, isCustom = false) {
      const parentDepth = getFolderParentDepth(targetParentId, list, isCustom);
      const subtreeHeight = folderId ? getFolderSubtreeHeight(list, folderId, isCustom) : 1;
      return parentDepth + subtreeHeight <= MAX_FOLDER_DEPTH;
    }

    /**
     * 查找自定义文件夹最顶层所挂载的系统父节点 ID（如 paper:<id> / book:<id> / group:papers / group:books）
     * @param {string} folderId 自定义文件夹 ID
     * @param {Array} [preloadedList] 可选预加载数组
     * @returns {string|null} 挂载的系统节点 ID 或 null
     */
    function getUserFolderRootSystemId(folderId, preloadedList) {
      const list = preloadedList || readUserFolders();
      const byId = new Map(list.map(x => [x.id, x]));
      let curId = folderId;
      const visited = new Set();
      while (curId && !visited.has(curId)) {
        visited.add(curId);
        if (isSystemFolderParentId(curId)) return curId;
        const item = byId.get(curId);
        if (!item) return null;
        curId = item.parentId || null;
      }
      return null;
    }

    /**
     * 获取自定义文件夹的完整层级路径（供右栏悬停 tooltip 展示）
     * @param {string} folderId 自定义文件夹 ID
     * @param {Array} [preloadedList] 可选预加载数组
     * @returns {string} 用 " / " 拼接的完整路径
     */
    function getUserFolderFullPath(folderId, preloadedList) {
      const list = preloadedList || readUserFolders();
      const byId = new Map(list.map(x => [x.id, x]));
      const placements = typeof readDocPlacements === 'function' ? readDocPlacements() : null;
      const docs = typeof papersData !== 'undefined' ? papersData : [];
      const names = [];
      let curId = folderId;
      let topSystemId = null;
      const visited = new Set();
      while (curId && !visited.has(curId)) {
        visited.add(curId);
        if (curId === 'section:folders') break;
        if (curId === 'group:papers' || curId === 'group:books') {
          topSystemId = curId;
          break;
        }
        if (curId.startsWith('paper:') || curId.startsWith('book:')) {
          const docId = curId.slice(curId.indexOf(':') + 1);
          const doc = docs.find(p => String(p.id) === String(docId));
          const isBook = curId.startsWith('book:');
          const docLabel = doc
            ? (isBook ? parseTextbookTitle(doc.name || doc.filename).label : doc.name)
            : docId;
          if (typeof getEffectiveDocParentId === 'function' && placements) {
            const effParent = getEffectiveDocParentId(docId, isBook ? 'book' : 'exam', list, placements);
            if (effParent === 'group:papers' || effParent === 'group:books') {
              names.unshift(docLabel);
              topSystemId = effParent;
              break;
            }
            names.unshift(docLabel);
            curId = effParent;
            continue;
          }
          topSystemId = curId;
          break;
        }
        const item = byId.get(curId);
        if (!item) break;
        names.unshift(item.name);
        curId = item.parentId || null;
      }
      let prefix = ['文件夹'];
      if (topSystemId === 'group:papers') {
        prefix = ['试卷'];
      } else if (topSystemId === 'group:books') {
        prefix = ['教材版本'];
      } else if (topSystemId && topSystemId.startsWith('paper:')) {
        const docId = topSystemId.slice('paper:'.length);
        const doc = docs.find(p => String(p.id) === String(docId));
        prefix = ['试卷', doc ? doc.name : docId];
      } else if (topSystemId && topSystemId.startsWith('book:')) {
        const docId = topSystemId.slice('book:'.length);
        const doc = docs.find(p => String(p.id) === String(docId));
        const bookLabel = doc ? parseTextbookTitle(doc.name || doc.filename).label : docId;
        prefix = ['教材版本', bookLabel];
      }
      return prefix.concat(names).join(' / ');
    }

    /**
     * 收集指定节点及其全部子孙节点的 ID 集合
     */
    function collectFolderSubtreeIds(list, rootId) {
      const result = new Set();
      if (!rootId) return result;
      const childrenByParent = new Map();
      (list || []).forEach(item => {
        const pid = item.parentId || null;
        if (!childrenByParent.has(pid)) childrenByParent.set(pid, []);
        childrenByParent.get(pid).push(item.id);
      });
      const stack = [rootId];
      while (stack.length) {
        const cur = stack.pop();
        if (result.has(cur)) continue;
        result.add(cur);
        const kids = childrenByParent.get(cur) || [];
        kids.forEach(k => stack.push(k));
      }
      return result;
    }

    // ================= 试卷 / 教材文件夹增删映射与我的文件夹统一操作 =================
    function readDocFolderOverrides(opts) {
      try {
        const key = (typeof EAGLE_DOC_FOLDER_OVERRIDES_KEY === 'string')
          ? EAGLE_DOC_FOLDER_OVERRIDES_KEY
          : 'eagle_doc_folder_overrides_v1';
        const raw = localStorage.getItem(key) || '';
        const cache = readDocFolderOverrides._cache || (readDocFolderOverrides._cache = { raw: null, value: null });
        let out = (cache.raw === raw && cache.value) ? cache.value : null;
        if (!out) {
          const obj = raw ? JSON.parse(raw) : {};
          out = {};
          if (obj && typeof obj === 'object') {
            Object.keys(obj).forEach(k => {
              const entry = obj[k];
              if (entry && typeof entry === 'object') {
                const cleanedSections = {};
                if (entry.sections && typeof entry.sections === 'object') {
                  Object.keys(entry.sections).forEach(qid => {
                    const meta = entry.sections[qid];
                    if (meta && typeof meta === 'object') {
                      cleanedSections[String(qid)] = { ...meta };
                    }
                  });
                }
                const added = Array.isArray(entry.added) ? Array.from(new Set(entry.added.map(String))) : [];
                const removed = Array.isArray(entry.removed) ? Array.from(new Set(entry.removed.map(String))) : [];
                const item = {
                  added,
                  removed,
                  _addedSet: new Set(added),
                  _removedSet: new Set(removed)
                };
                if (Object.keys(cleanedSections).length) {
                  item.sections = cleanedSections;
                }
                out[String(k)] = item;
              }
            });
          }
          cache.raw = raw;
          cache.value = out;
        }
        if (opts && opts._cached === true) return out;
        const copyMap = {};
        Object.keys(out).forEach(k => {
          const e = out[k];
          const copy = { added: e.added.slice(), removed: e.removed.slice() };
          if (e.sections) {
            copy.sections = {};
            Object.keys(e.sections).forEach(qid => { copy.sections[qid] = { ...e.sections[qid] }; });
          }
          copyMap[k] = copy;
        });
        return copyMap;
      } catch (e) { return {}; }
    }

    function readDocFolderOverridesCached() {
      return typeof readDocFolderOverrides === 'function' ? readDocFolderOverrides({ _cached: true }) : {};
    }

    function writeDocFolderOverrides(mapObj) {
      try { localStorage.setItem(EAGLE_DOC_FOLDER_OVERRIDES_KEY, JSON.stringify(mapObj || {})); } catch (e) {}
      if (typeof readDocFolderOverrides === 'function') readDocFolderOverrides._cache = null;
      if (typeof scheduleFoldersSync === 'function') scheduleFoldersSync();
    }

    // ================= 文件夹整理撤销 / 重做（Ctrl+Z / Ctrl+Y） =================
    // Eagle 前端走 localStorage + sync，后端 sync 不记 history，所以本机自建检查点。
    const FOLDER_UNDO_LIMIT = 40;
    const folderOrganizeUndoStack = [];
    let folderOrganizeRedoStack = [];
    let _suppressFolderUndoCapture = false;

    function cloneFolderJson(value) {
      try { return JSON.parse(JSON.stringify(value)); } catch (e) { return value; }
    }

    function snapshotFolderWorkspace() {
      return {
        user_folders: cloneFolderJson(typeof readUserFolders === 'function' ? readUserFolders() : []),
        doc_overrides: cloneFolderJson(typeof readDocFolderOverrides === 'function' ? readDocFolderOverrides() : {}),
        doc_placements: cloneFolderJson(typeof readDocPlacements === 'function' ? readDocPlacements() : {}),
        custom_tree_docs: cloneFolderJson(typeof readCustomTreeDocs === 'function' ? readCustomTreeDocs() : []),
        smart_folders: cloneFolderJson(typeof readCustomSmartFolders === 'function' ? readCustomSmartFolders() : []),
        sort_modes: cloneFolderJson(typeof readFolderSortModes === 'function' ? readFolderSortModes() : {}),
        paper_sort_mode: currentPaperSort || 'time_desc',
        trash: cloneFolderJson(typeof readLocalTrash === 'function' ? readLocalTrash() : { folders: [], smartFolders: [], questions: [] })
      };
    }

    function beginFolderUndo(label) {
      if (_suppressFolderUndoCapture) return null;
      return {
        label: String(label || '整理操作'),
        before: snapshotFolderWorkspace(),
        at: Date.now()
      };
    }

    function commitFolderUndo(token, changed) {
      if (_suppressFolderUndoCapture || !token || !changed) return;
      folderOrganizeUndoStack.push(token);
      if (folderOrganizeUndoStack.length > FOLDER_UNDO_LIMIT) {
        folderOrganizeUndoStack.splice(0, folderOrganizeUndoStack.length - FOLDER_UNDO_LIMIT);
      }
      folderOrganizeRedoStack = [];
    }

    function restoreFolderWorkspace(snap) {
      if (!snap || typeof snap !== 'object') return false;
      _suppressFolderUndoCapture = true;
      const prevSyncSuppress = _suppressFoldersSync;
      _suppressFoldersSync = true;
      try {
        if (typeof writeUserFolders === 'function') writeUserFolders(cloneFolderJson(snap.user_folders || []));
        if (typeof writeCustomSmartFolders === 'function') writeCustomSmartFolders(cloneFolderJson(snap.smart_folders || []));
        if (typeof writeDocFolderOverrides === 'function') writeDocFolderOverrides(cloneFolderJson(snap.doc_overrides || {}));
        if (typeof writeDocPlacements === 'function' && snap.doc_placements) writeDocPlacements(cloneFolderJson(snap.doc_placements));
        if (typeof writeCustomTreeDocs === 'function' && Array.isArray(snap.custom_tree_docs)) writeCustomTreeDocs(cloneFolderJson(snap.custom_tree_docs));
        if (typeof writeLocalTrash === 'function' && snap.trash) writeLocalTrash(cloneFolderJson(snap.trash));
        folderSortModes = cloneFolderJson(snap.sort_modes || {});
        try { localStorage.setItem(FOLDER_SORT_MODES_STORAGE_KEY, JSON.stringify(folderSortModes)); } catch (e) {}
        currentPaperSort = (snap.paper_sort_mode && VALID_FOLDER_SORT_MODES.has(snap.paper_sort_mode))
          ? snap.paper_sort_mode
          : 'time_desc';
        try { localStorage.setItem('paper_sort_mode', currentPaperSort); } catch (e) {}
      } finally {
        _suppressFoldersSync = prevSyncSuppress;
        _suppressFolderUndoCapture = false;
      }
      if (typeof scheduleFoldersSync === 'function') scheduleFoldersSync();
      if (typeof renderFolderTree === 'function') renderFolderTree();
      if (typeof sortAndRenderPapers === 'function') sortAndRenderPapers(currentPaperSort);
      if (typeof renderRightInspector === 'function') renderRightInspector();
      if (typeof applyFilters === 'function') applyFilters();
      return true;
    }

    function undoLastFolderOrganizeAction() {
      const entry = folderOrganizeUndoStack.pop();
      if (!entry) {
        showToast('没有可撤销的整理操作', 'info');
        return false;
      }
      const current = snapshotFolderWorkspace();
      folderOrganizeRedoStack.push({ label: entry.label, before: current, at: Date.now() });
      restoreFolderWorkspace(entry.before);
      showToast('已撤销：' + entry.label, 'success');
      return true;
    }

    function redoLastFolderOrganizeAction() {
      const entry = folderOrganizeRedoStack.pop();
      if (!entry) {
        showToast('没有可重做的整理操作', 'info');
        return false;
      }
      const current = snapshotFolderWorkspace();
      folderOrganizeUndoStack.push({ label: entry.label, before: current, at: Date.now() });
      restoreFolderWorkspace(entry.before);
      showToast('已重做：' + entry.label, 'success');
      return true;
    }

    /**
     * 判断试题是否属于指定试卷或教材文件夹（结合原始 documentId 与手动增删映射）
     * @param {Object} q 试题对象
     * @param {string} docId 资料（试卷或教材）ID
     * @param {Object} [preloadedOverrides] 可选预加载映射
     * @returns {boolean} 是否属于该文件夹
     */
    function isQuestionInDocFolder(q, docId, preloadedOverrides) {
      if (!q || !docId) return false;
      const overrides = preloadedOverrides
        || (typeof readDocFolderOverridesCached === 'function' ? readDocFolderOverridesCached() : readDocFolderOverrides());
      const ov = overrides[String(docId)];
      const qidStr = String(q.id);
      if (ov) {
        if (ov._addedSet ? ov._addedSet.has(qidStr) : (Array.isArray(ov.added) && ov.added.includes(qidStr))) return true;
        if (ov._removedSet ? ov._removedSet.has(qidStr) : (Array.isArray(ov.removed) && ov.removed.includes(qidStr))) return false;
      }
      return String(q.documentId || '') === String(docId);
    }

    /**
     * 汇总挂载在指定系统父节点（如 paper:<id> / book:<id>）下的全部自定义子文件夹题目 ID
     * @param {string} parentKey 系统父节点 ID
     * @param {Array} [preloadedFolders] 可选预加载用户文件夹数组
     * @returns {Set<string>} 去重后的题目 ID 集合
     */
    function collectMountedSubfolderQuestionIds(parentKey, preloadedFolders, _visited) {
      const list = preloadedFolders || readUserFolders();
      const qset = new Set();
      if (!parentKey || !list.length) return qset;
      list.forEach(item => {
        if (item.parentId === parentKey) {
          const subSet = collectUserFolderQuestionIds(item.id, list, _visited);
          subSet.forEach(qid => qset.add(String(qid)));
        }
      });
      return qset;
    }

    /**
     * 汇总资料文件夹（试卷/教材）直属及挂载子文件夹下的去重题目 ID 集合
     * @param {string} docId 资料 ID
     * @param {Object} [preloadedOverrides] 可选预加载映射
     * @param {Array} [preloadedFolders] 可选预加载用户文件夹数组
     * @returns {Set<string>} 去重后的题目 ID 集合
     */
    function collectDocFolderQuestionIds(docId, preloadedOverrides, preloadedFolders, _visited) {
      const overrides = preloadedOverrides || readDocFolderOverrides();
      const foldersList = preloadedFolders || readUserFolders();
      const qset = new Set();
      if (!docId) return qset;
      const key = String(docId);
      const visited = _visited || new Set();
      if (visited.has('doc:' + key)) return qset;
      visited.add('doc:' + key);
      questionsData.forEach(q => {
        if (isQuestionInDocFolder(q, key, overrides)) qset.add(String(q.id));
      });
      const ov = overrides[key];
      if (ov && Array.isArray(ov.added)) {
        ov.added.forEach(qid => qset.add(String(qid)));
      }
      collectMountedSubfolderQuestionIds('paper:' + key, foldersList, visited).forEach(qid => qset.add(qid));
      collectMountedSubfolderQuestionIds('book:' + key, foldersList, visited).forEach(qid => qset.add(qid));
      if (typeof getEffectiveDocParentId === 'function' && typeof papersData !== 'undefined') {
        const placements = typeof readDocPlacements === 'function' ? readDocPlacements() : {};
        papersData.forEach(p => {
          if (!p || (p.published || 0) <= 0 || String(p.id) === key) return;
          const eff = getEffectiveDocParentId(p.id, p.materialType || 'exam', foldersList, placements);
          if (eff === ('paper:' + key) || eff === ('book:' + key)) {
            collectDocFolderQuestionIds(p.id, overrides, foldersList, visited).forEach(qid => qset.add(qid));
          }
        });
      }
      return qset;
    }

    /**
     * 将试题从试卷/教材文件夹中移出（不删除正式题库中的原始试题，仅记录脱离该文件夹）
     * @param {string[]} qids 试题 ID 列表
     * @param {string} docId 资料 ID
     * @returns {number} 实际移出条数
     */
    function removeQuestionsFromDocFolder(qids, docId) {
      hideEagleContextMenu();
      const ids = Array.from(new Set((qids || []).map(String))).filter(Boolean);
      if (!ids.length || !docId) return 0;
      const overrides = readDocFolderOverrides();
      const key = String(docId);
      const cur = overrides[key] || { added: [], removed: [] };
      const addedSet = new Set(cur.added || []);
      const removedSet = new Set(cur.removed || []);
      const sectionsMap = (cur.sections && typeof cur.sections === 'object') ? { ...cur.sections } : {};
      let changed = 0;
      ids.forEach(qid => {
        const q = questionsData.find(x => String(x.id) === qid);
        const wasIn = q ? isQuestionInDocFolder(q, key, overrides) : addedSet.has(qid);
        if (addedSet.delete(qid)) changed++;
        if (sectionsMap[qid]) {
          delete sectionsMap[qid];
          changed++;
        }
        if (q && String(q.documentId || '') === key && !removedSet.has(qid)) {
          removedSet.add(qid);
          changed++;
        } else if (!q && wasIn && !removedSet.has(qid)) {
          removedSet.add(qid);
          changed++;
        }
      });
      if (!addedSet.size && !removedSet.size && !Object.keys(sectionsMap).length) delete overrides[key];
      else {
        const nextEntry = { added: Array.from(addedSet), removed: Array.from(removedSet) };
        if (Object.keys(sectionsMap).length) nextEntry.sections = sectionsMap;
        overrides[key] = nextEntry;
      }
      writeDocFolderOverrides(overrides);
      if (changed > 0) {
        renderFolderTree();
        renderRightInspector();
        if (filterState.paperId === key || (filterState.folderPaperIds || []).includes(key) || filterState.smartFilter === 'uncategorized') {
          applyFilters();
        }
        const p = papersData.find(x => String(x.id) === key);
        const label = p
          ? ((p.materialType || 'exam') === 'book' ? parseTextbookTitle(p.name || p.filename).label : p.name)
          : '该文件夹';
        showToast(`已从「${label}」移出 ${ids.length} 道试题`, 'info');
      }
      return changed;
    }

    /**
     * 统一将试题放入目标文件夹（支持自定义文件夹 ID、userfolder:<id>、paper:<id>、book:<id>）
     * @param {string[]} qids 试题 ID 列表
     * @param {string} targetId 目标文件夹标识
     * @returns {number} 实际新增归档数
     */
    function addQuestionsToFolderTarget(qids, targetId) {
      const ids = Array.from(new Set((qids || []).map(String))).filter(Boolean);
      const tid = String(targetId || '').trim();
      if (!ids.length || !tid) return 0;

      if (tid.startsWith('bookchap:') || tid.startsWith('booksec:')) {
        let meta = (typeof folderPickerNodeMeta !== 'undefined' && folderPickerNodeMeta) ? folderPickerNodeMeta.get(tid) : null;
        if (!meta) {
          const parts = tid.split(':');
          if (parts[1]) {
            const rawCk = parts[2] || 'none';
            const chNo = (rawCk !== 'none' && Number.isFinite(Number(rawCk))) ? Number(rawCk) : null;
            meta = {
              id: tid,
              type: tid.startsWith('booksec:') ? 'booksection' : 'bookchapter',
              paperId: parts[1],
              chapterKey: rawCk,
              chapterNo: chNo,
              chapterGroupName: '',
              sectionName: '',
              sectionMatchMode: 'exact',
              label: tid,
              pathLabel: tid
            };
          }
        }
        if (!meta || !meta.paperId) return 0;
        const key = String(meta.paperId);
        const overrides = readDocFolderOverrides();
        const cur = overrides[key] || { added: [], removed: [] };
        const addedSet = new Set(cur.added || []);
        const removedSet = new Set(cur.removed || []);
        const sectionsMap = (cur.sections && typeof cur.sections === 'object') ? { ...cur.sections } : {};
        let added = 0;
        ids.forEach(qid => {
          const q = questionsData.find(x => String(x.id) === qid);
          const alreadyIn = q ? isQuestionInDocFolder(q, key, overrides) : addedSet.has(qid);
          removedSet.delete(qid);
          if (!q || String(q.documentId || '') !== key) {
            addedSet.add(qid);
          }
          sectionsMap[qid] = {
            chapterKey: meta.chapterKey !== undefined && meta.chapterKey !== null ? String(meta.chapterKey) : 'none',
            chapterNo: meta.chapterNo !== undefined ? meta.chapterNo : null,
            chapterGroupName: String(meta.chapterGroupName || ''),
            sectionName: String(meta.sectionName || ''),
            sectionMatchMode: String(meta.sectionMatchMode || 'exact'),
            label: String(meta.label || '')
          };
          if (!alreadyIn) added++;
        });
        const label = meta.pathLabel || meta.label || '资料目录';
        const undoToken = typeof beginFolderUndo === 'function' ? beginFolderUndo(`放入「${label}」`) : null;
        const nextEntry = { added: Array.from(addedSet), removed: Array.from(removedSet) };
        if (Object.keys(sectionsMap).length) nextEntry.sections = sectionsMap;
        overrides[key] = nextEntry;
        writeDocFolderOverrides(overrides);
        if (typeof commitFolderUndo === 'function') commitFolderUndo(undoToken, true);
        try { localStorage.setItem(EAGLE_LAST_FOLDER_KEY, tid); } catch (e) {}
        renderFolderTree();
        renderRightInspector();
        if (
          filterState.paperId === key ||
          (filterState.folderPaperIds || []).includes(key) ||
          (filterState.folderSections || []).some(s => String(s.paperId) === key) ||
          filterState.smartFilter === 'uncategorized'
        ) {
          applyFilters();
        }
        showToast(`已将 ${ids.length} 道试题放入「${label}」（Ctrl+Z 撤销）`, 'success');
        return added || ids.length;
      }

      if (tid.startsWith('paper:') || tid.startsWith('book:')) {
        const docId = tid.slice(tid.indexOf(':') + 1);
        if (!docId) return 0;
        const overrides = readDocFolderOverrides();
        const key = String(docId);
        const cur = overrides[key] || { added: [], removed: [] };
        const addedSet = new Set(cur.added || []);
        const removedSet = new Set(cur.removed || []);
        const sectionsMap = (cur.sections && typeof cur.sections === 'object') ? { ...cur.sections } : {};
        let added = 0;
        ids.forEach(qid => {
          const q = questionsData.find(x => String(x.id) === qid);
          const alreadyIn = q ? isQuestionInDocFolder(q, key, overrides) : addedSet.has(qid);
          removedSet.delete(qid);
          if (!q || String(q.documentId || '') !== key) {
            addedSet.add(qid);
          }
          if (!alreadyIn) added++;
        });
        const p = papersData.find(x => String(x.id) === key);
        const label = p
          ? ((p.materialType || 'exam') === 'book' ? parseTextbookTitle(p.name || p.filename).label : p.name)
          : key;
        if (!added) {
          showToast(`所选 ${ids.length} 道试题已在「${label}」中`, 'info');
          return 0;
        }
        const undoToken = typeof beginFolderUndo === 'function' ? beginFolderUndo(`放入「${label}」`) : null;
        if (!addedSet.size && !removedSet.size && !Object.keys(sectionsMap).length) delete overrides[key];
        else {
          const nextEntry = { added: Array.from(addedSet), removed: Array.from(removedSet) };
          if (Object.keys(sectionsMap).length) nextEntry.sections = sectionsMap;
          overrides[key] = nextEntry;
        }
        writeDocFolderOverrides(overrides);
        if (typeof commitFolderUndo === 'function') commitFolderUndo(undoToken, true);
        try { localStorage.setItem(EAGLE_LAST_FOLDER_KEY, tid); } catch (e) {}
        renderFolderTree();
        renderRightInspector();
        if (filterState.paperId === key || (filterState.folderPaperIds || []).includes(key) || filterState.smartFilter === 'uncategorized') {
          applyFilters();
        }
        showToast(`已将 ${ids.length} 道试题放入「${label}」（新增 ${added} 题 · Ctrl+Z 撤销）`, 'success');
        return added;
      }

      const cleanId = tid.startsWith('userfolder:') ? tid.slice('userfolder:'.length) : tid;
      return addQuestionsToUserFolder(ids, cleanId);
    }

    // ================= 我的文件夹（用户手动建夹 + 嵌套子文件夹 + 题库归档） =================
    function readUserFolders(opts) {
      try {
        const storageKey = (typeof USER_FOLDERS_STORAGE_KEY === 'string') ? USER_FOLDERS_STORAGE_KEY : 'eagle_user_folders_v1';
        const mirrorKey = (typeof FOLDER_SORT_ORDERS_MIRROR_KEY === 'string') ? FOLDER_SORT_ORDERS_MIRROR_KEY : 'eagle_folder_sort_orders_v1';
        const raw = localStorage.getItem(storageKey) || '';
        const mirrorRaw = localStorage.getItem(mirrorKey) || '';
        const cacheKey = raw + '\0' + mirrorRaw;
        const cache = readUserFolders._cache || (readUserFolders._cache = { key: null, value: null });
        let rows = (cache.key === cacheKey && cache.value) ? cache.value : null;
        if (!rows) {
          const arr = raw ? JSON.parse(raw) : [];
          rows = [];
          if (Array.isArray(arr)) {
            rows = arr
              .filter(x => x && x.id && x.name)
              .map(x => {
                const id = String(x.id);
                let createdAt = Number(x.createdAt) || 0;
                if (!createdAt) {
                  const m = id.match(/^uf_(\d+)/);
                  createdAt = m ? Number(m[1]) || 0 : 0;
                }
                let pid = x.parentId ? String(x.parentId).trim() : null;
                if (pid && pid.startsWith('userfolder:')) {
                  pid = pid.slice('userfolder:'.length) || null;
                }
                const sortRaw = Number(x.sortOrder);
                const qids = Array.isArray(x.questionIds) ? Array.from(new Set(x.questionIds.map(String))) : [];
                const out = {
                  id,
                  name: String(x.name),
                  parentId: pid,
                  questionIds: qids,
                  _qidSet: new Set(qids),
                  createdAt
                };
                if (Number.isFinite(sortRaw)) out.sortOrder = sortRaw;
                return out;
              });
            if (typeof applyFolderSortOrdersMirror === 'function') {
              rows = applyFolderSortOrdersMirror(rows, 'user');
            }
          }
          cache.key = cacheKey;
          cache.value = rows;
        }
        if (opts && opts._cached === true) return rows;
        return rows.map(x => ({
          id: x.id,
          name: x.name,
          parentId: x.parentId,
          questionIds: x.questionIds.slice(),
          createdAt: x.createdAt,
          ...(Number.isFinite(Number(x.sortOrder)) ? { sortOrder: Number(x.sortOrder) } : {})
        }));
      } catch (e) { return []; }
    }

    function readUserFoldersCached() {
      return typeof readUserFolders === 'function' ? readUserFolders({ _cached: true }) : [];
    }

    const FOLDER_SORT_ORDERS_MIRROR_KEY = 'eagle_folder_sort_orders_v1';

    /** 旧安装包后端会剥掉 sortOrder：本机镜像兜底，避免手动排序被同步冲掉。 */
    function readFolderSortOrdersMirror() {
      try {
        const raw = localStorage.getItem(FOLDER_SORT_ORDERS_MIRROR_KEY);
        const parsed = raw ? JSON.parse(raw) : null;
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { user: {}, smart: {} };
        return {
          user: (parsed.user && typeof parsed.user === 'object' && !Array.isArray(parsed.user)) ? parsed.user : {},
          smart: (parsed.smart && typeof parsed.smart === 'object' && !Array.isArray(parsed.smart)) ? parsed.smart : {}
        };
      } catch (e) {
        return { user: {}, smart: {} };
      }
    }

    function writeFolderSortOrdersMirror(mirror) {
      try {
        localStorage.setItem(FOLDER_SORT_ORDERS_MIRROR_KEY, JSON.stringify(mirror || { user: {}, smart: {} }));
      } catch (e) {}
      if (typeof readUserFolders === 'function') readUserFolders._cache = null;
    }

    function updateFolderSortOrdersMirrorFromList(list, kind) {
      const key = kind === 'smart' ? 'smart' : 'user';
      const mirror = readFolderSortOrdersMirror();
      const prev = mirror[key] || {};
      const bucket = {};
      (list || []).forEach(f => {
        if (!f || !f.id) return;
        const id = String(f.id);
        const n = Number(f.sortOrder);
        if (Number.isFinite(n)) bucket[id] = n;
        else if (Number.isFinite(Number(prev[id]))) bucket[id] = Number(prev[id]);
      });
      mirror[key] = bucket;
      writeFolderSortOrdersMirror(mirror);
    }

    function applyFolderSortOrdersMirror(list, kind) {
      const key = kind === 'smart' ? 'smart' : 'user';
      const bucket = (readFolderSortOrdersMirror()[key]) || {};
      return (list || []).map(f => {
        if (!f || !f.id) return f;
        const n = Number(f.sortOrder);
        if (Number.isFinite(n)) return f;
        const mirrored = Number(bucket[String(f.id)]);
        if (!Number.isFinite(mirrored)) return f;
        return { ...f, sortOrder: mirrored };
      });
    }

    function writeUserFolders(list) {
      try {
        const normalized = (list || []).map(x => {
          const row = {
            ...x,
            createdAt: folderCreatedAtMs(x) || Date.now()
          };
          const sortRaw = Number(x && x.sortOrder);
          if (Number.isFinite(sortRaw)) row.sortOrder = sortRaw;
          else delete row.sortOrder;
          return row;
        });
        if (typeof updateFolderSortOrdersMirrorFromList === 'function') {
          updateFolderSortOrdersMirrorFromList(normalized, 'user');
        }
        localStorage.setItem(USER_FOLDERS_STORAGE_KEY, JSON.stringify(normalized));
      } catch (e) {}
      if (typeof readUserFolders === 'function') readUserFolders._cache = null;
      if (typeof scheduleFoldersSync === 'function') scheduleFoldersSync();
    }

    /** 同级手动排序用的父容器 key（写入 folder_sort_modes）。 */
    function folderSortParentKeyFromParentId(parentId, kind) {
      if (!parentId) return kind === 'custom' ? 'section:custom' : 'section:folders';
      if (kind === 'custom') return 'custom:' + parentId;
      if (typeof isSystemFolderParentId === 'function' && isSystemFolderParentId(parentId)) return parentId;
      return 'userfolder:' + parentId;
    }

    /** 给同级列表重写 0,10,20… 的 sortOrder。 */
    function renumberSiblingSortOrders(siblings) {
      (siblings || []).forEach((item, index) => {
        item.sortOrder = index * 10;
      });
    }

    /**
     * 按锚点 before/after 调整同级顺序；可顺带改父级（跨夹挪位）。
     * @returns {boolean} 是否改动了列表
     */
    function reorderFolderListByAnchor(list, movedId, anchorId, position, opts) {
      const isCustom = !!(opts && opts.isCustom);
      const item = (list || []).find(x => x.id === movedId);
      const anchor = (list || []).find(x => x.id === anchorId);
      if (!item || !anchor || item.id === anchor.id) return false;
      if (position !== 'before' && position !== 'after') return false;
      const newParentId = anchor.parentId || null;
      if (newParentId) {
        if (isCustom) {
          if (!(list || []).some(x => x.id === newParentId)) return false;
          if (isFolderDescendantOrSelf(list, movedId, newParentId)) return false;
        } else {
          if (!isValidUserFolderParent(list, newParentId)) return false;
          if (!isSystemFolderParentId(newParentId) && isFolderDescendantOrSelf(list, movedId, newParentId)) {
            return false;
          }
        }
      }
      if (!canPlaceFolderUnderParent(list, movedId, newParentId, isCustom)) return false;
      item.parentId = newParentId;
      const siblings = (list || []).filter(f => (f.parentId || null) === (newParentId || null));
      siblings.sort((a, b) => {
        const ao = Number(a.sortOrder);
        const bo = Number(b.sortOrder);
        const aHas = Number.isFinite(ao);
        const bHas = Number.isFinite(bo);
        if (aHas && bHas && ao !== bo) return ao - bo;
        if (aHas !== bHas) return aHas ? -1 : 1;
        return (folderCreatedAtMs(a) || 0) - (folderCreatedAtMs(b) || 0)
          || compareNaturalZhLabels(a.name || '', b.name || '');
      });
      const without = siblings.filter(f => f.id !== item.id);
      const idx = without.findIndex(f => f.id === anchor.id);
      if (idx < 0) return false;
      without.splice(position === 'before' ? idx : idx + 1, 0, item);
      renumberSiblingSortOrders(without);
      return true;
    }

    function moveDocFolder(docNodeId, newParentId) {
      if (!docNodeId || (!String(docNodeId).startsWith('paper:') && !String(docNodeId).startsWith('book:'))) {
        return false;
      }
      const docId = String(docNodeId).slice(String(docNodeId).indexOf(':') + 1);
      const docs = typeof papersData !== 'undefined' ? papersData : [];
      const doc = docs.find(p => String(p.id) === docId);
      if (!doc) return false;
      const mtype = doc.materialType || 'exam';
      const defaultGroup = mtype === 'book' ? 'group:books' : 'group:papers';
      const list = readUserFolders();
      const placements = readDocPlacements();

      let storedParent = null;
      let checkParent = defaultGroup;
      const rawTarget = (newParentId === undefined || newParentId === null) ? '' : String(newParentId).trim();
      if (!rawTarget || rawTarget === '__default__' || rawTarget === 'default') {
        storedParent = null;
        checkParent = defaultGroup;
      } else if (rawTarget === '__root__' || rawTarget === 'root' || rawTarget === 'section:folders') {
        storedParent = 'section:folders';
        checkParent = 'section:folders';
      } else if (rawTarget === 'group:papers' || rawTarget === 'group:books') {
        storedParent = (rawTarget === defaultGroup) ? null : rawTarget;
        checkParent = rawTarget;
      } else if (rawTarget.startsWith('paper:') || rawTarget.startsWith('book:')) {
        if (rawTarget === docNodeId) return false;
        storedParent = rawTarget;
        checkParent = rawTarget;
      } else {
        const cleanUf = rawTarget.startsWith('userfolder:') ? rawTarget.slice('userfolder:'.length) : rawTarget;
        if (!list.some(f => f.id === cleanUf)) return false;
        storedParent = cleanUf;
        checkParent = cleanUf;
      }

      if (storedParent && isFolderDescendantOrSelf(list, docNodeId, storedParent)) {
        showToast('不能将资料移动到自身或其子文件夹下', 'warning');
        return false;
      }
      if (!canPlaceFolderUnderParent(list, docNodeId, checkParent, false)) {
        showToast(`移动后文件夹总层级将超过 ${MAX_FOLDER_DEPTH} 层上限`, 'warning');
        return false;
      }
      const curEntry = placements[docId] || {};
      const curParent = curEntry.parentId || null;
      if (curParent === storedParent) return false;

      const label = mtype === 'book' ? parseTextbookTitle(doc.name || doc.filename).label : doc.name;
      const undoToken = beginFolderUndo('移动资料「' + label + '」');
      if (storedParent === null) {
        delete placements[docId];
      } else {
        placements[docId] = {
          parentId: storedParent,
          sortOrder: nextUnifiedSiblingSortOrder(checkParent, docNodeId, list, placements)
        };
      }
      writeDocPlacements(placements);
      commitFolderUndo(undoToken, true);
      folderTreeState.expanded.add('section:folders');
      if (typeof expandFolderAncestors === 'function') expandFolderAncestors(docNodeId);
      writeExpandedFolderNodes();
      renderFolderTree();
      if (typeof renderRightInspector === 'function') renderRightInspector();
      showToast('已移动资料「' + label + '」（Ctrl+Z 撤销）', 'success');
      return true;
    }

    function nextUnifiedSiblingSortOrder(parentKey, excludeTreeId, preloadedFolders, preloadedPlacements) {
      const list = preloadedFolders || readUserFolders();
      const placements = preloadedPlacements || (typeof readDocPlacements === 'function' ? readDocPlacements() : {});
      const effParent = (!parentKey || parentKey === '__root__' || parentKey === 'section:folders') ? 'section:folders' : String(parentKey);
      const ufMatchParent = effParent === 'section:folders'
        ? null
        : (effParent.startsWith('userfolder:') ? effParent.slice('userfolder:'.length) : effParent);
      let maxOrder = -10;
      list.forEach(f => {
        if ((f.parentId || null) === ufMatchParent && f.id !== excludeTreeId) {
          const n = Number(f.sortOrder);
          if (Number.isFinite(n) && n > maxOrder) maxOrder = n;
        }
      });
      const docs = typeof papersData !== 'undefined' ? papersData : [];
      if (typeof getEffectiveDocParentId === 'function') {
        docs.forEach(p => {
          if (!p || (p.published || 0) <= 0) return;
          const mtype = p.materialType || 'exam';
          const docNodeId = (mtype === 'book' ? 'book:' : 'paper:') + p.id;
          if (docNodeId === excludeTreeId) return;
          if (getEffectiveDocParentId(p.id, mtype, list, placements) === (ufMatchParent || 'section:folders')) {
            const ent = placements[String(p.id)];
            const n = ent ? Number(ent.sortOrder) : NaN;
            if (Number.isFinite(n) && n > maxOrder) maxOrder = n;
          }
        });
      }
      return maxOrder + 10;
    }

    function reorderUnifiedSiblingNode(movedTreeId, anchorTreeId, position) {
      if (!movedTreeId || !anchorTreeId || movedTreeId === anchorTreeId) return false;
      if (position !== 'before' && position !== 'after') return false;
      const list = readUserFolders();
      const placements = typeof readDocPlacements === 'function' ? readDocPlacements() : {};
      const docs = typeof papersData !== 'undefined' ? papersData : [];
      const isDocId = (id) => String(id).startsWith('paper:') || String(id).startsWith('book:');

      // Determine anchor's effective parent key
      let targetParentKey = 'section:folders';
      let ufParentValue = null;
      if (isDocId(anchorTreeId)) {
        const aDocId = anchorTreeId.slice(anchorTreeId.indexOf(':') + 1);
        const aDoc = docs.find(p => String(p.id) === aDocId);
        if (!aDoc) return false;
        const eff = typeof getEffectiveDocParentId === 'function'
          ? getEffectiveDocParentId(aDocId, aDoc.materialType || 'exam', list, placements)
          : ((aDoc.materialType || 'exam') === 'book' ? 'group:books' : 'group:papers');
        targetParentKey = eff;
        ufParentValue = eff === 'section:folders' ? null : eff;
      } else {
        const anchorUf = list.find(x => x.id === anchorTreeId);
        if (!anchorUf) return false;
        ufParentValue = anchorUf.parentId || null;
        targetParentKey = ufParentValue
          ? (isSystemFolderParentId(ufParentValue) ? ufParentValue : ufParentValue)
          : 'section:folders';
      }

      const sortParentKey = targetParentKey === 'section:folders'
        ? 'section:folders'
        : (isSystemFolderParentId(targetParentKey) ? targetParentKey : ('userfolder:' + targetParentKey));

      // Validate cycle and depth if moved item changes parent
      const checkParent = targetParentKey;
      if (isDocId(movedTreeId)) {
        const mDocId = movedTreeId.slice(movedTreeId.indexOf(':') + 1);
        const mDoc = docs.find(p => String(p.id) === mDocId);
        if (!mDoc) return false;
        if (targetParentKey !== 'section:folders' && isFolderDescendantOrSelf(list, movedTreeId, targetParentKey)) {
          showToast('不能将资料移动到自身或其子文件夹下', 'warning');
          return false;
        }
        if (!canPlaceFolderUnderParent(list, movedTreeId, checkParent, false)) {
          showToast(`移动后文件夹总层级将超过 ${MAX_FOLDER_DEPTH} 层上限`, 'warning');
          return false;
        }
      } else {
        const movedUf = list.find(x => x.id === movedTreeId);
        if (!movedUf) return false;
        if (ufParentValue && !isSystemFolderParentId(ufParentValue) && isFolderDescendantOrSelf(list, movedTreeId, ufParentValue)) {
          return false;
        }
        if (ufParentValue && isSystemFolderParentId(ufParentValue) && isFolderDescendantOrSelf(list, movedTreeId, ufParentValue)) {
          return false;
        }
        if (!canPlaceFolderUnderParent(list, movedTreeId, ufParentValue, false)) {
          showToast(`移动后文件夹总层级将超过 ${MAX_FOLDER_DEPTH} 层上限`, 'warning');
          return false;
        }
      }

      const undoToken = beginFolderUndo('调整文件夹位置');

      // Apply parent update to moved item
      if (isDocId(movedTreeId)) {
        const mDocId = movedTreeId.slice(movedTreeId.indexOf(':') + 1);
        const mDoc = docs.find(p => String(p.id) === mDocId);
        const defaultGroup = (mDoc && (mDoc.materialType || 'exam') === 'book') ? 'group:books' : 'group:papers';
        const storedPid = (targetParentKey === defaultGroup) ? null : targetParentKey;
        placements[mDocId] = { ...(placements[mDocId] || {}), parentId: storedPid };
      } else {
        const movedUf = list.find(x => x.id === movedTreeId);
        movedUf.parentId = ufParentValue;
      }

      // Collect all direct siblings (user folders + docs) under targetParentKey
      const siblings = [];
      list.forEach(f => {
        if ((f.parentId || null) === ufParentValue) {
          siblings.push({
            treeId: f.id,
            kind: 'uf',
            ref: f,
            sortOrder: f.sortOrder,
            createdAtMs: folderCreatedAtMs(f),
            name: f.name || ''
          });
        }
      });
      if (typeof getEffectiveDocParentId === 'function') {
        docs.forEach(p => {
          if (!p || (p.published || 0) <= 0) return;
          const mtype = p.materialType || 'exam';
          const docNodeId = (mtype === 'book' ? 'book:' : 'paper:') + p.id;
          const eff = getEffectiveDocParentId(p.id, mtype, list, placements);
          if (eff === targetParentKey) {
            const ent = placements[String(p.id)] || {};
            siblings.push({
              treeId: docNodeId,
              kind: 'doc',
              docId: String(p.id),
              mtype,
              sortOrder: ent.sortOrder,
              createdAtMs: folderCreatedAtMs(p),
              name: p.name || ''
            });
          }
        });
      }

      siblings.sort((a, b) => {
        const ao = Number(a.sortOrder);
        const bo = Number(b.sortOrder);
        const aHas = Number.isFinite(ao);
        const bHas = Number.isFinite(bo);
        if (aHas && bHas && ao !== bo) return ao - bo;
        if (aHas !== bHas) return aHas ? -1 : 1;
        return (a.createdAtMs || 0) - (b.createdAtMs || 0)
          || compareNaturalZhLabels(a.name, b.name);
      });

      const movedEntry = siblings.find(s => s.treeId === movedTreeId);
      const without = siblings.filter(s => s.treeId !== movedTreeId);
      const anchorIdx = without.findIndex(s => s.treeId === anchorTreeId);
      if (!movedEntry || anchorIdx < 0) return false;
      without.splice(position === 'before' ? anchorIdx : anchorIdx + 1, 0, movedEntry);
      without.forEach((entry, idx) => {
        const orderVal = idx * 10;
        if (entry.kind === 'uf') {
          entry.ref.sortOrder = orderVal;
        } else {
          const defaultGroup = entry.mtype === 'book' ? 'group:books' : 'group:papers';
          const storedPid = (targetParentKey === defaultGroup) ? null : targetParentKey;
          placements[entry.docId] = { parentId: storedPid, sortOrder: orderVal };
        }
      });

      writeUserFolders(list);
      if (typeof writeDocPlacements === 'function') writeDocPlacements(placements);
      folderTreeState.expanded.add('section:folders');
      if (ufParentValue) {
        if (isSystemFolderParentId(ufParentValue)) {
          folderTreeState.expanded.add(ufParentValue);
          if (String(ufParentValue).startsWith('paper:')) folderTreeState.expanded.add('group:papers');
          if (String(ufParentValue).startsWith('book:')) folderTreeState.expanded.add('group:books');
        } else {
          folderTreeState.expanded.add('userfolder:' + ufParentValue);
        }
      }
      writeExpandedFolderNodes();
      setFolderSortMode(sortParentKey, 'manual');
      commitFolderUndo(undoToken, true);
      showToast('已调整文件夹位置（Ctrl+Z 撤销）', 'success');
      return true;
    }

    function reorderUserFolderAmongSiblings(folderId, anchorId, position) {
      const undoToken = beginFolderUndo('调整文件夹位置');
      const list = readUserFolders();
      if (!reorderFolderListByAnchor(list, folderId, anchorId, position, { isCustom: false })) return false;
      const item = list.find(x => x.id === folderId);
      writeUserFolders(list);
      folderTreeState.expanded.add('section:folders');
      if (item && item.parentId) {
        if (isSystemFolderParentId(item.parentId)) {
          folderTreeState.expanded.add(item.parentId);
          if (String(item.parentId).startsWith('paper:')) folderTreeState.expanded.add('group:papers');
          if (String(item.parentId).startsWith('book:')) folderTreeState.expanded.add('group:books');
        } else {
          folderTreeState.expanded.add('userfolder:' + item.parentId);
        }
      }
      writeExpandedFolderNodes();
      const parentKey = folderSortParentKeyFromParentId(item && item.parentId, 'userfolder');
      setFolderSortMode(parentKey, 'manual');
      commitFolderUndo(undoToken, true);
      showToast('已调整文件夹位置（Ctrl+Z 撤销）', 'success');
      return true;
    }

    function reorderCustomSmartFolderAmongSiblings(customId, anchorId, position) {
      const undoToken = beginFolderUndo('调整智能文件夹位置');
      const list = readCustomSmartFolders();
      if (!reorderFolderListByAnchor(list, customId, anchorId, position, { isCustom: true })) return false;
      const item = list.find(x => x.id === customId);
      writeCustomSmartFolders(list);
      folderTreeState.expanded.add('section:custom');
      if (item && item.parentId) folderTreeState.expanded.add('custom:' + item.parentId);
      writeExpandedFolderNodes();
      const parentKey = folderSortParentKeyFromParentId(item && item.parentId, 'custom');
      setFolderSortMode(parentKey, 'manual');
      commitFolderUndo(undoToken, true);
      showToast('已调整智能文件夹位置（Ctrl+Z 撤销）', 'success');
      return true;
    }

    function nextSiblingSortOrder(list, parentId, excludeId) {
      const siblings = (list || []).filter(f =>
        (f.parentId || null) === (parentId || null) && (!excludeId || f.id !== excludeId)
      );
      let maxOrder = -10;
      siblings.forEach(f => {
        const n = Number(f.sortOrder);
        if (Number.isFinite(n) && n > maxOrder) maxOrder = n;
      });
      return maxOrder + 10;
    }

    /**
     * 汇总文件夹及其全部子文件夹（含内部归档资料）的去重试题 ID 集合
     */
    function collectUserFolderQuestionIds(folderId, preloadedList, _visited) {
      const list = preloadedList || readUserFolders();
      const ids = collectFolderSubtreeIds(list, folderId);
      const qset = new Set();
      const visited = _visited || new Set();
      ids.forEach(fid => visited.add('uf:' + fid));
      list.forEach(item => {
        if (ids.has(item.id)) {
          (item.questionIds || []).forEach(qid => qset.add(String(qid)));
        }
      });
      if (typeof getEffectiveDocParentId === 'function' && typeof collectDocFolderQuestionIds === 'function' && typeof papersData !== 'undefined') {
        const placements = typeof readDocPlacements === 'function' ? readDocPlacements() : {};
        papersData.forEach(p => {
          if (!p || (p.published || 0) <= 0) return;
          const docKey = 'doc:' + p.id;
          if (visited.has(docKey)) return;
          const eff = getEffectiveDocParentId(p.id, p.materialType || 'exam', list, placements);
          if (ids.has(eff)) {
            collectDocFolderQuestionIds(p.id, null, list, visited).forEach(qid => qset.add(qid));
          }
        });
      }
      return qset;
    }

    function createUserFolder(parentId = null, initialQuestionIds = []) {
      hideEagleContextMenu();
      const list = readUserFolders();
      const validParent = parentId && isValidUserFolderParent(list, parentId) ? parentId : null;
      if (validParent && !canPlaceFolderUnderParent(list, null, validParent, false)) {
        showToast(`文件夹层级最多支持 ${MAX_FOLDER_DEPTH} 层，无法继续新建子文件夹`, 'warning');
        return null;
      }
      const promptTitle = validParent ? '输入子文件夹名称：' : '输入新文件夹名称：';
      const rawName = window.prompt(promptTitle, validParent ? '新建子文件夹' : '我的错题本');
      if (!rawName || !rawName.trim()) return null;
      const undoToken = beginFolderUndo('新建文件夹「' + rawName.trim() + '」');
      const created = {
        id: 'uf_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
        name: rawName.trim(),
        parentId: validParent,
        questionIds: Array.from(new Set((initialQuestionIds || []).map(String))),
        createdAt: Date.now(),
        sortOrder: nextSiblingSortOrder(list, validParent, null)
      };
      list.push(created);
      writeUserFolders(list);
      commitFolderUndo(undoToken, true);
      folderTreeState.expanded.add('section:folders');
      if (validParent) {
        if (isSystemFolderParentId(validParent)) {
          folderTreeState.expanded.add(validParent);
          if (validParent.startsWith('paper:')) folderTreeState.expanded.add('group:papers');
          if (validParent.startsWith('book:')) folderTreeState.expanded.add('group:books');
        } else {
          folderTreeState.expanded.add('userfolder:' + validParent);
        }
      }
      writeExpandedFolderNodes();
      renderFolderTree();
      showToast('已创建文件夹「' + created.name + '」（Ctrl+Z 撤销）', 'success');
      return created;
    }

    function isValidUserFolderParent(list, parentId) {
      if (!parentId) return false;
      return isSystemFolderParentId(parentId) || (list || []).some(x => x.id === parentId);
    }

    function renameUserFolder(folderId) {
      beginInlineTreeRename('userfolder:' + folderId);
    }

    function deleteUserFolder(folderId) {
      hideEagleContextMenu();
      confirmDeleteUserFolder(folderId);
    }

    function moveUserFolder(folderId, newParentId) {
      const targetParent = newParentId || null;
      const list = readUserFolders();
      const item = list.find(x => x.id === folderId);
      if (!item) return false;
      if (targetParent && !isValidUserFolderParent(list, targetParent)) return false;
      if ((item.parentId || null) === targetParent) return false;
      if (targetParent && !isSystemFolderParentId(targetParent) && isFolderDescendantOrSelf(list, folderId, targetParent)) {
        showToast('不能将文件夹移动到自身或其子文件夹下', 'warning');
        return false;
      }
      if (!canPlaceFolderUnderParent(list, folderId, targetParent, false)) {
        showToast(`移动后文件夹总层级将超过 ${MAX_FOLDER_DEPTH} 层上限`, 'warning');
        return false;
      }
      const undoToken = beginFolderUndo('移动文件夹「' + item.name + '」');
      item.parentId = targetParent;
      item.sortOrder = nextSiblingSortOrder(list, targetParent, folderId);
      writeUserFolders(list);
      commitFolderUndo(undoToken, true);
      folderTreeState.expanded.add('section:folders');
      if (targetParent) {
        if (isSystemFolderParentId(targetParent)) {
          folderTreeState.expanded.add(targetParent);
          if (targetParent.startsWith('paper:')) folderTreeState.expanded.add('group:papers');
          if (targetParent.startsWith('book:')) folderTreeState.expanded.add('group:books');
        } else {
          folderTreeState.expanded.add('userfolder:' + targetParent);
        }
      }
      writeExpandedFolderNodes();
      renderFolderTree();
      showToast('已移动文件夹「' + item.name + '」（Ctrl+Z 撤销）', 'success');
      return true;
    }

    function addQuestionsToUserFolder(qids, folderId) {
      const ids = Array.from(new Set((qids || []).map(String))).filter(Boolean);
      if (!ids.length || !folderId) return 0;
      const list = readUserFolders();
      const target = list.find(x => x.id === folderId);
      if (!target) return 0;
      const existing = new Set(target.questionIds || []);
      let added = 0;
      ids.forEach(qid => {
        if (!existing.has(qid)) {
          existing.add(qid);
          added++;
        }
      });
      if (!added) {
        showToast(`所选 ${ids.length} 道试题已在「${target.name}」中`, 'info');
        return 0;
      }
      const undoToken = beginFolderUndo(`放入「${target.name}」`);
      target.questionIds = Array.from(existing);
      writeUserFolders(list);
      commitFolderUndo(undoToken, true);
      try { localStorage.setItem(EAGLE_LAST_FOLDER_KEY, String(folderId)); } catch (e) {}
      renderFolderTree();
      renderRightInspector();
      if (filterState.userFolderId) {
        const activeSubtree = collectFolderSubtreeIds(list, filterState.userFolderId);
        if (activeSubtree.has(folderId)) applyFilters();
      } else if (filterState.smartFilter === 'uncategorized') {
        applyFilters();
      }
      showToast(`已将 ${ids.length} 道试题放入「${target.name}」（新增 ${added} 题 · Ctrl+Z 撤销）`, 'success');
      return added;
    }

    function removeQuestionsFromUserFolder(qids, folderId) {
      hideEagleContextMenu();
      const removeSet = new Set((qids || []).map(String));
      if (!removeSet.size || !folderId) return;
      const list = readUserFolders();
      const folderName = (list.find(x => x.id === folderId) || {}).name || '文件夹';
      const subtree = collectFolderSubtreeIds(list, folderId);
      let changed = 0;
      const undoToken = beginFolderUndo(`移出「${folderName}」`);
      list.forEach(item => {
        if (subtree.has(item.id)) {
          const next = (item.questionIds || []).filter(qid => !removeSet.has(String(qid)));
          if (next.length !== (item.questionIds || []).length) {
            changed += (item.questionIds || []).length - next.length;
            item.questionIds = next;
          }
        }
      });
      if (!changed) return;
      writeUserFolders(list);
      commitFolderUndo(undoToken, true);
      renderFolderTree();
      renderRightInspector();
      if ((filterState.userFolderId && subtree.has(filterState.userFolderId)) || filterState.smartFilter === 'uncategorized') {
        applyFilters();
      }
      showToast(`已从文件夹移出 ${removeSet.size} 道试题（Ctrl+Z 撤销）`, 'info');
    }

    function buildUserFolderChildMap(list) {
      const byId = new Map(list.map(x => [x.id, x]));
      const childMap = new Map();
      list.forEach(item => {
        let pid = '__root__';
        if (item.parentId) {
          if (byId.has(item.parentId)) pid = item.parentId;
          else if (isActiveSystemFolderParentId(item.parentId)) pid = item.parentId;
        }
        if (!childMap.has(pid)) childMap.set(pid, []);
        childMap.get(pid).push(item);
      });
      return { byId, childMap };
    }

    function buildUserFolderTreeNodesForParent(parentKey, inheritedMode = null) {
      const list = readUserFolders();
      if (!list.length) return [];
      const { childMap } = buildUserFolderChildMap(list);
      const effectiveParentKey = (!parentKey || parentKey === '__root__') ? 'section:folders' : String(parentKey);
      const parentMode = inheritedMode || getExplicitFolderSortMode(effectiveParentKey) || resolveFolderSortMode('section:folders');
      const placements = typeof readDocPlacements === 'function' ? readDocPlacements() : {};
      const overrides = typeof readDocFolderOverrides === 'function' ? readDocFolderOverrides() : {};
      const preloaded = { overrides, foldersList: list, placements, chaptersAssigned: true };
      const build = (item, curParentMode = parentMode) => {
        const nodeId = 'userfolder:' + item.id;
        const folderMode = getExplicitFolderSortMode(nodeId) || curParentMode;
        const ufKids = (childMap.get(item.id) || []).map(child => build(child, folderMode));
        const docKids = typeof buildPlacedDocTreeNodesForParent === 'function'
          ? buildPlacedDocTreeNodesForParent(item.id, folderMode, preloaded)
          : [];
        const kids = sortFolderTreeNodes(ufKids.concat(docKids), folderMode);
        const memberSet = collectUserFolderQuestionIds(item.id, list);
        const createdAtMs = folderCreatedAtMs(item);
        const sortRaw = Number(item.sortOrder);
        return {
          id: nodeId,
          type: 'userfolder',
          folderId: item.id,
          parentId: item.parentId || null,
          label: item.name,
          icon: folderIconFor(nodeId, kids.length > 0),
          count: memberSet.size,
          createdAtMs,
          createdLabel: formatFolderCreatedLabel(createdAtMs),
          sortOrder: Number.isFinite(sortRaw) ? sortRaw : undefined,
          children: kids
        };
      };
      return sortFolderTreeNodes((childMap.get(parentKey || '__root__') || []).map(child => build(child, parentMode)), parentMode);
    }

    function buildUserFolderTreeNodes(inheritedMode = null) {
      return buildUserFolderTreeNodesForParent('__root__', inheritedMode);
    }

    // ================= 智能文件夹（多级嵌套 + 实时动态计数） =================
    function readCustomSmartFolders() {
      try {
        const raw = localStorage.getItem(CUSTOM_SMART_FOLDERS_STORAGE_KEY);
        const arr = raw ? JSON.parse(raw) : [];
        if (!Array.isArray(arr)) return [];
        const rows = arr
          .filter(x => x && x.id && x.name)
          .map(x => {
            const sortRaw = Number(x.sortOrder);
            const out = {
              ...x,
              id: String(x.id),
              name: String(x.name),
              parentId: x.parentId ? String(x.parentId) : null,
              filter: x.filter || {}
            };
            if (Number.isFinite(sortRaw)) out.sortOrder = sortRaw;
            else delete out.sortOrder;
            return out;
          });
        return typeof applyFolderSortOrdersMirror === 'function' ? applyFolderSortOrdersMirror(rows, 'smart') : rows;
      } catch (e) { return []; }
    }

    function writeCustomSmartFolders(list) {
      try {
        const normalized = (list || []).map(x => {
          const row = { ...x };
          const sortRaw = Number(x && x.sortOrder);
          if (Number.isFinite(sortRaw)) row.sortOrder = sortRaw;
          else delete row.sortOrder;
          return row;
        });
        if (typeof updateFolderSortOrdersMirrorFromList === 'function') {
          updateFolderSortOrdersMirrorFromList(normalized, 'smart');
        }
        localStorage.setItem(CUSTOM_SMART_FOLDERS_STORAGE_KEY, JSON.stringify(normalized));
      } catch (e) {}
      if (typeof scheduleFoldersSync === 'function') scheduleFoldersSync();
    }

    function snapshotCurrentFilter() {
      return {
        keyword: filterState.keyword,
        paperId: filterState.paperId,
        paperName: filterState.paperName,
        userFolderId: filterState.userFolderId,
        paperIds: filterState.folderPaperIds.slice(),
        tagIds: filterState.folderTagIds.slice(),
        sections: filterState.folderSections.slice(),
        smartFilter: filterState.smartFilter,
        chapter: filterState.chapter,
        questionTypes: filterState.questionTypes.slice(),
        difficultyStars: filterState.difficultyStars.slice(),
        difficultyMinStar: filterState.difficultyMinStar,
        hasAnswer: filterState.hasAnswer,
        hasAnalysis: filterState.hasAnalysis,
        hasOneNote: filterState.hasOneNote,
        selectedTagIds: filterState.selectedTagIds.slice(),
        excludedTagIds: filterState.excludedTagIds.slice(),
        tagLogic: filterState.tagLogic,
        tagAgePreset: filterState.tagAgePreset || '',
        sortBy: filterState.sortBy,
        datePreset: filterState.datePreset || '',
        dateFrom: filterState.dateFrom || '',
        dateTo: filterState.dateTo || '',
        excludeUsedMode: filterState.excludeUsedMode || ''
      };
    }

    function describeCurrentFilter() {
      if (filterState.userFolderId) {
        const uf = readUserFolders().find(x => x.id === filterState.userFolderId);
        if (uf) return uf.name + (filterState.hasOneNote ? ' · OneNote笔记' : '');
      }
      if (filterState.folderPaperIds.length === 1) {
        const p = papersData.find(x => x.id === filterState.folderPaperIds[0]);
        if (p) return p.name;
      }
      if (filterState.folderTagIds.length === 1) {
        const t = tagCatalogue.find(x => x.id === filterState.folderTagIds[0]);
        if (t) return t.name;
      }
      if (filterState.hasOneNote || filterState.smartFilter === 'onenote') return 'OneNote有笔记';
      if (filterState.keyword) return '关键词「' + filterState.keyword + '」';
      return '我的智能视图';
    }

    function saveCurrentAsSmartFolder(parentId = null) {
      hideEagleContextMenu();
      const list = readCustomSmartFolders();
      const validParent = parentId && list.some(x => x.id === parentId) ? parentId : null;
      if (validParent && !canPlaceFolderUnderParent(list, null, validParent, true)) {
        showToast(`智能文件夹层级最多支持 ${MAX_FOLDER_DEPTH} 层，无法继续新建子文件夹`, 'warning');
        return null;
      }
      const promptTitle = validParent
        ? '给当前筛选起个名字（保存为子智能文件夹）：'
        : '给当前筛选起个名字（保存为智能文件夹）：';
      const name = window.prompt(promptTitle, describeCurrentFilter());
      if (!name || !name.trim()) return null;
      const created = {
        id: 'csf_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
        name: name.trim(),
        parentId: validParent,
        filter: snapshotCurrentFilter(),
        createdAt: Date.now(),
        sortOrder: nextSiblingSortOrder(list, validParent, null)
      };
      list.push(created);
      writeCustomSmartFolders(list);
      folderTreeState.expanded.add('section:custom');
      if (validParent) folderTreeState.expanded.add('custom:' + validParent);
      writeExpandedFolderNodes();
      renderFolderTree();
      showToast('已保存智能文件夹「' + created.name + '」', 'success');
      return created;
    }

    function overwriteCustomSmartFolder(customId) {
      hideEagleContextMenu();
      const list = readCustomSmartFolders();
      const item = list.find(x => x.id === customId);
      if (!item) return;
      item.filter = snapshotCurrentFilter();
      writeCustomSmartFolders(list);
      renderFolderTree();
      showToast('已用当前筛选条件更新「' + item.name + '」', 'success');
    }

    function moveCustomSmartFolder(customId, newParentId) {
      const targetParent = newParentId || null;
      const list = readCustomSmartFolders();
      const item = list.find(x => x.id === customId);
      if (!item) return false;
      if (targetParent && !list.some(x => x.id === targetParent)) return false;
      if ((item.parentId || null) === targetParent) return false;
      if (targetParent && isFolderDescendantOrSelf(list, customId, targetParent)) {
        showToast('不能将智能文件夹移动到自身或其子文件夹下', 'warning');
        return false;
      }
      if (!canPlaceFolderUnderParent(list, customId, targetParent, true)) {
        showToast(`移动后智能文件夹总层级将超过 ${MAX_FOLDER_DEPTH} 层上限`, 'warning');
        return false;
      }
      const undoToken = beginFolderUndo('移动智能文件夹「' + item.name + '」');
      item.parentId = targetParent;
      item.sortOrder = nextSiblingSortOrder(list, targetParent, customId);
      writeCustomSmartFolders(list);
      commitFolderUndo(undoToken, true);
      folderTreeState.expanded.add('section:custom');
      if (targetParent) folderTreeState.expanded.add('custom:' + targetParent);
      writeExpandedFolderNodes();
      renderFolderTree();
      showToast('已移动智能文件夹「' + item.name + '」（Ctrl+Z 撤销）', 'success');
      return true;
    }

    function buildCustomSmartFolderTreeNodes(inheritedMode = null) {
      const list = readCustomSmartFolders();
      if (!list.length) return [];
      const byId = new Map(list.map(x => [x.id, x]));
      const childMap = new Map();
      list.forEach(item => {
        const pid = (item.parentId && byId.has(item.parentId)) ? item.parentId : '__root__';
        if (!childMap.has(pid)) childMap.set(pid, []);
        childMap.get(pid).push(item);
      });
      const sectionMode = inheritedMode || resolveFolderSortMode('section:custom');
      const build = (item, parentMode = sectionMode) => {
        const nodeId = 'custom:' + item.id;
        const customMode = getExplicitFolderSortMode(nodeId) || parentMode;
        const kids = sortFolderTreeNodes((childMap.get(item.id) || []).map(child => build(child, customMode)), customMode);
        const createdAtMs = folderCreatedAtMs(item);
        const sortRaw = Number(item.sortOrder);
        return {
          id: nodeId,
          type: 'custom',
          customId: item.id,
          parentId: item.parentId || null,
          label: item.name,
          icon: '🔖',
          count: countQuestionsForFilterSpec(item.filter),
          createdAtMs,
          createdLabel: formatFolderCreatedLabel(createdAtMs),
          sortOrder: Number.isFinite(sortRaw) ? sortRaw : undefined,
          children: kids
        };
      };
      return sortFolderTreeNodes((childMap.get('__root__') || []).map(child => build(child, sectionMode)), sectionMode);
    }

    function applyCustomSmartFolder(id, preserveExpansion = false) {
      const item = readCustomSmartFolders().find(x => x.id === id);
      if (!item) return;
      const f = item.filter || {};
      filterState.keyword = f.keyword || '';
      filterState.paperId = f.paperId || '';
      filterState.paperName = f.paperName || '';
      filterState.userFolderId = f.userFolderId || '';
      filterState.folderPaperIds = (f.paperIds || f.folderPaperIds || []).slice();
      filterState.folderTagIds = (f.tagIds || f.folderTagIds || []).slice();
      filterState.folderSections = (f.sections || f.folderSections || []).slice();
      filterState.smartFilter = f.smartFilter || '';
      filterState.chapter = f.chapter || '';
      filterState.questionTypes = (f.questionTypes || []).slice();
      filterState.difficultyStars = (f.difficultyStars || []).slice();
      filterState.difficultyMinStar = f.difficultyMinStar || null;
      filterState.hasAnswer = !!f.hasAnswer;
      filterState.hasAnalysis = !!f.hasAnalysis;
      filterState.hasOneNote = !!f.hasOneNote;
      filterState.selectedTagIds = (f.selectedTagIds || []).slice();
      filterState.excludedTagIds = (f.excludedTagIds || []).slice();
      filterState.tagLogic = f.tagLogic || 'and';
      filterState.tagAgePreset = f.tagAgePreset || '';
      filterState.sortBy = f.sortBy || 'number';
      filterState.datePreset = f.datePreset || '';
      filterState.dateFrom = f.dateFrom || '';
      filterState.dateTo = f.dateTo || '';
      filterState.excludeUsedMode = f.excludeUsedMode || '';
      filterState.folderType = 'custom';
      folderTreeState.activeId = 'custom:' + id;
      syncExcludeUsedSelectUi();
      syncFilterDropdownStates();
      if (!preserveExpansion || !syncFolderTreeActiveHighlight(folderTreeState.activeId)) renderFolderTree();
      renderInlineActiveChips();
      updateFavoritesBadge();
      applyFilters();
    }

    // ===== 教材版本虚拟文件夹树（教材 -> 章 -> 小节）=====
    // 章节名不是新造的：直接来自题目 OCR 出来的 content.section，
    // 章号从小节名里按固定规律抽（习题3.4 / 3.4 函数的应用 / 1.3 集合的基本运算 / 二、回顾与思考 / 探究3）。
    const CN_CHAPTER_NUM = { '一': 1, '二': 2, '三': 3, '四': 4, '五': 5, '六': 6, '七': 7, '八': 8, '九': 9, '十': 10 };

    // 只有书自己的编号（习题N.M / 复习参考题N）能当章锚点。
    // 「N. 选择题」「二、回顾与思考」这些的 N 不可信：实测「7. 选择题」的 7 是卷内块序号，
    // 它那 7 道题在 p183，明明落在第 5 章区间里。
    function strongChapterAnchor(section) {
      const s = String(section || '').trim();
      let m;
      if ((m = s.match(/^习题\s*(\d+)/))) return parseInt(m[1], 10);
      if ((m = s.match(/^复习参考题\s*(\d+)/))) return parseInt(m[1], 10);
      return null;
    }

    function textbookGroupKey(label) {
      const s = String(label || '');
      let hash = 2166136261;
      for (let i = 0; i < s.length; i++) {
        hash ^= s.charCodeAt(i);
        hash = Math.imul(hash, 16777619);
      }
      return 'g_' + (hash >>> 0).toString(36);
    }

    // 拆分「节名 · 栏目+单题序号」（例如《高中数学思想方法导引》的「第1节 公式法 · 例题1」），
    // 并剥离末尾单题号，避免 509 题炸出 509 个一题一夹。
    function parseBookSectionParts(rawSection) {
      const raw = String(rawSection || '').trim();
      const sepIdx = raw.indexOf(' · ');
      if (sepIdx <= 0) {
        return { raw, groupName: '', subName: raw, isCompound: false };
      }
      const left = raw.slice(0, sepIdx).trim();
      const rightRaw = raw.slice(sepIdx + 3).trim();
      const cleanedSub = rightRaw
        .replace(/\s*(?:第\s*)?[\d０-９]+(?:\s*[-—~～]\s*[\d０-９]+)?\s*$/, '')
        .replace(/\s*[（(]\s*[\d０-９一二三四五六七八九十]+\s*[)）]\s*$/, '')
        .trim();
      return {
        raw,
        groupName: left,
        subName: cleanedSub || rightRaw,
        isCompound: Boolean(left)
      };
    }

    function isCompoundBookQuestions(qs) {
      return (qs || []).some(q => parseBookSectionParts(q && q.section).isCompound);
    }

    // 题目 -> 所属章号（null = 归不進任何章）与标准教材目录小节名
    const textbookChapterOf = new Map();
    const textbookSectionOf = new Map();

    // 人教A版《高中数学必修第一册》完整标准目录与原书页码区间（解决教材 OCR 小节名变成「练习/思考/2. 选择题/步骤长句」导致目录混乱）
    const PEP_A_COMPULSORY_1_CHAPTERS = {
      1: '第1章 集合与常用逻辑用语',
      2: '第2章 一元二次函数、方程和不等式',
      3: '第3章 函数的概念与性质',
      4: '第4章 指数函数与对数函数',
      5: '第5章 三角函数'
    };
    const PEP_A_COMPULSORY_1_SECTIONS = [
      { ch: 1, lo: 1, hi: 13, label: '1.1 集合的概念' },
      { ch: 1, lo: 14, hi: 16, label: '1.2 集合间的基本关系' },
      { ch: 1, lo: 17, hi: 21, label: '1.3 集合的基本运算' },
      { ch: 1, lo: 22, hi: 30, label: '1.4 充分条件与必要条件' },
      { ch: 1, lo: 31, hi: 39, label: '1.5 全称量词与存在量词' },
      { ch: 1, lo: 40, hi: 43, label: '本章小结与复习参考题1' },
      { ch: 2, lo: 44, hi: 50, label: '2.1 等式性质与不等式性质' },
      { ch: 2, lo: 51, hi: 56, label: '2.2 基本不等式' },
      { ch: 2, lo: 57, hi: 62, label: '2.3 二次函数与一元二次方程、不等式' },
      { ch: 2, lo: 63, hi: 66, label: '本章小结与复习参考题2' },
      { ch: 3, lo: 67, hi: 81, label: '3.1 函数的概念及其表示' },
      { ch: 3, lo: 82, hi: 94, label: '3.2 函数的基本性质' },
      { ch: 3, lo: 95, hi: 99, label: '3.3 幂函数' },
      { ch: 3, lo: 100, hi: 105, label: '3.4 函数的应用（一）' },
      { ch: 3, lo: 106, hi: 110, label: '本章小结与复习参考题3' },
      { ch: 4, lo: 111, hi: 117, label: '4.1 指数' },
      { ch: 4, lo: 118, hi: 127, label: '4.2 指数函数' },
      { ch: 4, lo: 128, hi: 135, label: '4.3 对数' },
      { ch: 4, lo: 136, hi: 148, label: '4.4 对数函数' },
      { ch: 4, lo: 149, hi: 164, label: '4.5 函数的应用（二）' },
      { ch: 4, lo: 165, hi: 168, label: '本章小结与复习参考题4' },
      { ch: 4, lo: 169, hi: 173, label: '数学建模 建立函数模型解决实际问题' },
      { ch: 5, lo: 174, hi: 183, label: '5.1 任意角和弧度制' },
      { ch: 5, lo: 184, hi: 193, label: '5.2 三角函数的概念' },
      { ch: 5, lo: 194, hi: 202, label: '5.3 诱导公式' },
      { ch: 5, lo: 203, hi: 221, label: '5.4 三角函数的图象与性质' },
      { ch: 5, lo: 222, hi: 237, label: '5.5 三角恒等变换' },
      { ch: 5, lo: 238, hi: 249, label: '5.6 函数 y=Asin(ωx+φ)' },
      { ch: 5, lo: 250, hi: 257, label: '5.7 三角函数的应用' },
      { ch: 5, lo: 258, hi: 320, label: '本章小结与复习参考题5' }
    ];

    function isPepACompulsory1Book(bookDoc, qs) {
      if (!bookDoc) return false;
      const title = parseTextbookTitle(bookDoc.name || bookDoc.filename);
      const label = String(title.label || '');
      const raw = String(title.raw || '');
      const isCompulsory1 = /必修\s*第?\s*(?:一|1)\s*册/.test(label) || /必修\s*第?\s*(?:一|1)\s*册/.test(raw);
      if (!isCompulsory1) return false;
      const isEditionB = /[（(\s]B\s*版/.test(raw) || /^B版/.test(label);
      if (isEditionB) return false;
      if (/[（(\s]A\s*版/.test(raw) || /^A版/.test(label)) {
        // 要求存在真实高页码（或全书多章页码分布）才启用原书页码目录映射，避免单页简单测试假数据误走整书区间
        const maxPg = (qs || []).reduce((mx, q) => Math.max(mx, Number(q.paperPage || q.sourcePage || 0)), 0);
        return maxPg >= 40;
      }
      return false;
    }

    function textbookChapterTitleOf(bookDoc, ch) {
      if (ch === null || ch === undefined) return '';
      if (bookDoc && PEP_A_COMPULSORY_1_CHAPTERS[ch]) {
        const title = parseTextbookTitle(bookDoc.name || bookDoc.filename);
        if (/必修\s*第?\s*(?:一|1)\s*册/.test(title.label) && !/^B版/.test(title.label)) {
          return PEP_A_COMPULSORY_1_CHAPTERS[ch];
        }
      }
      return '第' + ch + '章';
    }

    function chapterOfQuestion(q) {
      if (q && textbookChapterOf.has(q.id)) return textbookChapterOf.get(q.id);
      return null;
    }

    function sectionOfQuestion(q) {
      if (q && textbookSectionOf.has(q.id)) return textbookSectionOf.get(q.id);
      return null;
    }

    // 按页码区间把每道题落到章里：锚点章节区间互不重叠，区间外的归「其他小节」。
    function assignTextbookChapters() {
      textbookChapterOf.clear();
      textbookSectionOf.clear();
      papersData.filter(p => (p.materialType || 'exam') === 'book').forEach(p => {
        const qs = questionsData.filter(q => q.documentId === p.id && (p.published || 0) > 0);
        if (!qs.length) return;

        if (isPepACompulsory1Book(p, qs)) {
          qs.forEach(q => {
            const pg = (q.paperPage && q.paperPage > 0) ? q.paperPage : (q.sourcePage || 0);
            let matched = null;
            for (const entry of PEP_A_COMPULSORY_1_SECTIONS) {
              if (pg >= entry.lo && pg <= entry.hi) {
                matched = entry;
                break;
              }
            }
            if (matched) {
              textbookChapterOf.set(q.id, matched.ch);
              textbookSectionOf.set(q.id, matched.label);
            }
          });
          return;
        }

        const pages = qs.map(q => q.paperPage || 0).filter(n => n > 0);
        if (!pages.length) return;
        const minPage = Math.min.apply(null, pages);
        const maxPage = Math.max.apply(null, pages);

        const anchors = new Map();
        qs.forEach(q => {
          const c = strongChapterAnchor(q.section);
          const pg = q.paperPage || 0;
          if (c === null || !pg) return;
          const a = anchors.get(c) || { lo: Infinity, hi: -1 };
          a.lo = Math.min(a.lo, pg);
          a.hi = Math.max(a.hi, pg);
          anchors.set(c, a);
        });
        const chs = Array.from(anchors.keys()).sort((a, b) => a - b);
        if (!chs.length) return;

        const ranges = [];
        chs.forEach((c, i) => {
          const lo = (i === 0) ? minPage : anchors.get(c).lo;
          const hi = (i + 1 < chs.length) ? anchors.get(chs[i + 1]).lo - 1 : maxPage;
          ranges.push({ c: c, lo: lo, hi: hi });
        });

        qs.forEach(q => {
          const pg = q.paperPage || 0;
          let ch = null;
          for (const r of ranges) {
            if (pg >= r.lo && pg <= r.hi) { ch = r.c; break; }
          }
          textbookChapterOf.set(q.id, ch);
        });
      });
    }

    // 从资料名里拆出版本 / 册次。拆不出来的就保留原名，不替用户编出版本。
    function parseTextbookTitle(rawName) {
      const raw = String(rawName || '').replace(/\.[a-z0-9]{2,4}$/i, '').trim();
      let edition = '';
      let m = raw.match(/[（(]\s*([AB])\s*版\s*[)）]/i);
      if (m) edition = m[1].toUpperCase() + '版';
      else if ((m = raw.match(/[（(]\s*([^（()）]{2,8}?版)\s*[)）]/))) edition = m[1];
      else if ((m = raw.match(/([一-龥]{2,4}\s*[A-Z]\s*版)/))) edition = m[1].replace(/\s+/g, '');
      else if ((m = raw.match(/([一-龥]{2,6}版)/))) edition = m[1];

      let volume = '';
      if ((m = raw.match(/(选择性必修|必修)\s*第?\s*([一二三四五六七八九十\d]+)\s*册?/))) {
        // 原样保留：中文数字就写「必修第一册」，阿拉伯数字就写「必修第1册」
        volume = m[1] + '第' + m[2] + '册';
      }
      const parts = [];
      if (edition) parts.push(edition);
      if (volume) parts.push(volume);
      return { label: parts.length ? parts.join(' · ') : raw, raw: raw };
    }

    function buildPlacedDocTreeNodesForParent(parentKey, inheritedMode = null, preloaded = null) {
      if (typeof papersData === 'undefined' || !Array.isArray(papersData)) return [];
      const targetParent = (!parentKey || parentKey === '__root__') ? 'section:folders' : String(parentKey);
      const overrides = (preloaded && preloaded.overrides) || readDocFolderOverrides();
      const foldersList = (preloaded && preloaded.foldersList) || readUserFolders();
      const placements = (preloaded && preloaded.placements)
        || (typeof readDocPlacements === 'function' ? readDocPlacements() : {});
      const hasChapters = !!(preloaded && preloaded.chaptersAssigned);
      const nextPreloaded = { overrides, foldersList, placements, chaptersAssigned: hasChapters };
      const paperNodes = typeof buildPaperTreeNodes === 'function'
        ? buildPaperTreeNodes(inheritedMode, { targetParent, _preloaded: nextPreloaded })
        : [];
      const bookNodes = typeof buildTextbookTreeNodes === 'function'
        ? buildTextbookTreeNodes(inheritedMode, { targetParent, _preloaded: nextPreloaded, skipAssign: hasChapters })
        : [];
      return sortFolderTreeNodes(paperNodes.concat(bookNodes), inheritedMode || resolveFolderSortMode('section:folders'));
    }

    function buildTextbookTreeNodes(inheritedMode = null, opts = null) {
      if (!(opts && opts.skipAssign) && typeof assignTextbookChapters === 'function') {
        assignTextbookChapters();
      }
      const books = papersData.filter(p => (p.published || 0) > 0 && (p.materialType || 'exam') === 'book');
      const preloaded = opts && opts._preloaded;
      const overrides = (preloaded && preloaded.overrides) || readDocFolderOverrides();
      const foldersList = (preloaded && preloaded.foldersList) || readUserFolders();
      const placements = (preloaded && preloaded.placements)
        || (typeof readDocPlacements === 'function' ? readDocPlacements() : {});
      const booksGroupMode = inheritedMode || getExplicitFolderSortMode('group:books') || resolveFolderSortMode('section:folders');
      const targetParent = (opts && opts.targetParent) ? String(opts.targetParent) : 'group:books';
      const includeAll = !!(opts && opts.includeAllBooks);
      const nodes = [];
      books.forEach(p => {
        if (!includeAll && typeof getEffectiveDocParentId === 'function') {
          const eff = getEffectiveDocParentId(p.id, 'book', foldersList, placements);
          if (eff !== targetParent) return;
        }
        const qs = questionsData.filter(q => isQuestionInDocFolder(q, p.id, overrides));
        const docSet = collectDocFolderQuestionIds(p.id, overrides, foldersList);
        const bookNodeId = 'book:' + p.id;
        const explicitBookMode = getExplicitFolderSortMode(bookNodeId);
        const attached = buildUserFolderTreeNodesForParent(bookNodeId, explicitBookMode || booksGroupMode);
        const childDocs = typeof buildPlacedDocTreeNodesForParent === 'function'
          ? buildPlacedDocTreeNodesForParent(bookNodeId, explicitBookMode || booksGroupMode, { overrides, foldersList, placements, chaptersAssigned: true })
          : [];
        const customTree = (typeof isCustomTreeDoc === 'function') && isCustomTreeDoc(p.id);
        if (!qs.length && !docSet.size && !(customTree && (attached.length || childDocs.length))) return;

        const title = parseTextbookTitle(p.name || p.filename);
        const docCreatedMs = folderCreatedAtMs(p);
        const chapNodes = [];

        if (!customTree) {
          const bookOv = overrides[String(p.id)] || { added: [], removed: [] };
          const secOverrides = (bookOv && bookOv.sections && typeof bookOv.sections === 'object') ? bookOv.sections : {};
          const hasNumericChapters = qs.some(q => {
            const secOv = secOverrides[String(q.id)];
            if (secOv) return secOv.chapterNo !== null && secOv.chapterNo !== undefined;
            return chapterOfQuestion(q) !== null;
          });
          const useCompoundHierarchy = !hasNumericChapters && isCompoundBookQuestions(qs);

          if (useCompoundHierarchy) {
            // 复合教辅（如《高中数学思想方法导引》）：第一层直接建 72 节，第二层按栏目聚合（例题/变式/巩固练习）
            const groupMap = new Map();
            qs.forEach((q, qIdx) => {
              const secOv = secOverrides[String(q.id)];
              const parts = parseBookSectionParts(q.section);
              const groupName = secOv ? String(secOv.chapterGroupName || '') : (parts.isCompound ? parts.groupName : '');
              const subName = secOv ? String(secOv.sectionName || '') : (parts.isCompound ? parts.subName : parts.raw);
              const ck = secOv
                ? String(secOv.chapterKey || (groupName ? textbookGroupKey(groupName) : 'none'))
                : (groupName ? textbookGroupKey(groupName) : 'none');
              const pageNo = (q.paperPage && q.paperPage > 0)
                ? q.paperPage
                : ((q.sourcePage && q.sourcePage > 0) ? q.sourcePage : Infinity);
              const numVal = (q.number !== null && q.number !== undefined && q.number !== '' && Number.isFinite(Number(q.number)))
                ? Number(q.number)
                : (qIdx + 1);
              const pubMs = q.publishedAt ? Date.parse(q.publishedAt) : NaN;
              const qCreatedMs = Number.isFinite(pubMs) ? pubMs : docCreatedMs;
              if (!groupMap.has(ck)) {
                groupMap.set(ck, { groupName, minPage: pageNo, minSeq: numVal, subs: new Map() });
              }
              const gInfo = groupMap.get(ck);
              if (pageNo < gInfo.minPage) gInfo.minPage = pageNo;
              if (numVal < gInfo.minSeq) gInfo.minSeq = numVal;
              const prevSub = gInfo.subs.get(subName);
              if (!prevSub) {
                gInfo.subs.set(subName, { count: 1, minPage: pageNo, minSeq: numVal, maxCreatedMs: qCreatedMs });
              } else {
                prevSub.count += 1;
                if (pageNo < prevSub.minPage) prevSub.minPage = pageNo;
                if (numVal < prevSub.minSeq) prevSub.minSeq = numVal;
                if (qCreatedMs > prevSub.maxCreatedMs) prevSub.maxCreatedMs = qCreatedMs;
              }
            });

            groupMap.forEach((gInfo, ck) => {
              const chapCount = Array.from(gInfo.subs.values()).reduce((s, info) => s + info.count, 0);
              if (!chapCount) return;
              const chapLabel = gInfo.groupName || '其他小节';
              const chapNodeId = 'bookchap:' + p.id + ':' + ck;
              const explicitChapMode = getExplicitFolderSortMode(chapNodeId) || explicitBookMode;

              let secNodes = Array.from(gInfo.subs.entries()).map(([subName, info]) => {
                const secSlug = subName ? textbookGroupKey(subName).slice(2) : 'empty';
                const secCreatedMs = info.maxCreatedMs || docCreatedMs;
                return {
                  id: 'booksec:' + p.id + ':' + ck + ':' + secSlug,
                  type: 'booksection',
                  label: subName || '（未标注栏目）',
                  pathLabel: title.label + ' › ' + chapLabel + ' › ' + (subName || '（未标注栏目）'),
                  icon: '📁',
                  paperId: p.id,
                  chapterNo: null,
                  chapterKey: ck,
                  chapterGroupName: gInfo.groupName,
                  sectionName: subName,
                  sectionMatchMode: 'sub',
                  count: info.count,
                  minPage: info.minPage,
                  minSeq: info.minSeq,
                  createdAtMs: secCreatedMs,
                  createdLabel: formatFolderCreatedLabel(secCreatedMs),
                  children: []
                };
              });

              if (explicitChapMode) {
                secNodes = sortFolderTreeNodes(secNodes, explicitChapMode);
              } else {
                secNodes.sort((a, b) => {
                  const aEmpty = !a.sectionName;
                  const bEmpty = !b.sectionName;
                  if (aEmpty !== bEmpty) return aEmpty ? 1 : -1;
                  if (a.minPage !== b.minPage) return a.minPage - b.minPage;
                  if (a.minSeq !== b.minSeq) return a.minSeq - b.minSeq;
                  return compareNaturalZhLabels(a.label, b.label);
                });
              }

              const chapCreatedMs = secNodes.reduce((mx, s) => Math.max(mx, s.createdAtMs || 0), docCreatedMs);
              chapNodes.push({
                id: chapNodeId,
                type: 'bookchapter',
                label: chapLabel,
                pathLabel: title.label + ' › ' + chapLabel,
                icon: folderIconFor(chapNodeId, secNodes.length > 0),
                paperId: p.id,
                chapterNo: null,
                chapterKey: ck,
                chapterGroupName: gInfo.groupName,
                count: chapCount,
                minPage: gInfo.minPage,
                minSeq: gInfo.minSeq,
                createdAtMs: chapCreatedMs,
                createdLabel: formatFolderCreatedLabel(chapCreatedMs),
                children: secNodes
              });
            });

            if (!explicitBookMode) {
              chapNodes.sort((a, b) => {
                const aNone = a.chapterKey === 'none';
                const bNone = b.chapterKey === 'none';
                if (aNone !== bNone) return aNone ? 1 : -1;
                if (a.minPage !== b.minPage) return a.minPage - b.minPage;
                return compareNaturalZhLabels(a.label, b.label);
              });
            }
          } else {
            // 章 -> 小节 -> 统计元信息（章归属按页码锚定算，小节默认按书内页码与自然序排列）
            const useTocSections = qs.some(q => sectionOfQuestion(q) !== null);
            const chapMap = new Map();
            qs.forEach((q, qIdx) => {
              const secOv = secOverrides[String(q.id)];
              const tocSec = (!secOv && useTocSections) ? sectionOfQuestion(q) : null;
              const sec = secOv ? String(secOv.sectionName || '').trim() : String(tocSec || q.section || '').trim();
              const ch = secOv
                ? ((secOv.chapterNo !== null && secOv.chapterNo !== undefined)
                  ? secOv.chapterNo
                  : (secOv.chapterKey && secOv.chapterKey !== 'none' && Number.isFinite(Number(secOv.chapterKey)) ? Number(secOv.chapterKey) : null))
                : chapterOfQuestion(q);
              const ck = secOv
                ? String(secOv.chapterKey || ((ch === null || ch === undefined) ? 'none' : String(ch)))
                : ((ch === null || ch === undefined) ? 'none' : String(ch));
              if (!chapMap.has(ck)) chapMap.set(ck, new Map());
              const sm = chapMap.get(ck);
              const pageNo = (q.paperPage && q.paperPage > 0)
                ? q.paperPage
                : ((q.sourcePage && q.sourcePage > 0) ? q.sourcePage : Infinity);
              const numVal = (q.number !== null && q.number !== undefined && q.number !== '' && Number.isFinite(Number(q.number)))
                ? Number(q.number)
                : (qIdx + 1);
              const pubMs = q.publishedAt ? Date.parse(q.publishedAt) : NaN;
              const qCreatedMs = Number.isFinite(pubMs) ? pubMs : docCreatedMs;
              const prev = sm.get(sec);
              if (!prev) {
                sm.set(sec, { count: 1, minPage: pageNo, minSeq: numVal, maxCreatedMs: qCreatedMs, isTocSec: Boolean(tocSec) });
              } else {
                prev.count += 1;
                if (pageNo < prev.minPage) prev.minPage = pageNo;
                if (numVal < prev.minSeq) prev.minSeq = numVal;
                if (qCreatedMs > prev.maxCreatedMs) prev.maxCreatedMs = qCreatedMs;
              }
            });

            Array.from(chapMap.keys())
              .sort((a, b) => (a === 'none' ? 1 : b === 'none' ? -1 : Number(a) - Number(b)))
              .forEach(ck => {
                const sm = chapMap.get(ck);
                const ch = (ck === 'none') ? null : Number(ck);
                const chapCount = Array.from(sm.values()).reduce((s, info) => s + info.count, 0);
                if (!chapCount) return;          // 0 题的章不渲染：点进去是死路
                const chapLabel = ch === null
                  ? (chapMap.size === 1 ? '目录小节' : '其他小节')
                  : textbookChapterTitleOf(p, ch);
                const chapNodeId = 'bookchap:' + p.id + ':' + ck;
                const explicitChapMode = getExplicitFolderSortMode(chapNodeId) || explicitBookMode;

                let secNodes = Array.from(sm.entries()).map(([sec, info]) => {
                  // 生成与排序位置无关的稳定小节 ID，切换排序后选中态不丢失
                  const secSlug = sec ? textbookGroupKey(sec).slice(2) : 'empty';
                  const secCreatedMs = info.maxCreatedMs || docCreatedMs;
                  return {
                    id: 'booksec:' + p.id + ':' + ck + ':' + secSlug,
                    type: 'booksection',
                    label: sec || '（未标注小节）',
                    pathLabel: title.label + ' › ' + chapLabel + ' › ' + (sec || '（未标注小节）'),
                    icon: '📁',
                    paperId: p.id,
                    chapterNo: ch,
                    chapterKey: ck,
                    chapterGroupName: '',
                    sectionName: sec,
                    sectionMatchMode: info.isTocSec ? 'toc_section' : 'exact',
                    count: info.count,
                    minPage: info.minPage,
                    minSeq: info.minSeq,
                    createdAtMs: secCreatedMs,
                    createdLabel: formatFolderCreatedLabel(secCreatedMs),
                    children: []
                  };
                });

                if (explicitChapMode) {
                  secNodes = sortFolderTreeNodes(secNodes, explicitChapMode);
                } else {
                  secNodes.sort((a, b) => {
                    const aEmpty = !a.sectionName;
                    const bEmpty = !b.sectionName;
                    if (aEmpty !== bEmpty) return aEmpty ? 1 : -1;
                    if (a.minPage !== b.minPage) return a.minPage - b.minPage;
                    if (a.minSeq !== b.minSeq) return a.minSeq - b.minSeq;
                    return compareNaturalZhLabels(a.label, b.label);
                  });
                }

                const chapCreatedMs = secNodes.reduce((mx, s) => Math.max(mx, s.createdAtMs || 0), docCreatedMs);
                chapNodes.push({
                  id: chapNodeId,
                  type: 'bookchapter',
                  label: chapLabel,
                  pathLabel: title.label + ' › ' + chapLabel,
                  icon: folderIconFor(chapNodeId, secNodes.length > 0),
                  paperId: p.id,
                  chapterNo: ch,
                  chapterKey: ck,
                  chapterGroupName: '',
                  count: chapCount,
                  createdAtMs: chapCreatedMs,
                  createdLabel: formatFolderCreatedLabel(chapCreatedMs),
                  children: secNodes
                });
              });
          }
        }

        const combined = chapNodes.concat(attached).concat(childDocs);
        const bookChildren = explicitBookMode
          ? sortFolderTreeNodes(combined, explicitBookMode)
          : (customTree ? sortFolderTreeNodes(combined, booksGroupMode) : combined);
        const ov = overrides[String(p.id)] || { added: [], removed: [] };
        const delta = (Array.isArray(ov.added) ? ov.added.length : 0) - (Array.isArray(ov.removed) ? ov.removed.length : 0);
        const adjustedPublished = Math.max(0, Number(p.published || qs.length) + delta);
        const count = Math.max(adjustedPublished, docSet.size);
        const placement = placements[String(p.id)];
        const sortRaw = placement ? Number(placement.sortOrder) : NaN;
        nodes.push({
          id: bookNodeId,
          type: 'book',
          label: title.label,
          pathLabel: title.label,
          icon: folderIconFor(bookNodeId, bookChildren.length > 0),
          paperId: p.id,
          count,
          customTree,
          createdAtMs: docCreatedMs,
          createdLabel: formatFolderCreatedLabel(docCreatedMs),
          sortOrder: Number.isFinite(sortRaw) ? sortRaw : undefined,
          children: bookChildren
        });
      });
      return sortFolderTreeNodes(nodes, booksGroupMode);
    }

    function getFolderTreeRoots() {
      if (typeof assignTextbookChapters === 'function') assignTextbookChapters();
      const roots = [];
      roots.push({ id: 'all', type: 'all', label: '全部题库', icon: '\u{1F4DA}', count: questionsData.length, children: [] });

      // 收藏试题：常驻置顶展示，无论数量是否为 0 均展示，图标采用矢量爱心彻底区分评分五角星
      roots.push({ 
        id: 'smart:favorites', 
        type: 'smart', 
        smartKey: 'favorites', 
        label: '我收藏的试题', 
        icon: getHeartIconSvg(true, 'w-3.5 h-3.5'), 
        count: favoritesSet.size, 
        children: [] 
      });
      roots.push({
        id: 'smart:recent',
        type: 'smart',
        smartKey: 'recent',
        label: '最近浏览',
        icon: '🕑',
        count: readRecentQuestions().length,
        children: []
      });
      // 资源社区：和 Eagle 一样放在左栏快捷视图里，点开是站内弹窗，不改变题库筛选。
      roots.push({
        id: 'action:community',
        type: 'action',
        actionKey: 'community',
        label: '资源社区',
        icon: '🌐',
        count: '',
        children: []
      });

      // 标签紧挨「最近浏览」：常用入口靠上，别沉到文件夹后面。
      // 分区/分组/标签节点右侧数字一律 = 正式贴题的去重题数（与点选浏览一致）
      const tagIndexMap = typeof buildQuestionTagIndexMap === 'function' ? buildQuestionTagIndexMap() : null;
      const knowTags = buildTagTreeNodes('knowledge', { includeEmpty: true, tagIndexMap });
      const methTags = buildTagTreeNodes('method', { includeEmpty: true, tagIndexMap });
      const knowTagIds = tagCatalogue.filter(t => t.kind === 'knowledge' && t.active !== false).map(t => t.id);
      const methTagIds = tagCatalogue.filter(t => t.kind === 'method' && t.active !== false).map(t => t.id);
      const knowQuestionCount = countQuestionsForTagIdSet(knowTagIds, tagIndexMap);
      const methQuestionCount = countQuestionsForTagIdSet(methTagIds, tagIndexMap);
      const tagsSectionMode = resolveFolderSortMode('section:tags');
      const tagSectionChildren = sortFolderTreeNodes([
        {
          id: 'group:knowledge',
          type: 'group',
          label: '知识点',
          icon: '\u{1F3F7}',
          count: knowQuestionCount,
          tagKind: 'knowledge',
          createdAtMs: 0,
          createdLabel: '已贴题 ' + knowQuestionCount + ' 道 · 考点标签 ' + knowTagIds.length + ' 个',
          children: knowTags
        },
        {
          id: 'group:method',
          type: 'group',
          label: '解题方法',
          icon: '\u{1F9E9}',
          count: methQuestionCount,
          tagKind: 'method',
          createdAtMs: 0,
          createdLabel: '已贴题 ' + methQuestionCount + ' 道 · 方法标签 ' + methTagIds.length + ' 个',
          children: methTags
        }
      ], tagsSectionMode);
      roots.push({
        id: 'section:tags',
        type: 'section',
        sectionKind: 'tags',
        label: '标签',
        icon: '\u{1F4D3}',
        count: countQuestionsForTagIdSet(knowTagIds.concat(methTagIds), tagIndexMap),
        actionLabel: '+',
        actionTitle: '新建顶级标签（考点 ' + knowTagIds.length + ' · 方法 ' + methTagIds.length + '）',
        actionCall: 'event.stopPropagation(); promptCreateTreeTag(null, null)',
        children: tagSectionChildren
      });

      // NOTE: OneNote / 未分类 / 待补充考点标签 / AI核对 / 随机模式 / 标签管理中心 / 回收站
      // 已统一折叠收纳至左上角 ≡ 应用主菜单 (#eagleAppMainMenu)，避免左侧边栏冗长与功能重复。

      // 🔖 智能文件夹（动态筛选条件保存）
      const customSmartList = readCustomSmartFolders();
      const customSmartNodes = buildCustomSmartFolderTreeNodes();
      roots.push({
        id: 'section:custom',
        type: 'section',
        sectionKind: 'custom',
        label: '智能文件夹',
        icon: '🔖',
        count: customSmartList.length,
        folderCount: customSmartList.length,
        actionLabel: '+',
        actionTitle: '将当前筛选保存为智能文件夹',
        actionCall: 'event.stopPropagation(); saveCurrentAsSmartFolder(null)',
        // 空着就空着：靠分区右侧 + 新建，不再塞「组合筛选后点击 + …」说明行。
        children: customSmartNodes
      });

      // 📁 文件夹（Eagle 统一文件夹分组：自定义文件夹 + 试卷 + 教材版本，均支持建子文件夹/拖放/右键删除）
      const folderSectionMode = resolveFolderSortMode('section:folders');
      const papersGroupMode = getExplicitFolderSortMode('group:papers') || folderSectionMode;
      const booksGroupMode = getExplicitFolderSortMode('group:books') || folderSectionMode;
      const rootPlacedDocs = typeof buildPlacedDocTreeNodesForParent === 'function'
        ? buildPlacedDocTreeNodesForParent('section:folders', folderSectionMode, { chaptersAssigned: true })
        : [];
      const folderChildren = sortFolderTreeNodes(
        buildUserFolderTreeNodes(folderSectionMode).concat(rootPlacedDocs),
        folderSectionMode
      );
      const papers = buildPaperTreeNodes(papersGroupMode);
      const paperGroupSubfolders = buildUserFolderTreeNodesForParent('group:papers', papersGroupMode);
      if (papers.length || paperGroupSubfolders.length) {
        // 试卷与挂在「试卷」下的自建夹一起按当前排序键排，避免自建夹永远沉底。
        const paperKids = sortFolderTreeNodes(papers.concat(paperGroupSubfolders), papersGroupMode);
        folderChildren.push({
          id: 'group:papers',
          type: 'group',
          label: '试卷',
          icon: folderIconFor('group:papers', paperKids.length > 0),
          count: papers.reduce((s, p) => s + p.count, 0),
          children: paperKids
        });
      }

      const books = buildTextbookTreeNodes(booksGroupMode, { skipAssign: true });
      const bookGroupSubfolders = buildUserFolderTreeNodesForParent('group:books', booksGroupMode);
      if (books.length || bookGroupSubfolders.length) {
        const bookKids = sortFolderTreeNodes(books.concat(bookGroupSubfolders), booksGroupMode);
        folderChildren.push({
          id: 'group:books',
          type: 'group',
          label: '教材版本',
          icon: folderIconFor('group:books', bookKids.length > 0),
          count: books.reduce((s, b) => s + b.count, 0),
          children: bookKids
        });
      }

      const allPublishedDocsCount = papersData.filter(p => (p.published || 0) > 0).length;
      const totalFolderCount = readUserFolders().length + allPublishedDocsCount;
      roots.push({
        id: 'section:folders',
        type: 'section',
        sectionKind: 'folders',
        label: '文件夹',
        icon: '📁',
        count: questionsData.length,
        folderCount: totalFolderCount,
        actionLabel: '+',
        actionTitle: '新建文件夹',
        actionCall: 'event.stopPropagation(); createUserFolder(null)',
        children: folderChildren
      });

      return roots;
    }

    function collectTagIds(node) {
      const out = [];
      const walk = (n) => {
        if (n.type === 'tag' && n.tagId) out.push(n.tagId);
        (n.children || []).forEach(walk);
      };
      walk(node);
      return out;
    }

    function escapeInlineJsArg(val) {
      return String(val || '').replace(/\\/g, '\\\\').replace(/'/g, "\\'");
    }

    function renderFolderTreeNode(node, depth, parentId = null) {
      folderNodeRegistry.set(node.id, node);
      folderParentRegistry.set(node.id, parentId);
      const hasKids = !!(node.children && node.children.length);
      const isExpanded = folderTreeState.expanded.has(node.id);
      const isActive = folderTreeState.activeId === node.id;
      const kw = folderTreeState.search;
      const safeNodeId = escapeInlineJsArg(node.id);

      if (node.type === 'hint') {
        if (kw) return '';
        let act = 'saveCurrentAsSmartFolder(null)';
        if (node.hintAction === 'create_uf') act = 'createUserFolder(null)';
        else if (node.hintAction === 'create_tag_knowledge') act = "promptCreateTreeTag(null, 'knowledge')";
        else if (node.hintAction === 'create_tag_method') act = "promptCreateTreeTag(null, 'method')";
        else if (node.hintAction === 'create_csf') act = 'saveCurrentAsSmartFolder(null)';
        return `<div onclick="${act}" class="flex items-center gap-1.5 rounded-md px-2 py-1 text-[10px] text-slate-400 hover:text-emerald-700 hover:bg-slate-100/80 cursor-pointer select-none"><span class="opacity-70">${node.icon}</span><span class="truncate">${escapeHtml(node.label)}</span></div>`;
      }

      let selfMatch = !kw || String(node.label).toLowerCase().includes(kw);
      let kidsHtml = '';
      if (hasKids) {
        const nextDepth = node.type === 'section' ? depth : depth + 1;
        const kidHtmls = [];
        node.children.forEach(c => {
          const h = renderFolderTreeNode(c, nextDepth, node.id);
          if (h) { kidHtmls.push(h); if (c.type !== 'hint') selfMatch = true; }
        });
        if (isExpanded || kw) {
          const wrapClass = node.type === 'section'
            ? 'space-y-0.5 mt-0.5'
            : 'ml-2.5 border-l border-slate-200 pl-1 space-y-0.5';
          kidsHtml = '<div class="' + wrapClass + '" data-ftree-kids="' + escapeHtml(node.id) + '">' + kidHtmls.join('') + '</div>';
        }
      }
      if (!selfMatch) return '';

      if (node.type === 'section') {
        const dropAttr = (node.sectionKind === 'folders' || node.sectionKind === 'custom')
          ? ` ondragover="handleFolderDragOver(event, '${safeNodeId}', this)" ondragleave="handleFolderDragLeave(event, this)" ondrop="handleFolderDrop(event, '${safeNodeId}', this)"`
          : '';
        const actionBtn = node.actionCall
          ? `<button onclick="${node.actionCall}" class="eagle-tree-action-btn w-4 h-4 rounded flex items-center justify-center text-slate-400 hover:text-emerald-700 hover:bg-emerald-50 text-xs font-bold leading-none cursor-pointer"${node.actionTitle ? ` data-tip-title="${escapeHtml(node.actionTitle)}"` : ''}>${node.actionLabel || '+'}</button>`
          : '';
        const sectionCount = node.folderCount !== undefined ? node.folderCount : node.count;
        const sectionCountLabel = (sectionCount !== null && sectionCount !== undefined && sectionCount !== '')
          ? ` (${sectionCount})`
          : '';
        return `<div id="ftree-${escapeHtml(node.id)}" class="mt-2 pt-1.5 border-t border-slate-200/70 first:mt-0 first:pt-0 first:border-t-0">` +
          `<div class="flex items-center justify-between px-1.5 py-0.5 rounded text-[10px] font-bold text-slate-400 hover:text-slate-700 hover:bg-slate-100/60 select-none" data-folder-drop="${escapeHtml(node.id)}" oncontextmenu="handleFolderTreeContextMenu(event, '${safeNodeId}')"${dropAttr}>` +
            `<div class="flex items-center gap-1 min-w-0 cursor-pointer flex-1" onclick="toggleFolderNode('${safeNodeId}')">` +
              `<span class="w-3 inline-flex items-center justify-center text-[9px]">${isExpanded ? '▾' : '▸'}</span>` +
              `<span class="truncate tracking-wide">${escapeHtml(node.label)}${sectionCountLabel}</span>` +
            `</div>` +
            `<div class="flex items-center gap-1 shrink-0">` +
              actionBtn +
            `</div>` +
          `</div>` +
          kidsHtml +
        `</div>`;
      }

      if (node.type === 'trash') {
        const trashCls = isActive
          ? 'bg-red-50 text-red-700 font-semibold border border-red-200/70'
          : 'text-slate-600 hover:bg-red-50/50 hover:text-red-700';
        const badgeCls = isActive
          ? 'text-red-700'
          : (node.count > 0 ? 'text-red-500 font-semibold' : 'text-slate-400');
        return `<div class="flex items-center justify-between rounded-md px-1.5 py-1 transition-colors cursor-pointer ${trashCls}" onclick="applyFolderNode('${safeNodeId}')" oncontextmenu="handleFolderTreeContextMenu(event, '${safeNodeId}')">` +
          `<div class="flex items-center gap-1 min-w-0 flex-1">` +
            `<span class="w-3 inline-block shrink-0"></span>` +
            `<span class="text-[11px] shrink-0">${node.icon}</span>` +
            `<span class="truncate text-[11px]">${escapeHtml(node.label)}</span>` +
          `</div>` +
          `<span class="font-mono text-[10px] shrink-0 ml-1 ${badgeCls}">${node.count}</span>` +
        `</div>`;
      }

      const arrow = hasKids
        ? '<span onclick="event.stopPropagation(); toggleFolderNode(\'' + safeNodeId + '\', event)" class="w-3 h-3 inline-flex items-center justify-center text-slate-400 hover:text-slate-700 cursor-pointer select-none shrink-0">' + (isExpanded ? '▾' : '▸') + '</span>'
        : '<span class="w-3 inline-block shrink-0"></span>';

      const canDragFolder = (node.type === 'userfolder' || node.type === 'custom' || node.type === 'tag' || node.type === 'paper' || node.type === 'book');
      const canAcceptDrop = (
        node.type === 'userfolder' ||
        node.type === 'custom' ||
        node.type === 'paper' ||
        node.type === 'book' ||
        node.type === 'tag' ||
        (node.type === 'group' && (node.id === 'group:papers' || node.id === 'group:books'))
      );
      const dragAttr = canDragFolder
        ? ` draggable="true" ondragstart="handleFolderDragStart(event, '${safeNodeId}')" ondragend="handleFolderDragEnd(event)"`
        : '';
      const dropAttr = canAcceptDrop
        ? ` ondragover="handleFolderDragOver(event, '${safeNodeId}', this)" ondragleave="handleFolderDragLeave(event, this)" ondrop="handleFolderDrop(event, '${safeNodeId}', this)"`
        : '';
      const countDisplay = (node.count === '' || node.count === null || node.count === undefined) ? '' : node.count;
      const fullPathParts = [];
      {
        let curPathId = node.id;
        const seenPathIds = new Set();
        while (curPathId && !seenPathIds.has(curPathId)) {
          seenPathIds.add(curPathId);
          const pathNode = folderNodeRegistry.get(curPathId);
          if (!pathNode) break;
          if (pathNode.type !== 'section') {
            const pathLabel = String(pathNode.label || '').trim();
            if (pathLabel) fullPathParts.unshift(pathLabel);
          }
          curPathId = folderParentRegistry.get(curPathId);
        }
      }
      const hasParentPath = fullPathParts.length > 1 && (
        node.type === 'userfolder' ||
        node.type === 'paper' ||
        node.type === 'book' ||
        node.type === 'book_chapter' ||
        node.type === 'book_section' ||
        node.type === 'custom'
      );
      const pathText = hasParentPath ? ('路径：' + fullPathParts.join(' / ')) : '';
      const rawTipBody = [pathText, node.createdLabel || (node.type === 'tag' ? '拖题贴标；拖标签改归属，按住 Alt 可多父' : '')].filter(Boolean).join(' · ');
      const tipTitle = escapeHtml(node.label || '');
      const tipBody = escapeHtml(rawTipBody);
      const timeTip = tipTitle
        ? ` data-tip-title="${tipTitle}"${tipBody ? ` data-tip-body="${tipBody}"` : ''} data-tip-when-truncated="1"${hasParentPath ? ' data-tip-always="1"' : ''}`
        : '';
      const isMethodTag = node.type === 'tag' && node.tagKind === 'method';
      const activeCls = isActive
        ? (isMethodTag ? 'bg-violet-50 text-violet-900 font-semibold' : 'bg-emerald-50 text-emerald-900 font-semibold')
        : 'text-slate-600 hover:bg-slate-100';
      const countCls = isActive
        ? (isMethodTag ? 'text-violet-700' : 'text-emerald-700')
        : 'text-slate-400';
      let tagDot = '';
      if (node.type === 'tag' && node.tagId) {
        const meta = tagCatalogue.find(t => String(t.id) === String(node.tagId));
        if (meta && meta.color) {
          tagDot = '<span class="w-1.5 h-1.5 rounded-full shrink-0 ring-1 ring-black/5" style="background:' + escapeHtml(meta.color) + '"></span>';
        } else {
          tagDot = '<span class="w-1.5 h-1.5 rounded-full shrink-0 ' + (isMethodTag ? 'bg-violet-400' : 'bg-emerald-400') + '"></span>';
        }
      }

      return '<div id="ftree-' + escapeHtml(node.id) + '" tabindex="-1" data-folder-enterable="1" class="flex items-center justify-between rounded-md px-1.5 py-1 transition-colors ' +
        activeCls +
        '"' +
        dragAttr + dropAttr + timeTip +
        ' oncontextmenu="handleFolderTreeContextMenu(event, \'' + safeNodeId + '\')">' +
        '<div class="flex items-center gap-1 min-w-0 cursor-pointer flex-1" onclick="applyFolderNode(\'' + safeNodeId + '\', true)"' +
        (hasKids
          ? ' ondblclick="event.stopPropagation(); toggleFolderByDoubleClick(\'' + safeNodeId + '\')"'
          : '') +
        '>' +
        arrow +
        tagDot +
        '<span class="text-[11px] shrink-0">' + node.icon + '</span>' +
        '<span class="truncate text-[11px]" data-tree-label="' + safeNodeId + '">' + escapeHtml(node.label) + '</span>' +
        '</div>' +
        '<span class="font-mono text-[10px] shrink-0 ml-1 ' + countCls + '">' + countDisplay + '</span>' +
        '</div>' + kidsHtml;
    }

    function renderFolderTree() {
      const container = document.getElementById('folderTreeContainer');
      if (!container) return;
      folderNodeRegistry.clear();
      folderParentRegistry.clear();
      const roots = getFolderTreeRoots();
      const html = roots.map(r => renderFolderTreeNode(r, 0, null)).filter(Boolean).join('');
      container.innerHTML = html || '<div class="py-2 text-center text-[11px] text-slate-400">没有匹配的文件夹</div>';
      if (typeof paintFolderKeyboardCursor === 'function') paintFolderKeyboardCursor();
      const sel = document.getElementById('treeSortSelect');
      if (sel && sel.value !== currentPaperSort) sel.value = currentPaperSort;
      updateEagleAppMainMenuCounts();
    }

    function ensureExpandedFolderInView(nodeId) {
      const container = document.getElementById('folderTreeContainer');
      if (!container || !nodeId) return false;
      const header = document.getElementById('ftree-' + nodeId);
      if (!header) return false;
      let kids = null;
      try {
        const safe = (window.CSS && typeof CSS.escape === 'function')
          ? CSS.escape(nodeId)
          : String(nodeId).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
        kids = container.querySelector('[data-ftree-kids="' + safe + '"]');
      } catch (_) {
        kids = null;
      }
      const endEl = kids || header;
      const cRect = container.getBoundingClientRect();
      const hRect = header.getBoundingClientRect();
      const eRect = endEl.getBoundingClientRect();
      if (!cRect.height) return false;

      const pad = 6;
      let delta = 0;
      const blockHeight = eRect.bottom - hRect.top;
      if (blockHeight > cRect.height - pad * 2) {
        // 子项比视口还高：把标题钉在顶部，先露出展开内容的开头。
        delta = hRect.top - cRect.top - pad;
      } else if (eRect.bottom > cRect.bottom - pad) {
        // 只滚到刚好把整块展开内容收入视口，尽量少动。
        delta = eRect.bottom - (cRect.bottom - pad);
        if (hRect.top - delta < cRect.top + pad) {
          delta = hRect.top - cRect.top - pad;
        }
      } else if (hRect.top < cRect.top + pad) {
        delta = hRect.top - cRect.top - pad;
      }
      if (Math.abs(delta) < 1) return false;
      if (typeof container.scrollBy === 'function') {
        container.scrollBy({ top: delta, behavior: 'smooth' });
      } else {
        container.scrollTop = (container.scrollTop || 0) + delta;
      }
      return true;
    }

    function collapseFolderBranch(nodeId) {
      const root = folderNodeRegistry.get(nodeId);
      if (!root) return;
      const seen = new Set();
      const stack = [root];
      let changed = false;
      while (stack.length) {
        const node = stack.pop();
        if (!node || seen.has(node.id)) continue;
        seen.add(node.id);
        if (folderTreeState.expanded.delete(node.id)) changed = true;
        const kids = node.children || [];
        for (let i = 0; i < kids.length; i += 1) stack.push(kids[i]);
      }
      if (!changed) return;
      writeExpandedFolderNodes();
      renderFolderTree();
    }

    function toggleFolderNode(nodeId, triggerEvent = null) {
      const restoreFocus = triggerEvent && typeof eventTargetInFolderTree === 'function' && eventTargetInFolderTree(triggerEvent);
      const willExpand = !folderTreeState.expanded.has(nodeId);
      if (willExpand) folderTreeState.expanded.add(nodeId);
      else folderTreeState.expanded.delete(nodeId);
      writeExpandedFolderNodes();
      renderFolderTree();
      if (restoreFocus && typeof focusFolderKeyboardRow === 'function') focusFolderKeyboardRow(nodeId);
      if (willExpand) {
        // 等 DOM 落稳再滚：展开内容若在左栏下方屏幕外，自动滑到眼前。
        const run = () => ensureExpandedFolderInView(nodeId);
        if (typeof requestAnimationFrame === 'function') requestAnimationFrame(run);
        else run();
      }
    }

    /** 双击：收着的展开一层；已经展开的连同下级一起收起。 */
    function toggleFolderByDoubleClick(nodeId) {
      if (!nodeId || !folderNodeRegistry.get(nodeId)) return;
      if (folderTreeState.expanded.has(nodeId)) {
        collapseFolderBranch(nodeId);
        return;
      }
      toggleFolderNode(nodeId);
    }

    function handleTreeSearch(val) {
      folderTreeState.search = (val || '').trim().toLowerCase();
      renderFolderTree();
    }

    // ================= 拖放归档（题目 -> 文件夹，文件夹/智能文件夹互移嵌套） =================
    function readDragPayload(e) {
      if (window.__eagleDragPayload) return window.__eagleDragPayload;
      try {
        const raw = e && e.dataTransfer ? e.dataTransfer.getData('text/plain') : '';
        if (raw && raw.startsWith('{')) return JSON.parse(raw);
      } catch (err) {}
      return null;
    }

    function clearQuestionDragGhost() {
      const ghost = window.__eagleQDragGhost;
      if (ghost && ghost.parentNode) {
        try { ghost.parentNode.removeChild(ghost); } catch (err) {}
      }
      window.__eagleQDragGhost = null;
    }

    function clearQuestionDraggingSource() {
      const ids = window.__eagleQDragIds || [];
      ids.forEach(id => {
        const el = document.getElementById('qcard_' + id);
        if (el) el.classList.remove('q-dragging');
      });
      window.__eagleQDragIds = null;
    }

    /** Eagle 式拖题角标：题号/题名 + 数量，代替浏览器默认整卡半透明幽灵。 */
    function buildQuestionDragGhost(ids) {
      const list = Array.isArray(ids) ? ids.map(String) : [];
      const count = list.length || 1;
      const first = questionsData.find(q => String(q.id) === list[0]);
      let title = '题目';
      if (first) {
        try {
          title = (typeof getQuestionDisplayName === 'function' && getQuestionDisplayName(first))
            || (typeof questionIdentity === 'function' && questionIdentity(first))
            || title;
        } catch (err) {}
      }
      title = String(title || '题目').replace(/\s+/g, ' ').trim();
      if (title.length > 22) title = title.slice(0, 21) + '…';
      const sub = count > 1 ? ('已选 ' + count + ' 道 · 拖到文件夹') : '拖到左侧文件夹归档';
      const ghost = document.createElement('div');
      ghost.className = 'eagle-q-drag-ghost';
      ghost.setAttribute('aria-hidden', 'true');
      ghost.innerHTML =
        '<span class="eqd-icon" aria-hidden="true">📄</span>' +
        '<span class="eqd-body">' +
          '<span class="eqd-label"></span>' +
          '<span class="eqd-sub"></span>' +
        '</span>' +
        (count > 1 ? ('<span class="eqd-badge">' + count + '</span>') : '');
      ghost.querySelector('.eqd-label').textContent = title;
      ghost.querySelector('.eqd-sub').textContent = sub;
      // 先放在视口内让浏览器截到真实尺寸（含微旋转），截完立刻挪出屏幕。
      ghost.style.top = '0px';
      ghost.style.left = '0px';
      ghost.style.transform = 'rotate(-2deg)';
      document.body.appendChild(ghost);
      return ghost;
    }

    function pulseFolderDropReceive(el) {
      if (!el) return;
      el.classList.remove('ftree-drop-receive-pulse');
      // 强制重启动画
      void el.offsetWidth;
      el.classList.add('ftree-drop-receive-pulse');
      window.setTimeout(() => {
        try { el.classList.remove('ftree-drop-receive-pulse'); } catch (err) {}
      }, 450);
    }

    function handleQuestionDragStart(e, qid) {
      const ids = (selectedQuestionIds.has(qid) && selectedQuestionIds.size > 1)
        ? Array.from(selectedQuestionIds)
        : [qid];
      const payload = { kind: 'questions', ids };
      window.__eagleDragPayload = payload;
      window.__eagleQDragIds = ids.map(String);
      clearQuestionDragGhost();
      ids.forEach(id => {
        const el = document.getElementById('qcard_' + id);
        if (el) el.classList.add('q-dragging');
      });
      try {
        if (e && e.dataTransfer) {
          e.dataTransfer.effectAllowed = 'copyMove';
          e.dataTransfer.setData('text/plain', JSON.stringify(payload));
          const ghost = buildQuestionDragGhost(ids);
          window.__eagleQDragGhost = ghost;
          // 热点偏左上，角标大致挂在指针右下，像 Eagle 捏着素材走
          e.dataTransfer.setDragImage(ghost, 18, 14);
          requestAnimationFrame(() => {
            if (window.__eagleQDragGhost === ghost) {
              ghost.style.top = '-9999px';
              ghost.style.left = '-9999px';
            }
          });
        }
      } catch (err) {}
    }

    function handleQuestionDragEnd() {
      clearQuestionDragGhost();
      clearQuestionDraggingSource();
      window.__eagleDragPayload = null;
      clearAllFolderDropVisuals();
    }

    function clearFolderDropVisual(el) {
      if (!el) return;
      el.classList.remove(
        'ring-2', 'ring-emerald-400', 'ring-violet-400', 'bg-emerald-50/80',
        'ftree-drop-before', 'ftree-drop-after', 'ftree-drop-into', 'ftree-drop-tag-alt',
        'ftree-drop-receive'
      );
    }

    function clearAllFolderDropVisuals() {
      try {
        document.querySelectorAll(
          '#folderTreeContainer .ftree-drop-before, #folderTreeContainer .ftree-drop-after, #folderTreeContainer .ftree-drop-into, #folderTreeContainer .ftree-drop-receive, #folderTreeContainer .ring-2'
        ).forEach(clearFolderDropVisual);
      } catch (err) {}
    }

    /** 指针落在行的上 30% / 下 30% / 中间 → before / after / into（Eagle 同级插线）。 */
    function getFolderDropZoneFromEvent(e, el) {
      if (!e || !el || typeof el.getBoundingClientRect !== 'function') return 'into';
      const rect = el.getBoundingClientRect();
      const h = Math.max(rect.height, 1);
      const ratio = (e.clientY - rect.top) / h;
      if (ratio < 0.3) return 'before';
      if (ratio > 0.7) return 'after';
      return 'into';
    }

    function resolveFolderDropZone(e, el, payload, targetNode) {
      if (!payload || payload.kind !== 'folder') return 'into';
      if (payload.folderType === 'tag') return 'into';
      if (!targetNode) return 'into';
      if (targetNode.type === 'section' || targetNode.type === 'group') {
        return 'into';
      }
      const isUnifiedSource = (payload.folderType === 'userfolder' || payload.folderType === 'paper' || payload.folderType === 'book');
      const isUnifiedTarget = (targetNode.type === 'userfolder' || targetNode.type === 'paper' || targetNode.type === 'book');
      if (isUnifiedSource) {
        if (!isUnifiedTarget) return 'into';
        return getFolderDropZoneFromEvent(e, el);
      }
      if (payload.folderType === 'custom' && targetNode.type !== 'custom') return 'into';
      return getFolderDropZoneFromEvent(e, el);
    }

    function applyFolderDropVisual(el, zone, payload, e) {
      clearFolderDropVisual(el);
      if (!el) return;
      if (payload && payload.kind === 'questions') {
        el.classList.add('ftree-drop-receive');
        return;
      }
      if (payload && payload.kind === 'folder' && payload.folderType === 'tag' && e && e.altKey) {
        el.classList.add('ftree-drop-into', 'ftree-drop-tag-alt');
        return;
      }
      if (zone === 'before') el.classList.add('ftree-drop-before');
      else if (zone === 'after') el.classList.add('ftree-drop-after');
      else el.classList.add('ftree-drop-into');
    }

    function handleFolderDragStart(e, nodeId) {
      e.stopPropagation();
      const node = folderNodeRegistry.get(nodeId);
      if (!node || (node.type !== 'userfolder' && node.type !== 'custom' && node.type !== 'tag' && node.type !== 'paper' && node.type !== 'book')) return;
      const payload = {
        kind: 'folder',
        nodeId,
        folderType: node.type,
        itemId: node.type === 'tag'
          ? node.tagId
          : ((node.type === 'paper' || node.type === 'book') ? node.paperId : (node.folderId || node.customId))
      };
      window.__eagleDragPayload = payload;
      window.__eagleFolderDragEl = e && e.currentTarget ? e.currentTarget : null;
      if (window.__eagleFolderDragEl) window.__eagleFolderDragEl.classList.add('ftree-dragging');
      try {
        if (e && e.dataTransfer) {
          e.dataTransfer.effectAllowed = 'move';
          e.dataTransfer.setData('text/plain', JSON.stringify(payload));
        }
      } catch (err) {}
    }

    function handleFolderDragEnd() {
      if (window.__eagleFolderDragEl) {
        try { window.__eagleFolderDragEl.classList.remove('ftree-dragging'); } catch (err) {}
      }
      window.__eagleFolderDragEl = null;
      window.__eagleDragPayload = null;
      clearAllFolderDropVisuals();
    }

    function canAcceptFolderDrop(payload, targetNode, zone) {
      if (!payload || !targetNode) return false;
      const dropZone = zone || 'into';
      if (payload.kind === 'questions') {
        return targetNode.type === 'userfolder' || targetNode.type === 'paper' || targetNode.type === 'book' || targetNode.type === 'tag';
      }
      if (payload.kind === 'folder') {
        if (payload.folderType === 'tag') {
          if (targetNode.type !== 'tag' || !targetNode.tagId) return false;
          if (String(targetNode.tagId) === String(payload.itemId)) return false;
          if (isTagDescendantOf(payload.itemId, targetNode.tagId)) return false;
          const src = tagCatalogue.find(t => String(t.id) === String(payload.itemId));
          const dst = tagCatalogue.find(t => String(t.id) === String(targetNode.tagId));
          if (!src || !dst || src.kind !== dst.kind) return false;
          return true;
        }
        if (payload.folderType === 'userfolder' || payload.folderType === 'paper' || payload.folderType === 'book') {
          const list = readUserFolders();
          const isDoc = payload.folderType === 'paper' || payload.folderType === 'book';
          const movedTreeId = isDoc
            ? (payload.nodeId || (payload.folderType + ':' + payload.itemId))
            : payload.itemId;
          if (dropZone === 'before' || dropZone === 'after') {
            if (targetNode.type !== 'userfolder' && targetNode.type !== 'paper' && targetNode.type !== 'book') return false;
            const targetTreeId = targetNode.type === 'userfolder' ? targetNode.folderId : targetNode.id;
            if (!targetTreeId || targetTreeId === movedTreeId) return false;
            let newParentId = null;
            if (targetNode.type === 'userfolder') {
              const anchor = list.find(x => x.id === targetNode.folderId);
              if (!anchor) return false;
              newParentId = anchor.parentId || null;
            } else {
              const eff = typeof getEffectiveDocParentId === 'function'
                ? getEffectiveDocParentId(targetNode.paperId, targetNode.type, list)
                : (targetNode.type === 'book' ? 'group:books' : 'group:papers');
              newParentId = eff === 'section:folders' ? null : eff;
            }
            if (newParentId && isFolderDescendantOrSelf(list, movedTreeId, newParentId)) {
              return false;
            }
            return canPlaceFolderUnderParent(list, movedTreeId, newParentId, false);
          }
          let targetParentId = null;
          if (targetNode.type === 'section' && targetNode.sectionKind === 'folders') {
            targetParentId = isDoc ? 'section:folders' : null;
          } else if (targetNode.type === 'userfolder' && targetNode.folderId !== movedTreeId) {
            targetParentId = targetNode.folderId;
          } else if ((targetNode.type === 'paper' || targetNode.type === 'book') && targetNode.id !== movedTreeId) {
            targetParentId = targetNode.id;
          } else if (targetNode.type === 'group' && (targetNode.id === 'group:papers' || targetNode.id === 'group:books')) {
            targetParentId = targetNode.id;
          } else {
            return false;
          }
          if (targetParentId && targetParentId !== 'section:folders' && isFolderDescendantOrSelf(list, movedTreeId, targetParentId)) {
            return false;
          }
          return canPlaceFolderUnderParent(list, movedTreeId, targetParentId, false);
        }
        if (payload.folderType === 'custom') {
          const list = readCustomSmartFolders();
          if (dropZone === 'before' || dropZone === 'after') {
            if (targetNode.type !== 'custom' || targetNode.customId === payload.itemId) return false;
            const anchor = list.find(x => x.id === targetNode.customId);
            if (!anchor) return false;
            const newParentId = anchor.parentId || null;
            if (newParentId && isFolderDescendantOrSelf(list, payload.itemId, newParentId)) return false;
            return canPlaceFolderUnderParent(list, payload.itemId, newParentId, true);
          }
          let targetParentId = null;
          if (targetNode.type === 'section' && targetNode.sectionKind === 'custom') {
            targetParentId = null;
          } else if (targetNode.type === 'custom' && targetNode.customId !== payload.itemId) {
            targetParentId = targetNode.customId;
          } else {
            return false;
          }
          if (targetParentId && isFolderDescendantOrSelf(list, payload.itemId, targetParentId)) {
            return false;
          }
          return canPlaceFolderUnderParent(list, payload.itemId, targetParentId, true);
        }
      }
      return false;
    }

    function handleFolderDragOver(e, targetNodeId, el) {
      const targetNode = folderNodeRegistry.get(targetNodeId);
      const payload = readDragPayload(e);
      const zone = resolveFolderDropZone(e, el, payload, targetNode);
      if (!canAcceptFolderDrop(payload, targetNode, zone)) {
        clearFolderDropVisual(el);
        return;
      }
      e.preventDefault();
      if (e.dataTransfer) {
        if (payload.kind === 'questions') e.dataTransfer.dropEffect = 'copy';
        else if (payload.folderType === 'tag' && e.altKey) e.dataTransfer.dropEffect = 'copy';
        else e.dataTransfer.dropEffect = 'move';
      }
      applyFolderDropVisual(el, zone, payload, e);
    }

    function handleFolderDragLeave(e, el) {
      if (e && el && e.relatedTarget && typeof el.contains === 'function' && el.contains(e.relatedTarget)) return;
      clearFolderDropVisual(el);
    }

    function handleFolderDrop(e, targetNodeId, el) {
      e.preventDefault();
      e.stopPropagation();
      const payload = readDragPayload(e);
      const targetNode = folderNodeRegistry.get(targetNodeId);
      const zone = resolveFolderDropZone(e, el, payload, targetNode);
      clearFolderDropVisual(el);
      window.__eagleDragPayload = null;
      if (!canAcceptFolderDrop(payload, targetNode, zone)) return;

      if (payload.kind === 'questions') {
        if (targetNode.type === 'userfolder') {
          addQuestionsToUserFolder(payload.ids, targetNode.folderId);
          pulseFolderDropReceive(el);
        } else if (targetNode.type === 'paper' || targetNode.type === 'book') {
          addQuestionsToFolderTarget(payload.ids, targetNode.id);
          pulseFolderDropReceive(el);
        } else if (targetNode.type === 'tag') {
          assignTagToQuestions(targetNode.tagId, payload.ids);
          pulseFolderDropReceive(el);
        }
      } else if (payload.kind === 'folder') {
        if (payload.folderType === 'tag') {
          const addOnly = !!(e && e.altKey);
          reparentTagByDrop(payload.itemId, targetNode.tagId, addOnly);
        } else if (payload.folderType === 'userfolder') {
          if (zone === 'before' || zone === 'after') {
            const anchorTreeId = targetNode.type === 'userfolder' ? targetNode.folderId : targetNode.id;
            if (targetNode.type === 'userfolder' && typeof reorderUserFolderAmongSiblings === 'function' && typeof getEffectiveDocParentId !== 'function') {
              reorderUserFolderAmongSiblings(payload.itemId, targetNode.folderId, zone);
            } else if (typeof reorderUnifiedSiblingNode === 'function') {
              reorderUnifiedSiblingNode(payload.itemId, anchorTreeId, zone);
            } else {
              reorderUserFolderAmongSiblings(payload.itemId, targetNode.folderId, zone);
            }
          } else {
            let newParentId = null;
            if (targetNode.type === 'userfolder') newParentId = targetNode.folderId;
            else if (isSystemFolderParentId(targetNode.id)) newParentId = targetNode.id;
            moveUserFolder(payload.itemId, newParentId);
          }
        } else if (payload.folderType === 'paper' || payload.folderType === 'book') {
          const movedDocNodeId = payload.nodeId || (payload.folderType + ':' + payload.itemId);
          if (zone === 'before' || zone === 'after') {
            const anchorTreeId = targetNode.type === 'userfolder' ? targetNode.folderId : targetNode.id;
            if (typeof reorderUnifiedSiblingNode === 'function') {
              reorderUnifiedSiblingNode(movedDocNodeId, anchorTreeId, zone);
            }
          } else {
            let newParentId = 'section:folders';
            if (targetNode.type === 'userfolder') newParentId = targetNode.folderId;
            else if (isSystemFolderParentId(targetNode.id)) newParentId = targetNode.id;
            else if (targetNode.type === 'section' && targetNode.sectionKind === 'folders') newParentId = 'section:folders';
            if (typeof moveDocFolder === 'function') {
              moveDocFolder(movedDocNodeId, newParentId);
            }
          }
        } else if (payload.folderType === 'custom') {
          if (zone === 'before' || zone === 'after') {
            reorderCustomSmartFolderAmongSiblings(payload.itemId, targetNode.customId, zone);
          } else {
            const newParentId = targetNode.type === 'custom' ? targetNode.customId : null;
            moveCustomSmartFolder(payload.itemId, newParentId);
          }
        }
      }
    }

    // ================= 文件夹选择弹窗（题目归档 / 文件夹移动） =================
    function buildFlattenedFolderOptions(list, excludedIds) {
      const byParent = new Map();
      (list || []).forEach(item => {
        const pid = item.parentId && list.some(p => p.id === item.parentId) ? item.parentId : '__root__';
        if (!byParent.has(pid)) byParent.set(pid, []);
        byParent.get(pid).push(item);
      });
      const out = [];
      const walk = (pid, depth) => {
        (byParent.get(pid) || []).forEach(item => {
          out.push({ item, depth, disabled: !!(excludedIds && excludedIds.has(item.id)) });
          walk(item.id, depth + 1);
        });
      };
      walk('__root__', 0);
      return out;
    }

    let folderPickerExpanded = new Set();
    let folderPickerSearch = '';
    const folderPickerNodeMeta = new Map();

    function normalizePickerParentId(rawPid) {
      const pid = String(rawPid || '').trim();
      if (!pid) return '';
      return pid.startsWith('userfolder:') ? pid.slice('userfolder:'.length) : pid;
    }

    function togglePickerNodeExpand(expandKey) {
      if (!expandKey) return;
      if (folderPickerExpanded.has(expandKey)) folderPickerExpanded.delete(expandKey);
      else folderPickerExpanded.add(expandKey);
      renderFolderPickerTreeList();
    }

    function handleFolderPickerSearch(val) {
      folderPickerSearch = String(val || '').trim().toLowerCase();
      renderFolderPickerTreeList();
    }

    function initFolderPickerExpandedState(mode, list, isCustom, bookNodes, qids) {
      folderPickerExpanded = new Set(['group:papers', 'group:books']);
      const byId = new Map((list || []).map(x => [x.id, x]));
      (list || []).forEach(item => {
        const pid = normalizePickerParentId(item.parentId);
        if (pid && byId.has(pid)) {
          folderPickerExpanded.add('uf:' + pid);
        } else if (pid && !isCustom && isActiveSystemFolderParentId(pid)) {
          folderPickerExpanded.add(pid);
        }
      });
      if (mode !== 'assign') return;

      const selectedSet = new Set((qids || []).map(String));
      const activeId = typeof folderTreeState !== 'undefined' ? String(folderTreeState.activeId || '') : '';
      let totalBookSections = 0;
      (bookNodes || []).forEach(bn => {
        folderPickerExpanded.add(bn.id);
        (bn.children || []).forEach(ch => {
          if (ch.type === 'bookchapter') {
            totalBookSections += (ch.children || []).length;
          }
        });
      });

      const expandAllBookChaps = totalBookSections <= 60;
      (bookNodes || []).forEach(bn => {
        (bn.children || []).forEach(ch => {
          if (ch.type !== 'bookchapter') return;
          if (expandAllBookChaps || activeId === ch.id || activeId.startsWith('booksec:' + bn.paperId + ':' + ch.chapterKey + ':')) {
            folderPickerExpanded.add(ch.id);
            return;
          }
          if (selectedSet.size && typeof questionsData !== 'undefined') {
            const matched = selectedSet.size && questionsData.some(q => {
              if (!selectedSet.has(String(q.id)) || String(q.documentId || '') !== String(bn.paperId)) return false;
              const qCh = typeof chapterOfQuestion === 'function' ? chapterOfQuestion(q) : null;
              if (qCh !== null && qCh !== undefined) return String(qCh) === String(ch.chapterKey);
              const parts = typeof parseBookSectionParts === 'function' ? parseBookSectionParts(q.section) : { isCompound: false };
              return parts.isCompound && ch.chapterGroupName && parts.groupName === ch.chapterGroupName;
            });
            if (matched) folderPickerExpanded.add(ch.id);
          }
        });
      });
    }

    function openFolderPickerForQuestions(qids) {
      hideEagleContextMenu();
      const ids = Array.from(new Set((qids || []).map(String))).filter(Boolean);
      if (!ids.length) return;
      folderPickerState = { mode: 'assign', questionIds: ids, sourceId: '' };
      folderPickerSearch = '';
      const searchEl = document.getElementById('folderPickerSearchInput');
      if (searchEl) searchEl.value = '';
      const list = readUserFolders();
      const bookNodes = typeof buildTextbookTreeNodes === 'function' ? buildTextbookTreeNodes(null, { includeAllBooks: true }) : [];
      initFolderPickerExpandedState('assign', list, false, bookNodes, ids);
      const titleEl = document.getElementById('folderPickerTitle');
      const subEl = document.getElementById('folderPickerSubtitle');
      const newBtn = document.getElementById('folderPickerNewBtn');
      if (titleEl) titleEl.innerText = '📁 放入文件夹';
      if (subEl) subEl.innerText = `已选 ${ids.length} 道试题，请选择目标文件夹：`;
      if (newBtn) newBtn.classList.remove('hidden');
      renderFolderPickerTreeList();
      document.getElementById('folderPickerModal')?.classList.remove('hidden');
    }

    function openFolderPickerForMove(kind, sourceId) {
      hideEagleContextMenu();
      const mode = kind === 'custom' ? 'move_custom' : (kind === 'doc' ? 'move_doc' : 'move_user');
      folderPickerState = { mode, questionIds: [], sourceId };
      folderPickerSearch = '';
      const searchEl = document.getElementById('folderPickerSearchInput');
      if (searchEl) searchEl.value = '';
      const list = kind === 'custom' ? readCustomSmartFolders() : readUserFolders();
      initFolderPickerExpandedState(mode, list, kind === 'custom', [], []);
      let srcName = '';
      if (kind === 'doc') {
        const docId = String(sourceId || '').slice(String(sourceId || '').indexOf(':') + 1);
        const doc = (typeof papersData !== 'undefined' ? papersData : []).find(p => String(p.id) === docId);
        srcName = doc ? ((doc.materialType || 'exam') === 'book' ? parseTextbookTitle(doc.name || doc.filename).label : doc.name) : docId;
      } else {
        const src = list.find(x => x.id === sourceId);
        srcName = src ? src.name : '';
      }
      const titleEl = document.getElementById('folderPickerTitle');
      const subEl = document.getElementById('folderPickerSubtitle');
      const newBtn = document.getElementById('folderPickerNewBtn');
      if (titleEl) titleEl.innerText = kind === 'custom' ? '📦 移动智能文件夹' : (kind === 'doc' ? '📦 移动资料文件夹' : '📦 移动文件夹');
      if (subEl) subEl.innerText = `将「${srcName}」移动到：`;
      if (newBtn) newBtn.classList.add('hidden');
      renderFolderPickerTreeList();
      document.getElementById('folderPickerModal')?.classList.remove('hidden');
    }

    function buildPickerFolderRowsHtml(list, rootKey, baseDepth, excluded, isCustom, movedId = '', kw = '') {
      const byId = new Map((list || []).map(x => [x.id, x]));
      const byParent = new Map();
      (list || []).forEach(item => {
        const rawPid = normalizePickerParentId(item.parentId);
        const pid = (rawPid && (byId.has(rawPid) || (!isCustom && isActiveSystemFolderParentId(rawPid))))
          ? rawPid
          : '__root__';
        if (!byParent.has(pid)) byParent.set(pid, []);
        byParent.get(pid).push(item);
      });

      const matchesSubtree = (item) => {
        if (!kw) return true;
        if (String(item.name || '').toLowerCase().includes(kw)) return true;
        return (byParent.get(item.id) || []).some(matchesSubtree);
      };

      const out = [];
      const walk = (pid, depth) => {
        const siblings = (byParent.get(pid) || []).filter(matchesSubtree);
        siblings.forEach(item => {
          const kids = (byParent.get(item.id) || []).filter(matchesSubtree);
          const hasKids = kids.length > 0;
          const expandKey = 'uf:' + item.id;
          const isExpanded = Boolean(kw) || folderPickerExpanded.has(expandKey);
          const isSelfOrChild = Boolean(
            (excluded && excluded.has(item.id)) ||
            (movedId && !isCustom && typeof isFolderDescendantOrSelf === 'function' && isFolderDescendantOrSelf(list, movedId, item.id))
          );
          const exceedsDepth = !!(movedId && !isSelfOrChild && !canPlaceFolderUnderParent(list, movedId, item.id, isCustom));
          const pad = 8 + depth * 18;
          const icon = isCustom ? '🔖' : ((hasKids && isExpanded) ? '📂' : '📁');
          const count = isCustom
            ? countQuestionsForFilterSpec(item.filter)
            : collectUserFolderQuestionIds(item.id, list).size;
          const arrowHtml = hasKids
            ? `<button type="button" onclick="event.stopPropagation(); togglePickerNodeExpand('${escapeInlineJsArg(expandKey)}')" class="w-5 h-6 inline-flex items-center justify-center rounded text-slate-400 hover:text-slate-700 hover:bg-slate-200/70 cursor-pointer shrink-0 select-none text-[10px]" title="${isExpanded ? '收起子文件夹' : '展开子文件夹'}">${isExpanded ? '▾' : '▸'}</button>`
            : `<span class="w-5 inline-block shrink-0"></span>`;
          if (isSelfOrChild || exceedsDepth) {
            const reason = isSelfOrChild ? '当前目录' : `超过${MAX_FOLDER_DEPTH}层上限`;
            out.push(`<div class="w-full flex items-center gap-0.5 rounded-md text-xs text-slate-300 cursor-not-allowed select-none pr-2 py-1" style="padding-left:${pad}px">${arrowHtml}<span class="truncate flex-1">${icon} ${escapeHtml(item.name)}（${reason}）</span><span class="font-mono text-[11px] shrink-0 ml-2">${count}</span></div>`);
          } else {
            out.push(`<div class="w-full flex items-center gap-0.5 rounded-md hover:bg-emerald-50 transition-colors" style="padding-left:${pad}px">${arrowHtml}<button type="button" onclick="selectFolderFromPicker('${escapeInlineJsArg(item.id)}')" class="flex-1 min-w-0 flex items-center justify-between px-1.5 py-1.5 rounded-md text-xs text-slate-700 hover:text-emerald-900 cursor-pointer text-left"><span class="truncate">${icon} ${escapeHtml(item.name)}</span><span class="font-mono text-[11px] text-slate-400 shrink-0 ml-2">${count}</span></button></div>`);
          }
          if (hasKids && isExpanded) {
            walk(item.id, depth + 1);
          }
        });
      };
      walk(rootKey || '__root__', baseDepth || 0);
      return out.join('');
    }

    function renderFolderPickerTreeList() {
      const container = document.getElementById('folderPickerTreeList');
      if (!container || !folderPickerState) return;
      folderPickerNodeMeta.clear();
      const mode = folderPickerState.mode;
      const isCustom = mode === 'move_custom';
      const isMoveDoc = mode === 'move_doc';
      const isMove = (mode === 'move_user' || mode === 'move_custom' || isMoveDoc);
      const movedId = isMove ? folderPickerState.sourceId : '';
      const list = isCustom ? readCustomSmartFolders() : readUserFolders();
      const excluded = (mode === 'move_user' || mode === 'move_custom') ? collectFolderSubtreeIds(list, movedId) : null;
      const kw = folderPickerSearch;

      let html = '';
      if (isMoveDoc && !kw) {
        const isBookMoved = String(movedId).startsWith('book:');
        html += `<button type="button" onclick="selectFolderFromPicker('section:folders')" class="w-full text-left px-3 py-2 rounded-md border border-dashed border-slate-300 text-xs text-slate-700 hover:bg-emerald-50 hover:border-emerald-400 cursor-pointer mb-1">🏠 放到文件夹顶层（根目录）</button>`;
        html += `<button type="button" onclick="selectFolderFromPicker('__default__')" class="w-full text-left px-3 py-2 rounded-md border border-dashed border-slate-300 text-xs text-slate-700 hover:bg-emerald-50 hover:border-emerald-400 cursor-pointer mb-1">↩️ 恢复默认分组（${isBookMoved ? '教材版本' : '试卷'}）</button>`;
      } else if (isMove && !kw) {
        html += `<button type="button" onclick="selectFolderFromPicker('')" class="w-full text-left px-3 py-2 rounded-md border border-dashed border-slate-300 text-xs text-slate-700 hover:bg-emerald-50 hover:border-emerald-400 cursor-pointer mb-1">🏠 设为根目录（顶层，无父文件夹）</button>`;
      }

      if (isCustom) {
        const smartHtml = buildPickerFolderRowsHtml(list, '__root__', 0, excluded, true, movedId, kw);
        html += smartHtml || `<div class="py-6 text-center text-xs text-slate-400">${kw ? '没有匹配的智能文件夹' : '暂无其他智能文件夹可选'}</div>`;
        container.innerHTML = html;
        return;
      }

      const rootUserHtml = buildPickerFolderRowsHtml(list, '__root__', 0, excluded, false, movedId, kw);
      html += rootUserHtml;

      const exams = papersData.filter(p => (p.published || 0) > 0 && (p.materialType || 'exam') !== 'book');
      const books = papersData.filter(p => (p.published || 0) > 0 && (p.materialType || 'exam') === 'book');
      const overrides = readDocFolderOverrides();
      const bookTreeNodes = (!isMove && typeof buildTextbookTreeNodes === 'function') ? buildTextbookTreeNodes(null, { includeAllBooks: true }) : [];
      const bookNodeByPaperId = new Map(bookTreeNodes.map(n => [String(n.paperId), n]));

      const renderBookChapterRowsHtml = (docId, chapNodes, baseDepth) => {
        if (!chapNodes || !chapNodes.length) return '';
        let rows = '';
        chapNodes.forEach(ch => {
          const allSecs = ch.children || [];
          const chSelfMatch = !kw || String(ch.label || '').toLowerCase().includes(kw);
          const matchingSecs = kw
            ? (chSelfMatch ? allSecs : allSecs.filter(s => String(s.label || '').toLowerCase().includes(kw)))
            : allSecs;
          if (kw && !chSelfMatch && !matchingSecs.length) return;

          folderPickerNodeMeta.set(ch.id, {
            id: ch.id,
            type: 'bookchapter',
            paperId: ch.paperId || docId,
            chapterKey: ch.chapterKey,
            chapterNo: ch.chapterNo,
            chapterGroupName: ch.chapterGroupName || '',
            sectionName: '',
            sectionMatchMode: 'exact',
            label: ch.label,
            pathLabel: ch.pathLabel || ch.label
          });

          const hasSecs = matchingSecs.length > 0;
          const isChExpanded = Boolean(kw && matchingSecs.length > 0) || folderPickerExpanded.has(ch.id);
          const chPad = 8 + baseDepth * 18;
          const chArrow = hasSecs
            ? `<button type="button" onclick="event.stopPropagation(); togglePickerNodeExpand('${escapeInlineJsArg(ch.id)}')" class="w-5 h-6 inline-flex items-center justify-center rounded text-slate-400 hover:text-slate-700 hover:bg-slate-200/70 cursor-pointer shrink-0 select-none text-[10px]" title="${isChExpanded ? '收起小节' : '展开小节'}">${isChExpanded ? '▾' : '▸'}</button>`
            : `<span class="w-5 inline-block shrink-0"></span>`;
          const chIcon = (hasSecs && isChExpanded) ? '📂' : '📁';
          rows += `<div class="w-full flex items-center gap-0.5 rounded-md hover:bg-emerald-50 transition-colors" style="padding-left:${chPad}px">${chArrow}<button type="button" onclick="selectFolderFromPicker('${escapeInlineJsArg(ch.id)}')" class="flex-1 min-w-0 flex items-center justify-between px-1.5 py-1.5 rounded-md text-xs text-slate-700 hover:text-emerald-900 cursor-pointer text-left"><span class="truncate">${chIcon} ${escapeHtml(ch.label)}</span><span class="font-mono text-[11px] text-slate-400 shrink-0 ml-2">${ch.count || 0}</span></button></div>`;

          if (hasSecs && isChExpanded) {
            const secPad = 8 + (baseDepth + 1) * 18;
            matchingSecs.forEach(sec => {
              folderPickerNodeMeta.set(sec.id, {
                id: sec.id,
                type: 'booksection',
                paperId: sec.paperId || docId,
                chapterKey: sec.chapterKey,
                chapterNo: sec.chapterNo,
                chapterGroupName: sec.chapterGroupName || '',
                sectionName: sec.sectionName || '',
                sectionMatchMode: sec.sectionMatchMode || 'exact',
                label: sec.label,
                pathLabel: sec.pathLabel || sec.label
              });
              rows += `<div class="w-full flex items-center gap-0.5 rounded-md hover:bg-emerald-50 transition-colors" style="padding-left:${secPad}px"><span class="w-5 inline-block shrink-0"></span><button type="button" onclick="selectFolderFromPicker('${escapeInlineJsArg(sec.id)}')" class="flex-1 min-w-0 flex items-center justify-between px-1.5 py-1.5 rounded-md text-xs text-slate-700 hover:text-emerald-900 cursor-pointer text-left"><span class="truncate">📁 ${escapeHtml(sec.label)}</span><span class="font-mono text-[11px] text-slate-400 shrink-0 ml-2">${sec.count || 0}</span></button></div>`;
            });
          }
        });
        return rows;
      };

      const renderDocGroupHtml = (groupId, groupLabel, docs, prefix, formatLabel) => {
        const groupSubfoldersHtml = buildPickerFolderRowsHtml(list, groupId, 1, excluded, false, movedId, kw);
        let docsHtml = '';
        docs.forEach(doc => {
          const targetKey = prefix + doc.id;
          const docLabel = formatLabel(doc);
          const docSelfMatch = !kw || String(docLabel || '').toLowerCase().includes(kw) || String(doc.name || '').toLowerCase().includes(kw);
          const childUserHtml = buildPickerFolderRowsHtml(list, targetKey, 2, excluded, false, movedId, docSelfMatch ? '' : kw);
          const bookNode = prefix === 'book:' ? bookNodeByPaperId.get(String(doc.id)) : null;
          const chapNodes = bookNode ? (bookNode.children || []).filter(c => c.type === 'bookchapter') : [];
          const bookChapsHtml = (!isMove && chapNodes.length) ? renderBookChapterRowsHtml(doc.id, chapNodes, 2) : '';
          if (kw && !docSelfMatch && !childUserHtml && !bookChapsHtml) return;

          const docSet = collectDocFolderQuestionIds(doc.id, overrides, list);
          const ov = overrides[String(doc.id)] || { added: [], removed: [] };
          const delta = (Array.isArray(ov.added) ? ov.added.length : 0) - (Array.isArray(ov.removed) ? ov.removed.length : 0);
          const docCount = Math.max(Math.max(0, Number(doc.published || 0) + delta), docSet.size);
          const isSelfOrChildDoc = Boolean(
            isMoveDoc && typeof isFolderDescendantOrSelf === 'function' && isFolderDescendantOrSelf(list, movedId, targetKey)
          );
          const docAllowed = !isMove || (!isSelfOrChildDoc && canPlaceFolderUnderParent(list, movedId, targetKey, false));
          const hasInnerFolders = Boolean(childUserHtml || chapNodes.length);
          const isDocExpanded = Boolean(kw) || folderPickerExpanded.has(targetKey);
          const docArrow = hasInnerFolders
            ? `<button type="button" onclick="event.stopPropagation(); togglePickerNodeExpand('${escapeInlineJsArg(targetKey)}')" class="w-5 h-6 inline-flex items-center justify-center rounded text-slate-400 hover:text-slate-700 hover:bg-slate-200/70 cursor-pointer shrink-0 select-none text-[10px]" title="${isDocExpanded ? '收起内部文件夹' : '展开内部文件夹'}">${isDocExpanded ? '▾' : '▸'}</button>`
            : `<span class="w-5 inline-block shrink-0"></span>`;
          const docIcon = (hasInnerFolders && isDocExpanded) ? '📂' : '📁';

          if (docAllowed) {
            docsHtml += `<div class="w-full flex items-center gap-0.5 rounded-md hover:bg-emerald-50 transition-colors" style="padding-left:20px">${docArrow}<button type="button" onclick="selectFolderFromPicker('${escapeInlineJsArg(targetKey)}')" class="flex-1 min-w-0 flex items-center justify-between px-1.5 py-1.5 rounded-md text-xs text-slate-700 hover:text-emerald-900 cursor-pointer text-left"><span class="truncate">${docIcon} ${escapeHtml(docLabel)}</span><span class="font-mono text-[11px] text-slate-400 shrink-0 ml-2">${docCount}</span></button></div>`;
          } else {
            const docReason = isSelfOrChildDoc ? '当前目录' : `超过${MAX_FOLDER_DEPTH}层上限`;
            docsHtml += `<div class="w-full flex items-center gap-0.5 rounded-md text-xs text-slate-300 cursor-not-allowed select-none pr-2 py-1" style="padding-left:20px">${docArrow}<span class="truncate flex-1">${docIcon} ${escapeHtml(docLabel)}（${docReason}）</span><span class="font-mono text-[11px] shrink-0 ml-2">${docCount}</span></div>`;
          }
          if (isDocExpanded) {
            docsHtml += childUserHtml;
            docsHtml += bookChapsHtml;
          }
        });

        if (!docsHtml && !groupSubfoldersHtml) return '';
        let section = '';
        if (isMove) {
          const groupAllowed = canPlaceFolderUnderParent(list, movedId, groupId, false);
          section = groupAllowed
            ? `<button type="button" onclick="selectFolderFromPicker('${groupId}')" class="w-full flex items-center justify-between px-2.5 py-1.5 rounded-md text-xs text-slate-700 hover:bg-emerald-50 hover:text-emerald-900 cursor-pointer"><span class="truncate">📁 ${escapeHtml(groupLabel)}</span><span class="font-mono text-[11px] text-slate-400">${docs.length}</span></button>`
            : `<div class="w-full flex items-center justify-between px-2.5 py-1.5 rounded-md text-xs text-slate-300 cursor-not-allowed select-none"><span class="truncate">📁 ${escapeHtml(groupLabel)}（超过${MAX_FOLDER_DEPTH}层上限）</span><span class="font-mono text-[11px]">${docs.length}</span></div>`;
        } else {
          section = `<div class="px-2.5 py-1 text-[11px] font-semibold text-slate-500">📁 ${escapeHtml(groupLabel)}</div>`;
        }
        section += groupSubfoldersHtml + docsHtml;
        return section;
      };

      const examsHtml = renderDocGroupHtml('group:papers', '试卷', exams, 'paper:', p => p.name);
      const booksHtml = renderDocGroupHtml('group:books', '教材版本', books, 'book:', b => parseTextbookTitle(b.name || b.filename).label);

      if (examsHtml || booksHtml) {
        html += `<div class="mt-2 pt-2 border-t border-slate-200 text-[10px] font-bold text-slate-400 px-2 pb-1">${isMove ? '或移入以下资料文件夹' : '试卷与教材文件夹'}</div>`;
        html += examsHtml + booksHtml;
      }

      if (!rootUserHtml && !examsHtml && !booksHtml && !isMove) {
        html = `<div class="py-6 text-center text-xs text-slate-400">${kw ? '没有匹配的文件夹' : '暂无可选文件夹，点击下方「+ 新建根文件夹」创建'}</div>`;
      }
      container.innerHTML = html;
    }

    function selectFolderFromPicker(targetId) {
      if (!folderPickerState) return;
      const st = folderPickerState;
      if (st.mode === 'assign') {
        addQuestionsToFolderTarget(st.questionIds, targetId);
      } else if (st.mode === 'move_user') {
        moveUserFolder(st.sourceId, targetId || null);
      } else if (st.mode === 'move_custom') {
        moveCustomSmartFolder(st.sourceId, targetId || null);
      } else if (st.mode === 'move_doc') {
        if (typeof moveDocFolder === 'function') moveDocFolder(st.sourceId, targetId || '__default__');
      }
      closeFolderPickerModal();
    }

    function createFolderFromPicker() {
      const initialIds = (folderPickerState && folderPickerState.mode === 'assign') ? folderPickerState.questionIds : [];
      const created = createUserFolder(null, initialIds);
      if (created && folderPickerState && folderPickerState.mode === 'assign') {
        try { localStorage.setItem(EAGLE_LAST_FOLDER_KEY, String(created.id)); } catch (e) {}
        renderRightInspector();
        showToast(`已创建文件夹「${created.name}」并放入 ${initialIds.length} 道试题`, 'success');
        closeFolderPickerModal();
      } else if (created) {
        renderFolderPickerTreeList();
      }
    }

    function closeFolderPickerModal() {
      folderPickerState = null;
      folderPickerSearch = '';
      document.getElementById('folderPickerModal')?.classList.add('hidden');
    }

    // --- folder-keyboard-nav ---
    const FOLDER_NAV_SKIP_TYPES = new Set(['section', 'hint', 'action', 'trash']);
    let folderKeyboardCursorId = '';
    let folderKeyboardArmed = false;
    let folderKeyboardIgnoreClick = false;

    function folderNodeIsEnterable(node) {
      return !!(node && node.id && !FOLDER_NAV_SKIP_TYPES.has(node.type));
    }

    function listEnterableFolderRowIds() {
      const container = document.getElementById('folderTreeContainer');
      if (!container || typeof container.querySelectorAll !== 'function') return [];
      const ids = [];
      container.querySelectorAll('[data-folder-enterable="1"]').forEach(el => {
        if (!el || !el.id || el.id.indexOf('ftree-') !== 0) return;
        ids.push(el.id.slice(6));
      });
      return ids;
    }

    function paintFolderKeyboardCursor() {
      const container = document.getElementById('folderTreeContainer');
      if (!container || typeof container.querySelectorAll !== 'function') return;
      container.querySelectorAll('.ftree-kbd-cursor').forEach(el => el.classList.remove('ftree-kbd-cursor'));
      if (!folderKeyboardCursorId) return;
      const el = document.getElementById('ftree-' + folderKeyboardCursorId);
      if (el && el.classList) el.classList.add('ftree-kbd-cursor');
    }

    function focusFolderKeyboardRow(nodeId) {
      folderKeyboardCursorId = nodeId || '';
      if (typeof paintFolderKeyboardCursor === 'function') paintFolderKeyboardCursor();
      if (!nodeId) return;
      const el = document.getElementById('ftree-' + nodeId);
      if (!el || typeof el.focus !== 'function') return;
      try { el.focus({ preventScroll: true }); } catch (err) { el.focus(); }
      if (typeof el.scrollIntoView === 'function') el.scrollIntoView({ block: 'nearest' });
    }

    function folderTreeHasKeyboardFocus() {
      const active = document.activeElement;
      const container = document.getElementById('folderTreeContainer');
      return !!(active && container && typeof container.contains === 'function' && container.contains(active));
    }

    function eventTargetInFolderTree(e) {
      const target = e && e.target;
      const container = document.getElementById('folderTreeContainer');
      return !!(target && container && typeof container.contains === 'function' && container.contains(target));
    }

    function armFolderKeyboardIfTreeEvent(e) {
      if (!eventTargetInFolderTree(e)) return folderKeyboardArmed;
      folderKeyboardArmed = true;
      const type = e && e.type;
      if (type === 'click' || type === 'pointerdown' || type === 'mousedown') {
        folderKeyboardIgnoreClick = true;
      }
      return true;
    }

    function settleFolderKeyboardAfterApply() {
      if (!folderKeyboardArmed) return;
      focusFolderKeyboardRow(folderTreeState && folderTreeState.activeId);
    }

    function blurFolderKeyboard() {
      folderKeyboardArmed = false;
      folderKeyboardCursorId = '';
      if (typeof paintFolderKeyboardCursor === 'function') paintFolderKeyboardCursor();
      const active = document.activeElement;
      const container = document.getElementById('folderTreeContainer');
      if (active && container && typeof container.contains === 'function' && container.contains(active) && typeof active.blur === 'function') {
        active.blur();
      }
    }

    function moveFolderKeyboardCursor(delta) {
      const ids = listEnterableFolderRowIds();
      if (!ids.length) return;
      let idx = ids.indexOf(folderKeyboardCursorId);
      if (idx < 0) idx = ids.indexOf(folderTreeState.activeId);
      if (idx < 0) idx = delta > 0 ? -1 : 0;
      const nextIdx = Math.max(0, Math.min(ids.length - 1, idx + delta));
      const nextId = ids[nextIdx];
      folderKeyboardArmed = true;
      if (!nextId || nextId === folderTreeState.activeId) {
        focusFolderKeyboardRow(nextId || folderTreeState.activeId);
        return;
      }
      applyFolderNode(nextId);
    }

    const questionVisitHistory = { back: [], forward: [] };
    let questionVisitLock = false;

    function noteQuestionVisit(nextId) {
      if (questionVisitLock) return;
      const next = String(nextId || '');
      const prev = currentActiveQuestionId ? String(currentActiveQuestionId) : '';
      if (!next || next === prev) return;
      if (prev) {
        questionVisitHistory.back.push(prev);
        if (questionVisitHistory.back.length > 40) questionVisitHistory.back.shift();
      }
      questionVisitHistory.forward.length = 0;
    }

    function visitQuestionByHistory(fromStack, toStack) {
      const current = currentActiveQuestionId ? String(currentActiveQuestionId) : '';
      while (fromStack.length) {
        const id = fromStack.pop();
        if (!id || id === current) continue;
        if (current) {
          toStack.push(current);
          if (toStack.length > 40) toStack.shift();
        }
        questionVisitLock = true;
        try {
          if (typeof locateQuestionById === 'function') locateQuestionById(id);
          else if (typeof focusQuestion === 'function') focusQuestion(id);
        } finally {
          questionVisitLock = false;
        }
        blurFolderKeyboard();
        return true;
      }
      return false;
    }

    function goQuestionHistoryBack() {
      return visitQuestionByHistory(questionVisitHistory.back, questionVisitHistory.forward);
    }

    function goQuestionHistoryForward() {
      return visitQuestionByHistory(questionVisitHistory.forward, questionVisitHistory.back);
    }

    function folderKeyboardBlockedByModal() {
      if (typeof document === 'undefined' || !document.getElementById) return false;
      const ids = ['originalPaperModal', 'quickLookModal'];
      for (let i = 0; i < ids.length; i++) {
        const el = document.getElementById(ids[i]);
        if (el && el.classList && !el.classList.contains('hidden')) return true;
      }
      return false;
    }

    function handleFolderKeyboardEvent(e) {
      if (!e || e.altKey || e.metaKey || e.shiftKey) return false;
      if (folderKeyboardBlockedByModal()) return false;
      const onResizeHandle = e.target && (e.target.id === 'sidebarResizeHandle' || e.target.id === 'inspectorResizeHandle');
      if (!onResizeHandle && e.ctrlKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
        const moved = e.key === 'ArrowLeft' ? goQuestionHistoryBack() : goQuestionHistoryForward();
        if (!moved) return false;
        if (typeof e.preventDefault === 'function') e.preventDefault();
        return true;
      }
      if (!e.ctrlKey && (folderKeyboardArmed || folderTreeHasKeyboardFocus())) {
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          if (typeof e.preventDefault === 'function') e.preventDefault();
          moveFolderKeyboardCursor(e.key === 'ArrowDown' ? 1 : -1);
          return true;
        }
        if (e.key === 'Enter' || e.key === 'F2') {
          const focusedRow = document.activeElement?.closest?.('[data-folder-enterable="1"]');
          const focusedId = focusedRow?.id?.startsWith('ftree-') ? focusedRow.id.slice(6) : '';
          const id = focusedId || folderKeyboardCursorId || (folderTreeState && folderTreeState.activeId);
          if (!id) return false;
          if (typeof e.preventDefault === 'function') e.preventDefault();
          beginInlineTreeRename(id);
          return true;
        }
        if (e.key === 'j' || e.key === 'J' || e.key === 'k' || e.key === 'K') {
          blurFolderKeyboard();
          return false;
        }
      }
      return false;
    }
    // --- /folder-keyboard-nav ---

    function syncFolderTreeActiveHighlight(nodeId) {
      const container = document.getElementById('folderTreeContainer');
      if (!container) return false;
      const targetEl = document.getElementById('ftree-' + nodeId);
      if (!targetEl) return false;
      container.querySelectorAll('[data-folder-enterable="1"]').forEach(el => {
        const n = folderNodeRegistry.get(el.id.slice('ftree-'.length));
        const isMethod = Boolean(n && n.type === 'tag' && n.tagKind === 'method');
        el.classList.remove(
          'bg-emerald-50', 'text-emerald-900', 'bg-violet-50', 'text-violet-900', 'font-semibold'
        );
        el.classList.add('text-slate-600', 'hover:bg-slate-100');
        const cntEl = el.lastElementChild;
        if (cntEl) {
          cntEl.classList.remove('text-emerald-700', 'text-violet-700');
          cntEl.classList.add('text-slate-400');
        }
        if (el === targetEl) {
          el.classList.remove('text-slate-600', 'hover:bg-slate-100');
          el.classList.add(isMethod ? 'bg-violet-50' : 'bg-emerald-50', isMethod ? 'text-violet-900' : 'text-emerald-900', 'font-semibold');
          if (cntEl) {
            cntEl.classList.remove('text-slate-400');
            cntEl.classList.add(isMethod ? 'text-violet-700' : 'text-emerald-700');
          }
        }
      });
      if (typeof paintFolderKeyboardCursor === 'function') paintFolderKeyboardCursor();
      return true;
    }

    function applyFolderNode(nodeId, preserveExpansion = false) {
      let node = folderNodeRegistry.get(nodeId);
      // NOTE: 专项视图与回收站已收纳进左上角 ≡ 主菜单，可能不在左侧树注册表中，按前缀兜底构造节点
      if (!node && typeof nodeId === 'string') {
        if (nodeId.startsWith('smart:')) {
          node = { id: nodeId, type: 'smart', smartKey: nodeId.slice(6) };
        } else if (nodeId === 'trash:root') {
          node = { id: nodeId, type: 'trash' };
        } else if (nodeId === 'action:tag_manager') {
          node = { id: nodeId, type: 'action', actionKey: 'tag_manager' };
        } else if (nodeId === 'action:community') {
          node = { id: nodeId, type: 'action', actionKey: 'community' };
        }
      }
      if (!node) return;
      if (node.type === 'section') {
        toggleFolderNode(nodeId);
        return;
      }
      if (node.type === 'hint') {
        if (node.hintAction === 'create_uf') createUserFolder(null);
        else if (node.hintAction === 'create_csf') saveCurrentAsSmartFolder(null);
        else if (node.hintAction === 'create_tag_knowledge') promptCreateTreeTag(null, 'knowledge');
        else if (node.hintAction === 'create_tag_method') promptCreateTreeTag(null, 'method');
        return;
      }
      if (node.type === 'trash') {
        openRecycleBinView();
        return;
      }
      if (node.type === 'action') {
        if (node.actionKey === 'tag_manager') openTagManagerModal();
        else if (node.actionKey === 'community') openCommunityInBrowser();
        return;
      }
      if (typeof armFolderKeyboardIfTreeEvent === 'function') armFolderKeyboardIfTreeEvent(typeof window !== 'undefined' ? window.event : null);
      folderTreeState.activeId = nodeId;
      const expandedSizeBefore = folderTreeState.expanded.size;
      // 鼠标单击只选中和筛题。若先自动展开自己并重画，随后的双击会反向收起。
      // 键盘定位等调用仍保留原来的自动展开行为。
      const revealSelection = () => { if (!preserveExpansion) expandFolderAncestors(nodeId); };

      filterState.smartFilter = '';
      filterState.paperId = '';
      filterState.paperName = '';
      filterState.userFolderId = '';
      filterState.folderType = node.type;
      filterState.folderPaperIds = [];
      filterState.folderTagIds = [];
      filterState.folderSections = [];

      if (node.type === 'all') {
        filterState.folderType = 'all';
      } else if (node.type === 'userfolder') {
        filterState.userFolderId = node.folderId;
        revealSelection();
      } else if (node.type === 'paper' || node.type === 'book') {
        filterState.folderPaperIds = [node.paperId];
        filterState.paperId = node.paperId;
        filterState.paperName = node.label;
        revealSelection();
        // 缺题时只拉「已入库」清单（/api/library?document=），不拉整卷 paper_detail：
        // 《思想方法导引》五百多题的原卷裁片会把主线程卡死，也会把未入库题混进题库。
        const targetPaper = papersData.find(p => p.id === node.paperId);
        let existingCount = 0;
        for (let i = 0; i < questionsData.length; i++) {
          if (String(questionsData[i].documentId) === String(node.paperId)) existingCount += 1;
        }
        const wantTotal = (targetPaper && targetPaper.published) || 0;
        if (existingCount < wantTotal && targetPaper && wantTotal > 0 && typeof fetch === 'function') {
          ensureDocumentQuestionsLoaded(node.paperId, targetPaper, wantTotal);
        }
      } else if (node.type === 'tag') {
        filterState.folderTagIds = collectTagIds(node);
        if (!preserveExpansion) {
          expandFolderAncestors(nodeId);
          folderTreeState.expanded.add(nodeId);
          writeExpandedFolderNodes();
        }
      } else if (node.type === 'bookchapter') {
        // 章/节：用「章号/节名」筛选，不能只挂 paperId（那会把整本教材都放出来）
        filterState.folderSections = [{
          paperId: node.paperId,
          kind: 'chapter',
          value: node.chapterNo,
          groupName: node.chapterGroupName || ''
        }];
        revealSelection();
      } else if (node.type === 'booksection') {
        filterState.folderSections = [{
          paperId: node.paperId,
          kind: 'section',
          chapterNo: node.chapterNo,
          groupName: node.chapterGroupName || '',
          value: node.sectionName,
          matchMode: node.sectionMatchMode || 'exact'
        }];
        revealSelection();
      } else if (node.type === 'group') {
        (node.children || []).forEach(c => {
          if (c.type === 'paper') filterState.folderPaperIds.push(c.paperId);
          if (c.type === 'book') filterState.folderPaperIds.push(c.paperId);
          if (c.type === 'tag') filterState.folderTagIds.push.apply(filterState.folderTagIds, collectTagIds(c));
        });
        if (!preserveExpansion) {
          folderTreeState.expanded.add(nodeId);
          writeExpandedFolderNodes();
        }
      } else if (node.type === 'smart') {
        if (node.smartKey === 'random') {
          randomShuffleSeed = Date.now() + Math.random();
        }
        filterState.smartFilter = node.smartKey;
        filterState.folderType = 'smart';
      } else if (node.type === 'custom') {
        applyCustomSmartFolder(node.customId, preserveExpansion);
        if (typeof settleFolderKeyboardAfterApply === 'function') settleFolderKeyboardAfterApply();
        return;
      }

      const expandedChanged = folderTreeState.expanded.size !== expandedSizeBefore;
      if (expandedChanged || typeof syncFolderTreeActiveHighlight !== 'function' || !syncFolderTreeActiveHighlight(nodeId)) {
        renderFolderTree();
      }
      renderInlineActiveChips();
      updateFavoritesBadge();
      applyFilters();
      if (typeof settleFolderKeyboardAfterApply === 'function') settleFolderKeyboardAfterApply();
    }

    // ================= 统一删除提醒弹窗与回收站（文件夹 / 智能文件夹 / 试卷 / 题目） =================
    function readLocalTrash() {
      try {
        const raw = localStorage.getItem(EAGLE_TRASH_STORAGE_KEY);
        const obj = raw ? JSON.parse(raw) : {};
        return {
          folders: Array.isArray(obj.folders) ? obj.folders : [],
          smartFolders: Array.isArray(obj.smartFolders) ? obj.smartFolders : []
        };
      } catch (e) {
        return { folders: [], smartFolders: [] };
      }
    }

    function writeLocalTrash(trashObj) {
      try {
        localStorage.setItem(EAGLE_TRASH_STORAGE_KEY, JSON.stringify({
          folders: Array.isArray(trashObj.folders) ? trashObj.folders : [],
          smartFolders: Array.isArray(trashObj.smartFolders) ? trashObj.smartFolders : []
        }));
      } catch (e) {}
    }

    function readPaperTrashQidsMap() {
      try {
        const raw = localStorage.getItem(EAGLE_PAPER_TRASH_QIDS_KEY);
        const obj = raw ? JSON.parse(raw) : {};
        return (obj && typeof obj === 'object') ? obj : {};
      } catch (e) { return {}; }
    }

    function writePaperTrashQidsMap(mapObj) {
      try { localStorage.setItem(EAGLE_PAPER_TRASH_QIDS_KEY, JSON.stringify(mapObj || {})); } catch (e) {}
    }

    async function refreshLibraryTrashSummary() {
      // 首屏只要左下角那个「🗑️ 回收站」徽标上的一个数字。
      // 明细是 10 份资料 + 445 道下架题（真库实测 331 KB），首屏一个字节都用不上，
      // 却是首屏网络里最大的一块 —— 比 /api/library/tags 还大。所以先问一句「有几个」，
      // 明细等回收站面板真打开了再拉。
      try {
        const resp = await fetch('/api/library/trash?summary=1', {
          headers: { 'X-QB-Request': '1', 'Referer': window.location.origin + '/eagle' }
        });
        if (!resp.ok) {
          const reason = resp.status === 403 ? '请求需从题库页面发起' : ('回收站读取失败（HTTP ' + resp.status + '）');
          libraryTrashCache.error = reason;
          libraryTrashCache.loaded = false;
          return libraryTrashCache;
        }
        const data = await resp.json();
        if (data && data.counts) {
          libraryTrashCache.counts = data.counts;
          libraryTrashCache.loaded = true;
          libraryTrashCache.error = '';
        }
      } catch (e) {
        libraryTrashCache.error = '回收站读取失败：' + ((e && e.message) || e);
        libraryTrashCache.loaded = false;
      }
      return libraryTrashCache;
    }

    async function refreshLibraryTrash() {
      // 改动必须来自本机题库页面：不带 X-QB-Request 头，后端守卫一律 403。
      // 以前这里既没带头、又把失败静默吞掉 —— 面板于是装作是空的，
      // 用户以为没删过东西，其实「移入回收站」当场就被拦下了。
      try {
        const resp = await fetch('/api/library/trash', {
          headers: { 'X-QB-Request': '1', 'Referer': window.location.origin + '/eagle' }
        });
        if (!resp.ok) {
          const reason = resp.status === 403 ? '请求需从题库页面发起' : ('回收站读取失败（HTTP ' + resp.status + '）');
          libraryTrashCache.error = reason;
          libraryTrashCache.loaded = false;
          return libraryTrashCache;
        }
        const data = await resp.json();
        if (data && Array.isArray(data.archived_papers) && Array.isArray(data.withdrawn_questions)) {
          libraryTrashCache = {
            archivedPapers: data.archived_papers,
            withdrawnQuestions: data.withdrawn_questions,
            counts: data.counts || {
              papers: data.archived_papers.length,
              questions: data.withdrawn_questions.length
            },
            loaded: true,
            detailLoaded: true,
            error: ''
          };
        }
      } catch (e) {
        libraryTrashCache.error = '回收站读取失败：' + ((e && e.message) || e);
        libraryTrashCache.loaded = false;
      }
      return libraryTrashCache;
    }

    // 明细没读过的时候，先去把明细拉回来再干活。
    // 面板按钮、恢复、彻底删除都要明细行（题目 id、资料 id），
    // 拿着空数组去干这些事等于「看着像成功，其实什么都没做」。
    async function ensureLibraryTrashDetail() {
      if (libraryTrashCache.detailLoaded) return libraryTrashCache;
      return refreshLibraryTrash();
    }

    function trashTotalCount() {
      const local = readLocalTrash();
      // 用 counts，不用明细数组长度：首屏只读过摘要，明细数组是空的。
      // 两边口径一致（全量模式的 counts 就是数组长度），所以徽标数字不会变。
      // 用解构取值，不写「counts.加字段名」这种写法：那个写法被侧栏的资料计数
      // 占着（只允许 total / published），回收站的计数换个写法，
      // 免得跟资料清单的计数混成一锅。
      const { papers: trashPaperCount = 0, questions: trashQuestionCount = 0 } = libraryTrashCache.counts || {};
      return (local.folders ? local.folders.length : 0)
        + (local.smartFolders ? local.smartFolders.length : 0)
        + Number(trashPaperCount || 0)
        + Number(trashQuestionCount || 0);
    }

    function openDeleteConfirmModal(config) {
      deleteConfirmState = config;
      const modal = document.getElementById('deleteConfirmModal');
      const headerEl = document.getElementById('deleteConfirmHeader');
      const iconEl = document.getElementById('deleteConfirmIcon');
      const titleEl = document.getElementById('deleteConfirmTitle');
      const summaryEl = document.getElementById('deleteConfirmSummary');
      const impactEl = document.getElementById('deleteConfirmImpactList');
      const btnEl = document.getElementById('deleteConfirmBtn');
      const isDanger = config && config.tone === 'danger';

      if (headerEl) {
        headerEl.className = isDanger
          ? 'px-5 py-3.5 border-b border-red-200 bg-red-50 flex items-center justify-between'
          : 'px-5 py-3.5 border-b border-amber-200 bg-amber-50 flex items-center justify-between';
      }
      if (iconEl) iconEl.innerText = isDanger ? '⚠️' : '🗑️';
      if (titleEl) {
        titleEl.innerText = (config && config.title) || '确认删除';
        titleEl.className = isDanger ? 'text-sm font-bold text-red-900' : 'text-sm font-bold text-amber-950';
      }
      if (summaryEl) summaryEl.innerText = (config && config.summary) || '';
      if (impactEl) {
        const items = Array.isArray(config && config.impacts) ? config.impacts : [];
        impactEl.innerHTML = items.length
          ? `<ul class="space-y-1.5 rounded-lg border ${isDanger ? 'border-red-200 bg-red-50/50 text-red-800' : 'border-amber-200 bg-amber-50/50 text-amber-900'} px-3 py-2.5 text-xs">${items.map(x => `<li class="flex items-start gap-1.5"><span class="shrink-0">•</span><span>${escapeHtml(x)}</span></li>`).join('')}</ul>`
          : '';
      }
      if (btnEl) {
        btnEl.innerText = (config && config.confirmLabel) || (isDanger ? '永久删除' : '移入回收站');
        btnEl.className = isDanger
          ? 'px-3.5 py-1.5 rounded-lg bg-red-600 text-white hover:bg-red-700 text-xs font-semibold cursor-pointer shadow-xs'
          : 'px-3.5 py-1.5 rounded-lg bg-amber-600 text-white hover:bg-amber-700 text-xs font-semibold cursor-pointer shadow-xs';
        btnEl.disabled = false;
      }
      if (modal) modal.classList.remove('hidden');
    }

    function closeDeleteConfirmModal() {
      deleteConfirmState = null;
      document.getElementById('deleteConfirmModal')?.classList.add('hidden');
    }

    async function executePendingDelete() {
      if (!deleteConfirmState || typeof deleteConfirmState.onConfirm !== 'function') {
        closeDeleteConfirmModal();
        return;
      }
      const action = deleteConfirmState.onConfirm;
      const btnEl = document.getElementById('deleteConfirmBtn');
      if (btnEl) {
        btnEl.disabled = true;
        btnEl.innerText = '处理中...';
      }
      closeDeleteConfirmModal();
      await action();
    }

    function confirmDeleteUserFolder(folderId) {
      const list = readUserFolders();
      const item = list.find(x => x.id === folderId);
      if (!item) return;
      const subtree = collectFolderSubtreeIds(list, folderId);
      const qCount = collectUserFolderQuestionIds(folderId, list).size;
      openDeleteConfirmModal({
        tone: 'warning',
        title: '确认删除文件夹并移入回收站',
        summary: `确定要将文件夹「${item.name}」移入回收站吗？后续可随时从回收站一键恢复。`,
        impacts: [
          subtree.size > 1
            ? `包含本文件夹及 ${subtree.size - 1} 个子文件夹（共 ${subtree.size} 个）`
            : '仅删除该文件夹分类本身',
          qCount > 0
            ? `关联的 ${qCount} 道试题引用将随文件夹保留，不会删除正式题库中的原始试题`
            : '该文件夹当前暂无关联试题'
        ],
        confirmLabel: '移入回收站',
        onConfirm: async () => moveUserFolderToTrash(folderId)
      });
    }

    function confirmDeleteCustomSmartFolder(customId) {
      const list = readCustomSmartFolders();
      const item = list.find(x => x.id === customId);
      if (!item) return;
      const subtree = collectFolderSubtreeIds(list, customId);
      openDeleteConfirmModal({
        tone: 'warning',
        title: '确认删除智能文件夹并移入回收站',
        summary: `确定要将智能文件夹「${item.name}」移入回收站吗？`,
        impacts: [
          subtree.size > 1
            ? `包含该智能视图及其 ${subtree.size - 1} 个子智能文件夹`
            : '仅删除筛选视图规则本身，不影响题库试题',
          '删除后可在左下角「🗑️ 回收站」恢复筛选配置'
        ],
        confirmLabel: '移入回收站',
        onConfirm: async () => moveCustomSmartFolderToTrash(customId)
      });
    }

    function confirmDeletePaper(paperId) {
      const p = papersData.find(x => x.id === paperId);
      if (!p) return;
      // 用资料侧栏的已入库数，不看 questionsData：首屏分页没载完时，内存里只有一部分题。
      const liveCount = Math.max(0, Number(p.published) || 0);
      const mountedSubfolders = readUserFolders().filter(u => u.parentId === ('paper:' + paperId) || u.parentId === ('book:' + paperId));
      const impacts = [
        `将归档资料项目「${p.name}」（从左侧目录中隐藏）`,
        liveCount > 0
          ? `该资料下有 ${liveCount} 道已发布试题，将一并从正式题库下架至回收站`
          : '该资料当前无已发布试题'
      ];
      if (mountedSubfolders.length > 0) {
        impacts.push(`其下的 ${mountedSubfolders.length} 个自建子文件夹将在资料恢复前自动提升显示在根目录`);
      }
      openDeleteConfirmModal({
        tone: 'warning',
        title: '确认删除整份试卷/教材并移入回收站',
        summary: `确定要删除「${p.name}」吗？资料与试题将统一移入回收站，可随时恢复。`,
        impacts,
        confirmLabel: '移入回收站',
        onConfirm: async () => movePaperToTrash(paperId)
      });
    }

    function confirmDeleteQuestions(qids) {
      const ids = Array.from(new Set((qids || []).map(String))).filter(Boolean);
      if (!ids.length) return;
      openDeleteConfirmModal({
        tone: 'warning',
        title: '确认下架试题并移入回收站',
        summary: `确定要将选中的 ${ids.length} 道试题移入回收站吗？`,
        impacts: [
          `共 ${ids.length} 道试题将从正式题库列表暂时隐藏`,
          '可在左侧「🗑️ 回收站 → 试题」中随时恢复上架，或选择永久删除'
        ],
        confirmLabel: '移入回收站',
        onConfirm: async () => moveQuestionsToTrash(ids)
      });
    }

    function moveUserFolderToTrash(folderId) {
      const list = readUserFolders();
      const rootItem = list.find(x => x.id === folderId);
      if (!rootItem) return;
      const undoToken = beginFolderUndo('删除文件夹「' + rootItem.name + '」');
      const subtree = collectFolderSubtreeIds(list, folderId);
      const itemsToTrash = list.filter(x => subtree.has(x.id));
      const trash = readLocalTrash();
      trash.folders.unshift({
        trashId: 'tr_uf_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
        deletedAt: new Date().toISOString(),
        rootId: rootItem.id,
        rootName: rootItem.name,
        originalParentId: rootItem.parentId || null,
        items: itemsToTrash
      });
      writeLocalTrash(trash);
      if (typeof readDocPlacements === 'function' && typeof writeDocPlacements === 'function') {
        const placements = readDocPlacements();
        let placementChanged = false;
        Object.keys(placements).forEach(docId => {
          const pid = placements[docId] && placements[docId].parentId;
          if (pid && subtree.has(pid)) {
            delete placements[docId];
            placementChanged = true;
          }
        });
        if (placementChanged) writeDocPlacements(placements);
      }
      writeUserFolders(list.filter(x => !subtree.has(x.id)));
      commitFolderUndo(undoToken, true);

      if (filterState.userFolderId && subtree.has(filterState.userFolderId)) {
        filterState.userFolderId = '';
        filterState.folderType = 'all';
        folderTreeState.activeId = 'all';
        applyFilters();
      } else {
        renderFolderTree();
      }
      renderInlineActiveChips();
      if (filterState.folderType === 'trash') renderRecycleBinPanel();
      showToast(`已将文件夹「${rootItem.name}」移入回收站（Ctrl+Z 撤销）`, 'info');
    }

    function moveCustomSmartFolderToTrash(customId) {
      const list = readCustomSmartFolders();
      const rootItem = list.find(x => x.id === customId);
      if (!rootItem) return;
      const undoToken = beginFolderUndo('删除智能文件夹「' + rootItem.name + '」');
      const subtree = collectFolderSubtreeIds(list, customId);
      const itemsToTrash = list.filter(x => subtree.has(x.id));
      const trash = readLocalTrash();
      trash.smartFolders.unshift({
        trashId: 'tr_csf_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
        deletedAt: new Date().toISOString(),
        rootId: rootItem.id,
        rootName: rootItem.name,
        originalParentId: rootItem.parentId || null,
        items: itemsToTrash
      });
      writeLocalTrash(trash);
      writeCustomSmartFolders(list.filter(x => !subtree.has(x.id)));
      commitFolderUndo(undoToken, true);

      const activeCustomId = folderTreeState.activeId && folderTreeState.activeId.startsWith('custom:')
        ? folderTreeState.activeId.slice('custom:'.length)
        : '';
      if (activeCustomId && subtree.has(activeCustomId)) {
        folderTreeState.activeId = 'all';
        filterState.smartFilter = '';
        filterState.folderType = 'all';
        filterState.userFolderId = '';
        filterState.folderPaperIds = [];
        filterState.folderTagIds = [];
        filterState.folderSections = [];
        applyFilters();
      } else {
        renderFolderTree();
      }
      renderInlineActiveChips();
      if (filterState.folderType === 'trash') renderRecycleBinPanel();
      showToast(`已将智能文件夹「${rootItem.name}」移入回收站`, 'info');
    }

    function splitIdBatches(ids, limit = 500) {
      const unique = Array.from(new Set((ids || []).map(String))).filter(Boolean);
      const batches = [];
      for (let i = 0; i < unique.length; i += limit) {
        batches.push(unique.slice(i, i + limit));
      }
      return batches;
    }

    async function postBatchIdsAction(url, ids, fallbackError, extraHeaders) {
      const batches = splitIdBatches(ids, 500);
      const headers = extraHeaders || { 'Content-Type': 'application/json', 'X-QB-Request': '1' };
      const aggregated = { withdrawn: [], restored: [], purged: [], skipped: [], ok: true };
      for (const batch of batches) {
        const resp = await fetch(url, {
          method: 'POST',
          headers,
          body: JSON.stringify({ ids: batch })
        });
        const data = await resp.json().catch(() => ({}));
        if (!resp.ok || (data && data.ok === false)) {
          throw new Error((data && data.error) || fallbackError);
        }
        if (Array.isArray(data.withdrawn)) aggregated.withdrawn.push(...data.withdrawn);
        if (Array.isArray(data.restored)) aggregated.restored.push(...data.restored);
        if (Array.isArray(data.purged)) aggregated.purged.push(...data.purged);
        if (Array.isArray(data.skipped)) aggregated.skipped.push(...data.skipped);
      }
      return aggregated;
    }

    async function eagleApiPost(url, body = {}, fallbackMsg = '操作失败', extraHeaders = {}) {
      const reqHeaders = Object.assign({ 'Content-Type': 'application/json', 'X-QB-Request': '1' }, extraHeaders);
      if (window.QBApi?.request) {
        const data = await window.QBApi.request(url, { method: 'POST', headers: reqHeaders, body });
        if (data && data.ok === false) throw new Error(data.error || fallbackMsg);
        return data;
      }
      const resp = await fetch(url, {
        method: 'POST',
        headers: reqHeaders,
        body: JSON.stringify(body)
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok || (data && data.ok === false)) {
        throw new Error((data && data.error) || fallbackMsg);
      }
      return data;
    }

    async function movePaperToTrash(paperId) {
      const p = papersData.find(x => x.id === paperId);
      try {
        // 先归档资料再下架题目：若资料仍在解析/识读中被拒绝归档，不会先把名下试题孤立撤进回收站。
        await eagleApiPost(`/api/papers/${paperId}/archive`, {}, '归档试卷失败', { 'Content-Type': 'application/json', 'X-QB-Request': '1' });

        // 按资料整批下架：后端按 paper_id 扫全部 published，不依赖本页 questionsData（X-QB-Request 已统一注入）。
        let wData;
        try {
          wData = await eagleApiPost('/api/library/withdraw-batch', { document_id: paperId }, '下架试卷题目失败', { 'Content-Type': 'application/json', 'X-QB-Request': '1' });
        } catch (withdrawError) {
          // 撤题失败时尽量回滚刚才的归档状态，避免试卷消失但题还在库里
          await eagleApiPost(`/api/papers/${paperId}/restore`, {}, '恢复归档失败').catch(() => {});
          throw withdrawError;
        }
        const withdrawnIds = Array.isArray(wData.withdrawn) ? wData.withdrawn.map(String) : [];
        if (withdrawnIds.length) {
          const qMap = readPaperTrashQidsMap();
          qMap[paperId] = withdrawnIds;
          writePaperTrashQidsMap(qMap);
        }

        if (filterState.folderPaperIds.includes(paperId) || filterState.paperId === paperId) {
          filterState.folderPaperIds = [];
          filterState.paperId = '';
          filterState.paperName = '';
          filterState.folderType = 'all';
          folderTreeState.activeId = 'all';
        }
        await loadInitialLibraryData();
        await refreshLibraryTrash();
        renderFolderTree();
        renderInlineActiveChips();
        applyFilters();
        showToast(`已将「${p ? p.name : paperId}」移入回收站`, 'info');
      } catch (e) {
        showToast('移入回收站失败：' + (e.message || e), 'error');
      }
    }

    async function moveQuestionsToTrash(qids) {
      try {
        const batches = splitIdBatches(qids, 500);
        const withdrawnAll = [];
        const skippedAll = [];
        for (const batch of batches) {
          const resp = await fetch('/api/library/withdraw-batch', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-QB-Request': '1' },
            body: JSON.stringify({ ids: batch })
          });
          const data = await resp.json().catch(() => ({}));
          // 只把显式 ok:false 或非 2xx 当失败。旧后端按 ids 撤回成功时不带 ok 字段，
          // 用 !data.ok 会把真成功误报成「下架试题失败」。
          if (!resp.ok || (data && data.ok === false)) {
            throw new Error((data && data.error) || '下架试题失败');
          }
          if (Array.isArray(data.withdrawn)) withdrawnAll.push(...data.withdrawn);
          if (Array.isArray(data.skipped)) skippedAll.push(...data.skipped);
        }
        selectedQuestionIds.clear();
        if (typeof updateBatchActionBar === 'function') updateBatchActionBar();
        await loadInitialLibraryData();
        await refreshLibraryTrash();
        renderFolderTree();
        renderInlineActiveChips();
        applyFilters();
        const done = withdrawnAll.length;
        const skippedText = skippedAll.length
          ? `；${skippedAll.length} 道没撤成（${[...new Set(skippedAll.map((row) => row.reason))].join('、')}）`
          : '';
        showToast(`已将 ${done} 道试题移入回收站${skippedText}`, skippedAll.length ? 'error' : 'info');
      } catch (e) {
        showToast('移入回收站失败：' + (e.message || e), 'error');
      }
    }

    function restoreTrashFolder(trashId) {
      const trash = readLocalTrash();
      const entry = trash.folders.find(x => x.trashId === trashId);
      if (!entry) return;
      const list = readUserFolders();
      const existingIds = new Set(list.map(x => x.id));
      const rootCanKeepParent = entry.originalParentId &&
        (existingIds.has(entry.originalParentId) || isActiveSystemFolderParentId(entry.originalParentId));

      (entry.items || []).forEach(it => {
        if (existingIds.has(it.id)) return;
        const nextItem = { ...it };
        if (nextItem.id === entry.rootId && !rootCanKeepParent) {
          nextItem.parentId = null;
        }
        list.push(nextItem);
        existingIds.add(nextItem.id);
      });
      writeUserFolders(list);
      trash.folders = trash.folders.filter(x => x.trashId !== trashId);
      writeLocalTrash(trash);
      renderFolderTree();
      if (filterState.folderType === 'trash') renderRecycleBinPanel();
      showToast(`已恢复文件夹「${entry.rootName}」`, 'success');
    }

    function restoreTrashSmartFolder(trashId) {
      const trash = readLocalTrash();
      const entry = trash.smartFolders.find(x => x.trashId === trashId);
      if (!entry) return;
      const list = readCustomSmartFolders();
      const existingIds = new Set(list.map(x => x.id));
      const rootCanKeepParent = entry.originalParentId && existingIds.has(entry.originalParentId);

      (entry.items || []).forEach(it => {
        if (existingIds.has(it.id)) return;
        const nextItem = { ...it };
        if (nextItem.id === entry.rootId && !rootCanKeepParent) {
          nextItem.parentId = null;
        }
        list.push(nextItem);
        existingIds.add(nextItem.id);
      });
      writeCustomSmartFolders(list);
      trash.smartFolders = trash.smartFolders.filter(x => x.trashId !== trashId);
      writeLocalTrash(trash);
      renderFolderTree();
      if (filterState.folderType === 'trash') renderRecycleBinPanel();
      showToast(`已恢复智能文件夹「${entry.rootName}」`, 'success');
    }

    async function restoreTrashPaper(paperId) {
      try {
        // 先把回收站总账拉最新：要恢复哪些伴随下架的题，是从这份总账里对出来的。
        await refreshLibraryTrash();
        const resp = await fetch(`/api/papers/${paperId}/restore`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-QB-Request': '1' },
          body: '{}'
        });
        const rData = await resp.json().catch(() => ({}));
        if (!resp.ok || (rData && rData.ok === false)) {
          throw new Error((rData && rData.error) || '恢复资料失败');
        }
        const qMap = readPaperTrashQidsMap();
        const recordedIds = Array.isArray(qMap[paperId]) ? qMap[paperId].map(String) : [];
        // 以回收站里该资料名下全部下架题为准，不只信本地记录——旧版漏撤修好后，
        // 恢复时仍要把这卷在回收站里的题一并放回。
        const fromTrash = (libraryTrashCache.withdrawnQuestions || [])
          .filter(q => String(q.documentId || q.document_id || '') === String(paperId))
          .map(q => String(q.id));
        const idsToRestore = Array.from(new Set([...recordedIds, ...fromTrash]));
        if (idsToRestore.length) {
          await postBatchIdsAction('/api/library/restore-batch', idsToRestore, '恢复试卷下架试题失败', {
            'Content-Type': 'application/json',
            'X-QB-Request': '1'
          });
        }
        delete qMap[paperId];
        writePaperTrashQidsMap(qMap);
        await loadInitialLibraryData();
        await refreshLibraryTrash();
        renderFolderTree();
        if (filterState.folderType === 'trash') renderRecycleBinPanel();
        showToast('已恢复试卷/教材及其伴随下架的试题', 'success');
      } catch (e) {
        showToast('恢复资料失败：' + (e.message || e), 'error');
      }
    }

    async function restoreTrashQuestion(pubId) {
      try {
        const resp = await fetch(`/api/library/${pubId}/restore`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-QB-Request': '1' },
          body: '{}'
        });
        const data = await resp.json().catch(() => ({}));
        if (!resp.ok || (data && data.ok === false)) throw new Error((data && data.error) || '恢复试题失败');
        await loadInitialLibraryData();
        await refreshLibraryTrash();
        renderFolderTree();
        if (filterState.folderType === 'trash') renderRecycleBinPanel();
        showToast('已将该试题恢复至正式题库', 'success');
      } catch (e) {
        showToast('恢复失败：' + (e.message || e), 'error');
      }
    }

    function purgeTrashFolder(trashId) {
      const trash = readLocalTrash();
      const entry = trash.folders.find(x => x.trashId === trashId);
      if (!entry) return;
      openDeleteConfirmModal({
        tone: 'danger',
        title: '确认永久删除文件夹',
        summary: `确定要彻底清除回收站中的文件夹「${entry.rootName}」吗？此操作不可撤销。`,
        impacts: [
          `永久移除 ${entry.items ? entry.items.length : 1} 个文件夹节点及关联清单`,
          '正式题库中的原始试题不受影响'
        ],
        confirmLabel: '永久删除',
        onConfirm: async () => {
          const cur = readLocalTrash();
          cur.folders = cur.folders.filter(x => x.trashId !== trashId);
          writeLocalTrash(cur);
          renderFolderTree();
          if (filterState.folderType === 'trash') renderRecycleBinPanel();
          showToast(`已永久删除文件夹「${entry.rootName}」`, 'info');
        }
      });
    }

    function purgeTrashSmartFolder(trashId) {
      const trash = readLocalTrash();
      const entry = trash.smartFolders.find(x => x.trashId === trashId);
      if (!entry) return;
      openDeleteConfirmModal({
        tone: 'danger',
        title: '确认永久删除智能文件夹',
        summary: `确定要彻底删除智能文件夹「${entry.rootName}」吗？此操作不可撤销。`,
        impacts: [`永久移除 ${entry.items ? entry.items.length : 1} 个智能文件夹筛选规则`],
        confirmLabel: '永久删除',
        onConfirm: async () => {
          const cur = readLocalTrash();
          cur.smartFolders = cur.smartFolders.filter(x => x.trashId !== trashId);
          writeLocalTrash(cur);
          renderFolderTree();
          if (filterState.folderType === 'trash') renderRecycleBinPanel();
          showToast(`已永久删除智能文件夹「${entry.rootName}」`, 'info');
        }
      });
    }

    function purgeTrashPaper(paperId, paperName) {
      openDeleteConfirmModal({
        tone: 'danger',
        title: '确认永久删除整份资料及源文件',
        summary: `即将永久删除「${paperName || paperId}」及其磁盘目录、任务页和下架试题，操作后无法找回！`,
        impacts: [
          '从数据库和磁盘永久删除该资料记录（DELETE /api/papers/）',
          '同步永久清理该资料关联的已下架试题文件'
        ],
        confirmLabel: '确认永久删除',
        onConfirm: async () => {
          try {
            // 永久删除要按资料 id 找出它名下所有下架题 —— 明细还没读过就去拿，
            // 不然会「看着像删干净了，其实那 445 道题还躺在库里」。
            await ensureLibraryTrashDetail();
            const qids = (libraryTrashCache.withdrawnQuestions || [])
              .filter(q => (q.documentId || q.document_id) === paperId)
              .map(q => q.id);
            if (qids.length) {
              await postBatchIdsAction('/api/library/purge-batch', qids, '永久删除下架试题失败', {
                'Content-Type': 'application/json',
                'X-QB-Request': '1'
              });
            }
            const resp = await fetch(`/api/papers/${paperId}`, { method: 'DELETE', headers: { 'X-QB-Request': '1' } });
            const pData = await resp.json().catch(() => ({}));
            if (!resp.ok || (pData && pData.ok === false)) throw new Error((pData && pData.error) || '删除资料失败');
            const qMap = readPaperTrashQidsMap();
            delete qMap[paperId];
            writePaperTrashQidsMap(qMap);
            await refreshLibraryTrash();
            renderFolderTree();
            if (filterState.folderType === 'trash') renderRecycleBinPanel();
            showToast('已永久删除该资料及其下架试题', 'info');
          } catch (e) {
            showToast('永久删除失败：' + (e.message || e), 'error');
          }
        }
      });
    }

    function purgeTrashQuestion(pubId) {
      openDeleteConfirmModal({
        tone: 'danger',
        title: '确认永久删除试题',
        summary: '确定要将该已下架试题从磁盘与题库中永久清除吗？此操作不可逆！',
        impacts: ['删除 PublishedQuestion 记录与磁盘导出目录（library/<id>/）'],
        confirmLabel: '确认永久删除',
        onConfirm: async () => {
          try {
            const resp = await fetch(`/api/library/${pubId}/purge`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', 'X-QB-Request': '1' },
              body: '{}'
            });
            const data = await resp.json().catch(() => ({}));
            if (!resp.ok || (data && data.ok === false)) throw new Error((data && data.error) || '永久删除失败');
            await refreshLibraryTrash();
            renderFolderTree();
            if (filterState.folderType === 'trash') renderRecycleBinPanel();
            showToast('已永久清除该试题', 'info');
          } catch (e) {
            showToast('永久删除失败：' + (e.message || e), 'error');
          }
        }
      });
    }

    async function confirmEmptyRecycleBin() {
      const local = readLocalTrash();
      // 清空回收站要拿全部下架题的 id 去 purge-batch，明细没读过就先去拿。
      await ensureLibraryTrashDetail();
      const papers = libraryTrashCache.archivedPapers || [];
      const qs = libraryTrashCache.withdrawnQuestions || [];
      const total = local.folders.length + local.smartFolders.length + papers.length + qs.length;
      if (!total) {
        showToast('回收站当前已经是空的', 'info');
        return;
      }
      openDeleteConfirmModal({
        tone: 'danger',
        title: '警告：清空整个回收站',
        summary: `即将永久删除回收站内全部 ${total} 项内容，所有文件与记录将彻底销毁且不可恢复！`,
        impacts: [
          `文件夹：${local.folders.length} 组`,
          `智能文件夹：${local.smartFolders.length} 组`,
          `已归档试卷/教材：${papers.length} 份`,
          `已下架试题：${qs.length} 道`
        ],
        confirmLabel: '全部永久清除',
        onConfirm: async () => {
          try {
            if (qs.length) {
              await postBatchIdsAction('/api/library/purge-batch', qs.map(x => x.id), '清空下架试题失败', {
                'Content-Type': 'application/json',
                'X-QB-Request': '1'
              });
            }
            // 录入归档的试卷不是题库垃圾：清空回收站时绝不删它们，避免连带藏掉/毁掉已入库题来源。
            for (const p of papers) {
              const published = Number(p.published || p.counts?.published || 0);
              if (published > 0 || p.entryArchived || p.archived) continue;
              await fetch(`/api/papers/${p.id}`, { method: 'DELETE', headers: { 'X-QB-Request': '1' } });
            }
            writeLocalTrash({ folders: [], smartFolders: [] });
            writePaperTrashQidsMap({});
            await refreshLibraryTrash();
            renderFolderTree();
            if (filterState.folderType === 'trash') renderRecycleBinPanel();
            showToast('已清空回收站', 'success');
          } catch (e) {
            showToast('清空回收站过程中部分操作失败：' + (e.message || e), 'error');
          }
        }
      });
    }

    function setRecycleTab(tab) {
      activeRecycleTab = tab || 'all';
      renderRecycleBinPanel();
    }

    function openRecycleBinView() {
      folderTreeState.activeId = 'trash:root';
      filterState.folderType = 'trash';
      selectedQuestionIds.clear();
      if (typeof updateBatchActionBar === 'function') updateBatchActionBar();
      const listEl = document.getElementById('questionListContainer');
      const recyclePanel = document.getElementById('recycleBinPanel');
      if (listEl) listEl.classList.add('hidden');
      if (recyclePanel) recyclePanel.classList.remove('hidden');
      const cntEl = document.getElementById('matchedQuestionCount');
      if (cntEl) cntEl.innerText = '回收站 (' + trashTotalCount() + ')';
      renderFolderTree();
      renderInlineActiveChips();
      renderRecycleBinPanel();
      refreshLibraryTrash().then(() => {
        if (filterState.folderType === 'trash') renderRecycleBinPanel();
        renderFolderTree();
      });
    }

    function renderRecycleBinPanel() {
      const local = readLocalTrash();
      const papers = libraryTrashCache.archivedPapers || [];
      const qs = libraryTrashCache.withdrawnQuestions || [];
      // 计数用 counts：明细还没读过时数组是空的，但数字已经在手上（摘要模式给的）。
      // 解构取值、不写「counts.加字段名」这种写法 —— 那写法被侧栏的资料计数占着。
      const { papers: trashPaperCount = 0, questions: trashQuestionCount = 0 } = libraryTrashCache.counts || {};
      const paperCount = Number(trashPaperCount || 0);
      const questionCount = Number(trashQuestionCount || 0);
      const total = local.folders.length + local.smartFolders.length + paperCount + questionCount;

      const badgeEl = document.getElementById('recycleBinTotalBadge');
      if (badgeEl) badgeEl.innerText = `${total} 项待处理`;
      const cntEl = document.getElementById('matchedQuestionCount');
      if (cntEl && filterState.folderType === 'trash') cntEl.innerText = `回收站 (${total})`;

      const tabsEl = document.getElementById('recycleBinFilterTabs');
      if (tabsEl) {
        const tabs = [
          { key: 'all', label: `全部 (${total})` },
          { key: 'folders', label: `📁 文件夹 (${local.folders.length})` },
          { key: 'smartFolders', label: `🔖 智能文件夹 (${local.smartFolders.length})` },
          { key: 'papers', label: `📄 试卷/教材 (${paperCount})` },
          { key: 'questions', label: `📝 试题 (${questionCount})` }
        ];
        tabsEl.innerHTML = tabs.map(t => {
          const active = activeRecycleTab === t.key;
          return `<button onclick="setRecycleTab('${t.key}')" class="px-2.5 py-1 rounded-md text-[11px] cursor-pointer transition-colors ${active ? 'bg-slate-900 text-white font-semibold' : 'bg-white border border-slate-200 text-slate-600 hover:bg-slate-100'}">${t.label}</button>`;
        }).join('');
      }

      const listEl = document.getElementById('recycleBinListContainer');
      if (!listEl) return;
      // 读失败的话要说出来。装作是空的，用户会以为「刚才删的东西没进去」。
      const errorNote = libraryTrashCache.error
        ? `<div class="mb-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-[11px] text-rose-700">⚠️ ${escapeHtml(String(libraryTrashCache.error))}</div>`
        : '';
      if (!total) {
        listEl.innerHTML = errorNote + `<div class="py-16 text-center text-slate-400 text-xs">🗑️ 回收站是空的，删除的文件夹、智能视图、试卷或试题会先暂存在这里。</div>`;
        return;
      }
      // 有东西、但明细还没读回来：说「正在读取」，别印「暂无已删除项目」——
      // 那个提示会让用户以为东西不见了。
      if (!libraryTrashCache.detailLoaded) {
        listEl.innerHTML = errorNote + `<div class="py-16 text-center text-slate-400 text-xs">正在读取回收站明细…</div>`;
        return;
      }

      const rows = [];
      const showFolders = activeRecycleTab === 'all' || activeRecycleTab === 'folders';
      const showSmarts = activeRecycleTab === 'all' || activeRecycleTab === 'smartFolders';
      const showPapers = activeRecycleTab === 'all' || activeRecycleTab === 'papers';
      const showQs = activeRecycleTab === 'all' || activeRecycleTab === 'questions';

      if (showFolders) {
        local.folders.forEach(f => {
          const subCount = (f.items || []).length;
          rows.push(`<div class="flex items-center justify-between gap-3 rounded-lg border border-slate-200 bg-white px-4 py-3 shadow-2xs">` +
            `<div class="min-w-0 flex-1">` +
              `<div class="flex items-center gap-2"><span class="text-sm">📁</span><span class="text-xs font-bold text-slate-800 truncate">${escapeHtml(f.rootName)}</span><span class="px-1.5 py-0.5 rounded bg-slate-100 text-[10px] text-slate-500">文件夹 · 含 ${subCount} 个节点</span></div>` +
              `<div class="text-[11px] text-slate-400 mt-0.5">删除于 ${escapeHtml(String(f.deletedAt || '').replace('T', ' ').slice(0, 16))}</div>` +
            `</div>` +
            `<div class="flex items-center gap-2 shrink-0">` +
              `<button onclick="restoreTrashFolder('${escapeInlineJsArg(f.trashId)}')" class="px-2.5 py-1 rounded bg-emerald-50 text-emerald-700 border border-emerald-200 hover:bg-emerald-100 text-[11px] font-medium cursor-pointer">♻️ 恢复</button>` +
              `<button onclick="purgeTrashFolder('${escapeInlineJsArg(f.trashId)}')" class="px-2.5 py-1 rounded bg-red-50 text-red-600 border border-red-200 hover:bg-red-100 text-[11px] font-medium cursor-pointer">彻底删除</button>` +
            `</div>` +
          `</div>`);
        });
      }

      if (showSmarts) {
        local.smartFolders.forEach(s => {
          const subCount = (s.items || []).length;
          rows.push(`<div class="flex items-center justify-between gap-3 rounded-lg border border-slate-200 bg-white px-4 py-3 shadow-2xs">` +
            `<div class="min-w-0 flex-1">` +
              `<div class="flex items-center gap-2"><span class="text-sm">🔖</span><span class="text-xs font-bold text-slate-800 truncate">${escapeHtml(s.rootName)}</span><span class="px-1.5 py-0.5 rounded bg-slate-100 text-[10px] text-slate-500">智能文件夹 · ${subCount} 项</span></div>` +
              `<div class="text-[11px] text-slate-400 mt-0.5">删除于 ${escapeHtml(String(s.deletedAt || '').replace('T', ' ').slice(0, 16))}</div>` +
            `</div>` +
            `<div class="flex items-center gap-2 shrink-0">` +
              `<button onclick="restoreTrashSmartFolder('${escapeInlineJsArg(s.trashId)}')" class="px-2.5 py-1 rounded bg-emerald-50 text-emerald-700 border border-emerald-200 hover:bg-emerald-100 text-[11px] font-medium cursor-pointer">♻️ 恢复</button>` +
              `<button onclick="purgeTrashSmartFolder('${escapeInlineJsArg(s.trashId)}')" class="px-2.5 py-1 rounded bg-red-50 text-red-600 border border-red-200 hover:bg-red-100 text-[11px] font-medium cursor-pointer">彻底删除</button>` +
            `</div>` +
          `</div>`);
        });
      }

      if (showPapers) {
        papers.forEach(p => {
          const pName = p.name || p.task_name || p.filename || p.id;
          const pType = (p.materialType || p.material_type) === 'book' ? '教材' : '试卷';
          const pArch = p.archivedAt || p.archived_at || p.updated_at || '';
          rows.push(`<div class="flex items-center justify-between gap-3 rounded-lg border border-slate-200 bg-white px-4 py-3 shadow-2xs">` +
            `<div class="min-w-0 flex-1">` +
              `<div class="flex items-center gap-2"><span class="text-sm">📁</span><span class="text-xs font-bold text-slate-800 truncate">${escapeHtml(pName)}</span><span class="px-1.5 py-0.5 rounded bg-amber-50 border border-amber-200 text-[10px] text-amber-800">${pType} · 已归档</span></div>` +
              `<div class="text-[11px] text-slate-400 mt-0.5">归档于 ${escapeHtml(String(pArch).replace('T', ' ').slice(0, 16) || '未知时间')}</div>` +
            `</div>` +
            `<div class="flex items-center gap-2 shrink-0">` +
              `<button onclick="restoreTrashPaper('${escapeInlineJsArg(p.id)}')" class="px-2.5 py-1 rounded bg-emerald-50 text-emerald-700 border border-emerald-200 hover:bg-emerald-100 text-[11px] font-medium cursor-pointer">♻️ 恢复</button>` +
              `<button onclick="purgeTrashPaper('${escapeInlineJsArg(p.id)}', '${escapeInlineJsArg(pName)}')" class="px-2.5 py-1 rounded bg-red-50 text-red-600 border border-red-200 hover:bg-red-100 text-[11px] font-medium cursor-pointer">彻底删除</button>` +
            `</div>` +
          `</div>`);
        });
      }

      if (showQs) {
        qs.forEach(q => {
          const qPaperName = q.paperName || q.source_filename || '未知试卷';
          // 回收站里也要说得清是哪道题：教材里「第 1 题」有一百多处，
          // 光有题号认不出来，得带上原卷页码和章节。
          const qIdentity = questionIdentity(q);
          const qPosition = questionPosition(q);
          const qType = q.questionType || q.question_type || '试题';
          const rawStem = q.stemPreview || (q.content && q.content.stem) || '';
          const preview = String(rawStem).trim() || '（无文字题干预览）';
          rows.push(`<div class="flex items-center justify-between gap-3 rounded-lg border border-slate-200 bg-white px-4 py-3 shadow-2xs">` +
            `<div class="min-w-0 flex-1">` +
              `<div class="flex items-center gap-2"><span class="text-sm">📝</span><span class="text-xs font-bold text-slate-800 truncate">${escapeHtml(qPaperName)} · ${escapeHtml(qIdentity)}</span>` +
              (qPosition ? `<span class="text-[10px] text-slate-500 font-mono shrink-0">${escapeHtml(qPosition)}</span>` : '') +
              `<span class="px-1.5 py-0.5 rounded bg-slate-100 text-[10px] text-slate-600">${escapeHtml(qType)}</span></div>` +
              `<div class="text-[11px] text-slate-500 mt-0.5 truncate">${escapeHtml(preview)}</div>` +
            `</div>` +
            `<div class="flex items-center gap-2 shrink-0">` +
              `<button onclick="restoreTrashQuestion('${escapeInlineJsArg(q.id)}')" class="px-2.5 py-1 rounded bg-emerald-50 text-emerald-700 border border-emerald-200 hover:bg-emerald-100 text-[11px] font-medium cursor-pointer">♻️ 恢复</button>` +
              `<button onclick="purgeTrashQuestion('${escapeInlineJsArg(q.id)}')" class="px-2.5 py-1 rounded bg-red-50 text-red-600 border border-red-200 hover:bg-red-100 text-[11px] font-medium cursor-pointer">彻底删除</button>` +
            `</div>` +
          `</div>`);
        });
      }

      listEl.innerHTML = errorNote + (rows.length
        ? rows.join('')
        : `<div class="py-12 text-center text-slate-400 text-xs">当前分类下暂无已删除项目</div>`);
    }

    // ---- 死按钮修复：标签 AND / OR 逻辑切换 ----
    function setTagLogic(logic) {
      filterState.tagLogic = (logic === 'or') ? 'or' : 'and';
      const andBtn = document.getElementById('dropTagAnd');
      const orBtn = document.getElementById('dropTagOr');
      const activeCls = 'px-2 py-0.5 rounded bg-white text-slate-900 font-bold shadow-2xs';
      const idleCls = 'px-2 py-0.5 rounded text-slate-500 hover:text-slate-800';
      if (andBtn) andBtn.className = filterState.tagLogic === 'and' ? activeCls : idleCls;
      if (orBtn) orBtn.className = filterState.tagLogic === 'or' ? activeCls : idleCls;
      renderInlineActiveChips();
      applyFilters();
    }

    function switchSidebarTab(tab) {
      const btnS = document.getElementById('sidebarTabSmart');
      const btnC = document.getElementById('sidebarTabChapter');
      const viewS = document.getElementById('viewSmartFolders');
      const viewC = document.getElementById('viewChapters');
      // B3 把左栏改成统一文件夹树后，这两个 tab 的 DOM 已经没有了。
      if (!btnS || !btnC || !viewS || !viewC) return;

      if (tab === 'smart') {
        btnS.className = 'py-1 rounded bg-white text-slate-900 font-semibold shadow-2xs';
        btnC.className = 'py-1 rounded hover:text-slate-900 transition-colors cursor-pointer';
        viewS.classList.remove('hidden');
        viewC.classList.add('hidden');
      } else {
        btnC.className = 'py-1 rounded bg-white text-slate-900 font-semibold shadow-2xs';
        btnS.className = 'py-1 rounded hover:text-slate-900 transition-colors cursor-pointer';
        viewC.classList.remove('hidden');
        viewS.classList.add('hidden');
      }
    }

    // ---- 筛选条件的呈现 ----
    // 老版 renderInlineActiveChips() 只渲染 项目/文件夹/智能视图/章节/难度星级
    // 五类，标签筛选 / 题型 / 解析与答案 三个维度虽然过滤真的生效，却一个 chip
    // 都不渲染 —— 于是用户勾了一堆，筛选条上只剩一个「5★」。
    // 现在改成：胶囊挂计数徽标（哪个维度被动过）+ chip 行逐值列出（动了什么）。

    const FILTER_CHIP_STYLE = {
      tag:    'bg-emerald-50 text-emerald-900 border-emerald-200',
      tagx:   'bg-rose-50 text-rose-900 border-rose-200',
      type:   'bg-sky-50 text-sky-900 border-sky-200',
      star:   'bg-amber-50 text-amber-800 border-amber-200',
      status: 'bg-teal-50 text-teal-900 border-teal-200'
    };

    // 点 +N 展开过的 chip 组
    const expandedFilterGroups = new Set();

    // 标签 id -> 名称（缓存；标签目录变了要清）
    let _filterTagNameCache = null;
    function filterTagName(tagId) {
      if (!_filterTagNameCache) {
        _filterTagNameCache = {};
        tagCatalogue.forEach(t => { _filterTagNameCache[t.id] = t.name; });
        tagGroupsData.forEach(g => g.tags.forEach(t => {
          if (!_filterTagNameCache[t.id]) _filterTagNameCache[t.id] = t.name;
        }));
      }
      return _filterTagNameCache[tagId] || tagId;
    }

    // 胶囊计数徽标
    // Eagle 式：筛选胶囊默认收起，点「筛选」才展开一行
    let filterPanelOpen = false;
    try {
      filterPanelOpen = localStorage.getItem('eagle_filter_panel_open') === '1';
    } catch (_) {}

    function syncFilterPanelUI() {
      const panel = document.getElementById('filterPillsPanel');
      const btn = document.getElementById('btnToggleFilterPanel');
      const chevron = document.getElementById('filterPanelChevron');
      if (!panel || !btn) return;
      panel.classList.toggle('hidden', !filterPanelOpen);
      btn.setAttribute('aria-expanded', filterPanelOpen ? 'true' : 'false');
      btn.classList.toggle('border-emerald-300', filterPanelOpen);
      btn.classList.toggle('bg-emerald-50', filterPanelOpen);
      btn.classList.toggle('text-emerald-800', filterPanelOpen);
      if (chevron) chevron.classList.toggle('rotate-180', filterPanelOpen);
      if (!filterPanelOpen) {
        document.querySelectorAll('.dropdown-menu').forEach(d => d.classList.add('hidden'));
      }
    }

    function toggleFilterPanel(event) {
      if (event) event.stopPropagation();
      filterPanelOpen = !filterPanelOpen;
      try {
        localStorage.setItem('eagle_filter_panel_open', filterPanelOpen ? '1' : '0');
      } catch (_) {}
      syncFilterPanelUI();
    }

    function ensureFilterPanelOpen() {
      if (filterPanelOpen) return;
      filterPanelOpen = true;
      try {
        localStorage.setItem('eagle_filter_panel_open', '1');
      } catch (_) {}
      syncFilterPanelUI();
    }

    const pendingOcrUpgradeIds = new Set();
    let ocrUpgradePollTimer = null;
    let ocrUpgradePollCount = 0;

    function stopOcrUpgradePolling() {
      if (ocrUpgradePollTimer) {
        clearInterval(ocrUpgradePollTimer);
        ocrUpgradePollTimer = null;
      }
      ocrUpgradePollCount = 0;
    }

    function applyUpgradedPublicationToLocalCard(oldId, pub) {
      const idx = questionsData.findIndex(item => String(item.id) === String(oldId));
      if (idx === -1 || !pub) return false;
      const existing = questionsData[idx];
      const converted = convertLibraryListItem(pub, idx);
      const targetQid = String(pub.id || converted.id || oldId);
      if (targetQid !== String(oldId)) {
        migrateQuestionIdAfterEdit(existing, String(oldId), targetQid, pub);
      }
      Object.assign(existing, {
        isSourceImage: converted.isSourceImage,
        questionImages: converted.questionImages,
        content: converted.content,
        rawStem: converted.rawStem,
        rawOptions: converted.rawOptions,
        rawFigures: converted.rawFigures,
        figures: converted.figures,
        rawAnswer: converted.rawAnswer,
        rawAnalysis: converted.rawAnalysis,
        hasAnswer: converted.hasAnswer,
        hasAnalysis: converted.hasAnalysis,
        questionTypeCode: converted.questionTypeCode,
        questionType: converted.questionType,
        tags: converted.tags && converted.tags.length ? converted.tags : existing.tags
      });
      return true;
    }

    async function pollPendingOcrUpgrades() {
      if (!pendingOcrUpgradeIds.size) {
        stopOcrUpgradePolling();
        return;
      }
      ocrUpgradePollCount += 1;
      if (ocrUpgradePollCount > 45) {
        stopOcrUpgradePolling();
        return;
      }
      let completedCount = 0;
      for (const oldId of Array.from(pendingOcrUpgradeIds)) {
        try {
          const res = await fetch(`${API_BASE}/api/library/${encodeURIComponent(oldId)}`, {
            headers: { 'X-QB-Request': '1', 'Referer': window.location.href },
            cache: 'no-store'
          });
          if (!res.ok) continue;
          const detail = await res.json();
          const history = Array.isArray(detail?.history) ? detail.history : [];
          const latestPublished = history.find(h => h && h.status === 'published' && String(h.id) !== String(oldId));
          const currentPub = detail?.publication;
          let upgradedPub = null;
          if (latestPublished) {
            const pubRes = await fetch(`${API_BASE}/api/library/${encodeURIComponent(latestPublished.id)}`, {
              headers: { 'X-QB-Request': '1', 'Referer': window.location.href },
              cache: 'no-store'
            });
            if (pubRes.ok) {
              const pubDetail = await pubRes.json();
              upgradedPub = pubDetail?.publication || null;
            }
          } else if (currentPub && currentPub.status === 'published' && currentPub.content?.body_mode === 'text') {
            upgradedPub = currentPub;
          }
          if (upgradedPub && upgradedPub.content?.body_mode !== 'source_image') {
            applyUpgradedPublicationToLocalCard(oldId, upgradedPub);
            pendingOcrUpgradeIds.delete(oldId);
            completedCount += 1;
          }
        } catch (err) {
          // 忽略单次轮询网络抖动，下一轮重试
        }
      }
      if (completedCount > 0) {
        applyFilters();
        renderRightInspector();
        if (!document.getElementById('basketExportModal')?.classList.contains('hidden')) {
          renderBasketModalList();
        }
        showToast(`已有 ${completedCount} 道原图题完成 AI 转文字，已自动切换为文本版`, 'success');
      }
      if (!pendingOcrUpgradeIds.size) stopOcrUpgradePolling();
    }

    function startOcrUpgradePolling(ids) {
      ids.forEach(id => {
        if (id) pendingOcrUpgradeIds.add(String(id));
      });
      if (!pendingOcrUpgradeIds.size) return;
      applyFilters();
      if (!ocrUpgradePollTimer) {
        ocrUpgradePollCount = 0;
        ocrUpgradePollTimer = setInterval(pollPendingOcrUpgrades, 3000);
      }
    }

    async function ocrUpgradeQuestion(qid) {
      if (!qid) return;
      try {
        const res = await fetch(`${API_BASE}/api/library/${encodeURIComponent(qid)}/ocr-upgrade`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-QB-Request': '1', 'Referer': window.location.href },
          body: JSON.stringify({})
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          showToast(data?.error || '提交 AI 转文字失败', 'error');
          return;
        }
        startOcrUpgradePolling([qid]);
        showToast('已加入 AI 识别转文字队列，完成后将自动切换为文本版（原图保留在历史版中）', 'success');
      } catch (err) {
        showToast('提交 AI 转文字失败：' + (err?.message || err), 'error');
      }
    }

    async function batchOcrUpgrade() {
      const ids = Array.from(selectedQuestionIds).filter((id) => {
        const q = questionsData.find((item) => item.id === id);
        return Boolean(q && q.isSourceImage);
      });
      if (!ids.length) {
        showToast('当前勾选的题目中没有原图题', 'error');
        return;
      }
      try {
        const res = await fetch(`${API_BASE}/api/library/ocr-upgrade-batch`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-QB-Request': '1', 'Referer': window.location.href },
          body: JSON.stringify({ ids })
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          showToast(data?.error || '批量提交 AI 转文字失败', 'error');
          return;
        }
        startOcrUpgradePolling(ids);
        showToast(`已提交 ${data.queued || ids.length} 道原图题进行 AI 转文字，完成后将自动刷新为文本版`, 'success');
        clearBatchSelection();
      } catch (err) {
        showToast('批量提交 AI 转文字失败：' + (err?.message || err), 'error');
      }
    }

    function countContentFilters() {
      return (
        (filterState.selectedTagIds || []).length +
        (filterState.excludedTagIds || []).length +
        (filterState.tagAgePreset ? 1 : 0) +
        (filterState.questionTypes || []).length +
        (filterState.difficultyStars || []).length +
        (filterState.difficultyMinStar ? 1 : 0) +
        (filterState.hasAnswer ? 1 : 0) +
        (filterState.hasAnalysis ? 1 : 0) +
        (filterState.hasOneNote ? 1 : 0) +
        (filterState.bodyMode ? 1 : 0) +
        (filterState.datePreset ? 1 : 0) +
        (filterState.excludeUsedMode ? 1 : 0)
      );
    }

    function updateFilterPillBadges() {
      const setBadge = (id, count, colorClass) => {
        const el = document.getElementById(id);
        if (!el) return;
        if (count > 0) {
          el.textContent = String(count);
          el.className = 'min-w-[16px] h-4 px-1 rounded-full text-white text-[10px] font-bold leading-none inline-flex items-center justify-center ' + colorClass;
          el.classList.remove('hidden');
        } else {
          el.classList.add('hidden');
          el.textContent = '';
        }
      };
      setBadge('pillBadgeTag', filterState.selectedTagIds.length + filterState.excludedTagIds.length + (filterState.tagAgePreset ? 1 : 0), 'bg-emerald-500');
      setBadge('pillBadgeType', filterState.questionTypes.length, 'bg-sky-500');
      setBadge('pillBadgeStar', filterState.difficultyStars.length + (filterState.difficultyMinStar ? 1 : 0), 'bg-amber-500');
      setBadge('pillBadgeStatus', (filterState.hasAnswer ? 1 : 0) + (filterState.hasAnalysis ? 1 : 0) + (filterState.hasOneNote ? 1 : 0) + (filterState.bodyMode ? 1 : 0), 'bg-teal-500');
      setBadge('pillBadgeDate', filterState.datePreset ? 1 : 0, 'bg-violet-500');
      setBadge('pillBadgeUsage', filterState.excludeUsedMode ? 1 : 0, 'bg-amber-500');
      setBadge('filterPanelBadge', countContentFilters(), 'bg-emerald-500');
    }

    function renderFilterChip(kind, text, removeCall) {
      const style = FILTER_CHIP_STYLE[kind] || 'bg-slate-50 text-slate-700 border-slate-200';
      return `<span class="inline-flex items-center gap-0.5 pl-1.5 pr-1 py-0.5 rounded border text-xs ${style}"><span>${text}</span><button onclick="${removeCall}" class="font-bold cursor-pointer opacity-60 hover:opacity-100" title="移除此条件">×</button></span>`;
    }

    // 维度组头：× = 清空该维度全部
    function renderFilterGroupHead(label, kind, bgClass) {
      return `<span class="inline-flex items-center gap-1 pl-1.5 pr-1 py-0.5 rounded border text-xs font-bold ${bgClass}"><span>${label}</span><button onclick="removeFilterChip('group', '${kind}')" class="font-bold cursor-pointer opacity-60 hover:opacity-100" title="清空该维度">×</button></span>`;
    }

    // 同维度超过 3 个值 -> 折叠成 +N
    function renderFilterGroupChips(groupKey, items) {
      if (!items.length) return '';
      const expanded = expandedFilterGroups.has(groupKey);
      const shown = expanded ? items : items.slice(0, 3);
      const rest = items.length - shown.length;
      let html = shown.join('');
      if (rest > 0) {
        html += `<button onclick="toggleFilterGroupExpand('${groupKey}')" class="px-1.5 py-0.5 rounded border border-slate-200 bg-slate-50 text-slate-500 text-xs cursor-pointer hover:bg-slate-100">+${rest}</button>`;
      }
      return html;
    }

    function toggleFilterGroupExpand(groupKey) {
      if (expandedFilterGroups.has(groupKey)) expandedFilterGroups.delete(groupKey);
      else expandedFilterGroups.add(groupKey);
      renderInlineActiveChips();
    }

    function shortFilterLabel(text, max) {
      const value = String(text || '').trim();
      const limit = max || 22;
      if (value.length <= limit) return value;
      return value.slice(0, limit - 1) + '…';
    }

    // 左栏文件夹已经盖住当前项目时，chip 行只留文件夹，不再并排「项目」和「文件夹」。
    function folderCoversPaperChip(folderNode) {
      if (!folderNode || !filterState.paperId || folderTreeState.activeId === 'all') return false;
      if ((folderNode.type === 'paper' || folderNode.type === 'book') && String(folderNode.paperId) === String(filterState.paperId)) return true;
      const ids = filterState.folderPaperIds || [];
      return ids.length === 1 && String(ids[0]) === String(filterState.paperId);
    }

    function clearActiveFolderScope() {
      const folderNode = folderNodeRegistry.get(folderTreeState.activeId);
      const covers = folderCoversPaperChip(folderNode);
      folderTreeState.activeId = 'all';
      filterState.folderType = 'all';
      filterState.userFolderId = '';
      filterState.folderPaperIds = [];
      filterState.folderTagIds = [];
      filterState.folderSections = [];
      if (covers) {
        filterState.paperId = '';
        filterState.paperName = '';
      }
      if (typeof renderFolderTree === 'function') renderFolderTree();
      applyFilters();
    }

    function clearKeywordFilter() {
      filterState.keyword = '';
      resetServerLibrarySearchState();
      const input = document.getElementById('globalSearchInput');
      if (input) input.value = '';
      applyFilters();
    }

    /**
     * 判断当前是否激活了任意筛选、搜索或非「全部题库」范围。
     */
    function hasActiveLibraryFilters() {
      return (
        Boolean(filterState.keyword) ||
        filterState.selectedTagIds.length > 0 ||
        filterState.excludedTagIds.length > 0 ||
        filterState.questionTypes.length > 0 ||
        filterState.difficultyStars.length > 0 ||
        Boolean(filterState.difficultyMinStar) ||
        filterState.hasAnswer ||
        filterState.hasAnalysis ||
        filterState.hasOneNote ||
        Boolean(filterState.bodyMode) ||
        Boolean(filterState.datePreset) ||
        Boolean(filterState.dateFrom) ||
        Boolean(filterState.dateTo) ||
        Boolean(filterState.chapter) ||
        Boolean(filterState.paperId) ||
        Boolean(filterState.smartFilter) ||
        Boolean(filterState.userFolderId) ||
        Boolean(filterState.folderTagIds && filterState.folderTagIds.length) ||
        Boolean(filterState.folderSections && filterState.folderSections.length) ||
        (filterState.folderType === 'all' && folderTreeState.activeId !== 'all') ||
        Boolean(filterState.tagAgePreset) ||
        Boolean(filterState.excludeUsedMode)
      );
    }

    function renderInlineActiveChips() {
      const container = document.getElementById('inlineActiveChipsContainer');
      const clearBtn = document.getElementById('btnClearAllFilters');
      const strip = document.getElementById('activeFilterStrip');
      if (!container || !clearBtn) return;

      const hasActive = hasActiveLibraryFilters();

      updateFilterPillBadges();

      if (!hasActive) {
        container.innerHTML = '';
        if (strip) strip.classList.add('hidden');
        document.getElementById('pillLabelTag').innerText = '标签筛选';
        return;
      }

      if (strip) strip.classList.remove('hidden');
      let html = '';

      const folderNode = folderNodeRegistry.get(folderTreeState.activeId);
      const paperCoveredByFolder = folderCoversPaperChip(folderNode);
      if (filterState.paperId && !paperCoveredByFolder) {
        const paperFull = filterState.paperName || '指定试卷';
        html += `
          <span class="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-900 border border-emerald-200 text-xs" title="${escapeHtml(paperFull)}">
            <span>项目: ${escapeHtml(shortFilterLabel(paperFull))}</span>
            <button onclick="filterByPaper('')" class="text-emerald-700 hover:text-emerald-950 font-bold ml-0.5 cursor-pointer">×</button>
          </span>
        `;
      }

      // 智能视图已由下方 smartFilter 芯片表达，不再叠画范围芯片
      const folderCoveredBySmart = folderNode && folderNode.type === 'smart' && Boolean(filterState.smartFilter);
      if (folderNode && folderTreeState.activeId !== 'all' && !folderCoveredBySmart) {
        const folderFull = folderNode.pathLabel || folderNode.label || '';
        // 不写「文件夹:」前缀：标签/试卷/自建夹都只显示名称本身
        html += `
          <span class="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-900 border border-indigo-200 text-xs" title="${escapeHtml(folderFull)}">
            <span>${escapeHtml(shortFilterLabel(folderFull))}</span>
            <button onclick="clearActiveFolderScope()" class="text-indigo-700 hover:text-indigo-950 font-bold ml-0.5 cursor-pointer">×</button>
          </span>
        `;
      }

      if (filterState.keyword) {
        const keywordFull = '搜索「' + filterState.keyword + '」';
        html += `
          <span class="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-slate-50 text-slate-700 border border-slate-200 text-xs" title="${escapeHtml(keywordFull)}">
            <span>${escapeHtml(shortFilterLabel(keywordFull, 28))}</span>
            <button onclick="clearKeywordFilter()" class="font-bold cursor-pointer opacity-60 hover:opacity-100">×</button>
          </span>
        `;
      }

      if (filterState.smartFilter) {
        const smartNames = {
          favorites: `<span class="inline-flex items-center gap-1">${getHeartIconSvg(true, 'w-3 h-3')}<span>我收藏的试题</span></span>`,
          onenote: '📝 OneNote 中有笔记',
          uncategorized: '📂 未分类试题',
          ai_unverified: '⚡ AI生成未核对',
          deriv: '🔥 导数与极值压轴题',
          hard_geo: '📐 4星+ 几何与向量',
          need_tags: '🟡 待补充考点标签',
          random: '🔀 随机模式',
          recent: '🕑 最近浏览'
        };
        const isFavMode = filterState.smartFilter === 'favorites';
        const isOneNoteMode = filterState.smartFilter === 'onenote';
        const smartCls = isFavMode
          ? 'bg-rose-50 text-rose-900 border-rose-200'
          : (isOneNoteMode ? 'bg-indigo-50 text-indigo-900 border-indigo-200' : 'bg-amber-50 text-amber-900 border-amber-200');
        const smartBtnCls = isFavMode
          ? 'text-rose-700 hover:text-rose-950'
          : (isOneNoteMode ? 'text-indigo-700 hover:text-indigo-950' : 'text-amber-700 hover:text-amber-950');
        html += `
          <span class="inline-flex items-center gap-1 px-1.5 py-0.5 rounded ${smartCls} border text-xs">
            <span>${smartNames[filterState.smartFilter] || filterState.smartFilter}</span>
            <button onclick="applySmartFolder('all')" class="${smartBtnCls} font-bold ml-0.5 cursor-pointer">×</button>
          </span>
        `;
      }

      if (filterState.chapter) {
        html += `
          <span class="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-blue-50 text-blue-800 border border-blue-200 text-xs">
            <span>章节: ${escapeHtml(filterState.chapter)}</span>
            <button onclick="clearChapterFilter()" class="text-blue-600 hover:text-blue-900 font-bold cursor-pointer">×</button>
          </span>
        `;
      }

      // ---- 标签组（AND/OR 必须显性化，否则不知道勾的标签是「都要有」还是「有任一」）----
      const tagChips = [];
      filterState.selectedTagIds.forEach(id => {
        tagChips.push(renderFilterChip('tag', '🏷 ' + escapeHtml(filterTagName(id)), "removeFilterChip('tag', '" + id + "')"));
      });
      filterState.excludedTagIds.forEach(id => {
        tagChips.push(renderFilterChip('tagx', '🏷 −' + escapeHtml(filterTagName(id)), "removeFilterChip('excltag', '" + id + "')"));
      });
      if (filterState.tagAgePreset) {
        tagChips.push(renderFilterChip('tag', '🕒 ' + escapeHtml(tagAgePresetLabel(filterState.tagAgePreset)), "removeFilterChip('tag_age', '')"));
      }
      // 一个维度只有一个值时，只画那一颗具体值，不再多画「标签·全含 / 题型 / 评分」组头。
      // 多值时才加组头，方便一次清掉整维。
      if (tagChips.length) {
        if (tagChips.length > 1) {
          const logicLabel = filterState.tagLogic === 'and' ? '全含' : '任一';
          html += renderFilterGroupHead('标签·' + logicLabel, 'tag', 'bg-emerald-100 text-emerald-900 border-emerald-200');
        }
        html += renderFilterGroupChips('tag', tagChips);
      }

      // ---- 题型组 ----
      const typeChips = filterState.questionTypes.map(t => {
        const opt = FILTER_TYPE_OPTIONS.find(o => o.code === t);
        return renderFilterChip('type', '📑 ' + (opt ? opt.label : t), "removeFilterChip('type', '" + t + "')");
      });
      if (typeChips.length) {
        if (typeChips.length > 1) html += renderFilterGroupHead('题型', 'type', 'bg-sky-100 text-sky-900 border-sky-200');
        html += renderFilterGroupChips('type', typeChips);
      }

      // ---- 评分组（精确 / 及以上 分开写清楚）----
      const starChips = [];
      filterState.difficultyStars.forEach(s => {
        starChips.push(renderFilterChip('star', '⭐ 恰好' + s + '★', "removeFilterChip('star', '" + s + "')"));
      });
      if (filterState.difficultyMinStar) {
        starChips.push(renderFilterChip('star', '⭐ ' + filterState.difficultyMinStar + '★及以上', "removeFilterChip('minstar', '')"));
      }
      if (starChips.length) {
        if (starChips.length > 1) html += renderFilterGroupHead('评分', 'star', 'bg-amber-100 text-amber-900 border-amber-200');
        html += renderFilterGroupChips('star', starChips);
      }

      // ---- 解析、答案与 OneNote 状态组 ----
      const statusChips = [];
      if (filterState.hasAnswer) statusChips.push(renderFilterChip('status', '✓ 有答案', "removeFilterChip('answer', '')"));
      if (filterState.hasAnalysis) statusChips.push(renderFilterChip('status', '✓ 有解析', "removeFilterChip('analysis', '')"));
      if (filterState.hasOneNote) statusChips.push(renderFilterChip('status', '📝 OneNote有笔记', "removeFilterChip('onenote', '')"));
      if (filterState.bodyMode === 'source_image') statusChips.push(renderFilterChip('status', '🖼️ 仅原图题', "removeFilterChip('bodymode', '')"));
      if (filterState.bodyMode === 'text') statusChips.push(renderFilterChip('status', '📝 仅文字题', "removeFilterChip('bodymode', '')"));
      if (statusChips.length) {
        if (statusChips.length > 1) html += renderFilterGroupHead('完整度与笔记', 'status', 'bg-teal-100 text-teal-900 border-teal-200');
        html += renderFilterGroupChips('status', statusChips);
      }

      if (filterState.datePreset) {
        const names = { today: '今天', '7d': '近7天', '30d': '近30天', custom: '自定义' };
        let dateText = '📅 ' + (names[filterState.datePreset] || filterState.datePreset);
        if (filterState.datePreset === 'custom') {
          dateText += ' ' + (filterState.dateFrom || '…') + ' ~ ' + (filterState.dateTo || '…');
        }
        html += renderFilterChip('date', dateText, "removeFilterChip('date', '')");
      }

      if (filterState.excludeUsedMode) {
        let exclText = '🕒 排除历史用题';
        if (filterState.excludeUsedMode === '30') exclText = '🕒 排除近 30 天用题';
        else if (filterState.excludeUsedMode === '90') exclText = '🕒 排除近 90 天用题';
        else if (filterState.excludeUsedMode === 'all') exclText = '🕒 排除全部历史用题';
        else if (filterState.excludeUsedMode.startsWith('batch:')) {
          const bid = filterState.excludeUsedMode.slice(6);
          const found = usageBatchesCache.find(b => String(b.id) === bid);
          exclText = '🕒 排除《' + escapeHtml(shortFilterLabel(found ? found.title : '指定试卷', 16)) + '》';
        }
        html += renderFilterChip('status', exclText, "removeFilterChip('exclude_used', '')");
      }

      container.innerHTML = html;
    }

    function removeFilterChip(type, val) {
      switch (type) {
        case 'star':
          filterState.difficultyStars = filterState.difficultyStars.filter(s => s !== parseInt(val));
          break;
        case 'minstar':
          filterState.difficultyMinStar = null;
          break;
        case 'type':
          filterState.questionTypes = filterState.questionTypes.filter(t => t !== val);
          break;
        case 'tag':
          filterState.selectedTagIds = filterState.selectedTagIds.filter(id => id !== val);
          break;
        case 'excltag':
          filterState.excludedTagIds = filterState.excludedTagIds.filter(id => id !== val);
          break;
        case 'tag_age':
          filterState.tagAgePreset = '';
          break;
        case 'answer':
          filterState.hasAnswer = false;
          break;
        case 'analysis':
          filterState.hasAnalysis = false;
          break;
        case 'onenote':
          filterState.hasOneNote = false;
          break;
        case 'bodymode':
          filterState.bodyMode = '';
          break;
        case 'date':
          filterState.datePreset = '';
          filterState.dateFrom = '';
          filterState.dateTo = '';
          break;
        case 'exclude_used':
          filterState.excludeUsedMode = '';
          syncExcludeUsedSelectUi();
          break;
        case 'keyword':
          filterState.keyword = '';
          resetServerLibrarySearchState();
          {
            const input = document.getElementById('globalSearchInput');
            if (input) input.value = '';
          }
          break;
        case 'group':
          if (val === 'tag') {
            filterState.selectedTagIds = [];
            filterState.excludedTagIds = [];
            filterState.tagAgePreset = '';
          } else if (val === 'type') {
            filterState.questionTypes = [];
          } else if (val === 'star') {
            filterState.difficultyStars = [];
            filterState.difficultyMinStar = null;
          } else if (val === 'status') {
            filterState.hasAnswer = false;
            filterState.hasAnalysis = false;
            filterState.hasOneNote = false;
            filterState.bodyMode = '';
          } else if (val === 'date') {
            filterState.datePreset = '';
            filterState.dateFrom = '';
            filterState.dateTo = '';
          }
          break;
      }
      syncFilterDropdownStates();
      renderTagFilterDropdownList();
      applyFilters();
    }

    function clearChapterFilter() {
      filterState.chapter = '';
      document.querySelectorAll('.chap-item').forEach(el => el.classList.remove('bg-emerald-50', 'text-emerald-900', 'font-semibold'));
      applyFilters();
    }

    function resetAllFilters() {
      filterState.selectedTagIds = [];
      filterState.excludedTagIds = [];
      filterState.tagAgePreset = '';
      filterState.questionTypes = [];
      filterState.difficultyStars = [];
      filterState.difficultyMinStar = null;
      filterState.hasAnswer = false;
      filterState.hasAnalysis = false;
      filterState.hasOneNote = false;
      filterState.bodyMode = '';
      filterState.keyword = '';
      filterState.chapter = '';
      filterState.paperId = '';
      filterState.paperName = '';
      filterState.smartFilter = '';
      filterState.folderType = 'all';
      filterState.userFolderId = '';
      filterState.folderPaperIds = [];
      filterState.folderTagIds = [];
      filterState.folderSections = [];
      filterState.datePreset = '';
      filterState.dateFrom = '';
      filterState.dateTo = '';
      filterState.excludeUsedMode = '';
      syncExcludeUsedSelectUi();
      resetServerLibrarySearchState();
      folderTreeState.activeId = 'all';

      const searchInput = document.getElementById('globalSearchInput');
      if (searchInput) searchInput.value = '';

      document.querySelectorAll('.sf-item').forEach(el => el.className = 'sf-item flex items-center justify-between px-2.5 py-1.5 rounded-md text-slate-600 hover:bg-slate-100 transition-colors cursor-pointer text-xs');
      document.getElementById('sf_all')?.classList.add('bg-emerald-50', 'text-emerald-900', 'font-semibold');
      document.querySelectorAll('.chap-item').forEach(el => el.classList.remove('bg-emerald-50', 'text-emerald-900', 'font-semibold'));

      syncFilterDropdownStates();
      sortAndRenderPapers();
      renderFolderTree();
      updateFavoritesBadge();
      applyFilters();
    }

    // 勾选一律「先删后加」：原来直接 push，重复勾一次数组里就多一个重复值。
    function toggleTypeFilter(type) {
      if (filterState.questionTypes.includes(type)) {
        filterState.questionTypes = filterState.questionTypes.filter(t => t !== type);
      } else {
        filterState.questionTypes.push(type);
      }
      syncFilterDropdownStates();
      applyFilters();
    }

    function toggleStarFilter(star) {
      if (filterState.difficultyStars.includes(star)) {
        filterState.difficultyStars = filterState.difficultyStars.filter(s => s !== star);
      } else {
        filterState.difficultyStars.push(star);
        // 精确星级与「N★及以上」互斥
        filterState.difficultyMinStar = null;
      }
      syncFilterDropdownStates();
      applyFilters();
    }

    // 「N★及以上」：单选，再点一次取消；与精确星级互斥
    function setMinStar(star) {
      if (filterState.difficultyMinStar === star) {
        filterState.difficultyMinStar = null;
      } else {
        filterState.difficultyMinStar = star;
        filterState.difficultyStars = [];
      }
      syncFilterDropdownStates();
      applyFilters();
    }

    function toggleRequireAnswer() {
      filterState.hasAnswer = !filterState.hasAnswer;
      syncFilterDropdownStates();
      applyFilters();
    }

    function toggleRequireAnalysis() {
      filterState.hasAnalysis = !filterState.hasAnalysis;
      syncFilterDropdownStates();
      applyFilters();
    }

    /**
     * 切换筛选「必须已在 OneNote 记笔记」
     */
    function toggleRequireOneNote() {
      filterState.hasOneNote = !filterState.hasOneNote;
      syncFilterDropdownStates();
      applyFilters();
    }

    function toggleBodyModeFilter(mode) {
      filterState.bodyMode = filterState.bodyMode === mode ? '' : mode;
      syncFilterDropdownStates();
      applyFilters();
    }

    function handleSortChange(sortVal) {
      filterState.sortBy = sortVal;
      if (typeof hideEagleContextMenu === 'function') hideEagleContextMenu();
      applyFilters();
    }

    function toggleFilterDropdown(name) {
      // DOM 里的浮层 id 是驼峰（dropdownTag / dropdownType / dropdownStar /
      // dropdownStatus），这里收到的是小写关键字。直接拼会得到 'dropdowntag'，
      // getElementById 返回 null，下一行 classList 直接抛 TypeError —— 四个筛选
      // 胶囊就全是哑的，点了毫无反应。这里必须驼峰化。
      ensureFilterPanelOpen();
      const drop = document.getElementById(`dropdown${name.charAt(0).toUpperCase()}${name.slice(1)}`);
      if (!drop) return;
      const isHidden = drop.classList.contains('hidden');
      // 浮层在 DOM 里的 class 是 dropdown-menu，不是 filter-dropdown。
      document.querySelectorAll('.dropdown-menu').forEach(d => d.classList.add('hidden'));
      // 题型/难度浮层是动态渲染的，打开前先按 filterState 重建，
      // 否则首次打开是空的（而且勾选态会跟真实状态对不上）。
      if (name === 'type') renderTypeFilterDropdownList();
      if (name === 'star') renderStarFilterDropdownList();
      if (name === 'tag') {
        renderTagAgeFilterRow();
        renderTagFilterDropdownList();
      }
      if (name === 'date') syncDateFilterUI();
      if (name === 'usage') syncExcludeUsedSelectUi();
      if (isHidden) drop.classList.remove('hidden');
    }

    function renderTagAgeFilterRow() {
      const row = document.getElementById('dropTagAgeRow');
      if (!row) return;
      row.innerHTML = TAG_AGE_OPTIONS.map(opt => {
        const active = (filterState.tagAgePreset || '') === opt.key;
        const cls = active
          ? 'bg-emerald-600 text-white border-emerald-600 font-semibold'
          : 'bg-slate-50 text-slate-600 border-slate-200 hover:bg-slate-100';
        return `<button type="button" onclick="setTagAgePreset('${opt.key}')" class="px-1.5 py-0.5 rounded border text-[10px] cursor-pointer transition-colors ${cls}">${escapeHtml(opt.shortLabel)}</button>`;
      }).join('');
    }

    function setTagAgePreset(preset) {
      const clean = String(preset || '').trim();
      filterState.tagAgePreset = (filterState.tagAgePreset === clean && clean !== '') ? '' : clean;
      renderTagAgeFilterRow();
      syncFilterDropdownStates();
      applyFilters();
    }

    function renderTagFilterDropdownList() {
      const container = document.getElementById('dropTagListContainer');
      if (!container) return;
      // 搜索框 oninput 会进这里。分组对象只留了 id/name，拼音和别名在目录上，
      // 不读输入框、不回目录查的话，打「空间」列表还是整份考点。
      const searchEl = document.getElementById('dropTagSearchInput');
      const query = searchEl ? String(searchEl.value || '') : '';
      const catalogueById = new Map((Array.isArray(tagCatalogue) ? tagCatalogue : []).map(t => [t.id, t]));
      const sections = [];
      tagGroupsData.forEach(g => {
        const tags = (g.tags || []).filter(t => matchTagByQuery(catalogueById.get(t.id) || t, query));
        if (!tags.length) return;
        sections.push(`
        <div class="mb-2">
          <div class="text-[10px] font-bold text-slate-400 mb-1">${escapeHtml(g.name)}</div>
          <div class="flex flex-wrap gap-1">
            ${tags.map(t => {
              const picked = filterState.selectedTagIds.includes(t.id);
              const banned = filterState.excludedTagIds.includes(t.id);
              const cls = picked
                ? 'bg-emerald-500 border-emerald-500 text-white'
                : (banned
                  ? 'bg-rose-50 border-rose-300 text-rose-700 line-through'
                  : 'bg-white border-slate-200 text-slate-700 hover:border-emerald-400');
              const tip = banned ? '已排除（再次点击取消）'
                : (picked ? '已选中（再次点击取消）' : '点击选中，Alt 点击排除');
              return `
              <button 
                onclick="handleTagFilterClick('${t.id}', event)"
                title="${tip}"
                class="px-2 py-0.5 rounded text-[11px] border cursor-pointer transition-colors ${cls}"
              >
                ${escapeHtml(t.name)}
              </button>`;
            }).join('')}
          </div>
        </div>`);
      });
      if (!sections.length) {
        const q = query.trim();
        container.innerHTML = q
          ? `<div class="py-6 text-center text-[11px] text-slate-400">没有匹配「${escapeHtml(q)}」的标签</div>`
          : `<div class="py-6 text-center text-[11px] text-slate-400">还没有标签</div>`;
        return;
      }
      container.innerHTML = sections.join('');

      triggerKaTeX(container);
    }

    function handleTagFilterClick(tagId, e) {
      if (e) e.stopPropagation();
      const alt = !!(e && e.altKey);
      if (alt) {
        // Alt 点击 = 排除。浮层 placeholder 上一直写着这个功能，以前是死的
        // （handleTagFilterClick 从来没读过 altKey，excludedTagIds 永远是空）。
        const wasExcluded = filterState.excludedTagIds.includes(tagId);
        filterState.excludedTagIds = filterState.excludedTagIds.filter(id => id !== tagId);
        if (!wasExcluded) filterState.excludedTagIds.push(tagId);
        filterState.selectedTagIds = filterState.selectedTagIds.filter(id => id !== tagId);
      } else {
        const wasSelected = filterState.selectedTagIds.includes(tagId);
        filterState.selectedTagIds = filterState.selectedTagIds.filter(id => id !== tagId);
        if (!wasSelected) filterState.selectedTagIds.push(tagId);
        filterState.excludedTagIds = filterState.excludedTagIds.filter(id => id !== tagId);
      }
      renderTagFilterDropdownList();
      updateFilterPillBadges();
      applyFilters();
    }

    // 必须与入库 question_type / 编辑弹窗 option value 一致，否则点「解答题」「填空题」会筛出 0 题
    const FILTER_TYPE_OPTIONS = [
      { code: 'single_choice', label: '单选题' },
      { code: 'multiple_choice', label: '多选题' },
      { code: 'fill_blank', label: '填空题' },
      { code: 'true_false', label: '判断题' },
      { code: 'free_response', label: '解答题' },
      { code: 'unknown', label: '题型未定' }
    ];

    // 题型/难度浮层改成动态渲染：以前是静态 HTML，重新打开浮层勾选态全丢，
    // 用户只能反复勾（还会 push 出重复值）。
    function renderTypeFilterDropdownList() {
      const container = document.getElementById('dropTypeList');
      if (!container) return;
      container.innerHTML = FILTER_TYPE_OPTIONS.map(o => {
        const on = filterState.questionTypes.includes(o.code);
        const cls = on
          ? 'bg-emerald-500 border-emerald-500 text-white font-bold'
          : 'bg-white border-slate-200 text-slate-700 hover:border-emerald-400';
        return `
        <button onclick="toggleTypeFilter('${o.code}')" title="${on ? '已选中（再次点击取消）' : '点击选中'}"
          class="w-full text-left px-2 py-1.5 rounded-md border text-xs cursor-pointer transition-colors ${cls}">
          ${o.label}
        </button>`;
      }).join('');
    }

    function renderStarFilterDropdownList() {
      const list = document.getElementById('dropStarList');
      if (list) {
        list.innerHTML = [5, 4, 3, 2, 1].map(s => {
          const on = filterState.difficultyStars.includes(s);
          const cls = on
            ? 'bg-amber-500 border-amber-500 text-white font-bold'
            : 'bg-white border-slate-200 text-slate-700 hover:border-amber-400';
          return `
          <button onclick="toggleStarFilter(${s})" title="${on ? '已选中（再次点击取消）' : '只看恰好该评分'}"
            class="w-full text-left px-2 py-1.5 rounded-md border text-xs cursor-pointer transition-colors ${cls}">
            <span class="${on ? 'text-white' : 'text-amber-500'} font-bold">${'★'.repeat(s)}${'☆'.repeat(5 - s)} (${s}星)</span>
          </button>`;
        }).join('');
      }
      const minRow = document.getElementById('dropStarMinRow');
      if (minRow) {
        minRow.innerHTML = [1, 2, 3, 4, 5].map(s => {
          const on = filterState.difficultyMinStar === s;
          return `
            <button onclick="setMinStar(${s})"
              class="px-1 py-1 rounded text-[11px] border transition-colors ${on
                ? 'bg-amber-500 border-amber-500 text-white font-bold'
                : 'bg-white border-slate-200 text-slate-600 hover:border-amber-400'}"
              title="${s}★及以上（含更高）">${s}★</button>`;
        }).join('');
      }
    }

    function syncFilterDropdownStates() {
      renderTagAgeFilterRow();
      renderTypeFilterDropdownList();
      renderStarFilterDropdownList();
      const ansBtn = document.getElementById('btnRequireAnswer');
      if (ansBtn) {
        ansBtn.className = 'w-full text-left px-2 py-1.5 rounded-md border text-xs cursor-pointer transition-colors ' +
          (filterState.hasAnswer
            ? 'bg-teal-500 border-teal-500 text-white font-bold'
            : 'bg-white border-slate-200 text-slate-700 hover:border-teal-400');
      }
      const anaBtn = document.getElementById('btnRequireAnalysis');
      if (anaBtn) {
        anaBtn.className = 'w-full text-left px-2 py-1.5 rounded-md border text-xs cursor-pointer transition-colors ' +
          (filterState.hasAnalysis
            ? 'bg-teal-500 border-teal-500 text-white font-bold'
            : 'bg-white border-slate-200 text-slate-700 hover:border-teal-400');
      }
      const oneBtn = document.getElementById('btnRequireOneNote');
      if (oneBtn) {
        oneBtn.className = 'w-full text-left px-2 py-1.5 rounded-md border text-xs cursor-pointer transition-colors ' +
          (filterState.hasOneNote
            ? 'bg-teal-500 border-teal-500 text-white font-bold'
            : 'bg-white border-slate-200 text-slate-700 hover:border-teal-400');
      }
      const bodyImgBtn = document.getElementById('btnBodySourceImage');
      if (bodyImgBtn) {
        bodyImgBtn.className = 'w-full text-left px-2 py-1.5 rounded-md border text-xs cursor-pointer transition-colors ' +
          (filterState.bodyMode === 'source_image'
            ? 'bg-amber-500 border-amber-500 text-white font-bold'
            : 'bg-white border-slate-200 text-slate-700 hover:border-amber-400');
      }
      const bodyTxtBtn = document.getElementById('btnBodyText');
      if (bodyTxtBtn) {
        bodyTxtBtn.className = 'w-full text-left px-2 py-1.5 rounded-md border text-xs cursor-pointer transition-colors ' +
          (filterState.bodyMode === 'text'
            ? 'bg-teal-500 border-teal-500 text-white font-bold'
            : 'bg-white border-slate-200 text-slate-700 hover:border-teal-400');
      }
      updateFilterPillBadges();
      syncDateFilterUI();
      syncExcludeUsedSelectUi();
    }

    function openLightboxSourceImage() {
      const img = document.getElementById('lightboxImage');
      const url = (window.__lightboxImageUrl) || (img && img.getAttribute('src')) || '';
      if (!url) { showToast('没有可打开的原图', 'error'); return; }
      window.open(url, '_blank', 'noopener');
    }

    function previewImageModal(url, title = '原卷配图') {
      const modal = document.getElementById('imageLightboxModal');
      const img = document.getElementById('lightboxImage');
      const titleEl = document.getElementById('lightboxTitle');
      window.__lightboxImageUrl = url;
      if (!modal || !img) return;

      img.src = url;
      if (titleEl) titleEl.innerText = title;
      modal.classList.remove('hidden');
    }

    // 事件委托兼容列表虚拟挂载和内容净化；不把图片 URL 拼进内联脚本。
    document.addEventListener('click', (event) => {
      const button = event.target.closest && event.target.closest('[data-eagle-option-preview]');
      const image = button && button.querySelector('img');
      if (!image) return;
      event.stopPropagation();
      previewImageModal(image.currentSrc || image.src, image.alt);
    }, true);

    function closeImageLightboxModal() {
      window.__lightboxImageUrl = '';
      const modal = document.getElementById('imageLightboxModal');
      if (modal) modal.classList.add('hidden');
    }

    // ---- 标签管理中心：真实目录与个人分组 ----
    let modalTagGroupKind = 'knowledge';
    let personalTagGroups = [];
    let personalTagGroupOps = [];

    async function loadPersonalTagGroups() {
      if (typeof fetch !== 'function') return;
      try {
        const res = await fetch(`${API_BASE}/api/library/tag-groups`, {
          headers: { 'X-QB-Request': '1', 'Referer': window.location.href },
          cache: 'no-store'
        });
        if (!res.ok) return;
        const data = await res.json().catch(() => null);
        if (data && Array.isArray(data.groups)) {
          personalTagGroups = data.groups;
          personalTagGroupOps = Array.isArray(data.operations) ? data.operations : [];
        }
      } catch (e) {}
    }

    async function mutatePersonalTagGroup(payload) {
      try {
        const res = await fetch(`${API_BASE}/api/library/tag-groups`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-QB-Request': '1',
            'Referer': window.location.href
          },
          body: JSON.stringify(payload || {})
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          showToast(data.error || `个人分组操作失败(${res.status})`, 'error');
          return null;
        }
        if (Array.isArray(data.groups)) personalTagGroups = data.groups;
        if (Array.isArray(data.operations)) personalTagGroupOps = data.operations;
        renderModalTags();
        return data;
      } catch (e) {
        showToast('个人分组操作失败：' + e.message, 'error');
        return null;
      }
    }

    async function createPersonalTagGroupPrompt() {
      const name = window.prompt('新建个人分组名称：', '');
      if (!name || !name.trim()) return;
      const data = await mutatePersonalTagGroup({ action: 'create_group', name: name.trim() });
      if (data) showToast(`已新建个人分组「${name.trim()}」`, 'success');
    }

    async function renamePersonalTagGroupPrompt(groupId, oldName) {
      const name = window.prompt('重命名个人分组：', oldName || '');
      if (!name || !name.trim() || name.trim() === oldName) return;
      const data = await mutatePersonalTagGroup({ action: 'update_group', group_id: groupId, name: name.trim() });
      if (data) showToast(`已重命名为「${name.trim()}」`, 'success');
    }

    async function deletePersonalTagGroupPrompt(groupId, name) {
      if (!window.confirm(`删除个人分组「${name}」？（标签本身与题目标签不会受影响，可撤销）`)) return;
      const data = await mutatePersonalTagGroup({ action: 'delete_group', group_id: groupId });
      if (data) showToast(`已删除个人分组「${name}」`, 'info');
    }

    async function addTagToPersonalGroupPrompt(groupId) {
      const name = window.prompt('输入要加入此分组的标签完整名称（多个用逗号分隔）：', '');
      if (!name || !name.trim()) return;
      const names = name.split(/[,，]/).map(s => s.trim()).filter(Boolean);
      if (!names.length) return;
      const data = await mutatePersonalTagGroup({ action: 'add_tags', group_id: groupId, tag_ids: names });
      if (data) showToast(data.message || '已添加标签到个人分组', 'success');
    }

    async function removeTagFromPersonalGroup(groupId, tagId) {
      const data = await mutatePersonalTagGroup({ action: 'remove_tags', group_id: groupId, tag_ids: [tagId] });
      if (data) showToast('已从个人分组移出标签', 'info');
    }

    async function undoPersonalTagGroupAction() {
      const data = await mutatePersonalTagGroup({ action: 'undo' });
      if (data) showToast(data.message || '已撤销个人分组操作', 'success');
    }

    function setModalTagGroup(kind) {
      modalTagGroupKind = kind;
      if (kind === 'personal_groups') {
        void loadPersonalTagGroups().then(() => renderModalTags());
      } else {
        renderModalTags();
      }
    }

    function renderModalTags() {
      const navEl = document.getElementById('modalTagGroupsNav');
      const listEl = document.getElementById('modalTagList');
      if (!navEl || !listEl) return;

      const kinds = [
        { kind: 'knowledge', label: '考点知识', count: tagCatalogue.filter(t => t.kind === 'knowledge').length },
        { kind: 'method', label: '解题方法', count: tagCatalogue.filter(t => t.kind === 'method').length },
        { kind: 'custom', label: '自定义', count: tagCatalogue.filter(t => t.kind === 'custom').length },
        { kind: 'legacy', label: '历史遗留', count: tagCatalogue.filter(t => t.kind === 'legacy').length },
        { kind: 'personal_groups', label: '个人分组', count: personalTagGroups.length }
      ];
      navEl.innerHTML = kinds.map(k => {
        const active = modalTagGroupKind === k.kind;
        return `<div onclick="setModalTagGroup('${k.kind}')" class="flex items-center justify-between px-2 py-1.5 rounded cursor-pointer transition-colors ${active ? 'bg-emerald-50 text-emerald-900 font-semibold' : 'text-slate-600 hover:bg-slate-100'}">
          <span>${k.label}</span><span class="font-mono text-[10px] opacity-60">${k.count}</span>
        </div>`;
      }).join('');

      const searchEl = document.getElementById('modalSearchTagInput');
      const kw = ((searchEl && searchEl.value) || '').trim().toLowerCase();

      if (modalTagGroupKind === 'personal_groups') {
        const groups = personalTagGroups.filter(g =>
          !kw
          || String(g.name || '').toLowerCase().includes(kw)
          || (g.tags || []).some(t => String(t.name || '').toLowerCase().includes(kw))
        );
        const canUndo = personalTagGroupOps.some(op => !op.undone);
        const headerBar = `<div class="flex items-center justify-between gap-2 pb-2 mb-2 border-b border-slate-100">
          <span class="text-[11px] text-slate-400">个人分组仅用于整理，不等同知识上下级</span>
          <div class="flex items-center gap-2 shrink-0">
            ${canUndo ? '<button onclick="undoPersonalTagGroupAction()" class="text-[11px] text-slate-600 hover:text-emerald-700 hover:underline">撤销</button>' : ''}
            <button onclick="createPersonalTagGroupPrompt()" class="px-2 py-1 text-[11px] bg-emerald-600 text-white rounded hover:bg-emerald-700">+ 新建分组</button>
          </div>
        </div>`;
        if (!groups.length) {
          listEl.innerHTML = headerBar + '<div class="py-8 text-center text-slate-400">暂无个人分组，可点击右上角「+ 新建分组」</div>';
          return;
        }
        listEl.innerHTML = headerBar + groups.map(g => {
          const safeId = escapeInlineJsArg(g.id);
          const safeName = escapeInlineJsArg(g.name);
          const chips = (g.tags || []).map(t => `<span class="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-slate-100 text-slate-700 text-[10px]">${escapeHtml(t.name)}<button type="button" onclick="removeTagFromPersonalGroup('${safeId}', '${escapeInlineJsArg(t.id)}')" class="text-slate-400 hover:text-rose-500" title="移出分组">×</button></span>`).join('');
          return `<div class="p-2.5 rounded-lg border border-slate-200/80 bg-slate-50/40 space-y-1.5 mb-2">
            <div class="flex items-center justify-between gap-2">
              <div class="font-semibold text-slate-800 truncate">${escapeHtml(g.name)} <span class="font-mono text-[10px] font-normal text-slate-400">(${(g.tags || []).length})</span></div>
              <div class="flex items-center gap-2 shrink-0 text-[10px]">
                <button onclick="addTagToPersonalGroupPrompt('${safeId}')" class="text-emerald-600 hover:underline">+ 加标签</button>
                <button onclick="renamePersonalTagGroupPrompt('${safeId}', '${safeName}')" class="text-slate-600 hover:underline">重命名</button>
                <button onclick="deletePersonalTagGroupPrompt('${safeId}', '${safeName}')" class="text-rose-500 hover:underline">删除</button>
              </div>
            </div>
            <div class="flex flex-wrap gap-1">${chips || '<span class="text-[10px] text-slate-400">暂无标签</span>'}</div>
          </div>`;
        }).join('');
        return;
      }

      const list = tagCatalogue.filter(t => t.kind === modalTagGroupKind && (!kw || String(t.name).toLowerCase().includes(kw)));
      if (!list.length) {
        listEl.innerHTML = '<div class="py-8 text-center text-slate-400">没有匹配的标签</div>';
        return;
      }
      listEl.innerHTML = list.map(t => `
        <div class="flex items-center justify-between px-2 py-1.5 rounded hover:bg-slate-50 border-b border-slate-50">
          <div class="flex items-center gap-2 min-w-0">
            <span class="truncate text-slate-700">${escapeHtml(t.name)}</span>
            ${t.active ? '' : '<span class="text-[9px] px-1 rounded bg-slate-200 text-slate-500">已停用</span>'}
            <span class="font-mono text-[10px] text-slate-400 shrink-0">${t.count || 0} 题</span>
          </div>
          <button onclick="toggleTagActive('${t.id}')" class="text-[10px] shrink-0 ${t.active ? 'text-rose-500 hover:underline' : 'text-emerald-600 hover:underline'}">${t.active ? '停用' : '启用'}</button>
        </div>
      `).join('');
    }

    async function mutateCatalogue(payload) {
      const body = Object.assign({
        revision: tagCatalogueRevision,
        request_id: makeRequestId('eagle-catalogue')
      }, payload || {});
      if (!body.request_id) body.request_id = makeRequestId('eagle-catalogue');
      try {
        let res = await fetch(`${API_BASE}/api/library/tags`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-QB-Request': '1',
            'Referer': window.location.href
          },
          body: JSON.stringify(body)
        });
        // 目录乐观锁过期：拉新 revision 后自动重试一次
        if (res.status === 409) {
          const fresh = await reloadTagCatalogue();
          if (fresh && typeof fresh.revision === 'number') {
            body.revision = fresh.revision;
            body.request_id = makeRequestId('eagle-catalogue');
            res = await fetch(`${API_BASE}/api/library/tags`, {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                'X-QB-Request': '1',
                'Referer': window.location.href
              },
              body: JSON.stringify(body)
            });
          }
        }
        if (!res.ok) {
          const txt = await res.text();
          showToast(`操作失败(${res.status})：${txt.slice(0, 140)}`, 'error');
          return false;
        }
        const data = await res.json().catch(() => ({}));
        if (typeof data.revision === 'number') tagCatalogueRevision = data.revision;
        await reloadTagCatalogue();
        renderModalTags();
        renderFolderTree();
        return true;
      } catch (e) {
        showToast('操作失败：' + e.message, 'error');
        return false;
      }
    }

    let unusedTagSweepTimer = null;
    let unusedTagSweeping = false;

    function scheduleUnusedCustomTagSweep() {
      if (unusedTagSweeping || unusedTagSweepTimer) return;
      unusedTagSweepTimer = setTimeout(() => {
        unusedTagSweepTimer = null;
        void sweepUnusedCustomTags();
      }, 400);
    }

    async function retireUnusedCustomTag(tag) {
      if (!tagIsUnusedCustom(tag)) return false;
      const impactRes = await fetch(
        `${API_BASE}/api/library/tags/impact?action=delete_tag&tag_id=${encodeURIComponent(tag.id)}`,
        { headers: { 'X-QB-Request': '1', 'Referer': window.location.href } }
      );
      if (!impactRes.ok) return false;
      const impact = await impactRes.json();
      if ((impact.question_count || 0) > 0) return false;
      return mutateCatalogue({
        action: 'delete_tag',
        tag_id: tag.id,
        impact_token: impact.token,
        confirmed: true,
        revision: typeof impact.revision === 'number' ? impact.revision : tagCatalogueRevision
      });
    }

    async function sweepUnusedCustomTags() {
      if (unusedTagSweeping || typeof tagCatalogue === 'undefined') return;
      const pending = tagCatalogue.filter(tagIsUnusedCustom);
      if (!pending.length) return;
      unusedTagSweeping = true;
      const removed = [];
      try {
        for (const tag of pending) {
          const ok = await retireUnusedCustomTag(tag);
          if (ok) removed.push(tag.name);
        }
      } finally {
        unusedTagSweeping = false;
      }
      if (removed.length) {
        showToast('已去掉没有题目使用的标签：' + removed.join('、'), 'info');
      }
    }

    async function reloadTagCatalogue() {
      try {
        const res = await fetch(`${API_BASE}/api/library/tags`, {
          headers: { 'X-QB-Request': '1', 'Referer': window.location.href }
        });
        if (!res.ok) {
          tagCatalogueReadError = `读取失败（HTTP ${res.status}）`;
          // 谁调的都别想悄悄咽下去：目录读不到，标签筛选和文件夹树都是空的，
          // 不说一声就等着被当成「这库本来就没标签」。
          showToast('标签目录没读到（HTTP ' + res.status + '）：标签筛选和文件夹树暂时是空的，不是真的没有标签。刷新页面再试。', 'error');
          return null;
        }
        const data = await res.json();
        if (!Array.isArray(data.tags)) {
          tagCatalogueReadError = '返回内容里没有标签列表';
          showToast('标签目录没读到（返回内容里没有标签列表）：标签筛选和文件夹树暂时是空的，不是真的没有标签。刷新页面再试。', 'error');
          return null;
        }
        tagCatalogueReadError = '';
        tagCatalogueRevision = data.revision || tagCatalogueRevision;
        tagCatalogue = data.tags.map(t => ({
          id: t.id, name: t.name, kind: t.kind, description: t.description || '',
          color: t.color || '', aliases: t.aliases || [], levels: t.levels || [],
          active: t.active !== false, favorite: !!t.favorite,
          parent_ids: t.parent_ids || [], child_ids: t.child_ids || [],
          count: t.count || 0, direct_count: t.direct_count || 0,
          subtree_count: t.subtree_count || 0,
          system_key: t.system_key || '',
          // 1.26.53：拼音搜索靠这三个字段。少了它们，刷新目录之后
          // 按拼音就搜不到了（正好是最需要它的时候）。
          pinyin: t.pinyin || '', initials: t.initials || '',
          search_keys: t.search_keys || [],
          isPinned: !!t.favorite
        }));
        tagGroupsData.forEach(g => g.tags = []);
        _filterTagNameCache = null;
        tagCatalogue.forEach(t => {
          const group = t.kind === 'method' ? tagGroupsData[1] : (t.kind === 'knowledge' ? tagGroupsData[0] : tagGroupsData[2]);
          group.tags.push({ id: t.id, name: t.name, color: group.color, useCount: t.count || 0, isPinned: !!t.favorite });
        });
        renderTagFilterDropdownList();
        scheduleUnusedCustomTagSweep();
        return data;
      } catch (e) {
        console.warn('reloadTagCatalogue failed:', e);
        tagCatalogueReadError = `读取失败：${(e && e.message) || '网络错误'}`;
        showToast('标签目录没读到（' + tagCatalogueReadError + '）：标签筛选和文件夹树暂时是空的，不是真的没有标签。刷新页面再试。', 'error');
        return null;
      }
    }

    async function toggleTagActive(tagId) {
      const tag = tagCatalogue.find(t => t.id === tagId);
      if (!tag) return;
      const action = tag.active ? 'deactivate_tag' : 'activate_tag';
      const ok = await mutateCatalogue({ action, tag_id: tagId });
      if (ok) showToast(tag.active ? '已停用标签' : '已启用标签', 'success');
    }

    function promptCreateNewTagInModal() {
      const name = window.prompt('新标签名称：', '');
      if (!name || !name.trim()) return;
      const kind = (modalTagGroupKind === 'knowledge' || modalTagGroupKind === 'method') ? modalTagGroupKind : 'custom';
      const levelInput = window.prompt('适用学段：初中 / 高中（直接回车 = 高中）', '高中');
      const level = (levelInput || '').trim() === '初中' ? '初中' : '高中';
      mutateCatalogue({
        action: 'create_tag',
        name: name.trim(),
        kind,
        levels: [level],
        description: '',
        color: '',
        aliases: [],
        parent_ids: [],
        related_method_ids: []
      }).then(ok => {
        if (ok) showToast(`已新建标签「${name.trim()}」`, 'success');
      });
    }

    // 题有据社区站点地址：可在界面中配置并持久化到本地；默认指向正式社区域名。
    const DEFAULT_COMMUNITY_SITE_URL = 'https://community.tiyouju.com/';
    const COMMUNITY_URL_STORAGE_KEY = 'tyj_community_site_url';

    function getCommunitySiteUrl() {
      try {
        const saved = localStorage.getItem(COMMUNITY_URL_STORAGE_KEY);
        if (saved && /^https?:\/\//i.test(saved.trim())) return saved.trim();
      } catch (_) {}
      return DEFAULT_COMMUNITY_SITE_URL;
    }

    function isLocalLoopbackUrl(url) {
      return /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$)/i.test(url);
    }

    function syncCommunityModalView(forceReload = false) {
      const url = getCommunitySiteUrl();
      const input = document.getElementById('communityUrlInput');
      if (input && input.value !== url) input.value = url;
      const link = document.getElementById('communityOpenExternal');
      if (link) link.href = url;
      const frame = document.getElementById('communityFrame');
      const notice = document.getElementById('communityExternalNotice');
      if (!frame || !notice) return;
      if (isLocalLoopbackUrl(url)) {
        notice.classList.add('hidden');
        notice.classList.remove('flex');
        frame.classList.remove('hidden');
        if (!frame.dataset.loaded || forceReload || frame.dataset.loadedUrl !== url) {
          frame.src = url;
          frame.dataset.loaded = '1';
          frame.dataset.loadedUrl = url;
        }
      } else {
        frame.classList.add('hidden');
        frame.removeAttribute('src');
        delete frame.dataset.loaded;
        notice.classList.remove('hidden');
        notice.classList.add('flex');
      }
    }

    function saveCommunitySiteUrl() {
      const input = document.getElementById('communityUrlInput');
      const raw = (input?.value || '').trim();
      if (!/^https?:\/\//i.test(raw)) {
        showToast('请填写以 http:// 或 https:// 开头的社区地址', 'error');
        return;
      }
      try {
        localStorage.setItem(COMMUNITY_URL_STORAGE_KEY, raw);
      } catch (_) {}
      syncCommunityModalView(true);
      showToast('已保存社区站点地址', 'success');
    }
    window.saveCommunitySiteUrl = saveCommunitySiteUrl;

    async function openCommunityInBrowser() {
      const url = getCommunitySiteUrl();
      try {
        const resp = await fetch(`${API_BASE}/api/open-external`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-QB-Request': '1' },
          body: JSON.stringify({ url })
        });
        if (!resp.ok) throw new Error(String(resp.status));
      } catch (_) {
        showToast('没能用默认浏览器打开资源社区', 'error');
      }
    }

    function reloadCommunityFrame() {
      const url = getCommunitySiteUrl();
      if (isLocalLoopbackUrl(url)) {
        syncCommunityModalView(true);
      } else {
        window.open(url, '_blank', 'noopener');
      }
    }

    function closeCommunityModal() {
      document.getElementById('communityModal')?.classList.add('hidden');
    }

    function openTagManagerModal() {
      const modal = document.getElementById('tagManagerModal');
      if (!modal) return;
      modal.classList.remove('hidden');
      renderModalTags();
      void loadPersonalTagGroups().then(() => renderModalTags());
    }

    function closeTagManagerModal() {
      const modal = document.getElementById('tagManagerModal');
      if (modal) modal.classList.add('hidden');
    }

    // ================= 全局快捷键与事件监听 =================
    function setupEventListeners() {
      const qContainer = document.getElementById('questionListContainer');
      if (qContainer) {
        qContainer.addEventListener('scroll', () => {
          eagleVirtualList.onScroll();
          const { scrollTop, scrollHeight, clientHeight } = qContainer;
          const nearBottom = scrollTop + clientHeight >= scrollHeight - 360;
          if (nearBottom) {
            if (serverSearchActive && serverSearchNextOffset !== null && !serverSearchLoading) {
              void loadMoreServerSearchResults();
            } else if (libraryOnDemandMode && !libraryOnDemandLoading && libraryBackgroundOffset < libraryTotalCount) {
              void loadNextOnDemandBatch();
            }
          }
          if (renderedQuestionCount >= filteredQuestions.length) return;
          if (scrollTop + clientHeight >= scrollHeight - 300) {
            renderNextQuestionChunk();
          }
        }, { passive: true });
        qContainer.addEventListener('dragover', (e) => {
          const dt = e.dataTransfer;
          if (!dt || !dt.types || !Array.from(dt.types).includes('Files')) return;
          e.preventDefault();
          dt.dropEffect = 'copy';
        });
        qContainer.addEventListener('drop', (e) => {
          const files = e.dataTransfer && e.dataTransfer.files ? Array.from(e.dataTransfer.files) : [];
          const zipFile = files.find(f => f && /\.zip$/i.test(f.name || ''));
          if (!zipFile) return;
          e.preventDefault();
          e.stopPropagation();
          void handleLocalZipDropImport(zipFile);
        });
      }

      const searchInput = document.getElementById('globalSearchInput');
      if (searchInput) {
        searchInput.addEventListener('input', (e) => {
          const val = e.target.value.trim();
          filterState.keyword = val;
          if (serverSearchDebounceTimer) clearTimeout(serverSearchDebounceTimer);
          if (!val) {
            resetServerLibrarySearchState();
            applyFilters();
            return;
          }
          applyFilters();
          if (libraryOnDemandMode || libraryBackgroundPending || questionsData.length < libraryTotalCount) {
            serverSearchDebounceTimer = setTimeout(() => {
              void runServerLibrarySearch(val);
            }, 180);
          }
        });
      }

      document.addEventListener('click', (e) => {
        const menuEl = document.getElementById('eagleContextMenu');
        if (menuEl && !menuEl.contains(e.target)) {
          hideEagleContextMenu();
        }
        const appMenuEl = document.getElementById('eagleAppMainMenu');
        const isAppMenuBtn = e.target && typeof e.target.closest === 'function' && (e.target.closest('#btnEagleAppMenu') || e.target.closest('#btnCollapsedAppMenu'));
        if (appMenuEl && !appMenuEl.contains(e.target) && !isAppMenuBtn) {
          hideEagleAppMainMenu();
        }
        // 浮层的 class 是 dropdown-menu；胶囊按钮没有 .filter-pill-btn 这个类，
        // 用 id 前缀（pillBtnTag/pillBtnType/pillBtnStar/pillBtnStatus）来判。
        // 两个判断都错的话，点一下胶囊就会把刚打开的浮层又关掉。
        if (e.target && typeof e.target.closest === 'function' && !e.target.closest('.dropdown-menu') && !e.target.closest('[id^="pillBtn"]')) {
          document.querySelectorAll('.dropdown-menu').forEach(d => d.classList.add('hidden'));
        }
        if (folderKeyboardIgnoreClick) {
          folderKeyboardIgnoreClick = false;
        } else if ((folderKeyboardArmed || folderKeyboardCursorId) && e.target && typeof e.target.closest === 'function' && !e.target.closest('#folderTreeContainer')) {
          folderKeyboardArmed = false;
          folderKeyboardCursorId = '';
          if (typeof paintFolderKeyboardCursor === 'function') paintFolderKeyboardCursor();
        }
      });

      document.addEventListener('contextmenu', (e) => {
        const menuEl = document.getElementById('eagleContextMenu');
        if (menuEl && !menuEl.contains(e.target)) {
          hideEagleContextMenu();
        }
        const appMenuEl = document.getElementById('eagleAppMainMenu');
        if (appMenuEl && !appMenuEl.contains(e.target)) {
          hideEagleAppMainMenu();
        }
      });

      // 强大的键盘快捷键体系 (Eagle 灵魂交互)
      document.addEventListener('keydown', (e) => {
        // Tab：专注模式（输入框内不拦截，留给焦点移动）
        if (e.key === 'Tab' && !e.ctrlKey && !e.altKey && !e.metaKey) {
          const quickLookOpen = document.getElementById('quickLookModal')?.classList.contains('hidden') === false;
          if (!quickLookOpen && !isEditableKeyTarget(e.target)) {
            e.preventDefault();
            toggleFocusMode();
            return;
          }
        }

        // 如果正在输入文本，只响应 Escape（含 INPUT、TEXTAREA 及 contenteditable 可编辑节点）
        const isTyping = !!(
          document.activeElement && (
            document.activeElement.tagName === 'INPUT' ||
            document.activeElement.tagName === 'TEXTAREA' ||
            document.activeElement.isContentEditable
          )
        );

        if (e.key === 'Escape') {
          if (document.getElementById('unifiedEditorDialog')?.open || document.getElementById('answerEditorDialog')?.open) {
            if (typeof closeSolutionEditor === 'function') closeSolutionEditor();
            return;
          }
          if (!document.getElementById('originalPaperModal')?.classList.contains('hidden') && opState.recropStart) {
            clearOpRecropSelection();
            return;
          }
          const closePrompt = document.getElementById('commUploadClosePrompt');
          if (closePrompt && !closePrompt.classList.contains('hidden')) {
            dismissCommunityUploadClosePrompt();
            return;
          }
          hideEagleContextMenu();
          hideEagleAppMainMenu();
          closeDeleteConfirmModal();
          closeFolderPickerModal();
          closeImageLightboxModal();
          closeBasketExportModal();
          closeTagManagerModal();
          closeQuickLookModal();
          closeOriginalPaperModal();
          closeShortcutsModal();
          closeEagleHelpModal();
          closeDedupCenterModal();
          closeEaglePreferencesModal();
          closeCommunityUploadCenter();
          closeCommunityPublishModal();
          closeCommunityImportModal();
          clearBatchSelection();
          return;
        }

        if (e.key === 'F11' && !e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey) {
          e.preventDefault();
          void toggleAppFullscreen();
          return;
        }

        // Ctrl+= / Ctrl+- / Ctrl+0：放大、缩小、恢复整个界面（输入框里也能用）
        if (e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey) {
          const key = e.key;
          if (key === '=' || key === '+' || e.code === 'NumpadAdd') {
            e.preventDefault();
            bumpEagleUiScale(EAGLE_UI_SCALE_STEP, { toast: true });
            return;
          }
          if (key === '-' || key === '_' || e.code === 'NumpadSubtract') {
            e.preventDefault();
            bumpEagleUiScale(-EAGLE_UI_SCALE_STEP, { toast: true });
            return;
          }
          if (key === '0' || e.code === 'Numpad0') {
            e.preventDefault();
            resetEagleUiScale({ toast: true });
            return;
          }
          if (key === ',' || e.code === 'Comma') {
            e.preventDefault();
            openEaglePreferencesModal('general');
            return;
          }
        }

        if (isTyping) return;

        // 题库简洁 Ctrl+键 快捷键（字母全部带 Ctrl 防单键误触）
        if (e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey) {
          const lower = String(e.key || '').toLowerCase();
          if (lower === 'i') {
            e.preventDefault();
            hideEagleAppMainMenu();
            window.location.href = '/';
            return;
          }
          if (lower === 'k') {
            e.preventDefault();
            document.getElementById('globalSearchInput')?.focus();
            return;
          }
          if (lower === 'f') {
            e.preventDefault();
            toggleFilterPanel();
            return;
          }
          if (lower === 'o') {
            e.preventDefault();
            openCurrentQuestionEvidence();
            return;
          }
          if (lower === 'u') {
            e.preventDefault();
            openOriginalRecropModal(currentActiveQuestionId || (filteredQuestions[0] && filteredQuestions[0].id));
            return;
          }
          if (lower === 'm') {
            const targetId = currentActiveQuestionId || (filteredQuestions[0] && filteredQuestions[0].id);
            if (targetId) {
              e.preventDefault();
              void goOneNote(targetId);
            }
            return;
          }
          if (lower === 'e') {
            const targetId = currentActiveQuestionId || (filteredQuestions[0] && filteredQuestions[0].id);
            if (targetId) {
              e.preventDefault();
              openSolutionEditorForId(targetId, { focusField: 'stem' });
            }
            return;
          }
          if (lower === 's') {
            const targetId = currentActiveQuestionId || (filteredQuestions[0] && filteredQuestions[0].id);
            if (targetId) {
              e.preventDefault();
              toggleFavorite(targetId);
            }
            return;
          }
          if (lower === 'b') {
            const targetId = currentActiveQuestionId || (filteredQuestions[0] && filteredQuestions[0].id);
            if (targetId) {
              e.preventDefault();
              toggleBasketItem(targetId);
            }
            return;
          }
          if (lower === 'g') {
            e.preventDefault();
            focusTagAutocompleteInput();
            return;
          }
          if (e.key === '[' || e.code === 'BracketLeft') {
            e.preventDefault();
            toggleLeftSidebar();
            return;
          }
          if (e.key === ']' || e.code === 'BracketRight') {
            e.preventDefault();
            toggleRightInspector();
            return;
          }
          if (e.key >= '1' && e.key <= '5') {
            const targetId = currentActiveQuestionId || (filteredQuestions[0] && filteredQuestions[0].id);
            if (targetId) {
              e.preventDefault();
              setQuestionDifficultyFromInspector(targetId, Number(e.key));
            }
            return;
          }
        }

        if (handleFolderKeyboardEvent(e)) return;

        // Ctrl+Z / Ctrl+Y / Ctrl+Shift+Z：撤销 / 重做最近一次文件夹整理（拖题进夹、挪夹等）
        if (e.ctrlKey && !e.altKey && !e.metaKey && (e.key === 'z' || e.key === 'Z')) {
          e.preventDefault();
          if (e.shiftKey) redoLastFolderOrganizeAction();
          else undoLastFolderOrganizeAction();
          return;
        }
        if (e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey && (e.key === 'y' || e.key === 'Y')) {
          e.preventDefault();
          redoLastFolderOrganizeAction();
          return;
        }

        // Ctrl+Shift+C: 复制当前聚焦试题为图片 (原题库经典高价值快捷键)
        if (e.ctrlKey && e.shiftKey && (e.key === 'C' || e.key === 'c')) {
          e.preventDefault();
          const qlModal = document.getElementById('quickLookModal');
          const targetId = (qlModal && !qlModal.classList.contains('hidden'))
            ? (filteredQuestions[quickLookQuestionIndex]?.id)
            : (currentActiveQuestionId || (filteredQuestions[0] && filteredQuestions[0].id));
          if (targetId) {
            const btn = document.getElementById(`btn_copy_image_${targetId}`) ||
                        document.getElementById('qlCopyImageBtn') ||
                        document.getElementById('metaCopyImageBtn');
            copyQuestionImage(targetId, btn);
          } else {
            showToast('请先选择或聚焦一道题目', 'info');
          }
          return;
        }

        // Ctrl+Shift+J: 添加至文件夹弹窗
        if (e.ctrlKey && e.shiftKey && !e.altKey && (e.key === 'J' || e.key === 'j')) {
          e.preventDefault();
          const ids = resolveTargetQuestionIds();
          if (ids.length) {
            openFolderPickerForQuestions(ids);
          } else {
            showToast('请先选择或聚焦一道题目', 'info');
          }
          return;
        }

        // Ctrl+Alt+C: 复制当前聚焦试题考点标签（保留 Ctrl+Shift+C 复制试题图片）
        if (e.ctrlKey && e.altKey && !e.shiftKey && (e.key === 'C' || e.key === 'c')) {
          e.preventDefault();
          const targetId = currentActiveQuestionId || (filteredQuestions[0] && filteredQuestions[0].id);
          if (targetId) {
            copyQuestionTags(targetId);
          } else {
            showToast('请先选择或聚焦一道题目', 'info');
          }
          return;
        }

        // Ctrl+Alt+V: 粘贴考点标签到选中或聚焦试题
        if (e.ctrlKey && e.altKey && !e.shiftKey && (e.key === 'V' || e.key === 'v')) {
          e.preventDefault();
          pasteQuestionTags(resolveTargetQuestionIds());
          return;
        }

        // Ctrl+Shift+D: 添加至上次使用的文件夹
        if (e.ctrlKey && e.shiftKey && !e.altKey && !e.metaKey && (e.key === 'D' || e.key === 'd')) {
          e.preventDefault();
          addQuestionsToLastUsedFolder(resolveTargetQuestionIds());
          return;
        }

        // Delete: 将选中或聚焦试题移入回收站（弹窗二次确认）
        if (e.key === 'Delete' && !e.ctrlKey && !e.altKey && !e.metaKey) {
          e.preventDefault();
          const ids = resolveTargetQuestionIds();
          if (ids.length) {
            confirmDeleteQuestions(ids);
          } else {
            showToast('请先选择或聚焦要删除的题目', 'info');
          }
          return;
        }

        // Space: 打开/关闭快速审题 (Quick Look)
        if (e.code === 'Space') {
          e.preventDefault();
          const qlModal = document.getElementById('quickLookModal');
          if (qlModal && !qlModal.classList.contains('hidden')) {
            closeQuickLookModal();
          } else if (currentActiveQuestionId) {
            openQuickLookModal(currentActiveQuestionId);
          } else if (filteredQuestions.length > 0) {
            openQuickLookModal(filteredQuestions[0].id);
          }
          return;
        }

        // 原卷核验弹窗开着的时候，左右箭头用来翻原卷页：答案常常印在下一页。
        const opModal = document.getElementById('originalPaperModal');
        if (opModal && !opModal.classList.contains('hidden')) {
          if (!e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
            e.preventDefault();
            stepOpPage(e.key === 'ArrowRight' ? 1 : -1);
            return;
          }
        }

        // 审题模式下的左右箭头切换
        const qlModal = document.getElementById('quickLookModal');
        if (qlModal && !qlModal.classList.contains('hidden')) {
          if (!e.shiftKey && !e.ctrlKey && !e.altKey && e.key === 'ArrowLeft') {
            e.preventDefault();
            navQuickLook(-1);
            return;
          }
          if (!e.shiftKey && !e.ctrlKey && !e.altKey && e.key === 'ArrowRight') {
            e.preventDefault();
            navQuickLook(1);
            return;
          }
        }

        // 上下箭头切换卡片聚焦
        if (e.key === 'ArrowDown' && !e.ctrlKey && !e.altKey && !e.metaKey) {
          e.preventDefault();
          navigateQuestionFocus(1);
          return;
        }
        if (e.key === 'ArrowUp' && !e.ctrlKey && !e.altKey && !e.metaKey) {
          e.preventDefault();
          navigateQuestionFocus(-1);
          return;
        }

        // F2: 给当前试题写名字 / 重命名
        if (e.key === 'F2') {
          if (currentActiveQuestionId) {
            e.preventDefault();
            focusInspectorNameInput(currentActiveQuestionId);
          }
          return;
        }

        // /: 搜索
        if (e.key === '/') {
          e.preventDefault();
          document.getElementById('globalSearchInput')?.focus();
          return;
        }

        // ?: 快捷键帮助
        if (e.key === '?' || (e.shiftKey && e.key === '/')) {
          e.preventDefault();
          openShortcutsModal();
          return;
        }
      });
    }

    function navigateQuestionFocus(step) {
      if (filteredQuestions.length === 0) return;
      let currIdx = filteredQuestions.findIndex(q => q.id === currentActiveQuestionId);
      if (currIdx === -1) currIdx = 0;
      const targetIdx = Math.max(0, Math.min(filteredQuestions.length - 1, currIdx + step));
      const targetQ = filteredQuestions[targetIdx];
      if (targetQ) {
        let cardEl = document.getElementById(`qcard_${targetQ.id}`);
        if (!cardEl) {
          eagleVirtualList.scrollToOneBasedIndex(targetIdx + 1);
          cardEl = document.getElementById(`qcard_${targetQ.id}`);
        }
        focusQuestion(targetQ.id);
        if (cardEl) {
          cardEl.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        }
      }
    }

    window.eagleVirtualList = eagleVirtualList;
    window.jumpToQuestionOrder = jumpToQuestionOrder;

    window.handleFolderTreeBlankContextMenu = handleFolderTreeBlankContextMenu;
    window.handleQuestionListBlankContextMenu = handleQuestionListBlankContextMenu;
    window.beginInlineTreeRename = beginInlineTreeRename;
    window.toggleFocusMode = toggleFocusMode;
    window.setDatePreset = setDatePreset;
    window.setDateCustomRange = setDateCustomRange;
    window.clearDateFilter = clearDateFilter;
    window.toggleFilterPanel = toggleFilterPanel;
    window.syncFilterPanelUI = syncFilterPanelUI;
    window.toggleQuestionMetaCard = toggleQuestionMetaCard;
    window.syncQuestionMetaCardUI = syncQuestionMetaCardUI;
    Object.defineProperty(window, 'questionsData', { configurable: true, get: () => questionsData });
    Object.defineProperty(window, 'filteredQuestions', { configurable: true, get: () => filteredQuestions });
    Object.defineProperty(window, 'currentActiveQuestionId', {
      configurable: true,
      get: () => currentActiveQuestionId,
      set: (value) => { currentActiveQuestionId = value; }
    });
    Object.defineProperty(window, 'quickLookQuestionId', {
      configurable: true,
      get: () => {
        const modal = document.getElementById('quickLookModal');
        if (!modal || modal.classList.contains('hidden')) return '';
        return (filteredQuestions[quickLookQuestionIndex] && filteredQuestions[quickLookQuestionIndex].id) || '';
      }
    });
    window.showToast = showToast;
    window.refreshQuestionSolution = refreshQuestionSolution;
    window.renderQuestions = typeof renderQuestions === 'function' ? renderQuestions : undefined;
    window.renderQuickLook = typeof renderQuickLookModal === 'function' ? renderQuickLookModal : undefined;
    window.applyUnifiedSaveToEagle = applyUnifiedSaveToEagle;
    window.revealSavedEagleQuestion = revealSavedEagleQuestion;
    window.openOriginalPaperModal = openOriginalPaperModal;
    window.switchOpEvidenceSource = switchOpEvidenceSource;
    window.detachArchivedEvidence = detachArchivedEvidence;
    window.swapBasketVariant = swapBasketVariant;
    window.batchBindVariantGroup = batchBindVariantGroup;
    window.openDedupCenterModal = openDedupCenterModal;
    window.closeDedupCenterModal = closeDedupCenterModal;
    window.switchDedupTab = switchDedupTab;
    window.handleExcludeUsedChange = handleExcludeUsedChange;
    window.openUsageHistoryModal = openUsageHistoryModal;
    window.closeUsageHistoryModal = closeUsageHistoryModal;
    window.loadUsageHistoryList = loadUsageHistoryList;
    window.excludeUsageBatch = excludeUsageBatch;
    window.deleteUsageBatchRecord = deleteUsageBatchRecord;
    window.onScoringToggleChanged = onScoringToggleChanged;
    window.onTypeScoreInputChanged = onTypeScoreInputChanged;
    window.setBasketQuestionScore = setBasketQuestionScore;
    window.removeRecentlyUsedFromBasket = removeRecentlyUsedFromBasket;
    window.refreshUsageSummariesFromServer = refreshUsageSummariesFromServer;
    window.loadNextOnDemandBatch = loadNextOnDemandBatch;
    window.runServerLibrarySearch = runServerLibrarySearch;
    window.loadMoreServerSearchResults = loadMoreServerSearchResults;
    window.selectAllMatchingFromServer = selectAllMatchingFromServer;
    window.openSolutionEditorForId = openSolutionEditorForId;
    window.openSolutionEditorFromQuickLook = openSolutionEditorFromQuickLook;
    window.openEditQuestionModal = openEditQuestionModal;
    window.closeEditQuestionModal = closeEditQuestionModal;
    window.startOneNoteAttempt = startOneNoteAttempt;
    window.openOneNoteAttempt = openOneNoteAttempt;
    window.loadOneNoteTimeline = loadOneNoteTimeline;
    window.jumpFromTimelineToQuestion = jumpFromTimelineToQuestion;
    window.openEaglePreferencesModal = openEaglePreferencesModal;
    window.closeEaglePreferencesModal = closeEaglePreferencesModal;
    window.switchEaglePrefTab = switchEaglePrefTab;
    window.openCommunityPublishModal = openCommunityPublishModal;
    window.publishUserFolderToCommunity = publishUserFolderToCommunity;
    window.publishQuestionToCommunity = publishQuestionToCommunity;
    window.batchPublishToCommunity = batchPublishToCommunity;
    window.closeCommunityPublishModal = closeCommunityPublishModal;
    window.submitCommunityPublish = submitCommunityPublish;
    window.openCommunityUploadCenter = openCommunityUploadCenter;
    window.closeCommunityUploadCenter = closeCommunityUploadCenter;
    window.continueCommunityUploadInBackground = continueCommunityUploadInBackground;
    window.confirmCancelCommunityUploadFromPrompt = confirmCancelCommunityUploadFromPrompt;
    window.dismissCommunityUploadClosePrompt = dismissCommunityUploadClosePrompt;
    window.handleCommPublishFooterCancel = handleCommPublishFooterCancel;
    window.cancelActiveFloatCommunityUpload = cancelActiveFloatCommunityUpload;
    window.cancelCommunityUploadTask = cancelCommunityUploadTask;
    window.deleteCommunityUploadRecord = deleteCommunityUploadRecord;
    window.clearCommunityUploadHistory = clearCommunityUploadHistory;
    window.connectCommunityAccount = connectCommunityAccount;
    window.disconnectCommunityAccount = disconnectCommunityAccount;
    window.syncCommPubPriceState = syncCommPubPriceState;
    window.handleProtocolImportPack = handleProtocolImportPack;
    window.handleProtocolCommunityAuth = handleProtocolCommunityAuth;
    window.handleLocalZipDropImport = handleLocalZipDropImport;
    window.confirmStagedCommunityImport = confirmStagedCommunityImport;
    window.closeCommunityImportModal = closeCommunityImportModal;
    window.openOriginalRecropModal = openOriginalRecropModal;
    window.openRecropFromQuickLook = openRecropFromQuickLook;
    window.toggleOpRecropMode = toggleOpRecropMode;
    window.clearOpRecropSelection = clearOpRecropSelection;
    window.handleOpCropClick = handleOpCropClick;
    window.handleOpCropMove = handleOpCropMove;
    window.submitOpRecropFigure = submitOpRecropFigure;
    window.submitOpRecropSourceImage = submitOpRecropSourceImage;
    window.submitOpRecropOcrPreview = submitOpRecropOcrPreview;
    window.applyOpRecropOcr = applyOpRecropOcr;
    function getFolderNodeFullPathParts(nodeId) {
      const parts = [];
      let cur = nodeId;
      const seen = new Set();
      while (cur && !seen.has(cur)) {
        seen.add(cur);
        const n = folderNodeRegistry.get(cur);
        if (!n) break;
        if (n.type !== 'section') {
          const label = String(n.label || '').trim();
          if (label) parts.unshift(label);
        }
        cur = folderParentRegistry.get(cur);
      }
      return parts;
    }

    function getFolderNodeFullPath(nodeId) {
      return getFolderNodeFullPathParts(nodeId).join(' / ');
    }

    window.getFolderNodeFullPath = getFolderNodeFullPath;
    window.getFolderNodeFullPathParts = getFolderNodeFullPathParts;
    function openSolutionEditorFromMenu() {
      const id = currentActiveQuestionId
        || (filteredQuestions[0] && filteredQuestions[0].id)
        || (questionsData[0] && questionsData[0].id)
        || '';
      if (!id) {
        showToast('当前列表没有题目，先打开一份资料或筛出题目', 'error');
        return;
      }
      if (typeof window.openSolutionEditor !== 'function') {
        showToast('统一编辑工作台脚本还没加载，请刷新页面后再试', 'error');
        return;
      }
      openSolutionEditorForId(id, { focusField: 'stem' });
    }
    window.openSolutionEditorFromMenu = openSolutionEditorFromMenu;
    window.addEventListener('DOMContentLoaded', init);
  
