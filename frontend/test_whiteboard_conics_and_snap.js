'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const engine = require('./whiteboard/whiteboard-ink-engine.js');

const WB_DIR = path.join(__dirname, 'whiteboard');
const wbHtml = fs.readFileSync(path.join(WB_DIR, 'index.html'), 'utf8');
const wbJs = fs.readFileSync(path.join(WB_DIR, 'whiteboard.js'), 'utf8');
const wbCss = fs.readFileSync(path.join(WB_DIR, 'whiteboard.css'), 'utf8');
const jsdrawSrc = fs.readFileSync(path.join(__dirname, 'vendor', 'js-draw', 'js-draw.bundle.js'), 'utf8');

function sampleHandParabola(vx, vy, axisAngle, a, uMax, steps = 36, jitter = 1.2) {
  const cosA = Math.cos(axisAngle);
  const sinA = Math.sin(axisAngle);
  const pts = [];
  for (let i = 0; i <= steps; i += 1) {
    const u = -uMax + (2 * uMax * i) / steps;
    const v = a * u * u;
    const jx = Math.sin(i * 1.9) * jitter;
    const jy = Math.cos(i * 2.3) * jitter;
    pts.push({
      x: vx - u * sinA + v * cosA + jx,
      y: vy + u * cosA + v * sinA + jy,
    });
  }
  return pts;
}

function sampleHandHyperbolaBranch(cx, cy, a, b, rot, sign, tMax = 1.25, steps = 32, jitter = 1.1) {
  const cosR = Math.cos(rot);
  const sinR = Math.sin(rot);
  const pts = [];
  for (let i = 0; i <= steps; i += 1) {
    const t = -tMax + (2 * tMax * i) / steps;
    const u = sign * a * Math.cosh(t);
    const v = b * Math.sinh(t);
    const jx = Math.sin(i * 1.7 + sign) * jitter;
    const jy = Math.cos(i * 2.1 - sign) * jitter;
    pts.push({
      x: cx + u * cosR - v * sinR + jx,
      y: cy + u * sinR + v * cosR + jy,
    });
  }
  return pts;
}

function makeLinePoints(x0, y0, x1, y1, steps = 16, jitter = 0.5) {
  const pts = [];
  for (let i = 0; i <= steps; i += 1) {
    const t = i / steps;
    pts.push({
      x: x0 + (x1 - x0) * t + Math.sin(i * 1.3) * jitter,
      y: y0 + (y1 - y0) * t + Math.cos(i * 1.7) * jitter,
    });
  }
  return pts;
}

function functionSource(src, fnName) {
  const start = src.indexOf(`function ${fnName}(`);
  assert.ok(start >= 0, `未找到函数 ${fnName}`);
  // 先跳过完整形参列表（兼容含对象解构默认值的参数），再定位函数体起始 '{'
  let parenDepth = 0;
  let bodyStart = -1;
  for (let i = src.indexOf('(', start); i < src.length; i += 1) {
    if (src[i] === '(') parenDepth += 1;
    else if (src[i] === ')') {
      parenDepth -= 1;
      if (parenDepth === 0) {
        bodyStart = src.indexOf('{', i);
        break;
      }
    }
  }
  assert.ok(bodyStart >= 0, `未找到函数体 ${fnName}`);
  let depth = 0;
  let quote = '';
  let inLineComment = false;
  let inBlockComment = false;
  for (let i = bodyStart; i < src.length; i += 1) {
    const ch = src[i];
    const next = src[i + 1];
    if (inLineComment) {
      if (ch === '\n') inLineComment = false;
      continue;
    }
    if (inBlockComment) {
      if (ch === '*' && next === '/') {
        inBlockComment = false;
        i += 1;
      }
      continue;
    }
    if (quote) {
      if (ch === '\\') {
        i += 1;
        continue;
      }
      if (ch === quote) quote = '';
      continue;
    }
    if (ch === '/' && next === '/') {
      inLineComment = true;
      i += 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      inBlockComment = true;
      i += 1;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      quote = ch;
      continue;
    }
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return src.slice(start, i + 1);
    }
  }
  throw new Error(`函数 ${fnName} 未闭合`);
}

test('抛物线识别：四个标准开口方向精准规整、对称输出、不与圆弧/折线/标角冲突', () => {
  // 1. 开口向上（-π/2）、向下（+π/2）、向右（0）、向左（π）带微倾角和手抖
  const cases = [
    { name: '开口向上', ang: -Math.PI / 2 + 0.08, expectedDeg: -90 },
    { name: '开口向下', ang: Math.PI / 2 - 0.07, expectedDeg: 90 },
    { name: '开口向右', ang: 0.06, expectedDeg: 0 },
    { name: '开口向左', ang: Math.PI - 0.06, expectedDeg: 180 },
  ];
  for (const c of cases) {
    const pts = sampleHandParabola(320, 260, c.ang, 0.018, 82, 40, 1.3);
    const rec = engine.recognizeShape(pts);
    assert.ok(rec, `${c.name} 抛物线应被识别`);
    assert.equal(rec.kind, 'parabola', `${c.name} 应识别为 parabola，实际=${rec.kind}`);
    const deg = (rec.axisAngle * 180) / Math.PI;
    const diff = Math.abs((((deg - c.expectedDeg) + 540) % 360) - 180);
    assert.ok(diff < 1.5, `${c.name} 对称轴应吸附到 ${c.expectedDeg}°，实际=${deg.toFixed(2)}°`);
    // 扶正倾斜 4.6° 的 121px 高抛物线时，对称轴沿曲线重心对齐，顶点偏移约 ~9px 属合理贴合
    assert.ok(Math.hypot(rec.vertex.x - 320, rec.vertex.y - 260) < 11, `${c.name} 顶点定位误差应 < 11px`);
    assert.ok(Math.abs(rec.a - 0.018) < 0.002 && Math.abs(rec.uMax - 82) < 6, `${c.name} 开口曲率与宽度拟合应准确`);
    assert.ok(rec.anchors.some((a) => a.kind === 'vertex') && rec.anchors.some((a) => a.kind === 'focus'), '应包含顶点与焦点锚点');
  }

  // 无倾角正画抛物线顶点精度应 < 2px
  const uprightPts = sampleHandParabola(320, 260, -Math.PI / 2, 0.018, 82, 40, 0.8);
  const uprightRec = engine.recognizeShape(uprightPts);
  assert.equal(uprightRec?.kind, 'parabola');
  assert.ok(Math.hypot(uprightRec.vertex.x - 320, uprightRec.vertex.y - 260) < 2.5, '正向抛物线顶点误差应 < 2.5px');

  // 2. 尖角 V 形折线与对号 ✓ 不得误判为抛物线
  const sharpV = makeLinePoints(200, 140, 280, 280, 16, 0.4)
    .concat(makeLinePoints(280, 280, 360, 140, 16, 0.4).slice(1));
  const recV = engine.recognizeShape(sharpV);
  assert.notEqual(recV?.kind, 'parabola', `尖角 V 折线不得误判为抛物线，实际=${recV?.kind}`);

  // 3. 标准 90° 与 150° 圆弧仍识别为 arc
  for (const deg of [90, 150]) {
    const arcPts = [];
    for (let i = 0; i <= 32; i += 1) {
      const a = -0.3 + ((deg * Math.PI) / 180) * (i / 32);
      arcPts.push({ x: 260 + Math.cos(a) * 70, y: 240 + Math.sin(a) * 70 });
    }
    const recArc = engine.recognizeShape(arcPts);
    assert.equal(recArc?.kind, 'arc', `${deg}° 标准圆弧应保持为 arc，实际=${recArc?.kind}`);
  }

  // 4. 焦点与准线渲染 + 参数化手柄 + 序列化往返
  const parab = engine.buildDirectShape('parabola', { x: 200, y: 120 }, { x: 360, y: 260 });
  assert.ok(parab && parab.kind === 'parabola');
  const plainPaths = engine.buildShapeSubpaths(parab);
  assert.equal(plainPaths.length, 1);
  const withFD = engine.buildShapeSubpaths({ ...parab, showFocusDirectrix: true });
  assert.ok(withFD.length > plainPaths.length + 1, '开启焦点准线后应输出虚线准线与焦点菱形');

  const handles = engine.getParametricHandles(parab);
  assert.ok(handles.some((h) => h.id === 'vertex') && handles.some((h) => h.id === 'focus') && handles.some((h) => h.id === 'wing'));
  const movedFocus = engine.applyParametricHandleDrag(parab, 'focus', { x: parab.vertex.x, y: parab.vertex.y - 30 });
  assert.ok(Math.abs(1 / (4 * movedFocus.shape.a) - 30) < 0.5, '拖动焦点应精确更新焦距 p/2');

  const roundTrip = engine.deserializeParametricShape(engine.serializeParametricShape({ ...parab, showFocusDirectrix: true, dashed: true }));
  assert.equal(roundTrip?.kind, 'parabola');
  assert.equal(roundTrip?.showFocusDirectrix, true);
  assert.equal(roundTrip?.dashed, true);
  assert.ok(Math.abs(roundTrip.a - parab.a) < 1e-4 && Math.abs(roundTrip.uMax - parab.uMax) < 0.1);
});

test('双曲线创造性识别：左右/上下/45°反比例两笔背向合体、已规整首支合体、原点对齐与防括号误判', () => {
  // 1. 左右双支两笔自由笔迹合体
  const leftBr = sampleHandHyperbolaBranch(360, 260, 42, 48, 0, -1, 1.25, 32, 1.2);
  const rightBr = sampleHandHyperbolaBranch(360, 260, 42, 48, 0, 1, 1.25, 32, 1.2);
  const hypH = engine.recognizeMultiStroke([leftBr, rightBr]);
  assert.ok(hypH && hypH.kind === 'hyperbola', `左右背向双支应识别为双曲线，实际=${hypH?.kind}`);
  assert.ok(Math.abs(hypH.rotation) < 0.05, `左右双支倾角应吸附到 0，实际=${hypH.rotation}`);
  assert.ok(Math.abs(hypH.cx - 360) < 6 && Math.abs(hypH.cy - 260) < 6, '中心定位应准确');
  assert.ok(Math.abs(hypH.a - 42) < 6 && Math.abs(hypH.b - 48) < 10, `实虚半轴应接近 (42,48)，实际=(${hypH.a.toFixed(1)},${hypH.b.toFixed(1)})`);
  assert.equal(hypH.showAsymptotes, true, '双曲线默认应开启渐近线');

  // 2. 上下双支合体
  const topBr = sampleHandHyperbolaBranch(340, 280, 38, 44, Math.PI / 2, -1, 1.2, 30, 1.1);
  const botBr = sampleHandHyperbolaBranch(340, 280, 38, 44, Math.PI / 2, 1, 1.2, 30, 1.1);
  const hypV = engine.recognizeMultiStroke([topBr, botBr]);
  assert.ok(hypV && hypV.kind === 'hyperbola', '上下背向双支应识别为双曲线');
  assert.ok(Math.abs(Math.abs(hypV.rotation) - Math.PI / 2) < 0.05, '上下双支倾角应吸附到 ±90°');

  // 3. ±45° 反比例双曲线合体 + 自动吸附坐标系原点
  const q1Br = sampleHandHyperbolaBranch(405, 294, 48, 46, -Math.PI / 4, 1, 1.15, 30, 1.0);
  const q3Br = sampleHandHyperbolaBranch(405, 294, 48, 46, -Math.PI / 4, -1, 1.15, 30, 1.0);
  const hypDiag = engine.recognizeMultiStroke([q1Br, q3Br], {
    contextAxes: [{ origin: { x: 400, y: 300 } }],
  });
  assert.ok(hypDiag && hypDiag.kind === 'hyperbola', '45° 反比例双支应识别为双曲线');
  assert.equal(hypDiag.label, '反比例双曲线');
  assert.ok(Math.abs(hypDiag.a - hypDiag.b) < 1e-4, '近似等轴的 45° 反比例双曲线应自动规整为 a = b');
  assert.ok(Math.abs(hypDiag.cx - 400) < 0.1 && Math.abs(hypDiag.cy - 300) < 0.1, '中心靠近坐标系原点应自动对齐原点');

  // 4. 第一支已经停顿规整为抛物线，再画对面第二支自动合体为双曲线
  const firstParab = engine.recognizeShape(leftBr);
  assert.ok(firstParab && (firstParab.kind === 'parabola' || firstParab.kind === 'arc'));
  const mergedHyp = engine.detectHyperbolaFromExistingBranch(firstParab, rightBr);
  assert.ok(mergedHyp && mergedHyp.kind === 'hyperbola', '已规整的首支与对面第二支应能自动合体为双曲线');

  // 5. 对抗防误判：合抱圆括号 ( ) 绝不能误判成双曲线！
  const leftParen = [];
  const rightParen = [];
  for (let i = 0; i <= 24; i += 1) {
    const aL = (Math.PI * 0.65) + (Math.PI * 0.7 * i) / 24;
    const aR = (-Math.PI * 0.35) + (Math.PI * 0.7 * i) / 24;
    leftParen.push({ x: 320 + Math.cos(aL) * 70, y: 240 + Math.sin(aL) * 70 });
    rightParen.push({ x: 320 + Math.cos(aR) * 70, y: 240 + Math.sin(aR) * 70 });
  }
  assert.equal(engine.recognizeMultiStroke([leftParen, rightParen]), null, '合抱括号 ( ) 开口相向，绝不得误判为双曲线');

  // 6. 对抗防误判：两个尖折角 < > 绝不能误判为双曲线
  const lt = makeLinePoints(280, 180, 320, 240, 12, 0.3).concat(makeLinePoints(320, 240, 280, 300, 12, 0.3).slice(1));
  const gt = makeLinePoints(420, 180, 380, 240, 12, 0.3).concat(makeLinePoints(380, 240, 420, 300, 12, 0.3).slice(1));
  assert.equal(engine.recognizeMultiStroke([lt, gt]), null, '尖角折线 > < 不得误判为双曲线');

  // 7. 渐近线/焦点渲染、手柄拖拽（Shift 锁等轴）与序列化往返
  const subWithAsym = engine.buildShapeSubpaths(hypH);
  const subNoAsym = engine.buildShapeSubpaths({ ...hypH, showAsymptotes: false });
  assert.equal(subNoAsym.length, 2, '关闭渐近线与焦点时仅渲染两支曲线');
  assert.ok(subWithAsym.length > 2, '开启渐近线后应包含虚线渐近线段');
  const subWithFoci = engine.buildShapeSubpaths({ ...hypH, showAsymptotes: false, showFoci: true });
  assert.equal(subWithFoci.length, 4, '开启焦点后应包含 2 支曲线 + 2 焦点菱形');

  const shiftDrag = engine.applyParametricHandleDrag(hypH, 'vertexA', { x: hypH.cx + 60, y: hypH.cy }, { shiftKey: true });
  assert.ok(Math.abs(shiftDrag.shape.a - 60) < 0.5 && Math.abs(shiftDrag.shape.b - 60) < 0.5, 'Shift 拖顶点应锁等轴双曲线 a = b');

  const rtHyp = engine.deserializeParametricShape(engine.serializeParametricShape({ ...hypH, showFoci: true }));
  assert.equal(rtHyp?.kind, 'hyperbola');
  assert.equal(rtHyp?.showAsymptotes, true);
  assert.equal(rtHyp?.showFoci, true);
  assert.ok(Math.abs(rtHyp.a - hypH.a) < 0.1 && Math.abs(rtHyp.b - hypH.b) < 0.1);
});

test('对象靠近自动吸附：特征点重合、圆与直线/圆与圆相切、点落坐标轴与中心对齐参考线', () => {
  const axes = engine.recomputeAnchors({
    kind: 'axes',
    label: '直角坐标系',
    minX: 100,
    maxX: 500,
    minY: 100,
    maxY: 420,
    origin: { x: 300, y: 260 },
  });
  const parab = engine.recomputeAnchors({
    kind: 'parabola',
    label: '抛物线',
    vertex: { x: 200, y: 200 },
    axisAngle: -Math.PI / 2,
    a: 0.015,
    uMax: 60,
  });

  // 1. Layer 1: 抛物线顶点拖近坐标系原点（差 8px <= 12px）-> 精准吸附到原点
  const snapOrigin = engine.computeObjectSnap(parab, 94, 55, [{ id: 'ax', shape: axes }], { pointTol: 12 });
  assert.ok(snapOrigin && snapOrigin.tier === 'point', '应触发关键特征点吸附');
  assert.equal(snapOrigin.dx, 100, '顶点 x 应精确对齐到原点 300');
  assert.equal(snapOrigin.dy, 60, '顶点 y 应精确对齐到原点 260');
  assert.match(snapOrigin.label, /原点/);

  // 2. Layer 2a: 圆靠近水平直线 -> 精准相切
  const line = engine.recomputeAnchors({
    kind: 'line',
    label: '直线',
    start: { x: 100, y: 300 },
    end: { x: 500, y: 300 },
  });
  const circle = engine.recomputeAnchors({
    kind: 'circle',
    label: '圆形',
    cx: 260,
    cy: 200,
    rx: 40,
    ry: 40,
  });
  // 目标相切位置 cy = 260（即 dy = 60）；测试 rawDy = 54（圆底距直线 6px，圆心和四象限点先避开线段端点）
  const snapTanCL = engine.computeObjectSnap(circle, 0, 54, [{ id: 'l1', shape: line }], { pointTol: 12, tangentTol: 10, curveTol: 9 });
  assert.ok(snapTanCL && snapTanCL.tier === 'tangent', `圆靠近直线应触发相切吸附，实际=${snapTanCL?.tier}`);
  assert.ok(Math.abs(snapTanCL.dy - 60) < 0.2, `圆心 y 应停在 260 实现精准相切，实际 dy=${snapTanCL.dy}`);

  // 3. Layer 2b: 圆靠近另一圆 -> 精准外切与内切
  const fixedCircle = engine.recomputeAnchors({
    kind: 'circle',
    label: '圆形',
    cx: 400,
    cy: 200,
    rx: 60,
    ry: 60,
  });
  // 两圆半径 40 + 60 = 100，当前圆心距 140，右移 35px 后圆心距 105（距外切差 5px）
  const snapExt = engine.computeObjectSnap(circle, 35, 0, [{ id: 'c2', shape: fixedCircle }], { pointTol: 12, tangentTol: 10 });
  assert.ok(snapExt && snapExt.tier === 'tangent' && snapExt.label.includes('外切'), `两圆靠近应触发外切，实际=${snapExt?.label}`);
  assert.ok(Math.abs(snapExt.dx - 40) < 0.2, '外切后两圆心距应恰好等于 r1+r2=100');

  // 内切：|60 - 40| = 20，将小圆拖到距大圆心 26px 处（dx = 114，沿 x 轴左侧）
  const snapInt = engine.computeObjectSnap(circle, 114, 0, [{ id: 'c2', shape: fixedCircle }], { pointTol: 12, tangentTol: 10 });
  assert.ok(snapInt && snapInt.tier === 'tangent' && snapInt.label.includes('内切'), `小圆进入大圆近内切位应触发内切，实际=${snapInt?.label}`);
  assert.ok(Math.abs(snapInt.dx - 120) < 0.2, '内切后两圆心距应恰好等于 |r2-r1|=20');

  // 4. Layer 3: 两圆水平中心对齐参考线（相距较远但 y 差 4px）
  const farCircle = engine.recomputeAnchors({
    kind: 'circle',
    label: '圆形',
    cx: 620,
    cy: 204,
    rx: 30,
    ry: 30,
  });
  const snapAlign = engine.computeObjectSnap(circle, 0, 0, [{ id: 'cf', shape: farCircle }], { pointTol: 12, tangentTol: 10, curveTol: 9, alignTol: 7 });
  assert.ok(snapAlign && snapAlign.tier === 'align', '中心水平对齐应返回 align 参考线');
  assert.equal(snapAlign.dy, 4);
  assert.equal(snapAlign.guides.length, 1);
  assert.equal(snapAlign.guides[0].axis, 'y');
});

test('滞回拉脱手感：吸住稳不抖、拉过阈值顺滑脱开、不鬼畜回吸、已贴合起步易挪开、Alt 跳过', () => {
  const axes = engine.recomputeAnchors({
    kind: 'axes',
    label: '直角坐标系',
    minX: 100,
    maxX: 500,
    minY: 100,
    maxY: 420,
    origin: { x: 300, y: 260 },
  });
  const circle = engine.recomputeAnchors({
    kind: 'circle',
    label: '圆形',
    cx: 200,
    cy: 260,
    rx: 36,
    ry: 36,
  });
  const targets = [{ id: 'ax', shape: axes }];
  const opts = { pointTol: 12, tangentTol: 10, curveTol: 9, alignTol: 7, releaseTol: 22, initialReleaseTol: 14 };

  // 1. 拖到距原点 9px（dx=91）-> 进入吸附，精准锁在 dx=100
  let st = null;
  let r = engine.resolveSnapWithHysteresis(st, 91, 0, circle, targets, opts);
  st = r.nextState;
  assert.equal(r.snapped, true);
  assert.equal(r.dx, 100);

  // 2. 继续右拖至 dx=117（偏离锁定点 17px <= 22px）-> 稳稳保持吸住不掉
  r = engine.resolveSnapWithHysteresis(st, 117, 0, circle, targets, opts);
  st = r.nextState;
  assert.equal(r.snapped, true, '17px 仍在 22px 滞回缓冲带内，应保持稳固吸附');
  assert.equal(r.dx, 100);

  // 3. 继续用力斜向拖至 (dx=125, dy=20)（偏离原点 > 22px 且离开 X 轴）-> 瞬间顺滑拉脱
  r = engine.resolveSnapWithHysteresis(st, 125, 20, circle, targets, opts);
  st = r.nextState;
  assert.equal(r.snapped, false, '超过 22px 释放阈值并离开轴线应立即顺滑拉脱');
  assert.equal(r.dx, 125);
  assert.equal(r.dy, 20);

  // 4. 刚拉脱后轻微抖回 (dx=108, dy=9)（仍在原点防抖冷却内）-> 绝不鬼畜回吸原点
  r = engine.resolveSnapWithHysteresis(st, 108, 9, circle, targets, opts);
  st = r.nextState;
  assert.notEqual(r.snap?.key, 'pt:ax:0:0', '拉脱冷却期间不得在边界抖动回吸回原点');

  // 5. 拖远超过 1.15 * 22 = 25.3px（dx=132, dy=28）清除冷却，再拖回 (dx=106, dy=3) -> 可再次正常吸住原点
  r = engine.resolveSnapWithHysteresis(st, 132, 28, circle, targets, opts);
  st = r.nextState;
  r = engine.resolveSnapWithHysteresis(st, 106, 3, circle, targets, opts);
  assert.equal(r.snapped, true, '远离释放圈后再靠近应可重新吸附');
  assert.equal(r.dx, 100);
  assert.equal(r.dy, 0);

  // 5b. 滑轨测试：沿 X 轴远离原点（同时避开圆左缘与 Y 轴相切区）至 (dx=160, dy=2)，自然过渡到 X 轴滑轨，切向丝滑不卡死
  r = engine.resolveSnapWithHysteresis(r.nextState, 160, 2, circle, targets, opts);
  assert.equal(r.snapped, true);
  assert.equal(r.snap.tier, 'curve', '沿 X 轴拉离原点后应自然过渡到 X 轴滑轨');
  assert.equal(r.dx, 160, '沿轴滑行时切向位移必须完全自由丝滑');
  assert.equal(r.dy, 0);
  // 继续沿 X 轴滑到 dx=178 仍丝滑跟手不卡顿
  r = engine.resolveSnapWithHysteresis(r.nextState, 178, 3, circle, targets, opts);
  assert.equal(r.snapped, true);
  assert.equal(r.dx, 178);
  assert.equal(r.dy, 0);
  // 向上拉至 dy=-31（圆半径 36，圆底距 X 轴仅 5px）-> 自然过渡到「切于坐标轴」吸附 (dy=-36)
  r = engine.resolveSnapWithHysteresis(r.nextState, 178, -31, circle, targets, opts);
  assert.equal(r.snapped, true);
  assert.equal(r.snap.tier, 'tangent', '圆底贴近 X 轴时应自然过渡到相切吸附');
  assert.ok(Math.abs(r.dy - (-36)) < 0.2);
  // 再继续向上拉至 dy=-64（超过释放圈且远离轴与切线区）-> 彻底脱轨自由移动
  r = engine.resolveSnapWithHysteresis(r.nextState, 178, -64, circle, targets, opts);
  assert.equal(r.snapped, false, '继续拉离相切区超过释放阈值应彻底脱轨');
  assert.equal(r.dy, -64);

  // 6. 已贴合对象再次拖动：起步用更轻的 initialReleaseTol=14px，轻拉 (16, 12) 立刻轻松挪走
  const alreadyAtOrigin = engine.recomputeAnchors({ kind: 'circle', cx: 300, cy: 260, rx: 36, ry: 36 });
  let st2 = null;
  let r2 = engine.resolveSnapWithHysteresis(st2, 2, 0, alreadyAtOrigin, targets, { ...opts, isInitialMove: true });
  st2 = r2.nextState;
  assert.equal(r2.snapped, true);
  r2 = engine.resolveSnapWithHysteresis(st2, 16, 12, alreadyAtOrigin, targets, opts);
  assert.equal(r2.snapped, false, '原本已贴合的对象再次拖动时，轻拉即可轻松脱磁挪开');
  assert.equal(r2.dx, 16);
  assert.equal(r2.dy, 12);

  // 7. 按住 Alt 键：完全跳过吸附
  const rAlt = engine.resolveSnapWithHysteresis(null, 95, 2, circle, targets, { ...opts, altKey: true });
  assert.equal(rAlt.snapped, false);
  assert.equal(rAlt.dx, 95);
  assert.equal(rAlt.dy, 2);

  // 8. 参数化手柄单点滞回吸附（原点锁住 -> 沿 X 轴滑行 -> 斜向拉脱）
  let hst = null;
  let hr = engine.resolvePointSnapWithHysteresis(hst, { x: 306, y: 264 }, targets, { pointTol: 12, releaseTol: 21 });
  hst = hr.nextState;
  assert.equal(hr.snapped, true);
  assert.deepEqual(hr.pt, { x: 300, y: 260 });
  hr = engine.resolvePointSnapWithHysteresis(hst, { x: 326, y: 260 }, targets, { pointTol: 12, releaseTol: 21 });
  hst = hr.nextState;
  assert.equal(hr.snapped, true);
  assert.equal(hr.snap.tier, 'curve', '手柄沿 X 轴离开原点后应平滑过渡到 X 轴滑轨');
  assert.deepEqual(hr.pt, { x: 326, y: 260 });
  hr = engine.resolvePointSnapWithHysteresis(hst, { x: 326, y: 288 }, targets, { pointTol: 12, releaseTol: 21 });
  assert.equal(hr.snapped, false, '手柄拉离坐标轴超过释放阈值应彻底脱开');
  assert.deepEqual(hr.pt, { x: 326, y: 288 });
});

test('端到端集成：whiteboard.js 拖动对象靠近自动吸附、继续拖动拉脱以及 UI 面板/胶囊完整接线', () => {
  // 1. UI 与源码契约核验
  assert.ok(wbHtml.includes('data-shape="parabola"'), '快速图形面板应包含抛物线模板按钮');
  assert.ok(wbHtml.includes('data-shape="hyperbola"'), '快速图形面板应包含双曲线模板按钮');
  assert.ok(wbHtml.includes('data-snap-action="focus-directrix"'), '右键胶囊应包含焦点准线切换按钮');
  assert.ok(wbHtml.includes('data-snap-action="asymptotes"'), '右键胶囊应包含渐近线切换按钮');
  assert.ok(wbHtml.includes('对象磁吸'), '智能辅助开关应升级为「对象磁吸」');
  assert.match(wbJs, /resolveSnapWithHysteresis/);
  assert.match(wbJs, /resolvePointSnapWithHysteresis/);
  assert.match(wbJs, /detectHyperbolaFromExistingBranch/);
  assert.match(wbCss, /\.wb-shape-grid\.is-nine\s*\{[\s\S]*repeat\(6,/);

  // 2. 在隔离 js-draw 沙盒中实测 beginShapeDrag -> updateShapeDrag(吸附 + 拉脱) -> finishShapeDrag
  const mkEl = () => ({
    style: {},
    hidden: false,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 1200, height: 800 }),
    getContext: () => ({}),
    setAttribute: () => {},
    addEventListener: () => {},
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
    appendChild() {},
    replaceChildren() {},
    querySelector() { return null; },
    querySelectorAll() { return []; },
  });
  const jdSandbox = {
    addEventListener: () => {},
    removeEventListener: () => {},
    document: { createElement: mkEl, createElementNS: mkEl, head: { appendChild: () => {} }, body: mkEl(), addEventListener: () => {}, querySelector: () => null, querySelectorAll: () => [], readyState: 'complete' },
    navigator: { userAgent: 'node', languages: ['zh-CN'] },
    performance: { now: () => Date.now() },
    NodeList: Array,
    HTMLElement() {},
    console, Math, Number, Array, Object, String, Boolean, Set, Map, WeakMap, RegExp, Error, Promise, Date, JSON,
    Float32Array, Uint8Array, Int32Array, isFinite, isNaN, parseFloat, parseInt,
    setTimeout, clearTimeout, requestAnimationFrame: (fn) => setTimeout(fn, 16), cancelAnimationFrame: clearTimeout,
  };
  jdSandbox.globalThis = jdSandbox;
  jdSandbox.window = jdSandbox;
  jdSandbox.self = jdSandbox;
  vm.runInNewContext(jsdrawSrc, jdSandbox);
  const jd = jdSandbox.jsdraw;
  const vp = new jd.Viewport(() => {});
  vp.updateScreenSize(jd.Vec2.of(1200, 800));

  const liveElems = [];
  const fakeParent = {
    remove: () => {},
    addLeaf: () => {},
    onElementChanged: () => {},
  };
  const editor = {
    viewport: vp,
    image: {
      getAllElements: () => liveElems.slice(),
      addComponentDirectly: (el) => { if (!liveElems.includes(el)) liveElems.push(el); },
      removeElementDirectly: (el) => { const idx = liveElems.indexOf(el); if (idx >= 0) liveElems.splice(idx, 1); },
      findParent: (el) => (liveElems.includes(el) ? fakeParent : null),
      onDestroyElement: () => {},
    },
    dispatch: (cmd) => {
      if (cmd && cmd.element && cmd.transform && typeof cmd.element.applyTransformation === 'function') {
        cmd.element.applyTransformation(cmd.transform);
      } else if (cmd && typeof cmd.apply === 'function') {
        cmd.apply(editor);
      }
    },
    clearWetInk: () => {},
    queueRerender: () => Promise.resolve(),
    display: { getWetInkRenderer: () => null },
  };

  const state = {
    editor,
    activeTool: 'pen-0',
    penConfigs: [{ snapAnchors: true, thickness: 3, dashed: false }],
    keyHold: { shift: false, alt: false },
    shapeAnchorMap: new Map(),
    snappedShapeMap: new Map(),
    lastSnappedEntry: null,
    armedShapeMoveEntry: null,
    objectSnapFeedback: null,
    suppressContextMenuUntil: 0,
    shapeDrag: { active: false },
  };

  const helperNames = [
    'snapshotElementBBox',
    'translateShapeGeometry',
    'syncSnappedEntryGeometry',
    'isObjectMagnetSnapEnabled',
    'collectMagneticSnapTargets',
    'setObjectSnapFeedback',
    'getCanvasHitPointFromClient',
    'translateSnappedEntryBy',
    'renderShapeDragWetInk',
    'resetShapeDragState',
    'restoreDetachedDragElement',
    'cancelShapeDrag',
    'beginShapeDrag',
    'updateShapeDrag',
    'finishShapeDrag',
  ];
  const helperSrc = helperNames.map((n) => functionSource(wbJs, n)).join('\n');
  const ctx = {
    state,
    els: { canvasHost: mkEl(), canvasStage: mkEl(), snapPill: mkEl() },
    window: { jsdraw: jd, WhiteboardInkEngine: engine },
    performance: { now: () => Date.now() },
    hideSnapPill: () => {},
    hideAxesPrompt: () => {},
    setShapeMoveHover: () => {},
    clearArmedShapeMove: () => {},
    armShapeForMove: () => {},
    ensureLaserLoop: () => {},
    triggerFxRipple: () => {},
    schedulePerpendicularAxesCheck: () => {},
    attachParametricMetadata: () => {},
    Math, Number, Array, Set, Map, Date, Infinity, Boolean, Promise,
  };
  vm.runInNewContext(helperSrc, ctx);

  const axesShape = engine.recomputeAnchors({ kind: 'axes', label: '直角坐标系', minX: 160, maxX: 540, minY: 120, maxY: 420, origin: { x: 350, y: 270 } });
  const axesEl = engine.buildJsDrawStrokeFromSubpaths(jd, vp, engine.buildShapeSubpaths(axesShape), { color: jd.Color4.black, widthCanvas: 2, isScreenSpace: false });
  liveElems.push(axesEl);
  state.snappedShapeMap.set(axesEl.getId(), { element: axesEl, shapeScreen: axesShape, lastBBox: ctx.snapshotElementBBox(axesEl) });

  const parabShape = engine.recomputeAnchors({ kind: 'parabola', label: '抛物线', vertex: { x: 220, y: 270 }, axisAngle: -Math.PI / 2, a: 0.014, uMax: 65 });
  const parabEl = engine.buildJsDrawStrokeFromSubpaths(jd, vp, engine.buildShapeSubpaths(parabShape), { color: jd.Color4.black, widthCanvas: 2, isScreenSpace: false });
  liveElems.push(parabEl);
  const parabEntry = { element: parabEl, shapeScreen: parabShape, lastBBox: ctx.snapshotElementBBox(parabEl) };
  state.snappedShapeMap.set(parabEl.getId(), parabEntry);

  // 把抛物线从 x=220 拖向坐标系原点 x=350（需右移 130px）；拖到 +122px（距原点 8px）应自动吸到 +130px！
  ctx.beginShapeDrag({ pointerId: 1, clientX: 220, clientY: 270 }, parabEntry, { mode: 'right' });
  ctx.updateShapeDrag({ pointerId: 1, clientX: 342, clientY: 270 });
  assert.equal(state.shapeDrag.dxCanvas, 130, '拖近坐标系原点 8px 内应自动吸附对齐原点');
  assert.ok(state.objectSnapFeedback && state.objectSnapFeedback.label.includes('原点'), '应输出松翠吸附反馈微标签');

  // 松手提交：抛物线顶点精确落在原点 (350, 270)
  ctx.finishShapeDrag({ pointerId: 1, clientX: 342, clientY: 270 });
  assert.ok(Math.abs(parabEntry.shapeScreen.vertex.x - 350) < 0.5 && Math.abs(parabEntry.shapeScreen.vertex.y - 270) < 0.5);
  assert.equal(state.objectSnapFeedback, null, '松手后应清理吸附视觉反馈');

  // 再次拖动已吸住的抛物线往右拖 45px：顺滑拉脱并落在新位置 (395, 270)
  ctx.beginShapeDrag({ pointerId: 2, clientX: 350, clientY: 270 }, parabEntry, { mode: 'right' });
  ctx.updateShapeDrag({ pointerId: 2, clientX: 395, clientY: 270 });
  assert.equal(state.shapeDrag.dxCanvas, 45, '吸附后再次用力拖动应顺利拉脱挪开');
  ctx.finishShapeDrag({ pointerId: 2, clientX: 395, clientY: 270 });
  assert.ok(Math.abs(parabEntry.shapeScreen.vertex.x - 395) < 0.5, '拉脱后应停在用户拖动的新位置');
});
