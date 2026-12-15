// 问题脉络：
// 1. 不在属性栏常驻占行：属性栏标题右侧留一个不占行入口，右键一级飞出直接展示摘要与跳转，完整编辑收进 <dialog> 浮层；
// 2. 右键菜单与切题零阻塞：仅读取内存缓存（Map<qid, data>），真正打开浮层时才懒加载并携带 revision 防竞态守卫；
// 3. 公式渲染完整：后端与前端均按内容单元截断（绝不切在 $...$/$$...$$ 内部），并统一走 triggerKaTeX 渲染，显示 short_id 题号。
(() => {
  const NAMES = {
    guiding: '引导子问',
    subproblem: '分解子题',
    prerequisite: '前置铺垫',
    variant: '变式延伸',
  };

  /** @type {Map<string, any>} */
  const cache = new Map();
  let revision = 0;
  /** @type {HTMLElement | null} */
  let popoverEl = null;
  let hideTimer = 0;

  let activeId = '';
  let activeApi = '';
  /** @type {((id: string) => void) | null} */
  let activeLocate = null;
  /** @type {((ids: string[]) => void) | null} */
  let activeAddChain = null;
  /** @type {string} */
  let modalQuestionId = '';
  let dialogBound = false;

  /** @param {string} value */
  function escapeTextHtml(value) {
    return String(value ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  /** @param {string} value */
  function escapeJsArg(value) {
    return String(value ?? '').replace(/\\/g, '\\\\').replace(/'/g, "\\'");
  }

  /**
   * Split text into atomic ('text' | 'math') chunks. Longer delimiters ($$, \[, \()
   * always run before single $, matching KaTeX auto-render.
   * @param {string} raw
   * @returns {Array<{ type: 'text' | 'math', text: string }>}
   */
  function tokenizeMathSegments(raw) {
    const text = String(raw || '');
    /** @type {Array<{ type: 'text' | 'math', text: string }>} */
    const out = [];
    const n = text.length;
    let i = 0;
    let bufStart = 0;

    /** @param {number} end */
    const flushText = (end) => {
      if (end > bufStart) out.push({ type: 'text', text: text.slice(bufStart, end) });
      bufStart = end;
    };

    while (i < n) {
      const ch = text[i];
      if (ch === '\\' && i + 1 < n && text[i + 1] === '$') {
        i += 2;
        continue;
      }

      // Display math: $$...$$
      if (ch === '$' && i + 1 < n && text[i + 1] === '$') {
        let j = i + 2;
        let found = -1;
        while (j < n - 1) {
          if (text[j] === '\\' && j + 1 < n) {
            j += 2;
            continue;
          }
          if (text[j] === '$' && text[j + 1] === '$') {
            found = j + 2;
            break;
          }
          j += 1;
        }
        if (found !== -1) {
          flushText(i);
          out.push({ type: 'math', text: text.slice(i, found) });
          i = found;
          bufStart = i;
          continue;
        }
        i += 2;
        continue;
      }

      // Inline math: $...$
      if (ch === '$') {
        let j = i + 1;
        let depth = 0;
        let found = -1;
        while (j < n) {
          const cj = text[j];
          if (cj === '\\' && j + 1 < n) {
            j += 2;
            continue;
          }
          if (cj === '{') {
            depth += 1;
            j += 1;
            continue;
          }
          if (cj === '}') {
            depth = Math.max(0, depth - 1);
            j += 1;
            continue;
          }
          if (cj === '$' && depth === 0) {
            if (j + 1 < n && text[j + 1] === '$') {
              j += 2;
              continue;
            }
            found = j + 1;
            break;
          }
          j += 1;
        }
        if (found !== -1) {
          flushText(i);
          out.push({ type: 'math', text: text.slice(i, found) });
          i = found;
          bufStart = i;
          continue;
        }
        i += 1;
        continue;
      }

      // \[...\] or \(...\)
      if (ch === '\\' && i + 1 < n && (text[i + 1] === '[' || text[i + 1] === '(')) {
        const closeToken = text[i + 1] === '[' ? '\\]' : '\\)';
        let j = i + 2;
        let found = -1;
        while (j < n - 1) {
          if (text.slice(j, j + 2) === closeToken) {
            found = j + 2;
            break;
          }
          if (text[j] === '\\' && j + 1 < n) {
            j += 2;
            continue;
          }
          j += 1;
        }
        if (found !== -1) {
          flushText(i);
          out.push({ type: 'math', text: text.slice(i, found) });
          i = found;
          bufStart = i;
          continue;
        }
        i += 2;
        continue;
      }

      // Bare \begin{env}...\end{env}
      if (ch === '\\' && text.startsWith('\\begin{', i)) {
        const m = /^\\begin\{([A-Za-z*]+)\}/.exec(text.slice(i));
        if (m) {
          const endToken = `\\end{${m[1]}}`;
          const endIdx = text.indexOf(endToken, i + m[0].length);
          if (endIdx !== -1) {
            const found = endIdx + endToken.length;
            flushText(i);
            out.push({ type: 'math', text: text.slice(i, found) });
            i = found;
            bufStart = i;
            continue;
          }
        }
      }

      i += 1;
    }

    flushText(n);
    return out;
  }

  /** @param {string} chunk */
  function cleanPlainTail(chunk) {
    let out = chunk.replace(/\s+$/g, '');
    while (out.endsWith('\\') && !out.endsWith('\\\\')) {
      out = out.slice(0, -1).replace(/\s+$/g, '');
    }
    while (out.endsWith('$')) {
      out = out.slice(0, -1).replace(/\s+$/g, '');
    }
    if (out.endsWith('\\(') || out.endsWith('\\[')) {
      out = out.slice(0, -2).replace(/\s+$/g, '');
    }
    return out;
  }

  /**
   * Truncate math-containing text at content-unit boundaries (never slicing inside $...$ / $$...$$).
   * Prefers window.QBRender.typesetSegments when available, falling back to tokenizeMathSegments.
   * @param {string} raw
   * @param {number} [maxLen]
   */
  function truncateMathText(raw, maxLen = 140) {
    const source = String(raw || '').trim();
    if (!source || maxLen <= 0) return '';
    if (source.length <= maxLen) return source;

    /** @type {Array<{ type: 'text' | 'math', text: string }>} */
    let segments = [];
    if (window.QBRender && typeof window.QBRender.typesetSegments === 'function') {
      try {
        const rawSegs = window.QBRender.typesetSegments(source) || [];
        for (const seg of rawSegs) {
          const slice = source.slice(seg.start, seg.end);
          if (!slice) continue;
          const isExplicitMath = seg.type === 'math' && seg.auto === false;
          const kind = isExplicitMath ? 'math' : 'text';
          const prev = segments[segments.length - 1];
          if (prev && prev.type === 'text' && kind === 'text') prev.text += slice;
          else segments.push({ type: kind, text: slice });
        }
      } catch (_) {
        segments = [];
      }
    }
    if (!segments.length) {
      segments = tokenizeMathSegments(source);
    }

    /** @type {string[]} */
    const parts = [];
    let used = 0;
    let truncated = false;

    for (let idx = 0; idx < segments.length; idx += 1) {
      const seg = segments[idx];
      if (seg.type === 'math') {
        if (used + seg.text.length <= maxLen) {
          parts.push(seg.text);
          used += seg.text.length;
        } else if (used === 0) {
          parts.push(seg.text);
          used += seg.text.length;
          if (idx + 1 < segments.length) truncated = true;
          break;
        } else {
          truncated = true;
          break;
        }
      } else if (used + seg.text.length <= maxLen) {
        parts.push(seg.text);
        used += seg.text.length;
      } else {
        const remaining = maxLen - used;
        const piece = cleanPlainTail(seg.text.slice(0, remaining));
        if (piece) parts.push(piece);
        truncated = true;
        break;
      }
    }

    let result = parts.join('').replace(/\s+$/g, '');
    if (!truncated) return result;
    const lastPart = parts[parts.length - 1] || '';
    if (lastPart && !lastPart.endsWith('$') && !lastPart.endsWith('\\)') && !lastPart.endsWith('\\]') && !lastPart.includes('\\end{')) {
      result = cleanPlainTail(result);
    }
    return result ? `${result}…` : '…';
  }

  /**
   * Render KaTeX math inside a relation container.
   * @param {HTMLElement | null} container
   */
  function renderMath(container) {
    if (!container) return;
    if (typeof window.triggerKaTeX === 'function') {
      try {
        window.triggerKaTeX(container);
        return;
      } catch (_) {}
    }
    if (typeof window.renderMathInElement === 'function') {
      try {
        window.renderMathInElement(container, {
          delimiters: [
            { left: '$$', right: '$$', display: true },
            { left: '\\[', right: '\\]', display: true },
            { left: '$', right: '$', display: false },
            { left: '\\(', right: '\\)', display: false },
          ],
          throwOnError: false,
        });
      } catch (_) {}
    }
  }

  /** @param {string} id */
  function relationCountFor(id) {
    const data = cache.get(String(id || ''));
    if (!data) return null;
    return (data.parents?.length || 0) + (data.edges?.length || 0);
  }

  /** @param {string} id */
  function peek(id) {
    const key = String(id || '');
    const data = key ? cache.get(key) || null : null;
    if (!data) {
      return { cached: false, total: null, parents: [], edges: [], nodes: {}, data: null };
    }
    const parents = Array.isArray(data.parents) ? data.parents : [];
    const edges = Array.isArray(data.edges) ? data.edges : [];
    return {
      cached: true,
      total: parents.length + edges.length,
      parents,
      edges,
      nodes: data.nodes || {},
      data,
    };
  }

  /** @param {any} item @param {string} target */
  function formatShortId(item, target) {
    const sid = String(item?.short_id || '').trim();
    if (sid) return sid;
    const num = item?.number != null && String(item.number).trim() ? `第${item.number}题` : '';
    return num || String(target || '').slice(0, 8);
  }

  function ensurePopover() {
    if (popoverEl && popoverEl.isConnected) return popoverEl;
    const pop = document.createElement('div');
    pop.id = 'questionRelationsHoverPopover';
    pop.className = 'relation-hover-popover';
    pop.setAttribute('role', 'tooltip');
    pop.hidden = true;
    pop.addEventListener('mouseenter', () => {
      if (hideTimer) {
        window.clearTimeout(hideTimer);
        hideTimer = 0;
      }
    });
    pop.addEventListener('mouseleave', () => {
      scheduleHidePopover();
    });
    document.body.append(pop);
    popoverEl = pop;
    return pop;
  }

  function hidePopover() {
    if (hideTimer) {
      window.clearTimeout(hideTimer);
      hideTimer = 0;
    }
    if (popoverEl) popoverEl.hidden = true;
  }

  function scheduleHidePopover() {
    if (hideTimer) window.clearTimeout(hideTimer);
    hideTimer = window.setTimeout(() => {
      hideTimer = 0;
      if (popoverEl) popoverEl.hidden = true;
    }, 160);
  }

  /**
   * Position popover tightly anchored to trigger, handling both block & inline flip
   * when CSS Anchor Positioning isn't supported.
   * @param {HTMLElement} pop
   * @param {HTMLElement} anchor
   */
  function positionPopover(pop, anchor) {
    const supportsAnchor =
      typeof window.CSS !== 'undefined' &&
      typeof window.CSS.supports === 'function' &&
      window.CSS.supports('position-anchor: --relations-anchor') &&
      window.CSS.supports('position-try-fallbacks: flip-block flip-inline');

    if (supportsAnchor) {
      pop.style.left = '';
      pop.style.top = '';
      pop.style.width = '';
      pop.dataset.placement = 'anchored';
      return;
    }

    const rect = anchor.getBoundingClientRect();
    const vw = window.innerWidth || 1280;
    const vh = window.innerHeight || 800;
    const margin = 12;
    const gap = 8;
    const popW = Math.min(360, Math.max(240, vw - margin * 2));
    pop.style.width = `${popW}px`;
    const popH = Math.min(pop.offsetHeight || 260, Math.max(160, vh - margin * 2));

    // Prefer directly below the trigger aligned to its right edge (inspector is on the right);
    // flip inline if it overflows left, and flip block if it overflows bottom.
    const fitsBelow = rect.bottom + gap + popH <= vh - margin;
    const fitsAbove = rect.top - gap - popH >= margin;
    const placeTop = !fitsBelow && fitsAbove;

    let left = rect.right - popW;
    let align = 'end';
    if (left < margin) {
      left = rect.left;
      align = 'start';
    }
    left = Math.max(margin, Math.min(left, vw - popW - margin));

    let top = placeTop ? rect.top - gap - popH : rect.bottom + gap;
    top = Math.max(margin, Math.min(top, vh - popH - margin));

    pop.style.left = `${Math.round(left)}px`;
    pop.style.top = `${Math.round(top)}px`;
    pop.dataset.placement = `${placeTop ? 'top' : 'bottom'}-${align}`;
    const anchorCenterX = rect.left + rect.width / 2;
    const arrowOffset = Math.max(16, Math.min(popW - 16, Math.round(anchorCenterX - left)));
    pop.style.setProperty('--relation-arrow-x', `${arrowOffset}px`);
  }

  /**
   * @param {HTMLElement} anchor
   * @param {any} data
   * @param {(id: string) => void} locate
   */
  function showPopover(anchor, data, locate) {
    if (!data || (!data.parents?.length && !data.edges?.length)) return;
    if (hideTimer) {
      window.clearTimeout(hideTimer);
      hideTimer = 0;
    }
    const pop = ensurePopover();
    pop.replaceChildren();

    const head = document.createElement('div');
    head.className = 'relation-hover-head';
    const pCount = (data.parents || []).length;
    const cCount = (data.edges || []).length;
    head.textContent = `问题脉络 · ${[pCount ? `${pCount} 主线` : '', cCount ? `${cCount} 子问` : ''].filter(Boolean).join(' · ')}`;
    pop.append(head);

    const list = document.createElement('div');
    list.className = 'relation-hover-list';
    /** @param {any} edge @param {number} index */
    const addEntry = (edge, index) => {
      const isParent = index < 0;
      const target = isParent ? edge.parent_id : edge.child_id;
      const item = data.nodes?.[target] || {};
      const shortId = formatShortId(item, target);
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'relation-hover-item';
      btn.onclick = () => {
        hidePopover();
        locate(target);
      };

      const meta = document.createElement('div');
      meta.className = 'relation-hover-meta';
      const tag = document.createElement('span');
      tag.className = `relation-hover-tag${isParent ? ' is-parent' : ''}`;
      tag.textContent = (isParent ? '主线 · ' : `${index + 1} · `) + (NAMES[/** @type {keyof typeof NAMES} */ (edge.relation_type)] || edge.relation_type);
      const idChip = document.createElement('span');
      idChip.className = 'relation-id-badge';
      idChip.textContent = shortId;
      meta.append(tag, idChip);

      const text = document.createElement('span');
      text.className = 'relation-hover-stem';
      text.textContent = truncateMathText(String(item.stem || shortId), 110);

      btn.append(meta, text);
      if (edge.note) {
        const noteEl = document.createElement('span');
        noteEl.className = 'relation-hover-note';
        noteEl.textContent = `说明：${edge.note}`;
        btn.append(noteEl);
      }
      list.append(btn);
    };

    (data.parents || []).forEach((/** @type {any} */ edge) => addEntry(edge, -1));
    (data.edges || []).forEach((/** @type {any} */ edge, /** @type {number} */ idx) => addEntry(edge, idx));
    pop.append(list);

    pop.hidden = false;
    renderMath(pop);
    positionPopover(pop, anchor);
  }

  /**
   * Build right-click context menu flyout content synchronously from cache (zero fetch).
   * @param {string} qid
   */
  function buildContextMenuFlyout(qid) {
    const info = peek(qid);
    const current = !info.cached ? '' : info.total ? `${info.total} 条` : '未关联';
    const qArg = escapeJsArg(String(qid || ''));
    /** @type {string[]} */
    const rows = [];

    if (info.cached && info.total) {
      /** @param {any} edge @param {number} index */
      const pushRow = (edge, index) => {
        const isParent = index < 0;
        const target = isParent ? edge.parent_id : edge.child_id;
        const item = info.nodes[target] || {};
        const shortId = formatShortId(item, target);
        const typeLabel = NAMES[/** @type {keyof typeof NAMES} */ (edge.relation_type)] || edge.relation_type;
        const badgeLabel = (isParent ? '主线 · ' : `${index + 1} · `) + typeLabel;
        const stem = truncateMathText(String(item.stem || shortId), 78);
        rows.push(
          `<div data-ctx-item="1" onclick="locateSimilarQuestionInEagle('${escapeJsArg(target)}'); hideEagleContextMenu();" class="relation-flyout-item px-2.5 py-1.5 rounded text-slate-700 hover:bg-emerald-50 hover:text-emerald-900 cursor-pointer transition-colors">` +
            `<div class="relation-flyout-meta">` +
              `<span class="relation-hover-tag${isParent ? ' is-parent' : ''}">${escapeTextHtml(badgeLabel)}</span>` +
              `<span class="relation-id-badge">${escapeTextHtml(shortId)}</span>` +
            `</div>` +
            `<div class="relation-flyout-stem">${escapeTextHtml(stem)}</div>` +
          `</div>`
        );
      };
      info.parents.forEach((/** @type {any} */ edge) => pushRow(edge, -1));
      info.edges.forEach((/** @type {any} */ edge, /** @type {number} */ idx) => pushRow(edge, idx));
      rows.push('<div data-ctx-sep="1" class="my-1 border-t border-slate-100"></div>');
    } else if (info.cached) {
      rows.push('<div class="px-2.5 py-1.5 text-[11px] text-slate-400 select-none">尚未关联其他题目</div>');
      rows.push('<div data-ctx-sep="1" class="my-1 border-t border-slate-100"></div>');
    }

    rows.push(
      `<div data-ctx-item="1" onclick="window.QuestionRelations?.openModal?.('${qArg}'); hideEagleContextMenu();" class="flex items-center gap-2 px-2.5 py-1.5 rounded text-emerald-700 hover:bg-emerald-50 cursor-pointer transition-colors font-medium">` +
        `<span class="text-sm shrink-0">🔗</span><span class="truncate">打开问题脉络面板…</span>` +
      `</div>`
    );

    return { current, itemsHtml: rows.join('') };
  }

  /**
   * Sync the compact header entry button in the right inspector without issuing any network call.
   * @param {string | null} id
   */
  function syncInspectorButton(id) {
    const btn = document.getElementById('inspectorRelationsBtn');
    if (!btn) return;
    if (!id) {
      btn.classList.add('hidden');
      btn.dataset.qid = '';
      hidePopover();
      return;
    }
    btn.classList.remove('hidden');
    btn.dataset.qid = id;
    const count = relationCountFor(id);
    const countEl = btn.querySelector('.inspector-relations-count');
    if (countEl) {
      if (count != null && count > 0) {
        countEl.textContent = String(count);
        /** @type {HTMLElement} */ (countEl).hidden = false;
      } else {
        countEl.textContent = '';
        /** @type {HTMLElement} */ (countEl).hidden = true;
      }
    }
    btn.classList.toggle('has-links', count != null && count > 0);
    const tip = count == null ? '问题脉络' : count > 0 ? `问题脉络（${count} 条）` : '问题脉络（未关联）';
    btn.title = tip;
    btn.setAttribute('aria-label', tip);
  }

  /**
   * @param {string} api
   * @param {string} parentId
   * @param {string} action
   * @param {Record<string, any>} [extra]
   */
  async function apiRequest(api, parentId, action, extra = {}) {
    const response = await fetch(`${api}/api/library/relations`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-QB-Request': '1' },
      body: JSON.stringify({ action, parent_id: parentId, ...extra }),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || '未能读取问题脉络');
    return result;
  }

  function closeModal() {
    revision += 1;
    modalQuestionId = '';
    const dialog = /** @type {HTMLDialogElement | null} */ (document.getElementById('questionRelationsDialog'));
    if (!dialog) return;
    if (typeof dialog.close === 'function' && dialog.open) {
      dialog.close();
    } else {
      dialog.removeAttribute('open');
    }
  }

  /**
   * @param {string} qid
   * @param {{ api?: string, locate?: (id: string) => void, addChain?: (ids: string[]) => void }} [opts]
   */
  function openModal(qid, opts = {}) {
    const targetId = String(qid || '').trim();
    if (!targetId) return;
    hidePopover();

    const dialog = /** @type {HTMLDialogElement | null} */ (document.getElementById('questionRelationsDialog'));
    if (!dialog) return;
    const body = /** @type {HTMLElement | null} */ (dialog.querySelector('section'));
    const status = /** @type {HTMLElement | null} */ (dialog.querySelector('[role=status]'));
    const form = /** @type {HTMLFormElement | null} */ (dialog.querySelector('form'));
    const closeBtn = document.getElementById('questionRelationsDialogClose');
    const idBadge = document.getElementById('questionRelationsDialogId');
    if (!body || !status || !form) return;

    const api = opts.api != null ? opts.api : activeApi;
    const locate = opts.locate || activeLocate || (() => {});
    const addChain = opts.addChain || activeAddChain || (() => {});

    const turn = ++revision;
    modalQuestionId = targetId;
    dialog.dataset.id = targetId;
    form.reset();
    body.replaceChildren();
    if (idBadge) {
      const cached = cache.get(targetId);
      const selfNode = cached?.nodes?.[targetId];
      if (selfNode?.short_id) {
        idBadge.textContent = selfNode.short_id;
        idBadge.hidden = false;
      } else {
        idBadge.textContent = '';
        idBadge.hidden = true;
      }
    }

    if (!dialogBound) {
      dialogBound = true;
      dialog.addEventListener('cancel', (event) => {
        event.preventDefault();
        closeModal();
      });
      dialog.addEventListener('click', (event) => {
        if (event.target === dialog) closeModal();
      });
    }
    if (closeBtn) {
      closeBtn.onclick = (event) => {
        event.preventDefault();
        closeModal();
      };
    }

    let busy = false;

    /** @param {any} data */
    function renderBody(data) {
      if (!body || !status || turn !== revision) return;
      body.replaceChildren();

      if (idBadge) {
        const selfNode = data.nodes?.[targetId];
        if (selfNode?.short_id) {
          idBadge.textContent = selfNode.short_id;
          idBadge.hidden = false;
        }
      }

      const order = (data.edges || []).map((/** @type {any} */ edge) => edge.id);
      /** @param {number} from @param {number} to */
      function move(from, to) {
        if (from < 0 || from >= order.length || to < 0 || to >= order.length || from === to) return;
        const ids = order.slice();
        ids.splice(to, 0, ids.splice(from, 1)[0]);
        void refresh({ action: 'reorder', ids, previous: order });
      }

      /** @param {any} edge @param {number} index */
      function row(edge, index) {
        const isParent = index < 0;
        const target = isParent ? edge.parent_id : edge.child_id;
        const item = data.nodes?.[target] || {};
        const shortId = formatShortId(item, target);
        const line = document.createElement('div');
        line.className = 'relation-row';

        /** @param {string} text @param {string} title @param {() => void} handler */
        function addActionBtn(text, title, handler) {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'relation-action-btn';
          btn.textContent = text;
          btn.title = title;
          btn.setAttribute('aria-label', title);
          btn.onclick = handler;
          actionsWrap.append(btn);
          return btn;
        }

        const headerRow = document.createElement('div');
        headerRow.className = 'relation-row-head';

        const metaWrap = document.createElement('div');
        metaWrap.className = 'relation-row-meta';
        const label = (isParent ? '上级 · ' : `${index + 1} · `) + (NAMES[/** @type {keyof typeof NAMES} */ (edge.relation_type)] || edge.relation_type);
        const heading = document.createElement('span');
        heading.className = `relation-row-label${isParent ? ' is-parent' : ''}`;
        heading.textContent = label;
        const idChip = document.createElement('span');
        idChip.className = 'relation-id-badge';
        idChip.textContent = shortId;
        metaWrap.append(heading, idChip);

        const actionsWrap = document.createElement('div');
        actionsWrap.className = 'relation-row-actions';
        headerRow.append(metaWrap, actionsWrap);
        line.append(headerRow);

        const stemText = truncateMathText(String(item.stem || shortId), 150);
        const jump = document.createElement('button');
        jump.type = 'button';
        jump.className = 'relation-jump';
        jump.textContent = stemText;
        const jumpTitle = [label, shortId, edge.note].filter(Boolean).join(' · ');
        jump.title = jumpTitle;
        jump.setAttribute('aria-label', jumpTitle);
        jump.onclick = () => {
          closeModal();
          locate(target);
        };
        line.append(jump);

        if (edge.note) {
          const noteEl = document.createElement('small');
          noteEl.className = 'relation-note-line';
          noteEl.textContent = edge.note;
          line.append(noteEl);
        }

        if (!isParent) {
          line.draggable = true;
          line.ondragstart = (e) => e.dataTransfer?.setData('application/x-question-edge', edge.id);
          line.ondragover = (e) => e.preventDefault();
          line.ondrop = (e) => {
            e.preventDefault();
            move(order.indexOf(e.dataTransfer?.getData('application/x-question-edge')), index);
          };
          addActionBtn('↑', '上移', () => move(index, index - 1)).disabled = index === 0;
          addActionBtn('↓', '下移', () => move(index, index + 1)).disabled = index === order.length - 1;
          addActionBtn('×', '解除关联', () => {
            if (window.confirm(`解除与 ${shortId} 的关联？题目会保留。`)) {
              void refresh({ action: 'remove', child_id: target, relation_type: edge.relation_type });
            }
          });
        }

        body.append(line);
      }

      (data.parents || []).forEach((/** @type {any} */ edge) => row(edge, -1));
      (data.edges || []).forEach(row);

      if ((data.edges || []).some((/** @type {any} */ edge) => edge.relation_type === 'guiding')) {
        const basket = document.createElement('button');
        basket.type = 'button';
        basket.textContent = '主线与引导子问加入试题篮';
        basket.className = 'relation-basket';
        basket.onclick = async () => {
          basket.disabled = true;
          try {
            const tree = await apiRequest(api, targetId, 'tree');
            if (turn !== revision) return;
            const children = new Map();
            for (const edge of tree.edges || []) {
              if (edge.relation_type !== 'guiding') continue;
              if (!children.has(edge.parent_id)) children.set(edge.parent_id, []);
              children.get(edge.parent_id).push(edge.child_id);
            }
            const ids = new Set();
            const stack = [tree.root];
            while (stack.length) {
              const current = stack.pop();
              if (ids.has(current)) continue;
              ids.add(current);
              stack.push(...(children.get(current) || []).slice().reverse());
            }
            addChain([...ids]);
          } catch (err) {
            if (turn === revision && status) status.textContent = err instanceof Error ? err.message : String(err);
          } finally {
            basket.disabled = false;
          }
        };
        body.append(basket);
      }

      status.textContent = body.childElementCount ? '' : '尚未关联其他题目';
      renderMath(body);
    }

    /** @param {Record<string, any>} [change] */
    async function refresh(change) {
      if (busy || turn !== revision) return;
      busy = true;
      if (status) status.textContent = change ? '正在保存…' : '正在读取…';
      try {
        if (change) {
          await apiRequest(api, targetId, change.action, change);
          if (turn !== revision) return;
          if (change.action === 'add') form?.reset();
          if (change.child_id) cache.delete(String(change.child_id));
        }
        const data = await apiRequest(api, targetId, 'tree', { direct: true });
        if (turn !== revision) return;
        cache.set(targetId, data);
        if (activeId === targetId) syncInspectorButton(targetId);
        renderBody(data);
      } catch (err) {
        if (turn === revision && status) {
          status.textContent = err instanceof Error ? err.message : String(err);
        }
      } finally {
        busy = false;
      }
    }

    form.onsubmit = (event) => {
      event.preventDefault();
      const childInput = /** @type {HTMLInputElement | null} */ (form.elements.namedItem('child'));
      const kindSelect = /** @type {HTMLSelectElement | null} */ (form.elements.namedItem('kind'));
      const child = (childInput?.value || '').trim();
      if (child) {
        void refresh({ action: 'add', child_id: child, relation_type: kindSelect?.value || 'guiding', append: true });
      }
    };

    if (!dialog.open) {
      if (typeof dialog.showModal === 'function') dialog.showModal();
      else dialog.setAttribute('open', '');
    }

    const cached = cache.get(targetId);
    if (cached) renderBody(cached);
    void refresh();
  }

  /**
   * Bind active question context (no eager fetch; updates header button from cache only).
   * @param {string | null | undefined} id
   * @param {string} [api]
   * @param {(id: string) => void} [locate]
   * @param {(ids: string[]) => void} [addChain]
   */
  function setActive(id, api, locate, addChain) {
    hidePopover();
    activeId = id ? String(id) : '';
    if (api != null) activeApi = String(api);
    if (typeof locate === 'function') activeLocate = locate;
    if (typeof addChain === 'function') activeAddChain = addChain;

    syncInspectorButton(activeId || null);

    const btn = document.getElementById('inspectorRelationsBtn');
    if (btn && !btn.dataset.bound) {
      btn.dataset.bound = '1';
      btn.onclick = () => {
        if (activeId) openModal(activeId);
      };
      btn.onmouseenter = () => {
        const data = activeId ? cache.get(activeId) : null;
        if (data && activeLocate) showPopover(btn, data, activeLocate);
      };
      btn.onmouseleave = () => {
        scheduleHidePopover();
      };
      btn.onfocus = () => {
        const data = activeId ? cache.get(activeId) : null;
        if (data && activeLocate) showPopover(btn, data, activeLocate);
      };
      btn.onblur = () => {
        scheduleHidePopover();
      };
    }
  }

  /**
   * Expose structured API + keep window.renderQuestionRelations backward compatible.
   */
  const api = {
    setActive,
    openModal,
    closeModal,
    peek,
    relationCountFor,
    buildContextMenuFlyout,
    truncateMathText,
    tokenizeMathSegments,
    renderMath,
    showPopover,
    hidePopover,
    setCachedForTest(/** @type {string} */ qid, /** @type {any} */ data) {
      if (data == null) cache.delete(String(qid));
      else cache.set(String(qid), data);
      if (activeId === String(qid)) syncInspectorButton(activeId);
    },
    clearCache() {
      cache.clear();
      if (activeId) syncInspectorButton(activeId);
    },
    get modalQuestionId() {
      return modalQuestionId;
    },
  };

  window.QuestionRelations = api;
  window.renderQuestionRelations = setActive;
})();
