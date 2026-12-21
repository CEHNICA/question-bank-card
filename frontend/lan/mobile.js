(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const nav = document.querySelectorAll('nav button[data-view]');
  const tutorTab = document.querySelector('[data-view=tutor]');
  // Use the physical screen's short edge, not the viewport after rotation
  // or after the on-screen keyboard opens. This is a layout choice only.
  const phone = /iPhone|iPod|Windows Phone|Android.*Mobile/i.test(navigator.userAgent) ||
    Math.min(screen.width || innerWidth, screen.height || innerHeight) < 600;
  // 平板沿用同一份页面，但题目详情收成居中卡片、题卡排两列、白板页让出底栏高度。
  document.documentElement.dataset.device = phone ? 'phone' : 'tablet';
  const boardTab = document.querySelector('[data-view=board]');
  boardTab.hidden = phone;
  $('boardBack').hidden = phone;
  $('attachment').hidden = phone;
  $('toBoard').textContent = phone ? '回到题库' : '回到白板';
  const canvas = $('ink');
  const ctx = canvas.getContext('2d');
  let access = {}, current = null, page = 'library', searchId = 0, searchTimer;
  let target = '', strokes = [], undoStack = [], redoStack = [], active = null, ratio = 1;
  let erasing = false, penOnly = false, color = 0, size = 1, saving = false;
  let toolMode = 'pen', autoShape = true, scratchErase = true, paperStyle = 'dot';
  let inkEngineObj = window.WhiteboardInkEngine || null, inkEngineLoading = false;
  // 与电脑端白板同源的笔色、粗细和荧光笔参数。
  const colors = ['#1c242b','#2255cc','#c93b2b','#157a5e'];
  const widths = [1.6,2.6,4.2];
  const highWidths = [14,24,38];
  const colorNames = ['墨黑','蓝色','红色','松绿'];
  const shapeNames = {line:'直线',arrow:'箭头',circle:'圆',ellipse:'椭圆',triangle:'三角形',rect:'矩形',square:'正方形',diamond:'菱形',parallelogram:'平行四边形',trapezoid:'梯形',arc:'圆弧',check:'对勾',cross:'叉',axes:'坐标系',inscribedPolygon:'内接多边形'};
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
  const icon = d => {
    const svg = document.createElementNS('http://www.w3.org/2000/svg','svg');
    svg.setAttribute('viewBox','0 0 24 24');
    svg.setAttribute('aria-hidden','true');
    svg.setAttribute('class','fico');
    const p = document.createElementNS('http://www.w3.org/2000/svg','path');
    p.setAttribute('d',d);
    svg.append(p);
    return svg;
  };
  const ICON_FOLDER = 'M3 7a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z';
  const ICON_ALL = 'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z';
  const ICON_RECENT = 'M12 7v5l3.2 2M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0z';
  async function api(path, body) {
    const controller = new AbortController();
    const multipart = body instanceof FormData;
    const timer = setTimeout(() => controller.abort(), multipart || path === '/api/lan/tutor' ? 105000 : 20000);
    try {
      const response = await fetch(path, {
        method:body ? 'POST' : 'GET', credentials:'same-origin', cache:'no-store',
        headers:multipart ? {'X-QB-Request':'1'} : {'X-QB-Request':'1','Content-Type':'application/json'},
        body:multipart ? body : body ? JSON.stringify(body) : undefined, signal:controller.signal,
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
      $('connect').onclick = start;
      tutorTab.hidden = phone || !access.tutorAvailable;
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
    el.querySelectorAll('img').forEach(img => { img.loading = 'lazy'; img.decoding = 'async'; });
    return el;
  }
  function showQuestion(show) {
    $('problem').hidden = !show || !current;
    $('questionToggle').hidden = !current;
    $('questionToggle').textContent = show ? '收起题目' : '展开题目';
    $('questionToggle').setAttribute('aria-expanded', String(show));
  }
  // 详情里要看到参考答案与解析：和电脑题库相同口径，优先用已保存的解析版本，
  // 没有时退回题面里的答案/解析；两者都没有时说明还没录入。
  function answerOf(q) {
    const text = value => String(value ?? '').trim();
    const solution = q && q.solution;
    if (solution && (text(solution.answer) || text(solution.analysis) || (solution.figures || []).length)) {
      return {answer:text(solution.answer), analysis:text(solution.analysis), figures:solution.figures || []};
    }
    const content = (q && q.content) || {};
    return {answer:text(content.answer), analysis:text(content.analysis), figures:[]};
  }
  function answerFigureUrl(q, fig) {
    const file = typeof fig === 'string' ? fig : (fig?.file || fig?.name || '');
    if (!file) return '';
    return `/api/library/${q.id}/figures/${encodeURIComponent(file)}`;
  }
  // 题面里 slot/position 指向答案或解析的配图（QBCard 只画题干与选项，不画答案区）。
  function answerContentFigures(q) {
    const figures = Array.isArray(q?.content?.figures) ? q.content.figures : [];
    return figures.filter(fig => fig && !fig.missing && (
      ['answer', 'analysis'].includes(String(fig.position || '').toLowerCase()) ||
      ['answer', 'analysis'].includes(String(fig.slot || '').toLowerCase()) ||
      String(fig.anchor_host || '').toLowerCase() === 'analysis'
    ));
  }
  // 题图大图查看：双指缩放、双击放大/还原、放大后单指拖动平移。
  let zoomScale = 1, zoomX = 0, zoomY = 0;
  let zoomGesture = null, lastZoomTap = 0;
  const zoomPointers = new Map();
  const zoomCenter = () => ({x: innerWidth / 2, y: innerHeight / 2});
  function clampZoom() {
    const img = $('zoomImg');
    if (!img.naturalWidth || zoomScale <= 1) { if (zoomScale <= 1) { zoomScale = 1; zoomX = zoomY = 0; } return; }
    const fit = Math.min(1, innerWidth / img.naturalWidth, innerHeight / img.naturalHeight);
    const baseW = img.naturalWidth * fit, baseH = img.naturalHeight * fit;
    const maxX = Math.max(0, (baseW * zoomScale) / 2 - innerWidth * 0.25);
    const maxY = Math.max(0, (baseH * zoomScale) / 2 - innerHeight * 0.25);
    zoomX = Math.max(-maxX, Math.min(maxX, zoomX));
    zoomY = Math.max(-maxY, Math.min(maxY, zoomY));
  }
  function applyZoom() {
    $('zoomImg').style.transform = zoomScale === 1 ? '' : `translate(${zoomX.toFixed(2)}px, ${zoomY.toFixed(2)}px) scale(${zoomScale.toFixed(4)})`;
    $('zoomImg').classList.toggle('zoomed', zoomScale > 1.01);
  }
  function resetZoom() {
    zoomScale = 1; zoomX = zoomY = 0; zoomGesture = null; zoomPointers.clear(); lastZoomTap = 0;
    applyZoom();
    $('zoomHint').hidden = false;
  }
  function zoomAt(clientX, clientY, nextScale) {
    const c = zoomCenter();
    const clamped = Math.max(1, Math.min(6, nextScale));
    const px = (clientX - c.x - zoomX) / zoomScale;
    const py = (clientY - c.y - zoomY) / zoomScale;
    zoomScale = clamped;
    zoomX = clientX - c.x - px * clamped;
    zoomY = clientY - c.y - py * clamped;
    clampZoom();
    applyZoom();
    $('zoomHint').hidden = zoomScale > 1.01;
  }
  function openZoom(src) {
    if (!src) return;
    $('zoomImg').src = src;
    resetZoom();
    if (!$('zoom').open) $('zoom').showModal();
  }
  function answerFigures(q, sol) {
    return [
      ...sol.figures.map(fig => ({url: fig.url || (fig.id && q.id ? `/api/library/${q.id}/solution-images/${encodeURIComponent(fig.id)}` : ''), alt: '答案配图'})),
      ...answerContentFigures(q).map(fig => ({url: answerFigureUrl(q, fig), alt: '解析配图'})),
    ].filter(fig => fig.url);
  }
  function hasAnswer(q, sol = answerOf(q)) {
    return Boolean(sol.answer || sol.analysis || answerFigures(q, sol).length);
  }
  // 电脑端的「查看解析」在题卡里就地展开；平板横屏也复用这个答案盒子。
  function buildAnswerBox(q, sol = answerOf(q)) {
    const box = document.createElement('div');
    box.className = 'answerBox';
    const addText = (title, value) => {
      if (!value) return;
      const head = document.createElement('h3');
      head.textContent = title;
      const text = document.createElement('div');
      text.className = 'answerText';
      math(text, value);
      box.append(head, text);
    };
    addText('答案', sol.answer);
    addText('解析', sol.analysis);
    const figures = answerFigures(q, sol);
    if (figures.length) {
      const head = document.createElement('h3');
      head.textContent = '答案图示';
      box.append(head);
      for (const fig of figures) {
        const img = document.createElement('img');
        img.className = 'answerFig';
        img.loading = 'lazy';
        img.alt = fig.alt;
        img.src = fig.url;
        img.onclick = () => openZoom(fig.url);
        box.append(img);
      }
    }
    if (!sol.answer && !sol.analysis && !figures.length) {
      const empty = document.createElement('div');
      empty.className = 'answerEmpty';
      empty.textContent = '这道题还没有录入参考答案与解析。';
      box.append(empty);
    }
    return box;
  }
  let detailQuestion = null;
  function openDetail(q) {
    detailQuestion = q;
    const body = $('detailBody');
    const source = q.source_filename || '题库';
    $('detailTitle').textContent = `${source} · 第 ${q.number ?? '?'} 题`;
    $('detailActions').hidden = phone;
    $('detailAsk').hidden = phone || tutorTab.hidden;
    const card = question(q);
    card.classList.add('detailCard');
    card.querySelectorAll('img').forEach(img => { img.loading = 'eager'; img.onclick = () => openZoom(img.src); });
    body.replaceChildren(card, buildAnswerBox(q));
    body.scrollTop = 0;
    if (!$('detail').open) $('detail').showModal();
  }
  $('detailClose').onclick = () => $('detail').close();
  // 平板在详情里看完答案可以直接接着写或问老师，不必先关掉详情再找按钮。
  $('detailBoard').onclick = () => {
    const q = detailQuestion;
    $('detail').close();
    if (q) { select(q); go('board'); }
  };
  $('detailAsk').onclick = () => {
    const q = detailQuestion;
    $('detail').close();
    if (q && !tutorTab.hidden) { select(q); go('tutor'); }
  };
  $('zoomClose').onclick = () => $('zoom').close();
  $('zoom').onclick = event => { if (event.target === $('zoom')) $('zoom').close(); };
  $('zoom').addEventListener('close', resetZoom);
  {
    const img = $('zoomImg');
    img.addEventListener('pointerdown', e => {
      if (!img.src) return;
      e.preventDefault();
      try { img.setPointerCapture(e.pointerId); } catch { /* 某些浏览器不支持捕获 */ }
      zoomPointers.set(e.pointerId, {x:e.clientX, y:e.clientY});
      if (zoomPointers.size === 1) {
        zoomGesture = {type:'tap', startX:e.clientX, startY:e.clientY, time:performance.now(), moved:false, tx:zoomX, ty:zoomY, lastX:e.clientX, lastY:e.clientY};
      } else if (zoomPointers.size === 2) {
        const pts = [...zoomPointers.values()];
        const dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y) || 1;
        zoomGesture = {type:'pinch', dist, mid:{x:(pts[0].x + pts[1].x) / 2, y:(pts[0].y + pts[1].y) / 2}, scale:zoomScale, tx:zoomX, ty:zoomY};
        $('zoomHint').hidden = true;
      }
    });
    img.addEventListener('pointermove', e => {
      if (!zoomPointers.has(e.pointerId)) return;
      zoomPointers.set(e.pointerId, {x:e.clientX, y:e.clientY});
      if (zoomPointers.size === 2 && zoomGesture?.type === 'pinch') {
        const pts = [...zoomPointers.values()];
        const dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y) || 1;
        const mid = {x:(pts[0].x + pts[1].x) / 2, y:(pts[0].y + pts[1].y) / 2};
        const c = zoomCenter();
        const nextScale = Math.max(1, Math.min(6, zoomGesture.scale * dist / zoomGesture.dist));
        const bx = (zoomGesture.mid.x - c.x - zoomGesture.tx) / zoomGesture.scale;
        const by = (zoomGesture.mid.y - c.y - zoomGesture.ty) / zoomGesture.scale;
        zoomScale = nextScale;
        zoomX = mid.x - c.x - bx * zoomScale;
        zoomY = mid.y - c.y - by * zoomScale;
        clampZoom();
        applyZoom();
      } else if (zoomPointers.size === 1 && zoomGesture) {
        if (zoomGesture.type === 'tap') {
          const dx = e.clientX - zoomGesture.startX, dy = e.clientY - zoomGesture.startY;
          if (Math.hypot(dx, dy) > 6) {
            zoomGesture.type = 'drag';
            zoomGesture.tx = zoomX; zoomGesture.ty = zoomY;
            zoomGesture.lastX = e.clientX; zoomGesture.lastY = e.clientY;
            zoomGesture.moved = true;
          }
        } else if (zoomGesture.type === 'drag' && zoomScale > 1.01) {
          zoomX = zoomGesture.tx + (e.clientX - zoomGesture.lastX);
          zoomY = zoomGesture.ty + (e.clientY - zoomGesture.lastY);
          clampZoom();
          applyZoom();
          $('zoomHint').hidden = true;
        }
      }
    });
    const endZoomPointer = e => {
      if (!zoomPointers.has(e.pointerId)) return;
      zoomPointers.delete(e.pointerId);
      if (zoomPointers.size === 1) {
        const [p] = [...zoomPointers.values()];
        zoomGesture = {type:'drag', tx:zoomX, ty:zoomY, lastX:p.x, lastY:p.y};
        return;
      }
      if (zoomPointers.size === 0) {
        if (e.type === 'pointerup' && zoomGesture?.type === 'tap' && !zoomGesture.moved && performance.now() - zoomGesture.time < 260) {
          const now = performance.now();
          if (now - lastZoomTap < 330) {
            zoomAt(e.clientX, e.clientY, zoomScale > 1.01 ? 1 : 2.5);
            lastZoomTap = 0;
          } else lastZoomTap = now;
        }
        zoomGesture = null;
      }
    };
    img.addEventListener('pointerup', endZoomPointer);
    img.addEventListener('pointercancel', endZoomPointer);
    img.addEventListener('dblclick', e => e.preventDefault());
  }
  function select(q) {
    const key = 'tyj.ink.1.' + access.device.id + '.' + (q?.id || 'empty');
    if (target === key) return;
    finish();
    target = key;
    current = q;
    strokes = [];
    undoStack = [];
    redoStack = [];
    $('message').value = '';
    $('reference').open = false;
    if (phone) return;
    loadInkEngine();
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
  let loadingMore = false;
  let loadedQuestions = [];
  async function load(append = false) {
    if (append && loadingMore) return;
    const id = ++searchId;
    const offset = append ? $('cards').childElementCount : 0;
    if (append) {
      loadingMore = true;
      $('more').textContent = '正在加载…';
    } else {
      loadingMore = false;
      $('more').hidden = true;
      $('libraryCount').textContent = '正在读题…';
    }
    try {
      const data = await api('/api/library?bulk=1&limit=16&sort=display&offset=' + offset +
        '&q=' + encodeURIComponent($('search').value.trim()) + scopeQuery());
      if (id !== searchId) return;
      const scrollBefore = append ? $('library').scrollTop : 0;
      if (!append) { $('cards').replaceChildren(); $('library').scrollTop = 0; loadedQuestions = []; }
      for (const q of data.items) {
        loadedQuestions.push(q);
        const article = document.createElement('article');
        const actions = document.createElement('div');
        actions.className = 'actions';
        const open = button('写一写', () => { select(q); go('board'); });
        open.className = 'primary';
        const askHere = button('问老师', () => { select(q); go('tutor'); });
        askHere.className = 'askHere';
        askHere.hidden = tutorTab.hidden;
        article.append(question(q));
        if (!phone) {
          actions.append(askHere,open);
          article.append(actions);
        }
        const sol = answerOf(q);
        const answerExists = hasAnswer(q, sol);
        const hint = document.createElement('span');
        hint.className = 'cardHint';
        hint.textContent = answerExists ? '点按查看答案与解析 ›' : '点按查看详情 ›';
        if (phone) article.append(hint);
        else {
          // 横屏平板借鉴电脑端题卡：底部「查看解析」直接在卡内展开答案与解析。
          let inline = null;
          const toggle = button(answerExists ? '查看解析' : '查看详情', () => {
            if (!answerExists) { openDetail(q); return; }
            if (!inline) {
              inline = document.createElement('div');
              inline.className = 'inlineAnswer';
              inline.hidden = true;
              inline.append(buildAnswerBox(q, sol));
              article.insertBefore(inline, actions);
            }
            const show = inline.hidden;
            inline.hidden = !show;
            toggle.textContent = show ? '收起解析' : '查看解析';
            toggle.setAttribute('aria-expanded', String(show));
            scheduleCardsLayout();
          });
          toggle.className = 'detailToggle';
          toggle.setAttribute('aria-expanded', 'false');
          actions.prepend(hint);
          actions.prepend(toggle);
        }
        // 手机上没有「写一写 / 问老师」按钮，点题卡就是打开详情；点题图先放大看原图。
        article.onclick = event => {
          if (event.target.closest('button')) return;
          const img = event.target.closest('img');
          if (img && img.src) { openZoom(img.src); return; }
          if (event.target.closest('.inlineAnswer')) return;
          openDetail(q);
        };
        if (phone) {
          article.tabIndex = 0;
          article.setAttribute('role', 'button');
          article.setAttribute('aria-label', `第 ${q.number ?? ''} 题，点按查看答案与解析`);
          article.onkeydown = event => {
            if (event.target === article && (event.key === 'Enter' || event.key === ' ')) {
              event.preventDefault();
              openDetail(q);
            }
          };
        }
        $('cards').append(article);
      }
      const count = $('cards').childElementCount;
      $('libraryCount').textContent = count ? '共 ' + data.total + ' 道题 · 已显示 ' + count + ' 道' :
        ($('search').value ? '没找到相关题目，换个关键词试试。' : '题库暂无题目。');
      const more = data.items.length > 0 && count < data.total;
      $('more').textContent = '加载更多';
      $('more').hidden = !more;
      scheduleCardsLayout();
      if (append) requestAnimationFrame(() => { $('library').scrollTop = scrollBefore; });
    } catch (e) {
      if (id === searchId) {
        $('libraryCount').textContent = '读取失败，请点右上角「已连接」重连。';
        if (append) $('more').textContent = '加载更多（点按重试）';
        showError(e);
      }
    } finally {
      if (id === searchId) loadingMore = false;
    }
  }
  // 滚到列表底部附近就自动加载下一批，不再让人翻完 16 张卡才找到「加载更多」。
  if ('IntersectionObserver' in window) {
    const moreObserver = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting) && !$('more').hidden && !loadingMore) void load(true);
    }, {root: $('library'), rootMargin: '600px 0px'});
    moreObserver.observe($('more'));
  }
  // 平板题卡瀑布流：横屏两到三列、竖屏/分屏两列，每张卡按实际高度放进当前最矮的一列，
  // 展开解析、图片加载或收起侧栏后都会重新排一次。手机仍用单列 CSS 网格。
  function cardsAreWaterfall() {
    return !phone && innerWidth >= 600;
  }
  let cardLayoutFrame = 0;
  function layoutCards() {
    const box = $('cards');
    const cards = [...box.children].filter(el => el.tagName === 'ARTICLE');
    if (!cardsAreWaterfall() || !cards.length) {
      box.classList.remove('masonry');
      box.style.height = '';
      for (const card of cards) { card.style.width = ''; card.style.transform = ''; }
      return;
    }
    const width = box.clientWidth;
    if (width <= 0) return;
    const gap = 14;
    const cols = Math.max(2, Math.min(3, Math.floor((width + gap) / 344)));
    const cardWidth = (width - gap * (cols - 1)) / cols;
    box.classList.add('masonry');
    for (const card of cards) card.style.width = cardWidth + 'px';
    const heights = cards.map(card => card.getBoundingClientRect().height);
    const colY = new Array(cols).fill(0);
    cards.forEach((card, index) => {
      let col = 0;
      for (let c = 1; c < cols; c++) if (colY[c] < colY[col] - 0.5) col = c;
      card.style.transform = `translate(${(col * (cardWidth + gap)).toFixed(2)}px, ${colY[col].toFixed(2)}px)`;
      colY[col] += heights[index] + gap;
    });
    box.style.height = (Math.max(...colY) - gap).toFixed(2) + 'px';
  }
  function scheduleCardsLayout() {
    if (cardLayoutFrame) return;
    cardLayoutFrame = requestAnimationFrame(() => { cardLayoutFrame = 0; layoutCards(); });
  }
  const cardResize = 'ResizeObserver' in window ? new ResizeObserver(scheduleCardsLayout) : null;
  if (cardResize) cardResize.observe($('cards'));
  if ('MutationObserver' in window) {
    new MutationObserver(records => {
      for (const record of records) {
        for (const node of record.addedNodes) if (node.nodeType === 1 && node.tagName === 'ARTICLE') cardResize?.observe(node);
        for (const node of record.removedNodes) if (node.nodeType === 1 && node.tagName === 'ARTICLE') cardResize?.unobserve(node);
      }
      scheduleCardsLayout();
    }).observe($('cards'), { childList: true });
  }
  addEventListener('resize', scheduleCardsLayout);
  matchMedia('(min-width:900px)').addEventListener?.('change', scheduleCardsLayout);
  matchMedia('(min-width:600px)').addEventListener?.('change', scheduleCardsLayout);
  function go(next) {
    if (!access.device || (next === 'board' && phone) || (next === 'tutor' && tutorTab.hidden)) return;
    finish();
    if (next !== 'board') setBoardFocus(false);
    page = next;
    document.body.dataset.page = next;
    for (const b of nav) {
      const view = b.dataset.view;
      $(view).hidden = next !== view;
      if (next === view) b.setAttribute('aria-current','page');
      else b.removeAttribute('aria-current');
    }
    if (next === 'board') { resize(); loadInkEngine(); }
    if (next === 'library') scheduleCardsLayout();
    if (next === 'tutor') renderChat();
  }
  nav.forEach(b => { b.onclick = () => go(b.dataset.view); });
  $('search').oninput = () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => load(), 260);
    clearTimeout(folderSearchTimer);
    folderSearchTimer = setTimeout(renderFolders, 100);
  };
  $('search').addEventListener('search', () => {
    clearTimeout(searchTimer); clearTimeout(folderSearchTimer);
    renderFolders();
    void load();
  });
  $('more').onclick = () => load(true);
  $('questionToggle').onclick = () => showQuestion($('problem').hidden);
  $('boardBack').onclick = () => go('library');
  $('blank').onclick = () => select(null);
  $('toBoard').onclick = () => go(phone ? 'library' : 'board');

  // Store pen coordinates independently of the current CSS pixels and pixel density.
  function strokeLists(stroke) {
    return Array.isArray(stroke.paths) && stroke.paths.length ? stroke.paths : [stroke.points || []];
  }
  // 图形规整与乱划擦除直接复用电脑端白板的纯算法引擎；等进入白板时再加载，不拖慢题库首屏。
  function loadInkEngine() {
    if (inkEngineObj || inkEngineLoading || typeof document === 'undefined') return;
    inkEngineLoading = true;
    const script = document.createElement('script');
    script.src = '/whiteboard-ink-engine.js';
    script.async = true;
    script.onload = () => { inkEngineObj = window.WhiteboardInkEngine || null; inkEngineLoading = false; };
    script.onerror = () => { inkEngineLoading = false; };
    document.head.append(script);
  }
  function paint(c, stroke) {
    c.save();
    c.strokeStyle = stroke.color;
    c.lineWidth = stroke.width;
    c.lineCap = c.lineJoin = 'round';
    if (stroke.alpha != null) c.globalAlpha = stroke.alpha;
    for (const pts of strokeLists(stroke)) {
      if (!pts.length) continue;
      c.beginPath();
      const [x,y] = pts[0];
      c.moveTo(x,y);
      c.lineTo(x + 0.01,y);
      for (const point of pts) c.lineTo(point[0],point[1]);
      c.stroke();
    }
    c.restore();
  }
  function redraw() {
    ctx.resetTransform();
    ctx.clearRect(0,0,canvas.width,canvas.height);
    ctx.scale(ratio,ratio);
    for (const s of strokes) paint(ctx,s);
  }
  function bounds() {
    let w = 1, h = 1;
    for (const s of strokes) {
      const pad = Math.max(5, (Number(s.width) || 0) / 2 + 1);
      for (const pts of strokeLists(s)) for (const [x,y] of pts) {
        w = Math.max(w,x + pad);
        h = Math.max(h,y + pad);
      }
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
    $('undo').disabled = !undoStack.length;
    $('redo').disabled = !redoStack.length;
    $('save').disabled = saving || !strokes.length;
    $('saved').textContent = strokes.length ? strokes.length + ' 笔 · 设备草稿' : '在此书写 · 草稿留在此浏览器';
    $('attach').disabled = !strokes.length;
    if (!strokes.length) $('attach').checked = false;
  }
  function pushUndo(snapshot) {
    undoStack.push(snapshot);
    redoStack = [];
  }
  function store() {
    refreshTools();
    try { localStorage.setItem(target, JSON.stringify(strokes)); volatileDrafts.delete(target); }
    catch { volatileDrafts.set(target, strokes); $('saved').textContent = '未保存 · 设备存储不足'; say('草稿只在内存中，请勿切题或刷新。'); }
  }
  function armShapeHold() {
    if (!active || active.snapped || active.erase || active.stroke.highlighter || !autoShape || !inkEngineObj) return;
    clearTimeout(active.holdTimer);
    // 与电脑端一致：笔停住约半秒再抬起，才把这一笔规整成标准图形，正常连笔写字不受影响。
    active.holdTimer = setTimeout(() => {
      if (!active || active.snapped) return;
      if (tryAutoShape(active.stroke)) active.snapped = true;
    }, 480);
  }
  function addPoint(ev) {
    if (active.snapped) return;
    const r = canvas.getBoundingClientRect();
    const x = Math.round(Math.max(0,Math.min(r.width,ev.clientX-r.left))*canvas.width/r.width/ratio*10)/10;
    const y = Math.round(Math.max(0,Math.min(r.height,ev.clientY-r.top))*canvas.height/r.height/ratio*10)/10;
    if (active.erase) {
      const radius = 12*canvas.width/r.width/ratio;
      const before = strokes.length;
      strokes = strokes.filter(s => !strokeLists(s).some(pts => pts.some(([a,b],i) => {
        const [u,v] = pts[i-1] || [a,b];
        const dx = a-u, dy = b-v;
        const t = Math.max(0,Math.min(1,((x-u)*dx + (y-v)*dy)/(dx*dx + dy*dy || 1)));
        return Math.hypot(x-u-t*dx,y-v-t*dy) < radius;
      })));
      if (before !== strokes.length) { active.erased = true; redraw(); }
    } else {
      if (!active.stroke.highlighter && ev.pointerType === 'pen' && ev.pressure > 0 && ev.type !== 'pointerup') {
        const pressure = Math.max(0.2, Math.min(1, ev.pressure));
        active.stroke.width = Math.round(widths[size] * (0.55 + pressure * 0.9) * 100) / 100;
      }
      const points = active.stroke.points;
      const last = points[points.length-1];
      if (last && last[0] === x && last[1] === y) return;
      points.push([x,y]);
      paint(ctx,{...active.stroke,points:last ? [last,[x,y]] : [[x,y]]});
      armShapeHold();
    }
  }
  canvas.onpointerdown = e => {
    if (active || !target) return;
    if (e.pointerType === 'pen' && !penOnly) {
      setPenOnly(true);
      say('已识别手写笔，自动忽略手掌触摸。');
    }
    if (penOnly && e.pointerType !== 'pen') return;
    e.preventDefault();
    canvas.setPointerCapture(e.pointerId);
    const eraseThis = erasing || e.button === 5;
    const mode = eraseThis ? 'eraser' : toolMode;
    const stroke = mode === 'highlighter'
      ? {points:[],color:'#eab308',width:highWidths[size],alpha:0.36,highlighter:true}
      : {points:[],color:colors[color],width:widths[size]};
    const before = strokes.slice();
    active = {id:e.pointerId,erase:eraseThis,startedAt:performance.now(),before,erased:false,stroke};
    if (!active.erase) strokes.push(active.stroke);
    addPoint(e);
  };
  canvas.onpointermove = e => {
    if (active?.id !== e.pointerId) return;
    const points = e.getCoalescedEvents?.();
    for (const point of points?.length ? points : [e]) addPoint(point);
  };
  function strokeTouchesBox(stroke, box, pad) {
    const minX = box.minX - pad, maxX = box.maxX + pad, minY = box.minY - pad, maxY = box.maxY + pad;
    for (const pts of strokeLists(stroke)) {
      for (let i = 0; i < pts.length; i += 1) {
        const [x,y] = pts[i];
        if (x >= minX && x <= maxX && y >= minY && y <= maxY) return true;
        if (!i) continue;
        const [px,py] = pts[i-1];
        for (let k = 1; k < 4; k += 1) {
          const sx = px + (x - px) * k / 4, sy = py + (y - py) * k / 4;
          if (sx >= minX && sx <= maxX && sy >= minY && sy <= maxY) return true;
        }
      }
    }
    return false;
  }
  // 电脑端同源「划拉擦除」：在笔迹上来回涂抹时删掉碰到的笔画，撤销可逐笔恢复。
  function tryScratchErase(stroke, durationMs) {
    if (!inkEngineObj || !scratchErase || stroke.points.length < 8) return false;
    const res = inkEngineObj.detectScratchEraseGesture(stroke.points.map(([x,y]) => ({x,y})), {durationMs});
    if (!res?.detected) return false;
    const hit = strokes.filter(s => s !== stroke && strokeTouchesBox(s, res.coreBBox, 8));
    strokes = strokes.filter(s => s !== stroke && !hit.includes(s));
    redraw();
    if (hit.length) say('已划拉擦除 ' + hit.length + ' 笔，可点撤销恢复。');
    return true;
  }
  // 电脑端同源图形规整：直线、箭头、圆、椭圆、三角、矩形、梯形、坐标系等。
  function tryAutoShape(stroke) {
    if (!inkEngineObj || !autoShape || stroke.points.length < 4) return false;
    const rec = inkEngineObj.recognizeShape(stroke.points.map(([x,y]) => ({x,y})), {minDimPx:18});
    if (!rec) return false;
    const subs = inkEngineObj.buildShapeSubpaths(rec, {});
    const paths = subs.map(sp => (sp.points || []).map(p => [Math.round(p.x * 10) / 10, Math.round(p.y * 10) / 10]))
      .filter(pts => pts.length >= 2);
    if (!paths.length) return false;
    stroke.paths = paths;
    stroke.shape = rec.kind;
    redraw();
    if (rec.kind !== 'line') say('已规整为' + (shapeNames[rec.kind] || '图形') + '；停笔即可规整，可在顶部关闭「规整」。');
    return true;
  }
  function finish(e) {
    if (!active || (e && e.pointerId !== active.id)) return;
    const done = active;
    const endedByUp = e?.type === 'pointerup';
    const ended = Boolean(e);
    if (endedByUp) addPoint(e);
    clearTimeout(done.holdTimer);
    active = null;
    if (endedByUp && !done.snapped && !done.erase && !done.stroke.highlighter) {
      tryScratchErase(done.stroke, Math.max(0, performance.now() - done.startedAt));
    }
    // 以整页快照记录撤销：普通笔迹、橡皮擦、划拉擦除、清空都能完整撤销/重做。
    if (ended && (done.erase ? done.erased : true)) pushUndo(done.before);
    store();
  }
  canvas.onpointerup = canvas.onpointercancel = canvas.onlostpointercapture = finish;
  window.addEventListener('pagehide', () => finish());
  function setTool(mode) {
    toolMode = mode === 'eraser' || mode === 'highlighter' ? mode : 'pen';
    erasing = toolMode === 'eraser';
    $('eraser').setAttribute('aria-pressed',String(erasing));
    $('highlighter').setAttribute('aria-pressed',String(toolMode === 'highlighter'));
    $('pen').setAttribute('aria-pressed',String(toolMode === 'pen'));
    $('pen').style.color = toolMode === 'pen' ? colors[color] : '';
  }
  $('pen').onclick = () => setTool('pen');
  $('eraser').onclick = () => setTool('eraser');
  $('highlighter').onclick = () => setTool(toolMode === 'highlighter' ? 'pen' : 'highlighter');
  function setPenOnly(on) {
    penOnly = Boolean(on);
    $('stylus').setAttribute('aria-pressed', String(penOnly));
    $('pen').textContent = penOnly ? '手写笔' : '笔';
  }
  const sizeNames = ['细笔','中笔','粗笔'];
  function setColor(index) {
    color = ((index % colors.length) + colors.length) % colors.length;
    $('color').style.color = colors[color];
    $('color').textContent = colorNames[color];
    document.querySelectorAll('.swatch').forEach(b => b.setAttribute('aria-pressed', String(Number(b.dataset.color) === color)));
    setTool('pen');
  }
  function setSize(index) {
    size = ((index % 3) + 3) % 3;
    $('size').textContent = sizeNames[size];
    document.querySelectorAll('.sizeDot').forEach(b => b.setAttribute('aria-pressed', String(Number(b.dataset.size) === size)));
    if (toolMode === 'eraser') setTool('pen');
  }
  // 电脑端同源纸张底纹、图形规整、划拉擦除开关（记在本机浏览器）。
  const paperStyles = [['dot','点阵'],['grid','方格'],['ruled','横线'],['blank','空白']];
  function applyPaper(style, persist = true) {
    paperStyle = paperStyles.some(p => p[0] === style) ? style : 'dot';
    $('paper').className = 'paper-' + paperStyle;
    $('paperStyle').textContent = '底纹：' + paperStyles.find(p => p[0] === paperStyle)[1];
    if (persist) try { localStorage.setItem('tyj.boardPaper.1', paperStyle); } catch {}
  }
  function setAutoShape(on, quiet = false) {
    autoShape = Boolean(on);
    $('autoShape').setAttribute('aria-pressed', String(autoShape));
    try { localStorage.setItem('tyj.boardAutoShape.1', autoShape ? '1' : '0'); } catch {}
    if (!quiet) say(autoShape ? '图形规整已开启：画完停笔半秒，直线、圆、三角、矩形、箭头自动变工整。' : '图形规整已关闭，保持原始手写。');
  }
  function setScratchErase(on, quiet = false) {
    scratchErase = Boolean(on);
    $('scratchErase').setAttribute('aria-pressed', String(scratchErase));
    try { localStorage.setItem('tyj.boardScratch.1', scratchErase ? '1' : '0'); } catch {}
    if (!quiet) say(scratchErase ? '划拉擦除已开启：在笔迹上来回划拉即可擦掉。' : '划拉擦除已关闭。');
  }
  try {
    autoShape = localStorage.getItem('tyj.boardAutoShape.1') !== '0';
    scratchErase = localStorage.getItem('tyj.boardScratch.1') !== '0';
    paperStyle = localStorage.getItem('tyj.boardPaper.1') || 'dot';
  } catch {}
  setAutoShape(autoShape, true);
  setScratchErase(scratchErase, true);
  applyPaper(paperStyle, false);
  $('autoShape').onclick = () => setAutoShape(!autoShape);
  $('scratchErase').onclick = () => setScratchErase(!scratchErase);
  $('paperStyle').onclick = () => {
    const i = paperStyles.findIndex(p => p[0] === paperStyle);
    applyPaper(paperStyles[(i + 1) % paperStyles.length][0]);
  };
  // 撤销/重做：轻点一次，长按约 0.4 秒后连续执行。
  function repeatPress(el, fn) {
    let delay = 0, interval = 0, fired = false;
    const stop = () => { clearTimeout(delay); clearInterval(interval); delay = interval = 0; };
    el.addEventListener('pointerdown', e => {
      if (e.button > 0) return;
      fired = false;
      stop();
      delay = setTimeout(() => { fired = true; fn(); interval = setInterval(fn, 110); }, 420);
    });
    ['pointerup','pointercancel','pointerleave'].forEach(name => el.addEventListener(name, stop));
    el.addEventListener('click', e => {
      if (fired) { e.preventDefault(); fired = false; return; }
      fn();
    });
  }
  repeatPress($('undo'), () => { if (undoStack.length) { redoStack.push(strokes.slice()); strokes = undoStack.pop(); redraw(); store(); } });
  repeatPress($('redo'), () => { if (redoStack.length) { undoStack.push(strokes.slice()); strokes = redoStack.pop(); redraw(); store(); } });
  document.querySelectorAll('.swatch').forEach(b => { b.onclick = () => setColor(Number(b.dataset.color)); });
  document.querySelectorAll('.sizeDot').forEach(b => { b.onclick = () => setSize(Number(b.dataset.size)); });
  setColor(0);
  setSize(1);
  $('options').onclick = () => {
    $('penOptions').hidden = !$('penOptions').hidden;
    $('options').setAttribute('aria-expanded',String(!$('penOptions').hidden));
  };
  $('stylus').onclick = () => setPenOnly(!penOnly);
  $('color').onclick = () => setColor((color + 1) % colors.length);
  $('size').onclick = () => setSize((size + 1) % 3);
  function setBoardFocus(on) {
    const active = Boolean(on);
    document.body.classList.toggle('board-focus', active);
    $('focusBoard').setAttribute('aria-pressed', String(active));
    $('focusBoard').textContent = active ? '退出专注' : '专注书写';
    if (page === 'board') requestAnimationFrame(() => { resize(); scheduleCardsLayout(); });
  }
  $('focusBoard').onclick = () => setBoardFocus(!document.body.classList.contains('board-focus'));
  // 白板左侧边缘（题目栏）向右滑：返回题库。
  let boardEdgeSwipe = null;
  $('board').addEventListener('touchstart', e => {
    if (page !== 'board' || e.touches.length !== 1) { boardEdgeSwipe = null; return; }
    const t = e.touches[0];
    const edgeTarget = e.target.closest('#board > aside') || e.target === $('board');
    boardEdgeSwipe = t.clientX <= 24 && edgeTarget ? {x:t.clientX, y:t.clientY} : null;
  }, {passive:true});
  $('board').addEventListener('touchend', e => {
    if (!boardEdgeSwipe) return;
    const t = e.changedTouches[0];
    const dx = t.clientX - boardEdgeSwipe.x, dy = Math.abs(t.clientY - boardEdgeSwipe.y);
    boardEdgeSwipe = null;
    if (dx > 80 && dy < 50) go('library');
  }, {passive:true});
  $('board').addEventListener('touchcancel', () => { boardEdgeSwipe = null; }, {passive:true});
  $('clear').onclick = () => {
    if (strokes.length && window.confirm('清空当前设备的这页草稿？电脑白板不受影响。')) {
      pushUndo(strokes.slice()); strokes = []; resize(); store();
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
    const paths = strokes.map(s => strokeLists(s).map(pts => '<path stroke="' + s.color + '" stroke-width="' + s.width +
      '"' + (s.alpha != null ? ' stroke-opacity="' + s.alpha + '"' : '') +
      ' fill="none" stroke-linecap="round" stroke-linejoin="round" d="M' + pts.map(p => p.join(' ')).join(' L') + ' l0.01 0"/>').join(''));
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
  // The same folder tree and membership rules as the desktop. Filtering and
  // pagination stay on the computer, including descendants and moved papers.
  let scope = null, folderTree = null, folderSearchTimer;
  const RECENT_KEY = 'tyj.recentFolders.1';
  const collapsedGroups = new Set();
  let recentFolders = [];
  try {
    const stored = JSON.parse(localStorage.getItem(RECENT_KEY) || '[]');
    if (Array.isArray(stored)) recentFolders = stored.filter(r => r && typeof r.path === 'string').slice(0,5);
  } catch { recentFolders = []; }
  function rememberFolder(value) {
    if (!value || !value.path) return;
    const item = {id:value.id, path:value.path, section:value.section || '', sub:value.sub || ''};
    recentFolders = [item, ...recentFolders.filter(r => r.path !== item.path)].slice(0,5);
    try { localStorage.setItem(RECENT_KEY, JSON.stringify(recentFolders)); } catch { /* 私密窗口等存储不可用时仅本次会话有效 */ }
  }
  const scopeQuery = () => scope ? '&' + new URLSearchParams({
    mobile_folder:scope.id, mobile_section:scope.section || '', mobile_subsection:scope.sub || ''
  }) : '';
  function chooseFolder(value) {
    if (value && value.path) rememberFolder(value);
    scope = value;
    $('scope').hidden = !scope;
    $('scope').textContent = scope ? scope.path + '  ×' : '';
    $('scope').title = '清除文件夹筛选';
    $('search').value = '';
    clearTimeout(searchTimer);
    clearTimeout(folderSearchTimer);
    $('folders').close();
    renderFolders();
    $('cards').replaceChildren();
    loadedQuestions = [];
    void load();
  }
  const folderCount = node => {
    const value = node.folder_count ?? node.count;
    return typeof value === 'number' ? value : null;
  };
  // 弹层（手机/竖屏）和左侧常驻栏（横屏平板）共用同一份桌面文件夹树与渲染逻辑。
  function renderFolderTree(box, term) {
    const side = box.id === 'sideFolderList';
    const all = button('全部题目', () => chooseFolder(null));
    if (side) all.prepend(icon(ICON_ALL));
    if (!scope) { all.classList.add('allSelected'); all.setAttribute('aria-current', 'true'); }
    box.replaceChildren(all);
    const tree = folderTree;
    if (!tree) return;
    const docs = [...tree.papers, ...tree.books];
    const byId = new Map(docs.map(doc => [doc.id,doc]));
    // 电脑上的文件夹树同时带各级计数：自己的题 + 子文件夹里的题。子树总量为 0
    // 的文件夹（比如只剩空壳的章节）在日常选文件夹时直接藏起来，搜索时才显示。
    const subtreeCount = (raw, depth = 0) => {
      if (!raw || depth > 32) return 0;
      const node = byId.get(raw.id) || raw;
      const own = folderCount(node) || 0;
      const kids = [...(node.children || node.subfolders || []), ...(node.placed_docs || []), ...(node.sections || [])];
      const kidTotal = kids.reduce((sum, child) => sum + (child && child.id !== raw.id ? subtreeCount(child, depth + 1) : 0), 0);
      return Math.max(own, kidTotal);
    };
    function render(parent, raw, ancestors = [], book = null) {
      const node = byId.get(raw.id) || raw;
      if (!term && subtreeCount(raw) === 0) return;
      const path = [...ancestors,node.name].join(' / ');
      const chapter = book ? (book.section ? {...book,sub:node.name} : {...book,section:node.name}) : null;
      const item = {...(chapter || {id:node.node_id?.startsWith('userfolder:') ? node.id : node.node_id}),path};
      const children = [...(node.children || node.subfolders || []),...(node.placed_docs || [])];
      const sections = node.sections || [];
      const count = folderCount(node);
      const row = document.createElement('div');
      row.className = 'folderRow';
      const selected = Boolean(scope && scope.path === path);
      if (selected) row.classList.add('selected');
      const selectFolder = button('',() => chooseFolder(item));
      if (side) selectFolder.prepend(icon(ICON_FOLDER));
      selectFolder.title = term ? path : node.name;
      const name = document.createElement('span');
      name.className = 'fname';
      name.textContent = term ? path : node.name;
      selectFolder.append(name);
      if (count != null) {
        const badge = document.createElement('span');
        badge.className = 'fcount';
        badge.textContent = count + ' 题';
        selectFolder.append(badge);
      }
      selectFolder.setAttribute('aria-label', (term ? path : node.name) + (count == null ? '' : `，${count} 题`));
      if (selected) selectFolder.setAttribute('aria-current', 'true');
      const branch = document.createElement('div');
      branch.className = 'branches';
      branch.hidden = !term;
      if (children.length || sections.length) {
        const toggle = button('›',() => {
          branch.hidden = !branch.hidden;
          toggle.setAttribute('aria-expanded',String(!branch.hidden));
        });
        toggle.setAttribute('aria-label','展开或收起' + node.name);
        toggle.setAttribute('aria-expanded',String(!branch.hidden));
        row.append(toggle);
      }
      row.append(selectFolder);
      if (!term || path.toLowerCase().includes(term)) parent.append(row);
      const next = [...ancestors,node.name];
      if (next.length < 32) {
        children.forEach(child => render(branch,child,next,chapter));
        sections.forEach(section => render(branch,section,next,{id:node.node_id}));
      }
      if (branch.childElementCount) parent.append(branch);
    }
    const recentRow = recent => {
      const row = document.createElement('div');
      row.className = 'folderRow';
      const selected = Boolean(scope && scope.path === recent.path);
      if (selected) row.classList.add('selected');
      const btn = button('', () => chooseFolder(recent));
      if (side) btn.prepend(icon(ICON_RECENT));
      btn.title = recent.path;
      const name = document.createElement('span');
      name.className = 'fname';
      name.textContent = recent.path.split(' / ').pop();
      btn.append(name);
      btn.setAttribute('aria-label', '最近打开：' + recent.path);
      if (selected) btn.setAttribute('aria-current', 'true');
      row.append(btn);
      return row;
    };
    const addSection = (title, key, fill) => {
      const el = document.createElement('section');
      el.className = 'group';
      fill(el);
      if (!el.childElementCount) return;
      const collapsed = !term && collapsedGroups.has(key);
      el.hidden = collapsed;
      const head = document.createElement('h3');
      head.className = 'group-' + key;
      head.setAttribute('role', 'button');
      head.tabIndex = 0;
      head.setAttribute('aria-expanded', String(!collapsed));
      const label = document.createElement('span');
      label.textContent = title;
      const line = document.createElement('span');
      line.className = 'gline';
      const chev = document.createElement('span');
      chev.className = 'gchev';
      chev.setAttribute('aria-hidden', 'true');
      chev.textContent = '▾';
      head.append(label, line, chev);
      const apply = () => {
        const hide = !term && collapsedGroups.has(key);
        el.hidden = hide;
        head.setAttribute('aria-expanded', String(!hide));
      };
      const toggle = () => {
        if (term) return;
        if (collapsedGroups.has(key)) collapsedGroups.delete(key);
        else collapsedGroups.add(key);
        apply();
      };
      head.onclick = toggle;
      head.onkeydown = event => {
        if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); toggle(); }
      };
      box.append(head, el);
    };
    if (side && !term && recentFolders.length) {
      addSection('最近打开', 'recent', el => recentFolders.forEach(item => el.append(recentRow(item))));
    }
    addSection('我的文件夹', 'user', el => [...tree.user_folders, ...tree.root_placed_docs].forEach(node => render(el, node)));
    for (const [key, name] of [['papers','试卷'], ['books','教辅']]) {
      const roots = docs.filter(doc => doc.effective_parent === 'group:' + key && (doc.folder_count || doc.subfolders?.length));
      addSection(name, key, el => [...tree[key+'_group_subfolders'], ...roots].forEach(node => render(el, node)));
    }
    if (box.childElementCount === 1) box.append(term ? '没有匹配的文件夹。' : '电脑上暂无文件夹。');
  }
  function renderFolders() {
    renderFolderTree($('folderList'), $('findFolder').value.trim().toLowerCase());
    renderFolderTree($('sideFolderList'), $('search').value.trim().toLowerCase());
  }
  async function loadFolderTree() {
    folderTree = (await api('/api/library/folders')).tree;
    renderFolders();
    return folderTree;
  }
  $('sideToggle').onclick = () => { document.body.classList.add('side-collapsed'); scheduleCardsLayout(); };
  $('folder').onclick = async () => {
    // 横屏平板左侧已常驻文件夹栏；收起后再点「文件夹」把它展开，手机/竖屏仍开弹层。
    if (!phone && matchMedia('(min-width:900px)').matches) {
      document.body.classList.remove('side-collapsed');
      scheduleCardsLayout();
      if (!folderTree) {
        $('sideFolderList').textContent = '正在读取电脑文件夹…';
        try { await loadFolderTree(); } catch(e) { $('sideFolderList').textContent = e.message; }
      }
      return;
    }
    $('findFolder').value = $('search').value.trim();
    $('folders').showModal();
    $('folderList').textContent = '正在读取电脑文件夹…';
    try { await loadFolderTree(); } catch(e) { $('folderList').textContent = e.message; }
  };
  $('scope').onclick = () => chooseFolder(null);
  $('findFolder').oninput = renderFolders;
  $('folderClose').onclick = () => $('folders').close();

  let installPrompt = null;
  window.addEventListener('beforeinstallprompt', event => {
    event.preventDefault();
    installPrompt = event;
    $('addApp').hidden = false;
  });
  $('install').onclick = () => {
    const apple = /iPhone|iPad|iPod/i.test(navigator.userAgent) ||
      (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    const standalone = navigator.standalone || matchMedia('(display-mode: standalone)').matches;
    $('appHint').textContent = standalone ? '正在以独立窗口运行。' : apple
      ? '用 Safari 打开，点「分享」→「添加到主屏幕」，如有「作为网页 App 打开」请开启。'
      : '在浏览器菜单选择「添加到主屏幕」或「安装应用」。当前局域网地址可能只支持快捷方式，有地址栏时可在这里开启全屏。';
    $('addApp').hidden = !installPrompt || standalone;
    $('fullscreen').hidden = !document.fullscreenEnabled;
    $('fullscreen').textContent = document.fullscreenElement ? '退出全屏' : '全屏显示';
    $('appMenu').showModal();
  };
  $('appClose').onclick = () => $('appMenu').close();
  $('addApp').onclick = async () => {
    if (!installPrompt) return;
    const prompt = installPrompt;
    installPrompt = null;
    $('appMenu').close();
    try { await prompt.prompt(); } catch { say('请用浏览器菜单添加到主屏幕。'); }
  };
  $('fullscreen').onclick = async () => {
    $('appMenu').close();
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await document.documentElement.requestFullscreen();
    } catch { say('浏览器未允许全屏，请用系统菜单添加到桌面。'); }
  };
  let selectedFile = null, sending = false;
  function photoNotice(text,detail = '',retry = false) {
    $('receipt').textContent = text;
    $('filename').textContent = detail;
    $('retryPhoto').hidden = !retry;
    $('another').disabled = $('choosePhoto').disabled = sending;
    if (!$('receive').open) $('receive').showModal();
  }
  function pickPhoto(input) {
    if (sending) return;
    $('appMenu').close();
    $('receive').close();
    if (!access.photoEnabled) {
      photoNotice('电脑还没有允许拍照录题','请在电脑「局域网访问」开启拍照录题，返回后点右上角刷新连接。');
      $('choosePhoto').disabled = $('another').disabled = true;
      return;
    }
    input.value = '';
    input.click();
  }
  async function normalize(file) {
    const img = new Image();
    const url = URL.createObjectURL(file);
    try {
      img.src = url;
      await img.decode();
      const factor = Math.min(1, 3200 / Math.max(img.naturalWidth,img.naturalHeight));
      const output = document.createElement('canvas');
      output.width = Math.max(1,Math.round(img.naturalWidth * factor));
      output.height = Math.max(1,Math.round(img.naturalHeight * factor));
      const brush = output.getContext('2d');
      brush.fillStyle = 'white';
      brush.fillRect(0,0,output.width,output.height);
      brush.drawImage(img,0,0,output.width,output.height);
      const blob = await new Promise(resolve => output.toBlob(resolve,'image/jpeg',0.94));
      if (!blob) throw new Error();
      return blob;
    } catch {
      throw new Error('无法打开照片，请改用 JPEG 或 PNG 图片。');
    } finally { URL.revokeObjectURL(url); }
  }
  async function uploadPhoto(file) {
    if (!file || sending) return;
    selectedFile = file;
    sending = true;
    $('capture').disabled = true;
    photoNotice('正在上传到电脑…','请保持页面打开，等待电脑确认。');
    try {
      const form = new FormData();
      form.append('photo',await normalize(file),'photo.jpg');
      const receipt = await api('/api/lan/photo',form);
      if (!receipt.received) throw new Error('还没有收到电脑确认。');
      selectedFile = null;
      const result = receipt.duplicate ? '电脑已有这张照片，未重复录入' : '已上传到电脑';
      photoNotice(result,receipt.filename + ' · ' + (receipt.archived ? '请在已归档任务中查看' :
        receipt.needs_attention ? '原图已保存，请在电脑端检查' : '请到电脑「录入题目」查看并框题'));
    } catch(e) { photoNotice('未确认上传成功',e.message,true); }
    finally {
      sending = false;
      $('capture').disabled = $('choosePhoto').disabled = $('another').disabled = false;
    }
  }
  $('capture').onclick = $('another').onclick = () => pickPhoto($('cameraFile'));
  $('album').onclick = $('choosePhoto').onclick = () => pickPhoto($('albumFile'));
  $('cameraFile').onchange = $('albumFile').onchange = e => {
    const file = e.target.files[0];
    e.target.value = '';
    void uploadPhoto(file);
  };
  $('dismissPhoto').onclick = () => $('receive').close();
  $('retryPhoto').onclick = () => uploadPhoto(selectedFile);

  // 键盘快捷键：Esc 关详情/退出专注/返回题库，左右方向键切题，空格与 PageUp/PageDown 翻页。
  document.addEventListener('keydown', event => {
    if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
    const el = event.target;
    const tag = el?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el?.isContentEditable) {
      if (event.key === 'Escape') el.blur();
      return;
    }
    if (event.key === 'Escape') {
      if (document.querySelector('dialog[open]')) return; // 浏览器原生关闭对话框；大图会在 close 事件里复位缩放
      if (document.body.classList.contains('board-focus')) { event.preventDefault(); setBoardFocus(false); return; }
      if (page === 'board') { event.preventDefault(); go('library'); }
      return;
    }
    if ($('detail').open && detailQuestion && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
      const index = loadedQuestions.findIndex(q => q.id === detailQuestion.id);
      if (index < 0) return;
      const next = loadedQuestions[index + (event.key === 'ArrowRight' ? 1 : -1)];
      if (next) { event.preventDefault(); openDetail(next); }
      return;
    }
    if (event.key === ' ' || event.key === 'PageDown' || event.key === 'PageUp') {
      if (event.key === ' ' && (tag === 'BUTTON' || tag === 'A' || tag === 'SUMMARY')) return;
      if ($('zoom').open) return;
      const up = event.key === 'PageUp' || event.shiftKey;
      if ($('detail').open) {
        if (event.key === ' ' && tag === 'BUTTON') return;
        event.preventDefault();
        $('detailBody').scrollBy({top:(up ? -1 : 1) * $('detailBody').clientHeight * 0.85, behavior:'smooth'});
        return;
      }
      if (document.querySelector('dialog[open]') || page !== 'library') return;
      event.preventDefault();
      $('library').scrollBy({top:(up ? -1 : 1) * $('library').clientHeight * 0.85, behavior:'smooth'});
    }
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
    scheduleCardsLayout();
    if (!phone) {
      $('sideFolderList').textContent = '正在读取文件夹…';
      void loadFolderTree().catch(e => { $('sideFolderList').textContent = e.message; });
    }
  }
  void start();
})();
