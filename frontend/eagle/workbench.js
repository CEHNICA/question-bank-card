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
    let lastRenderedFilterSignature = ''; // 上次渲染列表时的筛选快照：筛选没变就保留滚动位置，避免改标签/星级等重画后跳回顶部
    // 后台补拉断在半路时的状态 { loaded, total }，null = 没断过。
    // 断了又不说话的话，用户看到的是「已呈现全部 150 道试题」，
    // 而库里其实有 810 道 —— 他会以为题库就这么大，或者数据丢了。
    let libraryLoadIncomplete = null;
    let libraryBackgroundOffset = 0;  // 补拉已经拉到第几条（重试要从这里接着拉）
    let libraryOnDemandMode = false;
    let libraryOnDemandLoading = false;
    let folderNodeLoading = false;
    let folderNodeLoadingToken = 0;
    let serverSearchActive = false;
    let serverSearchToken = 0;
    let serverSearchTotal = 0;
    let serverSearchNextOffset = null;
    let serverSearchItems = [];
    let serverSearchEngine = '';
    let serverSearchLoading = false;
    let serverSearchError = false;
    let serverSearchDebounceTimer = null;
    let serverSearchAbortController = null;
    let serverSearchRequestSignature = '';

    let currentActiveQuestionId = null;
    const selectedQuestionIds = new Set();
    const basketQuestionIds = new Set();
    const favoritesSet = new Set();
    const expandedAnalysisQuestionIds = new Set();
    // 紧凑速览视图里被就地展开成题卡详情的题目（点展开按钮撑开完整题面+解析，离开/滑出自动收起）。
    const compactExpandedQuestionIds = new Set();
    // 紧凑行鼠标离开后的延时收起计时器，移回行内时取消。
    const compactRowCollapseTimers = {};

    // 题库视图：大卡片（card）或紧凑速览（compact 单行）；偏好存本机，默认大卡片。
    const EAGLE_VIEW_MODE_KEY = 'eagle_view_mode_v1';
    function readSavedViewMode() {
      try {
        return localStorage.getItem(EAGLE_VIEW_MODE_KEY) === 'compact' ? 'compact' : 'card';
      } catch (_) {
        return 'card';
      }
    }
    let currentViewMode = readSavedViewMode();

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
      recentWindow: '',          // smartFilter === 'recent' 时生效：'7d' | '30d' | '60d' | '90d' | 'any' | 'older_30d' | 'older_60d'
      recentOnlyOneNote: false,  // smartFilter === 'recent' 时的叠加开关：仅看在 OneNote 处理过的题目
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
      sortBy: 'number', // original, number, year, published_desc, published_asc, viewed_desc, tagged_desc, tagged_asc, difficulty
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

    // 「原书顺序」+ 常用时间排序常驻在筛选按钮旁；右键菜单里也提供同一套选项。
    const EAGLE_FOLDER_SORT_KEY = 'eagle_folder_sort_v1';
    const SORT_MODE_OPTIONS = [
      { mode: 'original', icon: '📖', label: '原书顺序', shortLabel: '原书', hint: '按教材/原卷的版面先后排（例题、练习可穿插）' },
      { mode: 'published_desc', icon: '🆕', label: '最新添加', shortLabel: '最新', hint: '最近入库的题排前面' },
      { mode: 'published_asc', icon: '🕰️', label: '最早添加', shortLabel: '最早', hint: '最早入库的题排前面' },
      { mode: 'viewed_desc', icon: '👁️', label: '最近查看', shortLabel: '最近看', hint: '最近打开过的题排前面' },
      { mode: 'number', icon: '🔢', label: '题号升序', shortLabel: '题号', hint: '按题号从小到大排', groupStart: true },
      { mode: 'difficulty', icon: '⭐', label: '评分由高到低', shortLabel: '评分', hint: '按人工难度评分从高到低排' },
      { mode: 'year', icon: '📅', label: '最新年份优先', shortLabel: '年份', hint: '按试卷年份从新到旧排' },
      { mode: 'tagged_desc', icon: '🏷️', label: '最近打标优先', shortLabel: '新打标', hint: '最近被贴上标签的题排前面' },
      { mode: 'tagged_asc', icon: '🏷️', label: '最早打标优先', shortLabel: '旧打标', hint: '最早被贴上标签的题排前面' },
    ];

    function sortModeMeta(mode) {
      return SORT_MODE_OPTIONS.find(item => item.mode === mode) || SORT_MODE_OPTIONS[4];
    }

    function isBookSortNode(nodeOrId) {
      if (nodeOrId && typeof nodeOrId === 'object') {
        return nodeOrId.type === 'book' || nodeOrId.type === 'bookchapter' || nodeOrId.type === 'booksection';
      }
      const id = String(nodeOrId || '');
      return id.startsWith('book:') || id.startsWith('bookchap:') || id.startsWith('booksec:');
    }

    function readFolderSortPrefs() {
      try {
        const raw = JSON.parse(localStorage.getItem(EAGLE_FOLDER_SORT_KEY) || '{}');
        return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
      } catch (_error) {
        return {};
      }
    }

    function writeFolderSortPref(scopeKey, mode) {
      if (!SORT_MODE_OPTIONS.some(item => item.mode === mode)) return;
      try {
        const prefs = readFolderSortPrefs();
        prefs[String(scopeKey || 'all')] = mode;
        localStorage.setItem(EAGLE_FOLDER_SORT_KEY, JSON.stringify(prefs));
      } catch (_error) {
        // 隐私模式/存储满时仍允许本次排序，只是刷新后不记忆。
      }
    }

    function resolveSortForNode(nodeOrId) {
      const key = typeof nodeOrId === 'string' ? nodeOrId : String(folderTreeState.activeId || 'all');
      const saved = readFolderSortPrefs()[key];
      if (SORT_MODE_OPTIONS.some(item => item.mode === saved)) return saved;
      const bookNode = typeof nodeOrId === 'string'
        ? isBookSortNode(nodeOrId)
        : isBookSortNode(nodeOrId || { type: '' });
      return bookNode ? 'original' : 'number';
    }

    function applySavedFolderDefaultSort(nodeId) {
      if (!nodeId || !isBookSortNode(nodeId)) return;
      const saved = readFolderSortPrefs()[nodeId];
      if (SORT_MODE_OPTIONS.some(item => item.mode === saved)) return;
      filterState.sortBy = 'original';
    }


    // ================= Eagle：最近浏览 / TAB 专注 / 内联改名 / 时间筛选 =================
    const EAGLE_RECENT_KEY = 'eagle_recent_questions_v1';
    const EAGLE_RECENT_MAX = 2000;
    const EAGLE_RECENT_POST_DEBOUNCE_MS = 5000;
    const _recentViewPostAtById = new Map();
    let _legacyRecentSyncStarted = false;
    const _recentWindowLoadInFlight = new Map();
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

    function setEagleUiScale(value, { toast = false } = {}) {
      const next = clampEagleUiScale(value);
      document.documentElement.style.zoom = String(next);
      if (typeof document.documentElement.style.setProperty === 'function') {
        document.documentElement.style.setProperty('--eagle-ui-scale', String(next));
      }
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
      if (typeof syncQuickLookStemFrame === 'function') {
        const qlEl = document.getElementById('quickLookModal');
        if (qlEl && !qlEl.classList.contains('hidden')) {
          syncQuickLookStemFrame();
          if (typeof requestAnimationFrame === 'function') requestAnimationFrame(syncQuickLookStemFrame);
        }
      }
      if (toast && typeof showToast === 'function') {
        showToast(`界面大小 ${Math.round(next * 100)}%`, 'info');
      }
      return next;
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
    const EAGLE_OPTION_LAYOUT_KEY = 'eagle_option_layout_v1';
    const EAGLE_OPTION_OVERRIDES_KEY = 'eagle_option_overrides_v1';
    const EAGLE_OPTION_LAYOUTS = [
      { key: 'auto', label: '自动', hint: '按选项长度自动决定 1/2/3/4/5 列' },
      { key: 'single_row', label: '单行', hint: '尽量一行排完（4 题 1×4、5 题 1×5）' },
      { key: 'two', label: '两列', hint: '每行 2 个选项' },
      { key: 'four', label: '四列', hint: '每行 4 个选项' },
      { key: 'vertical', label: '单列', hint: '每行 1 个选项竖排' },
    ];
    const EAGLE_FIGURE_DISPLAY_UNDO_LIMIT = 30;
    const eagleFigureDisplayUndoStack = [];
    const EAGLE_FIGURE_SERVER_LAYOUT_MAP = {
      auto: 'auto',
      block: 'block',
      float: 'right',
      'float-left': 'left',
    };
    const EAGLE_FIGURE_COLUMN_MM = 178;
    const FIGURE_LAYOUTS = [
      { key: 'auto', label: '自动', hint: '配了锚点就随文，没配就排末尾' },
      { key: 'inline', label: '嵌入', hint: '图跟在文字流里，同行' },
      { key: 'float', label: '右上环绕', hint: '图右浮，文字绕着走' },
      { key: 'float-left', label: '左上环绕', hint: '图左浮，文字绕着走' },
      { key: 'block', label: '上下', hint: '图独占一行，文字在上下' },
      { key: 'behind', label: '衬底', hint: '图铺在文字当背景' },
    ];
    const FIGURE_MULTIS = [
      { key: 'grid', label: '横排', hint: '两列并排' },
      { key: 'stack', label: '竖排', hint: '一列往下' },
    ];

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
    function readEagleOptionLayoutDefault() {
      try {
        const raw = localStorage.getItem(EAGLE_OPTION_LAYOUT_KEY);
        if (EAGLE_OPTION_LAYOUTS.some(item => item.key === raw)) return raw;
      } catch (_) {}
      return 'auto';
    }
    function setEagleOptionLayoutDefault(mode) {
      const next = EAGLE_OPTION_LAYOUTS.some(item => item.key === mode) ? mode : 'auto';
      try { localStorage.setItem(EAGLE_OPTION_LAYOUT_KEY, next); } catch (_) {}
      if (typeof document !== 'undefined' && typeof document.querySelectorAll === 'function') {
        document.querySelectorAll('#eagleOptionLayoutRow [data-option-layout]').forEach(btn => {
          btn.setAttribute('aria-pressed', btn.getAttribute('data-option-layout') === next ? 'true' : 'false');
        });
      }
      refreshEagleFigureLayouts();
    }
    function readEagleOptionLayoutFor(qid) {
      const id = String(qid || '');
      if (id) {
        const store = readJsonStore(EAGLE_OPTION_OVERRIDES_KEY);
        const own = store[id];
        if (own && EAGLE_OPTION_LAYOUTS.some(item => item.key === own)) return own;
      }
      return readEagleOptionLayoutDefault();
    }
    function setEagleOptionLayoutFor(qid, mode) {
      const id = String(qid || '');
      if (!id) return;
      const store = readJsonStore(EAGLE_OPTION_OVERRIDES_KEY);
      if (!mode || mode === 'inherit') delete store[id];
      else if (EAGLE_OPTION_LAYOUTS.some(item => item.key === mode)) store[id] = mode;
      writeJsonStore(EAGLE_OPTION_OVERRIDES_KEY, store);
      const q = questionsData.find(item => String(item.id) === id);
      if (q) rebuildQuestionCardContent(q);
      refreshEagleFigureLayouts();
    }
    window.setEagleOptionLayoutDefault = setEagleOptionLayoutDefault;
    window.setEagleOptionLayoutFor = setEagleOptionLayoutFor;
    window.setViewMode = setViewMode;
    function figureLayoutOf(fig, docId, number) {
      const store = readJsonStore(EAGLE_FIGURE_LAYOUT_KEY);
      const key = figureLayoutKey(fig, docId, number);
      const own = store[key];
      if (own && FIGURE_LAYOUTS.some(item => item.key === own)) return own;
      // 统一编辑台保存的排法（right/left/block）在 Eagle 里也照办；localStorage
      // 里老师手动调过的排法优先。
      if (fig && (fig.layout === 'right' || fig.layout === 'left')) return fig.layout === 'left' ? 'float-left' : 'float';
      if (fig && fig.layout === 'block') return 'block';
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
    function formatEagleFigureWidthReadout(mm) {
      if (mm == null || !Number.isFinite(Number(mm))) return '自动（默认）';
      const clean = Math.round(Number(mm) * 10) / 10;
      const pct = Math.max(1, Math.min(100, Math.round((clean / EAGLE_FIGURE_COLUMN_MM) * 100)));
      return `${clean}mm · ${pct}%`;
    }

    function previewEagleFigureWidth(pubId, figIndex, widthMm) {
      const pid = String(pubId || '');
      const idx = Number(figIndex);
      if (!pid || !Number.isInteger(idx) || idx < 0) return;
      const clean = (widthMm == null || widthMm === '')
        ? null
        : Math.max(5, Math.min(EAGLE_FIGURE_COLUMN_MM, Math.round(Number(widthMm) * 10) / 10));
      const readout = document.getElementById('eagleFigWidthReadout');
      if (readout) readout.textContent = formatEagleFigureWidthReadout(clean);
      if (typeof document !== 'undefined' && typeof document.querySelectorAll === 'function') {
        const selector = `.eagle-q-figure[data-pub-id="${CSS.escape(pid)}"][data-fig-index="${idx}"]`;
        document.querySelectorAll(selector).forEach(box => {
          const img = box.querySelector('img');
          if (!img) return;
          if (clean !== null) {
            img.style.width = `${clean}mm`;
            img.style.maxWidth = '100%';
            img.style.maxHeight = 'none';
            img.style.height = 'auto';
          } else {
            img.style.width = '';
            img.style.maxHeight = '';
          }
          const chip = box.querySelector('.eagle-fig-resize-chip');
          if (chip) chip.textContent = clean !== null ? `⤢ ${clean}mm` : '⤢ 调大小';
        });
      }
    }

    async function commitEagleFigureDisplayChange(pubId, figIndex, patch, opts = null) {
      const pid = String(pubId || '');
      const idx = Number(figIndex);
      if (!pid || !Number.isInteger(idx) || idx < 0 || !patch || typeof patch !== 'object') return false;
      const q = questionsData.find(item => String(item.id) === pid || String(item.publicationId || '') === pid);
      const fig = q && Array.isArray(q.rawFigures) ? q.rawFigures[idx] : null;
      if (!q || !fig) return false;

      const prev = {
        width_mm: fig.width_mm != null ? Number(fig.width_mm) : null,
        layout: fig.layout || 'auto',
      };
      const payloadPatch = { index: idx };
      if ('width_mm' in patch) {
        const rawW = patch.width_mm;
        const cleanW = (rawW == null || rawW === '')
          ? null
          : Math.max(5, Math.min(EAGLE_FIGURE_COLUMN_MM, Math.round(Number(rawW) * 10) / 10));
        payloadPatch.width_mm = cleanW;
        if (cleanW === null) delete fig.width_mm;
        else fig.width_mm = cleanW;
      }
      if ('layout' in patch && typeof patch.layout === 'string') {
        payloadPatch.layout = patch.layout;
        if (patch.layout === 'auto') delete fig.layout;
        else fig.layout = patch.layout;
      }

      const skipUndo = Boolean(opts && opts.skipUndo);
      if (!skipUndo) {
        eagleFigureDisplayUndoStack.push({
          pubId: pid,
          figIndex: idx,
          before: prev,
          at: Date.now(),
        });
        while (eagleFigureDisplayUndoStack.length > EAGLE_FIGURE_DISPLAY_UNDO_LIMIT) {
          eagleFigureDisplayUndoStack.shift();
        }
      }

      rebuildQuestionCardContent(q);
      refreshEagleFigureLayouts();

      if (typeof fetch !== 'function') return true;
      try {
        const res = await fetch(`${API_BASE}/api/library/${encodeURIComponent(pid)}/figure-display`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-QB-Request': '1',
            'Referer': window.location.href,
          },
          body: JSON.stringify({ figures: [payloadPatch] }),
        });
        if (!res.ok) {
          const errBody = await res.json().catch(() => ({}));
          throw new Error(errBody.error || `HTTP ${res.status}`);
        }
        const data = await res.json().catch(() => null);
        if (data && Array.isArray(data.figures) && data.figures[idx]) {
          q.rawFigures[idx] = Object.assign({}, q.rawFigures[idx], data.figures[idx]);
          q.figures = q.rawFigures;
          rebuildQuestionCardContent(q);
          refreshEagleFigureLayouts();
        }
        if (!skipUndo && typeof showToast === 'function') {
          const label = 'width_mm' in payloadPatch
            ? (payloadPatch.width_mm != null ? `配图宽度已设为 ${formatEagleFigureWidthReadout(payloadPatch.width_mm)}` : '配图宽度已恢复默认')
            : '配图排布已保存';
          showToast(`${label}（Ctrl+Z 撤销）`, 'success');
        }
        return true;
      } catch (err) {
        if (prev.width_mm == null) delete fig.width_mm;
        else fig.width_mm = prev.width_mm;
        if (!prev.layout || prev.layout === 'auto') delete fig.layout;
        else fig.layout = prev.layout;
        if (!skipUndo) eagleFigureDisplayUndoStack.pop();
        rebuildQuestionCardContent(q);
        refreshEagleFigureLayouts();
        if (typeof showToast === 'function') {
          showToast('保存配图样式失败：' + (err?.message || err), 'error');
        }
        return false;
      }
    }

    async function undoLastEagleFigureDisplayChange() {
      if (!eagleFigureDisplayUndoStack.length) return false;
      const entry = eagleFigureDisplayUndoStack.pop();
      if (!entry) return false;
      const ok = await commitEagleFigureDisplayChange(
        entry.pubId,
        entry.figIndex,
        { width_mm: entry.before.width_mm, layout: entry.before.layout || 'auto' },
        { skipUndo: true }
      );
      if (ok && typeof showToast === 'function') {
        showToast('已撤销上一次配图样式调整', 'info');
      }
      return ok;
    }

    function setFigureLayoutForWithSync(key, layout, pubId, figIndex) {
      setFigureLayoutFor(key, layout);
      const serverLayout = EAGLE_FIGURE_SERVER_LAYOUT_MAP[layout];
      const idx = Number(figIndex);
      if (pubId && Number.isInteger(idx) && idx >= 0 && serverLayout) {
        void commitEagleFigureDisplayChange(pubId, idx, { layout: serverLayout });
      }
    }
    window.previewEagleFigureWidth = previewEagleFigureWidth;
    window.commitEagleFigureDisplayChange = commitEagleFigureDisplayChange;
    window.setFigureLayoutForWithSync = setFigureLayoutForWithSync;

    /* 排布改了要重画题卡；重画后把滚动位置放回去，别把用户甩回列表顶部 */
    /* 单图右键 / 悬浮调大小 / 双击：改这张图的宽度与环绕方式 */
    function openFigureLayoutMenu(e, key, docId, number) {
      if (e) { e.preventDefault(); e.stopPropagation(); }
      const menuEl = document.getElementById('eagleContextMenu');
      if (!menuEl) return;
      const pickHost = (node) => (node && typeof node.closest === 'function'
        ? node.closest('.eagle-q-figure-layoutable[data-fig-layout-key], .eagle-q-figure-layoutable[data-pub-id], [data-pub-id]')
        : null);
      const host = e && (pickHost(e.currentTarget) || pickHost(e.target));
      const pubId = host?.dataset?.pubId || '';
      const figIndex = host?.dataset?.figIndex !== undefined && host.dataset.figIndex !== ''
        ? Number(host.dataset.figIndex) : -1;
      // 题面 HTML 会过净化器（所有 on* 属性被删），入口统一走事件委托；
      // 布局 key / 文档 / 题号从 data-* 取，兼容直接传参调用。
      const layoutKey = key || host?.dataset?.figLayoutKey || '';
      if (!layoutKey) return;
      const layoutDocId = (docId != null && docId !== '') ? String(docId) : (host?.dataset?.figDocId || '');
      const layoutNumber = (number != null && number !== '') ? String(number) : (host?.dataset?.figNumber || '');
      const q = pubId ? questionsData.find(item => String(item.id) === pubId || String(item.publicationId || '') === pubId) : null;
      const fig = (q && Array.isArray(q.rawFigures) && figIndex >= 0) ? q.rawFigures[figIndex] : null;
      const curW = (fig && fig.width_mm != null && Number.isFinite(Number(fig.width_mm)))
        ? Math.round(Number(fig.width_mm) * 10) / 10 : null;
      const sliderVal = curW != null ? Math.round(curW) : 80;
      const safePub = escapeInlineJsArg(pubId);
      const safeKey = escapeInlineJsArg(layoutKey);
      const safeDoc = escapeInlineJsArg(layoutDocId);
      const safeNum = escapeInlineJsArg(layoutNumber);

      const store = readJsonStore(EAGLE_FIGURE_LAYOUT_KEY);
      const current = store[layoutKey] || (fig ? figureLayoutOf(fig, layoutDocId, layoutNumber) : readFigureLayoutDefault());
      const items = FIGURE_LAYOUTS.map(item => `
        <div data-ctx-item="1" onclick="setFigureLayoutForWithSync('${safeKey}', '${item.key}', '${safePub}', ${figIndex}); hideEagleContextMenu();"
             class="flex items-center gap-2 px-2.5 py-1.5 rounded text-slate-700 hover:bg-emerald-50 hover:text-emerald-800 cursor-pointer transition-colors"
             title="${escapeHtml(item.hint)}">
          <span class="text-sm shrink-0">${item.key === current ? '●' : '○'}</span><span class="truncate">${item.label}</span>
        </div>`).join('');
      const multiItems = FIGURE_MULTIS.map(item => `
        <div data-ctx-item="1" onclick="setFigureMultiFor('${safeDoc}', '${safeNum}', '${item.key}'); hideEagleContextMenu();"
             class="flex items-center gap-2 px-2.5 py-1.5 rounded text-slate-700 hover:bg-emerald-50 hover:text-emerald-800 cursor-pointer transition-colors"
             title="${escapeHtml(item.hint)}">
          <span class="text-sm shrink-0">${item.key === 'grid' ? '▦' : '▤'}</span><span class="truncate">多图${item.label}</span>
        </div>`).join('');
      const widthPanel = (pubId && figIndex >= 0) ? `
        <div class="px-3 py-2 border-b border-slate-100 bg-white space-y-1.5" onclick="event.stopPropagation()">
          <div class="flex items-center justify-between text-[11px]">
            <span class="font-semibold text-slate-700">图片宽度</span>
            <span id="eagleFigWidthReadout" class="font-mono text-[11px] text-emerald-700 font-semibold">${escapeHtml(formatEagleFigureWidthReadout(curW))}</span>
          </div>
          <input type="range" min="15" max="178" step="1" value="${sliderVal}" aria-label="配图宽度（毫米）"
                 class="w-full accent-emerald-600 cursor-pointer"
                 oninput="previewEagleFigureWidth('${safePub}', ${figIndex}, Number(this.value))"
                 onchange="commitEagleFigureDisplayChange('${safePub}', ${figIndex}, { width_mm: Number(this.value) })" />
          <div class="flex items-center gap-1 pt-0.5">
            <button type="button" onclick="commitEagleFigureDisplayChange('${safePub}', ${figIndex}, { width_mm: 53 }); hideEagleContextMenu();" class="flex-1 px-1.5 py-1 rounded border border-slate-200 hover:border-emerald-400 hover:bg-emerald-50 text-[10px] text-slate-700 font-medium cursor-pointer">小 30%</button>
            <button type="button" onclick="commitEagleFigureDisplayChange('${safePub}', ${figIndex}, { width_mm: 89 }); hideEagleContextMenu();" class="flex-1 px-1.5 py-1 rounded border border-slate-200 hover:border-emerald-400 hover:bg-emerald-50 text-[10px] text-slate-700 font-medium cursor-pointer">中 50%</button>
            <button type="button" onclick="commitEagleFigureDisplayChange('${safePub}', ${figIndex}, { width_mm: 178 }); hideEagleContextMenu();" class="flex-1 px-1.5 py-1 rounded border border-slate-200 hover:border-emerald-400 hover:bg-emerald-50 text-[10px] text-slate-700 font-medium cursor-pointer">大 100%</button>
            <button type="button" onclick="commitEagleFigureDisplayChange('${safePub}', ${figIndex}, { width_mm: null }); hideEagleContextMenu();" class="px-1.5 py-1 rounded border border-slate-200 hover:bg-slate-100 text-[10px] text-slate-500 cursor-pointer" title="恢复自动宽度">默认</button>
          </div>
        </div>` : '';
      menuEl.innerHTML = `
        <div class="px-3 py-1.5 text-[11px] font-bold text-slate-700 border-b border-slate-100 bg-slate-50/80 rounded-t-lg">图片排布与尺寸</div>
        ${widthPanel}
        <div class="p-1 space-y-0.5">${items}</div>
        <div class="px-3 pt-2 pb-1 text-[10px] font-bold text-slate-400 border-t border-slate-100">多张图怎么排</div>
        <div class="p-1 space-y-0.5">${multiItems}</div>`;
      positionEagleContextMenu(menuEl, e, 256, widthPanel ? 420 : 320);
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
      const optLayout = readEagleOptionLayoutDefault();
      document.querySelectorAll('#eagleOptionLayoutRow [data-option-layout]').forEach(btn => {
        btn.setAttribute('aria-pressed', btn.getAttribute('data-option-layout') === optLayout ? 'true' : 'false');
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
        const cutoff = Date.now() - (EAGLE_RECENT_RETENTION_DAYS * 86400000);
        const kept = (Array.isArray(list) ? list : [])
          .filter(x => x && x.id && (!x.at || Number(x.at) >= cutoff))
          .slice(0, EAGLE_RECENT_MAX);
        localStorage.setItem(EAGLE_RECENT_KEY, JSON.stringify(kept));
      } catch (_) {}
    }

    let _recentDwellTimer = 0;
    let _recentDwellQid = '';
    let _qlRecentDwellTimer = 0;
    let _qlRecentDwellQid = '';

    function cancelRecentQuestionDwell(onlyQid = null) {
      if (onlyQid != null && _recentDwellQid !== String(onlyQid)) return;
      if (_recentDwellTimer) {
        clearTimeout(_recentDwellTimer);
        _recentDwellTimer = 0;
      }
      _recentDwellQid = '';
    }

    function cancelQuickLookRecentDwell(onlyQid = null) {
      if (onlyQid != null && _qlRecentDwellQid !== String(onlyQid)) return;
      if (_qlRecentDwellTimer) {
        clearTimeout(_qlRecentDwellTimer);
        _qlRecentDwellTimer = 0;
      }
      _qlRecentDwellQid = '';
    }

    function scheduleRecentQuestionDwell(qid, delayMs = EAGLE_RECENT_DWELL_MS) {
      const id = String(qid || '');
      cancelRecentQuestionDwell();
      if (!id) return;
      if (typeof document !== 'undefined' && document.hidden) return;
      _recentDwellQid = id;
      const waitMs = Math.max(0, Number(delayMs) || EAGLE_RECENT_DWELL_MS);
      _recentDwellTimer = setTimeout(() => {
        _recentDwellTimer = 0;
        const armedId = _recentDwellQid;
        _recentDwellQid = '';
        if (!armedId || armedId !== id) return;
        if (typeof document !== 'undefined' && document.hidden) return;
        if (String(currentActiveQuestionId || '') !== id) return;
        if (filterState.folderType === 'trash') return;
        if (!questionsData.some(item => item && String(item.id) === id)) return;
        recordRecentQuestion(id);
      }, waitMs);
    }

    function scheduleQuickLookRecentDwell(qid, delayMs = EAGLE_RECENT_QUICKLOOK_DWELL_MS) {
      const id = String(qid || '');
      cancelRecentQuestionDwell();
      cancelQuickLookRecentDwell();
      if (!id) return;
      if (typeof document !== 'undefined' && document.hidden) return;
      _qlRecentDwellQid = id;
      const waitMs = Math.max(0, Number(delayMs) || EAGLE_RECENT_QUICKLOOK_DWELL_MS);
      _qlRecentDwellTimer = setTimeout(() => {
        _qlRecentDwellTimer = 0;
        const armedId = _qlRecentDwellQid;
        _qlRecentDwellQid = '';
        if (!armedId || armedId !== id) return;
        if (typeof document !== 'undefined' && document.hidden) return;
        const modal = document.getElementById('quickLookModal');
        if (!modal || modal.classList.contains('hidden')) return;
        const curr = filteredQuestions[quickLookQuestionIndex];
        if (!curr || String(curr.id) !== id) return;
        recordRecentQuestion(id);
      }, waitMs);
    }

    function markQuestionIntentionallyViewed(qid) {
      const id = String(qid || '');
      if (!id) return;
      cancelRecentQuestionDwell(id);
      cancelQuickLookRecentDwell(id);
      recordRecentQuestion(id);
    }

    if (typeof document !== 'undefined' && document.documentElement && document.documentElement.dataset.eagleRecentVisibilityBound !== '1') {
      document.documentElement.dataset.eagleRecentVisibilityBound = '1';
      document.addEventListener('visibilitychange', () => {
        if (document.hidden) {
          cancelRecentQuestionDwell();
          cancelQuickLookRecentDwell();
        }
      });
    }

    function unpersistRecentQuestionView(qid) {
      const id = String(qid || '').trim();
      if (!id) return;
      _recentViewPostAtById.delete(id);
      if (!_isUuidString(id) || typeof fetch !== 'function') return;
      fetch(`${API_BASE}/api/library/${encodeURIComponent(id)}/view`, {
        method: 'DELETE',
        headers: {
          'X-QB-Request': '1',
          'Referer': window.location.href
        }
      }).catch(() => { /* 离线或测试环境忽略 */ });
    }

    function removeQuestionFromRecentViews(qid) {
      const id = String(qid || '');
      if (!id) return;
      cancelRecentQuestionDwell(id);
      cancelQuickLookRecentDwell(id);
      if (typeof removeRecentQuestionLocal === 'function') removeRecentQuestionLocal(id);
      unpersistRecentQuestionView(id);
      if (typeof renderFolderTree === 'function') renderFolderTree();
      if (filterState.smartFilter === 'recent') {
        applyFilters();
      }
      if (typeof showToast === 'function') showToast('已从最近浏览移除', 'info');
    }

    function openSharedOneNoteForQuestion(qid) {
      if (qid) markQuestionIntentionallyViewed(qid);
      if (typeof SharedOneNote !== 'undefined' && typeof SharedOneNote.open === 'function') {
        SharedOneNote.open(qid, API_BASE);
      }
    }

    function _isUuidString(val) {
      return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(val || '').trim());
    }

    function updateRecentViewBadges() {
      const isRecentActive = Boolean(filterState && filterState.smartFilter === 'recent');
      const winKey = isRecentActive
        ? resolveRecentWindowKey(filterState.recentWindow)
        : readPreferredRecentWindow();
      const onlyOneNote = isRecentActive && Boolean(filterState.recentOnlyOneNote);
      const count = countRecentViewedQuestions(winKey, { onlyOneNote });
      const menuEl = document.getElementById('menuBadgeRecent');
      if (menuEl) menuEl.innerText = String(count);
      const treeRow = document.getElementById('ftree-smart:recent');
      if (treeRow && treeRow.lastElementChild) {
        treeRow.lastElementChild.textContent = String(count);
      }
    }

    function applySyncedViewsPayload(data) {
      const syncedMap = (data && data.items && typeof data.items === 'object') ? data.items : {};
      const byId = new Map(questionsData.map(q => [String(q.id), q]));
      Object.keys(syncedMap).forEach(id => {
        const info = syncedMap[id];
        const target = byId.get(id);
        if (!target || !info || !info.last_viewed_at) return;
        const ms = Date.parse(String(info.last_viewed_at));
        if (Number.isFinite(ms) && ms >= (target.lastViewedMs || 0)) {
          target.lastViewedAt = info.last_viewed_at;
          target.lastViewedMs = ms;
        }
        if (typeof info.view_count === 'number' && info.view_count > (target.viewCount || 0)) {
          target.viewCount = info.view_count;
        }
      });
      updateRecentViewBadges();
    }

    function persistRecentQuestionViewsBatch(qids, nowMs) {
      if (typeof fetch !== 'function') return;
      const ts = Number(nowMs) || Date.now();
      const payloadItems = [];
      for (let i = 0; i < (qids || []).length; i++) {
        const id = String(qids[i] || '').trim();
        if (!_isUuidString(id)) continue;
        const lastPosted = _recentViewPostAtById.get(id) || 0;
        if (ts - lastPosted < EAGLE_RECENT_POST_DEBOUNCE_MS) continue;
        _recentViewPostAtById.set(id, ts);
        payloadItems.push({ id, at: ts });
      }
      if (!payloadItems.length) return;
      fetch(`${API_BASE}/api/library/views/sync`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-QB-Request': '1',
          'Referer': window.location.href
        },
        body: JSON.stringify({ items: payloadItems })
      })
        .then(res => (res.ok ? res.json() : null))
        .then(data => {
          if (data) applySyncedViewsPayload(data);
        })
        .catch(() => { /* 离线或测试环境忽略 */ });
    }

    function persistRecentQuestionView(qid, nowMs) {
      const id = String(qid || '').trim();
      if (!_isUuidString(id) || typeof fetch !== 'function') return;
      const ts = Number(nowMs) || Date.now();
      const lastPosted = _recentViewPostAtById.get(id) || 0;
      if (ts - lastPosted < EAGLE_RECENT_POST_DEBOUNCE_MS) return;
      _recentViewPostAtById.set(id, ts);
      fetch(`${API_BASE}/api/library/${encodeURIComponent(id)}/view`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-QB-Request': '1',
          'Referer': window.location.href
        },
        body: '{}'
      })
        .then(res => (res.ok ? res.json() : null))
        .then(data => {
          if (!data || !data.last_viewed_at) return;
          const serverMs = Date.parse(String(data.last_viewed_at));
          const target = questionsData.find(item => item && String(item.id) === id);
          if (target && Number.isFinite(serverMs)) {
            if (serverMs >= (target.lastViewedMs || 0)) {
              target.lastViewedAt = data.last_viewed_at;
              target.lastViewedMs = serverMs;
            }
            if (typeof data.view_count === 'number') target.viewCount = data.view_count;
          }
          updateRecentViewBadges();
        })
        .catch(() => { /* 离线或测试环境忽略 */ });
    }

    async function syncLegacyRecentViewsToServer() {
      if (_legacyRecentSyncStarted || typeof fetch !== 'function') return;
      _legacyRecentSyncStarted = true;
      const localList = readRecentQuestions();
      if (!localList.length) return;
      const byId = new Map(questionsData.map(q => [String(q.id), q]));
      const payloadItems = [];
      for (let i = 0; i < localList.length; i++) {
        const entry = localList[i];
        const id = String((entry && entry.id) || '').trim();
        const at = Number(entry && entry.at) || 0;
        if (!_isUuidString(id) || at <= 0) continue;
        const existing = byId.get(id);
        if (!existing || at > (existing.lastViewedMs || 0) + 1000) {
          payloadItems.push({ id, at });
        }
      }
      if (!payloadItems.length) return;
      try {
        const res = await fetch(`${API_BASE}/api/library/views/sync`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-QB-Request': '1',
            'Referer': window.location.href
          },
          body: JSON.stringify({ items: payloadItems })
        });
        if (!res.ok) return;
        const data = await res.json();
        applySyncedViewsPayload(data);
        if (filterState.smartFilter === 'recent') applyFilters();
      } catch (_) { /* 忽略同步失败 */ }
    }

    async function ensureRecentViewedLoaded(rawWindow, opts) {
      if (typeof fetch !== 'function') return;
      if (!libraryOnDemandMode && !libraryBackgroundPending && questionsData.length >= libraryTotalCount) return;
      const winKey = resolveRecentWindowKey(rawWindow);
      const onlyOneNote = Boolean(opts && opts.onlyOneNote);
      const cacheKey = onlyOneNote ? `${winKey}:onenote` : winKey;
      if (_recentWindowLoadInFlight.has(cacheKey)) return _recentWindowLoadInFlight.get(cacheKey);
      const spec = parseRecentWindowSpec(winKey);
      const sortParam = onlyOneNote
        ? (spec.mode === 'older' ? 'onenote_asc' : 'onenote_desc')
        : (spec.mode === 'older' ? 'viewed_asc' : 'viewed_desc');
      const sourceParam = onlyOneNote ? '&viewed_source=onenote' : '';
      const job = (async () => {
        try {
          let offset = 0;
          const pageSize = 500;
          let addedAny = false;
          while (offset < 2000) {
            const url = `${API_BASE}/api/library?viewed=${encodeURIComponent(winKey)}${sourceParam}&sort=${sortParam}&bulk=1&limit=${pageSize}&offset=${offset}&slim=1`;
            const res = await fetch(url, { headers: { 'X-QB-Request': '1', 'Referer': window.location.href } });
            if (!res.ok) break;
            const data = await res.json();
            const rawItems = Array.isArray(data.items) ? data.items : [];
            if (!rawItems.length) break;
            const converted = rawItems.map((item, idx) => convertLibraryListItem(item, offset + idx));
            rawItems.forEach(it => {
              if (it.draft_id) loadedSourceQuestionIds.add(String(it.draft_id));
            });
            const inserted = upsertLibraryItemsById(converted);
            if (inserted.length) {
              addedAny = true;
              void backfillAiAnswersFromJobs(inserted);
            }
            if (!data.has_more || data.next_offset == null) break;
            offset = Number(data.next_offset);
          }
          updateRecentViewBadges();
          if (addedAny && filterState.smartFilter === 'recent') {
            applyFilters();
          }
        } catch (err) {
          console.warn('Load recent viewed batch failed:', err);
        } finally {
          _recentWindowLoadInFlight.delete(cacheKey);
        }
      })();
      _recentWindowLoadInFlight.set(cacheKey, job);
      return job;
    }

    // 窄屏下左栏抽屉和右侧属性浮层都是 position:fixed 的浮层，一起开会互相盖死：
    //   左栏抽屉占 0..256px，右栏浮层占 102..390px，重叠 154px；
    //   抽屉的「收起」按钮(223..247px)被右栏整个盖住，
    //   而中栏的「◫ 侧栏」按钮又被抽屉盖住 —— 用户点不到任何出口，只能刷新。
    // 所以窄屏下两个浮层互斥：开一个就关另一个。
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


    let currentPaperSort = 'time_desc';
    try {
      currentPaperSort = localStorage.getItem('paper_sort_mode') || 'time_desc';
    } catch (_) {}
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
    // 本机「还没传到后台」的文件夹改动：防抖等待中，或 POST 还在路上。
    // 这段时间里后台的文件夹状态一定比本机旧，绝不能拿它覆盖本机（新建的文件夹会凭空消失）。
    let _foldersSyncInFlight = false;
    let _foldersLocalEditSeq = 0;

    function foldersHaveUnsyncedLocalEdits() {
      return _foldersSyncTimer !== null || _foldersSyncInFlight;
    }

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
      _foldersLocalEditSeq += 1;
      clearTimeout(_foldersSyncTimer);
      _foldersSyncTimer = setTimeout(() => {
        _foldersSyncTimer = null;
        void syncFoldersToServer();
      }, 180);
    }

    async function syncFoldersToServer() {
      if (_suppressFoldersSync || typeof fetch !== 'function') return;
      _foldersSyncInFlight = true;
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
      } catch (e) {
      } finally {
        _foldersSyncInFlight = false;
      }
    }

    async function loadFoldersFromServer({ rerender = true } = {}) {
      if (typeof fetch !== 'function') return false;
      // 本机刚改过、还没传上去：后台那份是旧的，这时候拉回来覆盖会把刚建的文件夹冲掉。
      if (foldersHaveUnsyncedLocalEdits()) return false;
      const editSeqBefore = _foldersLocalEditSeq;
      try {
        const res = await fetch(`${API_BASE}/api/library/folders?tree=0`, {
          headers: { 'X-QB-Request': '1', 'Referer': window.location.href },
          cache: 'no-store'
        });
        if (!res.ok) return false;
        const data = await res.json().catch(() => null);
        if (!data) return false;
        // 请求在路上时本机又改了文件夹：这份响应已经过时，丢掉，以本机为准。
        if (editSeqBefore !== _foldersLocalEditSeq || foldersHaveUnsyncedLocalEdits()) return false;
        const serverRev = Number(data.revision) || 0;
        if (serverRev > 0) {
          const changed = serverRev !== libraryFoldersRevision;
          applyServerFoldersState(data);
          if (changed && rerender) {
            renderFolderTree();
            sortAndRenderPapers(currentPaperSort);
            renderRightInspector();
            applyFilters({ preserveQuestionPosition: true });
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

    let isPaperSectionCollapsed = false;
    try {
      isPaperSectionCollapsed = localStorage.getItem('paper_section_collapsed') === 'true';
    } catch (_) {}
    let activeContextMenuPaperId = null;
    let activeContextMenuSortTargetId = null;
    let activeContextMenuTriggerEl = null;

    function setActiveContextMenuTrigger(btn) {
      if (activeContextMenuTriggerEl && activeContextMenuTriggerEl !== btn) {
        if (activeContextMenuTriggerEl.classList) activeContextMenuTriggerEl.classList.remove('is-menu-open');
        if (typeof activeContextMenuTriggerEl.setAttribute === 'function') {
          activeContextMenuTriggerEl.setAttribute('aria-expanded', 'false');
        }
      }
      if (btn) {
        if (btn.classList) btn.classList.add('is-menu-open');
        if (typeof btn.setAttribute === 'function') {
          btn.setAttribute('aria-expanded', 'true');
        }
        activeContextMenuTriggerEl = btn;
      } else {
        activeContextMenuTriggerEl = null;
      }
    }

    // 审题状态（quickLookQuestionIndex 在 workbench-quicklook.js，recentEagleSave* 在 workbench-ai.js）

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
        "\\parallel": "\\mkern5mu/\\mkern-6mu/\\mkern5mu",
        "\\nparallel": "\\mkern5mu/\\mkern-6mu/\\mkern-11mu\\backslash\\mkern5mu",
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

    const MATH_UNICODE_RE = /[∥⊥∠≤≥≠≈≡≌∽△∵∴]/g;

    function isEscapedAt(text, idx) {
      let slashes = 0;
      for (let pos = idx - 1; pos >= 0 && text[pos] === '\\'; pos -= 1) slashes += 1;
      return (slashes % 2) === 1;
    }

    function replaceMathUnicodeInsideMath(expr) {
      return expr.replace(MATH_UNICODE_RE, (ch, offset) => {
        const cmd = MATH_UNICODE_TO_LATEX[ch];
        const next = expr[offset + ch.length] || '';
        return /^[A-Za-z]$/.test(next) ? `${cmd} ` : cmd;
      });
    }

    /**
     * 把裸 Unicode 数学符号按所处环境归一化，再交给 KaTeX auto-render 渲染：
     * - 数学环境外（普通正文）：包成 $\parallel$，避免正文字体把 ∥ 显示成两条竖杠；
     * - 数学环境内（$...$ / $$...$$ / \(...\) / \[...\]）：直接换成 \perp 等命令，
     *   不再二次包 $，彻底避免嵌套 $ 造成公式炸成红色源码（#153）。
     */
    function normalizeMathUnicodeText(value) {
      if (!value || !/[∥⊥∠≤≥≠≈≡≌∽△∵∴]/.test(value)) return value;
      const out = [];
      let plainStart = 0;
      let i = 0;
      const n = value.length;
      const flushPlain = (end) => {
        if (end <= plainStart) return;
        out.push(value.slice(plainStart, end).replace(MATH_UNICODE_RE, (ch) => `$${MATH_UNICODE_TO_LATEX[ch]}$`));
      };
      while (i < n) {
        const ch = value[i];
        if (ch === '$' && !isEscapedAt(value, i)) {
          const isDouble = i + 1 < n && value[i + 1] === '$';
          const openLen = isDouble ? 2 : 1;
          let found = -1;
          for (let j = i + openLen; j <= n - openLen; j += 1) {
            const match = isDouble ? (value[j] === '$' && value[j + 1] === '$') : (value[j] === '$');
            if (match && !isEscapedAt(value, j)) {
              found = j;
              break;
            }
          }
          if (found !== -1) {
            flushPlain(i);
            const delim = isDouble ? '$$' : '$';
            out.push(delim + replaceMathUnicodeInsideMath(value.slice(i + openLen, found)) + delim);
            i = found + openLen;
            plainStart = i;
            continue;
          }
          i += openLen;
          continue;
        }
        if (ch === '\\' && !isEscapedAt(value, i) && i + 1 < n && (value[i + 1] === '[' || value[i + 1] === '(')) {
          const open = value[i + 1] === '[' ? '\\[' : '\\(';
          const close = value[i + 1] === '[' ? '\\]' : '\\)';
          let found = -1;
          for (let j = i + 2; j <= n - 2; j += 1) {
            if (value[j] === close[0] && value[j + 1] === close[1] && !isEscapedAt(value, j)) {
              found = j;
              break;
            }
          }
          if (found !== -1) {
            flushPlain(i);
            out.push(open + replaceMathUnicodeInsideMath(value.slice(i + 2, found)) + close);
            i = found + 2;
            plainStart = i;
            continue;
          }
        }
        i += 1;
      }
      flushPlain(n);
      return out.join('');
    }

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
          nextValue = normalizeMathUnicodeText(nextValue);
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
      const pubId = options.pubId || '';
      const figIndex = Number.isInteger(options.figIndex) ? options.figIndex : -1;
      const docId = options.docId || '';
      const numArg = options.number == null ? '' : String(options.number);
      const alt = `第 ${qNum} 题配图`;
      const caption = typeof f.caption === 'string' ? f.caption.trim() : '';
      const capHtml = caption ? `<div class="eagle-q-figure-caption">${escapeHtml(caption)}</div>` : '';
      const imgAttrs = 'loading="lazy" decoding="async"';
      const customW = f && f.width_mm != null && Number.isFinite(Number(f.width_mm)) && Number(f.width_mm) >= 5 && Number(f.width_mm) <= 178
        ? Math.round(Number(f.width_mm) * 10) / 10 : null;
      /* 题面 HTML 会过 sanitizeMathHtml（所有 on* 属性一律删除），所以这里只写 data-*，
         点击/右键/双击统一由 setupEventListeners 里的 document 事件委托接管。 */
      const layoutDataAttrs = key
        ? ` data-fig-layout-key="${escapeHtml(key)}" data-fig-doc-id="${escapeHtml(docId)}" data-fig-number="${escapeHtml(numArg)}"`
        : '';
      const dataAttrs = ((pubId && figIndex >= 0)
        ? ` data-pub-id="${escapeHtml(pubId)}" data-fig-index="${figIndex}" data-width-mm="${customW !== null ? customW : ''}"`
        : '') + layoutDataAttrs;
      const resizeChipHtml = (key && pubId && figIndex >= 0 && options.layout !== 'inline')
        ? `<button type="button" class="eagle-fig-resize-chip" data-fig-resize-chip="1" title="调整图片宽度与环绕（也可右键或双击图片）" aria-haspopup="menu" aria-label="调整配图宽度与环绕，当前${customW !== null ? ` ${customW}mm` : '自动'}">⤢ ${customW !== null ? `${customW}mm` : '调大小'}</button>`
        : '';
      /* 调整按钮只跟着图片本体走：贴住图片右下角，且只有鼠标移到图片上才浮现，
         不再相对整行全宽容器定位，避免鼠标停在右侧空白处时卡片边上突然冒出按钮。 */
      const mediaWrap = (imgTag) => `<span class="eagle-q-fig-media">${resizeChipHtml}${imgTag}</span>`;
      const imgStyleAttr = customW !== null ? ` style="width:${customW}mm;max-width:100%;max-height:none;height:auto;"` : '';
      const alignStyleAttr = (!options.layout || options.layout === 'block' || options.layout === 'auto') && f && (f.align === 'left' || f.align === 'center' || f.align === 'right')
        ? ` style="text-align:${f.align};"` : '';
      if (options.layout === 'inline') {
        return `<span class="eagle-q-figure eagle-q-figure-inline eagle-q-figure-layoutable"${dataAttrs}><img src="${escapeHtml(imgUrl)}" alt="${alt}" ${imgAttrs}${imgStyleAttr} /></span>`;
      }
      if (options.layout === 'float') {
        return `<div class="my-3 eagle-q-figure eagle-q-figure-anchor eagle-q-figure-layoutable"${dataAttrs}>${mediaWrap(`<img src="${escapeHtml(imgUrl)}" alt="${alt}" ${imgAttrs}${imgStyleAttr} />`)}${capHtml}</div>`;
      }
      if (options.layout === 'float-left') {
        return `<div class="my-3 eagle-q-figure eagle-q-figure-anchor is-left eagle-q-figure-layoutable"${dataAttrs}>${mediaWrap(`<img src="${escapeHtml(imgUrl)}" alt="${alt}" ${imgAttrs}${imgStyleAttr} />`)}${capHtml}</div>`;
      }
      if (options.layout === 'block') {
        return `<div class="eagle-q-figure eagle-q-figure-block eagle-q-figure-layoutable"${alignStyleAttr}${dataAttrs}>${mediaWrap(`<img src="${escapeHtml(imgUrl)}" alt="${alt}" ${imgAttrs}${imgStyleAttr} />`)}${capHtml}</div>`;
      }
      if (options.layout === 'behind') {
        return `<div class="eagle-q-figure eagle-q-figure-behind eagle-q-figure-layoutable"${dataAttrs}>${mediaWrap(`<img src="${escapeHtml(imgUrl)}" alt="${alt}" ${imgAttrs}${imgStyleAttr} />`)}${capHtml}</div>`;
      }
      if (options.anchored) {
        return `<div class="my-3 eagle-q-figure eagle-q-figure-anchor eagle-q-figure-layoutable"${dataAttrs}>${mediaWrap(`<img src="${escapeHtml(imgUrl)}" alt="${alt}" ${imgAttrs}${imgStyleAttr} />`)}${capHtml}</div>`;
      }
      return `<div class="my-3 eagle-q-figure eagle-q-figure-layoutable"${alignStyleAttr}${dataAttrs}>${mediaWrap(`<img src="${escapeHtml(imgUrl)}" alt="${alt}" ${imgAttrs}${imgStyleAttr} class="${customW !== null ? 'max-w-full' : 'max-h-56 max-w-full'} inline-block rounded-lg border border-slate-200 bg-white p-1.5 shadow-2xs" />`)}${capHtml}</div>`;
    }

    /* 多张题面图排成网格：书上这些图本来就是横排一行，竖着摞起来会占掉大半屏，
       左边还空一大块。一张图就没必要套网格。 */
    /* 正文里的数学段区间。切分点落进公式中间会把公式劈成两半，这种锚点要作废。 */
    /* 找出可以插图的锚点：锚点要在正文里只出现一次，落点也不能切进公式中间。 */
    /* 题干 HTML：带 anchor 的图插到引用它的句子后面，没有 anchor 的排末尾。 */
    /* 解析正文 HTML：解析自己引用的图（anchor_host='analysis'）插到对应句子后面。 */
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

    // 局域网设备（手机/平板）打开工作台时 /api/deep-link 回 403：本机回跳与它无关，见到就永久收手，
    // 不然每一波还要白打几十个 403。标记挂在函数自己身上，旧测试单独把本函数抽出去跑时也认。
    async function consumeDeepLinkOnce() {
      if (consumeDeepLinkOnce.blocked) return false;
      try {
        const resp = await fetch(`${API_BASE}/api/deep-link`, { headers: { 'X-QB-Request': '1' } });
        if (resp.status === 403) { consumeDeepLinkOnce.blocked = true; return false; }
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
        if (action === 'practice' && data.payload?.practice_id) {
          void openOneNotePracticeOrder(data.payload.practice_id);
          return true;
        }
        if (action === 'copy_locator' && data.q) {
          void handleProtocolCopyLocator(data);
          return true;
        }
        const qid = data && data.q ? String(data.q) : '';
        if (!qid) return false;
        // 本窗口刚交给 OneNote 的题，回链只负责把窗口带回前台。
        if (!consumeOneNoteReturn(qid)) locateQuestionById(qid);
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
        if (consumeDeepLinkOnce.blocked) return;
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
    let latestOfficialUpdateInfo = null;
    let eagleUpdatePopupBound = false;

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
            return '安装包已校验。请先保存或完成手头的编辑，再点「安装更新」。';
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
          }
          const popupInstall = document.getElementById('eagleUpdatePopupInstall');
          if (popupInstall) popupInstall.classList.toggle('hidden', !state.visible);
          for (const id of ['eagleUpdatePopupCancel', 'eaglePrefUpdateCancelBtn']) {
            const btn = document.getElementById(id);
            if (!btn) continue;
            btn.classList.toggle('hidden', !state.cancelVisible);
            btn.disabled = state.cancelDisabled;
            btn.textContent = p.status === 'cancelling' ? '正在取消…' : '取消下载';
          }
          const statusEl = document.getElementById('eaglePrefUpdateStatus');
          if (statusEl) {
            statusEl.textContent = p.active && !p.installing && !state.error
              ? '正在下载并校验安装包。完成后会停在这里，由你决定何时安装。' : state.message;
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

    let autoTagBackgroundEnabled = false;
    let autoTagBackgroundBusy = false;

    function hideEagleHoverTip() {
      const tip = document.getElementById('eagleHoverTip');
      if (tip) tip.classList.remove('is-open');
      if (eagleHoverTipAnchor) restoreNativeTitleFromTip(eagleHoverTipAnchor);
    }

    const EAGLE_HOVER_TIP_DELAY_MS = 380;
    let eagleHoverTipAnchor = null;
    let eagleHoverTipTimer = 0;

    function clearEagleHoverTipTimer() {
      if (eagleHoverTipTimer) {
        clearTimeout(eagleHoverTipTimer);
        eagleHoverTipTimer = 0;
      }
    }

    function stashNativeTitleForTip(el) {
      if (!el || !el.getAttribute) return;
      if (!(el.getAttribute('data-tip-title') || '').trim() && !(el.getAttribute('data-tip-body') || '').trim()) {
        const native = el.getAttribute('title');
        if (native != null) {
          el.setAttribute('data-tip-native', native);
          el.removeAttribute('title');
        }
      }
    }

    function isKeyboardFocusVisible(el) {
      try {
        return Boolean(el && typeof el.matches === 'function' && el.matches(':focus-visible'));
      } catch (_) {
        return false;
      }
    }

    function installEagleHoverTipDelegation() {
      if (document.documentElement.dataset.eagleTipDelegation === '1') return;
      document.documentElement.dataset.eagleTipDelegation = '1';
      document.addEventListener('mouseover', (event) => {
        const host = findEagleTipHost(event.target);
        if (host === eagleHoverTipAnchor) return;
        clearEagleHoverTipTimer();
        if (eagleHoverTipAnchor) restoreNativeTitleFromTip(eagleHoverTipAnchor);
        eagleHoverTipAnchor = host;
        hideEagleHoverTip();
        if (!host) return;
        stashNativeTitleForTip(host);
        if (host.getAttribute('data-no-tip') === '1' || (host.closest && host.closest('[data-no-tip="1"]'))) {
          return;
        }
        eagleHoverTipTimer = setTimeout(() => {
          eagleHoverTipTimer = 0;
          if (eagleHoverTipAnchor !== host || !host.isConnected) return;
          showEagleHoverTip(host);
        }, EAGLE_HOVER_TIP_DELAY_MS);
      }, true);
      document.addEventListener('mouseout', (event) => {
        if (!eagleHoverTipAnchor) return;
        const to = event.relatedTarget;
        if (to && eagleHoverTipAnchor.contains(to)) return;
        if (to && findEagleTipHost(to) === eagleHoverTipAnchor) return;
        clearEagleHoverTipTimer();
        const prev = eagleHoverTipAnchor;
        eagleHoverTipAnchor = null;
        restoreNativeTitleFromTip(prev);
        hideEagleHoverTip();
      }, true);
      document.addEventListener('mousedown', () => {
        clearEagleHoverTipTimer();
        if (eagleHoverTipAnchor) restoreNativeTitleFromTip(eagleHoverTipAnchor);
        eagleHoverTipAnchor = null;
        hideEagleHoverTip();
      }, true);
      document.addEventListener('focusin', (event) => {
        const host = findEagleTipHost(event.target);
        if (!host || !isKeyboardFocusVisible(host)) return;
        clearEagleHoverTipTimer();
        if (eagleHoverTipAnchor && eagleHoverTipAnchor !== host) restoreNativeTitleFromTip(eagleHoverTipAnchor);
        eagleHoverTipAnchor = host;
        if (!showEagleHoverTip(host)) eagleHoverTipAnchor = null;
      }, true);
      document.addEventListener('focusout', (event) => {
        if (!eagleHoverTipAnchor) return;
        const to = event.relatedTarget;
        if (to && findEagleTipHost(to) === eagleHoverTipAnchor) return;
        clearEagleHoverTipTimer();
        const prev = eagleHoverTipAnchor;
        eagleHoverTipAnchor = null;
        restoreNativeTitleFromTip(prev);
        hideEagleHoverTip();
      }, true);
      document.addEventListener('scroll', () => {
        clearEagleHoverTipTimer();
        if (eagleHoverTipAnchor) restoreNativeTitleFromTip(eagleHoverTipAnchor);
        eagleHoverTipAnchor = null;
        hideEagleHoverTip();
      }, true);
      window.addEventListener('blur', () => {
        clearEagleHoverTipTimer();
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

    // 从白板 / 阅读器 / 知识图谱 / 设置点「返回」回到题库时，把离开前的视图还原出来：
    // 筛选条件、所在目录、勾选的题、停在哪道题、列表滚到哪。快照存在 NavReturn 里。
    async function applyNavReturnView(navView) {
      Object.assign(filterState, navView.filters || {});
      folderTreeState.activeId = navView.folderActiveId || folderTreeState.activeId;
      if (Array.isArray(navView.selected)) {
        selectedQuestionIds.clear();
        for (const id of navView.selected) if (id) selectedQuestionIds.add(String(id));
      }
      if (navView.activeQuestionId) currentActiveQuestionId = navView.activeQuestionId;
      renderFolderTree();
      const viewNode = folderNodeRegistry.get(folderTreeState.activeId) || null;
      const viewSpec = (viewNode && typeof buildFolderNodeFilterSpec === 'function')
        ? buildFolderNodeFilterSpec(viewNode)
        : buildFolderSpecFromFilter(filterState);
      if (viewSpec && typeof ensureFolderNodeQuestionsLoaded === 'function') {
        folderNodeLoading = true;
        try {
          await ensureFolderNodeQuestionsLoaded(viewNode, viewSpec, { deferApplyFilters: true });
          if (viewNode && (viewNode.type === 'bookchapter' || viewNode.type === 'booksection') && typeof assignTextbookChapters === 'function') {
            assignTextbookChapters();
          }
        } finally {
          folderNodeLoading = false;
        }
      }
      if (navView.activeQuestionId && (libraryBackgroundPending || libraryOnDemandMode)) {
        await fetchMissingLibraryQuestionsByIds([navView.activeQuestionId]);
      }
      const searchField = document.getElementById('globalSearchInput');
      if (searchField) searchField.value = filterState.keyword || '';
      syncFilterDropdownStates();
      renderFolderTree();
      applyFilters();
      const targetScroll = Number(navView.scrollTop || 0);
      const activeId = navView.activeQuestionId ? String(navView.activeQuestionId) : '';
      const cardOffset = Number(navView.cardOffset || 0);
      const scrollerOf = () => document.getElementById('questionListContainer');
      const revealList = () => {
        const s = scrollerOf();
        if (s && s.style.visibility === 'hidden') s.style.visibility = '';
      };
      if (activeId) focusQuestion(activeId, { trackRecent: false });
      // 回来时列表还在按需铺卡片，直接写 scrollTop 会被夹到「当时的最大值」
      // （实测离开时 28704，回来落在 10195，人自然觉得「不在原来的题上了」）。
      // 所以先按题目 id 让虚拟列表滚到那道题，卡片出现后再把离开时的偏移补回去。
      const restorePosition = () => {
        const s = scrollerOf();
        if (!s) return true;
        if (activeId) {
          const card = document.getElementById(`qcard_${activeId}`);
          if (!card) {
            // 卡片还没挂出来：让虚拟列表按题目 id 滚过去，下一帧再对齐。
            eagleVirtualList.scrollToQuestionId(activeId);
            return false;
          }
          // 目标 = 离开时这道题卡片顶端在列表里的相对位置（一屏以内才认）。
          const want = Math.abs(cardOffset) <= s.clientHeight ? cardOffset : 0;
          const now = card.getBoundingClientRect().top - s.getBoundingClientRect().top;
          if (Math.abs(now - want) > 2) {
            // 直接改 scrollTop 会触发重新挂载并补偿高度，所以一直补到稳定为止。
            s.scrollTop += now - want;
            return false;
          }
          return true;
        }
        if (targetScroll <= 0) return true;
        const max = Math.max(0, s.scrollHeight - s.clientHeight);
        const goal = Math.min(targetScroll, max);
        if (Math.abs(s.scrollTop - goal) > 2) {
          s.scrollTop = goal;
          return false;
        }
        return max >= targetScroll;
      };
      let restoreTries = 0;
      const restoreLoop = () => {
        const done = restorePosition();
        if (done || restoreTries++ > 12) revealList();
        if (done || restoreTries > 150) return;
        requestAnimationFrame(restoreLoop);
      };
      restoreLoop();
    }

    async function init() {
      if (window.__eagleWorkbenchBooted) return;
      window.__eagleWorkbenchBooted = true;
      try {
      syncFilterPanelUI();
      syncQuestionMetaCardUI();
      syncViewModeButtons();

      setupEventListeners();
      initEaglePluginsBridge();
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
        if (!document.hidden) {
          armDeepLinkPollingFromFocus();
          void checkEagleExternalSync({ force: true });
        }
      });
      window.addEventListener('focus', () => {
        armDeepLinkPollingFromFocus();
        if (typeof loadFoldersFromServer === 'function') void loadFoldersFromServer();
        void checkEagleExternalSync({ force: true });
      });
      bindTagAutocomplete();
      bindListBottomBounce(document.getElementById('questionListContainer'));
      bindListBottomBounce(document.getElementById('recycleBinPanel'));
      bindBoundarySensitivity({
        rightPane: document.getElementById('rightInspectorPane'),
        leftSidebar: document.getElementById('leftFolderSidebar'),
      });
      updatePaperSectionCollapseUI();
      renderFolderTree();
      updateBasketBadges();
      updateFavoritesBadge();
      renderAutoTagBackgroundToggle();
      void loadEagleAppVersion();
      void loadAutoTagBackgroundState();
      // 先把旧版本存本机的星级并进题库，再拉列表 —— 否则首屏会先闪一遍 0 星。
      await migrateLocalDifficultyOverrides();
      const urlParams = new URLSearchParams(window.location.search);
      // #121: 从白板 / 阅读器 / 知识图谱 / 设置返回时，先窥探返回快照；存在待恢复视图时
      // 先延迟默认首屏绘制，避免先闪出「全部题目 + 第 1 题」再二次跳转。
      const peekedNavView = window.NavReturn?.peekViewState ? window.NavReturn.peekViewState('eagle') : null;
      const saved = !peekedNavView && performance.getEntriesByType('navigation')[0]?.type === 'back_forward' && history.state?.eagleReading;
      const deferInitialRender = Boolean((peekedNavView && !saved) || saved);
      const deferBackgroundPrefetch = Boolean(peekedNavView);
      if (deferBackgroundPrefetch && peekedNavView.filters && peekedNavView.filters.paperId) {
        prefetchDocumentFirstPage(peekedNavView.filters.paperId);
      }
      const listContainerEl = document.getElementById('questionListContainer');
      if (deferInitialRender && listContainerEl) listContainerEl.style.visibility = 'hidden';
      const flushDefaultRender = () => {
        if (!currentActiveQuestionId && questionsData.length) currentActiveQuestionId = questionsData[0].id;
        applyFilters();
        renderInlineActiveChips();
        syncFilterDropdownStates();
        renderRightInspector();
        renderFolderTree();
        if (listContainerEl) listContainerEl.style.visibility = '';
      };
      await loadRealData({ deferRender: deferInitialRender });
      void captureSyncRevisionBaseline();
      if (!externalSyncTimer) {
        externalSyncTimer = setInterval(() => {
          if (!document.hidden) void checkEagleExternalSync();
        }, EXTERNAL_SYNC_POLL_MS);
      }
      // 从白板 / 阅读器 / 知识图谱 / 设置回来时，离开前那份快照在 NavReturn 里。
      // 以前只有 back_forward（按浏览器后退）才会恢复，而点页面里的「返回」是一次
      // 正常的新导航（navigate），所以每次从白板回来都落回「全部题目 + 目录顶 +
      // 列表顶」，看着就像题库界面变了 —— 这正是 issue #99 只做了一半的地方。
      const navView = window.NavReturn?.consumeViewState ? window.NavReturn.consumeViewState('eagle') : null;
      if (navView && !saved) {
        try {
          await applyNavReturnView(navView);
        } catch (err) {
          console.warn('导航返回时恢复题库视图失败，按默认视图打开', err);
          if (deferInitialRender) flushDefaultRender();
        }
      } else if (saved) {
        try {
        Object.assign(filterState, saved.filters);
        folderTreeState.activeId = saved.folder;
        if (typeof applySavedFolderDefaultSort === 'function') applySavedFolderDefaultSort(saved.folder);
        for (const id of saved.selected) selectedQuestionIds.add(id);
        renderFolderTree();
        const savedNode = folderNodeRegistry.get(saved.folder) || null;
        const savedSpec = (savedNode && typeof buildFolderNodeFilterSpec === 'function')
          ? buildFolderNodeFilterSpec(savedNode)
          : buildFolderSpecFromFilter(filterState);
        if (savedSpec && typeof ensureFolderNodeQuestionsLoaded === 'function') {
          folderNodeLoading = true;
          try {
            await ensureFolderNodeQuestionsLoaded(savedNode, savedSpec, { deferApplyFilters: true });
            if (savedNode && (savedNode.type === 'bookchapter' || savedNode.type === 'booksection') && typeof assignTextbookChapters === 'function') {
              assignTextbookChapters();
            }
          } finally {
            folderNodeLoading = false;
          }
        }
        if (saved.position && (libraryBackgroundPending || libraryOnDemandMode)) {
          await fetchMissingLibraryQuestionsByIds([saved.position.active, saved.position.anchor.questionId]);
        }
        document.getElementById('globalSearchInput').value = filterState.keyword || '';
        syncFilterDropdownStates();
        renderFolderTree();
        applyFilters();
        resumeQuestionPosition(saved.position);
        } finally {
          if (listContainerEl) listContainerEl.style.visibility = '';
        }
      } else if (deferInitialRender) {
        flushDefaultRender();
      }
      if (deferBackgroundPrefetch && libraryBackgroundPending && libraryTotalCount > libraryBackgroundOffset) {
        const kickBackgroundPrefetch = () => {
          if (!libraryBackgroundPending || libraryTotalCount <= libraryBackgroundOffset) return;
          void loadRemainingLibraryItems(libraryLoadGeneration, libraryTotalCount, libraryBackgroundOffset);
        };
        // 刚恢复完列表先留给用户看题/继续进白板：整库预取晚 1.5s 再启动。
        // 这段时间内若又跳去白板，页面卸载会把定时器一并取消，后台请求不会再抢后端。
        setTimeout(() => {
          if (typeof requestIdleCallback === 'function') {
            requestIdleCallback(kickBackgroundPrefetch, { timeout: 1200 });
          } else {
            kickBackgroundPrefetch();
          }
        }, 1500);
      }
      window.addEventListener('pagehide', () => {
        history.replaceState({ ...history.state, eagleReading: {
          position: readQuestionPosition(), filters: filterState, folder: folderTreeState.activeId,
          selected: [...selectedQuestionIds]
        } }, '');
        // 页面里还有一批纯 <a href="/whiteboard"> 这类链接（顶部导航、资料树右键菜单之外
        // 的入口），它们不会经过 navigateWithReturn。统一在离开时存一份，返回时才有位置可恢复。
        try { window.NavReturn?.saveViewState?.('eagle', captureEagleViewSnapshot()); } catch (_) {}
      });
      const targetQid = !saved && urlParams.get('q');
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
      } catch (err) {
        console.error('Eagle workbench init failed:', err);
        const msg = (err && err.message) ? String(err.message) : String(err || '未知初始化错误');
        const sentinel = document.getElementById('chunkSentinel');
        if (sentinel) {
          sentinel.innerHTML = `<div class="max-w-lg mx-auto my-6 p-4 rounded-xl border border-rose-200 bg-rose-50/80 text-left text-xs text-rose-800 space-y-2">
            <div class="font-semibold">题库界面初始化失败</div>
            <div class="text-rose-700 break-all">错误详情：${escapeHtml(msg)}</div>
            <div class="text-slate-600">可点击下方刷新重试；若多次出现，可关闭软件后删除 <code class="px-1 py-0.5 rounded bg-white/80">%LOCALAPPDATA%\\QuestionBankCard\\own-window</code> 缓存文件夹再重新打开。</div>
            <button type="button" onclick="window.location.reload()" class="px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white font-medium cursor-pointer">重新载入页面</button>
          </div>`;
        }
      }
    }

    /**
     * 列表已经滑到底时，再往下滚就轻轻弹一下。
     * Windows 上的 Chromium 没有 iOS 那种橡皮筋，到底了毫无反馈，老师会以为
     * 鼠标坏了或者题没加载完。这里只做一次 340ms 的位移，不改 scrollTop。
     */
    function bindListBottomBounce(el) {
      if (!el || el.dataset.bottomBounceBound === '1') return;
      el.dataset.bottomBounceBound = '1';
      let releaseTimer = 0;
      el.addEventListener('wheel', (event) => {
        if (event.deltaY <= 0 || event.ctrlKey) return;
        if (el.scrollHeight <= el.clientHeight + 2) return;
        if (el.classList.contains('is-bottom-bounce')) return;
        const remaining = el.scrollHeight - el.clientHeight - el.scrollTop;
        if (remaining > 2) return;
        el.classList.add('is-bottom-bounce');
        clearTimeout(releaseTimer);
        releaseTimer = setTimeout(() => el.classList.remove('is-bottom-bounce'), 380);
      }, { passive: true });
      el.addEventListener('animationend', (event) => {
        if (event.animationName === 'listBottomBounce') el.classList.remove('is-bottom-bounce');
      });
    }

    /**
     * 滚动条和侧栏拖拽手柄在边界上重叠。鼠标只要落在滚动条那侧（列表右边缘
     * 往左 12px，或左栏右边缘往左 12px），就把拖拽手柄的命中区关掉；
     * 同时鼠标靠近各垂直滚动条（22px 内）时给容器加 .is-scrollbar-hot，
     * 滚动条滑块从 3px 原地放大到 6px 方便抓取。
     */
    function bindBoundarySensitivity(options) {
      const {
        rightPane,
        leftSidebar,
        doc = document,
        zone = 12,
        scrollbarZone = 22,
        scrollContainers = null,
      } = options || {};
      if (!rightPane || !leftSidebar || doc.__boundarySensitivityBound) return;
      doc.__boundarySensitivityBound = true;
      const listContainers = () => {
        if (Array.isArray(scrollContainers)) return scrollContainers.filter(Boolean);
        if (typeof doc.getElementById !== 'function') return [];
        return [
          'folderTreeContainer',
          'questionListContainer',
          'recycleBinPanel',
          'onenoteTimelinePanel',
          'inspectorBody',
        ].map((id) => doc.getElementById(id)).filter(Boolean);
      };
      let draggingEl = null;
      const clear = () => {
        draggingEl = null;
        rightPane.classList.remove('is-near-scrollbar');
        leftSidebar.classList.remove('is-near-scrollbar');
        listContainers().forEach((el) => {
          el.classList.remove('is-scrollbar-visible');
          el.classList.remove('is-scrollbar-hot');
        });
      };
      const containerRightBound = (el, rect) => (el && el.id === 'inspectorBody' ? rect.right + 1 : rect.right);
      const onDown = (event) => {
        draggingEl = null;
        for (const el of listContainers()) {
          if (el.scrollHeight <= el.clientHeight + 1) continue;
          const rect = el.getBoundingClientRect();
          if (
            rect.width > 0
            && rect.height > 0
            && event.clientY >= rect.top
            && event.clientY <= rect.bottom
            && event.clientX >= rect.left + el.clientWidth - 2
            && event.clientX <= containerRightBound(el, rect)
          ) {
            draggingEl = el;
            break;
          }
        }
      };
      const onUp = (event) => {
        if (!draggingEl) return;
        draggingEl = null;
        if (event && typeof event.clientX === 'number') onMove(event);
      };
      const onMove = (event) => {
        const rightX = rightPane.getBoundingClientRect().left;
        const leftX = leftSidebar.getBoundingClientRect().right;
        const containerStates = listContainers().map((el) => {
          const rect = el.getBoundingClientRect();
          const hasVScroll = el.scrollHeight > el.clientHeight + 1;
          const rightBound = containerRightBound(el, rect);
          const insideVert = rect.width > 0 && rect.height > 0 && event.clientY >= rect.top && event.clientY <= rect.bottom;
          const inBox = insideVert && event.clientX >= rect.left && event.clientX <= rightBound;
          const nearEdge = insideVert && event.clientX >= rect.right - scrollbarZone && event.clientX <= rightBound;
          const isDrag = draggingEl === el;
          return [el, Boolean(hasVScroll && (isDrag || inBox)), Boolean(hasVScroll && (isDrag || nearEdge))];
        });
        rightPane.classList.toggle(
          'is-near-scrollbar',
          event.clientX <= rightX && rightX - event.clientX <= zone
        );
        leftSidebar.classList.toggle(
          'is-near-scrollbar',
          event.clientX <= leftX && leftX - event.clientX <= zone
        );
        containerStates.forEach(([el, visible, hot]) => {
          el.classList.toggle('is-scrollbar-visible', visible);
          el.classList.toggle('is-scrollbar-hot', hot);
        });
      };
      doc.addEventListener('mousemove', onMove, { passive: true });
      doc.addEventListener('mousedown', onDown, { passive: true });
      doc.addEventListener('mouseup', onUp, { passive: true });
      doc.addEventListener('mouseleave', clear, { passive: true });
      if (typeof window !== 'undefined') window.addEventListener('blur', clear);
    }

    function updateFavoritesBadge() {
      const count = favoritesSet.size;
      const el = document.getElementById('sf_favorites_count');
      if (el) el.innerText = count;
    }

    function refreshFavoriteCounts() {
      updateFavoritesBadge();
      // Saved favorite filters can change both counts and count-based folder ordering.
      if (readCustomSmartFolders().some(folder => folder.filter.smartFilter === 'favorites')) {
        renderFolderTree();
        return;
      }
      const node = folderNodeRegistry.get('smart:favorites');
      if (node) node.count = favoritesSet.size;
      const badge = document.getElementById('folderTreeFavoriteCount');
      if (badge) badge.textContent = String(favoritesSet.size);
    }

    /**
     * 统一生成扁平矢量爱心 SVG 图标
     * @param {boolean} isFilled 是否为已收藏（实心）状态
     * @param {string} cls Tailwind 尺寸与对齐类
     * @returns {string} SVG 字符串
     */
    // 渲染右侧属性栏 OneNote 联动区域（支持横向同画布多刷与历史节点对象级回跳）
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

    const ONENOTE_HISTORY_CHEVRON =
      '<svg viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M4 6.5 8 10.5l4-4" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';
    let oneNoteHistoryCleanup = null;

    function localDateKey() {
      const now = new Date();
      return [
        now.getFullYear(),
        String(now.getMonth() + 1).padStart(2, '0'),
        String(now.getDate()).padStart(2, '0')
      ].join('-');
    }

    function oneNotePracticeList(q) {
      const record = q && q.onenote && typeof q.onenote === 'object' ? q.onenote : {};
      const practices = Array.isArray(record.practices) ? record.practices.filter(item => item && item.page_id) : [];
      const mainPageId = String(record.page_id || '');
      const mainIsPractice =
        record.kind === 'practice' || Boolean(practices[0] && String(practices[0].page_id) === mainPageId);
      return { record, practices, mainPageId, mainIsPractice };
    }

    let eaglePluginSnapshot = null;

    function isEaglePluginEnabled(pluginId, fallback = true) {
      const info = eaglePluginSnapshot?.plugins?.[pluginId];
      if (info && typeof info.enabled === 'boolean') return info.enabled;
      if (window.TugPlugins && typeof window.TugPlugins.isEnabled === 'function' && eaglePluginSnapshot) {
        return window.TugPlugins.isEnabled(pluginId);
      }
      return fallback;
    }

    function applyEaglePluginVisibility(snapshot) {
      if (snapshot && snapshot.plugins) eaglePluginSnapshot = snapshot;
      document.querySelectorAll('[data-plugin-slot]').forEach((el) => {
        const pid = el.getAttribute('data-plugin-slot');
        if (!pid) return;
        const defaultOn = pid === 'tiyouju-whiteboard' || pid === 'tiyouju-assistant-bridge';
        const on = isEaglePluginEnabled(pid, defaultOn);
        el.classList.toggle('hidden', !on);
        el.hidden = !on;
      });
      if (typeof questionsData !== 'undefined' && Array.isArray(questionsData) && currentActiveQuestionId) {
        const curr = questionsData.find((item) => String(item.id) === String(currentActiveQuestionId));
        if (curr) {
          renderInspectorOneNoteBox(curr);
          renderInspectorReaderBox(curr);
        }
      }
    }

    function initEaglePluginsBridge() {
      if (!window.TugPlugins || typeof window.TugPlugins.loadActive !== 'function') return;
      void window.TugPlugins.loadActive().then((snap) => {
        applyEaglePluginVisibility(snap);
      }).catch(() => {});
      window.addEventListener('tug:plugins-changed', (event) => {
        const snap = event?.detail?.active || null;
        if (snap) {
          applyEaglePluginVisibility(snap);
        } else {
          void window.TugPlugins.loadActive({ force: true }).then((nextSnap) => {
            applyEaglePluginVisibility(nextSnap);
          }).catch(() => {});
        }
      });
    }

    function renderInspectorOneNoteBox(q) {
      const box = document.getElementById('metaOneNoteBox');
      const discoveryMount = document.getElementById('metaOneNoteDiscoveryMount');
      if (!box) return;
      if (!q) {
        box.innerHTML = '';
        box.classList.add('hidden');
        if (discoveryMount) {
          discoveryMount.replaceChildren();
          discoveryMount.hidden = true;
        }
        renderInspectorWhiteboardBox(null);
        renderInspectorReaderBox(null);
        closeOneNoteHistory();
        return;
      }
      if (!isEaglePluginEnabled('tiyouju-onenote', false)) {
        box.innerHTML = '';
        box.classList.add('hidden');
        closeOneNoteHistory();
        if (discoveryMount) {
          discoveryMount.replaceChildren();
          discoveryMount.hidden = true;
        }
        renderInspectorWhiteboardBox(q);
        renderInspectorReaderBox(q);
        return;
      }
      if (discoveryMount) {
        discoveryMount.replaceChildren();
        discoveryMount.hidden = true;
      }
      box.classList.remove('hidden');
      const openPopover = document.getElementById('onenoteHistoryPopover');
      if (openPopover && openPopover.dataset.qid !== String(q.id)) closeOneNoteHistory();
      const hasNote = hasQuestionOneNote(q);
      if (!hasNote) scheduleOneNotePrewarm(q.id);
      const { practices, mainIsPractice } = oneNotePracticeList(q);
      // 只有一条最新记录时不必再开一层菜单；有旧记录才出现下拉箭头。
      const showHistory = mainIsPractice ? practices.length > 1 : practices.length > 0;
      const busyHere = oneNoteBusyQid === String(q.id);
      const primaryLabel = busyHere ? (hasNote ? '正在打开…' : '正在创建…') : (hasNote ? '打开' : '记笔记');
      const primaryOnclick = hasNote
        ? `openOneNotePage('${escapeInlineJsArg(q.id)}')`
        : `startOneNoteAttempt('${escapeInlineJsArg(q.id)}')`;
      const splitClass = `onenote-open-split${busyHere ? ' is-busy' : ''}`;
      const noteCount = Number((q.onenote && q.onenote.practice_count) || 0) || practices.length;
      const latestDay = practices.length && practices[0] && practices[0].created_at
        ? formatOneNoteAttemptShortTime(practices[0].created_at)
        : '';
      const statusBadgeText = noteCount > 1 ? `${noteCount} 次` : '有笔记';
      const statusTip = hasNote
        ? `OneNote 已有${noteCount > 1 ? ` ${noteCount} 次` : ''}笔记${latestDay ? ` · 最近 ${latestDay}` : ''}`
        : '尚未在 OneNote 中创建本题笔记 (Ctrl+M)';
      box.innerHTML = `
        <div class="onenote-inspector-row">
          <div class="onenote-inspector-lead" data-tip-title="${escapeHtml(statusTip)}">
            <span class="note-status-dot ${hasNote ? 'is-onenote' : 'is-idle'}" aria-hidden="true"></span>
            <span class="onenote-inspector-label${hasNote ? ' is-recorded' : ''}">OneNote</span>
            ${hasNote ? `<span class="note-status-pill is-onenote">${escapeHtml(statusBadgeText)}</span>` : ''}
          </div>
          <div class="onenote-inspector-actions">
            <span class="${splitClass}">
              <button
                type="button"
                ${busyHere ? 'disabled' : `onclick="${primaryOnclick}"`}
                class="onenote-open-main${hasNote ? ' is-recorded-onenote' : ''}"
              >
                ${busyHere ? '<span class="onenote-btn-spin" aria-hidden="true"></span>' : ''}
                <span>${primaryLabel}</span>
              </button>
              ${showHistory ? `
              <button
                type="button"
                class="onenote-open-toggle"
                data-onenote-history-toggle
                onclick="toggleOneNoteHistory('${escapeInlineJsArg(q.id)}', event)"
                aria-label="选择哪一天的练习记录"
                aria-expanded="false"
              >${ONENOTE_HISTORY_CHEVRON}</button>
              ` : ''}
            </span>
            ${hasNote && !busyHere ? `
            <button
              type="button"
              onclick="startOneNoteAttempt('${escapeInlineJsArg(q.id)}')"
              class="onenote-open-add"
              title="在当前页右侧空白区追加本题配图并标注今天日期 (Ctrl+Shift+M)"
              aria-label="右侧追加今日重做"
            ><svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M6 2.5v7M2.5 6h7"/></svg></button>
            ` : ''}
          </div>
        </div>
      `;
      renderInspectorWhiteboardBox(q);
      renderInspectorReaderBox(q);
    }

    const whiteboardBoardsCache = new Map();
    let whiteboardHistoryCleanup = null;
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('pageshow', (ev) => {
        if (!ev || !ev.persisted) return;
        window.NavReturn?.consumeViewState?.('eagle');
        whiteboardBoardsCache.clear();
        void checkEagleExternalSync({ force: true });
        if (typeof questionsData !== 'undefined' && Array.isArray(questionsData) && currentActiveQuestionId) {
          const curr = questionsData.find((item) => String(item.id) === String(currentActiveQuestionId));
          if (curr) renderInspectorWhiteboardBox(curr);
        }
      });
    }

    function sortWhiteboardsLatestFirst(boards) {
      if (!Array.isArray(boards) || !boards.length) return [];
      return boards
        .filter(item => item && item.id)
        .map((item, idx) => ({ item, idx }))
        .sort((a, b) => {
          const ta = String(a.item.updated_at || a.item.created_at || '');
          const tb = String(b.item.updated_at || b.item.created_at || '');
          if (ta !== tb) return tb.localeCompare(ta);
          return b.idx - a.idx;
        })
        .map(entry => entry.item);
    }

    function formatWhiteboardDateLabel(isoText, todayKey) {
      const raw = String(isoText || '').trim();
      if (!raw) return '';
      const d = new Date(raw);
      if (Number.isNaN(d.getTime())) {
        return raw.length >= 10 ? raw.slice(5, 10) : '';
      }
      const key = [
        d.getFullYear(),
        String(d.getMonth() + 1).padStart(2, '0'),
        String(d.getDate()).padStart(2, '0'),
      ].join('-');
      if (key === todayKey) return '今天';
      return `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    }

    function captureEagleViewSnapshot() {
      const container = document.getElementById('questionListContainer');
      return {
        scrollTop: Number(container?.scrollTop || 0),
        activeQuestionId: currentActiveQuestionId || '',
        // 离开时这道题的卡片顶端在列表里的偏移（像素）：回来时先按题目 id 定位，
        // 再把这个偏移补回去，才叫「回到原来的地方」，而不只是「回到这道题」。
        cardOffset: (() => {
          const card = document.getElementById(`qcard_${currentActiveQuestionId || ''}`);
          if (!card || !container || !container.contains(card)) return 0;
          return Math.round(card.getBoundingClientRect().top - container.getBoundingClientRect().top);
        })(),
        folderActiveId: folderTreeState?.activeId || '',
        // 勾选状态也要跟着走：从白板回来时如果勾选被清空，试题篮会突然变空，
        // 老师会以为刚才挑的题白挑了。
        selected: [...selectedQuestionIds],
        filters: JSON.parse(JSON.stringify(filterState)),
        savedAt: Date.now()
      };
    }

    function navigateWithReturn(targetUrl) {
      const raw = String(targetUrl || '').trim();
      if (!raw) return;
      try {
        window.NavReturn?.saveViewState?.('eagle', captureEagleViewSnapshot());
      } catch (_) {}
      const dest = window.NavReturn?.buildUrl ? window.NavReturn.buildUrl(raw) : raw;
      window.location.href = dest;
    }

    function restoreEagleViewSnapshot(saved) {
      if (!saved || typeof saved !== 'object') return false;
      if (saved.filters && typeof saved.filters === 'object') {
        Object.keys(filterState).forEach((key) => {
          if (Object.prototype.hasOwnProperty.call(saved.filters, key)) {
            filterState[key] = saved.filters[key];
          }
        });
      }
      if (saved.folderActiveId && folderTreeState) {
        folderTreeState.activeId = saved.folderActiveId;
        if (typeof applySavedFolderDefaultSort === 'function') applySavedFolderDefaultSort(saved.folderActiveId);
      }
      const searchInput = document.getElementById('searchInput');
      if (searchInput && typeof filterState.keyword === 'string') {
        searchInput.value = filterState.keyword;
      }
      if (saved.activeQuestionId) {
        currentActiveQuestionId = saved.activeQuestionId;
      }
      if (typeof renderFolderTree === 'function') renderFolderTree();
      if (typeof updateFilterPillBadges === 'function') updateFilterPillBadges();
      applyFilters();
      if (saved.activeQuestionId) {
        focusQuestion(saved.activeQuestionId, { trackRecent: false });
      }
      const targetScroll = Number(saved.scrollTop || 0);
      if (targetScroll > 0) {
        const applyScroll = () => {
          const scroller = document.getElementById('questionListContainer');
          if (scroller) scroller.scrollTop = targetScroll;
        };
        applyScroll();
        if (typeof requestAnimationFrame === 'function') {
          requestAnimationFrame(() => {
            applyScroll();
            requestAnimationFrame(applyScroll);
          });
        }
      }
      return true;
    }

    function openQuestionWhiteboard(qid, forceNew = false, boardId = '') {
      const go = (dest) => {
        if (typeof navigateWithReturn === 'function') {
          navigateWithReturn(dest);
        } else {
          window.location.href = dest;
        }
      };
      const id = String(qid || '').trim();
      const targetBoardId = String(boardId || '').trim();
      if (!id && !targetBoardId) {
        go('/whiteboard');
        return;
      }
      if (id && typeof markQuestionIntentionallyViewed === 'function') markQuestionIntentionallyViewed(id);
      if (targetBoardId) {
        const query = id
          ? `qid=${encodeURIComponent(id)}&board=${encodeURIComponent(targetBoardId)}`
          : `board=${encodeURIComponent(targetBoardId)}`;
        go(`/whiteboard?${query}`);
        return;
      }
      const url = `/whiteboard?qid=${encodeURIComponent(id)}${forceNew ? '&new=1' : ''}`;
      go(url);
    }

    function batchOpenWhiteboard() {
      const ids = [];
      const seen = new Set();
      (filteredQuestions || []).forEach(q => {
        if (q && selectedQuestionIds.has(q.id) && !seen.has(q.id)) {
          seen.add(q.id);
          ids.push(q.id);
        }
      });
      selectedQuestionIds.forEach(id => {
        if (id && !seen.has(id)) {
          seen.add(id);
          ids.push(id);
        }
      });
      if (!ids.length) {
        showToast('请先勾选至少一道题目', 'info');
        return;
      }
      const query = ids.length === 1
        ? `qid=${encodeURIComponent(ids[0])}`
        : `qids=${ids.map(id => encodeURIComponent(id)).join(',')}`;
      navigateWithReturn(`/whiteboard?${query}`);
    }

    function closeWhiteboardHistory() {
      document.getElementById('whiteboardHistoryPopover')?.remove();
      document.querySelectorAll('[data-whiteboard-history-toggle]').forEach(button => {
        button.setAttribute('aria-expanded', 'false');
      });
      if (whiteboardHistoryCleanup) {
        whiteboardHistoryCleanup();
        whiteboardHistoryCleanup = null;
      }
    }

    function openWhiteboardHistoryPage(qid, boardId) {
      closeWhiteboardHistory();
      openQuestionWhiteboard(qid, false, boardId);
    }

    function toggleWhiteboardHistory(qid, event) {
      if (event) {
        event.preventDefault();
        event.stopPropagation();
      }
      const trigger = event && event.currentTarget;
      const existing = document.getElementById('whiteboardHistoryPopover');
      if (existing && existing.dataset.qid === String(qid)) {
        closeWhiteboardHistory();
        return;
      }
      closeOneNoteHistory();
      closeWhiteboardHistory();
      const boards = whiteboardBoardsCache.get(String(qid)) || [];
      if (!boards.length || !trigger) return;
      const today = localDateKey();
      const rows = boards.map((item, index) => {
        const number = boards.length - index;
        const title = String(item.title || '').trim() || `草稿 ${number}`;
        const dayLabel = formatWhiteboardDateLabel(item.updated_at || item.created_at, today);
        const strokes = Number(item.stroke_count || 0);
        let meta = '';
        if (dayLabel === '今天') {
          meta = strokes > 0 ? `今天 · ${strokes} 笔` : '今天';
        } else if (dayLabel && !title.includes(dayLabel)) {
          meta = strokes > 0 ? `${dayLabel} · ${strokes} 笔` : dayLabel;
        } else if (strokes > 0) {
          meta = `${strokes} 笔`;
        } else {
          meta = `第 ${number} 页`;
        }
        const current = index === 0 ? ' is-current' : '';
        return `
          <button
            type="button"
            class="onenote-history-row${current}"
            onclick="openWhiteboardHistoryPage('${escapeInlineJsArg(qid)}', '${escapeInlineJsArg(item.id)}')"
          >
            <span class="onenote-history-date">${escapeHtml(title)}</span>
            <span class="onenote-history-meta">${escapeHtml(meta)}</span>
          </button>`;
      }).join('');
      const popover = document.createElement('div');
      popover.id = 'whiteboardHistoryPopover';
      popover.className = 'onenote-history-popover';
      popover.dataset.qid = String(qid);
      popover.innerHTML = `
        <div class="onenote-history-title">白板草稿 · 共 ${boards.length} 页</div>
        <div class="onenote-history-list">${rows}</div>
        <button type="button" class="onenote-history-all" onclick="closeWhiteboardHistory(); openQuestionWhiteboard('${escapeInlineJsArg(qid)}', true)">+ 新建空白重做页</button>
      `;
      document.body.appendChild(popover);
      trigger.setAttribute('aria-expanded', 'true');
      const scale = typeof getEagleViewportZoomScale === 'function' ? getEagleViewportZoomScale(popover) : 1;
      const rect = trigger.getBoundingClientRect();
      const size = popover.getBoundingClientRect();
      const width = size.width || 236 * scale;
      const height = size.height || 160 * scale;
      const rawVpH = window.innerHeight || 720;
      const vpH = typeof getVisibleViewportHeight === 'function' ? getVisibleViewportHeight(rawVpH) : rawVpH;
      const below = vpH - rect.bottom;
      const topVisual = below >= height + 8 ? rect.bottom + 6 : Math.max(8, rect.top - height - 6);
      const leftVisual = Math.max(8, Math.min(rect.right - width, window.innerWidth - width - 8));
      popover.style.top = `${Math.round(topVisual / scale)}px`;
      popover.style.left = `${Math.round(leftVisual / scale)}px`;

      const onDocClick = e => {
        if (!popover.contains(e.target)) closeWhiteboardHistory();
      };
      const onKey = e => {
        if (e.key === 'Escape') closeWhiteboardHistory();
      };
      setTimeout(() => document.addEventListener('click', onDocClick), 0);
      document.addEventListener('keydown', onKey);
      window.addEventListener('scroll', closeWhiteboardHistory, true);
      whiteboardHistoryCleanup = () => {
        document.removeEventListener('click', onDocClick);
        document.removeEventListener('keydown', onKey);
        window.removeEventListener('scroll', closeWhiteboardHistory, true);
      };
    }

    function renderInspectorReaderBox(q) {
      const box = document.getElementById('metaReaderBox');
      if (!box) return;
      if (!q || !q.paper_id || !isEaglePluginEnabled('tiyouju-reader', false)) {
        box.innerHTML = '';
        box.classList.add('hidden');
        return;
      }
      box.classList.remove('hidden');
      const paperId = encodeURIComponent(String(q.paper_id));
      const qTarget = encodeURIComponent(String(q.question_id || q.id || ''));
      const rawReaderHref = `/reader?paper=${paperId}${qTarget ? `&question=${qTarget}` : ''}`;
      const readerHref = window.NavReturn?.buildUrl ? window.NavReturn.buildUrl(rawReaderHref) : rawReaderHref;
      box.innerHTML = `
        <div class="onenote-inspector-row">
          <div class="onenote-inspector-lead" data-tip-title="在资料阅读器中定位该题原页与独立图层批注">
            <span class="note-status-dot is-whiteboard" aria-hidden="true"></span>
            <span class="onenote-inspector-label">资料阅读器</span>
          </div>
          <div class="onenote-inspector-actions">
            <a href="${readerHref}" onclick="event.preventDefault(); navigateWithReturn('${escapeInlineJsArg(rawReaderHref)}');" class="onenote-open-main no-underline" title="在资料阅读器中打开原卷并定位本题">
              <span>原书定位</span>
            </a>
          </div>
        </div>
      `;
    }

    function renderInspectorWhiteboardBox(q) {
      const box = document.getElementById('metaWhiteboardBox');
      if (!box) return;
      if (!q || !isEaglePluginEnabled('tiyouju-whiteboard', true)) {
        box.innerHTML = '';
        box.classList.add('hidden');
        closeWhiteboardHistory();
        return;
      }
      box.classList.remove('hidden');
      const qid = String(q.id);
      const openPopover = document.getElementById('whiteboardHistoryPopover');
      if (openPopover && openPopover.dataset.qid !== qid) closeWhiteboardHistory();
      const cachedBoards = whiteboardBoardsCache.get(qid);
      const paint = (boards, knownCount) => {
        if (!box || String(currentActiveQuestionId || '') !== qid) return;
        const list = Array.isArray(boards) ? boards : [];
        const boardCount = list.length || Math.max(0, Number(knownCount || 0));
        const hasBoard = boardCount > 0;
        const showHistory = list.length > 1;
        const primaryLabel = hasBoard ? '打开' : '打开白板';
        const primaryTitle = hasBoard
          ? '继续上次手写白板演草 (Ctrl+H)'
          : '在离线手写白板中做题并演草 (Ctrl+H)';
        const latest = list[0] || null;
        let latestHint = '';
        if (latest) {
          const day = typeof formatWhiteboardDateLabel === 'function'
            ? formatWhiteboardDateLabel(latest.updated_at || latest.created_at, typeof localDateKey === 'function' ? localDateKey() : '')
            : '';
          const strokes = Number(latest.stroke_count || 0);
          const parts = [day, strokes > 0 ? `${strokes} 笔` : ''].filter(Boolean);
          if (parts.length) latestHint = ` · 最近 ${parts.join(' ')}`;
        }
        const statusTip = hasBoard
          ? `手写白板已有 ${boardCount} 页草稿${latestHint}`
          : '本题暂无手写白板演草 (Ctrl+H)';
        box.innerHTML = `
          <div class="onenote-inspector-row">
            <div class="onenote-inspector-lead" data-tip-title="${typeof escapeHtml === 'function' ? escapeHtml(statusTip) : statusTip}">
              <span class="note-status-dot ${hasBoard ? 'is-whiteboard' : 'is-idle'}" aria-hidden="true"></span>
              <span class="onenote-inspector-label${hasBoard ? ' is-recorded' : ''}">手写白板</span>
              ${hasBoard ? `<span class="note-status-pill is-whiteboard">${boardCount} 页</span>` : ''}
            </div>
            <div class="onenote-inspector-actions">
              <span class="onenote-open-split">
                <button
                  type="button"
                  onclick="openQuestionWhiteboard('${escapeInlineJsArg(qid)}')"
                  class="onenote-open-main${hasBoard ? ' is-recorded-whiteboard' : ''}"
                  title="${primaryTitle}"
                >
                  <span>${primaryLabel}</span>
                </button>
                ${showHistory ? `
                <button
                  type="button"
                  class="onenote-open-toggle"
                  data-whiteboard-history-toggle
                  onclick="toggleWhiteboardHistory('${escapeInlineJsArg(qid)}', event)"
                  aria-label="选择历史白板草稿"
                  aria-expanded="false"
                >${ONENOTE_HISTORY_CHEVRON}</button>
                ` : ''}
              </span>
              ${hasBoard ? `
              <button
                type="button"
                onclick="openQuestionWhiteboard('${escapeInlineJsArg(qid)}', true)"
                class="onenote-open-add"
                title="为本题新建一张空白白板重做页 (Ctrl+Shift+H)"
                aria-label="新建白板重做页"
              ><svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M6 2.5v7M2.5 6h7"/></svg></button>
              ` : ''}
            </div>
          </div>
        `;
      };
      paint(cachedBoards || [], cachedBoards === undefined ? Number(q.whiteboardCount || 0) : cachedBoards.length);
      if (cachedBoards === undefined && typeof fetch === 'function') {
        fetch(`${API_BASE}/api/whiteboards?publication_id=${encodeURIComponent(qid)}`)
          .then(resp => (resp.ok ? resp.json() : null))
          .then(data => {
            if (!data || !data.ok) return;
            const list = sortWhiteboardsLatestFirst(Array.isArray(data.boards) ? data.boards : []);
            whiteboardBoardsCache.set(qid, list);
            q.whiteboardCount = list.length;
            paint(list, list.length);
          })
          .catch(() => {});
      }
    }

    function closeOneNoteHistory() {
      document.getElementById('onenoteHistoryPopover')?.remove();
      document.querySelectorAll('[data-onenote-history-toggle]').forEach(button => {
        button.setAttribute('aria-expanded', 'false');
      });
      if (oneNoteHistoryCleanup) {
        oneNoteHistoryCleanup();
        oneNoteHistoryCleanup = null;
      }
    }

    function openOneNoteHistoryPage(qid, pageId) {
      closeOneNoteHistory();
      void openOneNotePage(qid, '', pageId);
    }

    function toggleOneNoteHistory(qid, event) {
      if (event) {
        event.preventDefault();
        event.stopPropagation();
      }
      const trigger = event && event.currentTarget;
      const existing = document.getElementById('onenoteHistoryPopover');
      if (existing && existing.dataset.qid === String(qid)) {
        closeOneNoteHistory();
        return;
      }
      closeWhiteboardHistory();
      closeOneNoteHistory();
      const q = questionsData.find(item => String(item.id) === String(qid));
      if (!q || !trigger) return;
      const { record, practices, mainIsPractice } = oneNotePracticeList(q);
      if (!practices.length) return;
      const today = localDateKey();
      const total = Math.max(practices.length, Number(record.practice_count || 0));
      const rows = practices.map((item, index) => {
        const date = String(item.date || '');
        const dayLabel = date === today ? '今天' : (date.length >= 10 ? date.slice(5) : '较早记录');
        const number = practices.length - index;
        const count = Number(item.count || 0);
        const meta = `第 ${number} 次${count ? ` · ${count} 题` : ''}`;
        const current = mainIsPractice && index === 0 ? ' is-current' : '';
        return `
          <button
            type="button"
            class="onenote-history-row${current}"
            onclick="openOneNoteHistoryPage('${escapeInlineJsArg(qid)}', '${escapeInlineJsArg(item.page_id)}')"
          >
            <span class="onenote-history-date">${escapeHtml(dayLabel)}</span>
            <span class="onenote-history-meta">${escapeHtml(meta)}</span>
          </button>`;
      }).join('');
      const popover = document.createElement('div');
      popover.id = 'onenoteHistoryPopover';
      popover.className = 'onenote-history-popover';
      popover.dataset.qid = String(qid);
      popover.innerHTML = `
        <div class="onenote-history-title">练习记录${total > practices.length ? ` · 共 ${total} 次` : ''}</div>
        <div class="onenote-history-list">${rows}</div>
        <button type="button" class="onenote-history-all" onclick="openOneNoteTimelineForQuestion('${escapeInlineJsArg(qid)}')">查看全部记录</button>
      `;
      document.body.appendChild(popover);
      trigger.setAttribute('aria-expanded', 'true');
      const scale = typeof getEagleViewportZoomScale === 'function' ? getEagleViewportZoomScale(popover) : 1;
      const rect = trigger.getBoundingClientRect();
      const size = popover.getBoundingClientRect();
      const width = size.width || 236 * scale;
      const height = size.height || 160 * scale;
      const rawVpH = window.innerHeight || 720;
      const vpH = typeof getVisibleViewportHeight === 'function' ? getVisibleViewportHeight(rawVpH) : rawVpH;
      const below = vpH - rect.bottom;
      const topVisual = below >= height + 8 ? rect.bottom + 6 : Math.max(8, rect.top - height - 6);
      const leftVisual = Math.max(8, Math.min(rect.right - width, window.innerWidth - width - 8));
      popover.style.top = `${Math.round(topVisual / scale)}px`;
      popover.style.left = `${Math.round(leftVisual / scale)}px`;

      const onDocClick = e => {
        if (!popover.contains(e.target)) closeOneNoteHistory();
      };
      const onKey = e => {
        if (e.key === 'Escape') closeOneNoteHistory();
      };
      setTimeout(() => document.addEventListener('click', onDocClick), 0);
      document.addEventListener('keydown', onKey);
      window.addEventListener('scroll', closeOneNoteHistory, true);
      oneNoteHistoryCleanup = () => {
        document.removeEventListener('click', onDocClick);
        document.removeEventListener('keydown', onKey);
        window.removeEventListener('scroll', closeOneNoteHistory, true);
      };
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

      refreshFavoriteCounts();

      // 更新大卡片收藏按钮 (矢量红心图标与高亮样式)
      const starBtn = document.getElementById(`star_btn_${qid}`);
      if (starBtn) {
        starBtn.innerHTML = getHeartIconSvg(isNowFav, 'w-3.5 h-3.5');
        starBtn.className = `ml-1 inline-flex items-center justify-center p-0.5 rounded transition-all cursor-pointer ${isNowFav ? 'text-rose-500 scale-105' : 'text-slate-300 hover:text-rose-500'}`;
        starBtn.removeAttribute('title');
        starBtn.setAttribute('aria-label', isNowFav ? '取消收藏' : '收藏此题');
      }

      // 更新紧凑行收藏按钮
      const compactBtn = document.getElementById(`compact_fav_btn_${qid}`);
      if (compactBtn) {
        compactBtn.innerHTML = getHeartIconSvg(isNowFav, 'w-3.5 h-3.5');
        compactBtn.className = `p-1 inline-flex items-center justify-center hover:bg-slate-100 rounded cursor-pointer shrink-0 transition-all ${isNowFav ? 'text-rose-500' : 'text-slate-400 hover:text-rose-500'}`;
        compactBtn.removeAttribute('title');
        compactBtn.setAttribute('aria-label', isNowFav ? '取消收藏' : '收藏试题');
      }

      // 同步聚焦到当前题并刷新右侧属性卡片（仅点收藏不直接计入最近浏览）
      if (currentActiveQuestionId !== qid) {
        focusQuestion(qid, { trackRecent: false });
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
    /**
     * 单行速览用的题干占位：原图题没有文字题干，写「题目内容」等于骗人，
     * 直接说明这是原卷裁片题、共几段。
     */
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

      // 星级来自题库快照的 difficulty_stars（1–5，空=未评）。它是服务端字段，
      // 不再读 localStorage —— 以前那套只在这台电脑的浏览器里算数（issue #106）。
      const savedStar = parseInt(pq.difficulty_stars, 10);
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
      const qidKey = String(item.id || `q_${idx}`);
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
          docId: item.document_id || '',
          number: qNum,
          multi: figureMultiOf(item.document_id || '', qNum),
          pubId: qidKey,
          rawFigures,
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
      const optionsHtml = renderAdaptiveOptionsHtml(rawOptions, optionFiguresMap, qNum, qidKey);
      if (optionsHtml) formattedStem += optionsHtml;
      const savedStar = parseInt(item.difficulty_stars, 10);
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
        source_anchor_seq: (item.source_anchor_seq !== null && item.source_anchor_seq !== undefined && Number.isFinite(Number(item.source_anchor_seq)))
          ? Number(item.source_anchor_seq)
          : null,
        paperPage: (item.page && item.page > 0) ? item.page : 0,
        source: originSource,
        year: (typeof extractQuestionYear === 'function') ? extractQuestionYear(item, c, originSource) : 0,
        score: item.score || ((item.question_type === 'free_response') ? 12 : 5),
        rawStem,
        rawOptions,
        optionsLayout: c.options_layout || 'auto',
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
        difficultyStars: stars,
        tags: parsedTags,
        tagSuggestion,
        tagRevision,
        publicationId: String(item.id || ''),
        links: Array.isArray(item.links) ? item.links : [],
        userName: String(item.display_name || ''),
        userNote: String(item.note || ''),
        evidenceSources: Array.isArray(item.evidence_sources) ? item.evidence_sources : [],
        variantGroupId: item.variant_group_id || null,
        variantPeers: Array.isArray(item.variant_peers) ? item.variant_peers : [],
        aiSuggestedTags: buildPendingTagSuggestions(tagSuggestion, parsedTags),
        onenote: item.onenote || (item.extras && item.extras.onenote) || null,
        whiteboardCount: Number(item.whiteboard_count || 0),
        sharedOneNoteIds: item.shared_onenote_solution_ids || [],
        publishedAt: item.published_at || item.publishedAt || '',
        lastViewedAt: item.last_viewed_at || item.lastViewedAt || '',
        lastViewedMs: (() => {
          const raw = item.last_viewed_at || item.lastViewedAt || '';
          const parsed = raw ? Date.parse(String(raw)) : NaN;
          return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
        })(),
        viewCount: Number(item.view_count != null ? item.view_count : item.viewCount) || 0,
        usageSummary,
        usageCount,
        lastUsedAt,
        lastUsedTitle,
        recentUsageBatches
      };
    }

    function buildQuestionCardContentHtml(q) {
      if (!q) return '';
      const qNum = q.questionNumber || q.number || 1;
      const rawStem = q.rawStem || '';
      const rawOptions = (q.rawOptions && typeof q.rawOptions === 'object') ? q.rawOptions : {};
      const rawFigures = Array.isArray(q.rawFigures) ? q.rawFigures : (Array.isArray(q.figures) ? q.figures : []);
      const rawQuestionImages = Array.isArray(q.questionImages) ? q.questionImages : [];
      const qidKey = String(q.publicationId || q.id || '');
      const optionFiguresMap = {};
      const stemFigures = [];
      rawFigures.forEach(f => {
        if (!f) return;
        const slot = (f.slot || '').trim().toUpperCase();
        if (['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'].includes(slot)) optionFiguresMap[slot] = f;
        else stemFigures.push(f);
      });
      let formattedStem = formatEagleStemBlocksHtml(rawStem);
      if (stemFigures.length > 0) {
        formattedStem = renderEagleStemWithFiguresHtml(String(rawStem || ''), stemFigures, qNum, {
          docId: q.documentId || '',
          number: qNum,
          multi: figureMultiOf(q.documentId || '', qNum),
          pubId: qidKey,
          rawFigures,
        });
      }
      if (rawQuestionImages.length > 0) {
        formattedStem += rawQuestionImages.map((img, idx) => {
          const imgUrl = (img.url && img.url.startsWith('/') && API_BASE) ? (API_BASE + img.url) : (img.url || '');
          if (!imgUrl) return '';
          const pageHint = Number.isInteger(img.page_idx) ? ` · 原卷第 ${img.page_idx + 1} 页` : '';
          const safeUrl = escapeHtml(imgUrl);
          return `<div class="my-2 eagle-q-figure"><img src="${safeUrl}" alt="原图题第 ${idx + 1} 段${escapeHtml(pageHint)}" loading="lazy" class="max-w-full inline-block rounded-lg border border-slate-200 bg-white p-1.5 shadow-2xs" /></div>`;
        }).join('');
      }
      const optionsHtml = renderAdaptiveOptionsHtml(rawOptions, optionFiguresMap, qNum, qidKey);
      if (optionsHtml) formattedStem += optionsHtml;
      return formattedStem;
    }

    function rebuildQuestionCardContent(q) {
      if (!q) return;
      q.content = buildQuestionCardContentHtml(q);
    }

    function rebuildAllQuestionContents() {
      for (let i = 0; i < questionsData.length; i++) {
        rebuildQuestionCardContent(questionsData[i]);
      }
    }

    function buildFolderSpecFromFilter(fs) {
      if (!fs || typeof fs !== 'object') return null;
      const spec = {
        folderType: fs.folderType || 'all',
        paperId: fs.paperId || '',
        userFolderId: fs.userFolderId || '',
        smartFilter: fs.smartFilter || '',
        recentWindow: fs.recentWindow || '',
        recentOnlyOneNote: Boolean(fs.recentOnlyOneNote),
        folderPaperIds: Array.isArray(fs.folderPaperIds) ? fs.folderPaperIds.slice() : [],
        folderTagIds: Array.isArray(fs.folderTagIds) ? fs.folderTagIds.slice() : [],
        folderSections: Array.isArray(fs.folderSections) ? fs.folderSections.slice() : [],
      };
      const hasFolderScope = Boolean(
        spec.paperId ||
        spec.userFolderId ||
        spec.folderPaperIds.length ||
        spec.folderTagIds.length ||
        spec.folderSections.length ||
        spec.smartFilter === 'favorites' ||
        spec.smartFilter === 'recent'
      );
      return hasFolderScope ? spec : null;
    }

    function getActiveFolderExpectedCount() {
      const pristine = JSON.stringify(filterState) === libraryFilterSignature;
      if (pristine && libraryTotalCount > 0) return libraryTotalCount;
      const hasExtraNarrowing = Boolean(
        filterState.keyword ||
        filterState.selectedTagIds.length > 0 ||
        filterState.excludedTagIds.length > 0 ||
        filterState.questionTypes.length > 0 ||
        filterState.difficultyStars.length > 0 ||
        filterState.difficultyMinStar ||
        filterState.hasAnswer ||
        filterState.hasAnalysis ||
        filterState.hasOneNote ||
        filterState.bodyMode ||
        filterState.datePreset ||
        filterState.dateFrom ||
        filterState.dateTo ||
        filterState.chapter ||
        filterState.tagAgePreset ||
        filterState.excludeUsedMode
      );
      if (hasExtraNarrowing) return 0;
      const activeNode = folderTreeState?.activeId ? folderNodeRegistry.get(folderTreeState.activeId) : null;
      if (activeNode) {
        if ((activeNode.type === 'paper' || activeNode.type === 'book') && activeNode.paperId) {
          const p = papersData.find(x => String(x.id) === String(activeNode.paperId));
          if (p && Number(p.published) > 0) return Number(p.published);
        }
        if (typeof activeNode.count === 'number' && activeNode.count > 0) return activeNode.count;
      }
      if (filterState.paperId) {
        const p = papersData.find(x => String(x.id) === String(filterState.paperId));
        if (p && Number(p.published) > 0) return Number(p.published);
      }
      if (filterState.smartFilter === 'favorites' && favoritesSet && favoritesSet.size > 0) {
        return favoritesSet.size;
      }
      return 0;
    }

    function nodeNeedsOnDemandFolderLoad(node, spec) {
      if (!node || !spec) return false;
      if (node.type === 'paper' || node.type === 'book' || node.type === 'bookchapter' || node.type === 'booksection') {
        const pid = String(node.paperId || spec.paperId || '');
        if (!pid) return false;
        const p = papersData.find(x => String(x.id) === pid);
        const want = (p && Number(p.published)) || 0;
        if (want <= 0) return false;
        let have = 0;
        for (let i = 0; i < questionsData.length; i++) {
          if (String(questionsData[i].documentId) === pid) have += 1;
        }
        return have < want;
      }
      const libraryIncomplete = Boolean(
        libraryBackgroundPending ||
        libraryOnDemandMode ||
        (typeof libraryTotalCount === 'number' && questionsData.length < libraryTotalCount)
      );
      if (!libraryIncomplete) return false;
      return Boolean(
        node.type === 'userfolder' ||
        node.type === 'tag' ||
        node.type === 'group' ||
        (node.type === 'smart' && node.smartKey === 'favorites')
      );
    }

    async function loadActiveFolderNodeQuestions(node, spec, nodeId) {
      if (!node || !spec || typeof ensureFolderNodeQuestionsLoaded !== 'function') return;
      const tok = ++folderNodeLoadingToken;
      folderNodeLoading = true;
      try {
        await ensureFolderNodeQuestionsLoaded(node, spec);
        if ((node.type === 'bookchapter' || node.type === 'booksection') && typeof assignTextbookChapters === 'function') {
          assignTextbookChapters();
        }
      } finally {
        if (tok === folderNodeLoadingToken) {
          folderNodeLoading = false;
          if (folderTreeState.activeId === nodeId) {
            applyFilters({ preserveQuestionPosition: true });
            if (typeof resumeQuestionPosition === 'function') {
              resumeQuestionPosition(folderReadingPositions.get(nodeId));
            }
          }
        }
      }
    }

    const _documentLoadInFlight = new Map();
    // 返回题库时已知要回到某份资料：在首屏其它接口并发的同时先把该资料第一页题拉回来，
    // 避免「先等首屏数据 → 再串行等 500 题资料接口」白等一个来回。
    const _documentFirstPagePrefetch = new Map();
    function prefetchDocumentFirstPage(paperId) {
      const key = String(paperId || '').trim();
      if (!key || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(key)) return;
      if (_documentFirstPagePrefetch.has(key) || _documentLoadInFlight.has(key)) return;
      const url = `${API_BASE}/api/library?document=${encodeURIComponent(key)}&bulk=1&limit=500&offset=0&sort=source&slim=1`;
      const pending = fetch(url, {
        headers: { 'X-QB-Request': '1', 'Referer': window.location.href }
      }).catch(() => null);
      _documentFirstPagePrefetch.set(key, pending);
    }
    /**
     * 按资料补拉已入库题（分页 /api/library?document=），禁止走 paper_detail 整卷裁片。
     */
    async function ensureDocumentQuestionsLoaded(paperId, targetPaper, wantTotal, opts = null) {
      const key = String(paperId || '');
      if (!key) return { ok: true, loadError: '' };
      if (_documentLoadInFlight.has(key)) return _documentLoadInFlight.get(key);
      const silentSentinel = Boolean(opts && opts.silentSentinel);
      const sentinel = silentSentinel ? null : document.getElementById('chunkSentinel');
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
          let res = null;
          if (offset === 0 && typeof _documentFirstPagePrefetch !== 'undefined' && _documentFirstPagePrefetch.has(key)) {
            const prefetched = _documentFirstPagePrefetch.get(key);
            _documentFirstPagePrefetch.delete(key);
            res = await prefetched;
          }
          if (!res) {
            res = await fetch(
              `${API_BASE}/api/library?document=${encodeURIComponent(key)}&bulk=1&limit=${pageSize}&offset=${offset}&sort=source&slim=1`,
              { headers: { 'X-QB-Request': '1', 'Referer': window.location.href } }
            );
          }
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
          const inserted = typeof upsertLibraryItemsById === 'function'
            ? upsertLibraryItemsById(incoming)
            : (questionsData.push(...incoming), incoming);
          if (inserted.length) {
            updateSmartFolderCounts();
            renderFolderTree();
            const activeDocMatch =
              String(filterState.paperId) === key ||
              (filterState.folderPaperIds || []).map(String).includes(key) ||
              (filterState.folderSections || []).some(sec => sec && String(sec.paperId) === key);
            if (activeDocMatch) {
              // 返回题库的恢复流程会在这批题并入后统一 applyFilters 一次；
              // 这里再画一遍等于把同一屏重卡造两遍、量两遍。
              if (!(opts && opts.deferApplyFilters)) {
                applyFilters();
                if (pendingLocateQuestionId) revealLocatedQuestion(pendingLocateQuestionId);
              }
            }
            renderRightInspector();
          }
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
        return { ok: !loadError, loadError };
      })().catch(err => {
        console.warn('Failed to load published questions for document:', err);
        const errMsg = (err && err.message) || '读取失败';
        const tail = `《${label}》没有载入完：${errMsg}。再点一次这份资料可重试。`;
        if (sentinel) sentinel.innerText = `— ${tail} —`;
        showToast(tail, 'error');
        return { ok: false, loadError: errMsg };
      });
      _documentLoadInFlight.set(key, job);
      try { return await job; } finally {
        _documentLoadInFlight.delete(key);
        if (typeof _documentFirstPagePrefetch !== 'undefined') _documentFirstPagePrefetch.delete(key);
      }
    }

    function mapPaperApiItemToModel(p) {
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
        // 删除资料文件夹只隐藏左侧节点，题目与来源资料仍保留
        folderHidden: Boolean(p.folder_hidden),
        createdAt: new Date(p.created_at || Date.now()),
        latestPublishedAt: p.latest_published_at || null,
        createdStr: (p.created_at || '').slice(0, 10),
        counts: p.counts || {}
      };
    }

    let lastSyncedRevisions = null;
    let externalSyncInFlight = false;
    let externalSyncTimer = 0;
    const EXTERNAL_SYNC_POLL_MS = 12000;

    function isEagleEditingBusy() {
      if (typeof document === 'undefined') return false;
      if (document.getElementById('unifiedEditorDialog')?.open || document.getElementById('answerEditorDialog')?.open) {
        return true;
      }
      if (document.querySelector('#folderTreeContainer input')) return true;
      if (typeof window !== 'undefined' && window.__eagleDragPayload) return true;
      return false;
    }

    async function fetchSyncRevision() {
      if (typeof fetch !== 'function') return null;
      const res = await fetch(`${API_BASE}/api/sync/revision`, {
        headers: { 'X-QB-Request': '1', 'Referer': window.location.href },
        cache: 'no-store'
      });
      if (!res.ok) return null;
      const data = await res.json().catch(() => null);
      return (data && typeof data === 'object' && data.combined) ? data : null;
    }

    async function captureSyncRevisionBaseline() {
      try {
        const snap = await fetchSyncRevision();
        if (snap) lastSyncedRevisions = snap;
      } catch (_) {}
    }

    async function reloadEagleDataSilently({
      reloadPapers = true,
      reloadLibrary = true,
      reloadTags = false,
      reloadFolders = false
    } = {}) {
      if (typeof fetch !== 'function') return false;
      const headers = { 'X-QB-Request': '1', 'Referer': window.location.href };
      try {
        const [foldersDone, papersRes, libSilentRes, tagsDone] = await Promise.all([
          (reloadFolders && (typeof foldersHaveUnsyncedLocalEdits !== 'function' || !foldersHaveUnsyncedLocalEdits()))
            ? loadFoldersFromServer({ rerender: false })
            : Promise.resolve(false),
          reloadPapers
            ? fetch(`${API_BASE}/api/papers?archived=1&slim=1`, { headers, cache: 'no-store' })
            : Promise.resolve(null),
          reloadLibrary
            ? fetch(`${API_BASE}/api/library?bulk=1&limit=${LIBRARY_FIRST_BATCH}&offset=0&slim=1&sort=display`, { headers, cache: 'no-store' })
            : Promise.resolve(null),
          reloadTags ? reloadTagCatalogue() : Promise.resolve(null)
        ]);
        void foldersDone;
        void tagsDone;

        if (papersRes) {
          if (!papersRes.ok) return false;
          const papersJson = await papersRes.json().catch(() => null);
          if (papersJson && Array.isArray(papersJson.papers)) {
            papersData = papersJson.papers.map(mapPaperApiItemToModel);
          }
        }

        const position = typeof readQuestionPosition === 'function' ? readQuestionPosition() : null;
        if (libSilentRes) {
          if (!libSilentRes.ok) return false;
          const firstData = await libSilentRes.json().catch(() => null);
          if (!firstData || !Array.isArray(firstData.items)) return false;
          const firstRawItems = [...firstData.items];
          const totalCount = firstData.total || firstRawItems.length;
          const realItems = firstRawItems.map((item, idx) => convertLibraryListItem(item, idx));
          await backfillAiAnswersFromJobs(realItems);

          libraryLoadGeneration += 1;
          const gen = libraryLoadGeneration;
          libraryTotalCount = totalCount;
          libraryBackgroundPending = totalCount > firstRawItems.length;
          libraryLoadIncomplete = null;
          libraryBackgroundOffset = firstRawItems.length;
          libraryOnDemandMode = false;
          libraryOnDemandLoading = false;
          resetServerLibrarySearchState();

          questionsData.length = 0;
          loadedSourceQuestionIds.clear();
          firstRawItems.forEach(it => {
            if (it.draft_id) loadedSourceQuestionIds.add(String(it.draft_id));
          });
          questionsData.push(...realItems);

          if (!libraryBackgroundPending) {
            const validIds = new Set(questionsData.map(q => String(q.id)));
            for (const sid of Array.from(selectedQuestionIds)) {
              if (!validIds.has(String(sid))) selectedQuestionIds.delete(sid);
            }
            if (!currentActiveQuestionId || !validIds.has(String(currentActiveQuestionId))) {
              currentActiveQuestionId = questionsData[0]?.id || null;
            }
          }

          if (position && libraryBackgroundPending && typeof fetchMissingLibraryQuestionsByIds === 'function') {
            await fetchMissingLibraryQuestionsByIds([
              position.active,
              position.anchor?.questionId,
              position.next,
              position.previous
            ].filter(Boolean));
          }
          if (totalCount > firstRawItems.length && gen === libraryLoadGeneration) {
            loadRemainingLibraryItems(gen, totalCount, firstRawItems.length);
          }
        }

        updateSmartFolderCounts();
        updateFavoritesBadge();
        if (typeof refreshLibraryTrashSummary === 'function') {
          await refreshLibraryTrashSummary();
        }
        sortAndRenderPapers(currentPaperSort);
        if (reloadLibrary && typeof ensureFolderNodeQuestionsLoaded === 'function') {
          const activeNode = folderTreeState?.activeId ? folderNodeRegistry.get(folderTreeState.activeId) : null;
          const activeSpec = (activeNode && typeof buildFolderNodeFilterSpec === 'function')
            ? buildFolderNodeFilterSpec(activeNode)
            : buildFolderSpecFromFilter(filterState);
          if (activeSpec) {
            folderNodeLoading = true;
            try {
              await ensureFolderNodeQuestionsLoaded(activeNode, activeSpec);
              if (activeNode && (activeNode.type === 'bookchapter' || activeNode.type === 'booksection') && typeof assignTextbookChapters === 'function') {
                assignTextbookChapters();
              }
            } finally {
              folderNodeLoading = false;
            }
          }
        }
        if (filterState.folderType === 'trash' && typeof renderRecycleBinPanel === 'function') {
          if (typeof refreshLibraryTrash === 'function') await refreshLibraryTrash();
          renderRecycleBinPanel();
        } else {
          applyFilters({ preserveQuestionPosition: true });
        }
        renderInlineActiveChips();
        syncFilterDropdownStates();
        renderRightInspector();
        renderFolderTree();
        if (position && typeof resumeQuestionPosition === 'function') {
          resumeQuestionPosition(position);
        }
        return true;
      } catch (err) {
        console.warn('Silent reload failed:', err);
        return false;
      }
    }

    async function checkEagleExternalSync({ force = false } = {}) {
      if (externalSyncInFlight) return false;
      if (!force && typeof document !== 'undefined' && document.hidden) return false;
      if (typeof fetch !== 'function') return false;
      externalSyncInFlight = true;
      try {
        const next = await fetchSyncRevision();
        if (!next) return false;
        if (!lastSyncedRevisions) {
          lastSyncedRevisions = next;
          return false;
        }
        const papersChanged = next.papers !== lastSyncedRevisions.papers;
        const libraryChanged = next.library !== lastSyncedRevisions.library;
        const foldersChanged = next.folders !== lastSyncedRevisions.folders;
        const tagsChanged = next.tags !== lastSyncedRevisions.tags;
        if (!papersChanged && !libraryChanged && !foldersChanged && !tagsChanged) {
          return false;
        }
        if (isEagleEditingBusy()) return false;
        const canReloadFolders = foldersChanged
          && (typeof foldersHaveUnsyncedLocalEdits !== 'function' || !foldersHaveUnsyncedLocalEdits());
        if (!papersChanged && !libraryChanged && !tagsChanged && !canReloadFolders) {
          return false;
        }
        const ok = await reloadEagleDataSilently({
          reloadPapers: papersChanged || libraryChanged,
          reloadLibrary: libraryChanged,
          reloadTags: tagsChanged,
          reloadFolders: canReloadFolders
        });
        if (ok) {
          lastSyncedRevisions = {
            ...next,
            folders: canReloadFolders ? next.folders : lastSyncedRevisions.folders
          };
          return true;
        }
        return false;
      } catch (_) {
        return false;
      } finally {
        externalSyncInFlight = false;
      }
    }

    async function loadRealData(options = {}) {
      const deferRender = Boolean(options && options.deferRender);
      // 从白板等页面返回、且 NavReturn 快照还没被消费时，先别让整库后台预取抢资源。
      const deferBackgroundPrefetch = Boolean(options && options.deferBackgroundPrefetch)
        || Boolean(window.NavReturn && window.NavReturn.peekViewState && window.NavReturn.peekViewState('eagle'));
      const sentinel = document.getElementById('chunkSentinel');
      if (sentinel) sentinel.innerText = '正在载入题库数据与入库项目...';

      try {
        const pending = window.eagleFirstReads;
        delete window.eagleFirstReads;
        const firstRead = async (url, options) => (await pending?.get(url)) || fetch(url, options);
        const [papersRes, tagsRes, libFirstRes] = await Promise.all([
          // 题库要看全部来源卷：录入页「归档」只是藏进录入列表，不等于从题库撤题。
          // slim=1：侧栏只要 id/名称/总题数/已入库数，别把每份资料的结构、页表和
          // 逐卡判定算一遍传过来（509 题的教材一份就够首屏卡半秒）。
          firstRead(`${API_BASE}/api/papers?archived=1&slim=1`, {
            headers: { 'X-QB-Request': '1', 'Referer': window.location.href },
            cache: 'no-store'
          }),
          firstRead(`${API_BASE}/api/library/tags`, {
            headers: { 'X-QB-Request': '1', 'Referer': window.location.href },
            cache: 'no-store'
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
          firstRead(`${API_BASE}/api/library?bulk=1&limit=${LIBRARY_FIRST_BATCH}&offset=0&slim=1&sort=display`, {
            headers: { 'X-QB-Request': '1', 'Referer': window.location.href },
            cache: 'no-store'
          }),
          loadFoldersFromServer({ rerender: false }),
          refreshLibraryTrashSummary()
        ]);
        void loadPersonalTagGroups();

        // 1. 处理入库项目 (Papers)
        if (papersRes.ok) {
          const papersJson = await papersRes.json();
          if (papersJson && Array.isArray(papersJson.papers)) {
            papersData = papersJson.papers.map(mapPaperApiItemToModel);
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
          if (!deferRender) currentActiveQuestionId = questionsData[0]?.id || null;
          void migrateLocalQuestionAnnotations();

          // 把后台跑完的答案任务结果（job.result）回填成 AI 初稿，
          // 这样刷新页面也能看到「⚡ AI 解析」草稿，而不是一片空白。
          await backfillAiAnswersFromJobs(realItems);

          updateSmartFolderCounts();
          updateFavoritesBadge();
          // 录入归档 ≠ 题库下架：已入库题必须继续留在题库，不能按 archived 试卷剔掉。
          libraryFilterSignature = JSON.stringify(filterState);
          if (!deferRender) {
            applyFilters();
            renderInlineActiveChips();
            syncFilterDropdownStates();
            renderRightInspector();
            renderFolderTree();
          }

          // 剩下的题目后台补拉。首屏不等它 —— 用户已经能看题、能筛选了。
          // 从白板返回时要先恢复当前目录/滚动位置：整库 prefetch 会和目录题请求抢
          // 同一个后端进程和主线程，等恢复完成后再空闲补拉。
          if (totalCount > firstRawItems.length) {
            if (deferBackgroundPrefetch) {
              libraryBackgroundOffset = firstRawItems.length;
            } else {
              loadRemainingLibraryItems(libraryLoadGeneration, totalCount, firstRawItems.length);
            }
          }
          void syncLegacyRecentViewsToServer();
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
      const existingById = new Map(questionsData.map(q => [String(q.id), q]));
      const inserted = [];
      realItems.forEach(item => {
        const key = String(item.id);
        const prev = existingById.get(key);
        if (prev) {
          if ((item.lastViewedMs || 0) > (prev.lastViewedMs || 0)) {
            prev.lastViewedAt = item.lastViewedAt;
            prev.lastViewedMs = item.lastViewedMs;
          }
          if ((item.viewCount || 0) > (prev.viewCount || 0)) {
            prev.viewCount = item.viewCount;
          }
          if (item.onenote && typeof questionOneNoteActivityMs === 'function') {
            if (questionOneNoteActivityMs(item) >= questionOneNoteActivityMs(prev)) {
              prev.onenote = item.onenote;
            }
          }
          return;
        }
        existingById.set(key, item);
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
      if (serverSearchAbortController) {
        serverSearchAbortController.abort();
        serverSearchAbortController = null;
      }
      serverSearchToken += 1;
      serverSearchActive = false;
      serverSearchTotal = 0;
      serverSearchNextOffset = null;
      serverSearchItems = [];
      serverSearchEngine = '';
      serverSearchLoading = false;
      serverSearchError = false;
      serverSearchRequestSignature = '';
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
      if (filterState.smartFilter === 'recent') {
        p.set('viewed', resolveRecentWindowKey(filterState.recentWindow));
        if (filterState.recentOnlyOneNote) p.set('viewed_source', 'onenote');
      }
      return p;
    }

    function hasClientOnlyLibraryFilters(spec) {
      const s = spec || filterState || {};
      if (s.smartFilter && s.smartFilter !== 'recent' && s.smartFilter !== 'random') return true;
      if (s.userFolderId) return true;
      if (Array.isArray(s.folderPaperIds) && s.folderPaperIds.length > 1) return true;
      if (Array.isArray(s.folderTagIds) && s.folderTagIds.length > 0) return true;
      if (Array.isArray(s.folderSections) && s.folderSections.length > 0) return true;
      if (s.chapter) return true;
      if (Array.isArray(s.difficultyStars) && s.difficultyStars.length > 0) return true;
      if (s.difficultyMinStar) return true;
      if (s.hasOneNote) return true;
      if (s.datePreset || s.dateFrom || s.dateTo) return true;
      return false;
    }

    function isClientOnlyLibrarySort(spec) {
      const s = spec || filterState || {};
      return (
        s.smartFilter === 'random' ||
        s.sortBy === 'difficulty' ||
        s.sortBy === 'year' ||
        s.sortBy === 'published_asc'
      );
    }

    function resolveServerSearchSortParam() {
      if (filterState.smartFilter === 'recent') {
        const recentOlder = parseRecentWindowSpec(resolveRecentWindowKey(filterState.recentWindow)).mode === 'older';
        return filterState.recentOnlyOneNote
          ? (recentOlder ? 'onenote_asc' : 'onenote_desc')
          : (recentOlder ? 'viewed_asc' : 'viewed_desc');
      }
      if (filterState.sortBy === 'original') return 'source';
      if (filterState.sortBy === 'published_desc') return 'recent';
      if (filterState.sortBy === 'viewed_desc') return 'viewed_desc';
      if (filterState.sortBy === 'tagged_desc') return 'tagged_desc';
      if (filterState.sortBy === 'tagged_asc') return 'tagged_asc';
      return 'display';
    }

    function scheduleServerLibrarySearch(keyword, { delay = 160 } = {}) {
      const q = String(keyword || '').trim();
      if (!q) return;
      if (serverSearchDebounceTimer) clearTimeout(serverSearchDebounceTimer);
      if (serverSearchAbortController) {
        serverSearchAbortController.abort();
        serverSearchAbortController = null;
        serverSearchToken += 1;
      }
      const sortKey = typeof resolveServerSearchSortParam === 'function' ? resolveServerSearchSortParam() : '';
      serverSearchRequestSignature = (sortKey ? `${sortKey}|` : '') + buildServerLibraryFilterParams(q).toString();
      serverSearchError = false;
      serverSearchLoading = true;
      serverSearchDebounceTimer = setTimeout(() => {
        serverSearchDebounceTimer = null;
        void runServerLibrarySearch(q);
      }, delay);
    }

    function maybeScheduleServerSearch() {
      if (filterState.folderType === 'trash' || filterState.smartFilter === 'onenote_timeline') return;
      const q = String(filterState.keyword || '').trim();
      if (!q) return;
      const sortKey = typeof resolveServerSearchSortParam === 'function' ? resolveServerSearchSortParam() : '';
      const signature = (sortKey ? `${sortKey}|` : '') + buildServerLibraryFilterParams(q).toString();
      if (serverSearchError && serverSearchRequestSignature === signature) return;
      const needFullSet =
        (typeof hasClientOnlyLibraryFilters === 'function' && hasClientOnlyLibraryFilters(filterState)) ||
        (typeof isClientOnlyLibrarySort === 'function' && isClientOnlyLibrarySort(filterState));
      if (
        serverSearchRequestSignature === signature &&
        (serverSearchLoading || (serverSearchActive && (!needFullSet || serverSearchNextOffset === null)))
      ) {
        return;
      }
      scheduleServerLibrarySearch(q);
    }

    function retryServerLibrarySearch() {
      const q = String(filterState.keyword || '').trim();
      if (!q) return;
      serverSearchError = false;
      serverSearchRequestSignature = '';
      void runServerLibrarySearch(q);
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
      const params = buildServerLibraryFilterParams(q);
      const extra = params.toString();
      const sortParam = resolveServerSearchSortParam();
      const signature = `${sortParam}|${extra}`;
      if (!append) {
        if (serverSearchDebounceTimer) {
          clearTimeout(serverSearchDebounceTimer);
          serverSearchDebounceTimer = null;
        }
        if (serverSearchAbortController) serverSearchAbortController.abort();
        serverSearchRequestSignature = signature;
        serverSearchError = false;
      }
      const controller = typeof AbortController === 'function' ? new AbortController() : null;
      serverSearchAbortController = controller;
      serverSearchLoading = true;
      try {
        const url = sortParam === 'display'
          ? `${API_BASE}/api/library?bulk=1&limit=200&offset=${offset}&slim=1&sort=display${extra ? '&' + extra : ''}`
          : `${API_BASE}/api/library?sort=${sortParam}&bulk=1&limit=200&offset=${offset}&slim=1${extra ? '&' + extra : ''}`;
        const res = await fetch(url, {
          headers: { 'X-QB-Request': '1', 'Referer': window.location.href },
          signal: controller ? controller.signal : undefined,
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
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
        serverSearchError = false;
        serverSearchTotal = Number(data.total) || serverSearchItems.length;
        serverSearchNextOffset = data.has_more ? data.next_offset : null;
        serverSearchEngine = data.search_engine || '';
        serverSearchRequestSignature = signature;

        // 当叠加了客户端独有筛选（用户夹/收藏/难度/日期等）或前端独有排序且命中超过一页时，
        // 拉一次轻量 ids_only=1 拿到全库 FTS 精确命中集与本地内存对齐，避免 200 条分页截断造成漏题与假空态。
        if (!append && data.has_more && (hasClientOnlyLibraryFilters(filterState) || isClientOnlyLibrarySort(filterState))) {
          try {
            const idsUrl = `${API_BASE}/api/library?ids_only=1${extra ? '&' + extra : ''}`;
            const idsRes = await fetch(idsUrl, {
              headers: { 'X-QB-Request': '1', 'Referer': window.location.href },
              signal: controller ? controller.signal : undefined,
            });
            if (idsRes.ok) {
              const idsData = await idsRes.json();
              if (token !== serverSearchToken || filterState.keyword.trim() !== q) return;
              const matchedIds = Array.isArray(idsData.ids) ? idsData.ids.map(String) : [];
              if (matchedIds.length) {
                const byId = new Map(serverSearchItems.map(x => [String(x.id), x]));
                const localById = new Map(questionsData.map(x => [String(x.id), x]));
                const missingIds = [];
                matchedIds.forEach(id => {
                  if (byId.has(id)) return;
                  const local = localById.get(id);
                  if (local) {
                    byId.set(id, local);
                    serverSearchItems.push(local);
                  } else {
                    missingIds.push(id);
                  }
                });
                // 若当前有集合型客户端筛选（用户文件夹/收藏），仅补拉交集里尚未加载到内存的题目。
                if (missingIds.length && typeof fetchMissingLibraryQuestionsByIds === 'function') {
                  let narrowedMissing = missingIds;
                  if (filterState.userFolderId) {
                    const memberSet = collectUserFolderQuestionIds(filterState.userFolderId);
                    narrowedMissing = narrowedMissing.filter(id => memberSet.has(id));
                  }
                  if (filterState.smartFilter === 'favorites') {
                    narrowedMissing = narrowedMissing.filter(id => favoritesSet.has(id));
                  }
                  if (narrowedMissing.length > 0 && narrowedMissing.length <= 500) {
                    await fetchMissingLibraryQuestionsByIds(narrowedMissing);
                    if (token !== serverSearchToken || filterState.keyword.trim() !== q) return;
                    const refreshedById = new Map(questionsData.map(x => [String(x.id), x]));
                    narrowedMissing.forEach(id => {
                      if (!byId.has(id) && refreshedById.has(id)) {
                        const item = refreshedById.get(id);
                        byId.set(id, item);
                        serverSearchItems.push(item);
                      }
                    });
                  }
                  if (narrowedMissing.length <= 500 && (filterState.userFolderId || filterState.smartFilter === 'favorites')) {
                    serverSearchNextOffset = null;
                  }
                }
                if (!missingIds.length) {
                  serverSearchNextOffset = null;
                }
              }
            }
          } catch (idsErr) {
            if (idsErr && idsErr.name === 'AbortError') return;
            console.warn('Server search ids_only enrichment skipped:', idsErr);
          }
        }

        serverSearchLoading = false;
        void backfillAiAnswersFromJobs(converted);

        if (append) {
          filteredQuestions = computeFilteredQuestions();
          renderedQuestionCount = filteredQuestions.length;
          if (typeof eagleVirtualList !== 'undefined') {
            eagleVirtualList.setItems(filteredQuestions, currentViewMode, {
              resetScroll: false,
              forceRemount: false,
            });
          }
          const countEl = document.getElementById('matchedQuestionCount');
          if (countEl) countEl.innerText = String(libraryEffectiveTotal());
          updateChunkSentinelStatus();
          updateBatchActionBar();
        } else {
          applyFilters();
        }
      } catch (err) {
        if (err && err.name === 'AbortError') return;
        console.warn('Server FTS search failed:', err);
        if (token === serverSearchToken) {
          serverSearchLoading = false;
          if (append) {
            showToast('加载更多失败，请稍后重试', 'error');
            return;
          }
          serverSearchActive = true;
          serverSearchError = true;
          serverSearchItems = [];
          serverSearchTotal = 0;
          serverSearchNextOffset = null;
          serverSearchEngine = '';
          // 记录失败签名以防止 applyFilters 触发无限自动重试；点「重试」按钮或改筛选/关键词会立刻重查。
          serverSearchRequestSignature = signature;
          showToast('搜索失败，请稍后重试', 'error');
          applyFilters();
        }
      } finally {
        if (token === serverSearchToken && serverSearchAbortController === controller) {
          serverSearchAbortController = null;
          serverSearchLoading = false;
        }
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
        if (serverSearchError) {
          sentinel.innerHTML = '<div class="inline-flex items-center gap-2 text-xs text-rose-600"><span>搜索失败，请稍后重试</span><button type="button" onclick="retryServerLibrarySearch()" class="px-2 py-0.5 rounded bg-rose-50 text-rose-700 border border-rose-200 hover:bg-rose-100 cursor-pointer font-medium">重试</button></div>';
          return;
        }
        const clientNarrowed = hasClientOnlyLibraryFilters(filterState);
        const totalLabel = clientNarrowed
          ? (serverSearchNextOffset !== null
            ? `已筛选 <strong>${filteredQuestions.length}</strong> 题（关键词共 ${serverSearchTotal} 题）`
            : `找到 <strong>${filteredQuestions.length}</strong> 题`)
          : `找到 <strong>${serverSearchTotal}</strong> 题${serverSearchNextOffset !== null ? `，已显示 ${filteredQuestions.length} 题` : ''}`;
        sentinel.innerHTML = `<div class="inline-flex items-center gap-2 text-xs text-slate-500"><span>${totalLabel}</span>${serverSearchNextOffset !== null ? '<button type="button" onclick="loadMoreServerSearchResults()" class="px-2 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200 hover:bg-emerald-100 cursor-pointer font-medium">加载更多</button>' : ''}</div>`;
        return;
      }
      if (folderNodeLoading) {
        const expected = getActiveFolderExpectedCount();
        sentinel.innerText = expected > 0
          ? `正在载入当前目录试题… (${renderedQuestionCount} / ${Math.max(renderedQuestionCount, expected)})`
          : '正在载入当前目录试题…';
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
        applyFilters({ preserveQuestionPosition: true });
      } else {
        filteredQuestions = computeFilteredQuestions();
        const countEl = document.getElementById('matchedQuestionCount');
        if (countEl) countEl.innerText = filteredQuestions.length;
        renderedQuestionCount = filteredQuestions.length;
        if (typeof eagleVirtualList !== 'undefined') {
          eagleVirtualList.setItems(filteredQuestions, currentViewMode, { resetScroll: false, forceRemount: false });
        }
      }
      updateSmartFolderCounts();
      updateFavoritesBadge();
      updateRecentViewBadges();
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

    /** 列表对外报的总题数：后台补拉或目录补拉没完时先报预期口径，免得数字先闪成 1。 */
    function libraryEffectiveTotal() {
      if (serverSearchActive && filterState.keyword.trim()) {
        return hasClientOnlyLibraryFilters(filterState)
          ? filteredQuestions.length
          : Math.max(filteredQuestions.length, serverSearchTotal);
      }
      const pristine = JSON.stringify(filterState) === libraryFilterSignature;
      const base = (libraryBackgroundPending && pristine) ? libraryTotalCount : filteredQuestions.length;
      if ((typeof folderNodeLoading !== 'undefined' && folderNodeLoading) || libraryBackgroundPending) {
        const expected = typeof getActiveFolderExpectedCount === 'function' ? getActiveFolderExpectedCount() : 0;
        if (expected > base) return expected;
      }
      return base;
    }

    const folderReadingPositions = new Map();

    function readQuestionPosition() {
      const list = document.getElementById('questionListContainer');
      if (!list || list.classList.contains('hidden') || !filteredQuestions.length) return null;
      const anchor = captureQuestionListScroll(list);
      const index = filteredQuestions.findIndex(q => q.id === currentActiveQuestionId);
      const next = filteredQuestions[index + 1]?.id;
      const previous = filteredQuestions[index - 1]?.id;
      return { anchor, active: currentActiveQuestionId, next, previous, index };
    }

    function resumeQuestionPosition(position) {
      if (!position || !filteredQuestions.length) return;
      const list = document.getElementById('questionListContainer');
      if (!list || list.classList.contains('hidden')) return;
      const ids = new Set(filteredQuestions.map(q => q.id));
      currentActiveQuestionId = [position.active, position.next, position.previous].find(id => ids.has(id))
        || filteredQuestions[Math.min(Math.max(position.index, 0), filteredQuestions.length - 1)].id;
      const anchor = { ...position.anchor };
      if (anchor.questionId && !ids.has(anchor.questionId)) anchor.questionId = currentActiveQuestionId;
      restoreQuestionListScroll(list, anchor);
      focusQuestion(currentActiveQuestionId, { trackRecent: false });
    }

    async function loadInitialLibraryData() {
      const savedNavView = window.NavReturn?.consumeViewState ? window.NavReturn.consumeViewState('eagle') : null;
      const position = savedNavView ? null : readQuestionPosition();
      const folder = folderTreeState.activeId;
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
      void captureSyncRevisionBaseline();
      if (!externalSyncTimer) {
        externalSyncTimer = setInterval(() => {
          if (!document.hidden) void checkEagleExternalSync();
        }, EXTERNAL_SYNC_POLL_MS);
      }
      if (savedNavView) {
        if ((libraryBackgroundPending || libraryOnDemandMode) && savedNavView.activeQuestionId) {
          await fetchMissingLibraryQuestionsByIds([savedNavView.activeQuestionId]);
        }
        restoreEagleViewSnapshot(savedNavView);
      } else if (position && folder === folderTreeState.activeId) {
        if (libraryBackgroundPending || libraryOnDemandMode) {
          await fetchMissingLibraryQuestionsByIds([position.active, position.anchor.questionId, position.next, position.previous]);
          applyFilters();
        }
        if (folder === folderTreeState.activeId) resumeQuestionPosition(position);
      }
    }
    window.loadInitialLibraryData = loadInitialLibraryData;

    /**
     * 自适应选项排版引擎 (解决选项公式不美观、拉扯过宽、5 选项单行与自定义列数问题)
     */
    function renderAdaptiveOptionsHtml(options, optionFiguresMap, qNum, qid = '') {
      const optKeysSet = new Set();
      if (options && typeof options === 'object') {
        Object.keys(options).forEach(k => {
          if (k && k.trim()) optKeysSet.add(k.trim().toUpperCase());
        });
      }
      if (optionFiguresMap && typeof optionFiguresMap === 'object') {
        Object.keys(optionFiguresMap).forEach(k => {
          if (k && k.trim()) optKeysSet.add(k.trim().toUpperCase());
        });
      }
      const readOptionText = (k) => {
        if (!options || typeof options !== 'object') return '';
        const val = options[k] ?? options[k.toLowerCase()];
        return val === null || val === undefined ? '' : String(val);
      };
      const hasOptionText = (k) => readOptionText(k).trim().length > 0;
      const hasOptionFig = (k) => Boolean(optionFiguresMap && optionFiguresMap[k] && (optionFiguresMap[k].url || optionFiguresMap[k].file));
      // #119: 统一过滤既无非空文本又无配图的残留空键，使列数计算与渲染口径完全一致。
      const sortedKeys = Array.from(optKeysSet)
        .filter(k => hasOptionText(k) || hasOptionFig(k))
        .sort();
      const hasFigures = sortedKeys.some(k => hasOptionFig(k));
      const preferredLayout = typeof readEagleOptionLayoutFor === 'function' ? readEagleOptionLayoutFor(qid) : 'auto';

      if (sortedKeys.length === 0) return '';

      // 情况 A: 选项包含图片配图 -> 支持 1~5 列自适应及自定义排列
      if (hasFigures) {
        const n = sortedKeys.length;
        let imgCols = n === 5 ? 5 : (n === 3 || n === 6 ? 3 : (n >= 4 ? 4 : Math.max(1, n)));
        if (preferredLayout === 'vertical') imgCols = 1;
        else if (preferredLayout === 'two') imgCols = Math.min(2, n);
        else if (preferredLayout === 'four') imgCols = Math.min(4, n);
        else if (preferredLayout === 'single_row') imgCols = Math.min(5, n);
        const optionCards = sortedKeys.map(k => {
          const optText = readOptionText(k);
          const fig = optionFiguresMap[k];
          const imgUrl = fig ? ((fig.url && fig.url.startsWith('/') && API_BASE) ? (API_BASE + fig.url) : (fig.url || fig.file || '')) : '';
          const figCaption = fig && typeof fig.caption === 'string' ? fig.caption.trim() : '';

          return `
            <div data-eagle-saved-field="${escapeHtml(k)}" class="eagle-image-option group/opt flex flex-col rounded-lg border border-slate-200/90 bg-white p-2.5 transition-all duration-150 hover:border-emerald-400 hover:shadow-xs">
              <div class="flex items-start gap-2 mb-1.5">
                <span class="inline-flex items-center justify-center w-5 h-5 rounded-full bg-slate-100 text-slate-800 font-bold text-xs shrink-0 group-hover/opt:bg-emerald-100 group-hover/opt:text-emerald-800 transition-colors">${escapeHtml(k)}</span>
                ${optText ? `<div class="text-xs text-slate-800 font-serif leading-relaxed flex-1">${escapeHtml(optText)}</div>` : ''}
              </div>
              ${imgUrl ? `
                <button type="button" class="eagle-option-image-frame" data-eagle-option-preview aria-label="放大查看选项 ${escapeHtml(k)} 配图">
                  <img 
                    src="${escapeHtml(imgUrl)}"
                    alt="选项 ${escapeHtml(k)} 配图"
                    loading="lazy"
                    decoding="async"
                    class="eagle-option-image"
                  />
                </button>
                ${figCaption ? `<div class="eagle-q-figure-caption">${escapeHtml(figCaption)}</div>` : ''}
              ` : ''}
            </div>
          `;
        }).join('');

        return `<div class="eagle-image-options"><div class="eagle-image-options-grid" data-cols="${imgCols}">${optionCards}</div></div>`;
      }

      // 情况 B: 纯文字与数学公式选项 -> 统一复用 QBRender.optionColumns 并支持 5 选项 1×5 与自定义列数
      const normalizedOptObj = {};
      sortedKeys.forEach(k => {
        normalizedOptObj[k] = readOptionText(k);
      });
      let cols = 2;
      if (typeof window !== 'undefined' && window.QBRender && typeof window.QBRender.optionColumns === 'function') {
        cols = window.QBRender.optionColumns(normalizedOptObj, [], undefined, preferredLayout);
      } else {
        const n = sortedKeys.length;
        const maxOptLen = Math.max(0, ...sortedKeys.map(k => normalizedOptObj[k].replace(/\$|\\dfrac|\\frac|\\sqrt|\{|\}/g, '').length));
        if (preferredLayout === 'vertical') cols = 1;
        else if (preferredLayout === 'two') cols = Math.min(2, n);
        else if (preferredLayout === 'four') cols = Math.min(4, n);
        else if (preferredLayout === 'single_row') cols = Math.min(5, n);
        else if (maxOptLen <= 10) {
          if (n === 5) cols = 5;
          else if (n === 4 || n >= 7) cols = 4;
          else if (n === 3 || n === 6) cols = 3;
          else cols = Math.min(2, n);
        } else if (maxOptLen > 26) {
          cols = 1;
        }
      }
      cols = Math.max(1, Math.min(5, sortedKeys.length, Number(cols) || 2));

      const optRows = sortedKeys.map(k => {
        const optText = normalizedOptObj[k] || '';
        return `
          <div data-eagle-saved-field="${escapeHtml(k)}" class="flex items-baseline gap-2 py-0.5 min-w-0">
            <span class="font-bold text-slate-800 font-sans text-xs shrink-0">${escapeHtml(k)}.</span>
            <span class="text-slate-800 font-serif text-xs sm:text-sm leading-relaxed flex-1">${escapeHtml(optText)}</span>
          </div>
        `;
      }).join('');

      return `
        <div class="eagle-opts-wrap mt-3 pt-2">
          <div class="eagle-opts-grid text-xs text-slate-800" data-cols="${cols}">
            ${optRows}
          </div>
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
      try {
        localStorage.setItem('paper_section_collapsed', isPaperSectionCollapsed ? 'true' : 'false');
      } catch (_) {}
      updatePaperSectionCollapseUI();
    }

    function handlePaperSearchInput(val) {
      paperSearchKeyword = (val || '').trim().toLowerCase();
      sortAndRenderPapers(currentPaperSort);
    }

    // 社区题包：先选文件夹，再确认附带内容。
    async function exportCommunityPack(paperId) {
      if (!paperId || typeof fetch !== 'function') return;
      const headers = { 'Content-Type': 'application/json', 'X-QB-Request': '1', 'Referer': window.location.href };
      try {
        const picked = await fetch(`${API_BASE}/api/backup/choose-directory`, { method: 'POST', headers, body: '{}' });
        const pickedBody = await picked.json().catch(() => ({}));
        if (!picked.ok) throw new Error(pickedBody.error || '没能打开文件夹选择窗口。');
        if (pickedBody.cancelled || !pickedBody.directory) return;
        const choices = await chooseCommunityFields(API_BASE, {paper_ids: [paperId]}, {exportOnly: true});
        if (!choices) return;
        showToast('正在打社区题包…', 'info');
        const res = await fetch(`${API_BASE}/api/backup/community-export`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ directory: pickedBody.directory, paper_ids: [paperId], ...choices })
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

    function openMultiFolderContextMenu(e, selectedIds) {
      if (e) {
        e.preventDefault();
        e.stopPropagation();
      }
      const ids = Array.from(new Set((Array.isArray(selectedIds) ? selectedIds : []).map(String).filter(Boolean)));
      if (!ids.length) return;
      const menuEl = document.getElementById('eagleContextMenu');
      if (!menuEl) return;

      const ufIds = [];
      const csIds = [];
      const docIds = [];
      ids.forEach(id => {
        if (id.startsWith('userfolder:')) ufIds.push(id.slice('userfolder:'.length));
        else if (id.startsWith('custom:')) csIds.push(id.slice('custom:'.length));
        else if (id.startsWith('paper:') || id.startsWith('book:')) docIds.push(id);
      });
      const canMoveUnified = (ufIds.length + docIds.length) === ids.length && (ufIds.length + docIds.length) > 0;
      const canMoveCustom = csIds.length === ids.length && csIds.length > 0;

      const wbMenuEnabled = typeof isEaglePluginEnabled !== 'function' || isEaglePluginEnabled('tiyouju-whiteboard', true);
      let menuHtml = treeMenuHeader(`已选 ${ids.length} 项`);
      menuHtml += '<div class="space-y-0.5">';
      menuHtml += treeMenuItem('basket', '加入试题篮', 'addFolderNodesToBasket(getSelectedFolderNodeIds()); hideEagleContextMenu();');
      if (wbMenuEnabled) {
        menuHtml += treeMenuItem('whiteboard', '去白板做题', 'hideEagleContextMenu(); openFolderNodesWhiteboard(getSelectedFolderNodeIds());');
      }
      if (canMoveUnified || canMoveCustom) {
        menuHtml += treeMenuItem('move', '移动到...', 'openFolderPickerForMultiMove();');
      }
      if (ufIds.length >= 2 && ufIds.length === ids.length) {
        menuHtml += treeMenuItem('merge', '合并文件夹', 'mergeSelectedUserFolders(getSelectedFolderNodeIds()); hideEagleContextMenu();');
      }
      menuHtml += '</div>';
      menuHtml += treeMenuDivider();
      menuHtml += treeMenuItem('trash', '删除', 'confirmDeleteFolderNodes(getSelectedFolderNodeIds()); hideEagleContextMenu();', { danger: true, kbd: 'Del' });

      menuEl.innerHTML = menuHtml;
      positionEagleContextMenu(menuEl, e, 240, 260);
    }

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

      let menuHtml = '';
      if (targetPaper) {
        const parentKey = (targetPaper.materialType === 'book' ? 'book:' : 'paper:') + targetPaper.id;
        const safeParentKey = escapeInlineJsArg(parentKey);
        const safePaperId = escapeInlineJsArg(targetPaper.id);
        const isCustomBook = targetPaper.materialType === 'book' && typeof isCustomTreeDoc === 'function' && isCustomTreeDoc(targetPaper.id);
        const moreItems = [
          treeMenuItem('plus', '新建子夹', `createUserFolder('${safeParentKey}')`),
          treeMenuItem('move', '移动到...', `openFolderPickerForMove('doc', '${safeParentKey}')`),
          treeMenuItem('convert', targetPaper.materialType === 'book' ? '转为试卷' : '转为教材', `togglePaperMaterialType('${safePaperId}'); hideEagleContextMenu();`)
        ];
        if (targetPaper.materialType === 'book') {
          moreItems.push(treeMenuItem(
            'tree',
            isCustomBook ? '自动章节' : '自定义目录',
            `toggleDocCustomTree('${safePaperId}'); hideEagleContextMenu();`
          ));
        }
        moreItems.push(
          treeMenuItem('cloud', '上传社区', `openCommunityPublishModal('${escapeInlineJsArg(targetPaper.id)}'); hideEagleContextMenu();`),
          treeMenuItem('export', '导出题包', `exportCommunityPack('${safePaperId}'); hideEagleContextMenu();`),
          treeMenuItem('copy', '复制名称', `copyPaperNameToClipboard('${safePaperId}'); hideEagleContextMenu();`),
          treeMenuItem('refresh', '刷新', 'refreshPapersData(); hideEagleContextMenu();')
        );
        const moreFlyout = eagleMenuFlyout({
          icon: 'more',
          title: '更多',
          itemsHtml: moreItems.join('')
        });
        const wbMenuEnabled = typeof isEaglePluginEnabled !== 'function' || isEaglePluginEnabled('tiyouju-whiteboard', true);
        const readerMenuEnabled = typeof isEaglePluginEnabled === 'function' && isEaglePluginEnabled('tiyouju-reader', false);
        menuHtml += treeMenuHeader(escapeHtml(targetPaper.name));
        menuHtml += '<div class="space-y-0.5">';
        menuHtml += treeMenuItem('basket', '加入试题篮', `addFolderNodesToBasket(['${safeParentKey}']); hideEagleContextMenu();`);
        if (readerMenuEnabled) {
          menuHtml += treeMenuItem('eye', '在资料阅读器中阅读', `navigateWithReturn('/reader?paper=${encodeURIComponent(String(targetPaper.id || ''))}'); hideEagleContextMenu();`);
        }
        if (wbMenuEnabled) {
          menuHtml += treeMenuItem('whiteboard', '去白板做题', `hideEagleContextMenu(); openFolderNodesWhiteboard(['${safeParentKey}']);`);
        }
        menuHtml += treeMenuItem('onenote', '去 OneNote 做题', `hideEagleContextMenu(); openFolderNodeOneNote('${safeParentKey}');`);
        menuHtml += treeMenuItem('eye', '查看原卷', `openOriginalPaperModal('${safePaperId}', 0, '${escapeInlineJsArg(escapeHtml(targetPaper.name))}'); hideEagleContextMenu();`);
        menuHtml += treeMenuItem('edit', '去录题页', `openPaperInIntake('${safePaperId}'); hideEagleContextMenu();`);
        menuHtml += treeMenuItem('rename', '重命名', `startRenamePaper('${safePaperId}'); hideEagleContextMenu();`, { kbd: 'F2' });
        menuHtml += folderDescendantMenu(parentKey);
        menuHtml += '</div>';
        menuHtml += treeMenuDivider();
        menuHtml += '<div class="space-y-0.5">';
        menuHtml += treeSortMenuBlock();
        menuHtml += moreFlyout;
        menuHtml += '</div>';
        menuHtml += treeMenuDivider();
        menuHtml += treeMenuItem('trash', '删除', `confirmDeletePaper('${safePaperId}'); hideEagleContextMenu();`, { danger: true, kbd: 'Del' });
      } else {
        menuHtml += treeSortMenuBlock();
        menuHtml += treeMenuDivider();
        menuHtml += treeMenuItem('refresh', '刷新', 'refreshPapersData(); hideEagleContextMenu();');
      }

      menuEl.innerHTML = menuHtml;
      positionEagleContextMenu(menuEl, e, 240, 280);
    }

    function hideEagleContextMenu() {
      const menuEl = document.getElementById('eagleContextMenu');
      if (menuEl) {
        menuEl.classList.add('hidden');
        menuEl.classList.remove('eagle-ctx-pop-down', 'eagle-ctx-pop-up');
      }
      setActiveContextMenuTrigger(null);
      activeContextMenuPaperId = null;
      activeContextMenuSortTargetId = null;
    }

    function isSupportedEagleImageFile(file) {
      return Boolean(file && (/^image\/(jpeg|png|webp)$/i.test(file.type || '') || /\.(jpe?g|png|webp)$/i.test(file.name || '')));
    }

    function extractEagleClipboardImages(clipboardData) {
      let raw = [];
      if (clipboardData && clipboardData.files && clipboardData.files.length) {
        raw = Array.from(clipboardData.files);
      } else if (clipboardData && clipboardData.items && clipboardData.items.length) {
        raw = Array.from(clipboardData.items)
          .filter(it => it && it.kind === 'file' && typeof it.getAsFile === 'function')
          .map(it => it.getAsFile())
          .filter(Boolean);
      }
      return raw.filter(isSupportedEagleImageFile);
    }

    function normalizeEagleScreenshotFiles(fileList) {
      const now = new Date();
      const pad2 = n => String(n).padStart(2, '0');
      const stamp = `${now.getFullYear()}${pad2(now.getMonth() + 1)}${pad2(now.getDate())}-${pad2(now.getHours())}${pad2(now.getMinutes())}${pad2(now.getSeconds())}`;
      let seq = 0;
      return Array.from(fileList || []).map(file => {
        const name = String(file?.name || '').trim();
        const isGeneric = !name || /^(image|clipboard|pasted-image)(?:\.(?:jpe?g|png|webp))?$/i.test(name);
        if (!isGeneric || typeof File !== 'function') return file;
        seq += 1;
        const fromName = name.match(/\.(jpe?g|png|webp)$/i)?.[1]?.toLowerCase();
        const subtype = String(file?.type || '').toLowerCase().split('/')[1];
        const ext = fromName ? (fromName === 'jpeg' ? 'jpg' : fromName)
          : (subtype === 'jpeg' ? 'jpg' : (['jpg', 'png', 'webp'].includes(subtype) ? subtype : 'png'));
        const nextName = `剪贴板截图-${stamp}${seq > 1 ? `-${seq}` : ''}.${ext}`;
        return new File([file], nextName, {
          type: file.type || `image/${ext === 'jpg' ? 'jpeg' : ext}`,
          lastModified: file.lastModified || now.getTime()
        });
      });
    }

    let eagleClipboardUploadResolve = null;

    function askEagleClipboardUploadPermission(files) {
      const title = document.getElementById('eagleClipboardUploadTitle');
      const name = document.getElementById('eagleClipboardUploadName');
      const modal = document.getElementById('eagleClipboardUploadModal');
      if (title) title.textContent = files.length > 1 ? `上传这 ${files.length} 张截图？` : '上传这张截图？';
      if (name) name.textContent = files.map(file => file.name).filter(Boolean).join('、').slice(0, 120);
      if (!modal) return Promise.resolve(false);
      modal.classList.remove('hidden');
      return new Promise(resolve => { eagleClipboardUploadResolve = resolve; });
    }

    function closeEagleClipboardUploadChoice(allowCloud) {
      const resolve = eagleClipboardUploadResolve;
      eagleClipboardUploadResolve = null;
      document.getElementById('eagleClipboardUploadModal')?.classList.add('hidden');
      resolve?.(allowCloud);
    }

    async function handleEagleScreenshotUpload(rawFiles) {
      const files = normalizeEagleScreenshotFiles(rawFiles);
      if (!files.length) return;
      let status = null;
      try {
        const stResp = await fetch(`${API_BASE}/api/status`, { cache: 'no-store' });
        if (stResp.ok) status = await stResp.json().catch(() => null);
      } catch (_) {}
      const configured = (status && (status.configured || status.engines?.configured)) || {};
      const hasMineru = Boolean((status && status.mineru) || configured.mineru);
      const hasVision = Boolean(status && status.reader_readiness && status.reader_readiness.ready);
      const canCloud = hasMineru || (files.length === 1 && hasVision);

      let allowCloud = false;
      if (canCloud) {
        let ack = false;
        try { ack = Boolean(sessionStorage.getItem('qb-cloud-upload-ack')); } catch (_) {}
        if (!ack) {
          const choice = await askEagleClipboardUploadPermission(files);
          if (choice === null) return;
          allowCloud = choice === true;
          if (allowCloud) {
            try { sessionStorage.setItem('qb-cloud-upload-ack', '1'); } catch (_) {}
          }
        } else {
          allowCloud = true;
        }
      }

      // 单张粘贴/拖入的图片（无论来自剪贴板还是复制的文件）统一保留原图色彩，不做扫描件滤镜；
      // 多张非截图照片批量拖入时再默认开启扫描件去阴影。
      const allScreenshots = files.every(f => /^剪贴板截图-/i.test(String(f?.name || '')));
      const skipEnhance = files.length === 1 || allScreenshots;
      const form = new FormData();
      files.forEach(f => form.append('file', f));
      form.append('material_type', 'exam');
      form.append('parse_mode', 'auto');
      form.append('allow_cloud', allowCloud ? '1' : '0');
      form.append('enhance', skipEnhance ? '0' : '1');
      showToast('正在上传截图并准备识读…', 'info');
      try {
        const resp = await fetch(`${API_BASE}/api/papers`, {
          method: 'POST',
          headers: { 'X-QB-Request': '1', 'Referer': window.location.href },
          body: form
        });
        const data = await resp.json().catch(() => ({}));
        if (!resp.ok) throw new Error(data.error || '上传截图失败');
        const paperId = data.paper && data.paper.id;
        if (!paperId) throw new Error('未能获取任务编号');
        window.location.href = `/?paper=${encodeURIComponent(paperId)}`;
      } catch (err) {
        showToast((err && err.message) || '上传截图失败', 'error');
      }
    }

    // ================= Eagle 工作台内置偏好与系统设置弹窗 (Ctrl+,) =================
    const eaglePrefsMounted = { general: false, display: false, transfer: false, plugins: false, about: false };
    let eaglePrefsFeatureInit = false;

    const EAGLE_PREF_LEADS = {
      general: '配置整卷自动切题、看图读题和生成答案所用的服务。',
      display: '控制默认导出目录和题面整理显示，改动只影响这台电脑。',
      lan: '手机或平板扫码访问题库，手写协作可单独开启。',
      transfer: '支持本机轻量还原点与手动导出到自选文件夹；合并恢复只增不减，不删原有题库。',
      plugins: '按需开启或免费安装扩展模块；未启用的插件不占用主界面空间。',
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
        const oneNoteMount = document.getElementById('eaglePrefOneNoteDiscoveryMount');
        if (oneNoteMount && window.TugPlugins?.loadActive) {
          void window.TugPlugins.loadActive().then((snap) => {
            applyEaglePluginVisibility(snap);
            window.TugPlugins.renderDiscoveryPrompt({
              pluginId: 'tiyouju-onenote',
              container: oneNoteMount,
              inline: true,
              onInstalled: () => {
                void window.TugPlugins.loadActive({ force: true }).then((nextSnap) => applyEaglePluginVisibility(nextSnap));
              },
            });
          });
        }
      } else if (tab === 'lan' && document.documentElement.dataset.qbLan !== '1') {
        const host = document.getElementById('eaglePrefPaneLan');
        if (window.LanAccessSettings) void window.LanAccessSettings.mount(host);
        else host.textContent = '局域网设置加载失败，请刷新页面后重试。';
      } else if (tab === 'transfer') {
        const trHost = document.getElementById('eaglePrefTransferMount');
        if (trHost && window.LibraryTransfer && typeof window.LibraryTransfer.mount === 'function') {
          window.LibraryTransfer.mount(trHost);
          eaglePrefsMounted.transfer = true;
        }
      } else if (tab === 'plugins') {
        const plugHost = document.getElementById('eaglePrefPluginsMount');
        if (plugHost && window.TugPlugins && typeof window.TugPlugins.mount === 'function') {
          window.TugPlugins.mount(plugHost);
          eaglePrefsMounted.plugins = true;
        }
      } else if (tab === 'help') {
        const aiHost = document.getElementById('eaglePrefAiConnectMount');
        if (aiHost && isEaglePluginEnabled('tiyouju-assistant-bridge', true) && window.AssistantConnect && typeof window.AssistantConnect.mount === 'function') {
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
      if (installBtn) installBtn.addEventListener('click', () => { void triggerOfficialUpdateInstall(); });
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
      const cancelReturn = prepareOneNoteReturn([qid]);
      try {
        const resp = await fetch(`${API_BASE}/api/library/${qid}/onenote/create`, { method: 'POST' });
        const data = await resp.json();
        if (!data.ok) {
          cancelReturn();
          showToast(data.error || '创建 OneNote 页面失败', 'error');
          return;
        }
        q.onenote = data.onenote;
        refreshOneNoteFilterAndCounts();
        showToast('已打开 OneNote', 'success');
      } catch (err) {
        cancelReturn();
        showToast('创建 OneNote 页面异常: ' + err.message, 'error');
      } finally {
        hideOneNoteBusy(token);
      }
    }

    /**
     * 刷新 OneNote 相关筛选结果与左侧边栏计数
     */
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
      const current = sortModeMeta(filterState.sortBy).label;
      let itemsHtml = '';
      SORT_MODE_OPTIONS.forEach((item, index) => {
        if (item.groupStart && index > 0) {
          itemsHtml += '<div data-ctx-sep="1" class="my-1 border-t border-slate-100"></div>';
        }
        const active = filterState.sortBy === item.mode;
        const cls = active
          ? 'bg-emerald-50 text-emerald-800 font-semibold'
          : 'text-slate-700 hover:bg-slate-100';
        const check = active ? '<span class="text-emerald-600 font-bold text-xs">\u2713</span>' : '';
        itemsHtml += `<div data-ctx-item="1" onclick="handleSortChange('${item.mode}')" class="flex items-center justify-between px-2.5 py-1.5 rounded cursor-pointer transition-colors ${cls}"><div class="flex items-center gap-2 min-w-0"><span class="text-sm shrink-0">${item.icon}</span><span class="truncate">${item.label}</span></div>${check}</div>`;
      });
      return eagleMenuFlyout({
        icon: '\u2195\uFE0F',
        title: '题目排序',
        current,
        itemsHtml
      });
    }

    function openQuestionContextMenu(e, qid) {
      if (e) {
        e.preventDefault();
        e.stopPropagation();
      }
      const q = questionsData.find(item => item.id === qid);
      if (!q) return;

      const menuEl = document.getElementById('eagleContextMenu');
      if (!menuEl) return;

      const triggerBtn = e && (
        (e.currentTarget && e.currentTarget.tagName === 'BUTTON' && e.currentTarget)
        || (e.target && typeof e.target.closest === 'function' && e.target.closest('button'))
      );
      if (e && e.type === 'click' && triggerBtn && !menuEl.classList.contains('hidden') && activeContextMenuTriggerEl === triggerBtn) {
        hideEagleContextMenu();
        return;
      }

      currentActiveQuestionId = qid;
      focusQuestion(qid, { trackRecent: false });

      // 卡片/右侧栏已有按钮的动作不进右键：收藏、试题篮、查看解析、核验证据、
      // OneNote 打开、写名字、贴标签、加文件夹——避免和界面按钮重复。
      const hasOneNote = hasQuestionOneNote(q);
      const hasCopiedTags = Array.isArray(copiedQuestionTags) && copiedQuestionTags.length > 0;
      const inRecentView = filterState.smartFilter === 'recent';
      const hasRecentRecord = Boolean(
        inRecentView
        || (Number(q.lastViewedMs) || 0) > 0
        || (typeof recentQuestionIdSet === 'function' && recentQuestionIdSet().has(String(q.id)))
      );

      const isBatchContext = selectedQuestionIds.size > 1;
      const relationsFlyout = !isBatchContext && window.QuestionRelations?.buildContextMenuFlyout
        ? (() => {
            const relFlyout = window.QuestionRelations.buildContextMenuFlyout(q.id);
            return eagleMenuFlyout({
              icon: '🔗',
              title: '问题脉络',
              current: relFlyout.current,
              itemsHtml: relFlyout.itemsHtml
            });
          })()
        : '';

      const copyFlyout = eagleMenuFlyout({
        icon: '📋',
        title: '复制',
        itemsHtml: `
          <div data-ctx-item="1" onclick="copyQuestionImage('${q.id}'); hideEagleContextMenu();" class="flex items-center gap-2 px-2.5 py-1.5 rounded text-slate-700 hover:bg-emerald-50 hover:text-emerald-800 cursor-pointer transition-colors">
            <span class="text-sm shrink-0">📷</span><span class="truncate font-medium">复制题目图片</span>
          </div>
          <div data-ctx-item="1" onclick="copyQuestionText('${q.id}', 'markdown'); hideEagleContextMenu();" class="flex items-center gap-2 px-2.5 py-1.5 rounded text-slate-700 hover:bg-slate-100 cursor-pointer transition-colors">
            <span class="text-sm shrink-0">📋</span><span class="truncate">复制题目 Markdown</span>
          </div>
          <div data-ctx-item="1" onclick="copyQuestionText('${q.id}', 'with_solution'); hideEagleContextMenu();" class="flex items-center gap-2 px-2.5 py-1.5 rounded text-slate-700 hover:bg-slate-100 cursor-pointer transition-colors">
            <span class="text-sm shrink-0">📝</span><span class="truncate">复制题干 + 参考解析</span>
          </div>
          <div data-ctx-item="1" onclick="copyQuestionTags('${q.id}'); hideEagleContextMenu();" class="flex items-center gap-2 px-2.5 py-1.5 rounded text-slate-700 hover:bg-slate-100 cursor-pointer transition-colors">
            <span class="text-sm shrink-0">🔖</span><span class="truncate">复制标签</span>
          </div>
          <div data-ctx-item="1" onclick="pasteQuestionTags(['${q.id}']); hideEagleContextMenu();" class="flex items-center gap-2 px-2.5 py-1.5 rounded ${hasCopiedTags ? 'text-slate-700 hover:bg-slate-100 cursor-pointer' : 'text-slate-300 cursor-not-allowed'} transition-colors">
            <span class="text-sm shrink-0">📌</span><span class="truncate">粘贴标签${hasCopiedTags ? ' (' + copiedQuestionTags.length + ')' : ''}</span>
          </div>
        `
      });

      const optionLayoutFlyout = (q.rawOptions && Object.keys(q.rawOptions).length > 0) ? (() => {
        const curOptLayout = readEagleOptionLayoutFor(q.id);
        const ownOverride = readJsonStore(EAGLE_OPTION_OVERRIDES_KEY)[String(q.id)] || '';
        const itemsHtml = [
          `<div data-ctx-item="1" onclick="setEagleOptionLayoutFor('${q.id}', 'inherit'); hideEagleContextMenu();" class="flex items-center gap-2 px-2.5 py-1.5 rounded text-slate-700 hover:bg-emerald-50 hover:text-emerald-800 cursor-pointer transition-colors"><span class="text-sm shrink-0">${!ownOverride ? '●' : '○'}</span><span class="truncate">跟随全局设置</span></div>`,
          ...EAGLE_OPTION_LAYOUTS.map(item => `
            <div data-ctx-item="1" onclick="setEagleOptionLayoutFor('${q.id}', '${item.key}'); hideEagleContextMenu();" class="flex items-center gap-2 px-2.5 py-1.5 rounded text-slate-700 hover:bg-emerald-50 hover:text-emerald-800 cursor-pointer transition-colors" title="${escapeHtml(item.hint)}">
              <span class="text-sm shrink-0">${ownOverride && curOptLayout === item.key ? '●' : '○'}</span><span class="truncate">${item.label}</span>
            </div>`)
        ].join('');
        return eagleMenuFlyout({ icon: '⊞', title: '本题选项排列', itemsHtml });
      })() : '';

      const moreFlyout = eagleMenuFlyout({
        icon: '⋯',
        title: '更多',
        itemsHtml: `
          <div data-ctx-item="1" onclick="openQuickLookModal('${q.id}'); hideEagleContextMenu();" class="flex items-center gap-2 px-2.5 py-1.5 rounded text-slate-700 hover:bg-slate-100 cursor-pointer transition-colors">
            <span class="text-sm shrink-0">🔍</span><span class="truncate">全屏快速审题</span>
          </div>
          <div data-ctx-item="1" onclick="locateQuestionFolderInTree('${q.id}'); hideEagleContextMenu();" class="flex items-center gap-2 px-2.5 py-1.5 rounded text-slate-700 hover:bg-slate-100 cursor-pointer transition-colors">
            <span class="text-sm shrink-0">📍</span><span class="truncate">定位到所属文件夹</span>
          </div>
          ${!inRecentView && hasRecentRecord ? `
          <div data-ctx-item="1" onclick="removeQuestionFromRecentViews('${q.id}'); hideEagleContextMenu();" class="flex items-center gap-2 px-2.5 py-1.5 rounded text-amber-700 hover:bg-amber-50 cursor-pointer transition-colors">
            <span class="text-sm shrink-0">🕒</span><span class="truncate">从最近浏览移除</span>
          </div>
          ` : ''}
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
            onkeydown="if (event.key === 'Escape') { event.preventDefault(); hideEagleContextMenu(); } else { event.stopPropagation(); }"
            class="w-full px-2 py-1 text-[11px] rounded border border-slate-200 bg-slate-50 focus:bg-white focus:border-emerald-500 outline-none"
          >
        </div>

        <div class="p-1 space-y-0.5">
          <div
            data-ctx-item="1"
            onclick="openSolutionEditorForId('${q.id}', { focusField: 'stem' }); hideEagleContextMenu();"
            class="flex items-center gap-2 px-2.5 py-1.5 rounded text-slate-800 hover:bg-emerald-50 cursor-pointer transition-colors font-semibold"
          >
            <span class="text-sm shrink-0">✏️</span>
            <span class="truncate">编辑</span>
          </div>
          <div
            data-ctx-item="1"
            onclick="openOriginalRecropModal('${q.id}'); hideEagleContextMenu();"
            class="flex items-center gap-2 px-2.5 py-1.5 rounded text-emerald-800 hover:bg-emerald-50 cursor-pointer transition-colors font-semibold"
          >
            <span class="text-sm shrink-0">✂️</span>
            <span class="truncate">原卷重框与重新识别</span>
          </div>
          <div
            data-ctx-item="1"
            onclick="openSimilarQuestionsModal('${q.id}'); hideEagleContextMenu();"
            class="flex items-center gap-2 px-2.5 py-1.5 rounded text-indigo-800 hover:bg-indigo-50 cursor-pointer transition-colors font-semibold"
          >
            <span class="text-sm shrink-0">🔍</span>
            <span class="truncate">查找相似题</span>
          </div>
          ${q.isSourceImage ? `
          <div
            data-ctx-item="1"
            onclick="ocrUpgradeQuestion('${q.id}'); hideEagleContextMenu();"
            class="flex items-center justify-between px-2.5 py-1.5 rounded text-sky-800 hover:bg-sky-50 cursor-pointer transition-colors font-semibold"
          >
            <div class="flex items-center gap-2 min-w-0">
              <span class="text-sm shrink-0">🤖</span>
              <span class="truncate">AI 识别转文字</span>
            </div>
            <span class="text-[10px] text-sky-600 font-mono shrink-0">升级文字版</span>
          </div>
          ` : ''}
          ${(() => {
            const wbEnabled = typeof isEaglePluginEnabled !== 'function' || isEaglePluginEnabled('tiyouju-whiteboard', true);
            const oneNoteEnabled = typeof isEaglePluginEnabled === 'function' ? isEaglePluginEnabled('tiyouju-onenote', false) : true;
            if (!wbEnabled && !oneNoteEnabled) return '';
            const cachedWb = typeof whiteboardBoardsCache !== 'undefined' ? whiteboardBoardsCache.get(String(q.id)) : undefined;
            const wbCount = Array.isArray(cachedWb) ? cachedWb.length : Math.max(0, Number(q.whiteboardCount || 0));
            const oneList = typeof oneNotePracticeList === 'function' ? oneNotePracticeList(q).practices : [];
            const oneCount = Number((q.onenote && q.onenote.practice_count) || 0) || oneList.length;
            const blocks = ['<div data-ctx-sep="1" class="my-1 border-t border-slate-100"></div>'];
            if (wbEnabled) {
              blocks.push(`
                <div
                  data-ctx-item="1"
                  onclick="openQuestionWhiteboard('${q.id}'); hideEagleContextMenu();"
                  class="flex items-center justify-between px-2.5 py-1.5 rounded text-emerald-900 bg-emerald-50 hover:bg-emerald-100 cursor-pointer transition-colors group font-semibold mb-1"
                >
                  <div class="flex items-center gap-2 min-w-0">
                    <span class="note-status-dot ${wbCount > 0 ? 'is-whiteboard' : 'is-idle'}" aria-hidden="true"></span>
                    <span class="truncate">${wbCount > 0 ? '打开手写白板' : '在手写白板中做题'}</span>
                  </div>
                  <span class="text-[10px] text-emerald-700 font-mono shrink-0">${wbCount > 0 ? `${wbCount} 页草稿` : 'Ctrl+H'}</span>
                </div>
              `);
              if (wbCount > 0) {
                blocks.push(`
                  <div
                    data-ctx-item="1"
                    onclick="openQuestionWhiteboard('${q.id}', true); hideEagleContextMenu();"
                    class="flex items-center justify-between gap-2 px-2.5 py-1 rounded text-slate-600 hover:bg-slate-100 cursor-pointer transition-colors text-[11px] mb-1"
                  >
                    <span class="truncate">+ 新建白板重做页</span>
                    <span class="text-[10px] text-slate-400 font-mono shrink-0">Ctrl+Shift+H</span>
                  </div>
                `);
              }
            }
            if (oneNoteEnabled) {
              if (!hasOneNote) {
                blocks.push(`
                  <div
                    data-ctx-item="1"
                    onclick="goOneNote('${q.id}'); hideEagleContextMenu();"
                    class="flex items-center justify-between px-2.5 py-1.5 rounded text-purple-900 bg-purple-50 hover:bg-purple-100 cursor-pointer transition-colors group font-semibold"
                  >
                    <div class="flex items-center gap-2 min-w-0">
                      <span class="note-status-dot is-idle" aria-hidden="true"></span>
                      <span class="truncate">在 OneNote 中做题</span>
                    </div>
                    <span class="text-[10px] text-purple-600 font-mono shrink-0">Ctrl+M</span>
                  </div>
                `);
              } else {
                blocks.push(`
                  <div
                    data-ctx-item="1"
                    onclick="openOneNotePage('${q.id}'); hideEagleContextMenu();"
                    class="flex items-center justify-between px-2.5 py-1.5 rounded text-purple-900 bg-purple-50 hover:bg-purple-100 cursor-pointer transition-colors group font-semibold mb-1"
                  >
                    <div class="flex items-center gap-2 min-w-0">
                      <span class="note-status-dot is-onenote" aria-hidden="true"></span>
                      <span class="truncate">打开 OneNote 笔记</span>
                    </div>
                    <span class="text-[10px] text-purple-700 font-mono shrink-0">${oneCount > 1 ? `${oneCount} 次记录` : '有笔记'}</span>
                  </div>
                  <div
                    data-ctx-item="1"
                    onclick="startOneNoteAttempt('${q.id}'); hideEagleContextMenu();"
                    class="flex items-center justify-between gap-2 px-2.5 py-1 rounded text-slate-600 hover:bg-slate-100 cursor-pointer transition-colors text-[11px]"
                  >
                    <span class="truncate">+ 追加今日练习</span>
                    <span class="text-[10px] text-slate-400 font-mono shrink-0">Ctrl+Shift+M</span>
                  </div>
                  <div
                    data-ctx-item="1"
                    onclick="unbindOneNotePage('${q.id}'); hideEagleContextMenu();"
                    class="flex items-center gap-2 px-2.5 py-1 rounded text-rose-600 hover:bg-rose-50 cursor-pointer transition-colors text-[11px]"
                  >
                    <span>✕</span>
                    <span>取消 OneNote 笔记关联</span>
                  </div>
                `);
              }
            }
            return blocks.join('');
          })()}
          <div data-ctx-sep="1" class="my-1 border-t border-slate-100"></div>
          ${relationsFlyout}
          ${copyFlyout}
          ${optionLayoutFlyout}
          ${moreFlyout}
          ${questionSortMenuBlock()}
          <div data-ctx-sep="1" class="my-1 border-t border-slate-100"></div>
          ${inRecentView ? `
          <div
            data-ctx-item="1"
            onclick="removeQuestionFromRecentViews('${q.id}'); hideEagleContextMenu();"
            class="flex items-center gap-2 px-2.5 py-1.5 rounded text-amber-700 hover:bg-amber-50 cursor-pointer transition-colors font-medium"
          >
            <span class="text-sm shrink-0">🕒</span>
            <span class="truncate">从最近浏览移除</span>
          </div>
          ` : ''}
          <div
            data-ctx-item="1"
            onclick="publishQuestionToCommunity('${q.id}'); hideEagleContextMenu();"
            class="flex items-center gap-2 px-2.5 py-1.5 rounded text-emerald-700 hover:bg-emerald-50 cursor-pointer transition-colors font-medium"
          >
            <span class="text-sm">☁️</span>
            <span>分享这一道题…</span>
          </div>
          <div 
            data-ctx-item="1"
            onclick="confirmDeleteQuestions(['${q.id}']); hideEagleContextMenu();" 
            class="flex items-center gap-2 px-2.5 py-1.5 rounded text-rose-600 hover:bg-rose-50 cursor-pointer transition-colors font-medium"
          >
            <span class="text-sm">🗑️</span>
            <span>移入回收站（从题库下架）</span>
          </div>
        </div>
      `;

      menuEl.innerHTML = menuHtml;
      if (typeof triggerKaTeX === 'function') triggerKaTeX(menuEl);
      positionEagleContextMenu(menuEl, e, 270, 360);
    }

    // ---- 左栏文件夹树右键菜单 ----
    // B3 把左栏重写成统一文件夹树时，renderFolderTreeNode() 忘了挂 oncontextmenu，
    // 结果树上任何节点右键都弹浏览器自己的默认菜单。这轮补回来。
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
      const kind = node.type === 'tag' || node.sectionKind === 'tags' || node.id === 'group:knowledge' || node.id === 'group:method' || node.id === 'group:custom' ? 'tags'
        : node.type === 'custom' || node.sectionKind === 'custom' ? 'custom' : 'folders';
      const labels = treeExpandCollapseLabels(kind);
      const safeId = escapeInlineJsArg(nodeId);
      return treeMenuItem('expand', labels.expand, "setFolderDescendantsExpanded('" + safeId + "', true)")
        + treeMenuItem('collapse', labels.collapse, "setFolderDescendantsExpanded('" + safeId + "', false)");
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

    /**
     * 左上角那个「两侧栏」按钮：一次开合左右两侧栏。
     * 两边都开着时点一下 = 两边一起收；收起后再点（位置上是同一个图标） = 两边一起回来。
     * 宽屏右栏直接取消 collapsed；768–1100 这一档右栏没有占位宽度，要用浮层展开
     * （非浮层只剩 0 宽，展开也看不见）；<768 两个都是抽屉，只恢复左栏，
     * 右栏留给它自己的入口，否则两个抽屉互相盖住。
     */
    function toggleBothSidebars() {
      const side = document.getElementById('leftFolderSidebar');
      const pane = document.getElementById('rightInspectorPane');
      if (!side) return;
      const rightCollapsed = !pane
        || (!pane.classList.contains('force-open') && pane.classList.contains('collapsed'));
      const collapse = !(side.classList.contains('collapsed') && rightCollapsed);
      applyLeftSidebarCollapsed(collapse);
      if (pane) {
        if (collapse) {
          pane.classList.remove('force-open');
          pane.classList.add('collapsed');
        } else if (window.innerWidth >= INSPECTOR_COLLAPSE_BREAKPOINT) {
          pane.classList.remove('force-open', 'collapsed');
        } else if (window.innerWidth >= LEFT_SIDEBAR_NARROW_BREAKPOINT) {
          pane.classList.remove('collapsed');
          pane.classList.add('force-open');
        }
        syncInspectorToggleButton();
      }
      leftSidebarUserPref = collapse;
      leftSidebarNarrowAuto = false;
      const rightBack = !pane || window.innerWidth >= LEFT_SIDEBAR_NARROW_BREAKPOINT;
      if (!collapse && !rightBack) {
        showToast('左栏已展开（右栏用 ◨ 或 ] 单独打开）', 'info');
      } else {
        showToast(collapse ? '两侧栏已收起' : '两侧栏已展开', 'info');
      }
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
      const activeRecentWin = (filterState && filterState.smartFilter === 'recent')
        ? resolveRecentWindowKey(filterState.recentWindow)
        : readPreferredRecentWindow();
      setTxt('menuBadgeRecent', countRecentViewedQuestions(activeRecentWin));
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

    // ================= Eagle 风格：单题注释 + http:// 链接窗口 + 上次文件夹 / 标签剪贴板 =================
    const EAGLE_ANNOTATIONS_STORAGE_KEY = 'eagle_question_annotations_v1';
    const EAGLE_ANNOTATIONS_MIGRATED_KEY = 'eagle_question_annotations_migrated_v3';
    const PUBLICATION_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    let randomShuffleSeed = Date.now();

    function isPublicationId(value) {
      return PUBLICATION_ID_RE.test(String(value || ''));
    }

    function serverQuestionUrl(q) {
      if (!q || !Array.isArray(q.links)) return '';
      const first = q.links.find(item => item && typeof item.url === 'string' && item.url.trim());
      return first ? String(first.url).trim() : '';
    }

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
      const localUrl = saved.url !== undefined ? String(saved.url) : '';
      return {
        name: saved.name !== undefined ? String(saved.name) : String((q && q.userName) || ''),
        note: saved.note !== undefined ? String(saved.note) : String((q && q.userNote) || ''),
        // 旧版本把链接存在本机；迁移成功后这里清空，改读题库的 links，
        // 换浏览器或换电脑也还能看到。本机链接优先，是为了保存失败时不留假成功。
        url: localUrl || serverQuestionUrl(q) || String((q && q.userUrl) || '')
      };
    }

    // 链接进题库：先更新界面，再写服务器；失败就留在本机，下次保存再试。
    // 界面只显示第一条；改/清第一条时保留其他链接，避免静默丢掉 CLI 加的多条。
    function persistQuestionLinks(qid, url) {
      if (!isPublicationId(qid)) return;
      const key = String(qid);
      const q = questionsData.find(x => String(x.id) === key);
      const previous = (q && Array.isArray(q.links)) ? q.links.slice() : [];
      const existing = previous.filter(item => item && item.url);
      let links;
      if (url) {
        const first = existing[0] || {};
        const stamped = { url, label: first.label || '', published_at: first.published_at || '' };
        if (first.t != null) stamped.t = first.t;
        if (first.t_end != null) stamped.t_end = first.t_end;
        links = [stamped, ...existing.slice(1)];
      } else {
        links = existing.slice(1);
      }
      // 先让界面看到新顺序（清掉第一条时立刻露出下一条），服务器失败再退回。
      if (q) q.links = links;
      fetch(`${API_BASE}/api/library/${encodeURIComponent(key)}/links`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-QB-Request': '1',
          'Referer': window.location.href
        },
        body: JSON.stringify({ links })
      }).then(res => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.json();
      }).then(data => {
        if (q) {
          q.links = Array.isArray(data.links) ? data.links : links;
          q.userUrl = url;
        }
        const map = readQuestionAnnotations();
        const entry = map[key];
        if (entry && entry.url === url) {
          delete entry.url;
          if (!entry.name && !entry.note) delete map[key];
          writeQuestionAnnotations(map);
        }
      }).catch(() => {
        if (q) q.links = previous;
        const map = readQuestionAnnotations();
        if (url) {
          map[key] = { ...(map[key] || {}), url };
        } else {
          const entry = map[key];
          if (entry) {
            delete entry.url;
            if (!entry.name && !entry.note) delete map[key];
          }
        }
        writeQuestionAnnotations(map);
        if (!url && q && String(currentActiveQuestionId) === key) {
          const input = document.getElementById('inspectorUrlInput');
          if (input) input.value = serverQuestionUrl(q);
        }
        showToast('链接没有写进题库，已先留在本机；确认后台可用后再保存一次', 'error');
      });
    }

    // 名称/备注进题库：只提交这次真正改动的字段，避免用本机旧值覆盖服务器。
    function persistQuestionAnnotations(qid, changes) {
      if (!isPublicationId(qid)) return;
      const key = String(qid);
      const q = questionsData.find(x => String(x.id) === key);
      const patch = {};
      if (Object.prototype.hasOwnProperty.call(changes, "name")) patch.name = String(changes.name || "");
      if (Object.prototype.hasOwnProperty.call(changes, "note")) patch.note = String(changes.note || "");
      if (!Object.keys(patch).length) return;
      const previous = {
        name: String((q && q.userName) || ""),
        note: String((q && q.userNote) || "")
      };
      if (q) {
        if ("name" in patch) q.userName = patch.name;
        if ("note" in patch) q.userNote = patch.note;
      }
      fetch(`${API_BASE}/api/library/${encodeURIComponent(key)}/annotations`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-QB-Request': '1',
          'Referer': window.location.href
        },
        body: JSON.stringify(patch)
      }).then(res => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.json();
      }).then(data => {
        if (q) {
          q.userName = String(data.name || "");
          q.userNote = String(data.note || "");
        }
        const map = readQuestionAnnotations();
        const entry = map[key];
        if (entry) {
          if ("name" in patch && entry.name === patch.name) delete entry.name;
          if ("note" in patch && entry.note === patch.note) delete entry.note;
          if (!entry.url && !entry.name && !entry.note) delete map[key];
          writeQuestionAnnotations(map);
        }
      }).catch(() => {
        if (q) {
          q.userName = previous.name;
          q.userNote = previous.note;
        }
        const map = readQuestionAnnotations();
        map[key] = { ...(map[key] || {}), ...patch };
        writeQuestionAnnotations(map);
        showToast('名称/备注没有写进题库，已先留在本机；确认后台可用后再保存一次', 'error');
      });
    }

    // 只清理能够从题库读回且在请求期间未被改动的旧注释。
    async function migrateLocalQuestionAnnotations() {
      if (localStorage.getItem(EAGLE_ANNOTATIONS_MIGRATED_KEY) === '1') return;
      const needsMigration = (key, entry) => entry && isPublicationId(key)
        && ['url', 'name', 'note'].some(field => typeof entry[field] === 'string' && entry[field].trim());
      const map = readQuestionAnnotations();
      const items = [];
      Object.keys(map).forEach(key => {
        const entry = map[key];
        if (!needsMigration(key, entry)) return;
        const url = typeof entry.url === 'string' ? entry.url.trim() : '';
        const name = typeof entry.name === 'string' ? entry.name.trim() : '';
        const note = typeof entry.note === 'string' ? entry.note : '';
        if (url || name || note) items.push({ id: key, url, name, note });
      });
      if (!items.length) {
        try { localStorage.setItem(EAGLE_ANNOTATIONS_MIGRATED_KEY, '1'); } catch (e) {}
        return;
      }
      try {
        const res = await fetch(`${API_BASE}/api/library/annotations/migrate`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-QB-Request': '1',
            'Referer': window.location.href
          },
          body: JSON.stringify({ items })
        });
        if (!res.ok) return;
        const data = await res.json();
        const updated = (data && data.updated) || {};
        Object.keys(updated).forEach(id => {
          const q = questionsData.find(x => String(x.id) === String(id));
          if (!q) return;
          const value = updated[id] || {};
          q.userName = String(value.name || '');
          q.userNote = String(value.note || '');
          q.links = Array.isArray(value.links) ? value.links : [];
        });
        const next = readQuestionAnnotations();
        items.forEach(({ id, url, name, note }) => {
          const entry = next[id];
          const saved = updated[id];
          if (!entry || !saved) return;
          const unchanged = (field, original) => original && typeof entry[field] === 'string'
            && entry[field].trim() === original.trim();
          if (unchanged('url', url) && Array.isArray(saved.links)
              && saved.links.some(link => link && link.url === url && link.t == null && link.t_end == null)) {
            delete entry.url;
          }
          if (unchanged('name', name) && saved.name === name) delete entry.name;
          if (unchanged('note', note) && saved.note === note.trim()) delete entry.note;
          if (!Object.keys(entry).length) delete next[id];
        });
        writeQuestionAnnotations(next);
        if (!Object.entries(next).some(([id, entry]) => needsMigration(id, entry))) {
          localStorage.setItem(EAGLE_ANNOTATIONS_MIGRATED_KEY, '1');
        }
      } catch (e) {
        // 本地注释还在，下次载入题库时再搬。
      }
    }

    /**
     * 获取题目的自定义显示名称（去除首尾空白）
     * @param {Object|string} qOrId 试题对象或试题 ID
     * @returns {string} 题目名称
     */
    function setQuestionAnnotation(qid, data) {
      if (!qid) return;
      const key = String(qid);
      const map = readQuestionAnnotations();
      const prev = getQuestionAnnotation(key);
      const name = data && data.name !== undefined ? String(data.name).trim() : prev.name;
      const note = data && data.note !== undefined ? String(data.note) : prev.note;
      const url = data && data.url !== undefined ? String(data.url).trim() : prev.url;
      const q = questionsData.find(x => String(x.id) === key);
      const serverBacked = isPublicationId(key);
      const nameChanged = Boolean(data && data.name !== undefined) && name !== prev.name;
      const noteChanged = Boolean(data && data.note !== undefined) && note !== prev.note;
      const localSavedUrl = map[key] && map[key].url !== undefined ? String(map[key].url) : '';
      // 题库题的链接以服务器为准，别让旧的本机值一直盖着它。
      // 只改名称/备注时保留本机原有的链接字段（如果还没迁移），不要把服务器链接抄回本机。
      const storedUrl = (data && data.url !== undefined)
        ? (serverBacked ? '' : url)
        : localSavedUrl;
      if (!name && !note && !storedUrl) delete map[key];
      else map[key] = { name, note, url: storedUrl };
      writeQuestionAnnotations(map);
      if (q) {
        q.userName = name;
        q.userNote = note;
        q.userUrl = url;
      }
      if (data && data.url !== undefined && serverBacked) {
        const changed = url !== prev.url;
        // 本机有旧链接、服务器还没有时，顺手补传一次。
        if (changed || (!changed && localSavedUrl && !serverQuestionUrl(q))) {
          persistQuestionLinks(key, url);
        }
      }
      if (serverBacked && (nameChanged || noteChanged)) {
        const changes = {};
        if (nameChanged) changes.name = name;
        if (noteChanged) changes.note = note;
        persistQuestionAnnotations(key, changes);
      }
    }

    // 第一次点进链接框：全选，方便 Ctrl+C；再点一次：取消全选，光标落到点击处。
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
      const rawUrl = String(urlEl.value || '').trim();
      if (/^(javascript|data|file|vbscript):/i.test(rawUrl)) {
        showToast('链接必须以 http:// 或 https:// 开头', 'error');
        return;
      }
      const nextUrl = normalizeHttpUrl(rawUrl);
      if (nextUrl && !/^https?:\/\//i.test(nextUrl)) {
        showToast('链接必须以 http:// 或 https:// 开头', 'error');
        return;
      }
      if (urlEl.value !== nextUrl) urlEl.value = nextUrl;
      if (prev.name === nextName && prev.note === nextNote && prev.url === nextUrl) return;
      setQuestionAnnotation(qid, { name: nextName, note: nextNote, url: nextUrl });
      if (nameEl && nameEl.value !== nextName) nameEl.value = nextName;
      if (!nextUrl && prev.url) {
        // 清掉第一条后，把还在的下一条链接显示出来，别留一个空框。
        const remaining = getQuestionAnnotation(qid).url;
        if (remaining) urlEl.value = remaining;
      }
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

    function locateQuestionFolderInTree(qid) {
      const q = questionsData.find(x => String(x.id) === String(qid));
      if (!q) {
        showToast('未找到该试题', 'info');
        return false;
      }
      let targetNodeId = '';
      let targetLabel = q.source || '';
      const overrides = typeof readDocFolderOverrides === 'function' ? readDocFolderOverrides() : {};
      const matchedDoc = papersData.find(p => !p.folderHidden && (p.published || 0) > 0 && isQuestionInDocFolder(q, p.id, overrides));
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
        if (typeof clearFolderTreeSearch === 'function') clearFolderTreeSearch();
        else {
          folderTreeState.search = '';
          const searchEl = document.getElementById('treeSearchInput');
          if (searchEl) searchEl.value = '';
        }
      }
      if (filterState.keyword && typeof clearUnifiedSearchKeyword === 'function') clearUnifiedSearchKeyword();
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
      let failedQuestions = 0;
      for (const tid of targetIds) {
        const q = questionsData.find(x => String(x.id) === String(tid));
        if (!q) continue;
        const existingIds = new Set((q.tags || []).map(t => t.id));
        const toAdd = copiedQuestionTags.filter(t => t && t.id && !existingIds.has(t.id));
        if (!toAdd.length) continue;
        const saved = await assignTagsToQuestion(q, toAdd.map(t => t.id), [], { deferRender: true });
        if (saved) updatedQuestions++;
        else failedQuestions++;
      }
      if (updatedQuestions) {
        renderRightInspector();
        renderFolderTree();
        applyFilters({ preserveQuestionPosition: true });
      }
      if (failedQuestions) {
        showToast(`已粘贴 ${updatedQuestions} 道，${failedQuestions} 道保存失败`, 'error');
      } else {
        showToast(updatedQuestions ? `已将标签粘贴到 ${updatedQuestions} 道试题` : '目标试题已包含全部所复制标签',
          updatedQuestions ? 'success' : 'info');
      }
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
        if (p && !p.folderHidden && (p.published || 0) > 0) publishedDocIds.add(String(p.id));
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
          if (!p.folderHidden && (p.published || 0) > 0 && isQuestionInDocFolder(q, p.id, overrides)) {
            return false;
          }
        }
        // 兜底：若题目带 documentId 但对应试卷信息尚未载入且未被手动移出，则不视为未分类
        if (q.documentId) {
          const sourceDoc = papersData.find(p => String(p.id) === String(q.documentId));
          if (sourceDoc && sourceDoc.folderHidden) return true;
          const ov = overrides[String(q.documentId)];
          const isRemoved = ov && (ov._removedSet ? ov._removedSet.has(idStr) : (Array.isArray(ov.removed) && ov.removed.includes(idStr)));
          if (!isRemoved) return false;
        }
      }
      return true;
    }

    /**
     * 判断指定树节点是否处于教材默认章节序（未显式覆写排序模式）
     * @param {string|null} targetNodeId 排序目标节点 ID
     * @returns {boolean} 是否为教材默认章节序
     */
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

    function handleFolderTreeBlankContextMenu(e) {
      if (!e) return;
      // 点在具体节点上时走节点自己的菜单，空白处才弹全局菜单
      if (e.target && e.target.closest && e.target.closest('[oncontextmenu*="handleFolderTreeContextMenu"]')) return;
      e.preventDefault();
      e.stopPropagation();
      if (typeof clearFolderMultiSelection === 'function' && typeof folderTreeState === 'object' && folderTreeState.selectedIds && folderTreeState.selectedIds.size > 0) {
        clearFolderMultiSelection();
      }
      const menuEl = document.getElementById('eagleContextMenu');
      if (!menuEl) return;
      activeContextMenuSortTargetId = null;
      let html = treeMenuHeader('文件夹树');
      html += '<div class="space-y-0.5">';
      html += treeMenuItem('plus', '新建文件夹', 'createUserFolder(null)');
      html += treeMenuItem('clean', '清理空文件夹', 'cleanEmptyUserFolders(); hideEagleContextMenu();');
      html += treeMenuItem('expand', '展开全部', 'expandAllFolderNodes()');
      html += treeMenuItem('collapse', '收起全部', 'collapseAllFolderNodes()');
      html += '</div>';
      html += treeMenuDivider();
      html += '<div class="space-y-0.5">';
      html += treeSortMenuBlock();
      html += treeMenuItem('refresh', '刷新', 'refreshPapersData(); hideEagleContextMenu();');
      html += '</div>';
      menuEl.innerHTML = html;
      positionEagleContextMenu(menuEl, e, 240, 320);
    }

    function handleFolderTreeContextMenu(e, nodeId) {
      if (e) {
        e.preventDefault();
        e.stopPropagation();
      }
      if (typeof folderTreeState === 'object' && folderTreeState.selectedIds && folderTreeState.selectedIds.size >= 2 && folderTreeState.selectedIds.has(nodeId)) {
        if (typeof getSelectedFolderNodeIds === 'function') {
          openMultiFolderContextMenu(e, getSelectedFolderNodeIds());
          return;
        }
      }
      if (typeof clearFolderMultiSelection === 'function' && typeof folderTreeState === 'object' && folderTreeState.selectedIds && folderTreeState.selectedIds.size > 0) {
        clearFolderMultiSelection();
      }
      const node = folderNodeRegistry.get(nodeId);
      if (!node || node.type === 'hint') return;

      // 试卷 / 教材节点直接复用现成菜单
      if (node.type === 'paper' || node.type === 'book') {
        openEagleContextMenu(e, 'tree', node.paperId);
        return;
      }

      const menuEl = document.getElementById('eagleContextMenu');
      if (!menuEl) return;

      activeContextMenuSortTargetId = resolveContextSortTargetId(nodeId);

      let html = '';
      const safeNodeId = escapeInlineJsArg(nodeId);
      const wbMenuEnabled = typeof isEaglePluginEnabled !== 'function' || isEaglePluginEnabled('tiyouju-whiteboard', true);
      if (node.type === 'trash') {
        html += treeMenuHeader('回收站');
        html += '<div class="space-y-0.5">';
        html += treeMenuItem('folder', '打开回收站', "openRecycleBinView(); hideEagleContextMenu();");
        if (trashTotalCount() > 0) {
          html += treeMenuItem('trash', '清空回收站', "hideEagleContextMenu(); confirmEmptyRecycleBin();", { danger: true });
        }
        html += '</div>';
      } else if (node.type === 'tag') {
        const safeTagId = escapeInlineJsArg(node.tagId);
        let filterItems = '';
        if (treeTagHasOwnQuestions(node)) {
          filterItems += treeMenuItem('filter', '在标签筛选中选中它', "treeTagToFilter('" + nodeId + "','select')");
        }
        filterItems += treeMenuItem('exclude', '从当前结果排除（含子标签）', "treeTagToFilter('" + nodeId + "','exclude')");
        const manageFlyout = eagleMenuFlyout({
          icon: 'manage',
          title: '管理',
          itemsHtml: [
            treeMenuItem('link', '设为多父…', "promptAddParentForTag('" + safeTagId + "')"),
            treeMenuItem('copy', '复制名称', "copyTreeNodeLabel('" + nodeId + "')"),
            treeMenuItem('refresh', '刷新', 'refreshPapersData(); hideEagleContextMenu();')
          ].join('')
        });
        const filterFlyout = eagleMenuFlyout({
          icon: 'filter',
          title: '筛选',
          itemsHtml: filterItems
        });
        html += treeMenuHeader(escapeHtml(node.label));
        html += '<div class="space-y-0.5">';
        html += treeMenuItem('basket', '加入试题篮', "addFolderNodesToBasket(['" + safeNodeId + "']); hideEagleContextMenu();");
        if (wbMenuEnabled) {
          html += treeMenuItem('whiteboard', '去白板做题', "hideEagleContextMenu(); openFolderNodesWhiteboard(['" + safeNodeId + "']);");
        }
        html += treeMenuItem('onenote', '去 OneNote 做题', "hideEagleContextMenu(); openFolderNodeOneNote('" + safeNodeId + "');");
        html += treeMenuItem('plus', '新建子标签', "promptCreateTreeTag('" + safeTagId + "', '" + escapeInlineJsArg(node.tagKind || '') + "')");
        html += treeMenuItem('rename', '重命名', "beginInlineTreeRename('" + safeNodeId + "')", { kbd: 'F2' });
        html += folderDescendantMenu(nodeId);
        html += '</div>';
        html += treeMenuDivider();
        html += '<div class="space-y-0.5">';
        html += filterFlyout;
        html += manageFlyout;
        html += treeSortMenuBlock();
        html += '</div>';
        html += treeMenuDivider();
        html += treeMenuItem('trash', '删除', "confirmDeleteTreeTag('" + safeTagId + "')", { danger: true, kbd: 'Del' });
      } else if (node.type === 'userfolder') {
        const ufDepth = getFolderParentDepth(node.folderId, readUserFolders(), false);
        const ufList = typeof readUserFolders === 'function' ? readUserFolders() : [];
        const ufObj = ufList.find(x => String(x.id) === String(node.folderId));
        const ufDirectCount = (ufObj && Array.isArray(ufObj.questionIds)) ? ufObj.questionIds.length : 0;
        const safeUfId = escapeInlineJsArg(node.folderId);
        const moreItems = [
          treeMenuItem('move', '移动到...', "openFolderPickerForMove('user', '" + safeUfId + "')"),
          treeMenuItem('cloud', '上传社区', "publishUserFolderToCommunity('" + safeUfId + "'); hideEagleContextMenu();")
        ];
        if (ufDirectCount > 0) {
          moreItems.push(treeMenuItem('clear', '清空题目', "clearUserFolderQuestions('" + safeUfId + "'); hideEagleContextMenu();"));
        }
        moreItems.push(treeMenuItem('refresh', '刷新', 'refreshPapersData(); hideEagleContextMenu();'));
        html += treeMenuHeader(escapeHtml(node.label));
        html += '<div class="space-y-0.5">';
        html += treeMenuItem('basket', '加入试题篮', "addFolderNodesToBasket(['" + safeNodeId + "']); hideEagleContextMenu();");
        if (wbMenuEnabled) {
          html += treeMenuItem('whiteboard', '去白板做题', "hideEagleContextMenu(); openFolderNodesWhiteboard(['" + safeNodeId + "']);");
        }
        html += treeMenuItem('onenote', '去 OneNote 做题', "hideEagleContextMenu(); openFolderNodeOneNote('" + safeNodeId + "');");
        if (ufDepth < MAX_FOLDER_DEPTH) {
          html += treeMenuItem('plus', '新建子夹', "createUserFolder('" + safeUfId + "')");
        } else {
          html += `<div class="eagle-ctx-item opacity-55 cursor-not-allowed select-none"><span class="eagle-ctx-item-left"><span class="truncate">已达 ${MAX_FOLDER_DEPTH} 层上限</span></span></div>`;
        }
        html += treeMenuItem('rename', '重命名', "renameUserFolder('" + safeUfId + "')", { kbd: 'F2' });
        html += folderDescendantMenu(nodeId);
        html += '</div>';
        html += treeMenuDivider();
        html += '<div class="space-y-0.5">';
        html += treeSortMenuBlock();
        html += eagleMenuFlyout({ icon: 'more', title: '更多', itemsHtml: moreItems.join('') });
        html += '</div>';
        html += treeMenuDivider();
        html += treeMenuItem('trash', '删除', "hideEagleContextMenu(); confirmDeleteFolderNodes(['" + safeNodeId + "'])", { danger: true, kbd: 'Del' });
      } else if (node.type === 'custom') {
        const csfDepth = getFolderParentDepth(node.customId, readCustomSmartFolders(), true);
        const safeCsfId = escapeInlineJsArg(node.customId);
        const moreItems = [];
        if (csfDepth < MAX_FOLDER_DEPTH) {
          moreItems.push(treeMenuItem('plus', '新建子夹', "saveCurrentAsSmartFolder('" + safeCsfId + "')"));
        }
        moreItems.push(
          treeMenuItem('check', '覆盖筛选', "overwriteCustomSmartFolder('" + safeCsfId + "')"),
          treeMenuItem('move', '移动到...', "openFolderPickerForMove('custom', '" + safeCsfId + "')"),
          treeMenuItem('refresh', '刷新', 'refreshPapersData(); hideEagleContextMenu();')
        );
        html += treeMenuHeader(escapeHtml(node.label));
        html += '<div class="space-y-0.5">';
        html += treeMenuItem('basket', '加入试题篮', "addFolderNodesToBasket(['" + safeNodeId + "']); hideEagleContextMenu();");
        if (wbMenuEnabled) {
          html += treeMenuItem('whiteboard', '去白板做题', "hideEagleContextMenu(); openFolderNodesWhiteboard(['" + safeNodeId + "']);");
        }
        html += treeMenuItem('onenote', '去 OneNote 做题', "hideEagleContextMenu(); openFolderNodeOneNote('" + safeNodeId + "');");
        html += treeMenuItem('rename', '重命名', "renameCustomSmartFolder('" + safeCsfId + "')", { kbd: 'F2' });
        if (csfDepth >= MAX_FOLDER_DEPTH) {
          html += `<div class="eagle-ctx-item opacity-55 cursor-not-allowed select-none"><span class="eagle-ctx-item-left"><span class="truncate">已达 ${MAX_FOLDER_DEPTH} 层上限</span></span></div>`;
        }
        html += folderDescendantMenu(nodeId);
        html += '</div>';
        html += treeMenuDivider();
        html += '<div class="space-y-0.5">';
        html += treeSortMenuBlock();
        html += eagleMenuFlyout({ icon: 'more', title: '更多', itemsHtml: moreItems.join('') });
        html += '</div>';
        html += treeMenuDivider();
        html += treeMenuItem('trash', '删除', "hideEagleContextMenu(); confirmDeleteFolderNodes(['" + safeNodeId + "'])", { danger: true, kbd: 'Del' });
      } else if (node.type === 'section') {
        html += treeMenuHeader(escapeHtml(node.label));
        html += '<div class="space-y-0.5">';
        if (node.sectionKind === 'folders') {
          html += treeMenuItem('plus', '新建文件夹', 'createUserFolder(null)');
          html += treeMenuItem('clean', '清理空文件夹', 'cleanEmptyUserFolders(); hideEagleContextMenu();');
        } else if (node.sectionKind === 'custom') {
          html += treeMenuItem('plus', '新建智能夹', 'saveCurrentAsSmartFolder(null)');
        } else if (node.sectionKind === 'tags') {
          html += treeMenuItem('plus', '新建标签', 'promptCreateTreeTag(null, null)');
          html += treeMenuItem('tag', '标签管理', 'openTagManagerModal(); hideEagleContextMenu();');
        }
        html += folderDescendantMenu(nodeId);
        html += '</div>';
        if (node.sectionKind === 'folders' || node.sectionKind === 'papers' || node.sectionKind === 'books' || node.sectionKind === 'tags' || node.sectionKind === 'custom') {
          html += treeMenuDivider();
          html += '<div class="space-y-0.5">';
          html += treeSortMenuBlock();
          html += treeMenuItem('refresh', '刷新', 'refreshPapersData(); hideEagleContextMenu();');
          html += '</div>';
        }
      } else if (node.type === 'smart') {
        html += treeMenuHeader(escapeHtml(node.label));
        html += '<div class="space-y-0.5">';
        html += treeMenuItem('basket', '加入试题篮', "addFolderNodesToBasket(['" + safeNodeId + "']); hideEagleContextMenu();");
        if (wbMenuEnabled) {
          html += treeMenuItem('whiteboard', '去白板做题', "hideEagleContextMenu(); openFolderNodesWhiteboard(['" + safeNodeId + "']);");
        }
        html += treeMenuItem('onenote', '去 OneNote 做题', "hideEagleContextMenu(); openFolderNodeOneNote('" + safeNodeId + "');");
        html += '</div>';
      } else if (node.type === 'bookchapter') {
        const safeNodeArg = escapeInlineJsArg(nodeId);
        html += treeMenuHeader(escapeHtml(node.label));
        html += '<div class="space-y-0.5">';
        html += treeMenuItem('basket', '加入试题篮', "addFolderNodesToBasket(['" + safeNodeArg + "']); hideEagleContextMenu();");
        if (wbMenuEnabled) {
          html += treeMenuItem('whiteboard', '去白板做题', "hideEagleContextMenu(); openFolderNodesWhiteboard(['" + safeNodeArg + "']);");
        }
        html += treeMenuItem('onenote', '去 OneNote 做题', "hideEagleContextMenu(); openFolderNodeOneNote('" + safeNodeArg + "');");
        html += folderDescendantMenu(nodeId);
        html += '</div>';
        html += treeMenuDivider();
        html += treeSortMenuBlock();
      } else if (node.type === 'booksection') {
        const safeNodeArg = escapeInlineJsArg(nodeId);
        html += treeMenuHeader(escapeHtml(node.label));
        html += '<div class="space-y-0.5">';
        html += treeMenuItem('basket', '加入试题篮', "addFolderNodesToBasket(['" + safeNodeArg + "']); hideEagleContextMenu();");
        if (wbMenuEnabled) {
          html += treeMenuItem('whiteboard', '去白板做题', "hideEagleContextMenu(); openFolderNodesWhiteboard(['" + safeNodeArg + "']);");
        }
        html += treeMenuItem('onenote', '去 OneNote 做题', "hideEagleContextMenu(); openFolderNodeOneNote('" + safeNodeArg + "');");
        html += '</div>';
        html += treeMenuDivider();
        html += treeSortMenuBlock();
      } else if (node.id === 'group:detached') {
        const detachedRoots = typeof buildUserFolderTreeNodesForParent === 'function'
          ? buildUserFolderTreeNodesForParent('__detached__', null)
          : (node.children || []);
        html += treeMenuHeader(escapeHtml(node.label));
        html += '<div class="space-y-0.5">';
        html += treeMenuItem('expand', folderTreeState.expanded.has(nodeId) ? '收起分组' : '展开分组', "toggleFolderNode('" + safeNodeId + "'); hideEagleContextMenu();");
        if (detachedRoots.length > 0) {
          html += treeMenuItem('trash', '全部删除', 'hideEagleContextMenu(); confirmDeleteDetachedFolders();', { danger: true });
        }
        html += '</div>';
      } else {
        const groupIsTags = node.id === 'group:knowledge' || node.id === 'group:method' || node.id === 'group:custom';
        html += treeMenuHeader(escapeHtml(node.label));
        html += '<div class="space-y-0.5">';
        if (node.type === 'all' || node.type === 'group') {
          html += treeMenuItem('basket', '加入试题篮', "addFolderNodesToBasket(['" + safeNodeId + "']); hideEagleContextMenu();");
          if (wbMenuEnabled) {
            html += treeMenuItem('whiteboard', '去白板做题', "hideEagleContextMenu(); openFolderNodesWhiteboard(['" + safeNodeId + "']);");
          }
          html += treeMenuItem('onenote', '去 OneNote 做题', "hideEagleContextMenu(); openFolderNodeOneNote('" + safeNodeId + "');");
        }
        if (node.id === 'group:papers' || node.id === 'group:books') {
          html += treeMenuItem('plus', '新建子夹', "createUserFolder('" + escapeInlineJsArg(node.id) + "')");
          html += treeMenuItem('clean', '清理空文件夹', "cleanEmptyUserFolders('" + escapeInlineJsArg(node.id) + "'); hideEagleContextMenu();");
        }
        if (groupIsTags) {
          const kind = node.id === 'group:method' ? 'method' : (node.id === 'group:custom' ? 'custom' : 'knowledge');
          const kindName = kind === 'method' ? '方法' : (kind === 'custom' ? '自定义' : '知识点');
          html += treeMenuItem('plus', '新建' + kindName + '标签', "promptCreateTreeTag(null, '" + kind + "')");
        }
        html += folderDescendantMenu(nodeId);
        html += '</div>';
        if (node.id === 'group:papers' || node.id === 'group:books' || groupIsTags) {
          html += treeMenuDivider();
          html += '<div class="space-y-0.5">';
          html += treeSortMenuBlock();
          html += treeMenuItem('refresh', '刷新', 'refreshPapersData(); hideEagleContextMenu();');
          html += '</div>';
        }
      }

      menuEl.innerHTML = html;
      positionEagleContextMenu(menuEl, e, 240, 320);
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
        // 资料从试卷↔教材互转后，节点前缀要从 paper: 变成 book:（或反向）。
        // 挂在它下面的自建子夹 parentId 如果不跟着迁移，教材树就会把它们当成
        // “父资料已失效”的游离节点，表现就是子夹/教材文件夹凭空消失。
        const oldParentNodeId = (nextType === 'book' ? 'paper:' : 'book:') + String(paperId);
        const newParentNodeId = (nextType === 'book' ? 'book:' : 'paper:') + String(paperId);
        const ufList = typeof readUserFolders === 'function' ? readUserFolders() : [];
        let ufChanged = false;
        ufList.forEach(f => {
          if (f && String(f.parentId || '') === oldParentNodeId) {
            f.parentId = newParentNodeId;
            ufChanged = true;
          }
        });
        if (ufChanged && typeof writeUserFolders === 'function') writeUserFolders(ufList);
        if (typeof folderTreeState !== 'undefined' && folderTreeState.expanded) {
          if (folderTreeState.expanded.has(oldParentNodeId)) {
            folderTreeState.expanded.delete(oldParentNodeId);
            folderTreeState.expanded.add(newParentNodeId);
          }
          if (folderTreeState.activeId === oldParentNodeId) folderTreeState.activeId = newParentNodeId;
        }
        renderFolderTree();
        sortAndRenderPapers(currentPaperSort);
        showToast(nextType === 'book' ? '已转为教材版本文件夹' : '已转为试卷文件夹', 'success');
      } catch (e) {
        showToast('切换类型失败：' + e.message, 'error');
      }
    }

    async function refreshPapersData({ silent = false } = {}) {
      try {
        const ok = await reloadEagleDataSilently({
          reloadPapers: true,
          reloadLibrary: true,
          reloadTags: true,
          reloadFolders: true
        });
        await captureSyncRevisionBaseline();
        if (!silent && ok) {
          showToast('题库与项目数据已刷新', 'success');
        }
      } catch (e) {
        if (!silent) showToast('刷新项目失败: ' + e.message, 'error');
      }
    }

    function sortAndRenderPapers(sortMode = currentPaperSort) {
      if (!papersData || papersData.length === 0) return;

      let list = [...papersData];
      if (paperSearchKeyword) {
        list = list.filter(p => p.name.toLowerCase().includes(paperSearchKeyword) || (p.filename && p.filename.toLowerCase().includes(paperSearchKeyword)));
      }

      const activityMs = (item) => {
        const pub = item && item.latestPublishedAt ? Date.parse(item.latestPublishedAt) : 0;
        return Math.max(folderCreatedAtMs(item), Number.isFinite(pub) ? pub : 0);
      };
      if (sortMode === 'time_desc') {
        list.sort((a, b) => activityMs(b) - activityMs(a) || compareNaturalZhLabels(a.name, b.name));
      } else if (sortMode === 'time_asc') {
        list.sort((a, b) => activityMs(a) - activityMs(b) || compareNaturalZhLabels(a.name, b.name));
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

    async function writeClipboardText(text) {
      const value = String(text == null ? '' : text);
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        try {
          await navigator.clipboard.writeText(value);
          return;
        } catch (_) {
          // 回跳深链没有浏览器用户手势，Clipboard API 可能拒绝；继续走 execCommand 兜底。
        }
      }
      const ta = document.createElement('textarea');
      ta.value = value;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      if (!ok) throw new Error('copy command failed');
    }

    async function handleProtocolCopyLocator(data) {
      const qid = String((data && data.q) || '');
      if (!qid) return;
      const payload = (data && data.payload) || {};
      const uuidLike = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
      let shortId = /^Q-[0-9a-f]{8}$/i.test(String(payload.short_id || '')) ? String(payload.short_id) : '';
      if (!shortId && uuidLike.test(qid)) {
        const q = questionsData.find(item => item.id === qid);
        shortId = q ? getQuestionShortId(q) : getQuestionShortId({ id: qid });
      }
      if (!shortId) {
        showToast('无法读取题目 ID', 'error');
        return;
      }
      if (!payload.copied) {
        try {
          await writeClipboardText(shortId);
        } catch {
          showToast(`复制失败，题目 ID 为 ${shortId}`, 'error');
          return;
        }
      }
      showToast(`已复制题目 ID ${shortId}，可直接粘贴给 AI Agent`, 'success');
    }

    /**
     * 顶栏关键词：对齐右侧详情里能看见的信息。
     * 题干 / 出处 / 自定义名称·注释·链接 / 已贴标签（含别名拼音）/
     * 所属文件夹与试卷名 / OneNote 页标题。
     */
    async function copyQuestionLocator(qid, btnEl) {
      const q = questionsData.find(item => item.id === qid);
      if (!q) return;
      const text = buildQuestionLocatorText(q);
      try {
        await writeClipboardText(text);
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

    let usageBatchesCache = [];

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
              <button type="button" onclick="deleteUsageBatchRecord('${escapeInlineJsArg(bid)}')" class="px-2 py-1 rounded border border-rose-200 bg-white hover:bg-rose-50 text-rose-600 text-[11px] cursor-pointer">删除</button>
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
        if (!questionMatchesRecentWindow(q, s.recentWindow, membershipCache, { onlyOneNote: Boolean(s.recentOnlyOneNote) })) return false;
      }

      const dateRange = membershipCache?.dateRange !== undefined ? membershipCache.dateRange : resolveDateFilterRange(s);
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

      // 与后端 library_browse.py 保持一致：父标签筛选自动包含其所有子孙标签，避免服务端命中被二次过滤误杀。
      const expandTagBranch = (rootId) => {
        const result = new Set([String(rootId)]);
        if (typeof tagCatalogue === 'undefined' || !Array.isArray(tagCatalogue) || !tagCatalogue.length) {
          return result;
        }
        const byId = new Map(tagCatalogue.map(t => [String(t.id), t]));
        const queue = [String(rootId)];
        while (queue.length) {
          const cur = queue.shift();
          const node = byId.get(cur);
          if (!node || !Array.isArray(node.child_ids)) continue;
          for (const cid of node.child_ids) {
            const key = String(cid);
            if (!result.has(key)) {
              result.add(key);
              queue.push(key);
            }
          }
        }
        return result;
      };

      const qTagIds = (q.tags || []).map(t => String(t.id));
      const exclTags = s.excludedTagIds || [];
      if (exclTags.length > 0) {
        const exclSet = new Set();
        exclTags.forEach(id => expandTagBranch(id).forEach(x => exclSet.add(x)));
        if (qTagIds.some(id => exclSet.has(id))) return false;
      }

      const selTags = s.selectedTagIds || [];
      if (selTags.length > 0) {
        const matchesBranch = (id) => {
          const branch = expandTagBranch(id);
          return qTagIds.some(qid => branch.has(qid));
        };
        if (s.tagLogic === 'and') {
          if (!selTags.every(matchesBranch)) return false;
        } else {
          if (!selTags.some(matchesBranch)) return false;
        }
      }

      if (s.tagAgePreset && !questionMatchesTagAgePreset(q, s)) {
        return false;
      }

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
      let recentLocalMap = null;
      let nowMs = 0;
      let recentOnlyOneNote = false;
      if (s.smartFilter === 'recent') {
        recentLocalMap = buildLocalRecentMap();
        nowMs = Date.now();
        recentOnlyOneNote = Boolean(s.recentOnlyOneNote);
      }
      const dateRange = s.datePreset ? resolveDateFilterRange(s) : null;
      return { docSets, userFolderSet, excludedBatchIds, overrides, folders, categorizedSet, recentLocalMap, nowMs, recentOnlyOneNote, dateRange };
    }

    function sortQuestionsForSpec(questions, spec) {
      const s = spec || {};
      const list = Array.isArray(questions) ? questions.slice() : [];
      // 排序
      if (s.smartFilter === 'random') {
        const hashOf = (str) => {
          let h = (randomShuffleSeed ^ 0x9e3779b9) >>> 0;
          for (let i = 0; i < str.length; i++) {
            h = (Math.imul(h ^ str.charCodeAt(i), 2654435761)) >>> 0;
          }
          return h;
        };
        list.sort((a, b) => hashOf(String(a.id)) - hashOf(String(b.id)));
      } else if (s.smartFilter === 'recent') {
        const localMap = buildLocalRecentMap();
        const winSpec = parseRecentWindowSpec(resolveRecentWindowKey(s.recentWindow));
        const onlyOneNote = Boolean(s.recentOnlyOneNote);
        const timeOf = onlyOneNote
          ? (q) => questionOneNoteActivityMs(q, localMap)
          : (q) => questionLastViewedMs(q, localMap);
        if (winSpec.mode === 'older') {
          list.sort((a, b) => (timeOf(a) - timeOf(b)) || (a.questionNumber - b.questionNumber));
        } else {
          list.sort((a, b) => (timeOf(b) - timeOf(a)) || (a.questionNumber - b.questionNumber));
        }
      } else if (s.sortBy === 'original') {
        if (window.QBBookOrder && typeof window.QBBookOrder.sortByOriginalOrder === 'function') {
          return window.QBBookOrder.sortByOriginalOrder(list);
        }
        list.sort((a, b) => (a.questionNumber || 0) - (b.questionNumber || 0));
      } else if (s.sortBy === 'difficulty') {
        list.sort((a, b) => (b.difficultyStars - a.difficultyStars) || (a.questionNumber - b.questionNumber));
      } else if (s.sortBy === 'year') {
        list.sort((a, b) => ((b.year || 0) - (a.year || 0)) || (a.questionNumber - b.questionNumber));
      } else if (s.sortBy === 'published_desc') {
        list.sort((a, b) => (questionPublishedMs(b) - questionPublishedMs(a)) || (a.questionNumber - b.questionNumber));
      } else if (s.sortBy === 'published_asc') {
        list.sort((a, b) => (questionPublishedMs(a) - questionPublishedMs(b)) || (a.questionNumber - b.questionNumber));
      } else if (s.sortBy === 'viewed_desc') {
        const localMap = buildLocalRecentMap();
        list.sort((a, b) => {
          const ta = questionLastViewedMs(a, localMap);
          const tb = questionLastViewedMs(b, localMap);
          if (ta === tb) return a.questionNumber - b.questionNumber;
          return (tb - ta) || (a.questionNumber - b.questionNumber);
        });
      } else if (s.sortBy === 'tagged_desc') {
        list.sort((a, b) => {
          const ta = questionRelevantTagTimeMs(a, 'tagged_desc', s);
          const tb = questionRelevantTagTimeMs(b, 'tagged_desc', s);
          if (ta === null && tb === null) return a.questionNumber - b.questionNumber;
          if (ta === null) return 1;
          if (tb === null) return -1;
          return (tb - ta) || (a.questionNumber - b.questionNumber);
        });
      } else if (s.sortBy === 'tagged_asc') {
        list.sort((a, b) => {
          const ta = questionRelevantTagTimeMs(a, 'tagged_asc', s);
          const tb = questionRelevantTagTimeMs(b, 'tagged_asc', s);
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

    /**
     * 按当前筛选条件算出命中列表并排好序。
     * 单独拆出来，是因为后台补拉完题目后要重算一遍 —— 那时屏幕上这批卡片
     * 不用重画（补进来的题排在它们后面），只要数字对得上就行。
     */
    function computeFilteredQuestions() {
      const membershipCache = buildFilterMembershipCache(filterState);
      const hasKeyword = Boolean(String(filterState.keyword || '').trim());
      if (hasKeyword) {
        if (!serverSearchActive) return [];
        const nonKeywordSpec = Object.assign({}, filterState, { keyword: '' });
        const list = serverSearchItems.filter(q => questionMatchesFilterSpec(q, nonKeywordSpec, membershipCache));
        return sortQuestionsForSpec(list, filterState);
      }
      const list = questionsData.filter(q => questionMatchesFilterSpec(q, filterState, membershipCache));
      return sortQuestionsForSpec(list, filterState);
    }

    const eagleVirtualList = window.EagleVirtualList.createVirtualListController({
      getContainer: () => document.getElementById('questionListContainer'),
      isAnalysisExpanded: (qid) => expandedAnalysisQuestionIds.has(qid) || compactExpandedQuestionIds.has(qid),
      // 紧凑模式下被展开的题直接换成普通大卡片模板（完整题面 + 解析 + 全部操作），其余仍是紧凑单行。
      renderItemHtml: (q, mode) => {
        if (mode === 'compact') {
          return compactExpandedQuestionIds.has(String(q.id))
            ? renderSingleQuestionCardHtml(q, { compactExpanded: true })
            : renderCompactQuestionRowHtml(q);
        }
        return renderSingleQuestionCardHtml(q);
      },
      triggerKaTeX: (el, target) => {
        // 只排实际要显示的题干/解析容器；题卡对象本身仍用于定位保存字段。
        triggerKaTeX(target || el);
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

    // 题库视图切换：card 大卡片 / compact 紧凑速览；切换后保留当前滚动位置，偏好写本机。
    function setViewMode(mode) {
      if (mode !== 'card' && mode !== 'compact') return;
      if (currentViewMode === mode) { syncViewModeButtons(); return; }
      currentViewMode = mode;
      try { localStorage.setItem(EAGLE_VIEW_MODE_KEY, mode); } catch (_) {}
      syncViewModeButtons();
      applyFilters({ preserveQuestionPosition: true });
    }
    function syncViewModeButtons() {
      document.querySelectorAll('[data-view-mode]').forEach(btn => {
        const active = btn.getAttribute('data-view-mode') === currentViewMode;
        btn.classList.toggle('active', active);
        btn.setAttribute('aria-pressed', active ? 'true' : 'false');
      });
    }

    function applyFilters({ preserveQuestionPosition = false } = {}) {
      if (filterState.smartFilter !== 'onenote_timeline') oneNoteTimelineQuestionId = '';
      const currentFilterSignature = JSON.stringify(filterState);
      const filterChanged = currentFilterSignature !== lastRenderedFilterSignature;
      if (typeof syncSortToolbarUI === 'function') syncSortToolbarUI();
      // 显式要求保留位置；或筛选条件没变（只是改标签/星级/答案/配图等题卡内容后的重画）时，
      // 保留滚动位置。只有真正换了筛选、目录或关键词才回到顶部。
      const keepPosition = preserveQuestionPosition || (!filterChanged && lastRenderedFilterSignature !== '');
      if (filterState.folderType === 'trash') {
        const container = document.getElementById('questionListContainer');
        if (container) container.innerHTML = '';
        container?.classList.add('hidden');
        document.getElementById('onenoteTimelinePanel')?.classList.add('hidden');
        document.getElementById('recycleBinPanel')?.classList.remove('hidden');
        renderRecycleBinPanel();
        renderInlineActiveChips();
        updateBatchActionBar();
        lastRenderedFilterSignature = currentFilterSignature;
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
        lastRenderedFilterSignature = currentFilterSignature;
        return;
      }
      document.getElementById('recycleBinPanel')?.classList.add('hidden');
      document.getElementById('onenoteTimelinePanel')?.classList.add('hidden');
      const container = document.getElementById('questionListContainer');
      const scrollAnchor = keepPosition ? captureQuestionListScroll(container) : null;
      const tugHomePanel = document.getElementById('tugHomePanel');
      const isHomeActive = document.body.classList.contains('tug-home-active')
        || Boolean(tugHomePanel && !tugHomePanel.classList.contains('hidden'));
      // #120: 首页处于可见态时仍可刷新后台统计/过滤结果，但不得解除题目列表的 hidden。
      if (!isHomeActive) container.classList.remove('hidden');
      // 筛选 / 重载后紧凑行的就地展开态一并清空，避免残留把已不在列表的题当成展开。
      compactExpandedQuestionIds.clear();
      maybeScheduleServerSearch();
      filteredQuestions = computeFilteredQuestions();

      // 后台还在补拉时，命中数先按整库口径报（就是服务端给的总数），
      // 免得数字从 150 跳到 810 闪一下。用户中途改了筛选就按命中数报。
      const countEl = document.getElementById('matchedQuestionCount');
      if (countEl) {
        countEl.innerText = serverSearchLoading && filterState.keyword.trim()
          ? '…'
          : String(libraryEffectiveTotal());
      }

      renderedQuestionCount = 0;
      container.innerHTML = '<div id="chunkSentinel" class="py-4 text-center text-xs text-slate-400">正在载入试题...</div>';

      renderNextQuestionChunk();
      if (scrollAnchor) restoreQuestionListScroll(container, scrollAnchor);
      lastRenderedFilterSignature = currentFilterSignature;
      renderInlineActiveChips();
      updateBatchActionBar();
    }

    function captureQuestionListScroll(container) {
      const viewport = container.getBoundingClientRect();
      const visible = card => {
        if (!card) return false;
        const bounds = card.getBoundingClientRect();
        return bounds.bottom > viewport.top && bounds.top < viewport.bottom;
      };
      const focused = document.getElementById(`qcard_${currentActiveQuestionId}`);
      const anchor = visible(focused) ? focused : Array.from(container.querySelectorAll('[id^="qcard_"]')).find(visible);
      return {
        questionId: anchor?.id.slice('qcard_'.length),
        offset: anchor ? anchor.getBoundingClientRect().top - viewport.top : 0,
        scrollTop: container.scrollTop
      };
    }

    function restoreQuestionListScroll(container, anchor) {
      if (anchor.questionId && eagleVirtualList.scrollToQuestionId(anchor.questionId)) {
        const card = document.getElementById(`qcard_${anchor.questionId}`);
        const offset = card.getBoundingClientRect().top - container.getBoundingClientRect().top;
        container.scrollTop += offset - anchor.offset;
      } else {
        // 当前题可能贴标后离开了「未贴标签」筛选，从原先的阅读位置继续。
        container.scrollTop = anchor.scrollTop;
      }
      eagleVirtualList.syncWindow(false);
    }

    function renderNextQuestionChunk() {
      const container = document.getElementById('questionListContainer');
      const sentinel = document.getElementById('chunkSentinel');

      if (filteredQuestions.length === 0 && serverSearchLoading && filterState.keyword.trim()) {
        if (sentinel) sentinel.innerHTML = '<div class="py-4 text-center text-xs text-slate-400">正在搜索…</div>';
        return;
      }
      if (filteredQuestions.length === 0 && serverSearchError && filterState.keyword.trim()) {
        if (sentinel) {
          sentinel.outerHTML = `
            <div class="eagle-empty-wrap">
              <div class="eagle-empty-card space-y-2.5">
                <p class="text-sm font-semibold text-slate-800">搜索请求失败</p>
                <p class="text-xs text-slate-500">请确认本地题库服务正常后重试。</p>
                <div class="pt-1 flex items-center justify-center gap-2">
                  <button type="button" onclick="retryServerLibrarySearch()" class="inline-flex items-center gap-1 px-3.5 py-1.5 rounded-lg text-xs text-emerald-700 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 font-semibold cursor-pointer transition-colors">重新搜索</button>
                  <button type="button" onclick="clearKeywordFilter()" class="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs text-slate-600 bg-white hover:bg-slate-50 border border-slate-200 font-medium cursor-pointer transition-colors">清空搜索</button>
                </div>
              </div>
            </div>
          `;
        }
        return;
      }
      if (filteredQuestions.length === 0 && serverSearchActive && serverSearchNextOffset !== null && filterState.keyword.trim()) {
        if (sentinel) {
          sentinel.outerHTML = `
            <div class="eagle-empty-wrap">
              <div class="eagle-empty-card space-y-2.5">
                <p class="text-sm font-semibold text-slate-800">前 ${serverSearchItems.length} 条命中中暂无符合当前筛选的题目</p>
                <p class="text-xs text-slate-500">全库关键词共命中 ${serverSearchTotal} 题，可以继续加载后续结果。</p>
                <div class="pt-1 flex items-center justify-center gap-2">
                  <button type="button" onclick="loadMoreServerSearchResults()" class="inline-flex items-center gap-1 px-3.5 py-1.5 rounded-lg text-xs text-emerald-700 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 font-semibold cursor-pointer transition-colors">继续查找更多命中</button>
                  <button type="button" onclick="resetAllFilters()" class="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs text-slate-600 bg-white hover:bg-slate-50 border border-slate-200 font-medium cursor-pointer transition-colors">清空所有筛选</button>
                </div>
              </div>
            </div>
          `;
        }
        return;
      }
      if (filteredQuestions.length === 0) {
        if (sentinel) {
          if (folderNodeLoading) {
            const expected = getActiveFolderExpectedCount();
            sentinel.innerText = expected > 0
              ? `正在载入当前目录试题… (0 / ${expected})`
              : '正在载入当前目录试题…';
            return;
          }
          const isFavFilter = filterState.smartFilter === 'favorites';
          const isRecentFilter = filterState.smartFilter === 'recent';
          const hasOtherNarrowingFilters = Boolean(
            filterState.keyword ||
            filterState.selectedTagIds.length > 0 ||
            filterState.excludedTagIds.length > 0 ||
            filterState.questionTypes.length > 0 ||
            filterState.difficultyStars.length > 0 ||
            filterState.difficultyMinStar ||
            filterState.hasAnswer ||
            filterState.hasAnalysis ||
            filterState.hasOneNote ||
            filterState.bodyMode ||
            filterState.datePreset ||
            filterState.dateFrom ||
            filterState.dateTo ||
            filterState.chapter ||
            filterState.tagAgePreset ||
            filterState.excludeUsedMode
          );
          const isBlankLibrary = questionsData.length === 0 && !hasActiveLibraryFilters();
          let emptyHtml = '';
          if (isRecentFilter) {
            const activeWin = resolveRecentWindowKey(filterState.recentWindow);
            const activeWinLabel = recentWindowLabel(activeWin);
            const onlyOneNote = Boolean(filterState.recentOnlyOneNote);
            const totalViewedEver = countRecentViewedQuestions('any', { onlyOneNote });
            if (totalViewedEver === 0 && !hasOtherNarrowingFilters) {
              const emptyTitle = onlyOneNote ? '还没有在 OneNote 做过题' : '还没有浏览过题目';
              const emptyDesc = onlyOneNote
                ? '在右侧栏点「记笔记」，或勾选题目「在 OneNote 连续做题」后，这里会自动按处理时间列出。'
                : '停留阅读 3 秒以上，或打开解析 / 快速审题 / 原卷 / 编辑 / OneNote 后，才会记入最近浏览，避免误点刷屏。';
              const offBtnHtml = onlyOneNote
                ? `<button type="button" onclick="toggleRecentOnlyOneNote()" class="inline-flex items-center gap-1.5 text-xs text-indigo-700 bg-indigo-50 hover:bg-indigo-100 px-3.5 py-1.5 rounded-lg font-semibold cursor-pointer border border-indigo-200 transition-colors">关闭「只看 OneNote」</button>`
                : '';
              emptyHtml = `
                <div class="eagle-empty-wrap">
                  <div class="eagle-empty-card space-y-2.5">
                    <div class="eagle-empty-icon is-filter">
                      <svg class="w-6 h-6" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8" d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z"/></svg>
                    </div>
                    <div class="text-sm font-semibold text-slate-800">${emptyTitle}</div>
                    <div class="text-xs text-slate-500 leading-relaxed">${emptyDesc}</div>
                    <div class="pt-1 flex items-center justify-center gap-2 flex-wrap">
                      ${offBtnHtml}
                      <button type="button" onclick="clearSmartFilter()" class="inline-flex items-center gap-1.5 text-xs text-emerald-700 bg-emerald-50 hover:bg-emerald-100 px-3.5 py-1.5 rounded-lg font-semibold cursor-pointer border border-emerald-200 transition-colors">
                        <span>←</span><span>返回全部题库</span>
                      </button>
                    </div>
                  </div>
                </div>
              `;
            } else {
              const expandBtnHtml = activeWin === '7d'
                ? `<button type="button" onclick="setRecentWindow('30d')" class="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs text-amber-800 bg-amber-50 hover:bg-amber-100 border border-amber-200 font-semibold cursor-pointer transition-colors">扩大到近 30 天</button>`
                : (activeWin === '30d'
                  ? `<button type="button" onclick="setRecentWindow('60d')" class="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs text-amber-800 bg-amber-50 hover:bg-amber-100 border border-amber-200 font-semibold cursor-pointer transition-colors">扩大到近 60 天</button>`
                  : (activeWin !== 'any'
                    ? `<button type="button" onclick="setRecentWindow('any')" class="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs text-amber-800 bg-amber-50 hover:bg-amber-100 border border-amber-200 font-semibold cursor-pointer transition-colors">${onlyOneNote ? '查看全部 OneNote 记录' : '查看全部浏览记录'}</button>`
                    : ''));
              const offBtnHtml = onlyOneNote
                ? `<button type="button" onclick="toggleRecentOnlyOneNote()" class="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs text-indigo-700 bg-indigo-50 hover:bg-indigo-100 border border-indigo-200 font-semibold cursor-pointer transition-colors">关闭「只看 OneNote」</button>`
                : '';
              const scopeLabel = onlyOneNote ? `最近浏览 · ${escapeHtml(activeWinLabel)} · OneNote 做题` : `最近浏览 · ${escapeHtml(activeWinLabel)}`;
              const titleText = hasOtherNarrowingFilters
                ? (filterState.keyword
                  ? `在「${scopeLabel}」中未找到「${escapeHtml(filterState.keyword)}」`
                  : `在「${scopeLabel}」中未找到匹配试题`)
                : `${escapeHtml(activeWinLabel)}内暂无${onlyOneNote ? ' OneNote 做题' : '浏览'}记录`;
              const descText = hasOtherNarrowingFilters
                ? '你可以扩大浏览时间范围，或者直接改在全部题库中查找（保留当前搜索与标签条件）。'
                : (onlyOneNote
                  ? `全部 OneNote 做题记录共有 ${totalViewedEver} 道题，可以切换更长的时间范围或关闭 OneNote 过滤。`
                  : `全部浏览记录共有 ${totalViewedEver} 道题，可以切换更长的时间范围查看。`);
              const searchAllBtnHtml = hasOtherNarrowingFilters
                ? `<button type="button" onclick="clearSmartFilter()" class="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs text-emerald-700 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 font-semibold cursor-pointer transition-colors">改在全部题库中查找</button>`
                : `<button type="button" onclick="clearSmartFilter()" class="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs text-slate-700 bg-white hover:bg-slate-50 border border-slate-200 font-medium cursor-pointer transition-colors">返回全部题库</button>`;
              const resetBtnHtml = hasOtherNarrowingFilters
                ? `<button type="button" onclick="resetAllFilters()" class="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs text-slate-600 bg-white hover:bg-slate-50 border border-slate-200 font-medium cursor-pointer transition-colors">清空所有筛选</button>`
                : '';
              emptyHtml = `
                <div class="eagle-empty-wrap">
                  <div class="eagle-empty-card space-y-2.5">
                    <div class="eagle-empty-icon is-filter">
                      <svg class="w-6 h-6" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8" d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z"/></svg>
                    </div>
                    <div class="text-sm font-semibold text-slate-800">${titleText}</div>
                    <div class="text-xs text-slate-500 leading-relaxed">${descText}</div>
                    <div class="pt-1 flex items-center justify-center gap-2 flex-wrap">
                      ${expandBtnHtml}
                      ${offBtnHtml}
                      ${searchAllBtnHtml}
                      ${resetBtnHtml}
                    </div>
                  </div>
                </div>
              `;
            }
          } else if (isFavFilter) {
            if (favoritesSet.size === 0 && !hasOtherNarrowingFilters) {
              emptyHtml = `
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
              `;
            } else {
              emptyHtml = `
                <div class="eagle-empty-wrap">
                  <div class="eagle-empty-card space-y-2.5">
                    <div class="mx-auto flex justify-center">${getHeartIconSvg(true, 'w-8 h-8')}</div>
                    <p class="text-sm font-semibold text-slate-800">在「我收藏的试题」中未找到匹配试题</p>
                    <p class="text-xs text-slate-500 leading-relaxed">当前收藏夹内没有符合附加搜索或筛选条件的题目。</p>
                    <div class="pt-1 flex items-center justify-center gap-2 flex-wrap">
                      <button type="button" onclick="clearSmartFilter()" class="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs text-emerald-700 bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 font-semibold cursor-pointer transition-colors">改在全部题库中查找</button>
                      <button type="button" onclick="resetAllFilters()" class="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs text-slate-600 bg-white hover:bg-slate-50 border border-slate-200 font-medium cursor-pointer transition-colors">清空所有筛选</button>
                    </div>
                  </div>
                </div>
              `;
            }
          } else if (isBlankLibrary) {
            emptyHtml = `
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
            `;
          } else {
            emptyHtml = `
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
          sentinel.outerHTML = emptyHtml;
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
          // 目录或后台还在补拉时别写「已呈现全部」—— 整批还没到，写了就是骗人。
          if (folderNodeLoading) {
            const expected = getActiveFolderExpectedCount();
            sentinel.innerText = expected > 0
              ? `正在载入当前目录试题… (${renderedQuestionCount} / ${Math.max(renderedQuestionCount, expected)})`
              : '正在载入当前目录试题…';
          } else {
            sentinel.innerText = libraryBackgroundPending
              ? `题库载入中… (${renderedQuestionCount} / ${libraryEffectiveTotal()})`
              : `— 已呈现全部 ${filteredQuestions.length} 道试题 —`;
          }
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
        } else if (folderNodeLoading) {
          const expected = getActiveFolderExpectedCount();
          sentinel.innerText = expected > 0
            ? `正在载入当前目录试题… (${renderedQuestionCount} / ${Math.max(renderedQuestionCount, expected)})`
            : '正在载入当前目录试题…';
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
    function renderBookSourceHintsHtml(q) {
      const folderType = filterState.folderType || '';
      if (folderType !== 'book' && folderType !== 'bookchapter' && folderType !== 'booksection') return '';
      const hints = [];
      if (folderType === 'book' || folderType === 'bookchapter') {
        const part = window.QBBookOrder && typeof window.QBBookOrder.sectionPart === 'function'
          ? window.QBBookOrder.sectionPart(q.section || q.chapter || '')
          : '';
        if (part) {
          hints.push(`<span class="book-part-badge ${part === '例题' ? 'is-example' : 'is-exercise'}">${escapeHtml(part)}</span>`);
        }
      }
      const hasRealPage = (Array.isArray(q.regions) && q.regions.length > 0)
        || Number(q.paperPage) > 0
        || Number(q.page) > 0
        || Number(q.sourcePageIdx) > 0;
      const page = (window.QBQuestionLocator && typeof window.QBQuestionLocator.pageOf === 'function')
        ? Number(window.QBQuestionLocator.pageOf(q)) || 0
        : (Number(q.sourcePage) || Number(q.paperPage) || Number(q.page) || 0);
      if (hasRealPage && page > 0) {
        const pageIdx = Number.isInteger(q.sourcePageIdx) ? q.sourcePageIdx : Math.max(0, page - 1);
        const title = `在原 PDF 中查看第 ${page} 页`;
        if (q.documentId) {
          hints.push(`<button type="button" onclick="event.stopPropagation(); openOriginalPaperModal('${escapeInlineJsArg(q.documentId)}', ${pageIdx}, '${escapeInlineJsArg(q.source || '')}', '${escapeInlineJsArg(q.id)}')" class="book-page-badge" title="${escapeHtml(title)}">P${page}</button>`);
        } else {
          hints.push(`<span class="book-page-badge" title="${escapeHtml(title)}">P${page}</span>`);
        }
      }
      return hints.length ? `<span class="book-source-hints">${hints.join('')}</span>` : '';
    }

    function renderSingleQuestionCardHtml(q, options) {
      const cardOptions = options || {};
      const compactExpanded = Boolean(cardOptions.compactExpanded);
      const compactHoverAttrs = compactExpanded
        ? ` data-compact-expanded="1" onmouseleave="maybeCollapseCompactRow('${q.id}')" onmouseenter="cancelCompactRowCollapse('${q.id}')"`
        : '';
      const compactCollapseBtnHtml = compactExpanded
        ? `<button type="button" onclick="event.stopPropagation(); collapseCompactRow('${q.id}')" class="px-2 py-0.5 rounded text-[11px] font-semibold text-slate-600 bg-slate-100 hover:bg-slate-200 border border-slate-200 cursor-pointer transition-colors" aria-label="收起为紧凑行" title="收起回紧凑单行">收起</button>`
        : '';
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
          ondblclick="openQuickLookModal('${q.id}', event)"
          oncontextmenu="openQuestionContextMenu(event, '${q.id}')"${compactHoverAttrs}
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
              ${qName ? `<span onclick="event.stopPropagation(); focusInspectorNameInput('${q.id}')" class="px-2 py-0.5 rounded bg-emerald-50 text-emerald-800 border border-emerald-200/80 font-bold text-xs truncate max-w-[240px] cursor-pointer hover:bg-emerald-100 transition-colors" data-tip-title="${escapeHtml(qName)}" data-tip-when-truncated="1">${escapeHtml(qName)}</span>` : ''}
              <span class="text-slate-300">·</span>
              <span class="text-slate-600 font-medium">${escapeHtml(q.questionType)}</span>
              ${renderBookSourceHintsHtml(q)}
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
                aria-label="${isFav ? '取消收藏' : '收藏此题'}"
              >
                ${getHeartIconSvg(isFav, 'w-3.5 h-3.5')}
              </button>
            </div>

            <div class="flex items-center gap-2 shrink-0 whitespace-nowrap qc-card-head-right">${compactCollapseBtnHtml}</div>
          </div>

          <!-- 题干与选项正文 (KaTeX 排版优雅呈现) -->
          <div class="eagle-q-stem text-slate-800 leading-relaxed overflow-x-auto">
            ${sanitizeMathHtml(q.content)}
          </div>

          <!-- 卡片标签与精简操作栏（置于解析区上方，避免展开/收起时顶动按钮位置；其余操作收纳进右键与···菜单） -->
          <div class="qc-card-footer mt-3 pt-2 flex items-center justify-between text-xs gap-2">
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
                aria-expanded="${isAnalysisExpanded ? 'true' : 'false'}"
                class="px-2.5 py-1 text-slate-600 hover:text-slate-900 hover:bg-slate-100 rounded font-medium transition-colors cursor-pointer shrink-0 whitespace-nowrap text-xs"
              >
                ${isAnalysisExpanded ? '收起解析' : '查看解析'}
              </button>

              ${q.sharedOneNoteIds?.length ? `<button onclick="event.stopPropagation(); openSharedOneNoteForQuestion('${q.id}')" class="px-2 py-1 text-violet-700 hover:bg-violet-50 rounded text-xs">作者笔记</button>` : ''}

              <button 
                id="btn_basket_${q.id}"
                onclick="event.stopPropagation(); toggleBasketItem('${q.id}')" 
                class="px-3 py-1 rounded-md font-semibold text-xs transition-all cursor-pointer shrink-0 whitespace-nowrap shadow-2xs ${
                  inBasket 
                    ? 'bg-emerald-600 text-white hover:bg-emerald-700' 
                    : 'bg-emerald-50 text-emerald-700 hover:bg-emerald-100 border border-emerald-200/80'
                }"
              >
                ${inBasket ? '✓ 已在试题篮' : '+ 试题篮'}
              </button>

              <button 
                type="button"
                onclick="event.stopPropagation(); openQuestionContextMenu(event, '${q.id}')" 
                class="eagle-card-more-btn text-slate-400 hover:text-slate-700 hover:bg-slate-100 rounded-full transition-colors cursor-pointer shrink-0"
                aria-label="更多操作"
                aria-haspopup="menu"
                aria-expanded="false"
              >
                <svg class="eagle-more-dots-icon" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
                  <circle cx="3.5" cy="8" r="1.25"/>
                  <circle cx="8" cy="8" r="1.25"/>
                  <circle cx="12.5" cy="8" r="1.25"/>
                </svg>
              </button>
            </div>
          </div>

          <!-- 展开的解析区 (内联 0ms 秒开) -->
          <div id="analysis_box_${q.id}" class="${isAnalysisExpanded ? '' : 'hidden'} mt-3 pt-3 border-t border-slate-100 text-xs">
            ${renderAnalysisContentHtml(q)}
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
          ondblclick="openQuickLookModal('${q.id}', event)"
          oncontextmenu="openQuestionContextMenu(event, '${q.id}')"
          class="compact-row bg-white rounded-lg border p-2.5 px-3 flex items-center justify-between gap-3 text-xs transition-all cursor-pointer shadow-2xs group hover:border-emerald-400 hover:shadow-xs ${
            isFocused ? 'border-emerald-500 shadow-sm ring-1 ring-emerald-500/20' : 'border-slate-200/90'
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
            ${qName ? `<span class="px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-800 border border-emerald-200/80 font-bold text-[11px] shrink-0 max-w-[160px] truncate" data-tip-title="${escapeHtml(qName)}" data-tip-when-truncated="1">${escapeHtml(qName)}</span>` : ''}
            <span class="px-1.5 py-0.5 rounded text-[10px] bg-slate-100 text-slate-700 font-medium shrink-0 whitespace-nowrap">${escapeHtml(q.questionType)}</span>
            ${renderBookSourceHintsHtml(q)}
            <span class="q-difficulty-stars text-amber-500 font-bold shrink-0 text-[11px] whitespace-nowrap transition-transform inline-block">${q.difficultyStars > 0 ? '★'.repeat(q.difficultyStars) : ''}</span>
            <div class="eagle-compact-stem truncate text-slate-700 font-serif flex-1 min-w-0 leading-normal text-xs"${q.isSourceImage ? '' : ` data-tip-title="${escapeHtml((q.rawStem || '').replace(/\n+/g, ' '))}" data-tip-when-truncated="1" data-tip-math="1"`}>
              ${inlineStemPreview(q)}
            </div>
          </div>

          <!-- 右侧：快捷操作按钮组 (防折行，在宽屏下辅助显示出处) -->
          <div class="flex items-center gap-1.5 shrink-0 whitespace-nowrap">
            ${Array.isArray(q.evidenceSources) && q.evidenceSources.length > 0 ? `<button type="button" onclick="event.stopPropagation(); openOriginalPaperModal('${escapeInlineJsArg(q.documentId || '')}', ${Number.isInteger(q.sourcePageIdx) ? q.sourcePageIdx : 0}, '${escapeInlineJsArg(q.source || '')}', '${escapeInlineJsArg(q.id)}')" class="px-1.5 py-0.5 rounded text-[10px] font-semibold text-amber-800 bg-amber-50 hover:bg-amber-100 border border-amber-200/90 cursor-pointer shrink-0">📄 ${1 + q.evidenceSources.length}源</button>` : ''}
            ${Array.isArray(q.variantPeers) && q.variantPeers.length > 0 ? `<button type="button" onclick="event.stopPropagation(); openDedupCenterModal('groups')" class="px-1.5 py-0.5 rounded text-[10px] font-semibold text-indigo-700 bg-indigo-50 border border-indigo-200/90 shrink-0 hover:bg-indigo-100 cursor-pointer" title="已绑定同源变式题组，组卷可一键换变式">🔄 变式(${1 + q.variantPeers.length})</button>` : ''}
            ${renderUsageBadgeHtml(q)}
            <span class="text-[10px] text-slate-400 truncate max-w-[90px] hidden xl:inline-block font-mono" data-tip-title="${escapeHtml(q.source)}" data-tip-when-truncated="1">${escapeHtml(q.source)}</span>
            <button
              type="button"
              onclick="event.stopPropagation(); toggleCompactRow('${q.id}')"
              class="px-2 py-0.5 inline-flex items-center gap-0.5 rounded text-[11px] font-semibold text-slate-600 bg-slate-50 hover:bg-emerald-50 hover:text-emerald-700 border border-slate-200/90 hover:border-emerald-300 cursor-pointer shrink-0 transition-colors"
              aria-label="展开为完整题卡"
              title="展开为完整题卡"
            >展开</button>
            <button 
              type="button"
              onclick="event.stopPropagation(); openQuestionContextMenu(event, '${q.id}')" 
              class="eagle-card-more-btn text-slate-400 hover:text-slate-700 hover:bg-slate-100 rounded-full transition-colors cursor-pointer shrink-0"
              aria-label="更多操作"
              aria-haspopup="menu"
              aria-expanded="false"
            >
              <svg class="eagle-more-dots-icon" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
                <circle cx="3.5" cy="8" r="1.25"/>
                <circle cx="8" cy="8" r="1.25"/>
                <circle cx="12.5" cy="8" r="1.25"/>
              </svg>
            </button>
            <button 
              id="compact_fav_btn_${q.id}"
              onclick="event.stopPropagation(); toggleFavorite('${q.id}')" 
              class="p-1 inline-flex items-center justify-center hover:bg-slate-100 rounded cursor-pointer shrink-0 transition-all ${isFav ? 'text-rose-500' : 'text-slate-400 hover:text-rose-500'}" 
              aria-label="${isFav ? '取消收藏' : '收藏试题'}"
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
        const allSolFigs = Array.isArray(savedSol.figures) ? savedSol.figures : [];
        const answerFigs = allSolFigs.filter(f => f && f.position === 'answer');
        const analysisFigs = allSolFigs.filter(f => f && f.position !== 'answer');
        const answerFigHtml = answerFigs.length && typeof SharedOneNote !== 'undefined'
          ? SharedOneNote.figuresHtml({ figures: answerFigs }, API_BASE)
          : '';
        const analysisFigHtml = analysisFigs.length && typeof SharedOneNote !== 'undefined'
          ? SharedOneNote.figuresHtml({ figures: analysisFigs }, API_BASE)
          : '';
        return `
          <div class="space-y-2 bg-emerald-50/45 p-3.5 rounded-lg border border-emerald-200">
            <div class="flex items-center justify-between gap-2">
              <span class="font-bold text-emerald-950 text-xs">✓ 【正式答案与解析】</span>
              <button onclick="event.stopPropagation(); openSolutionEditorForId('${q.id}')" class="text-emerald-700 hover:text-emerald-900 text-[11px] font-semibold flex items-center gap-1 cursor-pointer shrink-0">
                <span>✎ 编辑正式解析</span>
              </button>
            </div>
            ${savedSol.answer || answerFigHtml ? `<div class="font-semibold text-emerald-900 text-xs">【答案】${savedSol.answer ? escapeHtml(savedSol.answer) : ''}${answerFigHtml}</div>` : ''}
            ${savedSol.analysis ? `<div class="eagle-analysis-body text-slate-800 leading-relaxed font-serif text-xs">${renderEagleAnalysisWithFiguresHtml(savedSol.analysis, q.rawFigures, q.number || q.questionNumber || 1, { docId: q.documentId || '', number: q.number || q.questionNumber || 1, multi: figureMultiOf(q.documentId || '', q.number || q.questionNumber || 1) })}</div>` : ''}
            ${analysisFigHtml}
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
        if (typeof markQuestionIntentionallyViewed === 'function') markQuestionIntentionallyViewed(qid);
        box.classList.remove('hidden');
        if (btn) {
          btn.innerText = '收起解析';
          btn.setAttribute('aria-expanded', 'true');
        }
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
        if (btn) {
          btn.innerText = '查看解析';
          btn.setAttribute('aria-expanded', 'false');
        }
        expandedAnalysisQuestionIds.delete(qid);
        eagleVirtualList.measureMountedCards(false);
      }
    }

    // 紧凑速览：就地展开 / 收起题卡详情。展开后由虚拟列表局部重建该行并按实际高度重测。
    function toggleCompactRow(qid) {
      if (!qid) return;
      if (compactExpandedQuestionIds.has(qid)) {
        compactExpandedQuestionIds.delete(qid);
      } else {
        compactExpandedQuestionIds.add(qid);
        if (typeof markQuestionIntentionallyViewed === 'function') markQuestionIntentionallyViewed(qid);
      }
      eagleVirtualList.refreshSingleQuestion(qid);
    }

    function collapseCompactRow(qid) {
      if (!compactExpandedQuestionIds.has(qid)) return;
      compactExpandedQuestionIds.delete(qid);
      eagleVirtualList.refreshSingleQuestion(qid);
    }

    function cancelCompactRowCollapse(qid) {
      if (qid && compactRowCollapseTimers[qid]) {
        clearTimeout(compactRowCollapseTimers[qid]);
        delete compactRowCollapseTimers[qid];
      }
    }

    // 鼠标离开该行即延时收起；移回行内则取消，避免在按钮/详情间移动时闪烁。
    function maybeCollapseCompactRow(qid) {
      if (!qid || !compactExpandedQuestionIds.has(qid)) return;
      cancelCompactRowCollapse(qid);
      compactRowCollapseTimers[qid] = setTimeout(() => {
        delete compactRowCollapseTimers[qid];
        collapseCompactRow(qid);
      }, 260);
    }

    // 滚出可视区的展开题自动收起（在列表滚动回调里调用）。
    function collapseCompactRowsOutOfView() {
      const container = document.getElementById('questionListContainer');
      if (!container || compactExpandedQuestionIds.size === 0) return;
      const cRect = container.getBoundingClientRect();
      for (const qid of [...compactExpandedQuestionIds]) {
        const el = document.getElementById(`qcard_${qid}`);
        if (!el) continue;
        const rect = el.getBoundingClientRect();
        if (rect.bottom < cRect.top - 80 || rect.top > cRect.bottom + 80) {
          compactExpandedQuestionIds.delete(qid);
          eagleVirtualList.refreshSingleQuestion(qid);
        }
      }
    }

    // 通用剪贴板复制，支持现代 API 与 document.execCommand 健壮兜底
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

    function closeBatchMoreMenu(options = {}) {
      const menu = document.getElementById('batchMoreMenu');
      const btn = document.getElementById('batchMoreBtn');
      if (!menu) return;
      const wasOpen = !menu.classList.contains('hidden');
      menu.classList.add('hidden');
      menu.style.translate = '';
      if (btn) btn.setAttribute('aria-expanded', 'false');
      if (wasOpen && options && options.restoreFocus && btn && typeof btn.focus === 'function') {
        btn.focus();
      }
    }

    function toggleBatchMoreMenu(ev) {
      if (ev && typeof ev.stopPropagation === 'function') ev.stopPropagation();
      const menu = document.getElementById('batchMoreMenu');
      const btn = document.getElementById('batchMoreBtn');
      if (!menu || !btn) return;
      if (!menu.classList.contains('hidden')) {
        closeBatchMoreMenu();
        return;
      }
      menu.classList.remove('hidden');
      btn.setAttribute('aria-expanded', 'true');
      positionBatchMoreMenu();
    }

    function positionBatchMoreMenu() {
      const menu = document.getElementById('batchMoreMenu');
      if (!menu || menu.classList.contains('hidden')) return;

      menu.style.translate = '';
      const rect = menu.getBoundingClientRect();
      const pad = 12;
      if (rect.left < pad) {
        menu.style.translate = `${pad - rect.left}px`;
      } else if (rect.right > window.innerWidth - pad) {
        menu.style.translate = `${window.innerWidth - pad - rect.right}px`;
      }
    }

    window.addEventListener('resize', positionBatchMoreMenu);

    document.addEventListener('click', (ev) => {
      const menu = document.getElementById('batchMoreMenu');
      if (!menu || menu.classList.contains('hidden')) return;
      const target = ev.target;
      if (target && typeof target.closest === 'function' && target.closest('.batch-dock-more-wrap')) return;
      closeBatchMoreMenu();
    });

    document.addEventListener('keydown', (ev) => {
      if (ev.key !== 'Escape') return;
      const menu = document.getElementById('batchMoreMenu');
      if (!menu || menu.classList.contains('hidden')) return;
      ev.preventDefault();
      ev.stopPropagation();
      closeBatchMoreMenu({ restoreFocus: true });
    }, true);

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
        closeBatchMoreMenu();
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
      refreshFavoriteCounts();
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

      handle.addEventListener('dblclick', (ev) => {
        if (pane.classList.contains('collapsed')) return;
        ev.preventDefault();
        applyInspectorWidth(INSPECTOR_WIDTH_DEFAULT, { persist: true });
        if (typeof showToast === 'function') showToast('右侧属性栏已恢复默认宽度', 'info');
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

      handle.addEventListener('dblclick', (ev) => {
        if (side.classList.contains('collapsed')) return;
        ev.preventDefault();
        applySidebarWidth(SIDEBAR_WIDTH_DEFAULT, { persist: true });
        if (typeof showToast === 'function') showToast('左侧目录栏已恢复默认宽度', 'info');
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
      // 收起后按钮藏在 head 里，宽屏只剩窄栏；这里两个 id 都要认。
      const btn = document.getElementById('btnToggleInspector')
        || document.getElementById('btnToggleRightInspectorHead');
      const narrow = window.innerWidth <= INSPECTOR_COLLAPSE_BREAKPOINT;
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

    // 从 OneNote 回跳时，等卷子补载完再把题目对齐一次。用户自己滚动后就不再改位置。
    let pendingLocateQuestionId = '';
    let locateScrollToken = 0;

    function questionFolderNodeId(q) {
      if (!q) return '';
      const overrides = typeof readDocFolderOverrides === 'function' ? readDocFolderOverrides() : {};
      const matchedDoc = papersData.find(p => !p.folderHidden && (p.published || 0) > 0 && isQuestionInDocFolder(q, p.id, overrides));
      if (matchedDoc) {
        const isBook = (matchedDoc.materialType || 'exam') === 'book';
        return (isBook ? 'book:' : 'paper:') + matchedDoc.id;
      }
      const folder = readUserFolders().find(f => Array.isArray(f.questionIds) && f.questionIds.some(x => String(x) === String(q.id)));
      return folder ? ('userfolder:' + folder.id) : '';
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
      focusQuestion(targetId, { trackRecent: false });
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

    function focusQuestion(qid, options = {}) {
      const prevActiveId = currentActiveQuestionId;
      noteQuestionVisit(qid);
      currentActiveQuestionId = qid;
      const trackRecent = !options || options.trackRecent !== false;
      if (typeof cancelRecentQuestionDwell === 'function') cancelRecentQuestionDwell();
      if (qid && trackRecent && typeof scheduleRecentQuestionDwell === 'function') scheduleRecentQuestionDwell(qid);
      const FOCUS_CLASSES = ['border-emerald-500', 'shadow-sm', 'ring-1', 'ring-emerald-500/20'];
      const IDLE_BORDER_CLASSES = ['border-slate-200/80', 'border-slate-200/90'];
      // 卡片视图空闲态带 hover 边框，紧凑行不带；按容器自身类判断恢复哪一套，
      // 不能再靠整串 className 精确替换——紧凑行的空闲边框类和卡片不一致，替换会落空。
      function setFocused(card, on) {
        if (!card) return;
        const isCompact = card.classList.contains('compact-row');
        FOCUS_CLASSES.forEach((cls) => card.classList.toggle(cls, on));
        IDLE_BORDER_CLASSES.forEach((cls) => card.classList.remove(cls));
        if (on) return;
        card.classList.add(isCompact ? 'border-slate-200/90' : 'border-slate-200/80');
        if (!isCompact) card.classList.add('hover:border-slate-300');
      }
      if (prevActiveId && prevActiveId !== qid) {
        setFocused(document.getElementById(`qcard_${prevActiveId}`), false);
      }
      setFocused(document.getElementById(`qcard_${qid}`), true);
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
    /**
     * 右侧属性栏（详情页）：渲染 Eagle 风格 5 颗可点击评分控件（未评分为 0 星）
     */
    function resetInspectorDifficultyStars() {
      const curr = questionsData.find(q => q.id === currentActiveQuestionId) || questionsData[0];
      if (curr) {
        renderInspectorDifficultyStars(curr);
      }
    }

    const DIFFICULTY_LEGACY_KEY = 'qb-difficulty-overrides';

    /**
     * 把旧版只存在本机的星级一次性搬进题库快照（幂等、只补不退）。
     *
     * 搬失败的条目留在本机键里下次再试，成功的一条不留 —— 留着就会变成第二个真相源，
     * 库里改了星、本机还旧值，界面上到底显示哪个只能靠运气。
     */
    async function migrateLocalDifficultyOverrides() {
      let overrides = null;
      try {
        overrides = JSON.parse(localStorage.getItem(DIFFICULTY_LEGACY_KEY) || 'null');
      } catch (e) {
        overrides = null;
      }
      if (!overrides || typeof overrides !== 'object') return;
      const entries = Object.entries(overrides)
        .map(([id, stars]) => [String(id), parseInt(stars, 10)])
        .filter(([id, stars]) => id && stars >= 1 && stars <= 5);
      const leftover = {};
      let saved = 0;
      for (const [id, stars] of entries) {
        try {
          const res = await fetch(`${API_BASE}/api/library/${id}/difficulty`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'X-QB-Request': '1',
              'Referer': window.location.href
            },
            body: JSON.stringify({ stars })
          });
          // 404 = 这道题已不在正式题库，没什么可搬的，直接丢。
          if (res.ok || res.status === 404) saved += res.ok ? 1 : 0;
          else leftover[id] = stars;
        } catch (e) {
          leftover[id] = stars;
        }
      }
      try {
        if (Object.keys(leftover).length) localStorage.setItem(DIFFICULTY_LEGACY_KEY, JSON.stringify(leftover));
        else localStorage.removeItem(DIFFICULTY_LEGACY_KEY);
      } catch (e) { /* 隐私模式写不进去就算了，下次启动还会再试 */ }
      if (saved) showToast(`已把本机保存的 ${saved} 条评分并入题库`, 'success');
    }

    /**
     * 点击评分星星：支持设置 1~5 星；再次点击当前已选的同一颗星可取消评分（回到 0 星）
     *
     * 评分落在题库快照的 difficulty_stars 上（POST /api/library/<id>/difficulty），
     * 不再是浏览器 localStorage。先乐观更新界面，写库失败就回滚并说明原因 ——
     * 打星这种一次点击的动作等一个往返才变星，手感会很僵。
     */
    async function setQuestionDifficultyFromInspector(qid, newStars) {
      const q = questionsData.find(item => item.id === qid);
      if (!q) return;
      const clicked = Math.min(5, Math.max(1, parseInt(newStars, 10) || 0));
      const current = (q.difficultyStars >= 1 && q.difficultyStars <= 5) ? q.difficultyStars : 0;
      const stars = (current === clicked) ? 0 : clicked;
      const previous = current;
      q.difficultyStars = stars;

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

      try {
        const res = await fetch(`${API_BASE}/api/library/${q.id}/difficulty`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-QB-Request': '1',
            'Referer': window.location.href
          },
          body: JSON.stringify({ stars })
        });
        if (!res.ok) {
          let detail = '';
          try {
            const data = await res.json();
            detail = (data && data.error) || '';
          } catch (e) { /* 非 JSON 错误体就只报状态码 */ }
          throw new Error(detail || `HTTP ${res.status}`);
        }
      } catch (err) {
        q.difficultyStars = previous;
        renderInspectorDifficultyStars(q);
        updateQuestionCardDifficultyDisplay(q);
        if (
          (typeof filterState !== 'undefined') && (
            filterState.sortBy === 'difficulty' ||
            (filterState.difficultyStars && filterState.difficultyStars.length > 0) ||
            filterState.difficultyMinStar
          )
        ) {
          applyFilters();
        }
        showToast(`评分没存进题库：${err.message}`, 'error');
        return;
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
    window.setQuestionDifficultyFromInspector = setQuestionDifficultyFromInspector;
    window.renderInspectorDifficultyStars = renderInspectorDifficultyStars;
    window.repaintInspectorDifficultyStars = repaintInspectorDifficultyStars;

    /**
     * 解析教材试题在左侧目录树中的最末级节点与完整层级路径
     * @param {Object} q 试题对象
     * @param {Object} bookDoc 教材资料对象
     * @returns {{ leafLabel: string, fullPath: string, chapterKey: string, sectionName: string, hasSectionNode: boolean }}
     */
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
          if (typeof clearFolderTreeSearch === 'function') clearFolderTreeSearch();
          else {
            folderTreeState.search = '';
            const searchEl = document.getElementById('treeSearchInput');
            if (searchEl) searchEl.value = '';
          }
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
        if (typeof clearFolderTreeSearch === 'function') clearFolderTreeSearch();
        else {
          folderTreeState.search = '';
          const searchEl = document.getElementById('treeSearchInput');
          if (searchEl) searchEl.value = '';
        }
      }
      if (filterState.keyword && typeof clearUnifiedSearchKeyword === 'function') clearUnifiedSearchKeyword();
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
        if (typeof clearFolderTreeSearch === 'function') clearFolderTreeSearch();
        else {
          folderTreeState.search = '';
          const searchEl = document.getElementById('treeSearchInput');
          if (searchEl) searchEl.value = '';
        }
      }
      if (filterState.keyword && typeof clearUnifiedSearchKeyword === 'function') clearUnifiedSearchKeyword();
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
      const matchedDocs = papersData.filter(p => !p.folderHidden && (p.published || 0) > 0 && isQuestionInDocFolder(q, p.id, overrides));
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
          const folderMiniSvg = '<svg class="w-3 h-3 shrink-0 opacity-70" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg>';
          docPills.push(`
            <span class="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-700 px-2 py-0.5 text-[11px] font-medium transition-colors max-w-full">
              <button type="button" onclick="navigateToInspectorBookTarget('${escapeInlineJsArg(p.id)}', '${escapeInlineJsArg(leafInfo.chapterKey)}', '${escapeInlineJsArg(leafInfo.sectionName)}')" class="inline-flex items-center gap-1 min-w-0 truncate cursor-pointer hover:text-emerald-700" data-tip-title="${escapeHtml(leafInfo.leafLabel)}" data-tip-body="${escapeHtml(leafInfo.fullPath)} · 点击定位" data-tip-when-truncated="1"${alwaysTip}>${folderMiniSvg}<span class="truncate">${escapeHtml(leafInfo.leafLabel)}</span></button>
              <button type="button" onclick="event.stopPropagation(); removeQuestionsFromDocFolder(['${escapeInlineJsArg(q.id)}'], '${escapeInlineJsArg(p.id)}')" class="text-slate-400 hover:text-rose-600 font-bold leading-none px-0.5 cursor-pointer shrink-0" aria-label="移出文件夹">×</button>
            </span>
          `);
          return;
        }
        const fullPath = `试卷 / ${p.name}`;
        const paperMiniSvg = '<svg class="w-3 h-3 shrink-0 opacity-70" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg>';
        docPills.push(`
          <span class="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-700 px-2 py-0.5 text-[11px] font-medium transition-colors max-w-full">
            <button type="button" onclick="navigateToInspectorFolderNode('${escapeInlineJsArg(nodeId)}')" class="inline-flex items-center gap-1 min-w-0 truncate cursor-pointer hover:text-emerald-700" data-tip-title="${escapeHtml(p.name)}" data-tip-body="${escapeHtml(fullPath)} · 点击定位" data-tip-when-truncated="1" data-tip-always="1">${paperMiniSvg}<span class="truncate">${escapeHtml(p.name)}</span></button>
            <button type="button" onclick="event.stopPropagation(); removeQuestionsFromDocFolder(['${escapeInlineJsArg(q.id)}'], '${escapeInlineJsArg(p.id)}')" class="text-slate-400 hover:text-rose-600 font-bold leading-none px-0.5 cursor-pointer shrink-0" aria-label="移出文件夹">×</button>
          </span>
        `);
      });

      // 兜底：当题目携带 documentId 但未匹配到已加载的 papersData 条目，且未被手动移出时，展示来源试卷最末级名
      if (!matchedDocs.length && q.documentId) {
        const sourceDoc = papersData.find(p => String(p.id) === String(q.documentId));
        const ov = overrides[String(q.documentId)];
        const isRemoved = ov && Array.isArray(ov.removed) && ov.removed.includes(qidStr);
        if (!isRemoved && q.source && !(sourceDoc && sourceDoc.folderHidden)) {
          const sec = String(q.section || '').trim();
          const leafLabel = sec || q.source;
          const fullPath = sec ? `${q.source} / ${sec}` : q.source;
          const alwaysTip = fullPath && fullPath !== leafLabel ? ' data-tip-always="1"' : '';
          const fallbackMiniSvg = '<svg class="w-3 h-3 shrink-0 opacity-70" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg>';
          docPills.push(`
            <span class="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-700 px-2 py-0.5 text-[11px] font-medium transition-colors max-w-full">
              <button type="button" onclick="locateQuestionFolderInTree('${escapeInlineJsArg(q.id)}')" class="inline-flex items-center gap-1 min-w-0 truncate cursor-pointer hover:text-emerald-700" data-tip-title="${escapeHtml(leafLabel)}" data-tip-body="${escapeHtml(fullPath)} · 点击定位" data-tip-when-truncated="1"${alwaysTip}>${fallbackMiniSvg}<span class="truncate">${escapeHtml(leafLabel)}</span></button>
              <button type="button" onclick="event.stopPropagation(); removeQuestionsFromDocFolder(['${escapeInlineJsArg(q.id)}'], '${escapeInlineJsArg(q.documentId)}')" class="text-slate-400 hover:text-rose-600 font-bold leading-none px-0.5 cursor-pointer shrink-0" aria-label="移出文件夹">×</button>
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
        const ufMiniSvg = '<svg class="w-3 h-3 shrink-0 text-emerald-700/80" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg>';
        return `
          <span class="inline-flex items-center gap-1 rounded-md border border-emerald-200/80 bg-emerald-50/70 hover:bg-emerald-100/70 text-emerald-900 px-2 py-0.5 text-[11px] font-medium transition-colors max-w-full">
            <button type="button" onclick="navigateToInspectorFolderNode('userfolder:${escapeInlineJsArg(f.id)}')" class="inline-flex items-center gap-1 min-w-0 truncate cursor-pointer hover:text-emerald-700" data-tip-title="${escapeHtml(f.name)}" data-tip-body="${escapeHtml(fullPath)} · 点击定位" data-tip-when-truncated="1"${alwaysTip}>${ufMiniSvg}<span class="truncate">${escapeHtml(f.name)}</span></button>
            <button type="button" onclick="event.stopPropagation(); removeQuestionsFromUserFolder(['${escapeInlineJsArg(q.id)}'], '${escapeInlineJsArg(f.id)}')" class="text-emerald-500 hover:text-rose-600 font-bold leading-none px-0.5 cursor-pointer shrink-0" aria-label="移出文件夹">×</button>
          </span>
        `;
      });

      const allPills = docPills.concat(userPills).join('');
      const emptyHint = allPills ? '' : `<span class="text-[11px] text-slate-400">未归入文件夹</span>`;
      const addBtn = `<button type="button" onclick="openFolderPickerForQuestions(['${escapeInlineJsArg(q.id)}'])" class="inline-flex items-center justify-center w-6 h-6 rounded-md border border-dashed border-slate-300 text-slate-500 hover:border-emerald-500 hover:text-emerald-700 hover:bg-emerald-50 text-xs font-bold cursor-pointer transition-colors" aria-label="添加到文件夹">+</button>`;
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
    }

    function toggleQuestionMetaCard(event) {
      if (event) event.stopPropagation();
      questionMetaCardOpen = !questionMetaCardOpen;
      try {
        localStorage.setItem('eagle_question_meta_open', questionMetaCardOpen ? '1' : '0');
      } catch (_) {}
      syncQuestionMetaCardUI();
    }

    // 题库的 links 可能被 CLI、别的工作台标签页或导入流程改过。打开右栏时按题静默对齐一次，
    // 不然用户得按 Ctrl+F5 才能看见刚写进去的链接 —— 写入的信息应当自己浮出来。
    const INSPECTOR_LINK_SYNC_TTL_MS = 8000;
    const inspectorLinkSyncAt = new Map();
    function syncInspectorLinksFromServer(q, options) {
      if (!q || !isPublicationId(q.id)) return;
      const key = String(q.id);
      const now = Date.now();
      const minGap = (options && options.force) ? 3000 : INSPECTOR_LINK_SYNC_TTL_MS;
      if (now - (inspectorLinkSyncAt.get(key) || 0) < minGap) return;
      inspectorLinkSyncAt.set(key, now);
      fetch(`${API_BASE}/api/library/${encodeURIComponent(key)}?light=1`, {
        headers: { 'X-QB-Request': '1', 'Referer': window.location.href }
      }).then(res => (res.ok ? res.json() : null)).then(data => {
        const pub = data && data.publication;
        if (!pub) return;
        const links = Array.isArray(pub.links)
          ? pub.links.filter(item => String((item && item.url) || '').trim())
          : [];
        q.links = links;
        const saved = readQuestionAnnotations()[key] || {};
        const local = (field) => (saved[field] !== undefined ? String(saved[field]) : '');
        // 本机还留着没同步上的值（上次保存失败），本机优先，别被服务器的盖掉
        const hasLocal = !!(local('url') || local('name') || local('note'));
        let metaChanged = false;
        if (typeof pub.display_name === 'string' && !local('name') && String(q.userName || '') !== pub.display_name) {
          q.userName = pub.display_name;
          metaChanged = true;
        }
        if (typeof pub.note === 'string' && !local('note') && String(q.userNote || '') !== pub.note) {
          q.userNote = pub.note;
          metaChanged = true;
        }
        if (String(currentActiveQuestionId) !== key) return;
        const active = document.activeElement;
        const typing = !!(active && /^(INPUT|TEXTAREA)$/.test(active.tagName));
        if (typing || hasLocal) return;
        const input = document.getElementById('inspectorUrlInput');
        if (input) {
          const next = serverQuestionUrl(q);
          if (input.value !== next) {
            input.value = next;
            if (typeof updateInspectorUrlActions === 'function') updateInspectorUrlActions();
          }
        }
        // 名称变了得重画一次右栏，标题/卡片都跟着新名字走
        if (metaChanged) renderRightInspector();
      }).catch(() => {});
    }

    // 从别的窗口、终端或另一次导入回到本页时，把当前题的链接再对一次
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('focus', () => {
        const q = currentActiveQuestionId
          ? (questionsData.find(x => String(x.id) === String(currentActiveQuestionId)) || null)
          : null;
        if (q) syncInspectorLinksFromServer(q, { force: true });
      });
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
        window.renderQuestionRelations?.(null);
        idleCardEl?.classList.add('hidden');
        tagSectionEl?.classList.remove('hidden');
        aiSectionEl?.classList.remove('hidden');
        titleEl.innerText = '批量打标模式';
        setEagleTip(titleEl, { title: '批量打标模式', whenTruncated: true });
        if (badgeEl) {
          badgeEl.innerText = `${selectedQuestionIds.size} 题`;
          badgeEl.classList.remove('hidden');
        }
        topMetaEl?.classList.add('hidden');
        metaCard?.classList.add('hidden');
        renderInspectorFolders(null);
        renderInspectorOneNoteBox(null);
      } else {
        const explicitCurr = currentActiveQuestionId
          ? (questionsData.find(q => q.id === currentActiveQuestionId) || null)
          : null;
        const curr = explicitCurr || questionsData[0];
        window.renderQuestionRelations?.(explicitCurr?.id || null, API_BASE, locateSimilarQuestionInEagle, ids => {
          const missing = ids.filter(id => !basketQuestionIds.has(id));
          if (!missing.length) { showToast('这条问题链已在试题篮中。', 'info'); return; }
          if (!window.confirm(`主线与引导子问共 ${ids.length} 题。按顺序追加 ${missing.length} 题，已选题位置保持不变。继续吗？`)) return;
          missing.forEach(id => basketQuestionIds.add(id));
          try { localStorage.setItem('qb-basket', JSON.stringify([...basketQuestionIds])); } catch (e) {}
          updateBasketBadges();
          applyFilters();
          showToast(`已加入 ${missing.length} 题。`, 'success');
        });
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
          // 顺手和题库对一次链接，别让刚写进去的链接等一次硬刷新
          syncInspectorLinksFromServer(curr);
          if (nameInput) nameInput.value = ann.name || '';
          const heading = inspectorHeading(curr, ann.name);
          titleEl.innerText = heading.text;
          if (heading.tipTitle || heading.tipBody || heading.text) {
            setEagleTip(titleEl, {
              title: heading.tipTitle || heading.text,
              body: heading.tipBody || '',
              whenTruncated: !heading.tipBody
            });
          } else {
            setEagleTip(titleEl, '');
          }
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
              <button type="button" onclick="event.stopPropagation(); removeTagFromCurrent('${t.id}')" class="text-slate-400 hover:text-slate-700 cursor-pointer leading-none" aria-label="移除标签">×</button>
            </span>
          `).join('');
        const addTitle = isBatch ? '批量追加标签 (T)' : '添加标签 (T)';
        const addBtn = `<button type="button" id="eagleTagAddBtn" class="eagle-tag-add-btn${tagComposeOpen ? ' hidden' : ''}" onclick="openTagCompose()" data-tip-title="${escapeHtml(addTitle)}" data-tip-always="1" aria-label="${escapeHtml(addTitle)}">+</button>`;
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
          parts.push(renderAiTagFailure(suggestion.message));
        } else if (suggestion && (suggestion.status === 'queued' || suggestion.status === 'running') && (aiTagPollingPausedQuestions.has(activeQ.id) || isTagSuggestionStale(suggestion))) {
          parts.push(`<span class="eagle-ai-hint is-warn">上次排队没有出结果 · 可重新生成</span>`);
        } else if (suggestion && suggestion.status === 'stale') {
          const staleReason = String(suggestion.message || '').trim();
          const staleText = staleReason ? `这批建议已失效：${staleReason}` : '这批建议已过期 · 可重新生成';
          parts.push(`<span class="eagle-ai-hint is-warn">${escapeHtml(staleText)}</span>`);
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
            parts.push(`<div class="flex flex-wrap items-center gap-2"><button id="aiTagRegenBtn" type="button" onclick="regenerateTagSuggestions('${activeQ.id}')" class="eagle-ai-action${failedSuggestion ? '' : ' is-primary'}">${genIcon}<span>${genLabel}</span></button></div>`);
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
    async function assignTagsToQuestion(q, addIds, removeIds, { deferRender = false } = {}) {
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
        const result = await res.json();
        recordTagUndo(result, [q.id]);
        await refreshQuestionFromServer(q);
        if (!deferRender) {
          renderRightInspector();
          applyFilters({ preserveQuestionPosition: true });
          renderFolderTree();
        }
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
    // 待采纳的 AI 标签建议。
    // 关键：resolve 接口的 indices 指的是「建议批次原始数组」的下标，
    // 前端过滤掉已采纳项后下标会错位，所以这里把原始下标一起带出来。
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
          if (body && (body.partial_stale || body.stale)) {
            renderRightInspector();
            showToast(msg, body.partial_stale ? 'info' : 'error');
            return;
          }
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
      return ok;
    }

    async function removeTagFromCurrent(tagId) {
      const activeQ = questionsData.find(q => q.id === currentActiveQuestionId);
      if (!activeQ) return;
      const ok = await assignTagsToQuestion(activeQ, [], [tagId]);
      if (ok) {
        showToast('已移除标签', 'success');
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
    let tagSuggestSaving = false;
    /** Eagle：平时只显示胶囊 +「+」；点 + / 按 T 才展开输入。 */
    let tagComposeOpen = false;
    let tagSuggestBound = false;

    /** 取当前题已贴的标签 id 集合（联想时要把它们标成「已贴」）。 */
    function currentQuestionTagIds() {
      if (selectedQuestionIds.size > 1) {
        const selected = questionsData.filter(q => selectedQuestionIds.has(q.id));
        return new Set((selected[0]?.tags || []).map(tag => tag.id)
          .filter(id => selected.every(q => (q.tags || []).some(tag => tag.id === id))));
      }
      const activeQ = questionsData.find(q => q.id === currentActiveQuestionId);
      return new Set((activeQ?.tags || []).map(t => t.id));
    }

    /**
     * 一个标签能被哪些字符串命中。
     * 后端已经算好 pinyin / initials / search_keys，这里只做兜底，
     * 免得后端没带这些字段时整个联想直接失效。
     */
    /** 拼音/别名匹配：查询串命中任意一个 key 即算匹配。 */
    /** 没有题目再用的自建标签默认不参与模糊联想，避免误建的「平行」压过「平行四边形」；用户精确输入同名时仍会命中。 */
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
      const pool = tagCatalogue.filter(t => t.active !== false && (
        !tagIsUnusedCustom(t)
        || String(t.name || '').trim().toLowerCase() === q
      ));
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
      const count = tagSuggestMatches.length;
      const next = tagSuggestHighlight < 0
        ? (step > 0 ? 0 : count - 1)
        : (tagSuggestHighlight + step + count) % count;
      setTagSuggestHighlight(next);
      const active = document.querySelector('#tagSuggestDropdown [data-tag-index="' + tagSuggestHighlight + '"]');
      if (active) active.scrollIntoView({ block: 'nearest' });
    }

    function setTagSuggestHighlight(index) {
      tagSuggestHighlight = index;
      // 更新原有节点，鼠标移入时不能替换即将被点击的按钮。
      document.querySelectorAll('#tagSuggestDropdown [data-tag-index]').forEach(button => {
        const active = Number(button.dataset.tagIndex) === index;
        button.classList.toggle('bg-emerald-50', active);
        button.classList.toggle('text-emerald-900', active);
        button.classList.toggle('text-slate-700', !active);
        button.classList.toggle('hover:bg-slate-50', !active);
      });
    }

    /** 在目录里新建标签，然后立刻贴到当前题上。 */
    async function createTagAndApply(rawName) {
      const name = (rawName || '').trim();
      if (!name) return;
      const batchIds = selectedQuestionIds.size > 1 ? [...selectedQuestionIds] : null;
      const activeQ = questionsData.find(q => q.id === currentActiveQuestionId);
      if (!activeQ && !batchIds) { showToast('请先在中间列表选中一道题', 'error'); return; }
      const targetName = name.toLowerCase();
      // 目录里已有同名标签（忽略大小写，包括还没贴题的自定义标签）时直接贴它，别重复建到后端报唯一约束。
      const existing = tagCatalogue.find(t => t && t.active !== false && String(t.name || '').trim().toLowerCase() === targetName);
      if (existing) {
        if (batchIds) return await assignTagToQuestions(existing.id, batchIds);
        const okExisting = await assignTagsToQuestion(activeQ, [existing.id], []);
        if (okExisting) showToast(`已贴上标签「${existing.name}」`, 'success');
        return okExisting;
      }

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
        if (batchIds) return await assignTagToQuestions(created.id, batchIds);
        const ok = await assignTagsToQuestion(activeQ, [created.id], []);
        if (ok) showToast(`已新建并贴上标签「${created.name}」`, 'success');
        return ok;
      } catch (e) {
        showToast('新建标签失败：' + e.message, 'error');
      }
    }

    /** 绿条优先：已经用上下键落到某一条时，就贴那一条，不要退回输入框里的原文。 */
    /** Enter：绿条优先，其次精确匹配，最后才按输入新建。 */
    async function commitTagSuggest(choice) {
      const input = document.getElementById('tagAutocompleteInput');
      if (!input || tagSuggestSaving) return;
      const query = (input.value || '').trim();
      const picked = choice || pickTagSuggestTarget(query, tagSuggestMatches, tagSuggestHighlight);
      if (picked.kind === 'none') { hideTagSuggestDropdown(); return; }
      if (picked.kind === 'match' && picked.tag._alreadyApplied) {
        showToast('该题已有此标签', 'info');
        return;
      }
      tagSuggestSaving = true;
      try {
        let saved;
        if (picked.kind === 'create') {
          saved = await createTagAndApply(picked.name);
        } else if (selectedQuestionIds.size > 1) {
          saved = await assignTagToQuestions(picked.tag.id, [...selectedQuestionIds]);
        } else {
          saved = await addTagToCurrent(picked.tag.id);
        }
        if (saved && tagComposeOpen && input.value.trim() === query) {
          input.value = '';
          hideTagSuggestDropdown();
        }
      } finally {
        tagSuggestSaving = false;
      }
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
        if (evt.isComposing || evt.keyCode === 229) return;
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
          evt.stopPropagation();
          closeTagCompose();
          document.getElementById('eagleTagAddBtn')?.focus();
          return;
        }
      });
      box.addEventListener('mouseover', (evt) => {
        const item = evt.target.closest('[data-tag-index]');
        if (!item || !box.contains(item)) return;
        const index = Number(item.getAttribute('data-tag-index'));
        if (!Number.isFinite(index) || index === tagSuggestHighlight) return;
        setTagSuggestHighlight(index);
      });
      // 点击时保留输入焦点，提交以点击的标签编号为准。
      box.addEventListener('mousedown', (evt) => {
        if (evt.button === 0 && evt.target.closest('[data-tag-create], [data-tag-id]')) evt.preventDefault();
      });
      box.addEventListener('click', (evt) => {
        const createBtn = evt.target.closest('[data-tag-create]');
        const item = evt.target.closest('[data-tag-id]');
        if (createBtn) {
          void commitTagSuggest({ kind: 'create', name: createBtn.dataset.tagCreate });
          return;
        }
        if (!item) return;
        const tag = tagSuggestMatches.find(entry => String(entry.id) === item.dataset.tagId);
        if (tag) void commitTagSuggest({ kind: 'match', tag });
      });
      input.addEventListener('blur', () => {
        // 延后关闭，给点击下拉项留出时间；空内容则收起回「+」态
        setTimeout(() => {
          if (document.activeElement === input || box.contains(document.activeElement)) return;
          hideTagSuggestDropdown();
          if (String(input.value || '').trim()) return;
          closeTagCompose({ silent: true });
        }, 160);
      });
    }

    function openTagCompose(opts) {
      const wrap = document.getElementById('tagAutocompleteWrap');
      const addBtn = document.getElementById('eagleTagAddBtn');
      const input = document.getElementById('tagAutocompleteInput');
      if (!wrap || !input || (selectedQuestionIds.size < 2 && !currentActiveQuestionId)) return;
      if (focusMode) toggleFocusMode();
      const inspectorBody = document.getElementById('inspectorBody');
      if (inspectorBody && getComputedStyle(inspectorBody).display === 'none') toggleRightInspector();
      tagComposeOpen = true;
      wrap.classList.remove('hidden');
      if (addBtn) addBtn.classList.add('hidden');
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
    function applySmartFolder(key) {
      filterState.paperId = '';
      filterState.paperName = '';
      sortAndRenderPapers();

      document.querySelectorAll('.sf-item').forEach(el => {
        el.className = 'sf-item flex items-center justify-between px-2.5 py-1.5 rounded-md text-slate-600 hover:bg-slate-100 transition-colors cursor-pointer text-xs';
      });

      filterState.smartFilter = (key === 'all') ? '' : key;
      filterState.recentWindow = (key === 'recent') ? readPreferredRecentWindow() : '';
      filterState.recentOnlyOneNote = false;
      if (key === 'favorites' || key === 'onenote' || key === 'recent') {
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
        if (key === 'recent') void ensureRecentViewedLoaded(filterState.recentWindow);
      }
    }

    function clearSmartFilter() {
      if (typeof cancelRecentQuestionDwell === 'function') cancelRecentQuestionDwell();
      document.getElementById('dropdownRecentWindow')?.classList.add('hidden');
      filterState.smartFilter = '';
      filterState.recentWindow = '';
      filterState.recentOnlyOneNote = false;
      if (folderTreeState.activeId && (folderTreeState.activeId.startsWith('smart:') || folderTreeState.activeId.startsWith('custom:'))) {
        folderTreeState.activeId = 'all';
        filterState.folderType = 'all';
      }
      if (typeof renderFolderTree === 'function') renderFolderTree();
      if (typeof updateFavoritesBadge === 'function') updateFavoritesBadge();
      applyFilters();
    }

    function setRecentWindow(windowKey) {
      const clean = writePreferredRecentWindow(windowKey);
      filterState.smartFilter = 'recent';
      filterState.recentWindow = clean;
      filterState.folderType = 'smart';
      folderTreeState.activeId = 'smart:recent';
      document.getElementById('dropdownRecentWindow')?.classList.add('hidden');
      if (typeof renderFolderTree === 'function') renderFolderTree();
      updateRecentViewBadges();
      applyFilters();
      if (typeof ensureRecentViewedLoaded === 'function') {
        void ensureRecentViewedLoaded(clean, { onlyOneNote: Boolean(filterState.recentOnlyOneNote) });
      }
    }

    function toggleRecentOnlyOneNote(event, opts) {
      if (event) event.stopPropagation();
      const activeWin = resolveRecentWindowKey(filterState.recentWindow);
      filterState.smartFilter = 'recent';
      filterState.recentWindow = activeWin;
      filterState.recentOnlyOneNote = !filterState.recentOnlyOneNote;
      filterState.folderType = 'smart';
      folderTreeState.activeId = 'smart:recent';
      document.getElementById('dropdownRecentWindow')?.classList.add('hidden');
      if (typeof renderFolderTree === 'function') renderFolderTree();
      updateRecentViewBadges();
      applyFilters();
      if (opts && opts.keepMenuOpen) {
        toggleRecentWindowMenu(null, { forceOpen: true });
      }
      if (typeof ensureRecentViewedLoaded === 'function') {
        void ensureRecentViewedLoaded(activeWin, { onlyOneNote: Boolean(filterState.recentOnlyOneNote) });
      }
    }

    function toggleRecentWindowMenu(event, opts) {
      if (event) event.stopPropagation();
      const menu = document.getElementById('dropdownRecentWindow');
      if (!menu) return;
      const forceOpen = Boolean(opts && opts.forceOpen);
      const wasHidden = menu.classList.contains('hidden');
      document.querySelectorAll('.dropdown-menu').forEach(d => {
        if (d !== menu) d.classList.add('hidden');
      });
      if (typeof closeSortMenu === 'function') closeSortMenu();
      if (!wasHidden && !forceOpen) {
        menu.classList.add('hidden');
        return;
      }
      const activeWin = resolveRecentWindowKey(filterState.recentWindow);
      const onlyOneNote = Boolean(filterState.recentOnlyOneNote);
      const nonRecentSpec = Object.assign({}, filterState, { smartFilter: '', recentWindow: '', recentOnlyOneNote: false });
      const baseCache = buildFilterMembershipCache(nonRecentSpec);
      const baseList = questionsData.filter(q => questionMatchesFilterSpec(q, nonRecentSpec, baseCache));
      const localMap = buildLocalRecentMap();
      const nowMs = Date.now();
      const viewCache = { recentLocalMap: localMap, nowMs };
      const countFor = (winKey, useOneNote = onlyOneNote) => {
        let n = 0;
        for (let i = 0; i < baseList.length; i++) {
          if (questionMatchesRecentWindow(baseList[i], winKey, viewCache, { onlyOneNote: useOneNote })) n += 1;
        }
        return n;
      };
      const renderRow = (opt) => {
        const isActive = activeWin === opt.key;
        const cnt = countFor(opt.key, onlyOneNote);
        const rowCls = isActive
          ? 'bg-amber-50 text-amber-900 font-semibold border border-amber-200/80'
          : 'text-slate-700 hover:bg-slate-100 border border-transparent';
        const check = isActive ? '<span class="text-amber-700 font-bold ml-1">\u2713</span>' : '';
        return `
          <button type="button" onclick="setRecentWindow('${opt.key}')" class="w-full flex items-center justify-between gap-2 px-2 py-1.5 rounded-md text-xs cursor-pointer transition-colors ${rowCls}">
            <span class="truncate">${escapeHtml(opt.label)}${check}</span>
            <span class="text-[10px] tabular-nums ${isActive ? 'text-amber-700' : 'text-slate-400'}">${cnt} 题</span>
          </button>
        `;
      };
      const recentRows = RECENT_VIEW_OPTIONS.filter(o => o.group === 'recent').map(renderRow).join('');
      const olderRows = RECENT_VIEW_OPTIONS.filter(o => o.group === 'older').map(renderRow).join('');
      const oneNoteWinCount = countFor(activeWin, true);
      const oneNoteRowCls = onlyOneNote
        ? 'bg-indigo-50 text-indigo-900 font-semibold border border-indigo-200'
        : 'text-slate-700 hover:bg-slate-100 border border-transparent';
      const oneNoteBoxCls = onlyOneNote
        ? 'bg-indigo-600 border-transparent text-white'
        : 'bg-white border-slate-300';
      const oneNoteOverlayRow = `
        <div class="my-1 border-t border-slate-100"></div>
        <div class="px-2 pt-0.5 pb-1 text-[10px] font-bold text-slate-400">叠加筛选</div>
        <button
          id="btnRecentOnlyOneNote"
          type="button"
          role="menuitemcheckbox"
          aria-checked="${onlyOneNote ? 'true' : 'false'}"
          onclick="toggleRecentOnlyOneNote(event, { keepMenuOpen: true })"
          class="w-full flex items-center justify-between gap-2 px-2 py-1.5 rounded-md text-xs cursor-pointer transition-colors ${oneNoteRowCls}"
        >
          <span class="inline-flex items-center gap-1.5 min-w-0">
            <span class="inline-flex items-center justify-center w-3.5 h-3.5 rounded border text-[10px] leading-none shrink-0 ${oneNoteBoxCls}">${onlyOneNote ? '\u2713' : ''}</span>
            <span class="truncate">最近在 OneNote 做题</span>
          </span>
          <span class="text-[10px] tabular-nums shrink-0 ${onlyOneNote ? 'text-indigo-700' : 'text-slate-400'}">${oneNoteWinCount} 题</span>
        </button>
      `;
      const hasExtraFilter = Boolean(
        filterState.keyword ||
        filterState.selectedTagIds.length ||
        filterState.excludedTagIds.length ||
        filterState.questionTypes.length ||
        filterState.difficultyStars.length ||
        filterState.difficultyMinStar ||
        filterState.hasAnswer ||
        filterState.hasAnalysis ||
        filterState.hasOneNote
      );
      const escapeAllRow = hasExtraFilter ? `
        <div class="my-1 border-t border-slate-100"></div>
        <button type="button" onclick="clearSmartFilter()" class="w-full flex items-center justify-between gap-2 px-2 py-1.5 rounded-md text-xs text-emerald-700 hover:bg-emerald-50 font-medium cursor-pointer transition-colors">
          <span class="truncate">改在全部题库中查找</span>
          <span class="text-[10px] tabular-nums text-emerald-600">${baseList.length} 题</span>
        </button>
      ` : '';
      menu.innerHTML = `
        <div class="px-2 pt-0.5 pb-1 text-[10px] font-bold text-slate-400">按浏览时间范围</div>
        ${recentRows}
        <div class="my-1 border-t border-slate-100"></div>
        <div class="px-2 pt-0.5 pb-1 text-[10px] font-bold text-slate-400">翻旧账（防遗忘）</div>
        ${olderRows}
        ${oneNoteOverlayRow}
        ${escapeAllRow}
        <div class="mt-1 pt-1 px-2 border-t border-slate-100 text-[10px] text-slate-400 leading-snug">停留 3 秒以上，或看解析 / 审题 / 原卷 / 编辑 / 笔记后计入</div>
      `;
      menu.classList.remove('hidden');
    }

    function syncSearchInputScopeHint() {
      const input = document.getElementById('globalSearchInput');
      if (!input) return;
      if (filterState.smartFilter === 'recent') {
        const oneNoteHint = filterState.recentOnlyOneNote ? ' · OneNote' : '';
        input.placeholder = `在「最近浏览 · ${recentWindowShortLabel(filterState.recentWindow)}${oneNoteHint}」中搜索…`;
        return;
      }
      if (filterState.smartFilter === 'favorites') {
        input.placeholder = '在「我收藏的试题」中搜索…';
        return;
      }
      if (filterState.smartFilter === 'onenote') {
        input.placeholder = '在「OneNote 笔记」中搜索…';
        return;
      }
      input.placeholder = '搜索题目、答案、解析、标签…';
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
      } else if (nodeId.startsWith('tag:') || isTagGroupNodeId(nodeId) || nodeId === 'section:tags') {
        folderTreeState.expanded.add('section:tags');
        if (isTagGroupNodeId(nodeId)) {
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
            folderTreeState.expanded.add(tagGroupIdForKind(tag.kind));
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
      selectedIds: new Set(),
      selectionAnchorId: '',
      search: ''
    };

    function isFolderNodeMultiSelectable(node) {
      return Boolean(node && (node.type === 'userfolder' || node.type === 'paper' || node.type === 'book' || node.type === 'custom'));
    }

    function getSelectedFolderNodeIds() {
      const selected = folderTreeState && folderTreeState.selectedIds ? folderTreeState.selectedIds : null;
      if (!selected || !selected.size) return [];
      const ordered = [];
      const seen = new Set();
      if (typeof listEnterableFolderRowIds === 'function') {
        listEnterableFolderRowIds().forEach(id => {
          if (selected.has(id) && !seen.has(id) && isFolderNodeMultiSelectable(folderNodeRegistry.get(id))) {
            seen.add(id);
            ordered.push(id);
          }
        });
      }
      selected.forEach(id => {
        if (!seen.has(id) && isFolderNodeMultiSelectable(folderNodeRegistry.get(id))) {
          seen.add(id);
          ordered.push(id);
        }
      });
      return ordered;
    }

    function syncFolderTreeMultiSelectVisuals() {
      if (typeof document === 'undefined' || !document.getElementById) return;
      const selected = folderTreeState && folderTreeState.selectedIds ? folderTreeState.selectedIds : new Set();
      const container = document.getElementById('folderTreeContainer');
      if (container && typeof container.querySelectorAll === 'function') {
        container.querySelectorAll('[data-folder-enterable="1"]').forEach(el => {
          const nid = el.id && el.id.startsWith('ftree-') ? el.id.slice(6) : '';
          if (el.classList) el.classList.toggle('ftree-selected', Boolean(nid && selected.has(nid)));
        });
      }
      const bar = document.getElementById('folderMultiSelectBar');
      const countEl = document.getElementById('folderMultiSelectCount');
      const count = getSelectedFolderNodeIds().length;
      if (bar) bar.classList.toggle('hidden', count < 2);
      if (countEl) countEl.textContent = `已选 ${count} 项`;
    }

    function clearFolderMultiSelection({ rerender = false } = {}) {
      if (folderTreeState && folderTreeState.selectedIds) {
        if (!folderTreeState.selectedIds.size && !folderTreeState.selectionAnchorId) {
          syncFolderTreeMultiSelectVisuals();
          return;
        }
        folderTreeState.selectedIds.clear();
        folderTreeState.selectionAnchorId = '';
      }
      if (rerender && typeof renderFolderTree === 'function') {
        renderFolderTree();
      } else {
        syncFolderTreeMultiSelectVisuals();
      }
    }

    function handleFolderTreeMultiSelectClick(e, nodeId) {
      const node = folderNodeRegistry.get(nodeId);
      if (!isFolderNodeMultiSelectable(node)) return false;
      if (e && typeof e.preventDefault === 'function') e.preventDefault();
      if (typeof armFolderKeyboardIfTreeEvent === 'function') armFolderKeyboardIfTreeEvent(e);
      if (!folderTreeState.selectedIds) folderTreeState.selectedIds = new Set();
      const isShift = Boolean(e && e.shiftKey);
      const isCtrl = Boolean(e && (e.ctrlKey || e.metaKey));
      if (isShift) {
        const visible = typeof listEnterableFolderRowIds === 'function'
          ? listEnterableFolderRowIds().filter(id => isFolderNodeMultiSelectable(folderNodeRegistry.get(id)))
          : [];
        let anchorId = folderTreeState.selectionAnchorId;
        if (!anchorId || (visible.length && !visible.includes(anchorId))) {
          const activeNode = folderNodeRegistry.get(folderTreeState.activeId);
          anchorId = (isFolderNodeMultiSelectable(activeNode) && (!visible.length || visible.includes(folderTreeState.activeId)))
            ? folderTreeState.activeId
            : nodeId;
        }
        if (!isCtrl) folderTreeState.selectedIds.clear();
        const aIdx = visible.indexOf(anchorId);
        const bIdx = visible.indexOf(nodeId);
        if (aIdx >= 0 && bIdx >= 0) {
          const start = Math.min(aIdx, bIdx);
          const end = Math.max(aIdx, bIdx);
          for (let i = start; i <= end; i += 1) {
            folderTreeState.selectedIds.add(visible[i]);
          }
        } else {
          folderTreeState.selectedIds.add(nodeId);
        }
        if (!folderTreeState.selectionAnchorId) folderTreeState.selectionAnchorId = anchorId;
      } else if (isCtrl) {
        if (folderTreeState.selectedIds.size === 0) {
          const activeNode = folderNodeRegistry.get(folderTreeState.activeId);
          if (folderTreeState.activeId && folderTreeState.activeId !== nodeId && isFolderNodeMultiSelectable(activeNode)) {
            folderTreeState.selectedIds.add(folderTreeState.activeId);
          }
        }
        if (folderTreeState.selectedIds.has(nodeId)) {
          folderTreeState.selectedIds.delete(nodeId);
        } else {
          folderTreeState.selectedIds.add(nodeId);
        }
        folderTreeState.selectionAnchorId = nodeId;
      }
      if (typeof focusFolderKeyboardRow === 'function') focusFolderKeyboardRow(nodeId);
      syncFolderTreeMultiSelectVisuals();
      return true;
    }

    async function addFolderNodesToBasket(rawNodeIds) {
      const idsList = Array.isArray(rawNodeIds) ? rawNodeIds : [rawNodeIds];
      const uniqueNodeIds = Array.from(new Set(idsList.map(String).filter(Boolean)));
      if (!uniqueNodeIds.length) return 0;
      const collected = [];
      const seenQ = new Set();
      for (const nid of uniqueNodeIds) {
        const node = typeof resolveFolderTreeNode === 'function' ? resolveFolderTreeNode(nid) : folderNodeRegistry.get(nid);
        if (!node || node.type === 'hint' || node.type === 'trash' || node.type === 'section' || node.type === 'action') continue;
        if ((node.type === 'bookchapter' || node.type === 'booksection') && typeof assignTextbookChapters === 'function') {
          assignTextbookChapters();
        }
        const spec = typeof buildFolderNodeFilterSpec === 'function' ? buildFolderNodeFilterSpec(node) : null;
        if (!spec) continue;
        if (typeof ensureFolderNodeQuestionsLoaded === 'function') {
          const loadedOk = await ensureFolderNodeQuestionsLoaded(node, spec);
          if (!loadedOk) return 0;
        }
        if ((node.type === 'bookchapter' || node.type === 'booksection') && typeof assignTextbookChapters === 'function') {
          assignTextbookChapters();
        }
        const qs = typeof resolveFolderNodeQuestions === 'function' ? resolveFolderNodeQuestions(node, spec) : [];
        for (const q of qs) {
          const qid = q && q.id ? String(q.id) : '';
          if (qid && !seenQ.has(qid)) {
            seenQ.add(qid);
            collected.push(qid);
          }
        }
      }
      if (!collected.length) {
        showToast('所选文件夹内暂无已入库题目', 'info');
        return 0;
      }
      let added = 0;
      for (const qid of collected) {
        if (!basketQuestionIds.has(qid)) {
          basketQuestionIds.add(qid);
          added += 1;
        }
      }
      try { localStorage.setItem('qb-basket', JSON.stringify([...basketQuestionIds])); } catch (_) {}
      if (typeof updateBasketBadges === 'function') updateBasketBadges();
      if (typeof applyFilters === 'function') applyFilters({ preserveQuestionPosition: true });
      showToast(
        added > 0
          ? `已加入试题篮：新增 ${added} 道（共 ${collected.length} 道）`
          : `所选 ${collected.length} 道题目已在试题篮中`,
        added > 0 ? 'success' : 'info'
      );
      return added;
    }

    async function openFolderNodesWhiteboard(rawNodeIds) {
      if (typeof isEaglePluginEnabled === 'function' && !isEaglePluginEnabled('tiyouju-whiteboard', true)) {
        showToast('手写白板插件已停用，请在「设置 → 扩展」中开启', 'info');
        return false;
      }
      const nodeIds = Array.from(
        new Set((Array.isArray(rawNodeIds) ? rawNodeIds : [rawNodeIds]).map(String).filter(Boolean))
      );
      if (!nodeIds.length) return false;
      const seenQ = new Set();
      const collected = [];
      for (const nid of nodeIds) {
        const node = (typeof resolveFolderTreeNode === 'function' ? resolveFolderTreeNode(nid) : null)
          || folderNodeRegistry.get(nid);
        if (!node || node.type === 'hint' || node.type === 'trash' || node.type === 'section' || node.type === 'action') {
          continue;
        }
        if ((node.type === 'bookchapter' || node.type === 'booksection') && typeof assignTextbookChapters === 'function') {
          assignTextbookChapters();
        }
        const spec = typeof buildFolderNodeFilterSpec === 'function' ? buildFolderNodeFilterSpec(node) : null;
        if (!spec) continue;
        if (typeof ensureFolderNodeQuestionsLoaded === 'function') {
          const loadedOk = await ensureFolderNodeQuestionsLoaded(node, spec);
          if (!loadedOk) return false;
        }
        if ((node.type === 'bookchapter' || node.type === 'booksection') && typeof assignTextbookChapters === 'function') {
          assignTextbookChapters();
        }
        const qs = typeof resolveFolderNodeQuestions === 'function' ? resolveFolderNodeQuestions(node, spec) : [];
        for (const q of qs) {
          const qid = q && q.id ? String(q.id) : '';
          if (qid && !seenQ.has(qid)) {
            seenQ.add(qid);
            collected.push(qid);
          }
        }
      }
      if (!collected.length) {
        showToast('所选文件夹内暂无可做题的已入库题目', 'info');
        return false;
      }
      if (collected.length === 1) {
        navigateWithReturn(`/whiteboard?qid=${encodeURIComponent(collected[0])}`);
        return true;
      }
      if (collected.length <= 50) {
        navigateWithReturn(`/whiteboard?qids=${collected.map(id => encodeURIComponent(id)).join(',')}`);
        return true;
      }
      try {
        sessionStorage.setItem('tiyouju_wb_pending_queue_v1', JSON.stringify(collected));
        navigateWithReturn(`/whiteboard?qid=${encodeURIComponent(collected[0])}&qqueue=session`);
        return true;
      } catch (_) {
        const subset = collected.slice(0, 50);
        navigateWithReturn(`/whiteboard?qids=${subset.map(id => encodeURIComponent(id)).join(',')}`);
        return true;
      }
    }

    function moveMultipleUnifiedFolderNodes(sourceNodeIds, targetParentRaw) {
      const uniqueNodes = Array.from(new Set((sourceNodeIds || []).map(String).filter(Boolean)));
      if (!uniqueNodes.length) return false;
      const list = readUserFolders();
      const placements = typeof readDocPlacements === 'function' ? readDocPlacements() : {};
      const docs = typeof papersData !== 'undefined' ? papersData : [];
      const ufById = new Map(list.map(x => [String(x.id), x]));

      const rawUfIds = [];
      const rawDocNodes = [];
      uniqueNodes.forEach(nid => {
        if (nid.startsWith('userfolder:')) rawUfIds.push(nid.slice('userfolder:'.length));
        else if (nid.startsWith('paper:') || nid.startsWith('book:')) rawDocNodes.push(nid);
      });

      const ufRoots = typeof dedupeAncestorRoots === 'function'
        ? dedupeAncestorRoots(list, rawUfIds)
        : rawUfIds.map(id => ufById.get(id)).filter(Boolean);
      const movedUfSubtree = new Set();
      ufRoots.forEach(r => collectFolderSubtreeIds(list, r.id).forEach(id => movedUfSubtree.add(id)));
      const movedDocSet = new Set(rawDocNodes);

      const docNodesToMove = rawDocNodes.filter(docNodeId => {
        const docId = docNodeId.slice(docNodeId.indexOf(':') + 1);
        const doc = docs.find(p => String(p.id) === docId);
        if (!doc) return false;
        const mtype = doc.materialType || 'exam';
        const effParent = typeof getEffectiveDocParentId === 'function'
          ? getEffectiveDocParentId(docId, mtype, list, placements)
          : (mtype === 'book' ? 'group:books' : 'group:papers');
        if (movedUfSubtree.has(effParent) || movedDocSet.has(effParent)) return false;
        return true;
      });

      if (!ufRoots.length && !docNodesToMove.length) return false;

      const rawTarget = (targetParentRaw === undefined || targetParentRaw === null) ? '' : String(targetParentRaw).trim();
      let checkParent = null;
      let ufTarget = null;
      let docStoredTarget = null;
      if (!rawTarget || rawTarget === '__root__' || rawTarget === 'root' || rawTarget === 'section:folders') {
        ufTarget = null;
        docStoredTarget = 'section:folders';
        checkParent = 'section:folders';
      } else if (rawTarget === '__default__' || rawTarget === 'default') {
        ufTarget = null;
        docStoredTarget = null;
        checkParent = null;
      } else if (rawTarget === 'group:papers' || rawTarget === 'group:books') {
        ufTarget = rawTarget;
        docStoredTarget = rawTarget;
        checkParent = rawTarget;
      } else if (rawTarget.startsWith('paper:') || rawTarget.startsWith('book:')) {
        ufTarget = rawTarget;
        docStoredTarget = rawTarget;
        checkParent = rawTarget;
      } else {
        const cleanUf = rawTarget.startsWith('userfolder:') ? rawTarget.slice('userfolder:'.length) : rawTarget;
        if (!ufById.has(cleanUf)) return false;
        ufTarget = cleanUf;
        docStoredTarget = cleanUf;
        checkParent = cleanUf;
      }

      if (ufTarget && !isValidUserFolderParent(list, ufTarget)) return false;
      for (const item of ufRoots) {
        if (ufTarget && !isSystemFolderParentId(ufTarget) && isFolderDescendantOrSelf(list, item.id, ufTarget)) {
          showToast('不能将文件夹移动到自身或其子文件夹下', 'warning');
          return false;
        }
        if (!canPlaceFolderUnderParent(list, item.id, ufTarget, false)) {
          showToast(`移动后文件夹总层级将超过 ${MAX_FOLDER_DEPTH} 层上限`, 'warning');
          return false;
        }
      }
      for (const docNodeId of docNodesToMove) {
        const docId = docNodeId.slice(docNodeId.indexOf(':') + 1);
        const doc = docs.find(p => String(p.id) === docId);
        const defaultGroup = (doc && doc.materialType === 'book') ? 'group:books' : 'group:papers';
        const effectiveCheck = rawTarget === '__default__' ? defaultGroup : checkParent;
        if (docStoredTarget && docStoredTarget !== 'section:folders' && isFolderDescendantOrSelf(list, docNodeId, docStoredTarget)) {
          showToast('不能将资料移动到自身或其子文件夹下', 'warning');
          return false;
        }
        if (!canPlaceFolderUnderParent(list, docNodeId, effectiveCheck, false)) {
          showToast(`移动后文件夹总层级将超过 ${MAX_FOLDER_DEPTH} 层上限`, 'warning');
          return false;
        }
      }

      const totalMoved = ufRoots.length + docNodesToMove.length;
      const undoToken = beginFolderUndo(`批量移动 ${totalMoved} 项`);
      let ufChanged = false;
      ufRoots.forEach(item => {
        if ((item.parentId || null) === ufTarget) return;
        item.parentId = ufTarget;
        item.sortOrder = nextSiblingSortOrder(list, ufTarget, item.id);
        ufChanged = true;
      });
      let docChanged = false;
      docNodesToMove.forEach(docNodeId => {
        const docId = docNodeId.slice(docNodeId.indexOf(':') + 1);
        const doc = docs.find(p => String(p.id) === docId);
        const defaultGroup = (doc && doc.materialType === 'book') ? 'group:books' : 'group:papers';
        const resolvedParent = rawTarget === '__default__'
          ? null
          : (docStoredTarget === defaultGroup ? null : docStoredTarget);
        const curParent = (placements[docId] && placements[docId].parentId) || null;
        if (curParent === resolvedParent) return;
        if (resolvedParent === null) {
          delete placements[docId];
        } else {
          const checkKey = resolvedParent;
          placements[docId] = {
            parentId: resolvedParent,
            sortOrder: nextUnifiedSiblingSortOrder(checkKey, docNodeId, list, placements)
          };
        }
        docChanged = true;
      });
      if (!ufChanged && !docChanged) return false;

      if (ufChanged) writeUserFolders(list);
      if (docChanged && typeof writeDocPlacements === 'function') writeDocPlacements(placements);
      commitFolderUndo(undoToken, true);
      folderTreeState.expanded.add('section:folders');
      if (checkParent && checkParent !== 'section:folders') {
        if (isSystemFolderParentId(checkParent)) {
          folderTreeState.expanded.add(checkParent);
          if (checkParent.startsWith('paper:')) folderTreeState.expanded.add('group:papers');
          if (checkParent.startsWith('book:')) folderTreeState.expanded.add('group:books');
        } else {
          folderTreeState.expanded.add('userfolder:' + checkParent);
        }
      }
      writeExpandedFolderNodes();
      clearFolderMultiSelection({ rerender: false });
      renderFolderTree();
      if (typeof renderRightInspector === 'function') renderRightInspector();
      showToast(`已移动 ${totalMoved} 项（Ctrl+Z 撤销）`, 'success');
      return true;
    }

    function moveMultipleCustomSmartFolders(sourceIds, targetParentRaw) {
      const rawIds = Array.from(new Set((sourceIds || []).map(id => {
        const s = String(id || '').trim();
        return s.startsWith('custom:') ? s.slice('custom:'.length) : s;
      }).filter(Boolean)));
      const list = readCustomSmartFolders();
      const roots = typeof dedupeAncestorRoots === 'function'
        ? dedupeAncestorRoots(list, rawIds)
        : rawIds.map(id => list.find(x => x.id === id)).filter(Boolean);
      if (!roots.length) return false;
      const targetParent = targetParentRaw ? String(targetParentRaw).trim() : null;
      if (targetParent && !list.some(x => x.id === targetParent)) return false;
      for (const item of roots) {
        if (targetParent && isFolderDescendantOrSelf(list, item.id, targetParent)) {
          showToast('不能将智能文件夹移动到自身或其子文件夹下', 'warning');
          return false;
        }
        if (!canPlaceFolderUnderParent(list, item.id, targetParent, true)) {
          showToast(`移动后智能文件夹总层级将超过 ${MAX_FOLDER_DEPTH} 层上限`, 'warning');
          return false;
        }
      }
      const undoToken = beginFolderUndo(`批量移动 ${roots.length} 个智能文件夹`);
      let changed = false;
      roots.forEach(item => {
        if ((item.parentId || null) === targetParent) return;
        item.parentId = targetParent;
        item.sortOrder = nextSiblingSortOrder(list, targetParent, item.id);
        changed = true;
      });
      if (!changed) return false;
      writeCustomSmartFolders(list);
      commitFolderUndo(undoToken, true);
      folderTreeState.expanded.add('section:custom');
      if (targetParent) folderTreeState.expanded.add('custom:' + targetParent);
      writeExpandedFolderNodes();
      clearFolderMultiSelection({ rerender: false });
      renderFolderTree();
      showToast(`已移动 ${roots.length} 个智能文件夹（Ctrl+Z 撤销）`, 'success');
      return true;
    }

    function openFolderPickerForMultiMove(rawNodeIds) {
      hideEagleContextMenu();
      const uniqueNodes = Array.from(new Set((rawNodeIds || []).map(String).filter(Boolean)))
        .filter(id => isFolderNodeMultiSelectable(folderNodeRegistry.get(id)));
      if (!uniqueNodes.length) return;
      if (uniqueNodes.length === 1) {
        const nid = uniqueNodes[0];
        if (nid.startsWith('custom:')) openFolderPickerForMove('custom', nid.slice('custom:'.length));
        else if (nid.startsWith('userfolder:')) openFolderPickerForMove('user', nid.slice('userfolder:'.length));
        else openFolderPickerForMove('doc', nid);
        return;
      }
      const allCustom = uniqueNodes.every(id => id.startsWith('custom:'));
      const anyCustom = uniqueNodes.some(id => id.startsWith('custom:'));
      if (anyCustom && !allCustom) {
        showToast('智能文件夹与普通文件夹请分开移动', 'info');
        return;
      }
      const mode = allCustom ? 'move_multi_custom' : 'move_multi_unified';
      const sourceIds = allCustom ? uniqueNodes.map(id => id.slice('custom:'.length)) : uniqueNodes;
      folderPickerState = { mode, questionIds: [], sourceId: sourceIds[0], sourceIds };
      folderPickerSearch = '';
      const searchEl = document.getElementById('folderPickerSearchInput');
      if (searchEl) searchEl.value = '';
      const list = allCustom ? readCustomSmartFolders() : readUserFolders();
      initFolderPickerExpandedState(mode, list, allCustom, [], []);
      const titleEl = document.getElementById('folderPickerTitle');
      const subEl = document.getElementById('folderPickerSubtitle');
      const newBtn = document.getElementById('folderPickerNewBtn');
      if (titleEl) titleEl.innerText = allCustom ? '📦 批量移动智能文件夹' : '📦 批量移动文件夹';
      if (subEl) subEl.innerText = `将所选 ${sourceIds.length} 项移动到：`;
      if (newBtn) newBtn.classList.add('hidden');
      renderFolderPickerTreeList();
      document.getElementById('folderPickerModal')?.classList.remove('hidden');
    }
    const folderNodeRegistry = new Map();
    const folderParentRegistry = new Map();
    const USER_FOLDERS_STORAGE_KEY = 'eagle_user_folders_v1';
    const EAGLE_DOC_FOLDER_OVERRIDES_KEY = 'eagle_doc_folder_overrides_v1';
    const EAGLE_DOC_PLACEMENTS_KEY = 'eagle_doc_placements_v1';
    const EAGLE_CUSTOM_TREE_DOCS_KEY = 'eagle_custom_tree_docs_v1';
    const CUSTOM_SMART_FOLDERS_STORAGE_KEY = 'eagle_custom_smart_folders';
    let folderPickerState = null;

    function folderIconFor(nodeId, hasChildren) {
      return (hasChildren && folderTreeState.expanded.has(nodeId)) ? '📂' : '📁';
    }

    function isActiveSystemFolderParentId(parentId) {
      const pid = String(parentId || '');
      if (pid === 'group:papers' || pid === 'group:books') return true;
      if (pid.startsWith('paper:') || pid.startsWith('book:')) {
        const docId = pid.slice(pid.indexOf(':') + 1);
        // 只要这份资料还在书架且未进回收站（即使刚恢复、published 计数还没刷回来）就算活着；
        // 若资料被整体删除进回收站（entryArchived=true 且无已发布题）则收进「原资料已归档」。
        return papersData.some(p => {
          if (String(p.id) !== docId) return false;
          if (p.folderHidden) return false;
          const isArchivedDoc = p.entryArchived === true || p.archived === true || p.archived === 1;
          return !isArchivedDoc || (p.published || 0) > 0;
        });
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
    function tagKindLabel(kind) {
      if (kind === 'method') return '解题方法';
      if (kind === 'custom') return '自定义';
      if (kind === 'legacy') return '历史遗留';
      return '知识点';
    }

    function tagGroupIdForKind(kind) {
      if (kind === 'method') return 'group:method';
      if (kind === 'custom') return 'group:custom';
      return 'group:knowledge';
    }

    function isTagGroupNodeId(nodeId) {
      return nodeId === 'group:knowledge' || nodeId === 'group:method' || nodeId === 'group:custom';
    }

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
        '<span class="font-mono text-[10px] shrink-0 ml-1 ' + (kidsHtml ? 'hidden ' : '') + countCls + '">' + (node.count || 0) + '</span>' +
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

    /** 新建标签弹窗：统一替代浏览器原生 prompt，支持知识点 / 解题方法 / 自定义标签。 */
    const tagCreateModalState = {
      open: false,
      parentId: '',
      kind: 'knowledge',
      levels: [],
      mode: 'tree',
      submitting: false
    };

    function setTagCreateModalError(message) {
      const box = document.getElementById('tagCreateError');
      if (!box) return;
      const msg = String(message || '').trim();
      box.textContent = msg;
      box.classList.toggle('hidden', !msg);
    }

    function syncTagCreateModalUi() {
      const st = tagCreateModalState;
      document.querySelectorAll('#tagCreateKindOptions [data-tag-kind]').forEach(btn => {
        const active = btn.dataset.tagKind === st.kind;
        btn.className = 'h-9 rounded-md border px-2 text-xs font-medium cursor-pointer transition-colors '
          + (active ? 'border-emerald-500 bg-emerald-50 text-emerald-800' : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50');
        btn.setAttribute('aria-pressed', active ? 'true' : 'false');
      });
      document.querySelectorAll('#tagCreateLevelField [data-tag-level]').forEach(btn => {
        const active = st.levels.includes(btn.dataset.tagLevel);
        btn.className = 'h-7 rounded-md border px-2.5 text-[11px] font-medium cursor-pointer transition-colors '
          + (active ? 'border-emerald-500 bg-emerald-50 text-emerald-800' : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50');
        btn.setAttribute('aria-pressed', active ? 'true' : 'false');
      });
      const submit = document.getElementById('tagCreateSubmitBtn');
      if (submit) {
        submit.disabled = !!st.submitting;
        submit.textContent = st.submitting ? '正在新建…' : '新建标签';
        submit.classList.toggle('opacity-60', !!st.submitting);
        submit.classList.toggle('cursor-wait', !!st.submitting);
      }
      const input = document.getElementById('tagCreateNameInput');
      if (input) {
        input.disabled = !!st.submitting;
        input.placeholder = st.kind === 'custom' ? '例如：2024年、易错题' : (st.kind === 'method' ? '例如：分类讨论、数形结合' : '例如：函数图像、一次函数');
      }
    }

    function handleTagCreateInputKeydown(event) {
      if (!event) return;
      if (event.key === 'Enter') {
        event.preventDefault();
        submitTagCreateModal();
      } else if (event.key === 'Escape') {
        event.preventDefault();
        closeTagCreateModal();
      }
    }

    function selectTagCreateKind(kind) {
      if (tagCreateModalState.parentId) return;
      if (kind !== 'method' && kind !== 'knowledge' && kind !== 'custom') return;
      tagCreateModalState.kind = kind;
      setTagCreateModalError('');
      syncTagCreateModalUi();
    }

    function toggleTagCreateLevel(level) {
      if (level !== '初中' && level !== '高中') return;
      const levels = tagCreateModalState.levels;
      const idx = levels.indexOf(level);
      if (idx >= 0) levels.splice(idx, 1);
      else levels.push(level);
      syncTagCreateModalUi();
    }

    function closeTagCreateModal() {
      const modal = document.getElementById('tagCreateModal');
      if (modal) modal.classList.add('hidden');
      tagCreateModalState.open = false;
      tagCreateModalState.submitting = false;
      setTagCreateModalError('');
    }

    function openTagCreateModal(opts) {
      hideEagleContextMenu();
      const options = opts || {};
      const parentId = options.parentId ? String(options.parentId) : '';
      const parent = parentId ? tagCatalogue.find(t => String(t.id) === parentId) : null;
      let kind = options.kind ? String(options.kind) : '';
      if (parent) kind = parent.kind;
      if (kind !== 'method' && kind !== 'knowledge' && kind !== 'custom') kind = 'knowledge';
      Object.assign(tagCreateModalState, {
        open: true,
        parentId,
        kind,
        levels: [],
        mode: options.mode === 'tag_manager' ? 'tag_manager' : 'tree',
        submitting: false
      });

      const titleEl = document.getElementById('tagCreateModalTitle');
      const subtitleEl = document.getElementById('tagCreateModalSubtitle');
      const parentHint = document.getElementById('tagCreateParentHint');
      const kindField = document.getElementById('tagCreateKindField');
      if (titleEl) titleEl.textContent = parent ? '新建子标签' : '新建标签';
      if (subtitleEl) subtitleEl.textContent = '名称可以自由填写，例如「2024年」「易错题」';
      if (parentHint) {
        if (parent) {
          parentHint.textContent = '将作为「' + parent.name + '」的子标签 · 类型：' + tagKindLabel(parent.kind);
          parentHint.classList.remove('hidden');
        } else {
          parentHint.textContent = '';
          parentHint.classList.add('hidden');
        }
      }
      if (kindField) kindField.classList.toggle('hidden', !!parent);
      const input = document.getElementById('tagCreateNameInput');
      if (input) input.value = '';
      setTagCreateModalError('');
      syncTagCreateModalUi();
      const modal = document.getElementById('tagCreateModal');
      if (modal) modal.classList.remove('hidden');
      if (input) {
        setTimeout(() => {
          if (input && typeof input.focus === 'function') input.focus();
        }, 30);
      }
    }

    async function submitTagCreateModal() {
      const st = tagCreateModalState;
      if (!st.open || st.submitting) return;
      const input = document.getElementById('tagCreateNameInput');
      const name = ((input && input.value) || '').trim();
      if (!name) {
        setTagCreateModalError('请先填写标签名称');
        if (input) input.focus();
        return;
      }
      const duplicate = tagCatalogue.find(t =>
        t && t.active !== false && String(t.name || '').trim().toLowerCase() === name.toLowerCase()
      );
      if (duplicate) {
        setTagCreateModalError('已有同名标签「' + duplicate.name + '」（位于「' + tagKindLabel(duplicate.kind) + '」分组），请直接使用它或换个名称');
        if (input) input.focus();
        return;
      }
      st.submitting = true;
      setTagCreateModalError('');
      syncTagCreateModalUi();
      const ok = await mutateCatalogue({
        action: 'create_tag',
        name,
        kind: st.kind,
        levels: st.levels.slice(),
        aliases: [],
        description: '',
        color: '',
        parent_ids: st.parentId ? [st.parentId] : [],
        related_method_ids: []
      });
      st.submitting = false;
      if (!ok) {
        if (st.open) {
          setTagCreateModalError('新建失败，请检查名称或稍后重试');
          syncTagCreateModalUi();
        }
        return;
      }
      const createdKind = st.kind;
      const createdParent = st.parentId;
      const createdMode = st.mode;
      closeTagCreateModal();
      folderTreeState.expanded.add('section:tags');
      folderTreeState.expanded.add(tagGroupIdForKind(createdKind));
      if (createdParent) folderTreeState.expanded.add('tag:' + createdParent);
      writeExpandedFolderNodes();
      renderFolderTree();
      if (createdMode === 'tag_manager') {
        modalTagGroupKind = createdKind;
        renderModalTags();
      }
      showToast('已新建标签「' + name + '」', 'success');
    }

    function promptCreateTreeTag(parentId, kindHint) {
      openTagCreateModal({ parentId: parentId || '', kind: kindHint || '', mode: 'tree' });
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
        recordTagUndo(data, ids);
        const revisions = data.revisions || {};
        for (const id of ids) {
          const q = questionsData.find(x => String(x.id) === id);
          if (!q) continue;
          if (typeof revisions[id] === 'number') q.tagRevision = revisions[id];
          await refreshQuestionFromServer(q);
        }
        await reloadTagCatalogue();
        renderRightInspector();
        applyFilters({ preserveQuestionPosition: true });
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
    /**
     * 中文+数字自然序比较（支持 1 < 2 < 10、1.2 < 1.10、第一讲 < 第二讲 < 第十讲）
     * @param {string} a 标签 A
     * @param {string} b 标签 B
     * @returns {number} 比较结果
     */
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
      const preloaded = opts && opts._preloaded;
      const includeAll = !!(opts && opts.includeAllPapers);
      const targetParent = (opts && opts.targetParent) ? String(opts.targetParent) : 'group:papers';
      const list = (preloaded && preloaded.docsByEffectiveParent && !includeAll)
        ? (preloaded.docsByEffectiveParent.get(targetParent) || []).filter(p => (p.materialType || 'exam') !== 'book')
        : papersData.filter(p => !p.folderHidden && (p.published || 0) > 0 && (p.materialType || 'exam') !== 'book');
      if (!list.length) return [];
      const overrides = (preloaded && preloaded.overrides)
        || (typeof readDocFolderOverridesCached === 'function' ? readDocFolderOverridesCached() : readDocFolderOverrides());
      const foldersList = (preloaded && preloaded.foldersList)
        || (typeof readUserFoldersCached === 'function' ? readUserFoldersCached() : readUserFolders());
      const placements = (preloaded && preloaded.placements)
        || (typeof readDocPlacements === 'function' ? readDocPlacements({ _cached: true }) : {});
      const preloadedCtx = (preloaded && preloaded.foldersList === foldersList && preloaded.overrides === overrides)
        ? preloaded
        : Object.assign({}, preloaded || {}, { overrides, foldersList, placements });
      const papersMode = inheritedMode || resolveFolderSortMode('group:papers', resolveFolderSortMode('section:folders'));
      const nodes = [];
      list.forEach(p => {
        if (!includeAll && !(preloaded && preloaded.docsByEffectiveParent) && typeof getEffectiveDocParentId === 'function') {
          const eff = getEffectiveDocParentId(p.id, 'exam', foldersList, placements);
          if (eff !== targetParent) return;
        }
        const nodeId = 'paper:' + p.id;
        const paperMode = getExplicitFolderSortMode(nodeId) || papersMode;
        const attached = buildUserFolderTreeNodesForParent(nodeId, paperMode, preloadedCtx);
        const childDocs = typeof buildPlacedDocTreeNodesForParent === 'function'
          ? buildPlacedDocTreeNodesForParent(nodeId, paperMode, Object.assign({}, preloadedCtx, { chaptersAssigned: !!(preloaded && preloaded.chaptersAssigned) }))
          : [];
        const children = sortFolderTreeNodes(attached.concat(childDocs), paperMode);
        const docSet = collectDocFolderQuestionIds(p.id, overrides, foldersList, null, preloadedCtx);
        const ov = overrides[String(p.id)] || { added: [], removed: [] };
        const delta = (Array.isArray(ov.added) ? ov.added.length : 0) - (Array.isArray(ov.removed) ? ov.removed.length : 0);
        const adjustedPublished = Math.max(0, Number(p.published || 0) + delta);
        const count = Math.max(adjustedPublished, docSet.size);
        const latestPubMs = p && p.latestPublishedAt ? Date.parse(p.latestPublishedAt) : 0;
        const createdAtMs = Math.max(folderCreatedAtMs(p), Number.isFinite(latestPubMs) ? latestPubMs : 0);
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

    function writeDocPlacements(mapObj) {
      try {
        const key = (typeof EAGLE_DOC_PLACEMENTS_KEY === 'string') ? EAGLE_DOC_PLACEMENTS_KEY : 'eagle_doc_placements_v1';
        localStorage.setItem(key, JSON.stringify(mapObj || {}));
      } catch (e) {}
      if (typeof readDocPlacements === 'function') readDocPlacements._cache = null;
      if (typeof scheduleFoldersSync === 'function') scheduleFoldersSync();
    }

    function readCustomTreeDocs(opts) {
      try {
        const key = (typeof EAGLE_CUSTOM_TREE_DOCS_KEY === 'string') ? EAGLE_CUSTOM_TREE_DOCS_KEY : 'eagle_custom_tree_docs_v1';
        const raw = localStorage.getItem(key) || '';
        const cache = readCustomTreeDocs._cache || (readCustomTreeDocs._cache = { raw: null, value: null, set: null });
        if (cache.raw !== raw || !cache.value) {
          const arr = raw ? JSON.parse(raw) : [];
          cache.value = Array.isArray(arr)
            ? Array.from(new Set(arr.map(x => String(x || '').trim()).filter(Boolean)))
            : [];
          cache.set = new Set(cache.value);
          cache.raw = raw;
        }
        if (opts && opts._asSet === true) return cache.set;
        if (opts && opts._cached === true) return cache.value;
        return cache.value.slice();
      } catch (e) { return (opts && opts._asSet === true) ? new Set() : []; }
    }

    function writeCustomTreeDocs(list) {
      try {
        const key = (typeof EAGLE_CUSTOM_TREE_DOCS_KEY === 'string') ? EAGLE_CUSTOM_TREE_DOCS_KEY : 'eagle_custom_tree_docs_v1';
        const clean = Array.from(new Set((list || []).map(x => String(x || '').trim()).filter(Boolean)));
        localStorage.setItem(key, JSON.stringify(clean));
      } catch (e) {}
      if (typeof readCustomTreeDocs === 'function') readCustomTreeDocs._cache = null;
      if (typeof scheduleFoldersSync === 'function') scheduleFoldersSync();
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

    function canonicalDocNodeParentId(parentId, preloadedDocs, preloadedFolders, preloadedPlacements) {
      const pid = (parentId === undefined || parentId === null) ? '' : String(parentId).trim();
      if (!pid.startsWith('paper:') && !pid.startsWith('book:')) return pid;
      const docId = pid.slice(pid.indexOf(':') + 1);
      if (!docId) return pid;
      const docs = preloadedDocs || (typeof papersData !== 'undefined' ? papersData : []);
      const doc = docs.find(p => String(p.id) === docId);
      if (!doc) return pid;
      const prefix = (doc.materialType || 'exam') === 'book' ? 'book:' : 'paper:';
      return prefix + docId;
    }

    function getEffectiveDocParentId(docId, materialType, preloadedFolders, preloadedPlacements) {
      const defaultParent = (materialType === 'book') ? 'group:books' : 'group:papers';
      if (!docId) return defaultParent;
      const placements = preloadedPlacements || readDocPlacements();
      const entry = placements[String(docId)];
      const rawPid = entry && entry.parentId ? String(entry.parentId).trim() : '';
      if (!rawPid) return defaultParent;
      if (rawPid === '__root__' || rawPid === 'root' || rawPid === 'section:folders') return 'section:folders';
      // 分组 id 只信任与当前资料类型匹配的那个：教材互转后旧 placement 里可能还留着
      // group:papers，之前直接返回旧分组会导致教材树找不到它（“拖一下就消失”）。
      if (rawPid === 'group:papers' || rawPid === 'group:books') return defaultParent;
      const cleanUf = rawPid.startsWith('userfolder:') ? rawPid.slice('userfolder:'.length) : rawPid;
      const folders = preloadedFolders || (typeof readUserFolders === 'function' ? readUserFolders() : []);
      if (folders.some(f => String(f.id) === cleanUf)) return cleanUf;
      if (rawPid.startsWith('paper:') || rawPid.startsWith('book:')) {
        const targetDocId = rawPid.slice(rawPid.indexOf(':') + 1);
        if (targetDocId && targetDocId !== String(docId)) {
          const docs = typeof papersData !== 'undefined' ? papersData : [];
          const targetDoc = docs.find(p => String(p.id) === targetDocId && !p.folderHidden && (p.published || 0) > 0);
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
        // 同一份资料的 paper:/book: 前缀在互转后会变化，按 docId 等价比较，避免漏判成环。
        if (typeof cursor === 'string' && typeof sourceId === 'string'
          && (cursor.startsWith('paper:') || cursor.startsWith('book:'))
          && (sourceId.startsWith('paper:') || sourceId.startsWith('book:'))
          && cursor.slice(cursor.indexOf(':') + 1) === sourceId.slice(sourceId.indexOf(':') + 1)) {
          return true;
        }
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
          if (!p || p.folderHidden || (p.published || 0) <= 0) return;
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
      if (typeof applyFilters === 'function') applyFilters({ preserveQuestionPosition: true });
      return true;
    }

    function recordTagUndo(data, ids) {
      if (!data.operation_id) return;
      commitFolderUndo({ label: '修改题目标签', undo: async () => {
        await eagleApiPost('/api/library/tags/undo', { operation_id: data.operation_id }, '撤销标签失败');
        for (const id of ids) {
          const q = questionsData.find(item => item.id === id);
          if (q) await refreshQuestionFromServer(q);
        }
        await reloadTagCatalogue();
        renderRightInspector();
        applyFilters({ preserveQuestionPosition: true });
        renderFolderTree();
      } }, true);
    }

    async function undoServerAction(entry) {
      if (entry.busy) return false;
      entry.busy = true;
      try {
        await entry.undo();
        const index = folderOrganizeUndoStack.indexOf(entry);
        if (index >= 0) folderOrganizeUndoStack.splice(index, 1);
        showToast('已撤销：' + entry.label, 'success');
        return true;
      } catch (error) {
        showToast(error.message || '撤销失败', 'error');
        return false;
      } finally {
        entry.busy = false;
      }
    }

    function undoLastFolderOrganizeAction() {
      const latest = folderOrganizeUndoStack[folderOrganizeUndoStack.length - 1];
      if (latest?.undo) return undoServerAction(latest);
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
    /**
     * 汇总挂载在指定系统父节点（如 paper:<id> / book:<id>）下的全部自定义子文件夹题目 ID
     * @param {string} parentKey 系统父节点 ID
     * @param {Array} [preloadedFolders] 可选预加载用户文件夹数组
     * @returns {Set<string>} 去重后的题目 ID 集合
     */
    /**
     * 汇总资料文件夹（试卷/教材）直属及挂载子文件夹下的去重题目 ID 集合
     * @param {string} docId 资料 ID
     * @param {Object} [preloadedOverrides] 可选预加载映射
     * @param {Array} [preloadedFolders] 可选预加载用户文件夹数组
     * @returns {Set<string>} 去重后的题目 ID 集合
     */
    function collectDocFolderQuestionIds(docId, preloadedOverrides, preloadedFolders, _visited, preloadedContext) {
      if (!docId) return new Set();
      const key = String(docId);
      if (!_visited && preloadedContext && preloadedContext.docQidsMemo && preloadedContext.docQidsMemo.has(key)) {
        return preloadedContext.docQidsMemo.get(key);
      }
      const overrides = (preloadedContext && preloadedContext.overrides)
        || preloadedOverrides
        || (typeof readDocFolderOverridesCached === 'function' ? readDocFolderOverridesCached() : readDocFolderOverrides());
      const foldersList = (preloadedContext && preloadedContext.foldersList)
        || preloadedFolders
        || (typeof readUserFoldersCached === 'function' ? readUserFoldersCached() : readUserFolders());
      const qset = new Set();
      const visited = _visited || new Set();
      if (visited.has('doc:' + key)) return qset;
      visited.add('doc:' + key);
      const ov = overrides[key];
      if (preloadedContext && preloadedContext.questionsByDocId) {
        const removedSet = ov && (ov._removedSet || (Array.isArray(ov.removed) ? new Set(ov.removed.map(String)) : null));
        const directQs = preloadedContext.questionsByDocId.get(key) || [];
        for (let i = 0; i < directQs.length; i++) {
          const qidStr = String(directQs[i].id);
          if (!removedSet || !removedSet.has(qidStr)) qset.add(qidStr);
        }
      } else {
        questionsData.forEach(q => {
          if (isQuestionInDocFolder(q, key, overrides)) qset.add(String(q.id));
        });
      }
      if (ov && Array.isArray(ov.added)) {
        ov.added.forEach(qid => qset.add(String(qid)));
      }
      collectMountedSubfolderQuestionIds('paper:' + key, foldersList, visited, preloadedContext).forEach(qid => qset.add(qid));
      collectMountedSubfolderQuestionIds('book:' + key, foldersList, visited, preloadedContext).forEach(qid => qset.add(qid));
      if (preloadedContext && preloadedContext.docsByEffectiveParent) {
        const childPapers = preloadedContext.docsByEffectiveParent.get('paper:' + key) || [];
        const childBooks = preloadedContext.docsByEffectiveParent.get('book:' + key) || [];
        for (let i = 0; i < childPapers.length; i++) {
          const cp = childPapers[i];
          if (cp && String(cp.id) !== key) {
            collectDocFolderQuestionIds(cp.id, overrides, foldersList, visited, preloadedContext).forEach(qid => qset.add(qid));
          }
        }
        for (let i = 0; i < childBooks.length; i++) {
          const cb = childBooks[i];
          if (cb && String(cb.id) !== key) {
            collectDocFolderQuestionIds(cb.id, overrides, foldersList, visited, preloadedContext).forEach(qid => qset.add(qid));
          }
        }
      } else if (typeof getEffectiveDocParentId === 'function' && typeof papersData !== 'undefined') {
        const placements = (preloadedContext && preloadedContext.placements)
          || (typeof readDocPlacements === 'function' ? readDocPlacements({ _cached: true }) : {});
        papersData.forEach(p => {
          if (!p || p.folderHidden || (p.published || 0) <= 0 || String(p.id) === key) return;
          const eff = getEffectiveDocParentId(p.id, p.materialType || 'exam', foldersList, placements);
          if (eff === ('paper:' + key) || eff === ('book:' + key)) {
            collectDocFolderQuestionIds(p.id, overrides, foldersList, visited, preloadedContext).forEach(qid => qset.add(qid));
          }
        });
      }
      if (!_visited && preloadedContext && preloadedContext.docQidsMemo) {
        preloadedContext.docQidsMemo.set(key, qset);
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
    /** 给同级列表重写 0,10,20… 的 sortOrder。 */
    /**
     * 按锚点 before/after 调整同级顺序；可顺带改父级（跨夹挪位）。
     * @returns {boolean} 是否改动了列表
     */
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
        if (rawTarget !== defaultGroup) {
          showToast('试卷和教材分属不同分组，不能直接移入对方的默认分组', 'warning');
          return false;
        }
        storedParent = null;
        checkParent = defaultGroup;
      } else if (rawTarget.startsWith('paper:') || rawTarget.startsWith('book:')) {
        if (rawTarget === docNodeId) return false;
        if (isFolderDescendantOrSelf(list, docNodeId, rawTarget)) {
          showToast('不能将资料移动到自身或其子文件夹下', 'warning');
          return false;
        }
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
          if (!p || p.folderHidden || (p.published || 0) <= 0) return;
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
        const movedDefaultGroup = (mDoc.materialType || 'exam') === 'book' ? 'group:books' : 'group:papers';
        if ((targetParentKey === 'group:papers' || targetParentKey === 'group:books') && movedDefaultGroup !== targetParentKey) {
          showToast('试卷和教材分属不同分组，不能交叉排序；请先把它们转为同一种类型，或拖到某个具体文件夹里', 'warning');
          return false;
        }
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
          if (!p || p.folderHidden || (p.published || 0) <= 0) return;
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

    /**
     * 汇总文件夹及其全部子文件夹（含内部归档资料）的去重试题 ID 集合
     */
    function collectUserFolderQuestionIds(folderId, preloadedList, _visited, preloadedContext) {
      const fidStr = String(folderId || '');
      if (!fidStr) return new Set();
      if (preloadedContext && preloadedContext.userFolderQidsMemo && preloadedContext.userFolderQidsMemo.has(fidStr)) {
        return preloadedContext.userFolderQidsMemo.get(fidStr);
      }
      const list = (preloadedContext && preloadedContext.foldersList)
        || preloadedList
        || (typeof readUserFoldersCached === 'function' ? readUserFoldersCached() : readUserFolders());
      const visited = _visited || new Set();
      if (preloadedContext && preloadedContext.userChildMap && preloadedContext.userChildMap.byId) {
        if (visited.has('uf:' + fidStr)) return new Set();
        visited.add('uf:' + fidStr);
        const qset = new Set();
        const item = preloadedContext.userChildMap.byId.get(fidStr);
        if (item && Array.isArray(item.questionIds)) {
          for (let i = 0; i < item.questionIds.length; i++) qset.add(String(item.questionIds[i]));
        }
        const childFolders = (preloadedContext.userChildMap.childMap && preloadedContext.userChildMap.childMap.get(fidStr)) || [];
        for (let i = 0; i < childFolders.length; i++) {
          const childSet = collectUserFolderQuestionIds(childFolders[i].id, list, visited, preloadedContext);
          childSet.forEach(qid => qset.add(qid));
        }
        if (preloadedContext.docsByEffectiveParent && typeof collectDocFolderQuestionIds === 'function') {
          const mountedDocs = preloadedContext.docsByEffectiveParent.get(fidStr) || [];
          for (let i = 0; i < mountedDocs.length; i++) {
            const p = mountedDocs[i];
            if (!p || visited.has('doc:' + p.id)) continue;
            collectDocFolderQuestionIds(p.id, preloadedContext.overrides, list, visited, preloadedContext).forEach(qid => qset.add(qid));
          }
        }
        if (!_visited && preloadedContext.userFolderQidsMemo) {
          preloadedContext.userFolderQidsMemo.set(fidStr, qset);
        }
        return qset;
      }
      const ids = collectFolderSubtreeIds(list, folderId);
      const qset = new Set();
      ids.forEach(fid => visited.add('uf:' + fid));
      list.forEach(item => {
        if (ids.has(item.id)) {
          (item.questionIds || []).forEach(qid => qset.add(String(qid)));
        }
      });
      if (typeof getEffectiveDocParentId === 'function' && typeof collectDocFolderQuestionIds === 'function' && typeof papersData !== 'undefined') {
        const placements = (preloadedContext && preloadedContext.placements)
          || (typeof readDocPlacements === 'function' ? readDocPlacements({ _cached: true }) : {});
        papersData.forEach(p => {
          if (!p || p.folderHidden || (p.published || 0) <= 0) return;
          const docKey = 'doc:' + p.id;
          if (visited.has(docKey)) return;
          const eff = getEffectiveDocParentId(p.id, p.materialType || 'exam', list, placements);
          if (ids.has(eff)) {
            collectDocFolderQuestionIds(p.id, null, list, visited, preloadedContext).forEach(qid => qset.add(qid));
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
        recentWindow: filterState.smartFilter === 'recent' ? resolveRecentWindowKey(filterState.recentWindow) : '',
        recentOnlyOneNote: filterState.smartFilter === 'recent' ? Boolean(filterState.recentOnlyOneNote) : false,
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
      if (filterState.smartFilter === 'recent') {
        const winText = recentWindowLabel(filterState.recentWindow);
        const prefix = filterState.recentOnlyOneNote ? `${winText} OneNote做题` : `${winText}浏览`;
        if (filterState.keyword) return `${prefix} · ${filterState.keyword}`;
        if (filterState.selectedTagIds.length === 1) {
          const t = tagCatalogue.find(x => x.id === filterState.selectedTagIds[0]);
          if (t) return `${prefix} · ${t.name}`;
        }
        return filterState.recentOnlyOneNote ? `最近浏览 · ${winText} · OneNote做题` : `最近浏览 · ${winText}`;
      }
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
      filterState.recentWindow = f.smartFilter === 'recent'
        ? (typeof resolveRecentWindowKey === 'function' ? resolveRecentWindowKey(f.recentWindow) : (f.recentWindow || '30d'))
        : '';
      filterState.recentOnlyOneNote = f.smartFilter === 'recent' ? Boolean(f.recentOnlyOneNote) : false;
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
      const searchInput = (typeof document !== 'undefined' && document.getElementById)
        ? document.getElementById('globalSearchInput')
        : null;
      if (searchInput) searchInput.value = filterState.keyword || '';
      syncExcludeUsedSelectUi();
      syncFilterDropdownStates();
      if (!preserveExpansion || !syncFolderTreeActiveHighlight(folderTreeState.activeId)) renderFolderTree();
      renderInlineActiveChips();
      updateFavoritesBadge();
      applyFilters();
      if (filterState.smartFilter === 'recent' && typeof ensureRecentViewedLoaded === 'function') {
        void ensureRecentViewedLoaded(filterState.recentWindow, { onlyOneNote: Boolean(filterState.recentOnlyOneNote) });
      }
    }

    // ===== 教材版本虚拟文件夹树（教材 -> 章 -> 小节）=====
    // 章节名不是新造的：直接来自题目 OCR 出来的 content.section，
    // 章号从小节名里按固定规律抽（习题3.4 / 3.4 函数的应用 / 1.3 集合的基本运算 / 二、回顾与思考 / 探究3）。
    const CN_CHAPTER_NUM = { '一': 1, '二': 2, '三': 3, '四': 4, '五': 5, '六': 6, '七': 7, '八': 8, '九': 9, '十': 10 };

    // 只有书自己的编号（习题N.M / 复习参考题N）能当章锚点。
    // 「N. 选择题」「二、回顾与思考」这些的 N 不可信：实测「7. 选择题」的 7 是卷内块序号，
    // 它那 7 道题在 p183，明明落在第 5 章区间里。
    // 拆分「节名 · 栏目+单题序号」（例如《高中数学思想方法导引》的「第1节 公式法 · 例题1」），
    // 并剥离末尾单题号，避免 509 题炸出 509 个一题一夹。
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
    function assignTextbookChapters(preloaded = null) {
      textbookChapterOf.clear();
      textbookSectionOf.clear();
      const books = papersData.filter(p => !p.folderHidden && (p.materialType || 'exam') === 'book' && (p.published || 0) > 0);
      if (!books.length) return;
      let byDocId = preloaded && preloaded.questionsByDocId;
      if (!byDocId) {
        byDocId = new Map();
        for (let i = 0; i < questionsData.length; i++) {
          const q = questionsData[i];
          if (!q || !q.documentId) continue;
          const docKey = String(q.documentId);
          let arr = byDocId.get(docKey);
          if (!arr) {
            arr = [];
            byDocId.set(docKey, arr);
          }
          arr.push(q);
        }
      }
      books.forEach(p => {
        const qs = byDocId.get(String(p.id)) || [];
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
    function buildPlacedDocTreeNodesForParent(parentKey, inheritedMode = null, preloaded = null) {
      if (typeof papersData === 'undefined' || !Array.isArray(papersData)) return [];
      const targetParent = (!parentKey || parentKey === '__root__') ? 'section:folders' : String(parentKey);
      if (preloaded && preloaded.docsByEffectiveParent) {
        const placed = preloaded.docsByEffectiveParent.get(targetParent);
        if (!placed || !placed.length) return [];
      }
      const overrides = (preloaded && preloaded.overrides)
        || (typeof readDocFolderOverridesCached === 'function' ? readDocFolderOverridesCached() : readDocFolderOverrides());
      const foldersList = (preloaded && preloaded.foldersList)
        || (typeof readUserFoldersCached === 'function' ? readUserFoldersCached() : readUserFolders());
      const placements = (preloaded && preloaded.placements)
        || (typeof readDocPlacements === 'function' ? readDocPlacements({ _cached: true }) : {});
      const hasChapters = !!(preloaded && preloaded.chaptersAssigned);
      const nextPreloaded = (preloaded && preloaded.foldersList === foldersList && preloaded.overrides === overrides)
        ? Object.assign({}, preloaded, { chaptersAssigned: hasChapters })
        : { overrides, foldersList, placements, chaptersAssigned: hasChapters };
      const paperNodes = typeof buildPaperTreeNodes === 'function'
        ? buildPaperTreeNodes(inheritedMode, { targetParent, _preloaded: nextPreloaded })
        : [];
      const bookNodes = typeof buildTextbookTreeNodes === 'function'
        ? buildTextbookTreeNodes(inheritedMode, { targetParent, _preloaded: nextPreloaded, skipAssign: hasChapters })
        : [];
      return sortFolderTreeNodes(paperNodes.concat(bookNodes), inheritedMode || resolveFolderSortMode('section:folders'));
    }

    function buildTextbookTreeNodes(inheritedMode = null, opts = null) {
      const preloaded = opts && opts._preloaded;
      if (!(opts && opts.skipAssign) && typeof assignTextbookChapters === 'function') {
        assignTextbookChapters(preloaded);
      }
      const includeAll = !!(opts && opts.includeAllBooks);
      const targetParent = (opts && opts.targetParent) ? String(opts.targetParent) : 'group:books';
      const books = (preloaded && preloaded.docsByEffectiveParent && !includeAll)
        ? (preloaded.docsByEffectiveParent.get(targetParent) || []).filter(p => (p.materialType || 'exam') === 'book')
        : papersData.filter(p => !p.folderHidden && (p.published || 0) > 0 && (p.materialType || 'exam') === 'book');
      if (!books.length) return [];
      const overrides = (preloaded && preloaded.overrides)
        || (typeof readDocFolderOverridesCached === 'function' ? readDocFolderOverridesCached() : readDocFolderOverrides());
      const foldersList = (preloaded && preloaded.foldersList)
        || (typeof readUserFoldersCached === 'function' ? readUserFoldersCached() : readUserFolders());
      const placements = (preloaded && preloaded.placements)
        || (typeof readDocPlacements === 'function' ? readDocPlacements({ _cached: true }) : {});
      const preloadedCtx = (preloaded && preloaded.foldersList === foldersList && preloaded.overrides === overrides)
        ? preloaded
        : Object.assign({}, preloaded || {}, { overrides, foldersList, placements });
      const customTreeDocsSet = preloaded && preloaded.customTreeDocsSet;
      const booksGroupMode = inheritedMode || getExplicitFolderSortMode('group:books') || resolveFolderSortMode('section:folders');
      const nodes = [];
      books.forEach(p => {
        if (!includeAll && !(preloaded && preloaded.docsByEffectiveParent) && typeof getEffectiveDocParentId === 'function') {
          const eff = getEffectiveDocParentId(p.id, 'book', foldersList, placements);
          if (eff !== targetParent) return;
        }
        const docKey = String(p.id);
        let qs;
        if (preloaded && preloaded.questionsByDocId) {
          const ovEntry = overrides[docKey] || {};
          const addedList = Array.isArray(ovEntry.added) ? ovEntry.added : [];
          const removedSet = ovEntry._removedSet || (Array.isArray(ovEntry.removed) ? new Set(ovEntry.removed.map(String)) : null);
          const direct = preloaded.questionsByDocId.get(docKey) || [];
          if (!addedList.length && (!removedSet || !removedSet.size)) {
            qs = direct.slice();
          } else {
            const seen = new Set();
            const addedSet = ovEntry._addedSet || new Set(addedList.map(String));
            qs = [];
            for (let qi = 0; qi < direct.length; qi++) {
              const q = direct[qi];
              const qidStr = String(q.id);
              if (addedSet.has(qidStr) || !removedSet || !removedSet.has(qidStr)) {
                if (!seen.has(qidStr)) {
                  seen.add(qidStr);
                  qs.push(q);
                }
              }
            }
            for (let ai = 0; ai < addedList.length; ai++) {
              const qidStr = String(addedList[ai]);
              if (!seen.has(qidStr)) {
                const q = preloaded.questionById ? preloaded.questionById.get(qidStr) : null;
                if (q) {
                  seen.add(qidStr);
                  qs.push(q);
                }
              }
            }
          }
        } else {
          qs = questionsData.filter(q => isQuestionInDocFolder(q, p.id, overrides));
        }
        const docSet = collectDocFolderQuestionIds(p.id, overrides, foldersList, null, preloadedCtx);
        const bookNodeId = 'book:' + p.id;
        const explicitBookMode = getExplicitFolderSortMode(bookNodeId);
        const attached = buildUserFolderTreeNodesForParent(bookNodeId, explicitBookMode || booksGroupMode, preloadedCtx);
        const childDocs = typeof buildPlacedDocTreeNodesForParent === 'function'
          ? buildPlacedDocTreeNodesForParent(bookNodeId, explicitBookMode || booksGroupMode, Object.assign({}, preloadedCtx, { chaptersAssigned: true }))
          : [];
        const customTree = (typeof isCustomTreeDoc === 'function') && isCustomTreeDoc(p.id, customTreeDocsSet);
        if (!qs.length && !docSet.size && !(customTree && (attached.length || childDocs.length))) return;

        const title = parseTextbookTitle(p.name || p.filename);
        const latestPubMs = p && p.latestPublishedAt ? Date.parse(p.latestPublishedAt) : 0;
        const docCreatedMs = Math.max(folderCreatedAtMs(p), Number.isFinite(latestPubMs) ? latestPubMs : 0);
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

    function buildFolderTreePreloadContext(opts = null) {
      const overrides = (opts && opts.overrides)
        || (typeof readDocFolderOverridesCached === 'function' ? readDocFolderOverridesCached() : readDocFolderOverrides());
      const foldersList = (opts && opts.foldersList)
        || (typeof readUserFoldersCached === 'function' ? readUserFoldersCached() : readUserFolders());
      const placements = (opts && opts.placements)
        || (typeof readDocPlacements === 'function' ? readDocPlacements({ _cached: true }) : {});
      const customTreeDocsSet = (opts && opts.customTreeDocsSet)
        || (typeof readCustomTreeDocs === 'function' ? readCustomTreeDocs({ _asSet: true }) : new Set());
      const questionsByDocId = new Map();
      const questionById = new Map();
      const qsList = typeof questionsData !== 'undefined' && Array.isArray(questionsData) ? questionsData : [];
      for (let i = 0; i < qsList.length; i++) {
        const q = qsList[i];
        if (!q) continue;
        if (q.id !== undefined && q.id !== null) questionById.set(String(q.id), q);
        const docId = q.documentId ? String(q.documentId) : '';
        if (!docId) continue;
        let arr = questionsByDocId.get(docId);
        if (!arr) {
          arr = [];
          questionsByDocId.set(docId, arr);
        }
        arr.push(q);
      }
      const docsByEffectiveParent = new Map();
      const docsList = typeof papersData !== 'undefined' && Array.isArray(papersData) ? papersData : [];
      const hasEff = typeof getEffectiveDocParentId === 'function';
      for (let i = 0; i < docsList.length; i++) {
        const p = docsList[i];
        if (!p || p.folderHidden || (p.published || 0) <= 0) continue;
        const mtype = p.materialType || 'exam';
        const eff = hasEff ? getEffectiveDocParentId(p.id, mtype, foldersList, placements) : (mtype === 'book' ? 'group:books' : 'group:papers');
        let bucket = docsByEffectiveParent.get(eff);
        if (!bucket) {
          bucket = [];
          docsByEffectiveParent.set(eff, bucket);
        }
        bucket.push(p);
      }
      const userChildMap = typeof buildUserFolderChildMap === 'function' ? buildUserFolderChildMap(foldersList) : null;
      return {
        overrides,
        foldersList,
        placements,
        customTreeDocsSet,
        questionsByDocId,
        questionById,
        docsByEffectiveParent,
        userChildMap,
        docQidsMemo: new Map(),
        userFolderQidsMemo: new Map(),
        chaptersAssigned: Boolean(opts && opts.chaptersAssigned),
      };
    }

    function getFolderTreeRoots() {
      const treePreload = typeof buildFolderTreePreloadContext === 'function'
        ? buildFolderTreePreloadContext({ chaptersAssigned: true })
        : null;
      if (typeof assignTextbookChapters === 'function') assignTextbookChapters(treePreload);
      const allLibraryCount = (
        ((typeof libraryBackgroundPending !== 'undefined' && libraryBackgroundPending) ||
          (typeof libraryOnDemandMode !== 'undefined' && libraryOnDemandMode)) &&
        typeof libraryTotalCount === 'number' &&
        libraryTotalCount > questionsData.length
      ) ? libraryTotalCount : questionsData.length;
      const roots = [];
      roots.push({ id: 'all', type: 'all', label: '全部题库', icon: '\u{1F4DA}', count: allLibraryCount, children: [] });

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
      const recentTreeWin = (typeof filterState !== 'undefined' && filterState && filterState.smartFilter === 'recent')
        ? (typeof resolveRecentWindowKey === 'function' ? resolveRecentWindowKey(filterState.recentWindow) : (filterState.recentWindow || '30d'))
        : (typeof readPreferredRecentWindow === 'function' ? readPreferredRecentWindow() : '30d');
      const recentOnlyOneNoteActive = Boolean(
        typeof filterState !== 'undefined' && filterState && filterState.smartFilter === 'recent' && filterState.recentOnlyOneNote
      );
      const recentTreeCount = typeof countRecentViewedQuestions === 'function'
        ? countRecentViewedQuestions(recentTreeWin, { onlyOneNote: recentOnlyOneNoteActive })
        : (typeof readRecentQuestions === 'function' ? readRecentQuestions().length : 0);
      const recentTreeWinLabel = typeof recentWindowLabel === 'function'
        ? recentWindowLabel(recentTreeWin)
        : '近 30 天';
      roots.push({
        id: 'smart:recent',
        type: 'smart',
        smartKey: 'recent',
        label: '最近浏览',
        icon: '🕑',
        count: recentTreeCount,
        createdLabel: '当前时间范围：' + recentTreeWinLabel + (recentOnlyOneNoteActive ? ' · 仅 OneNote 做题' : ''),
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
      const customTags = buildTagTreeNodes('custom', { includeEmpty: true, tagIndexMap });
      const knowTagIds = tagCatalogue.filter(t => t.kind === 'knowledge' && t.active !== false).map(t => t.id);
      const methTagIds = tagCatalogue.filter(t => t.kind === 'method' && t.active !== false).map(t => t.id);
      const customTagIds = tagCatalogue.filter(t => t.kind === 'custom' && t.active !== false).map(t => t.id);
      const knowQuestionCount = countQuestionsForTagIdSet(knowTagIds, tagIndexMap);
      const methQuestionCount = countQuestionsForTagIdSet(methTagIds, tagIndexMap);
      const customQuestionCount = countQuestionsForTagIdSet(customTagIds, tagIndexMap);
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
        },
        {
          id: 'group:custom',
          type: 'group',
          label: '自定义',
          icon: '\u{1F516}',
          count: customQuestionCount,
          tagKind: 'custom',
          createdAtMs: 0,
          createdLabel: '已贴题 ' + customQuestionCount + ' 道 · 自定义标签 ' + customTagIds.length + ' 个',
          children: customTags
        }
      ], tagsSectionMode);
      roots.push({
        id: 'section:tags',
        type: 'section',
        sectionKind: 'tags',
        label: '标签',
        icon: '\u{1F4D3}',
        count: countQuestionsForTagIdSet(knowTagIds.concat(methTagIds, customTagIds), tagIndexMap),
        actionLabel: '+',
        actionTitle: '新建标签（知识点 ' + knowTagIds.length + ' · 方法 ' + methTagIds.length + ' · 自定义 ' + customTagIds.length + '）',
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
        ? buildPlacedDocTreeNodesForParent('section:folders', folderSectionMode, treePreload || { chaptersAssigned: true })
        : [];
      const folderChildren = sortFolderTreeNodes(
        buildUserFolderTreeNodes(folderSectionMode, treePreload).concat(rootPlacedDocs),
        folderSectionMode
      );
      const papers = buildPaperTreeNodes(papersGroupMode, treePreload ? { _preloaded: treePreload } : null);
      const paperGroupSubfolders = buildUserFolderTreeNodesForParent('group:papers', papersGroupMode, treePreload);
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

      const books = buildTextbookTreeNodes(booksGroupMode, Object.assign({ skipAssign: true }, treePreload ? { _preloaded: treePreload } : {}));
      const bookGroupSubfolders = buildUserFolderTreeNodesForParent('group:books', booksGroupMode, treePreload);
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

      // 父资料已经不在列表里的自建夹（书被归档、临时不在数据里）：单开一栏，
      // 不能混进根级文件夹，否则删一本书就等于把整棵章节树倒进「文件夹」。
      const detachedSubfolders = buildUserFolderTreeNodesForParent('__detached__', folderSectionMode, treePreload);
      if (detachedSubfolders.length) {
        folderChildren.push({
          id: 'group:detached',
          type: 'group',
          label: '原资料已归档',
          icon: folderIconFor('group:detached', detachedSubfolders.length > 0),
          count: detachedSubfolders.reduce((s, n) => s + (n.count || 0), 0),
          children: sortFolderTreeNodes(detachedSubfolders, folderSectionMode)
        });
      }

      const allPublishedDocsCount = papersData.filter(p => !p.folderHidden && (p.published || 0) > 0).length;
      const totalFolderCount = ((treePreload && treePreload.foldersList) ? treePreload.foldersList.length : readUserFolders().length) + allPublishedDocsCount;
      roots.push({
        id: 'section:folders',
        type: 'section',
        sectionKind: 'folders',
        label: '文件夹',
        icon: '📁',
        count: allLibraryCount,
        folderCount: totalFolderCount,
        actionLabel: '+',
        actionTitle: '新建文件夹',
        actionCall: 'event.stopPropagation(); createUserFolder(null)',
        children: folderChildren
      });

      return roots;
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
      // 有上级路径就把「路径：…」带进气泡正文。
      // 注意类型名是 bookchapter / booksection（没有下划线）—— 早先写成
      // book_chapter / book_section，导致章、节这两类节点的路径永远算不出来，
      // 气泡里只剩一个时间戳。
      const pathTipTypes = ['userfolder', 'paper', 'book', 'bookchapter', 'booksection', 'custom'];
      const hasParentPath = fullPathParts.length > 1 && pathTipTypes.includes(node.type);
      // 「被挡住才弹」是用户定的规矩，所以章、节只带路径、仍然只在截断时弹；
      // 只有下面这几种（路径信息本身就是想看的东西）才允许没截断也弹。
      const alwaysTipTypes = ['userfolder', 'paper', 'book', 'custom'];
      const alwaysShowTip = hasParentPath && alwaysTipTypes.includes(node.type);
      const pathText = hasParentPath ? ('路径：' + fullPathParts.join(' / ')) : '';
      const rawTipBody = [pathText, node.createdLabel || (node.type === 'tag' ? '拖题贴标；拖标签改归属，按住 Alt 可多父' : '')].filter(Boolean).join(' · ');
      const tipTitle = escapeHtml(node.label || '');
      const tipBody = escapeHtml(rawTipBody);
      const timeTip = tipTitle
        ? ` data-tip-title="${tipTitle}"${tipBody ? ` data-tip-body="${tipBody}"` : ''} data-tip-when-truncated="1"${alwaysShowTip ? ' data-tip-always="1"' : ''}`
        : '';
      const isMethodTag = node.type === 'tag' && node.tagKind === 'method';
      const isCustomTag = node.type === 'tag' && node.tagKind === 'custom';
      const activeCls = isActive
        ? (isMethodTag ? 'bg-violet-50 text-violet-900 font-semibold' : (isCustomTag ? 'bg-sky-50 text-sky-900 font-semibold' : 'bg-slate-100 text-slate-900 font-semibold'))
        : 'text-slate-600 hover:bg-slate-100';
      const countCls = isActive
        ? (isMethodTag ? 'text-violet-700' : (isCustomTag ? 'text-sky-700' : 'text-slate-700'))
        : 'text-slate-400';
      let tagDot = '';
      if (node.type === 'tag' && node.tagId) {
        const meta = tagCatalogue.find(t => String(t.id) === String(node.tagId));
        if (meta && meta.color) {
          tagDot = '<span class="w-1.5 h-1.5 rounded-full shrink-0 ring-1 ring-black/5" style="background:' + escapeHtml(meta.color) + '"></span>';
        } else {
          tagDot = '<span class="w-1.5 h-1.5 rounded-full shrink-0 ' + (isMethodTag ? 'bg-violet-400' : (isCustomTag ? 'bg-sky-500' : 'bg-emerald-400')) + '"></span>';
        }
      }

      const treeSvgMap = {
        '\u{1F4DA}': '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/></svg>',
        '🕑': '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><polyline points="12 7 12 12 15.5 14"/></svg>',
        '🌐': '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M3.6 9h16.8M3.6 15h16.8M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/></svg>',
        '\u{1F3F7}': '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><path d="M20.59 13.41 13.42 20.58a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82Z"/><line x1="7" y1="7" x2="7.01" y2="7"/></svg>',
        '\u{1F9E9}': '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>',
        '🔖': '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"/></svg>',
        '📁': '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg>',
        '📂': '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><path d="m6 14 1.5-2.9A2 2 0 0 1 9.24 10H20a2 2 0 0 1 1.94 2.5l-1.54 6a2 2 0 0 1-1.95 1.5H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H18a2 2 0 0 1 2 2v2"/></svg>'
      };
      const nodeIconStr = String(node.icon || '');
      const nodeIconTone = (nodeIconStr === '📁' || nodeIconStr === '📂')
        ? (node.type === 'paper' ? ' is-paper' : (node.type === 'book' ? ' is-book' : ' is-folder'))
        : (node.smartKey === 'favorites' ? ' is-fav' : '');
      const nodeIconHtml = treeSvgMap[nodeIconStr]
        ? '<span class="ftree-node-icon shrink-0' + nodeIconTone + '" aria-hidden="true">' + treeSvgMap[nodeIconStr] + '</span>'
        : (nodeIconStr ? '<span class="ftree-node-icon shrink-0' + nodeIconTone + '" aria-hidden="true">' + nodeIconStr + '</span>' : '');

      const isSelected = Boolean(folderTreeState.selectedIds && folderTreeState.selectedIds.has(node.id));
      return '<div id="ftree-' + escapeHtml(node.id) + '" tabindex="-1" data-folder-enterable="1" class="flex items-center justify-between rounded-md px-1.5 py-1 transition-colors ' +
        activeCls + (isSelected ? ' ftree-selected' : '') +
        '"' +
        dragAttr + dropAttr + timeTip +
        ' oncontextmenu="handleFolderTreeContextMenu(event, \'' + safeNodeId + '\')">' +
        '<div class="flex items-center gap-1 min-w-0 cursor-pointer flex-1" onclick="applyFolderNode(\'' + safeNodeId + '\', true, event)"' +
        (hasKids
          ? ' ondblclick="event.stopPropagation(); toggleFolderByDoubleClick(\'' + safeNodeId + '\')"'
          : '') +
        '>' +
        arrow +
        tagDot +
        nodeIconHtml +
        '<span class="truncate text-[11px]" data-tree-label="' + safeNodeId + '">' + escapeHtml(node.label) + '</span>' +
        '</div>' +
        '<span' + (node.id === 'smart:favorites' ? ' id="folderTreeFavoriteCount"' : '') + ' class="font-mono text-[10px] shrink-0 ml-1 ' + (kidsHtml ? 'hidden ' : '') + countCls + '">' + countDisplay + '</span>' +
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
      if (typeof syncFolderTreeMultiSelectVisuals === 'function') syncFolderTreeMultiSelectVisuals();
      const sel = document.getElementById('treeSortSelect');
      if (sel && sel.value !== currentPaperSort) sel.value = currentPaperSort;
      updateEagleAppMainMenuCounts();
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
        const node = folderNodeRegistry.get(nodeId);
        if (node && (node.type === 'book' || node.type === 'bookchapter') && node.paperId && typeof ensurePaperFolderQuestionsLoaded === 'function') {
          ensurePaperFolderQuestionsLoaded(node.paperId);
        }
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
      const clearBtn = document.getElementById('btnClearTreeSearch');
      if (clearBtn) clearBtn.classList.toggle('hidden', !folderTreeState.search);
      renderFolderTree();
    }

    function clearFolderTreeSearch({ collapse = false } = {}) {
      folderTreeState.search = '';
      const searchEl = document.getElementById('treeSearchInput');
      if (searchEl) searchEl.value = '';
      const clearBtn = document.getElementById('btnClearTreeSearch');
      if (clearBtn) clearBtn.classList.add('hidden');
      if (collapse) {
        const bar = document.getElementById('treeSearchBar');
        const toggleBtn = document.getElementById('btnToggleTreeSearch');
        if (bar) bar.classList.add('hidden');
        if (toggleBtn) toggleBtn.setAttribute('aria-pressed', 'false');
      }
      if (typeof renderFolderTree === 'function') renderFolderTree();
    }

    function toggleTreeSearchBar(forceOpen) {
      const bar = document.getElementById('treeSearchBar');
      const input = document.getElementById('treeSearchInput');
      const toggleBtn = document.getElementById('btnToggleTreeSearch');
      if (!bar) return;
      const shouldOpen = typeof forceOpen === 'boolean' ? forceOpen : bar.classList.contains('hidden');
      bar.classList.toggle('hidden', !shouldOpen);
      if (toggleBtn) toggleBtn.setAttribute('aria-pressed', String(shouldOpen));
      if (shouldOpen) {
        if (input && typeof input.focus === 'function') input.focus();
      } else if (folderTreeState.search) {
        clearFolderTreeSearch();
      }
    }

    // ================= 拖放归档（题目 -> 文件夹，文件夹/智能文件夹互移嵌套） =================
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

    /** 指针落在行的上 30% / 下 30% / 中间 → before / after / into（Eagle 同级插线）。 */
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
          if ((dropZone === 'union' || dropZone === 'intersect')
            && payload.folderType === 'userfolder' && targetNode.type === 'userfolder') {
            if (!targetNode.folderId || String(targetNode.folderId) === String(payload.itemId)) return false;
            if (dropZone === 'union') {
              if (isFolderDescendantOrSelf(list, payload.itemId, targetNode.folderId)) return false;
              return canPlaceFolderUnderParent(list, payload.itemId, targetNode.folderId, false);
            }
            const targetFolder = list.find(x => String(x.id) === String(targetNode.folderId));
            if (!targetFolder) return false;
            return canPlaceFolderUnderParent(list, null, targetFolder.parentId || null, false);
          }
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
      applyFolderDropVisual(el, zone, payload, e, targetNode);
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
          if (zone === 'union' && typeof unionUserFoldersByDrag === 'function') {
            unionUserFoldersByDrag(payload.itemId, targetNode.folderId);
          } else if (zone === 'intersect' && typeof intersectUserFoldersByDrag === 'function') {
            intersectUserFoldersByDrag(payload.itemId, targetNode.folderId);
          } else if (zone === 'before' || zone === 'after') {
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
    let folderPickerExpanded = new Set();
    let folderPickerSearch = '';
    const folderPickerNodeMeta = new Map();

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
      const pickerPreload = typeof buildFolderTreePreloadContext === 'function' ? buildFolderTreePreloadContext() : null;
      const list = (pickerPreload && pickerPreload.foldersList) || readUserFolders();
      const bookNodes = typeof buildTextbookTreeNodes === 'function'
        ? buildTextbookTreeNodes(null, pickerPreload ? { includeAllBooks: true, _preloaded: pickerPreload } : { includeAllBooks: true })
        : [];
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

    function buildPickerFolderRowsHtml(list, rootKey, baseDepth, excluded, isCustom, movedId = '', kw = '', preloadedContext = null) {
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
          const movedIdsList = Array.isArray(movedId) ? movedId : (movedId ? [movedId] : []);
          const isSelfOrChild = Boolean(
            (excluded && excluded.has(item.id)) ||
            (!isCustom && typeof isFolderDescendantOrSelf === 'function' && movedIdsList.some(mid => isFolderDescendantOrSelf(list, mid, item.id)))
          );
          const exceedsDepth = movedIdsList.some(mid => !isSelfOrChild && !canPlaceFolderUnderParent(list, mid, item.id, isCustom));
          const pad = 8 + depth * 18;
          const icon = isCustom ? '🔖' : ((hasKids && isExpanded) ? '📂' : '📁');
          const count = isCustom
            ? countQuestionsForFilterSpec(item.filter)
            : collectUserFolderQuestionIds(item.id, list, null, preloadedContext).size;
          const arrowHtml = hasKids
            ? `<button type="button" onclick="event.stopPropagation(); togglePickerNodeExpand('${escapeInlineJsArg(expandKey)}')" class="w-5 h-6 inline-flex items-center justify-center rounded text-slate-400 hover:text-slate-700 hover:bg-slate-200/70 cursor-pointer shrink-0 select-none text-[10px]" aria-label="${isExpanded ? '收起子文件夹' : '展开子文件夹'}">${isExpanded ? '▾' : '▸'}</button>`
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
      const isCustom = mode === 'move_custom' || mode === 'move_multi_custom';
      const isMoveDoc = mode === 'move_doc';
      const isMultiUnified = mode === 'move_multi_unified';
      const isMove = (mode === 'move_user' || mode === 'move_custom' || isMoveDoc || isMultiUnified || mode === 'move_multi_custom');
      const rawMovedIds = (mode === 'move_multi_unified' || mode === 'move_multi_custom')
        ? (folderPickerState.sourceIds || [])
        : (isMove && folderPickerState.sourceId ? [folderPickerState.sourceId] : []);
      const movedIdsForCheck = rawMovedIds.map(id => (id.startsWith('userfolder:') ? id.slice('userfolder:'.length) : id));
      const movedId = isMultiUnified || mode === 'move_multi_custom' ? movedIdsForCheck : (movedIdsForCheck[0] || '');
      const pickerPreload = (!isCustom && typeof buildFolderTreePreloadContext === 'function')
        ? buildFolderTreePreloadContext({ chaptersAssigned: false })
        : null;
      const list = isCustom
        ? readCustomSmartFolders()
        : ((pickerPreload && pickerPreload.foldersList) || readUserFolders());
      let excluded = null;
      if (mode === 'move_user' || mode === 'move_custom' || mode === 'move_multi_custom' || isMultiUnified) {
        excluded = new Set();
        movedIdsForCheck.forEach(mid => {
          if (!mid.startsWith('paper:') && !mid.startsWith('book:')) {
            collectFolderSubtreeIds(list, mid).forEach(id => excluded.add(id));
          }
        });
        if (!excluded.size) excluded = null;
      }
      const kw = folderPickerSearch;

      let html = '';
      if (isMoveDoc && !kw) {
        const isBookMoved = String(movedId).startsWith('book:');
        html += `<button type="button" onclick="selectFolderFromPicker('section:folders')" class="w-full text-left px-3 py-2 rounded-md border border-dashed border-slate-300 text-xs text-slate-700 hover:bg-emerald-50 hover:border-emerald-400 cursor-pointer mb-1">🏠 放到文件夹顶层（根目录）</button>`;
        html += `<button type="button" onclick="selectFolderFromPicker('__default__')" class="w-full text-left px-3 py-2 rounded-md border border-dashed border-slate-300 text-xs text-slate-700 hover:bg-emerald-50 hover:border-emerald-400 cursor-pointer mb-1">↩️ 恢复默认分组（${isBookMoved ? '教材版本' : '试卷'}）</button>`;
      } else if (isMultiUnified && !kw) {
        html += `<button type="button" onclick="selectFolderFromPicker('section:folders')" class="w-full text-left px-3 py-2 rounded-md border border-dashed border-slate-300 text-xs text-slate-700 hover:bg-emerald-50 hover:border-emerald-400 cursor-pointer mb-1">🏠 放到文件夹顶层（根目录）</button>`;
        if (rawMovedIds.some(id => id.startsWith('paper:') || id.startsWith('book:'))) {
          html += `<button type="button" onclick="selectFolderFromPicker('__default__')" class="w-full text-left px-3 py-2 rounded-md border border-dashed border-slate-300 text-xs text-slate-700 hover:bg-emerald-50 hover:border-emerald-400 cursor-pointer mb-1">↩️ 恢复各自默认分组（试卷 / 教材版本）</button>`;
        }
      } else if (isMove && !kw) {
        html += `<button type="button" onclick="selectFolderFromPicker('')" class="w-full text-left px-3 py-2 rounded-md border border-dashed border-slate-300 text-xs text-slate-700 hover:bg-emerald-50 hover:border-emerald-400 cursor-pointer mb-1">🏠 设为根目录（顶层，无父文件夹）</button>`;
      }

      if (isCustom) {
        const smartHtml = buildPickerFolderRowsHtml(list, '__root__', 0, excluded, true, movedId, kw);
        html += smartHtml || `<div class="py-6 text-center text-xs text-slate-400">${kw ? '没有匹配的智能文件夹' : '暂无其他智能文件夹可选'}</div>`;
        container.innerHTML = html;
        return;
      }

      const rootUserHtml = buildPickerFolderRowsHtml(list, '__root__', 0, excluded, false, movedId, kw, pickerPreload);
      html += rootUserHtml;

      const exams = papersData.filter(p => !p.folderHidden && (p.published || 0) > 0 && (p.materialType || 'exam') !== 'book');
      const books = papersData.filter(p => !p.folderHidden && (p.published || 0) > 0 && (p.materialType || 'exam') === 'book');
      const overrides = (pickerPreload && pickerPreload.overrides) || readDocFolderOverrides();
      const bookTreeNodes = (!isMove && typeof buildTextbookTreeNodes === 'function')
        ? buildTextbookTreeNodes(null, pickerPreload ? { includeAllBooks: true, _preloaded: pickerPreload } : { includeAllBooks: true })
        : [];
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
            ? `<button type="button" onclick="event.stopPropagation(); togglePickerNodeExpand('${escapeInlineJsArg(ch.id)}')" class="w-5 h-6 inline-flex items-center justify-center rounded text-slate-400 hover:text-slate-700 hover:bg-slate-200/70 cursor-pointer shrink-0 select-none text-[10px]" aria-label="${isChExpanded ? '收起小节' : '展开小节'}">${isChExpanded ? '▾' : '▸'}</button>`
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
        const groupSubfoldersHtml = buildPickerFolderRowsHtml(list, groupId, 1, excluded, false, movedId, kw, pickerPreload);
        let docsHtml = '';
        docs.forEach(doc => {
          const targetKey = prefix + doc.id;
          const docLabel = formatLabel(doc);
          const docSelfMatch = !kw || String(docLabel || '').toLowerCase().includes(kw) || String(doc.name || '').toLowerCase().includes(kw);
          const childUserHtml = buildPickerFolderRowsHtml(list, targetKey, 2, excluded, false, movedId, docSelfMatch ? '' : kw, pickerPreload);
          const bookNode = prefix === 'book:' ? bookNodeByPaperId.get(String(doc.id)) : null;
          const chapNodes = bookNode ? (bookNode.children || []).filter(c => c.type === 'bookchapter') : [];
          const bookChapsHtml = (!isMove && chapNodes.length) ? renderBookChapterRowsHtml(doc.id, chapNodes, 2) : '';
          if (kw && !docSelfMatch && !childUserHtml && !bookChapsHtml) return;

          const docSet = collectDocFolderQuestionIds(doc.id, overrides, list, null, pickerPreload);
          const ov = overrides[String(doc.id)] || { added: [], removed: [] };
          const delta = (Array.isArray(ov.added) ? ov.added.length : 0) - (Array.isArray(ov.removed) ? ov.removed.length : 0);
          const docCount = Math.max(Math.max(0, Number(doc.published || 0) + delta), docSet.size);
          const isSelfOrChildDoc = Boolean(
            isMove && typeof isFolderDescendantOrSelf === 'function' && movedIdsForCheck.some(mid => (mid.startsWith('paper:') || mid.startsWith('book:')) && isFolderDescendantOrSelf(list, mid, targetKey))
          );
          const docAllowed = !isMove || (!isSelfOrChildDoc && movedIdsForCheck.every(mid => canPlaceFolderUnderParent(list, mid, targetKey, false)));
          const hasInnerFolders = Boolean(childUserHtml || chapNodes.length);
          const isDocExpanded = Boolean(kw) || folderPickerExpanded.has(targetKey);
          const docArrow = hasInnerFolders
            ? `<button type="button" onclick="event.stopPropagation(); togglePickerNodeExpand('${escapeInlineJsArg(targetKey)}')" class="w-5 h-6 inline-flex items-center justify-center rounded text-slate-400 hover:text-slate-700 hover:bg-slate-200/70 cursor-pointer shrink-0 select-none text-[10px]" aria-label="${isDocExpanded ? '收起内部文件夹' : '展开内部文件夹'}">${isDocExpanded ? '▾' : '▸'}</button>`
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
          const groupAllowed = movedIdsForCheck.every(mid => canPlaceFolderUnderParent(list, mid, groupId, false));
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
      } else if (st.mode === 'move_multi_unified') {
        if (typeof moveMultipleUnifiedFolderNodes === 'function') moveMultipleUnifiedFolderNodes(st.sourceIds, targetId || null);
      } else if (st.mode === 'move_multi_custom') {
        if (typeof moveMultipleCustomSmartFolders === 'function') moveMultipleCustomSmartFolders(st.sourceIds, targetId || null);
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
      const hasFolderMulti = Boolean(folderTreeState && folderTreeState.selectedIds && folderTreeState.selectedIds.size >= 2);
      if (e.key === 'Delete' && !e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey
        && (folderKeyboardArmed || folderTreeHasKeyboardFocus() || hasFolderMulti)) {
        if (typeof e.preventDefault === 'function') e.preventDefault();
        const selected = (folderTreeState && folderTreeState.selectedIds && folderTreeState.selectedIds.size > 0)
          ? (typeof getSelectedFolderNodeIds === 'function' ? getSelectedFolderNodeIds() : Array.from(folderTreeState.selectedIds))
          : [];
        const focusedRow = document.activeElement?.closest?.('[data-folder-enterable="1"]');
        const focusedId = focusedRow?.id?.startsWith('ftree-') ? focusedRow.id.slice(6) : '';
        const fallbackId = focusedId || folderKeyboardCursorId || (folderTreeState && folderTreeState.activeId);
        const candidates = selected.length ? selected : (fallbackId ? [fallbackId] : []);
        const targets = candidates.filter(id => {
          const n = folderNodeRegistry.get(id);
          return n && (n.type === 'userfolder' || n.type === 'paper' || n.type === 'book' || n.type === 'custom');
        });
        if (targets.length && typeof confirmDeleteFolderNodes === 'function') {
          confirmDeleteFolderNodes(targets);
        }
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
          'bg-slate-100', 'text-slate-900', 'bg-violet-50', 'text-violet-900', 'font-semibold'
        );
        el.classList.add('text-slate-600', 'hover:bg-slate-100');
        const cntEl = el.lastElementChild;
        if (cntEl) {
          cntEl.classList.remove('text-slate-700', 'text-violet-700');
          cntEl.classList.add('text-slate-400');
        }
        if (el === targetEl) {
          el.classList.remove('text-slate-600', 'hover:bg-slate-100');
          el.classList.add(isMethod ? 'bg-violet-50' : 'bg-slate-100', isMethod ? 'text-violet-900' : 'text-slate-900', 'font-semibold');
          if (cntEl) {
            cntEl.classList.remove('text-slate-400');
            cntEl.classList.add(isMethod ? 'text-violet-700' : 'text-slate-700');
          }
        }
      });
      if (typeof paintFolderKeyboardCursor === 'function') paintFolderKeyboardCursor();
      if (typeof syncFolderTreeMultiSelectVisuals === 'function') syncFolderTreeMultiSelectVisuals();
      return true;
    }

    function ensurePaperFolderQuestionsLoaded(paperId) {
      if (!paperId || typeof fetch !== 'function' || typeof ensureDocumentQuestionsLoaded !== 'function') return;
      const targetPaper = papersData.find(p => String(p.id) === String(paperId));
      const wantTotal = (targetPaper && targetPaper.published) || 0;
      if (!targetPaper || wantTotal <= 0) return;
      let existingCount = 0;
      for (let i = 0; i < questionsData.length; i++) {
        if (String(questionsData[i].documentId) === String(paperId)) existingCount += 1;
      }
      if (existingCount < wantTotal) {
        void ensureDocumentQuestionsLoaded(paperId, targetPaper, wantTotal);
      }
    }

    function applyFolderNode(nodeId, preserveExpansion = false, triggerEvent = null) {
      const clickEvt = triggerEvent || (typeof window !== 'undefined' ? window.event : null);
      if (clickEvt && (clickEvt.ctrlKey || clickEvt.metaKey || clickEvt.shiftKey) && typeof handleFolderTreeMultiSelectClick === 'function') {
        if (handleFolderTreeMultiSelectClick(clickEvt, nodeId)) return;
      }
      if (folderTreeState && folderTreeState.selectedIds && folderTreeState.selectedIds.size > 0 && typeof clearFolderMultiSelection === 'function') {
        clearFolderMultiSelection({ rerender: false });
      }
      if (typeof cancelRecentQuestionDwell === 'function') cancelRecentQuestionDwell();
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
      if (typeof readQuestionPosition === 'function') {
        const position = readQuestionPosition();
        if (position) folderReadingPositions.set(folderTreeState.activeId, position);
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
      if (typeof armFolderKeyboardIfTreeEvent === 'function') armFolderKeyboardIfTreeEvent(clickEvt);
      folderTreeState.activeId = nodeId;
      if (folderTreeState) {
        folderTreeState.selectionAnchorId = (typeof isFolderNodeMultiSelectable === 'function' && isFolderNodeMultiSelectable(node)) ? nodeId : '';
      }
      const expandedSizeBefore = folderTreeState.expanded.size;
      // 鼠标单击只选中和筛题。若先自动展开自己并重画，随后的双击会反向收起。
      // 键盘定位等调用仍保留原来的自动展开行为。
      const revealSelection = () => { if (!preserveExpansion) expandFolderAncestors(nodeId); };

      filterState.smartFilter = '';
      filterState.recentWindow = '';
      filterState.recentOnlyOneNote = false;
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
        if (typeof ensurePaperFolderQuestionsLoaded === 'function') ensurePaperFolderQuestionsLoaded(node.paperId);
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
        if (typeof ensurePaperFolderQuestionsLoaded === 'function') ensurePaperFolderQuestionsLoaded(node.paperId);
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
        if (typeof ensurePaperFolderQuestionsLoaded === 'function') ensurePaperFolderQuestionsLoaded(node.paperId);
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
        filterState.recentWindow = node.smartKey === 'recent'
          ? (typeof readPreferredRecentWindow === 'function' ? readPreferredRecentWindow() : '30d')
          : '';
        filterState.folderType = 'smart';
      } else if (node.type === 'custom') {
        applyCustomSmartFolder(node.customId, preserveExpansion);
        if (typeof resumeQuestionPosition === 'function') resumeQuestionPosition(folderReadingPositions.get(nodeId));
        if (typeof settleFolderKeyboardAfterApply === 'function') settleFolderKeyboardAfterApply();
        return;
      }

      const expandedChanged = folderTreeState.expanded.size !== expandedSizeBefore;
      if (typeof resolveSortForNode === 'function') filterState.sortBy = resolveSortForNode(node);
      if (expandedChanged || typeof syncFolderTreeActiveHighlight !== 'function' || !syncFolderTreeActiveHighlight(nodeId)) {
        renderFolderTree();
      }
      renderInlineActiveChips();
      updateFavoritesBadge();
      const folderLoadSpec = (typeof buildFolderNodeFilterSpec === 'function' ? buildFolderNodeFilterSpec(node) : null)
        || (typeof buildFolderSpecFromFilter === 'function' ? buildFolderSpecFromFilter(filterState) : null);
      const shouldLoadFolderAsync = typeof nodeNeedsOnDemandFolderLoad === 'function' && nodeNeedsOnDemandFolderLoad(node, folderLoadSpec);
      if (typeof folderNodeLoading !== 'undefined') {
        if (shouldLoadFolderAsync) {
          folderNodeLoading = true;
        } else {
          if (typeof folderNodeLoadingToken !== 'undefined') folderNodeLoadingToken += 1;
          folderNodeLoading = false;
        }
      }
      applyFilters();
      if (shouldLoadFolderAsync && typeof loadActiveFolderNodeQuestions === 'function') {
        void loadActiveFolderNodeQuestions(node, folderLoadSpec, nodeId);
      }
      if (typeof resumeQuestionPosition === 'function') resumeQuestionPosition(folderReadingPositions.get(nodeId));
      if (filterState.smartFilter === 'recent' && typeof ensureRecentViewedLoaded === 'function') {
        void ensureRecentViewedLoaded(filterState.recentWindow, { onlyOneNote: Boolean(filterState.recentOnlyOneNote) });
      }
      if (typeof settleFolderKeyboardAfterApply === 'function') settleFolderKeyboardAfterApply();
    }


    // ---- 死按钮修复：标签 AND / OR 逻辑切换 ----
    function syncTagLogicButtons() {
      const andBtn = document.getElementById('dropTagAnd');
      const orBtn = document.getElementById('dropTagOr');
      for (const [btn, key] of [[andBtn, 'and'], [orBtn, 'or']]) {
        if (!btn) continue;
        btn.className = 'tag-picker-logic-btn' + (filterState.tagLogic === key ? ' is-active' : '');
        btn.setAttribute('aria-pressed', String(filterState.tagLogic === key));
      }
    }

    function setTagLogic(logic) {
      filterState.tagLogic = (logic === 'or') ? 'or' : 'and';
      syncTagLogicButtons();
      renderInlineActiveChips();
      applyFilters();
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
        if (typeof closeSortMenu === 'function') closeSortMenu();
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
      return `<span class="inline-flex items-center gap-0.5 pl-1.5 pr-1 py-0.5 rounded border text-xs ${style}"><span>${text}</span><button onclick="${removeCall}" class="font-bold cursor-pointer opacity-60 hover:opacity-100" aria-label="移除此条件">×</button></span>`;
    }

    // 维度组头：× = 清空该维度全部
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



    function clearUnifiedSearchKeyword() {
      filterState.keyword = '';
      resetServerLibrarySearchState();
      const input = document.getElementById('globalSearchInput');
      if (input) input.value = '';
      if (typeof window.__syncEagleSearchClearUI === 'function') window.__syncEagleSearchClearUI();
    }

    function clearKeywordFilter() {
      clearUnifiedSearchKeyword();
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
      if (typeof syncSearchInputScopeHint === 'function') syncSearchInputScopeHint();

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
          <span class="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-900 border border-emerald-200 text-xs max-w-[260px]">
            <span class="truncate min-w-0" data-tip-title="${escapeHtml(paperFull)}" data-tip-when-truncated="1">项目: ${escapeHtml(shortFilterLabel(paperFull))}</span>
            <button onclick="filterByPaper('')" class="text-emerald-700 hover:text-emerald-950 font-bold ml-0.5 cursor-pointer shrink-0" aria-label="移除试卷筛选">×</button>
          </span>
        `;
      }

      // 智能视图已由下方 smartFilter 芯片表达，不再叠画范围芯片
      const folderCoveredBySmart = folderNode && folderNode.type === 'smart' && Boolean(filterState.smartFilter);
      if (folderNode && folderTreeState.activeId !== 'all' && !folderCoveredBySmart) {
        const folderFull = folderNode.pathLabel || folderNode.label || '';
        // 不写「文件夹:」前缀：标签/试卷/自建夹都只显示名称本身
        html += `
          <span class="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-900 border border-indigo-200 text-xs max-w-[260px]">
            <span class="truncate min-w-0" data-tip-title="${escapeHtml(folderFull)}" data-tip-when-truncated="1">${escapeHtml(shortFilterLabel(folderFull))}</span>
            <button onclick="clearActiveFolderScope()" class="text-indigo-700 hover:text-indigo-950 font-bold ml-0.5 cursor-pointer shrink-0" aria-label="清除文件夹范围">×</button>
          </span>
        `;
      }

      // 作用域（智能视图）排在搜索关键词之前，直观表达「在此范围内 → 搜索关键词」
      if (filterState.smartFilter) {
        if (filterState.smartFilter === 'recent') {
          const activeWin = resolveRecentWindowKey(filterState.recentWindow);
          const activeWinLabel = recentWindowLabel(activeWin);
          const onlyOneNote = Boolean(filterState.recentOnlyOneNote);
          html += `
            <span class="relative inline-flex items-center rounded bg-amber-50 text-amber-900 border border-amber-200 text-xs">
              <button
                id="pillBtnRecentWindow"
                type="button"
                onclick="toggleRecentWindowMenu(event)"
                aria-label="切换最近浏览时间范围"
                class="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-l hover:bg-amber-100/80 transition-colors cursor-pointer"
              >
                <span>🕑 最近浏览 · ${escapeHtml(activeWinLabel)}</span>
                <svg class="w-3 h-3 opacity-70" fill="none" viewBox="0 0 24 24" stroke="currentColor" aria-hidden="true"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 9l-7 7-7-7"/></svg>
              </button>
              <button
                type="button"
                onclick="clearSmartFilter()"
                aria-label="移除最近浏览范围"
                class="text-amber-700 hover:text-amber-950 font-bold px-1.5 py-0.5 cursor-pointer border-l border-amber-200/70"
              >×</button>
              <div id="dropdownRecentWindow" onclick="event.stopPropagation()" class="hidden dropdown-menu absolute left-0 top-full mt-1.5 w-56 rounded-xl bg-white border border-slate-200 shadow-2xl p-1.5 z-[70] space-y-0.5 text-xs font-normal text-slate-700"></div>
            </span>
          `;
          if (onlyOneNote) {
            html += `
              <span class="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-800 border border-indigo-200 text-xs">
                <span>📝 仅 OneNote 做题</span>
                <button type="button" onclick="toggleRecentOnlyOneNote(event)" aria-label="取消仅看 OneNote 做题" class="text-indigo-700 hover:text-indigo-950 font-bold ml-0.5 cursor-pointer">×</button>
              </span>
            `;
          }
        } else {
          const smartNames = {
            favorites: `<span class="inline-flex items-center gap-1">${getHeartIconSvg(true, 'w-3 h-3')}<span>我收藏的试题</span></span>`,
            onenote: '📝 OneNote 中有笔记',
            uncategorized: '📂 未分类试题',
            ai_unverified: '⚡ AI生成未核对',
            deriv: '🔥 导数与极值压轴题',
            hard_geo: '📐 4星+ 几何与向量',
            need_tags: '🟡 待补充考点标签',
            random: '🔀 随机模式'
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
              <button type="button" onclick="clearSmartFilter()" class="${smartBtnCls} font-bold ml-0.5 cursor-pointer" aria-label="移除视图筛选">×</button>
            </span>
          `;
        }
      }

      if (filterState.keyword) {
        const keywordFull = '搜索「' + filterState.keyword + '」';
        html += `
          <span class="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-slate-50 text-slate-700 border border-slate-200 text-xs max-w-[260px]">
            <span class="truncate min-w-0" data-tip-title="${escapeHtml(keywordFull)}" data-tip-when-truncated="1">${escapeHtml(shortFilterLabel(keywordFull, 28))}</span>
            <button onclick="clearKeywordFilter()" class="font-bold cursor-pointer opacity-60 hover:opacity-100 shrink-0" aria-label="清除搜索关键词">×</button>
          </span>
        `;
      }

      if (filterState.chapter) {
        html += `
          <span class="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-blue-50 text-blue-800 border border-blue-200 text-xs">
            <span>章节: ${escapeHtml(filterState.chapter)}</span>
            <button onclick="clearChapterFilter()" class="text-blue-600 hover:text-blue-900 font-bold cursor-pointer" aria-label="清除章节筛选">×</button>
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
          clearUnifiedSearchKeyword();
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
      filterState.recentWindow = '';
      filterState.recentOnlyOneNote = false;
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
      if (typeof resolveSortForNode === 'function') filterState.sortBy = resolveSortForNode('all');
      clearFolderTreeSearch({ collapse: true });

      const searchInput = document.getElementById('globalSearchInput');
      if (searchInput) searchInput.value = '';
      if (typeof window.__syncEagleSearchClearUI === 'function') window.__syncEagleSearchClearUI();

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

    function renderSortToolbarMenu() {
      const menu = document.getElementById('sortDropdownMenu');
      if (!menu) return;
      if (!menu.dataset.rendered) {
        menu.innerHTML = SORT_MODE_OPTIONS.map((item, index) => {
          const divider = item.groupStart && index > 0 ? '<div class="sort-menu-sep" role="separator"></div>' : '';
          return `${divider}<button type="button" class="sort-menu-item" role="menuitemradio" data-sort-mode="${item.mode}" onclick="handleSortChange('${item.mode}')" title="${item.hint}"><span class="sort-menu-icon" aria-hidden="true">${item.icon}</span><span class="sort-menu-label">${item.label}</span><span class="sort-menu-check" aria-hidden="true">✓</span></button>`;
        }).join('');
        menu.dataset.rendered = '1';
      }
      syncSortToolbarUI();
    }

    function syncSortToolbarUI() {
      const current = sortModeMeta(filterState.sortBy);
      const label = document.getElementById('sortToolbarLabel');
      if (label) label.textContent = current.shortLabel || current.label;
      const button = document.getElementById('btnSortMenu');
      if (button) {
        button.title = `排序方式：${current.label}`;
        button.setAttribute('aria-label', `排序方式：${current.label}`);
      }
      const menu = document.getElementById('sortDropdownMenu');
      if (menu) {
        menu.querySelectorAll('[data-sort-mode]').forEach(item => {
          const active = item.getAttribute('data-sort-mode') === current.mode;
          item.classList.toggle('is-active', active);
          item.setAttribute('aria-checked', active ? 'true' : 'false');
        });
      }
    }

    function toggleSortMenu(event) {
      if (event) {
        event.preventDefault();
        event.stopPropagation();
      }
      renderSortToolbarMenu();
      const menu = document.getElementById('sortDropdownMenu');
      const button = document.getElementById('btnSortMenu');
      if (!menu) return;
      const willOpen = menu.classList.contains('hidden');
      if (willOpen) {
        document.querySelectorAll('.dropdown-menu').forEach(el => el.classList.add('hidden'));
        menu.classList.remove('hidden');
      } else {
        menu.classList.add('hidden');
      }
      if (button) button.setAttribute('aria-expanded', willOpen ? 'true' : 'false');
    }

    function closeSortMenu() {
      const menu = document.getElementById('sortDropdownMenu');
      const button = document.getElementById('btnSortMenu');
      if (menu) menu.classList.add('hidden');
      if (button) button.setAttribute('aria-expanded', 'false');
    }

    function handleSortChange(sortVal) {
      if (!SORT_MODE_OPTIONS.some(item => item.mode === sortVal)) return;
      filterState.sortBy = sortVal;
      writeFolderSortPref(folderTreeState.activeId || 'all', sortVal);
      if (typeof hideEagleContextMenu === 'function') hideEagleContextMenu();
      closeSortMenu();
      syncSortToolbarUI();
      applyFilters();
    }

    function renderTagAgeFilterRow() {
      if (typeof syncTagPickerChrome === 'function') syncTagPickerChrome();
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

    let tagFilterView = 'all';
    let tagFilterApplyScheduled = false;

    function scheduleTagFilterApply() {
      if (tagFilterApplyScheduled) return;
      const run = () => {
        tagFilterApplyScheduled = false;
        applyFilters();
      };
      if (typeof requestAnimationFrame === 'function' && typeof setTimeout === 'function') {
        tagFilterApplyScheduled = true;
        requestAnimationFrame(() => { setTimeout(run, 0); });
      } else if (typeof setTimeout === 'function') {
        tagFilterApplyScheduled = true;
        setTimeout(run, 0);
      } else {
        applyFilters();
      }
    }

    function getTagFilterSourceTags() {
      const activeTags = (Array.isArray(tagCatalogue) ? tagCatalogue : []).filter(t => t && t.active !== false);
      return activeTags.length ? activeTags : tagGroupsData.flatMap(g => g.tags || []);
    }

    function tagPickerBoxMarkup(picked, banned) {
      if (picked) {
        return '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m3.2 8.2 3 3 6.4-6.6"/></svg>';
      }
      if (banned) {
        return '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M3.5 8h9"/></svg>';
      }
      return '';
    }

    function syncTagPickerChrome(sourceTags = getTagFilterSourceTags()) {
      const selectedIds = filterState.selectedTagIds || [];
      const excludedIds = filterState.excludedTagIds || [];
      const activeCount = new Set([...selectedIds, ...excludedIds]).size;
      const allCountEl = document.getElementById('dropTagAllCount');
      const selectedCountEl = document.getElementById('dropTagSelectedCount');
      if (allCountEl) allCountEl.textContent = String(sourceTags.length);
      if (selectedCountEl) selectedCountEl.textContent = String(activeCount);
      const setViewClass = (id, on) => {
        const el = document.getElementById(id);
        if (!el) return;
        el.className = 'tag-picker-view-btn' + (on ? ' is-active' : '');
        el.setAttribute('aria-pressed', String(on));
      };
      setViewClass('dropTagViewAll', tagFilterView === 'all');
      setViewClass('dropTagViewSelected', tagFilterView === 'selected');
      // 右键菜单激活的「按打标时长筛选」会让胶囊角标 +1；浮层内按需露出当前状态并允许就地清除，避免幽灵角标。
      const ageBar = document.getElementById('dropTagAgeActiveBar');
      if (ageBar) {
        const preset = String(filterState.tagAgePreset || '').trim();
        if (preset) {
          const label = (typeof tagAgePresetLabel === 'function' ? tagAgePresetLabel(preset) : '') || preset;
          ageBar.innerHTML = `<span>打标时长：${escapeHtml(label)}</span><button type="button" onclick="setTagAgePreset('')" class="tag-picker-age-clear" aria-label="清除打标时长筛选">清除</button>`;
          if (ageBar.classList) ageBar.classList.remove('hidden');
          else ageBar.className = 'tag-picker-age-bar';
        } else {
          ageBar.innerHTML = '';
          if (ageBar.classList) ageBar.classList.add('hidden');
          else ageBar.className = 'tag-picker-age-bar hidden';
        }
      }
    }

    function updateTagFilterRow(tagId, picked, banned, rowEl = null) {
      const container = document.getElementById('dropTagListContainer');
      let row = rowEl;
      if (!row && container && typeof container.querySelectorAll === 'function') {
        for (const candidate of container.querySelectorAll('[data-tag-id]')) {
          if (candidate.getAttribute('data-tag-id') === String(tagId)) {
            row = candidate;
            break;
          }
        }
      }
      if (!row) {
        renderTagFilterDropdownList();
        return;
      }
      if (tagFilterView === 'selected' && !picked && !banned) {
        if (typeof row.remove === 'function') row.remove();
        syncTagPickerChrome();
        if (container && typeof container.querySelector === 'function' && !container.querySelector('[data-tag-id]')) {
          const q = String((document.getElementById('dropTagSearchInput') || {}).value || '').trim();
          container.innerHTML = `<div class="tag-picker-empty">${q ? `没有匹配「${escapeHtml(q)}」的标签` : '还没有选择标签'}</div>`;
        }
        return;
      }
      row.className = 'tag-picker-row' + (picked ? ' is-included' : banned ? ' is-excluded' : '');
      if (typeof row.setAttribute === 'function') {
        row.setAttribute('aria-pressed', String(picked));
        const nameEl = typeof row.querySelector === 'function' ? row.querySelector('.tag-picker-name') : null;
        const labelBase = (nameEl && nameEl.textContent) ? String(nameEl.textContent) : '';
        if (labelBase) {
          row.setAttribute('aria-label', `${labelBase}${picked ? '（已选）' : banned ? '（已排除）' : ''}`);
        }
      }
      const box = typeof row.querySelector === 'function' ? row.querySelector('.tag-picker-box') : null;
      if (box) box.innerHTML = tagPickerBoxMarkup(picked, banned);
      syncTagPickerChrome();
    }

    function setTagFilterView(view) {
      tagFilterView = view === 'selected' ? 'selected' : 'all';
      renderTagFilterDropdownList();
    }

    function clearTagFilters() {
      filterState.selectedTagIds = [];
      filterState.excludedTagIds = [];
      filterState.tagAgePreset = '';
      renderTagAgeFilterRow();
      renderTagFilterDropdownList();
      updateFilterPillBadges();
      applyFilters();
    }

    function handleTagFilterContext(tagId, e, rowEl = null) {
      if (e) {
        e.preventDefault();
        e.stopPropagation();
      }
      handleTagFilterClick(tagId, { altKey: true, stopPropagation() {} }, rowEl);
    }

    function renderTagFilterDropdownList() {
      const container = document.getElementById('dropTagListContainer');
      if (!container) return;
      // 搜索框 oninput 会进这里：直接读输入框，匹配名称、别名、拼音。
      const searchEl = document.getElementById('dropTagSearchInput');
      const query = searchEl ? String(searchEl.value || '') : '';
      syncTagLogicButtons();
      const sourceTags = getTagFilterSourceTags();
      syncTagPickerChrome(sourceTags);
      const selectedIds = filterState.selectedTagIds || [];
      const excludedIds = filterState.excludedTagIds || [];
      const filtered = sourceTags.filter(t => {
        if (tagFilterView === 'selected' && !selectedIds.includes(t.id) && !excludedIds.includes(t.id)) return false;
        return matchTagByQuery(t, query);
      });
      if (!filtered.length) {
        const q = query.trim();
        const msg = q
          ? `没有匹配「${escapeHtml(q)}」的标签`
          : tagFilterView === 'selected' ? '还没有选择标签' : '还没有标签';
        container.innerHTML = `<div class="tag-picker-empty">${msg}</div>`;
        return;
      }
      // 平铺展示时优先把已激活与高频有题标签排在前面，避免大量 0 题预设标签把常用标签挤出首屏。
      const hasQuery = Boolean(query.trim());
      const ordered = filtered.slice().sort((a, b) => {
        if (!hasQuery && tagFilterView === 'all') {
          const aActive = selectedIds.includes(a.id) || excludedIds.includes(a.id) ? 1 : 0;
          const bActive = selectedIds.includes(b.id) || excludedIds.includes(b.id) ? 1 : 0;
          if (aActive !== bActive) return bActive - aActive;
        }
        const aCount = Number(a.count ?? a.useCount ?? 0);
        const bCount = Number(b.count ?? b.useCount ?? 0);
        if ((aCount > 0) !== (bCount > 0)) return bCount > 0 ? 1 : -1;
        if (aCount !== bCount) return bCount - aCount;
        return 0;
      });
      container.innerHTML = ordered.map(t => {
        const picked = selectedIds.includes(t.id);
        const banned = excludedIds.includes(t.id);
        const count = Number(t.count ?? t.useCount ?? 0);
        const stateCls = picked ? ' is-included' : banned ? ' is-excluded' : '';
        const safeIdAttr = escapeHtml(String(t.id ?? ''));
        const safeIdJs = typeof escapeInlineJsArg === 'function'
          ? escapeInlineJsArg(t.id)
          : String(t.id ?? '').replace(/\\/g, '\\\\').replace(/'/g, "\\'");
        const safeName = escapeHtml(t.name);
        const stateText = picked ? '（已选）' : banned ? '（已排除）' : '';
        return `<button type="button" data-tag-id="${safeIdAttr}" aria-pressed="${picked}" aria-label="${safeName}${stateText}" title="${safeName}（左键选择 · 右键排除）" onclick="handleTagFilterClick('${safeIdJs}', event, this)" oncontextmenu="handleTagFilterContext('${safeIdJs}', event, this)" class="tag-picker-row${stateCls}">
          <span class="tag-picker-box">${tagPickerBoxMarkup(picked, banned)}</span>
          <span class="tag-picker-name">${safeName}</span>
          <span class="tag-picker-count">${count}</span>
        </button>`;
      }).join('');
      triggerKaTeX(container);
    }

    function handleTagFilterClick(tagId, e, rowEl = null) {
      if (e) e.stopPropagation();
      const alt = !!(e && e.altKey);
      if (alt) {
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
      const picked = filterState.selectedTagIds.includes(tagId);
      const banned = filterState.excludedTagIds.includes(tagId);
      // 只更新这一行的对号/排除态，保留列表 DOM、滚动位置与 CSS 过渡；重筛题表延后一帧。
      updateTagFilterRow(tagId, picked, banned, rowEl);
      updateFilterPillBadges();
      scheduleTagFilterApply();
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
        <button onclick="toggleTypeFilter('${o.code}')"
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
          <button onclick="toggleStarFilter(${s})"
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
                : 'bg-white border-slate-200 text-slate-600 hover:border-amber-400'}">${s}★</button>`;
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

    // 事件委托兼容列表虚拟挂载和内容净化；不把图片 URL 拼进内联脚本。
    document.addEventListener('click', (event) => {
      const button = event.target.closest && event.target.closest('[data-eagle-option-preview]');
      const image = button && button.querySelector('img');
      if (!image) return;
      event.stopPropagation();
      previewImageModal(image.currentSrc || image.src, image.alt);
    }, true);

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
          const chips = (g.tags || []).map(t => `<span class="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-slate-100 text-slate-700 text-[10px]">${escapeHtml(t.name)}<button type="button" onclick="removeTagFromPersonalGroup('${safeId}', '${escapeInlineJsArg(t.id)}')" class="text-slate-400 hover:text-rose-500" aria-label="移出分组">×</button></span>`).join('');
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

    async function reloadTagCatalogue() {
      try {
        const res = await fetch(`${API_BASE}/api/library/tags`, {
          headers: { 'X-QB-Request': '1', 'Referer': window.location.href },
          cache: 'no-store'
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
      const kind = (modalTagGroupKind === 'knowledge' || modalTagGroupKind === 'method' || modalTagGroupKind === 'custom')
        ? modalTagGroupKind
        : 'custom';
      openTagCreateModal({ kind, mode: 'tag_manager' });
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

    // ================= 全局快捷键与事件监听 =================
    function setupEventListeners() {
      const qContainer = document.getElementById('questionListContainer');
      if (qContainer) {
        qContainer.addEventListener('scroll', () => {
          const ctxMenuEl = document.getElementById('eagleContextMenu');
          if (ctxMenuEl && !ctxMenuEl.classList.contains('hidden')) {
            hideEagleContextMenu();
          }
          eagleVirtualList.onScroll();
          collapseCompactRowsOutOfView();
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
          if (zipFile) {
            e.preventDefault();
            e.stopPropagation();
            void handleLocalZipDropImport(zipFile);
            return;
          }
          const imageFiles = files.filter(isSupportedEagleImageFile);
          if (imageFiles.length) {
            e.preventDefault();
            e.stopPropagation();
            void handleEagleScreenshotUpload(imageFiles);
          }
        });
      }

      // 配图尺寸/环绕入口统一走事件委托：题面 HTML 会过 sanitizeMathHtml，
      // 里面所有 on* 属性都会被净化器删掉，不能再靠 inline onclick/oncontextmenu。
      document.addEventListener('click', (ev) => {
        const chip = ev.target && typeof ev.target.closest === 'function'
          ? ev.target.closest('.eagle-fig-resize-chip') : null;
        if (!chip) return;
        const host = chip.closest('.eagle-q-figure-layoutable[data-fig-layout-key]');
        if (!host) return;
        ev.preventDefault();
        ev.stopPropagation();
        openFigureLayoutMenu(ev, host.dataset.figLayoutKey || '', host.dataset.figDocId || '', host.dataset.figNumber || '');
      }, true);
      document.addEventListener('contextmenu', (ev) => {
        const host = ev.target && typeof ev.target.closest === 'function'
          ? ev.target.closest('.eagle-q-figure-layoutable[data-fig-layout-key]') : null;
        if (!host) return;
        openFigureLayoutMenu(ev, host.dataset.figLayoutKey || '', host.dataset.figDocId || '', host.dataset.figNumber || '');
      }, true);
      document.addEventListener('dblclick', (ev) => {
        const host = ev.target && typeof ev.target.closest === 'function'
          ? ev.target.closest('.eagle-q-figure-layoutable[data-fig-layout-key]') : null;
        if (!host) return;
        openFigureLayoutMenu(ev, host.dataset.figLayoutKey || '', host.dataset.figDocId || '', host.dataset.figNumber || '');
      }, true);

      document.addEventListener('paste', (e) => {
        const t = e.target;
        const imageFiles = extractEagleClipboardImages(e.clipboardData);
        const isSearchBar = Boolean(t && (t.id === 'tugHomeSearchInput' || t.id === 'globalSearchInput'));
        if (t && typeof t.closest === 'function' && t.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"]')) {
          // 首页与顶栏搜索框均只接受纯文本；剪贴板里是图片时直接承接截图录题，兑现提示文案
          if (!isSearchBar || !imageFiles.length) return;
        }
        if (document.querySelector('#unifiedEditModal:not(.hidden), #communityPublishModal:not(.hidden), #communityImportModal:not(.hidden), #basketExportModal:not(.hidden), #eaglePreferencesModal:not(.hidden), dialog[open]')) {
          return;
        }
        if (!imageFiles.length) return;
        e.preventDefault();
        void handleEagleScreenshotUpload(imageFiles);
      });

      const searchInput = document.getElementById('globalSearchInput');
      if (searchInput) {
        const clearSearchBtn = document.getElementById('btnClearGlobalSearch');
        const kbdSlashEl = document.getElementById('globalSearchKbdSlash');
        const syncSearchClearUI = () => {
          const hasText = Boolean(String(searchInput.value || '').trim());
          if (clearSearchBtn) clearSearchBtn.classList.toggle('hidden', !hasText);
          if (kbdSlashEl) kbdSlashEl.classList.toggle('hidden', hasText);
        };
        window.__syncEagleSearchClearUI = syncSearchClearUI;
        syncSearchClearUI();

        let searchComposing = false;
        const commitSearch = (val) => {
          syncSearchClearUI();
          filterState.keyword = val;
          if (serverSearchDebounceTimer) {
            clearTimeout(serverSearchDebounceTimer);
            serverSearchDebounceTimer = null;
          }
          if (serverSearchAbortController) {
            serverSearchAbortController.abort();
            serverSearchAbortController = null;
          }
          serverSearchToken += 1;
          if (!val) {
            resetServerLibrarySearchState();
            applyFilters();
            return;
          }
          if (filterState.folderType === 'trash' || filterState.smartFilter === 'onenote_timeline') {
            resetServerLibrarySearchState();
            applyFilters();
            return;
          }
          // 上一关键词的结果先失效，等新的全库搜索回来再换列表；输入期间旧画面保持不动。
          serverSearchActive = false;
          serverSearchError = false;
          serverSearchTotal = 0;
          serverSearchNextOffset = null;
          serverSearchItems = [];
          serverSearchEngine = '';
          serverSearchRequestSignature = '';
          serverSearchLoading = false;
          scheduleServerLibrarySearch(val);
          const countEl = document.getElementById('matchedQuestionCount');
          if (countEl) countEl.innerText = '…';
          const sentinelEl = document.getElementById('chunkSentinel');
          if (sentinelEl && (!Array.isArray(filteredQuestions) || filteredQuestions.length === 0)) {
            sentinelEl.innerHTML = '<div class="py-4 text-center text-xs text-slate-400">正在搜索…</div>';
          }
        };
        if (clearSearchBtn) {
          clearSearchBtn.addEventListener('click', (ev) => {
            ev.preventDefault();
            searchInput.value = '';
            commitSearch('');
            searchInput.focus();
          });
        }
        searchInput.addEventListener('compositionstart', () => {
          searchComposing = true;
        });
        searchInput.addEventListener('compositionend', (e) => {
          searchComposing = false;
          commitSearch(e.target.value.trim());
        });
        searchInput.addEventListener('input', (e) => {
          syncSearchClearUI();
          if (searchComposing || e.isComposing) return;
          commitSearch(e.target.value.trim());
        });
        searchInput.addEventListener('keydown', (e) => {
          if (e.key !== 'Escape' || e.isComposing) return;
          e.preventDefault();
          e.stopPropagation();
          if (searchInput.value) {
            searchInput.value = '';
            commitSearch('');
          } else {
            searchInput.blur();
          }
        });
      }

      window.addEventListener('resize', () => {
        const ctxMenuEl = document.getElementById('eagleContextMenu');
        if (ctxMenuEl && !ctxMenuEl.classList.contains('hidden')) {
          hideEagleContextMenu();
        }
      });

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
          if (typeof closeSortMenu === 'function') closeSortMenu();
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
        if (e.defaultPrevented || e.isComposing || e.keyCode === 229) return;
        const shortcutsOpen = document.getElementById('shortcutsModal')?.classList.contains('hidden') === false;
        if (shortcutsOpen) {
          if (e.key === 'Escape') {
            e.preventDefault();
            closeShortcutsModal();
          }
          return;
        }
        const questionOverlayOpen = ['quickLookModal', 'originalPaperModal'].some(
          id => document.getElementById(id)?.classList.contains('hidden') === false
        );
        const openDialogs = typeof document.querySelectorAll === 'function' ? document.querySelectorAll('dialog[open]') : [];
        const editingDialogOpen = Array.from(openDialogs).some(el => Boolean(el?.open));
        const openFixedModals = typeof document.querySelectorAll === 'function'
          ? document.querySelectorAll('[id$="Modal"].fixed.inset-0:not(.hidden):not(#quickLookModal):not(#originalPaperModal)')
          : [];
        const otherModalOpen = openFixedModals.length > 0;
        if (otherModalOpen && e.key !== 'Escape') return;
        // Tab：专注模式（输入框内不拦截，留给焦点移动）
        if (e.key === 'Tab' && !e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey) {
          if (!questionOverlayOpen && !editingDialogOpen && !isEditableKeyTarget(e.target)) {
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
          // 审题弹窗上方若叠开了图片灯箱、原卷核验或右键菜单，Esc 按层级先关最顶层，不把底下的快速审题一起关掉。
          const qlVisible = document.getElementById('quickLookModal')?.classList.contains('hidden') === false;
          if (qlVisible) {
            const ctxMenu = document.getElementById('eagleContextMenu');
            if (ctxMenu && !ctxMenu.classList.contains('hidden')) {
              hideEagleContextMenu();
              return;
            }
            const lightboxEl = document.getElementById('imageLightboxModal');
            if (lightboxEl && !lightboxEl.classList.contains('hidden')) {
              closeImageLightboxModal();
              return;
            }
            const opEl = document.getElementById('originalPaperModal');
            if (opEl && !opEl.classList.contains('hidden')) {
              closeOriginalPaperModal();
              return;
            }
          }
          // 优先关闭打开中的筛选下拉浮层（含极简标签面板），避免焦点未落入浮层时按 Esc 无反应或误清选中态。
          const openDropdowns = Array.from(document.querySelectorAll('.dropdown-menu:not(.hidden)'));
          if (openDropdowns.length) {
            e.preventDefault();
            openDropdowns.forEach(d => d.classList.add('hidden'));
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
          closeSimilarQuestionsModal();
          closeEaglePreferencesModal();
          closeCommunityUploadCenter();
          closeCommunityPublishModal();
          closeCommunityImportModal();
          clearBatchSelection();
          if (typeof clearFolderMultiSelection === 'function') clearFolderMultiSelection();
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

        if (editingDialogOpen) return;
        if (!questionOverlayOpen && document.activeElement?.id === 'globalSearchInput'
          && e.ctrlKey && !e.altKey && !e.shiftKey && !e.metaKey
          && String(e.key || '').toLowerCase() === 'f') {
          e.preventDefault();
          toggleFilterPanel();
          return;
        }
        if (isTyping) return;

        // Eagle 式贴标，输入区和审题窗口保留自己的按键行为。
        if (!questionOverlayOpen && !e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey
          && !e.repeat && String(e.key || '').toLowerCase() === 't') {
          e.preventDefault();
          focusTagAutocompleteInput();
          return;
        }

        // 单键 [ / ] 显隐左右侧栏。收起提示里写的就是「] 单独打开右栏」，
        // 之前这条只在 Ctrl 组合段里出现过，单键按下去毫无反应。Ctrl+[ / Ctrl+] 依旧可用。
        if (!questionOverlayOpen && !e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey
          && !e.repeat && (e.key === '[' || e.key === ']' || e.code === 'BracketLeft' || e.code === 'BracketRight')) {
          e.preventDefault();
          if (e.key === '[' || e.code === 'BracketLeft') toggleLeftSidebar();
          else toggleRightInspector();
          return;
        }

        // 题库组合快捷键。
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
          if (lower === 'h') {
            if (!isEaglePluginEnabled('tiyouju-whiteboard', true)) return;
            e.preventDefault();
            const qlModal = document.getElementById('quickLookModal');
            const targetId = (qlModal && !qlModal.classList.contains('hidden'))
              ? (filteredQuestions[quickLookQuestionIndex]?.id || currentActiveQuestionId)
              : (currentActiveQuestionId || (filteredQuestions[0] && filteredQuestions[0].id));
            if (targetId) {
              openQuestionWhiteboard(targetId);
            } else {
              showToast('请先选择或聚焦一道题目', 'info');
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
          if (lower === 'g' && !questionOverlayOpen) {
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

        // #91: Ctrl+Z / Ctrl+Shift+Z / Ctrl+Y 统一由 window.Undo (eagle-workbench 作用域适配器) 仲裁与派发。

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

        // Ctrl+Shift+M: 给当前题新建一次 OneNote 练习
        if (e.ctrlKey && e.shiftKey && !e.altKey && !e.metaKey && (e.key === 'M' || e.key === 'm')) {
          e.preventDefault();
          const targetId = currentActiveQuestionId || (filteredQuestions[0] && filteredQuestions[0].id);
          if (targetId) {
            void startOneNoteAttempt(targetId);
          } else {
            showToast('请先选择或聚焦一道题目', 'info');
          }
          return;
        }

        // Ctrl+Shift+H: 给当前题新建一张空白手写白板重做页
        if (e.ctrlKey && e.shiftKey && !e.altKey && !e.metaKey && (e.key === 'H' || e.key === 'h')) {
          if (!isEaglePluginEnabled('tiyouju-whiteboard', true)) return;
          e.preventDefault();
          const qlModal = document.getElementById('quickLookModal');
          const targetId = (qlModal && !qlModal.classList.contains('hidden'))
            ? (filteredQuestions[quickLookQuestionIndex]?.id || currentActiveQuestionId)
            : (currentActiveQuestionId || (filteredQuestions[0] && filteredQuestions[0].id));
          if (targetId) {
            openQuestionWhiteboard(targetId, true);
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

        // Delete: 将选中或聚焦试题移入回收站（弹窗二次确认）；快速审题或原卷弹窗打开时不穿透到背后列表
        if (e.key === 'Delete' && !e.ctrlKey && !e.altKey && !e.metaKey) {
          if (questionOverlayOpen) {
            e.preventDefault();
            return;
          }
          e.preventDefault();
          const ids = resolveTargetQuestionIds();
          if (ids.length) {
            confirmDeleteQuestions(ids);
          } else {
            showToast('请先选择或聚焦要删除的题目', 'info');
          }
          return;
        }

        // Space: 打开/关闭快速审题 (Quick Look)；原卷核验或图片灯箱叠在上方时不误关底层审题窗
        if (e.code === 'Space' && !e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey
          && !e.target?.closest?.('button, a, [role="button"]')) {
          const opTop = document.getElementById('originalPaperModal')?.classList.contains('hidden') === false;
          const lbTop = document.getElementById('imageLightboxModal')?.classList.contains('hidden') === false;
          if (opTop || lbTop) return;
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
          return;
        }

        // 审题模式下的快捷键：左右箭头切题、上下/翻页滚动阅读区、V 切换解析、B 切换试题篮、F 切换收藏、F2 改题名
        const qlModal = document.getElementById('quickLookModal');
        if (qlModal && !qlModal.classList.contains('hidden')) {
          const qlPane = document.getElementById('qlReadingPane');
          if (!e.shiftKey && !e.ctrlKey && !e.altKey && !e.metaKey) {
            if (e.key === 'ArrowLeft') {
              e.preventDefault();
              navQuickLook(-1);
              return;
            }
            if (e.key === 'ArrowRight') {
              e.preventDefault();
              navQuickLook(1);
              return;
            }
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'PageDown' || e.key === 'PageUp') {
              e.preventDefault();
              if (qlPane) {
                const step = (e.key === 'PageDown' || e.key === 'PageUp')
                  ? Math.max(160, Math.round((qlPane.clientHeight || 400) * 0.85))
                  : 120;
                const dir = (e.key === 'ArrowDown' || e.key === 'PageDown') ? 1 : -1;
                qlPane.scrollTop = Math.max(0, qlPane.scrollTop + dir * step);
                if (typeof syncQuickLookStemFrame === 'function') syncQuickLookStemFrame();
              }
              return;
            }
            if (e.key === 'F2') {
              e.preventDefault();
              const qlNameEl = document.getElementById('qlNameInput');
              if (qlNameEl) {
                qlNameEl.focus();
                if (typeof qlNameEl.select === 'function') qlNameEl.select();
              }
              return;
            }
            const lower = String(e.key || '').toLowerCase();
            if (lower === 'v' && typeof toggleQuickLookAnalysis === 'function') {
              e.preventDefault();
              toggleQuickLookAnalysis();
              return;
            }
            if (lower === 'b' && typeof toggleBasketFromQuickLook === 'function') {
              e.preventDefault();
              toggleBasketFromQuickLook();
              return;
            }
            if (lower === 'f' && typeof toggleFavoriteFromQuickLook === 'function') {
              e.preventDefault();
              toggleFavoriteFromQuickLook();
              return;
            }
            if (e.key === '/') {
              e.preventDefault();
              return;
            }
          }
          return;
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

      // #91: 注册 Eagle 题库工作台撤销适配器，统一由 window.Undo 仲裁 Ctrl+Z / Ctrl+Shift+Z / Ctrl+Y
      if (window.Undo && typeof window.Undo.scope === 'function') {
        const eagleUndo = window.Undo.scope('eagle-workbench');
        eagleUndo.registerAdapter({
          priority: 10,
          isActive: () => true,
          canUndo: () => eagleFigureDisplayUndoStack.length > 0 || folderOrganizeUndoStack.length > 0,
          canRedo: () => typeof folderOrganizeRedoStack !== 'undefined' && folderOrganizeRedoStack.length > 0,
          peekUndoLabel: () => {
            const lastFigAt = eagleFigureDisplayUndoStack.length ? eagleFigureDisplayUndoStack[eagleFigureDisplayUndoStack.length - 1].at : 0;
            const lastFolderAt = folderOrganizeUndoStack.length ? folderOrganizeUndoStack[folderOrganizeUndoStack.length - 1].at : 0;
            return lastFigAt > 0 && lastFigAt >= lastFolderAt ? '配图样式调整' : '文件夹整理';
          },
          peekRedoLabel: () => '文件夹整理',
          undo: () => {
            const lastFigAt = eagleFigureDisplayUndoStack.length ? eagleFigureDisplayUndoStack[eagleFigureDisplayUndoStack.length - 1].at : 0;
            const lastFolderAt = folderOrganizeUndoStack.length ? folderOrganizeUndoStack[folderOrganizeUndoStack.length - 1].at : 0;
            if (lastFigAt > 0 && lastFigAt >= lastFolderAt) {
              return undoLastEagleFigureDisplayChange();
            }
            return undoLastFolderOrganizeAction();
          },
          redo: () => redoLastFolderOrganizeAction(),
        });
        window.Undo.activeScope = 'eagle-workbench';
      }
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
    window.toggleBatchMoreMenu = toggleBatchMoreMenu;
    window.closeBatchMoreMenu = closeBatchMoreMenu;
    window.openDedupCenterModal = openDedupCenterModal;
    window.closeDedupCenterModal = closeDedupCenterModal;
    window.switchDedupTab = switchDedupTab;
    window.openSimilarQuestionsModal = openSimilarQuestionsModal;
    window.closeSimilarQuestionsModal = closeSimilarQuestionsModal;
    window.loadSimilarQuestionsData = loadSimilarQuestionsData;
    window.changeSimilarQuestionsLimit = changeSimilarQuestionsLimit;
    window.mergeSimilarQuestionIntoTarget = mergeSimilarQuestionIntoTarget;
    window.bindVariantFromSimilarModal = bindVariantFromSimilarModal;
    window.toggleBasketFromSimilarModal = toggleBasketFromSimilarModal;
    window.locateSimilarQuestionInEagle = locateSimilarQuestionInEagle;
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
    window.retryServerLibrarySearch = retryServerLibrarySearch;
    window.selectAllMatchingFromServer = selectAllMatchingFromServer;
    window.toggleTreeSearchBar = toggleTreeSearchBar;
    window.clearFolderTreeSearch = clearFolderTreeSearch;
    window.openSolutionEditorForId = openSolutionEditorForId;
    window.openSolutionEditorFromQuickLook = openSolutionEditorFromQuickLook;
    window.openEditQuestionModal = openEditQuestionModal;
    window.closeEditQuestionModal = closeEditQuestionModal;
    window.startOneNoteAttempt = startOneNoteAttempt;
    window.batchOpenOneNote = batchOpenOneNote;
    window.openQuestionWhiteboard = openQuestionWhiteboard;
    window.batchOpenWhiteboard = batchOpenWhiteboard;
    window.openFolderNodesWhiteboard = openFolderNodesWhiteboard;
    window.toggleWhiteboardHistory = toggleWhiteboardHistory;
    window.openWhiteboardHistoryPage = openWhiteboardHistoryPage;
    window.closeWhiteboardHistory = closeWhiteboardHistory;
    window.openFolderNodeOneNote = openFolderNodeOneNote;
    window.openFolderOneNotePractice = openFolderOneNotePractice;
    window.openOneNoteAttempt = openOneNoteAttempt;
    window.loadOneNoteTimeline = loadOneNoteTimeline;
    window.openOneNoteTimelineForQuestion = openOneNoteTimelineForQuestion;
    window.clearOneNoteTimelineFilter = clearOneNoteTimelineFilter;
    window.toggleOneNoteHistory = toggleOneNoteHistory;
    window.openOneNoteHistoryPage = openOneNoteHistoryPage;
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
    // 界面桥：只上报工作台状态，不做任何操作。
    window.QBUi?.registerPage({
      kind: 'eagle',
      actionables: ['.question-card', '[data-question-id]', '.folder-node', '.eagle-folder-node'],
      describe: () => ({
        shown: Array.isArray(filteredQuestions) ? filteredQuestions.length : 0,
        total: Array.isArray(questionsData) ? questionsData.length : 0,
        basket: basketQuestionIds.size,
        selected: selectedQuestionIds.size,
        paper: filterState.paperName || '',
        folder: filterState.folderType || filterState.smartFilter || '',
        filters: {
          keyword: filterState.keyword || '',
          type: Array.isArray(filterState.questionTypes) ? filterState.questionTypes.join(',') : '',
          date: filterState.datePreset || '',
        },
        current: currentActiveQuestionId ? String(currentActiveQuestionId) : '',
        scale: document.documentElement.dataset.eagleUiScale || '',
      }),
    });
    window.__eagleWorkbenchLoaded = true;
    if (document.readyState === 'loading') {
      window.addEventListener('DOMContentLoaded', init, { once: true });
    } else {
      void init();
    }
  
