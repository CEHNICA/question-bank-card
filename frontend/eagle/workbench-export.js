    // workbench-export.js —— 从 eagle/workbench.js 拆出的试题篮计分、A4 组卷预览与 Word/PDF 导出模块。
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

      const tabCount = document.getElementById('composeQuestionTabCount');
      if (tabCount) tabCount.innerText = String(count);
    }

    // ================= B7 组卷预览：真 A4 预览（与导出同一套引擎） =================
    // 旧版试题篮的主按钮叫「组卷预览」，弹窗里是货真价实的 A4 卷面 ——
    // 老师得先看见排好的样子，才敢印。这一版把它补回来：独立页面 + iframe，
    // 排版走 qb-render / exam-layout / exam-export，跟导出共用同一份分组定义。

    // pageCount 是预览排出来的页数。导出 PDF 时把它一起送回后台：后台排出来
    // 对不上就拒发 —— 老师印的必须是他刚在屏幕上看过的那一份卷子。
    const previewState = { ready: false, items: [], pageCount: 0 };
    // 组卷工作台里那块内嵌实时预览的调度状态：当前渲染的是哪批题（itemsKey）、
    // 最后一次发给 iframe 的完整载荷（payloadKey，导出前用来判断要不要先同步）、
    // 序号（连续改设置时只认最新一次）以及导出前等排版结果的等待者。
    const composePreview = { itemsKey: '', payloadKey: '', seq: 0, timer: null, waiters: [] };
    const basketGuidingState = { idsKey: '', edges: [], missingCount: 0, loading: false };
    const basketCacheState = { attemptedKey: '', loading: false };

    function basketIdsKey() {
      return Array.from(basketQuestionIds).map(String).join(',');
    }

    // 试题篮里的题还没进本地缓存时（刚开机，题库列表还在后台分批加载），按 id 补拉一遍 ——
    // 否则左侧「题目清单」会空白一片，只剩右边的预览在动。
    async function ensureBasketQuestionsCached(missingIds) {
      const key = missingIds.map(String).join(',');
      if (!key || basketCacheState.loading || basketCacheState.attemptedKey === key) return;
      basketCacheState.loading = true;
      basketCacheState.attemptedKey = key;
      try {
        const res = await fetch(`${API_BASE}/api/library?ids=${encodeURIComponent(key)}&slim=1`, {
          headers: { 'X-QB-Request': '1', 'Referer': window.location.href },
          cache: 'no-store'
        });
        if (!res.ok) return;
        const data = await res.json();
        let added = 0;
        (data.items || []).forEach(raw => {
          if (!questionsData.some(x => String(x.id) === String(raw.id))) {
            questionsData.push(convertLibraryListItem(raw, questionsData.length));
            added += 1;
          }
        });
        if (added > 0 && isComposeWorkspaceOpen()) {
          basketCacheState.attemptedKey = '';
          renderBasketModalList({ skipGuidingRefresh: true });
        }
      } catch (e) {
        // 静默兜底：拉不到就等题库列表自己加载完
      } finally {
        basketCacheState.loading = false;
      }
    }

    async function refreshBasketGuidingSummary() {
      const ids = Array.from(basketQuestionIds).map(String).filter(Boolean);
      const key = ids.join(',');
      if (!ids.length) {
        basketGuidingState.idsKey = '';
        basketGuidingState.edges = [];
        basketGuidingState.missingCount = 0;
        basketGuidingState.loading = false;
        return;
      }
      if (basketGuidingState.loading && basketGuidingState.idsKey === key) return;
      basketGuidingState.idsKey = key;
      basketGuidingState.loading = true;
      try {
        const res = await fetch(`${API_BASE}/api/library/batch`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-QB-Request': '1' },
          body: JSON.stringify({ ids })
        });
        if (!res.ok) return;
        const body = await res.json();
        if (basketIdsKey() !== key) return;
        basketGuidingState.edges = Array.isArray(body?.guiding_edges) ? body.guiding_edges : [];
        basketGuidingState.missingCount = Number(body?.missing_guiding_count) || 0;
        const modal = document.getElementById('basketModal');
        if (modal && !modal.classList.contains('hidden')) {
          renderBasketModalList({ skipGuidingRefresh: true });
        }
      } catch (e) {
        // 静默兜底：不影响常规试题篮操作
      } finally {
        basketGuidingState.loading = false;
      }
    }

    async function expandBasketGuidingChain() {
      const ids = Array.from(basketQuestionIds).map(String).filter(Boolean);
      if (!ids.length) return;
      try {
        const res = await fetch(`${API_BASE}/api/library/relations`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-QB-Request': '1', 'Referer': window.location.href },
          body: JSON.stringify({ action: 'expand_chain', ids })
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data?.error || '补齐引导子问失败');
        const expanded = Array.isArray(data.ids) ? data.ids.map(String) : ids;
        const added = Array.isArray(data.added_ids) ? data.added_ids.map(String) : [];
        if (!added.length) {
          basketGuidingState.missingCount = 0;
          basketGuidingState.edges = Array.isArray(data.guiding_edges) ? data.guiding_edges : basketGuidingState.edges;
          renderBasketModalList({ skipGuidingRefresh: true });
          showToast('篮中主线问题的引导子问已全部齐备', 'info');
          return;
        }
        // 拉取尚未缓存到 questionsData 的新题，保证篮子列表立刻可见
        const missingLocal = added.filter(id => !questionsData.some(q => String(q.id) === id));
        if (missingLocal.length) {
          try {
            const qRes = await fetch(`${API_BASE}/api/library?ids=${encodeURIComponent(missingLocal.join(','))}&slim=1`, {
              headers: { 'X-QB-Request': '1', 'Referer': window.location.href },
              cache: 'no-store'
            });
            if (qRes.ok) {
              const qData = await qRes.json();
              (qData.items || []).forEach(raw => {
                if (!questionsData.some(x => String(x.id) === String(raw.id))) {
                  questionsData.push(convertLibraryListItem(raw, questionsData.length));
                }
              });
            }
          } catch (e) {}
        }
        basketQuestionIds.clear();
        expanded.forEach(id => basketQuestionIds.add(id));
        try {
          localStorage.setItem('qb-basket', JSON.stringify(Array.from(basketQuestionIds)));
        } catch (e) {}
        basketGuidingState.idsKey = basketIdsKey();
        basketGuidingState.edges = Array.isArray(data.guiding_edges) ? data.guiding_edges : [];
        basketGuidingState.missingCount = 0;
        previewState.pageCount = 0;
        previewState.items = [];
        updateBasketBadges();
        renderBasketModalList({ skipGuidingRefresh: true });
        if (typeof eagleVirtualList !== 'undefined') {
          eagleVirtualList.setItems(filteredQuestions, currentViewMode, { resetScroll: false, forceRemount: true });
        }
        showToast(`已自动补齐 ${added.length} 道引导子问`, 'success');
      } catch (err) {
        showToast((err && err.message) || '补齐引导子问失败', 'error');
      }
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

    function isComposeWorkspaceOpen() {
      const modal = document.getElementById('basketExportModal');
      return Boolean(modal && !modal.classList.contains('hidden'));
    }

    function composePayloadKey(items, options, title) {
      return JSON.stringify({
        ids: (items || []).map(item => String(item.id)),
        options,
        title
      });
    }

    function postPreviewPayload() {
      const frame = document.getElementById('eaglePreviewFrame');
      if (!frame || !frame.contentWindow || !previewState.ready) return;
      const title = (document.getElementById('paperMainTitle')?.value || '练习').trim() || '练习';
      const options = collectExportPrintOptions();
      composePreview.payloadKey = composePayloadKey(previewState.items, options, title);
      frame.contentWindow.postMessage({
        type: 'qbc:eagle-print-preview',
        items: previewState.items,
        guidingEdges: basketGuidingState.edges || [],
        options,
        title
      }, '*');
    }

    function waitForPreviewResult(timeoutMs = 8000) {
      return new Promise(resolve => {
        let settled = false;
        const done = () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          const index = composePreview.waiters.indexOf(done);
          if (index >= 0) composePreview.waiters.splice(index, 1);
          resolve();
        };
        const timer = setTimeout(done, timeoutMs);
        composePreview.waiters.push(done);
      });
    }

    // 组卷工作台右侧的实时预览：打开工作台、增删/调序题目、改排版设置都走这一个入口。
    // 题没变就只把排版设置重发给 iframe，不重复请求原文；换题了才重新 loadExportItems。
    async function refreshComposePreview() {
      if (!isComposeWorkspaceOpen()) return;
      const ids = Array.from(basketQuestionIds).map(String);
      const idsKey = ids.join(',');
      ensurePreviewFrameLoaded();
      if (!ids.length) {
        composePreview.seq += 1;
        composePreview.itemsKey = '';
        composePreview.payloadKey = '';
        previewState.items = [];
        previewState.pageCount = 0;
        setPreviewStatus('试题篮是空的，先去选题吧', '');
        postPreviewPayload();
        return;
      }
      const seq = ++composePreview.seq;
      const haveItems = composePreview.itemsKey === idsKey && previewState.items.length === ids.length;
      try {
        let items = previewState.items;
        if (!haveItems) {
          setPreviewStatus('正在读取题目原文…', '');
          items = await loadExportItems(ids);
          if (seq !== composePreview.seq || !isComposeWorkspaceOpen()) return;
          previewState.items = items;
          composePreview.itemsKey = idsKey;
        }
        setPreviewStatus(`正在排版 ${items.length} 道题…`, '');
        postPreviewPayload();
      } catch (error) {
        if (seq !== composePreview.seq) return;
        previewState.items = [];
        previewState.pageCount = 0;
        composePreview.itemsKey = '';
        composePreview.payloadKey = '';
        const message = error && error.message ? error.message : '读取题目失败';
        setPreviewStatus(message, 'error');
        showToast(message, 'error');
      }
    }

    // 打开组卷工作台时调用：先把预览页拉起来，跟读取题目原文并行跑。
    async function openBasketPreview() {
      ensurePreviewFrameLoaded();
      return refreshComposePreview();
    }

    // 组卷工作台右侧实时预览入口（openBasketPreview 的语义化别名）。
    function openComposeWorkspacePreview() {
      return openBasketPreview();
    }

    // 左侧清单增删/调序后，把右侧预览同步过去（60ms 合并连续点击）。
    function scheduleComposePreviewSync() {
      if (!isComposeWorkspaceOpen()) return;
      const idsKey = Array.from(basketQuestionIds).map(String).join(',');
      if (idsKey === composePreview.itemsKey && previewState.items.length === basketQuestionIds.size) return;
      clearTimeout(composePreview.timer);
      composePreview.timer = setTimeout(() => { void refreshComposePreview(); }, 60);
    }

    // 排版设置改了，右侧预览跟着改 —— 设置栏和预览同时看得见才对得上。
    function onExportOptionsChanged() {
      // 选了「自定义…」才把毫米输入框放出来。
      const select = document.getElementById('exportAnswerSpace');
      const custom = document.getElementById('exportAnswerSpaceCustom');
      if (select && custom) custom.classList.toggle('hidden', select.value !== 'custom');
      syncExportPaperLabels();
      updateScoringUiSummary();
      // 工作台没开着的时候改设置，屏幕上那份卷已经作废了，页数也跟着作废。
      // 不作废的话，导出会拿旧页数去跟后台对不上，白白把老师挡在门外。
      if (!isComposeWorkspaceOpen()) { previewState.pageCount = 0; return; }
      if (!basketQuestionIds.size) return;
      const idsKey = Array.from(basketQuestionIds).map(String).join(',');
      if (composePreview.itemsKey === idsKey && previewState.items.length === basketQuestionIds.size) {
        previewState.pageCount = 0;
        setPreviewStatus('正在按新设置排版…', '');
        postPreviewPayload();
      } else {
        void refreshComposePreview();
      }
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
        else if (isComposeWorkspaceOpen() && basketQuestionIds.size) void refreshComposePreview();
        return;
      }
      if (data.type === 'qbc:eagle-print-preview-result') {
        composePreview.pendingOverrideRender = false;
        previewState.pageCount = Number(data.page_count) || 0;
        const waiters = composePreview.waiters.splice(0);
        waiters.forEach(done => done());
        if (data.error) { setPreviewStatus(data.error, 'error'); return; }
        if (!previewState.pageCount && !previewState.items.length) {
          setPreviewStatus('试题篮是空的，先去选题吧', '');
          return;
        }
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
        // NOTE: 预览页发出覆写后会立刻自行重排；同步刷新 payloadKey 并标记重排进行中，
        // 避免老师刚拖完图马上点导出时读到旧页数/旧实测宽，或触发多余的二次重排。
        composePreview.pendingOverrideRender = true;
        previewState.pageCount = 0;
        const titleNow = (document.getElementById('paperMainTitle')?.value || '练习').trim() || '练习';
        composePreview.payloadKey = composePayloadKey(previewState.items, collectExportPrintOptions(), titleNow);
        return;
      }
    });

    function renderBasketModalList(opts = {}) {
      const container = document.getElementById('basketModalItemList');
      if (!container) return;

      if (basketQuestionIds.size === 0) {
        basketGuidingState.idsKey = '';
        basketGuidingState.edges = [];
        basketGuidingState.missingCount = 0;
        container.innerHTML = `
          <div class="py-16 text-center text-slate-400">
            <span class="text-2xl block mb-2">🧺</span>
            <p class="text-xs">试题篮目前是空的</p>
            <p class="text-[11px] text-slate-400 mt-1">在题库浏览中点击试题右下角「+ 试题篮」即可加入组卷</p>
          </div>
        `;
        scheduleComposePreviewSync();
        return;
      }

      if (!opts.skipGuidingRefresh && basketGuidingState.idsKey !== basketIdsKey()) {
        void refreshBasketGuidingSummary();
      }

      // 按试题篮顺序展示，确保上下调序和「按选题顺序混排」所见即所得。
      const basketList = Array.from(basketQuestionIds)
        .map(id => questionsData.find(q => String(q.id) === String(id)))
        .filter(Boolean);
      if (basketList.length < basketQuestionIds.size) {
        const loadedIds = new Set(basketList.map(q => String(q.id)));
        const missingIds = Array.from(basketQuestionIds).map(String).filter(id => !loadedIds.has(id));
        void ensureBasketQuestionsCached(missingIds);
      }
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

      const basketTypeChoices = [
        ['single_choice', '单选', '单选题'],
        ['multiple_choice', '多选', '多选题'],
        ['fill_blank', '填空', '填空题'],
        ['true_false', '判断', '判断题'],
        ['free_response', '解答', '解答题']
      ];
      const alertBanner = undecided.length > 0 ? `
        <div class="p-2.5 mb-2 rounded-xl border border-amber-200/90 bg-amber-50/90 text-amber-950 text-[11px] space-y-2">
          <div class="leading-relaxed">
            <strong>提醒：</strong>篮中有 <strong>${undecided.length}</strong> 题为「题型未定」。按题型归组时未定题会落入“其他”，且解答题不会自动留白。点一下即可补选题型（自动保存回题库），或切换右侧为「按选题顺序混排」。
          </div>
          <div class="flex flex-wrap items-center gap-1.5">
            <span class="text-amber-900/80 font-medium">一键全设：</span>
            <div class="inline-flex items-center p-0.5 rounded-lg bg-white/90 border border-amber-200 gap-0.5">
              ${basketTypeChoices.map(([code, short, full]) => `
                <button type="button" onclick="applyBasketBulkQuestionType('${code}')" title="把 ${undecided.length} 道未定题全部设为${full}" class="px-2 py-0.5 rounded-md text-[11px] font-semibold text-slate-700 hover:bg-emerald-50 hover:text-emerald-800 transition-colors cursor-pointer">${short}</button>
              `).join('')}
            </div>
            ${currentGroupMode !== 'basket_order' ? `
              <button type="button" onclick="switchExportGroupMode('basket_order')" class="px-2 py-1 rounded-lg border border-amber-300 bg-white hover:bg-amber-100 text-amber-900 font-medium cursor-pointer ml-auto">
                改用按选题顺序混排
              </button>
            ` : '<span class="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 font-medium ml-auto">已启用：按选题顺序混排</span>'}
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
                ${qName ? `<span class="px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-800 border border-emerald-200/80 font-bold text-[11px] shrink-0 max-w-[160px] truncate" data-tip-title="${escapeHtml(qName)}" data-tip-when-truncated="1">${escapeHtml(qName)}</span>` : ''}
                ${isUnknown
                  ? `<span role="group" aria-label="快捷设置题型" class="inline-flex items-center gap-0.5 p-0.5 rounded-lg border border-amber-300 bg-amber-50/90">
                      <span class="px-1 text-[10px] font-semibold text-amber-800">未定</span>
                      ${basketTypeChoices.map(([code, short, full]) => `
                        <button type="button" onclick="saveBasketQuestionType('${q.id}', '${code}')" title="设为${full}并保存回题库" class="px-1.5 py-0.5 rounded-md bg-white/90 hover:bg-emerald-600 hover:text-white text-slate-700 text-[10.5px] font-semibold transition-colors cursor-pointer">${short}</button>
                      `).join('')}
                    </span>`
                  : `<span class="text-slate-400 font-medium">· ${escapeHtml(q.questionType)}</span>`
                }
                <span class="text-amber-500 font-bold">${q.difficultyStars > 0 ? '★'.repeat(q.difficultyStars) : ''}</span>
                ${renderUsageBadgeHtml(q)}
              </div>
              <p class="truncate text-slate-600 text-xs font-serif min-w-0"${q.isSourceImage ? '' : ` data-tip-title="${escapeHtml((q.rawStem || '').replace(/\n+/g, ' '))}" data-tip-when-truncated="1" data-tip-math="1"`}>${inlineStemPreview(q)}</p>
            </div>
          </div>
          <div class="flex items-center gap-1 shrink-0">
            ${scoringEnabled ? `<input type="number" min="0" max="200" step="0.5" value="${escapeHtml(overrideVal)}" placeholder="${formatStage4ScoreText(defaultScore)}" aria-label="第 ${idx + 1} 题分值" onchange="setBasketQuestionScore('${q.id}', this.value)" class="w-14 px-1.5 py-0.5 border border-slate-200 rounded bg-white text-[11px] text-right font-mono focus:border-emerald-500 outline-none"><span class="text-[10px] text-slate-400 mr-1">分</span>` : ''}
            ${Array.isArray(q.variantPeers) && q.variantPeers.length > 0 ? `<button onclick="swapBasketVariant('${q.id}')" class="px-1.5 py-0.5 text-[11px] font-semibold text-indigo-700 bg-indigo-50 hover:bg-indigo-100 border border-indigo-200 rounded cursor-pointer mr-1" title="一键替换为同源变式题组的下一道（位置保持不变）">🔄 换变式</button>` : ''}
            <button onclick="moveBasketItem('${q.id}', -1)" class="p-1 text-slate-400 hover:text-slate-700 hover:bg-slate-100 rounded cursor-pointer" aria-label="上移">↑</button>
            <button onclick="moveBasketItem('${q.id}', 1)" class="p-1 text-slate-400 hover:text-slate-700 hover:bg-slate-100 rounded cursor-pointer" aria-label="下移">↓</button>
            <button onclick="toggleBasketItem('${q.id}'); renderBasketModalList();" class="p-1 text-rose-500 hover:text-rose-700 hover:bg-rose-50 rounded ml-1 cursor-pointer" aria-label="移出试题篮">✕</button>
          </div>
        </div>
      `;
      }).join('');

      const missingGuidingBanner = basketGuidingState.missingCount > 0 ? `
        <div class="p-2.5 mb-2 rounded-lg border border-indigo-200 bg-indigo-50/90 text-indigo-950 text-[11px] flex flex-wrap items-center justify-between gap-2">
          <div>
            <strong>讲义引导链提示：</strong>当前主线题还有 <strong>${basketGuidingState.missingCount}</strong> 道关联引导子问尚未加入试题篮。
          </div>
          <button type="button" onclick="expandBasketGuidingChain()" class="px-2.5 py-1 rounded bg-indigo-600 hover:bg-indigo-700 text-white font-semibold cursor-pointer shrink-0">
            补齐全部引导子问（+${basketGuidingState.missingCount} 题）
          </button>
        </div>
      ` : '';

      container.innerHTML = missingGuidingBanner + recentUsedBanner + alertBanner + rowsHtml;
      updateScoringUiSummary();
      triggerKaTeX(container);
      scheduleComposePreviewSync();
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

    async function applyBasketBulkQuestionType(explicitType) {
      const sel = document.getElementById('basketBulkTypeSelect');
      const newType = explicitType || sel?.value;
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
      const count = basketQuestionIds.size;
      // 不用浏览器原生 confirm（那块系统灰框和整套工作台风格割裂，截图里很突兀）。
      // 复用工作台已有的统一确认弹窗：标题、影响说明、主按钮都跟着工作台样式走。
      openDeleteConfirmModal({
        title: '清空试题篮？',
        summary: `确定要清空试题篮中的全部 ${count} 道题吗？`,
        impacts: [
          '只清空这次组卷已选的题目；题库里的题目不会删除',
          '已导出的 Word / PDF 文件不受影响',
          '清空后要重新选题，才能继续组卷导出'
        ],
        confirmLabel: '清空试题篮',
        onConfirm: () => {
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
      });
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
      const groupMode = ['basket_order', 'handout_tree'].includes(groupModeRaw) ? groupModeRaw : 'by_type';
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
        option_layout: ['auto', 'four', 'two', 'vertical', 'tab'].includes(optionLayout) ? optionLayout : 'auto',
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
          basketGuidingState.idsKey = ids.map(String).join(',');
          basketGuidingState.edges = Array.isArray(body?.guiding_edges) ? body.guiding_edges : [];
          basketGuidingState.missingCount = Number(body?.missing_guiding_count) || 0;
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

    // 导出完成后在顶栏状态条给两个并列入口：直接打开文件 / 打开所在文件夹并选中文件。
    let lastSavedExport = null;
    function setExportOpenFolderVisible(visible) {
      const row = document.getElementById('exportOpenFolderRow');
      if (row) row.classList.toggle('hidden', !visible);
      if (visible && lastSavedExport) {
        const btn = document.getElementById('exportOpenFileBtn');
        if (btn) {
          const ext = String(lastSavedExport.filename || '').split('.').pop().toLowerCase();
          btn.textContent = ext === 'docx' ? '📝 打开 Word'
            : ext === 'pdf' ? '📄 打开 PDF'
              : ext === 'zip' ? '📦 打开压缩包' : '📄 打开文件';
        }
      }
    }

    async function openBasketExportFile(btn) {
      const token = lastSavedExport?.file_token;
      if (!token) {
        showToast('导出记录已过期，请重新导出后再直接打开', 'error');
        return;
      }
      if (btn) btn.disabled = true;
      try {
        const data = await eagleApiPost(
          '/api/export-preferences/open',
          { target: 'launch', file_token: token },
          '打不开导出的文件，请检查文件是否还在。'
        );
        if (!data?.opened) throw new Error('这个文件打不开，请检查是否还在导出文件夹里。');
      } catch (error) {
        showToast((error && error.message) || '打不开导出的文件', 'error');
      } finally {
        if (btn) btn.disabled = false;
      }
    }

    // 文件走了浏览器下载（没设导出目录，或目录写入失败回退）：页面不知道文件落在哪，
    // 只能照实说，并给出「设置导出位置」入口。
    function setExportSetFolderVisible(visible) {
      const row = document.getElementById('exportSetFolderRow');
      if (row) row.classList.toggle('hidden', !visible);
    }

    async function openBasketExportFolder(btn) {
      if (btn) btn.disabled = true;
      try {
        let data = null;
        const token = lastSavedExport?.file_token;
        if (token) {
          try {
            // 优先让资源管理器打开目录并选中刚才导出的文件，而不是只打开文件夹。
            data = await eagleApiPost(
              '/api/export-preferences/open',
              { target: 'file', file_token: token },
              '打不开导出位置，请检查文件是否还在。'
            );
            // 回执在有效期内可复用：点完文件夹还能接着点「打开文件」。
          } catch (_) { data = null; }
        }
        if (!data?.opened) {
          data = await eagleApiPost(
            '/api/export-preferences/open',
            { target: 'directory' },
            '打不开导出文件夹，请检查文件夹是否还在。'
          );
        }
        if (!data?.opened) throw new Error('这个位置打不开，请检查文件夹是否还在。');
      } catch (error) {
        showToast((error && error.message) || '打不开导出文件夹', 'error');
      } finally {
        if (btn) btn.disabled = false;
      }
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
      const formatLabel = typeof exportFormatLabel === 'function' ? exportFormatLabel(format) : (format === 'pdf' ? 'PDF' : 'Word');
      setExportBusy(true);
      if (typeof setExportProgress === 'function') {
        setExportProgress(true, format, `正在读取 ${ids.length} 道题的原文…`);
      }
      setExportOpenFolderVisible(false);
      setExportSetFolderVisible(false);
      setExportStatus(`正在导出 ${formatLabel}：正在读取题目原文并排版，请稍等…`);
      try {
        const items = await loadExportItems(ids);
        // 点「导出」就直接出文件，但先确保右侧预览排的是同一份卷：
        // Word 的实测栏数 / 图宽来自这份预览，PDF 的页数核对也要它。
        // 预览还没跟上（刚改完设置、刚换题）就先同步一次，最多等 8 秒，超时也照常导出。
        if (isComposeWorkspaceOpen()) {
          try {
            previewState.items = items;
            composePreview.itemsKey = ids.map(String).join(',');
            const optionsNow = collectExportPrintOptions();
            const titleNow = (document.getElementById('paperMainTitle')?.value || '练习').trim() || '练习';
            const wantKey = composePayloadKey(items, optionsNow, titleNow);
            if (previewState.ready && composePreview.pendingOverrideRender) {
              setExportStatus(`正在导出 ${formatLabel}：等待预览排版落地…`);
              if (typeof setExportProgressDetail === 'function') setExportProgressDetail('正在同步你刚刚调整的配图位置与大小…');
              await waitForPreviewResult(8000);
            } else if (previewState.ready && (composePreview.payloadKey !== wantKey || previewState.pageCount <= 0)) {
              setPreviewStatus(`正在同步预览再导出（${items.length} 道题）…`, '');
              setExportStatus(`正在导出 ${formatLabel}：先把最新排版同步到预览…`);
              if (typeof setExportProgressDetail === 'function') setExportProgressDetail('正在把最新的排版设置同步到预览…');
              const settled = waitForPreviewResult(8000);
              postPreviewPayload();
              await settled;
            }
          } catch (syncError) { /* 预览同步失败不拦导出：后端仍按同一套排版引擎排版 */ }
        }
        setExportStatus(`正在导出 ${formatLabel}：正在排版 ${items.length} 道题并生成文件…`);
        if (typeof setExportProgressDetail === 'function') {
          setExportProgressDetail(`正在排版 ${items.length} 道题（公式与配图不少，通常要几秒）…`);
        }
        // 看过预览才把页数带过去：后台排出来不是同一份卷，就拒发并让老师重新预览。
        // 篮里换了题、或者预览早就作废了，这种不带，免得白挡老师一次。
        const previewIds = previewState.items.map((item) => String(item.id));
        const currentIds = items.map((item) => String(item.id));
        const previewMatches = previewIds.length === currentIds.length
          && previewIds.every((id) => currentIds.includes(id));
        const printOpts = collectExportPrintOptions();
        if (typeof setExportProgressDetail === 'function') {
          setExportProgressDetail(format === 'pdf'
            ? '正在按预览的分页生成 PDF（逐页渲染公式与配图）…'
            : format === 'split'
              ? '正在生成题目卷与答案卷两个文档，并打成压缩包…'
              : '正在生成可继续编辑的 Word 文档…');
        }
        const result = await window.ExamExport.download(items, {
          title,
          print_options: { ...printOpts, guiding_edges: basketGuidingState.edges },
          solutions: {},
          format,
          ...(format === "pdf" && previewState.pageCount > 0 && previewMatches
            ? { preview_page_count: previewState.pageCount, preview_device_pixel_ratio: window.devicePixelRatio || 1 }
            : {})
        });
        if (printOpts.record_usage) {
          void refreshUsageSummariesFromServer();
        }
        const count = result.question_count || items.length;
        const suffix = result.warning ? `（${result.warning}）` : '';
        const pageNote = format === 'pdf' && previewState.pageCount > 0 && previewMatches
          ? `，共 ${previewState.pageCount} 页`
          : '';
        if (result.saved) {
          lastSavedExport = result;
          setExportStatus(`已导出 ${formatLabel}：${count} 道题${pageNote}${suffix}，文件在 ${result.path}`, 'ok');
          setExportOpenFolderVisible(true);
        } else {
          lastSavedExport = null;
          setExportStatus(
            `已导出 ${formatLabel}：${count} 道题${pageNote}${suffix}，文件 ${result.filename} 由浏览器下载，通常在系统的“下载”文件夹（请看浏览器的下载记录）；想让文件直接保存到指定位置，请先设置导出文件夹。`,
            'ok'
          );
          setExportOpenFolderVisible(false);
          setExportSetFolderVisible(true);
        }
        showToast(`${format === 'pdf' ? 'PDF' : format === 'split' ? '题目卷+答案卷' : 'Word'} 导出完成`, 'success');
      } catch (error) {
        const message = error && error.message ? error.message : '导出失败，请重试';
        setExportOpenFolderVisible(false);
        setExportSetFolderVisible(false);
        setExportStatus(`${formatLabel} 没导出：${message}`, 'error');
        showToast(message, 'error');
      } finally {
        setExportBusy(false);
        if (typeof setExportProgress === 'function') setExportProgress(false, format);
      }
    }


    // 「导出」折叠菜单：悬停 / 键盘聚焦由 CSS 展开；这里补三件事——
    // 1) 选了一项后立刻收起（鼠标仍停在上面时 :hover 会让它一直开着）；
    // 2) 触屏没有悬停，点触发按钮切换展开；
    // 3) 鼠标离开或点到菜单外，恢复默认折叠。
    function initBasketExportMenu() {
      const menu = document.getElementById('exportMenu');
      if (!menu || menu.dataset.ready) return;
      menu.dataset.ready = '1';
      const trigger = document.getElementById('exportMenuTrigger');
      const reset = () => {
        menu.removeAttribute('data-collapsed');
        menu.removeAttribute('data-open');
        if (menu.contains(document.activeElement)) document.activeElement.blur();
      };
      menu.addEventListener('mouseleave', reset);
      // 键盘 Tab 回到菜单时取消「已收起」状态，让它能再次展开（鼠标点击不走这里）。
      menu.addEventListener('focusin', (event) => {
        if (event.target.matches?.(':focus-visible')) menu.removeAttribute('data-collapsed');
      });
      menu.addEventListener('click', (event) => {
        if (event.target.closest('.bkm-menu-item')) {
          menu.setAttribute('data-collapsed', '1');
          menu.removeAttribute('data-open');
          document.activeElement?.blur?.();
        }
      });
      if (trigger) {
        trigger.addEventListener('click', () => {
          if (menu.hasAttribute('data-open')) {
            menu.removeAttribute('data-open');
            menu.setAttribute('data-collapsed', '1');
          } else {
            menu.removeAttribute('data-collapsed');
            menu.setAttribute('data-open', '1');
          }
        });
      }
      document.addEventListener('click', (event) => {
        if (!menu.contains(event.target)) reset();
      });
      menu.addEventListener('keydown', (event) => {
        if (event.key === 'Escape' && menu.contains(document.activeElement)) {
          menu.setAttribute('data-collapsed', '1');
          document.activeElement.blur();
          event.stopPropagation();
        }
      });
    }
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', initBasketExportMenu);
    } else {
      initBasketExportMenu();
    }

// 两个出口共用同一份选择。每次新建对话框，不记住上次的授权。
async function chooseCommunityFields(api, scope, options = {}) {
  if (document.getElementById('communityFieldsDialog')) return null;
  const dialog = document.createElement('dialog');
  dialog.id = 'communityFieldsDialog';
  dialog.setAttribute('aria-labelledby', 'communityFieldsTitle');
  dialog.innerHTML = `
    <form method="dialog">
      <h3 id="communityFieldsTitle">这次要一起分享什么？</h3>
      <p data-scope>正在统计所选题目…</p>
      <div data-rows></div>
      <p data-summary aria-live="polite"></p>
      <footer><button value="cancel" autofocus>取消</button>
        <button value="share" disabled>${options.exportOnly ? '导出社区题包' : '确认并上传'}</button>
      </footer>
    </form>`;
  document.body.append(dialog);
  const closed = new Promise(resolve => dialog.addEventListener('close', resolve, {once: true}));
  const abort = new AbortController();
  dialog.addEventListener('close', () => abort.abort(), {once: true});
  dialog.addEventListener('keydown', event => event.stopPropagation());
  const boxes = {};
  const selected = () => Object.keys(boxes).filter(key => boxes[key].checked);
  try {
    dialog.showModal();
    const resp = await fetch(api + '/api/backup/community-counts', {
      method: 'POST', headers: {'Content-Type': 'application/json', 'X-QB-Request': '1'},
      body: JSON.stringify(scope), signal: abort.signal
    });
    const {published, drafts, error} = await resp.json();
    if (!resp.ok || !published || !drafts) throw new Error(error || '无法统计分享内容，请重试。');
    if (!dialog.open) return null;
    dialog.querySelector('[data-scope]').textContent =
      '已入库 ' + published.total + ' 题，含题面、配图、解析和标签。以下内容可选。';
    const labels = {links: '参考链接（含视频时间点）', display_name: '自定义名称', note: '个人备注'};
    const countLabels = {};
    function row(key, title) {
      const label = document.createElement('label');
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.name = key;
      boxes[key] = box;
      countLabels[key] = document.createElement('small');
      label.append(box, document.createTextNode(title), countLabels[key]);
      dialog.querySelector('[data-rows]').append(label);
    }
    if (scope.paper_ids && drafts.total) {
      row('drafts', '未入库题卡（含草稿和识读内容）');
      countLabels.drafts.textContent = drafts.total + ' 题';
    }
    for (const [key, title] of Object.entries(labels)) row(key, title);
    if (options.exportOnly) row('originals', '附带原卷（我确认有权分享）');
    function update() {
      const extra = boxes.drafts?.checked ? drafts : null;
      const summary = [];
      if (extra) summary.push('未入库 ' + extra.total + ' 题');
      for (const key of Object.keys(labels)) {
        const n = published[key] + (extra?.[key] || 0);
        const unit = key === 'links' ? ' 条' : ' 题';
        countLabels[key].textContent = n + unit;
        boxes[key].disabled = !n;
        if (!n) boxes[key].checked = false;
        if (boxes[key].checked) summary.push(labels[key].split('（')[0] + ' ' + n + unit);
      }
      if (options.oneNote) summary.push('OneNote 笔记');
      const original = options.originals || boxes.originals?.checked;
      if (original) summary.push('原卷');
      dialog.querySelector('[data-summary]').textContent =
        (summary.length ? '另含 ' + summary.join('、') : '不附带上述可选内容。') +
        (original ? '。原卷可能包含未入库题目的原文。' : '');
      dialog.querySelector('[value="share"]').disabled = !(published.total || extra);
    }
    dialog.addEventListener('change', update);
    update();
    await closed;
    if (dialog.returnValue !== 'share') return null;
    return {share_fields: selected().filter(key => key !== 'originals'),
      include_originals: Boolean(options.originals || boxes.originals?.checked)};
  } catch (err) {
    if (abort.signal.aborted) return null;
    throw err;
  } finally {
    dialog.remove();
  }
}
