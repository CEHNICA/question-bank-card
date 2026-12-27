const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const engine = require('./whiteboard/whiteboard-ink-engine.js');
const wbJs = fs.readFileSync(path.join(__dirname, 'whiteboard', 'whiteboard.js'), 'utf8');
const wbCss = fs.readFileSync(path.join(__dirname, 'whiteboard', 'whiteboard.css'), 'utf8');
const wbHtml = fs.readFileSync(path.join(__dirname, 'whiteboard', 'index.html'), 'utf8');

function extractFunctionSource(src, fnName) {
  const marker = `function ${fnName}(`;
  const idx = src.indexOf(marker);
  assert.notEqual(idx, -1, `应能在 whiteboard.js 中定位函数 ${fnName}`);
  let parenDepth = 0;
  let braceStart = -1;
  for (let i = idx + marker.length - 1; i < src.length; i += 1) {
    if (src[i] === '(') parenDepth += 1;
    else if (src[i] === ')') {
      parenDepth -= 1;
      if (parenDepth === 0) {
        braceStart = src.indexOf('{', i);
        break;
      }
    }
  }
  assert.notEqual(braceStart, -1, `应找到函数 ${fnName} 的函数体起始大括号`);
  let depth = 0;
  for (let i = braceStart; i < src.length; i += 1) {
    if (src[i] === '{') depth += 1;
    else if (src[i] === '}') {
      depth -= 1;
      if (depth === 0) return src.slice(idx, i + 1);
    }
  }
  throw new Error(`未找到函数 ${fnName} 的结束大括号`);
}

test('圆形外侧半径控制点支持 360° 自由旋转、Shift 锁角、立体底面保护与序列化保留', () => {
  const circle = engine.recomputeAnchors({
    kind: 'circle',
    cx: 300,
    cy: 260,
    rx: 30,
    ry: 30,
    r: 30,
  });

  // 拖向第四象限 (390, 380)，即相对圆心 (dx=90, dy=120)，精确半径应为 150，角度应旋转到第四象限
  const rotated = engine.applyParametricHandleDrag(circle, 'rx', { x: 390, y: 380 });
  assert.ok(Math.abs(rotated.shape.rx - 150) < 1e-6, '半径应精准更新为 150');
  assert.ok(Math.abs(rotated.shape.ry - 150) < 1e-6, '正圆 rx/ry 应保持一致');
  const expectedAng = Math.atan2(120, 90);
  assert.ok(Math.abs(rotated.shape.handleAngle - expectedAng) < 1e-6, '半径手柄角度应旋转至目标方向');

  const handles = engine.getParametricHandles(rotated.shape);
  const rxHandle = handles.find((h) => h.id === 'rx');
  assert.ok(rxHandle, '应包含 rx 半径手柄');
  assert.ok(Math.hypot(rxHandle.x - 390, rxHandle.y - 380) < 1e-4, '旋转后半径手柄位置应严格落在目标点 (390, 380)');

  // 序列化往返后半径手柄角度保持不变
  const serialized = engine.serializeParametricShape(rotated.shape);
  const restored = engine.deserializeParametricShape(serialized);
  assert.ok(Math.abs(restored.handleAngle - expectedAng) < 1e-3, '反序列化后应保留 handleAngle');

  // Shift 拖动按 15° 锁角
  const shiftDrag = engine.applyParametricHandleDrag(circle, 'rx', { x: 380, y: 335 }, { shiftKey: true });
  const step = Math.PI / 12;
  const snappedRem = Math.abs(shiftDrag.shape.handleAngle / step - Math.round(shiftDrag.shape.handleAngle / step));
  assert.ok(snappedRem < 1e-6, '按住 Shift 拖动半径点时角度应对齐 15° 整数倍');

  // 半虚线立体底面圆拖动半径点旋转时，handleAngle 旋转但 rotation 保持不变（不歪斜前后半弧分界线）
  const baseCircle = engine.recomputeAnchors({
    kind: 'circle',
    cx: 300,
    cy: 260,
    rx: 40,
    ry: 40,
    rotation: 0,
    dashedBackHalf: true,
  });
  const baseRes = engine.applyParametricHandleDrag(baseCircle, 'rx', { x: 300, y: 340 });
  assert.ok(Math.abs(baseRes.shape.handleAngle - Math.PI / 2) < 1e-6);
  assert.equal(baseRes.shape.rotation, 0, '半虚线圆不应改变 rotation 以免前后半弧分界线倾斜');
});

test('圆形半径控制点吸附坐标系已落点 A(3,-4)、坐标系整点 (2,1) 与沿轴滑轨升级，并给出精确半径读数', () => {
  const axes = engine.recomputeAnchors({
    kind: 'axes',
    label: '直角坐标系',
    origin: { x: 300, y: 260 },
    minX: 80,
    maxX: 560,
    minY: 60,
    maxY: 460,
    unitPx: 30,
    stepValue: 1,
    scaleMode: 'numeric',
    points: [
      { id: 'pt_a', label: 'A', gx: 3, gy: -4, color: '#157a5e' },
      { id: 'pt_b', label: 'B', gx: 0, gy: 0, color: '#157a5e' },
    ],
  });
  const targets = [{ id: 'ax_1', shape: axes }];
  const circle = engine.recomputeAnchors({ kind: 'circle', cx: 300, cy: 260, rx: 30, ry: 30, r: 30 });

  // 1. 拖动半径手柄靠近坐标系已落点 A(3, -4) -> 画布坐标 (390, 380)
  const ptACanvas = engine.axesMathToCanvas(axes, 3, -4);
  assert.deepEqual(ptACanvas, { x: 390, y: 380 });
  const snapA = engine.resolvePointSnapWithHysteresis(
    null,
    { x: ptACanvas.x - 6, y: ptACanvas.y + 5 },
    targets,
    { pointTol: 13, releaseTol: 21, allowAxesGrid: true },
  );
  assert.equal(snapA.snapped, true, '靠近坐标系已落点 A(3, -4) 时应自动吸附');
  assert.deepEqual(snapA.pt, { x: 390, y: 380 });
  assert.match(snapA.snap.label, /点 A\(3, -4\)/);
  const circleA = engine.applyParametricHandleDrag(circle, 'rx', snapA.pt).shape;
  const radiusInfoA = engine.describeCircleRadiusInAxes(circleA, axes, snapA.snap.axesMeta);
  assert.equal(radiusInfoA.exactText, '5', '圆心在原点过 A(3, -4) 时精确半径应为 5');
  assert.equal(radiusInfoA.label, 'r = 5');

  // 2. 拖动半径手柄靠近坐标系未落点的整点 (2, 1) -> 画布坐标 (360, 230)
  const gridCanvas = engine.axesMathToCanvas(axes, 2, 1);
  assert.deepEqual(gridCanvas, { x: 360, y: 230 });
  const snapGrid = engine.resolvePointSnapWithHysteresis(
    null,
    { x: gridCanvas.x + 5, y: gridCanvas.y - 4 },
    targets,
    { pointTol: 13, releaseTol: 21, allowAxesGrid: true },
  );
  assert.equal(snapGrid.snapped, true, '靠近坐标系整点 (2, 1) 时应自动吸附');
  assert.deepEqual(snapGrid.pt, { x: 360, y: 230 });
  assert.match(snapGrid.snap.label, /整点 \(2, 1\)/);
  assert.equal(snapGrid.snap.guides.length, 2, '非轴上整点吸附应提供投向 x/y 轴的两条参考线');
  const circleGrid = engine.applyParametricHandleDrag(circle, 'rx', snapGrid.pt).shape;
  const radiusInfoGrid = engine.describeCircleRadiusInAxes(circleGrid, axes, snapGrid.snap.axesMeta);
  assert.equal(radiusInfoGrid.exactText, '√5', '圆心在原点过整点 (2, 1) 时应给出精确根式半径 √5');

  // 3. 沿 x 轴滑轨滑到整点 (3, 0) 附近时，应从 curve 滑轨无缝升级吸附到整点 (3, 0)
  let hState = null;
  const onAxisMid = engine.resolvePointSnapWithHysteresis(
    hState,
    { x: 375, y: 262 }, // x = 2.5，位于整点之间，先吸附到 x 轴
    targets,
    { pointTol: 12, curveTol: 9, releaseTol: 21, allowAxesGrid: true },
  );
  hState = onAxisMid.nextState;
  assert.equal(onAxisMid.snapped, true);
  assert.equal(onAxisMid.snap.tier, 'curve', '两整点正中间应平滑吸附到坐标轴');

  const onAxisInt = engine.resolvePointSnapWithHysteresis(
    hState,
    { x: 387, y: 261 }, // 滑至 x = 3 (390, 260) 附近
    targets,
    { pointTol: 12, curveTol: 9, releaseTol: 21, allowAxesGrid: true },
  );
  assert.equal(onAxisInt.snapped, true);
  assert.equal(onAxisInt.snap.tier, 'point', '沿坐标轴滑到整点 (3, 0) 时应升级锁定到整点');
  assert.deepEqual(onAxisInt.pt, { x: 390, y: 260 });
});

test('笔纸彻底分离与鼠标纯交互模式：手写笔禁止一切手柄/坐标系交互，鼠标不再充当画笔', () => {
  const prefs = new Map();
  let laserCalls = 0;
  const classSet = new Set();
  const stageEl = {
    dataset: {},
    classList: {
      remove: (c) => classSet.delete(c),
      toggle: (c, v) => (v ? classSet.add(c) : classSet.delete(c)),
    },
  };
  const sandbox = {
    STORAGE_KEYS: { mouseInteractOnly: 'tiyouju_wb_mouse_interact_only_v1' },
    state: {
      inputMode: 'mouse',
      mouseInteractOnly: false,
      activeTool: 'pen-0',
      activeImageOverlay: null,
      axesHover: { kind: 'grid' },
    },
    els: {
      canvasStage: stageEl,
      mouseInteractBtn: { attrs: {}, setAttribute(k, v) { this.attrs[k] = v; }, classList: { toggle() {} } },
      mouseInteractState: { textContent: '自动' },
    },
    document: { documentElement: { dataset: {} } },
    readPref: (k, def) => (prefs.has(k) ? prefs.get(k) : def),
    writePref: (k, v) => prefs.set(k, String(v)),
    clearCanvasImageOverlay: () => {},
    setShapeMoveHover: () => {},
    ensureLaserLoop: () => { laserCalls += 1; },
  };
  const code = [
    extractFunctionSource(wbJs, 'applyMouseInteractOnly'),
    extractFunctionSource(wbJs, 'isPenInputBlocked'),
    extractFunctionSource(wbJs, 'isParametricHandleMouseAllowed'),
    extractFunctionSource(wbJs, 'isMousePureInteractMode'),
    extractFunctionSource(wbJs, 'setInputMode'),
    'globalThis.__api = { applyMouseInteractOnly, isPenInputBlocked, isParametricHandleMouseAllowed, isMousePureInteractMode, setInputMode };',
  ].join('\n');
  vm.runInNewContext(code, sandbox);
  const api = sandbox.__api;

  // 1. 手柄严格仅鼠标可点，笔与触控均被拒绝
  assert.equal(api.isParametricHandleMouseAllowed({ pointerType: 'mouse' }), true);
  assert.equal(api.isParametricHandleMouseAllowed({ pointerType: 'pen' }), false, '手写笔绝不允许触发圆半径或坐标系手柄');
  assert.equal(api.isParametricHandleMouseAllowed({ pointerType: 'touch' }), false, '触控手指绝不允许误触手柄');

  // 2. 首次检测到数位笔 -> 进入笔模式且自动开启「鼠标仅交互」模式并持久化
  api.setInputMode('pen');
  assert.equal(sandbox.state.inputMode, 'pen');
  assert.equal(sandbox.state.mouseInteractOnly, true, '检测到数位笔后应自动开启鼠标仅交互模式');
  assert.equal(prefs.get('tiyouju_wb_mouse_interact_only_v1'), '1');
  assert.equal(api.isPenInputBlocked({ pointerType: 'pen' }), true);
  assert.equal(api.isParametricHandleMouseAllowed({ pointerType: 'mouse' }), false, '笔模式下仍屏蔽手柄直到切回鼠标');
  assert.ok(laserCalls >= 1, '切换笔模式应立即刷新覆盖层隐藏所有控制点');

  // 3. 切回鼠标模式 -> 鼠标在画笔工具下进入纯粹交互模式（绝不落墨），切换到橡皮擦等工具后鼠标正常使用该工具
  api.setInputMode('mouse');
  assert.equal(api.isMousePureInteractMode({ pointerType: 'mouse' }), true);
  assert.equal(api.isMousePureInteractMode({ pointerType: 'pen' }), false);
  assert.equal(api.isParametricHandleMouseAllowed({ pointerType: 'mouse' }), true);

  sandbox.state.activeTool = 'eraser';
  assert.equal(api.isMousePureInteractMode({ pointerType: 'mouse' }), false, '主动切换橡皮擦后鼠标可执行擦除');
  assert.equal(api.isParametricHandleMouseAllowed({ pointerType: 'mouse' }), false);

  // 4. 若用户显式关闭「鼠标仅交互」，再次拿笔不应强行覆盖其手动偏好
  sandbox.state.activeTool = 'pen-0';
  api.applyMouseInteractOnly(false, { persist: true });
  api.setInputMode('pen');
  assert.equal(sandbox.state.mouseInteractOnly, false, '用户显式关闭后再次动笔不得强行覆盖');

  // 5. UI / CSS 契约校验
  assert.ok(wbHtml.includes('id="wbMouseInteractBtn"'), '更多菜单应提供「鼠标仅交互（笔书写）」开关');
  assert.match(wbCss, /\[data-input-mode="mouse"\]\[data-mouse-interact-only="1"\]\[data-tool\^="pen-"\][\s\S]*cursor:\s*default/);
  assert.match(wbJs, /state\.inputMode === 'pen' \? null : getActiveParametricShapeEntry\(\)/, '笔模式下渲染层必须隐藏所有参数手柄');
});

test('伴学感官防误判：坐标系与大圆边缘擦过选项 A 绝不误报「在选项 A 落笔/擦掉」，真实勾选选项 A 仍精准识别', () => {
  const sandbox = {};
  const code = [
    extractFunctionSource(wbJs, 'classifyStrokesAgainstQuestionCard'),
    'globalThis.__classify = classifyStrokesAgainstQuestionCard;',
  ].join('\n');
  vm.runInNewContext(code, sandbox);
  const classify = sandbox.__classify;

  const cardBox = { x: 40, y: 40, w: 520, h: 160 };
  const regions = [
    { kind: 'stem', rx: 0, ry: 0, rw: 1, rh: 0.6 },
    { kind: 'option', key: 'A', text: '3/5', rx: 0.02, ry: 0.72, rw: 0.42, rh: 0.2 },
    { kind: 'option', key: 'B', text: '-3/5', rx: 0.52, ry: 0.72, rw: 0.42, rh: 0.2 },
  ];
  // 选项 A 实际区域约 x: 50.4..268.8, y: 155.2..187.2 (h=32), 下缘扩展后约 y=200

  // 1. 下方大型直角坐标系（y 轴顶部轻微擦过选项 A 下缘 y=192）-> 绝不归类为选项 A
  const axesBox = { x: 80, y: 192, w: 420, h: 340, isDiagram: true };
  // 2. 下方大圆（直径 210，顶端擦过选项 A 下缘 y=195，圆心在 y=300 远在题卡下方）-> 绝不归类为选项 A
  const bigCircleBox = { x: 140, y: 195, w: 210, h: 210, isDiagram: false };
  const resDiagram = classify(cardBox, regions, [axesBox, bigCircleBox], [bigCircleBox]);
  assert.equal(resDiagram.answer_zone_hit, '', '坐标系与大圆边缘微擦选项 A 不得触发 answer_zone_hit');
  assert.equal(resDiagram.on_options.length, 0, '坐标系与大圆不得计入 on_options');
  assert.equal(resDiagram.latest_location, 'below_card');

  // 3. 真正画在选项 A 上的勾选小圆圈 (26x24px) -> 必须依然精准命中选项 A
  const realMarkOnA = { x: 58, y: 158, w: 26, h: 24, isDiagram: false };
  const resReal = classify(cardBox, regions, [axesBox, realMarkOnA], [realMarkOnA]);
  assert.equal(resReal.answer_zone_hit, 'option', '真正勾选选项 A 的笔迹仍应精准识别');
  assert.equal(resReal.answer_zone_detail, '选项 A 附近');
  assert.equal(resReal.on_options.length, 1);
  assert.equal(resReal.on_options[0].key, 'A');

  // 4. 源码契约：参数化重绘走 dispatchParametricRebuild，且 syncStrokeTimeline 在重绘时不写入 recentEraseTrail
  assert.match(wbJs, /if \(!isParametricRebuild && meta && meta\.bbox\)/);
  assert.match(wbJs, /if \(!isErase && !isParametricRebuild\)/);
});
