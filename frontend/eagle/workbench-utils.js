    // workbench-utils.js —— 从 eagle/workbench.js 拆出来的纯函数。
    // 只依赖别的函数与浏览器内置对象，不碰脚本顶层的 const/let
    // （classic script 之间那些看不见）。它们仍然是全局函数声明，
    // 页面里的调用点一个字都不用改。

    function syncEagleUiScaleControls(scale) {
      const pct = `${Math.round(scale * 100)}%`;
      const badge = document.getElementById('eagleUiScaleBadge');
      if (badge) badge.textContent = pct;
      const label = document.getElementById('eagleUiScaleMenuLabel');
      if (label) label.textContent = pct;
      const range = document.getElementById('eagleUiScaleRange');
      if (range) range.value = String(Math.round(scale * 100));
    }

    function bumpEagleUiScale(delta, opts) {
      return setEagleUiScale(readEagleUiScale() + Number(delta || 0), opts);
    }

    function readJsonStore(key) {
      try {
        const raw = localStorage.getItem(key);
        const obj = raw ? JSON.parse(raw) : null;
        return obj && typeof obj === 'object' ? obj : {};
      } catch (_) { return {}; }
    }

    function writeJsonStore(key, value) {
      try { localStorage.setItem(key, JSON.stringify(value || {})); } catch (_) {}
    }

    function figureLayoutKey(fig, docId, number) {
      const bbox = Array.isArray(fig && fig.bbox) ? fig.bbox.join(',') : '';
      return `${docId || ''}|${number == null ? '' : number}|${fig && fig.page_idx != null ? fig.page_idx : ''}|${bbox}`;
    }

    function refreshEagleFigureLayouts() {
      try {
        const scroller = document.getElementById('questionListContainer');
        const top = scroller ? scroller.scrollTop : 0;
        // 重建每道题缓存的 q.content（内部会同步失效虚拟列表公式缓存），避免改完配图排布/尺寸/选项列数后回滚旧 DOM。
        if (typeof rebuildAllQuestionContents === 'function') rebuildAllQuestionContents();
        if (typeof renderQuestions === 'function') renderQuestions();
        if (scroller) scroller.scrollTop = top;
      } catch (_) {}
    }

    const EAGLE_RECENT_WINDOW_KEY = 'eagle_recent_window_v1';
    const EAGLE_RECENT_DEFAULT_WINDOW = '30d';
    const EAGLE_RECENT_RETENTION_DAYS = 365;
    const EAGLE_RECENT_DWELL_MS = 3000;
    const EAGLE_RECENT_QUICKLOOK_DWELL_MS = 1200;
    const RECENT_VIEW_OPTIONS = [
      { key: '7d', label: '近 7 天', shortLabel: '近7天', days: 7, mode: 'within', group: 'recent' },
      { key: '30d', label: '近 30 天', shortLabel: '近30天', days: 30, mode: 'within', group: 'recent' },
      { key: '60d', label: '近 60 天', shortLabel: '近60天', days: 60, mode: 'within', group: 'recent' },
      { key: '90d', label: '近 90 天', shortLabel: '近90天', days: 90, mode: 'within', group: 'recent' },
      { key: 'any', label: '全部记录', shortLabel: '全部', days: null, mode: 'any', group: 'recent' },
      { key: 'older_30d', label: '超过 30 天未看', shortLabel: '>30天未看', days: 30, mode: 'older', group: 'older' },
      { key: 'older_60d', label: '超过 60 天未看', shortLabel: '>60天未看', days: 60, mode: 'older', group: 'older' }
    ];

    function parseRecentWindowSpec(raw) {
      const token = String(raw || '').trim().toLowerCase();
      if (!token) return { key: EAGLE_RECENT_DEFAULT_WINDOW, mode: 'within', days: 30 };
      if (token === 'any') return { key: 'any', mode: 'any', days: null };
      const withinMatch = token.match(/^(\d{1,4})d$/);
      if (withinMatch) {
        const days = parseInt(withinMatch[1], 10);
        if (days >= 1 && days <= 3650) return { key: days + 'd', mode: 'within', days };
      }
      const olderMatch = token.match(/^older_(\d{1,4})d$/);
      if (olderMatch) {
        const days = parseInt(olderMatch[1], 10);
        if (days >= 1 && days <= 3650) return { key: 'older_' + days + 'd', mode: 'older', days };
      }
      return { key: EAGLE_RECENT_DEFAULT_WINDOW, mode: 'within', days: 30 };
    }

    function readPreferredRecentWindow() {
      try {
        const saved = localStorage.getItem(EAGLE_RECENT_WINDOW_KEY);
        if (saved) return parseRecentWindowSpec(saved).key;
      } catch (_) {}
      return EAGLE_RECENT_DEFAULT_WINDOW;
    }

    function writePreferredRecentWindow(key) {
      const clean = parseRecentWindowSpec(key).key;
      try {
        localStorage.setItem(EAGLE_RECENT_WINDOW_KEY, clean);
      } catch (_) {}
      return clean;
    }

    function resolveRecentWindowKey(raw) {
      if (raw && String(raw).trim()) return parseRecentWindowSpec(raw).key;
      return readPreferredRecentWindow();
    }

    function recentWindowLabel(raw) {
      const spec = parseRecentWindowSpec(resolveRecentWindowKey(raw));
      const hit = RECENT_VIEW_OPTIONS.find(o => o.key === spec.key);
      if (hit) return hit.label;
      if (spec.mode === 'older' && spec.days) return `超过 ${spec.days} 天未看`;
      if (spec.mode === 'within' && spec.days) return `近 ${spec.days} 天`;
      return '全部记录';
    }

    function recentWindowShortLabel(raw) {
      const spec = parseRecentWindowSpec(resolveRecentWindowKey(raw));
      const hit = RECENT_VIEW_OPTIONS.find(o => o.key === spec.key);
      if (hit) return hit.shortLabel;
      if (spec.mode === 'older' && spec.days) return `>${spec.days}天未看`;
      if (spec.mode === 'within' && spec.days) return `近${spec.days}天`;
      return '全部';
    }

    function buildLocalRecentMap() {
      const map = new Map();
      const list = typeof readRecentQuestions === 'function' ? readRecentQuestions() : [];
      for (let i = 0; i < list.length; i++) {
        const row = list[i];
        if (!row || !row.id) continue;
        const key = String(row.id);
        const ms = Number(row.at) || 0;
        if (ms > (map.get(key) || 0)) map.set(key, ms);
      }
      return map;
    }

    function parseEagleTimestampMs(raw) {
      if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) return raw;
      const text = String(raw || '').trim();
      if (!text) return 0;
      const ymd = text.match(/^(\d{4})-(\d{2})-(\d{2})$/);
      if (ymd) {
        const dt = new Date(Number(ymd[1]), Number(ymd[2]) - 1, Number(ymd[3]), 12, 0, 0, 0);
        const ms = dt.getTime();
        return Number.isFinite(ms) && ms > 0 ? ms : 0;
      }
      const parsed = Date.parse(text);
      return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
    }

    function questionHasOneNoteLink(q) {
      if (!q) return false;
      if (typeof hasQuestionOneNote === 'function') return Boolean(hasQuestionOneNote(q));
      const rec = q.onenote;
      return Boolean(rec && typeof rec === 'object' && (String(rec.page_id || '').trim() || String(rec.url || '').trim()));
    }

    function questionOneNoteActivityMs(q, localMap) {
      if (!questionHasOneNoteLink(q)) return 0;
      const rec = (q && q.onenote && typeof q.onenote === 'object') ? q.onenote : {};
      let maxMs = 0;
      const bump = (raw) => {
        const ms = parseEagleTimestampMs(raw);
        if (ms > maxMs) maxMs = ms;
      };
      bump(rec.last_active_at);
      bump(rec.last_opened_at);
      bump(rec.updated_at);
      if (Array.isArray(rec.attempts)) {
        for (let i = 0; i < rec.attempts.length; i++) {
          const att = rec.attempts[i];
          if (att && typeof att === 'object') bump(att.created_at || att.date);
        }
      }
      if (Array.isArray(rec.practices)) {
        for (let i = 0; i < rec.practices.length; i++) {
          const pr = rec.practices[i];
          if (pr && typeof pr === 'object') bump(pr.last_opened_at || pr.created_at || pr.date);
        }
      }
      if (maxMs > 0) return maxMs;
      return questionLastViewedMs(q, localMap);
    }

    function questionLastViewedMs(q, localMap) {
      if (!q) return 0;
      let dbMs = 0;
      if (typeof q.lastViewedMs === 'number' && Number.isFinite(q.lastViewedMs) && q.lastViewedMs > 0) {
        dbMs = q.lastViewedMs;
      } else if (q.lastViewedAt) {
        const parsed = Date.parse(String(q.lastViewedAt));
        if (Number.isFinite(parsed) && parsed > 0) dbMs = parsed;
      }
      const key = String(q.id || '');
      const localMs = (localMap && key) ? (localMap.get(key) || 0) : 0;
      return Math.max(dbMs, localMs);
    }

    function questionMatchesRecentWindow(q, rawWindow, cache, opts) {
      const onlyOneNote = Boolean((opts && opts.onlyOneNote) || (cache && cache.recentOnlyOneNote));
      const localMap = (cache && cache.recentLocalMap) || buildLocalRecentMap();
      const spec = parseRecentWindowSpec(resolveRecentWindowKey(rawWindow));
      if (onlyOneNote) {
        if (!questionHasOneNoteLink(q)) return false;
        if (spec.mode === 'any') return true;
      }
      const ts = onlyOneNote ? questionOneNoteActivityMs(q, localMap) : questionLastViewedMs(q, localMap);
      if (!ts) return false;
      if (spec.mode === 'any') return true;
      const nowMs = (cache && typeof cache.nowMs === 'number') ? cache.nowMs : Date.now();
      const cutoff = nowMs - spec.days * 86400000;
      if (spec.mode === 'within') return ts >= cutoff;
      if (spec.mode === 'older') return ts < cutoff;
      return true;
    }

    function countRecentViewedQuestions(rawWindow, opts) {
      const list = (typeof questionsData !== 'undefined' && Array.isArray(questionsData)) ? questionsData : [];
      const cache = { recentLocalMap: buildLocalRecentMap(), nowMs: Date.now() };
      const winKey = resolveRecentWindowKey(rawWindow);
      let count = 0;
      for (let i = 0; i < list.length; i++) {
        if (questionMatchesRecentWindow(list[i], winKey, cache, opts)) count += 1;
      }
      return count;
    }

    function recordRecentQuestionsBatch(qids) {
      const ids = Array.from(new Set((Array.isArray(qids) ? qids : []).map(x => String(x || '').trim()))).filter(Boolean);
      if (!ids.length) return;
      const now = Date.now();
      const prevList = typeof readRecentQuestions === 'function' ? readRecentQuestions() : [];
      const prevAtById = new Map(prevList.map(x => [String(x.id), Number(x.at) || 0]));
      const idSet = new Set(ids);
      const nextList = ids.map(id => ({ id, at: now })).concat(prevList.filter(x => !idSet.has(String(x.id))));
      if (typeof writeRecentQuestions === 'function') writeRecentQuestions(nextList);
      const debounceMs = (typeof EAGLE_RECENT_POST_DEBOUNCE_MS === 'number') ? EAGLE_RECENT_POST_DEBOUNCE_MS : 5000;
      const nowIso = new Date(now).toISOString();
      if (typeof questionsData !== 'undefined' && Array.isArray(questionsData)) {
        for (let i = 0; i < questionsData.length; i++) {
          const item = questionsData[i];
          if (!item || !idSet.has(String(item.id))) continue;
          const prevAt = prevAtById.get(String(item.id)) || 0;
          const withinDebounce = prevAt > 0 && (now - prevAt) < debounceMs;
          item.lastViewedAt = nowIso;
          item.lastViewedMs = now;
          if (!withinDebounce || !(Number(item.viewCount) > 0)) {
            item.viewCount = (Number(item.viewCount) || 0) + 1;
          }
        }
      }
      if (typeof updateRecentViewBadges === 'function') updateRecentViewBadges();
      if (typeof persistRecentQuestionViewsBatch === 'function') persistRecentQuestionViewsBatch(ids, now);
    }

    function recordRecentQuestion(qid) {
      const id = String(qid || '');
      if (!id) return;
      const now = Date.now();
      const prevList = readRecentQuestions();
      const prevEntry = prevList.find(x => String(x.id) === id);
      const debounceMs = (typeof EAGLE_RECENT_POST_DEBOUNCE_MS === 'number') ? EAGLE_RECENT_POST_DEBOUNCE_MS : 5000;
      const withinDebounce = Boolean(prevEntry && prevEntry.at && (now - Number(prevEntry.at)) < debounceMs);
      const list = prevList.filter(x => String(x.id) !== id);
      list.unshift({ id, at: now });
      writeRecentQuestions(list);
      if (typeof questionsData !== 'undefined' && Array.isArray(questionsData)) {
        const target = questionsData.find(item => item && String(item.id) === id);
        if (target) {
          target.lastViewedAt = new Date(now).toISOString();
          target.lastViewedMs = now;
          if (!withinDebounce || !(Number(target.viewCount) > 0)) {
            target.viewCount = (Number(target.viewCount) || 0) + 1;
          }
        }
      }
      if (typeof updateRecentViewBadges === 'function') updateRecentViewBadges();
      if (typeof persistRecentQuestionView === 'function') persistRecentQuestionView(id, now);
    }

    function removeRecentQuestionLocal(qid) {
      const id = String(qid || '');
      if (!id) return;
      if (typeof readRecentQuestions === 'function' && typeof writeRecentQuestions === 'function') {
        writeRecentQuestions(readRecentQuestions().filter(x => String(x.id) !== id));
      }
      const clearItem = (item) => {
        if (!item || String(item.id) !== id) return;
        item.lastViewedAt = '';
        item.lastViewedMs = 0;
        item.viewCount = 0;
      };
      if (typeof questionsData !== 'undefined' && Array.isArray(questionsData)) {
        questionsData.forEach(clearItem);
      }
      if (typeof serverSearchItems !== 'undefined' && Array.isArray(serverSearchItems)) {
        serverSearchItems.forEach(clearItem);
      }
      if (typeof updateRecentViewBadges === 'function') updateRecentViewBadges();
    }

    function recentQuestionIdSet(rawWindow) {
      const winKey = rawWindow ? parseRecentWindowSpec(rawWindow).key : 'any';
      const localMap = buildLocalRecentMap();
      const cache = { recentLocalMap: localMap, nowMs: Date.now() };
      const ids = new Set();
      const list = (typeof questionsData !== 'undefined' && Array.isArray(questionsData)) ? questionsData : [];
      for (let i = 0; i < list.length; i++) {
        const q = list[i];
        if (q && questionMatchesRecentWindow(q, winKey, cache)) ids.add(String(q.id));
      }
      localMap.forEach((at, id) => {
        if (questionMatchesRecentWindow({ id, lastViewedMs: at }, winKey, cache)) ids.add(id);
      });
      return ids;
    }

    function isEditableKeyTarget(el) {
      if (!el) return false;
      const tag = (el.tagName || '').toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select') return true;
      if (el.isContentEditable) return true;
      return !!(el.closest && el.closest('input, textarea, select, [contenteditable="true"]'));
    }

    function syncInspectorToggleButton() {
      const pane = document.getElementById('rightInspectorPane');
      const btn = document.getElementById('btnToggleInspector')
        || document.getElementById('btnToggleRightInspectorHead');
      if (!pane || !btn) return;
      const open = pane.classList.contains('force-open')
        ? true
        : !pane.classList.contains('collapsed');
      btn.textContent = open ? '\u203A' : '\u2039';
      btn.title = open ? '收起' : '展开';
      btn.setAttribute('aria-label', btn.title);
    }

    function applyLeftSidebarCollapsed(collapsed) {
      const side = document.getElementById('leftFolderSidebar');
      const reopenBtn = document.getElementById('btnReopenLeftSidebar');
      const collapsedMenuBtn = document.getElementById('btnCollapsedAppMenu');
      const toggleBtn = document.getElementById('btnToggleLeftSidebar');
      if (!side) return;
      side.classList.toggle('collapsed', !!collapsed);
      syncSidebarsCollapsed(!!collapsed);
      [reopenBtn, collapsedMenuBtn].forEach(btn => {
        if (!btn) return;
        if (collapsed) {
          btn.classList.remove('hidden');
          btn.classList.add('inline-flex');
        } else {
          btn.classList.add('hidden');
          btn.classList.remove('inline-flex');
        }
      });
      // 收起后顶栏只留「展开两侧栏」那一个，别并排两个同形图标
      if (toggleBtn) {
        toggleBtn.classList.toggle('hidden', !!collapsed);
        toggleBtn.classList.toggle('inline-flex', !collapsed);
      }
    }

    function closeNarrowRightInspectorOverlay() {
      const pane = document.getElementById('rightInspectorPane');
      if (!pane) return;
      if (!pane.classList.contains('force-open')) return;
      pane.classList.remove('force-open');
      pane.classList.add('collapsed');
      syncInspectorToggleButton();
    }

    function questionPublishedMs(q) {
      const raw = q && (q.publishedAt || q.published_at);
      const ms = Date.parse(raw || '');
      return Number.isFinite(ms) ? ms : 0;
    }

    function collectKatexDeferredContainers(root) {
      const marks = [];
      if (!root || typeof root.querySelectorAll !== 'function') return marks;
      const nodes = root.querySelectorAll('*');
      for (const el of nodes) {
        const cs = getComputedStyle(el);
        if (cs.display !== 'none' && cs.visibility !== 'hidden') continue;
        // 只有真的含公式文本的隐藏容器才值得标记
        if ((el.textContent || '').indexOf('$') === -1) continue;
        marks.push(el);
      }
      return marks;
    }

    function eagleFigureGridHtml(figures, qNum, opts) {
      const list = Array.isArray(figures) ? figures : [];
      if (!list.length) return '';
      const options = (opts && typeof opts === 'object') ? opts : {};
      const multi = options.multi || 'grid';
      const pubId = options.pubId || '';
      const rawFiguresAll = Array.isArray(options.rawFigures) ? options.rawFigures : null;
      const figIndexOf = (f) => (rawFiguresAll ? rawFiguresAll.indexOf(f) : -1);
      const make = (f) => eagleFigureHtml(f, qNum, {
        layout: options.layoutFor ? options.layoutFor(f) : 'auto',
        intentLayout: options.rawLayoutFor ? options.rawLayoutFor(f) : undefined,
        anchored: false,
        figKey: options.figKeyOf ? options.figKeyOf(f) : '',
        docId: options.docId,
        number: options.number,
        pubId,
        figIndex: figIndexOf(f),
      });
      // 环绕模式的图不能待在网格里（grid item 会把 float 压成 none），
      // 单独拿出来右浮在正文旁边。
      const floated = list.filter(f => {
        const layout = options.layoutFor ? options.layoutFor(f) : 'auto';
        return layout === 'float' || layout === 'float-left';
      });
      const rest = list.filter(f => floated.indexOf(f) < 0);
      const floatedHtml = floated.map(f => eagleFigureHtml(f, qNum, {
        layout: (options.layoutFor ? options.layoutFor(f) : 'float') === 'float-left' ? 'float-left' : 'float',
        intentLayout: options.rawLayoutFor ? options.rawLayoutFor(f) : undefined,
        anchored: true, figKey: options.figKeyOf ? options.figKeyOf(f) : '',
        docId: options.docId, number: options.number, pubId, figIndex: figIndexOf(f),
      })).join('');
      if (!rest.length) return floatedHtml;
      if (rest.length === 1) return make(rest[0]) + floatedHtml;
      if (multi === 'stack') {
        return `<div class="eagle-q-figure-stack">${rest.map(make).join('')}</div>` + floatedHtml;
      }
      if (rest.some(f => f && typeof f.row_group === 'string' && f.row_group.trim())) {
        const blocks = [];
        let idx = 0;
        while (idx < rest.length) {
          const tag = rest[idx] && typeof rest[idx].row_group === 'string' ? rest[idx].row_group.trim() : '';
          let end = idx + 1;
          if (tag) {
            while (end < rest.length && typeof rest[end]?.row_group === 'string' && rest[end].row_group.trim() === tag) end += 1;
          }
          if (tag && end - idx >= 2) {
            const slice = rest.slice(idx, end);
            const cols = slice.map(f => {
              const b = Array.isArray(f.bbox) && f.bbox.length === 4 ? (Number(f.bbox[2]) - Number(f.bbox[0])) : 0;
              return `minmax(0, ${(Number.isFinite(b) && b > 0 ? b : 1).toFixed(2)}fr)`;
            }).join(' ');
            blocks.push(`<div class="eagle-q-figure-row" style="grid-template-columns:${cols}">${slice.map(make).join('')}</div>`);
            idx = end;
          } else {
            blocks.push(make(rest[idx]));
            idx += 1;
          }
        }
        return blocks.join('') + floatedHtml;
      }
      return `<div class="eagle-q-figure-grid">${rest.map(make).join('')}</div>` + floatedHtml;
    }

    function eagleMathSpans(text) {
      const re = /(\$\$[\s\S]*?\$\$|\\\[[\s\S]*?\\\]|(?<!\\)\$[^$\n]+\$|\\\([^\n]*?\\\)|\\begin\{(array|cases|rcases|aligned|align\*?|alignedat|gather\*?|gathered|matrix|pmatrix|bmatrix|Bmatrix|vmatrix|Vmatrix|smallmatrix|split|multline\*?)\}[\s\S]*?\\end\{\2\})/g;
      const spans = [];
      let m;
      while ((m = re.exec(text)) !== null) {
        const bare = Boolean(m[2]);
        const multi = m[0].includes('\n') && (m[0].startsWith('$$') || m[0].startsWith('\\['));
        if (!bare && !multi) continue;
        spans.push([m.index, m.index + m[0].length]);
      }
      return spans;
    }

    function eagleFigureAnchors(text, figures) {
      const src = String(text || '');
      const spans = eagleMathSpans(src);
      const hits = [];
      for (const f of (Array.isArray(figures) ? figures : [])) {
        if (!f) continue;
        const anchor = f.anchor ? String(f.anchor) : '';
        if (!anchor) continue;
        const at = src.indexOf(anchor);
        if (at < 0) continue;
        if (src.indexOf(anchor, at + 1) >= 0) continue;
        const end = at + anchor.length;
        if (spans.some(span => end > span[0] && end < span[1])) continue;
        hits.push({ f: f, at: at, end: end });
      }
      hits.sort((a, b) => a.at - b.at);
      const kept = [];
      let guard = -1;
      for (const hit of hits) {
        const sameAnchor = kept.length && kept[kept.length - 1].at === hit.at && kept[kept.length - 1].end === hit.end;
        if (hit.at >= guard || sameAnchor) { kept.push(hit); guard = hit.end; }
      }
      return kept;
    }

    function estimateDifficultyStars(ctx) {
      const typeWeight = { single_choice: 0, multiple_choice: 1, fill_blank: 1, true_false: -1, free_response: 2 };
      let pts = typeWeight[ctx.questionType] || 0;
      const score = Number(ctx.score || 0);
      if (score >= 12) pts += 2; else if (score >= 10) pts += 1;
      const len = Number(ctx.stemLength || 0);
      if (len > 220) pts += 2; else if (len > 110) pts += 1;
      if (Number(ctx.figureCount || 0) > 0) pts += 1;
      if (Number(ctx.subCount || 0) > 1) pts += 1;
      if (Number(ctx.analysisLength || 0) > 400) pts += 1;
      if (pts <= -1) return 1;
      if (pts <= 0) return 2;
      if (pts <= 2) return 3;
      if (pts <= 3) return 4;
      return 5;
    }

    async function loadEagleAppVersion() {
      try {
        const resp = await fetch('/api/status', { cache: 'no-store' });
        if (!resp.ok) return;
        const payload = await resp.json();
        const ver = payload && payload.app_version ? String(payload.app_version).trim() : '';
        if (!ver) return;
        const menuPill = document.getElementById('eagleMenuVersionPill');
        if (menuPill) {
          menuPill.textContent = `v${ver}`;
          menuPill.classList.remove('hidden');
        }
        void noticeOfficialUpdate();
      } catch {
        // 离线或独立静态预览场景下静默略过，不影响工作台加载
      }
    }

    function updateDismissKey(latest) {
      return `tiyouju-update-dismissed:${String(latest || '').trim()}`;
    }

    function isUpdateDismissed(latest) {
      if (!latest) return false;
      try {
        return sessionStorage.getItem(updateDismissKey(latest)) === '1';
      } catch {
        return false;
      }
    }

    function dismissUpdatePopup(latest) {
      if (!latest) return;
      try {
        sessionStorage.setItem(updateDismissKey(latest), '1');
      } catch (_) {}
    }

    function syncEagleUpdateProgressUI(progress) {
      getEagleUpdateController().sync(progress);
    }

    function setEagleUpdatePopupStatus(text, isError = false) {
      const statusEl = document.getElementById('eagleUpdatePopupStatus');
      if (!statusEl) return;
      statusEl.textContent = text || '';
      statusEl.classList.toggle('hidden', !text);
      statusEl.classList.toggle('is-error', Boolean(isError));
    }

    async function triggerOfficialUpdateInstall() {
      await getEagleUpdateController().action();
    }

    function showEagleUpdatePopup(data) {
      const popup = document.getElementById('eagleUpdatePopup');
      if (!popup || !data || !data.update_available) return;
      bindEagleUpdatePopupControls();
      const titleEl = document.getElementById('eagleUpdatePopupTitle');
      const subEl = document.getElementById('eagleUpdatePopupSub');
      const listEl = document.getElementById('eagleUpdatePopupHighlights');
      if (titleEl) titleEl.textContent = `v${data.latest}`;
      if (subEl) subEl.textContent = `当前版本 v${data.current} → 官网最新版 v${data.latest}`;
      if (listEl) {
        listEl.textContent = '';
        const items = Array.isArray(data.highlights) && data.highlights.length
          ? data.highlights.slice(0, 3)
          : [];
        items.forEach((item) => {
          const li = document.createElement('li');
          li.textContent = String(item);
          listEl.appendChild(li);
        });
        listEl.classList.toggle('hidden', items.length === 0);
      }
      getEagleUpdateController().updateLatest(data);
      popup.classList.remove('hidden');
    }

    async function noticeOfficialUpdate() {
      void getEagleUpdateController().refresh().catch(() => {});
      try {
        const resp = await fetch('/api/update/check?auto=1', {
          method: 'POST',
          headers: { 'X-QB-Request': '1' }
        });
        if (!resp.ok) return;
        const data = await resp.json();
        applyOfficialUpdateState(data, { allowPopup: true });
      } catch (_) {}
    }

    function ensureEagleHoverTipEl() {
      let tip = document.getElementById('eagleHoverTip');
      if (tip) return tip;
      tip = document.createElement('div');
      tip.id = 'eagleHoverTip';
      tip.setAttribute('role', 'tooltip');
      tip.innerHTML = '<div class="eagle-hover-tip-arrow" aria-hidden="true"></div><strong class="eagle-hover-tip-title"></strong><div class="eagle-hover-tip-body"></div>';
      document.body.appendChild(tip);
      return tip;
    }

    function restoreNativeTitleFromTip(el) {
      if (!el || !el.getAttribute) return;
      const native = el.getAttribute('data-tip-native');
      if (native == null) return;
      el.setAttribute('title', native);
      el.removeAttribute('data-tip-native');
    }

    function setEagleTip(el, titleOrOpts, bodyMaybe) {
      if (!el) return;
      let title = '';
      let body = '';
      let whenTruncated = false;
      if (titleOrOpts && typeof titleOrOpts === 'object') {
        title = String(titleOrOpts.title || '').trim();
        body = String(titleOrOpts.body || '').trim();
        whenTruncated = Boolean(titleOrOpts.whenTruncated);
      } else {
        title = String(titleOrOpts || '').trim();
        body = String(bodyMaybe || '').trim();
      }
      if (title) el.setAttribute('data-tip-title', title);
      else el.removeAttribute('data-tip-title');
      if (body) el.setAttribute('data-tip-body', body);
      else el.removeAttribute('data-tip-body');
      if (whenTruncated) el.setAttribute('data-tip-when-truncated', '1');
      else el.removeAttribute('data-tip-when-truncated');
      el.removeAttribute('title');
    }

    // text-overflow: ellipsis 时 scrollWidth 靠不住：Chromium 把被裁掉的尾巴
    // 一起算进省略号里，文字明明只多出来 1px，scrollWidth 却可能等于 clientWidth，
    // 于是「明明有省略号」被判成「没被挡住」，气泡就不弹了（2026-12-01 用户报的）。
    // 可靠的问法是量文字自己的排版宽度：Range 的 rect 是未裁剪的真实宽度，
    // 而且和 getBoundingClientRect() 共用同一套缩放后坐标，界面缩放（zoom）不会串味。
    function isEagleTextClipped(el) {
      if (!el || el.nodeType !== 1) return false;
      if (el.clientWidth <= 0 || el.clientHeight <= 0) return false;
      let cs = null;
      try { cs = window.getComputedStyle(el); } catch (_) { return false; }
      if (!cs || cs.textOverflow !== 'ellipsis') return false;
      let range = null;
      try {
        range = document.createRange();
        range.selectNodeContents(el);
      } catch (_) { return false; }
      const textRect = range.getBoundingClientRect();
      const boxRect = el.getBoundingClientRect();
      if (!textRect || !boxRect || !(textRect.width > 0)) return false;
      // overflow 裁在 padding box 上，所以拿 padding box 的宽度去比。
      const borderLeft = parseFloat(cs.borderLeftWidth) || 0;
      const borderRight = parseFloat(cs.borderRightWidth) || 0;
      const paddingBox = boxRect.width - borderLeft - borderRight;
      return textRect.width > paddingBox + 0.5;
    }

    function isEagleTipHostTruncated(host) {
      if (!host) return false;
      const nodes = [host];
      try {
        host.querySelectorAll('.truncate').forEach((el) => nodes.push(el));
      } catch (_) {}
      for (let i = 0; i < nodes.length; i += 1) {
        const el = nodes[i];
        if (!el || el.nodeType !== 1) continue;
        if (isEagleTextClipped(el)) return true;
        if (el.scrollWidth > el.clientWidth + 1) return true;
        if (el.scrollHeight > el.clientHeight + 1) return true;
      }
      return false;
    }

    function shouldSkipRedundantNativeTip(anchor, text) {
      if (!anchor || !text) return false;
      if (anchor.getAttribute('data-no-tip') === '1' || (anchor.closest && anchor.closest('[data-no-tip="1"]'))) {
        return true;
      }
      if (anchor.getAttribute('data-tip-when-truncated') === '1') {
        return !isEagleTipHostTruncated(anchor);
      }
      const visible = String(anchor.textContent || '').replace(/\s+/g, ' ').trim();
      const tipText = String(text || '').replace(/\s+/g, ' ').trim();
      if (!visible || !tipText) return false;
      // 通用符号（关闭 × / + / − / 排序箭头）含义自明，不从原生 title 冒泡抢戏。
      if (/^[×✕✖+−\-▸▾▴▾↑↓]$/.test(visible)) {
        return true;
      }
      // 可见文字已经等于提示文案（或仅附带括号/冒号补充说明）且并未截断 → 不必再弹。
      if (!isEagleTipHostTruncated(anchor) && (
        tipText === visible
        || tipText.startsWith(visible + '（')
        || tipText.startsWith(visible + ' (')
        || tipText.startsWith(visible + ' ·')
        || tipText.startsWith(visible + '：')
        || tipText.startsWith(visible + ':')
      )) {
        return true;
      }
      return false;
    }

    function findEagleTipHost(node) {
      if (!node || !node.closest) return null;
      const dataHost = node.closest('[data-tip-title], [data-tip-body]');
      if (dataHost) return dataHost;
      const titleHost = node.closest('[title], [data-tip-native]');
      if (!titleHost) return null;
      if (titleHost.matches('input, textarea, select, option')) return null;
      const text = (titleHost.getAttribute('data-tip-native') || titleHost.getAttribute('title') || '').trim();
      if (!text) return null;
      return titleHost;
    }

    function getHeartIconSvg(isFilled, cls = 'w-3.5 h-3.5') {
      if (isFilled) {
        return `<svg class="${cls} text-rose-500 inline-block shrink-0" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z"/></svg>`;
      }
      return `<svg class="${cls} inline-block shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z"/></svg>`;
    }

    function getCleanInlineStem(raw, fallback) {
      if (!raw) return (fallback || '题目内容');
      const s = String(raw)
        .replace(/\$\$([\s\S]*?)\$\$/g, '$$$1$$')
        .replace(/\\\[([\s\S]*?)\\\]/g, '$$$1$$')
        .replace(/\\\(([\s\S]*?)\\\)/g, '$$$1$$')
        .replace(/[\r\n]+/g, ' ')
        .trim();
      return escapeHtml(s);
    }

    function inlineStemPreview(q) {
      if (q && q.isSourceImage) {
        const n = Array.isArray(q.questionImages) ? q.questionImages.length : 0;
        return n > 0 ? `原图题 · 原卷裁片 ${n} 段` : '原图题 · 原卷裁片';
      }
      return getCleanInlineStem(q ? q.rawStem : '');
    }

    function questionIdentity(q) {
      const locator = typeof window !== 'undefined' ? window.QBQuestionLocator : null;
      if (locator && typeof locator.identityOf === 'function') {
        const text = String(locator.identityOf(q) || '').trim();
        if (text) return text;
      }
      // 模块没加载时的兜底：宁可退回裸题号，也不能白屏。
      const number = q && q.number;
      return (number !== undefined && number !== null && number !== '') ? `第 ${number} 题` : '栏目题';
    }

    function questionPosition(q) {
      const locator = typeof window !== 'undefined' ? window.QBQuestionLocator : null;
      if (locator && typeof locator.positionOf === 'function') {
        return String(locator.positionOf(q) || '').trim();
      }
      return '';
    }

    function extractQuestionYear(item, content, originSource) {
      const candidates = [
        originSource,
        content && content.origin,
        item && item.origin,
        item && item.source_filename,
        content && content.source_filename,
        content && content.section
      ];
      for (const raw of candidates) {
        const text = String(raw || '');
        if (!text) continue;
        const m = text.match(/(?:^|[^0-9])(199\d|20[0-3]\d)(?:[^0-9]|$)/);
        if (m) {
          const parsed = Number(m[1]);
          if (Number.isInteger(parsed) && parsed >= 1990 && parsed <= 2039) return parsed;
        }
      }
      return 0;
    }

    async function openOneNoteAttempt(qid, objectId = '') {
      return openOneNotePage(qid, objectId);
    }

    function jumpFromTimelineToQuestion(qid, alsoOpenOneNote, objectId = '', practicePageId = '') {
      if (!qid) return;
      applyFolderNode('all');
      if (typeof locateQuestionById === 'function') {
        locateQuestionById(qid);
      }
      if (alsoOpenOneNote) {
        void openOneNotePage(qid, objectId || '', practicePageId || '');
      }
    }

    function syncCommPubPriceState() {
      const origEl = document.getElementById('commPubOriginality');
      const priceEl = document.getElementById('commPubPrice');
      const incOrigEl = document.getElementById('commPubIncludeOriginals');
      if (!origEl || !priceEl) return;
      const canPrice = origEl.value === 'original' && !(incOrigEl && incOrigEl.checked);
      priceEl.disabled = !canPrice;
      if (!canPrice) priceEl.value = '0';
    }

    function setCommPublishStatus(msg, kind = 'info') {
      const statusEl = document.getElementById('commPubStatusLine');
      if (!statusEl) return;
      if (!msg) {
        statusEl.className = 'hidden rounded-lg px-3 py-2 text-xs';
        statusEl.textContent = '';
        return;
      }
      statusEl.textContent = msg;
      statusEl.className = kind === 'error'
        ? 'rounded-lg px-3 py-2 text-xs bg-rose-50 text-rose-700 border border-rose-200'
        : (kind === 'success'
          ? 'rounded-lg px-3 py-2 text-xs bg-emerald-50 text-emerald-700 border border-emerald-200'
          : 'rounded-lg px-3 py-2 text-xs bg-slate-100 text-slate-700 border border-slate-200');
    }

    function dismissCommunityUploadClosePrompt() {
      document.getElementById('commUploadClosePrompt')?.classList.add('hidden');
    }

    function continueCommunityUploadInBackground() {
      dismissCommunityUploadClosePrompt();
      closeCommunityPublishModal(true);
      renderCommunityUploadIndicators();
      showToast('已转入后台继续打包上传，可在顶部或左下角查看进度', 'info');
    }

    async function cancelActiveFloatCommunityUpload() {
      const running = activeRunningCommTask();
      if (!running) return;
      await cancelCommunityUploadTask(running.task_id);
      showToast(`已取消上传「${running.title || '题包'}」`, 'info');
    }

    function openCommunityUploadCenter() {
      const modal = document.getElementById('communityUploadCenterModal');
      if (!modal) return;
      modal.classList.remove('hidden');
      renderCommunityUploadCenterBody();
      void pollCommunityUploadTasks(true);
    }

    function closeCommunityUploadCenter() {
      document.getElementById('communityUploadCenterModal')?.classList.add('hidden');
    }

    function openEaglePreferencesModal(initialTab = 'general') {
      const modal = document.getElementById('eaglePreferencesModal');
      if (!modal) return;
      modal.classList.remove('hidden');
      switchEaglePrefTab(initialTab || 'general');
    }

    function closeEaglePreferencesModal() {
      window.APISettings?.hideSecrets?.();
      const modal = document.getElementById('eaglePreferencesModal');
      if (modal) modal.classList.add('hidden');
    }

    function refreshOneNoteFilterAndCounts() {
      applyFilters({ preserveQuestionPosition: true });
      renderFolderTree();
      renderRightInspector();
    }

    function filterEagleContextMenu(rawKw) {
      const menuEl = document.getElementById('eagleContextMenu');
      if (!menuEl) return;
      const kw = String(rawKw || '').trim().toLowerCase();
      menuEl.querySelectorAll('[data-ctx-item]').forEach(el => {
        // 飞出触发条本身不按字面隐藏；看子项有没有命中。
        if (el.classList.contains('eagle-menu-flyout-trigger')) return;
        const txt = (el.innerText || el.textContent || '').toLowerCase();
        if (!kw || txt.includes(kw)) el.classList.remove('hidden');
        else el.classList.add('hidden');
      });
      menuEl.querySelectorAll('[data-ctx-flyout]').forEach(host => {
        const items = Array.from(host.querySelectorAll('.eagle-menu-flyout [data-ctx-item]'));
        const any = !kw || items.some(el => !el.classList.contains('hidden'));
        host.classList.toggle('hidden', !any);
        const flyout = host.querySelector('.eagle-menu-flyout');
        if (flyout) flyout.classList.toggle('force-open', Boolean(kw) && any);
      });
      menuEl.querySelectorAll('[data-ctx-sep]').forEach(el => {
        if (kw) el.classList.add('hidden');
        else el.classList.remove('hidden');
      });
    }

    async function copyTagNameToClipboard(name) {
      hideEagleContextMenu();
      const text = String(name || '').trim();
      if (!text) return;
      try {
        if (navigator.clipboard && navigator.clipboard.writeText) {
          await navigator.clipboard.writeText(text);
        }
        showToast(`已复制标签「${text}」`, 'success');
      } catch (err) {
        showToast('复制标签名失败：' + (err?.message || err), 'error');
      }
    }

    function handleQuestionListBlankContextMenu(e) {
      if (!e) return;
      if (e.target && e.target.closest && e.target.closest('[id^="qcard_"]')) return;
      e.preventDefault();
      e.stopPropagation();
      const menuEl = document.getElementById('eagleContextMenu');
      if (!menuEl) return;
      menuEl.innerHTML = `
        <div class="px-3 py-1.5 text-[11px] font-bold text-slate-700 border-b border-slate-100 bg-slate-50/80 rounded-t-lg">列表</div>
        <div class="p-1 space-y-0.5">
          ${questionSortMenuBlock()}
        </div>
      `;
      positionEagleContextMenu(menuEl, e, 240, 220);
    }

    function getVisibleViewportHeight(vpH) {
      let visibleVpH = vpH;
      try {
        const availH = Number(window.screen && window.screen.availHeight);
        const availTop = Number((window.screen && window.screen.availTop) || 0);
        const screenY = Number(window.screenY);
        const outerH = Number(window.outerHeight);
        if (
          Number.isFinite(availH) &&
          availH > 200 &&
          Number.isFinite(screenY) &&
          Number.isFinite(outerH) &&
          outerH >= vpH
        ) {
          const chromeTop = Math.max(0, outerH - vpH - 8);
          const vpTopOnScreen = screenY + chromeTop;
          const workBottom = availTop + availH;
          const workLimit = workBottom - vpTopOnScreen;
          if (Number.isFinite(workLimit) && workLimit >= 180) {
            visibleVpH = Math.min(vpH, workLimit);
          }
        }
      } catch (_) {}
      return visibleVpH;
    }

    async function syncEagleFullscreenLabel() {
      const labelEl = document.getElementById('eagleMenuFullscreenLabel');
      if (!labelEl) return;
      let full = Boolean(document.fullscreenElement);
      try {
        if (window.pywebview?.api?.is_fullscreen) {
          full = Boolean(await window.pywebview.api.is_fullscreen());
        }
      } catch (_) {}
      labelEl.textContent = full ? '退出全屏' : '全屏显示';
    }

    async function toggleAppFullscreen() {
      let full = false;
      try {
        if (window.pywebview?.api?.toggle_fullscreen) {
          full = Boolean(await window.pywebview.api.toggle_fullscreen());
          await syncEagleFullscreenLabel();
          showToast(full ? '已进入全屏，再按 F11 退出' : '已退出全屏');
          return full;
        }
        if (document.fullscreenElement) {
          await document.exitFullscreen();
          full = false;
        } else if (document.documentElement?.requestFullscreen) {
          await document.documentElement.requestFullscreen();
          full = true;
        }
        await syncEagleFullscreenLabel();
        showToast(full ? '已进入全屏，再按 F11 退出' : '已退出全屏');
      } catch (_) {
        showToast('请按 F11 切换全屏显示');
      }
      return full;
    }

    // 全屏时窗口会临时置顶盖住任务栏；打开 OneNote 前先让出前台，
    // 否则 OneNote 窗口会被全屏的题有据压在后面。切回题有据后看门狗会重新置顶。
    function releaseAppTopmostForExternalApp() {
      try {
        if (window.pywebview?.api?.allow_other_app_foreground) {
          void window.pywebview.api.allow_other_app_foreground();
        }
      } catch (_) {}
    }

    function toggleEagleAppMainMenu(e) {
      if (e) {
        e.preventDefault();
        e.stopPropagation();
      }
      hideEagleContextMenu();
      if (typeof hideEagleHoverTip === 'function') hideEagleHoverTip();
      const menu = document.getElementById('eagleAppMainMenu');
      if (!menu) return;
      const willOpen = menu.classList.contains('hidden');
      if (willOpen) {
        updateEagleAppMainMenuCounts();
        void syncEagleFullscreenLabel();
        const anchor = (e && e.currentTarget) || document.getElementById('btnEagleAppMenu');
        menu.classList.remove('hidden');
        positionEagleAppMainMenu(anchor);
      } else {
        menu.classList.add('hidden');
      }
    }

    function hideEagleAppMainMenu() {
      document.getElementById('eagleAppMainMenu')?.classList.add('hidden');
    }

    function getQuestionDisplayName(qOrId) {
      const qid = (qOrId && typeof qOrId === 'object') ? qOrId.id : qOrId;
      if (!qid) return '';
      return String(getQuestionAnnotation(qid).name || '').trim();
    }

    function updateInspectorUrlActions() {
      const urlEl = document.getElementById('inspectorUrlInput');
      const actEl = document.getElementById('inspectorUrlActions');
      if (!urlEl || !actEl) return;
      const val = String(urlEl.value || '').trim();
      if (val) actEl.classList.remove('hidden');
      else actEl.classList.add('hidden');
    }

    function isInspectorUrlFullySelected(el) {
      if (!el) return false;
      const len = String(el.value || '').length;
      return len > 0 && el.selectionStart === 0 && el.selectionEnd === len;
    }

    function handleInspectorUrlMouseDown(event) {
      const el = event && event.currentTarget;
      if (!el) return;
      if (document.activeElement === el && isInspectorUrlFullySelected(el)) {
        el.dataset.skipSelectAll = '1';
      } else {
        delete el.dataset.skipSelectAll;
      }
    }

    function handleInspectorUrlFocus(event) {
      const el = event && event.target;
      if (!el) return;
      if (el.dataset.skipSelectAll === '1') {
        delete el.dataset.skipSelectAll;
        return;
      }
      const selectNow = () => {
        try { el.select(); } catch (_) {}
      };
      requestAnimationFrame(selectNow);
      // Chrome 会在 focus 后的 mouseup 里把全选冲掉，拦一次即可。
      const onUp = (ev) => {
        ev.preventDefault();
        el.removeEventListener('mouseup', onUp);
      };
      el.addEventListener('mouseup', onUp);
    }

    function normalizeHttpUrl(rawUrl) {
      const trimmed = String(rawUrl || '').trim();
      if (!trimmed) return '';
      if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed)) return trimmed;
      return 'https://' + trimmed;
    }

    function isBookNaturalSortDefault(targetNodeId) {
      if (!targetNodeId) return false;
      const id = String(targetNodeId);
      if (!id.startsWith('book:') && !id.startsWith('bookchap:')) return false;
      if (getExplicitFolderSortMode(id)) return false;
      if (id.startsWith('bookchap:')) {
        const parts = id.split(':');
        if (parts[1] && getExplicitFolderSortMode('book:' + parts[1])) return false;
      }
      return true;
    }

    function eagleMenuFlyout({ icon, title, current, itemsHtml }) {
      // 全站右键共用：主菜单只留一行，选项悬停再飞出。图标内联以兼容单函数测试沙箱。
      const svgBase = '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">';
      const svgMap = {
        more: svgBase + '<circle cx="3.5" cy="8" r="1" fill="currentColor" stroke="none"/><circle cx="8" cy="8" r="1" fill="currentColor" stroke="none"/><circle cx="12.5" cy="8" r="1" fill="currentColor" stroke="none"/></svg>',
        filter: svgBase + '<path d="M2.5 3.5h11l-4 4.8v4.2l-3-1.5V8.3l-4-4.8z"/></svg>',
        sort: svgBase + '<path d="M5 3v10M3 10.5L5 12.5l2-2M11 13V3M9 5.5L11 3.5l2 2"/></svg>',
        tag: svgBase + '<path d="M2.5 8V3.5a1 1 0 0 1 1-1H8l5.5 5.5-5 5L2.5 8z"/><circle cx="5.5" cy="5.5" r=".8"/></svg>',
        folder: svgBase + '<path d="M2.5 4.5a1 1 0 0 1 1-1h3l1.5 1.5h4.5a1 1 0 0 1 1 1v5.5a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1v-7z"/></svg>',
        manage: svgBase + '<circle cx="8" cy="8" r="2.2"/><path d="M8 2.2v1.6M8 12.2v1.6M2.2 8h1.6M12.2 8h1.6M3.9 3.9l1.1 1.1M11 11l1.1 1.1M12.1 3.9L11 5M5 11l-1.1 1.1"/></svg>',
        link: svgBase + '<path d="M6.5 9.5l3-3"/><path d="M5.2 10.8a2.5 2.5 0 0 1 0-3.5l1.5-1.5a2.5 2.5 0 0 1 3.5 0"/><path d="M10.8 5.2a2.5 2.5 0 0 1 0 3.5l-1.5 1.5a2.5 2.5 0 0 1-3.5 0"/></svg>'
      };
      svgMap['⋯'] = svgMap.more;
      svgMap['🔍'] = svgMap.filter;
      svgMap['↕️'] = svgMap.sort;
      svgMap['🏷️'] = svgMap.tag;
      svgMap['📁'] = svgMap.folder;
      svgMap['⚙️'] = svgMap.manage;
      svgMap['🔗'] = svgMap.link;
      const iconHtml = icon ? `<span class="eagle-ctx-icon shrink-0">${svgMap[icon] || icon}</span>` : '';
      return (
        '<div class="eagle-menu-flyout-host" data-ctx-flyout="1" onmouseenter="orientEagleMenuFlyout(this)">' +
          '<div class="eagle-menu-flyout-trigger eagle-ctx-item" tabindex="0" data-ctx-item="1">' +
            '<div class="flex items-center gap-2 min-w-0">' +
              iconHtml +
              `<span class="truncate">${escapeHtml(title || '')}</span>` +
            '</div>' +
            '<span class="flex items-center gap-1 shrink-0 text-[10px] text-slate-400">' +
              (current ? `<span class="max-w-[7.5rem] truncate">${escapeHtml(current)}</span>` : '') +
              '<span aria-hidden="true">\u25B8</span>' +
            '</span>' +
          '</div>' +
          `<div class="eagle-menu-flyout space-y-0.5">${itemsHtml || ''}</div>` +
        '</div>'
      );
    }

    function orientEagleMenuFlyout(host) {
      const flyout = host && host.querySelector('.eagle-menu-flyout');
      if (!flyout) return;
      flyout.classList.remove('open-left');
      const rect = host.getBoundingClientRect();
      const scale = typeof getEagleViewportZoomScale === 'function' ? getEagleViewportZoomScale(host) : 1;
      const need = (flyout.offsetWidth || 240) * scale;
      if (rect.right + need > window.innerWidth - 8) {
        flyout.classList.add('open-left');
      }
    }

    function handlePaperSectionContextMenu(e) {
      openEagleContextMenu(e, 'header');
    }

    function handlePaperListContainerContextMenu(e) {
      if (e.target.closest('.paper-item')) return;
      openEagleContextMenu(e, 'container');
    }

    function handlePaperItemContextMenu(e, paperId) {
      openEagleContextMenu(e, 'item', paperId);
    }

    function setPaperSortModeLegacy(mode) {
      setPaperSortMode(mode);
    }

    function showToast(message, type = 'info', action = null) {
      let toastBox = document.getElementById('eagleToast');
      if (!toastBox) {
        toastBox = document.createElement('div');
        toastBox.id = 'eagleToast';
        toastBox.className = 'fixed bottom-5 right-5 z-[10008] transition-all duration-300 transform translate-y-2 opacity-0 pointer-events-none';
        document.body.appendChild(toastBox);
      }

      const bgClass = type === 'error'
        ? 'bg-rose-600 text-white'
        : (type === 'success' ? 'bg-slate-900 text-emerald-400 ring-1 ring-emerald-500/30' : 'bg-slate-800 text-white');
      const icon = type === 'error' ? '!' : (type === 'success' ? '✓' : 'i');
      const batchBar = document.getElementById('batchActionBar');
      toastBox.classList.toggle('is-lifted', Boolean(batchBar && !batchBar.classList.contains('hidden')));

      toastBox.innerHTML = `
        <div class="tug-toast-card flex items-center gap-2.5 px-3.5 py-2 rounded-xl shadow-xl text-xs font-medium ${bgClass}" data-toast-type="${escapeHtml(type)}">
          <span class="tug-toast-badge" aria-hidden="true">${icon}</span>
          <span role="status">${escapeHtml(message)}</span>
        </div>
      `;
      if (action) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'pointer-events-auto shrink-0 rounded px-2 py-1 bg-white text-slate-900 font-semibold';
        button.textContent = action.label;
        button.addEventListener('click', () => {
          clearTimeout(toastBox._timer);
          toastBox.replaceChildren();
          action.run();
        });
        toastBox.firstElementChild.append(button);
      }

      toastBox.classList.remove('translate-y-2', 'opacity-0');
      toastBox.classList.add('translate-y-0', 'opacity-100');

      clearTimeout(toastBox._timer);
      toastBox._timer = setTimeout(() => {
        toastBox.classList.remove('translate-y-0', 'opacity-100');
        toastBox.classList.add('translate-y-2', 'opacity-0');
        if (action) toastBox.replaceChildren();
      }, action ? 12000 : (type === 'error' ? 8000 : 2400));
    }

    /**
     * 判断试题是否已关联 OneNote 笔记
     * 后端存的字段是下划线（url / page_id / title），旧数据与测试数据可能是驼峰，两种都要认。
     * 只要有 page_id 也算已关联 —— 否则在拿不到深度链接时会被误判成"未关联"，
     * 一点进去就重新建页，把 OneNote 里手写的内容覆盖掉。
     * @param {Object} q 试题对象
     * @returns {boolean} 是否存在有效的 OneNote 关联
     */
    function hasQuestionOneNote(q) {
      if (!q || !q.onenote || typeof q.onenote !== 'object') return false;
      return !!(q.onenote.url || q.onenote.page_id || q.onenote.pageId || q.onenote.pageTitle);
    }

    function getQuestionShortId(q) {
      if (!q) return '';
      if (q.shortId) return String(q.shortId);
      const hex = String(q.id || '').replace(/-/g, '').toLowerCase();
      return hex ? `Q-${hex.slice(0, 8)}` : '';
    }

    function resetInspectorLocatorCopyButton(btnEl) {
      const btn = (btnEl && typeof btnEl.classList === 'object')
        ? btnEl
        : (typeof document !== 'undefined' ? document.getElementById('btnCopyInspectorLocator') : null);
      if (!btn) return;
      if (btn._copiedTimer) {
        clearTimeout(btn._copiedTimer);
        btn._copiedTimer = null;
      }
      if (btn.dataset && btn.dataset.defaultHtml) {
        btn.innerHTML = btn.dataset.defaultHtml;
      }
      btn.classList.remove('is-copied');
      btn.closest?.('#inspectorLocatorRow')?.classList.remove('is-copied');
      btn.setAttribute('aria-label', '复制题目定位码');
      btn.setAttribute('title', '复制题目定位码');
    }

    function markInspectorLocatorCopied(btnEl) {
      const btn = (btnEl && typeof btnEl.classList === 'object')
        ? btnEl
        : (typeof document !== 'undefined' ? document.getElementById('btnCopyInspectorLocator') : null);
      if (!btn) return;
      if (btn.dataset && !btn.dataset.defaultHtml) {
        btn.dataset.defaultHtml = btn.innerHTML;
      }
      if (btn._copiedTimer) {
        clearTimeout(btn._copiedTimer);
      }
      btn.classList.add('is-copied');
      btn.closest?.('#inspectorLocatorRow')?.classList.add('is-copied');
      btn.innerHTML = '<svg class="w-3.5 h-3.5 shrink-0" viewBox="0 0 16 16" fill="none" aria-hidden="true"><circle cx="8" cy="8" r="7" fill="#10b981"/><path d="M5 8.2l2.1 2.1 4-4.4" stroke="#ffffff" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg><span class="text-[11px] font-semibold leading-none">已复制</span>';
      btn.setAttribute('aria-label', '已复制题目定位码');
      btn.setAttribute('title', '已复制定位码');
      btn._copiedTimer = setTimeout(() => {
        resetInspectorLocatorCopyButton(btn);
      }, 1800);
    }

    function isQuestionUsedWithinDays(q, days) {
      if (!q || !q.usageCount) return false;
      if (!days || days === 'all') return true;
      const numDays = Number(days);
      if (!Number.isFinite(numDays) || numDays <= 0) return true;
      const ts = Date.parse(q.lastUsedAt || '');
      if (!Number.isFinite(ts)) return false;
      return (Date.now() - ts) <= (numDays * 86400000);
    }

    function openUsageHistoryModal() {
      const modal = document.getElementById('usageHistoryModal');
      if (!modal) return;
      modal.classList.remove('hidden');
      loadUsageHistoryList();
    }

    function closeUsageHistoryModal() {
      const modal = document.getElementById('usageHistoryModal');
      if (modal) modal.classList.add('hidden');
    }

    function questionTagMatchesAge(tagObj, preset, nowMs = Date.now()) {
      const p = String(preset || '').trim();
      if (!p) return true;
      const ms = Date.parse(String((tagObj && tagObj.createdAt) || ''));
      if (!Number.isFinite(ms)) return false;
      const ageMs = nowMs - ms;
      const dayMs = 86400000;
      if (p === 'within_7d') return ageMs <= 7 * dayMs;
      if (p === 'within_30d') return ageMs <= 30 * dayMs;
      if (p === 'older_30d') return ageMs >= 30 * dayMs;
      if (p === 'older_90d') return ageMs >= 90 * dayMs;
      if (p === 'older_180d') return ageMs >= 180 * dayMs;
      if (p === 'older_365d') return ageMs >= 365 * dayMs;
      return true;
    }

    function questionMatchesTagAgePreset(q, spec, nowMs = Date.now()) {
      const s = spec || {};
      const preset = String(s.tagAgePreset || '').trim();
      if (!preset) return true;
      const sel = Array.isArray(s.selectedTagIds) ? s.selectedTagIds : [];
      const targets = questionTargetTagsForSpec(q, s);
      if (!targets.length) return false;
      if (sel.length && (s.tagLogic || 'and') === 'and') {
        const byId = new Map(targets.map(t => [String(t.id), t]));
        return sel.every(id => {
          const t = byId.get(String(id));
          return t && questionTagMatchesAge(t, preset, nowMs);
        });
      }
      return targets.some(t => questionTagMatchesAge(t, preset, nowMs));
    }

    function tagSuggestionAgeMs(suggestion) {
      if (!suggestion) return 0;
      const createdAt = Date.parse(suggestion.created_at || '') || 0;
      const updatedAt = Date.parse(suggestion.updated_at || '') || createdAt;
      const anchor = suggestion.status === 'running' ? updatedAt : createdAt;
      if (!anchor) return 0;
      return Math.max(0, Date.now() - anchor);
    }

    function aiBoxSpinner(text) {
      return `
        <div class="p-3.5 bg-emerald-50/60 rounded-lg border border-emerald-200 text-xs text-emerald-900 flex items-center gap-2">
          <svg class="animate-spin h-4 w-4 text-emerald-600 shrink-0" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24">
            <circle class="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" stroke-width="4"></circle>
            <path class="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
          </svg>
          <span>${escapeHtml(text)}</span>
        </div>
      `;
    }

    function aiBoxError(text) {
      return `
        <div class="p-3.5 bg-rose-50 rounded-lg border border-rose-200 text-xs text-rose-800">
          <div class="font-semibold mb-1">AI 没有生成成功</div>
          <div>${escapeHtml(text)}</div>
        </div>
      `;
    }

    function applyAnswerJobResult(q, jobs) {
      if (!q || !Array.isArray(jobs)) return false;
      const done = jobs.filter(j => j && j.kind === 'answer' && j.status === 'done' && j.result);
      if (!done.length) return false;
      // 取最新一条
      done.sort((a, b) => (String(b.updated_at || b.id)).localeCompare(String(a.updated_at || a.id)));
      const res = done[0].result;
      const answer = typeof res.answer === 'string' ? res.answer : '';
      const analysis = typeof res.analysis === 'string' ? res.analysis : '';
      if (!answer && !analysis) return false;
      q.aiAnswer = {
        answer,
        analysis,
        engine: res.engine || res.model || 'AI',
        fingerprint: res.fingerprint || ''
      };
      q.hasAnswer = Boolean(answer) || q.hasAnswer;
      q.hasAnalysis = Boolean(analysis) || q.hasAnalysis;
      return true;
    }

    function applyAiPayloadToQuestion(q, item) {
      if (!q || !item) return;
      const solution = item.solution || null;
      if (Object.prototype.hasOwnProperty.call(item, 'solution')) {
        q.savedSolution = solution;
        if (solution && (solution.answer || solution.analysis || (Array.isArray(solution.figures) && solution.figures.length))) {
          q.hasAnswer = Boolean(solution.answer) || q.hasAnswer;
          q.hasAnalysis = Boolean(solution.analysis) || q.hasAnalysis;
        }
      }
      const ai = item.ai_answer || (item.extras && item.extras.ai_answer) || null;
      if (ai && (ai.analysis || ai.answer)) {
        q.aiAnswer = ai;
        q.hasAnalysis = Boolean(ai.analysis) || q.hasAnalysis;
        q.hasAnswer = Boolean(ai.answer) || q.hasAnswer;
      } else if (!q.aiAnswer && solution && (solution.analysis || solution.answer)) {
        // 正式解析里若没有 AI 标记，只能算「人工/原卷解析」，
        // 绝不能冒充 AI 初稿 —— 否则「AI 初稿对照」框里显示的是人写的东西。
        q.aiAnswer = {
          answer: solution.answer || '',
          analysis: solution.analysis || '',
          engine: solution.engine || '人工解析',
          manual: true
        };
        q.hasAnalysis = true;
        q.hasAnswer = true;
      }
      if (item.tag_suggestion) {
        q.tagSuggestion = item.tag_suggestion;
        q.aiSuggestedTags = buildPendingTagSuggestions(item.tag_suggestion, q.tags);
      }
      if (typeof item.tag_revision === 'number') q.tagRevision = item.tag_revision;
    }

    function pickReadyAnswerProvider(cfg) {
      const keys = (cfg && cfg.keys) || {};
      const order = ['minimax', 'modelscope', 'siliconflow', 'opencode_go', 'deepseek', 'nvidia', 'zhipu', 'openrouter', 'gemini', 'doubao', 'custom'];
      for (const k of order) {
        if (keys[k] && keys[k].configured) return k;
      }
      return '';
    }

    function extractQuestionRegions(q, pageIdx) {
      if (!q) return [];
      const content = q.content || {};
      const rawText = Array.isArray(q.regions) ? q.regions : (Array.isArray(content.sources) ? content.sources : []);
      const rawFigures = Array.isArray(q.figures) ? q.figures : (Array.isArray(q.rawFigures) ? q.rawFigures : (Array.isArray(content.figures) ? content.figures : []));

      const texts = rawText
        .filter(r => r && r.type !== 'image' && (pageIdx === undefined || r.page_idx === pageIdx))
        .map(r => ({ ...r, kind: 'text' }));

      const figures = rawFigures
        .flatMap(f => [f, ...(Array.isArray(f.parts) ? f.parts : [])])
        .filter(f => f && (pageIdx === undefined || f.page_idx === pageIdx))
        .map(f => ({ ...f, kind: 'figure' }));

      return [...texts, ...figures].filter(r => 
        Number.isInteger(r.page_idx) && r.page_idx >= 0 &&
        Array.isArray(r.bbox) && r.bbox.length === 4 &&
        r.bbox.every(Number.isFinite) &&
        r.bbox[0] >= 0 && r.bbox[1] >= 0 && r.bbox[2] <= 1000 && r.bbox[3] <= 1000 &&
        r.bbox[2] > r.bbox[0] && r.bbox[3] > r.bbox[1]
      );
    }

    function createSourceBoxElement(bbox, kind) {
      const el = document.createElement('div');
      el.className = `source-box ${kind}`;
      el.style.left = `${bbox[0] / 10}%`;
      el.style.top = `${bbox[1] / 10}%`;
      el.style.width = `${(bbox[2] - bbox[0]) / 10}%`;
      el.style.height = `${(bbox[3] - bbox[1]) / 10}%`;

      const badge = document.createElement('span');
      badge.className = 'source-box-badge';
      badge.textContent = kind === 'text' ? '题干文字' : '题目配图';
      el.appendChild(badge);
      return el;
    }

    function eventToOpNormalizedPoint(e) {
      const overlay = document.getElementById('opCropOverlay');
      if (!overlay) return null;
      const rect = overlay.getBoundingClientRect();
      if (!rect.width || !rect.height) return null;
      const nx = Math.max(0, Math.min(1000, ((e.clientX - rect.left) / rect.width) * 1000));
      const ny = Math.max(0, Math.min(1000, ((e.clientY - rect.top) / rect.height) * 1000));
      return [Math.round(nx * 10) / 10, Math.round(ny * 10) / 10];
    }

    function fitOpWindow() {
      const viewport = document.getElementById('opViewport');
      const img = document.getElementById('opPaperImg');
      if (!viewport || !img || !img.naturalWidth) return;
      const vw = viewport.clientWidth - 48;
      const vh = viewport.clientHeight - 48;
      const ratio = Math.min(vw / 1000, vh / ((img.naturalHeight / img.naturalWidth) * 1000 || 1400));
      const fitZoom = Math.min(1.0, Math.max(0.25, Math.floor(ratio * 100) / 100));
      zoomOp(fitZoom);
      viewport.scrollTo({ top: 0, left: 0, behavior: 'smooth' });
    }

    function closeQuickLookModal() {
      if (typeof cancelQuickLookRecentDwell === 'function') cancelQuickLookRecentDwell();
      const modal = document.getElementById('quickLookModal');
      if (!modal) return;
      modal.classList.add('hidden');
      clearQuickLookChromeHideTimer();
      // 清掉淡出态：否则下次打开时若指针仍在弹窗外，会带着栏已经藏起的残态
      modal.classList.remove('is-idle');
    }

    function syncQuickLookStemFrame() {
      const panel = document.querySelector('#quickLookModal .ql-panel');
      const gap = document.getElementById('qlStemGap');
      const stem = document.querySelector('#quickLookModal .ql-stem');
      if (!panel || !gap || !stem) return;
      const modal = document.getElementById('quickLookModal');
      if (modal && modal.id === 'quickLookModal' && modal.classList && modal.classList.contains('hidden')) return;

      const panelRect = panel.getBoundingClientRect();
      let gapRect = gap.getBoundingClientRect();
      if (!gapRect || gapRect.width <= 0) return;

      // 在界面缩放（html.style.zoom）或入场缩放动画（tugModalPop）期间，
      // getBoundingClientRect() 返回视口像素（已乘缩放比），而 style.top/left/width/clipPath
      // 与 offsetHeight 均处于元素自身的 CSS 布局坐标系，须按实测比例换算，避免放缩错位或裁切。
      const rawScaleX = (panel.offsetWidth > 0 && panelRect.width > 0) ? (panelRect.width / panel.offsetWidth) : 1;
      const rawScaleY = (panel.offsetHeight > 0 && panelRect.height > 0) ? (panelRect.height / panel.offsetHeight) : rawScaleX;
      const scaleX = (Number.isFinite(rawScaleX) && rawScaleX > 0.1) ? rawScaleX : 1;
      const scaleY = (Number.isFinite(rawScaleY) && rawScaleY > 0.1) ? rawScaleY : 1;

      // 先定宽度再量高度：文字折行与浮图高度依赖宽度，顺序反了会把旧宽度下的高度错写进占位槽。
      let targetWidth = gapRect.width / scaleX;
      stem.style.width = targetWidth + 'px';
      let height = stem.offsetHeight;
      if (height) gap.style.height = height + 'px';

      // 写入占位槽高度后，#qlReadingPane 可能出现或消失纵向滚动条，导致占位槽宽度变化 ~15px；
      // 二次校验一次即可稳定收敛，避免右侧留缝或文字折行高度偏差。
      const refreshedPanelRect = panel.getBoundingClientRect();
      gapRect = gap.getBoundingClientRect();
      if (gapRect && gapRect.width > 0) {
        const nextWidth = gapRect.width / scaleX;
        if (Math.abs(nextWidth - targetWidth) > 0.5) {
          targetWidth = nextWidth;
          stem.style.width = targetWidth + 'px';
          height = stem.offsetHeight;
          if (height) {
            gap.style.height = height + 'px';
            gapRect = gap.getBoundingClientRect();
          }
        }
      }

      const activePanelRect = (refreshedPanelRect && refreshedPanelRect.top !== undefined) ? refreshedPanelRect : panelRect;
      const borderLeft = Number(panel.clientLeft) || 0;
      const borderTop = Number(panel.clientTop) || 0;
      stem.style.top = ((gapRect.top - activePanelRect.top) / scaleY - borderTop) + 'px';
      stem.style.left = ((gapRect.left - activePanelRect.left) / scaleX - borderLeft) + 'px';

      // 题卡浮在淡出外壳之外，但滚动时仍须被阅读区裁剪，不能覆盖顶栏/底栏按钮。
      const pane = document.getElementById('qlReadingPane');
      if (pane) {
        const paneRect = pane.getBoundingClientRect();
        const stemRect = stem.getBoundingClientRect();
        const top = Math.max(0, (paneRect.top - stemRect.top) / scaleY);
        const bottom = Math.max(0, (stemRect.bottom - paneRect.bottom) / scaleY);
        stem.style.clipPath = `inset(${top}px 0px ${bottom}px 0px)`;
      }
    }

    function installQuickLookStemFrame() {
      const pane = document.getElementById('qlReadingPane');
      const stem = document.querySelector('#quickLookModal .ql-stem');
      const panel = document.querySelector('#quickLookModal .ql-panel');
      const gap = document.getElementById('qlStemGap');
      if (!pane || !stem || pane.dataset.qlStemFrame === '1') return;
      pane.dataset.qlStemFrame = '1';
      pane.addEventListener('scroll', syncQuickLookStemFrame, { passive: true });
      // 独立题卡浮在 .ql-shell 之外，鼠标停在题干上滚动滚轮时事件不会进入 #qlReadingPane，
      // 必须主动将滚轮纵向/横向位移转发到阅读区并同步题卡位置与裁切。
      stem.addEventListener('wheel', (e) => {
        if (e.ctrlKey || e.metaKey) return;
        const unit = e.deltaMode === 1 ? 16 : (e.deltaMode === 2 ? (pane.clientHeight || 400) : 1);
        const dy = (e.deltaY || 0) * unit;
        const dx = (e.deltaX || 0) * unit;
        if (Math.abs(dx) > Math.abs(dy) && e.target && typeof e.target.closest === 'function') {
          const hScroller = e.target.closest('.katex-display, .qb-table-wrap, .qb-math-display-group');
          if (hScroller && hScroller.scrollWidth > hScroller.clientWidth) return;
        }
        if (dy !== 0 && pane.scrollHeight > pane.clientHeight + 1) {
          const maxScroll = Math.max(0, pane.scrollHeight - pane.clientHeight);
          const nextTop = Math.max(0, Math.min(maxScroll, pane.scrollTop + dy));
          if (Math.abs(nextTop - pane.scrollTop) > 0.1) {
            pane.scrollTop = nextTop;
            syncQuickLookStemFrame();
          }
          e.preventDefault();
        }
      }, { passive: false });
      if (panel) {
        panel.addEventListener('animationend', syncQuickLookStemFrame);
      }
      if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
        window.addEventListener('resize', syncQuickLookStemFrame, { passive: true });
      }
      if (typeof window !== 'undefined' && window.ResizeObserver) {
        const observer = new ResizeObserver(syncQuickLookStemFrame);
        observer.observe(stem);
        observer.observe(pane);
        if (gap) observer.observe(gap);
        const titleRow = pane.querySelector('.ql-chrome');
        if (titleRow) observer.observe(titleRow);
      }
    }

    function openSolutionEditorForId(qid, options = {}) {
      if (!qid) return;
      if (typeof window.openSolutionEditor === 'function') {
        if (typeof markQuestionIntentionallyViewed === 'function') markQuestionIntentionallyViewed(qid);
        else if (typeof recordRecentQuestion === 'function') recordRecentQuestion(qid);
        window.openSolutionEditor([qid], {
          focusField: options.focusField || 'answer',
          returnTo: options.returnTo || ''
        });
      } else {
        showToast('统一编辑工作台脚本尚未就绪，请稍后再试', 'error');
      }
    }

    function readTypeScoresFromUi() {
      const defaults = (window.ExamExport && window.ExamExport.DEFAULT_TYPE_SCORES) || {
        single_choice: 5,
        multiple_choice: 6,
        fill_blank: 5,
        true_false: 2,
        free_response: 12,
        other: 5
      };
      const out = {};
      Object.keys(defaults).forEach(k => {
        const el = document.getElementById(`typeScore_${k}`);
        const num = Number(el && el.value);
        out[k] = (Number.isFinite(num) && num >= 0 && num <= 200) ? num : defaults[k];
      });
      return out;
    }

    function syncExportPaperLabels() {
      const spec = document.getElementById('exportPaperSpec')?.value || 'a4';
      const isA3 = spec === 'a3_2col';
      const pdfBtnLbl = document.getElementById('exportPdfBtnLabel');
      const statusLine = document.getElementById('exportStatusLine');
      if (pdfBtnLbl) pdfBtnLbl.textContent = isA3 ? '导出 PDF（A3 双栏）' : '导出 PDF（A4）';
      if (statusLine && !statusLine.dataset.customStatus) {
        statusLine.textContent = isA3
          ? '排版与内容由题库正式排版引擎完成：A3 横向双栏（可配正反镜像密封线），Word 与 PDF 三端一致。'
          : '排版与内容由题库正式排版引擎完成：Word 可继续编辑，PDF 为 A4 分页文件。';
      }
    }

    function onScoringToggleChanged() {
      updateScoringUiSummary();
      renderBasketModalList();
      onExportOptionsChanged();
    }

    function onTypeScoreInputChanged() {
      updateScoringUiSummary();
      renderBasketModalList();
      onExportOptionsChanged();
    }

    function openBasketExportModal() {
      const modal = document.getElementById('basketExportModal');
      if (!modal) return;

      syncExportPaperLabels();
      updateScoringUiSummary();
      renderBasketModalList();
      updateBasketBadges();
      switchComposePanel('questions');
      modal.classList.remove('hidden');
      // 打开就是组卷工作台：右侧实时预览立刻按试题篮排一遍（题目原文与 iframe 并行加载）。
      if (typeof openComposeWorkspacePreview === 'function') void openComposeWorkspacePreview();
    }

    function closeBasketExportModal() {
      const modal = document.getElementById('basketExportModal');
      if (modal) modal.classList.add('hidden');
    }

    // 旧预览弹窗已并入组卷工作台；保留空实现给旧的 Esc / 调用点兜底。
    function closeBasketPreviewModal() {}

    // 左侧面板切换：题目清单 / 排版设置（右边预览始终在）。
    function switchComposePanel(panel) {
      const showSettings = panel === 'settings';
      const questionsTab = document.getElementById('composeTabQuestions');
      const settingsTab = document.getElementById('composeTabSettings');
      const questionsPane = document.getElementById('composePanelQuestions');
      const settingsPane = document.getElementById('composePanelSettings');
      [[questionsTab, !showSettings], [settingsTab, showSettings]].forEach(([tab, active]) => {
        if (!tab) return;
        tab.classList.toggle('is-active', active);
        tab.setAttribute('aria-selected', active ? 'true' : 'false');
      });
      if (questionsPane) questionsPane.classList.toggle('hidden', showSettings);
      if (settingsPane) settingsPane.classList.toggle('hidden', !showSettings);
    }

    function setPreviewStatus(text, tone) {
      const badge = document.getElementById('previewStatusBadge');
      const line = document.getElementById('previewStatusLine');
      if (badge) {
        badge.textContent = text;
        badge.className = 'cwe-badge ' + (tone === 'error'
          ? 'bg-rose-100 text-rose-700'
          : tone === 'ok' ? 'bg-emerald-100 text-emerald-700'
          : tone === 'warn' ? 'bg-amber-100 text-amber-800'
          : 'bg-slate-100 text-slate-600');
      }
      // 预览区上方那行：只有出错时把错误原因钉在那里，恢复正常就还原成提示语。
      if (line) {
        if (tone === 'error') {
          line.textContent = text;
          line.className = 'pvm-status-line text-rose-600 font-medium';
        } else {
          line.textContent = '右边实时预览：看到的分页就是导出的分页。每题右上角「调整」只影响这次组卷。';
          line.className = 'pvm-status-line';
        }
      }
    }

    function refreshBasketPreview() {
      setPreviewStatus('正在重新排版…', '');
      if (typeof refreshComposePreview === 'function') void refreshComposePreview();
    }

    function switchExportGroupMode(mode) {
      const sel = document.getElementById('exportGroupMode');
      if (!sel) return;
      sel.value = mode === 'basket_order' ? 'basket_order' : 'by_type';
      onExportOptionsChanged();
      renderBasketModalList();
    }

    function setExportStatus(text, tone = '') {
      const el = document.getElementById('exportStatusLine');
      if (el) {
        el.innerText = text;
        el.className = 'text-[11px] leading-relaxed ' + (tone === 'error'
          ? 'text-rose-600'
          : tone === 'ok' ? 'text-emerald-700' : 'text-slate-500');
      }
      // 导出结果只写在顶栏状态条里；预览区上方那行留给排版状态，别被导出回执盖掉。
    }

    function setExportBusy(busy) {
      ['exportPdfBtn', 'exportWordBtn', 'exportSplitBtn'].forEach(id => {
        const btn = document.getElementById(id);
        if (btn) {
          btn.disabled = Boolean(busy);
          if (busy) btn.setAttribute('aria-busy', 'true');
          else btn.removeAttribute('aria-busy');
        }
      });
      // 导出中：触发按钮置灰、菜单不再展开，避免重复点击。
      const menu = document.getElementById('exportMenu');
      const trigger = document.getElementById('exportMenuTrigger');
      if (menu) {
        if (busy) menu.setAttribute('data-busy', '1');
        else menu.removeAttribute('data-busy');
      }
      if (trigger) trigger.disabled = Boolean(busy);
    }

    // ── 导出中的显眼提示 ────────────────────────────────────────────────
    // 以前点「导出 PDF」只有顶栏底下那行 11px 小字在变，一跑十几秒看着像卡死。
    // 现在：右侧预览盖一层毛玻璃进度卡（标题 + 当前步骤 + 转圈），顶栏 PDF 按钮改成
    // 「正在导出…」，并且每秒报一次已用时间——超过 3 秒补一句「没有卡住」。
    let exportProgressTimer = 0;
    let exportProgressStart = 0;
    let exportProgressSticky = '';
    function exportFormatLabel(format) {
      return format === 'docx' ? 'Word' : format === 'split' ? '题目卷与答案卷' : 'PDF';
    }
    function restoreExportPdfBtnLabel() {
      const spec = document.getElementById('exportPaperSpec')?.value || 'a4';
      const pdfBtnLbl = document.getElementById('exportPdfBtnLabel');
      if (pdfBtnLbl) pdfBtnLbl.textContent = spec === 'a3_2col' ? '导出 PDF（A3 双栏）' : '导出 PDF（A4）';
    }
    function setExportProgressDetail(text) {
      const line = document.getElementById('composeExportDetail');
      if (line && text) line.textContent = text;
    }
    function setExportProgress(active, format, detail) {
      const modal = document.getElementById('basketExportModal');
      const overlay = document.getElementById('composeExportOverlay');
      const title = document.getElementById('composeExportTitle');
      const line = document.getElementById('composeExportDetail');
      if (active) {
        exportProgressStart = Date.now();
        exportProgressSticky = '';
        if (modal) modal.classList.add('cwe-exporting');
        if (overlay) {
          overlay.classList.remove('hidden');
          overlay.dataset.format = format || 'pdf';
        }
        if (title) title.textContent = `正在导出 ${exportFormatLabel(format)}…`;
        if (line) line.textContent = detail || '正在按右侧预览的排版生成文件，请稍候';
        const pdfBtnLbl = document.getElementById('exportPdfBtnLabel');
        if (pdfBtnLbl) pdfBtnLbl.textContent = '正在导出…';
        clearInterval(exportProgressTimer);
        exportProgressTimer = window.setInterval(() => {
          const activeOverlay = document.getElementById('composeExportOverlay');
          const detailLine = document.getElementById('composeExportDetail');
          if (!detailLine || !activeOverlay || activeOverlay.classList.contains('hidden')) return;
          if (exportProgressSticky) return;
          const sec = Math.round((Date.now() - exportProgressStart) / 1000);
          if (sec >= 25) detailLine.textContent = `已用 ${sec} 秒，还在生成（题多、配图多时 PDF 会比较慢）…`;
          else if (sec >= 3) detailLine.textContent = `已用 ${sec} 秒，正在生成文件（公式与图片要逐页渲染，请稍候，没有卡住）`;
        }, 1000);
      } else {
        clearInterval(exportProgressTimer);
        exportProgressTimer = 0;
        if (modal) modal.classList.remove('cwe-exporting');
        if (overlay) overlay.classList.add('hidden');
        const pdfBtn = document.getElementById('exportPdfBtn');
        if (pdfBtn) pdfBtn.removeAttribute('aria-busy');
        restoreExportPdfBtnLabel();
      }
    }

    function convertQuestionDataToExportItem(q, idx) {
      return {
        id: String(q.id),
        number: q.questionNumber || (idx + 1),
        question_type: q.questionTypeCode || 'single_choice',
        score: q.score || (q.difficultyStars >= 4 ? 12 : 5),
        source_filename: q.source || '',
        origin: q.source || '',
        content: {
          stem: q.rawStem || (typeof q.content === 'string' ? q.content.replace(/<[^>]+>/g, '') : ''),
          options: q.rawOptions || {},
          answer: q.rawAnswer || (q.aiAnswer ? q.aiAnswer.answer : '') || '',
          analysis: q.rawAnalysis || (q.aiAnswer ? q.aiAnswer.analysis : '') || '',
          figures: q.figures || q.rawFigures || [],
          section: q.section || ''
        },
        ai_answer: q.aiAnswer || null
      };
    }

    function openNativeLibraryBasket() {
      // 旧「正式题库」页已下线，题库工作台就是本页面；
      // 试题篮由本页的 basketExportModal 承载，不再跳去别处。
      showToast('试题篮就在本页面，点顶部「试题篮」即可查看与导出', 'info');
    }

    function replaceSetQuestionId(targetSet, oldId, newId) {
      if (!targetSet || !targetSet.has(oldId)) return;
      targetSet.delete(oldId);
      targetSet.add(newId);
    }

    function savedEagleFieldsLabel(fields) {
      const labels = {
        stem: '题干', question_type: '题型', body_mode: '题面形式', regions: '原卷范围',
        figures: '配图', answer: '答案', analysis: '解析', solution_figures: '解析配图'
      };
      return Object.keys(fields).map(key => labels[key] || `选项 ${key}`).join('、');
    }

    function paintEagleSavedFields(container, fields) {
      const marks = [];
      const formulas = value => (window.QBRender?.typesetSegments?.(String(value || '')) || [])
        .filter(part => part.type === 'math' && !part.auto).map(part => part.latex);
      const normalize = value => String(value || '').replace(/\s/g, '');
      for (const [key, change] of Object.entries(fields)) {
        const target = ['answer', 'analysis', 'solution_figures'].includes(key)
          ? container.querySelector('[data-eagle-saved-solution], [id^="analysis_box_"]')
          : container.querySelector(`[data-eagle-saved-field="${key}"], [data-qb-field="${key}"]`);
        if (!target) continue;
        const oldFormulas = formulas(change.before);
        const newFormulas = formulas(change.after).filter(latex => !oldFormulas.includes(latex));
        const formulaNodes = newFormulas.length === 1
          ? Array.from(target.querySelectorAll('.katex')).filter(el =>
            normalize(el.querySelector('annotation[encoding="application/x-tex"]')?.textContent) === normalize(newFormulas[0]))
          : [];
        const mark = formulaNodes.length === 1 ? formulaNodes[0] : target;
        mark.classList.add('eagle-recent-edit');
        marks.push(mark);
      }
      if (!marks.length) container.classList.add('eagle-recent-edit');
      return marks[0] || container;
    }

    function openEditQuestionModal(qid) {
      openSolutionEditorForId(qid, { focusField: 'stem' });
    }

    function closeEditQuestionModal() {
      if (typeof window.closeSolutionEditor === 'function') window.closeSolutionEditor();
    }

    function openShortcutsModal() {
      document.getElementById('shortcutsModal')?.classList.remove('hidden');
    }

    function closeShortcutsModal() {
      document.getElementById('shortcutsModal')?.classList.add('hidden');
    }

    function openEagleHelpModal() {
      document.getElementById('eagleHelpModal')?.classList.remove('hidden');
    }

    function closeEagleHelpModal() {
      document.getElementById('eagleHelpModal')?.classList.add('hidden');
    }

    function openDedupCenterModal(initialTab = 'duplicates') {
      const modal = document.getElementById('dedupCenterModal');
      if (!modal) return;
      modal.classList.remove('hidden');
      const body = document.getElementById('dedupCenterBody');
      if (body) body.scrollTop = 0;
      switchDedupTab(initialTab || 'duplicates', false);
      loadDedupScanData();
    }

    function closeDedupCenterModal() {
      document.getElementById('dedupCenterModal')?.classList.add('hidden');
    }

    function alignQuestionCard(card) {
      const scroller = document.getElementById('questionListContainer');
      if (!scroller || !card || !scroller.contains(card)) return;
      const delta = card.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
      scroller.scrollTop += delta - 8;
    }

    // 难度评分以前只写 localStorage（qb-difficulty-overrides），换浏览器、清缓存、
    // 换电脑、还原备份就全丢。现在它住在题库快照的 difficulty_stars 字段上，
    // 这里不再保留本机镜像 —— 两个真相源迟早对不上（issue #106）。

    function hoverInspectorDifficultyStars(hoverStar) {
      const starEl = document.getElementById('metaDifficultyStars');
      if (!starEl) return;
      const buttons = starEl.querySelectorAll('.star-clickable');
      buttons.forEach(btn => {
        const val = parseInt(btn.dataset.star, 10);
        if (val <= hoverStar) {
          btn.classList.add('text-amber-500', 'font-bold');
          btn.classList.remove('text-slate-300');
        } else {
          btn.classList.remove('text-amber-500', 'font-bold');
          btn.classList.add('text-slate-300');
        }
      });
    }

    function renderQuestionCardTagsHtml(q) {
      if (!q || !Array.isArray(q.tags) || !q.tags.length) return '';
      const colorMap = {
        emerald: 'bg-emerald-50 text-emerald-700 border-emerald-200/80',
        blue: 'bg-blue-50 text-blue-700 border-blue-200/80',
        purple: 'bg-purple-50 text-purple-700 border-purple-200/80',
        amber: 'bg-amber-50 text-amber-700 border-amber-200/80',
        slate: 'bg-slate-100 text-slate-600 border-slate-200/80'
      };
      return q.tags.map(t => {
        const tagName = typeof t === 'string' ? t : (t.name || '');
        const tagId = (typeof t === 'object' && t && t.id) ? String(t.id) : '';
        const tagColor = (typeof t === 'object' && t && t.color) ? t.color : 'slate';
        const badgeCls = colorMap[tagColor] || colorMap.slate;
        const ctxAttr = tagId
          ? ` onclick="onQuestionTagClick(event, '${escapeInlineJsArg(tagId)}')" oncontextmenu="openQuestionTagContextMenu(event, '${escapeInlineJsArg(q.id)}', '${escapeInlineJsArg(tagId)}')"`
          : '';
        return `
          <span${ctxAttr} class="eagle-q-tag px-2 py-0.5 rounded text-[11px] font-medium border ${badgeCls}">
            ${escapeHtml(tagName)}
          </span>
        `;
      }).join('');
    }

    /**
     * 就地刷新单张题卡的标签胶囊，避免给单题加减标签时销毁并重绘整页题卡与 KaTeX 公式。
     * @returns {boolean} 是否成功就地更新（未命中 DOM 时返回 false，交由调用方按需回退）
     */
    function updateQuestionCardTagsDisplay(q) {
      if (!q || !q.id || typeof document === 'undefined') return false;
      const cardEl = document.getElementById(`qcard_${q.id}`);
      if (!cardEl) return false;
      // 紧凑单行模式本身不展示底部标签行，无需重绘列表
      if (cardEl.classList && cardEl.classList.contains('compact-row')) return true;
      const row = cardEl.querySelector('[data-q-tags-row]');
      if (!row) return false;
      row.innerHTML = renderQuestionCardTagsHtml(q);
      return true;
    }

    function updateQuestionCardDifficultyDisplay(q) {
      const cardEl = document.getElementById(`qcard_${q.id}`);
      if (!cardEl) return;
      const starsSpan = cardEl.querySelector('.q-difficulty-stars');
      if (starsSpan) {
        const raw = parseInt(q.difficultyStars, 10);
        const stars = (raw >= 1 && raw <= 5) ? raw : 0;
        starsSpan.innerHTML = stars > 0 ? '★'.repeat(stars) : '';
        if (stars > 0) {
          starsSpan.classList.add('scale-125');
          setTimeout(() => starsSpan.classList.remove('scale-125'), 300);
        }
      }
    }

    function inspectorHeading() {
      return { text: '', tipTitle: '', tipBody: '' };
    }

    function makeRequestId(prefix) {
      const tag = prefix || 'eagle';
      if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
        return crypto.randomUUID();
      }
      const rnd = (typeof crypto !== 'undefined' && crypto.getRandomValues)
        ? Array.from(crypto.getRandomValues(new Uint8Array(16)))
        : Array.from({ length: 16 }, () => Math.floor(Math.random() * 256));
      rnd[6] = (rnd[6] & 0x0f) | 0x40;
      rnd[8] = (rnd[8] & 0x3f) | 0x80;
      const hex = rnd.map(b => b.toString(16).padStart(2, '0')).join('');
      return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
    }

    function tagSearchKeys(tag) {
      if (Array.isArray(tag.search_keys) && tag.search_keys.length) return tag.search_keys;
      const keys = [tag.name || ''];
      (tag.aliases || []).forEach(a => keys.push(a));
      if (tag.pinyin) keys.push(tag.pinyin);
      if (tag.initials) keys.push(tag.initials);
      return keys;
    }

    function matchTagByQuery(tag, query) {
      const q = (query || '').trim().toLowerCase();
      if (!q) return true;
      if (tag && typeof tag === 'object') {
        const srcKeys = Array.isArray(tag.search_keys) ? tag.search_keys : null;
        if (
          !Array.isArray(tag._searchKeysLower)
          || tag._searchKeysSourceRef !== srcKeys
          || tag._searchNameRef !== tag.name
        ) {
          tag._searchKeysLower = tagSearchKeys(tag).map(key => String(key || '').toLowerCase());
          tag._searchKeysSourceRef = srcKeys;
          tag._searchNameRef = tag.name;
        }
        return tag._searchKeysLower.some(key => key.includes(q));
      }
      return tagSearchKeys(tag).some(key => String(key || '').toLowerCase().includes(q));
    }

    function pickTagSuggestTarget(query, matches, highlight) {
      const list = Array.isArray(matches) ? matches : [];
      const index = Number(highlight);
      if (index >= 0 && list[index] && list[index].id) {
        return { kind: 'match', tag: list[index] };
      }
      const q = String(query || '').trim().toLowerCase();
      const exact = q ? list.find(item => String(item.name || '').trim().toLowerCase() === q) : null;
      if (exact && exact.id) return { kind: 'match', tag: exact };
      const name = String(query || '').trim();
      if (name) return { kind: 'create', name: name };
      return { kind: 'none' };
    }

    function focusTagAutocompleteInput() {
      openTagCompose();
    }

    function normalizeLabelForNaturalSort(raw) {
      let s = String(raw || '').trim();
      if (!s) return '';
      const toNum = (zh) => {
        const val = parseChineseNumeral(zh);
        return val === null ? zh : String(val);
      };
      // 1) 第X（第一讲、第十二章、第零节）
      s = s.replace(/第\s*([零〇一二两三四五六七八九十百千]+)/g, (_, zh) => '第' + toNum(zh));
      // 2) 括号/句首独立中文序号：（一）、(二)、一、...
      s = s.replace(/(^|[\s(（【[])([零〇一二三四五六七八九十百千]+)(?=[、.．:：\s)）】\]])/g, (_, pre, zh) => pre + toNum(zh));
      // 3) 专题/单元/必修等前缀 + 中文数字（专题一、必修二）
      s = s.replace(/(选择性必修|必修|选修|专题|单元|模块|部分|篇|章|节|讲|课|卷|册|步|关|例|题|组|类|型|级|轮|期|版)\s*([零〇一二两三四五六七八九十百千]+)/g, (_, kw, zh) => kw + toNum(zh));
      // 4) 中文数字 + 单位后缀（一讲、十章、二次函数）
      s = s.replace(/([零〇一二两三四五六七八九十百千]+)(?=(?:讲|章|节|课|篇|单元|部分|册|卷|题|问|步|关|组|类|次))/g, (_, zh) => toNum(zh));
      // 5) 上/中/下 册/篇/卷
      s = s.replace(/([上中下])(?=[册篇卷])/g, (_, pos) => (pos === '上' ? '1' : pos === '中' ? '2' : '3'));
      return s;
    }

    function compareNaturalZhLabels(a, b) {
      const sa = String(a || '').trim();
      const sb = String(b || '').trim();
      const isPlaceholder = (txt) => !txt || txt === '（未标注小节）' || txt === '其他小节';
      const pa = isPlaceholder(sa);
      const pb = isPlaceholder(sb);
      if (pa !== pb) return pa ? 1 : -1;
      const na = normalizeLabelForNaturalSort(sa);
      const nb = normalizeLabelForNaturalSort(sb);
      return na.localeCompare(nb, 'zh-CN', { numeric: true, sensitivity: 'base' })
        || sa.localeCompare(sb, 'zh-CN', { numeric: true });
    }

    function readDocPlacementsCached() {
      return typeof readDocPlacements === 'function' ? readDocPlacements({ _cached: true }) : {};
    }

    function renumberSiblingSortOrders(siblings) {
      (siblings || []).forEach((item, index) => {
        item.sortOrder = index * 10;
      });
    }

    function nextSiblingSortOrder(list, parentId, excludeId) {
      const siblings = (list || []).filter(f =>
        (f.parentId || null) === (parentId || null) && (!excludeId || f.id !== excludeId)
      );
      let maxOrder = -10;
      siblings.forEach(f => {
        const n = Number(f.sortOrder);
        if (Number.isFinite(n) && n > maxOrder) maxOrder = n;
      });
      return maxOrder + 10;
    }

    function strongChapterAnchor(section) {
      const s = String(section || '').trim();
      let m;
      if ((m = s.match(/^习题\s*(\d+)/))) return parseInt(m[1], 10);
      if ((m = s.match(/^复习参考题\s*(\d+)/))) return parseInt(m[1], 10);
      return null;
    }

    function textbookGroupKey(label) {
      const s = String(label || '');
      let hash = 2166136261;
      for (let i = 0; i < s.length; i++) {
        hash ^= s.charCodeAt(i);
        hash = Math.imul(hash, 16777619);
      }
      return 'g_' + (hash >>> 0).toString(36);
    }

    function parseBookSectionParts(rawSection) {
      const raw = String(rawSection || '').trim();
      const sepIdx = raw.indexOf(' · ');
      if (sepIdx <= 0) {
        return { raw, groupName: '', subName: raw, isCompound: false };
      }
      const left = raw.slice(0, sepIdx).trim();
      const rightRaw = raw.slice(sepIdx + 3).trim();
      const cleanedSub = rightRaw
        .replace(/\s*(?:第\s*)?[\d０-９]+(?:\s*[-—~～]\s*[\d０-９]+)?\s*$/, '')
        .replace(/\s*[（(]\s*[\d０-９一二三四五六七八九十]+\s*[)）]\s*$/, '')
        .trim();
      return {
        raw,
        groupName: left,
        subName: cleanedSub || rightRaw,
        isCompound: Boolean(left)
      };
    }

    function isCompoundBookQuestions(qs) {
      return (qs || []).some(q => parseBookSectionParts(q && q.section).isCompound);
    }

    function isPepACompulsory1Book(bookDoc, qs) {
      if (!bookDoc) return false;
      const title = parseTextbookTitle(bookDoc.name || bookDoc.filename);
      const label = String(title.label || '');
      const raw = String(title.raw || '');
      const isCompulsory1 = /必修\s*第?\s*(?:一|1)\s*册/.test(label) || /必修\s*第?\s*(?:一|1)\s*册/.test(raw);
      if (!isCompulsory1) return false;
      const isEditionB = /[（(\s]B\s*版/.test(raw) || /^B版/.test(label);
      if (isEditionB) return false;
      if (/[（(\s]A\s*版/.test(raw) || /^A版/.test(label)) {
        // 要求存在真实高页码（或全书多章页码分布）才启用原书页码目录映射，避免单页简单测试假数据误走整书区间
        const maxPg = (qs || []).reduce((mx, q) => Math.max(mx, Number(q.paperPage || q.sourcePage || 0)), 0);
        return maxPg >= 40;
      }
      return false;
    }

    function parseTextbookTitle(rawName) {
      const raw = String(rawName || '').replace(/\.[a-z0-9]{2,4}$/i, '').trim();
      let edition = '';
      let m = raw.match(/[（(]\s*([AB])\s*版\s*[)）]/i);
      if (m) edition = m[1].toUpperCase() + '版';
      else if ((m = raw.match(/[（(]\s*([^（()）]{2,8}?版)\s*[)）]/))) edition = m[1];
      else if ((m = raw.match(/([一-龥]{2,4}\s*[A-Z]\s*版)/))) edition = m[1].replace(/\s+/g, '');
      else if ((m = raw.match(/([一-龥]{2,6}版)/))) edition = m[1];

      let volume = '';
      if ((m = raw.match(/(选择性必修|必修)\s*第?\s*([一二三四五六七八九十\d]+)\s*册?/))) {
        // 原样保留：中文数字就写「必修第一册」，阿拉伯数字就写「必修第1册」
        volume = m[1] + '第' + m[2] + '册';
      }
      const parts = [];
      if (edition) parts.push(edition);
      if (volume) parts.push(volume);
      return { label: parts.length ? parts.join(' · ') : raw, raw: raw };
    }

    function collectTagIds(node) {
      const out = [];
      const walk = (n) => {
        if (n.type === 'tag' && n.tagId) out.push(n.tagId);
        (n.children || []).forEach(walk);
      };
      walk(node);
      return out;
    }

    function readDragPayload(e) {
      if (window.__eagleDragPayload) return window.__eagleDragPayload;
      try {
        const raw = e && e.dataTransfer ? e.dataTransfer.getData('text/plain') : '';
        if (raw && raw.startsWith('{')) return JSON.parse(raw);
      } catch (err) {}
      return null;
    }

    function clearQuestionDragGhost() {
      const ghost = window.__eagleQDragGhost;
      if (ghost && ghost.parentNode) {
        try { ghost.parentNode.removeChild(ghost); } catch (err) {}
      }
      window.__eagleQDragGhost = null;
    }

    function clearQuestionDraggingSource() {
      const ids = window.__eagleQDragIds || [];
      ids.forEach(id => {
        const el = document.getElementById('qcard_' + id);
        if (el) el.classList.remove('q-dragging');
      });
      window.__eagleQDragIds = null;
    }

    function handleQuestionDragEnd() {
      clearQuestionDragGhost();
      clearQuestionDraggingSource();
      window.__eagleDragPayload = null;
      clearAllFolderDropVisuals();
    }

    function normalizePickerParentId(rawPid) {
      const pid = String(rawPid || '').trim();
      if (!pid) return '';
      return pid.startsWith('userfolder:') ? pid.slice('userfolder:'.length) : pid;
    }

    function confirmDeleteQuestions(qids) {
      const ids = Array.from(new Set((qids || []).map(String))).filter(Boolean);
      if (!ids.length) return;
      openDeleteConfirmModal({
        tone: 'warning',
        title: '确认下架试题并移入回收站',
        summary: `确定要将选中的 ${ids.length} 道试题移入回收站吗？`,
        impacts: [
          `共 ${ids.length} 道试题将从正式题库列表暂时隐藏`,
          '可在左侧「🗑️ 回收站 → 试题」中随时恢复上架，或选择永久删除'
        ],
        confirmLabel: '移入回收站',
        onConfirm: async () => moveQuestionsToTrash(ids)
      });
    }

    function splitIdBatches(ids, limit = 500) {
      const unique = Array.from(new Set((ids || []).map(String))).filter(Boolean);
      const batches = [];
      for (let i = 0; i < unique.length; i += limit) {
        batches.push(unique.slice(i, i + limit));
      }
      return batches;
    }

    async function postBatchIdsAction(url, ids, fallbackError, extraHeaders) {
      const batches = splitIdBatches(ids, 500);
      const headers = extraHeaders || { 'Content-Type': 'application/json', 'X-QB-Request': '1' };
      const aggregated = { withdrawn: [], restored: [], purged: [], skipped: [], ok: true };
      for (const batch of batches) {
        const resp = await fetch(url, {
          method: 'POST',
          headers,
          body: JSON.stringify({ ids: batch })
        });
        const data = await resp.json().catch(() => ({}));
        if (!resp.ok || (data && data.ok === false)) {
          throw new Error((data && data.error) || fallbackError);
        }
        if (Array.isArray(data.withdrawn)) aggregated.withdrawn.push(...data.withdrawn);
        if (Array.isArray(data.restored)) aggregated.restored.push(...data.restored);
        if (Array.isArray(data.purged)) aggregated.purged.push(...data.purged);
        if (Array.isArray(data.skipped)) aggregated.skipped.push(...data.skipped);
      }
      return aggregated;
    }

    async function eagleApiPost(url, body = {}, fallbackMsg = '操作失败', extraHeaders = {}) {
      const reqHeaders = Object.assign({ 'Content-Type': 'application/json', 'X-QB-Request': '1' }, extraHeaders);
      if (window.QBApi?.request) {
        const data = await window.QBApi.request(url, { method: 'POST', headers: reqHeaders, body });
        if (data && data.ok === false) throw new Error(data.error || fallbackMsg);
        return data;
      }
      const resp = await fetch(url, {
        method: 'POST',
        headers: reqHeaders,
        body: JSON.stringify(body)
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok || (data && data.ok === false)) {
        throw new Error((data && data.error) || fallbackMsg);
      }
      return data;
    }

    function switchSidebarTab(tab) {
      const btnS = document.getElementById('sidebarTabSmart');
      const btnC = document.getElementById('sidebarTabChapter');
      const viewS = document.getElementById('viewSmartFolders');
      const viewC = document.getElementById('viewChapters');
      // B3 把左栏改成统一文件夹树后，这两个 tab 的 DOM 已经没有了。
      if (!btnS || !btnC || !viewS || !viewC) return;

      if (tab === 'smart') {
        btnS.className = 'py-1 rounded bg-white text-slate-900 font-semibold shadow-2xs';
        btnC.className = 'py-1 rounded hover:text-slate-900 transition-colors cursor-pointer';
        viewS.classList.remove('hidden');
        viewC.classList.add('hidden');
      } else {
        btnC.className = 'py-1 rounded bg-white text-slate-900 font-semibold shadow-2xs';
        btnS.className = 'py-1 rounded hover:text-slate-900 transition-colors cursor-pointer';
        viewC.classList.remove('hidden');
        viewS.classList.add('hidden');
      }
    }

    function shortFilterLabel(text, max) {
      const value = String(text || '').trim();
      const limit = max || 22;
      if (value.length <= limit) return value;
      return value.slice(0, limit - 1) + '…';
    }

    function toggleFilterDropdown(name) {
      // DOM 里的浮层 id 是驼峰（dropdownTag / dropdownType / dropdownStar /
      // dropdownStatus），这里收到的是小写关键字。直接拼会得到 'dropdowntag'，
      // getElementById 返回 null，下一行 classList 直接抛 TypeError —— 四个筛选
      // 胶囊就全是哑的，点了毫无反应。这里必须驼峰化。
      ensureFilterPanelOpen();
      const drop = document.getElementById(`dropdown${name.charAt(0).toUpperCase()}${name.slice(1)}`);
      if (!drop) return;
      const isHidden = drop.classList.contains('hidden');
      // 浮层在 DOM 里的 class 是 dropdown-menu，不是 filter-dropdown。
      document.querySelectorAll('.dropdown-menu').forEach(d => d.classList.add('hidden'));
      // 题型/难度浮层是动态渲染的，打开前先按 filterState 重建，
      // 否则首次打开是空的（而且勾选态会跟真实状态对不上）。
      if (name === 'type') renderTypeFilterDropdownList();
      if (name === 'star') renderStarFilterDropdownList();
      if (name === 'tag') {
        renderTagAgeFilterRow();
        renderTagFilterDropdownList();
      }
      if (name === 'date') syncDateFilterUI();
      if (name === 'usage') syncExcludeUsedSelectUi();
      if (isHidden) {
        drop.classList.remove('hidden');
        // 打开标签筛选浮层后自动聚焦搜索框，支持直接键入过滤并让 Esc 立刻可用。
        if (name === 'tag') {
          const tagSearch = document.getElementById('dropTagSearchInput');
          if (tagSearch && typeof tagSearch.focus === 'function') tagSearch.focus();
        }
      }
    }

    function openLightboxSourceImage() {
      const img = document.getElementById('lightboxImage');
      const url = (window.__lightboxImageUrl) || (img && img.getAttribute('src')) || '';
      if (!url) { showToast('没有可打开的原图', 'error'); return; }
      window.open(url, '_blank', 'noopener');
    }

    function previewImageModal(url, title = '原卷配图') {
      const modal = document.getElementById('imageLightboxModal');
      const img = document.getElementById('lightboxImage');
      const titleEl = document.getElementById('lightboxTitle');
      window.__lightboxImageUrl = url;
      if (!modal || !img) return;

      img.src = url;
      if (titleEl) titleEl.innerText = title;
      modal.classList.remove('hidden');
    }

    function closeImageLightboxModal() {
      window.__lightboxImageUrl = '';
      const modal = document.getElementById('imageLightboxModal');
      if (modal) modal.classList.add('hidden');
    }

    async function createPersonalTagGroupPrompt() {
      const name = window.prompt('新建个人分组名称：', '');
      if (!name || !name.trim()) return;
      const data = await mutatePersonalTagGroup({ action: 'create_group', name: name.trim() });
      if (data) showToast(`已新建个人分组「${name.trim()}」`, 'success');
    }

    async function renamePersonalTagGroupPrompt(groupId, oldName) {
      const name = window.prompt('重命名个人分组：', oldName || '');
      if (!name || !name.trim() || name.trim() === oldName) return;
      const data = await mutatePersonalTagGroup({ action: 'update_group', group_id: groupId, name: name.trim() });
      if (data) showToast(`已重命名为「${name.trim()}」`, 'success');
    }

    async function deletePersonalTagGroupPrompt(groupId, name) {
      if (!window.confirm(`删除个人分组「${name}」？（标签本身与题目标签不会受影响，可撤销）`)) return;
      const data = await mutatePersonalTagGroup({ action: 'delete_group', group_id: groupId });
      if (data) showToast(`已删除个人分组「${name}」`, 'info');
    }

    async function addTagToPersonalGroupPrompt(groupId) {
      const name = window.prompt('输入要加入此分组的标签完整名称（多个用逗号分隔）：', '');
      if (!name || !name.trim()) return;
      const names = name.split(/[,，]/).map(s => s.trim()).filter(Boolean);
      if (!names.length) return;
      const data = await mutatePersonalTagGroup({ action: 'add_tags', group_id: groupId, tag_ids: names });
      if (data) showToast(data.message || '已添加标签到个人分组', 'success');
    }

    async function removeTagFromPersonalGroup(groupId, tagId) {
      const data = await mutatePersonalTagGroup({ action: 'remove_tags', group_id: groupId, tag_ids: [tagId] });
      if (data) showToast('已从个人分组移出标签', 'info');
    }

    async function undoPersonalTagGroupAction() {
      const data = await mutatePersonalTagGroup({ action: 'undo' });
      if (data) showToast(data.message || '已撤销个人分组操作', 'success');
    }

    function isLocalLoopbackUrl(url) {
      return /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?(\/|$)/i.test(url);
    }

    function syncCommunityModalView(forceReload = false) {
      const url = getCommunitySiteUrl();
      const input = document.getElementById('communityUrlInput');
      if (input && input.value !== url) input.value = url;
      const link = document.getElementById('communityOpenExternal');
      if (link) link.href = url;
      const frame = document.getElementById('communityFrame');
      const notice = document.getElementById('communityExternalNotice');
      if (!frame || !notice) return;
      if (isLocalLoopbackUrl(url)) {
        notice.classList.add('hidden');
        notice.classList.remove('flex');
        frame.classList.remove('hidden');
        if (!frame.dataset.loaded || forceReload || frame.dataset.loadedUrl !== url) {
          frame.src = url;
          frame.dataset.loaded = '1';
          frame.dataset.loadedUrl = url;
        }
      } else {
        frame.classList.add('hidden');
        frame.removeAttribute('src');
        delete frame.dataset.loaded;
        notice.classList.remove('hidden');
        notice.classList.add('flex');
      }
    }

    function reloadCommunityFrame() {
      const url = getCommunitySiteUrl();
      if (isLocalLoopbackUrl(url)) {
        syncCommunityModalView(true);
      } else {
        window.open(url, '_blank', 'noopener');
      }
    }

    function closeCommunityModal() {
      document.getElementById('communityModal')?.classList.add('hidden');
    }

    function openTagManagerModal() {
      const modal = document.getElementById('tagManagerModal');
      if (!modal) return;
      modal.classList.remove('hidden');
      renderModalTags();
      void loadPersonalTagGroups().then(() => renderModalTags());
    }

    function closeTagManagerModal() {
      const modal = document.getElementById('tagManagerModal');
      if (modal) modal.classList.add('hidden');
    }
