    // workbench-onenote.js —— 从 eagle/workbench.js 拆出的 OneNote 联动、练习编排与时间轴模块。
    // ================= OneNote 知识库联动函数 =================
    // 建页要等题面图和 OneNote 一起完成，短提示会先消失。这条进度条停到本次操作结束。
    let oneNoteBusyQid = '';
    let oneNoteBusyTimer = null;
    let oneNoteBusyToken = 0;
    let oneNoteReturnQuestions = null;

    function prepareOneNoteReturn(questionIds) {
      const previous = oneNoteReturnQuestions;
      const pending = new Set(questionIds.map(String));
      oneNoteReturnQuestions = pending;
      return () => {
        if (oneNoteReturnQuestions === pending) oneNoteReturnQuestions = previous;
      };
    }

    function consumeOneNoteReturn(qid) {
      const samePractice = oneNoteReturnQuestions?.has(qid) ?? false;
      oneNoteReturnQuestions = null;
      return samePractice;
    }

    const ONE_NOTE_CREATE_STEPS = [
      { title: '正在操作 OneNote', detail: '正在建页并打开' },
      { title: '正在操作 OneNote', detail: '第一次使用会在本机新建笔记本，不需要联网' },
      { title: '正在操作 OneNote', detail: '还在处理，请稍候' },
    ];
    const ONE_NOTE_OPEN_STEPS = [
      { title: '正在操作 OneNote', detail: '正在打开这道题的笔记' },
      { title: '正在操作 OneNote', detail: '马上好' },
    ];
    // OneNote 自己的 Ctrl + Page Up / Page Down 仍可翻页；只在连续做题的等待条里
    // 温柔提一次，不写进每一页，也不在题面上反复写。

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
      const hintEl = document.getElementById('onenoteBusyHint');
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
        if (hintEl) {
          hintEl.textContent = step.hint || '';
          hintEl.classList.toggle('hidden', !step.hint);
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
      const hintEl = document.getElementById('onenoteBusyHint');
      if (hintEl) {
        hintEl.textContent = '';
        hintEl.classList.add('hidden');
      }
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

    async function openOneNotePage(qid, objectId = '', practicePageId = '') {
      const q = questionsData.find(item => item.id === qid);
      if (!q || !q.onenote || (!q.onenote.url && !q.onenote.page_id)) {
        showToast('该题目尚未关联 OneNote 笔记', 'error');
        return;
      }
      if (oneNoteBusyBlocked()) return;
      if (typeof markQuestionIntentionallyViewed === 'function') markQuestionIntentionallyViewed(qid);

      // 全屏时先让出前台，否则 OneNote 会被置顶的题有据压在后面。
      releaseAppTopmostForExternalApp();
      // 统一交由本机后端通过 COM / 系统协议直接唤起 OneNote，不在前端点击 <a target="_blank">，
      // 避免 Edge/Chrome 应用窗口(--app)模式弹出多余的空白浏览器窗口。
      const token = showOneNoteBusy(qid, ONE_NOTE_OPEN_STEPS);
      const cancelReturn = prepareOneNoteReturn([qid]);
      try {
        const payload = {};
        if (objectId) payload.object_id = String(objectId);
        if (practicePageId) payload.practice_page_id = String(practicePageId);
        const fetchOpts = Object.keys(payload).length
          ? {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', 'X-QB-Request': '1' },
              body: JSON.stringify(payload)
            }
          : { method: 'POST', headers: { 'X-QB-Request': '1' } };
        const resp = await fetch(`${API_BASE}/api/library/${qid}/onenote/open?wait=1`, fetchOpts);
        const data = await resp.json().catch(() => ({}));
        if (data.ok) {
          if (data.onenote && typeof data.onenote === 'object') {
            q.onenote = data.onenote;
          } else {
            const nowIso = new Date().toISOString();
            q.onenote = Object.assign({}, q.onenote, { last_opened_at: nowIso, last_active_at: nowIso });
          }
          if (typeof updateRecentViewBadges === 'function') updateRecentViewBadges();
          const message = practicePageId
            ? '已打开这天的练习页'
            : (objectId ? '已定位到 OneNote 指定刷题区' : '已在 OneNote 中打开');
          showToast(message, 'success');
          return;
        }
        cancelReturn();
        showToast(data.error || '未能唤起 OneNote', 'error');
      } catch (_) {
        cancelReturn();
        showToast('打开 OneNote 失败，请确认 OneNote 已启动', 'error');
      } finally {
        hideOneNoteBusy(token);
      }
    }

    async function startOneNoteAttempt(qid) {
      const q = questionsData.find(item => item.id === qid);
      if (!q) return;
      if (oneNoteBusyBlocked()) return;
      if (typeof markQuestionIntentionallyViewed === 'function') markQuestionIntentionallyViewed(qid);
      releaseAppTopmostForExternalApp();
      const token = showOneNoteBusy(qid, ONE_NOTE_CREATE_STEPS);
      const cancelReturn = prepareOneNoteReturn([qid]);
      try {
        const hadNote = hasQuestionOneNote(q);
        const resp = await fetch(`${API_BASE}/api/library/${qid}/onenote/attempt`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-QB-Request': '1' },
          body: '{}'
        });
        const data = await resp.json().catch(() => ({}));
        if (!resp.ok || !data.ok) {
          cancelReturn();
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
          showToast(hadNote && latest && latest.label ? `已新增并打开「${latest.label}」重做区` : '已创建并打开 OneNote 笔记', 'success');
        }
      } catch (err) {
        cancelReturn();
        showToast('写入 OneNote 笔记异常: ' + err.message, 'error');
      } finally {
        hideOneNoteBusy(token);
      }
    }

    async function batchOpenOneNote() {
      const ids = new Set(
        filteredQuestions.filter(q => selectedQuestionIds.has(q.id)).map(q => q.id)
      );
      selectedQuestionIds.forEach(id => ids.add(id));
      await openOneNotePractice({ ids: Array.from(ids) });
    }

    function resolveFolderTreeNode(nodeId) {
      const key = String(nodeId || '').trim();
      if (!key) return null;
      const registered = (typeof folderNodeRegistry !== 'undefined' && folderNodeRegistry && typeof folderNodeRegistry.get === 'function')
        ? folderNodeRegistry.get(key)
        : null;
      if (registered) return registered;
      if (key === 'all') return { id: 'all', type: 'all', label: '全部题库', children: [] };
      if (key.startsWith('smart:')) {
        return { id: key, type: 'smart', smartKey: key.slice('smart:'.length), label: key, children: [] };
      }
      if (key.startsWith('userfolder:')) {
        const fid = key.slice('userfolder:'.length);
        const uf = typeof readUserFolders === 'function' ? readUserFolders().find(f => String(f.id) === fid) : null;
        return { id: key, type: 'userfolder', folderId: fid, label: (uf && uf.name) || key, children: [] };
      }
      if (key.startsWith('paper:') || key.startsWith('book:')) {
        const isBook = key.startsWith('book:');
        const pid = key.slice(isBook ? 5 : 6);
        const paper = (typeof papersData !== 'undefined' && Array.isArray(papersData))
          ? papersData.find(p => String(p.id) === pid)
          : null;
        return { id: key, type: isBook ? 'book' : 'paper', paperId: pid, label: (paper && paper.name) || key, children: [] };
      }
      if (key.startsWith('custom:')) {
        const cid = key.slice('custom:'.length);
        const csf = typeof readCustomSmartFolders === 'function'
          ? readCustomSmartFolders().find(c => String(c.id) === cid)
          : null;
        return { id: key, type: 'custom', customId: cid, label: (csf && csf.name) || key, children: [] };
      }
      if (key.startsWith('tag:')) {
        const tid = key.slice('tag:'.length);
        const list = (typeof tagCatalogue !== 'undefined' && Array.isArray(tagCatalogue)) ? tagCatalogue : [];
        const byId = new Map(list.map(t => [String(t.id), t]));
        const rootTag = byId.get(tid);
        if (!rootTag) return null;
        const buildNode = (t, seen) => {
          const curId = String(t.id);
          if (seen.has(curId)) return null;
          seen.add(curId);
          const kids = list
            .filter(item => item && item.active !== false && Array.isArray(item.parent_ids) && item.parent_ids.map(String).includes(curId))
            .map(item => buildNode(item, seen))
            .filter(Boolean);
          return { id: 'tag:' + curId, type: 'tag', tagId: curId, label: t.name || curId, children: kids };
        };
        return buildNode(rootTag, new Set());
      }
      return null;
    }

    function buildFolderNodeFilterSpec(node) {
      if (!node) return null;
      const currentSort = (typeof filterState !== 'undefined' && filterState && filterState.sortBy)
        ? filterState.sortBy
        : 'number';
      if (node.type === 'all') {
        return { folderType: 'all', sortBy: currentSort };
      }
      if (node.type === 'userfolder') {
        return node.folderId ? { folderType: 'userfolder', userFolderId: node.folderId, sortBy: currentSort } : null;
      }
      if (node.type === 'paper' || node.type === 'book') {
        return node.paperId
          ? { folderType: node.type, paperId: node.paperId, folderPaperIds: [node.paperId], sortBy: currentSort }
          : null;
      }
      if (node.type === 'bookchapter') {
        return {
          folderType: 'bookchapter',
          folderSections: [{
            paperId: node.paperId,
            kind: 'chapter',
            value: node.chapterNo,
            groupName: node.chapterGroupName || ''
          }],
          sortBy: currentSort
        };
      }
      if (node.type === 'booksection') {
        return {
          folderType: 'booksection',
          folderSections: [{
            paperId: node.paperId,
            kind: 'section',
            chapterNo: node.chapterNo,
            groupName: node.chapterGroupName || '',
            value: node.sectionName,
            matchMode: node.sectionMatchMode || 'exact'
          }],
          sortBy: currentSort
        };
      }
      if (node.type === 'tag') {
        const tagIds = typeof collectTagIds === 'function'
          ? collectTagIds(node)
          : (node.tagId ? [node.tagId] : []);
        if (!tagIds.length) return null;
        return { folderType: 'tag', folderTagIds: tagIds, sortBy: currentSort };
      }
      if (node.type === 'group') {
        const folderPaperIds = [];
        const folderTagIds = [];
        const groupUserFolderIds = [];
        (node.children || []).forEach(c => {
          if (!c) return;
          if (c.type === 'paper' || c.type === 'book') folderPaperIds.push(c.paperId);
          else if (c.type === 'tag') {
            const tids = typeof collectTagIds === 'function' ? collectTagIds(c) : (c.tagId ? [c.tagId] : []);
            folderTagIds.push.apply(folderTagIds, tids);
          } else if (c.type === 'userfolder' && c.folderId) {
            groupUserFolderIds.push(c.folderId);
          }
        });
        if (!folderPaperIds.length && !folderTagIds.length && !groupUserFolderIds.length) return null;
        return {
          folderType: 'group',
          folderPaperIds,
          folderTagIds,
          _groupUserFolderIds: groupUserFolderIds,
          sortBy: currentSort
        };
      }
      if (node.type === 'smart') {
        if (node.smartKey === 'recent') {
          const isCurrentRecent = typeof filterState !== 'undefined' && filterState && filterState.smartFilter === 'recent';
          return {
            folderType: 'smart',
            smartFilter: 'recent',
            recentWindow: isCurrentRecent
              ? (typeof resolveRecentWindowKey === 'function' ? resolveRecentWindowKey(filterState.recentWindow) : (filterState.recentWindow || '30d'))
              : (typeof readPreferredRecentWindow === 'function' ? readPreferredRecentWindow() : '30d'),
            recentOnlyOneNote: isCurrentRecent && Boolean(filterState.recentOnlyOneNote),
            sortBy: currentSort
          };
        }
        return { folderType: 'smart', smartFilter: node.smartKey || '', sortBy: currentSort };
      }
      if (node.type === 'custom') {
        const item = typeof readCustomSmartFolders === 'function'
          ? readCustomSmartFolders().find(x => x.id === node.customId)
          : null;
        if (!item) return null;
        const f = item.filter || {};
        return {
          keyword: f.keyword || '',
          paperId: f.paperId || '',
          paperName: f.paperName || '',
          userFolderId: f.userFolderId || '',
          folderPaperIds: (f.paperIds || f.folderPaperIds || []).slice(),
          folderTagIds: (f.tagIds || f.folderTagIds || []).slice(),
          folderSections: (f.sections || f.folderSections || []).slice(),
          smartFilter: f.smartFilter || '',
          recentWindow: f.smartFilter === 'recent'
            ? (typeof resolveRecentWindowKey === 'function' ? resolveRecentWindowKey(f.recentWindow) : (f.recentWindow || '30d'))
            : '',
          recentOnlyOneNote: Boolean(f.recentOnlyOneNote),
          chapter: f.chapter || '',
          questionTypes: (f.questionTypes || []).slice(),
          difficultyStars: (f.difficultyStars || []).slice(),
          difficultyMinStar: f.difficultyMinStar || null,
          hasAnswer: !!f.hasAnswer,
          missingAnswer: !f.hasAnswer && !!f.missingAnswer,
          hasAnalysis: !!f.hasAnalysis,
          missingAnalysis: !f.hasAnalysis && !!f.missingAnalysis,
          hasOneNote: !!f.hasOneNote,
          bodyMode: f.bodyMode || '',
          selectedTagIds: (f.selectedTagIds || []).slice(),
          excludedTagIds: (f.excludedTagIds || []).slice(),
          tagLogic: f.tagLogic || 'and',
          tagAgePreset: f.tagAgePreset || '',
          sortBy: f.sortBy || 'number',
          datePreset: f.datePreset || '',
          dateFrom: f.dateFrom || '',
          dateTo: f.dateTo || '',
          excludeUsedMode: f.excludeUsedMode || '',
          folderType: 'custom'
        };
      }
      return null;
    }

    function collectFolderNodeDocumentIds(node, spec) {
      const docIds = new Set();
      if (spec) {
        if (spec.paperId) docIds.add(String(spec.paperId));
        (spec.folderPaperIds || []).forEach(id => { if (id) docIds.add(String(id)); });
        (spec.folderSections || []).forEach(sec => { if (sec && sec.paperId) docIds.add(String(sec.paperId)); });
      }
      const walkChildren = (n) => {
        if (!n) return;
        if ((n.type === 'paper' || n.type === 'book') && n.paperId) docIds.add(String(n.paperId));
        (n.children || []).forEach(walkChildren);
      };
      walkChildren(node);
      if (
        spec && (spec.userFolderId || (spec._groupUserFolderIds && spec._groupUserFolderIds.length)) &&
        typeof readUserFolders === 'function' &&
        typeof collectFolderSubtreeIds === 'function' &&
        typeof getEffectiveDocParentId === 'function' &&
        typeof papersData !== 'undefined' && Array.isArray(papersData)
      ) {
        const foldersList = readUserFolders();
        const ufIds = new Set();
        if (spec.userFolderId) collectFolderSubtreeIds(foldersList, spec.userFolderId).forEach(id => ufIds.add(id));
        (spec._groupUserFolderIds || []).forEach(fid => {
          collectFolderSubtreeIds(foldersList, fid).forEach(id => ufIds.add(id));
        });
        if (ufIds.size) {
          const placements = typeof readDocPlacements === 'function' ? readDocPlacements() : {};
          papersData.forEach(p => {
            if (!p || (p.published || 0) <= 0) return;
            const eff = getEffectiveDocParentId(p.id, p.materialType || 'exam', foldersList, placements);
            if (ufIds.has(eff)) docIds.add(String(p.id));
          });
        }
      }
      return Array.from(docIds);
    }

    async function fetchAndUpsertLibrarySlice(url, errorLabel) {
      if (typeof fetch !== 'function' || typeof upsertLibraryItemsById !== 'function') return true;
      try {
        const res = await fetch(url, {
          headers: { 'X-QB-Request': '1', 'Referer': window.location.href }
        });
        if (!res.ok) {
          showToast(`${errorLabel}（HTTP ${res.status}）`, 'error');
          return false;
        }
        const data = await res.json().catch(() => ({}));
        const rawItems = Array.isArray(data.items) ? data.items : [];
        if (rawItems.length && typeof convertLibraryListItem === 'function') {
          rawItems.forEach(it => {
            if (it && it.draft_id && typeof loadedSourceQuestionIds !== 'undefined') {
              loadedSourceQuestionIds.add(String(it.draft_id));
            }
          });
          upsertLibraryItemsById(rawItems.map((item, idx) => convertLibraryListItem(item, idx)));
        }
        return true;
      } catch (_) {
        showToast(`${errorLabel}，请重试`, 'error');
        return false;
      }
    }

    async function fetchMissingLibraryQuestionsByIds(rawIds) {
      if (typeof fetch !== 'function' || typeof upsertLibraryItemsById !== 'function') return true;
      const existing = new Set((questionsData || []).map(q => String(q.id)));
      const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
      const missing = [];
      const seen = new Set();
      for (const raw of (rawIds || [])) {
        const id = String(raw || '').trim();
        if (!id || seen.has(id) || existing.has(id) || !uuidPattern.test(id)) continue;
        seen.add(id);
        missing.push(id);
      }
      if (!missing.length) return true;
      for (let i = 0; i < missing.length; i += 100) {
        const chunk = missing.slice(i, i + 100);
        const url = `${API_BASE}/api/library?ids=${encodeURIComponent(chunk.join(','))}&bulk=1&limit=${chunk.length}&slim=1`;
        const ok = await fetchAndUpsertLibrarySlice(url, '补全文件夹题目失败');
        if (!ok) return false;
      }
      return true;
    }

    /**
     * 将自定义智能文件夹规则映射为 /api/library 支持的查询参数，便于大题库按需补拉命中题目。
     * @param {Object} spec 归一化后的筛选条件
     * @returns {URLSearchParams} 查询参数对象
     */
    function buildCustomSmartFolderLibraryQueryParams(spec) {
      const params = new URLSearchParams();
      if (!spec || typeof spec !== 'object') return params;
      const q = String(spec.keyword || '').trim();
      if (q) params.set('q', q);
      if (spec.paperId) params.set('document', String(spec.paperId));
      else if (Array.isArray(spec.folderPaperIds) && spec.folderPaperIds.length === 1 && spec.folderPaperIds[0]) {
        params.set('document', String(spec.folderPaperIds[0]));
      }
      if (Array.isArray(spec.questionTypes) && spec.questionTypes.length) {
        params.set('type', spec.questionTypes.join(','));
      }
      if (spec.hasAnswer) params.set('answer', 'yes');
      else if (spec.missingAnswer) params.set('answer', 'no');
      if (spec.hasAnalysis) params.set('has_analysis', 'yes');
      else if (spec.missingAnalysis) params.set('has_analysis', 'no');
      if (spec.bodyMode === 'source_image' || spec.bodyMode === 'text') {
        params.set('body_mode', spec.bodyMode);
      }
      if (spec.excludeUsedMode) {
        if (String(spec.excludeUsedMode).startsWith('batch:')) {
          params.set('exclude_used_batch', String(spec.excludeUsedMode).slice(6));
        } else {
          params.set('exclude_used_days', String(spec.excludeUsedMode));
        }
      }
      if (Array.isArray(spec.selectedTagIds) && spec.selectedTagIds.length) {
        params.set(spec.tagLogic === 'or' ? 'tag_any' : 'tag_all', spec.selectedTagIds.join(','));
      } else if (Array.isArray(spec.folderTagIds) && spec.folderTagIds.length) {
        params.set('tag_any', spec.folderTagIds.join(','));
      }
      if (Array.isArray(spec.excludedTagIds) && spec.excludedTagIds.length) {
        params.set('tag_not', spec.excludedTagIds.join(','));
      }
      if (spec.tagAgePreset) {
        params.set('tag_age', String(spec.tagAgePreset));
      }
      if (spec.smartFilter === 'recent') {
        const winKey = typeof resolveRecentWindowKey === 'function' ? resolveRecentWindowKey(spec.recentWindow) : (spec.recentWindow || '30d');
        params.set('viewed', winKey);
        if (spec.recentOnlyOneNote) params.set('viewed_source', 'onenote');
      }
      return params;
    }

    async function ensureFolderNodeQuestionsLoaded(node, spec, opts = null) {
      if (!spec) return true;
      const docIds = collectFolderNodeDocumentIds(node, spec);
      if (docIds.length && typeof papersData !== 'undefined' && Array.isArray(papersData) && typeof ensureDocumentQuestionsLoaded === 'function') {
        for (const docId of docIds) {
          const targetPaper = papersData.find(p => String(p.id) === docId);
          const wantTotal = (targetPaper && targetPaper.published) || 0;
          if (!targetPaper || wantTotal <= 0 || typeof fetch !== 'function') continue;
          let existingCount = 0;
          for (let i = 0; i < questionsData.length; i++) {
            if (String(questionsData[i].documentId) === docId) existingCount += 1;
          }
          if (existingCount < wantTotal) {
            const loadOpts = Object.assign({ silentSentinel: true }, opts || {});
            const res = await ensureDocumentQuestionsLoaded(docId, targetPaper, wantTotal, loadOpts);
            if (res && res.ok === false) return false;
          }
        }
      }
      if (spec.smartFilter === 'recent' && typeof ensureRecentViewedLoaded === 'function') {
        await ensureRecentViewedLoaded(spec.recentWindow, { onlyOneNote: Boolean(spec.recentOnlyOneNote) });
      }
      const needsLibraryCheck =
        (typeof libraryTotalCount === 'number' && questionsData.length < libraryTotalCount) ||
        Boolean(typeof libraryBackgroundPending !== 'undefined' && libraryBackgroundPending) ||
        Boolean(typeof libraryOnDemandMode !== 'undefined' && libraryOnDemandMode);
      if (!needsLibraryCheck || typeof fetch !== 'function') return true;

      const missingCandidates = [];
      if (spec.userFolderId && typeof collectUserFolderQuestionIds === 'function') {
        collectUserFolderQuestionIds(spec.userFolderId).forEach(id => missingCandidates.push(id));
      }
      (spec._groupUserFolderIds || []).forEach(fid => {
        if (typeof collectUserFolderQuestionIds === 'function') {
          collectUserFolderQuestionIds(fid).forEach(id => missingCandidates.push(id));
        }
      });
      if (typeof readDocFolderOverridesCached === 'function' || typeof readDocFolderOverrides === 'function') {
        const overrides = typeof readDocFolderOverridesCached === 'function' ? readDocFolderOverridesCached() : readDocFolderOverrides();
        docIds.forEach(docId => {
          const ov = overrides && overrides[docId];
          if (ov && Array.isArray(ov.added)) ov.added.forEach(id => missingCandidates.push(id));
        });
      }
      if (spec.smartFilter === 'favorites' && typeof favoritesSet !== 'undefined' && favoritesSet) {
        favoritesSet.forEach(id => missingCandidates.push(id));
      }
      if (missingCandidates.length) {
        const ok = await fetchMissingLibraryQuestionsByIds(missingCandidates);
        if (!ok) return false;
      }

      if (node && node.type === 'tag' && spec.folderTagIds && spec.folderTagIds.length) {
        const localCount = resolveFolderNodeQuestions(node, spec).length;
        if (localCount <= 50) {
          const url = `${API_BASE}/api/library?tag_any=${encodeURIComponent(spec.folderTagIds.join(','))}&bulk=1&limit=100&offset=0&slim=1`;
          const ok = await fetchAndUpsertLibrarySlice(url, '读取标签题目失败');
          if (!ok) return false;
        }
      }
      if (node && node.type === 'custom') {
        const params = buildCustomSmartFolderLibraryQueryParams(spec);
        const queryStr = params.toString();
        if (queryStr) {
          const url = `${API_BASE}/api/library?${queryStr}&bulk=1&limit=500&offset=0&slim=1`;
          const ok = await fetchAndUpsertLibrarySlice(url, '读取智能文件夹题目失败');
          if (!ok) return false;
          if (typeof renderFolderTree === 'function') renderFolderTree();
        }
      }
      return true;
    }

    function resolveFolderNodeQuestions(node, spec) {
      if (!spec) return [];
      const membershipCache = buildFilterMembershipCache(spec);
      let matched = [];
      if (node && node.type === 'group') {
        const hasSpecFolders = Boolean((spec.folderPaperIds && spec.folderPaperIds.length) || (spec.folderTagIds && spec.folderTagIds.length));
        const extraUfSet = new Set();
        (spec._groupUserFolderIds || []).forEach(fid => {
          if (typeof collectUserFolderQuestionIds === 'function') {
            collectUserFolderQuestionIds(fid, membershipCache.folders).forEach(id => extraUfSet.add(String(id)));
          }
        });
        matched = questionsData.filter(q => (
          (hasSpecFolders && questionMatchesFilterSpec(q, spec, membershipCache)) ||
          extraUfSet.has(String(q.id))
        ));
      } else {
        matched = questionsData.filter(q => questionMatchesFilterSpec(q, spec, membershipCache));
      }
      return sortQuestionsForSpec(matched, spec);
    }

    /**
     * 把任意左栏文件夹视作一次特殊的多选，直接解析有序题号并进入 OneNote 做题。
     */
    async function openFolderNodeOneNote(nodeId) {
      if (oneNoteBusyBlocked()) return false;
      const node = resolveFolderTreeNode(nodeId);
      if (!node || node.type === 'hint' || node.type === 'trash' || node.type === 'section' || node.type === 'action') {
        return false;
      }
      if (node.type === 'bookchapter' || node.type === 'booksection') {
        if (typeof assignTextbookChapters === 'function') assignTextbookChapters();
      }
      const spec = buildFolderNodeFilterSpec(node);
      if (!spec) {
        showToast('该文件夹内暂无可做题的已入库题目', 'info');
        return false;
      }
      const loadedOk = await ensureFolderNodeQuestionsLoaded(node, spec);
      if (!loadedOk) return false;
      if (node.type === 'bookchapter' || node.type === 'booksection') {
        if (typeof assignTextbookChapters === 'function') assignTextbookChapters();
      }

      if (node.type === 'all' && typeof libraryTotalCount === 'number' && libraryTotalCount > 50 && questionsData.length < libraryTotalCount) {
        showToast(`当前文件夹共有 ${libraryTotalCount} 道题，单次连续做题最多支持 50 题；请点进子文件夹或筛选后手动勾选`, 'info');
        return false;
      }

      const questions = resolveFolderNodeQuestions(node, spec);
      const ids = [];
      const seen = new Set();
      for (let i = 0; i < questions.length; i++) {
        const id = questions[i] && questions[i].id ? String(questions[i].id) : '';
        if (!id || seen.has(id)) continue;
        seen.add(id);
        ids.push(id);
      }

      if (ids.length === 0) {
        showToast('该文件夹内暂无可做题的已入库题目', 'info');
        return false;
      }
      if (ids.length === 1) {
        await goOneNote(ids[0]);
        return true;
      }
      if (ids.length > 50) {
        showToast(`当前文件夹共有 ${ids.length} 道题，单次连续做题最多支持 50 题；请点进子文件夹或筛选后手动勾选`, 'info');
        return false;
      }
      return await openOneNotePractice({ ids });
    }

    async function openFolderOneNotePractice(folderId) {
      const id = String(folderId || '').trim();
      if (!id) return false;
      return await openFolderNodeOneNote(id.startsWith('userfolder:') ? id : ('userfolder:' + id));
    }

    async function openOneNotePractice(
      selection,
      showError = message => showToast(message, 'error', { label: '知道了', run: () => {} })
    ) {
      if (oneNoteBusyBlocked()) return false;
      const count = selection.ids?.length;
      if (count !== undefined && (count < 2 || count > 50)) {
        showToast('请勾选 2 到 50 道题开始连续练习', 'info');
        return false;
      }
      // 全屏时先让出前台，OneNote 建好页后才能真的显示在最前面。
      releaseAppTopmostForExternalApp();
      const token = showOneNoteBusy('practice', [
        {
          title: count === undefined ? '正在准备 OneNote 练习题' : `正在准备 ${count} 道 OneNote 练习题`,
          detail: '正在按顺序写进同一个分区',
          hint: '小提示：OneNote 里 Ctrl+Alt+↑ / ↓ 切换题目',
        },
        {
          title: count === undefined ? '正在准备 OneNote 练习题' : `正在准备 ${count} 道 OneNote 练习题`,
          detail: '第一次使用会先在本机新建笔记本，不需要联网',
          hint: '小提示：OneNote 里 Ctrl+Alt+↑ / ↓ 切换题目',
        },
      ]);
      const cancelReturn = prepareOneNoteReturn(selection.ids || []);
      try {
        const resp = await fetch(`${API_BASE}/api/library/onenote/practice`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-QB-Request': '1' },
          body: JSON.stringify(selection),
        });
        const data = await resp.json().catch(() => ({}));
        let updated = false;
        const practicedIds = [];
        for (const [id, record] of Object.entries(data.records || {})) {
          const question = questionsData.find(q => q.id === id);
          if (!question) continue;
          question.onenote = record;
          practicedIds.push(id);
          updated = true;
        }
        if (practicedIds.length && typeof recordRecentQuestionsBatch === 'function') {
          recordRecentQuestionsBatch(practicedIds);
        }
        if (updated) refreshOneNoteFilterAndCounts();
        if (!resp.ok || !data.ok) {
          cancelReturn();
          showError(data.error || '未能打开 OneNote 连续练习');
          return false;
        }
        const practiceDay = String(data.date || '').slice(5);
        showToast(
          practiceDay ? `已打开 ${practiceDay} 的练习，可以从第一题做起` : '已打开第一题，可以从这里做起',
          'success'
        );
        return true;
      } catch (_) {
        cancelReturn();
        showError('OneNote 连续练习请求失败，请重试');
        return false;
      } finally {
        hideOneNoteBusy(token);
      }
    }

    async function openOneNotePracticeOrder(practiceId) {
      const dialog = document.getElementById('oneNotePracticeOrder');
      if (!dialog || dialog.open) return;
      const list = dialog.querySelector('ol');
      const status = dialog.querySelector('[role="status"]');
      const apply = dialog.querySelector('[data-apply]');
      try {
        const response = await fetch(`${API_BASE}/api/library/onenote/practice/${encodeURIComponent(practiceId)}`);
        const data = await response.json();
        if (!response.ok || !data.ok) {
          showToast(data.error || '无法读取这组 OneNote 练习', 'error');
          return;
        }
        if (dialog.open) return;
        dialog.dataset.practiceId = practiceId;
        const sessionEl = dialog.querySelector('[data-session]');
        if (sessionEl) {
          const session = String(data.section || data.date || '');
          sessionEl.textContent = session;
          sessionEl.hidden = !session;
        }
        const items = data.items;
        const countEl = dialog.querySelector('[data-count]');
        let submitting = false;
        const render = () => {
          list.replaceChildren();
          if (countEl) countEl.textContent = String(items.length);
          items.forEach((item, index) => {
            const row = document.createElement('li');
            row.className = 'onenote-order-row';
            const number = document.createElement('span');
            number.className = 'onenote-order-index';
            number.textContent = String(index + 1);
            const label = document.createElement('div');
            label.className = 'onenote-order-label';
            const name = document.createElement('div');
            name.className = 'onenote-order-name';
            name.textContent = item.label;
            const preview = document.createElement('div');
            preview.className = 'onenote-order-preview';
            preview.textContent = item.preview;
            label.append(name, preview);
            row.append(number, label);
            const arrows = [
              [-1, '上移', 'M12 19V5m0 0-5 5m5-5 5 5'],
              [1, '下移', 'M12 5v14m0 0 5-5m-5 5-5-5'],
            ];
            for (const [step, text, icon] of arrows) {
              const button = document.createElement('button');
              button.type = 'button';
              button.className = 'onenote-order-move';
              button.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${icon}"/></svg>`;
              button.title = text;
              button.setAttribute('aria-label', `${text}：${item.label}`);
              const next = index + step;
              button.disabled = submitting || next < 0 || next >= items.length;
              button.onclick = () => {
                [items[index], items[next]] = [items[next], items[index]];
                render();
                const moved = list.children[next].querySelector(`button:nth-of-type(${step < 0 ? 1 : 2})`);
                if (moved && !moved.disabled) moved.focus();
              };
              row.append(button);
            }
            list.append(row);
          });
        };
        status.textContent = '';
        apply.disabled = false;
        apply.onclick = async () => {
          if (submitting || oneNoteBusyBlocked()) return;
          submitting = true;
          apply.disabled = true;
          render();
          status.textContent = '正在按新顺序写入…';
          const ok = await openOneNotePractice(
            { ids: items.map(item => item.id), practice_id: practiceId },
            message => { status.textContent = message; }
          );
          submitting = false;
          apply.disabled = false;
          if (ok) dialog.close();
          else render();
        };
        render();
        dialog.showModal();
      } catch (_) {
        showToast('无法读取这组 OneNote 练习', 'error');
      }
    }

    let oneNoteTimelineData = null;
    let oneNoteTimelineQuestionId = '';
    async function loadOneNoteTimeline() {
      const panel = document.getElementById('onenoteTimelinePanel');
      if (!panel) return;
      panel.innerHTML = `<div class="bg-white rounded-2xl border border-slate-200 p-8 text-center text-xs text-slate-400">正在加载 OneNote 刷题时间轴…</div>`;
      try {
        const query = oneNoteTimelineQuestionId
          ? `?qid=${encodeURIComponent(oneNoteTimelineQuestionId)}`
          : '';
        const resp = await fetch(`${API_BASE}/api/library/onenote/timeline${query}`, {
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

    function openOneNoteTimelineForQuestion(qid) {
      closeOneNoteHistory();
      oneNoteTimelineQuestionId = String(qid || '');
      filterState.smartFilter = 'onenote_timeline';
      filterState.folderType = 'smart';
      applyFilters();
    }

    function clearOneNoteTimelineFilter() {
      oneNoteTimelineQuestionId = '';
      if (filterState.smartFilter === 'onenote_timeline') {
        void loadOneNoteTimeline();
      }
    }

