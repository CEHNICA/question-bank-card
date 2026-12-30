'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const E = require('./whiteboard/whiteboard-geo-engine.js');

function near(a, b, eps = 1e-5, msg) {
  assert.ok(Number.isFinite(a) && Math.abs(a - b) <= eps, `${msg || '数值不相等'}: ${a} 期望 ${b}`);
}
function nearPt(p, x, y, eps = 1e-5) {
  assert.ok(p, '点不存在');
  near(p.x, x, eps, 'x');
  near(p.y, y, eps, 'y');
}

function baseTriangle() {
  const nodes = [
    { id: 'A', op: 'free', parents: [], x: 0, y: 0, label: 'A' },
    { id: 'B', op: 'free', parents: [], x: 300, y: 0, label: 'B' },
    { id: 'C', op: 'free', parents: [], x: 100, y: 240, label: 'C' },
  ];
  return nodes;
}

test('基础点/中点/线段/直线/圆：拓扑重算与拖点联动', () => {
  const nodes = baseTriangle().concat([
    { id: 'M', op: 'midpoint', parents: ['A', 'B'], label: 'M' },
    { id: 'AB', op: 'seg', parents: ['A', 'B'] },
    { id: 'BC', op: 'line', parents: ['B', 'C'] },
    { id: 'O', op: 'free', parents: [], x: 400, y: 400, label: 'O' },
    { id: 'P', op: 'free', parents: [], x: 460, y: 400, label: 'P' },
    { id: 'c1', op: 'circle-2', parents: ['O', 'P'] },
  ]);
  const r = E.evaluateGeoGraph(nodes);
  assert.equal(Object.keys(r.errors).length, 0);
  nearPt(r.values.M, 150, 0);
  assert.equal(r.values.AB.kind, 'segment');
  assert.equal(r.values.BC.kind, 'line');
  // BC 直线端点超出 B 和 C
  assert.ok(r.values.BC.start.x > r.values.BC.end.x || r.values.BC.start.y < r.values.BC.end.y);
  near(r.values.c1.cx, 400);
  near(r.values.c1.r, 60);

  // 只改自由点 A 的位置，中点、线段同步更新
  const moved = nodes.map((n) => (n.id === 'A' ? { ...n, x: 60, y: 90 } : n));
  const r2 = E.evaluateGeoGraph(moved, r.values);
  nearPt(r2.values.M, 180, 45);
  near(r2.values.AB.start.x, 60);
});

test('垂足/垂线/平行线/中垂线/角平分线：几何性质成立', () => {
  const nodes = baseTriangle().concat([
    { id: 'AB', op: 'seg', parents: ['A', 'B'] },
    { id: 'AC', op: 'seg', parents: ['A', 'C'] },
    { id: 'footC', op: 'foot', parents: ['C', 'AB'] },
    { id: 'hC', op: 'perp-line', parents: ['C', 'AB'] },
    { id: 'parC', op: 'parallel-line', parents: ['C', 'AB'] },
    { id: 'bisAB', op: 'perp-bisector', parents: ['A', 'B'] },
    { id: 'angA', op: 'angle-bisector', parents: ['B', 'A', 'C'] },
  ]);
  const { values, errors } = E.evaluateGeoGraph(nodes);
  assert.deepEqual(errors, {});
  nearPt(values.footC, 100, 0); // C(100,240) 到 x 轴垂足 (100,0)
  near(values.hC.dir.x * values.AB.dir.x + values.hC.dir.y * values.AB.dir.y, 0, 1e-8, '垂线方向须与 AB 垂直');
  near(values.parC.dir.x, values.AB.dir.x, 1e-8);
  // 平行线过 C：C 到平行线距离为 0
  const dCross = Math.abs((values.parC.start.y - values.parC.end.y) * 100 - (values.parC.start.x - values.parC.end.x) * 240 + values.parC.start.x * values.parC.end.y - values.parC.end.x * values.parC.start.y) / Math.hypot(values.parC.end.x - values.parC.start.x, values.parC.end.y - values.parC.start.y);
  near(dCross, 0, 1e-5, '平行线须经过 C');
  nearPt(values.bisAB.rightAngle.vertex, 150, 0); // 中垂线直角标记在中点
  near(values.bisAB.dir.x, 0, 1e-8, 'AB 水平则中垂线竖直');
  // 角平分线方向是两边单位向量之和方向
  const u = { x: 300, y: 0 };
  const w = { x: 100, y: 240 };
  const uu = Math.hypot(u.x, u.y), ww = Math.hypot(w.x, w.y);
  const bx = u.x / uu + w.x / ww, by = u.y / uu + w.y / ww;
  const bl = Math.hypot(bx, by);
  near(values.angA.dir.x, bx / bl, 1e-8);
  near(values.angA.dir.y, by / bl, 1e-8);
});

test('外接圆/交点/切线：闭式公式与 branch 稳定性', () => {
  const nodes = baseTriangle().concat([
    { id: 'cc', op: 'circumcircle', parents: ['A', 'B', 'C'] },
    { id: 'L1', op: 'line', parents: ['A', 'B'] },
    { id: 'L2', op: 'seg', parents: ['A', 'C'] },
    { id: 'segShort1', op: 'seg', parents: ['A', 'P1'] },
    { id: 'segShort2', op: 'seg', parents: ['Q1', 'Q2'] },
    { id: 'P1', op: 'free', parents: [], x: 20, y: -10 },
    { id: 'Q1', op: 'free', parents: [], x: 10, y: -10 },
    { id: 'Q2', op: 'free', parents: [], x: 10, y: 10 },
    { id: 'ixAC', op: 'intersect', parents: ['L1', 'L2'], branch: 0 },
  ]);
  const r = E.evaluateGeoGraph(nodes);
  const cc = r.values.cc;
  for (const p of ['A', 'B', 'C']) near(Math.hypot(r.values[p].x - cc.cx, r.values[p].y - cc.cy), cc.r, 1e-5, '外接圆过三顶点');
  // 两线段交点延长线在另一线段外时不交：segShort1 在 x∈[0,20] 且斜线，与 x=10 竖线段其实在内部交，换平行验证
  assert.deepEqual(E.intersectCurves(r.values.L1, r.values.L1), []);
  nearPt(r.values.ixAC, 0, 0, 1e-5); // L1(y=0) 与 AC 线段交于 A(0,0)

  // 线圆相交：水平线 y=0 与圆心 (0,0) r=100 → 解为 (-100,0) 和 (100,0)，branch 0/1 稳定
  const lnNodes = [
    { id: 'O', op: 'free', parents: [], x: 0, y: 0 },
    { id: 'R', op: 'free', parents: [], x: 100, y: 0 },
    { id: 'c', op: 'circle-2', parents: ['O', 'R'] },
    { id: 'Px', op: 'free', parents: [], x: -200, y: 0 },
    { id: 'Qx', op: 'free', parents: [], x: 200, y: 0 },
    { id: 'lh', op: 'line', parents: ['Px', 'Qx'] },
    { id: 'i0', op: 'intersect', parents: ['c', 'lh'], branch: 0 },
    { id: 'i1', op: 'intersect', parents: ['c', 'lh'], branch: 1 },
  ];
  const r1 = E.evaluateGeoGraph(lnNodes);
  // 圆在前参数为圆时同样按线的 dir (向右) 升序排列：(-100,0) 在 branch 0
  nearPt(r1.values.i0, -100, 0, 1e-5);
  nearPt(r1.values.i1, 100, 0, 1e-5);
  const r2 = E.evaluateGeoGraph(lnNodes.map((n) => (n.id === 'O' || n.id === 'R') ? { ...n, x: n.x + 5 } : n), r1.values);
  nearPt(r2.values.i0, -95, 0, 1e-4, '圆右移后 branch0 仍是左交点');
  nearPt(r2.values.i1, 105, 0, 1e-4);

  // 切线：P(200,0)，圆心(0,0) r=100 → 切点到圆心距离 100，且 OT ⟂ PT
  const tgNodes = [
    { id: 'O', op: 'free', parents: [], x: 0, y: 0 },
    { id: 'R', op: 'free', parents: [], x: 100, y: 0 },
    { id: 'c', op: 'circle-2', parents: ['O', 'R'] },
    { id: 'P', op: 'free', parents: [], x: 200, y: 0 },
    { id: 'tg0', op: 'tangent-line', parents: ['P', 'c'], branch: 0 },
    { id: 'tg1', op: 'tangent-line', parents: ['P', 'c'], branch: 1 },
  ];
  const rt = E.evaluateGeoGraph(tgNodes);
  for (const k of ['tg0', 'tg1']) {
    const v = rt.values[k];
    assert.ok(v && v.contact, '切线应有切点');
    near(Math.hypot(v.contact.x - rt.values.c.cx, v.contact.y - rt.values.c.cy), 100, 1e-5, '切点在圆上');
    // (contact - O) 与 (contact - P) 点积为 0
    const ox = v.contact.x - 0, oy = v.contact.y - 0;
    const px = v.contact.x - 200, py = v.contact.y;
    near(ox * px + oy * py, 0, 1e-5, '半径垂直切线');
  }
  assert.ok(rt.values.tg0.contact.y * rt.values.tg1.contact.y < 0, '两条切线在 OP 两侧');
});

test('线上滑点与圆上滑点：只能沿母曲线滑动，退化帧保持上一位置', () => {
  const nodes = [
    { id: 'A', op: 'free', parents: [], x: 0, y: 0 },
    { id: 'B', op: 'free', parents: [], x: 200, y: 0 },
    { id: 'AB', op: 'seg', parents: ['A', 'B'] },
    { id: 's1', op: 'on-segment', parents: ['AB'], t: 0.25, label: 'D' },
  ];
  let r = E.evaluateGeoGraph(nodes);
  nearPt(r.values.s1, 50, 0);
  const u1 = E.computeDraggedNodeUpdate(nodes[3], r.values, { x: 500, y: 100 });
  const moved = nodes.map((n) => n.id === 's1' ? { ...n, ...u1 } : n);
  r = E.evaluateGeoGraph(moved, r.values);
  nearPt(r.values.s1, 200, 0); // 线段上滑点限制在线段内

  const cn = [
    { id: 'O', op: 'free', parents: [], x: 10, y: 20 },
    { id: 'R', op: 'free', parents: [], x: 110, y: 20 },
    { id: 'c', op: 'circle-2', parents: ['O', 'R'] },
    { id: 'p', op: 'on-circle', parents: ['c'], theta: 0 },
  ];
  const rc = E.evaluateGeoGraph(cn);
  const u2 = E.computeDraggedNodeUpdate(cn[3], rc.values, { x: 10, y: 120 }); // 目标正下方
  const rc2 = E.evaluateGeoGraph(cn.map((n) => n.id === 'p' ? { ...n, ...u2 } : n), rc.values);
  nearPt(rc2.values.p, 10, 120, 1e-6);
  near(Math.hypot(rc2.values.p.x - 10, rc2.values.p.y - 20), 100, 1e-6, '始终距圆心 r');

  // 平行两线交点退化：branch 保持旧值且标 errors
  const deg = [
    { id: 'a', op: 'free', parents: [], x: 0, y: 0 },
    { id: 'b', op: 'free', parents: [], x: 10, y: 0 },
    { id: 'l1', op: 'line', parents: ['a', 'b'] },
    { id: 'l2', op: 'parallel-line', parents: ['a', 'l1'] },
    { id: 'ix', op: 'intersect', parents: ['l1', 'l2'] },
  ];
  const prev = { ix: { kind: 'point', x: 77, y: 88 } };
  const rd = E.evaluateGeoGraph(deg, prev);
  assert.ok(rd.errors.ix, '退化应记录提示');
  nearPt(rd.values.ix, 77, 88);
});

test('循环依赖与错误输入防护', () => {
  const r = E.evaluateGeoGraph([
    { id: 'm1', op: 'midpoint', parents: ['m2'] },
    { id: 'm2', op: 'midpoint', parents: ['m1'] },
    { id: 'ok', op: 'free', parents: [], x: 3, y: 4 },
  ]);
  nearPt(r.values.ok, 3, 4);
  assert.ok(Object.keys(r.errors).length >= 2);
  assert.doesNotThrow(() => E.parseGeoNode('{bad json'));
  assert.equal(E.parseGeoNode(JSON.stringify({ id: 'x', op: 'evil', parents: [] })), null);
  assert.equal(E.parseGeoNode(JSON.stringify({ id: 'f', op: 'free', parents: [] })), null);
  const node = { id: 'n1', op: 'on-circle', parents: ['c1'], theta: 1.23, label: 'A<', showLabel: true };
  const round = E.parseGeoNode(E.serializeGeoNode(node));
  assert.equal(round.op, 'on-circle');
  assert.equal(round.theta, 1.23);
  assert.equal(round.label, 'A');
});

test('字母命名与多步构造纯状态机', () => {
  assert.equal(E.nextAvailableLabel(new Set(['A', 'C'])), 'B');
  const all26 = new Set('ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split(''));
  assert.equal(E.nextAvailableLabel(all26), 'A1');

  // seg：点空白→再点已有点
  const sess = E.createToolSession('seg');
  const s1 = E.advanceGeoTool(sess, { type: 'empty' }, { x: 10, y: 20 }, { existingNodes: [{ id: 'A', op: 'free', label: 'A', parents: [], x: 1, y: 1 }] });
  assert.equal(s1.commitNodes, null);
  assert.equal(s1.session.picks.length, 1);
  assert.equal(s1.hint, '点第二个端点');
  const s2 = E.advanceGeoTool(s1.session, { type: 'point', id: 'A', label: 'A' }, { x: 100, y: 50 }, { existingNodes: [] });
  assert.ok(Array.isArray(s2.commitNodes));
  assert.equal(s2.commitNodes.length, 2); // 1 个临时自由点 + 1 个 seg（第二母点是已有 A）
  const segSpec = s2.commitNodes.find((n) => n.op === 'seg');
  assert.equal(segSpec.parents[1], 'A');

  // perp-line 第 2 槽点成“点”则拦截，不推进；改点线段则通过
  const pSess = E.createToolSession('perp-line');
  const p1 = E.advanceGeoTool(pSess, { type: 'point', id: 'A' }, { x: 0, y: 0 });
  assert.equal(p1.session.picks.length, 1);
  const blocked = E.advanceGeoTool(p1.session, { type: 'point', id: 'B' }, { x: 100, y: 0 });
  assert.ok(blocked.blockedReason);
  assert.equal(blocked.session.picks.length, 1);
  const done = E.advanceGeoTool(blocked.session, { type: 'curve', curveType: 'segment', id: 'AB' }, { x: 50, y: 0 });
  assert.ok(done.commitNodes);
  assert.equal(done.commitNodes[done.commitNodes.length - 1].op, 'perp-line');
  assert.deepEqual(done.commitNodes[done.commitNodes.length - 1].parents, ['A', 'AB']);

  // 交点 branch 选离点击最近的解
  const existingValues = {
    c1: { kind: 'circle', cx: 0, cy: 0, r: 100 },
    l1: { kind: 'line', isSegment: false, refStart: { x: -200, y: 0 }, refEnd: { x: 200, y: 0 }, anchor: { x: -200, y: 0 }, dir: { x: 1, y: 0 }, start: { x: -300, y: 0 }, end: { x: 300, y: 0 } },
  };
  const is1 = E.advanceGeoTool(E.createToolSession('intersect'), { type: 'curve', curveType: 'circle', id: 'c1' }, { x: -50, y: 0 });
  const is2 = E.advanceGeoTool(is1.session, { type: 'curve', curveType: 'line', id: 'l1' }, { x: 95, y: 2 }, { existingValues });
  const ixNode = is2.commitNodes[is2.commitNodes.length - 1];
  const ev = E.evaluateGeoGraph([
    { id: 'o', op: 'free', parents: [], x: 0, y: 0 },
    { id: 'r', op: 'free', parents: [], x: 100, y: 0 },
    { id: 'c1', op: 'circle-2', parents: ['o', 'r'] },
    { id: 'p1', op: 'free', parents: [], x: -200, y: 0 },
    { id: 'p2', op: 'free', parents: [], x: 200, y: 0 },
    { id: 'l1', op: 'line', parents: ['p1', 'p2'] },
    { ...ixNode, id: 'ix' },
  ]);
  nearPt(ev.values.ix, 100, 0, 1e-4, '点击右侧应取右交点');

  // point 工具：点圆生成 on-circle 点，自动取下一个未用字母
  const ptRes = E.advanceGeoTool(E.createToolSession('point'), { type: 'curve', curveType: 'circle', id: 'c1' }, { x: 0, y: -100 }, {
    existingNodes: [{ id: 'A', op: 'free', parents: [], x: 0, y: 0, label: 'A' }],
    existingValues: { c1: { kind: 'circle', cx: 0, cy: 0, r: 100 } },
  });
  assert.equal(ptRes.commitNodes[0].op, 'on-circle');
  assert.equal(ptRes.commitNodes[0].label, 'B');
  assert.equal(ptRes.session.picks.length, 0);
});

test('computeLabelDirection 返回单位方向', () => {
  const nodes = [
    { id: 'A', op: 'free', parents: [], x: 0, y: 0 },
    { id: 'B', op: 'free', parents: [], x: 100, y: 0 },
    { id: 'AB', op: 'seg', parents: ['A', 'B'] },
  ];
  const { values } = E.evaluateGeoGraph(nodes);
  const d = E.computeLabelDirection('A', nodes, values);
  near(Math.hypot(d.x, d.y), 1, 1e-8);
  assert.ok(d.x < 0, 'AB 在 A 的右侧时标签偏左');
});

test('不可解构造不提交悬空节点：相离圆交点、圆内点切线、共线外接圆被过滤', () => {
  const existingNodes = [
    { id: 'O1', op: 'free', parents: [], x: 0, y: 0 },
    { id: 'R1', op: 'free', parents: [], x: 50, y: 0 },
    { id: 'c1', op: 'circle-2', parents: ['O1', 'R1'] },
    { id: 'O2', op: 'free', parents: [], x: 300, y: 0 },
    { id: 'R2', op: 'free', parents: [], x: 350, y: 0 },
    { id: 'c2', op: 'circle-2', parents: ['O2', 'R2'] },
  ];
  const ev = E.evaluateGeoGraph(existingNodes);
  const s1 = E.advanceGeoTool(E.createToolSession('intersect'), { type: 'curve', curveType: 'circle', id: 'c1' }, { x: 150, y: 0 }, { existingNodes, existingValues: ev.values });
  const s2 = E.advanceGeoTool(s1.session, { type: 'curve', curveType: 'circle', id: 'c2' }, { x: 160, y: 0 }, { existingNodes, existingValues: ev.values });
  assert.ok(s2.commitNodes?.length, '引擎状态机仍步进到提交');
  assert.deepEqual(E.filterSolvableCommitNodes(s2.commitNodes, existingNodes, ev.values), [], '相离两圆不应提交交点');

  // 圆内点作切线：无切点，不应提交悬空切线节点
  const tgNodes = existingNodes.slice(0, 3).concat([{ id: 'P', op: 'free', parents: [], x: 10, y: 0 }]);
  const tev = E.evaluateGeoGraph(tgNodes);
  const t1 = E.advanceGeoTool(E.createToolSession('tangent-line'), { type: 'point', id: 'P' }, { x: 10, y: 0 }, { existingNodes: tgNodes, existingValues: tev.values });
  const t2 = E.advanceGeoTool(t1.session, { type: 'curve', curveType: 'circle', id: 'c1' }, { x: 50, y: 0 }, { existingNodes: tgNodes, existingValues: tev.values });
  assert.deepEqual(E.filterSolvableCommitNodes(t2.commitNodes, tgNodes, tev.values), [], '圆内点不应提交切线');

  // 共线三点外接圆：临时自由点连同结果一起作废
  const col = E.advanceGeoTool(E.createToolSession('circumcircle'), { type: 'empty' }, { x: 0, y: 0 }, {});
  const col2 = E.advanceGeoTool(col.session, { type: 'empty' }, { x: 50, y: 50 }, {});
  const col3 = E.advanceGeoTool(col2.session, { type: 'empty' }, { x: 100, y: 100 }, {});
  assert.ok(col3.commitNodes.length >= 2);
  assert.deepEqual(E.filterSolvableCommitNodes(col3.commitNodes, [], {}), []);

  // 正常构造保留：线段两点空白点击 → 两个临时自由点 + 线段
  const ok = E.advanceGeoTool(E.createToolSession('seg'), { type: 'empty' }, { x: 0, y: 0 }, {});
  const ok2 = E.advanceGeoTool(ok.session, { type: 'empty' }, { x: 100, y: 0 }, {});
  assert.equal(E.filterSolvableCommitNodes(ok2.commitNodes, [], {}).length, 3);
  // 描点工具本就只提交一个自由点，不能被当作“孤儿临时点”过滤掉
  const pt = E.advanceGeoTool(E.createToolSession('point'), { type: 'empty' }, { x: 5, y: 5 }, {});
  assert.equal(E.filterSolvableCommitNodes(pt.commitNodes, [], {}).length, 1);
});

test('退化兜底缓存只在类型匹配时沿用；反序列化标签与序列化对称清洗', () => {
  const nodes = [
    { id: 'a', op: 'free', parents: [], x: 0, y: 0 },
    { id: 'L', op: 'seg', parents: ['a', 'gone'] },
  ];
  const wrong = E.evaluateGeoGraph(nodes, { L: { kind: 'point', x: 9, y: 9 } });
  assert.equal(wrong.values.L, undefined, '类型不匹配的缓存不能被当作线段值复用');
  assert.ok(wrong.errors.L);
  const right = E.evaluateGeoGraph(nodes, { L: { kind: 'segment', isSegment: true } });
  assert.equal(right.values.L?.kind, 'segment', '类型匹配的缓存仍沿用（退化帧保持上一位置）');

  const parsed = E.parseGeoNode(JSON.stringify({ id: 'p', op: 'free', parents: [], x: 1, y: 2, label: 'A<&>"\'`B' }));
  assert.equal(parsed.label, 'AB');
  const round = E.parseGeoNode(E.serializeGeoNode({ id: 'p2', op: 'free', parents: [], x: 1, y: 2, label: 'A<&>"\'`B' }));
  assert.equal(round.label, 'AB');
});

test('坐标系节点：求值、基向量、拖动手柄与序列化往返', () => {
  const nodes = baseTriangle().concat([
    { id: 'ax', op: 'axes', parents: [], x: 150, y: 120, unit: 40, angle: 0, showLabel: true },
  ]);
  const { values, errors } = E.evaluateGeoGraph(nodes);
  assert.deepEqual(errors, {});
  const ax = values.ax;
  assert.equal(ax.kind, 'axes');
  near(ax.ox, 150); near(ax.oy, 120); near(ax.unit, 40); near(ax.angle, 0);

  const fr = E.axesFrame(ax);
  near(fr.e1.x, 1); near(fr.e1.y, 0);
  near(fr.e2.x, 0); near(fr.e2.y, -1); // 画布 y 向下：y 轴正方向朝上
  nearPt(fr.unitPoint, 190, 120);

  // 拖原点：只平移，单位与角度不变
  const moved = E.computeAxesDragUpdate(ax, 'origin', { x: 200, y: 180 });
  assert.deepEqual(moved, { x: 200, y: 180 });
  const afterMove = E.evaluateGeoGraph(nodes.map((n) => (n.id === 'ax' ? { ...n, ...moved } : n))).values.ax;
  near(afterMove.ox, 200); near(afterMove.oy, 180); near(afterMove.unit, 40);

  // 拖单位点：绕原点缩放 + 旋转
  const rotated = E.computeAxesDragUpdate(ax, 'unit', { x: 150, y: 20 });
  near(rotated.unit, 100, 1e-8);
  near(rotated.angle, -Math.PI / 2, 1e-8);
  const frRot = E.axesFrame({ kind: 'axes', ox: 150, oy: 120, unit: rotated.unit, angle: rotated.angle });
  near(frRot.e1.x, 0, 1e-8); near(frRot.e1.y, -1, 1e-8);
  near(frRot.e2.x, -1, 1e-8); near(frRot.e2.y, 0, 1e-8);

  // 最小单位长度兜底，避免缩到不可见
  const tiny = E.computeAxesDragUpdate(ax, 'unit', { x: 150.5, y: 120 }, 12);
  near(tiny.unit, 12);
  assert.equal(E.computeAxesDragUpdate(ax, 'bogus', { x: 0, y: 0 }), null);
  assert.equal(E.axesFrame({ kind: 'axes', ox: 0, oy: 0, unit: 0, angle: 0 }), null);

  // 序列化往返保留坐标系字段
  const raw = E.serializeGeoNode(nodes[nodes.length - 1]);
  const back = E.parseGeoNode(raw);
  assert.equal(back.op, 'axes');
  near(back.x, 150); near(back.y, 120); near(back.unit, 40); near(back.angle, 0);
  assert.equal(back.showLabel, undefined); // showLabel: true 是默认值不落盘
  const rawHidden = E.serializeGeoNode({ id: 'ax2', op: 'axes', parents: [], x: 1, y: 2, unit: 30, angle: -0.5, showLabel: false });
  const backHidden = E.parseGeoNode(rawHidden);
  near(backHidden.angle, -0.5); assert.equal(backHidden.showLabel, false);
  assert.equal(E.parseGeoNode(JSON.stringify({ id: 'bad', op: 'axes', parents: [], x: 0, y: 0 })), null, '缺 unit 的坐标系节点不应被解析');
  assert.equal(E.parseGeoNode(JSON.stringify({ id: 'bad2', op: 'axes', parents: [], x: 0, y: 0, unit: -5 })), null);
  assert.equal(E.isDraggablePointNode({ id: 'ax', op: 'axes', parents: [] }), true);
});
