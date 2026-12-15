"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { describe, it } = require("node:test");

const engine = require("./whiteboard/whiteboard-ink-engine.js");

function makeLinePoints(x0, y0, x1, y1, steps = 28, jitter = 1.6) {
  const pts = [];
  for (let i = 0; i <= steps; i += 1) {
    const t = i / steps;
    const wave = Math.sin(i * 1.3) * jitter;
    pts.push({
      x: x0 + (x1 - x0) * t + wave * 0.4,
      y: y0 + (y1 - y0) * t + wave,
    });
  }
  return pts;
}

function makeEllipsePoints(cx, cy, rx, ry, rotDeg = 0, { steps = 72, overshoot = 0.08, jitter = 1.4, holdTail = 6 } = {}) {
  const rad = (rotDeg * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  const pts = [];
  const totalAng = Math.PI * 2 * (1 + overshoot);
  for (let i = 0; i <= steps; i += 1) {
    const t = (i / steps) * totalAng;
    const lx = Math.cos(t) * rx + Math.sin(i * 1.7) * jitter;
    const ly = Math.sin(t) * ry + Math.cos(i * 1.1) * jitter;
    pts.push({
      x: cx + lx * c - ly * s,
      y: cy + lx * s + ly * c,
    });
  }
  const last = pts[pts.length - 1];
  for (let i = 0; i < holdTail; i += 1) {
    pts.push({ x: last.x + (i % 2 ? 0.8 : -0.6), y: last.y + (i % 2 ? -0.5 : 0.7) });
  }
  return pts;
}

function makePolygonPoints(vertices, { stepsPerEdge = 16, jitter = 1.2, startMidEdge = false } = {}) {
  const pts = [];
  const n = vertices.length;
  const segs = [];
  for (let i = 0; i < n; i += 1) {
    segs.push([vertices[i], vertices[(i + 1) % n]]);
  }
  if (startMidEdge) {
    const [a, b] = segs[0];
    const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    segs.shift();
    segs.unshift([mid, b]);
    segs.push([a, mid]);
  }
  for (const [a, b] of segs) {
    for (let i = 0; i < stepsPerEdge; i += 1) {
      const t = i / stepsPerEdge;
      pts.push({
        x: a.x + (b.x - a.x) * t + Math.sin((i + 1) * 1.9) * jitter,
        y: a.y + (b.y - a.y) * t + Math.cos((i + 1) * 1.5) * jitter,
      });
    }
  }
  pts.push({ ...pts[0] });
  return pts;
}

function makeScribblePoints(cx, cy, width, height, sweeps = 5, angleDeg = 0) {
  const rad = (angleDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const pts = [];
  for (let s = 0; s < sweeps; s += 1) {
    const x0 = s % 2 === 0 ? -width / 2 : width / 2;
    const x1 = -x0;
    const y0 = -height / 2 + (height * s) / Math.max(1, sweeps - 1);
    const y1 = -height / 2 + (height * Math.min(sweeps - 1, s + 0.6)) / Math.max(1, sweeps - 1);
    for (let k = 0; k < 8; k += 1) {
      const t = k / 8;
      const lx = x0 + (x1 - x0) * t;
      const ly = y0 + (y1 - y0) * t;
      pts.push({
        x: cx + lx * cos - ly * sin,
        y: cy + lx * sin + ly * cos,
      });
    }
  }
  return pts;
}

describe("题有据白板智能几何与 OneNote 手势引擎单测", () => {
  it("1. 停顿规整：直线识别 + 水平/竖直吸附 + 微小笔迹不误触", () => {
    const horiz = makeLinePoints(100, 200, 320, 208, 30, 1.5);
    const resH = engine.recognizeShape(horiz);
    assert.ok(resH, "应识别为直线");
    assert.equal(resH.kind, "line");
    assert.ok(Math.abs(resH.start.y - resH.end.y) < 1e-3, "接近水平的直线应精确吸平");

    const vert = makeLinePoints(200, 100, 206, 310, 30, 1.4);
    const resV = engine.recognizeShape(vert);
    assert.ok(resV);
    assert.equal(resV.kind, "line");
    assert.ok(Math.abs(resV.start.x - resV.end.x) < 1e-3, "接近竖直的直线应精确吸直");

    const tiny = makeLinePoints(10, 10, 22, 14, 6, 0.3);
    assert.equal(engine.recognizeShape(tiny), null, "小于 28px 的短笔画不应被误规整");
  });

  it("2. 停顿规整：一笔画箭头识别", () => {
    const shaft = makeLinePoints(80, 180, 280, 180, 24, 1.0);
    const barb = makeLinePoints(280, 180, 252, 162, 8, 0.4).slice(1);
    const res = engine.recognizeShape(shaft.concat(barb));
    assert.ok(res, "应识别为一笔画箭头");
    assert.equal(res.kind, "arrow");
    assert.ok(res.end.x > 270 && res.start.x < 90);
  });

  it("3. 停顿规整：精准区分正圆与椭圆（含倾斜椭圆），放过小字母 o", () => {
    const circlePts = makeEllipsePoints(300, 260, 72, 68, 0, { overshoot: 0.1, jitter: 1.5 });
    const resC = engine.recognizeShape(circlePts);
    assert.ok(resC, "近似正圆应识别成功");
    assert.equal(resC.kind, "circle");
    assert.ok(Math.abs(resC.rx - resC.ry) < 1e-6, "正圆长短轴应完全相等");
    assert.ok(Math.abs(resC.rx - 70) < 6);

    const flatEllipsePts = makeEllipsePoints(300, 260, 110, 44, 3, { overshoot: 0.08, jitter: 1.4 });
    const resE = engine.recognizeShape(flatEllipsePts);
    assert.ok(resE, "偏扁椭圆应识别成功");
    assert.equal(resE.kind, "ellipse");
    assert.ok(resE.rx > resE.ry * 1.8, "应保留椭圆扁率而不是强行压成正圆");
    assert.ok(Math.abs(resE.rotation) < 1e-3, "接近水平的椭圆应自动吸平");

    const tiltedEllipsePts = makeEllipsePoints(300, 260, 105, 48, 32, { overshoot: 0.06, jitter: 1.2 });
    const resT = engine.recognizeShape(tiltedEllipsePts);
    assert.ok(resT && resT.kind === "ellipse");
    const deg = Math.abs((resT.rotation * 180) / Math.PI);
    assert.ok(deg > 20 && deg < 44, `倾斜椭圆应保留倾角，实际=${deg.toFixed(1)}°`);

    const tinyO = makeEllipsePoints(100, 100, 8, 8, 0, { steps: 24, jitter: 0.3 });
    assert.equal(engine.recognizeShape(tinyO), null, "手写小字母 o 不应被规整");

    // 真实手绘带起止尖角交叉超画、略偏扁底的圆（贴近真实鼠标/数位笔手绘）
    const realSloppyCircle = [];
    // 起笔尖角尾巴
    realSloppyCircle.push({ x: 300, y: 155 }, { x: 294, y: 175 });
    for (let i = 0; i <= 48; i += 1) {
      const a = -Math.PI / 2 + (i / 48) * Math.PI * 2;
      const rx = 86 + (Math.sin(a) > 0.3 ? -6 : 0);
      const ry = 80 + (Math.sin(a) > 0.5 ? -8 : 0);
      realSloppyCircle.push({
        x: 300 + Math.cos(a) * rx + Math.sin(i * 1.1) * 3.5,
        y: 260 + Math.sin(a) * ry + Math.cos(i * 0.9) * 3.5,
      });
    }
    // 收笔超画交叉出头
    realSloppyCircle.push({ x: 312, y: 168 }, { x: 325, y: 182 });
    const resReal = engine.recognizeShape(realSloppyCircle);
    assert.ok(resReal, "带起止尖角和底边微扁的真实手绘圆也应可靠识别");
    assert.ok(resReal.kind === "circle" || resReal.kind === "ellipse", `应识别为圆或椭圆，实际=${resReal.kind}`);
  });

  it("4. 停顿规整：三角形识别（含边中起笔、直角吸附与等边吸附）", () => {
    // 从底边中点起笔的普通三角形
    const triPts = makePolygonPoints(
      [{ x: 120, y: 260 }, { x: 300, y: 260 }, { x: 180, y: 110 }],
      { startMidEdge: true, jitter: 1.3 },
    );
    const resTri = engine.recognizeShape(triPts);
    assert.ok(resTri, "应识别为三角形");
    assert.equal(resTri.kind, "triangle");
    assert.equal(resTri.vertices.length, 3);

    // 接近直角的三角形（~88°）-> 自动吸成精确 90°
    const rightPts = makePolygonPoints(
      [{ x: 120, y: 280 }, { x: 290, y: 280 }, { x: 125, y: 120 }],
      { jitter: 1.0 },
    );
    const resRight = engine.recognizeShape(rightPts);
    assert.ok(resRight && resRight.kind === "triangle");
    assert.equal(resRight.label, "直角三角形");
    // 验证确实存在精确 90° 内角
    const v = resRight.vertices;
    const angles = [0, 1, 2].map((i) => {
      const p = v[(i + 2) % 3];
      const c = v[i];
      const n = v[(i + 1) % 3];
      const dot = (p.x - c.x) * (n.x - c.x) + (p.y - c.y) * (n.y - c.y);
      const m = Math.hypot(p.x - c.x, p.y - c.y) * Math.hypot(n.x - c.x, n.y - c.y);
      return (Math.acos(Math.max(-1, Math.min(1, dot / m))) * 180) / Math.PI;
    });
    assert.ok(angles.some((a) => Math.abs(a - 90) < 0.6), `应吸附成 90°，实际内角=${angles.map((a) => a.toFixed(1))}`);
  });

  it("5. 停顿规整：矩形、正方形、平行四边形与梯形识别", () => {
    const rectPts = makePolygonPoints(
      [{ x: 100, y: 100 }, { x: 280, y: 102 }, { x: 279, y: 210 }, { x: 99, y: 208 }],
      { jitter: 1.2 },
    );
    const resRect = engine.recognizeShape(rectPts);
    assert.ok(resRect && resRect.kind === "rect");
    assert.equal(resRect.label, "矩形");

    const paraPts = makePolygonPoints(
      [{ x: 140, y: 100 }, { x: 300, y: 100 }, { x: 250, y: 220 }, { x: 90, y: 220 }],
      { jitter: 1.1 },
    );
    const resPara = engine.recognizeShape(paraPts);
    assert.ok(resPara && resPara.kind === "parallelogram");

    const trapPts = makePolygonPoints(
      [{ x: 150, y: 100 }, { x: 250, y: 100 }, { x: 310, y: 220 }, { x: 90, y: 220 }],
      { jitter: 1.0 },
    );
    const resTrap = engine.recognizeShape(trapPts);
    assert.ok(resTrap && resTrap.kind === "trapezoid");
  });

  it("6. 停顿规整：非闭合圆弧与规整后橡皮筋微调", () => {
    const arcPts = [];
    for (let i = 0; i <= 28; i += 1) {
      const a = (-Math.PI * 0.2) + (Math.PI * 0.72 * i) / 28;
      arcPts.push({ x: 220 + Math.cos(a) * 90, y: 220 + Math.sin(a) * 90 });
    }
    const resArc = engine.recognizeShape(arcPts);
    assert.ok(resArc && resArc.kind === "arc");

    // 橡皮筋微调直线（Shift 锁 15°）与圆形缩放
    const line = { kind: "line", start: { x: 100, y: 100 }, end: { x: 200, y: 100 } };
    const adjLine = engine.adjustShapeWithPointer(line, { x: 200, y: 100 }, { x: 200, y: 196 }, { shiftHeld: true });
    const deg = (Math.atan2(adjLine.end.y - adjLine.start.y, adjLine.end.x - adjLine.start.x) * 180) / Math.PI;
    assert.ok(Math.abs(deg - 45) < 0.2, `Shift 微调直线应吸附到 45°，实际=${deg}`);

    const circle = { kind: "circle", cx: 200, cy: 200, rx: 50, ry: 50, rotation: 0 };
    const adjCircle = engine.adjustShapeWithPointer(circle, { x: 250, y: 200 }, { x: 310, y: 200 });
    assert.ok(Math.abs(adjCircle.rx - 110) < 0.5, "圆拖拽微调应实时缩放半径");
  });

  it("7. OneNote 乱划擦除：支持左右/上下/斜向涂抹，且绝不误删字母 Z/W/M 与波浪线", () => {
    const horizScribble = makeScribblePoints(240, 200, 90, 36, 5, 0);
    assert.equal(engine.detectScratchEraseGesture(horizScribble, { durationMs: 650 }).detected, true, "左右乱划应触发擦除");

    const vertScribble = makeScribblePoints(240, 200, 80, 34, 5, 90);
    assert.equal(engine.detectScratchEraseGesture(vertScribble, { durationMs: 650 }).detected, true, "上下乱划应触发擦除");

    const diagScribble = makeScribblePoints(240, 200, 95, 38, 5, 42);
    assert.equal(engine.detectScratchEraseGesture(diagScribble, { durationMs: 650 }).detected, true, "斜向乱划应触发擦除");

    // 字母 Z（仅 2 次折返）
    const letterZ = [
      ...makeLinePoints(100, 100, 160, 100, 8, 0.4),
      ...makeLinePoints(160, 100, 100, 160, 10, 0.4).slice(1),
      ...makeLinePoints(100, 160, 162, 160, 8, 0.4).slice(1),
    ];
    assert.equal(engine.detectScratchEraseGesture(letterZ, { durationMs: 500 }).detected, false, "字母 Z 不应触发擦除");

    // 字母 W（3 次折返但单向推进、密度低）
    const letterW = [
      ...makeLinePoints(100, 100, 118, 160, 8, 0.3),
      ...makeLinePoints(118, 160, 134, 110, 8, 0.3).slice(1),
      ...makeLinePoints(134, 110, 150, 160, 8, 0.3).slice(1),
      ...makeLinePoints(150, 160, 168, 100, 8, 0.3).slice(1),
    ];
    assert.equal(engine.detectScratchEraseGesture(letterW, { durationMs: 500 }).detected, false, "字母 W 不应触发擦除");

    // 长波浪下划线 ~~~~~~
    const wave = [];
    for (let i = 0; i <= 60; i += 1) {
      wave.push({ x: 80 + i * 5.5, y: 200 + Math.sin(i * 0.9) * 8 });
    }
    assert.equal(engine.detectScratchEraseGesture(wave, { durationMs: 700 }).detected, false, "波浪下划线不应触发擦除");
  });

  it("8. 虚线分段、3D 半虚线椭圆、坐标系、磁吸与数学直尺投影", () => {
    const dashes = engine.dashPolyline([{ x: 0, y: 0 }, { x: 100, y: 0 }], 12, 8);
    assert.equal(dashes.length, 5, "100px 线段按 12/8 切分应生成 5 段虚线");

    const ell3d = { kind: "ellipse", cx: 200, cy: 200, rx: 80, ry: 30, rotation: 0, dashedBackHalf: true };
    const parts3d = engine.buildShapeSubpaths(ell3d, { dashLen: 12, gapLen: 8 });
    assert.ok(parts3d.length > 5, "3D 半虚线椭圆应包含实线前半弧 + 多段虚线后半弧");
    assert.ok(parts3d[0].points.length >= 20, "第一段应为连续实线前半弧");

    const axes = engine.buildDirectShape("axes", { x: 100, y: 100 }, { x: 340, y: 300 });
    assert.equal(axes.kind, "axes");
    const axesParts = engine.buildShapeSubpaths(axes);
    assert.ok(axesParts.length >= 6, "坐标系应包含坐标轴、箭头与刻度");

    const anchorHit = engine.findNearestAnchor({ x: 105, y: 103 }, [{ x: 100, y: 100, kind: "vertex" }], 14);
    assert.ok(anchorHit && anchorHit.x === 100 && anchorHit.y === 100);
    assert.equal(engine.findNearestAnchor({ x: 140, y: 140 }, [{ x: 100, y: 100 }], 14), null);

    assert.equal(engine.snapRulerAngleDeg(43.2, 4), 45);
    const ruler = { visible: true, cx: 400, cy: 300, angleDeg: 0, length: 480, height: 58 };
    const edgeProj = engine.projectPointOntoRulerEdge({ x: 420, y: 266 }, ruler, { snapBandPx: 30 });
    assert.ok(edgeProj && edgeProj.edge === "top" && Math.abs(edgeProj.x - 420) < 1e-3);
    // 锁边模式：手偏离到直尺下方 100px 依然严格投影回上边
    const lockedProj = engine.projectPointOntoRulerEdge({ x: 520, y: 400 }, ruler, { forceEdge: "top", paddingPx: 28 });
    assert.ok(lockedProj && lockedProj.edge === "top" && Math.abs(lockedProj.y - edgeProj.y) < 1e-3);
    assert.equal(engine.projectPointOntoRulerEdge({ x: 420, y: 180 }, ruler, { snapBandPx: 30 }), null);
  });

  it("9. 前端页面、单一来源几何引擎与后端静态路由完整接线校验", () => {
    const html = fs.readFileSync(path.join(__dirname, "whiteboard", "index.html"), "utf8");
    const wbJs = fs.readFileSync(path.join(__dirname, "whiteboard", "whiteboard.js"), "utf8");
    const urlsPy = fs.readFileSync(path.join(__dirname, "..", "backend", "qb_server", "urls.py"), "utf8");

    const engineTagIdx = html.indexOf('src="/whiteboard-ink-engine.js');
    const wbTagIdx = html.indexOf('src="/whiteboard.js');
    assert.ok(engineTagIdx > 0 && wbTagIdx > engineTagIdx, "whiteboard/index.html 必须在 whiteboard.js 之前加载 /whiteboard-ink-engine.js");
    assert.ok(!wbJs.includes("/* __EMBEDDED_INK_ENGINE_START__ */"), "whiteboard.js 不得再保留内联几何引擎副本，统一单一来源");
    assert.ok(!wbJs.includes("function recognizeShape("), "whiteboard.js 不得重复实现 recognizeShape");
    assert.ok(urlsPy.includes("whiteboard-ink-engine.js"), "Django urls.py 仍保留 whiteboard-ink-engine.js 路由");
    for (const toolId of ["pen-0", "pen-1", "pen-2", "pen-3", "pen-4", "laser", "eraser", "select", "space", "text", "pan"]) {
      assert.ok(html.includes(`data-tool="${toolId}"`), `工具栏应包含 ${toolId}`);
    }
    for (const shapeId of ["freehand", "line", "arrow", "triangle", "rect", "circle", "axes", "check", "cross"]) {
      assert.ok(html.includes(`data-shape="${shapeId}"`), `图形面板应包含 ${shapeId}`);
    }
    assert.ok(html.includes('data-snap-action="alt"'), "微调条应提供候选改判按钮");
    for (const elId of ["wbLaserCanvas", "wbRuler", "wbSpaceGuide", "wbSnapPill", "wbLassoBar", "wbCurtain", "wbShortcutsModal"]) {
      assert.ok(html.includes(`id="${elId}"`), `页面应包含 #${elId}`);
    }
    assert.ok(wbJs.includes("enhancePenTool"), "whiteboard.js 应注入智能图形与划拉擦除增强");
    assert.ok(wbJs.includes("setupLaserPointer"), "whiteboard.js 应初始化激光笔");
    assert.ok(wbJs.includes("setupInsertSpaceOverlay"), "whiteboard.js 应初始化垂直插空");
    assert.ok(wbJs.includes("setupVirtualRuler"), "whiteboard.js 应初始化数学直尺");
    assert.ok(wbJs.includes("setupLassoMagicBar"), "whiteboard.js 应初始化套索魔法操作条");
  });

  it("10. 规整图形不再自动弹出浮条，改为右键命中图形后按需唤出微调菜单", () => {
    const vm = require("node:vm");
    const { functionSource } = require("./test_eagle_source");
    const wbJs = fs.readFileSync(path.join(__dirname, "whiteboard", "whiteboard.js"), "utf8");

    // 停顿规整抬笔分支应静默登记到 snappedShapeMap，而非直接 showSnapPill 打断后续操作
    const snapSectionIdx = wbJs.indexOf("if ((curSession.snapped || curSession.rulerMode || curSession.shiftLine)");
    assert.ok(snapSectionIdx >= 0, "应存在图形规整抬笔分支");
    const snapSection = wbJs.slice(snapSectionIdx, snapSectionIdx + 950);
    assert.ok(snapSection.includes("registerSnappedShape("), "规整抬笔应登记到右键可命中图形表");
    assert.ok(!snapSection.includes("showSnapPill("), "规整抬笔不应自动弹出浮条遮挡画布");

    // 画布应监听 contextmenu 并在命中规整图形时弹出胶囊
    assert.match(wbJs, /els\.canvasHost\.addEventListener\('contextmenu'[\s\S]*?findSnappedShapeAtScreenPoint\(screenPt\)[\s\S]*?showSnapPill\(hit,\s*\{\s*anchorScreen(?::\s*\w+)?\s*\}\)/);

    // 验证纯几何命测与位移逻辑（实线/虚线间隙命中、封闭图形内部命中、垂直插空位移）
    const helpers = [
      functionSource(wbJs, "translateShapeGeometry"),
      functionSource(wbJs, "pointToCanvasSegmentDist"),
      functionSource(wbJs, "distanceToShapeCanvas"),
      functionSource(wbJs, "isPointInsideClosedShape"),
    ].join("\n");
    const ctx = { Math, Number, Array, Infinity };
    vm.runInNewContext(helpers, ctx);

    const dashedLine = {
      kind: "line",
      label: "直线",
      start: { x: 100, y: 200 },
      end: { x: 300, y: 200 },
      dashed: true,
    };
    assert.ok(ctx.distanceToShapeCanvas({ x: 200, y: 206 }, dashedLine, engine) < 7, "右键点在虚线线段附近（含间隙）应精准命中");
    assert.ok(ctx.distanceToShapeCanvas({ x: 200, y: 260 }, dashedLine, engine) > 50, "远离直线的右键不应误命中");

    const circle = { kind: "circle", label: "圆形", cx: 200, cy: 200, rx: 60, ry: 60, rotation: 0 };
    assert.equal(ctx.isPointInsideClosedShape({ x: 210, y: 195 }, circle), true, "圆内部右键应命中该圆");
    assert.equal(ctx.isPointInsideClosedShape({ x: 280, y: 200 }, circle), false, "圆外部不应误判为内部");

    const tri = {
      kind: "triangle",
      vertices: [{ x: 100, y: 200 }, { x: 260, y: 200 }, { x: 180, y: 80 }],
    };
    assert.equal(ctx.isPointInsideClosedShape({ x: 180, y: 150 }, tri), true, "三角形内部右键应命中");
    assert.equal(ctx.isPointInsideClosedShape({ x: 100, y: 80 }, tri), false, "三角形外部不应命中");

    ctx.translateShapeGeometry(dashedLine, 12, 40);
    assert.deepEqual({ x: dashedLine.start.x, y: dashedLine.start.y }, { x: 112, y: 240 });
    assert.deepEqual({ x: dashedLine.end.x, y: dashedLine.end.y }, { x: 312, y: 240 });
  });

  it("11. 直线工具/快画直线/重载直线右键均可命中菜单，点击任意选项后菜单立刻消失不再重现", () => {
    const vm = require("node:vm");
    const { functionSource } = require("./test_eagle_source");
    const wbJs = fs.readFileSync(path.join(__dirname, "whiteboard", "whiteboard.js"), "utf8");
    const jsdrawSrc = fs.readFileSync(path.join(__dirname, "vendor", "js-draw", "js-draw.bundle.js"), "utf8");

    // 1. 2-3 点快速直线也应被识别为直线（避免鼠标快拉停顿漏识别）
    const quick2 = [{ x: 100, y: 200 }, { x: 280, y: 204 }];
    const recQuick2 = engine.recognizeShape(quick2);
    assert.ok(recQuick2 && recQuick2.kind === "line", "两点快速直线应识别成功");

    // 2. 加载真实 js-draw 引擎验证直拉直线、兜底直线识别以及点击菜单选项后立即关闭
    const mkEl = () => ({
      style: {},
      hidden: false,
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
      document: {
        createElement: mkEl,
        createElementNS: mkEl,
        head: { appendChild: () => {} },
        body: mkEl(),
        addEventListener: () => {},
        querySelector: () => null,
        querySelectorAll: () => [],
        readyState: "complete",
      },
      navigator: { userAgent: "node", languages: ["zh-CN"] },
      performance: { now: () => Date.now() },
      NodeList: Array,
      HTMLElement() {},
      console,
      Math, Number, Array, Object, String, Boolean, Set, Map, WeakMap, RegExp, Error, Promise, Date, JSON,
      Float32Array, Uint8Array, Int32Array,
      isFinite, isNaN, parseFloat, parseInt,
      setTimeout, clearTimeout,
      requestAnimationFrame: (fn) => setTimeout(fn, 16),
      cancelAnimationFrame: clearTimeout,
    };
    jdSandbox.globalThis = jdSandbox;
    jdSandbox.window = jdSandbox;
    jdSandbox.self = jdSandbox;
    vm.runInNewContext(jsdrawSrc, jdSandbox);
    const jd = jdSandbox.jsdraw;

    const vp = new jd.Viewport(() => {});
    vp.updateScreenSize(jd.Vec2.of(1200, 800));
    const liveElems = [];
    const dispatched = [];
    const fakeSnapPill = {
      hidden: true,
      classList: {
        removed: [],
        remove(cls) { this.removed.push(cls); },
        toggle() {},
      },
      style: {},
      querySelector: () => null,
    };
    const state = {
      editor: {
        viewport: vp,
        image: { getAllElements: () => liveElems },
        dispatch(cmd) {
          dispatched.push(cmd);
          const list = Array.isArray(cmd?.commands) ? cmd.commands : [cmd];
          for (const sub of list) {
            if (sub && Array.isArray(sub.toRemove)) {
              for (const rem of sub.toRemove) {
                const idx = liveElems.indexOf(rem);
                if (idx >= 0) liveElems.splice(idx, 1);
              }
            } else if (sub && sub.elem) {
              liveElems.push(sub.elem);
            } else if (sub && sub.component) {
              liveElems.push(sub.component);
            }
          }
        },
      },
      keyHold: { shift: false },
      snappedShapeMap: new Map(),
      shapeAnchorMap: new Map(),
      lastSnappedEntry: null,
      snapPillAnchorCanvas: null,
      snapPillTimer: null,
      questionCardElement: null,
    };

    const helperSrc = [
      functionSource(wbJs, "resolveStrokeFactory"),
      functionSource(wbJs, "createDirectShapeStrokeFactory"),
      functionSource(wbJs, "convertShapeScreenToCanvas"),
      functionSource(wbJs, "snapshotElementBBox"),
      functionSource(wbJs, "translateShapeGeometry"),
      functionSource(wbJs, "registerSnappedShape"),
      functionSource(wbJs, "syncSnappedEntryGeometry"),
      functionSource(wbJs, "pointToCanvasSegmentDist"),
      functionSource(wbJs, "distanceToShapeCanvas"),
      functionSource(wbJs, "isPointInsideClosedShape"),
      functionSource(wbJs, "extractPartPointsCanvas"),
      functionSource(wbJs, "inferStraightLineEntryFromElement"),
      functionSource(wbJs, "findSnappedShapeAtScreenPoint"),
      functionSource(wbJs, "hideSnapPill"),
      functionSource(wbJs, "applySnapPillAction"),
    ].join("\n");

    let showSnapPillCalls = 0;
    const ctx = {
      state,
      els: { snapPill: fakeSnapPill },
      window: { jsdraw: jd, WhiteboardInkEngine: engine },
      isQuestionCardComponent: () => false,
      showSnapPill: () => { showSnapPillCalls += 1; fakeSnapPill.hidden = false; },
      showToast: () => {},
      clearTimeout,
      Math, Number, Array, Set, Map, Date, Infinity, Boolean,
    };
    vm.runInNewContext(helperSrc, ctx);

    // 2a. 实线模式下的直线/箭头/矩形/圆形工具都应走自定义直绘工厂并登记到 snappedShapeMap
    for (const shape of ["line", "arrow", "rect", "circle"]) {
      const cfg = { shape, dashed: false, thickness: 3.5, color: "#1c242b" };
      const factory = ctx.resolveStrokeFactory(shape, true, cfg);
      assert.notEqual(factory, jd.makeLineBuilder, `${shape} 应走自定义直绘工厂以便右键微调`);
      assert.notEqual(factory, jd.makeArrowBuilder);
      assert.notEqual(factory, jd.makeOutlinedRectangleBuilder);
      assert.notEqual(factory, jd.makeOutlinedCircleBuilder);
    }

    // 用直线工具画一条实线直线，右键应命中直线菜单
    const lineCfg = { shape: "line", dashed: false, thickness: 3.5, color: "#1c242b" };
    const lineFactory = ctx.resolveStrokeFactory("line", true, lineCfg);
    const builder = lineFactory({ pos: jd.Vec2.of(120, 220), width: 3.5, color: jd.Color4.black, time: 0 }, vp);
    builder.addPoint({ pos: jd.Vec2.of(360, 222), width: 3.5, color: jd.Color4.black, time: 80 });
    const directLineStroke = builder.build();
    assert.ok(directLineStroke && directLineStroke.getBBox().area > 0, "直拉直线应成功构建 Stroke");
    liveElems.push(directLineStroke);

    const directHit = ctx.findSnappedShapeAtScreenPoint({ x: 240, y: 228 });
    assert.ok(directHit && directHit.shapeScreen.kind === "line", "右键点击直拉直线附近应命中直线菜单");

    // 2b. 点击菜单选项（切虚线 / 加箭头）后，菜单必须立即隐藏且不再重新弹出
    fakeSnapPill.hidden = false;
    state.lastSnappedEntry = directHit;
    showSnapPillCalls = 0;
    ctx.applySnapPillAction("dashed");
    assert.equal(fakeSnapPill.hidden, true, "点击『虚线』后菜单应立即消失");
    assert.equal(state.lastSnappedEntry, null, "点击选项后应清空当前浮标上下文避免视口变化重现");
    assert.equal(showSnapPillCalls, 0, "点击选项后不应再次调用 showSnapPill 重新弹出");

    // 验证源码中 applySnapPillAction 不再调用 showSnapPill
    const applySrc = functionSource(wbJs, "applySnapPillAction");
    assert.ok(!applySrc.includes("showSnapPill("), "applySnapPillAction 内不应再重新唤出菜单");

    // 切虚线后的新元素依然记录在 snappedShapeMap 中，后续用户主动右键仍可再次操作（如加箭头）
    const rebuiltDashed = Array.from(state.snappedShapeMap.values()).find((it) => it.shapeScreen.dashed && it.element !== directLineStroke);
    assert.ok(rebuiltDashed, "切虚线后的新直线应继续保留在 snappedShapeMap 中");
    liveElems.length = 0;
    liveElems.push(rebuiltDashed.element);
    const dashedHit = ctx.findSnappedShapeAtScreenPoint({ x: 240, y: 220 });
    assert.ok(dashedHit && dashedHit.shapeScreen.dashed === true, "再次右键虚线应能重新命中");

    fakeSnapPill.hidden = false;
    state.lastSnappedEntry = dashedHit;
    ctx.applySnapPillAction("arrow");
    assert.equal(fakeSnapPill.hidden, true, "点击『加箭头』后菜单也应立即消失");
    assert.equal(state.lastSnappedEntry, null);

    // 2c. 清空 snappedShapeMap 后模拟重载/原生 makeLineBuilder/手绘快画直线，右键兜底也能命中，且曲线不误判
    state.snappedShapeMap.clear();
    liveElems.length = 0;

    // (i) 原生 makeLineBuilder 实线直线
    const stockLb = jd.makeLineBuilder({ pos: jd.Vec2.of(100, 400), width: 3.5, color: jd.Color4.black, time: 0 }, vp);
    stockLb.addPoint({ pos: jd.Vec2.of(320, 400), width: 3.5, color: jd.Color4.black, time: 50 });
    const stockLine = stockLb.build();
    liveElems.push(stockLine);
    const stockHit = ctx.findSnappedShapeAtScreenPoint({ x: 210, y: 405 });
    assert.ok(stockHit && stockHit.shapeScreen.kind === "line" && stockHit.shapeScreen.dashed === false, "未登记的原生直线右键兜底也应命中");

    // (ii) 未登记的手绘快画压感直线（没停顿直接抬笔）
    state.snappedShapeMap.clear();
    liveElems.length = 0;
    const freeLb = jd.makePressureSensitiveFreehandLineBuilder({ pos: jd.Vec2.of(100, 500), width: 3.5, color: jd.Color4.black, time: 0 }, vp);
    for (let i = 1; i <= 14; i += 1) {
      freeLb.addPoint({ pos: jd.Vec2.of(100 + i * 15, 500 + Math.sin(i) * 1.1), width: 3.5, color: jd.Color4.black, time: i * 10 });
    }
    const freeStraight = freeLb.build();
    liveElems.push(freeStraight);
    const freeHit = ctx.findSnappedShapeAtScreenPoint({ x: 205, y: 506 });
    assert.ok(freeHit && freeHit.shapeScreen.kind === "line", "未停顿快画的手绘直线右键兜底也应命中");

    // (iii) 明显弯曲的自由曲线不应被误判为直线
    state.snappedShapeMap.clear();
    liveElems.length = 0;
    const curveLb = jd.makePressureSensitiveFreehandLineBuilder({ pos: jd.Vec2.of(100, 600), width: 3.5, color: jd.Color4.black, time: 0 }, vp);
    for (let i = 1; i <= 18; i += 1) {
      const a = (i / 18) * Math.PI;
      curveLb.addPoint({ pos: jd.Vec2.of(100 + Math.cos(a) * 80, 600 + Math.sin(a) * 80), width: 3.5, color: jd.Color4.black, time: i * 10 });
    }
    liveElems.push(curveLb.build());
    assert.equal(ctx.findSnappedShapeAtScreenPoint({ x: 100, y: 680 }), null, "半圆曲线不应被误判为直线");
  });

  it("12. 高漫 M6 等数位板低延迟管线、非线性压感曲线与 Windows Ink 实时诊断", () => {
    // 1. 压感曲线：轻压区间（0.05..0.30）不再被 0.3 下限拉平，重压具备明显粗细动态范围
    const light = engine.computeStylusWidthFactor(0.05, { curve: "standard" });
    const midLight = engine.computeStylusWidthFactor(0.25, { curve: "standard" });
    const mid = engine.computeStylusWidthFactor(0.5, { curve: "standard" });
    const heavy = engine.computeStylusWidthFactor(0.95, { curve: "standard" });
    assert.ok(light < midLight && midLight < mid && mid < heavy, "标准压感曲线应严格单调递增");
    assert.ok(midLight - light > 0.25, "轻压区 0.05..0.25 应有清晰粗细区分而非拉平");
    assert.ok(heavy / light > 4.5, "轻重压动态范围应足够明显（> 4.5x）");

    // 轻柔/锋利两档区分明显
    const softMid = engine.computeStylusWidthFactor(0.35, { curve: "soft" });
    const firmMid = engine.computeStylusWidthFactor(0.35, { curve: "firm" });
    assert.ok(softMid > firmMid, "轻柔曲线在中等力度下应比锋利曲线更容易出粗笔锋");
    const firmLight = engine.computeStylusWidthFactor(0.02, { curve: "firm" });
    const firmHeavy = engine.computeStylusWidthFactor(1.0, { curve: "firm" });
    assert.ok(firmHeavy / firmLight > 10, "锋利曲线应具备 > 10x 笔锋反差");

    // 关闭压感（如荧光笔）保持 0.5 兼容既有粗细
    assert.equal(engine.computeStylusWidthFactor(0.9, { pressureEnabled: false }), 0.5);

    // 笔速模拟模式：慢写粗、快扫细
    const slowFactor = engine.computeStylusWidthFactor(0.5, { useVelocity: true, velocityPxPerMs: 0.08 });
    const fastFactor = engine.computeStylusWidthFactor(0.5, { useVelocity: true, velocityPxPerMs: 2.2 });
    assert.ok(slowFactor > fastFactor * 2, "笔速模拟模式下慢写应明显粗于快扫收锋");

    // 2. 数位笔遥测：真 250Hz 压感识别 + 恒定 0.5 Windows Ink 异常诊断
    const tracker = engine.createStylusTelemetryTracker();
    assert.equal(tracker.getState().statusKind, "idle");
    tracker.record({ pointerType: "pen", pressure: 0.12, timeStamp: 1000, isDown: true });
    for (let i = 1; i <= 10; i += 1) {
      tracker.record({
        pointerType: "pen",
        pressure: 0.12 + i * 0.07,
        timeStamp: 1000 + i * 4, // 250Hz (~高漫 M6 266 PPS)
        isMove: true,
      });
    }
    const readyState = tracker.getState();
    assert.equal(readyState.hasRealPressure, true);
    assert.equal(readyState.windowsInkSuspectedOff, false);
    assert.equal(readyState.statusKind, "ready");
    assert.ok(readyState.estimatedHz >= 200 && readyState.estimatedHz <= 280, `应正确估算约 250Hz，实际=${readyState.estimatedHz}`);
    assert.ok(readyState.statusText.includes("Hz"));

    // 模拟高漫 M6 未勾选「启用 Windows Ink」：始终恒定 0.5 压感
    tracker.reset();
    for (let s = 0; s < 2; s += 1) {
      tracker.record({ pointerType: "mouse", pressure: 0.5, timeStamp: 2000 + s * 500, isDown: true });
      for (let i = 1; i <= 14; i += 1) {
        tracker.record({ pointerType: "mouse", pressure: 0.5, timeStamp: 2000 + s * 500 + i * 16, isMove: true });
      }
    }
    const warnState = tracker.getState();
    assert.equal(warnState.hasRealPressure, false);
    assert.equal(warnState.windowsInkSuspectedOff, true);
    assert.equal(warnState.statusKind, "warn");
    assert.ok(warnState.statusText.includes("Windows Ink"), "恒定 0.5 时应明确提示检查 Windows Ink");

    // 3. 源码接线契约：默认关闭高延迟防抖、高刚度可选防抖、coalesced 266Hz 合批、延迟锚点与 UI 控件
    const html = fs.readFileSync(path.join(__dirname, "whiteboard", "index.html"), "utf8");
    const css = fs.readFileSync(path.join(__dirname, "whiteboard", "whiteboard.css"), "utf8");
    const wbJs = fs.readFileSync(path.join(__dirname, "whiteboard", "whiteboard.js"), "utf8");

    const defaultsIdx = wbJs.indexOf("const PEN_DEFAULTS =");
    const defaultsBlock = wbJs.slice(defaultsIdx, defaultsIdx + 1200);
    assert.ok(!defaultsBlock.includes("stabilization: true"), "所有默认画笔应关闭弹簧防抖以实现低延迟跟手");
    assert.ok(wbJs.includes("attachCoalescedPenPipeline"), "应挂载 getCoalescedEvents 高频点合批管线");
    assert.ok(wbJs.includes("tool.toStrokePoint = function"), "应覆盖 toStrokePoint 应用非线性压感曲线");
    assert.ok(wbJs.includes("LOW_LAG_STABILIZER_OPTIONS"), "可选开启防抖时应调优弹簧参数降低拖尾");
    assert.ok(wbJs.includes("ensureSessionAnchors"), "普通自由书写落笔不应同步全量扫描锚点");
    assert.ok(css.includes("touch-action: none"), "画布容器应声明 touch-action: none 避免浏览器手势等待延迟");
    for (const id of ["wbPopVelocityPressureBtn", "wbPopPressureCurve", "wbStylusStatusBar", "wbStylusMeterFill"]) {
      assert.ok(html.includes(`id="${id}"`), `白板画笔浮卡应包含 #${id}`);
    }
  });

  it("13. 纸笔级书写墨水引擎：One-Euro 滤波、折角保真、收笔出锋、小数点与 js-draw 原生集成", () => {
    const vm = require("node:vm");
    const { functionSource } = require("./test_eagle_source");
    const html = fs.readFileSync(path.join(__dirname, "whiteboard", "index.html"), "utf8");
    const wbJs = fs.readFileSync(path.join(__dirname, "whiteboard", "whiteboard.js"), "utf8");
    const jsdrawSrc = fs.readFileSync(path.join(__dirname, "vendor", "js-draw", "js-draw.bundle.js"), "utf8");

    // 1. One-Euro 滤波：慢速手抖明显收敛、快速划动零拖尾紧跟、同时间戳 dt===0 绝不 NaN 或丢点
    const slowFilter = engine.createOneEuroFilter2D(engine.WRITING_NIB_PRESETS.ballpoint);
    let rawJitterSum = 0;
    let filteredJitterSum = 0;
    for (let i = 0; i < 24; i += 1) {
      const jitter = (i % 2 === 0 ? 1 : -1) * 1.4;
      const rawX = 100 + i * 0.6;
      const rawY = 200 + jitter;
      const out = slowFilter.filter(rawX, rawY, 1000 + i * 12, { scale: 1 });
      if (i >= 4) {
        rawJitterSum += Math.abs(rawY - 200);
        filteredJitterSum += Math.abs(out.y - 200);
      }
    }
    assert.ok(filteredJitterSum < rawJitterSum * 0.65, "慢写微抖应被 One-Euro 显著平滑");

    const fastFilter = engine.createOneEuroFilter2D(engine.WRITING_NIB_PRESETS.fountain);
    let lastFastOut = null;
    for (let i = 0; i <= 15; i += 1) {
      const x = 100 + i * 24;
      // 模拟 Chromium coalesced 同时间戳（每两帧时间戳相同）
      const ts = 2000 + Math.floor(i / 2) * 8;
      lastFastOut = fastFilter.filter(x, 120, ts, { scale: 1 });
      assert.ok(Number.isFinite(lastFastOut.x) && Number.isFinite(lastFastOut.y), "同时间戳 coalesced 不应产生 NaN");
    }
    assert.ok(Math.abs(lastFastOut.x - (100 + 15 * 24)) < 5, "快写时应保持极低滞后紧跟笔尖");

    // 2. 折角检测：锐角数字 7 / 横折精准检出，平滑半圆不误检
    const digitSeven = [
      ...makeLinePoints(100, 100, 170, 100, 14, 0.15),
      ...makeLinePoints(170, 100, 130, 185, 16, 0.15).slice(1),
    ];
    const sevenCorners = engine.detectStrokeCorners(digitSeven, { scale: 1 });
    assert.ok(sevenCorners.size >= 1, "数字 7 的右上折角应被精准检出");
    const cornerIdx = Array.from(sevenCorners)[0];
    assert.ok(engine.dist(digitSeven[cornerIdx], { x: 170, y: 100 }) < 8, "折角锚点应钉在拐角顶点附近");

    const smoothArc = [];
    for (let i = 0; i <= 36; i += 1) {
      const a = (i / 36) * Math.PI;
      smoothArc.push({ x: 200 + Math.cos(a) * 65, y: 200 + Math.sin(a) * 65 });
    }
    assert.equal(engine.detectStrokeCorners(smoothArc, { scale: 1 }).size, 0, "平滑大圆弧不应误判为折角");

    // 3. 小数点 / 轻点顿笔：单点与极短笔生成清晰饱满圆点轮廓
    const tapOutline = engine.computeWritingStrokeOutline([{ x: 150, y: 180, width: 3.5, time: 100 }], {
      nib: "fountain",
      scale: 1,
      isFinal: true,
    });
    assert.ok(tapOutline && tapOutline.isDot && tapOutline.contour.length >= 10, "单点轻触应生成饱满圆点轮廓");
    const tapBox = engine.bboxOfPoints(tapOutline.contour);
    assert.ok(tapBox.width >= 3.0 && tapBox.height >= 3.0, `小数点直径不应被缩成微尘，实际=${tapBox.width.toFixed(2)}`);

    // 4. 同时间戳 coalesced 高频点保留 + 折角轮廓无失真甩尾
    const sevenSamples = digitSeven.map((p, idx) => ({
      x: p.x,
      y: p.y,
      width: 3.4,
      time: 3000 + Math.floor(idx / 3) * 4, // 大量 dt===0 点
    }));
    const sevenOutline = engine.computeWritingStrokeOutline(sevenSamples, {
      nib: "fountain",
      scale: 1,
      isFinal: true,
    });
    assert.ok(sevenOutline && !sevenOutline.isDot && sevenOutline.cornerCount >= 1);
    const sevenBox = engine.bboxOfPoints(sevenOutline.contour);
    assert.ok(sevenBox.maxX <= 176 && sevenBox.minY >= 94, "折角处绝不应出现 js-draw 切线过冲鼓包");

    // 5. 速度感应收笔出锋：快扫一撇末尾明显收尖，慢速顿笔停住末尾保持饱满
    const fastFlick = [];
    const slowStop = [];
    for (let i = 0; i <= 20; i += 1) {
      const t = i / 20;
      fastFlick.push({ x: 100 + t * 140, y: 120 + t * 40, width: 4.0, time: 1000 + i * 4 }); // ~1.8 px/ms 快扫
      slowStop.push({ x: 100 + t * 140, y: 220 + t * 40, width: 4.0, time: 1000 + i * 90 }); // ~0.08 px/ms 慢停顿笔
    }
    const flickOut = engine.computeWritingStrokeOutline(fastFlick, { nib: "fountain", scale: 1, isFinal: true });
    const stopOut = engine.computeWritingStrokeOutline(slowStop, { nib: "fountain", scale: 1, isFinal: true });
    const flickEndR = flickOut.centerline[flickOut.centerline.length - 1].radius;
    const stopEndR = stopOut.centerline[stopOut.centerline.length - 1].radius;
    assert.ok(flickEndR < stopEndR * 0.55, `快扫出锋末端(${flickEndR.toFixed(2)})应明显尖于慢停顿笔(${stopEndR.toFixed(2)})`);

    // 钢笔出锋应比板书笔更锐利
    const markerOut = engine.computeWritingStrokeOutline(fastFlick, { nib: "marker", scale: 1, isFinal: true });
    const markerEndR = markerOut.centerline[markerOut.centerline.length - 1].radius;
    assert.ok(flickEndR < markerEndR * 0.6, "钢笔出锋应明显锋利于板书笔");

    // 6. 真实 js-draw 集成：Stroke 构建、改色、局部擦除、荧光笔居中无重影、直拉直线右键识别
    const mkEl = () => ({
      style: {},
      hidden: false,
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
      document: {
        createElement: mkEl,
        createElementNS: mkEl,
        head: { appendChild: () => {} },
        body: mkEl(),
        addEventListener: () => {},
        querySelector: () => null,
        querySelectorAll: () => [],
        readyState: "complete",
      },
      navigator: { userAgent: "node", languages: ["zh-CN"] },
      performance: { now: () => Date.now() },
      NodeList: Array,
      HTMLElement() {},
      console,
      Math, Number, Array, Object, String, Boolean, Set, Map, WeakMap, RegExp, Error, Promise, Date, JSON,
      Float32Array, Uint8Array, Int32Array,
      isFinite, isNaN, parseFloat, parseInt,
      setTimeout, clearTimeout,
      requestAnimationFrame: (fn) => setTimeout(fn, 16),
      cancelAnimationFrame: clearTimeout,
    };
    jdSandbox.globalThis = jdSandbox;
    jdSandbox.window = jdSandbox;
    jdSandbox.self = jdSandbox;
    vm.runInNewContext(jsdrawSrc, jdSandbox);
    const jd = jdSandbox.jsdraw;
    const vp = new jd.Viewport(() => {});
    vp.updateScreenSize(jd.Vec2.of(1200, 800));

    // (a) 钢笔自由书写 -> 原生 filled Stroke（含 inkTrailStyle、精确包围盒、改色）
    const fountainFactory = engine.createWritingStrokeFactory(jd, { nib: "fountain", pressureEnabled: true });
    const fb = fountainFactory({ pos: jd.Vec2.of(100, 100), width: 3.5, color: jd.Color4.black, time: 0 }, vp);
    assert.ok(typeof fb.inkTrailStyle === "function" && fb.inkTrailStyle().width > 0);
    for (let i = 1; i <= 14; i += 1) {
      fb.addPoint({ pos: jd.Vec2.of(100 + i * 14, 100 + Math.sin(i * 0.3) * 0.6), width: 3.5, color: jd.Color4.black, time: i * 8 });
    }
    const writingStroke = fb.build();
    assert.ok(writingStroke instanceof jd.Stroke, "应返回原生 js-draw Stroke");
    assert.equal(writingStroke.getParts().length, 1, "纸笔轮廓应为单一闭合 part，兼容局部擦除与直线识别");
    assert.ok(writingStroke.getExactBBox().area > 200, "构建的 Stroke 应具备有效包围盒面积");
    writingStroke.forceStyle({ color: jd.Color4.red });
    assert.equal(writingStroke.getStyle().color.toHexString(), jd.Color4.red.toHexString(), "套索一键改色应生效");

    // 验证局部橡皮擦（withRegionErased）与快画手绘直线右键识别不退化
    const eraseRegion = jd.Path.fromRect(new jd.Rect2(160, 90, 22, 22));
    const afterErase = writingStroke.withRegionErased(eraseRegion, vp);
    assert.ok(Array.isArray(afterErase) && afterErase.length >= 1, "局部橡皮擦应能正常裁切纸笔轮廓笔迹");

    const inferHelpers = [
      functionSource(wbJs, "snapshotElementBBox"),
      functionSource(wbJs, "pointToCanvasSegmentDist"),
      functionSource(wbJs, "extractPartPointsCanvas"),
      functionSource(wbJs, "inferStraightLineEntryFromElement"),
    ].join("\n");
    const inferCtx = {
      state: { questionCardElement: null },
      isQuestionCardComponent: () => false,
      Math, Number, Array, Infinity, Boolean, Date,
    };
    vm.runInNewContext(inferHelpers, inferCtx);
    const inferredLine = inferCtx.inferStraightLineEntryFromElement(writingStroke, { x: 200, y: 102 }, 1, engine);
    assert.ok(inferredLine && inferredLine.entry && inferredLine.entry.shapeScreen.kind === "line", "新纸笔引擎手绘的快画直线应继续支持右键识别");

    // (b) 荧光笔走无重叠居中描边路径（fill 透明 + stroke 有宽度）
    const hiColor = jd.Color4.ofRGBA(0.92, 0.7, 0.03, 0.36);
    const hiFactory = engine.createWritingStrokeFactory(jd, { isHighlighter: true });
    const hb = hiFactory({ pos: jd.Vec2.of(100, 260), width: 24, color: hiColor, time: 0 }, vp);
    for (let i = 1; i <= 8; i += 1) {
      hb.addPoint({ pos: jd.Vec2.of(100 + i * 25, 260), width: 24, color: hiColor, time: i * 10 });
    }
    const hiStroke = hb.build();
    const hiPart = hiStroke.getParts()[0];
    assert.equal(hiPart.style.fill.a, 0, "半透明荧光笔不应走填充轮廓以免交叉暗缝");
    assert.ok(hiPart.style.stroke && hiPart.style.stroke.width >= 20, "荧光笔应保持完整宽幅描边");

    // 7. 266Hz 高刷折角微步采样率无关性、预测帧隔离、笔锋压感区分与 Canvas2D 直绘
    const highHzCorner = [
      ...makeLinePoints(100, 100, 166, 100, 22, 0.05),
      { x: 168.2, y: 100.4 },
      { x: 169.5, y: 101.6 },
      { x: 169.8, y: 103.2 },
      ...makeLinePoints(169.8, 103.2, 169.8, 170, 22, 0.05).slice(1),
    ];
    assert.ok(engine.detectStrokeCorners(highHzCorner, { scale: 1 }).size >= 1, "266Hz 高刷拐角微步也不应漏检折角");

    const fountainHeavy = engine.computeStylusWidthFactor(0.95, { curve: "standard", nib: "fountain" });
    const ballpointHeavy = engine.computeStylusWidthFactor(0.95, { curve: "standard", nib: "ballpoint" });
    assert.ok(fountainHeavy > ballpointHeavy, "中性笔在重压下应比钢笔更克制稳定，避免写小字发粗");

    // 预测帧仅影响实时预览，绝不污染最终落盘的 build() 笔迹
    const predBuilder = fountainFactory({ pos: jd.Vec2.of(50, 50), width: 3.2, color: jd.Color4.black, time: 0 }, vp);
    predBuilder.addPoint({ pos: jd.Vec2.of(90, 50), width: 3.2, color: jd.Color4.black, time: 16 });
    predBuilder.setPredictedPoints([{ pos: jd.Vec2.of(108, 50), width: 3.2, color: jd.Color4.black, time: 24 }]);
    let previewMaxX = 0;
    predBuilder.preview({
      startObject() {},
      endObject() {},
      drawPath(spec) {
        const pts = [spec.startPoint, ...(spec.commands || []).map((c) => c.endPoint || c.point).filter(Boolean)];
        previewMaxX = Math.max(...pts.map((p) => p.x));
      },
    });
    assert.ok(previewMaxX > 100, `实时预览应渲染预测帧超前笔尖，实际 maxX=${previewMaxX}`);
    const builtNoPred = predBuilder.build();
    const pb = builtNoPred.getExactBBox();
    assert.ok(pb.x + pb.w < 96, `预测帧绝不得写入最终 build() 笔迹几何，实际 right=${(pb.x + pb.w).toFixed(2)}`);

    // 长笔迹（110 点）应触发增量分块湿墨预览，且抬笔 build() 仍合并为单一闭合 Stroke
    const longBuilder = fountainFactory({ pos: jd.Vec2.of(20, 120), width: 3.2, color: jd.Color4.black, time: 0 }, vp);
    let longDrawCalls = 0;
    for (let i = 1; i <= 110; i += 1) {
      longBuilder.addPoint({
        pos: jd.Vec2.of(20 + i * 5, 120 + Math.sin(i * 0.25) * 14),
        width: 3.2,
        color: jd.Color4.black,
        time: i * 4,
      });
    }
    longBuilder.preview({
      startObject() {},
      endObject() {},
      drawPath() { longDrawCalls += 1; },
    });
    assert.ok(longDrawCalls >= 3, `长笔迹湿墨预览应分块复用前缀段，实际 drawPath 次数=${longDrawCalls}`);
    const builtLong = longBuilder.build();
    assert.equal(builtLong.getParts().length, 1, "长笔迹抬笔落盘后仍应输出单一闭合 part");

    // SVG d 与 Canvas2D 直绘辅助（供资料阅读器复用）
    const svgD = engine.outlineToSvgPathD(flickOut);
    assert.match(svgD, /^M\s+[-\d.]+\s+[-\d.]+[\s\S]*Z$/, "outlineToSvgPathD 应输出有效闭合 SVG 路径");
    let ctxCalls = 0;
    const mockCtx = {
      save() {}, restore() {}, beginPath() {}, moveTo() { ctxCalls += 1; },
      lineTo() { ctxCalls += 1; }, quadraticCurveTo() { ctxCalls += 1; }, closePath() {}, fill() { ctxCalls += 1; }, stroke() { ctxCalls += 1; },
    };
    assert.equal(engine.renderWritingOutlineToCtx(mockCtx, flickOut, "#1c242b"), true);
    assert.equal(engine.renderHighlighterStrokeToCtx(mockCtx, fastFlick, "#eab308", 22), true);
    assert.ok(ctxCalls > 10, "Canvas2D 渲染器应完整下发矢量绘图指令");

    // 8. HTML 与 whiteboard.js 接线契约
    assert.ok(html.includes('id="wbPopNibRow"') && html.includes('id="wbPopNib"'), "画笔浮卡应包含书写笔锋选择器");
    for (const nib of ["fountain", "ballpoint", "marker"]) {
      assert.ok(html.includes(`data-nib="${nib}"`), `笔锋选择器应包含 ${nib}`);
    }
    assert.ok(wbJs.includes("createWritingStrokeFactory"), "resolveStrokeFactory 应接入纸笔书写引擎");
    assert.ok(wbJs.includes("getPredictedEvents"), "白板高频管线应支持浏览器原生预测帧低延迟预览");
    assert.ok(wbJs.includes("engine.dist(prev, pt) < 0.45"), "高频合并管线应放开至 0.45px 亚像素精度");
  });

  it("14. 圆形/三角形/坐标系右键拖动位置、菜单拖动模式、撤销同步与重载兜底识别", () => {
    const vm = require("node:vm");
    const { functionSource } = require("./test_eagle_source");
    const html = fs.readFileSync(path.join(__dirname, "whiteboard", "index.html"), "utf8");
    const css = fs.readFileSync(path.join(__dirname, "whiteboard", "whiteboard.css"), "utf8");
    const wbJs = fs.readFileSync(path.join(__dirname, "whiteboard", "whiteboard.js"), "utf8");
    const jsdrawSrc = fs.readFileSync(path.join(__dirname, "vendor", "js-draw", "js-draw.bundle.js"), "utf8");

    assert.ok(html.includes('data-snap-action="move"'), "规整图形右键胶囊应包含「拖动位置」按钮");
    assert.ok(css.includes(".wb-canvas-stage.is-shape-move-hover"), "CSS 应定义悬停可移动光标态");
    assert.ok(css.includes(".wb-canvas-stage.is-dragging-shape"), "CSS 应定义拖动中抓手光标态");

    const mkClassList = () => {
      const set = new Set();
      return {
        add(c) { set.add(c); },
        remove(c) { set.delete(c); },
        toggle(c, force) {
          if (force === undefined) {
            if (set.has(c)) set.delete(c);
            else set.add(c);
          } else if (force) set.add(c);
          else set.delete(c);
        },
        contains(c) { return set.has(c); },
      };
    };
    const mkEl = () => ({
      style: {},
      hidden: false,
      clientWidth: 1200,
      clientHeight: 800,
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 1200, height: 800 }),
      getContext: () => ({}),
      setAttribute: () => {},
      addEventListener: () => {},
      classList: mkClassList(),
      appendChild() {},
      replaceChildren() {},
      querySelector() { return null; },
      querySelectorAll() { return []; },
    });
    const jdSandbox = {
      addEventListener: () => {},
      removeEventListener: () => {},
      document: {
        createElement: mkEl,
        createElementNS: mkEl,
        head: { appendChild: () => {} },
        body: mkEl(),
        addEventListener: () => {},
        querySelector: () => null,
        querySelectorAll: () => [],
        readyState: "complete",
      },
      navigator: { userAgent: "node", languages: ["zh-CN"] },
      performance: { now: () => Date.now() },
      NodeList: Array,
      HTMLElement() {},
      console,
      Math, Number, Array, Object, String, Boolean, Set, Map, WeakMap, RegExp, Error, Promise, Date, JSON,
      Float32Array, Uint8Array, Int32Array,
      isFinite, isNaN, parseFloat, parseInt,
      setTimeout, clearTimeout,
      requestAnimationFrame: (fn) => setTimeout(fn, 16),
      cancelAnimationFrame: clearTimeout,
    };
    jdSandbox.globalThis = jdSandbox;
    jdSandbox.window = jdSandbox;
    jdSandbox.self = jdSandbox;
    vm.runInNewContext(jsdrawSrc, jdSandbox);
    const jd = jdSandbox.jsdraw;

    const vp = new jd.Viewport(() => {});
    vp.updateScreenSize(jd.Vec2.of(1200, 800));
    const liveElems = [];
    const dispatched = [];
    let wetClearCalls = 0;
    let wetRenderCalls = 0;

    const fakeEditor = {
      viewport: vp,
      image: {
        getAllElements: () => liveElems,
        lookupElement: (id) => liveElems.find((e) => e.getId?.() === id) || null,
        findParent: (el) => (liveElems.includes(el) ? {
          remove() {
            const idx = liveElems.indexOf(el);
            if (idx >= 0) liveElems.splice(idx, 1);
          },
        } : null),
        removeElementDirectly(el) {
          const idx = liveElems.indexOf(el);
          if (idx >= 0) { liveElems.splice(idx, 1); return true; }
          return false;
        },
        addComponentDirectly(el) {
          if (!liveElems.includes(el)) liveElems.push(el);
        },
        onDestroyElement() {},
        onElementAdded() {},
      },
      display: {
        flatten() {},
        getWetInkRenderer: () => ({
          clear() { wetClearCalls += 1; },
          pushTransform() {},
          popTransform() {},
          startObject() {},
          endObject() {},
          drawPath() { wetRenderCalls += 1; },
          getCanvasToScreenTransform: () => vp.canvasToScreenTransform,
          isTooSmallToRender: () => false,
        }),
      },
      clearWetInk() { wetClearCalls += 1; },
      queueRerender: () => Promise.resolve(),
      dispatch(cmd) {
        dispatched.push(cmd);
        const list = Array.isArray(cmd?.commands) ? cmd.commands : [cmd];
        for (const sub of list) {
          if (sub && typeof sub.apply === "function") {
            sub.apply(fakeEditor);
          }
        }
      },
    };

    const fakeStage = mkEl();
    const fakeHost = {
      querySelector: () => fakeStage,
    };
    const fakeSnapPill = mkEl();
    fakeSnapPill.hidden = true;

    const state = {
      editor: fakeEditor,
      keyHold: { shift: false },
      snappedShapeMap: new Map(),
      shapeAnchorMap: new Map(),
      lastSnappedEntry: null,
      snapPillAnchorCanvas: null,
      snapPillTimer: null,
      armedShapeMoveEntry: null,
      shapeDrag: {
        active: false,
        mode: null,
        entry: null,
        pointerId: null,
        startClientX: 0,
        startClientY: 0,
        startCanvas: null,
        curCanvas: null,
        dxCanvas: 0,
        dyCanvas: 0,
        moved: false,
        detached: false,
        wasFromSnapPill: false,
        wasFromArmedMove: false,
      },
      suppressContextMenuUntil: 0,
      axesPrompt: { visible: false, arrowA: null, arrowB: null, pairKey: "", originCanvas: null, timer: null, checkTimer: null, hovering: false },
      dismissedAxesPairs: new Set(),
      questionCardElement: null,
    };

    const helperNames = [
      "resolveStrokeFactory",
      "createDirectShapeStrokeFactory",
      "convertShapeScreenToCanvas",
      "snapshotElementBBox",
      "translateShapeGeometry",
      "registerSnappedShape",
      "syncSnappedEntryGeometry",
      "pointToCanvasSegmentDist",
      "distanceToShapeCanvas",
      "isPointInsideClosedShape",
      "extractPartPointsCanvas",
      "inferStraightLineEntryFromElement",
      "inferAxesEntryFromElement",
      "inferClosedShapeEntryFromElement",
      "scaleShapeCoordinates",
      "findSnappedShapeAtScreenPoint",
      "getCanvasHitPointFromClient",
      "isScreenPointOnShapeEntry",
      "getActiveMovableShapeEntry",
      "setShapeMoveHover",
      "armShapeForMove",
      "clearArmedShapeMove",
      "translateSnappedEntryBy",
      "renderShapeDragWetInk",
      "resetShapeDragState",
      "restoreDetachedDragElement",
      "cancelShapeDrag",
      "beginShapeDrag",
      "updateShapeDrag",
      "finishShapeDrag",
      "hideSnapPill",
      "applySnapPillAction",
    ];
    const helperSrc = helperNames.map((n) => functionSource(wbJs, n)).join("\n");
    const ctx = {
      state,
      els: { snapPill: fakeSnapPill, canvasStage: fakeStage, canvasHost: fakeHost },
      window: { jsdraw: jd, WhiteboardInkEngine: engine },
      isQuestionCardComponent: () => false,
      ensureLaserLoop: () => {},
      hideAxesPrompt: () => {},
      schedulePerpendicularAxesCheck: () => {},
      showToast: () => {},
      clearTimeout,
      Math, Number, Array, Set, Map, Date, Infinity, Boolean, Promise,
    };
    vm.runInNewContext(helperSrc, ctx);

    // 1. 直接画一个圆与一个三角形，并验证均已登记且可右键命中
    const circleFactory = ctx.resolveStrokeFactory("circle", true, { shape: "circle", dashed: false, thickness: 3.5, color: "#1c242b" });
    const cb = circleFactory({ pos: jd.Vec2.of(200, 200), width: 3.5, color: jd.Color4.black, time: 0 }, vp);
    cb.addPoint({ pos: jd.Vec2.of(320, 200), width: 3.5, color: jd.Color4.black, time: 40 });
    const circleStroke = cb.build();
    liveElems.push(circleStroke);

    const triFactory = ctx.resolveStrokeFactory("triangle", true, { shape: "triangle", dashed: false, thickness: 3.5, color: "#1c242b" });
    const tb = triFactory({ pos: jd.Vec2.of(500, 140), width: 3.5, color: jd.Color4.black, time: 0 }, vp);
    tb.addPoint({ pos: jd.Vec2.of(660, 280), width: 3.5, color: jd.Color4.black, time: 40 });
    const triStroke = tb.build();
    liveElems.push(triStroke);

    const hitCircle = ctx.findSnappedShapeAtScreenPoint({ x: 260, y: 200 });
    assert.ok(hitCircle && hitCircle.shapeScreen.kind === "circle", "右键点中圆内部应命中圆形");
    const hitTri = ctx.findSnappedShapeAtScreenPoint({ x: 580, y: 230 });
    assert.ok(hitTri && hitTri.shapeScreen.kind === "triangle", "右键点中三角形内部应命中三角形");

    // 2. 右键按住圆直接拖动 (+80, +45)：应实时湿墨预览、落定后单步可撤销平移、且抑制 contextmenu
    const beforeCircleBox = circleStroke.getBBox();
    assert.equal(ctx.beginShapeDrag({ pointerId: 11, clientX: 260, clientY: 200 }, hitCircle, { mode: "right" }), true);
    ctx.updateShapeDrag({ pointerId: 11, clientX: 340, clientY: 245 });
    assert.equal(state.shapeDrag.moved, true, "超过 5px 拖动应进入实时拖动状态");
    assert.equal(fakeStage.classList.contains("is-dragging-shape"), true, "拖动中应切换抓手光标类");
    assert.ok(wetRenderCalls > 0, "拖动过程应通过 wetInkRenderer 实时渲染平移预览");
    ctx.finishShapeDrag({ pointerId: 11, clientX: 340, clientY: 245 });
    assert.equal(state.shapeDrag.active, false);
    assert.ok(wetClearCalls > 0, "拖动结束应清理 wetInk 预览层");
    assert.equal(fakeStage.classList.contains("is-dragging-shape"), false);
    assert.ok(state.suppressContextMenuUntil > Date.now(), "右键拖动松手后应抑制右键菜单弹出");

    const afterCircleBox = circleStroke.getBBox();
    assert.ok(Math.abs((afterCircleBox.x - beforeCircleBox.x) - 80) < 1.5, "圆元素 X 坐标应平移 +80");
    assert.ok(Math.abs((afterCircleBox.y - beforeCircleBox.y) - 45) < 1.5, "圆元素 Y 坐标应平移 +45");
    assert.ok(Math.abs(hitCircle.shapeScreen.cx - 340) < 1.5 && Math.abs(hitCircle.shapeScreen.cy - 245) < 1.5, "圆形右键几何中心应同步更新");
    assert.equal(ctx.findSnappedShapeAtScreenPoint({ x: 210, y: 170 }), null, "旧圆位置不再误命中");
    const hitMovedCircle = ctx.findSnappedShapeAtScreenPoint({ x: 340, y: 245 });
    assert.equal(hitMovedCircle, hitCircle, "新圆位置右键应准确命中移动后的圆");

    // 移动后的圆右键切虚线，新生成的虚线圆必须保留在新位置而非跳回旧位置
    state.lastSnappedEntry = hitMovedCircle;
    fakeSnapPill.hidden = false;
    ctx.applySnapPillAction("dashed");
    const dashedCircleEntry = Array.from(state.snappedShapeMap.values()).find((e) => e.shapeScreen.kind === "circle" && e.shapeScreen.dashed);
    assert.ok(dashedCircleEntry && Math.abs(dashedCircleEntry.shapeScreen.cx - 340) < 1.5, "移动后再切虚线应保持在新位置");

    // 3. 右键点出菜单后点击「拖动位置」，再用左键拖动三角形 (-60, +30)
    state.lastSnappedEntry = hitTri;
    fakeSnapPill.hidden = false;
    ctx.applySnapPillAction("move");
    assert.equal(fakeSnapPill.hidden, true, "点击「拖动位置」后右键菜单应隐藏");
    assert.equal(state.armedShapeMoveEntry, hitTri, "点击「拖动位置」后应进入图形待拖动状态");
    assert.equal(ctx.isScreenPointOnShapeEntry({ x: 580, y: 230 }, hitTri), true);

    const beforeTriBox = triStroke.getBBox();
    const lastTriMoveCmdCount = dispatched.length;
    ctx.beginShapeDrag({ pointerId: 12, clientX: 580, clientY: 230 }, hitTri, { mode: "left", fromArmedMove: true });
    ctx.updateShapeDrag({ pointerId: 12, clientX: 520, clientY: 260 });
    ctx.finishShapeDrag({ pointerId: 12, clientX: 520, clientY: 260 });
    assert.equal(state.armedShapeMoveEntry, null, "左键拖放完成后应自动退出待拖动状态回到绘图");
    const afterTriBox = triStroke.getBBox();
    assert.ok(Math.abs((afterTriBox.x - beforeTriBox.x) - (-60)) < 1.5, "三角形 X 坐标应平移 -60");
    assert.ok(Math.abs((afterTriBox.y - beforeTriBox.y) - 30) < 1.5, "三角形 Y 坐标应平移 +30");

    // 4. 模拟 Ctrl+Z 撤销平移：findSnappedShapeAtScreenPoint 自动通过 syncSnappedEntryGeometry 追回原位
    const triMoveCmd = dispatched[lastTriMoveCmdCount];
    assert.ok(triMoveCmd && typeof triMoveCmd.unapply === "function", "平移应派发可撤销 TransformElementCommand");
    triMoveCmd.unapply(fakeEditor);
    const hitRestoredTri = ctx.findSnappedShapeAtScreenPoint({ x: 580, y: 230 });
    assert.equal(hitRestoredTri, hitTri, "撤销平移后在原位置右键应重新命中三角形");

    // 5. 模拟保存重载（清空 snappedShapeMap）：圆、三角形、直角坐标系均可通过兜底识别右键命中
    const axesFactory = ctx.resolveStrokeFactory("axes", true, { shape: "axes", dashed: false, thickness: 3, color: "#1c242b" });
    const ab = axesFactory({ pos: jd.Vec2.of(760, 120), width: 3, color: jd.Color4.black, time: 0 }, vp);
    ab.addPoint({ pos: jd.Vec2.of(1040, 380), width: 3, color: jd.Color4.black, time: 40 });
    const axesStroke = ab.build();
    liveElems.push(axesStroke);
    assert.ok(state.snappedShapeMap.has(axesStroke.getId()), "直绘直角坐标系应登记到 snappedShapeMap 支持右键拖动");

    state.snappedShapeMap.clear();
    const reloadTri = ctx.findSnappedShapeAtScreenPoint({ x: 580, y: 230 });
    assert.ok(reloadTri && reloadTri.shapeScreen.kind === "triangle", "重载后的三角形右键应兜底命中");
    const reloadCircle = ctx.findSnappedShapeAtScreenPoint({ x: 340, y: 245 });
    assert.ok(reloadCircle && reloadCircle.shapeScreen.kind === "circle", "重载后的虚线圆右键应兜底命中");
    const reloadAxes = ctx.findSnappedShapeAtScreenPoint({ x: 900, y: 250 });
    assert.ok(reloadAxes && reloadAxes.shapeScreen.kind === "axes", "重载后的直角坐标系右键应兜底命中");
  });

  it("15. 两条垂直箭头轻提示生成直角坐标系，支持一键替换、暂不防骚扰及坐标系拖动", () => {
    const vm = require("node:vm");
    const { functionSource } = require("./test_eagle_source");
    const html = fs.readFileSync(path.join(__dirname, "whiteboard", "index.html"), "utf8");
    const css = fs.readFileSync(path.join(__dirname, "whiteboard", "whiteboard.css"), "utf8");
    const wbJs = fs.readFileSync(path.join(__dirname, "whiteboard", "whiteboard.js"), "utf8");
    const jsdrawSrc = fs.readFileSync(path.join(__dirname, "vendor", "js-draw", "js-draw.bundle.js"), "utf8");

    assert.ok(html.includes('id="wbAxesPrompt"'), "白板页面应包含垂直双箭头轻提示浮层 #wbAxesPrompt");
    assert.ok(html.includes('data-axes-action="create"') && html.includes('data-axes-action="dismiss"'), "轻提示应提供「生成坐标系」与「暂不」按钮");
    assert.ok(css.includes(".wb-axes-prompt"), "whiteboard.css 应定义 .wb-axes-prompt 样式");

    // 1. 纯几何检测：十字交叉、第一象限 L 形、T 形均命中；平行、斜交、远离或过短均不误触发
    const crossRes = engine.detectPerpendicularAxesFromArrows(
      { kind: "arrow", start: { x: 100, y: 300 }, end: { x: 420, y: 302 } },
      { kind: "arrow", start: { x: 260, y: 440 }, end: { x: 258, y: 140 } },
    );
    assert.ok(crossRes && crossRes.axesShape.kind === "axes", "十字垂直双箭头应识别为可生成坐标系");
    assert.ok(Math.abs(crossRes.origin.x - 259) < 2 && Math.abs(crossRes.origin.y - 301) < 2);
    assert.ok(crossRes.axesShape.minX < crossRes.origin.x && crossRes.axesShape.maxX > crossRes.origin.x);
    assert.ok(crossRes.axesShape.minY < crossRes.origin.y && crossRes.axesShape.maxY > crossRes.origin.y);

    const lRes = engine.detectPerpendicularAxesFromArrows(
      { kind: "arrow", start: { x: 144, y: 380 }, end: { x: 420, y: 380 } },
      { kind: "arrow", start: { x: 150, y: 386 }, end: { x: 150, y: 140 } },
    );
    assert.ok(lRes && lRes.axesShape.kind === "axes", "第一象限 L 形垂直双箭头应识别成功");
    assert.equal(Math.round(lRes.axesShape.minX), Math.round(lRes.origin.x), "微小出头应规整为利落 L 原点");
    assert.equal(Math.round(lRes.axesShape.maxY), Math.round(lRes.origin.y), "微小出头应规整为利落 L 原点");

    assert.equal(
      engine.detectPerpendicularAxesFromArrows(
        { kind: "arrow", start: { x: 100, y: 200 }, end: { x: 300, y: 200 } },
        { kind: "arrow", start: { x: 100, y: 240 }, end: { x: 300, y: 240 } },
      ),
      null,
      "平行双箭头不应触发坐标系提示",
    );
    assert.equal(
      engine.detectPerpendicularAxesFromArrows(
        { kind: "arrow", start: { x: 100, y: 300 }, end: { x: 300, y: 300 } },
        { kind: "arrow", start: { x: 160, y: 380 }, end: { x: 260, y: 220 } },
      ),
      null,
      "非垂直斜交箭头不应触发坐标系提示",
    );
    assert.equal(
      engine.detectPerpendicularAxesFromArrows(
        { kind: "arrow", start: { x: 100, y: 300 }, end: { x: 300, y: 300 } },
        { kind: "arrow", start: { x: 500, y: 400 }, end: { x: 500, y: 160 } },
      ),
      null,
      "相距过远的垂直箭头不应触发坐标系提示",
    );

    // 2. 真实 js-draw 集成：画两条垂直箭头 -> 轻提示出现 -> 点击生成坐标系 -> 右键拖动坐标系位置
    const mkClassList = () => {
      const set = new Set();
      return {
        add(c) { set.add(c); },
        remove(c) { set.delete(c); },
        toggle(c, force) {
          if (force === undefined) { if (set.has(c)) set.delete(c); else set.add(c); }
          else if (force) set.add(c);
          else set.delete(c);
        },
        contains(c) { return set.has(c); },
      };
    };
    const mkEl = () => ({
      style: {},
      hidden: true,
      clientWidth: 1200,
      clientHeight: 800,
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 1200, height: 800 }),
      getContext: () => ({}),
      setAttribute: () => {},
      addEventListener: () => {},
      classList: mkClassList(),
      appendChild() {},
      replaceChildren() {},
      querySelector() { return null; },
      querySelectorAll() { return []; },
    });
    const jdSandbox = {
      addEventListener: () => {},
      removeEventListener: () => {},
      document: {
        createElement: mkEl,
        createElementNS: mkEl,
        head: { appendChild: () => {} },
        body: mkEl(),
        addEventListener: () => {},
        querySelector: () => null,
        querySelectorAll: () => [],
        readyState: "complete",
      },
      navigator: { userAgent: "node", languages: ["zh-CN"] },
      performance: { now: () => Date.now() },
      NodeList: Array,
      HTMLElement() {},
      console,
      Math, Number, Array, Object, String, Boolean, Set, Map, WeakMap, RegExp, Error, Promise, Date, JSON,
      Float32Array, Uint8Array, Int32Array,
      isFinite, isNaN, parseFloat, parseInt,
      setTimeout, clearTimeout,
      requestAnimationFrame: (fn) => setTimeout(fn, 16),
      cancelAnimationFrame: clearTimeout,
    };
    jdSandbox.globalThis = jdSandbox;
    jdSandbox.window = jdSandbox;
    jdSandbox.self = jdSandbox;
    vm.runInNewContext(jsdrawSrc, jdSandbox);
    const jd = jdSandbox.jsdraw;

    const vp = new jd.Viewport(() => {});
    vp.updateScreenSize(jd.Vec2.of(1200, 800));
    const liveElems = [];
    const dispatched = [];
    const fakeEditor = {
      viewport: vp,
      image: {
        getAllElements: () => liveElems,
        lookupElement: (id) => liveElems.find((e) => e.getId?.() === id) || null,
        findParent: (el) => (liveElems.includes(el) ? {
          remove() {
            const idx = liveElems.indexOf(el);
            if (idx >= 0) liveElems.splice(idx, 1);
          },
        } : null),
        removeElementDirectly(el) {
          const idx = liveElems.indexOf(el);
          if (idx >= 0) { liveElems.splice(idx, 1); return true; }
          return false;
        },
        addComponentDirectly(el) {
          if (!liveElems.includes(el)) liveElems.push(el);
        },
        onDestroyElement() {},
        onElementAdded() {},
      },
      display: {
        flatten() {},
        getWetInkRenderer: () => ({
          clear() {}, pushTransform() {}, popTransform() {},
          startObject() {}, endObject() {}, drawPath() {},
          getCanvasToScreenTransform: () => vp.canvasToScreenTransform,
          isTooSmallToRender: () => false,
        }),
      },
      clearWetInk() {},
      queueRerender: () => Promise.resolve(),
      dispatch(cmd) {
        dispatched.push(cmd);
        const list = Array.isArray(cmd?.commands) ? cmd.commands : [cmd];
        for (const sub of list) {
          if (sub && typeof sub.apply === "function") sub.apply(fakeEditor);
        }
      },
    };
    const fakeStage = mkEl();
    const fakeHost = { querySelector: () => fakeStage };
    const fakeAxesPrompt = mkEl();
    const state = {
      editor: fakeEditor,
      keyHold: { shift: false },
      snappedShapeMap: new Map(),
      shapeAnchorMap: new Map(),
      lastSnappedEntry: null,
      snapPillAnchorCanvas: null,
      snapPillTimer: null,
      armedShapeMoveEntry: null,
      shapeDrag: { active: false, mode: null, entry: null, pointerId: null, startClientX: 0, startClientY: 0, startCanvas: null, curCanvas: null, dxCanvas: 0, dyCanvas: 0, moved: false, detached: false, wasFromSnapPill: false, wasFromArmedMove: false },
      suppressContextMenuUntil: 0,
      axesPrompt: { visible: false, arrowA: null, arrowB: null, pairKey: "", originCanvas: null, timer: null, checkTimer: null, hovering: false },
      dismissedAxesPairs: new Set(),
      questionCardElement: null,
    };

    const helperNames = [
      "resolveStrokeFactory",
      "createDirectShapeStrokeFactory",
      "convertShapeScreenToCanvas",
      "snapshotElementBBox",
      "translateShapeGeometry",
      "registerSnappedShape",
      "syncSnappedEntryGeometry",
      "pointToCanvasSegmentDist",
      "distanceToShapeCanvas",
      "isPointInsideClosedShape",
      "extractPartPointsCanvas",
      "inferStraightLineEntryFromElement",
      "inferAxesEntryFromElement",
      "inferClosedShapeEntryFromElement",
      "scaleShapeCoordinates",
      "findSnappedShapeAtScreenPoint",
      "getCanvasHitPointFromClient",
      "setShapeMoveHover",
      "clearArmedShapeMove",
      "translateSnappedEntryBy",
      "renderShapeDragWetInk",
      "resetShapeDragState",
      "restoreDetachedDragElement",
      "cancelShapeDrag",
      "beginShapeDrag",
      "updateShapeDrag",
      "finishShapeDrag",
      "hideSnapPill",
      "arrowShapeToScreen",
      "findPerpendicularArrowCandidate",
      "hideAxesPrompt",
      "positionAxesPrompt",
      "armAxesPromptAutoHide",
      "showAxesPrompt",
      "dismissAxesPrompt",
      "confirmCreateAxesFromPrompt",
    ];
    const helperSrc = helperNames.map((n) => functionSource(wbJs, n)).join("\n");
    const ctx = {
      state,
      els: { axesPrompt: fakeAxesPrompt, snapPill: mkEl(), canvasStage: fakeStage, canvasHost: fakeHost },
      window: { jsdraw: jd, WhiteboardInkEngine: engine },
      isQuestionCardComponent: () => false,
      hexToColor4: () => jd.Color4.black,
      ensureLaserLoop: () => {},
      triggerFxRipple: () => {},
      schedulePerpendicularAxesCheck: () => {},
      showToast: () => {},
      setTimeout,
      clearTimeout,
      Math, Number, Array, Set, Map, Date, Infinity, Boolean, Promise,
    };
    vm.runInNewContext(helperSrc, ctx);

    // 绘制两条垂直交叉箭头
    const arrowFactory = ctx.resolveStrokeFactory("arrow", true, { shape: "arrow", dashed: false, thickness: 3, color: "#1c242b" });
    const ab1 = arrowFactory({ pos: jd.Vec2.of(140, 320), width: 3, color: jd.Color4.black, time: 0 }, vp);
    ab1.addPoint({ pos: jd.Vec2.of(460, 320), width: 3, color: jd.Color4.black, time: 30 });
    const arrow1 = ab1.build();
    liveElems.push(arrow1);

    const ab2 = arrowFactory({ pos: jd.Vec2.of(300, 460), width: 3, color: jd.Color4.black, time: 50 }, vp);
    ab2.addPoint({ pos: jd.Vec2.of(300, 160), width: 3, color: jd.Color4.black, time: 80 });
    const arrow2 = ab2.build();
    liveElems.push(arrow2);

    const arrow2Entry = state.snappedShapeMap.get(arrow2.getId());
    const cand = ctx.findPerpendicularArrowCandidate(arrow2Entry);
    assert.ok(cand && cand.detection.axesShape.kind === "axes", "画完第二条垂直箭头应检出可生成坐标系候选");

    // 轻提示出现
    ctx.showAxesPrompt(cand);
    assert.equal(fakeAxesPrompt.hidden, false, "垂直双箭头应弹出温和提示浮层");
    assert.equal(state.axesPrompt.visible, true);

    // 点「暂不」后不再重复骚扰同一对箭头
    ctx.dismissAxesPrompt({ remember: true });
    assert.equal(fakeAxesPrompt.hidden, true);
    assert.equal(ctx.findPerpendicularArrowCandidate(arrow2Entry), null, "用户点暂不后不应重复提醒同一对箭头");

    // 清除忽略记忆并点击「生成坐标系」：两条箭头原子替换为单个可移动直角坐标系
    state.dismissedAxesPairs.clear();
    const cand2 = ctx.findPerpendicularArrowCandidate(arrow2Entry);
    ctx.showAxesPrompt(cand2);
    const axesEntry = ctx.confirmCreateAxesFromPrompt();
    assert.ok(axesEntry && axesEntry.shapeScreen.kind === "axes", "确认后应生成直角坐标系并登记");
    assert.equal(fakeAxesPrompt.hidden, true, "生成后应自动收起轻提示");
    assert.equal(liveElems.includes(arrow1), false, "原水平箭头应被替换");
    assert.equal(liveElems.includes(arrow2), false, "原垂直箭头应被替换");
    assert.equal(liveElems.includes(axesEntry.element), true, "新直角坐标系应写入画布");

    // 右键命中坐标轴并拖动 (+90, -40)
    const hitAxes = ctx.findSnappedShapeAtScreenPoint({ x: 300, y: 220 });
    assert.equal(hitAxes, axesEntry, "右键点击生成的坐标系纵轴应命中该坐标系");
    const beforeAxesBox = axesEntry.element.getBBox();
    ctx.beginShapeDrag({ pointerId: 21, clientX: 300, clientY: 220 }, hitAxes, { mode: "right" });
    ctx.updateShapeDrag({ pointerId: 21, clientX: 390, clientY: 180 });
    ctx.finishShapeDrag({ pointerId: 21, clientX: 390, clientY: 180 });
    const afterAxesBox = axesEntry.element.getBBox();
    assert.ok(Math.abs((afterAxesBox.x - beforeAxesBox.x) - 90) < 1.5, "坐标系应支持整体向右拖动 +90");
    assert.ok(Math.abs((afterAxesBox.y - beforeAxesBox.y) - (-40)) < 1.5, "坐标系应支持整体向上拖动 -40");
    assert.ok(Math.abs(axesEntry.shapeScreen.origin.x - 390) < 2 && Math.abs(axesEntry.shapeScreen.origin.y - 280) < 2, "坐标系原点与锚点应随拖动同步更新");
    assert.equal(ctx.findSnappedShapeAtScreenPoint({ x: 390, y: 280 }), axesEntry, "拖动后的新原点位置右键仍可再次命中并拖动");
    ctx.hideAxesPrompt();
  });

  it("16. #87 P0 参数化几何：圆内接三角形跨笔划识别、圆周约束拖拽、正三角形吸附与 SVG 无损持久化", () => {
    const cx = 300;
    const cy = 260;
    const r = 100;
    const circle = { kind: "circle", cx, cy, rx: r, ry: r };
    const ptAt = (deg) => {
      const a = (deg * Math.PI) / 180;
      return { x: cx + Math.cos(a) * r, y: cy + Math.sin(a) * r };
    };
    const pA = ptAt(0);
    const pB = ptAt(110);
    const pC = ptAt(235);
    const chords = [
      { id: "l1", shape: { kind: "line", start: pA, end: pB } },
      { id: "l2", shape: { kind: "line", start: pB, end: pC } },
      { id: "l3", shape: { kind: "line", start: pC, end: pA } },
    ];
    const detected = engine.detectInscribedPolygonOnCircle(circle, chords, 10);
    assert.ok(detected && detected.shape.kind === "inscribedPolygon", "三条圆周闭环弦应识别为圆内接多边形");
    assert.equal(detected.shape.angles.length, 3);
    assert.equal(detected.shape.label, "圆内接三角形");
    assert.equal(detected.consumedItems.length, 3);

    // 拖动顶点 v:1，顶点必须严格被约束在圆周上，且按住 Shift 可吸附至精确正三角形 (120°)
    const handles = engine.getParametricHandles(detected.shape);
    assert.equal(handles.length, 3);
    const dragOut = engine.applyParametricHandleDrag(
      detected.shape,
      "v:1",
      { x: cx - 180, y: cy + 280 }, // 远离圆周的拖拽目标点
      { shiftKey: false },
    );
    const movedVerts = engine.inscribedPolygonVertices(dragOut.shape);
    movedVerts.forEach((v) => {
      assert.ok(Math.abs(Math.hypot(v.x - cx, v.y - cy) - r) < 1e-4, "拖拽后的顶点必须严格落在圆周上");
    });

    // 当顶点角度落到接近 120°/240° 位置时应给出正三角形吸附提示
    const nearEqui = { kind: "inscribedPolygon", label: "圆内接三角形", cx, cy, r, angles: [0, (119 * Math.PI) / 180, (240 * Math.PI) / 180] };
    const snapped = engine.applyParametricHandleDrag(nearEqui, "v:1", ptAt(120.5), { shiftKey: true });
    assert.equal(snapped.hint, "近似正三角形");

    // 顶点拖向另一顶点重合时检测退化
    const degDrag = engine.applyParametricHandleDrag(nearEqui, "v:1", ptAt(1), { shiftKey: false });
    assert.equal(degDrag.degenerate, true, "两顶点重合应标记退化");

    // SVG data-wb-shape 无损往返序列化
    const toSave = { ...detected.shape, showLabels: true, dashed: true };
    const json = engine.serializeParametricShape(toSave);
    assert.ok(json && json.includes("inscribedPolygon"));
    const restored = engine.deserializeParametricShape(json);
    assert.equal(restored.kind, "inscribedPolygon");
    assert.equal(restored.showLabels, true);
    assert.equal(restored.dashed, true);
    assert.equal(restored.angles.length, 3);
    assert.equal(restored.vertices.length, 3);
  });

  it("17. #70 / #79 / #86 白板综合修复校验（4图全显、HiDPI、防误缩放、笔压校准、滑块无卡顿与套索 Ctrl+C/V）", () => {
    const html = fs.readFileSync(path.join(__dirname, "whiteboard", "index.html"), "utf8");
    const css = fs.readFileSync(path.join(__dirname, "whiteboard", "whiteboard.css"), "utf8");
    const wbJs = fs.readFileSync(path.join(__dirname, "whiteboard", "whiteboard.js"), "utf8");

    // #70: 去掉 3 图上限截断、HiDPI 瓦片清晰度、居中重读 liveStageW、Ctrl+0 防误触、懒加载伴学设置与 0 笔迹跳过重 PNG
    assert.doesNotMatch(wbJs, /extractVisibleQuestionMedia\([^)]*\)\.slice\(0,\s*3\)/, "不得再截断超过 3 张的题目配图");
    assert.match(wbJs, /cacheProps\.maxScale\s*=\s*Math\.min\(1,\s*1\.05\s*\/\s*dpr\)/, "应修复 Windows HiDPI 下 RenderingCache 瓦片分辨率");
    assert.match(wbJs, /const liveStageW\s*=/, "异步贴卡后应重读实时舞台宽度居中");
    assert.doesNotMatch(wbJs, /if \(lower === '0'\)\s*\{[^}]*fitAllContentToView/, "不得再监听裸 0 键触发全屏缩放打断写字");
    assert.match(wbJs, /ctrlKey === '0'[\s\S]*?fitAllContentToView\(\{\s*fromShortcut:\s*true\s*\}\)/, "适应视图快捷键应改为 Ctrl+0");
    assert.match(wbJs, /skipHeavyPreview\s*=\s*Boolean\(markQuestionPlaced && strokeCount === 0\)/, "首开 0 笔迹自动贴题应跳过耗时二次 PNG 合成");
    assert.doesNotMatch(html, /<script[^>]*companion-plugin-settings\.js/, "首屏不应同步阻塞加载 90KB 伴学设置脚本");
    assert.match(wbJs, /function ensureCompanionPluginSettingsLoaded/, "应按需懒加载 companion-plugin-settings.js");

    // #79: 乱划核心裁剪、通用数位板压感校准、去双 presenter 竞争、侧键位掩码、滑块轻量 rAF 与工具光标
    const scribble = makeScribblePoints(220, 180, 90, 34, 5, 0);
    const scRes = engine.detectScratchEraseGesture(scribble, { durationMs: 600 });
    assert.equal(scRes.detected, true);
    assert.ok(scRes.coreBBox && scRes.hitPoints.length > 0, "乱划检测应输出裁尾后的核心命中区");

    // 窄硬件压感区间（0.12..0.72）自适应校准：重压 0.70 经校准后应显著粗于未校准值
    const rawMidHeavy = engine.computeStylusWidthFactor(0.70, { curve: "standard" });
    const calMidHeavy = engine.computeStylusWidthFactor(0.70, { curve: "standard", calibratedMin: 0.12, calibratedMax: 0.72 });
    assert.ok(calMidHeavy > rawMidHeavy * 1.15, "窄压感区间数位板经自动校准后应恢复饱满笔锋动态范围");

    // 平坦 0.5 pen 通道应自动触发 autoVelocityFallback
    const penTracker = engine.createStylusTelemetryTracker();
    penTracker.record({ pointerType: "pen", pressure: 0.5, timeStamp: 100, isDown: true });
    for (let i = 1; i <= 14; i += 1) {
      penTracker.record({ pointerType: "pen", pressure: 0.5, timeStamp: 100 + i * 8, isMove: true });
    }
    assert.equal(penTracker.getState().autoVelocityFallback, true, "数位笔恒定 0.5 压感时应自动开启笔速模拟兜底");

    assert.match(wbJs, /\(evt\.buttons & 2\) !== 0 \|\| \(evt\.buttons & 32\) !== 0/, "数位笔侧键/尾擦应使用位掩码检测");
    assert.match(wbJs, /function updatePenSizeSliderPreviewLightweight/, "粗细滑块应采用 O(1) 轻量 rAF 预览");
    assert.match(css, /scrollbar-gutter:\s*stable/, "笔刷面板应稳定滚动条占位防止拖拽闪烁");
    assert.match(css, /\.wb-canvas-stage\[data-tool\^="pen-"\]/, "应为各画笔/橡皮/套索/平移工具配置定制光标");

    // #86: 套索「复制」/「再放一份」/「粘贴」拆分与 Ctrl+C/V/X/D
    assert.ok(html.includes('data-lasso-action="copy"'), "套索条应提供独立「复制」按钮");
    assert.ok(html.includes('data-lasso-action="duplicate-offset"'), "套索条应保留「再放一份」错位复制按钮");
    assert.ok(html.includes('data-lasso-action="paste"'), "套索条应提供「粘贴」按钮");
    assert.match(wbJs, /function copyElementsToCanvasClipboard/);
    assert.match(wbJs, /function pasteCanvasClipboardAt/);
    assert.match(wbJs, /application\/x-tiyouju-wb/);
  });

  it("18. #93 轻回锋向量识别：保留末尾 4px 回锋、过滤 1.5px 抖动与停顿/L形/中段折返", () => {
    // 1. 200px 直线 + 末尾 4px 轻回锋（夹角 140°） -> arrow (mildFlick: true)
    const shaft = makeLinePoints(100, 200, 300, 200, 26, 0.8);
    const tip = shaft[shaft.length - 1];
    const rad140 = (140 * Math.PI) / 180;
    const flick4 = [
      { x: tip.x + Math.cos(rad140) * 2.0, y: tip.y + Math.sin(rad140) * 2.0 },
      { x: tip.x + Math.cos(rad140) * 4.0, y: tip.y + Math.sin(rad140) * 4.0 },
    ];
    const resMild = engine.recognizeShape(shaft.concat(flick4));
    assert.ok(resMild, "200px 直线 + 4px 轻回锋应识别成功");
    assert.equal(resMild.kind, "arrow", "4px 轻回锋应识别为向量/箭头");
    assert.equal(resMild.mildFlick, true, "轻回锋档位应标记 mildFlick=true");
    assert.ok(
      Array.isArray(resMild.alternatives) && resMild.alternatives.some((a) => a.kind === "line"),
      "轻回锋向量应在 alternatives 中保留直线候选",
    );

    // 2. 1.5px 抖动 -> 仍是直线
    const jitter15 = [
      { x: tip.x + Math.cos(rad140) * 1.5, y: tip.y + Math.sin(rad140) * 1.5 },
    ];
    const resJitter = engine.recognizeShape(shaft.concat(jitter15));
    assert.ok(resJitter && resJitter.kind === "line", `1.5px 纯抖动应判为直线，实际=${resJitter?.kind}`);

    // 3. 直线末尾停顿抖动（无方向折返） -> 仍是直线
    const pauseTail = [];
    for (let i = 0; i < 6; i += 1) {
      pauseTail.push({ x: tip.x + (i % 2 ? 0.4 : -0.3), y: tip.y + (i % 2 ? -0.3 : 0.4) });
    }
    const resPause = engine.recognizeShape(shaft.concat(pauseTail));
    assert.ok(resPause && resPause.kind === "line", `末尾停顿应保持直线，实际=${resPause?.kind}`);

    // 4. L 形折线（90° 正常转折） -> 不误判为箭头
    const lShape = makeLinePoints(100, 160, 240, 160, 16, 0.5)
      .concat(makeLinePoints(240, 160, 240, 260, 12, 0.5).slice(1));
    const resL = engine.recognizeShape(lShape);
    assert.notEqual(resL?.kind, "arrow", "L 形折线不得误判为箭头");

    // 5. 明显回勾 -> 仍识别为箭头且 mildFlick=false（静默）
    const bigBarb = makeLinePoints(300, 200, 272, 182, 8, 0.4).slice(1);
    const resObvious = engine.recognizeShape(shaft.concat(bigBarb));
    assert.ok(resObvious && resObvious.kind === "arrow");
    assert.equal(resObvious.mildFlick, false, "明显回勾应走静默档位 mildFlick=false");

    // 6. 中段抖动折返后继续前行 -> 不误判为箭头
    const midLeft = makeLinePoints(100, 200, 190, 200, 12, 0.4);
    const midKink = [{ x: 185, y: 196 }, { x: 192, y: 200 }];
    const midRight = makeLinePoints(192, 200, 300, 200, 14, 0.4).slice(1);
    const resMid = engine.recognizeShape(midLeft.concat(midKink, midRight));
    assert.notEqual(resMid?.kind, "arrow", "笔画中段回折后继续前行不得触发末尾回锋箭头");

    // 7. 前端 toast 与双向兜底按钮文案核验
    const wbJs = fs.readFileSync(path.join(__dirname, "whiteboard", "whiteboard.js"), "utf8");
    assert.ok(wbJs.includes("已识别为向量 · 若要直线按 Ctrl+Z"), "轻回锋应给出可撤销 toast 提示");
    assert.ok(wbJs.includes("'改成直线' : '改成向量'"), "微调浮条应提供双向「改成直线 / 改成向量」兜底");
  });

  it("19. #98 小弧 vs 直线尺度无关重构：48 组 R×θ 网格、50 直线反例、30 折角、标角先验与缩放无关", () => {
    // 1. 48 组网格：R ∈ {15,20,25,30,40,50,60,80} × θ ∈ {30°,45°,60°,90°,120°,150°}
    const radii = [15, 20, 25, 30, 40, 50, 60, 80];
    const sweepsDeg = [30, 45, 60, 90, 120, 150];
    for (const R of radii) {
      for (const deg of sweepsDeg) {
        const sweepRad = (deg * Math.PI) / 180;
        const startAng = -0.35;
        const steps = Math.max(8, Math.round(deg / 4));
        const pts = [];
        for (let i = 0; i <= steps; i += 1) {
          const a = startAng + (sweepRad * i) / steps;
          pts.push({ x: 240 + Math.cos(a) * R, y: 220 + Math.sin(a) * R });
        }
        const rec = engine.recognizeShape(pts);
        assert.ok(rec, `R=${R}, θ=${deg}° 应被识别`);
        assert.equal(rec.kind, "arc", `R=${R}, θ=${deg}° 应识别为圆弧，实际=${rec.kind}`);
        const rErr = Math.abs(rec.r - R) / R;
        const sweepErrDeg = Math.abs((Math.abs(rec.sweepAngle) * 180) / Math.PI - deg);
        assert.ok(rErr < 0.05, `R=${R}, θ=${deg}° 半径误差应 <5%，实际=${(rErr * 100).toFixed(2)}%`);
        assert.ok(sweepErrDeg < 8, `R=${R}, θ=${deg}° 扫角误差应 <8°，实际=${sweepErrDeg.toFixed(2)}°`);
      }
    }

    // 稀疏 4 点小弧也能经重采样稳定识别
    const sparseArc = [0, 1, 2, 3].map((i) => {
      const a = (i / 3) * (Math.PI / 2);
      return { x: 200 + Math.cos(a) * 20, y: 200 + Math.sin(a) * 20 };
    });
    const sparseRec = engine.recognizeShape(sparseArc);
    assert.ok(sparseRec && sparseRec.kind === "arc", `4 点稀疏小弧应重采样后识别为圆弧，实际=${sparseRec?.kind}`);

    // 2. 反例测试：50 条手画直线（含 2~4px 正常手抖），0 条误判为弧
    let falseArcOnLine = 0;
    for (let k = 0; k < 50; k += 1) {
      const len = 55 + (k % 10) * 22;
      const ang = ((k * 17) % 170) * (Math.PI / 180);
      const jitter = 2.0 + (k % 5) * 0.45;
      const x1 = 150 + Math.cos(ang) * len;
      const y1 = 150 + Math.sin(ang) * len;
      const pts = makeLinePoints(150, 150, x1, y1, 24, jitter);
      const rec = engine.recognizeShape(pts);
      if (rec && rec.kind === "arc") falseArcOnLine += 1;
    }
    assert.equal(falseArcOnLine, 0, `50 条抖动直线中误判为圆弧数必须为 0，实际=${falseArcOnLine}`);

    // 3. 30 例直角/钝角/锐角折线：不误判为圆弧
    let falseArcOnCorner = 0;
    const cornerAngles = [55, 70, 90, 110, 125, 140];
    for (let k = 0; k < 30; k += 1) {
      const armLen = 45 + (k % 5) * 18;
      const angDeg = cornerAngles[k % cornerAngles.length];
      const baseAng = (k * 11 * Math.PI) / 180;
      const mid = { x: 200, y: 200 };
      const p0 = { x: mid.x + Math.cos(baseAng) * armLen, y: mid.y + Math.sin(baseAng) * armLen };
      const p2 = {
        x: mid.x + Math.cos(baseAng + (angDeg * Math.PI) / 180) * armLen,
        y: mid.y + Math.sin(baseAng + (angDeg * Math.PI) / 180) * armLen,
      };
      const pts = makeLinePoints(p0.x, p0.y, mid.x, mid.y, 12, 0.5)
        .concat(makeLinePoints(mid.x, mid.y, p2.x, p2.y, 12, 0.5).slice(1));
      const rec = engine.recognizeShape(pts);
      if (rec && rec.kind === "arc") falseArcOnCorner += 1;
    }
    assert.equal(falseArcOnCorner, 0, `30 例尖角/直角/钝角折线不得误判为圆弧，实际=${falseArcOnCorner}`);

    // 4. 标角场景先验：两条相交射线顶点旁的小弧触发 angleContext 与角标签候选
    const ctxSegs = [
      { start: { x: 100, y: 200 }, end: { x: 280, y: 200 } },
      { start: { x: 100, y: 200 }, end: { x: 220, y: 80 } },
    ];
    const angleArcPts = [];
    for (let i = 0; i <= 14; i += 1) {
      const a = -(Math.PI / 4) * (i / 14);
      angleArcPts.push({ x: 100 + Math.cos(a) * 28, y: 200 + Math.sin(a) * 28 });
    }
    const angleRec = engine.recognizeShape(angleArcPts, { contextSegments: ctxSegs });
    assert.ok(angleRec && angleRec.kind === "arc", "标角弧应识别为圆弧");
    assert.equal(angleRec.angleContext, true, "靠近两条射线交点的弧应命中标角场景先验");
    assert.ok(Array.isArray(angleRec.angleLabelCandidates) && angleRec.angleLabelCandidates.includes("∠1"));

    // 5. 缩放一致性（#98 H）：50%/100%/200% 下书写轮廓最小半径不随 0.22/effScale 漂移
    const sampleStroke = [
      { x: 0, y: 0, width: 1.0, time: 0 },
      { x: 12, y: 0, width: 0.4, time: 20 },
      { x: 24, y: 0, width: 0.4, time: 40 },
    ];
    const out50 = engine.computeWritingStrokeOutline(sampleStroke, { nib: "fountain", scale: 0.5, isFinal: true });
    const out100 = engine.computeWritingStrokeOutline(sampleStroke, { nib: "fountain", scale: 1.0, isFinal: true });
    const out200 = engine.computeWritingStrokeOutline(sampleStroke, { nib: "fountain", scale: 2.0, isFinal: true });
    assert.ok(out50 && out100 && out200);
    const engineSrc = fs.readFileSync(path.join(__dirname, "whiteboard", "whiteboard-ink-engine.js"), "utf8");
    assert.ok(!engineSrc.includes("0.22 / effScale"), "minR 不得再除以 effScale 造成缩放漂移");
  });

  it("20. #102 对号 ✓ / 叉号 ×（两笔+一笔）识别、防 + 混淆、扁三角形对抗与直接工具栏图形", () => {
    const makeCheck = (x0, y0, shortDx, shortDy, longDx, longDy, jitter = 0.7) => {
      const corner = { x: x0 + shortDx, y: y0 + shortDy };
      const end = { x: corner.x + longDx, y: corner.y + longDy };
      return makeLinePoints(x0, y0, corner.x, corner.y, 10, jitter)
        .concat(makeLinePoints(corner.x, corner.y, end.x, end.y, 16, jitter).slice(1));
    };

    // 1. 20 种不同大小（30~200px）与倾斜的手写 ✓ -> 全部识别为 check，0 次三角形
    let checkPass = 0;
    let checkTri = 0;
    for (let i = 0; i < 20; i += 1) {
      const scale = 0.45 + i * 0.11;
      const pts = makeCheck(
        100,
        180,
        24 * scale,
        26 * scale + (i % 3) * 3,
        66 * scale + (i % 4) * 5,
        -(58 * scale) + (i % 3) * 4,
        0.5 + (i % 3) * 0.25,
      );
      const rec = engine.recognizeShape(pts);
      if (rec?.kind === "check") checkPass += 1;
      if (rec?.kind === "triangle") checkTri += 1;
    }
    assert.equal(checkPass, 20, `20 次手写对号应全部识别为 check，实际=${checkPass}`);
    assert.equal(checkTri, 0, `20 次手写对号不得有任何一次误判为三角形，实际=${checkTri}`);

    // 2. 极扁对号（高:宽 ≈ 1:4）-> 仍是 check
    const flatCheck = makeCheck(100, 192, 26, 20, 96, -28, 0.5);
    const flatCheckRec = engine.recognizeShape(flatCheck);
    assert.ok(flatCheckRec && flatCheckRec.kind === "check", `扁 1:4 对号应识别为 check，实际=${flatCheckRec?.kind}`);

    // 3. 两笔画叉号 × -> cross
    const strokeA = makeLinePoints(100, 100, 180, 180, 14, 0.8);
    const strokeB = makeLinePoints(182, 102, 102, 182, 14, 0.8);
    const cross2 = engine.recognizeMultiStroke([strokeA, strokeB]);
    assert.ok(cross2 && cross2.kind === "cross", `两笔叉号应识别为 cross，实际=${cross2?.kind}`);

    // 4. 一笔连画叉号 × -> cross
    const cross1Pts = makeLinePoints(100, 100, 180, 180, 12, 0.5)
      .concat(makeLinePoints(180, 180, 180, 100, 10, 0.5).slice(1))
      .concat(makeLinePoints(180, 100, 100, 180, 12, 0.5).slice(1));
    const cross1 = engine.recognizeShape(cross1Pts);
    assert.ok(cross1 && cross1.kind === "cross", `一笔连画叉号应识别为 cross，实际=${cross1?.kind}`);

    // 5. 加号 +（一横一竖）-> 绝不误判成 cross
    const plusH = makeLinePoints(100, 150, 190, 150, 12, 0.5);
    const plusV = makeLinePoints(145, 105, 145, 195, 12, 0.5);
    assert.equal(engine.recognizeMultiStroke([plusH, plusV]), null, "横竖加号 + 不得误判为叉号 ×");
    const plusTiltH = makeLinePoints(100, 145, 190, 155, 12, 0.5);
    const plusTiltV = makeLinePoints(150, 105, 140, 195, 12, 0.5);
    assert.equal(engine.recognizeMultiStroke([plusTiltH, plusTiltV]), null, "微倾 ±6° 的加号 + 也不得误判为 ×");

    // 6. 小三角形（边长 30px）-> 仍是三角形
    const smallTri = makePolygonPoints(
      [{ x: 100, y: 130 }, { x: 130, y: 130 }, { x: 115, y: 104 }],
      { stepsPerEdge: 10, jitter: 0.4 },
    );
    const smallTriRec = engine.recognizeShape(smallTri);
    assert.ok(smallTriRec && smallTriRec.kind === "triangle", `边长 30px 小三角形应仍判为 triangle，实际=${smallTriRec?.kind}`);

    // 7. 对抗样本：扁三角形（高:宽 = 1:3）-> 仍是三角形
    const flatTri = makePolygonPoints(
      [{ x: 100, y: 200 }, { x: 280, y: 200 }, { x: 170, y: 140 }],
      { stepsPerEdge: 16, jitter: 0.8 },
    );
    const flatTriRec = engine.recognizeShape(flatTri);
    assert.ok(flatTriRec && flatTriRec.kind === "triangle", `高宽 1:3 扁三角形应仍判为 triangle，实际=${flatTriRec?.kind}`);

    // 8. 开放钝角折线（120°，首尾相距很远）-> 不得识别成任何闭合体
    const open120 = makeLinePoints(100, 200, 190, 200, 12, 0.5)
      .concat(makeLinePoints(190, 200, 235, 278, 12, 0.5).slice(1));
    const open120Rec = engine.recognizeShape(open120);
    assert.ok(
      !open120Rec || !["triangle", "rect", "quad", "parallelogram", "diamond", "trapezoid", "circle", "ellipse"].includes(open120Rec.kind),
      `开放 120° 折线不得被误判为闭合图形，实际=${open120Rec?.kind}`,
    );

    // 9. 虚线多笔三角形（合并环路点列）-> 仍识别为三角形
    const triVerts = [{ x: 120, y: 260 }, { x: 300, y: 260 }, { x: 210, y: 110 }];
    const dashedTriParts = engine.buildShapeSubpaths({ kind: "triangle", vertices: triVerts, dashed: true }, { dashLen: 14, gapLen: 9 });
    const dashedLoop = [];
    dashedTriParts.forEach((p) => p.points.forEach((pt) => dashedLoop.push(pt)));
    dashedLoop.push(dashedLoop[0]);
    const dashedTriRec = engine.recognizeShape(dashedLoop, { minDimPx: 20 });
    assert.ok(dashedTriRec && dashedTriRec.kind === "triangle", `虚线三角形应仍被识别为 triangle，实际=${dashedTriRec?.kind}`);

    // 10. 工具栏直接生成 check / cross + 序列化无损往返
    const directCheck = engine.buildDirectShape("check", { x: 100, y: 100 }, { x: 180, y: 160 });
    assert.ok(directCheck && directCheck.kind === "check" && directCheck.open === true);
    const checkPaths = engine.buildShapeSubpaths(directCheck);
    assert.equal(checkPaths.length, 1);
    assert.equal(checkPaths[0].closed, false, "对号路径必须是非闭合折线");

    const directCross = engine.buildDirectShape("cross", { x: 100, y: 100 }, { x: 180, y: 180 });
    assert.ok(directCross && directCross.kind === "cross" && directCross.segments.length === 2);
    const crossPaths = engine.buildShapeSubpaths(directCross);
    assert.equal(crossPaths.length, 2, "叉号路径应包含两条交叉线段");

    const rtCheck = engine.deserializeParametricShape(engine.serializeParametricShape(directCheck));
    const rtCross = engine.deserializeParametricShape(engine.serializeParametricShape(directCross));
    assert.equal(rtCheck?.kind, "check");
    assert.equal(rtCheck?.open, true);
    assert.equal(rtCross?.kind, "cross");
    assert.equal(rtCross?.segments?.length, 2);
  });
});
