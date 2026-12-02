"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const { eagleSource, functionSource } = require("./test_eagle_source");

const html = eagleSource();
const funcs = ["openOneNotePage", "startOneNoteAttempt", "openFolderOneNotePractice", "batchOpenOneNote", "openOneNotePractice"].map((name) => {
  const body = functionSource(html, name);
  assert.ok(body, `应能取到 ${name}`);
  return body;
}).join("\n");

function fixture({ warning = "", failure = false, linked = true, folderId = "" } = {}) {
  const calls = [], messages = [], releases = [];
  const q = { id: "fake", ...(linked ? { onenote: { page_id: "old" } } : {}) };
  const ctx = {
    questionsData: [q], API_BASE: "", ONE_NOTE_OPEN_STEPS: [], ONE_NOTE_CREATE_STEPS: [],
    filterState: { userFolderId: folderId },
    filteredQuestions: [{ id: "second" }, { id: "fake" }, { id: "unselected" }],
    selectedQuestionIds: new Set(["fake", "second", "offscreen"]),
    hasQuestionOneNote: item => Boolean(item.onenote?.page_id || item.onenote?.url),
    releaseAppTopmostForExternalApp: () => releases.push("release"),
    oneNoteBusyBlocked: () => false, showOneNoteBusy: () => 1, hideOneNoteBusy: () => {},
    refreshOneNoteFilterAndCounts: () => {}, showToast: (...args) => messages.push(args),
    fetch: async (url, opts) => {
      calls.push({ url, opts });
      return { ok: !failure, json: async () => failure ? { error: "虚构失败" } : {
        ok: true, warning, section: "虚构小节", onenote: { page_id: "old", attempts: [{ label: "今日重做", outline_id: "new" }] }
      } };
    }
  };
  vm.runInNewContext(funcs, ctx);
  return { ctx, calls, messages, q, releases };
}

test("普通打开只走 open，加号走 attempt 并采用新区域记录", async () => {
  const f = fixture();
  await f.ctx.openOneNotePage("fake");
  await f.ctx.startOneNoteAttempt("fake");
  assert.equal(f.calls[0].url, "/api/library/fake/onenote/open?wait=1");
  assert.equal(f.calls[1].url, "/api/library/fake/onenote/attempt");
  assert.equal(f.q.onenote.attempts[0].outline_id, "new");
  assert.match(f.messages[1][0], /已新增并打开/);
  assert.equal(f.releases.length, 2, "打开和新建 OneNote 前都要先让出全屏置顶");
});

test("普通文件夹使用同一个连续练习入口，并提供当前视图的题序", async () => {
  const f = fixture({ linked: false, folderId: "uf_sample" });
  await f.ctx.openFolderOneNotePractice("uf_sample");
  assert.equal(f.calls[0].url, "/api/library/onenote/practice");
  assert.equal(f.calls[0].opts.headers["X-QB-Request"], "1");
  assert.deepEqual(JSON.parse(f.calls[0].opts.body), {
    folder_id: "uf_sample",
    preferred_ids: ["second", "fake", "unselected"],
  });
  assert.match(f.messages[0][0], /已打开第一题/);
});

test("单题记笔记与当前文件夹无关", async () => {
  const f = fixture({ linked: false, folderId: "uf_sample" });
  await f.ctx.startOneNoteAttempt("fake");
  assert.deepEqual(JSON.parse(f.calls[0].opts.body), {});
  assert.equal(f.messages[0][0], "已创建并打开 OneNote 笔记");
});

test("定位失败仍保存新记录，但显示后端提醒而非成功定位", async () => {
  const warning = "已新增，请向右查看，无需再次点击＋";
  const f = fixture({ warning });
  await f.ctx.startOneNoteAttempt("fake");
  assert.equal(f.calls.length, 1);
  assert.equal(f.q.onenote.attempts[0].outline_id, "new");
  assert.deepEqual(f.messages[0], [warning, "info"]);
});

test("写入失败保留原关联并给出错误", async () => {
  const f = fixture({ failure: true });
  await f.ctx.startOneNoteAttempt("fake");
  assert.equal(f.q.onenote.attempts, undefined);
  assert.deepEqual(f.messages[0], ["虚构失败", "error"]);
});

test("多选直接按显示顺序打开连续练习，不再重复快捷键提示", async () => {
  const f = fixture();
  const steps = [];
  f.ctx.showOneNoteBusy = (_id, rows) => steps.push(...rows);
  await f.ctx.batchOpenOneNote();
  assert.equal(f.calls[0].url, "/api/library/onenote/practice");
  assert.deepEqual(JSON.parse(f.calls[0].opts.body), { ids: ["second", "fake", "offscreen"] });
  assert.match(steps[0].hint, /Ctrl\+Alt\+↑ \/ ↓/, "等待条里应提示题有据自己的 OneNote 翻页键");
  assert.doesNotMatch(steps[0].hint, /PageDown|PgUp|PgDn|Fn\+/);
  assert.doesNotMatch(steps[0].detail, /Ctrl \+ Page (Down|Up)/);
  assert.match(f.messages[0][0], /已打开第一题/);
  assert.doesNotMatch(f.messages[0][0], /Ctrl \+ Page (Down|Up)/);
  assert.equal(f.releases.length, 1, "连续做题前也要先让出全屏置顶");
});

// 2026-12-01 用户要求：Ctrl + Page Up / Page Down 本来就是 OneNote 的翻页键，
// 题面、气泡和 toast 都不必再写一遍；批量条按钮也不要挂 title 盖住题面。
test("OneNote 连续练习不再向用户重复快捷键提示", () => {
  const button = html.match(/<button[^>]*onclick="batchOpenOneNote\(\)"[^>]*>/);
  assert.ok(button, "应能取到批量条上的「在 OneNote 连续做题」按钮");
  assert.doesNotMatch(button[0], /\btitle\s*=/, "按钮不该再带 title，否则悬停气泡会盖住题面");
  assert.doesNotMatch(html, /ONE_NOTE_PRACTICE_KEYS/, "快捷键常量应已删除");
  assert.doesNotMatch(html, /下一题 Ctrl \+ Page Down/);
});
