"use strict";
// Eagle 工作台开启界面缩放（html style.zoom）时，三点菜单/右键菜单/飞出子菜单必须按 scale 换算坐标，
// 防止菜单被浏览器二次乘以 zoom 甩到屏幕最右侧并裁切。
const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const { eagleSource, functionSource } = require("./test_eagle_source");

const html = eagleSource();
const getScaleSrc = functionSource(html, "getEagleViewportZoomScale");
const posMenuSrc = functionSource(html, "positionEagleContextMenu");
const flyoutSrc = functionSource(html, "orientEagleMenuFlyout");

function makeHarness({ vpW = 1024, vpH = 720, scale = 1.25 } = {}) {
  const ctx = {
    window: { innerWidth: vpW, innerHeight: vpH },
    document: { documentElement: { clientWidth: Math.round(vpW / scale), clientHeight: Math.round(vpH / scale), style: { zoom: String(scale) } } },
    readEagleUiScale: () => scale,
    getVisibleViewportHeight: (h) => h,
  };
  vm.runInNewContext(`${getScaleSrc}\n${posMenuSrc}\n${flyoutSrc}`, ctx);
  return ctx;
}

function makeMenu(offsetWidth, offsetHeight, scale) {
  const classes = new Set(["hidden"]);
  return {
    offsetWidth,
    offsetHeight,
    style: { left: "", top: "", visibility: "" },
    classList: {
      remove(name) { classes.delete(name); },
      add(name) { classes.add(name); },
      contains(name) { return classes.has(name); },
    },
    getBoundingClientRect() {
      return { width: offsetWidth * scale, height: offsetHeight * scale };
    },
  };
}

test("Eagle 界面缩放下的三点/右键菜单与子菜单定位", async (t) => {
  await t.test("1. zoom=1.25 点击卡片右下角「···」按钮：右对齐按钮且上方展开，不飞出右边界", () => {
    const scale = 1.25;
    const ctx = makeHarness({ vpW: 1024, vpH: 720, scale });
    const menu = makeMenu(260, 360, scale); // 视觉尺寸 325 x 450
    const btn = {
      tagName: "BUTTON",
      getBoundingClientRect: () => ({ left: 645, right: 705, top: 610, bottom: 642, width: 60, height: 32 }),
    };
    ctx.positionEagleContextMenu(menu, { type: "click", clientX: 675, clientY: 626, currentTarget: btn, target: btn });

    const leftCss = parseFloat(menu.style.left);
    const topCss = parseFloat(menu.style.top);
    const visualLeft = leftCss * scale;
    const visualRight = visualLeft + 260 * scale;
    const visualTop = topCss * scale;
    const visualBottom = visualTop + 360 * scale;

    assert.ok(Math.abs(visualRight - 705) <= 2, `期望右边缘对齐按钮 705，实际 ${visualRight}`);
    assert.ok(visualLeft >= 12 && visualRight <= 1024 - 12, `水平越界: [${visualLeft}, ${visualRight}]`);
    assert.ok(visualBottom <= 610, `下方放不下时应翻到按钮上方，实际 bottom=${visualBottom}`);
    assert.ok(visualTop >= 12, `顶部越界: ${visualTop}`);
    assert.equal(menu.style.visibility, "visible");
    assert.equal(menu.classList.contains("hidden"), false);
  });

  await t.test("2. zoom=1.4 右键靠近右下角：视觉边界严格夹在视口内", () => {
    const scale = 1.4;
    const ctx = makeHarness({ vpW: 1280, vpH: 720, scale });
    const menu = makeMenu(260, 320, scale); // 视觉尺寸 364 x 448
    ctx.positionEagleContextMenu(menu, { type: "contextmenu", clientX: 1120, clientY: 680 });

    const visualLeft = parseFloat(menu.style.left) * scale;
    const visualRight = visualLeft + 260 * scale;
    const visualTop = parseFloat(menu.style.top) * scale;
    const visualBottom = visualTop + 320 * scale;

    assert.ok(visualRight <= 1280 - 11, `右侧被裁切: right=${visualRight}`);
    assert.ok(visualLeft >= 11, `左侧越界: left=${visualLeft}`);
    assert.ok(visualBottom <= 720 - 11, `底部被裁切: bottom=${visualBottom}`);
    assert.ok(visualTop >= 11, `顶部越界: top=${visualTop}`);
  });

  await t.test("3. 键盘触发「···」(clientX/Y=0) 锚定到按钮，不跳去左上角", () => {
    const scale = 1.2;
    const ctx = makeHarness({ vpW: 1200, vpH: 800, scale });
    const menu = makeMenu(240, 200, scale); // 视觉尺寸 288 x 240
    const btn = {
      tagName: "BUTTON",
      getBoundingClientRect: () => ({ left: 500, right: 540, top: 200, bottom: 232, width: 40, height: 32 }),
    };
    ctx.positionEagleContextMenu(menu, { type: "click", clientX: 0, clientY: 0, currentTarget: btn, target: btn });

    const visualRight = parseFloat(menu.style.left) * scale + 240 * scale;
    const visualTop = parseFloat(menu.style.top) * scale;
    assert.ok(Math.abs(visualRight - 540) <= 2, `期望对齐按钮右侧 540，实际 ${visualRight}`);
    assert.ok(Math.abs(visualTop - 238) <= 2, `期望落在按钮下方 238，实际 ${visualTop}`);
  });

  await t.test("4. 按钮已从 DOM 卸载时安全退回到 clientX/clientY ÷ scale", () => {
    const scale = 1.25;
    const ctx = makeHarness({ vpW: 1200, vpH: 800, scale });
    const menu = makeMenu(240, 200, scale);
    const detachedBtn = {
      tagName: "BUTTON",
      getBoundingClientRect: () => ({ left: 0, right: 0, top: 0, bottom: 0, width: 0, height: 0 }),
    };
    ctx.positionEagleContextMenu(menu, { type: "click", clientX: 500, clientY: 300, currentTarget: detachedBtn, target: detachedBtn });
    assert.equal(menu.style.left, "400px");
    assert.equal(menu.style.top, "240px");
  });

  await t.test("5. 飞出子菜单按 zoom 后的实际视觉宽度决定是否向左展开", () => {
    const scale = 1.4;
    const ctx = makeHarness({ vpW: 1000, vpH: 720, scale });
    const classes = new Set();
    const flyout = {
      offsetWidth: 220, // 视觉宽 308px；右侧仅剩 260px，旧逻辑 220 不会翻左，新逻辑必须翻左
      classList: {
        remove(c) { classes.delete(c); },
        add(c) { classes.add(c); },
      },
    };
    const host = {
      offsetWidth: 200,
      querySelector: () => flyout,
      getBoundingClientRect: () => ({ right: 740, width: 200 * scale }),
    };
    ctx.orientEagleMenuFlyout(host);
    assert.equal(classes.has("open-left"), true);
  });
});
