// 右侧栏按需读取一层。切题时丢弃上一题尚未返回的结果。
window.renderQuestionRelations = (() => {
  let revision = 0;
  const names = {guiding:'引导子问', subproblem:'分解子题', prerequisite:'前置铺垫', variant:'变式延伸'};
  return function render(id, api, locate, addChain) {
    const panel = document.getElementById('questionRelations');
    if (!panel) return;
    const turn = ++revision;
    panel.hidden = !id;
    if (!id) return;
    const body = panel.querySelector('section');
    const form = panel.querySelector('form');
    const status = panel.querySelector('[role=status]');
    if (panel.dataset.id !== id) form.reset();
    panel.dataset.id = id;
    let busy = false;

    async function request(action, extra = {}) {
      const response = await fetch(api + '/api/library/relations', {
        method:'POST', headers:{'Content-Type':'application/json','X-QB-Request':'1'},
        body: JSON.stringify({action, parent_id:id, ...extra})
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || '未能读取问题脉络');
      return result;
    }

    async function refresh(change) {
      if (busy || turn !== revision) return;
      busy = true;
      status.textContent = change ? '正在保存…' : '正在读取…';
      try {
        if (change) {
          await request(change.action, change);
          if (turn !== revision) return;
          if (change.action === 'add') form.reset();
        }
        const data = await request('tree', {direct:true});
        if (turn !== revision) return;
        body.replaceChildren();
        const order = data.edges.map(edge => edge.id);
        function move(from, to) {
          if (from < 0 || from >= order.length || to < 0 || to >= order.length || from === to) return;
          const ids = order.slice();
          ids.splice(to, 0, ids.splice(from, 1)[0]);
          void refresh({action:'reorder', ids, previous:order});
        }
        function row(edge, index) {
          const parent = index < 0;
          const target = parent ? edge.parent_id : edge.child_id;
          const item = data.nodes[target];
          const line = document.createElement('div');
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
          const label = (parent ? '上级 · ' : (index + 1) + ' · ') + names[edge.relation_type];
          const text = item.stem || item.short_id;
          const heading = document.createElement('span');
          heading.textContent = label;
          line.append(heading);
          const jump = button(text, [label,text,edge.note].filter(Boolean).join(' · '), () => locate(target));
          jump.className = 'relation-jump';
          if (!parent) {
            line.draggable = true;
            line.ondragstart = e => e.dataTransfer.setData('application/x-question-edge', edge.id);
            line.ondragover = e => e.preventDefault();
            line.ondrop = e => {
              e.preventDefault();
              move(order.indexOf(e.dataTransfer.getData('application/x-question-edge')), index);
            };
            button('↑','上移',() => move(index,index-1)).disabled = index === 0;
            button('↓','下移',() => move(index,index+1)).disabled = index === order.length-1;
            button('×','解除关联',() => {
              if (window.confirm('解除与 ' + item.short_id + ' 的关联？题目会保留。')) {
                void refresh({action:'remove', child_id:target, relation_type:edge.relation_type});
              }
            });
          }
          body.append(line);
        }
        data.parents.forEach(edge => row(edge,-1));
        data.edges.forEach(row);
        if (data.edges.some(edge => edge.relation_type === 'guiding')) {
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
              if (turn === revision) status.textContent = err.message;
            } finally {
              basket.disabled = false;
            }
          };
          body.append(basket);
        }
        status.textContent = body.childElementCount ? '' : '尚未关联其他题目';
      } catch (err) {
        if (turn === revision) status.textContent = err.message;
      } finally {
        busy = false;
      }
    }
    form.onsubmit = event => {
      event.preventDefault();
      const childInput = /** @type {HTMLInputElement | null} */ (form.elements.namedItem('child'));
      const kindSelect = /** @type {HTMLSelectElement | null} */ (form.elements.namedItem('kind'));
      const child = (childInput?.value || '').trim();
      if (child) void refresh({action:'add', child_id:child, relation_type:kindSelect?.value || 'guiding', append:true});
    };
    const detailsPanel = /** @type {HTMLDetailsElement} */ (panel);
    detailsPanel.ontoggle = () => { if (detailsPanel.open) void refresh(); };
    body.replaceChildren();
    if (detailsPanel.open) void refresh();
  };
})();
