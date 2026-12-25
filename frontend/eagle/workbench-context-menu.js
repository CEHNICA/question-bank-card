// workbench-context-menu.js —— 从 eagle/workbench.js 拆出的试题专属右键菜单与更多操作上下文菜单模块（#109）。
    // ================= 试题专属右键/更多操作上下文菜单 (Eagle 风格体验) =================
    const EAGLE_LAST_FOLDER_KEY = 'eagle_last_used_folder_v1';
    const EAGLE_COPIED_TAGS_KEY = 'eagle_copied_tags_v1';
    let copiedQuestionTags = [];
    try {
      const savedTags = localStorage.getItem(EAGLE_COPIED_TAGS_KEY);
      if (savedTags) {
        const parsed = JSON.parse(savedTags);
        if (Array.isArray(parsed)) copiedQuestionTags = parsed;
      }
    } catch (e) {}

    const TAG_AGE_OPTIONS = [
      { key: '', label: '不限', shortLabel: '不限' },
      { key: 'within_7d', label: '近 7 天内打标', shortLabel: '近7天' },
      { key: 'within_30d', label: '近 30 天内打标', shortLabel: '近30天' },
      { key: 'older_30d', label: '超过 30 天前打标', shortLabel: '>30天' },
      { key: 'older_90d', label: '超过 90 天前打标', shortLabel: '>90天' },
      { key: 'older_180d', label: '超过半年（180 天）前打标', shortLabel: '>半年' },
      { key: 'older_365d', label: '超过 1 年前打标', shortLabel: '>1年' }
    ];

    function tagAgePresetLabel(preset) {
      const hit = TAG_AGE_OPTIONS.find(opt => opt.key === preset);
      return hit ? hit.label : '';
    }

    function focusQuestionTagOnly(tagId) {
      hideEagleContextMenu();
      const tid = String(tagId || '');
      if (!tid) return;
      const nodeId = 'tag:' + tid;
      if (typeof folderNodeRegistry !== 'undefined' && folderNodeRegistry.has(nodeId)) {
        applyFolderNode(nodeId);
        return;
      }
      filterState.selectedTagIds = [tid];
      filterState.excludedTagIds = filterState.excludedTagIds.filter(id => id !== tid);
      syncFilterDropdownStates();
      applyFilters();
    }

    /** 仿 Eagle：左键点标签 = 只看库中带这个标签的题（右键仍开菜单）。 */
    function onQuestionTagClick(event, tagId) {
      if (event) {
        event.preventDefault();
        event.stopPropagation();
      }
      const tid = String(tagId || '');
      if (!tid) return;
      const allFlat = (typeof tagGroupsData !== 'undefined' ? tagGroupsData : [])
        .flatMap(g => g.tags || []);
      const fromCatalogue = allFlat.find(t => t && String(t.id) === tid);
      const fromCard = (questionsData || [])
        .flatMap(q => q.tags || [])
        .find(t => t && String(t.id) === tid);
      const name = (fromCatalogue && fromCatalogue.name) || (fromCard && fromCard.name) || '';
      focusQuestionTagOnly(tid);
      showToast(name ? `已筛选标签「${name}」` : '已按该标签筛选', 'success');
    }

    function filterByQuestionTag(tagId, mode) {
      hideEagleContextMenu();
      const tid = String(tagId || '');
      if (!tid) return;
      if (mode === 'exclude') {
        if (!filterState.excludedTagIds.includes(tid)) filterState.excludedTagIds.push(tid);
        filterState.selectedTagIds = filterState.selectedTagIds.filter(id => id !== tid);
      } else {
        if (!filterState.selectedTagIds.includes(tid)) filterState.selectedTagIds.push(tid);
        filterState.excludedTagIds = filterState.excludedTagIds.filter(id => id !== tid);
      }
      syncFilterDropdownStates();
      applyFilters();
    }

    function filterByQuestionTagWithAge(tagId, preset) {
      hideEagleContextMenu();
      const tid = String(tagId || '');
      if (tid) {
        if (!filterState.selectedTagIds.includes(tid)) filterState.selectedTagIds.push(tid);
        filterState.excludedTagIds = filterState.excludedTagIds.filter(id => id !== tid);
      }
      filterState.tagAgePreset = String(preset || '');
      syncFilterDropdownStates();
      applyFilters();
    }

    function sortByQuestionTagTime(tagId, sortMode) {
      hideEagleContextMenu();
      const tid = String(tagId || '');
      const alreadyTargeted = tid && (
        (filterState.selectedTagIds || []).includes(tid) ||
        (filterState.folderTagIds || []).includes(tid)
      );
      if (tid && !alreadyTargeted) {
        filterState.selectedTagIds = [tid];
        filterState.excludedTagIds = filterState.excludedTagIds.filter(id => id !== tid);
      }
      filterState.sortBy = sortMode === 'tagged_asc' ? 'tagged_asc' : 'tagged_desc';
      syncFilterDropdownStates();
      applyFilters();
    }

    async function removeTagFromQuestion(qid, tagId) {
      hideEagleContextMenu();
      const targetQ = questionsData.find(item => String(item.id) === String(qid));
      if (!targetQ || !tagId) return;
      const ok = await assignTagsToQuestion(targetQ, [], [tagId]);
      if (ok) showToast('已从本题移除标签', 'success');
    }

    function openQuestionTagContextMenu(e, qid, tagId) {
      if (e) {
        e.preventDefault();
        e.stopPropagation();
      }
      const q = questionsData.find(item => String(item.id) === String(qid));
      if (!q) return;
      const tagObj = (q.tags || []).find(t => t && String(t.id) === String(tagId));
      if (!tagObj) return;

      const menuEl = document.getElementById('eagleContextMenu');
      if (!menuEl) return;

      const timeInfo = formatTagRelativeAndExactTime(tagObj.createdAt);
      const updInfo = tagObj.updatedAt ? formatTagRelativeAndExactTime(tagObj.updatedAt) : null;
      const showUpdated = Boolean(
        updInfo && updInfo.ms && timeInfo.ms && (updInfo.ms - timeInfo.ms > 60000)
      );
      const srcLabel = formatTagSourceLabel(tagObj.source);
      const kindLabel = tagObj.kind === 'method' ? '解题方法' : (tagObj.kind === 'knowledge' ? '知识点' : '标签');
      const dotColor = /^#[0-9a-fA-F]{6}$/.test(String(tagObj.color || '')) ? tagObj.color : '#10b981';
      const safeQid = escapeInlineJsArg(q.id);
      const safeTagId = escapeInlineJsArg(tagObj.id);
      const safeTagName = escapeInlineJsArg(tagObj.name || '');

      const ageItemsHtml = TAG_AGE_OPTIONS.map(opt => {
        const active = (filterState.tagAgePreset || '') === opt.key && (filterState.selectedTagIds || []).includes(tagObj.id);
        const cls = active ? 'bg-emerald-50 text-emerald-800 font-semibold' : 'text-slate-700 hover:bg-slate-100';
        const check = active ? '<span class="text-emerald-600 font-bold text-xs">\u2713</span>' : '';
        return `<div data-ctx-item="1" onclick="filterByQuestionTagWithAge('${safeTagId}', '${opt.key}')" class="flex items-center justify-between px-2.5 py-1.5 rounded cursor-pointer transition-colors ${cls}"><span class="truncate">${escapeHtml(opt.label)}</span>${check}</div>`;
      }).join('');

      const ageFlyout = eagleMenuFlyout({
        icon: '🕒',
        title: '按打标时长筛选',
        current: filterState.tagAgePreset ? (TAG_AGE_OPTIONS.find(o => o.key === filterState.tagAgePreset)?.shortLabel || '') : '',
        itemsHtml: ageItemsHtml
      });

      const sortFlyout = eagleMenuFlyout({
        icon: '↕️',
        title: '按此标签时间排序',
        itemsHtml: `
          <div data-ctx-item="1" onclick="sortByQuestionTagTime('${safeTagId}', 'tagged_desc')" class="flex items-center gap-2 px-2.5 py-1.5 rounded text-slate-700 hover:bg-slate-100 cursor-pointer transition-colors">
            <span class="text-sm shrink-0">🏷️</span><span class="truncate">最新打标优先</span>
          </div>
          <div data-ctx-item="1" onclick="sortByQuestionTagTime('${safeTagId}', 'tagged_asc')" class="flex items-center gap-2 px-2.5 py-1.5 rounded text-slate-700 hover:bg-slate-100 cursor-pointer transition-colors">
            <span class="text-sm shrink-0">⏳</span><span class="truncate">最早打标优先（翻旧账）</span>
          </div>
        `
      });

      menuEl.innerHTML = `
        <div class="px-3 py-2 border-b border-slate-100 bg-slate-50/90 rounded-t-lg space-y-1">
          <div class="flex items-center justify-between gap-2">
            <div class="flex items-center gap-1.5 min-w-0">
              <span class="w-2 h-2 rounded-full shrink-0" style="background:${dotColor}"></span>
              <span class="font-bold text-slate-900 text-xs truncate">${escapeHtml(tagObj.name || '')}</span>
            </div>
            <span class="px-1.5 py-0.5 rounded bg-slate-200/70 text-slate-600 text-[10px] font-medium shrink-0">${kindLabel}</span>
          </div>
          <div id="tagCtxTimestampInfo" class="rounded-md bg-white border border-slate-200/80 px-2 py-1.5 space-y-0.5 select-text">
            <div class="flex items-center justify-between gap-2 text-[11px] font-semibold text-slate-800">
              <span>🕒 ${escapeHtml(timeInfo.ms ? ('打标于 ' + timeInfo.relative) : timeInfo.relative)}</span>
            </div>
            ${timeInfo.exact ? `<div class="text-[10px] text-slate-500 font-mono">${escapeHtml(timeInfo.exact)} · ${escapeHtml(srcLabel)}</div>` : `<div class="text-[10px] text-slate-400">${escapeHtml(srcLabel)}</div>`}
            ${showUpdated ? `<div class="text-[10px] text-slate-400 font-mono">最近更新：${escapeHtml(updInfo.exact)}</div>` : ''}
          </div>
        </div>
        <div class="p-1 space-y-0.5">
          ${treeMenuItem('📂', '只看该标签（含子标签）', `focusQuestionTagOnly('${safeTagId}')`)}
          ${treeMenuItem('🔍', '在当前结果中筛选此标签', `filterByQuestionTag('${safeTagId}', 'select')`)}
          ${treeMenuItem('🚫', '从当前结果排除此标签', `filterByQuestionTag('${safeTagId}', 'exclude')`)}
          ${treeMenuItem('📋', '复制标签名', `copyTagNameToClipboard('${safeTagName}')`)}
          <div data-ctx-sep="1" class="my-1 border-t border-slate-100"></div>
          ${ageFlyout}
          ${sortFlyout}
          <div data-ctx-sep="1" class="my-1 border-t border-slate-100"></div>
          <div data-ctx-item="1" onclick="removeTagFromQuestion('${safeQid}', '${safeTagId}')" class="flex items-center gap-2 px-2.5 py-1.5 rounded text-rose-600 hover:bg-rose-50 cursor-pointer transition-colors font-medium">
            <span class="text-sm shrink-0">✕</span><span class="truncate">从本题移除此标签</span>
          </div>
        </div>
      `;
      positionEagleContextMenu(menuEl, e, 260, 340);
    }

    function questionSortMenuBlock() {
      const current = sortModeMeta(filterState.sortBy).label;
      let itemsHtml = '';
      SORT_MODE_OPTIONS.forEach((item, index) => {
        if (item.groupStart && index > 0) {
          itemsHtml += '<div data-ctx-sep="1" class="my-1 border-t border-slate-100"></div>';
        }
        const active = filterState.sortBy === item.mode;
        const cls = active
          ? 'bg-emerald-50 text-emerald-800 font-semibold'
          : 'text-slate-700 hover:bg-slate-100';
        const check = active ? '<span class="text-emerald-600 font-bold text-xs">\u2713</span>' : '';
        itemsHtml += `<div data-ctx-item="1" onclick="handleSortChange('${item.mode}')" class="flex items-center justify-between px-2.5 py-1.5 rounded cursor-pointer transition-colors ${cls}"><div class="flex items-center gap-2 min-w-0"><span class="text-sm shrink-0">${item.icon}</span><span class="truncate">${item.label}</span></div>${check}</div>`;
      });
      return eagleMenuFlyout({
        icon: '\u2195\uFE0F',
        title: '题目排序',
        current,
        itemsHtml
      });
    }

    function openQuestionContextMenu(e, qid) {
      if (e) {
        e.preventDefault();
        e.stopPropagation();
      }
      const q = questionsData.find(item => item.id === qid);
      if (!q) return;

      const menuEl = document.getElementById('eagleContextMenu');
      if (!menuEl) return;

      const triggerBtn = e && (
        (e.currentTarget && e.currentTarget.tagName === 'BUTTON' && e.currentTarget)
        || (e.target && typeof e.target.closest === 'function' && e.target.closest('button'))
      );
      if (e && e.type === 'click' && triggerBtn && !menuEl.classList.contains('hidden') && activeContextMenuTriggerEl === triggerBtn) {
        hideEagleContextMenu();
        return;
      }

      currentActiveQuestionId = qid;
      focusQuestion(qid, { trackRecent: false });

      // 卡片/右侧栏已有按钮的动作不进右键：收藏、试题篮、查看解析、核验证据、
      // OneNote 打开、写名字、贴标签、加文件夹——避免和界面按钮重复。
      const hasOneNote = hasQuestionOneNote(q);
      const hasCopiedTags = Array.isArray(copiedQuestionTags) && copiedQuestionTags.length > 0;
      const inRecentView = filterState.smartFilter === 'recent';
      const hasRecentRecord = Boolean(
        inRecentView
        || (Number(q.lastViewedMs) || 0) > 0
        || (typeof recentQuestionIdSet === 'function' && recentQuestionIdSet().has(String(q.id)))
      );

      const isBatchContext = selectedQuestionIds.size > 1;
      const relationsFlyout = !isBatchContext && window.QuestionRelations?.buildContextMenuFlyout
        ? (() => {
            const relFlyout = window.QuestionRelations.buildContextMenuFlyout(q.id);
            return eagleMenuFlyout({
              icon: '🔗',
              title: '问题脉络',
              current: relFlyout.current,
              itemsHtml: relFlyout.itemsHtml
            });
          })()
        : '';

      const copyFlyout = eagleMenuFlyout({
        icon: '📋',
        title: '复制',
        itemsHtml: `
          <div data-ctx-item="1" onclick="copyQuestionImage('${q.id}'); hideEagleContextMenu();" class="flex items-center gap-2 px-2.5 py-1.5 rounded text-slate-700 hover:bg-emerald-50 hover:text-emerald-800 cursor-pointer transition-colors">
            <span class="text-sm shrink-0">📷</span><span class="truncate font-medium">复制题目图片</span>
          </div>
          <div data-ctx-item="1" onclick="copyQuestionText('${q.id}', 'markdown'); hideEagleContextMenu();" class="flex items-center gap-2 px-2.5 py-1.5 rounded text-slate-700 hover:bg-slate-100 cursor-pointer transition-colors">
            <span class="text-sm shrink-0">📋</span><span class="truncate">复制题目 Markdown</span>
          </div>
          <div data-ctx-item="1" onclick="copyQuestionText('${q.id}', 'with_solution'); hideEagleContextMenu();" class="flex items-center gap-2 px-2.5 py-1.5 rounded text-slate-700 hover:bg-slate-100 cursor-pointer transition-colors">
            <span class="text-sm shrink-0">📝</span><span class="truncate">复制题干 + 参考解析</span>
          </div>
          <div data-ctx-item="1" onclick="copyQuestionTags('${q.id}'); hideEagleContextMenu();" class="flex items-center gap-2 px-2.5 py-1.5 rounded text-slate-700 hover:bg-slate-100 cursor-pointer transition-colors">
            <span class="text-sm shrink-0">🔖</span><span class="truncate">复制标签</span>
          </div>
          <div data-ctx-item="1" onclick="pasteQuestionTags(['${q.id}']); hideEagleContextMenu();" class="flex items-center gap-2 px-2.5 py-1.5 rounded ${hasCopiedTags ? 'text-slate-700 hover:bg-slate-100 cursor-pointer' : 'text-slate-300 cursor-not-allowed'} transition-colors">
            <span class="text-sm shrink-0">📌</span><span class="truncate">粘贴标签${hasCopiedTags ? ' (' + copiedQuestionTags.length + ')' : ''}</span>
          </div>
        `
      });

      const optionLayoutFlyout = (q.rawOptions && Object.keys(q.rawOptions).length > 0) ? (() => {
        const curOptLayout = readEagleOptionLayoutFor(q.id);
        const ownOverride = readJsonStore(EAGLE_OPTION_OVERRIDES_KEY)[String(q.id)] || '';
        const itemsHtml = [
          `<div data-ctx-item="1" onclick="setEagleOptionLayoutFor('${q.id}', 'inherit'); hideEagleContextMenu();" class="flex items-center gap-2 px-2.5 py-1.5 rounded text-slate-700 hover:bg-emerald-50 hover:text-emerald-800 cursor-pointer transition-colors"><span class="text-sm shrink-0">${!ownOverride ? '●' : '○'}</span><span class="truncate">跟随全局设置</span></div>`,
          ...EAGLE_OPTION_LAYOUTS.map(item => `
            <div data-ctx-item="1" onclick="setEagleOptionLayoutFor('${q.id}', '${item.key}'); hideEagleContextMenu();" class="flex items-center gap-2 px-2.5 py-1.5 rounded text-slate-700 hover:bg-emerald-50 hover:text-emerald-800 cursor-pointer transition-colors" title="${escapeHtml(item.hint)}">
              <span class="text-sm shrink-0">${ownOverride && curOptLayout === item.key ? '●' : '○'}</span><span class="truncate">${item.label}</span>
            </div>`)
        ].join('');
        return eagleMenuFlyout({ icon: '⊞', title: '本题选项排列', itemsHtml });
      })() : '';

      const moreFlyout = eagleMenuFlyout({
        icon: '⋯',
        title: '更多',
        itemsHtml: `
          <div data-ctx-item="1" onclick="openQuickLookModal('${q.id}'); hideEagleContextMenu();" class="flex items-center gap-2 px-2.5 py-1.5 rounded text-slate-700 hover:bg-slate-100 cursor-pointer transition-colors">
            <span class="text-sm shrink-0">🔍</span><span class="truncate">全屏快速审题</span>
          </div>
          <div data-ctx-item="1" onclick="locateQuestionFolderInTree('${q.id}'); hideEagleContextMenu();" class="flex items-center gap-2 px-2.5 py-1.5 rounded text-slate-700 hover:bg-slate-100 cursor-pointer transition-colors">
            <span class="text-sm shrink-0">📍</span><span class="truncate">定位到所属文件夹</span>
          </div>
          ${!inRecentView && hasRecentRecord ? `
          <div data-ctx-item="1" onclick="removeQuestionFromRecentViews('${q.id}'); hideEagleContextMenu();" class="flex items-center gap-2 px-2.5 py-1.5 rounded text-amber-700 hover:bg-amber-50 cursor-pointer transition-colors">
            <span class="text-sm shrink-0">🕒</span><span class="truncate">从最近浏览移除</span>
          </div>
          ` : ''}
          ${filterState.userFolderId ? `
          <div data-ctx-item="1" onclick="removeQuestionsFromUserFolder(['${q.id}'], '${filterState.userFolderId}'); hideEagleContextMenu();" class="flex items-center gap-2 px-2.5 py-1.5 rounded text-rose-600 hover:bg-rose-50 cursor-pointer transition-colors">
            <span class="text-sm shrink-0">📤</span><span class="truncate">从当前文件夹移出</span>
          </div>
          ` : ''}
        `
      });

      const menuHtml = `
        <div class="px-3 py-1.5 text-[11px] font-bold text-slate-700 border-b border-slate-100 flex items-center justify-between bg-slate-50/80 rounded-t-lg">
          <span class="truncate max-w-[170px] text-slate-900">${escapeHtml(questionIdentity(q))} · ${escapeHtml(q.questionType)}</span>
          <span class="text-amber-500 font-bold ml-1">${q.difficultyStars > 0 ? '★'.repeat(q.difficultyStars) : ''}</span>
        </div>

        <div class="px-2 pt-1.5 pb-1 border-b border-slate-100 sticky top-0 bg-white/95 backdrop-blur-xs z-10">
          <input
            id="contextMenuSearchInput" aria-label="搜索菜单动作"
            type="text"
            placeholder="🔍 搜索菜单动作..."
            oninput="filterEagleContextMenu(this.value)"
            onclick="event.stopPropagation()"
            onkeydown="if (event.key === 'Escape') { event.preventDefault(); hideEagleContextMenu(); } else { event.stopPropagation(); }"
            class="w-full px-2 py-1 text-[11px] rounded border border-slate-200 bg-slate-50 focus:bg-white focus:border-emerald-500 outline-none"
          >
        </div>

        <div class="p-1 space-y-0.5">
          <div
            data-ctx-item="1"
            onclick="openSolutionEditorForId('${q.id}', { focusField: 'stem' }); hideEagleContextMenu();"
            class="flex items-center gap-2 px-2.5 py-1.5 rounded text-slate-800 hover:bg-emerald-50 cursor-pointer transition-colors font-semibold"
          >
            <span class="text-sm shrink-0">✏️</span>
            <span class="truncate">编辑</span>
          </div>
          <div
            data-ctx-item="1"
            onclick="openOriginalRecropModal('${q.id}'); hideEagleContextMenu();"
            class="flex items-center gap-2 px-2.5 py-1.5 rounded text-emerald-800 hover:bg-emerald-50 cursor-pointer transition-colors font-semibold"
          >
            <span class="text-sm shrink-0">✂️</span>
            <span class="truncate">原卷重框与重新识别</span>
          </div>
          <div
            data-ctx-item="1"
            onclick="openSimilarQuestionsModal('${q.id}'); hideEagleContextMenu();"
            class="flex items-center gap-2 px-2.5 py-1.5 rounded text-indigo-800 hover:bg-indigo-50 cursor-pointer transition-colors font-semibold"
          >
            <span class="text-sm shrink-0">🔍</span>
            <span class="truncate">查找相似题</span>
          </div>
          ${q.isSourceImage ? `
          <div
            data-ctx-item="1"
            onclick="ocrUpgradeQuestion('${q.id}'); hideEagleContextMenu();"
            class="flex items-center justify-between px-2.5 py-1.5 rounded text-sky-800 hover:bg-sky-50 cursor-pointer transition-colors font-semibold"
          >
            <div class="flex items-center gap-2 min-w-0">
              <span class="text-sm shrink-0">🤖</span>
              <span class="truncate">AI 识别转文字</span>
            </div>
            <span class="text-[10px] text-sky-600 font-mono shrink-0">升级文字版</span>
          </div>
          ` : ''}
          ${(() => {
            const wbEnabled = typeof isEaglePluginEnabled !== 'function' || isEaglePluginEnabled('tiyouju-whiteboard', true);
            const oneNoteEnabled = typeof isEaglePluginEnabled === 'function' ? isEaglePluginEnabled('tiyouju-onenote', false) : true;
            if (!wbEnabled && !oneNoteEnabled) return '';
            const cachedWb = typeof whiteboardBoardsCache !== 'undefined' ? whiteboardBoardsCache.get(String(q.id)) : undefined;
            const wbCount = Array.isArray(cachedWb) ? cachedWb.length : Math.max(0, Number(q.whiteboardCount || 0));
            const oneList = typeof oneNotePracticeList === 'function' ? oneNotePracticeList(q).practices : [];
            const oneCount = Number((q.onenote && q.onenote.practice_count) || 0) || oneList.length;
            const blocks = ['<div data-ctx-sep="1" class="my-1 border-t border-slate-100"></div>'];
            if (wbEnabled) {
              blocks.push(`
                <div
                  data-ctx-item="1"
                  onclick="openQuestionWhiteboard('${q.id}'); hideEagleContextMenu();"
                  class="flex items-center justify-between px-2.5 py-1.5 rounded text-emerald-900 bg-emerald-50 hover:bg-emerald-100 cursor-pointer transition-colors group font-semibold mb-1"
                >
                  <div class="flex items-center gap-2 min-w-0">
                    <span class="note-status-dot ${wbCount > 0 ? 'is-whiteboard' : 'is-idle'}" aria-hidden="true"></span>
                    <span class="truncate">${wbCount > 0 ? '打开手写白板' : '在手写白板中做题'}</span>
                  </div>
                  <span class="text-[10px] text-emerald-700 font-mono shrink-0">${wbCount > 0 ? `${wbCount} 页草稿` : 'Ctrl+H'}</span>
                </div>
              `);
              if (wbCount > 0) {
                blocks.push(`
                  <div
                    data-ctx-item="1"
                    onclick="openQuestionWhiteboard('${q.id}', true); hideEagleContextMenu();"
                    class="flex items-center justify-between gap-2 px-2.5 py-1 rounded text-slate-600 hover:bg-slate-100 cursor-pointer transition-colors text-[11px] mb-1"
                  >
                    <span class="truncate">+ 新建白板重做页</span>
                    <span class="text-[10px] text-slate-400 font-mono shrink-0">Ctrl+Shift+H</span>
                  </div>
                `);
              }
            }
            if (oneNoteEnabled) {
              if (!hasOneNote) {
                blocks.push(`
                  <div
                    data-ctx-item="1"
                    onclick="goOneNote('${q.id}'); hideEagleContextMenu();"
                    class="flex items-center justify-between px-2.5 py-1.5 rounded text-purple-900 bg-purple-50 hover:bg-purple-100 cursor-pointer transition-colors group font-semibold"
                  >
                    <div class="flex items-center gap-2 min-w-0">
                      <span class="note-status-dot is-idle" aria-hidden="true"></span>
                      <span class="truncate">在 OneNote 中做题</span>
                    </div>
                    <span class="text-[10px] text-purple-600 font-mono shrink-0">Ctrl+M</span>
                  </div>
                `);
              } else {
                blocks.push(`
                  <div
                    data-ctx-item="1"
                    onclick="openOneNotePage('${q.id}'); hideEagleContextMenu();"
                    class="flex items-center justify-between px-2.5 py-1.5 rounded text-purple-900 bg-purple-50 hover:bg-purple-100 cursor-pointer transition-colors group font-semibold mb-1"
                  >
                    <div class="flex items-center gap-2 min-w-0">
                      <span class="note-status-dot is-onenote" aria-hidden="true"></span>
                      <span class="truncate">打开 OneNote 笔记</span>
                    </div>
                    <span class="text-[10px] text-purple-700 font-mono shrink-0">${oneCount > 1 ? `${oneCount} 次记录` : '有笔记'}</span>
                  </div>
                  <div
                    data-ctx-item="1"
                    onclick="startOneNoteAttempt('${q.id}'); hideEagleContextMenu();"
                    class="flex items-center justify-between gap-2 px-2.5 py-1 rounded text-slate-600 hover:bg-slate-100 cursor-pointer transition-colors text-[11px]"
                  >
                    <span class="truncate">+ 追加今日练习</span>
                    <span class="text-[10px] text-slate-400 font-mono shrink-0">Ctrl+Shift+M</span>
                  </div>
                  <div
                    data-ctx-item="1"
                    onclick="unbindOneNotePage('${q.id}'); hideEagleContextMenu();"
                    class="flex items-center gap-2 px-2.5 py-1 rounded text-rose-600 hover:bg-rose-50 cursor-pointer transition-colors text-[11px]"
                  >
                    <span>✕</span>
                    <span>取消 OneNote 笔记关联</span>
                  </div>
                `);
              }
            }
            return blocks.join('');
          })()}
          <div data-ctx-sep="1" class="my-1 border-t border-slate-100"></div>
          ${relationsFlyout}
          ${copyFlyout}
          ${optionLayoutFlyout}
          ${moreFlyout}
          ${questionSortMenuBlock()}
          <div data-ctx-sep="1" class="my-1 border-t border-slate-100"></div>
          ${inRecentView ? `
          <div
            data-ctx-item="1"
            onclick="removeQuestionFromRecentViews('${q.id}'); hideEagleContextMenu();"
            class="flex items-center gap-2 px-2.5 py-1.5 rounded text-amber-700 hover:bg-amber-50 cursor-pointer transition-colors font-medium"
          >
            <span class="text-sm shrink-0">🕒</span>
            <span class="truncate">从最近浏览移除</span>
          </div>
          ` : ''}
          <div
            data-ctx-item="1"
            onclick="publishQuestionToCommunity('${q.id}'); hideEagleContextMenu();"
            class="flex items-center gap-2 px-2.5 py-1.5 rounded text-emerald-700 hover:bg-emerald-50 cursor-pointer transition-colors font-medium"
          >
            <span class="text-sm">☁️</span>
            <span>分享这一道题…</span>
          </div>
          <div 
            data-ctx-item="1"
            onclick="confirmDeleteQuestions(['${q.id}']); hideEagleContextMenu();" 
            class="flex items-center gap-2 px-2.5 py-1.5 rounded text-rose-600 hover:bg-rose-50 cursor-pointer transition-colors font-medium"
          >
            <span class="text-sm">🗑️</span>
            <span>移入回收站（从题库下架）</span>
          </div>
        </div>
      `;

      menuEl.innerHTML = menuHtml;
      if (typeof triggerKaTeX === 'function') triggerKaTeX(menuEl);
      positionEagleContextMenu(menuEl, e, 270, 360);
    }

    // ---- 左栏文件夹树右键菜单 ----
    // B3 把左栏重写成统一文件夹树时，renderFolderTreeNode() 忘了挂 oncontextmenu，
    // 结果树上任何节点右键都弹浏览器自己的默认菜单。这轮补回来。
    function treeTagToFilter(nodeId, mode) {
      const node = folderNodeRegistry.get(nodeId);
      if (!node) return;
      hideEagleContextMenu();

      // select 只选它自己（标签筛选是 AND 语义，整棵子树一起选必然空集）
      // exclude 是「命中任一即排除」，所以带整棵子树是对的
      const ids = mode === 'exclude' ? treeNodeSubtreeTagIds(node) : (node.tagId ? [node.tagId] : []);
      if (!ids.length) {
        showToast('该文件夹下没有可用的标签', 'error');
        return;
      }

      if (mode === 'exclude') {
        filterState.excludedTagIds = filterState.excludedTagIds.filter(id => !ids.includes(id));
        ids.forEach(id => filterState.excludedTagIds.push(id));
        filterState.selectedTagIds = filterState.selectedTagIds.filter(id => !ids.includes(id));
      } else {
        filterState.selectedTagIds = filterState.selectedTagIds.filter(id => !ids.includes(id));
        ids.forEach(id => filterState.selectedTagIds.push(id));
        filterState.excludedTagIds = filterState.excludedTagIds.filter(id => !ids.includes(id));
      }
      renderTagFilterDropdownList();
      updateFilterPillBadges();
      applyFilters();
      showToast(mode === 'exclude'
        ? '已排除 ' + ids.length + ' 个标签（含子标签）'
        : '已在标签筛选中选中「' + node.label + '」', 'success');
    }

    // 这个标签自身是否真的挂着题。父标签 direct_count = 0，
    // 给它「在标签筛选中选中它」会让用户看到 0 结果，所以只在有题时才给这个菜单项。
    function treeTagHasOwnQuestions(node) {
      if (!node || node.type !== 'tag' || !node.tagId) return false;
      const t = tagCatalogue.find(x => x.id === node.tagId);
      return !!(t && (t.direct_count || 0) > 0);
    }

    function copyTreeNodeLabel(nodeId) {
      const node = folderNodeRegistry.get(nodeId);
      if (!node) return;
      const text = String(node.label || '');
      hideEagleContextMenu();
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(() => showToast('已复制: ' + text, 'success'));
      } else {
        showToast(text, 'info');
      }
    }

    function expandAllFolderNodes() {
      folderNodeRegistry.forEach(node => {
        if (node.children && node.children.length) folderTreeState.expanded.add(node.id);
      });
      writeExpandedFolderNodes();
      renderFolderTree();
      hideEagleContextMenu();
      showToast('已全部展开', 'success');
    }

    function collapseAllFolderNodes() {
      folderTreeState.expanded.clear();
      writeExpandedFolderNodes();
      renderFolderTree();
      hideEagleContextMenu();
      showToast('已全部收起', 'success');
    }

    function setFolderDescendantsExpanded(nodeId, expand) {
      const root = folderNodeRegistry.get(nodeId);
      if (!root || !(root.children || []).length) return;
      const seen = new Set([nodeId]);
      const stack = [...root.children];
      while (stack.length) {
        const node = stack.pop();
        if (!node || seen.has(node.id)) continue;
        seen.add(node.id);
        if (expand && (node.children || []).length) folderTreeState.expanded.add(node.id);
        else if (!expand) folderTreeState.expanded.delete(node.id);
        stack.push(...(node.children || []));
      }
      // 保留被右键的文件夹打开，只操作它下面的各级目录。
      folderTreeState.expanded.add(root.id);
      writeExpandedFolderNodes();
      renderFolderTree();
      hideEagleContextMenu();
      showToast(expand ? '已展开全部子项' : '已收起全部子项', 'success');
    }

    function folderDescendantMenu(nodeId) {
      const node = folderNodeRegistry.get(nodeId);
      if (!node || !(node.children || []).length) return '';
      const kind = node.type === 'tag' || node.sectionKind === 'tags' || node.id === 'group:knowledge' || node.id === 'group:method' || node.id === 'group:custom' ? 'tags'
        : node.type === 'custom' || node.sectionKind === 'custom' ? 'custom' : 'folders';
      const labels = treeExpandCollapseLabels(kind);
      const safeId = escapeInlineJsArg(nodeId);
      return treeMenuItem('expand', labels.expand, "setFolderDescendantsExpanded('" + safeId + "', true)")
        + treeMenuItem('collapse', labels.collapse, "setFolderDescendantsExpanded('" + safeId + "', false)");
    }

    function toggleExpandCollapseAllFolders() {
      const expandable = [];
      folderNodeRegistry.forEach(node => {
        if (node.children && node.children.length && node.type !== 'section') expandable.push(node.id);
      });
      const anyCollapsed = expandable.some(id => !folderTreeState.expanded.has(id));
      if (anyCollapsed) {
        folderNodeRegistry.forEach(node => {
          if (node.children && node.children.length) folderTreeState.expanded.add(node.id);
        });
        showToast('已全部展开', 'info');
      } else {
        folderTreeState.expanded.clear();
        folderTreeState.expanded.add('section:folders');
        folderTreeState.expanded.add('section:custom');
        folderTreeState.expanded.add('section:tags');
        showToast('已全部收起', 'info');
      }
      writeExpandedFolderNodes();
      renderFolderTree();
    }

    function syncSidebarsCollapsed(collapsed) {
      const pane = document.getElementById('rightInspectorPane');
      if (!pane) return;
      if (window.innerWidth < INSPECTOR_COLLAPSE_BREAKPOINT) {
        if (collapsed) {
          pane.classList.remove('force-open');
          pane.classList.add('collapsed');
        }
        return;
      }
      pane.classList.remove('force-open');
      pane.classList.toggle('collapsed', !!collapsed);
    }

    /**
     * 左上角那个「两侧栏」按钮：一次开合左右两侧栏。
     * 两边都开着时点一下 = 两边一起收；收起后再点（位置上是同一个图标） = 两边一起回来。
     * 宽屏右栏直接取消 collapsed；768–1100 这一档右栏没有占位宽度，要用浮层展开
     * （非浮层只剩 0 宽，展开也看不见）；<768 两个都是抽屉，只恢复左栏，
     * 右栏留给它自己的入口，否则两个抽屉互相盖住。
     */
    function toggleBothSidebars() {
      const side = document.getElementById('leftFolderSidebar');
      const pane = document.getElementById('rightInspectorPane');
      if (!side) return;
      const rightCollapsed = !pane
        || (!pane.classList.contains('force-open') && pane.classList.contains('collapsed'));
      const collapse = !(side.classList.contains('collapsed') && rightCollapsed);
      applyLeftSidebarCollapsed(collapse);
      if (pane) {
        if (collapse) {
          pane.classList.remove('force-open');
          pane.classList.add('collapsed');
        } else if (window.innerWidth >= INSPECTOR_COLLAPSE_BREAKPOINT) {
          pane.classList.remove('force-open', 'collapsed');
        } else if (window.innerWidth >= LEFT_SIDEBAR_NARROW_BREAKPOINT) {
          pane.classList.remove('collapsed');
          pane.classList.add('force-open');
        }
        syncInspectorToggleButton();
      }
      leftSidebarUserPref = collapse;
      leftSidebarNarrowAuto = false;
      const rightBack = !pane || window.innerWidth >= LEFT_SIDEBAR_NARROW_BREAKPOINT;
      if (!collapse && !rightBack) {
        showToast('左栏已展开（右栏用 ◨ 或 ] 单独打开）', 'info');
      } else {
        showToast(collapse ? '两侧栏已收起' : '两侧栏已展开', 'info');
      }
    }

    function toggleLeftSidebar() {
      const side = document.getElementById('leftFolderSidebar');
      const reopenBtn = document.getElementById('btnReopenLeftSidebar');
      const collapsedMenuBtn = document.getElementById('btnCollapsedAppMenu');
      if (!side) return;
      side.classList.toggle('collapsed');
      const collapsed = side.classList.contains('collapsed');
      syncSidebarsCollapsed(collapsed);
      // 窄屏下开抽屉前先关掉右栏属性浮层：两个浮层一起开会把彼此的出口盖住
      if (!collapsed && window.innerWidth < LEFT_SIDEBAR_NARROW_BREAKPOINT) {
        closeNarrowRightInspectorOverlay();
      }
      [reopenBtn, collapsedMenuBtn].forEach(btn => {
        if (!btn) return;
        if (collapsed) {
          btn.classList.remove('hidden');
          btn.classList.add('inline-flex');
        } else {
          btn.classList.add('hidden');
          btn.classList.remove('inline-flex');
        }
      });
      // 用户手动开合：记住他的选择，窄屏自动收起别再跟他打架
      leftSidebarUserPref = collapsed;
      leftSidebarNarrowAuto = false;
    }

    /**
     * 同步更新左上角 ≡ 主菜单中收纳的专项视图与管理工具计数徽标（单遍扫描，O(N)）
     */
    function updateEagleAppMainMenuCounts() {
      const setTxt = (id, val) => {
        const el = document.getElementById(id);
        if (el) el.innerText = String(val);
      };
      setTxt('menuBadgeTagCount', Array.isArray(tagCatalogue) ? tagCatalogue.length : 0);
      const catSet = typeof buildCategorizedQuestionIdSet === 'function' ? buildCategorizedQuestionIdSet() : null;
      let oneNoteCount = 0;
      let uncategorizedCount = 0;
      let needTagsCount = 0;
      let aiUnverifiedCount = 0;
      for (const q of questionsData) {
        if (!q) continue;
        if (hasQuestionOneNote(q)) oneNoteCount += 1;
        if (catSet) {
          if (!catSet.has(String(q.id))) uncategorizedCount += 1;
        } else if (typeof isQuestionUncategorized === 'function' && isQuestionUncategorized(q.id)) {
          uncategorizedCount += 1;
        }
        if (!q.tags || q.tags.length <= 1 || q.tags.every(t => t.color === 'slate')) needTagsCount += 1;
        if (q.aiAnswer && !q.rawAnalysis) aiUnverifiedCount += 1;
      }
      setTxt('menuBadgeOneNote', oneNoteCount);
      setTxt('menuBadgeUncategorized', uncategorizedCount);
      setTxt('menuBadgeNeedTags', needTagsCount);
      const activeRecentWin = (filterState && filterState.smartFilter === 'recent')
        ? resolveRecentWindowKey(filterState.recentWindow)
        : readPreferredRecentWindow();
      setTxt('menuBadgeRecent', countRecentViewedQuestions(activeRecentWin));
      setTxt('menuBadgeAiUnverified', aiUnverifiedCount);
      const aiBtn = document.getElementById('menuBtnAiUnverified');
      if (aiBtn) {
        if (aiUnverifiedCount > 0) aiBtn.classList.remove('hidden');
        else aiBtn.classList.add('hidden');
      }
      setTxt('menuBadgeTrash', typeof trashTotalCount === 'function' ? trashTotalCount() : 0);

      const menu = document.getElementById('eagleAppMainMenu');
      if (menu && typeof menu.querySelectorAll === 'function') {
        menu.querySelectorAll('[data-menu-node]').forEach(btn => {
          const targetId = btn.getAttribute('data-menu-node');
          const active = folderTreeState && folderTreeState.activeId === targetId;
          btn.classList.toggle('bg-emerald-50', active);
          btn.classList.toggle('text-emerald-800', active);
          btn.classList.toggle('font-semibold', active);
        });
      }
    }

    let _lastEagleMenuAnchorId = '';

    function positionEagleAppMainMenu(anchorEl) {
      const menu = document.getElementById('eagleAppMainMenu');
      if (!menu || !menu.style) return;
      const vpW = window.innerWidth || (document.documentElement && document.documentElement.clientWidth) || 1280;
      const vpH = window.innerHeight || (document.documentElement && document.documentElement.clientHeight) || 720;
      const safeVpH = getVisibleViewportHeight(vpH);

      let anchor = anchorEl;
      if (!anchor || (typeof anchor.getBoundingClientRect === 'function' && anchor.getBoundingClientRect().width === 0)) {
        const preferredId = _lastEagleMenuAnchorId;
        const c1 = preferredId ? document.getElementById(preferredId) : null;
        const c2 = document.getElementById('btnCollapsedAppMenu');
        const c3 = document.getElementById('btnEagleAppMenu');
        anchor = [c1, c2, c3].find(el => el && el.getBoundingClientRect && el.getBoundingClientRect().width > 0) || c3 || c2;
      }

      const rawZoom = Number((typeof readEagleUiScale === 'function' ? readEagleUiScale() : 1) || 1);
      const scaleGuess = (Number.isFinite(rawZoom) && rawZoom > 0) ? rawZoom : 1;
      const rect = (anchor && typeof anchor.getBoundingClientRect === 'function') ? anchor.getBoundingClientRect() : null;
      if (anchor && anchor.id) _lastEagleMenuAnchorId = anchor.id;

      menu.style.maxHeight = `${Math.max(160, Math.floor(safeVpH / scaleGuess - 24))}px`;
      const measuredScale = (menu.offsetWidth > 0 && typeof menu.getBoundingClientRect === 'function')
        ? (menu.getBoundingClientRect().width / menu.offsetWidth || scaleGuess)
        : scaleGuess;
      const scale = (Number.isFinite(measuredScale) && measuredScale > 0.2) ? measuredScale : scaleGuess;

      let topVisual = 56 * scale;
      let leftVisual = 8;
      if (rect && (rect.width > 0 || rect.height > 0)) {
        topVisual = rect.bottom + 6;
        leftVisual = rect.left;
      }
      const maxLeftCss = Math.max(8, Math.floor((vpW / scale) - (menu.offsetWidth || 272) - 8));
      const leftCss = Math.max(8, Math.min(Math.round(leftVisual / scale), maxLeftCss));
      const maxTopCss = Math.max(8, Math.floor((safeVpH / scale) - 160));
      const topCss = Math.max(8, Math.min(Math.round(topVisual / scale), maxTopCss));
      menu.style.left = `${leftCss}px`;
      menu.style.top = `${topCss}px`;

      const actualTop = typeof menu.getBoundingClientRect === 'function' ? menu.getBoundingClientRect().top : (topCss * scale);
      const availVisual = Math.max(120, safeVpH - actualTop - 16);
      menu.style.maxHeight = `${Math.max(120, Math.floor(availVisual / scale))}px`;
    }

    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      const _repositionMenuIfOpen = () => {
        const menu = document.getElementById('eagleAppMainMenu');
        if (menu && !menu.classList.contains('hidden')) {
          positionEagleAppMainMenu();
        }
      };
      window.addEventListener('resize', _repositionMenuIfOpen);
      window.addEventListener('focus', _repositionMenuIfOpen);
      document.addEventListener('fullscreenchange', () => {
        void syncEagleFullscreenLabel();
        _repositionMenuIfOpen();
      });
    }

