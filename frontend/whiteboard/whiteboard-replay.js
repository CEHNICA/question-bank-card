/* Read-only replay. Never dispatch historical commands to the user's editor. */
(function (root) {
  'use strict';
  const labels = { stroke_add: '落笔', stroke_erase: '擦除', stroke_restore: '恢复',
    undo: '撤销', redo: '重做', board_change: '调整板书', gap: '缺少笔迹记录' };
  const stamp = row => Date.parse(row.at) || 0;
  const sortByTime = (a,b) => stamp(a)-stamp(b) || (a.seq || 0)-(b.seq || 0);
  function edits(rows) {
    const groups = new Map(), list = [];
    for (const row of rows) {
      if (!labels[row.kind]) continue;
      const payload = row.payload || {};
      if (!payload.group) { list.push({...row}); continue; }
      if (!groups.has(payload.group)) groups.set(payload.group, []);
      groups.get(payload.group).push(row);
    }
    for (const parts of groups.values()) {
      parts.sort((a,b) => a.payload.index - b.payload.index);
      const first = parts[0];
      try {
        if (parts.some(({payload:p}, i) => p.index !== i || p.count !== parts.length)) throw Error();
        list.push({...first, payload: JSON.parse(parts.map(r => r.payload.chunk).join(''))});
      } catch (_) { list.push({...first, kind:'gap'}); }
    }
    return list.sort(sortByTime);
  }

  function change(map, row, forward) {
    const p = row.payload || {};
    if (row.kind === 'gap' || !Array.isArray(p.added_elements) || !Array.isArray(p.removed_elements)
        || !Array.isArray(p.changed_elements) || p.added !== p.added_elements.length
        || p.removed !== p.removed_elements.length || p.changed !== p.changed_elements.length) throw Error();
    const remove = [...p.removed_elements, ...p.changed_elements.map(x => x.before)];
    const add = [...p.added_elements, ...p.changed_elements.map(x => x.after)];
    const [take, put] = forward ? [remove,add] : [add,remove];
    const taken = new Set(take.map(v => v.id));
    if (taken.size !== take.length || new Set(put.map(v => v.id)).size !== put.length) throw Error();
    if (take.some(v => !v.id || !v.component || v.component.id !== v.id || !map.has(v.id)) ||
        put.some(v => !v.id || !v.component || v.component.id !== v.id || (map.has(v.id) && !taken.has(v.id)))) throw Error();
    for (const v of take) map.delete(v.id);
    for (const v of put) map.set(v.id,v);
  }

  function build(data, scene, now) {
    const moves = edits(data.events);
    const map = new Map(scene.elements.map(component => [component.id,
      {id: component.id, component, parametric: scene.parametric?.[component.id]}]));
    let offset = moves.length;
    // Validate the entire reversible suffix against a frozen, known-good scene.
    // Do not fabricate geometry or bridge an earlier missing edit.
    while (offset) {
      try { change(map, moves[offset-1], false); offset--; }
      catch (_) { break; }
    }
    const start = offset;
    const valid = moves.slice(start);
    const frames = valid.map((m,i) => ({...m, label:labels[m.kind], step:start+i+1}));
    const first = valid[0];
    if (first) frames.push({at:first.at, seq:-1, label:'操作前', step:start, kind:'base'});
    for (const s of data.snapshots || []) frames.push({...s, label:s.label || '板书快照', kind:'snapshot'});
    for (const m of data.messages || []) frames.push({...m, label:m.role==='user'?'我的原话':'随堂老师',kind:'message'});
    for (const n of data.notes || []) frames.push({...n,label:'我的笔记',kind:'note'});
    frames.sort(sortByTime);
    let step = null;
    for (const f of frames) {
      if (f.step != null) step = f.step;
      else if (f.kind !== 'snapshot') f.step = step;
    }
    frames.push({kind:'current',at:now,label:'打开回放时的板书',step:moves.length});
    function seek(index) {
      if (index == null || index < start || index > moves.length) return null;
      while (offset > index) { change(map,moves[offset-1],false); offset--; }
      while (offset < index) { change(map,moves[offset],true); offset++; }
      const elements = [], parametric = {};
      for (const v of map.values()) {
        elements.push(v.component);
        if (v.parametric) parametric[v.id] = v.parametric;
      }
      return {...scene,elements,parametric};
    }
    return {frames, seek, start, count:valid.length};
  }

  function mount({ getBoard, freeze, flush, branch, renderMath }) {
    const $ = id => document.getElementById('wbReplay'+id);
    const stage = $('Image').parentElement;
    function zoom(value) {
      stage.classList.toggle('is-zoomed',value);
      $('Zoom').setAttribute('aria-pressed',String(value));
      $('Zoom').textContent = value ? '适应窗口' : '放大板书';
    }
    $('Zoom').onclick = () => zoom(!stage.classList.contains('is-zoomed'));
    const dialog = $('Dialog'), slider = $('Range'), picture = $('Image');
    let epoch = 0, pos = 0, model, session, editor, scratch, objectUrl, timer, raf;
    let activeScene, activeSvg, controller, playing = false, busy = false;
    let editMap = new Map();
    const time = at => new Date(at).toLocaleString('zh-CN',{hour12:false});
    const speed = () => Number($('Speed').value);
    const api = async url => {
      const resp = await fetch(url,{headers:{'X-QB-Request':'1'},cache:'no-store',signal:controller.signal});
      if (!resp.ok) throw Error('读取失败，请检查本机伴学服务');
      const data = await resp.json();
      if (data.ok === false) throw Error(data.error || '读取失败');
      return data;
    };
    function stop() {
      clearTimeout(timer);
      playing = false;
      $('Play').textContent = '播放';
    }
    function clearImage() {
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      objectUrl = null;
      picture.removeAttribute('src');
      picture.hidden = true;
      $('Empty').hidden = false;
      activeScene = activeSvg = null;
      $('Branch').disabled = true;
    }
    function cleanup() {
      stop();
      epoch++;
      controller?.abort();
      cancelAnimationFrame(raf);
      clearImage();
      zoom(false);
      editor?.remove();
      scratch?.remove();
      editMap.clear();
      editor = scratch = model = session = null;
      $('Text').replaceChildren();
      $('Jump').replaceChildren();
    }
    function svgOf(scene) {
      const jd = root.jsdraw;
      if (!editor) {
        scratch = document.createElement('div');
        scratch.className = 'wb-replay-scratch';
        scratch.inert = true;
        dialog.appendChild(scratch);
        editor = new jd.Editor(scratch,{wheelEventsEnabled:false});
        editor.display?.setDraftMode?.(true);
        if (editor.image.getAutoresizeEnabled?.()===false)
          editor.dispatchNoAnnounce(editor.image.setAutoresizeEnabled(true),false);
      }
      const commands = [], next = new Map();
      for (const raw of scene.elements) {
        const old = editMap.get(raw.id);
        if (old?.raw === raw) { next.set(raw.id,old); continue; }
        const el = jd.AbstractComponent.deserialize(raw);
        if (!el || !raw.id) throw Error();
        next.set(raw.id,{el,raw});
        commands.push(jd.EditorImage.addComponent(el,false));
      }
      const gone = [];
      for (const [id,v] of editMap) if (v !== next.get(id)) gone.push(v.el);
      if (gone.length) commands.unshift(new jd.Erase(gone));
      if (commands.length) editor.dispatchNoAnnounce(jd.uniteCommands(commands),false);
      editMap = next;
      return editor.toSVG({minDimension:600})?.outerHTML;
    }
    function persistentAnnotationsSvgGroup(svgDoc) {
      const engine = root.WhiteboardInkEngine || (typeof window !== 'undefined' ? window.WhiteboardInkEngine : null);
      if (!engine || typeof engine.computeBoardAnnotationPrimitives !== 'function') return null;
      if (!activeScene || !editor?.image || typeof DOMParser !== 'function') return null;
      const NS = 'http://www.w3.org/2000/svg';
      const conics = [], axes = [];
      const seenIds = new Set();
      const conicKinds = new Set(['hyperbola', 'parabola', 'circle', 'ellipse']);
      for (const raw of activeScene.elements || []) {
        if (!raw || !raw.id || seenIds.has(raw.id)) continue;
        seenIds.add(raw.id);
        let shape = null;
        if (typeof engine.extractDataWbShapeFromLoadSaveData === 'function' && typeof engine.deserializeParametricShape === 'function') {
          const rawJson = engine.extractDataWbShapeFromLoadSaveData(raw.loadSaveData);
          if (rawJson) shape = engine.deserializeParametricShape(rawJson);
        }
        if (!shape) {
          const p = activeScene.parametric?.[raw.id];
          const candidate = p?.shape || p?.shapeScreen || (p && p.kind ? p : null);
          if (candidate && typeof candidate.kind === 'string') {
            shape = typeof engine.deserializeParametricShape === 'function' && typeof engine.serializeParametricShape === 'function'
              ? engine.deserializeParametricShape(engine.serializeParametricShape(candidate))
              : candidate;
          }
        }
        if (!shape || !shape.kind) continue;
        if (shape.kind === 'axes' && shape.origin) axes.push({ key: String(raw.id), shape });
        else if (conicKinds.has(shape.kind) && shape.showEquation) {
          conics.push({
            key: String(raw.id),
            shape,
            info: null,
            userOffset: (Number(shape.equationLabelDx) || Number(shape.equationLabelDy))
              ? { dx: Number(shape.equationLabelDx) || 0, dy: Number(shape.equationLabelDy) || 0 }
              : null,
          });
        }
      }
      // 两遍收集，避免后出现的坐标系在前面曲线判断 hostAxes 时尚未进入列表
      const allAxesShapes = axes.map((a) => a.shape);
      for (const item of conics.slice()) {
        const hostAxes = engine.findHostAxesForShape(item.shape, allAxesShapes)?.axes || null;
        if (!hostAxes) { conics.splice(conics.indexOf(item), 1); continue; }
        item.info = engine.extractConicEquationInfo(item.shape, hostAxes);
        if (!item.info?.linkedToAxes) conics.splice(conics.indexOf(item), 1);
      }

      const rootEl = svgDoc.documentElement;
      const vb = String(rootEl.getAttribute('viewBox') || '').trim().split(/[\s,]+/).map(Number);
      const svgW = Number.parseFloat(rootEl.getAttribute('width')) || 800;
      const vx = vb.length === 4 && vb.every(Number.isFinite) ? vb[0] : 0;
      const vy = vb.length === 4 && vb.every(Number.isFinite) ? vb[1] : 0;
      const vw = vb.length === 4 && vb[2] > 0 ? vb[2] : svgW;
      const vh = vb.length === 4 && vb[3] > 0 ? vb[3] : Number.parseFloat(rootEl.getAttribute('height')) || 600;
      const fontScale = Math.max(0.25, vw / Math.max(1, svgW));
      const me = root.WhiteboardMathEngine && typeof root.WhiteboardMathEngine.formatCoordNumber === 'function' ? root.WhiteboardMathEngine : null;
      const primitives = engine.computeBoardAnnotationPrimitives({
        axes,
        conics,
        bounds: { minX: vx + 8 * fontScale, minY: vy + 8 * fontScale, maxX: vx + vw - 8 * fontScale, maxY: vy + vh - 8 * fontScale },
        fontScale,
        toOut: (pt) => ({ x: pt.x, y: pt.y }),
        formatTickNumber: (val, mode) => me ? me.formatCoordNumber(val, mode) : String(Math.round(val * 100) / 100),
      });
      const group = svgDoc.createElementNS(NS, 'g');
      group.setAttribute('data-wb-persistent-annotations', '1');
      for (const prim of primitives) {
        if (prim.type === 'text') {
          const t = svgDoc.createElementNS(NS, 'text');
          t.setAttribute('x', String(Math.round(prim.x * 100) / 100));
          t.setAttribute('y', String(Math.round(prim.y * 100) / 100));
          t.setAttribute('fill', prim.color || '#334155');
          t.setAttribute('text-anchor', prim.align === 'left' ? 'start' : prim.align === 'right' ? 'end' : 'middle');
          t.setAttribute('dominant-baseline', 'central');
          const sz = (prim.font || '').match(/(\d+(?:\.\d+)?)px/);
          if (sz) t.setAttribute('font-size', sz[1]);
          if (/italic/.test(prim.font || '')) t.setAttribute('font-style', 'italic');
          t.setAttribute('font-weight', /600|700/.test(prim.font || '') ? '600' : '500');
          t.setAttribute('font-family', /Cambria Math/.test(prim.font || '') ? 'Cambria Math, Times New Roman, serif' : 'system-ui, sans-serif');
          if (prim.halo !== false) {
            t.setAttribute('stroke', 'rgba(255,255,255,0.9)');
            t.setAttribute('stroke-width', String((3.2 * fontScale).toFixed(2)));
            t.setAttribute('paint-order', 'stroke');
          }
          t.textContent = prim.text;
          group.appendChild(t);
        } else if (prim.type === 'label') {
          const rect = svgDoc.createElementNS(NS, 'rect');
          rect.setAttribute('x', String(Math.round(prim.x * 100) / 100));
          rect.setAttribute('y', String(Math.round(prim.y * 100) / 100));
          rect.setAttribute('width', String(Math.round(prim.w * 100) / 100));
          rect.setAttribute('height', String(Math.round(prim.h * 100) / 100));
          rect.setAttribute('rx', String(Math.round(7 * prim.fontScale * 100) / 100));
          rect.setAttribute('fill', 'rgba(255,255,255,0.96)');
          rect.setAttribute('stroke', 'rgba(21,122,94,0.45)');
          rect.setAttribute('stroke-width', String((1.25 * fontScale).toFixed(2)));
          group.appendChild(rect);
          const t = svgDoc.createElementNS(NS, 'text');
          t.setAttribute('x', String(Math.round((prim.x + prim.w / 2) * 100) / 100));
          t.setAttribute('y', String(Math.round((prim.y + prim.h / 2) * 100) / 100));
          t.setAttribute('text-anchor', 'middle');
          t.setAttribute('dominant-baseline', 'central');
          t.setAttribute('font-size', String(Math.round(14 * prim.fontScale * 100) / 100));
          t.setAttribute('font-weight', '600');
          t.setAttribute('fill', '#0f172a');
          t.setAttribute('font-family', 'Cambria Math, KaTeX_Main, Times New Roman, serif');
          t.textContent = String(prim.plainText || '').replace(/\^2/g, '²').replace(/\*/g, '·');
          group.appendChild(t);
        }
      }
      return group;
    }

    function svgWithPersistentAnnotations(svgText, scene) {
      try {
        activeScene = scene;
        if (typeof DOMParser !== 'function' || typeof XMLSerializer !== 'function') return svgText;
        const doc = new DOMParser().parseFromString(svgText, 'image/svg+xml');
        if (!doc || !doc.documentElement || doc.querySelector('parsererror')) return svgText;
        const group = persistentAnnotationsSvgGroup(doc);
        if (!group) return svgText;
        doc.documentElement.appendChild(group);
        return new XMLSerializer().serializeToString(doc.documentElement);
      } catch (_) {
        return svgText;
      }
    }

    function paint(scene) {
      const rawSvg = svgOf(scene);
      if (!rawSvg) throw Error();
      const svg = svgWithPersistentAnnotations(rawSvg, scene);
      objectUrl = URL.createObjectURL(new Blob([svg],{type:'image/svg+xml'}));
      picture.src = objectUrl;
      picture.hidden = false;
      $('Empty').hidden = true;
      activeScene = scene;
      activeSvg = svg;
      $('Branch').disabled = busy || !scene.elements.length;
    }
    async function show(i) {
      if (!model || busy) return;
      const ticket = ++epoch;
      const frames = model.frames;
      pos = Math.max(0,Math.min(i,frames.length-1));
      slider.value = pos;
      const scroll = [stage.scrollLeft,stage.scrollTop];
      clearImage();
      const f = frames[pos];
      $('When').textContent = time(f.at);
      $('Step').textContent = (pos+1)+' / '+frames.length;
      $('Kind').textContent = f.label;
      $('Prev').disabled = pos === 0;
      $('Next').disabled = pos+1 === frames.length;
      $('Jump').value = String(pos);
      if ($('Jump').selectedIndex < 0) $('Jump').selectedIndex = 0;
      const text = $('Text');
      text.replaceChildren();
      if (f.text) renderMath(text, f.text);
      else text.textContent = f.status === 'failed' ? '该次请求未完成' : '';
      $('Empty').textContent = '这里没有对应的板书记录';
      try {
        if (f.kind === 'snapshot') {
          const base = '/api/whiteboards/archive/snapshots/'+encodeURIComponent(f.snapshot_id)+'/';
          if (f.has_scene) {
            $('Empty').textContent = '正在读取板书…';
            const scene = await api(base+'scene');
            if (ticket !== epoch) return;
            paint(scene);
          } else if (f.has_svg || f.has_preview) {
            picture.src = base+(f.has_svg ? 'svg':'preview');
            picture.hidden = false;
            $('Empty').hidden = true;
          }
        } else if (f.step != null) paint(model.seek(f.step));
      } catch (_) {
        if (ticket !== epoch) return;
        clearImage();
        $('Empty').textContent = '这一步的板书无法还原，可选择相邻快照';
      }
      if (ticket !== epoch) return;
      if (stage.classList.contains('is-zoomed')) stage.scrollTo(...scroll);
      if (!playing) return;
      if (pos+1 === frames.length) { stop(); return; }
      const delay = Math.max(350, stamp(frames[pos+1])-stamp(f));
      const wait = $('Skip').checked ? Math.min(2500,delay) : delay;
      timer = setTimeout(() => show(pos+1), Math.min(2147483647,wait/speed()));
    }
    async function open() {
      if (!getBoard()?.id || dialog.open) return;
      const board = getBoard(), id = board.id;
      const ticket = ++epoch;
      controller = new AbortController();
      session = board;
      $('Title').textContent = board.title || '当前白板';
      $('Hint').textContent = '正在读取本页记录…';
      $('Controls').disabled = true;
      $('Kind').textContent = '思考时间轴';
      $('When').textContent = $('Step').textContent = '';
      $('Empty').textContent = '正在准备回放…';
      dialog.showModal();
      try {
        const now = new Date().toISOString();
        const scene = freeze();
        if (!scene) throw Error('当前画布无法读取，请先保存板书');
        const synced = await flush();
        if (ticket !== epoch) return;
        const base = '/api/whiteboards/'+encodeURIComponent(id)+'/archive?replay=1';
        const data = await api(base);
        if (!Array.isArray(data.events) || data.board_id !== id) throw Error('当前版本不支持回放');
        let cursor=data.next;
        while (cursor != null) {
          if (ticket !== epoch) return;
          const page = await api(base+'&cursor='+cursor+'&end='+data.end);
          if (page.board_id!==id || (page.next!=null && page.next<=cursor)) throw Error('回放分页异常');
          data.events.push(...page.events);
          cursor=page.next;
        }
        if (ticket!==epoch || getBoard()?.id!==id) return;
        if (!synced.ok) data.events = [];
        model = build(data,scene,now);
        const hint = !synced.ok ? '仍有记录未同步，暂时只显示快照和对话'
          : !model.count ? '暂无可逐笔回放的操作，旧记录只展示已有快照与对话'
          : (model.start ? '早期记录不完整，仅回放可核实的步骤 · ' : '') + model.count+' 次操作 · 只读回放';
        $('Hint').textContent = hint;
        slider.max = model.frames.length-1;
        $('Controls').disabled = false;
        const jump = $('Jump');
        jump.replaceChildren(new Option('跳转到关键记录',''));
        model.frames.forEach((f,i) => {
          if (['base','snapshot','note','message','current','stroke_erase','undo','redo'].includes(f.kind))
            jump.add(new Option(f.label+' · '+time(f.at),String(i)));
        });
        await show(model.frames.length-1);
      } catch (err) {
        if (ticket!==epoch) return;
        $('Hint').textContent = '未能打开回放';
        $('Empty').textContent = err.message || '请稍后重试';
      }
    }
    $('Open').addEventListener('click',open);
    $('Close').onclick = () => dialog.close();
    dialog.onclose = cleanup;
    dialog.oncancel = e => { if (busy) e.preventDefault(); };
    function go(n) { stop(); cancelAnimationFrame(raf); void show(n); }
    $('Next').onclick = () => go(pos+1);
    $('Prev').onclick = () => go(pos-1);
    $('Jump').onchange = e => { if (e.target.value) go(+e.target.value); };
    slider.oninput = () => {
      stop();
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => show(+slider.value));
    };
    $('Play').onclick = () => {
      if (playing) return stop();
      playing = true;
      $('Play').textContent='暂停';
      void show(pos+1===model.frames.length ? 0 : pos);
    };
    $('Speed').onchange = $('Skip').onchange = () => {
      if (playing) { clearTimeout(timer); void show(pos); }
    };
    dialog.addEventListener('keydown', e => {
      e.stopPropagation();
      if (!model || e.target.matches('select,input') || busy) return;
      if (['ArrowLeft','ArrowRight',' '].includes(e.key)) {
        if (e.key===' ' && e.target.tagName==='BUTTON') return;
        e.preventDefault();
        if (e.key===' ') $('Play').click();
        else go(pos+(e.key==='ArrowLeft'?-1:1));
      }
    });
    $('Branch').onclick = async () => {
      if (!activeScene || busy || !session || session.id!==getBoard()?.id) return;
      if (!root.confirm('以这一步的板书新建草稿，原页和历史记录都会保留。继续吗？')) return;
      busy=true;
      stop();
      $('Controls').disabled = $('Branch').disabled = $('Close').disabled = true;
      try {
        await branch(session, activeScene, activeSvg, model.frames[pos].at);
        dialog.close();
      } catch (e) { $('Hint').textContent = e.message || '未能新建草稿'; }
      finally { busy=false; $('Controls').disabled = $('Branch').disabled = $('Close').disabled = false; }
    };
    picture.onerror = () => {
      if (picture.hasAttribute('src')) { clearImage(); $('Empty').textContent='这份快照无法显示'; }
    };
  }
  const api = {build,mount};
  if (typeof module !== 'undefined') module.exports=api;
  else root.WhiteboardReplay=api;
})(globalThis);
