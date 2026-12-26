const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");
const Archive = require("./whiteboard/whiteboard-archive.js");

function memoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    map,
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => { map.set(key, String(value)); },
    removeItem: (key) => { map.delete(key); },
  };
}

function jsonResponse(status, data) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => data,
    headers: { get: () => "" },
  };
}

test("P0 档案：白板页面/样式/脚本已接入思考档案按钮与抽屉", () => {
  const html = fs.readFileSync(path.join(root, "frontend/whiteboard/index.html"), "utf8");
  const css = fs.readFileSync(path.join(root, "frontend/whiteboard/whiteboard.css"), "utf8");
  const js = fs.readFileSync(path.join(root, "frontend/whiteboard/whiteboard.js"), "utf8");
  const archiveJs = fs.readFileSync(path.join(root, "frontend/whiteboard/whiteboard-archive.js"), "utf8");
  assert.match(html, /<script defer src="\/whiteboard-archive\.js\?v=3"><\/script>/);
  assert.match(html, /<button id="wbArchiveBtn"/);
  assert.match(html, /<aside id="wbArchivePanel"[^>]*hidden>/);
  assert.match(html, /id="wbArchiveNoteInput"/);
  assert.match(html, /id="wbArchiveSearchInput"/);
  assert.match(html, /id="wbArchiveExportBtn"/);
  assert.match(html, /id="wbArchiveSnapshotBtn"/);
  assert.match(html, /id="wbArchiveStatus"/);
  assert.match(html, /id="wbArchiveDot"/);
  assert.match(css, /\.wb-archive\s*\{/);
  assert.match(css, /\.wb-archive\[hidden\]\s*\{/);
  assert.match(css, /\.wb-archive-item\.is-user/);
  assert.match(css, /\.wb-archive-item\.is-note\.is-private/);
  assert.match(archiveJs, /tiyouju_wb_thinking_archive_outbox_v1/);
  assert.match(archiveJs, /keepalive: true/);
  // whiteboard.js wiring
  assert.match(js, /initArchiveRuntime\(\);/);
  assert.match(js, /archiveSetBoard\(boardData, \{ fromCache \}\)/);
  assert.match(js, /wasRedo \? 'redo' : 'done'/);
  assert.match(js, /stackUpdateType\) === 2/);
  assert.match(js, /archiveRecordBoardChange\('undo'\)/);
  assert.doesNotMatch(js, /EditorEventType\.CommandRedone/);
  assert.match(js, /archive_snapshot: 'leave'/);
  assert.match(js, /archiveSnapshot = '', archiveLabel = ''/);
  assert.match(js, /archive_snapshot = archiveReason/);
  assert.match(js, /archiveLastSnapshotAt/);
});

test("P0 档案客户端：事件入队、去重确认并清空 outbox", async () => {
  const storage = memoryStorage();
  const calls = [];
  const statuses = [];
  const client = Archive.createArchiveClient({
    storage,
    autoTimer: false,
    now: () => 1000,
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      const body = JSON.parse(init.body);
      return jsonResponse(200, { ok: true, accepted_ids: body.events.map((e) => e.event_id), inserted: body.events.length, duplicates: 0, rejected: [] });
    },
  });
  client.subscribeStatus((s) => statuses.push(s));
  client.setBoard("board-1");
  const e1 = client.record("board_open", { title: "草稿 1" });
  const e2 = client.record("stroke_add", { added: 1, added_elements: [{ id: "a1" }] });
  assert.ok(e1.event_id);
  assert.equal(e1.seq, 1);
  assert.equal(e2.seq, 2);
  assert.equal(client.pendingCount(), 2);
  assert.equal(Archive.createArchiveClient({storage, autoTimer:false}).pendingCount(), 2);
  assert.equal(statuses[statuses.length - 1].pending, 2);

  const result = await client.flush();
  assert.equal(result.ok, true);
  assert.equal(result.pending, 0);
  assert.equal(client.pendingCount(), 0);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "/api/whiteboards/board-1/archive/events");
  assert.equal(calls[0].init.headers["X-QB-Request"], "1");
  assert.equal(calls[0].init.headers["Content-Type"], "application/json");
  const sent = JSON.parse(calls[0].init.body);
  assert.equal(sent.events.length, 2);
  assert.equal(sent.events[0].kind, "board_open");
  assert.equal(sent.events[0].board_id, undefined);
  assert.equal(sent.events[1].seq, 2);
  assert.equal(Archive.createArchiveClient({storage, autoTimer:false}).pendingCount(), 0);
});

test("P0 档案客户端：断网/失败保留 outbox，指数退避，重启后补发不丢", async () => {
  const storage = memoryStorage();
  const now = 10000;
  const mode = "fail";
  const calls = [];
  const client = Archive.createArchiveClient({
    storage,
    autoTimer: false,
    now: () => now,
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      if (mode === "fail") throw new Error("offline");
      const body = JSON.parse(init.body);
      return jsonResponse(200, { ok: true, accepted_ids: body.events.map((e) => e.event_id) });
    },
  });
  client.setBoard("board-1");
  const ev = client.record("stroke_erase", { removed: 2 });
  const failed = await client.flush();
  assert.equal(failed.ok, false);
  assert.equal(client.pendingCount(), 1);
  assert.match(client.status().lastError, /offline/);
  assert.equal(client.status().retrying, true);

  // Within backoff window: no new request is sent.
  const before = calls.length;
  const early = await client.flush();
  assert.equal(early.retrying, true);
  assert.equal(calls.length, before);

  // Simulate a page reload: a new client reads the persisted outbox and resends the same event_id.
  const reloaded = Archive.createArchiveClient({
    storage,
    autoTimer: false,
    now: () => now,
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      const body = JSON.parse(init.body);
      return jsonResponse(200, { ok: true, accepted_ids: body.events.map((e) => e.event_id) });
    },
  });
  assert.equal(reloaded.pendingCount(), 1);
  assert.equal(reloaded._outbox()[0].event_id, ev.event_id);
  const ok = await reloaded.flush();
  assert.equal(ok.ok, true);
  assert.equal(reloaded.pendingCount(), 0);
  const resent = JSON.parse(calls[calls.length - 1].init.body);
  assert.equal(resent.events[0].event_id, ev.event_id);
});

test("P0 档案客户端：被拒绝的事件保留待重试，其余按确认清空，多页分批发送", async () => {
  const storage = memoryStorage();
  const sentBoards = [];
  const client = Archive.createArchiveClient({
    storage,
    autoTimer: false,
    now: () => 2000,
    fetchImpl: async (url, init) => {
      const body = JSON.parse(init.body);
      sentBoards.push({ url, ids: body.events.map((e) => e.event_id), kinds: body.events.map((e) => e.kind) });
      return jsonResponse(200, {
        ok: true,
        accepted_ids: body.events.filter((e) => e.event_id !== "poison").map((e) => e.event_id),
        rejected: body.events.some((e) => e.event_id === "poison") ? [{ event_id: "poison", error: "bad" }] : [],
      });
    },
  });
  client.setBoard("board-a");
  client.record("board_open", {}, { eventId: "poison" });
  client.record("stroke_add", { added: 1 }, { eventId: "good-a" });
  client.record("board_open", {}, { boardId: "board-b", eventId: "good-b" });
  const res = await client.flush();
  assert.equal(res.ok, false);
  assert.equal(client.pendingCount(), 1);
  assert.equal(sentBoards.length, 2);
  assert.equal(sentBoards[0].url, "/api/whiteboards/board-a/archive/events");
  assert.deepEqual(sentBoards[0].ids, ["poison", "good-a"]);
  assert.equal(sentBoards[1].url, "/api/whiteboards/board-b/archive/events");
  assert.deepEqual(sentBoards[1].ids, ["good-b"]);
  // 非法 kind 不入队，未设 board 时也不入队
  assert.equal(client.record("evil_kind", {}), null);
  const fresh = Archive.createArchiveClient({ storage, autoTimer: false });
  assert.equal(fresh.record("stroke_add", {}), null);
  assert.deepEqual(fresh._outbox().map(e => e.event_id), ["poison"]);
});

test("P0 档案客户端：offline 状态与退出时 keepalive 发送", async () => {
  const storage = memoryStorage();
  const calls = [];
  const client = Archive.createArchiveClient({
    storage,
    autoTimer: false,
    now: () => 3000,
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      return jsonResponse(200, { ok: true, accepted_ids: [] });
    },
  });
  client.setBoard("board-x");
  const ev = client.record("undo", {});
  client.flushOnExit();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].init.keepalive, true);
  assert.equal(JSON.parse(calls[0].init.body).events[0].event_id, ev.event_id);
  // flushOnExit is best effort: outbox keeps entries until acknowledged.
  assert.equal(client.pendingCount(), 1);
});

test("P0 档案面板：缺少 DOM 时安全返回 null；HTML 内含完整可访问控件", () => {
  assert.equal(Archive.mountArchivePanel({ client: null }), null);
  const html = fs.readFileSync(path.join(root, "frontend/whiteboard/index.html"), "utf8");
  assert.match(html, /id="wbArchiveNoteKind"[\s\S]*value="inspiration"[\s\S]*value="question"[\s\S]*value="thought"[\s\S]*value="private"/);
  assert.match(html, /id="wbArchiveNotePrivate"[^>]*type="checkbox"/);
  assert.match(html, /id="wbArchiveCloseBtn"[^>]*aria-label="关闭思考档案"/);
  assert.match(html, /role="dialog"[^>]*aria-label="思考档案"/);
  assert.match(html, /仅本机/);
});

test("P0 档案客户端：兼容旧数据，并发和无效的 HTTP 200 均不丢记录", async () => {
  const storage = memoryStorage({[Archive.OUTBOX_KEY]: JSON.stringify([
    {event_id:'old', board_id:'a', kind:'board_open', seq:1, at:'2026-01-01T00:00:00Z', payload:{}},
  ])});
  const a = Archive.createArchiveClient({storage, autoTimer:false, fetchImpl:async () => jsonResponse(200, {})});
  const b = Archive.createArchiveClient({storage, autoTimer:false});
  a.record('user_message', {text:'原话'}, {boardId:'a', eventId:'send-test-test'});
  b.record('stroke_add', {}, {boardId:'b', eventId:'new'});
  assert.equal((await a.flush()).ok, false);
  const restored = Archive.createArchiveClient({storage, autoTimer:false});
  assert.deepEqual(restored._outbox().map(ev => ev.event_id), ['old', 'send-test-test', 'new']);
});

test("P0 档案客户端：存储满时明确报警，8001 条积压不丢弃", async () => {
  const storage = memoryStorage();
  storage.setItem = () => { throw Error('full'); };
  const c = Archive.createArchiveClient({storage, autoTimer:false});
  c.setBoard('board');
  for (let i=0; i<8001; i++) c.record('board_change', {});
  assert.equal(c.status().persistFailed, true);
  assert.equal(c.pendingCount(), 8001);
  assert.equal(c.status().dropped, 0);
});

test("P0-3 局域网隔离：收到 403 local_only 时停止自动重试并保留已有 outbox", async () => {
  const storage = memoryStorage();
  const scheduled = [];
  let calls = 0;
  const client = Archive.createArchiveClient({
    storage,
    autoTimer: true,
    now: () => 10000,
    setTimeout: (fn, delay) => {
      scheduled.push({ fn, delay });
      return scheduled.length;
    },
    clearTimeout: () => {},
    fetchImpl: async () => {
      calls += 1;
      return jsonResponse(403, { ok: false, code: "local_only", error: "该功能仅限本机使用。" });
    },
  });
  client.setBoard("board-lan-1");
  client.record("board_open", { title: "合成" });
  client.record("stroke_add", { id: "s1" });
  assert.equal(client.pendingCount(), 2);

  const first = await client.flush();
  assert.equal(first.ok, false);
  assert.equal(first.blocked, true);
  assert.equal(calls, 1);
  assert.equal(client.status().pending, 2);
  assert.equal(client.status().retrying, false);
  assert.equal(client.status().blocked, true);

  // 即使后续再次触发 flush 或 flushOnExit，也不再发出必然被拒的请求，且不清空队列
  const second = await client.flush();
  assert.equal(second.blocked, true);
  client.flushOnExit();
  assert.equal(calls, 1);
  assert.equal(client.pendingCount(), 2);
});

test("P0-3 局域网隔离：whiteboard.js 在 data-qb-lan=1 下不启动档案客户端并移除入口", () => {
  const js = fs.readFileSync(path.join(root, "frontend/whiteboard/whiteboard.js"), "utf8");
  assert.match(js, /document\.documentElement\?\.dataset\?\.qbLan === '1'/);
  assert.match(js, /document\.getElementById\('wbArchiveBtn'\)\?\.remove\(\);/);
});

test("思考档案不展示模型路径，宿主白板零占位剥离伴学聊天 UI", () => {
  const src = name => fs.readFileSync(path.join(root, "frontend/whiteboard", name), "utf8");
  assert.doesNotMatch(src("whiteboard.js"), /wb-tip-route-meta|routeMetaEl|brainPillText\.textContent = pillLabel/);
  assert.doesNotMatch(src("whiteboard-archive.js"), /wb-archive-model|brainLabel/);
  assert.match(src("index.html"), /id="wbCompanionMount"[^>]*\bhidden\b/);
  assert.doesNotMatch(src("index.html"), /id="wbBrainPillText"/);
});

test("旧插件不支持档案时保留两条记录，升级后按原事件 ID 重试", async () => {
  let upgraded = false;
  const received = [];
  const client = Archive.createArchiveClient({
    storage: memoryStorage(), autoTimer: false,
    fetchImpl: async (_url, init) => {
      const ids = JSON.parse(init.body).events.map(e => e.event_id);
      received.push(ids);
      return upgraded
        ? jsonResponse(200, { ok: true, accepted_ids: ids })
        : jsonResponse(503, { ok: false, code: "archive_upgrade_required", error: "请检查更新" });
    },
  });
  client.setBoard("test-board");
  client.record("board_open", {});
  client.record("user_message", { text: "想法" });
  assert.equal((await client.flush()).ok, false);
  assert.equal(client.pendingCount(), 2);
  assert.match(client.status().lastError, /检查更新/);
  upgraded = true;
  assert.equal((await client.retry()).ok, true);
  assert.deepEqual(received[1], received[0]);
  assert.equal(client.pendingCount(), 0);
});
