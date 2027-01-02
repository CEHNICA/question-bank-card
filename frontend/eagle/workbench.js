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
    /* eslint-disable-next-line prefer-const -- reassigned in workbench-filters.js */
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
    /* eslint-disable-next-line prefer-const -- reassigned in workbench-filters.js */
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
      missingAnswer: false,
      hasAnalysis: false,
      missingAnalysis: false,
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
      { mode: 'difficulty', icon: '⭐', label: '评分由高到低', shortLabel: '评分', hint: '按星级评分从高到低排' },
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
    const EAGLE_FIGURE_WRAP_MAX_MM = Math.min(EAGLE_FIGURE_COLUMN_MM * 0.58, Math.max(0, EAGLE_FIGURE_COLUMN_MM - 40));
    const EAGLE_FIGURE_LOCAL_ONLY_LAYOUTS = new Set(['inline', 'behind']);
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
    function findEagleQuestionsByPubOrId(pubId) {
      const pid = String(pubId || '');
      if (!pid) return [];
      const found = [];
      const seen = new Set();
      const pools = [questionsData, serverSearchItems, filteredQuestions];
      for (const pool of pools) {
        if (!Array.isArray(pool)) continue;
        for (const item of pool) {
          if (!item || seen.has(item)) continue;
          if (String(item.id) === pid || String(item.publicationId || '') === pid) {
            seen.add(item);
            found.push(item);
          }
        }
      }
      return found;
    }

    function clearLocalFigureLayoutOverridesForQuestion(q) {
      if (!q) return;
      const figs = Array.isArray(q.rawFigures) ? q.rawFigures : (Array.isArray(q.figures) ? q.figures : []);
      if (!figs.length) return;
      const docId = q.documentId || '';
      const num = q.questionNumber || q.number || 1;
      const store = readJsonStore(EAGLE_FIGURE_LAYOUT_KEY);
      let dirty = false;
      figs.forEach((f) => {
        if (!f) return;
        const key = figureLayoutKey(f, docId, num);
        if (key && Object.prototype.hasOwnProperty.call(store, key)) {
          delete store[key];
          dirty = true;
        }
      });
      if (dirty) writeJsonStore(EAGLE_FIGURE_LAYOUT_KEY, store);
    }

    function figureLayoutOf(fig, docId, number) {
      const store = readJsonStore(EAGLE_FIGURE_LAYOUT_KEY);
      const key = figureLayoutKey(fig, docId, number);
      const own = store[key];
      // 本机专属排布（嵌入/衬底）后端暂不存储，优先按本机设置生效；
      // 可同步排布（right/left/block）以服务端 fig.layout 为真相源，避免统一编辑台改完被旧 localStorage 覆盖。
      if (own && EAGLE_FIGURE_LOCAL_ONLY_LAYOUTS.has(own)) return own;
      if (fig && (fig.layout === 'right' || fig.layout === 'left')) return fig.layout === 'left' ? 'float-left' : 'float';
      if (fig && fig.layout === 'block') return 'block';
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
    function formatEagleFigureWidthReadout(mm, opts = null) {
      if (mm == null || !Number.isFinite(Number(mm))) {
        const autoMm = opts && Number.isFinite(Number(opts.autoMm)) ? Math.round(Number(opts.autoMm)) : null;
        return autoMm != null ? `自动（约 ${autoMm}mm）` : '自动（默认）';
      }
      const clean = Math.round(Number(mm) * 10) / 10;
      const pct = Math.max(1, Math.min(100, Math.round((clean / EAGLE_FIGURE_COLUMN_MM) * 100)));
      const note = opts && opts.wrapOverflow ? ' · 独占一行' : '';
      return `${clean}mm · ${pct}%${note}`;
    }

    // 记录首部环绕图在超宽预览时被临时挪到题干末尾前的原占位符，滑回 <=103mm 时无损复位
    const _eagleFigPreviewOriginMap = typeof WeakMap === 'function' ? new WeakMap() : null;

    function previewEagleFigureWidth(pubId, figIndex, widthMm) {
      const pid = String(pubId || '');
      const idx = Number(figIndex);
      if (!pid || !Number.isInteger(idx) || idx < 0) return;
      const clean = (widthMm == null || widthMm === '')
        ? null
        : Math.max(5, Math.min(EAGLE_FIGURE_COLUMN_MM, Math.round(Number(widthMm) * 10) / 10));
      let hasWrapOverflow = false;
      if (typeof document !== 'undefined' && typeof document.querySelectorAll === 'function') {
        const selector = `.eagle-q-figure[data-pub-id="${CSS.escape(pid)}"][data-fig-index="${idx}"]`;
        document.querySelectorAll(selector).forEach(box => {
          const img = box.querySelector('img');
          if (!img) return;
          const isFloatAnchor = box.classList.contains('eagle-q-figure-anchor');
          const intent = box.dataset ? String(box.dataset.figIntent || '') : '';
          const wantsWrap = isFloatAnchor || intent === 'float' || intent === 'float-left';
          const overWrap = wantsWrap && clean !== null && clean > EAGLE_FIGURE_WRAP_MAX_MM + 0.15;
          if (overWrap) hasWrapOverflow = true;
          if (isFloatAnchor) {
            box.classList.toggle('is-preview-wide', overWrap);
            // 首部无锚点环绕图超过 103mm 时，提交后会重排至题干末尾独占一行；预览阶段同步移动，松手零跳变
            if (box.dataset && box.dataset.topFloat === '1' && _eagleFigPreviewOriginMap) {
              if (overWrap) {
                if (!_eagleFigPreviewOriginMap.has(box) && box.parentElement && typeof document.createComment === 'function') {
                  const marker = document.createComment('eagle-fig-preview-origin');
                  box.parentElement.insertBefore(marker, box);
                  _eagleFigPreviewOriginMap.set(box, marker);
                  box.parentElement.appendChild(box);
                }
              } else if (_eagleFigPreviewOriginMap.has(box)) {
                const marker = _eagleFigPreviewOriginMap.get(box);
                if (marker && marker.parentNode) {
                  marker.parentNode.insertBefore(box, marker);
                  marker.parentNode.removeChild(marker);
                }
                _eagleFigPreviewOriginMap.delete(box);
              }
            }
          }
          const isBehind = box.classList.contains('eagle-q-figure-behind');
          if (clean !== null) {
            box.dataset.widthMm = String(clean);
            if (isBehind) {
              img.style.width = 'auto';
              img.style.maxWidth = `min(100%, ${clean}mm)`;
              img.style.maxHeight = '180px';
              img.style.height = 'auto';
            } else {
              img.style.width = `${clean}mm`;
              img.style.maxWidth = '100%';
              img.style.maxHeight = 'none';
              img.style.height = 'auto';
            }
          } else {
            box.dataset.widthMm = '';
            img.style.width = '';
            img.style.maxWidth = '';
            img.style.maxHeight = '';
          }
          const chip = box.querySelector('.eagle-fig-resize-chip');
          if (chip) {
            chip.textContent = clean !== null
              ? (isBehind ? `⤢ ${clean}mm · 衬底` : `⤢ ${clean}mm`)
              : (isBehind ? '⤢ 衬底 · 调整' : '⤢ 调大小');
          }
        });
      }
      const readout = document.getElementById('eagleFigWidthReadout');
      if (readout) readout.textContent = formatEagleFigureWidthReadout(clean, { wrapOverflow: hasWrapOverflow });
      const wrapNotice = document.getElementById('eagleFigWrapLimitHint');
      if (wrapNotice) wrapNotice.classList.toggle('hidden', !hasWrapOverflow);
    }

    function refreshSingleOrAllEagleQuestion(q) {
      if (q && typeof eagleVirtualList !== 'undefined' && eagleVirtualList) {
        if (typeof eagleVirtualList.invalidateQuestion === 'function') {
          eagleVirtualList.invalidateQuestion(q.id);
        }
        if (typeof eagleVirtualList.refreshSingleQuestion === 'function' && eagleVirtualList.refreshSingleQuestion(q.id)) {
          return true;
        }
      }
      refreshEagleFigureLayouts();
      return false;
    }

    async function commitEagleFigureDisplayChange(pubId, figIndex, patch, opts = null) {
      const pid = String(pubId || '');
      const idx = Number(figIndex);
      if (!pid || !Number.isInteger(idx) || idx < 0 || !patch || typeof patch !== 'object') return false;
      const matches = findEagleQuestionsByPubOrId(pid);
      const q = matches[0] || null;
      const fig = q && Array.isArray(q.rawFigures) ? q.rawFigures[idx] : null;
      if (!q || !fig) return false;

      const prev = {
        width_mm: fig.width_mm != null ? Number(fig.width_mm) : null,
        layout: fig.layout || 'auto',
      };
      const payloadPatch = { index: idx };
      const applyLocalFigureFields = (targetFig) => {
        if ('width_mm' in patch) {
          const rawW = patch.width_mm;
          const cleanW = (rawW == null || rawW === '')
            ? null
            : Math.max(5, Math.min(EAGLE_FIGURE_COLUMN_MM, Math.round(Number(rawW) * 10) / 10));
          payloadPatch.width_mm = cleanW;
          if (cleanW === null) delete targetFig.width_mm;
          else targetFig.width_mm = cleanW;
        }
        if ('layout' in patch && typeof patch.layout === 'string') {
          payloadPatch.layout = patch.layout;
          if (patch.layout === 'auto') delete targetFig.layout;
          else targetFig.layout = patch.layout;
        }
      };
      matches.forEach((item) => {
        if (Array.isArray(item.rawFigures) && item.rawFigures[idx]) {
          applyLocalFigureFields(item.rawFigures[idx]);
          item.figures = item.rawFigures;
        }
      });

      const skipUndo = Boolean(opts && opts.skipUndo);
      if (!skipUndo) {
        eagleFigureDisplayUndoStack.push({
          kind: 'server',
          pubId: pid,
          figIndex: idx,
          before: prev,
          beforeLocalKey: opts && opts.beforeLocalKey ? String(opts.beforeLocalKey) : '',
          beforeLocalLayout: opts && opts.beforeLocalLayout ? String(opts.beforeLocalLayout) : '',
          at: Date.now(),
        });
        while (eagleFigureDisplayUndoStack.length > EAGLE_FIGURE_DISPLAY_UNDO_LIMIT) {
          eagleFigureDisplayUndoStack.shift();
        }
      }

      matches.forEach(item => rebuildQuestionCardContent(item));
      refreshSingleOrAllEagleQuestion(q);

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
          matches.forEach((item) => {
            if (Array.isArray(item.rawFigures) && item.rawFigures[idx]) {
              item.rawFigures[idx] = Object.assign({}, item.rawFigures[idx], data.figures[idx]);
              item.figures = item.rawFigures;
              rebuildQuestionCardContent(item);
            }
          });
          refreshSingleOrAllEagleQuestion(q);
        }
        if (!skipUndo && typeof showToast === 'function') {
          const label = 'width_mm' in payloadPatch
            ? (payloadPatch.width_mm != null ? `配图宽度已设为 ${formatEagleFigureWidthReadout(payloadPatch.width_mm)}` : '配图宽度已恢复默认')
            : '配图排布已保存';
          showToast(`${label}（Ctrl+Z 撤销）`, 'success');
        }
        return true;
      } catch (err) {
        matches.forEach((item) => {
          const targetFig = Array.isArray(item.rawFigures) ? item.rawFigures[idx] : null;
          if (!targetFig) return;
          if (prev.width_mm == null) delete targetFig.width_mm;
          else targetFig.width_mm = prev.width_mm;
          if (!prev.layout || prev.layout === 'auto') delete targetFig.layout;
          else targetFig.layout = prev.layout;
          item.figures = item.rawFigures;
          rebuildQuestionCardContent(item);
        });
        if (!skipUndo) eagleFigureDisplayUndoStack.pop();
        refreshSingleOrAllEagleQuestion(q);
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
      if (entry.kind === 'local-layout') {
        const store = readJsonStore(EAGLE_FIGURE_LAYOUT_KEY);
        if (!entry.beforeLocalLayout || entry.beforeLocalLayout === 'auto') delete store[entry.layoutKey];
        else store[entry.layoutKey] = entry.beforeLocalLayout;
        writeJsonStore(EAGLE_FIGURE_LAYOUT_KEY, store);
        const matches = findEagleQuestionsByPubOrId(entry.pubId);
        if (matches.length) {
          matches.forEach(item => rebuildQuestionCardContent(item));
          refreshSingleOrAllEagleQuestion(matches[0]);
        } else {
          refreshEagleFigureLayouts();
        }
        if (typeof showToast === 'function') showToast('已撤销上一次配图排布切换', 'info');
        return true;
      }
      if (entry.beforeLocalKey) {
        const store = readJsonStore(EAGLE_FIGURE_LAYOUT_KEY);
        if (!entry.beforeLocalLayout || entry.beforeLocalLayout === 'auto') delete store[entry.beforeLocalKey];
        else store[entry.beforeLocalKey] = entry.beforeLocalLayout;
        writeJsonStore(EAGLE_FIGURE_LAYOUT_KEY, store);
      }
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
      const store = readJsonStore(EAGLE_FIGURE_LAYOUT_KEY);
      const prevLocalLayout = store[key] || '';
      const serverLayout = EAGLE_FIGURE_SERVER_LAYOUT_MAP[layout];
      const idx = Number(figIndex);
      if (pubId && Number.isInteger(idx) && idx >= 0 && serverLayout) {
        // 切回可持久化的服务端排布时，清除陈旧的本机专属排布（如衬底/嵌入），避免 localStorage 反盖服务端。
        if (Object.prototype.hasOwnProperty.call(store, key)) {
          delete store[key];
          writeJsonStore(EAGLE_FIGURE_LAYOUT_KEY, store);
        }
        void commitEagleFigureDisplayChange(
          pubId,
          idx,
          { layout: serverLayout },
          { beforeLocalKey: key, beforeLocalLayout: prevLocalLayout }
        );
        return;
      }
      // 本机专属排布（嵌入 / 衬底）同步压入撤销栈，支持 Ctrl+Z 一键恢复
      eagleFigureDisplayUndoStack.push({
        kind: 'local-layout',
        layoutKey: key,
        pubId: String(pubId || ''),
        figIndex: idx,
        beforeLocalLayout: prevLocalLayout,
        at: Date.now(),
      });
      while (eagleFigureDisplayUndoStack.length > EAGLE_FIGURE_DISPLAY_UNDO_LIMIT) {
        eagleFigureDisplayUndoStack.shift();
      }
      setFigureLayoutFor(key, layout);
      if (typeof showToast === 'function') {
        const tip = layout === 'behind' ? '已设为衬底，点右上角胶囊或 Ctrl+Z 可随时切回' : '配图排布已切换（Ctrl+Z 撤销）';
        showToast(tip, 'info');
      }
    }
    window.previewEagleFigureWidth = previewEagleFigureWidth;
    window.commitEagleFigureDisplayChange = commitEagleFigureDisplayChange;
    window.setFigureLayoutForWithSync = setFigureLayoutForWithSync;
    window.clearLocalFigureLayoutOverridesForQuestion = clearLocalFigureLayoutOverridesForQuestion;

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
      const q = pubId ? (findEagleQuestionsByPubOrId(pubId)[0] || null) : null;
      const fig = (q && Array.isArray(q.rawFigures) && figIndex >= 0) ? q.rawFigures[figIndex] : null;
      const figSlot = String(host?.dataset?.figSlot || (fig && fig.slot) || 'stem').trim().toUpperCase();
      const isOptionFigure = figSlot !== '' && figSlot !== 'STEM';
      const curW = (fig && fig.width_mm != null && Number.isFinite(Number(fig.width_mm)))
        ? Math.round(Number(fig.width_mm) * 10) / 10 : null;
      // 自动宽度时按当前图片真实渲染像素换算 mm 作为滑杆初始值，避免硬编码 80mm 导致微调反向跳变
      let measuredAutoMm = null;
      if (curW == null && host && typeof host.querySelector === 'function') {
        const imgEl = host.querySelector('img');
        const rect = imgEl && typeof imgEl.getBoundingClientRect === 'function' ? imgEl.getBoundingClientRect() : null;
        if (rect && rect.width > 0) {
          const zoomScale = typeof getEagleViewportZoomScale === 'function' ? getEagleViewportZoomScale(imgEl) : 1;
          const rawMm = (rect.width / (zoomScale || 1)) / (96 / 25.4);
          if (Number.isFinite(rawMm) && rawMm > 0) {
            measuredAutoMm = Math.max(15, Math.min(EAGLE_FIGURE_COLUMN_MM, Math.round(rawMm)));
          }
        }
      }
      const sliderVal = curW != null ? Math.round(curW) : (measuredAutoMm != null ? measuredAutoMm : 80);
      const safePub = escapeInlineJsArg(pubId);
      const safeKey = escapeInlineJsArg(layoutKey);
      const safeDoc = escapeInlineJsArg(layoutDocId);
      const safeNum = escapeInlineJsArg(layoutNumber);

      const current = fig ? figureLayoutOf(fig, layoutDocId, layoutNumber) : readFigureLayoutDefault();
      const currentMulti = figureMultiOf(layoutDocId, layoutNumber);
      const wrapOverflowNow = !isOptionFigure && (current === 'float' || current === 'float-left') && curW != null && curW > EAGLE_FIGURE_WRAP_MAX_MM + 0.15;

      const items = FIGURE_LAYOUTS.map(item => `
        <div data-ctx-item="1" onclick="setFigureLayoutForWithSync('${safeKey}', '${item.key}', '${safePub}', ${figIndex}); hideEagleContextMenu();"
             class="flex items-center gap-2 px-2.5 py-1.5 rounded ${item.key === current ? 'bg-emerald-50/70 text-emerald-800 font-medium' : 'text-slate-700'} hover:bg-emerald-50 hover:text-emerald-800 cursor-pointer transition-colors"
             title="${escapeHtml(item.hint)}">
          <span class="text-sm shrink-0">${item.key === current ? '●' : '○'}</span><span class="truncate">${item.label}</span>
        </div>`).join('');
      const multiItems = FIGURE_MULTIS.map(item => `
        <div data-ctx-item="1" onclick="setFigureMultiFor('${safeDoc}', '${safeNum}', '${item.key}'); hideEagleContextMenu();"
             class="flex items-center gap-2 px-2.5 py-1.5 rounded ${item.key === currentMulti ? 'bg-emerald-50/70 text-emerald-800 font-medium' : 'text-slate-700'} hover:bg-emerald-50 hover:text-emerald-800 cursor-pointer transition-colors"
             title="${escapeHtml(item.hint)}">
          <span class="text-sm shrink-0">${item.key === currentMulti ? '●' : '○'}</span><span class="text-xs shrink-0">${item.key === 'grid' ? '▦' : '▤'}</span><span class="truncate">多图${item.label}</span>
        </div>`).join('');
      const widthPanel = (pubId && figIndex >= 0) ? `
        <div class="px-3 py-2 border-b border-slate-100 bg-white space-y-1.5" onclick="event.stopPropagation()">
          <div class="flex items-center justify-between text-[11px]">
            <span class="font-semibold text-slate-700">${isOptionFigure ? `选项 ${escapeHtml(figSlot)} 图宽` : '图片宽度'}</span>
            <span id="eagleFigWidthReadout" class="font-mono text-[11px] text-emerald-700 font-semibold">${escapeHtml(formatEagleFigureWidthReadout(curW, { autoMm: measuredAutoMm, wrapOverflow: wrapOverflowNow }))}</span>
          </div>
          <input type="range" min="15" max="178" step="1" value="${sliderVal}" aria-label="配图宽度（毫米）"
                 class="w-full accent-emerald-600 cursor-pointer"
                 oninput="previewEagleFigureWidth('${safePub}', ${figIndex}, Number(this.value))"
                 onchange="commitEagleFigureDisplayChange('${safePub}', ${figIndex}, { width_mm: Number(this.value) })" />
          <div id="eagleFigWrapLimitHint" class="text-[10px] text-amber-700 bg-amber-50/90 border border-amber-200/80 rounded px-2 py-1 leading-snug ${wrapOverflowNow ? '' : 'hidden'}">宽度超过 103mm 时会自动独占一行，调窄后恢复环绕</div>
          <div class="flex items-center gap-1 pt-0.5">
            <button type="button" onclick="commitEagleFigureDisplayChange('${safePub}', ${figIndex}, { width_mm: 53 }); hideEagleContextMenu();" class="flex-1 px-1.5 py-1 rounded border border-slate-200 hover:border-emerald-400 hover:bg-emerald-50 text-[10px] text-slate-700 font-medium cursor-pointer">小 30%</button>
            <button type="button" onclick="commitEagleFigureDisplayChange('${safePub}', ${figIndex}, { width_mm: 89 }); hideEagleContextMenu();" class="flex-1 px-1.5 py-1 rounded border border-slate-200 hover:border-emerald-400 hover:bg-emerald-50 text-[10px] text-slate-700 font-medium cursor-pointer">中 50%</button>
            <button type="button" onclick="commitEagleFigureDisplayChange('${safePub}', ${figIndex}, { width_mm: 178 }); hideEagleContextMenu();" class="flex-1 px-1.5 py-1 rounded border border-slate-200 hover:border-emerald-400 hover:bg-emerald-50 text-[10px] text-slate-700 font-medium cursor-pointer">大 100%</button>
            <button type="button" onclick="commitEagleFigureDisplayChange('${safePub}', ${figIndex}, { width_mm: null }); hideEagleContextMenu();" class="px-1.5 py-1 rounded border border-slate-200 hover:bg-slate-100 text-[10px] text-slate-500 cursor-pointer" title="恢复自动宽度">默认</button>
          </div>
        </div>` : '';
      menuEl.classList.add('eagle-fig-layout-menu');
      menuEl.innerHTML = isOptionFigure
        ? `<div class="px-3 py-1.5 text-[11px] font-bold text-slate-700 border-b border-slate-100 bg-slate-50/80 rounded-t-lg">选项配图尺寸</div>${widthPanel}`
        : `
        <div class="px-3 py-1.5 text-[11px] font-bold text-slate-700 border-b border-slate-100 bg-slate-50/80 rounded-t-lg">图片排布与尺寸</div>
        ${widthPanel}
        <div class="p-1 space-y-0.5">${items}</div>
        <div class="px-3 pt-2 pb-1 text-[10px] font-bold text-slate-400 border-t border-slate-100">多张图怎么排</div>
        <div class="p-1 space-y-0.5">${multiItems}</div>`;
      positionEagleContextMenu(menuEl, e, 256, isOptionFigure ? 150 : (widthPanel ? 420 : 320));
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
    /* eslint-disable-next-line prefer-const -- reassigned in workbench-batch.js */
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
          const undoToken = typeof beginFolderUndo === 'function' ? beginFolderUndo('重命名智能文件夹「' + item.name + '」') : null;
          item.name = next;
          writeCustomSmartFolders(list);
          if (typeof commitFolderUndo === 'function') commitFolderUndo(undoToken, true);
          renderFolderTree();
          if (typeof renderInlineActiveChips === 'function') renderInlineActiveChips();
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
    // 本机「还没传到后台」的文件夹改动：防抖等待中、POST 在路上、排队续传或上次失败未落盘。
    // 这段时间里后台的文件夹状态一定比本机旧，绝不能拿它覆盖本机（新建或放题会凭空消失）。
    let _foldersSyncInFlight = false;
    let _foldersSyncQueued = false;
    let _foldersSyncDirty = false;
    let _foldersLocalEditSeq = 0;

    function foldersHaveUnsyncedLocalEdits() {
      return _foldersSyncTimer !== null || _foldersSyncInFlight || _foldersSyncQueued || _foldersSyncDirty;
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
      _foldersSyncDirty = true;
      if (_foldersSyncInFlight) {
        _foldersSyncQueued = true;
        return;
      }
      clearTimeout(_foldersSyncTimer);
      _foldersSyncTimer = setTimeout(() => {
        _foldersSyncTimer = null;
        void syncFoldersToServer();
      }, 180);
    }

    async function syncFoldersToServer(retryDepth = 0) {
      if (_suppressFoldersSync || typeof fetch !== 'function') return;
      if (_foldersSyncInFlight && retryDepth === 0) {
        _foldersSyncQueued = true;
        return;
      }
      const seqAtSend = _foldersLocalEditSeq;
      _foldersSyncInFlight = true;
      let shouldFollowUp = false;
      try {
        const localUserFolders = typeof readUserFolders === 'function' ? readUserFolders() : [];
        const localDocOverrides = typeof readDocFolderOverrides === 'function' ? readDocFolderOverrides() : {};
        const localDocPlacements = typeof readDocPlacements === 'function' ? readDocPlacements() : {};
        const localCustomTreeDocs = typeof readCustomTreeDocs === 'function' ? readCustomTreeDocs() : [];
        const localSmartFolders = typeof readCustomSmartFolders === 'function' ? readCustomSmartFolders() : [];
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
            user_folders: localUserFolders,
            doc_overrides: localDocOverrides,
            doc_placements: localDocPlacements,
            custom_tree_docs: localCustomTreeDocs,
            smart_folders: localSmartFolders,
            sort_modes: readFolderSortModes(),
            paper_sort_mode: currentPaperSort
          })
        });
        if (!res.ok) return;
        const data = await res.json().catch(() => null);
        if (!data) return;
        if (data.stale) {
          const nextRev = Number(data.revision) || libraryFoldersRevision;
          // 服务端 revision 领先（例如外部 CLI/MCP 或其它窗口刚改过）：
          // 优先合并本机刚做的文件夹/放题改动并以新 revision 重试一次，避免用户刚放入的题目静默回滚。
          if (retryDepth < 1 && _foldersSyncDirty) {
            const mergedFolders = Array.isArray(data.user_folders)
              ? data.user_folders.map(f => ({ ...f, questionIds: Array.isArray(f.questionIds) ? f.questionIds.slice() : [] }))
              : [];
            const byId = new Map(mergedFolders.map(f => [String(f.id), f]));
            localUserFolders.forEach(lf => {
              const id = String(lf.id || '');
              if (!id) return;
              const existing = byId.get(id);
              if (!existing) {
                const copy = { ...lf, questionIds: Array.isArray(lf.questionIds) ? lf.questionIds.slice() : [] };
                mergedFolders.push(copy);
                byId.set(id, copy);
              } else {
                const qSet = new Set((existing.questionIds || []).map(String));
                (lf.questionIds || []).forEach(qid => qSet.add(String(qid)));
                existing.questionIds = Array.from(qSet);
                if (lf.name) existing.name = lf.name;
              }
            });
            const mergedOverrides = (data.doc_overrides && typeof data.doc_overrides === 'object')
              ? JSON.parse(JSON.stringify(data.doc_overrides))
              : {};
            Object.keys(localDocOverrides || {}).forEach(docId => {
              const le = localDocOverrides[docId];
              if (!le || typeof le !== 'object') return;
              const se = mergedOverrides[docId] || { added: [], removed: [] };
              const addedSet = new Set([...(se.added || []).map(String), ...(le.added || []).map(String)]);
              const removedSet = new Set((se.removed || []).map(String));
              (le.added || []).forEach(qid => removedSet.delete(String(qid)));
              (le.removed || []).forEach(qid => {
                if (!addedSet.has(String(qid))) removedSet.add(String(qid));
              });
              const nextEntry = { added: Array.from(addedSet), removed: Array.from(removedSet) };
              const nextSections = Object.assign({}, se.sections || {}, le.sections || {});
              if (Object.keys(nextSections).length) nextEntry.sections = nextSections;
              mergedOverrides[docId] = nextEntry;
            });
            _suppressFoldersSync = true;
            try {
              localStorage.setItem(USER_FOLDERS_STORAGE_KEY, JSON.stringify(mergedFolders));
              localStorage.setItem(EAGLE_DOC_FOLDER_OVERRIDES_KEY, JSON.stringify(mergedOverrides));
              if (typeof readUserFolders === 'function') readUserFolders._cache = null;
              if (typeof readDocFolderOverrides === 'function') readDocFolderOverrides._cache = null;
              libraryFoldersRevision = nextRev;
            } catch (_) {
            } finally {
              _suppressFoldersSync = false;
            }
            _foldersSyncInFlight = false;
            await syncFoldersToServer(retryDepth + 1);
            return;
          }
          applyServerFoldersState(data);
          _foldersSyncDirty = false;
          renderFolderTree();
          sortAndRenderPapers(currentPaperSort);
          renderRightInspector();
          applyFilters();
          if (typeof showToast === 'function') {
            showToast('检测到文件夹在别处有更新，已同步最新目录；如刚修改未生效请重试一次', 'warning');
          }
        } else if (typeof data.revision === 'number') {
          libraryFoldersRevision = data.revision;
          if (_foldersLocalEditSeq === seqAtSend) {
            _foldersSyncDirty = false;
          } else {
            shouldFollowUp = true;
          }
        }
      } catch (e) {
      } finally {
        _foldersSyncInFlight = false;
        if (_foldersSyncQueued || shouldFollowUp) {
          _foldersSyncQueued = false;
          clearTimeout(_foldersSyncTimer);
          _foldersSyncTimer = setTimeout(() => {
            _foldersSyncTimer = null;
            void syncFoldersToServer();
          }, 120);
        }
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
      const intentLayout = (options.intentLayout === 'float' || options.intentLayout === 'float-left')
        ? options.intentLayout
        : ((options.layout === 'float' || options.layout === 'float-left') ? options.layout : '');
      const extraMetaAttrs = (options.topFloat ? ' data-top-float="1"' : '')
        + (intentLayout ? ` data-fig-intent="${escapeHtml(intentLayout)}"` : '');
      const dataAttrs = ((pubId && figIndex >= 0)
        ? ` data-pub-id="${escapeHtml(pubId)}" data-fig-index="${figIndex}" data-width-mm="${customW !== null ? customW : ''}"`
        : '') + layoutDataAttrs + extraMetaAttrs;
      const chipLabel = options.layout === 'behind'
        ? (customW !== null ? `⤢ ${customW}mm · 衬底` : '⤢ 衬底 · 调整')
        : (customW !== null ? `⤢ ${customW}mm` : '⤢ 调大小');
      const resizeChipHtml = (key && pubId && figIndex >= 0)
        ? `<button type="button" class="eagle-fig-resize-chip" data-fig-resize-chip="1" title="调整图片宽度与环绕（也可右键或双击图片）" aria-haspopup="menu" aria-label="调整配图宽度与环绕，当前${customW !== null ? ` ${customW}mm` : '自动'}">${chipLabel}</button>`
        : '';
      /* 调整按钮只跟着图片本体走：贴住图片右下角，且只有鼠标移到图片上才浮现，
         不再相对整行全宽容器定位，避免鼠标停在右侧空白处时卡片边上突然冒出按钮。 */
      const mediaWrap = (imgTag) => `<span class="eagle-q-fig-media">${resizeChipHtml}${imgTag}</span>`;
      // NOTE: 衬底图受限于题干水印高度，不写 max-height:none，改用 max-width + max-height:180px 等比约束，避免底部被裁切
      const imgStyleAttr = customW !== null
        ? (options.layout === 'behind'
          ? ` style="max-width:min(100%, ${customW}mm);width:auto;max-height:180px;height:auto;"`
          : ` style="width:${customW}mm;max-width:100%;max-height:none;height:auto;"`)
        : '';
      const alignStyleAttr = (!options.layout || options.layout === 'block' || options.layout === 'auto') && f && (f.align === 'left' || f.align === 'center' || f.align === 'right')
        ? ` style="text-align:${f.align};"` : '';
      if (options.layout === 'inline') {
        return `<span class="eagle-q-figure eagle-q-figure-inline eagle-q-figure-layoutable"${dataAttrs}>${mediaWrap(`<img src="${escapeHtml(imgUrl)}" alt="${alt}" ${imgAttrs}${imgStyleAttr} />`)}</span>`;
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
      const optionsHtml = renderAdaptiveOptionsHtml(rawOptions, optionFiguresMap, qNum, qidKey, rawFigures);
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
      const optionsHtml = renderAdaptiveOptionsHtml(rawOptions, optionFiguresMap, qNum, qidKey, rawFigures);
      if (optionsHtml) formattedStem += optionsHtml;
      return formattedStem;
    }

    function rebuildQuestionCardContent(q) {
      if (!q) return;
      q.content = buildQuestionCardContentHtml(q);
      if (typeof eagleVirtualList !== 'undefined' && eagleVirtualList && typeof eagleVirtualList.invalidateQuestion === 'function') {
        eagleVirtualList.invalidateQuestion(q.id);
      }
    }

    function rebuildAllQuestionContents() {
      const seen = new Set();
      for (let i = 0; i < questionsData.length; i++) {
        seen.add(questionsData[i]);
        rebuildQuestionCardContent(questionsData[i]);
      }
      if (Array.isArray(serverSearchItems)) {
        for (let i = 0; i < serverSearchItems.length; i++) {
          if (!seen.has(serverSearchItems[i])) rebuildQuestionCardContent(serverSearchItems[i]);
        }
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
      if (spec.folderType === 'custom') {
        Object.assign(spec, {
          keyword: fs.keyword || '',
          chapter: fs.chapter || '',
          questionTypes: Array.isArray(fs.questionTypes) ? fs.questionTypes.slice() : [],
          difficultyStars: Array.isArray(fs.difficultyStars) ? fs.difficultyStars.slice() : [],
          difficultyMinStar: fs.difficultyMinStar || null,
          hasAnswer: Boolean(fs.hasAnswer),
          missingAnswer: !fs.hasAnswer && Boolean(fs.missingAnswer),
          hasAnalysis: Boolean(fs.hasAnalysis),
          missingAnalysis: !fs.hasAnalysis && Boolean(fs.missingAnalysis),
          hasOneNote: Boolean(fs.hasOneNote),
          bodyMode: fs.bodyMode || '',
          selectedTagIds: Array.isArray(fs.selectedTagIds) ? fs.selectedTagIds.slice() : [],
          excludedTagIds: Array.isArray(fs.excludedTagIds) ? fs.excludedTagIds.slice() : [],
          tagLogic: fs.tagLogic || 'and',
          tagAgePreset: fs.tagAgePreset || '',
          datePreset: fs.datePreset || '',
          dateFrom: fs.dateFrom || '',
          dateTo: fs.dateTo || '',
          excludeUsedMode: fs.excludeUsedMode || '',
          sortBy: fs.sortBy || 'number',
        });
        return spec;
      }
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
        filterState.missingAnswer ||
        filterState.hasAnalysis ||
        filterState.missingAnalysis ||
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
        let have = 0;
        const loadedIds = new Set();
        for (let i = 0; i < questionsData.length; i++) {
          loadedIds.add(String(questionsData[i].id));
          if (String(questionsData[i].documentId) === pid) have += 1;
        }
        if (want > 0 && have < want) return true;
        // 跨卷放入该试卷/教材的题目（doc_overrides.added）若尚未载入前端，也需要按需补拉
        if (typeof readDocFolderOverridesCached === 'function' || typeof readDocFolderOverrides === 'function') {
          const overrides = typeof readDocFolderOverridesCached === 'function' ? readDocFolderOverridesCached() : readDocFolderOverrides();
          const ov = overrides && overrides[pid];
          if (ov && Array.isArray(ov.added) && ov.added.some(qid => qid && !loadedIds.has(String(qid)))) {
            return true;
          }
        }
        return false;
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
        node.type === 'custom' ||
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
      if (document.getElementById('smartFolderModal')?.classList.contains('hidden') === false) {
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
          if ((item.tagRevision || 0) > (prev.tagRevision || 0)) {
            prev.tags = Array.isArray(item.tags) ? item.tags : [];
            prev.tagRevision = item.tagRevision;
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
      else if (filterState.missingAnswer) p.set('answer', 'no');
      if (filterState.hasAnalysis) p.set('has_analysis', 'yes');
      else if (filterState.missingAnalysis) p.set('has_analysis', 'no');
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
        const canonicalById = new Map(questionsData.map(x => [String(x.id), x]));
        const canonicalConverted = converted.map(item => canonicalById.get(String(item.id)) || item);
        if (append) {
          const seen = new Set(serverSearchItems.map(x => String(x.id)));
          canonicalConverted.forEach(item => {
            if (!seen.has(String(item.id))) {
              seen.add(String(item.id));
              serverSearchItems.push(item);
            }
          });
        } else {
          serverSearchItems = canonicalConverted;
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
    function renderAdaptiveOptionsHtml(options, optionFiguresMap, qNum, qid = '', rawFigures = null) {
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
          const figIndex = (fig && Array.isArray(rawFigures)) ? rawFigures.indexOf(fig) : -1;
          const customW = (fig && fig.width_mm != null && Number.isFinite(Number(fig.width_mm)) && Number(fig.width_mm) >= 5 && Number(fig.width_mm) <= 178)
            ? Math.round(Number(fig.width_mm) * 10) / 10 : null;
          const optLayoutKey = (qid && figIndex >= 0) ? `opt|${qid}|${k}|${figIndex}` : '';
          const canResizeOpt = Boolean(qid && figIndex >= 0 && optLayoutKey);
          const optDataAttrs = canResizeOpt
            ? ` data-pub-id="${escapeHtml(String(qid))}" data-fig-index="${figIndex}" data-fig-slot="${escapeHtml(k)}" data-width-mm="${customW !== null ? customW : ''}" data-fig-layout-key="${escapeHtml(optLayoutKey)}"`
            : '';
          const optChipHtml = canResizeOpt
            ? `<button type="button" class="eagle-fig-resize-chip" data-fig-resize-chip="1" title="调整选项 ${escapeHtml(k)} 配图宽度（也可右键或双击图片）" aria-haspopup="menu" aria-label="调整选项 ${escapeHtml(k)} 配图宽度，当前${customW !== null ? ` ${customW}mm` : '自动'}">⤢ ${customW !== null ? `${customW}mm` : '调大小'}</button>`
            : '';
          const optImgStyle = customW !== null ? ` style="width:${customW}mm;max-width:100%;max-height:none;height:auto;"` : '';

          return `
            <div data-eagle-saved-field="${escapeHtml(k)}" class="eagle-image-option group/opt flex flex-col rounded-lg border border-slate-200/90 bg-white p-2.5 transition-all duration-150 hover:border-emerald-400 hover:shadow-xs">
              <div class="flex items-start gap-2 mb-1.5">
                <span class="inline-flex items-center justify-center w-5 h-5 rounded-full bg-slate-100 text-slate-800 font-bold text-xs shrink-0 group-hover/opt:bg-emerald-100 group-hover/opt:text-emerald-800 transition-colors">${escapeHtml(k)}</span>
                ${optText ? `<div class="text-xs text-slate-800 font-serif leading-relaxed flex-1">${escapeHtml(optText)}</div>` : ''}
              </div>
              ${imgUrl ? `
                <div class="eagle-q-figure${canResizeOpt ? ' eagle-q-figure-layoutable' : ''}"${optDataAttrs}>
                  <span class="eagle-q-fig-media">
                    ${optChipHtml}
                    <button type="button" class="eagle-option-image-frame" data-eagle-option-preview aria-label="放大查看选项 ${escapeHtml(k)} 配图">
                      <img 
                        src="${escapeHtml(imgUrl)}"
                        alt="选项 ${escapeHtml(k)} 配图"
                        loading="lazy"
                        decoding="async"
                        class="eagle-option-image"${optImgStyle}
                      />
                    </button>
                  </span>
                </div>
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
      if (canMoveUnified && (ufIds.length + docIds.length) >= 2) {
        menuHtml += treeMenuItem('merge', '合并文件夹', 'mergeSelectedFolderNodes(getSelectedFolderNodeIds()); hideEagleContextMenu();');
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
          treeMenuItem('merge', '合并到...', `openFolderPickerForMerge('${safeParentKey}')`),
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
        menuEl.classList.remove('eagle-ctx-pop-down', 'eagle-ctx-pop-up', 'eagle-fig-layout-menu');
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

    // ================= Eagle 风格：单题注释 + http:// 链接窗口 + 上次文件夹 / 标签剪贴板 =================
    const EAGLE_ANNOTATIONS_STORAGE_KEY = 'eagle_question_annotations_v1';
    const EAGLE_ANNOTATIONS_MIGRATED_KEY = 'eagle_question_annotations_migrated_v3';
    const PUBLICATION_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    /* eslint-disable-next-line prefer-const -- reassigned in workbench-filters.js */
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
          treeMenuItem('merge', '合并到...', "openFolderPickerForMerge('userfolder:" + safeUfId + "')"),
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
          treeMenuItem('check', '用当前筛选更新规则', "overwriteCustomSmartFolder('" + safeCsfId + "')"),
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
        html += treeMenuItem('filter', '编辑规则…', "hideEagleContextMenu(); openSmartFolderModal({ mode: 'edit', customId: '" + safeCsfId + "' });");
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
          // 审题弹窗、查重中心或相似题弹窗上方若叠开了图片灯箱、原卷核验或右键菜单，Esc 按层级先关最顶层。
          const qlVisible = document.getElementById('quickLookModal')?.classList.contains('hidden') === false;
          const dedupVisible = document.getElementById('dedupCenterModal')?.classList.contains('hidden') === false;
          const similarVisible = document.getElementById('similarQuestionsModal')?.classList.contains('hidden') === false;
          if (qlVisible || dedupVisible || similarVisible) {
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
          if (typeof closeSmartFolderModal === 'function') closeSmartFolderModal();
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
    window.openDedupOriginalPaper = openDedupOriginalPaper;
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
    if (typeof openSmartFolderModal === 'function') window.openSmartFolderModal = openSmartFolderModal;
    if (typeof closeSmartFolderModal === 'function') window.closeSmartFolderModal = closeSmartFolderModal;
    if (typeof submitSmartFolderModal === 'function') window.submitSmartFolderModal = submitSmartFolderModal;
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
  
