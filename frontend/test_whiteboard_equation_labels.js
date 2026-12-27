const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ink = require('./whiteboard/whiteboard-ink-engine.js');

const wbDir = path.join(__dirname, 'whiteboard');
const wbJsSource = fs.readFileSync(path.join(wbDir, 'whiteboard.js'), 'utf8');
const wbCssSource = fs.readFileSync(path.join(wbDir, 'whiteboard.css'), 'utf8');
const replayJsSource = fs.readFileSync(path.join(wbDir, 'whiteboard-replay.js'), 'utf8');

function extractFunctionSource(source, name) {
  const sig = `function ${name}(`;
  const start = source.indexOf(sig);
  if (start < 0) throw new Error(`function ${name} not found`);
  const braceStart = source.indexOf('{', start);
  let depth = 0;
  for (let i = braceStart; i < source.length; i += 1) {
    const ch = source[i];
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(start, i + 1);
    }
  }
  throw new Error(`unbalanced braces in ${name}`);
}

function makeAxes(overrides = {}) {
  return ink.recomputeAnchors({
    kind: 'axes',
    label: '直角坐标系',
    minX: 60,
    maxX: 660,
    minY: 40,
    maxY: 460,
    origin: { x: 360, y: 250 },
    unitPx: 30,
    stepValue: 1,
    scaleMode: 'numeric',
    showSubGrid: true,
    showNumbers: true,
    points: [],
    segments: [],
    graphs: [],
    ...overrides,
  });
}

// 采样曲线真实绘制点并代回解析方程验证残差
function maxRelativeResidual(shape, axes, info) {
  const subs = ink.buildShapeSubpaths({ ...shape, dashed: false, dashedBackHalf: false });
  let maxRel = 0;
  let count = 0;
  for (const sp of subs) {
    for (const p of sp.points || []) {
      const m = ink.axesCanvasToMath(axes, p.x, p.y);
      const scaleRef = Math.max(1, Math.abs(m.gx * m.gx), Math.abs(m.gy * m.gy), Math.abs(m.gx * m.gy));
      const res = Math.abs(ink.evaluateConicEquation(info.eqModel, m.gx, m.gy));
      maxRel = Math.max(maxRel, res / scaleRef);
      count += 1;
    }
  }
  return { maxRel, count };
}

test('方程数学精确性：标准/π刻度/旋转/斜置双曲线、椭圆、抛物线、圆曲线点残差全部 < 1e-9', () => {
  const axes = makeAxes();
  const piAxes = makeAxes({ scaleMode: 'pi' });
  const cases = [
    { name: '用户截图情形 a=3, b=2.8', axes, shape: { kind: 'hyperbola', cx: 360, cy: 250, a: 90, b: 84, rotation: 0, tMax: 1.1 } },
    { name: '水平双曲线 a=3 b=2', axes, shape: { kind: 'hyperbola', cx: 360, cy: 250, a: 90, b: 60, rotation: 0, tMax: 1.1 } },
    { name: '竖直双曲线', axes, shape: { kind: 'hyperbola', cx: 360, cy: 250, a: 60, b: 90, rotation: Math.PI / 2, tMax: 1.1 } },
    { name: '45° 旋转双曲线', axes, shape: { kind: 'hyperbola', cx: 360, cy: 250, a: 60, b: 45, rotation: Math.PI / 4, tMax: 1.1 } },
    { name: '-45° 旋转双曲线', axes, shape: { kind: 'hyperbola', cx: 360, cy: 250, a: 60, b: 45, rotation: -Math.PI / 4, tMax: 1.1 } },
    { name: '30° 斜置双曲线平移', axes, shape: { kind: 'hyperbola', cx: 410, cy: 220, a: 60, b: 45, rotation: Math.PI / 6, tMax: 1.1 } },
    { name: '标准椭圆', axes, shape: { kind: 'ellipse', cx: 360, cy: 250, rx: 90, ry: 60, rotation: 0 } },
    { name: '旋转 90° 椭圆应交换分母', axes, shape: { kind: 'ellipse', cx: 360, cy: 250, rx: 90, ry: 60, rotation: Math.PI / 2 } },
    { name: '任意角椭圆', axes, shape: { kind: 'ellipse', cx: 390, cy: 230, rx: 90, ry: 60, rotation: 0.4 } },
    { name: '圆', axes, shape: { kind: 'circle', cx: 360, cy: 250, r: 75, rx: 75, ry: 75, rotation: 0 } },
    { name: '向上抛物线', axes, shape: { kind: 'parabola', vertex: { x: 360, y: 250 }, axisAngle: -Math.PI / 2, a: 1 / 240, uMax: 120 } },
    { name: '向右抛物线', axes, shape: { kind: 'parabola', vertex: { x: 360, y: 250 }, axisAngle: 0, a: 1 / 120, uMax: 120 } },
    { name: '斜置抛物线', axes, shape: { kind: 'parabola', vertex: { x: 370, y: 240 }, axisAngle: 0.5, a: 1 / 120, uMax: 90 } },
    { name: 'π刻度双曲线 a=3 b=2', axes: piAxes, shape: { kind: 'hyperbola', cx: 360, cy: 250, a: 3 * (30 / (Math.PI / 2)), b: 2 * 30, rotation: 0, tMax: 1.1 } },
    { name: 'π刻度椭圆', axes: piAxes, shape: { kind: 'ellipse', cx: 360, cy: 250, rx: 3 * (30 / (Math.PI / 2)), ry: 60, rotation: 0 } },
    { name: 'π刻度抛物线 p=1', axes: piAxes, shape: ink.applyConicParameters({ kind: 'parabola', vertex: { x: 360, y: 250 }, axisAngle: -Math.PI / 2, a: 1 / 120, uMax: 120 }, { p: 1 }, piAxes) },
  ];
  for (const c of cases) {
    const info = ink.extractConicEquationInfo(ink.recomputeAnchors(c.shape), c.axes);
    assert.equal(info.linkedToAxes, true, c.name + ' 应关联坐标系');
    assert.ok(info.eqModel && typeof info.latex === 'string' && info.latex.length > 0, c.name + ' 应产出 eqModel 与 latex');
    const { maxRel, count } = maxRelativeResidual(c.shape, c.axes, info);
    assert.ok(count > 50, c.name + ' 采样点数充足');
    assert.ok(maxRel < 1e-9, `${c.name} 曲线点代回方程相对残差应 < 1e-9，实得 ${maxRel}，latex=${info.latex}`);
  }

  // 旋转 90° 椭圆分母必须交换：x 方向半轴为 ry、y 方向为 rx
  const ell90 = ink.extractConicEquationInfo({ kind: 'ellipse', cx: 360, cy: 250, rx: 90, ry: 60, rotation: Math.PI / 2 }, axes);
  assert.equal(ell90.eqModel.type, 'ellipse');
  assert.ok(Math.abs(ell90.eqModel.x2 - 4) < 1e-9 && Math.abs(ell90.eqModel.y2 - 9) < 1e-9, '旋转90°后 x²/4 + y²/9 = 1');

  // 截图情形：未取整时分母如实为 7.84；参数取整后分母为干净整数
  const messy = ink.extractConicEquationInfo({ kind: 'hyperbola', cx: 360, cy: 250, a: 90, b: 84, rotation: 0 }, axes);
  assert.ok(Math.abs(messy.eqModel.a2 - 9) < 1e-9 && Math.abs(messy.eqModel.b2 - 7.84) < 1e-9);
  const cleanedShape = ink.snapConicParametersToClean({ kind: 'hyperbola', cx: 360, cy: 250, a: 90, b: 84, rotation: 0 }, axes);
  const cleanInfo = ink.extractConicEquationInfo(cleanedShape, axes);
  assert.ok(Number.isInteger(cleanInfo.eqModel.b2) && cleanInfo.eqModel.b2 >= 1, `参数取整后 b² 应为正整数，实得 ${cleanInfo.eqModel.b2}`);
});

test('自由模式（未关联坐标系）不产出虚构标准方程模型，equationLabel 偏移持久化往返一致', () => {
  const freeHyp = { kind: 'hyperbola', cx: 200, cy: 200, a: 80, b: 60, rotation: 0, showEquation: true };
  const info = ink.extractConicEquationInfo(freeHyp, null);
  assert.equal(info.linkedToAxes, false);
  assert.equal(info.eqModel, null);

  // 即使 showEquation 为 true，布局引擎收到 linkedToAxes:false 也不会生成标签
  const prims = ink.computeBoardAnnotationPrimitives({
    axes: [],
    conics: [{ key: 'c1', shape: freeHyp, info }],
    bounds: { minX: 0, minY: 0, maxX: 800, maxY: 600 },
    toOut: (p) => p,
  });
  assert.equal(prims.filter((p) => p.type === 'label').length, 0);

  const moved = ink.applyConicParameters(freeHyp, { equationLabelDx: 42.5, equationLabelDy: -31.2 }, null);
  const rt = ink.deserializeParametricShape(ink.serializeParametricShape(moved));
  assert.equal(rt.equationLabelDx, 42.5);
  assert.equal(rt.equationLabelDy, -31.2);
  const zeroed = ink.applyConicParameters(moved, { equationLabelDx: 0, equationLabelDy: 0 }, null);
  assert.equal(ink.deserializeParametricShape(ink.serializeParametricShape(zeroed)).equationLabelDx || 0, 0);

  // data-wb-shape 提取（loadSaveData 与 SVG 属性字符串，含 XML 实体）
  const json = ink.serializeParametricShape(moved);
  const lsd = { svgAttrs: [['data-wb-shape', '{"old":1}'], ['data-wb-shape', json]] };
  assert.equal(ink.extractDataWbShapeFromLoadSaveData(lsd), json);
  const svgAttr = 'data-wb-shape="' + json.replace(/&/g, '&amp;').replace(/"/g, '&quot;') + '"';
  const parsedBack = ink.deserializeParametricShape(ink.extractDataWbShapeFromSvgMarkup('<path ' + svgAttr + '/>'));
  assert.equal(parsedBack.equationLabelDx, 42.5);
  assert.equal(parsedBack.showEquation, true);
});

test('标签避障与拖拽布局：避开坐标轴数字带、多标签互不重叠、与输入顺序无关、手动偏移精确', () => {
  const axes = makeAxes({ points: [{ gx: 2, gy: 1, label: 'A' }] });
  const sh1 = ink.recomputeAnchors({ kind: 'hyperbola', cx: 360, cy: 250, a: 45, b: 40, rotation: 0 });
  const sh2 = ink.recomputeAnchors({ kind: 'ellipse', cx: 365, cy: 245, rx: 60, ry: 45, rotation: 0 });
  const info1 = ink.extractConicEquationInfo(sh1, axes);
  const info2 = ink.extractConicEquationInfo(sh2, axes);
  const bounds = { minX: 8, minY: 8, maxX: 792, maxY: 592 };

  const run = (conics) => ink.computeBoardAnnotationPrimitives({
    axes: [{ key: 'ax1', shape: axes }],
    conics,
    bounds,
    fontScale: 1,
    toOut: (p) => p,
    rasterSizeOfLatex: () => ({ cssW: 130, cssH: 36 }),
  });
  const items = [
    { key: 'b-curve', shape: sh1, info: info1, userOffset: null },
    { key: 'a-curve', shape: sh2, info: info2, userOffset: null },
  ];
  const p1 = run(items).filter((p) => p.type === 'label');
  const p2 = run(items.slice().reverse()).filter((p) => p.type === 'label');
  assert.equal(p1.length, 2);
  // 输入顺序打乱不改变标签排布
  assert.deepEqual(p1.map((l) => [l.key, l.x, l.y]), p2.map((l) => [l.key, l.x, l.y]));
  for (const l of p1) {
    assert.ok(l.x >= bounds.minX - 0.01 && l.y >= bounds.minY - 0.01, '标签在左/上边界内');
    assert.ok(l.x + l.w <= bounds.maxX + 0.01 && l.y + l.h <= bounds.maxY + 0.01, '标签在右/下边界内');
    // 不压 y 轴刻度数字/轴线带（y 轴在 x=360）
    const overlapAxis = !(l.x + l.w <= 360 - 22 || l.x >= 360 + 22 || l.y + l.h <= 250 - 28);
    assert.equal(overlapAxis, false, '标签不得压住 y 轴刻度与轴线区域');
  }
  // 两个方程标签互不重叠
  const [l0, l1] = p1;
  const interX = Math.max(0, Math.min(l0.x + l0.w, l1.x + l1.w) - Math.max(l0.x, l1.x));
  const interY = Math.max(0, Math.min(l0.y + l0.h, l1.y + l1.h) - Math.max(l0.y, l1.y));
  assert.equal(interX * interY, 0, '相邻两个方程标签框不应重叠');

  // 手动偏移：相对 default 基准位置精确平移，且不受障碍避让重排
  const manual = ink.computeBoardAnnotationPrimitives({
    axes: [{ key: 'ax1', shape: axes }],
    conics: [{ key: 'b-curve', shape: sh1, info: info1, userOffset: { dx: 45, dy: 62 } }],
    bounds,
    fontScale: 1,
    toOut: (p) => p,
    rasterSizeOfLatex: () => ({ cssW: 130, cssH: 36 }),
  }).find((p) => p.type === 'label');
  assert.ok(Math.abs(manual.x - (manual.defaultX + 45)) < 0.01);
  assert.ok(Math.abs(manual.y - (manual.defaultY + 62)) < 0.01);

  // 裁剪小图（fitToBounds:false）：远离裁剪窗口的标签不被硬塞到角落，而只保留与可见区相交的标签
  const farAway = ink.computeBoardAnnotationPrimitives({
    axes: [],
    conics: [{ key: 'far', shape: { ...sh1, cx: 5000, cy: 5000 }, info: info1, userOffset: null }],
    bounds: { minX: 0, minY: 0, maxX: 200, maxY: 120 },
    fontScale: 1,
    toOut: (p) => ({ x: p.x - 340, y: p.y - 230 }),
    fitToBounds: false,
    visibleBounds: { minX: 0, minY: 0, maxX: 200, maxY: 120 },
    rasterSizeOfLatex: () => ({ cssW: 130, cssH: 36 }),
  });
  assert.equal(farAway.filter((p) => p.type === 'label').length, 0);
});

test('运行时行为验证：serializeBoardSceneJson / archiveVersion / restoreParametricShapesFromComponents 恢复失忆', () => {
  const conicShape = { kind: 'hyperbola', label: '双曲线', cx: 360, cy: 250, a: 90, b: 84, rotation: 0, showEquation: true };
  const jsonStr = ink.serializeParametricShape(conicShape);
  const lsd = { svgAttrs: [['data-wb-shape', jsonStr]] };
  const mockEl = {
    getId: () => 'el-hyp-1',
    serialize: () => ({ id: 'el-hyp-1', loadSaveData: lsd }),
    getLoadSaveData: () => lsd,
    getParts: () => [{ style: { stroke: { width: 3, color: { r: 30, g: 120, b: 90, a: 1 } } } }],
    getBBox: () => ({ x: 300, y: 180, w: 120, h: 140 }),
  };
  const sandbox = {
    window: { WhiteboardInkEngine: ink },
    console,
    Map,
    Set,
    Object,
    Array,
    Number,
    String,
  };
  sandbox.state = {
    editor: { image: { getAllElements: () => [mockEl] } },
    snappedShapeMap: new Map([['el-hyp-1', { element: mockEl, shapeScreen: conicShape, strokeConfig: { w: 3 } }]]),
    shapeAnchorMap: new Map(),
  };
  sandbox.getImportExportRect = undefined;
  sandbox.syncSnappedEntryGeometry = () => {};
  sandbox.isQuestionCardComponent = () => false;
  sandbox.hexToColor4 = (hex) => hex;
  sandbox.attachParametricMetadata = (el, shape) => {
    const list = el.getLoadSaveData().svgAttrs;
    const idx = list.findIndex((p) => p[0] === 'data-wb-shape');
    if (idx >= 0) list[idx] = ['data-wb-shape', ink.serializeParametricShape(shape)];
    else list.push(['data-wb-shape', ink.serializeParametricShape(shape)]);
  };
  const restoredEntries = [];
  sandbox.registerSnappedShape = (entry) => {
    const id = entry.element.getId();
    sandbox.state.snappedShapeMap.set(id, entry);
    restoredEntries.push(entry);
    return entry;
  };
  const fnNames = ['serializeBoardSceneJson', 'archiveVersion', 'restoreParametricShapesFromComponents'];
  const code = fnNames.map((n) => extractFunctionSource(wbJsSource, n)).join('\n');
  vm.runInNewContext(code + '\nthis.__api = { serializeBoardSceneJson, archiveVersion, restoreParametricShapesFromComponents };', sandbox);
  const api = sandbox.__api;

  // 1) JSON 快速保存路径 parametric 非空且键为字符串 ID
  const sceneJson = api.serializeBoardSceneJson(sandbox.state.editor);
  assert.ok(sceneJson && sceneJson.parametric['el-hyp-1'], 'serializeBoardSceneJson 必须按字符串 ID 写入 parametric');
  assert.equal(sceneJson.parametric['el-hyp-1'].shape.kind, 'hyperbola');
  assert.equal(sceneJson.elements.length, 1);

  // 2) archiveVersion 携带 parametric.shape 且序列化为字符串
  const arcStr = api.archiveVersion(mockEl);
  assert.equal(typeof arcStr, 'string');
  const arcObj = JSON.parse(arcStr);
  assert.equal(arcObj.id, 'el-hyp-1');
  assert.equal(arcObj.parametric.shape.showEquation, true);

  // 3) 清空注册表后仅凭 scene_json（含 loadSaveData）恢复参数化能力
  sandbox.state.snappedShapeMap.clear();
  const comps = [mockEl];
  const rawLsd = sceneJson.elements.map((r) => r.loadSaveData);
  const count = api.restoreParametricShapesFromComponents(comps, rawLsd, sceneJson.parametric);
  assert.equal(count, 1);
  assert.ok(sandbox.state.snappedShapeMap.get('el-hyp-1'), '必须以字符串 ID 为键恢复');
  assert.equal(sandbox.state.snappedShapeMap.get('el-hyp-1').shapeScreen.b, 84);
  assert.equal(sandbox.state.snappedShapeMap.get('el-hyp-1').shapeScreen.showEquation, true);
});

test('源码契约：屏幕/导出 PNG/SVG/伴学裁剪/回放共用持久标注，贴出方程守卫与交互去重，CSS 光标规则', () => {
  for (const token of [
    'function drawPersistentAnnotationsToContext(',
    'function prewarmEquationLabelRasters(',
    'function beginEquationLabelDrag(',
    'function appendPersistentAnnotationsToSvgElement(',
    'function restoreParametricShapesFromComponents(',
    'drawPersistentAnnotationsToContext(ctx, {\n        toOut: toStageA,',
    'await prewarmEquationLabelRasters();',
    'includePersistentAnnotations: true,',
    'state.snappedShapeMap.delete(oldId);',
    'state.eqLabelHitRects = hitBoxes',
    'is-eq-label-hover',
    'is-eq-label-drag',
  ]) {
    assert.ok(wbJsSource.includes(token), `whiteboard.js 缺少契约片段: ${token}`);
  }
  assert.ok(!wbJsSource.includes('ctx.fillText(infoEq.plainText, bx + tw / 2'), '旧的纯文本方程标签 fillText 应已移除');
  assert.ok(wbCssSource.includes('.wb-canvas-stage.is-eq-label-drag') && wbCssSource.includes('cursor: grabbing !important'));
  assert.ok(replayJsSource.includes('function svgWithPersistentAnnotations(') && replayJsSource.includes('data-wb-persistent-annotations'));
  assert.ok(replayJsSource.includes('svgWithPersistentAnnotations(rawSvg, scene)'));
});
