(() => {
  "use strict";

  const QB = window.QBRender;
  const workspace = window.LibraryWorkspace;
  const solutions = window.LibrarySolutions;
  const $ = (id) => document.getElementById(id);
  // 1.26.39：控件话术集中在一处，页面只接线，两边不会各说一套。
  const W = (typeof window !== "undefined" && window.QBControlWording)
    ? window.QBControlWording
    : (typeof require === "function" ? require("./control-wording.js") : null);
  const ui = {
    search: $("searchInput"), source: $("sourceSelect"), types: $("typeFilters"),
    status: $("libraryStatus"), list: $("libraryList"), more: $("moreButton"),
    inspector: $("questionInspector"), inspectorContent: $("questionInspectorContent"), inspectorToggle: $("inspectorToggle"),
    basketButton: $("basketButton"), basketCount: $("basketCount"),
    sourceDialog: $("sourceDialog"), sourceTitle: $("sourceTitle"), sourcePages: $("sourcePages"), sourceReviewLink: $("sourceReviewLink"),
    sourceQuestion: $("sourceQuestion"), sourceWholePage: $("sourceWholePage"), sourceZoomOut: $("sourceZoomOut"),
    sourceZoomIn: $("sourceZoomIn"), sourceZoom: $("sourceZoom"), sourceFit: $("sourceFit"), sourceRelated: $("sourceRelated"),
    sheet: $("printSheet"), paper: $("printPaper"), printTitle: $("printTitle"), printAnswers: $("printAnswers"),
    printOrigin: $("printOrigin"), printAi: $("printAiAnswers"), printAiBox: $("printAiBox"),
    answerFilters: $("answerFilters"), tagBox: $("tagFilterBox"), tagSelect: $("tagSelect"), todos: $("libraryTodos")
  };
  const params = new URL(window.location.href).searchParams;
  // 筛选栏里题型固定的排列顺序。题库里没有的也要占一个位置（数字 0、置灰），
  // 免得另一个筛选把结果清空时，整排按钮跟着一起消失。
  const FILTER_TYPES = ["single_choice", "multiple_choice", "fill_blank", "true_false", "free_response"];
  const state = {
    q: params.get("q") || "",
    document: params.get("document") || "",
    type: params.get("type") || "",
    // human = 人对照原卷核对过；ai = AI 助手审核入库，还没人工核对。
    review: ["human", "ai"].includes(params.get("review")) ? params.get("review") : "",
    answer: ["yes", "no"].includes(params.get("answer")) ? params.get("answer") : "",
    tag: params.get("tag") || "",
    tagAll: params.get("tag_all") || "",
    tagAny: params.get("tag_any") || "",
    tagNot: params.get("tag_not") || "",
    tagMode: ["all", "any", "not"].includes(params.get("tag_mode")) ? params.get("tag_mode") : "all",
    untaggedKnowledge: params.get("untagged_knowledge") === "true",
    tagReview: params.get("tag_review") === "true",
    // 1.25.78：处理完一道 AI 建议后，自动滚到下一道仍有未处理建议的题。默认关 —
    // 老师想要在当前题上继续操作时保持原状；想要"清空 440 条建议"那种连点一遍
    // 一次性跑完的感觉，开起来。
    autoAdvanceSuggestion: params.get("auto_advance") === "true",
    sort: ["source", "number"].includes(params.get("sort")) ? params.get("sort") : "recent",
    view: "all",
    selected: new Set(),
    expanded: new Set(),
    catalog: new Map(),
    basketMissing: [],
    basketToken: 0,
    basketLoading: false,
    // 右边缘那个篮抽屉展开没有。默认收起，只留一条把手。
    basketVisible: false,
    draft: null,
    draftDirty: false,
    draftBaseline: null,
    // 1.10.5: 翻开了答案的题（每题单独翻开，不再一键全部展开）。
    opened: new Set(),
    features: {},
    ai: { mode: "assistant" },
    poll: null,
    focus: params.get("focus") || "",
    inspectorId: params.get("focus") || "",
    items: [],
    retainedTagItems: new Map(),
    total: 0,
    facets: null,
    tagWork: { untagged_knowledge: 0, pending_review: 0 },
    // 题库里到底有没有 AI 审核的题 / 缺答案的题 / 打过标签的题。面板里一张卡片
    // 出不出现只看这个，不看当前筛选下的数字 —— 1.25.24 的原话是「我选择了两三个
    // 标签之后，这个界面就变了，格局就变了」。
    presence: { review_ai: 0, answer_missing: 0, tags: 0 },
    // 1.26.34：助手交上来了什么、谁在干活、老师此刻在哪。
    assistantBoard: null,
    selectedTagNames: {},
    loading: false,
    token: 0,
    basket: loadBasket()
  };
  // 1.26.46：「待核对」这一栏里其实有两种东西 —— AI 建议，和从旧标签留底里接回来的
  // 旧标签。数目不一样，处理方式也不一样。合用一个数、写成一句「AI 建议待核对」，
  // 旧标签一批接回来之后就成了假话（AI 建议其实一条不剩）。
  // 底下两笔分开报，界面照实说。
  function tagReviewCounts() {
    const total = Number(state.tagWork?.pending_review) || 0;
    // 旧版服务端没有这两笔（1.26.46 才拆开）。那时候「待核对」就等于 AI 建议，
    // 所以字段不在的时候按老口径走，别把提示整条弄没。
    const split = state.tagWork?.pending_suggestions !== undefined
      || state.tagWork?.pending_legacy !== undefined;
    const legacy = split ? Number(state.tagWork?.pending_legacy) || 0 : 0;
    const suggestions = split ? Number(state.tagWork?.pending_suggestions) || 0 : total;
    return { total, legacy, suggestions };
  }

  function tagReviewLabel(counts) {
    if (counts.suggestions && counts.legacy) return "待核对";
    if (counts.legacy) return "旧标签待核对";
    return "AI 建议待核对";
  }

  // 筛选刷新会重建这个区域，但展开状态应在当前浏览过程中保留。
  let todoMenuOpen = false;

  function node(tag, className = "", text) {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text !== undefined && text !== null) element.textContent = String(text);
    return element;
  }

  function icon(name) {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("class", "icon");
    svg.setAttribute("aria-hidden", "true");
    const use = document.createElementNS("http://www.w3.org/2000/svg", "use");
    use.setAttribute("href", `#i-${name}`);
    svg.append(use);
    return svg;
  }

  function iconButton(tag, className, label, iconName) {
    const element = node(tag, className);
    if (iconName) element.append(icon(iconName));
    element.append(document.createTextNode(label));
    if (tag === "button") element.type = "button";
    return element;
  }

  // 提示条放进浏览器顶层（popover），对话框打开时也能看见。
  let toastTimer = null;
  function toast(message, kind = "") {
    window.toast = toast;
    const box = $("toast");
    if (!box) return;
    box.replaceChildren(node("span", "toast-text", message));
    box.className = `toast ${kind}`.trim();
    const show = (open) => {
      if (typeof box.showPopover === "function") {
        try { if (box.matches(":popover-open")) box.hidePopover(); if (open) box.showPopover(); } catch { /* 已关闭 */ }
      } else box.hidden = !open;
    };
    show(true);
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => show(false), kind === "error" ? 6000 : 3500);
  }

  // 页面出问题时，屏幕上要写人能看懂的话。异常原文（"Failed to fetch"、
  // "Cannot read properties of null"）只进控制台给开发者看，不往老师脸上贴。
  function problemText(error) {
    if (error) console.error(error);
    const raw = String((error && error.message) || "");
    if (/failed to fetch|networkerror|load failed|network request/i.test(raw)) {
      return "连不上本机服务。请先确认题有据还开着，再点「重试读取」。";
    }
    return "题库这一页没能显示出来，你已有的题目、标签和答案都还在。"
      + "可以先点「重试读取」；还是一样的话，关掉题有据重新打开再试。";
  }

  // 提示条只做一件事：说清现在怎么了、下一步点哪里。
  function showLibraryProblem(message, retry) {
    const box = $("libraryLoadError");
    if (!box) return;
    const button = node("button", "button button-small", "重试读取");
    button.id = "retryLibraryLoad";
    button.type = "button";
    button.addEventListener("click", retry || (() => load()));
    box.replaceChildren(node("span", "", message), button);
    box.hidden = false;
    ui.more.hidden = true;
  }

  function confirmDialog({ title, text = "", ok = "确定", danger = false, focusCancel = false }) {
    const dialog = $("confirmDialog");
    $("confirmTitle").textContent = title;
    $("confirmText").textContent = text;
    $("confirmText").hidden = !text;
    $("confirmOk").textContent = ok;
    $("confirmIconUse").setAttribute("href", danger ? "#i-alert" : "#i-question");
    dialog.classList.toggle("danger", danger);
    dialog.returnValue = "";
    dialog.showModal();
    (focusCancel ? dialog.querySelector('[value="cancel"]') : $("confirmOk")).focus();
    return new Promise((resolve) => {
      dialog.addEventListener("close", () => resolve(dialog.returnValue === "ok"), { once: true });
    });
  }

  function loadBasket() {
    try {
      const value = JSON.parse(window.localStorage.getItem("qb-basket") || "[]");
      return workspace.uniqueIds(value);
    } catch {
      return [];
    }
  }

  // 1.13.4：把手的荧光在用户第一次展开篮子之后就永久停掉。存在本机，
  // 和试题篮同一个作用域；存不住时退化成「这次还会闪」。
  const BASKET_HANDLE_SEEN_PREF = "qb-basket-handle-seen";
  function basketHandleSeen() {
    try { return window.localStorage.getItem(BASKET_HANDLE_SEEN_PREF) === "1"; } catch { return false; }
  }
  function markBasketHandleSeen() {
    try { window.localStorage.setItem(BASKET_HANDLE_SEEN_PREF, "1"); } catch { /* 只在本页有效 */ }
    document.body.classList.add("library-basket-seen");
  }

  // 组卷上下文：刷新一下页面，攒了一半的卷子不能只剩一篮子题。
  //
  // 篮子里的题号存在本机（qb-basket），可是标题、打印设置和「正在编辑哪份草稿」
  // 以前只活在内存里 —— 刷新一次全丢。再点「保存草稿」时 state.draft 是空的，
  // 于是按默认值另开一份，原来那份一动不动：老师以为在改旧卷子，
  // 实际存进去的是一份设置全默认的新卷子。
  //
  // 跟篮子放在同一个作用域里，恢复时一起回来。草稿还在不在由后台核对，
  // 不在了就退回「新建」，不假装还在编辑一份已经不存在的草稿。
  const PAPER_CONTEXT_KEY = "qb-paper-context";
  // 恢复没做完之前不许回写：初始化时 saveBasket() 会先跑一趟，
  // 那时候还没把草稿编号读回来，回写等于把刚要恢复的东西抹掉。
  let paperContextRestoring = true;

  function loadPaperContext() {
    try {
      const value = JSON.parse(window.localStorage.getItem(PAPER_CONTEXT_KEY) || "null");
      if (!value || typeof value !== "object") return null;
      return {
        draftId: typeof value.draftId === "string" && value.draftId ? value.draftId : null,
        revision: Number.isInteger(value.revision) ? value.revision : null,
        title: typeof value.title === "string" ? value.title : "",
        options: value.options && typeof value.options === "object" ? value.options : null,
        solutions: value.solutions && typeof value.solutions === "object" ? value.solutions : null,
      };
    } catch {
      return null;
    }
  }

  function savePaperContext() {
    if (paperContextRestoring) return;
    if (!state.basket.length) {
      // 篮子空了，这份卷子也就没了 —— 别把上一份的现场留在本机。
      try { window.localStorage.removeItem(PAPER_CONTEXT_KEY); } catch { /* 存不住就只在本页有效 */ }
      return;
    }
    const context = {
      draftId: state.draft?.id || null,
      revision: Number.isInteger(state.draft?.revision) ? state.draft.revision : null,
      title: ui.printTitle?.value?.trim() || "",
      options: currentPrintOptions(),
      solutions: solutions.fixedSelections(printState.solutions, state.basket),
    };
    try { window.localStorage.setItem(PAPER_CONTEXT_KEY, JSON.stringify(context)); } catch { /* 存不住就只在本页有效 */ }
  }

  // 把上次的现场放回原处。第一句到最后一个 await 之前全是同步的，
  // 所以调用方一走完，界面就已经是恢复后的样子了。
  function restorePaperContext() {
    // 锁必须一定放开：中途抛了异常也得放开，不然之后现场永远存不上，
    // 而且存的还是恢复之前那份 —— 老师看到的还是「刷新就没了」。
    try {
      const context = loadPaperContext();
      if (!context || !state.basket.length) return;
      if (context.title) ui.printTitle.value = context.title;
      if (context.options) applyPrintOptions(context.options);
      if (context.solutions) printState.solutions = solutions.draftSelections(context.solutions, state.basket);
      if (context.draftId) {
        state.draft = {
          id: context.draftId,
          revision: context.revision ?? 1,
          title: context.title || "练习",
          ids: [...state.basket],
          print_options: context.options || {},
          solutions: context.solutions || {},
        };
        // 恢复回来的现场就是「没改过」的样子：不该一进来就催老师保存。
        state.draftBaseline = draftSignature();
        markDraftDirty();
        void verifyRestoredDraft(context.draftId, context.revision);
      } else {
        markDraftDirty();
      }
    } finally {
      paperContextRestoring = false;
      savePaperContext();
    }
  }

  // 后台核对这份草稿还在不在、别处有没有改过。读不到就先按本地的来，
  // 真要保存时后端还有一道版本号关卡。
  async function verifyRestoredDraft(draftId, knownRevision) {
    try {
      const response = await fetch(`/api/library/drafts/${encodeURIComponent(draftId)}`, { cache: "no-store" });
      if (response.status === 404) {
        if (state.draft?.id !== draftId) return;
        state.draft = null;
        state.draftBaseline = null;
        markDraftDirty();
        toast("上次编辑的组卷草稿已经不在了，这份卷子会存成新草稿", "error");
        savePaperContext();
        return;
      }
      if (!response.ok) return;
      const body = await response.json().catch(() => null);
      const current = body?.draft;
      if (!current || state.draft?.id !== draftId) return;
      state.draft.revision = current.revision;
      if (Number.isInteger(knownRevision) && current.revision !== knownRevision) {
        toast("这份草稿在另一个窗口改过，已按你本机的设置继续编辑", "error");
      }
      savePaperContext();
    } catch { /* 读不到就先按本地的来 */ }
  }

  function saveBasket() {
    prunePrintChoices();
    try { window.localStorage.setItem("qb-basket", JSON.stringify(state.basket)); } catch { /* 浏览器禁止存储时，试题篮只在本页有效 */ }
    ui.basketCount.textContent = String(state.basket.length);
    ui.basketButton.hidden = state.basket.length === 0;
    ui.basketButton.classList.remove("bump");
    void ui.basketButton.offsetWidth;
    ui.basketButton.classList.add("bump");
    if (state.draft || state.draftDirty) markDraftDirty();
    else if (state.draftBaseline !== null) state.draftBaseline = draftSignature();
    renderBasket();
    syncSelection();
    savePaperContext();
    void refreshBasket();
  }

  function syncUrl() {
    const url = new URL(window.location.href);
    for (const [key, value] of [["q", state.q], ["document", state.document], ["type", state.type], ["review", state.review],
      ["answer", state.answer], ["tag", state.tag], ["tag_all", state.tagAll], ["tag_any", state.tagAny],
      ["tag_not", state.tagNot], ["tag_mode", state.tagMode === "all" ? "" : state.tagMode],
      ["untagged_knowledge", state.untaggedKnowledge ? "true" : ""], ["tag_review", state.tagReview ? "true" : ""],
      ["auto_advance", state.autoAdvanceSuggestion ? "true" : ""]]) {
      if (value) url.searchParams.set(key, value);
      else url.searchParams.delete(key);
    }
    if (state.sort === "source" || state.sort === "number") url.searchParams.set("sort", state.sort);
    else url.searchParams.delete("sort");
    url.searchParams.delete("focus");
    window.history.replaceState(null, "", url);
  }

  function libraryQuery(filters = state, { limit = 40, offset = 0 } = {}) {
    const query = new URLSearchParams({ limit: String(limit), offset: String(offset), sort: filters.sort || "recent" });
    const aliases = { tag_all: "tagAll", tag_any: "tagAny", tag_not: "tagNot", tag_mode: "tagMode", untagged_knowledge: "untaggedKnowledge", tag_review: "tagReview", auto_advance: "autoAdvanceSuggestion" };
    for (const key of ["q", "document", "type", "review", "answer", "tag", "tag_all", "tag_any", "tag_not", "tag_mode", "untagged_knowledge", "tag_review", "auto_advance"]) {
      const raw = filters[key] ?? filters[aliases[key]];
      const value = key === "q" ? String(raw || "").trim() : raw;
      if (value) query.set(key, value);
    }
    return query;
  }

  function markLibraryResult(query = null) {
    if (query) state.resultQuery = query.toString();
    const filters = new URLSearchParams(state.resultQuery || ""); filters.delete("limit"); filters.delete("offset");
    const identity = JSON.stringify([state.view, state.view === "selected" ? state.basket : filters.toString(), visibleItems().map(item => item.id)]);
    if (identity !== state.resultIdentity) { state.resultGeneration = (state.resultGeneration || 0) + 1; state.resultIdentity = identity; }
  }

  async function load({ append = false, quiet = false } = {}) {
    if (!quiet && !append) { state.retainedTagItems.clear(); closeTagHover(); }
    if (state.view === "selected") {
      window.clearTimeout(state.poll);
      try {
        const response = await fetch("/api/settings/library-ai", { cache: "no-store" });
        if (response.ok) {
          const settings = await response.json();
          state.features = { ...state.features, ...settings.features };
          state.ai = { mode: settings.mode, provider: settings.provider, message: settings.message,
                       api_ready: settings.api_ready, key_configured: settings.key_configured,
                       configured: settings.configured, status: settings.status };
        }
      } catch (_) { /* Keep the last known settings when a local refresh fails. */ }
      await refreshBasket({ force: true });
      markLibraryResult();
      render();
      scheduleJobRefresh();
      return;
    }
    const token = ++state.token;
    state.loading = true;
    $("libraryLoadError").hidden = true;
    window.clearTimeout(state.poll);
    // A quiet refresh (jobs finishing) reloads everything already shown, page by page.
    const wanted = quiet ? Math.max(40, state.items.length) : 40;
    const query = libraryQuery(state, { limit: Math.min(100, wanted), offset: append ? state.items.length : 0 });
    if (!append && !quiet) setStatus("正在读取题库…");
    try {
      const response = await fetch(`/api/library?${query}`, { cache: "no-store" });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || "读取题库失败");
      while (quiet && body.items.length < Math.min(wanted, body.total)) {
        query.set("offset", String(body.items.length));
        const more = await fetch(`/api/library?${query}`, { cache: "no-store" });
        // 失败和「读到头了」是两回事，不能混成一句 break。
        // 混着写的后果：后台续拉中途 500，这里静默 break，上面那次已经拿到的
        // 也一起丢掉，题库悄悄少了一半，界面上只剩「已显示 100 / 共 400 题」，
        // 没人知道是读失败还是本来就这么少。失败要抛出去，让上面统一报错，
        // 并保留上一次读到的内容（宁可旧一点，也不能少一半还装作没事）。
        if (!more.ok) throw new Error(`读取题库失败（HTTP ${more.status}）`);
        const page = await more.json();
        if (!page.items || !page.items.length) break;   // 真的到头了，不是失败
        body.items = body.items.concat(page.items);
      }
      if (token !== state.token) return;
      state.total = body.total;
      state.facets = body.facets;
      state.presence = body.presence || state.presence;
      state.selectedTagNames = body.selected_tag_names || {};
      state.tagWork = body.tag_work || state.tagWork;
      state.features = body.features || {};
      state.ai = body.ai || { mode: "assistant" };
      state.items = append ? state.items.concat(body.items) : body.items;
      body.items.forEach(item => state.retainedTagItems.delete(item.id));
      // 1.25.43：从核对页点「在题库中看」时带来的 focus，可能不在这 40 道里。
      // 单独取回这一道放在最前面 —— 否则人只看到一页无关的题，以为按钮没反应。
      if (!append && !quiet && state.focus && !state.items.some(item => item.id === state.focus)) {
        try {
          const pinned = await fetch(`/api/library?ids=${encodeURIComponent(state.focus)}&limit=1`, { cache: "no-store" });
          const pinnedBody = await pinned.json();
          const item = (pinnedBody.items || [])[0];
          if (pinned.ok && item && token === state.token) state.items = [item, ...state.items];
        } catch { /* 取不回来就按普通列表显示，不把整页拖垮 */ }
      }
      markLibraryResult(query);
      state.items.forEach((item) => state.catalog.set(item.id, item));
      try {
        render();
      } catch (error) {
        // 画界面的错和读数据的错是两件事：不能把「Cannot read properties…」当成
        // 「读取失败」写进提示条，也不能让整页停在空白。
        setStatus("这一页没能显示出来。", "warn");
        showLibraryProblem(problemText(error), () => load());
        return;
      }
      // 助手任务只等待工具写回；API 任务由后台处理。两种结果都刷新显示。
      scheduleJobRefresh();
      // 助手工作台和题库列表是两件事：它慢一点也不能拖住列表。
      void loadAssistantWorkbench();
    } catch (error) {
      if (token === state.token) {
        setStatus(state.items.length ? "当前显示上一次读取的结果，尚未应用这次筛选。" : "题库尚未读取成功。", "warn");
        showLibraryProblem(problemText(error), () => load({ append, quiet }));
      }
    } finally {
      if (token === state.token) state.loading = false;
    }
  }

  function pendingJobItems() {
    return visibleItems().filter((item) => (item.job_details || [])
      .some((job) => (job.kind === "tags" ? true : state.features.ai_answer)));
  }

  // 1.25.31：后台刷新只读「有任务的那几道题」。
  // 以前每 4 秒把屏上显示的题整屏重读一遍（一次 100 道，显示 400 道就是 4 次请求、
  // 约 1.3 秒），AI 一跑起来页面就一直在这上面打转。现在按编号只取那几行，
  // 合并回列表；等最后一道也做完时，再做一次完整刷新，把「还有活没干」的数字对上。
  async function refreshPendingJobs() {
    const pending = pendingJobItems();
    if (!pending.length) { scheduleJobRefresh(); return; }
    const ids = pending.slice(0, 100).map((item) => item.id).join(",");
    try {
      const response = await fetch(`/api/library?ids=${encodeURIComponent(ids)}&limit=100`, { cache: "no-store" });
      if (response.ok) {
        const body = await response.json();
        const fresh = new Map((body.items || []).map((item) => [item.id, item]));
        let changed = false;
        state.items = state.items.map((item) => {
          const next = fresh.get(item.id);
          if (!next) return item;
          changed = true;
          return next;
        });
        if (changed) render();
      }
    } catch (_) { /* 网络抖一下：等下一轮，不清空已有内容 */ }
    // 最后一道也做完了：完整刷新一次，把「还有活没干」的数字和排队状态对上。
    if (!pendingJobItems().length) { load({ quiet: true }); return; }
    scheduleJobRefresh();
  }

  function scheduleJobRefresh() {
    const pending = pendingJobItems();
    if (!pending.length) return;
    state.poll = window.setTimeout(refreshPendingJobs,
      pending.some((item) => (item.job_details || []).some((job) => job.executor === "api")) ? 4000 : 10000);
  }

  function renderFacets() {
    const facets = state.facets || { sources: [], types: {} };
    const current = state.document;
    ui.source.replaceChildren(new Option("全部试卷", ""));
    // 1.12.6：同一份卷录过两次时，两条来源在题库里同名，光看文件名和题数分不出
    // 哪份是哪份 —— 照着下拉随手一选就可能撤错那一份。补上录入时间。
    const nameTotals = new Map();
    facets.sources.forEach((source) => nameTotals.set(source.filename, (nameTotals.get(source.filename) || 0) + 1));
    facets.sources.forEach((source) => {
      const suffix = nameTotals.get(source.filename) > 1 ? `，录于 ${shortDate(source.first_published_at)}` : "";
      ui.source.append(new Option(`${source.filename}（${source.count} 题${suffix}）`, source.document_id || ""));
    });
    ui.source.value = current;
    if (ui.source.value !== current) ui.source.value = "";
    if (current && !facets.sources.some((source) => source.document_id === current)) {
      ui.source.append(new Option("当前来源（此条件下无题目）", current));
      ui.source.value = current;
    }
    $("sortSelect").value = state.sort;
    ui.types.replaceChildren();
    const total = Object.values(facets.types).reduce((sum, value) => sum + value, 0);
    // 服务端给的分面是「当前筛选之后」的。所以在搜索或标签筛不出东西时，分面会整个
    // 空掉 —— 题型按钮会跟着全部消失，只剩一个「全部题型 0」，答题/审核分组整个不见，
    // 「更多筛选」也跟着没了。用户只是敲错了一个词，整条筛选栏看上去像坏掉了。
    // 题型是固定的五类，一律留着；没有的那一档置灰但仍然看得见。
    const typeKeys = [...FILTER_TYPES,
      ...Object.keys(facets.types).filter((key) => !FILTER_TYPES.includes(key)),
      ...(state.type ? [state.type] : [])]
      .filter((key, index, all) => all.indexOf(key) === index);
    [["", "全部题型", total], ...typeKeys.map((key) => [key, QB.TYPE_NAMES[key] || key, facets.types[key] || 0])]
      .forEach(([key, label, count]) => {
        const button = node("button", `draft-filter${state.type === key ? " active" : ""}`);
        button.append(node("span", "", label), node("span", "count", count));
        button.type = "button";
        button.setAttribute("aria-pressed", String(state.type === key));
        // 当前这一档是 0 时不能置灰 —— 那正是用户想取消掉的。
        // 置灰写成标记、由结尾统一套用，不要在这里就直接设 disabled：结尾还要
        // 把「已选题」的锁整体套上去，从 disabled 反推会把上一次锁过的控件永久锁死。
        if (!count && state.type !== key) {
          button.dataset.emptyFacet = "1";
          button.title = `当前筛选下没有${label}`;
        }
        button.addEventListener("click", () => { state.type = key; syncUrl(); load(); });
        ui.types.append(button);
      });
    // 一张卡片出不出现，看的是题库里有没有这类数据（state.presence），不是当前筛选
    // 下还剩多少。原来在这里用 emptied 兜底：别的筛选把结果清空时把整组顶出来，
    // 而那一维在题库里本来就一道都没有 —— 面板于是重排。老师选两三个标签、
    // 筛到 0 道题就能看见「谁审核的」凭空冒出来。1.25.24 修。
    // 当前正选着的那一维永远留着，不然筛着筛着把自己的控件筛没了。
    renderReviewFilters(facets.reviews || {});
    renderAnswerFilters(facets.answers || {});
    renderTagFilter(facets.tags || []);
    renderTodos();
    // 「更多筛选」里三组都空时，点开了也是一片空白 —— 那就不出现。
    // 只能拿这三组判断：标签待办入口已经挪到折叠板外面常驻，它是「有活要干」
    // 的提示，跟着这组一起隐藏就等于有活也不吭声（1.25.0 之前就是这样丢的）。
    $("advancedFilters").hidden = [ui.answerFilters, $("reviewFilters"), ui.tagBox]
      .every((box) => box.hidden);
    const selectedView = state.view === "selected";
    // 「已选题」视图下所有筛选都要锁住。但上面刚刚标了「0 条」的那些不能一起解锁 ——
    // 这一行以前会把它们全部改回可点，置灰等于没做。
    const controls = [ui.search, ui.source, $("sortSelect"),
      ...document.querySelectorAll("#typeFilters button, .library-advanced button, .library-advanced select")];
    // 用标记而不是 disabled 反推：从 disabled 反推读的是上一次渲染留下的值，
    // 「已选题」锁过的搜索框和来源就再也解不开了。
    for (const control of controls) control.disabled = selectedView || control.dataset.emptyFacet === "1";
    // 1.25.20：这两个筛选入口搬进了待办折叠区，class 也跟着换了。锁不锁它们
    // 仍然是「已选题」视图的事 —— 只锁上面那批会把它们漏掉，筛选在这个视图里
    // 一点都点不动。
    for (const control of document.querySelectorAll(".library-todo-look button")) control.disabled = selectedView;
    applyBatchButtonState();
    window.EagleFilterBarInstance?.syncUI();
  }

  // 「AI 批量处理」里每个按钮能不能点、排队时显示什么，都只由这一处说了算。
  // 排队时统一禁用、结束后恢复，都走同一条判据 —— 各自写一遍的话，恢复时会把
  // 本来就不该能点的按钮（比如没配 API、当前筛选为空）顺手放开。
  //
  // 「排队时显示什么」也必须放在这里，不能在点下去那一刻改一下按钮就算完：
  // 登记要好几秒，这期间界面会自己重画（题数回来了、定时刷新），按钮节点会被
  // 换成新的。原来只把「正在排队…」写在那一个节点上，一重画就没了 —— 按钮重新
  // 变回原名却仍然点不动，正是「点了以为卡死」的老样子，白改。
  let queueBusy = false;
  let queueCount = 0;
  // 刚才点的是哪一个 —— 认的是这个，不是那个节点。节点重画一次就没了，名字里
  // 还带着题数、重画后也可能变，只有这个标记是渲染时就写死在按钮上的。
  // 认错了的后果很具体：两个按钮一起显示「正在排队…」，用户会以为排了两队。
  let queueAction = "";
  // 按钮的文字是 iconButton 追加的一个文本节点，换文案时只能换它，
  // 直接改 textContent 会把图标一起抹掉。
  function queueLabelNode(control) {
    return Array.from(control.childNodes || []).find((child) => child.nodeType === 3) || null;
  }
  function markQueueing(control) {
    const label = queueLabelNode(control);
    if (!label) return;
    // 原话先存一份，结束后照原样还回去。重画出来的新节点本来就没有这份记录，
    // 存的也一定是它自己刚渲染出来的名字。
    if (!control.dataset.queueOriginal) control.dataset.queueOriginal = label.nodeValue;
    label.nodeValue = "正在排队…";
    control.setAttribute("aria-busy", "true");
  }
  function unmarkQueueing(control) {
    const label = queueLabelNode(control);
    if (label && control.dataset.queueOriginal) label.nodeValue = control.dataset.queueOriginal;
    delete control.dataset.queueOriginal;
    control.removeAttribute("aria-busy");
  }
  function applyBatchButtonState() {
    const selectedView = state.view === "selected";
    // 只管真正会排队的那些。这个选择器能不能只圈到 AI 动作，取决于筛选组那一个
    // div 挂没挂 library-tool-actions —— 1.25.20 两边都挂了，于是这里把两个免费的
    // 筛选也一起锁掉，AI 一登记它们就变灰；1.25.21 把筛选组挪回自己的 class。
    // 改这两处时必须一起验：把 class 加回去，AI 排队时那两个筛选还点不动。
    for (const control of document.querySelectorAll(".library-tool-actions button")) {
      control.disabled = queueBusy || selectedView || control.dataset.disabledInSelectedView === "true";
      // 排队期间要改名的只有刚才被点的那一个；别的按钮保持自己的名字，
      // 只是被锁住 —— 让它们也跟着说「正在排队」是在骗用户，以为他排了两队。
      if (queueBusy && control.dataset.queueAction === queueAction) markQueueing(control);
      else unmarkQueueing(control);
    }
  }

  // 有没有答案：挑出原卷没给答案的题（补答案或做 AI 参考答案时用）。
  // 这张卡片看不看题库有没有缺答案的题（state.presence），不看当前筛选下还剩几道
  // 没答案的 —— 后者一筛到 0 卡片就会消失，下面的全顶上去，格局跟着变。
  function renderAnswerFilters(answers) {
    const box = ui.answerFilters;
    const yes = Number(answers.yes) || 0;
    const no = Number(answers.no) || 0;
    box.hidden = !Number(state.presence?.answer_missing) && !state.answer;
    box.replaceChildren();
    if (box.hidden) return;
    [["", "全部", yes + no], ["yes", "有答案", yes], ["no", "无答案", no]].forEach(([key, label, count]) => {
      const button = node("button", `draft-filter${state.answer === key ? " active" : ""}`);
      button.append(node("span", "", label), node("span", "count", count));
      button.type = "button";
      // 1.25.74：「有答案」单看名字容易误解成"老师给过答案没给过"，其实它是「题库里已经
      // 保存了答案解析」 — 上传和切题不会自动写答案，所以新题进来都是 0；不解释就会一直奇怪。
      button.title = key === "yes" ? "题库里保存了答案解析的题"
        : key === "no" ? "题库里还没写答案的题 — 上传和切题都不会自动加答案"
        : "全部";
      button.setAttribute("aria-pressed", String(state.answer === key));
      if (!count && state.answer !== key) {
        button.dataset.emptyFacet = "1";
        button.title = button.title + "（当前筛选下没有）";
      }
      button.addEventListener("click", () => { state.answer = key; syncUrl(); load(); });
      box.append(button);
    });
  }

  // 1.25.27：标签筛选用一排带勾选框的行，不再用系统的多选列表框。
  // 原来那个 <select multiple> 要点一下选中、按住 Ctrl 才能多选，鼠标划过还会留下一条
  // 深色高亮 —— 老师看到的就是一个「灰盒子，点一下题目就少了一半」。
  // 勾选框的好处是：能多选、看得见选了哪几个、取消就是再点一下。
  function tagChoice(id, text, checked, tag) {
    const row = node("label", "library-tag-choice");
    const box = node("input", "library-tag-choice-box");
    box.type = "checkbox";
    box.value = id;
    box.checked = Boolean(checked);
    row.append(box);
    // 1.25.93：标签前面加一颗彩色圆点 —— 跟教材目录、标签管理、标签选择窗口里那颗是
    // 同一个色、同一个样子。筛选用的是同一批标签，不该又是一个长相。
    if (tag) {
      const dot = node("span", "library-tag-choice-dot");
      const color = workspace.tagColor(tag, tagCatalogue.tags || directory.tags || []);
      if (color) { dot.style.setProperty("--tag-color", color); row.append(dot); }
    }
    row.append(node("span", "library-tag-choice-name", text));
    return row;
  }

  // 1.25.93：筛选框里那一颗标签要显示自己的颜色，得先找到这颗标签。
  function knownTag(id) {
    const key = String(id);
    return (tagCatalogue.tags || []).find(tag => String(tag.id) === key)
      || (directory.tags || []).find(tag => String(tag.id) === key) || null;
  }

  function selectedTagIds() {
    return [...ui.tagSelect.querySelectorAll('input[type="checkbox"]:checked')]
      .map((box) => box.value).filter(Boolean);
  }

  function renderTagFilter(tags) {
    // 题库里打过正式标签就一直有这张卡；当前筛选下筛不到标签了，
    // 那是「这里没有」的问题，不是「这一维不存在」—— 用一行说明讲清楚，不收卡片。
    ui.tagBox.hidden = !(tags.length || Number(state.presence?.tags)
      || state.tagAll || state.tagAny || state.tagNot || state.tag);
    if (ui.tagBox.hidden) return;
    const selected = String(state.tagMode === "not" ? state.tagNot : state.tagMode === "any" ? state.tagAny : state.tagAll).split(",").filter(Boolean);
    // 勾一个标签就要重新读一次题库，列表跟着重建；不记住滚动位置的话，
    // 勾到列表靠下的标签就会跳回顶部，再想勾旁边那个又得往下翻一次。
    const scrollTop = ui.tagSelect.scrollTop;
    // 用键盘勾选的人，重建列表后焦点会掉回页面顶部；记住是哪一个，建完再还回去。
    const focused = ui.tagSelect.contains(document.activeElement) ? document.activeElement.value : null;
    ui.tagSelect.replaceChildren();
    if (!tags.length && !selected.length && !state.tag) {
      ui.tagSelect.append(node("p", "library-tag-empty", "当前筛选下没有可用的标签"));
    }
    const shown = new Set();
    tags.forEach((item) => {
      shown.add(item.id);
      ui.tagSelect.append(tagChoice(item.id, `${item.tag}（${item.count}）`, selected.includes(item.id), knownTag(item.id)));
    });
    // 筛到 0 道题时，可选列表里一个标签都不剩，但老师手上那几个还得看得见、还得能取消。
    // 显示标签的名字；名字也查不到（标签被删了）才退回编号，并且说清这是什么。
    selected.forEach((id) => {
      if (shown.has(id)) return;
      const known = state.selectedTagNames?.[id];
      ui.tagSelect.append(tagChoice(id, known || `标签已被删除 · ${id.slice(0, 8)}`, true));
    });
    if (state.tag) ui.tagSelect.append(tagChoice("", state.tag, true));
    ui.tagSelect.scrollTop = scrollTop;
    if (focused !== null) {
      const again = [...ui.tagSelect.querySelectorAll('input[type="checkbox"]')]
        .find((box) => box.value === focused);
      if (again) again.focus({ preventScroll: true });
    }
    const mode = $("tagMatchMode"); if (mode) mode.value = state.tagMode;
    renderSavedTagFilters();
  }

  function savedTagFilters() {
    try { const values = JSON.parse(localStorage.getItem("qb-library-saved-tag-filters") || "[]"); return Array.isArray(values) ? values.filter((item) => item && typeof item.name === "string" && item.filter) : []; }
    catch (_) { return []; }
  }
  function renderSavedTagFilters() {
    const box = $("tagSavedFilterBox"), select = $("tagSavedFilterSelect"); if (!box || !select) return;
    const saved = savedTagFilters(); box.hidden = ui.tagBox.hidden;
    const current = select.value; select.replaceChildren(new Option("选择一条", ""));
    saved.forEach((item, index) => select.add(new Option(item.name, String(index))));
    if (saved.some((_item, index) => String(index) === current)) select.value = current;
    $("deleteTagFilter").disabled = !select.value;
  }
  function currentTagFilter() {
    return { mode: state.tagMode, all: state.tagAll, any: state.tagAny, not: state.tagNot, legacy: state.tag };
  }
  function applySavedTagFilter(filter) {
    state.tagMode = filter.mode || "all"; state.tagAll = filter.all || ""; state.tagAny = filter.any || "";
    state.tagNot = filter.not || ""; state.tag = filter.legacy || "";
    state.untaggedKnowledge = false; state.tagReview = false; syncUrl(); load();
  }

  // 1.25.96：「还有活没干」这块面板摆在哪儿。抽成纯函数，好单测。
  // 1.26.47 改了摆法：面板是落在按钮**下方**的，横向跟按钮重叠不碍事，
  // 所以不再「贴按钮右缘往左铺」。老规矩在宽屏上会把面板甩到屏幕另一头，
  // 离按钮老远 —— 老师报的「它那个出来的那个界面会在最右边」就是这个毛病。
  // 现在的规矩只有两条：
  //   ① 左缘对齐按钮左缘，面板整个压在按钮正下方；
  //   ② 面板整个不许跑出屏幕：左缘不小于 margin，右缘不大于视口右缘减 margin。
  // 视口比面板本身还窄时，面板按视口收窄，贴着屏幕左缘放。
  function todoPanelPlacement(anchorLeft, panelWidth, viewportWidth, margin = 16) {
    const width = Math.min(panelWidth, Math.max(0, viewportWidth - margin * 2));
    // maxLeft 天然不小于 margin（视口比面板还窄时就是 margin 本身），
    // 所以左缘永远不小于 margin —— 不用再单独兜一次。
    const maxLeft = Math.max(margin, viewportWidth - margin - width);
    // 先把左缘夹在 [margin, maxLeft] 里，再跟按钮左缘取近 —— 按钮靠右时面板跟着靠右，
    // 但绝不顶出屏幕。
    const left = Math.min(Math.max(anchorLeft, margin), maxLeft);
    return { left: Math.round(left), width };
  }

  // 面板改成 fixed 定位（见 library.css 里 1.25.96 那段注释），位置得自己算。
  // 算完还要保证它整个落在屏幕里：底边超出视口就往上挪；按钮滚出视野就整个藏起来，
  // 不留一块悬在屏幕中间的空壳。
  function placeTodoPanel() {
    bindTodoPanel();
    const menu = ui.todos?.querySelector(".library-todo-menu");
    const body = document.querySelector(".library-todo-body");
    if (!menu || !body) return;
    if (!menu.open) { body.hidden = true; return; }
    const anchor = menu.getBoundingClientRect();
    // clientWidth 是不含竖滚动条的那部分宽度 —— 面板是 fixed 定位，它的可用宽度
    // 也按这个算。拿 innerWidth（含滚动条）去算，面板右边会多出十几像素。
    const viewportW = document.documentElement.clientWidth || window.innerWidth;
    const viewportH = window.innerHeight;
    const margin = 16;
    if (anchor.bottom < 0 || anchor.top > viewportH) { body.hidden = true; return; }
    body.hidden = false;
    const width = body.offsetWidth || Math.min(560, viewportW - margin * 2);
    const place = todoPanelPlacement(anchor.left, width, viewportW, margin);
    let top = anchor.bottom + 8;
    const maxTop = viewportH - margin - body.offsetHeight;
    if (top > maxTop) top = Math.max(margin, maxTop);
    body.style.left = place.left + "px";
    body.style.top = Math.round(top) + "px";
  }

  // 窗口大小变了、页面滚了，按钮的位置跟着变，面板得跟着重摆。
  // 监听等第一次摆位置时才挂 —— 一上来就挂，别的脚本把这一段单独拎出来跑时
  // 会被一个不存在的 window.addEventListener 绊倒。
  let todoPanelSync = 0;
  let todoPanelBound = false;
  function bindTodoPanel() {
    if (todoPanelBound) return;
    if (typeof window.addEventListener !== "function") return;
    todoPanelBound = true;
    window.addEventListener("resize", syncTodoPanel);
    window.addEventListener("scroll", syncTodoPanel, { passive: true });
  }
  function syncTodoPanel() {
    if (todoPanelSync) return;
    todoPanelSync = window.requestAnimationFrame(() => { todoPanelSync = 0; placeTodoPanel(); });
  }

  // 1.25.20：三样「还有活没干」合成一处，跟着题目列表那一行走，筛选行只留来源和更多筛选。
  function renderTodos() {
    const box = ui.todos;
    box.replaceChildren();
    // 1.25.96：上一轮的面板挂在 .library-workspace 上（不跟着 box 一起清），
    // 这里先收掉，别在页面上攒一叠看不见的空壳。
    for (const stale of document.querySelectorAll(".library-todo-body")) stale.remove();
    const missingCount = Number(state.tagWork?.untagged_knowledge) || 0;
    const readyCount = Number(state.tagWork?.untagged_ready) || 0;
    const answerCount = Number(state.tagWork?.missing_answer) || 0;
    const queuedTags = Number(state.tagWork?.queued_tags) || 0;
    const queuedAnswers = Number(state.tagWork?.queued_answers) || 0;
    const reviewCounts = tagReviewCounts();
    const pendingCount = reviewCounts.total;
    const legacyCount = reviewCounts.legacy;
    const suggestionCount = reviewCounts.suggestions;
    const actionableCount = Number(state.tagWork?.pending_actionable) || 0;
    const outdatedCount = Number(state.tagWork?.outdated_suggestions) || 0;
    const apiReady = state.ai.mode === "api" && state.ai.api_ready === true;
    const tagsEnabled = state.features.knowledge_tags === true;
    // 1.25.23：原来只有一组 batchActions，五颗按钮平铺在一列里。老师说这些按钮
    // 「无非分成两类，一个处理答案，一个处理标签」—— 是的，按"它动的是什么"分开才
    // 看得出差别，因为平铺时「补齐缺的参考答案」和「补齐缺的知识点标签」长得一样，
    // 而「只处理当前这批 · 807 题」根本看不出它动的是标签。
    const tagActions = [];      // 标签这一类：两个筛选 + 两个 AI 动作
    const answerActions = [];   // 答案这一类：一个 AI 动作
    const quickActions = [];

    // 待办入口和题型其实是同一种东西：点了就把列表筛一遍。它们以前挂着放大镜图标，
    // 一眼像「去搜索」，和下面那排纯文字的题型对不上，一屏里出现三种筛选长相。
    // 图标去掉，改成和题型同一套文字筛选；字号小一点、数字淡一点，别抢题面。
    if (pendingCount || state.tagReview) {
      const pending = iconButton("button", `button button-quiet button-small library-tool-action${state.tagReview ? " active" : ""}`,
        `${tagReviewLabel(reviewCounts)} · ${pendingCount} 题`);
      // 这个数字原来把「现在就能采纳」和「旧版遗留、对不上现在的标签库」混在一起，
      // 看上去是一堆待办，点进去却几乎一步都走不了。分开说清楚，数目才不作假。
      // 1.26.46：旧标签从留底接回来以后，这一栏里多了一种「旧标签待核对」——
      // 它不是 AI 建议，处理办法也不同（确认，不是采纳），所以名字和说明都要分开说。
      pending.title = suggestionCount && legacyCount
        ? `这 ${pendingCount} 道题在等你核对：${suggestionCount} 道有 AI 建议要采纳，`
          + `${legacyCount} 道是旧标签待确认。`
        : legacyCount
          ? `这 ${legacyCount} 道题的旧标签等你确认 —— 以前 AI 打过、后来锁起来的，`
            + `确认之后才算正式标签，才会进筛选结果。这一步不调用 AI，也不消耗额度。`
          : outdatedCount
            ? `这 ${pendingCount} 道题有 AI 建议，其中 ${actionableCount} 道现在就能采纳。`
              + `另外 ${outdatedCount} 道对不上现在的标签库，或者题目后来改过标签，需要重新生成才能采纳。`
            : `这 ${pendingCount} 道题有 AI 建议等你核对，采纳之后才会真的贴到题目上。`;
      pending.setAttribute("aria-pressed", String(state.tagReview));
      pending.addEventListener("click", () => { state.tagReview = !state.tagReview; syncUrl(); load(); });
      quickActions.push(pending);
      // 1.25.78："处理完自动跳下一条"开关在 activeFilters 那一行画，不藏在
      // libraryTodos 下拉里，老师不用展开就能看见。
    }
    if (missingCount || state.untaggedKnowledge) {
      const untagged = iconButton("button", `button button-quiet button-small library-tool-action${state.untaggedKnowledge ? " active" : ""}`,
        `未标知识点 · ${missingCount} 题`);
      untagged.title = `整个题库里还没打上正式知识点标签的 ${missingCount} 道题。点一下只看这些题。`;
      untagged.setAttribute("aria-pressed", String(state.untaggedKnowledge));
      untagged.addEventListener("click", () => { state.untaggedKnowledge = !state.untaggedKnowledge; syncUrl(); load(); });
      quickActions.push(untagged);
      // 1.25.54：贴着这个小按钮进「逐题贴」流水线 —— 先让标签库有内容，再谈目录怎么翻。
      if (missingCount && tagsEnabled) {
        const flow = node("button", "button button-small library-tool-action tag-flow-start", "逐题贴");
        flow.type = "button";
        flow.title = `一次只显示一道题：输入标签名、回车贴上，自动跳到下一题；空格跳过。`
          + `整个题库还有 ${missingCount} 道题没标知识点。`;
        flow.addEventListener("click", () => void openTagFlow());
        quickActions.push(flow);
      }
    }

    if (tagsEnabled) {
      // 按钮名先说「做什么、对谁做」，范围和代价放进悬停说明。
      // 原来两个按钮名用的是内部说法（全库 / 当前筛选这类词），看不出两条差在哪；
      // 而两个题数只差 3，光看数字更看不出来。
      //
      // 题数必须写「点下去真会排上的那一批」，不能写「还没打标签的全部」。
      // 已经在等或在跑建议的题也算没打标签，但点下去一道也排不上 ——
      // 按钮写着 805、点完什么都没发生，比不给反馈更糟。
      const tags = iconButton("button", "button button-quiet button-small library-tool-action",
        `补齐缺的知识点标签 · ${readyCount} 题`, "plus");
      tags.dataset.disabledInSelectedView = String(!apiReady || readyCount === 0);
      // 排队时要改名的只有被点的那个，靠这个标记认。名字里带着题数、重画后会变，
      // 按钮节点本身也会被换掉，只有它是渲染时就写死的。
      tags.dataset.queueAction = "tags";
      // 1.25.23：标了 data-cost 的按钮，界面上会多一枚「AI」小标 —— 花钱这件事写在
      // 按钮自己身上，而不是只写在面板顶上那一行说明里（说明只写一次，扫过去容易漏）。
      tags.dataset.cost = "ai";
      tags.title = !apiReady
        ? "需要先到「设置 → API 配置」里配置并测试通过。"
        : readyCount
          ? `整个题库里还没生成过标签建议的题，共 ${readyCount} 道。点一次让 AI 全部生成，不受上面的筛选影响。`
            + "已经在等或在生成的、以及已经等你核对的，不会重复排队。"
            + "每道题调用一次 AI，会消耗额度。生成的标签只是建议，要你逐条核对确认后才贴到题目上。"
          : `题库里 ${missingCount} 道题还没有正式知识点标签，但每一道都已经在等、在生成，或已有建议等你核对，`
            + "现在没有需要新排队的。看完上面的待核对入口，或等 AI 做完再看。";
      tags.addEventListener("click", () => {
        if (!readyCount) { toast("现在没有需要新排队的题。", ""); return; }
        confirmBulkTags(readyCount, missingCount);
      });
      tagActions.push(tags);
      const current = iconButton("button", "button button-quiet button-small library-tool-action",
        `只处理当前这批 · ${Number(state.total) || 0} 题`, "plus");
      // 1.25.21：原来只写「每道题调用一次 AI，会消耗额度」。没筛任何东西时这一下就是
      // 807 次调用 —— 代价没写成数字，看着像个小动作。把次数直接说出来。
      current.title = apiReady
        ? `只处理你现在筛选出来的这 ${Number(state.total) || 0} 道题，包括还没加载到屏幕上的。`
          + `点下去会调用 AI ${Number(state.total) || 0} 次（每道题一次），会消耗额度。`
          + "想补整个题库里还没提过建议的题，请用上面那条，那条只排真正没排过队的。"
          + "生成的标签只是建议，要你逐条核对确认后才贴到题目上。"
        : "需要先到「设置 → API 配置」里配置并测试通过。";
      current.dataset.disabledInSelectedView = String(!apiReady || Number(state.total) === 0);
      current.dataset.queueAction = "tags-current";
      current.dataset.cost = "ai";
      current.addEventListener("click", async () => {
        const count = Number(state.total) || 0;
        const filters = currentFilterPayload();
        if (!count) { toast("当前筛选没有题目。", "error"); return; }
        const confirmed = await confirmDialog({
          title: `给当前这批 ${count} 道题生成标签建议？`,
          text: `只处理当前筛选出来的 ${count} 道题，包括还没显示在屏幕上的；想补整个题库请用上面那条。`
            + `这一次会调用 AI ${count} 次（每道题一次），会消耗额度。生成的标签只是建议，不会直接贴到题目上。`
            + "开始之后再改筛选，也不会扩大这次的范围。",
          ok: "开始生成"
        });
        if (confirmed) queueJobs("tags", { scope: "current_filter", filters }, "tags-current", count);
      });
      tagActions.push(current);
    }
    if (state.features.ai_answer) {
      const answers = iconButton("button", "button button-quiet button-small library-tool-action",
        `补齐缺的参考答案 · ${answerCount} 题`, "plus");
      answers.dataset.disabledInSelectedView = String(!apiReady || answerCount === 0);
      answers.dataset.queueAction = "answer";
      answers.dataset.cost = "ai";
      answers.title = !apiReady
        ? "需要先到「设置 → API 配置」里配置并测试通过。"
        : answerCount
          ? `原卷里没有答案、也没有 AI 参考答案的题，共 ${answerCount} 道。点一次让 AI 全部补上，不受上面的筛选影响。`
            + "每道题调用一次 AI，会消耗额度。生成的答案标着「AI 参考 · 未核对」，和原卷答案分开存放。"
          : "题库里每一道题都已经有答案或 AI 参考答案了，不用再补。";
      answers.addEventListener("click", () => {
        if (!answerCount) { toast("题库里的答案已经齐了。", ""); return; }
        confirmBulkAnswers(answerCount);
      });
      answerActions.push(answers);
    }
    // 1.25.20：两个筛选入口（建议待核对、没打标签）和三个 AI 动作（补标签、补当前
    // 这批、补答案）合成一处。它们本来就是同一件事——「还有活没干」，只是原来分在
    // 筛选行和批量行两处、两种长相，没有一样写着「让 AI 提标签建议」，老师因此以为
    // 这个功能不存在。筛选行现在只剩「来源」和「更多筛选」。
    //
    // 折叠起来的东西要让人看得见里面有什么，所以名字上直接把三样都数出来。
    // 「要不要花钱」从名字里挪走 —— 那是警告，不是动作，挤在名字里只会让人认不出
    // 这是干什么的；挪到展开后的第一行和每颗按钮的悬停说明里。
    if (!quickActions.length && !tagActions.length && !answerActions.length) {
      box.replaceChildren(); box.hidden = true; return;
    }
    box.hidden = false;
    const menu = node("details", "library-todo-menu");
    menu.open = todoMenuOpen;
    const working = queuedTags + queuedAnswers;
    if (working) menu.dataset.working = "true";
    const summary = node("summary", "library-todo-summary");
    // 1.25.44：三个数字原来是「440 等你核对 · 804 没知识点 · 539 没答案」。440 本来
    // 就包含在 804 里，并排写出来像 1783 件事。现在只说两个数，把「其中多少有建议」
    // 放在括号里，一眼看出是同一批活。
    const bits = [];
    // 1.26.46：括号里原来写「N 题有 AI 建议」，用的却是一个把旧标签也算进去的数。
    // 现在分开报，括号里就照实写：有 AI 建议的说建议，有旧标签的说旧标签。
    const reviewParts = [];
    if (suggestionCount) reviewParts.push(`${suggestionCount} 题有 AI 建议`);
    if (legacyCount) reviewParts.push(`${legacyCount} 题旧标签待核对`);
    if (missingCount) bits.push(reviewParts.length
      ? `${missingCount} 题没知识点（${reviewParts.join("、")}）`
      : `${missingCount} 题没知识点`);
    // 1.25.26：没开「AI 参考答案」时，面板里根本没有处理答案的入口。折叠条上先把
    // 「1 题没答案」写出来，点开却找不到任何能处理它的地方 —— 等于把老师引到死路。
    // 有入口才报这个数。
    if (answerCount && answerActions.length) bits.push(`${answerCount} 题没答案`);
    const paidActions = tagActions.length + answerActions.length;
    // 「没入库答案」按全库算。原来取的是当前筛选下的数，再去减全库的数，
    // 两个口径混着减，负数就是这么来的（出现过「其中 -37 题已有 AI 初稿」）。
    const noAnswerTotal = Number(state.tagWork?.missing_answer_total) || 0;
    const aiDraftAnswers = Number(state.tagWork?.ai_draft_answers) || 0;
    summary.append(node("span", "library-todo-lead", working ? "AI 正在处理" : "还有活没干"));
    summary.append(node("span", "library-todo-bits", bits.join(" · ")));
    if (working) summary.append(node("span", "library-batch-live", `处理中 ${working} 道`));
    summary.title = working
      ? `AI 正在逐题处理，还剩 ${working} 道。做完会自动显示，不用一直点着看。`
      : `点开看：${bits.join("；")}。`
        // 只有一栏时别提「分了两栏」：屏幕上并没有第二栏。
        + (answerActions.length ? "按「标签」和「答案」分了两栏；" : "")
        + (pendingCount && actionableCount
          ? `AI 建议里 ${actionableCount} 题现在就能采纳${outdatedCount ? `，另 ${outdatedCount} 题对不上当前标签库、要重新生成` : ""}；`
          : "")
        + (noAnswerTotal && answerActions.length
          ? `题库里没有入库答案的一共 ${noAnswerTotal} 题（全题库的数，不受筛选影响），`
            + `其中 ${aiDraftAnswers} 题已经有 AI 初稿、可以先保存下来；`
            + `剩下 ${answerCount} 题连 AI 初稿都没有，才需要让 AI 补。`
          : "")
        + (paidActions
          ? "没带「AI」标记的只筛一遍、不花钱，带「AI」的会让 AI 逐题处理、消耗额度。"
          : "这里只有筛选，点一下只是把题库筛一遍，不花钱，也不会调用任何服务。");
    menu.append(summary);

    const body = node("div", "library-todo-body");
    // 1.25.23：按「它动的是什么」分成两栏 —— 标签一栏、答案一栏。老师原话是这些
    // 按钮「无非分成两类，一个处理答案，一个处理标签」。平铺时确实看不出：
    // 「补齐缺的参考答案」和「补齐缺的知识点标签」长得一模一样，
    // 而「只处理当前这批 · 807 题」根本看不出它动的是标签。
    //
    // 每栏内部仍然是筛选在前、AI 在后 —— 先看不花钱的，再看要花钱的。
    // 筛选组挂自己的 class，不挂 library-tool-actions：applyBatchButtonState 按那个
    // class 圈按钮，挂了它，AI 一登记这两个免费的筛选就会跟着变灰（1.25.21 的毛病）。
    body.append(node("p", "library-todo-note", paidActions
      ? (apiReady
        ? "没带「AI」标记的只是筛一遍，不花钱；带「AI」的会让 AI 逐题处理，每题消耗一次额度。"
          + "标签只是建议，要你逐条核对确认后才贴到题目上。"
        : "到「设置 → API 配置」里配置并测试通过，才能用带「AI」标记的那几项。")
      // 面板里一颗花钱的按钮都没有时，不必讲额度：这里点的每一下都只是筛选。
      : "这里只有筛选，点一下只是把题库筛一遍，不花钱，也不会调用任何服务。"));
    // 排队中、以及「还在处理多少道」都写在这一行，正对着下面两栏。
    // 用户盯着按钮时一眼就能看见；只靠一闪而过的提示条必然会被错过。
    const stateLine = node("p", "library-batch-state");
    // 排队中这一行也要占住，而且必须能扛住重画：登记途中界面会重画，
    // 这一行每次都是新节点，所以排队文案要能按需重填，不能抱着旧节点不放。
    stateLine.dataset.tone = "working";
    stateLine.hidden = queueBusy ? false : !working;
    stateLine.textContent = queueBusy ? queueingText(queueCount, 0) : workingSummary(queuedTags, queuedAnswers);
    if (queueBusy) stateLine.dataset.queueing = "true"; else delete stateLine.dataset.queueing;
    body.append(stateLine);

    const cols = node("div", "library-todo-cols");
    // 只有标签这一栏有东西时（比如没开答案功能），别留一整列空白。
    if (!answerActions.length) cols.classList.add("library-todo-cols-solo");
    const column = (title, groups) => {
      const col = node("div", "library-todo-col");
      col.append(node("h4", "library-todo-col-title", title));
      const items = node("div", "library-todo-col-items");
      // 1.25.26：某一类没有东西时，上面传下来的是 null。这里以前直接读 group.children，
      // 于是「知识点标签」功能关着、而题库里又有没打标签的题时（默认就是这个状态），
      // 整个题库页白屏，只剩一行英文报错。没有东西可放就跳过，不要拿 null 当节点用。
      for (const group of groups) if (group && group.children.length) items.append(group);
      col.append(items);
      return col;
    };
    const freeGroup = () => {
      const g = node("div", "library-todo-look");
      g.append(...quickActions);
      return g;
    };
    const paidGroup = (actions) => {
      const g = node("div", "library-tool-actions");
      g.append(...actions);
      return g;
    };
    cols.append(column("标签", [
      quickActions.length ? freeGroup() : null,
      tagActions.length ? paidGroup(tagActions) : null,
    ].filter(Boolean)));
    if (answerActions.length) {
      cols.append(column("答案", [paidGroup(answerActions)]));
    }
    body.append(cols);
    // 1.25.96：面板不再挂在 details 里面。挂在里面有两个毛病：它跟着吸顶条
    // （.library-bulk，层级 20）走，永远压在筛选行（21）底下，「更多筛选」一展开
    // 就盖住它；而且 details 关掉时没法单独控制它显不显示。
    // 现在挂到 .library-workspace 下（那里 z-index 是 auto，不建层叠上下文），
    // 用 fixed 定位，位置自己算（见 todoPanelLeft / placeTodoPanel）。
    const host = document.querySelector(".library-workspace") || document.body;
    host.append(body);
    body.hidden = !menu.open;
    menu.addEventListener("toggle", () => {
      todoMenuOpen = menu.open;
      body.hidden = !menu.open;
      if (menu.open) placeTodoPanel();
    });
    box.append(menu);
    if (menu.open) placeTodoPanel();
  }

  function currentFilterPayload() {
    return { q: state.q.trim(), document: state.document, type: state.type, review: state.review,
      answer: state.answer, tag: state.tag, tag_all: state.tagAll, tag_any: state.tagAny, tag_not: state.tagNot,
      tag_mode: state.tagMode, untagged_knowledge: state.untaggedKnowledge ? "true" : "",
      tag_review: state.tagReview ? "true" : "" };
  }

  function workingSummary(queuedTags, queuedAnswers) {
    const parts = [];
    if (queuedTags) parts.push(`知识点标签 ${queuedTags} 道`);
    if (queuedAnswers) parts.push(`参考答案 ${queuedAnswers} 道`);
    return `AI 正在处理：${parts.join("、")}。它一道一道做，做完自动显示，可以关掉这个面板去做别的。`;
  }

  // 整库排队是逐题登记，题多时后端要忙十几秒。原来这段时间按钮不禁用、
  // 不变样、也没有任何提示，屏幕上一动不动，看着就像卡死。
  // 所以点下去的第一件事就是让按钮本身说「我在动」，并把已等秒数打出来。
  let queueTick = null;
  let queueStartedAt = 0;

  function queueingText(count, spent) {
    const tail = spent ? `，已等 ${spent} 秒` : "";
    return count
      ? `正在登记 ${count} 道题${tail}。软件要一道一道记下来，题越多等得越久，这期间别重复点。`
      : `正在登记${tail}。软件要一道一道记下来，题越多等得越久，这期间别重复点。`;
  }

  function beginQueueFeedback(action, count) {
    queueStartedAt = Date.now();
    // 按钮长什么样交给 applyBatchButtonState：重画多少次都会重新写上，
    // 不用在这里单独照顾「刚才被点的那个节点」—— 它随时会被换掉。
    queueBusy = true;
    queueAction = action || "";
    applyBatchButtonState();
    queueCount = count;
    const tick = () => {
      const spent = Math.round((Date.now() - queueStartedAt) / 1000);
      // 每秒都重新找这一行：登记途中界面会重画，按住开始时那个节点，
      // 等于对着已经不在页面上的元素写字，写了也没人看得见。
      const stateLine = document.querySelector(".library-batch-state");
      if (stateLine) {
        stateLine.hidden = false;
        stateLine.dataset.tone = "working";
        stateLine.dataset.queueing = "true";
        stateLine.textContent = queueingText(count, spent);
      }
      setStatus(count ? `正在排队 ${count} 道题…` : "正在排队…", "working");
    };
    tick();
    window.clearInterval(queueTick);
    queueTick = window.setInterval(tick, 1000);
    return () => {
      window.clearInterval(queueTick);
      queueTick = null;
      queueBusy = false;
      queueAction = "";
      queueCount = 0;
      // 还原也走同一条路：现在页面上不管是哪一个按钮节点，都会被改回它自己的名字。
      applyBatchButtonState();
      // 刚才写的是「正在登记…」。登记已经结束了，留着会说谎；
      // 紧接着的刷新会把它换成真实的「AI 正在处理：还有多少道」。
      const stateLine = document.querySelector(".library-batch-state");
      if (stateLine && stateLine.dataset.queueing === "true") {
        delete stateLine.dataset.queueing;
        stateLine.hidden = true;
      }
    };
  }

  function confirmBulkTags(count, untaggedTotal) {
    confirmDialog({
      title: `给整个题库的 ${count} 道题生成标签建议？`,
      text: `这 ${count} 道题还没有生成过标签建议，现在一起交给 AI。`
        + (untaggedTotal > count
          ? `题库里一共 ${untaggedTotal} 道题还没有正式知识点标签，其余的已经在等、在生成，或已有建议等你核对，不会重复排队。`
          : "")
        + "每道题调用一次 AI，会消耗额度。生成的标签只是建议，不会直接贴到题目上，要你逐条核对。"
        + "登记时要一道一道写进去，点下去后按钮会立刻变成「正在排队…」，几十秒内不会白等。",
      ok: "开始生成"
    }).then((confirmed) => { if (confirmed) queueJobs("tags", { missing: true }, "tags", count); });
  }

  function confirmBulkAnswers(count) {
    confirmDialog({
      title: `给整个题库里 ${count} 道缺答案的题生成 AI 参考答案？`,
      text: `这 ${count} 道题原卷里没有答案，也没有 AI 参考答案，现在一起交给 AI。`
        + "每道题调用一次 AI，会消耗额度。生成的答案标着「AI 参考 · 未核对」，和原卷答案分开存放。"
        + "登记时要一道一道写进去，点下去后按钮会立刻变成「正在排队…」，几十秒内不会白等。",
      ok: "开始生成"
    }).then((confirmed) => { if (confirmed) queueJobs("answer", { missing: true }, "answer", count); });
  }

  async function queueJobs(kind, target, action, count = 0) {
    const stop = beginQueueFeedback(action, count);
    try {
      const configurationResponse = await fetch("/api/settings/library-ai", { cache: "no-store" });
      const configuration = await configurationResponse.json();
      if (!configurationResponse.ok || configuration.mode !== "api" || configuration.api_ready !== true) throw new Error("请到“设置 → API 配置”配置并测试答题 API 后再生成。");
      const response = await fetch("/api/library/jobs", {
        method: "POST", headers: { "Content-Type": "application/json", "X-QB-Request": "1" },
        body: JSON.stringify({ kind, ...target, api_only: true })
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || "没能排上队");
      const what = kind === "tags" ? "生成 AI 标签建议" : "做 AI 参考答案";
      const skipped = body.skipped ? `；${body.skipped} 道已有结果或当前不能生成` : "";
      toast(body.queued ? `已排队${what}：${body.queued} 道题，做好会自动显示${skipped}`
        : `没有需要${what}的题${skipped}`, body.queued ? "success" : "");
      setStatus(body.queued ? `已排队 ${body.queued} 道${kind === "tags" ? "题的标签建议" : "题的 AI 参考答案"}，做好后自动显示。` : "没有需要处理的题。", body.queued ? "success" : "");
      stop();
      load({ quiet: true });
    } catch (error) {
      stop();
      toast(`${error.message || "没能排上队"} 请到“设置 → API 配置”检查服务商、密钥和模型。`, "error");
      setStatus("没能排上队。", "error");
    }
  }

  // 只在题库里有 AI 审核入库的题时出现：可以只看人工核对过的，或把 AI 审核的挑出来抽查。
  // 同上，看的是题库里有没有（state.presence），不是当前筛选下还剩几道。
  function renderReviewFilters(reviews) {
    const box = $("reviewFilters");
    const ai = Number(reviews.ai) || 0;
    const human = Number(reviews.human) || 0;
    box.hidden = !Number(state.presence?.review_ai) && !state.review;
    box.replaceChildren();
    if (box.hidden) return;
    [["", "全部", ai + human], ["human", "人工核对", human], ["ai", "AI 审核", ai]].forEach(([key, label, count]) => {
      const button = node("button", `draft-filter${state.review === key ? " active" : ""}`);
      button.append(node("span", "", label), node("span", "count", count));
      button.type = "button";
      button.setAttribute("aria-pressed", String(state.review === key));
      if (key === "ai") button.title = "AI 助手审核后入库、还没人工核对的题";
      // 和题型、答案两档一致：当前筛选下一道都没有的那档置灰，但仍看得见。
      if (!count && state.review !== key) {
        button.dataset.emptyFacet = "1";
        button.title = `当前筛选下没有「${label}」的题`;
      }
      button.addEventListener("click", () => { state.review = key; syncUrl(); load(); });
      box.append(button);
    });
  }

  // 时间戳显示：坏的就说“时间未知”，不把 "Invalid Date" 甩给老师。
  function formatStamp(value) {
    if (!value) return "时间未知";
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return "时间未知";
    return date.toLocaleString("zh-CN", { hour12: false });
  }

  function formatDate(value) {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? "" : date.toLocaleDateString("zh-CN");
  }

  let questionViewer = null;
  function questionViewerNavigation(item) {
    const selected = state.view === "selected", items = (selected ? visibleItems() : state.items).slice();
    const index = items.findIndex(value => value.id === item.id);
    if (index < 0) return null;
    const query = new URLSearchParams(state.resultQuery || libraryQuery().toString());
    query.delete("limit"); query.delete("offset");
    const view = state.view, generation = state.resultGeneration || 0;
    const basket = selected ? JSON.stringify(state.basket) : "";
    const total = selected ? items.length : Math.max(items.length, Number(state.total) || 0);
    const stillCurrent = () => state.view === view && (state.resultGeneration || 0) === generation
      && (!selected || JSON.stringify(state.basket) === basket);
    const assertCurrent = signal => {
      if (signal?.aborted) throw new Error("读取下一题已停止");
      if (!stillCurrent()) throw new Error("题库结果已更新，请返回题库重新打开后继续看题。");
    };
    return { index, total,
      note: selected && state.basket.length > items.length ? `已选 ${state.basket.length} 题，其中 ${state.basket.length - items.length} 题暂不可查看；按可用题目浏览。` : "",
      async load(position, { signal } = {}) {
        assertCurrent(signal);
        if (!Number.isInteger(position) || position < 0 || position >= total) throw new Error("已到当前结果的边界");
        if (position >= items.length) {
          const next = new URLSearchParams(query); next.set("limit", "40"); next.set("offset", String(items.length));
          const response = await fetch(`/api/library?${next}`, { cache: "no-store", signal });
          const body = await response.json();
          assertCurrent(signal);
          if (!response.ok) throw new Error(body.error || "下一页题目读取失败，请重试。");
          if (!Array.isArray(body.items) || !body.items.length || !Number.isInteger(body.total) || body.total !== total
              || items.length + body.items.length > total
              || body.items.some(value => !value?.id || items.some(known => known.id === value.id))
              || new Set(body.items.map(value => value.id)).size !== body.items.length) {
            throw new Error("题库结果已有变化或返回不完整，请返回题库刷新后继续。");
          }
          items.push(...body.items);
        }
        assertCurrent(signal);
        if (!items[position]) throw new Error("下一题暂未返回，请重试。");
        return { item: items[position], index: position, total };
      }
    };
  }
  function openQuestionViewer(item, returnFocus) {
    if (!questionViewer) questionViewer = window.LibraryQuestionViewer.create({ node, QB, solutions });
    return questionViewer.open(item, { returnFocus, navigation: questionViewerNavigation(item),
      returnFocusResolver: () => document.getElementById(`q-${item.id}`)?.querySelector(".library-full-button") });
  }
  // 收侧栏的小按钮就长在侧栏右边那道缝上（.rail-collapse），抽屉里不再放一份。
  const focusToggle = window.LibraryQuestionViewer.mountFocus({ button: $("libraryRailToggle") });

  // 题卡的「更多」是原生 <details>：点开以后，点页面别处 —— 包括一大片空白 ——
  // 它不会自己收起来，只能再点一次「更多」。这里补上：点外面关、Esc 关、
  // 开一个就把别的收起来。三条规则加在一起八行，比重写成一个自绘菜单划算得多。
  function closeOtherCardMenus(except) {
    for (const node of document.querySelectorAll(".library-card-more[open]")) if (node !== except) node.open = false;
  }
  document.addEventListener("pointerdown", (event) => {
    const open = document.querySelector(".library-card-more[open]");
    if (open && !open.contains(event.target)) open.open = false;
  });
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    const open = document.querySelector(".library-card-more[open]");
    if (!open) return;
    // 顺序要紧：先把焦点挪到「更多」上，再收菜单。反过来的话，刚才被 Tab 进去的那个
    // 按钮会在收起来之后变成隐藏元素，浏览器要等到布局处理完才把焦点甩回 body ——
    // 那一步在我们 focus() 之后才发生，键盘用户就整个找不到位置了。
    const summary = open.querySelector("summary");
    summary?.focus({ preventScroll: true });
    open.open = false;
    // 还有一层：题库在后台刷新（题卡重画、筛选下拉重新灌数据）会在几十毫秒到一秒多
    // 之后把焦点整个甩回 body，而且没人调 blur()、元素也好好地在那儿 —— 浏览器只是
    // 把「焦点在哪儿」重置了。那一下用户看不见，键盘用户感觉得到：按完 Esc 一看，
    // 焦点跑到页首去了。这里守着补上：焦点不在 summary 又不在 body（用户自己点到别处
    // 了）就立刻收手，最多守两秒。
    const until = performance.now() + 2000;
    const hold = () => {
      if (!summary?.isConnected || performance.now() > until) return;
      const active = document.activeElement;
      if (active !== document.body && active !== summary) return;
      if (active === document.body) summary.focus({ preventScroll: true });
      setTimeout(hold, 50);
    };
    setTimeout(hold, 50);
  });

  // 录过两次的卷在题库里同名。日期只到天仍会撞（同一天录两次照样分不出），
  // 所以带上时分 —— 用户要判断的正是「哪份是后录的」。
  function shortDate(value) {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? "时间未知"
      : date.toLocaleString("zh-CN", { hour12: false, year: "numeric", month: "2-digit", day: "2-digit",
        hour: "2-digit", minute: "2-digit" });
  }

  // 来源下拉、题卡和撤回确认框必须显示同一个时间，否则用户对着看会以为
  // 是两条不同记录。统一从 facets 里取该来源的首次入库时间。
  function sourceFirstSeen(documentId, fallback) {
    const row = (state.facets?.sources || []).find((source) => source.document_id === documentId);
    return row?.first_published_at || fallback;
  }

  function fullDate(value) {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? "时间未知" : date.toLocaleString("zh-CN", { hour12: false });
  }

  // 录过两次的卷在题库里同名，撤回一批前必须能分清哪份是哪份。
  function duplicateSourceNames() {
    const names = new Map();
    for (const item of state.catalog.values()) names.set(item.source_filename, (names.get(item.source_filename) || 0) + 1);
    return new Set([...names].filter(([, count]) => count > 1).map(([name]) => name));
  }

  // 卡上的话是老师回原卷核对时要用的定位。1.26.43 起全库只留一套说法，
  // 都写在 QBQuestionLocator 里：
  //   卡头的大标题说「这是第几题」（identityOf），
  //   卡上那行小字说「在书上第几页、哪一节」（positionOf）。
  // 页码是唯一的硬锚点：同一本教材里章节名（「练习」「思考」）和题号都会重号，
  // 只有「书上第几页」认得出来，所以每一张卡都带页码。
  // 教材「做一做」「随堂练习」里的题纸面上没有印刷题号，后端给 null，
  // 这时章节名就是身份，小字里不再重复一遍。
  function sourceLocator(item) {
    return window.QBQuestionLocator?.identityOf(item) || "栏目题";
  }

  function cardLocator(item) {
    return window.QBQuestionLocator?.positionOf(item) || "";
  }

  // 1.25.19：同一张卷连着几十道题，试卷名原来每张卡都写一遍，一屏能出现 17 次。
  // 现在只在这一串里的第一张写。判断必须放在「已经知道前后顺序」的地方做，不能
  // 埋在建卡函数里：题卡是复用的（签名没变就拿旧节点），上面那张被筛掉之后，
  // 这张会从「不写」变成「要写」，而它自己并不会重新建。展开题面还会整张换掉，
  // 所以渲染循环和展开那两处都要过一遍这里。
  function syncSourceLabel(node, item, prevItem) {
    const label = node.querySelector(".library-source");
    if (label) label.hidden = Boolean(prevItem) && prevItem.source_filename === item.source_filename;
  }

  // 1.25.26：选择题的题干常常只有一句「下列正确的是」，真正让人认出这道题的是选项。
  // 折叠的卡片上直接显示短选项，扫一眼就知道是哪道题；选项很长、或选项本身带图时仍然
  // 交给「展开题面」——不然一张卡能占掉半屏，挑题反而更慢。
  const OPTION_PREVIEW_LIMIT = 28;
  function previewOptions(content) {
    const options = content?.options || {};
    const keys = ["A", "B", "C", "D", "E", "F", "G", "H"].filter((key) => String(options[key] ?? "").trim());
    if (!keys.length) return {};
    if ((content?.figures || []).some((figure) => ["A", "B", "C", "D", "E", "F", "G", "H"].includes(figure.slot))) return {};
    // 去掉 $ \ { } 再量长短：公式记号不占纸面宽度。
    const widest = Math.max(...keys.map((key) => String(options[key]).replace(/[$\\{}]/g, "").length));
    return widest <= OPTION_PREVIEW_LIMIT ? options : {};
  }

  // 1.26.48：把一道题做成图片放进剪贴板。
  // 后端排一次版再写剪贴板，要一两秒；这段时间按钮写「正在生成…」，
  // 不然点下去没反应会以为坏了。
  async function copyQuestionImage(item, button) {
    const original = button ? button.textContent : "";
    if (button) {
      button.disabled = true;
      button.textContent = "正在生成…";
    }
    // 光靠按钮上那行字不够 —— 菜单可能被别处点掉、或者老师在看别的地方。
    // 再给一条提示条，明说在做什么、大概要等多久。
    toast("正在生成并复制题目图片，稍候数秒即好…");
    try {
      const response = await fetch("/api/library/copy-image", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-QB-Request": "1" },
        body: JSON.stringify({ publication_id: item.id })
      });
      // 后端挂掉时未必回 JSON（网关 502 是 HTML、反代的错误页也是 HTML）。
      // 直接 await response.json() 会抛一句英文的 "Unexpected token '<'"，
      // 那句话原样冒到 toast 和状态栏上 —— 换成一句人话。
      const body = await response.json().catch(() => { throw new Error("题目图片没有生成，请重试"); });
      if (!response.ok) throw new Error(body.error || "题目图片没有生成，请重试");
      toast(body.message || "已复制题目图片。", "success");
    } catch (error) {
      toast(error.message || "题目图片没有生成，请重试", "error");
    } finally {
      if (button) {
        button.disabled = false;
        button.textContent = original;
      }
    }
  }

  function card(item) {
    const article = node("article", `library-card${state.basket.includes(item.id) ? " in-basket" : ""}${state.inspectorId === item.id ? " inspector-active" : ""}`);
    article.id = `q-${item.id}`;
    article.tabIndex = 0;
    article.setAttribute("aria-label", `${sourceLocator(item)}，点击查看题目详情`);
    if (state.inspectorId === item.id) article.setAttribute("aria-current", "true");
    article.addEventListener("click", (event) => {
      if (event.target.closest("button, a, input, select, textarea, summary, details, label, [contenteditable='true']")) return;
      if (window.getSelection()?.toString()) return;
      selectInspectorQuestion(item, article);
    });
    article.addEventListener("keydown", (event) => {
      if (event.isComposing || event.keyCode === 229 || event.target !== article) return;
      if (event.ctrlKey && event.shiftKey && (event.key === "C" || event.key === "c")) {
        event.preventDefault();
        copyQuestionImage(item, article.querySelector(".library-copy-image-btn"));
        return;
      }
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      if (event.key === "Enter") { event.preventDefault(); selectInspectorQuestion(item, article); setInspectorOpen(true); }
      if (["ArrowDown", "ArrowUp"].includes(event.key)) {
        const cards = Array.from(document.querySelectorAll(".library-card")), index = cards.indexOf(article);
        const next = cards[index + (event.key === "ArrowDown" ? 1 : -1)];
        if (next) { event.preventDefault(); next.focus(); const target = state.catalog.get(next.id.slice(2)); if (target) selectInspectorQuestion(target, next); }
      }
    });
    const meta = node("header", "library-card-meta");
    const select = node("input", "library-card-select");
    select.type = "checkbox";
    select.checked = state.selected.has(item.id);
    select.setAttribute("aria-label", `勾选${item.source_filename}${sourceLocator(item)}`);
    select.addEventListener("change", () => {
      if (select.checked) state.selected.add(item.id); else state.selected.delete(item.id);
      article.classList.toggle("is-selected", select.checked);
      syncSelection();
    });
    // 题号不能直接拼：教材「做一做」「随堂练习」里的题纸面上没有印刷题号，
    // 后端给 null/0，硬拼会印出「第 0 题」——翻书翻不到的一句话比没有更糟。
    // sourceLocator 负责兜底（无题号就给栏目标题）。
    const heading = node("div", "library-card-heading");
    heading.append(node("h3", "library-number", sourceLocator(item)), typeChip(item));
    const sourceName = node("span", "library-source", item.source_filename);
    sourceName.title = item.source_filename || "试卷";
    const provenance = node("div", "library-card-provenance");
    meta.append(select, heading, sourceName, provenance);
    // 书上第几页、哪一节 —— 卡头那个题号认不出是哪一张，只有页码认得出。
    // 放在 provenance 里而不是卡头：卡头是三列 grid（18px 复选框 | 标题 | 文件名），
    // 一句没有类名的定位会被自动排进那个 18px 的窄槽，每个字换一行，竖成一列。
    const position = cardLocator(item);
    if (position) provenance.append(node("span", "", position));
    // 1.12.6：同一份卷被录过两次时，两份来源在题库里同名，只看文件名分不出
    // 哪份是哪份。补上录入时间，撤回一批时才不会撤错那一份。
    if (duplicateSourceNames().has(item.source_filename)) {
      const when = node("span", "library-note quiet", `录于 ${shortDate(sourceFirstSeen(item.document_id, item.published_at))}`);
      when.title = `这份来源的入库时间：${fullDate(sourceFirstSeen(item.document_id, item.published_at))}`;
      provenance.append(when);
    }
    if (item.content?.body_mode === "source_image") provenance.append(node("span", "library-note", "原图题"));
    if (item.origin) {
      const origin = node("span", "library-origin", `题源：${item.origin}`);
      origin.title = "题源：题干前印的出处。组卷打印时默认不印";
      provenance.append(origin);
    }
    if (state.features.subquestions && item.subquestions >= 2) provenance.append(node("span", "library-note", `含 ${item.subquestions} 小问`));
    if (solutions.hasContent(item.solution)) {
      provenance.append(node("span", "library-note quiet", "已保存答案解析"));
    } else if (!item.has_answer) {
      const missing = node("span", "library-note quiet", item.ai_answer && state.features.ai_answer ? "原卷无答案 · 有 AI 参考" : "无答案");
      missing.title = "原卷没有给答案";
      provenance.append(missing);
    }
    if (item.review?.source === "ai") {
      const badge = node("span", "library-review ai", `${item.review.agent || "AI"} 审核`);
      badge.title = "这道题是 AI 助手对照原卷后审核入库的，还没人工核对。回到题卡确认后会变成人工核对。";
      provenance.append(badge);
    }
    const paper = node("div", "paper");
    const summary = workspace.summaryStem(item.content?.stem, QB);
    const expanded = state.expanded.has(item.id);
    const shownOptions = expanded ? {} : previewOptions(item.content);
    if (expanded) QB.renderQuestion(paper, item.content, { showNumber: false, showAnswer: "none" });
    else QB.renderQuestion(paper, { ...item.content, stem: summary.text, options: shownOptions, figures: (item.content?.figures || []).filter((figure) => figure.slot === "stem").slice(0, 2),
      question_images: (item.content?.question_images || []).slice(0, 1) }, { showNumber: false, showAnswer: "none" });
    article.classList.toggle("compact", !expanded);
    article.classList.toggle("is-selected", state.selected.has(item.id));
    if (!expanded) {
      const notes = [];
      if (item.content?.body_mode === "source_image") notes.push(`原卷截图 ${(item.content.question_images || []).length} 段`);
      if (summary.folded) notes.push("还有题干与小问");
      // 选项已经在卡片上看得见时就不再提它；长选项、选项带图仍然折叠。
      if (Object.keys(item.content?.options || {}).length && !Object.keys(shownOptions).length) notes.push("含选项");
      if ((item.content?.figures || []).length > 2) notes.push(`含 ${(item.content.figures || []).length} 张配图`);
      // The repeated "点全屏看题查看" nudge can be permanently switched off.
      // The facts about what was folded stay, and the button below the card is
      // always there, so the complete question is never harder to find.
      if (notes.length) {
        const hintOff = hintHidden("preview-note");
        paper.append(node("p", "library-preview-note",
          notes.join(" · ") + (hintOff ? "" : " · 预览")));
      }
    }
    const reveal = answerReveal(item);
    if (reveal) paper.append(reveal);
    const body = node("div", "library-card-body");
    body.append(paper);
    const actions = node("footer", "library-card-actions");
    const origin = iconButton("button", "button button-quiet button-small", "查看出处", "source");
    origin.addEventListener("click", () => { selectInspectorQuestion(item, article); openSource(item); });
    const full = node("button", "button button-small library-full-button", "全屏看题");
    full.type = "button";
    full.addEventListener("click", () => { selectInspectorQuestion(item, article); openQuestionViewer(item, full); });
    const expand = node("button", "button button-quiet button-small", expanded ? "收起题面" : "展开题面");
    expand.type = "button";
    expand.setAttribute("aria-expanded", String(expanded));
    expand.addEventListener("click", () => {
      selectInspectorQuestion(item, article);
      if (expanded) state.expanded.delete(item.id); else state.expanded.add(item.id);
      const replacement = card(item);
      const previousCard = article.previousElementSibling;
      syncSourceLabel(replacement, item,
        previousCard ? state.catalog.get(previousCard.id.slice(2)) : null);
      article.replaceWith(replacement);
      replacement.querySelector('[aria-expanded]')?.focus({ preventScroll: true });
    });
    const more = node("details", "library-card-more");
    const moreSummary = node("summary", "", "更多");
    more.append(moreSummary);
    const menu = node("div", "library-card-menu");
    const closeMenu = () => { more.open = false; };
    const review = iconButton("a", "button button-quiet button-small", "回到题卡", "back");
    review.href = draftLink(item);
    review.addEventListener("click", closeMenu);
    const withdraw = iconButton("button", "button button-quiet button-small library-withdraw", "撤回", "undo");
    withdraw.title = "从正式题库撤下；题卡和原卷都保留，可以重新入库";
    withdraw.addEventListener("click", () => { closeMenu(); withdrawItem(item); });
    const inBasket = state.basket.includes(item.id);
    const basket = iconButton("button", `button ${inBasket ? "button-outline" : ""} button-small`, inBasket ? "已在试题篮" : "加入试题篮", inBasket ? "check" : "plus");
    basket.setAttribute("aria-pressed", String(inBasket));
    basket.addEventListener("click", () => {
      if (!inBasket && state.basket.length >= 500) { toast("试题篮最多放 500 题，请先保存一份组卷", "error"); return; }
      state.basket = inBasket ? state.basket.filter((id) => id !== item.id) : state.basket.concat(item.id);
      saveBasket();
      render();
    });
    const editAnswer = iconButton("button", "button button-quiet button-small", "编辑答案解析", "plus");
    editAnswer.addEventListener("click", () => { selectInspectorQuestion(item, article); closeMenu(); openAnswerEditor([item], { scope: "library" }); });
    const editQuestion = node("button", "button button-quiet button-small", "修改题目");
    editQuestion.type = "button"; editQuestion.addEventListener("click", () => { selectInspectorQuestion(item, article); closeMenu(); openQuestionEditor(item); });
    // 1.26.48：把这道题做成图片放进剪贴板。带配图的题，题目一张、配图另外一张，
    // 粘到 OneNote 里能分别拖位置。出图要排一次版，按下后按钮先说「正在生成…」。
    const copyImage = node("button", "button button-quiet button-small", "复制题目图片");
    copyImage.type = "button";
    copyImage.title = "把这道题做成图片放进剪贴板。题里带的配图另外单独一张，粘到 OneNote 里能分开拖动位置。";
    if (copyImage.classList?.add) copyImage.classList.add("library-copy-image-btn");
    // 1.26.49：点了**不关菜单** —— 菜单一关，按钮上那行「正在生成…」老师就看不见了，
    // 点了跟没点一样。现在菜单留着，按钮原地变成「正在生成…」，看得见才踏实。
    copyImage.addEventListener("click", () => { copyQuestionImage(item, copyImage); });
    menu.append(editQuestion, editAnswer, review, copyImage, withdraw, ...jobButtons(item));
    // 1.26.39：「更多」这两个字看不出里面有什么。悬停说明按菜单里实际有的项生成，
    // 不写菜单里没有的东西（承诺了界面上没有的入口，比不说更糟）。
    moreSummary.title = W.menuSummaryTitle(Array.from(menu.querySelectorAll("button, a")).map((entry) => entry.textContent.trim()));
    more.append(menu);
    // 原生 details 各开各的。开一个就把别的收起来，页面上不会同时挂好几个小窗口。
    more.addEventListener("toggle", () => { if (more.open) closeOtherCardMenus(more); });
    const detailsButton = node("button", "button button-small library-card-details", "标签与详情"); detailsButton.type = "button";
    detailsButton.addEventListener("click", () => { selectInspectorQuestion(item, article); setInspectorOpen(true); });
    actions.append(origin, full, expand, detailsButton, more, node("span", "actions-spacer"), basket);
    const context = cardTagContext(item);
    if (context.childNodes.length) body.append(context);
    article.append(meta, body, actions);
    if (state.focus === item.id) article.classList.add("focused");
    return article;
  }

  function selectInspectorQuestion(item, article = null) {
    const previous = state.inspectorId;
    if (previous && ui.inspectorContent) inspectorScrolls.set(previous, ui.inspectorContent.scrollTop);
    state.inspectorId = item?.id || "";
    if (previous && previous !== state.inspectorId) {
      const oldCard = document.getElementById(`q-${previous}`);
      oldCard?.classList.remove("inspector-active");
      oldCard?.removeAttribute("aria-current");
    }
    const target = article || document.getElementById(`q-${state.inspectorId}`);
    target?.classList.add("inspector-active");
    target?.setAttribute("aria-current", "true");
    renderInspector(item);
    if (!window.matchMedia("(max-width: 979px)").matches) setInspectorOpen(true);
    else markInspectorToggle(document.body.classList.contains("library-inspector-open"));
  }

  function captureLibraryViewport() {
    const scroller = document.scrollingElement || document.documentElement;
    // inView 现在在模块层（见 renderInspector 上面那条），这里不再重复定义。
    // Hover correction can belong to a different card than the inspector. An
    // offscreen inspector card must never pull the reader back to that card.
    const hovered = document.getElementById(`q-${tagHover?.publicationId || ""}`), inspected = document.getElementById(`q-${state.inspectorId}`);
    const anchor = inView(hovered) ? hovered : inView(inspected) ? inspected
      : Array.from(ui.list.querySelectorAll(".library-card")).find(inView);
    return { scrollTop: scroller.scrollTop, scrollLeft: scroller.scrollLeft,
      anchorId: anchor?.id || "", anchorTop: anchor?.getBoundingClientRect().top };
  }

  function restoreLibraryViewport(position) {
    if (!position) return;
    requestAnimationFrame(() => {
      const scroller = document.scrollingElement || document.documentElement;
      const anchor = position.anchorId ? document.getElementById(position.anchorId) : null;
      if (anchor && Number.isFinite(position.anchorTop)) {
        scroller.scrollTop += anchor.getBoundingClientRect().top - position.anchorTop;
      } else {
        scroller.scrollTop = position.scrollTop;
        scroller.scrollLeft = position.scrollLeft;
      }
    });
  }

  function inspectorFact(facts, label, value) {
    if (value === undefined || value === null || value === "") return;
    const row = node("div", "question-inspector-fact");
    row.append(node("dt", "", label), node("dd", "", value));
    facts.append(row);
  }
  // 1.25.76：把"暂无答案解析"加一颗"为本题写答案"的按钮 —— 老师看完题要在
  // 右侧面板顺手补答案，先要点"查看出处"再点"编辑答案解析"，跳两层。
  // 这一颗按钮直接到答案编辑器，少点一次；同样适用于"暂无正文"的小问。
  function inspectorFactAction(facts, label, text, actionLabel, onclick) {
    const row = node("div", "question-inspector-fact has-action");
    const textWrap = node("div", "question-inspector-fact-text");
    textWrap.append(node("dt", "", label), node("dd", "", text));
    const button = node("button", "button button-small question-inspector-fact-action", actionLabel);
    button.type = "button";
    button.addEventListener("click", onclick);
    row.append(textWrap, button);
    facts.append(row);
  }

  // 从标签窗口跳回右侧面板核对：把面板切到这道题，并滚到它的建议清单上。
  // 关掉窗口就回到主界面，所以这里要确保面板真的开着（窄屏上它默认收起），
  // 并且强制重画一次 —— renderInspector 见到同一道题会直接跳过，滚不到刚渲染的块。
  function focusInspectorTag(item) {
    if (window.matchMedia("(max-width: 979px)").matches) setInspectorOpen(true);
    inspectorRenderedKey = "";
    renderInspector(item);
    const card = ui.inspectorContent && ui.inspectorContent.querySelector(".question-inspector-tags .tag-suggestion-card");
    if (card) card.scrollIntoView({ block: "nearest" });
  }

  // 1.25.37：面板上的「定位题目」——把左边列表滚回这道题的位置。
  // 这题现在多半不在屏幕上时才有意义；在屏幕上时颗按钮自己藏起来，不占地方。
  //
  // 按钮是 HTML 里常驻的那一颗，不随题卡重建：第一版把它建在「标签」区标题栏上，
  // 而那一区只有题打过标签才渲染 —— 实机一验，没标签的题上这颗根本不出现。
  // 「面板顶部 + 与「收起」并排」才是每道题都在的位置。
  function syncLocateButton(item) {
    const button = $("locateQuestion");
    if (!button) return;
    button.hidden = !item || inView(document.getElementById(`q-${item.id}`));
  }

  function initLocateQuestion() {
    const button = $("locateQuestion");
    if (!button) return;
    button.addEventListener("click", () => {
      const id = state.inspectorId;
      const card = id ? document.getElementById(`q-${id}`) : null;
      if (!card) {
        // 题还在库里，只是没加载出来（比如还在后面几页）。说清去哪拿，别只弹一句「找不到」。
        toast("这道题还没加载出来，滚到底或点「加载更多」再找。", "error");
        return;
      }
      // 减弱动效：系统里开了「减少动态效果」就改成瞬时到位，别再慢慢滑过去。
      card.scrollIntoView({ behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "center" });
      card.classList.add("locate-flash");
      window.setTimeout(() => card.classList.remove("locate-flash"), 1200);
    });
  }

  // 1.25.37：把 inView 从 selectInspectorQuestion 里提到模块层。
  // 它本来是个局部常量，syncLocateButton（在别的函数里）用不到它 —— 第一版
  // 直接照抄了那句调用，运行时抛 ReferenceError，按钮就一直是藏着的。
  const inView = element => {
    const rect = element?.getBoundingClientRect(); return rect && rect.bottom > 0 && rect.top < window.innerHeight;
  };

  function renderInspector(item) {
    if (!ui.inspectorContent) return;
    const renderKey = item ? JSON.stringify([item, state.features, inlineAdd.open && inlineAdd.itemId === item.id ? inlineAdd.query : null]) : "empty";
    if (renderKey === inspectorRenderedKey) return;
    inspectorRenderedKey = renderKey;
    const content = ui.inspectorContent;
    if (item && content.dataset.questionId === item.id) inspectorScrolls.set(item.id, content.scrollTop);
    content.dataset.questionId = item?.id || "";
    content.replaceChildren();
    syncLocateButton(item);
    if (!item) {
      const empty = node("div", "question-inspector-empty");
      empty.append(node("strong", "", "选择一道题"), node("p", "helper", "点击中间的题卡，这里可以给这道题整理标签。"));
      content.append(empty);
      if (ui.inspectorToggle) ui.inspectorToggle.disabled = true;
      // 禁用时也要说清为什么，否则只看到一个灰按钮，读者只能猜是自己哪里做错了。
      markInspectorToggle(document.body.classList.contains("library-inspector-open"), { disabled: true });
      return;
    }
    if (ui.inspectorToggle) ui.inspectorToggle.disabled = false;
    // 1.25.19：面板原来把左边题卡上的东西又抄了一遍 —— 题号、题型、试卷名，
    // 还有一个折叠的「查看当前题面」把整道题（含选项和公式）渲染了第二份；
    // 同一屏里试卷名一度出现 17 次。「当前选中 / 定位题卡」更是在说
    // 「这里讲的就是左边那道题」，而那道题本来就绿框标着，伸手就能点。
    // 面板只留左边没有、又真能做的事：整理标签。
    const extras = extrasNode(item);
    if (extras) {
      const section = node("section", "question-inspector-tags");
      const sectionTitle = node("div", "question-inspector-section-title");
      sectionTitle.append(node("h4", "", "标签"));
      const history = extras.querySelector(".library-tag-history-link");
      if (history) sectionTitle.append(history);
      section.append(sectionTitle, extras);
      content.append(section);
    }

    const info = node("details", "question-inspector-info");
    info.append(node("summary", "", "题目信息"));
    const facts = node("dl", "question-inspector-facts");
    // 「来源」这一行原来和题卡、面板顶部的卷名是同一句话说了三遍。试卷名现在
    // 只在题卡上出现（同一张卷只写一次），这里就不再重复。
    inspectorFact(facts, "核对", item.review?.source === "ai" ? `${item.review.agent || "AI"} 审核 · 待人工核对`
      : item.review?.source === "human" ? "已人工核对" : "已入正式题库");
    // 1.25.76：右侧面板给老师一条最近的路 —— 缺答案的题从面板直接跳答案编辑器；AI
    // 参考答案未核对的题同样给一个"编辑 / 核对"入口，让"是否采纳 AI"在浏览器里走完。
    if (solutions.hasContent(item.solution)) {
      inspectorFact(facts, "答案解析", "已保存解析");
    } else if (item.has_answer) {
      inspectorFact(facts, "答案解析", "原卷提供答案");
    } else {
      const isAI = item.ai_answer && state.features.ai_answer;
      const text = isAI ? "有 AI 参考答案 · 未核对" : "暂无答案解析";
      inspectorFactAction(facts, "答案解析", text, isAI ? "编辑 / 核对答案解析" : "为本题写答案",
        () => openAnswerEditor([item], { scope: "library" }));
    }
    if (item.origin) inspectorFact(facts, "题源", item.origin);
    if (state.features.subquestions && item.subquestions >= 2) inspectorFact(facts, "小问", `${item.subquestions} 问`);
    info.append(facts);
    // 1.26.55：折叠的 <details> 里是 content-visibility:hidden —— 子元素 rect
    // 照常报坐标、DOM 里也在，但人看不见也点不到，连滚都滚不到它（容器
    // scrollHeight == clientHeight）。「为本题写答案」这类入口就折在里面，
    // 实测 1440 / 1024 / 900 / 768 宽都是 is_visible()=false、真实点击超时。
    // 折叠的 details 用的是 content-visibility:hidden，不是 display:none，
    // 所以「它在 DOM 里、rect 也对」这种查法查不出来，只能真的去点。
    // 所以：details 里只要有可点的入口，就自动展开；没有入口的题仍旧折叠，
    // 右侧面板不为一屏用不上的信息摊开。
    if (facts.querySelector(".question-inspector-fact-action")) info.open = true;

    content.append(info);
    content.scrollTop = inspectorScrolls.get(item.id) || 0;
    markInspectorToggle(window.matchMedia("(max-width: 979px)").matches
      ? document.body.classList.contains("library-inspector-open") : !document.body.classList.contains("library-inspector-collapsed"));
  }

  // 这个按钮是个开关（开合一直跟着面板走），但字面只有「题目详情」四个字：不写现在
  // 是开着还是收着，也不说按了会发生什么。同一个页面上另一个收侧栏的开关就写着
  // 「收起筛选栏」—— 两个开关两套说法，读者只能猜哪一个是干什么的。
  // 状态和说法必须一起改，所以收在一处，别再散着写 aria-expanded。
  function markInspectorToggle(open, { disabled = false } = {}) {
    const toggle = ui.inspectorToggle;
    if (!toggle) return;
    const on = Boolean(open) && !disabled;
    toggle.setAttribute("aria-expanded", String(on));
    // 1.26.39：说法从话术表里取 —— 面板里那颗按钮和顶栏这颗开关叫同一个名字，
    // 不再一个叫「收起」、一个叫「收起右侧详情」。
    // 灰掉时把「为什么灰、下一步去哪」写进按钮本身：按钮禁用时浏览器不发鼠标
    // 事件，悬停气泡根本不弹，光写 title 等于没说。
    const wording = disabled ? W.INSPECTOR.disabled : (on ? W.INSPECTOR.expanded : W.INSPECTOR.collapsed);
    toggle.textContent = wording.label;
    toggle.title = wording.hint;
    toggle.setAttribute("aria-label", wording.label);
  }

  // 窄屏下抽屉是模态（有遮罩、盖住整屏），焦点得跟着走：打开时进抽屉、
  // Tab 在抽屉里循环、关掉时还回触发按钮。少了这三步，键盘用户一打开抽屉，
  // 焦点还留在背后的题目列表上 —— 屏幕被抽屉盖着、焦点却看不见，
  // 按什么键都像没反应。
  function inspectorFocusables() {
    const panel = ui.inspector;
    if (!panel) return [];
    const selector = "button, [href], input, select, textarea, [tabindex]:not([tabindex='-1'])";
    return [...panel.querySelectorAll(selector)].filter((el) => {
      if (el.disabled || el.hidden) return false;
      if (el.getAttribute("aria-hidden") === "true") return false;
      const style = getComputedStyle(el);
      return style.visibility !== "hidden" && style.display !== "none";
    });
  }

  function focusInspectorPanel() {
    const panel = ui.inspector;
    if (!panel) return;
    const target = $("closeInspector") || inspectorFocusables()[0];
    target?.focus({ preventScroll: true });
  }

  function trapInspectorFocus(event) {
    if (event.key !== "Tab") return;
    if (!document.body.classList.contains("library-inspector-open")) return;
    // 原生 <dialog> 在 top layer，焦点该在它那儿转，别抢。
    if (document.querySelector("dialog[open]")) return;
    const panel = ui.inspector;
    if (!panel) return;
    const items = inspectorFocusables();
    if (!items.length) return;
    const first = items[0];
    const last = items[items.length - 1];
    const active = document.activeElement;
    if (event.shiftKey) {
      if (active === first || !panel.contains(active)) { event.preventDefault(); last.focus(); }
    } else if (active === last || !panel.contains(active)) {
      event.preventDefault(); first.focus();
    }
  }

  // 窄屏下抽屉关着的时候，它只是被 translateX(100%) 挪到了屏幕外边 —— 元素还在，
  // 里面的「收起详情」照样能被键盘聚焦。焦点一进去就掉到屏幕外，键盘用户按 Tab
  // 什么反应都看不见。inert 让它彻底进不去（也不给读屏报），比 visibility 干净：
  // visibility 会挡住过渡，还会让「打开就聚焦」的既有行为失效。
  function syncInspectorInert() {
    const panel = ui.inspector;
    if (!panel) return;
    const mobile = window.matchMedia("(max-width: 979px)").matches;
    const open = document.body.classList.contains("library-inspector-open");
    const hidden = mobile && !open;
    panel.inert = hidden;
    if (hidden) panel.setAttribute("aria-hidden", "true");
    else panel.removeAttribute("aria-hidden");
  }

  function setInspectorOpen(open) {
    const next = Boolean(open);
    const mobile = window.matchMedia("(max-width: 979px)").matches;
    if (next) {
      if (document.body.classList.contains("rail-open")) setRail(false);
      if (document.body.classList.contains("library-basket-open")) setBasketPanel(false);
    }
    document.body.classList.toggle("library-inspector-open", mobile && next);
    if (!mobile) document.body.classList.toggle("library-inspector-collapsed", !next);
    const scrim = $("inspectorScrim"); if (scrim) scrim.hidden = !mobile || !next;
    markInspectorToggle(next, { disabled: Boolean(ui.inspectorToggle?.disabled) });
    syncInspectorInert();
    // 窄屏上抽屉是模态，焦点跟着走；宽屏它是常驻的第三栏，动焦点反而添乱。
    if (mobile) {
      if (next) focusInspectorPanel();
      else ui.inspectorToggle?.focus({ preventScroll: true });
    }
  }

  function draftLink(item, extra = "") {
    return item.document_id
      ? `/?document=${encodeURIComponent(item.document_id)}${item.draft_id ? `&draft=${encodeURIComponent(item.draft_id)}` : ""}${extra}`
      : "/";
  }

  // 题型没定的题（1.10 以前入库的）：点一下回到题卡选题型，再通过、入库就是新的一版。
  function typeChip(item) {
    const label = QB.TYPE_NAMES[item.question_type] || item.question_type;
    if (item.question_type !== "unknown" || !item.document_id) return node("span", "library-type", label);
    const link = node("a", "library-type undecided", "题型待核对 · 去选题型");
    link.href = draftLink(item, "&fix=type");
    link.title = "回到题卡，在题号旁边选题型；再标记通过、入库，题库里就是新的一版";
    return link;
  }

  // 每道题单独“看答案”：几百道题不会一下全摊开（1.10.5）。原卷的答案与解析、
  // AI 参考答案（打开了这个功能时）都在里面；没有答案的题不出这个按钮。
  function answerReveal(item) {
    const content = item.content || {};
    const original = Boolean(String(content.answer ?? "").trim() || String(content.analysis ?? "").trim());
    const ai = item.ai_answer && state.features.ai_answer ? item.ai_answer : null;
    const saved = item.solution && solutions.hasContent(item.solution) ? item.solution : null;
    if (!original && !ai && !saved) return null;
    const box = node("details", "library-answer");
    box.open = state.opened.has(item.id);
    const summary = node("summary", "library-answer-toggle");
    summary.append(node("span", "when-closed", "看答案"), node("span", "when-open", "收起答案"));
    box.append(summary);
    box.addEventListener("toggle", () => {
      if (box.open) state.opened.add(item.id); else state.opened.delete(item.id);
    });
    // 1.26.56：答案与解析只在**展开时**才排版。
    // 折叠着的 <details> 里内容早就在 DOM 里（只是看不见）—— 每张卡白白排版三四十个公式，
    // 40 张卡就是 500 多个 KaTeX 块、两万多个节点，全花在看不见的地方（实测首屏 1.5 秒）。
    // 已经展开着的题（state.opened 里有）照旧立刻有内容。
    let filled = false;
    const fill = () => {
      if (filled) return;
      filled = true;
      const history = saved && (original || ai) ? node("details", "library-answer-history") : null;
      if (history) history.append(node("summary", "", ai ? "原卷答案与 AI 初稿历史" : "原卷答案历史"));
      if (original) {
        const part = node("div", "qb-answer");
        part.append(...QB.answerRows(document, content));
        (history || box).append(part);
      }
      if (saved) {
        const part = node("div", "qb-answer");
        part.append(node("p", "library-answer-label", item.solution_needs_review ? "保存的答案解析 · 题面有改动，待核对" : "保存的答案解析"));
        const body = node("div"); solutions.render(body, saved, { node, QB, subQuestions: true }); part.append(body); box.append(part);
      }
      if (ai) {
        const part = node("div", "qb-answer ai-answer");
        const label = node("p", "library-answer-label", "AI 参考答案 · 未核对");
        label.title = `${ai.engine || "解题模型"} 生成的初稿，尚未确认数学内容；保存后的答案优先显示，初稿保留作历史对照。`;
        const rows = QB.answerRows(document, ai, { empty: "（空）" });
        if (!String(ai.analysis || "").trim()) rows.pop();
        part.append(label, ...rows);
        (history || box).append(part);
      }
      if (history) box.append(history);
    };
    if (box.open) fill();
    else box.addEventListener("toggle", () => { if (box.open) fill(); });
    return box;
  }

  // Stable tag identities are managed separately from immutable question text.
  let tagDialog = null, tagManagerDialog = null, tagCatalogueEditorDialog = null, tagTemplateDialog = null, tagCatalogue = { revision: 1, tags: [] };
  let inspectorRenderedKey = null;
  const inspectorScrolls = new Map(), inlineTagStates = new Map(), inlineTagLocks = new Set(), suggestionLocks = new Set(), suggestionAttempts = new Map();
  let tagHover = null, tagHoverPanel = null, tagHoverCloseTimer = null, tagHoverSequence = 0;
  const suggestionDraftKey = "qb-library-tag-suggestion-drafts";
  let suggestionDrafts = {};
  try { suggestionDrafts = JSON.parse(sessionStorage.getItem(suggestionDraftKey) || "{}"); } catch (_) {}
  try { Object.entries(JSON.parse(sessionStorage.getItem(suggestionDraftKey + ":requests") || "{}")).forEach(([id, attempt]) => suggestionAttempts.set(id, attempt)); } catch (_) {}
  function suggestionDraft(item, suggestion) { return suggestionDrafts[item.id + ":" + suggestion.id] ||= {}; }
  function saveSuggestionDrafts() { try { sessionStorage.setItem(suggestionDraftKey, JSON.stringify(suggestionDrafts)); sessionStorage.setItem(suggestionDraftKey + ":requests", JSON.stringify(Object.fromEntries(suggestionAttempts))); } catch (_) {} }
  let tagTargetIds = [], tagRevisions = {}, tagMemberships = {}, tagActiveSection = "all", tagPickerView = "all", tagUndoId = "", tagOperationHistory = [];
  // 1.25.94：批量窗口刚打开时的落地页 —— 先摆「最近用过的 + 收藏」，不铺满两百多条。
  let tagPickerLanding = true;
  const catalogueAttempts = new Map();
  let catalogueUnknown = null;
  let pickerAttempt = null;
  const tagRequestId = () => crypto.randomUUID ? crypto.randomUUID() : "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, function(c) {
    const r = Math.random() * 16 | 0; return (c === "x" ? r : (r & 3 | 8)).toString(16);
  });
  async function tagRequest(url, options) {
    options = options || {};
    const response = await fetch(url, { cache: "no-store", ...options, headers: {
      "X-QB-Request": "1", ...(options.body ? { "Content-Type": "application/json" } : {}), ...(options.headers || {})
    } });
    const body = await response.json(); if (!response.ok) {
      const error = new Error(body.error || "标签操作没有完成");
      error.status = response.status; error.stale = body.stale === true; throw error;
    }
    return body;
  }
  // 标签目录的并发请求单飞。
  //
  // 初始化时目录面板（directoryToggle → directoryLoad）和全局缓存（loadTagCatalogue）
  // 是**并发**触发的，两处各拉一次同一个端点 —— 实测同一时刻各发一次，
  // 同一份数据白等一整轮（这台机器 /api/library/tags 单次约 394ms）。
  // 同一个 pending promise 复用，请求失败时清掉，别让后面所有调用都拿到同一个失败结果。
  let tagCataloguePending = null;
  async function loadTagCatalogue() {
    if (tagCataloguePending) return tagCataloguePending;
    tagCataloguePending = (async () => {
      tagCatalogue = await tagRequest("/api/library/tags");
      return tagCatalogue;
    })();
    try { return await tagCataloguePending; }
    catch (error) { tagCataloguePending = null; throw error; }
    finally { tagCataloguePending = null; }
  }
  function hierarchyTag(id) { return (tagCatalogue.tags || []).find(tag => tag.id === id); }
  function tagHierarchyRows(id, direction) {
    const tag = hierarchyTag(id);
    const ids = tag?.[direction === "up" ? "parent_ids" : "child_ids"] || [];
    return ids.map(hierarchyTag).filter(Boolean).sort((a, b) => a.name.localeCompare(b.name, "zh-CN"));
  }
  function tagAncestorPaths(id, limit = 6, rows = tagCatalogue.tags || []) {
    const byId = new Map(rows.map(tag => [tag.id, tag]));
    const paths = [], stack = [{ id, path: [] }];
    while (stack.length && paths.length < limit) {
      const entry = stack.pop(), tag = byId.get(entry.id);
      if (!tag || entry.path.some(value => value.id === tag.id)) continue;
      const path = [tag, ...entry.path], parents = (tag.parent_ids || []).map(parent => byId.get(parent)).filter(Boolean).sort((a, b) => a.name.localeCompare(b.name, "zh-CN"));
      if (!parents.length) paths.push(path);
      else parents.slice().reverse().forEach(parent => stack.push({ id: parent.id, path }));
    }
    return { paths, hasMore: stack.length > 0 };
  }
  function cancelTagHoverClose() { window.clearTimeout(tagHoverCloseTimer); }
  function scheduleTagHoverClose() {
    cancelTagHoverClose();
    if (tagHover?.pinned || inlineTagLocks.has(tagHover?.publicationId)) return;
    tagHoverCloseTimer = window.setTimeout(() => {
      if (tagHoverPanel?.matches(":hover") || tagHoverPanel?.contains(document.activeElement) || tagHover?.anchor?.matches(":hover") || document.activeElement === tagHover?.anchor) return;
      closeTagHover();
    }, 320);
  }
  function closeTagHover({ restoreFocus = false } = {}) {
    cancelTagHoverClose(); ++tagHoverSequence;
    const anchor = tagHover?.anchor; tagHover = null;
    if (tagHoverPanel) {
      try { if (tagHoverPanel.matches(":popover-open")) tagHoverPanel.hidePopover(); } catch (_) {}
      tagHoverPanel.hidden = true;
    }
    document.querySelectorAll('[data-tag-hover][aria-expanded="true"]').forEach(chip => chip.setAttribute("aria-expanded", "false"));
    if (restoreFocus && anchor?.isConnected) {
      anchor.focus({ preventScroll: true });
    }
  }
  function ensureTagHoverPanel() {
    if (tagHoverPanel) return tagHoverPanel;
    const panel = node("div", "library-tag-hover"); panel.id = "libraryTagHover"; panel.hidden = true;
    panel.setAttribute("role", "dialog"); panel.setAttribute("aria-modal", "false"); panel.setAttribute("aria-label", "浏览层级并校正当前题标签");
    if (typeof panel.showPopover === "function") panel.setAttribute("popover", "manual");
    panel.addEventListener("pointerenter", cancelTagHoverClose); panel.addEventListener("pointerleave", scheduleTagHoverClose);
    panel.addEventListener("focusin", cancelTagHoverClose); panel.addEventListener("focusout", scheduleTagHoverClose);
    document.body.append(panel); tagHoverPanel = panel; return panel;
  }
  function positionTagHover() {
    if (!tagHover || !tagHoverPanel || tagHoverPanel.hidden) return;
    let anchor = tagHover.anchor;
    if (!anchor?.isConnected) {
      anchor = Array.from(document.querySelectorAll("[data-tag-hover]")).find(chip => chip.dataset.publicationId === tagHover.publicationId && chip.dataset.tagId === tagHover.sourceTagId);
      if (anchor) tagHover.anchor = anchor;
    }
    const rect = anchor?.getBoundingClientRect() || tagHover.rect;
    if (!rect) return;
    const width = Math.min(400, window.innerWidth - 24), height = Math.min(tagHoverPanel.offsetHeight || 400, window.innerHeight - 24);
    let left = rect.left, top = rect.bottom + 8;
    if (left + width > window.innerWidth - 12) left = rect.right - width;
    if (top + height > window.innerHeight - 12) top = Math.max(12, rect.top - height - 8);
    tagHoverPanel.style.width = `${width}px`;
    tagHoverPanel.style.left = `${Math.max(12, Math.min(left, window.innerWidth - width - 12))}px`;
    tagHoverPanel.style.top = `${Math.max(12, Math.min(top, window.innerHeight - height - 12))}px`;
  }
  function tagHoverChip(item, link, className) {
    const tag = link.tag, chip = node("button", className, tag.name + (tag.kind === "method" && link.scope?.subquestions ? " · 第" + link.scope.subquestions.join("、") + "问" : ""));
    chip.type = "button"; chip.dataset.tagHover = "true"; chip.dataset.publicationId = item.id; chip.dataset.tagId = tag.id;
    // 1.25.93：题卡上那颗标签原来一律绿、详情里那颗原来一律灰 —— 同一个标签两个样子。
    // 现在两处都用这颗标签自己的颜色（自己设的 → 同型祖先 → 按类型/学段取一个），
    // 跟教材目录、标签管理、标签选择窗口里那颗是同一个色。
    const chipColor = workspace.tagColor(tag, tagCatalogue.tags || []);
    if (chipColor) chip.style.setProperty("--tag-color", chipColor);
    chip.setAttribute("aria-haspopup", "dialog"); chip.setAttribute("aria-controls", "libraryTagHover"); chip.setAttribute("aria-expanded", "false");
    // 悬停不弹 tip、不自动打开层级浮层；点一下才打开。
    chip.removeAttribute("title");
    chip.addEventListener("pointerleave", () => { scheduleTagHoverClose(); });
    chip.addEventListener("blur", scheduleTagHoverClose);
    chip.addEventListener("click", event => { event.stopPropagation(); void openTagHover(item.id, link, chip, true); });
    return chip;
  }
  async function openTagHover(publicationId, link, anchor, pinned = false) {
    cancelTagHoverClose();
    if (tagHover?.publicationId === publicationId && tagHover.sourceTagId === link.tag.id) {
      tagHover.anchor = anchor; tagHover.pinned ||= pinned; anchor.setAttribute("aria-expanded", "true"); positionTagHover(); return;
    }
    if (tagHover && inlineTagLocks.has(tagHover.publicationId)) return;
    closeTagHover();
    const panel = ensureTagHoverPanel(), sequence = ++tagHoverSequence;
    tagHover = { publicationId, sourceTagId: link.tag.id, viewTagId: link.tag.id, link, anchor, rect: anchor.getBoundingClientRect(), pinned, loading: true, up: new Set(), down: new Set() };
    anchor.setAttribute("aria-expanded", "true"); panel.hidden = false;
    renderTagHover();
    try { if (typeof panel.showPopover === "function" && !panel.matches(":popover-open")) panel.showPopover(); } catch (_) {}
    positionTagHover();
    try {
      const relations = await tagRequest("/api/library/tags/" + encodeURIComponent(link.tag.id) + "/relations");
      if (tagCatalogue.revision !== relations.revision || !hierarchyTag(link.tag.id)) await loadTagCatalogue();
      if (sequence !== tagHoverSequence || !tagHover) return;
      tagHover.relations = relations; tagHover.loading = false; renderTagHover();
    } catch (error) {
      if (sequence !== tagHoverSequence || !tagHover) return;
      tagHover.loading = false; tagHover.error = error.message; renderTagHover();
    }
  }
  function renderTagHover() {
    if (!tagHover || !tagHoverPanel) return;
    const hover = tagHover, item = state.catalog.get(hover.publicationId), current = hierarchyTag(hover.sourceTagId) || hover.link.tag;
    const link = item?.tag_assignments?.find(value => value.tag.id === hover.sourceTagId) || hover.link;
    const busy = inlineTagLocks.has(hover.publicationId), attempt = inlineTagStates.get(hover.publicationId)?.attempt;
    const scrollTop = tagHoverPanel.scrollTop; tagHoverPanel.replaceChildren();
    const head = node("header", "library-tag-hover-head"), close = node("button", "library-tag-hover-close", "×");
    close.type = "button"; close.setAttribute("aria-label", "关闭标签层级"); close.addEventListener("click", () => closeTagHover({ restoreFocus: true }));
    head.append(node("strong", "", `第 ${item?.number || ""} 题 · ${current.name}`), close); tagHoverPanel.append(head);
    if (item?.source_filename) tagHoverPanel.append(node("p", "library-tag-hover-source", item.source_filename));
    tagHoverPanel.append(node("small", "library-tag-hover-scope", (current.kind === "method" ? "解题方法" : current.kind === "knowledge" ? "知识点" : "自定义标签")
      + (link.scope?.subquestions ? ` · 第 ${link.scope.subquestions.join("、")} 问` : " · 整题")));
    tagHoverPanel.append(node("p", "library-tag-hover-help", "箭头展开浏览；点击名称替换本题这一条标签。"));
    if (hover.loading) { tagHoverPanel.append(node("p", "helper", "正在读取标签层级…")); positionTagHover(); return; }
    if (hover.error) {
      tagHoverPanel.append(node("p", "library-tag-hover-status", hover.error));
      const retry = node("button", "button button-small", "重试读取"); retry.type = "button";
      retry.addEventListener("click", () => { const saved = { ...hover }; closeTagHover(); void openTagHover(saved.publicationId, saved.link, saved.anchor, saved.pinned); }); tagHoverPanel.append(retry); return;
    }
    const paths = node("div", "library-tag-hover-paths"), ancestors = tagAncestorPaths(current.id);
    for (const path of ancestors.paths) {
      const row = node("div", "library-tag-hover-path");
      path.forEach((tag, index) => {
        if (index) row.append(node("span", "", "›"));
        const button = node("button", "library-tag-hover-name" + (tag.id === current.id ? " current" : ""), tag.name);
        button.type = "button"; button.disabled = busy || Boolean(attempt) || tag.id === current.id || !tag.active;
        button.addEventListener("click", () => replaceInlineTag(hover.publicationId, hover.sourceTagId, tag)); row.append(button);
      }); paths.append(row);
    }
    if (ancestors.hasMore) paths.append(node("small", "", "还有其他归属路径，可在上级中逐层展开。")); tagHoverPanel.append(paths);
    const browseBranch = (id, direction, trail = []) => {
      const list = node("div", "library-tag-hover-branch"), expanded = direction === "up" ? hover.up : hover.down;
      for (const tag of tagHierarchyRows(id, direction)) {
        if (trail.includes(tag.id)) continue;
        const key = [...trail, tag.id].join("/"), children = tagHierarchyRows(tag.id, direction), open = expanded.has(key);
        const row = node("div", "library-tag-hover-row"), arrow = node("button", "library-tag-hover-arrow", children.length ? (open ? "▾" : "▸") : "·");
        arrow.type = "button"; arrow.disabled = !children.length; arrow.setAttribute("aria-label", `${open ? "收起" : "展开"}${tag.name}的${direction === "up" ? "上级" : "下级"}`); arrow.setAttribute("aria-expanded", String(open));
        arrow.addEventListener("click", () => { if (open) expanded.delete(key); else expanded.add(key); renderTagHover(); });
        const name = node("button", "library-tag-hover-name", tag.name); name.type = "button"; name.dataset.replaceTagId = tag.id;
        name.disabled = busy || Boolean(attempt) || !tag.active; name.title = `将本题的「${current.name}」替换为「${tag.name}」`;
        name.addEventListener("click", () => replaceInlineTag(hover.publicationId, hover.sourceTagId, tag));
        row.append(arrow, name, node("small", "library-tag-hover-count", `${Number(tag.subtree_count ?? tag.count) || 0} 题`)); list.append(row);
        if (open) list.append(browseBranch(tag.id, direction, [...trail, tag.id]));
      }
      return list;
    };
    for (const [direction, title] of [["up", "上级 · 可泛化"], ["down", "下级 · 可细化"]]) {
      const section = node("section", "library-tag-hover-section"); section.append(node("h4", "", title));
      const branch = browseBranch(current.id, direction, [current.id]);
      section.append(branch.childNodes.length ? branch : node("p", "helper", direction === "up" ? "已是最上级" : "暂时没有下级")); tagHoverPanel.append(section);
    }
    const methods = (current.related_method_ids || []).map(hierarchyTag).filter(tag => tag?.active);
    if (current.kind === "knowledge" && methods.length) {
      const section = node("section", "library-tag-hover-section"); section.append(node("h4", "", "相关方法 · 添加到本题"));
      for (const method of methods) {
        const button = node("button", "button button-small library-tag-hover-method", `＋ ${method.name}`); button.type = "button"; button.disabled = busy || Boolean(attempt);
        button.addEventListener("click", () => { closeTagHover(); void openTagEditor(state.catalog.get(hover.publicationId), { query: method.name }); }); section.append(button);
      } tagHoverPanel.append(section);
    }
    if (link.rationale) tagHoverPanel.append(node("p", "library-tag-hover-rationale", link.rationale));
    const saved = inlineTagStates.get(hover.publicationId), footer = node("footer", "library-tag-hover-footer");
    if (saved?.message) footer.append(node("span", "library-tag-hover-status", saved.message));
    if (saved?.operationId) { const undo = node("button", "button button-small", "撤销"); undo.type = "button"; undo.disabled = busy; undo.addEventListener("click", () => undoInlineTag(item)); footer.append(undo); }
    if (attempt) { const retry = node("button", "button button-small", "核实上次操作"); retry.type = "button"; retry.disabled = busy; retry.addEventListener("click", () => submitInlineTagAttempt(item, attempt)); footer.append(retry); }
    const find = node("button", "button button-quiet button-small", "查找同标签题目"); find.type = "button"; find.disabled = busy || Boolean(attempt); find.addEventListener("click", () => { closeTagHover(); browseTag(current); }); footer.append(find);
    const map = node("button", "button button-quiet button-small", "查看标签地图"); map.type = "button"; map.id = "libraryTagMapEntry"; map.disabled = busy || Boolean(attempt);
    map.addEventListener("click", () => {
      const context = { publicationId: hover.publicationId, tagId: hover.sourceTagId, label: `第 ${item?.number || ""} 题`, source: item?.source_filename || "" };
      closeTagHover(); void openTagManager({ view: "map", tagId: current.id, questionContext: context });
    }); footer.append(map);
    tagHoverPanel.append(footer); tagHoverPanel.scrollTop = scrollTop; positionTagHover();
  }
  async function replaceInlineTag(publicationId, fromTagId, toTag) {
    const item = state.catalog.get(publicationId); if (!item || fromTagId === toTag.id || inlineTagLocks.has(publicationId)) return false;
    const prior = inlineTagStates.get(publicationId); if (prior?.attempt) { toast("先核实上次标签操作，再继续替换。", "error"); return false; }
    const fromTag = item.tag_assignments?.find(link => link.tag.id === fromTagId)?.tag;
    if (!fromTag || fromTag.kind !== toTag.kind) { toast("只能校正同一类型的标签；相关方法请使用添加入口。", "error"); return false; }
    if (tagHover) tagHover.pinned = true;
    return submitInlineTagAttempt(item, { tagId: fromTagId, tag: fromTag, message: `已将「${fromTag.name}」改为「${toTag.name}」`, payload: {
      publication_ids: [publicationId], replace: { from_tag_id: fromTagId, to_tag_id: toTag.id },
      expected_revisions: { [publicationId]: item.tag_revision }, expected_catalogue_revision: tagCatalogue.revision, request_id: tagRequestId() } });
  }
  document.addEventListener("pointerdown", event => {
    if (!tagHover || tagHoverPanel?.contains(event.target) || event.target.closest("[data-tag-hover]")) return;
    closeTagHover();
  });
  document.addEventListener("keydown", event => {
    if (event.key !== "Escape" || event.isComposing || !tagHover) return;
    event.preventDefault(); event.stopImmediatePropagation(); closeTagHover({ restoreFocus: true });
  }, true);
  window.addEventListener("resize", positionTagHover);
  window.addEventListener("scroll", positionTagHover, { passive: true, capture: true });
  function tagTarget(item) { return item ? [item.id] : Array.from(state.selected); }
  function ensureTagDialog() {
    if (tagDialog) return tagDialog;
    tagDialog = node("dialog", "tag-picker-dialog"); tagDialog.id = "tagPickerDialog";
    const header = node("header", "tag-picker-head"), title = node("div");
    const heading = node("h2", "", "添加标签"); heading.id = "tagPickerTitle";
    // 1.25.94：提示语跟单题那边一样一句话 —— 两处是同一件事，别一个说「点击立即保存」、
    // 一个说「点一下贴上，再点一下拿掉」。
    const subtitle = node("p", "tag-picker-subtitle", "点一下贴上，再点一下拿掉。"); subtitle.id = "tagPickerSubtitle";
    title.append(heading, subtitle);
    const close = node("button", "button", "关闭"); close.type = "button"; close.addEventListener("click", function() { tagDialog.close(); });
    header.append(title, close);
    // 1.25.94：右上角那个孤零零的「新建标签」按钮去掉了 —— 新建入口统一放在列表最后一条，
    // 跟单题那边一模一样（「新建「XXX」并贴上」）。
    const search = node("input", "tag-picker-search"); search.id = "tagPickerSearch"; search.type = "search"; search.placeholder = "搜索名称、别名或说明";
    search.addEventListener("input", function() { tagPickerLanding = !search.value.trim(); renderTagPicker(); });
    const quick = node("nav", "tag-picker-quick"); quick.id = "tagPickerQuick";
    const body = node("div", "tag-picker-body"), groups = node("nav", "tag-picker-groups"), list = node("div", "tag-picker-list");
    groups.id = "tagPickerGroups"; list.id = "tagPickerList"; body.append(groups, list);
    const footer = node("footer", "tag-picker-foot"), status = node("span", "tag-picker-save-state"), undo = node("button", "button button-small", "撤销上次修改");
    status.id = "tagPickerStatus"; undo.id = "tagPickerUndo"; undo.type = "button"; undo.hidden = true; undo.addEventListener("click", undoTagOperation); footer.append(status, undo);
    const retry = node("button", "button button-small", "核实上次操作"); retry.id = "tagPickerRetry"; retry.type = "button"; retry.hidden = true;
    retry.addEventListener("click", () => { if (pickerAttempt) void toggleTag(pickerAttempt.tag, pickerAttempt.remove, { attempt: pickerAttempt }); }); footer.append(retry);
    const now = node("div", "tag-picker-now"); now.id = "tagPickerNow";
    const more = node("div", "tag-picker-more"); more.id = "tagPickerMore";
    const moreTitle = node("h3", "tag-picker-block-title");
    moreTitle.append(node("b", "", "想加的"), node("small", "", "点一下贴上，再点一下拿掉"));
    more.append(moreTitle);
    tagDialog.append(header, now, more, search, quick, body, footer); document.body.append(tagDialog); return tagDialog;
  }
  async function openTagEditor(item, options = {}) {
    if (item && inlineTagStates.get(item.id)?.attempt) { toast("先核实上次标签操作，再添加其他标签。", "error"); return; }
    const dialog = ensureTagDialog(); tagTargetIds = tagTarget(item); if (!tagTargetIds.length) return;
    if (pickerAttempt && JSON.stringify(tagTargetIds) !== JSON.stringify(pickerAttempt.payload.publication_ids)) {
      tagTargetIds = pickerAttempt.payload.publication_ids;
      toast("先核实上次标签操作，再切换操作范围。", "error");
    }
    if (tagTargetIds.length > 500) { toast("一次最多整理 500 题，请减少勾选后重试。", "error"); return; }
    $("tagPickerTitle").textContent = pickerAttempt ? `核实上次标签操作（${tagTargetIds.length} 题）` : item ? `${sourceLocator(item)}的标签` : `整理勾选的 ${tagTargetIds.length} 题标签`;
    $("tagPickerSubtitle").textContent = item
      ? "点一下贴上，再点一下拿掉。要采纳 AI 的建议，在右边详情面板上做。" : "点一下贴上，再点一下拿掉。";
    tagDialog.classList.add("loading");
    try {
      const ids = tagTargetIds.join(","), pair = await Promise.all([loadTagCatalogue(), tagRequest("/api/library/tags/assignments/batch?ids=" + encodeURIComponent(ids))]);
      tagRevisions = {}; tagMemberships = {};
      Object.entries(pair[1].items || {}).forEach(function(entry) {
        tagRevisions[entry[0]] = entry[1].revision;
        tagMemberships[entry[0]] = new Set(entry[1].assignments.filter(function(row) { return !row.needs_review; }).map(function(row) { return row.tag.id; }));
      });
      tagActiveSection = "all"; tagPickerView = "all"; tagUndoId = ""; $("tagPickerSearch").value = options.query || "";
      // 1.25.94：打开时先落在「最近用过的 + 收藏」，不铺满两百多条；要逛全部，
      // 点左边某一章，或点上面的「全部标签」。
      tagPickerLanding = !($("tagPickerSearch").value || "").trim();
      $("tagPickerStatus").textContent = tagTargetIds.length === 1 ? "单题" : "已选 " + tagTargetIds.length + " 题"; $("tagPickerUndo").hidden = true;
      $("tagPickerRetry").hidden = !pickerAttempt;
      renderTagPicker(); if (!dialog.open) dialog.showModal(); $("tagPickerSearch").focus();
    } catch (error) { toast(error.message + " 请刷新后重试。", "error"); }
    finally { tagDialog.classList.remove("loading"); }
  }
  function renderTagPickerNow() {
    // 这个窗口只管「改标签」：已经贴上的、想加的。
    // 「核对 AI 建议」是完整一件事 —— 看它建议了什么、觉得名字不对就改、然后采纳或拒绝。
    // 它以前被拆成两半：右侧面板只给一个「去核对」的按钮，其余都在这个窗口里，
    // 于是看建议要点一次、改完名再采纳又要跳回来。
    // 现在整件事都在右边详情面板上做完，这个窗口不再重复摆一套 ——
    // 同一个决定只有一个地方能点，两边各点一次还会打架。
    const box = $("tagPickerNow"); if (!box) return;
    box.replaceChildren();
    if (tagTargetIds.length !== 1) { box.hidden = true; return; }
    box.hidden = false;
    const id = tagTargetIds[0], item = state.catalog.get(id);
    if (!item) return;
    const saving = tagDialog.classList.contains("saving");
    const owned = Array.from(tagMemberships[id] || [])
      .map(tagId => (tagCatalogue.tags || []).find(tag => tag.id === tagId)).filter(Boolean);
    const current = node("section", "tag-picker-block");
    const currentTitle = node("h3", "tag-picker-block-title");
    currentTitle.append(node("b", "", "已经在这道题上"), node("small", "", owned.length ? owned.length + " 个" : "还没有标签"));
    const chips = node("div", "tag-picker-current");
    if (!owned.length) chips.append(node("p", "tag-picker-hint", "还没有标签。往下挑一个，或者直接采纳 AI 的建议。"));
    owned.forEach(function(tag) {
      const chip = node("span", "tag-picker-current-chip");
      // 1.25.93：窗口里"已经在这道题上"的那几颗，跟题卡、详情、目录里是同一个颜色。
      const ownedColor = workspace.tagColor(tag, tagCatalogue.tags || []);
      if (ownedColor) chip.style.setProperty("--tag-color", ownedColor);
      chip.append(node("span", "", tag.name));
      const drop = node("button", "tag-picker-current-drop", "×"); drop.type = "button";
      drop.title = "从这道题移除「" + tag.name + "」"; drop.setAttribute("aria-label", drop.title);
      drop.disabled = saving; drop.addEventListener("click", () => void toggleTag(tag, true));
      chip.append(drop); chips.append(chip);
    });
    current.append(currentTitle, chips); box.append(current);
    // 这里不摆建议清单本身：一份同样的内容出现在两个地方，看两遍还得对得上两份，
    // 改了一处另一处就过期了。这里只留一条指路，说明去哪儿核对。
    if (!item.tag_suggestion) return;
    const suggestion = item.tag_suggestion;
    const pendingCount = suggestion.status === "pending"
      ? (suggestion.suggestions || []).filter(entry => !entry.decision).length : 0;
    const ai = node("section", "tag-picker-block");
    const aiTitle = node("h3", "tag-picker-block-title");
    const note = pendingCount ? pendingCount + " 条待核对 · 在右边详情面板上核对"
      : { queued: "排队中", running: "生成中", review: "暂不能判断", no_match: "没有合适的标签", failed: "生成失败", stale: "依据已变化" }[suggestion.status] || "";
    aiTitle.append(node("b", "", "AI 建议的"), node("small", "", note));
    const go = node("button", "button button-small", "去右边面板核对");
    go.type = "button";
    go.title = "关掉这个窗口，右边详情面板上会直接列出 AI 建议的标签，可以改名、采纳或拒绝";
    go.addEventListener("click", function() { tagDialog.close(); focusInspectorTag(item); });
    ai.append(aiTitle, go); box.append(ai);
  }
  const kindLabels = { knowledge: "知识点", method: "解题方法", custom: "自定义", legacy: "历史标签" };
  function tagChildrenIndex() {
    const children = new Map();
    (tagCatalogue.tags || []).forEach(function(tag) {
      (tag.parent_ids || []).forEach(function(pid) {
        if (!children.has(pid)) children.set(pid, []);
        children.get(pid).push(tag.id);
      });
    });
    return children;
  }
  function tagSubtree(id, children) {
    const seen = new Set([id]), todo = [id];
    while (todo.length) (children.get(todo.pop()) || []).forEach(function(child) { if (!seen.has(child)) { seen.add(child); todo.push(child); } });
    return seen;
  }
  function tagTrail(tag, byId) {
    const names = [], seen = new Set([tag.id]), todo = [...(tag.parent_ids || [])];
    while (todo.length) {
      const parent = byId.get(String(todo.pop()));
      if (!parent || seen.has(parent.id)) continue;
      seen.add(parent.id); names.unshift(parent.name); todo.push(...(parent.parent_ids || []));
    }
    return names;
  }
  function renderTagPicker() {
    renderTagPickerNow();
    if (!tagDialog) return;
    const groupBox = $("tagPickerGroups"), list = $("tagPickerList"), quick = $("tagPickerQuick"); if (!groupBox || !list || !quick) return;
    const groupScrollTop = groupBox.scrollTop, groupScrollLeft = groupBox.scrollLeft;
    quick.replaceChildren();
    [{ id: "all", name: "全部标签" }, { id: "favorite", name: "收藏" }, { id: "recent", name: "最近使用" }].forEach(function(view) {
      // 1.25.94：落地页还没选任何一种看法时，别让「全部标签」亮着 —— 亮着就是骗人，
      // 列表上摆的是「最近用过的 + 收藏」。
      const active = tagPickerView === view.id && !tagPickerLanding;
      const button = node("button", "tag-group-button" + (active ? " active" : ""), view.name);
      button.type = "button";
      button.addEventListener("click", function() { tagPickerView = view.id; tagActiveSection = "all"; tagPickerLanding = false; renderTagPicker(); });
      quick.append(button);
    });
    const byId = new Map((tagCatalogue.tags || []).map(function(tag) { return [String(tag.id), tag]; }));
    const children = tagChildrenIndex();
    groupBox.replaceChildren();
    const allButton = node("button", "tag-group-button" + (tagActiveSection === "all" ? " active" : ""), "全部章节");
    allButton.type = "button"; allButton.addEventListener("click", function() { tagPickerView = "all"; tagActiveSection = "all"; tagPickerLanding = false; renderTagPicker(); }); groupBox.append(allButton);
    // 1.25.93：左栏原来把二十来个顶层标签平铺着排，知识点和解题方法混在一起，只能靠名字
    // 前缀去分是哪一类。现在按类型分组，跟标签管理页一致：先看是哪一类，再在类里挑。
    const rootTags = (tagCatalogue.tags || []).filter(function(tag) {
      return tag.active !== false && !(tag.parent_ids || []).some(function(pid) { return byId.has(String(pid)); });
    }).sort(function(left, right) {
      return left.name.localeCompare(right.name, "zh-CN");
    });
    ["knowledge", "method", "custom", "legacy"].forEach(function(kind) {
      const rows = rootTags.filter(function(tag) { return tag.kind === kind; });
      if (!rows.length) return;
      groupBox.append(node("span", "tag-picker-group-title", kindLabels[kind] || "标签"));
      rows.forEach(function(tag) {
        const button = node("button", "tag-group-button" + (tagActiveSection === String(tag.id) ? " active" : ""), tag.name);
        button.title = (kindLabels[tag.kind] || "标签") + " · 连同下面 " + (tagSubtree(String(tag.id), children).size - 1) + " 个下级标签";
        button.type = "button"; button.addEventListener("click", function() { tagPickerView = "all"; tagActiveSection = String(tag.id); tagPickerLanding = false; renderTagPicker(); }); groupBox.append(button);
      });
    });
    groupBox.scrollTop = groupScrollTop; groupBox.scrollLeft = groupScrollLeft;
    const query = String($("tagPickerSearch").value || "").trim().normalize("NFKC").toLocaleLowerCase();
    const active = tagActiveSection === "all" ? null : tagSubtree(tagActiveSection, children);
    const matchesText = function(tag) {
      const trail = tagTrail(tag, byId).join(" ");
      const text = [tag.name, tag.description, tag.conditions, ...(tag.aliases || []), trail].join(" ").normalize("NFKC").toLocaleLowerCase();
      return !query || text.includes(query);
    };
    let rows;
    if (tagPickerView === "recent") {
      // 1.25.94：「最近使用」跟单题那边共用同一份，顺序也一样。
      rows = recentTagsForAdd().filter(matchesText);
    } else {
      rows = (tagCatalogue.tags || []).filter(function(tag) {
        if (!tag.active) return false;
        if (tagPickerView === "favorite" && !tag.favorite) return false;
        if (!query && tagPickerView === "all" && active && !active.has(String(tag.id))) return false;
        return matchesText(tag);
      });
    }
    // 1.25.94：落地页 —— 先摆「最近用过的」和「收藏」，不铺满两百多条。
    // 以前一打开就是两百六十三条密密麻麻地摊在这儿，跟单题那边「打字才出候选」
    // 是两套完全不同的习惯；现在两边先给同一份「最近用过的」。
    const landing = tagPickerLanding && !query && tagActiveSection === "all" && tagPickerView === "all";
    const landingGroups = [];
    if (landing) {
      const recent = recentTagsForAdd();
      const favorites = (tagCatalogue.tags || []).filter(function(tag) { return tag.active !== false && tag.favorite; });
      if (recent.length) landingGroups.push({ title: "最近用过的", tags: recent });
      if (favorites.length) landingGroups.push({ title: "收藏", tags: favorites });
    }
    const scrollTop = list.scrollTop;
    list.replaceChildren();
    const renderRow = function(tag) {
      const count = tagTargetIds.reduce(function(total, id) { return total + (tagMemberships[id] && tagMemberships[id].has(tag.id) ? 1 : 0); }, 0);
      const single = tagTargetIds.length === 1;
      // 1.25.93：这三句原来说的是「这个标签」怎么样 —— 老师读起来会以为库里没这个标签。
      // 改成说「这几道题」怎么样，指的就是这次要整理的那几道题。
      const total = tagTargetIds.length;
      const text = single
        ? (count ? "✓ 已贴上" : "贴上")
        : count === total ? total + " 道都有" : count ? total + " 道里有 " + count + " 道" : total + " 道里都没有";
      const button = node("button", "tag-picker-row" + (count === tagTargetIds.length ? " active" : count ? " mixed" : ""));
      // 1.25.93：颜色统一算（自己设的 → 同型祖先 → 按类型/学段），跟教材目录、标签管理、
      // 题目详情、题卡里那颗是同一个色 —— 以前这里只看标签自己有没有设色，而老师的标签
      // 几乎都没设过，于是这一栏整片是灰的。
      const rowColor = workspace.tagColor(tag, tagCatalogue.tags || []);
      if (rowColor) button.style.setProperty("--tag-color", rowColor);
      button.type = "button"; button.disabled = tagDialog.classList.contains("saving");
      const title = node("span", "tag-picker-row-title");
      // 名字前加一颗彩色圆点：跟标签管理列表、教材目录里的标签长得一样。
      const nameLine = node("span", "tag-picker-row-name");
      const dot = node("span", "tag-picker-dot");
      if (rowColor) dot.style.setProperty("--tag-color", rowColor);
      nameLine.append(dot, node("strong", "", tag.name));
      // 1.25.94：一行只写「圆点 + 名字 + 上级路径」，跟单题那边同款；
      // 原来那个「知识点 · 初中 › 方程与不等式」的类型前缀和那段说明都挪到悬停里。
      const pathText = tagPathText(tag);
      title.append(nameLine, node("small", "tag-picker-row-path", pathText || (kindLabels[tag.kind] || "标签")));
      button.append(title, node("span", "tag-picker-row-state", text));
      button.title = tagRowTitle(tag);
      button.addEventListener("click", function() { void toggleTag(tag, count === tagTargetIds.length); });
      if (!single && count > 0 && count < tagTargetIds.length) {
        const mixed = node("div", "tag-picker-mixed-row"), remove = node("button", "button button-small", "全部移除"); remove.type = "button";
        button.querySelector(".tag-picker-row-state").textContent = text + " · 全部添加";
        remove.disabled = tagDialog.classList.contains("saving"); remove.addEventListener("click", () => void toggleTag(tag, true)); mixed.append(button, remove);
        return mixed;
      }
      return button;
    };
    if (landing) {
      if (!landingGroups.length) {
        list.append(node("p", "library-empty", "这里空着：先在上面搜一个标签名，或者从左边挑一章。"));
      } else {
        landingGroups.forEach(function(group) {
          list.append(node("span", "tag-picker-group-title", group.title));
          group.tags.forEach(function(tag) { list.append(renderRow(tag)); });
        });
      }
    } else if (!rows.length) {
      list.append(node("p", "library-empty", query ? "没有找到这个标签。" : "还没有可用标签。"));
    } else {
      rows.forEach(function(tag) { list.append(renderRow(tag)); });
    }
    // 1.25.94：新建入口统一放在列表最后一条（「新建「XXX」并贴上」），
    // 跟单题那边一样；右上角那个孤零零的「新建标签」按钮已经去掉。
    if (query) {
      const trimmed = $("tagPickerSearch").value.trim();
      const exact = (tagCatalogue.tags || []).find(function(tag) { return tag.active !== false
        && String(tag.name).toLowerCase() === trimmed.toLowerCase(); });
      if (!exact) {
        const create = node("button", "tag-picker-row is-create");
        create.type = "button";
        // 1.25.94：跟单题那边同款 —— 一行就是「名字」，圆点留给真标签。
        const createNameLine = node("span", "tag-picker-row-name");
        createNameLine.append(node("span", "library-inline-add-name", `新建「${trimmed.slice(0, 30)}」并贴上`));
        const createTitle = node("span", "tag-picker-row-title");
        createTitle.append(createNameLine);
        create.append(createTitle, node("span", "tag-picker-row-state", "建好就贴上"));
        create.title = "目录里没有这个标签；建好就贴到这次整理的这几道题上";
        create.addEventListener("click", function() { openTagCatalogueEditor(null, true); });
        list.append(create);
      }
    }
    list.scrollTop = scrollTop;
  }
  async function toggleTag(tag, remove, options = {}) {
    if (tagDialog.classList.contains("saving")) return false; tagDialog.classList.add("saving");
    try {
      if (pickerAttempt && !options.attempt) { toast("上次保存结果尚未核实，请点“核实上次操作”。", "error"); return false; }
      let scope = options.scope || { whole: true };
      if (!remove && tag.kind === "method" && !options.scope && !options.attempt?.payload) {
        const answer = window.prompt("这个方法用于整题，还是只用于某些小问？留空表示整题；例如输入 1,2 表示第 1、2 问。", "");
        if (answer === null) return false;
        if (answer.trim()) {
          const parts = answer.split(/[，,、\s]+/).filter(Boolean);
          if (parts.some(function(part) { return !/^[1-9][0-9]?$/.test(part); }) || new Set(parts).size !== parts.length) {
            toast("请输入 1 到 99 的不重复小问编号。", "error"); return false;
          }
          scope = { subquestions: parts };
        }
      }
      const payload = options.attempt?.payload || {
        publication_ids: tagTargetIds, add: remove ? [] : [tag.id], remove: remove ? [tag.id] : [],
        scopes: remove ? {} : { [tag.id]: scope }, expected_revisions: { ...tagRevisions }, request_id: tagRequestId()
      };
      if (options.attempt && !options.attempt.payload) options.attempt.payload = payload;
      pickerAttempt = { tag, remove, payload }; $("tagPickerRetry").hidden = true;
      const result = await tagRequest("/api/library/tags/assignments/batch", { method: "POST", body: JSON.stringify(payload) });
      pickerAttempt = null;
      payload.publication_ids.forEach(function(id) { tagRevisions[id] = result.revisions[id]; if (remove) tagMemberships[id]?.delete(tag.id); else tagMemberships[id]?.add(tag.id); });
      let refreshFailed = false;
      try {
        const current = await tagRequest("/api/library/tags/assignments/batch?ids=" + encodeURIComponent(payload.publication_ids.join(",")));
        Object.entries(current.items || {}).forEach(([id, row]) => { tagRevisions[id] = row.revision; tagMemberships[id] = new Set(row.assignments.filter(link => !link.needs_review).map(link => link.tag.id)); });
      } catch (_) { refreshFailed = true; }
      tagUndoId = result.operation_id; $("tagPickerUndo").hidden = false;
      $("tagPickerStatus").textContent = remove ? "已从本次选题移除「" + tag.name + "」" : "已添加「" + tag.name + "」";
      if (refreshFailed) $("tagPickerStatus").textContent += "；已保存，当前状态载入失败，请重新打开标签窗口";
      try { const recent = JSON.parse(localStorage.getItem("qb-library-recent-tags") || "[]").filter(function(id) { return id !== tag.id; }); recent.push(tag.id); localStorage.setItem("qb-library-recent-tags", JSON.stringify(recent.slice(-20))); } catch (_) {}
      renderTagPicker(); await refreshTaggedPublications(payload.publication_ids, result);
      return true;
    } catch (error) {
      if (error.status && error.status < 500) pickerAttempt = null;
      $("tagPickerRetry").hidden = !pickerAttempt;
      if (options.throwOnError) throw error;
      toast(error.message + (pickerAttempt ? " 请核实上次操作，已保留原请求。" : " 请刷新标签后重试。"), "error"); return false;
    }
    finally { tagDialog.classList.remove("saving"); renderTagPicker(); }
  }
  async function undoTagOperation() {
    if (!tagUndoId) return;
    try { const result = await tagRequest("/api/library/tags/undo", { method: "POST", body: JSON.stringify({ operation_id: tagUndoId }) });
      const ids = tagTargetIds.slice(); tagUndoId = ""; await refreshTaggedPublications(ids, result);
      const first = ids.length === 1 ? state.catalog.get(ids[0]) : null; await openTagEditor(first);
    } catch (error) { toast(error.message + " 请刷新后重试。", "error"); }
  }
  async function catalogueAction(action, fields) {
    if (catalogueUnknown) throw new Error("上次目录操作结果尚未核实，请先点“核实上次目录操作”");
    const signature = JSON.stringify({ action, ...fields, revision: tagCatalogue.revision });
    const payload = catalogueAttempts.get(signature) || { action, ...fields, revision: tagCatalogue.revision, request_id: tagRequestId() };
    catalogueAttempts.set(signature, payload);
    let result;
    try { result = await tagRequest("/api/library/tags", { method: "POST", body: JSON.stringify(payload) }); catalogueAttempts.delete(signature); }
    catch (error) {
      if (error.status && error.status < 500) catalogueAttempts.delete(signature);
      else { catalogueUnknown = payload; if ($("tagCatalogueRetry")) $("tagCatalogueRetry").hidden = false; }
      throw error;
    }
    tagCatalogue = result.catalogue || await loadTagCatalogue();
    if (tagDialog?.open && result.operation_id) {
      tagUndoId = result.operation_id; $("tagPickerUndo").hidden = false;
      $("tagPickerStatus").textContent = "已保存，可撤销";
    }
    if (tagManagerDialog) void loadTagOperationHistory();
    return result;
  }
  async function deleteCatalogueTag(tag) {
    try {
      const impact = await tagRequest("/api/library/tags/impact?action=delete_tag&tag_id=" + encodeURIComponent(tag.id));
      if (impact.assignment_count && !window.confirm(`删除标签「${tag.name}」？这会从 ${impact.question_count} 道当前题和 ${impact.historical_count} 道历史版本中移除，共 ${impact.assignment_count} 条关联。题面和答案不变，操作可撤销。`)) return false;
      const result = await catalogueAction("delete_tag", { tag_id: tag.id, impact_token: impact.token, confirmed: true });
      await loadTagCatalogue(); renderTagManager(); await loadTagOperationHistory();
      if (tagDialog?.open) renderTagPicker();
      toast("标签已从目录和题目关联中删除，可在操作记录中撤销。", "success");
      return result;
    } catch (error) { toast(error.message + " 标签及题目内容没有被覆盖。", "error"); return false; }
  }
  async function startEmptyTagCatalogue() {
    try {
      const impact = await tagRequest("/api/library/tags/impact?action=reset_empty");
      const details = impact.question_count || impact.historical_count
        ? `\n将清除 ${impact.tag_count} 个标签和 ${impact.question_count} 道当前题目的 ${impact.assignment_count} 条关联；另有 ${impact.historical_count} 道历史版本受影响。操作可撤销。`
        : "\n当前目录为空。确认后会标记为已初始化，不会自动导入系统标签。";
      if (!window.confirm((impact.tag_count ? "清空标签目录？" : "从空白目录开始？") + details)) return false;
      const result = await catalogueAction("reset_empty", { impact_token: impact.token, confirmed: true });
      if (tagDialog?.open) { renderTagPicker(); }
      if (tagManagerDialog?.open) { renderTagManager(); await loadTagOperationHistory(); }
      toast("目录已清空，可从头建立；需要时可以撤销。", "success");
      if (result.operation_id && tagDialog?.open) { tagUndoId = result.operation_id; $("tagPickerUndo").hidden = false; }
      return result;
    } catch (error) { toast(error.message + " 目录没有被覆盖。", "error"); return false; }
  }
  // 1.26.6：照着课本目录写一份教材目录。
  // 群里那位同学的原话：「目录能不能自己根据教材目录来编写，现在根据标签模板生成的
  // 目录感觉还是不够细，也不太自由」—— 一个个建标签太慢，所以这里把课本目录的
  // **文字**贴进来，解析成一棵树，看一眼预览再确认。
  function tocRenderPreview(box, parsed) {
    box.replaceChildren();
    if (!parsed.count) {
      box.append(node("p", "helper", "还没认出目录。把课本目录的文字贴进来（拍照转文字、复制都行）。"));
      return;
    }
    box.append(node("p", "helper", `认出 ${parsed.count} 个目录节点。确认后一次建好；已有的同名目录会直接接上，不重复建。`));
    const list = node("div", "library-toc-tree");
    (window.QBTextbookToc?.flatten(parsed.roots) || []).forEach(entry => {
      const row = node("p", "library-toc-row");
      row.style.paddingLeft = (entry.depth * 16) + "px";
      row.append(node("span", "", entry.name));
      list.append(row);
    });
    box.append(list);
  }
  async function openTextbookTocDialog() {
    const dialog = node("dialog", "tag-picker-dialog library-toc-dialog");
    const header = node("header", "tag-picker-head"), intro = node("div");
    intro.append(node("h2", "", "按课本目录新建"),
      node("p", "tag-picker-subtitle", "把课本目录贴进来 —— 抄一遍、复制粘贴、拍照转文字都行。先看预览，确认了才建。"));
    const close = node("button", "button", "关闭"); close.type = "button"; header.append(intro, close);
    const body = node("div", "library-toc-body");
    const area = node("textarea", "library-toc-text"); area.id = "libraryTocText"; area.rows = 12;
    area.placeholder = "第一章 集合\n1.1 集合的含义\n1.2 外集\n第二章 一元二次函数\n2.1 二次函数的图象";
    const preview = node("div", "library-toc-preview");
    const parsed = () => (window.QBTextbookToc?.parse(area.value) || { roots: [], count: 0, ignored: 0 });
    const update = () => tocRenderPreview(preview, parsed());
    area.addEventListener("input", update);
    body.append(node("p", "helper", "认得这些写法：「第一章 集合」「1 探索勾股定理」「1.1 集合的含义」「（一）集合的含义」。"),
      area, preview);
    const footer = node("footer", "tag-picker-foot"), status = node("span", "helper", "还没贴目录。"),
      cancel = node("button", "button", "取消"), apply = node("button", "button button-primary", "建好这份目录");
    cancel.type = "button"; apply.type = "button"; footer.append(status, cancel, apply);
    dialog.append(header, body, footer); document.body.append(dialog);
    const closeDialog = () => dialog.close();
    close.addEventListener("click", closeDialog); cancel.addEventListener("click", closeDialog);
    dialog.addEventListener("close", () => { dialog.remove(); });
    update();
    apply.addEventListener("click", async () => {
      const result = parsed();
      if (!result.count) { status.textContent = "还没认出目录内容。"; return; }
      apply.disabled = true; status.textContent = "正在建…";
      try {
        await catalogueAction("create_tags_batch", { kind: "knowledge", nodes: result.roots });
        toast(`教材目录建好了：新增 ${result.count} 个节点。`, "success");
        await loadTagCatalogue();
        directory.tags = [];
        directory.open.clear(); directory.showAll.clear();
        await directoryLoad().then(directoryRender);
        dialog.close();
      } catch (error) {
        status.textContent = error.message || "没能建好，目录没有改动。";
        apply.disabled = false;
      }
    });
    dialog.showModal();
    area.focus();
  }
  async function openTagTemplates() {    try {
      const data = await tagRequest("/api/library/tags/templates");
      const dialog = node("dialog", "tag-picker-dialog tag-template-dialog"); tagTemplateDialog = dialog;
      const header = node("header", "tag-picker-head"), intro = node("div");
      intro.append(node("h2", "", "系统模板"), node("p", "tag-picker-subtitle", "预览不会修改目录。导入会增补所选章节的层级关系，保留现有改名和上下级；需要的上级会一并导入。"));
      const close = node("button", "button", "关闭"); close.type = "button"; header.append(intro, close);
      const packages = node("nav", "tag-template-packages");
      const sectionChecks = new Map();
      const blueprint = new Map((data.tags || []).map(tag => [tag.key, tag]));
      const templatePaths = tag => {
        const paths = [], todo = [{ tag, trail: [] }];
        while (todo.length && paths.length < 6) {
          const current = todo.pop(); if (current.trail.some(value => value.key === current.tag.key)) continue;
          const path = [current.tag, ...current.trail], parents = (current.tag.parent_keys || []).map(key => blueprint.get(key)).filter(Boolean);
          if (!parents.length) paths.push(path.map(value => value.name).join(" › "));
          else parents.forEach(parent => todo.push({ tag: parent, trail: path }));
        }
        return paths;
      };
      const dependencies = node("section", "tag-template-dependencies"); dependencies.id = "tagTemplateDependencies";
      const updateTemplatePreview = () => {
        const sections = new Set(Array.from(sectionChecks.entries()).filter(([, check]) => check.checked).map(([key]) => key));
        const direct = new Set((data.tags || []).filter(tag => tag.section_keys.some(key => sections.has(key))).map(tag => tag.key));
        const included = new Set(direct), todo = Array.from(direct);
        while (todo.length) {
          const tag = blueprint.get(todo.pop());
          (tag?.parent_keys || []).forEach(key => { if (!included.has(key) && blueprint.has(key)) { included.add(key); todo.push(key); } });
        }
        const extra = Array.from(included).filter(key => !direct.has(key)).map(key => blueprint.get(key));
        dependencies.replaceChildren();
        if (!sections.size) { dependencies.append(node("p", "helper", "勾选章节后，这里会显示同时导入的必要上级。")); return; }
        dependencies.append(node("h4", "", `所选章节 ${direct.size} 个标签；必要上级 ${extra.length} 个`));
        if (extra.length) {
          const names = node("div", "tag-template-parent-list");
          extra.forEach(tag => { const chip = node("span", "", tag.name); chip.title = templatePaths(tag).join("\n"); names.append(chip); }); dependencies.append(names);
          dependencies.append(node("p", "helper", "这些上级标签会一并导入；不会额外导入它们所在的未选章节。"));
        }
      };
      (data.packages || []).forEach(function(pkg) {
        const button = node("button", "button button-small", pkg.name + "（" + pkg.tag_count + " 个标签）"); button.type = "button";
        button.addEventListener("click", function() { pkg.section_keys.forEach(function(key) { if (sectionChecks.has(key)) sectionChecks.get(key).checked = true; }); updateTemplatePreview(); }); packages.append(button);
      });
      const allRow = node("label", "tag-template-all"), all = node("input"); all.type = "checkbox";
      all.addEventListener("change", function() { sectionChecks.forEach(function(check) { check.checked = all.checked; }); updateTemplatePreview(); });
      allRow.append(all, node("span", "", "全选所有章节"));
      const list = node("div", "tag-template-list");
      (data.sections || []).forEach(function(section) {
        const detail = node("details", "tag-template-group"), summary = node("summary"), check = node("input"); check.type = "checkbox";
        check.addEventListener("click", function(event) { event.stopPropagation(); });
        check.addEventListener("change", updateTemplatePreview);
        const sectionTags = (data.tags || []).filter(function(tag) { return tag.section_keys.includes(section.key); });
        summary.append(check, node("strong", "", section.name), node("small", "", sectionTags.length + " 个标签"));
        sectionChecks.set(section.key, check);
        const preview = node("div", "tag-template-preview");
        sectionTags.forEach(function(tag) {
          const row = node("p"); row.append(node("b", "", tag.name), node("small", "tag-template-path", templatePaths(tag).join("；")), node("span", "", tag.description || ""));
          const methods = (tag.related_method_keys || []).map(key => blueprint.get(key)?.name).filter(Boolean);
          if (methods.length) row.append(node("small", "tag-template-related", "相关方法：" + methods.join("、") + "（只连接目录中已有或本次选中的方法）"));
          preview.append(row);
        });
        detail.append(summary, preview); list.append(detail);
      });
      const body = node("div", "tag-template-body"); body.append(packages, allRow, dependencies, list); updateTemplatePreview();
      const footer = node("footer", "tag-picker-foot"), status = node("span", "helper", "模板未勾选。"), cancel = node("button", "button", "取消"), apply = node("button", "button button-primary", "导入所选章节");
      cancel.type = "button"; apply.type = "button"; footer.append(status, cancel, apply);
      dialog.append(header, body, footer); document.body.append(dialog);
      const closeDialog = function() { dialog.close(); };
      close.addEventListener("click", closeDialog); cancel.addEventListener("click", closeDialog);
      dialog.addEventListener("close", function() { dialog.remove(); if (tagTemplateDialog === dialog) tagTemplateDialog = null; });
      apply.addEventListener("click", async function() {
        const keys = Array.from(sectionChecks.entries()).filter(([, input]) => input.checked).map(([key]) => key);
        if (!keys.length) { status.textContent = "先选择一个或多个章节。"; return; }
        apply.disabled = true; status.textContent = "正在导入所选模板…";
        try {
          await catalogueAction("apply_template", { section_keys: keys });
          closeDialog(); await loadTagCatalogue(); renderTagPicker(); if (tagManagerDialog?.open) { renderTagManager(); await loadTagOperationHistory(); }
          toast("已把所选模板加入当前目录。", "success");
        } catch (error) { status.textContent = error.message + "；选择仍保留。"; apply.disabled = false; }
      });
      dialog.showModal();
    } catch (error) { toast(error.message, "error"); }
  }
  function openTagCatalogueEditor(record = null, fromPicker = false) {
    const defaults = typeof fromPicker === "object" ? fromPicker : {};
    fromPicker = fromPicker === true;
    if (tagCatalogueEditorDialog?.open || tagDialog?.classList.contains("saving")) return;
    const editing = Boolean(record), label = "标签";
    const dialog = node("dialog", "tag-catalogue-editor-dialog"); dialog.id = "tagCatalogueEditorDialog";
    tagCatalogueEditorDialog = dialog;
    const header = node("header", "tag-picker-head"), heading = node("div");
    heading.append(node("h2", "", (editing ? "编辑" : "新建") + label), node("p", "tag-picker-subtitle",
      "自己建立标签，用上级和下级分层；一个标签可以有多个上级，也可以没有上级。"));
    const close = node("button", "button", "关闭"); close.type = "button"; header.append(heading, close);
    const form = node("form", "tag-catalogue-editor-form"); form.id = "tagCatalogueEditorForm";
    const body = node("div", "tag-catalogue-editor-body");
    const field = function(title, id, control, wide = false) {
      const row = node("label", "tag-catalogue-field" + (wide ? " tag-catalogue-wide" : ""));
      control.id = id; row.append(node("span", "", title), control); body.append(row); return control;
    };
    const name = field(label + "名称", "tagCatalogueName", node("input"), true);
    name.required = true; name.maxLength = 80; name.value = record?.name || (fromPicker ? $("tagPickerSearch")?.value.trim() : "") || "";
    name.placeholder = "例如：课堂例题、易错题";
    const kind = field("标签类型", "tagCatalogueKind", node("select"));
    [["custom", "自定义标签"], ["knowledge", "知识点"], ["method", "解题方法"]].forEach(function(entry) { kind.add(new Option(entry[1], entry[0])); });
    if (record?.kind === "legacy") kind.add(new Option("历史标签", "legacy"));
    kind.value = record?.kind || defaults.kind || "custom"; kind.disabled = editing;
    // 1.25.44：知识点里出现过「不会」这种个人标记 —— 它会混进知识点筛选和 AI 建议，
    // 却不是知识点。新建时提醒一句，并给一键改成「自定义标签」。
    const personalMark = /^(不会|不会做|易错|易错题|重点|难点|粗心|待复习|错题|常考|必考)$/;
    const personalHint = node("small", "tag-catalogue-personal-hint"); personalHint.hidden = true;
    name.parentElement.append(personalHint);
    const syncPersonalHint = () => {
      const looksPersonal = !editing && kind.value === "knowledge" && personalMark.test(name.value.trim());
      personalHint.hidden = !looksPersonal;
      if (!looksPersonal) return;
      const switchKind = node("button", "button button-quiet button-small", "改成自定义标签");
      switchKind.type = "button";
      switchKind.addEventListener("click", () => { kind.value = "custom"; renderParents(); syncPersonalHint(); });
      personalHint.replaceChildren(
        node("span", "", `「${name.value.trim()}」更像个人标记，不是知识点；建成自定义标签就不会混进知识点筛选。`),
        switchKind);
    };
    name.addEventListener("input", syncPersonalHint); kind.addEventListener("change", syncPersonalHint);
    const color = field("颜色（可选）", "tagCatalogueColor", node("select"));
    [["", "默认"], ["#bb575d", "红色"], ["#4f8278", "绿色"], ["#477a9e", "蓝色"], ["#8965a5", "紫色"], ["#bf8545", "橙色"], ["#438b94", "青色"]].forEach(function(entry) { color.add(new Option(entry[1], entry[0])); });
    if (record?.color && !Array.from(color.options).some(function(option) { return option.value === record.color; })) color.add(new Option("当前颜色", record.color));
    color.value = record?.color || "";
    const description = field("简短说明（可选）", "tagCatalogueDescription", node("textarea"), true);
    description.rows = 2; description.maxLength = 300; description.value = record?.description || "";
    const parentChoices = field("上级标签（可多选；留空作为顶级）", "tagCatalogueParents", node("select"), true); parentChoices.multiple = true; parentChoices.size = 5;
    const chosenParents = record?.parent_ids || defaults.parent_ids || [];
    const renderParents = () => {
      const selected = parentChoices.options.length ? Array.from(parentChoices.selectedOptions).map(option => option.value) : chosenParents;
      parentChoices.replaceChildren();
      // 1.26.28：上级不再按类型筛。1.26.27 拆掉后台那道关卡以后，跨类型挂着是常事，
      // 标签管理页的「设置父标签」也早就能选别类的上级 —— 这里要是还按类型筛，
      // 他编辑那颗标签一保存，这条上下级关系就被悄悄抹掉了。
      tagParentCandidates(tagCatalogue.tags || [], { excludeId: record?.id || "", keepIds: chosenParents })
        .forEach((candidate) => {
          const option = new Option(candidate.label, candidate.id);
          option.selected = selected.map(String).includes(String(candidate.id));
          parentChoices.append(option);
        });
    };
    renderParents(); kind.addEventListener("change", renderParents);
    // 1.25.38：从「正在看的标签」里点新建时，上级已经替你选好了。写明建在谁下面，
    // 免得以为建的是一个顶级标签。
    if (!record && (defaults.parent_ids || []).length) {
      const names = (defaults.parent_ids || []).map(function(id) {
        return (tagCatalogue.tags || []).find(function(tag) { return tag.id === id; })?.name;
      }).filter(Boolean);
      if (names.length) {
        parentChoices.parentElement.append(node("small", "tag-catalogue-parent-hint",
          "会建在「" + names.join("、") + "」下面；不想挂在这里，就取消选中上面的上级。"));
      }
    }
    const relatedChoices = field("相关方法（知识与方法的联系，不作为上级）", "tagCatalogueRelatedMethods", node("select"), true); relatedChoices.multiple = true; relatedChoices.size = 4;
    (tagCatalogue.tags || []).filter(tag => tag.active && tag.kind === "method").forEach(tag => {
      const option = new Option(tag.name, tag.id); option.selected = (record?.related_method_ids || []).includes(tag.id); relatedChoices.append(option);
    });
    const syncRelated = () => { relatedChoices.parentElement.hidden = kind.value !== "knowledge"; };
    kind.addEventListener("change", syncRelated); syncRelated();
    const scope = field("适用小问（留空表示整题）", "tagCatalogueScope", node("input"), true); scope.placeholder = "例如：1,2";
    const syncScope = function() { scope.parentElement.hidden = !(fromPicker && !editing && kind.value === "method"); };
    kind.addEventListener("change", syncScope); syncScope();
    const advanced = node("details", "tag-catalogue-wide"); advanced.append(node("summary", "", "别名、学段与适用条件"));
    const advancedFields = node("div", "tag-catalogue-editor-body");
    const extra = function(title, control) { const row = node("label", "tag-catalogue-field tag-catalogue-wide"); row.append(node("span", "", title), control); advancedFields.append(row); return control; };
    const aliases = extra("别名（用逗号分隔）", node("input")); aliases.value = (record?.aliases || []).join("，");
    const conditions = extra("适用条件（可选）", node("textarea")); conditions.rows = 2; conditions.maxLength = 2000; conditions.value = record?.conditions || "";
    const levelChoices = node("fieldset", "tag-catalogue-wide"); levelChoices.append(node("legend", "", "适用学段"));
    ["初中", "高中"].forEach(function(level) { const row = node("label", "tag-catalogue-check"), check = node("input"); check.type = "checkbox"; check.value = level; check.checked = (record?.levels || ["初中", "高中"]).includes(level); row.append(check, node("span", "", level)); levelChoices.append(row); });
    advancedFields.append(levelChoices); advanced.append(advancedFields); body.append(advanced);
    const status = node("p", "tag-catalogue-status"); status.id = "tagCatalogueStatus"; status.setAttribute("role", "status");
    const footer = node("footer", "tag-picker-foot"), cancel = node("button", "button", "取消"), save = node("button", "button button-primary", editing ? "保存修改" : fromPicker ? "创建并添加" : "创建" + label);
    cancel.type = "button"; save.type = "submit"; save.id = "tagCatalogueSave"; save.value = fromPicker && !editing ? "apply" : "save";
    const createOnly = node("button", "button", "仅创建标签"); createOnly.type = "submit"; createOnly.id = "tagCatalogueCreateOnly"; createOnly.value = "save"; createOnly.hidden = !(fromPicker && !editing);
    footer.append(cancel, save, createOnly); form.append(body, status, footer); dialog.append(header, form); document.body.append(dialog);
    let saving = false, created = null, attempt = null, composing = false;
    const applyAttempt = {};
    form.addEventListener("compositionstart", function() { composing = true; });
    form.addEventListener("compositionend", function() { composing = false; });
    form.addEventListener("keydown", function(event) { if (event.key === "Enter" && (composing || event.isComposing || event.keyCode === 229)) event.preventDefault(); });
    const leave = function() { if (!saving) dialog.close(); }; close.addEventListener("click", leave); cancel.addEventListener("click", leave);
    dialog.addEventListener("cancel", function(event) { if (saving) event.preventDefault(); });
    dialog.addEventListener("close", function() { dialog.remove(); if (tagCatalogueEditorDialog === dialog) tagCatalogueEditorDialog = null; });
    const finish = function(savedRecord) {
      if (fromPicker) { tagPickerView = "all"; $("tagPickerSearch").value = savedRecord.name; renderTagPicker(); }
      if (tagManagerDialog?.open) renderTagManager();
      if (tagManagerDialog) void loadTagOperationHistory();
      void load({ quiet: true }); dialog.close();
    };
    form.addEventListener("submit", async function(event) {
      event.preventDefault(); if (saving || composing || event.isComposing) return;
      const shouldApply = event.submitter?.value === "apply";
      let methodScope = { whole: true };
      if (shouldApply && kind?.value === "method" && scope.value.trim()) {
        const parts = scope.value.split(/[，,、\s]+/).filter(Boolean);
        if (parts.length > 12 || parts.some(function(part) { return !/^[1-9][0-9]?$/.test(part); }) || new Set(parts).size !== parts.length) { status.textContent = "请输入不重复的 1 到 99 小问编号，最多十二项。"; return; }
        methodScope = { subquestions: parts };
      }
      const fields = { name: name.value.trim(), color: color.value, description: description.value.trim(),
        aliases: aliases.value.split(/[，,]/).map(function(value) { return value.trim(); }).filter(Boolean), conditions: conditions.value.trim(),
        levels: Array.from(levelChoices.querySelectorAll("input:checked")).map(function(input) { return input.value; }),
        parent_ids: Array.from(parentChoices.selectedOptions).map(option => option.value),
        related_method_ids: kind.value === "knowledge" ? Array.from(relatedChoices.selectedOptions).map(option => option.value) : [] };
      if (editing && fields.name.normalize("NFKC") !== record.name && !fields.aliases.includes(record.name)) fields.aliases.push(record.name);
      if (editing) fields.tag_id = record.id; else fields.kind = kind.value;
      const action = editing ? "update_tag" : "create_tag";
      const fingerprint = JSON.stringify([action, fields]);
      if (!attempt || attempt.fingerprint !== fingerprint) attempt = { fingerprint, payload: { action, ...fields, revision: tagCatalogue.revision, request_id: tagRequestId() } };
      saving = true; close.disabled = cancel.disabled = save.disabled = createOnly.disabled = true;
      status.textContent = created ? "正在添加到题目…" : "正在保存…";
      try {
        if (!created) {
          const result = await tagRequest("/api/library/tags", { method: "POST", body: JSON.stringify(attempt.payload) });
          tagCatalogue = result.catalogue || await loadTagCatalogue();
          const normalizedName = fields.name.normalize("NFKC");
          created = tagCatalogue.tags.find(function(value) { return editing ? value.id === record.id : value.name === normalizedName && value.kind === fields.kind; });
          if (!created) throw new Error("目录已保存，但结果尚未载入，请刷新后查看。");
        }
        if (shouldApply) {
          Array.from(body.querySelectorAll("input, select, textarea")).forEach(function(input) { input.disabled = true; });
          await toggleTag(created, false, { scope: methodScope, throwOnError: true, attempt: applyAttempt });
        } else if (fromPicker) $("tagPickerStatus").textContent = "已创建" + label + "「" + created.name + "」";
        finish(created);
      } catch (error) {
        status.textContent = created ? "标签已创建，添加到题目未完成：" + error.message + "。重试只添加，不会再建标签。" : error.message + "。填写内容已保留。";
        if (created) { save.textContent = "重试添加"; createOnly.textContent = "返回标签列表"; }
      } finally { saving = false; close.disabled = cancel.disabled = save.disabled = createOnly.disabled = false; }
    });
    dialog.showModal(); name.focus();
  }
  async function refreshOpenTagPicker() {
    if (!tagDialog?.open || !tagTargetIds.length || tagDialog.classList.contains("saving")) return;
    try {
      const pair = await Promise.all([loadTagCatalogue(), tagRequest("/api/library/tags/assignments/batch?ids=" + encodeURIComponent(tagTargetIds.join(",")))]);
      Object.entries(pair[1].items || {}).forEach(function(entry) {
        tagRevisions[entry[0]] = entry[1].revision;
        tagMemberships[entry[0]] = new Set(entry[1].assignments.filter(function(row) { return !row.needs_review; }).map(function(row) { return row.tag.id; }));
      });
      renderTagPicker();
    } catch (error) { $("tagPickerStatus").textContent = "目录更新尚未载入：" + error.message; }
  }
  async function openTagManager(context = {}) {
    if (tagDialog?.classList.contains("saving")) return;
    if (tagDialog?.open) tagDialog.close();
    if (window.matchMedia("(max-width: 979px)").matches) setInspectorOpen(false);
    if (document.body.classList.contains("rail-open")) setRail(false);
    try { await ensureTagManagerDialog().show(context); } catch (error) { toast(error.message, "error"); }
  }
  function browseTag(tag) {
    state.tag = ""; state.tagAll = ""; state.tagNot = ""; state.tagAny = tag.id; state.tagMode = "any";
    state.tagReview = false; state.untaggedKnowledge = false;
    syncUrl(); void load();
  }
  function ensureTagManagerDialog() {
    if (tagManagerDialog) return tagManagerDialog;
    tagManagerDialog = window.QBLibraryTagManager.create({
      mount: document.querySelector(".library-main"), loadCatalogue: loadTagCatalogue, action: catalogueAction,
      request: async (url, options) => { const result = await tagRequest(url, options); if (result.catalogue) tagCatalogue = result.catalogue; return result; }, editEntity: (_entity, record, defaults = {}) => openTagCatalogueEditor(record, defaults), openTemplates: openTagTemplates, clearCatalogue: startEmptyTagCatalogue,
      deleteTag: deleteCatalogueTag, browseTag,
      contextValid: context => Boolean(state.catalog.get(context.publicationId)?.tag_assignments?.some(link => link.tag.id === context.tagId && !link.needs_review)),
      replaceForQuestion: (context, tag) => replaceInlineTag(context.publicationId, context.tagId, tag),
      questionSaveState: context => inlineTagStates.get(context.publicationId),
      retryQuestionSave: context => {
        const item = state.catalog.get(context.publicationId), attempt = inlineTagStates.get(context.publicationId)?.attempt;
        return item && attempt ? submitInlineTagAttempt(item, attempt) : false;
      },
      onClose: () => { void load({ quiet: true }); void refreshOpenTagPicker(); },
      // 1.25.12：标签管理页发现自己这 299 个标签几乎全是「0 题」时，会把人送回题库
      // 并直接筛出待核对的那一批 —— 少走一步「回来再找筛选」的路。
      onReviewSuggestions: () => {
        state.tag = ""; state.tagAll = ""; state.tagNot = ""; state.tagAny = "";
        state.tagMode = ""; state.tagReview = true; state.untaggedKnowledge = false;
        syncUrl(); void load();
      }
    });
    const retry = node("button", "button button-small", "核实上次目录操作"); retry.id = "tagCatalogueRetry"; retry.type = "button"; retry.hidden = !catalogueUnknown;
    retry.addEventListener("click", async () => {
      if (!catalogueUnknown || retry.disabled) return; retry.disabled = true;
      try {
        const result = await tagRequest("/api/library/tags", { method: "POST", body: JSON.stringify(catalogueUnknown) });
        catalogueUnknown = null; catalogueAttempts.clear(); retry.hidden = true;
        tagCatalogue = result.catalogue || await loadTagCatalogue(); renderTagManager(); await loadTagOperationHistory(); await load({ quiet: true }); toast("上次目录操作已核实，可继续整理。", "success");
      } catch (error) {
        if (error.status && error.status < 500) { catalogueUnknown = null; catalogueAttempts.clear(); retry.hidden = true; }
        toast(error.message + " 选择和现有内容已保留。", "error");
      } finally { retry.disabled = false; }
    });
    $("tagManagerWorkspace").querySelector(".tag-directory-toolbar").append(retry);
    return tagManagerDialog;
  }
  function renderTagManager() { if (tagManagerDialog) tagManagerDialog.render(tagCatalogue); }
  async function loadTagOperationHistory() {
    if (!tagManagerDialog) return;
    try { const result = await tagRequest("/api/library/tags/operations"); tagOperationHistory = result.operations || []; tagManagerDialog.renderHistory(tagOperationHistory); }
    catch (error) { console.warn("标签操作记录暂时无法载入", error.message); }
  }
  async function resolveTagSuggestion(item, action, panel, indicesOverride = null, retryOriginal = false) {
    const suggestion = item.tag_suggestion; if (!suggestion || suggestion.status !== "pending" || suggestionLocks.has(suggestion.id)) return;
    const selected = indicesOverride || Array.from(panel.querySelectorAll("[data-tag-suggestion='" + suggestion.id + "']:checked")).map(input => Number(input.value));
    if (!selected.length) { toast("先勾选要处理的建议。", "error"); return; }
    const draft = suggestionDraft(item, suggestion), newTags = {};
    if (action === "accept" && !retryOriginal && selected.some(index => suggestion.suggestions[index]?.new_name)) {
      try { await loadTagCatalogue(); } catch (error) { toast(error.message + " 请先载入目录再采纳新标签。", "error"); return; }
      for (const index of selected) {
        const entry = suggestion.suggestions[index], fields = draft[index] || {};
        if (entry.retired_tag) {
          // 旧标签本来就在库里，不用你挑上级；但启用前要你定它属于哪一学段。
          if (!(fields.levels || []).length) {
            const block = panel.querySelector(`[data-suggestion-index="${index}"]`);
            if (block) block.scrollIntoView({ block: "nearest" });
            toast("「" + entry.retired_tag.name + "」是你库里原有的旧标签。重新启用前，请先选它适用哪一学段。", "error"); return;
          }
          continue;
        }
        const existing = tagCatalogue.tags.some(tag => tag.kind === (fields.kind || entry.kind)
          && tag.name.normalize("NFKC") === String(fields.name ?? entry.new_name ?? "").trim().normalize("NFKC"));
        if (entry.new_name && !existing && !(fields.parent_ids ?? entry.parent_ids ?? []).length && fields.top_level !== true && tagCatalogue.tags.length) {
          const edit = panel.querySelector(`[data-suggestion-index="${index}"] .tag-suggestion-edit`); if (edit) edit.open = true;
          toast("新标签请先选择上级，或明确勾选“作为顶级标签”。", "error"); return;
        }
      }
    }
    if (!retryOriginal) selected.forEach(index => {
      const entry = suggestion.suggestions[index], fields = draft[index] || {};
      if (entry.new_name) newTags[String(index)] = { name: String(fields.name ?? entry.new_name).trim() || entry.new_name,
        kind: fields.kind || entry.kind,
        parent_ids: fields.parent_ids ?? entry.parent_ids ?? [], top_level: fields.top_level === true,
        ...(entry.retired_tag ? { levels: fields.levels || [] } : {}) };
    });
    const previous = suggestionAttempts.get(suggestion.id);
    const fields = retryOriginal && previous ? { action: previous.payload.action, indices: previous.payload.indices,
      expected_revision: previous.payload.expected_revision, new_tags: previous.payload.new_tags }
      : { action, indices: selected, expected_revision: item.tag_revision, new_tags: newTags };
    const signature = JSON.stringify(fields);
    if (previous && previous.signature !== signature) { toast("上次提交结果尚未核实，请先按原操作重试；核实后再修改。", "error"); return; }
    const attempt = previous || { itemId: item.id, suggestionId: suggestion.id, signature, payload: { ...fields, request_id: tagRequestId() } };
    suggestionAttempts.set(suggestion.id, attempt); suggestionLocks.add(suggestion.id);
    saveSuggestionDrafts();
    panel.setAttribute("aria-busy", "true");
    const controls = Array.from(panel.querySelectorAll("button, input, select"));
    controls.forEach(control => { control.dataset.wasDisabled = String(control.disabled); control.disabled = true; });
    try {
      const result = await tagRequest("/api/library/tag-suggestions/" + suggestion.id + "/resolve", { method: "POST", body: JSON.stringify(attempt.payload) });
      suggestionAttempts.delete(suggestion.id); attempt.payload.indices.forEach(index => delete draft[index]); saveSuggestionDrafts();
      toast((result.message || "上次提交已核实") + "。", "success"); await refreshTaggedPublications([item.id]);
      // 1.25.78：开启"自动跳下一条"时，本题若已没有未处理建议，就跳到下一道仍有
      // pending 的题；让"全部采纳 + 全部拒绝"那种清空操作一遍过。
      if (state.autoAdvanceSuggestion && state.catalog.get(state.inspectorId)?.tag_suggestion?.status !== "pending") {
        const stillPending = visibleItems().filter(it => it.tag_suggestion && it.tag_suggestion.status === "pending"
          && (it.tag_suggestion.suggestions || []).some(e => !e.decision));
        const next = stillPending[0];
        if (next && next.id !== item.id) {
          const article = document.getElementById(`q-${next.id}`);
          if (article) { article.scrollIntoView({ block: "center" }); article.focus(); selectInspectorQuestion(next, article); }
        }
      }
    } catch (error) {
      if (error.status && error.status < 500) suggestionAttempts.delete(suggestion.id);
      saveSuggestionDrafts();
      if (error.stale) {
        await refreshTaggedPublications([item.id]);
        toast(error.message + " 旧建议已移入 AI 标签记录；正式标签未改变。", "error");
      } else toast(error.message + " 已保留输入；重试会核实原请求，避免重复采纳。", "error");
    } finally {
      suggestionLocks.delete(suggestion.id); panel.removeAttribute("aria-busy");
      controls.forEach(control => { control.disabled = control.dataset.wasDisabled === "true"; delete control.dataset.wasDisabled; });
      panel.dispatchEvent(new Event("suggestion-unlocked"));
      inspectorRenderedKey = null; renderInspector(state.catalog.get(state.inspectorId));
      if (tagDialog?.open && tagTargetIds.length === 1 && tagTargetIds[0] === item.id) renderTagPickerNow();
    }
  }
  async function openTagSuggestionHistory(item) {
    const dialog = node("dialog", "tag-history-dialog");
    const heading = node("header", "tag-picker-head"), title = node("h2", "", "AI 标签记录 · 第 " + item.number + " 题");
    const close = node("button", "button", "关闭"); close.type = "button"; heading.append(title, close);
    const list = node("div", "tag-history-list"), footer = node("footer", "tag-picker-foot"), status = node("span", "helper"), previous = node("button", "button button-small", "较新记录"), next = node("button", "button button-small", "更早记录");
    previous.type = next.type = "button"; footer.append(status, previous, next); dialog.append(heading, list, footer); document.body.append(dialog);
    let offset = 0, total = 0, loading = false;
    const loadPage = async function() {
      if (loading) return; loading = true; list.replaceChildren(node("p", "helper", "正在读取记录…"));
      try {
        const url = "/api/library/tags/suggestions?publication_id=" + encodeURIComponent(item.id) + "&status=all&limit=20&offset=" + offset;
        const result = await tagRequest(url); total = result.total || 0; list.replaceChildren();
        const statusNames = { queued: "排队中", running: "生成中", pending: "待核对", accepted: "已采纳", rejected: "已拒绝", no_match: "无合适标签", review: "暂不能判断", failed: "生成失败", stale: "依据已变化" };
        (result.items || []).forEach(function(record) {
          const article = node("article", "tag-history-record"), top = node("header"), stateText = statusNames[record.status] || record.status;
          top.append(node("strong", "", stateText), node("small", "", formatStamp(record.created_at) + (record.generation_source ? " · " + record.generation_source : "")));
          article.append(top);
          if (record.message) article.append(node("p", "", record.message));
          const snapshot = record.catalogue_snapshot || {}, snapshotRows = snapshot.tags || [];
          (record.suggestions || []).forEach(function(entry) {
            const line = node("div", "tag-history-entry"), decision = entry.decision ? (entry.decision === "accepted" ? " · 已采纳" : " · 已拒绝") : " · 未处理";
            const original = snapshotRows.find(tag => tag.id === entry.tag_id);
            line.append(node("b", "", original?.name || entry.name || entry.new_name || "新标签建议"), node("span", "", decision));
            const paths = original ? tagAncestorPaths(original.id, 6, snapshotRows).paths
              : (entry.parent_ids || []).flatMap(id => tagAncestorPaths(id, 6, snapshotRows).paths.map(path => [...path, { name: entry.new_name || entry.name || "新标签" }]));
            if (paths.length) {
              const location = node("details", "tag-history-directory"); location.append(node("summary", "", "生成时的归属路径"));
              paths.forEach(path => location.append(node("p", "", path.map(tag => tag.name).join(" › ")))); line.append(location);
            }
            if (entry.rationale) line.append(node("p", "", entry.rationale));
            if (entry.evidence) line.append(node("small", "", "依据：" + entry.evidence));
            article.append(line);
          });
          if (snapshotRows.length) {
            const directory = node("details", "tag-history-directory");
            directory.append(node("summary", "", `生成时的标签目录 · 版本 ${snapshot.revision ?? "未知"}`));
            snapshotRows.forEach(tag => {
              const row = node("p", ""), parents = (tag.parent_ids || []).map(id => snapshotRows.find(value => value.id === id)?.name).filter(Boolean);
              row.append(node("b", "", tag.name), node("small", "", parents.length ? "上级：" + parents.join("、") : "顶级标签")); directory.append(row);
            }); article.append(directory);
          }
          list.append(article);
        });
        if (!result.items?.length) list.append(node("p", "library-empty", "还没有 AI 标签记录。"));
        status.textContent = total ? `${offset + 1}–${Math.min(offset + (result.items || []).length, total)} / ${total} 条` : "0 条记录";
        previous.disabled = offset <= 0; next.disabled = offset + 20 >= total;
      } catch (error) { list.replaceChildren(node("p", "helper", error.message)); }
      finally { loading = false; }
    };
    previous.addEventListener("click", function() { offset = Math.max(0, offset - 20); void loadPage(); });
    next.addEventListener("click", function() { if (offset + 20 < total) { offset += 20; void loadPage(); } });
    close.addEventListener("click", function() { dialog.close(); });
    dialog.addEventListener("close", function() { dialog.remove(); }); dialog.showModal(); void loadPage();
  }
  function tagSuggestionNode(item, { embedded = false } = {}) {
    const suggestion = item.tag_suggestion;
    if (!suggestion || !["pending", "queued", "running", "review", "no_match", "failed", "stale", "accepted", "rejected"].includes(suggestion.status)) return null;
    if (["accepted", "rejected"].includes(suggestion.status)) return null;
    if (suggestion.status !== "pending") {
      const compact = node("div", "tag-suggestion-compact");
      const label = { queued: "AI 标签建议排队中", running: "AI 正在生成标签建议", review: "AI 暂不能判断", no_match: "AI 没有找到合适标签", failed: "AI 标签建议生成失败", stale: "AI 建议依据已变化" }[suggestion.status];
      compact.append(node("span", "", label));
      if (suggestion.message) compact.append(node("small", "", suggestion.message));
      if (suggestion.status === "failed") {
        const retry = node("button", "button button-small tag-suggestion-retry-inline", "重新建议");
        retry.type = "button"; retry.addEventListener("click", () => queueJobs("tags", { ids: [item.id], retry: true }));
        compact.append(retry);
      }
      return compact;
    }
    const draft = suggestionDraft(item, suggestion), busy = suggestionLocks.has(suggestion.id);
    const panel = node("aside", "tag-suggestion-card");
    panel.dataset.status = suggestion.status;
    panel.setAttribute("aria-label", "AI 标签建议");
    const heading = node("header", "tag-suggestion-heading");
    const statusText = { pending: "待核对", queued: "排队中", running: "生成中", review: "暂不能判断", no_match: "无合适标签", failed: "生成失败", stale: "依据已变化", accepted: "已采纳", rejected: "已拒绝" }[suggestion.status];
    heading.append(node("h3", "", "AI 标签建议"), node("span", "tag-suggestion-status", statusText));
    // Inside the merged dialog the block above already says "AI 建议的"; repeating it
    // here would spend a whole header row on the same four characters.
    if (embedded) panel.append(node("p", "tag-suggestion-message", statusText));
    else panel.append(heading);
    if (suggestion.status === "pending") {
      // 1.25.77：核对 440 条建议时反复回到主列表找下一张卡很费事。给面板头部加一颗
      // 上一条 / 下一条，按主列表的当前排序跳到下一道仍有 pending 建议的题；跳完左栏
      // 自动滚到目标，老师不用手找。键没有这种 pending 题时按钮置灰。
      const pendingItems = visibleItems().filter(it => it.tag_suggestion && it.tag_suggestion.status === "pending"
        && (it.tag_suggestion.suggestions || []).some(e => !e.decision));
      const currentIndex = pendingItems.findIndex(it => it.id === item.id);
      const goPrev = node("button", "button button-quiet button-small tag-suggestion-nav", "上一条");
      const goNext = node("button", "button button-quiet button-small tag-suggestion-nav", "下一条");
      goPrev.type = goNext.type = "button";
      const navigate = (delta) => {
        const target = pendingItems[(currentIndex + delta + pendingItems.length) % pendingItems.length];
        if (!target || target.id === item.id) return;
        const article = document.getElementById(`q-${target.id}`);
        if (article) {
          article.scrollIntoView({ block: "center" });
          article.focus();
          selectInspectorQuestion(target, article);
        } else {
          // 还没渲染（懒加载）就先翻页再回头重试
          toast("这一条还没载入，先滚到主列表的对应位置。");
        }
      };
      goPrev.disabled = pendingItems.length <= 1;
      goPrev.addEventListener("click", () => navigate(-1));
      goNext.disabled = pendingItems.length <= 1;
      goNext.addEventListener("click", () => navigate(1));
      const navRow = node("div", "tag-suggestion-nav-row");
      const counter = node("span", "tag-suggestion-nav-count",
        pendingItems.length > 1
          ? `第 ${currentIndex + 1} / ${pendingItems.length} 条`
          : "只有这一条");
      navRow.append(goPrev, counter, goNext);
      heading.append(navRow);
      // 嵌入式（面板被合并到主详情面板里）和非嵌入式（从弹窗打开）都要把导航放出来。
      if (embedded) panel.append(navRow);
    }
    if (suggestion.message) panel.append(node("p", "tag-suggestion-message", suggestion.message));
    const checks = [];
    (suggestion.suggestions || []).forEach((entry, index) => {
      if (entry.decision) return;
      const block = node("div", "tag-suggestion-entry");
      block.dataset.suggestionIndex = String(index);
      const entryDraft = draft[index] ||= {};
      const line = node("label", "tag-suggestion-line");
      const check = node("input"); check.type = "checkbox"; check.value = String(index); check.dataset.tagSuggestion = suggestion.id; check.disabled = false;
      check.checked = entryDraft.selected === true;
      check.addEventListener("change", () => { entryDraft.selected = check.checked; saveSuggestionDrafts(); });
      const label = entry.name || entry.new_name || "新标签建议";
      const scope = entry.kind === "method" && !entry.scope?.whole ? "第 " + ((entry.scope?.subquestions || []).join("、") || "?") + " 问" : "整题";
      const text = node("span", "tag-suggestion-label");
      text.append(node("b", "tag-suggestion-name", label));
      const meta = node("span", "tag-suggestion-meta");
      meta.append(node("span", "", entry.kind === "method" ? "解题方法" : "知识点"), node("span", "", scope));
      if (entry.new_name) meta.append(node("span", "tag-suggestion-new", entry.retired_tag ? "旧标签" : "新标签"));
      text.append(meta); line.append(check, text); block.append(line); checks.push(check);
      if (entry.retired_tag) {
        // 这条以前会被当成全新标签，于是要你从一堆标签里挑个上级；
        // 实际上它一直躺在你的库里，只是当年没启用。说出来，才不用你做那个选择。
        const known = node("p", "tag-suggestion-rationale");
        known.append(node("b", "", "你的库里已经有「" + entry.retired_tag.name + "」了"),
          document.createTextNode("，只是以前没启用，AI 才当成了新标签。采纳就会把它重新启用；点「修改名称或上级」仍可以改别的。"));
        block.append(known);
        const levels = node("fieldset", "tag-suggestion-groups");
        levels.append(node("legend", "", "重新启用后适用哪一学段（必须选）"));
        const chosen = entryDraft.levels ?? [];
        ["初中", "高中"].forEach(function(level) {
          const row = node("label", "tag-suggestion-group-list"), box = node("input");
          box.type = "checkbox"; box.value = level; box.checked = chosen.includes(level);
          box.dataset.retiredLevel = suggestion.id + "-" + index;
          box.addEventListener("change", () => {
            entryDraft.levels = Array.from(levels.querySelectorAll("input:checked")).map(input => input.value);
            saveSuggestionDrafts();
          });
          row.append(box, node("span", "", level)); levels.append(row);
        });
        block.append(levels);
      }
      if (entry.rationale) block.append(node("p", "tag-suggestion-rationale", entry.rationale));
      if (entry.evidence) {
        const evidence = node("details", "tag-suggestion-evidence");
        evidence.open = entryDraft.evidence === true;
        evidence.addEventListener("toggle", () => { entryDraft.evidence = evidence.open; saveSuggestionDrafts(); });
        evidence.append(node("summary", "", "查看依据"), node("p", "", entry.evidence)); block.append(evidence);
      }
      if (entry.new_name) {
        const edit = node("details", "tag-suggestion-edit"); edit.append(node("summary", "", "修改名称或上级"));
        edit.open = entryDraft.expanded === true;
        const fields = node("div", "tag-suggestion-fields");
        const nameLabel = node("label", "tag-suggestion-field"), input = node("input", "tag-suggestion-new-name");
        input.value = entryDraft.name ?? entry.new_name; input.dataset.newTagName = suggestion.id + "-" + index;
        input.addEventListener("input", () => { entryDraft.name = input.value; saveSuggestionDrafts(); });
        nameLabel.append(node("span", "", "标签名称"), input);
        const kindLabel = node("label", "tag-suggestion-field"), kind = node("select");
        kind.dataset.newTagKind = suggestion.id + "-" + index;
        [["knowledge", "知识点"], ["method", "解题方法"]].forEach(function(option) { kind.add(new Option(option[1], option[0])); }); kind.value = entryDraft.kind || entry.kind;
        kind.addEventListener("change", () => { entryDraft.kind = kind.value; entryDraft.parent_ids = []; renderParents(); saveSuggestionDrafts(); });
        kindLabel.append(node("span", "", "标签类型"), kind);
        const parentLabel = node("label", "tag-suggestion-field"), parents = node("select", "tag-suggestion-parents");
        parents.multiple = true; parents.size = 4; parents.dataset.newTagParent = suggestion.id + "-" + index;
        parentLabel.append(node("span", "", "上级标签（可多选）"), parents);
        const topLabel = node("label", "tag-suggestion-top-level"), top = node("input"); top.type = "checkbox";
        top.checked = entryDraft.top_level === true; topLabel.append(top, node("span", "", "作为顶级标签"));
        const renderParents = () => {
          parents.replaceChildren();
          (tagCatalogue.tags || []).filter(tag => tag.active && tag.kind === kind.value).forEach(tag => {
            const option = new Option(tag.name, tag.id); option.selected = (entryDraft.parent_ids ?? entry.parent_ids ?? []).includes(tag.id); parents.append(option);
          }); parents.disabled = top.checked || suggestionLocks.has(suggestion.id);
        };
        parents.addEventListener("change", () => { entryDraft.parent_ids = Array.from(parents.selectedOptions).map(option => option.value); entryDraft.top_level = false; top.checked = false; saveSuggestionDrafts(); });
        top.addEventListener("change", () => {
          entryDraft.top_level = top.checked; if (top.checked) entryDraft.parent_ids = [];
          renderParents(); saveSuggestionDrafts();
        }); renderParents();
        let loaded = false;
        const ensureCatalogue = async function() {
          if (loaded || !edit.open) return;
          try { await loadTagCatalogue(); renderParents(); loaded = true; }
          catch (error) { const retry = node("button", "button button-small", "重试载入标签"); retry.type = "button";
            retry.addEventListener("click", ensureCatalogue); top.after(retry); }
        };
        edit.addEventListener("toggle", () => { entryDraft.expanded = edit.open; saveSuggestionDrafts(); void ensureCatalogue(); });
        fields.append(nameLabel, kindLabel, parentLabel, topLabel); edit.append(fields); block.append(edit);
      }
      const entryActions = node("div", "tag-suggestion-entry-actions"), acceptOne = node("button", "button button-small tag-suggestion-accept", "采纳"), rejectOne = node("button", "button button-quiet button-small tag-suggestion-reject", "拒绝");
      acceptOne.type = rejectOne.type = "button";
      acceptOne.addEventListener("click", () => resolveTagSuggestion(item, "accept", panel, [index]));
      rejectOne.addEventListener("click", () => resolveTagSuggestion(item, "reject", panel, [index]));
      entryActions.append(acceptOne, rejectOne); block.append(entryActions);
      panel.append(block);
    });
    if (!checks.length) return null;
    if (suggestion.status === "pending") {
      const actions = node("footer", "tag-suggestion-actions"), selection = node("p", "tag-suggestion-selection", "勾选要处理的建议");
      const buttons = node("div", "tag-suggestion-buttons");
      // 1.25.75：AI 一次往往多条全部走查；勾三条点一次"采纳所选"比一条一条点快不了太多。
      // 直接给一颗"全部采纳"——一次性把这条建议上未处理的都采纳；后台会自动跳要选学段、要选上级的提醒，让老师补一遍再续做。
      const acceptAll = node("button", "button button-small button-primary tag-suggestion-accept-all", "全部采纳");
      acceptAll.type = "button";
      const allPendingIndices = (suggestion.suggestions || []).map((entry, i) => entry.decision ? -1 : i).filter(i => i >= 0);
      acceptAll.disabled = allPendingIndices.length === 0;
      acceptAll.addEventListener("click", () => resolveTagSuggestion(item, "accept", panel, allPendingIndices));
      const selectAll = node("button", "button button-quiet button-small tag-suggestion-select-all", "全选");
      const clearSelection = node("button", "button button-quiet button-small tag-suggestion-select-none", "全不选");
      selectAll.type = clearSelection.type = "button";
      selectAll.addEventListener("click", () => { checks.forEach(check => { check.checked = true; }); updateSelection(); });
      clearSelection.addEventListener("click", () => { checks.forEach(check => { check.checked = false; }); updateSelection(); });
      const accept = node("button", "button button-small", "采纳所选建议"); accept.type = "button"; accept.addEventListener("click", () => resolveTagSuggestion(item, "accept", panel));
      const reject = node("button", "button button-small", "拒绝所选建议"); reject.type = "button"; reject.addEventListener("click", () => resolveTagSuggestion(item, "reject", panel));
      const updateSelection = function() {
        const count = checks.filter(function(check) { return check.checked && !check.disabled; }).length;
        selection.textContent = count ? "已选 " + count + " 条建议" : "勾选要处理的建议";
        accept.disabled = reject.disabled = count === 0;
      };
      checks.forEach(function(check) { check.addEventListener("change", updateSelection); }); updateSelection();
      panel.addEventListener("suggestion-unlocked", updateSelection);
      buttons.append(acceptAll, accept, reject); actions.append(selection, buttons); panel.append(actions);
      const selectionToggles = node("div", "tag-suggestion-select-toggles");
      selectionToggles.append(selectAll, clearSelection); panel.append(selectionToggles);
    }
    if (busy) { panel.setAttribute("aria-busy", "true"); panel.querySelectorAll("button, input, select").forEach(control => { control.disabled = true; }); }
    return panel;
  }
  function cardTagContext(item) {
    const context = node("div", "library-card-context");
    const tagById = new Map((tagCatalogue.tags || []).map(t => [String(t.id), t]));
    const attached = (item.tag_assignments || []).filter(link => !link.needs_review && link.tag.kind === "knowledge");
    const isCovered = (link) => attached.some((other) => other !== link
      && ((tagById.get(String(other.tag.id)) || other.tag).parent_ids || []).some(pid => String(pid) === String(link.tag.id)));
    attached.filter(link => !isCovered(link)).slice(0, 2)
      .forEach(link => context.append(tagHoverChip(item, link, "library-card-tag-glimpse")));
    const pendingCount = item.tag_suggestion?.status === "pending" ? (item.tag_suggestion.suggestions || []).filter(entry => !entry.decision).length : 0;
    if (pendingCount) context.append(node("span", "library-card-ai-glimpse", `AI 建议 ${pendingCount} 条待核对`));
    if (state.retainedTagItems.has(item.id)) context.append(node("span", "library-tag-retained", "已不符合当前筛选，暂时保留；重新筛选后移出列表"));
    return context;
  }
  function updateLibraryMatchStatus() {
    if (state.view === "selected") return;
    const retained = state.retainedTagItems.size;
    setStatus(`已显示 ${state.items.length} / 共 ${state.total} 题${retained ? ` · 另保留 ${retained} 题供继续阅读` : ""} · 每题保留入库版本。`);
    ui.more.hidden = state.items.length >= state.total;
  }
  function patchTagPresentation(ids) {
    const viewport = captureLibraryViewport();
    for (const id of ids) {
      const item = state.catalog.get(id), article = document.getElementById(`q-${id}`);
      if (!item || !article) continue;
      const context = cardTagContext(item), old = article.querySelector(".library-card-context");
      if (old) old.replaceWith(context); else article.querySelector(".library-card-body")?.append(context);
      article.classList.toggle("tag-filter-retained", state.retainedTagItems.has(id));
      const kept = state.cards?.get(id);
      if (kept) kept.signature = JSON.stringify([item, state.basket.includes(id), state.features, state.ai.mode, state.selected.has(id), state.expanded.has(id), state.opened.has(id), state.tag, state.tagAll, state.tagAny, state.tagNot, state.tagMode]);
    }
    if (ids.includes(state.inspectorId)) { inspectorRenderedKey = null; renderInspector(state.catalog.get(state.inspectorId)); }
    updateLibraryMatchStatus();
    restoreLibraryViewport(viewport);
    positionTagHover();
  }
  function applyInlineTagResult(item, result) {
    if (result.revisions?.[item.id] !== undefined) item.tag_revision = result.revisions[item.id];
    if (Array.isArray(result.assignments) && (!result.publication_id || result.publication_id === item.id)) {
      item.tag_assignments = result.assignments;
      item.tags = result.assignments.filter(link => !link.needs_review).map(link => link.tag.name);
    }
  }
  // Only the tag fields are refreshed. The question body, answer disclosure,
  // selection and currently inspected identity keep their existing DOM/state.
  async function refreshTaggedPublications(ids, result = null) {
    ids = Array.from(new Set(ids));
    const positions = new Map(visibleItems().map((item, index) => [item.id, index]));
    const filters = currentFilterPayload(), filterKey = JSON.stringify(filters), view = state.view;
    if (result) ids.forEach(id => { const item = state.catalog.get(id); if (item) applyInlineTagResult(item, result); });
    const body = await tagRequest("/api/library/batch", { method: "POST", body: JSON.stringify({ ids, ...(view === "all" ? { filters } : {}) }) });
    for (const fresh of body.items || []) {
      const item = state.catalog.get(fresh.id) || fresh;
      for (const key of ["tag_revision", "tag_assignments", "tags", "tag_suggestion", "job_errors", "job_details", "jobs"]) {
        if (key in fresh) item[key] = fresh[key];
      }
      state.catalog.set(item.id, item);
      if (view === "all" && state.view === view && JSON.stringify(currentFilterPayload()) === filterKey && body.matches) {
        const index = positions.get(item.id);
        if (body.matches[item.id] === false && index !== undefined) {
          state.retainedTagItems.set(item.id, { item, index });
          state.items = state.items.filter(value => value.id !== item.id);
        } else if (body.matches[item.id] === true && state.retainedTagItems.has(item.id)) {
          const retained = state.retainedTagItems.get(item.id); state.retainedTagItems.delete(item.id);
          if (!state.items.some(value => value.id === item.id)) state.items.splice(Math.min(retained.index, state.items.length), 0, item);
        }
      }
    }
    if (view === "all" && state.view === view && JSON.stringify(currentFilterPayload()) === filterKey && Number.isInteger(body.total)) {
      state.total = body.total; state.facets = body.facets || state.facets; state.tagWork = body.tag_work || state.tagWork;
      if (body.presence) state.presence = body.presence;
      if (body.selected_tag_names) state.selectedTagNames = body.selected_tag_names;
      renderFacets(); renderActiveFilters();
    }
    patchTagPresentation(ids);
    return body;
  }
  async function submitInlineTagAttempt(item, attempt) {
    if (inlineTagLocks.has(item.id)) return false;
    inlineTagLocks.add(item.id); inlineTagStates.set(item.id, { attempt, message: attempt.uncertain ? "正在核实上次操作…" : "正在保存标签…" });
    patchTagPresentation([item.id]); renderTagHover();
    try {
      let result = null;
      if (attempt.uncertain) {
        const history = await tagRequest("/api/library/tags/operations?request_id=" + encodeURIComponent(attempt.payload.request_id));
        const prior = (history.operations || []).find(operation => operation.request_id === attempt.payload.request_id);
        if (prior) result = { operation_id: prior.id, revisions: prior.revisions || prior.after_snapshot?.revisions, undone: prior.undone };
      }
      if (!result) result = await tagRequest("/api/library/tags/assignments/batch", { method: "POST", body: JSON.stringify(attempt.payload) });
      inlineTagStates.set(item.id, { ...(result.undone ? {} : { operationId: result.operation_id, undoSourceTagId: attempt.payload.replace?.from_tag_id }), message: result.undone ? "上次操作已撤销" : attempt.message });
      applyInlineTagResult(item, result);
      if (tagHover?.publicationId === item.id && attempt.payload.replace && !result.undone) {
        tagHover.sourceTagId = attempt.payload.replace.to_tag_id; tagHover.viewTagId = tagHover.sourceTagId;
        tagHover.up.clear(); tagHover.down.clear();
      }
      try { await refreshTaggedPublications([item.id], result); }
      catch (_) { patchTagPresentation([item.id]); toast("标签已保存，筛选统计尚未更新；请稍后刷新。", "error"); }
      return true;
    } catch (error) {
      const uncertain = !error.status || error.status >= 500; attempt.uncertain = uncertain;
      inlineTagStates.set(item.id, { ...(uncertain ? { attempt } : {}), message: error.message });
      toast(error.message + (uncertain ? " 请核实原操作，避免重复保存。" : " 本题标签已保留。"), "error");
      return false;
    } finally { inlineTagLocks.delete(item.id); patchTagPresentation([item.id]); renderTagHover(); }
  }
  async function removeInlineTag(item, tag) {
    item = state.catalog.get(item.id) || item;
    const prior = inlineTagStates.get(item.id);
    if (prior?.attempt) { toast("先核实上次标签操作，再修改其他标签。", "error"); return; }
    return submitInlineTagAttempt(item, { tagId: tag.id, tag, message: `已移除「${tag.name}」`, payload: {
      publication_ids: [item.id], add: [], remove: [tag.id], scopes: {},
      expected_revisions: { [item.id]: item.tag_revision }, request_id: tagRequestId() } });
  }
  async function undoInlineTag(item) {
    const saved = inlineTagStates.get(item.id); if (!saved?.operationId || inlineTagLocks.has(item.id)) return;
    inlineTagLocks.add(item.id); inspectorRenderedKey = null; renderInspector(state.catalog.get(state.inspectorId));
    try { const result = await tagRequest("/api/library/tags/undo", { method: "POST", body: JSON.stringify({ operation_id: saved.operationId }) });
      if (tagHover?.publicationId === item.id && saved.undoSourceTagId) {
        tagHover.sourceTagId = saved.undoSourceTagId; tagHover.viewTagId = saved.undoSourceTagId; tagHover.up.clear(); tagHover.down.clear();
      }
      inlineTagStates.set(item.id, { message: "已撤销标签修改" }); await refreshTaggedPublications([item.id], result);
    } catch (error) { toast(error.message + " 后续改动已保留。", "error"); }
    finally { inlineTagLocks.delete(item.id); patchTagPresentation([item.id]); renderTagHover(); }
  }

  // 1.25.94：这道题上已经贴了哪些标签 —— 两处「加标签」都要用同一份。
  function takenTagIds(item) {
    return new Set((item.tag_assignments || []).filter(link => !link.needs_review).map(link => String(link.tag.id)));
  }

  // 1.25.94：「加标签」这两处（单题右栏、批量窗口）是同一件事，做成同一副样子：
  // 一条候选 = 彩色圆点 + 名字 + 上级路径。路径只写上级、用「›」连起来，
  // 不再带「知识点 · 」这种类型前缀（类型和说明都挪到鼠标放上去才出现）。
  function tagPathText(tag) {
    if (!tag) return "";
    const byId = new Map((tagCatalogue.tags || []).map(row => [String(row.id), row]));
    return tagTrail(tag, byId).join(" › ");
  }
  function tagRowTitle(tag) {
    if (!tag) return "";
    return [(kindLabels[tag.kind] || "标签"), tagPathText(tag), tag.description || tag.conditions]
      .filter(Boolean).join(" · ");
  }
  // 「最近用过的」：两处共用同一份，都排除停用的、历史标签和本题已经贴上的。
  function recentTagsForAdd(takenIds) {
    // takenIds 可能是数组，也可能是 Set（本题已贴的那些）—— 两种都收。
    const skip = new Set([...(takenIds || [])].map(String));
    const seen = new Set();
    return flowRecentTags().filter(function(tag) {
      if (!tag || tag.active === false || tag.kind === "legacy") return false;
      const id = String(tag.id);
      if (skip.has(id) || seen.has(id)) return false;
      seen.add(id);
      return true;
    });
  }

  // 1.25.66：从当前题目上加一个标签，模式很直接 —— 点开「+ 添加标签」，边输边匹配，
  // 列表是目录里按名称/别名/路径打的分数；点一条就贴上，回车也行。
  // 没有开关弹窗、没有跳走。匹配不到去重，再到标签管理里建。
  const inlineAdd = { open: false, query: "", active: 0, itemId: null, busy: false };

  function inlineTagRank(tag, query) {
    const name = String(tag.name || "");
    const aliases = (tag.aliases || []).join(" ");
    const path = flowTagPath(tag);
    const lower = query.toLowerCase();
    const lowerName = name.toLowerCase();
    const lowerAliases = aliases.toLowerCase();
    const lowerPath = path.toLowerCase();
    let score = 0;
    if (lowerName === lower) score = 100;
    else if (lowerName.startsWith(lower)) score = 80;
    else if (lowerName.includes(lower)) score = 60;
    else if (lowerAliases.includes(lower)) score = 50;
    else if (lowerPath.includes(lower)) score = 30;
    if (!score) return 0;
    if (tag.kind === "knowledge") score += 6;
    if (tag.color) score += 2;
    return score;
  }

  function inlineAddMatches(item, query) {
    const q = String(query || "").trim();
    if (!q) return [];
    const taken = takenTagIds(item);
    const seen = new Set();
    const scored = [];
    for (const tag of tagCatalogue.tags || []) {
      if (tag.active === false) continue;
      const id = String(tag.id);
      if (taken.has(id)) continue;
      if (tag.kind === "legacy") continue;
      const score = inlineTagRank(tag, q);
      if (!score) continue;
      if (seen.has(id)) continue;
      seen.add(id);
      scored.push({ tag, score });
    }
    scored.sort((a, b) => b.score - a.score || String(a.tag.name).localeCompare(String(b.tag.name), "zh-CN"));
    return scored.slice(0, 8).map(entry => entry.tag);
  }

  async function applyInlineAdd(item, tag) {
    if (inlineTagLocks.has(item.id)) return;
    const expected = item.tag_revision;
    const attempt = { tagId: tag.id, tag, message: `已为本题贴上「${tag.name}」`, payload: {
      publication_ids: [item.id], add: [tag.id], remove: [], scopes: {},
      expected_revisions: { [item.id]: expected }, request_id: tagRequestId()
    } };
    inlineAdd.query = "";
    inlineAdd.active = 0;
    inlineAdd.open = true;             // 留着输入，下一条连贴
    await submitInlineTagAttempt(item, attempt);
    inspectorRenderedKey = "";
    renderInspector(item);
  }

  // 1.25.67：输入框里敲一个目录里没有的名字，回车就把它建出来并贴上，不再绕道标签管理。
  // 上级取当前筛的那一章（目录里点着哪章就建在哪章下）；没筛就按顶级建，学段跟着
  // 目录顶部选的学段走。建完立刻载入目录，拿到新标签后照常贴。
  async function createInlineTag(item, name) {
    if (inlineAdd.busy) return;
    const clean = String(name || "").trim().slice(0, 100);
    if (!clean) return;
    const parent = state.tagAny ? (tagCatalogue.tags || []).find(tag => String(tag.id) === String(state.tagAny)) : null;
    const kind = parent?.kind === "method" ? "method" : parent?.kind === "custom" ? "custom" : "knowledge";
    const levels = parent && (parent.levels || []).length ? parent.levels
      : directory.stage === "初中" || directory.stage === "高中" ? [directory.stage] : [];
    inlineAdd.busy = true;
    inlineAdd.query = "";
    inlineAdd.active = 0;
    renderInspector(item);
    try {
      const payload = { action: "create_tag", name: clean, kind, color: "", description: "", aliases: [],
        conditions: "", levels, parent_ids: parent ? [String(parent.id)] : [], related_method_ids: [],
        revision: tagCatalogue.revision, request_id: tagRequestId() };
      const result = await tagRequest("/api/library/tags", { method: "POST", body: JSON.stringify(payload) });
      tagCatalogue = result.catalogue || await loadTagCatalogue();
      const created = (tagCatalogue.tags || []).find(tag => tag.name === clean && tag.kind === kind);
      if (!created) throw new Error("标签已创建，但还没载入，请刷新后再贴。");
      toast(`已新建并贴上「${created.name}」`, "success");
      await applyInlineAdd(state.catalog.get(item.id) || item, created);
      if (document.body.classList.contains("library-directory-open")) directoryRender();
    } catch (error) {
      toast(error.message || "新建标签失败。", "error");
    } finally {
      inlineAdd.busy = false;
      inspectorRenderedKey = "";
      renderInspector(state.catalog.get(item.id) || item);
    }
  }

  function buildInlineAddPanel(item) {
    const panel = node("div", "library-inline-add");
    const field = node("label", "library-inline-add-field");
    const input = node("input", "library-inline-add-input");
    input.type = "text";
    input.placeholder = "输入标签名，回车贴上或新建";
    input.value = inlineAdd.query;
    input.autocomplete = "off";
    input.spellcheck = false;
    const close = node("button", "library-inline-add-close", "×");
    close.type = "button";
    close.title = "收起输入框";
    close.setAttribute("aria-label", "收起输入框");
    field.append(input, close);
    const list = node("div", "library-inline-add-list");
    list.setAttribute("role", "listbox");
    const hint = node("p", "library-inline-add-hint", "点一下贴上，再点一下拿掉。也可以 ↑↓ 选择、回车贴上。");

    // 一行一条候选；敲的名字在目录里找不到时，末尾补一条「新建并贴上」。
    const optionsFor = (query) => {
      const matches = inlineAddMatches(item, query);
      const rows = matches.map(tag => ({ type: "tag", tag }));
      const trimmed = query.trim();
      if (!trimmed) {
        // 1.25.94：空着的时候不给一片空白 —— 把「最近用过的」摆出来，点一下就贴上。
        // 这跟批量窗口打开时列的是同一份，两处不用各学一套。
        recentTagsForAdd(takenTagIds(item)).forEach(function(tag) {
          if (!rows.some(row => String(row.tag.id) === String(tag.id))) rows.push({ type: "tag", tag });
        });
        return rows;
      }
      // 「新建」只在目录里真的没有同名标签时出现；已经有了、只是本题没贴，那就不该再建一个。
      const exactTag = (tagCatalogue.tags || []).find(tag => tag.active !== false
        && String(tag.name).toLowerCase() === trimmed.toLowerCase());
      if (!exactTag) rows.push({ type: "create", name: trimmed });
      else if (!matches.some(tag => String(tag.id) === String(exactTag.id))) rows.push({ type: "note", text: `「${exactTag.name}」已经贴在这道题上了` });
      return rows;
    };

    const renderList = () => {
      const rows = optionsFor(inlineAdd.query);
      list.replaceChildren();
      if (!rows.length) {
        // 1.25.94：这里空着也得说清楚差哪一步、去哪做，不能光给一个空盒子。
        hint.hidden = false;
        hint.textContent = "这里空着：输入一个标签名就能找，或者到「标签管理」里建一个新的。";
        return;
      }
      // 1.25.94：这行话一直挂着 —— 老师得始终知道「点一下会贴上」。
      hint.hidden = false;
      hint.textContent = "点一下贴上，再点一下拿掉。也可以 ↑↓ 选择、回车贴上。";
      if (inlineAdd.active >= rows.length) inlineAdd.active = 0;
      rows.forEach((entry, index) => {
        const row = node("button", "library-inline-add-item" + (inlineAdd.active === index ? " active" : ""));
        row.type = "button";
        row.setAttribute("role", "option");
        row.setAttribute("aria-selected", String(inlineAdd.active === index));
        if (entry.type === "tag") {
          row.dataset.tagId = entry.tag.id;
          const color = workspace.tagColor(entry.tag, tagCatalogue.tags || []);
          if (color) row.style.setProperty("--tag-color", color);
          const dot = node("span", "library-inline-add-dot");
          if (!color) dot.hidden = true;
          const name = node("span", "library-inline-add-name", String(entry.tag.name));
          // 1.25.94：跟批量窗口同款 —— 有上级就写上级，没上级就写它是哪一类。
          const path = node("small", "library-inline-add-path", tagPathText(entry.tag) || (kindLabels[entry.tag.kind] || "标签"));
          row.append(dot, name, path);
          row.title = tagRowTitle(entry.tag);
          row.addEventListener("click", () => { void applyInlineAdd(item, entry.tag); });
        } else if (entry.type === "create") {
          row.classList.add("is-create");
          row.dataset.create = "1";
          const name = node("span", "library-inline-add-name", `新建「${entry.name.slice(0, 30)}」并贴上`);
          row.append(name);
          row.title = "目录里没有这个标签；回车会新建它，并建在当前选中章节下";
          row.addEventListener("click", () => { void createInlineTag(item, entry.name); });
        } else {
          row.classList.add("is-note");
          row.disabled = true;
          row.append(node("span", "library-inline-add-name", entry.text));
        }
        row.addEventListener("mouseenter", () => { inlineAdd.active = index; });
        list.append(row);
      });
    };

    input.addEventListener("input", () => { inlineAdd.query = input.value; inlineAdd.active = 0; renderList(); });
    input.addEventListener("keydown", (event) => {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        const rows = optionsFor(inlineAdd.query);
        if (!rows.length) return;
        inlineAdd.active = (inlineAdd.active + (event.key === "ArrowDown" ? 1 : -1) + rows.length) % rows.length;
        renderList();
        return;
      }
      if (event.key === "Enter") {
        event.preventDefault();
        const rows = optionsFor(inlineAdd.query);
        const entry = rows[inlineAdd.active] || rows[0];
        if (!entry) return;
        if (entry.type === "tag") void applyInlineAdd(item, entry.tag);
        else if (entry.type === "create") void createInlineTag(item, entry.name);
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        closeInlineAdd(item);
      }
    });
    close.addEventListener("click", () => closeInlineAdd(item));
    panel.append(field, list, hint);
    renderList();
    return { panel, input };
  }

  function closeInlineAdd(item) {
    inlineAdd.open = false; inlineAdd.itemId = null; inlineAdd.query = ""; inlineAdd.active = 0;
    inspectorRenderedKey = "";
    if (item) renderInspector(item);
  }

  // 1.25.68：把一颗标签拖到另一颗标签上 → 它就成为子标签；父标签在本题上收起，
  // 让子标签顶它的位。底层走目录的 set_parents（操作记录里能撤销）。
  // 1.26.24：拖放之后不再直接挂上去，先问一句「这两颗标签怎么排」——
  // 可以成为子标签，也可以并列（共享同一个上级）。两种排法在同一个地方说清楚。
  // 1.26.28：后代不再按类型算。1.26.27 以后老师的标签是一棵跨类型的树 ——
  // 解题方法可以是知识点的子标签。只认同类型的话，成环的那一道就拦不住，
  // 白白把请求发给后台，再换来一句「会形成循环」。
  function tagDescendants(root, tags) {
    const all = tags || (tagCatalogue.tags || []);
    const out = new Set();
    const stack = [all.find(t => String(t.id) === String(root.id))];
    while (stack.length) {
      const current = stack.pop();
      if (!current) continue;
      for (const child of all) {
        if ((child.parent_ids || []).some(pid => String(pid) === String(current.id))) {
          if (!out.has(String(child.id))) { out.add(String(child.id)); stack.push(child); }
        }
      }
    }
    return out;
  }

  // 1.26.28：编辑一颗标签时，能选的上级有哪些 —— 跟标签管理页的「设置父标签」
  // 用同一套规矩：不按类型分家。已经挂着的那种一律留着（哪怕它已停用），
  // 不然老师改个名字一保存，那条上下级关系就被悄悄抹掉了。
  // 自己和自己的后代不列 —— 选上去会成环。
  function tagParentCandidates(tags, options) {
    const all = tags || [];
    const settings = options || {};
    const excludeId = String(settings.excludeId || "");
    const keepIds = new Set((settings.keepIds || []).map(String));
    const blocked = tagDescendants({ id: excludeId }, all);
    const rows = all.filter((tag) => {
      const id = String(tag.id);
      if (id === excludeId || blocked.has(id)) return false;
      if (tag.active === false && !keepIds.has(id)) return false;
      return true;
    });
    // 名字按「类型 + 名字」才算唯一，所以两颗标签可能同名却分属不同类型。
    // 那时把类型标出来，他才分得清下拉里那颗是哪一类；不重名的就不标，
    // 免得满屏都是括号。
    // 按**整个目录**里的同名情况来数，不能只看候选 —— 他正在编辑的那颗自己
    // 不在候选里，可它照样会跟下拉里那颗撞名。
    const kindsByName = new Map();
    all.forEach((tag) => {
      const key = String(tag.name || "");
      const seen = kindsByName.get(key) || new Set();
      seen.add(tag.kind);
      kindsByName.set(key, seen);
    });
    return rows.map((tag) => {
      const ambiguous = (kindsByName.get(String(tag.name || "")) || new Set()).size > 1;
      return {
        id: tag.id, name: tag.name, kind: tag.kind,
        label: ambiguous ? tag.name + "（" + (kindLabels[tag.kind] || "标签") + "）" : tag.name,
      };
    });
  }

  // 1.26.24：两颗标签各挂在谁下面、是不是同一个上级 —— 拖放那一下就靠这两句说话。
  function tagParentList(tag) {
    const byId = new Map((tagCatalogue.tags || []).map(t => [String(t.id), t]));
    return (tag.parent_ids || []).map(id => byId.get(String(id))).filter(Boolean);
  }

  function tagSameParents(one, other) {
    const left = (one.parent_ids || []).map(String).sort();
    const right = (other.parent_ids || []).map(String).sort();
    return left.length === right.length && left.every((value, index) => value === right[index]);
  }

  // 1.26.24：两颗标签摆在一起只有两种排法。把要说的两句话一次算清楚，别到时候现拼
  // （现拼出来的话老师看不懂）。灰掉的选项必须在卡片上写清为什么灰。
  function tagRelationOptions(draggedTag, targetTag) {
    const named = (tag) => "「" + tag.name + "」";
    const options = [];

    // 一、成为子标签：被拖的那颗缩到目标里面。
    const isChildAlready = (draggedTag.parent_ids || []).map(String).includes(String(targetTag.id));
    // 两个方向都会成环：拖的是目标的子标签，或者拖的是目标的上级。
    const draggedUnderTarget = tagDescendants(targetTag).has(String(draggedTag.id));
    const targetUnderDragged = tagDescendants(draggedTag).has(String(targetTag.id));
    options.push({
      key: "child",
      label: "让" + named(draggedTag) + "成为" + named(targetTag) + "的子标签",
      hint: named(draggedTag) + "收到" + named(targetTag) + "里面；在标签目录里点开" + named(targetTag) + "才看得见它。",
      disabled: isChildAlready || draggedUnderTarget || targetUnderDragged,
      disabledReason: isChildAlready
        ? named(draggedTag) + "已经是" + named(targetTag) + "的子标签，不用再放一次。"
        : draggedUnderTarget
          ? named(draggedTag) + "是" + named(targetTag) + "的子标签，挂回去会成环。"
          : targetUnderDragged
            ? named(draggedTag) + "是" + named(targetTag) + "的上级，挂过去会成环。"
            : "",
    });

    // 二、并列：两颗共享同一个上级 —— 被拖的那颗挪到目标那一层去。
    const targetParents = tagParentList(targetTag);
    const draggedParents = tagParentList(draggedTag);
    const alreadySibling = tagSameParents(draggedTag, targetTag);
    let siblingHint;
    if (!targetParents.length) siblingHint = named(draggedTag) + "和" + named(targetTag) + "都留在最外层，谁也不套着谁。";
    else if (targetParents.length === 1) siblingHint = named(draggedTag) + "和" + named(targetTag)
      + "都挂在" + named(targetParents[0]) + "下面，并排着。";
    else siblingHint = named(draggedTag) + "和" + named(targetTag) + "挂的上级一样（都是 "
      + targetParents.map(t => t.name).join("、") + "），并排着。";
    if (draggedParents.length) {
      const current = draggedParents.length === 1
        ? named(draggedParents[0])
        : "「" + draggedParents.map(t => t.name).join("、") + "」";
      siblingHint += named(draggedTag) + "现在挂在" + current + "下面，选这个就改挂。";
    }
    options.push({
      key: "sibling",
      label: "让" + named(draggedTag) + "和" + named(targetTag) + "并列（"
        + (targetParents.length ? "同一个上级" : "都留在最外层") + "）",
      hint: siblingHint,
      disabled: targetUnderDragged || alreadySibling,
      disabledReason: targetUnderDragged
        ? named(draggedTag) + "是" + named(targetTag) + "的上级，两颗没法并列。"
        : alreadySibling
          ? "两个已经是同一个上级的了，本来就并列。"
          : "",
    });
    return options;
  }

  // 1.26.24：两颗标签之间的一次调整，最后都走这一条：改目录 → 重画这一题 → 说一句话。
  async function applyTagRelation(item, draggedTag, action, extra, successText) {
    try {
      const result = await tagRequest("/api/library/tags", { method: "POST", body: JSON.stringify({
        action, tag_id: String(draggedTag.id),
        revision: tagCatalogue.revision, request_id: tagRequestId(), ...extra
      }) });
      tagCatalogue = result.catalogue || await loadTagCatalogue();
      toast(successText, "success");
      inspectorRenderedKey = "";
      renderInspector(state.catalog.get(item.id) || item);
      if (document.body.classList.contains("library-directory-open")) directoryRender();
    } catch (error) {
      toast(error.message || "没挂上，原来的关系保留。", "error");
    }
  }

  // 1.25.68：把一颗标签挂到另一颗标签下面。
  async function nestTagUnder(item, draggedTag, parentTag) {
    if (!draggedTag || !parentTag) return;
    if (String(draggedTag.id) === String(parentTag.id)) return;
    // 1.26.27：不再按类型拦。老师的标签是他自己的一棵树，类型只是标签的一个属性。
    // 不让拖成自己的后代（防环）——两个方向都要拦。
    if (tagDescendants(parentTag).has(String(draggedTag.id))) { toast("「" + draggedTag.name + "」是「" + parentTag.name + "」的子标签，把它挂回去会成环。", "error"); return; }
    if (tagDescendants(draggedTag).has(String(parentTag.id))) { toast("「" + draggedTag.name + "」是「" + parentTag.name + "」的上级，把它挂到下面会成环。", "error"); return; }
    const currentParents = (draggedTag.parent_ids || []).map(pid => String(pid));
    if (currentParents.includes(String(parentTag.id))) { toast("「" + draggedTag.name + "」已经挂到「" + parentTag.name + "」下面了。", "info"); return; }
    await applyTagRelation(item, draggedTag, "add_parent", { parent_id: String(parentTag.id) },
      "「" + draggedTag.name + "」已挂到「" + parentTag.name + "」下面");
  }

  // 1.26.24：让两颗标签并列 —— 把被拖的那颗挪到目标同一个上级下面。
  async function makeSiblingOf(item, draggedTag, siblingTag) {
    if (!draggedTag || !siblingTag) return;
    if (String(draggedTag.id) === String(siblingTag.id)) return;
    if (tagDescendants(draggedTag).has(String(siblingTag.id))) { toast("「" + draggedTag.name + "」是「" + siblingTag.name + "」的上级，两颗没法并列。", "error"); return; }
    const parentIds = (siblingTag.parent_ids || []).map(String);
    if (tagSameParents(draggedTag, siblingTag)) { toast("「" + draggedTag.name + "」和「" + siblingTag.name + "」已经是同一个上级的了，本来就并列。", "info"); return; }
    const successText = parentIds.length
      ? "「" + draggedTag.name + "」和「" + siblingTag.name + "」现在挂在同一个上级下面，并排了"
      : "「" + draggedTag.name + "」和「" + siblingTag.name + "」现在都留在最外层，并排了";
    await applyTagRelation(item, draggedTag, "set_parents", { parent_ids: parentIds }, successText);
  }

  // 1.26.24：拖放之后弹一个小选择 —— 这两颗标签怎么排。选完才动目录。
  function openTagRelationChoice(item, draggedTag, targetTag) {
    const options = tagRelationOptions(draggedTag, targetTag);
    const dialog = node("dialog", "tag-picker-dialog library-tag-choice-dialog");
    const header = node("header", "tag-picker-head"), intro = node("div");
    intro.append(node("h2", "", "两颗标签怎么排？"),
      node("p", "tag-picker-subtitle", "你把「" + draggedTag.name + "」放到了「" + targetTag.name + "」上面。选一种排法。"));
    const close = node("button", "button", "关闭"); close.type = "button"; header.append(intro, close);
    const body = node("div", "library-tag-choice-body");
    options.forEach(option => {
      const card = node("button", "library-tag-choice-option");
      card.type = "button";
      card.append(node("strong", "", option.label), node("span", "library-tag-choice-hint", option.hint));
      if (option.disabled) {
        card.disabled = true;
        card.classList.add("is-disabled");
        // 灰控件旁边必须有一行看得见的说明 —— 悬停不算数。
        card.append(node("span", "library-tag-choice-blocked", option.disabledReason));
        card.title = option.disabledReason;
      } else {
        card.title = option.hint;
      }
      card.addEventListener("click", () => {
        if (option.disabled) return;
        dialog.close();
        if (option.key === "child") void nestTagUnder(item, draggedTag, targetTag);
        else void makeSiblingOf(item, draggedTag, targetTag);
      });
      body.append(card);
    });
    const footer = node("footer", "tag-picker-foot"), status = node("span", "helper", "选一个；不选就什么都不改。"),
      cancel = node("button", "button", "取消");
    cancel.type = "button"; footer.append(status, cancel);
    dialog.append(header, body, footer); document.body.append(dialog);
    const closeDialog = () => dialog.close();
    close.addEventListener("click", closeDialog); cancel.addEventListener("click", closeDialog);
    dialog.addEventListener("close", () => { dialog.remove(); });
    dialog.showModal();
  }

  function attachChipDnD(strip, item) {
    if (!strip || strip.dataset.dndAttached === "1") return;
    strip.dataset.dndAttached = "1";
    strip.querySelectorAll(".library-tag-chip[draggable='true']").forEach(chip => {
      chip.addEventListener("dragstart", (event) => {
        if (!chip.dataset.tagId) return;
        event.dataTransfer.effectAllowed = "move";
        event.dataTransfer.setData("text/x-tag", JSON.stringify({ id: chip.dataset.tagId, kind: chip.dataset.tagKind || "" }));
        chip.classList.add("is-dragging");
      });
      chip.addEventListener("dragend", () => {
        chip.classList.remove("is-dragging");
        strip.querySelectorAll(".is-drag-target").forEach(target => target.classList.remove("is-drag-target"));
      });
    });
    strip.addEventListener("dragover", (event) => {
      const chip = event.target.closest(".library-tag-chip[draggable='true']");
      if (!chip) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = "move";
      if (!chip.classList.contains("is-drag-target")) chip.classList.add("is-drag-target");
    });
    strip.addEventListener("dragleave", (event) => {
      const chip = event.target.closest(".library-tag-chip[draggable='true']");
      if (chip) chip.classList.remove("is-drag-target");
    });
    strip.addEventListener("drop", (event) => {
      const targetChip = event.target.closest(".library-tag-chip[draggable='true']");
      if (!targetChip) return;
      event.preventDefault();
      targetChip.classList.remove("is-drag-target");
      let payload; try { payload = JSON.parse(event.dataTransfer.getData("text/x-tag")); } catch (_) { return; }
      const draggedTag = (tagCatalogue.tags || []).find(t => String(t.id) === String(payload.id));
      const parentTag = (tagCatalogue.tags || []).find(t => String(t.id) === String(targetChip.dataset.tagId));
      if (!draggedTag || !parentTag) return;
      if (String(draggedTag.id) === String(parentTag.id)) return;
      // 1.26.24：先问「怎么排」，别直接挂上去。
      openTagRelationChoice(item, draggedTag, parentTag);
    });
  }
  function extrasNode(item, { includeSuggestions = true } = {}) {
    const box = node("div", "library-extras");
    const row = node("div", "library-tags");
    // 1.25.68：父 + 子都贴在这道题上时，父就不画出来——让更具体的那颗顶着位。
    // 父标签是否被子标签盖住，要看最新的目录（拖完一颗标签，目录刚改过，本题缓存可能没动）。
    const tagById = new Map((tagCatalogue.tags || []).map(t => [String(t.id), t]));
    const attached = (item.tag_assignments || []).filter(link => !link.needs_review);
    const isCovered = (link) => attached.some((other) => {
      if (other === link) return false;
      const otherFresh = tagById.get(String(other.tag.id)) || other.tag;
      return (otherFresh.parent_ids || []).some(pid => String(pid) === String(link.tag.id) && otherFresh.kind === link.tag.kind);
    });
    attached.filter(link => !isCovered(link))
      .forEach((link) => {
      const tag = link.tag;
      const wrapper = node("div", "library-tag-chip"), chip = tagHoverChip(item, link, "library-tag");
      // 1.25.93：用统一算出来的颜色（题卡上那颗也是同一个），不再只看标签自己有没有设色。
      const wrapperColor = workspace.tagColor(tag, tagCatalogue.tags || []);
      if (wrapperColor) wrapper.style.setProperty("--tag-color", wrapperColor);
      wrapper.dataset.tagId = tag.id;
      wrapper.dataset.tagKind = tag.kind;
      wrapper.draggable = true;
      wrapper.title = `${tag.name} · 拖到另一颗标签上：可以挂成它的子标签，也可以跟它并列（同一个上级）`;
      const remove = node("button", "library-tags-remove", "×"); remove.type = "button"; remove.dataset.tagId = tag.id; remove.title = `从本题移除「${tag.name}」`; remove.setAttribute("aria-label", remove.title);
      remove.disabled = inlineTagLocks.has(item.id); remove.draggable = false; remove.addEventListener("click", () => removeInlineTag(item, tag)); wrapper.append(chip, remove);
      row.append(wrapper);
    });
    attachChipDnD(row, item);
    const edit = node("button", "library-tags-edit", "＋ 添加标签"); edit.type = "button";
    edit.title = "为当前这道题添加标签 —— 输入上文的标签名，按回车贴上；不打开弹窗"; edit.disabled = inlineTagLocks.has(item.id);
    edit.addEventListener("click", () => { inlineAdd.open = !inlineAdd.open; inlineAdd.itemId = item.id; inlineAdd.query = ""; inlineAdd.active = 0; renderInspector(item); }); row.append(edit); box.append(row);
    if (inlineAdd.open && inlineAdd.itemId === item.id) {
      const built = buildInlineAddPanel(item);
      box.append(built.panel);
      // 等下一贞再聚焦，保证面板挂在了 DOM 里。
      queueMicrotask(() => built.input.focus());
    }
    const saved = inlineTagStates.get(item.id);
    if (saved) {
      const status = node("div", "library-tags-save-state"); status.setAttribute("role", "status"); status.append(node("small", "", saved.message));
      if (saved.operationId) { const undo = node("button", "button button-quiet button-small library-tags-undo", "撤销"); undo.type = "button"; undo.disabled = inlineTagLocks.has(item.id); undo.addEventListener("click", () => undoInlineTag(item)); status.append(undo); }
      if (saved.attempt) { const retry = node("button", "button button-small library-tags-retry", "核实上次操作"); retry.type = "button"; retry.disabled = inlineTagLocks.has(item.id); retry.addEventListener("click", () => submitInlineTagAttempt(state.catalog.get(item.id) || item, saved.attempt)); status.append(retry); }
      box.append(status);
    }
    const unresolved = (item.tag_assignments || []).filter((link) => link.needs_review);
    if (unresolved.length) {
      const review = node("div", "library-tag-legacy-review");
      review.append(node("span", "helper", "旧标签待核对：" + unresolved.map((link) => link.tag.name).join("、")));
      const manage = node("button", "button button-quiet button-small", "整理旧标签"); manage.type = "button";
      manage.addEventListener("click", openTagManager); review.append(manage); box.append(review);
    }
    if (includeSuggestions) {
      const pending = Array.from(suggestionAttempts.values()).find(attempt => attempt.itemId === item.id);
      if (pending && !suggestionLocks.has(pending.suggestionId)) {
        const recovery = node("div", "tag-suggestion-recovery"); recovery.append(node("small", "", "上次 AI 建议处理结果尚未核实"));
        const retry = node("button", "button button-small tag-suggestion-retry", "核实上次提交"); retry.type = "button";
        retry.addEventListener("click", () => resolveTagSuggestion({ ...item, tag_suggestion: { id: pending.suggestionId, status: "pending", suggestions: [] } }, pending.payload.action, recovery, pending.payload.indices, true)); recovery.append(retry); box.append(recovery);
      }
      // 待核对的建议直接摊在这里，而不是先摆一个「去核对」的按钮。
      // 这块下面本来就是空着的，而核对是最高频的动作 —— 让人点一下才看得见
      // AI 到底建议了什么，等于把最该显眼的东西藏进另一个窗口里。
      // 改名、采纳、拒绝都在这儿做完，标签窗口不再重复摆一套。
      if (item.tag_suggestion?.status === "pending") {
        const pendingCount = (item.tag_suggestion.suggestions || []).filter(entry => !entry.decision).length;
        const panel = tagSuggestionNode(item, { embedded: true });
        if (panel) box.append(panel);
        else {
          // 一条未定的建议都画不出来时（都已处理过），只说明「剩下的去哪儿看」，
          // 不再重复摆一套采纳/拒绝。
          const summary = node("div", "tag-suggestion-summary");
          const open = node("button", "button button-small tag-suggestion-open",
            pendingCount ? `AI 有 ${pendingCount} 条建议待核对 · 去核对` : "AI 的建议已核对完 · 打开标签窗口");
          open.type = "button"; open.title = "打开标签窗口添加标签";
          open.addEventListener("click", () => openTagEditor(item)); summary.append(open);
          if (item.tag_suggestion.message) summary.append(node("small", "", item.tag_suggestion.message));
          box.append(summary);
        }
      } else {
        const panel = tagSuggestionNode(item); if (panel) box.append(panel);
      }
    }
    if (item.tag_suggestion) {
      const history = node("button", "button button-quiet button-small library-tag-history-link", "AI 标签记录"); history.type = "button";
      history.addEventListener("click", () => openTagSuggestionHistory(item)); box.append(history);
    }
    Object.entries(item.job_errors || {})
      .filter(([kind, message]) => (kind === "tags" ? true : state.features.ai_answer)
        && !(kind === "tags" && item.tag_suggestion?.status === "failed" && item.tag_suggestion.message === message))
      .forEach(([kind, message]) => {
        const words = describeJobFailure(kind, message, aiReady(kind));
        const error = node("p", "library-job-error");
        error.title = words.title;
        error.append(node("strong", "", words.head));
        error.append(node("span", "", words.body));
        if (words.body2) error.append(node("span", "", words.body2));
        box.append(error);
      });
    return box.childNodes.length ? box : null;
  }

  // 「这个功能现在能不能用」只有一个口径。按钮显不显示、失败提示说不说人话，
  // 都从这里判断；写两份判定迟早会有一处忘了跟着改，于是界面又开始骗人。
  function aiReady(kind) {
    if (state.ai.mode === "assistant") return kind === "tags" && state.ai.ready === true;
    return state.ai.mode === "api" && state.ai.api_ready === true;
  }

  // 任务失败提示该怎么说，是另一件要单独定下来的事。同一条历史原因，在
  // 「服务还没配好」和「后来配好了」两种时候该讲的话完全不同：照抄历史原因，
  // 会让人以为此刻还没配好，于是反复回头检查已经配好的设置。
  // ready 传的是此刻的真实状态，不是当时的状态。
  function describeJobFailure(kind, message, ready) {
    const label = kind === "tags" ? "生成标签建议" : "AI 生成答案";
    const configurationIssue = /API 配置|服务商配置|密钥配置|模型配置|请重新配置|尚未配置/.test(message);
    if (configurationIssue && ready) {
      return {
        head: `${label}上次没跑成`,
        body: "，当时服务还没配好。现在已经配好了——整批落下的活，回题库页点「"
          + (kind === "tags" ? "补齐缺的知识点标签" : "补齐缺的参考答案") + "」一起补就行。",
        title: `这道题上次${kind === "tags" ? "生成标签建议" : "生成参考答案"}时，服务还没配好，所以没跑成。现在服务已经配好，可以重来。`
      };
    }
    return {
      head: `${label}未完成`,
      body: `：${message}`,
      body2: configurationIssue ? " 请到“设置 → API 配置”里配好并测试。" : "",
      title: message
    };
  }

  function jobButtons(item) {
    const buttons = [];
    const tagReady = aiReady("tags");
    const answerReady = aiReady("answer");
    if (!tagReady && !answerReady) return buttons;
    const details = item.job_details || [];
    const waiting = new Set(details.length ? details.filter((job) => job.executor === state.ai.mode).map((job) => job.kind) : item.jobs || []);
    if (tagReady && state.features.knowledge_tags && (!item.tag_suggestion || ["failed", "no_match", "review", "accepted", "rejected", "stale"].includes(item.tag_suggestion.status))) {
      const busy = waiting.has("tags");
      const prior = item.tag_suggestion && ["failed", "no_match", "review", "stale", "accepted", "rejected"].includes(item.tag_suggestion.status);
      // 名字要说清是「生成建议」不是「贴标签」：老师看见「AI 建议标签」会以为这就是
      // 贴标签的按钮，贴不上就说功能坏了。这一颗管这一道题，批量条那颗管勾选的题。
      const button = iconButton("button", "button button-quiet button-small", busy ? "正在生成标签建议…" : prior ? "重新生成建议" : state.ai.mode === "assistant" ? "交给助手提标签建议" : "AI 生成标签建议", busy ? "" : "plus");
      button.disabled = busy;
      button.title = busy
        ? "正在生成标签建议…"
        : "让 AI 给这道题生成标签建议。生成的只是建议，要你逐条核对确认后才贴到题目上。每道题调用一次 AI，会消耗额度。";
      button.addEventListener("click", () => queueJobs("tags", { ids: [item.id], retry: Boolean(prior) }));
      buttons.push(button);
    }
    if (answerReady && state.features.ai_answer && !item.has_answer && !item.ai_answer) {
      const busy = waiting.has("answer");
      const assistant = state.ai.mode === "assistant" && details.some((job) => job.kind === "answer" && job.executor === "assistant");
      const button = iconButton("button", "button button-quiet button-small", busy ? (assistant ? "待助手解答" : "AI 正在解答…") : "AI 解答", busy ? "" : "plus");
      button.disabled = busy;
      button.title = "原卷没有答案：使用已配置的 API 生成，结果标着“AI 参考 · 未核对”";
      button.addEventListener("click", () => queueJobs("answer", { ids: [item.id] }));
      buttons.push(button);
    }
    return buttons;
  }

  // ---------------------------------------------------------------- 助手工作台（1.26.34）
  // 助手交上来的东西都在这一块里：一处地方、一套动作。
  // 采纳之前题面一个字不动 —— 采纳是老师点了才改，改完卡上留一条提醒，
  // 老师对着原卷核对、再点通过，题库才更新。
  const ASSISTANT_FIELD_LABELS = {
    stem: "题干", options: "选项", question_type: "题型",
    answer: "答案", analysis: "解析", origin: "题源",
  };

  async function loadAssistantWorkbench() {
    try {
      const response = await fetch("/api/library/assistant/workbench?limit=50", { cache: "no-store" });
      if (!response.ok) return;
      state.assistantBoard = await response.json();
    } catch (_) { /* 读不到就保持上一次的样子，别打断题库 */ }
    renderAssistantWorkbench();
  }

  function assistantFieldText(field, value) {
    if (field === "options") {
      const options = value || {};
      const text = Object.entries(options).filter(([, item]) => String(item || "").trim())
        .map(([key, item]) => `${key}. ${item}`).join("　");
      return text || "（无选项）";
    }
    if (field === "question_type") return QB.TYPE_NAMES[value] || value || "（未定）";
    return String(value || "").trim() || "（空）";
  }

  function assistantDiffRow(field, before, after) {
    const row = node("div", "library-assistant-diff-row");
    row.append(node("span", "library-assistant-diff-label", ASSISTANT_FIELD_LABELS[field] || field));
    const sides = node("div", "library-assistant-diff-sides");
    const oldText = assistantFieldText(field, before);
    const newText = assistantFieldText(field, after);
    const old = node("div", "library-assistant-diff before");
    const now = node("div", "library-assistant-diff after");

    const diffEngine = (typeof window !== "undefined" && window.TiyoujuDiff) || (typeof globalThis !== "undefined" && globalThis.TiyoujuDiff) || null;
    if (!diffEngine || field === "question_type" || !oldText || !newText || oldText === "（空）" || newText === "（空）" ||
        (typeof document !== "undefined" && typeof document.createElement !== "function")) {
      old.append(node("span", "library-assistant-diff-tag", "原来"), node("span", "", oldText));
      now.append(node("span", "library-assistant-diff-tag", "改成"), node("span", "", newText));
    } else {
      const diffTokens = diffEngine.computeTokensDiff(oldText, newText);
      old.append(node("span", "library-assistant-diff-tag", "原来"), diffEngine.renderDiffTokens(diffTokens, "before", node));
      now.append(node("span", "library-assistant-diff-tag", "改成"), diffEngine.renderDiffTokens(diffTokens, "after", node));
    }
    sides.append(old, now);
    row.append(sides);
    return row;
  }

  async function openProposalQuestion(proposal, button) {
    button.disabled = true;
    try {
      const response = await fetch(`/api/library?ids=${encodeURIComponent(proposal.publication_id)}&limit=1`, { cache: "no-store" });
      const body = await response.json();
      const item = (body.items || [])[0];
      if (!item) { toast("这道题已经不在题库里了。", "error"); return; }
      openQuestion(item);
    } catch (_) { toast("这道题一时打不开，请稍后再试。", "error"); } finally { button.disabled = false; }
  }

  async function decideProposal(proposal, action, button) {
    button.disabled = true;
    const others = Array.from(button.closest(".library-assistant-item")?.querySelectorAll("button") || []);
    others.forEach((other) => { other.disabled = true; });
    try {
      const response = await fetch(`/api/library/assistant/proposals/${encodeURIComponent(proposal.id)}/decide`, {
        method: "POST", headers: { "Content-Type": "application/json", "X-QB-Request": "1" },
        body: JSON.stringify({ action, by: "老师" }) });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || "没能处理这条改动");
      toast(body.message || (action === "accept" ? "已采纳。" : "已记下不采纳。"), action === "accept" ? "success" : "");
      await loadAssistantWorkbench();
      if (action === "accept") void load({ quiet: true });
    } catch (error) {
      toast(error.message || "没能处理这条改动", "error");
      others.forEach((other) => { other.disabled = false; });
    }
  }

  async function decideProposalBatch(payload, button, confirmMessage) {
    if (confirmMessage && typeof window !== "undefined" && typeof window.confirm === "function" && !window.confirm(confirmMessage)) {
      return;
    }
    const siblings = Array.from(button.closest(".library-assistant-toolbar")?.querySelectorAll("button") || []);
    button.disabled = true;
    siblings.forEach((other) => { other.disabled = true; });
    try {
      const response = await fetch("/api/library/assistant/proposals/batch-decide", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-QB-Request": "1" },
        body: JSON.stringify({ by: "老师", ...payload }),
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || "没能批量处理提案");
      toast(body.message || "已批量处理提案。", payload.action === "accept" ? "success" : "");
      await loadAssistantWorkbench();
      if (payload.action === "accept") void load({ quiet: true });
    } catch (error) {
      toast(error.message || "没能批量处理提案", "error");
      button.disabled = false;
      siblings.forEach((other) => { other.disabled = false; });
    }
  }

  function renderAssistantWorkbench() {
    const board = $("assistantWorkbench");
    const body = $("assistantWorkbenchBody");
    if (!board || !body) return;
    const data = state.assistantBoard;
    if (!data) { board.hidden = true; return; }
    const proposals = data.proposals || [];
    const running = data.running || [];
    const totalPending = Number.isInteger(data.pending?.text) ? data.pending.text : proposals.length;
    if (!totalPending && !proposals.length && !running.length) {
      board.hidden = true;
      body.replaceChildren();
      $("assistantWorkbenchCount").textContent = "";
      return;
    }
    const wasHidden = board.hidden;
    board.hidden = false;
    $("assistantWorkbenchCount").textContent = totalPending
      ? (totalPending > proposals.length
        ? `${totalPending} 条待核对（当前展示前 ${proposals.length} 条）`
        : `${totalPending} 条待核对`)
      : "助手在干活";
    body.replaceChildren();

    const teacher = data.teacher || {};
    if (teacher.here) {
      body.append(node("p", "library-assistant-board-note",
        `你正在看第 ${teacher.number} 题${teacher.state === "editing" ? "，还没保存" : ""}。助手会绕开这道题。`));
    }
    if (running.length) {
      const line = running.map((job) => `${job.agent || "助手"} 领走了第 ${job.number} 题（${job.kind === "tags" ? "贴标签" : "补答案"}）`).join("；");
      body.append(node("p", "library-assistant-board-note", `正在干的活：${line}。`));
    }

    const solutionOnlyCount = Number.isInteger(data.pending?.solution_only)
      ? data.pending.solution_only
      : proposals.filter((proposal) => proposal.solution_only).length;
    const byAgent = Array.isArray(data.by_agent) ? data.by_agent : [];
    if (totalPending > 0 && (totalPending > 1 || solutionOnlyCount > 0)) {
      const toolbar = node("div", "library-assistant-toolbar");
      const summaryParts = [`共 ${totalPending} 条待核对提案`];
      if (solutionOnlyCount > 0) summaryParts.push(`其中 ${solutionOnlyCount} 条仅改答案/解析`);
      if (byAgent.length) {
        const agentSummary = byAgent
          .map((entry) => `${entry.agent} ${entry.total} 条${entry.solution_only ? `（纯答案解析 ${entry.solution_only} 条）` : ""}`)
          .join("、");
        summaryParts.push(`来源：${agentSummary}`);
      }
      if (totalPending > proposals.length) {
        summaryParts.push(`下方列表仅展示最新 ${proposals.length} 条，批量按钮作用于全部匹配提案`);
      }
      toolbar.append(node("p", "library-assistant-summary", `${summaryParts.join("；")}。`));

      const batchActions = node("div", "library-assistant-batch-actions");
      if (solutionOnlyCount > 0) {
        const acceptSolutions = node("button", "button button-small", `批量采纳全部 ${solutionOnlyCount} 条答案解析`);
        acceptSolutions.type = "button";
        acceptSolutions.title = "仅批量采纳只改答案或解析的提案，直接写入正式题库解析版本，不动源题卡、不改变审核通过状态，且支持整批撤销。";
        acceptSolutions.addEventListener("click", () => void decideProposalBatch(
          { action: "accept", scope: "solution_only" },
          acceptSolutions,
          `确认直接采纳全部 ${solutionOnlyCount} 条仅改答案/解析的提案并写入正式题库吗？（不动原题卡、不改变审核勾；涉及题干、选项、题型或题源的提案不会被批量采纳。）`
        ));
        batchActions.append(acceptSolutions);
      }
      if (totalPending >= 2) {
        const rejectAll = node("button", "button button-quiet button-small", `全部不采纳并清空（${totalPending} 条）`);
        rejectAll.type = "button";
        rejectAll.title = "将当前全部待核对提案标记为不采纳并清空工作台（题面和解析都不改动）。";
        rejectAll.addEventListener("click", () => void decideProposalBatch(
          { action: "reject", scope: "all", reason: "老师批量清空未采纳" },
          rejectAll,
          `确认将全部 ${totalPending} 条待核对提案标记为不采纳并清空工作台吗？此操作不会改动任何题面或解析。`
        ));
        batchActions.append(rejectAll);
      }
      if (byAgent.length > 1) {
        byAgent.forEach((entry) => {
          const clearAgent = node("button", "button button-quiet button-small", `清空「${entry.agent}」的 ${entry.total} 条提案`);
          clearAgent.type = "button";
          clearAgent.title = `仅拒绝并清空来自 ${entry.agent} 的 ${entry.total} 条待核对提案。`;
          clearAgent.addEventListener("click", () => void decideProposalBatch(
            { action: "reject", scope: "all", agent: entry.agent, reason: `老师批量清空「${entry.agent}」的提案` },
            clearAgent,
            `确认将「${entry.agent}」交上来的全部 ${entry.total} 条提案标记为不采纳并清空吗？`
          ));
          batchActions.append(clearAgent);
        });
      }
      if (batchActions.children.length) toolbar.append(batchActions);
      body.append(toolbar);
    }

    proposals.forEach((proposal) => {
      const item = node("li", "library-assistant-item");
      const head = node("div", "library-assistant-item-head");
      const title = node("button", "library-assistant-item-title", `第 ${proposal.number} 题`);
      title.type = "button";
      title.title = "打开这道题，对照原卷看";
      title.addEventListener("click", () => void openProposalQuestion(proposal, title));
      const changed = proposal.changed || [];
      const meta = node("span", "library-assistant-item-meta",
        `${proposal.source_filename || ""} · ${proposal.agent || "助手"} 交上来 · 改了${changed.map((key) => ASSISTANT_FIELD_LABELS[key] || key).join("、")}`);
      head.append(title, meta);
      if (proposal.solution_only) {
        head.append(node("span", "library-assistant-badge", "仅改答案解析 · 采纳直入正式题库"));
      }
      if (changed.includes("analysis") && !changed.includes("answer")) {
        head.append(node("span", "library-assistant-badge library-assistant-badge-warn", "未填答案（仅解析）"));
      }
      item.append(head);

      const diff = node("details", "library-assistant-diff");
      diff.append(node("summary", "", "看改了什么"));
      changed.forEach((key) => {
        diff.append(assistantDiffRow(key, (proposal.before || {})[key], (proposal.after || {})[key]));
      });
      item.append(diff);

      const actions = node("div", "library-assistant-item-actions");
      const accept = node("button", "button button-small", "采纳这道改动");
      accept.type = "button";
      accept.title = proposal.solution_only
        ? "直接写入正式题库答案解析，不动源题卡和审核状态。"
        : "把题卡改成助手提议的样子。改完卡上会留一条提醒，你对照原卷核对后再点通过，题库才更新。";
      accept.addEventListener("click", () => void decideProposal(proposal, "accept", accept));
      const reject = node("button", "button button-quiet button-small", "不采纳这道改动");
      reject.type = "button";
      reject.title = "不改题面。这条记下来，同一个助手不会再提一样的改法。";
      reject.addEventListener("click", () => void decideProposal(proposal, "reject", reject));
      actions.append(accept, reject);
      item.append(actions);
      body.append(item);
    });
    // 有待核对的就把块展开：老师不用自己去找这一块。
    if (wasHidden && (proposals.length || totalPending > 0)) board.open = true;
  }

  // 1.26.34：报一声「老师此刻在这道题上做什么」，助手据此绕开。
  // 离开这道题就报空；开着的时候两分钟报一次，助手那边就不会把「十分钟前」当成现在。
  const teacherActivity = { questionId: null, state: "viewing", timer: 0, beat: 0 };
  function reportTeacherActivity(questionId, mode) {
    teacherActivity.questionId = questionId || null;
    teacherActivity.state = mode || "viewing";
    window.clearTimeout(teacherActivity.timer);
    teacherActivity.timer = window.setTimeout(() => { void sendTeacherActivity(); }, 250);
    scheduleTeacherHeartbeat();
  }
  function scheduleTeacherHeartbeat() {
    window.clearTimeout(teacherActivity.beat);
    if (!teacherActivity.questionId) return;
    teacherActivity.beat = window.setTimeout(() => {
      void sendTeacherActivity();
      scheduleTeacherHeartbeat();
    }, 120000);
  }
  async function sendTeacherActivity() {
    const body = teacherActivity.questionId
      ? { question_id: teacherActivity.questionId, state: teacherActivity.state }
      : {};
    try {
      await fetch("/api/teacher-presence", {
        method: "POST", headers: { "Content-Type": "application/json", "X-QB-Request": "1" },
        body: JSON.stringify(body) });
    } catch (_) { /* 报不上也不影响什么 */ }
  }

  function render() {
    const viewport = captureLibraryViewport();
    renderFacets();
    if (document.body.classList.contains("library-directory-open")) directoryRender();
    const notice = $("assistantTaskNotice");
    notice.hidden = true;
    notice.textContent = "";
    renderActiveFilters();
    renderBasket();
    syncSelection();
    const shown = visibleItems();
    if (!shown.some((item) => item.id === state.inspectorId)) state.inspectorId = shown[0]?.id || "";
    // Unchanged cards are kept as they are (an opened answer stays open while jobs finish).
    const previous = state.cards || new Map();
    state.cards = new Map();
    // 1.26.56：40 张题卡逐个 append 进 live DOM —— 每插一张就触发一次样式重算，
    // 实测 RecalcStyle 75 次 / 211 ms，全花在首屏上。攒进 fragment 一次插入。
    //
    // 1.26.57（第十九轮）：别再每加一页就把整面卡片墙拆了重装。
    // 原来每次 render 都先 replaceChildren() 清空，再把（复用的）节点一张张插回去 ——
    // 实测每追加 40 题就产生一个 302ms→892ms 的主线程长任务（随卡片数线性涨），
    // API 本身只要 130ms，全花在拆装上。现在：新顺序的节点数组跟当前 DOM 比一下，
    // 当前 children 若是新数组的严格前缀（只在末尾多了新卡），就只 append 尾部；
    // 顺序变了、卡片被删了、筛选变了，照旧 replaceChildren 全量替换（兜底不能少）。
    const basketSet = new Set(state.basket);
    const nodes = [];
    shown.forEach((item, index) => {
      const signature = JSON.stringify([item, basketSet.has(item.id), state.features, state.ai.mode, state.selected.has(item.id), state.expanded.has(item.id), state.opened.has(item.id), state.tag, state.tagAll, state.tagAny, state.tagNot, state.tagMode]);
      const kept = previous.get(item.id);
      // 复用的前提是它此刻确实挂在列表里 —— 否则这面墙会凭空少卡片。
      const node = kept && kept.signature === signature && kept.node.parentNode === ui.list ? kept.node : card(item);
      syncSourceLabel(node, item, index > 0 ? shown[index - 1] : null);
      node.classList.toggle("inspector-active", state.inspectorId === item.id);
      if (state.inspectorId === item.id) node.setAttribute("aria-current", "true"); else node.removeAttribute("aria-current");
      state.cards.set(item.id, { signature, node });
      nodes.push(node);
    });
    if (!shown.length) {
      const empty = node("div", "library-empty");
      const filtered = Boolean(state.q.trim() || state.document || state.type || state.review || state.answer || state.tag
        || state.tagAll || state.tagAny || state.tagNot || state.untaggedKnowledge || state.tagReview);
      empty.append(node("p", "", state.view === "selected" ? (state.basket.length ? "选题尚未载入。" : "试题篮还是空的。") : filtered ? "没有找到符合条件的题目。" : "题库还是空的。"));
      if (state.view === "selected") empty.append(node("p", "helper", state.basket.length ? "在右侧重试，或移出已撤回的题目。" : "回到全部题目，选择需要的题加入试题篮。"));
      else if (filtered) {
        empty.append(node("p", "helper", "试试其他关键词，或清除筛选查看全部题目。"));
        const reset = node("button", "button button-small", "清除搜索与筛选");
        reset.type = "button";
        reset.addEventListener("click", () => {
          clearFilters();
        });
        empty.append(reset);
      } else {
        empty.append(node("p", "helper", "先导入试卷，核对题卡后点“入库”，题目就会出现在这里。没有密钥也能从原卷选题。"));
        const upload = node("a", "button button-primary", "导入试卷");
        upload.href = "/#dropZone";
        empty.append(upload);
      }
      ui.list.replaceChildren(empty);
    } else {
      const current = Array.from(ui.list.children);
      const canAppend = current.length <= nodes.length && current.every((child, index) => child === nodes[index]);
      if (canAppend) {
        // 尾部新增的卡片也要批量插入：逐个 append 会触发 N 次样式重算
        // （1.26.56 踩过的坑，见 test_library_first_screen_render_cost.js）。
        const fragment = document.createDocumentFragment();
        for (let index = current.length; index < nodes.length; index++) fragment.append(nodes[index]);
        ui.list.append(fragment);
      } else {
        ui.list.replaceChildren(...nodes);
      }
    }
    renderInspector(state.catalog.get(state.inspectorId) || shown.find((item) => item.id === state.inspectorId) || null);
    const currentQuestion = state.catalog.get(state.questionReturnId);
    if ($("questionDialog").open && currentQuestion && state.questionSignature !== questionSignature(currentQuestion)) openQuestion(currentQuestion);
    setStatus(state.view === "selected" ? `试题篮 ${state.basket.length} 题 · 已载入 ${shown.length} 题。已选题目不受搜索与筛选影响。`
      : state.total
      ? `共 ${state.total} 题 · 已显示 ${state.items.length} 题${state.q ? `，匹配“${state.q}”` : ""}`
      : "");
    ui.more.hidden = state.view === "selected" || state.items.length >= state.total;
    if (state.view !== "selected" && state.retainedTagItems.size) updateLibraryMatchStatus();
    scheduleReadingOverflowHints(ui.list);
    if (state.focus) {
      const target = document.getElementById(`q-${state.focus}`);
      if (target) {
        requestAnimationFrame(() => target.scrollIntoView({ behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "center" }));
        state.focus = "";
      }
    } else restoreLibraryViewport(viewport);
  }

  // Optional guidance is checked where it is produced, so a re-render, a
  // question switch or a new window cannot bring a dismissed hint back.
  function hintHidden(category) {
    return Boolean(window.QBShortcutHelp?.hintDismissed?.(category));
  }

  // 「已显示 X / 共 Y 题」这类日常信息，窄屏收得起来；但「上次读取的结果还没应用」
  // 「撤回失败」这类话不能跟着一起消失 —— 手机上出了问题，界面上一个字都没有。
  function setStatus(text, tone = "plain") {
    ui.status.textContent = text;
    ui.status.dataset.tone = tone;
  }

  function readingOverflowHints(container) {
    container.querySelectorAll(".reading-overflow-hint").forEach((hint) => hint.remove());
    // A genuinely wide formula always stays focusable and horizontally
    // scrollable; only the sentence explaining it is dismissible.
    const hintOff = hintHidden("reading-overflow");
    // 1.26.56：先只读、再只写。
    // 原来在一个 forEach 里读 clientWidth/scrollWidth，读到一个溢出的就 after(hint)
    // 写一个提示节点 —— 写完布局失效，下一个字段再读一次又逼一次布局，
    // 读一次写一次循环，把整页布局反复逼出来（实测 Layout 59 次 / 654 ms）。
    const overflowFields = [];
    container.querySelectorAll(".qb-stem-body, .qb-option-body, .qb-analysis").forEach((field) => {
      if (!field.clientWidth || field.scrollWidth <= field.clientWidth + 2) return;
      overflowFields.push(field);
    });
    overflowFields.forEach((field) => {
      field.tabIndex = 0;
      field.setAttribute("aria-label", "题目内容，可左右滚动查看完整公式");
      if (hintOff) return;
      const hint = node("span", "reading-overflow-hint", "左右滑动查看完整公式；键盘可用左右方向键。");
      (field.closest(".qb-stem, .qb-option") || field).after(hint);
    });
  }

  // 1.26.56：溢出提示的测量别再挂在 requestAnimationFrame 上 ——
  // rAF 回调跑完浏览器才 paint，等于把这几百毫秒顶在首屏绘制前面。
  // 挪到空闲时做：题卡先出来，提示随后补上。
  let overflowHintCancel = null;
  function scheduleReadingOverflowHints(container) {
    if (overflowHintCancel) { overflowHintCancel(); overflowHintCancel = null; }
    const run = () => { overflowHintCancel = null; readingOverflowHints(container); };
    if (typeof window.requestIdleCallback === "function") {
      const handle = window.requestIdleCallback(run, { timeout: 400 });
      overflowHintCancel = () => window.cancelIdleCallback(handle);
    } else {
      const handle = window.setTimeout(run, 1);
      overflowHintCancel = () => window.clearTimeout(handle);
    }
  }

  function visibleItems() {
    if (state.view !== "selected") {
      const items = state.items.slice();
      for (const retained of state.retainedTagItems.values()) {
        if (!items.some(item => item.id === retained.item.id)) items.splice(Math.min(retained.index, items.length), 0, retained.item);
      }
      return items;
    }
    const missing = new Set(state.basketMissing.map((item) => item.id));
    return state.basket.filter((id) => !missing.has(id)).map((id) => state.catalog.get(id)).filter(Boolean);
  }

  function clearFilters() {
    window.clearTimeout(searchTimer);
    state.q = state.document = state.type = state.review = state.answer = state.tag = "";
    state.tagAll = state.tagAny = state.tagNot = ""; state.tagMode = "all"; state.untaggedKnowledge = state.tagReview = false;
    ui.search.value = "";
    syncUrl();
    void load();
  }

  function renderActiveFilters() {
    const box = $("activeFilters");
    box.replaceChildren();
    const source = state.facets?.sources?.find((row) => row.document_id === state.document);
    const labels = [["q", state.q.trim() ? `搜索：${state.q.trim()}` : ""],
      ["document", state.document ? `来源：${source?.filename || "当前试卷"}` : ""],
      ["type", state.type ? `题型：${QB.TYPE_NAMES[state.type] || state.type}` : ""],
      ["review", state.review ? (state.review === "ai" ? "AI 审核" : "人工核对") : ""],
      ["answer", state.answer ? (state.answer === "yes" ? "有原卷答案" : "无原卷答案") : ""],
      ["tag", state.tag ? `知识点：${state.tag}` : (state.tagAny && state.selectedTagNames?.[state.tagAny]) ? `标签：${state.selectedTagNames[state.tagAny]}` : (state.tagAll || state.tagAny || state.tagNot) ? "标签筛选已启用" : state.untaggedKnowledge ? "未标知识点" : state.tagReview ? tagReviewLabel(tagReviewCounts()) : ""]];
    box.hidden = state.view === "selected" || !labels.some(([, label]) => label);
    if (box.hidden) return;
    labels.forEach(([key, label]) => {
      if (!label) return;
      // 标签名和卷名都可能有二十来个字（目录里就有「分类加法计数原理与分步乘法计数原理」），
      // 212px 的筛选栏装不下。以前「标签 ×」是一整段文字，断行会断在词中间，
      // × 被挤到第二行单独待着，看着像出了错。改成名字截断、× 永远跟在同一行。
      const remove = node("button", "library-filter-chip");
      remove.type = "button";
      remove.title = label;
      remove.setAttribute("aria-label", `取消${label}`);
      remove.append(node("span", "label", label), node("span", "drop", "×"));
      // 1.25.64：标签筛选条的颜色用同一标签的颜色 —— 目录看的颜色、筛选条看的颜色，
      // 详情里看到的颜色都是同一根色。改了标签颜色，这一栏会自动跟着变。
      if (key === "tag") {
        const tagId = state.tag || state.tagAny || state.tagAll || state.tagNot;
        if (tagId) {
          const t = tagCatalogue.tags.find(x => String(x.id) === String(tagId));
          // 1.25.93：筛选条上这颗标签也用统一算出来的颜色，跟目录、详情里那颗是同一个。
          const chipColor = t ? workspace.tagColor(t, tagCatalogue.tags || []) : "";
          if (chipColor) remove.style.setProperty("--tag-color", chipColor);
        }
      }
      remove.addEventListener("click", () => {
        if (key === "tag") { state.tag = ""; state.tagAll = state.tagAny = state.tagNot = ""; state.tagMode = "all"; state.untaggedKnowledge = state.tagReview = false; }
        else state[key] = "";
        ui.search.value = state.q; syncUrl(); void load();
      });
      box.append(remove);
    });
    const clear = node("button", "button button-quiet button-small", "清除筛选");
    clear.type = "button";
    clear.addEventListener("click", clearFilters);
    box.append(clear);
    const saveFolderBtn = node("button", "button button-quiet button-small eagle-save-folder-action", "★ 保存为智能文件夹");
    saveFolderBtn.type = "button";
    saveFolderBtn.title = "将当前的全部组合条件（题型、标签、来源、关键词等）保存为智能文件夹";
    saveFolderBtn.addEventListener("click", () => {
      window.EagleFilterBarInstance?._renderSmartFolderDropdown();
      if (window.EagleFilterBarInstance) {
        window.EagleFilterBarInstance.toggleDropdown("smartFolder", window.EagleFilterBarInstance.smartFolderCapsule.btn, window.EagleFilterBarInstance.smartFolderCapsule.panel);
      }
    });
    box.append(saveFolderBtn);
    // 1.25.78：在筛选行尾部加一颗"处理完自动跳下一条"开关。
    // 放在 activeFilters 而不是 libraryTodos 里，老师不用展开"还有活没干"的下拉就能看见。
    if (state.tagReview) {
      const adv = node("button", `library-auto-advance${state.autoAdvanceSuggestion ? " active" : ""}`,
        state.autoAdvanceSuggestion ? "✓ 处理完自动跳下一条" : "处理完自动跳下一条");
      adv.type = "button";
      adv.title = state.autoAdvanceSuggestion
        ? "已开启：提交当前题的建议后，自动跳到下一道仍有未处理建议的题。再点一下关掉。"
        : "点一下开启；开启后，处理完本题建议会自动滚到下一道有建议的题，方便清空一大批。";
      adv.setAttribute("aria-pressed", String(state.autoAdvanceSuggestion));
      adv.addEventListener("click", () => { state.autoAdvanceSuggestion = !state.autoAdvanceSuggestion; syncUrl(); renderActiveFilters(); });
      box.append(adv);
    }
  }

  // 「AI 生成标签建议」什么时候能用：功能开了、并且 API 配好测过了。
  // 单独抽出来是因为 syncSelection 里既要拿它决定灰不灰，又要拿它写悬停说明，
  // 两处各写一遍的话，改了一处忘了另一处就会说一套做一套。
  function suggestTagsReady() {
    return state.features.knowledge_tags === true && state.ai.mode === "api" && state.ai.api_ready === true;
  }
  // 灰着的按钮必须说清「为什么灰、接下来该怎么办」，而且三种原因要分开说：
  // 「功能没开」「还没填密钥」「填了但没测过」—— 原来一律写成「配置并测试通过」，
  // 老师换过密钥后没重测，看见这句话只会以为功能坏了。
  function suggestTagsTitle() {
    // 状态还没读到的时候不要下结论：页面刚打开那一刻这两样都是空的，
    // 说「功能没开」或「没配 API」都是冤枉人。
    if (state.ai.api_ready === undefined) return "正在读取 API 状态，请稍等一下。";
    if (state.features.knowledge_tags !== true) return "题库里没有开启「AI 生成标签建议」这项功能，要到「设置」里打开才能用。";
    const count = state.selected.size;
    if (state.ai.mode !== "api") return "现在是助手模式，不能自己调 API。到「设置 → API 配置」里切成独立 API 并测一次，这一项才能用。";
    if (state.ai.api_ready !== true) {
      if (state.ai.key_configured !== true) return "还没填 API 密钥。到「设置 → API 配置」里填上密钥、选好模型，再点一次「测试连接」，这一项才能用。";
      return "密钥填好了，但连接还没测过（换过密钥或改过模型都要重测）。到「设置 → API 配置」里点一次「测试连接」，这一项就能用。";
    }
    return count
      ? `让 AI 给勾选的 ${count} 道题生成标签建议。生成的只是建议，要你逐条核对确认后才贴到题目上。每道题调用一次 AI，会消耗额度。`
      : "先在左边勾几道题，再点这个让 AI 给它们生成标签建议。生成的只是建议，要你逐条核对确认后才贴到题目上。每道题调用一次 AI，会消耗额度。";
  }
  // 悬停看不见的东西等于没说：光靠 title 解释为什么灰，老师多半根本不会把鼠标
  // 放上去。所以按钮旁边常驻一行短提示，写清差哪一步、去哪做。
  function suggestTagsHint() {
    if (state.ai.api_ready === undefined) return "";
    if (state.features.knowledge_tags !== true) return "这项功能没开：到「设置」里打开";
    if (state.ai.mode !== "api") return "现在是助手模式：到「设置 → API 配置」切成独立 API";
    if (state.ai.api_ready !== true) return state.ai.key_configured === true
      ? "API 还没测过：到「设置 → API 配置」测一次"
      : "还没填 API 密钥：到「设置 → API 配置」填上";
    return "";
  }

  function syncSelection() {
    const shown = visibleItems();
    const count = shown.filter((item) => state.selected.has(item.id)).length;
    $("selectVisible").checked = Boolean(shown.length && count === shown.length);
    $("selectVisible").indeterminate = count > 0 && count < shown.length;
    $("selectVisible").disabled = !shown.length;
    // 1.25.31：加载的只是前几十道，还想全选当前筛选结果时，用这一颗。
    const selectAll = $("selectAllFiltered");
    if (selectAll) {
      const more = state.view !== "selected" && Number(state.total) > shown.length;
      selectAll.hidden = !more;
      if (more) selectAll.textContent = `选中全部 ${Number(state.total)} 道`;
    }
    $("selectionCount").textContent = `已勾选 ${state.selected.size} 题`;
    document.querySelector(".library-bulk")?.classList.toggle("has-selection", state.selected.size > 0);
    for (const [id, feature] of [["generateSelectedAnswers", "ai_answer"]]) {
      const button = $(id);
      button.hidden = !state.features[feature] || state.ai.mode !== "api" || state.ai.api_ready !== true;
      button.disabled = !state.selected.size;
    }
    // 1.25.20：「AI 生成标签建议」原来跟着另一颗一起藏，条件是「功能开了、API 配了、
    // 而且你已经勾了题」。老师什么都没勾的时候页面上一个入口都没有，于是以为这个
    // 功能不存在。改成常驻：任何时候都在，只是没勾题时灰着；灰着的时候要说清
    // 是要先勾题、还是要去开功能配 API —— 只看到一个灰按钮，等于没有入口。
    const suggest = $("generateSelectedTags");
    suggest.hidden = false;
    suggest.disabled = !state.selected.size || !suggestTagsReady();
    suggest.title = suggestTagsTitle();
    // 灰着的时候，旁边常驻一行话，写清差哪一步、去哪做。悬停说明看不见就等于没说。
    const hint = $("suggestTagsHint");
    if (hint) { hint.textContent = suggestTagsHint(); hint.hidden = !hint.textContent; }
    $("addSelected").disabled = !state.selected.size;
    $("withdrawSelected").disabled = !state.selected.size;
    $("clearSelection").disabled = !state.selected.size;
    $("editSelectedTags").disabled = !state.selected.size;
    $("editSelectedTags").textContent = state.selected.size ? `整理勾选题的标签（${state.selected.size}）` : "整理勾选题的标签";
  }

  async function batchItems(ids) {
    if (!ids.length) return { items: [], missing: [] };
    const response = await fetch("/api/library/batch", { method: "POST", cache: "no-store",
      headers: { "Content-Type": "application/json", "X-QB-Request": "1" }, body: JSON.stringify({ ids }) });
    const body = await response.json().catch(() => { throw new Error("选题读取失败，请重试"); });
    if (!response.ok) throw new Error(body.error || "选题读取失败，请重试");
    if (!Array.isArray(body.items) || !Array.isArray(body.missing)) throw new Error("选题返回不完整，请重试");
    const returned = new Set([...body.items, ...body.missing].map((item) => item.id));
    for (const id of ids) if (!returned.has(id)) body.missing.push({ id, reason: "题目未返回，请重试" });
    return body;
  }

  // 1.13.6：这道题为什么用不了。reason 是后端的状态枚举（superseded / withdrawn /
  // not_found），直接印出来就是一句英文。后端已经带了一句中文，这里以它为准，
  // 兜底再翻一次本地表 —— 界面上不该出现任何英文枚举。
  const MISSING_REASONS = { superseded: "题面改过，这道题已经有新版本了", withdrawn: "这道题已撤回", not_found: "这道题已不存在" };
  // 有没有中文：用来分辨「后端给的英文状态枚举」和「前端自己写的一句人话」。
  function hasChinese(text) {
    return /[\u4e00-\u9fa5]/.test(String(text || ""));
  }

  // 22.x：reason 有两种来路 —— 后端给的状态枚举，和前端自己塞的一句人话
  // （读取失败、连不上服务器）。以前只有枚举认得，枚举之外的自由文本一律被压成
  // 「这道题当前不能使用」：后端整个挂掉的时候，篮子里每一道好题都被说成
  // 「这道题有问题」，老师照着这句话把题全移出篮子。现在自由文本照原样说出来。
  function missingReason(entry) {
    if (!entry) return "这道题当前不能使用";
    if (typeof entry === "string") {
      return MISSING_REASONS[entry] || (hasChinese(entry) ? entry : "这道题当前不能使用");
    }
    if (entry.message) return entry.message;
    if (entry.reason) {
      if (MISSING_REASONS[entry.reason]) return MISSING_REASONS[entry.reason];
      // 前端自己塞的一句人话（读取失败、连不上服务器）照原样说出来：后端整个
      // 挂掉的时候，每一道题的原因都是同一句「为什么没读出来」，不能一律压成
      // 「这道题当前不能使用」—— 那等于把系统故障说成题目有问题。
      // 认不出来的英文枚举仍然兜底：界面上不该出现英文。
      return hasChinese(entry.reason) ? entry.reason : "这道题当前不能使用";
    }
    return "这道题当前不能使用";
  }

  // 把篮里那一道换成它现在该用的版本，位置不变。老师刚改完题面回来发现的正是这个：
  // 篮里那道已经不能用了，可下一步该是什么，界面上一个字都没说。
  function swapBasketForReplacement(entry) {
    const replacement = entry?.replacement_id;
    if (!replacement || !state.basket.includes(entry.id)) return false;
    state.basket = state.basket.map((id) => (id === entry.id ? replacement : id));
    saveBasket();
    refreshBasket({ force: true });
    render();
    return true;
  }

  async function refreshBasket({ force = false } = {}) {
    const ids = [...state.basket];
    const signature = JSON.stringify(ids);
    if (!force && signature === state.basketSignature) return;
    state.basketSignature = signature;
    const token = ++state.basketToken;
    state.basketLoading = Boolean(ids.length);
    renderBasket();
    try {
      const body = await batchItems(ids);
      if (token !== state.basketToken) return;
      body.items.forEach((item) => state.catalog.set(item.id, item));
      state.basketMissing = body.missing;
      state.basketError = "";
    } catch (error) {
      if (token !== state.basketToken) return;
      state.basketError = error.message || "选题读取失败，请重试";
      state.basketSignature = null;
    } finally {
      if (token === state.basketToken) {
        state.basketLoading = false;
        renderBasket();
        if (state.view === "selected") render();
      }
    }
  }

  // 1.12.7：篮是右边缘一条常驻把手 + 一个抽屉面板，「组卷预览」就放在篮里。
  // 之前它在顶栏、侧栏、篮面板三处搬来搬去，用户找不到；现在位置固定、只差一次点击。
  function setBasketPanel(open) {
    const next = Boolean(open);
    if (next === state.basketVisible) return;
    if (next) setInspectorOpen(false);
    state.basketVisible = next;
    document.body.classList.toggle("library-basket-open", next);
    const handle = $("basketHandle");
    handle?.setAttribute("aria-expanded", String(next));
    const label = next ? "收起试题篮" : `展开试题篮（${state.basket.length} 题）`;
    if (handle) { handle.title = label; handle.setAttribute("aria-label", label); }
    $("basketPanel").hidden = !next;
    if (next) { setRail(false); if (!basketHandleSeen()) markBasketHandleSeen(); }
  }

  function renderBasket() {
    const panel = $("basketPanel");
    const handle = $("basketHandle");
    panel.hidden = !state.basketVisible;
    $("basketPanelCount").textContent = String(state.basket.length);
    $("basketHandleCount").textContent = String(state.basket.length);
    $("selectedViewCount").textContent = String(state.basket.length);
    $("clearBasketPanel").disabled = !state.basket.length;
    document.body.classList.toggle("library-basket-has-items", state.basket.length > 0);
    document.body.classList.toggle("library-basket-seen", basketHandleSeen());
    const label = state.basketVisible ? "收起试题篮" : `展开试题篮（${state.basket.length} 题）`;
    handle.setAttribute("aria-expanded", String(state.basketVisible));
    handle.title = label; handle.setAttribute("aria-label", label);
    ui.basketCount.textContent = String(state.basket.length);
    ui.basketButton.hidden = !state.basket.length;
    ui.basketButton.disabled = state.basketLoading;
    // 顶部不再常驻「全部题目 / 试题篮」这一对切换按钮：篮子由右边缘把手打开。
// 「只看篮里的题」是少数才需要的能力，只在篮子非空时露出；返回条只在篮里视图出现。
const selectedView = state.view === "selected";
const returnButton = $("allQuestionsButton"), enterButton = $("basketViewButton");
returnButton.hidden = !selectedView;
enterButton.hidden = selectedView || !state.basket.length;
enterButton.setAttribute("aria-pressed", String(selectedView));
$("selectedViewCount").textContent = String(state.basket.length);
    const counts = {}, sources = new Set();
    const list = $("basketList");
    list.replaceChildren();
    // 整条留着，不要只留一个 reason：换版本要用的 replacement_id 也在里面。
    const missing = new Map(state.basketMissing.map((item) => [item.id, item]));
    state.basket.forEach((id, index) => {
      const item = state.catalog.get(id);
      if (item && !missing.has(id)) {
        counts[item.question_type] = (counts[item.question_type] || 0) + 1;
        sources.add(item.document_id || item.source_filename);
      }
      const row = node("li", "basket-row");
      const open = node("button", "basket-item-open");
      open.type = "button";
      open.disabled = !item || missing.has(id);
      const locator = item ? sourceLocator(item) : `选题 ${index + 1}`;
      const name = item ? `${item.source_filename} · ${locator}` : locator;
      // 1.25.14：第二行原来印「文件名 · 第 4 题」，可题号在上一行的粗体里已经写过
      // 一遍。文件名一长就把「第 4 题」挤下去 —— 屏幕上留下「· 第」在上一行、「4 题」
      // 单独掉一行，三行的高度也跟着参差（57px / 40px / 40px）。现在这一行只说「这道题
      // 出自哪份卷子」，题号不再重复；完整那句留给悬停和读屏用的名字。
      const line = node("span", "basket-item-source", item ? item.source_filename : locator);
      line.title = name;
      open.append(node("strong", "", item ? `${locator} · ${QB.TYPE_NAMES[item.question_type] || "其他"}` : locator), line);
      // 1.13.6：这里原来直接印 reason，那是后端的状态枚举。老师看到的是
      // 「第 1 题: superseded」—— 一句英文，看不出自己该怎么办。
      if (missing.has(id)) open.append(node("span", "basket-item-error", missingReason(missing.get(id))));
      open.addEventListener("click", () => openQuestion(item));
      const remove = node("button", "button button-quiet button-small basket-remove", "移出");
      remove.type = "button";
      remove.setAttribute("aria-label", `移出${name}`);
      remove.addEventListener("click", () => { state.basket = state.basket.filter((value) => value !== id); saveBasket(); render(); });
      if (missing.get(id)?.replacement_id) {
        // 题面改过以后篮里那道就废了，而老师多半正是刚改完题面回来接着组卷。
        // 只给「移出」的话，下一步该做什么全靠他自己猜。
        const swap = node("button", "button button-quiet button-small basket-remove", "换新版本");
        swap.type = "button";
        swap.setAttribute("aria-label", `${name} 换成当前版本`);
        swap.addEventListener("click", () => { swapBasketForReplacement(missing.get(id)); render(); });
        row.append(open, swap);
      } else {
        row.append(open);
      }
      row.append(remove);
      list.append(row);
    });
    // 1.25.13：篮子空的时候，这句话以前只叫人来把题放进来，却没说在哪儿放——面板里
    // 没有，题卡右下角那个按钮也没被提到过。走进空篮子的人除了关掉面板没有第二条路。
    // 现在把按钮的名字原样说出来，和题卡上写的是同一套话。
    $("basketSummary").textContent = state.basketLoading ? "正在核对选题的入库版本…"
      : !state.basket.length ? "篮子是空的。在左边任意一道题的右下角点「加入试题篮」，就会出现在这里；跨试卷、跨筛选都保留。"
      : `${Object.entries(counts).map(([type, count]) => `${QB.TYPE_NAMES[type] || "其他"} ${count} 题`).join(" · ") || "选题尚未载入"}${sources.size ? ` · 来自 ${sources.size} 份资料` : ""}`;
    const error = $("basketLoadError");
    error.replaceChildren();
    error.hidden = !state.basketError && !state.basketMissing.length;
    if (!error.hidden) {
      error.append(node("span", "", state.basketError || `${state.basketMissing.length} 道选题已撤回、更新或不存在，请处理后组卷。`));
      const retry = node("button", "button button-small", "重试选题");
      retry.type = "button";
      retry.addEventListener("click", () => refreshBasket({ force: true }));
      error.append(retry);
    }
  }

  // 1.12.10：批量条吸顶以后，两件事得跟着它走 ——
  // ① 它占多高，量出来写进 --library-bulk-h，跳题时给题目让出这么高；
  // ② 它吸住了没有，吸住了加个 .stuck（阴影在 CSS 里）。
  // 用 ResizeObserver 量高度：勾选变化会让按钮出现/消失、窄屏会排成两行、
  // 窗口变窄会重新折行 —— 这三种情况滚动监听都看不见，只有观察尺寸能跟上。
  // 1.25.33：筛选行不再吸顶，批量条仍是唯一吸住的那一条，所以量它自己就够了。
  const bulkBar = document.querySelector(".library-bulk");
  const measureBulkBar = () => {
    if (!bulkBar) return;
    const hidden = getComputedStyle(bulkBar).display === "none";
    // 写在 :root 上而不是条自己身上：题卡是条的后代兄弟，两边才都读得到。
    document.documentElement.style.setProperty("--library-bulk-h", hidden ? "0px" : `${bulkBar.offsetHeight}px`);
  };
  if (bulkBar && window.ResizeObserver) new window.ResizeObserver(measureBulkBar).observe(bulkBar);
  measureBulkBar();

  let bulkFrame = 0;
  const syncBulkBar = () => {
    if (bulkFrame) return;
    bulkFrame = requestAnimationFrame(() => {
      bulkFrame = 0;
      if (!bulkBar) return;
      const top = document.querySelector(".topbar")?.offsetHeight || 56;
      const stuck = bulkBar.getBoundingClientRect().top <= top + 1 && window.scrollY > 0;
      bulkBar.classList.toggle("stuck", stuck);
      // 1.25.31：滚过几屏以后才露「回到顶部」，免得刚打开就挡着题。
      const top_button = $("backToTop");
      if (top_button) top_button.hidden = window.scrollY < 900;
      // 当前那道题滚出屏幕时，「定位题目」才有意义（它在面板顶部，每道题都在）。
      syncLocateButton(state.inspectorId ? state.catalog.get(state.inspectorId) : null);
      measureBulkBar();
    });
  };
  window.addEventListener("scroll", syncBulkBar, { passive: true });
  window.addEventListener("resize", syncBulkBar, { passive: true });
  syncBulkBar();

  // 1.26.43：窄屏上目录面板是左侧浮层，从顶栏底下一直盖到底。筛选行和批量条
  // 正好贴在它底下那一行，浮层一盖，「标签」「来源」两个胶囊就点不动了 ——
  // 看着还在，按下去没反应。实测 1024 宽时 elementFromPoint 落在目录面板上；
  // 1100 和 1440 宽都正常，因为那时侧栏在栅格列里，不覆盖筛选行。
  //
  // 这里量出顶部控制区（筛选行 + 批量条）占多高，写进 --library-directory-top，
  // 浮层从它底下开始。控制区滚出视口了就只算顶栏 —— 那时浮层盖的是正文，
  // 本来就不该压住任何控件。
  let directoryTopFrame = 0;
  const syncDirectoryTop = () => {
    if (directoryTopFrame) return;
    directoryTopFrame = requestAnimationFrame(() => {
      directoryTopFrame = 0;
      const topbar = document.querySelector(".topbar");
      let bottom = topbar ? topbar.getBoundingClientRect().bottom : 56;
      for (const selector of [".library-filterbar", ".library-bulk"]) {
        const element = document.querySelector(selector);
        if (!element) continue;
        const rect = element.getBoundingClientRect();
        if (rect.height <= 0 || rect.bottom <= 0 || rect.top >= window.innerHeight) continue;
        if (rect.bottom > bottom) bottom = rect.bottom;
      }
      document.documentElement.style.setProperty("--library-directory-top", `${Math.round(bottom)}px`);
    });
  };
  window.addEventListener("scroll", syncDirectoryTop, { passive: true });
  window.addEventListener("resize", syncDirectoryTop, { passive: true });
  // 批量条里勾选后按钮会冒出来、窄屏会折行 —— 高度变了浮层的起点就得跟着变。
  // 只靠 scroll / resize 看不见这两种变化（实测差出 38px，浮层压着批量条下沿）。
  if (window.ResizeObserver) {
    const directoryTopObserver = new window.ResizeObserver(syncDirectoryTop);
    for (const selector of [".library-filterbar", ".library-bulk"]) {
      const element = document.querySelector(selector);
      if (element) directoryTopObserver.observe(element);
    }
  }
  syncDirectoryTop();

  function questionSignature(item) {
    return JSON.stringify([item, state.features, state.ai.mode, state.basket.includes(item.id)]);
  }

  function openQuestion(item) {
    const dialog = $("questionDialog");
    const refreshing = dialog.open && state.questionReturnId === item.id;
    const scroll = refreshing ? dialog.scrollTop : 0;
    // 1.26.34：老师打开了哪道题，报给助手，助手绕开这道题。
    reportTeacherActivity(item.draft_id || null, "viewing");
    $("questionTitle").textContent = `${item.source_filename} · ${sourceLocator(item)}`;
    $("questionVersion").textContent = `${QB.TYPE_NAMES[item.question_type] || item.question_type} · 第 ${item.version} 版 · ${formatDate(item.published_at)} 入库${item.review?.source === "ai" ? " · AI 审核，待人工核对" : ""}`;
    const paper = $("questionContent");
    QB.renderQuestion(paper, item.content, { showNumber: false, showAnswer: "none" });
    const reveal = answerReveal(item);
    if (reveal) paper.append(reveal);
    else paper.append(node("p", "helper", "原卷未提供答案与解析。"));
    const extras = extrasNode(item);
    if (extras) paper.append(extras);
    const actions = $("questionActions");
    actions.replaceChildren();
    const source = iconButton("button", "button button-small", "查看出处", "source");
    source.addEventListener("click", () => openSource(item));
    const add = iconButton("button", "button button-primary button-small", state.basket.includes(item.id) ? "移出试题篮" : "加入试题篮", state.basket.includes(item.id) ? "check" : "plus");
    add.addEventListener("click", () => {
      if (!state.basket.includes(item.id) && state.basket.length >= 500) { toast("试题篮最多放 500 题，请先保存一份组卷", "error"); return; }
      state.basket = state.basket.includes(item.id) ? state.basket.filter((id) => id !== item.id) : workspace.uniqueIds([...state.basket, item.id]);
      saveBasket();
      render();
      openQuestion(item);
    });
    const editAnswer = iconButton("button", "button button-small", "编辑答案解析", "plus");
    editAnswer.addEventListener("click", () => openAnswerEditor([item], { scope: "library" }));
    const editQuestion = node("button", "button button-small", "修改题目");
    editQuestion.type = "button"; editQuestion.addEventListener("click", () => openQuestionEditor(item));
    actions.append(source, editQuestion, editAnswer, ...jobButtons(item), node("span", "actions-spacer"), add);
    if (!dialog.open) {
      state.questionReturnFocus = document.activeElement;
      dialog.showModal();
      // 1.26.34：窗口关了，就告诉助手老师不在这儿了。
      dialog.addEventListener("close", () => { reportTeacherActivity(null, "viewing"); }, { once: true });
    }
    state.questionReturnId = item.id;
    state.questionSignature = questionSignature(item);
    if (refreshing) dialog.scrollTop = scroll;
    paper.scrollTop = 0;
    QB.fitOptions(paper);
    scheduleReadingOverflowHints(paper);
  }

  async function withdrawItem(item) {
    const ok = await confirmDialog({
      title: "从正式题库撤回这道题？",
      text: `“${item.source_filename} ${sourceLocator(item)}”会从正式题库撤下。题卡会保留，可以重新入库。`,
      ok: "撤回", danger: true
    });
    if (!ok) return;
    try {
      const response = await fetch(`/api/library/${encodeURIComponent(item.id)}/withdraw`, {
        method: "POST", headers: { "Content-Type": "application/json", "X-QB-Request": "1" }, body: "{}"
      });
      const body = await response.json().catch(() => { throw new Error("撤回失败"); });
      if (!response.ok) throw new Error(body.error || "撤回失败");
      state.basket = state.basket.filter((id) => id !== item.id);
      state.selected.delete(item.id);
      state.catalog.delete(item.id);
      saveBasket();
      toast(`已撤回“${item.source_filename} ${sourceLocator(item)}”`, "success");
      load();
    } catch (error) {
      setStatus(error.message || "撤回失败。", "warn");
      toast(error.message || "撤回失败", "error");
    }
  }

  // 1.12.6：一份卷一次要撤 25 道，逐题点「撤回」要点 25 下。
  // 确认框按来源任务分组列出卷名、题数和录入时间 —— 录过两次的卷同名，
  // 不分组就分不清这次撤的是哪一份，撤错了没法补救。
  async function withdrawSelected() {
    const picked = [...state.selected].map((id) => state.catalog.get(id)).filter(Boolean);
    if (!picked.length) return;
    const groups = new Map();
    picked.forEach((item) => {
      const key = item.document_id || item.source_filename;
      if (!groups.has(key)) groups.set(key, { name: item.source_filename, items: [], at: sourceFirstSeen(item.document_id, item.published_at) });
      groups.get(key).items.push(item);
    });
    const lines = [...groups.values()].map((group) => `《${group.name}》：${group.items.length} 道题，录于 ${shortDate(group.at)}`);
    const ok = await confirmDialog({
      title: groups.size > 1 ? `从正式题库撤回这 ${picked.length} 道题？` : "从正式题库撤回这些题？",
      text: `将撤下 ${picked.length} 道题，来自 ${groups.size} 份资料：\n${lines.join("\n")}\n\n`
        + "题卡和原卷都保留，撤回之后重新打勾就能再入库。",
      ok: "撤回所选", danger: true
    });
    if (!ok) return;
    const button = $("withdrawSelected");
    button.disabled = true;
    try {
      const response = await fetch("/api/library/withdraw-batch", {
        method: "POST", headers: { "Content-Type": "application/json", "X-QB-Request": "1" },
        body: JSON.stringify({ ids: picked.map((item) => item.id) })
      });
      const body = await response.json().catch(() => { throw new Error("撤回失败"); });
      if (!response.ok) throw new Error(body.error || "撤回失败");
      const done = body.withdrawn_count ?? (body.withdrawn || []).length;
      const skipped = body.skipped || [];
      const withdrawn = new Set(body.withdrawn || []);
      state.basket = state.basket.filter((id) => !withdrawn.has(id));
      picked.forEach((item) => { if (withdrawn.has(item.id)) { state.selected.delete(item.id); state.catalog.delete(item.id); } });
      saveBasket();
      await load();
      const skippedText = skipped.length
        ? `；${skipped.length} 道没撤成（${[...new Set(skipped.map((row) => row.reason))].join("、")}）` : "";
      toast(`已撤回 ${done} 道题${skippedText}`, skipped.length ? "error" : "success");
    } catch (error) {
      setStatus(error.message || "撤回失败。", "warn");
      toast(error.message || "撤回失败", "error");
    } finally {
      button.disabled = !state.selected.size;
    }
  }

  // ---------------------------------------------------------------- 出处

  function box(bbox, kind) {
    const element = node("span", `source-box ${kind}`);
    element.style.left = `${bbox[0] / 10}%`;
    element.style.top = `${bbox[1] / 10}%`;
    element.style.width = `${(bbox[2] - bbox[0]) / 10}%`;
    element.style.height = `${(bbox[3] - bbox[1]) / 10}%`;
    return element;
  }

  const sourceState = { item: null, mode: "question", zoom: 1, token: 0 };
  const SOURCE_MIN_ZOOM = 0.25, SOURCE_MAX_ZOOM = 4;
  let sourcePan = null;

  function sourceReady() {
    return Array.from(ui.sourcePages.querySelectorAll(".source-surface img"))
      .some((image) => image.complete && image.naturalWidth > 0);
  }

  function syncSourceZoom() {
    const ready = sourceReady();
    ui.sourceZoom.textContent = `${Math.round(sourceState.zoom * 100)}%`;
    ui.sourceZoomOut.disabled = !ready || sourceState.zoom <= SOURCE_MIN_ZOOM;
    ui.sourceZoomIn.disabled = !ready || sourceState.zoom >= SOURCE_MAX_ZOOM;
    ui.sourceFit.disabled = !ready;
    ui.sourcePages.classList.toggle("can-pan", ready);
  }

  function stopSourcePan() {
    if (!sourcePan) return;
    const pointerId = sourcePan.pointerId;
    sourcePan = null;
    ui.sourcePages.classList.remove("panning");
    if (ui.sourcePages.hasPointerCapture(pointerId)) ui.sourcePages.releasePointerCapture(pointerId);
  }

  function zoomSource(value, clientX, clientY) {
    const contents = ui.sourcePages.querySelector(".source-content");
    if (!contents || !sourceReady()) return;
    const next = Math.min(SOURCE_MAX_ZOOM, Math.max(SOURCE_MIN_ZOOM, Math.round(value * 100) / 100));
    if (next === sourceState.zoom) return;
    stopSourcePan();
    const viewport = ui.sourcePages.getBoundingClientRect();
    const x = clientX ?? viewport.left + ui.sourcePages.clientWidth / 2;
    const y = clientY ?? viewport.top + ui.sourcePages.clientHeight / 2;
    // Keep the point on the page under the mouse stable, including multi-page sources.
    const surfaces = Array.from(contents.querySelectorAll(".source-surface"))
      .filter((surface) => surface.querySelector("img")?.naturalWidth > 0);
    const surface = surfaces.find((surface) => {
      const rect = surface.getBoundingClientRect();
      return y >= rect.top && y <= rect.bottom;
    }) || surfaces.reduce((nearest, surface) => {
      const rect = surface.getBoundingClientRect();
      const distance = Math.max(rect.top - y, y - rect.bottom, 0);
      return !nearest || distance < nearest.distance ? { surface, distance } : nearest;
    }, null)?.surface;
    const before = surface?.getBoundingClientRect();
    const relX = before?.width ? (x - before.left) / before.width : 0;
    const relY = before?.height ? (y - before.top) / before.height : 0;
    sourceState.zoom = next;
    contents.style.width = `${next * 100}%`;
    syncSourceZoom();
    if (before) {
      const after = surface.getBoundingClientRect();
      ui.sourcePages.scrollLeft += after.left + relX * after.width - x;
      ui.sourcePages.scrollTop += after.top + relY * after.height - y;
    }
  }

  function fitSourceWindow() {
    const surface = Array.from(ui.sourcePages.querySelectorAll(".source-surface"))
      .find((surface) => surface.querySelector("img")?.naturalWidth > 0);
    if (!surface) return;
    const style = getComputedStyle(ui.sourcePages);
    const width = ui.sourcePages.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    const height = ui.sourcePages.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom) - 26;
    const rect = surface.getBoundingClientRect();
    const fitted = Math.min(1, width / (rect.width / sourceState.zoom), height / (rect.height / sourceState.zoom));
    zoomSource(Math.floor(fitted * 100) / 100);
    ui.sourcePages.scrollTo({ left: 0, top: 0 });
  }

  function sourceRegions(item) {
    const content = item.content || {};
    return [
      ...(content.sources || []).filter((source) => source.type !== "image").map((source) => ({ ...source, kind: "text" })),
      ...(content.figures || []).flatMap((figure) => [figure, ...(figure.parts || [])].map((part) => ({ ...part, kind: "figure" })))
    ].filter((region) => Number.isInteger(region.page_idx) && region.page_idx >= 0 && Array.isArray(region.bbox)
      && region.bbox.length === 4 && region.bbox.every(Number.isFinite)
      && region.bbox[0] >= 0 && region.bbox[1] >= 0 && region.bbox[2] <= 1000 && region.bbox[3] <= 1000
      && region.bbox[2] > region.bbox[0] && region.bbox[3] > region.bbox[1]);
  }

  function reviewLabel(item) {
    return item.review?.source === "ai" ? `${item.review.agent || "AI"} 审核 · 待人工核对` : "人工核对";
  }

  async function fetchPublication(id, compare = "") {
    const query = compare ? `?compare=${encodeURIComponent(compare)}` : "";
    const response = await fetch(`/api/library/${encodeURIComponent(id)}${query}`, { cache: "no-store" });
    if (!response.ok) {
      let message = `读取失败（${response.status}）`;
      try { message = (await response.json()).error || message; } catch { /* 不是 JSON 就用状态码 */ }
      throw new Error(message);
    }
    return response.json();
  }

  function renderRelated(container, body) {
    container.replaceChildren();
    container.open = false;
    const groups = [
      ["题面相同的其他资料", body.related_sources || []],
      ["题面相近的其他资料（需核对）", body.possible_sources || []]
    ].filter(([, items]) => items.length);
    container.hidden = groups.length === 0;
    if (!groups.length) return;
    container.append(node("summary", "", `其他资料中的相关题目（${groups.reduce((sum, [, items]) => sum + items.length, 0)}）`),
      node("p", "helper", "每份资料保留各自的出处和入库历史。题面相近的记录，请对照原卷确认。"));
    groups.forEach(([label, items]) => {
      const group = node("div", "related-source-group");
      group.append(node("h4", "", label));
      items.forEach((item) => {
        const row = node("div", "related-source-row");
        const name = node("div", "related-source-name");
        name.append(node("strong", "", `${item.source_filename} · ${sourceLocator(item)}`));
        if (item.origin) name.append(node("span", "helper", `题源：${item.origin}`));
        name.append(node("span", "helper", `${item.version_count || 1} 个入库版本 · ${reviewLabel(item)}`));
        const source = node("button", "button button-small", "查看原卷");
        source.type = "button";
        source.addEventListener("click", () => openSource(item));
        row.append(name, source);
        group.append(row);
      });
      container.append(group);
    });
    if (body.related_sources_truncated || body.possible_sources_truncated) {
      container.append(node("p", "helper", "这里只展示部分相关资料，可在题库搜索题干查找更多。"));
    }
  }

  function renderSource() {
    const item = sourceState.item;
    if (!item) return;
    stopSourcePan();
    ui.sourceTitle.textContent = `${item.source_filename} · ${sourceLocator(item)}`;
    ui.sourceReviewLink.href = item.document_id ? `/?document=${encodeURIComponent(item.document_id)}${item.draft_id ? `&draft=${encodeURIComponent(item.draft_id)}` : ""}` : "/";
    ui.sourceReviewLink.hidden = !item.document_id;
    ui.sourcePages.replaceChildren();
    const regions = sourceRegions(item);
    const available = Boolean(item.document_id && regions.length);
    ui.sourceQuestion.disabled = ui.sourceWholePage.disabled = ui.sourceFit.disabled = !available;
    ui.sourceQuestion.setAttribute("aria-pressed", String(sourceState.mode === "question"));
    ui.sourceWholePage.setAttribute("aria-pressed", String(sourceState.mode === "page"));
    syncSourceZoom();
    if (!item.document_id || !regions.length) {
      ui.sourcePages.append(node("p", "helper", "这道题没有保存可定位的原卷坐标，或原试卷已从本机删除。"));
      return;
    }
    const contents = node("div", "source-content");
    contents.style.width = `${sourceState.zoom * 100}%`;
    ui.sourcePages.append(contents);
    const pages = [...new Set(regions.map((region) => region.page_idx))].sort((a, b) => a - b);
    pages.forEach((page) => {
      const onPage = regions.filter((region) => region.page_idx === page);
      const cropped = sourceState.mode === "question";
      const bounds = cropped ? [
        Math.max(0, Math.min(...onPage.map((r) => r.bbox[0])) - 8),
        Math.max(0, Math.min(...onPage.map((r) => r.bbox[1])) - 8),
        Math.min(1000, Math.max(...onPage.map((r) => r.bbox[2])) + 8),
        Math.min(1000, Math.max(...onPage.map((r) => r.bbox[3])) + 8)
      ] : [0, 0, 1000, 1000];
      const [x0, y0, x1, y1] = bounds;
      const rw = x1 - x0, rh = y1 - y0;
      const frame = node("figure", "source-page");
      const surface = node("div", `source-surface${cropped ? " source-cropped" : ""}`);
      const image = node("img");
      image.alt = `原卷第 ${page + 1} 页${cropped ? "本题范围" : ""}`;
      image.draggable = false;
      if (cropped) {
        image.style.width = `${100000 / rw}%`;
        image.style.left = `${-100 * x0 / rw}%`;
        image.style.top = `${-100 * y0 / rh}%`;
      }
      image.src = `/api/documents/${encodeURIComponent(item.document_id)}/pages/${page}/preview`;
      image.addEventListener("error", () => {
        surface.classList.remove("source-cropped");
        surface.style.aspectRatio = "auto";
        surface.replaceChildren(node("p", "helper source-unavailable", "这页原卷暂时打不开，请检查本机原卷文件是否还在。"));
        syncSourceZoom();
      }, { once: true });
      surface.append(image);
      onPage.forEach((region) => {
        const adjusted = [
          (region.bbox[0] - x0) * 1000 / rw, (region.bbox[1] - y0) * 1000 / rh,
          (region.bbox[2] - x0) * 1000 / rw, (region.bbox[3] - y0) * 1000 / rh
        ];
        surface.append(box(adjusted, region.kind));
      });
      frame.append(surface, node("figcaption", "", `第 ${page + 1} 页${cropped ? " · 本题范围" : " · 原卷位置"}`));
      contents.append(frame);
      image.addEventListener("load", () => {
        if (!surface.isConnected) return;
        if (cropped) surface.style.aspectRatio = `${rw * image.naturalWidth} / ${rh * image.naturalHeight}`;
        syncSourceZoom();
        const first = surface.querySelector(".source-box");
        if (!cropped && first && pages[0] === page) first.scrollIntoView({ block: "nearest" });
      }, { once: true });
    });
    ui.sourcePages.scrollTo({ top: 0, left: 0 });
    syncSourceZoom();
  }

  function openSource(item) {
    const token = ++sourceState.token;
    sourceState.item = item;
    sourceState.mode = "question";
    sourceState.zoom = 1;
    ui.sourceRelated.replaceChildren();
    ui.sourceRelated.hidden = true;
    renderSource();
    if (!ui.sourceDialog.open) ui.sourceDialog.showModal();
    fetchPublication(item.id).then((body) => {
      if (token === sourceState.token && ui.sourceDialog.open) renderRelated(ui.sourceRelated, body);
    }).catch(() => { /* 保存的原卷仍可查看，关联资料读取失败不遮住它。 */ });
  }

  // ---------------------------------------------------------------- 组卷

  let printAnswersPreference = ui.printAnswers.checked;
  const printState = { token: 0, items: [], missing: [], dropped: [], loading: false, exporting: false, availableAnswers: 0, tooWide: 0, returnFocus: null,
    optionOverrides: {}, answerSpaceOverrides: {}, figureOverrides: {}, questionBreaks: [], activeToolId: null, layoutToken: 0, layoutPending: false, layoutError: "",
    // 排版是异步的：A4 分页跑完会把整卷重排一遍，刚才拿到焦点的按钮随之被换掉。
    // 这里记下「排完之后焦点该放回哪」，等重排结束再兑现（见 applyPrintFocus）。
    printFocus: null,
    // autoOrigin：这些题的「origin」是打开预览时因为没答案自动补的默认，不是这份卷子的选择。
    solutions: {}, autoOrigin: new Set(), solutionRecords: new Map(), missingAcknowledged: "" };
  const printNames = new Map();
  let answerEditor = null;
  let questionEditor = null;
  function openQuestionEditor(item) {
    // 1.26.34：老师正在改这道题，报给助手，助手别来动它。
    reportTeacherActivity(item.draft_id || null, "editing");
    if (!questionEditor) questionEditor = window.LibraryQuestionEditor.create({ node, QB, notify: toast, confirm: confirmDialog,
      onSaved: (before, after) => {
        state.catalog.set(after.id, after);
        if ($("questionDialog").open && state.questionReturnId === before.id) openQuestion(after);
        void load({ quiet: true });
        // 1.13.6：题面一改，篮里那道旧版本就作废了。这里原来什么都不管，篮里那一行
        // 照旧看着好好的 —— 老师点进去打开的是**改之前**那一份，会把刚改掉的错别字
        // 原样印到卷子上。重新核一遍，让它如实说「已经有新版本了」，再由老师决定换不换。
        void refreshBasket({ force: true });
      } });
    return questionEditor.open(item);
  }
  let answerRefreshPending = false;
  let answerPrintContext = null;
  let answerRefreshScheduled = false, answerRefreshWaiting = false;
  const answerChangedIds = new Set();
  const sameAnswerContext = context => context && context.token === printState.token
    && context.draftId === (state.draft?.id || null);
  function refreshSavedAnswerRows(ids) {
    syncPrintAnswers(printState.items);
    if (currentPrintOptions().document === "questions") { syncExportButtons(); return; }
    const flow = printState.layoutSource;
    const rows = flow ? Array.from(flow.querySelectorAll(".print-answer-row")) : [];
    const replacements = [...ids].map(id => ({ item: printState.items.find(item => item.id === id), row: rows.find(row => row.dataset.questionId === id) }));
    if (!flow || replacements.some(value => !value.item || !value.row)) { renderPrint(printState.items); return; }
    // The source already holds the original typeset question bodies. Replace
    // only edited answers and paginate once, preserving all unedited math/images.
    replacements.forEach(({ item, row }) => {
      const inline = row.classList.contains("print-answer-inline");
      if (inline && !printAnswerContent(item)) row.remove();
      else row.replaceWith(printAnswerRow(groupedQuestionNumber(item), item, inline));
    });
    printState.layoutPromise = refreshPrintPages(flow);
  }
  function deferAnswerRefresh(context, sync, id) {
    answerRefreshPending ||= sync;
    if (sameAnswerContext(context)) {
      if (!sameAnswerContext(answerPrintContext)) answerChangedIds.clear();
      answerPrintContext = context; if (id) answerChangedIds.add(id);
    }
    const schedule = () => {
      if (answerRefreshScheduled) return;
      answerRefreshScheduled = true;
      requestAnimationFrame(() => requestAnimationFrame(() => {
        const flush = () => {
          answerRefreshScheduled = false;
          if (answerEditor?.isOpen()) { waitForClose(); return; }
          const refreshLibrary = answerRefreshPending, refreshContext = answerPrintContext, ids = [...answerChangedIds];
          answerRefreshPending = false; answerPrintContext = null; answerChangedIds.clear();
          if (refreshLibrary) render();
          if (sameAnswerContext(refreshContext) && ui.sheet.open) refreshSavedAnswerRows(ids);
        };
        // Closing paints first. Expensive A4 work begins in a later idle/task,
        // and a reopened editor postpones it again without duplicating listeners.
        if (window.requestIdleCallback) window.requestIdleCallback(flush, { timeout: 600 });
        else window.setTimeout(flush, 0);
      }));
    };
    const waitForClose = () => {
      if (answerRefreshWaiting) return;
      answerRefreshWaiting = true;
      $("answerEditorDialog")?.addEventListener("close", () => { answerRefreshWaiting = false; schedule(); }, { once: true });
    };
    if (answerEditor?.isOpen()) waitForClose(); else schedule();
  }
  function openAnswerEditor(items = printState.items, options = {}) {
    if (printState.exporting || state.draftSaving) { toast("请等待当前导出或保存完成"); return; }
    if (!items.length) { toast("先选题，再补充答案解析"); return; }
    if (!answerEditor) answerEditor = window.LibraryAnswerEditor.create({ node, QB, notify: toast, confirm: confirmDialog,
      onSaved: (item, solution, { sync, scope, scopeContext }) => {
        if (scope === "paper" && sameAnswerContext(scopeContext)) {
          printState.solutions[item.id] = solution.id; printState.solutionRecords.set(solution.id, solution);
          const chosen = printState.items.find(value => value.id === item.id); if (chosen) { chosen.solution = solution; chosen.solution_revision = solution.id; }
          markDraftDirty();
          savePaperContext();
          if (ui.sheet.open && currentPrintOptions().document !== "questions") {
            // Until the deferred answer rows are laid out, old visible pages
            // must not be printed/exported as if they contain the saved edit.
            printState.layoutPending = true; syncExportButtons();
          }
        }
        if (sync) {
          const stored = state.catalog.get(item.id); if (stored) stored.solution = solution;
          for (const value of state.items) if (value.id === item.id) value.solution = solution;
        }
        deferAnswerRefresh(scope === "paper" ? scopeContext : null, sync, item.id);
        // 一次只编一道：保存后停在本题，不再自动跳下一道缺解析。
      } });
    return answerEditor.open(items, { ...options,
      closeAfterSave: options.closeAfterSave ?? (options.scope === "library" && items.length === 1),
      scopeContext: { token: printState.token, draftId: state.draft?.id || null } });
  }

  function printAnswerRow(number, item, inline = false) {
    const row = node("div", `print-answer-row${inline ? " print-answer-inline" : ""}`);
    row.dataset.questionId = item.id;
    row.append(node("strong", "", inline ? "" : `${number}.`));
    const body = node("div"), selected = printAnswerContent(item);
    solutions.render(body, selected?.content, { node, QB, empty: "（原卷未提供答案解析）", allowFloats: false, paperPanel: true, fontSize: Number(printState.options?.font_size) || 12 });
    if (selected?.ai) body.prepend(node("span", "print-ai-note", "（AI 参考，未核对）"));
    row.append(body); return row;
  }

  async function checkMissingAnswers(format) {
    if ($("printDocument").value === "questions" && format !== "split") return true;
    const items = printState.items.filter(item => !printAnswerContent(item));
    if (!items.length) return true;
    const signature = JSON.stringify(items.map(item => item.id));
    if (printState.missingAcknowledged === signature) return true;
    const dialog = $("answerMissingDialog");
    $("answerMissingText").textContent = `第 ${items.map(item => groupedQuestionNumber(item)).join("、")} 题缺少答案解析。可以一次补齐，也可以本次跳过；原卷与题库内容保留。`;
    dialog.returnValue = ""; dialog.showModal();
    const decision = await new Promise(resolve => dialog.addEventListener("close", () => resolve(dialog.returnValue), { once: true }));
    if (decision === "skip") { printState.missingAcknowledged = signature; return true; }
    if (["manual", "ai"].includes(decision)) {
      await openAnswerEditor(printState.items.map(item => ({ ...item, exam_number: groupedQuestionNumber(item) })), { scope: "paper", focus: items[0].id,
        selected: decision === "ai" ? items.map(item => item.id) : [] });
    }
    return false;
  }

  function groupedQuestionNumber(item) {
    const order = ["single_choice", "multiple_choice", "fill_blank", "true_false", "free_response"];
    const ranked = printState.items.map((value, index) => ({ value, index })).sort((a, b) => {
      const rank = value => order.indexOf(value.question_type) < 0 ? order.length : order.indexOf(value.question_type);
      return rank(a.value) - rank(b.value) || a.index - b.index;
    });
    return ranked.findIndex(value => value.value.id === item.id) + 1;
  }

  function normalizePrintOptions(options = {}) {
    // 1.12.9：默认只出题目。要答案的人自己切「题目＋答案」，多出来的是
    // 一次点击，少出来的是一份混在题目卷里、老师得自己划掉的答案。
    // 什么都不给 → 题目；老草稿只有 answers、没有 document 的，照它当时的意思走
    // （服务端 library_drafts._print_options() 也是这么推的，两边必须一样，
    // 不然一个存了 answers 的老草稿会在某一侧被悄悄改成题目卷）。
    const document = ["questions", "answers", "combined"].includes(options.document)
      ? options.document
      : "answers" in options ? (options.answers ? "combined" : "questions") : "questions";
    const figureAlign = ["left", "center", "right"].includes(options.figure_align) ? options.figure_align : "right";
    return {
      answers: document !== "questions", origin: options.origin === true, ai_answers: options.ai_answers === true,
      answer_layout: options.answer_layout === "appendix" ? "appendix" : "inline",
      document, font_size: [12, 14, 16].includes(Number(options.font_size)) ? Number(options.font_size) : 12,
      answer_space: normalizePrintSpace(options.answer_space) ?? "auto",
      answer_space_overrides: Object.fromEntries(Object.entries(options.answer_space_overrides || {})
        .map(([id, value]) => [id, normalizePrintSpace(value)])
        .filter(([, value]) => value !== null)),
      student_info: options.student_info !== false,
      pagination: options.pagination === "keep" ? "keep" : "compact",
      option_layout: ["auto", "four", "two", "vertical", "tab"].includes(options.option_layout) ? options.option_layout : "auto",
      option_overrides: Object.fromEntries(Object.entries(options.option_overrides || {}).filter(([, value]) => ["auto", "four", "two", "vertical", "tab"].includes(value))),
      question_breaks: Array.isArray(options.question_breaks) ? [...new Set(options.question_breaks.filter(id => typeof id === "string"))] : [],
      figure_align: figureAlign,
      figure_overrides: normalizeFigureOverrides(options.figure_overrides),
      ...((options.group_mode === "basket_order" || options.group_mode === "handout_tree") ? { group_mode: options.group_mode } : {})
    };
  }

  // 留白（answer_space）有两种形态：「auto」按题型自动，其余是毫米数。
  // 旧草稿存的是 none/small/medium/large，这里继续认，落到毫米数上。
  const LEGACY_PRINT_SPACES = { none: 0, small: 12, medium: 30, large: 60 };
  function normalizePrintSpace(value) {
    if (value === "auto") return "auto";
    if (typeof value === "number" && Number.isFinite(value)) return Math.max(0, Math.min(200, value));
    if (typeof value === "string" && value in LEGACY_PRINT_SPACES) return LEGACY_PRINT_SPACES[value];
    if (typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value))) {
      return Math.max(0, Math.min(200, Number(value)));
    }
    return null;
  }

  // 老师在预览里对配图做的调整，跟着这份草稿存。服务端 library_drafts 也查一遍，
  // 这里的检查不是多余：这份设置最终要同时喂给预览排版、PDF 和 Word，三边都得先
  // 收成同一种形状，谁也不该在下游处理「图宽是 -20」这种事。
  const FIGURE_WIDTH_MIN = 5, FIGURE_WIDTH_MAX = 178;
  const FIGURE_POSITIONS = ["left", "center", "right"];
  const FIGURE_LAYOUT_MODES = ["auto", "block", "left", "right"];
  function normalizeFigureOverrides(value) {
    const result = {};
    Object.entries(value || {}).forEach(([id, setting]) => {
      if (!setting || typeof setting !== "object") return;
      const entry = {};
      const widths = {};
      Object.entries(setting.width || {}).forEach(([key, size]) => {
        const index = Number(key), millimetres = Number(size);
        if (Number.isInteger(index) && index >= 0 && millimetres >= FIGURE_WIDTH_MIN && millimetres <= FIGURE_WIDTH_MAX) {
          widths[String(index)] = Math.round(millimetres * 10) / 10;
        }
      });
      if (Object.keys(widths).length) entry.width = widths;
      // 单题显式位置都留下（含居中）；缺省跟随全卷 figure_align（默认靠右）。
      if (FIGURE_POSITIONS.includes(setting.align)) entry.align = setting.align;
      const breaks = [...new Set((Array.isArray(setting.breaks) ? setting.breaks : [])
        .map(Number).filter(index => Number.isInteger(index) && index > 0))].sort((a, b) => a - b);
      if (breaks.length) entry.breaks = breaks;
      if (typeof setting.anchor === "string") entry.anchor = setting.anchor.trim().slice(0, 120);
      if (typeof setting.same_row === "boolean") entry.same_row = setting.same_row;
      if (FIGURE_LAYOUT_MODES.includes(setting.layout)) entry.layout = setting.layout;
      if (Object.keys(entry).length) result[id] = entry;
    });
    return result;
  }

  // 预览已经把每道题最后排成几栏量出来了（exam-layout 量的是 A4 正文宽，
  // 跟 Word 的 178 毫米正文宽一样宽）。把这份结果交给后端，Word 就照屏幕的样子排。
  // 两边各算各的迟早对不上：屏幕上四栏、文件里竖排，而老师核对的是屏幕、
  // 拿到手的是文件。跨页续片（.exam-fragment）只带着半道题，它的栏数不算数。
  function measuredOptionColumns() {
    const columns = {};
    for (const block of ui.paper.querySelectorAll(".print-question")) {
      const id = block.dataset.questionId;
      if (!id || columns[id] !== undefined) continue;
      if (block.classList.contains("exam-fragment")) continue;
      const value = Number(block.querySelector(".qb-options")?.dataset.examColumns);
      if (Number.isInteger(value) && value >= 1 && value <= 5) columns[id] = value;
    }
    return columns;
  }

  // 预览里哪几道题是整道排在同一页的（没被跨页切成 .exam-fragment 续片）。
  // 交给 Word：这些题的题干 / 配图 / 选项要链成同页，排不下就整道挪到下一页，
  // 不能像原来那样把题干留在页底、选项图甩到下一页。口径与 exam-export.js 一致。
  function measuredWholeQuestions() {
    const blocks = Array.from(ui.paper.querySelectorAll(".print-question"));
    const split = new Set(blocks
      .filter(block => block.classList.contains("exam-fragment"))
      .map(block => block.dataset.questionId)
      .filter(Boolean));
    const whole = [];
    const seen = new Set();
    for (const block of blocks) {
      const id = block.dataset.questionId;
      if (!id || split.has(id) || seen.has(id)) continue;
      seen.add(id);
      whole.push(id);
    }
    return whole;
  }

  // 预览里每张图在纸面上实际有多宽（毫米）。老师核对的是屏幕，Word 必须照这个宽度排：
  // 选项里的图会被选项栏宽收口（栏里放不下的图缩到栏宽为止），Word 那边不知道这件事，
  // 照 150dpi 自然尺寸排 —— 屏幕上核对过的那张图，拿到手却大了一圈。
  // 预览页是 CSS transform 缩放过的，量到的矩形是缩放后的尺寸，要除掉缩放系数才是纸面宽度。
  function measuredFigureWidths() {
    const raw = Number(ui.paper.style.getPropertyValue("--exam-scale"));
    const scale = Number.isFinite(raw) && raw > 0 ? raw : 1;
    const widths = {};
    for (const block of ui.paper.querySelectorAll(".print-question")) {
      const id = block.dataset.questionId;
      if (!id || widths[id]) continue;
      // 跨页续片只是半道题，量它等于量半张图，不算数。
      if (block.classList.contains("exam-fragment")) continue;
      const entry = {};
      const measure = (slot, images) => {
        const values = Array.from(images).map(image => {
          const width = image.getBoundingClientRect().width / scale;
          return width > 0 ? Math.round((width * 25.4 / 96) * 100) / 100 : 0;
        }).filter(value => value > 0);
        if (values.length) entry[slot] = values;
      };
      // 题干配图在 .qb-figures 这一行里；选项配图挂在各自的选项上。
      measure("stem", block.querySelectorAll(".qb-figures .qb-figure img"));
      for (const option of block.querySelectorAll(".qb-option")) {
        const letter = (option.querySelector(".qb-option-label")?.textContent || "").replace(/[.．、\s]/g, "");
        if (!letter) continue;
        measure(letter, option.querySelectorAll(".qb-figure img"));
      }
      if (Object.keys(entry).length) widths[id] = entry;
    }
    return widths;
  }

  // 预览里每张表在纸面上离版心左缘多远（毫米）。表格在预览里的横向位置不是定值：
  // 题干里的表在「题号右边那一列」里居中，而那一列有多宽取决于题干正文有多长
  // （正文比表窄 → 表贴左；正文比表宽 → 表在正文里居中）。Word 排版是静态的，
  // 自己判断不了，只能照这里量好的位置摆。
  function measuredTableOffsets() {
    const offsets = {};
    // 正文栏（.print-flow / .exam-page-body）是 178 毫米宽的一条。
    const columnWidthMm = 178;
    const measure = (table) => {
      const column = table.closest(".exam-page-body, .print-flow");
      if (!column) return null;
      const columnRect = column.getBoundingClientRect();
      const rect = table.getBoundingClientRect();
      if (!columnRect.width) return null;
      // 用比例算：整张卷子是缩放过的，除掉缩放系数才是纸面上的位置。
      const value = (rect.left - columnRect.left) / columnRect.width * columnWidthMm;
      return value >= 0 ? Math.round(value * 100) / 100 : null;
    };
    const collect = (id, key, tables) => {
      const values = [...tables].map(measure).filter(value => value !== null);
      if (!values.length) return;
      const entry = offsets[id] || (offsets[id] = {});
      entry[key] = values;
    };
    for (const block of ui.paper.querySelectorAll(".print-question")) {
      const id = block.dataset.questionId;
      if (!id) continue;
      // 跨页续片只是半道题，量它等于量半张表，不算数。
      if (block.classList.contains("exam-fragment")) continue;
      collect(id, "stem", block.querySelectorAll(".qb-stem .qb-table"));
    }
    for (const row of ui.paper.querySelectorAll(".print-answer-row")) {
      const id = row.dataset.questionId;
      if (!id) continue;
      collect(id, "answer", row.querySelectorAll(".solution-result .qb-table"));
      collect(id, "analysis", row.querySelectorAll(".qb-analysis .qb-table"));
    }
    return offsets;
  }

  // 预览里每道题的答题留白在纸上被切成了几段、每段是不是落在续页上。
  // 预览的留白是**可切**的（exam-layout.js 的 writingSpace）：页底放不下的那几毫米
  // 挪到下一页，续页顶部还打一行「第 N 题答题区（续）」。Word 排版是静态的，
  // 自己不知道该在哪儿切、也不知道该打这行标题，只能照这里量好的来 ——
  // 老师核对的是屏幕上那份，文件里也得是那份。
  function measuredAnswerSpaceSplits() {
    const splits = {};
    for (const body of ui.paper.querySelectorAll(".exam-page-body")) {
      for (const block of body.children) {
        const id = block.dataset.questionId;
        if (!id) continue;
        const pieces = [];
        for (const blank of block.querySelectorAll(".print-answer-space")) {
          // getComputedStyle 给的是布局尺寸（不受预览的缩放影响）。
          const height = parseFloat(getComputedStyle(blank).height);
          if (!(height > 0)) continue;
          pieces.push({
            mm: Math.round(height * 25.4 / 96 * 100) / 100,
            continuation: block.dataset.continuation === "1"
          });
        }
        if (!pieces.length) continue;
        (splits[id] = splits[id] || []).push(...pieces);
      }
    }
    return splits;
  }

  function currentPrintOptions() {
    return normalizePrintOptions({
      document: $("printDocument").value, origin: ui.printOrigin.checked,
      answer_layout: $("printAnswerLayout").value,
      ai_answers: Boolean(state.features.ai_answer && ui.printAi.checked),
      // 留白只送「用户设的值」，不在这儿替渲染端做判断。
      // 「合卷＋逐题紧跟 ⇒ 题后不留白」是一条渲染期规则：预览（ExamLayout.answerSpace）、
      // PDF（library_pdf.py）和 Word（_document 的 inline_answers）三边各自都会判一次。
      // 前端提前把留白压成 0，等于把「这一份文件里答案紧跟在题后」当成了「所有文件都紧跟」——
      // 「分别导出题目卷与答案卷」里那份题目卷根本没有答案紧跟，留白却也没了：
      // 同一份题目卷，答题空间取决于一个跟它无关的下拉值，少了 22 毫米。
      font_size: $("printFontSize").value, answer_space: normalizePrintSpace($("printAnswerSpace").value) ?? "auto",
      student_info: $("printStudentInfo").checked,
      pagination: $("printPagination").value, option_layout: $("printOptionLayout").value,
      figure_align: "right",
      option_overrides: Object.fromEntries(Object.entries(printState.optionOverrides || {}).filter(([id]) => !state.basket || state.basket.includes(id))),
      answer_space_overrides: Object.fromEntries(Object.entries(printState.answerSpaceOverrides || {}).filter(([id]) => !state.basket || state.basket.includes(id))),
      figure_overrides: Object.fromEntries(Object.entries(printState.figureOverrides || {}).filter(([id]) => !state.basket || state.basket.includes(id))),
      question_breaks: (printState.questionBreaks || []).filter(id => !state.basket || state.basket.includes(id))
    });
  }

  function prunePrintChoices() {
    const ids = new Set(state.basket);
    printState.optionOverrides = Object.fromEntries(Object.entries(printState.optionOverrides || {}).filter(([id]) => ids.has(id)));
    printState.answerSpaceOverrides = Object.fromEntries(Object.entries(printState.answerSpaceOverrides || {}).filter(([id]) => ids.has(id)));
    printState.figureOverrides = Object.fromEntries(Object.entries(printState.figureOverrides || {}).filter(([id]) => ids.has(id)));
    printState.questionBreaks = (printState.questionBreaks || []).filter(id => ids.has(id));
    printState.solutions = solutions.fixedSelections(printState.solutions, state.basket);
  }

  function applyPrintOptions(options) {
    const restored = normalizePrintOptions(options);
    $("printDocument").value = restored.document;
    $("printFontSize").value = String(restored.font_size);
    // 全局留白是「auto」或毫米数；下拉里只有档位，别的毫米数退回 auto。
    $("printAnswerSpace").value = restored.answer_space === "auto" ? "auto"
      : (["0", "8", "12", "30", "60"].includes(String(restored.answer_space)) ? String(restored.answer_space) : "auto");
    $("printStudentInfo").checked = restored.student_info;
    $("printPagination").value = restored.pagination;
    $("printOptionLayout").value = restored.option_layout;
    $("printAnswerLayout").value = options.answer_layout ? restored.answer_layout : "appendix";
    printState.optionOverrides = restored.option_overrides;
    printState.answerSpaceOverrides = restored.answer_space_overrides;
    printState.figureOverrides = restored.figure_overrides;
    printState.questionBreaks = restored.question_breaks;
    printAnswersPreference = restored.answers;
    ui.printAnswers.checked = restored.answers;
    ui.printOrigin.checked = restored.origin;
    ui.printAi.checked = Boolean(state.features.ai_answer && restored.ai_answers);
  }

  function syncExportButtons() {
    const blocked = printState.exporting || printState.loading || !!printState.missing.length || !printState.items.length;
    const answerEmpty = $("printDocument").value === "answers" && !printState.availableAnswers;
    $("printButton").disabled = blocked || answerEmpty || !!printState.tooWide;
    $("exportPdf").disabled = blocked || answerEmpty || !!printState.tooWide || printState.layoutPending || !!printState.layoutError;
    $("exportWord").disabled = blocked || answerEmpty;
    // 1.25.15/1.25.16：这几颗按钮灰掉时各说各的为什么。刚打开时量到「分别导出题目卷与
    // 答案卷」的 title 是空的，而同一屏的「答案解析」一直带着说明；1.25.16 又量到把
    // 「输出内容」选成「答案与解析」、再关掉 AI 参考，「导出 Word」和「导出 PDF」一起灰掉、
    // 同样是空的 —— 偏偏这两颗是这一屏最常按的。
    // 四种原因各说各的：正在忙 / 选了答案卷可题没答案 / 有题没载入 / 图表排不进 A4。
    const busyWhy = printState.exporting ? "正在导出，请稍等"
      : printState.loading ? "正在载入题目和配图，请稍等" : "";
    const answerWhy = answerEmpty ? "输出内容选了「答案与解析」，可这次组卷的题没有答案或解析，先改选题目，或去「答案解析」里补上答案" : "";
    const missingWhy = !printState.items.length ? "先把未载入的选题处理掉，才能导出"
      : printState.missing.length ? `这次有 ${printState.missing.length} 道题没载入，先处理掉才能导出` : "";
    const layoutWhy = printState.layoutError ? `这份卷子有图表排不下：${printState.layoutError}`
      : printState.layoutPending ? "正在量这份卷子的版面，稍等一下"
      : printState.tooWide ? "有图表高于一张 A4，换个排法再导出" : "";
    const why = busyWhy || answerWhy || missingWhy;
    $("printButton").title = why || layoutWhy || "打开系统打印窗口，按预览里看到的分页印";
    $("exportWord").title = why || "下载可继续编辑的 Word 文档";
    $("exportPdf").title = why || layoutWhy || "下载按预览分页的 A4 PDF";
    const split = $("exportSplit");
    split.disabled = blocked || !printState.availableAnswers;
    split.title = !printState.items.length ? "先把未载入的选题处理掉，才能分别导出题目卷与答案卷"
      : printState.missing.length ? `这次有 ${printState.missing.length} 道题没载入，先处理掉才能分别导出`
      : !printState.availableAnswers ? "这次组卷的题还没有答案或解析，拆不出答案卷"
      : "导出两份文件：一份只有题目，一份只有答案与解析";
    // 1.13.6：一道题都没载入时，这个按钮原来还是可点的，按下去打开一个空编辑器，
    // 屏幕上什么也不发生 —— 比灰掉更难查。载入中或有未载入的题也一并按不可用算。
    const manage = $("managePrintAnswers");
    manage.disabled = printState.exporting || printState.loading || !printState.items.length;
    manage.title = printState.items.length ? "为这次组卷里的题补答案解析" : "先把未载入的选题处理掉，载入的题才能补答案解析";
    $("printOptionLayout").disabled = printState.exporting || (printState.items.length > 0 && printState.items.every(item => item.content?.body_mode === "source_image"));
  }

  function printAnswerContent(item) {
    return solutions.selected(item, { ai_answers: Boolean(ui.printAi.checked && state.features.ai_answer) });
  }

  function syncPrintAnswers(items) {
    const available = items.filter((item) => printAnswerContent(item)).length;
    printState.availableAnswers = available;
    const aiAvailable = state.features.ai_answer && items.some((item) =>
      !String(item.content?.answer ?? "").trim()
      && (String(item.ai_answer?.answer ?? "").trim() || String(item.ai_answer?.analysis ?? "").trim()));
    ui.printAiBox.hidden = !aiAvailable;
    ui.printAnswers.disabled = available === 0;
    printAnswersPreference = $("printDocument").value !== "questions";
    ui.printAnswers.checked = available > 0 && printAnswersPreference;
    let status = $("printAnswerStatus");
    if (!status) {
      status = node("p", "print-answer-status");
      status.id = "printAnswerStatus";
      status.setAttribute("role", "status");
      status.setAttribute("aria-live", "polite");
      ui.sheet.querySelector(".print-options-body").append(status);
      ui.printAnswers.setAttribute("aria-describedby", status.id);
    }
    status.textContent = !items.length ? "请先加入题目。"
      : !available ? (aiAvailable
        ? "没有原卷答案，可选择附上明确标注的 AI 参考（未核对）。"
        : $("printDocument").value === "answers" ? "这些题没有答案或解析，不能导出空答案卷。请改选题目卷。"
          : "这些题没有答案或解析，仅输出题目卷。")
      : available < items.length ? `${items.length} 题中 ${available} 题有答案或解析，其余标明原卷未提供。`
      : `${items.length} 题均有答案或解析。`;
    // 1.25.15：上面那句话只说了「有没有答案」，没说因此按不了什么、怎么才能按。
    // 灰着的正好是两个入口：下面那个按钮，和「输出内容」里锁着的「答案与解析」。
    // 出路要点名写在这里 —— 页面说了出路却不说「所以这个按钮现在按不了」，人还是得自己拼。
    if (items.length && !available) {
      status.textContent += aiAvailable
        ? "「分别导出题目卷与答案卷」和「输出内容」里的「答案与解析」要等打开上面的「附 AI 参考（未核对）」才能用。"
        : "「分别导出题目卷与答案卷」和「输出内容」里的「答案与解析」都用不了，先在顶栏的「答案解析」里补上答案。";
    }
    const resultOnly = items.filter(item => solutions.completeness(item, { ai_answers: Boolean(ui.printAi.checked && state.features.ai_answer) }) === "result_only");
    if (resultOnly.length) status.textContent += ` 第 ${resultOnly.map(item => groupedQuestionNumber(item)).join("、")} 题只有结果，可在“答案解析”中补充详细过程。`;
    const review = items.filter(item => item.solution_needs_review);
    if (review.length) status.textContent += ` 第 ${review.map(item => groupedQuestionNumber(item)).join("、")} 题题面有改动，原有解析待核对。`;
    $("printDocument").querySelector('option[value="answers"]').disabled = !available;
    $("printAnswerLayoutBox").hidden = $("printDocument").value !== "combined";
    $("printAnswerSpace").disabled = $("printDocument").value === "combined" && $("printAnswerLayout").value === "inline";
    syncExportButtons();
  }

  async function resolvePrintSolutions(items) {
    await Promise.all(items.map(async item => {
      const revision = printState.solutions[item.id];
      // 「origin」有两种来路，待遇不能一样：
      //  · 存草稿时记下的（autoOrigin 里没有）—— 那时候这道题就这样，是这份卷子的选择，
      //    题库后来同步进来的解析不能顶掉它。
      //  · 打开预览时因为「当时没答案」自动补上的（autoOrigin 里有）—— 只是那一次的默认，
      //    用户在题卡上填了答案就该用新的。否则界面上明明写着「已保存到题库」，回到组卷
      //    还是「没有答案」，「分别导出题目卷与答案卷」一直灰着，刷新一下又好了。
      if (revision === "origin") {
        if (printState.autoOrigin.has(item.id) && item.solution?.id) {
          printState.solutions[item.id] = item.solution.id;
          printState.solutionRecords.set(item.solution.id, item.solution);
          printState.autoOrigin.delete(item.id);
          item.solution_revision = item.solution.id;
          return;
        }
        item.solution = null; item.solution_revision = "origin"; return;
      }
      if (!revision) {
        const selected = item.solution?.id || "origin";
        printState.solutions[item.id] = selected; item.solution_revision = selected;
        if (item.solution?.id) { printState.solutionRecords.set(selected, item.solution); printState.autoOrigin.delete(item.id); }
        else printState.autoOrigin.add(item.id);
        return;
      }
      let saved = printState.solutionRecords.get(revision);
      if (!saved) {
        const response = await fetch(`/api/library/${encodeURIComponent(item.id)}/solution?revision=${encodeURIComponent(revision)}`, { cache: "no-store" });
        const result = await response.json();
        if (!response.ok || !result.solution || result.solution.id !== revision) throw new Error(result.error || "保存的答案解析版本暂时无法读取，请重试");
        saved = result.solution; printState.solutionRecords.set(revision, saved);
      }
      item.solution = saved; item.solution_revision = revision;
    }));
  }

  async function openPrint() {
    const token = ++printState.token;
    const opening = !ui.sheet.open;
    if (opening && !state.draftDirty) state.draftBaseline = draftSignature();
    if (opening) printState.returnFocus = document.activeElement;
    if (!printState.settingsInitialized) {
      $("printSettings").open = !window.matchMedia("(max-width: 979px)").matches;
      printState.settingsInitialized = true;
    }
    ui.printAiBox.hidden = !state.features.ai_answer;
    ui.paper.replaceChildren(node("p", "helper", "正在准备…"));
    ui.sheet.hidden = false;
    if (opening) ui.sheet.showModal();
    document.body.classList.add("printing");
    printState.loading = true;
    syncExportButtons();
    $("printMissing").hidden = true;
    $("printLayoutNotice").hidden = true;
    let items = [], missing = [];
    const ids = [...state.basket];
    ids.forEach((id) => {
      const known = state.catalog.get(id);
      if (known) printNames.set(id, `${known.source_filename || "试卷"} · ${sourceLocator(known)}`);
    });
    try {
      // Revalidate every selected snapshot, including cards already displayed.
      // An old cached item must not print after it was withdrawn or superseded.
      const body = await batchItems(ids);
      const byId = new Map(body.items.map((item) => [item.id, item]));
      items = ids.map((id) => byId.get(id)).filter(Boolean).map(item => ({ ...item }));
      await resolvePrintSolutions(items);
      items.forEach((item) => { state.catalog.set(item.id, byId.get(item.id)); printNames.set(item.id, `${item.source_filename || "试卷"} · ${sourceLocator(item)}`); });
      missing = body.missing.map((item) => ({ ...item, label: printNames.get(item.id) || `未载入的第 ${ids.indexOf(item.id) + 1} 道选题` }));
    } catch (error) {
      // 整批没读出来的时候，原因只有一句话，却会落到每一道题上 —— 所以那句话
      // 必须是「为什么没读出来」，不能是「这道题不能用」。
      // fetch 自己失败时抛的是英文的 "Failed to fetch"，先换成中文再往下传。
      const raw = String(error.message || "").trim();
      const reason = /failed to fetch|networkerror|load failed|network request failed/i.test(raw)
        ? "连不上服务器，请检查网络后重试"
        : (raw || "读取失败，请重试");
      missing = ids.map((id, index) => ({
        id,
        label: printNames.get(id) || `未载入的第 ${index + 1} 道选题`,
        reason,
        message: reason
      }));
    }
    if (token !== printState.token || !ui.sheet.open) return;
    // Merely opening a paper can resolve its fixed answer revisions. That is
    // initialization, not an edit; a user's concurrent changes remain dirty.
    if (!state.draftDirty) state.draftBaseline = draftSignature();
    printState.loading = false;
    printState.missing = missing;
    syncDroppedQuestions();
    renderPrint(items);
    savePaperContext();
    await printState.layoutPromise;
  }

  // 1.25.16：没打开草稿时，「保存草稿」和「复制为新草稿」发的是同一个请求 —— copy 只影响
  // existing，而 existing 本来就是空的。同一个操作摆两个入口，第一次用的人只会愣一下。
  // 真打开了一份草稿之后，「复制为新草稿」才有意义（另存一份，原稿不动），那时候才出现。
  function syncDraftButtons() {
    const save = $("saveDraft"), copy = $("saveDraftAs"), title = state.draft?.title;
    copy.hidden = !state.draft;
    save.title = title ? `保存这次改动，覆盖正在编辑的「${title}」`
      : "把这次组卷存下来，下次从「草稿」里接着改";
    copy.title = `另存一份新草稿，正在编辑的「${title}」保持不动`;
  }

  function markDraftDirty() {
    syncDraftButtons();
    if (state.draftBaseline === null && (state.draft || state.basket.length)) state.draftDirty = true;
    state.draftDirty = hasUnsavedDraft();
    $("draftSaveStatus").textContent = state.draftDirty
      ? state.draft ? `“${state.draft.title}”有未保存的改动` : "当前组卷尚未保存为草稿"
      : state.draft ? `正在编辑“${state.draft.title}”` : "";
  }

  function draftPayload() {
    return { title: ui.printTitle.value.trim() || "练习", ids: [...state.basket],
      print_options: currentPrintOptions(), solutions: solutions.draftSelections(printState.solutions, state.basket) };
  }

  function draftSignature() {
    return JSON.stringify(draftPayload());
  }

  function hasUnsavedDraft() {
    // A cleared, unassociated basket has no paper that can be lost. A saved
    // draft's removed questions still count as a real, uncommitted edit.
    if (!state.draft && !state.basket.length) { state.draftBaseline = null; state.draftDirty = false; return false; }
    if (state.draftBaseline !== null) return state.draftDirty = draftSignature() !== state.draftBaseline;
    return state.draftDirty;
  }

  async function saveDraft({ copy = false } = {}) {
    if (state.draftSaving || printState.exporting) return;
    if (!state.basket.length) { toast("先选题，再保存组卷草稿", "error"); return; }
    const previousDraft = state.draft;
    const existing = !copy && state.draft;
    const payload = draftPayload();
    const submitted = JSON.stringify(payload);
    state.draftSaving = true;
    $("saveDraft").disabled = $("saveDraftAs").disabled = true;
    try {
      if (existing) payload.revision = existing.revision;
      const response = await fetch(existing ? `/api/library/drafts/${encodeURIComponent(existing.id)}` : "/api/library/drafts", {
        method: existing ? "PUT" : "POST", headers: { "Content-Type": "application/json", "X-QB-Request": "1" }, body: JSON.stringify(payload) });
      const body = await response.json().catch(() => { throw new Error("草稿未保存"); });
      if (!response.ok) throw new Error(body.error || "草稿未保存");
      if (state.draft === previousDraft) {
        state.draft = body.draft;
        state.draftBaseline = submitted;
        state.draftDirty = draftSignature() !== submitted;
        $("draftSaveStatus").textContent = `已保存“${body.draft.title}” · ${body.draft.ids.length} 题${state.draftDirty ? " · 后续改动尚未保存" : body.draft.validity?.valid === false ? " · 有选题需要处理" : ""}`;
        syncDraftButtons();
      }
      savePaperContext();
      toast("组卷草稿已保存", "success");
    } catch (error) { toast(error.message || "草稿未保存", "error"); $("draftSaveStatus").textContent = error.message || "草稿未保存"; }
    finally { state.draftSaving = false; $("saveDraft").disabled = $("saveDraftAs").disabled = false; }
  }

  async function openDrafts() {
    const dialog = $("draftsDialog");
    if (!dialog.open) dialog.showModal();
    const box = $("draftsList"), status = $("draftsStatus");
    box.replaceChildren();
    status.textContent = "正在读取草稿…";
    try {
      const response = await fetch("/api/library/drafts", { cache: "no-store" });
      const body = await response.json().catch(() => { throw new Error("草稿读取失败"); });
      if (!response.ok) throw new Error(body.error || "草稿读取失败");
      status.textContent = body.drafts.length ? `共 ${body.drafts.length} 份草稿 · 保存的题目版本与顺序保持不变` : "还没有组卷草稿。在组卷预览里点“保存草稿”，下次继续备课。";
      body.drafts.forEach((draft) => {
        const row = node("article", "draft-row");
        const info = node("div", "draft-info");
        info.append(node("strong", "", draft.title), node("p", "helper", `${draft.ids.length} 题 · ${formatDate(draft.updated_at)} 保存${draft.validity?.valid === false ? ` · ${draft.validity.missing.length} 道选题需要处理` : ""}`));
        const open = node("button", "button button-small", "继续组卷");
        open.type = "button";
        open.addEventListener("click", async () => {
          const openToken = state.draftOpenToken = (state.draftOpenToken || 0) + 1;
          if (state.draftDirty || (state.basket.length && JSON.stringify(state.basket) !== JSON.stringify(draft.ids))) {
            const ok = await confirmDialog({ title: "打开这份草稿？", text: "当前试题篮将换成草稿中的选题。已保存的其他草稿不变；当前未保存的选题请先保存。", ok: "打开草稿" });
            if (!ok) return;
          }
          if (openToken !== state.draftOpenToken) return;
          const currentSnapshot = JSON.stringify(draftPayload());
          // Re-read the revision so another window's saved changes aren't lost.
          try {
            const response = await fetch(`/api/library/drafts/${encodeURIComponent(draft.id)}`, { cache: "no-store" });
            const body = await response.json().catch(() => { throw new Error("草稿读取失败"); });
            if (!response.ok) throw new Error(body.error || "草稿读取失败");
            if (openToken !== state.draftOpenToken || !dialog.open) return;
            if (currentSnapshot !== JSON.stringify(draftPayload())) {
              toast("当前组卷已发生变化，请重新选择要打开的草稿", "error");
              return;
            }
            const current = body.draft;
            state.basket = workspace.uniqueIds(current.ids);
            state.draft = null;
            saveBasket();
            state.draft = current;
            printState.solutions = solutions.draftSelections(current.solutions, current.ids);
            // 草稿里的每一个版本号都是存下来的选择，包括那些「当时没答案」写下的 origin。
            printState.autoOrigin = new Set();
            state.draftDirty = false;
            ui.printTitle.value = current.title;
            applyPrintOptions(current.print_options);
            state.draftBaseline = draftSignature();
            savePaperContext();
            $("draftSaveStatus").textContent = `正在编辑“${current.title}”`;
            syncDraftButtons();
            dialog.close();
            render();
            await openPrint();
          } catch (error) { toast(error.message || "草稿读取失败", "error"); }
        });
        const remove = node("button", "button button-quiet button-small", "删除草稿");
        remove.type = "button";
        remove.addEventListener("click", async () => {
          if (!await confirmDialog({ title: `删除“${draft.title}”？`, text: "只删除这份组卷草稿，题库中的题目和原卷都保留。", ok: "删除草稿", danger: true })) return;
          try {
            const response = await fetch(`/api/library/drafts/${encodeURIComponent(draft.id)}`, { method: "DELETE", headers: { "Content-Type": "application/json", "X-QB-Request": "1" }, body: "{}" });
            const body = await response.json().catch(() => { throw new Error("草稿删除失败"); });
            if (!response.ok) throw new Error(body.error || "草稿删除失败");
            if (state.draft?.id === draft.id) { state.draft = null; markDraftDirty(); savePaperContext(); }
            await openDrafts();
          } catch (error) { toast(error.message || "草稿删除失败", "error"); }
        });
        row.append(info, open, remove);
        box.append(row);
      });
    } catch (error) {
      status.textContent = error.message || "草稿读取失败";
      const retry = node("button", "button", "重试读取草稿");
      retry.type = "button";
      retry.addEventListener("click", openDrafts);
      box.append(retry);
    }
  }

  // 老师把题移出试题篮就是接受了这卷少一道题，但「少了几道」不能跟着一起消失 ——
  // 移出过的题已经不在篮里，openPrint 重载也不会再报 missing，提示只跟着 missing 走的话
  // 就会在这里悄悄清零。所以单独记一笔；之后加回篮里的题再从这笔记里划掉
  // （篮子回到原样，卷面也就完整了）。每次 openPrint 末尾调一次。
  function syncDroppedQuestions() {
    printState.dropped = printState.dropped.filter((row) => !state.basket.includes(row.id));
  }

  function renderPrintMissing() {
    const box = $("printMissing");
    const pending = printState.missing.length;
    const dropped = printState.dropped;
    box.replaceChildren();
    box.hidden = !pending && !dropped.length;
    if (box.hidden) return;
    // 「移出试题篮」把缺题赶走了，missing 随之清空、导出解锁、纸上的红框也没了。
    // 卷面从此比老师挑的那些题少几道，而界面上一句话都不剩 —— 印出去的卷子缺题，
    // 老师自己都不知道。所以已移出的题单独记着，提示不跟着 missing 一起消失。
    if (dropped.length) {
      box.append(node("p", "", pending
        ? `本卷有 ${pending} 题尚未载入，你已移出 ${dropped.length} 题；导出的卷面会少这 ${dropped.length} 道题。`
        : `你已把 ${dropped.length} 道题移出试题篮，本卷卷面比试题篮少 ${dropped.length} 道题。确认过再导出。`));
    }
    if (!pending) { return; }
    box.append(node("p", "", `试题篮 ${state.basket.length} 题，成功载入 ${printState.items.length} 题；以下 ${pending} 题尚未载入。处理后才能导出或打印。`));
    printState.missing.forEach((item) => {
      const row = node("div", "print-missing-row");
      const remove = node("button", "button button-small", "移出试题篮");
      remove.type = "button";
      remove.setAttribute("aria-label", `移出${item.label}`);
      remove.addEventListener("click", () => {
        state.basket = state.basket.filter((id) => id !== item.id);
        printState.missing = printState.missing.filter((row) => row.id !== item.id);
        printState.dropped = printState.dropped.filter((row) => row.id !== item.id).concat(item);
        saveBasket();
        renderPrint(printState.items);
        render();
        ($("retryPrintMissing") || $("closePrint")).focus();
      });
      row.append(node("span", "", `${item.label}：${missingReason(item)}`));
      if (item.replacement_id) {
        // 后端已经算好了该换成哪一版。题面改过以后篮里那道就废了，而老师多半
        // 正是刚改完题面回来接着组卷 —— 没有这一步就只剩「移出去再搜一遍」。
        const swap = node("button", "button button-small", "换成当前版本");
        swap.type = "button";
        swap.addEventListener("click", async () => {
          if (!swapBasketForReplacement(item)) return;
          await openPrint();
        });
        row.append(swap);
      }
      row.append(remove);
      box.append(row);
    });
    const retry = node("button", "button button-small", "重试未载入题目");
    retry.id = "retryPrintMissing";
    retry.type = "button";
    retry.addEventListener("click", openPrint);
    box.append(retry);
  }

  // 换序、移出之后，焦点要跟着题走。之前是 renderPrint 里同步 focus 一下就完事，
  // 可分页是异步的：等它跑完，整卷连同工具面板都被换掉了，焦点掉回 body，
  // 键盘用户按完回车就得从头 Tab 一遍。这里把请求留到重排之后再兑现。
  function applyPrintFocus() {
    const request = printState.printFocus;
    printState.printFocus = null;
    if (!request) return;
    const blocks = Array.from(ui.paper.querySelectorAll(".print-question"));
    if (!blocks.length) { $("closePrint").focus({ preventScroll: true }); return; }
    const block = request.id
      ? blocks.find(question => question.dataset.questionId === request.id)
      : blocks[Math.min(request.index ?? 0, blocks.length - 1)];
    if (!block) return;
    const wanted = request.action ? block.querySelector(`[data-action="${request.action}"]`) : null;
    const target = wanted && !wanted.disabled
      ? wanted
      : block.querySelector(".print-question-tools > summary, button:not(:disabled)");
    target?.focus({ preventScroll: true });
    block.scrollIntoView({ block: "nearest" });
  }

  function renderPrint(items) {
    // Any new source, including an empty basket, invalidates pending pages.
    ++printState.layoutToken;
    // 上一轮排完还没兑现的焦点请求就此作废：重排之后位置早就变了。
    printState.printFocus = null;
    printState.layoutPending = false;
    printState.layoutError = "";
    printState.layoutPromise = Promise.resolve();
    printState.items = items;
    $("printImageHint").hidden = !items.some(item => item.content?.body_mode === "source_image");
    renderPrintMissing();
    syncPrintAnswers(items);
    ui.paper.replaceChildren();
    const options = currentPrintOptions();
    ui.paper.style.setProperty("--exam-font-size", `${options.font_size}pt`);
    ui.paper.dataset.answerSpace = options.answer_space;
    ui.paper.dataset.document = options.document;
    const title = node("h2", "print-title", ui.printTitle.value.trim() || "练习");
    const info = node("p", "print-info", "姓名 ____________　班级 ____________　得分 ________");
    ui.paper.append(title);
    if (options.student_info && options.document !== "answers") ui.paper.append(info);
    if (!items.length) {
      delete ui.paper.dataset.pageCount;
      $("printPageStatus").textContent = "";
      $("printLayoutWarnings").hidden = true;
      ui.paper.append(node("p", "helper", printState.missing.length ? "选题尚未全部载入，请先重试或移出未载入题目。" : "试题篮是空的。"));
      $("printLayoutNotice").hidden = true;
      syncExportButtons();
      return;
    }
    // 分组顺序只有一份定义（导出那边也用同一份）：两边各写一份的话，后端报的
    // 「第 N 题」迟早和卷面上看到的对不上。ExamExport 没载入时退回本地那份。
    const knownTypes = new Set(["single_choice", "multiple_choice", "fill_blank", "true_false", "free_response"]);
    const ordered = window.ExamExport?.paperGroups
      ? window.ExamExport.paperGroups(items, options)
      : (() => {
        if (options.group_mode === "basket_order") return items.length ? [[null, items]] : [];
        const out = [];
        for (const [key, name] of [["single_choice", "选择题"], ["multiple_choice", "多选题"],
          ["fill_blank", "填空题"], ["true_false", "判断题"], ["free_response", "解答题"]]) {
          const group = items.filter((item) => item.question_type === key);
          if (group.length) out.push([name, group]);
        }
        const other = items.filter((item) => !knownTypes.has(item.question_type));
        if (other.length) out.push(["其他", other]);
        return out;
      })();
    let number = 0;
    const answers = [];
    ordered.forEach(([name, group], index) => {
      // 1.26.25：大题标题由 ExamExport 算 —— 屏幕预览和导出的文件用的是同一个定义，
      // 老师核对过的和拿到手的必须是同一句话。
      if (options.document !== "answers" && name) ui.paper.append(node("h3", "print-section", window.ExamExport.sectionHeading(group, index, name)));
      group.forEach((item, position) => {
        number += 1;
        if (options.document !== "answers") {
          const block = node("div", "print-question");
          const figOverride = options.figure_overrides?.[item.id];
          const printContent = figOverride && typeof QB.applyFigureLayoutOverrides === "function" && item.content?.body_mode !== "source_image"
            ? { ...item.content, figures: QB.applyFigureLayoutOverrides(item.content?.figures || [], figOverride) }
            : item.content;
          QB.renderQuestion(block, printContent, { number, showAnswer: "none", floatStemFigures: "explicit" });
          const origin = item.origin || item.content?.origin;
          // 原图题只建 .qb-stem，没有 .qb-stem-body。两边的插入点必须一样，
// 否则这类题在屏幕上没题源、导出的卷子上有，老师照着屏幕核对会找不到。
if (ui.printOrigin.checked && origin) (block.querySelector(".qb-stem-body") || block.querySelector(".qb-stem"))?.prepend(node("span", "print-origin", `（${origin}）`));
          block.dataset.questionId = item.id;
          block.dataset.questionType = item.question_type;
          const space = window.ExamLayout.answerSpace(item.question_type, item.id, options);
          if (space > 0) {
            const blank = node("div", "print-answer-space"); blank.dataset.answerSpace = String(space);
            blank.style.height = `${space}mm`;
            block.append(blank);
          }
          block.append(printTools(items, group, position, number));
          ui.paper.append(block);
          if (options.document === "combined" && options.answer_layout === "inline" && ui.printAnswers.checked && printAnswerContent(item)) ui.paper.append(printAnswerRow(number, item, true));
        }
        answers.push([number, item]);
      });
    });
    if (options.document !== "questions" && ui.printAnswers.checked && !(options.document === "combined" && options.answer_layout === "inline")) {
      const key = node("section", "print-answers");
      if (options.document === "answers") key.classList.add("print-answers-only");
      key.append(node("h3", "print-section", "参考答案与解析"));
      answers.forEach(([index, item]) => {
        key.append(printAnswerRow(index, item));
      });
      ui.paper.append(key);
    }
    if (options.document === "answers" && !printState.availableAnswers) ui.paper.append(node("p", "helper", "这些题没有答案或解析，请改选题目卷。"));
    ui.paper.append(node("p", "print-footer", `共 ${number} 题`));
    ui.paper.querySelectorAll("img").forEach((image) => { image.loading = "eager"; });
    syncIndividualLayout();
    if (printState.missing.length) ui.paper.prepend(node("p", "print-incomplete-warning", "本卷尚未完整载入，有选题缺失。请返回组卷处理后再打印。"));
    preparePrintLayout();
    const flow = node("div", "print-flow exam-source");
    flow.style.setProperty("--exam-font-size", `${options.font_size}pt`);
    flow.dataset.answerSpace = options.answer_space;
    flow.dataset.document = options.document;
    flow.append(...Array.from(ui.paper.childNodes));
    ui.paper.append(flow);
    printState.layoutSource = flow;
    printState.layoutPromise = refreshPrintPages(flow);
  }

  function syncIndividualLayout() {
    const picker = $("printIndividualQuestion");
    const previous = picker.value;
    const questions = Array.from(ui.paper.querySelectorAll(".print-question"));
    printState.firstQuestion = questions[0]?.dataset.questionId;
    picker.replaceChildren();
    questions.forEach(question => {
      const choice = node("option", "", `第 ${parseInt(question.querySelector(".qb-number")?.textContent, 10)} 题`);
      choice.value = question.dataset.questionId; picker.append(choice);
    });
    if (questions.some(question => question.dataset.questionId === previous)) picker.value = previous;
    syncIndividualControls();
  }

  function syncIndividualControls() {
    const id = $("printIndividualQuestion").value;
    const item = printState.items.find(item => item.id === id);
    $("printIndividualOption").value = printState.optionOverrides[id] || "";
    $("printIndividualOption").disabled = printState.exporting || !item || item.content?.body_mode === "source_image" || (!Object.keys(item.content?.options || {}).length && !(item.content?.figures || []).some(figure => /^[A-E]$/.test(figure.slot)));
    const spaceOverride = printState.answerSpaceOverrides?.[id];
    $("printIndividualSpace").value = spaceOverride === undefined || spaceOverride === null ? "" : String(spaceOverride);
    $("printIndividualSpace").disabled = printState.exporting || !item
      || $("printDocument").value === "answers" || ($("printDocument").value === "combined" && $("printAnswerLayout").value === "inline");
    $("printIndividualBreak").checked = printState.questionBreaks.includes(id);
    $("printIndividualBreak").disabled = printState.exporting || !item || id === printState.firstQuestion;
    $("printIndividualHint").textContent = item?.content?.body_mode === "source_image" ? "原图题保留卷面排版，可调整顺序和分页；转成文字后可重排选项。" : id === printState.firstQuestion ? "首题已在第一页，无需另起页。" : "只影响当前组卷，不改题库原题。";
    // 1.25.15：下面那句提示一次只讲得清一件事，它讲的是「这题另起一页」。可「本题留白」
    // 锁不锁是另一回事（非解答题、或答案紧跟题后），提示一个字没提，控件自己也没有悬停
    // 说明 —— 两件互不相干的事挤在一句话里，读的人猜不出哪句说的是哪个。
    $("printIndividualSpace").title = !item ? "先在上面选一道题，才能逐题调整"
      : $("printDocument").value === "answers" ? "输出内容选了「答案与解析」，卷上没有做题的空白"
      : ($("printDocument").value === "combined" && $("printAnswerLayout").value === "inline") ? "答案紧跟在题目后面，不留做题的空白"
      : "这一题在卷面上留多少空白（毫米）给学生写过程（填 0 就是不留白）";
    $("printIndividualBreak").title = !item ? "先在上面选一道题，才能逐题调整"
      : id === printState.firstQuestion ? "第一题本来就在第一页，不用再另起一页"
      : "让这道题从新的一页开始印";
    renderFigureControls(id);
  }

  // 一道题有几张题干配图，这里就列几张，顺序和预览里从上往下看到的一致。老师指着
  // 预览上的第一张图，这儿就得是第一张 —— 编号对不上，等于这个功能没用。
  function stemFiguresOf(id) {
    const item = printState.items.find(item => item.id === id);
    // 原图题（整页扫描）本来就是一个整体，改宽度没有意义，预览里也不走配图那一行。
    if (!item || item.content?.body_mode === "source_image") return [];
    return (item.content?.figures || []).filter(figure => figure.slot === "stem");
  }

  function figureRow(index, count, caption = "") {
    const row = node("div", "print-figure-row");
    const line = node("div", "print-figure-line");
    const cleanCap = typeof caption === "string" ? caption.trim() : "";
    const labelText = cleanCap ? `第 ${index + 1} 张 · ${cleanCap.slice(0, 8)}` : `第 ${index + 1} 张图`;
    line.append(node("span", "print-figure-name", labelText));
    const slider = node("input", "print-figure-slider");
    slider.type = "range";
    Object.assign(slider, { min: FIGURE_WIDTH_MIN, max: FIGURE_WIDTH_MAX, step: 1 });
    slider.dataset.figureIndex = String(index);
    slider.title = "左右拖动就把这张图放大或缩小，右边的毫米数跟着变。最多铺满整张 A4 的正文宽度。";
    slider.setAttribute("aria-label", `第 ${index + 1} 张图的宽度`);
    const size = node("input", "print-figure-mm");
    size.type = "number";
    Object.assign(size, { min: FIGURE_WIDTH_MIN, max: FIGURE_WIDTH_MAX, step: 0.5 });
    size.dataset.figureIndex = String(index);
    size.title = "直接填这张图印在纸上的宽度，单位毫米。填多少，导出的 Word 和 PDF 上就是多少。";
    size.setAttribute("aria-label", `第 ${index + 1} 张图的宽度（毫米）`);
    const reset = node("button", "button button-quiet print-figure-reset", "还原");
    reset.type = "button";
    reset.dataset.figureReset = String(index);
    reset.title = "把这张图恢复成系统自动的大小，不影响别的设置。";
    line.append(slider, size, node("span", "print-figure-unit", "毫米"), reset);
    // 第 1 张图本来就在第一行的开头，让它「从下一行开始」没有意义 ——
    // 勾上什么也不会发生，而一个点了没反应的开关比没有更让人以为自己没设置好。
    const first = count < 2 || index === 0;
    const breaker = node("label", "library-toggle switch print-figure-break");
    const toggle = node("input", "print-figure-break-box");
    toggle.type = "checkbox";
    toggle.dataset.figureBreak = String(index);
    toggle.disabled = first;
    toggle.title = first ? "第一张图本来就在这一行的开头，不需要再换行。" : "勾上之后，这张图自己另起一行，后面的图排在它下面一行。";
    breaker.append(toggle, node("span", "switch-track print-figure-track"),
      node("span", "print-figure-break-label", first ? "第一张图本来就另起一行" : "这张图从下一行开始"));
    breaker.querySelector(".switch-track").setAttribute("aria-hidden", "true");
    row.append(line, breaker);
    return row;
  }

  // 滑块一开始停在「这张图现在到底多宽」，而不是从头到尾都用同一个中间值。预览
  // 已经把每一张图的宽度写成内联样式了（排版函数写死的），量回来就是毫米 —— 老师
  // 不用先猜一个数才知道往左还是往右拖。
  function printedFigureWidths(id) {
    // 一道题跨页时会被排版函数拆成两段（前半页一段、后半页一段），两段共用同一个
    // 题目编号。只看第一段的话，恰好是题干占满一页、配图被推到下一页的那种题 —— 量
    // 到的段落里一张图也没有，滑块只能退回一个猜的默认宽度。
    const images = Array.from(ui.paper.querySelectorAll(`.print-question[data-question-id="${CSS.escape(id)}"]`))
      .flatMap(block => [
        ...Array.from(block.querySelectorAll(".qb-stem > .qb-figure.is-print-float img") || []),
        ...Array.from(block.querySelectorAll(".qb-figures .qb-figure img") || []),
      ]);
    return images.map(image => {
      // offsetWidth 是排版后的原始宽度；getBoundingClientRect 会把整张卷子的缩放
      // 一起算进来，量出来的是屏幕上的大小，不是印在纸上的大小。
      const millimetres = Math.round(image.offsetWidth * 25.4 / 96 * 10) / 10;
      return millimetres > 0 ? millimetres : 40;
    });
  }

  const PRINT_FIGURE_INHERIT = "__inherit__";

  function renderFigureControls(id = $("printIndividualQuestion").value) {
    const figures = stemFiguresOf(id);
    const box = $("printFigureBox"), list = $("printFigureList");
    box.hidden = !figures.length;
    if (!figures.length) { list.replaceChildren(); return; }
    const item = printState.items.find(entry => entry.id === id);
    const setting = printState.figureOverrides[id] || {};
    const printed = printedFigureWidths(id);
    // 切到另一道题才重建。同一道题重排时只改数值 —— 重建会把老师正按着的滑块换掉，
    // 拖到一半手一松，滑块就跳回原处。
    if (list.dataset.questionId !== id || list.children.length !== figures.length) {
      list.dataset.questionId = id;
      list.replaceChildren(...figures.map((figure, index) => figureRow(index, figures.length, figure.caption)));
    }
    figures.forEach((figure, index) => {
      const row = list.children[index];
      const chosen = setting.width ? setting.width[String(index)] : undefined;
      const current = chosen ?? printed[index] ?? 40;
      const slider = row.querySelector(".print-figure-slider"), size = row.querySelector(".print-figure-mm");
      const reset = row.querySelector(".print-figure-reset"), breaker = row.querySelector(".print-figure-break-box");
      // 第 1 张图的换行开关是锁着的，别在导出中把「导出时禁用」顺手把它解锁了。
      breaker.disabled = printState.exporting || figures.length < 2 || index === 0;
      slider.disabled = size.disabled = reset.disabled = printState.exporting;
      if (document.activeElement !== size) size.value = chosen ? String(chosen) : "";
      slider.value = String(Math.min(FIGURE_WIDTH_MAX, Math.max(FIGURE_WIDTH_MIN, Math.round(current))));
      slider.title = chosen
        ? `第 ${index + 1} 张图现在是 ${chosen} 毫米。左右拖动可以改。`
        : `第 ${index + 1} 张图现在是 ${current} 毫米，由系统自动定的。左右拖动可以改。`;
      reset.hidden = chosen === undefined;
      breaker.checked = (setting.breaks || []).includes(index);
    });
    const anchorSelect = $("printFigureAnchor");
    if (anchorSelect) {
      const stemText = String(item?.content?.stem || "");
      const choices = typeof QB.stemParagraphAnchors === "function" ? QB.stemParagraphAnchors(stemText) : [];
      const hasOverrideAnchor = typeof setting.anchor === "string";
      const currentVal = hasOverrideAnchor ? setting.anchor : PRINT_FIGURE_INHERIT;
      const distinctAnchors = new Set(
        figures
          .filter(f => typeof f.anchor === "string" && f.anchor.trim() && f.anchor_host !== "analysis")
          .map(f => f.anchor.trim())
      );
      anchorSelect.replaceChildren();
      const inheritLabel = distinctAnchors.size > 1
        ? "跟随题库原样（多处段间）"
        : distinctAnchors.size === 1
          ? "跟随题库原样（段间）"
          : "跟随题库原样（末尾）";
      const inheritOpt = node("option", "", inheritLabel);
      inheritOpt.value = PRINT_FIGURE_INHERIT;
      const tailOpt = node("option", "", "统一放题干末尾");
      tailOpt.value = "";
      anchorSelect.append(inheritOpt, tailOpt);
      let matched = currentVal === PRINT_FIGURE_INHERIT || currentVal === "";
      choices.forEach(choice => {
        const opt = node("option", "", `第 ${choice.index + 1} 段后：${choice.preview}`);
        opt.value = choice.anchor;
        if (choice.anchor === currentVal) matched = true;
        anchorSelect.append(opt);
      });
      if (hasOverrideAnchor && currentVal && !matched) {
        const custom = node("option", "", `当前段位：${currentVal.length > 18 ? `…${currentVal.slice(-18)}` : currentVal}`);
        custom.value = currentVal;
        anchorSelect.append(custom);
      }
      anchorSelect.value = currentVal;
      anchorSelect.disabled = printState.exporting;
    }
    const rowField = $("printFigureRowModeField");
    const rowSeg = $("printFigureRowMode");
    if (rowField && rowSeg) {
      rowField.hidden = figures.length < 2;
      const activeMode = setting.same_row === true ? "row" : setting.same_row === false ? "wrap" : "inherit";
      const origGrouped = figures.some(f => typeof f.row_group === "string" && f.row_group.trim());
      rowSeg.querySelectorAll("button[data-row-mode]").forEach(btn => {
        const mode = btn.dataset.rowMode;
        btn.setAttribute("aria-pressed", String(mode === activeMode));
        btn.disabled = printState.exporting;
        if (mode === "inherit") {
          btn.textContent = "默认";
          btn.title = origGrouped ? "沿用原题库（当前已设为同行横排）" : "沿用原题库默认排布";
        }
      });
    }
    const resetAll = $("printFigureResetAll");
    if (resetAll) {
      resetAll.hidden = !Object.keys(setting).length;
      resetAll.disabled = printState.exporting;
    }
    const layoutSelect = $("printFigureLayout");
    if (layoutSelect) {
      layoutSelect.value = setting.layout || "";
      layoutSelect.disabled = printState.exporting;
    }
    $("printFigureAlign").value = setting.align || "";
    $("printFigureAlign").disabled = printState.exporting;
  }

  function changeFigureOverride(id, change) {
    const next = change({ ...(printState.figureOverrides[id] || {}) });
    // 三个开关都回到默认，就把这道题的记录整个删掉：草稿里不留「改过又改回来」的痕迹。
    if (next && Object.keys(next).length) printState.figureOverrides[id] = next;
    else delete printState.figureOverrides[id];
    markDraftDirty();
    renderPrint(printState.items);
  }

  async function refreshPrintPages(flow) {
    const token = ++printState.layoutToken;
    printState.layoutPending = true;
    printState.layoutError = "";
    $("printPageStatus").textContent = "正在排版…";
    $("printLayoutWarnings").hidden = true;
    syncExportButtons();
    try {
      await waitForPrintAssets();
      if (token !== printState.layoutToken || !ui.sheet.open) return;
      if (typeof window.ExamLayout?.paginate !== "function") throw new Error("分页组件未载入，请刷新页面后重试");
      const layoutHost = node("div", "print-paper");
      const result = await window.ExamLayout.paginate(flow, { host: layoutHost, ...currentPrintOptions() });
      if (token !== printState.layoutToken || !ui.sheet.open) return;
      ui.paper.replaceChildren(...result.pages);
      ui.paper.dataset.pageCount = String(result.page_count);
      window.ExamLayout.scale(ui.paper);
      // 「太宽就挡住导出」必须排在排版之后算：data-exam-math-overflow 是分页时
      // fitFormulas 标上去的，排在前面读的是上一版的卷面 —— 第一次打开一张
      // 含有放不下的公式的卷子，按钮不会挡、提示也不出，印出来才发现被切了。
      preparePrintLayout();
      const activeOptions = currentPrintOptions();
      const knownTypes = new Set(["single_choice", "multiple_choice", "fill_blank", "true_false", "free_response"]);
      const seen = new Set();
      ui.paper.querySelectorAll(".print-question").forEach(question => {
        const id = question.dataset.questionId;
        if (seen.has(id)) return;
        seen.add(id);
        const item = printState.items.find(item => item.id === id);
        if (!item) return;
        const group = (activeOptions.group_mode === "basket_order" || activeOptions.group_mode === "handout_tree")
          ? printState.items
          : printState.items.filter(other => knownTypes.has(item.question_type) ? other.question_type === item.question_type : !knownTypes.has(other.question_type));
        const number = parseInt(question.querySelector(".qb-number")?.textContent, 10) || seen.size;
        question.append(printTools(printState.items, group, group.indexOf(item), number));
      });
      // 重渲染会换掉所有工具面板：新节点的 open 是在挂监听之前设的，收不到 toggle，
      // 这里补一次定位，否则改完选项重新排版后，展开着的那个又会掉回被盖住的状态。
      ui.paper.querySelectorAll(".print-question-tools[open]").forEach(placePrintTools);
      // 排好版才知道哪些字段真的溢出了。之前这个函数一次都没被调用过，
      // 屏幕上那条 .print-paper [data-print-overflow] 规则因此永远不生效：
      // 太宽的公式直接冲出纸边，既不能滚也进不了键盘 Tab。
      requestAnimationFrame(() => updateOverflowHints());
      applyPrintFocus();
      $("printPageStatus").textContent = `A4 · 共 ${result.page_count} 页 · ${printState.items.length} 题`;
      $("printLayoutWarnings").textContent = result.warnings.join(" ");
      $("printLayoutWarnings").hidden = !result.warnings.length;
    } catch (error) {
      if (token !== printState.layoutToken) return;
      printState.layoutError = error.message || "排版失败，请重试";
      $("printPageStatus").textContent = printState.layoutError;
    } finally {
      if (token === printState.layoutToken) { printState.layoutPending = false; syncExportButtons(); }
    }
  }

  // Width fitting happens in the shared A4 paginator for both preview and PDF.
  // This UI check only reports its result; it must not rescale a paginated page.
  function preparePrintLayout() {
    const overflow = [...ui.paper.querySelectorAll('.katex[data-exam-math-overflow="1"]')];
    // The application's own export refuses to run while a formula cannot fit A4.
    // The browser's own print shortcut cannot be refused, and the formula is then
    // cut at the paper edge — 80 terms went in, 32 came out. Print the LaTeX source
    // for those formulas instead: it wraps, so no term is silently dropped.
    ui.paper.querySelectorAll(".print-formula-fallback").forEach(item => item.remove());
    for (const math of overflow) {
      const span = math.closest(".qb-math");
      const raw = span?.dataset.raw;
      if (!span || !raw) continue;
      const fallback = node("div", "print-formula-fallback");
      fallback.append(node("code", "", raw.replace(/^\$+|\$+$/g, "")));
      span.append(fallback);
    }
    const tooWide = overflow.length;
    const notice = $("printLayoutNotice");
    notice.textContent = tooWide ? `${tooWide} 处公式超出 A4 正文。可调整本次正文字号，或导出 Word 继续排版；题库内容不受影响。` : "";
    notice.hidden = !tooWide;
    printState.tooWide = tooWide;
    syncExportButtons();
  }

  function updateOverflowHints() {
    ui.paper.querySelectorAll(".print-overflow-hint").forEach((hint) => hint.remove());
    // The field stays focusable and scrollable whatever the preference says;
    // only the sentence and the description pointing at it are dropped, so no
    // invisible aria-describedby target is left behind.
    ui.paper.querySelectorAll('[data-print-overflow="1"]').forEach((field) => {
      field.removeAttribute("tabindex");
      field.removeAttribute("aria-describedby");
      delete field.dataset.printOverflow;
    });
    if (hintHidden("reading-overflow")) {
      // Still make a genuinely wide formula reachable by keyboard; only the
      // sentence and its description target go away.
      ui.paper.querySelectorAll(".qb-stem-body, .qb-option-body, .qb-analysis").forEach((field) => {
        if (field.scrollWidth <= field.clientWidth + 2) return;
        field.tabIndex = 0;
        field.dataset.printOverflow = "1";
        field.setAttribute("aria-label", "题目内容，可左右滚动查看完整公式");
      });
      return;
    }
    ui.paper.querySelectorAll(".qb-stem-body, .qb-option-body, .qb-analysis").forEach((field) => {
      if (field.scrollWidth <= field.clientWidth + 2) return;
      const hint = node("span", "print-overflow-hint no-print", "左右滑动查看完整公式；键盘可用左右方向键。");
      hint.id = `overflow-hint-${ui.paper.querySelectorAll(".print-overflow-hint").length}`;
      field.tabIndex = 0;
      field.dataset.printOverflow = "1";
      field.setAttribute("aria-describedby", hint.id);
      field.after(hint);
    });
  }

  function closePrintTools({ restoreFocus = false } = {}) {
    const opened = [...ui.paper.querySelectorAll(".print-question-tools[open]")];
    const summary = opened[0]?.querySelector("summary");
    opened.forEach(tools => { tools.open = false; });
    // Clear immediately, before a queued details toggle or layout redraw can
    // restore the dismissed menu from activeToolId.
    printState.activeToolId = null;
    if (restoreFocus) summary?.focus({ preventScroll: true });
    return opened.length > 0;
  }

  function dismissPrintToolsOutside(event) {
    if (ui.sheet.hidden || (event.button != null && event.button !== 0)) return;
    const opened = [...ui.paper.querySelectorAll(".print-question-tools[open]")];
    if (!opened.length || opened.some(tools => tools.contains(event.target))) return;
    closePrintTools();
    // Do not consume the click or move focus: the clicked input, export
    // action or another question's summary must still work normally.
  }

  function handlePrintEscape(event) {
    if (event.key !== "Escape" || ui.sheet.hidden || event.defaultPrevented
      || event.isComposing || event.keyCode === 229
      || document.querySelector("dialog[open]:not(#printSheet)")) return;
    event.preventDefault();
    event.stopPropagation();
    if (!closePrintTools({ restoreFocus: true })) closePrint();
  }

  document.addEventListener("pointerdown", dismissPrintToolsOutside);

  // Move up / down within the same section, or take the question out of the
  // basket, without leaving the preview.  Hidden when printing.
  function printTools(items, group, position, number) {
    const tools = node("details", "print-question-tools no-print");
    const toggle = node("summary", "", "调整");
    toggle.setAttribute("aria-label", `第 ${number} 题排版操作`);
    tools.append(toggle);
    const actions = node("div", "print-question-actions");
    actions.setAttribute("role", "group");
    actions.setAttribute("aria-label", `第 ${number} 题排序与排版`);
    const item = group[position];
    tools.open = printState.activeToolId === item.id;
    tools.addEventListener("toggle", () => {
      if (!tools.isConnected) return;
      if (tools.open) {
        printState.activeToolId = item.id;
        ui.paper.querySelectorAll(".print-question-tools[open]").forEach(other => { if (other !== tools) other.open = false; });
        placePrintTools(tools);
      } else {
        if (printState.activeToolId === item.id) printState.activeToolId = null;
        tools.classList.remove("opens-up");
        tools.closest(".exam-page")?.classList.remove("tools-open");
      }
    });
    const move = (step) => {
      const other = group[position + step];
      if (!other) return;
      const from = state.basket.indexOf(item.id);
      const to = state.basket.indexOf(other.id);
      if (from < 0 || to < 0) return;
      state.basket = workspace.moveWithinGroup(state.basket, item.id, other.id);
      saveBasket();
      const a = items.indexOf(item);
      const b = items.indexOf(other);
      [items[a], items[b]] = [items[b], items[a]];
      renderPrint(items);
      // 焦点等分页排完再给（applyPrintFocus），这里同步给的会被重排换掉。
      printState.printFocus = { id: item.id, action: step < 0 ? "up" : "down" };
    };
    const up = node("button", "", "↑ 上移");
    up.type = "button";
    up.title = "在本题型内上移";
    up.setAttribute("aria-label", `第 ${number} 题上移`);
    up.dataset.action = "up";
    up.disabled = printState.exporting || position === 0;
    up.addEventListener("click", () => move(-1));
    const down = node("button", "", "↓ 下移");
    down.type = "button";
    down.title = "在本题型内下移";
    down.setAttribute("aria-label", `第 ${number} 题下移`);
    down.dataset.action = "down";
    down.disabled = printState.exporting || position === group.length - 1;
    down.addEventListener("click", () => move(1));
    const remove = node("button", "remove", "移出");
    remove.type = "button";
    remove.disabled = printState.exporting;
    remove.title = "移出试题篮";
    remove.setAttribute("aria-label", `第 ${number} 题移出试题篮`);
    remove.addEventListener("click", () => {
      state.basket = state.basket.filter((id) => id !== item.id);
      saveBasket();
      items.splice(items.indexOf(item), 1);
      renderPrint(items);
      render();
      // 这道题没了，焦点落到顶上来的那道（原来那个位置）；同样等分页排完再给。
      printState.printFocus = { index: number - 1 };
    });
    const optionLayout = node("select", "print-single-layout");
    optionLayout.setAttribute("aria-label", `第 ${number} 题选项排版`);
    [["", "跟随全卷"], ["auto", "自动排版"], ["four", "一行四个"], ["two", "两行两个"], ["vertical", "四个选项竖排"], ["tab", "制表位对齐（兼容 EE）"]].forEach(([value, label]) => {
      const choice = node("option", "", label); choice.value = value; optionLayout.append(choice);
    });
    optionLayout.value = printState.optionOverrides[item.id] || "";
    optionLayout.disabled = printState.exporting;
    optionLayout.hidden = item.content?.body_mode === "source_image" || (!Object.keys(item.content?.options || {}).length && !(item.content?.figures || []).some(figure => /^[A-E]$/.test(figure.slot)));
    optionLayout.addEventListener("change", () => {
      if (optionLayout.value) printState.optionOverrides[item.id] = optionLayout.value;
      else delete printState.optionOverrides[item.id];
      markDraftDirty(); renderPrint(items);
    });
    // 留白以毫米为单位。每一道题都能调；解答题也可以调到 0（不再强制保底 8 毫米）。
    // 口径与 ExamLayout.answerSpace() 一致：这里自己算一遍当前值，是因为调整菜单
    // 挂的是题号，取值不能依赖整卷设置；引擎不在手边时用同一套算法兜底。
    const isFreeResponse = item.question_type === "free_response";
    const spaceFloor = 0;
    const spaceGlobalRaw = $("printAnswerSpace")?.value ?? "auto";
    const spaceGlobal = spaceGlobalRaw === "auto" ? "auto"
      : (Number.isFinite(Number(spaceGlobalRaw)) ? Math.max(0, Math.min(200, Number(spaceGlobalRaw))) : 0);
    const spaceOverride = printState.answerSpaceOverrides?.[item.id];
    const spaceOverrideMm = (typeof spaceOverride === "number" && Number.isFinite(spaceOverride))
      ? Math.max(0, Math.min(200, spaceOverride)) : null;
    const spaceFallback = (() => {
      let value = spaceOverrideMm !== null ? spaceOverrideMm
        : (spaceGlobal === "auto" ? (isFreeResponse ? 30 : 0) : spaceGlobal);
      if (isFreeResponse && value < spaceFloor) value = spaceFloor;
      return value;
    })();
    const spaceDisabled = printState.exporting || $("printDocument").value === "answers"
      || ($("printDocument").value === "combined" && $("printAnswerLayout").value === "inline");
    const spaceValue = window.ExamLayout && typeof window.ExamLayout.answerSpace === "function"
      ? window.ExamLayout.answerSpace(item.question_type, item.id, {
        answer_space: spaceGlobal,
        answer_space_overrides: spaceOverrideMm === null ? {} : { [item.id]: spaceOverrideMm },
        document: $("printDocument").value,
        answer_layout: $("printAnswerLayout").value
      })
      : spaceFallback;
    const spaceWrap = node("div", "print-space-wrap");
    const spaceRow = node("div", "print-space-row");
    const spaceLabel = node("label", "", "留白");
    spaceLabel.setAttribute("for", `print-space-${item.id}`);
    const spaceInput = node("input", "print-space-input");
    spaceInput.type = "number";
    spaceInput.id = `print-space-${item.id}`;
    spaceInput.min = "0";
    spaceInput.max = "200";
    spaceInput.step = "1";
    spaceInput.setAttribute("aria-label", `第 ${number} 题留白毫米数`);
    const spaceUnit = node("span", "print-space-unit", "毫米");
    spaceRow.append(spaceLabel, spaceInput, spaceUnit);
    const spacePresets = node("div", "print-space-presets");
    spacePresets.setAttribute("role", "group");
    spacePresets.setAttribute("aria-label", `第 ${number} 题留白快捷档位`);
    const spaceHint = node("p", "print-space-hint", "");
    const spaceFollowing = spaceOverrideMm === null;
    const applySpace = (millimetres) => {
      let value = Math.round(Number(millimetres));
      if (!Number.isFinite(value)) return;
      value = Math.max(0, Math.min(200, value));
      if (isFreeResponse && value < spaceFloor) value = spaceFloor;
      printState.answerSpaceOverrides[item.id] = value;
      markDraftDirty(); renderPrint(items);
    };
    const followSpace = () => {
      delete printState.answerSpaceOverrides[item.id];
      markDraftDirty(); renderPrint(items);
    };
    const followSpaceButton = node("button", "", "跟随");
    followSpaceButton.type = "button";
    followSpaceButton.title = "跟随全卷的留白设置";
    followSpaceButton.setAttribute("aria-label", `第 ${number} 题留白跟随全卷`);
    followSpaceButton.addEventListener("click", followSpace);
    spacePresets.append(followSpaceButton);
    const spaceButtons = [];
    [[0, "无"], [8, "8"], [12, "12"], [30, "30"], [60, "60"]].forEach(([value, text]) => {
      const button = node("button", "", text);
      button.type = "button";
      button.dataset.mm = String(value);
      button.setAttribute("aria-label", `第 ${number} 题留白 ${value} 毫米`);
      button.addEventListener("click", () => applySpace(value));
      spaceButtons.push(button);
      spacePresets.append(button);
    });
    spaceInput.value = String(spaceValue);
    spaceInput.disabled = spaceDisabled;
    followSpaceButton.disabled = spaceDisabled;
    followSpaceButton.setAttribute("aria-pressed", String(spaceFollowing));
    spaceButtons.forEach(button => {
      button.disabled = spaceDisabled;
      button.setAttribute("aria-pressed", String(!spaceFollowing && Number(button.dataset.mm) === spaceValue));
    });
    spaceHint.textContent = spaceDisabled ? "这份卷子不留答题空间。"
      : `${spaceFollowing ? "跟随全卷" : "本题单独设定"}：${spaceValue} 毫米。`;
    spaceInput.addEventListener("change", () => applySpace(spaceInput.value));
    spaceWrap.append(spaceRow, spacePresets, spaceHint);
    const pageBreak = node("button", "", printState.questionBreaks.includes(item.id) ? "取消另起页" : "另起一页");
    pageBreak.type = "button"; pageBreak.disabled = printState.exporting || item.id === printState.firstQuestion;
    pageBreak.setAttribute("aria-label", `第 ${number} 题另起一页`);
    pageBreak.setAttribute("aria-pressed", String(printState.questionBreaks.includes(item.id)));
    pageBreak.addEventListener("click", () => {
      printState.questionBreaks = printState.questionBreaks.includes(item.id) ? printState.questionBreaks.filter(id => id !== item.id) : [...printState.questionBreaks, item.id];
      markDraftDirty(); renderPrint(items);
    });
    const editAnswer = node("button", "", "答案解析"); editAnswer.type = "button";
    editAnswer.disabled = printState.exporting;
    editAnswer.setAttribute("aria-label", `第 ${number} 题编辑答案解析`);
    editAnswer.addEventListener("click", () => openAnswerEditor(printState.items.map(value => ({ ...value, exam_number: groupedQuestionNumber(value) })), { scope: "paper", focus: item.id }));
    actions.append(up, down, remove, optionLayout, spaceWrap, pageBreak, editAnswer);
    tools.append(actions);
    return tools;
  }

  // 1.13.3: 决定「调整」菜单往哪边展开，并把整张纸抬到其它纸之上。
  // 纸被 ExamLayout.scale() 套了 transform: scale()，自己就是一个层叠上下文，
  // 菜单的 z-index 出不来这张纸（详见 library.css 里 .exam-page.tools-open）。
  // 菜单原本只往下展开，题排在纸的下部就出纸、被后面那张纸整块盖死、点不动。
  // 量的时候只用 getBoundingClientRect：它给的是缩放后的值，同一坐标系可比；
  // offsetHeight 不受 transform 影响，拿来比会差一个缩放系数。
  function placePrintTools(tools) {
    const page = tools.closest(".exam-page");
    const actions = tools.querySelector(".print-question-actions");
    tools.classList.remove("opens-up");
    page?.classList.add("tools-open");
    if (!page || !actions) return;
    const paper = page.getBoundingClientRect();
    const limit = Math.min(paper.bottom, window.innerHeight);
    const down = actions.getBoundingClientRect();
    if (down.top >= Math.max(paper.top, 0) && down.bottom <= limit) return;
    // 下面放不下，试上面。
    tools.classList.add("opens-up");
    const up = actions.getBoundingClientRect();
    if (up.top >= Math.max(paper.top, 0) && up.bottom <= limit) return;
    // 两边都放不下：留纸内更多的那一边，别整个掉到纸外。
    const inPaperDown = Math.min(down.bottom, paper.bottom) - Math.max(down.top, paper.top);
    const inPaperUp = Math.min(up.bottom, paper.bottom) - Math.max(up.top, paper.top);
    if (inPaperDown > inPaperUp) tools.classList.remove("opens-up");
  }

  async function waitForPrintAssets() {
    let timer;
    try {
      const ready = Promise.all([
        document.fonts?.ready || Promise.resolve(),
        ...Array.from(ui.paper.querySelectorAll("img"), async (image) => {
          // Browsing uses lazy figures; offscreen questions must load before output.
          image.loading = "eager";
          // decode rejects for missing figures instead of exporting an incomplete paper.
          if (typeof image.decode === "function") await image.decode();
          else if (!image.complete) await new Promise((resolve, reject) => {
            image.addEventListener("load", resolve, { once: true });
            image.addEventListener("error", () => reject(new Error("试卷配图未能载入，请重试")), { once: true });
          });
          if (!image.naturalWidth) throw new Error("试卷配图未能载入，请重试");
        })
      ]);
      await Promise.race([ready, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("字体或配图仍未载入，请稍后重试")), 15000); })]);
    } catch (error) {
      throw new Error(error.message?.includes("字体") ? error.message : "试卷配图未能载入，请重试");
    } finally { clearTimeout(timer); }
  }

  function setExportBusy(busy) {
    if (busy) {
      printState.disabledControls = Array.from(ui.sheet.querySelectorAll(".print-options input, .print-options select, #closePrint, #clearBasket, #saveDraft, #saveDraftAs"))
        .map((control) => [control, control.disabled]);
      printState.disabledControls.forEach(([control]) => { control.disabled = true; });
    } else {
      (printState.disabledControls || []).forEach(([control, disabled]) => { control.disabled = disabled; });
      printState.disabledControls = [];
    }
    syncExportButtons();
  }

  // 导出的结果是一张留下来的卡片，不是闪一下就没的小字：说清文件叫什么、几道题、
  // 存在哪，而且能一键打开 —— 存到指定文件夹时后台会回一张凭据，前端以前校验完就扔了。
  function renderExportStatus({ text, path = "", tone = "", actions = [] }) {
    const status = $("printExportStatus");
    status.replaceChildren();
    status.className = `print-export-status no-print${tone ? ` is-${tone}` : ""}`;
    status.hidden = false;
    if (text) status.append(node("strong", "", text));
    if (path) status.append(node("span", "print-export-path", path));
    if (actions.length) {
      const row = node("div", "print-export-actions");
      for (const action of actions) row.append(action);
      status.append(row);
    }
  }

  function exportAction(label, title, run) {
    const button = node("button", "button button-small", label);
    button.type = "button"; button.title = title;
    button.addEventListener("click", async () => {
      button.disabled = true;
      try { await run(); }
      catch (error) { toast(error.message || "打不开这个位置", "error"); }
      finally { button.disabled = false; }
    });
    return button;
  }

  async function openExported(target, fileToken) {
    // 凭据是一次性的（后台 pop 掉），所以「打开文件」用它；「打开文件夹」不带凭据，
    // 走已保存的导出位置，可以反复点。
    // 1.13：这里原来调的是一个本文件里根本不存在的 api() —— 点一下抛 ReferenceError，
    // 弹出来的是英文的 "api is not defined"，看上去就是「没反应」。后端、凭据、
    // 一次性令牌全都是好的，断的只有这一环。本文件所有其它请求都是直接 fetch
    // 加那两个头，照着写。
    const body = fileToken ? { target, file_token: fileToken } : { target };
    const response = await fetch("/api/export-preferences/open", {
      method: "POST", headers: { "Content-Type": "application/json", "X-QB-Request": "1" },
      body: JSON.stringify(body) });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "打不开这个位置，请检查文件是否还在。");
    if (!result?.opened) throw new Error("这个位置打不开，请在文件夹里确认文件是否还在。");
  }

  async function exportPaper(format) {
    if (printState.exporting || state.draftSaving) return;
    if (!await checkMissingAnswers(format)) return;
    printState.exporting = true;
    setExportBusy(true);
    const status = $("printExportStatus");
    status.hidden = false;
    status.textContent = "正在检查选题、字体与配图…";
    try {
      // Recheck selected publication snapshots immediately before every output.
      await openPrint();
      if (printState.loading || printState.missing.length || !printState.items.length) throw new Error("选题尚未完整载入，请先处理未载入题目");
      if ((format === "split" || $("printDocument").value === "answers") && !printState.availableAnswers) throw new Error("这些题没有答案或解析，不能导出空答案卷");
      await waitForPrintAssets();
      await printState.layoutPromise;
      preparePrintLayout();
      // 带上预览量到的栏数：Word 照屏幕排，不再自己猜一遍。
      // 带上预览量到的图宽：选项里的图在屏幕上被栏宽收口过，Word 照这个宽度排。
      // 带上预览量到的表格位置：表在屏幕上的横向位置随题干长度变，Word 照这个位置摆。
      // 带上预览量到的留白分段：留白在页底会被切开，续页上还要打「第 N 题答题区（续）」，
      // Word 自己算不出该在哪儿切，只能照这个分段写。
      // 带上预览量到的整题同页名单：预览里整道在一页的题，Word 也不许拆成半道。
      const options = { ...currentPrintOptions(), option_columns: measuredOptionColumns(), measured_figure_widths: measuredFigureWidths(), measured_table_offsets: measuredTableOffsets(), measured_answer_splits: measuredAnswerSpaceSplits(), measured_whole_questions: measuredWholeQuestions() };
      if ((format === "print" || format === "pdf") && printState.layoutError) throw new Error(printState.layoutError);
      if ((format === "print" || format === "pdf") && printState.tooWide) throw new Error("有公式超出 A4 正文，请调整本次字号或导出 Word 继续排版");
      if (format === "print") {
        if (printState.tooWide) throw new Error("有公式超出 A4 正文，请调整本次字号或导出 Word 继续排版");
        status.textContent = "已准备好分页，正在打开打印窗口。";
        window.print();
      } else {
        if (typeof window.ExamExport?.download !== "function") throw new Error("导出组件未载入，请刷新页面后重试");
        status.textContent = format === "pdf" ? "正在生成 PDF 文件…" : "正在生成 Word 文件…";
        const result = await window.ExamExport.download(printState.items, { title: ui.printTitle.value.trim() || "练习", print_options: options, format,
          // 预览停在几页就报几页；后端排出来对不上就拒发，不让老师拿到不是他看过的那份。
          preview_page_count: Number(ui.paper.dataset.pageCount) || undefined,
          preview_device_pixel_ratio: window.devicePixelRatio || 1,
          solutions: solutions.fixedSelections(printState.solutions, printState.items.map(item => item.id)) });
        const count = result.question_count || printState.items.length;
        const warning = result.warning ? `；${result.warning}` : "";
        if (result.saved) {
          renderExportStatus({
            text: `已导出 ${count} 道题${warning}`, path: result.path,
            actions: [
              exportAction("打开文件", `用默认程序打开 ${result.filename}`, () => openExported("launch", result.file_token)),
              exportAction("打开文件夹", "打开导出文件夹并选中该文件", () => openExported("file", result.file_token).catch(() => openExported("directory")))
            ]
          });
          toast("文件已保存到设置的文件夹", "success");
        } else {
          // 没配导出目录时文件走浏览器下载，页面确实不知道它落到哪儿 ——
          // 不编一个路径，只说清文件名，并把设置入口给出来。
          const link = node("a", "button button-small link-button", "设置导出位置");
          link.href = "/settings#display";
          renderExportStatus({ text: `已下载 ${count} 道题：${result.filename}${warning}`, actions: [link] });
          ui.sheet.scrollTo?.({ top: 0 });
          toast(`${format === "pdf" ? "PDF" : "Word"} 文件已下载`, "success");
        }
        if (result.warning) status.append(document.createTextNode(`　${result.warning}`));
      }
    } catch (error) {
      renderExportStatus({ text: error.message || "导出失败，请重试", tone: "error" });
      toast(error.message || "导出失败，请重试", "error");
    } finally {
      printState.exporting = false;
      setExportBusy(false);
      renderPrint(printState.items);
    }
  }

  function closePrint() {
    if (printState.exporting || state.draftSaving) { toast("请等待当前保存或导出完成", "error"); return; }
    ++printState.token;
    ++printState.layoutToken;
    printState.layoutPending = false;
    if (ui.sheet.open) ui.sheet.close();
    ui.sheet.hidden = true;
    document.body.classList.remove("printing");
    const target = printState.returnFocus;
    (target?.isConnected && !target.hidden ? target : ui.search).focus({ preventScroll: true });
  }

  let libraryNavigationPending = false, draftLeaveApproved = false;
  async function leaveLibraryFor(url) {
    if (libraryNavigationPending) return false;
    libraryNavigationPending = true;
    try {
      if (state.draftSaving || printState.exporting) { toast("请等待当前保存或导出完成", "error"); return false; }
      if (hasUnsavedDraft()) {
        const snapshot = draftSignature();
        if (!await confirmDialog({ title: "组卷还没保存", text: "本次组卷的设置或选题改动还没保存为草稿。离开后这些改动不会用于出卷；试题篮、题库和已保存的草稿保留。", ok: "放弃组卷并离开", danger: true, focusCancel: true })) return false;
        if (snapshot !== draftSignature()) { toast("组卷又有新改动，请先保存或重新确认离开", "error"); return false; }
      }
      if (state.draftSaving || printState.exporting) { toast("请等待当前保存或导出完成", "error"); return false; }
      // Bypass only this confirmed navigation's draft warning. Do not clear
      // the draft or disable other editors' genuine beforeunload protection.
      draftLeaveApproved = true;
      try { window.location.assign(url); }
      catch (error) { draftLeaveApproved = false; throw error; }
      return true;
    } finally { libraryNavigationPending = false; }
  }

  function handleLibraryNavigation(event) {
    const link = event.target.closest?.("a[href]");
    if (!link || event.defaultPrevented || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey
      || link.hasAttribute("download") || (link.target && link.target !== "_self")) return;
    const url = new URL(link.href, window.location.href), here = new URL(window.location.href);
    if (url.origin !== here.origin) return;
    if (link.closest(".topnav") && link.getAttribute("aria-current") === "page" && url.pathname === here.pathname) { event.preventDefault(); return; }
    if (url.pathname === here.pathname && url.search === here.search && url.hash) return;
    if (!["/", "/library", "/settings"].includes(url.pathname) || (!hasUnsavedDraft() && !state.draftSaving && !printState.exporting)) return;
    event.preventDefault();
    void leaveLibraryFor(url.href);
  }

  function protectLibraryBeforeUnload(event) {
    if (draftLeaveApproved) { draftLeaveApproved = false; if (!state.draftSaving && !printState.exporting) return; }
    if (!hasUnsavedDraft() && !state.draftSaving && !printState.exporting) return;
    event.preventDefault(); event.returnValue = "";
  }

  // ---------------------------------------------------------------- 事件

  let searchTimer = null;
  // 中文输入法：拼音还没上屏时也会触发 input。那会儿就拿拼音去搜，
  // 用户会先看到一次「0 条结果」，地址栏里还会留下 ?q=拼音 的脏链接
  // （复制发给别人，别人搜的是拼音）。项目里另一个搜索框（标签管理器）
  // 早就是这个标准写法，这里跟它对齐。
  let searchComposing = false;
  const scheduleSearch = () => {
    window.clearTimeout(searchTimer);
    searchTimer = window.setTimeout(() => { state.q = ui.search.value; syncUrl(); load(); }, 250);
  };
  ui.search.value = state.q;
  ui.search.addEventListener("compositionstart", () => { searchComposing = true; });
  ui.search.addEventListener("compositionend", () => {
    searchComposing = false;
    scheduleSearch();   // 有些浏览器上屏后不再派发 input，这里兜底
  });
  ui.search.addEventListener("input", (event) => {
    if (searchComposing || event.isComposing) return;
    scheduleSearch();
  });
  ui.source.addEventListener("change", () => { state.document = ui.source.value; syncUrl(); load(); });
  $("sortSelect").addEventListener("change", () => { state.sort = $("sortSelect").value; syncUrl(); load(); });
  // 篮的入口就是右边缘那条把手，导航抽屉（☰）里不再有试题篮：☰ 留给导航和工具。
  $("basketHandle").addEventListener("click", () => setBasketPanel(!state.basketVisible));
  $("allQuestionsButton").addEventListener("click", () => { state.view = "all"; render(); });
  $("basketViewButton").addEventListener("click", async () => { state.view = "selected"; render(); await refreshBasket({ force: true }); });
  $("selectVisible").addEventListener("change", () => {    visibleItems().forEach((item) => { if ($("selectVisible").checked) state.selected.add(item.id); else state.selected.delete(item.id); });
    render();
  });
  // 1.25.31：「选中全部 N 道」——按当前筛选去后端只取编号，一次勾上（最多 500 道，
  // 和试题篮的上限一致；不弹任何确认，勾选本身不改任何东西，取消是「取消勾选」）。
  $("selectAllFiltered").addEventListener("click", async () => {
    const button = $("selectAllFiltered");
    const query = libraryQuery(state, { limit: 1, offset: 0 });
    query.delete("limit"); query.delete("offset");
    query.set("ids_only", "1");
    button.disabled = true;
    try {
      const response = await fetch(`/api/library?${query}`, { cache: "no-store" });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || "读取题库失败");
      const ids = body.ids || [];
      ids.slice(0, 500).forEach((id) => state.selected.add(id));
      if (ids.length > 500) toast(`一次最多勾选 500 道，已勾上前 500 道。`, "");
      render();
    } catch (error) {
      toast(problemText(error), "error");
    } finally { button.disabled = false; }
  });
  $("clearSelection").addEventListener("click", () => { state.selected.clear(); render(); });
  $("withdrawSelected").addEventListener("click", () => withdrawSelected());
  $("generateSelectedTags").addEventListener("click", () => queueJobs("tags", { ids: [...state.selected] }));
  $("generateSelectedAnswers").addEventListener("click", () => queueJobs("answer", { ids: [...state.selected] }));
  $("addSelected").addEventListener("click", () => {
    if (new Set([...state.basket, ...state.selected]).size > 500) { toast("试题篮最多放 500 题，请先保存一份组卷", "error"); return; }
    state.basket = workspace.uniqueIds([...state.basket, ...state.selected]);
    state.selected.clear();
    saveBasket();
    render();
    toast(`试题篮共 ${state.basket.length} 题`, "success");
  });
  $("clearBasketPanel").addEventListener("click", async () => {
    if (!await confirmDialog({ title: "清空试题篮？", text: "只清空当前选题。题库和已保存的组卷草稿都保留。", ok: "清空试题篮" })) return;
    state.basket = []; saveBasket(); render();
  });
  $("closeQuestion").addEventListener("click", () => $("questionDialog").close());
  $("questionDialog").addEventListener("close", () => {
    const target = state.questionReturnFocus;
    if (target?.isConnected) target.focus({ preventScroll: true });
    else {
      const card = document.getElementById(`q-${state.questionReturnId}`);
      const button = card?.querySelector(".library-full-button");
      (button || ui.search).focus({ preventScroll: true });
    }
  });
  // 1.25.29：快捷键不再在抽屉里单独摆一颗按钮 —— 设置 → 帮助里有，题库页按「?」
  // 也能打开。同一个东西三个入口，抽屉里那颗反而像是「另一个页面」。
  $("openDrafts").addEventListener("click", openDrafts);
  $("closeDrafts").addEventListener("click", () => $("draftsDialog").close());
  $("saveDraft").addEventListener("click", () => saveDraft());
  $("saveDraftAs").addEventListener("click", () => saveDraft({ copy: true }));
  document.addEventListener("library-ai-settings-saved", () => load({ quiet: true }));
  // 关掉「公式横向查看提示」之后，已经开着的卷子要立刻把那句话收掉。
  document.addEventListener("qb:hint-dismissed", (event) => {
    if (event?.detail?.category === "reading-overflow" && ui.sheet.open) updateOverflowHints();
  });
  ui.more.addEventListener("click", () => load({ append: true }));
  // 1.25.31：滚到底自动接着加载。800 道题原来要点 19 次「加载更多」，每次 0.3 秒，
  // 一路点下来像卡住。提前一屏就开始取，按钮留着兜底（老浏览器没有观察器时照旧）。
  if ("IntersectionObserver" in window) {
    new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting) && !ui.more.hidden && !state.loading) {
        load({ append: true });
      }
    }, { rootMargin: "600px 0px" }).observe(ui.more);
  }
  $("backToTop").addEventListener("click", () => window.scrollTo({ top: 0, behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" }));
  ui.basketButton.addEventListener("click", openPrint);
  $("printButton").addEventListener("click", () => exportPaper("print"));
  $("exportWord").addEventListener("click", () => exportPaper("docx"));
  $("exportPdf").addEventListener("click", () => exportPaper("pdf"));
  $("exportSplit").addEventListener("click", () => exportPaper("split"));
  $("managePrintAnswers").addEventListener("click", () => openAnswerEditor(printState.items.map(item => ({ ...item, exam_number: groupedQuestionNumber(item) })), { scope: "paper" }));
  $("printIndividualQuestion").addEventListener("change", syncIndividualControls);
  $("printIndividualOption").addEventListener("change", () => {
    const id = $("printIndividualQuestion").value, value = $("printIndividualOption").value;
    if (value) printState.optionOverrides[id] = value; else delete printState.optionOverrides[id];
    markDraftDirty(); renderPrint(printState.items);
  });
  $("printIndividualSpace").addEventListener("change", () => {
    const id = $("printIndividualQuestion").value;
    const millimetres = normalizePrintSpace($("printIndividualSpace").value);
    if (millimetres === null) delete printState.answerSpaceOverrides[id];
    else printState.answerSpaceOverrides[id] = millimetres;
    markDraftDirty(); renderPrint(printState.items);
  });
  $("printIndividualSpaceFollow").addEventListener("click", () => {
    const id = $("printIndividualQuestion").value;
    delete printState.answerSpaceOverrides[id];
    $("printIndividualSpace").value = "";
    markDraftDirty(); renderPrint(printState.items);
  });
  $("printIndividualBreak").addEventListener("change", () => {
    const id = $("printIndividualQuestion").value;
    printState.questionBreaks = $("printIndividualBreak").checked ? [...new Set([...printState.questionBreaks, id])] : printState.questionBreaks.filter(value => value !== id);
    markDraftDirty(); renderPrint(printState.items);
  });
  function without(setting, key) {
    const rest = { ...setting };
    delete rest[key];
    return rest;
  }
  $("printFigureAlign").addEventListener("change", () => {
    const id = $("printIndividualQuestion").value, align = $("printFigureAlign").value;
    changeFigureOverride(id, setting => (align ? { ...setting, align } : without(setting, "align")));
  });
  $("printFigureLayout")?.addEventListener("change", () => {
    const id = $("printIndividualQuestion").value, layout = $("printFigureLayout").value;
    changeFigureOverride(id, setting => {
      if (!layout) return without(setting, "layout");
      const next = { ...setting, layout };
      if (layout === "left" || layout === "right") delete next.same_row;
      return next;
    });
  });
  $("printFigureAnchor")?.addEventListener("change", () => {
    const id = $("printIndividualQuestion").value;
    const value = $("printFigureAnchor").value;
    changeFigureOverride(id, setting => (value === PRINT_FIGURE_INHERIT ? without(setting, "anchor") : { ...setting, anchor: value }));
  });
  $("printFigureRowMode")?.addEventListener("click", (event) => {
    const btn = event.target.closest("button[data-row-mode]");
    if (!btn || btn.disabled) return;
    const id = $("printIndividualQuestion").value;
    const mode = btn.dataset.rowMode;
    changeFigureOverride(id, setting => {
      if (mode === "inherit") return without(setting, "same_row");
      return { ...setting, same_row: mode === "row" };
    });
  });
  $("printFigureResetAll")?.addEventListener("click", () => {
    const id = $("printIndividualQuestion").value;
    if (!id) return;
    changeFigureOverride(id, () => ({}));
  });
  $("printFigureList").addEventListener("input", (event) => {
    const slider = event.target.closest(".print-figure-slider");
    if (!slider) return;
    // 拖的过程中只把旁边的毫米数跟上去。每一格都重排整张卷子的话，预览会一直闪，
    // 老师根本看不清自己拖到了哪儿；松手（change）才真的重排。
    const size = slider.parentElement.querySelector(".print-figure-mm");
    if (size && document.activeElement !== size) size.value = slider.value;
  });
  $("printFigureList").addEventListener("change", (event) => {
    const id = $("printIndividualQuestion").value;
    const slider = event.target.closest(".print-figure-slider");
    const size = event.target.closest(".print-figure-mm");
    const breaker = event.target.closest(".print-figure-break-box");
    if (slider) {
      const index = slider.dataset.figureIndex;
      changeFigureOverride(id, setting => ({ ...setting, width: { ...(setting.width || {}), [index]: Number(slider.value) } }));
    } else if (size) {
      const index = size.dataset.figureIndex, millimetres = Number(size.value);
      // 填了 0、填了 300、填成「宽一点」都不猜他要什么：退回这张图现在的样子，
      // 并在鼠标停上来的时候说明能填多少。
      if (!Number.isFinite(millimetres) || millimetres < FIGURE_WIDTH_MIN || millimetres > FIGURE_WIDTH_MAX) {
        size.value = printState.figureOverrides[id]?.width?.[index] ?? "";
        size.title = `请填 ${FIGURE_WIDTH_MIN}–${FIGURE_WIDTH_MAX} 之间的毫米数：太小图就没了，再大也超不过一张 A4 的正文宽度。`;
        return;
      }
      changeFigureOverride(id, setting => ({ ...setting, width: { ...(setting.width || {}), [index]: millimetres } }));
    } else if (breaker) {
      const index = Number(breaker.dataset.figureBreak);
      changeFigureOverride(id, (setting) => {
        const breaks = new Set(setting.breaks || []);
        if (breaker.checked) breaks.add(index); else breaks.delete(index);
        const kept = [...breaks].sort((a, b) => a - b);
        return kept.length ? { ...without(setting, "breaks"), breaks: kept } : without(setting, "breaks");
      });
    }
  });
  $("printFigureList").addEventListener("click", (event) => {
    const reset = event.target.closest(".print-figure-reset");
    if (!reset) return;
    const id = $("printIndividualQuestion").value, index = reset.dataset.figureReset;
    changeFigureOverride(id, (setting) => {
      const width = { ...(setting.width || {}) };
      delete width[index];
      return Object.keys(width).length ? { ...setting, width } : without(setting, "width");
    });
  });
  $("closePrint").addEventListener("click", closePrint);
  $("clearBasket").addEventListener("click", () => { state.basket = []; saveBasket(); closePrint(); render(); });
  let printTitleTimer;
  ui.printTitle.addEventListener("input", () => { markDraftDirty(); savePaperContext(); clearTimeout(printTitleTimer); printTitleTimer = setTimeout(() => renderPrint(printState.items), 160); });
  ui.printAnswers.addEventListener("change", () => { $("printDocument").value = ui.printAnswers.checked ? "combined" : "questions"; markDraftDirty(); savePaperContext(); renderPrint(printState.items); });
  [$("printDocument"), $("printAnswerLayout"), $("printPagination"), $("printOptionLayout"), $("printFontSize"), $("printAnswerSpace"), $("printStudentInfo"), ui.printOrigin, ui.printAi].forEach((control) => {
    control.addEventListener("change", () => { markDraftDirty(); savePaperContext(); $("printExportStatus").hidden = true; renderPrint(printState.items); });
  });
  ui.sheet.addEventListener("cancel", (event) => { event.preventDefault(); closePrint(); });
  ui.sheet.addEventListener("keydown", (event) => {
    if (event.key !== "Tab") return;
    const controls = Array.from(ui.sheet.querySelectorAll('button:not(:disabled), input:not(:disabled), select:not(:disabled), a[href], [tabindex="0"]'))
      .filter((element) => element.getClientRects().length && !element.closest("[hidden]"));
    const first = controls[0], last = controls[controls.length - 1];
    if (!first) { event.preventDefault(); return; }
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
  });
  // 缩放系数变了，同一页里「下面放不放得下」的答案也会变，展开着的菜单要重新定位。
  const rescalePrintPaper = () => {
    if (!ui.sheet.open) return;
    window.ExamLayout?.scale(ui.paper);
    ui.paper.querySelectorAll(".print-question-tools[open]").forEach(placePrintTools);
  };
  window.addEventListener("resize", rescalePrintPaper);
  $("printSettings").addEventListener("toggle", () => requestAnimationFrame(rescalePrintPaper));
  window.addEventListener("beforeunload", protectLibraryBeforeUnload);
  document.addEventListener("click", handleLibraryNavigation);
  ui.tagSelect.addEventListener("change", () => {
    const ids = selectedTagIds().join(",");
    state.tag = ""; state.tagAll = state.tagAny = state.tagNot = "";
    if (state.tagMode === "not") state.tagNot = ids;
    else if (state.tagMode === "any") state.tagAny = ids;
    else state.tagAll = ids;
    syncUrl(); load();
  });
  $("tagMatchMode")?.addEventListener("change", () => {
    const selected = selectedTagIds().join(",");
    state.tagMode = $("tagMatchMode").value; state.tag = ""; state.tagAll = state.tagAny = state.tagNot = "";
    if (state.tagMode === "not") state.tagNot = selected; else if (state.tagMode === "any") state.tagAny = selected; else state.tagAll = selected;
    syncUrl(); load();
  });
  $("saveTagFilter")?.addEventListener("click", () => {
    const filter = currentTagFilter();
    if (!filter.legacy && !filter.all && !filter.any && !filter.not) {
      toast("先在「标签」里勾一个标签，再存。", "error");
      return;
    }
    // 起的名字只在本机用，说明把它能记住的范围写清楚：只存标签和关系。
    const name = window.prompt("给这组标签起个名字（例如「期中高频」）：", "");
    if (!name || !name.trim()) return;
    const saved = savedTagFilters().filter((item) => item.name !== name.trim()); saved.push({ name: name.trim(), filter: filter });
    try { localStorage.setItem("qb-library-saved-tag-filters", JSON.stringify(saved.slice(-30))); renderSavedTagFilters(); toast(`已记住「${name.trim()}」，以后在「已保存的」里选它。`, "success"); }
    catch (_) { toast("没能记住。关掉题有据重新打开再试一次。", "error"); }
  });
  $("tagSavedFilterSelect")?.addEventListener("change", () => {
    const index = Number($("tagSavedFilterSelect").value), saved = savedTagFilters();
    if (Number.isInteger(index) && saved[index]) applySavedTagFilter(saved[index].filter);
    $("deleteTagFilter").disabled = !$("tagSavedFilterSelect").value;
  });
  $("deleteTagFilter")?.addEventListener("click", () => {
    const index = Number($("tagSavedFilterSelect").value), saved = savedTagFilters();
    if (!Number.isInteger(index) || !saved[index]) return;
    saved.splice(index, 1); localStorage.setItem("qb-library-saved-tag-filters", JSON.stringify(saved)); renderSavedTagFilters();
  });
  ui.sourceDialog.addEventListener("click", (event) => {
    if (event.target === ui.sourceDialog || event.target.closest("[data-close]")) ui.sourceDialog.close();
  });
  ui.sourceDialog.addEventListener("close", () => { ++sourceState.token; stopSourcePan(); });
  ui.sourceQuestion.addEventListener("click", () => { sourceState.mode = "question"; sourceState.zoom = 1; renderSource(); });
  ui.sourceWholePage.addEventListener("click", () => { sourceState.mode = "page"; sourceState.zoom = 1; renderSource(); });
  ui.sourceZoomOut.addEventListener("click", () => zoomSource(sourceState.zoom - 0.5));
  ui.sourceZoomIn.addEventListener("click", () => zoomSource(sourceState.zoom + 0.5));
  ui.sourceFit.addEventListener("click", fitSourceWindow);
  ui.sourcePages.addEventListener("wheel", (event) => {
    if (!event.ctrlKey) return;
    event.preventDefault();
    if (!event.deltaY) return;
    const delta = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? ui.sourcePages.clientHeight : 1);
    zoomSource(sourceState.zoom * Math.exp(-Math.max(-240, Math.min(240, delta)) * 0.002), event.clientX, event.clientY);
  }, { passive: false });
  ui.sourcePages.addEventListener("pointerdown", (event) => {
    if (event.button !== 0 || event.pointerType !== "mouse" || event.altKey || !sourceReady()) return;
    if (event.target.closest("a, button, input, textarea, select, summary, label")) return;
    const rect = ui.sourcePages.getBoundingClientRect();
    if (event.clientX >= rect.left + ui.sourcePages.clientWidth || event.clientY >= rect.top + ui.sourcePages.clientHeight) return;
    event.preventDefault();
    stopSourcePan();
    sourcePan = { pointerId: event.pointerId, x: event.clientX, y: event.clientY,
      left: ui.sourcePages.scrollLeft, top: ui.sourcePages.scrollTop };
    ui.sourcePages.setPointerCapture(event.pointerId);
    ui.sourcePages.classList.add("panning");
  });
  ui.sourcePages.addEventListener("pointermove", (event) => {
    if (!sourcePan || event.pointerId !== sourcePan.pointerId) return;
    if (!(event.buttons & 1)) { stopSourcePan(); return; }
    ui.sourcePages.scrollLeft = sourcePan.left - (event.clientX - sourcePan.x);
    ui.sourcePages.scrollTop = sourcePan.top - (event.clientY - sourcePan.y);
  });
  ["pointerup", "pointercancel", "lostpointercapture"].forEach((type) => ui.sourcePages.addEventListener(type, stopSourcePan));
  ui.sourcePages.addEventListener("dragstart", (event) => event.preventDefault());
  window.addEventListener("blur", stopSourcePan);
  $("confirmDialog").addEventListener("click", (event) => {
    if (event.target === $("confirmDialog")) $("confirmDialog").close();
  });
  // 查找与筛选在左侧栏，窄屏（≤979px）改成右侧浮层。触发按钮在顶栏右端，
  // 和左端的导航抽屉分开，两个面板不会同时开着。
  const railToggle = $("libraryFilterToggle");
  const railScrim = $("libraryRailScrim");
  const setRail = (open) => {
    if (open) {
      window.QBSiteDrawer?.close?.();
      // 窄屏上侧栏是浮层，专注模式把它 display:none 掉了。要不然「宽屏进了专注、
      // 再把窗口拖窄」会卡在一个既看不见也打不开的侧栏上。
      if (document.body.classList.contains("library-focus-mode")) focusToggle?.set(false);
      // 窄屏上右侧已经有筛选浮层了，篮抽屉要让位：两个浮层不同时开。
      if (document.body.classList.contains("library-basket-open")) setBasketPanel(false);
      if (document.body.classList.contains("library-inspector-open")) setInspectorOpen(false);
    }
    document.body.classList.toggle("rail-open", open);
    railScrim.hidden = !open;
    railToggle.setAttribute("aria-expanded", String(open));
    if (open) ui.search?.focus({ preventScroll: true });
  };
  railToggle.addEventListener("click", () => setRail(!document.body.classList.contains("rail-open")));
  railScrim.addEventListener("click", () => setRail(false));
  $("inspectorToggle").addEventListener("click", () => setInspectorOpen(window.matchMedia("(max-width: 979px)").matches
    ? !document.body.classList.contains("library-inspector-open") : document.body.classList.contains("library-inspector-collapsed")));
  $("closeInspector").addEventListener("click", () => setInspectorOpen(false));
  // 1.26.39：面板里那颗按钮的说法从话术表里取，页面上的字和悬停说明不会各说一套。
  const closeInspectorButton = $("closeInspector");
  if (closeInspectorButton) {
    closeInspectorButton.textContent = W.INSPECTOR.expanded.label;
    closeInspectorButton.title = W.INSPECTOR.expanded.hint;
  }
  initLocateQuestion();
  $("inspectorScrim").addEventListener("click", () => setInspectorOpen(false));
  document.addEventListener("keydown", trapInspectorFocus);
  window.matchMedia("(max-width: 979px)").addEventListener("change", () => {
    document.body.classList.remove("library-inspector-open"); $("inspectorScrim").hidden = true;
    markInspectorToggle(!window.matchMedia("(max-width: 979px)").matches && !document.body.classList.contains("library-inspector-collapsed"));
    syncInspectorInert();
  });
  syncInspectorInert();
  $("libraryTagManager").addEventListener("click", openTagManager);
  $("editSelectedTags").addEventListener("click", () => openTagEditor(null));
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || !document.body.classList.contains("rail-open")) return;
    // 和抽屉同一规矩：原生 <dialog> 在 top layer，永远盖住侧栏，Esc 先让给它。
    if (document.querySelector("dialog[open]")) return;
    event.preventDefault();
    setRail(false);
    railToggle.focus({ preventScroll: true });
  });
  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || !document.body.classList.contains("library-inspector-open") || document.querySelector("dialog[open]")) return;
    event.preventDefault();
    setInspectorOpen(false);
    ui.inspectorToggle?.focus({ preventScroll: true });
  });
  // #91: 注册正式题库标签撤销适配器，统一走 window.Undo 全站 capture 阶段 Ctrl+Z 入口，不再单独监听 keydown。
  if (window.Undo && typeof window.Undo.scope === "function") {
    const libUndo = window.Undo.scope("library-inspector");
    libUndo.registerAdapter({
      priority: 10,
      isActive: () => !document.querySelector("dialog[open]"),
      canUndo: () => {
        const item = state.catalog.get(state.inspectorId);
        return Boolean(item && !inlineTagLocks.has(item.id) && inlineTagStates.get(item.id)?.operationId);
      },
      canRedo: () => false,
      peekUndoLabel: () => "标签改动",
      onEmpty: (dir) => {
        const item = state.catalog.get(state.inspectorId);
        if (!item) return;
        if (inlineTagLocks.has(item.id)) { toast("上一步操作还没落地，稍等再撤销。", "info"); return; }
        if (dir === "redo") {
          toast("回题库用「＋ 添加标签」旁边的撤销按钮，或在标签管理里看操作记录。", "info");
        } else {
          toast("当前题目最近没有可撤销的标签操作。", "info");
        }
      },
      undo: () => {
        const item = state.catalog.get(state.inspectorId);
        if (!item || inlineTagLocks.has(item.id)) return false;
        const saved = inlineTagStates.get(item.id);
        if (!saved?.operationId) return false;
        return undoInlineTag(item);
      },
    });
    window.Undo.activeScope = "library-inspector";
  }
  // 1.25.29：快捷键不再在抽屉里单独摆一颗按钮 —— 设置 → 帮助里有，这一页按「?」
  // 也能打开。同一个东西三个入口，抽屉里那颗反而像是「另一个页面」。
  // 原来这里常驻两条提示条（题库快捷键、打印快捷键）外加一个「恢复操作提示」按钮。
  // 三样加起来是横在题目上方的一整条，眼睛得先扫过它才看得到题。提示内容都在
  // 设置里那一栏（快捷键按钮 / ? 键），这页不再挂常驻提示，也不再需要「恢复」——
  // 没有被这里关掉的东西，就没有东西要恢复。
  document.addEventListener("keydown", (event) => {
    const editable = 'input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"]';
    if (tagManagerDialog?.open) return;
    const ordinary = !event.defaultPrevented && !event.isComposing && event.keyCode !== 229 && !event.ctrlKey && !event.metaKey && !event.altKey && !event.repeat
      && !event.target?.closest?.(editable) && !document.activeElement?.closest?.(editable);
    if (ordinary && !event.shiftKey && event.key === "/" && ui.sheet.hidden && document.activeElement !== ui.search && !document.querySelector("dialog[open]") && !ui.search.disabled) {
      event.preventDefault();
      ui.search.focus();
    }
    if (ordinary && event.key === "?" && ui.sheet.hidden && !document.querySelector("dialog[open]")) {
      event.preventDefault(); window.QBShortcutHelp?.open("library");
    }
    // 1.26.33：题库里按 C —— 把当前选中这道题带到原卷上框选识别，读完直接进剪贴板。
    // 那边是原卷画布，题库这边没有画布，所以是带着这道题跳过去，不是就地框。
    if (ordinary && event.key.toLowerCase() === "c" && ui.sheet.hidden && !document.querySelector("dialog[open]")) {
      const current = state.inspectorId ? state.catalog.get(state.inspectorId) : null;
      if (!current) { event.preventDefault(); toast("先选中一道题，再按 C 就能在原卷上框选识别。", "error"); }
      else if (!current.document_id || !current.draft_id) {
        event.preventDefault();
        toast("这道题没有对应的题卡，先到录入终审里打开它，再按 C 框选识别。", "error");
      } else {
        event.preventDefault();
        window.location.href = draftLink(current, "&read=clipboard");
      }
    }
    // 1.25.8：题库页按空格打开当前选中题的全屏看题。以前这一页只认「/」和「?」，
    // 空格什么也不做 —— 按下去像软件没反应。焦点在按钮或折叠上时，空格仍然是
    // 「按一下就执行」，不能让路；一道题也没选中时也不拦，那时空格照旧往下翻页。
    if (ordinary && !event.shiftKey && (event.key === " " || event.code === "Space")
        && ui.sheet.hidden && !document.querySelector("dialog[open]")) {
      const current = state.inspectorId ? state.catalog.get(state.inspectorId) : null;
      if (current && !event.target?.closest?.("button, a[href], summary, [role='button']")) {
        event.preventDefault();
        openQuestionViewer(current, document.getElementById(`q-${current.id}`)?.querySelector(".library-full-button"));
      }
    }
    handlePrintEscape(event);
  });

  // ---------------------------------------------------------------- 教材目录
  // 1.25.58：目录长在题库里。左栏就是教材目录（章 → 节 → 知识点），每个节点写
  // 这一层有几道题；点一章直接看这一章的题（含子标签）。标签管理退回去只做编辑。
  const directory = { panel: null, loading: false, tags: [], open: new Set(), showAll: new Set(), error: "", kind: "knowledge", stage: "all" };
  const DIRECTORY_KINDS = { knowledge: "知识点", method: "解题方法", custom: "自定义" };

  function directoryChildren(tag) {
    const id = String(tag.id);
    // 1.26.27：子节点不再限同一类 —— 老师把解题方法挂在知识点下面，目录里要看得见。
    return directory.tags.filter(child => (child.parent_ids || []).some(parent => String(parent) === id))
      .sort((a, b) => String(a.name).localeCompare(String(b.name), "zh-CN"));
  }

  function directoryCount(tag) {
    // 1.25.63：数字跟着当前筛选走。题库接口返回的标签计数已经算过来源、题型这些条件
    // （只是不算标签本身），目录直接用它 —— 筛了来源再看目录，数字和右边列表对得上。
    // 这份计数是一张列表（只在有题的标签上出现），目录里的每个节点都去里面找自己的那道数；
    // 载入之前先退回到目录目录里记的全库数字。
    const facets = state.facets?.tags;
    if (Array.isArray(facets) && facets.length) {
      const hit = facets.find(item => String(item.id) === String(tag.id));
      return hit ? Number(hit.subtree_count) || 0 : 0;
    }
    return Number(tag.subtree_count) || Number(tag.count) || 0;
  }

  // 1.25.93：颜色只算一次 —— 规则搬到共享的 library-workspace.js 了（标签管理页在另一个
  // 文件里，也得用同一套）。这里保留两个名字给目录用，实质都转给 workspace.tagColor。
  // 1.25.64 定的规则没变：自己设的 → 同型祖先 → 按类型/学段从调色板取。
  // 变的是**谁在用**这条规则：1.25.93 之前只有教材目录真算了，标签管理、标签选择
  // 窗口、题目详情、题卡各自只看「这颗标签自己有没有设颜色」—— 而老师的标签几乎都
  // 没设过颜色（302 个里只有 17 个章设了），于是同一个标签在五个地方是五种颜色。
  function directoryStageOf(tag) { return workspace.tagStageOf(tag); }
  function directoryColor(tag) { return workspace.tagColor(tag, directory.tags); }

  function directorySelected() { return String(state.tagAny || ""); }

  function directoryEnsure() {
    if (directory.panel) return directory.panel;
    const workspace = document.querySelector(".library-workspace");
    const panel = node("aside", "library-directory");
    panel.id = "libraryDirectory";
    panel.setAttribute("aria-label", "教材目录");
    panel.hidden = true;
    workspace.prepend(panel);
    // 1.25.87：右边缘加一根细拖拽手柄 —— 老师把目录拽宽一点，长名字（"三角形的三边关系"）
    // 就能完整显示，不用反复折子标签。
    const handle = node("span", "library-directory-resize");
    handle.setAttribute("role", "separator");
    handle.setAttribute("aria-orientation", "vertical");
    handle.setAttribute("aria-label", "拖动调整目录宽度");
    handle.tabIndex = 0;
    panel.append(handle);
    directory.panel = panel;
    directory.resizeHandle = handle;
    applyDirectoryWidth();
    attachDirectoryResize(handle);
    return panel;
  }
  // 1.25.71：开关的点击事件一开始就挂上，不等首次打开。原先写在 directoryEnsure 里，
  // 上一次关掉后 localStorage 是 "0"，不会自动打开，监听也就没绑上，再点没反应。
  // 这里绑在初始化末尾 —— 在「if (state.document)...」之后，测试片段会忽略它。

  async function directoryToggle(force) {
    const panel = directoryEnsure();
    const open = typeof force === "boolean" ? force : !document.body.classList.contains("library-directory-open");
    document.body.classList.toggle("library-directory-open", open);
    panel.hidden = !open;
    $("libraryDirectoryToggle")?.setAttribute("aria-expanded", String(open));
    try { localStorage.setItem("qb-library-directory", open ? "1" : "0"); } catch (_) { /* 记不住也没关系 */ }
    if (!open) return;
    if (!directory.tags.length) await directoryLoad();
    // 1.25.72 之前默认把"真有题目"的章都展开 —— 老师看到的是一长串"还有 X 个没用到的"刷下来。
    // 1.25.83：再退一步 —— 默认就只展开"当前筛的那一章"（包括它的祖先），目录里剩下的
    // 都折成 ▸。老师想看哪一章自己点；清空筛选、关掉目录、下次再进来时不会又被展开一大排。
    // 展开到当前筛的那一层，免得「明明筛着函数，目录里却找不到它」。
    if (state.tagAny) directoryOpenPath(String(state.tagAny));
    directoryRender();
  }

  async function directoryLoad() {
    directory.loading = true; directory.error = "";
    directoryRender();
    try {
      // 目录面板和全局缓存用的是同一份数据 —— 走 loadTagCatalogue，
      // 别自己再发一次请求（并发时会和白等的一遍撞上）。
      const body = await loadTagCatalogue();
      directory.tags = (body.tags || []).filter(tag => tag.active !== false);
    } catch (error) {
      directory.error = error.message || "目录暂时无法载入。";
    } finally {
      directory.loading = false;
    }
  }

  function directoryOpenPath(id) {
    const byId = new Map(directory.tags.map(tag => [String(tag.id), tag]));
    const walk = (tag, seen) => {
      if (!tag) return;
      directory.open.add(String(tag.id));
      (tag.parent_ids || []).forEach(parentId => { if (!seen.has(String(parentId))) walk(byId.get(String(parentId)), new Set([...seen, String(parentId)])); });
    };
    walk(byId.get(String(id)), new Set([String(id)]));
  }

  function directoryRow(tag, depth, ancestors) {
    const id = String(tag.id);
    if (ancestors.has(id)) return null;
    const children = directoryChildren(tag).filter(child => !ancestors.has(String(child.id)));
    const open = directory.open.has(id);
    const subtreeEmpty = directoryCount(tag) === 0;
    // 1.25.83：深度 0 的章根（没有同类型上级的标签）是一级节点，子标签都更 ——
    // 章根加粗、字号略大、子标签灰一些，让整列层级一眼可分。
    const isChapterRoot = depth === 0;
    const row = node("div", "library-directory-row-wrap"
      + (directorySelected() === id ? " is-current" : "")
      + (subtreeEmpty ? " is-empty" : "")
      + (isChapterRoot ? " is-chapter" : " is-leaf"));
    // 1.25.89：子行是**嵌在父行里**的（下面 row.append(item)），父行的缩进已经把子行推过
    // 一次了。所以每层只加 CSS 里那**一格**（.is-leaf 的 padding-left），不能写 depth * 18 ——
    // 那样每层的 18 都会和祖先叠加：18 → 54 → 108 → 180，第四层在 240px 面板里一点字宽都
    // 不剩（折行后一行一个字）。老师看到的「字被挡住」根子在这里。
    row.style.setProperty("--directory-color", directoryColor(tag));
    const line = node("div", "library-directory-line");
    const toggle = children.length
      ? node("button", "library-directory-caret" + (open ? " open" : ""), open ? "▾" : "▸")
      : node("span", "library-directory-caret is-empty");
    if (children.length) {
      toggle.type = "button";
      toggle.setAttribute("aria-label", (open ? "收起" : "展开") + tag.name);
      toggle.addEventListener("click", (event) => {
        event.stopPropagation();
        if (open) directory.open.delete(id); else directory.open.add(id);
        directoryRender();
      });
    }
    const name = node("button", "library-directory-name", tag.name);
    name.type = "button";
    // 1.26.27：跨类型的子标签标出它是哪一类 —— 不然老师会以为那颗标签不见了。
    if (tag.kind !== directory.kind) {
      name.append(node("small", "library-directory-kind", "· " + (DIRECTORY_KINDS[tag.kind] || "标签")));
    }
    // 1.25.85：名字在面板里被截掉时，鼠标停上来能看见完整标签名 + 描述。description 之前
    // 单独顶在前面，名字被截后没法直接看到——放到 title 里一起 hover 看。
    name.title = tag.description ? `${tag.name} — ${tag.description}` : tag.name;
    if (directorySelected() === id) name.classList.add("selected");
    name.addEventListener("click", () => {
      directory.open.add(id);
      directorySelect(tag);
    });
    const count = node("small", "library-directory-count" + (subtreeEmpty ? " is-zero" : ""), `${directoryCount(tag)}`);
    // 1.25.93：章根是左边那条色条；子标签改画一颗彩色圆点 —— 跟标签管理列表、标签选择
    // 窗口里的标签长得一样。1.25.86 当初把子标签的色条去掉，是怕多行堆叠时色条连成一
    // 片；圆点不会连成一片，所以能加回来。
    if (!isChapterRoot) {
      const dot = node("span", "library-directory-dot");
      dot.setAttribute("aria-hidden", "true");
      line.append(dot);
    }
    line.append(toggle, name, count);
    row.append(line);
    if (open) {
      const used = children.filter(child => directoryCount(child) > 0);
      // 1.25.72：子标签全部空的时候，"还有 N 个没用到的"也变成纯噪音 —— 留一行就够，
      // 明确告诉用户"这一支还空着，要加标签到标签管理"，别再加一个箭头。
      const allChildrenEmpty = children.length > 0 && used.length === 0;
      const hidden = children.filter(child => directoryCount(child) === 0);
      const showAll = directory.showAll.has(id);
      const list = showAll ? children : used;
      list.forEach(child => { const item = directoryRow(child, depth + 1, new Set([...ancestors, id])); if (item) row.append(item); });
      if (hidden.length && !showAll && !allChildrenEmpty) {
        const more = node("button", "library-directory-more", `还有 ${hidden.length} 个没用到的`);
        more.type = "button";
        more.addEventListener("click", () => { directory.showAll.add(id); directoryRender(); });
        more.style.marginLeft = "18px";
        row.append(more);
      }
    }
    return row;
  }

  // 1.25.87：拖拽调整目录宽度 —— 老师把目录拽宽一点，长名字能完整显示。
  // localStorage 里记着宽，下次进来保持；最小 200px，最大 480px。
  const DIRECTORY_WIDTH_KEY = "qb-library-directory-width";
  function readDirectoryWidth() {
    const raw = Number(localStorage.getItem(DIRECTORY_WIDTH_KEY));
    return Number.isFinite(raw) && raw >= 200 && raw <= 480 ? raw : 240;
  }
  function applyDirectoryWidth() {
    const width = readDirectoryWidth();
    document.documentElement.style.setProperty("--directory-width", width + "px");
  }
  function writeDirectoryWidth(width) {
    try { localStorage.setItem(DIRECTORY_WIDTH_KEY, String(width)); } catch (_) { /* 记不住就忘掉 */ }
  }
  function attachDirectoryResize(handle) {
    let dragging = false;
    let startX = 0;
    let startWidth = 0;
    const onMove = (event) => {
      if (!dragging) return;
      const dx = event.clientX - startX;
      // 拖向右边宽度变大；clamp 到 200–480 让长名字能展开，但不让它把主区挤垮。
      const next = Math.max(200, Math.min(480, Math.round(startWidth + dx)));
      document.documentElement.style.setProperty("--directory-width", next + "px");
    };
    const onUp = (event) => {
      if (!dragging) return;
      dragging = false;
      const dx = event.clientX - startX;
      const next = Math.max(200, Math.min(480, Math.round(startWidth + dx)));
      writeDirectoryWidth(next);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      document.body.classList.remove("is-resizing");
    };
    const onDown = (event) => {
      if (event.button && event.button !== 0) return;
      dragging = true;
      startX = event.clientX;
      startWidth = readDirectoryWidth();
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onUp);
      document.body.classList.add("is-resizing");
      event.preventDefault();
    };
    handle.addEventListener("pointerdown", onDown);
    // 键盘也能调：左右方向键各 8px，PgUp/PgDn 各 64px，Home/End 跳到边界。
    handle.addEventListener("keydown", (event) => {
      const step = event.key === "PageUp" || event.key === "PageDown" ? 64
        : event.key === "Home" ? 240 - readDirectoryWidth()
        : event.key === "End" ? 480 - readDirectoryWidth()
        : event.key === "ArrowLeft" || event.key === "ArrowRight" ? (event.shiftKey ? 24 : 8) : 0;
      if (!step) return;
      const dir = event.key === "ArrowLeft" || event.key === "PageUp" || event.key === "Home" ? -1 : 1;
      const next = Math.max(200, Math.min(480, readDirectoryWidth() + dir * step));
      document.documentElement.style.setProperty("--directory-width", next + "px");
      writeDirectoryWidth(next);
      event.preventDefault();
    });
  }

  function directoryRender() {
    const panel = directory.panel;
    if (!panel) return;
    const scroll = panel.scrollTop;
    panel.replaceChildren();
    const head = node("div", "library-directory-head");
    head.append(node("strong", "", "教材目录"));
    const close = node("button", "button button-small button-quiet", W.DIRECTORY.label); close.type = "button";
    close.title = W.DIRECTORY.hint;
    close.addEventListener("click", () => void directoryToggle(false));
    head.append(close);
    // 1.26.6：入口就摆在目录标题下面 —— 之前目录只能改标签、模板只能整套导入，
    // 「怎么设置」这件事在界面上没答案，群里那位同学就没搞懂。
    const toc = node("button", "button button-small library-toc-new", "＋ 按课本目录新建"); toc.type = "button";
    toc.title = "把课本目录贴进来，一次建好整棵目录";
    toc.addEventListener("click", () => void openTextbookTocDialog());
    head.append(toc);
    panel.append(head);
    panel.append(node("p", "library-directory-help", "点一章看这一章的题；0 表示当前筛选下这一章没有题（多半是还没贴标签）。"));
    if (directory.loading) { panel.append(node("p", "library-directory-empty", "正在读取目录…")); return; }
    if (directory.error) {
      const retry = node("button", "button button-small", "重新读取"); retry.type = "button";
      retry.addEventListener("click", () => void directoryLoad().then(directoryRender));
      panel.append(node("p", "library-directory-empty", directory.error), retry);
      return;
    }
    // 1.25.63：解题方法也是一层层的方法目录（代数与函数 → 因式分解 …），以前只能去标签管理里
    // 看。目录顶部给一个分类切换，两种文件夹都在题库里。
    const kindRows = Object.entries(DIRECTORY_KINDS)
      .map(([kind, label]) => ({ kind, label, total: directory.tags.filter(tag => tag.kind === kind).length }))
      .filter(entry => entry.total);
    if (kindRows.length > 1) {
      const kinds = node("div", "library-directory-kinds");
      kindRows.forEach(entry => {
        const button = node("button", "library-directory-kind" + (directory.kind === entry.kind ? " selected" : ""), `${entry.label} ${entry.total}`);
        button.type = "button";
        button.addEventListener("click", () => {
          if (directory.kind === entry.kind) return;
          directory.kind = entry.kind; directory.open.clear(); directory.showAll.clear();
          directoryRender();
        });
        kinds.append(button);
      });
      panel.append(kinds);
    }
    // 1.25.67：学段单独一行。网友提的「学段划分」落在目录上最值：初中、高中分开看，
    // 两边的章不混在一起，找题的路少一半。学科不单列 —— 这是个数学题库，没有第二科。
    const stageCounts = { 初中: 0, 高中: 0 };
    directory.tags.filter(tag => tag.kind === directory.kind).forEach(tag => {
      const stage = directoryStageOf(tag);
      if (stage in stageCounts) stageCounts[stage] += 1;
    });
    if (stageCounts.初中 || stageCounts.高中) {
      const stages = node("div", "library-directory-stages");
      [["all", "全部"], ["初中", "初中"], ["高中", "高中"]].forEach(([value, label]) => {
        if (value !== "all" && !stageCounts[value]) return;
        const button = node("button", "library-directory-stage" + (directory.stage === value ? " selected" : ""), label);
        button.type = "button";
        button.addEventListener("click", () => {
          if (directory.stage === value) return;
          directory.stage = value; directory.open.clear(); directory.showAll.clear();
          directoryRender();
        });
        stages.append(button);
      });
      panel.append(stages);
    }
    const all = node("button", "library-directory-all", "全部题目");
    all.type = "button";
    all.classList.toggle("selected", !state.tagAny && !state.untaggedKnowledge);
    all.addEventListener("click", () => directorySelect(null));
    panel.append(all);
    const missing = Number(state.tagWork?.untagged_knowledge) || 0;
    if (missing) {
      const untagged = node("button", "library-directory-all", `未标知识点 · ${missing} 题`);
      untagged.type = "button";
      untagged.title = "整个题库里还没打上正式知识点标签的题数，不受上面的来源、题型影响。";
      untagged.classList.toggle("selected", state.untaggedKnowledge);
      untagged.addEventListener("click", () => {
        state.untaggedKnowledge = true; state.tagAny = ""; state.tagAll = ""; state.tagNot = ""; state.tag = ""; state.tagReview = false;
        syncUrl(); void load();
        if (window.matchMedia("(max-width: 1099px)").matches) void directoryToggle(false);
      });
      panel.append(untagged);
    }
    const byId = new Map(directory.tags.map(tag => [String(tag.id), tag]));
    const roots = directory.tags.filter(tag => tag.kind === directory.kind
      && !(tag.parent_ids || []).some(parent => byId.get(String(parent))?.kind === directory.kind)
      && (directory.stage === "all" || directoryStageOf(tag) === directory.stage))
      .sort((a, b) => String(a.name).localeCompare(String(b.name), "zh-CN"));
    if (!roots.length) panel.append(node("p", "library-directory-empty", directory.stage === "all"
      ? `还没有${DIRECTORY_KINDS[directory.kind] || "这一类"}标签。`
      : `${directory.stage}这边还没有${DIRECTORY_KINDS[directory.kind] || "这一类"}标签。`));
    roots.forEach(root => { const row = directoryRow(root, 0, new Set()); if (row) panel.append(row); });
    // 1.25.87：directoryRender 用了 replaceChildren 把面板内容清空重建，顺手把手柄再贴回去。
    if (directory.resizeHandle) panel.append(directory.resizeHandle);
    panel.scrollTop = scroll;
  }

  function directorySelect(tag) {
    if (tag) {
      state.tagAny = String(tag.id); state.tagMode = "any";
      state.tagAll = ""; state.tagNot = ""; state.tag = ""; state.tagReview = false; state.untaggedKnowledge = false;
    } else {
      state.tagAny = ""; state.tagAll = ""; state.tagNot = ""; state.tag = "";
      state.untaggedKnowledge = false; state.tagReview = false;
    }
    syncUrl(); void load();
    directoryRender();
    if (window.matchMedia("(max-width: 1099px)").matches) void directoryToggle(false);
  }

  // 1.25.54：把「给题库贴知识点」变成一条流水线。一次一道题，输入即搜、回车贴上
  // 并自动下一题、空格跳过。它解决的是「800 道题、300 个标签，一道道开对话框找树」
  // 这件事 —— 标签库先要有内容，目录再漂亮才有意义。
  const tagFlow = { dialog: null, items: [], index: 0, total: 0, offset: 0, hasMore: false,
    loading: false, busy: false, results: [], active: 0, undoId: "", done: false, error: "",
    recentIds: new Set(), returnFocus: null };
  const TAG_FLOW_RECENT = "qb-library-recent-tags";

  function flowTagById(id) { return (tagCatalogue.tags || []).find(tag => tag.id === id); }

  function flowRecentTags() {
    let ids = [];
    try { ids = JSON.parse(localStorage.getItem(TAG_FLOW_RECENT) || "[]"); } catch (_) { ids = []; }
    const seen = new Set();
    return ids.slice(-12).reverse().map(flowTagById).filter(tag => tag && !seen.has(tag.id) && seen.add(tag.id)).slice(0, 8);
  }

  function flowRecentIds() {
    try { return new Set(JSON.parse(localStorage.getItem(TAG_FLOW_RECENT) || "[]")); } catch (_) { return new Set(); }
  }

  function rememberFlowTag(id) {
    try {
      const ids = JSON.parse(localStorage.getItem(TAG_FLOW_RECENT) || "[]").filter(value => value !== id);
      ids.push(id);
      localStorage.setItem(TAG_FLOW_RECENT, JSON.stringify(ids.slice(-20)));
      tagFlow.recentIds = flowRecentIds();
    } catch (_) { /* 本地偏好存不下就不记 */ }
  }

  function flowTagPath(tag) {
    const path = tagAncestorPaths(tag.id, 2).paths[0] || [];
    // 路径包含标签自己，结果行里名字已经写了，这里只留上级。
    return path.slice(0, -1).map(value => value.name).join(" › ");
  }

  // 搜索范围是全部类型的有效标签；知识点排前面（这条流水的目标就是补知识点），
  // 方法和自定义标签也能贴，但排在后面。
  function flowMatches(query) {
    const q = String(query || "").trim().toLowerCase();
    if (!q) return [];
    const scored = [];
    for (const tag of tagCatalogue.tags || []) {
      if (tag.active === false) continue;
      const name = String(tag.name || "").toLowerCase();
      const aliases = (tag.aliases || []).join(" ").toLowerCase();
      const path = flowTagPath(tag).toLowerCase();
      let score = 0;
      if (name === q) score = 100;
      else if (name.startsWith(q)) score = 80;
      else if (name.includes(q)) score = 60;
      else if (aliases.includes(q)) score = 50;
      else if (path.includes(q)) score = 30;
      if (!score) continue;
      if (tag.kind === "knowledge") score += 6;
      if (tagFlow.recentIds.has(tag.id)) score += 4;   // 最近用过的，往上提一点
      scored.push({ tag, score });
    }
    scored.sort((a, b) => b.score - a.score || String(a.tag.name).localeCompare(String(b.tag.name), "zh-CN"));
    return scored.slice(0, 8).map(entry => entry.tag);
  }

  function flowCurrent() { return tagFlow.items[tagFlow.index] || null; }

  function flowStatus(text, error = false) {
    const status = tagFlow.dialog?.querySelector("#tagFlowStatus");
    if (!status) return;
    status.textContent = text || "";
    status.dataset.error = String(Boolean(error));
  }

  function flowBuild() {
    if (tagFlow.dialog) return tagFlow.dialog;
    const dialog = node("dialog", "tag-flow");
    dialog.id = "tagFlowDialog";
    dialog.setAttribute("aria-labelledby", "tagFlowTitle");
    const head = node("header", "tag-flow-head");
    const titles = node("div", "tag-flow-titles");
    const title = node("strong", "", "逐题贴标签"); title.id = "tagFlowTitle";
    const progress = node("small", "tag-flow-progress"); progress.id = "tagFlowProgress";
    titles.append(title, progress);
    const close = node("button", "button button-quiet", "退出"); close.type = "button";
    close.addEventListener("click", () => closeTagFlow());
    head.append(titles, close);
    const body = node("div", "tag-flow-body");
    const question = node("section", "tag-flow-question");
    const meta = node("div", "tag-flow-meta");
    const stem = node("div", "tag-flow-stem");
    const current = node("div", "tag-flow-current"); current.id = "tagFlowCurrent";
    question.append(meta, stem, current);
    const picker = node("section", "tag-flow-picker");
    const label = node("label", "tag-flow-search");
    const input = node("input"); input.type = "search"; input.id = "tagFlowSearch";
    input.placeholder = "输入标签名，例如 函数"; input.autocomplete = "off";
    input.setAttribute("aria-label", "搜索要贴的标签");
    label.append(node("span", "tag-flow-search-label", "贴一个标签"), input);
    const results = node("div", "tag-flow-results"); results.id = "tagFlowResults";
    const suggest = node("div", "tag-flow-suggest"); suggest.id = "tagFlowSuggest"; suggest.hidden = true;
    const recent = node("div", "tag-flow-recent"); recent.id = "tagFlowRecent";
    picker.append(label, suggest, results, recent);
    body.append(question, picker);
    const foot = node("footer", "tag-flow-foot");
    const hint = node("span", "tag-flow-hint", "上下键选择 · 回车贴上并下一题 · 空格跳过 · Esc 退出");
    const status = node("span", "tag-flow-status"); status.id = "tagFlowStatus";
    const undo = node("button", "button button-small tag-flow-undo", "撤销上一次"); undo.type = "button"; undo.id = "tagFlowUndo"; undo.hidden = true;
    undo.addEventListener("click", () => void undoFlowTag());
    foot.append(hint, status, undo);
    dialog.append(head, body, foot);
    dialog.addEventListener("cancel", (event) => { event.preventDefault(); closeTagFlow(); });
    dialog.addEventListener("keydown", (event) => {
      if (event.isComposing || event.keyCode === 229) return;
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        if (!tagFlow.results.length) return;
        event.preventDefault();
        const delta = event.key === "ArrowDown" ? 1 : -1;
        tagFlow.active = (tagFlow.active + delta + tagFlow.results.length) % tagFlow.results.length;
        paintFlowResults();
      } else if (event.key === "Enter") {
        const tag = tagFlow.results[tagFlow.active] || tagFlow.results[0];
        if (!tag) return;
        event.preventDefault();
        void applyFlowTag(tag);
      } else if (event.key === " " || event.code === "Space") {
        // 空格只在搜索框空着时才是「跳过」；输入框里有字时，空格照常打。
        if (event.target === input && input.value.trim()) return;
        if (event.target?.closest?.("button")) return;
        event.preventDefault();
        skipFlowQuestion();
      }
    });
    input.addEventListener("input", () => {
      tagFlow.results = flowMatches(input.value);
      tagFlow.active = 0;
      renderFlowResults();
    });
    tagFlow.dialog = dialog;
    document.body.append(dialog);
    return dialog;
  }

  async function openTagFlow() {
    tagFlow.returnFocus = document.activeElement;
    if (!tagCatalogue.tags?.length) {
      try { await loadTagCatalogue(); }
      catch (error) { toast(error.message || "标签目录暂时无法载入。", "error"); return; }
    }
    const dialog = flowBuild();
    if (dialog.open) { dialog.querySelector("#tagFlowSearch")?.focus(); return; }
    tagFlow.items = []; tagFlow.index = 0; tagFlow.offset = 0; tagFlow.hasMore = false;
    tagFlow.done = false; tagFlow.error = ""; tagFlow.results = []; tagFlow.active = 0;
    tagFlow.undoId = ""; tagFlow.loading = true; tagFlow.recentIds = flowRecentIds();
    dialog.showModal();
    tagFlow.dialog.querySelector("#tagFlowSearch").value = "";
    renderTagFlow();
    try {
      const body = await fetch("/api/library?untagged_knowledge=true&limit=40&offset=0", { cache: "no-store" }).then(response => response.json());
      tagFlow.items = body.items || [];
      tagFlow.total = Number(body.total) || tagFlow.items.length;
      tagFlow.hasMore = Boolean(body.has_more);
      tagFlow.offset = tagFlow.items.length;
    } catch (error) {
      tagFlow.error = error.message || "读取题库失败。";
    }
    tagFlow.loading = false;
    renderTagFlow();
    tagFlow.dialog.querySelector("#tagFlowSearch").focus();
  }

  function closeTagFlow() {
    const dialog = tagFlow.dialog;
    if (dialog?.open) dialog.close();
    if (tagFlow.returnFocus?.isConnected) tagFlow.returnFocus.focus({ preventScroll: true });
    if (state.untaggedKnowledge) void load({ quiet: true });
  }

  async function flowLoadMore() {
    if (!tagFlow.hasMore || tagFlow.loading) return;
    tagFlow.loading = true;
    try {
      const body = await fetch(`/api/library?untagged_knowledge=true&limit=40&offset=${tagFlow.offset}`, { cache: "no-store" }).then(response => response.json());
      tagFlow.items = tagFlow.items.concat(body.items || []);
      tagFlow.hasMore = Boolean(body.has_more);
      tagFlow.offset = tagFlow.items.length;
    } catch (error) {
      tagFlow.error = error.message || "读取下一批题目失败。";
    }
    tagFlow.loading = false;
  }

  async function flowEnsureItem() {
    if (tagFlow.index < tagFlow.items.length) return;
    if (tagFlow.hasMore) {
      await flowLoadMore();
      if (tagFlow.index < tagFlow.items.length) return;
    }
    tagFlow.done = true;
  }

  function renderFlowQuestion(item) {
    const meta = tagFlow.dialog.querySelector(".tag-flow-meta");
    const stem = tagFlow.dialog.querySelector(".tag-flow-stem");
    const current = tagFlow.dialog.querySelector("#tagFlowCurrent");
    meta.replaceChildren();
    stem.replaceChildren();
    current.replaceChildren();
    if (!item) {
      const done = tagFlow.error ? "这一批读不出来" : "这一批贴完了";
      const panel = node("div", "tag-flow-done");
      panel.append(node("strong", "", done),
        node("p", "", tagFlow.error ? tagFlow.error : "这一批没有待贴标签的题了。题库里还有别的题时，重新进来会接着排。"));
      const again = node("button", "button primary", "再检查一遍"); again.type = "button";
      again.addEventListener("click", () => void openTagFlow());
      const exit = node("button", "button button-quiet", "回到题库"); exit.type = "button";
      exit.addEventListener("click", () => closeTagFlow());
      panel.append(again, exit);
      stem.append(panel);
      return;
    }
    meta.append(node("span", "", `第 ${item.number ?? "?"} 题`));
    if (item.source_filename) meta.append(node("small", "", String(item.source_filename)));
    const paper = node("div", "paper tag-flow-paper");
    QB.renderQuestion(paper, item.content || {}, { showNumber: false, showAnswer: "none" });
    stem.append(paper);
    const links = (item.tag_assignments || []).filter(link => !link.needs_review);
    if (links.length) {
      const label = node("small", "tag-flow-current-label", "已有标签");
      const chips = node("div", "tag-flow-chips");
      links.forEach(link => chips.append(node("span", "tag-flow-chip", link.tag?.name || "标签")));
      current.append(label, chips);
    } else {
      current.append(node("small", "tag-flow-current-label", "还没有知识点标签"));
    }
  }

  function paintFlowResults() {
    const results = tagFlow.dialog?.querySelector("#tagFlowResults");
    if (!results) return;
    [...results.children].forEach((row, index) => {
      row.classList.toggle("active", index === tagFlow.active);
      row.setAttribute("aria-selected", String(index === tagFlow.active));
    });
    const active = results.children[tagFlow.active];
    if (active) active.scrollIntoView({ block: "nearest" });
  }

  function renderFlowResults() {
    const results = tagFlow.dialog.querySelector("#tagFlowResults");
    results.replaceChildren();
    if (!tagFlow.results.length) {
      results.append(node("p", "tag-flow-empty", tagFlow.dialog.querySelector("#tagFlowSearch").value.trim()
        ? "没有找到这个标签。可以换个名字，或到标签管理里新建。"
        : "输入标签名开始搜索；↑↓ 选，回车贴上。"));
      return;
    }
    tagFlow.results.forEach((tag, index) => {
      const row = node("button", "tag-flow-result");
      row.type = "button"; row.dataset.tagId = tag.id;
      row.setAttribute("role", "option");
      const name = node("span", "tag-flow-result-name", tag.name);
      const path = flowTagPath(tag);
      const meta = node("small", "tag-flow-result-path", path || (tag.kind === "method" ? "解题方法" : tag.kind === "custom" ? "自定义标签" : ""));
      row.append(name, meta);
      row.addEventListener("click", () => void applyFlowTag(tag));
      row.addEventListener("pointerenter", () => { tagFlow.active = index; paintFlowResults(); });
      results.append(row);
    });
    paintFlowResults();
  }

  function renderFlowSuggest(item) {
    const box = tagFlow.dialog?.querySelector("#tagFlowSuggest");
    if (!box) return;
    box.replaceChildren();
    const suggestion = item?.tag_suggestion;
    if (!suggestion || suggestion.status !== "pending") { box.hidden = true; return; }
    const entries = (suggestion.suggestions || []).filter(entry => !entry.decision && (entry.tag_id || entry.name));
    if (!entries.length) { box.hidden = true; return; }
    box.hidden = false;
    box.append(node("small", "tag-flow-suggest-label", "AI 建议"));
    const chips = node("div", "tag-flow-chips");
    entries.slice(0, 4).forEach(entry => {
      const tag = entry.tag_id ? flowTagById(entry.tag_id) : null;
      const name = entry.name || entry.new_name || "新标签";
      const chip = node("button", "tag-flow-chip is-button", name);
      chip.type = "button";
      if (tag) {
        chip.title = `采纳这条建议并贴上「${tag.name}」`;
        chip.addEventListener("click", () => void applyFlowSuggestion(entry, (suggestion.suggestions || []).indexOf(entry)));
      } else {
        chip.disabled = true;
        chip.title = `AI 建议新建「${name}」；这条流水线里先不新建标签，可到「AI 建议待核对」里处理。`;
      }
      chips.append(chip);
    });
    box.append(chips);
  }

  function renderFlowRecent() {
    const box = tagFlow.dialog.querySelector("#tagFlowRecent");
    box.replaceChildren();
    const tags = flowRecentTags();
    if (!tags.length) return;
    box.append(node("small", "tag-flow-recent-label", "最近用过"));
    const chips = node("div", "tag-flow-chips");
    tags.forEach(tag => {
      const chip = node("button", "tag-flow-chip is-button", tag.name); chip.type = "button";
      chip.addEventListener("click", () => void applyFlowTag(tag));
      chips.append(chip);
    });
    box.append(chips);
  }

  function renderTagFlow() {
    if (!tagFlow.dialog) return;
    const progress = tagFlow.dialog.querySelector("#tagFlowProgress");
    const undo = tagFlow.dialog.querySelector("#tagFlowUndo");
    const item = flowCurrent();
    undo.hidden = !tagFlow.undoId;
    if (tagFlow.loading) {
      progress.textContent = "正在读取题目…";
      renderFlowQuestion(null);
    } else if (!item) {
      progress.textContent = "这一批结束了";
      renderFlowQuestion(null);
    } else {
      progress.textContent = `第 ${Math.min(tagFlow.index + 1, tagFlow.items.length)} 题 · 未标 ${tagFlow.total} 题`;
      renderFlowQuestion(item);
    }
    const input = tagFlow.dialog.querySelector("#tagFlowSearch");
    input.disabled = tagFlow.busy || !item;
    renderFlowSuggest(item);
    renderFlowResults();
    renderFlowRecent();
  }

  async function applyFlowSuggestion(entry, index) {
    const item = flowCurrent();
    const suggestion = item?.tag_suggestion;
    if (!item || !suggestion || tagFlow.busy || index == null || index < 0) return;
    tagFlow.busy = true;
    flowStatus(`正在采纳 AI 建议「${entry.name || entry.new_name || ""}」…`);
    try {
      const result = await tagRequest("/api/library/tag-suggestions/" + suggestion.id + "/resolve", {
        method: "POST",
        body: JSON.stringify({
          action: "accept", indices: [index], expected_revision: item.tag_revision,
          new_tags: {}, request_id: tagRequestId(),
        }),
      });
      item.tag_revision = result.revision ?? item.tag_revision;
      item.tag_suggestion = result.status === "pending" ? item.tag_suggestion : null;
      const tag = entry.tag_id ? flowTagById(entry.tag_id) : null;
      if (tag) rememberFlowTag(tag.id);
      tagFlow.undoId = result.operation_id || "";
      tagFlow.total = Math.max(0, tagFlow.total - 1);
      tagFlow.index += 1;
      tagFlow.results = []; tagFlow.active = 0;
      tagFlow.dialog.querySelector("#tagFlowSearch").value = "";
      flowStatus("已采纳 AI 建议并贴上");
      toast("已采纳 AI 建议并贴上", "success");
      await flowEnsureItem();
      renderTagFlow();
      tagFlow.dialog.querySelector("#tagFlowSearch").focus();
    } catch (error) {
      flowStatus(error.message || "建议没有贴上。", true);
      toast(error.message || "建议没有贴上。", "error");
    } finally {
      tagFlow.busy = false;
    }
  }

  async function applyFlowTag(tag) {
    const item = flowCurrent();
    if (!item || tagFlow.busy) return;
    tagFlow.busy = true;
    flowStatus(`正在贴上「${tag.name}」…`);
    try {
      const revision = Number(item.tag_revision) || 0;
      const payload = {
        publication_ids: [item.id], add: [tag.id], remove: [],
        scopes: { [tag.id]: { whole: true } },
        expected_revisions: { [item.id]: revision },
        request_id: tagRequestId(),
      };
      const result = await tagRequest("/api/library/tags/assignments/batch", { method: "POST", body: JSON.stringify(payload) });
      item.tag_revision = result.revisions?.[item.id] ?? revision + 1;
      item.tag_assignments = [...(item.tag_assignments || []), { tag, needs_review: false }];
      item.tags = [...(item.tags || []), tag.name];
      tagFlow.undoId = result.operation_id || "";
      rememberFlowTag(tag.id);
      tagFlow.total = Math.max(0, tagFlow.total - 1);
      tagFlow.index += 1;
      tagFlow.results = []; tagFlow.active = 0;
      tagFlow.dialog.querySelector("#tagFlowSearch").value = "";
      flowStatus(`已贴上「${tag.name}」`);
      toast(`已贴上「${tag.name}」`, "success");
      await flowEnsureItem();
      renderTagFlow();
      tagFlow.dialog.querySelector("#tagFlowSearch").focus();
    } catch (error) {
      flowStatus(error.message || "标签没有贴上。", true);
      toast(error.message || "标签没有贴上。", "error");
    } finally {
      tagFlow.busy = false;
    }
  }

  function skipFlowQuestion() {
    if (tagFlow.busy || !flowCurrent()) return;
    tagFlow.index += 1;
    tagFlow.results = []; tagFlow.active = 0;
    tagFlow.dialog.querySelector("#tagFlowSearch").value = "";
    flowStatus("已跳过这道题");
    void flowEnsureItem().then(() => renderTagFlow());
  }

  async function undoFlowTag() {
    if (!tagFlow.undoId || tagFlow.busy) return;
    const operationId = tagFlow.undoId;
    tagFlow.busy = true;
    try {
      await tagRequest("/api/library/tags/undo", { method: "POST", body: JSON.stringify({ operation_id: operationId }) });
      tagFlow.undoId = "";
      tagFlow.total += 1;
      flowStatus("已撤销上一次贴上");
      toast("已撤销上一次贴上", "success");
      renderTagFlow();
    } catch (error) {
      flowStatus(error.message || "撤销失败。", true);
    } finally {
      tagFlow.busy = false;
    }
  }


  if (state.document) ui.source.value = state.document;
  saveBasket();
  applyDirectoryWidth();
  load();
  // 刷新之后接着改：把上次的标题、打印设置和正在编辑的草稿接回来。
  restorePaperContext();
  // 1.25.58：目录默认开在左栏；关过一次就记住不再自动开。
  // 1.26.55：≤1099px 时目录面板不是左栏，而是 position:fixed、z-index:57 的
  // 左侧浮层（宽 300px），整块压在卡片列表上 —— 卡片列表窄屏下从 x=16 开始。
  // 一进来就自动打开，第一张卡的勾选框会被浮层里的「＋ 按课本目录新建」按钮
  // 整个盖住：elementFromPoint 落在那个按钮上，勾选框点不动，还可能误触新建。
  // 实测 900 / 768 宽都是这个状态。宽屏侧栏在栅格列里（grid-column:1），
  // 不覆盖正文，照旧自动打开。
  try {
    const narrow = window.matchMedia("(max-width: 1099px)").matches;
    if (!narrow && localStorage.getItem("qb-library-directory") !== "0") void directoryToggle(true);
  } catch (_) { /* 记不住就不自动开 */ }
  // 1.25.64：拉一份目录进 tagCatalogue，让筛选条、悬停都能拿到每条标签的颜色。
  // 目录本身已经各自 fetch 了一份，这里只为了把同一份数据放进 tag picker / 筛选条用的全局缓存。
  void loadTagCatalogue().catch(() => { /* 失败也不影响题库主功能 */ });
  // 1.25.71：开关的点击事件一开始就挂上，不等首次打开。原先写在 directoryEnsure 里，
  // 上一次关掉后 localStorage 是 "0"，init 不会调 directoryToggle，监听也就没绑上 —
  // 再点「目录」没反应。放在初始化末尾、测试片段会忽略的位置里。
  $("libraryDirectoryToggle")?.addEventListener("click", () => void directoryToggle());
  if (window.EagleFilterBarInstance) {
    window.EagleFilterBarInstance.mount($("libraryFilterBar"), {
      state,
      tagCatalogue,
      directory,
      onApplyFilter: () => {
        if (ui.source) ui.source.value = state.document;
        if ($("sortSelect")) $("sortSelect").value = state.sort;
        const mode = $("tagMatchMode"); if (mode) mode.value = state.tagMode;
        syncUrl();
        void load();
      }
    });
  }
  // 标签地图深链：经典库认 ?tag_map=1 / ?tag_map=<标签 id>，直接开标签管理的地图视图。
  // Eagle 侧栏已不再放「展开标签地图」按钮；本参数仍给书签 / 旧链接用。
  const tagMapParam = params.get("tag_map");
  if (tagMapParam) {
    void openTagManager({ view: "map", tagId: tagMapParam === "1" ? undefined : tagMapParam });
  }

  // 界面桥：只上报题库当前筛选与数量，不做任何操作。
  window.QBUi?.registerPage({
    kind: "library",
    actionables: [".library-card", ".question-card", "[data-question-id]"],
    describe: () => ({
      shown: state.items.length,
      total: state.total,
      view: state.view,
      q: state.q || "",
      filters: {
        source: state.document || "",
        type: state.type || "",
        review: state.review || "",
        answer: state.answer || "",
        tag: state.tag || "",
      },
      sort: state.sort,
      current: state.focus || "",
      basket: state.basket.length,
    }),
  });
})();
