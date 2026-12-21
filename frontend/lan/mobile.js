(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const nav = document.querySelectorAll('nav button');
  const tutorTab = document.querySelector('[data-view=tutor]');
  // Use the physical screen's short edge, not the viewport after rotation
  // or after the on-screen keyboard opens. This is a layout choice only.
  const phone = /iPhone|iPod|Windows Phone|Android.*Mobile/i.test(navigator.userAgent) ||
    Math.min(screen.width || innerWidth, screen.height || innerHeight) < 600;
  const boardTab = document.querySelector('[data-view=board]');
  boardTab.hidden = phone;
  $('attachment').hidden = phone;
  $('toBoard').textContent = phone ? '回到题库' : '回到白板';
  const canvas = $('ink');
  const ctx = canvas.getContext('2d');
  let access = {}, current = null, page = 'library', searchId = 0, searchTimer;
  let target = '', strokes = [], redo = [], active = null, ratio = 1;
  let erasing = false, penOnly = false, color = 0, size = 1, saving = false;
  const colors = ['#18332e','#1265ae','#bc4332'];
  const widths = [1.6,2.6,4.2];
  const chats = new Map();
  const volatileDrafts = new Map();
  let noticeTimer;
  const say = text => {
    clearTimeout(noticeTimer);
    $('notice').textContent = text;
    $('notice').hidden = !text;
    if (text) noticeTimer = setTimeout(() => { $('notice').hidden = true; }, 5200);
  };
  const showError = e => say(e.message || '连接失败，请检查电脑和网络。');
  const button = (text, fn) => {
    const b = document.createElement('button');
    b.textContent = text;
    b.onclick = fn;
    return b;
  };
  async function api(path, body) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), path === '/api/lan/tutor' ? 105000 : 20000);
    try {
      const response = await fetch(path, {
        method:body ? 'POST' : 'GET', credentials:'same-origin', cache:'no-store',
        headers:{'X-QB-Request':'1','Content-Type':'application/json'},
        body:body ? JSON.stringify(body) : undefined, signal:controller.signal,
      });
      if (response.status === 401) {
        $('connect').textContent = '重新配对';
        $('connect').onclick = () => location.assign('/pair');
        throw new Error('配对已失效，请点右上角重新配对。');
      }
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || '请稍后重试。');
      return data;
    } catch (e) {
      if (e.name === 'AbortError' || e instanceof TypeError || e instanceof SyntaxError) {
        throw new Error('电脑暂时没有响应，请检查同一 Wi-Fi 下的连接。');
      }
      throw e;
    } finally { clearTimeout(timer); }
  }

  async function connect() {
    try {
      const data = await api('/api/lan/device');
      if (access.device && access.device.id !== data.device.id) { location.reload(); return; }
      access = data;
      $('connect').textContent = '已连接';
      $('connect').onclick = connect;
      tutorTab.hidden = !access.tutorAvailable;
      document.querySelector('nav').hidden = phone && tutorTab.hidden;
      document.querySelectorAll('.askHere').forEach(b => { b.hidden = tutorTab.hidden; });
      $('save').hidden = phone || !access.whiteboardWriteEnabled;
      $('ask').querySelector('button').disabled = !access.tutorEnabled || pending;
      $('permission').textContent = access.tutorEnabled
        ? '发送题干、选项、同题近期对话和本次提问。此页对话刷新后清空。' : '请在电脑「局域网访问」中允许伴学助手，再点右上角刷新。';
      if (page === 'tutor' && tutorTab.hidden) go('library');
      if (!target) select(null);
      say('');
      return true;
    } catch (e) {
      if ($('connect').textContent !== '重新配对') $('connect').textContent = '重连';
      showError(e);
      return false;
    }
  }

  function math(el, text) {
    el.textContent = text;
    window.renderMathInElement?.(el, {throwOnError:false, trust:false, maxExpand:600,
      delimiters:[{left:'$$',right:'$$',display:true},{left:'\\[',right:'\\]',display:true},
        {left:'\\(',right:'\\)',display:false},{left:'$',right:'$',display:false}]});
  }
  function question(q) {
    const el = document.createElement('div');
    el.className = 'question';
    try {
      const {card} = window.QBCard.buildDom(q, {widthPx:Math.min(490, window.innerWidth - 56),renderMath:math});
      const choices = Array.from(card.querySelectorAll('.qb-option'));
      if (choices.length > 1 && choices.every(item => !item.querySelector('img') && item.textContent.length < 25)) {
        card.classList.add('short-choices');
      }
      el.append(card);
    } catch {
      math(el, q.content?.stem || q.display_name || '暂无题面');
    }
    return el;
  }
  function showQuestion(show) {
    $('problem').hidden = !show || !current;
    $('questionToggle').hidden = !current;
    $('questionToggle').textContent = show ? '收起题目' : '展开题目';
    $('questionToggle').setAttribute('aria-expanded', String(show));
  }
  function select(q) {
    const key = 'tyj.ink.1.' + access.device.id + '.' + (q?.id || 'empty');
    if (target === key) return;
    finish();
    target = key;
    current = q;
    strokes = [];
    redo = [];
    $('message').value = '';
    $('reference').open = false;
    if (phone) return;
    try {
      const stored = JSON.parse(localStorage.getItem(key) || '[]');
      if (Array.isArray(stored)) strokes = stored;
    } catch { say('无法读取设备草稿，请检查浏览器存储权限。'); }
    if (volatileDrafts.has(target)) strokes = volatileDrafts.get(target);
    $('problem').replaceChildren(...(q ? [question(q)] : []));
    $('attach').checked = false;
    showQuestion(!!q);
    refreshTools();
    resize();
  }
  const label = q => q ? (q.source_filename || '题库') + ' · 第 ' + q.number + ' 题' : '空白练习';
  async function load(append = false) {
    const id = ++searchId;
    const offset = append ? $('cards').childElementCount : 0;
    $('more').hidden = true;
    $('libraryCount').textContent = '正在读题…';
    try {
      const data = await api('/api/library?bulk=1&limit=16&sort=display&offset=' + offset +
        '&q=' + encodeURIComponent($('search').value.trim()));
      if (id !== searchId) return;
      if (!append) { $('cards').replaceChildren(); $('library').scrollTop = 0; }
      for (const q of data.items) {
        const article = document.createElement('article');
        const actions = document.createElement('div');
        actions.className = 'actions';
        const open = button('写一写', () => { select(q); go('board'); });
        open.className = 'primary';
        const askHere = button('问老师', () => { select(q); go('tutor'); });
        askHere.className = 'askHere';
        askHere.hidden = tutorTab.hidden;
        actions.append(askHere);
        if (!phone) actions.append(open);
        else askHere.classList.add('primary');
        article.append(question(q), actions);
        $('cards').append(article);
      }
      const count = $('cards').childElementCount;
      $('libraryCount').textContent = count ? '共 ' + data.total + ' 道题 · 已显示 ' + count + ' 道' :
        ($('search').value ? '没找到相关题目，换个关键词试试。' : '题库暂无题目。');
      $('more').hidden = !data.items.length || count >= data.total;
    } catch (e) {
      if (id === searchId) { $('libraryCount').textContent = '读取失败，请点刷新。'; showError(e); }
    }
  }
  function go(next) {
    if (!access.device || (next === 'board' && phone) || (next === 'tutor' && tutorTab.hidden)) return;
    finish();
    page = next;
    for (const b of nav) {
      const view = b.dataset.view;
      $(view).hidden = next !== view;
      if (next === view) b.setAttribute('aria-current','page');
      else b.removeAttribute('aria-current');
    }
    if (next === 'board') resize();
    if (next === 'tutor') renderChat();
  }
  nav.forEach(b => { b.onclick = () => go(b.dataset.view); });
  $('search').oninput = () => {
    ++searchId;
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => load(), 260);
  };
  $('more').onclick = () => load(true);
  $('refresh').onclick = async () => { if (await connect()) await load(); };
  $('questionToggle').onclick = () => showQuestion($('problem').hidden);
  $('blank').onclick = () => select(null);
  $('toBoard').onclick = () => go(phone ? 'library' : 'board');

  // Store pen coordinates independently of the current CSS pixels and pixel density.
  function paint(c, stroke) {
    c.strokeStyle = stroke.color;
    c.lineWidth = stroke.width;
    c.lineCap = c.lineJoin = 'round';
    c.beginPath();
    const [x,y] = stroke.points[0];
    c.moveTo(x,y);
    c.lineTo(x + 0.01,y);
    for (const point of stroke.points) c.lineTo(point[0],point[1]);
    c.stroke();
  }
  function redraw() {
    ctx.resetTransform();
    ctx.clearRect(0,0,canvas.width,canvas.height);
    ctx.scale(ratio,ratio);
    for (const s of strokes) paint(ctx,s);
  }
  function bounds() {
    let w = 1, h = 1;
    for (const s of strokes) for (const [x,y] of s.points) {
      w = Math.max(w,x + 5);
      h = Math.max(h,y + 5);
    }
    return {w,h};
  }
  function resize() {
    const {width,height} = canvas.getBoundingClientRect();
    if (!width || !height) return;
    const density = Math.min(window.devicePixelRatio || 1, 2.5);
    canvas.width = Math.round(width * density);
    canvas.height = Math.round(height * density);
    const {w,h} = bounds();
    ratio = Math.min(density,canvas.width/w,canvas.height/h);
    redraw();
  }
  new ResizeObserver(resize).observe(canvas);
  function refreshTools() {
    $('undo').disabled = !strokes.length;
    $('redo').disabled = !redo.length;
    $('save').disabled = saving || !strokes.length;
    $('saved').textContent = strokes.length ? strokes.length + ' 笔 · 设备草稿' : '在此书写 · 草稿留在此浏览器';
    $('attach').disabled = !strokes.length;
    if (!strokes.length) $('attach').checked = false;
  }
  function store() {
    refreshTools();
    try { localStorage.setItem(target, JSON.stringify(strokes)); volatileDrafts.delete(target); }
    catch { volatileDrafts.set(target, strokes); $('saved').textContent = '未保存 · 设备存储不足'; say('草稿只在内存中，请勿切题或刷新。'); }
  }
  function addPoint(ev) {
    const r = canvas.getBoundingClientRect();
    const x = Math.round(Math.max(0,Math.min(r.width,ev.clientX-r.left))*canvas.width/r.width/ratio*10)/10;
    const y = Math.round(Math.max(0,Math.min(r.height,ev.clientY-r.top))*canvas.height/r.height/ratio*10)/10;
    if (active.erase) {
      const radius = 12*canvas.width/r.width/ratio;
      const before = strokes.length;
      strokes = strokes.filter(s => !s.points.some(([a,b],i) => {
        const [u,v] = s.points[i-1] || [a,b];
        const dx = a-u, dy = b-v;
        const t = Math.max(0,Math.min(1,((x-u)*dx + (y-v)*dy)/(dx*dx + dy*dy || 1)));
        return Math.hypot(x-u-t*dx,y-v-t*dy) < radius;
      }));
      if (before !== strokes.length) redraw();
    } else {
      const points = active.stroke.points;
      const last = points[points.length-1];
      if (last && last[0] === x && last[1] === y) return;
      points.push([x,y]);
      paint(ctx,{...active.stroke,points:last ? [last,[x,y]] : [[x,y]]});
    }
  }
  canvas.onpointerdown = e => {
    if (active || !target || (penOnly && e.pointerType !== 'pen')) return;
    e.preventDefault();
    canvas.setPointerCapture(e.pointerId);
    active = {id:e.pointerId,erase:erasing || e.button === 5,
      stroke:{points:[],color:colors[color],width:widths[size]}};
    if (!active.erase) strokes.push(active.stroke);
    addPoint(e);
  };
  canvas.onpointermove = e => {
    if (active?.id !== e.pointerId) return;
    const points = e.getCoalescedEvents?.();
    for (const point of points?.length ? points : [e]) addPoint(point);
  };
  function finish(e) {
    if (!active || (e && e.pointerId !== active.id)) return;
    if (e?.type === 'pointerup') addPoint(e);
    active = null;
    redo = [];
    store();
  }
  canvas.onpointerup = canvas.onpointercancel = canvas.onlostpointercapture = finish;
  window.addEventListener('pagehide', () => finish());
  function tool(erase) {
    erasing = erase;
    $('eraser').setAttribute('aria-pressed',String(erase));
    $('pen').setAttribute('aria-pressed',String(!erase));
  }
  $('pen').onclick = () => tool(false);
  $('eraser').onclick = () => tool(true);
  $('undo').onclick = () => { if (strokes.length) { redo.push(strokes.pop()); redraw(); store(); } };
  $('redo').onclick = () => { if (redo.length) { strokes.push(redo.pop()); redraw(); store(); } };
  $('options').onclick = () => {
    $('penOptions').hidden = !$('penOptions').hidden;
    $('options').setAttribute('aria-expanded',String(!$('penOptions').hidden));
  };
  $('stylus').onclick = () => {
    penOnly = !penOnly;
    $('stylus').setAttribute('aria-pressed',String(penOnly));
    $('pen').textContent = penOnly ? '手写笔' : '笔';
  };
  $('color').onclick = () => {
    color = (color + 1) % colors.length;
    $('pen').style.color = $('color').style.color = colors[color];
    $('color').textContent = ['墨黑','蓝色','红色'][color];
    tool(false);
  };
  $('size').onclick = () => { size = (size+1)%3; $('size').textContent = ['细笔','中笔','粗笔'][size]; tool(false); };
  $('clear').onclick = () => {
    if (strokes.length && window.confirm('清空当前设备的这页草稿？电脑白板不受影响。')) {
      redo = strokes.slice().reverse(); strokes = []; resize(); store();
    }
  };
  function snapshot() {
    const out = document.createElement('canvas');
    const {w,h} = bounds();
    const scale = Math.min(2,1400/Math.max(w,h));
    out.width = Math.ceil(w*scale); out.height = Math.ceil(h*scale);
    const c = out.getContext('2d');
    c.fillStyle = '#fff'; c.fillRect(0,0,out.width,out.height); c.scale(scale,scale);
    for (const s of strokes) paint(c,s);
    return out.toDataURL('image/png');
  }
  $('save').onclick = async () => {
    if (!strokes.length || saving || !access.whiteboardWriteEnabled) return;
    const {w,h} = bounds();
    const paths = strokes.map(s => '<path stroke="' + s.color + '" stroke-width="' + s.width +
      '" fill="none" stroke-linecap="round" stroke-linejoin="round" d="M' + s.points.join(' L') + ' l0.01 0"/>');
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="'+w+'" height="'+h+'" viewBox="0 0 '+w+' '+h+'">' + paths.join('') + '</svg>';
    saving = true;
    refreshTools();
    try {
      await api('/api/whiteboards',{title:('移动手写 · ' + label(current)).slice(0,75),
        publication_id:current?.id || null,svg,stroke_count:strokes.length,preview_data_url:snapshot()});
      say('已另存为电脑白板新页。原页和设备草稿均保留。');
    } catch(e) { showError(e); }
    finally { saving = false; refreshTools(); }
  };
  async function viewBoard(id) {
    try {
      const {board} = await api('/api/whiteboards/' + encodeURIComponent(id));
      const image = new Image();
      image.alt = '电脑白板';
      image.src = board.svg ? 'data:image/svg+xml;charset=utf-8,'+encodeURIComponent(board.svg) : board.preview_url || '';
      $('boards').replaceChildren(button('返回列表',gallery));
      if (board.question) $('boards').append(question(board.question));
      if (board.svg || board.has_preview) $('boards').append(image);
      else $('boards').append('这张白板暂无笔迹。');
      if (!$('gallery').open) $('gallery').showModal();
    } catch(e) { $('gallery').close(); showError(e); }
  }
  async function gallery() {
    try {
      const {boards} = await api('/api/whiteboards');
      $('boards').replaceChildren(...boards.map(b => button(b.title + ' · ' + b.stroke_count + ' 笔',() => viewBoard(b.id))));
      if (!boards.length) $('boards').textContent = '电脑端还没有白板。';
      if (!$('gallery').open) $('gallery').showModal();
    } catch(e) { showError(e); }
  }
  $('pages').onclick = gallery;
  $('close').onclick = () => $('gallery').close();

  let pending = false;
  function renderChat() {
    $('subject').textContent = current ? label(current) : '可以在题库点「问老师」带入一道题。';
    $('reference').hidden = !current;
    $('referenceBody').replaceChildren(...(current ? [question(current)] : []));
    const entries = chats.get(target) || [];
    $('dialogue').replaceChildren();
    for (const {mine,text} of entries.length ? entries : [{text:'你先试一试。我会沿着你的思路核对。'}]) {
      const el = document.createElement('div');
      el.className = mine ? 'bubble mine' : 'bubble';
      math(el,text);
      $('dialogue').append(el);
    }
    $('dialogue').scrollTop = $('dialogue').scrollHeight;
  }
  $('ask').onsubmit = async e => {
    e.preventDefault();
    const message = $('message').value.trim();
    if (!message || pending || !access.tutorEnabled) return;
    const key = target;
    const entries = chats.get(key) || [];
    chats.set(key,entries);
    entries.push({mine:true,text:message},{text:'正在核对…'});
    renderChat();
    pending = true;
    $('ask').querySelector('button').disabled = true;
    $('message').value = '';
    try {
      const history = entries.slice(-6,-2).map(item => (item.mine ? '学生：' : '老师：') + item.text).join('\n');
      const room = 1560 - message.length;
      const text = history && room > 80 ? '同题前文：' + history.slice(-room) + '\n本次提问：' + message : message;
      const data = await api('/api/lan/tutor',{publication_id:current?.id, message:text,
        snapshot:!phone && $('attach').checked && strokes.length ? snapshot() : ''});
      entries[entries.length-1].text = data.answer;
    } catch(error) {
      entries[entries.length-1].text = error.message;
      if (key === target && !$('message').value) $('message').value = message;
    } finally {
      pending = false;
      $('ask').querySelector('button').disabled = !access.tutorEnabled;
      $('attach').checked = false;
      if (key === target) renderChat();
    }
  };
  $('connect').onclick = start;
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) void connect();
    else finish();
  });
  async function start() {
    if (!await connect()) return;
    if (phone && /^\/whiteboard\/?$/.test(location.pathname)) history.replaceState(null,'','/eagle');
    if (!phone && /^\/whiteboard\/?$/.test(location.pathname)) {
      go('board');
      const id = new URLSearchParams(location.search).get('board');
      if (id) void viewBoard(id);
    }
    await load();
  }
  void start();
})();
