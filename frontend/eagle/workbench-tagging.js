// workbench-tagging.js —— 从 eagle/workbench.js 拆出的试题评分持久化、右侧详情打分与快速联想打标框模块（#109）。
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

    function renderRightInspector(opts) {

      const isBatch = selectedQuestionIds.size > 1;
      const tagsOnly = Boolean(opts && opts.tagsOnly && !isBatch);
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

      if (!tagsOnly) {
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
    // 采用「乐观更新 + 单题串行队列 + 写响应直接回填」：
    // 避免等待沉重的整题详情接口或连点导致 expected_revisions 409。
    async function assignTagsToQuestion(q, addIds, removeIds, { deferRender = false } = {}) {
      if (!q || !q.id) return false;
      const qid = String(q.id);
      const addList = Array.from(new Set((addIds || []).map(String).filter(Boolean)));
      const removeList = Array.from(new Set((removeIds || []).map(String).filter(Boolean)));
      const removeSet = new Set(removeList);

      const queues = assignTagsToQuestion._queues || (assignTagsToQuestion._queues = new Map());
      const pendingMap = assignTagsToQuestion._pending || (assignTagsToQuestion._pending = new Map());

      const mapAssignments = (assignments) => assignments.filter(a => a && a.tag && a.tag.id).map(a => ({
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

      const syncSearchCopy = () => {
        if (typeof serverSearchItems !== 'undefined' && Array.isArray(serverSearchItems)) {
          for (let i = 0; i < serverSearchItems.length; i++) {
            const card = serverSearchItems[i];
            if (card && card !== q && String(card.id) === qid) {
              card.tags = Array.isArray(q.tags) ? q.tags.slice() : [];
              card.tagRevision = q.tagRevision;
              if ('aiSuggestedTags' in q) card.aiSuggestedTags = q.aiSuggestedTags;
            }
          }
        }
      };

      const syncSuggestionPreview = () => {
        if (q.tagSuggestion && typeof buildPendingTagSuggestions === 'function') {
          q.aiSuggestedTags = buildPendingTagSuggestions(q.tagSuggestion, q.tags || []);
        }
      };

      const bumpCatalogueCounts = (ids, delta) => {
        if (!delta || !ids.length) return;
        const idSet = new Set(ids.map(String));
        if (typeof tagCatalogue !== 'undefined' && Array.isArray(tagCatalogue)) {
          tagCatalogue.forEach(t => {
            if (!t || !idSet.has(String(t.id))) return;
            if (typeof t.count === 'number') t.count = Math.max(0, t.count + delta);
            if (typeof t.direct_count === 'number') t.direct_count = Math.max(0, t.direct_count + delta);
            if (typeof t.subtree_count === 'number') t.subtree_count = Math.max(0, t.subtree_count + delta);
          });
        }
        if (typeof tagGroupsData !== 'undefined' && Array.isArray(tagGroupsData)) {
          tagGroupsData.forEach(g => {
            if (!g || !Array.isArray(g.tags)) return;
            g.tags.forEach(t => {
              if (!t || !idSet.has(String(t.id))) return;
              if (typeof t.useCount === 'number') t.useCount = Math.max(0, t.useCount + delta);
            });
          });
        }
      };

      const findTagMeta = (tagId) => {
        if (typeof tagCatalogue !== 'undefined' && Array.isArray(tagCatalogue)) {
          const hit = tagCatalogue.find(t => t && String(t.id) === tagId);
          if (hit) return hit;
        }
        if (typeof tagGroupsData !== 'undefined' && Array.isArray(tagGroupsData)) {
          for (let i = 0; i < tagGroupsData.length; i++) {
            const g = tagGroupsData[i];
            const hit = g && Array.isArray(g.tags) ? g.tags.find(t => t && String(t.id) === tagId) : null;
            if (hit) return hit;
          }
        }
        return null;
      };

      const canPatchCardInPlace = () => {
        if (typeof updateQuestionCardTagsDisplay !== 'function') return false;
        if (typeof filteredQuestions === 'undefined' || !Array.isArray(filteredQuestions)) return false;
        if (typeof filterState !== 'object' || !filterState) return false;
        if (filterState.sortBy === 'tagged_asc' || filterState.sortBy === 'tagged_desc') return false;
        if (typeof questionMatchesFilterSpec !== 'function') return false;
        const wasInList = filteredQuestions.some(item => item && String(item.id) === qid);
        const cache = typeof buildFilterMembershipCache === 'function' ? buildFilterMembershipCache(filterState) : null;
        const stillMatches = Boolean(questionMatchesFilterSpec(q, filterState, cache));
        if (wasInList !== stillMatches) return false;
        return !wasInList || updateQuestionCardTagsDisplay(q);
      };

      const scheduleFolderTreeRender = () => {
        if (typeof renderFolderTree !== 'function') return;
        // 在真实浏览器环境中合并连续打标触发的左侧树重绘（4000+ 标签树无需每次连点都重建 3 遍）
        if (typeof document !== 'undefined' && typeof setTimeout === 'function' && typeof updateQuestionCardTagsDisplay === 'function') {
          if (assignTagsToQuestion._treeTimer) clearTimeout(assignTagsToQuestion._treeTimer);
          assignTagsToQuestion._treeTimer = setTimeout(() => {
            assignTagsToQuestion._treeTimer = null;
            renderFolderTree();
          }, 90);
          return;
        }
        renderFolderTree();
      };

      const scheduleBackgroundCatalogueReload = () => {
        if (deferRender || typeof reloadTagCatalogue !== 'function') return;
        if (typeof document !== 'undefined' && typeof setTimeout === 'function' && typeof updateQuestionCardTagsDisplay === 'function') {
          if (assignTagsToQuestion._catalogueTimer) clearTimeout(assignTagsToQuestion._catalogueTimer);
          assignTagsToQuestion._catalogueTimer = setTimeout(() => {
            assignTagsToQuestion._catalogueTimer = null;
            Promise.resolve(reloadTagCatalogue()).then(() => {
              if (typeof renderFolderTree === 'function') renderFolderTree();
            }).catch(() => {});
          }, 1500);
          return;
        }
        Promise.resolve(reloadTagCatalogue()).then(() => {
          if (typeof renderFolderTree === 'function') renderFolderTree();
        }).catch(() => {});
      };

      const flushUi = () => {
        if (deferRender) return;
        if (typeof renderRightInspector === 'function') renderRightInspector({ tagsOnly: true });
        if (!canPatchCardInPlace() && typeof applyFilters === 'function') {
          applyFilters({ preserveQuestionPosition: true });
        }
        scheduleFolderTreeRender();
      };

      // 1. 立即执行乐观更新，让右栏、题卡与搜索副本 0ms 响应
      const currentTags = Array.isArray(q.tags) ? q.tags.slice() : [];
      const removedEntries = [];
      const nextTags = [];
      currentTags.forEach(t => {
        if (t && removeSet.has(String(t.id))) removedEntries.push(t);
        else nextTags.push(t);
      });
      const existingNextIds = new Set(nextTags.filter(Boolean).map(t => String(t.id)));
      const addedEntries = [];
      addList.forEach(tagId => {
        if (existingNextIds.has(tagId)) return;
        const meta = findTagMeta(tagId);
        const entry = {
          id: meta ? meta.id : tagId,
          name: meta ? meta.name : tagId,
          kind: (meta && meta.kind) || '',
          color: (meta && meta.color) || '',
          source: 'human',
          needsReview: false,
          createdAt: '',
          updatedAt: '',
          useCount: 0,
          isPinned: false
        };
        addedEntries.push(entry);
        nextTags.push(entry);
        existingNextIds.add(tagId);
      });
      const addedIds = addedEntries.map(t => String(t.id));
      const removedIds = removedEntries.filter(t => t && !t.needsReview).map(t => String(t.id));

      q.tags = nextTags;
      syncSuggestionPreview();
      syncSearchCopy();
      bumpCatalogueCounts(addedIds, 1);
      bumpCatalogueCounts(removedIds, -1);
      flushUi();

      const rollbackOptimistic = () => {
        const addedIdSet = new Set(addedIds);
        const restored = (Array.isArray(q.tags) ? q.tags : []).filter(t => t && !addedIdSet.has(String(t.id)));
        const restoredIds = new Set(restored.filter(Boolean).map(t => String(t.id)));
        removedEntries.forEach(entry => {
          if (entry && !restoredIds.has(String(entry.id))) {
            restored.push(entry);
            restoredIds.add(String(entry.id));
          }
        });
        q.tags = restored;
        syncSuggestionPreview();
        syncSearchCopy();
        bumpCatalogueCounts(addedIds, -1);
        bumpCatalogueCounts(removedIds, 1);
        flushUi();
      };

      pendingMap.set(qid, (pendingMap.get(qid) || 0) + 1);
      const prevTask = queues.get(qid);
      const runRequest = async () => {
        const payload = {
          publication_ids: [q.id],
          add: addList,
          remove: removeList,
          scopes: {},
          expected_revisions: { [q.id]: q.tagRevision || 0 },
          request_id: makeRequestId('eagle-assign')
        };
        let succeeded = false;
        let result = null;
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
          result = await res.json();
          succeeded = true;
          recordTagUndo(result, [q.id]);
          if (result && result.revisions && typeof result.revisions[q.id] === 'number') {
            q.tagRevision = result.revisions[q.id];
          } else if (result && result.revisions && typeof result.revisions[qid] === 'number') {
            q.tagRevision = result.revisions[qid];
          }
          return true;
        } catch (e) {
          showToast('标签落库失败：' + e.message, 'error');
          return false;
        } finally {
          const remaining = Math.max(0, (pendingMap.get(qid) || 1) - 1);
          if (remaining === 0) pendingMap.delete(qid);
          else pendingMap.set(qid, remaining);
          if (!succeeded) {
            rollbackOptimistic();
          } else if (remaining === 0) {
            const serverAssignments = (result && Array.isArray(result.assignments))
              ? result.assignments
              : (result && result.assignments_by_publication && Array.isArray(result.assignments_by_publication[qid])
                ? result.assignments_by_publication[qid]
                : null);
            if (serverAssignments) {
              const tagSig = (arr) => (Array.isArray(arr) ? arr : [])
                .map(t => `${t && t.id}:${t && t.name}:${t && t.needsReview ? 1 : 0}`)
                .sort()
                .join('|');
              const prevSig = tagSig(q.tags);
              q.tags = mapAssignments(serverAssignments);
              q.detailReadError = '';
              syncSuggestionPreview();
              syncSearchCopy();
              // 仅当服务端返回的标签集合与乐观态有差异时才二次刷新 UI，避免回包时白白重绘一遍
              if (tagSig(q.tags) !== prevSig) {
                flushUi();
              }
            } else {
              await refreshQuestionFromServer(q);
              syncSearchCopy();
              flushUi();
            }
            scheduleBackgroundCatalogueReload();
          }
        }
      };

      const task = prevTask ? prevTask.catch(() => {}).then(runRequest) : runRequest();
      queues.set(qid, task);
      task.finally(() => {
        if (queues.get(qid) === task) queues.delete(qid);
      });
      return task;
    }

    // 从后端拉取该题的权威标签状态（真值回填）
    async function refreshQuestionFromServer(q) {
      try {
        const res = await fetch(`${API_BASE}/api/library/${q.id}`, {
          headers: { 'X-QB-Request': '1', 'Referer': window.location.href },
          cache: 'no-store'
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
        if (typeof serverSearchItems !== 'undefined' && Array.isArray(serverSearchItems)) {
          const qid = String(q.id);
          for (let i = 0; i < serverSearchItems.length; i++) {
            const card = serverSearchItems[i];
            if (card && card !== q && String(card.id) === qid) {
              card.tags = q.tags.slice();
              card.tagRevision = q.tagRevision;
              if ('aiSuggestedTags' in q) card.aiSuggestedTags = q.aiSuggestedTags;
            }
          }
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

      // 乐观更新：先立即把该条 AI 建议标为已采纳并把标签贴到当前题上，消除连点时的等待卡顿
      const prevDecision = sg.decision;
      const prevTags = Array.isArray(q.tags) ? q.tags.slice() : [];
      const optimisticId = sg.tag_id ? String(sg.tag_id) : '';
      const optimisticMeta = optimisticId
        ? (tagCatalogue.find(t => t && String(t.id) === optimisticId) || null)
        : (sg.name ? (tagCatalogue.find(t => t && t.active !== false && String(t.name) === String(sg.name)) || null) : null);
      const optimisticTagId = optimisticMeta ? String(optimisticMeta.id) : (optimisticId || `pending-ai-${originalIndex}`);
      const hadOptimisticTag = prevTags.some(t => t && String(t.id) === optimisticTagId);
      sg.decision = 'accepted';
      if (!hadOptimisticTag && sg.name) {
        q.tags = prevTags.concat([{
          id: optimisticTagId,
          name: (optimisticMeta && optimisticMeta.name) || sg.name,
          kind: (optimisticMeta && optimisticMeta.kind) || (sg.kind === 'method' ? 'method' : 'knowledge'),
          color: (optimisticMeta && optimisticMeta.color) || '',
          source: 'ai_accepted',
          needsReview: false,
          createdAt: '',
          updatedAt: '',
          useCount: 0,
          isPinned: false
        }]);
      }
      if (typeof buildPendingTagSuggestions === 'function') {
        q.aiSuggestedTags = buildPendingTagSuggestions(suggestion, q.tags || []);
      }
      renderRightInspector({ tagsOnly: true });
      if (typeof updateQuestionCardTagsDisplay === 'function') updateQuestionCardTagsDisplay(q);

      const rollbackAccept = () => {
        sg.decision = prevDecision;
        q.tags = prevTags;
        if (typeof buildPendingTagSuggestions === 'function') {
          q.aiSuggestedTags = buildPendingTagSuggestions(suggestion, q.tags || []);
        }
      };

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
          rollbackAccept();
          const msg = (body && body.error) || `HTTP ${res.status}`;
          await refreshQuestionFromServer(q);
          if (body && (body.partial_stale || body.stale)) {
            renderRightInspector({ tagsOnly: true });
            if (typeof updateQuestionCardTagsDisplay === 'function') updateQuestionCardTagsDisplay(q);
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
            renderRightInspector({ tagsOnly: true });
            if (typeof updateQuestionCardTagsDisplay === 'function') updateQuestionCardTagsDisplay(q);
            showToast(`标签「${sg.name || '未命名'}」已在题目上`, 'info');
            return;
          }
          if (fallbackTagId) {
            const assigned = await assignTagsToQuestion(q, [fallbackTagId], []);
            if (assigned) {
              showToast(`已采纳标签「${sg.name || '未命名'}」`, 'success');
            } else {
              renderRightInspector({ tagsOnly: true });
            }
            return;
          }
          showToast(`采纳失败：${msg}`, 'error');
          renderRightInspector({ tagsOnly: true });
          if (typeof updateQuestionCardTagsDisplay === 'function') updateQuestionCardTagsDisplay(q);
          return;
        }
        await refreshQuestionFromServer(q);
        renderRightInspector({ tagsOnly: true });
        const patched = typeof updateQuestionCardTagsDisplay === 'function'
          && typeof filterState === 'object'
          && filterState
          && !(filterState.selectedTagIds && filterState.selectedTagIds.length)
          && !(filterState.excludedTagIds && filterState.excludedTagIds.length)
          && !filterState.untaggedOnly
          && filterState.folderType !== 'tag'
          && filterState.folderType !== 'custom'
          && updateQuestionCardTagsDisplay(q);
        if (!patched && typeof applyFilters === 'function') applyFilters({ preserveQuestionPosition: true });
        if (typeof renderFolderTree === 'function') renderFolderTree();
        showToast(`已采纳标签「${sg.name || '未命名'}」`, 'success');
      } catch (e) {
        rollbackAccept();
        renderRightInspector({ tagsOnly: true });
        if (typeof updateQuestionCardTagsDisplay === 'function') updateQuestionCardTagsDisplay(q);
        showToast('采纳失败：' + e.message, 'error');
      }
    }

    async function addTagToCurrent(tagId) {
      const tag = tagCatalogue.find(t => String(t.id) === String(tagId))
        || tagGroupsData.flatMap(g => g.tags).find(t => String(t.id) === String(tagId));
      if (!tag) { showToast('标签不存在', 'error'); return; }
      const activeQ = questionsData.find(q => String(q.id) === String(currentActiveQuestionId))
        || (!currentActiveQuestionId ? questionsData[0] : null);
      if (!activeQ) { showToast('请先在中间列表选中一道题', 'error'); return; }
      if ((activeQ.tags || []).some(t => String(t.id) === String(tagId))) { showToast('该题已有此标签', 'info'); return; }
      const ok = await assignTagsToQuestion(activeQ, [tagId], []);
      if (ok) showToast(`已为题目追加标签「${tag.name}」`, 'success');
      return ok;
    }

    async function removeTagFromCurrent(tagId) {
      const activeQ = questionsData.find(q => String(q.id) === String(currentActiveQuestionId))
        || (!currentActiveQuestionId ? questionsData[0] : null);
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
      // 命中预建 O(1) 集合缓存，彻底避免 4000+ 标签 × 4000+ 题目的 O(T×Q) 输入卡顿
      if (tagIsUnusedCustom._usedIdSet) {
        return !tagIsUnusedCustom._usedIdSet.has(id);
      }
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
      const usedSet = new Set();
      if (typeof questionsData !== 'undefined' && Array.isArray(questionsData)) {
        for (let i = 0; i < questionsData.length; i += 1) {
          const qTags = questionsData[i] && questionsData[i].tags;
          if (!Array.isArray(qTags)) continue;
          for (let j = 0; j < qTags.length; j += 1) {
            const tid = qTags[j] && qTags[j].id;
            if (tid !== undefined && tid !== null) usedSet.add(String(tid));
          }
        }
      }
      const prevUsedSet = tagIsUnusedCustom._usedIdSet || null;
      tagIsUnusedCustom._usedIdSet = usedSet;
      let pool;
      try {
        pool = tagCatalogue.filter(t => t.active !== false && (
          !tagIsUnusedCustom(t)
          || String(t.name || '').trim().toLowerCase() === q
        ));
      } finally {
        tagIsUnusedCustom._usedIdSet = prevUsedSet;
      }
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
      // 单题贴已有标签已接入乐观更新 + 串行队列：回车立刻清空输入框，支持连续打标零等待
      if (picked.kind === 'match' && selectedQuestionIds.size <= 1) {
        if (tagComposeOpen && input.value.trim() === query) {
          input.value = '';
          hideTagSuggestDropdown();
        }
        void addTagToCurrent(picked.tag.id);
        return;
      }
      tagSuggestSaving = true;
      try {
        let saved;
        if (picked.kind === 'create') {
          saved = await createTagAndApply(picked.name);
        } else {
          saved = await assignTagToQuestions(picked.tag.id, [...selectedQuestionIds]);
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
        filterState.missingAnswer ||
        filterState.hasAnalysis ||
        filterState.missingAnalysis ||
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

