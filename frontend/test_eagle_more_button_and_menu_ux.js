"use strict";
// 题卡「更多操作」三点按钮视觉精简 + 右键/三点菜单原地锚点方向弹出动画与交互细节回归测试
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { eagleSource, functionSource } = require("./test_eagle_source");

const html = eagleSource();
const tugThemeCss = fs.readFileSync(path.join(__dirname, "tug-theme.css"), "utf8");
const getScaleSrc = functionSource(html, "getEagleViewportZoomScale");
const posMenuSrc = functionSource(html, "positionEagleContextMenu");

function makeHarness({ vpW = 1280, vpH = 720, scale = 1 } = {}) {
  const triggerCalls = [];
  const ctx = {
    window: { innerWidth: vpW, innerHeight: vpH },
    document: {
      documentElement: {
        clientWidth: Math.round(vpW / scale),
        clientHeight: Math.round(vpH / scale),
        style: { zoom: String(scale) },
      },
    },
    readEagleUiScale: () => scale,
    getVisibleViewportHeight: (h) => h,
    setActiveContextMenuTrigger: (btn) => {
      triggerCalls.push(btn);
    },
    triggerCalls,
  };
  vm.runInNewContext(`${getScaleSrc}\n${posMenuSrc}`, ctx);
  return ctx;
}

function makeRichMenu(offsetWidth = 240, offsetHeight = 320, scale = 1) {
  const classes = new Set(["hidden"]);
  return {
    offsetWidth,
    offsetHeight,
    dataset: {},
    style: { left: "", top: "", visibility: "", transformOrigin: "" },
    classList: {
      remove(...names) { names.forEach((n) => classes.delete(n)); },
      add(...names) { names.forEach((n) => classes.add(n)); },
      contains(name) { return classes.has(name); },
    },
    getBoundingClientRect() {
      return { width: offsetWidth * scale, height: offsetHeight * scale };
    },
  };
}

test("题卡三点按钮与菜单原地弹出动画交互", async (t) => {
  await t.test("1. #eagleContextMenu 不再带 transition-all 且 CSS 禁用位置过渡、禁用固定向下 tugMenuPop", () => {
    const tagMatch = html.match(/<div\s+id="eagleContextMenu"[^>]*>/);
    assert.ok(tagMatch, "应存在 #eagleContextMenu 容器");
    assert.doesNotMatch(tagMatch[0], /transition-all|duration-75/, "#eagleContextMenu 不得带 transition-all，避免从左上角飞出");

    assert.match(html, /#eagleContextMenu\s*\{[^}]*transition:\s*none;/, "workbench.css 中 #eagleContextMenu 应显式声明 transition: none");
    assert.match(html, /#eagleContextMenu\.eagle-ctx-pop-down/, "应定义向下原地弹出动画");
    assert.match(html, /#eagleContextMenu\.eagle-ctx-pop-up/, "应定义向上原地弹出动画");

    const themeRule = tugThemeCss.match(/#eagleContextMenu\s*\{[^}]*\}/);
    assert.ok(themeRule, "tug-theme.css 应包含 #eagleContextMenu 样式");
    assert.doesNotMatch(themeRule[0], /tugMenuPop/, "tug-theme.css 不得直接绑定 tugMenuPop，否则会在测量阶段抢跑且忽略方向");
    assert.match(themeRule[0], /transition:\s*none\s*!important/, "tug-theme.css 应禁用 #eagleContextMenu 的 transition");
  });

  await t.test("2. 按钮在上方空间触发向下弹出时，锚点为 top right 且使用 eagle-ctx-pop-down", () => {
    const ctx = makeHarness({ vpW: 1280, vpH: 720, scale: 1 });
    const menu = makeRichMenu(240, 280, 1);
    const btn = {
      tagName: "BUTTON",
      getBoundingClientRect: () => ({ left: 900, right: 927, top: 120, bottom: 147, width: 27, height: 27 }),
    };
    ctx.positionEagleContextMenu(menu, { type: "click", clientX: 913, clientY: 133, currentTarget: btn, target: btn });

    assert.equal(menu.style.transformOrigin, "top right");
    assert.equal(menu.dataset.placement, "below");
    assert.equal(menu.classList.contains("eagle-ctx-pop-down"), true);
    assert.equal(menu.classList.contains("eagle-ctx-pop-up"), false);
    assert.equal(ctx.triggerCalls.at(-1), btn);
  });

  await t.test("3. 按钮靠近视口底部向上弹出时，锚点为 bottom right 且使用 eagle-ctx-pop-up", () => {
    const ctx = makeHarness({ vpW: 1280, vpH: 720, scale: 1 });
    const menu = makeRichMenu(240, 320, 1);
    const btn = {
      tagName: "BUTTON",
      getBoundingClientRect: () => ({ left: 900, right: 927, top: 640, bottom: 667, width: 27, height: 27 }),
    };
    ctx.positionEagleContextMenu(menu, { type: "click", clientX: 913, clientY: 653, currentTarget: btn, target: btn });

    assert.equal(menu.style.transformOrigin, "bottom right");
    assert.equal(menu.dataset.placement, "above");
    assert.equal(menu.classList.contains("eagle-ctx-pop-up"), true);
    assert.equal(menu.classList.contains("eagle-ctx-pop-down"), false);
    assert.equal(ctx.triggerCalls.at(-1), btn);
  });

  await t.test("4. 题卡与紧凑行的更多操作按钮改用精致 SVG 三圆点，不再使用大号 tracking-widest 文本", () => {
    const cardFn = functionSource(html, "renderSingleQuestionCardHtml");
    const compactFn = functionSource(html, "renderCompactQuestionRowHtml");
    assert.ok(cardFn, "应有 renderSingleQuestionCardHtml");
    assert.ok(compactFn, "应有 renderCompactQuestionRowHtml");
    for (const [label, fnSrc] of [["卡片视图", cardFn], ["紧凑视图", compactFn]]) {
      assert.match(fnSrc, /class="eagle-card-more-btn\b/, `${label}应使用 .eagle-card-more-btn`);
      assert.match(fnSrc, /class="eagle-more-dots-icon"/, `${label}应内嵌精致 SVG 三圆点`);
      assert.match(fnSrc, /aria-label="更多操作"/, `${label}应保留 aria-label="更多操作"`);
      assert.match(fnSrc, /aria-haspopup="menu"/, `${label}应声明 aria-haspopup="menu"`);
      assert.doesNotMatch(fnSrc, /tracking-widest/, `${label}不应再使用 tracking-widest 撑大三点`);
      assert.doesNotMatch(fnSrc, />\s*···\s*</, `${label}不应再使用文本字符 ···`);
    }
  });

  await t.test("5. 再次点击同按钮收起、隐藏清理动画与触发态、搜索框 Escape 与滚动/缩放自动收起", () => {
    const openFn = functionSource(html, "openQuestionContextMenu");
    const hideFn = functionSource(html, "hideEagleContextMenu");
    const setupFn = functionSource(html, "setupEventListeners");

    assert.match(openFn, /activeContextMenuTriggerEl === triggerBtn[\s\S]{0,80}hideEagleContextMenu\(\)/, "再次点击同一个三点按钮应关闭菜单");
    assert.match(openFn, /event\.key === 'Escape'[\s\S]{0,60}hideEagleContextMenu\(\)/, "菜单内搜索框按 Escape 应直接收起菜单");
    assert.match(hideFn, /eagle-ctx-pop-down/, "hideEagleContextMenu 应清理弹出动画类");
    assert.match(hideFn, /setActiveContextMenuTrigger\(null\)/, "hideEagleContextMenu 应重置触发按钮高亮态");
    assert.match(setupFn, /qContainer\.addEventListener\('scroll'[\s\S]{0,240}hideEagleContextMenu\(\)/, "列表滚动时若菜单展开应收起菜单");
    assert.match(setupFn, /window\.addEventListener\('resize'[\s\S]{0,240}hideEagleContextMenu\(\)/, "窗口缩放时若菜单展开应收起菜单");
  });
});
