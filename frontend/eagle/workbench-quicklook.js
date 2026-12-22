    // workbench-quicklook.js —— 从 eagle/workbench.js 拆出的原卷扫描核验与空格快速审题模块。
    // ================= 原卷核验证据扫描件模态框（Devin 规范原卷交互） =================
    let quickLookShowAnalysis = false;
    let quickLookQuestionIndex = 0;
    const opState = {
      paperId: '',
      pageIdx: 0,
      paperName: '',
      questionId: null,
      question: null,
      baseQuestion: null,
      activeSourceIndex: 0,
      fallbackCropUrl: '',
      showingFallbackCrop: false,
      mode: 'page', // 'page' (整页位置) 或 'question' (只看本题)
      zoom: 1.0,
      recropActive: false,
      recropStart: null,
      recropRect: null,
      recropOcrDraft: null,
      // 这份原卷实际有的页码（升序）。答案常常印在下一页，翻页得先知道有哪些页。
      pageList: [],
      // 这道题所在的那一页：翻到别处以后还能一键回来。
      questionPageIdx: null,
      isPanning: false,
      panStartX: 0,
      panStartY: 0,
      scrollStartX: 0,
      scrollStartY: 0,
      pointerId: null
    };

    // 同一份资料的页码清单不变，读一次就够（翻页时不用反复问后端）。
    const opPageCache = new Map();

    function renderOriginalPaperBoxes() {
      const boxLayer = document.getElementById('opBoxLayer');
      const img = document.getElementById('opPaperImg');
      const canvas = document.getElementById('opCanvasContent');
      if (!boxLayer || !canvas) return;

      boxLayer.innerHTML = '';
      boxLayer.classList.remove('op-boxes-hidden');
      const q = opState.question;
      if (!q || opState.showingFallbackCrop) {
        canvas.classList.remove('overflow-hidden');
        canvas.style.aspectRatio = '';
        if (img) {
          img.style.position = '';
          img.style.width = '100%';
          img.style.maxWidth = '';
          img.style.left = '';
          img.style.top = '';
        }
        return;
      }

      const regions = extractQuestionRegions(q, opState.pageIdx);
      if (!regions.length) {
        canvas.classList.remove('overflow-hidden');
        canvas.style.aspectRatio = '';
        if (img) {
          img.style.position = '';
          img.style.width = '100%';
          img.style.maxWidth = '';
          img.style.left = '';
          img.style.top = '';
        }
        return;
      }

      if (opState.mode === 'question') {
        const bboxes = regions.map(r => r.bbox);
        const x0 = Math.max(0, Math.min(...bboxes.map(b => b[0])) - 10);
        const y0 = Math.max(0, Math.min(...bboxes.map(b => b[1])) - 10);
        const x1 = Math.min(1000, Math.max(...bboxes.map(b => b[2])) + 10);
        const y1 = Math.min(1000, Math.max(...bboxes.map(b => b[3])) + 10);
        const rw = Math.max(1, x1 - x0);
        const rh = Math.max(1, y1 - y0);

        canvas.classList.add('overflow-hidden');
        if (img && img.naturalWidth > 0) {
          canvas.style.aspectRatio = `${(rw * img.naturalWidth)} / ${(rh * img.naturalHeight)}`;
        }
        if (img) {
          img.style.position = 'absolute';
          img.style.width = `${100000 / rw}%`;
          img.style.maxWidth = 'none';
          img.style.left = `${-100 * x0 / rw}%`;
          img.style.top = `${-100 * y0 / rh}%`;
        }

        regions.forEach(region => {
          const adjBbox = [
            (region.bbox[0] - x0) * 1000 / rw,
            (region.bbox[1] - y0) * 1000 / rh,
            (region.bbox[2] - x0) * 1000 / rw,
            (region.bbox[3] - y0) * 1000 / rh
          ];
          boxLayer.appendChild(createSourceBoxElement(adjBbox, region.kind));
        });
      } else {
        canvas.classList.remove('overflow-hidden');
        canvas.style.aspectRatio = '';
        if (img) {
          img.style.position = '';
          img.style.width = '100%';
          img.style.maxWidth = '';
          img.style.left = '';
          img.style.top = '';
        }

        regions.forEach(region => {
          boxLayer.appendChild(createSourceBoxElement(region.bbox, region.kind));
        });
      }
    }

    function setOpMode(mode) {
      opState.mode = mode;
      const btnPage = document.getElementById('btnOpModePage');
      const btnQuestion = document.getElementById('btnOpModeQuestion');
      if (btnPage && btnQuestion) {
        if (mode === 'page') {
          btnPage.className = 'px-2.5 py-1 rounded border border-emerald-600 text-xs font-semibold bg-emerald-600 text-white shadow-2xs cursor-pointer';
          btnQuestion.className = 'px-2.5 py-1 rounded border border-slate-200 text-xs font-medium bg-slate-100 text-slate-700 hover:bg-slate-200 cursor-pointer';
        } else {
          btnPage.className = 'px-2.5 py-1 rounded border border-slate-200 text-xs font-medium bg-slate-100 text-slate-700 hover:bg-slate-200 cursor-pointer';
          btnQuestion.className = 'px-2.5 py-1 rounded border border-emerald-600 text-xs font-semibold bg-emerald-600 text-white shadow-2xs cursor-pointer';
        }
      }
      renderOriginalPaperBoxes();
      applyOpZoom();
      if (mode === 'page') {
        setTimeout(() => {
          const firstBox = document.querySelector('#opBoxLayer .source-box');
          if (firstBox) firstBox.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }, 60);
      }
    }

    // ---------------- 原卷翻页 ----------------
    // 一道题的答案常常印在下一页：题目在第 1 页、答案在第 2 页。
    // 以前「核验证据」只给题目所在的那一页，老师只能自己另开一份 PDF 对页码；
    // 这里把这份原卷的页码清单取回来，就能直接翻到答案所在的那一页。
    function fetchOpPageList(paperId) {
      if (!opPageCache.has(paperId)) {
        const pending = fetch(`${API_BASE}/api/papers/${encodeURIComponent(paperId)}/pages`, {
          headers: { 'X-QB-Request': '1', 'Referer': window.location.href },
          cache: 'no-store'
        })
          .then(res => (res.ok ? res.json() : null))
          .then(body => (
            body && Array.isArray(body.pages)
              ? body.pages.filter(page => Number.isInteger(page)).sort((a, b) => a - b)
              : []
          ))
          .catch(() => []);
        opPageCache.set(paperId, pending);
      }
      return opPageCache.get(paperId);
    }

    async function loadOpPageList(paperId) {
      if (!paperId) {
        opState.pageList = [];
        renderOpPageNav();
        return;
      }
      const pages = await fetchOpPageList(paperId);
      if (opState.paperId !== paperId) return;  // 期间换开了别的原卷
      opState.pageList = pages;
      renderOpPageNav();
    }

    function renderOpPageNav() {
      const nav = document.getElementById('opPageNav');
      const input = document.getElementById('opPageInput');
      const total = document.getElementById('opPageTotal');
      const prev = document.getElementById('btnOpPrevPage');
      const next = document.getElementById('btnOpNextPage');
      const back = document.getElementById('btnOpQuestionPage');
      if (!nav || !input) return;
      const list = opState.pageList;
      const current = opState.pageIdx;
      const position = list.indexOf(current);
      input.value = String(current + 1);
      if (total) total.textContent = list.length ? `/ 共 ${list.length} 页` : `第 ${current + 1} 页`;
      if (prev) prev.disabled = position <= 0;
      if (next) next.disabled = position < 0 || position >= list.length - 1;
      if (back) {
        const onQuestionPage = !Number.isInteger(opState.questionPageIdx) || opState.questionPageIdx === current;
        back.hidden = onQuestionPage;
        if (!onQuestionPage) back.textContent = `回到第 ${opState.questionPageIdx + 1} 页`;
      }
      // 只有一页可翻的时候，整条翻页条没有意义（跟以前一样不占地方）。
      nav.classList.toggle('hidden', list.length < 2);
    }

    function goToOpPage(pageIdx) {
      const target = Number(pageIdx);
      if (!Number.isInteger(target) || target < 0 || !opState.paperId) return;
      const list = opState.pageList;
      if (list.length && !list.includes(target)) return;
      if (target === opState.pageIdx) {
        renderOpPageNav();
        return;
      }
      opState.pageIdx = target;
      const img = document.getElementById('opPaperImg');
      const paperBadge = document.getElementById('opPaperNameBadge');
      const rawLink = document.getElementById('opRawImgLink');
      if (paperBadge) paperBadge.innerText = `${opState.paperName} · 第 ${target + 1} 页`;
      const previewUrl = opState.paperId
        ? `${API_BASE}/api/documents/${encodeURIComponent(opState.paperId)}/pages/${target}/preview`
        : '';
      if (rawLink) rawLink.href = previewUrl || '#';
      if (img) {
        img.style.display = 'block';
        img.src = previewUrl;
      }
      const viewport = document.getElementById('opViewport');
      if (viewport) viewport.scrollTo({ top: 0, left: 0 });
      renderOpPageNav();
    }

    function stepOpPage(delta) {
      const list = opState.pageList;
      if (!list.length) return;
      const position = list.indexOf(opState.pageIdx);
      if (position < 0) {
        goToOpPage(list[0]);
        return;
      }
      const next = position + delta;
      if (next < 0 || next >= list.length) return;
      goToOpPage(list[next]);
    }

    function jumpOpPageTo(value) {
      const wanted = Number.parseInt(value, 10);
      const input = document.getElementById('opPageInput');
      if (!Number.isInteger(wanted) || wanted < 1) {
        if (input) input.value = String(opState.pageIdx + 1);
        return;
      }
      const target = wanted - 1;  // 界面写的是「第 N 页」，内部是从 0 起的页序号
      const list = opState.pageList;
      if (list.length && !list.includes(target)) {
        showToast(`这份原卷没有第 ${wanted} 页`, 'info');
        renderOpPageNav();
        return;
      }
      goToOpPage(target);
    }

    function goToOpQuestionPage() {
      if (!Number.isInteger(opState.questionPageIdx)) return;
      goToOpPage(opState.questionPageIdx);
    }

    function renderOpSourceTabs() {
      const bar = document.getElementById('opSourceTabs');
      if (!bar) return;
      const q = opState.baseQuestion;
      const extras = (q && Array.isArray(q.evidenceSources)) ? q.evidenceSources : [];
      if (!extras.length) {
        bar.classList.add('hidden');
        bar.innerHTML = '';
        return;
      }
      bar.classList.remove('hidden');
      const mainActive = opState.activeSourceIndex === 0;
      const mainBtn = `
        <button type="button" onclick="switchOpEvidenceSource(0)" class="px-2.5 py-1 rounded border whitespace-nowrap shrink-0 cursor-pointer ${
          mainActive ? 'bg-amber-600 text-white border-amber-700 font-semibold shadow-2xs' : 'bg-white text-slate-700 border-slate-200 hover:bg-amber-100/60'
        }" title="查看最初入库原卷">
          📄 主原卷：${escapeHtml(q.source || '初始入库')}
        </button>
      `;
      const extraBtns = extras.map((ev, idx) => {
        const tabIdx = idx + 1;
        const active = opState.activeSourceIndex === tabIdx;
        const title = `${ev.source_filename || '归档证据'}${ev.number ? ' 第 ' + ev.number + ' 题' : ''}`;
        return `
          <span class="inline-flex items-center rounded border shrink-0 whitespace-nowrap overflow-hidden ${
            active ? 'bg-amber-600 text-white border-amber-700 font-semibold shadow-2xs' : 'bg-white text-slate-700 border-slate-200 hover:bg-amber-100/60'
          }">
            <button type="button" onclick="switchOpEvidenceSource(${tabIdx})" class="px-2 py-1 cursor-pointer max-w-[200px] truncate" title="${escapeHtml(title)}">
              ✍️ ${escapeHtml(title)}
            </button>
            <button type="button" onclick="detachArchivedEvidence('${escapeInlineJsArg(q.id)}', '${escapeInlineJsArg(ev.id)}')" class="px-1.5 py-1 opacity-75 hover:opacity-100 hover:text-rose-600 cursor-pointer border-l ${active ? 'border-amber-500/60' : 'border-slate-200'}" title="移除此条归档证据" aria-label="移除归档证据">×</button>
          </span>
        `;
      }).join('');
      bar.innerHTML = `<span class="text-amber-900 font-semibold shrink-0">多源证据:</span>${mainBtn}${extraBtns}`;
    }

    function applyOpSourcePayload(effectivePaperId, effectivePageIdx, effectivePaperName, activeQuestionObj, fallbackCropUrl) {
      const img = document.getElementById('opPaperImg');
      const paperBadge = document.getElementById('opPaperNameBadge');
      const rawLink = document.getElementById('opRawImgLink');
      opState.paperId = effectivePaperId;
      opState.pageIdx = effectivePageIdx;
      opState.paperName = effectivePaperName;
      opState.question = activeQuestionObj;
      opState.fallbackCropUrl = fallbackCropUrl || '';
      opState.showingFallbackCrop = false;
      opState.mode = 'page';
      opState.zoom = 1.0;
      opState.questionPageIdx = effectivePageIdx;
      opState.pageList = [];
      renderOpPageNav();
      if (paperBadge) paperBadge.innerText = `${effectivePaperName} · 第 ${effectivePageIdx + 1} 页`;
      const previewUrl = effectivePaperId
        ? `${API_BASE}/api/documents/${encodeURIComponent(effectivePaperId)}/pages/${effectivePageIdx}/preview`
        : '';
      if (rawLink) rawLink.href = previewUrl || fallbackCropUrl || '#';
      setOpMode('page');
      loadOpPageList(effectivePaperId);
      const errorNotice = document.getElementById('opErrorNotice');
      if (errorNotice) errorNotice.remove();
      const boxLayer = document.getElementById('opBoxLayer');
      if (boxLayer) boxLayer.innerHTML = '';
      if (img) {
        img.style.display = 'block';
        if (!previewUrl) {
          img.onerror();
        } else {
          img.src = previewUrl;
        }
      }
      applyOpZoom();
    }

    function switchOpEvidenceSource(sourceIdx) {
      const q = opState.baseQuestion;
      if (!q) return;
      opState.activeSourceIndex = sourceIdx;
      renderOpSourceTabs();
      if (sourceIdx <= 0) {
        const pageIdx = Number.isInteger(q.sourcePageIdx) ? q.sourcePageIdx : (q.sourcePage > 0 ? q.sourcePage - 1 : 0);
        applyOpSourcePayload(q.documentId || '', pageIdx, q.source || '所属试卷', q, '');
        return;
      }
      const ev = (q.evidenceSources || [])[sourceIdx - 1];
      if (!ev) return;
      const cropUrl = ev.crop_url
        ? ((ev.crop_url.startsWith('/') && API_BASE) ? (API_BASE + ev.crop_url) : ev.crop_url)
        : '';
      const proxyQ = {
        regions: Array.isArray(ev.regions) ? ev.regions : [],
        figures: Array.isArray(ev.figures) ? ev.figures : []
      };
      applyOpSourcePayload(
        ev.paper_id || '',
        Number.isInteger(ev.page_idx) ? ev.page_idx : 0,
        ev.source_filename || '归档手写卷',
        proxyQ,
        cropUrl
      );
    }

    async function detachArchivedEvidence(qid, evidenceId) {
      if (!qid || !evidenceId) return;
      if (!confirm('确定要从「核验证据」中移除这条归档记录吗？（不影响题库题目本身）')) return;
      try {
        const res = await fetch(`${API_BASE}/api/library/${encodeURIComponent(qid)}/evidence/${encodeURIComponent(evidenceId)}`, {
          method: 'DELETE',
          headers: { 'X-QB-Request': '1', 'Referer': window.location.href }
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || '移除归档证据失败');
        const q = questionsData.find(item => String(item.id) === String(qid));
        if (q) {
          q.evidenceSources = Array.isArray(data.evidence_sources) ? data.evidence_sources : [];
          eagleVirtualList.invalidateQuestion(q.id);
          refreshSingleQuestionCard(q.id);
        }
        switchOpEvidenceSource(0);
        showToast('已移除该条归档核验证据', 'info');
      } catch (e) {
        showToast(e?.message || '移除失败', 'error');
      }
    }

    function openOriginalPaperModal(paperId, pageIdx = 0, paperName = '', questionId = null, options = {}) {
      const modal = document.getElementById('originalPaperModal');
      const img = document.getElementById('opPaperImg');
      const paperBadge = document.getElementById('opPaperNameBadge');
      const qBadge = document.getElementById('opQuestionBadge');
      const rawLink = document.getElementById('opRawImgLink');
      if (!modal || !img) return;

      let q = null;
      if (questionId) {
        q = questionsData.find(item => item.id === String(questionId)) || null;
        if (typeof markQuestionIntentionallyViewed === 'function') markQuestionIntentionallyViewed(questionId);
      }

      const effectivePaperId = paperId || (q && q.documentId) || '';
      let effectivePageIdx = Number.isInteger(pageIdx) ? pageIdx : 0;
      if (q) {
        if (Number.isInteger(q.sourcePageIdx)) {
          effectivePageIdx = q.sourcePageIdx;
        } else if (q.sourcePage && q.sourcePage > 0) {
          effectivePageIdx = q.sourcePage - 1;
        }
      }
      const effectivePaperName = paperName || (q && q.source) || '所属试卷';

      opState.baseQuestion = q;
      opState.activeSourceIndex = 0;
      opState.fallbackCropUrl = '';
      opState.showingFallbackCrop = false;
      opState.paperId = effectivePaperId;
      opState.pageIdx = effectivePageIdx;
      opState.paperName = effectivePaperName;
      opState.questionId = questionId;
      opState.question = q;
      opState.mode = 'page';
      opState.zoom = 1.0;
      // 这道题所在的那一页：翻去答案页以后还能一键回来。
      opState.questionPageIdx = effectivePageIdx;
      opState.pageList = [];
      renderOpSourceTabs();
      renderOpPageNav();

      if (paperBadge) paperBadge.innerText = `${effectivePaperName} · 第 ${effectivePageIdx + 1} 页`;
      if (qBadge) {
        if (q) {
          qBadge.classList.remove('hidden');
          qBadge.innerText = questionIdentity(q);
        } else {
          qBadge.classList.add('hidden');
        }
      }

      const previewUrl = effectivePaperId
        ? `${API_BASE}/api/documents/${encodeURIComponent(effectivePaperId)}/pages/${effectivePageIdx}/preview`
        : '';
      if (rawLink) rawLink.href = previewUrl || '#';

      setOpMode('page');
      initOpGestures();
      // 页码清单：取回来才知道能翻到哪一页（答案常常印在下一页）。
      loadOpPageList(effectivePaperId);

      const canvasContent = document.getElementById('opCanvasContent');
      const errorNotice = document.getElementById('opErrorNotice');
      if (errorNotice) errorNotice.remove();
      img.style.display = 'block';

      const boxLayer = document.getElementById('opBoxLayer');
      if (boxLayer) boxLayer.innerHTML = '';
      applyOpZoom();

      img.onload = () => {
        const errEl = document.getElementById('opErrorNotice');
        if (errEl) errEl.remove();
        img.style.display = 'block';
        renderOriginalPaperBoxes();
        applyOpZoom();
        setTimeout(() => {
          const firstBox = document.querySelector('#opBoxLayer .source-box');
          if (firstBox) {
            firstBox.scrollIntoView({ behavior: 'smooth', block: 'center' });
          }
        }, 100);
      };

      img.onerror = () => {
        if (opState.fallbackCropUrl && !opState.showingFallbackCrop) {
          opState.showingFallbackCrop = true;
          if (boxLayer) boxLayer.innerHTML = '';
          img.style.display = 'block';
          img.src = opState.fallbackCropUrl;
          if (rawLink) rawLink.href = opState.fallbackCropUrl;
          if (paperBadge) paperBadge.innerText = `${opState.paperName} · 归档手写原卷裁片`;
          return;
        }
        img.style.display = 'none';
        if (boxLayer) boxLayer.innerHTML = '';
        if (canvasContent && !document.getElementById('opErrorNotice')) {
          const notice = document.createElement('div');
          notice.id = 'opErrorNotice';
          notice.className = 'p-10 text-center bg-white rounded-lg flex flex-col items-center justify-center my-8';
          notice.innerHTML = `
            <div class="text-4xl mb-3">📄</div>
            <div class="text-base font-bold text-slate-800 mb-1.5">未找到高清原卷扫描件</div>
            <div class="text-xs text-slate-500 max-w-md leading-relaxed">
              该试卷扫描切片可能尚未下载到本地或由纯文本格式直接导入。您可以直接在工作台中查看题干、选项与推导解析。
            </div>
          `;
          canvasContent.appendChild(notice);
        }
      };

      if (!previewUrl) {
        if (q && Array.isArray(q.evidenceSources) && q.evidenceSources.length > 0) {
          switchOpEvidenceSource(1);
        } else {
          img.onerror();
        }
      } else {
        img.src = previewUrl;
      }
      modal.classList.remove('hidden');
      toggleOpRecropMode(Boolean(options && options.recrop));
    }

    function closeOriginalPaperModal() {
      stopOpPan();
      toggleOpRecropMode(false);
      const modal = document.getElementById('originalPaperModal');
      if (modal) modal.classList.add('hidden');
      const errNotice = document.getElementById('opErrorNotice');
      if (errNotice) errNotice.remove();
      const img = document.getElementById('opPaperImg');
      if (img) img.style.display = 'block';
      const backEditor = opState.returnToEditor;
      opState.returnToEditor = null;
      if (backEditor && backEditor.qid) {
        requestAnimationFrame(() => openSolutionEditorForId(backEditor.qid, {
          focusField: backEditor.focusField || 'answer',
          returnTo: backEditor.returnTo || ''
        }));
      }
    }

    function openOriginalRecropModal(qid, options = {}) {
      const targetId = qid || currentActiveQuestionId || (filteredQuestions[0] && filteredQuestions[0].id);
      const q = targetId ? questionsData.find(item => String(item.id) === String(targetId)) : null;
      if (!q || !q.documentId) {
        showToast('当前试题暂无关联原卷扫描页，无法重框', 'error');
        return;
      }
      opState.returnToEditor = options?.returnToEditor || null;
      const pageIdx = Number.isInteger(q.sourcePageIdx)
        ? q.sourcePageIdx
        : (q.sourcePage && q.sourcePage > 0 ? q.sourcePage - 1 : 0);
      openOriginalPaperModal(q.documentId, pageIdx, q.source || '原卷重框', q.id, { recrop: true });
    }

    function toggleOpRecropMode(forceState) {
      const next = (typeof forceState === 'boolean') ? forceState : !opState.recropActive;
      opState.recropActive = next;
      const overlay = document.getElementById('opCropOverlay');
      const panel = document.getElementById('opRecropPanel');
      const btn = document.getElementById('btnOpRecropMode');
      if (next && opState.mode !== 'page') {
        setOpMode('page');
      }
      if (overlay) overlay.classList.toggle('hidden', !next);
      if (panel) panel.classList.toggle('hidden', !next);
      if (btn) {
        btn.className = next
          ? 'px-2.5 py-1 rounded border border-emerald-600 text-xs font-semibold bg-emerald-600 text-white shadow-2xs cursor-pointer transition-colors'
          : 'px-2.5 py-1 rounded border border-emerald-200 text-xs font-semibold bg-emerald-50 text-emerald-700 hover:bg-emerald-100 cursor-pointer transition-colors';
      }
      if (next) {
        stopOpPan();
        populateOpRecropFigureTargets();
      } else {
        clearOpRecropSelection();
      }
      syncOpRecropButtons();
    }

    function setOpQuestionBoxesVisible(visible) {
      const boxLayer = document.getElementById('opBoxLayer');
      if (boxLayer) boxLayer.classList.toggle('op-boxes-hidden', !visible);
    }

    function clearOpRecropSelection() {
      opState.recropStart = null;
      opState.recropRect = null;
      opState.recropOcrDraft = null;
      setOpQuestionBoxesVisible(true);
      const box = document.getElementById('opCropSelection');
      if (box) box.classList.add('hidden');
      document.getElementById('opRecropClearWrap')?.classList.add('hidden');
      const draftEl = document.getElementById('opRecropOcrDraft');
      if (draftEl) draftEl.classList.add('hidden');
      const errEl = document.getElementById('opRecropOcrError');
      if (errEl) { errEl.classList.add('hidden'); errEl.textContent = ''; }
      const coordEl = document.getElementById('opRecropCoordText');
      if (coordEl) coordEl.textContent = '请在左侧原卷上点选第一角，再点第二角固定范围';
      syncOpRecropButtons();
    }

    function handleOpCropClick(e) {
      if (!opState.recropActive || e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      const pt = eventToOpNormalizedPoint(e);
      if (!pt) return;
      const coordEl = document.getElementById('opRecropCoordText');
      if (!opState.recropStart) {
        opState.recropStart = pt;
        opState.recropRect = null;
        opState.recropOcrDraft = null;
        setOpQuestionBoxesVisible(true);
        document.getElementById('opRecropClearWrap')?.classList.add('hidden');
        document.getElementById('opRecropOcrDraft')?.classList.add('hidden');
        renderOpCropSelection([pt[0], pt[1], pt[0] + 2, pt[1] + 2]);
        if (coordEl) coordEl.textContent = '已定左上角，请移动鼠标并点击第二角完成框选（Esc 取消）';
        syncOpRecropButtons();
        return;
      }
      const x0 = Math.min(opState.recropStart[0], pt[0]);
      const y0 = Math.min(opState.recropStart[1], pt[1]);
      const x1 = Math.max(opState.recropStart[0], pt[0]);
      const y1 = Math.max(opState.recropStart[1], pt[1]);
      if (x1 - x0 < 5 || y1 - y0 < 5) {
        showToast('框选区域太小，请拉宽一点范围', 'info');
        return;
      }
      opState.recropStart = null;
      opState.recropRect = { page_idx: opState.pageIdx, bbox: [x0, y0, x1, y1] };
      setOpQuestionBoxesVisible(false);
      renderOpCropSelection(opState.recropRect.bbox);
      document.getElementById('opRecropClearWrap')?.classList.remove('hidden');
      if (coordEl) coordEl.textContent = `第 ${opState.pageIdx + 1} 页 · [${Math.round(x0)}, ${Math.round(y0)}, ${Math.round(x1)}, ${Math.round(y1)}]`;
      syncOpRecropButtons();
    }

    function handleOpCropMove(e) {
      if (!opState.recropActive || !opState.recropStart) return;
      const pt = eventToOpNormalizedPoint(e);
      if (!pt) return;
      const x0 = Math.min(opState.recropStart[0], pt[0]);
      const y0 = Math.min(opState.recropStart[1], pt[1]);
      const x1 = Math.max(opState.recropStart[0], pt[0]);
      const y1 = Math.max(opState.recropStart[1], pt[1]);
      renderOpCropSelection([x0, y0, x1, y1]);
    }

    function populateOpRecropFigureTargets() {
      const q = opState.question;
      const figs = q ? (q.figures || q.rawFigures || []) : [];
      const row = document.getElementById('opRecropFigureSlotRow');
      const sel = document.getElementById('opRecropFigureIndex');
      const repBtn = document.getElementById('btnOpReplaceFigure');
      if (repBtn) repBtn.classList.toggle('hidden', figs.length === 0);
      if (!row || !sel) return;
      if (figs.length <= 1) {
        row.classList.add('hidden');
        sel.innerHTML = '<option value="0">第 1 张配图</option>';
        return;
      }
      row.classList.remove('hidden');
      sel.innerHTML = figs.map((f, idx) => {
        const slotName = (f.slot && f.slot !== 'stem') ? `选项 ${f.slot} 配图` : `题干第 ${idx + 1} 张配图`;
        return `<option value="${idx}">${escapeHtml(slotName)}</option>`;
      }).join('');
    }

    function syncOpRecropButtons() {
      const hasBox = Boolean(opState.recropRect);
      const q = opState.question;
      const hasPub = Boolean(q && q.id);
      const enable = hasBox && hasPub;
      ['btnOpReplaceFigure', 'btnOpAddFigure', 'btnOpReplaceSourceImg', 'btnOpRunReOcr'].forEach((id) => {
        const el = document.getElementById(id);
        if (el) el.disabled = !enable;
      });
    }

    function applyRecropServerResult(body) {
      const newPub = body && body.publication;
      if (!newPub) return;
      const prevId = String(body.previous_id || opState.questionId || newPub.id);
      if (typeof applyUnifiedSaveToEagle === 'function') {
        applyUnifiedSaveToEagle(
          { id: newPub.id, question_type: newPub.question_type, content: newPub.content },
          body.solution || null,
          { previousId: prevId, publication: newPub, questionChanged: true }
        );
      }
      const updatedQ = questionsData.find(item => String(item.id) === String(newPub.id))
        || questionsData.find(item => String(item.id) === prevId)
        || opState.question;
      if (updatedQ && Array.isArray(newPub.content?.question_images)) {
        const firstImg = newPub.content.question_images[0];
        if (firstImg && Number.isInteger(firstImg.page_idx)) {
          updatedQ.sourcePageIdx = firstImg.page_idx;
          updatedQ.sourcePage = firstImg.page_idx + 1;
        }
        if (firstImg && Array.isArray(firstImg.bbox)) {
          updatedQ.bbox = firstImg.bbox;
        }
      }
      opState.question = updatedQ;
      opState.questionId = updatedQ ? updatedQ.id : newPub.id;
      clearOpRecropSelection();
      populateOpRecropFigureTargets();
      renderOriginalPaperBoxes();
    }

    async function submitOpRecropFigure(action) {
      if (!opState.recropRect || !opState.question) return;
      const qid = opState.question.id;
      const figIdx = Number(document.getElementById('opRecropFigureIndex')?.value || 0);
      const repBtn = document.getElementById('btnOpReplaceFigure');
      const addBtn = document.getElementById('btnOpAddFigure');
      if (repBtn) repBtn.disabled = true;
      if (addBtn) addBtn.disabled = true;
      try {
        const resp = await fetch(`${API_BASE}/api/library/${encodeURIComponent(qid)}/recrop`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-QB-Request': '1' },
          body: JSON.stringify({
            action,
            page_idx: opState.recropRect.page_idx,
            bbox: opState.recropRect.bbox,
            figure_index: figIdx
          })
        });
        const data = await resp.json().catch(() => ({}));
        if (!resp.ok || !data.ok) throw new Error(data.error || '更新配图失败');
        applyRecropServerResult(data);
        showToast(action === 'replace_figure' ? '已替换题干配图并同步到题库' : '已新增题干配图并同步到题库', 'success');
      } catch (err) {
        showToast(err.message || '更新配图失败', 'error');
      } finally {
        syncOpRecropButtons();
      }
    }

    async function submitOpRecropSourceImage() {
      if (!opState.recropRect || !opState.question) return;
      const btn = document.getElementById('btnOpReplaceSourceImg');
      if (btn) btn.disabled = true;
      try {
        const resp = await fetch(`${API_BASE}/api/library/${encodeURIComponent(opState.question.id)}/recrop`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-QB-Request': '1' },
          body: JSON.stringify({
            action: 'replace_source_image',
            regions: [opState.recropRect]
          })
        });
        const data = await resp.json().catch(() => ({}));
        if (!resp.ok || !data.ok) throw new Error(data.error || '保存原图裁剪失败');
        applyRecropServerResult(data);
        showToast('已更新完整原图正文裁片', 'success');
      } catch (err) {
        showToast(err.message || '保存原图裁剪失败', 'error');
      } finally {
        syncOpRecropButtons();
      }
    }

    async function submitOpRecropOcrPreview() {
      if (!opState.recropRect || !opState.question) return;
      const btn = document.getElementById('btnOpRunReOcr');
      const errEl = document.getElementById('opRecropOcrError');
      const draftEl = document.getElementById('opRecropOcrDraft');
      if (btn) { btn.disabled = true; btn.textContent = '正在用新框识读…'; }
      if (errEl) { errEl.classList.add('hidden'); errEl.textContent = ''; }
      try {
        const resp = await fetch(`${API_BASE}/api/library/${encodeURIComponent(opState.question.id)}/recrop`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-QB-Request': '1' },
          body: JSON.stringify({
            action: 'ocr_preview',
            regions: [opState.recropRect]
          })
        });
        const data = await resp.json().catch(() => ({}));
        if (!resp.ok || !data.ok || !data.preview) throw new Error(data.error || '重新 AI 识别失败');
        const pv = data.preview;
        opState.recropOcrDraft = pv;
        const thumbEl = document.getElementById('opRecropOcrThumb');
        if (thumbEl && pv.image_data_url) thumbEl.src = pv.image_data_url;
        const engEl = document.getElementById('opRecropOcrEngine');
        if (engEl) engEl.textContent = pv.engine || '';
        const typeEl = document.getElementById('opRecropOcrType');
        if (typeEl && pv.question_type) typeEl.value = pv.question_type;
        const stemEl = document.getElementById('opRecropOcrStem');
        if (stemEl) stemEl.value = pv.stem || '';
        const optsBox = document.getElementById('opRecropOcrOptionsBox');
        if (optsBox) {
          const opts = pv.options || {};
          const keys = Object.keys(opts);
          if (keys.length) {
            optsBox.classList.remove('hidden');
            optsBox.innerHTML = keys.map(k => `
              <div class="flex items-center gap-1.5">
                <span class="font-mono font-bold text-slate-600 w-4 shrink-0">${escapeHtml(k)}</span>
                <input type="text" data-recrop-opt="${escapeHtml(k)}" aria-label="选项 ${escapeHtml(k)}" value="${escapeHtml(opts[k])}" class="flex-1 h-7 px-2 rounded border border-slate-200 bg-white text-xs">
              </div>
            `).join('');
          } else {
            optsBox.classList.add('hidden');
            optsBox.innerHTML = '';
          }
        }
        if (draftEl) draftEl.classList.remove('hidden');
      } catch (err) {
        if (errEl) {
          errEl.textContent = err.message || '重新 AI 识别失败';
          errEl.classList.remove('hidden');
        }
        if (draftEl) draftEl.classList.add('hidden');
      } finally {
        if (btn) { btn.textContent = '🤖 用新框重新 AI 识别'; }
        syncOpRecropButtons();
      }
    }

    async function applyOpRecropOcr() {
      if (!opState.question || !opState.recropOcrDraft) return;
      const btn = document.getElementById('btnOpApplyOcr');
      const stem = (document.getElementById('opRecropOcrStem')?.value || '').trim();
      const questionType = (document.getElementById('opRecropOcrType')?.value || 'free_response').trim();
      const options = {};
      document.querySelectorAll('#opRecropOcrOptionsBox [data-recrop-opt]').forEach((inp) => {
        const key = inp.getAttribute('data-recrop-opt');
        const val = (inp.value || '').trim();
        if (key && val) options[key] = val;
      });
      if (!stem) {
        showToast('识别后的题干不能为空', 'error');
        return;
      }
      if (btn) { btn.disabled = true; btn.textContent = '正在写入题库…'; }
      try {
        const resp = await fetch(`${API_BASE}/api/library/${encodeURIComponent(opState.question.id)}/recrop`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-QB-Request': '1' },
          body: JSON.stringify({
            action: 'apply_ocr',
            regions: opState.recropOcrDraft.regions || [opState.recropRect],
            stem,
            options,
            question_type: questionType
          })
        });
        const data = await resp.json().catch(() => ({}));
        if (!resp.ok || !data.ok) throw new Error(data.error || '写入新版试题失败');
        applyRecropServerResult(data);
        toggleOpRecropMode(false);
        showToast('已按新框识别结果更新题库，并保留原标签与笔记记录', 'success');
      } catch (err) {
        showToast(err.message || '写入新版试题失败', 'error');
      } finally {
        if (btn) { btn.disabled = false; btn.textContent = '✅ 采用并更新到题库'; }
      }
    }

    function initOpGestures() {
      const viewport = document.getElementById('opViewport');
      if (!viewport || viewport.dataset.gesturesBound === 'true') return;
      viewport.dataset.gesturesBound = 'true';

      viewport.addEventListener('wheel', (e) => {
        if (!e.ctrlKey) return;
        e.preventDefault();
        if (!e.deltaY) return;
        const delta = e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? viewport.clientHeight : 1);
        const factor = Math.exp(-Math.max(-240, Math.min(240, delta)) * 0.002);
        zoomOp(opState.zoom * factor, e.clientX, e.clientY);
      }, { passive: false });

      viewport.addEventListener('pointerdown', (e) => {
        if (opState.recropActive) return;
        if (e.button !== 0 || e.pointerType !== 'mouse' || e.altKey) return;
        if (e.target.closest('a, button, input, textarea, select')) return;
        e.preventDefault();
        stopOpPan();
        opState.isPanning = true;
        opState.pointerId = e.pointerId;
        opState.panStartX = e.clientX;
        opState.panStartY = e.clientY;
        opState.scrollStartX = viewport.scrollLeft;
        opState.scrollStartY = viewport.scrollTop;
        try { viewport.setPointerCapture(e.pointerId); } catch (_) {}
        viewport.style.cursor = 'grabbing';
      });

      viewport.addEventListener('pointermove', (e) => {
        if (!opState.isPanning || e.pointerId !== opState.pointerId) return;
        if (!(e.buttons & 1)) { stopOpPan(); return; }
        viewport.scrollLeft = opState.scrollStartX - (e.clientX - opState.panStartX);
        viewport.scrollTop = opState.scrollStartY - (e.clientY - opState.panStartY);
      });

      ['pointerup', 'pointercancel', 'lostpointercapture'].forEach(type => {
        viewport.addEventListener(type, stopOpPan);
      });
      viewport.addEventListener('dragstart', (e) => e.preventDefault());
      window.addEventListener('blur', stopOpPan);
    }

    function stopOpPan() {
      const viewport = document.getElementById('opViewport');
      if (opState.isPanning && opState.pointerId !== null && viewport) {
        if (viewport.hasPointerCapture(opState.pointerId)) {
          try { viewport.releasePointerCapture(opState.pointerId); } catch (_) {}
        }
      }
      opState.isPanning = false;
      opState.pointerId = null;
      if (viewport) viewport.style.cursor = 'grab';
    }

    function zoomOp(value, clientX, clientY) {
      const viewport = document.getElementById('opViewport');
      const canvas = document.getElementById('opCanvasContent');
      if (!viewport || !canvas) return;

      const next = Math.min(4.0, Math.max(0.25, Math.round(value * 100) / 100));
      if (next === opState.zoom) return;
      stopOpPan();

      const rect = viewport.getBoundingClientRect();
      const x = clientX ?? (rect.left + viewport.clientWidth / 2);
      const y = clientY ?? (rect.top + viewport.clientHeight / 2);

      const canvasRect = canvas.getBoundingClientRect();
      const relX = canvasRect.width ? (x - canvasRect.left) / canvasRect.width : 0.5;
      const relY = canvasRect.height ? (y - canvasRect.top) / canvasRect.height : 0.5;

      opState.zoom = next;
      applyOpZoom();

      const newCanvasRect = canvas.getBoundingClientRect();
      viewport.scrollLeft += (newCanvasRect.left + relX * newCanvasRect.width - x);
      viewport.scrollTop += (newCanvasRect.top + relY * newCanvasRect.height - y);
    }

    function changeOpZoom(delta) {
      zoomOp(opState.zoom + delta);
    }

    function applyOpZoom() {
      const canvas = document.getElementById('opCanvasContent');
      const badge = document.getElementById('opZoomPercentBadge');
      if (badge) badge.textContent = `${Math.round(opState.zoom * 100)}%`;
      if (canvas) {
        canvas.style.width = `${Math.round(opState.zoom * 1000)}px`;
        canvas.style.maxWidth = 'none';
      }
    }

    // ================= 空格快速审题 (Spacebar Quick Look) =================
    /** 鼠标离开按钮后再等这么久，才淡出顶栏和底栏。 */
    const QL_CHROME_HIDE_DELAY_MS = 2000;
    let quickLookChromeHideTimer = 0;
    function clearQuickLookChromeHideTimer() {
      if (!quickLookChromeHideTimer) return;
      clearTimeout(quickLookChromeHideTimer);
      quickLookChromeHideTimer = 0;
    }

    /**
     * 安装快速审题栏的显隐监听。
     *
     * 只有鼠标移到周围黑色遮罩上，才开始 2 秒计时，然后外壳淡出。
     * 指针还在白底或题卡上时不计时。移出窗口也不算。
     * 鼠标回到按钮或顶栏/底栏上立刻去掉 .is-idle，外壳再淡入。
     * 题干上停留不把外壳叫出来。
     *
     * 黑色区域是弹窗自己（.ql-backdrop）里、白色卡片外面的那一圈。
     * 不能拿整块遮罩当「还在界面上」，否则指针停在黑边上也不会淡出。
     *
     * 状态唯一真源 = 弹窗根节点的 .is-idle class。
     * 挂上监听时加上 .ql-idle-js，:has() 兜底只在 JS 没接管时生效，
     * 避免打开的第一帧指针还没进卡片就把顶栏底栏藏掉。
     *
     * 触屏没有 hover：pointerType 不是 mouse 就直接不处理，
     * 加上 CSS 里 @media (hover: none) 强制全亮，双保险。
     */
    function installQuickLookIdleHover() {
      const modal = document.getElementById('quickLookModal');
      const panel = modal?.querySelector('.ql-panel');
      if (!modal || !panel) return;
      // JS 接管后 :has() 兜底退出。打开瞬间指针通常还不在刚出现的卡片上，
      // 那条兜底会先藏掉顶栏和底栏，过渡结束才淡回来。
      modal.classList.add('ql-idle-js');
      if (modal.dataset.qlIdleHover === '1') return;
      modal.dataset.qlIdleHover = '1';
      const setIdle = (idle) => {
        // 只认鼠标指针：触摸笔/手指的 enter/leave 语义不可靠
        if (idle && !window.matchMedia('(hover: hover)').matches) return;
        if (idle && document.activeElement?.matches?.(':focus-visible') && panel.contains(document.activeElement)) return;
        modal.classList.toggle('is-idle', idle);
      };
      const isQuickLookChrome = (node) => {
        if (!node || !node.closest || !panel.contains(node)) return false;
        return !!(node.closest('button') || node.closest('.ql-chrome'));
      };
      const isQuickLookBackdrop = (node) => {
        if (!node || node.nodeType !== 1 || !modal.contains(node)) return false;
        return !panel.contains(node);
      };
      const showChrome = () => {
        clearQuickLookChromeHideTimer();
        setIdle(false);
      };
      // Tab 进入按钮时同样恢复外壳，不能让键盘焦点停在透明按钮上。
      panel.addEventListener('focusin', showChrome);
      const scheduleHide = () => {
        clearQuickLookChromeHideTimer();
        quickLookChromeHideTimer = setTimeout(() => {
          quickLookChromeHideTimer = 0;
          setIdle(true);
        }, QL_CHROME_HIDE_DELAY_MS);
      };
      panel.addEventListener('pointerenter', (e) => {
        if (e.pointerType && e.pointerType !== 'mouse') return;
        // 回到白底或题卡上，取消还没到点的淡出
        clearQuickLookChromeHideTimer();
        if (isQuickLookChrome(e.target)) showChrome();
      });
      // 从题干移到按钮时，指针一直在卡片里，pointerenter 不会再响
      panel.addEventListener('pointerover', (e) => {
        if (e.pointerType && e.pointerType !== 'mouse') return;
        if (isQuickLookChrome(e.target)) showChrome();
      });
      // 只有从卡片进入黑色遮罩才开始计时。卡片内部移动、移出窗口都不算。
      modal.addEventListener('pointerover', (e) => {
        if (e.pointerType && e.pointerType !== 'mouse') return;
        if (!isQuickLookBackdrop(e.target) || isQuickLookBackdrop(e.relatedTarget)) return;
        scheduleHide();
      });
    }

    /**
     * 打开快速审题弹窗并定位到指定题目
     * @param {string} qid 题目 ID
     */
    function openQuickLookModal(qid, evt = null) {
      if (evt && evt.target && typeof evt.target.closest === 'function') {
        if (evt.target.closest('button, a, input, textarea, select, label, .eagle-q-tag, .eagle-q-figure-layoutable, .eagle-fig-resize-chip, [data-no-quicklook]')) {
          return;
        }
        if (evt.type === 'dblclick' && typeof window !== 'undefined' && typeof window.getSelection === 'function') {
          try { window.getSelection().removeAllRanges(); } catch (_) {}
        }
      }
      const idx = filteredQuestions.findIndex(q => q.id === qid);
      if (idx === -1) return;
      quickLookQuestionIndex = idx;
      if (qid && typeof markQuestionIntentionallyViewed === 'function') markQuestionIntentionallyViewed(qid);
      // 每次打开默认隐藏答案与解析，避免随机做题或审题时剧透
      quickLookShowAnalysis = false;
      renderQuickLookModal();
      const modal = document.getElementById('quickLookModal');
      if (modal) {
        // 先声明 JS 接管，再拿掉 hidden。顺序反了的话，显示的第一帧仍走 :has()
        // 兜底，顶栏和底栏会先没掉再淡回来。
        installQuickLookIdleHover();
        installQuickLookStemFrame();
        // 上次离开留下的 2 秒计时不能作用到这次打开的题
        clearQuickLookChromeHideTimer();
        // 上次关闭时若指针在弹窗外，淡出态会留在 DOM 上 —— 打开先清掉，保证全亮
        modal.classList.remove('is-idle');
        modal.classList.remove('hidden');
      }
      const pane = document.getElementById('qlReadingPane');
      if (pane) pane.scrollTop = 0;
      const contentEl = document.getElementById('qlContentContainer');
      const qb = typeof window !== 'undefined' ? (window.QBRender || window.QB) : null;
      if (contentEl && qb && typeof qb.fitOptions === 'function') {
        qb.fitOptions(contentEl);
      }
      syncQuickLookStemFrame();
      if (typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(syncQuickLookStemFrame);
      }
    }

    /**
     * 关闭快速审题弹窗
     */
    /**
     * 在当前筛选列表内上下切题
     * @param {number} step 偏移量（-1 或 +1）
     */
    function navQuickLook(step) {
      const newIdx = quickLookQuestionIndex + step;
      if (newIdx < 0 || newIdx >= filteredQuestions.length) {
        showToast(step < 0 ? '已是第一道题' : '已是最后一道题', 'info');
        return;
      }
      quickLookQuestionIndex = newIdx;
      // 切题时自动重新隐藏下一题答案
      quickLookShowAnalysis = false;
      const pane = document.getElementById('qlReadingPane');
      if (pane) pane.scrollTop = 0;
      renderQuickLookModal();
      if (pane) pane.scrollTop = 0;
      syncQuickLookStemFrame();
      const nextQ = filteredQuestions[quickLookQuestionIndex];
      if (nextQ && nextQ.id && typeof scheduleQuickLookRecentDwell === 'function') scheduleQuickLookRecentDwell(nextQ.id);
    }

    /**
     * 切换快速审题中答案与解析的显示/隐藏状态
     */
    function toggleQuickLookAnalysis() {
      const q = filteredQuestions[quickLookQuestionIndex];
      if (!q) return;
      quickLookShowAnalysis = !quickLookShowAnalysis;
      if (quickLookShowAnalysis && typeof markQuestionIntentionallyViewed === 'function') markQuestionIntentionallyViewed(q.id);
      const analysisContainer = document.getElementById('qlAnalysisContainer');
      renderQuickLookSolution(analysisContainer, q);
      if (quickLookShowAnalysis && analysisContainer) {
        triggerKaTeX(analysisContainer);
      }
      syncQuickLookStemFrame();
      if (typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(syncQuickLookStemFrame);
      }
    }

    /**
     * 同步更新快速审题顶栏的收藏按钮状态
     * @param {boolean} isFav 是否已收藏
     * @param {string|null} targetQid 限定仅当快速审题当前题匹配时更新
     */
    function renderQuickLookFavoriteState(isFav, targetQid = null) {
      if (targetQid) {
        const activeQ = filteredQuestions[quickLookQuestionIndex];
        if (!activeQ || activeQ.id !== targetQid) return;
      }
      const btn = document.getElementById('qlFavoriteBtn');
      const icon = document.getElementById('qlFavoriteIcon');
      const label = document.getElementById('qlFavoriteLabel');
      if (!btn) return;
      btn.className = isFav
        ? 'px-2.5 py-1.5 bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer flex items-center gap-1'
        : 'px-2.5 py-1.5 bg-white hover:bg-rose-50 text-slate-700 border border-slate-200 rounded-lg text-xs font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer flex items-center gap-1';
      if (icon) icon.innerText = isFav ? '♥' : '♡';
      if (label) label.innerText = isFav ? '已收藏' : '收藏';
    }

    /**
     * 将文本渲染为带 KaTeX 公式的安全排版节点（优先复用 QB.renderTypeset）
     * @param {HTMLElement} el 目标节点
     * @param {string} rawText 原始文本
     */
    /**
     * 渲染快速审题左侧的题干与选项正文，并绑定配图点击放大
     * @param {HTMLElement} container 容器节点
     * @param {object} q 题目对象
     */
    /**
     * 渲染快速审题里的附图缩略网格（可点击灯箱放大）
     * @param {Array} figures 配图数组
     * @param {string} titlePrefix 灯箱标题前缀
     * @returns {string} HTML 字符串
     */
    /**
     * 渲染快速审题的分层答案与解析区（正式解析 / 原卷答案 / AI 初稿）
     * @param {HTMLElement} container 容器节点
     * @param {object} q 题目对象
     */
    function renderQuickLookSolution(container, q) {
      if (!container) return;
      const saved = q.savedSolution && (q.savedSolution.answer || q.savedSolution.analysis || (Array.isArray(q.savedSolution.figures) && q.savedSolution.figures.length))
        ? q.savedSolution
        : null;
      const hasRaw = Boolean((q.rawAnswer && String(q.rawAnswer).trim()) || (q.rawAnalysis && String(q.rawAnalysis).trim()));
      const ai = q.aiAnswer && (q.aiAnswer.answer || q.aiAnswer.analysis) ? q.aiAnswer : null;

      // 更新顶栏解析状态徽标
      const statusBadge = document.getElementById('qlSolutionStatusBadge');
      if (statusBadge) {
        if (saved) {
          statusBadge.className = 'text-xs px-2.5 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200 font-semibold whitespace-nowrap shrink-0';
          statusBadge.innerText = '✓ 已有正式解析';
        } else if (hasRaw) {
          statusBadge.className = 'text-xs px-2.5 py-0.5 rounded-full bg-sky-50 text-sky-700 border border-sky-200 font-medium whitespace-nowrap shrink-0';
          statusBadge.innerText = '原卷含答案';
        } else if (ai) {
          statusBadge.className = 'text-xs px-2.5 py-0.5 rounded-full bg-amber-50 text-amber-700 border border-amber-200 font-medium whitespace-nowrap shrink-0';
          statusBadge.innerText = '⚡ 仅 AI 初稿';
        } else if (q.detailReadError) {
          // 读不到详情 ≠ 没有解析。以前这里一律说「暂无解析」，把读失败说成了没有内容。
          statusBadge.className = 'text-xs px-2.5 py-0.5 rounded-full bg-amber-50 text-amber-800 border border-amber-200 font-medium whitespace-nowrap shrink-0';
          statusBadge.innerText = '⚠ 解析没读到';
        } else {
          statusBadge.className = 'text-xs px-2.5 py-0.5 rounded-full bg-slate-100 text-slate-500 border border-slate-200 font-medium whitespace-nowrap shrink-0';
          statusBadge.innerText = '○ 暂无解析';
        }
      }

      const safeQid = escapeHtml(q.id);
      const hasAnySolution = Boolean(saved || hasRaw || ai);
      const blocks = [];

      if (hasAnySolution && !quickLookShowAnalysis) {
        const summaryHint = saved
          ? '已收录正式答案与解析'
          : (hasRaw ? '原卷含参考答案' : '已有 AI 解析初稿');
        blocks.push(`
          <div class="rounded-xl border border-slate-200/90 bg-white px-4 py-3 flex flex-wrap items-center justify-between gap-3 shadow-2xs">
            <div class="flex items-center gap-2 text-xs text-slate-600">
              <span class="font-semibold text-slate-800">答案与解析默认隐藏</span>
              <span class="text-slate-400">· ${summaryHint}</span>
            </div>
            <button type="button" id="qlToggleAnalysisBtn" onclick="toggleQuickLookAnalysis()" class="px-3 py-1.5 rounded-lg bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-200/80 text-xs font-semibold whitespace-nowrap shrink-0 cursor-pointer flex items-center gap-1.5 transition-colors">
              <span>👁 查看答案与解析</span>
              <span class="text-[10px] text-emerald-600/80 font-mono">V</span>
            </button>
          </div>
          <div id="qlAiStatusHost_${safeQid}" class="hidden"></div>
        `);
        container.innerHTML = blocks.join('');
        return;
      }

      const rawCardHtml = hasRaw ? `
        <section class="rounded-xl border border-slate-200 bg-white p-4 sm:p-5 space-y-2.5 shadow-2xs">
          <div class="flex items-center justify-between gap-2 pb-2 border-b border-slate-100">
            <span class="text-xs font-bold text-slate-700">原卷参考答案与解析</span>
            ${!saved ? `<button type="button" onclick="openSolutionEditorFromQuickLook()" class="text-[11px] font-medium text-emerald-700 hover:text-emerald-900 whitespace-nowrap cursor-pointer">转为正式解析 →</button>` : ''}
          </div>
          ${q.rawAnswer ? `
            <div class="flex items-baseline gap-2">
              <span class="text-xs font-bold text-slate-600 whitespace-nowrap shrink-0">【参考答案】</span>
              <div class="ql-sol-content font-semibold text-slate-900" data-ql-typeset="raw-answer"></div>
            </div>
          ` : ''}
          ${q.rawAnalysis ? `
            <div class="ql-sol-content font-serif text-slate-700" data-ql-typeset="raw-analysis"></div>
          ` : ''}
        </section>
      ` : '';

      const aiCardHtml = ai ? `
        <section class="rounded-xl border border-emerald-200/80 bg-white p-4 sm:p-5 space-y-2.5 shadow-2xs">
          <div class="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-emerald-100">
            <div class="flex items-center gap-2 min-w-0">
              <span class="text-xs font-bold text-emerald-800 whitespace-nowrap">⚡ AI 智能解析初稿</span>
              ${ai.model ? `<span class="text-[10px] px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 font-medium truncate max-w-[220px]">${escapeHtml(ai.model)}</span>` : ''}
            </div>
            <button type="button" onclick="triggerQuickLookAiAnalysis()" class="text-[11px] font-medium text-emerald-700 hover:text-emerald-900 whitespace-nowrap cursor-pointer">↻ 重新推导</button>
          </div>
          ${ai.answer ? `
            <div class="flex items-baseline gap-2">
              <span class="text-xs font-bold text-emerald-800 whitespace-nowrap shrink-0">【参考答案】</span>
              <div class="ql-sol-content font-semibold text-slate-900" data-ql-typeset="ai-answer"></div>
            </div>
          ` : ''}
          ${ai.analysis ? `
            <div class="ql-sol-content font-serif text-slate-800" data-ql-typeset="ai-analysis"></div>
          ` : ''}
        </section>
      ` : '';

      if (saved) {
        blocks.push(`
          <section class="rounded-xl border border-emerald-200 bg-emerald-50/45 p-4 sm:p-5 space-y-3 shadow-2xs">
            <div class="flex items-center justify-between gap-2 pb-2 border-b border-emerald-200/60">
              <span class="text-xs font-bold text-emerald-900 flex items-center gap-1.5"><span>✓</span><span>正式答案与解析</span></span>
              <button type="button" onclick="openSolutionEditorFromQuickLook()" class="text-[11px] font-semibold text-emerald-700 hover:text-emerald-900 whitespace-nowrap cursor-pointer">✎ 编辑正式解析</button>
            </div>
            ${saved.answer ? `
              <div class="flex items-baseline gap-2">
                <span class="text-xs font-bold text-emerald-800 whitespace-nowrap shrink-0">【答案】</span>
                <div class="ql-sol-content font-semibold text-emerald-950" data-ql-typeset="saved-answer"></div>
              </div>
            ` : ''}
            ${saved.analysis ? `
              <div class="space-y-1">
                <div class="text-xs font-bold text-emerald-800">【解析】</div>
                <div class="ql-sol-content font-serif" data-ql-typeset="saved-analysis"></div>
              </div>
            ` : ''}
            ${buildQuickLookFiguresHtml(saved.figures, `${questionIdentity(q)} 正式解析`)}
          </section>
        `);
        if (rawCardHtml || aiCardHtml) {
          blocks.push(`
            <details class="group rounded-xl border border-slate-200/80 bg-white/80 px-4 py-2.5 text-xs text-slate-600">
              <summary class="cursor-pointer select-none font-medium text-slate-500 hover:text-slate-800 flex items-center justify-between">
                <span>展开原卷答案 / AI 初稿对照</span>
                <span class="text-[11px] text-slate-400 group-open:hidden">点击展开</span>
              </summary>
              <div class="pt-3 space-y-3">${rawCardHtml}${aiCardHtml}</div>
            </details>
          `);
        }
      } else {
        if (rawCardHtml) blocks.push(rawCardHtml);
        if (aiCardHtml) blocks.push(aiCardHtml);
      }

      if (hasAnySolution && quickLookShowAnalysis) {
        blocks.unshift(`
          <div class="flex items-center justify-between px-1">
            <span class="text-[11px] font-semibold text-slate-400">答案与解析已展开</span>
            <button type="button" id="qlToggleAnalysisBtn" onclick="toggleQuickLookAnalysis()" class="px-2.5 py-1 rounded-md bg-white hover:bg-slate-100 text-slate-600 border border-slate-200 text-[11px] font-medium whitespace-nowrap cursor-pointer">
              🙈 收起答案 (V)
            </button>
          </div>
        `);
      }

      if (!blocks.length) {
        // 详情没读到 ≠ 这道题没有解析。以前这里一律说「还没有答案与解析」，把读失败说成了没有内容。
        const readFailed = Boolean(q.detailReadError);
        blocks.push(`
          <section class="rounded-xl border border-dashed ${readFailed ? 'border-amber-200 bg-amber-50/50' : 'border-slate-300 bg-white/80'} p-5 flex flex-wrap items-center justify-between gap-3">
            <div class="space-y-0.5">
              <div class="text-xs font-semibold ${readFailed ? 'text-amber-900' : 'text-slate-700'}">${readFailed ? '这道题的解析没读到' : '这道题还没有答案与解析'}</div>
              <div class="text-[11px] ${readFailed ? 'text-amber-800' : 'text-slate-400'}">${readFailed
                ? '读取详情失败（' + escapeHtml(q.detailReadError) + '）：这里显示的是「读不到」，不是「没有解析」。先重试读取，或直接录入正式解析。'
                : '可立即打开图文解析编辑器录入，或调用 AI 生成解题思路初稿'}</div>
            </div>
            <div class="flex items-center gap-2 shrink-0">
              ${readFailed
                ? `<button type="button" onclick="retryReadQuestionDetail('${safeQid}')" class="px-3 py-1.5 rounded-lg bg-white hover:bg-slate-50 text-amber-800 border border-amber-200 text-xs font-medium whitespace-nowrap cursor-pointer">↻ 重新读取</button>`
                : `<button type="button" onclick="openSolutionEditorFromQuickLook()" class="px-3 py-1.5 rounded-lg bg-white hover:bg-slate-50 text-slate-700 border border-slate-200 text-xs font-medium whitespace-nowrap cursor-pointer">✎ 录入正式解析</button>`}
              <button type="button" onclick="triggerQuickLookAiAnalysis()" class="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold whitespace-nowrap cursor-pointer shadow-2xs">⚡ AI 生成解析</button>
            </div>
          </section>
        `);
      }

      blocks.push(`<div id="qlAiStatusHost_${safeQid}" class="hidden"></div>`);
      container.innerHTML = blocks.join('');

      // 使用统一排版管线渲染每一段答案/解析中的 KaTeX 公式
      const textMap = {
        'saved-answer': saved?.answer || '',
        'saved-analysis': saved?.analysis || '',
        'raw-answer': q.rawAnswer || '',
        'raw-analysis': q.rawAnalysis || '',
        'ai-answer': ai?.answer || '',
        'ai-analysis': ai?.analysis || ''
      };
      container.querySelectorAll('[data-ql-typeset]').forEach(el => {
        const key = el.getAttribute('data-ql-typeset');
        renderQuickLookTypeset(el, textMap[key] || '');
      });
      container.querySelectorAll('img').forEach(img => {
        if (!img.complete) {
          img.addEventListener('load', () => {
            if (typeof syncQuickLookStemFrame === 'function') syncQuickLookStemFrame();
          }, { once: true });
        }
      });
    }

    /**
     * 渲染快速审题里的已确认知识点标签与底部元数据（剔除未确认的 AI 推荐标签）
     * @param {object} q 题目对象
     */
    /**
     * 刷新快速审题弹窗的全部视图与状态
     */
    function renderQuickLookModal() {
      const q = filteredQuestions[quickLookQuestionIndex];
      if (!q) return;

      currentActiveQuestionId = q.id;

      document.getElementById('qlTitleBadge').innerText = `${questionIdentity(q)} · 快速审题 (${quickLookQuestionIndex + 1}/${filteredQuestions.length})`;
      const prevBtn = document.getElementById('qlPrevBtn');
      const nextBtn = document.getElementById('qlNextBtn');
      if (prevBtn) prevBtn.disabled = quickLookQuestionIndex <= 0;
      if (nextBtn) nextBtn.disabled = quickLookQuestionIndex >= filteredQuestions.length - 1;
      const qlNameEl = document.getElementById('qlNameInput');
      if (qlNameEl) qlNameEl.value = getQuestionDisplayName(q);
      document.getElementById('qlTypeBadge').innerText = q.questionType;
      const starEl = document.getElementById('qlStarBadge');
      if (starEl) {
        const stars = q.difficultyStars > 0 ? '★'.repeat(q.difficultyStars) : '';
        starEl.innerText = stars;
        starEl.classList.toggle('hidden', !stars);
      }
      document.getElementById('qlScoreBadge').innerText = `${q.score || 5} 分`;

      const inBasket = basketQuestionIds.has(q.id);
      const basketBtn = document.getElementById('qlBasketBtn');
      if (basketBtn) {
        basketBtn.className = inBasket
          ? 'px-3 py-1.5 bg-emerald-600 text-white rounded-lg text-xs font-semibold shadow-2xs hover:bg-emerald-700 whitespace-nowrap shrink-0 cursor-pointer'
          : 'px-3 py-1.5 bg-emerald-50 text-emerald-700 hover:bg-emerald-100 border border-emerald-200 rounded-lg text-xs font-semibold whitespace-nowrap shrink-0 cursor-pointer';
        basketBtn.innerText = inBasket ? '✓ 已在试题篮' : '+ 试题篮';
      }

      renderQuickLookFavoriteState(favoritesSet.has(q.id));
      renderQuickLookStem(document.getElementById('qlContentContainer'), q);
      renderQuickLookSolution(document.getElementById('qlAnalysisContainer'), q);
      renderQuickLookMeta(q);

      triggerKaTeX(document.getElementById('quickLookModal'));
      const contentEl = document.getElementById('qlContentContainer');
      const qb = typeof window !== 'undefined' ? (window.QBRender || window.QB) : null;
      if (contentEl && qb && typeof qb.fitOptions === 'function') {
        qb.fitOptions(contentEl);
      }
      syncQuickLookStemFrame();
      if (typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(syncQuickLookStemFrame);
      }
    }

    function toggleBasketFromQuickLook() {
      const q = filteredQuestions[quickLookQuestionIndex];
      if (!q) return;
      toggleBasketItem(q.id);
      renderQuickLookModal();
    }

    function toggleFavoriteFromQuickLook() {
      const q = filteredQuestions[quickLookQuestionIndex];
      if (!q) return;
      toggleFavorite(q.id);
    }

    function openSolutionEditorFromQuickLook() {
      const q = filteredQuestions[quickLookQuestionIndex];
      if (!q) return;
      closeQuickLookModal();
      openSolutionEditorForId(q.id, { focusField: 'answer' });
    }

    function openEditFromQuickLook() {
      const q = filteredQuestions[quickLookQuestionIndex];
      if (!q) return;
      closeQuickLookModal();
      openSolutionEditorForId(q.id, { focusField: 'stem' });
    }

    /**
     * 在快速审题上方直接唤起原卷对照视口
     */
    function openPaperFromQuickLook() {
      const q = filteredQuestions[quickLookQuestionIndex];
      if (!q || !q.documentId) {
        showToast('当前试题暂无关联原卷图片', 'info');
        return;
      }
      const pageIdx = q.sourcePageIdx ?? (q.sourcePage ? q.sourcePage - 1 : 0);
      openOriginalPaperModal(q.documentId, pageIdx, q.source || '原卷查看', q.id);
    }

    function openRecropFromQuickLook() {
      const q = filteredQuestions[quickLookQuestionIndex];
      if (!q || !q.documentId) {
        showToast('当前试题暂无关联原卷图片', 'info');
        return;
      }
      openOriginalRecropModal(q.id);
    }

    /**
     * 复制当前快速审题题目的 Markdown 文本
     */
    function copyTextFromQuickLook() {
      const q = filteredQuestions[quickLookQuestionIndex];
      if (!q) return;
      copyQuestionText(q.id, 'markdown');
    }

    /**
     * 在快速审题弹窗内触发 AI 答案解析推导
     */
    function triggerQuickLookAiAnalysis() {
      const q = filteredQuestions[quickLookQuestionIndex];
      if (!q) return;
      quickLookShowAnalysis = true;
      requestAiReAnalysis(q.id);
    }

    function copyImageFromQuickLook() {
      const q = filteredQuestions[quickLookQuestionIndex];
      if (!q) return;
      const btn = document.getElementById('qlCopyImageBtn');
      copyQuestionImage(q.id, btn);
    }

