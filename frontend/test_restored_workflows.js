'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const read = file => fs.readFileSync(path.join(__dirname, file), 'utf8');
const js = read('whiteboard/whiteboard.js');
function extract(name) {
  const start = js.indexOf('  function ' + name + '(');
  assert.notEqual(start, -1, name);
  return js.slice(start, js.indexOf('\n  }', start) + 4);
}

test('题库偏好设置和独立设置均可管理局域网，远端不挂载', () => {
  const eagle = read('eagle/index.html');
  const workbench = read('eagle/workbench.js');
  assert.match(eagle, /data-pref-tab="lan"[^>]*switchEaglePrefTab\('lan'\)/);
  assert.match(eagle, /id="eaglePrefPaneLan" data-pref-pane="lan"/);
  assert.match(eagle, /src="\/static\/lan-access-settings.js"/);
  assert.match(read('index.html'), /data-settings-tab="settingsLan"/);
  const calls = [];
  const ctx = {
    window: { LanAccessSettings: { mount: host => calls.push(host) } },
    document: { documentElement: { dataset: {} }, getElementById: id => id },
  };
  const start = workbench.indexOf('    function mountEaglePreferencePane(');
  const mount = workbench.slice(start, workbench.indexOf('\n    }', start) + 6);
  vm.runInNewContext(mount + "\nmountEaglePreferencePane('lan')", ctx);
  ctx.document.documentElement.dataset.qbLan = '1';
  ctx.mountEaglePreferencePane('lan');
  assert.deepEqual(calls, ['eaglePrefPaneLan']);
});

function harness() {
  const requests = [];
  const timers = [];
  let tick;
  const ctx = {
    document: {hidden:false}, isLanDevice: () => false,
    state: {
      board: {id:'A', publication_id:'A'}, companionOpen:true, companionPluginActive:true,
      companionApi:{api_ready:true,dual_mode:'dual'}, prethinkAttempts:new Set(),
      memoryInteractionEpoch:1, memoryDreamedEpoch:0,
      monitor:{getMode:()=> 'restrained', telemetry:()=>({idle_seconds:500,stroke_delta:0}),
        evaluateTick:()=>({trigger:'auto_watch'})},
    },
    AbortController, updateRhythmUI(){}, clearInterval(){}, setInterval(f){tick=f;},
    cancelPendingGreeting(){}, cancelPendingPrethink(){}, setTimeout(f){timers.push(f);},
    fetch(url){requests.push(url);return Promise.resolve({json:async()=>({})});},
    requestCompanionCheck({trigger}){requests.push(trigger);},
  };
  const names=['canObserveBoard','triggerSilentDream','startCompanionTicker','scheduleSilentPrethink',
    'scheduleBoardGreeting','wantsCodex'];
  vm.runInNewContext(names.map(extract).join('\n')+'\nstartCompanionTicker()',ctx);
  return {ctx,requests,timers,tick};
}

test('手动、后台、收起、停用、免打扰、复盘、局域网及仅 Codex 均静默，包括已安排的任务', () => {
  for (const block of [
    c=>c.state.monitor.getMode=()=> 'manual', c=>c.document.hidden=true,
    c=>c.state.companionOpen=false, c=>c.state.companionPluginActive=false,
    c=>c.state.monitor.isSnoozed=()=>true, c=>c.state.companionReviewRequested=true,
    c=>c.isLanDevice=()=>true, c=>c.state.tutorRoute='codex',
  ]) {
    const {ctx,requests,timers,tick}=harness();
    ctx.scheduleSilentPrethink(ctx.state.board);
    block(ctx);
    ctx.scheduleSilentPrethink(ctx.state.board);
    ctx.scheduleBoardGreeting(ctx.state.board);
    ctx.triggerSilentDream('switch_board');
    timers.forEach(fn=>fn());
    for(let n=0;n<3600;n++)tick();
    assert.deepEqual(requests, []);
  }
});

test('无人操作一小时不重复预思考、整理或发起巡检', () => {
  const {ctx,timers,requests,tick}=harness();
  for(let n=0;n<3;n++)ctx.scheduleSilentPrethink(ctx.state.board);
  timers.forEach(fn=>fn());
  for(let n=0;n<3600;n++)tick();
  assert.deepEqual(requests,['/api/whiteboards/A/companion/prethink','/api/whiteboards/companion/memory/dream']);
});

test('Codex 仅主动切换后用于指定讲解，不参与自动巡检', () => {
  const {ctx}=harness();
  assert.equal(ctx.wantsCodex('native','done_check',''),false);
  assert.equal(ctx.wantsCodex('codex','auto_watch',''),false);
  assert.equal(ctx.wantsCodex('hybrid','user_question','核对一下'),false);
  assert.equal(ctx.wantsCodex('hybrid','user_question','为什么'),true);
  assert.equal(ctx.wantsCodex('hybrid','done_check',''),true);
  assert.equal(ctx.wantsCodex('hybrid','done_check','',false,'',false),false);
  assert.equal(ctx.wantsCodex('hybrid','user_question','为什么',true,'',false),false);
  assert.equal(ctx.wantsCodex('codex','done_check','',false,'',false),true);
});
