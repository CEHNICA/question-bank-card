const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const inkEngine = require('./whiteboard/whiteboard-ink-engine.js');
const mathEngine = require('./whiteboard/whiteboard-math-engine.js');

const wbDir = path.join(__dirname, 'whiteboard');
const wbJsPath = path.join(wbDir, 'whiteboard.js');
const wbHtmlPath = path.join(wbDir, 'index.html');
const wbCssPath = path.join(wbDir, 'whiteboard.css');
const inkJsPath = path.join(wbDir, 'whiteboard-ink-engine.js');
const urlsPyPath = path.join(__dirname, '..', 'backend', 'qb_server', 'urls.py');

const wbJsSource = fs.readFileSync(wbJsPath, 'utf8');
const wbHtmlSource = fs.readFileSync(wbHtmlPath, 'utf8');
const wbCssSource = fs.readFileSync(wbCssPath, 'utf8');
const inkJsSource = fs.readFileSync(inkJsPath, 'utf8');
const urlsPySource = fs.readFileSync(urlsPyPath, 'utf8');

function extractFunctionSource(source, name) {
  const sig = `function ${name}(`;
  const start = source.indexOf(sig);
  assert.notEqual(start, -1, `应存在函数 ${name}`);
  let p = start + sig.length - 1;
  let parenDepth = 0;
  for (; p < source.length; p += 1) {
    if (source[p] === '(') parenDepth += 1;
    else if (source[p] === ')') {
      parenDepth -= 1;
      if (parenDepth === 0) {
        p += 1;
        break;
      }
    }
  }
  const bodyStart = source.indexOf('{', p);
  assert.notEqual(bodyStart, -1, `函数 ${name} 缺少函数体`);
  let depth = 0;
  let inSingle = false;
  let inDouble = false;
  let inTemplate = false;
  let escaped = false;
  for (let i = bodyStart; i < source.length; i += 1) {
    const ch = source[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === '\\') {
      escaped = true;
      continue;
    }
    if (inSingle) {
      if (ch === "'") inSingle = false;
      continue;
    }
    if (inDouble) {
      if (ch === '"') inDouble = false;
      continue;
    }
    if (inTemplate) {
      if (ch === '`') inTemplate = false;
      continue;
    }
    if (ch === "'") { inSingle = true; continue; }
    if (ch === '"') { inDouble = true; continue; }
    if (ch === '`') { inTemplate = true; continue; }
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(start, i + 1);
    }
  }
  throw new Error(`无法提取完整函数 ${name}`);
}

test('安全数学引擎：单源导出、无 eval/Function、LaTeX 与隐式方程解析求值', () => {
  assert.equal(inkEngine.MathEngine, mathEngine, 'whiteboard-math-engine.js 应单源复导出自 ink engine');
  assert.equal(/\beval\s*\(/.test(inkJsSource), false, '几何与数学引擎严禁使用 eval');
  assert.equal(/new\s+Function\s*\(/.test(inkJsSource), false, '几何与数学引擎严禁使用 new Function');
  assert.equal(/dangerouslySetInnerHTML/.test(wbJsSource), false, '前端代码严禁使用 dangerouslySetInnerHTML');

  // 1. 显式函数 y = x^2 - 2x - 3
  const quad = mathEngine.parseMathEquation('y = x^2 - 2x - 3');
  assert.equal(quad.ok, true);
  assert.equal(quad.mode, 'explicit_y');
  assert.equal(quad.evalY(0), -3);
  assert.equal(quad.evalY(1), -4);
  assert.equal(quad.evalY(3), 0);

  // 2. LaTeX 分式与垂直渐近线断段 y = \frac{1}{x}
  const inv = mathEngine.parseMathEquation('f(x) = \\frac{1}{x}');
  assert.equal(inv.ok, true);
  assert.equal(inv.mode, 'explicit_y');
  const invLines = mathEngine.sampleEquationMathPolylines(inv, { xMin: -5, xMax: 5, yMin: -5, yMax: 5 });
  assert.ok(invLines.length >= 2, '1/x 应在 x=0 垂直渐近线处断开为左右两支');
  for (const poly of invLines) {
    const hasNeg = poly.some((p) => p.x < -0.05);
    const hasPos = poly.some((p) => p.x > 0.05);
    assert.equal(hasNeg && hasPos, false, '渐近线左右两支不得出现跨 0 的连线');
  }

  // 3. 三角函数与无括号系数写法 sin 2x、绝对值、根式、反显式 x = y^2 - 1
  const sin2 = mathEngine.parseMathEquation('y = sin 2x');
  assert.equal(sin2.ok, true);
  assert.ok(Math.abs(sin2.evalY(Math.PI / 4) - 1) < 1e-9);

  const absFn = mathEngine.parseMathEquation('y = |x - 1| + 2');
  assert.equal(absFn.ok, true);
  assert.equal(absFn.evalY(-2), 5);
  assert.equal(absFn.evalY(1), 2);

  const sqrtFn = mathEngine.parseMathEquation('y = \\sqrt{x + 2}');
  assert.equal(sqrtFn.ok, true);
  assert.ok(Number.isNaN(sqrtFn.evalY(-3)));
  assert.equal(sqrtFn.evalY(2), 2);

  const expX = mathEngine.parseMathEquation('x = y^2 - 1');
  assert.equal(expX.ok, true);
  assert.equal(expX.mode, 'explicit_x');
  assert.equal(expX.evalX(2), 3);
  const expXLines = mathEngine.sampleEquationMathPolylines(expX, { xMin: -5, xMax: 5, yMin: -4, yMax: 4 });
  assert.ok(expXLines.length >= 1 && expXLines[0].length >= 10);

  // 4. 隐式方程（圆、椭圆、双曲线、xy=2）Marching Squares 采样拼接
  for (const eq of ['x^2 + y^2 = 9', '\\frac{x^2}{4} + \\frac{y^2}{9} = 1', 'x^2 - y^2 = 1', 'xy = 2']) {
    const p = mathEngine.parseMathEquation(eq);
    assert.equal(p.ok, true, `${eq} 应解析成功`);
    assert.equal(p.mode, 'implicit');
    const lines = mathEngine.sampleEquationMathPolylines(p, { xMin: -5, xMax: 5, yMin: -5, yMax: 5 });
    assert.ok(lines.length >= 1, `${eq} 应采样出至少 1 段等值曲线`);
    const totalPts = lines.reduce((sum, l) => sum + l.length, 0);
    assert.ok(totalPts >= 20, `${eq} 应有足够连续采样点`);
  }

  // 5. 非法输入与连等式安全拒绝
  assert.equal(mathEngine.parseMathEquation('').ok, false);
  assert.equal(mathEngine.parseMathEquation('x = y = 1').ok, false);
  assert.equal(mathEngine.parseMathEquation('y = 2x + @').ok, false);

  // 6. expressionToLatex 与 π 刻度格式化
  assert.equal(mathEngine.expressionToLatex('y = sqrt(x+1) + pi'), 'y = \\sqrt{x+1} + \\pi ');
  assert.equal(mathEngine.formatCoordNumber(Math.PI / 2, 'pi'), 'π/2');
  assert.equal(mathEngine.formatCoordNumber(Math.PI, 'pi'), 'π');
  assert.equal(mathEngine.formatCoordNumber(-1.5 * Math.PI, 'pi'), '-3π/2');
});

test('安全数学引擎：自动求零点/截距/极值、多曲线交点与两点解析几何精确公式', () => {
  const bounds = { xMin: -6, xMax: 6, yMin: -6, yMax: 6 };

  // 单曲线特征点：y = x^2 - 2x - 3
  const quad = mathEngine.parseMathEquation('y = x^2 - 2x - 3');
  const feats = mathEngine.findEquationFeatures(quad, bounds);
  const hasPoint = (arr, gx, gy, tol = 0.04) => arr.some((p) => Math.hypot(p.gx - gx, p.gy - gy) <= tol);
  assert.equal(hasPoint(feats, -1, 0), true, '应找到左零点 (-1, 0)');
  assert.equal(hasPoint(feats, 3, 0), true, '应找到右零点 (3, 0)');
  assert.equal(hasPoint(feats, 0, -3), true, '应找到 y 轴截距 (0, -3)');
  assert.equal(hasPoint(feats, 1, -4), true, '应找到极小值顶点 (1, -4)');

  // 显式-显式交点：y = x^2 与 y = x + 2 -> (-1, 1), (2, 4)
  const p1 = mathEngine.parseMathEquation('y = x^2');
  const p2 = mathEngine.parseMathEquation('y = x + 2');
  const crosses = mathEngine.findPairwiseIntersections(p1, p2, bounds);
  assert.equal(hasPoint(crosses, -1, 1), true, '应精确求得交点 (-1, 1)');
  assert.equal(hasPoint(crosses, 2, 4), true, '应精确求得交点 (2, 4)');

  // 显式-隐式交点：x^2 + y^2 = 25 与 y = x + 1 -> (-4, -3), (3, 4)
  const circ = mathEngine.parseMathEquation('x^2 + y^2 = 25');
  const line = mathEngine.parseMathEquation('y = x + 1');
  const clCross = mathEngine.findPairwiseIntersections(circ, line, bounds);
  assert.equal(hasPoint(clCross, -4, -3), true, '应精确求得圆线交点 (-4, -3)');
  assert.equal(hasPoint(clCross, 3, 4), true, '应精确求得圆线交点 (3, 4)');

  // 两点精确根式距离、分数斜率与直线方程
  const g1 = mathEngine.describeTwoPointsGeometry({ gx: 1, gy: 1 }, { gx: 3, gy: 5 });
  assert.equal(g1.exactDist, '2√5');
  assert.equal(g1.slopeText, '2');
  assert.equal(g1.equation, 'y = 2x - 1');

  const g2 = mathEngine.describeTwoPointsGeometry({ gx: 0, gy: 0 }, { gx: 3, gy: 4 });
  assert.equal(g2.exactDist, '5');
  assert.equal(g2.slopeText, '4/3');
  assert.equal(g2.equation, 'y = 4/3x');

  const gVert = mathEngine.describeTwoPointsGeometry({ gx: 2, gy: -1 }, { gx: 2, gy: 4 });
  assert.equal(gVert.exactDist, '5');
  assert.equal(gVert.equation, 'x = 2');

  const gHoriz = mathEngine.describeTwoPointsGeometry({ gx: -1, gy: 3 }, { gx: 3, gy: 3 });
  assert.equal(gHoriz.exactDist, '4');
  assert.equal(gHoriz.slopeText, '0');
  assert.equal(gHoriz.equation, 'y = 3');
});

test('坐标系参数化模型：双向坐标换算、多色曲线/落点/连线渲染、句柄缩放与无损序列化', () => {
  const axes = inkEngine.buildDirectShape('axes', { x: 100, y: 100 }, { x: 500, y: 420 });
  assert.equal(axes.kind, 'axes');
  assert.equal(axes.showSubGrid, true);
  assert.equal(axes.showNumbers, true);
  assert.equal(axes.scaleMode, 'numeric');

  // 坐标双向换算（数字模式 + π 模式）
  const c1 = inkEngine.axesMathToCanvas(axes, 2, -1);
  const back1 = inkEngine.axesCanvasToMath(axes, c1.x, c1.y);
  assert.ok(Math.abs(back1.gx - 2) < 1e-6 && Math.abs(back1.gy - (-1)) < 1e-6);

  const piAxes = inkEngine.cloneShape(axes);
  piAxes.scaleMode = 'pi';
  const cPi = inkEngine.axesMathToCanvas(piAxes, Math.PI, 1);
  const backPi = inkEngine.axesCanvasToMath(piAxes, cPi.x, cPi.y);
  assert.ok(Math.abs(backPi.gx - Math.PI) < 1e-6 && Math.abs(backPi.gy - 1) < 1e-6);

  // 挂载函数、点与延展直线
  axes.points = [
    { id: 'pA', gx: 1, gy: 1, label: 'A', color: '#157a5e' },
    { id: 'pB', gx: 3, gy: 2, label: 'B', color: '#157a5e' },
  ];
  axes.segments = [
    { id: 's1', fromId: 'pA', toId: 'pB', extendLine: true, dashed: false, color: '#c93b2b' },
  ];
  axes.graphs = [
    { id: 'g1', expr: 'y = x^2 - 1', color: '#2255cc', dashed: false, visible: true },
  ];

  const subpaths = inkEngine.buildShapeSubpaths(axes, { dashLen: 10, gapLen: 6 });
  // 保持前 4 段轴线 + 箭头向后兼容结构
  assert.equal(subpaths[0].points.length, 2, 'subpaths[0] 应为 x 轴线段');
  assert.equal(subpaths[1].points.length, 3, 'subpaths[1] 应为 x 轴箭头');
  assert.equal(subpaths[2].points.length, 2, 'subpaths[2] 应为 y 轴线段');
  assert.equal(subpaths[3].points.length, 3, 'subpaths[3] 应为 y 轴箭头');
  assert.ok(subpaths.some((sp) => sp.colorHex === '#2255cc'), '应输出蓝色函数曲线路径');
  assert.ok(subpaths.some((sp) => sp.colorHex === '#c93b2b'), '应输出红色点间延展直线路径');
  assert.ok(subpaths.some((sp) => sp.fillHex === '#157a5e' && sp.closed), '应输出实心点标记');

  // 构造模拟 js-draw Stroke，验证多色 per-subpath 样式被正确写入
  const mockJd = {
    Vec2: { of: (x, y) => ({ x, y }) },
    Color4: {
      ofRGBA: (r, g, b, a) => ({ r, g, b, a }),
      transparent: { r: 0, g: 0, b: 0, a: 0 },
    },
    PathCommandType: { LineTo: 1 },
    Path: class {
      constructor(start, cmds) { this.startPoint = start; this.commands = cmds; }
    },
    pathToRenderable: (p, style) => ({ startPoint: p.startPoint, commands: p.commands, style }),
    Stroke: class {
      constructor(parts) { this._parts = parts; }
      getParts() { return this._parts; }
    },
  };
  const stroke = inkEngine.buildJsDrawStrokeFromSubpaths(mockJd, { screenToCanvas: (v) => v, roundPoint: (v) => v }, subpaths, {
    color: { r: 0.1, g: 0.1, b: 0.1, a: 1 },
    widthCanvas: 2.4,
    isScreenSpace: false,
  });
  assert.ok(stroke, '应成功生成多色复合 Stroke');
  const styledParts = stroke.getParts();
  const hasBlueStroke = styledParts.some((p) => p.style?.stroke?.color && p.style.stroke.color.b > 0.7 && p.style.stroke.color.r < 0.2);
  const hasFilledDot = styledParts.some((p) => p.style?.fill && p.style.fill.a > 0.9 && p.style.fill.g > 0.4);
  assert.equal(hasBlueStroke, true, '函数曲线应带独立钴蓝色描边');
  assert.equal(hasFilledDot, true, '落点应带实心松翠色填充');

  // 句柄缩放 unitPx 与拖拽原点
  const handles = inkEngine.getParametricHandles(axes);
  assert.ok(handles.some((h) => h.id === 'origin'));
  assert.ok(handles.some((h) => h.id === 'scaleUnit'));
  assert.ok(handles.some((h) => h.id === 'boundsBR'));
  const scaled = inkEngine.applyParametricHandleDrag(axes, 'scaleUnit', { x: axes.origin.x + 64, y: axes.origin.y });
  assert.equal(Math.round(scaled.shape.unitPx), 64);
  assert.equal(scaled.shape.points.length, 2, '缩放刻度不应丢失已落点');

  // 序列化与反序列化无损往返
  const json = inkEngine.serializeParametricShape(axes);
  assert.ok(json && json.includes('axes'));
  const restored = inkEngine.deserializeParametricShape(json);
  assert.equal(restored.kind, 'axes');
  assert.equal(restored.points.length, 2);
  assert.equal(restored.points[0].label, 'A');
  assert.equal(restored.segments.length, 1);
  assert.equal(restored.segments[0].extendLine, true);
  assert.equal(restored.graphs.length, 1);
  assert.equal(restored.graphs[0].expr, 'y = x^2 - 1');
});

test('端到端集成：鼠标整点落点、拖点连线/Shift延展、挪点联动、交点落点、笔写零拦截与 UI 契约', () => {
  // 1. 构造沙盒运行 whiteboard.js 中真实的坐标系交互函数
  const fnsToExtract = [
    'translateShapeGeometry',
    'scaleShapeCoordinates',
    'convertShapeScreenToCanvas',
    'pointToCanvasSegmentDist',
    'getMathEngine',
    'genAxesObjId',
    'nextAxesPointLabel',
    'nextAxesGraphColor',
    'getLiveAxesEntries',
    'findAxesContainingScreenPoint',
    'getAxesComputedFeatures',
    'rebuildAxesEntry',
    'formatAxesCoordPair',
    'addPointToAxes',
    'connectPointsOnAxes',
    'movePointOnAxes',
    'deletePointOnAxes',
    'deleteSegmentOnAxes',
    'toggleSegmentExtendOnAxes',
    'upsertGraphOnAxes',
    'isAxesMouseInteractionAllowed',
    'hitTestAxesInteractive',
    'beginAxesInteraction',
    'updateAxesInteraction',
    'cancelAxesInteraction',
    'finishAxesInteraction',
  ];

  const liveElements = [];
  let seq = 1;
  class FakeStroke {
    constructor(parts) {
      this._id = `el_${seq++}`;
      this._parts = parts || [];
      this._meta = [];
    }
    getId() { return this._id; }
    getParts() { return this._parts; }
    getBBox() { return { x: 100, y: 100, w: 400, h: 320 }; }
    getLoadSaveData() { return { svgAttrs: this._meta }; }
    attachLoadSaveData(_k, pair) { this._meta.push(pair); }
  }

  const fakeJd = {
    Vec2: { of: (x, y) => ({ x, y }) },
    Color4: {
      ofRGBA: (r, g, b, a) => ({ r, g, b, a }),
      transparent: { r: 0, g: 0, b: 0, a: 0 },
    },
    PathCommandType: { LineTo: 1 },
    Path: class { constructor(s, c) { this.startPoint = s; this.commands = c; } },
    pathToRenderable: (p, style) => ({ startPoint: p.startPoint, commands: p.commands, style }),
    Stroke: FakeStroke,
    Erase: class { constructor(els) { this.els = els; } },
    EditorImage: { addComponent: (el) => ({ add: el }) },
    uniteCommands: (cmds) => ({ cmds }),
  };

  const toasts = [];
  const vp = {
    getScaleFactor: () => 1,
    screenToCanvas: (v) => ({ x: v.x, y: v.y }),
    canvasToScreen: (v) => ({ x: v.x, y: v.y }),
    roundPoint: (v) => v,
  };

  const sandboxState = {
    inputMode: 'mouse',
    activeTool: 'pen-0',
    penConfigs: [{ shape: 'freehand' }],
    isStrokeActive: false,
    dirty: false,
    snappedShapeMap: new Map(),
    shapeAnchorMap: new Map(),
    axesFeatureCache: new Map(),
    axesHover: null,
    axesInteraction: {
      active: false, mode: null, entry: null, pointerId: null,
      startClientX: 0, startClientY: 0, startPointId: null,
      startGx: 0, startGy: 0, curCanvas: null, targetSnap: null, moved: false, fromRight: false,
    },
    axesSnip: { armed: false, dragging: false },
    mathPanel: { open: false, entry: null },
    keyHold: { shift: false, alt: false },
    suppressContextMenuUntil: 0,
    editor: {
      viewport: vp,
      image: { getAllElements: () => liveElements },
      dispatch: (cmd) => {
        const list = cmd?.cmds || [cmd];
        for (const c of list) {
          if (c?.els) {
            for (const rm of c.els) {
              const idx = liveElements.indexOf(rm);
              if (idx >= 0) liveElements.splice(idx, 1);
            }
          }
          if (c?.add) liveElements.push(c.add);
        }
      },
    },
  };

  const ctxObj = {
    Math, Date, Map, Set, Array, Number, String, Boolean, Object, RegExp, JSON, Error,
    window: {
      jsdraw: fakeJd,
      WhiteboardInkEngine: inkEngine,
      WhiteboardMathEngine: mathEngine,
    },
    state: sandboxState,
    els: { canvasStage: { classList: { add() {}, remove() {}, toggle() {}, contains: () => false } } },
    AXES_GRAPH_PALETTE: ['#2255cc', '#c93b2b', '#157a5e', '#c57614', '#1c242b'],
    syncSnappedEntryGeometry: () => {},
    snapshotElementBBox: (el) => el.getBBox(),
    attachParametricMetadata: (el, sh) => {
      const s = inkEngine.serializeParametricShape(sh);
      if (s) el.attachLoadSaveData('svgAttrs', ['data-wb-shape', s]);
    },
    scheduleAutoSave: () => {},
    ensureLaserLoop: () => {},
    hideSnapPill: () => {},
    syncMathPanelUI: () => {},
    triggerFxRipple: () => {},
    showToast: (msg) => toasts.push(msg),
    getCanvasHitPointFromClient: (x, y) => ({ x, y }),
  };

  const scriptBody = `${fnsToExtract.map((n) => extractFunctionSource(wbJsSource, n)).join('\n\n')}\nmodule.exports = { ${fnsToExtract.join(', ')} };`;
  const mod = { exports: {} };
  vm.runInNewContext(scriptBody, { ...ctxObj, module: mod });
  const api = mod.exports;

  // 创建坐标系（原点 (300, 260)，每格 40px）
  const initAxes = inkEngine.recomputeAnchors({
    kind: 'axes',
    label: '直角坐标系',
    minX: 100,
    maxX: 500,
    minY: 100,
    maxY: 420,
    origin: { x: 300, y: 260 },
    unitPx: 40,
    scaleMode: 'numeric',
    showSubGrid: true,
    showNumbers: true,
    points: [],
    segments: [],
    graphs: [],
  });
  const initStroke = new FakeStroke([]);
  liveElements.push(initStroke);
  let entry = {
    element: initStroke,
    shapeScreen: initAxes,
    color: { r: 0.1, g: 0.1, b: 0.1, a: 1 },
    widthCanvas: 2.5,
    dashLen: 10,
    gapLen: 6,
  };
  sandboxState.snappedShapeMap.set(initStroke.getId(), entry);

  // 1. 笔写模式严格零拦截；鼠标模式允许交互
  assert.equal(api.isAxesMouseInteractionAllowed({ pointerType: 'mouse' }), true);
  assert.equal(api.isAxesMouseInteractionAllowed({ pointerType: 'pen' }), false);
  sandboxState.inputMode = 'pen';
  assert.equal(api.isAxesMouseInteractionAllowed({ pointerType: 'mouse' }), false);
  sandboxState.inputMode = 'mouse';

  // 2. 鼠标悬停 (1, 1) -> 主动命中整点，点击落点 A(1, 1)
  const pt11 = inkEngine.axesMathToCanvas(initAxes, 1, 1); // (340, 220)
  const hoverGrid = api.hitTestAxesInteractive({ x: pt11.x + 3, y: pt11.y - 2 });
  assert.equal(hoverGrid.kind, 'grid');
  assert.equal(hoverGrid.gx, 1);
  assert.equal(hoverGrid.gy, 1);

  api.beginAxesInteraction({ pointerId: 1, clientX: pt11.x, clientY: pt11.y }, hoverGrid, 'click-point');
  api.finishAxesInteraction({ pointerId: 1, clientX: pt11.x + 1, clientY: pt11.y });
  entry = api.getLiveAxesEntries()[0];
  assert.equal(entry.shapeScreen.points.length, 1);
  assert.equal(entry.shapeScreen.points[0].label, 'A');
  assert.equal(entry.shapeScreen.points[0].gx, 1);
  assert.equal(entry.shapeScreen.points[0].gy, 1);

  // 3. 从 A(1, 1) 按住拖动到空整点 (3, 3) 并按住 Shift 延展整条直线
  const hoverA = api.hitTestAxesInteractive(pt11);
  assert.equal(hoverA.kind, 'point');
  assert.equal(hoverA.point.label, 'A');
  const pt33 = inkEngine.axesMathToCanvas(entry.shapeScreen, 3, 3); // (420, 140)
  api.beginAxesInteraction({ pointerId: 2, clientX: pt11.x, clientY: pt11.y }, hoverA, 'connect');
  api.updateAxesInteraction({ pointerId: 2, clientX: pt33.x, clientY: pt33.y, ctrlKey: false });
  assert.equal(sandboxState.axesInteraction.moved, true);
  assert.equal(sandboxState.axesInteraction.targetSnap.gx, 3);
  assert.equal(sandboxState.axesInteraction.targetSnap.gy, 3);
  api.finishAxesInteraction({ pointerId: 2, clientX: pt33.x, clientY: pt33.y, shiftKey: true });

  entry = api.getLiveAxesEntries()[0];
  assert.equal(entry.shapeScreen.points.length, 2, '拖向空整点应自动创建点 B');
  assert.equal(entry.shapeScreen.points[1].label, 'B');
  assert.equal(entry.shapeScreen.segments.length, 1);
  assert.equal(entry.shapeScreen.segments[0].extendLine, true, '按住 Shift 应生成延展直线');
  assert.ok(toasts.some((t) => t.includes('y = x') && t.includes('2√2')), '连线提示应含直线方程与根式距离');

  // 4. 挪动点 A 至 (1, 2)，连线自动联动，且 translate/scale 不破坏 axes.segments
  const pAId = entry.shapeScreen.points[0].id;
  entry = api.movePointOnAxes(entry, pAId, 1, 2);
  assert.equal(entry.shapeScreen.points[0].gy, 2);
  assert.equal(entry.shapeScreen.segments[0].fromId, pAId, '挪点后原连线保持关联');

  const translated = api.translateShapeGeometry(inkEngine.cloneShape(entry.shapeScreen), 30, -20);
  assert.equal(translated.origin.x, 330);
  assert.equal(translated.segments[0].fromId, pAId, '平移坐标系不应破坏点间连线对象');
  const scaledShape = api.scaleShapeCoordinates(entry.shapeScreen, 1.5, inkEngine);
  assert.equal(scaledShape.unitPx, 60);
  assert.equal(scaledShape.points[0].gy, 2, '缩放坐标系不应篡改点的数学坐标');

  // 5. 画入两条函数曲线，悬停交点 (2, 2)? 用 y = x^2 - 2 与 y = x -> 交点 (2, 2) 与 (-1, -1)
  entry = api.upsertGraphOnAxes(entry, { expr: 'y = x^2 - 2', color: '#2255cc', dashed: false });
  entry = api.upsertGraphOnAxes(entry, { expr: 'y = x', color: '#c93b2b', dashed: false });
  assert.equal(entry.shapeScreen.graphs.length, 2);
  const crossPt = inkEngine.axesMathToCanvas(entry.shapeScreen, 2, 2);
  const featHit = api.hitTestAxesInteractive(crossPt);
  assert.equal(featHit.kind, 'feature', '悬停两曲线交点应高亮特征点而非普通整点');
  assert.equal(featHit.label, '交点');
  assert.ok(Math.abs(featHit.gx - 2) < 0.02 && Math.abs(featHit.gy - 2) < 0.02);

  // 6. 删除点同步清理关联连线
  entry = api.deletePointOnAxes(entry, pAId);
  assert.equal(entry.shapeScreen.points.length, 1);
  assert.equal(entry.shapeScreen.segments.length, 0);

  // 7. HTML / CSS / JS / 后端路由完整接线契约校验
  for (const token of [
    'data-snap-action="axes-formula"',
    'data-snap-action="axes-snip-formula"',
    'data-snap-action="axes-grid"',
    'data-snap-action="axes-numbers"',
    'data-snap-action="axes-pi"',
    'id="wbMathPanel"',
    'id="wbMathInkCanvas"',
    'id="wbMathExprInput"',
    'id="wbMathKatexPreview"',
    'id="wbSnipBanner"',
  ]) {
    assert.ok(wbHtmlSource.includes(token), `index.html 应包含 ${token}`);
  }
  assert.ok(wbCssSource.includes('.wb-math-panel') && wbCssSource.includes('.wb-snip-banner'));
  assert.ok(wbJsSource.includes('/api/whiteboards/recognize-formula'), '应通过主程序内置识图接口识别公式');
  assert.equal(wbJsSource.includes('127.0.0.1:18768'), false, '白板前端不应再依赖本地 Codex 桥接端口 18768');
  assert.equal(wbJsSource.includes('CODEX_BRIDGE_URL'), false, '白板前端不应再包含 CODEX_BRIDGE_URL');
  assert.ok(urlsPySource.includes('whiteboard-math-engine.js'));
  assert.ok(urlsPySource.includes('api/whiteboards/recognize-formula'));
});

test('坐标系尺寸与刻度优化：紧凑默认刻度、每格步长 1/2/5、左上角句柄伸缩、第一象限与属性更新', () => {
  // 1. 新建坐标系默认单位长度更舒展紧凑（18~32px），同画幅铺开更多刻度
  const axes = inkEngine.buildDirectShape('axes', { x: 100, y: 100 }, { x: 460, y: 400 });
  assert.ok(axes.unitPx >= 18 && axes.unitPx <= 32, `默认 unitPx(${axes.unitPx}) 应在 18..32 范围内`);
  assert.equal(axes.stepValue, 1);

  // 2. 左上角 boundsTL 句柄支持扩张画幅，按住 Shift 四向对称扩张
  const handles = inkEngine.getParametricHandles(axes);
  assert.ok(handles.some((h) => h.id === 'boundsTL'), '坐标系应提供左上角 boundsTL 边界手柄');
  const expanded = inkEngine.applyParametricHandleDrag(axes, 'boundsTL', { x: 40, y: 40 }, { shiftKey: true });
  assert.ok(expanded.shape.minX < axes.minX && expanded.shape.maxX > axes.maxX, '按住 Shift 拖 boundsTL 应左右对称扩张');
  assert.ok(expanded.shape.minY < axes.minY && expanded.shape.maxY > axes.maxY, '按住 Shift 拖 boundsTL 应上下对称扩张');

  // 3. stepValue = 2 / 5 影响坐标换算与无损序列化
  const step2Axes = inkEngine.updateAxesProperties(axes, { stepValue: 2, unitPx: 28 });
  assert.equal(step2Axes.stepValue, 2);
  assert.equal(step2Axes.unitPx, 28);
  assert.equal(inkEngine.getAxesYUnitValue(step2Axes), 2);
  assert.equal(inkEngine.getAxesXUnitValue(step2Axes), 2);
  const cPt = inkEngine.axesMathToCanvas(step2Axes, 4, 2);
  assert.ok(Math.abs((cPt.x - step2Axes.origin.x) - 56) < 1e-6, '1格=2 时 x=4 应偏移 2 格 = 56px');
  assert.ok(Math.abs((step2Axes.origin.y - cPt.y) - 28) < 1e-6, '1格=2 时 y=2 应偏移 1 格 = 28px');
  const backPt = inkEngine.axesCanvasToMath(step2Axes, cPt.x, cPt.y);
  assert.ok(Math.abs(backPt.gx - 4) < 1e-6 && Math.abs(backPt.gy - 2) < 1e-6);

  // 4. 画幅缩放与第一象限模式
  const larger = inkEngine.updateAxesProperties(step2Axes, { sizeFactor: 1.25 });
  assert.ok((larger.maxX - larger.minX) > (step2Axes.maxX - step2Axes.minX) * 1.2);
  const q1 = inkEngine.updateAxesProperties(larger, { quadrantMode: 'first' });
  assert.ok((q1.origin.x - q1.minX) < (q1.maxX - q1.origin.x) * 0.25, '第一象限模式原点应靠左下角');
  assert.ok((q1.maxY - q1.origin.y) < (q1.origin.y - q1.minY) * 0.25);

  const roundTrip = inkEngine.deserializeParametricShape(inkEngine.serializeParametricShape(step2Axes));
  assert.equal(roundTrip.stepValue, 2, 'stepValue 应随 SVG 元数据无损往返');
});

test('圆锥曲线参数微浮卡：安全表达式解析、四大圆锥曲线方程识别与双向反驱、取整、持久化及 UI 契约', () => {
  // 1. 安全数学表达式解析（零 eval，支持根式、分式与负数/零开关）
  assert.equal(inkEngine.parsePositiveParamExpr('2.5'), 2.5);
  assert.ok(Math.abs(inkEngine.parsePositiveParamExpr('3/2') - 1.5) < 1e-9);
  assert.ok(Math.abs(inkEngine.parsePositiveParamExpr('√3') - Math.sqrt(3)) < 1e-9);
  assert.ok(Math.abs(inkEngine.parsePositiveParamExpr('sqrt(3)') - Math.sqrt(3)) < 1e-9);
  assert.ok(Math.abs(inkEngine.parsePositiveParamExpr('2√2') - 2 * Math.SQRT2) < 1e-9);
  assert.ok(Number.isNaN(inkEngine.parsePositiveParamExpr('-2')), '默认拒绝负数');
  assert.ok(Number.isNaN(inkEngine.parsePositiveParamExpr('0')), '默认拒绝零');
  assert.equal(inkEngine.parsePositiveParamExpr('-1.5', { allowZero: true, allowNegative: true }), -1.5);
  assert.equal(inkEngine.parsePositiveParamExpr('0', { allowZero: true, allowNegative: true }), 0);
  assert.ok(Number.isNaN(inkEngine.parsePositiveParamExpr('alert(1)')), '非法表达式应返回 NaN');

  const axes = inkEngine.recomputeAnchors({
    kind: 'axes',
    label: '直角坐标系',
    minX: 100,
    maxX: 500,
    minY: 100,
    maxY: 420,
    origin: { x: 300, y: 260 },
    unitPx: 30,
    stepValue: 1,
    scaleMode: 'numeric',
    showSubGrid: true,
    showNumbers: true,
    points: [],
    segments: [],
    graphs: [],
  });

  // 2. 双曲线居中原点 -> 自动识别方程 -> 输入 a=2, b=√3 反驱几何并切换焦点到 y 轴
  const hyp = inkEngine.recomputeAnchors({
    kind: 'hyperbola',
    label: '双曲线',
    cx: 300,
    cy: 260,
    a: 39,
    b: 27,
    rotation: 0,
    tMax: 1.25,
    showAsymptotes: true,
    showFoci: false,
    showEquation: false,
  });
  const hostHyp = inkEngine.findHostAxesForShape(hyp, [axes]);
  assert.ok(hostHyp && hostHyp.isOriginAligned, '中心在原点处的双曲线应被识别为已对齐原点');
  const hypInfo = inkEngine.extractConicEquationInfo(hyp, hostHyp.axes);
  assert.equal(hypInfo.kind, 'hyperbola');
  assert.equal(hypInfo.linkedToAxes, true);
  assert.ok(hypInfo.latex.includes('\\frac{x^2}{'), '水平双曲线应输出 x^2/a^2 - y^2/b^2 = 1');

  const hypUpdated = inkEngine.applyConicParameters(hyp, {
    a: '2',
    b: '√3',
    orientation: 'y',
    showEquation: true,
  }, axes);
  assert.ok(Math.abs(hypUpdated.a - 60) < 1e-6, 'a=2 乘 unitPx=30 应得 60px');
  assert.ok(Math.abs(hypUpdated.b - 30 * Math.sqrt(3)) < 1e-5, 'b=√3 应精确映射到 30√3 px');
  assert.ok(Math.abs(hypUpdated.rotation - Math.PI / 2) < 1e-6, '切到 y 轴应设置 rotation = π/2');
  assert.equal(hypUpdated.showEquation, true);
  const hypInfoY = inkEngine.extractConicEquationInfo(hypUpdated, axes);
  assert.ok(hypInfoY.latex.startsWith('\\frac{y^2}{4} - \\frac{x^2}{3} = 1'), `y轴双曲线方程应为 y²/4 - x²/3 = 1，实得: ${hypInfoY.latex}`);

  // 3. 抛物线、圆、椭圆方程识别、参数取整与中心平移
  const para = inkEngine.recomputeAnchors({
    kind: 'parabola',
    label: '抛物线',
    vertex: { x: 300, y: 260 },
    axisAngle: -Math.PI / 2,
    a: 1 / (2 * 2 * 30),
    uMax: 90,
    showFocusDirectrix: false,
    showEquation: true,
  });
  const paraInfo = inkEngine.extractConicEquationInfo(para, axes);
  assert.equal(paraInfo.latex, 'x^2 = 4y', `向上抛物线 p=2 方程应为 x^2 = 4y，实得: ${paraInfo.latex}`);
  const paraRight = inkEngine.applyConicParameters(para, { direction: 'right', p: 1.5, h: 1, k: -1 }, axes);
  const paraRightInfo = inkEngine.extractConicEquationInfo(paraRight, axes);
  assert.equal(paraRightInfo.latex, '(y + 1)^2 = 3(x - 1)');

  const circ = inkEngine.recomputeAnchors({ kind: 'circle', label: '圆', cx: 302, cy: 259, r: 58, rx: 58, ry: 58 });
  const circClean = inkEngine.snapConicParametersToClean(circ, axes);
  const circInfo = inkEngine.extractConicEquationInfo(circClean, axes);
  assert.equal(circInfo.latex, 'x^2 + y^2 = 4', `圆一键取整应归正到原点且 r=2，实得: ${circInfo.latex}`);

  const ell = inkEngine.recomputeAnchors({ kind: 'ellipse', label: '椭圆', cx: 300, cy: 260, rx: 90, ry: 60 });
  const ellInfo = inkEngine.extractConicEquationInfo(ell, axes);
  assert.equal(ellInfo.latex, '\\frac{x^2}{9} + \\frac{y^2}{4} = 1');

  // 4. showEquation 随 SVG 元数据无损持久化
  const hypRt = inkEngine.deserializeParametricShape(inkEngine.serializeParametricShape(hypUpdated));
  assert.equal(hypRt.showEquation, true, 'showEquation 应无损序列化与反序列化');

  // 5. 参数微浮卡 HTML / CSS / JS 契约校验
  for (const token of [
    'data-snap-action="shape-params"',
    'data-snap-action="axes-props"',
    'id="wbShapeParamCard"',
    'id="wbParamCardTitle"',
    'id="wbParamEqLatex"',
    'id="wbParamControls"',
  ]) {
    assert.ok(wbHtmlSource.includes(token), `index.html 应包含 ${token}`);
  }
  assert.ok(wbCssSource.includes('.wb-param-card') && wbCssSource.includes('.wb-param-range'));
  for (const fnToken of [
    'function openShapeParamCard(',
    'function syncShapeParamCardUI(',
    'function commitShapeParamUpdate(',
    'function bindShapeParamCardEvents(',
  ]) {
    assert.ok(wbJsSource.includes(fnToken), `whiteboard.js 应包含 ${fnToken}`);
  }
});
