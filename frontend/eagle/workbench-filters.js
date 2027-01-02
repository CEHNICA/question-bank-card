// workbench-filters.js —— 从 eagle/workbench.js 拆出的筛选、排序、切片加载、视图模式与虚拟列表控制模块（#109）。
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
      if (s.missingAnswer && q.hasAnswer) return false;
      if (s.hasAnalysis && !q.hasAnalysis) return false;
      if (s.missingAnalysis && q.hasAnalysis) return false;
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
          } else if (filterState.folderType === 'custom' && typeof readCustomSmartFolders === 'function') {
            const activeCustomId = String(folderTreeState?.activeId || '').startsWith('custom:')
              ? String(folderTreeState.activeId).slice('custom:'.length)
              : '';
            const activeCustom = activeCustomId
              ? readCustomSmartFolders().find(x => x && String(x.id) === activeCustomId)
              : null;
            const customTitle = activeCustom ? activeCustom.name : '当前智能文件夹';
            const customRuleSummary = typeof summarizeSmartFolderFilter === 'function'
              ? summarizeSmartFolderFilter(activeCustom ? activeCustom.filter : {})
              : '请检查智能文件夹规则条件';
            const extraCount = (activeCustom && typeof countExtraCustomSmartFilters === 'function')
              ? countExtraCustomSmartFilters(activeCustom.filter).total
              : 0;
            const safeActiveCustomId = typeof escapeInlineJsArg === 'function'
              ? escapeInlineJsArg(activeCustomId)
              : activeCustomId.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
            const editCustomRuleBtn = activeCustom
              ? `<button type="button" onclick="openSmartFolderModal({ mode: 'edit', customId: '${safeActiveCustomId}' })" class="inline-flex items-center gap-1 px-3.5 py-1.5 rounded-lg text-xs text-white bg-emerald-600 hover:bg-emerald-700 font-semibold cursor-pointer transition-colors">编辑智能文件夹规则</button>`
              : '';
            const clearCustomExtraBtn = (activeCustom && extraCount > 0)
              ? `<button type="button" onclick="applyCustomSmartFolder('${safeActiveCustomId}', true)" class="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs text-indigo-700 bg-indigo-50 hover:bg-indigo-100 border border-indigo-200 font-medium cursor-pointer transition-colors">清除附加筛选</button>`
              : '';
            emptyHtml = `
              <div class="eagle-empty-wrap">
                <div class="eagle-empty-card space-y-2.5">
                  <div class="eagle-empty-icon is-filter">
                    <svg class="w-6 h-6" fill="none" viewBox="0 0 24 24" stroke="currentColor" aria-hidden="true">
                      <path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.8" d="M5 5a2 2 0 012-2h10a2 2 0 012 2v16l-7-3.5L5 21V5z"/>
                    </svg>
                  </div>
                  <p class="text-sm font-semibold text-slate-800">「${escapeHtml(customTitle)}」暂无匹配试题</p>
                  <p class="text-xs text-slate-500 leading-relaxed">当前规则：${escapeHtml(customRuleSummary)}</p>
                  <div class="pt-1 flex items-center justify-center gap-2 flex-wrap">
                    ${editCustomRuleBtn}
                    ${clearCustomExtraBtn}
                    <button type="button" onclick="resetAllFilters()" class="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs text-slate-600 bg-white hover:bg-slate-50 border border-slate-200 font-medium cursor-pointer transition-colors">返回全部题库</button>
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
            <div class="flex flex-wrap gap-1 items-center" data-q-tags-row="1">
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
