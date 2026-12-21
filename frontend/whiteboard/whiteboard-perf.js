/* 题有据白板启动性能度量、预算门禁与 IndexedDB Stale-While-Revalidate 缓存（#95）。 */
(function (root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.WhiteboardPerf = api;
  }
})(typeof globalThis !== 'undefined' ? globalThis : window, function (root) {
  'use strict';

  const STAGE_ORDER = [
    'wb:boot:start',
    'wb:dom:ready',
    'wb:editor:mounted',
    'wb:board:fetched',
    'wb:strokes:hydrated',
    'wb:first:frame',
    'wb:interactive',
  ];

  const BUDGET_MS = {
    shellVisible: 150,
    blankInteractive: 300,
    mediumHydrate: 800,
    largeInteractive: 1000,
    largeHydrate: 2000,
    cachedSwitch: 200,
  };

  const IDB_NAME = 'tiyouju_wb_cache_v1';
  const IDB_STORE = 'boards';
  const IDB_META_STORE = 'meta';
  const IDB_MAX_ENTRIES = 24;

  function nowMs() {
    if (root && root.performance && typeof root.performance.now === 'function') {
      return root.performance.now();
    }
    return Date.now();
  }

  function createPerfTracker({ perfEnabled = false } = {}) {
    const marks = Object.create(null);
    const meta = {
      enabled: Boolean(perfEnabled),
      editorMounts: 0,
      editorReuses: 0,
      cacheHit: false,
      hydrateMode: 'none',
      strokeCount: 0,
      switchCount: 0,
      backgroundSaves: 0,
      logged: false,
    };

    function mark(name) {
      const t = Math.round(nowMs() * 100) / 100;
      marks[name] = t;
      try {
        if (root && root.performance && typeof root.performance.mark === 'function') {
          root.performance.mark(name);
        }
      } catch (_) {
        /* ignore performance.mark unavailable */
      }
      return t;
    }

    function resetForSwitch() {
      meta.switchCount += 1;
      meta.cacheHit = false;
      meta.hydrateMode = 'none';
      meta.logged = false;
      mark('wb:boot:start');
      mark('wb:dom:ready');
    }

    function diff(startName, endName) {
      if (marks[startName] === undefined || marks[endName] === undefined) return null;
      return Math.max(0, Math.round((marks[endName] - marks[startName]) * 100) / 100);
    }

    function report() {
      const durations = {
        bootToDom: diff('wb:boot:start', 'wb:dom:ready'),
        domToEditor: diff('wb:dom:ready', 'wb:editor:mounted'),
        bootToFirstFrame: diff('wb:boot:start', 'wb:first:frame'),
        bootToFetched: diff('wb:boot:start', 'wb:board:fetched'),
        fetchedToHydrated: diff('wb:board:fetched', 'wb:strokes:hydrated'),
        bootToInteractive: diff('wb:boot:start', 'wb:interactive'),
      };
      const overBudget = [];
      if (durations.bootToFirstFrame !== null && durations.bootToFirstFrame > BUDGET_MS.shellVisible) {
        overBudget.push({ metric: 'bootToFirstFrame', actual: durations.bootToFirstFrame, budget: BUDGET_MS.shellVisible });
      }
      if (durations.bootToInteractive !== null) {
        const limit = meta.cacheHit
          ? BUDGET_MS.cachedSwitch
          : (meta.strokeCount >= 500 ? BUDGET_MS.largeInteractive : (meta.strokeCount > 0 ? BUDGET_MS.mediumHydrate : BUDGET_MS.blankInteractive));
        if (durations.bootToInteractive > limit) {
          overBudget.push({ metric: 'bootToInteractive', actual: durations.bootToInteractive, budget: limit });
        }
      }
      return {
        enabled: meta.enabled,
        stages: STAGE_ORDER.slice(),
        marks: { ...marks },
        durations,
        budget: { ...BUDGET_MS },
        editorMounts: meta.editorMounts,
        editorReuses: meta.editorReuses,
        cacheHit: meta.cacheHit,
        hydrateMode: meta.hydrateMode,
        strokeCount: meta.strokeCount,
        switchCount: meta.switchCount,
        backgroundSaves: meta.backgroundSaves,
        overBudget,
      };
    }

    function flushConsoleLog() {
      if (!meta.enabled || meta.logged) return;
      meta.logged = true;
      const snap = report();
      try {
        if (typeof console !== 'undefined') {
          if (typeof console.table === 'function') {
            console.log('[wb:perf]', {
              mode: snap.hydrateMode,
              cacheHit: snap.cacheHit,
              editorMounts: snap.editorMounts,
              editorReuses: snap.editorReuses,
              strokes: snap.strokeCount,
            });
            console.table(snap.durations);
          } else {
            console.log('[wb:perf]', JSON.stringify(snap));
          }
          if (snap.overBudget.length > 0 && typeof console.warn === 'function') {
            console.warn('[wb:perf] over budget:', snap.overBudget);
          }
        }
      } catch (_) {
        /* ignore console failure */
      }
    }

    return {
      mark,
      resetForSwitch,
      report,
      flushConsoleLog,
      recordEditorMount() { meta.editorMounts += 1; },
      recordEditorReuse() { meta.editorReuses += 1; },
      recordBackgroundSave() { meta.backgroundSaves += 1; },
      setCacheHit(val) { meta.cacheHit = Boolean(val); },
      setHydrateMode(mode) { meta.hydrateMode = String(mode || 'none'); },
      setStrokeCount(n) { meta.strokeCount = Math.max(0, Number(n) || 0); },
    };
  }

  function scheduleIdleTask(fn, { timeout = 800, fallbackDelay = 48 } = {}) {
    if (typeof fn !== 'function') return () => {};
    if (root && typeof root.requestIdleCallback === 'function') {
      const id = root.requestIdleCallback(() => fn(), { timeout });
      return () => {
        if (typeof root.cancelIdleCallback === 'function') root.cancelIdleCallback(id);
      };
    }
    const timer = setTimeout(() => fn(), fallbackDelay);
    return () => clearTimeout(timer);
  }

  function createBoardCache(idbOverride = null) {
    const idb = idbOverride || (root && root.indexedDB) || null;
    let dbPromise = null;

    function openDb() {
      if (!idb || typeof idb.open !== 'function') return Promise.resolve(null);
      if (dbPromise) return dbPromise;
      dbPromise = new Promise((resolve) => {
        try {
          const req = idb.open(IDB_NAME, 1);
          req.onupgradeneeded = () => {
            const db = req.result;
            if (!db.objectStoreNames.contains(IDB_STORE)) {
              db.createObjectStore(IDB_STORE, { keyPath: 'id' });
            }
            if (!db.objectStoreNames.contains(IDB_META_STORE)) {
              db.createObjectStore(IDB_META_STORE, { keyPath: 'key' });
            }
          };
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => resolve(null);
        } catch (_) {
          resolve(null);
        }
      });
      return dbPromise;
    }

    async function get(boardId) {
      if (!boardId) return null;
      const db = await openDb();
      if (!db) return null;
      return new Promise((resolve) => {
        try {
          const tx = db.transaction(IDB_STORE, 'readonly');
          const req = tx.objectStore(IDB_STORE).get(String(boardId));
          req.onsuccess = () => resolve(req.result || null);
          req.onerror = () => resolve(null);
        } catch (_) {
          resolve(null);
        }
      });
    }

    async function getLatestForPub(publicationId) {
      if (!publicationId) return null;
      const db = await openDb();
      if (!db) return null;
      const latestId = await new Promise((resolve) => {
        try {
          const tx = db.transaction(IDB_META_STORE, 'readonly');
          const req = tx.objectStore(IDB_META_STORE).get(`pub:${publicationId}`);
          req.onsuccess = () => resolve(req.result?.boardId || null);
          req.onerror = () => resolve(null);
        } catch (_) {
          resolve(null);
        }
      });
      return latestId ? get(latestId) : null;
    }

    async function put(boardData) {
      if (!boardData || !boardData.id) return false;
      const db = await openDb();
      if (!db) return false;
      const snapshot = {
        id: String(boardData.id),
        publication_id: boardData.publication_id || null,
        title: boardData.title || '',
        paper_style: boardData.paper_style || 'blank',
        stroke_count: Number(boardData.stroke_count || 0),
        has_preview: Boolean(boardData.has_preview),
        preview_url: boardData.preview_url || '',
        created_at: boardData.created_at || '',
        updated_at: boardData.updated_at || '',
        svg: typeof boardData.svg === 'string' ? boardData.svg : '',
        scene_json: boardData.scene_json || null,
        companion_state: boardData.companion_state || {},
        question: boardData.question || null,
        siblings: Array.isArray(boardData.siblings) ? boardData.siblings : [],
        cached_at: Date.now(),
      };
      return new Promise((resolve) => {
        try {
          const tx = db.transaction([IDB_STORE, IDB_META_STORE], 'readwrite');
          const store = tx.objectStore(IDB_STORE);
          store.put(snapshot);
          if (snapshot.publication_id) {
            tx.objectStore(IDB_META_STORE).put({
              key: `pub:${snapshot.publication_id}`,
              boardId: snapshot.id,
              cached_at: snapshot.cached_at,
            });
          }
          // Keep recency in the same transaction. Read only keys, never the
          // entire set of SVGs and scene snapshots, including on older caches.
          const meta = tx.objectStore(IDB_META_STORE);
          const lru = meta.get('recentBoards');
          const keys = store.getAllKeys();
          keys.onsuccess = () => {
            const remaining = new Set(keys.result);
            remaining.delete(snapshot.id);
            const known = (lru.result?.ids || []).filter(id => remaining.delete(id));
            const ids = [...remaining, ...known, snapshot.id];
            while (ids.length > IDB_MAX_ENTRIES) store.delete(ids.shift());
            meta.put({ key: 'recentBoards', ids });
          };
          tx.onabort = () => resolve(false);
          tx.oncomplete = () => resolve(true);
          tx.onerror = () => resolve(false);
        } catch (_) {
          resolve(false);
        }
      });
    }

    return { get, getLatestForPub, put };
  }

  function isServerBoardNewer(cached, fresh) {
    if (!cached || !fresh) return true;
    if (String(cached.id || '') !== String(fresh.id || '')) return true;
    if (String(cached.updated_at || '') !== String(fresh.updated_at || '')) return true;
    if (Number(cached.stroke_count || 0) !== Number(fresh.stroke_count || 0)) return true;
    if (String(cached.paper_style || 'blank') !== String(fresh.paper_style || 'blank')) return true;
    return false;
  }

  function installElementListCache(image) {
    if (!image || typeof image.getAllElements !== 'function' || image.__wbElementListCacheInstalled) return;
    image.__wbElementListCacheInstalled = true;
    const rawGetAllElements = image.getAllElements.bind(image);
    let cached = null;
    image.getAllElements = function () {
      if (!cached) cached = rawGetAllElements();
      return cached;
    };
    for (const hookName of ['onElementAdded', 'onDestroyElement']) {
      const original = image[hookName];
      if (typeof original !== 'function') continue;
      image[hookName] = function () {
        cached = null;
        return original.apply(this, arguments);
      };
    }
    // loadFromSVG/loadSaveData 等直接走队列或 addComponentDirectly，也会经过 onElementAdded；
    // 这里再包一层 queueRerenderOf 防止仅在重排 zIndex 时漏掉失效。
    if (typeof image.queueRerenderOf === 'function') {
      const originalQueue = image.queueRerenderOf;
      image.queueRerenderOf = function () {
        cached = null;
        return originalQueue.apply(this, arguments);
      };
    }
  }

  return {
    STAGE_ORDER,
    BUDGET_MS,
    createPerfTracker,
    scheduleIdleTask,
    createBoardCache,
    isServerBoardNewer,
    installElementListCache,
  };
});
