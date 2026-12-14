"use strict";

const assert = require("node:assert/strict");
const { describe, it } = require("node:test");
const vm = require("node:vm");
const { eagleSource, functionSource } = require("./test_eagle_source");

const eagleHtml = eagleSource();
const scriptCode = eagleHtml;

function makeTimersEnv() {
  let nextId = 1;
  const activeTimers = new Map();
  return {
    setTimeout(fn, delay) {
      const id = nextId++;
      activeTimers.set(id, { id, fn, delay: Number(delay) || 0 });
      return id;
    },
    clearTimeout(id) {
      activeTimers.delete(id);
    },
    get activeCount() {
      return activeTimers.size;
    },
    pending() {
      return Array.from(activeTimers.values());
    },
    flushNext() {
      const first = activeTimers.values().next().value;
      if (!first) return false;
      activeTimers.delete(first.id);
      first.fn();
      return true;
    },
    flushAll() {
      let ran = 0;
      while (activeTimers.size) {
        const first = activeTimers.values().next().value;
        activeTimers.delete(first.id);
        first.fn();
        ran += 1;
      }
      return ran;
    },
  };
}

describe("Eagle 悬浮提示减噪 + 最近浏览防误触与移出", () => {
  it("1. 明显控件（筛选芯片、常见文字按钮、QuickLook 操作与 × 符）不自带多余 title，截断标签按需显示", () => {
    const activeChipsFn = functionSource(scriptCode, "renderInlineActiveChips");
    assert.ok(activeChipsFn, "应存在 renderInlineActiveChips");
    const recentPillSlice = activeChipsFn.match(/id="pillBtnRecentWindow"[\s\S]*?<div id="dropdownRecentWindow"/);
    assert.ok(recentPillSlice, "应能定位最近浏览芯片片段");
    assert.doesNotMatch(recentPillSlice[0], /\btitle="/, "最近浏览芯片及其 × 不应再挂冗余 title");
    assert.match(recentPillSlice[0], /aria-label="移除最近浏览范围"/);

    const filterChipFn = functionSource(scriptCode, "renderFilterChip");
    assert.doesNotMatch(filterChipFn, /\btitle="/, "通用筛选芯片 × 不应挂 title");
    assert.match(filterChipFn, /aria-label="移除此条件"/);

    const groupHeadFn = functionSource(scriptCode, "renderFilterGroupHead");
    assert.doesNotMatch(groupHeadFn, /\btitle="/, "维度清空 × 不应挂 title");
    assert.match(groupHeadFn, /aria-label="清空该维度"/);

    assert.match(activeChipsFn, /class="truncate min-w-0" data-tip-title="\$\{escapeHtml\(paperFull\)\}" data-tip-when-truncated="1"/);
    assert.match(activeChipsFn, /class="truncate min-w-0" data-tip-title="\$\{escapeHtml\(folderFull\)\}" data-tip-when-truncated="1"/);
    assert.match(activeChipsFn, /class="truncate min-w-0" data-tip-title="\$\{escapeHtml\(keywordFull\)\}" data-tip-when-truncated="1"/);

    const cardFn = functionSource(scriptCode, "renderSingleQuestionCardHtml");
    const buttonTags = cardFn.split("<button").slice(1).map((chunk) => "<button" + chunk.split("</button>")[0]);
    const analysisBtnTag = buttonTags.find((tag) => tag.includes('id="btn_analysis_${q.id}"'));
    assert.ok(analysisBtnTag, "应找到查看解析按钮");
    assert.doesNotMatch(analysisBtnTag, /\btitle="/, "查看解析按钮不挂冗余 title");
    const basketBtnTag = buttonTags.find((tag) => tag.includes('id="btn_basket_${q.id}"'));
    assert.ok(basketBtnTag, "应找到试题篮按钮");
    assert.doesNotMatch(basketBtnTag, /\btitle="/, "试题篮按钮不挂冗余 title");
    const oneNoteBtnTag = buttonTags.find((tag) => tag.includes("openOneNotePage('${q.id}')"));
    assert.equal(oneNoteBtnTag, undefined, "中间题卡不应再堆放 OneNote 有笔记徽标，保持题面清爽");
    const compactFn = functionSource(scriptCode, "renderCompactQuestionRowHtml");
    assert.doesNotMatch(compactFn, /openOneNotePage\(/, "紧凑列表行也不应再堆放 OneNote 有笔记徽标");
    const starBtnTag = buttonTags.find((tag) => tag.includes('id="star_btn_${q.id}"'));
    assert.ok(starBtnTag, "应找到收藏心形按钮");
    assert.doesNotMatch(starBtnTag, /\btitle="/, "收藏心形按钮不挂多余 title");

    for (const qlId of ["qlFavoriteBtn", "qlPaperBtn", "qlRecropBtn", "qlCopyImageBtn"]) {
      const m = eagleHtml.match(new RegExp(`<button[^>]*id="${qlId}"[^>]*>`));
      assert.ok(m, `应找到 #${qlId}`);
      assert.doesNotMatch(m[0], /\btitle="/, `QuickLook 自明文字按钮 #${qlId} 不应再挂 title`);
    }

    assert.doesNotMatch(
      eagleHtml.match(/<button[^>]*id="btnToggleQuestionMetaCard"[^>]*>/)?.[0] || "",
      /\btitle="/,
      "基本信息折叠按钮已写明文字，无需 title"
    );
  });

  it("2. shouldSkipRedundantNativeTip 拦截通用符号/前缀冗余/data-no-tip，且委托悬停带防闪烁延迟", () => {
    const timers = makeTimersEnv();
    const listeners = {};
    const tipCalls = [];
    let tipVisible = false;

    function makeNode({
      text = "",
      attrs = {},
      truncated = false,
      focusVisible = false,
      parent = null,
    } = {}) {
      const map = new Map(Object.entries(attrs));
      const node = {
        nodeType: 1,
        textContent: text,
        isConnected: true,
        _truncated: truncated,
        _focusVisible: focusVisible,
        parent,
        getAttribute: (k) => (map.has(k) ? String(map.get(k)) : null),
        setAttribute: (k, v) => map.set(k, String(v)),
        removeAttribute: (k) => map.delete(k),
        hasAttribute: (k) => map.has(k),
        matches: (sel) => (sel === ":focus-visible" ? node._focusVisible : false),
        contains: (other) => {
          let cur = other;
          while (cur) {
            if (cur === node) return true;
            cur = cur.parent || null;
          }
          return false;
        },
        closest: (sel) => {
          const wantNoTip = sel.includes("data-no-tip");
          let cur = node;
          while (cur) {
            if (wantNoTip && cur.getAttribute("data-no-tip") === "1") return cur;
            if (!wantNoTip && (cur.hasAttribute("title") || cur.hasAttribute("data-tip-native") || cur.hasAttribute("data-tip-title"))) {
              return cur;
            }
            cur = cur.parent || null;
          }
          return null;
        },
        querySelectorAll: () => [],
      };
      return node;
    }

    const ctx = vm.createContext({
      setTimeout: timers.setTimeout,
      clearTimeout: timers.clearTimeout,
      document: {
        documentElement: { dataset: {} },
        addEventListener(type, fn) {
          listeners[type] = fn;
        },
        getElementById(id) {
          if (id === "eagleHoverTip") {
            return {
              classList: {
                remove(cls) {
                  if (cls === "is-open") tipVisible = false;
                },
              },
            };
          }
          return null;
        },
      },
      window: {
        addEventListener() {},
      },
      isEagleTipHostTruncated: (el) => Boolean(el && el._truncated),
      findEagleTipHost: (node) => node.closest("[title], [data-tip-native], [data-tip-title]"),
      restoreNativeTitleFromTip: (el) => {
        if (!el) return;
        const n = el.getAttribute("data-tip-native");
        if (n != null) {
          el.setAttribute("title", n);
          el.removeAttribute("data-tip-native");
        }
      },
      showEagleHoverTip: (el) => {
        tipCalls.push(el);
        tipVisible = true;
        return true;
      },
    });

    vm.runInContext(
      [
        functionSource(scriptCode, "shouldSkipRedundantNativeTip"),
        functionSource(scriptCode, "hideEagleHoverTip"),
        "const EAGLE_HOVER_TIP_DELAY_MS = 380;",
        "let eagleHoverTipAnchor = null;",
        "let eagleHoverTipTimer = 0;",
        functionSource(scriptCode, "clearEagleHoverTipTimer"),
        functionSource(scriptCode, "stashNativeTitleForTip"),
        functionSource(scriptCode, "isKeyboardFocusVisible"),
        functionSource(scriptCode, "installEagleHoverTipDelegation"),
        "installEagleHoverTipDelegation();",
      ].join("\n"),
      ctx
    );

    const dismissBtn = makeNode({ text: "×", attrs: { title: "移除" } });
    assert.equal(ctx.shouldSkipRedundantNativeTip(dismissBtn, "移除"), true, "× 符号按钮应跳过");

    const prefixBtn = makeNode({ text: "最近浏览", attrs: { title: "最近浏览 · 近 30 天" } });
    assert.equal(ctx.shouldSkipRedundantNativeTip(prefixBtn, "最近浏览 · 近 30 天"), true, "未截断前缀冗余文案应跳过");

    const optOutBtn = makeNode({ text: "帮助", attrs: { title: "查看帮助", "data-no-tip": "1" } });
    assert.equal(ctx.shouldSkipRedundantNativeTip(optOutBtn, "查看帮助"), true, "data-no-tip=1 必须跳过");

    const truncatedNode = makeNode({
      text: "超长文件夹名…",
      attrs: { "data-tip-when-truncated": "1" },
      truncated: true,
    });
    assert.equal(ctx.shouldSkipRedundantNativeTip(truncatedNode, "超长文件夹完整名称"), false, "真截断时必须显示");

    // 悬停延迟与点击/非键盘 focusin 抑制
    const iconBtn = makeNode({ text: "", attrs: { title: "筛选 (Ctrl+F)" } });
    listeners.mouseover({ target: iconBtn });
    assert.equal(tipCalls.length, 0, "0ms 掠过时绝不能立即弹出气泡");
    assert.equal(timers.activeCount, 1);
    assert.equal(timers.pending()[0].delay, 380);
    assert.equal(iconBtn.getAttribute("title"), null, "悬停期间需先摘除原生 title 防浏览器黄条抢弹");
    assert.equal(iconBtn.getAttribute("data-tip-native"), "筛选 (Ctrl+F)");

    // 点击按钮瞬间取消排队中的气泡并还原 title
    listeners.mousedown({});
    assert.equal(timers.activeCount, 0);
    assert.equal(tipCalls.length, 0);
    assert.equal(iconBtn.getAttribute("title"), "筛选 (Ctrl+F)");

    // 鼠标停住 380ms 后真正弹出
    listeners.mouseover({ target: iconBtn });
    assert.equal(timers.flushNext(), true);
    assert.equal(tipCalls.length, 1);
    assert.equal(tipVisible, true);

    // 鼠标点击聚焦 (:focus-visible = false) 不触发；键盘聚焦 (:focus-visible = true) 触发
    tipCalls.length = 0;
    const mouseClicked = makeNode({ text: "", attrs: { title: "筛选 (Ctrl+F)" }, focusVisible: false });
    listeners.focusin({ target: mouseClicked });
    assert.equal(tipCalls.length, 0, "非键盘 focus-visible 不得在点击后弹出气泡");

    const keyboardFocused = makeNode({ text: "", attrs: { title: "筛选 (Ctrl+F)" }, focusVisible: true });
    listeners.focusin({ target: keyboardFocused });
    assert.equal(tipCalls.length, 1, "键盘 Tab 聚焦时保留无障碍气泡提示");
  });

  it("3. 最近浏览不再因单点卡即记录，仅停留 >=3s 或主动深入操作计入，并支持单题移出", () => {
    const timers = makeTimersEnv();
    const storage = new Map();
    const fetchCalls = [];
    let hidden = false;
    const docListeners = {};
    const qs = [
      { id: "11111111-1111-4111-8111-111111111111", questionNumber: 1, lastViewedAt: "", lastViewedMs: 0, viewCount: 0 },
      { id: "22222222-2222-4222-8222-222222222222", questionNumber: 2, lastViewedAt: "", lastViewedMs: 0, viewCount: 0 },
      { id: "33333333-3333-4333-8333-333333333333", questionNumber: 3, lastViewedAt: "", lastViewedMs: 0, viewCount: 0 },
      { id: "44444444-4444-4444-8444-444444444444", questionNumber: 4, lastViewedAt: "", lastViewedMs: 0, viewCount: 0 },
      { id: "55555555-5555-4555-8555-555555555555", questionNumber: 5, lastViewedAt: "", lastViewedMs: 0, viewCount: 0 },
      { id: "66666666-6666-4666-8666-666666666666", questionNumber: 6, lastViewedAt: "", lastViewedMs: 0, viewCount: 0 },
      { id: "77777777-7777-4777-8777-777777777777", questionNumber: 7, lastViewedAt: "", lastViewedMs: 0, viewCount: 0 },
      { id: "88888888-8888-4888-8888-888888888888", questionNumber: 8, lastViewedAt: "", lastViewedMs: 0, viewCount: 0 },
      { id: "99999999-9999-4999-8999-999999999999", questionNumber: 9, documentId: "doc-1", source: "测试卷", sourcePageIdx: 0, lastViewedAt: "", lastViewedMs: 0, viewCount: 0 },
      { id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", questionNumber: 10, lastViewedAt: "", lastViewedMs: 0, viewCount: 0 },
      { id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", questionNumber: 11, onenote: { url: "onenote:x" }, lastViewedAt: "", lastViewedMs: 0, viewCount: 0 },
    ];
    const qMap = new Map(qs.map((q) => [q.id, q]));

    function makeAnalysisDom() {
      const boxes = new Map();
      for (const q of qs) {
        const cls = new Set(["hidden"]);
        boxes.set(q.id, {
          dataset: {},
          classList: {
            contains: (c) => cls.has(c),
            remove: (c) => cls.delete(c),
            add: (c) => cls.add(c),
          },
        });
      }
      return boxes;
    }
    const analysisBoxes = makeAnalysisDom();
    const qlModalCls = new Set(["hidden"]);
    const qlModalEl = {
      classList: {
        contains: (c) => qlModalCls.has(c),
        remove: (c) => qlModalCls.delete(c),
        add: (c) => qlModalCls.add(c),
      },
    };
    const elements = {
      quickLookModal: qlModalEl,
      qlReadingPane: { scrollTop: 0 },
      opPaperImg: { src: "", style: {} },
      originalPaperModal: { classList: { remove() {}, add() {} } },
      opPaperNameBadge: { innerText: "" },
      opQuestionBadge: { classList: { remove() {}, add() {} }, innerText: "" },
      opRawImgLink: { href: "" },
    };

    let applyFilterCount = 0;
    const editorCalls = [];
    const ctx = vm.createContext({
      setTimeout: timers.setTimeout,
      clearTimeout: timers.clearTimeout,
      API_BASE: "",
      EAGLE_RECENT_KEY: "eagle_recent_questions_v1",
      EAGLE_RECENT_MAX: 2000,
      EAGLE_RECENT_RETENTION_DAYS: 365,
      EAGLE_RECENT_DWELL_MS: 3000,
      EAGLE_RECENT_QUICKLOOK_DWELL_MS: 1200,
      EAGLE_RECENT_POST_DEBOUNCE_MS: 5000,
      questionsData: qs,
      serverSearchItems: qs.map((q) => Object.assign({}, q)),
      filteredQuestions: qs,
      expandedAnalysisQuestionIds: new Set(),
      filterState: { folderType: "all", smartFilter: "" },
      currentActiveQuestionId: null,
      quickLookQuestionIndex: 0,
      quickLookShowAnalysis: false,
      _recentViewPostAtById: new Map(),
      opState: {},
      window: {
        location: { href: "http://127.0.0.1:8000/eagle" },
        openSolutionEditor: (ids, opts) => editorCalls.push({ ids, opts }),
      },
      localStorage: {
        getItem: (k) => (storage.has(k) ? storage.get(k) : null),
        setItem: (k, v) => storage.set(k, String(v)),
      },
      document: {
        get hidden() {
          return hidden;
        },
        documentElement: { dataset: {} },
        addEventListener(type, fn) {
          docListeners[type] = fn;
        },
        getElementById(id) {
          if (id.startsWith("analysis_box_")) return analysisBoxes.get(id.slice("analysis_box_".length)) || null;
          return elements[id] || null;
        },
        querySelectorAll: () => [],
      },
      fetch: (url, opts) => {
        fetchCalls.push({ url, method: (opts && opts.method) || "GET" });
        return Promise.resolve({ ok: true, json: () => Promise.resolve({}) });
      },
      noteQuestionVisit() {},
      renderRightInspector() {},
      updateRecentViewBadges() {},
      renderFolderTree() {},
      applyFilters() {
        applyFilterCount += 1;
      },
      showToast() {},
      triggerKaTeX() {},
      renderQuickLookModal() {},
      renderQuickLookSolution() {},
      installQuickLookIdleHover() {},
      installQuickLookStemFrame() {},
      syncQuickLookStemFrame() {},
      clearQuickLookChromeHideTimer() {},
      renderOpSourceTabs() {},
      renderOpPageNav() {},
      questionIdentity: (q) => String(q.id),
      setOpMode() {},
      initOpGestures() {},
      loadOpPageList() {},
      applyOpZoom() {},
      toggleOpRecropMode() {},
      loadPaperImageForOriginalModal() {},
      resetOpStateForPaper() {},
      oneNoteBusyBlocked: () => false,
      releaseAppTopmostForExternalApp() {},
      showOneNoteBusy: () => "tok",
      hideOneNoteBusy() {},
      ONE_NOTE_OPEN_STEPS: [],
      eagleVirtualList: { cacheExpandedAnalysis() {}, measureMountedCards() {} },
    });

    const fnsToLoad = [
      "readRecentQuestions",
      "writeRecentQuestions",
      "_isUuidString",
      "cancelRecentQuestionDwell",
      "cancelQuickLookRecentDwell",
      "scheduleRecentQuestionDwell",
      "scheduleQuickLookRecentDwell",
      "markQuestionIntentionallyViewed",
      "unpersistRecentQuestionView",
      "removeQuestionFromRecentViews",
      "persistRecentQuestionView",
      "recordRecentQuestion",
      "removeRecentQuestionLocal",
      "focusQuestion",
      "toggleAnalysisInstant",
      "openQuickLookModal",
      "navQuickLook",
      "closeQuickLookModal",
      "toggleQuickLookAnalysis",
      "openOriginalPaperModal",
      "openSolutionEditorForId",
      "prepareOneNoteReturn",
      "openOneNotePage",
    ];
    vm.runInContext(
      [
        "let oneNoteReturnQuestions = null;",
        "let _recentDwellTimer = 0;",
        "let _recentDwellQid = '';",
        "let _qlRecentDwellTimer = 0;",
        "let _qlRecentDwellQid = '';",
        ...fnsToLoad.map((fn) => functionSource(scriptCode, fn)),
        "document.addEventListener('visibilitychange', () => { if (document.hidden) { cancelRecentQuestionDwell(); cancelQuickLookRecentDwell(); } });",
      ].join("\n"),
      ctx
    );

    const q1 = qs[0].id;
    const q2 = qs[1].id;
    const q3 = qs[2].id;
    const q4 = qs[3].id;

    // 1) 手残单击 q1 后马上误点切到 q2：q1 不被记录
    ctx.focusQuestion(q1);
    assert.equal(qMap.get(q1).lastViewedMs, 0, "单击选卡绝不能 0ms 立即写入最近浏览");
    assert.equal(fetchCalls.length, 0);
    assert.equal(timers.pending()[0].delay, 3000);

    ctx.focusQuestion(q2);
    assert.equal(timers.activeCount, 1, "切换卡片应取消前一道题的停留计时");

    // 2) 页面切换标签 / 隐藏时，取消 q2 计时
    hidden = true;
    docListeners.visibilitychange();
    assert.equal(timers.activeCount, 0);
    hidden = false;

    // 3) 非阅读选中（如右键菜单/定位）明确传入 trackRecent: false 时不开启计时
    ctx.focusQuestion(q3, { trackRecent: false });
    assert.equal(timers.activeCount, 0);

    // 4) 真正停留 q4 满 3 秒后写入，且写入前若已被撤出则不写
    ctx.focusQuestion(q4);
    assert.equal(timers.flushNext(), true);
    assert.ok(qMap.get(q4).lastViewedMs > 0, "停留满 3 秒应记入最近浏览");
    assert.equal(qMap.get(q1).lastViewedMs, 0);
    assert.equal(qMap.get(q2).lastViewedMs, 0);
    assert.equal(qMap.get(q3).lastViewedMs, 0);
    assert.equal(fetchCalls.some((c) => c.url === `/api/library/${q4}/view` && c.method === "POST"), true);

    // 5) 展开解析立即记录，收起不重复记录
    const q5 = qs[4].id;
    ctx.toggleAnalysisInstant(q5);
    assert.ok(qMap.get(q5).lastViewedMs > 0, "展开解析应立即记入");
    const q5Before = qMap.get(q5).viewCount;
    ctx.toggleAnalysisInstant(q5); // 收起
    assert.equal(qMap.get(q5).viewCount, q5Before);

    // 6) QuickLook 打开立即记录，箭头切题走 1200ms 短停留，关闭弹窗即取消未满时间的题
    const q6 = qs[5].id;
    const q7 = qs[6].id;
    const q8 = qs[7].id;
    ctx.openQuickLookModal(q6);
    assert.ok(qMap.get(q6).lastViewedMs > 0, "双击打开审题立即计入");
    ctx.navQuickLook(1); // 到 q7
    assert.equal(timers.pending()[0].delay, 1200);
    assert.equal(qMap.get(q7).lastViewedMs, 0, "飞速按方向键经过 q7 不应立刻写入");
    assert.equal(timers.flushNext(), true);
    assert.ok(qMap.get(q7).lastViewedMs > 0, "QuickLook 停留满 1.2s 计入");

    ctx.navQuickLook(1); // 到 q8
    ctx.closeQuickLookModal();
    assert.equal(timers.activeCount, 0, "关闭 QuickLook 应取消尚未满时的切题计时");
    assert.equal(qMap.get(q8).lastViewedMs, 0);

    // 在 QuickLook 内主动按看解析，立即计入 q8
    ctx.quickLookQuestionIndex = 7;
    ctx.toggleQuickLookAnalysis();
    assert.ok(qMap.get(q8).lastViewedMs > 0);

    // 7) 查看原卷、打开编辑、打开 OneNote 均立即计入
    const q9 = qs[8].id;
    const q10 = qs[9].id;
    const q11 = qs[10].id;
    ctx.openOriginalPaperModal("doc-1", 0, "测试卷", q9);
    assert.ok(qMap.get(q9).lastViewedMs > 0, "打开原卷立即计入");

    ctx.openSolutionEditorForId(q10);
    assert.equal(editorCalls.length, 1);
    assert.ok(qMap.get(q10).lastViewedMs > 0, "进入统一编辑立即计入");

    ctx.openOneNotePage(q11);
    assert.ok(qMap.get(q11).lastViewedMs > 0, "打开 OneNote 立即计入");

    // 8) 单题「从最近浏览移除」：清本地存储、清内存字段、刷新最近浏览列表，并调用 DELETE /view
    ctx.filterState.smartFilter = "recent";
    ctx.removeQuestionFromRecentViews(q4);
    assert.equal(qMap.get(q4).lastViewedMs, 0);
    assert.equal(qMap.get(q4).viewCount, 0);
    const localIds = ctx.readRecentQuestions().map((x) => x.id);
    assert.equal(localIds.includes(q4), false);
    assert.equal(applyFilterCount, 1);
    assert.equal(fetchCalls.some((c) => c.url === `/api/library/${q4}/view` && c.method === "DELETE"), true);
  });

  it("4. 滚动条离开自动隐藏、进入面板显现且靠近放大，侧栏分组悬停不变暗", () => {
    assert.match(
      eagleHtml,
      /#questionListContainer::-webkit-scrollbar,[\s\S]*?#inspectorBody::-webkit-scrollbar\s*\{\s*width:\s*8px;\s*\}/,
      "边界滚动容器应使用 8px 固定轨道以防显现/隐藏/放大时页面重排"
    );
    assert.match(
      eagleHtml,
      /#questionListContainer::-webkit-scrollbar-thumb,[\s\S]*?#inspectorBody::-webkit-scrollbar-thumb\s*\{\s*background-color:\s*transparent;[\s\S]*?border-width:\s*2px 2px 2px 3px;[\s\S]*?background-clip:\s*content-box;/,
      "滚动条离开容器时默认完全透明隐藏，并保持 3px 细滑块几何"
    );
    assert.match(
      eagleHtml,
      /#questionListContainer\.is-scrollbar-visible::-webkit-scrollbar-thumb,[\s\S]*?#inspectorBody\.is-scrollbar-visible::-webkit-scrollbar-thumb,[\s\S]*?#inspectorBody:hover::-webkit-scrollbar-thumb\s*\{\s*background-color:\s*rgba\(148,\s*163,\s*184,\s*0\.38\);/,
      "鼠标进入目标滚动容器范围时显现 3px 细滚动条"
    );
    assert.match(
      eagleHtml,
      /#questionListContainer\.is-scrollbar-hot::-webkit-scrollbar-thumb,[\s\S]*?#inspectorBody\.is-scrollbar-hot::-webkit-scrollbar-thumb\s*\{[\s\S]*?border-width:\s*1px;/,
      "靠近滚动条（.is-scrollbar-hot）时应把边框收成 1px，原地放大到 6px"
    );
    assert.match(
      eagleHtml,
      /#folderTreeContainer \[id\^="ftree-"\]:not\(\[id\^="ftree-section:"\]\):hover/,
      "文件夹树悬停高亮只作用于具体行节点，不得波及整块 section 分组外框"
    );
    assert.match(
      eagleHtml,
      /#folderTreeContainer\s*\{\s*padding:\s*8px 2px 16px 10px;\s*scrollbar-gutter:\s*stable;/,
      "左侧目录栏左右视觉间距应均为 10px（右侧 2px + 8px 轨道）"
    );
    assert.match(
      eagleHtml,
      /#questionListContainer\s*\{\s*padding:\s*12px 8px 24px 16px;\s*scrollbar-gutter:\s*stable;/,
      "中央题卡列表左右视觉间距应均为 16px（右侧 8px + 8px 轨道）"
    );
    assert.match(
      eagleHtml,
      /#inspectorBody\s*\{\s*padding:\s*10px 6px 20px 14px;\s*scrollbar-gutter:\s*stable;/,
      "右侧属性栏左右视觉间距应均为 14px（右侧 6px + 8px 轨道）"
    );
    assert.match(
      eagleHtml,
      /#recycleBinPanel,\s*#onenoteTimelinePanel\s*\{\s*padding:\s*20px 12px 20px 20px;\s*scrollbar-gutter:\s*stable;/,
      "回收站与 OneNote 时间线左右视觉间距也应保持 20px 对称"
    );
  });
});
