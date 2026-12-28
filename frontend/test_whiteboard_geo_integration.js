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

test('所有前端 HTML 页面引用的本地静态资源均已在 urls.py 注册路由，_frontend 注册的磁盘文件均存在', () => {
  const frontDir = path.join(__dirname, '..', 'frontend');
  const urlsPy = fs.readFileSync(path.join(__dirname, '..', 'backend', 'qb_server', 'urls.py'), 'utf8');

  // 精确解析 urls.py 里 path("...") 注册的路由字面量（支持 <path:asset> / <uuid:...> 等参数段）
  const routes = [...urlsPy.matchAll(/path\(\s*["']([^"']+)["']/g)].map((m) => m[1]);
  const routeRes = routes.map((r) => {
    const pattern = r
      .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      .replace(/<path:[^>]+>/g, '.+')
      .replace(/<[^>]+>/g, '[^/]+');
    return new RegExp('^' + pattern + '$');
  });

  const walkHtml = function* walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) yield* walk(full);
      else if (entry.name.endsWith('.html') && !entry.name.startsWith('test_')) yield full;
    }
  };

  const missing = [];
  const whiteboardRefs = new Set();
  let checked = 0;
  for (const file of walkHtml(frontDir)) {
    const html = fs.readFileSync(file, 'utf8');
    const relFile = path.relative(frontDir, file).replace(/\\/g, '/');
    // 兼容双引号 / 单引号属性；单/双引号之外的写法由 Django 级真实请求测试兜底
    const re = /(?:src|href)\s*=\s*["'](\/[^"']*)["']/g;
    let m;
    while ((m = re.exec(html)) !== null) {
      const ref = m[1].split('?')[0].split('#')[0];
      if (ref.startsWith('//') || ref.startsWith('/api/')) continue;
      const base = ref.split('/').pop();
      if (!base.includes('.')) continue; // 页面路由（/library、/whiteboard 等）
      const rel = ref.replace(/^\/+|\/+$/g, '');
      checked += 1;
      if (relFile === 'whiteboard/index.html') whiteboardRefs.add(rel);
      if (!routeRes.some((r) => r.test(rel))) missing.push(`${relFile} -> ${ref}`);
    }
  }
  assert.ok(checked > 100, `至少应扫到上百条本地静态引用（实际 ${checked}）`);
  assert.ok(
    whiteboardRefs.has('whiteboard-geo-engine.js') && whiteboardRefs.has('whiteboard-geo-ui.js'),
    '白板页须引用两个几何脚本，且它们必须被上面的扫描覆盖',
  );
  assert.deepEqual(
    missing,
    [],
    '以下静态资源被 HTML 引用但 urls.py 未注册路由（真实服务会 404）或缺文件：\n' + missing.join('\n'),
  );

  // 每个 _frontend("相对磁盘路径", ...) 注册的文件都要在 frontend/ 下真实存在（防登记错文件名）
  const frontendPaths = [...urlsPy.matchAll(/_frontend\(\s*["']([^"']+)["']/g)].map((m) => m[1]);
  assert.ok(frontendPaths.length > 20);
  const missingFiles = frontendPaths.filter((p) => !fs.existsSync(path.join(frontDir, p)));
  assert.deepEqual(missingFiles, [], 'urls.py 的 _frontend 注册了磁盘上不存在的文件：' + missingFiles.join('、'));
});

test('几何工具坞为单行紧凑结构并带一键召唤坐标系入口', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const ui = fs.readFileSync(path.join(__dirname, 'whiteboard', 'whiteboard-geo-ui.js'), 'utf8');
  const css = fs.readFileSync(path.join(__dirname, 'whiteboard', 'whiteboard.css'), 'utf8');
  assert.match(ui, /data-geo-action.*axes|dataset\.geoAction = 'axes'/s, '几何工具坞须有坐标系按钮');
  assert.ok(ui.includes("axesBtn.textContent = '坐标系'"), '坐标系按钮文案');
  assert.ok(ui.includes('summonAxes,') , '控制器须暴露 summonAxes');
  assert.ok(ui.includes('getAxesSafeBounds') && ui.includes('getViewportCanvasBounds'), '坐标系须按安全可见区域铺开');
  assert.ok(ui.includes('computeAxesDragUpdate') && ui.includes('axesFrame'), '坐标系拖拽走引擎纯函数');
  assert.ok(ui.includes('buildAxesLabelSpecs') && ui.includes('node.id}#'), '坐标系标签键须带 #key 区分多个文字组件');
  const toolsBlock = css.match(/\.wb-geo-tools\s*\{[^}]*\}/);
  assert.ok(toolsBlock && !/flex-wrap:\s*wrap/.test(toolsBlock[0]), '工具按钮须单行排列，不再折成三行大浮层');
  assert.match(css, /\.wb-geo-dock\s*\{[^}]*height:\s*38px/s, '单行工具坞高度收紧到 38px');
  assert.match(css, /\.wb-geo-bar\s*\{[^}]*top:\s*60px/s, '工具坞位于顶部胶囊正下方');
});
