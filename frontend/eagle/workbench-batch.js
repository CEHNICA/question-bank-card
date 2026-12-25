// workbench-batch.js —— 从 eagle/workbench.js 拆出的试题复制、批量操作浮动工具栏与侧栏尺寸模块（#109）。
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

