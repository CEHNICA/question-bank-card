"use strict";

// N1：题库列表在「改标签 / 星级 / 答案 / 配图」等只重画卡片、筛选条件没变的操作后，
// 不许跳回第一题。群里反馈：「碰到旁边的标签或者别的就又回到第一题」。
//
// 设计判据：
//   1. 记录上次渲染时的筛选快照（lastRenderedFilterSignature）。
//   2. 显式传 preserveQuestionPosition: true，或筛选快照没变（只是题卡内容更新）时，
//      保留滚动位置；只有真正换了筛选 / 目录 / 关键词才回顶部。
//   3. 重画前先抓锚点（可见卡片 + 偏移），重画后按锚点恢复，而不是直接清掉 innerHTML。
const test = require("node:test");
const assert = require("node:assert/strict");
const { eagleSource, functionSource } = require("./test_eagle_source");

const html = eagleSource();
const applyFilters = functionSource(html, "applyFilters");

assert.ok(applyFilters, "应能取出 applyFilters 函数体");

test("N1 列表滚动位置保持", async (t) => {
  await t.test("1. 维护上次渲染的筛选快照", () => {
    assert.match(html, /let lastRenderedFilterSignature = '';/, "必须声明筛选快照变量");
    assert.match(
      applyFilters,
      /const currentFilterSignature = JSON\.stringify\(filterState\);/,
      "渲染前要先取当前筛选快照"
    );
    assert.match(
      applyFilters,
      /lastRenderedFilterSignature = currentFilterSignature;/,
      "渲染后要回写筛选快照"
    );
  });

  await t.test("2. 筛选没变时保留位置，筛选变了才回顶部", () => {
    assert.match(
      applyFilters,
      /const filterChanged = currentFilterSignature !== lastRenderedFilterSignature;/,
      "要能判断筛选是否变过"
    );
    assert.match(
      applyFilters,
      /const keepPosition = preserveQuestionPosition \|\| \(!filterChanged && lastRenderedFilterSignature !== ''\);/,
      "显式保留位置或筛选没变时都应保留滚动位置"
    );
  });

  await t.test("3. 重画前抓锚点、重画后恢复锚点", () => {
    const anchorAt = applyFilters.indexOf("captureQuestionListScroll(container)");
    // 正常列表路径会写「正在载入试题」占位；回收站/时间轴分支的 innerHTML 清空在前，不算。
    const wipeAt = applyFilters.indexOf("正在载入试题");
    const renderAt = applyFilters.indexOf("renderNextQuestionChunk()");
    const restoreAt = applyFilters.indexOf("restoreQuestionListScroll(container, scrollAnchor)");
    assert.ok(anchorAt >= 0, "重画前要抓滚动锚点");
    assert.ok(wipeAt >= 0, "重画会清空列表容器");
    assert.ok(renderAt >= 0, "重画后要走分块渲染");
    assert.ok(restoreAt >= 0, "重画后要按锚点恢复");
    assert.ok(anchorAt < wipeAt, "抓锚点必须在清空列表之前");
    assert.ok(renderAt < restoreAt, "恢复锚点必须在分块渲染之后");
  });

  await t.test("4. 锚点按可见题卡 + 偏移定位，找不到才退回纯滚动位置", () => {
    const capture = functionSource(html, "captureQuestionListScroll");
    const restore = functionSource(html, "restoreQuestionListScroll");
    assert.ok(capture, "应存在 captureQuestionListScroll");
    assert.ok(restore, "应存在 restoreQuestionListScroll");
    assert.match(capture, /questionId:/, "锚点要记录题卡 id");
    assert.match(capture, /offset:/, "锚点要记录相对偏移");
    assert.match(restore, /scrollToQuestionId/, "优先按题卡 id 定位");
    assert.match(restore, /container\.scrollTop = anchor\.scrollTop/, "题卡已离开筛选时退回纯滚动位置");
  });
});
