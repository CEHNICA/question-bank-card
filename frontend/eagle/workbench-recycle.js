    // workbench-recycle.js —— 从 eagle/workbench.js 拆出的统一删除确认弹窗与回收站模块。
    const EAGLE_TRASH_STORAGE_KEY = 'eagle_trash_v1';
    const EAGLE_PAPER_TRASH_QIDS_KEY = 'eagle_paper_trash_qids_v1';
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
      const optWrap = document.getElementById('deleteConfirmOptionWrap');
      const optInput = document.getElementById('deleteConfirmOption');
      const optText = document.getElementById('deleteConfirmOptionText');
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
      if (optWrap && optInput && optText) {
        const option = config && config.option;
        if (option && option.label) {
          optText.innerText = option.label;
          optInput.checked = !!option.checked;
          optInput.disabled = false;
          optWrap.classList.remove('hidden');
          optWrap.classList.add('flex');
        } else {
          optText.innerText = '';
          optInput.checked = false;
          optInput.disabled = false;
          optWrap.classList.add('hidden');
          optWrap.classList.remove('flex');
        }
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
      const optInput = document.getElementById('deleteConfirmOption');
      const optionChecked = !!(optInput && !optInput.disabled && optInput.checked);
      const btnEl = document.getElementById('deleteConfirmBtn');
      if (btnEl) {
        btnEl.disabled = true;
        btnEl.innerText = '处理中...';
      }
      closeDeleteConfirmModal();
      await action(optionChecked);
    }

    function confirmDeletePaper(paperId) {
      const p = papersData.find(x => x.id === paperId);
      if (!p) return;
      // 用资料侧栏的已入库数，不看 questionsData：首屏分页没载完时，内存里只有一部分题。
      const liveCount = Math.max(0, Number(p.published) || 0);
      const mountedSubfolders = readUserFolders().filter(u => u.parentId === ('paper:' + paperId) || u.parentId === ('book:' + paperId));
      const impacts = [
        `将归档资料文件夹「${p.name}」（从左侧目录中隐藏，可在回收站恢复）`,
        liveCount > 0
          ? `默认只删除文件夹，文件夹内 ${liveCount} 道题目仍保留在「全部题库」和其他文件夹中，不会丢题`
          : '该资料当前无已发布试题',
        liveCount > 0
          ? `如勾选下方选项，才会把文件夹内 ${liveCount} 道题目一并移入回收站`
          : ''
      ].filter(Boolean);
      if (mountedSubfolders.length > 0) {
        impacts.push(`其下的 ${mountedSubfolders.length} 个自建子文件夹会随资料一起收进「原资料已归档」，资料恢复后回到原位`);
      }
      openDeleteConfirmModal({
        tone: 'warning',
        title: '删除资料文件夹',
        summary: `确定要删除「${p.name}」这个${(p.materialType || 'exam') === 'book' ? '教材' : '试卷'}文件夹吗？`,
        impacts,
        confirmLabel: '删除文件夹',
        option: liveCount > 0
          ? {
              label: `同时把文件夹内 ${liveCount} 道题目移入回收站（不勾选 = 只删文件夹，题目保留）`,
              checked: false
            }
          : null,
        onConfirm: async (deleteQuestions) => movePaperToTrash(paperId, { deleteQuestions: !!deleteQuestions })
      });
    }

    function moveUserFolderRootsToTrash(folderIds, undoLabel, toastMessage) {
      const list = readUserFolders();
      const targetIds = Array.from(new Set((folderIds || []).map(String).filter(Boolean)));
      const roots = targetIds.map(id => list.find(x => x.id === id)).filter(Boolean);
      if (!roots.length) return 0;

      const undoToken = beginFolderUndo(undoLabel || `删除文件夹「${roots[0].name}」`);
      const removedAll = new Set();
      const trash = readLocalTrash();
      const nowIso = new Date().toISOString();

      roots.forEach(rootItem => {
        if (removedAll.has(rootItem.id)) return;
        const subtree = collectFolderSubtreeIds(list, rootItem.id);
        const itemsToTrash = list.filter(x => subtree.has(x.id));
        subtree.forEach(id => removedAll.add(id));
        trash.folders.unshift({
          trashId: 'tr_uf_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
          deletedAt: nowIso,
          rootId: rootItem.id,
          rootName: rootItem.name,
          originalParentId: rootItem.parentId || null,
          items: itemsToTrash
        });
      });

      writeLocalTrash(trash);
      if (typeof readDocPlacements === 'function' && typeof writeDocPlacements === 'function') {
        const placements = readDocPlacements();
        let placementChanged = false;
        Object.keys(placements).forEach(docId => {
          const pid = placements[docId] && placements[docId].parentId;
          if (pid && removedAll.has(pid)) {
            delete placements[docId];
            placementChanged = true;
          }
        });
        if (placementChanged) writeDocPlacements(placements);
      }
      writeUserFolders(list.filter(x => !removedAll.has(x.id)));
      commitFolderUndo(undoToken, true);

      const activeRemoved = filterState.userFolderId && removedAll.has(filterState.userFolderId);
      const groupDetachedActive = folderTreeState.activeId === 'group:detached' && roots.length === targetIds.length;
      if (activeRemoved || groupDetachedActive) {
        filterState.userFolderId = '';
        filterState.folderType = 'all';
        folderTreeState.activeId = 'all';
        applyFilters({ preserveQuestionPosition: true });
      } else {
        renderFolderTree();
      }
      renderInlineActiveChips();
      if (filterState.folderType === 'trash') renderRecycleBinPanel();
      if (toastMessage !== null) {
        showToast(toastMessage || `已将文件夹「${roots[0].name}」移入回收站（Ctrl+Z 撤销）`, 'info');
      }
      return roots.length;
    }

    function moveUserFolderToTrash(folderId) {
      const list = readUserFolders();
      const rootItem = list.find(x => x.id === folderId);
      if (!rootItem) return;
      moveUserFolderRootsToTrash(
        [folderId],
        '删除文件夹「' + rootItem.name + '」',
        `已将文件夹「${rootItem.name}」移入回收站（Ctrl+Z 撤销）`
      );
    }

    function moveDetachedFoldersToTrash() {
      const list = readUserFolders();
      if (!list.length || typeof buildUserFolderChildMap !== 'function') return 0;
      const { childMap } = buildUserFolderChildMap(list);
      const roots = (childMap.get('__detached__') || []).map(x => x.id);
      if (!roots.length) return 0;
      return moveUserFolderRootsToTrash(
        roots,
        '清空「原资料已归档」分组',
        `已将「原资料已归档」中的 ${roots.length} 组文件夹移入回收站（Ctrl+Z 撤销）`
      );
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
        filterState.recentWindow = '';
        filterState.recentOnlyOneNote = false;
        filterState.paperId = '';
        filterState.paperName = '';
        filterState.folderType = 'all';
        filterState.userFolderId = '';
        filterState.folderPaperIds = [];
        filterState.folderTagIds = [];
        filterState.folderSections = [];
        if (typeof clearCustomSmartFolderCriteria === 'function') clearCustomSmartFolderCriteria();
        applyFilters({ preserveQuestionPosition: true });
      } else {
        renderFolderTree();
      }
      renderInlineActiveChips();
      if (filterState.folderType === 'trash') renderRecycleBinPanel();
      showToast(`已将智能文件夹「${rootItem.name}」移入回收站`, 'info');
    }

    function moveLocalFoldersAndSmartsToTrash(userFolderIds, smartFolderIds, undoLabel, toastMessage) {
      const ufList = readUserFolders();
      const csfList = readCustomSmartFolders();
      const ufRoots = Array.from(new Set((userFolderIds || []).map(String).filter(Boolean)))
        .map(id => ufList.find(x => x.id === id))
        .filter(Boolean);
      const csfRoots = Array.from(new Set((smartFolderIds || []).map(String).filter(Boolean)))
        .map(id => csfList.find(x => x.id === id))
        .filter(Boolean);
      if (!ufRoots.length && !csfRoots.length) return { folders: 0, smarts: 0 };

      const undoToken = beginFolderUndo(undoLabel || '批量删除文件夹');
      const trash = readLocalTrash();
      const nowIso = new Date().toISOString();
      const removedUf = new Set();
      const removedCsf = new Set();

      ufRoots.forEach(rootItem => {
        if (removedUf.has(rootItem.id)) return;
        const subtree = collectFolderSubtreeIds(ufList, rootItem.id);
        const itemsToTrash = ufList.filter(x => subtree.has(x.id));
        subtree.forEach(id => removedUf.add(id));
        trash.folders.unshift({
          trashId: 'tr_uf_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
          deletedAt: nowIso,
          rootId: rootItem.id,
          rootName: rootItem.name,
          originalParentId: rootItem.parentId || null,
          items: itemsToTrash
        });
      });

      csfRoots.forEach(rootItem => {
        if (removedCsf.has(rootItem.id)) return;
        const subtree = collectFolderSubtreeIds(csfList, rootItem.id);
        const itemsToTrash = csfList.filter(x => subtree.has(x.id));
        subtree.forEach(id => removedCsf.add(id));
        trash.smartFolders.unshift({
          trashId: 'tr_csf_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
          deletedAt: nowIso,
          rootId: rootItem.id,
          rootName: rootItem.name,
          originalParentId: rootItem.parentId || null,
          items: itemsToTrash
        });
      });

      writeLocalTrash(trash);
      if (removedUf.size && typeof readDocPlacements === 'function' && typeof writeDocPlacements === 'function') {
        const placements = readDocPlacements();
        let placementChanged = false;
        Object.keys(placements).forEach(docId => {
          const pid = placements[docId] && placements[docId].parentId;
          if (pid && removedUf.has(pid)) {
            delete placements[docId];
            placementChanged = true;
          }
        });
        if (placementChanged) writeDocPlacements(placements);
      }
      if (removedUf.size) writeUserFolders(ufList.filter(x => !removedUf.has(x.id)));
      if (removedCsf.size) writeCustomSmartFolders(csfList.filter(x => !removedCsf.has(x.id)));
      commitFolderUndo(undoToken, true);

      const activeRemovedUf = filterState.userFolderId && removedUf.has(filterState.userFolderId);
      const activeCustomId = folderTreeState.activeId && folderTreeState.activeId.startsWith('custom:')
        ? folderTreeState.activeId.slice('custom:'.length)
        : '';
      const activeRemovedCsf = activeCustomId && removedCsf.has(activeCustomId);
      if (activeRemovedUf || activeRemovedCsf) {
        filterState.smartFilter = '';
        filterState.recentWindow = '';
        filterState.recentOnlyOneNote = false;
        filterState.paperId = '';
        filterState.paperName = '';
        filterState.folderType = 'all';
        filterState.userFolderId = '';
        filterState.folderPaperIds = [];
        filterState.folderTagIds = [];
        filterState.folderSections = [];
        folderTreeState.activeId = 'all';
        if (activeRemovedCsf && typeof clearCustomSmartFolderCriteria === 'function') {
          clearCustomSmartFolderCriteria();
        }
        applyFilters({ preserveQuestionPosition: true });
      } else {
        renderFolderTree();
      }
      renderInlineActiveChips();
      if (filterState.folderType === 'trash') renderRecycleBinPanel();
      if (toastMessage) {
        showToast(toastMessage, 'info', {
          label: '撤销',
          run: () => { if (typeof undoLastFolderOrganizeAction === 'function') undoLastFolderOrganizeAction(); }
        });
      }
      return { folders: ufRoots.length, smarts: csfRoots.length };
    }

    function dedupeAncestorRoots(list, candidateIds) {
      const selected = new Set((candidateIds || []).map(String).filter(Boolean));
      const byId = new Map((list || []).map(item => [String(item.id), item]));
      const roots = [];
      selected.forEach(id => {
        const item = byId.get(id);
        if (!item) return;
        let curPid = item.parentId ? String(item.parentId) : '';
        const seen = new Set([id]);
        let hasSelectedAncestor = false;
        while (curPid && !seen.has(curPid)) {
          seen.add(curPid);
          if (selected.has(curPid)) {
            hasSelectedAncestor = true;
            break;
          }
          const parent = byId.get(curPid);
          curPid = parent && parent.parentId ? String(parent.parentId) : '';
        }
        if (!hasSelectedAncestor) roots.push(item);
      });
      return roots;
    }

    async function executeBatchFolderTrash({ userFolderIds = [], smartFolderIds = [], paperIds = [], deleteQuestions = false } = {}) {
      if (userFolderIds.length || smartFolderIds.length) {
        moveLocalFoldersAndSmartsToTrash(
          userFolderIds,
          smartFolderIds,
          `批量删除 ${userFolderIds.length + smartFolderIds.length} 个文件夹`,
          ''
        );
      }
      let movedPapers = 0;
      const failedPapers = [];
      for (const paperId of paperIds) {
        try {
          await eagleApiPost(`/api/papers/${paperId}/archive`, { folder_hidden: true }, '归档试卷失败', { 'Content-Type': 'application/json', 'X-QB-Request': '1' });
          if (deleteQuestions) {
            let wData;
            try {
              wData = await eagleApiPost('/api/library/withdraw-batch', { document_id: paperId }, '下架试卷题目失败', { 'Content-Type': 'application/json', 'X-QB-Request': '1' });
            } catch (withdrawError) {
              await eagleApiPost(`/api/papers/${paperId}/restore`, {}, '恢复归档失败').catch(() => {});
              throw withdrawError;
            }
            const withdrawnIds = Array.isArray(wData.withdrawn) ? wData.withdrawn.map(String) : [];
            if (withdrawnIds.length) {
              const qMap = readPaperTrashQidsMap();
              qMap[paperId] = withdrawnIds;
              writePaperTrashQidsMap(qMap);
            }
          }
          if (filterState.folderPaperIds.includes(paperId) || filterState.paperId === paperId) {
            filterState.folderPaperIds = [];
            filterState.paperId = '';
            filterState.paperName = '';
            filterState.folderType = 'all';
            folderTreeState.activeId = 'all';
          }
          movedPapers += 1;
        } catch (err) {
          const p = papersData.find(x => String(x.id) === String(paperId));
          failedPapers.push((p ? p.name : paperId) + (err && err.message ? `（${err.message}）` : ''));
        }
      }
      if (typeof clearFolderMultiSelection === 'function') clearFolderMultiSelection({ rerender: false });
      if (paperIds.length) {
        await loadInitialLibraryData();
        await refreshLibraryTrash();
        renderFolderTree();
        renderInlineActiveChips();
        applyFilters({ preserveQuestionPosition: true });
      }
      const totalDone = userFolderIds.length + smartFolderIds.length + movedPapers;
      if (failedPapers.length) {
        showToast(`已移入回收站 ${totalDone} 项；${failedPapers.length} 份失败：${failedPapers[0]}`, 'error');
      } else {
        showToast(`已将所选 ${totalDone} 项移入回收站`, 'info');
      }
    }

    function confirmDeleteFolderNodes(rawNodeIds) {
      const ids = Array.from(new Set((Array.isArray(rawNodeIds) ? rawNodeIds : [rawNodeIds]).map(String).filter(Boolean)));
      if (!ids.length) return;
      const rawUfIds = [];
      const rawCsfIds = [];
      const rawPaperIds = [];
      ids.forEach(nid => {
        if (nid.startsWith('userfolder:')) rawUfIds.push(nid.slice('userfolder:'.length));
        else if (nid.startsWith('custom:')) rawCsfIds.push(nid.slice('custom:'.length));
        else if (nid.startsWith('paper:')) rawPaperIds.push(nid.slice('paper:'.length));
        else if (nid.startsWith('book:')) rawPaperIds.push(nid.slice('book:'.length));
      });

      const ufList = readUserFolders();
      const csfList = readCustomSmartFolders();
      const ufRoots = dedupeAncestorRoots(ufList, rawUfIds);
      const csfRoots = dedupeAncestorRoots(csfList, rawCsfIds);
      const paperIds = Array.from(new Set(rawPaperIds)).filter(pid => papersData.some(p => String(p.id) === String(pid)));
      const totalItems = ufRoots.length + csfRoots.length + paperIds.length;
      if (!totalItems) return;

      const placements = typeof readDocPlacements === 'function' ? readDocPlacements() : {};
      const allUfSubtreeIds = new Set();
      ufRoots.forEach(r => collectFolderSubtreeIds(ufList, r.id).forEach(id => allUfSubtreeIds.add(id)));
      const ufQuestionIds = new Set();
      ufList.forEach(f => {
        if (allUfSubtreeIds.has(f.id) && Array.isArray(f.questionIds)) {
          f.questionIds.forEach(qid => {
            const s = String(qid || '').trim();
            if (s) ufQuestionIds.add(s);
          });
        }
      });
      const hasPlacedDocs = Object.values(placements).some(entry => entry && allUfSubtreeIds.has(entry.parentId));

      // 空自建夹 / 空智能夹：免弹窗直进回收站并附撤销入口
      if (paperIds.length === 0 && ufQuestionIds.size === 0 && !hasPlacedDocs) {
        const ufIds = ufRoots.map(r => r.id);
        const csfIds = csfRoots.map(r => r.id);
        const undoLabel = totalItems === 1
          ? `删除「${(ufRoots[0] || csfRoots[0]).name}」`
          : `清理 ${totalItems} 个空文件夹`;
        const toastMsg = totalItems === 1
          ? `已将「${(ufRoots[0] || csfRoots[0]).name}」移入回收站（Ctrl+Z 撤销）`
          : `已将 ${totalItems} 个空文件夹移入回收站（Ctrl+Z 撤销）`;
        moveLocalFoldersAndSmartsToTrash(ufIds, csfIds, undoLabel, toastMsg);
        if (typeof clearFolderMultiSelection === 'function') clearFolderMultiSelection({ rerender: false });
        return;
      }

      if (totalItems === 1) {
        if (paperIds.length === 1) {
          confirmDeletePaper(paperIds[0]);
          return;
        }
        if (ufRoots.length === 1) {
          confirmDeleteUserFolder(ufRoots[0].id);
          return;
        }
      }

      const impacts = [];
      let totalPubToTrash = 0;
      if (ufRoots.length) {
        impacts.push(
          `自建文件夹 ${ufRoots.length} 个（共 ${allUfSubtreeIds.size} 个目录，含 ${ufQuestionIds.size} 道题目引用，不会删除正式题库原题）`
        );
      }
      if (csfRoots.length) {
        impacts.push(`智能文件夹 ${csfRoots.length} 个（仅删除筛选条件，不影响题库试题）`);
      }
      if (paperIds.length) {
        const totalPub = paperIds.reduce((sum, pid) => {
          const doc = papersData.find(p => String(p.id) === String(pid));
          return sum + Math.max(0, Number(doc && doc.published) || 0);
        }, 0);
        totalPubToTrash = totalPub;
        impacts.push(
          totalPub > 0
            ? `试卷/教材 ${paperIds.length} 份（默认只删除文件夹、保留其中 ${totalPub} 道题目；勾选下方选项才会把题目一并移入回收站）`
            : `试卷/教材 ${paperIds.length} 份（将归档隐藏，当前无已入库题目）`
        );
      }
      openDeleteConfirmModal({
        tone: 'warning',
        title: `确认将所选 ${totalItems} 项移入回收站`,
        summary: '以下项目将统一移入回收站，后续可在回收站恢复：',
        impacts,
        confirmLabel: '移入回收站',
        option: totalPubToTrash > 0
          ? {
              label: `同时把所选资料文件夹内 ${totalPubToTrash} 道题目移入回收站（不勾选 = 只删文件夹，题目保留）`,
              checked: false
            }
          : null,
        onConfirm: async (deleteQuestions) => executeBatchFolderTrash({
          userFolderIds: ufRoots.map(r => r.id),
          smartFolderIds: csfRoots.map(r => r.id),
          paperIds,
          deleteQuestions: !!deleteQuestions
        })
      });
    }

    async function movePaperToTrash(paperId, options) {
      const p = papersData.find(x => x.id === paperId);
      const deleteQuestions = !!(options && options.deleteQuestions);
      try {
        // 先归档资料：默认只删文件夹、题目保留；仅当用户明确勾选时才把名下试题一并下架。
        await eagleApiPost(`/api/papers/${paperId}/archive`, { folder_hidden: true }, '归档试卷失败', { 'Content-Type': 'application/json', 'X-QB-Request': '1' });

        if (deleteQuestions) {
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
        } else {
          // 题目保留在题库/其他文件夹：清掉旧的下架记录，避免以后恢复时误操作。
          const qMap = readPaperTrashQidsMap();
          if (qMap[paperId]) {
            delete qMap[paperId];
            writePaperTrashQidsMap(qMap);
          }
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
        applyFilters({ preserveQuestionPosition: true });
        showToast(deleteQuestions
          ? `已将「${p ? p.name : paperId}」及其题目移入回收站`
          : `已删除资料文件夹「${p ? p.name : paperId}」，题目仍保留在题库中`, 'info');
      } catch (e) {
        showToast('移入回收站失败：' + (e.message || e), 'error');
      }
    }

    function recordQuestionTrashUndo(ids) {
      commitFolderUndo({ label: '删除题目', undo: async () => {
        const result = await postBatchIdsAction('/api/library/restore-batch', ids, '恢复题目失败', {
          'Content-Type': 'application/json', 'X-QB-Request': '1'
        });
        ids = result.skipped.map(row => row.id);
        await loadInitialLibraryData();
        await refreshLibraryTrash();
        if (result.skipped.length) throw new Error(result.skipped.map(row => row.reason).join('、'));
      } }, true);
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
          if (Array.isArray(data.withdrawn) && data.withdrawn.length) {
            const ids = data.withdrawn.slice();
            withdrawnAll.push(...ids);
            recordQuestionTrashUndo(ids);
          }
          if (Array.isArray(data.skipped)) skippedAll.push(...data.skipped);
        }
        for (const id of withdrawnAll) selectedQuestionIds.delete(id);
        if (typeof updateBatchActionBar === 'function') updateBatchActionBar();
        await loadInitialLibraryData();
        await refreshLibraryTrash();
        renderFolderTree();
        renderInlineActiveChips();
        applyFilters({ preserveQuestionPosition: true });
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

    function removeDetachedSubfoldersForPapers(paperIds) {
      const targets = new Set((paperIds || []).map(String).filter(Boolean));
      if (!targets.size || typeof readUserFolders !== 'function' || typeof writeUserFolders !== 'function') return 0;
      const list = readUserFolders();
      const roots = list.filter(u => {
        const pid = String(u.parentId || '');
        if (!pid.startsWith('paper:') && !pid.startsWith('book:')) return false;
        const docId = pid.slice(pid.indexOf(':') + 1);
        return targets.has(docId);
      });
      if (!roots.length) return 0;
      const toRemove = new Set();
      roots.forEach(r => {
        if (typeof collectFolderSubtreeIds === 'function') {
          collectFolderSubtreeIds(list, r.id).forEach(id => toRemove.add(id));
        } else {
          toRemove.add(r.id);
        }
      });
      if (typeof readDocPlacements === 'function' && typeof writeDocPlacements === 'function') {
        const placements = readDocPlacements();
        let placementChanged = false;
        Object.keys(placements).forEach(docId => {
          const pid = placements[docId] && placements[docId].parentId;
          if (pid && toRemove.has(pid)) {
            delete placements[docId];
            placementChanged = true;
          }
        });
        if (placementChanged) writeDocPlacements(placements);
      }
      const remaining = list.filter(u => !toRemove.has(u.id));
      if (remaining.length !== list.length) {
        writeUserFolders(remaining);
      }
      return list.length - remaining.length;
    }

    async function purgeSinglePaperWithQuestions(paperId, knownWithdrawnIds = []) {
      // 1. 资料若是从录题页归档的，名下试题可能仍在正式题库里；先整批撤回，
      //    否则 DELETE /api/papers/<id> 会被「还有 N 道题在正式题库里」拦住。
      let newlyWithdrawn = [];
      try {
        const wData = await eagleApiPost(
          '/api/library/withdraw-batch',
          { document_id: paperId },
          '撤回该资料在库试题失败',
          { 'Content-Type': 'application/json', 'X-QB-Request': '1' }
        );
        if (Array.isArray(wData?.withdrawn)) {
          newlyWithdrawn = wData.withdrawn.map(String);
        }
      } catch (e) {
        if (!String(e?.message || '').includes('已经没有这份资料')) throw e;
      }

      // 2. 合并原有的下架题与刚撤回的在库题，一并彻底清除。
      const qidSet = new Set((knownWithdrawnIds || []).map(String).filter(Boolean));
      newlyWithdrawn.forEach(id => qidSet.add(id));
      const allQids = Array.from(qidSet);
      if (allQids.length) {
        await postBatchIdsAction('/api/library/purge-batch', allQids, '永久删除下架试题失败', {
          'Content-Type': 'application/json',
          'X-QB-Request': '1'
        });
      }

      // 3. 永久删除资料记录与源文件目录。
      const resp = await fetch(`/api/papers/${paperId}`, {
        method: 'DELETE',
        headers: { 'X-QB-Request': '1' }
      });
      const pData = await resp.json().catch(() => ({}));
      if (!resp.ok || (pData && pData.ok === false)) {
        throw new Error((pData && pData.error) || '删除资料失败');
      }
      return { hadLiveQuestions: newlyWithdrawn.length > 0 };
    }

    function purgeTrashPaper(paperId, paperName) {
      const paperObj = (libraryTrashCache.archivedPapers || []).find(x => String(x.id) === String(paperId));
      const liveCount = Number(paperObj?.published || paperObj?.counts?.published || 0);
      const mountedSubfolders = (typeof readUserFolders === 'function' ? readUserFolders() : [])
        .filter(u => u.parentId === ('paper:' + paperId) || u.parentId === ('book:' + paperId));
      const impacts = [
        '从数据库和磁盘永久删除该资料记录（DELETE /api/papers/）',
        '同步永久清理该资料关联的已下架试题文件'
      ];
      if (liveCount > 0) {
        impacts.push(`同时从正式题库撤回并永久清除该资料名下仍在库里的 ${liveCount} 道试题`);
      }
      if (mountedSubfolders.length > 0) {
        impacts.push(`同步清理挂在该资料名下的 ${mountedSubfolders.length} 个自建子文件夹`);
      }
      openDeleteConfirmModal({
        tone: 'danger',
        title: '确认永久删除整份资料及源文件',
        summary: `即将永久删除「${paperName || paperId}」及其磁盘目录、任务页和关联试题，操作后无法找回！`,
        impacts,
        confirmLabel: '确认永久删除',
        onConfirm: async () => {
          try {
            // 永久删除要按资料 id 找出它名下所有下架题 —— 明细还没读过就去拿，
            // 不然会「看着像删干净了，其实那 445 道题还躺在库里」。
            await ensureLibraryTrashDetail();
            const qids = (libraryTrashCache.withdrawnQuestions || [])
              .filter(q => String(q.documentId || q.document_id || '') === String(paperId))
              .map(q => q.id);
            const res = await purgeSinglePaperWithQuestions(paperId, qids);
            const qMap = readPaperTrashQidsMap();
            delete qMap[paperId];
            writePaperTrashQidsMap(qMap);
            removeDetachedSubfoldersForPapers([paperId]);
            if (liveCount > 0 || res.hadLiveQuestions) {
              if (typeof loadInitialLibraryData === 'function') await loadInitialLibraryData();
              if (typeof applyFilters === 'function') applyFilters({ preserveQuestionPosition: true });
            }
            await refreshLibraryTrash();
            renderFolderTree();
            if (filterState.folderType === 'trash') renderRecycleBinPanel();
            showToast('已永久删除该资料及其关联试题', 'info');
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
      const livePaperCount = papers.filter(p => Number(p.published || p.counts?.published || 0) > 0).length;
      const liveQuestionCount = papers.reduce((sum, p) => sum + Number(p.published || p.counts?.published || 0), 0);
      const impacts = [
        `文件夹：${local.folders.length} 组`,
        `智能文件夹：${local.smartFolders.length} 组`,
        `已归档试卷/教材：${papers.length} 份`,
        `已下架试题：${qs.length} 道`
      ];
      if (liveQuestionCount > 0) {
        impacts.push(`同时从正式题库撤回并永久清除其中 ${livePaperCount} 份资料名下仍在库里的 ${liveQuestionCount} 道试题`);
      }
      openDeleteConfirmModal({
        tone: 'danger',
        title: '警告：清空整个回收站',
        summary: `即将永久删除回收站内全部 ${total} 项内容，所有文件与记录将彻底销毁且不可恢复！`,
        impacts,
        confirmLabel: '全部永久清除',
        onConfirm: async () => {
          try {
            if (qs.length) {
              await postBatchIdsAction('/api/library/purge-batch', qs.map(x => x.id), '清空下架试题失败', {
                'Content-Type': 'application/json',
                'X-QB-Request': '1'
              });
            }
            const deletedPaperIds = [];
            const failedPapers = [];
            let hadAnyLive = liveQuestionCount > 0;
            for (const p of papers) {
              try {
                const res = await purgeSinglePaperWithQuestions(p.id, []);
                if (res.hadLiveQuestions) hadAnyLive = true;
                deletedPaperIds.push(String(p.id));
              } catch (err) {
                const label = p.name || p.task_name || p.filename || p.id;
                failedPapers.push(`${label}：${(err && err.message) || err || '删除失败'}`);
              }
            }
            writeLocalTrash({ folders: [], smartFolders: [] });
            const qMap = readPaperTrashQidsMap();
            deletedPaperIds.forEach(id => { delete qMap[id]; });
            writePaperTrashQidsMap(qMap);
            removeDetachedSubfoldersForPapers(deletedPaperIds);
            if (hadAnyLive || deletedPaperIds.length) {
              if (typeof loadInitialLibraryData === 'function') await loadInitialLibraryData();
              if (typeof applyFilters === 'function') applyFilters({ preserveQuestionPosition: true });
            }
            await refreshLibraryTrash();
            renderFolderTree();
            if (filterState.folderType === 'trash') renderRecycleBinPanel();
            if (failedPapers.length) {
              showToast(`已清理其余项目，但有 ${failedPapers.length} 份资料未能删除：${failedPapers[0]}`, 'error');
            } else {
              showToast('已清空回收站', 'success');
            }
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

      // 资料下架时，挂在它下面的自建章节夹不进 local.folders —— 它们跟着资料走。
      // 以前「文件夹」分类只剩用户手删的那几个，删一本书之后跑去看，一片空白，
      // 看着就像“我删的文件夹根本没进回收站”。这里按资料聚合成一行补上。
      // 判定不依赖回收站明细：只要这份资料已经不在书架（papersData 中活跃）里，而夹子还挂着它，
      // 就说明它随资料一起归档了。明细到了再把真名补上。
      const docFolderClusters = (() => {
        try {
          const isArchivedDoc = (p) => !!p && (p.entryArchived === true || p.archived === true || p.archived === 1);
          const live = new Set((typeof papersData !== 'undefined' ? papersData : [])
            .filter(p => !p.folderHidden && (!isArchivedDoc(p) || (p.published || 0) > 0))
            .map(p => String(p.id)));
          const archived = new Set((papers || []).map(p => String(p.id)));
          const uf = readUserFolders();
          const byDoc = new Map();
          uf.forEach(f => {
            const pid = String(f.parentId || '');
            if (!pid.startsWith('book:') && !pid.startsWith('paper:')) return;
            const docId = pid.slice(pid.indexOf(':') + 1);
            if (live.has(docId)) return;
            if (archived.size && !archived.has(docId)) return;
            const hit = byDoc.get(docId) || {
              roots: 0, nodes: 0,
              kind: pid.startsWith('book:') ? 'book' : 'paper',
              name: ''
            };
            hit.roots += 1;
            hit.nodes += (typeof collectFolderSubtreeIds === 'function')
              ? collectFolderSubtreeIds(uf, f.id).size
              : 1;
            byDoc.set(docId, hit);
          });
          return byDoc;
        } catch (e) { return new Map(); }
      })();
      const docFolderClusterCount = docFolderClusters.size;

      const total = local.folders.length + local.smartFolders.length + docFolderClusterCount
        + paperCount + questionCount;

      const badgeEl = document.getElementById('recycleBinTotalBadge');
      if (badgeEl) {
        badgeEl.innerText = total ? `${total} 项待处理` : '空';
        badgeEl.classList.toggle('has', total > 0);
      }
      const emptyBtn = document.getElementById('recycleBinEmptyBtn');
      if (emptyBtn) emptyBtn.disabled = !total;
      const cntEl = document.getElementById('matchedQuestionCount');
      if (cntEl && filterState.folderType === 'trash') cntEl.innerText = `回收站 (${total})`;

      const tabsEl = document.getElementById('recycleBinFilterTabs');
      if (tabsEl) {
        const tabs = [
          { key: 'all', label: '全部', n: total },
          { key: 'folders', label: '文件夹', n: local.folders.length + docFolderClusterCount },
          { key: 'smartFolders', label: '智能文件夹', n: local.smartFolders.length },
          { key: 'papers', label: '试卷/教材', n: paperCount },
          { key: 'questions', label: '试题', n: questionCount }
        ];
        tabsEl.innerHTML = tabs.map(t => {
          const active = activeRecycleTab === t.key;
          return `<button type="button" onclick="setRecycleTab('${t.key}')" class="rb-tab${active ? ' is-on' : ''}${(!t.n && !active) ? ' is-zero' : ''}">${t.label}<span class="n">${t.n}</span></button>`;
        }).join('');
      }

      const listEl = document.getElementById('recycleBinListContainer');
      if (!listEl) return;
      // 读失败的话要说出来。装作是空的，用户会以为「刚才删的东西没进去」。
      const errorNote = libraryTrashCache.error
        ? `<div class="rb-error">⚠️ ${escapeHtml(String(libraryTrashCache.error))}</div>`
        : '';
      if (!total) {
        listEl.classList.add('is-empty');
        listEl.innerHTML = errorNote + `<div class="rb-empty"><span class="big">🗑️</span>回收站是空的。删掉的文件夹、智能视图、试卷或试题会先暂存在这里。</div>`;
        return;
      }
      // 有东西、但明细还没读回来：说「正在读取」，别印「暂无已删除项目」——
      // 那个提示会让用户以为东西不见了。
      if (!libraryTrashCache.detailLoaded) {
        // 夹子簇只依赖书架数据和本地文件夹，不必等明细回来。
        if (activeRecycleTab !== 'folders' || !docFolderClusterCount) {
          listEl.classList.add('is-empty');
          listEl.innerHTML = errorNote + `<div class="rb-empty">正在读取回收站明细…</div>`;
          return;
        }
      }

      const rows = [];
      const showFolders = activeRecycleTab === 'all' || activeRecycleTab === 'folders';
      const showSmarts = activeRecycleTab === 'all' || activeRecycleTab === 'smartFolders';
      const showPapers = activeRecycleTab === 'all' || activeRecycleTab === 'papers';
      const showQs = activeRecycleTab === 'all' || activeRecycleTab === 'questions';

      // 一种行结构，四种类型只差图标色调和标签文案。
      const rowHtml = (o) => `<div class="rb-row">` +
        `<div class="rb-ico k-${o.kind}">${o.icon}</div>` +
        `<div class="rb-main">` +
          `<div class="rb-title">` +
            `<span class="rb-name">${escapeHtml(o.name)}</span>` +
            (o.tag ? `<span class="rb-tag${o.tagClass ? ' ' + o.tagClass : ''}">${escapeHtml(o.tag)}</span>` : '') +
          `</div>` +
          `<div class="rb-meta">${o.meta}</div>` +
        `</div>` +
        `<div class="rb-acts">` +
          `<button type="button" onclick="${o.restoreCall}" class="rb-act restore">♻️ 恢复</button>` +
          `<button type="button" onclick="${o.purgeCall}" class="rb-act purge">彻底删除</button>` +
        `</div>` +
      `</div>`;

      if (showFolders) {
        local.folders.forEach(f => {
          const subCount = (f.items || []).length;
          rows.push(rowHtml({
            kind: 'folder', icon: '📁',
            name: f.rootName,
            tag: `含 ${subCount} 个节点`,
            meta: `删除于 ${escapeHtml(String(f.deletedAt || '').replace('T', ' ').slice(0, 16))}`,
            restoreCall: `restoreTrashFolder('${escapeInlineJsArg(f.trashId)}')`,
            purgeCall: `purgeTrashFolder('${escapeInlineJsArg(f.trashId)}')`
          }));
        });

        // 跟着资料一起归档的章节夹：在「文件夹」分类里点名，恢复动作直接作用于那份资料。
        if (activeRecycleTab === 'folders' && docFolderClusters.size) {
          docFolderClusters.forEach((hit, docId) => {
            const doc = (papers || []).find(p => String(p.id) === String(docId)) || {};
            const docName = doc.name || doc.task_name || doc.filename
              || (hit.kind === 'book' ? '已归档的教材' : '已归档的试卷');
            rows.push(rowHtml({
              kind: 'folder', icon: '📁',
              name: `${docName} 下的 ${hit.roots} 个文件夹`,
              tag: `随资料归档 · ${hit.nodes} 个节点`,
              tagClass: 'warn',
              meta: `恢复这份资料后，这些文件夹自动挂回它下面（共 ${hit.nodes} 个节点）`,
              restoreCall: `restoreTrashPaper('${escapeInlineJsArg(docId)}')`,
              purgeCall: `purgeTrashPaper('${escapeInlineJsArg(docId)}', '${escapeInlineJsArg(docName)}')`
            }));
          });
        }
      }

      if (showSmarts) {
        local.smartFolders.forEach(s => {
          const subCount = (s.items || []).length;
          rows.push(rowHtml({
            kind: 'smart', icon: '🔖',
            name: s.rootName,
            tag: `智能视图 · ${subCount} 项`,
            meta: `删除于 ${escapeHtml(String(s.deletedAt || '').replace('T', ' ').slice(0, 16))}`,
            restoreCall: `restoreTrashSmartFolder('${escapeInlineJsArg(s.trashId)}')`,
            purgeCall: `purgeTrashSmartFolder('${escapeInlineJsArg(s.trashId)}')`
          }));
        });
      }

      if (showPapers) {
        papers.forEach(p => {
          const pName = p.name || p.task_name || p.filename || p.id;
          const isBook = (p.materialType || p.material_type) === 'book';
          const pArch = p.archivedAt || p.archived_at || p.updated_at || '';
          const qCount = Number(p.questionCount || p.question_count || 0);
          const mounted = (typeof readUserFolders === 'function' ? readUserFolders() : [])
            .filter(u => u.parentId === ('paper:' + p.id) || u.parentId === ('book:' + p.id)).length;
          rows.push(rowHtml({
            kind: isBook ? 'book' : 'paper',
            icon: isBook ? '📚' : '📄',
            name: pName,
            tag: `${isBook ? '教材' : '试卷'} · 已归档`,
            tagClass: 'warn',
            meta: `归档于 ${escapeHtml(String(pArch).replace('T', ' ').slice(0, 16) || '未知时间')}` +
                  (qCount ? ` · 含 ${qCount} 道题` : '') +
                  (mounted ? ` · 其下 ${mounted} 个文件夹随资料一起归档` : ''),
            restoreCall: `restoreTrashPaper('${escapeInlineJsArg(p.id)}')`,
            purgeCall: `purgeTrashPaper('${escapeInlineJsArg(p.id)}', '${escapeInlineJsArg(pName)}')`
          }));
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
          rows.push(rowHtml({
            kind: 'question', icon: '📝',
            name: `${qPaperName} · ${qIdentity}`,
            tag: qType,
            meta: `${escapeHtml(preview)}` + (qPosition ? ` <span class="rb-tag">${escapeHtml(qPosition)}</span>` : ''),
            restoreCall: `restoreTrashQuestion('${escapeInlineJsArg(q.id)}')`,
            purgeCall: `purgeTrashQuestion('${escapeInlineJsArg(q.id)}')`
          }));
        });
      }

      listEl.classList.toggle('is-empty', !rows.length);
      // 「文件夹空空」多半不是 bug：删整份资料时，它的章节夹跟着资料走，不在这里单独占一行。
      const emptyHint = activeRecycleTab === 'folders'
        ? '这里只放单独删除的文件夹。<br>删掉整份试卷/教材时，它下面的章节文件夹跟着资料走 —— 去「试卷/教材」分类里恢复那份资料，文件夹会一起回来。'
        : '当前分类下暂无已删除项目';
      listEl.innerHTML = errorNote + (rows.length
        ? rows.join('')
        : `<div class="rb-empty">${emptyHint}</div>`);
    }
