// 右侧栏按需读取一层：默认以单行紧凑徽标展示，悬浮/聚焦弹出轻量浮层预览完整脉络，
// 点击展开完整交互抽屉（保留增删、拖拽与按钮排序、跳转及整链入篮全部能力）。切题时丢弃上一题尚未返回的结果。
window.renderQuestionRelations = (() => {
  let revision = 0;
  /** @type {HTMLElement | null} */
  let popoverEl = null;
  let hideTimer = 0;
  const names = { guiding: '引导子问', subproblem: '分解子题', prerequisite: '前置铺垫', variant: '变式延伸' };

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
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'relation-hover-item';
      btn.onclick = () => {
        hidePopover();
        locate(target);
      };
      const tag = document.createElement('span');
      tag.className = `relation-hover-tag${isParent ? ' is-parent' : ''}`;
      tag.textContent = (isParent ? '主线 · ' : `${index + 1} · `) + (names[/** @type {keyof typeof names} */ (edge.relation_type)] || edge.relation_type);
      const text = document.createElement('span');
      text.className = 'relation-hover-stem';
      text.textContent = String(item.stem || item.short_id || target).slice(0, 90);
      btn.append(tag, text);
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
    const rect = anchor.getBoundingClientRect();
    const popW = Math.min(340, Math.max(240, window.innerWidth - 24));
    pop.style.width = `${popW}px`;
    const left = Math.max(12, Math.min(rect.left - popW - 10, window.innerWidth - popW - 12));
    const fallbackLeft = rect.left > popW + 20 ? left : Math.max(12, Math.min(rect.left, window.innerWidth - popW - 12));
    const top = Math.max(12, Math.min(rect.top, window.innerHeight - 280));
    pop.style.left = `${fallbackLeft}px`;
    pop.style.top = `${top}px`;
  }

  return function render(id, api, locate, addChain) {
    const panel = document.getElementById('questionRelations');
    if (!panel) return;
    hidePopover();
    const turn = ++revision;
    panel.hidden = !id;
    if (!id) return;
    const detailsPanel = /** @type {HTMLDetailsElement} */ (panel);
    const summary = /** @type {HTMLElement | null} */ (panel.querySelector('summary'));
    const body = /** @type {HTMLElement | null} */ (panel.querySelector('section'));
    const form = /** @type {HTMLFormElement | null} */ (panel.querySelector('form'));
    const status = /** @type {HTMLElement | null} */ (panel.querySelector('[role=status]'));
    if (!summary || !body || !form || !status) return;
    const switched = panel.dataset.id !== id;
    if (switched) {
      form.reset();
      // 切题自动收起抽屉，保持属性栏清爽紧凑；需要编辑时单击徽标即可展开。
      detailsPanel.open = false;
    }
    panel.dataset.id = id;
    let busy = false;
    /** @type {any} */
    let cachedData = null;

    /** @param {any} data */
    function renderSummaryBadge(data) {
      const pCount = (data?.parents || []).length;
      const cCount = (data?.edges || []).length;
      const total = pCount + cCount;
      summary?.replaceChildren();
      const titleSpan = document.createElement('span');
      titleSpan.className = 'relation-summary-title';
      titleSpan.textContent = '问题脉络';
      const pill = document.createElement('span');
      pill.className = `relation-summary-pill${total ? ' has-links' : ' is-empty'}`;
      if (total) {
        const parts = [];
        if (pCount) parts.push(`${pCount} 主线`);
        if (cCount) parts.push(`${cCount} 子问`);
        pill.textContent = parts.join(' · ');
      } else {
        pill.textContent = '+ 关联';
      }
      summary?.append(titleSpan, pill);
    }

    renderSummaryBadge(null);

    /**
     * @param {string} action
     * @param {Record<string, any>} [extra]
     */
    async function request(action, extra = {}) {
      const response = await fetch(api + '/api/library/relations', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-QB-Request': '1' },
        body: JSON.stringify({ action, parent_id: id, ...extra }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || '未能读取问题脉络');
      return result;
    }

    /** @param {any} data */
    function renderDetailsBody(data) {
      if (!body || !status) return;
      body.replaceChildren();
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
        const parent = index < 0;
        const target = parent ? edge.parent_id : edge.child_id;
        const item = data.nodes[target];
        const line = document.createElement('div');
        /** @param {string} text @param {string} title @param {() => void} handler */
        function button(text, title, handler) {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.textContent = text;
          btn.title = title;
          btn.setAttribute('aria-label', title);
          btn.onclick = handler;
          line.append(btn);
          return btn;
        }
        const label = (parent ? '上级 · ' : `${index + 1} · `) + names[/** @type {keyof typeof names} */ (edge.relation_type)];
        const text = item.stem || item.short_id;
        const heading = document.createElement('span');
        heading.textContent = label;
        line.append(heading);
        const jump = button(text, [label, text, edge.note].filter(Boolean).join(' · '), () => locate(target));
        jump.className = 'relation-jump';
        if (edge.note) {
          const noteEl = document.createElement('small');
          noteEl.className = 'relation-note-line';
          noteEl.textContent = edge.note;
          line.append(noteEl);
        }
        if (!parent) {
          line.draggable = true;
          line.ondragstart = (e) => e.dataTransfer?.setData('application/x-question-edge', edge.id);
          line.ondragover = (e) => e.preventDefault();
          line.ondrop = (e) => {
            e.preventDefault();
            move(order.indexOf(e.dataTransfer?.getData('application/x-question-edge')), index);
          };
          button('↑', '上移', () => move(index, index - 1)).disabled = index === 0;
          button('↓', '下移', () => move(index, index + 1)).disabled = index === order.length - 1;
          button('×', '解除关联', () => {
            if (window.confirm('解除与 ' + item.short_id + ' 的关联？题目会保留。')) {
              void refresh({ action: 'remove', child_id: target, relation_type: edge.relation_type });
            }
          });
        }
        body?.append(line);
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
            const tree = await request('tree');
            if (turn !== revision) return;
            const children = new Map();
            for (const edge of tree.edges) {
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
    }

    /** @param {Record<string, any>} [change] */
    async function refresh(change) {
      if (busy || turn !== revision) return;
      busy = true;
      if (detailsPanel.open && status) status.textContent = change ? '正在保存…' : '正在读取…';
      try {
        if (change) {
          await request(change.action, change);
          if (turn !== revision) return;
          if (change.action === 'add') form?.reset();
        }
        const data = await request('tree', { direct: true });
        if (turn !== revision) return;
        cachedData = data;
        renderSummaryBadge(data);
        if (detailsPanel.open) renderDetailsBody(data);
      } catch (err) {
        if (turn === revision && status && detailsPanel.open) {
          status.textContent = err instanceof Error ? err.message : String(err);
        }
      } finally {
        busy = false;
      }
    }

    summary.onmouseenter = () => {
      if (!detailsPanel.open && cachedData) showPopover(summary, cachedData, locate);
    };
    summary.onmouseleave = () => {
      scheduleHidePopover();
    };
    summary.onfocus = () => {
      if (!detailsPanel.open && cachedData) showPopover(summary, cachedData, locate);
    };
    summary.onblur = () => {
      scheduleHidePopover();
    };

    form.onsubmit = (event) => {
      event.preventDefault();
      const childInput = /** @type {HTMLInputElement | null} */ (form.elements.namedItem('child'));
      const kindSelect = /** @type {HTMLSelectElement | null} */ (form.elements.namedItem('kind'));
      const child = (childInput?.value || '').trim();
      if (child) void refresh({ action: 'add', child_id: child, relation_type: kindSelect?.value || 'guiding', append: true });
    };
    detailsPanel.ontoggle = () => {
      hidePopover();
      if (detailsPanel.open) {
        if (cachedData) renderDetailsBody(cachedData);
        else void refresh();
      }
    };
    body.replaceChildren();
    // 始终轻量拉取一层摘要，让属性栏紧凑徽标即时显示数量并支持悬浮浮层预览（不主动展开大段正文）。
    void refresh();
  };
})();
