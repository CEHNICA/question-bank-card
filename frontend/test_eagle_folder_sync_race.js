"use strict";
// 新建文件夹后「消失」：回归测试。
//
// 现场：新建文件夹（window.prompt 一关，窗口立刻触发 focus）→ focus 处理器马上去后台拉文件夹，
// 而本机刚写进去的新文件夹还在 180 毫秒的防抖里没传上去。拉回来的是旧状态，被无条件写回
// localStorage，新文件夹就被冲掉了；随后那次上传又把「没有新文件夹」的列表发了出去。
// 点右键「查看此文件夹」会重画目录树，于是文件夹就这样不见了。
//
// 约定：本机有还没传上去的文件夹改动时，不拿后台状态覆盖本机；请求在路上本机又改了，
// 这份响应作废。

const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const { eagleSource, functionSource } = require("./test_eagle_source");

const source = eagleSource();

function between(startMarker, endMarker) {
  const start = source.indexOf(startMarker);
  assert.ok(start >= 0, `源码里找不到 ${startMarker}`);
  const end = source.indexOf(endMarker, start);
  assert.ok(end > start, `源码里找不到 ${endMarker}`);
  return source.slice(start, end);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function makeHarness() {
  const store = new Map();
  const server = { revision: 3, user_folders: [{ id: "uf_a", name: "已有文件夹", parentId: null, questionIds: [] }] };
  store.set("eagle_user_folders_v1", JSON.stringify(server.user_folders));
  const posts = [];
  const gate = { hold: null };
  const ctx = {
    console, JSON, Number, Array, Object, Boolean, String, Set, Map, Promise, setTimeout, clearTimeout,
    API_BASE: "",
    window: { location: { href: "http://127.0.0.1/eagle" } },
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
    },
    USER_FOLDERS_STORAGE_KEY: "eagle_user_folders_v1",
    EAGLE_DOC_FOLDER_OVERRIDES_KEY: "eagle_doc_folder_overrides_v1",
    CUSTOM_SMART_FOLDERS_STORAGE_KEY: "eagle_custom_smart_folders_v1",
    FOLDER_SORT_MODES_STORAGE_KEY: "eagle_folder_sort_modes_v1",
    VALID_FOLDER_SORT_MODES: new Set(["time_desc"]),
    currentPaperSort: "time_desc",
    readUserFolders: () => JSON.parse(store.get("eagle_user_folders_v1") || "[]"),
    readFolderSortModes: () => ({}),
    renderFolderTree() {}, sortAndRenderPapers() {}, renderRightInspector() {}, applyFilters() {},
    fetch: async (url, options = {}) => {
      if (options.method === "POST") {
        const body = JSON.parse(options.body);
        posts.push(body);
        if (body.revision < server.revision) {
          return { ok: true, json: async () => ({ stale: true, revision: server.revision, user_folders: server.user_folders }) };
        }
        server.user_folders = body.user_folders;
        server.revision += 1;
        return { ok: true, json: async () => ({ synced: true, revision: server.revision }) };
      }
      const snapshot = { revision: server.revision, user_folders: JSON.parse(JSON.stringify(server.user_folders)) };
      if (gate.hold) await gate.hold;
      return { ok: true, json: async () => snapshot };
    },
  };
  const code = [
    between("let libraryFoldersRevision = 0;", "function applyServerFoldersState"),
    functionSource(source, "applyServerFoldersState"),
    functionSource(source, "scheduleFoldersSync"),
    functionSource(source, "syncFoldersToServer"),
    functionSource(source, "loadFoldersFromServer"),
    "({ scheduleFoldersSync, syncFoldersToServer, loadFoldersFromServer, setRevision(v) { libraryFoldersRevision = v; }, getRevision() { return libraryFoldersRevision; } })",
  ].join("\n");
  vm.createContext(ctx);
  const api = vm.runInContext(code, ctx);
  api.setRevision(3);
  const names = () => JSON.parse(store.get("eagle_user_folders_v1")).map((f) => f.name);
  const createFolder = (name) => {
    const list = JSON.parse(store.get("eagle_user_folders_v1"));
    list.push({ id: `uf_${name}`, name, parentId: null, questionIds: [] });
    store.set("eagle_user_folders_v1", JSON.stringify(list));
    api.scheduleFoldersSync();
  };
  return { api, store, server, posts, gate, names, createFolder };
}

test("新建文件夹后立刻触发 focus 拉取，新文件夹不能被后台旧状态冲掉", async () => {
  const h = makeHarness();
  h.createFolder("初中物理");
  assert.deepEqual(h.names(), ["已有文件夹", "初中物理"]);

  // prompt 关闭后 focus 立刻触发：此时防抖还没发出去
  await h.api.loadFoldersFromServer();
  assert.deepEqual(h.names(), ["已有文件夹", "初中物理"], "focus 拉取把刚建的文件夹冲掉了");

  await sleep(300); // 防抖到点，上传完成
  assert.equal(h.posts.length, 1, "应当只上传一次");
  assert.deepEqual(h.posts[0].user_folders.map((f) => f.name), ["已有文件夹", "初中物理"], "上传内容丢了新文件夹");
  assert.deepEqual(h.server.user_folders.map((f) => f.name), ["已有文件夹", "初中物理"]);
  assert.deepEqual(h.names(), ["已有文件夹", "初中物理"]);
});

test("上传还在路上时拉取同样不覆盖本机", async () => {
  const h = makeHarness();
  h.createFolder("初中物理");
  await sleep(250); // 上传已完成，revision 已更新
  h.createFolder("初中化学");
  const pending = h.api.syncFoldersToServer(); // 上传进行中
  await h.api.loadFoldersFromServer();
  assert.deepEqual(h.names(), ["已有文件夹", "初中物理", "初中化学"]);
  await pending;
});

test("请求在路上时本机又改了文件夹，那份旧响应作废", async () => {
  const h = makeHarness();
  let release;
  h.gate.hold = new Promise((resolve) => { release = resolve; });
  const loading = h.api.loadFoldersFromServer(); // 此刻没有未上传的改动，发出请求
  h.createFolder("初中物理");
  release();
  await loading;
  assert.deepEqual(h.names(), ["已有文件夹", "初中物理"], "在途响应覆盖了本机新建的文件夹");
  h.gate.hold = null;
  await sleep(300);
  assert.deepEqual(h.server.user_folders.map((f) => f.name), ["已有文件夹", "初中物理"]);
});

test("没有本机改动时，后台的新状态照常拉回来", async () => {
  const h = makeHarness();
  h.server.user_folders.push({ id: "uf_x", name: "助手建的", parentId: null, questionIds: [] });
  h.server.revision = 4;
  const changed = await h.api.loadFoldersFromServer();
  assert.equal(changed, true);
  assert.deepEqual(h.names(), ["已有文件夹", "助手建的"]);
  assert.equal(h.api.getRevision(), 4);
});
