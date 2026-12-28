/* ==========================================================================
 * 题有据 · 原生几何画板约束内核（纯函数层，零 DOM / 零外部依赖，可独立 node:test）
 *
 * 模型说明：
 *  - 每个几何对象是一个 GeoNode：自由点 free、线上滑点 on-segment、圆上滑点 on-circle、
 *    以及中点 midpoint、交点 intersect、垂足 foot、线段 seg、直线 line、圆 circle-2、
 *    垂线 perp-line、平行线 parallel-line、中垂线 perp-bisector、角平分线 angle-bisector、
 *    切线 tangent-line、外接圆 circumcircle。
 *  - 节点之间通过 parents（母节点 id 列表）组成有向无环图（DAG），evaluateGeoGraph 按拓扑序
 *    用闭式公式重算，不需要任何非线性方程迭代求解器。
 *  - 根的顺序在数值上是稳定的：线圆相交按参数 t 升序、圆圆相交按相对有向圆心连线的左右侧排序、
 *    切点按相对 OP 有向向量的左右侧排序，保证拖动母对象时 branch 不会在两个解之间乱跳。
 * ========================================================================== */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = api;
  } else {
    root.WhiteboardGeoEngine = api;
  }
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const TAU = Math.PI * 2;
  const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';

  // 工具定义同时供浮动工具条与纯步骤状态机使用。
  // slot.type: point（可点已有点或空白处自动放点）/ line（点已有线段或直线）/ circle（点圆）/ curve（点线或圆）
  const TOOL_DEFS = [
    { key: 'move', label: '拖点', hint: '拖动蓝色自由点或绿点沿曲线滑动；中点/交点等约束点由母点决定', slots: [] },
    {
      key: 'point',
      label: '描点',
      hint: '点空白处放自由点；点线段/圆轮廓放沿其滑动的约束点',
      slots: [],
    },
    {
      key: 'seg', label: '线段', op: 'seg',
      hint: '线段：点第一个端点',
      slots: [
        { type: 'point', label: '点第一个端点（空白处自动放点）' },
        { type: 'point', label: '点第二个端点' },
      ],
    },
    {
      key: 'line', label: '直线', op: 'line',
      hint: '直线：点第一个点',
      slots: [
        { type: 'point', label: '点第一个点' },
        { type: 'point', label: '点第二个点（生成过两点的直线）' },
      ],
    },
    {
      key: 'circle-2', label: '圆', op: 'circle-2',
      hint: '圆（圆心+半径点）：先点圆心',
      slots: [
        { type: 'point', label: '点圆心' },
        { type: 'point', label: '点圆上一点（确定半径）' },
      ],
    },
    {
      key: 'midpoint', label: '中点', op: 'midpoint',
      hint: '中点：点第一个点',
      slots: [
        { type: 'point', label: '点第一个点' },
        { type: 'point', label: '点第二个点（生成两点的中点）' },
      ],
    },
    {
      key: 'intersect', label: '交点', op: 'intersect',
      hint: '交点：点第一条线或圆',
      slots: [
        { type: 'curve', label: '点第一条线/圆轮廓' },
        { type: 'curve', label: '点第二条线/圆轮廓（靠近想取的那个交点点按）' },
      ],
    },
    {
      key: 'perp-line', label: '垂线', op: 'perp-line',
      hint: '垂线：先点垂线要经过的点',
      slots: [
        { type: 'point', label: '点垂线经过的点 P' },
        { type: 'line', label: '点已有的线段或直线 L（生成过 P 垂直 L 的线）' },
      ],
    },
    {
      key: 'parallel-line', label: '平行线', op: 'parallel-line',
      hint: '平行线：先点平行线要经过的点',
      slots: [
        { type: 'point', label: '点平行线经过的点 P' },
        { type: 'line', label: '点已有的线段或直线 L（生成过 P 平行 L 的线）' },
      ],
    },
    {
      key: 'perp-bisector', label: '中垂线', op: 'perp-bisector',
      hint: '中垂线：点线段第一个端点',
      slots: [
        { type: 'point', label: '点线段第一个端点' },
        { type: 'point', label: '点线段第二个端点（生成中垂线）' },
      ],
    },
    {
      key: 'angle-bisector', label: '角平分线', op: 'angle-bisector',
      hint: '角平分线：依次点 角一边上的点 → 顶点 → 另一边上的点',
      slots: [
        { type: 'point', label: '点角一边上的点 A' },
        { type: 'point', label: '点角的顶点 V' },
        { type: 'point', label: '点角另一边上的点 B' },
      ],
    },
    {
      key: 'tangent-line', label: '切线', op: 'tangent-line',
      hint: '圆的切线：先点切线经过的点（圆外点或圆上点）',
      slots: [
        { type: 'point', label: '点切线经过的点 P' },
        { type: 'circle', label: '点圆（在想要的那一侧轮廓附近点按）' },
      ],
    },
    {
      key: 'circumcircle', label: '外接圆', op: 'circumcircle',
      hint: '外接圆：依次点不共线的三个点',
      slots: [
        { type: 'point', label: '点第一个顶点' },
        { type: 'point', label: '点第二个顶点' },
        { type: 'point', label: '点第三个顶点（生成三点外接圆）' },
      ],
    },
  ];

  const TOOL_MAP = Object.fromEntries(TOOL_DEFS.map((t) => [t.key, t]));
  const NODE_OPS = new Set([
    'free', 'midpoint', 'on-segment', 'on-circle', 'intersect', 'foot',
    'seg', 'line', 'perp-line', 'parallel-line', 'perp-bisector', 'angle-bisector', 'tangent-line',
    'circle-2', 'circumcircle',
    'axes',
  ]);
  const POINT_OPS = new Set(['free', 'midpoint', 'on-segment', 'on-circle', 'intersect', 'foot']);
  const LINE_OPS = new Set(['seg', 'line', 'perp-line', 'parallel-line', 'perp-bisector', 'angle-bisector', 'tangent-line']);
  const CIRCLE_OPS = new Set(['circle-2', 'circumcircle']);

  function isFiniteNum(v) {
    return typeof v === 'number' && Number.isFinite(v);
  }

  function point(x, y) {
    return { x: Number(x) || 0, y: Number(y) || 0 };
  }

  function dist(a, b) {
    if (!a || !b) return 0;
    return Math.hypot(a.x - b.x, a.y - b.y);
  }

  function sub(a, b) {
    return { x: a.x - b.x, y: a.y - b.y };
  }

  function dot(a, b) {
    return a.x * b.x + a.y * b.y;
  }

  function cross(a, b) {
    return a.x * b.y - a.y * b.x;
  }

  function unit(v) {
    const len = Math.hypot(v.x, v.y);
    if (len < 1e-12) return null;
    return { x: v.x / len, y: v.y / len };
  }

  function perp(u) {
    return { x: -u.y, y: u.x };
  }

  function midpoint(a, b) {
    return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  }

  function lerpPt(a, b, t) {
    return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
  }

  function isPointValue(v) {
    return Boolean(v && v.kind === 'point' && isFiniteNum(v.x) && isFiniteNum(v.y));
  }

  function isCurveValue(v) {
    return Boolean(v && (v.kind === 'segment' || v.kind === 'line' || v.kind === 'circle'));
  }

  function nodeOutputType(op) {
    if (POINT_OPS.has(op)) return 'point';
    if (LINE_OPS.has(op)) return 'line';
    if (CIRCLE_OPS.has(op)) return 'circle';
    if (op === 'axes') return 'axes';
    return null;
  }

  function isDraggablePointNode(node) {
    return Boolean(node && (node.op === 'free' || node.op === 'on-segment' || node.op === 'on-circle' || node.op === 'axes'));
  }

  // 坐标系的局部基：e1 为 x 轴正方向，e2 为 y 轴正方向（画布 y 向下，所以 e2 在屏幕上是“向上”）。
  // 画布坐标系的单位长度 unit 也随视图缩放保存，拖动单位点时 unit 与 angle 一起更新。
  function axesFrame(val) {
    if (!val || val.kind !== 'axes' || !isFiniteNum(val.ox) || !isFiniteNum(val.oy) || !isFiniteNum(val.unit)) return null;
    if (!(val.unit > 0)) return null;
    const angle = isFiniteNum(val.angle) ? val.angle : 0;
    const c = Math.cos(angle);
    const s = Math.sin(angle);
    const e1 = { x: c, y: s };
    const e2 = { x: s, y: -c };
    return {
      origin: { x: val.ox, y: val.oy },
      e1,
      e2,
      unit: val.unit,
      angle,
      unitPoint: { x: val.ox + e1.x * val.unit, y: val.oy + e1.y * val.unit },
    };
  }

  // 拖动坐标系手柄：origin 平移（更新 x/y）；unit 缩放并旋转（更新 unit/angle）
  function computeAxesDragUpdate(axesValue, handle, targetPt, minUnit = 8) {
    if (!axesValue || axesValue.kind !== 'axes') return null;
    if (!targetPt || !isFiniteNum(targetPt.x) || !isFiniteNum(targetPt.y)) return null;
    if (handle === 'origin') return { x: targetPt.x, y: targetPt.y };
    if (handle === 'unit') {
      const dx = targetPt.x - axesValue.ox;
      const dy = targetPt.y - axesValue.oy;
      const len = Math.hypot(dx, dy);
      if (!isFiniteNum(len) || len < 1e-6) return null;
      return {
        unit: Math.max(Number.isFinite(minUnit) ? minUnit : 8, len),
        angle: Math.atan2(dy, dx),
      };
    }
    return null;
  }

  function clamp(v, lo, hi) {
    return Math.max(lo, Math.min(hi, v));
  }

  // 将点到线段的投影参数 t（相对 p0->p1）算出来
  function segmentParamAtPoint(pt, p0, p1) {
    const dx = p1.x - p0.x;
    const dy = p1.y - p0.y;
    const l2 = dx * dx + dy * dy;
    if (l2 < 1e-12) return 0;
    return ((pt.x - p0.x) * dx + (pt.y - p0.y) * dy) / l2;
  }

  function projectPointOntoLine(pt, anchor, dirUnit) {
    const d = dot(sub(pt, anchor), dirUnit);
    return { x: anchor.x + dirUnit.x * d, y: anchor.y + dirUnit.y * d };
  }

  // 点离可视曲线（含延长后的显示范围）的距离，用于画布命中测试
  function distanceToCurveValue(pt, val) {
    if (!pt || !val) return Infinity;
    if (val.kind === 'circle') {
      return Math.abs(Math.hypot(pt.x - val.cx, pt.y - val.cy) - val.r);
    }
    if (val.kind === 'segment' || val.kind === 'line') {
      const a = val.start || val.refStart;
      const b = val.end || val.refEnd;
      if (!a || !b) return Infinity;
      const t = clamp(segmentParamAtPoint(pt, a, b), 0, 1);
      return dist(pt, lerpPt(a, b, t));
    }
    return Infinity;
  }

  // 相交解集（确定性排序）
  function intersectCurves(a, b) {
    if (!isCurveValue(a) || !isCurveValue(b)) return [];
    const aCircle = a.kind === 'circle';
    const bCircle = b.kind === 'circle';

    if (!aCircle && !bCircle) {
      const dirA = unit(a.dir || sub(a.refEnd, a.refStart));
      const dirB = unit(b.dir || sub(b.refEnd, b.refStart));
      if (!dirA || !dirB) return [];
      const denom = cross(dirA, dirB);
      if (Math.abs(denom) < 1e-9) return [];
      const diff = sub(b.anchor || b.refStart, a.anchor || a.refStart);
      const tA = cross(diff, dirB) / denom;
      const tB = cross(diff, dirA) / denom;
      if (a.isSegment && (tA < -1e-6 || tA > dist(a.refStart, a.refEnd) + 1e-6)) return [];
      if (b.isSegment && (tB < -1e-6 || tB > dist(b.refStart, b.refEnd) + 1e-6)) return [];
      return [point((a.anchor || a.refStart).x + dirA.x * tA, (a.anchor || a.refStart).y + dirA.y * tA)];
    }

    // 把线对象统一转成 anchor + 单位 dir + 可选 segment 范围
    const toLine = (v) => {
      const d = unit(v.dir || sub(v.refEnd, v.refStart));
      return {
        anchor: v.anchor || v.refStart,
        dir: d,
        isSegment: Boolean(v.isSegment),
        maxT: dist(v.refStart, v.refEnd),
      };
    };

    if (!aCircle && bCircle) {
      const ln = toLine(a);
      if (!ln.dir) return [];
      const fx = ln.anchor.x - b.cx;
      const fy = ln.anchor.y - b.cy;
      const bb = 2 * (fx * ln.dir.x + fy * ln.dir.y);
      const cc = fx * fx + fy * fy - b.r * b.r;
      const disc = bb * bb - 4 * cc;
      if (disc < -1e-9) return [];
      const sq = Math.sqrt(Math.max(0, disc));
      const ts = [(-bb - sq) / 2, (-bb + sq) / 2].sort((x, y) => x - y);
      const out = [];
      for (const t of ts) {
        if (ln.isSegment && (t < -1e-6 || t > ln.maxT + 1e-6)) continue;
        const p = point(ln.anchor.x + ln.dir.x * t, ln.anchor.y + ln.dir.y * t);
        if (!out.length || dist(out[out.length - 1], p) > 1e-4) out.push(p);
      }
      return out;
    }

    if (aCircle && !bCircle) {
      return intersectCurves(b, a);
    }

    // 圆与圆：按相对 c1->c2 有向连线的 cross 值排序，保证 branch 不随距离微小变化翻转
    const c1x = a.cx, c1y = a.cy, r1 = a.r, c2x = b.cx, c2y = b.cy, r2 = b.r;
    const d = Math.hypot(c2x - c1x, c2y - c1y);
    if (d < 1e-9 || r1 <= 0 || r2 <= 0) return [];
    if (d > r1 + r2 + 1e-9 || d < Math.abs(r1 - r2) - 1e-9) return [];
    const lenA = (r1 * r1 - r2 * r2 + d * d) / (2 * d);
    const h = Math.sqrt(Math.max(0, r1 * r1 - lenA * lenA));
    const ux = (c2x - c1x) / d;
    const uy = (c2y - c1y) / d;
    const px = c1x + ux * lenA;
    const py = c1y + uy * lenA;
    const p1 = point(px - uy * h, py + ux * h);
    const p2 = point(px + uy * h, py - ux * h);
    const signedSide = (p) => ux * (p.y - py) - uy * (p.x - px);
    const list = h < 1e-5 ? [p1] : [p1, p2];
    return list.sort((p, q) => signedSide(p) - signedSide(q));
  }

  // 圆外/圆上一点到圆的切点（branch 0 在 OP 有向向量右侧即 cross<0，branch 1 在左侧）
  function tangentPointsFromCircle(p, circleVal) {
    if (!p || !circleVal || circleVal.kind !== 'circle') return [];
    const ox = circleVal.cx, oy = circleVal.cy, r = circleVal.r;
    const dx = p.x - ox, dy = p.y - oy;
    const d = Math.hypot(dx, dy);
    if (d < 1e-9 || r <= 0 || d < r - 1e-6) return [];
    if (Math.abs(d - r) < 1e-4) return [point(ox + (dx / d) * r, oy + (dy / d) * r)];
    const baseAng = Math.atan2(dy, dx);
    const alpha = Math.acos(clamp(r / d, -1, 1));
    const t1 = point(ox + r * Math.cos(baseAng - alpha), oy + r * Math.sin(baseAng - alpha));
    const t2 = point(ox + r * Math.cos(baseAng + alpha), oy + r * Math.sin(baseAng + alpha));
    const ux = dx / d, uy = dy / d;
    const signedSide = (t) => ux * (t.y - oy) - uy * (t.x - ox);
    return [t1, t2].sort((a, b) => signedSide(a) - signedSide(b));
  }

  function circumcircleOf(a, b, c) {
    const d = 2 * (a.x * (b.y - c.y) + b.x * (c.y - a.y) + c.x * (a.y - b.y));
    if (Math.abs(d) < 1e-5) return null;
    const a2 = a.x * a.x + a.y * a.y;
    const b2 = b.x * b.x + b.y * b.y;
    const c2 = c.x * c.x + c.y * c.y;
    const cx = (a2 * (b.y - c.y) + b2 * (c.y - a.y) + c2 * (a.y - b.y)) / d;
    const cy = (a2 * (c.x - b.x) + b2 * (a.x - c.x) + c2 * (b.x - a.x)) / d;
    const r = Math.hypot(a.x - cx, a.y - cy);
    if (!Number.isFinite(cx) || !Number.isFinite(cy) || !Number.isFinite(r) || r < 4 || r > 1e7) return null;
    return { cx, cy, r };
  }

  function makeLineValue(kindIsSegment, refP, refQ, opts = {}) {
    const dir = unit(sub(refQ, refP));
    if (!dir) return null;
    const ext = opts.extendPx !== undefined ? opts.extendPx : 0;
    const start = opts.start || { x: refP.x - dir.x * ext, y: refP.y - dir.y * ext };
    const end = opts.end || { x: refQ.x + dir.x * ext, y: refQ.y + dir.y * ext };
    const rightAngle = opts.rightAngle
      ? {
          vertex: { ...opts.rightAngle.vertex },
          dirA: { ...opts.rightAngle.dirA },
          dirB: { ...opts.rightAngle.dirB },
        }
      : null;
    return {
      kind: kindIsSegment ? 'segment' : 'line',
      isSegment: Boolean(kindIsSegment),
      refStart: { ...refP },
      refEnd: { ...refQ },
      start: { ...start },
      end: { ...end },
      anchor: { ...refP },
      dir: { ...dir },
      dashed: Boolean(opts.dashed),
      rightAngle,
    };
  }

  function buildLineNodeEval(op, node, parentVals) {
    const dashedDefault = !(op === 'seg' || op === 'line');
    const dashed = typeof node.dashed === 'boolean' ? node.dashed : dashedDefault;

    if (op === 'seg' || op === 'line') {
      const p0 = parentVals[0], p1 = parentVals[1];
      if (!isPointValue(p0) || !isPointValue(p1)) return null;
      const span = dist(p0, p1);
      if (span < 1e-6) return null;
      if (op === 'seg') return makeLineValue(true, p0, p1, { dashed });
      const d = unit(sub(p1, p0));
      const ext = Math.max(80, span * 0.45);
      const start = point(p0.x - d.x * ext, p0.y - d.y * ext);
      const end = point(p1.x + d.x * ext, p1.y + d.y * ext);
      return makeLineValue(false, p0, p1, { dashed, start, end });
    }

    if (op === 'perp-line' || op === 'parallel-line') {
      const p = parentVals[0], ln = parentVals[1];
      if (!isPointValue(p) || !isCurveValue(ln) || ln.kind === 'circle') return null;
      const baseDir = unit(ln.dir || sub(ln.refEnd, ln.refStart));
      if (!baseDir) return null;
      const dir = op === 'perp-line' ? perp(baseDir) : baseDir;
      const span = Math.max(120, dist(ln.refStart, ln.refEnd));
      const half = Math.max(100, span * 0.65);
      const start = point(p.x - dir.x * half, p.y - dir.y * half);
      const end = point(p.x + dir.x * half, p.y + dir.y * half);
      let rightAngle = null;
      if (op === 'perp-line') {
        const foot = projectPointOntoLine(p, ln.anchor || ln.refStart, baseDir);
        rightAngle = { vertex: foot, dirA: baseDir, dirB: dir };
      }
      return makeLineValue(false, point(p.x - dir.x * 40, p.y - dir.y * 40), point(p.x + dir.x * 40, p.y + dir.y * 40), {
        dashed, start, end, rightAngle,
      });
    }

    if (op === 'perp-bisector') {
      const a = parentVals[0], b = parentVals[1];
      if (!isPointValue(a) || !isPointValue(b)) return null;
      const len = dist(a, b);
      if (len < 1e-6) return null;
      const dirAB = unit(sub(b, a));
      const n = perp(dirAB);
      const m = midpoint(a, b);
      const half = Math.max(80, len * 0.65);
      const start = point(m.x - n.x * half, m.y - n.y * half);
      const end = point(m.x + n.x * half, m.y + n.y * half);
      return makeLineValue(false, point(m.x - n.x * 40, m.y - n.y * 40), point(m.x + n.x * 40, m.y + n.y * 40), {
        dashed,
        start,
        end,
        rightAngle: { vertex: m, dirA: dirAB, dirB: n },
      });
    }

    if (op === 'angle-bisector') {
      const a = parentVals[0], v = parentVals[1], b = parentVals[2];
      if (!isPointValue(a) || !isPointValue(v) || !isPointValue(b)) return null;
      const u = unit(sub(a, v));
      const w = unit(sub(b, v));
      if (!u || !w) return null;
      let bis = unit({ x: u.x + w.x, y: u.y + w.y });
      if (!bis) bis = perp(u); // 平角退化时取垂线方向，保持可画
      const len = Math.max(80, Math.max(dist(v, a), dist(v, b)) * 1.1);
      const end = point(v.x + bis.x * len, v.y + bis.y * len);
      return makeLineValue(true, v, end, { dashed, start: v, end });
    }

    if (op === 'tangent-line') {
      const p = parentVals[0], circ = parentVals[1];
      if (!isPointValue(p) || !circ || circ.kind !== 'circle') return null;
      const ts = tangentPointsFromCircle(p, circ);
      if (!ts.length) return null;
      const branch = node.branch === 1 ? 1 : 0;
      const contact = ts[branch] || ts[0];
      const dir = unit(sub(contact, p));
      if (!dir) return null;
      const span = Math.max(80, dist(p, contact));
      const start = point(p.x - dir.x * span * 0.35, p.y - dir.y * span * 0.35);
      const end = point(contact.x + dir.x * span * 0.65, contact.y + dir.y * span * 0.65);
      const toCenter = unit({ x: circ.cx - contact.x, y: circ.cy - contact.y }) || { x: 0, y: 1 };
      const out = makeLineValue(false, contact, point(contact.x + dir.x * 40, contact.y + dir.y * 40), {
        dashed, start, end,
        rightAngle: { vertex: contact, dirA: dir, dirB: toCenter },
      });
      out.contact = { ...contact };
      return out;
    }

    return null;
  }

  function evalOneNode(node, parentVals) {
    const op = node.op;
    if (op === 'free') {
      return isFiniteNum(node.x) && isFiniteNum(node.y) ? { kind: 'point', x: node.x, y: node.y } : null;
    }
    if (op === 'axes') {
      if (!isFiniteNum(node.x) || !isFiniteNum(node.y) || !isFiniteNum(node.unit) || !(node.unit > 0)) return null;
      return {
        kind: 'axes',
        ox: node.x,
        oy: node.y,
        unit: node.unit,
        angle: isFiniteNum(node.angle) ? node.angle : 0,
      };
    }
    if (op === 'midpoint') {
      const a = parentVals[0], b = parentVals[1];
      return isPointValue(a) && isPointValue(b) ? { kind: 'point', ...midpoint(a, b) } : null;
    }
    if (op === 'on-segment') {
      const ln = parentVals[0];
      if (!isCurveValue(ln) || ln.kind === 'circle') return null;
      const t = typeof node.t === 'number' && Number.isFinite(node.t) ? node.t : 0.5;
      const rawT = ln.isSegment ? clamp(t, 0, 1) : clamp(t, -2, 3);
      const p = lerpPt(ln.refStart, ln.refEnd, rawT);
      return { kind: 'point', ...p };
    }
    if (op === 'on-circle') {
      const c = parentVals[0];
      if (!c || c.kind !== 'circle' || !Number.isFinite(c.r)) return null;
      const theta = typeof node.theta === 'number' && Number.isFinite(node.theta) ? node.theta : 0;
      return { kind: 'point', x: c.cx + c.r * Math.cos(theta), y: c.cy + c.r * Math.sin(theta) };
    }
    if (op === 'intersect') {
      const a = parentVals[0], b = parentVals[1];
      if (!isCurveValue(a) || !isCurveValue(b)) return null;
      const sols = intersectCurves(a, b);
      if (!sols.length) return null;
      const idx = (node.branch === 1 && sols.length > 1) ? 1 : 0;
      return { kind: 'point', ...sols[idx] };
    }
    if (op === 'foot') {
      const p = parentVals[0], ln = parentVals[1];
      if (!isPointValue(p) || !isCurveValue(ln) || ln.kind === 'circle') return null;
      const d = unit(ln.dir || sub(ln.refEnd, ln.refStart));
      if (!d) return null;
      const f = projectPointOntoLine(p, ln.anchor || ln.refStart, d);
      return { kind: 'point', ...f };
    }
    if (CIRCLE_OPS.has(op)) {
      if (op === 'circle-2') {
        const o = parentVals[0], p = parentVals[1];
        if (!isPointValue(o) || !isPointValue(p)) return null;
        const r = dist(o, p);
        if (r < 2) return null;
        return { kind: 'circle', cx: o.x, cy: o.y, r, handleAngle: Math.atan2(p.y - o.y, p.x - o.x) };
      }
      if (op === 'circumcircle') {
        const a = parentVals[0], b = parentVals[1], c = parentVals[2];
        if (!isPointValue(a) || !isPointValue(b) || !isPointValue(c)) return null;
        const cc = circumcircleOf(a, b, c);
        if (!cc) return null;
        return { kind: 'circle', cx: cc.cx, cy: cc.cy, r: cc.r, handleAngle: Math.atan2(a.y - cc.cy, a.x - cc.cx) };
      }
    }
    if (LINE_OPS.has(op)) {
      return buildLineNodeEval(op, node, parentVals);
    }
    return null;
  }

  function normalizeNodesInput(nodesInput) {
    const list = Array.isArray(nodesInput)
      ? nodesInput
      : (nodesInput && typeof nodesInput === 'object' ? Object.values(nodesInput) : []);
    const byId = new Map();
    for (const raw of list) {
      if (!raw || typeof raw.id !== 'string' || !raw.id) continue;
      byId.set(raw.id, raw);
    }
    return byId;
  }

  /**
   * 按拓扑序求值整张几何图。
   * @param {Array|Object} nodesInput 节点数组或 {id: node} 映射
   * @param {Object|null} previousValues 可选：上一次求值结果，用于母点经过退化位置（如两线平行）时保持该子对象最后有效位置
   */
  function evaluateGeoGraph(nodesInput, previousValues = null) {
    const byId = normalizeNodesInput(nodesInput);
    const state = new Map(); // 0 未访问 / 1 访问中 / 2 已完成
    const order = [];
    const cycleNodes = new Set();
    const stack = [];

    const visit = (id) => {
      const st = state.get(id) || 0;
      if (st === 2) return true;
      if (st === 1) {
        // 找到环上成员
        const idx = stack.lastIndexOf(id);
        for (let i = Math.max(0, idx); i < stack.length; i += 1) cycleNodes.add(stack[i]);
        return false;
      }
      state.set(id, 1);
      stack.push(id);
      const node = byId.get(id);
      let ok = true;
      const parents = Array.isArray(node.parents) ? node.parents : [];
      for (const pid of parents) {
        if (!byId.has(pid)) {
          ok = false;
          continue;
        }
        if (!visit(pid)) ok = false;
      }
      stack.pop();
      state.set(id, 2);
      if (ok) order.push(id);
      return ok;
    };

    for (const id of byId.keys()) visit(id);

    const values = {};
    const errors = {};
    // 退化兜底只在缓存值与节点当前输出类型一致时沿用，避免撤销/删母对象后下游拿到错类型值
    const cachedFor = (node, id) => {
      const cached = previousValues && previousValues[id];
      if (!cached) return null;
      const expectedKind = nodeOutputType(node.op);
      if (expectedKind === 'line' && cached.kind !== 'segment' && cached.kind !== 'line') return null;
      if (expectedKind && expectedKind !== 'line' && cached.kind !== expectedKind) return null;
      return cached;
    };
    for (const id of order) {
      const node = byId.get(id);
      const parents = Array.isArray(node.parents) ? node.parents : [];
      if (parents.some((pid) => !byId.has(pid) || errors[pid])) {
        const cached = cachedFor(node, id);
        if (cached) values[id] = cached;
        errors[id] = '缺少母对象或母对象当前不可解';
        continue;
      }
      const parentVals = parents.map((pid) => values[pid]);
      let val = null;
      try {
        val = evalOneNode(node, parentVals);
      } catch (_) {
        val = null;
      }
      if (val) {
        values[id] = val;
      } else {
        const cached = cachedFor(node, id);
        if (cached) {
          // 退化帧（如两线暂时平行）：保持上一个有效解，不让图形突然消失或飞到 NaN
          values[id] = cached;
          errors[id] = '当前处于退化位置，暂保持上一位置';
        } else {
          errors[id] = '几何位置退化，无法构造';
        }
      }
    }

    for (const id of byId.keys()) {
      if (values[id] || errors[id]) continue;
      const node = byId.get(id);
      if (cycleNodes.has(id)) errors[id] = '构造存在循环依赖';
      else errors[id] = '存在无效或循环依赖';
      const cached = node ? cachedFor(node, id) : null;
      if (cached) values[id] = cached;
    }

    return { values, order, errors, cycleNodes: Array.from(cycleNodes) };
  }

  /**
   * 过滤本次构造中在当前几何条件下不可解的悬空节点（例如两条相离曲线的交点、圆内点的切线、共线三点的外接圆）：
   * 这些节点没有可见组件，若写进模型与存档就会变成点不到、删不掉的“幽灵节点”。
   * 结果节点无解时整次构造作废（连带丢弃本次为构造创建的临时自由点）；结果有解时只保留结果与其父链引用到的临时节点。
   */
  function filterSolvableCommitNodes(commitNodes, existingNodes, existingValues) {
    if (!Array.isArray(commitNodes) || !commitNodes.length) return [];
    const existing = Array.isArray(existingNodes) ? existingNodes : existingNodes ? Object.values(existingNodes) : [];
    const probe = existing.concat(
      commitNodes.map((n) => ({ ...n, parents: Array.isArray(n.parents) ? n.parents.slice() : [] })),
    );
    const res = evaluateGeoGraph(probe, existingValues || null);
    let kept = commitNodes.filter((n) => Boolean(res.values[n.id]));
    if (commitNodes.some((n) => n.id === 't-result')) {
      const keptIds = new Set(kept.map((n) => n.id));
      if (!keptIds.has('t-result')) return [];
      const referenced = new Set();
      for (const n of kept) {
        for (const p of n.parents || []) {
          if (keptIds.has(p)) referenced.add(p);
        }
      }
      kept = kept.filter((n) => n.id === 't-result' || referenced.has(n.id));
    }
    return kept;
  }

  // 拖动点时计算该节点需要更新的字段（纯函数）
  function computeDraggedNodeUpdate(node, values, targetPt) {
    if (!node || !targetPt || !Number.isFinite(targetPt.x) || !Number.isFinite(targetPt.y)) return null;
    if (node.op === 'free') return { x: targetPt.x, y: targetPt.y };
    if (node.op === 'on-segment') {
      const ln = values && values[node.parents?.[0]];
      if (!isCurveValue(ln) || ln.kind === 'circle') return null;
      const t = segmentParamAtPoint(targetPt, ln.refStart, ln.refEnd);
      return { t: ln.isSegment ? clamp(t, 0, 1) : clamp(t, -2, 3) };
    }
    if (node.op === 'on-circle') {
      const c = values && values[node.parents?.[0]];
      if (!c || c.kind !== 'circle') return null;
      return { theta: Math.atan2(targetPt.y - c.cy, targetPt.x - c.cx) };
    }
    return null;
  }

  // 字母标签命名：A..Z，再用 A1..Z1 等，跳过所有已占用标签
  function collectUsedLabels(nodesInput, extraReserved) {
    const used = new Set();
    for (const n of normalizeNodesInput(nodesInput).values()) {
      if (n && typeof n.label === 'string' && n.label) used.add(n.label);
    }
    if (Array.isArray(extraReserved)) {
      for (const l of extraReserved) if (l) used.add(String(l));
    }
    return used;
  }

  function nextAvailableLabel(usedSet) {
    const used = usedSet || new Set();
    for (let i = 0; i < LETTERS.length; i += 1) {
      if (!used.has(LETTERS[i])) return LETTERS[i];
    }
    for (let round = 1; round < 100; round += 1) {
      for (let i = 0; i < LETTERS.length; i += 1) {
        const s = LETTERS[i] + String(round);
        if (!used.has(s)) return s;
      }
    }
    return 'P' + String(Math.floor(Math.random() * 100000));
  }

  // 标签相对点的偏移方向（单位向量）：远离相连线段的方向，避免压在线上
  function computeLabelDirection(nodeId, nodesInput, values) {
    const byId = normalizeNodesInput(nodesInput);
    const pt = values && values[nodeId];
    if (!isPointValue(pt)) return unit({ x: 1, y: -1.2 }) || { x: 0.64, y: -0.77 };
    let sx = 0, sy = 0;
    for (const n of byId.values()) {
      if (!LINE_OPS.has(n.op) || !Array.isArray(n.parents) || !n.parents.includes(nodeId)) continue;
      const lv = values[n.id];
      if (!lv || !lv.refStart || !lv.refEnd) continue;
      const mid = midpoint(lv.refStart, lv.refEnd);
      const v = unit(sub(pt, mid));
      if (v) { sx += v.x; sy += v.y; }
    }
    const sumDir = unit({ x: sx, y: sy });
    return sumDir || unit({ x: 0.75, y: -1 }) || { x: 0.6, y: -0.8 };
  }

  // ------------------------- 多步构造纯状态机 -------------------------

  function createToolSession(toolKey) {
    return { tool: TOOL_MAP[toolKey] ? toolKey : 'move', picks: [], tempNodes: [] };
  }

  function resetToolSession(session) {
    return createToolSession(session?.tool || 'move');
  }

  function slotMatchesHit(slotType, hit) {
    if (!hit) return false;
    if (slotType === 'point') return hit.type === 'point' || hit.type === 'empty' || hit.type === 'curve';
    if (slotType === 'line') return hit.type === 'curve' && (hit.curveType === 'line' || hit.curveType === 'segment');
    if (slotType === 'circle') return hit.type === 'curve' && hit.curveType === 'circle';
    if (slotType === 'curve') return hit.type === 'curve';
    return false;
  }

  function pickExpectedText(toolKey, stepIndex) {
    const def = TOOL_MAP[toolKey];
    if (!def || !def.slots || !def.slots.length) return def?.hint || '';
    return def.slots[Math.min(stepIndex, def.slots.length - 1)].label;
  }

  /**
   * 推进一次点击取件。
   * @param {Object} session createToolSession 返回的状态
   * @param {Object} hit { type:'point', id } | { type:'curve', curveType:'line'|'segment'|'circle', id } | { type:'empty' } | null
   * @param {Object} clickPt 画布坐标 {x, y}
   * @param {Object} options { existingNodes, existingValues, usedLabelsExtra, tempIdSeq }
   * 返回 { session, commitNodes|null, hint, blockedReason|null }
   * - commitNodes 非空表示本次构造完成，调用方把这些纯节点（id 为 t0.. 临时 id）映射成正式 id 后一次性提交画布。
   */
  function advanceGeoTool(session, hit, clickPt, options = {}) {
    const cur = session || createToolSession('move');
    const def = TOOL_MAP[cur.tool];
    if (!def || cur.tool === 'move') return { session: cur, commitNodes: null, hint: def?.hint || '' };
    const safeClick = { x: Number(clickPt?.x) || 0, y: Number(clickPt?.y) || 0 };

    // 描点工具：一次点击即完成
    if (cur.tool === 'point') {
      const used = collectUsedLabels(options.existingNodes, []);
      const label = nextAvailableLabel(used);
      if (hit && hit.type === 'point' && hit.id) {
        return { session: cur, commitNodes: null, hint: `点 ${hit.label || ''} 已存在；可直接切换「拖点」移动它` };
      }
      if (hit && hit.type === 'curve' && hit.id) {
        const vals = options.existingValues || {};
        const cv = vals[hit.id];
        if (cv && cv.kind === 'circle') {
          const node = { id: 't0', op: 'on-circle', parents: [hit.id], theta: Math.atan2(safeClick.y - cv.cy, safeClick.x - cv.cx), label, showLabel: true };
          return { session: resetToolSession(cur), commitNodes: [node], hint: `已生成圆上点 ${label}（拖动它只能沿圆滑动）` };
        }
        if (cv && (cv.kind === 'segment' || cv.kind === 'line')) {
          const t = segmentParamAtPoint(safeClick, cv.refStart, cv.refEnd);
          const clampedT = cv.isSegment ? clamp(t, 0, 1) : t;
          const node = { id: 't0', op: 'on-segment', parents: [hit.id], t: Number(clampedT.toFixed(6)), label, showLabel: true };
          return { session: resetToolSession(cur), commitNodes: [node], hint: `已生成线上点 ${label}（拖动它沿线移动）` };
        }
      }
      const node = { id: 't0', op: 'free', parents: [], x: safeClick.x, y: safeClick.y, label, showLabel: true };
      return { session: resetToolSession(cur), commitNodes: [node], hint: `已放置自由点 ${label}，可切换「拖点」移动它` };
    }

    const slots = def.slots || [];
    const stepIdx = cur.picks.length;
    if (stepIdx >= slots.length) {
      return { session: resetToolSession(cur), commitNodes: null, hint: def.hint };
    }
    const expected = slots[stepIdx];
    if (!slotMatchesHit(expected.type, hit)) {
      const reason = expected.type === 'line'
        ? '请点击一条已经画好的线段或直线（线段轮廓附近）'
        : expected.type === 'circle'
          ? '请点击一个圆的轮廓'
          : '请点击线或圆轮廓';
      return { session: cur, commitNodes: null, hint: `${reason}；或按 Esc 取消本次构造`, blockedReason: reason };
    }

    const nextPicks = cur.picks.slice();
    const tempNodes = (cur.tempNodes || []).map((n) => ({ ...n }));
    if (expected.type === 'point') {
      if (hit && hit.type === 'point' && hit.id) {
        nextPicks.push({ type: 'point', nodeId: hit.id });
      } else {
        const used = collectUsedLabels(options.existingNodes, tempNodes.map((n) => n.label));
        const label = nextAvailableLabel(used);
        const tid = `t${tempNodes.length}`;
        tempNodes.push({ id: tid, op: 'free', parents: [], x: safeClick.x, y: safeClick.y, label, showLabel: true });
        nextPicks.push({ type: 'point', tempId: tid });
      }
    } else {
      nextPicks.push({ type: expected.type, nodeId: hit.id });
    }

    const nextSession = { tool: cur.tool, picks: nextPicks, tempNodes };
    if (nextPicks.length < slots.length) {
      return {
        session: nextSession,
        commitNodes: null,
        hint: pickExpectedText(cur.tool, nextPicks.length),
      };
    }

    // 构造完成：解析父 id，生成结果节点
    const parentIds = nextPicks.map((p) => p.nodeId || p.tempId);
    const used = collectUsedLabels(options.existingNodes, tempNodes.map((n) => n.label));
    const resultNode = { id: 't-result', op: def.op, parents: parentIds, showLabel: true };
    if (nodeOutputType(def.op) === 'point') {
      resultNode.label = nextAvailableLabel(used);
    }

    // 交点 / 切线 branch 根据本次点击位置挑用户想要的那一支
    if (def.op === 'intersect') {
      const vals = options.existingValues || {};
      const sols = intersectCurves(vals[parentIds[0]], vals[parentIds[1]]);
      if (sols.length > 1) {
        let bestIdx = 0, bestD = Infinity;
        sols.forEach((s, idx) => {
          const d = dist(s, safeClick);
          if (d < bestD) { bestD = d; bestIdx = idx; }
        });
        resultNode.branch = bestIdx;
      } else {
        resultNode.branch = 0;
      }
    } else if (def.op === 'tangent-line') {
      const vals = options.existingValues || {};
      const ts = tangentPointsFromCircle(vals[parentIds[0]], vals[parentIds[1]]);
      if (ts.length > 1) {
        const d0 = dist(ts[0], safeClick);
        const d1 = dist(ts[1], safeClick);
        resultNode.branch = d1 < d0 ? 1 : 0;
      } else {
        resultNode.branch = 0;
      }
    }

    const commitNodes = tempNodes.map((n) => ({ ...n })).concat([resultNode]);
    return {
      session: resetToolSession(cur),
      commitNodes,
      hint: def.hint,
      resultLabel: resultNode.label || '',
    };
  }

  // 序列化白名单（存进组件 loadSaveData.svgAttrs['data-wb-geo']）
  function serializeGeoNode(node) {
    if (!node || typeof node.id !== 'string' || !NODE_OPS.has(node.op)) return '';
    const out = {
      id: node.id.slice(0, 80),
      op: node.op,
      parents: Array.isArray(node.parents) ? node.parents.filter((p) => typeof p === 'string').slice(0, 8) : [],
    };
    if (isFiniteNum(node.x)) out.x = Math.round(node.x * 1000) / 1000;
    if (isFiniteNum(node.y)) out.y = Math.round(node.y * 1000) / 1000;
    if (isFiniteNum(node.t)) out.t = Math.round(node.t * 1000000) / 1000000;
    if (isFiniteNum(node.theta)) out.theta = Math.round(node.theta * 1000000) / 1000000;
    if (isFiniteNum(node.unit)) out.unit = Math.round(node.unit * 1000) / 1000;
    if (isFiniteNum(node.angle)) out.angle = Math.round(node.angle * 1000000) / 1000000;
    if (node.branch === 1) out.branch = 1;
    if (typeof node.dashed === 'boolean') out.dashed = node.dashed;
    if (typeof node.label === 'string' && node.label) out.label = node.label.replace(/[<>&"'`]/g, '').slice(0, 8);
    if (node.showLabel === false) out.showLabel = false;
    return JSON.stringify(out);
  }

  function parseGeoNode(jsonText) {
    if (typeof jsonText !== 'string' || !jsonText || jsonText.length > 4000) return null;
    let raw;
    try { raw = JSON.parse(jsonText); } catch (_) { return null; }
    if (!raw || typeof raw !== 'object') return null;
    if (typeof raw.id !== 'string' || !raw.id || raw.id.length > 80) return null;
    if (!NODE_OPS.has(raw.op)) return null;
    const parents = Array.isArray(raw.parents)
      ? raw.parents.filter((p) => typeof p === 'string' && p.length <= 80).slice(0, 8)
      : [];
    if (nodeOutputType(raw.op) && raw.op !== 'free' && raw.op !== 'axes' && parents.length === 0) return null;
    if (raw.op === 'free' && (!isFiniteNum(raw.x) || !isFiniteNum(raw.y))) return null;
    if (raw.op === 'axes') {
      if (!isFiniteNum(raw.x) || !isFiniteNum(raw.y) || !isFiniteNum(raw.unit) || !(raw.unit > 0) || raw.unit > 1e7) return null;
    }
    const node = { id: raw.id, op: raw.op, parents };
    if (isFiniteNum(raw.x) && isFiniteNum(raw.y)) { node.x = raw.x; node.y = raw.y; }
    if (isFiniteNum(raw.t)) node.t = raw.t;
    if (isFiniteNum(raw.theta)) node.theta = raw.theta;
    if (raw.op === 'axes') {
      node.unit = raw.unit;
      node.angle = isFiniteNum(raw.angle) ? raw.angle : 0;
    }
    if (raw.branch === 1) node.branch = 1;
    if (typeof raw.dashed === 'boolean') node.dashed = raw.dashed;
    if (typeof raw.label === 'string' && raw.label) {
      // 与 serializeGeoNode 对称清洗标签特殊字符，避免旧档/恶意存档把尖括号等带进标签
      const cleanLabel = raw.label.replace(/[<>&"'`]/g, '').slice(0, 8);
      if (cleanLabel) node.label = cleanLabel;
    }
    if (raw.showLabel === false) node.showLabel = false;
    return node;
  }

  return {
    TOOL_DEFS,
    NODE_OPS: Array.from(NODE_OPS),
    TAU,
    dist,
    midpoint,
    isPointValue,
    isCurveValue,
    isDraggablePointNode,
    nodeOutputType,
    distanceToCurveValue,
    intersectCurves,
    tangentPointsFromCircle,
    circumcircleOf,
    segmentParamAtPoint,
    projectPointOntoLine,
    evaluateGeoGraph,
    filterSolvableCommitNodes,
    computeDraggedNodeUpdate,
    axesFrame,
    computeAxesDragUpdate,
    collectUsedLabels,
    nextAvailableLabel,
    computeLabelDirection,
    createToolSession,
    resetToolSession,
    pickExpectedText,
    advanceGeoTool,
    serializeGeoNode,
    parseGeoNode,
  };
}));
