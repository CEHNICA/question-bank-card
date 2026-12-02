"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const { eagleSource, functionSource } = require("./test_eagle_source");

const html = eagleSource();

test("练习主页面判定：最新一页是主入口，单题笔记不被练习页顶掉", () => {
  const source = functionSource(html, "oneNotePracticeList");
  assert.ok(source, "应能取到 oneNotePracticeList");
  const ctx = {};
  vm.runInNewContext(source, ctx);

  const practice = ctx.oneNotePracticeList({
    onenote: { kind: "practice", page_id: "p2", practices: [{ page_id: "p2" }, { page_id: "p1" }] },
  });
  assert.equal(practice.mainIsPractice, true);
  assert.equal(practice.practices.length, 2);

  const note = ctx.oneNotePracticeList({
    onenote: { kind: "note", page_id: "note", practices: [{ page_id: "p1" }] },
  });
  assert.equal(note.mainIsPractice, false);

  // 旧记录没有 kind，但主页面就在 practices 里：仍按练习页处理。
  const legacy = ctx.oneNotePracticeList({
    onenote: { page_id: "p1", practices: [{ page_id: "p1" }] },
  });
  assert.equal(legacy.mainIsPractice, true);
});

test("详情栏的打开按钮带日期下拉，只有一条记录时不显示箭头", () => {
  const source = functionSource(html, "renderInspectorOneNoteBox");
  assert.ok(source, "应能取到 renderInspectorOneNoteBox");
  assert.match(source, /onenote-open-split/);
  assert.match(source, /toggleOneNoteHistory/);
  assert.match(source, /showHistory \?/);
  assert.doesNotMatch(source, /📝/);
});

test("取消 OneNote 关联只放在题目右键菜单里，详情栏不再放 ✕", () => {
  const inspector = functionSource(html, "renderInspectorOneNoteBox");
  assert.doesNotMatch(inspector, /unbindOneNotePage/);
  const menu = functionSource(html, "openQuestionContextMenu");
  assert.match(menu, /unbindOneNotePage/);
});

test("点某一天打开对应练习页，而不是总打开最新一页", () => {
  assert.match(functionSource(html, "openOneNotePage"), /practice_page_id/);
  assert.match(functionSource(html, "toggleOneNoteHistory"), /openOneNoteHistoryPage/);
  assert.match(functionSource(html, "openOneNoteHistoryPage"), /openOneNotePage\(qid, '', pageId\)/);
});

test("顺序对话框把当前这次练习编号一起提交", () => {
  const source = functionSource(html, "openOneNotePracticeOrder");
  assert.ok(source, "应能取到 openOneNotePracticeOrder");
  assert.match(source, /practice_id: practiceId/);
  assert.match(source, /data-session/);
});

test("时间轴把每一页练习的 page_id 一起传给打开动作", () => {
  assert.match(html, /jumpFromTimelineToQuestion\('\$\{qidArg\}', true, '\$\{objArg\}', '\$\{pageArg\}'\)/);
  assert.match(functionSource(html, "jumpFromTimelineToQuestion"), /practicePageId/);
});

test("时间轴可以只开一道题的记录", () => {
  assert.match(functionSource(html, "loadOneNoteTimeline"), /qid=/);
  assert.match(functionSource(html, "openOneNoteTimelineForQuestion"), /oneNoteTimelineQuestionId/);
});
