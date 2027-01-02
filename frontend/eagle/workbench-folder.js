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

    function treeMenuItem(icon, label, onclick, opts = null) {
      // 图标映射内联在函数内，确保只摘取单函数的测试沙箱可直接运行。
      const svgBase = '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">';
      const svgMap = {
        basket: svgBase + '<path d="M2.5 6.5h11l-1 6.5h-9l-1-6.5zM5.5 6.5L7 3M10.5 6.5L9 3"/></svg>',
        whiteboard: svgBase + '<rect x="2" y="2.5" width="12" height="9" rx="1.4"/><path d="M5 13.5h6M8 11.5v2M5.2 8.2c1.2-2.2 2.4-2.2 3.3 0s1.7 1.4 2.5-1.5"/></svg>',
        onenote: svgBase + '<path d="M3.5 2.5h9a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1h-9v-11zM6 5.5v5l4-5v5M2 5.5h1.5M2 8h1.5M2 10.5h1.5"/></svg>',
        rename: svgBase + '<path d="M11.5 2.5l2 2L5 13H3v-2l8.5-8.5zM9.5 4.5l2 2"/></svg>',
        eye: svgBase + '<path d="M1.5 8s2.5-4 6.5-4 6.5 4 6.5 4-2.5 4-6.5 4-6.5-4-6.5-4z"/><circle cx="8" cy="8" r="1.8"/></svg>',
        edit: svgBase + '<path d="M9.5 3.5l3 3M3 13h3.5l7-7-3.5-3.5-7 7V13z"/></svg>',
        plus: svgBase + '<path d="M8 3v10M3 8h10"/></svg>',
        move: svgBase + '<path d="M2.5 4.5a1 1 0 0 1 1-1h3l1.5 1.5h4.5a1 1 0 0 1 1 1v5.5a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1v-7zM8 7v4M6.5 9.5L8 11l1.5-1.5"/></svg>',
        trash: svgBase + '<path d="M3 4.5h10M6 4.5V3h4v1.5M4.5 4.5l.7 8.5h5.6l.7-8.5M6.8 7v4M9.2 7v4"/></svg>',
        refresh: svgBase + '<path d="M13 7.5a5 5 0 1 0-1.4 3.6M13 3.5v4h-4"/></svg>',
        clean: svgBase + '<path d="M3 13l3-3M6.5 6.5l5-4 2 2-4 5M5.5 7.5l3 3M2.5 11.5c1.2-.8 2.5-.4 3.5.6"/></svg>',
        merge: svgBase + '<path d="M4 3v4a2 2 0 0 0 2 2h4a2 2 0 0 0 2-2V3M8 9v4M6 11l2 2 2-2"/></svg>',
        clear: svgBase + '<path d="M4 4l8 8M12 4l-8 8"/></svg>',
        cloud: svgBase + '<path d="M4.5 12h7.2a2.3 2.3 0 0 0 .3-4.57A3.5 3.5 0 0 0 5.3 6.2 2.8 2.8 0 0 0 4.5 12zM8 8.5V13M6.3 10.2L8 8.5l1.7 1.7"/></svg>',
        export: svgBase + '<path d="M8 10V3M5.5 5.5L8 3l2.5 2.5M3 10.5v2a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1v-2"/></svg>',
        copy: svgBase + '<path d="M5.5 5.5h7v8h-7z"/><path d="M3.5 10.5H3a1 1 0 0 1-1-1v-6a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v.5"/></svg>',
        convert: svgBase + '<path d="M3 5.5h10M10.5 3L13 5.5 10.5 8M13 10.5H3M5.5 8L3 10.5 5.5 13"/></svg>',
        tree: svgBase + '<path d="M3.5 3v10M3.5 6h4M3.5 10.5h4M7.5 4.5h5v3h-5zM7.5 9h5v3h-5z"/></svg>',
        expand: svgBase + '<path d="M3 6l5 5 5-5"/></svg>',
        collapse: svgBase + '<path d="M6 3l5 5-5 5"/></svg>',
        exclude: svgBase + '<circle cx="8" cy="8" r="5.5"/><path d="M4.2 4.2l7.6 7.6"/></svg>',
        link: svgBase + '<path d="M6.5 9.5l3-3M5 7.5L3.5 9a2.1 2.1 0 0 0 3 3L8 10.5M8 5.5L9.5 4a2.1 2.1 0 0 1 3 3L11 8.5"/></svg>',
        tag: svgBase + '<path d="M2.5 8V3.5a1 1 0 0 1 1-1H8l5.5 5.5-5 5L2.5 8z"/><circle cx="5.5" cy="5.5" r=".8"/></svg>',
        folder: svgBase + '<path d="M2.5 4.5a1 1 0 0 1 1-1h3l1.5 1.5h4.5a1 1 0 0 1 1 1v5.5a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1v-7z"/></svg>',
        filter: svgBase + '<path d="M2.5 3.5h11l-4 4.8v4.2l-3-1.5V8.3l-4-4.8z"/></svg>',
        search: svgBase + '<circle cx="7" cy="7" r="4.2"/><path d="M10.2 10.2L13.5 13.5"/></svg>',
        paper: svgBase + '<path d="M4 2.5h5.5l3 3v8h-8.5zM9.5 2.5v3h3"/></svg>',
        check: svgBase + '<path d="M3.5 8.5l3 3 6-6.5"/></svg>'
      };
      svgMap['📓'] = svgMap.onenote;
      svgMap['➕'] = svgMap.plus;
      svgMap['✏️'] = svgMap.rename;
      svgMap['🗑️'] = svgMap.trash;
      svgMap['📂'] = svgMap.folder;
      svgMap['📁'] = svgMap.folder;
      svgMap['🔄'] = svgMap.refresh;
      svgMap['🔍'] = svgMap.search;
      svgMap['📦'] = svgMap.move;
      svgMap['☁️'] = svgMap.cloud;
      svgMap['🌐'] = svgMap.export;
      svgMap['📋'] = svgMap.copy;
      svgMap['🔖'] = svgMap.rename;
      svgMap['🏷️'] = svgMap.tag;
      svgMap['🚫'] = svgMap.exclude;
      svgMap['🌲'] = svgMap.tree;
      svgMap['📄'] = svgMap.paper;
      svgMap['🧹'] = svgMap.clean;
      svgMap['✅'] = svgMap.check;
      svgMap['🔗'] = svgMap.link;
      svgMap['⬇️'] = svgMap.expand;
      svgMap['⬆️'] = svgMap.collapse;
      const options = opts && typeof opts === 'object' ? opts : {};
      const dangerCls = options.danger ? ' is-danger text-rose-600' : '';
      const rawIcon = String(icon || '');
      const iconHtml = rawIcon ? `<span class="eagle-ctx-icon shrink-0">${svgMap[rawIcon] || rawIcon}</span>` : '';
      const kbdHtml = options.kbd ? `<kbd class="eagle-ctx-kbd">${options.kbd}</kbd>` : '';
      return '<div data-ctx-item="1" onclick="' + onclick + '" class="eagle-ctx-item' + dangerCls + '">' +
        '<span class="eagle-ctx-item-left">' + iconHtml + '<span class="truncate">' + label + '</span></span>' +
        kbdHtml + '</div>';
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
      const undoToken = typeof beginFolderUndo === 'function' ? beginFolderUndo('更新智能文件夹「' + item.name + '」规则') : null;
      item.filter = snapshotCurrentFilter();
      writeCustomSmartFolders(list);
      if (typeof commitFolderUndo === 'function') commitFolderUndo(undoToken, true);
      if (typeof folderTreeState !== 'undefined' && folderTreeState && String(folderTreeState.activeId || '') === ('custom:' + customId) && typeof applyCustomSmartFolder === 'function') {
        applyCustomSmartFolder(customId, true);
      } else {
        renderFolderTree();
      }
      showToast('已用当前筛选条件更新「' + item.name + '」（Ctrl+Z 撤销）', 'success');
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
        'ftree-drop-receive', 'ftree-drop-intersect', 'ftree-drop-union'
      );
      try {
        if (typeof el.querySelector === 'function') {
          const pill = el.querySelector('.ftree-drop-ops');
          if (pill && pill.parentNode) pill.parentNode.removeChild(pill);
        }
      } catch (err) {}
    }

    function clearAllFolderDropVisuals() {
      try {
        document.querySelectorAll(
          '#folderTreeContainer .ftree-drop-before, #folderTreeContainer .ftree-drop-after, #folderTreeContainer .ftree-drop-into, #folderTreeContainer .ftree-drop-intersect, #folderTreeContainer .ftree-drop-union, #folderTreeContainer .ftree-drop-receive, #folderTreeContainer .ring-2'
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
        if (payload.folderType === 'userfolder' && targetNode.type === 'userfolder' && String(payload.itemId) !== String(targetNode.folderId)) {
          if (!e || !el || typeof el.getBoundingClientRect !== 'function') return 'into';
          const rect = el.getBoundingClientRect();
          const h = Math.max(rect.height, 1);
          const ratio = (e.clientY - rect.top) / h;
          if (ratio < 0.28) return 'before';
          if (ratio > 0.72) return 'after';
          // 自建文件夹之间：行内横向三等分 → 左「放入」/ 中「∩ 交集」/ 右「∪ 并集」。
          // 没有 clientX 的脚本/旧测试事件按原行为落入 into。
          if (typeof e.clientX !== 'number' || !Number.isFinite(e.clientX)) return 'into';
          const w = Math.max((rect.right - rect.left), 1);
          const xRatio = (e.clientX - rect.left) / w;
          if (xRatio < 1 / 3) return 'into';
          if (xRatio < 2 / 3) return 'intersect';
          return 'union';
        }
        return getFolderDropZoneFromEvent(e, el);
      }
      if (payload.folderType === 'custom' && targetNode.type !== 'custom') return 'into';
      return getFolderDropZoneFromEvent(e, el);
    }

    function ensureFolderDropOpPill(el, activeOp) {
      if (!el || typeof el.querySelector !== 'function') return;
      if (typeof document === 'undefined' || typeof document.createElement !== 'function') return;
      let pill = null;
      try { pill = el.querySelector('.ftree-drop-ops'); } catch (err) { pill = null; }
      if (!pill) {
        pill = document.createElement('span');
        pill.className = 'ftree-drop-ops';
        pill.setAttribute('aria-hidden', 'true');
        pill.innerHTML = '<span data-op="into">放入</span><span data-op="intersect">∩ 交集</span><span data-op="union">∪ 并集</span>';
        if (typeof el.appendChild === 'function') el.appendChild(pill);
      }
      if (typeof pill.querySelectorAll === 'function') {
        pill.querySelectorAll('span[data-op]').forEach(sp => {
          if (sp && sp.classList) sp.classList.toggle('is-active', sp.getAttribute('data-op') === activeOp);
        });
      }
    }

    function applyFolderDropVisual(el, zone, payload, e, targetNode) {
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
      const isUserPair = payload && payload.kind === 'folder' && payload.folderType === 'userfolder'
        && targetNode && targetNode.type === 'userfolder';
      if (isUserPair && (zone === 'into' || zone === 'intersect' || zone === 'union')) {
        if (zone === 'intersect') el.classList.add('ftree-drop-intersect');
        else if (zone === 'union') el.classList.add('ftree-drop-union');
        else el.classList.add('ftree-drop-into');
        ensureFolderDropOpPill(el, zone);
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

    function openPaperInIntake(paperId) {
      if (!paperId) return;
      if (typeof hideEagleContextMenu === 'function') hideEagleContextMenu();
      window.location.href = '/?paper=' + encodeURIComponent(String(paperId));
    }

    function clearUserFolderQuestions(folderId) {
      if (!folderId) return 0;
      const list = readUserFolders();
      const target = list.find(x => String(x.id) === String(folderId));
      if (!target) return 0;
      const count = Array.isArray(target.questionIds) ? target.questionIds.length : 0;
      if (!count) {
        showToast(`「${target.name}」内当前没有直接放入的题目`, 'info');
        return 0;
      }
      const undoToken = beginFolderUndo(`清空「${target.name}」内的题目`);
      target.questionIds = [];
      writeUserFolders(list);
      commitFolderUndo(undoToken, true);
      if (typeof renderFolderTree === 'function') renderFolderTree();
      if (typeof renderRightInspector === 'function') renderRightInspector();
      if (filterState.userFolderId && typeof applyFilters === 'function') {
        applyFilters({ preserveQuestionPosition: true });
      }
      showToast(`已清空「${target.name}」内的 ${count} 条题目引用（原题保留，Ctrl+Z 撤销）`, 'info', {
        label: '撤销',
        run: () => { if (typeof undoLastFolderOrganizeAction === 'function') undoLastFolderOrganizeAction(); }
      });
      return count;
    }

    function cleanEmptyUserFolders(scopeParentId = null) {
      if (typeof hideEagleContextMenu === 'function') hideEagleContextMenu();
      const list = readUserFolders();
      if (!list.length) {
        showToast('没有可清理的空文件夹', 'info');
        return 0;
      }
      const placements = typeof readDocPlacements === 'function' ? readDocPlacements() : {};
      const placedTargets = new Set();
      Object.values(placements).forEach(entry => {
        if (entry && entry.parentId) placedTargets.add(String(entry.parentId));
      });
      const byId = new Map(list.map(item => [String(item.id), item]));
      const childrenByParent = new Map();
      list.forEach(item => {
        const pid = item.parentId ? String(item.parentId) : '__root__';
        if (!childrenByParent.has(pid)) childrenByParent.set(pid, []);
        childrenByParent.get(pid).push(item);
      });

      const allowedIds = new Set();
      if (scopeParentId) {
        const queue = (childrenByParent.get(String(scopeParentId)) || []).slice();
        while (queue.length) {
          const cur = queue.shift();
          const cid = String(cur.id);
          if (allowedIds.has(cid)) continue;
          allowedIds.add(cid);
          (childrenByParent.get(cid) || []).forEach(k => queue.push(k));
        }
      } else {
        list.forEach(item => allowedIds.add(String(item.id)));
      }

      const memo = new Map();
      const subtreeHasContent = (fid, visiting = new Set()) => {
        if (memo.has(fid)) return memo.get(fid);
        if (visiting.has(fid)) return false;
        visiting.add(fid);
        const item = byId.get(fid);
        if (!item) return false;
        if ((Array.isArray(item.questionIds) && item.questionIds.length > 0) || placedTargets.has(fid)) {
          memo.set(fid, true);
          return true;
        }
        const kids = childrenByParent.get(fid) || [];
        for (const kid of kids) {
          if (subtreeHasContent(String(kid.id), visiting)) {
            memo.set(fid, true);
            return true;
          }
        }
        memo.set(fid, false);
        return false;
      };

      const emptySet = new Set();
      allowedIds.forEach(fid => {
        if (!subtreeHasContent(fid)) emptySet.add(fid);
      });
      const emptyRootIds = [];
      emptySet.forEach(fid => {
        const item = byId.get(fid);
        const pid = item && item.parentId ? String(item.parentId) : '';
        if (!pid || !emptySet.has(pid)) emptyRootIds.push(fid);
      });
      if (!emptyRootIds.length) {
        showToast('没有可清理的空文件夹', 'info');
        return 0;
      }
      if (typeof moveUserFolderRootsToTrash === 'function') {
        moveUserFolderRootsToTrash(
          emptyRootIds,
          `清理 ${emptyRootIds.length} 个空文件夹`,
          null
        );
        if (typeof clearFolderMultiSelection === 'function') clearFolderMultiSelection({ rerender: false });
        showToast(`已清理 ${emptyRootIds.length} 个空文件夹（Ctrl+Z 撤销）`, 'info', {
          label: '撤销',
          run: () => { if (typeof undoLastFolderOrganizeAction === 'function') undoLastFolderOrganizeAction(); }
        });
      }
      return emptyRootIds.length;
    }

    function mergeSelectedUserFolders(rawIds) {
      if (typeof hideEagleContextMenu === 'function') hideEagleContextMenu();
      const ids = Array.from(new Set((Array.isArray(rawIds) ? rawIds : []).map(id => {
        const s = String(id || '').trim();
        return s.startsWith('userfolder:') ? s.slice('userfolder:'.length) : s;
      }).filter(Boolean)));
      const list = readUserFolders();
      const selectedRoots = typeof dedupeAncestorRoots === 'function'
        ? dedupeAncestorRoots(list, ids)
        : ids.map(id => list.find(x => x.id === id)).filter(Boolean);
      if (selectedRoots.length < 2) {
        showToast('请先选中至少 2 个互不包含的自建文件夹', 'info');
        return null;
      }
      const primary = selectedRoots[0];
      const nextNameRaw = typeof window !== 'undefined' && typeof window.prompt === 'function'
        ? window.prompt('合并后的文件夹名称（题目自动去重，Ctrl+Z 可撤销）：', primary.name)
        : primary.name;
      if (nextNameRaw === null) return null;
      const mergedName = String(nextNameRaw || '').trim() || primary.name;

      const mergedIds = new Set(selectedRoots.slice(1).map(x => String(x.id)));
      const mergedSubtreeIds = new Set();
      selectedRoots.slice(1).forEach(root => {
        collectFolderSubtreeIds(list, root.id).forEach(id => mergedSubtreeIds.add(String(id)));
      });

      const qSet = new Set(Array.isArray(primary.questionIds) ? primary.questionIds.map(String) : []);
      list.forEach(item => {
        if (mergedSubtreeIds.has(String(item.id)) && Array.isArray(item.questionIds)) {
          item.questionIds.forEach(qid => {
            const s = String(qid || '').trim();
            if (s) qSet.add(s);
          });
        }
      });

      const undoToken = beginFolderUndo(`合并 ${selectedRoots.length} 个文件夹为「${mergedName}」`);
      primary.name = mergedName;
      primary.questionIds = Array.from(qSet);

      const nextList = list.filter(item => !mergedIds.has(String(item.id)));
      nextList.forEach(item => {
        if (item.parentId && mergedIds.has(String(item.parentId))) {
          item.parentId = canPlaceFolderUnderParent(nextList, item.id, primary.id, false) ? primary.id : null;
        }
      });

      if (typeof readDocPlacements === 'function' && typeof writeDocPlacements === 'function') {
        const placements = readDocPlacements();
        let pChanged = false;
        Object.keys(placements).forEach(docId => {
          const pid = placements[docId] && placements[docId].parentId;
          if (pid && mergedIds.has(String(pid))) {
            placements[docId].parentId = primary.id;
            pChanged = true;
          }
        });
        if (pChanged) writeDocPlacements(placements);
      }

      writeUserFolders(nextList);
      commitFolderUndo(undoToken, true);
      if (typeof clearFolderMultiSelection === 'function') clearFolderMultiSelection({ rerender: false });
      const activeNodeId = 'userfolder:' + primary.id;
      if (typeof applyFolderNode === 'function') applyFolderNode(activeNodeId);
      if (typeof renderFolderTree === 'function') renderFolderTree();
      if (typeof renderRightInspector === 'function') renderRightInspector();
      showToast(`已合并 ${selectedRoots.length} 个文件夹为「${mergedName}」（共 ${primary.questionIds.length} 题，Ctrl+Z 撤销）`, 'success', {
        label: '撤销',
        run: () => { if (typeof undoLastFolderOrganizeAction === 'function') undoLastFolderOrganizeAction(); }
      });
      return primary;
    }

    /**
     * 解析统一文件夹树节点引用（支持 userfolder:<id>、裸自建夹 ID、paper:<id>、book:<id>）
     * @param {string} rawRef 节点标识
     * @returns {{ kind: 'userfolder'|'paper'|'book', id: string, nodeId: string, treeId: string }|null}
     */
    function parseUnifiedFolderNodeRef(rawRef) {
      const s = String(rawRef || '').trim();
      if (!s) return null;
      if (s.startsWith('paper:')) {
        const id = s.slice('paper:'.length).trim();
        return id ? { kind: 'paper', id, nodeId: 'paper:' + id, treeId: 'paper:' + id } : null;
      }
      if (s.startsWith('book:')) {
        const id = s.slice('book:'.length).trim();
        return id ? { kind: 'book', id, nodeId: 'book:' + id, treeId: 'book:' + id } : null;
      }
      const cleanUf = s.startsWith('userfolder:') ? s.slice('userfolder:'.length).trim() : s;
      if (!cleanUf || cleanUf === 'section:folders' || cleanUf === 'group:papers' || cleanUf === 'group:books' || cleanUf === '__root__' || cleanUf === '__default__') {
        return null;
      }
      return { kind: 'userfolder', id: cleanUf, nodeId: 'userfolder:' + cleanUf, treeId: cleanUf };
    }

    /**
     * 获取统一文件夹节点的展示名称（供合并弹窗与提示使用）
     * @param {{ kind: string, id: string }} ref 解析后的节点引用
     * @param {Array} [userFolders] 可选已加载自建文件夹列表
     * @returns {string} 展示名称
     */
    function getUnifiedFolderNodeLabel(ref, userFolders) {
      if (!ref) return '';
      if (ref.kind === 'userfolder') {
        const list = Array.isArray(userFolders) ? userFolders : readUserFolders();
        const found = list.find(x => String(x.id) === String(ref.id));
        return found ? String(found.name || '') : ref.id;
      }
      const docs = typeof papersData !== 'undefined' && Array.isArray(papersData) ? papersData : [];
      const doc = docs.find(p => String(p.id) === String(ref.id));
      if (!doc) return ref.id;
      if (ref.kind === 'book' && typeof parseTextbookTitle === 'function') {
        return parseTextbookTitle(doc.name || doc.filename).label;
      }
      return String(doc.name || doc.filename || ref.id);
    }

    /**
     * 收集资料文件夹（试卷/教材）直属有效题目 ID（含手动新增 added、排除移出 removed，不含挂载子夹）
     * @param {string} docId 资料 ID
     * @param {Object} [preloadedOverrides] 可选已加载 overrides
     * @returns {string[]} 去重题目 ID 数组
     */
    function collectDirectDocFolderQuestionIds(docId, preloadedOverrides) {
      const key = String(docId || '').trim();
      if (!key) return [];
      const overrides = preloadedOverrides
        || (typeof readDocFolderOverrides === 'function' ? readDocFolderOverrides() : {});
      const ov = overrides[key];
      const removedSet = new Set(ov && Array.isArray(ov.removed) ? ov.removed.map(String) : []);
      const qSet = new Set();
      const qs = typeof questionsData !== 'undefined' && Array.isArray(questionsData) ? questionsData : [];
      for (let i = 0; i < qs.length; i++) {
        const q = qs[i];
        if (!q || !q.id) continue;
        const qid = String(q.id);
        if (String(q.documentId || '') === key && !removedSet.has(qid)) {
          qSet.add(qid);
        }
      }
      if (ov && Array.isArray(ov.added)) {
        ov.added.forEach(qid => {
          const s = String(qid || '').trim();
          if (s) qSet.add(s);
        });
      }
      return Array.from(qSet);
    }

    /**
     * 合并资料文件夹前，确保其已入库题目均已载入前端列表，避免只加载首屏时遗漏题目
     * @param {string[]} docIds 参与合并的资料 ID 列表
     * @returns {Promise<{ ok: boolean, failedName: string }>}
     */
    async function ensureDocsLoadedForFolderMerge(docIds) {
      const uniqueDocs = Array.from(new Set((docIds || []).map(String).filter(Boolean)));
      if (!uniqueDocs.length) return { ok: true, failedName: '' };
      if (typeof ensureDocumentQuestionsLoaded !== 'function' || typeof fetch !== 'function') {
        return { ok: true, failedName: '' };
      }
      const docs = typeof papersData !== 'undefined' && Array.isArray(papersData) ? papersData : [];
      const qs = typeof questionsData !== 'undefined' && Array.isArray(questionsData) ? questionsData : [];
      for (const docId of uniqueDocs) {
        const paper = docs.find(p => String(p.id) === docId);
        const want = (paper && Number(paper.published)) || 0;
        if (!paper || want <= 0) continue;
        let have = 0;
        for (let i = 0; i < qs.length; i++) {
          if (String(qs[i].documentId || '') === docId) have += 1;
        }
        if (have < want) {
          const res = await ensureDocumentQuestionsLoaded(docId, paper, want, { silentSentinel: true });
          if (res && res.ok === false) {
            return { ok: false, failedName: paper.name || docId };
          }
        }
      }
      return { ok: true, failedName: '' };
    }

    /**
     * 安全隐藏已合并的旧资料文件夹入口（仅设置 folder_hidden=true，绝不删除原题与原卷）
     * @param {string[]} docIds 需要隐藏的资料 ID 列表
     * @returns {Promise<{ hiddenIds: string[], failed: string[] }>}
     */
    async function hideMergedDocFolders(docIds) {
      const uniqueIds = Array.from(new Set((docIds || []).map(String).filter(Boolean)));
      const hiddenIds = [];
      const failed = [];
      const docs = typeof papersData !== 'undefined' && Array.isArray(papersData) ? papersData : [];
      for (const docId of uniqueIds) {
        const paper = docs.find(p => String(p.id) === docId);
        if (paper && paper.folderHidden) continue;
        try {
          if (typeof eagleApiPost === 'function') {
            await eagleApiPost(
              `/api/papers/${encodeURIComponent(docId)}/archive`,
              { folder_hidden: true },
              '隐藏旧资料文件夹失败'
            );
          }
          if (paper) {
            paper.folderHidden = true;
            paper.entryArchived = true;
          }
          hiddenIds.push(docId);
        } catch (err) {
          failed.push((paper ? paper.name : docId) + (err && err.message ? `（${err.message}）` : ''));
        }
      }
      return { hiddenIds, failed };
    }

    /**
     * 撤销合并时恢复此前被安全隐藏的资料文件夹入口
     * @param {string[]} docIds 待恢复的资料 ID 列表
     */
    async function restoreMergedDocFolders(docIds) {
      const uniqueIds = Array.from(new Set((docIds || []).map(String).filter(Boolean)));
      const docs = typeof papersData !== 'undefined' && Array.isArray(papersData) ? papersData : [];
      for (const docId of uniqueIds) {
        if (typeof eagleApiPost === 'function') {
          await eagleApiPost(
            `/api/papers/${encodeURIComponent(docId)}/restore`,
            {},
            '恢复资料文件夹失败'
          );
        }
        const paper = docs.find(p => String(p.id) === docId);
        if (paper) {
          paper.folderHidden = false;
          paper.entryArchived = false;
        }
      }
    }

    /**
     * 将选中的多个文件夹（支持自建夹、试卷夹、教材夹及混合多选）合并到一起
     * - 纯自建文件夹沿用同步合并；
     * - 含试卷/教材文件夹时保留原题与原卷，把题目去重合并入目标自建夹，并安全隐藏已并入的旧资料夹，支持 Ctrl+Z 一键撤销。
     * @param {string[]} rawNodeIds 选中的树节点 ID 列表
     * @returns {Promise<Object|null>} 合并后的目标文件夹对象
     */
    async function mergeSelectedFolderNodes(rawNodeIds) {
      if (typeof hideEagleContextMenu === 'function') hideEagleContextMenu();
      const refs = [];
      const seenNodeIds = new Set();
      (Array.isArray(rawNodeIds) ? rawNodeIds : []).forEach(raw => {
        const parsed = parseUnifiedFolderNodeRef(raw);
        if (parsed && !seenNodeIds.has(parsed.nodeId)) {
          seenNodeIds.add(parsed.nodeId);
          refs.push(parsed);
        }
      });
      if (refs.length < 2) {
        showToast('请先选中至少 2 个要合并的文件夹', 'info');
        return null;
      }

      // 纯自建文件夹：走既有的同步合并路径，保持完全一致的体验与测试契约
      if (refs.every(r => r.kind === 'userfolder')) {
        return mergeSelectedUserFolders(refs.map(r => r.nodeId));
      }

      const list = readUserFolders();
      const overrides = typeof readDocFolderOverrides === 'function' ? readDocFolderOverrides() : {};
      const placements = typeof readDocPlacements === 'function' ? readDocPlacements() : {};
      const docs = typeof papersData !== 'undefined' && Array.isArray(papersData) ? papersData : [];

      // 过滤有效节点，并去掉被其它已选节点包含的子孙节点（避免重复合入或破坏父子关系）
      const validRefs = refs.filter(r => {
        if (r.kind === 'userfolder') return list.some(f => String(f.id) === r.id);
        return docs.some(p => String(p.id) === r.id && !p.folderHidden);
      });
      const rootRefs = validRefs.filter(r => !validRefs.some(other => (
        other.nodeId !== r.nodeId
        && typeof isFolderDescendantOrSelf === 'function'
        && isFolderDescendantOrSelf(list, other.treeId, r.treeId)
      )));
      if (rootRefs.length < 2) {
        showToast('请先选中至少 2 个互不包含的文件夹', 'info');
        return null;
      }

      const docRootRefs = rootRefs.filter(r => r.kind === 'paper' || r.kind === 'book');
      const loadCheck = await ensureDocsLoadedForFolderMerge(docRootRefs.map(r => r.id));
      if (!loadCheck.ok) {
        showToast(`「${loadCheck.failedName}」的题目未载入完成，已取消合并以防漏题`, 'error');
        return null;
      }

      const firstUfRef = rootRefs.find(r => r.kind === 'userfolder') || null;
      const defaultName = getUnifiedFolderNodeLabel(firstUfRef || rootRefs[0], list) || '合并文件夹';
      const nextNameRaw = typeof window !== 'undefined' && typeof window.prompt === 'function'
        ? window.prompt('合并后的文件夹名称（原题与原卷保留，题目自动去重，Ctrl+Z 可撤销）：', defaultName)
        : defaultName;
      if (nextNameRaw === null) return null;
      const mergedName = String(nextNameRaw || '').trim() || defaultName;

      const beforeSnap = typeof snapshotFolderWorkspace === 'function' ? snapshotFolderWorkspace() : null;
      const qSet = new Set();

      let primary = null;
      const sourceUfIds = new Set();
      const sourceDocNodeIds = new Set();
      const sourceDocIds = [];

      if (firstUfRef) {
        primary = list.find(x => String(x.id) === firstUfRef.id);
        if (!primary) return null;
        (Array.isArray(primary.questionIds) ? primary.questionIds : []).forEach(qid => {
          const s = String(qid || '').trim();
          if (s) qSet.add(s);
        });
      } else {
        const nextOrder = typeof nextSiblingSortOrder === 'function' ? nextSiblingSortOrder(list, null, null) : list.length * 10;
        primary = {
          id: 'uf_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
          name: mergedName,
          parentId: null,
          questionIds: [],
          createdAt: Date.now(),
          sortOrder: nextOrder
        };
        list.push(primary);
      }

      rootRefs.forEach(r => {
        if (r.kind === 'userfolder') {
          if (r.id === primary.id) return;
          sourceUfIds.add(r.id);
          const uf = list.find(x => String(x.id) === r.id);
          if (uf && Array.isArray(uf.questionIds)) {
            uf.questionIds.forEach(qid => {
              const s = String(qid || '').trim();
              if (s) qSet.add(s);
            });
          }
        } else {
          sourceDocNodeIds.add(r.nodeId);
          sourceDocNodeIds.add((r.kind === 'book' ? 'paper:' : 'book:') + r.id);
          sourceDocIds.push(r.id);
          collectDirectDocFolderQuestionIds(r.id, overrides).forEach(qid => qSet.add(qid));
        }
      });

      primary.name = mergedName;
      primary.questionIds = Array.from(qSet);

      // 被合并的源文件夹下的直接子夹改挂到 primary 下
      const nextList = list.filter(item => !sourceUfIds.has(String(item.id)));
      nextList.forEach(item => {
        const pid = item.parentId ? String(item.parentId) : '';
        if (pid && (sourceUfIds.has(pid) || sourceDocNodeIds.has(pid))) {
          item.parentId = (typeof canPlaceFolderUnderParent === 'function' && !canPlaceFolderUnderParent(nextList, item.id, primary.id, false))
            ? null
            : primary.id;
        }
      });

      // 挂靠在源文件夹下的资料改挂到 primary；同时清理被合并资料自身的 placement
      let pChanged = false;
      Object.keys(placements).forEach(docId => {
        if (sourceDocIds.includes(docId)) {
          delete placements[docId];
          pChanged = true;
          return;
        }
        const pid = placements[docId] && placements[docId].parentId ? String(placements[docId].parentId) : '';
        if (pid && (sourceUfIds.has(pid) || sourceDocNodeIds.has(pid))) {
          placements[docId].parentId = primary.id;
          pChanged = true;
        }
      });

      const { hiddenIds, failed: hideFailed } = await hideMergedDocFolders(sourceDocIds);
      writeUserFolders(nextList);
      if (pChanged && typeof writeDocPlacements === 'function') writeDocPlacements(placements);

      const undoLabel = `合并 ${rootRefs.length} 个文件夹为「${mergedName}」`;
      if (typeof commitFolderUndo === 'function' && beforeSnap) {
        if (hiddenIds.length > 0) {
          commitFolderUndo({
            label: undoLabel,
            undo: async () => {
              await restoreMergedDocFolders(hiddenIds);
              if (typeof restoreFolderWorkspace === 'function') restoreFolderWorkspace(beforeSnap);
            }
          }, true);
        } else {
          commitFolderUndo({ label: undoLabel, before: beforeSnap, at: Date.now() }, true);
        }
      }

      if (typeof folderTreeState !== 'undefined' && folderTreeState.expanded) {
        folderTreeState.expanded.add('section:folders');
        folderTreeState.expanded.add('userfolder:' + primary.id);
      }
      if (typeof writeExpandedFolderNodes === 'function') writeExpandedFolderNodes();
      if (typeof clearFolderMultiSelection === 'function') clearFolderMultiSelection({ rerender: false });
      const activeNodeId = 'userfolder:' + primary.id;
      if (typeof applyFolderNode === 'function') applyFolderNode(activeNodeId);
      if (typeof renderFolderTree === 'function') renderFolderTree();
      if (typeof renderRightInspector === 'function') renderRightInspector();
      if (typeof applyFilters === 'function') applyFilters({ preserveQuestionPosition: true });

      const totalCount = typeof collectUserFolderQuestionIds === 'function'
        ? collectUserFolderQuestionIds(primary.id, nextList).size
        : primary.questionIds.length;
      if (hideFailed.length) {
        showToast(
          `已将题目合并为「${mergedName}」（共 ${totalCount} 题）；以下旧资料夹暂未收起：${hideFailed[0]}`,
          'warning'
        );
      } else {
        showToast(`已合并 ${rootRefs.length} 个文件夹为「${mergedName}」（共 ${totalCount} 题，原题与原卷保留，Ctrl+Z 撤销）`, 'success', {
          label: '撤销',
          run: () => { if (typeof undoLastFolderOrganizeAction === 'function') undoLastFolderOrganizeAction(); }
        });
      }
      return primary;
    }

    /**
     * 将单个文件夹（自建夹、试卷夹或教材夹）的全部题目与子夹合并到指定目标文件夹
     * @param {string} rawSourceNodeId 源文件夹节点 ID
     * @param {string} rawTargetNodeId 目标文件夹节点 ID
     * @returns {Promise<boolean>} 是否合并成功
     */
    async function mergeFolderNodeIntoTarget(rawSourceNodeId, rawTargetNodeId) {
      if (typeof hideEagleContextMenu === 'function') hideEagleContextMenu();
      const src = parseUnifiedFolderNodeRef(rawSourceNodeId);
      const dst = parseUnifiedFolderNodeRef(rawTargetNodeId);
      if (!src || !dst) return false;
      if (src.nodeId === dst.nodeId || (src.kind !== 'userfolder' && dst.kind !== 'userfolder' && src.id === dst.id)) {
        showToast('不能将文件夹合并到它自己', 'warning');
        return false;
      }

      // 情况 1：自建夹 → 自建夹，复用成熟的并集逻辑
      if (src.kind === 'userfolder' && dst.kind === 'userfolder') {
        return Boolean(unionUserFoldersByDrag(src.id, dst.id));
      }

      const list = readUserFolders();
      const docs = typeof papersData !== 'undefined' && Array.isArray(papersData) ? papersData : [];
      if (typeof isFolderDescendantOrSelf === 'function' && isFolderDescendantOrSelf(list, src.treeId, dst.treeId)) {
        showToast('不能把上级文件夹合并进自己的子文件夹', 'warning');
        return false;
      }

      const maxDepth = typeof MAX_FOLDER_DEPTH !== 'undefined' ? MAX_FOLDER_DEPTH : 8;
      if (typeof getFolderParentDepth === 'function' && typeof getFolderSubtreeHeight === 'function') {
        const dstDepth = getFolderParentDepth(dst.treeId, list, false);
        const srcChildHeight = Math.max(0, getFolderSubtreeHeight(list, src.treeId, false) - 1);
        if (dstDepth + srcChildHeight > maxDepth) {
          showToast(`合并后文件夹总层级将超过 ${maxDepth} 层上限`, 'warning');
          return false;
        }
      }

      if (src.kind === 'paper' || src.kind === 'book') {
        const loadCheck = await ensureDocsLoadedForFolderMerge([src.id]);
        if (!loadCheck.ok) {
          showToast(`「${loadCheck.failedName}」的题目未载入完成，已取消合并以防漏题`, 'error');
          return false;
        }
      }

      const overrides = typeof readDocFolderOverrides === 'function' ? readDocFolderOverrides() : {};
      const placements = typeof readDocPlacements === 'function' ? readDocPlacements() : {};
      const srcLabel = getUnifiedFolderNodeLabel(src, list);
      const dstLabel = getUnifiedFolderNodeLabel(dst, list);
      const beforeSnap = typeof snapshotFolderWorkspace === 'function' ? snapshotFolderWorkspace() : null;

      // 收集源文件夹直属题 ID（挂载子夹会被整体改挂到目标文件夹，无需重复复制子夹题目）
      let srcDirectQids = [];
      let srcUfObj = null;
      if (src.kind === 'userfolder') {
        srcUfObj = list.find(x => String(x.id) === src.id);
        if (!srcUfObj) return false;
        srcDirectQids = Array.isArray(srcUfObj.questionIds) ? srcUfObj.questionIds.map(String).filter(Boolean) : [];
      } else {
        if (!docs.some(p => String(p.id) === src.id && !p.folderHidden)) return false;
        srcDirectQids = collectDirectDocFolderQuestionIds(src.id, overrides);
      }

      // 将直属题写入目标文件夹
      let overridesChanged = false;
      if (dst.kind === 'userfolder') {
        const dstUf = list.find(x => String(x.id) === dst.id);
        if (!dstUf) return false;
        const qSet = new Set(Array.isArray(dstUf.questionIds) ? dstUf.questionIds.map(String) : []);
        srcDirectQids.forEach(qid => { if (qid) qSet.add(qid); });
        dstUf.questionIds = Array.from(qSet);
      } else {
        if (!docs.some(p => String(p.id) === dst.id && !p.folderHidden)) return false;
        const dstKey = String(dst.id);
        const curOv = overrides[dstKey] || { added: [], removed: [] };
        const addedSet = new Set(curOv.added || []);
        const removedSet = new Set(curOv.removed || []);
        const qs = typeof questionsData !== 'undefined' && Array.isArray(questionsData) ? questionsData : [];
        srcDirectQids.forEach(qid => {
          const q = qs.find(x => String(x.id) === qid);
          removedSet.delete(qid);
          if (!q || String(q.documentId || '') !== dstKey) {
            addedSet.add(qid);
          }
        });
        const nextEntry = { added: Array.from(addedSet), removed: Array.from(removedSet) };
        if (curOv.sections && Object.keys(curOv.sections).length) nextEntry.sections = { ...curOv.sections };
        overrides[dstKey] = nextEntry;
        overridesChanged = true;
      }

      // 迁移源文件夹的直接子夹与挂靠资料到目标文件夹
      const srcParentAliases = src.kind === 'userfolder'
        ? new Set([src.id])
        : new Set([src.nodeId, (src.kind === 'book' ? 'paper:' : 'book:') + src.id]);
      const nextParentKey = dst.kind === 'userfolder' ? dst.id : dst.nodeId;
      const nextList = src.kind === 'userfolder'
        ? list.filter(item => String(item.id) !== src.id)
        : list;
      nextList.forEach(item => {
        const pid = item.parentId ? String(item.parentId) : '';
        if (pid && srcParentAliases.has(pid)) {
          item.parentId = nextParentKey;
        }
      });

      let placementsChanged = false;
      Object.keys(placements).forEach(docId => {
        if (src.kind !== 'userfolder' && docId === src.id) {
          delete placements[docId];
          placementsChanged = true;
          return;
        }
        const pid = placements[docId] && placements[docId].parentId ? String(placements[docId].parentId) : '';
        if (pid && srcParentAliases.has(pid)) {
          placements[docId].parentId = nextParentKey;
          placementsChanged = true;
        }
      });

      let hiddenIds = [];
      let hideFailed = [];
      if (src.kind !== 'userfolder') {
        const hideRes = await hideMergedDocFolders([src.id]);
        hiddenIds = hideRes.hiddenIds;
        hideFailed = hideRes.failed;
      }

      writeUserFolders(nextList);
      if (overridesChanged && typeof writeDocFolderOverrides === 'function') writeDocFolderOverrides(overrides);
      if (placementsChanged && typeof writeDocPlacements === 'function') writeDocPlacements(placements);

      const undoLabel = `合并文件夹「${srcLabel}」到「${dstLabel}」`;
      if (typeof commitFolderUndo === 'function' && beforeSnap) {
        if (hiddenIds.length > 0) {
          commitFolderUndo({
            label: undoLabel,
            undo: async () => {
              await restoreMergedDocFolders(hiddenIds);
              if (typeof restoreFolderWorkspace === 'function') restoreFolderWorkspace(beforeSnap);
            }
          }, true);
        } else {
          commitFolderUndo({ label: undoLabel, before: beforeSnap, at: Date.now() }, true);
        }
      }

      if (typeof folderTreeState !== 'undefined' && folderTreeState.expanded) {
        folderTreeState.expanded.delete(src.nodeId);
        folderTreeState.expanded.add(dst.nodeId);
        if (typeof folderTreeState.activeId === 'string' && folderTreeState.activeId === src.nodeId) {
          folderTreeState.activeId = dst.nodeId;
        }
      }
      if (typeof expandFolderAncestors === 'function') expandFolderAncestors(dst.nodeId);
      if (typeof writeExpandedFolderNodes === 'function') writeExpandedFolderNodes();
      if (typeof applyFolderNode === 'function') applyFolderNode(dst.nodeId);
      if (typeof renderFolderTree === 'function') renderFolderTree();
      if (typeof renderRightInspector === 'function') renderRightInspector();
      if (typeof applyFilters === 'function') applyFilters({ preserveQuestionPosition: true });

      const totalCount = dst.kind === 'userfolder'
        ? (typeof collectUserFolderQuestionIds === 'function' ? collectUserFolderQuestionIds(dst.id, nextList).size : 0)
        : (typeof collectDocFolderQuestionIds === 'function' ? collectDocFolderQuestionIds(dst.id, overrides, nextList).size : 0);
      if (hideFailed.length) {
        showToast(`已将「${srcLabel}」的题目并入「${dstLabel}」（共 ${totalCount} 题）；旧资料夹暂未收起：${hideFailed[0]}`, 'warning');
      } else {
        showToast(`已合并「${srcLabel}」到「${dstLabel}」（共 ${totalCount} 题，Ctrl+Z 撤销）`, 'success', {
          label: '撤销',
          run: () => { if (typeof undoLastFolderOrganizeAction === 'function') undoLastFolderOrganizeAction(); }
        });
      }
      return true;
    }

    function normalizeUserFolderDropId(rawId) {
      const s = String(rawId || '').trim();
      return s.startsWith('userfolder:') ? s.slice('userfolder:'.length) : s;
    }

    /** 拖拽「并集 ∪」：把 source 整个并入 target（题目自动去重，保留 target 名称与位置，Ctrl+Z 撤销）。 */
    function unionUserFoldersByDrag(rawSourceId, rawTargetId) {
      const sourceId = normalizeUserFolderDropId(rawSourceId);
      const targetId = normalizeUserFolderDropId(rawTargetId);
      if (!sourceId || !targetId || sourceId === targetId) return null;
      const list = readUserFolders();
      const source = list.find(x => String(x.id) === sourceId);
      const target = list.find(x => String(x.id) === targetId);
      if (!source || !target) return null;
      if (typeof isFolderDescendantOrSelf === 'function' && isFolderDescendantOrSelf(list, source.id, target.id)) {
        showToast('不能把上级文件夹合并进自己的子文件夹', 'warning');
        return null;
      }
      if (typeof canPlaceFolderUnderParent === 'function' && !canPlaceFolderUnderParent(list, source.id, target.id, false)) {
        showToast(`合并后文件夹总层级将超过 ${MAX_FOLDER_DEPTH} 层上限`, 'warning');
        return null;
      }
      const undoToken = beginFolderUndo(`合并文件夹「${source.name}」到「${target.name}」`);
      const qSet = new Set(Array.isArray(target.questionIds) ? target.questionIds.map(String) : []);
      (Array.isArray(source.questionIds) ? source.questionIds : []).forEach(qid => {
        const s = String(qid || '').trim();
        if (s) qSet.add(s);
      });
      target.questionIds = Array.from(qSet);

      // source 的直接子夹改挂到 target 下；source 自己被移除。
      list.forEach(item => {
        if (String(item.id) !== sourceId && String(item.parentId || '') === sourceId) {
          item.parentId = targetId;
        }
      });
      const nextList = list.filter(item => String(item.id) !== sourceId);

      if (typeof readDocPlacements === 'function' && typeof writeDocPlacements === 'function') {
        const placements = readDocPlacements();
        let pChanged = false;
        Object.keys(placements).forEach(docId => {
          if (placements[docId] && String(placements[docId].parentId || '') === sourceId) {
            placements[docId].parentId = targetId;
            pChanged = true;
          }
        });
        if (pChanged) writeDocPlacements(placements);
      }

      writeUserFolders(nextList);
      commitFolderUndo(undoToken, true);
      if (typeof folderTreeState !== 'undefined' && folderTreeState.expanded) {
        folderTreeState.expanded.delete('userfolder:' + sourceId);
        folderTreeState.expanded.add('userfolder:' + targetId);
        if (typeof folderTreeState.activeId === 'string' && folderTreeState.activeId === 'userfolder:' + sourceId) {
          folderTreeState.activeId = 'userfolder:' + targetId;
          if (typeof filterState !== 'undefined' && filterState && filterState.userFolderId === sourceId) {
            filterState.userFolderId = targetId;
          }
        }
      }
      if (typeof expandFolderAncestors === 'function') expandFolderAncestors('userfolder:' + targetId);
      if (typeof writeExpandedFolderNodes === 'function') writeExpandedFolderNodes();
      if (typeof renderFolderTree === 'function') renderFolderTree();
      if (typeof renderRightInspector === 'function') renderRightInspector();
      if (typeof applyFilters === 'function' && typeof filterState !== 'undefined' && filterState && (filterState.userFolderId === targetId || filterState.userFolderId === sourceId)) {
        applyFilters({ preserveQuestionPosition: true });
      }
      showToast(`已合并「${source.name}」到「${target.name}」（共 ${target.questionIds.length} 题，Ctrl+Z 撤销）`, 'success', {
        label: '撤销',
        run: () => { if (typeof undoLastFolderOrganizeAction === 'function') undoLastFolderOrganizeAction(); }
      });
      return target;
    }

    /** 拖拽「交集 ∩」：不改动原文件夹，新建 `${source} ∩ ${target}` 放在 target 同级紧后方。 */
    function intersectUserFoldersByDrag(rawSourceId, rawTargetId) {
      const sourceId = normalizeUserFolderDropId(rawSourceId);
      const targetId = normalizeUserFolderDropId(rawTargetId);
      if (!sourceId || !targetId || sourceId === targetId) return null;
      const list = readUserFolders();
      const source = list.find(x => String(x.id) === sourceId);
      const target = list.find(x => String(x.id) === targetId);
      if (!source || !target) return null;
      const parentId = target.parentId || null;
      if (typeof canPlaceFolderUnderParent === 'function' && !canPlaceFolderUnderParent(list, null, parentId, false)) {
        showToast(`文件夹层级最多支持 ${MAX_FOLDER_DEPTH} 层，无法在此处新建交集文件夹`, 'warning');
        return null;
      }
      const sourceQids = typeof collectUserFolderQuestionIds === 'function'
        ? collectUserFolderQuestionIds(sourceId, list)
        : new Set((source.questionIds || []).map(String));
      const targetQids = typeof collectUserFolderQuestionIds === 'function'
        ? collectUserFolderQuestionIds(targetId, list)
        : new Set((target.questionIds || []).map(String));
      const common = [];
      sourceQids.forEach(qid => { if (targetQids.has(qid)) common.push(String(qid)); });

      let baseName = `${source.name} ∩ ${target.name}`;
      if (baseName.length > 48) baseName = baseName.slice(0, 47) + '…';
      let name = baseName;
      let seq = 2;
      while (list.some(f => (f.parentId || null) === parentId && String(f.name) === name)) {
        name = `${baseName} (${seq})`;
        seq += 1;
        if (seq > 50) break;
      }

      const undoToken = beginFolderUndo(`取交集「${baseName}」`);
      const created = {
        id: 'uf_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7),
        name,
        parentId,
        questionIds: common,
        createdAt: Date.now()
      };
      // 紧挨 target 之后：在 target 与下一个有 sortOrder 的兄弟之间取中值。
      const ts = Number(target.sortOrder);
      if (Number.isFinite(ts)) {
        const siblingOrders = list
          .filter(f => f.id !== target.id && (f.parentId || null) === parentId)
          .map(f => Number(f.sortOrder))
          .filter(Number.isFinite)
          .sort((a, b) => a - b);
        const nextOrder = siblingOrders.find(o => o > ts);
        created.sortOrder = nextOrder !== undefined ? (ts + nextOrder) / 2 : ts + 10;
      }
      list.push(created);
      writeUserFolders(list);
      commitFolderUndo(undoToken, true);
      if (typeof folderTreeState !== 'undefined' && folderTreeState.expanded) {
        folderTreeState.expanded.add('section:folders');
        if (parentId) {
          if (typeof isSystemFolderParentId === 'function' && isSystemFolderParentId(parentId)) {
            folderTreeState.expanded.add(parentId);
            if (String(parentId).startsWith('paper:')) folderTreeState.expanded.add('group:papers');
            if (String(parentId).startsWith('book:')) folderTreeState.expanded.add('group:books');
          } else {
            folderTreeState.expanded.add('userfolder:' + parentId);
          }
        }
      }
      if (typeof writeExpandedFolderNodes === 'function') writeExpandedFolderNodes();
      if (typeof renderFolderTree === 'function') renderFolderTree();
      if (common.length === 0) {
        showToast(`两个文件夹没有共同题目，已新建空交集文件夹「${name}」（Ctrl+Z 撤销）`, 'info');
      } else {
        showToast(`已新建交集文件夹「${name}」（共 ${common.length} 题，Ctrl+Z 撤销）`, 'success');
      }
      return created;
    }
