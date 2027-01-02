// workbench-filter-ui.js —— 从 eagle/workbench.js 拆出的筛选条件胶囊、更多筛选面板与标签管理中心弹窗模块（#109）。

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

    /**
     * 获取当前激活的自定义智能文件夹内置筛选条件。
     * 用于去重渲染顶栏芯片与筛选徽标，避免把智能文件夹自身条件重复算作额外筛选。
     */
    function getActiveCustomSmartFilter() {
      if (typeof folderTreeState === 'undefined' || !folderTreeState) return null;
      const activeId = String(folderTreeState.activeId || '');
      if (!activeId.startsWith('custom:')) return null;
      if (typeof filterState !== 'undefined' && filterState && filterState.folderType && filterState.folderType !== 'custom') {
        return null;
      }
      if (typeof readCustomSmartFolders !== 'function') return null;
      const customId = activeId.slice('custom:'.length);
      const found = readCustomSmartFolders().find(x => x && String(x.id) === customId);
      return (found && found.filter && typeof found.filter === 'object') ? found.filter : null;
    }

    function countExtraCustomSmartFilters(customBase) {
      const base = customBase || null;
      const toSet = (arr) => new Set((Array.isArray(arr) ? arr : []).map(String));
      const baseSelTags = base ? toSet(base.selectedTagIds) : null;
      const baseExclTags = base ? toSet(base.excludedTagIds) : null;
      const baseTypes = base ? toSet(base.questionTypes) : null;
      const baseStars = base ? toSet(base.difficultyStars) : null;
      const tagCount = (filterState.selectedTagIds || []).filter(id => !baseSelTags || !baseSelTags.has(String(id))).length;
      const exclTagCount = (filterState.excludedTagIds || []).filter(id => !baseExclTags || !baseExclTags.has(String(id))).length;
      const tagAgeCount = filterState.tagAgePreset && (!base || filterState.tagAgePreset !== (base.tagAgePreset || '')) ? 1 : 0;
      const typeCount = (filterState.questionTypes || []).filter(t => !baseTypes || !baseTypes.has(String(t))).length;
      const exactStarCount = (filterState.difficultyStars || []).filter(s => !baseStars || !baseStars.has(String(s))).length;
      const minStarCount = filterState.difficultyMinStar && (!base || Number(filterState.difficultyMinStar) !== Number(base.difficultyMinStar || 0)) ? 1 : 0;
      const statusCount = (
        (filterState.hasAnswer && (!base || !base.hasAnswer) ? 1 : 0) +
        (filterState.missingAnswer && (!base || !base.missingAnswer) ? 1 : 0) +
        (filterState.hasAnalysis && (!base || !base.hasAnalysis) ? 1 : 0) +
        (filterState.missingAnalysis && (!base || !base.missingAnalysis) ? 1 : 0) +
        (filterState.hasOneNote && (!base || !base.hasOneNote) ? 1 : 0) +
        (filterState.bodyMode && (!base || filterState.bodyMode !== (base.bodyMode || '')) ? 1 : 0)
      );
      const dateSame = Boolean(
        base &&
        (filterState.datePreset || '') === (base.datePreset || '') &&
        (filterState.dateFrom || '') === (base.dateFrom || '') &&
        (filterState.dateTo || '') === (base.dateTo || '')
      );
      const dateCount = filterState.datePreset && !dateSame ? 1 : 0;
      const usageCount = filterState.excludeUsedMode && (!base || filterState.excludeUsedMode !== (base.excludeUsedMode || '')) ? 1 : 0;
      return {
        tag: tagCount + exclTagCount + tagAgeCount,
        type: typeCount,
        star: exactStarCount + minStarCount,
        status: statusCount,
        date: dateCount,
        usage: usageCount,
        total: tagCount + exclTagCount + tagAgeCount + typeCount + exactStarCount + minStarCount + statusCount + dateCount + usageCount
      };
    }

    function countContentFilters() {
      const customBase = typeof getActiveCustomSmartFilter === 'function' ? getActiveCustomSmartFilter() : null;
      if (customBase && typeof countExtraCustomSmartFilters === 'function') {
        return countExtraCustomSmartFilters(customBase).total;
      }
      return (
        (filterState.selectedTagIds || []).length +
        (filterState.excludedTagIds || []).length +
        (filterState.tagAgePreset ? 1 : 0) +
        (filterState.questionTypes || []).length +
        (filterState.difficultyStars || []).length +
        (filterState.difficultyMinStar ? 1 : 0) +
        (filterState.hasAnswer ? 1 : 0) +
        (filterState.missingAnswer ? 1 : 0) +
        (filterState.hasAnalysis ? 1 : 0) +
        (filterState.missingAnalysis ? 1 : 0) +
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
      const customBase = typeof getActiveCustomSmartFilter === 'function' ? getActiveCustomSmartFilter() : null;
      if (customBase && typeof countExtraCustomSmartFilters === 'function') {
        const extraBadges = countExtraCustomSmartFilters(customBase);
        setBadge('pillBadgeTag', extraBadges.tag, 'bg-emerald-500');
        setBadge('pillBadgeType', extraBadges.type, 'bg-sky-500');
        setBadge('pillBadgeStar', extraBadges.star, 'bg-amber-500');
        setBadge('pillBadgeStatus', extraBadges.status, 'bg-teal-500');
        setBadge('pillBadgeDate', extraBadges.date, 'bg-violet-500');
        setBadge('pillBadgeUsage', extraBadges.usage, 'bg-amber-500');
        setBadge('filterPanelBadge', extraBadges.total, 'bg-emerald-500');
        return;
      }
      setBadge('pillBadgeTag', filterState.selectedTagIds.length + filterState.excludedTagIds.length + (filterState.tagAgePreset ? 1 : 0), 'bg-emerald-500');
      setBadge('pillBadgeType', filterState.questionTypes.length, 'bg-sky-500');
      setBadge('pillBadgeStar', filterState.difficultyStars.length + (filterState.difficultyMinStar ? 1 : 0), 'bg-amber-500');
      setBadge('pillBadgeStatus', (filterState.hasAnswer ? 1 : 0) + (filterState.missingAnswer ? 1 : 0) + (filterState.hasAnalysis ? 1 : 0) + (filterState.missingAnalysis ? 1 : 0) + (filterState.hasOneNote ? 1 : 0) + (filterState.bodyMode ? 1 : 0), 'bg-teal-500');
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
      const wasCustomSmart = filterState.folderType === 'custom' || String(folderTreeState.activeId || '').startsWith('custom:');
      const covers = folderCoversPaperChip(folderNode);
      folderTreeState.activeId = 'all';
      filterState.folderType = 'all';
      filterState.userFolderId = '';
      filterState.folderPaperIds = [];
      filterState.folderTagIds = [];
      filterState.folderSections = [];
      if (covers || wasCustomSmart) {
        filterState.paperId = '';
        filterState.paperName = '';
      }
      if (wasCustomSmart) {
        filterState.smartFilter = '';
        filterState.recentWindow = '';
        filterState.recentOnlyOneNote = false;
        if (typeof clearCustomSmartFolderCriteria === 'function') {
          clearCustomSmartFolderCriteria();
        } else {
          filterState.selectedTagIds = [];
          filterState.excludedTagIds = [];
          filterState.tagLogic = 'and';
          filterState.tagAgePreset = '';
          filterState.questionTypes = [];
          filterState.difficultyStars = [];
          filterState.difficultyMinStar = null;
          filterState.hasAnswer = false;
          filterState.missingAnswer = false;
          filterState.hasAnalysis = false;
          filterState.missingAnalysis = false;
          filterState.hasOneNote = false;
          filterState.bodyMode = '';
          filterState.chapter = '';
          filterState.datePreset = '';
          filterState.dateFrom = '';
          filterState.dateTo = '';
          filterState.excludeUsedMode = '';
          filterState.keyword = '';
        }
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
        filterState.missingAnswer ||
        filterState.hasAnalysis ||
        filterState.missingAnalysis ||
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
      const customBase = (folderNode && folderNode.type === 'custom')
        ? ((typeof getActiveCustomSmartFilter === 'function' ? getActiveCustomSmartFilter() : null)
          || (typeof readCustomSmartFolders === 'function'
            ? (readCustomSmartFolders().find(x => x && String(x.id) === String(folderNode.customId || String(folderTreeState.activeId || '').slice(7)))?.filter || null)
            : null))
        : null;
      const toStrSet = (arr) => new Set((Array.isArray(arr) ? arr : []).map(String));
      const baseSelTagSet = customBase ? toStrSet(customBase.selectedTagIds) : null;
      const baseExclTagSet = customBase ? toStrSet(customBase.excludedTagIds) : null;
      const baseTypeSet = customBase ? toStrSet(customBase.questionTypes) : null;
      const baseStarSet = customBase ? toStrSet(customBase.difficultyStars) : null;
      const paperCoveredByFolder = folderCoversPaperChip(folderNode)
        || Boolean(customBase && filterState.paperId && String(filterState.paperId) === String(customBase.paperId || ''));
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
        const isCustomSmartNode = folderNode.type === 'custom';
        if (isCustomSmartNode) {
          const customNodeId = String(folderNode.customId || String(folderTreeState.activeId || '').slice('custom:'.length));
          const safeCustomNodeId = customNodeId.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
          const customRuleTip = typeof summarizeSmartFolderFilter === 'function'
            ? ('规则：' + summarizeSmartFolderFilter(customBase || {}))
            : '';
          const customTipAttr = customRuleTip
            ? `data-tip-title="${escapeHtml(folderFull)}" data-tip-body="${escapeHtml(customRuleTip)}" data-tip-always="1"`
            : `data-tip-title="${escapeHtml(folderFull)}" data-tip-when-truncated="1"`;
          html += `
            <span class="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-900 border border-indigo-200 text-xs max-w-[260px]">
              <span class="truncate min-w-0" ${customTipAttr}>${escapeHtml(shortFilterLabel(folderFull))}</span>
              <button type="button" onclick="openSmartFolderModal({ mode: 'edit', customId: '${safeCustomNodeId}' })" class="text-indigo-600 hover:text-indigo-950 hover:bg-indigo-100 rounded px-1 py-0 cursor-pointer shrink-0 transition-colors" aria-label="编辑智能文件夹规则">✎</button>
              <button onclick="clearActiveFolderScope()" class="text-indigo-700 hover:text-indigo-950 font-bold ml-0.5 cursor-pointer shrink-0" aria-label="清除文件夹范围">×</button>
            </span>
          `;
        } else {
          // 不写「文件夹:」前缀：标签/试卷/自建夹都只显示名称本身
          html += `
            <span class="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-900 border border-indigo-200 text-xs max-w-[260px]">
              <span class="truncate min-w-0" data-tip-title="${escapeHtml(folderFull)}" data-tip-when-truncated="1">${escapeHtml(shortFilterLabel(folderFull))}</span>
              <button onclick="clearActiveFolderScope()" class="text-indigo-700 hover:text-indigo-950 font-bold ml-0.5 cursor-pointer shrink-0" aria-label="清除文件夹范围">×</button>
            </span>
          `;
        }
      }

      // 作用域（智能视图）排在搜索关键词之前，直观表达「在此范围内 → 搜索关键词」
      const normRecentWin = (v) => (typeof resolveRecentWindowKey === 'function' ? resolveRecentWindowKey(v) : (v || '30d'));
      const smartCoveredByCustom = Boolean(
        customBase &&
        filterState.smartFilter &&
        filterState.smartFilter === (customBase.smartFilter || '') &&
        (filterState.smartFilter !== 'recent' || (
          normRecentWin(filterState.recentWindow) === normRecentWin(customBase.recentWindow) &&
          Boolean(filterState.recentOnlyOneNote) === Boolean(customBase.recentOnlyOneNote)
        ))
      );
      if (filterState.smartFilter && !smartCoveredByCustom) {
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

      const keywordCoveredByCustom = Boolean(customBase && filterState.keyword && filterState.keyword === (customBase.keyword || ''));
      if (filterState.keyword) {
        if (!keywordCoveredByCustom) {
          const keywordFull = '搜索「' + filterState.keyword + '」';
          html += `
            <span class="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-slate-50 text-slate-700 border border-slate-200 text-xs max-w-[260px]">
              <span class="truncate min-w-0" data-tip-title="${escapeHtml(keywordFull)}" data-tip-when-truncated="1">${escapeHtml(shortFilterLabel(keywordFull, 28))}</span>
              <button onclick="clearKeywordFilter()" class="font-bold cursor-pointer opacity-60 hover:opacity-100 shrink-0" aria-label="清除搜索关键词">×</button>
            </span>
          `;
        }
      }

      const chapterCoveredByCustom = Boolean(customBase && filterState.chapter && filterState.chapter === (customBase.chapter || ''));
      if (filterState.chapter && !chapterCoveredByCustom) {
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
        if (baseSelTagSet && baseSelTagSet.has(String(id))) return;
        tagChips.push(renderFilterChip('tag', '🏷 ' + escapeHtml(filterTagName(id)), "removeFilterChip('tag', '" + id + "')"));
      });
      filterState.excludedTagIds.forEach(id => {
        if (baseExclTagSet && baseExclTagSet.has(String(id))) return;
        tagChips.push(renderFilterChip('tagx', '🏷 −' + escapeHtml(filterTagName(id)), "removeFilterChip('excltag', '" + id + "')"));
      });
      if (filterState.tagAgePreset && (!customBase || filterState.tagAgePreset !== (customBase.tagAgePreset || ''))) {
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
      const typeChips = filterState.questionTypes
        .filter(t => !baseTypeSet || !baseTypeSet.has(String(t)))
        .map(t => {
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
        if (baseStarSet && baseStarSet.has(String(s))) return;
        starChips.push(renderFilterChip('star', '⭐ 恰好' + s + '★', "removeFilterChip('star', '" + s + "')"));
      });
      if (filterState.difficultyMinStar && (!customBase || Number(filterState.difficultyMinStar) !== Number(customBase.difficultyMinStar || 0))) {
        starChips.push(renderFilterChip('star', '⭐ ' + filterState.difficultyMinStar + '★及以上', "removeFilterChip('minstar', '')"));
      }
      if (starChips.length) {
        if (starChips.length > 1) html += renderFilterGroupHead('评分', 'star', 'bg-amber-100 text-amber-900 border-amber-200');
        html += renderFilterGroupChips('star', starChips);
      }

      // ---- 解析、答案与 OneNote 状态组 ----
      const statusChips = [];
      if (filterState.hasAnswer && (!customBase || !customBase.hasAnswer)) statusChips.push(renderFilterChip('status', '✓ 有答案', "removeFilterChip('answer', '')"));
      if (filterState.missingAnswer && (!customBase || !customBase.missingAnswer)) statusChips.push(renderFilterChip('status', '✗ 缺答案', "removeFilterChip('no_answer', '')"));
      if (filterState.hasAnalysis && (!customBase || !customBase.hasAnalysis)) statusChips.push(renderFilterChip('status', '✓ 有解析', "removeFilterChip('analysis', '')"));
      if (filterState.missingAnalysis && (!customBase || !customBase.missingAnalysis)) statusChips.push(renderFilterChip('status', '✗ 缺解析', "removeFilterChip('no_analysis', '')"));
      if (filterState.hasOneNote && (!customBase || !customBase.hasOneNote)) statusChips.push(renderFilterChip('status', '📝 OneNote有笔记', "removeFilterChip('onenote', '')"));
      if (filterState.bodyMode === 'source_image' && (!customBase || customBase.bodyMode !== 'source_image')) statusChips.push(renderFilterChip('status', '🖼️ 仅原图题', "removeFilterChip('bodymode', '')"));
      if (filterState.bodyMode === 'text' && (!customBase || customBase.bodyMode !== 'text')) statusChips.push(renderFilterChip('status', '📝 仅文字题', "removeFilterChip('bodymode', '')"));
      if (statusChips.length) {
        if (statusChips.length > 1) html += renderFilterGroupHead('完整度与笔记', 'status', 'bg-teal-100 text-teal-900 border-teal-200');
        html += renderFilterGroupChips('status', statusChips);
      }

      const dateCoveredByCustom = Boolean(
        customBase &&
        (filterState.datePreset || '') === (customBase.datePreset || '') &&
        (filterState.dateFrom || '') === (customBase.dateFrom || '') &&
        (filterState.dateTo || '') === (customBase.dateTo || '')
      );
      if (filterState.datePreset && !dateCoveredByCustom) {
        const names = { today: '今天', '7d': '近7天', '30d': '近30天', custom: '自定义' };
        let dateText = '📅 ' + (names[filterState.datePreset] || filterState.datePreset);
        if (filterState.datePreset === 'custom') {
          dateText += ' ' + (filterState.dateFrom || '…') + ' ~ ' + (filterState.dateTo || '…');
        }
        html += renderFilterChip('date', dateText, "removeFilterChip('date', '')");
      }

      if (filterState.excludeUsedMode && (!customBase || filterState.excludeUsedMode !== (customBase.excludeUsedMode || ''))) {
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

      // 在自定义智能文件夹内叠加或改动了额外筛选条件时，提供一键回写当前夹或另存新夹入口。
      if (folderNode && folderNode.type === 'custom' && customBase) {
        const extraTotal = typeof countExtraCustomSmartFilters === 'function' ? countExtraCustomSmartFilters(customBase).total : 0;
        const extraKw = Boolean(filterState.keyword && filterState.keyword !== (customBase.keyword || ''));
        if (extraTotal > 0 || extraKw) {
          const cid = String(folderNode.customId || String(folderTreeState.activeId || '').slice('custom:'.length));
          const safeCid = cid.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
          html += `
            <span class="inline-flex items-center gap-1 ml-1 shrink-0">
              <button type="button" onclick="overwriteCustomSmartFolder('${safeCid}')" class="px-2 py-0.5 rounded border border-indigo-200 bg-white hover:bg-indigo-50 text-indigo-700 text-xs font-medium cursor-pointer transition-colors">更新到当前智能夹</button>
              <button type="button" onclick="saveCurrentAsSmartFolder(null, { prefillCurrent: true })" class="px-2 py-0.5 rounded border border-emerald-200 bg-white hover:bg-emerald-50 text-emerald-700 text-xs font-medium cursor-pointer transition-colors">另存为新智能夹</button>
            </span>
          `;
        }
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
        case 'no_answer':
          filterState.missingAnswer = false;
          break;
        case 'analysis':
          filterState.hasAnalysis = false;
          break;
        case 'no_analysis':
          filterState.missingAnalysis = false;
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
            filterState.missingAnswer = false;
            filterState.hasAnalysis = false;
            filterState.missingAnalysis = false;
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
      filterState.missingAnswer = false;
      filterState.hasAnalysis = false;
      filterState.missingAnalysis = false;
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
      if (filterState.hasAnswer) filterState.missingAnswer = false;
      syncFilterDropdownStates();
      applyFilters();
    }

    function toggleRequireAnalysis() {
      filterState.hasAnalysis = !filterState.hasAnalysis;
      if (filterState.hasAnalysis) filterState.missingAnalysis = false;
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
      const customBase = typeof getActiveCustomSmartFilter === 'function' ? getActiveCustomSmartFilter() : null;
      const hadCustomTags = Boolean(
        customBase && (
          (Array.isArray(customBase.selectedTagIds) && customBase.selectedTagIds.length) ||
          (Array.isArray(customBase.excludedTagIds) && customBase.excludedTagIds.length) ||
          customBase.tagAgePreset
        )
      );
      filterState.selectedTagIds = [];
      filterState.excludedTagIds = [];
      filterState.tagAgePreset = '';
      if (hadCustomTags && typeof folderTreeState !== 'undefined' && folderTreeState) {
        folderTreeState.activeId = 'all';
        filterState.folderType = 'all';
        if (typeof renderFolderTree === 'function') renderFolderTree();
      }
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
      const customBase = typeof getActiveCustomSmartFilter === 'function' ? getActiveCustomSmartFilter() : null;
      if (customBase && typeof folderTreeState !== 'undefined' && folderTreeState) {
        const key = String(tagId);
        const inBaseSel = Array.isArray(customBase.selectedTagIds) && customBase.selectedTagIds.map(String).includes(key);
        const inBaseExcl = Array.isArray(customBase.excludedTagIds) && customBase.excludedTagIds.map(String).includes(key);
        if ((inBaseSel && !picked) || (inBaseExcl && !banned)) {
          folderTreeState.activeId = 'all';
          filterState.folderType = 'all';
          if (typeof renderFolderTree === 'function') renderFolderTree();
        }
      }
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
