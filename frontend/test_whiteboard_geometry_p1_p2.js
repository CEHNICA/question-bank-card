'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const engine = require('./whiteboard/whiteboard-ink-engine.js');

const WB_DIR = path.join(__dirname, 'whiteboard');
const wbHtml = fs.readFileSync(path.join(WB_DIR, 'index.html'), 'utf8');
const wbJs = fs.readFileSync(path.join(WB_DIR, 'whiteboard.js'), 'utf8');
const wbCss = fs.readFileSync(path.join(WB_DIR, 'whiteboard.css'), 'utf8');

test('#87 P0 闭环：圆内接多边形解除圆约束、Alt 临时脱离、实时角度读数与重新吸附到圆', () => {
  const cx = 320;
  const cy = 240;
  const r = 100;
  const circle = { kind: 'circle', cx, cy, rx: r, ry: r, r };
  const inscribed = engine.recomputeAnchors({
    kind: 'inscribedPolygon',
    label: '圆内接三角形',
    cx,
    cy,
    r,
    angles: [0, 1.9, 4.1],
    showLabels: true,
    dashed: false,
  });

  // 普通沿圆周拖动：保留圆约束并给出实时角度读数
  const slideRes = engine.applyParametricHandleDrag(
    inscribed,
    'v:1',
    { x: cx + Math.cos(2.3) * 180, y: cy + Math.sin(2.3) * 180 },
    { shiftKey: false, altKey: false },
  );
  assert.equal(slideRes.shape.kind, 'inscribedPolygon');
  assert.match(slideRes.hint, /^沿圆周 \d+°$/, '沿圆周拖动应给出实时圆心角读数');
  assert.notEqual(slideRes.detached, true);

  // 按住 Alt 拖离圆周：临时解绑为自由三角形
  const altDetach = engine.applyParametricHandleDrag(
    inscribed,
    'v:1',
    { x: cx + 220, y: cy + 160 },
    { altKey: true },
  );
  assert.equal(altDetach.detached, true);
  assert.equal(altDetach.shape.kind, 'triangle');
  assert.deepEqual(altDetach.shape.vertices[1], { x: cx + 220, y: cy + 160 });
  assert.ok(altDetach.shape.lastCircle && Math.abs(altDetach.shape.lastCircle.r - r) < 1e-6);

  // 显式「解除圆约束」并反向「重新吸附到圆」
  const unbound = engine.unbindInscribedPolygon(inscribed);
  assert.ok(unbound && unbound.kind === 'triangle' && unbound.vertices.length === 3);
  assert.equal(unbound.showLabels, true);
  assert.deepEqual(unbound.lastCircle, { cx, cy, r });

  const rebound = engine.rebindPolygonToCircle(unbound, circle);
  assert.ok(rebound && rebound.kind === 'inscribedPolygon');
  assert.equal(rebound.angles.length, 3);
  engine.inscribedPolygonVertices(rebound).forEach((v) => {
    assert.ok(Math.abs(Math.hypot(v.x - cx, v.y - cy) - r) < 1e-5, '重吸附后顶点应精确落在圆周上');
  });

  // 退化重合多边形拒绝重吸附
  const collapsed = {
    kind: 'triangle',
    vertices: [{ x: cx + r, y: cy }, { x: cx + r + 0.1, y: cy + 0.1 }, { x: cx - r, y: cy }],
  };
  assert.equal(engine.rebindPolygonToCircle(collapsed, circle), null);
});

test('#87 P1 几何构造：中垂线、三角形高/角平分线/中线/外接圆、圆的切线与直角记号持久化', () => {
  // 1. 线段中垂线
  const seg = { kind: 'line', start: { x: 100, y: 120 }, end: { x: 300, y: 200 } };
  const pb = engine.buildPerpendicularBisector(seg);
  assert.ok(pb && pb.kind === 'line' && pb.dashed === true);
  assert.ok(pb.rightAngleMark && pb.rightAngleMark.vertex);
  const mid = { x: 200, y: 160 };
  assert.ok(Math.hypot(pb.rightAngleMark.vertex.x - mid.x, pb.rightAngleMark.vertex.y - mid.y) < 1e-6);
  const dotPb = (seg.end.x - seg.start.x) * (pb.end.x - pb.start.x)
    + (seg.end.y - seg.start.y) * (pb.end.y - pb.start.y);
  assert.ok(Math.abs(dotPb) < 1e-5, '中垂线应与原线段严格正交');

  // 2. 三角形高、角平分线、中线、外接圆
  const tri = {
    kind: 'triangle',
    vertices: [
      { x: 180, y: 60 },
      { x: 100, y: 260 },
      { x: 340, y: 260 },
    ],
  };
  const alt = engine.buildTriangleAltitude(tri, 0);
  assert.ok(alt && alt.dashed === true && alt.rightAngleMark);
  assert.ok(Math.abs(alt.end.x - 180) < 1e-6 && Math.abs(alt.end.y - 260) < 1e-6, '水平底边的高垂足应精确为 (180, 260)');

  const bis = engine.buildTriangleAngleBisector(tri, 0);
  assert.ok(bis && bis.dashed === true);
  const ab = engine.dist(tri.vertices[0], tri.vertices[1]);
  const ac = engine.dist(tri.vertices[0], tri.vertices[2]);
  const bd = engine.dist(tri.vertices[1], bis.end);
  const dc = engine.dist(tri.vertices[2], bis.end);
  assert.ok(Math.abs(bd / dc - ab / ac) < 1e-5, '角平分线交点应满足角平分线定理 BD/DC = AB/AC');

  const med = engine.buildTriangleMedian(tri, 0);
  assert.ok(med && Math.abs(med.end.x - 220) < 1e-6 && Math.abs(med.end.y - 260) < 1e-6, '中线应精确连向对边中点');

  const circ = engine.buildTriangleCircumcircle(tri);
  assert.ok(circ && circ.kind === 'circle');
  tri.vertices.forEach((v) => {
    assert.ok(Math.abs(Math.hypot(v.x - circ.cx, v.y - circ.cy) - circ.r) < 1e-5, '外接圆应严格经过三顶点');
  });
  const collinear = { kind: 'triangle', vertices: [{ x: 0, y: 0 }, { x: 50, y: 50 }, { x: 100, y: 100 }] };
  assert.equal(engine.buildTriangleCircumcircle(collinear), null, '共线三点不应生成外接圆');

  // 3. 圆的切线与直角记号
  const c0 = { kind: 'circle', cx: 200, cy: 200, rx: 80, ry: 80, r: 80 };
  const tan = engine.buildCircleTangent(c0, Math.PI / 6);
  assert.ok(tan && tan.kind === 'line' && tan.rightAngleMark);
  const T = tan.rightAngleMark.vertex;
  assert.ok(Math.abs(Math.hypot(T.x - c0.cx, T.y - c0.cy) - c0.r) < 1e-5, '切点应精确在圆周上');
  const dotTan = (T.x - c0.cx) * (tan.end.x - tan.start.x) + (T.y - c0.cy) * (tan.end.y - tan.start.y);
  assert.ok(Math.abs(dotTan) < 1e-5, '切线应与切点半径严格正交');

  // 4. 直角记号子路径渲染与 SVG 持久化往返
  const subpaths = engine.buildShapeSubpaths(tan);
  assert.ok(subpaths.length >= 2, '带 rightAngleMark 的线段应额外生成直角方框子路径');
  assert.equal(subpaths[subpaths.length - 1].points.length, 3, '直角记号子路径应由 3 个拐点组成');
  const roundtrip = engine.deserializeParametricShape(engine.serializeParametricShape(tan));
  assert.ok(roundtrip && roundtrip.rightAngleMark);
  assert.ok(Math.abs(roundtrip.rightAngleMark.vertex.x - T.x) < 0.05);
});

test('#87 P1 格点吸附：snapPointToGrid、拖拽手柄对齐格点与 Alt 临时跳过', () => {
  assert.deepEqual(engine.snapPointToGrid({ x: 53, y: 81 }, 28), { x: 56, y: 84 });
  assert.deepEqual(engine.snapPointToGrid({ x: 53, y: 81 }, 0), { x: 53, y: 81 });

  const tri = {
    kind: 'triangle',
    vertices: [{ x: 100, y: 50 }, { x: 200, y: 200 }, { x: 50, y: 200 }],
  };
  const snapped = engine.applyParametricHandleDrag(tri, 'v:0', { x: 115, y: 58 }, { gridStep: 28, altKey: false });
  assert.deepEqual(snapped.shape.vertices[0], { x: 112, y: 56 });

  const bypassed = engine.applyParametricHandleDrag(tri, 'v:0', { x: 115, y: 58 }, { gridStep: 28, altKey: true });
  assert.deepEqual(bypassed.shape.vertices[0], { x: 115, y: 58 });

  const direct = engine.buildDirectShape('triangle', { x: 26, y: 25 }, { x: 119, y: 121 }, { gridStep: 24 });
  assert.ok(direct);
  assert.equal(direct.vertices[0].y, 24);
  assert.equal(direct.vertices[2].x, 24);
  assert.equal(direct.vertices[1].x, 120);
});

test('#87 P2 立体几何参数化线框（长方体 / 圆柱 / 圆锥 / 正四棱锥）：虚线遮挡棱、手柄变形与持久化', () => {
  // 1. 长方体 / Shift 正方体
  const cube = engine.buildDirectShape('cuboid', { x: 100, y: 100 }, { x: 220, y: 190 }, { shiftHeld: true });
  assert.ok(cube && cube.kind === 'cuboid' && cube.label === '正方体');
  assert.equal(cube.vertices.length, 8);
  assert.deepEqual(cube.vertexLabels, ['A', 'B', 'C', 'D', "A'", "B'", "C'", "D'"]);
  const cubeSubpaths = engine.buildShapeSubpaths(cube);
  // 9 条可见实棱 + 3 条遮挡棱被切分成多段虚线 => 子路径数显著大于 12
  assert.ok(cubeSubpaths.length > 12, '长方体被遮挡的 3 条后棱应自动切分为虚线段');
  const cubeHandles = engine.getParametricHandles(cube);
  assert.deepEqual(cubeHandles.map((h) => h.id), ['center', 'corner', 'depth']);
  const resizedCube = engine.applyParametricHandleDrag(cube, 'depth', { x: cube.x + cube.w + 48, y: cube.y - 36 });
  assert.ok(Math.abs(resizedCube.shape.depthX - 48) < 1e-6 && Math.abs(resizedCube.shape.depthY - (-36)) < 1e-6);

  // 2. 圆柱
  const cyl = engine.buildDirectShape('cylinder', { x: 100, y: 80 }, { x: 220, y: 260 });
  assert.ok(cyl && cyl.kind === 'cylinder');
  const cylSub = engine.buildShapeSubpaths({ ...cyl, showAxis: true });
  assert.ok(cylSub.length > 8, '圆柱底面后半椭圆与高线应生成多段虚线及直角标记');
  const tallerCyl = engine.applyParametricHandleDrag(cyl, 'top', { x: cyl.cx, y: cyl.cy - 120 });
  assert.equal(tallerCyl.shape.height, 240);

  // 3. 圆锥
  const cone = engine.buildDirectShape('cone', { x: 120, y: 60 }, { x: 240, y: 240 });
  assert.ok(cone && cone.kind === 'cone' && cone.showAxis === true);
  const coneSub = engine.buildShapeSubpaths(cone);
  assert.ok(coneSub.length > 6, '圆锥应包含两母线、前半实线、后半虚线与高线直角标记');
  const tiltedCone = engine.applyParametricHandleDrag(cone, 'apex', { x: cone.cx + 25, y: 40 });
  assert.deepEqual(tiltedCone.shape.apex, { x: cone.cx + 25, y: 40 });

  // 4. 正四棱锥
  const pyr = engine.buildDirectShape('pyramid', { x: 100, y: 60 }, { x: 260, y: 240 });
  assert.ok(pyr && pyr.kind === 'pyramid' && pyr.vertices.length === 5);
  assert.deepEqual(pyr.vertexLabels, ['P', 'A', 'B', 'C', 'D']);
  const pyrSub = engine.buildShapeSubpaths(pyr);
  assert.ok(pyrSub.length > 10, '正四棱锥应包含可见棱、被遮挡后棱虚线与高线');
  const tallerPyr = engine.applyParametricHandleDrag(pyr, 'apex', { x: pyr.apex.x, y: 20 }, { shiftKey: true });
  assert.equal(tallerPyr.shape.apex.y, 20);

  // 5. 四种立体几何模板均支持 SVG data-wb-shape 无损往返持久化
  for (const solid of [cube, cyl, cone, pyr]) {
    const json = engine.serializeParametricShape({ ...solid, showLabels: true });
    assert.ok(json && json.includes(solid.kind), `${solid.kind} 序列化应包含类型字段`);
    const restored = engine.deserializeParametricShape(json);
    assert.ok(restored && restored.kind === solid.kind, `${solid.kind} 应无损反序列化`);
    assert.equal(restored.showLabels, true);
  }
});

test('#87 UI 与交互接线契约：右键构造菜单、立体几何模板栏、格点吸附与手柄视觉区分', () => {
  for (const action of [
    'unbind', 'rebind', 'perp-bisector', 'altitude',
    'angle-bisector', 'median', 'circumcircle', 'tangent', 'solid-axis',
  ]) {
    assert.ok(wbHtml.includes(`data-snap-action="${action}"`), `右键微调胶囊应包含 ${action} 按钮`);
  }
  assert.ok(wbHtml.includes('id="wbPopSolidShapes"'), '画笔浮层应包含立体几何线框模板区');
  for (const solidKind of ['cuboid', 'cylinder', 'cone', 'pyramid']) {
    assert.ok(wbHtml.includes(`data-shape="${solidKind}"`), `立体几何区应包含 ${solidKind} 模板按钮`);
  }
  assert.ok(wbHtml.includes('id="wbPopGridSnapBtn"'), '智能辅助区应包含格点吸附开关');
  assert.ok(wbCss.includes('.wb-shape-grid.is-four'), 'CSS 应包含四列立体几何模板样式');
  assert.ok(wbJs.includes('commitConstructedShape'), 'whiteboard.js 应提供几何构造落画布与一步撤销提交函数');
  assert.ok(wbJs.includes("h.role === 'inscribed-vertex'") && wbJs.includes('ctx.strokeRect('), '画布叠加层应对受约束顶点（实心圆点+外环）与自由顶点（空心方块）做视觉区分');
});
