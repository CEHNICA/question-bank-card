"use strict";

// 新增一种题库视图：在大卡片（card）之外提供紧凑速览（compact 单行）。
// 不做经典分页、保留连续滚动；切换后保留滚动位置，偏好存本机 localStorage。
//
// 设计判据：
//   1. 视图模式持久化：key 为 eagle_view_mode_v1，默认 card，仅 'compact' 才切紧凑。
//   2. setViewMode 只接受 card/compact，写偏好后按保留位置重画。
//   3. 工具栏有卡片/紧凑两个切换按钮，aria-pressed 反映当前模式。
//   4. 列表渲染把当前模式传给虚拟列表；紧凑行复用既有 compact 模板。
const test = require("node:test");
const assert = require("node:assert/strict");
const { eagleSource, functionSource } = require("./test_eagle_source");

const html = eagleSource();
const setViewMode = functionSource(html, "setViewMode");
const syncButtons = functionSource(html, "syncViewModeButtons");

assert.ok(setViewMode, "应能取出 setViewMode 函数体");

test("题库视图 card/compact 切换", async (t) => {
  await t.test("1. 偏好存本机，默认大卡片，仅 compact 被识别", () => {
    assert.match(html, /const EAGLE_VIEW_MODE_KEY = 'eagle_view_mode_v1';/, "要有视图模式偏好 key");
    assert.match(
      html,
      /localStorage\.getItem\(EAGLE_VIEW_MODE_KEY\) === 'compact' \? 'compact' : 'card'/,
      "默认 card，只有存了 compact 才用紧凑"
    );
  });

  await t.test("2. setViewMode 只接受 card/compact，写偏好并保留位置重画", () => {
    assert.match(setViewMode, /if \(mode !== 'card' && mode !== 'compact'\) return;/, "非法模式直接忽略");
    assert.match(setViewMode, /localStorage\.setItem\(EAGLE_VIEW_MODE_KEY, mode\)/, "切换后写入偏好");
    assert.match(
      setViewMode,
      /applyFilters\(\{ preserveQuestionPosition: true \}\)/,
      "切换视图保留当前滚动位置"
    );
  });

  await t.test("3. 全局暴露切换函数，按钮态随当前模式同步", () => {
    assert.match(html, /window\.setViewMode = setViewMode;/, "按钮 onclick 需要全局可调用");
    assert.ok(syncButtons, "应存在 syncViewModeButtons");
    assert.match(syncButtons, /data-view-mode/, "按钮按 data-view-mode 匹配当前模式");
    assert.match(syncButtons, /aria-pressed/, "按钮要回写 aria-pressed");
  });

  await t.test("4. 工具栏提供卡片 / 紧凑两个入口", () => {
    assert.match(html, /data-view-mode="card"/, "卡片视图按钮");
    assert.match(html, /data-view-mode="compact"/, "紧凑视图按钮");
    assert.match(html, /setViewMode\('card'\)/, "卡片视图按钮可调用");
    assert.match(html, /setViewMode\('compact'\)/, "紧凑视图按钮可调用");
  });

  await t.test("5. 渲染把当前模式交给虚拟列表", () => {
    assert.match(html, /setItems\(filteredQuestions, currentViewMode,/, "列表喂给虚拟列表时带上当前视图模式");
    assert.match(html, /renderItemHtml: \(q, mode\) =>/, "渲染回调按模式分发");
    assert.match(html, /renderSingleQuestionCardHtml\(q\)/, "卡片模式用大卡片模板");
    assert.match(html, /renderCompactQuestionRowHtml\(q\)/, "紧凑模式复用既有 compact 模板");
  });
});
