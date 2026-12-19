"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { test } = require("node:test");

const js = fs.readFileSync(path.join(__dirname, "whiteboard", "whiteboard.js"), "utf8");
function isolate(...names) {
  return names.map((name) => {
    const start = js.indexOf("  function " + name + "(");
    assert.ok(start >= 0, name);
    return js.slice(start, js.indexOf("\n  }", start) + 4);
  }).join("\n");
}

function harness() {
  const requests = [];
  let tick;
  const ctx = {
    document: {hidden: false},
    state: {
      board: {id: "a", publication_id: "q"}, companionOpen: true, companionPluginActive: true,
      companionApi: {api_ready: true, dual_mode: "dual"}, memoryInteractionEpoch: 1, memoryDreamedEpoch: 0,
      monitor: {
        getMode: () => "restrained", telemetry: () => ({idle_seconds: 500}),
        evaluateTick: () => ({trigger: "auto_watch"}),
      },
      autoInkCount: 9, lastAutoCheckAt: 0, unansweredAutoTips: 0,
    },
    clearInterval() {}, setInterval(fn) {tick = fn;}, updateRhythmUI() {},
    cancelPendingGreeting() {}, cancelPendingPrethink() {},
    setTimeout() {requests.push("timer");},
    fetch(url) {requests.push(url); return Promise.resolve();},
    requestCompanionCheck({trigger}) { requests.push(trigger); },
  };
  vm.runInNewContext(isolate("canObserveBoard", "triggerSilentDream", "scheduleSilentPrethink",
    "scheduleBoardGreeting", "startCompanionTicker") + "\nstartCompanionTicker()", ctx);
  return {ctx, requests, tick};
}

test("手动、免打扰、收起、切后台、完题及停用后均不启动后台任务", () => {
  for (const block of [
    c => c.state.monitor.getMode = () => "manual",
    c => c.state.monitor.isSnoozed = () => true,
    c => c.state.companionOpen = false,
    c => c.document.hidden = true,
    c => c.state.companionReviewRequested = true,
    c => c.state.companionPluginActive = false,
  ]) {
    const {ctx, requests, tick} = harness();
    block(ctx);
    ctx.scheduleSilentPrethink(ctx.state.board);
    ctx.scheduleBoardGreeting(ctx.state.board);
    ctx.triggerSilentDream("switch_board");
    for (let i=0; i<3600; i++) tick();
    assert.deepEqual(requests, []);
  }
});

test("自主模式不重复检查同一批笔迹，未回应两次即停，挂机不会反复整理记忆", () => {
  const {ctx, requests, tick} = harness();
  const s = ctx.state;
  s.autoInkCount = 0;
  for (let i=0; i<3600; i++) tick();
  assert.deepEqual(requests, ["/api/whiteboards/companion/memory/dream"]);
  s.autoInkCount = 4;
  s.monitor.telemetry = () => ({idle_seconds: 11});
  tick();
  assert.equal(requests.length, 1);
  s.monitor.telemetry = () => ({idle_seconds: 12});
  tick();
  assert.equal(requests[1], "auto_watch");
  s.autoInkCount = 6;
  tick();
  s.lastAutoCheckAt -= 61000;
  s.unansweredAutoTips = 2;
  tick();
  assert.equal(requests.length, 2);
  s.unansweredAutoTips = 0;
  tick();
  s.lastAutoCheckAt -= 61000;
  for (let i=0; i<3600; i++) tick();
  assert.equal(requests.length, 3);
});

test("历史回复保留数学正文，折叠自动提示，隔离不完整的内部字段与接力占位", () => {
  const ctx = {};
  vm.runInNewContext(isolate("companionText", "restoreCompanionTips"), ctx);
  const tips = [
    {trigger: "auto_watch", suggestion:"原文"},
    {suggestion: '{"action":"soft_whisper","suggestion":"式子成立","verified_facts":"'},
    {suggestion: '{"action":"stay_silent","knock":'},
    {is_bridge:true, turn_id:3, suggestion:"稍等"},
    {suggestion:"{x | x > 1}"},
  ];
  const result = ctx.restoreCompanionTips(tips);
  assert.equal(result[0].collapsed, true);
  assert.equal(result[1].suggestion, "式子成立");
  assert.match(result[2].suggestion, /不完整/);
  assert.match(result[3].suggestion, /没有完成/);
  assert.equal(result[4].suggestion, tips[4].suggestion);
  assert.equal(tips[3].suggestion, "稍等");
});

test("Codex 只在主动请求下工作，保留现有模式和快脑路径", () => {
  const ctx = {};
  vm.runInNewContext(isolate("wantsCodex"), ctx);
  const choose = ctx.wantsCodex;
  for (const mode of ["hybrid","codex","native"]) {
    for (const auto of ["auto_watch", "auto_greeting", "auto_answer_mark","auto_pause"]) {
      assert.equal(choose(mode,auto,"为什么",true),false);
    }
  }
  assert.equal(choose("native","done_check","",true),false);
  assert.equal(choose("codex","manual_check","",false),true);
  assert.equal(choose("hybrid","manual_check","",false),false);
  assert.equal(choose("hybrid","done_check","",false),true);
  assert.equal(choose("hybrid","user_question","你好",false),false);
  assert.equal(choose("hybrid","user_question","比较两种方法",false),true);
  assert.equal(choose("hybrid","user_question","这一步呢",false,"codex"),true);
  assert.equal(choose("hybrid","user_question","看这里",true),true);
});

test("仅 Codex 模式在自主监视器仍有待处理回调时也保持静默", () => {
  const {ctx,requests,tick}=harness();
  ctx.state.tutorRoute="codex";
  ctx.scheduleBoardGreeting(ctx.state.board);
  ctx.scheduleSilentPrethink(ctx.state.board);
  ctx.triggerSilentDream("idle");
  for (let i=0;i<3600;i++) tick();
  assert.deepEqual(requests,[]);
});
