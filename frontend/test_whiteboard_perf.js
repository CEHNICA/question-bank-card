const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");
const WhiteboardPerf = require("./whiteboard/whiteboard-perf.js");

function createFakeIndexedDb() {
  const stores = { boards: new Map(), meta: new Map() };
  const makeReq = (value) => {
    const req = { result: value, onsuccess: null, onerror: null };
    queueMicrotask(() => { if (req.onsuccess) req.onsuccess(); });
    return req;
  };
  const db = {
    objectStoreNames: { contains: (name) => Object.prototype.hasOwnProperty.call(stores, name) },
    createObjectStore: (name) => { if (!stores[name]) stores[name] = new Map(); },
    transaction: (names) => {
      const tx = {
        oncomplete: null,
        onerror: null,
        objectStore: (storeName) => {
          const map = stores[storeName];
          const keyField = storeName === "boards" ? "id" : "key";
          return {
            get: (k) => makeReq(map.get(k)),
            put: (v) => { map.set(v[keyField], v); return makeReq(v[keyField]); },
            delete: (k) => { map.delete(k); return makeReq(undefined); },
            getAllKeys: () => makeReq([...map.keys()]),
          };
        },
      };
      void names;
      queueMicrotask(() => { if (tx.oncomplete) tx.oncomplete(); });
      return tx;
    },
  };
  return {
    stores,
    open: () => {
      const req = { result: db, onupgradeneeded: null, onsuccess: null, onerror: null };
      queueMicrotask(() => {
        if (req.onupgradeneeded) req.onupgradeneeded();
        if (req.onsuccess) req.onsuccess();
      });
      return req;
    },
  };
}

test("#95 A+H: all 7 perf marks, report durations, and budget enforcement", () => {
  const tracker = WhiteboardPerf.createPerfTracker({ perfEnabled: true });
  WhiteboardPerf.STAGE_ORDER.forEach((stage) => tracker.mark(stage));
  tracker.recordEditorMount();
  for (let i = 0; i < 5; i += 1) tracker.recordEditorReuse();
  tracker.setCacheHit(true);
  tracker.setHydrateMode("json");
  tracker.setStrokeCount(100);

  const report = tracker.report();
  assert.deepEqual(report.stages, [
    "wb:boot:start",
    "wb:dom:ready",
    "wb:editor:mounted",
    "wb:board:fetched",
    "wb:strokes:hydrated",
    "wb:first:frame",
    "wb:interactive",
  ]);
  assert.equal(report.editorMounts, 1);
  assert.equal(report.editorReuses, 5);
  assert.equal(report.cacheHit, true);
  assert.equal(report.hydrateMode, "json");
  assert.equal(report.budget.shellVisible, 150);
  assert.equal(report.budget.blankInteractive, 300);
  assert.equal(report.budget.mediumHydrate, 800);
  assert.equal(report.budget.cachedSwitch, 200);
  assert.equal(typeof report.durations.bootToInteractive, "number");
  assert.equal(report.overBudget.length, 0);
});

test("#95 F: IndexedDB board cache supports put/get/getLatestForPub, SWR freshness check, and 24-entry LRU cap", async () => {
  const fakeIdb = createFakeIndexedDb();
  const cache = WhiteboardPerf.createBoardCache(fakeIdb);

  const boardA = {
    id: "board-a",
    publication_id: "pub-1",
    title: "草稿 A",
    paper_style: "grid",
    stroke_count: 12,
    updated_at: "2026-12-15T01:00:00Z",
    scene_json: { version: 1, elements: [{ name: "stroke", id: "s1", data: [] }] },
    svg: "<svg></svg>",
  };
  await cache.put(boardA);

  const got = await cache.get("board-a");
  assert.equal(got.id, "board-a");
  assert.equal(got.stroke_count, 12);
  assert.deepEqual(got.scene_json.elements.length, 1);

  const byPub = await cache.getLatestForPub("pub-1");
  assert.equal(byPub.id, "board-a");

  assert.equal(WhiteboardPerf.isServerBoardNewer(got, { ...boardA }), false);
  assert.equal(
    WhiteboardPerf.isServerBoardNewer(got, { ...boardA, updated_at: "2026-12-15T01:05:00Z", stroke_count: 15 }),
    true,
  );

  // LRU eviction caps cache at 24 boards
  for (let i = 0; i < 30; i += 1) {
    await cache.put({ id: `board-${i}`, stroke_count: i, updated_at: `2026-12-15T02:${String(i).padStart(2, "0")}:00Z` });
  }
  assert.equal(fakeIdb.stores.boards.size, 24);
  assert.equal(await cache.get("board-a"), null);
  await cache.put({ id: "board-6", stroke_count: 17 });
  await cache.put({ id: "board-30" });
  assert.equal((await cache.get("board-6")).stroke_count, 17);
  assert.equal(await cache.get("board-7"), null);
});

test("#95 B+C+D+E+Supplement: whiteboard.js wires editor reuse, async dirty save, JSON hydration, toSVGAsync, and idle deferral", () => {
  const wbJs = fs.readFileSync(path.join(root, "frontend/whiteboard/whiteboard.js"), "utf8");
  const wbHtml = fs.readFileSync(path.join(root, "frontend/whiteboard/index.html"), "utf8");
  const urlsPy = fs.readFileSync(path.join(root, "backend/qb_server/urls.py"), "utf8");
  const backendPy = fs.readFileSync(path.join(root, "backend/core/library_whiteboard.py"), "utf8");

  assert.match(wbHtml, /\/whiteboard-perf\.js/, "index.html loads whiteboard-perf.js");
  assert.match(wbHtml, /id="wbSyncBar"/, "index.html renders thin revalidation sync bar");
  assert.match(urlsPy, /"whiteboard-perf\.js"/, "urls.py serves whiteboard-perf.js");
  assert.match(backendPy, /def _read_scene_json\(/, "backend reads scene.json fast snapshot");
  assert.match(backendPy, /def _write_scene_json\(/, "backend persists scene.json fast snapshot");

  assert.match(wbJs, /window\.__wbPerf\s*=/, "exposes window.__wbPerf()");
  assert.match(wbJs, /function softResetEditorInstance\(/, "implements soft-reset editor reuse without remove/innerHTML");
  assert.match(wbJs, /if \(state\.editor && !forceRebuild && softResetEditorInstance\(state\.editor\)\)/, "mountEditor reuses existing instance");
  assert.doesNotMatch(wbJs, /if \(state\.dirty\) await saveCurrentBoard\(/, "loadBoardById/openOrCreate must NOT serially await dirty save");
  assert.match(wbJs, /if \(state\.dirty\) flushDirtyBoardInBackground\(\)/, "dirty save runs in background without blocking board switch");
  assert.match(wbJs, /toSVGAsync\(/, "uses js-draw toSVGAsync for non-blocking SVG generation");
  assert.match(wbJs, /function serializeBoardSceneJson\(/, "serializes structured JSON elements via js-draw serialize()");
  assert.match(wbJs, /function hydrateEditorFromSceneJson\(/, "hydrates via AbstractComponent.deserialize + single uniteCommands batch");
  assert.match(wbJs, /scheduleIdleTask\(/, "defers non-critical setup to idle period after first paint");
});

test("board PUTs are ordered per page, reject wrong acknowledgements and recover on retry", async () => {
  const src = fs.readFileSync(path.join(root, "frontend/whiteboard/whiteboard.js"), "utf8");
  const saving = src.slice(src.indexOf("  const boardWrites ="), src.indexOf("  function scheduleAutoSave()"));
  const calls = [];
  let resume;
  const first = new Promise(resolve => { resume = resolve; });
  const api = async (url, opts) => {
    const id = url.split("/").pop();
    const { n } = JSON.parse(opts.body);
    calls.push(id + n);
    assert.notEqual(opts.keepalive, true);
    if (n === 1) await first;
    return { board: { id: n === 4 ? "wrong" : id } };
  };
  const save = new Function("apiJson", saving + "\nreturn writeBoard;")(api);
  const a = save("pageA", {n:1});
  const b = save("pageA", {n:2});
  await save("pageB", {n:3});
  assert.deepEqual(calls, ["pageA1", "pageB3"]);
  resume();
  await Promise.all([a,b]);
  assert.deepEqual(calls, ["pageA1", "pageB3", "pageA2"]);
  await assert.rejects(save("pageA", {n:4}), /保存确认/);
  await save("pageA", {n:5});
  const leaving = src.slice(src.indexOf("  function flushDirtyBoardInBackground()"), src.indexOf("  async function saveCurrentBoard("));
  assert.doesNotMatch(leaving, /keepalive:\s*true/);
  assert.match(leaving, /writeBoard\(outgoingId, body\)/);
});

test("白板元素列表缓存：重复读取复用，增删与重排后失效", () => {
  let listCalls = 0;
  let added = 0;
  const image = {
    items: ["a"],
    getAllElements() {
      listCalls += 1;
      return this.items.slice();
    },
    onElementAdded() { added += 1; },
    onDestroyElement() { added -= 1; },
    queueRerenderOf() {},
  };
  WhiteboardPerf.installElementListCache(image);
  WhiteboardPerf.installElementListCache(image);
  assert.deepEqual(image.getAllElements(), ["a"]);
  assert.deepEqual(image.getAllElements(), ["a"]);
  assert.equal(listCalls, 1, "同一版本元素列表只遍历一次");
  image.items.push("b");
  image.onElementAdded("b");
  assert.deepEqual(image.getAllElements(), ["a", "b"]);
  assert.equal(listCalls, 2, "新增元素后重新遍历");
  assert.equal(added, 1, "原有钩子仍被调用");
  image.items = ["b", "a"];
  image.queueRerenderOf({});
  assert.deepEqual(image.getAllElements(), ["b", "a"]);
  assert.equal(listCalls, 3, "重排 zIndex 后重新遍历");
  image.items = [];
  image.onDestroyElement("a");
  assert.deepEqual(image.getAllElements(), []);
  assert.equal(listCalls, 4, "删除元素后重新遍历");
});

test("书写过程复用 pointerdown 测得的舞台矩形，抬笔/取消/窗口缩放后失效", () => {
  const wbJs = fs.readFileSync(path.join(root, "frontend/whiteboard/whiteboard.js"), "utf8");
  assert.match(wbJs, /state\.stagePointerRect = els\.canvasStage\.getBoundingClientRect\(\)/);
  assert.match(wbJs, /const rect = state\.stagePointerRect \|\| els\.canvasStage\.getBoundingClientRect\(\)/);
  assert.match(wbJs, /window\.addEventListener\('pointercancel'[\s\S]{0,160}state\.stagePointerRect = null;/);
  assert.match(wbJs, /window\.addEventListener\('pointerup'[\s\S]{0,200}state\.stagePointerRect = null;/);
  assert.match(wbJs, /window\.addEventListener\('resize',\s*\(\)\s*=>\s*\{\s*state\.stagePointerRect = null;/);
});
