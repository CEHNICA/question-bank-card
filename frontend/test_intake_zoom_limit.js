const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const read = (rel) => fs.readFileSync(path.join(__dirname, rel), "utf8");

test("原卷对照画布能放大到看清小字：上限从 240% 放到 600%", () => {
  const js = read("intake-split-canvas.js");
  const maxMatch = js.match(/const SPLIT_ZOOM_MAX = ([\d.]+);/);
  assert.ok(maxMatch, "应有 SPLIT_ZOOM_MAX 常量");
  const max = Number(maxMatch[1]);
  assert.ok(max >= 4, `上限要比旧的 2.4 大一截（现在是 ${max}）`);
  assert.ok(
    !/Math\.min\(2\.4/.test(js) && !/Math\.max\(0\.6/.test(js),
    "不能再有散落各处、写死 2.4 / 0.6 的夹取"
  );
  const clamps = js.match(/clampZoom\(/g) || [];
  assert.ok(
    clamps.length >= 4,
    "夹取要收在一处（定义 + applyZoom + syncSheetWidth + 滚轮判等），别散落回各处"
  );
  assert.ok(/function clampZoom\(value\)/.test(js), "夹取函数要有定义");
  assert.ok(
    /Math\.min\(SPLIT_ZOOM_MAX, Math\.max\(SPLIT_ZOOM_MIN, n\)\)/.test(js),
    "夹取要在新上下限之间"
  );
  const applies = js.match(/applyZoom\(/g) || [];
  assert.ok(
    applies.length >= 5,
    "按钮、Ctrl+滚轮、键盘 +/- 都要走同一个 applyZoom（至少 5 次调用，含定义）"
  );
});

test("缩放在 100% 下方与上方都还有回退空间", () => {
  const js = read("intake-split-canvas.js");
  assert.ok(/const SPLIT_ZOOM_MIN = 0\.6;/.test(js), "缩小的下限保持 60%");
  assert.ok(/const SPLIT_ZOOM_STEP = 0\.15;/.test(js), "步进保持 15%");
  assert.ok(
    /applyZoom\(1\)/.test(js),
    "点百分比标签或按 0 仍能一键回到 100%"
  );
});
