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

  await t.test("6. 紧凑行选中题同样有绿色高亮（与卡片对等）", () => {
    // CSS 选中强化规则必须同时覆盖大卡片和紧凑单行，不能只挂 .eagle-question-card。
    assert.match(
      html,
      /\.eagle-question-card\.border-emerald-500,\s*\.compact-row\.border-emerald-500/,
      "紧凑行选中态复用卡片的绿边框与聚焦阴影"
    );
    // 切换高亮走 classList 增删，不能再靠整串 className 精确替换：
    // 紧凑行的空闲边框是 border-slate-200/90，与卡片的 border-slate-200/80 不一致，
    // 整串替换会对紧凑行落空，导致点选后绿框加不上。
    const focusBody = functionSource(html, "focusQuestion");
    assert.ok(focusBody, "应能取出 focusQuestion 函数体");
    assert.match(focusBody, /classList\.toggle/, "高亮类用 classList 切换，兼容两种视图");
    assert.match(focusBody, /border-slate-200\/90/, "紧凑行的空闲边框被纳入选中/取消选中处理");
    assert.doesNotMatch(focusBody, /className\.replace/, "不能再用整串 className 替换（紧凑行会落空）");
  });

  await t.test("7. 紧凑行点「展开」就地变成标准题卡，离开/滚出自动收起", () => {
    const compactBody = functionSource(html, "renderCompactQuestionRowHtml");
    assert.ok(compactBody, "应能取出 renderCompactQuestionRowHtml 函数体");
    // 紧凑行题干被截断，必须有明写的「展开」按钮：点开后这一行直接换成普通大题卡，
    // 不再自己拼一个缩水版详情块，也不依赖双击 / 右键弹窗。
    assert.match(compactBody, /toggleCompactRow\('/, "紧凑行有展开按钮");
    assert.match(compactBody, />展开<\/button>/, "按钮上明写「展开」两个字");
    assert.doesNotMatch(compactBody, /compact_detail_/, "紧凑行不再自造内联详情块");
    // 展开后走标准题卡模板（完整题面 + 解析 + 标签 + 全部操作）。
    assert.match(
      html,
      /renderSingleQuestionCardHtml\(q, \{ compactExpanded: true \}\)/,
      "展开的紧凑题用普通题卡模板渲染"
    );
    const cardBody = functionSource(html, "renderSingleQuestionCardHtml");
    assert.ok(cardBody, "应能取出 renderSingleQuestionCardHtml 函数体");
    assert.match(cardBody, /compactExpanded/, "题卡模板支持紧凑展开态");
    assert.match(cardBody, /maybeCollapseCompactRow\(/, "展开成的题卡鼠标离开触发延时收起");
    assert.match(cardBody, /collapseCompactRow\('/, "题卡上有「收起」按钮可手动收回紧凑行");
    assert.match(cardBody, />收起<\/button>/, "收起按钮明写「收起」");
    assert.match(html, /collapseCompactRowsOutOfView\(/, "滚出可视区自动收起");
    // 变式标签对齐卡片：可点击跳进变式题组，不能是纯展示 span。
    assert.match(compactBody, /openDedupCenterModal\('groups'\)/, "紧凑行变式可点进变式题组");
    assert.doesNotMatch(compactBody, /<span class="[^"]*">🔄 变式/, "紧凑行变式不再是纯展示 span");
  });
});
