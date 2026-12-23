"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { create } = require("./qb-update.js");
const newer = { update_available: true, current: "3.8.9", latest: "3.9.0" };
const upToDate = { update_available: false, current: "3.8.9", latest: "3.8.9" };
const ready = { status: "ready", active: false, can_install: true, version: "3.9.0", download_id: "job-1" };
const downloading = { status: "downloading", active: true, can_install: false, version: "3.9.0", download_id: "job-1" };
const succeeded = { status: "succeeded", active: false };

function harness(request, { installBlock = () => "", confirmInstall = async () => true } = {}) {
  const states = [];
  const calls = [];
  const prompts = [];
  const controller = create({
    request: async (path, options) => { calls.push({ path, options }); return request(path, options); },
    onChange: (state) => states.push(state), installBlock,
    confirmInstall: async (version, clients) => { prompts.push({ version, clients }); return confirmInstall(version, clients); },
  });
  return { controller, calls, prompts, state: () => states.at(-1) };
}

test("没有新版本时唯一主按钮是检查更新，不会发起下载或安装", async () => {
  const h = harness(async (path) => path.includes("check") ? upToDate : { status: "idle", active: false });
  h.controller.sync({ status: "idle", active: false });
  assert.equal(h.state().label, "检查更新");
  h.controller.updateLatest(upToDate);
  assert.equal(h.state().label, "检查更新");
  assert.equal(h.state().disabled, false);
  await h.controller.action();
  assert.deepEqual(h.calls.map(({ path }) => path), ["/api/update/check"]);
  assert.match(h.state().message, /已是最新/);
});

test("下载更新只下载校验，完成后停在「安装更新」，绝不自动安装", async () => {
  let released;
  const h = harness(async (path) => {
    if (path.endsWith("/download/start")) return { ...downloading, started: true };
    if (path.endsWith("/progress")) return new Promise((resolve) => { released = () => resolve(ready); });
    if (path.includes("check")) return newer;
    throw new Error("unexpected " + path);
  });
  h.controller.updateLatest(newer);
  assert.equal(h.state().label, "下载更新");
  assert.equal(h.state().action, "download");
  await h.controller.updateLatest(newer);
  const pending = h.controller.action();
  await new Promise((r) => setTimeout(r, 560));
  assert.equal(h.calls[0].path, "/api/update/download/start");
  assert.equal(h.state().label, "正在下载…");
  released();
  await new Promise((r) => setTimeout(r, 20));
  await pending;
  assert.equal(h.state().label, "安装更新");
  assert.equal(h.state().action, "install");
  assert.equal(h.state().disabled, false);
  assert.equal(h.calls.filter(({ path }) => path.endsWith("/install/confirm")).length, 0);
  assert.equal(h.prompts.length, 0);
});

test("刷新到已下载状态也只显示安装更新，不弹安装确认", async () => {
  const h = harness(async () => ready);
  h.controller.updateLatest(newer);
  await h.controller.refresh();
  assert.equal(h.state().label, "安装更新");
  assert.equal(h.state().disabled, false);
  assert.equal(h.prompts.length, 0);
  assert.equal(h.calls.length, 1);
});

test("点安装更新必须经过确认弹窗，并带入 AI 助手进程数量", async () => {
  let accept = false;
  const h = harness(async (path) => {
    if (path.endsWith("/assistant-clients")) return { count: 2, names: ["tiyouju.exe", "tiyouju.exe"] };
    if (path.endsWith("/install/confirm")) return succeeded;
    return ready;
  }, { confirmInstall: async () => accept });
  h.controller.updateLatest(newer);
  h.controller.sync(ready);
  await h.controller.action();
  assert.equal(h.prompts.length, 1);
  assert.deepEqual(h.prompts[0].clients, { count: 2, names: ["tiyouju.exe", "tiyouju.exe"] });
  assert.equal(h.calls.filter(({ path }) => path.endsWith("/install/confirm")).length, 0);
  assert.equal(h.state().label, "安装更新");
  accept = true;
  await h.controller.action();
  const confirm = h.calls.find(({ path }) => path.endsWith("/install/confirm"));
  assert.deepEqual(confirm.options.body, { confirmed: true, download_id: "job-1" });
  assert.equal(h.state().handoff, false);
});

test("手头有未保存编辑时阻止进入安装确认", async () => {
  const h = harness(async () => ready, { installBlock: () => "编辑尚未保存" });
  h.controller.updateLatest(newer);
  h.controller.sync(ready);
  await h.controller.action();
  assert.equal(h.prompts.length, 0);
  assert.equal(h.state().message, "编辑尚未保存");
  assert.equal(h.state().label, "安装更新");
});

test("安装请求在途时重复点击不会提交两次", async () => {
  let release;
  const h = harness(async (path) => {
    if (path.endsWith("/assistant-clients")) return { count: 0, names: [] };
    if (path.endsWith("/install/confirm")) return new Promise((resolve) => { release = () => resolve(succeeded); });
    return ready;
  });
  h.controller.updateLatest(newer);
  h.controller.sync(ready);
  const first = h.controller.install();
  await new Promise((r) => setTimeout(r, 10));
  await h.controller.install();
  assert.equal(h.calls.filter(({ path }) => path.endsWith("/install/confirm")).length, 1);
  release();
  await first;
  assert.equal(h.state().label, "安装已启动");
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
  assert.equal(h.state().label, "下载更新");
  assert.equal(h.state().cancelVisible, false);
});

test("检查失败显示失败，不把旧的更新信息当最新结果", async () => {
  const h = harness(async () => { throw new Error("官网超时"); });
  h.controller.updateLatest(newer);
  await h.controller.check();
  assert.equal(h.state().error, true);
  assert.equal(h.state().message.includes("官网超时"), true);
});

test("准备请求未完成时阻止重复下载；取消后可重试", async () => {
  let release;
  const h = harness(async () => new Promise((resolve) => { release = resolve; }));
  h.controller.updateLatest(newer);
  const start = h.controller.download();
  await h.controller.download();
  assert.equal(h.calls.length, 1);
  assert.equal(h.state().disabled, true);
  release({ status: "cancelled", active: false });
  await start;
  assert.equal(h.state().disabled, false);
});

test("取消即使碰到下载刚校验完成也不会安装，安装开始后没有取消入口", async () => {
  const h = harness(async (path) => path.endsWith("start") ? { ...downloading, started: true } : ready);
  h.controller.updateLatest(newer);
  await h.controller.download();
  await h.controller.cancel();
  await h.controller.refresh();
  assert.equal(h.calls[1].path, "/api/update/download/cancel");
  assert.equal(h.calls.filter(({ path }) => path.endsWith("confirm")).length, 0);
  h.controller.sync({ status: "backing_up", active: true, installing: true });
  await h.controller.cancel();
  assert.equal(h.state().cancelVisible, false);
  assert.equal(h.state().handoff, true);
});

test("下载失败恢复为下载更新；安装失败保留已校验包并回到安装更新", async () => {
  const h = harness(async () => ({ status: "failed", active: false, error: "下载校验失败" }));
  h.controller.updateLatest(newer);
  h.controller.sync(downloading);
  await h.controller.refresh();
  assert.equal(h.state().disabled, false);
  assert.equal(h.state().label, "下载更新");
  assert.equal(h.state().message, "下载校验失败");
  h.controller.sync({ status: "failed", active: false, can_install: true, error: "安装未启动" });
  assert.equal(h.state().disabled, false);
  assert.equal(h.state().label, "安装更新");
  assert.equal(h.state().handoff, false);
});