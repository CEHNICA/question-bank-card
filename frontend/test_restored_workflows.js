'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const read = file => fs.readFileSync(path.join(__dirname, file), 'utf8');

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

test('白板宿主在局域网模式下绝不加载伴学侧栏插件，且事件总线异常隔离', () => {
  const js = read('whiteboard/whiteboard.js');
  assert.match(js, /if \(isLanDevice\(\) \|\| !els\.companionMount\) return null;/);
  assert.match(js, /if \(isLanDevice\(\)\) \{\s*await applyCompanionPluginAvailability\(false\);\s*return;\s*\}/);
  assert.match(js, /function emitCompanionEvent\(eventName, payload\)/);
  assert.match(js, /isolate plugin handler errors from core whiteboard/);
});
