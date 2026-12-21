"use strict";

// 设置 → 局域网访问：静态接线检查 + 用假的 DOM / fetch 真跑 lan-access-settings.js 的状态机。
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const source = fs.readFileSync(path.join(__dirname, "lan-access-settings.js"), "utf8");
const html = fs.readFileSync(path.join(__dirname, "index.html"), "utf8");
const css = fs.readFileSync(path.join(__dirname, "lan-access-settings.css"), "utf8");
const app = fs.readFileSync(path.join(__dirname, "app.js"), "utf8");
const urls = fs.readFileSync(path.join(__dirname, "..", "backend", "qb_server", "urls.py"), "utf8");

// ---- 静态接线 ----
assert.match(html, /data-settings-tab="settingsLan"[^>]*>局域网访问<\/button>/, "设置导航里有「局域网访问」");
assert.match(html, /id="settingsLan" class="settings-page" role="tabpanel" hidden>\s*<div id="lanAccessSettingsMount"><\/div>/, "设置页有挂载点");
assert.match(html, /<link rel="stylesheet" href="\/static\/lan-access-settings\.css\?v=1">/, "样式表已引入");
assert.match(html, /<script src="\/static\/lan-access-settings\.js" defer><\/script>/, "脚本已引入");
assert.match(app, /settingsLan: "lan"/, "路由 hash #lan 指向这一页");
assert.match(app, /if \(id === "settingsLan"\) void window\.LanAccessSettings\?\.mount\?\.\(\$\("lanAccessSettingsMount"\)\)/, "切到这一页时挂载");
assert.match(urls, /static\/lan-access-settings\.css/, "样式表路由存在");
assert.match(css, /\.lan-qr\s*\{[^}]*width:\s*132px/, "二维码有固定尺寸");
assert.match(css, /\.lan-access-code\s*\{[^}]*font-variant-numeric:\s*tabular-nums/, "配对码等宽数字");
assert.doesNotMatch(source, /localStorage|sessionStorage|document\.cookie/, "设置页不把设备凭据写进浏览器存储");
assert.match(source, /手写白板/, "设置页的说明里写明局域网也能写手写白板");
assert.match(source, /id="lanWhiteboardWriteToggle"/, "设置页提供独立的手写协作子开关");
assert.match(source, /删除已有白板一律仅限在电脑端操作/, "设置页写明删除白板仅限电脑端");
assert.match(source, /可信的家庭或教室 Wi-Fi/, "设置页写明共享风险提醒");
// 手机配对成功要进 Eagle 工作台（现行界面）；经典题库页 /library 早已废弃，不该再让手机落进去。
const pair = fs.readFileSync(path.join(__dirname, "pair.html"), "utf8");
assert.match(pair, /window\.location\.replace\("\/eagle"\)/, "配对成功后进 Eagle 工作台");
assert.doesNotMatch(pair, /location\.replace\("\/library"\)/, "不再落到已废弃的经典题库页");
assert.match(pair, /<a href="\/eagle" id="enterLibrary">/, "已配对卡片的入口也指向 Eagle 工作台");

// ---- 假 DOM / fetch 跑真脚本 ----
const flush = async () => { for (let index = 0; index < 40; index++) await Promise.resolve(); };

const enabledPayload = (overrides = {}) => ({
  enabled: true,
  devices: [],
  pairing: { code: "123456", remainingSeconds: 600, remainingAttempts: 5 },
  addresses: [{
    ip: "192.168.10.5", kind: "lan", name: "Intel(R) Wi-Fi 6 AX200",
    url: "http://192.168.10.5:8768/pair", qr: '<svg viewBox="0 0 165 165" class="segno"><path d="M0 0"/></svg>',
  }],
  ...overrides,
});
const disabledPayload = (overrides = {}) => ({ enabled: false, devices: [], pairing: null, addresses: [], ...overrides });

function setup() {
  const elements = new Map();
  const calls = [];
  const timers = new Map();
  const intervals = [];
  const docListeners = new Map();
  let nextTimer = 0;
  let respond = () => ({ body: disabledPayload() });

  class Element {
    constructor(id = "") {
      this.id = id; this.checked = false; this.disabled = false; this.hidden = false;
      this.textContent = ""; this.dataset = {}; this.listeners = new Map(); this.html = "";
    }
    set innerHTML(value) {
      this.html = value;
      for (const match of value.matchAll(/<[^>]*\sid="([^"]+)"[^>]*>/g)) {
        const child = new Element(match[1]);
        child.disabled = /\sdisabled(?:\s|>)/.test(match[0]);
        child.hidden = /\shidden(?:\s|>)/.test(match[0]);
        elements.set(match[1], child);
      }
    }
    get innerHTML() { return this.html; }
    addEventListener(name, listener) {
      if (!this.listeners.has(name)) this.listeners.set(name, []);
      this.listeners.get(name).push(listener);
    }
    fire(name, event) { for (const listener of this.listeners.get(name) || []) listener(event); }
    click() { this.fire("click", {}); }
    change(checked) { this.checked = checked; this.fire("change", {}); }
  }

  const window = {};
  const document = {
    hidden: false,
    getElementById: (id) => elements.get(id),
    addEventListener(name, listener) { docListeners.set(name, listener); },
  };
  const context = {
    window, document, AbortController, console,
    setTimeout: (fn, delay) => { const id = ++nextTimer; timers.set(id, { fn, delay }); return id; },
    clearTimeout: (id) => { timers.delete(id); },
    setInterval: (fn, delay) => { intervals.push({ fn, delay }); return intervals.length; },
    clearInterval: () => {},
    fetch: async (url, options) => {
      const request = {
        url, method: options.method, cache: options.cache, credentials: options.credentials,
        headers: options.headers, payload: options.body ? JSON.parse(options.body) : undefined,
      };
      calls.push(request);
      options.signal.addEventListener("abort", () => {}, { once: true });
      const outcome = await respond(request);
      return {
        ok: outcome.ok !== false,
        status: outcome.ok === false ? (outcome.status || 403) : 200,
        json: async () => { if (outcome.badJSON) throw new Error("bad json"); return outcome.body; },
      };
    },
  };
  vm.runInNewContext(source, context);
  const host = new Element("host");
  return {
    window, host, calls, timers, intervals, docListeners, elements, context,
    get: (id) => elements.get(id),
    respond: (fn) => { respond = fn; },
    mount: () => window.LanAccessSettings.mount(host),
    flush,
    async act(fn) { fn(); await flush(); },
  };
}

(async () => {
  // 1. 格式化纯函数
  const probe = setup();
  assert.equal(probe.window.LanAccessSettings.formatCode("123456"), "123 456");
  assert.equal(probe.window.LanAccessSettings.formatCode(" 12 "), "12");
  assert.equal(probe.window.LanAccessSettings.formatCode(""), "——————");
  assert.equal(probe.window.LanAccessSettings.formatClock(600), "10:00");
  assert.equal(probe.window.LanAccessSettings.formatClock(59.2), "1:00", "向上取整到整秒");
  assert.equal(probe.window.LanAccessSettings.formatClock(0), "0:00");
  assert.equal(probe.window.LanAccessSettings.formatClock(-5), "0:00");

  const binding = setup();
  const candidate = enabledPayload().addresses[0];
  const payload = (addresses) => enabledPayload({
    listening: { active: !!addresses.length, addresses },
    addresses: [candidate, { ip: "192.168.10.6", url: "http://192.168.10.6:8768/pair" }],
  });
  binding.respond(() => ({ body: payload([]) }));
  await binding.mount();
  assert.equal(binding.get("lanAccessToggle").checked, true);
  assert.equal(binding.get("lanAccessPairing").hidden, true);
  assert.equal(binding.get("lanAccessRetryRow").hidden, false);
  assert.match(binding.get("lanAccessMessage").textContent, /监听/);
  binding.respond(() => ({ body: payload([{ ip: candidate.ip, port: 8768 }]) }));
  await binding.act(() => binding.get("lanAccessRetry").fire("click"));
  assert.equal(binding.get("lanAccessPairing").hidden, false);
  assert.match(binding.get("lanAccessAddresses").innerHTML, /192\.168\.10\.5/);
  assert.doesNotMatch(binding.get("lanAccessAddresses").innerHTML, /192\.168\.10\.6/);
  binding.respond(() => ({ body: payload([{ ip: candidate.ip, port: 8771 }]) }));
  await binding.act(() => binding.get("lanAccessReload").fire("click"));
  assert.equal(binding.get("lanAccessPairing").hidden, true);
  assert.equal(binding.get("lanAccessAddresses").innerHTML, "");
  assert.equal(binding.get("lanAccessCode").textContent, "");

  // 2. 打开设置页：默认关闭，只发一条 GET /api/lan/settings
  const off = setup();
  await off.mount();
  assert.equal(off.calls.length, 1);
  assert.equal(off.calls[0].url, "/api/lan/settings");
  assert.equal(off.calls[0].method, "GET");
  assert.equal(off.calls[0].cache, "no-store");
  assert.equal(off.calls[0].credentials, "same-origin");
  assert.equal(off.calls[0].headers["X-QB-Request"], "1");
  assert.equal(off.calls[0].payload, undefined);
  assert.equal(off.get("lanAccessToggle").checked, false);
  assert.equal(off.get("lanAccessToggle").disabled, false);
  assert.equal(off.get("lanAccessToggleText").textContent, "未开启");
  assert.equal(off.get("lanAccessState").textContent, "未开启 · 题库只在这台电脑上能看");
  assert.equal(off.get("lanAccessState").dataset.tone, "off");
  assert.equal(off.get("lanAccessPairing").hidden, true);
  assert.equal(off.get("lanAccessDevicesBlock").hidden, true);
  assert.equal(off.get("lanAccessMessage").hidden, true);
  assert.equal(off.get("lanAccessRetryRow").hidden, true);
  assert.equal(off.intervals.length, 2, "注册 1 秒倒计时与 20 秒轮询");
  assert.deepEqual(off.intervals.map((timer) => timer.delay), [1000, 20000]);
  assert.equal(off.timers.size, 0, "超时定时器用完即清");
  // 再挂一次同一个容器不会重建 DOM
  const template = off.host.innerHTML;
  await off.window.LanAccessSettings.mount(off.host);
  assert.equal(off.host.innerHTML, template);
  assert.equal(off.calls.length, 2);

  // 3. 打开开关：POST /api/lan/enable，出现二维码、配对码与倒计时
  off.respond((request) => {
    assert.equal(request.url, "/api/lan/enable");
    assert.equal(request.method, "POST");
    assert.equal(request.headers["Content-Type"], "application/json");
    assert.deepEqual(request.payload, {});
    return { body: enabledPayload() };
  });
  await off.act(() => off.get("lanAccessToggle").change(true));
  assert.equal(off.get("lanAccessToggle").checked, true);
  assert.equal(off.get("lanAccessToggleText").textContent, "已开启");
  assert.equal(off.get("lanAccessState").textContent, "已开启 · 还没有设备配对");
  assert.equal(off.get("lanAccessState").dataset.tone, "on");
  assert.equal(off.get("lanAccessPairing").hidden, false);
  assert.equal(off.get("lanAccessCode").textContent, "123 456");
  assert.match(off.get("lanAccessCountdown").textContent, /^还剩 10:00 后换新码$/);
  assert.match(off.get("lanAccessAttempts").textContent, /还能输错 5 次/);
  const addressHtml = off.get("lanAccessAddresses").innerHTML;
  assert.match(addressHtml, /<svg viewBox="0 0 165 165"/, "服务端给的 SVG 二维码直接嵌进来");
  assert.match(addressHtml, /http:\/\/192\.168\.10\.5:8768\/pair/);
  assert.match(addressHtml, /同一 Wi-Fi/);
  assert.match(addressHtml, /Intel\(R\) Wi-Fi 6 AX200/);
  assert.match(off.get("lanAccessMessage").textContent, /已开启/);
  assert.equal(off.get("lanAccessMessage").hidden, false);
  assert.equal(off.get("lanAccessDevicesBlock").hidden, false, "开启后显示设备区（空态）");
  assert.equal(off.get("lanAccessDevicesEmpty").hidden, false);
  assert.equal(off.get("lanAccessDevicesPaused").hidden, true);
  assert.equal(off.timers.size, 0);

  // 4. 换码：POST /api/lan/pairing-code，旧码被新码替换
  off.respond((request) => {
    assert.equal(request.url, "/api/lan/pairing-code");
    assert.equal(request.method, "POST");
    return { body: enabledPayload({ pairing: { code: "654321", remainingSeconds: 599, remainingAttempts: 5 } }) };
  });
  await off.act(() => off.get("lanAccessRefreshCode").click());
  assert.equal(off.get("lanAccessCode").textContent, "654 321");
  assert.match(off.get("lanAccessCountdown").textContent, /^还剩 9:59 后换新码$/);
  assert.match(off.get("lanAccessMessage").textContent, /已换新配对码/);

  // 5. 设备列表：名字做 HTML 转义；移除走 POST /api/lan/devices/<id>/remove
  const devices = [
    { id: "d1aa", name: "小明的 <b>iPad</b>", pairedAt: "2026-12-20T10:00:00Z", lastSeenAt: "2026-12-20T10:05:00Z" },
    { id: "d2bb", name: "手机", pairedAt: "", lastSeenAt: "" },
  ];
  off.respond((request) => {
    if (request.url === "/api/lan/settings") return { body: enabledPayload({ devices }) };
    throw new Error(`unexpected ${request.url}`);
  });
  await off.window.LanAccessSettings.refresh();
  assert.equal(off.get("lanAccessState").textContent, "已开启 · 已配对 2 台设备");
  assert.equal(off.get("lanAccessDeviceCount").textContent, "2 台");
  assert.equal(off.get("lanAccessDevicesEmpty").hidden, true);
  const listHtml = off.get("lanAccessDevices").innerHTML;
  assert.match(listHtml, /小明的 &lt;b&gt;iPad&lt;\/b&gt;/, "设备名不允许当 HTML 注入");
  assert.doesNotMatch(listHtml, /<b>iPad<\/b>/);
  assert.match(listHtml, /data-device-id="d1aa"/);
  assert.match(listHtml, /data-device-id="d2bb"/);
  assert.match(listHtml, /配对 /);
  assert.match(listHtml, /最近在线 /);
  assert.doesNotMatch(listHtml, / disabled>/, "不忙时移除按钮可点");
  off.respond((request) => {
    assert.equal(request.url, "/api/lan/devices/d1aa/remove");
    assert.equal(request.method, "POST");
    assert.deepEqual(request.payload, {});
    return { body: enabledPayload({ devices: [devices[1]] }) };
  });
  await off.act(() => off.get("lanAccessDevices").fire("click", { target: { closest: () => ({ dataset: { deviceId: "d1aa" } }) } }));
  assert.equal(off.get("lanAccessState").textContent, "已开启 · 已配对 1 台设备");
  assert.doesNotMatch(off.get("lanAccessDevices").innerHTML, /d1aa/);
  assert.match(off.get("lanAccessDevices").innerHTML, /data-device-id="d2bb"/);
  assert.match(off.get("lanAccessMessage").textContent, /已移除这台设备/);
  // 点空白处（没有 data-device-id）不发请求
  const beforeStray = off.calls.length;
  await off.act(() => off.get("lanAccessDevices").fire("click", { target: { closest: () => null, getAttribute: () => null } }));
  assert.equal(off.calls.length, beforeStray);
  // 设备 id 走 path 时做 URL 编码
  off.respond((request) => {
    assert.equal(request.url, `/api/lan/devices/${encodeURIComponent("a/b c")}/remove`);
    return { body: enabledPayload({ devices: [] }) };
  });
  await off.act(() => off.get("lanAccessDevices").fire("click", { target: { closest: () => ({ dataset: { deviceId: "a/b c" } }) } }));
  assert.equal(off.get("lanAccessDevicesEmpty").hidden, false);

  // 6. 关掉开关：POST /api/lan/disable；已配对设备仍在，但标明暂时进不来
  // 5b. 手写协作子开关：开启后调用 POST /api/lan/whiteboard-write
  off.respond((request) => {
    assert.equal(request.url, "/api/lan/whiteboard-write");
    assert.equal(request.method, "POST");
    assert.deepEqual(request.payload, { enabled: true });
    return { body: enabledPayload({ whiteboardWriteEnabled: true, devices: [devices[1]] }) };
  });
  await off.act(() => off.get("lanWhiteboardWriteToggle").change(true));
  assert.equal(off.get("lanWhiteboardWriteToggle").checked, true);
  assert.equal(off.get("lanWhiteboardWriteText").textContent, "可手写");
  assert.match(off.get("lanAccessMessage").textContent, /已开启手写协作/);

  const paired = [{ id: "d2bb", name: "手机", pairedAt: "", lastSeenAt: "" }];
  off.respond((request) => {
    assert.equal(request.url, "/api/lan/disable");
    return { body: disabledPayload({ devices: paired }) };
  });
  await off.act(() => off.get("lanAccessToggle").change(false));
  assert.equal(off.get("lanAccessToggleText").textContent, "未开启");
  assert.equal(off.get("lanAccessPairing").hidden, true, "关闭后不再显示二维码和配对码");
  assert.equal(off.get("lanAccessDevicesBlock").hidden, false, "还能看到并移除已配对设备");
  assert.equal(off.get("lanAccessDevicesPaused").hidden, false);
  assert.equal(off.get("lanAccessDevicesEmpty").hidden, true);
  assert.match(off.get("lanAccessDevicesPaused").textContent, /重新开启后不用重新配对/);
  assert.match(off.get("lanAccessMessage").textContent, /已关闭局域网访问/);

  // 7. 服务端拒绝：回到旧状态并显示服务端的说法
  const rejected = setup();
  await rejected.mount();
  rejected.respond(() => ({ ok: false, body: { error: "请从本机题有据设置页操作。" } }));
  await rejected.act(() => rejected.get("lanAccessToggle").change(true));
  assert.equal(rejected.get("lanAccessToggle").checked, false, "服务端拒绝后开关复位");
  assert.equal(rejected.get("lanAccessState").textContent, "未开启 · 题库只在这台电脑上能看");
  assert.equal(rejected.get("lanAccessMessage").textContent, "请从本机题有据设置页操作。");
  assert.equal(rejected.get("lanAccessMessage").dataset.tone, "error");
  assert.equal(rejected.get("lanAccessMessage").hidden, false);

  // 8. 回复丢了（网络错误）：静默重读真实状态，不盲信本地开关
  const flaky = setup();
  await flaky.mount();
  let phase = 0;
  flaky.respond((request) => {
    phase += 1;
    if (phase === 1) throw new Error("network down");
    return { body: enabledPayload() };
  });
  await flaky.act(() => flaky.get("lanAccessToggle").change(true));
  assert.equal(flaky.calls.length, 3, "enable 失败后再读一次 settings");
  assert.equal(flaky.calls[2].url, "/api/lan/settings");
  assert.equal(flaky.get("lanAccessToggle").checked, true, "以服务端重读结果为准");
  assert.equal(flaky.get("lanAccessMessage").textContent, "network down");
  assert.equal(flaky.get("lanAccessMessage").dataset.tone, "error");

  // 9. 首次读取失败：给出重试入口，重试成功后恢复
  const failed = setup();
  failed.respond(() => ({ ok: false, body: { error: "请从本机题有据设置页操作。" } }));
  await failed.mount();
  assert.equal(failed.get("lanAccessState").textContent, "没能读到局域网设置。");
  assert.equal(failed.get("lanAccessState").dataset.tone, "error");
  assert.equal(failed.get("lanAccessRetryRow").hidden, false);
  assert.equal(failed.get("lanAccessToggle").disabled, true);
  assert.equal(failed.get("lanAccessMessage").textContent, "请从本机题有据设置页操作。");
  failed.respond(() => ({ body: disabledPayload() }));
  await failed.act(() => failed.get("lanAccessRetry").click());
  assert.equal(failed.get("lanAccessState").textContent, "未开启 · 题库只在这台电脑上能看");
  assert.equal(failed.get("lanAccessRetryRow").hidden, true);
  assert.equal(failed.get("lanAccessToggle").disabled, false);

  // 10. 倒计时到点自动换码；换码失败会提示并等下一轮
  const rotating = setup();
  rotating.respond((request) => ({ body: enabledPayload({ pairing: { code: "111111", remainingSeconds: 0, remainingAttempts: 3 } }) }));
  await rotating.mount();
  assert.equal(rotating.get("lanAccessCountdown").textContent, "正在换新码…");
  const tick = rotating.intervals[0].fn;
  const beforeTick = rotating.calls.length;
  rotating.respond((request) => {
    assert.equal(request.url, "/api/lan/settings");
    return { body: enabledPayload({ pairing: { code: "222222", remainingSeconds: 600, remainingAttempts: 5 } }) };
  });
  tick();
  await flush();
  assert.equal(rotating.calls.length, beforeTick + 1, "到点触发一次静默读取，拿到新码");
  assert.equal(rotating.get("lanAccessCode").textContent, "222 222");
  assert.match(rotating.get("lanAccessCountdown").textContent, /还剩 10:00 后换新码/);
  assert.equal(rotating.get("lanAccessMessage").hidden, true, "静默换码不弹提示");
  // 换码请求失败：倒计时文字给出重试提示，且 5 秒冷却内不重复打
  const stuck = setup();
  stuck.respond((request) => ({ body: enabledPayload({ pairing: { code: "333333", remainingSeconds: 0, remainingAttempts: 5 } }) }));
  await stuck.mount();
  const stuckBefore = stuck.calls.length;
  stuck.respond(() => { throw new Error("offline"); });
  stuck.intervals[0].fn();
  await flush();
  assert.equal(stuck.calls.length, stuckBefore + 1);
  assert.equal(stuck.get("lanAccessCountdown").textContent, "换码没成功，稍后自动重试");
  stuck.intervals[0].fn();
  await flush();
  assert.equal(stuck.calls.length, stuckBefore + 1, "5 秒内不重复请求");
  // 倒计时还有时间时不发请求
  const ticking = setup();
  ticking.respond(() => ({ body: enabledPayload() }));
  await ticking.mount();
  const tickBefore = ticking.calls.length;
  ticking.intervals[0].fn();
  await flush();
  assert.equal(ticking.calls.length, tickBefore);
  assert.match(ticking.get("lanAccessCountdown").textContent, /^还剩 10:00 后换新码$/);

  // 11. 定时轮询：开启且页面可见时静默刷新；页面隐藏或已关闭时不轮询
  const polling = setup();
  polling.respond(() => ({ body: enabledPayload() }));
  await polling.mount();
  const poll = polling.intervals[1].fn;
  const pollBefore = polling.calls.length;
  poll();
  await flush();
  assert.equal(polling.calls.length, pollBefore + 1);
  assert.equal(polling.calls[polling.calls.length - 1].url, "/api/lan/settings");
  polling.context.document.hidden = true;
  poll();
  await flush();
  assert.equal(polling.calls.length, pollBefore + 1, "页面隐藏时不轮询");
  polling.context.document.hidden = false;
  polling.respond(() => { throw new Error("offline"); });
  poll();
  await flush();
  assert.equal(polling.calls.length, pollBefore + 2);
  assert.equal(polling.get("lanAccessRetryRow").hidden, true, "静默轮询失败不把页面打成读取失败");
  assert.equal(polling.get("lanAccessToggle").disabled, false);
  const idle = setup();
  await idle.mount();
  idle.intervals[1].fn();
  await flush();
  assert.equal(idle.calls.length, 1, "关闭状态不轮询");

  // 12. 没地址、没二维码时的兜底文案；二维码字段不是 svg 就不硬塞
  const plain = setup();
  plain.respond(() => ({ body: enabledPayload({ addresses: [], pairing: { code: "123456", remainingSeconds: 600, remainingAttempts: 5 } }) }));
  await plain.mount();
  assert.match(plain.get("lanAccessAddresses").innerHTML, /没有找到可用的局域网地址/);
  const noSvg = setup();
  noSvg.respond(() => ({ body: enabledPayload({ addresses: [{ ip: "10.0.0.5", kind: "tailscale", name: "Tailscale", url: "http://10.0.0.5:8768/pair", qr: "<script>alert(1)</script>" }] }) }));
  await noSvg.mount();
  assert.doesNotMatch(noSvg.get("lanAccessAddresses").innerHTML, /<script>/);
  assert.match(noSvg.get("lanAccessAddresses").innerHTML, /Tailscale 远程/);

  console.log("lan access settings checks: OK");
})().catch((error) => { console.error(error); process.exitCode = 1; });