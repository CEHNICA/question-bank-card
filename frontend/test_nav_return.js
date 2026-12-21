"use strict";
// #99 全站统一 return_to / from 导航契约与开放重定向防御守卫测试
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const NavReturn = require("./nav-return.js");

test("Whiteboard traverses history only for the exact intended Eagle URL", () => {
  const old = global.window;
  const origin = "http://127.0.0.1:8768";
  const location = { origin, pathname: "/whiteboard", search: "?from=%2Feagle%3Fx%3D1", href: origin + "/whiteboard" };
  let count = 0;
  const previous = { url: origin + "/eagle?x=1" };
  global.window = { location, history: { back() { count++; } },
    navigation: { currentEntry: { index: 1 }, entries: () => [previous, {}] } };
  try {
    NavReturn.go({ storage: null });
    assert.equal(count, 1);
    for (const url of [origin + "/eagle?x=2", origin + "/whiteboard", "https://example.org/eagle?x=1"]) {
      previous.url = url;
      NavReturn.go({ storage: null });
      assert.equal(location.href, "/eagle?x=1");
      assert.equal(count, 1);
    }
  } finally {
    if (old === undefined) delete global.window;
    else global.window = old;
  }
});

function makeMemoryStorage() {
  const map = new Map();
  return {
    getItem(k) { return map.has(k) ? map.get(k) : null; },
    setItem(k, v) { map.set(k, String(v)); },
    removeItem(k) { map.delete(k); },
  };
}

test("#99 NavReturn 统一导航契约、安全校验、全站守卫与状态恢复", async (t) => {
  await t.test("1. 模板守卫：白板/阅读器/知识图谱/设置/练习返回控件禁止硬编码 href=/eagle 或 href=/，统一带 data-nav-back", () => {
    const pages = [
      { file: "whiteboard/index.html", idsOrClasses: ["wbBackLink"] },
      { file: "reader/index.html", idsOrClasses: ["rd-btn", "rd-icon-link"] },
      { file: "knowledge-graph/index.html", idsOrClasses: ["kg-btn", "kg-back-link"] },
      { file: "index.html", idsOrClasses: ["settingsReturn"] },
      { file: "practice.html", idsOrClasses: ["practiceReturn"] },
    ];
    for (const p of pages) {
      const html = fs.readFileSync(path.join(__dirname, p.file), "utf8");
      assert.match(html, /nav-return\.js/, `${p.file} 必须加载 nav-return.js`);
      assert.match(html, /data-nav-back/, `${p.file} 返回控件必须声明 data-nav-back`);
      // 不允许在带 data-nav-back 的返回链接上硬编码 href="/eagle" 或 href="/"
      const backTags = html.match(/<a[^>]*data-nav-back[^>]*>/g) || [];
      assert.ok(backTags.length >= 1, `${p.file} 应至少有一个 data-nav-back 返回控件`);
      for (const tag of backTags) {
        assert.doesNotMatch(tag, /\bhref="\/(?:eagle)?"/, `${p.file} 返回控件不应写死 href: ${tag}`);
      }
    }
    const wbHtml = fs.readFileSync(path.join(__dirname, "whiteboard/index.html"), "utf8");
    assert.doesNotMatch(wbHtml, /id="wbBackLink"[^>]*href="\/eagle"/);
    const readerHtml = fs.readFileSync(path.join(__dirname, "reader/index.html"), "utf8");
    assert.doesNotMatch(readerHtml, /href="\/eagle"/);
    const kgHtml = fs.readFileSync(path.join(__dirname, "knowledge-graph/index.html"), "utf8");
    assert.doesNotMatch(kgHtml, /href="\/eagle"/);
  });

  await t.test("2. CWE-601 安全校验：合法站内路径通过，协议相对/外站/反斜杠混淆/控制字符/超长路径全部拒绝", () => {
    const origin = "http://127.0.0.1:8765";
    assert.equal(NavReturn.sanitizeReturnPath("/eagle", origin), "/eagle");
    assert.equal(NavReturn.sanitizeReturnPath("/eagle?page=12&tag=geo#q-9", origin), "/eagle?page=12&tag=geo#q-9");
    assert.equal(NavReturn.sanitizeReturnPath("/whiteboard?board=abc", origin), "/whiteboard?board=abc");

    assert.equal(NavReturn.sanitizeReturnPath("//evil.com", origin), "");
    assert.equal(NavReturn.sanitizeReturnPath("//evil.com/eagle", origin), "");
    assert.equal(NavReturn.sanitizeReturnPath("http://evil.com/eagle", origin), "");
    assert.equal(NavReturn.sanitizeReturnPath("https://evil.com", origin), "");
    assert.equal(NavReturn.sanitizeReturnPath("/\\/\\evil.com", origin), "");
    assert.equal(NavReturn.sanitizeReturnPath("/eagle\r\nSet-Cookie:a=1", origin), "");
    assert.equal(NavReturn.sanitizeReturnPath("javascript:alert(1)", origin), "");
    assert.equal(NavReturn.sanitizeReturnPath("/unknown-external-path", origin), "");
    assert.equal(NavReturn.sanitizeReturnPath("/eagle?q=" + "a".repeat(2100), origin), "");
  });

  await t.test("3. 优先级与 F5 刷新保活：?from > sessionStorage > 同源 referrer > 白名单默认页", () => {
    const storage = makeMemoryStorage();
    const origin = "http://127.0.0.1:8765";

    // (a) 带非法 ?from=//evil.com -> 拒绝并标记 rejected，回退默认页
    const badLoc = { origin, pathname: "/whiteboard", search: "?qid=q1&from=//evil.com", hash: "" };
    assert.equal(NavReturn.capture({ location: badLoc, storage, referrer: "" }), "");
    assert.equal(NavReturn.wasInvalidParamRejected(), true);
    assert.equal(NavReturn.href({ location: badLoc, storage, referrer: "", fallback: "/eagle" }), "/eagle");

    // (b) 正常 ?from=/eagle?page=12 进入白板 -> 落 sessionStorage
    const goodLoc = { origin, pathname: "/whiteboard", search: "?qid=q1&from=%2Feagle%3Fpage%3D12", hash: "" };
    assert.equal(NavReturn.capture({ location: goodLoc, storage, referrer: "" }), "/eagle?page=12");
    assert.equal(NavReturn.wasInvalidParamRejected(), false);
    assert.equal(NavReturn.href({ location: goodLoc, storage, referrer: "" }), "/eagle?page=12");
    assert.equal(NavReturn.label("/eagle?page=12"), "返回题库第 12 页");

    // (c) 白板里 F5 刷新（URL 变成 ?board=b1 不再带 ?from）-> 从 sessionStorage 恢复
    const reloadLoc = { origin, pathname: "/whiteboard", search: "?board=b1", hash: "" };
    assert.equal(NavReturn.capture({ location: reloadLoc, storage, referrer: "" }), "/eagle?page=12");
    assert.equal(NavReturn.href({ location: reloadLoc, storage, referrer: "" }), "/eagle?page=12");

    // (d) 空白 sessionStorage 时兜底同源 referrer
    const freshStorage = makeMemoryStorage();
    assert.equal(
      NavReturn.href({
        location: { origin, pathname: "/reader", search: "?paper=p1", hash: "" },
        storage: freshStorage,
        referrer: `${origin}/eagle?smart=recent`,
      }),
      "/eagle?smart=recent"
    );
  });

  await t.test("4. 端到端往返：题库第 3 页 + 筛选 + scrollTop=840 -> 进白板 -> 返回 -> 精确恢复状态与滚动", () => {
    const storage = makeMemoryStorage();
    const origin = "http://127.0.0.1:8765";
    const eagleLoc = { origin, pathname: "/eagle", search: "?page=3", hash: "" };

    // 离开题库前保存视图状态 + 构造带 from 的白板链接
    NavReturn.saveViewState("eagle", {
      scrollTop: 840,
      activeQuestionId: "q-42",
      folderActiveId: "tag:solid-geo",
      filters: { keyword: "立体几何", smartFilter: "unreviewed" },
    }, { storage });

    const wbUrl = NavReturn.buildUrl("/whiteboard?qid=q-42", { location: eagleLoc });
    assert.equal(wbUrl, "/whiteboard?qid=q-42&from=%2Feagle%3Fpage%3D3");

    // 进入白板捕获来源并点击返回
    const parsedWb = new URL(wbUrl, origin);
    const wbLoc = { origin, pathname: parsedWb.pathname, search: parsedWb.search, hash: "" };
    NavReturn.capture({ location: wbLoc, storage });
    let navigatedTo = "";
    NavReturn.go({ location: wbLoc, storage, navigate: (dest) => { navigatedTo = dest; } });
    assert.equal(navigatedTo, "/eagle?page=3");

    // 回到题库消费状态，history.scrollRestoration 切为 manual，原筛选与滚动位置一致
    const fakeHistory = { scrollRestoration: "auto" };
    const restored = NavReturn.consumeViewState("eagle", { storage, history: fakeHistory });
    assert.equal(fakeHistory.scrollRestoration, "manual");
    assert.equal(restored.scrollTop, 840);
    assert.equal(restored.activeQuestionId, "q-42");
    assert.equal(restored.filters.keyword, "立体几何");
    // 消费后不再重复触发
    assert.equal(NavReturn.consumeViewState("eagle", { storage }), null);
  });

  await t.test("5. 白板切板走 pushState + popstate 监听，workbench 跳转统一经 navigateWithReturn", () => {
    const wbJs = fs.readFileSync(path.join(__dirname, "whiteboard/whiteboard.js"), "utf8");
    assert.match(wbJs, /window\.history\.pushState\(/, "白板切板应调用 pushState");
    assert.match(wbJs, /window\.addEventListener\('popstate'/, "白板应监听 popstate 响应浏览器后退");
    const eagleJs = fs.readFileSync(path.join(__dirname, "eagle/workbench.js"), "utf8");
    assert.match(eagleJs, /function navigateWithReturn\(/);
    assert.match(eagleJs, /NavReturn\?\.saveViewState/);
    assert.match(eagleJs, /NavReturn\?\.consumeViewState/);
  });

  await t.test("6. 题库离开即存档、按页面「返回」也算恢复（不能只认浏览器后退）", () => {
    const eagleJs = fs.readFileSync(path.join(__dirname, "eagle/workbench.js"), "utf8");
    // 离开时存一份：不止 navigateWithReturn 那几个入口，纯 <a href> 的出口也要存。
    const pagehideBlock = eagleJs.match(/addEventListener\('pagehide',\s*\(\)\s*=>\s*\{[\s\S]*?\n\s*\}\);/);
    assert.ok(pagehideBlock, "题库应注册 pagehide 存档");
    assert.match(pagehideBlock[0], /saveViewState\?\.\('eagle'/, "pagehide 时要把当前题库视图存进 NavReturn");

    // 返回时消费：必须独立于 back_forward 判断，否则点页面里的「返回」是新导航，永远不会恢复。
    assert.match(eagleJs, /const navView = window\.NavReturn\?\.consumeViewState/, "init 要消费 NavReturn 快照");
    assert.match(eagleJs, /if \(navView && !saved\)/, "快照恢复不能只挂在 back_forward 分支上");
    assert.match(eagleJs, /folderTreeState\.activeId = navView\.folderActiveId/, "恢复所在目录");
    assert.match(eagleJs, /filterState, navView\.filters \|\| \{\}/, "恢复筛选条件");

    // 勾选（试题篮）与滚动位置也要跟着回去。
    const snapshot = eagleJs.match(/function captureEagleViewSnapshot\(\)[\s\S]*?\n\s{4}\}/);
    assert.ok(snapshot, "题库应保留 captureEagleViewSnapshot");
    assert.match(snapshot[0], /selected: \[\.\.\.selectedQuestionIds\]/, "离开时要把已勾选的题带上");
    assert.match(snapshot[0], /scrollTop:/, "离开时要把列表滚动位置带上");
  });
});
