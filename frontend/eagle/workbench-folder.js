    // workbench-folder.js —— 从 eagle/workbench.js 拆出来的纯函数。
    // 只依赖别的函数与浏览器内置对象，不碰脚本顶层的 const/let
    // （classic script 之间那些看不见）。它们仍然是全局函数声明，
    // 页面里的调用点一个字都不用改。

    function collectUserFolderPublicationIds(folderId) {
      const folders = typeof readUserFolders === 'function' ? readUserFolders() : [];
      const ids = [];
      const seenQ = new Set();
      const seenFolder = new Set();
      const queue = [String(folderId || '')];
      while (queue.length) {
        const curId = queue.shift();
        if (!curId || seenFolder.has(curId)) continue;
        seenFolder.add(curId);
        const cur = folders.find(f => String(f.id) === curId);
        if (!cur) continue;
        if (Array.isArray(cur.questionIds)) {
          for (const qid of cur.questionIds) {
            const s = String(qid || '').trim();
            if (s && !seenQ.has(s)) {
              seenQ.add(s);
              ids.push(s);
            }
          }
        }
        for (const child of folders) {
          if (String(child.parentId || '') === curId) queue.push(String(child.id));
        }
      }
      return ids;
    }

    function publishUserFolderToCommunity(folderId) {
      const folders = typeof readUserFolders === 'function' ? readUserFolders() : [];
      const folder = folders.find(f => String(f.id) === String(folderId));
      if (!folder) {
        showToast('未找到对应的自定义文件夹', 'error');
        return;
      }
      const pubIds = collectUserFolderPublicationIds(folderId);
      if (!pubIds.length) {
        showToast('这个文件夹里还没有题目，先放入题目再上传到社区', 'info');
        return;
      }
      openCommunityPublishModal({
        mode: 'folder',
        publicationIds: pubIds,
        defaultTitle: String(folder.name || '').trim(),
        sourceLabel: `文件夹：${folder.name || ''}（${pubIds.length} 题）`,
      });
    }

    function treeMenuHeader(text) {
      return '<div class="px-2.5 py-1 text-[10px] font-bold text-slate-400 uppercase tracking-wider truncate">' + text + '</div>';
    }

    function treeMenuItem(icon, label, onclick) {
      return '<div data-ctx-item="1" onclick="' + onclick + '" class="flex items-center gap-2 px-2.5 py-1.5 rounded text-slate-700 hover:bg-slate-100 cursor-pointer transition-colors">' +
        '<span class="shrink-0">' + icon + '</span><span class="truncate">' + label + '</span></div>';
    }

    function treeMenuDivider() {
      return '<div class="my-1.5 border-t border-slate-100"></div>';
    }

    function treeNodeSubtreeTagIds(node) {
      const ids = [];
      const walk = (n) => {
        if (n.type === 'tag' && n.tagId) ids.push(n.tagId);
        (n.children || []).forEach(walk);
      };
      walk(node);
      return ids;
    }

    function addQuestionsToLastUsedFolder(qids) {
      const targetIds = resolveTargetQuestionIds(qids);
      if (!targetIds.length) {
        showToast('请先选中或聚焦至少一道试题', 'info');
        return 0;
      }
      const lastFolder = getLastUsedUserFolder();
      if (!lastFolder) {
        openFolderPickerForQuestions(targetIds);
        return 0;
      }
      return addQuestionsToFolderTarget(targetIds, lastFolder.id);
    }

    function renameCustomSmartFolder(customId) {
      beginInlineTreeRename('custom:' + customId);
    }

    function deleteCustomSmartFolder(customId) {
      hideEagleContextMenu();
      confirmDeleteCustomSmartFolder(customId);
    }

    function treeExpandCollapseLabels(kind) {
      // 标签树说「子标签」；文件夹树才说「子文件夹」。别混用。
      if (kind === 'tags') {
        return { expand: '展开全部子标签', collapse: '收起全部子标签' };
      }
      if (kind === 'custom') {
        return { expand: '展开全部', collapse: '收起全部' };
      }
      return { expand: '展开全部子文件夹', collapse: '收起全部子文件夹' };
    }

    function treeSortModeOptions() {
      return [
        ['time_desc', '\u{1F552}', '按创建时间 (新\u2192旧)'],
        ['time_asc', '\u{1F4C5}', '按创建时间 (旧\u2192新)'],
        ['name', '\u{1F520}', '按名称升序 (A-Z)'],
        ['count_desc', '\u{1F4CA}', '按包含试题数 (多到少)'],
        ['manual', '\u{1F4CC}', '手动排序 (拖拽位置)']
      ];
    }

    function folderSectionMatchesForSpec(q, spec, membershipCache) {
      const list = (spec && (spec.folderSections || spec.sections)) || [];
      if (!list.length) return false;
      const sec = String(q.section || '').trim();
      const overrides = (membershipCache && membershipCache.overrides)
        || (typeof readDocFolderOverridesCached === 'function' ? readDocFolderOverridesCached() : (typeof readDocFolderOverrides === 'function' ? readDocFolderOverrides() : {}));
      for (const item of list) {
        if (item.paperId) {
          if (typeof isQuestionInDocFolder === 'function') {
            if (!isQuestionInDocFolder(q, item.paperId, overrides) && q.documentId) continue;
          } else if (q.documentId && item.paperId !== q.documentId) {
            continue;
          }
          const ov = overrides[String(item.paperId)];
          const secOv = (q && ov && ov.sections) ? ov.sections[String(q.id)] : null;
          if (secOv) {
            const ovCk = secOv.chapterKey !== undefined && secOv.chapterKey !== null ? String(secOv.chapterKey) : 'none';
            if (item.kind === 'chapter') {
              if (item.groupName) {
                if (secOv.chapterGroupName === item.groupName) return true;
                continue;
              }
              const wantCk = (item.value === null || item.value === undefined) ? 'none' : String(item.value);
              if (ovCk === wantCk) return true;
              continue;
            }
            if (item.matchMode === 'sub') {
              if (secOv.chapterGroupName === (item.groupName || '') && String(secOv.sectionName || '') === String(item.value || '')) return true;
              continue;
            }
            if (item.chapterNo !== null && item.chapterNo !== undefined && ovCk !== String(item.chapterNo)) continue;
            if (String(secOv.sectionName || '') === String(item.value || '')) return true;
            continue;
          }
        }
        if (item.kind === 'chapter') {
          if (item.groupName) {
            const parts = typeof parseBookSectionParts === 'function' ? parseBookSectionParts(sec) : { isCompound: false };
            if (parts.isCompound && parts.groupName === item.groupName) return true;
            continue;
          }
          if (chapterOfQuestion(q) === item.value) return true;
        } else {
          if (item.matchMode === 'toc_section') {
            if (item.chapterNo !== null && item.chapterNo !== undefined && chapterOfQuestion(q) !== item.chapterNo) continue;
            const tocSec = typeof sectionOfQuestion === 'function' ? sectionOfQuestion(q) : null;
            if (tocSec === item.value) return true;
            continue;
          }
          if (item.matchMode === 'sub') {
            const parts = typeof parseBookSectionParts === 'function' ? parseBookSectionParts(sec) : { isCompound: false };
            if (parts.isCompound && parts.groupName === (item.groupName || '') && parts.subName === item.value) return true;
            continue;
          }
          if (sec !== item.value) continue;
          // 同一个小节名可能跨章（「1. 选择题」第4章第5章都有），必须连章号一起比
          if (item.chapterNo !== null && item.chapterNo !== undefined) {
            if (chapterOfQuestion(q) !== item.chapterNo) continue;
          }
          return true;
        }
      }
      return false;
    }

    function folderMatchesQuestionForSpec(q, spec, membershipCache) {
      const fp = (spec && (spec.folderPaperIds || spec.paperIds)) || [];
      const ft = (spec && (spec.folderTagIds || spec.tagIds)) || [];
      const fs = (spec && (spec.folderSections || spec.sections)) || [];
      if (!fp.length && !ft.length && !fs.length) return true;
      if (fp.length) {
        const cache = membershipCache || null;
        const overrides = cache ? cache.overrides : (typeof readDocFolderOverrides === 'function' ? readDocFolderOverrides() : {});
        const foldersList = cache ? cache.folders : (typeof readUserFolders === 'function' ? readUserFolders() : []);
        for (const pid of fp) {
          const key = String(pid);
          if (cache && cache.docSets && cache.docSets.has(key)) {
            if (cache.docSets.get(key).has(String(q.id))) return true;
            continue;
          }
          if (typeof isQuestionInDocFolder === 'function') {
            if (isQuestionInDocFolder(q, pid, overrides)) return true;
          } else if (q.documentId && String(q.documentId) === key) {
            return true;
          }
          if (typeof collectMountedSubfolderQuestionIds === 'function') {
            if (collectMountedSubfolderQuestionIds('paper:' + pid, foldersList).has(String(q.id))) return true;
            if (collectMountedSubfolderQuestionIds('book:' + pid, foldersList).has(String(q.id))) return true;
          }
        }
      }
      if (ft.length) {
        // 与标签树角标一致：只认正式标签，不含 needsReview 候选
        const qIds = (q.tags || []).filter(t => t && !t.needsReview).map(t => String(t.id));
        if (ft.some(id => qIds.includes(String(id)))) return true;
      }
      if (fs.length && folderSectionMatchesForSpec(q, spec, membershipCache)) return true;
      return false;
    }

    function readExpandedFolderNodes() {
      let set = null;
      try {
        const raw = localStorage.getItem('eagle_folder_tree_expanded');
        if (raw) {
          const arr = JSON.parse(raw);
          if (Array.isArray(arr)) set = new Set(arr);
        }
      } catch (e) {}
      if (!set) {
        set = new Set(['all', 'section:folders', 'group:papers', 'group:books', 'section:custom', 'section:tags']);
      }
      // 迁移旧版默认收起缓存（含 section:userfolders / section:library 或缺少迁移标记时自动展开关键文件夹分组）
      let migratedFlag = '';
      try { migratedFlag = localStorage.getItem('eagle_folder_tree_migrated_v2') || ''; } catch (e) {}
      if (set.has('section:userfolders') || set.has('section:library') || migratedFlag !== '1') {
        ['section:folders', 'group:papers', 'group:books', 'section:custom', 'section:tags'].forEach(k => set.add(k));
        try {
          localStorage.setItem('eagle_folder_tree_migrated_v2', '1');
          localStorage.setItem('eagle_folder_tree_expanded', JSON.stringify(Array.from(set)));
        } catch (e) {}
      }
      return set;
    }

    function isSystemFolderParentId(parentId) {
      const pid = String(parentId || '');
      return pid === 'group:papers' || pid === 'group:books' || pid.startsWith('paper:') || pid.startsWith('book:');
    }

    function openTagMapFromTree(tagId) {
      hideEagleContextMenu();
      openTagManagerModal();
      void tagId;
    }

    function folderCreatedAtMs(item) {
      if (!item) return 0;
      if (item.createdAt instanceof Date) {
        const t = item.createdAt.getTime();
        return Number.isFinite(t) ? t : 0;
      }
      const raw = item.createdAt ?? item.created_at ?? item.createdAtMs;
      if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) return raw;
      if (typeof raw === 'string' && raw.trim()) {
        const parsed = Date.parse(raw);
        if (Number.isFinite(parsed)) return parsed;
      }
      const id = String(item.id || item.folderId || '');
      const uf = id.match(/^uf_(\d+)/);
      if (uf) return Number(uf[1]) || 0;
      return 0;
    }

    function isCustomTreeDoc(docId, preloadedSet) {
      if (!docId) return false;
      const idStr = String(docId);
      if (preloadedSet instanceof Set) return preloadedSet.has(idStr);
      if (Array.isArray(preloadedSet)) return preloadedSet.includes(idStr);
      if (typeof readCustomTreeDocs === 'function') {
        const cachedSet = readCustomTreeDocs({ _asSet: true });
        if (cachedSet && typeof cachedSet.has === 'function') return cachedSet.has(idStr);
        const list = readCustomTreeDocs();
        return Array.isArray(list) ? list.includes(idStr) : false;
      }
      return false;
    }

    function getUserFolderRootSystemId(folderId, preloadedList) {
      const list = preloadedList || readUserFolders();
      const byId = new Map(list.map(x => [x.id, x]));
      let curId = folderId;
      const visited = new Set();
      while (curId && !visited.has(curId)) {
        visited.add(curId);
        if (isSystemFolderParentId(curId)) return curId;
        const item = byId.get(curId);
        if (!item) return null;
        curId = item.parentId || null;
      }
      return null;
    }

    function collectFolderSubtreeIds(list, rootId) {
      const result = new Set();
      if (!rootId) return result;
      const childrenByParent = new Map();
      (list || []).forEach(item => {
        const pid = item.parentId || null;
        if (!childrenByParent.has(pid)) childrenByParent.set(pid, []);
        childrenByParent.get(pid).push(item.id);
      });
      const stack = [rootId];
      while (stack.length) {
        const cur = stack.pop();
        if (result.has(cur)) continue;
        result.add(cur);
        const kids = childrenByParent.get(cur) || [];
        kids.forEach(k => stack.push(k));
      }
      return result;
    }

    function readDocFolderOverridesCached() {
      return typeof readDocFolderOverrides === 'function' ? readDocFolderOverrides({ _cached: true }) : {};
    }

    function cloneFolderJson(value) {
      try { return JSON.parse(JSON.stringify(value)); } catch (e) { return value; }
    }

    function isQuestionInDocFolder(q, docId, preloadedOverrides) {
      if (!q || !docId) return false;
      const overrides = preloadedOverrides
        || (typeof readDocFolderOverridesCached === 'function' ? readDocFolderOverridesCached() : readDocFolderOverrides());
      const ov = overrides[String(docId)];
      const qidStr = String(q.id);
      if (ov) {
        if (ov._addedSet ? ov._addedSet.has(qidStr) : (Array.isArray(ov.added) && ov.added.includes(qidStr))) return true;
        if (ov._removedSet ? ov._removedSet.has(qidStr) : (Array.isArray(ov.removed) && ov.removed.includes(qidStr))) return false;
      }
      return String(q.documentId || '') === String(docId);
    }

    function collectMountedSubfolderQuestionIds(parentKey, preloadedFolders, _visited, preloadedContext) {
      const list = (preloadedContext && preloadedContext.foldersList)
        || preloadedFolders
        || (typeof readUserFoldersCached === 'function' ? readUserFoldersCached() : readUserFolders());
      const qset = new Set();
      if (!parentKey || !list.length) return qset;
      const directKids = (preloadedContext && preloadedContext.userChildMap && preloadedContext.userChildMap.childMap)
        ? (preloadedContext.userChildMap.childMap.get(parentKey) || [])
        : list.filter(item => item.parentId === parentKey);
      directKids.forEach(item => {
        const subSet = collectUserFolderQuestionIds(item.id, list, _visited, preloadedContext);
        subSet.forEach(qid => qset.add(String(qid)));
      });
      return qset;
    }

    function readUserFoldersCached() {
      return typeof readUserFolders === 'function' ? readUserFolders({ _cached: true }) : [];
    }

    function updateFolderSortOrdersMirrorFromList(list, kind) {
      const key = kind === 'smart' ? 'smart' : 'user';
      const mirror = readFolderSortOrdersMirror();
      const prev = mirror[key] || {};
      const bucket = {};
      (list || []).forEach(f => {
        if (!f || !f.id) return;
        const id = String(f.id);
        const n = Number(f.sortOrder);
        if (Number.isFinite(n)) bucket[id] = n;
        else if (Number.isFinite(Number(prev[id]))) bucket[id] = Number(prev[id]);
      });
      mirror[key] = bucket;
      writeFolderSortOrdersMirror(mirror);
    }

    function applyFolderSortOrdersMirror(list, kind) {
      const key = kind === 'smart' ? 'smart' : 'user';
      const bucket = (readFolderSortOrdersMirror()[key]) || {};
      return (list || []).map(f => {
        if (!f || !f.id) return f;
        const n = Number(f.sortOrder);
        if (Number.isFinite(n)) return f;
        const mirrored = Number(bucket[String(f.id)]);
        if (!Number.isFinite(mirrored)) return f;
        return { ...f, sortOrder: mirrored };
      });
    }

    function folderSortParentKeyFromParentId(parentId, kind) {
      if (!parentId) return kind === 'custom' ? 'section:custom' : 'section:folders';
      if (kind === 'custom') return 'custom:' + parentId;
      if (typeof isSystemFolderParentId === 'function' && isSystemFolderParentId(parentId)) return parentId;
      return 'userfolder:' + parentId;
    }

    function reorderFolderListByAnchor(list, movedId, anchorId, position, opts) {
      const isCustom = !!(opts && opts.isCustom);
      const item = (list || []).find(x => x.id === movedId);
      const anchor = (list || []).find(x => x.id === anchorId);
      if (!item || !anchor || item.id === anchor.id) return false;
      if (position !== 'before' && position !== 'after') return false;
      const newParentId = anchor.parentId || null;
      if (newParentId) {
        if (isCustom) {
          if (!(list || []).some(x => x.id === newParentId)) return false;
          if (isFolderDescendantOrSelf(list, movedId, newParentId)) return false;
        } else {
          if (!isValidUserFolderParent(list, newParentId)) return false;
          if (!isSystemFolderParentId(newParentId) && isFolderDescendantOrSelf(list, movedId, newParentId)) {
            return false;
          }
        }
      }
      if (!canPlaceFolderUnderParent(list, movedId, newParentId, isCustom)) return false;
      item.parentId = newParentId;
      const siblings = (list || []).filter(f => (f.parentId || null) === (newParentId || null));
      siblings.sort((a, b) => {
        const ao = Number(a.sortOrder);
        const bo = Number(b.sortOrder);
        const aHas = Number.isFinite(ao);
        const bHas = Number.isFinite(bo);
        if (aHas && bHas && ao !== bo) return ao - bo;
        if (aHas !== bHas) return aHas ? -1 : 1;
        return (folderCreatedAtMs(a) || 0) - (folderCreatedAtMs(b) || 0)
          || compareNaturalZhLabels(a.name || '', b.name || '');
      });
      const without = siblings.filter(f => f.id !== item.id);
      const idx = without.findIndex(f => f.id === anchor.id);
      if (idx < 0) return false;
      without.splice(position === 'before' ? idx : idx + 1, 0, item);
      renumberSiblingSortOrders(without);
      return true;
    }

    function isValidUserFolderParent(list, parentId) {
      if (!parentId) return false;
      return isSystemFolderParentId(parentId) || (list || []).some(x => x.id === parentId);
    }

    function renameUserFolder(folderId) {
      beginInlineTreeRename('userfolder:' + folderId);
    }

    function deleteUserFolder(folderId) {
      hideEagleContextMenu();
      confirmDeleteUserFolder(folderId);
    }

    function overwriteCustomSmartFolder(customId) {
      hideEagleContextMenu();
      const list = readCustomSmartFolders();
      const item = list.find(x => x.id === customId);
      if (!item) return;
      item.filter = snapshotCurrentFilter();
      writeCustomSmartFolders(list);
      renderFolderTree();
      showToast('已用当前筛选条件更新「' + item.name + '」', 'success');
    }

    function ensureExpandedFolderInView(nodeId) {
      const container = document.getElementById('folderTreeContainer');
      if (!container || !nodeId) return false;
      const header = document.getElementById('ftree-' + nodeId);
      if (!header) return false;
      let kids = null;
      try {
        const safe = (window.CSS && typeof CSS.escape === 'function')
          ? CSS.escape(nodeId)
          : String(nodeId).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
        kids = container.querySelector('[data-ftree-kids="' + safe + '"]');
      } catch (_) {
        kids = null;
      }
      const endEl = kids || header;
      const cRect = container.getBoundingClientRect();
      const hRect = header.getBoundingClientRect();
      const eRect = endEl.getBoundingClientRect();
      if (!cRect.height) return false;

      const pad = 6;
      let delta = 0;
      const blockHeight = eRect.bottom - hRect.top;
      if (blockHeight > cRect.height - pad * 2) {
        // 子项比视口还高：把标题钉在顶部，先露出展开内容的开头。
        delta = hRect.top - cRect.top - pad;
      } else if (eRect.bottom > cRect.bottom - pad) {
        // 只滚到刚好把整块展开内容收入视口，尽量少动。
        delta = eRect.bottom - (cRect.bottom - pad);
        if (hRect.top - delta < cRect.top + pad) {
          delta = hRect.top - cRect.top - pad;
        }
      } else if (hRect.top < cRect.top + pad) {
        delta = hRect.top - cRect.top - pad;
      }
      if (Math.abs(delta) < 1) return false;
      if (typeof container.scrollBy === 'function') {
        container.scrollBy({ top: delta, behavior: 'smooth' });
      } else {
        container.scrollTop = (container.scrollTop || 0) + delta;
      }
      return true;
    }

    function pulseFolderDropReceive(el) {
      if (!el) return;
      el.classList.remove('ftree-drop-receive-pulse');
      // 强制重启动画
      void el.offsetWidth;
      el.classList.add('ftree-drop-receive-pulse');
      window.setTimeout(() => {
        try { el.classList.remove('ftree-drop-receive-pulse'); } catch (err) {}
      }, 450);
    }

    function clearFolderDropVisual(el) {
      if (!el) return;
      el.classList.remove(
        'ring-2', 'ring-emerald-400', 'ring-violet-400', 'bg-emerald-50/80',
        'ftree-drop-before', 'ftree-drop-after', 'ftree-drop-into', 'ftree-drop-tag-alt',
        'ftree-drop-receive'
      );
    }

    function clearAllFolderDropVisuals() {
      try {
        document.querySelectorAll(
          '#folderTreeContainer .ftree-drop-before, #folderTreeContainer .ftree-drop-after, #folderTreeContainer .ftree-drop-into, #folderTreeContainer .ftree-drop-receive, #folderTreeContainer .ring-2'
        ).forEach(clearFolderDropVisual);
      } catch (err) {}
    }

    function getFolderDropZoneFromEvent(e, el) {
      if (!e || !el || typeof el.getBoundingClientRect !== 'function') return 'into';
      const rect = el.getBoundingClientRect();
      const h = Math.max(rect.height, 1);
      const ratio = (e.clientY - rect.top) / h;
      if (ratio < 0.3) return 'before';
      if (ratio > 0.7) return 'after';
      return 'into';
    }

    function resolveFolderDropZone(e, el, payload, targetNode) {
      if (!payload || payload.kind !== 'folder') return 'into';
      if (payload.folderType === 'tag') return 'into';
      if (!targetNode) return 'into';
      if (targetNode.type === 'section' || targetNode.type === 'group') {
        return 'into';
      }
      const isUnifiedSource = (payload.folderType === 'userfolder' || payload.folderType === 'paper' || payload.folderType === 'book');
      const isUnifiedTarget = (targetNode.type === 'userfolder' || targetNode.type === 'paper' || targetNode.type === 'book');
      if (isUnifiedSource) {
        if (!isUnifiedTarget) return 'into';
        return getFolderDropZoneFromEvent(e, el);
      }
      if (payload.folderType === 'custom' && targetNode.type !== 'custom') return 'into';
      return getFolderDropZoneFromEvent(e, el);
    }

    function applyFolderDropVisual(el, zone, payload, e) {
      clearFolderDropVisual(el);
      if (!el) return;
      if (payload && payload.kind === 'questions') {
        el.classList.add('ftree-drop-receive');
        return;
      }
      if (payload && payload.kind === 'folder' && payload.folderType === 'tag' && e && e.altKey) {
        el.classList.add('ftree-drop-into', 'ftree-drop-tag-alt');
        return;
      }
      if (zone === 'before') el.classList.add('ftree-drop-before');
      else if (zone === 'after') el.classList.add('ftree-drop-after');
      else el.classList.add('ftree-drop-into');
    }

    function handleFolderDragEnd() {
      if (window.__eagleFolderDragEl) {
        try { window.__eagleFolderDragEl.classList.remove('ftree-dragging'); } catch (err) {}
      }
      window.__eagleFolderDragEl = null;
      window.__eagleDragPayload = null;
      clearAllFolderDropVisuals();
    }

    function handleFolderDragLeave(e, el) {
      if (e && el && e.relatedTarget && typeof el.contains === 'function' && el.contains(e.relatedTarget)) return;
      clearFolderDropVisual(el);
    }

    function confirmDeleteUserFolder(folderId) {
      const list = readUserFolders();
      const item = list.find(x => x.id === folderId);
      if (!item) return;
      const subtree = collectFolderSubtreeIds(list, folderId);
      const qCount = collectUserFolderQuestionIds(folderId, list).size;
      openDeleteConfirmModal({
        tone: 'warning',
        title: '确认删除文件夹并移入回收站',
        summary: `确定要将文件夹「${item.name}」移入回收站吗？后续可随时从回收站一键恢复。`,
        impacts: [
          subtree.size > 1
            ? `包含本文件夹及 ${subtree.size - 1} 个子文件夹（共 ${subtree.size} 个）`
            : '仅删除该文件夹分类本身',
          qCount > 0
            ? `关联的 ${qCount} 道试题引用将随文件夹保留，不会删除正式题库中的原始试题`
            : '该文件夹当前暂无关联试题'
        ],
        confirmLabel: '移入回收站',
        onConfirm: async () => moveUserFolderToTrash(folderId)
      });
    }

    function confirmDeleteDetachedFolders() {
      const list = readUserFolders();
      if (!list.length || typeof buildUserFolderChildMap !== 'function') return;
      const { childMap } = buildUserFolderChildMap(list);
      const roots = childMap.get('__detached__') || [];
      if (!roots.length) return;
      let totalNodes = 0;
      roots.forEach(r => {
        totalNodes += collectFolderSubtreeIds(list, r.id).size;
      });
      openDeleteConfirmModal({
        tone: 'warning',
        title: '确认删除「原资料已归档」下的全部文件夹',
        summary: `原资料已归档或已删除，确定要将其下的 ${roots.length} 组文件夹（共 ${totalNodes} 个节点）移入回收站吗？清空后该分组会自动消失。`,
        impacts: [
          '仅移走失去原资料归属的自建文件夹，不会删除正式题库中的原始试题',
          '移入回收站后仍可按 Ctrl+Z 撤销，或在左下角「🗑️ 回收站」恢复或彻底清除'
        ],
        confirmLabel: '全部移入回收站',
        onConfirm: async () => moveDetachedFoldersToTrash()
      });
    }

    function confirmDeleteCustomSmartFolder(customId) {
      const list = readCustomSmartFolders();
      const item = list.find(x => x.id === customId);
      if (!item) return;
      const subtree = collectFolderSubtreeIds(list, customId);
      openDeleteConfirmModal({
        tone: 'warning',
        title: '确认删除智能文件夹并移入回收站',
        summary: `确定要将智能文件夹「${item.name}」移入回收站吗？`,
        impacts: [
          subtree.size > 1
            ? `包含该智能视图及其 ${subtree.size - 1} 个子智能文件夹`
            : '仅删除筛选视图规则本身，不影响题库试题',
          '删除后可在左下角「🗑️ 回收站」恢复筛选配置'
        ],
        confirmLabel: '移入回收站',
        onConfirm: async () => moveCustomSmartFolderToTrash(customId)
      });
    }

    function getFolderNodeFullPath(nodeId) {
      return getFolderNodeFullPathParts(nodeId).join(' / ');
    }
