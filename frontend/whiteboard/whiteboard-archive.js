/* 题有据 · 永久思考档案前端：异步增量记录 outbox 与档案抽屉界面（P0）。 */
(function (root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.WhiteboardArchive = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (root) {
  'use strict';

  const OUTBOX_KEY = 'tiyouju_wb_thinking_archive_outbox_v1';
  const SEQ_KEY = 'tiyouju_wb_thinking_archive_seq_v1';
  const STATUS_EVENT = 'tiyouju:archive-status';
  const ENTRY = 'tiyouju_archive_event_v2:';
  const BATCH_SIZE = 40;
  const FLUSH_DELAY_MS = 900;
  const MAX_RETRY_DELAY_MS = 30000;
  const ALLOWED_KINDS = new Set([
    'user_message',
    'board_open',
    'board_leave',
    'page_created',
    'stroke_add',
    'stroke_erase',
    'stroke_restore',
    'board_change',
    'undo',
    'redo',
    'tool_change',
    'note_created',
    'snapshot_requested',
  ]);
  const NOTE_KIND_LABELS = {
    inspiration: '灵感',
    question: '疑问',
    thought: '随记',
    private: '私念',
  };
  const STATUS_LABELS = {
    completed: '已完成',
    failed: '调用失败',
    interrupted: '已中断',
    skipped: '未作答',
    silent: '保持安静',
    pending: '进行中',
  };
  const SNAPSHOT_REASON_LABELS = {
    before_check: '交流前板书',
    manual: '手动存档',
    periodic: '阶段快照',
    leave: '离开前快照',
    legacy: '迁移时的板书',
    key: '关键快照',
  };
  const EVENT_LABELS = {
    board_open: '打开这一页',
    board_leave: '离开这一页',
    page_created: '新建一页',
    legacy_import: '旧版记录迁入',
  };

  function randomId() {
    try {
      if (root && root.crypto && typeof root.crypto.randomUUID === 'function') {
        return root.crypto.randomUUID();
      }
    } catch (_) {
      /* ignore */
    }
    const a = Math.floor(Math.random() * 0xffffffff).toString(16).padStart(8, '0');
    const b = Math.floor(Math.random() * 0xffffffff).toString(16).padStart(8, '0');
    const c = Date.now().toString(16).slice(-8);
    return `${a}-${b}-${c}`;
  }

  function createArchiveClient(options = {}) {
    const storage = options.storage !== undefined
      ? options.storage
      : (() => {
          try {
            return root && root.localStorage ? root.localStorage : null;
          } catch (_) {
            return null;
          }
        })();
    const fetchImpl = options.fetchImpl
      || (root && typeof root.fetch === 'function' ? root.fetch.bind(root) : null);
    const now = options.now || (() => Date.now());
    const setTimeoutFn = options.setTimeout
      || (root && typeof root.setTimeout === 'function' ? root.setTimeout.bind(root) : setTimeout);
    const clearTimeoutFn = options.clearTimeout
      || (root && typeof root.clearTimeout === 'function' ? root.clearTimeout.bind(root) : clearTimeout);
    const autoTimer = options.autoTimer !== false;
    const eventTarget = options.eventTarget || root;
    const endpointBase = String(options.endpointBase || '').replace(/\/+$/, '');

    let outbox = [];
    let seqMap = {};
    let currentBoardId = '';
    let flushing = false;
    let flushPromise = null;
    let timer = null;
    let retryDelay = 0;
    let retryAt = 0;
    let lastError = '';
    let unreadable = false;
    let blockedPermanent = false;
    const volatile = new Set();
    let database = null;
    let opening = false;
    const pendingWrites = new Map();
    let lifecycleBound = false;
    const statusListeners = new Set();

    // Use one key per event. A tab never rewrites another tab's pending queue.
    function readLocal() {
      if (!storage) return [];
      const events = [];
      try {
        const legacy = JSON.parse(storage.getItem(OUTBOX_KEY) || '[]');
        if (!Array.isArray(legacy)) throw new Error('invalid outbox');
        for (const ev of legacy) {
          if (ev?.event_id && ev.board_id && ALLOWED_KINDS.has(ev.kind)) events.push(ev);
          else unreadable = true;
        }
        const keys = typeof storage.key === 'function'
          ? Array.from({ length: storage.length }, (_, i) => storage.key(i))
          : JSON.parse(storage.getItem(ENTRY + 'index') || '[]');
        for (const key of keys) {
          if (!key?.startsWith(ENTRY) || key === ENTRY + 'index') continue;
          const ev = JSON.parse(storage.getItem(key) || 'null');
          if (ev?.event_id && ev.board_id && ALLOWED_KINDS.has(ev.kind)) events.push(ev);
          else unreadable = true;
        }
      } catch (_) { unreadable = true; }
      return events;
    }

    function localWrite(ev) {
      try {
        const key = ENTRY + ev.event_id;
        storage.setItem(key, JSON.stringify(ev));
        // Minimal key/value adapters do not implement the Storage enumeration API.
        if (typeof storage.key !== 'function') {
          const keys = new Set(JSON.parse(storage.getItem(ENTRY + 'index') || '[]'));
          keys.add(key);
          storage.setItem(ENTRY + 'index', JSON.stringify([...keys]));
        }
      } catch (_) { volatile.add(ev.event_id); }
    }

    function removeLocal(ids) {
      if (!storage || !ids.size) return;
      try {
        for (const id of ids) storage.removeItem?.(ENTRY + id);
        if (typeof storage.key !== 'function') {
          const index = ENTRY + 'index';
          const keys = JSON.parse(storage.getItem(index) || '[]');
          storage.setItem(index, JSON.stringify(keys.filter(k => !ids.has(k.slice(ENTRY.length)))));
        }
        const raw = storage.getItem(OUTBOX_KEY);
        if (raw && !unreadable) {
          const rest = JSON.parse(raw).filter(ev => !ids.has(ev.event_id));
          if (rest.length) storage.setItem(OUTBOX_KEY, JSON.stringify(rest));
          else storage.removeItem?.(OUTBOX_KEY);
        }
      } catch (_) { unreadable = true; }
    }

    function transact(mode, action) {
      return new Promise((resolve, reject) => {
        const tx = database.transaction('queue', mode);
        tx.onabort = () => reject(tx.error);
        const request = action(tx.objectStore('queue'));
        tx.oncomplete = () => resolve(request?.result);
      });
    }

    async function initialize() {
      if (options.storage !== undefined) return;
      try {
        if (!root?.indexedDB) return;
        opening = true;
        database = await new Promise((resolve, reject) => {
          const req = root.indexedDB.open('tiyouju-archive-v2', 1);
          req.onupgradeneeded = () => req.result.createObjectStore('queue', { keyPath: 'event_id' });
          req.onsuccess = () => resolve(req.result);
          req.onerror = req.onblocked = () => reject(new Error('storage blocked'));
        });
        const saved = await transact('readonly', store => store.getAll());
        const merged = new Map([...saved, ...outbox].map(ev => [ev.event_id, ev]));
        outbox = [...merged.values()].sort((a, b) => a.at.localeCompare(b.at) || a.seq - b.seq);
      } catch (_) {
        database = null;
        unreadable = true;
      } finally {
        opening = false;
        emitStatus();
        if (outbox.length) scheduleFlush(FLUSH_DELAY_MS);
      }
    }

    function persist(ev) {
      if (!opening && !database) {
        localWrite(ev);
        return;
      }
      const save = () => database
        ? transact('readwrite', store => store.put(ev))
        : localWrite(ev);
      const write = (opening ? ready.then(save) : save())
        .catch(() => localWrite(ev))
        .finally(() => { pendingWrites.delete(ev.event_id); emitStatus(); });
      pendingWrites.set(ev.event_id, write);
    }

    function readSeqMap() {
      if (!storage || typeof storage.getItem !== 'function') return {};
      try {
        const raw = storage.getItem(SEQ_KEY);
        if (!raw) return {};
        const parsed = JSON.parse(raw);
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
      } catch (_) {
        return {};
      }
    }

    outbox = [...new Map(readLocal().map(ev => [ev.event_id, ev])).values()];
    seqMap = readSeqMap();
    const ready = initialize();

    function status() {
      return {
        pending: outbox.length,
        flushing: Boolean(flushing),
        boardId: currentBoardId,
        lastError,
        retrying: !blockedPermanent && retryAt > now(),
        blocked: blockedPermanent,
        persistFailed: unreadable || volatile.size > 0,
        unreadable,
        volatile: volatile.size,
        dropped: 0,
      };
    }

    function emitStatus() {
      const detail = status();
      statusListeners.forEach((fn) => {
        try {
          fn(detail);
        } catch (_) {
          /* ignore listener errors */
        }
      });
      if (eventTarget && typeof eventTarget.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
        try {
          eventTarget.dispatchEvent(new CustomEvent(STATUS_EVENT, { detail }));
        } catch (_) {
          /* ignore */
        }
      }
    }

    function subscribeStatus(fn) {
      if (typeof fn !== 'function') return () => {};
      statusListeners.add(fn);
      try {
        fn(status());
      } catch (_) {
        /* ignore */
      }
      return () => statusListeners.delete(fn);
    }

    function setBoard(boardId) {
      currentBoardId = String(boardId || '').trim();
      if (currentBoardId && seqMap[currentBoardId] === undefined) {
        seqMap[currentBoardId] = 0;
      }
      emitStatus();
    }

    function getBoardId() {
      return currentBoardId;
    }

    function nextSeq(boardId) {
      const current = Number(seqMap[boardId] || 0) + 1;
      seqMap[boardId] = current;
      try { storage?.setItem(SEQ_KEY, JSON.stringify(seqMap)); } catch (_) { /* id is independent */ }
      return current;
    }

    function scheduleFlush(delayMs) {
      if (!autoTimer || blockedPermanent) return;
      if (timer !== null) clearTimeoutFn(timer);
      const wait = Math.max(0, Number(delayMs) || 0);
      timer = setTimeoutFn(() => {
        timer = null;
        void flush();
      }, wait);
      if (timer && typeof timer.unref === 'function') timer.unref();
    }

    function record(kind, payload, opts = {}) {
      const cleanKind = String(kind || '').trim().toLowerCase();
      if (!ALLOWED_KINDS.has(cleanKind)) return null;
      const boardId = String(opts.boardId || currentBoardId || '').trim();
      if (!boardId) return null;
      const event = {
        event_id: String(opts.eventId || randomId()),
        board_id: boardId,
        kind: cleanKind,
        at: String(opts.at || new Date(now()).toISOString()),
        seq: nextSeq(boardId),
        payload: payload && typeof payload === 'object' ? payload : {},
      };
      outbox.push(event);
      persist(event);
      emitStatus();
      scheduleFlush(FLUSH_DELAY_MS);
      return event;
    }

    function pickBatch(blocked = new Set()) {
      const firstBoard = outbox.find(ev => !blocked.has(ev.event_id))?.board_id;
      if (!firstBoard) return [];
      let size = 0;
      const batch = [];
      for (let i = 0; i < outbox.length && batch.length < BATCH_SIZE; i += 1) {
        const ev = outbox[i];
        if (ev.board_id !== firstBoard || blocked.has(ev.event_id)) continue;
        size += JSON.stringify(ev).length;
        if (size > 450000 && batch.length) break;
        batch.push(ev);
      }
      return batch;
    }

    async function flush() {
      await ready;
      if (blockedPermanent) return { ok: false, pending: outbox.length, blocked: true, error: lastError };
      if (flushing && flushPromise) return flushPromise;
      if (!outbox.length) return { ok: true, pending: 0 };
      if (!fetchImpl) {
        lastError = '当前环境无法联网记录';
        emitStatus();
        return { ok: false, pending: outbox.length, error: lastError };
      }
      const wait = retryAt - now();
      if (wait > 0) {
        scheduleFlush(wait);
        return { ok: false, pending: outbox.length, retrying: true };
      }
      flushing = true;
      emitStatus();
      flushPromise = (async () => {
        try {
          const blocked = new Set();
          while (outbox.length) {
            const batch = pickBatch(blocked);
            if (!batch.length) break;
            const boardId = batch[0].board_id;
            const body = JSON.stringify({
              events: batch.map((ev) => ({
                event_id: ev.event_id,
                kind: ev.kind,
                at: ev.at,
                seq: ev.seq,
                payload: ev.payload,
              })),
            });
            const url = `${endpointBase}/api/whiteboards/${encodeURIComponent(boardId)}/archive/events`;
            let resp;
            try {
              resp = await fetchImpl(url, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'X-QB-Request': '1' },
                body,
              });
            } catch (err) {
              throw new Error((err && err.message) || '网络不可用');
            }
            let data = {};
            try {
              data = await resp.json();
            } catch (_) {
              data = {};
            }
            if (!resp.ok || data?.ok !== true || !Array.isArray(data.accepted_ids)) {
              const errMsg = data?.error || '未收到有效的保存确认';
              if (resp.status === 403 && (data?.code === 'local_only' || /仅限本机|局域网/.test(errMsg))) {
                // 服务端明确拒绝非本机访问思考档案：永久停止自动重试，同时保留原有队列不丢失。
                blockedPermanent = true;
                if (timer !== null) {
                  clearTimeoutFn(timer);
                  timer = null;
                }
                const stopErr = new Error(errMsg);
                stopErr.permanent = true;
                throw stopErr;
              }
              throw new Error(errMsg);
            }
            const accepted = new Set(data.accepted_ids);
            const rejected = new Set((data.rejected || []).map(r => r?.event_id));
            const acked = new Set();
            for (const { event_id: id } of batch) {
              if (accepted.has(id) && !rejected.has(id)) acked.add(id);
              else blocked.add(id);
            }
            await Promise.all([...acked].map(id => pendingWrites.get(id)));
            if (database && acked.size) {
              await transact('readwrite', store => { for (const id of acked) store.delete(id); });
            }
            removeLocal(acked);
            for (const id of acked) volatile.delete(id);
            outbox = outbox.filter(ev => !acked.has(ev.event_id));
            emitStatus();
          }
          if (blocked.size) throw new Error('部分记录未确认，已保留待重试');
          retryDelay = 0;
          retryAt = 0;
          lastError = '';
          return { ok: true, pending: outbox.length };
        } catch (err) {
          lastError = String((err && err.message) || err || '档案同步失败');
          if (err && err.permanent) {
            retryDelay = 0;
            retryAt = 0;
            return { ok: false, pending: outbox.length, blocked: true, error: lastError };
          }
          retryDelay = Math.min(MAX_RETRY_DELAY_MS, retryDelay ? retryDelay * 2 : 1500);
          retryAt = now() + retryDelay;
          scheduleFlush(retryDelay);
          return { ok: false, pending: outbox.length, error: lastError };
        } finally {
          flushing = false;
          flushPromise = null;
          emitStatus();
        }
      })();
      return flushPromise;
    }

    function flushOnExit() {
      // Keepalive delivery is best-effort; outbox entries remain until a later ack so nothing is lost.
      if (!fetchImpl || !outbox.length || blockedPermanent) return;
      try {
        const batch = pickBatch().slice(0, 30);
        const boardId = batch[0].board_id;
        const body = JSON.stringify({
          events: batch.map((ev) => ({
            event_id: ev.event_id, kind: ev.kind, at: ev.at, seq: ev.seq, payload: ev.payload,
          })),
        });
        if (body.length > 60000) return;
        void fetchImpl(`${endpointBase}/api/whiteboards/${encodeURIComponent(boardId)}/archive/events`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-QB-Request': '1' },
          body,
          keepalive: true,
        }).catch(() => {});
      } catch (_) {
        /* ignore */
      }
    }

    function bindLifecycle(win) {
      if (lifecycleBound || !win || typeof win.addEventListener !== 'function') return;
      lifecycleBound = true;
      win.addEventListener('online', () => {
        if (blockedPermanent) return;
        retryAt = 0;
        void flush();
      });
      win.addEventListener('offline', () => {
        emitStatus();
      });
      if (typeof win.addEventListener === 'function') {
        win.addEventListener('pagehide', () => {
          flushOnExit();
        });
      }
      if (win.document && typeof win.document.addEventListener === 'function') {
        win.document.addEventListener('visibilitychange', () => {
          if (win.document.visibilityState === 'hidden' && !blockedPermanent) {
            flushOnExit();
            void flush();
          }
        });
      }
    }

    if (typeof options.onStatus === 'function') {
      statusListeners.add(options.onStatus);
    }

    return {
      ready,
      retry: () => { retryAt = 0; return flush(); },
      setBoard,
      getBoardId,
      record,
      flush,
      flushOnExit,
      bindLifecycle,
      pendingCount: () => outbox.length,
      status,
      subscribeStatus,
      // Test helpers
      _outbox: () => outbox.slice(),
    };
  }

  // -------------------------------------------------------------------------
  // Archive drawer UI
  // -------------------------------------------------------------------------

  function formatTime(iso, doc) {
    if (!iso) return '';
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return String(iso);
    try {
      return date.toLocaleString('zh-CN', {
        month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false,
      });
    } catch (_) {
      return String(iso);
    }
  }

  function formatDurationMs(startIso, endIso) {
    const start = Date.parse(startIso || '');
    const end = Date.parse(endIso || '');
    if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return '';
    const minutes = Math.max(0, Math.round((end - start) / 60000));
    if (minutes < 1) return '不到 1 分钟';
    if (minutes < 60) return `${minutes} 分钟`;
    const h = Math.floor(minutes / 60);
    const m = minutes % 60;
    return m ? `${h} 小时 ${m} 分钟` : `${h} 小时`;
  }

  function mountArchivePanel(options = {}) {
    const doc = options.document || (root && root.document);
    if (!doc || typeof doc.getElementById !== 'function') return null;
    const client = options.client;
    const fetchImpl = options.fetchImpl
      || (root && typeof root.fetch === 'function' ? root.fetch.bind(root) : null);
    const getBoardId = typeof options.getBoardId === 'function' ? options.getBoardId : () => client?.getBoardId?.() || '';
    const showToast = typeof options.showToast === 'function' ? options.showToast : () => {};
    const renderMathText = typeof options.renderMathText === 'function'
      ? options.renderMathText
      : (el, text) => { el.textContent = text; };
    const onJumpBoard = typeof options.onJumpBoard === 'function' ? options.onJumpBoard : () => {};
    const onSnapshotRequest = typeof options.onSnapshotRequest === 'function' ? options.onSnapshotRequest : null;

    const $ = (id) => doc.getElementById(id);
    const panelEl = $('wbArchivePanel');
    const btnEl = $('wbArchiveBtn');
    const dotEl = $('wbArchiveDot');
    if (!panelEl || !btnEl) return null;
    const subtitleEl = $('wbArchiveSubtitle');
    const statusEl = $('wbArchiveStatus');
    const summaryEl = $('wbArchiveSummary');
    const timelineEl = $('wbArchiveTimeline');
    const noteKindEl = $('wbArchiveNoteKind');
    const notePrivateEl = $('wbArchiveNotePrivate');
    const noteInputEl = $('wbArchiveNoteInput');
    const noteSaveBtn = $('wbArchiveNoteSaveBtn');
    const searchInputEl = $('wbArchiveSearchInput');
    const searchBtn = $('wbArchiveSearchBtn');
    const searchResultsEl = $('wbArchiveSearchResults');
    const refreshBtn = $('wbArchiveRefreshBtn');
    const exportBtn = $('wbArchiveExportBtn');
    const snapshotBtn = $('wbArchiveSnapshotBtn');
    const closeBtn = $('wbArchiveCloseBtn');

    let loadToken = 0;
    let currentData = null;
    let busySnapshot = false;

    function make(tag, className, text) {
      const node = doc.createElement(tag);
      if (className) node.className = className;
      if (text !== undefined && text !== null) node.textContent = String(text);
      return node;
    }

    function setPanelOpen(open) {
      panelEl.hidden = !open;
      const checkbox = $('wbArchiveIncludePrivate');
      if (!open && checkbox) checkbox.checked = false;
      btnEl.setAttribute('aria-expanded', String(Boolean(open)));
      btnEl.classList.toggle('is-active', Boolean(open));
      if (open) {
        void refresh();
      }
    }

    let warned = false;
    function renderStatus(st) {
      const pending = Number(st?.pending || 0);
      const failing = Boolean(st?.lastError || st?.persistFailed);
      const warning = st?.volatile ? '记录暂存内存，请勿关闭，点刷新重试' : '本地队列读取异常，请检查存储';
      if (st?.persistFailed && !warned) showToast(warning, 'error');
      warned = Boolean(st?.persistFailed);
      if (refreshBtn) refreshBtn.textContent = failing ? '重试' : '刷新';
      if (statusEl) {
        statusEl.textContent = st?.persistFailed ? warning : failing
          ? (pending ? `待补记 ${pending} 条，稍后重试` : '档案同步异常，稍后重试')
          : (pending ? `正在记录 ${pending} 条…` : '档案已保存');
        statusEl.dataset.state = failing ? 'error' : (pending ? 'pending' : 'ok');
      }
      if (dotEl) dotEl.hidden = pending === 0 && !failing;
      btnEl.dataset.archiveState = failing ? 'error' : (pending ? 'pending' : 'ok');
    }

    async function archiveFetch(url, init = {}) {
      if (!fetchImpl) throw new Error('当前环境无法访问档案服务');
      const headers = Object.assign({ 'X-QB-Request': '1' }, init.headers || {});
      if (init.body && !headers['Content-Type']) headers['Content-Type'] = 'application/json';
      return fetchImpl(url, { ...init, headers });
    }

    function renderEmpty(text) {
      if (timelineEl) timelineEl.replaceChildren(make('div', 'wb-archive-empty', text));
      if (summaryEl) summaryEl.replaceChildren();
    }

    function appendTimelineItem(container, item) {
      if (!item || !item.type) return;
      if (item.type === 'message') {
        const isUser = item.role === 'user';
        const node = make('article', `wb-archive-item ${isUser ? 'is-user' : 'is-assistant'}`);
        const head = make('div', 'wb-archive-item-head');
        const brainLabel = item.brain === 'fast' ? '快脑' : (item.brain === 'deep' ? '推理脑' : '');
        const roleText = isUser ? '我 · 原话' : `随堂老师 · AI${brainLabel ? `（${brainLabel}）` : ''}`;
        head.append(make('span', 'wb-archive-role', roleText));
        if (!isUser) {
          const statusLabel = STATUS_LABELS[item.status] || item.status || '';
          const badge = make('span', `wb-archive-badge is-${item.status || 'completed'}`, statusLabel);
          head.append(badge);
          if (item.model) head.append(make('span', 'wb-archive-model', item.model));
        }
        head.append(make('time', 'wb-archive-time', formatTime(item.at)));
        node.append(head);
        const body = make('div', 'wb-archive-text');
        const text = String(item.text || '').trim();
        if (text) {
          renderMathText(body, text);
        } else {
          const meta = item.meta && typeof item.meta === 'object' ? item.meta : {};
          const reason = meta.error || meta.reason || meta.skip_reason || '';
          body.textContent = isUser ? '（空）' : `（未留下正文${reason ? `：${String(reason).slice(0, 160)}` : ''}）`;
          body.classList.add('is-muted');
        }
        node.append(body);
        if (!isUser && item.meta && item.meta.is_bridge) {
          node.append(make('div', 'wb-archive-footnote', '过渡提示：稍后还有进一步核对。'));
        }
        if (!isUser && item.meta && item.meta.is_followup) {
          node.append(make('div', 'wb-archive-footnote', '承接上一条提示的进一步推演。'));
        }
        container.append(node);
        return;
      }
      if (item.type === 'note') {
        const node = make('article', `wb-archive-item is-note${item.private ? ' is-private' : ''}`);
        const head = make('div', 'wb-archive-item-head');
        const kindLabel = NOTE_KIND_LABELS[item.kind] || item.kind || '随记';
        head.append(make('span', 'wb-archive-role', `我的笔记 · ${kindLabel}${item.private ? ' · 仅本机' : ''}`));
        head.append(make('time', 'wb-archive-time', formatTime(item.at)));
        const actions = make('span', 'wb-archive-note-actions');
        const editBtn = make('button', 'wb-archive-mini-btn', '修改');
        editBtn.type = 'button';
        editBtn.addEventListener('click', async () => {
          const next = await Promise.resolve(root.prompt ? root.prompt('修改这条笔记', item.text) : null);
          if (next === null || next === undefined) return;
          const trimmed = String(next).trim();
          if (!trimmed) {
            showToast('笔记内容不能为空', 'error');
            return;
          }
          try {
            const resp = await archiveFetch(
              `/api/whiteboards/${encodeURIComponent(item.board_id)}/archive/notes/${encodeURIComponent(item.note_id)}`,
              { method: 'PATCH', body: JSON.stringify({ text: trimmed }) },
            );
            const data = await resp.json().catch(() => ({}));
            if (!resp.ok || data.ok === false) throw new Error(data.error || '修改失败');
            showToast('笔记已更新', 'success');
            await refresh();
          } catch (err) {
            showToast(err.message || '修改笔记失败', 'error');
          }
        });
        const delBtn = make('button', 'wb-archive-mini-btn is-danger', '删除');
        delBtn.type = 'button';
        delBtn.addEventListener('click', async () => {
          const confirmed = root.confirm ? root.confirm('删除这条笔记？原始对话和板书不会受影响。') : true;
          if (!confirmed) return;
          try {
            const resp = await archiveFetch(
              `/api/whiteboards/${encodeURIComponent(item.board_id)}/archive/notes/${encodeURIComponent(item.note_id)}`,
              { method: 'DELETE', body: JSON.stringify({}) },
            );
            const data = await resp.json().catch(() => ({}));
            if (!resp.ok || data.ok === false) throw new Error(data.error || '删除失败');
            showToast('笔记已删除', 'success');
            await refresh();
          } catch (err) {
            showToast(err.message || '删除笔记失败', 'error');
          }
        });
        actions.append(editBtn, delBtn);
        head.append(actions);
        node.append(head);
        const body = make('div', 'wb-archive-text');
        renderMathText(body, String(item.text || ''));
        node.append(body);
        if (item.private) {
          node.append(make('div', 'wb-archive-footnote', '私念只保存在本机档案里，不会发送给老师或任何模型。'));
        }
        container.append(node);
        return;
      }
      if (item.type === 'snapshot') {
        const node = make('article', `wb-archive-item is-snapshot is-${item.kind || 'board'}`);
        const head = make('div', 'wb-archive-item-head');
        const label = SNAPSHOT_REASON_LABELS[item.reason] || (item.kind === 'view' ? '交流前板书' : '板书快照');
        const extraLabel = item.label && item.label !== item.reason && item.label !== label ? ` · ${item.label}` : '';
        head.append(make('span', 'wb-archive-role', `${label}${extraLabel}`));
        head.append(make('time', 'wb-archive-time', formatTime(item.at)));
        node.append(head);
        if (item.has_preview) {
          const img = doc.createElement('img');
          img.className = 'wb-archive-snapshot-img';
          img.loading = 'lazy';
          img.alt = `${label} ${formatTime(item.at)}`;
          img.src = `/api/whiteboards/archive/snapshots/${encodeURIComponent(item.snapshot_id)}/preview`;
          img.addEventListener('click', () => {
            if (root && typeof root.open === 'function') root.open(img.src, '_blank', 'noopener');
          });
          node.append(img);
        } else if (item.has_svg) {
          const link = make('a', 'wb-archive-snapshot-link', '查看这一张矢量板书');
          link.href = `/api/whiteboards/archive/snapshots/${encodeURIComponent(item.snapshot_id)}/svg`;
          link.target = '_blank';
          link.rel = 'noopener';
          node.append(link);
        } else {
          node.append(make('div', 'wb-archive-footnote', '该快照文件不可用。'));
        }
        container.append(node);
        return;
      }
      if (item.type === 'event') {
        const label = EVENT_LABELS[item.kind] || '';
        if (!label) return;
        const node = make('div', 'wb-archive-event');
        if (item.kind === 'legacy_import') {
          const gaps = item.payload && item.payload.gaps ? `：${item.payload.gaps}` : '';
          node.textContent = `${formatTime(item.at)} · 旧版记录迁入${gaps}`;
        } else {
          node.textContent = `${formatTime(item.at)} · ${label}`;
        }
        container.append(node);
      }
    }

    function renderArchive(data) {
      currentData = data;
      const question = data && data.question ? data.question : null;
      const counts = data && data.counts ? data.counts : {};
      const questionLabel = question?.question_label || question?.title || '';
      if (subtitleEl) subtitleEl.textContent = questionLabel || (getBoardId() ? '当前白板' : '');
      if (summaryEl) {
        summaryEl.replaceChildren();
        const bits = [
          `共 ${Number(counts.attempts || 0)} 页/尝试`,
          `原话 ${Number(counts.user_messages || 0)} 条`,
          `老师回答 ${Number(counts.assistant_messages || 0)} 条`,
          `我的笔记 ${Number(counts.notes || 0)} 条`,
          `板书快照 ${Number(counts.snapshots || 0)} 张`,
          `板书记录 ${Number(counts.events || 0)} 条`,
        ];
        bits.forEach((text) => summaryEl.append(make('span', 'wb-archive-chip', text)));
      }
      if (!timelineEl) return;
      timelineEl.replaceChildren();
      const attempts = Array.isArray(data?.attempts) ? data.attempts : [];
      if (!attempts.length) {
        timelineEl.append(make('div', 'wb-archive-empty', '还没有档案记录。写下第一笔，或先记下一条此刻的想法。'));
        return;
      }
      const timeline = Array.isArray(data?.timeline) ? data.timeline : [];
      const byBoard = new Map();
      timeline.forEach((item) => {
        const bid = String(item.board_id || '');
        if (!byBoard.has(bid)) byBoard.set(bid, []);
        byBoard.get(bid).push(item);
      });
      const currentId = String(getBoardId() || '');
      attempts.forEach((attempt) => {
        const boardId = String(attempt.board_id || attempt.attempt_id || '');
        const section = make('section', `wb-archive-attempt${boardId === currentId ? ' is-current' : ''}`);
        const head = make('header', 'wb-archive-attempt-head');
        const titleRow = make('div', 'wb-archive-attempt-title-row');
        const pageText = `第 ${Number(attempt.page_index || 1)} 页 · ${attempt.title || '未命名'}`;
        titleRow.append(make('h3', 'wb-archive-attempt-title', pageText));
        if (boardId === currentId) {
          titleRow.append(make('span', 'wb-archive-current-tag', '当前页'));
        } else if (boardId) {
          const openBtn = make('button', 'wb-archive-mini-btn', '打开此页');
          openBtn.type = 'button';
          openBtn.addEventListener('click', () => {
            onJumpBoard(boardId);
          });
          titleRow.append(openBtn);
        }
        head.append(titleRow);
        const range = [formatTime(attempt.started_at), formatTime(attempt.last_active_at)].filter(Boolean);
        const duration = formatDurationMs(attempt.started_at, attempt.last_active_at);
        head.append(make(
          'div',
          'wb-archive-attempt-meta',
          `${range.join(' — ')}${duration ? ` · 跨度 ${duration}` : ''}`,
        ));
        const ac = attempt.counts || {};
        const metaBits = [
          `原话 ${Number(ac.user_messages || 0)}`,
          `回答 ${Number(ac.assistant_messages || 0)}`,
          `笔记 ${Number(ac.notes || 0)}`,
          `快照 ${Number(ac.snapshots || 0)}`,
          `新增笔迹 ${Number(ac.strokes_recorded || 0)}`,
          `擦除 ${Number(ac.erases_recorded || 0)}`,
          `撤销 ${Number(ac.undos_recorded || 0)}`,
          `重做 ${Number(ac.redos_recorded || 0)}`,
        ];
        head.append(make('div', 'wb-archive-attempt-stats', metaBits.join(' · ')));
        if (attempt.meta && attempt.meta.gaps) {
          head.append(make('div', 'wb-archive-legacy-note', attempt.meta.gaps));
        }
        section.append(head);
        const itemsBox = make('div', 'wb-archive-attempt-items');
        const items = byBoard.get(boardId) || [];
        if (!items.length) {
          itemsBox.append(make('div', 'wb-archive-empty is-small', '这一页暂时没有文字、笔记或快照记录。'));
        } else {
          items.forEach((item) => {
            if (item.type === 'event' && (item.kind === 'legacy_import' || item.kind === 'board_open')) return;
            appendTimelineItem(itemsBox, item);
          });
        }
        section.append(itemsBox);
        timelineEl.append(section);
      });
    }

    async function refresh() {
      const boardId = String(getBoardId() || '').trim();
      const token = (loadToken += 1);
      if (!boardId) {
        renderEmpty('请先打开一张白板。');
        return;
      }
      if (timelineEl && !currentData) {
        timelineEl.replaceChildren(make('div', 'wb-archive-empty', '正在读取思考档案…'));
      }
      try {
        const resp = await archiveFetch(`/api/whiteboards/${encodeURIComponent(boardId)}/archive?limit=500`);
        const data = await resp.json().catch(() => ({}));
        if (token !== loadToken) return;
        if (!resp.ok || data.ok === false) {
          if (timelineEl) timelineEl.replaceChildren(make('div', 'wb-archive-empty is-error', data.error || `读取档案失败（HTTP ${resp.status}）`));
          return;
        }
        renderArchive(data);
      } catch (err) {
        if (token !== loadToken) return;
        if (timelineEl) timelineEl.replaceChildren(make('div', 'wb-archive-empty is-error', err.message || '读取档案失败，请稍后重试'));
      }
    }

    async function saveNote() {
      const boardId = String(getBoardId() || '').trim();
      if (!boardId || !noteInputEl) return;
      const text = String(noteInputEl.value || '').trim();
      if (!text) {
        showToast('先写下一点想法再记入档案', 'info');
        noteInputEl.focus();
        return;
      }
      let kind = String(noteKindEl?.value || 'thought');
      if (!NOTE_KIND_LABELS[kind]) kind = 'thought';
      const isPrivate = kind === 'private' || Boolean(notePrivateEl?.checked);
      if (noteSaveBtn) noteSaveBtn.disabled = true;
      try {
        const resp = await archiveFetch(`/api/whiteboards/${encodeURIComponent(boardId)}/archive/notes`, {
          method: 'POST',
          body: JSON.stringify({ kind, text, private: isPrivate }),
        });
        const data = await resp.json().catch(() => ({}));
        if (!resp.ok || data.ok === false) throw new Error(data.error || '保存笔记失败');
        noteInputEl.value = '';
        if (notePrivateEl) notePrivateEl.checked = false;
        showToast(isPrivate ? '私念已只保存在本机档案' : '已记入思考档案', 'success');
        await refresh();
      } catch (err) {
        showToast(err.message || '保存笔记失败', 'error');
      } finally {
        if (noteSaveBtn) noteSaveBtn.disabled = false;
      }
    }

    function renderSearchResults(data, query) {
      if (!searchResultsEl) return;
      searchResultsEl.replaceChildren();
      const hits = Array.isArray(data?.hits) ? data.hits : [];
      const header = make('div', 'wb-archive-search-head');
      header.append(make('span', '', `找到 ${hits.length} 条与「${query}」相关的记录`));
      const closeBtn2 = make('button', 'wb-archive-mini-btn', '收起');
      closeBtn2.type = 'button';
      closeBtn2.addEventListener('click', () => {
        searchResultsEl.hidden = true;
        searchResultsEl.replaceChildren();
      });
      header.append(closeBtn2);
      searchResultsEl.append(header);
      if (!hits.length) {
        searchResultsEl.append(make('div', 'wb-archive-empty is-small', '没有找到相关记录。换个词，或去记一条新想法。'));
        return;
      }
      hits.forEach((hit) => {
        const row = make('button', 'wb-archive-search-hit');
        row.type = 'button';
        const top = make('span', 'wb-archive-search-hit-top');
        const label = hit.kind === 'note'
          ? `笔记 · ${NOTE_KIND_LABELS[hit.role_kind] || hit.role_kind || '随记'}${hit.private ? ' · 仅本机' : ''}`
          : (hit.role === 'user' ? '我 · 原话' : '随堂老师 · AI 回答');
        top.append(make('strong', '', label));
        top.append(make('span', 'wb-archive-search-question', hit.question_label || ''));
        top.append(make('time', 'wb-archive-time', formatTime(hit.at)));
        row.append(top);
        row.append(make('span', 'wb-archive-search-snippet', hit.snippet || hit.text || ''));
        row.addEventListener('click', () => {
          if (hit.board_id && hit.board_id !== getBoardId()) {
            onJumpBoard(hit.board_id);
          }
          searchResultsEl.hidden = true;
        });
        searchResultsEl.append(row);
      });
      searchResultsEl.hidden = false;
    }

    async function runSearch() {
      const q = String(searchInputEl?.value || '').trim();
      if (!q) {
        if (searchResultsEl) {
          searchResultsEl.hidden = true;
          searchResultsEl.replaceChildren();
        }
        return;
      }
      try {
        const resp = await archiveFetch(`/api/whiteboards/archive/search?q=${encodeURIComponent(q)}&limit=40`);
        const data = await resp.json().catch(() => ({}));
        if (!resp.ok || data.ok === false) throw new Error(data.error || '搜索失败');
        renderSearchResults(data, q);
      } catch (err) {
        showToast(err.message || '搜索档案失败', 'error');
      }
    }

    async function exportArchive() {
      const boardId = String(getBoardId() || '').trim();
      if (!boardId) return;
      try {
        const checkbox = $('wbArchiveIncludePrivate');
        const includePrivate = Boolean(checkbox?.checked);
        if (checkbox) checkbox.checked = false;
        if (includePrivate && !root.confirm('导出文件将包含仅本机的私念、原话和板书，请妥善保管。继续导出？')) return;
        if (client?.retry && !(await client.retry()).ok) throw new Error('尚有记录未同步，请重试后再导出');
        const suffix = includePrivate ? '?include_private=1' : '';
        const resp = await archiveFetch(`/api/whiteboards/${encodeURIComponent(boardId)}/archive/export${suffix}`);
        if (!resp.ok) {
          const data = await resp.json().catch(() => ({}));
          throw new Error(data.error || '导出失败');
        }
        const blob = await resp.blob();
        let filename = '思考档案.zip';
        const disposition = resp.headers.get('Content-Disposition') || '';
        const star = /filename\*=UTF-8''([^;]+)/i.exec(disposition);
        if (star) {
          try {
            filename = decodeURIComponent(star[1]);
          } catch (_) {
            /* keep fallback */
          }
        }
        const url = URL.createObjectURL(blob);
        const link = doc.createElement('a');
        link.href = url;
        link.download = includePrivate ? ('含私念-' + filename) : filename;
        doc.body.appendChild(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1500);
        showToast('已导出 Markdown 思考档案（含板书快照）', 'success');
      } catch (err) {
        showToast(err.message || '导出档案失败', 'error');
      }
    }

    async function requestSnapshot() {
      if (!onSnapshotRequest || busySnapshot) return;
      busySnapshot = true;
      if (snapshotBtn) snapshotBtn.disabled = true;
      if (statusEl) statusEl.textContent = '正在记下此刻板书…';
      try {
        await onSnapshotRequest();
        await refresh();
      } catch (err) {
        showToast(err.message || '记录板书快照失败', 'error');
      } finally {
        busySnapshot = false;
        if (snapshotBtn) snapshotBtn.disabled = false;
        if (client) renderStatus(client.status());
      }
    }

    btnEl.addEventListener('click', () => setPanelOpen(panelEl.hidden));
    closeBtn?.addEventListener('click', () => setPanelOpen(false));
    refreshBtn?.addEventListener('click', async () => { await client?.retry?.(); await refresh(); });
    exportBtn?.addEventListener('click', () => { void exportArchive(); });
    snapshotBtn?.addEventListener('click', () => { void requestSnapshot(); });
    noteSaveBtn?.addEventListener('click', () => { void saveNote(); });
    noteKindEl?.addEventListener('change', () => {
      if (noteKindEl.value === 'private' && notePrivateEl) notePrivateEl.checked = true;
    });
    noteInputEl?.addEventListener('keydown', (evt) => {
      if (evt.isComposing) return;
      if ((evt.ctrlKey || evt.metaKey) && evt.key === 'Enter') {
        evt.preventDefault();
        void saveNote();
      }
    });
    searchBtn?.addEventListener('click', () => { void runSearch(); });
    searchInputEl?.addEventListener('keydown', (evt) => {
      if (evt.isComposing) return;
      if (evt.key === 'Enter') {
        evt.preventDefault();
        void runSearch();
      }
    });
    doc.addEventListener('keydown', (evt) => {
      if (evt.key === 'Escape' && !panelEl.hidden) {
        setPanelOpen(false);
      }
    });

    if (client && typeof client.subscribeStatus === 'function') {
      client.subscribeStatus(renderStatus);
    } else {
      renderStatus({ pending: 0, lastError: '' });
    }

    return {
      open: () => setPanelOpen(true),
      close: () => setPanelOpen(false),
      toggle: () => setPanelOpen(panelEl.hidden),
      refresh,
      refreshIfOpen: () => {
        if (!panelEl.hidden) void refresh();
      },
      getData: () => currentData,
    };
  }

  return {
    OUTBOX_KEY,
    SEQ_KEY,
    STATUS_EVENT,
    ALLOWED_KINDS,
    createArchiveClient,
    mountArchivePanel,
    formatTime,
    formatDurationMs,
  };
});
