// workbench-community.js —— 从 eagle/workbench.js 拆出的社区一键上传、任务追踪与题包导入模块。
    // ================= 社区一键上传与自动下载导入 =================
    let communityPublishTarget = null;
    let communitySessionInfo = { connected: false, username: '', display_name: '', role: '', is_admin: false, site: 'https://community.tiyouju.com/' };
    let activeCommunityStagingId = '';
    let activeCommUploadTaskId = '';
    let commUploadTasksList = [];
    let commUploadHistoryList = [];
    let commUploadPollTimer = null;
    const _commUploadNotifiedDone = new Set();

    /** @param {string} id @returns {HTMLInputElement | null} */
    function _commField(id) {
      return /** @type {HTMLInputElement | null} */ (document.getElementById(id));
    }

    /** @param {string} id @returns {HTMLButtonElement | null} */
    function _commButton(id) {
      return /** @type {HTMLButtonElement | null} */ (document.getElementById(id));
    }

    function activeRunningCommTask() {
      if (activeCommUploadTaskId) {
        const bound = commUploadTasksList.find(t => t && t.task_id === activeCommUploadTaskId);
        if (bound && bound.status === 'running') return bound;
      }
      return commUploadTasksList.find(t => t && t.status === 'running') || null;
    }

    async function refreshCommunityAuthStatus(forceRefresh = true) {
      const titleEl = document.getElementById('commPubAuthTitle');
      const subEl = document.getElementById('commPubAuthSub');
      const connBtn = document.getElementById('commPubConnectBtn');
      const discBtn = document.getElementById('commPubDisconnectBtn');
      const origLabelEl = document.getElementById('commPubIncludeOriginalsLabel');
      try {
        const qs = forceRefresh ? '?refresh=1' : '';
        const resp = await fetch(`${API_BASE}/api/community/session${qs}`, { headers: { 'X-QB-Request': '1' } });
        const data = await resp.json().catch(() => ({}));
        communitySessionInfo = { ...communitySessionInfo, ...data };
        const isAdmin = Boolean(data.is_admin || data.role === 'admin');
        if (data.connected) {
          const who = data.display_name || data.username || '已授权账号';
          if (titleEl) titleEl.textContent = `已连接资源社区：${who}${isAdmin ? '（作者 / 管理员）' : ''}`;
          if (subEl) {
            subEl.textContent = isAdmin
              ? `${data.site || getCommunitySiteUrl()} · 管理员不限单包题数与每日上传次数`
              : `${data.site || getCommunitySiteUrl()} · 普通账号单包限 100 题 / 15 MB（作者可在社区设为 admin 解除限制）`;
          }
          if (origLabelEl) {
            origLabelEl.textContent = isAdmin
              ? '附带原卷 PDF / Word 文件（默认不带；若含原卷则不可设价）'
              : '附带原卷 PDF / Word 文件（默认不带，限 8 MB 内；若含原卷则不可设价）';
          }
          if (connBtn) connBtn.textContent = '重新授权';
          if (discBtn) discBtn.classList.remove('hidden');
        } else {
          if (titleEl) titleEl.textContent = '尚未连接资源社区账号';
          if (subEl) subEl.textContent = '点击右侧按钮在浏览器登录并完成人机验证授权后即可直传';
          if (connBtn) connBtn.textContent = '去授权登录';
          if (discBtn) discBtn.classList.add('hidden');
        }
      } catch (_) {
        if (titleEl) titleEl.textContent = '无法读取社区授权状态';
      }
    }

    function connectCommunityAccount() {
      const base = (communitySessionInfo.site || getCommunitySiteUrl() || 'https://community.tiyouju.com').replace(/\/+$/, '');
      const url = `${base}/#/desktop-auth`;
      openExternalCommunityUrl(url);
      showToast('已在浏览器打开社区授权页，完成登录后将自动回传给题有据', 'info');
    }

    async function disconnectCommunityAccount() {
      try {
        await fetch(`${API_BASE}/api/community/disconnect`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-QB-Request': '1' },
          body: '{}'
        });
        await refreshCommunityAuthStatus();
        showToast('已断开资源社区桌面授权', 'info');
      } catch (_) {}
    }

    function openExternalCommunityUrl(url) {
      fetch(`${API_BASE}/api/community/open-url`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-QB-Request': '1' },
        body: JSON.stringify({ url })
      }).then((resp) => {
        if (!resp.ok && typeof window !== 'undefined' && window.open) {
          window.open(url, '_blank', 'noopener,noreferrer');
        }
      }).catch(() => {
        if (typeof window !== 'undefined' && window.open) {
          window.open(url, '_blank', 'noopener,noreferrer');
        }
      });
    }

    function publishQuestionToCommunity(qid) {
      const q = (typeof questionsData !== 'undefined' ? questionsData : []).find(item => String(item.id) === String(qid));
      if (!q) {
        showToast('未找到要上传的题目', 'error');
        return;
      }
      const stemHint = String(q.stem || q.source || '').replace(/\s+/g, ' ').trim().slice(0, 32);
      const fallbackTitle = q.source ? `${q.source} · 第${q.number || ''}题` : (stemHint || '精选数学单题');
      openCommunityPublishModal({
        mode: 'question',
        publicationIds: [String(q.id)],
        defaultTitle: fallbackTitle.slice(0, 80),
        sourceLabel: `精选单题：${q.source || '题库题目'}（1 题）`,
      });
    }

    function batchPublishToCommunity() {
      const ids = Array.from(selectedQuestionIds || []).map(x => String(x)).filter(Boolean);
      if (!ids.length) {
        showToast('请先勾选至少一道要上传的题目', 'info');
        return;
      }
      if (ids.length === 1) {
        publishQuestionToCommunity(ids[0]);
        return;
      }
      openCommunityPublishModal({
        mode: 'selection',
        publicationIds: ids,
        defaultTitle: `精选合集（${ids.length} 题）`,
        sourceLabel: `已选题目合集（${ids.length} 题）`,
      });
    }

    function openCommunityPublishModal(target) {
      let resolved = null;
      if (typeof target === 'string' && target.trim()) {
        const paper = (typeof papersData !== 'undefined' ? papersData : []).find(p => String(p.id) === String(target));
        if (!paper) {
          showToast('未找到对应的试卷或教材项目', 'error');
          return;
        }
        resolved = {
          mode: 'paper',
          paperId: String(paper.id),
          publicationIds: [],
          defaultTitle: String(paper.name || '').slice(0, 80),
          sourceLabel: `${paper.materialType === 'book' ? '教材' : '试卷'}：${paper.name || ''}（${paper.published || paper.total || 0} 题）`,
        };
      } else if (target && typeof target === 'object') {
        const mode = String(target.mode || (target.paperId ? 'paper' : 'selection'));
        const publicationIds = Array.isArray(target.publicationIds) ? target.publicationIds.map(String).filter(Boolean) : [];
        if (mode === 'paper' && target.paperId) {
          return openCommunityPublishModal(String(target.paperId));
        }
        if (!publicationIds.length) {
          showToast('先选择至少一道要上传的题目', 'error');
          return;
        }
        if (mode === 'question' && publicationIds.length !== 1) {
          showToast('单题分享只能选择一道题，请重新打开这道题的分享入口。', 'error');
          return;
        }
        resolved = {
          mode,
          paperId: '',
          publicationIds,
          defaultTitle: String(target.defaultTitle || '').slice(0, 80),
          sourceLabel: String(target.sourceLabel || `已选 ${publicationIds.length} 题`),
        };
      }
      if (!resolved) {
        showToast('请先选择要上传的试卷、文件夹或题目', 'error');
        return;
      }

      communityPublishTarget = resolved;
      const modal = document.getElementById('communityPublishModal');
      if (!modal) return;
      const srcEl = document.getElementById('commPubSourceLabel');
      if (srcEl) srcEl.textContent = resolved.sourceLabel;
      const headingEl = document.getElementById('commPubHeading');
      if (headingEl) headingEl.textContent = resolved.mode === 'question' ? '分享这一道题' : '上传到题有据资源社区';
      const titleEl = _commField('commPubTitle');
      if (titleEl) titleEl.value = resolved.defaultTitle;
      const titleLabelEl = document.getElementById('commPubTitleLabel');
      if (titleLabelEl) titleLabelEl.textContent = resolved.mode === 'question' ? '分享标题' : '题包标题';
      const tagsEl = _commField('commPubTags');
      if (tagsEl) tagsEl.value = '';
      const descEl = _commField('commPubDesc');
      if (descEl) descEl.value = '';
      const origEl = _commField('commPubOriginality');
      if (origEl) origEl.value = 'compiled';

      const incOrigRow = document.getElementById('commPubIncludeOriginalsRow');
      const incOrigEl = _commField('commPubIncludeOriginals');
      const allowOriginals = resolved.mode === 'paper';
      if (incOrigRow) incOrigRow.classList.toggle('hidden', !allowOriginals);
      if (incOrigEl) incOrigEl.checked = false;

      // 统计所选范围内已关联 OneNote 的题目数量，方便作者决定是否随题附带手写思考步骤
      const pool = typeof questionsData !== 'undefined' ? questionsData : [];
      const matchingQs = resolved.mode === 'paper'
        ? pool.filter(q => String(q.documentId || '') === String(resolved.paperId))
        : pool.filter(q => resolved.publicationIds.includes(String(q.id)));
      const oneNoteCount = matchingQs.filter(q => typeof hasQuestionOneNote === 'function' && hasQuestionOneNote(q)).length;
      const oneNoteRow = document.getElementById('commPubIncludeOneNoteRow');
      const oneNoteEl = _commField('commPubIncludeOneNote');
      const oneNoteLabel = document.getElementById('commPubIncludeOneNoteLabel');
      if (oneNoteRow) oneNoteRow.classList.toggle('hidden', oneNoteCount === 0);
      if (oneNoteEl) oneNoteEl.checked = false;
      if (oneNoteLabel) {
        oneNoteLabel.textContent = `📝 附带我的 OneNote 思考与做题步骤（已关联 ${oneNoteCount} 题；导为步骤图排在题目下方，分享页可点击放大）`;
      }

      const rightsEl = _commField('commPubRights');
      if (rightsEl) rightsEl.checked = false;
      const statusEl = document.getElementById('commPubStatusLine');
      if (statusEl) {
        statusEl.className = 'hidden rounded-lg px-3 py-2 text-xs';
        statusEl.textContent = '';
      }
      const progCard = document.getElementById('commPubProgressCard');
      if (progCard) progCard.classList.add('hidden');
      const promptEl = document.getElementById('commUploadClosePrompt');
      if (promptEl) promptEl.classList.add('hidden');
      activeCommUploadTaskId = '';
      syncCommPublishButtons();
      syncCommPubPriceState();
      modal.classList.remove('hidden');
      void refreshCommunityAuthStatus(true);
    }

    function syncCommPublishButtons() {
      const task = activeCommUploadTaskId
        ? commUploadTasksList.find(t => t && t.task_id === activeCommUploadTaskId)
        : null;
      const isRunning = Boolean(task && task.status === 'running');
      const btnEl = _commButton('commPubSubmitBtn');
      const cancelBtn = document.getElementById('commPubCancelBtn');
      const bgBtn = document.getElementById('commPubBgBtn');
      if (btnEl) {
        btnEl.disabled = isRunning;
        btnEl.classList.toggle('hidden', isRunning);
        btnEl.textContent = '下一步，选择分享内容';
      }
      if (bgBtn) bgBtn.classList.toggle('hidden', !isRunning);
      if (cancelBtn) {
        cancelBtn.textContent = isRunning ? '取消上传' : '取消';
        cancelBtn.className = isRunning
          ? 'px-3.5 py-1.5 rounded-lg border border-rose-200 bg-rose-50 hover:bg-rose-100 text-xs font-semibold text-rose-700 cursor-pointer'
          : 'px-3.5 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-100 text-xs font-medium text-slate-700 cursor-pointer';
      }
    }

    function closeCommunityPublishModal(force = false) {
      const modal = document.getElementById('communityPublishModal');
      if (!modal || modal.classList.contains('hidden')) return;
      const task = activeCommUploadTaskId
        ? commUploadTasksList.find(t => t && t.task_id === activeCommUploadTaskId)
        : null;
      if (!force && task && task.status === 'running') {
        const promptEl = document.getElementById('commUploadClosePrompt');
        const descEl = document.getElementById('commUploadClosePromptDesc');
        if (descEl) {
          descEl.textContent = `「${task.title || '题包'}」正在上传（${task.percent || 0}%），点击下方选择处理方式：`;
        }
        if (promptEl) {
          promptEl.classList.remove('hidden');
          return;
        }
      }
      dismissCommunityUploadClosePrompt();
      modal.classList.add('hidden');
    }

    async function cancelCommunityUploadTask(taskId) {
      if (!taskId) return false;
      try {
        const resp = await fetch(`${API_BASE}/api/backup/community-upload/${encodeURIComponent(taskId)}/cancel`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-QB-Request': '1' },
          body: '{}'
        });
        const data = await resp.json().catch(() => ({}));
        if (resp.ok && data.task) {
          const idx = commUploadTasksList.findIndex(t => t && t.task_id === taskId);
          if (idx >= 0) commUploadTasksList[idx] = data.task;
          else commUploadTasksList.unshift(data.task);
        }
        await pollCommunityUploadTasks(true);
        return true;
      } catch (_) {
        return false;
      }
    }

    async function confirmCancelCommunityUploadFromPrompt() {
      const taskId = activeCommUploadTaskId;
      dismissCommunityUploadClosePrompt();
      if (taskId) {
        await cancelCommunityUploadTask(taskId);
      }
      setCommPublishStatus('已取消本次上传。', 'info');
      syncCommPublishButtons();
      closeCommunityPublishModal(true);
      showToast('已取消社区上传', 'info');
    }

    async function handleCommPublishFooterCancel() {
      const task = activeCommUploadTaskId
        ? commUploadTasksList.find(t => t && t.task_id === activeCommUploadTaskId)
        : null;
      if (task && task.status === 'running') {
        await cancelCommunityUploadTask(task.task_id);
        setCommPublishStatus('已取消本次上传。', 'info');
        syncCommPublishButtons();
        showToast('已取消社区上传', 'info');
        return;
      }
      closeCommunityPublishModal(true);
    }

    function renderCommunityUploadIndicators() {
      const running = commUploadTasksList.find(t => t && t.status === 'running') || null;
      const modal = document.getElementById('communityPublishModal');
      const modalOpen = Boolean(modal && !modal.classList.contains('hidden'));

      const labelEl = document.getElementById('commUploadToolbarLabel');
      const tbBtn = document.getElementById('btnCommunityUploadCenter');
      if (labelEl && tbBtn) {
        if (running) {
          labelEl.textContent = `${running.percent || 0}%`;
          labelEl.classList.remove('hidden');
          tbBtn.classList.add('bg-emerald-50', 'border-emerald-200', 'text-emerald-700');
          tbBtn.title = `正在上传「${running.title || '题包'}」(${running.percent || 0}%) · 点击查看详情与记录`;
        } else {
          labelEl.classList.add('hidden');
          labelEl.textContent = '';
          tbBtn.classList.remove('bg-emerald-50', 'border-emerald-200', 'text-emerald-700');
          tbBtn.title = `社区上传进度与记录（共 ${commUploadHistoryList.length} 条）`;
        }
      }

      const menuBadge = document.getElementById('menuBadgeUploadCount');
      if (menuBadge) {
        if (running) {
          menuBadge.textContent = `${running.percent || 0}%`;
          menuBadge.classList.remove('hidden');
          menuBadge.classList.add('is-accent');
        } else if (commUploadHistoryList.length > 0) {
          menuBadge.textContent = String(commUploadHistoryList.length);
          menuBadge.classList.remove('hidden', 'is-accent');
        } else {
          menuBadge.classList.add('hidden');
        }
      }

      const floatEl = document.getElementById('eagleUploadFloatingBar');
      if (floatEl) {
        if (running && !modalOpen) {
          floatEl.classList.remove('hidden');
          const tEl = document.getElementById('eagleUploadFloatTitle');
          const pEl = document.getElementById('eagleUploadFloatPct');
          const fEl = document.getElementById('eagleUploadFloatBarFill');
          const sEl = document.getElementById('eagleUploadFloatStage');
          if (tEl) tEl.textContent = running.title || '正在上传题包…';
          if (pEl) pEl.textContent = `${running.percent || 0}%`;
          if (fEl) fEl.style.width = `${Math.max(0, Math.min(100, Number(running.percent || 0)))}%`;
          if (sEl) sEl.textContent = running.message || '后台打包上传中…';
        } else {
          floatEl.classList.add('hidden');
        }
      }

      if (activeCommUploadTaskId) {
        const bound = commUploadTasksList.find(t => t && t.task_id === activeCommUploadTaskId);
        if (bound) renderCommPublishTaskState(bound);
      }

      const centerModal = document.getElementById('communityUploadCenterModal');
      if (centerModal && !centerModal.classList.contains('hidden')) {
        renderCommunityUploadCenterBody();
      }
    }

    function renderCommunityUploadCenterBody() {
      const bodyEl = document.getElementById('communityUploadCenterBody');
      if (!bodyEl) return;
      const runningTasks = commUploadTasksList.filter(t => t && t.status === 'running');
      const parts = [];

      if (runningTasks.length) {
        parts.push(`
          <div class="space-y-2">
            <div class="text-[11px] font-bold text-slate-500 uppercase tracking-wider">正在进行 (${runningTasks.length})</div>
            ${runningTasks.map(t => {
              const pct = Math.max(0, Math.min(100, Number(t.percent || 0)));
              const bytesText = t.bytes_total > 0 ? `${formatUploadBytes(t.bytes_sent)} / ${formatUploadBytes(t.bytes_total)}` : '';
              return `
                <div class="rounded-xl border border-emerald-200 bg-emerald-50/50 p-3 space-y-2">
                  <div class="flex items-center justify-between gap-2">
                    <div class="min-w-0">
                      <div class="font-bold text-slate-900 truncate">${escapeHtml(t.title || '未命名题包')}</div>
                      ${t.source_label ? `<div class="text-[11px] text-slate-500 truncate">${escapeHtml(t.source_label)}</div>` : ''}
                    </div>
                    <span class="font-mono font-bold text-emerald-700 shrink-0">${pct}%</span>
                  </div>
                  <div class="comm-progress-track"><div class="comm-progress-fill" style="width: ${pct}%;"></div></div>
                  <div class="flex items-center justify-between gap-2 text-[11px]">
                    <span class="text-slate-600 truncate">${escapeHtml(t.message || '上传中…')}${bytesText ? ` · ${escapeHtml(bytesText)}` : ''}</span>
                    <button type="button" onclick="cancelCommunityUploadTask('${escapeInlineJsArg(t.task_id)}')" class="px-2.5 py-1 rounded-md border border-rose-200 bg-white hover:bg-rose-50 text-rose-700 font-semibold cursor-pointer shrink-0">取消上传</button>
                  </div>
                </div>
              `;
            }).join('')}
          </div>
        `);
      }

      const statusMeta = (st) => {
        if (st === 'published' || st === 'approved' || st === 'succeeded') return { cls: 'bg-emerald-50 text-emerald-700 border-emerald-200', label: '已上架' };
        if (st === 'pending') return { cls: 'bg-amber-50 text-amber-800 border-amber-200', label: '已提交审核' };
        if (st === 'cancelled') return { cls: 'bg-slate-100 text-slate-600 border-slate-200', label: '已取消' };
        return { cls: 'bg-rose-50 text-rose-700 border-rose-200', label: '上传失败' };
      };

      parts.push(`
        <div class="space-y-2">
          <div class="text-[11px] font-bold text-slate-500 uppercase tracking-wider">上传记录 (${commUploadHistoryList.length})</div>
          ${commUploadHistoryList.length ? commUploadHistoryList.map(rec => {
            const sm = statusMeta(rec.status);
            const metaBits = [];
            if (rec.questions) metaBits.push(`${rec.questions} 题`);
            if (rec.size) metaBits.push(formatUploadBytes(rec.size));
            if (rec.onenote_count) metaBits.push(`含 ${rec.onenote_count} 题 OneNote 笔记`);
            const timeText = formatUploadTime(rec.finished_at || rec.created_at);
            if (timeText) metaBits.push(timeText);
            return `
              <div class="rounded-xl border border-slate-200 bg-white p-3 flex items-start justify-between gap-3">
                <div class="min-w-0 space-y-1 flex-1">
                  <div class="flex items-center gap-2 flex-wrap">
                    <span class="font-semibold text-slate-900 truncate">${escapeHtml(rec.title || '未命名题包')}</span>
                    <span class="px-1.5 py-0.5 rounded border text-[10px] font-semibold ${sm.cls}">${sm.label}</span>
                  </div>
                  ${rec.source_label ? `<div class="text-[11px] text-slate-500 truncate">${escapeHtml(rec.source_label)}</div>` : ''}
                  <div class="text-[11px] text-slate-400">${escapeHtml(metaBits.join(' · ') || '—')}</div>
                  ${rec.error ? `<div class="text-[11px] text-rose-600 break-words">${escapeHtml(rec.error)}</div>` : ''}
                </div>
                <div class="flex items-center gap-1.5 shrink-0">
                  ${rec.url ? `<button type="button" onclick="openExternalCommunityUrl('${escapeInlineJsArg(rec.url)}')" class="px-2.5 py-1 rounded-md border border-emerald-200 bg-emerald-50 hover:bg-emerald-100 text-emerald-700 font-medium cursor-pointer">查看</button>` : ''}
                  <button type="button" onclick="deleteCommunityUploadRecord('${escapeInlineJsArg(rec.id || '')}')" class="px-2 py-1 rounded-md border border-slate-200 bg-white hover:bg-slate-50 text-slate-500 cursor-pointer">删除</button>
                </div>
              </div>
            `;
          }).join('') : `
            <div class="rounded-xl border border-dashed border-slate-200 bg-slate-50/70 py-10 text-center text-slate-400">
              <div class="text-2xl mb-1.5">☁️</div>
              <div>还没有社区上传记录</div>
              <div class="text-[11px] mt-1">在左侧文件夹树或题卡上右键，选择「上传到社区」即可开始分享。</div>
            </div>
          `}
        </div>
      `);

      bodyEl.innerHTML = parts.join('');
    }

    async function deleteCommunityUploadRecord(recordId) {
      if (!recordId) return;
      try {
        await fetch(`${API_BASE}/api/backup/community-upload/history`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-QB-Request': '1' },
          body: JSON.stringify({ id: recordId })
        });
        await pollCommunityUploadTasks(true);
      } catch (_) {}
    }

    async function clearCommunityUploadHistory() {
      if (!commUploadHistoryList.length) return;
      if (!window.confirm('确认清空社区上传历史记录？（不会删除已上传到社区的题包）')) return;
      try {
        await fetch(`${API_BASE}/api/backup/community-upload/history`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-QB-Request': '1' },
          body: JSON.stringify({ action: 'clear' })
        });
        await pollCommunityUploadTasks(true);
      } catch (_) {}
    }

    async function pollCommunityUploadTasks(once = false) {
      if (typeof fetch !== 'function') return;
      try {
        const resp = await fetch(`${API_BASE}/api/backup/community-upload/tasks`, {
          headers: { 'X-QB-Request': '1' },
          cache: 'no-store'
        });
        if (!resp.ok) return;
        const data = await resp.json().catch(() => ({}));
        commUploadTasksList = Array.isArray(data.tasks) ? data.tasks : [];
        commUploadHistoryList = Array.isArray(data.history) ? data.history : [];

        for (const t of commUploadTasksList) {
          if (!t || !t.task_id) continue;
          if (t.status === 'succeeded' && !_commUploadNotifiedDone.has(t.task_id)) {
            _commUploadNotifiedDone.add(t.task_id);
            const modal = document.getElementById('communityPublishModal');
            const modalClosedOrOther = !modal || modal.classList.contains('hidden') || activeCommUploadTaskId !== t.task_id;
            if (modalClosedOrOther) {
              showToast(`「${t.title || '题包'}」已上传到资源社区（${t.questions || 0} 题）`, 'success');
            } else {
              showToast(`已上传提交（${t.questions || 0} 题）！`, 'success');
            }
          } else if (t.status === 'failed' && !_commUploadNotifiedDone.has(t.task_id)) {
            _commUploadNotifiedDone.add(t.task_id);
            const modal = document.getElementById('communityPublishModal');
            const modalClosedOrOther = !modal || modal.classList.contains('hidden') || activeCommUploadTaskId !== t.task_id;
            if (modalClosedOrOther) {
              showToast(`「${t.title || '题包'}」上传失败：${t.error || '请查看上传记录'}`, 'error');
            }
          }
        }

        renderCommunityUploadIndicators();
      } catch (_) {
      } finally {
        const hasRunning = commUploadTasksList.some(t => t && t.status === 'running');
        clearTimeout(commUploadPollTimer);
        if (hasRunning && !once) {
          commUploadPollTimer = setTimeout(() => { void pollCommunityUploadTasks(false); }, 600);
        } else if (hasRunning && once) {
          commUploadPollTimer = setTimeout(() => { void pollCommunityUploadTasks(false); }, 600);
        }
      }
    }

    async function submitCommunityPublish() {
      if (!communityPublishTarget) return;
      if (communityPublishTarget.mode === 'question' && communityPublishTarget.publicationIds?.length !== 1) {
        setCommPublishStatus('单题分享只能上传一道题，请重新选择。', 'error');
        return;
      }
      const fieldEl = (id) => /** @type {HTMLInputElement | null} */ (document.getElementById(id));
      const title = (fieldEl('commPubTitle')?.value || '').trim();
      const stage = (fieldEl('commPubStage')?.value || '高中').trim();
      const subject = (fieldEl('commPubSubject')?.value || '数学').trim();
      const year = Number(fieldEl('commPubYear')?.value || 2026);
      const rawTags = (fieldEl('commPubTags')?.value || '').trim();
      const tags = rawTags ? rawTags.split(/[,，]/).map(s => s.trim()).filter(Boolean) : [];
      const originality = (fieldEl('commPubOriginality')?.value || 'compiled').trim();
      const priceYuan = (fieldEl('commPubPrice')?.value || '0').trim();
      const description = (fieldEl('commPubDesc')?.value || '').trim();
      const includeOriginals = communityPublishTarget.mode === 'paper' && Boolean(fieldEl('commPubIncludeOriginals')?.checked);
      const includeOneNoteRow = document.getElementById('commPubIncludeOneNoteRow');
      const includeOneNote = Boolean(includeOneNoteRow && !includeOneNoteRow.classList.contains('hidden') && fieldEl('commPubIncludeOneNote')?.checked);
      const rightsConfirmed = Boolean(fieldEl('commPubRights')?.checked);

      if (!title) { setCommPublishStatus('请填写题包标题。', 'error'); return; }
      if (!rightsConfirmed) { setCommPublishStatus('请先勾选版权声明确认。', 'error'); return; }
      setCommPublishStatus('', 'info');

      try {
        const reqPayload = {
          share_kind: communityPublishTarget.mode === 'question' ? 'question' : 'collection',
          title,
          stage,
          subject,
          year,
          tags,
          originality,
          price_yuan: priceYuan,
          description,
          include_originals: includeOriginals,
          include_onenote: includeOneNote,
          rights_confirmed: rightsConfirmed,
          originals_confirmed: includeOriginals,
          source_label: communityPublishTarget.sourceLabel || '',
          site_url: getCommunitySiteUrl()
        };
        if (communityPublishTarget.mode === 'paper') {
          reqPayload.paper_ids = [communityPublishTarget.paperId];
        } else {
          reqPayload.publication_ids = communityPublishTarget.publicationIds;
        }
        const target = communityPublishTarget;
        const choices = await chooseCommunityFields(API_BASE, {
          paper_ids: reqPayload.paper_ids, publication_ids: reqPayload.publication_ids
        }, {originals: includeOriginals, oneNote: includeOneNote});
        if (!choices || target !== communityPublishTarget) return;
        reqPayload.share_fields = choices.share_fields;
        const resp = await fetch(`${API_BASE}/api/backup/community-upload/start`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-QB-Request': '1' },
          body: JSON.stringify(reqPayload)
        });
        const body = await resp.json().catch(() => ({}));
        if (resp.status === 401 && body.needs_auth) {
          setCommPublishStatus(body.error || '请先在浏览器完成资源社区授权登录后再点击上传。', 'error');
          void refreshCommunityAuthStatus(false);
          return;
        }
        if (!resp.ok || !body.ok) {
          throw new Error(body.error || '启动上传任务失败，请稍后重试。');
        }
        activeCommUploadTaskId = body.task_id || '';
        if (body.task) {
          commUploadTasksList.unshift(body.task);
          renderCommPublishTaskState(body.task);
          renderCommunityUploadIndicators();
        }
        clearTimeout(commUploadPollTimer);
        commUploadPollTimer = setTimeout(() => { void pollCommunityUploadTasks(false); }, 400);
      } catch (err) {
        setCommPublishStatus(err.message || '上传社区失败。', 'error');
      }
    }

    async function handleProtocolCommunityAuth(payload) {
      await refreshCommunityAuthStatus();
      const name = (payload && (payload.display_name || payload.username)) || communitySessionInfo.display_name || communitySessionInfo.username || '社区账号';
      showToast(`资源社区已授权连接：${name}`, 'success');
    }

    async function handleProtocolImportPack(payload) {
      const url = (payload && payload.url) ? String(payload.url).trim() : '';
      if (!url) return;
      const modal = document.getElementById('communityImportModal');
      const bodyEl = document.getElementById('commImportBody');
      const confirmBtn = _commButton('commImportConfirmBtn');
      activeCommunityStagingId = '';
      if (confirmBtn) confirmBtn.disabled = true;
      if (bodyEl) bodyEl.innerHTML = `<p class="text-slate-600">正在下载并核对社区题包「${escapeHtml(payload.title || '题包')}」…</p>`;
      if (modal) modal.classList.remove('hidden');
      try {
        const resp = await fetch(`${API_BASE}/api/backup/fetch-and-inspect`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-QB-Request': '1' },
          body: JSON.stringify({
            url,
            title: payload.title || '',
            pack_id: payload.pack_id || ''
          })
        });
        const data = await resp.json().catch(() => ({}));
        if (!resp.ok) throw new Error(data.error || '未能下载或解析该社区题包');
        activeCommunityStagingId = String(data.staging_id || '');
        renderCommunityImportBody(data);
      } catch (err) {
        if (bodyEl) bodyEl.innerHTML = `<p class="text-rose-600 font-medium">${escapeHtml(err.message || '下载题包失败')}</p>`;
      }
    }

    async function handleLocalZipDropImport(file) {
      if (!file) return;
      const modal = document.getElementById('communityImportModal');
      const bodyEl = document.getElementById('commImportBody');
      const confirmBtn = _commButton('commImportConfirmBtn');
      activeCommunityStagingId = '';
      if (confirmBtn) confirmBtn.disabled = true;
      if (bodyEl) bodyEl.innerHTML = `<p class="text-slate-600">正在读取并检查本地题包「${escapeHtml(file.name)}」…</p>`;
      if (modal) modal.classList.remove('hidden');
      try {
        const resp = await fetch(`${API_BASE}/api/backup/inspect`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/zip',
            'X-QB-Request': '1',
            'X-Filename': encodeURIComponent(file.name || 'pack.zip')
          },
          body: file
        });
        const data = await resp.json().catch(() => ({}));
        if (!resp.ok) throw new Error(data.error || '不是有效的题有据题包文件');
        activeCommunityStagingId = String(data.staging_id || '');
        renderCommunityImportBody({ ...data, title: file.name.replace(/\.zip$/i, '') });
      } catch (err) {
        if (bodyEl) bodyEl.innerHTML = `<p class="text-rose-600 font-medium">${escapeHtml(err.message || '读取本地题包失败')}</p>`;
      }
    }


    async function confirmStagedCommunityImport() {
      if (!activeCommunityStagingId) return;
      const confirmBtn = _commButton('commImportConfirmBtn');
      if (confirmBtn) { confirmBtn.disabled = true; confirmBtn.textContent = '正在合并…'; }
      try {
        const resp = await fetch(`${API_BASE}/api/backup/import-staged`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-QB-Request': '1' },
          body: JSON.stringify({ staging_id: activeCommunityStagingId })
        });
        const data = await resp.json().catch(() => ({}));
        if (!resp.ok) throw new Error(data.error || '合并题包失败');
        activeCommunityStagingId = '';
        closeCommunityImportModal(true);
        const added = Number((data.report && (data.report.publications_added || data.report.added_questions || data.report['新增题目'])) || 0);
        const cloudHint = data.cloud_folder && data.cloud_folder.folder_name
          ? `，已默认放入「${data.cloud_folder.folder_name}」文件夹`
          : '';
        showToast((added ? `已合并入库：新增 ${added} 道题` : '题包已合并到题库') + cloudHint, 'success');
        if (typeof loadFoldersFromServer === 'function') await loadFoldersFromServer({ rerender: true });
        if (typeof loadInitialLibraryData === 'function') loadInitialLibraryData();
        if (typeof refreshPapersData === 'function') refreshPapersData();
      } catch (err) {
        showToast(err.message || '合并题包失败', 'error');
        if (confirmBtn) { confirmBtn.disabled = false; confirmBtn.textContent = '一键合并入库'; }
      }
    }

    function closeCommunityImportModal(skipDiscard = false) {
      const modal = document.getElementById('communityImportModal');
      if (modal) modal.classList.add('hidden');
      const confirmBtn = _commButton('commImportConfirmBtn');
      if (confirmBtn) { confirmBtn.disabled = true; confirmBtn.textContent = '一键合并入库'; }
      if (!skipDiscard && activeCommunityStagingId) {
        const sid = activeCommunityStagingId;
        activeCommunityStagingId = '';
        void fetch(`${API_BASE}/api/backup/discard-staged`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-QB-Request': '1' },
          body: JSON.stringify({ staging_id: sid })
        }).catch(() => {});
      }
    }

