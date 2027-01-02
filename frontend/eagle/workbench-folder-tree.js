// workbench-folder-tree.js —— 从 eagle/workbench.js 拆出的Eagle 统一文件夹树、嵌套树辅助、撤销/重做、教材树与拖放归档模块（#109）。
    // ================= Eagle 式统一文件夹树（用户文件夹 + 嵌套智能文件夹 + 题库目录） =================
    function writeExpandedFolderNodes() {
      try {
        localStorage.setItem('eagle_folder_tree_expanded', JSON.stringify(Array.from(folderTreeState.expanded)));
      } catch (e) {}
    }

    /**
     * 自动展开指定文件夹节点及其全部祖先节点，确保左侧目录树可见
     * @param {string} nodeId 树节点 ID
     */
    function expandFolderAncestors(nodeId) {
      if (!nodeId) return;
      folderTreeState.expanded.add('section:folders');
      if (nodeId.startsWith('paper:') || nodeId.startsWith('book:')) {
        let cur = nodeId;
        const visited = new Set();
        while (cur && !visited.has(cur)) {
          visited.add(cur);
          if (cur === 'section:folders') break;
          if (cur === 'group:papers' || cur === 'group:books') {
            folderTreeState.expanded.add(cur);
            break;
          }
          if (cur.startsWith('paper:') || cur.startsWith('book:')) {
            folderTreeState.expanded.add(cur);
            if (typeof getEffectiveDocParentId === 'function') {
              const docId = cur.slice(cur.indexOf(':') + 1);
              const doc = (typeof papersData !== 'undefined' ? papersData : []).find(p => String(p.id) === docId);
              const mtype = doc ? (doc.materialType || 'exam') : (cur.startsWith('book:') ? 'book' : 'exam');
              cur = getEffectiveDocParentId(docId, mtype);
              continue;
            }
            folderTreeState.expanded.add(cur.startsWith('paper:') ? 'group:papers' : 'group:books');
            break;
          }
          folderTreeState.expanded.add('userfolder:' + cur);
          const item = readUserFolders().find(x => x.id === cur);
          cur = item ? (item.parentId || null) : null;
        }
      } else if (nodeId.startsWith('bookchap:')) {
        const parts = nodeId.split(':');
        if (parts[1]) {
          expandFolderAncestors('book:' + parts[1]);
        }
        folderTreeState.expanded.add(nodeId);
      } else if (nodeId.startsWith('booksec:')) {
        const parts = nodeId.split(':');
        if (parts[1]) {
          expandFolderAncestors('book:' + parts[1]);
          if (parts[2]) folderTreeState.expanded.add('bookchap:' + parts[1] + ':' + parts[2]);
        }
      } else if (nodeId.startsWith('userfolder:')) {
        const list = readUserFolders();
        const byId = new Map(list.map(x => [x.id, x]));
        let curId = nodeId.slice('userfolder:'.length);
        const visited = new Set();
        while (curId && !visited.has(curId)) {
          visited.add(curId);
          if (curId === 'section:folders') break;
          if (curId === 'group:papers' || curId === 'group:books') {
            folderTreeState.expanded.add(curId);
            break;
          }
          if (curId.startsWith('paper:') || curId.startsWith('book:')) {
            folderTreeState.expanded.add(curId);
            if (typeof getEffectiveDocParentId === 'function') {
              const docId = curId.slice(curId.indexOf(':') + 1);
              const doc = (typeof papersData !== 'undefined' ? papersData : []).find(p => String(p.id) === docId);
              const mtype = doc ? (doc.materialType || 'exam') : (curId.startsWith('book:') ? 'book' : 'exam');
              curId = getEffectiveDocParentId(docId, mtype, list);
              continue;
            }
            folderTreeState.expanded.add(curId.startsWith('paper:') ? 'group:papers' : 'group:books');
            break;
          }
          folderTreeState.expanded.add('userfolder:' + curId);
          const item = byId.get(curId);
          curId = item ? (item.parentId || null) : null;
        }
      } else if (nodeId.startsWith('tag:') || isTagGroupNodeId(nodeId) || nodeId === 'section:tags') {
        folderTreeState.expanded.add('section:tags');
        if (isTagGroupNodeId(nodeId)) {
          folderTreeState.expanded.add(nodeId);
        } else if (nodeId.startsWith('tag:')) {
          const tagId = nodeId.slice(4);
          const byId = new Map(tagCatalogue.map(t => [String(t.id), t]));
          const walkParents = (id, seen) => {
            if (!id || seen.has(id)) return;
            seen.add(id);
            folderTreeState.expanded.add('tag:' + id);
            const tag = byId.get(String(id));
            if (!tag) return;
            folderTreeState.expanded.add(tagGroupIdForKind(tag.kind));
            (tag.parent_ids || []).forEach(pid => walkParents(pid, seen));
          };
          walkParents(tagId, new Set());
        }
      }
      writeExpandedFolderNodes();
    }

    const folderTreeState = {
      expanded: readExpandedFolderNodes(),
      activeId: 'all',
      selectedIds: new Set(),
      selectionAnchorId: '',
      search: ''
    };

    function isFolderNodeMultiSelectable(node) {
      return Boolean(node && (node.type === 'userfolder' || node.type === 'paper' || node.type === 'book' || node.type === 'custom'));
    }

    function getSelectedFolderNodeIds() {
      const selected = folderTreeState && folderTreeState.selectedIds ? folderTreeState.selectedIds : null;
      if (!selected || !selected.size) return [];
      const ordered = [];
      const seen = new Set();
      if (typeof listEnterableFolderRowIds === 'function') {
        listEnterableFolderRowIds().forEach(id => {
          if (selected.has(id) && !seen.has(id) && isFolderNodeMultiSelectable(folderNodeRegistry.get(id))) {
            seen.add(id);
            ordered.push(id);
          }
        });
      }
      selected.forEach(id => {
        if (!seen.has(id) && isFolderNodeMultiSelectable(folderNodeRegistry.get(id))) {
          seen.add(id);
          ordered.push(id);
        }
      });
      return ordered;
    }

    function syncFolderTreeMultiSelectVisuals() {
      if (typeof document === 'undefined' || !document.getElementById) return;
      const selected = folderTreeState && folderTreeState.selectedIds ? folderTreeState.selectedIds : new Set();
      const container = document.getElementById('folderTreeContainer');
      if (container && typeof container.querySelectorAll === 'function') {
        container.querySelectorAll('[data-folder-enterable="1"]').forEach(el => {
          const nid = el.id && el.id.startsWith('ftree-') ? el.id.slice(6) : '';
          if (el.classList) el.classList.toggle('ftree-selected', Boolean(nid && selected.has(nid)));
        });
      }
      const bar = document.getElementById('folderMultiSelectBar');
      const countEl = document.getElementById('folderMultiSelectCount');
      const mergeBtn = document.getElementById('folderMultiSelectMergeBtn');
      const selectedIds = getSelectedFolderNodeIds();
      const count = selectedIds.length;
      if (bar) bar.classList.toggle('hidden', count < 2);
      if (countEl) countEl.textContent = `已选 ${count} 项`;
      if (mergeBtn) {
        const canMerge = count >= 2 && selectedIds.every(id => (
          id.startsWith('userfolder:') || id.startsWith('paper:') || id.startsWith('book:')
        ));
        mergeBtn.classList.toggle('hidden', !canMerge);
      }
    }

    function clearFolderMultiSelection({ rerender = false } = {}) {
      if (folderTreeState && folderTreeState.selectedIds) {
        if (!folderTreeState.selectedIds.size && !folderTreeState.selectionAnchorId) {
          syncFolderTreeMultiSelectVisuals();
          return;
        }
        folderTreeState.selectedIds.clear();
        folderTreeState.selectionAnchorId = '';
      }
      if (rerender && typeof renderFolderTree === 'function') {
        renderFolderTree();
      } else {
        syncFolderTreeMultiSelectVisuals();
      }
    }

    function handleFolderTreeMultiSelectClick(e, nodeId) {
      const node = folderNodeRegistry.get(nodeId);
      if (!isFolderNodeMultiSelectable(node)) return false;
      if (e && typeof e.preventDefault === 'function') e.preventDefault();
      if (typeof armFolderKeyboardIfTreeEvent === 'function') armFolderKeyboardIfTreeEvent(e);
      if (!folderTreeState.selectedIds) folderTreeState.selectedIds = new Set();
      const isShift = Boolean(e && e.shiftKey);
      const isCtrl = Boolean(e && (e.ctrlKey || e.metaKey));
      if (isShift) {
        const visible = typeof listEnterableFolderRowIds === 'function'
          ? listEnterableFolderRowIds().filter(id => isFolderNodeMultiSelectable(folderNodeRegistry.get(id)))
          : [];
        let anchorId = folderTreeState.selectionAnchorId;
        if (!anchorId || (visible.length && !visible.includes(anchorId))) {
          const activeNode = folderNodeRegistry.get(folderTreeState.activeId);
          anchorId = (isFolderNodeMultiSelectable(activeNode) && (!visible.length || visible.includes(folderTreeState.activeId)))
            ? folderTreeState.activeId
            : nodeId;
        }
        if (!isCtrl) folderTreeState.selectedIds.clear();
        const aIdx = visible.indexOf(anchorId);
        const bIdx = visible.indexOf(nodeId);
        if (aIdx >= 0 && bIdx >= 0) {
          const start = Math.min(aIdx, bIdx);
          const end = Math.max(aIdx, bIdx);
          for (let i = start; i <= end; i += 1) {
            folderTreeState.selectedIds.add(visible[i]);
          }
        } else {
          folderTreeState.selectedIds.add(nodeId);
        }
        if (!folderTreeState.selectionAnchorId) folderTreeState.selectionAnchorId = anchorId;
      } else if (isCtrl) {
        if (folderTreeState.selectedIds.size === 0) {
          const activeNode = folderNodeRegistry.get(folderTreeState.activeId);
          if (folderTreeState.activeId && folderTreeState.activeId !== nodeId && isFolderNodeMultiSelectable(activeNode)) {
            folderTreeState.selectedIds.add(folderTreeState.activeId);
          }
        }
        if (folderTreeState.selectedIds.has(nodeId)) {
          folderTreeState.selectedIds.delete(nodeId);
        } else {
          folderTreeState.selectedIds.add(nodeId);
        }
        folderTreeState.selectionAnchorId = nodeId;
      }
      if (typeof focusFolderKeyboardRow === 'function') focusFolderKeyboardRow(nodeId);
      syncFolderTreeMultiSelectVisuals();
      return true;
    }

    async function addFolderNodesToBasket(rawNodeIds) {
      const idsList = Array.isArray(rawNodeIds) ? rawNodeIds : [rawNodeIds];
      const uniqueNodeIds = Array.from(new Set(idsList.map(String).filter(Boolean)));
      if (!uniqueNodeIds.length) return 0;
      const collected = [];
      const seenQ = new Set();
      for (const nid of uniqueNodeIds) {
        const node = typeof resolveFolderTreeNode === 'function' ? resolveFolderTreeNode(nid) : folderNodeRegistry.get(nid);
        if (!node || node.type === 'hint' || node.type === 'trash' || node.type === 'section' || node.type === 'action') continue;
        if ((node.type === 'bookchapter' || node.type === 'booksection') && typeof assignTextbookChapters === 'function') {
          assignTextbookChapters();
        }
        const spec = typeof buildFolderNodeFilterSpec === 'function' ? buildFolderNodeFilterSpec(node) : null;
        if (!spec) continue;
        if (typeof ensureFolderNodeQuestionsLoaded === 'function') {
          const loadedOk = await ensureFolderNodeQuestionsLoaded(node, spec);
          if (!loadedOk) return 0;
        }
        if ((node.type === 'bookchapter' || node.type === 'booksection') && typeof assignTextbookChapters === 'function') {
          assignTextbookChapters();
        }
        const qs = typeof resolveFolderNodeQuestions === 'function' ? resolveFolderNodeQuestions(node, spec) : [];
        for (const q of qs) {
          const qid = q && q.id ? String(q.id) : '';
          if (qid && !seenQ.has(qid)) {
            seenQ.add(qid);
            collected.push(qid);
          }
        }
      }
      if (!collected.length) {
        showToast('所选文件夹内暂无已入库题目', 'info');
        return 0;
      }
      let added = 0;
      for (const qid of collected) {
        if (!basketQuestionIds.has(qid)) {
          basketQuestionIds.add(qid);
          added += 1;
        }
      }
      try { localStorage.setItem('qb-basket', JSON.stringify([...basketQuestionIds])); } catch (_) {}
      if (typeof updateBasketBadges === 'function') updateBasketBadges();
      if (typeof applyFilters === 'function') applyFilters({ preserveQuestionPosition: true });
      showToast(
        added > 0
          ? `已加入试题篮：新增 ${added} 道（共 ${collected.length} 道）`
          : `所选 ${collected.length} 道题目已在试题篮中`,
        added > 0 ? 'success' : 'info'
      );
      return added;
    }

    async function openFolderNodesWhiteboard(rawNodeIds) {
      if (typeof isEaglePluginEnabled === 'function' && !isEaglePluginEnabled('tiyouju-whiteboard', true)) {
        showToast('手写白板插件已停用，请在「设置 → 扩展」中开启', 'info');
        return false;
      }
      const nodeIds = Array.from(
        new Set((Array.isArray(rawNodeIds) ? rawNodeIds : [rawNodeIds]).map(String).filter(Boolean))
      );
      if (!nodeIds.length) return false;
      const seenQ = new Set();
      const collected = [];
      for (const nid of nodeIds) {
        const node = (typeof resolveFolderTreeNode === 'function' ? resolveFolderTreeNode(nid) : null)
          || folderNodeRegistry.get(nid);
        if (!node || node.type === 'hint' || node.type === 'trash' || node.type === 'section' || node.type === 'action') {
          continue;
        }
        if ((node.type === 'bookchapter' || node.type === 'booksection') && typeof assignTextbookChapters === 'function') {
          assignTextbookChapters();
        }
        const spec = typeof buildFolderNodeFilterSpec === 'function' ? buildFolderNodeFilterSpec(node) : null;
        if (!spec) continue;
        if (typeof ensureFolderNodeQuestionsLoaded === 'function') {
          const loadedOk = await ensureFolderNodeQuestionsLoaded(node, spec);
          if (!loadedOk) return false;
        }
        if ((node.type === 'bookchapter' || node.type === 'booksection') && typeof assignTextbookChapters === 'function') {
          assignTextbookChapters();
        }
        const qs = typeof resolveFolderNodeQuestions === 'function' ? resolveFolderNodeQuestions(node, spec) : [];
        for (const q of qs) {
          const qid = q && q.id ? String(q.id) : '';
          if (qid && !seenQ.has(qid)) {
            seenQ.add(qid);
            collected.push(qid);
          }
        }
      }
      if (!collected.length) {
        showToast('所选文件夹内暂无可做题的已入库题目', 'info');
        return false;
      }
      if (collected.length === 1) {
        navigateWithReturn(`/whiteboard?qid=${encodeURIComponent(collected[0])}`);
        return true;
      }
      if (collected.length <= 50) {
        navigateWithReturn(`/whiteboard?qids=${collected.map(id => encodeURIComponent(id)).join(',')}`);
        return true;
      }
      try {
        sessionStorage.setItem('tiyouju_wb_pending_queue_v1', JSON.stringify(collected));
        navigateWithReturn(`/whiteboard?qid=${encodeURIComponent(collected[0])}&qqueue=session`);
        return true;
      } catch (_) {
        const subset = collected.slice(0, 50);
        navigateWithReturn(`/whiteboard?qids=${subset.map(id => encodeURIComponent(id)).join(',')}`);
        return true;
      }
    }

    function moveMultipleUnifiedFolderNodes(sourceNodeIds, targetParentRaw) {
      const uniqueNodes = Array.from(new Set((sourceNodeIds || []).map(String).filter(Boolean)));
      if (!uniqueNodes.length) return false;
      const list = readUserFolders();
      const placements = typeof readDocPlacements === 'function' ? readDocPlacements() : {};
      const docs = typeof papersData !== 'undefined' ? papersData : [];
      const ufById = new Map(list.map(x => [String(x.id), x]));

      const rawUfIds = [];
      const rawDocNodes = [];
      uniqueNodes.forEach(nid => {
        if (nid.startsWith('userfolder:')) rawUfIds.push(nid.slice('userfolder:'.length));
        else if (nid.startsWith('paper:') || nid.startsWith('book:')) rawDocNodes.push(nid);
      });

      const ufRoots = typeof dedupeAncestorRoots === 'function'
        ? dedupeAncestorRoots(list, rawUfIds)
        : rawUfIds.map(id => ufById.get(id)).filter(Boolean);
      const movedUfSubtree = new Set();
      ufRoots.forEach(r => collectFolderSubtreeIds(list, r.id).forEach(id => movedUfSubtree.add(id)));
      const movedDocSet = new Set(rawDocNodes);

      const docNodesToMove = rawDocNodes.filter(docNodeId => {
        const docId = docNodeId.slice(docNodeId.indexOf(':') + 1);
        const doc = docs.find(p => String(p.id) === docId);
        if (!doc) return false;
        const mtype = doc.materialType || 'exam';
        const effParent = typeof getEffectiveDocParentId === 'function'
          ? getEffectiveDocParentId(docId, mtype, list, placements)
          : (mtype === 'book' ? 'group:books' : 'group:papers');
        if (movedUfSubtree.has(effParent) || movedDocSet.has(effParent)) return false;
        return true;
      });

      if (!ufRoots.length && !docNodesToMove.length) return false;

      const rawTarget = (targetParentRaw === undefined || targetParentRaw === null) ? '' : String(targetParentRaw).trim();
      let checkParent = null;
      let ufTarget = null;
      let docStoredTarget = null;
      if (!rawTarget || rawTarget === '__root__' || rawTarget === 'root' || rawTarget === 'section:folders') {
        ufTarget = null;
        docStoredTarget = 'section:folders';
        checkParent = 'section:folders';
      } else if (rawTarget === '__default__' || rawTarget === 'default') {
        ufTarget = null;
        docStoredTarget = null;
        checkParent = null;
      } else if (rawTarget === 'group:papers' || rawTarget === 'group:books') {
        ufTarget = rawTarget;
        docStoredTarget = rawTarget;
        checkParent = rawTarget;
      } else if (rawTarget.startsWith('paper:') || rawTarget.startsWith('book:')) {
        ufTarget = rawTarget;
        docStoredTarget = rawTarget;
        checkParent = rawTarget;
      } else {
        const cleanUf = rawTarget.startsWith('userfolder:') ? rawTarget.slice('userfolder:'.length) : rawTarget;
        if (!ufById.has(cleanUf)) return false;
        ufTarget = cleanUf;
        docStoredTarget = cleanUf;
        checkParent = cleanUf;
      }

      if (ufTarget && !isValidUserFolderParent(list, ufTarget)) return false;
      for (const item of ufRoots) {
        if (ufTarget && !isSystemFolderParentId(ufTarget) && isFolderDescendantOrSelf(list, item.id, ufTarget)) {
          showToast('不能将文件夹移动到自身或其子文件夹下', 'warning');
          return false;
        }
        if (!canPlaceFolderUnderParent(list, item.id, ufTarget, false)) {
          showToast(`移动后文件夹总层级将超过 ${MAX_FOLDER_DEPTH} 层上限`, 'warning');
          return false;
        }
      }
      for (const docNodeId of docNodesToMove) {
        const docId = docNodeId.slice(docNodeId.indexOf(':') + 1);
        const doc = docs.find(p => String(p.id) === docId);
        const defaultGroup = (doc && doc.materialType === 'book') ? 'group:books' : 'group:papers';
        const effectiveCheck = rawTarget === '__default__' ? defaultGroup : checkParent;
        if (docStoredTarget && docStoredTarget !== 'section:folders' && isFolderDescendantOrSelf(list, docNodeId, docStoredTarget)) {
          showToast('不能将资料移动到自身或其子文件夹下', 'warning');
          return false;
        }
        if (!canPlaceFolderUnderParent(list, docNodeId, effectiveCheck, false)) {
          showToast(`移动后文件夹总层级将超过 ${MAX_FOLDER_DEPTH} 层上限`, 'warning');
          return false;
        }
      }

      const totalMoved = ufRoots.length + docNodesToMove.length;
      const undoToken = beginFolderUndo(`批量移动 ${totalMoved} 项`);
      let ufChanged = false;
      ufRoots.forEach(item => {
        if ((item.parentId || null) === ufTarget) return;
        item.parentId = ufTarget;
        item.sortOrder = nextSiblingSortOrder(list, ufTarget, item.id);
        ufChanged = true;
      });
      let docChanged = false;
      docNodesToMove.forEach(docNodeId => {
        const docId = docNodeId.slice(docNodeId.indexOf(':') + 1);
        const doc = docs.find(p => String(p.id) === docId);
        const defaultGroup = (doc && doc.materialType === 'book') ? 'group:books' : 'group:papers';
        const resolvedParent = rawTarget === '__default__'
          ? null
          : (docStoredTarget === defaultGroup ? null : docStoredTarget);
        const curParent = (placements[docId] && placements[docId].parentId) || null;
        if (curParent === resolvedParent) return;
        if (resolvedParent === null) {
          delete placements[docId];
        } else {
          const checkKey = resolvedParent;
          placements[docId] = {
            parentId: resolvedParent,
            sortOrder: nextUnifiedSiblingSortOrder(checkKey, docNodeId, list, placements)
          };
        }
        docChanged = true;
      });
      if (!ufChanged && !docChanged) return false;

      if (ufChanged) writeUserFolders(list);
      if (docChanged && typeof writeDocPlacements === 'function') writeDocPlacements(placements);
      commitFolderUndo(undoToken, true);
      folderTreeState.expanded.add('section:folders');
      if (checkParent && checkParent !== 'section:folders') {
        if (isSystemFolderParentId(checkParent)) {
          folderTreeState.expanded.add(checkParent);
          if (checkParent.startsWith('paper:')) folderTreeState.expanded.add('group:papers');
          if (checkParent.startsWith('book:')) folderTreeState.expanded.add('group:books');
        } else {
          folderTreeState.expanded.add('userfolder:' + checkParent);
        }
      }
      writeExpandedFolderNodes();
      clearFolderMultiSelection({ rerender: false });
      renderFolderTree();
      if (typeof renderRightInspector === 'function') renderRightInspector();
      showToast(`已移动 ${totalMoved} 项（Ctrl+Z 撤销）`, 'success');
      return true;
    }

    function moveMultipleCustomSmartFolders(sourceIds, targetParentRaw) {
      const rawIds = Array.from(new Set((sourceIds || []).map(id => {
        const s = String(id || '').trim();
        return s.startsWith('custom:') ? s.slice('custom:'.length) : s;
      }).filter(Boolean)));
      const list = readCustomSmartFolders();
      const roots = typeof dedupeAncestorRoots === 'function'
        ? dedupeAncestorRoots(list, rawIds)
        : rawIds.map(id => list.find(x => x.id === id)).filter(Boolean);
      if (!roots.length) return false;
      const targetParent = targetParentRaw ? String(targetParentRaw).trim() : null;
      if (targetParent && !list.some(x => x.id === targetParent)) return false;
      for (const item of roots) {
        if (targetParent && isFolderDescendantOrSelf(list, item.id, targetParent)) {
          showToast('不能将智能文件夹移动到自身或其子文件夹下', 'warning');
          return false;
        }
        if (!canPlaceFolderUnderParent(list, item.id, targetParent, true)) {
          showToast(`移动后智能文件夹总层级将超过 ${MAX_FOLDER_DEPTH} 层上限`, 'warning');
          return false;
        }
      }
      const undoToken = beginFolderUndo(`批量移动 ${roots.length} 个智能文件夹`);
      let changed = false;
      roots.forEach(item => {
        if ((item.parentId || null) === targetParent) return;
        item.parentId = targetParent;
        item.sortOrder = nextSiblingSortOrder(list, targetParent, item.id);
        changed = true;
      });
      if (!changed) return false;
      writeCustomSmartFolders(list);
      commitFolderUndo(undoToken, true);
      folderTreeState.expanded.add('section:custom');
      if (targetParent) folderTreeState.expanded.add('custom:' + targetParent);
      writeExpandedFolderNodes();
      clearFolderMultiSelection({ rerender: false });
      renderFolderTree();
      showToast(`已移动 ${roots.length} 个智能文件夹（Ctrl+Z 撤销）`, 'success');
      return true;
    }

    function openFolderPickerForMultiMove(rawNodeIds) {
      hideEagleContextMenu();
      const uniqueNodes = Array.from(new Set((rawNodeIds || []).map(String).filter(Boolean)))
        .filter(id => isFolderNodeMultiSelectable(folderNodeRegistry.get(id)));
      if (!uniqueNodes.length) return;
      if (uniqueNodes.length === 1) {
        const nid = uniqueNodes[0];
        if (nid.startsWith('custom:')) openFolderPickerForMove('custom', nid.slice('custom:'.length));
        else if (nid.startsWith('userfolder:')) openFolderPickerForMove('user', nid.slice('userfolder:'.length));
        else openFolderPickerForMove('doc', nid);
        return;
      }
      const allCustom = uniqueNodes.every(id => id.startsWith('custom:'));
      const anyCustom = uniqueNodes.some(id => id.startsWith('custom:'));
      if (anyCustom && !allCustom) {
        showToast('智能文件夹与普通文件夹请分开移动', 'info');
        return;
      }
      const mode = allCustom ? 'move_multi_custom' : 'move_multi_unified';
      const sourceIds = allCustom ? uniqueNodes.map(id => id.slice('custom:'.length)) : uniqueNodes;
      folderPickerState = { mode, questionIds: [], sourceId: sourceIds[0], sourceIds };
      folderPickerSearch = '';
      const searchEl = document.getElementById('folderPickerSearchInput');
      if (searchEl) searchEl.value = '';
      const list = allCustom ? readCustomSmartFolders() : readUserFolders();
      initFolderPickerExpandedState(mode, list, allCustom, [], []);
      const titleEl = document.getElementById('folderPickerTitle');
      const subEl = document.getElementById('folderPickerSubtitle');
      const newBtn = document.getElementById('folderPickerNewBtn');
      if (titleEl) titleEl.innerText = allCustom ? '📦 批量移动智能文件夹' : '📦 批量移动文件夹';
      if (subEl) subEl.innerText = `将所选 ${sourceIds.length} 项移动到：`;
      if (newBtn) newBtn.classList.add('hidden');
      renderFolderPickerTreeList();
      document.getElementById('folderPickerModal')?.classList.remove('hidden');
    }
    const folderNodeRegistry = new Map();
    const folderParentRegistry = new Map();
    const USER_FOLDERS_STORAGE_KEY = 'eagle_user_folders_v1';
    const EAGLE_DOC_FOLDER_OVERRIDES_KEY = 'eagle_doc_folder_overrides_v1';
    const EAGLE_DOC_PLACEMENTS_KEY = 'eagle_doc_placements_v1';
    const EAGLE_CUSTOM_TREE_DOCS_KEY = 'eagle_custom_tree_docs_v1';
    const CUSTOM_SMART_FOLDERS_STORAGE_KEY = 'eagle_custom_smart_folders';
    let folderPickerState = null;

    function folderIconFor(nodeId, hasChildren) {
      return (hasChildren && folderTreeState.expanded.has(nodeId)) ? '📂' : '📁';
    }

    function isActiveSystemFolderParentId(parentId) {
      const pid = String(parentId || '');
      if (pid === 'group:papers' || pid === 'group:books') return true;
      if (pid.startsWith('paper:') || pid.startsWith('book:')) {
        const docId = pid.slice(pid.indexOf(':') + 1);
        // 只要这份资料还在书架且未进回收站（即使刚恢复、published 计数还没刷回来）就算活着；
        // 若资料被整体删除进回收站（entryArchived=true 且无已发布题）则收进「原资料已归档」。
        return papersData.some(p => {
          if (String(p.id) !== docId) return false;
          if (p.folderHidden) return false;
          const isArchivedDoc = p.entryArchived === true || p.archived === true || p.archived === 1;
          return !isArchivedDoc || (p.published || 0) > 0;
        });
      }
      return false;
    }

    function buildQuestionTagIndexMap() {
      const idxMap = new Map();
      for (let i = 0; i < questionsData.length; i++) {
        const q = questionsData[i];
        const tags = q && Array.isArray(q.tags) ? q.tags : [];
        for (const t of tags) {
          if (!t || t.needsReview || !t.id) continue;
          const tid = String(t.id);
          let arr = idxMap.get(tid);
          if (!arr) {
            arr = [];
            idxMap.set(tid, arr);
          }
          arr.push(i);
        }
      }
      return idxMap;
    }

    /** 统计某组标签下「去重后的正式题数」（不含 needsReview；对齐目录 subtree_count）。 */
    function countQuestionsForTagIdSet(tagIds, prebuiltTagIndexMap = null) {
      if (!Array.isArray(tagIds) || !tagIds.length) return 0;
      if (prebuiltTagIndexMap) {
        if (tagIds.length === 1) {
          const hit = prebuiltTagIndexMap.get(String(tagIds[0]));
          return hit ? hit.length : 0;
        }
        const seenIdx = new Set();
        for (const id of tagIds) {
          const list = prebuiltTagIndexMap.get(String(id));
          if (!list) continue;
          for (const idx of list) seenIdx.add(idx);
        }
        return seenIdx.size;
      }
      const set = new Set(tagIds.map(String).filter(Boolean));
      if (!set.size) return 0;
      let n = 0;
      for (const q of questionsData) {
        const tags = q && Array.isArray(q.tags) ? q.tags : [];
        if (tags.some(t => t && !t.needsReview && set.has(String(t.id)))) n += 1;
      }
      return n;
    }

    /** @param {{ includeEmpty?: boolean, tagIndexMap?: Map }} [opts] includeEmpty：主树标签区要显示零题标签，便于建层级 */
    function tagKindLabel(kind) {
      if (kind === 'method') return '解题方法';
      if (kind === 'custom') return '自定义';
      if (kind === 'legacy') return '历史遗留';
      return '知识点';
    }

    function tagGroupIdForKind(kind) {
      if (kind === 'method') return 'group:method';
      if (kind === 'custom') return 'group:custom';
      return 'group:knowledge';
    }

    function isTagGroupNodeId(nodeId) {
      return nodeId === 'group:knowledge' || nodeId === 'group:method' || nodeId === 'group:custom';
    }

    function buildTagTreeNodes(kind, opts) {
      const includeEmpty = !!(opts && opts.includeEmpty);
      const tagIndexMap = (opts && opts.tagIndexMap)
        || (typeof buildQuestionTagIndexMap === 'function' ? buildQuestionTagIndexMap() : null);
      const pool = tagCatalogue.filter(t => t.kind === kind && t.active !== false);
      if (!pool.length) return [];
      const byId = new Map(pool.map(t => [String(t.id), t]));
      const childMap = new Map();
      pool.forEach(t => {
        const parents = (t.parent_ids || []).map(String).filter(pid => byId.has(pid));
        if (!parents.length) {
          if (!childMap.has('__root__')) childMap.set('__root__', []);
          childMap.get('__root__').push(t);
        } else {
          parents.forEach(pid => {
            if (!childMap.has(pid)) childMap.set(pid, []);
            childMap.get(pid).push(t);
          });
        }
      });

      // 先收集每个节点的子孙 id（含自己），计数用去重题数，禁止把子节点 count 相加（多父级会翻倍）
      const descendantCache = new Map();
      const collectDesc = (tagId) => {
        const key = String(tagId);
        if (descendantCache.has(key)) return descendantCache.get(key);
        const out = [key];
        (childMap.get(key) || []).forEach(child => {
          out.push.apply(out, collectDesc(child.id));
        });
        // 同一题挂多个子孙时 id 会重复，后面用 Set 去重
        const uniq = Array.from(new Set(out));
        descendantCache.set(key, uniq);
        return uniq;
      };

      const questionsReady = Array.isArray(questionsData) && questionsData.length > 0;
      const sectionMode = resolveFolderSortMode('section:tags');
      const groupMode = getExplicitFolderSortMode('group:' + kind) || sectionMode;
      const build = (t, parentMode = groupMode) => {
        const tid = String(t.id);
        const tagMode = getExplicitFolderSortMode('tag:' + tid) || parentMode;
        const kids = sortFolderTreeNodes(
          (childMap.get(tid) || []).map(child => build(child, tagMode)).filter(Boolean),
          tagMode
        );
        const descIds = collectDesc(tid);
        // 目录投影 subtree_count = 点选浏览能刷出的题数；题库已加载时再与本机列表对齐取大，避免投影滞后
        const apiCount = Math.max(t.subtree_count || 0, t.count || 0, t.direct_count || 0);
        const liveCount = questionsReady ? countQuestionsForTagIdSet(descIds, tagIndexMap) : 0;
        const count = Math.max(apiCount, liveCount);
        if (!count && !includeEmpty) return null;
        return {
          id: 'tag:' + tid,
          type: 'tag',
          label: t.name,
          icon: kind === 'method' ? '\u{1F9E9}' : '\u{1F3F7}',
          tagId: tid,
          tagKind: kind,
          count,
          // 无 created_at 时时间排序会退回按名称，与文件夹缺时间字段时行为一致
          createdAtMs: 0,
          createdLabel: '',
          children: kids
        };
      };
      return sortFolderTreeNodes(
        (childMap.get('__root__') || []).map(rootTag => build(rootTag, groupMode)).filter(Boolean),
        groupMode
      );
    }

    const knowledgePanelState = {
      mode: 'tree', // tree | freq
      search: '',
      methodsCollapsed: true
    };

    function setKnowledgePanelMode(mode) {
      knowledgePanelState.mode = mode === 'freq' ? 'freq' : 'tree';
      const treeBtn = document.getElementById('knowledgeModeTree');
      const freqBtn = document.getElementById('knowledgeModeFreq');
      if (treeBtn && freqBtn) {
        const isTree = knowledgePanelState.mode === 'tree';
        treeBtn.setAttribute('aria-selected', isTree ? 'true' : 'false');
        freqBtn.setAttribute('aria-selected', isTree ? 'false' : 'true');
        treeBtn.className = isTree
          ? 'px-1.5 py-0.5 rounded text-[10px] font-semibold text-emerald-800 bg-white shadow-xs cursor-pointer'
          : 'px-1.5 py-0.5 rounded text-[10px] font-medium text-slate-500 hover:text-slate-700 cursor-pointer';
        freqBtn.className = !isTree
          ? 'px-1.5 py-0.5 rounded text-[10px] font-semibold text-emerald-800 bg-white shadow-xs cursor-pointer'
          : 'px-1.5 py-0.5 rounded text-[10px] font-medium text-slate-500 hover:text-slate-700 cursor-pointer';
      }
      renderKnowledgePanel();
    }

    function handleKnowledgeSearch(val) {
      knowledgePanelState.search = (val || '').trim().toLowerCase();
      renderKnowledgePanel();
    }

    function toggleKnowledgeMethodsSection() {
      knowledgePanelState.methodsCollapsed = !knowledgePanelState.methodsCollapsed;
      renderKnowledgePanel();
    }

    function registerKnowledgeTagNodes(nodes) {
      const walk = (n) => {
        if (!n) return;
        folderNodeRegistry.set(n.id, n);
        (n.children || []).forEach(walk);
      };
      (nodes || []).forEach(walk);
    }

    function knowledgeNodeMatchesSearch(node, kw) {
      if (!kw) return true;
      if (String(node.label || '').toLowerCase().includes(kw)) return true;
      const tag = tagCatalogue.find(t => t.id === node.tagId);
      if (tag && matchTagByQuery(tag, kw)) return true;
      return (node.children || []).some(c => knowledgeNodeMatchesSearch(c, kw));
    }

    function renderKnowledgeTreeNode(node, depth, kw) {
      if (!knowledgeNodeMatchesSearch(node, kw)) return '';
      folderNodeRegistry.set(node.id, node);
      const hasKids = !!(node.children && node.children.length);
      const isExpanded = kw ? true : folderTreeState.expanded.has(node.id);
      const isActive = folderTreeState.activeId === node.id;
      const safeNodeId = escapeInlineJsArg(node.id);
      const isMethod = node.tagKind === 'method';
      let kidsHtml = '';
      if (hasKids && (isExpanded || kw)) {
        const kidParts = node.children.map(c => renderKnowledgeTreeNode(c, depth + 1, kw)).filter(Boolean);
        if (kidParts.length) {
          kidsHtml = '<div class="ml-2 border-l border-slate-100 pl-0.5 space-y-0.5" data-ftree-kids="' + escapeHtml(node.id) + '">' + kidParts.join('') + '</div>';
        }
      }
      const arrow = hasKids
        ? '<span onclick="event.stopPropagation(); toggleFolderNode(\'' + safeNodeId + '\')" class="w-3 h-3 inline-flex items-center justify-center text-slate-400 hover:text-slate-700 cursor-pointer select-none shrink-0">' + (isExpanded ? '▾' : '▸') + '</span>'
        : '<span class="w-3 inline-block shrink-0"></span>';
      const countCls = isActive
        ? (isMethod ? 'text-violet-700' : 'text-emerald-700')
        : (node.count ? 'text-slate-400' : 'text-slate-300');
      const rowCls = isActive
        ? (isMethod ? 'bg-violet-50 text-violet-900 font-semibold' : 'bg-emerald-50 text-emerald-900 font-semibold')
        : 'text-slate-600 hover:bg-slate-100';
      return '<div id="ftree-' + escapeHtml(node.id) + '" class="flex items-center justify-between rounded-md px-1 py-0.5 transition-colors ' + rowCls + '" style="padding-left:' + (2 + depth * 10) + 'px"' +
        ' oncontextmenu="handleFolderTreeContextMenu(event, \'' + safeNodeId + '\')">' +
        '<div class="flex items-center gap-0.5 min-w-0 cursor-pointer flex-1" onclick="applyFolderNode(\'' + safeNodeId + '\')">' +
        arrow +
        '<span class="text-[10px] shrink-0 opacity-80">' + node.icon + '</span>' +
        '<span class="truncate text-[11px]">' + escapeHtml(node.label) + '</span>' +
        '</div>' +
        '<span class="font-mono text-[10px] shrink-0 ml-1 ' + (kidsHtml ? 'hidden ' : '') + countCls + '">' + (node.count || 0) + '</span>' +
        '</div>' + kidsHtml;
    }

    function renderKnowledgeFreqChips(kind, kw) {
      const pool = tagCatalogue.filter(t => t.kind === kind && t.active !== false);
      const scored = pool.map(t => {
        const count = t.count || t.subtree_count || 0;
        return { tag: t, count, rank: (t.favorite ? 0 : 1) + (count ? 0 : 2) };
      }).filter(item => !kw || matchTagByQuery(item.tag, kw));
      scored.sort((a, b) => {
        if (a.rank !== b.rank) return a.rank - b.rank;
        if (a.count !== b.count) return b.count - a.count;
        return String(a.tag.name || '').localeCompare(String(b.tag.name || ''), 'zh-CN');
      });
      const list = scored.slice(0, kw ? 60 : 36);
      if (!list.length) return '<div class="text-[10px] text-slate-400 px-1 py-1">暂无常用' + (kind === 'method' ? '方法' : '考点') + '</div>';
      const chipTone = kind === 'method'
        ? 'border-violet-200 bg-violet-50 text-violet-800 hover:bg-violet-100'
        : 'border-emerald-200 bg-emerald-50 text-emerald-800 hover:bg-emerald-100';
      const activeTone = kind === 'method'
        ? 'border-violet-400 bg-violet-100 text-violet-950 ring-1 ring-violet-300'
        : 'border-emerald-400 bg-emerald-100 text-emerald-950 ring-1 ring-emerald-300';
      return '<div class="flex flex-wrap gap-1 px-0.5">' + list.map(item => {
        const nodeId = 'tag:' + item.tag.id;
        const isActive = folderTreeState.activeId === nodeId;
        return '<button type="button" onclick="applyFolderNode(\'' + escapeInlineJsArg(nodeId) + '\')" class="inline-flex items-center gap-1 max-w-full px-1.5 py-0.5 rounded-md border text-[10px] font-medium cursor-pointer transition-colors ' +
          (isActive ? activeTone : chipTone) + '" title="' + escapeHtml(item.tag.name) + '">' +
          '<span class="truncate">' + escapeHtml(item.tag.name) + '</span>' +
          '<span class="font-mono opacity-70 shrink-0">' + item.count + '</span>' +
          '</button>';
      }).join('') + '</div>';
    }

    /** 新建标签弹窗：统一替代浏览器原生 prompt，支持知识点 / 解题方法 / 自定义标签。 */
    const tagCreateModalState = {
      open: false,
      parentId: '',
      kind: 'knowledge',
      levels: [],
      mode: 'tree',
      submitting: false
    };

    function setTagCreateModalError(message) {
      const box = document.getElementById('tagCreateError');
      if (!box) return;
      const msg = String(message || '').trim();
      box.textContent = msg;
      box.classList.toggle('hidden', !msg);
    }

    function syncTagCreateModalUi() {
      const st = tagCreateModalState;
      document.querySelectorAll('#tagCreateKindOptions [data-tag-kind]').forEach(btn => {
        const active = btn.dataset.tagKind === st.kind;
        btn.className = 'h-9 rounded-md border px-2 text-xs font-medium cursor-pointer transition-colors '
          + (active ? 'border-emerald-500 bg-emerald-50 text-emerald-800' : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50');
        btn.setAttribute('aria-pressed', active ? 'true' : 'false');
      });
      document.querySelectorAll('#tagCreateLevelField [data-tag-level]').forEach(btn => {
        const active = st.levels.includes(btn.dataset.tagLevel);
        btn.className = 'h-7 rounded-md border px-2.5 text-[11px] font-medium cursor-pointer transition-colors '
          + (active ? 'border-emerald-500 bg-emerald-50 text-emerald-800' : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50');
        btn.setAttribute('aria-pressed', active ? 'true' : 'false');
      });
      const submit = document.getElementById('tagCreateSubmitBtn');
      if (submit) {
        submit.disabled = !!st.submitting;
        submit.textContent = st.submitting ? '正在新建…' : '新建标签';
        submit.classList.toggle('opacity-60', !!st.submitting);
        submit.classList.toggle('cursor-wait', !!st.submitting);
      }
      const input = document.getElementById('tagCreateNameInput');
      if (input) {
        input.disabled = !!st.submitting;
        input.placeholder = st.kind === 'custom' ? '例如：2024年、易错题' : (st.kind === 'method' ? '例如：分类讨论、数形结合' : '例如：函数图像、一次函数');
      }
    }

    function handleTagCreateInputKeydown(event) {
      if (!event) return;
      if (event.key === 'Enter') {
        event.preventDefault();
        submitTagCreateModal();
      } else if (event.key === 'Escape') {
        event.preventDefault();
        closeTagCreateModal();
      }
    }

    function selectTagCreateKind(kind) {
      if (tagCreateModalState.parentId) return;
      if (kind !== 'method' && kind !== 'knowledge' && kind !== 'custom') return;
      tagCreateModalState.kind = kind;
      setTagCreateModalError('');
      syncTagCreateModalUi();
    }

    function toggleTagCreateLevel(level) {
      if (level !== '初中' && level !== '高中') return;
      const levels = tagCreateModalState.levels;
      const idx = levels.indexOf(level);
      if (idx >= 0) levels.splice(idx, 1);
      else levels.push(level);
      syncTagCreateModalUi();
    }

    function closeTagCreateModal() {
      const modal = document.getElementById('tagCreateModal');
      if (modal) modal.classList.add('hidden');
      tagCreateModalState.open = false;
      tagCreateModalState.submitting = false;
      setTagCreateModalError('');
    }

    function openTagCreateModal(opts) {
      hideEagleContextMenu();
      const options = opts || {};
      const parentId = options.parentId ? String(options.parentId) : '';
      const parent = parentId ? tagCatalogue.find(t => String(t.id) === parentId) : null;
      let kind = options.kind ? String(options.kind) : '';
      if (parent) kind = parent.kind;
      if (kind !== 'method' && kind !== 'knowledge' && kind !== 'custom') kind = 'knowledge';
      Object.assign(tagCreateModalState, {
        open: true,
        parentId,
        kind,
        levels: [],
        mode: options.mode === 'tag_manager' ? 'tag_manager' : 'tree',
        submitting: false
      });

      const titleEl = document.getElementById('tagCreateModalTitle');
      const subtitleEl = document.getElementById('tagCreateModalSubtitle');
      const parentHint = document.getElementById('tagCreateParentHint');
      const kindField = document.getElementById('tagCreateKindField');
      if (titleEl) titleEl.textContent = parent ? '新建子标签' : '新建标签';
      if (subtitleEl) subtitleEl.textContent = '名称可以自由填写，例如「2024年」「易错题」';
      if (parentHint) {
        if (parent) {
          parentHint.textContent = '将作为「' + parent.name + '」的子标签 · 类型：' + tagKindLabel(parent.kind);
          parentHint.classList.remove('hidden');
        } else {
          parentHint.textContent = '';
          parentHint.classList.add('hidden');
        }
      }
      if (kindField) kindField.classList.toggle('hidden', !!parent);
      const input = document.getElementById('tagCreateNameInput');
      if (input) input.value = '';
      setTagCreateModalError('');
      syncTagCreateModalUi();
      const modal = document.getElementById('tagCreateModal');
      if (modal) modal.classList.remove('hidden');
      if (input) {
        setTimeout(() => {
          if (input && typeof input.focus === 'function') input.focus();
        }, 30);
      }
    }

    async function submitTagCreateModal() {
      const st = tagCreateModalState;
      if (!st.open || st.submitting) return;
      const input = document.getElementById('tagCreateNameInput');
      const name = ((input && input.value) || '').trim();
      if (!name) {
        setTagCreateModalError('请先填写标签名称');
        if (input) input.focus();
        return;
      }
      const duplicate = tagCatalogue.find(t =>
        t && t.active !== false && String(t.name || '').trim().toLowerCase() === name.toLowerCase()
      );
      if (duplicate) {
        setTagCreateModalError('已有同名标签「' + duplicate.name + '」（位于「' + tagKindLabel(duplicate.kind) + '」分组），请直接使用它或换个名称');
        if (input) input.focus();
        return;
      }
      st.submitting = true;
      setTagCreateModalError('');
      syncTagCreateModalUi();
      const ok = await mutateCatalogue({
        action: 'create_tag',
        name,
        kind: st.kind,
        levels: st.levels.slice(),
        aliases: [],
        description: '',
        color: '',
        parent_ids: st.parentId ? [st.parentId] : [],
        related_method_ids: []
      });
      st.submitting = false;
      if (!ok) {
        if (st.open) {
          setTagCreateModalError('新建失败，请检查名称或稍后重试');
          syncTagCreateModalUi();
        }
        return;
      }
      const createdKind = st.kind;
      const createdParent = st.parentId;
      const createdMode = st.mode;
      closeTagCreateModal();
      folderTreeState.expanded.add('section:tags');
      folderTreeState.expanded.add(tagGroupIdForKind(createdKind));
      if (createdParent) folderTreeState.expanded.add('tag:' + createdParent);
      writeExpandedFolderNodes();
      renderFolderTree();
      if (createdMode === 'tag_manager') {
        modalTagGroupKind = createdKind;
        renderModalTags();
      }
      showToast('已新建标签「' + name + '」', 'success');
    }

    function promptCreateTreeTag(parentId, kindHint) {
      openTagCreateModal({ parentId: parentId || '', kind: kindHint || '', mode: 'tree' });
    }

    async function promptAddParentForTag(tagId) {
      hideEagleContextMenu();
      const tag = tagCatalogue.find(t => String(t.id) === String(tagId));
      if (!tag) { showToast('标签不存在，请刷新后重试', 'error'); return; }
      const name = window.prompt('额外挂到哪个父标签下？（输入完整名称，同类型）', '');
      if (!name || !String(name).trim()) return;
      const parent = tagCatalogue.find(t =>
        t.kind === tag.kind && t.active !== false && String(t.name) === String(name).trim()
      );
      if (!parent) { showToast('找不到同类型父标签「' + String(name).trim() + '」', 'error'); return; }
      if (String(parent.id) === String(tagId)) { showToast('不能把自己设为父级', 'error'); return; }
      if ((tag.parent_ids || []).map(String).includes(String(parent.id))) {
        showToast('已经挂在该父级下', 'info');
        return;
      }
      const ok = await mutateCatalogue({
        action: 'add_parent',
        tag_id: tagId,
        parent_id: parent.id
      });
      if (ok) showToast('已增加父级「' + parent.name + '」（可撤销）', 'success');
    }

    async function confirmDeleteTreeTag(tagId) {
      hideEagleContextMenu();
      const tag = tagCatalogue.find(t => String(t.id) === String(tagId));
      if (!tag) { showToast('标签不存在，请刷新后重试', 'error'); return; }
      try {
        const impactRes = await fetch(
          `${API_BASE}/api/library/tags/impact?action=delete_tag&tag_id=${encodeURIComponent(tagId)}`,
          { headers: { 'X-QB-Request': '1', 'Referer': window.location.href } }
        );
        if (!impactRes.ok) {
          const txt = await impactRes.text();
          showToast(`无法预览删除影响(${impactRes.status})：${txt.slice(0, 120)}`, 'error');
          return;
        }
        const impact = await impactRes.json();
        const qCount = impact.question_count || 0;
        const hCount = impact.historical_count || 0;
        const okConfirm = window.confirm(
          `删除标签「${tag.name}」？\n当前正式题 ${qCount} 道、历史 ${hCount} 道会失去此标签。\n此操作可撤销。`
        );
        if (!okConfirm) return;
        const ok = await mutateCatalogue({
          action: 'delete_tag',
          tag_id: tagId,
          impact_token: impact.token,
          confirmed: true,
          revision: typeof impact.revision === 'number' ? impact.revision : tagCatalogueRevision
        });
        if (ok) showToast('已删除标签「' + tag.name + '」（可撤销）', 'success');
      } catch (e) {
        showToast('删除失败：' + e.message, 'error');
      }
    }

    function isTagDescendantOf(ancestorId, maybeDescendantId) {
      if (!ancestorId || !maybeDescendantId) return false;
      if (String(ancestorId) === String(maybeDescendantId)) return true;
      const byId = new Map(tagCatalogue.map(t => [String(t.id), t]));
      const queue = [String(ancestorId)];
      const visited = new Set();
      while (queue.length) {
        const cur = queue.shift();
        if (visited.has(cur)) continue;
        visited.add(cur);
        const node = byId.get(cur);
        for (const cid of (node && node.child_ids) || []) {
          const id = String(cid);
          if (id === String(maybeDescendantId)) return true;
          queue.push(id);
        }
      }
      return false;
    }

    async function assignTagToQuestions(tagIdOrIds, qids) {
      const rawTagIds = Array.isArray(tagIdOrIds) ? tagIdOrIds : [tagIdOrIds];
      const tagIds = Array.from(new Set(rawTagIds.map(x => String(x || '').trim()).filter(Boolean)));
      const ids = Array.from(new Set((qids || []).map(String))).filter(Boolean);
      if (!tagIds.length || !ids.length) return false;
      const tags = [];
      for (const tid of tagIds) {
        const found = tagCatalogue.find(t => String(t.id) === tid);
        if (!found) { showToast('标签不存在，请刷新后重试', 'error'); return false; }
        tags.push(found);
      }
      const expected = {};
      const missing = [];
      ids.forEach(id => {
        const q = questionsData.find(x => String(x.id) === id);
        if (!q) { missing.push(id); return; }
        expected[id] = typeof q.tagRevision === 'number' ? q.tagRevision : 0;
      });
      if (missing.length) {
        showToast('有题目未加载到前端，请刷新后重试', 'error');
        return false;
      }
      const scopes = {};
      tagIds.forEach(tid => { scopes[tid] = { whole: true }; });
      const payload = {
        publication_ids: ids,
        add: tagIds,
        remove: [],
        scopes,
        expected_revisions: expected,
        request_id: makeRequestId('eagle-tag-drop')
      };
      try {
        const res = await fetch(`${API_BASE}/api/library/tags/assignments/batch`, {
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
          showToast(`贴标失败(${res.status})：${txt.slice(0, 140)}`, 'error');
          return false;
        }
        const data = await res.json().catch(() => ({}));
        recordTagUndo(data, ids);
        const revisions = data.revisions || {};
        const assignmentsByPub = (data.assignments_by_publication && typeof data.assignments_by_publication === 'object')
          ? data.assignments_by_publication
          : null;
        for (const id of ids) {
          const q = questionsData.find(x => String(x.id) === id);
          if (!q) continue;
          if (typeof revisions[id] === 'number') q.tagRevision = revisions[id];
          if (assignmentsByPub && Array.isArray(assignmentsByPub[id])) {
            q.tags = assignmentsByPub[id].filter(a => a && a.tag && a.tag.id).map(a => ({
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
            if (q.tagSuggestion && typeof buildPendingTagSuggestions === 'function') {
              q.aiSuggestedTags = buildPendingTagSuggestions(q.tagSuggestion, q.tags);
            }
            q.detailReadError = '';
            if (typeof serverSearchItems !== 'undefined' && Array.isArray(serverSearchItems)) {
              for (let i = 0; i < serverSearchItems.length; i++) {
                const card = serverSearchItems[i];
                if (card && card !== q && String(card.id) === id) {
                  card.tags = q.tags.slice();
                  card.tagRevision = q.tagRevision;
                  if ('aiSuggestedTags' in q) card.aiSuggestedTags = q.aiSuggestedTags;
                }
              }
            }
          } else {
            await refreshQuestionFromServer(q);
          }
        }
        renderRightInspector();
        applyFilters({ preserveQuestionPosition: true });
        renderFolderTree();
        const labelText = tags.length === 1 ? `「${tags[0].name}」` : tags.map(t => `「${t.name}」`).join('、');
        showToast(`已给 ${ids.length} 道题贴上${labelText}（可撤销）`, 'success');
        if (typeof reloadTagCatalogue === 'function') {
          Promise.resolve(reloadTagCatalogue()).then(() => {
            if (typeof renderFolderTree === 'function') renderFolderTree();
          }).catch(() => {});
        }
        return true;
      } catch (e) {
        showToast('贴标失败：' + e.message, 'error');
        return false;
      }
    }

    async function reparentTagByDrop(tagId, toParentId, addOnly) {
      if (!tagId || !toParentId || String(tagId) === String(toParentId)) return false;
      if (isTagDescendantOf(tagId, toParentId)) {
        showToast('不能把父标签拖进自己的子标签里', 'error');
        return false;
      }
      const tag = tagCatalogue.find(t => String(t.id) === String(tagId));
      const parent = tagCatalogue.find(t => String(t.id) === String(toParentId));
      if (!tag || !parent) { showToast('标签不存在，请刷新后重试', 'error'); return false; }
      if (tag.kind !== parent.kind) {
        showToast('只能挂到同类型标签下（知识点 / 方法）', 'error');
        return false;
      }
      if (addOnly) {
        if ((tag.parent_ids || []).map(String).includes(String(toParentId))) {
          showToast('已经挂在该父级下', 'info');
          return true;
        }
        const ok = await mutateCatalogue({
          action: 'add_parent',
          tag_id: tagId,
          parent_id: toParentId
        });
        if (ok) showToast('已增加父级「' + parent.name + '」（多父级，可撤销）', 'success');
        return ok;
      }
      const parents = (tag.parent_ids || []).map(String);
      if (parents.includes(String(toParentId)) && parents.length === 1) {
        showToast('已在该父级下', 'info');
        return true;
      }
      if (!parents.length) {
        const ok = await mutateCatalogue({
          action: 'set_parents',
          tag_id: tagId,
          parent_ids: [toParentId]
        });
        if (ok) showToast('已挂到「' + parent.name + '」下（可撤销）', 'success');
        return ok;
      }
      const ok = await mutateCatalogue({
        action: 'move_parent',
        tag_id: tagId,
        from_parent_id: parents[0],
        to_parent_id: toParentId
      });
      if (ok) showToast('已改归属到「' + parent.name + '」（可撤销）', 'success');
      return ok;
    }

    /** 统一取出节点/资料的创建时间（毫秒）；缺省时尽量从 id 回填，保证时间排序可用。 */
    const ZH_NUM_DIGITS = {
      '零': 0, '〇': 0, '一': 1, '二': 2, '两': 2, '三': 3, '四': 4,
      '五': 5, '六': 6, '七': 7, '八': 8, '九': 9
    };
    const ZH_NUM_UNITS = { '十': 10, '百': 100, '千': 1000 };

    /**
     * 解析常见中文数字（零至九千九百九十九），无法识别时返回 null
     * @param {string} raw 中文数字串
     * @returns {number|null} 对应整数或 null
     */
    function parseChineseNumeral(raw) {
      const s = String(raw || '').trim();
      if (!s) return null;
      if (s === '零' || s === '〇') return 0;
      const total = 0;
      let section = 0;
      let number = 0;
      let hasAny = false;
      for (let i = 0; i < s.length; i++) {
        const ch = s[i];
        if (Object.prototype.hasOwnProperty.call(ZH_NUM_DIGITS, ch)) {
          number = ZH_NUM_DIGITS[ch];
          hasAny = true;
        } else if (Object.prototype.hasOwnProperty.call(ZH_NUM_UNITS, ch)) {
          const unit = ZH_NUM_UNITS[ch];
          hasAny = true;
          if (number === 0 && unit === 10 && total === 0 && section === 0) {
            // 处理「十」「十一」这类省略「一」的写法
            section += unit;
          } else {
            section += (number || 1) * unit;
            number = 0;
          }
        } else {
          return null;
        }
      }
      if (!hasAny) return null;
      return total + section + number;
    }

    /**
     * 将章节/讲次/题型常见中文序号规整为阿拉伯数字，便于自然排序
     * @param {string} raw 原始标题文本
     * @returns {string} 规整后的比较文本
     */
    /**
     * 中文+数字自然序比较（支持 1 < 2 < 10、1.2 < 1.10、第一讲 < 第二讲 < 第十讲）
     * @param {string} a 标签 A
     * @param {string} b 标签 B
     * @returns {number} 比较结果
     */
    /** 试卷 / 教材 / 自建夹共用同一套排序键（时间 / 名称 / 题量 / 手动）。 */
    function compareFolderTreeNodes(a, b, mode = currentPaperSort) {
      if (mode === 'manual') {
        const ao = Number(a.sortOrder);
        const bo = Number(b.sortOrder);
        const aHas = Number.isFinite(ao);
        const bHas = Number.isFinite(bo);
        if (aHas && bHas && ao !== bo) return ao - bo;
        if (aHas !== bHas) return aHas ? -1 : 1;
        return (a.createdAtMs || 0) - (b.createdAtMs || 0)
          || compareNaturalZhLabels(a.label, b.label);
      }
      if (mode === 'time_desc') {
        return (b.createdAtMs || 0) - (a.createdAtMs || 0)
          || compareNaturalZhLabels(a.label, b.label);
      }
      if (mode === 'time_asc') {
        return (a.createdAtMs || 0) - (b.createdAtMs || 0)
          || compareNaturalZhLabels(a.label, b.label);
      }
      if (mode === 'count_desc') {
        return (b.count || 0) - (a.count || 0)
          || compareNaturalZhLabels(a.label, b.label);
      }
      return compareNaturalZhLabels(a.label, b.label)
        || (b.createdAtMs || 0) - (a.createdAtMs || 0);
    }

    function sortFolderTreeNodes(nodes, mode = currentPaperSort) {
      const list = Array.isArray(nodes) ? nodes.slice() : [];
      list.sort((a, b) => compareFolderTreeNodes(a, b, mode));
      return list;
    }

    function buildPaperTreeNodes(inheritedMode = null, opts = null) {
      const preloaded = opts && opts._preloaded;
      const includeAll = !!(opts && opts.includeAllPapers);
      const targetParent = (opts && opts.targetParent) ? String(opts.targetParent) : 'group:papers';
      const list = (preloaded && preloaded.docsByEffectiveParent && !includeAll)
        ? (preloaded.docsByEffectiveParent.get(targetParent) || []).filter(p => (p.materialType || 'exam') !== 'book')
        : papersData.filter(p => !p.folderHidden && (p.published || 0) > 0 && (p.materialType || 'exam') !== 'book');
      if (!list.length) return [];
      const overrides = (preloaded && preloaded.overrides)
        || (typeof readDocFolderOverridesCached === 'function' ? readDocFolderOverridesCached() : readDocFolderOverrides());
      const foldersList = (preloaded && preloaded.foldersList)
        || (typeof readUserFoldersCached === 'function' ? readUserFoldersCached() : readUserFolders());
      const placements = (preloaded && preloaded.placements)
        || (typeof readDocPlacements === 'function' ? readDocPlacements({ _cached: true }) : {});
      const preloadedCtx = (preloaded && preloaded.foldersList === foldersList && preloaded.overrides === overrides)
        ? preloaded
        : Object.assign({}, preloaded || {}, { overrides, foldersList, placements });
      const papersMode = inheritedMode || resolveFolderSortMode('group:papers', resolveFolderSortMode('section:folders'));
      const nodes = [];
      list.forEach(p => {
        if (!includeAll && !(preloaded && preloaded.docsByEffectiveParent) && typeof getEffectiveDocParentId === 'function') {
          const eff = getEffectiveDocParentId(p.id, 'exam', foldersList, placements);
          if (eff !== targetParent) return;
        }
        const nodeId = 'paper:' + p.id;
        const paperMode = getExplicitFolderSortMode(nodeId) || papersMode;
        const attached = buildUserFolderTreeNodesForParent(nodeId, paperMode, preloadedCtx);
        const childDocs = typeof buildPlacedDocTreeNodesForParent === 'function'
          ? buildPlacedDocTreeNodesForParent(nodeId, paperMode, Object.assign({}, preloadedCtx, { chaptersAssigned: !!(preloaded && preloaded.chaptersAssigned) }))
          : [];
        const children = sortFolderTreeNodes(attached.concat(childDocs), paperMode);
        const docSet = collectDocFolderQuestionIds(p.id, overrides, foldersList, null, preloadedCtx);
        const ov = overrides[String(p.id)] || { added: [], removed: [] };
        const delta = (Array.isArray(ov.added) ? ov.added.length : 0) - (Array.isArray(ov.removed) ? ov.removed.length : 0);
        const adjustedPublished = Math.max(0, Number(p.published || 0) + delta);
        const count = Math.max(adjustedPublished, docSet.size);
        const latestPubMs = p && p.latestPublishedAt ? Date.parse(p.latestPublishedAt) : 0;
        const createdAtMs = Math.max(folderCreatedAtMs(p), Number.isFinite(latestPubMs) ? latestPubMs : 0);
        const placement = placements[String(p.id)];
        const sortRaw = placement ? Number(placement.sortOrder) : NaN;
        nodes.push({
          id: nodeId,
          type: 'paper',
          label: p.name,
          icon: folderIconFor(nodeId, children.length > 0),
          paperId: p.id,
          count,
          createdAtMs,
          createdLabel: formatFolderCreatedLabel(createdAtMs),
          sortOrder: Number.isFinite(sortRaw) ? sortRaw : undefined,
          children
        });
      });
      return sortFolderTreeNodes(nodes, papersMode);
    }

    // ================= 通用嵌套树辅助（循环检测 / 子树收集） =================
    const MAX_FOLDER_DEPTH = 8;

    function readDocPlacements(opts) {
      try {
        const key = (typeof EAGLE_DOC_PLACEMENTS_KEY === 'string') ? EAGLE_DOC_PLACEMENTS_KEY : 'eagle_doc_placements_v1';
        const raw = localStorage.getItem(key) || '';
        const cache = readDocPlacements._cache || (readDocPlacements._cache = { raw: null, value: null });
        let out = (cache.raw === raw && cache.value) ? cache.value : null;
        if (!out) {
          const obj = raw ? JSON.parse(raw) : {};
          out = {};
          if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
            Object.keys(obj).forEach(k => {
              const entry = obj[k];
              if (!entry || typeof entry !== 'object') return;
              let pid = entry.parentId ? String(entry.parentId).trim() : null;
              if (pid && pid.startsWith('userfolder:')) pid = pid.slice('userfolder:'.length) || null;
              if (pid === '__root__' || pid === 'root') pid = 'section:folders';
              if (pid === 'default' || pid === '') pid = null;
              const sortRaw = Number(entry.sortOrder);
              const cleaned = { parentId: pid };
              if (Number.isFinite(sortRaw)) cleaned.sortOrder = sortRaw;
              if (cleaned.parentId !== null || Number.isFinite(cleaned.sortOrder)) {
                out[String(k)] = cleaned;
              }
            });
          }
          cache.raw = raw;
          cache.value = out;
        }
        if (opts && opts._cached === true) return out;
        const copy = {};
        Object.keys(out).forEach(k => { copy[k] = { ...out[k] }; });
        return copy;
      } catch (e) { return {}; }
    }

    function writeDocPlacements(mapObj) {
      try {
        const key = (typeof EAGLE_DOC_PLACEMENTS_KEY === 'string') ? EAGLE_DOC_PLACEMENTS_KEY : 'eagle_doc_placements_v1';
        localStorage.setItem(key, JSON.stringify(mapObj || {}));
      } catch (e) {}
      if (typeof readDocPlacements === 'function') readDocPlacements._cache = null;
      if (typeof scheduleFoldersSync === 'function') scheduleFoldersSync();
    }

    function readCustomTreeDocs(opts) {
      try {
        const key = (typeof EAGLE_CUSTOM_TREE_DOCS_KEY === 'string') ? EAGLE_CUSTOM_TREE_DOCS_KEY : 'eagle_custom_tree_docs_v1';
        const raw = localStorage.getItem(key) || '';
        const cache = readCustomTreeDocs._cache || (readCustomTreeDocs._cache = { raw: null, value: null, set: null });
        if (cache.raw !== raw || !cache.value) {
          const arr = raw ? JSON.parse(raw) : [];
          cache.value = Array.isArray(arr)
            ? Array.from(new Set(arr.map(x => String(x || '').trim()).filter(Boolean)))
            : [];
          cache.set = new Set(cache.value);
          cache.raw = raw;
        }
        if (opts && opts._asSet === true) return cache.set;
        if (opts && opts._cached === true) return cache.value;
        return cache.value.slice();
      } catch (e) { return (opts && opts._asSet === true) ? new Set() : []; }
    }

    function writeCustomTreeDocs(list) {
      try {
        const key = (typeof EAGLE_CUSTOM_TREE_DOCS_KEY === 'string') ? EAGLE_CUSTOM_TREE_DOCS_KEY : 'eagle_custom_tree_docs_v1';
        const clean = Array.from(new Set((list || []).map(x => String(x || '').trim()).filter(Boolean)));
        localStorage.setItem(key, JSON.stringify(clean));
      } catch (e) {}
      if (typeof readCustomTreeDocs === 'function') readCustomTreeDocs._cache = null;
      if (typeof scheduleFoldersSync === 'function') scheduleFoldersSync();
    }

    function toggleDocCustomTree(docId) {
      if (!docId) return false;
      const key = String(docId);
      const list = readCustomTreeDocs();
      const currently = list.includes(key);
      const doc = (typeof papersData !== 'undefined' ? papersData : []).find(p => String(p.id) === key);
      const label = doc ? doc.name : key;
      const undoToken = beginFolderUndo((currently ? '恢复自动章节目录：' : '启用自定义自由目录：') + label);
      const next = currently ? list.filter(x => x !== key) : list.concat([key]);
      writeCustomTreeDocs(next);
      commitFolderUndo(undoToken, true);
      if (typeof renderFolderTree === 'function') renderFolderTree();
      if (typeof renderRightInspector === 'function') renderRightInspector();
      if (typeof showToast === 'function') {
        showToast(
          currently
            ? `已为「${label}」恢复自动章节目录（Ctrl+Z 撤销）`
            : `已为「${label}」启用自定义自由目录（Ctrl+Z 撤销）`,
          'success'
        );
      }
      return !currently;
    }

    function canonicalDocNodeParentId(parentId, preloadedDocs, preloadedFolders, preloadedPlacements) {
      const pid = (parentId === undefined || parentId === null) ? '' : String(parentId).trim();
      if (!pid.startsWith('paper:') && !pid.startsWith('book:')) return pid;
      const docId = pid.slice(pid.indexOf(':') + 1);
      if (!docId) return pid;
      const docs = preloadedDocs || (typeof papersData !== 'undefined' ? papersData : []);
      const doc = docs.find(p => String(p.id) === docId);
      if (!doc) return pid;
      const prefix = (doc.materialType || 'exam') === 'book' ? 'book:' : 'paper:';
      return prefix + docId;
    }

    function getEffectiveDocParentId(docId, materialType, preloadedFolders, preloadedPlacements) {
      const defaultParent = (materialType === 'book') ? 'group:books' : 'group:papers';
      if (!docId) return defaultParent;
      const placements = preloadedPlacements || readDocPlacements();
      const entry = placements[String(docId)];
      const rawPid = entry && entry.parentId ? String(entry.parentId).trim() : '';
      if (!rawPid) return defaultParent;
      if (rawPid === '__root__' || rawPid === 'root' || rawPid === 'section:folders') return 'section:folders';
      // 分组 id 只信任与当前资料类型匹配的那个：教材互转后旧 placement 里可能还留着
      // group:papers，之前直接返回旧分组会导致教材树找不到它（“拖一下就消失”）。
      if (rawPid === 'group:papers' || rawPid === 'group:books') return defaultParent;
      const cleanUf = rawPid.startsWith('userfolder:') ? rawPid.slice('userfolder:'.length) : rawPid;
      const folders = preloadedFolders || (typeof readUserFolders === 'function' ? readUserFolders() : []);
      if (folders.some(f => String(f.id) === cleanUf)) return cleanUf;
      if (rawPid.startsWith('paper:') || rawPid.startsWith('book:')) {
        const targetDocId = rawPid.slice(rawPid.indexOf(':') + 1);
        if (targetDocId && targetDocId !== String(docId)) {
          const docs = typeof papersData !== 'undefined' ? papersData : [];
          const targetDoc = docs.find(p => String(p.id) === targetDocId && !p.folderHidden && (p.published || 0) > 0);
          if (targetDoc) return ((targetDoc.materialType || 'exam') === 'book' ? 'book:' : 'paper:') + targetDoc.id;
        }
      }
      return defaultParent;
    }

    /**
     * 判断 targetParentId 是否等于 sourceId 或位于 sourceId 的子孙分支中（防止移动成环）
     */
    function isFolderDescendantOrSelf(list, sourceId, targetParentId) {
      if (!sourceId || !targetParentId) return false;
      if (sourceId === targetParentId) return true;
      const byId = new Map((list || []).map(x => [x.id, x]));
      const placements = typeof readDocPlacements === 'function' ? readDocPlacements() : null;
      const docs = typeof papersData !== 'undefined' ? papersData : [];
      const visited = new Set();
      let cursor = targetParentId;
      while (cursor && !visited.has(cursor)) {
        if (cursor === sourceId) return true;
        // 同一份资料的 paper: 与 book: 前缀在互转后会变化，按 docId 等价比较，避免漏判成环。
        if (typeof cursor === 'string' && typeof sourceId === 'string'
          && (cursor.startsWith('paper:') || cursor.startsWith('book:'))
          && (sourceId.startsWith('paper:') || sourceId.startsWith('book:'))
          && cursor.slice(cursor.indexOf(':') + 1) === sourceId.slice(sourceId.indexOf(':') + 1)) {
          return true;
        }
        visited.add(cursor);
        if (typeof cursor === 'string' && (cursor.startsWith('paper:') || cursor.startsWith('book:'))) {
          if (typeof getEffectiveDocParentId === 'function' && placements) {
            const docId = cursor.slice(cursor.indexOf(':') + 1);
            const doc = docs.find(p => String(p.id) === docId);
            const mtype = doc ? (doc.materialType || 'exam') : (cursor.startsWith('book:') ? 'book' : 'exam');
            cursor = getEffectiveDocParentId(docId, mtype, list, placements);
            continue;
          }
          break;
        }
        if (cursor === 'section:folders' || cursor === 'group:papers' || cursor === 'group:books') {
          break;
        }
        const node = byId.get(cursor);
        cursor = node ? (node.parentId || null) : null;
      }
      return false;
    }

    /**
     * 计算指定节点在文件夹树中的所在层级（0 表示顶层分段根，1..8 对应第 1..8 层）
     * @param {string|null} parentId 父节点 ID 或前缀树节点 ID
     * @param {Array} [list] 可选文件夹数组
     * @param {boolean} [isCustom=false] 是否为智能文件夹树
     * @returns {number} 当前节点所在层数（0..8+）
     */
    function getFolderParentDepth(parentId, list, isCustom = false) {
      if (!parentId || parentId === '__root__' || parentId === 'section:folders' || parentId === 'section:custom') {
        return 0;
      }
      let rawId = String(parentId);
      if (rawId.startsWith('userfolder:')) rawId = rawId.slice('userfolder:'.length);
      else if (rawId.startsWith('custom:')) rawId = rawId.slice('custom:'.length);

      if (!isCustom) {
        if (rawId === 'group:papers' || rawId === 'group:books') return 1;
        if (rawId.startsWith('bookchap:')) return 3;
        if (rawId.startsWith('booksec:')) return 4;
      }

      const items = list || (isCustom ? readCustomSmartFolders() : readUserFolders());
      const byId = new Map(items.map(x => [x.id, x]));
      const placements = (!isCustom && typeof readDocPlacements === 'function') ? readDocPlacements() : null;
      const docs = (!isCustom && typeof papersData !== 'undefined') ? papersData : [];
      let depth = 0;
      let curId = rawId;
      const visited = new Set();
      while (curId && !visited.has(curId)) {
        visited.add(curId);
        if (!isCustom) {
          if (curId === 'section:folders') return depth;
          if (curId === 'group:papers' || curId === 'group:books') return depth + 1;
          if (curId.startsWith('bookchap:')) return depth + 3;
          if (curId.startsWith('booksec:')) return depth + 4;
          if (curId.startsWith('paper:') || curId.startsWith('book:')) {
            depth += 1;
            if (typeof getEffectiveDocParentId === 'function' && placements) {
              const docId = curId.slice(curId.indexOf(':') + 1);
              const doc = docs.find(p => String(p.id) === docId);
              const mtype = doc ? (doc.materialType || 'exam') : (curId.startsWith('book:') ? 'book' : 'exam');
              curId = getEffectiveDocParentId(docId, mtype, items, placements);
              continue;
            }
            return depth + 1;
          }
        }
        const item = byId.get(curId);
        if (!item) break;
        depth += 1;
        curId = item.parentId || null;
      }
      return depth;
    }

    /**
     * 计算指定文件夹子树的最大高度（叶节点自身为 1）
     * @param {Array} list 文件夹数组
     * @param {string} folderId 文件夹 ID（或 paper:/book: 节点 ID）
     * @param {boolean} [isCustom=false] 是否为智能文件夹树
     * @returns {number} 子树高度（>= 1）
     */
    function getFolderSubtreeHeight(list, folderId, isCustom = false) {
      if (!folderId) return 0;
      const childrenByParent = new Map();
      (list || []).forEach(item => {
        const pid = item.parentId || null;
        if (!childrenByParent.has(pid)) childrenByParent.set(pid, []);
        childrenByParent.get(pid).push(item.id);
      });
      if (!isCustom && typeof getEffectiveDocParentId === 'function' && typeof papersData !== 'undefined') {
        const placements = typeof readDocPlacements === 'function' ? readDocPlacements() : {};
        papersData.forEach(p => {
          if (!p || p.folderHidden || (p.published || 0) <= 0) return;
          const mtype = p.materialType || 'exam';
          const eff = getEffectiveDocParentId(p.id, mtype, list, placements);
          const docNodeId = (mtype === 'book' ? 'book:' : 'paper:') + p.id;
          if (!childrenByParent.has(eff)) childrenByParent.set(eff, []);
          childrenByParent.get(eff).push(docNodeId);
        });
      }
      const visited = new Set();
      const walk = (id) => {
        if (!id || visited.has(id)) return 0;
        visited.add(id);
        const kids = childrenByParent.get(id) || [];
        let maxChild = 0;
        kids.forEach(kid => {
          maxChild = Math.max(maxChild, walk(kid));
        });
        return 1 + maxChild;
      };
      return Math.max(1, walk(folderId));
    }

    /**
     * 判断新建或移动后的文件夹树深度是否仍在 MAX_FOLDER_DEPTH (8 层) 以内
     * @param {Array} list 文件夹数组
     * @param {string|null} folderId 待移动文件夹 ID；为 null 时按新建 1 个子夹计算
     * @param {string|null} targetParentId 目标父节点 ID
     * @param {boolean} [isCustom=false] 是否为智能文件夹
     * @returns {boolean} 是否符合 8 层上限
     */
    function canPlaceFolderUnderParent(list, folderId, targetParentId, isCustom = false) {
      const parentDepth = getFolderParentDepth(targetParentId, list, isCustom);
      const subtreeHeight = folderId ? getFolderSubtreeHeight(list, folderId, isCustom) : 1;
      return parentDepth + subtreeHeight <= MAX_FOLDER_DEPTH;
    }

    /**
     * 查找自定义文件夹最顶层所挂载的系统父节点 ID（如 paper:<id> / book:<id> / group:papers / group:books）
     * @param {string} folderId 自定义文件夹 ID
     * @param {Array} [preloadedList] 可选预加载数组
     * @returns {string|null} 挂载的系统节点 ID 或 null
     */
    /**
     * 获取自定义文件夹的完整层级路径（供右栏悬停 tooltip 展示）
     * @param {string} folderId 自定义文件夹 ID
     * @param {Array} [preloadedList] 可选预加载数组
     * @returns {string} 用 " / " 拼接的完整路径
     */
    function getUserFolderFullPath(folderId, preloadedList) {
      const list = preloadedList || readUserFolders();
      const byId = new Map(list.map(x => [x.id, x]));
      const placements = typeof readDocPlacements === 'function' ? readDocPlacements() : null;
      const docs = typeof papersData !== 'undefined' ? papersData : [];
      const names = [];
      let curId = folderId;
      let topSystemId = null;
      const visited = new Set();
      while (curId && !visited.has(curId)) {
        visited.add(curId);
        if (curId === 'section:folders') break;
        if (curId === 'group:papers' || curId === 'group:books') {
          topSystemId = curId;
          break;
        }
        if (curId.startsWith('paper:') || curId.startsWith('book:')) {
          const docId = curId.slice(curId.indexOf(':') + 1);
          const doc = docs.find(p => String(p.id) === String(docId));
          const isBook = curId.startsWith('book:');
          const docLabel = doc
            ? (isBook ? parseTextbookTitle(doc.name || doc.filename).label : doc.name)
            : docId;
          if (typeof getEffectiveDocParentId === 'function' && placements) {
            const effParent = getEffectiveDocParentId(docId, isBook ? 'book' : 'exam', list, placements);
            if (effParent === 'group:papers' || effParent === 'group:books') {
              names.unshift(docLabel);
              topSystemId = effParent;
              break;
            }
            names.unshift(docLabel);
            curId = effParent;
            continue;
          }
          topSystemId = curId;
          break;
        }
        const item = byId.get(curId);
        if (!item) break;
        names.unshift(item.name);
        curId = item.parentId || null;
      }
      let prefix = ['文件夹'];
      if (topSystemId === 'group:papers') {
        prefix = ['试卷'];
      } else if (topSystemId === 'group:books') {
        prefix = ['教材版本'];
      } else if (topSystemId && topSystemId.startsWith('paper:')) {
        const docId = topSystemId.slice('paper:'.length);
        const doc = docs.find(p => String(p.id) === String(docId));
        prefix = ['试卷', doc ? doc.name : docId];
      } else if (topSystemId && topSystemId.startsWith('book:')) {
        const docId = topSystemId.slice('book:'.length);
        const doc = docs.find(p => String(p.id) === String(docId));
        const bookLabel = doc ? parseTextbookTitle(doc.name || doc.filename).label : docId;
        prefix = ['教材版本', bookLabel];
      }
      return prefix.concat(names).join(' / ');
    }

    /**
     * 收集指定节点及其全部子孙节点的 ID 集合
     */
    // ================= 试卷 / 教材文件夹增删映射与我的文件夹统一操作 =================
    function readDocFolderOverrides(opts) {
      try {
        const key = (typeof EAGLE_DOC_FOLDER_OVERRIDES_KEY === 'string')
          ? EAGLE_DOC_FOLDER_OVERRIDES_KEY
          : 'eagle_doc_folder_overrides_v1';
        const raw = localStorage.getItem(key) || '';
        const cache = readDocFolderOverrides._cache || (readDocFolderOverrides._cache = { raw: null, value: null });
        let out = (cache.raw === raw && cache.value) ? cache.value : null;
        if (!out) {
          const obj = raw ? JSON.parse(raw) : {};
          out = {};
          if (obj && typeof obj === 'object') {
            Object.keys(obj).forEach(k => {
              const entry = obj[k];
              if (entry && typeof entry === 'object') {
                const cleanedSections = {};
                if (entry.sections && typeof entry.sections === 'object') {
                  Object.keys(entry.sections).forEach(qid => {
                    const meta = entry.sections[qid];
                    if (meta && typeof meta === 'object') {
                      cleanedSections[String(qid)] = { ...meta };
                    }
                  });
                }
                const added = Array.isArray(entry.added) ? Array.from(new Set(entry.added.map(String))) : [];
                const removed = Array.isArray(entry.removed) ? Array.from(new Set(entry.removed.map(String))) : [];
                const item = {
                  added,
                  removed,
                  _addedSet: new Set(added),
                  _removedSet: new Set(removed)
                };
                if (Object.keys(cleanedSections).length) {
                  item.sections = cleanedSections;
                }
                out[String(k)] = item;
              }
            });
          }
          cache.raw = raw;
          cache.value = out;
        }
        if (opts && opts._cached === true) return out;
        const copyMap = {};
        Object.keys(out).forEach(k => {
          const e = out[k];
          const copy = { added: e.added.slice(), removed: e.removed.slice() };
          if (e.sections) {
            copy.sections = {};
            Object.keys(e.sections).forEach(qid => { copy.sections[qid] = { ...e.sections[qid] }; });
          }
          copyMap[k] = copy;
        });
        return copyMap;
      } catch (e) { return {}; }
    }

    function writeDocFolderOverrides(mapObj) {
      try { localStorage.setItem(EAGLE_DOC_FOLDER_OVERRIDES_KEY, JSON.stringify(mapObj || {})); } catch (e) {}
      if (typeof readDocFolderOverrides === 'function') readDocFolderOverrides._cache = null;
      if (typeof scheduleFoldersSync === 'function') scheduleFoldersSync();
    }

    // ================= 文件夹整理撤销 / 重做（Ctrl+Z / Ctrl+Y） =================
    // Eagle 前端走 localStorage + sync，后端 sync 不记 history，所以本机自建检查点。
    const FOLDER_UNDO_LIMIT = 40;
    const folderOrganizeUndoStack = [];
    let folderOrganizeRedoStack = [];
    let _suppressFolderUndoCapture = false;

    function snapshotFolderWorkspace() {
      return {
        user_folders: cloneFolderJson(typeof readUserFolders === 'function' ? readUserFolders() : []),
        doc_overrides: cloneFolderJson(typeof readDocFolderOverrides === 'function' ? readDocFolderOverrides() : {}),
        doc_placements: cloneFolderJson(typeof readDocPlacements === 'function' ? readDocPlacements() : {}),
        custom_tree_docs: cloneFolderJson(typeof readCustomTreeDocs === 'function' ? readCustomTreeDocs() : []),
        smart_folders: cloneFolderJson(typeof readCustomSmartFolders === 'function' ? readCustomSmartFolders() : []),
        sort_modes: cloneFolderJson(typeof readFolderSortModes === 'function' ? readFolderSortModes() : {}),
        paper_sort_mode: currentPaperSort || 'time_desc',
        trash: cloneFolderJson(typeof readLocalTrash === 'function' ? readLocalTrash() : { folders: [], smartFolders: [], questions: [] })
      };
    }

    function beginFolderUndo(label) {
      if (_suppressFolderUndoCapture) return null;
      return {
        label: String(label || '整理操作'),
        before: snapshotFolderWorkspace(),
        at: Date.now()
      };
    }

    function commitFolderUndo(token, changed) {
      if (_suppressFolderUndoCapture || !token || !changed) return;
      folderOrganizeUndoStack.push(token);
      if (folderOrganizeUndoStack.length > FOLDER_UNDO_LIMIT) {
        folderOrganizeUndoStack.splice(0, folderOrganizeUndoStack.length - FOLDER_UNDO_LIMIT);
      }
      folderOrganizeRedoStack = [];
    }

    function restoreFolderWorkspace(snap) {
      if (!snap || typeof snap !== 'object') return false;
      _suppressFolderUndoCapture = true;
      const prevSyncSuppress = _suppressFoldersSync;
      _suppressFoldersSync = true;
      try {
        if (typeof writeUserFolders === 'function') writeUserFolders(cloneFolderJson(snap.user_folders || []));
        if (typeof writeCustomSmartFolders === 'function') writeCustomSmartFolders(cloneFolderJson(snap.smart_folders || []));
        if (typeof writeDocFolderOverrides === 'function') writeDocFolderOverrides(cloneFolderJson(snap.doc_overrides || {}));
        if (typeof writeDocPlacements === 'function' && snap.doc_placements) writeDocPlacements(cloneFolderJson(snap.doc_placements));
        if (typeof writeCustomTreeDocs === 'function' && Array.isArray(snap.custom_tree_docs)) writeCustomTreeDocs(cloneFolderJson(snap.custom_tree_docs));
        if (typeof writeLocalTrash === 'function' && snap.trash) writeLocalTrash(cloneFolderJson(snap.trash));
        folderSortModes = cloneFolderJson(snap.sort_modes || {});
        try { localStorage.setItem(FOLDER_SORT_MODES_STORAGE_KEY, JSON.stringify(folderSortModes)); } catch (e) {}
        currentPaperSort = (snap.paper_sort_mode && VALID_FOLDER_SORT_MODES.has(snap.paper_sort_mode))
          ? snap.paper_sort_mode
          : 'time_desc';
        try { localStorage.setItem('paper_sort_mode', currentPaperSort); } catch (e) {}
      } finally {
        _suppressFoldersSync = prevSyncSuppress;
        _suppressFolderUndoCapture = false;
      }
      if (typeof scheduleFoldersSync === 'function') scheduleFoldersSync();
      // 撤销或重做智能文件夹新建/编辑/重命名后，必须同步刷新当前激活智能夹的 filterState 与顶栏芯片。
      const activeTreeId = (typeof folderTreeState !== 'undefined' && folderTreeState) ? String(folderTreeState.activeId || '') : '';
      const inCustomView = activeTreeId.startsWith('custom:') || (typeof filterState !== 'undefined' && filterState && filterState.folderType === 'custom');
      if (inCustomView && typeof readCustomSmartFolders === 'function') {
        const cid = activeTreeId.startsWith('custom:') ? activeTreeId.slice('custom:'.length) : '';
        const stillExists = cid ? readCustomSmartFolders().some(x => x && String(x.id) === cid) : false;
        if (stillExists && typeof applyCustomSmartFolder === 'function') {
          applyCustomSmartFolder(cid, true);
          if (typeof sortAndRenderPapers === 'function') sortAndRenderPapers(currentPaperSort);
          if (typeof renderRightInspector === 'function') renderRightInspector();
          return true;
        }
        if (typeof folderTreeState !== 'undefined' && folderTreeState) folderTreeState.activeId = 'all';
        if (typeof filterState !== 'undefined' && filterState) {
          filterState.folderType = 'all';
          filterState.smartFilter = '';
          filterState.recentWindow = '';
          filterState.recentOnlyOneNote = false;
          filterState.paperId = '';
          filterState.paperName = '';
          filterState.userFolderId = '';
          filterState.folderPaperIds = [];
          filterState.folderTagIds = [];
          filterState.folderSections = [];
        }
        if (typeof clearCustomSmartFolderCriteria === 'function') clearCustomSmartFolderCriteria();
      }
      if (typeof renderFolderTree === 'function') renderFolderTree();
      if (typeof renderInlineActiveChips === 'function') renderInlineActiveChips();
      if (typeof sortAndRenderPapers === 'function') sortAndRenderPapers(currentPaperSort);
      if (typeof renderRightInspector === 'function') renderRightInspector();
      if (typeof applyFilters === 'function') applyFilters({ preserveQuestionPosition: true });
      return true;
    }

    function recordTagUndo(data, ids) {
      if (!data.operation_id) return;
      commitFolderUndo({ label: '修改题目标签', undo: async () => {
        await eagleApiPost('/api/library/tags/undo', { operation_id: data.operation_id }, '撤销标签失败');
        for (const id of ids) {
          const q = questionsData.find(item => item.id === id);
          if (q) await refreshQuestionFromServer(q);
        }
        await reloadTagCatalogue();
        renderRightInspector();
        applyFilters({ preserveQuestionPosition: true });
        renderFolderTree();
      } }, true);
    }

    async function undoServerAction(entry) {
      if (entry.busy) return false;
      entry.busy = true;
      try {
        await entry.undo();
        const index = folderOrganizeUndoStack.indexOf(entry);
        if (index >= 0) folderOrganizeUndoStack.splice(index, 1);
        showToast('已撤销：' + entry.label, 'success');
        return true;
      } catch (error) {
        showToast(error.message || '撤销失败', 'error');
        return false;
      } finally {
        entry.busy = false;
      }
    }

    function undoLastFolderOrganizeAction() {
      const latest = folderOrganizeUndoStack[folderOrganizeUndoStack.length - 1];
      if (latest?.undo) return undoServerAction(latest);
      const entry = folderOrganizeUndoStack.pop();
      if (!entry) {
        showToast('没有可撤销的整理操作', 'info');
        return false;
      }
      const current = snapshotFolderWorkspace();
      folderOrganizeRedoStack.push({ label: entry.label, before: current, at: Date.now() });
      restoreFolderWorkspace(entry.before);
      showToast('已撤销：' + entry.label, 'success');
      return true;
    }

    function redoLastFolderOrganizeAction() {
      const entry = folderOrganizeRedoStack.pop();
      if (!entry) {
        showToast('没有可重做的整理操作', 'info');
        return false;
      }
      const current = snapshotFolderWorkspace();
      folderOrganizeUndoStack.push({ label: entry.label, before: current, at: Date.now() });
      restoreFolderWorkspace(entry.before);
      showToast('已重做：' + entry.label, 'success');
      return true;
    }

    /**
     * 判断试题是否属于指定试卷或教材文件夹（结合原始 documentId 与手动增删映射）
     * @param {Object} q 试题对象
     * @param {string} docId 资料（试卷或教材）ID
     * @param {Object} [preloadedOverrides] 可选预加载映射
     * @returns {boolean} 是否属于该文件夹
     */
    /**
     * 汇总挂载在指定系统父节点（如 paper:<id> / book:<id>）下的全部自定义子文件夹题目 ID
     * @param {string} parentKey 系统父节点 ID
     * @param {Array} [preloadedFolders] 可选预加载用户文件夹数组
     * @returns {Set<string>} 去重后的题目 ID 集合
     */
    /**
     * 汇总资料文件夹（试卷/教材）直属及挂载子文件夹下的去重题目 ID 集合
     * @param {string} docId 资料 ID
     * @param {Object} [preloadedOverrides] 可选预加载映射
     * @param {Array} [preloadedFolders] 可选预加载用户文件夹数组
     * @returns {Set<string>} 去重后的题目 ID 集合
     */
    function collectDocFolderQuestionIds(docId, preloadedOverrides, preloadedFolders, _visited, preloadedContext) {
      if (!docId) return new Set();
      const key = String(docId);
      if (!_visited && preloadedContext && preloadedContext.docQidsMemo && preloadedContext.docQidsMemo.has(key)) {
        return preloadedContext.docQidsMemo.get(key);
      }
      const overrides = (preloadedContext && preloadedContext.overrides)
        || preloadedOverrides
        || (typeof readDocFolderOverridesCached === 'function' ? readDocFolderOverridesCached() : readDocFolderOverrides());
      const foldersList = (preloadedContext && preloadedContext.foldersList)
        || preloadedFolders
        || (typeof readUserFoldersCached === 'function' ? readUserFoldersCached() : readUserFolders());
      const qset = new Set();
      const visited = _visited || new Set();
      if (visited.has('doc:' + key)) return qset;
      visited.add('doc:' + key);
      const ov = overrides[key];
      if (preloadedContext && preloadedContext.questionsByDocId) {
        const removedSet = ov && (ov._removedSet || (Array.isArray(ov.removed) ? new Set(ov.removed.map(String)) : null));
        const directQs = preloadedContext.questionsByDocId.get(key) || [];
        for (let i = 0; i < directQs.length; i++) {
          const qidStr = String(directQs[i].id);
          if (!removedSet || !removedSet.has(qidStr)) qset.add(qidStr);
        }
      } else {
        questionsData.forEach(q => {
          if (isQuestionInDocFolder(q, key, overrides)) qset.add(String(q.id));
        });
      }
      if (ov && Array.isArray(ov.added)) {
        ov.added.forEach(qid => qset.add(String(qid)));
      }
      collectMountedSubfolderQuestionIds('paper:' + key, foldersList, visited, preloadedContext).forEach(qid => qset.add(qid));
      collectMountedSubfolderQuestionIds('book:' + key, foldersList, visited, preloadedContext).forEach(qid => qset.add(qid));
      if (preloadedContext && preloadedContext.docsByEffectiveParent) {
        const childPapers = preloadedContext.docsByEffectiveParent.get('paper:' + key) || [];
        const childBooks = preloadedContext.docsByEffectiveParent.get('book:' + key) || [];
        for (let i = 0; i < childPapers.length; i++) {
          const cp = childPapers[i];
          if (cp && String(cp.id) !== key) {
            collectDocFolderQuestionIds(cp.id, overrides, foldersList, visited, preloadedContext).forEach(qid => qset.add(qid));
          }
        }
        for (let i = 0; i < childBooks.length; i++) {
          const cb = childBooks[i];
          if (cb && String(cb.id) !== key) {
            collectDocFolderQuestionIds(cb.id, overrides, foldersList, visited, preloadedContext).forEach(qid => qset.add(qid));
          }
        }
      } else if (typeof getEffectiveDocParentId === 'function' && typeof papersData !== 'undefined') {
        const placements = (preloadedContext && preloadedContext.placements)
          || (typeof readDocPlacements === 'function' ? readDocPlacements({ _cached: true }) : {});
        papersData.forEach(p => {
          if (!p || p.folderHidden || (p.published || 0) <= 0 || String(p.id) === key) return;
          const eff = getEffectiveDocParentId(p.id, p.materialType || 'exam', foldersList, placements);
          if (eff === ('paper:' + key) || eff === ('book:' + key)) {
            collectDocFolderQuestionIds(p.id, overrides, foldersList, visited, preloadedContext).forEach(qid => qset.add(qid));
          }
        });
      }
      if (!_visited && preloadedContext && preloadedContext.docQidsMemo) {
        preloadedContext.docQidsMemo.set(key, qset);
      }
      return qset;
    }

    /**
     * 将试题从试卷/教材文件夹中移出（不删除正式题库中的原始试题，仅记录脱离该文件夹）
     * @param {string[]} qids 试题 ID 列表
     * @param {string} docId 资料 ID
     * @returns {number} 实际移出条数
     */
    function removeQuestionsFromDocFolder(qids, docId) {
      hideEagleContextMenu();
      const ids = Array.from(new Set((qids || []).map(String))).filter(Boolean);
      if (!ids.length || !docId) return 0;
      const overrides = readDocFolderOverrides();
      const key = String(docId);
      const cur = overrides[key] || { added: [], removed: [] };
      const addedSet = new Set(cur.added || []);
      const removedSet = new Set(cur.removed || []);
      const sectionsMap = (cur.sections && typeof cur.sections === 'object') ? { ...cur.sections } : {};
      let changed = 0;
      ids.forEach(qid => {
        const q = questionsData.find(x => String(x.id) === qid);
        const wasIn = q ? isQuestionInDocFolder(q, key, overrides) : addedSet.has(qid);
        if (addedSet.delete(qid)) changed++;
        if (sectionsMap[qid]) {
          delete sectionsMap[qid];
          changed++;
        }
        if (q && String(q.documentId || '') === key && !removedSet.has(qid)) {
          removedSet.add(qid);
          changed++;
        } else if (!q && wasIn && !removedSet.has(qid)) {
          removedSet.add(qid);
          changed++;
        }
      });
      if (!addedSet.size && !removedSet.size && !Object.keys(sectionsMap).length) delete overrides[key];
      else {
        const nextEntry = { added: Array.from(addedSet), removed: Array.from(removedSet) };
        if (Object.keys(sectionsMap).length) nextEntry.sections = sectionsMap;
        overrides[key] = nextEntry;
      }
      writeDocFolderOverrides(overrides);
      if (changed > 0) {
        renderFolderTree();
        renderRightInspector();
        if (filterState.paperId === key || (filterState.folderPaperIds || []).includes(key) || filterState.smartFilter === 'uncategorized') {
          applyFilters();
        }
        const p = papersData.find(x => String(x.id) === key);
        const label = p
          ? ((p.materialType || 'exam') === 'book' ? parseTextbookTitle(p.name || p.filename).label : p.name)
          : '该文件夹';
        showToast(`已从「${label}」移出 ${ids.length} 道试题`, 'info');
      }
      return changed;
    }

    /**
     * 统一将试题放入目标文件夹（支持自定义文件夹 ID、userfolder:<id>、paper:<id>、book:<id>）
     * @param {string[]} qids 试题 ID 列表
     * @param {string} targetId 目标文件夹标识
     * @returns {number} 实际新增归档数
     */
    function addQuestionsToFolderTarget(qids, targetId) {
      const ids = Array.from(new Set((qids || []).map(String))).filter(Boolean);
      const tid = String(targetId || '').trim();
      if (!ids.length || !tid) return 0;

      if (tid.startsWith('bookchap:') || tid.startsWith('booksec:')) {
        let meta = (typeof folderPickerNodeMeta !== 'undefined' && folderPickerNodeMeta) ? folderPickerNodeMeta.get(tid) : null;
        if (!meta) {
          const parts = tid.split(':');
          if (parts[1]) {
            const rawCk = parts[2] || 'none';
            const chNo = (rawCk !== 'none' && Number.isFinite(Number(rawCk))) ? Number(rawCk) : null;
            meta = {
              id: tid,
              type: tid.startsWith('booksec:') ? 'booksection' : 'bookchapter',
              paperId: parts[1],
              chapterKey: rawCk,
              chapterNo: chNo,
              chapterGroupName: '',
              sectionName: '',
              sectionMatchMode: 'exact',
              label: tid,
              pathLabel: tid
            };
          }
        }
        if (!meta || !meta.paperId) return 0;
        const key = String(meta.paperId);
        const overrides = readDocFolderOverrides();
        const cur = overrides[key] || { added: [], removed: [] };
        const addedSet = new Set(cur.added || []);
        const removedSet = new Set(cur.removed || []);
        const sectionsMap = (cur.sections && typeof cur.sections === 'object') ? { ...cur.sections } : {};
        let added = 0;
        ids.forEach(qid => {
          const q = questionsData.find(x => String(x.id) === qid);
          const alreadyIn = q ? isQuestionInDocFolder(q, key, overrides) : addedSet.has(qid);
          removedSet.delete(qid);
          if (!q || String(q.documentId || '') !== key) {
            addedSet.add(qid);
          }
          sectionsMap[qid] = {
            chapterKey: meta.chapterKey !== undefined && meta.chapterKey !== null ? String(meta.chapterKey) : 'none',
            chapterNo: meta.chapterNo !== undefined ? meta.chapterNo : null,
            chapterGroupName: String(meta.chapterGroupName || ''),
            sectionName: String(meta.sectionName || ''),
            sectionMatchMode: String(meta.sectionMatchMode || 'exact'),
            label: String(meta.label || '')
          };
          if (!alreadyIn) added++;
        });
        const label = meta.pathLabel || meta.label || '资料目录';
        const undoToken = typeof beginFolderUndo === 'function' ? beginFolderUndo(`放入「${label}」`) : null;
        const nextEntry = { added: Array.from(addedSet), removed: Array.from(removedSet) };
        if (Object.keys(sectionsMap).length) nextEntry.sections = sectionsMap;
        overrides[key] = nextEntry;
        writeDocFolderOverrides(overrides);
        if (typeof commitFolderUndo === 'function') commitFolderUndo(undoToken, true);
        if (typeof recordRecentFolderTarget === 'function') recordRecentFolderTarget(tid);
        else try { localStorage.setItem(EAGLE_LAST_FOLDER_KEY, tid); } catch (e) {}
        renderFolderTree();
        renderRightInspector();
        if (
          filterState.paperId === key ||
          (filterState.folderPaperIds || []).includes(key) ||
          (filterState.folderSections || []).some(s => String(s.paperId) === key) ||
          filterState.smartFilter === 'uncategorized'
        ) {
          applyFilters();
        }
        showToast(`已将 ${ids.length} 道试题放入「${label}」（Ctrl+Z 撤销）`, 'success');
        return added || ids.length;
      }

      if (tid.startsWith('paper:') || tid.startsWith('book:')) {
        const docId = tid.slice(tid.indexOf(':') + 1);
        if (!docId) return 0;
        const overrides = readDocFolderOverrides();
        const key = String(docId);
        const cur = overrides[key] || { added: [], removed: [] };
        const addedSet = new Set(cur.added || []);
        const removedSet = new Set(cur.removed || []);
        const sectionsMap = (cur.sections && typeof cur.sections === 'object') ? { ...cur.sections } : {};
        let added = 0;
        ids.forEach(qid => {
          const q = questionsData.find(x => String(x.id) === qid);
          const alreadyIn = q ? isQuestionInDocFolder(q, key, overrides) : addedSet.has(qid);
          removedSet.delete(qid);
          if (!q || String(q.documentId || '') !== key) {
            addedSet.add(qid);
          }
          if (!alreadyIn) added++;
        });
        const p = papersData.find(x => String(x.id) === key);
        const label = p
          ? ((p.materialType || 'exam') === 'book' ? parseTextbookTitle(p.name || p.filename).label : p.name)
          : key;
        if (!added) {
          showToast(`所选 ${ids.length} 道试题已在「${label}」中`, 'info');
          return 0;
        }
        const undoToken = typeof beginFolderUndo === 'function' ? beginFolderUndo(`放入「${label}」`) : null;
        if (!addedSet.size && !removedSet.size && !Object.keys(sectionsMap).length) delete overrides[key];
        else {
          const nextEntry = { added: Array.from(addedSet), removed: Array.from(removedSet) };
          if (Object.keys(sectionsMap).length) nextEntry.sections = sectionsMap;
          overrides[key] = nextEntry;
        }
        writeDocFolderOverrides(overrides);
        if (typeof commitFolderUndo === 'function') commitFolderUndo(undoToken, true);
        if (typeof recordRecentFolderTarget === 'function') recordRecentFolderTarget(tid);
        else try { localStorage.setItem(EAGLE_LAST_FOLDER_KEY, tid); } catch (e) {}
        renderFolderTree();
        renderRightInspector();
        if (filterState.paperId === key || (filterState.folderPaperIds || []).includes(key) || filterState.smartFilter === 'uncategorized') {
          applyFilters();
        }
        showToast(`已将 ${ids.length} 道试题放入「${label}」（新增 ${added} 题 · Ctrl+Z 撤销）`, 'success');
        return added;
      }

      const cleanId = tid.startsWith('userfolder:') ? tid.slice('userfolder:'.length) : tid;
      return addQuestionsToUserFolder(ids, cleanId);
    }

    // ================= 我的文件夹（用户手动建夹 + 嵌套子文件夹 + 题库归档） =================
    function readUserFolders(opts) {
      try {
        const storageKey = (typeof USER_FOLDERS_STORAGE_KEY === 'string') ? USER_FOLDERS_STORAGE_KEY : 'eagle_user_folders_v1';
        const mirrorKey = (typeof FOLDER_SORT_ORDERS_MIRROR_KEY === 'string') ? FOLDER_SORT_ORDERS_MIRROR_KEY : 'eagle_folder_sort_orders_v1';
        const raw = localStorage.getItem(storageKey) || '';
        const mirrorRaw = localStorage.getItem(mirrorKey) || '';
        const cacheKey = raw + '\0' + mirrorRaw;
        const cache = readUserFolders._cache || (readUserFolders._cache = { key: null, value: null });
        let rows = (cache.key === cacheKey && cache.value) ? cache.value : null;
        if (!rows) {
          const arr = raw ? JSON.parse(raw) : [];
          rows = [];
          if (Array.isArray(arr)) {
            rows = arr
              .filter(x => x && x.id && x.name)
              .map(x => {
                const id = String(x.id);
                let createdAt = Number(x.createdAt) || 0;
                if (!createdAt) {
                  const m = id.match(/^uf_(\d+)/);
                  createdAt = m ? Number(m[1]) || 0 : 0;
                }
                let pid = x.parentId ? String(x.parentId).trim() : null;
                if (pid && pid.startsWith('userfolder:')) {
                  pid = pid.slice('userfolder:'.length) || null;
                }
                const sortRaw = Number(x.sortOrder);
                const qids = Array.isArray(x.questionIds) ? Array.from(new Set(x.questionIds.map(String))) : [];
                const out = {
                  id,
                  name: String(x.name),
                  parentId: pid,
                  questionIds: qids,
                  _qidSet: new Set(qids),
                  createdAt
                };
                if (Number.isFinite(sortRaw)) out.sortOrder = sortRaw;
                return out;
              });
            if (typeof applyFolderSortOrdersMirror === 'function') {
              rows = applyFolderSortOrdersMirror(rows, 'user');
            }
          }
          cache.key = cacheKey;
          cache.value = rows;
        }
        if (opts && opts._cached === true) return rows;
        return rows.map(x => ({
          id: x.id,
          name: x.name,
          parentId: x.parentId,
          questionIds: x.questionIds.slice(),
          createdAt: x.createdAt,
          ...(Number.isFinite(Number(x.sortOrder)) ? { sortOrder: Number(x.sortOrder) } : {})
        }));
      } catch (e) { return []; }
    }

    const FOLDER_SORT_ORDERS_MIRROR_KEY = 'eagle_folder_sort_orders_v1';

    /** 旧安装包后端会剥掉 sortOrder：本机镜像兜底，避免手动排序被同步冲掉。 */
    function readFolderSortOrdersMirror() {
      try {
        const raw = localStorage.getItem(FOLDER_SORT_ORDERS_MIRROR_KEY);
        const parsed = raw ? JSON.parse(raw) : null;
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { user: {}, smart: {} };
        return {
          user: (parsed.user && typeof parsed.user === 'object' && !Array.isArray(parsed.user)) ? parsed.user : {},
          smart: (parsed.smart && typeof parsed.smart === 'object' && !Array.isArray(parsed.smart)) ? parsed.smart : {}
        };
      } catch (e) {
        return { user: {}, smart: {} };
      }
    }

    function writeFolderSortOrdersMirror(mirror) {
      try {
        localStorage.setItem(FOLDER_SORT_ORDERS_MIRROR_KEY, JSON.stringify(mirror || { user: {}, smart: {} }));
      } catch (e) {}
      if (typeof readUserFolders === 'function') readUserFolders._cache = null;
    }

    function writeUserFolders(list) {
      try {
        const normalized = (list || []).map(x => {
          const row = {
            ...x,
            createdAt: folderCreatedAtMs(x) || Date.now()
          };
          const sortRaw = Number(x && x.sortOrder);
          if (Number.isFinite(sortRaw)) row.sortOrder = sortRaw;
          else delete row.sortOrder;
          return row;
        });
        if (typeof updateFolderSortOrdersMirrorFromList === 'function') {
          updateFolderSortOrdersMirrorFromList(normalized, 'user');
        }
        localStorage.setItem(USER_FOLDERS_STORAGE_KEY, JSON.stringify(normalized));
      } catch (e) {}
      if (typeof readUserFolders === 'function') readUserFolders._cache = null;
      if (typeof scheduleFoldersSync === 'function') scheduleFoldersSync();
    }

    /** 同级手动排序用的父容器 key（写入 folder_sort_modes）。 */
    /** 给同级列表重写 0,10,20… 的 sortOrder。 */
    /**
     * 按锚点 before/after 调整同级顺序；可顺带改父级（跨夹挪位）。
     * @returns {boolean} 是否改动了列表
     */
    function moveDocFolder(docNodeId, newParentId) {
      if (!docNodeId || (!String(docNodeId).startsWith('paper:') && !String(docNodeId).startsWith('book:'))) {
        return false;
      }
      const docId = String(docNodeId).slice(String(docNodeId).indexOf(':') + 1);
      const docs = typeof papersData !== 'undefined' ? papersData : [];
      const doc = docs.find(p => String(p.id) === docId);
      if (!doc) return false;
      const mtype = doc.materialType || 'exam';
      const defaultGroup = mtype === 'book' ? 'group:books' : 'group:papers';
      const list = readUserFolders();
      const placements = readDocPlacements();

      let storedParent = null;
      let checkParent = defaultGroup;
      const rawTarget = (newParentId === undefined || newParentId === null) ? '' : String(newParentId).trim();
      if (!rawTarget || rawTarget === '__default__' || rawTarget === 'default') {
        storedParent = null;
        checkParent = defaultGroup;
      } else if (rawTarget === '__root__' || rawTarget === 'root' || rawTarget === 'section:folders') {
        storedParent = 'section:folders';
        checkParent = 'section:folders';
      } else if (rawTarget === 'group:papers' || rawTarget === 'group:books') {
        if (rawTarget !== defaultGroup) {
          showToast('试卷和教材分属不同分组，不能直接移入对方的默认分组', 'warning');
          return false;
        }
        storedParent = null;
        checkParent = defaultGroup;
      } else if (rawTarget.startsWith('paper:') || rawTarget.startsWith('book:')) {
        if (rawTarget === docNodeId) return false;
        if (isFolderDescendantOrSelf(list, docNodeId, rawTarget)) {
          showToast('不能将资料移动到自身或其子文件夹下', 'warning');
          return false;
        }
        storedParent = rawTarget;
        checkParent = rawTarget;
      } else {
        const cleanUf = rawTarget.startsWith('userfolder:') ? rawTarget.slice('userfolder:'.length) : rawTarget;
        if (!list.some(f => f.id === cleanUf)) return false;
        storedParent = cleanUf;
        checkParent = cleanUf;
      }

      if (storedParent && isFolderDescendantOrSelf(list, docNodeId, storedParent)) {
        showToast('不能将资料移动到自身或其子文件夹下', 'warning');
        return false;
      }
      if (!canPlaceFolderUnderParent(list, docNodeId, checkParent, false)) {
        showToast(`移动后文件夹总层级将超过 ${MAX_FOLDER_DEPTH} 层上限`, 'warning');
        return false;
      }
      const curEntry = placements[docId] || {};
      const curParent = curEntry.parentId || null;
      if (curParent === storedParent) return false;

      const label = mtype === 'book' ? parseTextbookTitle(doc.name || doc.filename).label : doc.name;
      const undoToken = beginFolderUndo('移动资料「' + label + '」');
      if (storedParent === null) {
        delete placements[docId];
      } else {
        placements[docId] = {
          parentId: storedParent,
          sortOrder: nextUnifiedSiblingSortOrder(checkParent, docNodeId, list, placements)
        };
      }
      writeDocPlacements(placements);
      commitFolderUndo(undoToken, true);
      folderTreeState.expanded.add('section:folders');
      if (typeof expandFolderAncestors === 'function') expandFolderAncestors(docNodeId);
      writeExpandedFolderNodes();
      renderFolderTree();
      if (typeof renderRightInspector === 'function') renderRightInspector();
      showToast('已移动资料「' + label + '」（Ctrl+Z 撤销）', 'success');
      return true;
    }

    function nextUnifiedSiblingSortOrder(parentKey, excludeTreeId, preloadedFolders, preloadedPlacements) {
      const list = preloadedFolders || readUserFolders();
      const placements = preloadedPlacements || (typeof readDocPlacements === 'function' ? readDocPlacements() : {});
      const effParent = (!parentKey || parentKey === '__root__' || parentKey === 'section:folders') ? 'section:folders' : String(parentKey);
      const ufMatchParent = effParent === 'section:folders'
        ? null
        : (effParent.startsWith('userfolder:') ? effParent.slice('userfolder:'.length) : effParent);
      let maxOrder = -10;
      list.forEach(f => {
        if ((f.parentId || null) === ufMatchParent && f.id !== excludeTreeId) {
          const n = Number(f.sortOrder);
          if (Number.isFinite(n) && n > maxOrder) maxOrder = n;
        }
      });
      const docs = typeof papersData !== 'undefined' ? papersData : [];
      if (typeof getEffectiveDocParentId === 'function') {
        docs.forEach(p => {
          if (!p || p.folderHidden || (p.published || 0) <= 0) return;
          const mtype = p.materialType || 'exam';
          const docNodeId = (mtype === 'book' ? 'book:' : 'paper:') + p.id;
          if (docNodeId === excludeTreeId) return;
          if (getEffectiveDocParentId(p.id, mtype, list, placements) === (ufMatchParent || 'section:folders')) {
            const ent = placements[String(p.id)];
            const n = ent ? Number(ent.sortOrder) : NaN;
            if (Number.isFinite(n) && n > maxOrder) maxOrder = n;
          }
        });
      }
      return maxOrder + 10;
    }

    function reorderUnifiedSiblingNode(movedTreeId, anchorTreeId, position) {
      if (!movedTreeId || !anchorTreeId || movedTreeId === anchorTreeId) return false;
      if (position !== 'before' && position !== 'after') return false;
      const list = readUserFolders();
      const placements = typeof readDocPlacements === 'function' ? readDocPlacements() : {};
      const docs = typeof papersData !== 'undefined' ? papersData : [];
      const isDocId = (id) => String(id).startsWith('paper:') || String(id).startsWith('book:');

      // Determine anchor's effective parent key
      let targetParentKey = 'section:folders';
      let ufParentValue = null;
      if (isDocId(anchorTreeId)) {
        const aDocId = anchorTreeId.slice(anchorTreeId.indexOf(':') + 1);
        const aDoc = docs.find(p => String(p.id) === aDocId);
        if (!aDoc) return false;
        const eff = typeof getEffectiveDocParentId === 'function'
          ? getEffectiveDocParentId(aDocId, aDoc.materialType || 'exam', list, placements)
          : ((aDoc.materialType || 'exam') === 'book' ? 'group:books' : 'group:papers');
        targetParentKey = eff;
        ufParentValue = eff === 'section:folders' ? null : eff;
      } else {
        const anchorUf = list.find(x => x.id === anchorTreeId);
        if (!anchorUf) return false;
        ufParentValue = anchorUf.parentId || null;
        targetParentKey = ufParentValue
          ? (isSystemFolderParentId(ufParentValue) ? ufParentValue : ufParentValue)
          : 'section:folders';
      }

      const sortParentKey = targetParentKey === 'section:folders'
        ? 'section:folders'
        : (isSystemFolderParentId(targetParentKey) ? targetParentKey : ('userfolder:' + targetParentKey));

      // Validate cycle and depth if moved item changes parent
      const checkParent = targetParentKey;
      if (isDocId(movedTreeId)) {
        const mDocId = movedTreeId.slice(movedTreeId.indexOf(':') + 1);
        const mDoc = docs.find(p => String(p.id) === mDocId);
        if (!mDoc) return false;
        const movedDefaultGroup = (mDoc.materialType || 'exam') === 'book' ? 'group:books' : 'group:papers';
        if ((targetParentKey === 'group:papers' || targetParentKey === 'group:books') && movedDefaultGroup !== targetParentKey) {
          showToast('试卷和教材分属不同分组，不能交叉排序；请先把它们转为同一种类型，或拖到某个具体文件夹里', 'warning');
          return false;
        }
        if (targetParentKey !== 'section:folders' && isFolderDescendantOrSelf(list, movedTreeId, targetParentKey)) {
          showToast('不能将资料移动到自身或其子文件夹下', 'warning');
          return false;
        }
        if (!canPlaceFolderUnderParent(list, movedTreeId, checkParent, false)) {
          showToast(`移动后文件夹总层级将超过 ${MAX_FOLDER_DEPTH} 层上限`, 'warning');
          return false;
        }
      } else {
        const movedUf = list.find(x => x.id === movedTreeId);
        if (!movedUf) return false;
        if (ufParentValue && !isSystemFolderParentId(ufParentValue) && isFolderDescendantOrSelf(list, movedTreeId, ufParentValue)) {
          return false;
        }
        if (ufParentValue && isSystemFolderParentId(ufParentValue) && isFolderDescendantOrSelf(list, movedTreeId, ufParentValue)) {
          return false;
        }
        if (!canPlaceFolderUnderParent(list, movedTreeId, ufParentValue, false)) {
          showToast(`移动后文件夹总层级将超过 ${MAX_FOLDER_DEPTH} 层上限`, 'warning');
          return false;
        }
      }

      const undoToken = beginFolderUndo('调整文件夹位置');

      // Apply parent update to moved item
      if (isDocId(movedTreeId)) {
        const mDocId = movedTreeId.slice(movedTreeId.indexOf(':') + 1);
        const mDoc = docs.find(p => String(p.id) === mDocId);
        const defaultGroup = (mDoc && (mDoc.materialType || 'exam') === 'book') ? 'group:books' : 'group:papers';
        const storedPid = (targetParentKey === defaultGroup) ? null : targetParentKey;
        placements[mDocId] = { ...(placements[mDocId] || {}), parentId: storedPid };
      } else {
        const movedUf = list.find(x => x.id === movedTreeId);
        movedUf.parentId = ufParentValue;
      }

      // Collect all direct siblings (user folders + docs) under targetParentKey
      const siblings = [];
      list.forEach(f => {
        if ((f.parentId || null) === ufParentValue) {
          siblings.push({
            treeId: f.id,
            kind: 'uf',
            ref: f,
            sortOrder: f.sortOrder,
            createdAtMs: folderCreatedAtMs(f),
            name: f.name || ''
          });
        }
      });
      if (typeof getEffectiveDocParentId === 'function') {
        docs.forEach(p => {
          if (!p || p.folderHidden || (p.published || 0) <= 0) return;
          const mtype = p.materialType || 'exam';
          const docNodeId = (mtype === 'book' ? 'book:' : 'paper:') + p.id;
          const eff = getEffectiveDocParentId(p.id, mtype, list, placements);
          if (eff === targetParentKey) {
            const ent = placements[String(p.id)] || {};
            siblings.push({
              treeId: docNodeId,
              kind: 'doc',
              docId: String(p.id),
              mtype,
              sortOrder: ent.sortOrder,
              createdAtMs: folderCreatedAtMs(p),
              name: p.name || ''
            });
          }
        });
      }

      siblings.sort((a, b) => {
        const ao = Number(a.sortOrder);
        const bo = Number(b.sortOrder);
        const aHas = Number.isFinite(ao);
        const bHas = Number.isFinite(bo);
        if (aHas && bHas && ao !== bo) return ao - bo;
        if (aHas !== bHas) return aHas ? -1 : 1;
        return (a.createdAtMs || 0) - (b.createdAtMs || 0)
          || compareNaturalZhLabels(a.name, b.name);
      });

      const movedEntry = siblings.find(s => s.treeId === movedTreeId);
      const without = siblings.filter(s => s.treeId !== movedTreeId);
      const anchorIdx = without.findIndex(s => s.treeId === anchorTreeId);
      if (!movedEntry || anchorIdx < 0) return false;
      without.splice(position === 'before' ? anchorIdx : anchorIdx + 1, 0, movedEntry);
      without.forEach((entry, idx) => {
        const orderVal = idx * 10;
        if (entry.kind === 'uf') {
          entry.ref.sortOrder = orderVal;
        } else {
          const defaultGroup = entry.mtype === 'book' ? 'group:books' : 'group:papers';
          const storedPid = (targetParentKey === defaultGroup) ? null : targetParentKey;
          placements[entry.docId] = { parentId: storedPid, sortOrder: orderVal };
        }
      });

      writeUserFolders(list);
      if (typeof writeDocPlacements === 'function') writeDocPlacements(placements);
      folderTreeState.expanded.add('section:folders');
      if (ufParentValue) {
        if (isSystemFolderParentId(ufParentValue)) {
          folderTreeState.expanded.add(ufParentValue);
          if (String(ufParentValue).startsWith('paper:')) folderTreeState.expanded.add('group:papers');
          if (String(ufParentValue).startsWith('book:')) folderTreeState.expanded.add('group:books');
        } else {
          folderTreeState.expanded.add('userfolder:' + ufParentValue);
        }
      }
      writeExpandedFolderNodes();
      setFolderSortMode(sortParentKey, 'manual');
      commitFolderUndo(undoToken, true);
      showToast('已调整文件夹位置（Ctrl+Z 撤销）', 'success');
      return true;
    }

    function reorderUserFolderAmongSiblings(folderId, anchorId, position) {
      const undoToken = beginFolderUndo('调整文件夹位置');
      const list = readUserFolders();
      if (!reorderFolderListByAnchor(list, folderId, anchorId, position, { isCustom: false })) return false;
      const item = list.find(x => x.id === folderId);
      writeUserFolders(list);
      folderTreeState.expanded.add('section:folders');
      if (item && item.parentId) {
        if (isSystemFolderParentId(item.parentId)) {
          folderTreeState.expanded.add(item.parentId);
          if (String(item.parentId).startsWith('paper:')) folderTreeState.expanded.add('group:papers');
          if (String(item.parentId).startsWith('book:')) folderTreeState.expanded.add('group:books');
        } else {
          folderTreeState.expanded.add('userfolder:' + item.parentId);
        }
      }
      writeExpandedFolderNodes();
      const parentKey = folderSortParentKeyFromParentId(item && item.parentId, 'userfolder');
      setFolderSortMode(parentKey, 'manual');
      commitFolderUndo(undoToken, true);
      showToast('已调整文件夹位置（Ctrl+Z 撤销）', 'success');
      return true;
    }

    function reorderCustomSmartFolderAmongSiblings(customId, anchorId, position) {
      const undoToken = beginFolderUndo('调整智能文件夹位置');
      const list = readCustomSmartFolders();
      if (!reorderFolderListByAnchor(list, customId, anchorId, position, { isCustom: true })) return false;
      const item = list.find(x => x.id === customId);
      writeCustomSmartFolders(list);
      folderTreeState.expanded.add('section:custom');
      if (item && item.parentId) folderTreeState.expanded.add('custom:' + item.parentId);
      writeExpandedFolderNodes();
      const parentKey = folderSortParentKeyFromParentId(item && item.parentId, 'custom');
      setFolderSortMode(parentKey, 'manual');
      commitFolderUndo(undoToken, true);
      showToast('已调整智能文件夹位置（Ctrl+Z 撤销）', 'success');
      return true;
    }

    /**
     * 汇总文件夹及其全部子文件夹（含内部归档资料）的去重试题 ID 集合
     */
    function collectUserFolderQuestionIds(folderId, preloadedList, _visited, preloadedContext) {
      const fidStr = String(folderId || '');
      if (!fidStr) return new Set();
      if (preloadedContext && preloadedContext.userFolderQidsMemo && preloadedContext.userFolderQidsMemo.has(fidStr)) {
        return preloadedContext.userFolderQidsMemo.get(fidStr);
      }
      const list = (preloadedContext && preloadedContext.foldersList)
        || preloadedList
        || (typeof readUserFoldersCached === 'function' ? readUserFoldersCached() : readUserFolders());
      const visited = _visited || new Set();
      if (preloadedContext && preloadedContext.userChildMap && preloadedContext.userChildMap.byId) {
        if (visited.has('uf:' + fidStr)) return new Set();
        visited.add('uf:' + fidStr);
        const qset = new Set();
        const item = preloadedContext.userChildMap.byId.get(fidStr);
        if (item && Array.isArray(item.questionIds)) {
          for (let i = 0; i < item.questionIds.length; i++) qset.add(String(item.questionIds[i]));
        }
        const childFolders = (preloadedContext.userChildMap.childMap && preloadedContext.userChildMap.childMap.get(fidStr)) || [];
        for (let i = 0; i < childFolders.length; i++) {
          const childSet = collectUserFolderQuestionIds(childFolders[i].id, list, visited, preloadedContext);
          childSet.forEach(qid => qset.add(qid));
        }
        if (preloadedContext.docsByEffectiveParent && typeof collectDocFolderQuestionIds === 'function') {
          const mountedDocs = preloadedContext.docsByEffectiveParent.get(fidStr) || [];
          for (let i = 0; i < mountedDocs.length; i++) {
            const p = mountedDocs[i];
            if (!p || visited.has('doc:' + p.id)) continue;
            collectDocFolderQuestionIds(p.id, preloadedContext.overrides, list, visited, preloadedContext).forEach(qid => qset.add(qid));
          }
        }
        if (!_visited && preloadedContext.userFolderQidsMemo) {
          preloadedContext.userFolderQidsMemo.set(fidStr, qset);
        }
        return qset;
      }
      const ids = collectFolderSubtreeIds(list, folderId);
      const qset = new Set();
      ids.forEach(fid => visited.add('uf:' + fid));
      list.forEach(item => {
        if (ids.has(item.id)) {
          (item.questionIds || []).forEach(qid => qset.add(String(qid)));
        }
      });
      if (typeof getEffectiveDocParentId === 'function' && typeof collectDocFolderQuestionIds === 'function' && typeof papersData !== 'undefined') {
        const placements = (preloadedContext && preloadedContext.placements)
          || (typeof readDocPlacements === 'function' ? readDocPlacements({ _cached: true }) : {});
        papersData.forEach(p => {
          if (!p || p.folderHidden || (p.published || 0) <= 0) return;
          const docKey = 'doc:' + p.id;
          if (visited.has(docKey)) return;
          const eff = getEffectiveDocParentId(p.id, p.materialType || 'exam', list, placements);
          if (ids.has(eff)) {
            collectDocFolderQuestionIds(p.id, null, list, visited, preloadedContext).forEach(qid => qset.add(qid));
          }
        });
      }
      return qset;
    }

    function createUserFolder(parentId = null, initialQuestionIds = []) {
      hideEagleContextMenu();
      const list = readUserFolders();
      const validParent = parentId && isValidUserFolderParent(list, parentId) ? parentId : null;
      if (validParent && !canPlaceFolderUnderParent(list, null, validParent, false)) {
        showToast(`文件夹层级最多支持 ${MAX_FOLDER_DEPTH} 层，无法继续新建子文件夹`, 'warning');
        return null;
      }
      const promptTitle = validParent ? '输入子文件夹名称：' : '输入新文件夹名称：';
      const rawName = window.prompt(promptTitle, validParent ? '新建子文件夹' : '我的错题本');
      if (!rawName || !rawName.trim()) return null;
      const undoToken = beginFolderUndo('新建文件夹「' + rawName.trim() + '」');
      const created = {
        id: 'uf_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
        name: rawName.trim(),
        parentId: validParent,
        questionIds: Array.from(new Set((initialQuestionIds || []).map(String))),
        createdAt: Date.now(),
        sortOrder: nextSiblingSortOrder(list, validParent, null)
      };
      list.push(created);
      writeUserFolders(list);
      commitFolderUndo(undoToken, true);
      folderTreeState.expanded.add('section:folders');
      if (validParent) {
        if (isSystemFolderParentId(validParent)) {
          folderTreeState.expanded.add(validParent);
          if (validParent.startsWith('paper:')) folderTreeState.expanded.add('group:papers');
          if (validParent.startsWith('book:')) folderTreeState.expanded.add('group:books');
        } else {
          folderTreeState.expanded.add('userfolder:' + validParent);
        }
      }
      writeExpandedFolderNodes();
      renderFolderTree();
      showToast('已创建文件夹「' + created.name + '」（Ctrl+Z 撤销）', 'success');
      return created;
    }

    function moveUserFolder(folderId, newParentId) {
      const targetParent = newParentId || null;
      const list = readUserFolders();
      const item = list.find(x => x.id === folderId);
      if (!item) return false;
      if (targetParent && !isValidUserFolderParent(list, targetParent)) return false;
      if ((item.parentId || null) === targetParent) return false;
      if (targetParent && !isSystemFolderParentId(targetParent) && isFolderDescendantOrSelf(list, folderId, targetParent)) {
        showToast('不能将文件夹移动到自身或其子文件夹下', 'warning');
        return false;
      }
      if (!canPlaceFolderUnderParent(list, folderId, targetParent, false)) {
        showToast(`移动后文件夹总层级将超过 ${MAX_FOLDER_DEPTH} 层上限`, 'warning');
        return false;
      }
      const undoToken = beginFolderUndo('移动文件夹「' + item.name + '」');
      item.parentId = targetParent;
      item.sortOrder = nextSiblingSortOrder(list, targetParent, folderId);
      writeUserFolders(list);
      commitFolderUndo(undoToken, true);
      folderTreeState.expanded.add('section:folders');
      if (targetParent) {
        if (isSystemFolderParentId(targetParent)) {
          folderTreeState.expanded.add(targetParent);
          if (targetParent.startsWith('paper:')) folderTreeState.expanded.add('group:papers');
          if (targetParent.startsWith('book:')) folderTreeState.expanded.add('group:books');
        } else {
          folderTreeState.expanded.add('userfolder:' + targetParent);
        }
      }
      writeExpandedFolderNodes();
      renderFolderTree();
      showToast('已移动文件夹「' + item.name + '」（Ctrl+Z 撤销）', 'success');
      return true;
    }

    function addQuestionsToUserFolder(qids, folderId) {
      const ids = Array.from(new Set((qids || []).map(String))).filter(Boolean);
      if (!ids.length || !folderId) return 0;
      const list = readUserFolders();
      const target = list.find(x => x.id === folderId);
      if (!target) return 0;
      const existing = new Set(target.questionIds || []);
      let added = 0;
      ids.forEach(qid => {
        if (!existing.has(qid)) {
          existing.add(qid);
          added++;
        }
      });
      if (!added) {
        showToast(`所选 ${ids.length} 道试题已在「${target.name}」中`, 'info');
        return 0;
      }
      const undoToken = beginFolderUndo(`放入「${target.name}」`);
      target.questionIds = Array.from(existing);
      writeUserFolders(list);
      commitFolderUndo(undoToken, true);
      if (typeof recordRecentFolderTarget === 'function') recordRecentFolderTarget(String(folderId));
      else try { localStorage.setItem(EAGLE_LAST_FOLDER_KEY, String(folderId)); } catch (e) {}
      renderFolderTree();
      renderRightInspector();
      if (filterState.userFolderId) {
        const activeSubtree = collectFolderSubtreeIds(list, filterState.userFolderId);
        if (activeSubtree.has(folderId)) applyFilters();
      } else if (filterState.smartFilter === 'uncategorized') {
        applyFilters();
      }
      const hiddenByLeafSubfolder = ids.length === 1 && list.some(other => (
        other.id !== folderId
        && Array.isArray(other.questionIds)
        && other.questionIds.some(x => String(x) === ids[0])
        && typeof isFolderDescendantOrSelf === 'function'
        && isFolderDescendantOrSelf(list, folderId, other.id)
      ));
      const suffixHint = hiddenByLeafSubfolder ? '（右栏仅展示更深层子文件夹）' : '';
      showToast(`已将 ${ids.length} 道试题放入「${target.name}」（新增 ${added} 题${suffixHint} · Ctrl+Z 撤销）`, 'success');
      return added;
    }

    function removeQuestionsFromUserFolder(qids, folderId) {
      hideEagleContextMenu();
      const removeSet = new Set((qids || []).map(String));
      if (!removeSet.size || !folderId) return;
      const list = readUserFolders();
      const folderName = (list.find(x => x.id === folderId) || {}).name || '文件夹';
      const subtree = collectFolderSubtreeIds(list, folderId);
      let changed = 0;
      const undoToken = beginFolderUndo(`移出「${folderName}」`);
      list.forEach(item => {
        if (subtree.has(item.id)) {
          const next = (item.questionIds || []).filter(qid => !removeSet.has(String(qid)));
          if (next.length !== (item.questionIds || []).length) {
            changed += (item.questionIds || []).length - next.length;
            item.questionIds = next;
          }
        }
      });
      if (!changed) return;
      writeUserFolders(list);
      commitFolderUndo(undoToken, true);
      renderFolderTree();
      renderRightInspector();
      if ((filterState.userFolderId && subtree.has(filterState.userFolderId)) || filterState.smartFilter === 'uncategorized') {
        applyFilters();
      }
      showToast(`已从文件夹移出 ${removeSet.size} 道试题（Ctrl+Z 撤销）`, 'info');
    }

    // ================= 智能文件夹（多级嵌套 + 实时动态计数） =================
    function readCustomSmartFolders() {
      try {
        const raw = localStorage.getItem(CUSTOM_SMART_FOLDERS_STORAGE_KEY);
        const arr = raw ? JSON.parse(raw) : [];
        if (!Array.isArray(arr)) return [];
        const rows = arr
          .filter(x => x && x.id && x.name)
          .map(x => {
            const sortRaw = Number(x.sortOrder);
            const out = {
              ...x,
              id: String(x.id),
              name: String(x.name),
              parentId: x.parentId ? String(x.parentId) : null,
              filter: x.filter || {}
            };
            if (Number.isFinite(sortRaw)) out.sortOrder = sortRaw;
            else delete out.sortOrder;
            return out;
          });
        return typeof applyFolderSortOrdersMirror === 'function' ? applyFolderSortOrdersMirror(rows, 'smart') : rows;
      } catch (e) { return []; }
    }

    function writeCustomSmartFolders(list) {
      try {
        const normalized = (list || []).map(x => {
          const row = { ...x };
          const sortRaw = Number(x && x.sortOrder);
          if (Number.isFinite(sortRaw)) row.sortOrder = sortRaw;
          else delete row.sortOrder;
          return row;
        });
        if (typeof updateFolderSortOrdersMirrorFromList === 'function') {
          updateFolderSortOrdersMirrorFromList(normalized, 'smart');
        }
        localStorage.setItem(CUSTOM_SMART_FOLDERS_STORAGE_KEY, JSON.stringify(normalized));
      } catch (e) {}
      if (typeof scheduleFoldersSync === 'function') scheduleFoldersSync();
    }

    function snapshotCurrentFilter() {
      return {
        keyword: filterState.keyword,
        paperId: filterState.paperId,
        paperName: filterState.paperName,
        userFolderId: filterState.userFolderId,
        paperIds: filterState.folderPaperIds.slice(),
        tagIds: filterState.folderTagIds.slice(),
        sections: filterState.folderSections.slice(),
        smartFilter: filterState.smartFilter,
        recentWindow: filterState.smartFilter === 'recent' ? resolveRecentWindowKey(filterState.recentWindow) : '',
        recentOnlyOneNote: filterState.smartFilter === 'recent' ? Boolean(filterState.recentOnlyOneNote) : false,
        chapter: filterState.chapter,
        questionTypes: filterState.questionTypes.slice(),
        difficultyStars: filterState.difficultyStars.slice(),
        difficultyMinStar: filterState.difficultyMinStar,
        hasAnswer: filterState.hasAnswer,
        missingAnswer: !filterState.hasAnswer && !!filterState.missingAnswer,
        hasAnalysis: filterState.hasAnalysis,
        missingAnalysis: !filterState.hasAnalysis && !!filterState.missingAnalysis,
        hasOneNote: filterState.hasOneNote,
        bodyMode: filterState.bodyMode || '',
        selectedTagIds: filterState.selectedTagIds.slice(),
        excludedTagIds: filterState.excludedTagIds.slice(),
        tagLogic: filterState.tagLogic,
        tagAgePreset: filterState.tagAgePreset || '',
        sortBy: filterState.sortBy,
        datePreset: filterState.datePreset || '',
        dateFrom: filterState.dateFrom || '',
        dateTo: filterState.dateTo || '',
        excludeUsedMode: filterState.excludeUsedMode || ''
      };
    }

    function describeCurrentFilter() {
      if (filterState.smartFilter === 'recent') {
        const winText = recentWindowLabel(filterState.recentWindow);
        const prefix = filterState.recentOnlyOneNote ? `${winText} OneNote做题` : `${winText}浏览`;
        if (filterState.keyword) return `${prefix} · ${filterState.keyword}`;
        if (filterState.selectedTagIds.length === 1) {
          const t = tagCatalogue.find(x => x.id === filterState.selectedTagIds[0]);
          if (t) return `${prefix} · ${t.name}`;
        }
        return filterState.recentOnlyOneNote ? `最近浏览 · ${winText} · OneNote做题` : `最近浏览 · ${winText}`;
      }
      if (filterState.userFolderId) {
        const uf = readUserFolders().find(x => x.id === filterState.userFolderId);
        if (uf) return uf.name + (filterState.hasOneNote ? ' · OneNote笔记' : '');
      }
      if (filterState.folderPaperIds.length === 1) {
        const p = papersData.find(x => x.id === filterState.folderPaperIds[0]);
        if (p) return p.name;
      }
      if (filterState.folderTagIds.length === 1) {
        const t = tagCatalogue.find(x => x.id === filterState.folderTagIds[0]);
        if (t) return t.name;
      }
      if (filterState.hasOneNote || filterState.smartFilter === 'onenote') return 'OneNote有笔记';
      if (filterState.keyword) return '关键词「' + filterState.keyword + '」';
      return '我的智能视图';
    }

    /**
     * 创建干净的智能文件夹筛选规则对象。
     * @returns {Object} 默认规则对象
     */
    function createDefaultSmartFolderFilter() {
      return {
        keyword: '',
        paperId: '',
        paperName: '',
        userFolderId: '',
        paperIds: [],
        tagIds: [],
        sections: [],
        smartFilter: '',
        recentWindow: '',
        recentOnlyOneNote: false,
        chapter: '',
        questionTypes: [],
        difficultyStars: [],
        difficultyMinStar: null,
        hasAnswer: false,
        missingAnswer: false,
        hasAnalysis: false,
        missingAnalysis: false,
        hasOneNote: false,
        bodyMode: '',
        selectedTagIds: [],
        excludedTagIds: [],
        tagLogic: 'and',
        tagAgePreset: '',
        sortBy: 'number',
        datePreset: '',
        dateFrom: '',
        dateTo: '',
        excludeUsedMode: ''
      };
    }

    function normalizeSmartFolderFilter(raw) {
      const f = raw && typeof raw === 'object' ? raw : {};
      const out = createDefaultSmartFolderFilter();
      out.keyword = String(f.keyword || '').trim();
      out.paperId = String(f.paperId || '');
      out.paperName = String(f.paperName || '');
      out.userFolderId = String(f.userFolderId || '');
      out.paperIds = Array.isArray(f.paperIds || f.folderPaperIds) ? (f.paperIds || f.folderPaperIds).map(String).filter(Boolean) : [];
      out.tagIds = Array.isArray(f.tagIds || f.folderTagIds) ? (f.tagIds || f.folderTagIds).map(String).filter(Boolean) : [];
      out.sections = Array.isArray(f.sections || f.folderSections) ? (f.sections || f.folderSections).slice() : [];
      out.smartFilter = String(f.smartFilter || '');
      out.recentWindow = out.smartFilter === 'recent'
        ? (typeof resolveRecentWindowKey === 'function' ? resolveRecentWindowKey(f.recentWindow) : (f.recentWindow || '30d'))
        : '';
      out.recentOnlyOneNote = out.smartFilter === 'recent' ? Boolean(f.recentOnlyOneNote) : false;
      out.chapter = String(f.chapter || '');
      out.questionTypes = Array.isArray(f.questionTypes) ? Array.from(new Set(f.questionTypes.map(String).filter(Boolean))) : [];
      out.difficultyStars = Array.isArray(f.difficultyStars) ? Array.from(new Set(f.difficultyStars.map(Number).filter(n => n >= 1 && n <= 5))) : [];
      out.difficultyMinStar = (f.difficultyMinStar !== null && f.difficultyMinStar !== undefined && f.difficultyMinStar !== '')
        ? Number(f.difficultyMinStar)
        : null;
      if (!Number.isFinite(out.difficultyMinStar) || out.difficultyMinStar < 1 || out.difficultyMinStar > 5) {
        out.difficultyMinStar = null;
      }
      if (out.difficultyMinStar) out.difficultyStars = [];
      out.hasAnswer = Boolean(f.hasAnswer);
      out.missingAnswer = !out.hasAnswer && Boolean(f.missingAnswer);
      out.hasAnalysis = Boolean(f.hasAnalysis);
      out.missingAnalysis = !out.hasAnalysis && Boolean(f.missingAnalysis);
      out.hasOneNote = Boolean(f.hasOneNote);
      out.bodyMode = (f.bodyMode === 'source_image' || f.bodyMode === 'text') ? f.bodyMode : '';
      out.selectedTagIds = Array.isArray(f.selectedTagIds) ? Array.from(new Set(f.selectedTagIds.map(String).filter(Boolean))) : [];
      out.excludedTagIds = Array.isArray(f.excludedTagIds) ? Array.from(new Set(f.excludedTagIds.map(String).filter(Boolean))) : [];
      out.excludedTagIds = out.excludedTagIds.filter(id => !out.selectedTagIds.includes(id));
      out.tagLogic = f.tagLogic === 'or' ? 'or' : 'and';
      out.tagAgePreset = String(f.tagAgePreset || '');
      out.sortBy = String(f.sortBy || 'number');
      out.datePreset = String(f.datePreset || '');
      out.dateFrom = String(f.dateFrom || '');
      out.dateTo = String(f.dateTo || '');
      out.excludeUsedMode = String(f.excludeUsedMode || '');
      return out;
    }

    /**
     * 判断筛选规则除默认排序与标签逻辑外，是否至少包含一项有效筛选条件。
     * @param {Object} rawFilter 筛选规则快照
     * @returns {boolean} 是否非空规则
     */
    function hasMeaningfulSmartFolderRules(rawFilter) {
      const f = normalizeSmartFolderFilter(rawFilter);
      return Boolean(
        f.keyword ||
        f.paperId ||
        f.userFolderId ||
        f.paperIds.length ||
        f.tagIds.length ||
        f.sections.length ||
        f.smartFilter ||
        f.chapter ||
        f.questionTypes.length ||
        f.difficultyStars.length ||
        f.difficultyMinStar ||
        f.hasAnswer ||
        f.missingAnswer ||
        f.hasAnalysis ||
        f.missingAnalysis ||
        f.hasOneNote ||
        f.bodyMode ||
        f.selectedTagIds.length ||
        f.excludedTagIds.length ||
        f.tagAgePreset ||
        f.datePreset ||
        f.dateFrom ||
        f.dateTo ||
        f.excludeUsedMode
      );
    }

    function lookupSmartFolderTagName(tagId) {
      const key = String(tagId || '');
      if (typeof tagCatalogue !== 'undefined' && Array.isArray(tagCatalogue)) {
        const hit = tagCatalogue.find(t => t && String(t.id) === key);
        if (hit && hit.name) return String(hit.name);
      }
      if (typeof filterTagName === 'function') return String(filterTagName(key));
      return key;
    }

    /**
     * 将智能文件夹规则转换为便于阅读的简体中文摘要，供悬停气泡和空状态卡片展示。
     * @param {Object} rawFilter 智能文件夹 filter 对象
     * @param {{ includeSort?: boolean }} [opts] 可选项
     * @returns {string} 可读规则摘要
     */
    function summarizeSmartFolderFilter(rawFilter, opts = null) {
      const f = normalizeSmartFolderFilter(rawFilter);
      const parts = [];
      if (f.paperId) {
        let pName = f.paperName;
        if (!pName && typeof papersData !== 'undefined' && Array.isArray(papersData)) {
          const hit = papersData.find(p => p && String(p.id) === f.paperId);
          if (hit) pName = hit.name;
        }
        parts.push('限定于《' + (pName || '指定资料') + '》');
      } else if (f.paperIds.length === 1) {
        const hit = (typeof papersData !== 'undefined' && Array.isArray(papersData))
          ? papersData.find(p => p && String(p.id) === f.paperIds[0])
          : null;
        parts.push('限定于《' + (hit ? hit.name : '指定资料') + '》');
      } else if (f.paperIds.length > 1) {
        parts.push('限定于 ' + f.paperIds.length + ' 份资料');
      }
      if (f.userFolderId) {
        const uf = typeof readUserFolders === 'function'
          ? readUserFolders().find(x => x && String(x.id) === f.userFolderId)
          : null;
        parts.push('文件夹「' + (uf ? uf.name : '指定文件夹') + '」');
      }
      if (f.tagIds.length) {
        parts.push('目录标签：' + f.tagIds.map(lookupSmartFolderTagName).join('、'));
      }
      if (f.selectedTagIds.length) {
        const logicWord = (f.selectedTagIds.length > 1 && f.tagLogic === 'or') ? '标签任一：' : '标签全含：';
        parts.push(logicWord + f.selectedTagIds.map(lookupSmartFolderTagName).join('、'));
      }
      if (f.excludedTagIds.length) {
        parts.push('排除标签：' + f.excludedTagIds.map(lookupSmartFolderTagName).join('、'));
      }
      if (f.tagAgePreset && typeof tagAgePresetLabel === 'function') {
        parts.push(tagAgePresetLabel(f.tagAgePreset));
      }
      if (f.keyword) parts.push('关键词「' + f.keyword + '」');
      if (f.chapter) parts.push('章节：' + f.chapter);
      if (f.questionTypes.length) {
        const typeLabelMap = {
          single_choice: '单选题',
          multiple_choice: '多选题',
          fill_blank: '填空题',
          true_false: '判断题',
          free_response: '解答题',
          unknown: '题型未定'
        };
        parts.push(f.questionTypes.map(t => typeLabelMap[t] || t).join('/'));
      }
      if (f.difficultyMinStar) parts.push(f.difficultyMinStar + '★及以上');
      else if (f.difficultyStars.length) parts.push(f.difficultyStars.map(s => s + '★').join('/'));
      if (f.hasAnswer) parts.push('有答案');
      else if (f.missingAnswer) parts.push('缺答案');
      if (f.hasAnalysis) parts.push('有解析');
      else if (f.missingAnalysis) parts.push('缺解析');
      if (f.hasOneNote) parts.push('OneNote有笔记');
      if (f.bodyMode === 'source_image') parts.push('仅原图题');
      else if (f.bodyMode === 'text') parts.push('仅文字题');
      if (f.smartFilter === 'recent') {
        const winText = typeof recentWindowLabel === 'function' ? recentWindowLabel(f.recentWindow) : (f.recentWindow || '近 30 天');
        parts.push(f.recentOnlyOneNote ? (winText + '·OneNote做题') : winText);
      } else if (f.smartFilter) {
        const smartTextMap = {
          favorites: '我收藏的试题',
          onenote: 'OneNote有笔记',
          uncategorized: '未分类试题',
          ai_unverified: 'AI生成未核对',
          deriv: '导数与极值压轴题',
          hard_geo: '4星+几何与向量',
          need_tags: '待补充考点标签',
          random: '随机模式'
        };
        parts.push(smartTextMap[f.smartFilter] || f.smartFilter);
      }
      if (f.datePreset) {
        const dateNames = { today: '今天入库', '7d': '近7天入库', '30d': '近30天入库', custom: (f.dateFrom || '…') + '~' + (f.dateTo || '…') };
        parts.push(dateNames[f.datePreset] || f.datePreset);
      }
      if (f.excludeUsedMode) {
        if (f.excludeUsedMode === '30') parts.push('排除近 30 天用题');
        else if (f.excludeUsedMode === '90') parts.push('排除近 90 天用题');
        else if (f.excludeUsedMode === 'all') parts.push('排除全部历史用题');
        else if (f.excludeUsedMode.startsWith('batch:')) parts.push('排除指定批次用题');
      }
      if (opts && opts.includeSort && f.sortBy && f.sortBy !== 'number' && typeof sortModeMeta === 'function') {
        parts.push('按' + sortModeMeta(f.sortBy).label);
      }
      return parts.length ? parts.join(' · ') : '未限定条件（匹配全部试题）';
    }

    const SMART_FOLDER_PRESETS = [
      { key: 'wrong_hard', label: '🔥 不会 / 易错题', defaultName: '不会 / 易错题' },
      { key: 'four_star_plus', label: '⭐ 4星以上', defaultName: '4星以上' },
      { key: 'missing_analysis', label: '🛠️ 缺解析待补', defaultName: '缺解析待补' },
      { key: 'stale_review', label: '🕒 超过30天未看回顾', defaultName: '超过30天未看回顾' },
      { key: 'onenote_notes', label: '📝 OneNote 笔记题', defaultName: 'OneNote 笔记题' }
    ];

    const smartFolderModalState = {
      open: false,
      mode: 'create',
      parentId: null,
      editingId: '',
      activePresetKey: '',
      nameTouched: false,
      tagSearch: '',
      confirmEmptyOnce: false,
      draft: createDefaultSmartFolderFilter()
    };

    function setSmartFolderModalError(message) {
      const box = document.getElementById('smartFolderModalError');
      if (!box) return;
      const msg = String(message || '').trim();
      box.textContent = msg;
      box.classList.toggle('hidden', !msg);
    }

    function countSmartFolderDraftMatches(draft) {
      const norm = normalizeSmartFolderFilter(draft);
      const spec = {
        ...norm,
        folderPaperIds: norm.paperIds.slice(),
        folderTagIds: norm.tagIds.slice(),
        folderSections: norm.sections.slice(),
        folderType: 'custom'
      };
      if (typeof countQuestionsForFilterSpec === 'function') return countQuestionsForFilterSpec(spec);
      if (typeof questionsData !== 'undefined' && Array.isArray(questionsData) && typeof questionMatchesFilterSpec === 'function') {
        let totalHit = 0;
        for (let i = 0; i < questionsData.length; i += 1) {
          if (questionMatchesFilterSpec(questionsData[i], spec)) totalHit += 1;
        }
        return totalHit;
      }
      return 0;
    }

    function updateSmartFolderModalPreview() {
      const badge = document.getElementById('sfmLiveCountBadge');
      if (!badge) return;
      const hit = countSmartFolderDraftMatches(smartFolderModalState.draft);
      const incomplete = Boolean(
        (typeof libraryBackgroundPending !== 'undefined' && libraryBackgroundPending) ||
        (typeof libraryOnDemandMode !== 'undefined' && libraryOnDemandMode) ||
        (typeof libraryTotalCount === 'number' && typeof questionsData !== 'undefined' && Array.isArray(questionsData) && questionsData.length < libraryTotalCount)
      );
      badge.textContent = incomplete ? `已载入范围内命中 ${hit} 道题` : `当前命中 ${hit} 道题`;
    }

    function markSmartFolderDraftDirty() {
      smartFolderModalState.confirmEmptyOnce = false;
      setSmartFolderModalError('');
    }

    function renderSmartFolderModalPresets() {
      const box = document.getElementById('smartFolderPresetList');
      if (!box) return;
      box.innerHTML = SMART_FOLDER_PRESETS.map(preset => {
        const active = smartFolderModalState.activePresetKey === preset.key;
        return `<button type="button" onclick="applySmartFolderPreset('${preset.key}')" class="sfm-preset-btn${active ? ' is-active' : ''}" aria-pressed="${active ? 'true' : 'false'}">${escapeHtml(preset.label)}</button>`;
      }).join('');
    }

    function renderSmartFolderModalTags() {
      const st = smartFolderModalState;
      const d = st.draft;
      const andBtn = document.getElementById('sfmTagLogicAnd');
      const orBtn = document.getElementById('sfmTagLogicOr');
      if (andBtn) {
        andBtn.classList.toggle('is-active', d.tagLogic !== 'or');
        andBtn.setAttribute('aria-pressed', String(d.tagLogic !== 'or'));
      }
      if (orBtn) {
        orBtn.classList.toggle('is-active', d.tagLogic === 'or');
        orBtn.setAttribute('aria-pressed', String(d.tagLogic === 'or'));
      }
      const bar = document.getElementById('sfmSelectedTagsBar');
      if (bar) {
        const chipHtml = [];
        d.selectedTagIds.forEach(id => {
          const safeId = escapeInlineJsArg(id);
          const name = lookupSmartFolderTagName(id);
          chipHtml.push(
            `<span class="sfm-tag-chip"><span>包含：${escapeHtml(name)}</span>` +
            `<button type="button" onclick="toggleSmartFolderModalIncludeTag('${safeId}')" aria-label="移除包含标签 ${escapeHtml(name)}">×</button></span>`
          );
        });
        d.excludedTagIds.forEach(id => {
          const safeId = escapeInlineJsArg(id);
          const name = lookupSmartFolderTagName(id);
          chipHtml.push(
            `<span class="sfm-tag-chip is-exclude"><span>排除：−${escapeHtml(name)}</span>` +
            `<button type="button" onclick="toggleSmartFolderModalExcludeTag('${safeId}')" aria-label="移除排除标签 ${escapeHtml(name)}">×</button></span>`
          );
        });
        bar.innerHTML = chipHtml.join('');
      }
      const listEl = document.getElementById('sfmTagPickerList');
      if (!listEl) return;
      const allTags = (typeof tagCatalogue !== 'undefined' && Array.isArray(tagCatalogue))
        ? tagCatalogue.filter(t => t && t.active !== false)
        : [];
      const kw = String(st.tagSearch || '').trim().toLowerCase();
      const matchedTags = allTags.filter(t => !kw || String(t.name || '').toLowerCase().includes(kw));
      matchedTags.sort((a, b) => {
        const aSel = (d.selectedTagIds.includes(String(a.id)) || d.excludedTagIds.includes(String(a.id))) ? 0 : 1;
        const bSel = (d.selectedTagIds.includes(String(b.id)) || d.excludedTagIds.includes(String(b.id))) ? 0 : 1;
        if (aSel !== bSel) return aSel - bSel;
        return String(a.name || '').localeCompare(String(b.name || ''), 'zh-CN');
      });
      if (!matchedTags.length) {
        listEl.innerHTML = `<div class="px-2 py-2 text-[11px] text-slate-400">${kw ? '没有匹配的标签' : '暂无可选标签'}</div>`;
        return;
      }
      const shown = matchedTags.slice(0, 60);
      const kindMap = { knowledge: '知识点', method: '方法', custom: '自定义' };
      listEl.innerHTML = shown.map(t => {
        const tid = String(t.id);
        const safeId = escapeInlineJsArg(tid);
        const isInc = d.selectedTagIds.includes(tid);
        const isExc = d.excludedTagIds.includes(tid);
        const label = escapeHtml(t.name || tid);
        const kindText = escapeHtml(kindMap[t.kind] || '');
        return (
          `<div class="sfm-tag-row">` +
            `<button type="button" onclick="toggleSmartFolderModalIncludeTag('${safeId}')" class="sfm-tag-pick${isInc ? ' is-selected' : ''}" aria-pressed="${isInc ? 'true' : 'false'}">` +
              `<span class="truncate">${isInc ? '✓ ' : ''}${label}</span>` +
              `<span class="sfm-tag-kind">${kindText}</span>` +
            `</button>` +
            `<button type="button" onclick="toggleSmartFolderModalExcludeTag('${safeId}')" class="sfm-tag-excl${isExc ? ' is-active' : ''}" aria-pressed="${isExc ? 'true' : 'false'}" aria-label="排除标签 ${label}">排除</button>` +
          `</div>`
        );
      }).join('') + (matchedTags.length > shown.length
        ? `<div class="px-2 py-1 text-[10px] text-slate-400">共 ${matchedTags.length} 个标签，请继续输入关键词缩小范围</div>`
        : '');
    }

    function renderSmartFolderModalPillsAndSelects() {
      const d = smartFolderModalState.draft;
      const kwEl = document.getElementById('sfmKeywordInput');
      if (kwEl && kwEl.value !== d.keyword) kwEl.value = d.keyword;

      const typeBox = document.getElementById('sfmTypeOptions');
      if (typeBox) {
        const opts = (typeof FILTER_TYPE_OPTIONS !== 'undefined' && Array.isArray(FILTER_TYPE_OPTIONS))
          ? FILTER_TYPE_OPTIONS
          : [
              { code: 'single_choice', label: '单选题' },
              { code: 'multiple_choice', label: '多选题' },
              { code: 'fill_blank', label: '填空题' },
              { code: 'true_false', label: '判断题' },
              { code: 'free_response', label: '解答题' },
              { code: 'unknown', label: '题型未定' }
            ];
        typeBox.innerHTML = opts.map(o => {
          const on = d.questionTypes.includes(o.code);
          return `<button type="button" onclick="toggleSmartFolderModalType('${escapeInlineJsArg(o.code)}')" class="sfm-pill${on ? ' is-active' : ''}" aria-pressed="${on ? 'true' : 'false'}">${escapeHtml(o.label)}</button>`;
        }).join('');
      }

      const starBox = document.getElementById('sfmStarOptions');
      if (starBox) {
        const items = [
          { key: 'none', label: '不限', on: !d.difficultyMinStar && !d.difficultyStars.length },
          { key: 'min:3', label: '3★及以上', on: d.difficultyMinStar === 3 },
          { key: 'min:4', label: '4★及以上', on: d.difficultyMinStar === 4 },
          { key: 'exact:5', label: '恰好 5★', on: d.difficultyStars.length === 1 && d.difficultyStars[0] === 5 && !d.difficultyMinStar }
        ];
        if (d.difficultyStars.length > 0 && !(d.difficultyStars.length === 1 && d.difficultyStars[0] === 5)) {
          items.push({ key: 'clear_exact', label: '已选精确：' + d.difficultyStars.map(s => s + '★').join('/') + ' ×', on: true });
        }
        starBox.innerHTML = items.map(it =>
          `<button type="button" onclick="selectSmartFolderModalStar('${it.key}')" class="sfm-pill${it.on ? ' is-active' : ''}" aria-pressed="${it.on ? 'true' : 'false'}">${escapeHtml(it.label)}</button>`
        ).join('');
      }

      const statusBox = document.getElementById('sfmStatusOptions');
      if (statusBox) {
        const statusItems = [
          { key: 'hasAnswer', label: '✓ 有答案', on: d.hasAnswer, warn: false },
          { key: 'missingAnswer', label: '✗ 缺答案', on: d.missingAnswer, warn: true },
          { key: 'hasAnalysis', label: '✓ 有解析', on: d.hasAnalysis, warn: false },
          { key: 'missingAnalysis', label: '✗ 缺解析', on: d.missingAnalysis, warn: true },
          { key: 'hasOneNote', label: '📝 OneNote有笔记', on: d.hasOneNote, warn: false },
          { key: 'favorites', label: '❤️ 仅收藏', on: d.smartFilter === 'favorites', warn: false },
          { key: 'body_source_image', label: '🖼️ 仅原图题', on: d.bodyMode === 'source_image', warn: false },
          { key: 'body_text', label: '📝 仅文字题', on: d.bodyMode === 'text', warn: false }
        ];
        statusBox.innerHTML = statusItems.map(it =>
          `<button type="button" onclick="toggleSmartFolderModalStatus('${it.key}')" class="sfm-pill${it.warn ? ' is-warn' : ''}${it.on ? ' is-active' : ''}" aria-pressed="${it.on ? 'true' : 'false'}">${escapeHtml(it.label)}</button>`
        ).join('');
      }

      const specialSel = document.getElementById('sfmSpecialScopeSelect');
      if (specialSel) {
        let specialVal = '';
        if (d.smartFilter === 'recent') specialVal = 'recent:' + (d.recentWindow || '30d');
        else if (d.smartFilter && d.smartFilter !== 'favorites') specialVal = d.smartFilter;
        if (specialVal && Array.from(specialSel.options || []).every(opt => opt.value !== specialVal)) {
          const opt = document.createElement('option');
          opt.value = specialVal;
          opt.textContent = specialVal.startsWith('recent:')
            ? (typeof recentWindowLabel === 'function' ? recentWindowLabel(specialVal.slice(7)) : specialVal)
            : specialVal;
          specialSel.appendChild(opt);
        }
        specialSel.value = specialVal;
      }

      const exclSel = document.getElementById('sfmExcludeUsedSelect');
      if (exclSel) {
        const val = d.excludeUsedMode || '';
        if (val && Array.from(exclSel.options || []).every(opt => opt.value !== val)) {
          const opt = document.createElement('option');
          opt.value = val;
          opt.textContent = val.startsWith('batch:') ? '排除指定批次用题' : ('排除近 ' + val + ' 天用题');
          exclSel.appendChild(opt);
        }
        exclSel.value = val;
      }

      const sortSel = document.getElementById('sfmSortSelect');
      if (sortSel) {
        if (!sortSel.options || sortSel.options.length === 0) {
          const sOpts = (typeof SORT_MODE_OPTIONS !== 'undefined' && Array.isArray(SORT_MODE_OPTIONS))
            ? SORT_MODE_OPTIONS
            : [{ mode: 'number', label: '题号升序' }, { mode: 'published_desc', label: '最新添加' }, { mode: 'difficulty', label: '评分由高到低' }, { mode: 'viewed_desc', label: '最近查看' }];
          sortSel.innerHTML = sOpts.map(item => `<option value="${escapeHtml(item.mode)}">${escapeHtml(item.label)}</option>`).join('');
        }
        sortSel.value = d.sortBy || 'number';
      }

      const extraBar = document.getElementById('sfmExtraScopeBar');
      if (extraBar) {
        const extraChips = [];
        if (d.paperId || d.paperIds.length) {
          extraChips.push(`<span class="sfm-extra-chip"><span>限定资料范围</span><button type="button" onclick="clearSmartFolderModalExtraScope('paper')" aria-label="移除资料范围限定">×</button></span>`);
        }
        if (d.userFolderId) {
          const uf = typeof readUserFolders === 'function' ? readUserFolders().find(x => x && String(x.id) === d.userFolderId) : null;
          extraChips.push(`<span class="sfm-extra-chip"><span>文件夹：${escapeHtml(uf ? uf.name : '指定夹')}</span><button type="button" onclick="clearSmartFolderModalExtraScope('userfolder')" aria-label="移除文件夹范围限定">×</button></span>`);
        }
        if (d.tagIds.length) {
          extraChips.push(`<span class="sfm-extra-chip"><span>目录标签：${escapeHtml(d.tagIds.map(lookupSmartFolderTagName).join('、'))}</span><button type="button" onclick="clearSmartFolderModalExtraScope('foldertags')" aria-label="移除目录标签限定">×</button></span>`);
        }
        if (d.chapter) {
          extraChips.push(`<span class="sfm-extra-chip"><span>章节：${escapeHtml(d.chapter)}</span><button type="button" onclick="clearSmartFolderModalExtraScope('chapter')" aria-label="移除章节限定">×</button></span>`);
        }
        if (d.datePreset) {
          extraChips.push(`<span class="sfm-extra-chip"><span>入库时间范围</span><button type="button" onclick="clearSmartFolderModalExtraScope('date')" aria-label="移除时间范围限定">×</button></span>`);
        }
        if (d.tagAgePreset) {
          const label = typeof tagAgePresetLabel === 'function' ? tagAgePresetLabel(d.tagAgePreset) : d.tagAgePreset;
          extraChips.push(`<span class="sfm-extra-chip"><span>${escapeHtml(label)}</span><button type="button" onclick="clearSmartFolderModalExtraScope('tagage')" aria-label="移除打标时间限定">×</button></span>`);
        }
        if (extraChips.length) {
          extraBar.innerHTML = `<span class="text-[11px] text-slate-500">附加范围：</span>` + extraChips.join('');
          extraBar.classList.remove('hidden');
        } else {
          extraBar.innerHTML = '';
          extraBar.classList.add('hidden');
        }
      }
    }

    function syncSmartFolderModalUi() {
      renderSmartFolderModalPresets();
      renderSmartFolderModalTags();
      renderSmartFolderModalPillsAndSelects();
      updateSmartFolderModalPreview();
    }

    function applySmartFolderPreset(presetKey) {
      const preset = SMART_FOLDER_PRESETS.find(p => p.key === presetKey);
      if (!preset) return;
      const next = createDefaultSmartFolderFilter();
      let tipMessage = '';
      if (presetKey === 'wrong_hard') {
        const candidates = ['不会', '易错题', '易错', '错题'];
        const allTags = (typeof tagCatalogue !== 'undefined' && Array.isArray(tagCatalogue))
          ? tagCatalogue.filter(t => t && t.active !== false)
          : [];
        let matched = null;
        for (const nm of candidates) {
          matched = allTags.find(t => String(t.name || '').trim() === nm);
          if (matched) break;
        }
        if (matched) {
          next.selectedTagIds = [String(matched.id)];
          next.tagLogic = 'and';
          if (!smartFolderModalState.nameTouched) {
            const nameInput = document.getElementById('smartFolderNameInput');
            const existingNames = new Set(readCustomSmartFolders().map(x => String(x.name || '').trim()));
            const suggest = !existingNames.has(matched.name) ? matched.name : preset.defaultName;
            if (nameInput) nameInput.value = suggest;
          }
        } else {
          tipMessage = '当前标签库暂未找到「不会 / 易错题」标签，可在上方直接勾选现有错题标签或填入关键词。';
        }
      } else if (presetKey === 'four_star_plus') {
        next.difficultyMinStar = 4;
        next.sortBy = 'difficulty';
      } else if (presetKey === 'missing_analysis') {
        next.missingAnalysis = true;
        next.sortBy = 'published_desc';
      } else if (presetKey === 'stale_review') {
        next.smartFilter = 'recent';
        next.recentWindow = 'older_30d';
        next.sortBy = 'viewed_desc';
      } else if (presetKey === 'onenote_notes') {
        next.hasOneNote = true;
        next.sortBy = 'viewed_desc';
      }
      smartFolderModalState.activePresetKey = presetKey;
      smartFolderModalState.confirmEmptyOnce = false;
      smartFolderModalState.draft = next;
      if (presetKey !== 'wrong_hard' && !smartFolderModalState.nameTouched) {
        const nameInput = document.getElementById('smartFolderNameInput');
        if (nameInput) nameInput.value = preset.defaultName;
      }
      setSmartFolderModalError(tipMessage);
      syncSmartFolderModalUi();
    }

    function importCurrentFiltersIntoSmartFolderModal() {
      const snap = normalizeSmartFolderFilter(snapshotCurrentFilter());
      smartFolderModalState.draft = snap;
      smartFolderModalState.activePresetKey = '';
      smartFolderModalState.confirmEmptyOnce = false;
      const nameInput = document.getElementById('smartFolderNameInput');
      if (nameInput && !smartFolderModalState.nameTouched && !nameInput.value.trim()) {
        nameInput.value = describeCurrentFilter();
      }
      const importRow = document.getElementById('smartFolderImportRow');
      if (importRow) importRow.classList.add('hidden');
      setSmartFolderModalError('');
      syncSmartFolderModalUi();
    }

    function handleSmartFolderModalNameInput(val) {
      smartFolderModalState.nameTouched = Boolean(String(val || '').trim());
      if (String(val || '').trim()) setSmartFolderModalError('');
    }

    function handleSmartFolderModalTagSearch(val) {
      smartFolderModalState.tagSearch = String(val || '');
      renderSmartFolderModalTags();
    }

    function handleSmartFolderModalKeywordInput(val) {
      smartFolderModalState.draft.keyword = String(val || '').trim();
      smartFolderModalState.activePresetKey = '';
      markSmartFolderDraftDirty();
      updateSmartFolderModalPreview();
    }

    function setSmartFolderModalTagLogic(logic) {
      smartFolderModalState.draft.tagLogic = logic === 'or' ? 'or' : 'and';
      markSmartFolderDraftDirty();
      renderSmartFolderModalTags();
      updateSmartFolderModalPreview();
    }

    function toggleSmartFolderModalIncludeTag(tagId) {
      const key = String(tagId || '');
      if (!key) return;
      const d = smartFolderModalState.draft;
      d.excludedTagIds = d.excludedTagIds.filter(id => id !== key);
      if (d.selectedTagIds.includes(key)) d.selectedTagIds = d.selectedTagIds.filter(id => id !== key);
      else d.selectedTagIds.push(key);
      smartFolderModalState.activePresetKey = '';
      markSmartFolderDraftDirty();
      renderSmartFolderModalTags();
      updateSmartFolderModalPreview();
    }

    function toggleSmartFolderModalExcludeTag(tagId) {
      const key = String(tagId || '');
      if (!key) return;
      const d = smartFolderModalState.draft;
      d.selectedTagIds = d.selectedTagIds.filter(id => id !== key);
      if (d.excludedTagIds.includes(key)) d.excludedTagIds = d.excludedTagIds.filter(id => id !== key);
      else d.excludedTagIds.push(key);
      smartFolderModalState.activePresetKey = '';
      markSmartFolderDraftDirty();
      renderSmartFolderModalTags();
      updateSmartFolderModalPreview();
    }

    function toggleSmartFolderModalType(code) {
      const d = smartFolderModalState.draft;
      if (d.questionTypes.includes(code)) d.questionTypes = d.questionTypes.filter(t => t !== code);
      else d.questionTypes.push(code);
      smartFolderModalState.activePresetKey = '';
      markSmartFolderDraftDirty();
      renderSmartFolderModalPillsAndSelects();
      updateSmartFolderModalPreview();
    }

    function selectSmartFolderModalStar(key) {
      const d = smartFolderModalState.draft;
      if (key === 'none' || key === 'clear_exact') {
        d.difficultyMinStar = null;
        d.difficultyStars = [];
      } else if (key === 'min:3') {
        d.difficultyMinStar = d.difficultyMinStar === 3 ? null : 3;
        d.difficultyStars = [];
      } else if (key === 'min:4') {
        d.difficultyMinStar = d.difficultyMinStar === 4 ? null : 4;
        d.difficultyStars = [];
      } else if (key === 'exact:5') {
        const isOn = d.difficultyStars.length === 1 && d.difficultyStars[0] === 5 && !d.difficultyMinStar;
        d.difficultyMinStar = null;
        d.difficultyStars = isOn ? [] : [5];
      }
      smartFolderModalState.activePresetKey = '';
      markSmartFolderDraftDirty();
      renderSmartFolderModalPillsAndSelects();
      updateSmartFolderModalPreview();
    }

    function toggleSmartFolderModalStatus(key) {
      const d = smartFolderModalState.draft;
      if (key === 'hasAnswer') {
        d.hasAnswer = !d.hasAnswer;
        if (d.hasAnswer) d.missingAnswer = false;
      } else if (key === 'missingAnswer') {
        d.missingAnswer = !d.missingAnswer;
        if (d.missingAnswer) d.hasAnswer = false;
      } else if (key === 'hasAnalysis') {
        d.hasAnalysis = !d.hasAnalysis;
        if (d.hasAnalysis) d.missingAnalysis = false;
      } else if (key === 'missingAnalysis') {
        d.missingAnalysis = !d.missingAnalysis;
        if (d.missingAnalysis) d.hasAnalysis = false;
      } else if (key === 'hasOneNote') {
        d.hasOneNote = !d.hasOneNote;
      } else if (key === 'favorites') {
        d.smartFilter = d.smartFilter === 'favorites' ? '' : 'favorites';
        if (d.smartFilter === 'favorites') { d.recentWindow = ''; d.recentOnlyOneNote = false; }
      } else if (key === 'body_source_image') {
        d.bodyMode = d.bodyMode === 'source_image' ? '' : 'source_image';
      } else if (key === 'body_text') {
        d.bodyMode = d.bodyMode === 'text' ? '' : 'text';
      }
      smartFolderModalState.activePresetKey = '';
      markSmartFolderDraftDirty();
      renderSmartFolderModalPillsAndSelects();
      updateSmartFolderModalPreview();
    }

    function handleSmartFolderModalSpecialScopeChange(val) {
      const d = smartFolderModalState.draft;
      const v = String(val || '');
      if (!v) {
        if (d.smartFilter !== 'favorites') {
          d.smartFilter = '';
          d.recentWindow = '';
          d.recentOnlyOneNote = false;
        }
      } else if (v.startsWith('recent:')) {
        d.smartFilter = 'recent';
        d.recentWindow = v.slice('recent:'.length);
        d.recentOnlyOneNote = false;
      } else {
        d.smartFilter = v;
        d.recentWindow = '';
        d.recentOnlyOneNote = false;
      }
      smartFolderModalState.activePresetKey = '';
      markSmartFolderDraftDirty();
      renderSmartFolderModalPillsAndSelects();
      updateSmartFolderModalPreview();
    }

    function handleSmartFolderModalExcludeUsedChange(val) {
      smartFolderModalState.draft.excludeUsedMode = String(val || '');
      markSmartFolderDraftDirty();
      updateSmartFolderModalPreview();
    }

    function handleSmartFolderModalSortChange(val) {
      smartFolderModalState.draft.sortBy = String(val || 'number');
    }

    function clearSmartFolderModalExtraScope(kind) {
      const d = smartFolderModalState.draft;
      if (kind === 'paper') { d.paperId = ''; d.paperName = ''; d.paperIds = []; d.sections = []; }
      else if (kind === 'userfolder') d.userFolderId = '';
      else if (kind === 'foldertags') d.tagIds = [];
      else if (kind === 'chapter') d.chapter = '';
      else if (kind === 'date') { d.datePreset = ''; d.dateFrom = ''; d.dateTo = ''; }
      else if (kind === 'tagage') d.tagAgePreset = '';
      markSmartFolderDraftDirty();
      renderSmartFolderModalPillsAndSelects();
      updateSmartFolderModalPreview();
    }

    function resetSmartFolderModalDraft() {
      smartFolderModalState.draft = createDefaultSmartFolderFilter();
      smartFolderModalState.activePresetKey = '';
      smartFolderModalState.confirmEmptyOnce = false;
      setSmartFolderModalError('');
      syncSmartFolderModalUi();
    }

    function handleSmartFolderModalKeydown(event) {
      if (!event) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        closeSmartFolderModal();
      } else if (event.key === 'Enter' && event.target && event.target.id === 'smartFolderNameInput') {
        event.preventDefault();
        submitSmartFolderModal();
      }
    }

    function closeSmartFolderModal() {
      const modal = document.getElementById('smartFolderModal');
      if (modal) modal.classList.add('hidden');
      smartFolderModalState.open = false;
      smartFolderModalState.confirmEmptyOnce = false;
      setSmartFolderModalError('');
    }

    /**
     * 打开可视化「新建 / 编辑智能文件夹」弹窗。
     * @param {{ mode?: 'create' | 'edit', parentId?: string | null, customId?: string | null, prefillCurrent?: boolean }} [opts] 弹窗模式与初始参数
     */
    function openSmartFolderModal(opts = {}) {
      hideEagleContextMenu();
      const options = opts || {};
      const list = readCustomSmartFolders();
      const isEdit = options.mode === 'edit' && Boolean(options.customId);
      const editingItem = isEdit ? list.find(x => String(x.id) === String(options.customId)) : null;
      if (isEdit && !editingItem) {
        showToast('未找到要编辑的智能文件夹', 'warning');
        return null;
      }
      const validParent = (!isEdit && options.parentId && list.some(x => x.id === options.parentId)) ? options.parentId : null;
      if (!isEdit && validParent && !canPlaceFolderUnderParent(list, null, validParent, true)) {
        showToast(`智能文件夹层级最多支持 ${MAX_FOLDER_DEPTH} 层，无法继续新建子文件夹`, 'warning');
        return null;
      }
      const currentSnap = normalizeSmartFolderFilter(snapshotCurrentFilter());
      const hasCurrentRules = hasMeaningfulSmartFolderRules(currentSnap);
      const inCustomSmart = (typeof filterState !== 'undefined' && filterState.folderType === 'custom')
        || (typeof folderTreeState !== 'undefined' && String(folderTreeState.activeId || '').startsWith('custom:'));
      const shouldPrefill = !isEdit && (options.prefillCurrent === true || (!inCustomSmart && hasCurrentRules));

      smartFolderModalState.open = true;
      smartFolderModalState.mode = isEdit ? 'edit' : 'create';
      smartFolderModalState.parentId = validParent;
      smartFolderModalState.editingId = isEdit ? String(editingItem.id) : '';
      smartFolderModalState.activePresetKey = '';
      smartFolderModalState.tagSearch = '';
      smartFolderModalState.confirmEmptyOnce = false;
      smartFolderModalState.draft = isEdit
        ? normalizeSmartFolderFilter(editingItem.filter)
        : (shouldPrefill ? currentSnap : createDefaultSmartFolderFilter());
      smartFolderModalState.nameTouched = isEdit;

      const titleEl = document.getElementById('smartFolderModalTitle');
      const subtitleEl = document.getElementById('smartFolderModalSubtitle');
      const submitBtn = document.getElementById('smartFolderSubmitBtn');
      const parentHint = document.getElementById('smartFolderParentHint');
      const importRow = document.getElementById('smartFolderImportRow');
      const nameInput = document.getElementById('smartFolderNameInput');
      const tagSearchInput = document.getElementById('sfmTagSearchInput');

      if (titleEl) titleEl.textContent = isEdit ? '编辑智能文件夹规则' : (validParent ? '新建子智能文件夹' : '新建智能文件夹');
      if (subtitleEl) subtitleEl.textContent = isEdit ? '修改后将立即刷新该智能文件夹中的题目与计数' : '按规则动态汇聚试题，新增或修改标签后自动更新';
      if (submitBtn) submitBtn.textContent = isEdit ? '保存规则' : '创建智能文件夹';
      if (parentHint) {
        if (!isEdit && validParent) {
          const parentItem = list.find(x => x.id === validParent);
          parentHint.textContent = '上级智能文件夹：「' + (parentItem ? parentItem.name : validParent) + '」';
          parentHint.classList.remove('hidden');
        } else {
          parentHint.textContent = '';
          parentHint.classList.add('hidden');
        }
      }
      if (importRow) {
        importRow.classList.toggle('hidden', isEdit || shouldPrefill || !hasCurrentRules);
      }
      if (nameInput) {
        nameInput.value = isEdit ? editingItem.name : (shouldPrefill ? describeCurrentFilter() : '');
      }
      if (tagSearchInput) tagSearchInput.value = '';
      setSmartFolderModalError('');
      syncSmartFolderModalUi();

      const modal = document.getElementById('smartFolderModal');
      if (modal) modal.classList.remove('hidden');
      if (nameInput && typeof nameInput.focus === 'function') {
        setTimeout(() => { nameInput.focus(); }, 20);
      }
      return smartFolderModalState;
    }

    function submitSmartFolderModal() {
      const st = smartFolderModalState;
      const nameInput = document.getElementById('smartFolderNameInput');
      const name = String((nameInput && nameInput.value) || '').trim();
      if (!name) {
        setSmartFolderModalError('请先填写智能文件夹名称');
        if (nameInput && typeof nameInput.focus === 'function') nameInput.focus();
        return null;
      }
      const list = readCustomSmartFolders();
      const targetParent = st.mode === 'edit'
        ? ((list.find(x => String(x.id) === st.editingId) || {}).parentId || null)
        : (st.parentId && list.some(x => x.id === st.parentId) ? st.parentId : null);
      const duplicateSibling = list.find(x =>
        String(x.id) !== st.editingId &&
        (x.parentId || null) === targetParent &&
        String(x.name || '').trim() === name
      );
      if (duplicateSibling) {
        setSmartFolderModalError('同级已存在同名智能文件夹「' + name + '」，请换一个名称');
        if (nameInput && typeof nameInput.focus === 'function') nameInput.focus();
        return null;
      }
      const finalFilter = normalizeSmartFolderFilter(st.draft);
      if (!hasMeaningfulSmartFolderRules(finalFilter) && !st.confirmEmptyOnce) {
        st.confirmEmptyOnce = true;
        setSmartFolderModalError('尚未设置任何筛选规则，保存后将匹配全部试题；如确认如此请再次点击保存。');
        return null;
      }

      if (st.mode === 'edit') {
        const item = list.find(x => String(x.id) === st.editingId);
        if (!item) { closeSmartFolderModal(); return null; }
        const undoToken = typeof beginFolderUndo === 'function' ? beginFolderUndo('修改智能文件夹「' + name + '」规则') : null;
        item.name = name;
        item.filter = finalFilter;
        writeCustomSmartFolders(list);
        if (typeof commitFolderUndo === 'function') commitFolderUndo(undoToken, true);
        closeSmartFolderModal();
        const isCurrentlyActive = typeof folderTreeState !== 'undefined' && String(folderTreeState.activeId || '') === ('custom:' + item.id);
        if (isCurrentlyActive) {
          applyCustomSmartFolder(item.id, true);
        } else {
          renderFolderTree();
        }
        showToast('已更新智能文件夹「' + name + '」（Ctrl+Z 撤销）', 'success');
        return item;
      }

      const undoToken = typeof beginFolderUndo === 'function' ? beginFolderUndo('新建智能文件夹「' + name + '」') : null;
      const created = {
        id: 'csf_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
        name,
        parentId: targetParent,
        filter: finalFilter,
        createdAt: Date.now(),
        sortOrder: nextSiblingSortOrder(list, targetParent, null)
      };
      list.push(created);
      writeCustomSmartFolders(list);
      if (typeof commitFolderUndo === 'function') commitFolderUndo(undoToken, true);
      folderTreeState.expanded.add('section:custom');
      if (targetParent) folderTreeState.expanded.add('custom:' + targetParent);
      writeExpandedFolderNodes();
      closeSmartFolderModal();
      applyCustomSmartFolder(created.id);
      showToast('已创建智能文件夹「' + created.name + '」（Ctrl+Z 撤销）', 'success');
      return created;
    }

    function saveCurrentAsSmartFolder(parentId = null, opts = null) {
      hideEagleContextMenu();
      const list = readCustomSmartFolders();
      const validParent = parentId && list.some(x => x.id === parentId) ? parentId : null;
      if (validParent && !canPlaceFolderUnderParent(list, null, validParent, true)) {
        showToast(`智能文件夹层级最多支持 ${MAX_FOLDER_DEPTH} 层，无法继续新建子文件夹`, 'warning');
        return null;
      }
      if (typeof document !== 'undefined' && document.getElementById && document.getElementById('smartFolderModal')) {
        return openSmartFolderModal({
          mode: 'create',
          parentId: validParent,
          prefillCurrent: Boolean(opts && opts.prefillCurrent)
        });
      }
      const promptTitle = validParent
        ? '给当前筛选起个名字（保存为子智能文件夹）：'
        : '给当前筛选起个名字（保存为智能文件夹）：';
      const name = window.prompt(promptTitle, describeCurrentFilter());
      if (!name || !name.trim()) return null;
      const undoToken = typeof beginFolderUndo === 'function' ? beginFolderUndo('新建智能文件夹「' + name.trim() + '」') : null;
      const created = {
        id: 'csf_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
        name: name.trim(),
        parentId: validParent,
        filter: snapshotCurrentFilter(),
        createdAt: Date.now(),
        sortOrder: nextSiblingSortOrder(list, validParent, null)
      };
      list.push(created);
      writeCustomSmartFolders(list);
      if (typeof commitFolderUndo === 'function') commitFolderUndo(undoToken, true);
      folderTreeState.expanded.add('section:custom');
      if (validParent) folderTreeState.expanded.add('custom:' + validParent);
      writeExpandedFolderNodes();
      renderFolderTree();
      showToast('已保存智能文件夹「' + created.name + '」', 'success');
      return created;
    }

    function moveCustomSmartFolder(customId, newParentId) {
      const targetParent = newParentId || null;
      const list = readCustomSmartFolders();
      const item = list.find(x => x.id === customId);
      if (!item) return false;
      if (targetParent && !list.some(x => x.id === targetParent)) return false;
      if ((item.parentId || null) === targetParent) return false;
      if (targetParent && isFolderDescendantOrSelf(list, customId, targetParent)) {
        showToast('不能将智能文件夹移动到自身或其子文件夹下', 'warning');
        return false;
      }
      if (!canPlaceFolderUnderParent(list, customId, targetParent, true)) {
        showToast(`移动后智能文件夹总层级将超过 ${MAX_FOLDER_DEPTH} 层上限`, 'warning');
        return false;
      }
      const undoToken = beginFolderUndo('移动智能文件夹「' + item.name + '」');
      item.parentId = targetParent;
      item.sortOrder = nextSiblingSortOrder(list, targetParent, customId);
      writeCustomSmartFolders(list);
      commitFolderUndo(undoToken, true);
      folderTreeState.expanded.add('section:custom');
      if (targetParent) folderTreeState.expanded.add('custom:' + targetParent);
      writeExpandedFolderNodes();
      renderFolderTree();
      showToast('已移动智能文件夹「' + item.name + '」（Ctrl+Z 撤销）', 'success');
      return true;
    }

    // 离开自定义智能文件夹时必须清空它写入 filterState 的检索条件，
    // 否则切回普通文件夹后会与旧标签/关键词继续交集过滤，导致列表变空。
    function clearCustomSmartFolderCriteria() {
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
      if (typeof resetServerLibrarySearchState === 'function') resetServerLibrarySearchState();
      const searchInput = (typeof document !== 'undefined' && document.getElementById)
        ? document.getElementById('globalSearchInput')
        : null;
      if (searchInput) searchInput.value = '';
      if (typeof window !== 'undefined' && typeof window.__syncEagleSearchClearUI === 'function') {
        window.__syncEagleSearchClearUI();
      }
      if (typeof syncExcludeUsedSelectUi === 'function') syncExcludeUsedSelectUi();
      if (typeof syncFilterDropdownStates === 'function') syncFilterDropdownStates();
      if (typeof renderTagFilterDropdownList === 'function') renderTagFilterDropdownList();
    }

    function applyCustomSmartFolder(id, preserveExpansion = false) {
      const item = readCustomSmartFolders().find(x => x.id === id);
      if (!item) return;
      const f = item.filter || {};
      filterState.keyword = f.keyword || '';
      filterState.paperId = f.paperId || '';
      filterState.paperName = f.paperName || '';
      filterState.userFolderId = f.userFolderId || '';
      filterState.folderPaperIds = (f.paperIds || f.folderPaperIds || []).slice();
      filterState.folderTagIds = (f.tagIds || f.folderTagIds || []).slice();
      filterState.folderSections = (f.sections || f.folderSections || []).slice();
      filterState.smartFilter = f.smartFilter || '';
      filterState.recentWindow = f.smartFilter === 'recent'
        ? (typeof resolveRecentWindowKey === 'function' ? resolveRecentWindowKey(f.recentWindow) : (f.recentWindow || '30d'))
        : '';
      filterState.recentOnlyOneNote = f.smartFilter === 'recent' ? Boolean(f.recentOnlyOneNote) : false;
      filterState.chapter = f.chapter || '';
      filterState.questionTypes = (f.questionTypes || []).slice();
      filterState.difficultyStars = (f.difficultyStars || []).slice();
      filterState.difficultyMinStar = f.difficultyMinStar || null;
      filterState.hasAnswer = !!f.hasAnswer;
      filterState.missingAnswer = !filterState.hasAnswer && !!f.missingAnswer;
      filterState.hasAnalysis = !!f.hasAnalysis;
      filterState.missingAnalysis = !filterState.hasAnalysis && !!f.missingAnalysis;
      filterState.hasOneNote = !!f.hasOneNote;
      filterState.bodyMode = f.bodyMode || '';
      filterState.selectedTagIds = (f.selectedTagIds || []).slice();
      filterState.excludedTagIds = (f.excludedTagIds || []).slice();
      filterState.tagLogic = f.tagLogic || 'and';
      filterState.tagAgePreset = f.tagAgePreset || '';
      filterState.sortBy = f.sortBy || 'number';
      filterState.datePreset = f.datePreset || '';
      filterState.dateFrom = f.dateFrom || '';
      filterState.dateTo = f.dateTo || '';
      filterState.excludeUsedMode = f.excludeUsedMode || '';
      filterState.folderType = 'custom';
      folderTreeState.activeId = 'custom:' + id;
      if (!filterState.keyword && typeof resetServerLibrarySearchState === 'function') {
        resetServerLibrarySearchState();
      }
      const searchInput = (typeof document !== 'undefined' && document.getElementById)
        ? document.getElementById('globalSearchInput')
        : null;
      if (searchInput) searchInput.value = filterState.keyword || '';
      if (typeof window !== 'undefined' && typeof window.__syncEagleSearchClearUI === 'function') {
        window.__syncEagleSearchClearUI();
      }
      syncExcludeUsedSelectUi();
      syncFilterDropdownStates();
      if (typeof renderTagFilterDropdownList === 'function') renderTagFilterDropdownList();
      if (!preserveExpansion || !syncFolderTreeActiveHighlight(folderTreeState.activeId)) renderFolderTree();
      renderInlineActiveChips();
      updateFavoritesBadge();
      const customNode = (typeof folderNodeRegistry !== 'undefined' && folderNodeRegistry.get('custom:' + id))
        || { id: 'custom:' + id, type: 'custom', customId: id, label: item.name };
      const folderLoadSpec = typeof buildFolderNodeFilterSpec === 'function' ? buildFolderNodeFilterSpec(customNode) : null;
      const shouldLoadAsync = typeof nodeNeedsOnDemandFolderLoad === 'function' && nodeNeedsOnDemandFolderLoad(customNode, folderLoadSpec);
      if (typeof folderNodeLoading !== 'undefined') {
        if (shouldLoadAsync) {
          folderNodeLoading = true;
        } else {
          if (typeof folderNodeLoadingToken !== 'undefined') folderNodeLoadingToken += 1;
          folderNodeLoading = false;
        }
      }
      applyFilters();
      if (shouldLoadAsync && typeof loadActiveFolderNodeQuestions === 'function') {
        void loadActiveFolderNodeQuestions(customNode, folderLoadSpec, 'custom:' + id);
      }
      if (filterState.smartFilter === 'recent' && typeof ensureRecentViewedLoaded === 'function') {
        void ensureRecentViewedLoaded(filterState.recentWindow, { onlyOneNote: Boolean(filterState.recentOnlyOneNote) });
      }
    }

    // ===== 教材版本虚拟文件夹树（教材 -> 章 -> 小节）=====
    // 章节名不是新造的：直接来自题目 OCR 出来的 content.section，
    // 章号从小节名里按固定规律抽（习题3.4 / 3.4 函数的应用 / 1.3 集合的基本运算 / 二、回顾与思考 / 探究3）。
    const CN_CHAPTER_NUM = { '一': 1, '二': 2, '三': 3, '四': 4, '五': 5, '六': 6, '七': 7, '八': 8, '九': 9, '十': 10 };

    // 只有书自己的编号（习题N.M / 复习参考题N）能当章锚点。
    // 「N. 选择题」「二、回顾与思考」这些的 N 不可信：实测「7. 选择题」的 7 是卷内块序号，
    // 它那 7 道题在 p183，明明落在第 5 章区间里。
    // 拆分「节名 · 栏目+单题序号」（例如《高中数学思想方法导引》的「第1节 公式法 · 例题1」），
    // 并剥离末尾单题号，避免 509 题炸出 509 个一题一夹。
    // 题目 -> 所属章号（null = 归不進任何章）与标准教材目录小节名
    const textbookChapterOf = new Map();
    const textbookSectionOf = new Map();

    // 人教A版《高中数学必修第一册》完整标准目录与原书页码区间（解决教材 OCR 小节名变成「练习/思考/2. 选择题/步骤长句」导致目录混乱）
    const PEP_A_COMPULSORY_1_CHAPTERS = {
      1: '第1章 集合与常用逻辑用语',
      2: '第2章 一元二次函数、方程和不等式',
      3: '第3章 函数的概念与性质',
      4: '第4章 指数函数与对数函数',
      5: '第5章 三角函数'
    };
    const PEP_A_COMPULSORY_1_SECTIONS = [
      { ch: 1, lo: 1, hi: 13, label: '1.1 集合的概念' },
      { ch: 1, lo: 14, hi: 16, label: '1.2 集合间的基本关系' },
      { ch: 1, lo: 17, hi: 21, label: '1.3 集合的基本运算' },
      { ch: 1, lo: 22, hi: 30, label: '1.4 充分条件与必要条件' },
      { ch: 1, lo: 31, hi: 39, label: '1.5 全称量词与存在量词' },
      { ch: 1, lo: 40, hi: 43, label: '本章小结与复习参考题1' },
      { ch: 2, lo: 44, hi: 50, label: '2.1 等式性质与不等式性质' },
      { ch: 2, lo: 51, hi: 56, label: '2.2 基本不等式' },
      { ch: 2, lo: 57, hi: 62, label: '2.3 二次函数与一元二次方程、不等式' },
      { ch: 2, lo: 63, hi: 66, label: '本章小结与复习参考题2' },
      { ch: 3, lo: 67, hi: 81, label: '3.1 函数的概念及其表示' },
      { ch: 3, lo: 82, hi: 94, label: '3.2 函数的基本性质' },
      { ch: 3, lo: 95, hi: 99, label: '3.3 幂函数' },
      { ch: 3, lo: 100, hi: 105, label: '3.4 函数的应用（一）' },
      { ch: 3, lo: 106, hi: 110, label: '本章小结与复习参考题3' },
      { ch: 4, lo: 111, hi: 117, label: '4.1 指数' },
      { ch: 4, lo: 118, hi: 127, label: '4.2 指数函数' },
      { ch: 4, lo: 128, hi: 135, label: '4.3 对数' },
      { ch: 4, lo: 136, hi: 148, label: '4.4 对数函数' },
      { ch: 4, lo: 149, hi: 164, label: '4.5 函数的应用（二）' },
      { ch: 4, lo: 165, hi: 168, label: '本章小结与复习参考题4' },
      { ch: 4, lo: 169, hi: 173, label: '数学建模 建立函数模型解决实际问题' },
      { ch: 5, lo: 174, hi: 183, label: '5.1 任意角和弧度制' },
      { ch: 5, lo: 184, hi: 193, label: '5.2 三角函数的概念' },
      { ch: 5, lo: 194, hi: 202, label: '5.3 诱导公式' },
      { ch: 5, lo: 203, hi: 221, label: '5.4 三角函数的图象与性质' },
      { ch: 5, lo: 222, hi: 237, label: '5.5 三角恒等变换' },
      { ch: 5, lo: 238, hi: 249, label: '5.6 函数 y=Asin(ωx+φ)' },
      { ch: 5, lo: 250, hi: 257, label: '5.7 三角函数的应用' },
      { ch: 5, lo: 258, hi: 320, label: '本章小结与复习参考题5' }
    ];

    function textbookChapterTitleOf(bookDoc, ch) {
      if (ch === null || ch === undefined) return '';
      if (bookDoc && PEP_A_COMPULSORY_1_CHAPTERS[ch]) {
        const title = parseTextbookTitle(bookDoc.name || bookDoc.filename);
        if (/必修\s*第?\s*(?:一|1)\s*册/.test(title.label) && !/^B版/.test(title.label)) {
          return PEP_A_COMPULSORY_1_CHAPTERS[ch];
        }
      }
      return '第' + ch + '章';
    }

    function chapterOfQuestion(q) {
      if (q && textbookChapterOf.has(q.id)) return textbookChapterOf.get(q.id);
      return null;
    }

    function sectionOfQuestion(q) {
      if (q && textbookSectionOf.has(q.id)) return textbookSectionOf.get(q.id);
      return null;
    }

    // 按页码区间把每道题落到章里：锚点章节区间互不重叠，区间外的归「其他小节」。
    function assignTextbookChapters(preloaded = null) {
      textbookChapterOf.clear();
      textbookSectionOf.clear();
      const books = papersData.filter(p => !p.folderHidden && (p.materialType || 'exam') === 'book' && (p.published || 0) > 0);
      if (!books.length) return;
      let byDocId = preloaded && preloaded.questionsByDocId;
      if (!byDocId) {
        byDocId = new Map();
        for (let i = 0; i < questionsData.length; i++) {
          const q = questionsData[i];
          if (!q || !q.documentId) continue;
          const docKey = String(q.documentId);
          let arr = byDocId.get(docKey);
          if (!arr) {
            arr = [];
            byDocId.set(docKey, arr);
          }
          arr.push(q);
        }
      }
      books.forEach(p => {
        const qs = byDocId.get(String(p.id)) || [];
        if (!qs.length) return;

        if (isPepACompulsory1Book(p, qs)) {
          qs.forEach(q => {
            const pg = (q.paperPage && q.paperPage > 0) ? q.paperPage : (q.sourcePage || 0);
            let matched = null;
            for (const entry of PEP_A_COMPULSORY_1_SECTIONS) {
              if (pg >= entry.lo && pg <= entry.hi) {
                matched = entry;
                break;
              }
            }
            if (matched) {
              textbookChapterOf.set(q.id, matched.ch);
              textbookSectionOf.set(q.id, matched.label);
            }
          });
          return;
        }

        const pages = qs.map(q => q.paperPage || 0).filter(n => n > 0);
        if (!pages.length) return;
        const minPage = Math.min.apply(null, pages);
        const maxPage = Math.max.apply(null, pages);

        const anchors = new Map();
        qs.forEach(q => {
          const c = strongChapterAnchor(q.section);
          const pg = q.paperPage || 0;
          if (c === null || !pg) return;
          const a = anchors.get(c) || { lo: Infinity, hi: -1 };
          a.lo = Math.min(a.lo, pg);
          a.hi = Math.max(a.hi, pg);
          anchors.set(c, a);
        });
        const chs = Array.from(anchors.keys()).sort((a, b) => a - b);
        if (!chs.length) return;

        const ranges = [];
        chs.forEach((c, i) => {
          const lo = (i === 0) ? minPage : anchors.get(c).lo;
          const hi = (i + 1 < chs.length) ? anchors.get(chs[i + 1]).lo - 1 : maxPage;
          ranges.push({ c: c, lo: lo, hi: hi });
        });

        qs.forEach(q => {
          const pg = q.paperPage || 0;
          let ch = null;
          for (const r of ranges) {
            if (pg >= r.lo && pg <= r.hi) { ch = r.c; break; }
          }
          textbookChapterOf.set(q.id, ch);
        });
      });
    }

    // 从资料名里拆出版本 / 册次。拆不出来的就保留原名，不替用户编出版本。
    function buildPlacedDocTreeNodesForParent(parentKey, inheritedMode = null, preloaded = null) {
      if (typeof papersData === 'undefined' || !Array.isArray(papersData)) return [];
      const targetParent = (!parentKey || parentKey === '__root__') ? 'section:folders' : String(parentKey);
      if (preloaded && preloaded.docsByEffectiveParent) {
        const placed = preloaded.docsByEffectiveParent.get(targetParent);
        if (!placed || !placed.length) return [];
      }
      const overrides = (preloaded && preloaded.overrides)
        || (typeof readDocFolderOverridesCached === 'function' ? readDocFolderOverridesCached() : readDocFolderOverrides());
      const foldersList = (preloaded && preloaded.foldersList)
        || (typeof readUserFoldersCached === 'function' ? readUserFoldersCached() : readUserFolders());
      const placements = (preloaded && preloaded.placements)
        || (typeof readDocPlacements === 'function' ? readDocPlacements({ _cached: true }) : {});
      const hasChapters = !!(preloaded && preloaded.chaptersAssigned);
      const nextPreloaded = (preloaded && preloaded.foldersList === foldersList && preloaded.overrides === overrides)
        ? Object.assign({}, preloaded, { chaptersAssigned: hasChapters })
        : { overrides, foldersList, placements, chaptersAssigned: hasChapters };
      const paperNodes = typeof buildPaperTreeNodes === 'function'
        ? buildPaperTreeNodes(inheritedMode, { targetParent, _preloaded: nextPreloaded })
        : [];
      const bookNodes = typeof buildTextbookTreeNodes === 'function'
        ? buildTextbookTreeNodes(inheritedMode, { targetParent, _preloaded: nextPreloaded, skipAssign: hasChapters })
        : [];
      return sortFolderTreeNodes(paperNodes.concat(bookNodes), inheritedMode || resolveFolderSortMode('section:folders'));
    }

    function buildTextbookTreeNodes(inheritedMode = null, opts = null) {
      const preloaded = opts && opts._preloaded;
      if (!(opts && opts.skipAssign) && typeof assignTextbookChapters === 'function') {
        assignTextbookChapters(preloaded);
      }
      const includeAll = !!(opts && opts.includeAllBooks);
      const targetParent = (opts && opts.targetParent) ? String(opts.targetParent) : 'group:books';
      const books = (preloaded && preloaded.docsByEffectiveParent && !includeAll)
        ? (preloaded.docsByEffectiveParent.get(targetParent) || []).filter(p => (p.materialType || 'exam') === 'book')
        : papersData.filter(p => !p.folderHidden && (p.published || 0) > 0 && (p.materialType || 'exam') === 'book');
      if (!books.length) return [];
      const overrides = (preloaded && preloaded.overrides)
        || (typeof readDocFolderOverridesCached === 'function' ? readDocFolderOverridesCached() : readDocFolderOverrides());
      const foldersList = (preloaded && preloaded.foldersList)
        || (typeof readUserFoldersCached === 'function' ? readUserFoldersCached() : readUserFolders());
      const placements = (preloaded && preloaded.placements)
        || (typeof readDocPlacements === 'function' ? readDocPlacements({ _cached: true }) : {});
      const preloadedCtx = (preloaded && preloaded.foldersList === foldersList && preloaded.overrides === overrides)
        ? preloaded
        : Object.assign({}, preloaded || {}, { overrides, foldersList, placements });
      const customTreeDocsSet = preloaded && preloaded.customTreeDocsSet;
      const booksGroupMode = inheritedMode || getExplicitFolderSortMode('group:books') || resolveFolderSortMode('section:folders');
      const nodes = [];
      books.forEach(p => {
        if (!includeAll && !(preloaded && preloaded.docsByEffectiveParent) && typeof getEffectiveDocParentId === 'function') {
          const eff = getEffectiveDocParentId(p.id, 'book', foldersList, placements);
          if (eff !== targetParent) return;
        }
        const docKey = String(p.id);
        let qs;
        if (preloaded && preloaded.questionsByDocId) {
          const ovEntry = overrides[docKey] || {};
          const addedList = Array.isArray(ovEntry.added) ? ovEntry.added : [];
          const removedSet = ovEntry._removedSet || (Array.isArray(ovEntry.removed) ? new Set(ovEntry.removed.map(String)) : null);
          const direct = preloaded.questionsByDocId.get(docKey) || [];
          if (!addedList.length && (!removedSet || !removedSet.size)) {
            qs = direct.slice();
          } else {
            const seen = new Set();
            const addedSet = ovEntry._addedSet || new Set(addedList.map(String));
            qs = [];
            for (let qi = 0; qi < direct.length; qi++) {
              const q = direct[qi];
              const qidStr = String(q.id);
              if (addedSet.has(qidStr) || !removedSet || !removedSet.has(qidStr)) {
                if (!seen.has(qidStr)) {
                  seen.add(qidStr);
                  qs.push(q);
                }
              }
            }
            for (let ai = 0; ai < addedList.length; ai++) {
              const qidStr = String(addedList[ai]);
              if (!seen.has(qidStr)) {
                const q = preloaded.questionById ? preloaded.questionById.get(qidStr) : null;
                if (q) {
                  seen.add(qidStr);
                  qs.push(q);
                }
              }
            }
          }
        } else {
          qs = questionsData.filter(q => isQuestionInDocFolder(q, p.id, overrides));
        }
        const docSet = collectDocFolderQuestionIds(p.id, overrides, foldersList, null, preloadedCtx);
        const bookNodeId = 'book:' + p.id;
        const explicitBookMode = getExplicitFolderSortMode(bookNodeId);
        const attached = buildUserFolderTreeNodesForParent(bookNodeId, explicitBookMode || booksGroupMode, preloadedCtx);
        const childDocs = typeof buildPlacedDocTreeNodesForParent === 'function'
          ? buildPlacedDocTreeNodesForParent(bookNodeId, explicitBookMode || booksGroupMode, Object.assign({}, preloadedCtx, { chaptersAssigned: true }))
          : [];
        const customTree = (typeof isCustomTreeDoc === 'function') && isCustomTreeDoc(p.id, customTreeDocsSet);
        if (!qs.length && !docSet.size && !(customTree && (attached.length || childDocs.length))) return;

        const title = parseTextbookTitle(p.name || p.filename);
        const latestPubMs = p && p.latestPublishedAt ? Date.parse(p.latestPublishedAt) : 0;
        const docCreatedMs = Math.max(folderCreatedAtMs(p), Number.isFinite(latestPubMs) ? latestPubMs : 0);
        const chapNodes = [];

        if (!customTree) {
          const bookOv = overrides[String(p.id)] || { added: [], removed: [] };
          const secOverrides = (bookOv && bookOv.sections && typeof bookOv.sections === 'object') ? bookOv.sections : {};
          const hasNumericChapters = qs.some(q => {
            const secOv = secOverrides[String(q.id)];
            if (secOv) return secOv.chapterNo !== null && secOv.chapterNo !== undefined;
            return chapterOfQuestion(q) !== null;
          });
          const useCompoundHierarchy = !hasNumericChapters && isCompoundBookQuestions(qs);

          if (useCompoundHierarchy) {
            // 复合教辅（如《高中数学思想方法导引》）：第一层直接建 72 节，第二层按栏目聚合（例题/变式/巩固练习）
            const groupMap = new Map();
            qs.forEach((q, qIdx) => {
              const secOv = secOverrides[String(q.id)];
              const parts = parseBookSectionParts(q.section);
              const groupName = secOv ? String(secOv.chapterGroupName || '') : (parts.isCompound ? parts.groupName : '');
              const subName = secOv ? String(secOv.sectionName || '') : (parts.isCompound ? parts.subName : parts.raw);
              const ck = secOv
                ? String(secOv.chapterKey || (groupName ? textbookGroupKey(groupName) : 'none'))
                : (groupName ? textbookGroupKey(groupName) : 'none');
              const pageNo = (q.paperPage && q.paperPage > 0)
                ? q.paperPage
                : ((q.sourcePage && q.sourcePage > 0) ? q.sourcePage : Infinity);
              const numVal = (q.number !== null && q.number !== undefined && q.number !== '' && Number.isFinite(Number(q.number)))
                ? Number(q.number)
                : (qIdx + 1);
              const pubMs = q.publishedAt ? Date.parse(q.publishedAt) : NaN;
              const qCreatedMs = Number.isFinite(pubMs) ? pubMs : docCreatedMs;
              if (!groupMap.has(ck)) {
                groupMap.set(ck, { groupName, minPage: pageNo, minSeq: numVal, subs: new Map() });
              }
              const gInfo = groupMap.get(ck);
              if (pageNo < gInfo.minPage) gInfo.minPage = pageNo;
              if (numVal < gInfo.minSeq) gInfo.minSeq = numVal;
              const prevSub = gInfo.subs.get(subName);
              if (!prevSub) {
                gInfo.subs.set(subName, { count: 1, minPage: pageNo, minSeq: numVal, maxCreatedMs: qCreatedMs });
              } else {
                prevSub.count += 1;
                if (pageNo < prevSub.minPage) prevSub.minPage = pageNo;
                if (numVal < prevSub.minSeq) prevSub.minSeq = numVal;
                if (qCreatedMs > prevSub.maxCreatedMs) prevSub.maxCreatedMs = qCreatedMs;
              }
            });

            groupMap.forEach((gInfo, ck) => {
              const chapCount = Array.from(gInfo.subs.values()).reduce((s, info) => s + info.count, 0);
              if (!chapCount) return;
              const chapLabel = gInfo.groupName || '其他小节';
              const chapNodeId = 'bookchap:' + p.id + ':' + ck;
              const explicitChapMode = getExplicitFolderSortMode(chapNodeId) || explicitBookMode;

              let secNodes = Array.from(gInfo.subs.entries()).map(([subName, info]) => {
                const secSlug = subName ? textbookGroupKey(subName).slice(2) : 'empty';
                const secCreatedMs = info.maxCreatedMs || docCreatedMs;
                return {
                  id: 'booksec:' + p.id + ':' + ck + ':' + secSlug,
                  type: 'booksection',
                  label: subName || '（未标注栏目）',
                  pathLabel: title.label + ' › ' + chapLabel + ' › ' + (subName || '（未标注栏目）'),
                  icon: '📁',
                  paperId: p.id,
                  chapterNo: null,
                  chapterKey: ck,
                  chapterGroupName: gInfo.groupName,
                  sectionName: subName,
                  sectionMatchMode: 'sub',
                  count: info.count,
                  minPage: info.minPage,
                  minSeq: info.minSeq,
                  createdAtMs: secCreatedMs,
                  createdLabel: formatFolderCreatedLabel(secCreatedMs),
                  children: []
                };
              });

              if (explicitChapMode) {
                secNodes = sortFolderTreeNodes(secNodes, explicitChapMode);
              } else {
                secNodes.sort((a, b) => {
                  const aEmpty = !a.sectionName;
                  const bEmpty = !b.sectionName;
                  if (aEmpty !== bEmpty) return aEmpty ? 1 : -1;
                  if (a.minPage !== b.minPage) return a.minPage - b.minPage;
                  if (a.minSeq !== b.minSeq) return a.minSeq - b.minSeq;
                  return compareNaturalZhLabels(a.label, b.label);
                });
              }

              const chapCreatedMs = secNodes.reduce((mx, s) => Math.max(mx, s.createdAtMs || 0), docCreatedMs);
              chapNodes.push({
                id: chapNodeId,
                type: 'bookchapter',
                label: chapLabel,
                pathLabel: title.label + ' › ' + chapLabel,
                icon: folderIconFor(chapNodeId, secNodes.length > 0),
                paperId: p.id,
                chapterNo: null,
                chapterKey: ck,
                chapterGroupName: gInfo.groupName,
                count: chapCount,
                minPage: gInfo.minPage,
                minSeq: gInfo.minSeq,
                createdAtMs: chapCreatedMs,
                createdLabel: formatFolderCreatedLabel(chapCreatedMs),
                children: secNodes
              });
            });

            if (!explicitBookMode) {
              chapNodes.sort((a, b) => {
                const aNone = a.chapterKey === 'none';
                const bNone = b.chapterKey === 'none';
                if (aNone !== bNone) return aNone ? 1 : -1;
                if (a.minPage !== b.minPage) return a.minPage - b.minPage;
                return compareNaturalZhLabels(a.label, b.label);
              });
            }
          } else {
            // 章 -> 小节 -> 统计元信息（章归属按页码锚定算，小节默认按书内页码与自然序排列）
            const useTocSections = qs.some(q => sectionOfQuestion(q) !== null);
            const chapMap = new Map();
            qs.forEach((q, qIdx) => {
              const secOv = secOverrides[String(q.id)];
              const tocSec = (!secOv && useTocSections) ? sectionOfQuestion(q) : null;
              const sec = secOv ? String(secOv.sectionName || '').trim() : String(tocSec || q.section || '').trim();
              const ch = secOv
                ? ((secOv.chapterNo !== null && secOv.chapterNo !== undefined)
                  ? secOv.chapterNo
                  : (secOv.chapterKey && secOv.chapterKey !== 'none' && Number.isFinite(Number(secOv.chapterKey)) ? Number(secOv.chapterKey) : null))
                : chapterOfQuestion(q);
              const ck = secOv
                ? String(secOv.chapterKey || ((ch === null || ch === undefined) ? 'none' : String(ch)))
                : ((ch === null || ch === undefined) ? 'none' : String(ch));
              if (!chapMap.has(ck)) chapMap.set(ck, new Map());
              const sm = chapMap.get(ck);
              const pageNo = (q.paperPage && q.paperPage > 0)
                ? q.paperPage
                : ((q.sourcePage && q.sourcePage > 0) ? q.sourcePage : Infinity);
              const numVal = (q.number !== null && q.number !== undefined && q.number !== '' && Number.isFinite(Number(q.number)))
                ? Number(q.number)
                : (qIdx + 1);
              const pubMs = q.publishedAt ? Date.parse(q.publishedAt) : NaN;
              const qCreatedMs = Number.isFinite(pubMs) ? pubMs : docCreatedMs;
              const prev = sm.get(sec);
              if (!prev) {
                sm.set(sec, { count: 1, minPage: pageNo, minSeq: numVal, maxCreatedMs: qCreatedMs, isTocSec: Boolean(tocSec) });
              } else {
                prev.count += 1;
                if (pageNo < prev.minPage) prev.minPage = pageNo;
                if (numVal < prev.minSeq) prev.minSeq = numVal;
                if (qCreatedMs > prev.maxCreatedMs) prev.maxCreatedMs = qCreatedMs;
              }
            });

            Array.from(chapMap.keys())
              .sort((a, b) => (a === 'none' ? 1 : b === 'none' ? -1 : Number(a) - Number(b)))
              .forEach(ck => {
                const sm = chapMap.get(ck);
                const ch = (ck === 'none') ? null : Number(ck);
                const chapCount = Array.from(sm.values()).reduce((s, info) => s + info.count, 0);
                if (!chapCount) return;          // 0 题的章不渲染：点进去是死路
                const chapLabel = ch === null
                  ? (chapMap.size === 1 ? '目录小节' : '其他小节')
                  : textbookChapterTitleOf(p, ch);
                const chapNodeId = 'bookchap:' + p.id + ':' + ck;
                const explicitChapMode = getExplicitFolderSortMode(chapNodeId) || explicitBookMode;

                let secNodes = Array.from(sm.entries()).map(([sec, info]) => {
                  // 生成与排序位置无关的稳定小节 ID，切换排序后选中态不丢失
                  const secSlug = sec ? textbookGroupKey(sec).slice(2) : 'empty';
                  const secCreatedMs = info.maxCreatedMs || docCreatedMs;
                  return {
                    id: 'booksec:' + p.id + ':' + ck + ':' + secSlug,
                    type: 'booksection',
                    label: sec || '（未标注小节）',
                    pathLabel: title.label + ' › ' + chapLabel + ' › ' + (sec || '（未标注小节）'),
                    icon: '📁',
                    paperId: p.id,
                    chapterNo: ch,
                    chapterKey: ck,
                    chapterGroupName: '',
                    sectionName: sec,
                    sectionMatchMode: info.isTocSec ? 'toc_section' : 'exact',
                    count: info.count,
                    minPage: info.minPage,
                    minSeq: info.minSeq,
                    createdAtMs: secCreatedMs,
                    createdLabel: formatFolderCreatedLabel(secCreatedMs),
                    children: []
                  };
                });

                if (explicitChapMode) {
                  secNodes = sortFolderTreeNodes(secNodes, explicitChapMode);
                } else {
                  secNodes.sort((a, b) => {
                    const aEmpty = !a.sectionName;
                    const bEmpty = !b.sectionName;
                    if (aEmpty !== bEmpty) return aEmpty ? 1 : -1;
                    if (a.minPage !== b.minPage) return a.minPage - b.minPage;
                    if (a.minSeq !== b.minSeq) return a.minSeq - b.minSeq;
                    return compareNaturalZhLabels(a.label, b.label);
                  });
                }

                const chapCreatedMs = secNodes.reduce((mx, s) => Math.max(mx, s.createdAtMs || 0), docCreatedMs);
                chapNodes.push({
                  id: chapNodeId,
                  type: 'bookchapter',
                  label: chapLabel,
                  pathLabel: title.label + ' › ' + chapLabel,
                  icon: folderIconFor(chapNodeId, secNodes.length > 0),
                  paperId: p.id,
                  chapterNo: ch,
                  chapterKey: ck,
                  chapterGroupName: '',
                  count: chapCount,
                  createdAtMs: chapCreatedMs,
                  createdLabel: formatFolderCreatedLabel(chapCreatedMs),
                  children: secNodes
                });
              });
          }
        }

        const combined = chapNodes.concat(attached).concat(childDocs);
        const bookChildren = explicitBookMode
          ? sortFolderTreeNodes(combined, explicitBookMode)
          : (customTree ? sortFolderTreeNodes(combined, booksGroupMode) : combined);
        const ov = overrides[String(p.id)] || { added: [], removed: [] };
        const delta = (Array.isArray(ov.added) ? ov.added.length : 0) - (Array.isArray(ov.removed) ? ov.removed.length : 0);
        const adjustedPublished = Math.max(0, Number(p.published || qs.length) + delta);
        const count = Math.max(adjustedPublished, docSet.size);
        const placement = placements[String(p.id)];
        const sortRaw = placement ? Number(placement.sortOrder) : NaN;
        nodes.push({
          id: bookNodeId,
          type: 'book',
          label: title.label,
          pathLabel: title.label,
          icon: folderIconFor(bookNodeId, bookChildren.length > 0),
          paperId: p.id,
          count,
          customTree,
          createdAtMs: docCreatedMs,
          createdLabel: formatFolderCreatedLabel(docCreatedMs),
          sortOrder: Number.isFinite(sortRaw) ? sortRaw : undefined,
          children: bookChildren
        });
      });
      return sortFolderTreeNodes(nodes, booksGroupMode);
    }

    function buildFolderTreePreloadContext(opts = null) {
      const overrides = (opts && opts.overrides)
        || (typeof readDocFolderOverridesCached === 'function' ? readDocFolderOverridesCached() : readDocFolderOverrides());
      const foldersList = (opts && opts.foldersList)
        || (typeof readUserFoldersCached === 'function' ? readUserFoldersCached() : readUserFolders());
      const placements = (opts && opts.placements)
        || (typeof readDocPlacements === 'function' ? readDocPlacements({ _cached: true }) : {});
      const customTreeDocsSet = (opts && opts.customTreeDocsSet)
        || (typeof readCustomTreeDocs === 'function' ? readCustomTreeDocs({ _asSet: true }) : new Set());
      const questionsByDocId = new Map();
      const questionById = new Map();
      const qsList = typeof questionsData !== 'undefined' && Array.isArray(questionsData) ? questionsData : [];
      for (let i = 0; i < qsList.length; i++) {
        const q = qsList[i];
        if (!q) continue;
        if (q.id !== undefined && q.id !== null) questionById.set(String(q.id), q);
        const docId = q.documentId ? String(q.documentId) : '';
        if (!docId) continue;
        let arr = questionsByDocId.get(docId);
        if (!arr) {
          arr = [];
          questionsByDocId.set(docId, arr);
        }
        arr.push(q);
      }
      const docsByEffectiveParent = new Map();
      const docsList = typeof papersData !== 'undefined' && Array.isArray(papersData) ? papersData : [];
      const hasEff = typeof getEffectiveDocParentId === 'function';
      for (let i = 0; i < docsList.length; i++) {
        const p = docsList[i];
        if (!p || p.folderHidden || (p.published || 0) <= 0) continue;
        const mtype = p.materialType || 'exam';
        const eff = hasEff ? getEffectiveDocParentId(p.id, mtype, foldersList, placements) : (mtype === 'book' ? 'group:books' : 'group:papers');
        let bucket = docsByEffectiveParent.get(eff);
        if (!bucket) {
          bucket = [];
          docsByEffectiveParent.set(eff, bucket);
        }
        bucket.push(p);
      }
      const userChildMap = typeof buildUserFolderChildMap === 'function' ? buildUserFolderChildMap(foldersList) : null;
      return {
        overrides,
        foldersList,
        placements,
        customTreeDocsSet,
        questionsByDocId,
        questionById,
        docsByEffectiveParent,
        userChildMap,
        docQidsMemo: new Map(),
        userFolderQidsMemo: new Map(),
        chaptersAssigned: Boolean(opts && opts.chaptersAssigned),
      };
    }

    function getFolderTreeRoots() {
      const treePreload = typeof buildFolderTreePreloadContext === 'function'
        ? buildFolderTreePreloadContext({ chaptersAssigned: true })
        : null;
      if (typeof assignTextbookChapters === 'function') assignTextbookChapters(treePreload);
      const allLibraryCount = (
        ((typeof libraryBackgroundPending !== 'undefined' && libraryBackgroundPending) ||
          (typeof libraryOnDemandMode !== 'undefined' && libraryOnDemandMode)) &&
        typeof libraryTotalCount === 'number' &&
        libraryTotalCount > questionsData.length
      ) ? libraryTotalCount : questionsData.length;
      const roots = [];
      roots.push({ id: 'all', type: 'all', label: '全部题库', icon: '\u{1F4DA}', count: allLibraryCount, children: [] });

      // 收藏试题：常驻置顶展示，无论数量是否为 0 均展示，图标采用矢量爱心彻底区分评分五角星
      roots.push({ 
        id: 'smart:favorites', 
        type: 'smart', 
        smartKey: 'favorites', 
        label: '我收藏的试题', 
        icon: getHeartIconSvg(true, 'w-3.5 h-3.5'), 
        count: favoritesSet.size, 
        children: [] 
      });
      const recentTreeWin = (typeof filterState !== 'undefined' && filterState && filterState.smartFilter === 'recent')
        ? (typeof resolveRecentWindowKey === 'function' ? resolveRecentWindowKey(filterState.recentWindow) : (filterState.recentWindow || '30d'))
        : (typeof readPreferredRecentWindow === 'function' ? readPreferredRecentWindow() : '30d');
      const recentOnlyOneNoteActive = Boolean(
        typeof filterState !== 'undefined' && filterState && filterState.smartFilter === 'recent' && filterState.recentOnlyOneNote
      );
      const recentTreeCount = typeof countRecentViewedQuestions === 'function'
        ? countRecentViewedQuestions(recentTreeWin, { onlyOneNote: recentOnlyOneNoteActive })
        : (typeof readRecentQuestions === 'function' ? readRecentQuestions().length : 0);
      const recentTreeWinLabel = typeof recentWindowLabel === 'function'
        ? recentWindowLabel(recentTreeWin)
        : '近 30 天';
      roots.push({
        id: 'smart:recent',
        type: 'smart',
        smartKey: 'recent',
        label: '最近浏览',
        icon: '🕑',
        count: recentTreeCount,
        createdLabel: '当前时间范围：' + recentTreeWinLabel + (recentOnlyOneNoteActive ? ' · 仅 OneNote 做题' : ''),
        children: []
      });
      // 资源社区：和 Eagle 一样放在左栏快捷视图里，点开是站内弹窗，不改变题库筛选。
      roots.push({
        id: 'action:community',
        type: 'action',
        actionKey: 'community',
        label: '资源社区',
        icon: '🌐',
        count: '',
        children: []
      });

      // 标签紧挨「最近浏览」：常用入口靠上，别沉到文件夹后面。
      // 分区/分组/标签节点右侧数字一律 = 正式贴题的去重题数（与点选浏览一致）
      const tagIndexMap = typeof buildQuestionTagIndexMap === 'function' ? buildQuestionTagIndexMap() : null;
      const knowTags = buildTagTreeNodes('knowledge', { includeEmpty: true, tagIndexMap });
      const methTags = buildTagTreeNodes('method', { includeEmpty: true, tagIndexMap });
      const customTags = buildTagTreeNodes('custom', { includeEmpty: true, tagIndexMap });
      const knowTagIds = tagCatalogue.filter(t => t.kind === 'knowledge' && t.active !== false).map(t => t.id);
      const methTagIds = tagCatalogue.filter(t => t.kind === 'method' && t.active !== false).map(t => t.id);
      const customTagIds = tagCatalogue.filter(t => t.kind === 'custom' && t.active !== false).map(t => t.id);
      const knowQuestionCount = countQuestionsForTagIdSet(knowTagIds, tagIndexMap);
      const methQuestionCount = countQuestionsForTagIdSet(methTagIds, tagIndexMap);
      const customQuestionCount = countQuestionsForTagIdSet(customTagIds, tagIndexMap);
      const tagsSectionMode = resolveFolderSortMode('section:tags');
      const tagSectionChildren = sortFolderTreeNodes([
        {
          id: 'group:knowledge',
          type: 'group',
          label: '知识点',
          icon: '\u{1F3F7}',
          count: knowQuestionCount,
          tagKind: 'knowledge',
          createdAtMs: 0,
          createdLabel: '已贴题 ' + knowQuestionCount + ' 道 · 考点标签 ' + knowTagIds.length + ' 个',
          children: knowTags
        },
        {
          id: 'group:method',
          type: 'group',
          label: '解题方法',
          icon: '\u{1F9E9}',
          count: methQuestionCount,
          tagKind: 'method',
          createdAtMs: 0,
          createdLabel: '已贴题 ' + methQuestionCount + ' 道 · 方法标签 ' + methTagIds.length + ' 个',
          children: methTags
        },
        {
          id: 'group:custom',
          type: 'group',
          label: '自定义',
          icon: '\u{1F516}',
          count: customQuestionCount,
          tagKind: 'custom',
          createdAtMs: 0,
          createdLabel: '已贴题 ' + customQuestionCount + ' 道 · 自定义标签 ' + customTagIds.length + ' 个',
          children: customTags
        }
      ], tagsSectionMode);
      roots.push({
        id: 'section:tags',
        type: 'section',
        sectionKind: 'tags',
        label: '标签',
        icon: '\u{1F4D3}',
        count: countQuestionsForTagIdSet(knowTagIds.concat(methTagIds, customTagIds), tagIndexMap),
        actionLabel: '+',
        actionTitle: '新建标签（知识点 ' + knowTagIds.length + ' · 方法 ' + methTagIds.length + ' · 自定义 ' + customTagIds.length + '）',
        actionCall: 'event.stopPropagation(); promptCreateTreeTag(null, null)',
        children: tagSectionChildren
      });

      // NOTE: OneNote / 未分类 / 待补充考点标签 / AI核对 / 随机模式 / 标签管理中心 / 回收站
      // 已统一折叠收纳至左上角 ≡ 应用主菜单 (#eagleAppMainMenu)，避免左侧边栏冗长与功能重复。

      // 🔖 智能文件夹（动态筛选条件保存）
      const customSmartList = readCustomSmartFolders();
      const customSmartNodes = buildCustomSmartFolderTreeNodes();
      roots.push({
        id: 'section:custom',
        type: 'section',
        sectionKind: 'custom',
        label: '智能文件夹',
        icon: '🔖',
        count: customSmartList.length,
        folderCount: customSmartList.length,
        actionLabel: '+',
        actionTitle: '将当前筛选保存为智能文件夹',
        actionCall: 'event.stopPropagation(); saveCurrentAsSmartFolder(null)',
        // 空着就空着：靠分区右侧 + 新建，不再塞「组合筛选后点击 + …」说明行。
        children: customSmartNodes
      });

      // 📁 文件夹（Eagle 统一文件夹分组：自定义文件夹 + 试卷 + 教材版本，均支持建子文件夹/拖放/右键删除）
      const folderSectionMode = resolveFolderSortMode('section:folders');
      const papersGroupMode = getExplicitFolderSortMode('group:papers') || folderSectionMode;
      const booksGroupMode = getExplicitFolderSortMode('group:books') || folderSectionMode;
      const rootPlacedDocs = typeof buildPlacedDocTreeNodesForParent === 'function'
        ? buildPlacedDocTreeNodesForParent('section:folders', folderSectionMode, treePreload || { chaptersAssigned: true })
        : [];
      const folderChildren = sortFolderTreeNodes(
        buildUserFolderTreeNodes(folderSectionMode, treePreload).concat(rootPlacedDocs),
        folderSectionMode
      );
      const papers = buildPaperTreeNodes(papersGroupMode, treePreload ? { _preloaded: treePreload } : null);
      const paperGroupSubfolders = buildUserFolderTreeNodesForParent('group:papers', papersGroupMode, treePreload);
      if (papers.length || paperGroupSubfolders.length) {
        // 试卷与挂在「试卷」下的自建夹一起按当前排序键排，避免自建夹永远沉底。
        const paperKids = sortFolderTreeNodes(papers.concat(paperGroupSubfolders), papersGroupMode);
        folderChildren.push({
          id: 'group:papers',
          type: 'group',
          label: '试卷',
          icon: folderIconFor('group:papers', paperKids.length > 0),
          count: papers.reduce((s, p) => s + p.count, 0),
          children: paperKids
        });
      }

      const books = buildTextbookTreeNodes(booksGroupMode, Object.assign({ skipAssign: true }, treePreload ? { _preloaded: treePreload } : {}));
      const bookGroupSubfolders = buildUserFolderTreeNodesForParent('group:books', booksGroupMode, treePreload);
      if (books.length || bookGroupSubfolders.length) {
        const bookKids = sortFolderTreeNodes(books.concat(bookGroupSubfolders), booksGroupMode);
        folderChildren.push({
          id: 'group:books',
          type: 'group',
          label: '教材版本',
          icon: folderIconFor('group:books', bookKids.length > 0),
          count: books.reduce((s, b) => s + b.count, 0),
          children: bookKids
        });
      }

      // 父资料已经不在列表里的自建夹（书被归档、临时不在数据里）：单开一栏，
      // 不能混进根级文件夹，否则删一本书就等于把整棵章节树倒进「文件夹」。
      const detachedSubfolders = buildUserFolderTreeNodesForParent('__detached__', folderSectionMode, treePreload);
      if (detachedSubfolders.length) {
        folderChildren.push({
          id: 'group:detached',
          type: 'group',
          label: '原资料已归档',
          icon: folderIconFor('group:detached', detachedSubfolders.length > 0),
          count: detachedSubfolders.reduce((s, n) => s + (n.count || 0), 0),
          children: sortFolderTreeNodes(detachedSubfolders, folderSectionMode)
        });
      }

      const allPublishedDocsCount = papersData.filter(p => !p.folderHidden && (p.published || 0) > 0).length;
      const totalFolderCount = ((treePreload && treePreload.foldersList) ? treePreload.foldersList.length : readUserFolders().length) + allPublishedDocsCount;
      roots.push({
        id: 'section:folders',
        type: 'section',
        sectionKind: 'folders',
        label: '文件夹',
        icon: '📁',
        count: allLibraryCount,
        folderCount: totalFolderCount,
        actionLabel: '+',
        actionTitle: '新建文件夹',
        actionCall: 'event.stopPropagation(); createUserFolder(null)',
        children: folderChildren
      });

      return roots;
    }

    function renderFolderTreeNode(node, depth, parentId = null) {
      folderNodeRegistry.set(node.id, node);
      folderParentRegistry.set(node.id, parentId);
      const hasKids = !!(node.children && node.children.length);
      const isExpanded = folderTreeState.expanded.has(node.id);
      const isActive = folderTreeState.activeId === node.id;
      const kw = folderTreeState.search;
      const safeNodeId = escapeInlineJsArg(node.id);

      if (node.type === 'hint') {
        if (kw) return '';
        let act = 'saveCurrentAsSmartFolder(null)';
        if (node.hintAction === 'create_uf') act = 'createUserFolder(null)';
        else if (node.hintAction === 'create_tag_knowledge') act = "promptCreateTreeTag(null, 'knowledge')";
        else if (node.hintAction === 'create_tag_method') act = "promptCreateTreeTag(null, 'method')";
        else if (node.hintAction === 'create_csf') act = 'saveCurrentAsSmartFolder(null)';
        return `<div onclick="${act}" class="flex items-center gap-1.5 rounded-md px-2 py-1 text-[10px] text-slate-400 hover:text-emerald-700 hover:bg-slate-100/80 cursor-pointer select-none"><span class="opacity-70">${node.icon}</span><span class="truncate">${escapeHtml(node.label)}</span></div>`;
      }

      let selfMatch = !kw || String(node.label).toLowerCase().includes(kw);
      let kidsHtml = '';
      if (hasKids) {
        const nextDepth = node.type === 'section' ? depth : depth + 1;
        const kidHtmls = [];
        node.children.forEach(c => {
          const h = renderFolderTreeNode(c, nextDepth, node.id);
          if (h) { kidHtmls.push(h); if (c.type !== 'hint') selfMatch = true; }
        });
        if (isExpanded || kw) {
          const wrapClass = node.type === 'section'
            ? 'space-y-0.5 mt-0.5'
            : 'ml-2.5 border-l border-slate-200 pl-1 space-y-0.5';
          kidsHtml = '<div class="' + wrapClass + '" data-ftree-kids="' + escapeHtml(node.id) + '">' + kidHtmls.join('') + '</div>';
        }
      }
      if (!selfMatch) return '';

      if (node.type === 'section') {
        const dropAttr = (node.sectionKind === 'folders' || node.sectionKind === 'custom')
          ? ` ondragover="handleFolderDragOver(event, '${safeNodeId}', this)" ondragleave="handleFolderDragLeave(event, this)" ondrop="handleFolderDrop(event, '${safeNodeId}', this)"`
          : '';
        const actionBtn = node.actionCall
          ? `<button onclick="${node.actionCall}" class="eagle-tree-action-btn w-4 h-4 rounded flex items-center justify-center text-slate-400 hover:text-emerald-700 hover:bg-emerald-50 text-xs font-bold leading-none cursor-pointer"${node.actionTitle ? ` data-tip-title="${escapeHtml(node.actionTitle)}"` : ''}>${node.actionLabel || '+'}</button>`
          : '';
        const sectionCount = node.folderCount !== undefined ? node.folderCount : node.count;
        const sectionCountLabel = (sectionCount !== null && sectionCount !== undefined && sectionCount !== '')
          ? ` (${sectionCount})`
          : '';
        return `<div id="ftree-${escapeHtml(node.id)}" class="mt-2 pt-1.5 border-t border-slate-200/70 first:mt-0 first:pt-0 first:border-t-0">` +
          `<div class="flex items-center justify-between px-1.5 py-0.5 rounded text-[10px] font-bold text-slate-400 hover:text-slate-700 hover:bg-slate-100/60 select-none" data-folder-drop="${escapeHtml(node.id)}" oncontextmenu="handleFolderTreeContextMenu(event, '${safeNodeId}')"${dropAttr}>` +
            `<div class="flex items-center gap-1 min-w-0 cursor-pointer flex-1" onclick="toggleFolderNode('${safeNodeId}')">` +
              `<span class="w-3 inline-flex items-center justify-center text-[9px]">${isExpanded ? '▾' : '▸'}</span>` +
              `<span class="truncate tracking-wide">${escapeHtml(node.label)}${sectionCountLabel}</span>` +
            `</div>` +
            `<div class="flex items-center gap-1 shrink-0">` +
              actionBtn +
            `</div>` +
          `</div>` +
          kidsHtml +
        `</div>`;
      }

      if (node.type === 'trash') {
        const trashCls = isActive
          ? 'bg-red-50 text-red-700 font-semibold border border-red-200/70'
          : 'text-slate-600 hover:bg-red-50/50 hover:text-red-700';
        const badgeCls = isActive
          ? 'text-red-700'
          : (node.count > 0 ? 'text-red-500 font-semibold' : 'text-slate-400');
        return `<div class="flex items-center justify-between rounded-md px-1.5 py-1 transition-colors cursor-pointer ${trashCls}" onclick="applyFolderNode('${safeNodeId}')" oncontextmenu="handleFolderTreeContextMenu(event, '${safeNodeId}')">` +
          `<div class="flex items-center gap-1 min-w-0 flex-1">` +
            `<span class="w-3 inline-block shrink-0"></span>` +
            `<span class="text-[11px] shrink-0">${node.icon}</span>` +
            `<span class="truncate text-[11px]">${escapeHtml(node.label)}</span>` +
          `</div>` +
          `<span class="font-mono text-[10px] shrink-0 ml-1 ${badgeCls}">${node.count}</span>` +
        `</div>`;
      }

      const arrow = hasKids
        ? '<span onclick="event.stopPropagation(); toggleFolderNode(\'' + safeNodeId + '\', event)" class="w-3 h-3 inline-flex items-center justify-center text-slate-400 hover:text-slate-700 cursor-pointer select-none shrink-0">' + (isExpanded ? '▾' : '▸') + '</span>'
        : '<span class="w-3 inline-block shrink-0"></span>';

      const canDragFolder = (node.type === 'userfolder' || node.type === 'custom' || node.type === 'tag' || node.type === 'paper' || node.type === 'book');
      const canAcceptDrop = (
        node.type === 'userfolder' ||
        node.type === 'custom' ||
        node.type === 'paper' ||
        node.type === 'book' ||
        node.type === 'tag' ||
        (node.type === 'group' && (node.id === 'group:papers' || node.id === 'group:books'))
      );
      const dragAttr = canDragFolder
        ? ` draggable="true" ondragstart="handleFolderDragStart(event, '${safeNodeId}')" ondragend="handleFolderDragEnd(event)"`
        : '';
      const dropAttr = canAcceptDrop
        ? ` ondragover="handleFolderDragOver(event, '${safeNodeId}', this)" ondragleave="handleFolderDragLeave(event, this)" ondrop="handleFolderDrop(event, '${safeNodeId}', this)"`
        : '';
      const countDisplay = (node.count === '' || node.count === null || node.count === undefined) ? '' : node.count;
      const fullPathParts = [];
      {
        let curPathId = node.id;
        const seenPathIds = new Set();
        while (curPathId && !seenPathIds.has(curPathId)) {
          seenPathIds.add(curPathId);
          const pathNode = folderNodeRegistry.get(curPathId);
          if (!pathNode) break;
          if (pathNode.type !== 'section') {
            const pathLabel = String(pathNode.label || '').trim();
            if (pathLabel) fullPathParts.unshift(pathLabel);
          }
          curPathId = folderParentRegistry.get(curPathId);
        }
      }
      // 有上级路径就把「路径：…」带进气泡正文。
      // 注意类型名是 bookchapter / booksection（没有下划线）—— 早先写成
      // book_chapter / book_section，导致章、节这两类节点的路径永远算不出来，
      // 气泡里只剩一个时间戳。
      const pathTipTypes = ['userfolder', 'paper', 'book', 'bookchapter', 'booksection', 'custom'];
      const hasParentPath = fullPathParts.length > 1 && pathTipTypes.includes(node.type);
      // 「被挡住才弹」是用户定的规矩，所以章、节只带路径、仍然只在截断时弹；
      // 只有下面这几种（路径信息本身就是想看的东西）才允许没截断也弹。
      const alwaysTipTypes = ['userfolder', 'paper', 'book', 'custom'];
      const alwaysShowTip = node.type === 'custom' || (hasParentPath && alwaysTipTypes.includes(node.type));
      const pathText = hasParentPath ? ('路径：' + fullPathParts.join(' / ')) : '';
      const ruleText = (node.type === 'custom' && node.ruleSummary) ? ('规则：' + node.ruleSummary) : '';
      const rawTipBody = [ruleText, pathText, node.createdLabel || (node.type === 'tag' ? '拖题贴标；拖标签改归属，按住 Alt 可多父' : '')].filter(Boolean).join(' · ');
      const tipTitle = escapeHtml(node.label || '');
      const tipBody = escapeHtml(rawTipBody);
      const timeTip = tipTitle
        ? ` data-tip-title="${tipTitle}"${tipBody ? ` data-tip-body="${tipBody}"` : ''} data-tip-when-truncated="1"${alwaysShowTip ? ' data-tip-always="1"' : ''}`
        : '';
      const isMethodTag = node.type === 'tag' && node.tagKind === 'method';
      const isCustomTag = node.type === 'tag' && node.tagKind === 'custom';
      const activeCls = isActive
        ? (isMethodTag ? 'bg-violet-50 text-violet-900 font-semibold' : (isCustomTag ? 'bg-sky-50 text-sky-900 font-semibold' : 'bg-slate-100 text-slate-900 font-semibold'))
        : 'text-slate-600 hover:bg-slate-100';
      const countCls = isActive
        ? (isMethodTag ? 'text-violet-700' : (isCustomTag ? 'text-sky-700' : 'text-slate-700'))
        : 'text-slate-400';
      let tagDot = '';
      if (node.type === 'tag' && node.tagId) {
        const meta = tagCatalogue.find(t => String(t.id) === String(node.tagId));
        if (meta && meta.color) {
          tagDot = '<span class="w-1.5 h-1.5 rounded-full shrink-0 ring-1 ring-black/5" style="background:' + escapeHtml(meta.color) + '"></span>';
        } else {
          tagDot = '<span class="w-1.5 h-1.5 rounded-full shrink-0 ' + (isMethodTag ? 'bg-violet-400' : (isCustomTag ? 'bg-sky-500' : 'bg-emerald-400')) + '"></span>';
        }
      }

      const treeSvgMap = {
        '\u{1F4DA}': '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/></svg>',
        '🕑': '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><polyline points="12 7 12 12 15.5 14"/></svg>',
        '🌐': '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M3.6 9h16.8M3.6 15h16.8M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/></svg>',
        '\u{1F3F7}': '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><path d="M20.59 13.41 13.42 20.58a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82Z"/><line x1="7" y1="7" x2="7.01" y2="7"/></svg>',
        '\u{1F9E9}': '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>',
        '🔖': '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"/></svg>',
        '📁': '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg>',
        '📂': '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><path d="m6 14 1.5-2.9A2 2 0 0 1 9.24 10H20a2 2 0 0 1 1.94 2.5l-1.54 6a2 2 0 0 1-1.95 1.5H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H18a2 2 0 0 1 2 2v2"/></svg>'
      };
      const nodeIconStr = String(node.icon || '');
      const nodeIconTone = (nodeIconStr === '📁' || nodeIconStr === '📂')
        ? (node.type === 'paper' ? ' is-paper' : (node.type === 'book' ? ' is-book' : ' is-folder'))
        : (node.smartKey === 'favorites' ? ' is-fav' : '');
      const nodeIconHtml = treeSvgMap[nodeIconStr]
        ? '<span class="ftree-node-icon shrink-0' + nodeIconTone + '" aria-hidden="true">' + treeSvgMap[nodeIconStr] + '</span>'
        : (nodeIconStr ? '<span class="ftree-node-icon shrink-0' + nodeIconTone + '" aria-hidden="true">' + nodeIconStr + '</span>' : '');

      const isSelected = Boolean(folderTreeState.selectedIds && folderTreeState.selectedIds.has(node.id));
      return '<div id="ftree-' + escapeHtml(node.id) + '" tabindex="-1" data-folder-enterable="1" class="flex items-center justify-between rounded-md px-1.5 py-1 transition-colors ' +
        activeCls + (isSelected ? ' ftree-selected' : '') +
        '"' +
        dragAttr + dropAttr + timeTip +
        ' oncontextmenu="handleFolderTreeContextMenu(event, \'' + safeNodeId + '\')">' +
        '<div class="flex items-center gap-1 min-w-0 cursor-pointer flex-1" onclick="applyFolderNode(\'' + safeNodeId + '\', true, event)"' +
        (hasKids
          ? ' ondblclick="event.stopPropagation(); toggleFolderByDoubleClick(\'' + safeNodeId + '\')"'
          : '') +
        '>' +
        arrow +
        tagDot +
        nodeIconHtml +
        '<span class="truncate text-[11px]" data-tree-label="' + safeNodeId + '">' + escapeHtml(node.label) + '</span>' +
        '</div>' +
        '<span' + (node.id === 'smart:favorites' ? ' id="folderTreeFavoriteCount"' : '') + ' class="font-mono text-[10px] shrink-0 ml-1 ' + (kidsHtml ? 'hidden ' : '') + countCls + '">' + countDisplay + '</span>' +
        '</div>' + kidsHtml;
    }

    function renderFolderTree() {
      const container = document.getElementById('folderTreeContainer');
      if (!container) return;
      folderNodeRegistry.clear();
      folderParentRegistry.clear();
      const roots = getFolderTreeRoots();
      const html = roots.map(r => renderFolderTreeNode(r, 0, null)).filter(Boolean).join('');
      container.innerHTML = html || '<div class="py-2 text-center text-[11px] text-slate-400">没有匹配的文件夹</div>';
      if (typeof paintFolderKeyboardCursor === 'function') paintFolderKeyboardCursor();
      if (typeof syncFolderTreeMultiSelectVisuals === 'function') syncFolderTreeMultiSelectVisuals();
      const sel = document.getElementById('treeSortSelect');
      if (sel && sel.value !== currentPaperSort) sel.value = currentPaperSort;
      updateEagleAppMainMenuCounts();
    }

    function collapseFolderBranch(nodeId) {
      const root = folderNodeRegistry.get(nodeId);
      if (!root) return;
      const seen = new Set();
      const stack = [root];
      let changed = false;
      while (stack.length) {
        const node = stack.pop();
        if (!node || seen.has(node.id)) continue;
        seen.add(node.id);
        if (folderTreeState.expanded.delete(node.id)) changed = true;
        const kids = node.children || [];
        for (let i = 0; i < kids.length; i += 1) stack.push(kids[i]);
      }
      if (!changed) return;
      writeExpandedFolderNodes();
      renderFolderTree();
    }

    function toggleFolderNode(nodeId, triggerEvent = null) {
      const restoreFocus = triggerEvent && typeof eventTargetInFolderTree === 'function' && eventTargetInFolderTree(triggerEvent);
      const willExpand = !folderTreeState.expanded.has(nodeId);
      if (willExpand) folderTreeState.expanded.add(nodeId);
      else folderTreeState.expanded.delete(nodeId);
      writeExpandedFolderNodes();
      renderFolderTree();
      if (restoreFocus && typeof focusFolderKeyboardRow === 'function') focusFolderKeyboardRow(nodeId);
      if (willExpand) {
        const node = folderNodeRegistry.get(nodeId);
        if (node && (node.type === 'book' || node.type === 'bookchapter') && node.paperId && typeof ensurePaperFolderQuestionsLoaded === 'function') {
          ensurePaperFolderQuestionsLoaded(node.paperId);
        }
        // 等 DOM 落稳再滚：展开内容若在左栏下方屏幕外，自动滑到眼前。
        const run = () => ensureExpandedFolderInView(nodeId);
        if (typeof requestAnimationFrame === 'function') requestAnimationFrame(run);
        else run();
      }
    }

    /** 双击：收着的展开一层；已经展开的连同下级一起收起。 */
    function toggleFolderByDoubleClick(nodeId) {
      if (!nodeId || !folderNodeRegistry.get(nodeId)) return;
      if (folderTreeState.expanded.has(nodeId)) {
        collapseFolderBranch(nodeId);
        return;
      }
      toggleFolderNode(nodeId);
    }

    function handleTreeSearch(val) {
      folderTreeState.search = (val || '').trim().toLowerCase();
      const clearBtn = document.getElementById('btnClearTreeSearch');
      if (clearBtn) clearBtn.classList.toggle('hidden', !folderTreeState.search);
      renderFolderTree();
    }

    function clearFolderTreeSearch({ collapse = false } = {}) {
      folderTreeState.search = '';
      const searchEl = document.getElementById('treeSearchInput');
      if (searchEl) searchEl.value = '';
      const clearBtn = document.getElementById('btnClearTreeSearch');
      if (clearBtn) clearBtn.classList.add('hidden');
      if (collapse) {
        const bar = document.getElementById('treeSearchBar');
        const toggleBtn = document.getElementById('btnToggleTreeSearch');
        if (bar) bar.classList.add('hidden');
        if (toggleBtn) toggleBtn.setAttribute('aria-pressed', 'false');
      }
      if (typeof renderFolderTree === 'function') renderFolderTree();
    }

    function toggleTreeSearchBar(forceOpen) {
      const bar = document.getElementById('treeSearchBar');
      const input = document.getElementById('treeSearchInput');
      const toggleBtn = document.getElementById('btnToggleTreeSearch');
      if (!bar) return;
      const shouldOpen = typeof forceOpen === 'boolean' ? forceOpen : bar.classList.contains('hidden');
      bar.classList.toggle('hidden', !shouldOpen);
      if (toggleBtn) toggleBtn.setAttribute('aria-pressed', String(shouldOpen));
      if (shouldOpen) {
        if (input && typeof input.focus === 'function') input.focus();
      } else if (folderTreeState.search) {
        clearFolderTreeSearch();
      }
    }

    // ================= 拖放归档（题目 -> 文件夹，文件夹/智能文件夹互移嵌套） =================
    /** Eagle 式拖题角标：题号/题名 + 数量，代替浏览器默认整卡半透明幽灵。 */
    function buildQuestionDragGhost(ids) {
      const list = Array.isArray(ids) ? ids.map(String) : [];
      const count = list.length || 1;
      const first = questionsData.find(q => String(q.id) === list[0]);
      let title = '题目';
      if (first) {
        try {
          title = (typeof getQuestionDisplayName === 'function' && getQuestionDisplayName(first))
            || (typeof questionIdentity === 'function' && questionIdentity(first))
            || title;
        } catch (err) {}
      }
      title = String(title || '题目').replace(/\s+/g, ' ').trim();
      if (title.length > 22) title = title.slice(0, 21) + '…';
      const sub = count > 1 ? ('已选 ' + count + ' 道 · 拖到文件夹') : '拖到左侧文件夹归档';
      const ghost = document.createElement('div');
      ghost.className = 'eagle-q-drag-ghost';
      ghost.setAttribute('aria-hidden', 'true');
      ghost.innerHTML =
        '<span class="eqd-icon" aria-hidden="true">📄</span>' +
        '<span class="eqd-body">' +
          '<span class="eqd-label"></span>' +
          '<span class="eqd-sub"></span>' +
        '</span>' +
        (count > 1 ? ('<span class="eqd-badge">' + count + '</span>') : '');
      ghost.querySelector('.eqd-label').textContent = title;
      ghost.querySelector('.eqd-sub').textContent = sub;
      // 先放在视口内让浏览器截到真实尺寸（含微旋转），截完立刻挪出屏幕。
      ghost.style.top = '0px';
      ghost.style.left = '0px';
      ghost.style.transform = 'rotate(-2deg)';
      document.body.appendChild(ghost);
      return ghost;
    }

    function handleQuestionDragStart(e, qid) {
      const ids = (selectedQuestionIds.has(qid) && selectedQuestionIds.size > 1)
        ? Array.from(selectedQuestionIds)
        : [qid];
      const payload = { kind: 'questions', ids };
      window.__eagleDragPayload = payload;
      window.__eagleQDragIds = ids.map(String);
      clearQuestionDragGhost();
      ids.forEach(id => {
        const el = document.getElementById('qcard_' + id);
        if (el) el.classList.add('q-dragging');
      });
      try {
        if (e && e.dataTransfer) {
          e.dataTransfer.effectAllowed = 'copyMove';
          e.dataTransfer.setData('text/plain', JSON.stringify(payload));
          const ghost = buildQuestionDragGhost(ids);
          window.__eagleQDragGhost = ghost;
          // 热点偏左上，角标大致挂在指针右下，像 Eagle 捏着素材走
          e.dataTransfer.setDragImage(ghost, 18, 14);
          requestAnimationFrame(() => {
            if (window.__eagleQDragGhost === ghost) {
              ghost.style.top = '-9999px';
              ghost.style.left = '-9999px';
            }
          });
        }
      } catch (err) {}
    }

    /** 指针落在行的上 30% / 下 30% / 中间 → before / after / into（Eagle 同级插线）。 */
    function handleFolderDragStart(e, nodeId) {
      e.stopPropagation();
      const node = folderNodeRegistry.get(nodeId);
      if (!node || (node.type !== 'userfolder' && node.type !== 'custom' && node.type !== 'tag' && node.type !== 'paper' && node.type !== 'book')) return;
      const payload = {
        kind: 'folder',
        nodeId,
        folderType: node.type,
        itemId: node.type === 'tag'
          ? node.tagId
          : ((node.type === 'paper' || node.type === 'book') ? node.paperId : (node.folderId || node.customId))
      };
      window.__eagleDragPayload = payload;
      window.__eagleFolderDragEl = e && e.currentTarget ? e.currentTarget : null;
      if (window.__eagleFolderDragEl) window.__eagleFolderDragEl.classList.add('ftree-dragging');
      try {
        if (e && e.dataTransfer) {
          e.dataTransfer.effectAllowed = 'move';
          e.dataTransfer.setData('text/plain', JSON.stringify(payload));
        }
      } catch (err) {}
    }

    /**
     * 解析拖入自定义智能文件夹时可自动执行的正向归类动作（标签、自建夹、单资料夹、收藏）。
     * @param {string} customId 智能文件夹 ID
     * @returns {Object} 解析结果，含 ok / reason / actions / item
     */
    function inspectSmartFolderQuestionDrop(customId) {
      const item = typeof readCustomSmartFolders === 'function'
        ? readCustomSmartFolders().find(x => x && String(x.id) === String(customId))
        : null;
      if (!item) return { ok: false, reason: '未找到目标智能文件夹', actions: null, item: null };
      const f = typeof normalizeSmartFolderFilter === 'function' ? normalizeSmartFolderFilter(item.filter) : (item.filter || {});
      if (f.smartFilter === 'uncategorized') {
        return { ok: false, reason: '「未分类试题」属于动态反向视图，无法通过拖入自动归类', actions: null, item };
      }
      const selTags = Array.isArray(f.selectedTagIds) ? f.selectedTagIds.map(String).filter(Boolean) : [];
      const folderTags = Array.isArray(f.tagIds || f.folderTagIds) ? (f.tagIds || f.folderTagIds).map(String).filter(Boolean) : [];
      if (f.tagLogic === 'or' && selTags.length > 1) {
        return { ok: false, reason: '该智能文件夹设置了多标签「任一」匹配，无法确定拖入时应贴哪个标签', actions: null, item };
      }
      if (folderTags.length > 1) {
        return { ok: false, reason: '该智能文件夹包含多个目录标签，无法确定拖入时应贴哪个标签', actions: null, item };
      }
      const addTagIds = Array.from(new Set([...selTags, ...folderTags]));
      const userFolderId = f.userFolderId ? String(f.userFolderId) : '';
      const paperIds = Array.isArray(f.paperIds || f.folderPaperIds) ? (f.paperIds || f.folderPaperIds).map(String).filter(Boolean) : [];
      const sections = Array.isArray(f.sections || f.folderSections) ? (f.sections || f.folderSections) : [];
      let docNodeId = '';
      if (!sections.length) {
        const singlePid = f.paperId ? String(f.paperId) : (paperIds.length === 1 ? paperIds[0] : '');
        if (singlePid) {
          const hitPaper = (typeof papersData !== 'undefined' && Array.isArray(papersData))
            ? papersData.find(p => p && String(p.id) === singlePid)
            : null;
          const prefix = (hitPaper && hitPaper.materialType === 'book') ? 'book:' : 'paper:';
          docNodeId = prefix + singlePid;
        }
      }
      const addFavorite = f.smartFilter === 'favorites';
      if (!addTagIds.length && !userFolderId && !docNodeId && !addFavorite) {
        return {
          ok: false,
          reason: '该智能文件夹仅按关键词、星级评分、题型、完整度或浏览记录动态筛选，无法通过拖入自动归类',
          actions: null,
          item
        };
      }
      return {
        ok: true,
        reason: '',
        item,
        actions: { addTagIds, userFolderId, docNodeId, addFavorite }
      };
    }

    async function dropQuestionsIntoCustomSmartFolder(qids, customId, el) {
      const ids = Array.from(new Set((qids || []).map(String))).filter(Boolean);
      if (!ids.length) return false;
      const plan = inspectSmartFolderQuestionDrop(customId);
      if (!plan.ok) {
        showToast(plan.reason, 'warning');
        return false;
      }
      const { addTagIds, userFolderId, docNodeId, addFavorite } = plan.actions;
      const doneSteps = [];
      let anyOk = false;
      if (addTagIds.length) {
        const tagOk = await assignTagToQuestions(addTagIds, ids);
        if (tagOk) {
          anyOk = true;
          doneSteps.push('贴标 ' + addTagIds.map(lookupSmartFolderTagName).join('、'));
        }
      }
      if (userFolderId && typeof addQuestionsToUserFolder === 'function') {
        addQuestionsToUserFolder(ids, userFolderId);
        anyOk = true;
        doneSteps.push('归入文件夹');
      }
      if (docNodeId && typeof addQuestionsToFolderTarget === 'function') {
        addQuestionsToFolderTarget(ids, docNodeId);
        anyOk = true;
        doneSteps.push('归入指定资料');
      }
      if (addFavorite && typeof favoritesSet !== 'undefined' && favoritesSet) {
        ids.forEach(id => favoritesSet.add(id));
        try { localStorage.setItem('qb-favorites', JSON.stringify(Array.from(favoritesSet))); } catch (_) {}
        if (typeof refreshFavoriteCounts === 'function') refreshFavoriteCounts();
        anyOk = true;
        doneSteps.push('加入收藏');
      }
      if (!anyOk) return false;
      if (typeof pulseFolderDropReceive === 'function' && el) pulseFolderDropReceive(el);
      if (typeof renderFolderTree === 'function') renderFolderTree();
      if (typeof applyFilters === 'function') applyFilters({ preserveQuestionPosition: true });
      if (typeof questionMatchesFilterSpec === 'function' && typeof questionsData !== 'undefined' && Array.isArray(questionsData)) {
        const checkSpec = {
          ...(typeof normalizeSmartFolderFilter === 'function' ? normalizeSmartFolderFilter(plan.item.filter) : (plan.item.filter || {})),
          folderPaperIds: (plan.item.filter && (plan.item.filter.paperIds || plan.item.filter.folderPaperIds)) || [],
          folderTagIds: (plan.item.filter && (plan.item.filter.tagIds || plan.item.filter.folderTagIds)) || [],
          folderSections: (plan.item.filter && (plan.item.filter.sections || plan.item.filter.folderSections)) || [],
          folderType: 'custom'
        };
        let unmatched = 0;
        for (const qid of ids) {
          const q = questionsData.find(x => x && String(x.id) === qid);
          if (q && !questionMatchesFilterSpec(q, checkSpec)) unmatched += 1;
        }
        if (unmatched > 0) {
          showToast(
            `已为 ${ids.length} 道题执行${doneSteps.join('、')}，其中 ${unmatched} 道题因不满足「${plan.item.name}」的其他筛选条件暂未显示在夹内`,
            'info'
          );
          return true;
        }
      }
      showToast(`已按「${plan.item.name}」规则自动${doneSteps.join('、')}`, 'success');
      return true;
    }

    function canAcceptFolderDrop(payload, targetNode, zone) {
      if (!payload || !targetNode) return false;
      const dropZone = zone || 'into';
      if (payload.kind === 'questions') {
        return targetNode.type === 'userfolder' || targetNode.type === 'paper' || targetNode.type === 'book' || targetNode.type === 'tag' || targetNode.type === 'custom';
      }
      if (payload.kind === 'folder') {
        if (payload.folderType === 'tag') {
          if (targetNode.type !== 'tag' || !targetNode.tagId) return false;
          if (String(targetNode.tagId) === String(payload.itemId)) return false;
          if (isTagDescendantOf(payload.itemId, targetNode.tagId)) return false;
          const src = tagCatalogue.find(t => String(t.id) === String(payload.itemId));
          const dst = tagCatalogue.find(t => String(t.id) === String(targetNode.tagId));
          if (!src || !dst || src.kind !== dst.kind) return false;
          return true;
        }
        if (payload.folderType === 'userfolder' || payload.folderType === 'paper' || payload.folderType === 'book') {
          const list = readUserFolders();
          const isDoc = payload.folderType === 'paper' || payload.folderType === 'book';
          const movedTreeId = isDoc
            ? (payload.nodeId || (payload.folderType + ':' + payload.itemId))
            : payload.itemId;
          if ((dropZone === 'union' || dropZone === 'intersect')
            && payload.folderType === 'userfolder' && targetNode.type === 'userfolder') {
            if (!targetNode.folderId || String(targetNode.folderId) === String(payload.itemId)) return false;
            if (dropZone === 'union') {
              if (isFolderDescendantOrSelf(list, payload.itemId, targetNode.folderId)) return false;
              return canPlaceFolderUnderParent(list, payload.itemId, targetNode.folderId, false);
            }
            const targetFolder = list.find(x => String(x.id) === String(targetNode.folderId));
            if (!targetFolder) return false;
            return canPlaceFolderUnderParent(list, null, targetFolder.parentId || null, false);
          }
          if (dropZone === 'before' || dropZone === 'after') {
            if (targetNode.type !== 'userfolder' && targetNode.type !== 'paper' && targetNode.type !== 'book') return false;
            const targetTreeId = targetNode.type === 'userfolder' ? targetNode.folderId : targetNode.id;
            if (!targetTreeId || targetTreeId === movedTreeId) return false;
            let newParentId = null;
            if (targetNode.type === 'userfolder') {
              const anchor = list.find(x => x.id === targetNode.folderId);
              if (!anchor) return false;
              newParentId = anchor.parentId || null;
            } else {
              const eff = typeof getEffectiveDocParentId === 'function'
                ? getEffectiveDocParentId(targetNode.paperId, targetNode.type, list)
                : (targetNode.type === 'book' ? 'group:books' : 'group:papers');
              newParentId = eff === 'section:folders' ? null : eff;
            }
            if (newParentId && isFolderDescendantOrSelf(list, movedTreeId, newParentId)) {
              return false;
            }
            return canPlaceFolderUnderParent(list, movedTreeId, newParentId, false);
          }
          let targetParentId = null;
          if (targetNode.type === 'section' && targetNode.sectionKind === 'folders') {
            targetParentId = isDoc ? 'section:folders' : null;
          } else if (targetNode.type === 'userfolder' && targetNode.folderId !== movedTreeId) {
            targetParentId = targetNode.folderId;
          } else if ((targetNode.type === 'paper' || targetNode.type === 'book') && targetNode.id !== movedTreeId) {
            targetParentId = targetNode.id;
          } else if (targetNode.type === 'group' && (targetNode.id === 'group:papers' || targetNode.id === 'group:books')) {
            targetParentId = targetNode.id;
          } else {
            return false;
          }
          if (targetParentId && targetParentId !== 'section:folders' && isFolderDescendantOrSelf(list, movedTreeId, targetParentId)) {
            return false;
          }
          return canPlaceFolderUnderParent(list, movedTreeId, targetParentId, false);
        }
        if (payload.folderType === 'custom') {
          const list = readCustomSmartFolders();
          if (dropZone === 'before' || dropZone === 'after') {
            if (targetNode.type !== 'custom' || targetNode.customId === payload.itemId) return false;
            const anchor = list.find(x => x.id === targetNode.customId);
            if (!anchor) return false;
            const newParentId = anchor.parentId || null;
            if (newParentId && isFolderDescendantOrSelf(list, payload.itemId, newParentId)) return false;
            return canPlaceFolderUnderParent(list, payload.itemId, newParentId, true);
          }
          let targetParentId = null;
          if (targetNode.type === 'section' && targetNode.sectionKind === 'custom') {
            targetParentId = null;
          } else if (targetNode.type === 'custom' && targetNode.customId !== payload.itemId) {
            targetParentId = targetNode.customId;
          } else {
            return false;
          }
          if (targetParentId && isFolderDescendantOrSelf(list, payload.itemId, targetParentId)) {
            return false;
          }
          return canPlaceFolderUnderParent(list, payload.itemId, targetParentId, true);
        }
      }
      return false;
    }

    function handleFolderDragOver(e, targetNodeId, el) {
      const targetNode = folderNodeRegistry.get(targetNodeId);
      const payload = readDragPayload(e);
      const zone = resolveFolderDropZone(e, el, payload, targetNode);
      if (!canAcceptFolderDrop(payload, targetNode, zone)) {
        clearFolderDropVisual(el);
        return;
      }
      e.preventDefault();
      if (e.dataTransfer) {
        if (payload.kind === 'questions') e.dataTransfer.dropEffect = 'copy';
        else if (payload.folderType === 'tag' && e.altKey) e.dataTransfer.dropEffect = 'copy';
        else e.dataTransfer.dropEffect = 'move';
      }
      applyFolderDropVisual(el, zone, payload, e, targetNode);
    }

    function handleFolderDrop(e, targetNodeId, el) {
      e.preventDefault();
      e.stopPropagation();
      const payload = readDragPayload(e);
      const targetNode = folderNodeRegistry.get(targetNodeId);
      const zone = resolveFolderDropZone(e, el, payload, targetNode);
      clearFolderDropVisual(el);
      window.__eagleDragPayload = null;
      if (!canAcceptFolderDrop(payload, targetNode, zone)) return;

      if (payload.kind === 'questions') {
        if (targetNode.type === 'userfolder') {
          addQuestionsToUserFolder(payload.ids, targetNode.folderId);
          pulseFolderDropReceive(el);
        } else if (targetNode.type === 'paper' || targetNode.type === 'book') {
          addQuestionsToFolderTarget(payload.ids, targetNode.id);
          pulseFolderDropReceive(el);
        } else if (targetNode.type === 'tag') {
          assignTagToQuestions(targetNode.tagId, payload.ids);
          pulseFolderDropReceive(el);
        } else if (targetNode.type === 'custom') {
          if (typeof dropQuestionsIntoCustomSmartFolder === 'function') {
            void dropQuestionsIntoCustomSmartFolder(payload.ids, targetNode.customId, el);
          }
        }
      } else if (payload.kind === 'folder') {
        if (payload.folderType === 'tag') {
          const addOnly = !!(e && e.altKey);
          reparentTagByDrop(payload.itemId, targetNode.tagId, addOnly);
        } else if (payload.folderType === 'userfolder') {
          if (zone === 'union' && typeof unionUserFoldersByDrag === 'function') {
            unionUserFoldersByDrag(payload.itemId, targetNode.folderId);
          } else if (zone === 'intersect' && typeof intersectUserFoldersByDrag === 'function') {
            intersectUserFoldersByDrag(payload.itemId, targetNode.folderId);
          } else if (zone === 'before' || zone === 'after') {
            const anchorTreeId = targetNode.type === 'userfolder' ? targetNode.folderId : targetNode.id;
            if (targetNode.type === 'userfolder' && typeof reorderUserFolderAmongSiblings === 'function' && typeof getEffectiveDocParentId !== 'function') {
              reorderUserFolderAmongSiblings(payload.itemId, targetNode.folderId, zone);
            } else if (typeof reorderUnifiedSiblingNode === 'function') {
              reorderUnifiedSiblingNode(payload.itemId, anchorTreeId, zone);
            } else {
              reorderUserFolderAmongSiblings(payload.itemId, targetNode.folderId, zone);
            }
          } else {
            let newParentId = null;
            if (targetNode.type === 'userfolder') newParentId = targetNode.folderId;
            else if (isSystemFolderParentId(targetNode.id)) newParentId = targetNode.id;
            moveUserFolder(payload.itemId, newParentId);
          }
        } else if (payload.folderType === 'paper' || payload.folderType === 'book') {
          const movedDocNodeId = payload.nodeId || (payload.folderType + ':' + payload.itemId);
          if (zone === 'before' || zone === 'after') {
            const anchorTreeId = targetNode.type === 'userfolder' ? targetNode.folderId : targetNode.id;
            if (typeof reorderUnifiedSiblingNode === 'function') {
              reorderUnifiedSiblingNode(movedDocNodeId, anchorTreeId, zone);
            }
          } else {
            let newParentId = 'section:folders';
            if (targetNode.type === 'userfolder') newParentId = targetNode.folderId;
            else if (isSystemFolderParentId(targetNode.id)) newParentId = targetNode.id;
            else if (targetNode.type === 'section' && targetNode.sectionKind === 'folders') newParentId = 'section:folders';
            if (typeof moveDocFolder === 'function') {
              moveDocFolder(movedDocNodeId, newParentId);
            }
          }
        } else if (payload.folderType === 'custom') {
          if (zone === 'before' || zone === 'after') {
            reorderCustomSmartFolderAmongSiblings(payload.itemId, targetNode.customId, zone);
          } else {
            const newParentId = targetNode.type === 'custom' ? targetNode.customId : null;
            moveCustomSmartFolder(payload.itemId, newParentId);
          }
        }
      }
    }

    // ================= 文件夹选择弹窗（题目归档 / 文件夹移动 / 文件夹合并） =================
    const EAGLE_RECENT_FOLDER_TARGETS_KEY = 'eagle_recent_folder_targets_v1';
    let folderPickerExpanded = new Set();
    let folderPickerSearch = '';
    const folderPickerNodeMeta = new Map();

    /**
     * 读取最近放题目标文件夹历史（按最近使用倒序，最多 30 条）
     * @returns {Array<{ id: string, at: number, count: number }>}
     */
    function readRecentFolderTargets() {
      const storageKey = typeof EAGLE_RECENT_FOLDER_TARGETS_KEY === 'string'
        ? EAGLE_RECENT_FOLDER_TARGETS_KEY
        : 'eagle_recent_folder_targets_v1';
      let rows = [];
      try {
        const raw = localStorage.getItem(storageKey);
        const parsed = raw ? JSON.parse(raw) : [];
        if (Array.isArray(parsed)) {
          rows = parsed
            .filter(item => item && typeof item === 'object' && String(item.id || '').trim())
            .map(item => ({
              id: String(item.id).trim(),
              at: Number(item.at) || 0,
              count: Math.max(1, Number(item.count) || 1)
            }));
        }
      } catch (e) { rows = []; }
      if (!rows.length) {
        try {
          const lastKey = typeof EAGLE_LAST_FOLDER_KEY === 'string' ? EAGLE_LAST_FOLDER_KEY : 'eagle_last_used_folder_v1';
          const legacyId = String(localStorage.getItem(lastKey) || '').trim();
          if (legacyId) rows = [{ id: legacyId, at: Date.now() - 60000, count: 1 }];
        } catch (e) {}
      }
      rows.sort((a, b) => (b.at || 0) - (a.at || 0));
      return rows.slice(0, 30);
    }

    /**
     * 记录一次放题目标文件夹（同时同步兼容旧的 EAGLE_LAST_FOLDER_KEY）
     * @param {string} targetId 目标文件夹标识
     */
    function recordRecentFolderTarget(targetId) {
      const cleanId = String(targetId || '').trim();
      if (!cleanId) return;
      const now = Date.now();
      try {
        const lastKey = typeof EAGLE_LAST_FOLDER_KEY === 'string' ? EAGLE_LAST_FOLDER_KEY : 'eagle_last_used_folder_v1';
        localStorage.setItem(lastKey, cleanId);
      } catch (e) {}
      const list = readRecentFolderTargets();
      const idx = list.findIndex(item => item.id === cleanId);
      const prevCount = idx >= 0 ? (Number(list[idx].count) || 1) : 0;
      if (idx >= 0) list.splice(idx, 1);
      list.unshift({ id: cleanId, at: now, count: prevCount + 1 });
      try {
        const storageKey = typeof EAGLE_RECENT_FOLDER_TARGETS_KEY === 'string'
          ? EAGLE_RECENT_FOLDER_TARGETS_KEY
          : 'eagle_recent_folder_targets_v1';
        localStorage.setItem(storageKey, JSON.stringify(list.slice(0, 30)));
      } catch (e) {}
    }

    /**
     * 纯本机多路信号预测「猜你想放」的置顶目标文件夹（0 模型消耗）
     * 综合：最近放题历史（时间衰减+频次）、同卷其它题归档习惯、同正式标签题目共现、当前所在夹、刚新建文件夹。
     * 仅预测真实文件夹（普通文件夹优先，兼容最近放过的资料夹），绝不含标签或智能文件夹。
     * @param {string[]} qids 当前待放入题目 ID 列表
     * @param {Array} userFolders 当前自建文件夹列表
     * @param {Object|null} preloadedContext 预加载上下文
     * @returns {Array<{ targetId: string, label: string, pathLabel: string, reason: string, count: number, alreadyInAll: boolean, isDocTarget: boolean, score: number }>}
     */
    function predictRecommendedFoldersForQuestions(qids, userFolders, preloadedContext) {
      const ids = Array.from(new Set((qids || []).map(String))).filter(Boolean);
      const folders = Array.isArray(userFolders) ? userFolders : [];
      if (!ids.length) return [];

      const now = Date.now();
      const recentList = typeof readRecentFolderTargets === 'function' ? readRecentFolderTargets() : [];
      const recentRankMap = new Map();
      recentList.forEach((entry, rank) => {
        recentRankMap.set(entry.id, { ...entry, rank });
      });

      const qsList = typeof questionsData !== 'undefined' && Array.isArray(questionsData) ? questionsData : [];
      const qById = (preloadedContext && preloadedContext.questionById)
        || new Map(qsList.map(q => [String(q.id), q]));
      const selectedSet = new Set(ids);
      const sourceDocIds = new Set();
      const targetTagIds = new Set();
      ids.forEach(qid => {
        const q = qById.get(qid);
        if (!q) return;
        if (q.documentId) sourceDocIds.add(String(q.documentId));
        if (Array.isArray(q.tags)) {
          q.tags.forEach(t => {
            if (t && !t.needsReview && t.id) targetTagIds.add(String(t.id));
          });
        }
      });

      // 统计同卷其它题 / 共享正式标签题目所在普通文件夹共现度
      const sameDocPeerQids = new Set();
      const tagOverlapWeightByQid = new Map();
      if (sourceDocIds.size || targetTagIds.size) {
        for (let i = 0; i < qsList.length; i++) {
          const q = qsList[i];
          if (!q || !q.id) continue;
          const qidStr = String(q.id);
          if (selectedSet.has(qidStr)) continue;
          if (q.documentId && sourceDocIds.has(String(q.documentId))) {
            sameDocPeerQids.add(qidStr);
          }
          if (targetTagIds.size && Array.isArray(q.tags) && q.tags.length) {
            let shared = 0;
            for (let ti = 0; ti < q.tags.length; ti++) {
              const t = q.tags[ti];
              if (t && !t.needsReview && t.id && targetTagIds.has(String(t.id))) shared += 1;
            }
            if (shared > 0) tagOverlapWeightByQid.set(qidStr, shared);
          }
        }
      }

      const activeUserFolderId = (typeof filterState !== 'undefined' && filterState && filterState.userFolderId)
        ? String(filterState.userFolderId)
        : '';
      const activeTreeId = (typeof folderTreeState !== 'undefined' && folderTreeState && folderTreeState.activeId)
        ? String(folderTreeState.activeId)
        : '';

      const byId = new Map(folders.map(f => [String(f.id), f]));
      const isDetachedUserFolder = (item) => {
        let cur = item;
        const visited = new Set();
        while (cur && !visited.has(cur.id)) {
          visited.add(cur.id);
          const pid = normalizePickerParentId(cur.parentId);
          if (!pid) return false;
          if (byId.has(pid)) {
            cur = byId.get(pid);
            continue;
          }
          if (pid.startsWith('paper:') || pid.startsWith('book:')) {
            return !isActiveSystemFolderParentId(pid);
          }
          return false;
        }
        return false;
      };

      const candidates = [];

      folders.forEach(item => {
        if (!item || !item.id || !item.name || isDetachedUserFolder(item)) return;
        const fid = String(item.id);
        const directSet = item._qidSet instanceof Set
          ? item._qidSet
          : new Set((item.questionIds || []).map(String));
        const alreadyInAll = ids.every(qid => directSet.has(qid));

        let score = 0;
        let bestSignal = { weight: 0, reason: '' };
        const addSignal = (weight, reason) => {
          if (weight <= 0) return;
          score += weight;
          if (weight > bestSignal.weight) bestSignal = { weight, reason };
        };

        // 1. 最近放题历史（时间衰减 + 近期频次）
        const recent = recentRankMap.get(fid) || recentRankMap.get('userfolder:' + fid);
        if (recent) {
          const ageMs = Math.max(0, now - (recent.at || 0));
          let recencyBonus = 18;
          if (ageMs <= 10 * 60 * 1000) recencyBonus = 100;
          else if (ageMs <= 2 * 60 * 60 * 1000) recencyBonus = 78;
          else if (ageMs <= 24 * 60 * 60 * 1000) recencyBonus = 56;
          else if (ageMs <= 7 * 24 * 60 * 60 * 1000) recencyBonus = 34;
          const freqBonus = Math.min(24, (recent.count || 1) * 4);
          const rankBonus = Math.max(0, 12 - recent.rank * 3);
          addSignal(recencyBonus + freqBonus + rankBonus, '最近放入');
        }

        // 2. 同卷共现（当前题同试卷的其它题最常被收进哪个普通文件夹）
        if (sameDocPeerQids.size && directSet.size) {
          let peerHits = 0;
          directSet.forEach(qid => { if (sameDocPeerQids.has(qid)) peerHits += 1; });
          if (peerHits > 0) {
            addSignal(Math.min(62, 26 + peerHits * 12), '同卷常用');
          }
        }

        // 3. 同正式标签题目共现
        if (tagOverlapWeightByQid.size && directSet.size) {
          let tagOverlapScore = 0;
          directSet.forEach(qid => {
            const w = tagOverlapWeightByQid.get(qid);
            if (w) tagOverlapScore += w;
          });
          if (tagOverlapScore > 0) {
            addSignal(Math.min(52, 18 + tagOverlapScore * 8), '同类题常用');
          }
        }

        // 4. 当前正在浏览的文件夹
        if ((activeUserFolderId && activeUserFolderId === fid) || activeTreeId === ('userfolder:' + fid)) {
          addSignal(42, '当前文件夹');
        }

        // 5. 刚新建的文件夹（24 小时内）
        const createdMs = typeof folderCreatedAtMs === 'function' ? folderCreatedAtMs(item) : (Number(item.createdAt) || 0);
        if (createdMs > 0) {
          const createAge = Math.max(0, now - createdMs);
          if (createAge <= 60 * 60 * 1000) addSignal(40, '刚创建');
          else if (createAge <= 24 * 60 * 60 * 1000) addSignal(26, '刚创建');
        }

        // 冷启动微弱兜底：最近创建的普通夹靠前
        if (score === 0) {
          score = 1 + Math.min(5, createdMs > 0 ? (createdMs / 1e13) : 0);
          bestSignal = { weight: 1, reason: '最近创建' };
        }

        const effectiveScore = alreadyInAll ? score * 0.22 : score;
        const fullPath = typeof getUserFolderFullPath === 'function'
          ? getUserFolderFullPath(fid, folders)
          : '';
        const pathLabel = (fullPath && fullPath !== ('文件夹 / ' + item.name) && fullPath !== item.name) ? fullPath : '';
        const count = collectUserFolderQuestionIds(fid, folders, null, preloadedContext).size;

        candidates.push({
          targetId: fid,
          label: item.name,
          pathLabel,
          reason: bestSignal.reason || '推荐',
          count,
          alreadyInAll,
          isDocTarget: false,
          score: effectiveScore,
          recentAt: recent ? (recent.at || 0) : 0,
          createdMs
        });
      });

      // 若用户最近手动往某个试卷/教材文件夹（不含当前题本身已属来源卷）放过题，也纳入候选
      const overrides = (preloadedContext && preloadedContext.overrides) || readDocFolderOverrides();
      const docs = typeof papersData !== 'undefined' && Array.isArray(papersData) ? papersData : [];
      recentList.slice(0, 6).forEach((entry, rank) => {
        if (!entry.id.startsWith('paper:') && !entry.id.startsWith('book:')) return;
        const docId = entry.id.slice(entry.id.indexOf(':') + 1);
        const doc = docs.find(p => String(p.id) === docId && !p.folderHidden && (p.published || 0) > 0);
        if (!doc) return;
        const alreadyInAll = ids.every(qid => {
          const q = qById.get(qid);
          return q ? isQuestionInDocFolder(q, doc.id, overrides) : false;
        });
        if (alreadyInAll) return;
        const ageMs = Math.max(0, now - (entry.at || 0));
        if (ageMs > 7 * 24 * 60 * 60 * 1000) return;
        const recencyBonus = ageMs <= 10 * 60 * 1000 ? 82 : (ageMs <= 2 * 60 * 60 * 1000 ? 64 : 44);
        const score = recencyBonus + Math.min(18, (entry.count || 1) * 3) + Math.max(0, 8 - rank * 2);
        const isBook = (doc.materialType || 'exam') === 'book';
        const label = isBook && typeof parseTextbookTitle === 'function'
          ? parseTextbookTitle(doc.name || doc.filename).label
          : doc.name;
        const docSet = collectDocFolderQuestionIds(doc.id, overrides, folders, null, preloadedContext);
        const ov = overrides[String(doc.id)] || { added: [], removed: [] };
        const delta = (Array.isArray(ov.added) ? ov.added.length : 0) - (Array.isArray(ov.removed) ? ov.removed.length : 0);
        const count = Math.max(Math.max(0, Number(doc.published || 0) + delta), docSet.size);
        candidates.push({
          targetId: (isBook ? 'book:' : 'paper:') + doc.id,
          label,
          pathLabel: isBook ? '教材版本' : '试卷',
          reason: '最近放入',
          count,
          alreadyInAll: false,
          isDocTarget: true,
          score,
          recentAt: entry.at || 0,
          createdMs: 0
        });
      });

      candidates.sort((a, b) => (
        (b.score - a.score)
        || (b.recentAt - a.recentAt)
        || (b.createdMs - a.createdMs)
        || compareNaturalZhLabels(a.label, b.label)
      ));
      return candidates.slice(0, 4);
    }

    function togglePickerNodeExpand(expandKey) {
      if (!expandKey) return;
      if (folderPickerExpanded.has(expandKey)) folderPickerExpanded.delete(expandKey);
      else folderPickerExpanded.add(expandKey);
      renderFolderPickerTreeList();
    }

    function handleFolderPickerSearch(val) {
      folderPickerSearch = String(val || '').trim().toLowerCase();
      renderFolderPickerTreeList();
    }

    function initFolderPickerExpandedState(mode, list, isCustom, bookNodes, qids) {
      folderPickerExpanded = new Set(['group:papers', 'group:books']);
      const byId = new Map((list || []).map(x => [x.id, x]));
      (list || []).forEach(item => {
        const pid = normalizePickerParentId(item.parentId);
        if (pid && byId.has(pid)) {
          folderPickerExpanded.add('uf:' + pid);
        } else if (pid && !isCustom && isActiveSystemFolderParentId(pid)) {
          folderPickerExpanded.add(pid);
        }
      });
      if (mode !== 'assign') {
        folderPickerExpanded.add('section:docs');
        return;
      }

      const selectedSet = new Set((qids || []).map(String));
      const activeId = typeof folderTreeState !== 'undefined' ? String(folderTreeState.activeId || '') : '';
      let totalBookSections = 0;
      (bookNodes || []).forEach(bn => {
        folderPickerExpanded.add(bn.id);
        (bn.children || []).forEach(ch => {
          if (ch.type === 'bookchapter') {
            totalBookSections += (ch.children || []).length;
          }
        });
      });

      // 大题库（试卷超过 12 份或教材小节超过 60 个）默认收起「试卷与教材文件夹」，
      // 保持首屏聚焦「猜你想放」与「我的文件夹」（Eagle 风格），避免满屏碎片/小节喧宾夺主。
      const examCount = (typeof papersData !== 'undefined' && Array.isArray(papersData))
        ? papersData.filter(p => !p.folderHidden && (p.published || 0) > 0 && (p.materialType || 'exam') !== 'book').length
        : 0;
      const expandDocsSectionByDefault = (examCount <= 12 && totalBookSections <= 60) || (list || []).length === 0;
      if (expandDocsSectionByDefault) {
        folderPickerExpanded.add('section:docs');
      }

      const expandAllBookChaps = totalBookSections <= 60;
      (bookNodes || []).forEach(bn => {
        (bn.children || []).forEach(ch => {
          if (ch.type !== 'bookchapter') return;
          if (expandAllBookChaps || activeId === ch.id || activeId.startsWith('booksec:' + bn.paperId + ':' + ch.chapterKey + ':')) {
            folderPickerExpanded.add(ch.id);
            return;
          }
          if (selectedSet.size && typeof questionsData !== 'undefined') {
            const matched = selectedSet.size && questionsData.some(q => {
              if (!selectedSet.has(String(q.id)) || String(q.documentId || '') !== String(bn.paperId)) return false;
              const qCh = typeof chapterOfQuestion === 'function' ? chapterOfQuestion(q) : null;
              if (qCh !== null && qCh !== undefined) return String(qCh) === String(ch.chapterKey);
              const parts = typeof parseBookSectionParts === 'function' ? parseBookSectionParts(q.section) : { isCompound: false };
              return parts.isCompound && ch.chapterGroupName && parts.groupName === ch.chapterGroupName;
            });
            if (matched) folderPickerExpanded.add(ch.id);
          }
        });
      });
    }

    function openFolderPickerForQuestions(qids) {
      hideEagleContextMenu();
      const ids = Array.from(new Set((qids || []).map(String))).filter(Boolean);
      if (!ids.length) return;
      folderPickerState = { mode: 'assign', questionIds: ids, sourceId: '' };
      folderPickerSearch = '';
      const searchEl = document.getElementById('folderPickerSearchInput');
      if (searchEl) searchEl.value = '';
      const pickerPreload = typeof buildFolderTreePreloadContext === 'function' ? buildFolderTreePreloadContext() : null;
      const list = (pickerPreload && pickerPreload.foldersList) || readUserFolders();
      const bookNodes = typeof buildTextbookTreeNodes === 'function'
        ? buildTextbookTreeNodes(null, pickerPreload ? { includeAllBooks: true, _preloaded: pickerPreload } : { includeAllBooks: true })
        : [];
      initFolderPickerExpandedState('assign', list, false, bookNodes, ids);
      const titleEl = document.getElementById('folderPickerTitle');
      const subEl = document.getElementById('folderPickerSubtitle');
      const newBtn = document.getElementById('folderPickerNewBtn');
      if (titleEl) titleEl.innerText = '📁 放入文件夹';
      if (subEl) subEl.innerText = `已选 ${ids.length} 道试题，请选择目标文件夹（不含标签与智能文件夹）：`;
      if (newBtn) newBtn.classList.remove('hidden');
      renderFolderPickerTreeList();
      document.getElementById('folderPickerModal')?.classList.remove('hidden');
    }

    function openFolderPickerForMove(kind, sourceId) {
      hideEagleContextMenu();
      const mode = kind === 'custom' ? 'move_custom' : (kind === 'doc' ? 'move_doc' : 'move_user');
      folderPickerState = { mode, questionIds: [], sourceId };
      folderPickerSearch = '';
      const searchEl = document.getElementById('folderPickerSearchInput');
      if (searchEl) searchEl.value = '';
      const list = kind === 'custom' ? readCustomSmartFolders() : readUserFolders();
      initFolderPickerExpandedState(mode, list, kind === 'custom', [], []);
      let srcName = '';
      if (kind === 'doc') {
        const docId = String(sourceId || '').slice(String(sourceId || '').indexOf(':') + 1);
        const doc = (typeof papersData !== 'undefined' ? papersData : []).find(p => String(p.id) === docId);
        srcName = doc ? ((doc.materialType || 'exam') === 'book' ? parseTextbookTitle(doc.name || doc.filename).label : doc.name) : docId;
      } else {
        const src = list.find(x => x.id === sourceId);
        srcName = src ? src.name : '';
      }
      const titleEl = document.getElementById('folderPickerTitle');
      const subEl = document.getElementById('folderPickerSubtitle');
      const newBtn = document.getElementById('folderPickerNewBtn');
      if (titleEl) titleEl.innerText = kind === 'custom' ? '📦 移动智能文件夹' : (kind === 'doc' ? '📦 移动资料文件夹' : '📦 移动文件夹');
      if (subEl) subEl.innerText = `将「${srcName}」移动到：`;
      if (newBtn) newBtn.classList.add('hidden');
      renderFolderPickerTreeList();
      document.getElementById('folderPickerModal')?.classList.remove('hidden');
    }

    /**
     * 打开「合并文件夹」目标选择弹窗（支持自建夹、试卷夹、教材夹任意合并到目标文件夹）
     * @param {string} sourceNodeId 源文件夹树节点 ID（如 userfolder:<id> / paper:<id> / book:<id>）
     */
    function openFolderPickerForMerge(sourceNodeId) {
      hideEagleContextMenu();
      const raw = String(sourceNodeId || '').trim();
      if (!raw) return;
      const list = readUserFolders();
      let srcName = raw;
      if (raw.startsWith('paper:') || raw.startsWith('book:')) {
        const docId = raw.slice(raw.indexOf(':') + 1);
        const doc = (typeof papersData !== 'undefined' ? papersData : []).find(p => String(p.id) === docId);
        srcName = doc
          ? ((doc.materialType || 'exam') === 'book' ? parseTextbookTitle(doc.name || doc.filename).label : doc.name)
          : docId;
      } else {
        const cleanUf = raw.startsWith('userfolder:') ? raw.slice('userfolder:'.length) : raw;
        const src = list.find(x => String(x.id) === cleanUf);
        srcName = src ? src.name : cleanUf;
      }
      folderPickerState = { mode: 'merge_folder', questionIds: [], sourceId: raw };
      folderPickerSearch = '';
      const searchEl = document.getElementById('folderPickerSearchInput');
      if (searchEl) searchEl.value = '';
      initFolderPickerExpandedState('merge_folder', list, false, [], []);
      const titleEl = document.getElementById('folderPickerTitle');
      const subEl = document.getElementById('folderPickerSubtitle');
      const newBtn = document.getElementById('folderPickerNewBtn');
      if (titleEl) titleEl.innerText = '🔀 合并文件夹';
      if (subEl) subEl.innerText = `将「${srcName}」的全部题目与子夹合并到（原题保留，Ctrl+Z 可撤销）：`;
      if (newBtn) newBtn.classList.add('hidden');
      renderFolderPickerTreeList();
      document.getElementById('folderPickerModal')?.classList.remove('hidden');
    }

    function buildPickerFolderRowsHtml(list, rootKey, baseDepth, excluded, isCustom, movedId = '', kw = '', preloadedContext = null, pickerOpts = null) {
      const byId = new Map((list || []).map(x => [x.id, x]));
      const byParent = new Map();
      (list || []).forEach(item => {
        const rawPid = normalizePickerParentId(item.parentId);
        let pid = '__root__';
        if (rawPid) {
          if (byId.has(rawPid) || (!isCustom && isActiveSystemFolderParentId(rawPid))) {
            pid = rawPid;
          } else if (!isCustom && (rawPid.startsWith('paper:') || rawPid.startsWith('book:'))) {
            // 原资料已归档/隐藏的游离自建夹不混进根目录，保持「我的文件夹」干净
            pid = '__detached__';
          }
        }
        if (!byParent.has(pid)) byParent.set(pid, []);
        byParent.get(pid).push(item);
      });

      const isAssignMode = Boolean(pickerOpts && pickerOpts.isAssign);
      const isMergeMode = Boolean(pickerOpts && pickerOpts.isMerge);
      const recentAtMap = (pickerOpts && pickerOpts.recentAtMap instanceof Map) ? pickerOpts.recentAtMap : null;
      const targetQids = (pickerOpts && Array.isArray(pickerOpts.questionIds)) ? pickerOpts.questionIds : [];

      const sortSiblings = (arr) => {
        if (!isAssignMode || isCustom || !arr.length) return arr;
        return arr.slice().sort((a, b) => {
          const ar = recentAtMap ? (recentAtMap.get(String(a.id)) || 0) : 0;
          const br = recentAtMap ? (recentAtMap.get(String(b.id)) || 0) : 0;
          if (ar !== br) return br - ar;
          const ac = typeof folderCreatedAtMs === 'function' ? folderCreatedAtMs(a) : (Number(a.createdAt) || 0);
          const bc = typeof folderCreatedAtMs === 'function' ? folderCreatedAtMs(b) : (Number(b.createdAt) || 0);
          if (ac !== bc) return bc - ac;
          return compareNaturalZhLabels(a.name || '', b.name || '');
        });
      };

      const matchesSubtree = (item) => {
        if (!kw) return true;
        if (String(item.name || '').toLowerCase().includes(kw)) return true;
        return (byParent.get(item.id) || []).some(matchesSubtree);
      };

      const out = [];
      const walk = (pid, depth) => {
        const siblings = sortSiblings((byParent.get(pid) || []).filter(matchesSubtree));
        siblings.forEach(item => {
          const kids = (byParent.get(item.id) || []).filter(matchesSubtree);
          const hasKids = kids.length > 0;
          const expandKey = 'uf:' + item.id;
          const isExpanded = Boolean(kw) || folderPickerExpanded.has(expandKey);
          const movedIdsList = Array.isArray(movedId) ? movedId : (movedId ? [movedId] : []);
          const isSelfOrChild = Boolean(
            (excluded && excluded.has(item.id)) ||
            (!isCustom && typeof isFolderDescendantOrSelf === 'function' && movedIdsList.some(mid => isFolderDescendantOrSelf(list, mid, item.id)))
          );
          const exceedsDepth = !isMergeMode && movedIdsList.some(mid => !isSelfOrChild && !canPlaceFolderUnderParent(list, mid, item.id, isCustom));
          const pad = 8 + depth * 18;
          const icon = isCustom ? '🔖' : ((hasKids && isExpanded) ? '📂' : '📁');
          const count = isCustom
            ? countQuestionsForFilterSpec(item.filter)
            : collectUserFolderQuestionIds(item.id, list, null, preloadedContext).size;
          const alreadyIn = Boolean(
            isAssignMode && targetQids.length && Array.isArray(item.questionIds)
            && targetQids.every(qid => item.questionIds.some(x => String(x) === String(qid)))
          );
          const arrowHtml = hasKids
            ? `<button type="button" onclick="event.stopPropagation(); togglePickerNodeExpand('${escapeInlineJsArg(expandKey)}')" class="w-5 h-6 inline-flex items-center justify-center rounded text-slate-400 hover:text-slate-700 hover:bg-slate-200/70 cursor-pointer shrink-0 select-none text-[10px]" aria-label="${isExpanded ? '收起子文件夹' : '展开子文件夹'}">${isExpanded ? '▾' : '▸'}</button>`
            : `<span class="w-5 inline-block shrink-0"></span>`;
          if (isSelfOrChild || exceedsDepth) {
            const reason = isSelfOrChild ? (isMergeMode ? '源文件夹/子夹' : '当前目录') : `超过${MAX_FOLDER_DEPTH}层上限`;
            out.push(`<div class="w-full flex items-center gap-0.5 rounded-md text-xs text-slate-300 cursor-not-allowed select-none pr-2 py-1" style="padding-left:${pad}px">${arrowHtml}<span class="truncate flex-1">${icon} ${escapeHtml(item.name)}（${reason}）</span><span class="font-mono text-[11px] shrink-0 ml-2">${count}</span></div>`);
          } else {
            const inBadge = alreadyIn
              ? `<span class="text-[10px] px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200/70 shrink-0">✓ 已在</span>`
              : '';
            out.push(`<div class="w-full flex items-center gap-0.5 rounded-md hover:bg-emerald-50 transition-colors" style="padding-left:${pad}px">${arrowHtml}<button type="button" onclick="selectFolderFromPicker('${escapeInlineJsArg(item.id)}')" class="flex-1 min-w-0 flex items-center justify-between gap-2 px-1.5 py-1.5 rounded-md text-xs text-slate-700 hover:text-emerald-900 cursor-pointer text-left"><span class="truncate">${icon} ${escapeHtml(item.name)}</span><span class="inline-flex items-center gap-1.5 shrink-0">${inBadge}<span class="font-mono text-[11px] text-slate-400">${count}</span></span></button></div>`);
          }
          if (hasKids && isExpanded) {
            walk(item.id, depth + 1);
          }
        });
      };
      walk(rootKey || '__root__', baseDepth || 0);
      return out.join('');
    }

    function renderFolderPickerTreeList() {
      const container = document.getElementById('folderPickerTreeList');
      if (!container || !folderPickerState) return;
      folderPickerNodeMeta.clear();
      const mode = folderPickerState.mode;
      const isAssign = mode === 'assign';
      const isMerge = mode === 'merge_folder';
      const isCustom = mode === 'move_custom' || mode === 'move_multi_custom';
      const isMoveDoc = mode === 'move_doc';
      const isMultiUnified = mode === 'move_multi_unified';
      const isMove = (mode === 'move_user' || mode === 'move_custom' || isMoveDoc || isMultiUnified || mode === 'move_multi_custom');
      const rawMovedIds = (mode === 'move_multi_unified' || mode === 'move_multi_custom')
        ? (folderPickerState.sourceIds || [])
        : ((isMove || isMerge) && folderPickerState.sourceId ? [folderPickerState.sourceId] : []);
      const movedIdsForCheck = rawMovedIds.map(id => (id.startsWith('userfolder:') ? id.slice('userfolder:'.length) : id));
      const movedId = isMultiUnified || mode === 'move_multi_custom' ? movedIdsForCheck : (movedIdsForCheck[0] || '');
      const pickerPreload = (!isCustom && typeof buildFolderTreePreloadContext === 'function')
        ? buildFolderTreePreloadContext({ chaptersAssigned: false })
        : null;
      const list = isCustom
        ? readCustomSmartFolders()
        : ((pickerPreload && pickerPreload.foldersList) || readUserFolders());
      let excluded = null;
      if (mode === 'move_user' || mode === 'move_custom' || mode === 'move_multi_custom' || isMultiUnified || isMerge) {
        excluded = new Set();
        movedIdsForCheck.forEach(mid => {
          if (!mid.startsWith('paper:') && !mid.startsWith('book:')) {
            collectFolderSubtreeIds(list, mid).forEach(id => excluded.add(id));
          }
        });
        if (!excluded.size) excluded = null;
      }
      const kw = folderPickerSearch;

      const recentAtMap = new Map();
      if (isAssign && typeof readRecentFolderTargets === 'function') {
        readRecentFolderTargets().forEach(entry => {
          const clean = entry.id.startsWith('userfolder:') ? entry.id.slice('userfolder:'.length) : entry.id;
          recentAtMap.set(clean, entry.at || 0);
          recentAtMap.set(entry.id, entry.at || 0);
        });
      }
      const pickerOpts = {
        isAssign,
        isMerge,
        recentAtMap,
        questionIds: isAssign ? (folderPickerState.questionIds || []) : []
      };

      let html = '';
      if (isMoveDoc && !kw) {
        const isBookMoved = String(movedId).startsWith('book:');
        html += `<button type="button" onclick="selectFolderFromPicker('section:folders')" class="w-full text-left px-3 py-2 rounded-md border border-dashed border-slate-300 text-xs text-slate-700 hover:bg-emerald-50 hover:border-emerald-400 cursor-pointer mb-1">🏠 放到文件夹顶层（根目录）</button>`;
        html += `<button type="button" onclick="selectFolderFromPicker('__default__')" class="w-full text-left px-3 py-2 rounded-md border border-dashed border-slate-300 text-xs text-slate-700 hover:bg-emerald-50 hover:border-emerald-400 cursor-pointer mb-1">↩️ 恢复默认分组（${isBookMoved ? '教材版本' : '试卷'}）</button>`;
      } else if (isMultiUnified && !kw) {
        html += `<button type="button" onclick="selectFolderFromPicker('section:folders')" class="w-full text-left px-3 py-2 rounded-md border border-dashed border-slate-300 text-xs text-slate-700 hover:bg-emerald-50 hover:border-emerald-400 cursor-pointer mb-1">🏠 放到文件夹顶层（根目录）</button>`;
        if (rawMovedIds.some(id => id.startsWith('paper:') || id.startsWith('book:'))) {
          html += `<button type="button" onclick="selectFolderFromPicker('__default__')" class="w-full text-left px-3 py-2 rounded-md border border-dashed border-slate-300 text-xs text-slate-700 hover:bg-emerald-50 hover:border-emerald-400 cursor-pointer mb-1">↩️ 恢复各自默认分组（试卷 / 教材版本）</button>`;
        }
      } else if (isMove && !kw) {
        html += `<button type="button" onclick="selectFolderFromPicker('')" class="w-full text-left px-3 py-2 rounded-md border border-dashed border-slate-300 text-xs text-slate-700 hover:bg-emerald-50 hover:border-emerald-400 cursor-pointer mb-1">🏠 设为根目录（顶层，无父文件夹）</button>`;
      }

      if (isCustom) {
        const smartHtml = buildPickerFolderRowsHtml(list, '__root__', 0, excluded, true, movedId, kw);
        html += smartHtml || `<div class="py-6 text-center text-xs text-slate-400">${kw ? '没有匹配的智能文件夹' : '暂无其他智能文件夹可选'}</div>`;
        container.innerHTML = html;
        return;
      }

      // 置顶智能预测推荐区（仅放入题目模式且未输入搜索词时展示）
      if (isAssign && !kw && typeof predictRecommendedFoldersForQuestions === 'function') {
        const recs = predictRecommendedFoldersForQuestions(folderPickerState.questionIds, list, pickerPreload);
        if (recs.length) {
          const recRows = recs.map(r => {
            const pathHint = r.pathLabel
              ? `<span class="block text-[10px] text-slate-400 truncate">${escapeHtml(r.pathLabel)}</span>`
              : '';
            const statusHtml = r.alreadyInAll
              ? `<span class="text-[10px] px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200/70 shrink-0">✓ 已在</span>`
              : `<span class="text-[10px] px-1.5 py-0.5 rounded bg-amber-50 text-amber-700 border border-amber-200/70 shrink-0">${escapeHtml(r.reason)}</span>`;
            return `<button type="button" data-picker-rec="1" onclick="selectFolderFromPicker('${escapeInlineJsArg(r.targetId)}')" class="w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg border border-emerald-200/70 bg-emerald-50/40 hover:bg-emerald-50 hover:border-emerald-400 text-xs text-slate-800 cursor-pointer text-left transition-colors"><span class="min-w-0 flex-1"><span class="truncate block font-medium">📁 ${escapeHtml(r.label)}</span>${pathHint}</span><span class="inline-flex items-center gap-1.5 shrink-0">${statusHtml}<span class="font-mono text-[11px] text-slate-400">${r.count}</span></span></button>`;
          }).join('');
          html += `<div id="folderPickerRecommendSection" class="mb-2 pb-2 border-b border-slate-200 space-y-1"><div class="px-1.5 text-[10px] font-bold text-emerald-700 tracking-wide">✨ 猜你想放</div>${recRows}</div>`;
        }
      }

      const rootUserHtml = buildPickerFolderRowsHtml(list, '__root__', 0, excluded, false, movedId, kw, pickerPreload, pickerOpts);
      if (rootUserHtml) {
        if (isAssign || isMerge) {
          html += `<div class="px-2 pb-0.5 text-[10px] font-bold text-slate-400">📁 我的文件夹</div>`;
        }
        html += rootUserHtml;
      }

      const exams = papersData.filter(p => !p.folderHidden && (p.published || 0) > 0 && (p.materialType || 'exam') !== 'book');
      const books = papersData.filter(p => !p.folderHidden && (p.published || 0) > 0 && (p.materialType || 'exam') === 'book');
      const overrides = (pickerPreload && pickerPreload.overrides) || readDocFolderOverrides();
      const bookTreeNodes = (isAssign && typeof buildTextbookTreeNodes === 'function')
        ? buildTextbookTreeNodes(null, pickerPreload ? { includeAllBooks: true, _preloaded: pickerPreload } : { includeAllBooks: true })
        : [];
      const bookNodeByPaperId = new Map(bookTreeNodes.map(n => [String(n.paperId), n]));

      const renderBookChapterRowsHtml = (docId, chapNodes, baseDepth) => {
        if (!chapNodes || !chapNodes.length) return '';
        let rows = '';
        chapNodes.forEach(ch => {
          const allSecs = ch.children || [];
          const chSelfMatch = !kw || String(ch.label || '').toLowerCase().includes(kw);
          const matchingSecs = kw
            ? (chSelfMatch ? allSecs : allSecs.filter(s => String(s.label || '').toLowerCase().includes(kw)))
            : allSecs;
          if (kw && !chSelfMatch && !matchingSecs.length) return;

          folderPickerNodeMeta.set(ch.id, {
            id: ch.id,
            type: 'bookchapter',
            paperId: ch.paperId || docId,
            chapterKey: ch.chapterKey,
            chapterNo: ch.chapterNo,
            chapterGroupName: ch.chapterGroupName || '',
            sectionName: '',
            sectionMatchMode: 'exact',
            label: ch.label,
            pathLabel: ch.pathLabel || ch.label
          });

          const hasSecs = matchingSecs.length > 0;
          const isChExpanded = Boolean(kw && matchingSecs.length > 0) || folderPickerExpanded.has(ch.id);
          const chPad = 8 + baseDepth * 18;
          const chArrow = hasSecs
            ? `<button type="button" onclick="event.stopPropagation(); togglePickerNodeExpand('${escapeInlineJsArg(ch.id)}')" class="w-5 h-6 inline-flex items-center justify-center rounded text-slate-400 hover:text-slate-700 hover:bg-slate-200/70 cursor-pointer shrink-0 select-none text-[10px]" aria-label="${isChExpanded ? '收起小节' : '展开小节'}">${isChExpanded ? '▾' : '▸'}</button>`
            : `<span class="w-5 inline-block shrink-0"></span>`;
          const chIcon = (hasSecs && isChExpanded) ? '📂' : '📁';
          rows += `<div class="w-full flex items-center gap-0.5 rounded-md hover:bg-emerald-50 transition-colors" style="padding-left:${chPad}px">${chArrow}<button type="button" onclick="selectFolderFromPicker('${escapeInlineJsArg(ch.id)}')" class="flex-1 min-w-0 flex items-center justify-between px-1.5 py-1.5 rounded-md text-xs text-slate-700 hover:text-emerald-900 cursor-pointer text-left"><span class="truncate">${chIcon} ${escapeHtml(ch.label)}</span><span class="font-mono text-[11px] text-slate-400 shrink-0 ml-2">${ch.count || 0}</span></button></div>`;

          if (hasSecs && isChExpanded) {
            const secPad = 8 + (baseDepth + 1) * 18;
            matchingSecs.forEach(sec => {
              folderPickerNodeMeta.set(sec.id, {
                id: sec.id,
                type: 'booksection',
                paperId: sec.paperId || docId,
                chapterKey: sec.chapterKey,
                chapterNo: sec.chapterNo,
                chapterGroupName: sec.chapterGroupName || '',
                sectionName: sec.sectionName || '',
                sectionMatchMode: sec.sectionMatchMode || 'exact',
                label: sec.label,
                pathLabel: sec.pathLabel || sec.label
              });
              rows += `<div class="w-full flex items-center gap-0.5 rounded-md hover:bg-emerald-50 transition-colors" style="padding-left:${secPad}px"><span class="w-5 inline-block shrink-0"></span><button type="button" onclick="selectFolderFromPicker('${escapeInlineJsArg(sec.id)}')" class="flex-1 min-w-0 flex items-center justify-between px-1.5 py-1.5 rounded-md text-xs text-slate-700 hover:text-emerald-900 cursor-pointer text-left"><span class="truncate">📁 ${escapeHtml(sec.label)}</span><span class="font-mono text-[11px] text-slate-400 shrink-0 ml-2">${sec.count || 0}</span></button></div>`;
            });
          }
        });
        return rows;
      };

      const renderDocGroupHtml = (groupId, groupLabel, docs, prefix, formatLabel) => {
        const groupSubfoldersHtml = buildPickerFolderRowsHtml(list, groupId, 1, excluded, false, movedId, kw, pickerPreload, pickerOpts);
        let docsHtml = '';
        docs.forEach(doc => {
          const targetKey = prefix + doc.id;
          const docLabel = formatLabel(doc);
          const docSelfMatch = !kw || String(docLabel || '').toLowerCase().includes(kw) || String(doc.name || '').toLowerCase().includes(kw);
          const childUserHtml = buildPickerFolderRowsHtml(list, targetKey, 2, excluded, false, movedId, docSelfMatch ? '' : kw, pickerPreload, pickerOpts);
          const bookNode = prefix === 'book:' ? bookNodeByPaperId.get(String(doc.id)) : null;
          const chapNodes = bookNode ? (bookNode.children || []).filter(c => c.type === 'bookchapter') : [];
          const bookChapsHtml = (isAssign && chapNodes.length) ? renderBookChapterRowsHtml(doc.id, chapNodes, 2) : '';
          if (kw && !docSelfMatch && !childUserHtml && !bookChapsHtml) return;

          const docSet = collectDocFolderQuestionIds(doc.id, overrides, list, null, pickerPreload);
          const ov = overrides[String(doc.id)] || { added: [], removed: [] };
          const delta = (Array.isArray(ov.added) ? ov.added.length : 0) - (Array.isArray(ov.removed) ? ov.removed.length : 0);
          const docCount = Math.max(Math.max(0, Number(doc.published || 0) + delta), docSet.size);
          const isSelfOrChildDoc = Boolean(
            (isMove || isMerge) && typeof isFolderDescendantOrSelf === 'function' && movedIdsForCheck.some(mid => isFolderDescendantOrSelf(list, mid, targetKey))
          );
          const docAllowed = isMerge
            ? !isSelfOrChildDoc
            : (!isMove || (!isSelfOrChildDoc && movedIdsForCheck.every(mid => canPlaceFolderUnderParent(list, mid, targetKey, false))));
          const hasInnerFolders = Boolean(childUserHtml || (isAssign && chapNodes.length));
          const isDocExpanded = Boolean(kw) || folderPickerExpanded.has(targetKey);
          const docArrow = hasInnerFolders
            ? `<button type="button" onclick="event.stopPropagation(); togglePickerNodeExpand('${escapeInlineJsArg(targetKey)}')" class="w-5 h-6 inline-flex items-center justify-center rounded text-slate-400 hover:text-slate-700 hover:bg-slate-200/70 cursor-pointer shrink-0 select-none text-[10px]" aria-label="${isDocExpanded ? '收起内部文件夹' : '展开内部文件夹'}">${isDocExpanded ? '▾' : '▸'}</button>`
            : `<span class="w-5 inline-block shrink-0"></span>`;
          const docIcon = (hasInnerFolders && isDocExpanded) ? '📂' : '📁';

          if (docAllowed) {
            const docAlreadyIn = Boolean(
              isAssign && pickerOpts.questionIds.length && typeof questionsData !== 'undefined'
              && pickerOpts.questionIds.every(qid => {
                const q = questionsData.find(x => String(x.id) === String(qid));
                return q ? isQuestionInDocFolder(q, doc.id, overrides) : false;
              })
            );
            const inBadge = docAlreadyIn
              ? `<span class="text-[10px] px-1.5 py-0.5 rounded bg-slate-100 text-slate-500 shrink-0">✓ 已在</span>`
              : '';
            docsHtml += `<div class="w-full flex items-center gap-0.5 rounded-md hover:bg-emerald-50 transition-colors" style="padding-left:20px">${docArrow}<button type="button" onclick="selectFolderFromPicker('${escapeInlineJsArg(targetKey)}')" class="flex-1 min-w-0 flex items-center justify-between gap-2 px-1.5 py-1.5 rounded-md text-xs text-slate-700 hover:text-emerald-900 cursor-pointer text-left"><span class="truncate">${docIcon} ${escapeHtml(docLabel)}</span><span class="inline-flex items-center gap-1.5 shrink-0">${inBadge}<span class="font-mono text-[11px] text-slate-400">${docCount}</span></span></button></div>`;
          } else {
            const docReason = isSelfOrChildDoc ? (isMerge ? '源文件夹/子夹' : '当前目录') : `超过${MAX_FOLDER_DEPTH}层上限`;
            docsHtml += `<div class="w-full flex items-center gap-0.5 rounded-md text-xs text-slate-300 cursor-not-allowed select-none pr-2 py-1" style="padding-left:20px">${docArrow}<span class="truncate flex-1">${docIcon} ${escapeHtml(docLabel)}（${docReason}）</span><span class="font-mono text-[11px] shrink-0 ml-2">${docCount}</span></div>`;
          }
          if (isDocExpanded) {
            docsHtml += childUserHtml;
            docsHtml += bookChapsHtml;
          }
        });

        if (!docsHtml && !groupSubfoldersHtml) return '';
        let section = '';
        if (isMove) {
          const groupAllowed = movedIdsForCheck.every(mid => canPlaceFolderUnderParent(list, mid, groupId, false));
          section = groupAllowed
            ? `<button type="button" onclick="selectFolderFromPicker('${groupId}')" class="w-full flex items-center justify-between px-2.5 py-1.5 rounded-md text-xs text-slate-700 hover:bg-emerald-50 hover:text-emerald-900 cursor-pointer"><span class="truncate">📁 ${escapeHtml(groupLabel)}</span><span class="font-mono text-[11px] text-slate-400">${docs.length}</span></button>`
            : `<div class="w-full flex items-center justify-between px-2.5 py-1.5 rounded-md text-xs text-slate-300 cursor-not-allowed select-none"><span class="truncate">📁 ${escapeHtml(groupLabel)}（超过${MAX_FOLDER_DEPTH}层上限）</span><span class="font-mono text-[11px]">${docs.length}</span></div>`;
        } else {
          section = `<div class="px-2.5 py-1 text-[11px] font-semibold text-slate-500">📁 ${escapeHtml(groupLabel)}</div>`;
        }
        section += groupSubfoldersHtml + docsHtml;
        return section;
      };

      const examsHtml = renderDocGroupHtml('group:papers', '试卷', exams, 'paper:', p => p.name);
      const booksHtml = renderDocGroupHtml('group:books', '教材版本', books, 'book:', b => parseTextbookTitle(b.name || b.filename).label);

      if (examsHtml || booksHtml) {
        const docsExpanded = Boolean(kw) || folderPickerExpanded.has('section:docs');
        const docsTotal = exams.length + books.length;
        const docsTitle = isMove
          ? '或移入以下资料文件夹'
          : (isMerge ? '合并到资料文件夹（试卷 / 教材）' : '试卷与教材文件夹');
        if (isAssign && !kw) {
          html += `<button type="button" id="folderPickerDocsToggle" onclick="togglePickerNodeExpand('section:docs')" class="w-full mt-2 pt-2 border-t border-slate-200 flex items-center justify-between px-2 pb-1 text-[10px] font-bold text-slate-500 hover:text-slate-700 cursor-pointer text-left"><span>${docsExpanded ? '▾' : '▸'} ${docsTitle}（${docsTotal} 份）</span><span class="font-normal text-slate-400">${docsExpanded ? '收起' : '点击展开或直接搜索'}</span></button>`;
        } else {
          html += `<div class="mt-2 pt-2 border-t border-slate-200 text-[10px] font-bold text-slate-400 px-2 pb-1">${docsTitle}</div>`;
        }
        if (docsExpanded) {
          html += examsHtml + booksHtml;
        }
      }

      if (!rootUserHtml && !examsHtml && !booksHtml && !isMove) {
        html = `<div class="py-6 text-center text-xs text-slate-400">${kw ? '没有匹配的文件夹' : '暂无可选文件夹，点击下方「+ 新建根文件夹」创建'}</div>`;
      }
      container.innerHTML = html;
    }

    function selectFolderFromPicker(targetId) {
      if (!folderPickerState) return;
      const st = folderPickerState;
      if (st.mode === 'assign') {
        addQuestionsToFolderTarget(st.questionIds, targetId);
      } else if (st.mode === 'merge_folder') {
        if (typeof mergeFolderNodeIntoTarget === 'function') {
          void mergeFolderNodeIntoTarget(st.sourceId, targetId);
        }
      } else if (st.mode === 'move_user') {
        moveUserFolder(st.sourceId, targetId || null);
      } else if (st.mode === 'move_custom') {
        moveCustomSmartFolder(st.sourceId, targetId || null);
      } else if (st.mode === 'move_doc') {
        if (typeof moveDocFolder === 'function') moveDocFolder(st.sourceId, targetId || '__default__');
      } else if (st.mode === 'move_multi_unified') {
        if (typeof moveMultipleUnifiedFolderNodes === 'function') moveMultipleUnifiedFolderNodes(st.sourceIds, targetId || null);
      } else if (st.mode === 'move_multi_custom') {
        if (typeof moveMultipleCustomSmartFolders === 'function') moveMultipleCustomSmartFolders(st.sourceIds, targetId || null);
      }
      closeFolderPickerModal();
    }

    function createFolderFromPicker() {
      const initialIds = (folderPickerState && folderPickerState.mode === 'assign') ? folderPickerState.questionIds : [];
      const created = createUserFolder(null, initialIds);
      if (created && folderPickerState && folderPickerState.mode === 'assign') {
        if (typeof recordRecentFolderTarget === 'function') recordRecentFolderTarget(String(created.id));
        else try { localStorage.setItem(EAGLE_LAST_FOLDER_KEY, String(created.id)); } catch (e) {}
        renderRightInspector();
        showToast(`已创建文件夹「${created.name}」并放入 ${initialIds.length} 道试题`, 'success');
        closeFolderPickerModal();
      } else if (created) {
        renderFolderPickerTreeList();
      }
    }

    function closeFolderPickerModal() {
      folderPickerState = null;
      folderPickerSearch = '';
      document.getElementById('folderPickerModal')?.classList.add('hidden');
    }

    // --- folder-keyboard-nav ---
    const FOLDER_NAV_SKIP_TYPES = new Set(['section', 'hint', 'action', 'trash']);
    let folderKeyboardCursorId = '';
    let folderKeyboardArmed = false;
    let folderKeyboardIgnoreClick = false;

    function folderNodeIsEnterable(node) {
      return !!(node && node.id && !FOLDER_NAV_SKIP_TYPES.has(node.type));
    }

    function listEnterableFolderRowIds() {
      const container = document.getElementById('folderTreeContainer');
      if (!container || typeof container.querySelectorAll !== 'function') return [];
      const ids = [];
      container.querySelectorAll('[data-folder-enterable="1"]').forEach(el => {
        if (!el || !el.id || el.id.indexOf('ftree-') !== 0) return;
        ids.push(el.id.slice(6));
      });
      return ids;
    }

    function paintFolderKeyboardCursor() {
      const container = document.getElementById('folderTreeContainer');
      if (!container || typeof container.querySelectorAll !== 'function') return;
      container.querySelectorAll('.ftree-kbd-cursor').forEach(el => el.classList.remove('ftree-kbd-cursor'));
      if (!folderKeyboardCursorId) return;
      const el = document.getElementById('ftree-' + folderKeyboardCursorId);
      if (el && el.classList) el.classList.add('ftree-kbd-cursor');
    }

    function focusFolderKeyboardRow(nodeId) {
      folderKeyboardCursorId = nodeId || '';
      if (typeof paintFolderKeyboardCursor === 'function') paintFolderKeyboardCursor();
      if (!nodeId) return;
      const el = document.getElementById('ftree-' + nodeId);
      if (!el || typeof el.focus !== 'function') return;
      try { el.focus({ preventScroll: true }); } catch (err) { el.focus(); }
      if (typeof el.scrollIntoView === 'function') el.scrollIntoView({ block: 'nearest' });
    }

    function folderTreeHasKeyboardFocus() {
      const active = document.activeElement;
      const container = document.getElementById('folderTreeContainer');
      return !!(active && container && typeof container.contains === 'function' && container.contains(active));
    }

    function eventTargetInFolderTree(e) {
      const target = e && e.target;
      const container = document.getElementById('folderTreeContainer');
      return !!(target && container && typeof container.contains === 'function' && container.contains(target));
    }

    function armFolderKeyboardIfTreeEvent(e) {
      if (!eventTargetInFolderTree(e)) return folderKeyboardArmed;
      folderKeyboardArmed = true;
      const type = e && e.type;
      if (type === 'click' || type === 'pointerdown' || type === 'mousedown') {
        folderKeyboardIgnoreClick = true;
      }
      return true;
    }

    function settleFolderKeyboardAfterApply() {
      if (!folderKeyboardArmed) return;
      focusFolderKeyboardRow(folderTreeState && folderTreeState.activeId);
    }

    function blurFolderKeyboard() {
      folderKeyboardArmed = false;
      folderKeyboardCursorId = '';
      if (typeof paintFolderKeyboardCursor === 'function') paintFolderKeyboardCursor();
      const active = document.activeElement;
      const container = document.getElementById('folderTreeContainer');
      if (active && container && typeof container.contains === 'function' && container.contains(active) && typeof active.blur === 'function') {
        active.blur();
      }
    }

    function moveFolderKeyboardCursor(delta) {
      const ids = listEnterableFolderRowIds();
      if (!ids.length) return;
      let idx = ids.indexOf(folderKeyboardCursorId);
      if (idx < 0) idx = ids.indexOf(folderTreeState.activeId);
      if (idx < 0) idx = delta > 0 ? -1 : 0;
      const nextIdx = Math.max(0, Math.min(ids.length - 1, idx + delta));
      const nextId = ids[nextIdx];
      folderKeyboardArmed = true;
      if (!nextId || nextId === folderTreeState.activeId) {
        focusFolderKeyboardRow(nextId || folderTreeState.activeId);
        return;
      }
      applyFolderNode(nextId);
    }

    const questionVisitHistory = { back: [], forward: [] };
    let questionVisitLock = false;

    function noteQuestionVisit(nextId) {
      if (questionVisitLock) return;
      const next = String(nextId || '');
      const prev = currentActiveQuestionId ? String(currentActiveQuestionId) : '';
      if (!next || next === prev) return;
      if (prev) {
        questionVisitHistory.back.push(prev);
        if (questionVisitHistory.back.length > 40) questionVisitHistory.back.shift();
      }
      questionVisitHistory.forward.length = 0;
    }

    function visitQuestionByHistory(fromStack, toStack) {
      const current = currentActiveQuestionId ? String(currentActiveQuestionId) : '';
      while (fromStack.length) {
        const id = fromStack.pop();
        if (!id || id === current) continue;
        if (current) {
          toStack.push(current);
          if (toStack.length > 40) toStack.shift();
        }
        questionVisitLock = true;
        try {
          if (typeof locateQuestionById === 'function') locateQuestionById(id);
          else if (typeof focusQuestion === 'function') focusQuestion(id);
        } finally {
          questionVisitLock = false;
        }
        blurFolderKeyboard();
        return true;
      }
      return false;
    }

    function goQuestionHistoryBack() {
      return visitQuestionByHistory(questionVisitHistory.back, questionVisitHistory.forward);
    }

    function goQuestionHistoryForward() {
      return visitQuestionByHistory(questionVisitHistory.forward, questionVisitHistory.back);
    }

    function folderKeyboardBlockedByModal() {
      if (typeof document === 'undefined' || !document.getElementById) return false;
      const ids = ['originalPaperModal', 'quickLookModal'];
      for (let i = 0; i < ids.length; i++) {
        const el = document.getElementById(ids[i]);
        if (el && el.classList && !el.classList.contains('hidden')) return true;
      }
      return false;
    }

    function handleFolderKeyboardEvent(e) {
      if (!e || e.altKey || e.metaKey || e.shiftKey) return false;
      if (folderKeyboardBlockedByModal()) return false;
      const onResizeHandle = e.target && (e.target.id === 'sidebarResizeHandle' || e.target.id === 'inspectorResizeHandle');
      if (!onResizeHandle && e.ctrlKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
        const moved = e.key === 'ArrowLeft' ? goQuestionHistoryBack() : goQuestionHistoryForward();
        if (!moved) return false;
        if (typeof e.preventDefault === 'function') e.preventDefault();
        return true;
      }
      const hasFolderMulti = Boolean(folderTreeState && folderTreeState.selectedIds && folderTreeState.selectedIds.size >= 2);
      if (e.key === 'Delete' && !e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey
        && (folderKeyboardArmed || folderTreeHasKeyboardFocus() || hasFolderMulti)) {
        if (typeof e.preventDefault === 'function') e.preventDefault();
        const selected = (folderTreeState && folderTreeState.selectedIds && folderTreeState.selectedIds.size > 0)
          ? (typeof getSelectedFolderNodeIds === 'function' ? getSelectedFolderNodeIds() : Array.from(folderTreeState.selectedIds))
          : [];
        const focusedRow = document.activeElement?.closest?.('[data-folder-enterable="1"]');
        const focusedId = focusedRow?.id?.startsWith('ftree-') ? focusedRow.id.slice(6) : '';
        const fallbackId = focusedId || folderKeyboardCursorId || (folderTreeState && folderTreeState.activeId);
        const candidates = selected.length ? selected : (fallbackId ? [fallbackId] : []);
        const targets = candidates.filter(id => {
          const n = folderNodeRegistry.get(id);
          return n && (n.type === 'userfolder' || n.type === 'paper' || n.type === 'book' || n.type === 'custom');
        });
        if (targets.length && typeof confirmDeleteFolderNodes === 'function') {
          confirmDeleteFolderNodes(targets);
        }
        return true;
      }
      if (!e.ctrlKey && (folderKeyboardArmed || folderTreeHasKeyboardFocus())) {
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          if (typeof e.preventDefault === 'function') e.preventDefault();
          moveFolderKeyboardCursor(e.key === 'ArrowDown' ? 1 : -1);
          return true;
        }
        if (e.key === 'Enter' || e.key === 'F2') {
          const focusedRow = document.activeElement?.closest?.('[data-folder-enterable="1"]');
          const focusedId = focusedRow?.id?.startsWith('ftree-') ? focusedRow.id.slice(6) : '';
          const id = focusedId || folderKeyboardCursorId || (folderTreeState && folderTreeState.activeId);
          if (!id) return false;
          if (typeof e.preventDefault === 'function') e.preventDefault();
          beginInlineTreeRename(id);
          return true;
        }
        if (e.key === 'j' || e.key === 'J' || e.key === 'k' || e.key === 'K') {
          blurFolderKeyboard();
          return false;
        }
      }
      return false;
    }
    // --- /folder-keyboard-nav ---

    function syncFolderTreeActiveHighlight(nodeId) {
      const container = document.getElementById('folderTreeContainer');
      if (!container) return false;
      const targetEl = document.getElementById('ftree-' + nodeId);
      if (!targetEl) return false;
      container.querySelectorAll('[data-folder-enterable="1"]').forEach(el => {
        const n = folderNodeRegistry.get(el.id.slice('ftree-'.length));
        const isMethod = Boolean(n && n.type === 'tag' && n.tagKind === 'method');
        el.classList.remove(
          'bg-slate-100', 'text-slate-900', 'bg-violet-50', 'text-violet-900', 'font-semibold'
        );
        el.classList.add('text-slate-600', 'hover:bg-slate-100');
        const cntEl = el.lastElementChild;
        if (cntEl) {
          cntEl.classList.remove('text-slate-700', 'text-violet-700');
          cntEl.classList.add('text-slate-400');
        }
        if (el === targetEl) {
          el.classList.remove('text-slate-600', 'hover:bg-slate-100');
          el.classList.add(isMethod ? 'bg-violet-50' : 'bg-slate-100', isMethod ? 'text-violet-900' : 'text-slate-900', 'font-semibold');
          if (cntEl) {
            cntEl.classList.remove('text-slate-400');
            cntEl.classList.add(isMethod ? 'text-violet-700' : 'text-slate-700');
          }
        }
      });
      if (typeof paintFolderKeyboardCursor === 'function') paintFolderKeyboardCursor();
      if (typeof syncFolderTreeMultiSelectVisuals === 'function') syncFolderTreeMultiSelectVisuals();
      return true;
    }

    function ensurePaperFolderQuestionsLoaded(paperId) {
      if (!paperId || typeof fetch !== 'function' || typeof ensureDocumentQuestionsLoaded !== 'function') return;
      const targetPaper = papersData.find(p => String(p.id) === String(paperId));
      const wantTotal = (targetPaper && targetPaper.published) || 0;
      if (!targetPaper || wantTotal <= 0) return;
      let existingCount = 0;
      for (let i = 0; i < questionsData.length; i++) {
        if (String(questionsData[i].documentId) === String(paperId)) existingCount += 1;
      }
      if (existingCount < wantTotal) {
        void ensureDocumentQuestionsLoaded(paperId, targetPaper, wantTotal);
      }
    }

    function applyFolderNode(nodeId, preserveExpansion = false, triggerEvent = null) {
      const clickEvt = triggerEvent || (typeof window !== 'undefined' ? window.event : null);
      if (clickEvt && (clickEvt.ctrlKey || clickEvt.metaKey || clickEvt.shiftKey) && typeof handleFolderTreeMultiSelectClick === 'function') {
        if (handleFolderTreeMultiSelectClick(clickEvt, nodeId)) return;
      }
      if (folderTreeState && folderTreeState.selectedIds && folderTreeState.selectedIds.size > 0 && typeof clearFolderMultiSelection === 'function') {
        clearFolderMultiSelection({ rerender: false });
      }
      if (typeof cancelRecentQuestionDwell === 'function') cancelRecentQuestionDwell();
      let node = folderNodeRegistry.get(nodeId);
      // NOTE: 专项视图与回收站已收纳进左上角 ≡ 主菜单，可能不在左侧树注册表中，按前缀兜底构造节点
      if (!node && typeof nodeId === 'string') {
        if (nodeId.startsWith('smart:')) {
          node = { id: nodeId, type: 'smart', smartKey: nodeId.slice(6) };
        } else if (nodeId === 'trash:root') {
          node = { id: nodeId, type: 'trash' };
        } else if (nodeId === 'action:tag_manager') {
          node = { id: nodeId, type: 'action', actionKey: 'tag_manager' };
        } else if (nodeId === 'action:community') {
          node = { id: nodeId, type: 'action', actionKey: 'community' };
        }
      }
      if (!node) return;
      if (node.type === 'section') {
        toggleFolderNode(nodeId);
        return;
      }
      if (node.type === 'hint') {
        if (node.hintAction === 'create_uf') createUserFolder(null);
        else if (node.hintAction === 'create_csf') saveCurrentAsSmartFolder(null);
        else if (node.hintAction === 'create_tag_knowledge') promptCreateTreeTag(null, 'knowledge');
        else if (node.hintAction === 'create_tag_method') promptCreateTreeTag(null, 'method');
        return;
      }
      if (typeof readQuestionPosition === 'function') {
        const position = readQuestionPosition();
        if (position) folderReadingPositions.set(folderTreeState.activeId, position);
      }
      if (node.type === 'trash') {
        openRecycleBinView();
        return;
      }
      if (node.type === 'action') {
        if (node.actionKey === 'tag_manager') openTagManagerModal();
        else if (node.actionKey === 'community') openCommunityInBrowser();
        return;
      }
      if (typeof armFolderKeyboardIfTreeEvent === 'function') armFolderKeyboardIfTreeEvent(clickEvt);
      // 必须在覆盖 activeId/folderType 前记录是否正在离开自定义智能文件夹
      const leavingCustomSmart = (
        node.type !== 'custom' &&
        (filterState.folderType === 'custom' || String(folderTreeState.activeId || '').startsWith('custom:'))
      );
      folderTreeState.activeId = nodeId;
      if (folderTreeState) {
        folderTreeState.selectionAnchorId = (typeof isFolderNodeMultiSelectable === 'function' && isFolderNodeMultiSelectable(node)) ? nodeId : '';
      }
      const expandedSizeBefore = folderTreeState.expanded.size;
      // 鼠标单击只选中和筛题。若先自动展开自己并重画，随后的双击会反向收起。
      // 键盘定位等调用仍保留原来的自动展开行为。
      const revealSelection = () => { if (!preserveExpansion) expandFolderAncestors(nodeId); };

      filterState.smartFilter = '';
      filterState.recentWindow = '';
      filterState.recentOnlyOneNote = false;
      filterState.paperId = '';
      filterState.paperName = '';
      filterState.userFolderId = '';
      filterState.folderType = node.type;
      filterState.folderPaperIds = [];
      filterState.folderTagIds = [];
      filterState.folderSections = [];
      if (leavingCustomSmart) {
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

      if (node.type === 'all') {
        filterState.folderType = 'all';
      } else if (node.type === 'userfolder') {
        filterState.userFolderId = node.folderId;
        revealSelection();
      } else if (node.type === 'paper' || node.type === 'book') {
        filterState.folderPaperIds = [node.paperId];
        filterState.paperId = node.paperId;
        filterState.paperName = node.label;
        revealSelection();
        // 缺题时只拉「已入库」清单（/api/library?document=），不拉整卷 paper_detail：
        // 《思想方法导引》五百多题的原卷裁片会把主线程卡死，也会把未入库题混进题库。
        if (typeof ensurePaperFolderQuestionsLoaded === 'function') ensurePaperFolderQuestionsLoaded(node.paperId);
      } else if (node.type === 'tag') {
        filterState.folderTagIds = collectTagIds(node);
        if (!preserveExpansion) {
          expandFolderAncestors(nodeId);
          folderTreeState.expanded.add(nodeId);
          writeExpandedFolderNodes();
        }
      } else if (node.type === 'bookchapter') {
        // 章/节：用「章号/节名」筛选，不能只挂 paperId（那会把整本教材都放出来）
        filterState.folderSections = [{
          paperId: node.paperId,
          kind: 'chapter',
          value: node.chapterNo,
          groupName: node.chapterGroupName || ''
        }];
        revealSelection();
        if (typeof ensurePaperFolderQuestionsLoaded === 'function') ensurePaperFolderQuestionsLoaded(node.paperId);
      } else if (node.type === 'booksection') {
        filterState.folderSections = [{
          paperId: node.paperId,
          kind: 'section',
          chapterNo: node.chapterNo,
          groupName: node.chapterGroupName || '',
          value: node.sectionName,
          matchMode: node.sectionMatchMode || 'exact'
        }];
        revealSelection();
        if (typeof ensurePaperFolderQuestionsLoaded === 'function') ensurePaperFolderQuestionsLoaded(node.paperId);
      } else if (node.type === 'group') {
        (node.children || []).forEach(c => {
          if (c.type === 'paper') filterState.folderPaperIds.push(c.paperId);
          if (c.type === 'book') filterState.folderPaperIds.push(c.paperId);
          if (c.type === 'tag') filterState.folderTagIds.push.apply(filterState.folderTagIds, collectTagIds(c));
        });
        if (!preserveExpansion) {
          folderTreeState.expanded.add(nodeId);
          writeExpandedFolderNodes();
        }
      } else if (node.type === 'smart') {
        if (node.smartKey === 'random') {
          randomShuffleSeed = Date.now() + Math.random();
        }
        filterState.smartFilter = node.smartKey;
        filterState.recentWindow = node.smartKey === 'recent'
          ? (typeof readPreferredRecentWindow === 'function' ? readPreferredRecentWindow() : '30d')
          : '';
        filterState.folderType = 'smart';
      } else if (node.type === 'custom') {
        applyCustomSmartFolder(node.customId, preserveExpansion);
        if (typeof resumeQuestionPosition === 'function') resumeQuestionPosition(folderReadingPositions.get(nodeId));
        if (typeof settleFolderKeyboardAfterApply === 'function') settleFolderKeyboardAfterApply();
        return;
      }

      const expandedChanged = folderTreeState.expanded.size !== expandedSizeBefore;
      if (typeof resolveSortForNode === 'function') filterState.sortBy = resolveSortForNode(node);
      if (expandedChanged || typeof syncFolderTreeActiveHighlight !== 'function' || !syncFolderTreeActiveHighlight(nodeId)) {
        renderFolderTree();
      }
      renderInlineActiveChips();
      updateFavoritesBadge();
      const folderLoadSpec = (typeof buildFolderNodeFilterSpec === 'function' ? buildFolderNodeFilterSpec(node) : null)
        || (typeof buildFolderSpecFromFilter === 'function' ? buildFolderSpecFromFilter(filterState) : null);
      const shouldLoadFolderAsync = typeof nodeNeedsOnDemandFolderLoad === 'function' && nodeNeedsOnDemandFolderLoad(node, folderLoadSpec);
      if (typeof folderNodeLoading !== 'undefined') {
        if (shouldLoadFolderAsync) {
          folderNodeLoading = true;
        } else {
          if (typeof folderNodeLoadingToken !== 'undefined') folderNodeLoadingToken += 1;
          folderNodeLoading = false;
        }
      }
      applyFilters();
      if (shouldLoadFolderAsync && typeof loadActiveFolderNodeQuestions === 'function') {
        void loadActiveFolderNodeQuestions(node, folderLoadSpec, nodeId);
      }
      if (typeof resumeQuestionPosition === 'function') resumeQuestionPosition(folderReadingPositions.get(nodeId));
      if (filterState.smartFilter === 'recent' && typeof ensureRecentViewedLoaded === 'function') {
        void ensureRecentViewedLoaded(filterState.recentWindow, { onlyOneNote: Boolean(filterState.recentOnlyOneNote) });
      }
      if (typeof settleFolderKeyboardAfterApply === 'function') settleFolderKeyboardAfterApply();
    }

