"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { create } = require("./qb-update.js");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { eagleSource } = require("./test_eagle_source");
const newer = { update_available: true, current: "2.3.27", latest: "9.9.9" };
const ready = { status: "ready", active: false, can_install: true, version: "9.9.9", download_id: "job-1" };
const downloading = { status: "downloading", active: true, can_install: false, version: "9.9.9", download_id: "job-1" };
const succeeded = { status: "succeeded", active: false };

function harness(request, installBlock = () => "") {
  const states = [];
  const calls = [];
  const controller = create({
    request: async (path, options) => { calls.push({ path, options }); return request(path, options); },
    onChange: (state) => states.push(state), installBlock,
  });
  return { controller, calls, state: () => states.at(-1) };
}

test("检查版本或看到历史安装包均不会自行安装", async () => {
  const h = harness(async () => ready);
  h.controller.updateLatest({ update_available: false, latest: "2.3.27", current: "2.3.27" });
  await h.controller.start();
  assert.equal(h.calls.length, 0);
  await h.controller.refresh();
  assert.deepEqual(h.calls.map(({ path }) => path), ["/api/update/progress"]);
  assert.equal(h.state().label, "继续安装");
});

test("下载并安装在校验后只提交一次同任务的安装请求", async () => {
  const h = harness(async (path) => path.endsWith("start") ? { ...ready, started: true } : succeeded);
  h.controller.updateLatest(newer);
  assert.equal(h.state().label, "下载并安装");
  await h.controller.start();
  await h.controller.start();
  assert.deepEqual(h.calls.map(({ path }) => path), ["/api/update/download/start", "/api/update/install/confirm"]);
  assert.deepEqual(h.calls[1].options.body, { confirmed: true, download_id: "job-1" });
  assert.equal(h.state().disabled, true);
});

test("下载期间打开编辑会暂停安装，保存后直接继续", async () => {
  let editing = false;
  const h = harness(async (path) => {
    if (path.endsWith("start")) return { ...downloading, started: true };
    if (path.endsWith("progress")) return ready;
    return succeeded;
  }, () => editing ? "编辑尚未保存" : "");
  h.controller.updateLatest(newer);
  await h.controller.start();
  editing = true;
  await h.controller.refresh();
  assert.equal(h.state().message, "编辑尚未保存");
  assert.equal(h.state().label, "继续安装");
  await h.controller.start();
  assert.equal(h.calls.filter(({ path }) => path.endsWith("confirm")).length, 0);
  editing = false;
  await h.controller.start();
  assert.equal(h.calls.filter(({ path }) => path.endsWith("confirm")).length, 1);
});

test("同一页面会话切换工作台后只接续原下载任务", async () => {
  const memory = new Map();
  const c = vm.createContext({
    sessionStorage: {
      setItem: (key, val) => memory.set(key, val), getItem: (key) => memory.get(key), removeItem: (key) => memory.delete(key),
    },
    setTimeout() {},
  });
  vm.runInContext(fs.readFileSync(path.join(__dirname, "qb-update.js"), "utf8"), c);
  const before = c.QBUpdate.create({ request: async () => ({ ...downloading, started: true }), onChange() {} });
  before.updateLatest(newer);
  await before.start();
  const afterCalls = [];
  const after = c.QBUpdate.create({
    request: async (path) => { afterCalls.push(path); return path.endsWith("progress") ? ready : succeeded; },
    onChange() {},
  });
  await after.refresh();
  assert.deepEqual(afterCalls, ["/api/update/progress", "/api/update/install/confirm"]);
  assert.equal(memory.size, 0);
});

test("官网已经换版时保留已下载版本并等待用户选择", async () => {
  const h = harness(async () => ({ ...ready, version: "9.9.10", started: true }));
  h.controller.updateLatest(newer);
  await h.controller.start();
  assert.equal(h.calls.length, 1);
  assert.match(h.state().message, /版本已变化/);
  assert.equal(h.state().label, "继续安装");
});

test("另一处已发起的下载不会被抢领", async () => {
  const h = harness(async () => ({ ...ready, already_running: true }));
  h.controller.updateLatest(newer);
  await h.controller.start();
  await h.controller.refresh();
  assert.equal(h.calls.filter(({ path }) => path.endsWith("confirm")).length, 0);
});

test("下载时打开弹窗或检查结果返回均不重新启用按钮", () => {
  const h = harness(async () => ({}));
  h.controller.sync(downloading);
  h.controller.updateLatest(newer);
  assert.equal(h.state().label, "正在下载…");
  assert.equal(h.state().disabled, true);
  assert.equal(h.state().checkDisabled, true);
  assert.equal(h.state().cancelVisible, true);
  h.controller.sync({ status: "cancelling", active: true });
  assert.equal(h.state().cancelDisabled, true);
  h.controller.sync({ status: "cancelled", active: false });
  assert.equal(h.state().label, "下载并安装");
  assert.equal(h.state().cancelVisible, false);
});

test("检查失败显示失败，不把旧的更新信息当最新结果", async () => {
  const h = harness(async () => { throw new Error("官网超时"); });
  h.controller.updateLatest(newer);
  await h.controller.check();
  assert.equal(h.state().disabled, true);
  assert.equal(h.state().error, true);
  assert.equal(h.state().message, "官网超时");
});

test("准备请求未完成时阻止重复下载；取消后可重试", async () => {
  let release;
  const h = harness(async () => new Promise((resolve) => { release = resolve; }));
  h.controller.updateLatest(newer);
  const start = h.controller.start();
  await h.controller.start();
  assert.equal(h.calls.length, 1);
  assert.equal(h.state().disabled, true);
  release({ status: "cancelled", active: false });
  await start;
  assert.equal(h.state().disabled, false);
});

test("取消即使碰到下载刚校验完成也不会安装，安装开始后没有取消入口", async () => {
  const h = harness(async (path) => path.endsWith("start") ? { ...downloading, started: true } : ready);
  h.controller.updateLatest(newer);
  await h.controller.start();
  await h.controller.cancel();
  await h.controller.refresh();
  assert.equal(h.calls[1].path, "/api/update/download/cancel");
  assert.equal(h.calls.filter(({ path }) => path.endsWith("confirm")).length, 0);
  h.controller.sync({ status: "backing_up", active: true, installing: true });
  await h.controller.cancel();
  assert.equal(h.state().cancelVisible, false);
  assert.equal(h.state().handoff, true);
});

test("下载失败快照恢复重试；安装失败保留已校验安装包", async () => {
  const h = harness(async () => ({ status: "failed", active: false, error: "下载校验失败" }));
  h.controller.updateLatest(newer);
  h.controller.sync(downloading);
  await h.controller.refresh();
  assert.equal(h.state().disabled, false);
  assert.equal(h.state().label, "下载并安装");
  assert.equal(h.state().message, "下载校验失败");
  h.controller.sync({ status: "failed", active: false, can_install: true, error: "安装未启动" });
  assert.equal(h.state().disabled, false);
  assert.equal(h.state().label, "继续安装");
  assert.equal(h.state().handoff, false);
});

test("Eagle 请求层把失败进度交给控制器，而不是当成进度读取失败", async () => {
  const html = eagleSource();
  const source = html.match(/ {4}function getEagleUpdateController\([\s\S]*?\n {4}\}/)[0];
  let config;
  const failed = { status: "failed", active: false, error: "校验失败" };
  const c = vm.createContext({ API_BASE: "", QBUpdate: { create(options) { config = options; return {}; } },
    document: { getElementById() { return null; } }, fetch: async () => ({ ok: true, json: async () => failed }) });
  vm.runInContext("let eagleUpdateController=null; let latestOfficialUpdateInfo=null;\n" + source + "\ngetEagleUpdateController();", c);
  assert.equal((await config.request("/api/update/progress")).status, "failed");
  c.fetch = async () => ({ ok: false, json: async () => ({ error: "官网连接失败" }) });
  await assert.rejects(config.request("/api/update/check"), /官网连接失败/);
});
