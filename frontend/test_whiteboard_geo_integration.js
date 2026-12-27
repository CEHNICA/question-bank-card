'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const wbDir = path.join(__dirname, 'whiteboard');
const read = (name) => fs.readFileSync(path.join(wbDir, name), 'utf8');

test('几何画板脚本与工具坞入口接入正确且不破坏教具下拉菜单', () => {
  const html = read('index.html');
  const iInk = html.indexOf('/whiteboard-ink-engine.js');
  const iGeoEng = html.indexOf('/whiteboard-geo-engine.js');
  const iGeoUi = html.indexOf('/whiteboard-geo-ui.js');
  const iWb = html.indexOf('/whiteboard.js');
  assert.ok(iInk > -1 && iGeoEng > iInk && iGeoUi > iGeoEng && iWb > iGeoUi, 'geo 内核与 UI 脚本须在 ink-engine 之后、whiteboard.js 之前加载');
  assert.ok(html.includes('data-tool="geo"'), '工具坞包含几何画板按钮');
  // 与 tools/check_whiteboard_menu.py 对齐：#wbAidsPopover 内 6 个 wb-aids-item 不增不减
  const itemCount = (html.match(/class="wb-aids-item/g) || []).length;
  assert.equal(itemCount, 6, 'wb-aids-item 按钮必须仍为 6 个');
});

test('几何模式指针隔离、scene_json 元数据还原与挂载钩子齐全', () => {
  const wb = read('whiteboard.js');
  assert.match(wb, /window\.WhiteboardGeoUI\?\.createGeoController/);
  assert.match(wb, /state\.geoController\.onToolChanged\(toolKey\)/);
  assert.match(wb, /if \(state\.activeTool === 'geo'\) return;/);
  assert.match(wb, /pair\[0\] === 'data-wb-geo'/);
  assert.match(wb, /state\.geoController\.serializeNodesForSave\(\)/);
  assert.match(wb, /state\.geoController\.restoreFromSvg/);
});

test('几何约束层遵守撤销服务规范：不自行监听 Ctrl+Z / Ctrl+Y', () => {
  const ui = read('whiteboard-geo-ui.js');
  assert.ok(!/key\s*===\s*['"]z['"]/i.test(ui), '几何 UI 不得自行处理 Ctrl+Z');
  assert.ok(!/key\s*===\s*['"]y['"]/i.test(ui), '几何 UI 不得自行处理 Ctrl+Y');
  assert.ok(ui.includes('dispatchNoAnnounce') && ui.includes('ed.dispatch(cmd, true)'), '拖动预览走 dispatchNoAnnounce、提交走单次 dispatch 入历史栈');
});

test('index.html 引用的非 vendor 本地 JS/CSS 均已在 Django urls.py 显式注册路由', () => {
  const html = read('index.html');
  const urlsPy = fs.readFileSync(path.join(__dirname, '..', 'backend', 'qb_server', 'urls.py'), 'utf8');
  const refs = new Set();
  const re = /(?:src|href)="(\/[^"?]+)\.(js|css)(?:\?[^"]*)?"/g;
  let m;
  while ((m = re.exec(html)) !== null) {
    const rel = `${m[1]}.${m[2]}`;
    if (rel.startsWith('/vendor/')) continue;
    refs.add(rel.replace(/^\//, ''));
  }
  assert.ok(refs.has('whiteboard-geo-engine.js') && refs.has('whiteboard-geo-ui.js'), 'HTML 须引用两个几何脚本');
  for (const rel of refs) {
    assert.ok(
      urlsPy.includes(`"${rel}"`) || urlsPy.includes(`'${rel}'`),
      `${rel} 必须在 backend/qb_server/urls.py 中显式注册 path("${rel}", ...)，否则真实服务返回 404`,
    );
  }
});
