// workbench-dedup.js —— 从 eagle/workbench.js 拆出的全库查重、同源变式整理与相似题查找模块。
    // ================= 阶段 3：全库查重与同源变式整理中心 =================
    const dedupState = {
      activeTab: 'duplicates',
      data: null,
      loading: false
    };

    function switchDedupTab(tab, shouldRender = true) {
      dedupState.activeTab = ['duplicates', 'variants', 'groups'].includes(tab) ? tab : 'duplicates';
      const tabs = [
        ['dedupTabDuplicates', 'duplicates'],
        ['dedupTabVariants', 'variants'],
        ['dedupTabGroups', 'groups']
      ];
      tabs.forEach(([id, key]) => {
        const el = document.getElementById(id);
        if (!el) return;
        const active = dedupState.activeTab === key;
        el.className = active
          ? 'px-3 py-1.5 rounded-t-lg border border-b-0 border-emerald-200 bg-emerald-50 text-emerald-800 font-semibold cursor-pointer'
          : 'px-3 py-1.5 rounded-t-lg border border-b-0 border-transparent text-slate-600 hover:bg-slate-50 font-medium cursor-pointer';
      });
      if (shouldRender) renderDedupCenterBody();
    }

    async function loadDedupScanData() {
      const body = document.getElementById('dedupCenterBody');
      dedupState.loading = true;
      if (body) body.innerHTML = '<div class="py-12 text-center text-slate-400">正在本机扫描全部文字题干……</div>';
      try {
        const res = await fetch(`${API_BASE}/api/library/dedup/scan`, { cache: 'no-store' });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || `扫描失败 (HTTP ${res.status})`);
        dedupState.data = data;
        const cD = document.getElementById('dedupCountDuplicates');
        const cV = document.getElementById('dedupCountVariants');
        const cG = document.getElementById('dedupCountGroups');
        if (cD) cD.textContent = String((data.duplicate_groups || []).length);
        if (cV) cV.textContent = String((data.variant_suggestions || []).length);
        if (cG) cG.textContent = String((data.variant_groups || []).length);
        renderDedupCenterBody();
      } catch (e) {
        if (body) {
          body.innerHTML = `<div class="py-10 text-center text-rose-600">${escapeHtml(e?.message || '扫描失败')}</div>`;
        }
      } finally {
        dedupState.loading = false;
      }
    }

    function renderDedupCenterBody() {
      const body = document.getElementById('dedupCenterBody');
      if (!body || !dedupState.data) return;
      const d = dedupState.data;

      if (dedupState.activeTab === 'duplicates') {
        const groups = d.duplicate_groups || [];
        if (!groups.length) {
          body.innerHTML = '<div class="py-12 text-center text-slate-500">🎉 当前题库文字题干净整洁，没有发现未整理的重复原题。</div>';
          return;
        }
        body.innerHTML = groups.map((grp, gIdx) => {
          const keepId = grp.keep_suggested_id;
          const mergeIds = (grp.items || []).map(it => it.publication_id).filter(id => id !== keepId);
          const firstItem = grp.items[0];
          const secondItem = grp.items[1];
          return `
            <div class="p-4 rounded-xl border border-slate-200 bg-white shadow-2xs space-y-3">
              <div class="flex flex-wrap items-center justify-between gap-2">
                <div class="flex items-center gap-2">
                  <span class="px-2 py-0.5 rounded bg-amber-100 text-amber-900 font-bold text-[11px]">重复组 #${gIdx + 1}（共 ${grp.items.length} 题）</span>
                  <span class="text-slate-500 text-[11px]">推荐保留 <strong>${escapeHtml((grp.items.find(x => x.publication_id === keepId) || firstItem).short_id)}</strong>，其余均完整保留核验证据后移入回收站</span>
                </div>
                <div class="flex items-center gap-2">
                  <button type="button" onclick='mergeDuplicateClusterInEagle("${escapeInlineJsArg(keepId)}", ${JSON.stringify(mergeIds)})' class="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-semibold cursor-pointer">
                    🔗 合并为 1 题（保留全部原卷/手写证据）
                  </button>
                  ${firstItem && secondItem ? `<button type="button" onclick="dismissSimilarityPairInEagle('${escapeInlineJsArg(firstItem.publication_id)}', '${escapeInlineJsArg(secondItem.publication_id)}')" class="px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-100 text-slate-600 cursor-pointer">仍保留独立题</button>` : ''}
                </div>
              </div>
              <div class="grid grid-cols-1 md:grid-cols-2 gap-3">
                ${(grp.items || []).map(it => renderDedupItemSummaryCard(it)).join('')}
              </div>
            </div>
          `;
        }).join('');
        triggerKaTeX(body);
        return;
      }

      if (dedupState.activeTab === 'variants') {
        const pairs = d.variant_suggestions || [];
        if (!pairs.length) {
          body.innerHTML = '<div class="py-12 text-center text-slate-500">当前没有新的疑似变式推荐。你可以在题库多选同源题点下方「互绑变式组」。</div>';
          return;
        }
        body.innerHTML = pairs.map((pair, idx) => `
          <div class="p-4 rounded-xl border border-slate-200 bg-white shadow-2xs space-y-3">
            <div class="flex items-center justify-between gap-2">
              <span class="px-2 py-0.5 rounded bg-indigo-50 text-indigo-800 border border-indigo-200 font-semibold text-[11px]">疑似变式 #${idx + 1} · 骨架相似度 ${Math.round((pair.score || 0) * 100)}%</span>
              <div class="flex items-center gap-2">
                <button type="button" onclick='bindVariantPairInEagle(${JSON.stringify([pair.a.publication_id, pair.b.publication_id])})' class="px-3 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white font-semibold cursor-pointer">🔄 互绑为变式题组</button>
                <button type="button" onclick="dismissSimilarityPairInEagle('${escapeInlineJsArg(pair.a.publication_id)}', '${escapeInlineJsArg(pair.b.publication_id)}')" class="px-2.5 py-1 rounded-lg border border-slate-200 bg-white hover:bg-slate-100 text-slate-600 cursor-pointer">忽略</button>
              </div>
            </div>
            <div class="grid grid-cols-1 md:grid-cols-2 gap-3">
              ${renderDedupItemSummaryCard(pair.a)}
              ${renderDedupItemSummaryCard(pair.b)}
            </div>
          </div>
        `).join('');
        triggerKaTeX(body);
        return;
      }

      const vGroups = d.variant_groups || [];
      if (!vGroups.length) {
        body.innerHTML = '<div class="py-12 text-center text-slate-500">还没有已绑定的变式题组。勾选 2 道以上题目点击底栏「🔄 互绑变式组」或从推荐列表绑定即可。</div>';
        return;
      }
      body.innerHTML = vGroups.map((vg, idx) => `
        <div class="p-4 rounded-xl border border-slate-200 bg-white shadow-2xs space-y-3">
          <div class="flex items-center justify-between">
            <span class="px-2 py-0.5 rounded bg-emerald-50 text-emerald-800 border border-emerald-200 font-bold text-[11px]">变式组 #${idx + 1}（共 ${(vg.items || []).length} 道可互换变式）</span>
            <span class="text-[11px] text-slate-400 font-mono">${escapeHtml(vg.variant_group_id)}</span>
          </div>
          <div class="grid grid-cols-1 md:grid-cols-2 gap-3">
            ${(vg.items || []).map(it => `
              <div class="relative">
                ${renderDedupItemSummaryCard(it)}
                <button type="button" onclick="unbindVariantInEagle('${escapeInlineJsArg(it.publication_id)}')" class="mt-1 text-[11px] text-rose-600 hover:underline cursor-pointer">从此变式组解绑</button>
              </div>
            `).join('')}
          </div>
        </div>
      `).join('');
      triggerKaTeX(body);
    }

    async function mergeDuplicateClusterInEagle(keepId, mergeIds) {
      try {
        const res = await fetch(`${API_BASE}/api/library/dedup/merge`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-QB-Request': '1', 'Referer': window.location.href },
          body: JSON.stringify({ keep_id: keepId, merge_ids: mergeIds })
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || '合并失败');
        const removed = new Set((data.merged_ids || mergeIds || []).map(String));
        for (let i = questionsData.length - 1; i >= 0; i -= 1) {
          if (removed.has(String(questionsData[i].id))) {
            questionsData.splice(i, 1);
          }
        }
        removed.forEach(id => {
          basketQuestionIds.delete(id);
          selectedQuestionIds.delete(id);
          eagleVirtualList.invalidateQuestion(id);
        });
        await refreshQuestionsInLibraryByIds([keepId]);
        updateBasketBadges();
        if (typeof refreshLibraryTrash === 'function') {
          refreshLibraryTrash().then(() => {
            if (typeof renderFolderTree === 'function') renderFolderTree();
          }).catch(() => {});
        }
        showToast(`已合并 ${removed.size} 题，多源核验证据与标签已全部归档`, 'success');
        await loadDedupScanData();
      } catch (e) {
        showToast(e?.message || '合并失败', 'error');
      }
    }

    async function dismissSimilarityPairInEagle(aId, bId) {
      try {
        const res = await fetch(`${API_BASE}/api/library/dedup/dismiss`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-QB-Request': '1', 'Referer': window.location.href },
          body: JSON.stringify({ a_id: aId, b_id: bId })
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || '操作失败');
        showToast('已记为独立题，不再提醒', 'info');
        await loadDedupScanData();
      } catch (e) {
        showToast(e?.message || '操作失败', 'error');
      }
    }

    async function bindVariantPairInEagle(ids) {
      try {
        const res = await fetch(`${API_BASE}/api/library/variants/bind`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-QB-Request': '1', 'Referer': window.location.href },
          body: JSON.stringify({ publication_ids: ids })
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || '绑定失败');
        await refreshQuestionsInLibraryByIds(data.publication_ids || ids);
        showToast('已互绑为同源变式题组', 'success');
        await loadDedupScanData();
      } catch (e) {
        showToast(e?.message || '绑定失败', 'error');
      }
    }

    async function unbindVariantInEagle(pubId) {
      const target = questionsData.find(x => String(x.id) === String(pubId));
      const affectedIds = [
        String(pubId),
        ...((target && Array.isArray(target.variantPeers)) ? target.variantPeers.map(p => String(p.id)) : [])
      ];
      try {
        const res = await fetch(`${API_BASE}/api/library/variants/unbind`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-QB-Request': '1', 'Referer': window.location.href },
          body: JSON.stringify({ publication_id: pubId })
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || '解绑失败');
        await refreshQuestionsInLibraryByIds(affectedIds);
        showToast('已解除该题的变式组绑定', 'info');
        await loadDedupScanData();
      } catch (e) {
        showToast(e?.message || '解绑失败', 'error');
      }
    }

    // ================= 阶段 3d：单题右键查找题库最相似题目 =================
    const similarModalState = {
      targetId: '',
      limit: 10,
      loading: false,
      data: null
    };

    function openSimilarQuestionsModal(pubId) {
      const modal = document.getElementById('similarQuestionsModal');
      if (!modal || !pubId) return;
      similarModalState.targetId = String(pubId);
      const sel = /** @type {HTMLSelectElement | null} */ (document.getElementById('similarLimitSelect'));
      if (sel) {
        const parsed = parseInt(sel.value, 10);
        similarModalState.limit = [10, 20, 30].includes(parsed) ? parsed : 10;
      }
      modal.classList.remove('hidden');
      const body = document.getElementById('similarQuestionsBody');
      if (body) body.scrollTop = 0;
      loadSimilarQuestionsData();
    }

    function closeSimilarQuestionsModal() {
      document.getElementById('similarQuestionsModal')?.classList.add('hidden');
    }

    function changeSimilarQuestionsLimit(val) {
      const parsed = parseInt(val, 10);
      similarModalState.limit = (parsed >= 1 && parsed <= 40) ? parsed : 10;
      loadSimilarQuestionsData();
    }

    function formatSimilarOptionsPreview(options) {
      if (!options || typeof options !== 'object') return '';
      const keys = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'].filter(k => options[k]);
      if (!keys.length) return '';
      return keys.map(k => `<span class="inline-block mr-3"><strong class="text-slate-600">${escapeHtml(k)}.</strong> ${escapeHtml(String(options[k]))}</span>`).join('');
    }

    async function loadSimilarQuestionsData() {
      const targetId = similarModalState.targetId;
      if (!targetId) return;
      const targetBox = document.getElementById('similarTargetBox');
      const body = document.getElementById('similarQuestionsBody');
      similarModalState.loading = true;
      const localQ = questionsData.find(x => String(x.id) === targetId);
      if (targetBox) {
        if (localQ) {
          targetBox.innerHTML = `
            <div class="flex items-center justify-between gap-2 mb-1">
              <span class="font-bold text-emerald-900">当前基准题 · ${escapeHtml(localQ.shortId || '')}</span>
              <span class="text-[11px] text-slate-500">${escapeHtml(localQ.origin || '')}</span>
            </div>
            <div class="font-serif text-slate-800 leading-relaxed line-clamp-3">${escapeHtml(localQ.rawStem || '')}</div>
          `;
          triggerKaTeX(targetBox);
        } else {
          targetBox.innerHTML = '<div class="text-slate-400">正在加载当前题目信息……</div>';
        }
      }
      if (body) {
        body.innerHTML = '<div class="py-12 text-center text-slate-400">正在本机检索最相似题目……</div>';
      }
      try {
        const res = await fetch(
          `${API_BASE}/api/library/${encodeURIComponent(targetId)}/similar?limit=${similarModalState.limit}`,
          { cache: 'no-store' }
        );
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || `查找失败 (HTTP ${res.status})`);
        similarModalState.data = data;
        renderSimilarQuestionsModal();
      } catch (e) {
        if (body) {
          body.innerHTML = `<div class="py-10 text-center text-rose-600">${escapeHtml(e?.message || '查找失败')}</div>`;
        }
      } finally {
        similarModalState.loading = false;
      }
    }

    function renderSimilarQuestionsModal() {
      const targetBox = document.getElementById('similarTargetBox');
      const body = document.getElementById('similarQuestionsBody');
      const data = similarModalState.data;
      if (!body || !data) return;
      const target = data.target || {};
      if (targetBox) {
        const tTags = (target.tags || []).slice(0, 6).map(t => (
          `<span class="px-1.5 py-0.5 rounded bg-white text-slate-600 border border-emerald-200/80 text-[10px]">${escapeHtml(t)}</span>`
        )).join('');
        const tOpts = formatSimilarOptionsPreview(target.options);
        targetBox.innerHTML = `
          <div class="flex flex-wrap items-center justify-between gap-2 mb-1">
            <div class="flex items-center gap-2 min-w-0">
              <span class="px-2 py-0.5 rounded bg-emerald-600 text-white font-semibold text-[11px]">当前基准题</span>
              <span class="font-bold text-slate-900 font-mono truncate">${escapeHtml(target.short_id || '')} · 《${escapeHtml(target.source_filename || '资料')}》${target.number ? ' 第 ' + target.number + ' 题' : ''}</span>
              <span class="px-1.5 py-0.5 rounded bg-white border border-slate-200 text-slate-600 text-[10px]">${escapeHtml(target.question_type_label || '')}</span>
            </div>
            <span class="text-[11px] ${target.has_answer ? 'text-emerald-700' : 'text-slate-400'}">${target.has_answer ? '有解析' : '无解析'}</span>
          </div>
          <div class="font-serif text-slate-800 leading-relaxed text-xs line-clamp-3">${escapeHtml(target.stem || (target.is_source_image ? '（原图题 · 暂无文字题干）' : ''))}</div>
          ${tOpts ? `<div class="text-[11px] text-slate-700 mt-1 line-clamp-2">${tOpts}</div>` : ''}
          ${tTags ? `<div class="flex flex-wrap gap-1 mt-1.5">${tTags}</div>` : ''}
        `;
        triggerKaTeX(targetBox);
      }

      const noticeHtml = data.notice
        ? `<div class="p-3 rounded-lg bg-amber-50 border border-amber-200 text-amber-900 text-xs">${escapeHtml(data.notice)}</div>`
        : '';
      const items = Array.isArray(data.items) ? data.items : [];
      if (!items.length) {
        body.innerHTML = `${noticeHtml}<div class="py-12 text-center text-slate-500">当前题库里暂时没有找到明显相似的其他题目。</div>`;
        return;
      }

      const kindBadge = (item) => {
        const pct = Math.round((item.score || 0) * 100);
        if (item.kind === 'duplicate') {
          return `<span class="px-2 py-0.5 rounded bg-amber-100 text-amber-900 font-bold text-[11px]">疑似重复 · ${pct}%</span>`;
        }
        if (item.kind === 'variant') {
          return `<span class="px-2 py-0.5 rounded bg-indigo-50 text-indigo-800 border border-indigo-200 font-semibold text-[11px]">疑似变式 · ${pct}%</span>`;
        }
        if (item.kind === 'tag_related') {
          return `<span class="px-2 py-0.5 rounded bg-teal-50 text-teal-800 border border-teal-200 font-semibold text-[11px]">同标签相关 · ${pct}%</span>`;
        }
        return `<span class="px-2 py-0.5 rounded bg-sky-50 text-sky-800 border border-sky-200 font-semibold text-[11px]">相近题目 · ${pct}%</span>`;
      };

      const targetId = String(target.publication_id || similarModalState.targetId);
      body.innerHTML = noticeHtml + items.map((item, idx) => {
        const pid = String(item.publication_id || '');
        const inBasket = basketQuestionIds.has(pid);
        const reasonsHtml = (item.reasons || []).map(r => (
          `<span class="px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 text-[10px]">${escapeHtml(r)}</span>`
        )).join('');
        const tagsHtml = (item.tags || []).slice(0, 6).map(t => {
          const shared = Array.isArray(item.same_tags) && item.same_tags.includes(t);
          return `<span class="px-1.5 py-0.5 rounded text-[10px] ${shared ? 'bg-emerald-50 text-emerald-700 border border-emerald-200' : 'bg-slate-100 text-slate-600'}">${escapeHtml(t)}</span>`;
        }).join('');
        const optsHtml = formatSimilarOptionsPreview(item.options);
        const statusChips = [
          item.already_variant_peer ? '<span class="px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200 text-[10px] font-semibold">✓ 已在同变式组</span>' : '',
          item.dismissed ? '<span class="px-1.5 py-0.5 rounded bg-slate-100 text-slate-500 text-[10px]">曾标为独立题</span>' : ''
        ].filter(Boolean).join('');

        const locExtra = [
          item.page ? `P${item.page}` : '',
          item.section || item.origin || ''
        ].filter(Boolean).join(' · ');
        return `
          <div class="p-3.5 rounded-xl border border-slate-200 bg-white shadow-2xs space-y-2">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <div class="flex flex-wrap items-center gap-1.5 min-w-0">
                <span class="text-[11px] font-mono text-slate-400">#${idx + 1}</span>
                ${kindBadge(item)}
                <span class="font-bold text-slate-900 font-mono truncate">${escapeHtml(item.short_id || '')} · 《${escapeHtml(item.source_filename || '资料')}》${item.number ? ' 第 ' + item.number + ' 题' : ''}${locExtra ? ' · ' + escapeHtml(locExtra) : ''}</span>
                <span class="px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 text-[10px]">${escapeHtml(item.question_type_label || '')}</span>
                <span class="px-1.5 py-0.5 rounded text-[10px] ${item.has_answer ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-100 text-slate-500'}">${item.has_answer ? '有解析' : '无解析'}</span>
                ${statusChips}
              </div>
              <div class="flex flex-wrap items-center gap-1.5 shrink-0">
                <button type="button" onclick="mergeSimilarQuestionIntoTarget('${escapeInlineJsArg(targetId)}', '${escapeInlineJsArg(pid)}')" class="px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-semibold cursor-pointer">🔗 合并到当前题</button>
                ${item.already_variant_peer
                  ? '<span class="px-2 py-1 rounded-lg bg-indigo-50 text-indigo-700 border border-indigo-200 font-medium">✓ 已互绑变式</span>'
                  : `<button type="button" onclick="bindVariantFromSimilarModal('${escapeInlineJsArg(targetId)}', '${escapeInlineJsArg(pid)}')" class="px-2.5 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white font-semibold cursor-pointer">🔄 互绑变式组</button>`}
                <button type="button" onclick="toggleBasketFromSimilarModal('${escapeInlineJsArg(pid)}')" class="px-2.5 py-1 rounded-lg border cursor-pointer ${inBasket ? 'bg-emerald-50 border-emerald-300 text-emerald-700 font-semibold' : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-50'}">${inBasket ? '✓ 已在试题篮' : '+ 试题篮'}</button>
                <button type="button" onclick="openDedupOriginalPaper('${escapeInlineJsArg(pid)}', '${escapeInlineJsArg(item.document_id || '')}', ${Number.isInteger(item.page_idx) ? item.page_idx : 0}, '${escapeInlineJsArg(item.source_filename || '')}')" class="px-2.5 py-1 rounded-lg border border-slate-200 bg-white hover:bg-slate-100 text-slate-700 cursor-pointer">📄 查看原卷</button>
                <button type="button" onclick="locateSimilarQuestionInEagle('${escapeInlineJsArg(pid)}')" class="px-2.5 py-1 rounded-lg border border-slate-200 bg-white hover:bg-slate-100 text-slate-700 cursor-pointer">📍 定位</button>
              </div>
            </div>
            ${reasonsHtml ? `<div class="flex flex-wrap gap-1">${reasonsHtml}</div>` : ''}
            <div class="font-serif text-slate-800 leading-relaxed text-xs">${escapeHtml(item.stem || '')}</div>
            ${optsHtml ? `<div class="text-[11px] text-slate-700 leading-relaxed">${optsHtml}</div>` : ''}
            ${tagsHtml ? `<div class="flex flex-wrap gap-1 pt-0.5">${tagsHtml}</div>` : ''}
          </div>
        `;
      }).join('');
      triggerKaTeX(body);
    }

    async function mergeSimilarQuestionIntoTarget(keepId, mergeId) {
      if (!keepId || !mergeId) return;
      try {
        const res = await fetch(`${API_BASE}/api/library/dedup/merge`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-QB-Request': '1', 'Referer': window.location.href },
          body: JSON.stringify({ keep_id: keepId, merge_ids: [mergeId] })
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || '合并失败');
        const removed = new Set((data.merged_ids || [mergeId]).map(String));
        for (let i = questionsData.length - 1; i >= 0; i -= 1) {
          if (removed.has(String(questionsData[i].id))) {
            questionsData.splice(i, 1);
          }
        }
        removed.forEach(id => {
          basketQuestionIds.delete(id);
          selectedQuestionIds.delete(id);
          eagleVirtualList.invalidateQuestion(id);
        });
        await refreshQuestionsInLibraryByIds([keepId]);
        updateBasketBadges();
        if (typeof refreshLibraryTrash === 'function') {
          refreshLibraryTrash().then(() => {
            if (typeof renderFolderTree === 'function') renderFolderTree();
          }).catch(() => {});
        }
        showToast('已合并为 1 题，原卷证据与标签已保留', 'success');
        await loadSimilarQuestionsData();
      } catch (e) {
        showToast(e?.message || '合并失败', 'error');
      }
    }

    async function bindVariantFromSimilarModal(targetId, peerId) {
      if (!targetId || !peerId) return;
      try {
        const res = await fetch(`${API_BASE}/api/library/variants/bind`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-QB-Request': '1', 'Referer': window.location.href },
          body: JSON.stringify({ publication_ids: [targetId, peerId] })
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || '绑定失败');
        await refreshQuestionsInLibraryByIds(data.publication_ids || [targetId, peerId]);
        showToast('已互绑为同源变式题组', 'success');
        await loadSimilarQuestionsData();
      } catch (e) {
        showToast(e?.message || '绑定失败', 'error');
      }
    }

    function toggleBasketFromSimilarModal(pubId) {
      if (!pubId) return;
      toggleBasketItem(String(pubId));
      renderSimilarQuestionsModal();
    }

    async function locateSimilarQuestionInEagle(pubId) {
      const targetId = String(pubId || '');
      if (!targetId) return;
      closeSimilarQuestionsModal();
      if (!questionsData.some(item => String(item.id) === targetId)) {
        try {
          const res = await fetch(`${API_BASE}/api/library?ids=${encodeURIComponent(targetId)}&slim=1`, {
            headers: { 'X-QB-Request': '1', 'Referer': window.location.href },
            cache: 'no-store'
          });
          if (res.ok) {
            const data = await res.json();
            const raw = (data.items && data.items[0]) || null;
            if (raw) {
              questionsData.push(convertLibraryListItem(raw, questionsData.length));
              if (typeof applyFilters === 'function') applyFilters();
            }
          }
        } catch (e) {}
      }
      locateQuestionById(targetId);
    }

    /**
     * 在查重整理或相似题查找弹窗内直接查看目标题的原卷扫描件与多源证据。
     * 若当前列表尚未缓存该题完整数据，先通过 slim 接口补齐坐标与证据信息。
     */
    async function openDedupOriginalPaper(pubId, docId = '', pageIdx = 0, sourceFilename = '') {
      const targetId = String(pubId || '').trim();
      let found = targetId ? (questionsData.find(item => String(item.id) === targetId) || null) : null;
      if (!found && targetId) {
        try {
          const res = await fetch(`${API_BASE}/api/library?ids=${encodeURIComponent(targetId)}&slim=1`, {
            headers: { 'X-QB-Request': '1', 'Referer': window.location.href },
            cache: 'no-store'
          });
          if (res.ok) {
            const data = await res.json();
            const raw = (data.items && data.items[0]) || null;
            if (raw) {
              found = convertLibraryListItem(raw, questionsData.length);
              questionsData.push(found);
            }
          }
        } catch (e) {
          /* 拉取失败时回退到参数传入的基础文档信息打开原卷 */
        }
      }
      const resolvedDocId = String(docId || (found && found.documentId) || '').trim();
      let resolvedPageIdx = Number.isInteger(pageIdx) ? pageIdx : 0;
      if (found) {
        if (Number.isInteger(found.sourcePageIdx)) resolvedPageIdx = found.sourcePageIdx;
        else if (found.sourcePage && found.sourcePage > 0) resolvedPageIdx = found.sourcePage - 1;
      }
      const resolvedName = String(sourceFilename || (found && found.source) || '原卷查看');
      if (typeof openOriginalPaperModal === 'function') {
        openOriginalPaperModal(resolvedDocId, resolvedPageIdx, resolvedName, targetId || null);
      }
    }

