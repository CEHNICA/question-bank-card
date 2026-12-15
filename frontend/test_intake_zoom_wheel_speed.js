const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const read = (rel) => fs.readFileSync(path.join(__dirname, rel), "utf8");

function loadWheelScale(js) {
  const span = Number(js.match(/const SPLIT_ZOOM_WHEEL_SPAN = (\d+);/)?.[1]);
  const floor = Number(js.match(/const SPLIT_ZOOM_WHEEL_FLOOR = ([\d.]+);/)?.[1]);
  const body = js.match(/\n\s{4}function wheelZoomScale\(deltaY, deltaMode\) \{[\s\S]*?\n\s{4}\}\n/);
  assert.ok(body, "应有 wheelZoomScale 定义");
  return new Function(
    `const SPLIT_ZOOM_WHEEL_SPAN = ${span}; const SPLIT_ZOOM_WHEEL_FLOOR = ${floor}; ${body[0]} return wheelZoomScale;`
  )();
}

test("Ctrl+滚轮不再匀速走固定步长，而是按滚动速度换算倍率", () => {
  const js = read("intake-split-canvas.js");
  assert.ok(
    !/const step = ev\.deltaY < 0 \? 0\.12 : -0\.12/.test(js),
    "固定 ±0.12 的匀速写法要去掉"
  );
  assert.match(js, /clampZoom\(prevZoom \* wheelZoomScale\(ev\.deltaY, ev\.deltaMode\)\)/);
});

test("滚轮倍率：一格约 15%、快滚跨得多、往下滚对称、有保底也有上限", () => {
  const scale = loadWheelScale(read("intake-split-canvas.js"));
  const one = scale(-100, 0);
  assert.ok(Math.abs(one - 1.15) < 0.03, `标准一格应约 15%（实测 ${one}）`);

  const fast = scale(-300, 0);
  assert.ok(fast > one + 0.2, `滚得快应跨得更多（一格 ${one} vs 快滚 ${fast}）`);

  const back = scale(100, 0);
  assert.ok(Math.abs(back - (2 - one)) < 0.04, `往下滚应与往上滚对称（${back}）`);

  const tiny = scale(-3, 0);
  assert.ok(tiny >= 1.04, `极小位移也要有感（${tiny}）`);

  const huge = scale(-4000, 0);
  assert.ok(huge >= 2 && huge <= 2.001, `单次最多翻一倍，不能一抖到底（${huge}）`);

  assert.strictEqual(scale(0, 0), 1, "没有位移就不动");
});

test("滚轮缩放以鼠标所指的那一点为中心，且缩放过程不重渲染整页", () => {
  const js = read("intake-split-canvas.js");
  assert.match(js, /const anchorU = before && before\.width/, "要有锚点归一化坐标");
  assert.match(js, /const anchorV = before && before\.height/, "纵向锚点也要算");
  assert.match(js, /const targetLeft = sheetLeft \+ anchorU \* nextWidth/, "滚动位置按新纸宽反解");
  assert.match(js, /Math\.max\(0, \(innerWidth - nextWidth\) \/ 2\)/, "纸面居中留白要算进去");
  // 曾经的问题：每滚一格都 renderCanvas() 整页重建 → 画面闪 + 位置先归零再跳回来，看着像抽搐。
  const wheelBlock = js.slice(js.indexOf('"wheel"'), js.indexOf("passive: false"));
  assert.ok(
    !/renderCanvas\(\)/.test(wheelBlock),
    "滚轮里不能再整页重渲染，只换纸宽"
  );
  assert.match(js, /sheet\.style\.transitionProperty = "none"/, "写宽度时要临时摘掉过渡");
  assert.match(js, /void stage\.scrollWidth;/, "写完宽度要强制一次布局再定位");
});
